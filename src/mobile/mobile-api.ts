import type {
  MobileApproval, MobileBootstrap, MobileCapabilities, MobileChatSettings, MobileConversation, MobileConversationSummary, MobileDetail,
  MobileEfforts, MobileModelProfile, MobilePlanDetail, MobilePlanSummary, MobileProject, MobileProjectDetail, MobileRoutine, MobileRoutineInput, MobileRoutineRun, MobileTicket, MobileTurn
} from './types';

export class MobileApiError extends Error {
  status: number;
  code: string;
  constructor(message: string, status: number, code = '') { super(message); this.status = status; this.code = code; }
}

export async function mobileRequest<T>(path: string, token: string, options: RequestInit = {}, timeoutMs = 30000): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const response = await fetch(`/api/mobile${path}`, {
    ...options,
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(options.headers || {}) },
    credentials: 'same-origin', cache: 'no-store'
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new MobileApiError(body?.error || `请求失败（${response.status}）`, response.status, typeof body?.code === 'string' ? body.code : '');
  return body as T;
}

export const mobileApi = {
  bootstrap: (token: string) => mobileRequest<MobileBootstrap>('/bootstrap', token),
  models: (token: string) => mobileRequest<{ profiles: MobileModelProfile[]; defaultProfileId: string | null }>('/models', token),
  conversations: (token: string, limit = 60) => mobileRequest<{ conversations: MobileConversationSummary[] }>(`/conversations?limit=${limit}`, token),
  conversation: (token: string, id: string, options: { limit?: number; before?: number | null } = {}) => {
    const query = new URLSearchParams({ limit: String(options.limit ?? 30) });
    if (options.before !== null && options.before !== undefined) query.set('before', String(options.before));
    return mobileRequest<{ conversation: MobileConversation; tickets: MobileTicket[] }>(`/conversations/${encodeURIComponent(id)}?${query}`, token);
  },
  createConversation: (token: string, input: { title?: string; goal?: string; projectId?: string; agentIds?: string[] }) =>
    mobileRequest<{ conversation: MobileConversationSummary }>('/conversations', token, { method: 'POST', body: JSON.stringify(input) }),
  renameConversation: (token: string, id: string, title: string) =>
    mobileRequest<{ conversation: MobileConversationSummary }>(`/conversations/${encodeURIComponent(id)}`, token, { method: 'PATCH', body: JSON.stringify({ title }) }),
  deleteConversation: (token: string, id: string) =>
    mobileRequest<{ ok: boolean }>(`/conversations/${encodeURIComponent(id)}`, token, { method: 'DELETE' }),
  sendMessage: (token: string, id: string, input: {
    text: string; mode: 'auto' | 'multi'; agentIds?: string[];
    settings?: MobileChatSettings | null; efforts?: MobileEfforts; clientRequestId?: string; attachments?: string[];
  }) => mobileRequest<{ conversation: MobileConversationSummary; turn: MobileTurn; tickets: MobileTicket[] }>(
    `/conversations/${encodeURIComponent(id)}/messages`, token, { method: 'POST', body: JSON.stringify(input) }, 60000
  ),
  capabilities: (token: string) => mobileRequest<MobileCapabilities>('/capabilities', token),
  projects: (token: string) => mobileRequest<{ projects: MobileProject[] }>('/projects', token),
  plans: (token: string, projectId?: string) =>
    mobileRequest<{ plans: MobilePlanSummary[] }>(`/plans${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`, token),
  plan: (token: string, id: string) => mobileRequest<{ plan: MobilePlanDetail }>(`/plans/${encodeURIComponent(id)}`, token),
  project: (token: string, id: string) => mobileRequest<MobileProjectDetail>(`/projects/${encodeURIComponent(id)}`, token),
  setToolState: (token: string, id: string, enabled: boolean) =>
    mobileRequest<{ tool: MobileCapabilities['tools'][number] }>(`/tools/${encodeURIComponent(id)}/state`, token, { method: 'POST', body: JSON.stringify({ enabled }) }),
  installBundle: (token: string, id: string) =>
    mobileRequest<{ profile: { id: string; name: string } }>(`/market/${encodeURIComponent(id)}/install`, token, { method: 'POST', body: '{}' }, 60000),
  ticket: (token: string, id: string) => mobileRequest<MobileDetail>(`/tickets/${encodeURIComponent(id)}`, token),
  reportText: (token: string, id: string) => mobileRequest<{ text: string; truncated: boolean }>(`/reports/${encodeURIComponent(id)}/text`, token),
  permission: (token: string, ticketId: string, requestId: string, decision: 'allow' | 'deny') =>
    mobileRequest<{ ticket: MobileTicket }>(`/tickets/${encodeURIComponent(ticketId)}/permissions/${encodeURIComponent(requestId)}`, token, { method: 'POST', body: JSON.stringify({ decision }) }),
  command: (token: string, body: Record<string, unknown>) => mobileRequest<{ ticket: MobileTicket }>('/command', token, { method: 'POST', body: JSON.stringify(body) }),
  action: (token: string, ticketId: string, body: Record<string, unknown>) =>
    mobileRequest<{ ticket: MobileTicket }>(`/tickets/${encodeURIComponent(ticketId)}/actions`, token, { method: 'POST', body: JSON.stringify(body) }),
  // P1-3：Web Push 订阅。公钥由服务端 VAPID 配置下发。
  routines: (token: string) => mobileRequest<{ routines: MobileRoutine[] }>('/routines', token),
  createRoutine: (token: string, input: MobileRoutineInput) =>
    mobileRequest<{ routine: MobileRoutine }>('/routines', token, { method: 'POST', body: JSON.stringify(input) }),
  setRoutineEnabled: (token: string, id: string, enabled: boolean) =>
    mobileRequest<{ routine: MobileRoutine }>(`/routines/${encodeURIComponent(id)}`, token, { method: 'PATCH', body: JSON.stringify({ enabled }) }),
  runRoutine: (token: string, id: string) =>
    mobileRequest<{ routine: MobileRoutine; text: string; autoApproved: boolean; waitingNode: boolean; skipped: string }>(`/routines/${encodeURIComponent(id)}/run`, token, { method: 'POST', body: '{}' }, 60000),
  routineRuns: (token: string, id: string, limit = 5) =>
    mobileRequest<{ runs: MobileRoutineRun[] }>(`/routines/${encodeURIComponent(id)}/runs?limit=${limit}`, token),
  approvals: (token: string, status: 'pending' | 'all' = 'pending') =>
    mobileRequest<{ approvals: MobileApproval[] }>(`/approvals?status=${status}`, token),
  approvalDecision: (token: string, id: string, decision: string) =>
    mobileRequest<{ approval: MobileApproval }>(`/approvals/${encodeURIComponent(id)}/decision`, token, { method: 'POST', body: JSON.stringify({ decision }) }),
  agentSessions: (token: string, params: { status?: string; agent?: string; project?: string; q?: string; archived?: 'all' | 'only' | 'exclude'; limit?: number; offset?: number } = {}) => {
    const query = new URLSearchParams();
    if (params.status) query.set('status', params.status);
    if (params.agent) query.set('agent', params.agent);
    if (params.project) query.set('project', params.project);
    if (params.q) query.set('q', params.q);
    if (params.archived) query.set('archived', params.archived);
    if (params.limit) query.set('limit', String(params.limit));
    if (params.offset) query.set('offset', String(params.offset));
    return mobileRequest<{ enabled: boolean; sessions: MobileExternalSession[]; total: number; archivedTotal?: number; archiveFilter?: string; generatedAt?: string }>(`/agent-sessions${query.toString() ? `?${query}` : ''}`, token);
  },
  agentSessionMessages: (token: string, id: string, limit = 100) =>
    mobileRequest<{ enabled: boolean; session: MobileExternalSession; messages: MobileExternalMessage[]; total: number; truncated: boolean }>(`/agent-sessions/${encodeURIComponent(id)}/messages?limit=${limit}`, token),
  agentSessionArchive: (token: string, id: string, archived: boolean) =>
    mobileRequest<{ sessionId: string; archived: boolean; archivedAt: string | null; code?: string; error?: string }>(`/agent-sessions/${encodeURIComponent(id)}/archive`, token, { method: 'POST', body: JSON.stringify({ archived }) }),
  pushConfig: (token: string) => mobileRequest<{ enabled: boolean; publicKey: string; subscriptions: number }>('/push/config', token),
  pushSubscribe: (token: string, subscription: PushSubscriptionJSON) =>
    mobileRequest<{ subscription: { id: string; endpoint: string } }>('/push/subscribe', token, { method: 'POST', body: JSON.stringify({ subscription }) }),
  pushUnsubscribe: (token: string, endpoint: string) =>
    mobileRequest<{ removed: boolean }>('/push/unsubscribe', token, { method: 'POST', body: JSON.stringify({ endpoint }) }),
  offlineStatus: (token: string) => mobileRequest<{ enabled: boolean; queueOnly: boolean; counts: { pending: number; delivered: number; discarded: number }; limits: { pending: number; batch: number } }>('/offline', token),
  offlineQueue: (token: string, status: 'pending' | 'all' = 'pending') =>
    mobileRequest<{ enabled: boolean; items: { id: string; clientId: string; type: string; text: string; projectId: string; status: string }[]; total: number }>(`/offline/queue?status=${status}`, token),
  offlineSync: (token: string, items: { clientId: string; type: 'note' | 'idea' | 'voice'; text: string; projectId?: string; createdAt?: string }[]) =>
    mobileRequest<{ enabled: boolean; accepted: { index: number; item: unknown }[]; duplicates: { index: number; item: unknown }[]; rejected: { index: number; error: string; code: string }[]; queueOnly: boolean }>('/offline/sync', token, { method: 'POST', body: JSON.stringify({ items }) }, 60000),
  offlineApply: (token: string, ids: string[], action: 'discard' | 'deliver') =>
    mobileRequest<{ enabled: boolean; action: string; items: unknown[]; total: number }>('/offline/apply', token, { method: 'POST', body: JSON.stringify({ ids, action }) })
};

export interface MobileExternalSession {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  projectName: string;
  status: 'running' | 'idle' | 'ended';
  phase: string;
  model: string;
  messageCount: number;
  lastMessagePreview: string;
  createdAt: string;
  updatedAt: string;
  tokens: { in: number; out: number; cacheRead: number; cacheWrite: number; total: number };
  capabilities: { messages: boolean; resume: boolean; modelSwitch: boolean };
  progress: { phase: string; lastActivityAt: string; signals: string[] };
  archived?: boolean;
}

export interface MobileExternalMessage {
  role: 'user' | 'assistant' | 'tool';
  kind: 'text' | 'thinking' | 'tool' | 'result';
  text: string;
  ts?: string;
  toolName?: string;
}
