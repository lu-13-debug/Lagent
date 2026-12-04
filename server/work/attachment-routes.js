import express from 'express';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { ATTACHMENT_LIMITS } from './attachments.js';

const INLINE_KINDS = new Set(['image', 'pdf']);

const disposition = (name, inline) => {
  const ascii = String(name || 'attachment').replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name || 'attachment')}`;
};

const applySafetyHeaders = (res, row) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=300');
  if (row.dangerous || row.kind === 'text' || row.kind === 'binary' || row.executable) {
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  }
};

function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!match) return null;
  let start;
  let end;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(match[1]);
    end = match[2] === '' ? size - 1 : Number(match[2]);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return null;
  return { start, end: Math.min(end, size - 1) };
}

// 附件读写：上传走 octet-stream 原始体（不需要 multipart 依赖），下载支持 Range。
// work 与 mobile 共用同一套处理器，只是前缀与鉴权中间件不同。
export function registerAttachmentApi(app, { attachments, prefix = '/api/work/attachments', publish = () => {}, telemetry = null } = {}) {
  if (!attachments) throw new Error('附件路由缺少附件服务');
  const fail = (res, error, fallback) => res.status(error?.status || 500).json({
    error: error?.status ? error.message : fallback,
    ...(error?.code ? { code: error.code } : {})
  });
  const raw = express.raw({ type: () => true, limit: ATTACHMENT_LIMITS.maxFileBytes + 8 * 1024 });
  const readBody = (req, res, next) => raw(req, res, error => {
    if (!error) return next();
    if (res.destroyed || req.destroyed) return;
    const tooLarge = error.type === 'entity.too.large';
    res.status(tooLarge ? 413 : 400).json({
      error: tooLarge ? `单个文件不能超过 ${ATTACHMENT_LIMITS.maxFileBytes / 1024 / 1024} MB，未上传。` : '上传内容读取失败，请重试。',
      code: tooLarge ? 'ATTACHMENT_TOO_LARGE' : 'ATTACHMENT_BODY_INVALID'
    });
  });

  app.post(prefix, readBody, async (req, res) => {
    // 客户端断开时中止处理：已写入的 blob/预览会被服务层清理，不留索引记录。
    const controller = new AbortController();
    const abort = () => controller.abort();
    const onClose = () => { if (!res.writableEnded) controller.abort(); };
    req.once('aborted', abort);
    res.once('close', onClose);
    try {
      const header = name => {
        const value = typeof req.get === 'function' ? req.get(name) : undefined;
        if (typeof value !== 'string') return '';
        try { return decodeURIComponent(value); } catch { return value; }
      };
      const result = await attachments.add({
        projectId: header('x-attachment-project'),
        taskId: header('x-attachment-task'),
        name: header('x-attachment-name'),
        mime: header('x-attachment-mime'),
        source: ['drag', 'picker', 'paste', 'camera', 'album'].includes(header('x-attachment-source')) ? header('x-attachment-source') : 'picker',
        confirmExecutable: header('x-attachment-confirm') === '1',
        buffer: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        signal: controller.signal
      });
      if (!result.deduped) publish({ type: 'attachment.added', payload: { attachment: result.attachment, taskId: result.attachment.taskId } });
      telemetry?.attachment('upload', true);
      res.status(201).json(result);
    } catch (error) {
      telemetry?.attachment('upload', false, controller.signal.aborted ? 'ATTACHMENT_ABORTED' : error?.code);
      if (controller.signal.aborted) {
        if (!res.headersSent && !res.destroyed) res.status(499).json({ error: '上传已取消。', code: 'ATTACHMENT_ABORTED' });
        return;
      }
      fail(res, error, '上传附件失败');
    } finally {
      req.off('aborted', abort);
      res.off('close', onClose);
    }
  });

  app.get(prefix, async (req, res) => {
    try {
      const rows = await attachments.list({
        projectId: typeof req.query?.projectId === 'string' ? req.query.projectId : '',
        taskId: typeof req.query?.taskId === 'string' ? req.query.taskId : ''
      });
      res.json({ attachments: rows });
    } catch (error) {
      telemetry?.attachment('content', false, error?.code);
      fail(res, error, '读取附件失败');
    }
  });

  app.get(`${prefix}/:id/content`, async (req, res) => {
    try {
      const target = await attachments.fileOf(req.params.id);
      if (!target) { telemetry?.attachment('content', false, 'ATTACHMENT_NOT_FOUND'); return res.status(404).json({ error: '这个附件已经不存在了。', code: 'ATTACHMENT_NOT_FOUND' }); }
      const info = await stat(target.file).catch(() => null);
      if (!info?.isFile()) { telemetry?.attachment('content', false, 'ATTACHMENT_NOT_FOUND'); return res.status(404).json({ error: '附件文件已丢失，请重新上传。', code: 'ATTACHMENT_NOT_FOUND' }); }
      const inline = INLINE_KINDS.has(target.kind) && !target.dangerous;
      applySafetyHeaders(res, target.row);
      res.setHeader('Content-Type', target.dangerous ? 'application/octet-stream' : target.mime || 'application/octet-stream');
      res.setHeader('Content-Disposition', disposition(target.name, inline));
      res.setHeader('Accept-Ranges', 'bytes');
      const range = req.headers?.range ? parseRange(req.headers.range, info.size) : null;
      if (req.headers?.range && !range) {
        telemetry?.attachment('content', false, 'ATTACHMENT_RANGE_INVALID');
        res.setHeader('Content-Range', `bytes */${info.size}`);
        return res.status(416).end();
      }
      if (range) {
        res.status(206);
        res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${info.size}`);
        res.setHeader('Content-Length', String(range.end - range.start + 1));
        telemetry?.attachment('content', true);
        createReadStream(target.file, { start: range.start, end: range.end }).pipe(res);
        return;
      }
      res.setHeader('Content-Length', String(info.size));
      telemetry?.attachment('content', true);
      createReadStream(target.file).pipe(res);
    } catch (error) {
      telemetry?.attachment('content', false, error?.code);
      fail(res, error, '读取附件失败');
    }
  });

  app.get(`${prefix}/:id/preview`, async (req, res) => {
    try {
      const target = await attachments.fileOf(req.params.id);
      if (!target) { telemetry?.attachment('preview', false, 'ATTACHMENT_NOT_FOUND'); return res.status(404).json({ error: '这个附件已经不存在了。', code: 'ATTACHMENT_NOT_FOUND' }); }
      const thumb = String(req.query?.thumb || '') === '1';
      const preferred = thumb ? target.thumbFile : target.previewFile;
      // HEIC 没有可用预览时不让浏览器直接读原图（多数浏览器解不了），客户端显示元数据卡。
      const fallback = target.kind === 'image' && !target.dangerous && target.mime !== 'image/heic' ? target.file : '';
      const file = preferred && await stat(preferred).then(info => info.isFile()).catch(() => false) ? preferred : fallback;
      if (!file) { telemetry?.attachment('preview', false, 'ATTACHMENT_NO_PREVIEW'); return res.status(415).json({ error: '这个文件没有可预览的缩略图。', code: 'ATTACHMENT_NO_PREVIEW' }); }
      const info = await stat(file);
      applySafetyHeaders(res, target.row);
      res.setHeader('Content-Type', path.extname(file) === '.webp' ? 'image/webp' : target.mime || 'application/octet-stream');
      res.setHeader('Content-Disposition', disposition(target.name, true));
      res.setHeader('Content-Length', String(info.size));
      telemetry?.attachment('preview', true);
      createReadStream(file).pipe(res);
    } catch (error) {
      telemetry?.attachment('preview', false, error?.code);
      fail(res, error, '读取附件预览失败');
    }
  });

  app.delete(`${prefix}/:id`, async (req, res) => {
    try {
      const result = await attachments.remove(req.params.id);
      publish({ type: 'attachment.removed', payload: { id: result.id, attachment: result.attachment } });
      telemetry?.attachment('remove', true);
      res.json({ ok: true, id: result.id });
    } catch (error) {
      telemetry?.attachment('remove', false, error?.code);
      fail(res, error, '删除附件失败');
    }
  });
}


export function registerAttachmentRoutes(app, { attachments, publish = () => {}, telemetry = null } = {}) {
  return registerAttachmentApi(app, { attachments, publish, telemetry, prefix: '/api/work/attachments' });
}
