import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createWorktreeService } from './work/worktrees.js';
import { createCheckpointService } from './work/checkpoints.js';
import { createReviewService } from './work/reviews.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function fixture(t) {
  const project = createTempDir('lagent-review-project-');
  const dataDir = createTempDir('lagent-review-data-');
  const store = new Store(dataDir);
  t.after(() => {
    store.close();
    removeTempDir(project);
    removeTempDir(dataDir);
  });
  git(project, ['init']);
  git(project, ['config', 'user.email', 'test@example.com']);
  git(project, ['config', 'user.name', 'Test']);
  writeFileSync(join(project, 'a.txt'), 'one\ntwo\n');
  git(project, ['add', '.']);
  git(project, ['commit', '-m', 'init']);
  const worktrees = createWorktreeService(store, { dataDir, enabled: true });
  const workspace = worktrees.prepare({ projectPath: project, ticketId: 't-1', threadId: 'th-1', name: '评审演示' });
  const reviews = createReviewService(store, { worktrees });
  return { project, dataDir, store, worktrees, workspace, reviews };
}

test('批注锚定到行内容，行号偏移后跟随，内容消失标 stale', t => {
  const { workspace, reviews, worktrees } = fixture(t);
  writeFileSync(join(workspace.path, 'a.txt'), 'one\nchanged line\n');
  const review = reviews.create({
    workspaceId: workspace.id, threadId: 'th-1',
    file: 'a.txt', side: 'new', line: 2, body: '这里应复用已有实现。'
  });
  assert.equal(review.status, 'open');
  assert.equal(review.line, 2);
  assert.match(review.hunkHeader, /^@@/);
  assert.ok(review.lineHash);
  assert.deepEqual(review.contextBefore, ['one', 'two'], '上下文包含被替换的旧行');

  // Agent 在顶部插入一行：批注应跟到第 3 行。
  writeFileSync(join(workspace.path, 'a.txt'), 'top\none\nchanged line\n');
  const moved = reviews.list({ workspaceId: workspace.id });
  assert.equal(moved.length, 1);
  assert.equal(moved[0].line, 3);
  assert.equal(moved[0].status, 'open');

  // Agent 删掉被批注的行：不能乱跳到别的行，标 stale。
  writeFileSync(join(workspace.path, 'a.txt'), 'top\none\n');
  const stale = reviews.list({ workspaceId: workspace.id });
  assert.equal(stale[0].status, 'stale');
  assert.equal(stale[0].body, '这里应复用已有实现。', 'stale 仍保留原文');

  const reopened = reviews.update(review.id, { status: 'resolved' });
  assert.equal(reopened.status, 'resolved');
  assert.ok(worktrees.status(workspace.id).changedFiles >= 1);
});

test('一次发送只生成一个工单，已发送批注不重复进入下一批', async t => {
  const { workspace, reviews } = fixture(t);
  writeFileSync(join(workspace.path, 'b.txt'), 'l1\nl2\nl3\nl4\nl5\n');
  const ids = [];
  for (let line = 1; line <= 5; line += 1) {
    ids.push(reviews.create({
      workspaceId: workspace.id, file: 'b.txt', side: 'new', line,
      body: `第 ${line} 行需要调整。`
    }).id);
  }
  const preview = reviews.preview({ workspaceId: workspace.id });
  assert.equal(preview.count, 5);
  assert.match(preview.prompt, /b\.txt:1（新行）/);
  assert.match(preview.prompt, /第 5 行需要调整/);
  assert.match(preview.prompt, /不要提交，不要推送/);

  const calls = [];
  const result = await reviews.send({
    workspaceId: workspace.id,
    executorId: 'codex',
    dispatch: async input => { calls.push(input); return { ticketId: 'ticket-1', conversationId: 'conv-1' }; }
  });
  assert.equal(calls.length, 1, '五条批注合并成一次派发');
  assert.equal(result.ticketId, 'ticket-1');
  assert.equal(result.count, 5);
  assert.equal(reviews.preview({ workspaceId: workspace.id }).count, 0, '已发送的批注不再进入下一批');
  assert.ok(reviews.list({ workspaceId: workspace.id }).every(row => row.sentAt && row.ticketId === 'ticket-1'));

  await assert.rejects(() => reviews.send({ workspaceId: workspace.id, dispatch: async () => ({}) }), { status: 400, code: 'NO_PENDING_REVIEWS' });

  // 用户改了一条正文：只有这条重新进入待发送。
  reviews.update(ids[2], { body: '第 3 行还要补测试。' });
  const next = reviews.preview({ workspaceId: workspace.id });
  assert.equal(next.count, 1);
  assert.match(next.prompt, /第 3 行还要补测试/);
});

test('批注校验：越界路径、非法行号、超长正文、超长提示词', async t => {
  const { workspace, reviews } = fixture(t);
  writeFileSync(join(workspace.path, 'b.txt'), 'x\n');
  assert.throws(() => reviews.create({ workspaceId: workspace.id, file: '../secret.txt', side: 'new', line: 1, body: 'x' }), { status: 400 });
  assert.throws(() => reviews.create({ workspaceId: workspace.id, file: 'b.txt', side: 'new', line: 99, body: 'x' }), { status: 400 });
  assert.throws(() => reviews.create({ workspaceId: workspace.id, file: 'b.txt', side: 'new', line: 1, body: 'x'.repeat(4097) }), { status: 400 });
  assert.throws(() => reviews.create({ workspaceId: 'missing', file: 'b.txt', side: 'new', line: 1, body: 'x' }), { status: 404 });

  reviews.create({ workspaceId: workspace.id, file: 'b.txt', side: 'new', line: 1, body: 'x'.repeat(3000) });
  assert.throws(() => reviews.preview({ workspaceId: workspace.id }), { status: 400, code: 'PROMPT_TOO_LONG' });
});

test('直接模式（无工作区）基于检查点基线评审', t => {
  const project = createTempDir('lagent-review-direct-');
  const dataDir = createTempDir('lagent-review-direct-data-');
  const store = new Store(dataDir);
  t.after(() => {
    store.close();
    removeTempDir(project);
    removeTempDir(dataDir);
  });
  git(project, ['init']);
  git(project, ['config', 'user.email', 'test@example.com']);
  git(project, ['config', 'user.name', 'Test']);
  writeFileSync(join(project, 'a.txt'), 'one\n');
  git(project, ['add', '.']);
  git(project, ['commit', '-m', 'init']);

  writeFileSync(join(project, 'a.txt'), 'user-edit\none\n');
  const checkpoints = createCheckpointService(store, { dataDir });
  assert.ok(checkpoints.capture({ projectPath: project, ticketId: 't-d', threadId: 'th-d' }));
  writeFileSync(join(project, 'a.txt'), 'user-edit\nagent-edit\n');

  const reviews = createReviewService(store, { checkpoints });
  const review = reviews.create({ threadId: 'th-d', file: 'a.txt', side: 'new', line: 2, body: '这里不要在 UI 层判断。' });
  assert.equal(review.workspaceId, '');
  assert.equal(review.line, 2);
  assert.match(reviews.preview({ threadId: 'th-d' }).prompt, /a\.txt:2/);
});

test('评审台服务：文件状态、Stage 与 Revert 只走隔离工作区', t => {
  const { workspace, reviews } = fixture(t);
  writeFileSync(join(workspace.path, 'a.txt'), 'one\nedited\n');
  writeFileSync(join(workspace.path, 'b.txt'), 'new\n');

  const state = reviews.reviewFiles({ workspaceId: workspace.id });
  assert.deepEqual(state.files.map(file => file.path).sort(), ['a.txt', 'b.txt']);

  const staged = reviews.stage({ workspaceId: workspace.id, paths: ['b.txt'], action: 'stage' });
  assert.equal(staged.files.find(file => file.path === 'b.txt').staged, true);

  assert.throws(() => reviews.revert({ workspaceId: workspace.id, paths: ['b.txt'] }), /显式确认/);
  const reverted = reviews.revert({ workspaceId: workspace.id, paths: ['b.txt'], confirm: true });
  assert.equal(reverted.files.some(file => file.path === 'b.txt'), false);

  assert.throws(() => reviews.reviewFiles({ threadId: 'th-1' }), /只支持隔离工作区/);
  const preview = reviews.pullRequestPreview({ workspaceId: workspace.id, title: '评审台 PR' });
  assert.equal(preview.title, '评审台 PR');
  assert.match(reviews.pullRequestPreview({ workspaceId: workspace.id }).command, /gh pr create/);
});
