import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createRunEventLog } from './work/run-events.js';
import { createMemoryNotes } from './work/memory-notes.js';
import { createMemoryCapture } from './work/memory-capture.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-memory-capture-'));
  const store = new Store(dir);
  const notes = createMemoryNotes(store, {
    ownerId: 'local',
    masterEnabled: true,
    now: () => '2026-12-07T10:00:00.000Z'
  });
  notes.saveSettings('p1', { enabled: true });
  const events = createRunEventLog(store, { ownerId: 'local' });
  const logs = [];
  const capture = createMemoryCapture({ store, memoryNotes: notes, log: entry => logs.push(entry) });
  t.after(() => {
    events.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { store, notes, events, capture, logs };
}

function seeTwoEvents(events) {
  events.record({ id: 'e1', type: 'ticket', ticketId: 'tk1', payload: { id: 'tk1', conversationId: 't1', status: 'working' } });
  events.record({ id: 'e2', type: 'run', ticketId: 'tk1', runId: 'r1', payload: { conversationId: 't1', status: 'failed' } });
}

const runInput = (overrides = {}) => ({
  project: { id: 'p1', name: 'Lagent' },
  ticket: { id: 'tk1', title: '修复登录接口', runId: 'r1' },
  status: 'failed',
  summary: '命令超时，重新跑也没用',
  files: ['server/auth.js'],
  executorId: 'codex',
  projectChatId: 'c1',
  ...overrides
});

test('run finalize 后异步写 candidate，带规则、证据与陷阱', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  capture.afterRun(runInput());
  assert.equal(notes.list('p1').length, 0, '抽取应异步执行，不阻塞 finalize');
  await capture.flush();
  const [note] = notes.list('p1');
  assert.ok(note);
  assert.equal(note.status, 'candidate');
  assert.equal(note.kind, 'trap');
  assert.equal(note.provenanceRunId, 'r1');
  assert.equal(note.provenanceThreadId, 't1');
  assert.equal(note.provenanceEventFrom, 1);
  assert.equal(note.provenanceEventTo, 2);
  assert.match(note.body, /^规则：/);
  assert.match(note.body, /证据：run r1，event 1-2/);
  assert.match(note.body, /陷阱：/);
  assert.match(note.body, /超时/);
});

test('没有 event 段就不入库', async t => {
  const { notes, capture } = fixture(t);
  capture.afterRun(runInput({ ticket: { id: 'tk-missing', title: '没有事件' } }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 0);
});

test('成功且有改动时写 rule；无关键改动不写', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  capture.afterRun(runInput({ status: 'completed', summary: '已修复并跑过测试，注意先构建 dist。' }));
  await capture.flush();
  const [note] = notes.list('p1');
  assert.equal(note.kind, 'rule');
  assert.match(note.body, /陷阱：.*注意先构建 dist/);

  capture.afterRun(runInput({ ticket: { id: 'tk1', title: '随便问问', runId: 'r1' }, status: 'completed', summary: '', files: [] }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 1);
});

test('项目未启用时抽取 no-op', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  capture.afterRun(runInput({ project: { id: 'p-off', name: '未启用' } }));
  await capture.flush();
  assert.equal(notes.list('p-off').length, 0);
});

test('密钥与瞬时状态在候选阶段被丢弃，日志不含正文', async t => {
  const { notes, events, capture, logs } = fixture(t);
  seeTwoEvents(events);
  const secret = `sk-${'b'.repeat(24)}`;
  capture.afterRun(runInput({ summary: `已经改好，使用 ${secret} 调用接口` }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 0);
  assert.equal(JSON.stringify(logs).includes(secret), false);
  assert.equal(JSON.stringify(logs).includes('修复登录接口'), false);
});

test('真实捕获路径折叠换行后仍能过滤瞬时状态', async t => {
  const { notes, events, capture } = fixture(t);
  seeTwoEvents(events);
  capture.afterRun(runInput({
    status: 'completed',
    summary: '已修复。cwd=/tmp/work pid=123 余额：42.5 当前页面：checkout',
    files: ['src/auth.ts']
  }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 0, '折叠成一行后也不应写入瞬时状态');

  capture.afterRun(runInput({ summary: '统一余额口径，避免展示不一致。', files: ['src/auth.ts'] }));
  await capture.flush();
  assert.equal(notes.list('p1').length, 1);
});
