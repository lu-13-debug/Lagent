// 外部 Agent 会话列表/详情的纯函数：筛选、工具折叠、只看对话、洞察文案。
export type SessionMessageLike = {
  role: string;
  kind: string;
  text: string;
  ts?: string;
  toolName?: string;
};

export type SessionLike = {
  id: string;
  agentId: string;
  agentName: string;
  projectName?: string;
  status: string;
  archived?: boolean;
};

export type MessageBlock =
  | { type: 'message'; message: SessionMessageLike; index: number }
  | { type: 'tools'; items: SessionMessageLike[]; start: number };

export function isConversationMessage(message: SessionMessageLike): boolean {
  return message.kind === 'text' && (message.role === 'user' || message.role === 'assistant');
}

export function filterMessages(messages: SessionMessageLike[], options: { conversationOnly?: boolean } = {}): SessionMessageLike[] {
  if (!options.conversationOnly) return messages;
  return messages.filter(isConversationMessage);
}

export function groupMessages(messages: SessionMessageLike[]): MessageBlock[] {
  const blocks: MessageBlock[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (isConversationMessage(message)) {
      blocks.push({ type: 'message', message, index });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (last && last.type === 'tools') last.items.push(message);
    else blocks.push({ type: 'tools', items: [message], start: index });
  }
  return blocks;
}

export function toolGroupLabel(items: SessionMessageLike[]): string {
  const names = [...new Set(items.map(item => item.toolName).filter(Boolean))];
  const kind = items.some(item => item.kind === 'tool') ? '工具调用' : items.some(item => item.kind === 'thinking') ? '思考过程' : '工具结果';
  if (!names.length) return kind;
  return `${kind} · ${names.slice(0, 2).join(' / ')}${names.length > 2 ? ` 等 ${names.length} 个` : ''}`;
}

export function messageCounts(messages: SessionMessageLike[]): { total: number; tools: number; user: number; assistant: number } {
  let tools = 0; let user = 0; let assistant = 0;
  for (const message of messages) {
    if (isConversationMessage(message)) {
      if (message.role === 'user') user += 1; else assistant += 1;
    } else tools += 1;
  }
  return { total: messages.length, tools, user, assistant };
}

export function sessionInsight(input: { messages: SessionMessageLike[]; total: number; truncated?: boolean; conversationOnly?: boolean }): string {
  const counts = messageCounts(filterMessages(input.messages, { conversationOnly: input.conversationOnly }));
  const parts = [`共 ${counts.total} 条`];
  if (input.conversationOnly) parts.push('仅看对话');
  else parts.push(`工具 ${counts.tools} 次`);
  if (input.truncated) parts.push(`已截断显示最近 ${input.messages.length} 条（总计 ${input.total} 条）`);
  return parts.join(' · ');
}

export function agentOptions(sessions: SessionLike[]): { id: string; label: string }[] {
  const seen = new Map<string, string>();
  for (const session of sessions) if (session.agentId && !seen.has(session.agentId)) seen.set(session.agentId, session.agentName || session.agentId);
  return [...seen.entries()].map(([id, label]) => ({ id, label })).sort((left, right) => left.label.localeCompare(right.label, 'zh-CN'));
}

export function projectOptions(sessions: SessionLike[]): string[] {
  return [...new Set(sessions.map(session => session.projectName || '').filter(Boolean))].sort((left, right) => left.localeCompare(right, 'zh-CN'));
}

export function filterSessionsLocal(sessions: SessionLike[], filter: { projectName?: string; onlyArchived?: boolean } = {}): SessionLike[] {
  return sessions.filter(session => {
    if (filter.onlyArchived && !session.archived) return false;
    if (!filter.onlyArchived && filter.projectName === undefined && session.archived) return true;
    if (filter.projectName && session.projectName !== filter.projectName) return false;
    return true;
  });
}
