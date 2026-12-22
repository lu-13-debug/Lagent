// 「需要你」统一收件箱：合并审批中心与工单 attention，按 ticket 去重并保留回退语义。
export type NeedOption = { id: string; label: string; action: string };
export type NeedItem = {
  key: string;
  source: 'approval' | 'ticket';
  approvalId?: string;
  ticketId?: string;
  runId?: string;
  kind: string;
  risk: 'low' | 'medium' | 'high';
  title: string;
  summary: string;
  options: NeedOption[];
  createdAt?: string;
  expiresAt?: number;
  status: 'pending' | 'resolved' | 'expired' | 'cancelled';
  decision?: string;
  decidedBy?: string;
  resolvedAt?: string;
};

type ApprovalLike = {
  id: string; threadId?: string; ticketId?: string; runId?: string; kind: string;
  title?: string; summary?: string; options?: string[]; risk?: string;
  status: string; decision?: string; decidedBy?: string;
  createdAt?: string; expiresAt?: number; resolvedAt?: string;
};

type AttentionLike = {
  ticketId: string; title?: string; question?: string; createdAt?: string;
  options?: { id?: string; label?: string; action?: string }[];
};

const KIND_LABELS: Record<string, string> = {
  ticket: '任务确认', run: '运行', tool: '工具', command: '命令',
  write: '写入', network: '网络', secret: '密钥', access: '访问'
};

const OPTION_LABELS: Record<string, string> = {
  allow_once: '允许一次', allow_session: '本会话允许', allow_always: '始终允许', deny: '拒绝',
  approve: '批准', reject: '拒绝'
};

export function needKindLabel(kind?: string): string {
  return KIND_LABELS[kind || ''] || '确认';
}

export function needRiskLabel(risk?: string): string {
  return risk === 'high' ? '高' : risk === 'low' ? '低' : '中';
}

export function normalizeRisk(risk?: string): 'low' | 'medium' | 'high' {
  return risk === 'high' || risk === 'low' ? risk : 'medium';
}

export function optionLabel(option: string): string {
  return OPTION_LABELS[option] || option;
}

export function decisionLabel(decision?: string): string {
  if (!decision) return '已处理';
  if (decision === 'deny' || decision === 'reject') return '已拒绝';
  if (decision === 'allow_session') return '本会话允许';
  if (decision === 'allow_always') return '始终允许';
  if (decision === 'allow_once' || decision === 'allow') return '已允许';
  return decision;
}

export function decisionTone(decision?: string): 'allow' | 'deny' | 'muted' {
  if (!decision) return 'muted';
  if (decision === 'deny' || decision === 'reject') return 'deny';
  if (decision.startsWith('allow') || decision === 'approve') return 'allow';
  return 'muted';
}

function approvalItem(approval: ApprovalLike): NeedItem {
  const options = Array.isArray(approval.options) ? approval.options : [];
  const status = approval.status === 'pending' || approval.status === 'resolved' || approval.status === 'expired' || approval.status === 'cancelled'
    ? approval.status : 'resolved';
  return {
    key: `approval:${approval.id}`,
    source: 'approval',
    approvalId: approval.id,
    ticketId: approval.ticketId,
    runId: approval.runId,
    kind: approval.kind || 'tool',
    risk: normalizeRisk(approval.risk),
    title: approval.title || '需要你确认',
    summary: approval.summary || '请确认后继续。',
    options: options.map(option => ({ id: option, label: optionLabel(option), action: option })),
    createdAt: approval.createdAt,
    expiresAt: approval.expiresAt,
    status,
    decision: approval.decision,
    decidedBy: approval.decidedBy,
    resolvedAt: approval.resolvedAt
  };
}

function ticketItem(attention: AttentionLike): NeedItem {
  const options = (attention.options || []).map((option, index) => {
    const action = option.action || option.id || 'approve';
    return { id: option.id || option.action || String(index), label: option.label || (action === 'approve' ? '批准' : optionLabel(action)), action };
  });
  return {
    key: `ticket:${attention.ticketId}`,
    source: 'ticket',
    ticketId: attention.ticketId,
    kind: 'ticket',
    risk: 'medium',
    title: attention.title || '任务需要确认',
    summary: attention.question || '请确认后继续。',
    options,
    createdAt: attention.createdAt,
    status: 'pending'
  };
}

export function mergeNeeds(approvals: ApprovalLike[] | null | undefined, attention: AttentionLike[] | null | undefined): {
  pending: NeedItem[];
  processed: NeedItem[];
  count: number;
  approvalEnabled: boolean;
} {
  const approvalEnabled = Array.isArray(approvals);
  const approvalItems = (approvals || []).map(approvalItem);
  const coveredTickets = new Set(approvalItems.map(item => item.ticketId).filter(Boolean));
  const fallback = (attention || [])
    .filter(item => item && item.ticketId && !coveredTickets.has(item.ticketId))
    .map(ticketItem);
  const pending = [...approvalItems.filter(item => item.status === 'pending'), ...fallback]
    .sort((left, right) => new Date(right.createdAt || 0).getTime() - new Date(left.createdAt || 0).getTime());
  const processed = approvalItems
    .filter(item => item.status !== 'pending')
    .sort((left, right) => new Date(right.resolvedAt || right.createdAt || 0).getTime() - new Date(left.resolvedAt || left.createdAt || 0).getTime())
    .slice(0, 10);
  return { pending, processed, count: pending.length, approvalEnabled };
}

export function primaryNeedOption(options: NeedOption[]): NeedOption | null {
  return options.find(option => option.action.startsWith('allow')) || options.find(option => option.action === 'approve') || options[0] || null;
}

export function secondaryNeedOption(options: NeedOption[]): NeedOption | null {
  return options.find(option => option.action === 'deny' || option.action === 'reject') || null;
}

export function otherNeedOptions(options: NeedOption[]): NeedOption[] {
  const primary = primaryNeedOption(options);
  const secondary = secondaryNeedOption(options);
  return options.filter(option => option !== primary && option !== secondary);
}

export function needsInsight(pending: NeedItem[], processed: NeedItem[]): string {
  if (!pending.length && !processed.length) return '没有需要你决定的事项';
  return `${pending.length} 项待处理 · ${processed.length} 项已处理`;
}

export function isApprovalsUnavailable(cause: unknown): boolean {
  if (!cause || typeof cause !== 'object') return false;
  const error = cause as { status?: number; code?: string; message?: string };
  return error.status === 404 || error.code === 'APPROVALS_DISABLED' || /审批中心未启用/.test(error.message || '');
}
