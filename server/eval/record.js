// 统一评测记录：把「任务、环境、轨迹、结果、成本」压成同一份 schema。
// 确定性任务和真实模型 A/B 都写这个结构，后续才能直接对比。
import { randomUUID } from 'node:crypto';

export const EVAL_SCHEMA = 'lagent.eval/v1';
export const EVAL_CATEGORIES = Object.freeze(['docs', 'tables', 'slides', 'code', 'approval']);

const text = (value, limit = 120) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');
const nonNegative = value => (Number.isFinite(value) && value > 0 ? value : 0);

export function normalizeCategory(value) {
  const category = text(value, 40).toLowerCase();
  return EVAL_CATEGORIES.includes(category) ? category : 'code';
}

/**
 * 一条任务结果。passed 只由任务自己的状态断言决定，不接受执行器自报「完成」。
 * acceptance 是 Lagent 的自动验收结果；没有验收时保留 null，避免把「没人验」写成「通过」。
 */
export function createEvalRecord({
  task,
  passed,
  status = null,
  durationMs = 0,
  trajectory = [],
  acceptance = null,
  error = null,
  mode = 'deterministic',
  startedAt = null,
  finishedAt = null,
  cost = null
} = {}) {
  const id = text(task?.id, 100);
  if (!id) throw new TypeError('评测任务缺少 id');
  return {
    schema: EVAL_SCHEMA,
    id: randomUUID(),
    taskId: id,
    name: text(task.name || id),
    category: normalizeCategory(task.category),
    deliverable: text(task.deliverable, 80),
    mode: text(mode, 40) || 'deterministic',
    passed: Boolean(passed),
    outcome: passed ? 'passed' : 'failed',
    status: status ? text(status, 40) : null,
    durationMs: Math.round(nonNegative(durationMs)),
    criteria: Array.isArray(task.criteria) ? task.criteria.map(item => text(item, 160)).filter(Boolean) : [],
    acceptance: acceptance ? {
      status: text(acceptance.status, 30) || 'unknown',
      ...(acceptance.command ? { command: text(acceptance.command, 240) } : {})
    } : null,
    trajectory: Array.isArray(trajectory) ? trajectory.map(step => ({
      step: Number.isSafeInteger(step?.step) ? step.step : 0,
      executor: text(step?.executor, 60),
      status: text(step?.status, 40)
    })) : [],
    error: error ? text(error, 500) : null,
    cost: {
      tokens: Math.round(nonNegative(cost?.tokens)),
      usd: Number(nonNegative(cost?.usd).toFixed(6))
    },
    startedAt: startedAt || null,
    finishedAt: finishedAt || null
  };
}

function ratio(passed, total) {
  return total ? Number((passed / total).toFixed(3)) : 0;
}

export function summarizeRecords(records) {
  const rows = Array.isArray(records) ? records : [];
  const byCategory = {};
  for (const category of EVAL_CATEGORIES) {
    const subset = rows.filter(row => row.category === category);
    const passed = subset.filter(row => row.passed).length;
    byCategory[category] = {
      total: subset.length,
      passed,
      failed: subset.length - passed,
      passRate: ratio(passed, subset.length)
    };
  }
  const passed = rows.filter(row => row.passed).length;
  const tokens = rows.reduce((sum, row) => sum + (Number.isFinite(row?.cost?.tokens) ? row.cost.tokens : 0), 0);
  const usd = rows.reduce((sum, row) => sum + (Number.isFinite(row?.cost?.usd) ? row.cost.usd : 0), 0);
  return {
    schema: EVAL_SCHEMA,
    total: rows.length,
    passed,
    failed: rows.length - passed,
    passRate: ratio(passed, rows.length),
    byCategory,
    totalTokens: tokens,
    totalCostUsd: Number(usd.toFixed(6))
  };
}

export function reportOf(records) {
  const rows = Array.isArray(records) ? records : [];
  return { schema: EVAL_SCHEMA, summary: summarizeRecords(rows), records: rows };
}
