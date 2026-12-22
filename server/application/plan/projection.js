// 计划的对外投影：步骤状态优先来自追加事件读模型，没有事件的旧计划回退到工单状态。
export const publicPlan = (plan, ticketOf = () => null, readState = null) => {
  const read = readState && readState.hasEvents ? readState : null;
  const status = read && typeof read.status === 'string' && read.status ? read.status : plan.status;
  const currentStep = read && Number.isSafeInteger(read.currentStep) ? read.currentStep : plan.currentStep;
  const updatedAt = read && typeof read.updatedAt === 'string' && read.updatedAt ? read.updatedAt : plan.updatedAt;
  const replannedTo = read && typeof read.replannedTo === 'string' && read.replannedTo ? read.replannedTo : plan.replannedTo;
  return {
  id: plan.id,
  goal: plan.goal,
  status,
  autoRun: plan.autoRun === true,
  ...(typeof plan.summary === 'string' && plan.summary ? { summary: plan.summary } : {}),
  // 旧计划被重规划后指向后继计划；界面据此提供「查看后继计划」。
  ...(typeof replannedTo === 'string' && replannedTo ? { replannedTo } : {}),
  ...(typeof plan.replanOf === 'string' && plan.replanOf ? {
    replanOf: plan.replanOf,
    replanFromStep: Number.isSafeInteger(plan.replanFromStep) ? plan.replanFromStep : null,
    replanCount: Number.isSafeInteger(plan.replanCount) ? plan.replanCount : 1
  } : {}),
  currentStep,
  totalSteps: plan.steps.length,
  projectChatId: typeof plan.projectChatId === 'string' ? plan.projectChatId : null,
  projectId: typeof plan.projectId === 'string' ? plan.projectId : null,
  steps: plan.steps.map(step => {
    const ticket = ticketOf(step.ticketId);
    const readStatus = read && read.stepStatus && typeof read.stepStatus[step.ticketId] === 'string' ? read.stepStatus[step.ticketId] : '';
    return {
      index: step.index,
      ticketId: step.ticketId,
      executorId: step.executorId,
      title: step.title,
      status: readStatus || ticket?.status || 'missing',
      dependsOn: Array.isArray(step.dependsOn) ? [...step.dependsOn] : [],
      ...(typeof step.role === 'string' && step.role ? { role: step.role } : {}),
      ...(Array.isArray(step.scope) && step.scope.length ? { scope: [...step.scope] } : {}),
      ...(step.compensate ? { compensate: { ...step.compensate } } : {}),
      ...(ticket?.preview ? { preview: ticket.preview } : {}),
      ...(ticket?.verify ? { verify: ticket.verify } : {}),
      ...(ticket?.acceptance ? { acceptance: ticket.acceptance } : {}),
      ...(ticket?.contract ? { contract: ticket.contract } : {}),
      projectChatId: ticket?.projectChatId || step.projectChatId || null
    };
  }),
  createdAt: plan.createdAt,
  updatedAt
  };
};
