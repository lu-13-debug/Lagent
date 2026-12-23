import type { ModelUsageReport, Bootstrap, PublicReport, ModelCatalog, Runtime, Settings, User } from './types';
import type { WorkAction, WorkAcceptance, WorkApproval, WorkAttentionSettings, WorkAttentionSnapshot, WorkBootstrap, WorkCheckpoint, WorkCheckpointPreview, WorkCheckpointRestore, WorkWorktree, WorkDiff, WorkLineReview, WorkLineReviewPrompt, WorkLineReviewSendResult, WorkReviewFiles, WorkPullRequestPreview, WorkAgentBundle, WorkMarketRemote, WorkToolEntry, WorkToolSmoke, WorkToolSummary, WorkWorkflow, WorkWorkflowStep, WorkEval, WorkConversation, WorkConversationUsage, WorkConversationSummary, WorkImChannel, WorkImConfig, WorkLibraryPreview, WorkLibrarySync, WorkLiveFrame, WorkLiveSession, WorkMcpServer, WorkMcpToken, WorkMcpResource, WorkMcpResourceRead, WorkPlan, WorkPlanStep, WorkPlugins, WorkMarketCatalog, WorkMarketPlugin, WorkInstalledPlugin, WorkCommand, WorkCommandInvocation, WorkCommandPalette, WorkPolicy, WorkProfile, WorkProfilesActive, WorkProject, WorkProjectBrief, WorkProjectChange, WorkProjectChat, WorkProjectFileList, WorkProjectFilePreview, WorkProjectFileSearch, WorkProjectMemory, WorkProjectSession, WorkPromptOption, WorkReportDetail, WorkReportList, WorkReview, WorkRoomMessage, WorkRosterEntry, WorkRoutine, WorkRun, WorkSkill, WorkSkillCatalogEntry, WorkSkillPreview, WorkSkillScope, WorkTaskAnalysis, WorkRouting, WorkDecisionRule, WorkCustomCli, WorkTaskContract, WorkOrchestrationAttempt, WorkOrchestrationGate, WorkOrchestrationTask, WorkWorkersView, WorkGithubConnectorStatus, WorkGithubConnectorUpdate, WorkBotProfile, WorkNode, WorkEnvironment, WorkPairingCode, WorkTeam, WorkTeamRoom, WorkTeamTemplate, WorkThread, WorkThreadSummary, WorkThreadTimelineRow, WorkTicket, WorkTicketDetail, WorkTrace, WorkUsageReport, WorkEvalReport, WorkEvalReportMeta, WorkEvalEnvironment, WorkVerifySpec, WorkMemoryNote, WorkMemorySetting, WorkMemorySnapshot, WorkMemoryStats, WorkMemoryDream, WorkMemoryDreamRun, WorkMemoryPage, WorkMemoryPageGraph } from './superagent';
import type { WorkMemoryLedgerEvent, WorkMemoryLedgerNote, WorkMemoryLedgerSearchHit, WorkMemoryLedgerSuggestion, WorkMemoryLedgerEvalCase, WorkSandboxProfile, WorkSandboxStatus, WorkSandboxPlan, WorkNodeCapability, WorkSandboxRequirement, WorkSandboxRoute, WorkEvalBaselineTask, WorkEvalBaselineRun, WorkEvalBaselineRow, WorkUsageGatewayStatus, WorkModelAccessTool, WorkModelAccessStatus, WorkModelAccessSnippet, WorkWidgetPlacement, WorkSessionActionsStatus, WorkSessionHandoffPreview, WorkSessionHandoffResult, WorkProjectGitStatus, WorkProjectSessionSettings, WorkSessionLocation, WorkExternalSessionTaskRef, WorkExternalSessionTaskResult, WorkModelGatewayState, WorkModelGatewayProfile, WorkModelGatewayStats, WorkModelGatewayUsage } from './work-platform-types';
export type { WorkMemoryLedgerEvent, WorkMemoryLedgerNote, WorkMemoryLedgerSearchHit, WorkMemoryLedgerSuggestion, WorkMemoryLedgerEvalCase, WorkSandboxProfile, WorkSandboxStatus, WorkSandboxPlan, WorkNodeCapability, WorkSandboxRequirement, WorkSandboxRoute, WorkEvalBaselineTask, WorkEvalBaselineRun, WorkEvalBaselineRow, WorkUsageGatewayStatus, WorkModelAccessTool, WorkModelAccessStatus, WorkModelAccessSnippet, WorkWidgetPlacement, WorkSessionActionsStatus, WorkSessionHandoffPreview, WorkSessionHandoffResult, WorkProjectSessionSettings, WorkSessionLocation, WorkExternalSessionTaskRef, WorkExternalSessionTaskResult, WorkModelGatewayState, WorkModelGatewayProfile, WorkModelGatewayStats, WorkModelGatewayUsage } from './work-platform-types';

const sessionExpiredListeners = new Set<() => void>();
let sessionBoundary = 0;
export function onSessionExpired(listener: () => void) { sessionExpiredListeners.add(listener); return () => { sessionExpiredListeners.delete(listener); }; }
export function resetSessionBoundary() { sessionBoundary++; }

export async function request<T>(path: string, options: RequestInit = {}, authentication = false, format: 'json' | 'text' | 'blob' = 'json', timeoutMs?: number): Promise<T> {
  const boundary = sessionBoundary;
  const headers = options.body instanceof FormData ? options.headers : { 'Content-Type': 'application/json', ...options.headers };
  const timeout = AbortSignal.timeout(timeoutMs ?? (format === 'blob' ? 90000 : 30000));
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const connectionFailure = () => {
    if (!signal.aborted) return new Error('无法连接服务端，请检查网络和服务地址后重试。');
    if (signal.reason?.name !== 'TimeoutError') return new Error(options.method && options.method !== 'GET' ? '请求已停止，已有服务端任务不会因此取消。' : '请求已停止，请重试。');
    return new Error(options.method && options.method !== 'GET' ? '请求超时，服务端可能已处理；请先查看任务状态，再决定是否重试。' : '请求超时，请检查网络和服务地址后重试。');
  };
  let response: Response;
  try { response = await fetch(`/api${path}`, { ...options, signal, headers, credentials: 'same-origin' }); }
  catch { throw connectionFailure(); }
  if (!response.ok) {
    if (response.status === 401 && !authentication && boundary === sessionBoundary) sessionExpiredListeners.forEach(listener => listener());
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(body?.error || `请求失败（${response.status}），请重试。`), { code: typeof body?.code === 'string' ? body.code : undefined, status: response.status });
  }
  try { return await (format === 'text' ? response.text() : format === 'blob' ? response.blob() : response.json()) as T; }
  catch { if (signal.aborted) throw connectionFailure(); throw new Error('服务端返回格式异常，请重新载入；若问题持续，请联系管理员。'); }
}
export const api = {
  workBootstrap: (signal?: AbortSignal) => request<WorkBootstrap>('/work/bootstrap', { signal }),
  workCommand: (text: string, clientRequestId?: string, executorId?: string, executorInput?: unknown, extra?: { verify?: WorkVerifySpec; contract?: WorkTaskContract; command?: WorkCommandInvocation; attachments?: string[]; settings?: { profileId?: string; model?: string; effort?: string; permission?: 'read' | 'workspace' | 'full' } }) => request<{ ticket: WorkTicket }>('/work/command', { method: 'POST', body: JSON.stringify({ text, ...(clientRequestId ? { clientRequestId } : {}), ...(executorId ? { executorId } : {}), ...(executorInput !== undefined ? { executorInput } : {}), ...(extra?.verify ? { verify: extra.verify } : {}), ...(extra?.contract ? { contract: extra.contract } : {}), ...(extra?.command ? { command: extra.command } : {}), ...(extra?.attachments?.length ? { attachments: extra.attachments } : {}), ...(extra?.settings ? { settings: extra.settings } : {}) }) }),
  workTicket: (id: string) => request<WorkTicketDetail>(`/work/tickets/${encodeURIComponent(id)}`),
  // 会话：对话只由 Lagent 创建，选中的 Agent 在会话内各是一条 run。
  workConversations: (limit = 60) => request<{ conversations: WorkConversationSummary[] }>(`/work/conversations?limit=${limit}`),
  workConversation: (id: string) => request<{ conversation: WorkConversation; tickets: WorkTicket[]; usage?: WorkConversationUsage }>(`/work/conversations/${encodeURIComponent(id)}`),
  workCreateConversation: (input: { title?: string; goal?: string; projectId?: string; agentIds?: string[] }) => request<{ conversation: WorkConversationSummary }>('/work/conversations', { method: 'POST', body: JSON.stringify(input) }),
  workRenameConversation: (id: string, title: string) => request<{ conversation: WorkConversationSummary }>(`/work/conversations/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  workDeleteConversation: (id: string) => request<{ id: string; ticketIds: string[] }>(`/work/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workConversationMessage: (id: string, input: { text: string; mode?: 'auto' | 'review' | 'plan' | 'multi'; agentIds?: string[]; settings?: { profileId?: string; model?: string; effort?: string; permission?: 'read' | 'workspace' | 'full' }; executorInputs?: Record<string, unknown>; command?: WorkCommandInvocation; attachments?: string[]; references?: string[]; clientRequestId?: string; autoRun?: boolean; autoTeam?: boolean }) => request<{ conversation: WorkConversationSummary; turn: unknown; tickets?: WorkTicket[]; plan?: WorkPlan }>(`/work/conversations/${encodeURIComponent(id)}/messages`, { method: 'POST', body: JSON.stringify(input) }),
  workConversationSynthesize: (id: string, turnId: string, agentId: string) => request<{ conversation: WorkConversationSummary; ticket: WorkTicket }>(`/work/conversations/${encodeURIComponent(id)}/turns/${encodeURIComponent(turnId)}/synthesize`, { method: 'POST', body: JSON.stringify({ agentId }) }),
  // 报告中心：列表按会话/工单聚合，详情与导出共用同一份结论提取。
  workReports: (options: { group?: 'conversation' | 'ticket' | 'report'; projectId?: string; conversationId?: string; ticketId?: string; executorId?: string; kind?: string; q?: string; limit?: number; cursor?: string | null } = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(options)) {
      if (value === undefined || value === null || value === '') continue;
      params.set(key, String(value));
    }
    return request<WorkReportList>(`/work/reports${params.toString() ? `?${params.toString()}` : ''}`);
  },
  workReport: (id: string) => request<WorkReportDetail>(`/work/reports/${encodeURIComponent(id)}`),
  workReportMarkdown: (id: string) => request<string>(`/work/reports/${encodeURIComponent(id)}/markdown`, {}, false, 'text'),
  workMaterializeChat: (id: string) => request<{ chat: WorkProjectChat; conversation: WorkConversationSummary; created: boolean }>(`/work/chats/${encodeURIComponent(id)}/materialize`, { method: 'POST', body: '{}' }),
  workImportConversations: (groups: unknown[]) => request<{ imported: number; conversations: WorkConversationSummary[] }>('/work/conversations/import', { method: 'POST', body: JSON.stringify({ groups }) }),
  workTicketTrace: (id: string) => request<WorkTrace>(`/work/tickets/${encodeURIComponent(id)}/trace`),
  workVerifyTicket: (id: string) => request<{ ticket: WorkTicket; acceptance: WorkAcceptance; review?: WorkReview }>(`/work/tickets/${encodeURIComponent(id)}/verify`, { method: 'POST', body: '{}' }),
  workProjects: () => request<{ projects: WorkProject[] }>('/work/projects'),
  workProjectGit: (id: string) => request<{ git: WorkProjectGitStatus }>(`/work/projects/${encodeURIComponent(id)}/git`),
  workImportProject: (path: string, name?: string) => request<{ project: WorkProject; created: boolean }>('/work/projects', { method: 'POST', body: JSON.stringify({ path, ...(name ? { name } : {}) }) }),
  workImportRemoteProject: (nodeId: string, path: string, name?: string) =>
    request<{ project: WorkProject; created: boolean }>('/work/projects', { method: 'POST', body: JSON.stringify({ nodeId, path, ...(name ? { name } : {}) }) }),
  workDirectory: (path?: string) => request<{ path: string; parent: string | null; roots: string[]; entries: { name: string; path: string; isDir: boolean }[]; truncated: boolean }>(`/work/files${path ? `?path=${encodeURIComponent(path)}` : ''}`),
  workProjectBrief: (id: string) => request<{ brief: WorkProjectBrief }>(`/work/projects/${encodeURIComponent(id)}/brief`),
  workSetWorkspaceProfile: (id: string, workspaceProfile: string) => request<{ project: WorkProject }>(`/work/projects/${encodeURIComponent(id)}/profile`, { method: 'PUT', body: JSON.stringify({ workspaceProfile }) }),
  workInteractiveBrowser: (id: string) => request<{ interactiveBrowser: { projectId: string; enabled: boolean; domains: string[]; available: boolean } }>(`/work/projects/${encodeURIComponent(id)}/interactive-browser`),
  workSetInteractiveBrowser: (id: string, input: { enabled?: boolean; domains?: string[] }) => request<{ interactiveBrowser: { projectId: string; enabled: boolean; domains: string[]; available: boolean } }>(`/work/projects/${encodeURIComponent(id)}/interactive-browser`, { method: 'PUT', body: JSON.stringify(input) }),
  workSaveProjectBrief: (id: string, input: Partial<Omit<WorkProjectBrief, 'projectId' | 'updatedAt'>>) => request<{ brief: WorkProjectBrief }>(`/work/projects/${encodeURIComponent(id)}/brief`, { method: 'PUT', body: JSON.stringify(input) }),
  workProjectBriefMarkdown: (id: string) => request<{ project: WorkProject; brief: WorkProjectBrief; changes: WorkProjectChange[]; markdown: string }>(`/work/projects/${encodeURIComponent(id)}/brief.md`),
  workProjectChanges: (id: string) => request<{ changes: WorkProjectChange[] }>(`/work/projects/${encodeURIComponent(id)}/changes`),
  // 隔离执行：项目开关 + 工作树列表 / 提交 / 清理。服务端默认关闭，未启用时返回 409。
  // P4：工作流模板与评测快照。
  workRoutePreview: (goal: string, projectId?: string, record?: boolean) => request<{ analysis: WorkTaskAnalysis; routing: WorkRouting }>('/work/route', { method: 'POST', body: JSON.stringify({ goal, ...(projectId ? { projectId } : {}), ...(record ? { record: true } : {}) }) }),
  workCustomClis: () => request<{ items: WorkCustomCli[] }>('/work/custom-clis'),
  workSaveCustomCli: (input: Partial<WorkCustomCli>) => request<{ item: WorkCustomCli }>('/work/custom-clis', { method: 'POST', body: JSON.stringify(input) }),
  workDeleteCustomCli: (id: string) => request<{ id: string }>(`/work/custom-clis/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workCustomCliHealth: (id: string) => request<{ health: { ok: boolean; version?: string; message?: string; exitCode?: number | null; durationMs: number } }>(`/work/custom-clis/${encodeURIComponent(id)}/health`, { method: 'POST' }),
  workRememberRouting: (projectId: string, input: { domain: string; deliverable?: string; executorId: string }) => request<{ project: WorkProject }>(`/work/projects/${encodeURIComponent(projectId)}/routing-preference`, { method: 'POST', body: JSON.stringify(input) }),
  workDecisionOverride: (id: string, input: { executorId: string; reason?: string }) => request<{ event: WorkRouting }>(`/work/decisions/${encodeURIComponent(id)}/override`, { method: 'POST', body: JSON.stringify(input) }),
  workDecisionRules: (projectId?: string) => request<{ enabled: boolean; rules: WorkDecisionRule[] }>(`/work/decision-rules${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`),
  workCreateDecisionRule: (input: { type: string; goal: string; action: string; projectId?: string; status?: 'candidate' | 'confirmed' }) => request<{ rule: WorkDecisionRule }>('/work/decision-rules', { method: 'POST', body: JSON.stringify(input) }),
  workConfirmDecisionRule: (id: string) => request<{ rule: WorkDecisionRule }>(`/work/decision-rules/${encodeURIComponent(id)}/confirm`, { method: 'POST', body: '{}' }),
  workRetireDecisionRule: (id: string) => request<{ rule: WorkDecisionRule }>(`/work/decision-rules/${encodeURIComponent(id)}/retire`, { method: 'POST', body: '{}' }),
  workDecisionPolicy: (projectId?: string) => request<{ policy: { enabled: boolean; active: boolean; mode: string; projectAuto: boolean; minConfidence: number; minStreak: number; dailyLimit: number; dailyCount: number } }>(`/work/decision-policy${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`),
  workSetDecisionProjectAuto: (projectId: string, enabled: boolean) => request<{ projectId: string; auto: boolean; policy: { enabled: boolean; active: boolean; mode: string; projectAuto: boolean; minConfidence: number; minStreak: number; dailyLimit: number; dailyCount: number } }>('/work/decision-policy', { method: 'PUT', body: JSON.stringify({ projectId, enabled }) }),
  workAgentMarket: (source: 'local' | 'remote' | 'all' = 'all') => request<{ listings: WorkAgentBundle[]; remote: WorkMarketRemote }>(`/work/agent-market?source=${source}`),
  workAgentMarketManifest: () => request<{ version: number; generatedAt: string; listings: WorkAgentBundle[] }>('/work/agent-market/manifest'),
  workToolsRegistry: (options: { source?: string; enabled?: boolean } = {}) => {
    const params = new URLSearchParams();
    if (options.source) params.set('source', options.source);
    if (options.enabled !== undefined) params.set('enabled', options.enabled ? '1' : '0');
    return request<{ tools: WorkToolEntry[]; summary: WorkToolSummary; sources: string[] }>(`/work/tools/registry${params.size ? `?${params}` : ''}`);
  },
  workSetToolState: (id: string, input: { enabled?: boolean; risk?: 'low' | 'medium' | 'high'; approveSchema?: boolean }) => request<{ tool: WorkToolEntry }>(`/work/tools/registry/${encodeURIComponent(id)}/state`, { method: 'POST', body: JSON.stringify(input) }),
  workResetToolState: (id: string) => request<{ tool: WorkToolEntry }>(`/work/tools/registry/${encodeURIComponent(id)}/state`, { method: 'DELETE' }),
  workSmokeTool: (id: string) => request<{ smoke: WorkToolSmoke }>(`/work/tools/registry/${encodeURIComponent(id)}/smoke`, { method: 'POST' }),
  workPublishAgentBundle: (input: { name: string; description?: string; executorId: string; permission: 'read' | 'workspace' | 'full'; instructions?: string[]; skills?: string[] }) =>
    request<{ listing: WorkAgentBundle }>('/work/agent-market/publish', { method: 'POST', body: JSON.stringify(input) }),
  workInstallAgentBundle: (id: string) => request<{ listing: WorkAgentBundle; profile: { id: string; name: string } }>(`/work/agent-market/${encodeURIComponent(id)}/install`, { method: 'POST', body: '{}' }),
  workRemoveAgentBundle: (id: string) => request<{ id: string; removed: boolean }>(`/work/agent-market/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workWorkflows: () => request<{ workflows: WorkWorkflow[] }>('/work/workflows'),
  workSaveWorkflow: (input: { id?: string; name: string; goal: string; steps: WorkWorkflowStep[]; projectId?: string }) => request<{ workflow: WorkWorkflow }>('/work/workflows', { method: 'POST', body: JSON.stringify(input) }),
  workDeleteWorkflow: (id: string) => request<{ id: string; removed: boolean }>(`/work/workflows/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workRunWorkflow: (id: string, autoRun = false) => request<{ workflow: WorkWorkflow; plan: unknown }>(`/work/workflows/${encodeURIComponent(id)}/run`, { method: 'POST', body: JSON.stringify({ autoRun }) }),
  workEvals: (limit = 20) => request<{ evals: WorkEval[] }>(`/work/evals?limit=${limit}`),
  workEval: (id: string) => request<{ eval: WorkEval }>(`/work/evals/${encodeURIComponent(id)}`),
  workEvaluate: (input: { ticketIds?: string[]; name?: string; limit?: number } = {}) => request<{ eval: WorkEval }>('/work/evals', { method: 'POST', body: JSON.stringify(input) }),
  workEvalReports: (limit = 20, filters: { executorId?: string; projectId?: string; version?: string } = {}) => {
    const params = new URLSearchParams({ limit: String(limit) });
    if (filters.executorId) params.set('executorId', filters.executorId);
    if (filters.projectId) params.set('projectId', filters.projectId);
    if (filters.version) params.set('version', filters.version);
    return request<{ reports: WorkEvalReportMeta[] }>(`/work/eval-reports?${params}`);
  },
  workEvalReport: (id: string) => request<{ report: WorkEvalReport }>(`/work/eval-reports/${encodeURIComponent(id)}`),
  workEvalEnvironments: (limit = 20) => request<{ environments: WorkEvalEnvironment[] }>(`/work/eval-reports/environments?limit=${limit}`),
  workTelemetry: () => request<{ startedAt: string; uptimeMs: number; commands: Record<string, number>; attachments: Record<string, number>; previews: Record<string, number> }>('/work/telemetry'),
  workSetIsolation: (id: string, mode: 'direct' | 'worktree') => request<{ project: WorkProject }>(`/work/projects/${encodeURIComponent(id)}/isolation`, { method: 'POST', body: JSON.stringify({ mode }) }),
  workProjectWorktrees: (id: string, status = 'active') => request<{ worktrees: WorkWorktree[] }>(`/work/projects/${encodeURIComponent(id)}/worktrees?status=${encodeURIComponent(status)}`),
  workWorktree: (id: string) => request<{ workspace: WorkWorktree }>(`/work/workspaces/${encodeURIComponent(id)}`),
  workCreateWorkspace: (input: { projectId: string; ticketId?: string; name?: string; startRef?: string; threadId?: string }) =>
    request<{ workspace: WorkWorktree }>('/work/workspaces', { method: 'POST', body: JSON.stringify(input) }),
  workWorkspaceDiff: (id: string, base: 'start' | 'head' = 'start') => request<WorkDiff>(`/work/workspaces/${encodeURIComponent(id)}/diff?base=${base}`),
  workCommitWorktree: (id: string, message?: string) => request<{ workspace: WorkWorktree }>(`/work/workspaces/${encodeURIComponent(id)}/commit`, { method: 'POST', body: JSON.stringify({ message }) }),
  workMergeWorkspace: (id: string, input: { confirm: boolean; strategy?: 'squash' | 'no-ff'; message?: string }) =>
    request<{ workspace: WorkWorktree }>(`/work/workspaces/${encodeURIComponent(id)}/merge`, { method: 'POST', body: JSON.stringify(input) }),
  workReleaseWorktree: (id: string, deleteBranch = false) => request<{ id: string; branch: string }>(`/work/workspaces/${encodeURIComponent(id)}${deleteBranch ? '?deleteBranch=1' : ''}`, { method: 'DELETE' }),
  workSetWorktreeShared: (id: string, shared: string[]) => request<{ project: WorkProject }>(`/work/projects/${encodeURIComponent(id)}/worktree-shared`, { method: 'POST', body: JSON.stringify({ shared }) }),
  workReviewDiff: (options: { threadId?: string; workspaceId?: string }) => {
    const params = new URLSearchParams();
    if (options.workspaceId) params.set('workspaceId', options.workspaceId);
    if (options.threadId) params.set('threadId', options.threadId);
    return request<WorkDiff>(`/work/reviews/diff?${params}`);
  },
  workReviews: (options: { threadId?: string; workspaceId?: string; status?: string } = {}) => {
    const params = new URLSearchParams();
    if (options.workspaceId) params.set('workspaceId', options.workspaceId);
    if (options.threadId) params.set('threadId', options.threadId);
    if (options.status) params.set('status', options.status);
    return request<{ reviews: WorkLineReview[] }>(`/work/reviews?${params}`);
  },
  workCreateReview: (input: { threadId?: string; workspaceId?: string; file: string; side: 'new' | 'old'; line: number; body: string }) =>
    request<{ review: WorkLineReview }>('/work/reviews', { method: 'POST', body: JSON.stringify(input) }),
  workUpdateReview: (id: string, input: { status?: 'open' | 'resolved'; body?: string }) =>
    request<{ review: WorkLineReview }>(`/work/reviews/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
  workDeleteReview: (id: string) => request<{ id: string; removed: boolean }>(`/work/reviews/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workReviewPrompt: (options: { threadId?: string; workspaceId?: string }) => {
    const params = new URLSearchParams();
    if (options.workspaceId) params.set('workspaceId', options.workspaceId);
    if (options.threadId) params.set('threadId', options.threadId);
    return request<WorkLineReviewPrompt>(`/work/reviews/prompt?${params}`);
  },
  workSendReviews: (input: { threadId?: string; workspaceId?: string; executorId?: string; commentIds?: string[] }) =>
    request<WorkLineReviewSendResult>('/work/reviews/send', { method: 'POST', body: JSON.stringify(input) }),
  workReviewFiles: (workspaceId: string) =>
    request<WorkReviewFiles>(`/work/reviews/files?workspaceId=${encodeURIComponent(workspaceId)}`),
  workStageReviews: (input: { workspaceId: string; paths: string[]; action: 'stage' | 'unstage' }) =>
    request<WorkReviewFiles>('/work/reviews/stage', { method: 'POST', body: JSON.stringify(input) }),
  workRevertReviews: (input: { workspaceId: string; paths: string[]; confirm: true }) =>
    request<WorkReviewFiles>('/work/reviews/revert', { method: 'POST', body: JSON.stringify(input) }),
  workPullRequestPreview: (workspaceId: string, input: { base?: string; title?: string; body?: string } = {}) => {
    const params = new URLSearchParams({ workspaceId });
    if (input.base) params.set('base', input.base);
    if (input.title) params.set('title', input.title);
    if (input.body) params.set('body', input.body);
    return request<{ preview: WorkPullRequestPreview }>(`/work/reviews/pull-request?${params}`);
  },
  workCreatePullRequest: (input: { workspaceId: string; base?: string; title?: string; body?: string; confirm: true }) =>
    request<{ pullRequest: WorkPullRequestPreview }>('/work/reviews/pull-request', { method: 'POST', body: JSON.stringify(input) }),
  workRecordProjectChange: (id: string, input: { title?: string; summary?: string; files?: string[]; executorId?: string; ticketId?: string }) => request<{ change: WorkProjectChange }>(`/work/projects/${encodeURIComponent(id)}/changes`, { method: 'POST', body: JSON.stringify(input) }),
  workDeleteProjectChange: (projectId: string, changeId: string) => request<{ id: string }>(`/work/projects/${encodeURIComponent(projectId)}/changes/${encodeURIComponent(changeId)}`, { method: 'DELETE' }),
  workProjectMemory: (id: string, options?: { query?: string; scope?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (options?.query) params.set('query', options.query);
    if (options?.scope) params.set('scope', options.scope);
    if (options?.limit) params.set('limit', String(options.limit));
    return request<WorkProjectMemory>(`/work/projects/${encodeURIComponent(id)}/memory${params.toString() ? `?${params.toString()}` : ''}`);
  },
  workDeleteProjectMemory: (projectId: string, memoryId: string) => request<{ ok: boolean }>(`/work/projects/${encodeURIComponent(projectId)}/memory/${encodeURIComponent(memoryId)}`, { method: 'DELETE' }),
  // 记忆分层 P0：全局开关关闭时这些接口是 404，界面据此隐藏整块区域。
  workMemorySettings: (projectId: string) => request<WorkMemorySetting>(`/work/projects/${encodeURIComponent(projectId)}/memory-settings`),
  workSaveMemorySettings: (projectId: string, enabled: boolean) => request<WorkMemorySetting>(`/work/projects/${encodeURIComponent(projectId)}/memory-settings`, { method: 'PUT', body: JSON.stringify({ enabled }) }),
  workMemoryNotes: (projectId: string, options: { status?: 'candidate' | 'confirmed' | 'needs_review' | 'retired' | 'rejected' | 'superseded'; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (options.status) params.set('status', options.status);
    if (options.limit) params.set('limit', String(options.limit));
    return request<{ notes: WorkMemoryNote[]; stats: WorkMemoryStats }>(`/work/projects/${encodeURIComponent(projectId)}/memory-notes${params.size ? `?${params}` : ''}`);
  },
  workMemoryNoteDecision: (noteId: string, decision: 'approve' | 'reject') => request<{ note: WorkMemoryNote; snapshot?: WorkMemorySnapshot | null }>(`/work/memory-notes/${encodeURIComponent(noteId)}/decision`, { method: 'POST', body: JSON.stringify({ decision }) }),
  workMemoryRetireNote: (noteId: string) => request<{ note: WorkMemoryNote; snapshot?: WorkMemorySnapshot | null }>(`/work/memory-notes/${encodeURIComponent(noteId)}/retire`, { method: 'POST' }),
  workMemoryNoteScope: (noteId: string, scope: 'project' | 'user' | 'agent' | 'session', scopeKey = '') => request<{ note: WorkMemoryNote }>(`/work/memory-notes/${encodeURIComponent(noteId)}/scope`, { method: 'POST', body: JSON.stringify({ scope, ...(scopeKey ? { scopeKey } : {}) }) }),
  workMemorySnapshots: (projectId: string, limit = 20) => request<{ snapshots: WorkMemorySnapshot[] }>(`/work/projects/${encodeURIComponent(projectId)}/injected-snapshots?limit=${limit}`),
  workMemorySnapshot: (projectId: string, snapshotId: string) => request<WorkMemorySnapshot>(`/work/projects/${encodeURIComponent(projectId)}/injected-snapshots/${encodeURIComponent(snapshotId)}`),
  workRollbackMemorySnapshot: (projectId: string, snapshotId: string) => request<{ snapshot: WorkMemorySnapshot }>(`/work/projects/${encodeURIComponent(projectId)}/injected-snapshots/${encodeURIComponent(snapshotId)}/rollback`, { method: 'POST' }),
  workMemoryDream: (projectId: string) => request<{ dream: WorkMemoryDream }>(`/work/projects/${encodeURIComponent(projectId)}/memory-dream`, { method: 'POST' }),
  workMemoryDreams: (projectId: string) => request<{ dreams: WorkMemoryDreamRun[] }>(`/work/projects/${encodeURIComponent(projectId)}/memory-dreams?limit=20`),
  workMemoryPages: (projectId: string) => request<{ pages: WorkMemoryPage[]; graph: WorkMemoryPageGraph }>(`/work/projects/${encodeURIComponent(projectId)}/memory-pages`),
  workSaveMemoryPage: (projectId: string, input: { title: string; body: string; writer: string; noteIds?: string[]; expectedVersion?: number }) => request<{ page: WorkMemoryPage; snapshot?: WorkMemorySnapshot | null }>(`/work/projects/${encodeURIComponent(projectId)}/memory-pages`, { method: 'POST', body: JSON.stringify(input) }),
  workDeleteMemoryPage: (projectId: string, pageId: string, writer: string) => request<{ page: WorkMemoryPage; snapshot?: WorkMemorySnapshot | null }>(`/work/projects/${encodeURIComponent(projectId)}/memory-pages/${encodeURIComponent(pageId)}`, { method: 'DELETE', body: JSON.stringify({ writer }) }),
  workMemoryRecompile: (projectId: string) => request<{ snapshot: WorkMemorySnapshot | null }>(`/work/projects/${encodeURIComponent(projectId)}/memory-recompile`, { method: 'POST' }),
  workDeleteProject: (id: string) => request<{ id: string }>(`/work/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workRenameProject: (id: string, name: string) => request<{ project: WorkProject }>(`/work/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  workProjectSessions: (id: string, executor?: string) => request<{ sessions: WorkProjectSession[] }>(`/work/projects/${encodeURIComponent(id)}/sessions${executor ? `?executor=${encodeURIComponent(executor)}` : ''}`),
  // 项目文件：列表/搜索用相对路径，预览只返回内容；PDF、图片、HTML 直接加载原始文件接口。
  workProjectFiles: (id: string, path = '') => request<WorkProjectFileList>(`/work/projects/${encodeURIComponent(id)}/files${path ? `?path=${encodeURIComponent(path)}` : ''}`),
  workProjectFileSearch: (id: string, query: string) => request<WorkProjectFileSearch>(`/work/projects/${encodeURIComponent(id)}/files/search?q=${encodeURIComponent(query)}`),
  workProjectFilePreview: (id: string, path: string) => request<WorkProjectFilePreview>(`/work/projects/${encodeURIComponent(id)}/file/preview?path=${encodeURIComponent(path)}`),
  workProjectFileUrl: (id: string, path: string, download = false) => `/api/work/projects/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}${download ? '&download=1' : ''}`,
  workImportProjectSession: (id: string, executorId: string, sessionId: string) => request<{ chat: WorkProjectChat; created: boolean }>(`/work/projects/${encodeURIComponent(id)}/sessions`, { method: 'POST', body: JSON.stringify({ executorId, sessionId }) }),
  workCreateProjectChat: (projectId: string, input: { executorId: string; title?: string; writable?: boolean; handle?: number; process?: string; windowTitle?: string; collaborators?: string[] }) => request<{ chat: WorkProjectChat; project: WorkProject }>(`/work/projects/${encodeURIComponent(projectId)}/chats`, { method: 'POST', body: JSON.stringify(input) }),
  workDeleteProjectChat: (id: string) => request<{ id: string }>(`/work/chats/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workRenameProjectChat: (id: string, title: string) => request<{ chat: WorkProjectChat }>(`/work/chats/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title }) }),
  // 每条会话自己的权限档位；传空字符串表示回到「跟随设置」。
  workChatPermission: (id: string, permission: '' | 'read' | 'workspace' | 'full') => request<{ chat: WorkProjectChat }>(`/work/chats/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ permission }) }),
  workProjectChatMessage: (id: string, text: string, clientRequestId?: string, options?: { profileId?: string; model?: string; effort?: string; executorId?: string; executorIds?: string[]; command?: WorkCommandInvocation; attachments?: string[]; references?: string[] }) => request<{ ticket: WorkTicket; tickets?: WorkTicket[]; conversationId?: string }>(`/work/chats/${encodeURIComponent(id)}/messages`, { method: 'POST', body: JSON.stringify({ text, ...(clientRequestId ? { clientRequestId } : {}), ...(options?.executorIds?.length ? { executorIds: options.executorIds } : options?.executorId ? { executorId: options.executorId } : {}), ...(options?.profileId ? { profileId: options.profileId } : {}), ...(options?.model ? { model: options.model } : {}), ...(options?.effort ? { effort: options.effort } : {}), ...(options?.command ? { command: options.command } : {}), ...(options?.attachments?.length ? { attachments: options.attachments } : {}), ...(options?.references?.length ? { references: options.references } : {}) }) }),
  workAction: (id: string, action: WorkAction, input?: Record<string, unknown>) => request<{ ticket: WorkTicket }>(`/work/tickets/${encodeURIComponent(id)}/actions`, { method: 'POST', body: JSON.stringify({ action, ...(input ? { input } : {}) }) }),
  workPermissionDecision: (id: string, requestId: string, decision: 'allow' | 'deny') => request<{ ticket: WorkTicket; approval?: WorkApproval }>(`/work/tickets/${encodeURIComponent(id)}/permissions/${encodeURIComponent(requestId)}`, { method: 'POST', body: JSON.stringify({ decision }) }),
  // P0.2 审批中心：列表默认 pending；detail 才带原始输入。
  workApprovals: (options?: { status?: 'pending' | 'resolved' | 'expired' | 'cancelled' | 'all'; threadId?: string; ticketId?: string; runId?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (options?.status) params.set('status', options.status);
    if (options?.threadId) params.set('threadId', options.threadId);
    if (options?.ticketId) params.set('ticketId', options.ticketId);
    if (options?.runId) params.set('runId', options.runId);
    if (options?.limit) params.set('limit', String(options.limit));
    return request<{ approvals: WorkApproval[] }>(`/work/approvals${params.size ? `?${params}` : ''}`);
  },
  workApproval: (id: string) => request<{ approval: WorkApproval }>(`/work/approvals/${encodeURIComponent(id)}`),
  workApprovalDecision: (id: string, decision: 'allow_once' | 'deny') => request<{ approval: WorkApproval }>(`/work/approvals/${encodeURIComponent(id)}/decision`, { method: 'POST', body: JSON.stringify({ decision }) }),
  // P0-4 注意力状态：状态由服务端推导，客户端只负责展示、已读与通知设置。
  workAttention: (options: { state?: string; unread?: boolean; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (options.state) params.set('state', options.state);
    if (options.unread) params.set('unread', '1');
    if (options.limit) params.set('limit', String(options.limit));
    return request<WorkAttentionSnapshot>(`/work/attention${params.size ? `?${params}` : ''}`);
  },
  workAckAttention: (threadId: string) => request<{ state: unknown }>(`/work/attention/${encodeURIComponent(threadId)}/ack`, { method: 'POST', body: '{}' }),
  workAckAllAttention: () => request<{ acked: number; unread: number }>('/work/attention/ack-all', { method: 'POST', body: '{}' }),
  workAttentionSettings: (settings: Partial<WorkAttentionSettings>) => request<{ settings: WorkAttentionSettings }>('/work/attention/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  // P1-1 编排协议：worker 视图、派发、消息与闸门。服务端开关关闭时抛 503。
  workRunWorkers: (runId: string) => request<WorkWorkersView>(`/work/runs/${encodeURIComponent(runId)}/workers`),
  workCreateOrchTask: (runId: string, input: { title: string; ticketId?: string; dependsOn?: string[]; gate?: string | boolean }) =>
    request<{ task: WorkOrchestrationTask }>(`/work/runs/${encodeURIComponent(runId)}/tasks`, { method: 'POST', body: JSON.stringify(input) }),
  workDispatchTask: (taskId: string, input: { executorId?: string; workerId?: string; workspaceId?: string } = {}) =>
    request<{ dispatch: WorkOrchestrationAttempt }>(`/work/tasks/${encodeURIComponent(taskId)}/dispatch`, { method: 'POST', body: JSON.stringify(input) }),
  workWorkerMessage: (dispatchId: string, input: { kind: 'status' | 'question' | 'answer'; body: string }) =>
    request<{ dispatch?: WorkOrchestrationAttempt; question?: string; stale?: boolean }>(`/work/dispatches/${encodeURIComponent(dispatchId)}/messages`, { method: 'POST', body: JSON.stringify(input) }),
  workWorkerDone: (dispatchId: string, input: { outcome: 'succeeded' | 'failed'; exitCode?: number; confirmedExit?: boolean; summary?: string }) =>
    request<{ dispatch?: WorkOrchestrationAttempt; task?: WorkOrchestrationTask; stale?: boolean }>(`/work/dispatches/${encodeURIComponent(dispatchId)}/worker-done`, { method: 'POST', body: JSON.stringify(input) }),
  workResolveGate: (gateId: string, input: { decision: 'allow' | 'deny'; note?: string }) =>
    request<{ gate: WorkOrchestrationGate }>(`/work/gates/${encodeURIComponent(gateId)}/resolve`, { method: 'POST', body: JSON.stringify(input) }),
  // P1-2 GitHub 连接器与 Bot 身份（SOUL / MEMORY）。密钥只在服务端环境变量里。
  workGithubConnector: () => request<{ connector: WorkGithubConnectorStatus }>('/work/connectors/github'),
  workGithubConnectorSave: (input: WorkGithubConnectorUpdate) =>
    request<{ connector: WorkGithubConnectorStatus }>('/work/connectors/github', { method: 'PUT', body: JSON.stringify(input) }),
  workBotProfile: (executorId: string) => request<{ profile: WorkBotProfile }>(`/work/agents/${encodeURIComponent(executorId)}/profile`),
  workBotProfileSave: (executorId: string, input: { soul?: string; memory?: string }) =>
    request<{ profile: WorkBotProfile }>(`/work/agents/${encodeURIComponent(executorId)}/profile`, { method: 'PUT', body: JSON.stringify(input) }),
  // P1-4 第二台电脑：节点清单、配对码、项目远程绑定。
  workNodes: () => request<{ nodes: WorkNode[] }>('/work/nodes'),
  workEnvironments: () => request<{ defaultEnvironmentId: string; environments: WorkEnvironment[] }>('/work/environments'),
  workNodePair: () => request<WorkPairingCode>('/node/pair', { method: 'POST' }),
  workProjectBindRemote: (id: string, input: { nodeId: string; path: string }) =>
    request<{ project: WorkProject }>(`/work/projects/${encodeURIComponent(id)}/remote`, { method: 'PUT', body: JSON.stringify(input) }),
  workProjectUnbindRemote: (id: string) =>
    request<{ project: WorkProject }>(`/work/projects/${encodeURIComponent(id)}/remote`, { method: 'DELETE' }),
  // P0.3 thread 读投影：id 可以是 conversationId / ticketId / runId / approvalId。
  workThreads: (limit = 50) => request<{ threads: WorkThreadSummary[] }>(`/work/threads?limit=${limit}`),
  workThread: (id: string, afterSeq = 0) => request<{ thread: WorkThread }>(`/work/threads/${encodeURIComponent(id)}${afterSeq ? `?after_seq=${afterSeq}` : ''}`),
  workThreadEvents: (id: string, afterSeq = 0, limit = 500) => request<{ threadId: string; afterSeq: number; latestSeq: number; events: (WorkThreadTimelineRow & { seq: number; payload?: unknown; createdAt?: string })[] }>(`/work/threads/${encodeURIComponent(id)}/events?after_seq=${afterSeq}&limit=${limit}`),
  // 执行前检查点：列表 / 预览（只读，返回确认令牌） / 回滚（必须带令牌与 confirm）。
  workCheckpoints: (options: { threadId?: string; projectId?: string; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (options.threadId) params.set('threadId', options.threadId);
    if (options.projectId) params.set('projectId', options.projectId);
    if (options.limit) params.set('limit', String(options.limit));
    return request<{ checkpoints: WorkCheckpoint[] }>(`/work/checkpoints${params.size ? `?${params}` : ''}`);
  },
  workCheckpointPreview: (options: { checkpointId?: string; threadId?: string; scope?: 'file' | 'workspace' | 'session'; path?: string; paths?: string[] }) => {
    const params = new URLSearchParams();
    params.set('scope', options.scope || 'workspace');
    if (options.threadId) params.set('threadId', options.threadId);
    if (options.path) params.set('path', options.path);
    if (options.paths?.length) params.set('paths', options.paths.join(','));
    return request<{ preview: WorkCheckpointPreview }>(`/work/checkpoints/${encodeURIComponent(options.checkpointId || '')}/preview?${params}`);
  },
  workCheckpointSessionPreview: (options: { threadId: string; paths?: string[] }) => {
    const params = new URLSearchParams();
    params.set('threadId', options.threadId);
    params.set('scope', 'session');
    if (options.paths?.length) params.set('paths', options.paths.join(','));
    return request<{ preview: WorkCheckpointPreview }>(`/work/checkpoints/preview?${params}`);
  },
  workCheckpointRestore: (input: { checkpointId?: string; threadId?: string; scope: 'file' | 'workspace' | 'session'; path?: string; paths?: string[]; token: string }) =>
    request<{ restore: WorkCheckpointRestore }>(`/work/checkpoints/${encodeURIComponent(input.checkpointId || '')}/restore`, {
      method: 'POST',
      body: JSON.stringify({ ...input, confirm: true })
    }),
  workCheckpointSessionRestore: (input: { threadId: string; paths?: string[]; token: string }) =>
    request<{ restore: WorkCheckpointRestore }>('/work/checkpoints/restore', {
      method: 'POST',
      body: JSON.stringify({ threadId: input.threadId, scope: 'session', paths: input.paths, token: input.token, confirm: true })
    }),
  workDeleteTicket: (id: string) => request<{ id: string; removed: number; ids: string[]; planRemoved: boolean }>(`/work/tickets/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  // 编排器：一次运行 = 分析 → 拆解 → 批准 → 分发 → 验证（可返工）→ 汇总
  workRuns: (limit = 20, includePlans = false) => request<{ runs: WorkRun[] }>(`/work/runs?limit=${limit}${includePlans ? '&include=plans' : ''}`),
  workResumeRun: (id: string, confirmStale = false) => request<{ run: WorkRun }>(`/work/runs/${encodeURIComponent(id)}/resume`, { method: 'POST', body: JSON.stringify({ ...(confirmStale ? { confirmStale: true } : {}) }) }),
  workRun: (id: string) => request<{ run: WorkRun }>(`/work/runs/${encodeURIComponent(id)}`),
  workUsage: (options?: { projectId?: string; executorId?: string; from?: string; to?: string; days?: number | 'all'; includeHistory?: boolean }) => {
    const params = new URLSearchParams();
    if (options?.projectId) params.set('projectId', options.projectId);
    if (options?.executorId) params.set('executorId', options.executorId);
    if (options?.from) params.set('from', options.from);
    if (options?.to) params.set('to', options.to);
    if (options?.includeHistory) params.set('includeHistory', '1');
    params.set('days', String(options?.days ?? 30));
    return request<WorkUsageReport>(`/work/usage?${params.toString()}`);
  },
  workUsageCsv: (options?: { projectId?: string; executorId?: string; from?: string; to?: string; includeHistory?: boolean }) => {
    const params = new URLSearchParams();
    if (options?.projectId) params.set('projectId', options.projectId);
    if (options?.executorId) params.set('executorId', options.executorId);
    if (options?.from) params.set('from', options.from);
    if (options?.to) params.set('to', options.to);
    if (options?.includeHistory) params.set('includeHistory', '1');
    return request<Blob>(`/work/usage.csv?${params.toString()}`, {}, false, 'blob');
  },
  workUsageLedger: (options?: { projectId?: string; executorId?: string; from?: string; to?: string; includeHistory?: boolean }) => {
    const params = new URLSearchParams();
    if (options?.projectId) params.set('projectId', options.projectId);
    if (options?.executorId) params.set('executorId', options.executorId);
    if (options?.from) params.set('from', options.from);
    if (options?.to) params.set('to', options.to);
    if (options?.includeHistory === false) params.set('includeHistory', '0');
    return request<{ enabled: boolean; generatedAt: string; summary: { calls: number; tokensIn: number; tokensOut: number; cacheRead: number; cacheWrite: number; totalTokens: number; costEstimateUsd: number; records: number; sessions: number }; byDay: { day: string; totalTokens: number; calls: number }[]; byAgent: { executorId: string; totalTokens: number; calls: number }[]; byProject: { projectId: string; projectPath: string; name: string; totalTokens: number; calls: number }[]; byModel: { model: string; totalTokens: number; calls: number }[]; bySession: { sessionId: string; executorId: string; model: string; totalTokens: number; calls: number; lastRecordedAt: string }[] }>(`/work/usage/ledger?${params.toString()}`);
  },
  workUsageLedgerJsonl: (options?: { projectId?: string; executorId?: string; from?: string; to?: string; includeHistory?: boolean }) => {
    const params = new URLSearchParams();
    if (options?.projectId) params.set('projectId', options.projectId);
    if (options?.executorId) params.set('executorId', options.executorId);
    if (options?.from) params.set('from', options.from);
    if (options?.to) params.set('to', options.to);
    if (options?.includeHistory === false) params.set('includeHistory', '0');
    return request<Blob>(`/work/usage/ledger.jsonl?${params.toString()}`, {}, false, 'blob');
  },
  workSaveProfile: (input: { name: string; description?: string; settings?: unknown; policy?: WorkPolicy; library?: unknown }) => request<{ profile: WorkProfile }>('/work/profiles', { method: 'POST', body: JSON.stringify(input) }),
  workDeleteProfile: (id: string) => request<{ id: string }>(`/work/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workApplyProfile: (id: string, projectId?: string) => request<{ profile: WorkProfile; scope: string; projectId: string | null; policy: WorkPolicy; active: WorkProfilesActive }>(`/work/profiles/${encodeURIComponent(id)}/apply`, { method: 'POST', body: JSON.stringify(projectId ? { projectId } : {}) }),
  workResetProfile: (projectId?: string) => request<{ scope: string; projectId: string | null; policy: WorkPolicy; active: WorkProfilesActive }>('/work/profiles/reset', { method: 'POST', body: JSON.stringify(projectId ? { projectId } : {}) }),
  workBackupExport: (passphrase: string, includeCredentials = true) => request<Blob>('/work/backup/export', { method: 'POST', body: JSON.stringify({ passphrase, includeCredentials }) }, false, 'blob'),
  // 口令经 URL 编码后放进请求头，允许中文/空格等非 ASCII 字符。
  workBackupRestore: (file: Blob, passphrase: string) => request<{ ok: boolean; restoredAt: string }>('/work/backup/restore', { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream', 'x-backup-passphrase': encodeURIComponent(passphrase) } }, false),
  workBackupStatus: () => request<{ backups: Array<{ kind: string; result: string; bytes?: number; at: string }> }>('/work/backup/status'),
  workDiagnostics: () => request<{ diagnostics: Record<string, unknown> }>('/work/diagnostics'),
  workMcpTokens: () => request<{ tokens: WorkMcpToken[] }>('/mcp/tokens'),
  // Library 同步：预览 → 应用（自动备份）→ 回滚。
  workLibraryPreview: (projectId: string, options?: { targets?: string[]; mcpUrl?: string; includeBible?: boolean }) => {
    const params = new URLSearchParams();
    if (options?.targets?.length) params.set('targets', options.targets.join(','));
    if (options?.mcpUrl) params.set('mcpUrl', options.mcpUrl);
    if (options?.includeBible) params.set('includeBible', '1');
    return request<WorkLibraryPreview>(`/work/projects/${encodeURIComponent(projectId)}/library/preview${params.toString() ? `?${params.toString()}` : ''}`);
  },
  workLibraryApply: (projectId: string, options?: { targets?: string[]; mcpUrl?: string; mcpToken?: string; includeBible?: boolean; includeCapturedSkills?: boolean }) => request<{ sync: WorkLibrarySync }>(`/work/projects/${encodeURIComponent(projectId)}/library/apply`, { method: 'POST', body: JSON.stringify(options || {}) }),
  workLibrarySyncs: (projectId: string) => request<{ syncs: WorkLibrarySync[] }>(`/work/projects/${encodeURIComponent(projectId)}/library/syncs`),
  workLibraryRollback: (projectId: string, syncId: string) => request<{ sync: WorkLibrarySync; restored: string[] }>(`/work/projects/${encodeURIComponent(projectId)}/library/rollback`, { method: 'POST', body: JSON.stringify({ syncId }) }),
  // Project Bible：项目级结构化知识库，版本追加，默认关闭（LAGENT_PROJECT_BIBLE=1）。
  // 想法收件箱：默认关闭（LAGENT_IDEA_INBOX=1）；编译为任务草稿，确认后才派发。
  workProjectIdeas: (projectId: string) => request<{ enabled: boolean; ideas: WorkProjectIdea[] }>(`/work/projects/${encodeURIComponent(projectId)}/ideas`),
  workAddProjectIdea: (projectId: string, input: { text: string; source?: 'text' | 'voice' | 'external'; references?: string[] }) => request<{ idea: WorkProjectIdea }>(`/work/projects/${encodeURIComponent(projectId)}/ideas`, { method: 'POST', body: JSON.stringify(input) }),
  workDeleteProjectIdea: (projectId: string, ideaId: string) => request<{ id: string }>(`/work/projects/${encodeURIComponent(projectId)}/ideas/${encodeURIComponent(ideaId)}`, { method: 'DELETE' }),
  workMergeProjectIdeas: (projectId: string, ids: string[]) => request<{ idea: WorkProjectIdea; merged: string[] }>(`/work/projects/${encodeURIComponent(projectId)}/ideas/merge`, { method: 'POST', body: JSON.stringify({ ids }) }),
  workCompileProjectIdea: (projectId: string, ideaId: string) => request<{ idea: WorkProjectIdea }>(`/work/projects/${encodeURIComponent(projectId)}/ideas/${encodeURIComponent(ideaId)}/compile`, { method: 'POST', body: '{}' }, false, 'json', 90000),
  workConfirmProjectIdea: (projectId: string, ideaId: string, draft?: WorkIdeaDraft) => request<{ idea: WorkProjectIdea; chatId: string; ticket: { id: string } | null; conversationId?: string | null }>(`/work/projects/${encodeURIComponent(projectId)}/ideas/${encodeURIComponent(ideaId)}/confirm`, { method: 'POST', body: JSON.stringify(draft ? { draft } : {}) }),
  workIdeaFeedback: (input: { ticketId: string; text: string; maxRounds?: number }) => request<{ feedback: { id: string; ticketId: string; round: number; text: string }; rounds: number; remaining: number }>('/work/ideas/feedback', { method: 'POST', body: JSON.stringify(input) }),
  // Skill 捕获：默认关闭（LAGENT_SKILL_CAPTURE=1）；从成功任务生成 SKILL.md 草稿，人工启用。
  workCapturedSkills: (projectId: string) => request<{ enabled: boolean; skills: WorkCapturedSkill[]; templates: WorkCapturedSkillTemplate[] }>(`/work/projects/${encodeURIComponent(projectId)}/skills/captured`),
  workInstallCapturedSkillTemplate: (projectId: string, template = 'swarm', scope?: 'project' | 'global') => request<{ skill: WorkCapturedSkill }>(`/work/projects/${encodeURIComponent(projectId)}/skills/captured/templates`, { method: 'POST', body: JSON.stringify({ template, scope }) }),
  workCaptureSkill: (projectId: string, input: { ticketId: string; name?: string; description?: string; slug?: string; scope?: 'project' | 'global' }) => request<{ skill: WorkCapturedSkill }>(`/work/projects/${encodeURIComponent(projectId)}/skills/captured/capture`, { method: 'POST', body: JSON.stringify(input) }),
  workSaveCapturedSkill: (projectId: string, slug: string, input: { name?: string; description?: string; body?: string; scope?: 'project' | 'global' }) => request<{ skill: WorkCapturedSkill }>(`/work/projects/${encodeURIComponent(projectId)}/skills/captured/${encodeURIComponent(slug)}`, { method: 'PUT', body: JSON.stringify(input) }),
  workCapturedSkillHistory: (projectId: string, slug: string, scope?: 'project' | 'global') => request<{ enabled: boolean; versions: WorkCapturedSkillVersion[] }>(`/work/projects/${encodeURIComponent(projectId)}/skills/captured/${encodeURIComponent(slug)}/history${scope === 'global' ? '?scope=global' : ''}`),
  workSetCapturedSkillStatus: (projectId: string, slug: string, action: 'enable' | 'disable', scope?: 'project' | 'global') => request<{ skill: WorkCapturedSkill }>(`/work/projects/${encodeURIComponent(projectId)}/skills/captured/${encodeURIComponent(slug)}/${action}`, { method: 'POST', body: JSON.stringify({ scope }) }),
  workRollbackCapturedSkill: (projectId: string, slug: string, versionId: string, scope?: 'project' | 'global') => request<{ skill: WorkCapturedSkill }>(`/work/projects/${encodeURIComponent(projectId)}/skills/captured/${encodeURIComponent(slug)}/rollback`, { method: 'POST', body: JSON.stringify({ versionId, scope }) }),
  workDeleteCapturedSkill: (projectId: string, slug: string, scope?: 'project' | 'global') => request<{ slug: string; removed: number }>(`/work/projects/${encodeURIComponent(projectId)}/skills/captured/${encodeURIComponent(slug)}${scope === 'global' ? '?scope=global' : ''}`, { method: 'DELETE' }),
  workRecommendCapturedSkills: (projectId: string, goal: string) => request<{ enabled: boolean; skills: (WorkCapturedSkill & { score: number })[] }>(`/work/projects/${encodeURIComponent(projectId)}/skills/captured/recommend?goal=${encodeURIComponent(goal)}`),
  // 可视化调参面板：默认关闭（LAGENT_TUNES=1）；只写 lagent.tunes.json 声明的项目内文件，可撤销。
  workProjectTunes: (projectId: string) => request<WorkProjectTunes>(`/work/projects/${encodeURIComponent(projectId)}/tunes`),
  workSaveTuneSchema: (projectId: string, schema: unknown) => request<WorkProjectTunes>(`/work/projects/${encodeURIComponent(projectId)}/tunes/schema`, { method: 'PUT', body: JSON.stringify({ schema }) }),
  workApplyTuneValues: (projectId: string, values: Record<string, unknown>) => request<{ historyId: string; applied: { param: string; file: string; from?: unknown; to: unknown }[]; values: Record<string, unknown>; previewUrl?: string; rerunSuggested: boolean }>(`/work/projects/${encodeURIComponent(projectId)}/tunes/values`, { method: 'PUT', body: JSON.stringify({ values }) }),
  workTuneHistory: (projectId: string) => request<{ enabled: boolean; history: WorkTuneHistoryEntry[] }>(`/work/projects/${encodeURIComponent(projectId)}/tunes/history`),
  workUndoTune: (projectId: string, historyId?: string) => request<{ restored: string[]; historyId: string; values?: Record<string, unknown> }>(`/work/projects/${encodeURIComponent(projectId)}/tunes/undo`, { method: 'POST', body: JSON.stringify(historyId ? { historyId } : {}) }),
  workExportTunes: (projectId: string) => request<{ filename: string; html: string }>(`/work/projects/${encodeURIComponent(projectId)}/tunes/export`),
  // 会话终端（LAGENT_SESSION_TERMINAL=1）：行式命令视图；只读白名单直跑，其余逐条走审批中心。
  workProjectTerminal: (projectId: string, sessionId = 'default') => request<WorkSessionTerminal>(`/work/projects/${encodeURIComponent(projectId)}/terminal?sessionId=${encodeURIComponent(sessionId)}`),
  workProjectTerminalExec: (projectId: string, input: { line: string; sessionId?: string }) => request<{ sessionId: string; entries: WorkTerminalEntry[]; result: WorkTerminalExecResult }>(`/work/projects/${encodeURIComponent(projectId)}/terminal/exec`, { method: 'POST', body: JSON.stringify(input) }, false, 'json', 90000),
  workProjectTerminalSession: (projectId: string, sessionId = 'default') => request<WorkSessionTerminal>(`/work/projects/${encodeURIComponent(projectId)}/terminal/sessions/${encodeURIComponent(sessionId)}`),
  workProjectTerminalReset: (projectId: string, sessionId = 'default') => request<WorkSessionTerminal>(`/work/projects/${encodeURIComponent(projectId)}/terminal/reset`, { method: 'POST', body: JSON.stringify({ sessionId }) }),
  // 注意力收件箱（LAGENT_INBOX=1）：跨项目「需要你」、审批硬安全、失败诊断、Preset 与首次向导；关闭时 enabled:false / 403。
  workInbox: () => request<WorkInboxStatus>('/work/inbox'),
  workInboxItems: (options?: { projectId?: string; type?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (options?.projectId) params.set('projectId', options.projectId);
    if (options?.type) params.set('type', options.type);
    if (options?.limit) params.set('limit', String(options.limit));
    return request<WorkInboxList>(`/work/inbox/items${params.size ? `?${params.toString()}` : ''}`);
  },
  workInboxFailures: (projectId?: string) => request<{ enabled: boolean; items: WorkInboxFailure[]; total: number; counts: Record<string, number> }>(`/work/inbox/failures${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`),
  workInboxRecover: (ticketId: string, input: { action?: string; executorId?: string; reason?: string; confirm?: boolean }) => request<WorkInboxRecoverResult>(`/work/inbox/failures/${encodeURIComponent(ticketId)}/recover`, { method: 'POST', body: JSON.stringify(input) }),
  workInboxCard: (approvalId: string) => request<{ card: WorkInboxDecisionCard }>(`/work/inbox/approvals/${encodeURIComponent(approvalId)}/card`),
  workInboxResolve: (approvalId: string, input: { decision: 'allow_once' | 'deny'; expectedPayloadHash?: string; by?: string }) => request<{ enabled: boolean; approval: { id: string; status: string; decision?: string }; idempotencyKey: string; idempotent: boolean; applied: boolean }>(`/work/inbox/approvals/${encodeURIComponent(approvalId)}/resolve`, { method: 'POST', body: JSON.stringify(input) }),
  workInboxBatchApprove: (ids: string[]) => request<{ enabled: boolean; approved: number; results: { id: string; ok: boolean; decision?: string; code?: string; error?: string; preview?: { command: string; diff: string } }[] }>('/work/inbox/batch-approve', { method: 'POST', body: JSON.stringify({ ids }) }),
  workInboxPresets: () => request<WorkInboxPresets>('/work/inbox/presets'),
  workInboxApplyPreset: (presetId: string, input?: { projectId?: string; apply?: boolean }) => request<{ enabled: boolean; preset: { id: string; name: string; featureFlags: Record<string, string> }; profile: { id: string; name: string }; restartRequired: { flag: string; desired: string; reason: string }[] }>(`/work/inbox/presets/${encodeURIComponent(presetId)}/apply`, { method: 'POST', body: JSON.stringify(input || {}) }),
  workOnboarding: () => request<WorkOnboarding>('/work/onboarding'),
  workOnboardingStep: (input: { step: 'preset' | 'model' | 'agents'; data?: Record<string, unknown> }) => request<WorkOnboarding>('/work/onboarding/step', { method: 'POST', body: JSON.stringify(input) }),
  workOnboardingReset: () => request<WorkOnboarding>('/work/onboarding/reset', { method: 'POST', body: '{}' }),
  // 成本硬闸门与缓存工程（LAGENT_COST_GUARD=1）：默认关闭；预算超限暂停求确认，缓存断点/阶段路由辅助。
  workCost: () => request<{ enabled: boolean; flag: string; defaultBudget: Record<string, number>; stageModels: Record<string, string>; keyPool: Record<string, unknown> }>('/work/cost'),
  workCostCheck: (input: { ticketId: string; stepId?: string; usage?: Record<string, number>; budget?: Record<string, number> }) => request<{ enabled: boolean; status: string; allowed: boolean; paused: boolean; requiresConfirmation: boolean; reasons: { dimension: string; message: string }[]; usage: Record<string, number>; budget: Record<string, number>; hint?: string }>('/work/cost/check', { method: 'POST', body: JSON.stringify(input) }),
  workCostConfirm: (input: { ticketId: string; stepId?: string; addTokens?: number; addCostUsd?: number; addRuntimeMs?: number; addCalls?: number; budget?: Record<string, number> }) => request<{ enabled: boolean; status: string; confirmed: boolean; budget: Record<string, number> }>('/work/cost/confirm', { method: 'POST', body: JSON.stringify(input) }),
  workCostCacheAnalyze: (input: { ticketId?: string; rows?: Record<string, unknown>[] }) => request<{ enabled: boolean; hitRate: number; wastedTokens: number; wastedUsd: number; breakpoints: { index: number; reason: string; wastedTokens: number }[]; suggestions: string[] }>('/work/cost/cache/analyze', { method: 'POST', body: JSON.stringify(input) }),
  workCostPlanPrompt: (input: { system?: string; goal?: string; context?: string; tools?: unknown[]; maxTools?: number }) => request<{ enabled: boolean; prefix: string; suffix: string; prefixHash: string; tools: { kept: string[]; dropped: string[]; total: number } }>('/work/cost/prompt/plan', { method: 'POST', body: JSON.stringify(input) }),
  workCostStageRoute: (input: { stage: string; model?: string }) => request<{ enabled: boolean; stage: string; model: string; tier: string; source: string; reason: string }>('/work/cost/stage-route', { method: 'POST', body: JSON.stringify(input) }),
  // 领域专家包（LAGENT_DOMAIN_PACKS=1）：内置 office-pack / research-pack；三层路由、一键改派与日志。
  workDomainPacks: () => request<{ enabled: boolean; schema: string; packs: WorkDomainPack[]; builtinIds: string[] }>('/work/domain-packs'),
  workDomainPack: (id: string) => request<{ enabled: boolean; pack: WorkDomainPack; mapping: Record<string, unknown>; planning: Record<string, unknown>; qa: Record<string, unknown> }>(`/work/domain-packs/${encodeURIComponent(id)}`),
  workDomainPackRoute: (input: { goal: string; ticketId?: string; projectId?: string; analysis?: Record<string, unknown> }) => request<{ enabled: boolean; packId: string | null; selectedPack: { id: string; name: string; version: string; summary: string } | null; layer: string; confidence: number; reason: string; onePackOnly: boolean; needsClarification: boolean; ask?: string; logId: string; planning?: { prompt: string } | null }>('/work/domain-packs/route', { method: 'POST', body: JSON.stringify(input) }),
  workDomainPackReassign: (input: { ticketId: string; packId: string; reason?: string; goal?: string }) => request<{ enabled: boolean; packId: string; previousPackId: string | null; layer: string; planning: { prompt: string } }>('/work/domain-packs/reassign', { method: 'POST', body: JSON.stringify(input) }),
  workDomainPackInstall: (manifest: Record<string, unknown>) => request<{ enabled: boolean; pack: WorkDomainPack; mapping: Record<string, unknown> }>('/work/domain-packs/install', { method: 'POST', body: JSON.stringify(manifest) }),
  workDomainPackRemove: (id: string) => request<{ enabled: boolean; removed: string }>(`/work/domain-packs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workDomainPackRoutes: (ticketId?: string) => request<{ enabled: boolean; routes: { id: string; selectedPackId: string | null; previousPackId?: string | null; layer: string; confidence: number; reason: string; at: string; overridden?: boolean }[]; total: number }>(`/work/domain-packs/routes${ticketId ? `?ticketId=${encodeURIComponent(ticketId)}` : ''}`),
  workMemoryLedger: () => request<{ enabled: boolean; flag: string; schema: string; appendOnly: boolean; fts5: boolean; vector: boolean; events: number; notes: number; activeNotes: number; decision: { mode: string; autoApply: boolean; configured: string; note: string }; evalCases: number }>('/work/memory-ledger'),
  workMemoryLedgerEvents: (projectId?: string, includeInactive = false) => request<{ enabled: boolean; events: WorkMemoryLedgerEvent[]; total: number }>(`/work/memory-ledger/events?includeInactive=${includeInactive ? '1' : '0'}${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ''}`),
  workMemoryLedgerAppend: (input: { kind?: string; text: string; projectId?: string; scope?: string; source?: string; expiresAt?: string; tags?: string[]; metadata?: Record<string, unknown> }) => request<{ enabled: boolean; event: WorkMemoryLedgerEvent }>('/work/memory-ledger/events', { method: 'POST', body: JSON.stringify(input) }),
  workMemoryLedgerSearch: (input: { query?: string; vector?: number[]; projectId?: string; limit?: number; includeInactive?: boolean }) => request<{ enabled: boolean; query: string; mode: string; vector: boolean; items: WorkMemoryLedgerSearchHit[] }>('/work/memory-ledger/search', { method: 'POST', body: JSON.stringify(input) }),
  workMemoryLedgerNotes: (projectId?: string, includeInactive = false) => request<{ enabled: boolean; notes: WorkMemoryLedgerNote[]; total: number }>(`/work/memory-ledger/notes?includeInactive=${includeInactive ? '1' : '0'}${projectId ? `&projectId=${encodeURIComponent(projectId)}` : ''}`),
  workMemoryLedgerCurate: (input: { title?: string; body?: string; eventIds: string[]; projectId?: string; scope?: string; expiresAt?: string; supersedes?: string; tags?: string[] }) => request<{ enabled: boolean; note: WorkMemoryLedgerNote }>('/work/memory-ledger/notes', { method: 'POST', body: JSON.stringify(input) }),
  workMemoryLedgerNote: (id: string) => request<{ enabled: boolean; note: WorkMemoryLedgerNote }>(`/work/memory-ledger/notes/${encodeURIComponent(id)}`),
  workMemoryLedgerDeleteNote: (id: string, reason?: string) => request<{ enabled: boolean; deleted: string; note: WorkMemoryLedgerNote }>(`/work/memory-ledger/notes/${encodeURIComponent(id)}/delete`, { method: 'POST', body: JSON.stringify({ reason }) }),
  workMemoryLedgerCorrect: (input: { previousEventId: string; text: string; projectId?: string; expiresAt?: string; source?: string }) => request<{ enabled: boolean; previousEventId: string; event: WorkMemoryLedgerEvent; superseded: boolean; affectedNotes: string[] }>('/work/memory-ledger/correct', { method: 'POST', body: JSON.stringify(input) }),
  workMemoryLedgerRetract: (input: { eventId: string; reason?: string }) => request<{ enabled: boolean; retraction: WorkMemoryLedgerEvent; targetEventId: string; active: boolean; affectedNotes: string[] }>('/work/memory-ledger/retract', { method: 'POST', body: JSON.stringify(input) }),
  workMemoryLedgerErase: (input: { eventIds: string[]; reason?: string }) => request<{ enabled: boolean; erased: string[]; affectedNotes: string[]; mode: string; reason: string }>('/work/memory-ledger/erase', { method: 'POST', body: JSON.stringify(input) }),
  workMemoryLedgerSetVector: (input: { eventId: string; vector: number[] }) => request<{ enabled: boolean; eventId: string; dimensions: number }>('/work/memory-ledger/vectors', { method: 'POST', body: JSON.stringify(input) }),
  workMemoryLedgerSuggestions: (projectId?: string) => request<{ enabled: boolean; mode: string; suggestions: WorkMemoryLedgerSuggestion[] }>(`/work/memory-ledger/suggestions${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`),
  workMemoryLedgerSuggest: (input: { goal: string; suggestion: { text: string } | Record<string, unknown>; projectId?: string }) => request<{ enabled: boolean; mode: string; autoApplied: boolean; suggestion: WorkMemoryLedgerSuggestion }>('/work/memory-ledger/suggestions', { method: 'POST', body: JSON.stringify(input) }),
  workMemoryLedgerAcceptSuggestion: (id: string) => request<{ enabled: boolean; suggestion: WorkMemoryLedgerSuggestion; idempotent: boolean }>(`/work/memory-ledger/suggestions/${encodeURIComponent(id)}/accept`, { method: 'POST', body: '{}' }),
  workMemoryLedgerEvalCases: () => request<{ enabled: boolean; schema: string; cases: WorkMemoryLedgerEvalCase[]; total: number }>('/work/memory-ledger/eval-cases'),
  workSandbox: () => request<WorkSandboxStatus>('/work/sandbox'),
  workSandboxProfiles: () => request<{ enabled: boolean; platform: string; profiles: WorkSandboxProfile[]; networkDefault: string; secretIsolation: boolean }>('/work/sandbox/profiles'),
  workSandboxPlan: (input: { platform?: string; backend?: string; network?: string; allowDomains?: string[]; workspace?: string; writablePaths?: string[]; readOnlyPaths?: string[]; env?: Record<string, string> }) => request<WorkSandboxPlan>('/work/sandbox/plan', { method: 'POST', body: JSON.stringify(input) }),
  workSandboxRoute: (input: { requirement?: WorkSandboxRequirement; fallbackModel?: boolean; nodes?: unknown[] } & WorkSandboxRequirement) => request<WorkSandboxRoute>('/work/sandbox/route', { method: 'POST', body: JSON.stringify(input) }),
  workSandboxNodes: () => request<{ enabled: boolean; nodes: { nodeId: string; lastSeen?: number; capabilities: WorkNodeCapability }[] }>('/work/sandbox/nodes'),
  workEvalBaseline: () => request<{ enabled: boolean; flag: string; schema: string; taskCount: number; categories: Record<string, number>; modes: string[]; defaultBudget: { maxTokens: number; maxUsd: number; maxCalls: number }; invariantCount: number }>('/work/eval-baseline'),
  workEvalBaselineTasks: () => request<{ enabled: boolean; schema: string; tasks: WorkEvalBaselineTask[]; total: number; categories: Record<string, number> }>('/work/eval-baseline/tasks'),
  workEvalBaselineCompare: (input: { runs: WorkEvalBaselineRun[] }) => request<{ enabled: boolean; schema: string; modes: string[]; table: WorkEvalBaselineRow[]; budgetsMatch: boolean; sameBudgetPerTask: boolean; taskCount: number; comparedTasks: string[]; generatedAt: string }>('/work/eval-baseline/compare', { method: 'POST', body: JSON.stringify(input) }),
  workEvalBaselineInvariants: () => request<{ enabled: boolean; schema: string; items: { capability: string; flag: string; testFile: string; evalCase: string; invariant: string }[]; total: number }>('/work/eval-baseline/invariants'),
  workEvalBaselineReleaseGate: (input: { checks?: Record<string, unknown> }) => request<{ enabled: boolean; schema: string; passed: boolean; blockers: string[]; checks: { id: string; label: string; claim?: boolean; static?: boolean; ok: boolean }[]; taskCount: number; invariantCount: number; checkedAt: string }>('/work/eval-baseline/release-gate', { method: 'POST', body: JSON.stringify(input) }),

  // WP26：模型接入引导（LAGENT_MODEL_ACCESS=1 默认关闭；只做回环检测、手动复制片段与显式启动的只读用量网关）
  workModelAccess: () => request<WorkModelAccessStatus>('/work/model-access'),
  workModelAccessTools: () => request<{ enabled: boolean; platform: string; tools: WorkModelAccessTool[]; writesGlobalConfig: boolean; manualCopyOnly: boolean }>('/work/model-access/tools'),
  workModelAccessSnippets: (input: { baseUrl?: string }) => request<{ enabled: boolean; manualCopyOnly: boolean; writesGlobalConfig: boolean; snippets: WorkModelAccessSnippet[] }>('/work/model-access/snippets', { method: 'POST', body: JSON.stringify(input) }),
  workModelAccessTest: (input: { id?: string; url?: string; timeoutMs?: number }) => request<{ enabled: boolean; ok: boolean; url: string; endpoint: string; statusCode: number; latencyMs: number; models: string[]; message: string }>('/work/model-access/test', { method: 'POST', body: JSON.stringify(input) }),
  workModelAccessGatewayStart: (input: { port?: number } = {}) => request<{ enabled: boolean; gateway: WorkUsageGatewayStatus; note: string }>('/work/model-access/gateway/start', { method: 'POST', body: JSON.stringify(input) }),
  workModelAccessGatewayStop: () => request<{ enabled: boolean; gateway: WorkUsageGatewayStatus }>('/work/model-access/gateway/stop', { method: 'POST', body: '{}' }),
  // 内置模型网关：复用「模型与 API」的凭据与配置档，对外提供 OpenAI / Anthropic 兼容端点
  workModelGateway: () => request<WorkModelGatewayState>('/work/model-gateway'),
  workModelGatewayToken: () => request<WorkModelGatewayState>('/work/model-gateway/token', { method: 'POST', body: '{}' }),
  // 账本可选 Git 同步（LAGENT_LEDGER_GIT=1 默认关闭，只写用户显式指定的自管仓库）
  workLedgerGit: () => request<{ enabled: boolean; flag: string; schema: string; relativeFile: string; configuredRepo: boolean; userManagedRepo: boolean; allowForcePush: boolean; includesSecrets: boolean; rowCount: number; generatedAt: string }>('/work/ledger-git'),
  workLedgerGitInspect: (repo?: string) => request<{ enabled: boolean; repo: string; relativeFile: string; repoValid: boolean; hasFile: boolean; rowCount: number; contentHash: string }>('/work/ledger-git/inspect', { method: 'POST', body: JSON.stringify({ repo }) }),
  workLedgerGitSync: (input: { repo?: string; message?: string; commit?: boolean; push?: boolean; dryRun?: boolean }) => request<{ enabled: boolean; dryRun?: boolean; repo: string; relativeFile: string; rows: number; contentHash: string; staged: boolean; changed: boolean; committed: boolean; commitHash?: string; pushed: boolean; note?: string }>('/work/ledger-git/sync', { method: 'POST', body: JSON.stringify(input) }),
  // 小组件目录与布局（LAGENT_WIDGETS=1 默认关闭）
  workWidgets: () => request<{ enabled: boolean; flag: string; schema: string; catalogCount: number; builtinIds: string[]; maxWidgets: number; sizes: string[]; declaredDataOnly: boolean; arbitraryHtmlAllowed: boolean; remoteCodeAllowed: boolean }>('/work/widgets'),
  workWidgetCatalog: () => request<{ enabled: boolean; schema: string; catalog: { id: string; name: string; kind: string; defaultSize: string; description: string; dataSource: string }[]; total: number }>('/work/widgets/catalog'),
  workWidgetLayout: (clientId: string) => request<{ enabled: boolean; clientId: string; widgets: WorkWidgetPlacement[]; total: number }>(`/work/widgets/layout?clientId=${encodeURIComponent(clientId)}`),
  workWidgetSaveLayout: (input: { clientId: string; widgets: WorkWidgetPlacement[] }) => request<{ enabled: boolean; clientId: string; widgets: WorkWidgetPlacement[]; total: number }>('/work/widgets/layout', { method: 'POST', body: JSON.stringify(input) }),
  workWidgetResetLayout: (clientId: string) => request<{ enabled: boolean; clientId: string; widgets: WorkWidgetPlacement[]; total: number; reset: boolean }>(`/work/widgets/layout?clientId=${encodeURIComponent(clientId)}`, { method: 'DELETE' }),
  workWidgetData: (clientId: string) => request<{ enabled: boolean; clientId: string; widgets: (WorkWidgetPlacement & { name: string; kind: string; description: string; available: boolean; data?: unknown; reason?: string })[] }>(`/work/widgets/data?clientId=${encodeURIComponent(clientId)}`),
  // 全局搜索（LAGENT_GLOBAL_SEARCH=1）：跨项目、Bible、参考、技能、交付物、决策与外部会话分组返回；关闭时 enabled:false。
  workGlobalSearch: (q: string, options?: { sources?: string[]; projectId?: string; limit?: number }) => {
    const params = new URLSearchParams({ q });
    if (options?.sources?.length) params.set('sources', options.sources.join(','));
    if (options?.projectId) params.set('projectId', options.projectId);
    if (options?.limit) params.set('limit', String(options.limit));
    return request<WorkGlobalSearchResult>(`/work/search?${params.toString()}`);
  },
  workGlobalSearchRebuild: () => request<{ enabled: boolean; docs: number; builtAt: number; externalIndex: boolean }>('/work/search/rebuild', { method: 'POST', body: '{}' }),
  // 项目参考库：默认关闭（LAGENT_PROJECT_REFERENCES=1）；分析仅在显式点击时把图片交给模型。
  workProjectReferences: (projectId: string) => request<{ enabled: boolean; purposes?: Record<string, string>; references: WorkProjectReference[] }>(`/work/projects/${encodeURIComponent(projectId)}/references`),
  workAddProjectReference: (projectId: string, input: { kind: 'image' | 'video' | 'url' | 'demo'; name?: string; mime?: string; url?: string; purpose?: string; note?: string; steps?: string[]; frames?: { mime: string; name?: string; dataBase64: string }[] }) => request<{ reference: WorkProjectReference }>(`/work/projects/${encodeURIComponent(projectId)}/references`, { method: 'POST', body: JSON.stringify(input) }),
  workUploadProjectReference: (projectId: string, file: File, options: { kind: 'image' | 'video'; purpose?: string; note?: string; name?: string }) => request<{ reference: WorkProjectReference }>(`/work/projects/${encodeURIComponent(projectId)}/references/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Reference-Kind': options.kind, 'X-Reference-Mime': file.type || 'application/octet-stream', 'X-Reference-Name': encodeURIComponent(options.name || file.name), 'X-Reference-Purpose': options.purpose || '', 'X-Reference-Note': encodeURIComponent(options.note || '') },
    body: file
  }, false, 'json', 120000),
  workUpdateProjectReference: (projectId: string, refId: string, patch: { purpose?: string; note?: string; name?: string }) => request<{ reference: WorkProjectReference }>(`/work/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(refId)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  workAnalyzeProjectReference: (projectId: string, refId: string) => request<{ reference: WorkProjectReference }>(`/work/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(refId)}/analyze`, { method: 'POST', body: '{}' }, false, 'json', 90000),
  workDeleteProjectReference: (projectId: string, refId: string) => request<{ id: string }>(`/work/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(refId)}`, { method: 'DELETE' }),
  workProjectReferenceContentUrl: (projectId: string, refId: string) => `/api/work/projects/${encodeURIComponent(projectId)}/references/${encodeURIComponent(refId)}/content`,
  workProjectBible: (projectId: string) => request<{ bible: WorkProjectBible }>(`/work/projects/${encodeURIComponent(projectId)}/bible`),
  workSaveProjectBible: (projectId: string, doc: WorkBibleDoc, note?: string) => request<{ bible: WorkProjectBible }>(`/work/projects/${encodeURIComponent(projectId)}/bible`, { method: 'PUT', body: JSON.stringify({ doc, note }) }),
  workProjectBibleMarkdown: (projectId: string) => request<{ filename: string; markdown: string }>(`/work/projects/${encodeURIComponent(projectId)}/bible/markdown`),
  workProjectBibleHistory: (projectId: string) => request<{ enabled: boolean; versions: WorkBibleVersion[] }>(`/work/projects/${encodeURIComponent(projectId)}/bible/history`),
  workRestoreProjectBible: (projectId: string, versionId: string) => request<{ bible: WorkProjectBible }>(`/work/projects/${encodeURIComponent(projectId)}/bible/restore`, { method: 'POST', body: JSON.stringify({ versionId }) }),
  workProjectBibleSuggestions: (projectId: string) => request<{ enabled: boolean; suggestions: WorkBibleSuggestion[] }>(`/work/projects/${encodeURIComponent(projectId)}/bible/suggestions`),
  workAcceptProjectBibleSuggestions: (projectId: string, ids: string[]) => request<{ bible: WorkProjectBible & { accepted: number } }>(`/work/projects/${encodeURIComponent(projectId)}/bible/suggestions/accept`, { method: 'POST', body: JSON.stringify({ ids }) }),
  // 技能与插件中心。
  workSkills: () => request<{ skills: WorkSkill[]; catalog: WorkSkillCatalogEntry[] }>('/work/skills'),
  // 预览要克隆 GitHub 仓库，30 秒容易超时；安装/更新同理。
  workSkillPreview: (input: { catalogId?: string; source?: unknown; url?: string; repo?: string; path?: string; ref?: string }) => request<WorkSkillPreview>('/work/skills/preview', { method: 'POST', body: JSON.stringify(input) }, false, 'json', 180000),
  workSkillInstall: (input: { token: string; name?: string; scope: WorkSkillScope; projectId?: string; commit?: string; digest?: string; confirmed?: boolean; onConflict?: 'overwrite' | 'rename' }) => request<{ skill: WorkSkill; backup: string }>('/work/skills/install', { method: 'POST', body: JSON.stringify(input) }, false, 'json', 120000),
  workSkillUpdate: (id: string) => request<{ skill: WorkSkill; backup: string }>(`/work/skills/${encodeURIComponent(id)}/update`, { method: 'POST', body: '{}' }, false, 'json', 180000),
  workSkillEnable: (id: string) => request<{ skill: WorkSkill }>(`/work/skills/${encodeURIComponent(id)}/enable`, { method: 'POST', body: '{}' }),
  workSkillDisable: (id: string) => request<{ skill: WorkSkill }>(`/work/skills/${encodeURIComponent(id)}/disable`, { method: 'POST', body: '{}' }),
  workSkillRemove: (id: string) => request<{ id: string; removed: boolean; backup: string }>(`/work/skills/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workPlugins: (refresh = false) => request<WorkPlugins>(`/work/plugins${refresh ? '?refresh=1' : ''}`),
  workPluginDetails: (name: string) => request<{ name: string; text: string }>('/work/plugins/preview', { method: 'POST', body: JSON.stringify({ name }) }),
  workPluginAddMarketplace: (source: string, scope: 'user' | 'project' | 'local' = 'user') => request<{ marketplace: unknown; raw: string }>('/work/plugins/marketplaces', { method: 'POST', body: JSON.stringify({ source, scope }) }),
  workPluginRemoveMarketplace: (name: string) => request<{ ok: boolean; name: string }>(`/work/plugins/marketplaces/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  workPluginInstall: (name: string, options?: { marketplace?: string; scope?: 'user' | 'project' | 'local'; acceptCommand?: string }) => request<{ plugin: unknown; raw: string }>('/work/plugins/install', { method: 'POST', body: JSON.stringify({ name, ...(options?.marketplace ? { marketplace: options.marketplace } : {}), ...(options?.scope ? { scope: options.scope } : {}), ...(options?.acceptCommand ? { acceptCommand: options.acceptCommand } : {}) }) }, false, 'json', 180000),
  workPluginEnable: (name: string, scope?: 'user' | 'project' | 'local') => request<{ plugin: unknown }>(`/work/plugins/${encodeURIComponent(name)}/enable`, { method: 'POST', body: JSON.stringify({ ...(scope ? { scope } : {}) }) }),
  workPluginDisable: (name: string, scope?: 'user' | 'project' | 'local') => request<{ plugin: unknown }>(`/work/plugins/${encodeURIComponent(name)}/disable`, { method: 'POST', body: JSON.stringify({ ...(scope ? { scope } : {}) }) }),
  workPluginUpdate: (name: string) => request<{ plugin: unknown }>(`/work/plugins/${encodeURIComponent(name)}/update`, { method: 'POST', body: '{}' }),
  workPluginUninstall: (name: string) => request<{ ok: boolean; plugin: unknown }>(`/work/plugins/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  // 自建插件市场。
  workMarketCatalog: (q = '') => request<WorkMarketCatalog>(`/market/plugins${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`),
  workMarketPlugin: (name: string) => request<{ plugin: WorkMarketPlugin }>(`/market/plugins/${encodeURIComponent(name)}`),
  workMarketInstalled: () => request<{ plugins: WorkInstalledPlugin[] }>('/work/market/installed'),
  workMarketInstall: (input: { name: string; version?: string; scope: WorkSkillScope; projectId?: string; onConflict?: 'overwrite'; confirmChange?: boolean }) => request<{ plugin: WorkInstalledPlugin; warnings?: string[] }>('/work/market/install', { method: 'POST', body: JSON.stringify(input) }, false, 'json', 180000),
  workMarketEnable: (id: string) => request<{ plugin: WorkInstalledPlugin }>(`/work/market/${encodeURIComponent(id)}/enable`, { method: 'POST', body: '{}' }),
  workMarketDisable: (id: string) => request<{ plugin: WorkInstalledPlugin }>(`/work/market/${encodeURIComponent(id)}/disable`, { method: 'POST', body: '{}' }),
  workMarketUpdate: (id: string, confirmChange = false) => request<{ plugin: WorkInstalledPlugin; warnings?: string[] }>(`/work/market/${encodeURIComponent(id)}/update`, { method: 'POST', body: JSON.stringify({ confirmChange }) }, false, 'json', 180000),
  workMarketSetMcp: (id: string, enabled: boolean) => request<{ plugin: WorkInstalledPlugin }>(`/work/market/${encodeURIComponent(id)}/mcp`, { method: 'POST', body: JSON.stringify({ enabled }) }),
  workMarketUninstall: (id: string) => request<{ id: string; removed: boolean; backup: string }>(`/work/market/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workCommands: (projectId?: string) => request<{ commands: WorkCommand[] }>(`/work/commands${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`),
  workDeleteAttachment: (id: string) => request<{ ok: boolean; id: string }>(`/work/attachments/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workCommandPalette: (projectId?: string, taskId?: string) => {
    const params = new URLSearchParams();
    if (projectId) params.set('projectId', projectId);
    if (taskId) params.set('taskId', taskId);
    return request<WorkCommandPalette>(`/work/command-palette${params.toString() ? `?${params.toString()}` : ''}`);
  },
  // 例行任务：默认只生成待批准工单。
  workRoutines: () => request<{ routines: WorkRoutine[]; kinds: string[] }>('/work/routines'),
  workSaveRoutine: (input: Partial<WorkRoutine> & { projectId: string; executorId: string; name: string; kind: string }) => request<{ routine: WorkRoutine; webhookToken?: string }>('/work/routines', { method: 'POST', body: JSON.stringify(input) }),
  workUpdateRoutine: (id: string, input: Partial<WorkRoutine> & { rotateWebhook?: boolean }) => request<{ routine: WorkRoutine; webhookToken?: string }>(`/work/routines/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
  workDeleteRoutine: (id: string) => request<{ ok: boolean; id: string }>(`/work/routines/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workRunRoutine: (id: string) => request<{ text: string; tickets: WorkTicket[]; autoApproved?: boolean }>(`/work/routines/${encodeURIComponent(id)}/run`, { method: 'POST', body: '{}' }),
  workTeamRooms: (projectId: string) => request<{ rooms: WorkTeamRoom[] }>(`/work/projects/${encodeURIComponent(projectId)}/rooms`),
  workCreateTeamRoom: (projectId: string, input: { planId?: string; title?: string; goal?: string; members?: string[]; lead?: string }) => request<{ room: WorkTeamRoom }>(`/work/projects/${encodeURIComponent(projectId)}/rooms`, { method: 'POST', body: JSON.stringify(input) }),
  workTeamRoom: (id: string) => request<{ room: WorkTeamRoom }>(`/work/rooms/${encodeURIComponent(id)}`),
  workDeleteTeamRoom: (id: string) => request<{ ok: boolean; id: string }>(`/work/rooms/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workPostTeamRoomMessage: (id: string, input: { text: string; agent?: string; kind?: string }) => request<{ room: WorkTeamRoom; message: WorkRoomMessage }>(`/work/rooms/${encodeURIComponent(id)}/messages`, { method: 'POST', body: JSON.stringify(input) }),
  workClaimTeamRoomTicket: (id: string, input: { ticketId: string; member: string }) => request<{ room: WorkTeamRoom }>(`/work/rooms/${encodeURIComponent(id)}/claims`, { method: 'POST', body: JSON.stringify(input) }),
  workMcpServers: () => request<{ servers: WorkMcpServer[]; projectConfig: boolean }>('/work/mcp/servers'),
  workMcpResources: (server: string) => request<{ resources: WorkMcpResource[] }>(`/work/mcp/resources?server=${encodeURIComponent(server)}`),
  workReadMcpResource: (server: string, uri: string) => request<{ resource: WorkMcpResourceRead }>(`/work/mcp/resources/read?server=${encodeURIComponent(server)}&uri=${encodeURIComponent(uri)}`),
  addWorkMcpServer: (input: { name: string; transport?: 'stdio' | 'http'; command?: string; args?: string[]; url?: string; headers?: Record<string, string>; env?: Record<string, string>; toolsMode?: 'all' | 'list' | 'none'; tools?: string[]; approval?: 'never' | 'always'; networkAllowlist?: string[]; enabled?: boolean; confirmChange?: boolean }) => request<{ server: WorkMcpServer }>('/work/mcp/servers', { method: 'POST', body: JSON.stringify(input) }),
  removeWorkMcpServer: (id: string) => request<{ ok: boolean; id: string }>(`/work/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testWorkMcpServer: (input: { name: string; transport?: 'stdio' | 'http'; command?: string; args?: string[]; url?: string; headers?: Record<string, string>; env?: Record<string, string> }) => request<{ ok: boolean; tools?: number; schemas?: string[]; toolNames?: string[]; servers?: { id: string; ok: boolean; error?: string; tools?: number }[]; message?: string; error?: string }>('/work/mcp/test', { method: 'POST', body: JSON.stringify(input) }),
  workImConfig: () => request<WorkImConfig>('/work/im/config'),
  saveWorkImChannel: (input: { id?: string; name: string; kind: WorkImChannel['kind']; webhookUrl?: string; events?: string[]; enabled?: boolean; baseUrl?: string }) => request<{ channel: WorkImChannel }>(input.id ? `/work/im/channels/${encodeURIComponent(input.id)}` : '/work/im/channels', { method: input.id ? 'PATCH' : 'POST', body: JSON.stringify(input) }),
  deleteWorkImChannel: (id: string) => request<{ ok: boolean; id: string }>(`/work/im/channels/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testWorkImChannel: (id: string) => request<{ ok: boolean; status: number }>(`/work/im/channels/${encodeURIComponent(id)}/test`, { method: 'POST', body: '{}' }),
  startWorkLive: (input: { handle: number; process?: string; title?: string; ticketId?: string }) => request<{ session: WorkLiveSession }>('/work/live', { method: 'POST', body: JSON.stringify(input) }),
  workLiveSession: (id: string) => request<{ session: WorkLiveSession }>(`/work/live/${encodeURIComponent(id)}`),
  workLiveFrame: (id: string) => request<{ frame: WorkLiveFrame }>(`/work/live/${encodeURIComponent(id)}/frame`),
  pauseWorkLive: (id: string, reason?: string) => request<{ session: WorkLiveSession }>(`/work/live/${encodeURIComponent(id)}/pause`, { method: 'POST', body: JSON.stringify({ reason }) }),
  resumeWorkLive: (id: string) => request<{ session: WorkLiveSession }>(`/work/live/${encodeURIComponent(id)}/resume`, { method: 'POST', body: '{}' }),
  takeoverWorkLive: (id: string) => request<{ session: WorkLiveSession }>(`/work/live/${encodeURIComponent(id)}/takeover`, { method: 'POST', body: '{}' }),
  stopWorkLive: (id: string) => request<{ ok: boolean; id: string }>(`/work/live/${encodeURIComponent(id)}/stop`, { method: 'POST', body: '{}' }),
  workCreateMcpToken: (input: { name: string; projectId?: string; readOnly?: boolean; tools?: string[]; budgetTokens?: number; maxCalls?: number; maxConcurrency?: number; ttlDays?: number }) => request<{ endpoint: string; token: string; record: WorkMcpToken }>('/mcp/tokens', { method: 'POST', body: JSON.stringify(input) }),
  workRevokeMcpToken: (id: string) => request<{ token: WorkMcpToken }>(`/mcp/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workReviewTeam: (id: string, nodeId: string, decision: 'accept' | 'reject') => request<{ team: WorkTeam }>(`/work/tickets/${encodeURIComponent(id)}/team/${encodeURIComponent(nodeId)}/review`, { method: 'POST', body: JSON.stringify({ decision }) }),
  workDecideProposal: (id: string, nodeId: string, proposalId: string, decision: 'accept' | 'reject') => request<{ team: WorkTeam }>(`/work/tickets/${encodeURIComponent(id)}/team/${encodeURIComponent(nodeId)}/proposals/${encodeURIComponent(proposalId)}`, { method: 'POST', body: JSON.stringify({ decision }) }),
  workAgentRoster: () => request<{ agents: WorkRosterEntry[] }>('/work/agents/roster'),
  workTeamTemplates: (projectId?: string) => request<{ templates: WorkTeamTemplate[] }>(`/work/team-templates${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''}`),
  workSaveTeamTemplate: (input: Omit<Partial<WorkTeamTemplate>, 'createdAt' | 'updatedAt'> & { name: string; roles: WorkTeamTemplate['roles'] }) => request<{ template: WorkTeamTemplate }>('/work/team-templates', { method: 'POST', body: JSON.stringify(input) }),
  workDeleteTeamTemplate: (id: string) => request<{ id: string }>(`/work/team-templates/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  workPolicy: () => request<{ policy: WorkPolicy }>('/work/policy'),
  workWindows: () => request<{ windows: { id: string; handle: number; pid: number; process: string; title: string }[] }>('/work/windows'),
  workProviders: (refresh = false) => request<{ providers: { id: string; name: string; kind?: string; executorId?: string | null; command: string | null; installed: boolean; running?: boolean; discovered?: boolean; version: string | null; status: string; message: string; vendor?: string; region?: string; category?: string; description?: string; configPaths?: string[]; instructionFiles?: string[]; evidence?: { kind: string; path?: string; target?: string }[]; sessionSupport?: { list: boolean; messages: boolean; resume: boolean; usage: boolean }; auth: { loggedIn: boolean | null; method: string | null; message: string } }[] }>(`/work/providers${refresh ? '?refresh=1' : ''}`),
  workProjectLinks: () => request<{ enabled: boolean; generatedAt: string; groups: WorkProjectLinkGroup[]; byProject: Record<string, WorkProjectLinkGroup>; sessions: WorkProjectLinkSession[] }>('/work/projects/links'),
  workImportExternalProject: (input: { path: string; name?: string }) => request<{ project: WorkProject; created: boolean }>('/work/projects/import-external', { method: 'POST', body: JSON.stringify(input) }),
  workSetExternalLink: (projectId: string, sessionId: string, linked: boolean) => request<{ link: { id: string; projectId: string; linked: boolean } }>(`/work/projects/${encodeURIComponent(projectId)}/external-links`, { method: 'POST', body: JSON.stringify({ sessionId, linked }) }),
  workRestoreExternalLink: (projectId: string, sessionId: string) => request<{ id: string }>(`/work/projects/${encodeURIComponent(projectId)}/external-links/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }),
  workExternalSessions: (params: { agent?: string; project?: string; status?: string; archived?: string; q?: string; limit?: number; offset?: number } = {}) => {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value != null && value !== '').map(([key, value]) => [key, String(value)])).toString();
    return request<{ enabled: boolean; total: number; generatedAt: string; sessions: WorkExternalSession[]; archivedTotal?: number; archiveFilter?: string }>(`/work/external-sessions${query ? `?${query}` : ''}`);
  },
  workExternalSession: (id: string) => request<{ session: WorkExternalSession }>(`/work/external-sessions/${encodeURIComponent(id)}`),
  workExternalSessionMessages: (id: string, limit = 200) => request<{ session: WorkExternalSession; messages: WorkExternalMessage[]; total: number; truncated: boolean }>(`/work/external-sessions/${encodeURIComponent(id)}/messages?limit=${limit}`),
  // WP5/WP6 遗留操作（LAGENT_SESSION_ACTIONS=1）：归档、在本机打开目录/终端、新建任务并引用、项目默认执行器/规则同步开关。
  workSessionActions: () => request<WorkSessionActionsStatus>('/work/session-actions'),
  workSessionArchive: (sessionId: string, archived = true) => request<{ sessionId: string; archived: boolean; archivedAt: string | null }>('/work/session-actions/archive', { method: 'POST', body: JSON.stringify({ sessionId, archived }) }),
  workSessionLocation: (input: { sessionId?: string; projectId?: string; target?: 'directory' | 'terminal' }) => request<WorkSessionLocation>('/work/session-actions/open-location', { method: 'POST', body: JSON.stringify(input) }),
  workSessionNewTask: (input: { sessionId: string; projectId?: string; text?: string; title?: string; executorId?: string }) => request<WorkExternalSessionTaskResult>('/work/session-actions/new-task', { method: 'POST', body: JSON.stringify(input) }),
  workSessionHandoff: (input: { sessionId: string; targetExecutorId?: string; projectId?: string; title?: string; preview?: boolean; confirm?: boolean; clientRequestId?: string }) => request<WorkSessionHandoffPreview | WorkSessionHandoffResult>('/work/session-actions/handoff', { method: 'POST', body: JSON.stringify(input) }),
  workProjectSessionSettings: (projectId: string) => request<{ enabled: boolean; remote?: boolean; projectId: string; defaultExecutorId: string; rulesSyncEnabled: boolean; updatedAt: string | null; options?: string[]; defaults?: { defaultExecutorId: string; rulesSyncEnabled: boolean } }>(`/work/projects/${encodeURIComponent(projectId)}/session-settings`),
  workUpdateProjectSessionSettings: (projectId: string, input: { defaultExecutorId?: string; rulesSyncEnabled?: boolean }) => request<{ enabled: boolean; projectId: string; defaultExecutorId: string; rulesSyncEnabled: boolean; updatedAt: string | null; options?: string[] }>(`/work/projects/${encodeURIComponent(projectId)}/session-settings`, { method: 'PUT', body: JSON.stringify(input) }),
  // 外部会话续聊（LAGENT_EXTERNAL_CHAT=1，仅本机节点）：逐会话显式开启，关闭即杀进程。
  workExternalChat: () => request<{ enabled: boolean; agents: { id: string; label: string; protocol: string }[]; chats: WorkExternalChat[]; idleMs: number; silenceMs: number }>('/work/external-chat'),
  workExternalChatOpen: (input: { agent: string; projectPath: string; sessionId?: string; permission?: 'read-only' | 'edit'; model?: string; title?: string }) => request<{ chat: WorkExternalChat; reused: boolean }>('/work/external-chat/sessions', { method: 'POST', body: JSON.stringify(input) }),
  workExternalChatMessages: (chatId: string) => request<{ chat: WorkExternalChat; messages: WorkExternalChatMessage[] }>(`/work/external-chat/sessions/${encodeURIComponent(chatId)}`),
  workExternalChatSend: (chatId: string, text: string) => request<{ accepted: boolean; chat: WorkExternalChat }>(`/work/external-chat/sessions/${encodeURIComponent(chatId)}/messages`, { method: 'POST', body: JSON.stringify({ text }) }),
  workExternalChatModel: (chatId: string, model: string) => request<{ chat: WorkExternalChat }>(`/work/external-chat/sessions/${encodeURIComponent(chatId)}/model`, { method: 'POST', body: JSON.stringify({ model }) }),
  workExternalChatStop: (chatId: string) => request<{ stopped: boolean; chat: WorkExternalChat }>(`/work/external-chat/sessions/${encodeURIComponent(chatId)}/stop`, { method: 'POST', body: '{}' }),
  workExternalChatClose: (chatId: string) => request<{ closed: boolean }>(`/work/external-chat/sessions/${encodeURIComponent(chatId)}`, { method: 'DELETE' }),
  mcpToken: () => request<{ endpoint: string; token: string; deviceId: string; expiresAt: string }>('/mcp/token', { method: 'POST', body: '{}' }),  readWorkWindow: (id: string) => request<{ text: string }>(`/work/windows/${encodeURIComponent(id)}/text`),
  sendWorkWindow: (id: string, text: string, submit: boolean) => request<{ ok: boolean; process: string; submitted: boolean }>(`/work/windows/${encodeURIComponent(id)}/send`, { method: 'POST', body: JSON.stringify({ text, submit }) }),
  createWorkPlan: (goal: string, steps: { executorId: string; text: string; executorInput?: unknown; dependsOn?: number[]; scope?: string[]; verify?: WorkVerifySpec; contract?: WorkTaskContract }[], clientRequestId?: string, autoRun = false, projectChatId?: string, suggestionId?: string, projectId?: string) => request<{ plan: WorkPlan }>('/work/plans', { method: 'POST', body: JSON.stringify({ goal, steps, autoRun, ...(clientRequestId ? { clientRequestId } : {}), ...(projectChatId ? { projectChatId } : {}), ...(suggestionId ? { suggestionId } : {}), ...(projectId ? { projectId } : {}) }) }),
  suggestWorkPlan: (goal: string, executors: string[], projectChatId?: string, projectId?: string) => request<{ steps: { executorId: string; text: string; reason?: string; dependsOn?: number[]; scope?: string[]; executorInput?: { handle?: number; process?: string; title?: string }; verify?: WorkVerifySpec; contract?: WorkTaskContract }[]; analysis?: WorkTaskAnalysis; routing?: WorkRouting; suggestionId?: string; autoDecision?: { mode?: string; decision?: string; applied?: boolean; reason?: string; ruleId?: string; type?: string; action?: string; from?: string | null; confidence?: number; ruleConfidence?: number; risk?: string; stepIndex?: number; changed?: boolean; evidence?: string[]; successStreak?: number; dailyCount?: number; minStreak?: number; dailyLimit?: number; minConfidence?: number } }>('/work/plans/suggest', { method: 'POST', body: JSON.stringify({ goal, executors, ...(projectChatId ? { projectChatId } : {}), ...(projectId ? { projectId } : {}) }) }),
  workPlans: (query: { projectId?: string; status?: string; limit?: number; cursor?: string } = {}) => { const params = new URLSearchParams(); if (query.projectId) params.set('projectId', query.projectId); if (query.status) params.set('status', query.status); if (query.limit) params.set('limit', String(query.limit)); if (query.cursor) params.set('cursor', query.cursor); const search = params.toString(); return request<{ plans: WorkPlan[] }>('/work/plans' + (search ? '?' + search : '')); },
  workPlan: (id: string) => request<{ plan: WorkPlan; tickets?: WorkTicket[] }>(`/work/plans/${encodeURIComponent(id)}`),
  workPlanSheet: (id: string) => request<{ plan: WorkPlan; rows: { index: number; title: string; executorId: string; executorName: string; status: string; ticketId: string; summary: string; verify?: WorkVerifySpec | null; acceptance?: WorkAcceptance | null; files: string[]; tokens: number; cost: number }[]; brief: WorkProjectBrief | null; markdown: string }>(`/work/plans/${encodeURIComponent(id)}/sheet`),
  // 团体协作：内置模型 Agent 先理解拆解，再分派给所选外部 Agent，最后由它收拢结果。
  workSuggestPrompts: (input: { goal: string; agentIds?: string[]; projectId?: string; projectChatId?: string }) => request<{ prompts: WorkPromptOption[]; source: 'model' | 'local'; model?: { provider: string; model: string }; modelError?: string }>('/work/prompts', { method: 'POST', body: JSON.stringify(input) }),
  workCollaborate: (goal: string, agentIds: string[], options?: { projectId?: string; projectChatId?: string; profileId?: string; models?: Record<string, string>; autoRun?: boolean }) => request<{ plan: WorkPlan; steps: WorkPlanStep[]; analysis?: WorkTaskAnalysis | null; mainChatId?: string | null; conversationId?: string | null }>('/work/collaborate', { method: 'POST', body: JSON.stringify({ goal, agentIds, ...(options?.projectChatId ? { projectChatId: options.projectChatId } : {}), ...(!options?.projectChatId && options?.projectId ? { projectId: options.projectId } : {}), ...(options?.profileId ? { profileId: options.profileId } : {}), ...(options?.models && Object.keys(options.models).length ? { models: options.models } : {}), ...(options?.autoRun ? { autoRun: true } : {}) }) }),
  modelHub: () => request<{ profiles: { id: string; name: string; model: string; credentialId?: string; poolId?: string; unavailable?: boolean; capabilities?: { efforts: string[]; tools?: boolean; reason?: string } }[]; credentials?: { id: string; name: string; provider: string; baseUrl: string; protocol: string; hasKey: boolean; keyHint: string; version: number }[]; pools?: { id: string; name: string; provider?: string }[]; workflow: { defaultProfileId: string | null }; vault?: { enabled: boolean; available: boolean; reason?: string } }>('/model-hub'),
  cancelWorkPlan: (id: string) => request<{ plan: WorkPlan }>(`/work/plans/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: '{}' }),
  replanWorkPlan: (id: string, reason?: string) => request<{ plan: WorkPlan; previousPlanId: string }>(`/work/plans/${encodeURIComponent(id)}/replan`, { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) }),
  mobilePair: () => request<{ code: string; expiresAt: string }>('/mobile/pair', { method: 'POST', body: '{}' }),
  mobileDevices: () => request<{ devices: { id: string; name: string; createdAt: string; expiresAt: string }[] }>('/mobile/devices'),
  revokeMobileDevice: (id: string) => request<{ ok: boolean }>(`/mobile/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  updateWorkPolicy: (policy: WorkPolicy) => request<{ policy: WorkPolicy }>('/work/policy', { method: 'PUT', body: JSON.stringify(policy) }),
  modelUsage: (days: number | 'all') => request<ModelUsageReport>("/model-usage?days=" + days),
  readShare: (token: string) => request<{ report: PublicReport }>('/public/shares/read', { method: 'POST', body: JSON.stringify({ token }), referrerPolicy: 'no-referrer', cache: 'no-store' }, true),
  visitShare: (token: string, visitorToken: string) => request<{ ok: boolean }>('/public/shares/visit', { method: 'POST', body: JSON.stringify({ token, visitorToken }), referrerPolicy: 'no-referrer', cache: 'no-store' }, true),
  runtime: () => request<Runtime>('/runtime', {}, true),
  session: () => request<{ user: User | null }>('/auth/session', {}, true),
  me: () => request<{ user: User; phoneRequired: boolean }>('/auth/me', {}, true),
  register: (input: { username?: string; displayName?: string; password?: string; phone?: string; code?: string; rememberDevice?: boolean; shareToken?: string; visitorToken?: string }) => request<{ user: User }>('/auth/register', { method: 'POST', body: JSON.stringify(input) }, true),
  login: (input: { username?: string; password?: string; phone?: string; code?: string; rememberDevice?: boolean }) => request<{ user: User }>('/auth/login', { method: 'POST', body: JSON.stringify(input) }, true),
  sendSms: (input: { phone?: string; username?: string; purpose: 'register' | 'login' | 'bind' | 'change' | 'reset'; captchaToken?: string }) => request<{ ok: boolean; message: string; expiresIn: number; retryAfter: number; devCode?: string }>('/auth/sms/send', { method: 'POST', body: JSON.stringify(input) }, true),
  bindPhone: (input: { phone: string; code: string }) => request<{ user: User; phoneRequired: boolean }>('/auth/phone/bind', { method: 'POST', body: JSON.stringify(input) }, true),
  changePhone: (input: { oldCode: string; newPhone: string; newCode: string }) => request<{ user: User }>('/auth/phone/change', { method: 'POST', body: JSON.stringify(input) }, true),
  revokeDevices: (input: { code?: string } = {}) => request<{ ok: boolean; sessions: number; devices: number }>('/auth/devices/revoke-all', { method: 'POST', body: JSON.stringify(input) }, true),
  logout: () => request<{ ok: boolean }>('/auth/logout', { method: 'POST', body: '{}' }, true),
  changePassword: (input: { currentPassword: string; newPassword: string; code?: string }) => request<{ ok: boolean }>('/auth/change-password', { method: 'POST', body: JSON.stringify(input) }, true),
  bootstrap: (signal?: AbortSignal) => request<Bootstrap>('/bootstrap', { signal }),
  health: (signal?: AbortSignal) => request<{ ok: boolean }>('/health', { signal }),
  settings: (input: Partial<Settings> & { apiKey?: string; clearKey?: boolean }) => request<{ settings: Settings }>('/settings', { method: 'PUT', body: JSON.stringify(input) }),
  getSettings: () => request<{ settings: Settings }>('/settings'),
  testSettings: () => request<{ ok: boolean; message: string }>('/settings/test', { method: 'POST', body: '{}' }),
  models: (input: { baseUrl: string; apiKey?: string }, signal?: AbortSignal) => request<ModelCatalog>('/settings/models', { method: 'POST', body: JSON.stringify(input), signal }),
};

export interface WorkExternalSession {
  id: string;
  agentId: string;
  agentName: string;
  source: 'jsonl' | 'sqlite';
  sourcePath: string;
  nativeId: string;
  projectPath: string;
  projectName: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  status: 'running' | 'idle' | 'ended';
  phase: string;
  model: string;
  messageCount: number;
  lastMessagePreview: string;
  tokens: { in: number; out: number; cacheRead: number; cacheWrite: number; total: number };
  capabilities: { messages: boolean; resume: boolean; modelSwitch: boolean };
  progress: { phase: string; lastActivityAt: string; signals: string[] };
  explicit?: boolean;
  archived?: boolean;
}

export interface WorkExternalMessage {
  role: 'user' | 'assistant' | 'tool';
  kind: 'text' | 'thinking' | 'tool' | 'result';
  text: string;
  ts?: string;
  toolName?: string;
}
export interface WorkExternalChat {
  chatId: string;
  agent: string;
  sessionId: string;
  draftSession: boolean;
  projectPath: string;
  permission: 'read-only' | 'edit';
  model: string;
  title: string;
  status: 'starting' | 'running' | 'idle' | 'exited';
  createdAt: number;
  lastUsedAt: number;
  pid: number | null;
  lastError?: string;
  pendingPermission?: string;
  models?: { id: string; label: string }[];
}
export interface WorkExternalChatMessage { id: string; role: 'user' | 'assistant'; text: string; at: number }
export interface WorkExternalChatEvent {
  chatId: string;
  type: 'started' | 'user' | 'session' | 'delta' | 'message' | 'done' | 'error' | 'permission' | 'tool' | 'models' | 'model' | 'stopped' | 'closed' | 'exit';
  text?: string;
  thinking?: boolean;
  message?: string;
  sessionId?: string;
  model?: string;
  title?: string;
  reason?: string;
  models?: { id: string; label: string }[];
  usage?: { input_tokens?: number; output_tokens?: number } | null;
  at?: number;
}

export interface WorkProjectLinkSession {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  projectPath: string;
  status: string;
  updatedAt: string;
}

export interface WorkProjectLinkGroup {
  key: string;
  projectId: string | null;
  name: string;
  path: string;
  gitRoot: string;
  isGit: boolean;
  remote: boolean;
  nodeId: string;
  sessionCount: number;
  runningCount: number;
  lastActivityAt: string;
  latestTitle: string;
  latestPreview: string;
  tokens: { in: number; out: number; cacheRead: number; cacheWrite: number; total: number };
  agents: { agentId: string; agentName: string; count: number; runningCount: number; lastActivityAt: string; tokens: { in: number; out: number; cacheRead: number; cacheWrite: number; total: number } }[];
  sessions: WorkExternalSession[];
}

export type WorkBibleGlossaryItem = { term: string; meaning: string };
export type WorkBibleReference = { title: string; note: string };
export type WorkBibleDecision = { text: string; at?: string };
export type WorkBibleMilestone = { title: string; status: 'todo' | 'doing' | 'done'; note?: string };
export type WorkBibleDoc = {
  goal: string;
  rules: string[];
  style: string[];
  glossary: WorkBibleGlossaryItem[];
  references: WorkBibleReference[];
  decisions: WorkBibleDecision[];
  prohibitions: string[];
  verifyCommands: string[];
  milestones: WorkBibleMilestone[];
  notes: string;
};
export type WorkProjectBible = {
  enabled: boolean;
  projectId: string;
  projectName?: string;
  version: number;
  updatedAt: string | null;
  source?: string;
  restoredFrom?: string;
  doc: WorkBibleDoc | null;
  markdown: string;
};
export type WorkBibleVersion = {
  id: string;
  version: number;
  createdAt: string;
  source: string;
  note: string;
  restoredFrom?: string;
  counts: Record<string, number | boolean>;
};
export type WorkBibleSuggestion = { id: string; section: string; value: string; reason: string };

export type WorkProjectReference = {
  id: string;
  projectId: string;
  kind: 'image' | 'video' | 'url' | 'demo';
  name: string;
  mime: string;
  size: number;
  url: string;
  purpose: string;
  purposeLabel: string;
  note: string;
  source: string;
  promptCard: { prompt: string; purpose: string; analyzedAt: string; model: string; provider: string } | null;
  demo?: { steps: string[]; frameCount: number };
  hasFile: boolean;
  createdAt: string;
  updatedAt: string;
};

export type WorkIdeaDraft = {
  goal: string;
  constraints: string[];
  prohibitions: string[];
  verifyCommands: string[];
  priority: 'low' | 'normal' | 'high';
  notes: string;
};
export type WorkProjectIdea = {
  id: string;
  projectId: string;
  text: string;
  source: 'text' | 'voice' | 'external';
  status: 'inbox' | 'draft' | 'confirmed' | 'dispatched' | 'merged';
  references: string[];
  draft: WorkIdeaDraft | null;
  compiledAt: string | null;
  compiledBy: string;
  ticketId: string;
  mergedInto: string;
  createdAt: string;
  updatedAt: string;
};
export type WorkCapturedSkill = {
  id: string;
  slug: string;
  name: string;
  description: string;
  body: string;
  version: number;
  status: 'draft' | 'enabled' | 'disabled';
  scope: 'project' | 'global';
  projectId: string | null;
  createdBy: string;
  capturedFromTicketId: string;
  createdAt: string;
  updatedAt: string;
  rollbackFrom?: string;
};
export type WorkCapturedSkillTemplate = { id: string; slug: string; name: string; description: string };
export type WorkCapturedSkillVersion = { id: string; version: number; status: string; name: string; description: string; createdAt: string; rollbackFrom: string };
export type WorkTuneParam = {
  name: string;
  label?: string;
  description?: string;
  type: 'slider' | 'number' | 'color' | 'select' | 'toggle';
  file: string;
  key: string;
  options?: string[];
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  default?: unknown;
  value?: unknown;
};
export type WorkProjectTunes = {
  enabled: boolean;
  schemaPath?: string;
  title: string;
  previewUrl?: string;
  params: WorkTuneParam[];
  values: Record<string, unknown>;
  historyCount: number;
};
export type WorkTuneHistoryEntry = { id: string; at: string; changes: { param: string; file: string; from?: unknown; to: unknown }[]; undoneAt: string | null };
export type WorkSearchResultItem = {
  id: string;
  source: 'external' | 'projects' | 'bible' | 'references' | 'skills' | 'deliverables' | 'decisions';
  title: string;
  snippet: string;
  highlights: [number, number][];
  url: string;
  meta: string;
  projectId: string;
  projectName: string;
  score: number;
};
export type WorkSearchGroup = { source: WorkSearchResultItem['source']; label: string; items: WorkSearchResultItem[] };
export type WorkGlobalSearchResult = { enabled: boolean; query: string; groups: WorkSearchGroup[]; total: number; externalIndex?: boolean; builtAt?: number };
export type WorkTerminalEntry = { at: string; kind: 'input' | 'stdout' | 'stderr' | 'note' | 'error' | 'pending'; text: string };
export type WorkSessionTerminal = { enabled: boolean; projectId?: string; sessionId: string; entries: WorkTerminalEntry[]; pending: { approvalId: string; line: string }[] };
export type WorkTerminalExecResult = { status: 'completed' | 'failed' | 'pending' | 'rejected'; pending?: boolean; approvalId?: string; exitCode?: number | null; error?: string; stdout?: string; stderr?: string };
export type WorkInboxItem = {
  id: string;
  type: 'approval' | 'question' | 'review' | 'failure' | 'budget';
  approvalId?: string;
  ticketId?: string | null;
  projectId?: string | null;
  title: string;
  summary?: string;
  risk?: 'low' | 'medium' | 'high';
  approvalKind?: string;
  options?: string[];
  batchApprovable?: boolean;
  isCommand?: boolean;
  payloadHash?: string;
  category?: string;
  categoryLabel?: string;
  defaultAction?: string;
  defaultActionLabel?: string;
  priority: number;
  escalated?: boolean;
  ageMs?: number;
  createdAt?: string | null;
  updatedAt?: string | null;
};
export type WorkInboxList = { enabled: boolean; items: WorkInboxItem[]; total: number; counts: Record<string, number>; slaBreached?: number; generatedAt?: string };
export type WorkOnboarding = {
  enabled: boolean;
  steps: { id: 'preset' | 'model' | 'agents'; title: string; description: string; done: boolean }[];
  done: string[];
  currentStep: 'preset' | 'model' | 'agents' | null;
  completed: boolean;
  skipped?: boolean;
  data: Record<string, unknown>;
};
export type WorkInboxStatus = { enabled: boolean; flag: string; slaMs: number; onboarding: WorkOnboarding; counts: Record<string, number> };
export type WorkInboxDecisionCard = {
  approvalId: string; title: string; summary: string; kind: string; risk: string; status: string; payloadHash: string;
  whatChanged: string; command: string; files: string[]; impact: string; reversible: boolean; reversibleNote: string;
  estimatedCostUsd: number | null; history: { id: string; title: string; status: string; decision: string | null; createdAt: string | null; resolvedAt?: string | null }[];
};
export type WorkInboxFailure = {
  ticketId: string; projectId?: string | null; title: string; status: string; executor?: string; category: string; label: string;
  hint: string; code: string; message: string; defaultAction: string; defaultActionLabel: string; auto: boolean; requiresConfirmation: boolean; updatedAt?: string | null;
};
export type WorkInboxRecoverResult = {
  enabled: boolean; ticketId: string; category: string; action: string; actionLabel: string; recommended?: string;
  classification?: { category: string; label: string; hint: string; code: string; message: string; defaultAction: string; defaultActionLabel: string };
  requiresConfirmation?: boolean; applied: boolean; requiresManual?: boolean; note?: string;
};
export type WorkInboxPreset = {
  id: string; name: string; description: string; settings: Record<string, unknown>; policy: Record<string, unknown>;
  features: Record<string, boolean>; featureFlags: Record<string, string>; restartRequired: { flag: string; desired: string; reason: string }[];
  applied: { presetId: string; profileId: string; projectId?: string | null; appliedAt: string } | null;
};
export type WorkInboxPresets = { enabled: boolean; presets: WorkInboxPreset[] };
export type WorkDomainPack = {
  schema: string; id: string; name: string; version: string; description: string; license?: string; domain: string;
  deliverables: string[]; keywords: string[]; skills: { name: string; description: string; path: string }[];
  agents: { name: string; executorId: string; description: string; permission: string; instructions?: string[] }[];
  qa?: { constraints: string[]; checks: { id: string; label: string }[]; verifyCommands: string[] };
  source?: string; installed?: boolean;
};
