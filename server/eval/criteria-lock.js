// 评测任务与判分锁：任务目标、判分逻辑或脚本动作变了，必须同步修改 criteria 并重新登记，
// 防止只改期望值不改验收描述，让评测悄悄放水。
import crypto from 'node:crypto';
import fs from 'node:fs';
import { GOLDEN_TASKS } from './golden.js';
import { LIVE_TASKS } from './live.js';

export const LOCK_FILE = new URL('./criteria-lock.json', import.meta.url);

const hash = value => crypto.createHash('sha256')
  .update(typeof value === 'string' ? value : JSON.stringify(value))
  .digest('hex')
  .slice(0, 16);
const criteriaOf = task => (Array.isArray(task.criteria) ? task.criteria : []).map(item => String(item).trim());

export function lockEntry(task) {
  const criteria = criteriaOf(task);
  return {
    id: String(task.id || ''),
    category: String(task.category || ''),
    criteriaHash: hash(criteria),
    goalHash: hash(String(task.goal || '')),
    judgeHash: hash(`${String(task.expect || '')}|${JSON.stringify(task.verify || null)}|${JSON.stringify(task.steps || null)}`),
    actionsHash: hash({ actions: task.actions || null, seed: task.seed || null })
  };
}

export function buildLock({ golden = GOLDEN_TASKS, live = LIVE_TASKS } = {}) {
  const entries = {};
  for (const task of golden) entries[`golden:${task.id}`] = lockEntry(task);
  for (const task of live) entries[`live:${task.id}`] = lockEntry(task);
  return { schema: 'lagent.eval.criteria-lock/v1', lockedAt: new Date().toISOString().slice(0, 10), entries };
}

export function readLock(file = LOCK_FILE) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.schema !== 'lagent.eval.criteria-lock/v1' || !parsed.entries || typeof parsed.entries !== 'object') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writeLock(lock, file = LOCK_FILE) {
  fs.writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`, 'utf8');
}

export function reviewLockUpdate(previous, current) {
  const old = previous?.entries || {};
  const next = current?.entries || {};
  const added = [];
  const removed = [];
  const changed = [];
  const blocked = [];
  for (const [key, entry] of Object.entries(next)) {
    if (!old[key]) { added.push(key); continue; }
    const before = old[key];
    const taskChanged = before.goalHash !== entry.goalHash || before.judgeHash !== entry.judgeHash || before.actionsHash !== entry.actionsHash;
    const criteriaChanged = before.criteriaHash !== entry.criteriaHash;
    const emptyCriteria = entry.criteriaHash === hash([]);
    if (emptyCriteria) blocked.push({ key, reason: 'criteria 为空' });
    if (taskChanged && !criteriaChanged) blocked.push({ key, reason: '任务目标/判分/动作变了但 criteria 没同步修改' });
    if (taskChanged || criteriaChanged || before.category !== entry.category) changed.push(key);
  }
  for (const key of Object.keys(old)) if (!next[key]) removed.push(key);
  return { added, removed, changed, blocked };
}

export function verifyLock(current, previous) {
  const errors = [];
  if (!previous) return { ok: false, errors: ['缺少 criteria-lock.json；运行 npm run eval:criteria -- --update 登记'] };
  const old = previous.entries || {};
  const next = current.entries || {};
  for (const key of Object.keys(next)) {
    if (!old[key]) { errors.push(`${key} 未登记 criteria`); continue; }
    const entry = next[key];
    const before = old[key];
    if (before.criteriaHash !== entry.criteriaHash) errors.push(`${key} 的 criteria 已变化，需重新登记`);
    if (before.goalHash !== entry.goalHash) errors.push(`${key} 的 goal 已变化，需同步 criteria 并重新登记`);
    if (before.judgeHash !== entry.judgeHash) errors.push(`${key} 的判分逻辑已变化，需同步 criteria 并重新登记`);
    if (before.actionsHash !== entry.actionsHash) errors.push(`${key} 的动作/夹具已变化，需确认 criteria 并重新登记`);
    if (before.category !== entry.category) errors.push(`${key} 的分类已变化，需重新登记`);
  }
  for (const key of Object.keys(old)) if (!next[key]) errors.push(`${key} 已删除但锁里仍存在`);
  const { blocked } = reviewLockUpdate(previous, current);
  for (const item of blocked) errors.push(`${item.key}：${item.reason}`);
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}
