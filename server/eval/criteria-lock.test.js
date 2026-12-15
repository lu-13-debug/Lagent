import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLock, lockEntry, readLock, reviewLockUpdate, verifyLock } from './criteria-lock.js';
import { GOLDEN_TASKS } from './golden.js';
import { LIVE_TASKS } from './live.js';

test('评测 criteria 锁：当前 60 条任务与锁文件一致', () => {
  const current = buildLock();
  const locked = readLock();
  const result = verifyLock(current, locked);
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.equal(Object.keys(current.entries).length, GOLDEN_TASKS.length + LIVE_TASKS.length);
});

test('评测 criteria 锁：只改判分不改 criteria 会被拒绝登记', () => {
  const task = { id: 'demo', category: 'code', goal: '写文件', criteria: ['文件存在'] };
  const base = lockEntry({ ...task, expect: () => true, actions: [] });
  const previous = { schema: 'lagent.eval.criteria-lock/v1', entries: { 'live:demo': base } };
  const judgeOnly = { schema: 'lagent.eval.criteria-lock/v1', entries: { 'live:demo': lockEntry({ ...task, expect: () => false, actions: [] }) } };
  assert.equal(verifyLock(judgeOnly, previous).ok, false);
  const blocked = reviewLockUpdate(previous, judgeOnly);
  assert.equal(blocked.blocked.length, 1);
  assert.match(blocked.blocked[0].reason, /criteria 没同步/);

  const synced = { schema: 'lagent.eval.criteria-lock/v1', entries: { 'live:demo': lockEntry({ ...task, criteria: ['文件存在', '判分已更新'], expect: () => false, actions: [] }) } };
  const allowed = reviewLockUpdate(previous, synced);
  assert.equal(allowed.blocked.length, 0);
  assert.deepEqual(allowed.changed, ['live:demo']);
});

test('评测 criteria 锁：空 criteria、未登记任务与已删除任务都会被指出', () => {
  const task = { id: 'demo', category: 'docs', goal: '目标', criteria: [], expect: () => true };
  const base = lockEntry({ ...task, criteria: ['文件存在'] });
  const previous = { schema: 'lagent.eval.criteria-lock/v1', entries: { 'live:demo': base, 'live:gone': base } };
  const current = { schema: 'lagent.eval.criteria-lock/v1', entries: { 'live:demo': lockEntry(task), 'live:new': { ...base, id: 'new' } } };
  const result = verifyLock(current, previous);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(line => line.includes('criteria 为空')));
  assert.ok(result.errors.some(line => line.includes('live:new')));
  assert.ok(result.errors.some(line => line.includes('live:gone')));
  const review = reviewLockUpdate(previous, current);
  assert.deepEqual(review.added, ['live:new']);
  assert.deepEqual(review.removed, ['live:gone']);
});
