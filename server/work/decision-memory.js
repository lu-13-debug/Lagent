import { workError } from './domain.js';
import { createDecisionLog, diffPlanSteps } from './decision-log.js';
import { createDecisionRules } from './decision-rules.js';
import { taskSignature } from './task-signature.js';
import { createToolUsage } from './tool-usage.js';

const DEFAULT_RETENTION_DAYS = 90;

function retentionOf(env, override) {
  if (Number.isSafeInteger(override) && override >= 0) return override;
  const raw = env?.LAGENT_DECISION_RETENTION_DAYS;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_RETENTION_DAYS;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : DEFAULT_RETENTION_DAYS;
}

// 决策记忆 P0：默认关闭（LAGENT_DECISION_LOG=1 才写计划建议/用户计划事件），
// 开启后也只记录建议与最终计划的结构化摘要，不执行任何自动放行。
export function createDecisionMemory({ store, env = process.env, ownerId = 'local', now, retentionDays } = {}) {
  if (!store) throw new TypeError('decision memory 需要 store');
  const enabled = env?.LAGENT_DECISION_LOG === '1';
  const days = retentionOf(env, retentionDays);
  const log = createDecisionLog({ store, ownerId, now, retentionDays: days, enabled: true });
  const rules = createDecisionRules({ store, env, ownerId, now, enabled });
  const toolUsage = createToolUsage({ store, env, ownerId, now, retentionDays: days });
  const projectOf = value => (typeof value === 'string' && value ? value : '');
  const stampNow = () => (typeof now === 'function' ? now() : new Date().toISOString());

  function recordSuggestion({ goal, projectId = '', analysis, routing, steps, autoDecision = null } = {}) {
    if (!enabled) return null;
    const appliedAuto = autoDecision && autoDecision.applied === true && autoDecision.decision === 'apply' ? autoDecision : null;
    return log.record({
      kind: 'plan',
      projectId: projectOf(projectId) || null,
      task: goal,
      domain: analysis?.domain,
      deliverable: analysis?.deliverable,
      risk: analysis?.risk,
      candidates: Array.isArray(routing?.candidates) ? routing.candidates.map(item => item?.executorId).filter(Boolean) : [],
      chosenExecutor: routing?.chosenExecutor || null,
      suggestedExecutor: routing?.chosenExecutor || steps?.[0]?.executorId || null,
      reasonCodes: Array.isArray(routing?.reasonCodes) ? routing.reasonCodes : [],
      confidence: routing?.confidence,
      source: appliedAuto ? 'auto' : 'suggestion',
      basis: appliedAuto ? 'rule' : 'model',
      signature: taskSignature(goal, { projectId: projectOf(projectId) }),
      suggested: Array.isArray(steps) ? steps : [],
      ...(appliedAuto ? {
        ruleId: appliedAuto.ruleId || null,
        autoApplied: true,
        applied: true,
        appliedAt: stampNow(),
        autoType: appliedAuto.type || 'executor',
        autoMode: appliedAuto.mode || 'auto',
        autoAction: appliedAuto.action || null,
        autoOriginal: appliedAuto.from || null,
        autoStepIndex: Number.isInteger(appliedAuto.stepIndex) ? appliedAuto.stepIndex : 0
      } : {})
    });
  }

  function suggestionForStart(suggestionId, projectId = '') {
    const id = typeof suggestionId === 'string' ? suggestionId.trim() : '';
    if (!enabled || !id) return null;
    const event = log.get(id);
    if (!event) return null;
    if (event.kind !== 'plan') throw workError('建议记录无效', 400);
    if (event.ownerId !== ownerId || projectOf(event.projectId) !== projectOf(projectId)) {
      throw workError('建议不属于当前项目或账号', 403);
    }
    return event;
  }

  function afterPlanCreate({ suggestion = null, input = {}, planId, goal, projectId = '' } = {}) {
    if (!enabled || !planId) return null;
    const rawSteps = Array.isArray(input?.steps) ? input.steps : [];
    if (suggestion) {
      const diff = diffPlanSteps(suggestion.suggested || [], rawSteps);
      log.update(suggestion.id, {
        final: rawSteps,
        userAction: diff.action,
        diff,
        outcome: 'created',
        planId,
        taskId: planId
      });
      return suggestion.id;
    }
    const event = log.record({
      kind: 'plan',
      projectId: projectOf(projectId) || null,
      task: goal,
      candidates: rawSteps.map(step => step?.executorId).filter(item => typeof item === 'string'),
      chosenExecutor: rawSteps[0]?.executorId || null,
      suggestedExecutor: null,
      source: 'user',
      signature: taskSignature(goal, { projectId: projectOf(projectId) }),
      suggested: [],
      final: rawSteps,
      userAction: 'created',
      outcome: 'created',
      planId,
      taskId: planId
    });
    return event.id;
  }

  function settlePlan(plan) {
    if (!plan?.id) return null;
    if (!['completed', 'partial', 'failed', 'cancelled'].includes(plan.status)) return null;
    const event = log.findByPlanId(plan.id);
    if (!event || event.outcome === plan.status) return event || null;
    const updated = log.update(event.id, { outcome: plan.status });
    if (enabled) {
      try {
        setImmediate(() => {
          try { rules.induce(log.list({ ownerId, limit: 500 })); } catch { /* 归纳失败不影响计划收尾。 */ }
        });
      } catch { /* 调度失败也不影响计划收尾。 */ }
    }
    return updated;
  }

  function basisForPlan(plan) {
    if (!plan?.id) return null;
    const event = log.findByPlanId(plan.id);
    if (!event || event.source === 'user' || !Array.isArray(event.suggested) || !event.suggested.length) return null;
    const steps = event.suggested;
    return {
      suggestionId: event.id,
      suggestedExecutor: event.suggestedExecutor || event.chosenExecutor || steps[0]?.executorId || null,
      suggestedStepCount: steps.length,
      basis: event.basis || 'model',
      confidence: Number.isFinite(event.confidence) ? event.confidence : null,
      source: event.source || 'suggestion'
    };
  }

  function list({ projectId = null, kind = null, type = null, limit = 50 } = {}) {
    const requestedKind = typeof kind === 'string' && kind.trim() ? kind.trim() : (typeof type === 'string' && type.trim() ? type.trim() : null);
    return log.list({ ownerId, projectId: projectId || null, kind: requestedKind, limit });
  }

  function autoDecisionForTicket(ticket) {
    if (!enabled || !ticket) return null;
    let event = ticket.autoDecisionId ? log.get(ticket.autoDecisionId) : null;
    if ((!event || !event.ruleId) && ticket.planId) {
      const planEvent = log.findByPlanId(ticket.planId);
      if (planEvent && planEvent.ruleId) event = planEvent;
    }
    if (!event || event.ownerId !== ownerId || !event.ruleId || !event.autoAction) return null;
    return {
      id: event.id,
      ruleId: event.ruleId,
      type: event.autoType || 'executor',
      mode: event.autoMode || 'auto',
      action: event.autoAction,
      original: event.autoOriginal || null,
      stepIndex: Number.isInteger(event.autoStepIndex) ? event.autoStepIndex : 0,
      applied: event.applied === true || event.autoApplied === true,
      appliedAt: event.appliedAt || null,
      cancelled: event.cancelled === true,
      cancelledAt: event.cancelledAt || null,
      cancelReason: event.cancelReason || '',
      outcome: event.outcome || null,
      status: event.cancelled === true ? 'cancelled' : (event.applied === true || event.autoApplied === true) ? 'applied' : 'suggested'
    };
  }

  function cleanup() {
    return log.cleanup() + toolUsage.cleanup();
  }

  function preferencesFor(input = {}) {
    if (!enabled) return [];
    const projectId = projectOf(input.projectId);
    return rules.preferencesFor({
      goal: typeof input.goal === 'string' ? input.goal : '',
      signature: input.signature || taskSignature(input.goal || '', { projectId }),
      projectId,
      type: typeof input.type === 'string' && input.type ? input.type : 'executor'
    });
  }

  return { enabled, log, rules, toolUsage, ownerId, retentionDays: days, recordSuggestion, suggestionForStart, afterPlanCreate, settlePlan, basisForPlan, autoDecisionForTicket, list, cleanup, preferencesFor };
}
