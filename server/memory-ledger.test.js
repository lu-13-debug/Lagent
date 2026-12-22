import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.js';
import { createTempDir, removeTempDir } from './test-temp.js';
import { createMemoryLedger, memoryLedgerEnabled, MEMORY_LEDGER_FLAG, MEMORY_LEDGER_EVAL_CASES } from './work/memory-ledger.js';
import { registerMemoryLedgerRoutes } from './work/memory-ledger-routes.js';

function freshStore(label) {
  const dir = createTempDir(`lagent-mledger-${label}-`);
  return { dir, store: new Store(dir) };
}

test('记忆底座默认关闭：开关解析、服务拒绝写入与路由返回 403', async () => {
  assert.equal(memoryLedgerEnabled({}), false);
  assert.equal(memoryLedgerEnabled({ [MEMORY_LEDGER_FLAG]: '1' }), true);
  const { dir, store } = freshStore('off');
  try {
    const memory = createMemoryLedger({ store, environment: {} });
    assert.equal(memory.status().enabled, false);
    assert.throws(() => memory.append({ text: '不应写入' }), error => error.status === 403 && error.code === 'MEMORY_LEDGER_DISABLED');
    const registered = new Map();
    const app = { get: (route, handler) => registered.set(`GET ${route}`, handler), post: (route, handler) => registered.set(`POST ${route}`, handler) };
    registerMemoryLedgerRoutes(app, { memoryLedger: memory });
    const statusResponse = { json: payload => statusResponse.payload = payload };
    registered.get('GET /api/work/memory-ledger')({}, statusResponse);
    assert.equal(statusResponse.payload.enabled, false);
    const eventsResponse = { json: payload => eventsResponse.payload = payload };
    registered.get('GET /api/work/memory-ledger/events')({ query: {} }, eventsResponse);
    assert.equal(eventsResponse.payload.enabled, false);
    assert.deepEqual(eventsResponse.payload.events, []);
    let failure = null;
    await registered.get('POST /api/work/memory-ledger/events')({ body: { text: 'x' } }, { status: () => ({ json: () => {} }) }, error => { failure = error; });
    assert.equal(failure.status, 403);
  } finally { removeTempDir(dir); }
});

test('append-only 事件日志、FTS5 检索与可选向量重排', () => {
  const { dir, store } = freshStore('search');
  try {
    const memory = createMemoryLedger({ store, environment: { [MEMORY_LEDGER_FLAG]: '1' } });
    assert.equal(memory.status().fts5, true);
    const first = memory.append({ kind: 'rule', text: '总是使用 pnpm 安装依赖', projectId: 'p1', tags: ['依赖'] });
    const second = memory.append({ kind: 'fact', text: '部署使用 docker compose 启动服务', projectId: 'p2' });
    const third = memory.append({ kind: 'procedure', text: '周报必须写清本周进展与风险', projectId: 'p1' });
    assert.equal(first.event.seq, 1);
    assert.equal(second.event.seq, 2);
    assert.equal(memory.events({ projectId: 'p1' }).length, 2);
    assert.throws(() => memory.append({ text: '   ' }), error => error.status === 400);

    const hit = memory.search({ query: 'pnpm', projectId: 'p1' });
    assert.equal(hit.mode, 'fts5');
    assert.equal(hit.items[0].eventId, first.event.id);
    assert.equal(memory.search({ query: 'pnpm', projectId: 'p2' }).items.length, 0);

    // 中文文本可命中；关闭 FTS5 时回退 LIKE 扫描。
    const chinese = memory.search({ query: '周报', projectId: 'p1' });
    assert.ok(['fts5', 'like'].includes(chinese.mode));
    assert.equal(chinese.items[0].eventId, third.event.id);
    const noFts = createMemoryLedger({ store, environment: { [MEMORY_LEDGER_FLAG]: '1' }, fts: false });
    const fallback = noFts.search({ query: 'pnpm', projectId: 'p1' });
    assert.equal(fallback.mode, 'like');
    assert.equal(fallback.items[0].eventId, first.event.id);

    memory.setVector(first.event.id, [1, 0, 0]);
    memory.setVector(third.event.id, [0, 1, 0]);
    const pureVector = memory.search({ vector: [0.1, 1, 0], projectId: 'p1' });
    assert.equal(pureVector.mode, 'vector');
    assert.equal(pureVector.items[0].eventId, third.event.id);
    assert.throws(() => memory.setVector(first.event.id, [1, 'x']), error => error.code === 'MEMORY_LEDGER_VECTOR_INVALID');
    const hybrid = memory.search({ query: 'pnpm', vector: [0, 1, 0], projectId: 'p1' });
    assert.equal(hybrid.vector, true);
    assert.ok(hybrid.items.some(item => item.eventId === first.event.id));
  } finally { removeTempDir(dir); }
});

test('改口旧规则立即失效并传播到精选笔记，过期自动失效', () => {
  let clock = Date.parse('2026-12-21T00:00:00.000Z');
  const { dir, store } = freshStore('correct');
  try {
    const memory = createMemoryLedger({ store, environment: { [MEMORY_LEDGER_FLAG]: '1' }, now: () => new Date(clock).toISOString() });
    const oldRule = memory.append({ kind: 'rule', text: '提交前必须跑 npm run lint', projectId: 'p1' });
    const curated = memory.curate({ title: '提交规则', body: '先跑 lint', eventIds: [oldRule.event.id], projectId: 'p1' });
    assert.equal(curated.note.status, 'active');
    assert.throws(() => memory.curate({ title: '无来源', body: 'x', eventIds: [] }), error => error.code === 'MEMORY_LEDGER_PROVENANCE_REQUIRED');
    assert.throws(() => memory.curate({ title: '伪造来源', eventIds: ['me-missing'] }), error => error.code === 'MEMORY_LEDGER_PROVENANCE_MISSING');

    const corrected = memory.correct({ previousEventId: oldRule.event.id, text: '提交前必须跑 npm run check' });
    assert.equal(corrected.superseded, true);
    assert.deepEqual(corrected.affectedNotes, [curated.note.id]);
    const active = memory.events({ projectId: 'p1' });
    assert.equal(active.some(row => row.id === oldRule.event.id), false);
    assert.equal(active.some(row => row.id === corrected.event.id), true);
    assert.equal(memory.search({ query: 'lint', projectId: 'p1' }).items.length, 0);
    assert.equal(memory.search({ query: 'check', projectId: 'p1' }).items[0].eventId, corrected.event.id);
    const oldNote = memory.note(curated.note.id).note;
    assert.equal(oldNote.status, 'superseded');
    assert.equal(memory.notes({ projectId: 'p1' }).length, 0);
    assert.equal(memory.notes({ projectId: 'p1', includeInactive: true }).length, 1);

    const newer = memory.curate({ title: '新的提交规则', body: '改用 npm run check', eventIds: [corrected.event.id], projectId: 'p1', supersedes: curated.note.id });
    assert.equal(newer.note.status, 'active');
    assert.equal(memory.notes({ projectId: 'p1' }).length, 1);

    const expiring = memory.append({ kind: 'fact', text: '临时发布窗口在周五', projectId: 'p1', expiresAt: '2026-12-22T00:00:00.000Z' });
    const expNote = memory.curate({ title: '发布窗口', body: '周五', eventIds: [expiring.event.id], projectId: 'p1', expiresAt: '2026-12-22T00:00:00.000Z' });
    assert.equal(expNote.note.status, 'active');
    clock = Date.parse('2026-12-23T00:00:00.000Z');
    const after = memory.notes({ projectId: 'p1', includeInactive: true });
    assert.equal(after.find(item => item.id === expNote.note.id).status, 'expired');
    assert.equal(after.some(item => item.id === expNote.note.id && item.active), false);
    assert.equal(memory.events({ projectId: 'p1', includeInactive: true }).find(row => row.id === expiring.event.id).status, 'expired');
  } finally { removeTempDir(dir); }
});

test('撤回与硬删除传播到精选笔记并从检索与 FTS 移除', () => {
  const { dir, store } = freshStore('erase');
  try {
    const memory = createMemoryLedger({ store, environment: { [MEMORY_LEDGER_FLAG]: '1' } });
    const secret = memory.append({ kind: 'fact', text: '旧服务器口令是旧口令临时口令', projectId: 'p1' });
    const note = memory.curate({ title: '服务器备忘', eventIds: [secret.event.id], projectId: 'p1' });
    const retracted = memory.retract({ eventId: secret.event.id, reason: '信息已过期' });
    assert.equal(retracted.active, false);
    assert.deepEqual(retracted.affectedNotes, [note.note.id]);
    assert.equal(memory.note(note.note.id).note.active, false);
    assert.equal(memory.search({ query: 'hunter2', projectId: 'p1' }).items.length, 0);

    const another = memory.append({ kind: 'fact', text: '临时文件存放在 /tmp/build-42 目录', projectId: 'p1' });
    const anotherNote = memory.curate({ title: '构建目录', eventIds: [another.event.id], projectId: 'p1' });
    const erased = memory.erase({ eventIds: [another.event.id], reason: '用户要求删除' });
    assert.deepEqual(erased.erased, [another.event.id]);
    assert.deepEqual(erased.affectedNotes, [anotherNote.note.id]);
    assert.equal(store.get('memory-ledger-event', another.event.id), null);
    assert.equal(memory.search({ query: 'build-42', projectId: 'p1' }).items.length, 0);
    assert.equal(memory.note(anotherNote.note.id).note.status, 'deleted');
    assert.equal(memory.notes({ projectId: 'p1' }).length, 0);
    assert.throws(() => memory.erase({ eventIds: [] }), error => error.status === 400);
    // 审计记录不包含被删除原文。
    const audit = memory.events({ includeInactive: true }).find(row => row.kind === 'erase_audit');
    assert.ok(audit);
    assert.equal(audit.text.includes('build-42'), false);
  } finally { removeTempDir(dir); }
});

test('决策记忆默认 suggest、需显式接受，并暴露改口/过期/长程/删除传播评测用例', () => {
  const { dir, store } = freshStore('suggest');
  try {
    const memory = createMemoryLedger({ store, environment: { [MEMORY_LEDGER_FLAG]: '1' } });
    assert.deepEqual({ mode: memory.decisionMode().mode, autoApply: memory.decisionMode().autoApply }, { mode: 'suggest', autoApply: false });
    assert.throws(() => memory.suggest({ goal: '部署', suggestion: { text: 'x' }, mode: 'auto' }), error => error.code === 'MEMORY_LEDGER_AUTO_DISABLED');
    const made = memory.suggest({ goal: '发布周报', suggestion: { text: '先汇总本周已完成事项' }, projectId: 'p1' });
    assert.equal(made.mode, 'suggest');
    assert.equal(made.autoApplied, false);
    assert.equal(memory.suggestions({ projectId: 'p1' }).suggestions.length, 1);
    const accepted = memory.acceptSuggestion({ id: made.suggestion.id, by: 'desktop' });
    assert.equal(accepted.suggestion.status, 'accepted');
    assert.equal(accepted.suggestion.autoApplied, false);
    const again = memory.acceptSuggestion({ id: made.suggestion.id });
    assert.equal(again.idempotent, true);

    const cases = memory.evalCases();
    assert.equal(cases.total, 4);
    assert.deepEqual(cases.cases.map(item => item.id), ['correction-invalidates-old', 'expiry', 'long-term-retrieval', 'provenance-delete-propagation']);
    assert.equal(MEMORY_LEDGER_EVAL_CASES.length, 4);
    assert.equal(memory.status().evalCases, 4);
  } finally { removeTempDir(dir); }
});
