export type MobileDevice = { deviceId: string; deviceToken: string; expiresAt: string; name?: string; pairedAt?: string };
export type MobileOption = { id?: string; label?: string; action?: string };
export type MobileAttention = { question?: string; createdAt?: string; options?: MobileOption[] };
export type MobileTicket = {
  id: string; title?: string; summary?: string; status: string; stage?: string; source?: string;
  executor?: string; createdAt?: string; updatedAt?: string; attention?: MobileAttention;
  parentTicketId?: string | null; handoffDepth?: number; handoffSummary?: string; handoffChildId?: string | null;
  planId?: string | null; planStep?: number | null; planTotal?: number | null;
  approvalId?: string | null;
};
export type MobileReport = { id: string; ticketId?: string; assignmentId?: string; kind?: string; summary?: string; text?: string; truncated?: boolean; createdAt?: string };
export type MobileActivityStep = { kind: 'thought' | 'tool' | 'observation' | 'error' | 'permission'; text?: string; detail?: string; at?: string; requestId?: string; decided?: boolean };
export type MobileThinkingStep = MobileActivityStep & { ticketId?: string };
export type MobileTeamNode = { id: string; parentId?: string | null; depth?: number; status?: string; proposals?: { id: string; kind: string; status: string }[] };
export type MobileDetail = {
  ticket: MobileTicket;
  assignments: { id: string; executor?: string; status?: string }[];
  reports: MobileReport[];
  activity?: MobileActivityStep[];
  project?: MobileProject;
  team?: { nodes: MobileTeamNode[]; cancelled?: boolean };
};
export type MobileFile = { name: string; path: string; ext?: string; kind: string; size?: number; modifiedAt?: string; previewable?: boolean };
export type MobileFileTable = { name?: string; headers: string[]; rows: string[][]; truncated?: boolean };
export type MobileFilePreview = {
  path: string; name: string; kind: string; ext?: string; mime?: string; size?: number;
  text?: string; html?: string; truncated?: boolean; message?: string;
  headers?: string[]; rows?: string[][];
  slides?: { index: number; title: string; text: string }[];
  sheets?: MobileFileTable[];
};
export type MobileFileLink = { url: string; name: string; mime?: string; size?: number; expiresAt?: string };
export type MobileAgent = { id: string; name: string; kind?: string; status?: string; capabilities?: string[] };
/** 工具注册表与 Agent 市场：手机只下发展示所需字段。 */
export type MobileTool = {
  id: string; name: string; source: string; risk: 'low' | 'medium' | 'high';
  description: string; enabled: boolean; available: boolean;
};
export type MobileMarketBundle = {
  id: string; name: string; description: string; executorId: string;
  permission: 'read' | 'workspace' | 'full';
  instructions: number; skills: number;
  builtin: boolean; remote: boolean; installed: boolean;
};
export type MobileCapabilities = {
  tools: MobileTool[];
  summary: { total: number; enabled: number };
  market: {
    listings: MobileMarketBundle[];
    remote: { configured: boolean; url: string; error?: string };
  };
};
export type MobileProject = { id: string; name: string; path?: string; gitBranch?: string };
export type MobileBibleDoc = {
  goal: string;
  rules: string[];
  style: string[];
  glossary: { term: string; meaning: string }[];
  references: { title: string; note: string }[];
  decisions: { text: string; at?: string }[];
  prohibitions: string[];
  verifyCommands: string[];
  milestones: { title: string; status: 'todo' | 'doing' | 'done'; note?: string }[];
  notes: string;
};
export type MobileBible = {
  enabled: boolean; projectId: string; projectName: string; version: number; updatedAt: string | null;
  doc: MobileBibleDoc | null;
};
export type MobileMemoryEntry = {
  id: string; title: string; summary: string; kind: string; scope: string; executorId: string; status: string;
  tags: string[]; files: string[]; improvements: string[]; openQuestions: string[];
  createdAt: string | null; updatedAt: string | null;
};
export type MobileProjectDetail = {
  project: MobileProject;
  bible: MobileBible | null;
  memory: { digest: string; entries: MobileMemoryEntry[] };
  settings: { enabled: boolean; defaultExecutorId: string; rulesSyncEnabled: boolean; updatedAt: string | null };
};
export type MobileNotification = { id: string; ticketId?: string; title: string; status: string; summary: string; createdAt: string; unread: boolean };
export type MobileConversationStatus = 'waiting' | 'working' | 'awaiting_review' | 'completed' | 'failed' | 'cancelled';
export type MobileConversationSummary = {
  id: string; title: string; goal: string; projectId: string | null; participants: string[];
  status: MobileConversationStatus; turnCount: number; lastPrompt?: string;
  lastMode?: 'auto' | 'multi' | 'plan' | 'review'; createdAt: string; updatedAt: string;
};
export type MobileTurn = {
  id: string; index: number; prompt: string; mode: string; agentIds: string[];
  runs: { ticketId: string; agentId: string; role: string }[];
  synthesisTicketId?: string; createdAt: string;
};
export type MobileConversation = MobileConversationSummary & { turns: MobileTurn[]; hasMore: boolean; nextBefore: number | null };
export type MobileLagent = { name: string; executorId: string; ready: boolean; configured: boolean; reason?: string };
export type MobileBootstrap = {
  tickets: MobileTicket[];
  attention: { ticketId: string; title?: string; question?: string; createdAt?: string; options?: MobileOption[] }[];
  /** P0.2：统一审批收件箱（不含原始输入）。 */
  approvals?: MobileApproval[];
  agents: MobileAgent[];
  projects?: MobileProject[];
  conversations?: MobileConversationSummary[];
  lagent?: MobileLagent | null;
  policy?: { allowedExecutors?: string[] };
  notifications?: { unread?: number };
  plans?: MobilePlanSummary[];
};
export type MobilePlanSummary = { id: string; goal: string; status: string; currentStep: number; totalSteps: number; updatedAt?: string };
export type MobilePlanStep = { id: string; title: string; status: string; executorName: string; dependsOn: number[]; blocked: boolean; errorSummary?: string };
export type MobilePlanCostSummary = { totalTokens?: number; costEstimate?: number; calls?: number };
export type MobilePlanDetail = MobilePlanSummary & { steps: MobilePlanStep[]; costSummary?: MobilePlanCostSummary };
export type MobileModelProfile = { id: string; name: string; model: string; available: boolean; efforts: string[] };
export type MobileRoutineSchedule = { kind: string; at?: string; intervalMs?: number; expression?: string; tz?: string };
export type MobileRoutineInput = {
  name: string; projectId: string; executorId: string; promptTemplate: string;
  schedule: MobileRoutineSchedule; enabled?: boolean;
};
export type MobileRoutine = { id: string; name: string; enabled: boolean; kind: string; projectId: string; schedule: MobileRoutineSchedule; nextAt: string | null; lastRunAt: string | null; lastError: string; failures: number };
export type MobileRoutineRun = { id?: string; routineId?: string; at?: string; status: string; reason?: string; ticketIds?: string[]; ticketId?: string };
export type MobileOfflineItem = { id: string; clientId: string; type: string; text: string; projectId: string; status: string; createdAt?: string };
/** P0.2 审批：手机只拿决定所需字段，原始输入与结构化路径不下发。 */
export type MobileApproval = {
  id: string; threadId?: string; ticketId?: string; runId?: string;
  kind: 'ticket' | 'run' | 'tool' | 'command' | 'write' | 'network' | 'secret' | 'access' | string;
  title: string; summary: string;
  options: ('allow_once' | 'allow_session' | 'allow_always' | 'deny' | string)[];
  risk: 'low' | 'medium' | 'high';
  status: 'pending' | 'resolved' | 'expired' | 'cancelled';
  decision?: 'allow_once' | 'deny'; decidedBy?: string;
  createdAt?: string; expiresAt?: number; resolvedAt?: string;
};
export type MobileChatSettings = { profileId?: string; effort?: string };
export type MobileEfforts = Record<string, string>;
export type MobileEvent = { type: string; ticketId: string | null; payload: { status?: string; reportId?: string; approvalId?: string; activity?: MobileActivityStep[] }; seq?: number; eventType?: string };
export type MobileTicketState = { ticket: MobileTicket; activity: MobileThinkingStep[]; reports: MobileReport[] };
