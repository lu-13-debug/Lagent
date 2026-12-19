// 工单的对外投影：把执行输入、审批快照等控制字段剥掉，只留界面需要的内容。
// 纯函数，不读存储；调用方负责传入原始记录。
export const publicTicket = ({
  clientRequestId, command, lastAction, useAI, datasetId, approvalSnapshot,
  executorInput, artifacts, prompt, parentTicketId, chainRootId, handoffDepth,
  handoffSummary, handoffChildId, planId, planStep, planTotal, origin, ...ticket
}) => ({
  ...ticket,
  parentTicketId: parentTicketId ?? null,
  chainRootId: chainRootId ?? null,
  handoffDepth: Number.isSafeInteger(handoffDepth) && handoffDepth > 0 ? handoffDepth : 0,
  handoffSummary: typeof handoffSummary === 'string' ? handoffSummary.slice(0, 400) : null,
  handoffChildId: handoffChildId ?? null,
  planId: typeof planId === 'string' ? planId : null,
  planStep: Number.isSafeInteger(planStep) ? planStep : null,
  planTotal: Number.isSafeInteger(planTotal) ? planTotal : null,
  preview: ticket.preview && typeof ticket.preview === 'object' ? ticket.preview : null,
  verify: ticket.verify && typeof ticket.verify === 'object' ? ticket.verify : null,
  acceptance: ticket.acceptance && typeof ticket.acceptance === 'object' ? ticket.acceptance : null,
  contract: ticket.contract && typeof ticket.contract === 'object' ? ticket.contract : null,
  handoff: ticket.handoff && typeof ticket.handoff === 'object' ? ticket.handoff : null,
  diagnosis: ['failed', 'blocked'].includes(ticket.status) && ticket.diagnosis && typeof ticket.diagnosis === 'object' ? {
    code: String(ticket.diagnosis.code || 'EXECUTOR_FAILED'),
    label: String(ticket.diagnosis.label || '执行失败').slice(0, 40),
    message: String(ticket.diagnosis.message || '').slice(0, 400),
    hint: String(ticket.diagnosis.hint || '').slice(0, 300),
    retryable: ticket.diagnosis.retryable === true
  } : null
});
