import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const route = (app, path, method = 'GET') => app.router.stack.find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()])?.route.stack[0].handle;
const invoke = async (app, path, req = {}) => {
  let output;
  const res = {
    statusCode: 200,
    status(value) { this.statusCode = value; return this; },
    json(value) { output = value; return this; },
    send(value) { output = value; return this; },
    type() { return this; },
    set() { return this; },
    flushHeaders() {}, write() {}, end() {}
  };
  await route(app, path, req.method || 'GET')(req, res);
  return output;
};

function fixture(t) {
  const dir = createTempDir('lagent-p1-routes-');
  const projectDir = join(dir, 'project');
  mkdirSync(projectDir, { recursive: true });
  const store = new Store(join(dir, 'data'));
  const bridge = {
    captureWindow: async () => ({ image: 'data:image/jpeg;base64,AAAA', width: 800, height: 600, title: 'Codex 会话', process: 'codex' })
  };
  const app = express();
  const executor = {
    id: 'codex', name: 'Codex', kind: 'cli', available: true, requiresDataset: false, capabilities: [],
    defaultInput: text => ({ prompt: text }), validateInput: input => input,
    start: () => ({ status: 'completed', report: { summary: 'done' }, artifacts: {} }), get: () => null
  };
  const close = registerWork(app, store, createExecutorRegistry([executor]), { workspace: dir, windowBridge: bridge });
  t.after(() => {
    close();
    store.close();
    removeTempDir(dir);
  });
  return { dir, projectDir, app, store };
}

test('P1 路由：IM 渠道、团队房间与实时观察', async t => {
  const f = fixture(t);
  assert.deepEqual((await invoke(f.app, '/api/work/im/config')).channels, []);
  const saved = await invoke(f.app, '/api/work/im/channels', { method: 'POST', body: { name: '研发群', kind: 'slack', webhookUrl: 'https://hooks.example/abc', events: ['ticket'] } });
  assert.equal(saved.channel.kind, 'slack');
  assert.equal(saved.channel.webhookHost, 'hooks.example');
  const listed = await invoke(f.app, '/api/work/im/config');
  assert.equal(listed.channels.length, 1);
  assert.doesNotMatch(JSON.stringify(listed), /hooks\.example\/abc/);
  assert.deepEqual(await invoke(f.app, '/api/work/im/channels/:id', { params: { id: saved.channel.id }, method: 'DELETE' }), { ok: true, id: saved.channel.id });

  const project = (await invoke(f.app, '/api/work/projects', { method: 'POST', body: { path: f.projectDir, name: 'P1 项目' } })).project;
  assert.ok(project.id);
  const room = (await invoke(f.app, '/api/work/projects/:id/rooms', { method: 'POST', params: { id: project.id }, body: { title: '发布联调' } })).room;
  assert.equal(room.title, '发布联调');
  assert.equal(room.projectId, project.id);
  const posted = await invoke(f.app, '/api/work/rooms/:id/messages', { method: 'POST', params: { id: room.id }, body: { text: '准备开始', agent: '我' } });
  assert.equal(posted.message.text, '准备开始');
  assert.equal((await invoke(f.app, '/api/work/rooms/:id', { params: { id: room.id } })).room.messages.at(-1).text, '准备开始');

  const live = await invoke(f.app, '/api/work/live', { method: 'POST', body: { handle: 4242, process: 'codex', title: 'Codex 会话' } });
  assert.equal(live.session.status, 'live');
  const frame = await invoke(f.app, '/api/work/live/:id/frame', { params: { id: live.session.id } });
  assert.match(frame.frame.image, /^data:image\/jpeg;base64,/);
  const taken = await invoke(f.app, '/api/work/live/:id/takeover', { method: 'POST', params: { id: live.session.id } });
  assert.equal(taken.session.status, 'takeover');
  assert.deepEqual(await invoke(f.app, '/api/work/live/:id/stop', { method: 'POST', params: { id: live.session.id } }), { ok: true, id: live.session.id });
});

test('P1-4 路由：节点清单、远程项目导入与绑定校验', async t => {
  const f = fixture(t);
  const node = {
    nodeId: 'pc-route-1', lastSeen: Date.now(),
    agents: [{ id: 'claude-code', name: 'Claude Code', kind: 'cli', capabilities: [] }],
    detected: [], features: ['files'], workspaces: ['d:/work']
  };
  f.app.locals.nodeHub = { listNodes: () => [node] };

  const listed = await invoke(f.app, '/api/work/nodes');
  assert.equal(listed.nodes.length, 1);
  assert.equal(listed.nodes[0].nodeId, 'pc-route-1');
  assert.equal(listed.nodes[0].online, true);
  assert.deepEqual(listed.nodes[0].workspaces, ['d:/work']);

  const environments = await invoke(f.app, '/api/work/environments');
  assert.equal(environments.defaultEnvironmentId, 'local');
  assert.equal(environments.environments[0].kind, 'local');
  assert.ok(environments.environments[0].capabilities.executorsAvailable >= 1);
  const remote = environments.environments.find(item => item.id === 'node:pc-route-1');
  assert.equal(remote.online, true);
  assert.deepEqual(remote.capabilities.workspaces, ['d:/work']);
  assert.equal(remote.capabilities.executors[0].name, 'Claude Code');

  const imported = (await invoke(f.app, '/api/work/projects', { method: 'POST', body: { nodeId: 'pc-route-1', path: 'D:\\work\\remote', name: '远程项目' } })).project;
  assert.equal(imported.nodeId, 'pc-route-1');
  assert.equal(imported.nodePath, 'D:/work/remote');
  assert.equal(imported.remote, true);

  const local = (await invoke(f.app, '/api/work/projects', { method: 'POST', body: { path: f.projectDir, name: '本机项目' } })).project;
  const bound = (await invoke(f.app, '/api/work/projects/:id/remote', { method: 'PUT', params: { id: local.id }, body: { nodeId: 'pc-route-1', path: 'D:\\work\\mirror' } })).project;
  assert.equal(bound.nodePath, 'D:/work/mirror');
  assert.equal(bound.path, local.path, '本机路径不被远程路径覆盖');

  await assert.rejects(
    () => invoke(f.app, '/api/work/projects', { method: 'POST', body: { nodeId: 'missing-node', path: 'D:\\work\\x' } }),
    /找不到这台电脑节点/
  );
  await assert.rejects(
    () => invoke(f.app, '/api/work/projects/:id/remote', { method: 'PUT', params: { id: local.id }, body: { nodeId: 'missing-node', path: 'D:\\work\\x' } }),
    /找不到这台电脑节点/
  );
});

test('P1 路由：Library 预览、应用与回滚', async t => {
  const f = fixture(t);
  const project = (await invoke(f.app, '/api/work/projects', { method: 'POST', body: { path: f.projectDir, name: 'Library 项目' } })).project;
  const preview = await invoke(f.app, '/api/work/projects/:id/library/preview', { params: { id: project.id }, query: {} });
  assert.equal(preview.targets.length, 3);
  assert.ok(preview.targets.every(row => row.changed));
  assert.match(preview.targets.find(row => row.id === 'claude').after, /lagent:begin/);
  const applied = await invoke(f.app, '/api/work/projects/:id/library/apply', { method: 'POST', params: { id: project.id }, body: {} });
  assert.equal(applied.sync.changed, 3);
  assert.equal(applied.sync.changedFiles.length, 3);
  const syncs = await invoke(f.app, '/api/work/projects/:id/library/syncs', { params: { id: project.id } });
  assert.equal(syncs.syncs.length, 1);
  // 第二次写入内容没有变化，不产生新文件修改。
  const again = await invoke(f.app, '/api/work/projects/:id/library/apply', { method: 'POST', params: { id: project.id }, body: {} });
  assert.equal(again.sync.changed, 0);
  const rolled = await invoke(f.app, '/api/work/projects/:id/library/rollback', { method: 'POST', params: { id: project.id }, body: { syncId: applied.sync.id } });
  assert.equal(rolled.restored.length, 3);
  const after = await invoke(f.app, '/api/work/projects/:id/library/preview', { params: { id: project.id }, query: {} });
  assert.ok(after.targets.every(row => row.changed));
});

test('能力中心路由：工具自检只读取注册信息', async t => {
  const f = fixture(t);
  const result = await invoke(f.app, '/api/work/tools/registry/:id/smoke', { method: 'POST', params: { id: 'executor:codex' } });
  assert.equal(result.smoke.passed, true);
  assert.equal(result.smoke.id, 'executor:codex');
  assert.ok(result.smoke.checks.every(check => typeof check.passed === 'boolean'));
  const missing = await invoke(f.app, '/api/work/tools/registry/:id/smoke', { method: 'POST', params: { id: 'missing:tool' } });
  assert.equal(missing.error, '工具不存在');
});

test('P1 路由：例行任务列表与参数校验', async t => {
  const f = fixture(t);
  const list = await invoke(f.app, '/api/work/routines');
  assert.deepEqual(list.routines, []);
  assert.ok(list.kinds.includes('daily-brief'));
  await assert.rejects(() => invoke(f.app, '/api/work/hooks/:token', { method: 'POST', params: { token: 'wrong' }, body: {} }), { status: 401 });
});

test('工作遥测：端点只返回聚合计数', async t => {
  const f = fixture(t);
  const snapshot = await invoke(f.app, '/api/work/telemetry');
  assert.match(snapshot.startedAt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(typeof snapshot.uptimeMs, 'number');
  assert.deepEqual(snapshot.commands, {});
  assert.deepEqual(snapshot.attachments, {});
  assert.deepEqual(snapshot.previews, {});
  assert.doesNotMatch(JSON.stringify(snapshot), /ownerId|projectId|taskId|userId/);
});
