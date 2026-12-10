// 重规划上下文：把失败计划压成后继计划的目标与规划器输入。
// 从 plan-replan.js 拆出，保持原有顺序与上限，行为不变。
const text = (value, max) => String(value || '').slice(0, max);

export function buildReplanContext({ plan, statuses, db, reason = '', fromStep }) {
  const titleOf = step => step.title || `第 ${step.index + 1} 步`;
  const summaryOf = step => text(db.get('ticket', step.ticketId)?.summary, 300);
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
      addCompleted(step, ticket?.status || 'missing', text(ticket?.summary, 300));
    }
    ancestorId = ancestor.replanOf;
  }
  const completedContext = completed.slice(0, 12);
  const failure = plan.steps
    .filter(step => ['failed', 'blocked', 'cancelled'].includes(statuses[step.index]))
    .map(step => ({ index: step.index, title: titleOf(step), status: statuses[step.index], reason: summaryOf(step) || '未记录原因' }));
  const constraints = plan.steps
    .filter(step => step.index >= fromStep && statuses[step.index] !== 'completed')
    .map(step => ({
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
  const remainingLine = constraints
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
  return { baseGoal, completedContext, failure, constraints, replanGoal };
}
