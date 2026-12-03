import express from 'express';
import { existsSync, statSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { createMarketStore } from './store.js';
import { inspectPackage } from './package.js';

const sameSecret = (left, right) => {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * 云端公开市场：目录与安装包不需要登录，桌面端因此能从 lagent.site 读取。
 * 发布仍只接受管理员令牌；安装生命周期仍走各账号自己的 /api/work/market/*。
 */
export function registerPublicMarketRoutes(app, { dir, env = process.env } = {}) {
  if (!dir) throw new TypeError('公开市场需要共享目录');
  const store = createMarketStore({ dir });

  app.get('/api/market/plugins', (req, res) => {
    res.json({ source: 'local', url: '', plugins: store.list({ query: req.query?.q }) });
  });
  app.get('/api/market/plugins/:name', (req, res) => {
    res.json({ plugin: store.get(req.params.name) });
  });
  app.get('/api/market/packages/:name/:version', (req, res) => {
    const version = String(req.params.version || '').replace(/\.zip$/i, '');
    const file = store.packagePath(req.params.name, version);
    if (!existsSync(file)) return res.status(404).json({ error: '插件包不存在' });
    const versionMeta = store.get(req.params.name).versions.find(item => item.version === version);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', String(statSync(file).size));
    if (versionMeta?.digest) res.setHeader('X-Lagent-Digest', versionMeta.digest);
    res.sendFile(file);
  });
  // 先校验令牌再读请求体，避免未授权请求占用 25MB 上传解析。
  const requirePublisher = (req, res, next) => {
    const token = String(env.LAGENT_MARKET_ADMIN_TOKEN || '').trim();
    if (!token) return res.status(503).json({ error: '未配置 LAGENT_MARKET_ADMIN_TOKEN，当前实例不接受发布' });
    const provided = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!sameSecret(provided, token)) return res.status(403).json({ error: '发布令牌无效' });
    next();
  };
  app.post('/api/market/publish', requirePublisher, express.raw({ type: 'application/zip', limit: '25mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: '请以 application/zip 发送插件包' });
    const rawChangelog = String(req.get('x-lagent-changelog') || '');
    let changelog = rawChangelog.slice(0, 2000);
    try { changelog = decodeURIComponent(rawChangelog).slice(0, 2000); } catch { /* 非编码文本按原样保留。 */ }
    const built = await inspectPackage(req.body);
    const saved = await store.publish({ ...built, buffer: req.body, changelog });
    res.status(201).json({ ...saved, packageUrl: `/api/market/packages/${encodeURIComponent(saved.plugin.name)}/${encodeURIComponent(saved.version.version)}.zip` });
  });
}
