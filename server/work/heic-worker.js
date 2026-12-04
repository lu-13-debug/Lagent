import { parentPort, workerData } from 'node:worker_threads';
import sharp from 'sharp';

// 只在 HEIC 预览时启动：heic-convert 是 WASM，sharp 在本线程里完成缩放与转 webp。
try {
  const module = await import('heic-convert');
  const convert = module.default || module;
  const jpeg = Buffer.from(await convert({ buffer: Buffer.from(workerData.buffer), format: 'JPEG', quality: 0.92 }));
  const image = sharp(jpeg, { failOn: 'error', limitInputPixels: 80_000_000 });
  const meta = await image.metadata();
  const swap = [5, 6, 7, 8].includes(meta.orientation || 1);
  const resized = image.rotate();
  const preview = await resized.clone()
    .resize({ width: workerData.maxEdge, height: workerData.maxEdge, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer();
  const thumbnail = await resized.clone()
    .resize({ width: workerData.thumbEdge, height: workerData.thumbEdge, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 72 })
    .toBuffer();
  parentPort.postMessage({
    ok: true,
    width: (swap ? meta.height : meta.width) || 0,
    height: (swap ? meta.width : meta.height) || 0,
    preview,
    thumbnail
  });
} catch (error) {
  parentPort.postMessage({ ok: false, error: String(error?.message || error) });
}
