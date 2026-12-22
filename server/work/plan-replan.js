import { workError } from './domain.js';
import { buildReplanContext } from './plan-replan-context.js';

// 计划的失败续跑与重规划共用同一批存储/审计依赖，放在一起避免 engine.js 继续变长。
export function createPlanLifecycle({ db, env, now, audit, startPlan, suggestPlan, readPlan, emitPlanEvent }) {
  const replanEnabled = env.LAGENT_PLAN_REPLAN === '1';
  function revivePlan(planId, stepIndex) {
    const plan = db.get('plan', planId);
    if (!plan || !['failed', 'partial'].includes(plan.status)) return;
    db.transaction(transaction => {
      const stored = transaction.get('plan', planId);
      if (!stored || !['failed', 'partial'].includes(stored.status)) return;
      for (const step of stored.steps) {
        const ticket = transaction.get('ticket', step.ticketId);
        if (ticket?.status === 'blocked') {
          const waiting = { ...ticket, status: 'waiting', attention: undefined, summary: '等待依赖步骤完成', updatedAt: now() };
          transaction.put('ticket', waiting);
          transaction.event('ticket', waiting);
        }
      }
      transaction.put('plan', { ...stored, status: 'active', currentStep: Number.isSafeInteger(stepIndex) ? stepIndex : stored.currentStep, updatedAt: now() });
      audit(planId, 'plan/retry', 'plan', 'active');
    });
  }
  async function replanPlan(planId, input = {}) {
    if (!replanEnabled) throw workError('计划重规划未启用（LAGENT_PLAN_REPLAN=1）', 404);
    const plan = db.get('plan', planId);
    if (!plan) throw workError('计划不存在', 404);
    if (!['failed', 'partial', 'cancelled'].includes(plan.status)) throw workError('只有失败、部分完成或已取消的计划可以重新规划', 409);
    if (plan.replannedTo) throw Object.assign(workError('这条计划已经重新规划过，不能再次重规划', 409), { code: 'PLAN_ALREADY_REPLANNED' });
    const replanCount = Number.isSafeInteger(plan.replanCount) && plan.replanCount > 0 ? plan.replanCount : 0;
    if (replanCount >= 2) throw Object.assign(workError('这条计划已经重新规划过 2 次，不能再重规划', 409), { code: 'PLAN_REPLAN_LIMIT' });
    const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
    if (reason.length > 500) throw workError('重规划原因最长 500 字', 400);
    const statuses = plan.steps.map(step => db.get('ticket', step.ticketId)?.status || 'missing');
    let fromStep;
    if (input?.fromStep === undefined) {
      fromStep = statuses.findIndex(status => status !== 'completed');
      if (fromStep < 0) throw workError('计划没有剩余步骤，无需重新规划', 409);
    } else {
      fromStep = input.fromStep;
      if (!Number.isInteger(fromStep) || fromStep < 0 || fromStep >= plan.steps.length) throw workError('fromStep 必须指向计划内未完成的步骤', 400);
      if (statuses[fromStep] === 'completed') throw workError('fromStep 必须指向未完成的步骤', 400);
    }
    const remaining = plan.steps.filter(step => step.index >= fromStep && statuses[step.index] !== 'completed');
    if (!remaining.length) throw workError('计划没有剩余步骤，无需重新规划', 409);
    const { baseGoal, completedContext, failure, constraints, replanGoal } = buildReplanContext({
      plan, statuses, db, fromStep, reason,
    });
    const scope = plan.projectChatId ? { projectChatId: plan.projectChatId } : (plan.projectId ? { projectId: plan.projectId } : {});
    const suggestion = await suggestPlan({
      goal: baseGoal,
      ...scope,
      context: { completed: completedContext, failure, remaining: constraints, ...(reason ? { reason } : {}) },
    });
    let created = null;
    try {
      created = startPlan({ goal: replanGoal, steps: suggestion.steps, ...scope, autoRun: false });
      const stamp = now();
      db.transaction(transaction => {
        const stored = transaction.get('plan', planId);
        if (!stored) throw workError('计划不存在', 404);
        if (stored.replannedTo) throw Object.assign(workError('这条计划已经重新规划过，不能再次重规划', 409), { code: 'PLAN_ALREADY_REPLANNED' });
        if (!['failed', 'partial', 'cancelled'].includes(stored.status)) throw workError('计划状态已变化，请刷新后重试', 409);
        for (const step of stored.steps) {
          const ticket = transaction.get('ticket', step.ticketId);
          if (!ticket || ['completed', 'failed', 'cancelled'].includes(ticket.status)) continue;
          const cancelled = { ...ticket, status: 'cancelled', attention: undefined, summary: '计划已重新规划', updatedAt: stamp };
          transaction.put('ticket', cancelled);
          transaction.event('ticket', cancelled);
        }
        transaction.put('plan', { ...stored, status: 'cancelled', summary: `已重规划为 ${created.id}`, replannedTo: created.id, updatedAt: stamp });
        const next = transaction.get('plan', created.id);
        if (next) transaction.put('plan', {
          ...next,
          originalGoal: baseGoal,
          replanOf: planId,
          replanFromStep: fromStep,
          replanCount: replanCount + 1,
          ...(reason ? { replanReason: reason } : {}),
          updatedAt: stamp,
        });
      });
    } catch (error) {
      // 并发请求可能各自 startPlan 成功，但事务复核只能放行一个；把落败方的
      // 新计划与新工单删掉，避免留下没人引用的孤儿计划。
      if (created) {
        let cleaned = false;
        try {
          db.transaction(transaction => {
            const orphan = transaction.get('plan', created.id);
            if (!orphan) return;
            for (const step of orphan.steps) transaction.delete('ticket', step.ticketId);
            transaction.delete('plan', orphan.id);
            cleaned = true;
          });
        } catch { /* 清理失败不应覆盖原始冲突错误。 */ }
        // 落败方计划被删掉也要留痕，便于排查并发重规划时的孤儿工单。
        if (cleaned) audit(planId, 'plan/replan-orphan', 'plan', 'deleted', created.id);
      }
      throw error;
    }
    audit(planId, 'plan/replan', 'plan', 'cancelled', created.id);
    audit(created.id, 'plan/replan', 'plan', 'created', planId);
    emitPlanEvent?.('replanned', planId, { at: db.get('plan', planId)?.updatedAt || now(), actor: 'user', summary: reason ? `已重规划：${reason}` : `已重规划为 ${created.id}`, data: { replannedTo: created.id, fromStep, replanCount: replanCount + 1 } });
    return { plan: readPlan(created.id), previousPlanId: planId };
  }
  return { replanPlan, replanEnabled, revivePlan };
}
