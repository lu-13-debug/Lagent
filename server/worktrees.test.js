import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createWorktreeService } from './work/worktrees.js';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function fixture(t, { enabled = true } = {}) {
  const project = mkdtempSync(join(tmpdir(), 'lagent-worktree-project-'));
  const dataDir = mkdtempSync(join(tmpdir(), 'lagent-worktree-data-'));
  const store = new Store(dataDir);
  t.after(() => {
    store.close();
    rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  git(project, ['init']);
  git(project, ['config', 'user.email', 'test@example.com']);
  git(project, ['config', 'user.name', 'Test']);
  writeFileSync(join(project, 'a.txt'), 'one\n');
  git(project, ['add', '.']);
  git(project, ['commit', '-m', 'init']);
  const service = createWorktreeService(store, { dataDir, enabled, now: () => '2026-11-27T12:00:00.000Z' });
  return { project, store, service };
}

test('未启用或非 git 项目不创建隔离工作树', t => {
  const disabled = fixture(t, { enabled: false });
  assert.equal(disabled.service.prepare({ projectPath: disabled.project, ticketId: 't-1' }), null);

  const plainDir = mkdtempSync(join(tmpdir(), 'lagent-worktree-plain-'));
  const dataDir = mkdtempSync(join(tmpdir(), 'lagent-worktree-plain-data-'));
  const store = new Store(dataDir);
  t.after(() => { store.close(); rmSync(plainDir, { recursive: true, force: true }); rmSync(dataDir, { recursive: true, force: true }); });
  const service = createWorktreeService(store, { dataDir, enabled: true });
  assert.equal(service.prepare({ projectPath: plainDir, ticketId: 't-1' }), null);
});

test('隔离工作树带走用户已有改动，只把运行新增的文件算作本次改动', t => {
  const { project, service } = fixture(t);
  writeFileSync(join(project, 'a.txt'), 'user-edit\n'); // 执行前用户自己的改动
  const row = service.prepare({ projectPath: project, ticketId: 't-1', threadId: 'th-1' });
  assert.ok(row);
  assert.match(row.branch, /^lagent\//);
  assert.equal(readFileSync(join(row.path, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'user-edit\n', '工作树里看得到用户未提交的改动');
  assert.deepEqual(Object.keys(row.baseline), ['a.txt'], '用户已有改动记入基线');

  writeFileSync(join(row.path, 'a.txt'), 'agent-edit\n');
  writeFileSync(join(row.path, 'b.txt'), 'agent-new\n');
  assert.deepEqual(service.changedSince(row.id).sort(), ['a.txt', 'b.txt'], '基线之外的变化才归到本次运行');

  const committed = service.commit(row.id, 'lagent: 测试提交');
  assert.equal(committed.status, 'committed');
  const log = git(project, ['log', '--oneline', row.branch]);
  assert.match(log, /lagent: 测试提交/);

  service.release(row.id);
  assert.equal(existsSync(row.path), false, '目录已清理');
  assert.match(git(project, ['branch', '--list', row.branch]), new RegExp(row.branch.replace('/', '\\/')), '分支保留供人工合并');
});

test('同一工单重复准备会复用已有工作树', t => {
  const { project, service } = fixture(t);
  writeFileSync(join(project, 'a.txt'), 'dirty\n');
  const first = service.prepare({ projectPath: project, ticketId: 't-9' });
  const again = service.prepare({ projectPath: project, ticketId: 't-9' });
  assert.equal(again.id, first.id);
  assert.equal(service.list({ projectPath: project }).length, 1);
});

test('.worktreeinclude 复制被忽略的文件，共享目录用链接指回主工作区', t => {
  const { project, service } = fixture(t);
  writeFileSync(join(project, '.gitignore'), 'node_modules/\n.env\n');
  writeFileSync(join(project, '.env'), 'SECRET=1\n');
  writeFileSync(join(project, 'visible.txt'), 'tracked\n');
  writeFileSync(join(project, '.worktreeinclude'), '.env\nvisible.txt\n');
  mkdirSync(join(project, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(project, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');

  const row = service.prepare({ projectPath: project, ticketId: 't-inc', sharedDirs: ['node_modules'] });
  assert.equal(readFileSync(join(row.path, '.env'), 'utf8').replace(/\r\n/g, '\n'), 'SECRET=1\n', '.env 被复制进工作区');
  assert.equal(row.includes.copied, 1);
  assert.ok(row.includes.skipped.some(item => item.path === 'visible.txt' && item.reason === '未被 gitignore'), '未被忽略的文件不复制');
  assert.deepEqual(row.shared.linked, ['node_modules']);
  assert.equal(readFileSync(join(row.path, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'module.exports = 1;\n', '共享目录可通过链接读取');
});

test('工作区 diff / 提交 / 合并形成闭环，合并前要求主工作区干净', t => {
  const { project, service } = fixture(t);
  const row = service.prepare({ projectPath: project, ticketId: 't-flow', name: '结算修复' });
  assert.equal(row.status, 'ready');
  assert.equal(row.name, '结算修复');

  writeFileSync(join(row.path, 'a.txt'), 'agent-edit\n');
  writeFileSync(join(row.path, 'b.txt'), 'new-file\n');
  const finished = service.finish(row.id);
  assert.equal(finished.status, 'review');
  assert.equal(finished.changedFiles, 2);
  assert.equal(finished.additions, 2, 'a.txt 一行新增 + b.txt 一行新增');

  const diff = service.diff(row.id, { base: 'start' });
  assert.deepEqual(diff.files.map(file => [file.path, file.status]).sort(), [['a.txt', 'modified'], ['b.txt', 'added']]);
  const changed = diff.files.find(file => file.path === 'a.txt');
  assert.equal(changed.hunks[0].lines.find(line => line.kind === 'add').text, 'agent-edit');

  const committed = service.commit(row.id, 'fix: 结算');
  assert.equal(committed.status, 'committed');
  assert.match(git(project, ['log', '--oneline', row.branch]), /fix: 结算/);

  writeFileSync(join(project, 'dirty.txt'), 'user-edit\n');
  assert.throws(() => service.merge(row.id, { confirm: true }), { status: 409 }, '主工作区脏时拒绝合并');
  rmSync(join(project, 'dirty.txt'));

  const merged = service.merge(row.id, { confirm: true, strategy: 'squash' });
  assert.equal(merged.status, 'merged');
  assert.equal(readFileSync(join(project, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'agent-edit\n');
  assert.equal(readFileSync(join(project, 'b.txt'), 'utf8').replace(/\r\n/g, '\n'), 'new-file\n');
  assert.equal(git(project, ['status', '--porcelain']).trim(), '', '合并后主工作区干净');
});

test('合并冲突自动中止，主工作区保持原状', t => {
  const { project, service } = fixture(t);
  const row = service.prepare({ projectPath: project, ticketId: 't-conflict' });
  writeFileSync(join(row.path, 'a.txt'), 'agent-edit\n');
  service.commit(row.id);

  writeFileSync(join(project, 'a.txt'), 'main-edit\n');
  git(project, ['add', '.']);
  git(project, ['commit', '-m', 'main change']);

  assert.throws(() => service.merge(row.id, { confirm: true }), { status: 409 });
  assert.equal(readFileSync(join(project, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'main-edit\n', '主工作区内容不被覆盖');
  assert.equal(git(project, ['status', '--porcelain']).trim(), '', '冲突已中止，没有残留合并状态');
});
