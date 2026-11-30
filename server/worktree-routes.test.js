import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';

process.env.LAGENT_WORKTREE = '1';
process.env.LAGENT_ALLOW_EXTERNAL_EXECUTORS = '1';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const route = (app, path, method = 'GET') => app.router.stack
  .find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()])?.route.stack[0].handle;
const invoke = async (app, path, req = {}) => {
  let output;
  const res = {
    statusCode: 200,
    status(value) { this.statusCode = value; return this; },
    json(value) { output = value; return this; },
    send(value) { output = { __sent: value }; return this; },
    type() { return this; }, set() { return this; },
    flushHeaders() {}, write() {}, end() {}
  };
  await route(app, path, req.method || 'GET')(req, res);
  return { status: res.statusCode, ...output };
};

function fixture(t, { cli = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-worktree-routes-'));
  const store = new Store(join(dir, 'data'));
  const project = join(dir, 'repo');
  mkdirSync(project, { recursive: true });
  git(project, ['init']);
  git(project, ['config', 'user.email', 'test@example.com']);
  git(project, ['config', 'user.name', 'Test']);
  writeFileSync(join(project, 'a.txt'), 'one\n');
  git(project, ['add', '.']);
  git(project, ['commit', '-m', 'init']);
  store.put('work-project', { id: 'p1', name: 'repo', path: project, createdAt: '2026-11-27T00:00:00.000Z', updatedAt: '2026-11-27T00:00:00.000Z' });
  store.put('work-project', { id: 'p2', name: 'plain', path: dir, createdAt: '2026-11-27T00:00:00.000Z', updatedAt: '2026-11-27T00:00:00.000Z' });
  const executor = {
    id: 'terminal', name: '受控终端', kind: 'terminal', available: true, requiresDataset: false, capabilities: [],
    defaultInput: text => ({ command: text }), validateInput: input => input,
    start(ticket, assignment) { const task = { id: assignment.id, status: 'running', goal: ticket.command }; store.put('task', task); return task; },
    get: id => id && store.get('task', id),
    stop(task) { store.put('task', { ...task, status: 'cancelled' }); }
  };
  const cliExecutor = {
    id: 'codex', name: 'Codex', kind: 'cli', available: true, requiresDataset: false, capabilities: ['code'],
    defaultInput: text => ({ prompt: text }), validateInput: input => input,
    start(ticket, assignment) {
      const task = { id: assignment.id, ticketId: ticket.id, status: 'completed', goal: ticket.command, artifacts: {} };
      store.put('task', task);
      return task;
    },
    get: id => id && store.get('task', id),
    stop(task) { store.put('task', { ...task, status: 'cancelled' }); }
  };
  if (cli) store.put('work-policy', { id: 'default', allowedExecutors: ['terminal', 'codex'] });
  const app = express();
  app.use(express.json());
  const close = registerWork(app, store, createExecutorRegistry(cli ? [executor, cliExecutor] : [executor]), { workspace: dir, ownerId: 'local' });
  t.after(() => { close(); store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { dir, store, app };
}

test('导入真实 git 仓库默认开启隔离执行，可关闭', async t => {
  const { app, dir } = fixture(t);
  const repo = join(dir, 'repo-default');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test']);
  writeFileSync(join(repo, 'x.txt'), 'x\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'init']);
  const imported = await invoke(app, '/api/work/projects', { method: 'POST', body: { path: repo, name: '默认隔离' } });
  assert.equal(imported.status, 201);
  assert.equal(imported.project.isolation, 'worktree');
  const off = await invoke(app, '/api/work/projects/:id/isolation', {
    method: 'POST', params: { id: imported.project.id }, body: { mode: 'direct' }
  });
  assert.equal(off.project.isolation, undefined);
});

test('工作区新接口：创建、列表、diff、提交、合并、删除', async t => {
  const { app } = fixture(t);
  const created = await invoke(app, '/api/work/workspaces', {
    method: 'POST', body: { projectId: 'p1', name: '结算审计' }
  });
  assert.equal(created.status, 201);
  const workspace = created.workspace;
  assert.equal(workspace.name, '结算审计');
  assert.equal(workspace.status, 'ready');

  const list = await invoke(app, '/api/work/workspaces', { query: { projectId: 'p1' } });
  assert.equal(list.status, 200);
  assert.equal(list.workspaces.length, 1);

  const empty = await invoke(app, '/api/work/workspaces/:id/diff', { params: { id: workspace.id }, query: {} });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.files, []);
  assert.equal(empty.base, 'start');

  writeFileSync(join(workspace.path, 'a.txt'), 'route-edit\n');
  const diff = await invoke(app, '/api/work/workspaces/:id/diff', { params: { id: workspace.id }, query: {} });
  assert.equal(diff.files[0].path, 'a.txt');
  assert.equal(diff.files[0].hunks[0].lines.find(line => line.kind === 'add').text, 'route-edit');

  const committed = await invoke(app, '/api/work/workspaces/:id/commit', {
    method: 'POST', params: { id: workspace.id }, body: { message: 'fix: route' }
  });
  assert.equal(committed.workspace.status, 'committed');

  const refused = await invoke(app, '/api/work/workspaces/:id/merge', {
    method: 'POST', params: { id: workspace.id }, body: {}
  });
  assert.equal(refused.status, 400, '合并必须显式确认');

  const merged = await invoke(app, '/api/work/workspaces/:id/merge', {
    method: 'POST', params: { id: workspace.id }, body: { confirm: true }
  });
  assert.equal(merged.workspace.status, 'merged');

  const removed = await invoke(app, '/api/work/workspaces/:id', {
    method: 'DELETE', params: { id: workspace.id }, query: {}
  });
  assert.equal(removed.deleteBranch, false);
  const after = await invoke(app, '/api/work/workspaces', { query: { projectId: 'p1' } });
  assert.deepEqual(after.workspaces, [], '已释放的工作区不再出现在默认列表里');
});

test('写任务自动创建工作区，只读会话不创建', async t => {
  const { app, store } = fixture(t, { cli: true });
  const project = store.get('work-project', 'p1');
  store.put('work-project', { ...project, isolation: 'worktree' });
  const engine = app.locals.workEngine;

  const writable = (await invoke(app, '/api/work/projects/:id/chats', { method: 'POST', params: { id: 'p1' }, body: { executorId: 'codex' } })).chat;
  assert.equal(writable.writable, true);
  const ticket = engine.projectChatMessage(writable.id, { text: '把 a.txt 改成 two' });
  assert.ok(ticket?.id);
  await new Promise(resolveWait => setTimeout(resolveWait, 60));

  const list = await invoke(app, '/api/work/workspaces', { query: { projectId: 'p1' } });
  assert.equal(list.workspaces.length, 1, '写任务应自动创建工作区');
  assert.equal(list.workspaces[0].ticketId, ticket.id);
  assert.ok(list.workspaces[0].path.includes('worktrees'));

  const readOnly = (await invoke(app, '/api/work/projects/:id/chats', { method: 'POST', params: { id: 'p1' }, body: { executorId: 'codex', writable: false } })).chat;
  assert.equal(readOnly.writable, false);
  engine.projectChatMessage(readOnly.id, { text: '只看一下 a.txt' });
  await new Promise(resolveWait => setTimeout(resolveWait, 60));
  const after = await invoke(app, '/api/work/workspaces', { query: { projectId: 'p1' } });
  assert.equal(after.workspaces.length, 1, '只读任务不应再创建工作区');
});

test('评审接口：批注持久化、解决、批量发送生成一个工单', async t => {
  const { app, store } = fixture(t, { cli: true });
  const project = store.get('work-project', 'p1');
  store.put('work-project', { ...project, isolation: 'worktree' });
  const engine = app.locals.workEngine;
  const chat = (await invoke(app, '/api/work/projects/:id/chats', { method: 'POST', params: { id: 'p1' }, body: { executorId: 'codex' } })).chat;
  const origin = engine.projectChatMessage(chat.id, { text: '先改 a.txt' });
  await new Promise(resolveWait => setTimeout(resolveWait, 60));
  const workspaces = await invoke(app, '/api/work/workspaces', { query: { projectId: 'p1' } });
  const workspace = workspaces.workspaces[0];
  assert.ok(workspace);
  writeFileSync(join(workspace.path, 'a.txt'), 'one\nagent-line\n');

  const created = await invoke(app, '/api/work/reviews', {
    method: 'POST',
    body: { workspaceId: workspace.id, threadId: origin?.conversationId || '', file: 'a.txt', side: 'new', line: 2, body: '这里应该复用已有函数。' }
  });
  assert.equal(created.status, 201);
  assert.equal(created.review.status, 'open');

  const listed = await invoke(app, '/api/work/reviews', { query: { workspaceId: workspace.id } });
  assert.equal(listed.reviews.length, 1);

  const resolved = await invoke(app, '/api/work/reviews/:id', {
    method: 'PATCH', params: { id: created.review.id }, body: { status: 'resolved' }
  });
  assert.equal(resolved.review.status, 'resolved');
  await invoke(app, '/api/work/reviews/:id', { method: 'PATCH', params: { id: created.review.id }, body: { status: 'open' } });

  const prompt = await invoke(app, '/api/work/reviews/prompt', { query: { workspaceId: workspace.id } });
  assert.equal(prompt.count, 1);
  assert.match(prompt.prompt, /a\.txt:2/);

  const sent = await invoke(app, '/api/work/reviews/send', {
    method: 'POST', body: { workspaceId: workspace.id, executorId: 'codex' }
  });
  assert.equal(sent.status, 200);
  assert.ok(sent.ticketId, '发送后生成新工单');
  assert.notEqual(sent.ticketId, origin.id);
  assert.equal(sent.count, 1);
  assert.equal((await invoke(app, '/api/work/reviews/prompt', { query: { workspaceId: workspace.id } })).count, 0);
});

test('项目隔离模式：git 项目可开，非 git 拒绝，工作树列表为空', async t => {
  const { app } = fixture(t);
  const enabled = await invoke(app, '/api/work/projects/:id/isolation', {
    method: 'POST', params: { id: 'p1' }, body: { mode: 'worktree' }
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.project.isolation, 'worktree');

  const rejected = await invoke(app, '/api/work/projects/:id/isolation', {
    method: 'POST', params: { id: 'p2' }, body: { mode: 'worktree' }
  });
  assert.equal(rejected.status, 400, '非 git 项目不能开启隔离');

  const list = await invoke(app, '/api/work/projects/:id/worktrees', { params: { id: 'p1' }, query: {} });
  assert.equal(list.status, 200);
  assert.deepEqual(list.worktrees, []);

  const off = await invoke(app, '/api/work/projects/:id/isolation', {
    method: 'POST', params: { id: 'p1' }, body: { mode: 'direct' }
  });
  assert.equal(off.status, 200);
  assert.equal(off.project.isolation, undefined);
});
