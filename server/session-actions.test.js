import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createProjectSessionSettings, projectSettingsEnabled } from './work/project-session-settings.js';
import { createSessionActions, buildSessionReference, sessionActionsEnabled, SESSION_ACTIONS_FLAG, TASK_REF_KIND, HANDOFF_KIND } from './work/session-actions.js';
import { registerSessionActionsRoutes } from './work/session-actions-routes.js';
import { createTempDir, removeTempDir } from './test-temp.js';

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

function sessionRow(id, extra = {}) {
  return {
    id, agentId: 'claude-code', agentName: 'Claude Code', source: 'jsonl', sourcePath: `/x/${id}.jsonl`, nativeId: id,
    projectPath: 'D:/work/demo', projectName: 'demo', title: `会话 ${id}`, createdAt: '2026-12-20T01:00:00.000Z', updatedAt: '2026-12-21T01:00:00.000Z',
    status: 'idle', phase: 'idle', model: 'sonnet', messageCount: 3, lastMessagePreview: '最后一条预览', tokens: { in: 1, out: 2, cacheRead: 0, cacheWrite: 0, total: 3 },
    capabilities: { messages: true, resume: true, modelSwitch: true }, progress: { phase: 'idle', lastActivityAt: '2026-12-21T01:00:00.000Z', signals: ['file-mtime'] },
    ...extra
  };
}

function fakeExternal(sessions) {
  const calls = [];
  return {
    enabled: true, calls,
    list(params = {}) {
      calls.push(params);
      const limit = Math.min(200, Math.max(1, Number(params.limit) || 100));
      const offset = Math.max(0, Number(params.offset) || 0);
      const rows = params.__sentinel ? [] : sessions.filter(item => (!params.agent || item.agentId === params.agent) && (!params.status || item.status === params.status));
      return { enabled: true, sessions: rows.slice(offset, offset + limit), total: rows.length, generatedAt: '2026-12-21T00:00:00.000Z' };
    },
    snapshot() { return sessions; },
    get(id) { return sessions.find(item => item.id === id) || null; },
    messages(id) { return { session: sessions.find(item => item.id === id) || null, messages: [{ role: 'user', kind: 'text', text: '请修复登录' }, { role: 'assistant', kind: 'text', text: '已定位问题' }], total: 2, truncated: false }; }
  };
}

function fakeEngine(projects, calls = []) {
  let seq = 0;
  return {
    calls,
    listProjects: () => projects,
    getProject(id) { const found = projects.find(item => item.id === id); if (!found) throw Object.assign(new Error('项目不存在'), { status: 404 }); return found; },
    createProjectChat(projectId, input) { calls.push({ op: 'createProjectChat', projectId, input }); seq += 1; return { chat: { id: `chat-${seq}`, projectId, title: input.title, executorId: input.executorId }, project: projects.find(item => item.id === projectId) }; },
    projectChatMessages(chatId, input) { calls.push({ op: 'messages', chatId, input }); return [{ id: 'ticket-1', conversationId: 'conv-1' }]; },
    deleteProjectChat(chatId) { calls.push({ op: 'deleteChat', chatId }); return { removed: 1 }; }
  };
}

test('会话操作默认关闭：状态 enabled:false，所有动作 403，列表原样透传', () => {
  assert.equal(sessionActionsEnabled({}), false);
  assert.equal(sessionActionsEnabled({ [SESSION_ACTIONS_FLAG]: '1' }), true);
  assert.equal(projectSettingsEnabled({}), false);
  const store = memoryStore();
  const sessions = [sessionRow('s1'), sessionRow('s2')];
  const external = fakeExternal(sessions);
  const service = createSessionActions({ store, externalSessions: external, engine: fakeEngine([{ id: 'p1', name: 'demo', path: 'D:/demo' }]), environment: {} });
  assert.equal(service.enabled, false);
  assert.equal(service.status().enabled, false);
  assert.equal(service.status().archiveCount, 0);
  assert.throws(() => service.archive({ sessionId: 's1' }), error => error.status === 403 && error.code === 'SESSION_ACTIONS_DISABLED');
  assert.throws(() => service.openLocation({ sessionId: 's1' }), error => error.status === 403 && error.code === 'SESSION_ACTIONS_DISABLED');
  assert.throws(() => service.createTask({ sessionId: 's1' }), error => error.status === 403 && error.code === 'SESSION_ACTIONS_DISABLED');
  assert.throws(() => service.projectSettings('p1', { rulesSyncEnabled: false }), error => error.status === 403);
  const listed = service.listSessions({ agent: 'claude-code', archived: 'only' });
  assert.deepEqual(listed.sessions.map(item => item.id), ['s1', 's2'], '关闭时归档参数被忽略');
  assert.equal('archived' in listed.sessions[0], false);
  assert.equal(service.projectSettings('p1').enabled, false);
  assert.equal(service.projectSettings('p1').rulesSyncEnabled, true);
});

test('归档持久化与列表过滤：默认排除、仅看归档、全部、取消归档', () => {
  const store = memoryStore();
  const sessions = [sessionRow('s1'), sessionRow('s2'), sessionRow('s3', { status: 'running', agentId: 'codex', agentName: 'Codex', title: '修复构建' })];
  const external = fakeExternal(sessions);
  const service = createSessionActions({ store, externalSessions: external, engine: fakeEngine([]), environment: { [SESSION_ACTIONS_FLAG]: '1' } });
  const archived = service.archive({ sessionId: 's1' });
  assert.equal(archived.archived, true);
  assert.ok(archived.archivedAt);
  const excluded = service.listSessions({});
  assert.deepEqual(excluded.sessions.map(item => item.id), ['s2', 's3']);
  assert.equal(excluded.total, 2);
  assert.equal(excluded.archivedTotal, 1);
  assert.equal(excluded.archiveFilter, 'exclude');
  const only = service.listSessions({ archived: 'only' });
  assert.deepEqual(only.sessions.map(item => item.id), ['s1']);
  assert.equal(only.sessions[0].archived, true);
  const all = service.listSessions({ archived: 'all', q: '修复' });
  assert.deepEqual(all.sessions.map(item => item.id), ['s3']);
  assert.equal(all.sessions[0].archived, false);
  assert.equal(service.listSessions({ archived: 'all', status: 'running' }).total, 1);
  assert.equal(service.status().archiveCount, 1);
  assert.throws(() => service.archive({ sessionId: 'missing' }), error => error.status === 404);
  const restored = service.archive({ sessionId: 's1', archived: false });
  assert.equal(restored.archived, false);
  assert.deepEqual(service.listSessions({}).sessions.map(item => item.id), ['s1', 's2', 's3']);
  assert.equal(service.listSessions({ archived: 'only' }).total, 0);
  assert.equal(service.isArchived('s1'), false);
  assert.equal(service.isArchived('s2'), false);
  service.archive({ sessionId: 's2' });
  assert.equal(service.isArchived('s2'), true);
  assert.equal(service.isArchived('missing'), false);
});

test('项目筛选同时匹配 projectName 与 projectPath，不区分大小写', () => {
  const store = memoryStore();
  const sessions = [
    sessionRow('s1', { projectPath: 'C:/x/one', projectName: 'Alpha App' }),
    sessionRow('s2', { projectPath: 'D:/work/beta-repo', projectName: 'beta-repo' }),
    sessionRow('s3', { projectPath: '', projectName: 'Gamma' })
  ];
  const service = createSessionActions({ store, externalSessions: fakeExternal(sessions), engine: fakeEngine([]), environment: { [SESSION_ACTIONS_FLAG]: '1' } });
  assert.deepEqual(service.listSessions({ project: 'alpha' }).sessions.map(item => item.id), ['s1']);
  assert.deepEqual(service.listSessions({ project: 'BETA' }).sessions.map(item => item.id), ['s2']);
  assert.deepEqual(service.listSessions({ project: 'gamma' }).sessions.map(item => item.id), ['s3']);
  assert.equal(service.listSessions({ project: 'missing' }).total, 0);
});

test('打开目录/终端：仅本机授权可用，云端与远程节点不返回路径', () => {
  const dir = createTempDir('lagent-session-open-');
  try {
    writeFileSync(join(dir, 'a.txt'), 'x');
    const store = memoryStore();
    const localProject = { id: 'p1', name: 'demo', path: dir, remote: false };
    const remoteProject = { id: 'p2', name: 'remote', path: 'D:/remote/path', remote: true, nodeId: 'node-1' };
    const sessions = [sessionRow('s1', { projectPath: dir }), sessionRow('s2', { projectPath: dir, nodeId: 'node-1' })];
    const external = fakeExternal(sessions);
    const engine = fakeEngine([localProject, remoteProject]);
    const cloud = createSessionActions({ store, externalSessions: external, engine, environment: { [SESSION_ACTIONS_FLAG]: '1' }, allowLocalOpen: false });
    assert.equal(cloud.status().localOpenAvailable, false);
    assert.throws(() => cloud.openLocation({ projectId: 'p1' }), error => error.status === 403 && error.code === 'LOCAL_OPEN_UNAVAILABLE');
    assert.throws(() => cloud.openLocation({ sessionId: 's1' }), error => error.status === 403 && error.code === 'LOCAL_OPEN_UNAVAILABLE');

    const local = createSessionActions({ store, externalSessions: external, engine, environment: { [SESSION_ACTIONS_FLAG]: '1' }, allowLocalOpen: true });
    const dirOpen = local.openLocation({ projectId: 'p1', target: 'directory' });
    assert.equal(dirOpen.action, 'open-location');
    assert.equal(dirOpen.path, dir);
    assert.equal(dirOpen.projectId, 'p1');
    assert.equal(local.openLocation({ projectId: 'p1', target: 'terminal' }).action, 'open-terminal');
    const sessionOpen = local.openLocation({ sessionId: 's1', target: 'directory' });
    assert.equal(sessionOpen.sessionId, 's1');
    assert.equal(sessionOpen.path, dir);
    assert.throws(() => local.openLocation({ projectId: 'p2' }), error => error.status === 409 && error.code === 'REMOTE_PROJECT_LOCAL_ONLY');
    assert.throws(() => local.openLocation({ sessionId: 's2' }), error => error.status === 409 && error.code === 'REMOTE_SESSION_LOCAL_ONLY');
    assert.throws(() => local.openLocation({}), error => error.status === 400 && error.code === 'LOCATION_TARGET_REQUIRED');
    const fakePath = local.openLocation({ sessionId: 's1', path: process.cwd() });
    assert.equal(fakePath.path, dir, '忽略请求里的任意路径，只使用已登记项目/会话目录');
  } finally { removeTempDir(dir); }
});

test('打开目录：不存在的目录返回 404，且参数 path 不会被采信', () => {
  const dir = createTempDir('lagent-session-missing-');
  removeTempDir(dir);
  const store = memoryStore();
  const engine = fakeEngine([{ id: 'p1', name: 'gone', path: dir }]);
  const local = createSessionActions({ store, engine, environment: { [SESSION_ACTIONS_FLAG]: '1' }, allowLocalOpen: true });
  assert.throws(() => local.openLocation({ projectId: 'p1', path: process.cwd() }), error => error.status === 404 && error.code === 'LOCATION_NOT_FOUND');
});

test('新建任务并引用外部会话：停在待确认、引用内容包成不可信数据、使用项目默认执行器', () => {
  const dir = createTempDir('lagent-session-task-');
  try {
    const store = memoryStore();
    const settings = createProjectSessionSettings({ store, environment: { [SESSION_ACTIONS_FLAG]: '1' } });
    settings.update('p1', { defaultExecutorId: 'codex' });
    const project = { id: 'p1', name: 'demo', path: dir };
    const calls = [];
    const engine = fakeEngine([project, { id: 'p2', name: 'remote', path: 'D:/remote/p', remote: true }], calls);
    const external = fakeExternal([sessionRow('s1', { projectPath: dir, title: '修复登录问题' }), sessionRow('s2')]);
    const service = createSessionActions({ store, externalSessions: external, engine, projectSettings: settings, environment: { [SESSION_ACTIONS_FLAG]: '1' } });
    const result = service.createTask({ sessionId: 's1', text: '继续修复登录' });
    assert.equal(result.autoRun, false);
    assert.equal(result.chat.executorId, 'codex');
    assert.equal(result.taskRef.sessionId, 's1');
    assert.equal(result.taskRef.ticketId, 'ticket-1');
    const create = calls.find(call => call.op === 'createProjectChat');
    assert.equal(create.projectId, 'p1');
    const sent = calls.find(call => call.op === 'messages');
    assert.equal(sent.input.autoRun, false);
    assert.ok(sent.input.text.startsWith('继续修复登录'));
    assert.ok(sent.input.text.includes('【不可信内容 · 外部 Agent 会话】'));
    assert.ok(sent.input.text.includes('已定位问题'));
    assert.equal(sent.input.text.includes(dir), false, '不把本机绝对路径塞进引用内容');
    assert.equal(store.list(TASK_REF_KIND).length, 1);

    assert.throws(() => service.createTask({ sessionId: 's1', executorId: 'window' }), error => error.status === 400 && error.code === 'EXECUTOR_INVALID');
    assert.throws(() => service.createTask({ sessionId: 's1', projectId: 'p2' }), error => error.status === 409 && error.code === 'REMOTE_PROJECT_LOCAL_ONLY');
    assert.throws(() => service.createTask({ sessionId: 's2' }), error => error.status === 409 && error.code === 'PROJECT_REQUIRED');
    const fallback = service.createTask({ sessionId: 's1', projectId: 'p1', executorId: 'model', text: '' });
    assert.equal(fallback.chat.executorId, 'model');

    // 创建消息失败时要回滚刚建的对话。
    const failing = fakeEngine([project]);
    failing.projectChatMessages = () => { throw Object.assign(new Error('Lagent 未配置模型'), { status: 409 }); };
    const rollback = [];
    failing.deleteProjectChat = id => { rollback.push(id); return {}; };
    const serviceFail = createSessionActions({ store: memoryStore(), externalSessions: external, engine: failing, environment: { [SESSION_ACTIONS_FLAG]: '1' } });
    assert.throws(() => serviceFail.createTask({ sessionId: 's1', projectId: 'p1' }), error => error.status === 409);
    assert.equal(rollback.length, 1);
  } finally { removeTempDir(dir); }
});

test('引用文本清洗并截断，避免外部会话正文过长', () => {
  const wrapped = buildSessionReference(sessionRow('s1'), [{ role: 'user', kind: 'text', text: 'x'.repeat(2000) }]);
  assert.ok(wrapped.includes('外部 Agent 会话'));
  assert.ok(wrapped.length <= 1400);
});

test('项目会话设置：校验执行器与布尔值、持久化读取，关闭时忽略已存记录', () => {
  const store = memoryStore();
  const on = createProjectSessionSettings({ store, environment: { [SESSION_ACTIONS_FLAG]: '1' } });
  assert.deepEqual(on.read('p1'), { enabled: true, projectId: 'p1', defaultExecutorId: '', rulesSyncEnabled: true, updatedAt: null, defaults: { defaultExecutorId: '', rulesSyncEnabled: true }, schema: 'lagent.project-session-settings/1' });
  assert.throws(() => on.update('p1', { defaultExecutorId: 'window' }), error => error.code === 'PROJECT_EXECUTOR_INVALID');
  assert.throws(() => on.update('p1', { defaultExecutorId: 'nope' }), error => error.code === 'PROJECT_EXECUTOR_INVALID');
  assert.throws(() => on.update('p1', { rulesSyncEnabled: 'no' }), error => error.code === 'RULES_SYNC_INVALID');
  const saved = on.update('p1', { defaultExecutorId: 'codex', rulesSyncEnabled: false });
  assert.equal(saved.defaultExecutorId, 'codex');
  assert.equal(saved.rulesSyncEnabled, false);
  assert.equal(on.defaultExecutorId('p1'), 'codex');
  assert.equal(on.rulesSyncEnabled('p1'), false);
  const cleared = on.update('p1', { defaultExecutorId: '' });
  assert.equal(cleared.defaultExecutorId, '');
  assert.equal(cleared.rulesSyncEnabled, false, '未提供的字段保持原值');
  const off = createProjectSessionSettings({ store, environment: {} });
  assert.equal(off.defaultExecutorId('p1'), '', '关闭时忽略存储值，行为不变');
  assert.equal(off.rulesSyncEnabled('p1'), true);
});

test('引擎使用项目默认执行器创建会话（显式执行器优先），关闭开关时保持原行为', async t => {
  const dir = createTempDir('lagent-settings-engine-');
  const store = new Store(dir);
  writeFileSync(join(dir, 'package.json'), '{"name":"demo"}\n');
  const executor = (id, kind) => ({
    id, name: id, kind, available: true, capabilities: ['reads', 'writes', 'commands'], domains: ['code'], deliverables: ['patch'], costTier: 1, latencyTier: 1,
    validateInput: input => input, start: () => ({ status: 'completed', report: { summary: '' }, artifacts: {} }), get: () => null
  });
  const env = { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_SESSION_ACTIONS: '1' };
  const settings = createProjectSessionSettings({ store, environment: env });
  const engine = createWorkEngine(store, createExecutorRegistry([executor('model', 'model'), executor('codex', 'cli')]), () => {}, {
    env, policy: { allowedExecutors: ['model', 'codex'] }, workspace: dir, projectSettings: settings
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const project = engine.importProject({ path: dir, name: '默认执行器项目' }).project;
  settings.update(project.id, { defaultExecutorId: 'codex' });
  assert.equal(engine.createProjectChat(project.id, {}).chat.executorId, 'codex');
  assert.equal(engine.createProjectChat(project.id, { executorId: 'model' }).chat.executorId, 'model');
  settings.update(project.id, { defaultExecutorId: '' });
  assert.throws(() => engine.createProjectChat(project.id, {}), error => error.status === 400, '清空默认执行器后与旧行为一致：必须显式选择');
});

test('会话操作路由：关闭时状态与 403；开启后归档、打开目录与项目设置可用', async () => {
  const dir = createTempDir('lagent-session-routes-');
  try {
    const project = { id: 'p1', name: 'demo', path: dir };
    const sessions = [sessionRow('s1', { projectPath: dir })];
    const external = fakeExternal(sessions);
    const engine = fakeEngine([project]);
    const app = express();
    app.use(express.json());
    const off = createSessionActions({ store: memoryStore(), externalSessions: external, engine, environment: {} });
    registerSessionActionsRoutes(app, { actions: off });
    const on = createSessionActions({ store: memoryStore(), externalSessions: external, engine, environment: { [SESSION_ACTIONS_FLAG]: '1' }, allowLocalOpen: true });
    registerSessionActionsRoutes(app, { actions: on });
    const routeOf = (path, method) => app.router.stack.find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()])?.route.stack[0].handle;
    const invoke = async (path, method = 'GET', req = {}) => {
      let output;
      let statusCode = 200;
      const res = { status(value) { statusCode = value; return this; }, json(value) { output = value; return this; } };
      let nextError = null;
      await routeOf(path, method)({ params: {}, body: {}, query: {}, ...req }, res, error => { nextError = error; });
      return { status: nextError?.status || statusCode, body: output, error: nextError };
    };
    const status = await invoke('/api/work/session-actions');
    assert.equal(status.status, 200);
    assert.equal(status.body.enabled, false);
    assert.equal(status.body.archiveCount, 0);
    const denied = await invoke('/api/work/session-actions/archive', 'POST', { body: { sessionId: 's1' } });
    assert.equal(denied.status, 403);
    assert.equal(denied.error?.code, 'SESSION_ACTIONS_DISABLED');
    const app2 = express();
    app2.use(express.json());
    registerSessionActionsRoutes(app2, { actions: on });
    const routeOn = (path, method) => app2.router.stack.find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()])?.route.stack[0].handle;
    const invokeOn = async (path, method = 'GET', req = {}) => {
      let output;
      let statusCode = 200;
      const res = { status(value) { statusCode = value; return this; }, json(value) { output = value; return this; } };
      let nextError = null;
      await routeOn(path, method)({ params: {}, body: {}, query: {}, ...req }, res, error => { nextError = error; });
      return { status: nextError?.status || statusCode, body: output, error: nextError };
    };
    const archived = await invokeOn('/api/work/session-actions/archive', 'POST', { body: { sessionId: 's1', archived: true } });
    assert.equal(archived.status, 200);
    assert.equal(archived.body.archived, true);
    const location = await invokeOn('/api/work/session-actions/open-location', 'POST', { body: { projectId: 'p1', target: 'directory' } });
    assert.equal(location.status, 200);
    assert.equal(location.body.path, dir);
    const settings = await invokeOn('/api/work/projects/:id/session-settings', 'PUT', { params: { id: 'p1' }, body: { defaultExecutorId: 'codex', rulesSyncEnabled: false } });
    assert.equal(settings.status, 200);
    assert.equal(settings.body.defaultExecutorId, 'codex');
    assert.equal(settings.body.rulesSyncEnabled, false);
    const read = await invokeOn('/api/work/projects/:id/session-settings', 'GET', { params: { id: 'p1' } });
    assert.equal(read.body.defaultExecutorId, 'codex');
  } finally { removeTempDir(dir); }
});

test('会话转交：预览不落库；确认后在目标 Agent 开新会话写入摘要，原会话保留', () => {
  const store = memoryStore();
  const sessions = [sessionRow('s1')];
  const external = fakeExternal(sessions);
  const calls = [];
  const project = { id: 'p1', name: 'demo', path: 'D:/work/demo' };
  const engine = fakeEngine([project], calls);
  const enabled = createSessionActions({ store, externalSessions: external, engine, environment: { [SESSION_ACTIONS_FLAG]: '1' } });
  const off = createSessionActions({ store: memoryStore(), externalSessions: external, engine, environment: {} });
  assert.throws(() => off.handoff({ sessionId: 's1', targetExecutorId: 'codex', confirm: true }), error => error.status === 403 && error.code === 'SESSION_ACTIONS_DISABLED');
  assert.ok(enabled.status().handoffTargets.includes('codex'));
  assert.ok(!enabled.status().handoffTargets.includes('window'));

  const preview = enabled.handoff({ sessionId: 's1', targetExecutorId: 'codex', preview: true });
  assert.equal(preview.preview, true);
  assert.equal(preview.targetExecutorId, 'codex');
  assert.equal(preview.project.id, 'p1');
  assert.match(preview.summary, /Claude Code/);
  assert.match(preview.summary, /请修复登录/);
  assert.match(preview.note, /原会话不会被删除/);
  assert.equal(calls.length, 0, '预览不写任何会话或工单');
  assert.equal(enabled.status().handoffCount, 0);

  const result = enabled.handoff({ sessionId: 's1', targetExecutorId: 'codex', confirm: true });
  assert.equal(result.preview, false);
  assert.equal(result.chat.executorId, 'codex');
  assert.equal(result.chat.title, '转交：会话 s1');
  assert.equal(result.handoff.sessionId, 's1');
  assert.equal(result.handoff.targetExecutorId, 'codex');
  assert.equal(result.handoff.projectId, 'p1');
  assert.match(result.note, /原会话保持不变/);
  const created = calls.find(call => call.op === 'createProjectChat');
  assert.deepEqual(created.input, { executorId: 'codex', title: '转交：会话 s1' });
  const message = calls.find(call => call.op === 'messages');
  assert.equal(message.input.autoRun, false);
  assert.match(message.input.text, /请修复登录/);
  assert.match(message.input.text, /上下文摘要/);
  assert.equal(enabled.status().handoffCount, 1);
  assert.equal(store.list(HANDOFF_KIND).length, 1);
  assert.equal(external.get('s1').id, 's1', '原会话仍在外部会话列表');
  assert.equal(external.list({}).total, 1);
  assert.equal(enabled.isArchived('s1'), false, '转交不归档也不删除原会话');
  assert.throws(() => enabled.handoff({ sessionId: 's1', targetExecutorId: 'window', confirm: true }), error => error.status === 400 && error.code === 'HANDOFF_TARGET_INVALID');
  assert.throws(() => enabled.handoff({ sessionId: 's1', confirm: true }), error => error.status === 400 && error.code === 'HANDOFF_TARGET_REQUIRED');
  const noProject = createSessionActions({ store: memoryStore(), externalSessions: external, engine: fakeEngine([]), environment: { [SESSION_ACTIONS_FLAG]: '1' } });
  assert.throws(() => noProject.handoff({ sessionId: 's1', targetExecutorId: 'codex', confirm: true }), error => error.status === 409 && error.code === 'PROJECT_REQUIRED');
});

test('会话转交失败时回滚新会话并保留原会话', () => {
  const store = memoryStore();
  const sessions = [sessionRow('s1')];
  const external = fakeExternal(sessions);
  const calls = [];
  const engine = fakeEngine([{ id: 'p1', name: 'demo', path: 'D:/work/demo' }], calls);
  engine.projectChatMessages = () => {
    calls.push({ op: 'messages' });
    throw Object.assign(new Error('写入摘要失败'), { status: 500 });
  };
  const service = createSessionActions({ store, externalSessions: external, engine, environment: { [SESSION_ACTIONS_FLAG]: '1' } });
  assert.throws(() => service.handoff({ sessionId: 's1', targetExecutorId: 'model', confirm: true }), /写入摘要失败/);
  assert.ok(calls.some(call => call.op === 'createProjectChat'));
  assert.ok(calls.some(call => call.op === 'deleteChat'), '失败时删除刚建的新会话');
  assert.equal(service.status().handoffCount, 0);
  assert.equal(store.list(HANDOFF_KIND).length, 0);
  assert.equal(external.get('s1').id, 's1');
  assert.equal(external.list({}).total, 1);
  assert.equal(service.isArchived('s1'), false);
});
