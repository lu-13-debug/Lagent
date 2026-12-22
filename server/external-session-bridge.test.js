import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { createNodeHub } from './work/node-hub.js';
import { registerNodeRoutes } from './work/node-routes.js';
import { createExternalSessionBridge } from './work/external-session-bridge.js';
import { createExecutorRegistry } from './work/executors/index.js';

const cliAgent = { id: 'claude-code', name: 'Claude Code', kind: 'cli' };

function memoryStore() {
  const rows = new Map();
  return {
    subscribe: () => () => {},
    put: (kind, body) => { rows.set(`${kind}:${body.id}`, structuredClone(body)); return body; },
    get: (kind, id) => (rows.has(`${kind}:${id}`) ? structuredClone(rows.get(`${kind}:${id}`)) : null),
    list: kind => [...rows.entries()].filter(([key]) => key.startsWith(`${kind}:`)).map(([, body]) => structuredClone(body)),
    delete: (kind, id) => rows.delete(`${kind}:${id}`)
  };
}

const sampleSession = (id, extra = {}) => ({
  id,
  agentId: 'claude-code',
  agentName: 'Claude Code',
  source: 'jsonl',
  sourcePath: `/home/u/.claude/projects/demo/${id}.jsonl`,
  nativeId: id,
  projectPath: '/home/u/demo',
  projectName: 'demo',
  title: '修复登录页',
  createdAt: '2026-12-22T01:00:00.000Z',
  updatedAt: '2026-12-22T02:00:00.000Z',
  status: 'running',
  phase: 'thinking',
  model: 'claude-sonnet',
  messageCount: 12,
  lastMessagePreview: '正在检查路由',
  tokens: { in: 100, out: 20, cacheRead: 5, cacheWrite: 0, total: 125 },
  ...extra
});

test('外部会话桥接：摘要按账号隔离，字段白名单清洗，正文按需从节点读取', async () => {
  let clock = Date.parse('2026-12-22T03:00:00.000Z');
  const bridge = createExternalSessionBridge({ now: () => clock });
  const service = bridge.serviceFor('u1', {
    requestMessages: async request => ({ session: sampleSession(request.id), messages: [{ role: 'user', kind: 'text', text: '你好', ts: '2026-12-22T01:00:00.000Z', secret: 'drop' }, { role: 'hacker', kind: 'weird', text: 'x'.repeat(9000) }], total: 3, truncated: true })
  });

  // 没有节点上报前保持关闭，行为与未启用一致。
  assert.equal(service.enabled, false);
  assert.deepEqual(service.list(), { enabled: false, sessions: [], total: 0, generatedAt: '2026-12-22T03:00:00.000Z' });
  assert.equal(service.get('s-1'), null);
  assert.equal(await service.messages('s-1'), null);

  const pushed = bridge.push({
    userId: 'u1',
    nodeId: 'node-1',
    body: { generatedAt: '2026-12-22T02:59:00.000Z', sessions: [sampleSession('s-1'), sampleSession('s-2', { agentId: 'codex', status: 'ended', title: '重构结算' }), { title: '缺少 id' }], extra: 'ignored' }
  });
  assert.deepEqual(pushed, { accepted: 2 });
  assert.equal(service.enabled, true);
  assert.equal(service.list().total, 2);
  assert.equal(service.list({ agent: 'codex' }).sessions[0].id, 's-2');
  assert.equal(service.list({ status: 'running' }).total, 1);
  assert.equal(service.list({ q: '结算' }).sessions[0].id, 's-2');
  assert.equal(service.list({ project: 'demo' }).total, 2);
  assert.equal(service.list({ limit: 1, offset: 1 }).sessions[0].id, 's-2');

  // 别的账号看不到 u1 的节点摘要。
  const other = bridge.serviceFor('u2');
  assert.equal(other.enabled, false);
  assert.equal(other.list().total, 0);

  const detail = await service.messages('s-1', { limit: 50 });
  assert.equal(detail.session.id, 's-1');
  assert.equal(detail.total, 3);
  assert.equal(detail.truncated, true);
  assert.equal(detail.messages[0].text, '你好');
  assert.equal(detail.messages[0].secret, undefined, '只保留白名单字段');
  assert.equal(detail.messages[1].role, 'assistant');
  assert.equal(detail.messages[1].kind, 'text');
  assert.equal(detail.messages[1].text.length, 8000);
  assert.equal(await service.messages('missing'), null);

  // 订阅只在推送时收到当前账号的快照。
  const seen = [];
  const unsubscribe = service.subscribe(payload => seen.push(payload.total));
  bridge.push({ userId: 'u1', nodeId: 'node-1', body: { sessions: [sampleSession('s-3')] } });
  unsubscribe();
  bridge.push({ userId: 'u1', nodeId: 'node-1', body: { sessions: [] } });
  assert.deepEqual(seen, [1]);
  assert.equal(service.enabled, true, '节点上报空列表后仍视为已启用');
});

test('外部会话桥接：节点任务经 /api/node 领取并回传正文，离线或未开启时给出可读错误', async t => {
  const store = memoryStore();
  const registry = createExecutorRegistry([{ id: 'model', name: 'Lagent', kind: 'model', available: true, validateInput: value => value, start: () => ({ id: 'x' }), get: () => null }]);
  const hub = createNodeHub({ store, registry, engine: { policy: () => ({ allowedExecutors: ['model'] }), updatePolicy: () => {} } });
  const secret = 's'.repeat(32);
  const bridge = createExternalSessionBridge();
  const requested = [];
  const app = express();
  const nodeRouter = express.Router();
  app.use('/api/node', nodeRouter);
  app.use(express.json({ limit: '128kb' }));
  registerNodeRoutes(nodeRouter, { resolveHub: () => hub, authenticate: () => 'u1', secret, onExternalSessions: payload => bridge.push(payload) });
  app.get('/messages/:userId/:id', async (req, res) => {
    const service = bridge.serviceFor(req.params.userId, {
      requestMessages: async ({ nodeId, id, limit }) => {
        requested.push({ nodeId, id, limit });
        return hub.requestSession(nodeId, { op: 'messages', id, limit });
      }
    });
    try {
      const result = await service.messages(req.params.id, { limit: Number(req.query.limit) || 200 });
      if (!result) return res.status(404).json({ error: '会话不存在或外部会话功能未开启' });
      res.json(result);
    } catch (error) { res.status(error.status || 502).json({ error: error.message, code: error.code }); }
  });
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); hub.close(); });

  // 没带 external-sessions 能力的节点：上报被拒绝，读正文提示开启开关。
  const oldReg = await (await fetch(`${base}/api/node/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agents: [cliAgent], features: ['files'] }) })).json();
  const oldPush = await fetch(`${base}/api/node/external-sessions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${oldReg.token}` }, body: JSON.stringify({ sessions: [sampleSession('old-1')] }) });
  assert.equal(oldPush.status, 200);
  const missing = await fetch(`${base}/messages/u1/old-1`);
  assert.equal(missing.status, 409);
  assert.equal((await missing.json()).code, 'NODE_SESSIONS_UNSUPPORTED');
  requested.length = 0;
  hub.unregisterNode(oldReg.nodeId);

  const reg = await (await fetch(`${base}/api/node/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ agents: [cliAgent], features: ['files', 'external-sessions'] }) })).json();
  const auth = { 'content-type': 'application/json', authorization: `Bearer ${reg.token}` };
  assert.equal((await fetch(`${base}/api/node/external-sessions`, { method: 'POST', headers: {}, body: JSON.stringify({ sessions: [] }) })).status, 401, '必须带节点令牌');
  const pushed = await fetch(`${base}/api/node/external-sessions`, { method: 'POST', headers: auth, body: JSON.stringify({ sessions: [sampleSession('s-live')], generatedAt: '2026-12-22T02:00:00.000Z' }) });
  assert.deepEqual(await pushed.json(), { ok: true, accepted: 1 });
  assert.equal(bridge.serviceFor('u1').list().total, 1);
  assert.equal(bridge.serviceFor('u2').enabled, false);

  // 页面请求正文 → 节点领到 session 任务 → 回传结果 → 页面拿到消息。
  const pending = fetch(`${base}/messages/u1/s-live?limit=20`);
  let job = null;
  for (let i = 0; i < 50 && !job; i++) {
    const next = await fetch(`${base}/api/node/next?wait=0&kind=session`, { headers: { authorization: `Bearer ${reg.token}` } });
    if (next.status === 200) job = (await next.json()).job;
    else await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.ok(job, '节点应能领到会话读取任务');
  assert.equal(job.kind, 'session');
  assert.deepEqual(job.session, { op: 'messages', id: 's-live', limit: 20 });
  const done = await fetch(`${base}/api/node/jobs/${job.id}`, { method: 'POST', headers: auth, body: JSON.stringify({ status: 'completed', result: { session: sampleSession('s-live'), messages: [{ role: 'assistant', kind: 'text', text: '已完成修复' }], total: 1, truncated: false } }) });
  assert.equal(done.status, 200);
  const answer = await pending;
  assert.equal(answer.status, 200);
  const body = await answer.json();
  assert.equal(body.session.id, 's-live');
  assert.equal(body.messages[0].text, '已完成修复');
  assert.deepEqual(requested, [{ nodeId: reg.nodeId, id: 's-live', limit: 20 }]);
  // 会话任务不进入 Agent 任务列表。
  assert.equal(store.list('task').length, 0);

  // 节点读取失败时返回 422 与节点给出的原因。
  const failing = fetch(`${base}/messages/u1/s-live`);
  let failJob = null;
  for (let i = 0; i < 50 && !failJob; i++) {
    const next = await fetch(`${base}/api/node/next?wait=0&kind=session`, { headers: { authorization: `Bearer ${reg.token}` } });
    if (next.status === 200) failJob = (await next.json()).job;
    else await new Promise(resolve => setTimeout(resolve, 20));
  }
  await fetch(`${base}/api/node/jobs/${failJob.id}`, { method: 'POST', headers: auth, body: JSON.stringify({ status: 'failed', error: '会话文件已被删除' }) });
  const failed = await failing;
  assert.equal(failed.status, 422);
  assert.deepEqual(await failed.json(), { error: '会话文件已被删除', code: 'NODE_SESSION_FAILED' });

  // 节点下线时等待中的正文请求立刻失败而不是挂满超时。
  const offline = fetch(`${base}/messages/u1/s-live`);
  for (let i = 0; i < 50 && !hub.listNodes().length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  await new Promise(resolve => setTimeout(resolve, 50));
  hub.unregisterNode(reg.nodeId);
  const offlineAnswer = await offline;
  assert.equal(offlineAnswer.status, 503);
  assert.deepEqual(await offlineAnswer.json(), { error: '本机节点已离线', code: 'NODE_OFFLINE' });
});
