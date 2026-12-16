// 执行器/项目会话的可写判定：摘要、审批文案都靠它区分「CLI」与「只读 CLI」。
export function cliWritable(ticket, db) {
  if (ticket?.executorInput?.write === true) return true;
  if (!ticket?.projectChatId) return false;
  const chat = db.get('project-chat', ticket.projectChatId);
  return chat?.writable === true && chat.permission !== 'read';
}

// 计划步骤的审批文案沿用「项目对话可写 = write / 窗口 = window / 其余按执行器默认」。
export function projectModeOf(ticket, db) {
  if (!ticket?.projectChatId) return ticket?.executorInput?.write === true ? 'write' : undefined;
  const chat = db.get('project-chat', ticket.projectChatId);
  if (!chat) return undefined;
  if (chat.executorId === 'window') return 'window';
  return cliWritable(ticket, db) ? 'write' : undefined;
}
