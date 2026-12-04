import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import sharp from 'sharp';
import { HEIC_MAX_BYTES, prepareImage } from './work/image-pipeline.js';

const heicBuffer = (size = 64) => {
  const buffer = Buffer.alloc(size);
  buffer.write('0000ftypheic', 0, 'latin1');
  return buffer;
};

const fakeWorker = () => {
  const worker = new EventEmitter();
  worker.terminate = () => { worker.terminated = true; };
  return worker;
};

test('HEIC：超过 30MB 只返回元数据，不启动转码', async () => {
  let workers = 0;
  const result = await prepareImage(heicBuffer(HEIC_MAX_BYTES + 1), { createWorker: () => { workers += 1; return fakeWorker(); } });
  assert.equal(workers, 0);
  assert.equal(result.preview, null);
  assert.equal(result.degraded, true);
  assert.equal(result.mime, 'image/heic');
});

test('HEIC：LAGENT_HEIC_PREVIEW=0 时跳过转码，上传不受影响', async () => {
  const previous = process.env.LAGENT_HEIC_PREVIEW;
  process.env.LAGENT_HEIC_PREVIEW = '0';
  try {
    let workers = 0;
    const result = await prepareImage(heicBuffer(), { createWorker: () => { workers += 1; return fakeWorker(); } });
    assert.equal(workers, 0);
    assert.equal(result.preview, null);
    assert.equal(result.degraded, true);
  } finally {
    if (previous === undefined) delete process.env.LAGENT_HEIC_PREVIEW;
    else process.env.LAGENT_HEIC_PREVIEW = previous;
  }
});

test('HEIC：worker 超时或报错时降级，不阻塞请求', async () => {
  const timed = await prepareImage(heicBuffer(), { heicTimeoutMs: 30, createWorker: () => fakeWorker() });
  assert.equal(timed.preview, null);
  assert.equal(timed.degraded, true);

  const failed = await prepareImage(heicBuffer(), {
    heicTimeoutMs: 100,
    createWorker: () => {
      const worker = fakeWorker();
      setImmediate(() => worker.emit('message', { ok: false, error: 'decode failed' }));
      return worker;
    }
  });
  assert.equal(failed.preview, null);
});

test('HEIC：worker 返回 webp 预览与缩略图', async () => {
  const result = await prepareImage(heicBuffer(), {
    heicTimeoutMs: 200,
    createWorker: () => {
      const worker = fakeWorker();
      setImmediate(() => worker.emit('message', { ok: true, width: 3024, height: 4032, preview: Buffer.from('webp-preview'), thumbnail: Buffer.from('webp-thumb') }));
      return worker;
    }
  });
  assert.equal(result.mime, 'image/webp');
  assert.equal(result.width, 3024);
  assert.equal(result.height, 4032);
  assert.deepEqual(result.preview, Buffer.from('webp-preview'));
  assert.deepEqual(result.thumbnail, Buffer.from('webp-thumb'));
  assert.equal(result.degraded, undefined);
});

test('非 HEIC：不创建 worker，仍用 sharp 生成预览', async () => {
  let workers = 0;
  const png = await sharp({ create: { width: 24, height: 16, channels: 3, background: { r: 10, g: 20, b: 30 } } }).png().toBuffer();
  const result = await prepareImage(png, { createWorker: () => { workers += 1; throw new Error('不应为 PNG 创建 worker'); } });
  assert.equal(workers, 0);
  assert.equal(result.mime, 'image/webp');
  assert.ok(Buffer.isBuffer(result.preview) && result.preview.length > 0);
  assert.ok(Buffer.isBuffer(result.thumbnail) && result.thumbnail.length > 0);
});

test('HEIC：真实 worker 能加载 heic-convert，坏数据安全降级', async () => {
  const started = Date.now();
  const result = await prepareImage(heicBuffer(64));
  assert.equal(result.preview, null);
  assert.equal(result.degraded, true);
  assert.ok(Date.now() - started < 5000, '坏数据也应在超时前返回');
});
