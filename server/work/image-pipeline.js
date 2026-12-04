// 图片管道：优先用 sharp 旋转、缩放并转 webp；sharp 不可用时仍能读出尺寸，不影响上传。
import { Worker } from 'node:worker_threads';

const MAX_EDGE = 2048;
const THUMB_EDGE = 480;
// HEIC 走 worker：30MB 以上不转码，5s 未完成降级为元数据卡。
export const HEIC_MAX_BYTES = 30 * 1024 * 1024;
export const HEIC_TIMEOUT_MS = 5000;
export const heicPreviewEnabled = () => process.env.LAGENT_HEIC_PREVIEW !== '0';
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'heic', 'heif', 'tif', 'tiff', 'svg']);

export const imageExtension = ext => IMAGE_EXT.has(String(ext || '').toLowerCase());

function pngSize(buffer) {
  if (buffer.length < 24 || buffer.toString('latin1', 1, 4) !== 'PNG') return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

function gifSize(buffer) {
  if (buffer.length < 10 || buffer.toString('latin1', 0, 3) !== 'GIF') return null;
  return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
}

function jpegSize(buffer) {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) { offset += 1; continue; }
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2) return null;
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
    }
    offset += 2 + length;
  }
  return null;
}

function webpSize(buffer) {
  if (buffer.length < 30 || buffer.toString('latin1', 0, 4) !== 'RIFF' || buffer.toString('latin1', 8, 12) !== 'WEBP') return null;
  const chunk = buffer.toString('latin1', 12, 16);
  if (chunk === 'VP8 ') {
    return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    const bits = buffer.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
  }
  return null;
}

export function sniffImage(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return null;
  const head = buffer.toString('latin1', 0, 12);
  if (head.startsWith('\x89PNG')) return { mime: 'image/png', ...(pngSize(buffer) || {}) };
  if (head.startsWith('GIF8')) return { mime: 'image/gif', ...(gifSize(buffer) || {}) };
  if (head.startsWith('\xff\xd8\xff')) return { mime: 'image/jpeg', ...(jpegSize(buffer) || {}) };
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return { mime: 'image/webp', ...(webpSize(buffer) || {}) };
  if (head.slice(4, 8) === 'ftyp') {
    const brand = head.slice(8, 12);
    if (brand.startsWith('avif') || brand.startsWith('avis')) return { mime: 'image/avif' };
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return { mime: 'image/heic' };
  }
  if (head.startsWith('BM')) return { mime: 'image/bmp' };
  return null;
}

export const isImageMime = mime => /^image\//i.test(String(mime || ''));

async function loadSharp() {
  try {
    const module = await import('sharp');
    return module.default || module;
  } catch {
    return null;
  }
}

// 官方 sharp 预编译包只解码 AVIF，不含 HEIC；用 heic-convert（libheif wasm）先转 JPEG。
const defaultCreateWorker = (buffer, { maxEdge, thumbEdge }) => new Worker(new URL('./heic-worker.js', import.meta.url), {
  workerData: { buffer, maxEdge, thumbEdge }
});

function transcodeHeicInWorker(buffer, { maxEdge, thumbEdge, timeoutMs, createWorker }) {
  return new Promise(resolve => {
    let worker;
    try {
      worker = createWorker(buffer, { maxEdge, thumbEdge });
    } catch {
      resolve(null);
      return;
    }
    let settled = false;
    const done = value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker?.terminate?.();
      resolve(value);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    worker.once?.('message', message => {
      if (message?.ok && Buffer.isBuffer(message.preview) && Buffer.isBuffer(message.thumbnail)) {
        done({ width: message.width || 0, height: message.height || 0, mime: 'image/webp', preview: message.preview, thumbnail: message.thumbnail });
      } else done(null);
    });
    worker.once?.('error', () => done(null));
    worker.once?.('exit', code => { if (code !== 0) done(null); });
  });
}

export async function prepareImage(buffer, { maxEdge = MAX_EDGE, thumbEdge = THUMB_EDGE, heicPreview = heicPreviewEnabled(), heicTimeoutMs = HEIC_TIMEOUT_MS, createWorker = defaultCreateWorker } = {}) {
  const sniffed = sniffImage(buffer);
  if (sniffed?.mime === 'image/heic') {
    const fallback = { width: sniffed.width || 0, height: sniffed.height || 0, mime: 'image/heic', preview: null, thumbnail: null, degraded: true };
    if (!heicPreview || buffer.length > HEIC_MAX_BYTES) return fallback;
    return (await transcodeHeicInWorker(buffer, { maxEdge, thumbEdge, timeoutMs: heicTimeoutMs, createWorker })) || fallback;
  }
  const sharp = await loadSharp();
  if (!sharp) return { width: sniffed?.width || 0, height: sniffed?.height || 0, mime: sniffed?.mime || '', preview: null, thumbnail: null };
  try {
    // 预览输出不写元数据，EXIF 中的 GPS 不会进入 webp；方向由 rotate() 应用。
    const image = sharp(buffer, { failOn: 'error', limitInputPixels: 80_000_000 });
    const meta = await image.metadata();
    const swap = [5, 6, 7, 8].includes(meta.orientation || 1);
    const width = swap ? meta.height : meta.width;
    const height = swap ? meta.width : meta.height;
    const resized = image.rotate();
    const preview = await resized.clone()
      .resize({ width: maxEdge, height: maxEdge, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    const thumbnail = await resized.clone()
      .resize({ width: thumbEdge, height: thumbEdge, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 72 })
      .toBuffer();
    return { width: width || 0, height: height || 0, mime: 'image/webp', preview, thumbnail };
  } catch {
    return { width: sniffed?.width || 0, height: sniffed?.height || 0, mime: sniffed?.mime || '', preview: null, thumbnail: null };
  }
}

export const imagePreviewNames = (sha256) => ({
  preview: `${sha256}.preview.webp`,
  thumb: `${sha256}.thumb.webp`
});
