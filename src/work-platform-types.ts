// WP22–WP26 平台能力类型（记忆底座 / 沙箱与节点能力 / 评测基线 / 模型接入 / 小组件）。
export type WorkMemoryLedgerEvent = {
  id: string; schema?: string; seq: number; kind: string; text: string; projectId: string; scope: string; source: string;
  tags: string[]; createdAt: string; expiresAt?: string; active?: boolean; status?: string; supersededBy?: string | null;
  metadata?: Record<string, unknown>;
};
export type WorkMemoryLedgerNote = {
  id: string; schema?: string; title: string; body: string; provenance: string[]; projectId: string; scope: string;
  tags: string[]; baseStatus: string; expiresAt: string | null; createdAt: string; updatedAt: string;
  status: string; active: boolean; statusReason?: string;
};
export type WorkMemoryLedgerSearchHit = {
  eventId: string; kind: string; text: string; projectId: string; scope: string; source: string; tags: string[];
  seq: number; createdAt: string; score: number; vectorScore: number | null;
};
export type WorkMemoryLedgerSuggestion = {
  id: string; schema?: string; goal: string; suggestion: { text?: string } & Record<string, unknown>; projectId: string;
  mode: string; autoApplied: boolean; status: string; createdAt: string; acceptedBy?: string; acceptedAt?: string;
};
export type WorkMemoryLedgerEvalCase = { id: string; title: string; checks: string[] };
export type WorkSandboxProfile = { id: string; name: string; kind: string; networkControl: string; requiresAdmin: boolean; constraint: string };
export type WorkSandboxStatus = {
  enabled: boolean; flag: string; schema: string; capabilitySchema: string; platform: string; profiles: WorkSandboxProfile[];
  backends: string[]; networkDefault: string; allowlistSupported: boolean; secretIsolation: boolean; nodesReported: number; generatedAt: string;
};
export type WorkSandboxPlan = {
  schema: string; platform: string; backend: string | null; backendName?: string; supported: boolean; degrade: boolean; reason?: string;
  network: { mode: string; allowDomains: string[] };
  secretIsolation: { enabled: boolean; excludedEnvKeys: string[]; sandboxEnvKeys?: string[] };
  filesystem?: { workspace: string; writablePaths: string[]; readOnlyPaths: string[] };
  enforcement?: Record<string, unknown>; warnings?: string[];
};
export type WorkNodeCapability = {
  schema: string; platform: string; arch: string; runtime: string;
  runtimes: { name: string; version: string }[]; tools: string[];
  installedAgents: { id: string; version: string }[];
  sandbox: { backend: string | null; available: boolean; network: string; allowDomains: string[] };
};
export type WorkSandboxRequirement = {
  platform?: string; backend?: string; agentId?: string; capabilities?: string[]; requiresSandbox?: boolean; allowDomains?: string[];
};
export type WorkSandboxRoute = {
  route: 'node' | 'model' | 'unavailable'; nodeId: string | null; explicitUnavailable: boolean; fallbackUsed: boolean;
  reason: string; message?: string; platform?: string; sandbox?: Record<string, unknown> | null; at?: string;
};

export type WorkEvalBaselineTask = {
  id: string; category: string; title: string; prompt: string; acceptance: string[];
  budget: { maxTokens: number; maxUsd: number; maxCalls: number };
};
export type WorkEvalBaselineRun = {
  mode: 'single' | 'relay' | 'multi'; taskId: string; passed?: boolean; firstPass?: boolean;
  tokens?: number; cost?: number; humanInterventions?: number; reworkRounds?: number;
  budget?: { maxTokens: number; maxUsd: number; maxCalls: number };
};
export type WorkEvalBaselineRow = {
  mode: string; tasks: number; successRate: number; firstPassRate: number; avgTokensPerTask: number;
  avgCostPerTask: number; avgHumanInterventions: number; avgReworkRounds: number; totalTokens: number; totalCost: number;
};

export type WorkUsageGatewayStatus = {
  schema: string; running: boolean; host: string; port: number; url: string; startedAt: string;
  readOnly: boolean; forwardsRequests: boolean; rewritesConfig: boolean; records: number; totalTokens: number; totalCostUsd: number;
};
export type WorkModelAccessTool = {
  id: string; name: string; kind: string; detected: boolean; evidence: string[]; note: string; url?: string;
};
export type WorkModelAccessStatus = {
  enabled: boolean; flag: string; schema: string; manualCopyOnly: boolean; writesGlobalConfig: boolean;
  cloudModelHostsEnforced: boolean; gateway: WorkUsageGatewayStatus; tools: WorkModelAccessTool[]; note: string;
};
export type WorkModelAccessSnippet = { id: string; label: string; target: string; manualOnly: boolean; warning: string; snippet: string };
export type WorkModelGatewayProfile = {
  id: string; name: string; model: string; protocol: string; provider: string; host: string; unavailable: boolean; isDefault: boolean;
};
export type WorkModelGatewayUsage = {
  at: string; profileId: string; profileName: string; model: string; protocol: string; ok: boolean; status: number; stream: boolean; latencyMs: number;
  inputTokens: number; outputTokens: number; totalTokens: number; error?: string;
};
export type WorkModelGatewayStats = {
  requests: number; failures: number; inputTokens: number; outputTokens: number; totalTokens: number;
  byProfile: Record<string, { name: string; model: string; protocol: string; requests: number; failures: number; inputTokens: number; outputTokens: number; totalTokens: number; lastUsedAt: string }>;
  recent: WorkModelGatewayUsage[]; updatedAt: string;
};
export type WorkModelGatewayState = {
  enabled: boolean; flag: string; schema: string; endpoint: string; anthropicBase: string;
  token: string; tokenCreatedAt: string; profiles: WorkModelGatewayProfile[]; stats: WorkModelGatewayStats; note: string;
};
export type WorkWidgetPlacement = { id: string; size: string; order: number };

export type WorkSessionActionsStatus = {
  enabled: boolean; flag: string; schema: string; archiveCount: number; taskRefCount: number;
  localOpenAvailable: boolean; projectSettingsEnabled: boolean;
  defaults: { rulesSyncEnabled: boolean; defaultExecutorId: string; archivedFilter: string };
};
export type WorkProjectSessionSettings = {
  enabled: boolean; schema?: string; projectId: string; defaultExecutorId: string; rulesSyncEnabled: boolean;
  updatedAt: string | null; defaults?: { rulesSyncEnabled: boolean; defaultExecutorId: string };
};
export type WorkSessionLocation = {
  enabled: boolean; action: 'open-location' | 'open-terminal'; target: 'directory' | 'terminal'; path: string;
  projectId: string | null; sessionId: string | null; desktopRecommended: boolean; note: string;
};
export type WorkExternalSessionTaskRef = {
  id: string; sessionId: string; projectId: string; chatId: string; ticketId: string; conversationId: string | null; createdAt: string;
};
export type WorkExternalSessionTaskResult = {
  enabled: boolean; taskRef: WorkExternalSessionTaskRef;
  chat: { id: string; projectId: string; title: string; executorId: string };
  ticket: { id: string; status?: string; title?: string; executor?: string } | null;
  tickets: { id: string; status?: string }[];
  conversationId: string | null; autoRun: false; note: string;
};
