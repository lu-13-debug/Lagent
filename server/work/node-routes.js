import express from 'express';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { signNodeToken, verifyNodeToken } from './node-hub.js';

/**
 * 本机执行节点的 HTTP 入口。挂在应用根部（/api/node），
 * 本地模式没有登录概念，云端模式用会话注册、用节点令牌做后续请求。
 */
export function registerNodeRoutes(mount, { resolveHub, authenticate, secret, isKnownUser = () => true, now = Date.now, onExternalSessions = null } = {}) {
  if (typeof resolveHub !== 'function') throw new TypeError('节点路由需要 resolveHub');
  if (typeof authenticate !== 'function') throw new TypeError('节点路由需要 authenticate');
  if (typeof secret !== 'string' || secret.length < 16) throw new TypeError('节点路由需要至少 16 位的密钥');

  const router = express.Router();
  router.use(express.json({ limit: '2mb' }));

  // P1-4：第二台电脑用一次性配对码注册。配对码 10 分钟有效、最多注册 5 次；
  // 注册成功后节点拿到长期令牌，之后靠令牌重连，不再需要配对码。
  const PAIR_TTL_MS = 10 * 60 * 1000;
  const PAIR_MAX_USES = 5;
  const pairingCodes = new Map();
  const PAIR_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const newPairingCode = () => {
    const bytes = randomBytes(8);
    return [...bytes].map(byte => PAIR_ALPHABET[byte % PAIR_ALPHABET.length]).join('');
  };
  const prunePairingCodes = () => {
    for (const [code, entry] of pairingCodes) {
      if (entry.expiresAt <= now() || entry.uses >= PAIR_MAX_USES) pairingCodes.delete(code);
    }
    // 防止未认证请求反复生成配对码把内存撑大；正常使用只会有一两个。
    while (pairingCodes.size > 50) pairingCodes.delete(pairingCodes.keys().next().value);
  };

  const bearer = req => {
    const header = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  };

  // 校验节点令牌，并把请求绑到对应账号的工作区；节点被清理后要求重新注册。
  const nodeContext = (req, res) => {
    const claims = verifyNodeToken(secret, bearer(req), now());
    if (!claims || !isKnownUser(claims.userId)) {
      res.status(401).json({ error: '节点令牌无效或已过期', code: 'NODE_TOKEN_INVALID' });
      return null;
    }
    const hub = resolveHub(claims.userId);
    if (!hub) {
      res.status(401).json({ error: '节点令牌无效或已过期', code: 'NODE_TOKEN_INVALID' });
      return null;
    }
    const known = hub.listNodes().some(node => node.nodeId === claims.nodeId);
    if (!known) {
      res.status(409).json({ error: '节点已下线，请重新注册', code: 'NODE_UNKNOWN' });
      return null;
    }
    return { hub, ...claims };
  };

  // 已登录的电脑生成配对码；本地模式直接可用，云端要求会话。
  router.post('/pair', async (req, res, next) => {
    try {
      const userId = await authenticate(req);
      if (typeof userId !== 'string' || !userId) return res.status(401).json({ error: '请先登录后再配对第二台电脑' });
      prunePairingCodes();
      const code = newPairingCode();
      const expiresAt = now() + PAIR_TTL_MS;
      pairingCodes.set(code, { userId, expiresAt, uses: 0 });
      res.status(201).json({ code, expiresAt: new Date(expiresAt).toISOString(), maxUses: PAIR_MAX_USES });
    } catch (error) { next(error); }
  });

  router.post('/register', async (req, res, next) => {
    try {
      let userId;
      let nodeId = randomUUID();
      let pairingEntry = null;
      // 令牌优先：服务重启/断线重连时同一节点用原 nodeId 回来，排队任务可以接回队列。
      let claims = verifyNodeToken(secret, bearer(req), now());
      // 账号被删除或重建后旧令牌仍可能有效；继续认它，节点会挂在一个看不见的工作区里。
      if (claims && !isKnownUser(claims.userId)) claims = null;
      // 桌面端已登录的账号优先：换了账号后节点必须跟着会话走，否则界面永远查不到本机 Agent。
      let sessionUser = '';
      try { sessionUser = await authenticate(req); } catch { /* 没有会话时只认令牌 */ }
      if (claims && sessionUser && sessionUser !== claims.userId) claims = null;
      if (claims) {
        userId = claims.userId;
        nodeId = claims.nodeId;
      } else {
        const code = typeof req.body?.pairingCode === 'string' ? req.body.pairingCode.trim().toUpperCase() : '';
        if (code) {
          prunePairingCodes();
          const entry = pairingCodes.get(code);
          if (!entry || entry.expiresAt <= now() || entry.uses >= PAIR_MAX_USES) {
            pairingCodes.delete(code);
            return res.status(401).json({ error: '配对码无效或已过期，请回到主电脑重新生成', code: 'NODE_PAIRING_INVALID' });
          }
          pairingEntry = entry;
          userId = entry.userId;
        } else if (sessionUser) {
          userId = sessionUser;
        } else {
          userId = await authenticate(req);
        }
      }
      const hub = resolveHub(userId);
      if (!hub) return res.status(503).json({ error: '工作区暂不可用' });
      const result = hub.registerNode({ nodeId, userId, agents: req.body?.agents, detected: req.body?.detected, features: req.body?.features, workspaces: req.body?.workspaces, fresh: req.body?.fresh === true, capabilities: req.body?.capabilities, platform: req.body?.platform });
      // 注册成功才消耗一次配额：参数错误或节点暂不可用时，用户可以直接重试。
      if (pairingEntry) pairingEntry.uses++;
      const token = signNodeToken(secret, { nodeId, userId, now: now() });
      res.status(201).json({ nodeId, token, agents: result.agents });
    } catch (error) { next(error); }
  });

  // 桌面端用户通过系统文件夹对话框选中的目录：由节点令牌追加到白名单，
  // 避免为了「随便选目录」而整盘授权。只允许追加，不能借这个接口收缩。
  router.post('/workspaces', (req, res, next) => {
    try {
      const context = nodeContext(req, res);
      if (!context) return;
      const workspaces = context.hub.updateWorkspaces(context.nodeId, req.body?.workspaces);
      if (!workspaces) return res.status(409).json({ error: '节点已下线，请重新注册', code: 'NODE_UNKNOWN' });
      res.json({ workspaces });
    } catch (error) { next(error); }
  });

  router.get('/next', async (req, res, next) => {
    try {
      const context = nodeContext(req, res);
      if (!context) return;
      const wait = Number(req.query.wait);
      const kind = ['file', 'agent', 'session'].includes(req.query.kind) ? req.query.kind : undefined;
      const job = await context.hub.nextJob(context.nodeId, Number.isFinite(wait) ? wait * 1000 : 25_000, kind);
      if (!job) return res.status(204).end();
      res.json(job);
    } catch (error) { next(error); }
  });

  // 本机节点上报外部 Agent 会话摘要（只读）：云端据此渲染列表，正文仍按需从节点读取。
  router.post('/external-sessions', (req, res, next) => {
    try {
      const context = nodeContext(req, res);
      if (!context) return;
      if (typeof onExternalSessions !== 'function') return res.status(404).json({ error: '外部会话桥接未启用' });
      const result = onExternalSessions({ userId: context.userId, nodeId: context.nodeId, body: req.body || {} });
      res.json({ ok: true, accepted: Number(result?.accepted) || 0 });
    } catch (error) { next(error); }
  });

  router.post('/jobs/:id', (req, res, next) => {
    try {
      const context = nodeContext(req, res);
      if (!context) return;
      const result = context.hub.updateJob(context.nodeId, req.params.id, req.body || {});
      if (!result) return res.status(404).json({ error: '任务不存在' });
      res.json(result);
    } catch (error) { next(error); }
  });

  // 文件回传：节点把原始字节 POST 上来，落盘成临时文件，再交给等待中的手机预览/下载请求。
  router.post('/files/:id', express.raw({ type: 'application/octet-stream', limit: '80mb' }), async (req, res, next) => {
    let dir = '';
    try {
      const context = nodeContext(req, res);
      if (!context) return;
      const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (!body.length) return res.status(400).json({ error: '文件内容为空' });
      dir = await mkdtemp(path.join(tmpdir(), 'lagent-node-file-'));
      const file = path.join(dir, 'payload');
      await writeFile(file, body, { mode: 0o600 });
      let name = '';
      try { name = decodeURIComponent(String(req.headers['x-lagent-name'] || '')); } catch { name = ''; }
      const mime = String(req.headers['x-lagent-mime'] || 'application/octet-stream');
      const cleanup = () => rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => {});
      const delivered = context.hub.deliverFile(context.nodeId, req.params.id, {
        path: file,
        name: name.slice(0, 200) || 'file',
        mime: mime.slice(0, 200),
        size: body.length
      }, cleanup);
      if (!delivered) {
        await cleanup();
        return res.status(404).json({ error: '文件请求不存在或已过期' });
      }
      res.json({ ok: true, size: body.length });
    } catch (error) { next(error); }
  });

  router.delete('/register', (req, res) => {
    const context = nodeContext(req, res);
    if (!context) return;
    context.hub.unregisterNode(context.nodeId);
    res.json({ ok: true });
  });

  mount.use(router);
  return router;
}
