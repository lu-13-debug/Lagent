import express from 'express';
import { createReadStream } from 'node:fs';

const headerText = (value, max = 400) => {
  if (typeof value !== 'string' || !value) return '';
  try { return decodeURIComponent(value).slice(0, max); } catch { return value.slice(0, max); }
};

// 参考库路由：上传走二进制流，避免受全局 128KB JSON 限制；其它元数据走 JSON。
export function registerReferenceRoutes(app, { references } = {}) {
  if (!references) throw new TypeError('参考库路由需要参考服务');
  app.get('/api/work/projects/:id/references', (req, res) => res.json(references.list(req.params.id)));
  app.post('/api/work/projects/:id/references', (req, res) => {
    res.status(201).json({ reference: references.add(req.params.id, req.body || {}) });
  });
  app.post('/api/work/projects/:id/references/upload', express.raw({ type: () => true, limit: '48mb' }), (req, res) => {
    const kind = headerText(req.headers['x-reference-kind']) === 'video' ? 'video' : 'image';
    const name = headerText(req.headers['x-reference-name'], 160);
    const mime = headerText(req.headers['x-reference-mime'], 80);
    const purpose = headerText(req.headers['x-reference-purpose'], 40);
    const note = headerText(req.headers['x-reference-note'], 600);
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const reference = references.add(req.params.id, { kind, name, mime, purpose, note, source: 'upload', buffer: body });
    res.status(201).json({ reference });
  });
  app.patch('/api/work/projects/:id/references/:refId', (req, res) => {
    res.json({ reference: references.update(req.params.id, req.params.refId, req.body || {}) });
  });
  app.post('/api/work/projects/:id/references/:refId/analyze', async (req, res) => {
    res.json({ reference: await references.analyze(req.params.id, req.params.refId) });
  });
  app.delete('/api/work/projects/:id/references/:refId', (req, res) => {
    res.json(references.remove(req.params.id, req.params.refId));
  });
  app.get('/api/work/projects/:id/references/:refId/content', (req, res) => {
    const target = references.contentOf(req.params.id, req.params.refId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(target.name || 'reference')}`);
    res.type(target.mime || 'application/octet-stream');
    createReadStream(target.file).pipe(res);
  });
}
