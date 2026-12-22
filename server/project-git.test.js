import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { projectService } from './work/projects.js';
import { projectGitStatus } from './work/project-git.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function makeGitRepo(root) {
  const repo = join(root, 'repo');
  mkdirSync(repo, { recursive: true });
  git(repo, ['init']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test']);
  writeFileSync(join(repo, 'README.md'), '# demo\n');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'init']);
  return repo;
}

test('项目只读 Git 状态：真实仓库的分支、脏状态与 diff 统计，忽略 .lagent', async t => {
  const root = createTempDir('lagent-project-git-');
  t.after(() => removeTempDir(root));
  const repo = makeGitRepo(root);
  writeFileSync(join(repo, 'README.md'), '# demo\nchanged\n');
  writeFileSync(join(repo, 'new.txt'), 'untracked\n');
  mkdirSync(join(repo, '.lagent'), { recursive: true });
  writeFileSync(join(repo, '.lagent', 'run.txt'), 'runtime\n');

  const status = await projectGitStatus({ id: 'p1', path: repo });
  assert.equal(status.available, true);
  assert.equal(status.isGit, true);
  assert.equal(status.dirty, true);
  assert.equal(status.changedFiles, 2);
  assert.match(status.branch, /^(master|main)$/);
  assert.ok(status.head.length >= 7);
  assert.equal(status.additions, 1);
  assert.equal(status.deletions, 0);
  assert.ok(status.files.includes('README.md'));
  assert.ok(status.files.includes('new.txt'));
  assert.ok(!status.files.some(file => file.startsWith('.lagent')));
});

test('项目只读 Git 状态：非 Git、远程与不可访问项目字段留空不造假', async t => {
  const root = createTempDir('lagent-project-git-empty-');
  t.after(() => removeTempDir(root));
  const plain = join(root, 'plain');
  mkdirSync(plain, { recursive: true });
  const nonGit = await projectGitStatus({ id: 'p2', path: plain, gitBranch: '' });
  assert.equal(nonGit.available, false);
  assert.equal(nonGit.isGit, false);
  assert.equal(nonGit.dirty, null);
  assert.equal(nonGit.changedFiles, null);
  assert.equal(nonGit.additions, null);
  assert.deepEqual(nonGit.files, []);

  const remote = await projectGitStatus({ id: 'p3', path: 'D:/remote', nodeId: 'node-1', remote: true, gitBranch: 'dev' });
  assert.equal(remote.available, false);
  assert.equal(remote.isGit, null);
  assert.equal(remote.dirty, null);
  assert.equal(remote.branch, 'dev');
  assert.match(remote.reason, /远程/);

  const missing = await projectGitStatus({ id: 'p4', path: join(root, 'missing') });
  assert.equal(missing.available, false);
  assert.equal(missing.dirty, null);
});

test('项目卡指标：最近 Agent、用量/成本/用时、待审批与授权来自现有账本', t => {
  const root = createTempDir('lagent-project-metrics-');
  const store = new Store(root);
  t.after(() => { store.close(); removeTempDir(root); });
  const repo = makeGitRepo(root);
  const service = projectService(store, { home: join(root, 'home') });
  const { project } = service.importProject({ path: repo });
  const chat = service.createChat(project.id, { executorId: 'claude-code', permission: 'workspace' });
  const base = Date.parse('2027-01-01T00:00:00.000Z');
  store.put('ticket', {
    id: 't1', projectChatId: chat.id, executor: 'codex', status: 'awaiting_review',
    createdAt: new Date(base).toISOString(), updatedAt: new Date(base + 60_000).toISOString()
  });
  store.put('work-usage', {
    id: 'u1', projectId: project.id, ticketId: 't1', executorId: 'codex',
    totalTokens: 1200, costEstimate: 0.05, calls: 2, durationMs: 45_000
  });

  const summary = service.getProject(project.id);
  assert.equal(summary.recentAgent, 'codex');
  assert.equal(summary.pendingApprovals, 1);
  assert.equal(summary.authorization, 'workspace');
  assert.equal(summary.chats[0].pendingCount, 1);
  assert.equal(summary.chats[0].lastTicketExecutor, 'codex');
  assert.deepEqual(summary.usage, {
    rows: 1, totalTokens: 1200, costEstimate: 0.05, calls: 2, durationMs: 45_000
  });
});

test('项目 Git 路由：返回只读状态，不存在项目返回 404', async t => {
  const dir = createTempDir('lagent-project-git-route-');
  const store = new Store(join(dir, 'data'));
  const repo = makeGitRepo(dir);
  const app = express();
  const executor = {
    id: 'codex', name: 'Codex', kind: 'cli', available: true, requiresDataset: false, capabilities: [],
    defaultInput: text => ({ prompt: text }), validateInput: input => input,
    start: () => ({ status: 'completed', report: {}, artifacts: {} }), get: () => null
  };
  const close = registerWork(app, store, createExecutorRegistry([executor]), { workspace: dir });
  t.after(() => { close(); store.close(); removeTempDir(dir); });
  const invoke = async (path, req = {}) => {
    let output;
    const res = {
      statusCode: 200,
      status(value) { this.statusCode = value; return this; },
      json(value) { output = value; return this; },
      send(value) { output = value; return this; },
      type() { return this; }, set() { return this; },
      flushHeaders() {}, write() {}, end() {}
    };
    const layer = app.router.stack.find(item => item.route?.path === path && item.route.methods?.[(req.method || 'GET').toLowerCase()]);
    await layer.route.stack[0].handle(req, res);
    return { status: res.statusCode, ...output };
  };
  const created = await invoke('/api/work/projects', { method: 'POST', body: { path: repo, name: '路由项目' } });
  const result = await invoke('/api/work/projects/:id/git', { params: { id: created.project.id } });
  assert.equal(result.status, 200);
  assert.equal(result.git.isGit, true);
  assert.equal(result.git.dirty, false);
  assert.equal(result.git.changedFiles, 0);
  const missing = await invoke('/api/work/projects/:id/git', { params: { id: 'missing' } });
  assert.equal(missing.status, 404);
});
