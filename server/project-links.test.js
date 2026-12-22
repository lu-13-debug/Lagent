import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { buildProjectLinks, findGitRoot, normalizeProjectPath, projectPathKey } from './work/project-links.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const tokens = (input, output, cacheRead = 0, cacheWrite = 0) => ({
  in: input, out: output, cacheRead, cacheWrite, total: input + output + cacheWrite
});
const session = (id, agentId, projectPath, extra = {}) => ({
  id, agentId, agentName: agentId, title: `会话 ${id}`, projectPath,
  status: 'idle', phase: 'idle', updatedAt: '2026-12-21T10:00:00.000Z', createdAt: '2026-12-21T09:00:00.000Z',
  messageCount: 2, tokens: tokens(10, 5), lastMessagePreview: '最近消息', ...extra
});

test('项目路径归一化：Windows 盘符、反斜杠、引号与 POSIX 大小写', () => {
  assert.equal(normalizeProjectPath('"D:\\Work\\Demo\\"'), 'D:/Work/Demo');
  assert.equal(normalizeProjectPath('\\\\?\\D:\\Work\\Demo'), 'D:/Work/Demo');
  assert.equal(projectPathKey('D:\\Work\\Demo\\'), 'd:/work/demo');
  assert.equal(projectPathKey('\\\\server\\share\\Repo'), '//server/share/repo');
  assert.equal(normalizeProjectPath('/home/Dev/Demo/'), '/home/Dev/Demo');
  assert.equal(projectPathKey('/home/Dev/Demo/'), '/home/Dev/Demo');
  assert.equal(projectPathKey('relative/path'), 'relative/path');
  assert.equal(findGitRoot('/home/dev/demo/src', { exists: file => file === '/home/dev/demo/.git' }), '/home/dev/demo');
  assert.equal(findGitRoot('D:\\dev\\demo\\src', { exists: file => file === 'D:/dev/demo/.git' }), 'D:/dev/demo');
  assert.equal(findGitRoot('D:\\dev\\demo', { exists: () => false }), '');
  assert.equal(findGitRoot('relative/dir', { exists: () => true }), '');
});

test('项目关联：git 根优先匹配子目录，非 git 目录按路径键匹配，未匹配归为外部项目', () => {
  const projects = [
    { id: 'p1', name: 'Demo', path: 'D:\\work\\demo' },
    { id: 'p2', name: 'Notes', path: '/home/dev/notes' },
    { id: 'p3', name: 'Remote', path: 'C:\\repo', nodeId: 'n1', remote: true }
  ];
  const gitRootOf = dir => {
    const normalized = normalizeProjectPath(dir).toLowerCase();
    if (normalized === 'd:/work/demo' || normalized.startsWith('d:/work/demo/')) return 'D:/work/demo';
    return '';
  };
  const sessions = [
    session('s1', 'claude-code', 'D:\\work\\demo\\src\\app', { status: 'running', updatedAt: '2026-12-21T10:05:00.000Z', tokens: tokens(100, 20, 500, 5) }),
    session('s2', 'codex', 'd:/WORK/demo', { updatedAt: '2026-12-21T10:01:00.000Z', tokens: tokens(50, 10) }),
    session('s3', 'opencode', '/home/dev/notes/', { updatedAt: '2026-12-21T09:59:00.000Z' }),
    session('s4', 'copilot-cli', '/home/dev/other'),
    session('s5', 'claude-code', 'E:\\scratch', { updatedAt: '2026-12-21T10:09:00.000Z' }),
    session('s6', 'codex', 'C:\\repo', { nodeId: 'n1', updatedAt: '2026-12-21T10:08:00.000Z' })
  ];
  let remoteLookups = 0;
  const result = buildProjectLinks({
    projects, sessions,
    gitRootOf: dir => { if (String(dir).startsWith('C:')) remoteLookups += 1; return gitRootOf(dir); }
  });
  assert.equal(remoteLookups, 0, '远程项目路径不在服务器遍历文件系统');
  const p1 = result.byProject.p1;
  assert.equal(p1.sessionCount, 2);
  assert.equal(p1.runningCount, 1);
  assert.equal(p1.isGit, true);
  assert.equal(p1.path, 'D:\\work\\demo');
  assert.deepEqual(p1.tokens, { in: 150, out: 30, cacheRead: 500, cacheWrite: 5, total: 185 });
  assert.deepEqual(p1.agents.map(agent => agent.agentId).sort(), ['claude-code', 'codex']);
  assert.equal(p1.latestTitle, '会话 s1');
  assert.equal(result.byProject.p2.sessionCount, 1);
  assert.equal(result.byProject.p2.isGit, false);
  assert.equal(result.byProject.p3.sessionCount, 1);
  assert.equal(result.byProject.p3.remote, true);
  const external = result.groups.filter(group => !group.projectId);
  assert.deepEqual(external.map(group => group.path).sort(), ['/home/dev/other', 'E:\\scratch']);
  assert.equal(result.groups[0].lastActivityAt, '2026-12-21T10:09:00.000Z');

  const overridden = buildProjectLinks({
    projects: [{ id: 'p1', name: 'Demo', path: 'D:\\work\\demo' }],
    sessions, gitRootOf,
    links: [
      { id: 's4', projectId: 'p1', linked: true },
      { id: 's1', projectId: 'p1', linked: false }
    ]
  });
  assert.equal(overridden.byProject.p1.sessionCount, 2, 's1 被解除，s4 被手动挂接');
  assert.equal(overridden.byProject.p1.sessions.some(item => item.id === 's4' && item.explicit), true);
  assert.equal(overridden.groups.some(group => group.sessions.some(item => item.id === 's1')), false);
});

test('项目关联路由：纳入外部项目、挂接/解除会话与关闭时行为', async t => {
  const dir = createTempDir('lagent-project-links-');
  const projectDir = join(dir, 'demo');
  mkdirSync(projectDir, { recursive: true });
  writeFileSync(join(projectDir, 'README.md'), 'demo');
  const externalDir = join(dir, 'external');
  mkdirSync(externalDir, { recursive: true });
  const store = new Store(join(dir, 'data'));
  const executor = {
    id: 'terminal', name: '受控终端', kind: 'terminal', available: true, requiresDataset: false, capabilities: [],
    defaultInput: text => ({ command: text }), validateInput: input => input,
    start(ticket, assignment) { return { id: assignment.id, status: 'running', goal: ticket.command }; },
    get: () => null, stop() {}
  };
  const sessions = [session('ext:1', 'claude-code', externalDir)];
  const externalSessions = {
    snapshot: () => sessions,
    get: id => sessions.find(item => item.id === id) || null,
    list: () => ({ enabled: true, sessions, total: sessions.length, generatedAt: new Date().toISOString() }),
    messages: () => null, subscribe: () => () => {}, scan: () => {}, clear: () => {}
  };
  const app = express();
  app.use(express.json());
  const close = registerWork(app, store, createExecutorRegistry([executor]), { workspace: dir, ownerId: 'local', externalSessions, home: dir });
  const offApp = express();
  const closeOff = registerWork(offApp, store, createExecutorRegistry([executor]), { workspace: dir, ownerId: 'local', externalSessions: null, home: dir });
  const routeOf = (target, path, method) => target.router.stack
    .find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()])?.route.stack[0].handle;
  const invoke = async (target, path, method = 'GET', req = {}) => {
    let output;
    let statusCode = 200;
    const res = {
      status(value) { statusCode = value; return this; }, json(value) { output = value; return this; },
      send(value) { output = value; return this; }, set() { return this; }
    };
    await routeOf(target, path, method)({ query: {}, params: {}, body: {}, ...req }, res);
    return { status: statusCode, body: output };
  };
  t.after(() => { close(); closeOff(); store.close(); removeTempDir(dir); });

  const imported = await invoke(app, '/api/work/projects/import-external', 'POST', { body: { path: externalDir, name: '外部项目' } });
  assert.equal(imported.status, 201);
  assert.equal(imported.body.created, true);
  assert.equal(imported.body.project.name, '外部项目');
  const again = await invoke(app, '/api/work/projects/import-external', 'POST', { body: { path: externalDir } });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.created, false);
  assert.equal(again.body.project.id, imported.body.project.id);
  const remote = await invoke(app, '/api/work/projects/import-external', 'POST', { body: { path: 'C:\\repo', nodeId: 'n1' } });
  assert.equal(remote.status, 409);

  const before = await invoke(app, '/api/work/projects/links');
  assert.equal(before.status, 200);
  assert.equal(before.body.enabled, true);
  assert.equal(before.body.groups.length, 1);
  assert.equal(before.body.groups[0].projectId, imported.body.project.id, '按目录自动匹配到已纳入项目');

  const projectId = imported.body.project.id;
  const local = await invoke(app, '/api/work/projects/import-external', 'POST', { body: { path: projectDir } });
  const linked = await invoke(app, '/api/work/projects/:id/external-links', 'POST', { params: { id: local.body.project.id }, body: { sessionId: 'ext:1', linked: true } });
  assert.equal(linked.status, 200, JSON.stringify({ local: local.body, linked: linked.body }));
  assert.equal(linked.body.link.projectId, local.body.project.id);
  const manual = await invoke(app, '/api/work/projects/links');
  assert.equal(manual.body.byProject[local.body.project.id].sessionCount, 1);
  assert.equal(manual.body.byProject[projectId], undefined);

  const hidden = await invoke(app, '/api/work/projects/:id/external-links', 'POST', { params: { id: local.body.project.id }, body: { sessionId: 'ext:1', linked: false } });
  assert.equal(hidden.body.link.linked, false);
  const afterHide = await invoke(app, '/api/work/projects/links');
  assert.equal(afterHide.body.groups.length, 0);

  const restored = await invoke(app, '/api/work/projects/:id/external-links/:sessionId', 'DELETE', { params: { id: local.body.project.id, sessionId: 'ext:1' } });
  assert.equal(restored.status, 200);
  const afterRestore = await invoke(app, '/api/work/projects/links');
  assert.equal(afterRestore.body.groups[0].projectId, projectId);

  const missing = await invoke(app, '/api/work/projects/:id/external-links', 'POST', { params: { id: local.body.project.id }, body: { sessionId: 'missing' } });
  assert.equal(missing.status, 404);

  const off = await invoke(offApp, '/api/work/projects/links');
  assert.equal(off.body.enabled, false);
  assert.deepEqual(off.body.groups, []);
  const offLink = await invoke(offApp, '/api/work/projects/:id/external-links', 'POST', { params: { id: projectId }, body: { sessionId: 'ext:1' } });
  assert.equal(offLink.status, 409);
});
