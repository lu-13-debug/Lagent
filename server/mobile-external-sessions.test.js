import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { MobileGateway, registerMobileWorkRoutes } from './mobile-gateway.js';
import { createSessionActions } from './work/session-actions.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const sessions = [{
  id: 'claude-code:abc123', agentId: 'claude-code', agentName: 'Claude Code', title: '修复结算页',
  source: 'jsonl', sourcePath: 'C:\\Users\\demo\\.claude\\projects\\p\\s.jsonl', nativeId: 's-secret',
  projectPath: 'D:\\work\\secret-repo', projectName: 'secret-repo', status: 'running', phase: 'responding',
  model: 'claude-sonnet-5-5', messageCount: 3, lastMessagePreview: '已修复并通过测试',
  createdAt: '2026-12-21T09:00:00.000Z', updatedAt: '2026-12-21T10:00:00.000Z',
  tokens: { in: 30, out: 15, cacheRead: 150, cacheWrite: 20, total: 65 },
  capabilities: { messages: true, resume: true, modelSwitch: true },
  progress: { phase: 'responding', lastActivityAt: '2026-12-21T10:00:00.000Z', signals: ['file-mtime'] }
}];

test('手机只读接口：设备鉴权后可看外部会话列表与消息，不泄露本机路径，关闭时结构化返回', async t => {
  const dir = createTempDir('lagent-mobile-external-');
  const gateway = new MobileGateway({ dataDir: dir });
  const engine = { detail: () => null };
  const externalSessions = {
    snapshot: () => sessions,
    list: ({ status = '' } = {}) => ({ enabled: true, sessions: sessions.filter(item => !status || item.status === status), total: 1, generatedAt: '2026-12-21T10:00:01.000Z' }),
    get: id => sessions.find(item => item.id === id) || null,
    messages: id => id === sessions[0].id ? {
      session: sessions[0],
      messages: [{ role: 'user', kind: 'text', text: '帮我修结算页' }, { role: 'assistant', kind: 'tool', toolName: 'Read', text: '{"file_path":"src/a.ts"}' }],
      total: 2, truncated: false
    } : null,
    subscribe: () => () => {}, scan: () => {}, clear: () => {}
  };
  const build = (external) => {
    const app = express();
    app.use(express.json());
    registerMobileWorkRoutes(app, gateway, { engine, ownerId: 'owner-a', externalSessions: external });
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
    return new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve({ app, server, base: `http://127.0.0.1:${server.address().port}` })); });
  };
  const stop = ({ server }) => new Promise(resolve => server.close(resolve));
  const on = await build(externalSessions);
  const off = await build(null);
  t.after(async () => { await stop(on); await stop(off); gateway.close(); removeTempDir(dir); });

  const pair = gateway.createPair('owner-a');
  const device = gateway.claim(pair.code, '测试手机', 'actor-mobile-ext');
  const token = device.deviceToken;
  const headers = { authorization: `Bearer ${token}` };

  assert.equal((await fetch(`${on.base}/api/mobile/agent-sessions`)).status, 401);
  const listResponse = await fetch(`${on.base}/api/mobile/agent-sessions?status=running`, { headers });
  assert.equal(listResponse.status, 200);
  assert.equal(listResponse.headers.get('cache-control'), 'no-store');
  const list = await listResponse.json();
  assert.equal(list.enabled, true);
  assert.equal(list.sessions.length, 1);
  assert.equal(list.sessions[0].title, '修复结算页');
  assert.equal(list.sessions[0].projectName, 'secret-repo');
  const rawList = JSON.stringify(list);
  assert.equal(rawList.includes('secret-repo\\\\'), false, '不返回项目绝对路径');
  assert.equal(rawList.includes('.jsonl'), false, '不返回本机会话文件路径');
  assert.equal(rawList.includes('nativeId'), false);

  const detailResponse = await fetch(`${on.base}/api/mobile/agent-sessions/${encodeURIComponent(sessions[0].id)}/messages?limit=500`, { headers });
  assert.equal(detailResponse.status, 200);
  assert.equal(detailResponse.headers.get('cache-control'), 'no-store');
  const detail = await detailResponse.json();
  assert.equal(detail.messages.length, 2);
  assert.equal(detail.messages[1].toolName, 'Read');
  assert.equal(JSON.stringify(detail).includes('secret-repo\\\\'), false);
  assert.equal((await fetch(`${on.base}/api/mobile/agent-sessions/missing/messages`, { headers })).status, 404);

  const offList = await (await fetch(`${off.base}/api/mobile/agent-sessions`, { headers })).json();
  assert.deepEqual(offList, { enabled: false, sessions: [], total: 0 });
  assert.equal((await fetch(`${off.base}/api/mobile/agent-sessions/x/messages`, { headers })).status, 404);
});

function memoryStore() {
  const buckets = new Map();
  const bucket = kind => { if (!buckets.has(kind)) buckets.set(kind, new Map()); return buckets.get(kind); };
  return {
    get: (kind, id) => bucket(kind).get(id) || null,
    list: kind => [...bucket(kind).values()],
    put: (kind, row) => { bucket(kind).set(row.id, { ...row }); return row; },
    delete: (kind, id) => bucket(kind).delete(id)
  };
}

test('手机会话归档：默认关闭时列表不含归档字段且归档返回 403，开启后只返回归档状态与时间', async t => {
  const dir = createTempDir('lagent-mobile-external-archive-');
  const gateway = new MobileGateway({ dataDir: dir });
  const engine = { detail: () => null };
  const external = {
    snapshot: () => sessions,
    list: ({ agent = '', project = '', status = '', limit = 100, offset = 0 } = {}) => {
      const projectFilter = String(project || '').toLowerCase();
      const rows = sessions.filter(item => (!agent || item.agentId === agent) && (!status || item.status === status)
        && (!projectFilter || String(item.projectName || '').toLowerCase().includes(projectFilter) || String(item.projectPath || '').toLowerCase().includes(projectFilter)));
      return { enabled: true, sessions: rows.slice(offset, offset + Math.max(1, Number(limit) || 100)), total: rows.length, generatedAt: '2026-12-21T10:00:01.000Z' };
    },
    get: id => sessions.find(item => item.id === id) || null,
    messages: id => id === sessions[0].id ? { session: sessions[0], messages: [{ role: 'user', kind: 'text', text: '帮我修结算页' }], total: 1, truncated: false } : null,
    subscribe: () => () => {}, scan: () => {}, clear: () => {}
  };
  const build = (actions) => {
    const app = express();
    app.use(express.json());
    registerMobileWorkRoutes(app, gateway, { engine, ownerId: 'owner-a', externalSessions: external, sessionActions: actions });
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message, code: error.code }));
    return new Promise(resolve => { const server = app.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}` })); });
  };
  const offActions = createSessionActions({ store: memoryStore(), externalSessions: external, environment: {} });
  const onActions = createSessionActions({ store: memoryStore(), externalSessions: external, environment: { LAGENT_SESSION_ACTIONS: '1' }, now: () => Date.parse('2026-12-22T00:00:00.000Z') });
  const off = await build(offActions);
  const on = await build(onActions);
  const none = await build(null);
  t.after(async () => {
    for (const target of [off, on, none]) await new Promise(resolve => target.server.close(resolve));
    gateway.close(); removeTempDir(dir);
  });
  const pair = gateway.createPair('owner-a');
  const token = gateway.claim(pair.code, '归档手机', 'actor-mobile-archive').deviceToken;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const archivePath = `/api/mobile/agent-sessions/${encodeURIComponent(sessions[0].id)}/archive`;

  assert.equal((await fetch(`${off.base}${archivePath}`, { method: 'POST', body: '{}' })).status, 401);
  const offList = await (await fetch(`${off.base}/api/mobile/agent-sessions`, { headers })).json();
  assert.equal('archivedTotal' in offList, false);
  assert.equal('archiveFilter' in offList, false);
  assert.equal('archived' in offList.sessions[0], false, '关闭时不附加归档字段，列表行为保持不变');
  const offArchive = await fetch(`${off.base}${archivePath}`, { method: 'POST', headers, body: JSON.stringify({ archived: true }) });
  assert.equal(offArchive.status, 403);
  assert.equal((await offArchive.json()).code, 'SESSION_ACTIONS_DISABLED');
  const noneArchive = await fetch(`${none.base}${archivePath}`, { method: 'POST', headers, body: '{}' });
  assert.equal(noneArchive.status, 403);
  assert.equal((await noneArchive.json()).code, 'SESSION_ACTIONS_DISABLED');

  const archived = await fetch(`${on.base}${archivePath}`, { method: 'POST', headers, body: JSON.stringify({ archived: true }) });
  assert.equal(archived.status, 200);
  assert.equal(archived.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await archived.json(), { sessionId: sessions[0].id, archived: true, archivedAt: '2026-12-22T00:00:00.000Z' });
  const only = await (await fetch(`${on.base}/api/mobile/agent-sessions?archived=only`, { headers })).json();
  assert.equal(only.archiveFilter, 'only');
  assert.equal(only.archivedTotal, 1);
  assert.equal(only.sessions.length, 1);
  assert.equal(only.sessions[0].archived, true);
  assert.equal(JSON.stringify(only).includes('secret-repo\\\\'), false, '归档响应不泄露本机路径');
  assert.equal(JSON.stringify(only).includes('.jsonl'), false);
  const excluded = await (await fetch(`${on.base}/api/mobile/agent-sessions?project=secret-repo`, { headers })).json();
  assert.equal(excluded.sessions.length, 0, '默认排除已归档会话');
  const detail = await (await fetch(`${on.base}/api/mobile/agent-sessions/${encodeURIComponent(sessions[0].id)}/messages`, { headers })).json();
  assert.equal(detail.session.archived, true);
  const restored = await fetch(`${on.base}${archivePath}`, { method: 'POST', headers, body: JSON.stringify({ archived: false }) });
  assert.deepEqual(await restored.json(), { sessionId: sessions[0].id, archived: false, archivedAt: null });
  const projectFiltered = await (await fetch(`${on.base}/api/mobile/agent-sessions?project=SECRET-REPO`, { headers })).json();
  assert.equal(projectFiltered.sessions.length, 1, '项目筛选匹配 projectName');
  const missing = await fetch(`${on.base}/api/mobile/agent-sessions/missing/archive`, { method: 'POST', headers, body: '{}' });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'EXTERNAL_SESSION_NOT_FOUND');
});
