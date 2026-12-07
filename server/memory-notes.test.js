import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createMemoryNotes, ruleFingerprint } from './work/memory-notes.js';
import { createRunEventLog } from './work/run-events.js';

function fixture(t, ownerId = 'local') {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-memory-notes-'));
  const store = new Store(dir);
  const notes = createMemoryNotes(store, {
    ownerId,
    masterEnabled: true,
    now: () => '2026-12-07T10:00:00.000Z'
  });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, store, notes };
}

const noteInput = (overrides = {}) => ({
  projectId: 'p1',
  kind: 'rule',
  title: 'e2e 先构建 dist',
  body: '规则：先构建 dist 再跑 e2e。\n证据：run r1，event 1-2。\n陷阱：不要依赖仓库根 dist。',
  provenanceRunId: 'r1',
  provenanceThreadId: 't1',
  provenanceEventFrom: 1,
  provenanceEventTo: 2,
  ...overrides
});

test('记忆层表结构与索引在 Store 初始化时就位', t => {
  const { store } = fixture(t);
  const tables = new Set(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
  for (const table of ['memory_notes', 'injected_snapshots', 'dream_runs']) assert.ok(tables.has(table), `缺少表 ${table}`);
  const indexes = new Set(store.db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(row => row.name));
  for (const index of ['memory_notes_project', 'memory_notes_hash', 'injected_snapshots_project', 'dream_runs_project']) {
    assert.ok(indexes.has(index), `缺少索引 ${index}`);
  }
});

test('候选笔记必须带来源 run 与事件段', t => {
  const { notes } = fixture(t);
  notes.saveSettings('p1', { enabled: true });
  assert.throws(() => notes.createCandidate(noteInput({ provenanceRunId: '' })), /来源 run/);
  assert.throws(() => notes.createCandidate(noteInput({ provenanceEventFrom: 0 })), /事件段/);
  assert.throws(() => notes.createCandidate(noteInput({ provenanceEventFrom: 5, provenanceEventTo: 2 })), /事件段/);
  assert.equal(notes.list('p1').length, 0);
});

test('项目未启用时抽取 no-op，启用后只写 candidate', t => {
  const { notes } = fixture(t);
  assert.deepEqual(notes.settings('p1'), { projectId: 'p1', enabled: false, updatedAt: null });
  assert.equal(notes.createCandidate(noteInput()).skipped, 'disabled');
  notes.saveSettings('p1', { enabled: true });
  const created = notes.createCandidate(noteInput());
  assert.equal(created.created, true);
  assert.equal(created.note.status, 'candidate');
  assert.equal(created.note.provenanceEventFrom, 1);
  assert.equal(created.note.provenanceThreadId, 't1');
  assert.equal(notes.list('p1', { status: 'confirmed' }).length, 0);
});

test('密钥、隐私与带值的瞬时状态不入库', t => {
  const { notes } = fixture(t);
  notes.saveSettings('p1', { enabled: true });
  const secret = `sk-${'a'.repeat(24)}`;
  assert.equal(notes.createCandidate(noteInput({ body: `规则：使用 ${secret} 调用。` })).skipped, 'secret');
  assert.equal(notes.createCandidate(noteInput({ body: '规则：订单号：A123456 要保留。' })).skipped, 'privacy');
  assert.equal(notes.createCandidate(noteInput({ body: '规则：先看日志。\ncwd=/tmp/work\n证据：run r1，event 1-2。' })).skipped, 'transient');
  assert.equal(notes.list('p1').length, 0);
  // 只提概念、不带值时不误杀。
  const accepted = notes.createCandidate(noteInput({ title: '余额口径', body: '规则：余额口径按自然日统计。\n证据：run r1，event 1-2。\n陷阱：无。' }));
  assert.equal(accepted.created, true);
});

test('同一规则跨 run 去重，证据行不参与指纹', t => {
  const { notes } = fixture(t);
  notes.saveSettings('p1', { enabled: true });
  const first = notes.createCandidate(noteInput({ provenanceEventFrom: 1, provenanceEventTo: 2 }));
  const second = notes.createCandidate(noteInput({ provenanceEventFrom: 8, provenanceEventTo: 9, body: '规则：先构建 dist 再跑 e2e。\n证据：run r2，event 8-9。\n陷阱：不要依赖仓库根 dist。' }));
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.skipped, 'duplicate');
  assert.equal(notes.list('p1').length, 1);
  const fingerprintA = ruleFingerprint({ projectId: 'p1', kind: 'rule', title: 'x', body: '规则：a\n证据：run 1，event 1-2。' });
  const fingerprintB = ruleFingerprint({ projectId: 'p1', kind: 'rule', title: 'x', body: '规则：a\n证据：run 2，event 3-4。' });
  assert.equal(fingerprintA, fingerprintB);
});

test('批准与驳回是终态，不能重复处理', t => {
  const { notes } = fixture(t);
  notes.saveSettings('p1', { enabled: true });
  const candidate = notes.createCandidate(noteInput()).note;
  const confirmed = notes.approve(candidate.id);
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.validFrom, '2026-12-07T10:00:00.000Z');
  assert.equal(confirmed.lastVerifiedAt, '2026-12-07T10:00:00.000Z');
  assert.throws(() => notes.approve(candidate.id), /已经确认/);
  assert.throws(() => notes.reject(candidate.id), /只有候选/);

  const another = notes.createCandidate(noteInput({ title: '另一条规则', body: '规则：另一条。\n证据：run r1，event 1-2。\n陷阱：无。' })).note;
  const rejected = notes.reject(another.id);
  assert.equal(rejected.status, 'rejected');
  assert.equal(notes.list('p1', { status: 'rejected' }).length, 1);
});

test('项目与 owner 隔离，删除项目清空笔记和设置', t => {
  const { store, notes } = fixture(t);
  notes.saveSettings('p1', { enabled: true });
  notes.saveSettings('p2', { enabled: true });
  notes.createCandidate(noteInput());
  notes.createCandidate(noteInput({ projectId: 'p2', provenanceThreadId: 't2' }));
  assert.equal(notes.list('p1').length, 1);
  assert.equal(notes.list('p2').length, 1);

  const other = createMemoryNotes(store, { ownerId: 'other', masterEnabled: true });
  other.saveSettings('p1', { enabled: true });
  other.createCandidate(noteInput({ title: '别人的笔记' }));
  assert.equal(other.list('p1').length, 1);
  assert.equal(notes.list('p1').length, 1);

  assert.equal(notes.removeProject('p1'), 1);
  assert.equal(notes.list('p1').length, 0);
  assert.deepEqual(notes.settings('p1').enabled, false);
  assert.equal(notes.list('p2').length, 1);
});

test('手动复核：有事件段则更新核对时间，无事件段则降置信度', t => {
  const { store, notes } = fixture(t);
  notes.saveSettings('p1', { enabled: true });
  const log = createRunEventLog(store, { ownerId: 'local' });
  const event = log.record({ id: 'e1', type: 'ticket', ticketId: 'tk1', payload: { id: 'tk1', conversationId: 't1' } });
  assert.equal(event.seq, 1);
  assert.equal(event.threadId, 't1');

  const verified = notes.createCandidate(noteInput({ provenanceEventFrom: 1, provenanceEventTo: 1 })).note;
  const stale = notes.createCandidate(noteInput({
    title: '已经找不到证据的规则',
    body: '规则：旧规则。\n证据：run r-old，event 9999-9999。\n陷阱：无。',
    provenanceEventFrom: 9999,
    provenanceEventTo: 9999
  })).note;
  notes.approve(verified.id);
  notes.approve(stale.id);

  const result = notes.dreamOnce('p1');
  assert.equal(result.checked, 2);
  assert.equal(result.verified, 1);
  assert.equal(result.stale, 1);
  const afterVerified = notes.get(verified.id);
  const afterStale = notes.get(stale.id);
  assert.equal(afterVerified.lastVerifiedAt, '2026-12-07T10:00:00.000Z');
  assert.equal(afterStale.confidence, 0.6);
  assert.equal(afterStale.status, 'confirmed');
});
