export interface WorkEvalTicket {
  ticketId: string; title: string; executor: string; status: string;
  outcome: 'passed' | 'failed' | 'incomplete' | string; verify: 'passed' | 'failed' | 'none' | 'unknown' | string;
  durationMs: number; calls: number; tokens: number; cost: number; files: number; createdAt: string | null;
}
export interface WorkEvalSummary {
  total: number; passed: number; failed: number; incomplete: number;
  passRate: number; verified: number; avgDurationMs: number; totalTokens: number; totalCost: number;
}
export interface WorkEval { id: string; name: string; at: string; ticketIds: string[]; summary: WorkEvalSummary; tickets: WorkEvalTicket[] }
/** 黄金集 / 真实模型评测报告：运行页只读展示落盘结果。 */
export interface WorkEvalCategorySummary {
  total: number; passed: number; failed: number; passRate: number;
}
export interface WorkEvalReportMeta {
  id: string; name: string; mode: string; executorId: string; model: string; at: string;
  projectId?: string; version?: string; commit?: string;
  summary: {
    total: number; passed: number; failed: number; passRate: number; totalTokens: number; totalCostUsd: number;
    steps?: number; stepFailures?: number; stepFailureRate?: number; avgSteps?: number; avgDurationMs?: number; errored?: number;
    byCategory?: Record<string, WorkEvalCategorySummary>;
  };
  failed: string[];
  regression?: { baseId?: string; baseAt?: string; regressed: string[]; improved: string[] };
}
export interface WorkEvalEnvironment {
  key: string; platform?: string; arch?: string; node?: string; commit?: string;
  isolated: boolean; runs: number; total: number; passed: number; passRate: number;
  totalTokens: number; totalCostUsd: number; lastAt: string;
  steps?: number; stepFailures?: number; stepFailureRate?: number; avgSteps?: number; avgDurationMs?: number; errored?: number;
}
export interface WorkEvalReport extends Omit<WorkEvalReportMeta, 'summary' | 'failed'> {
  schema: string;
  records: { taskId?: string; name?: string; category?: string; passed?: boolean; durationMs?: number; error?: string | null }[];
}
