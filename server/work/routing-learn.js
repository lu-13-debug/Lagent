// 路由学习：只从决策事件里统计成功率与改选率，不训练模型、不改硬约束。
// 单个执行器的证据最多让成功率偏移 ±0.05，关掉开关即完全回到规则路由。
export const ROUTING_LEARN_ENV = 'LAGENT_ROUTING_LEARN';
const HALF_LIFE_DAYS = 30;
const MAX_EVIDENCE_AGE_DAYS = 90;
const MAX_BIAS = 0.05;
const CALIBRATION_EVERY = 100;
const SUCCESS_OUTCOMES = new Set(['success', 'completed']);
const FAILURE_OUTCOMES = new Set(['failure', 'failed', 'blocked', 'unverified']);
const HIGH_RISK = new Set(['external-send', 'destructive']);

export function routingLearningEnabled(env = process.env) {
  return String(env?.[ROUTING_LEARN_ENV] ?? '1').trim() !== '0';
}

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const round = (value, digits = 4) => Number(value.toFixed(digits));

function ageDays(createdAt, nowMs) {
  const stamp = Date.parse(createdAt);
  if (!Number.isFinite(stamp)) return null;
  return Math.max(0, (nowMs - stamp) / 86400000);
}

function decayWeight(days) {
  return 0.5 ** (days / HALF_LIFE_DAYS);
}

function outcomeSignal(outcome) {
  if (SUCCESS_OUTCOMES.has(outcome)) return 1;
  if (FAILURE_OUTCOMES.has(outcome)) return -1;
  return 0;
}

// 回放事件：每个执行器得到带衰减的成功/失败/被改选证据，折算成不超过 ±0.05 的偏移。
export function replayRoutingEvents(events = [], { now = new Date().toISOString(), calibrationEvery = CALIBRATION_EVERY } = {}) {
  const nowMs = Date.parse(now);
  const byExecutor = new Map();
  const byTaskType = new Map();
  let overrides = 0, overrideSamples = 0, total = 0;
  for (const event of Array.isArray(events) ? events : []) {
    if (!event || event.kind !== 'routing') continue;
    const days = ageDays(event.createdAt, nowMs);
    if (days === null || days > MAX_EVIDENCE_AGE_DAYS) continue;
    const weight = decayWeight(days);
    total += 1;
    if (event.overriddenTo) {
      overrides += 1;
      overrideSamples += 1;
    } else if (event.outcome) {
      overrideSamples += 1;
    }
    const add = (executorId, signal) => {
      if (typeof executorId !== 'string' || !executorId || !signal) return;
      const row = byExecutor.get(executorId) || { weight: 0, evidence: 0, successes: 0, failures: 0, overridesAway: 0, overridesToward: 0 };
      row.weight += weight;
      row.evidence += weight * signal;
      if (signal > 0) row.successes += 1;
      if (signal < 0) row.failures += 1;
      byExecutor.set(executorId, row);
    };
    add(event.chosenExecutor, outcomeSignal(event.outcome));
    if (event.overriddenTo && event.overriddenTo !== event.chosenExecutor) {
      add(event.chosenExecutor, -1);
      add(event.overriddenTo, 0.5);
      byExecutor.get(event.chosenExecutor).overridesAway += 1;
      byExecutor.get(event.overriddenTo).overridesToward += 1;
    }
    const key = `${event.domain || 'general'}:${event.deliverable || 'any'}`;
    const bucket = byTaskType.get(key) || { weight: 0, evidence: 0, samples: 0 };
    bucket.weight += weight;
    bucket.evidence += weight * outcomeSignal(event.outcome);
    if (event.outcome) bucket.samples += 1;
    byTaskType.set(key, bucket);
  }
  const executors = {};
  const weightChanges = {};
  for (const [executorId, row] of byExecutor) {
    const mean = row.weight > 0 ? row.evidence / row.weight : 0;
    const bias = round(clamp(mean, -1, 1) * MAX_BIAS);
    executors[executorId] = {
      bias,
      samples: row.successes + row.failures,
      successes: row.successes,
      failures: row.failures,
      overridesAway: row.overridesAway,
      overridesToward: row.overridesToward,
      decayedWeight: round(row.weight)
    };
    if (bias !== 0) weightChanges[executorId] = bias;
  }
  const types = {};
  for (const [key, row] of byTaskType) {
    types[key] = { samples: row.samples, successRate: row.weight > 0 ? round((row.evidence / row.weight + 1) / 2, 2) : null };
  }
  // 每满 100 条才重算一次阈值；样本不足时不校准，保持 0.55。
  const bucketCount = Math.floor(total / Math.max(1, calibrationEvery));
  const overrideRate = overrideSamples ? round(overrides / overrideSamples, 3) : 0;
  const askThreshold = bucketCount < 1 ? 0.55 : round(clamp(0.55 + (overrideRate - 0.2) * 0.25, 0.45, 0.7), 2);
  return {
    total,
    calibrationBucket: bucketCount,
    overrideRate,
    askThreshold,
    executors,
    taskTypes: types,
    weightChanges
  };
}

// 把有界偏移写回名册；高风险任务不应用学习，避免一次改选翻转外部发送/破坏性操作。
export function applyRoutingLearning(roster = [], snapshot = null, { risk = 'read-only' } = {}) {
  if (!snapshot || HIGH_RISK.has(risk)) return roster;
  return roster.map(agent => {
    const learned = snapshot.executors?.[agent.id];
    if (!learned || !learned.samples) return agent;
    const base = Number.isFinite(agent.reliability?.successRate) ? agent.reliability.successRate : 0.5;
    const successRate = round(clamp(base + learned.bias, 0.05, 0.95), 2);
    return {
      ...agent,
      reliability: { ...(agent.reliability || {}), successRate, baseSuccessRate: base, learning: { bias: learned.bias, samples: learned.samples } }
    };
  });
}

// 项目偏好按「域 + 交付物」匹配，其次只按域；只认已知的执行器 id。
export function routingPreferenceOf(project, analysis = {}) {
  const rows = Array.isArray(project?.routingPreferences) ? project.routingPreferences : [];
  const domain = analysis.domain || '';
  const deliverable = analysis.deliverable || '';
  const match = rows.find(row => row && row.domain === domain && row.deliverable === deliverable)
    || rows.find(row => row && row.domain === domain && (!row.deliverable || row.deliverable === 'any'));
  return typeof match?.executorId === 'string' ? match.executorId : '';
}

// 引擎侧入口：只在开关打开时回放事件；异常时保持规则路由。
export function learnedRoutingFor(roster, { decisionLog, projectId = null, analysis = {}, enabled = true } = {}) {
  if (!enabled) return { roster, askThreshold: 0.55, snapshot: null };
  try {
    const snapshot = replayRoutingEvents(decisionLog.list({ projectId: projectId || null, kind: 'routing', limit: 500 }));
    return { roster: applyRoutingLearning(roster, snapshot, { risk: analysis?.risk }), askThreshold: snapshot.askThreshold, snapshot };
  } catch {
    return { roster, askThreshold: 0.55, snapshot: null };
  }
}

// 工单结束后把结果写回最近的待结决策事件；只做 7 天内、同项目、命中执行器的匹配。
export function settleRoutingOutcome(decisionLog, projectId, executorId, status, nowMs = Date.now()) {
  const outcome = status === 'completed' ? 'success' : status === 'failed' || status === 'blocked' ? 'failure' : status === 'cancelled' ? 'cancelled' : '';
  if (!projectId || !outcome || !executorId) return;
  const pending = decisionLog.list({ projectId, kind: 'routing', limit: 100 })
    .find(row => !row.outcome && Date.parse(row.createdAt) >= nowMs - 7 * 86400000
      && (row.chosenExecutor === executorId || (row.candidates || []).includes(executorId)));
  if (pending) decisionLog.update(pending.id, { outcome });
}
