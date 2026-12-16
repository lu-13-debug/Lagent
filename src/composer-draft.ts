// 对话输入草稿按「目标线程」分桶：切换会话、项目对话或工单时互不覆盖。
export type ComposerDraftScope = {
  activeGroupId?: string | null;
  activeConversationId?: string | null;
  activeTicketId?: string | null;
  projectChatId?: string | null;
};

export function composerDraftKey(scope: ComposerDraftScope): string {
  if (scope.activeGroupId) return `group:${scope.activeGroupId}`;
  if (scope.activeConversationId) return `conv:${scope.activeConversationId}`;
  if (scope.activeTicketId) return `ticket:${scope.activeTicketId}`;
  if (scope.projectChatId) return `chat:${scope.projectChatId}`;
  return 'new';
}

// 手机端新会话按工作区区分草稿，避免在 A 工作区写的字带到 B 工作区。
export function mobileDraftKey(conversationId?: string | null, projectId?: string | null): string {
  return conversationId ? `conv:${conversationId}` : `new:${projectId || ''}`;
}

// 空字符串直接移除分桶，避免 localStorage 无限积累空草稿。
export function setDraftEntry(previous: Record<string, string>, key: string, value: string): Record<string, string> {
  if ((previous[key] || '') === value) return previous;
  const next = { ...previous };
  if (value) next[key] = value;
  else delete next[key];
  return next;
}
