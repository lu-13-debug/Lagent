// 计划级检查点：多步计划与受管回合在开始前拍一张基线，收尾时把本次真正改动的文件补进去。
// 「本轮改动」页据此列出文件并支持按 HEAD 回滚。远程项目与非 Git 目录返回 null，
// 页面会退回执行器报告的改动文件（远程文件只能在那台电脑上回滚）。

export function capturePlanCheckpoint(checkpoints, { projectPath, projectId = '', threadId = '' } = {}) {
  if (!checkpoints || typeof projectPath !== 'string' || !projectPath) return null;
  try {
    return checkpoints.capture({ projectPath, projectId, threadId, reason: 'plan', force: true });
  } catch { return null; }
}

export function attachPlanChanges(checkpoints, getPlan, ticket, files) {
  if (!checkpoints || !ticket?.planId || !Array.isArray(files) || !files.length) return null;
  try {
    const plan = getPlan(ticket.planId);
    return plan?.checkpointId ? checkpoints.attach(plan.checkpointId, files) : null;
  } catch { return null; }
}
