import { workError } from './domain.js';

// 计划的失败续跑与重规划共用同一批存储/审计依赖，放在一起避免 engine.js 继续变长。
export function createPlanLifecycle({ db, env, now, audit, startPlan, suggestPlan, readPlan }) {
  const replanEnabled = env.LAGENT_PLAN_REPLAN === '1';
  function revivePlan(planId, stepIndex) {
    const plan = db.get('plan', planId);
    if (!plan || plan.status !== 'failed') return;
    db.transaction(transaction => {
      const stored = transaction.get('plan', planId);
      if (!stored || stored.status !== 'failed') return;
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
    if (plan.status !== 'failed' && plan.status !== 'cancelled') throw workError('只有失败或已取消的计划可以重新规划', 409);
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
    const titleOf = step => step.title || `第 ${step.index + 1} 步`;
    const summaryOf = step => String(db.get('ticket', step.ticketId)?.summary || '').slice(0, 300);
    // 后继计划只带剩余步骤；再次重规划时必须沿 replanOf 链补回更早计划已完成的工作，
    // 否则会重复已交付的步骤。按标题去重，最多保留 12 条摘要。
    const completed = [];
    const seenCompleted = new Set();
    const addCompleted = (step, status, summary) => {
      if (status !== 'completed') return;
      const title = titleOf(step);
      const key = title.trim();
      if (!key || seenCompleted.has(key)) return;
      seenCompleted.add(key);
      completed.push({ index: step.index, title, summary: summary || '已完成' });
    };
    plan.steps.forEach(step => addCompleted(step, statuses[step.index], summaryOf(step)));
    let ancestorId = plan.replanOf;
    for (let depth = 0; ancestorId && depth < 10; depth += 1) {
      const ancestor = db.get('plan', ancestorId);
      if (!ancestor) break;
      for (const step of ancestor.steps) {
        const ticket = db.get('ticket', step.ticketId);
        addCompleted(step, ticket?.status || 'missing', String(ticket?.summary || '').slice(0, 300));
      }
      ancestorId = ancestor.replanOf;
    }
    const completedContext = completed.slice(0, 12);
    const failure = plan.steps
      .filter(step => ['failed', 'blocked', 'cancelled'].includes(statuses[step.index]))
      .map(step => ({ index: step.index, title: titleOf(step), status: statuses[step.index], reason: summaryOf(step) || '未记录原因' }));
    const constraints = remaining.map(step => ({
      index: step.index,
      title: titleOf(step),
      ...(Array.isArray(step.scope) && step.scope.length ? { scope: [...step.scope] } : {}),
      ...(Array.isArray(step.dependsOn) && step.dependsOn.length ? { dependsOn: [...step.dependsOn] } : {}),
    }));
    // 后继计划的目标里保留审计信息；原始目标单独存，避免二次重规划时上下文越套越深。
    const baseGoal = typeof plan.originalGoal === 'string' && plan.originalGoal ? plan.originalGoal : plan.goal;
    const completedLine = completedContext.length
      ? completedContext.map(item => `第 ${item.index + 1} 步「${item.title}」：${item.summary}`).join('；')
      : '无';
    const failureLine = failure.length
      ? failure.map(item => `第 ${item.index + 1} 步「${item.title}」（${item.status}）：${item.reason}`).join('；')
      : '无';
    const remainingLine = remaining
      .map(item => `第 ${item.index + 1} 步「${item.title}」${item.scope?.length ? `（${item.scope.join('、')}）` : ''}`)
      .join('；');
    const replanGoal = [
      baseGoal,
      '【重新规划上下文】',
      `已完成步骤：${completedLine}`,
      `失败步骤与原因：${failureLine}`,
      `剩余约束：${remainingLine}`,
      ...(reason ? [`用户说明：${reason}`] : []),
    ].join('\n').slice(0, 4000);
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
        if (!['failed', 'cancelled'].includes(stored.status)) throw workError('计划状态已变化，请刷新后重试', 409);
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
        try {
          db.transaction(transaction => {
            const orphan = transaction.get('plan', created.id);
            if (!orphan) return;
            for (const step of orphan.steps) transaction.delete('ticket', step.ticketId);
            transaction.delete('plan', orphan.id);
          });
        } catch { /* 清理失败不应覆盖原始冲突错误。 */ }
      }
      throw error;
    }
    audit(planId, 'plan/replan', 'plan', 'cancelled', created.id);
    audit(created.id, 'plan/replan', 'plan', 'created', planId);
    return { plan: readPlan(created.id), previousPlanId: planId };
  }
  return { replanPlan, replanEnabled, revivePlan };
}
