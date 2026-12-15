// 低风险自动决策门控：默认关闭；只有显式开启且通过全部安全阈值时才应用已确认规则。
// 审批语义不变：这里只决定“是否预选/自动选择”，不代签任何工具、命令或越权审批。
import { createHash } from 'node:crypto';
import { taskSignature } from './task-signature.js';

export const DECISION_AUTO_ENV = 'LAGENT_DECISION_AUTO';
export const DECISION_POLICY_SETTING = 'decision-setting';
export const AUTO_MODES = new Set(['0', 'suggest', 'auto']);
export const AUTO_TYPES = new Set(['template', 'executor', 'plan_shape']);
export const DEFAULT_MIN_CONFIDENCE = 0.75;
export const DEFAULT_MIN_STREAK = 2;
export const DEFAULT_DAILY_LIMIT = 5;

const SUCCESS_OUTCOMES = new Set(['completed', 'success']);
const RISK_LEVELS = new Map([
  ['low', 'low'],
  ['read-only', 'low'],
  ['medium', 'medium'],
  ['write-local', 'medium'],
  ['high', 'high'],
  ['external-send', 'high'],
  ['destructive', 'high']
]);

export function decisionAutoMode(env = process.env) {
  const raw = typeof env?.[DECISION_AUTO_ENV] === 'string' ? env[DECISION_AUTO_ENV].trim().toLowerCase() : '';
  return AUTO_MODES.has(raw) ? raw : '0';
}

export function riskLevelOf(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return RISK_LEVELS.get(raw) || 'high';
}

export function riskAllowed(value) {
  const level = riskLevelOf(value);
  return level === 'low' || level === 'medium';
}

function numberOption(value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER, integer = false } = {}) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return integer && !Number.isSafeInteger(parsed) ? fallback : parsed;
}

function projectOf(value) {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : '';
}

const settingId = (ownerId, projectId) => `ds_${createHash('sha256')
  .update(`${ownerId}\u0000${projectId}`)
  .digest('hex')
  .slice(0, 40)}`;

export function createDecisionPolicy({
  store,
  env = process.env,
  ownerId = 'local',
  now = () => new Date().toISOString(),
  log = null,
  rules = null,
  mode,
  minConfidence,
  minStreak,
  dailyLimit,
  enabled
} = {}) {
  if (!store) throw new TypeError('decision policy 需要 store');
  const resolvedMode = mode !== undefined && AUTO_MODES.has(mode) ? mode : decisionAutoMode(env);
  const logEnabled = enabled !== undefined ? enabled === true : (rules?.enabled === true || env?.LAGENT_DECISION_LOG === '1');
  const active = resolvedMode !== '0' && logEnabled;
  const threshold = {
    minConfidence: numberOption(minConfidence ?? env?.LAGENT_DECISION_AUTO_MIN_CONFIDENCE, DEFAULT_MIN_CONFIDENCE, { min: 0, max: 1 }),
    minStreak: numberOption(minStreak ?? env?.LAGENT_DECISION_AUTO_MIN_STREAK, DEFAULT_MIN_STREAK, { integer: true }),
    dailyLimit: numberOption(dailyLimit ?? env?.LAGENT_DECISION_AUTO_DAILY_LIMIT, DEFAULT_DAILY_LIMIT, { integer: true })
  };

  function projectAutoEnabled(projectId) {
    const project = projectOf(projectId);
    if (!project) return false;
    const row = store.get(DECISION_POLICY_SETTING, settingId(ownerId, project));
    return Boolean(row && row.ownerId === ownerId && row.projectId === project && row.auto === true);
  }

  function setProjectAuto(projectId, enabledValue = true) {
    const project = projectOf(projectId);
    if (!project) throw Object.assign(new Error('projectId 不能为空'), { status: 400 });
    if (!logEnabled) throw Object.assign(new Error('决策记忆未开启（LAGENT_DECISION_LOG=1）'), { status: 503 });
    const row = {
      id: settingId(ownerId, project),
      ownerId,
      projectId: project,
      auto: enabledValue === true,
      updatedAt: now()
    };
    store.put(DECISION_POLICY_SETTING, row);
    return { projectId: project, auto: row.auto };
  }

  function successStreak(ruleId, projectId = '') {
    if (!log || typeof log.list !== 'function' || !ruleId) return 0;
    const events = log.list({ ownerId, projectId: projectId || null, limit: 500 });
    const settled = events
      .filter(event => event && event.ruleId === ruleId && event.outcome)
      .sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')));
    let streak = 0;
    for (const event of settled) {
      if (!SUCCESS_OUTCOMES.has(event.outcome)) break;
      streak += 1;
    }
    return streak;
  }

  function dailyAppliedCount() {
    if (!log || typeof log.list !== 'function') return 0;
    const today = now().slice(0, 10);
    return log.list({ ownerId, limit: 500 }).filter(event => (
      event
      && (event.autoApplied === true || event.applied === true)
      && String(event.createdAt || '').slice(0, 10) === today
    )).length;
  }

  function evaluate({
    goal = '',
    signature = null,
    projectId = '',
    type = 'executor',
    candidates = [],
    risk = '',
    ruleId = null,
    rule: providedRule = null,
    decision: providedDecision = null
  } = {}) {
    if (!active) return { mode: resolvedMode, decision: 'ask', applied: false, reason: resolvedMode === '0' ? 'disabled' : 'log_disabled' };
    const project = projectOf(projectId);
    if (!project) return { mode: resolvedMode, decision: 'ask', applied: false, reason: 'project_missing' };
    if (!AUTO_TYPES.has(type)) return { mode: resolvedMode, decision: 'ask', applied: false, reason: 'type_not_allowed', type };
    const level = riskLevelOf(risk);
    if (level === 'high') return { mode: resolvedMode, decision: 'ask', applied: false, reason: 'risk_too_high', risk: level };
    const sig = signature || taskSignature(goal, { projectId: project });
    const resolved = providedDecision || (rules?.decide ? rules.decide({
      type,
      goal,
      signature: sig,
      projectId: project,
      candidates: Array.isArray(candidates) ? candidates : []
    }) : { ask: true, confidence: 0, evidence: [] });
    if (!resolved || resolved.ask || !resolved.action || !(resolved.ruleId || ruleId)) {
      return { mode: resolvedMode, decision: 'ask', applied: false, reason: 'no_confirmed_rule', confidence: resolved?.confidence ?? 0, risk: level };
    }
    const rule = providedRule || (rules?.get ? rules.get(resolved.ruleId || ruleId) : null);
    if (!rule) return { mode: resolvedMode, decision: 'ask', applied: false, reason: 'rule_missing', risk: level };
    if (rule.status !== 'confirmed') return { mode: resolvedMode, decision: 'ask', applied: false, reason: 'rule_not_confirmed', ruleId: rule.id, risk: level };
    if (!rule.projectId || rule.projectId !== project) return { mode: resolvedMode, decision: 'ask', applied: false, reason: 'cross_project', ruleId: rule.id, risk: level };
    if ((Number(rule.confidence) || 0) < threshold.minConfidence || (Number(resolved.confidence) || 0) < threshold.minConfidence) {
      return {
        mode: resolvedMode, decision: 'ask', applied: false, reason: 'low_confidence', ruleId: rule.id,
        action: resolved.action, confidence: resolved.confidence, ruleConfidence: rule.confidence, risk: level
      };
    }
    const base = {
      mode: resolvedMode,
      type,
      ruleId: rule.id,
      action: resolved.action,
      confidence: resolved.confidence,
      ruleConfidence: rule.confidence,
      evidence: Array.isArray(resolved.evidence) ? resolved.evidence : [],
      risk: level
    };
    if (resolvedMode === 'suggest') return { ...base, decision: 'suggest', applied: false, reason: 'suggest_only' };
    const streak = successStreak(rule.id, project);
    const daily = dailyAppliedCount();
    const extra = { ...base, successStreak: streak, dailyCount: daily, minStreak: threshold.minStreak, dailyLimit: threshold.dailyLimit, minConfidence: threshold.minConfidence };
    if (!projectAutoEnabled(project)) return { ...extra, decision: 'ask', applied: false, reason: 'project_not_enabled' };
    if (daily >= threshold.dailyLimit) return { ...extra, decision: 'ask', applied: false, reason: 'daily_limit' };
    if (streak < threshold.minStreak) return { ...extra, decision: 'ask', applied: false, reason: 'success_streak' };
    return { ...extra, decision: 'apply', applied: true, reason: 'applied' };
  }

  // 在计划建议生成后调用：只有 auto 模式全部通过时改动第 1 步执行器；suggest 模式只返回建议，不改步骤。
  function applyPlanSuggestion({ goal = '', projectId = '', analysis = {}, routing = {}, steps = [], candidates = [], signature = null } = {}) {
    const list = Array.isArray(steps) ? steps : [];
    if (!active) return { steps: list, decision: null };
    const decision = evaluate({
      goal,
      signature,
      projectId,
      type: 'executor',
      candidates,
      risk: analysis?.risk || 'read-only'
    });
    const from = list[0]?.executorId || routing?.chosenExecutor || null;
    // 安全边界：窗口执行器与缺少首步的计划不允许被自动替换，只回退为建议/询问。
    if (list.length && (from === 'window' || list[0]?.executorId === 'window')) {
      return {
        steps: list,
        decision: decision.decision === 'apply' || decision.decision === 'suggest'
          ? { ...decision, decision: 'ask', applied: false, reason: 'window_not_replaceable', type: 'executor', from, stepIndex: 0, changed: false }
          : decision
      };
    }
    if (decision.decision === 'apply') {
      const action = decision.action;
      const first = list[0];
      if (!first || typeof first !== 'object' || !action || action === 'window'
        || (Array.isArray(candidates) && candidates.length && !candidates.includes(action))) {
        return { steps: list, decision: { ...decision, decision: 'ask', applied: false, reason: !first ? 'no_first_step' : 'action_not_allowed' } };
      }
      const appliedSteps = list.map((step, index) => (
        index === 0 && step && typeof step === 'object' && step.executorId !== action
          ? { ...step, executorId: action }
          : step
      ));
      return {
        steps: appliedSteps,
        decision: { ...decision, type: 'executor', action, from, stepIndex: 0, changed: Boolean(first.executorId !== action) }
      };
    }
    return {
      steps: list,
      decision: decision.decision === 'suggest'
        ? { ...decision, type: 'executor', from, stepIndex: 0, changed: false }
        : decision
    };
  }

  function status({ projectId = '' } = {}) {
    const project = projectOf(projectId);
    return {
      enabled: logEnabled,
      active,
      mode: resolvedMode,
      projectAuto: project ? projectAutoEnabled(project) : false,
      minConfidence: threshold.minConfidence,
      minStreak: threshold.minStreak,
      dailyLimit: threshold.dailyLimit,
      dailyCount: active ? dailyAppliedCount() : 0
    };
  }

  return {
    enabled: active,
    mode: resolvedMode,
    ownerId,
    minConfidence: threshold.minConfidence,
    minStreak: threshold.minStreak,
    dailyLimit: threshold.dailyLimit,
    projectAutoEnabled,
    setProjectAuto,
    successStreak,
    dailyAppliedCount,
    evaluate,
    applyPlanSuggestion,
    status
  };
}
