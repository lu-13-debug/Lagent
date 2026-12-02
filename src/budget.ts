export interface BudgetMeter {
  key: 'calls' | 'tokens';
  used: number;
  limit: number;
  /** 展示用进度，限制在 0–1；预警看 ratio，不受截断影响。 */
  ratio: number;
  level: 'ok' | 'warn' | 'critical';
}

export interface TeamBudget {
  calls: BudgetMeter;
  tokens: BudgetMeter;
  warning: boolean;
}

const WARN_RATIO = 0.8;
const CRITICAL_RATIO = 0.9;

function meter(key: BudgetMeter['key'], used: number, limit: number): BudgetMeter {
  const safeUsed = Number.isFinite(used) && used > 0 ? used : 0;
  const safeLimit = Number.isFinite(limit) && limit > 0 ? limit : 0;
  const ratio = safeLimit ? safeUsed / safeLimit : 0;
  return {
    key,
    used: safeUsed,
    limit: safeLimit,
    ratio: Math.min(1, Math.max(0, ratio)),
    level: ratio >= CRITICAL_RATIO ? 'critical' : ratio >= WARN_RATIO ? 'warn' : 'ok'
  };
}

/** 团队预算按「已用 + 在途预留」计算，触顶前就能看到预警，而不是等失败。 */
export function teamBudget(usage: { calls?: number; totalTokens?: number; reservedTokens?: number }, limits: { maxCalls?: number; maxTokens?: number }): TeamBudget {
  const calls = meter('calls', usage.calls || 0, limits.maxCalls || 0);
  const tokens = meter('tokens', (usage.totalTokens || 0) + (usage.reservedTokens || 0), limits.maxTokens || 0);
  return { calls, tokens, warning: calls.level !== 'ok' || tokens.level !== 'ok' };
}
