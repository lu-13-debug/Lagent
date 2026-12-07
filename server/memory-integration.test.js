import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createRunEventLog } from './work/run-events.js';
import { createMemoryNotes } from './work/memory-notes.js';
import { createMemoryCapture } from './work/memory-capture.js';
import { createMemoryInjection } from './work/memory-inject.js';

// 串起一条完整链路：run finalize 抽候选 → 人工确认 → 编译注入 → 新会话复用 → 回滚。
test('run finalize → candidate → approve → inject → rollback 全链路', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-memory-integration-'));
  const store = new Store(dir);
  const events = createRunEventLog(store, { ownerId: 'local' });
  let tick = 0;
  const now = () => new Date(Date.parse('2026-12-07T10:00:00.000Z') + (tick++) * 1000).toISOString();
  const notes = createMemoryNotes(store, { ownerId: 'local', masterEnabled: true, now });
  const capture = createMemoryCapture({ store, memoryNotes: notes });
  const injection = createMemoryInjection({ store, memoryNotes: notes, now });
  t.after(() => {
    events.close();
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  notes.saveSettings('p1', { enabled: true });
  events.record({ id: 'e1', type: 'ticket', ticketId: 'tk1', payload: { id: 'tk1', conversationId: 't1', status: 'working' } });
  events.record({ id: 'e2', type: 'run', ticketId: 'tk1', runId: 'r1', payload: { conversationId: 't1', status: 'completed' } });

  capture.afterRun({
    project: { id: 'p1', name: 'Lagent' },
    ticket: { id: 'tk1', title: '修复构建顺序', runId: 'r1' },
    status: 'completed',
    summary: '已修复并跑过测试，注意先构建 dist。',
    files: ['src/App.tsx'],
    executorId: 'codex',
    projectChatId: 'c1'
  });
  await capture.flush();

  const [candidate] = notes.list('p1', { status: 'candidate' });
  assert.ok(candidate, 'finalize 后应产生候选');
  assert.equal(injection.blockFor('p1'), '', '候选未确认前不能注入');

  const approved = notes.approve(candidate.id);
  assert.equal(approved.status, 'confirmed');
  const firstBlock = injection.blockFor('p1');
  assert.match(firstBlock, /修复构建顺序/);
  assert.match(firstBlock, /先构建 dist/);
  const first = injection.latest('p1');
  assert.deepEqual(first.noteIds, [candidate.id]);

  // 新会话用新的编译器实例读取，仍复用同一份快照。
  const secondSession = createMemoryInjection({ store, memoryNotes: notes, now });
  assert.equal(secondSession.blockFor('p1'), firstBlock);
  assert.equal(secondSession.latest('p1').id, first.id);

  const second = notes.createCandidate({
    projectId: 'p1', kind: 'rule', title: '提交前跑类型检查',
    body: '规则：提交前跑类型检查。\n证据：run r2，event 3-4。\n陷阱：无。',
    provenanceRunId: 'r2', provenanceThreadId: 't2', provenanceEventFrom: 3, provenanceEventTo: 4
  });
  notes.approve(second.note.id);
  assert.match(injection.blockFor('p1'), /提交前跑类型检查/);
  assert.equal(injection.latest('p1').previousSnapshotId, first.id);

  const rolled = injection.rollback('p1', first.id);
  assert.equal(rolled.content, firstBlock);
  assert.doesNotMatch(injection.blockFor('p1'), /提交前跑类型检查/);
  assert.equal(notes.get(candidate.id).status, 'confirmed', '回滚只影响注入内容，不改笔记状态');
});
