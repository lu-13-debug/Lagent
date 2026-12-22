import { createHash } from 'node:crypto';

// 成本硬闸门与缓存工程（默认关闭，LAGENT_COST_GUARD=1）：
// 任务/每步硬预算超限暂停并求确认、实时成本统计复用既有 work-usage 账本、缓存断点浪费归因、
// 稳定 prompt 前缀与工具裁剪、阶段级模型路由；默认预算宽松，不改变已有任务的执行。
export const COST_GUARD_FLAG = 'LAGENT_COST_GUARD';
export const STAGE_MODELS_FLAG = 'LAGENT_STAGE_MODELS';
// 宽松默认：2M tokens / $20 / 4 小时 / 100 次，正常任务几乎不会碰到。
export const DEFAULT_COST_BUDGET = Object.freeze({ maxTokens: 2_000_000, maxCostUsd: 20, maxRuntimeMs: 4 * 3600_000, maxCalls: 100 });
export const DEFAULT_RATES = Object.freeze({ inputPerMillion: 0.5, outputPerMillion: 2, cacheReadPerMillion: 0.05, cacheWritePerMillion: 0.6 });
export const STAGE_TIERS = Object.freeze({ plan: 'strong', execute: 'default', verify: 'balanced', summarize: 'cheap', title: 'cheap' });
export const WARN_RATIO = 0.8;

export const costGuardEnabled = environment => String(environment?.[COST_GUARD_FLAG] ?? '').trim() === '1';

const fail = (message, status = 400, code = 'COST_GUARD_ERROR') => Object.assign(new Error(message), { status, code });
const text = (value, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const number = value => Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : 0;
const integer = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : 0;
const sha = value => createHash('sha256').update(String(value ?? '')).digest('hex');

export function normalizeBudget(input = {}, base = DEFAULT_COST_BUDGET) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const pick = (key, min = 1, fallback) => {
    if (source[key] === undefined) return fallback;
    const value = Number(source[key]);
    if (!Number.isFinite(value) || value < min) throw fail(`预算字段 ${key} 必须是正数`, 400, 'COST_BUDGET_INVALID');
    return Math.floor(value);
  };
  const maxCostUsd = source.maxCostUsd === undefined ? base.maxCostUsd : Number(source.maxCostUsd);
  if (!Number.isFinite(maxCostUsd) || maxCostUsd < 0.0001) throw fail('预算字段 maxCostUsd 必须是正数', 400, 'COST_BUDGET_INVALID');
  return {
    maxTokens: pick('maxTokens', 1, base.maxTokens),
    maxCostUsd,
    maxRuntimeMs: pick('maxRuntimeMs', 1000, base.maxRuntimeMs),
    maxCalls: pick('maxCalls', 1, base.maxCalls)
  };
}

function parseRates(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    inputPerMillion: number(source.inputPerMillion ?? DEFAULT_RATES.inputPerMillion),
    outputPerMillion: number(source.outputPerMillion ?? DEFAULT_RATES.outputPerMillion),
    cacheReadPerMillion: number(source.cacheReadPerMillion ?? DEFAULT_RATES.cacheReadPerMillion),
    cacheWritePerMillion: number(source.cacheWritePerMillion ?? DEFAULT_RATES.cacheWritePerMillion)
  };
}

export function estimateUsageCost(usage = {}, rates = DEFAULT_RATES) {
  if (Number.isFinite(Number(usage.costEstimate)) && Number(usage.costEstimate) > 0) return Number(usage.costEstimate);
  if (Number.isFinite(Number(usage.costEstimateUsd)) && Number(usage.costEstimateUsd) > 0) return Number(usage.costEstimateUsd);
  const r = parseRates(rates);
  const tokensIn = number(usage.tokensIn ?? usage.inputTokens ?? usage.input_tokens);
  const tokensOut = number(usage.tokensOut ?? usage.outputTokens ?? usage.output_tokens);
  const cacheRead = number(usage.cacheRead ?? usage.cacheReadTokens ?? usage.cache_read_input_tokens);
  const cacheWrite = number(usage.cacheWrite ?? usage.cacheWriteTokens ?? usage.cache_creation_input_tokens);
  return (tokensIn * r.inputPerMillion + tokensOut * r.outputPerMillion + cacheRead * r.cacheReadPerMillion + cacheWrite * r.cacheWritePerMillion) / 1_000_000;
}

export function summarizeUsageRows(rows = []) {
  const totals = { calls: 0, tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, durationMs: 0, costEstimateUsd: 0 };
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const tokensIn = number(row.tokensIn);
    const tokensOut = number(row.tokensOut);
    const cacheRead = number(row.cacheReadTokens ?? row.cacheRead);
    const cacheWrite = number(row.cacheWriteTokens ?? row.cacheWrite);
    totals.calls += integer(row.calls) || 1;
    totals.tokensIn += tokensIn;
    totals.tokensOut += tokensOut;
    totals.cacheRead += cacheRead;
    totals.cacheWrite += cacheWrite;
    totals.totalTokens += number(row.totalTokens) || tokensIn + tokensOut + cacheWrite;
    totals.durationMs += number(row.durationMs);
    totals.costEstimateUsd += estimateUsageCost(row);
  }
  return totals;
}

// 评估给定用量是否触及硬预算；返回 ok / warning / pause_required。
export function evaluateBudget(usage = {}, budgetInput = DEFAULT_COST_BUDGET, { confirmed = false } = {}) {
  const budget = normalizeBudget(budgetInput);
  const used = {
    maxTokens: number(usage.totalTokens ?? usage.maxTokens) || number(usage.tokensIn) + number(usage.tokensOut),
    maxCostUsd: estimateUsageCost(usage),
    maxRuntimeMs: number(usage.durationMs ?? usage.wallMs ?? usage.maxRuntimeMs),
    maxCalls: integer(usage.calls ?? usage.maxCalls)
  };
  const limits = [
    { dimension: 'maxTokens', label: 'Token', used: used.maxTokens, limit: budget.maxTokens },
    { dimension: 'maxCostUsd', label: '费用', used: Number(used.maxCostUsd.toFixed(6)), limit: budget.maxCostUsd },
    { dimension: 'maxRuntimeMs', label: '时长', used: used.maxRuntimeMs, limit: budget.maxRuntimeMs },
    { dimension: 'maxCalls', label: '调用次数', used: used.maxCalls, limit: budget.maxCalls }
  ];
  const ratio = item => item.limit > 0 ? item.used / item.limit : 0;
  const exceeded = limits.filter(item => ratio(item) >= 1);
  const warned = limits.filter(item => ratio(item) >= WARN_RATIO && ratio(item) < 1);
  const reasons = exceeded.map(item => ({ ...item, ratio: Number(ratio(item).toFixed(4)), message: `${item.label}已用 ${item.used} / 上限 ${item.limit}` }));
  const status = exceeded.length ? (confirmed ? 'ok' : 'pause_required') : warned.length ? 'warning' : 'ok';
  return {
    status,
    allowed: status !== 'pause_required',
    paused: status === 'pause_required',
    requiresConfirmation: status === 'pause_required',
    confirmed: Boolean(confirmed && exceeded.length),
    reasons,
    warnings: warned.map(item => ({ ...item, ratio: Number(ratio(item).toFixed(4)) })),
    usage: {
      calls: used.maxCalls,
      totalTokens: used.maxTokens,
      costEstimateUsd: Number(used.maxCostUsd.toFixed(6)),
      durationMs: used.maxRuntimeMs
    },
    budget,
    ratios: Object.fromEntries(limits.map(item => [item.dimension, Number(ratio(item).toFixed(4))]))
  };
}

// 缓存断点浪费归因：统计缓存命中率，并把未命中且加载了较多 prompt 的轮次归到断点原因。
export function analyzeCacheBreakpoints(rows = [], { rates = DEFAULT_RATES, breakpointCostUsd } = {}) {
  const r = parseRates(rates);
  const items = Array.isArray(rows) ? rows.filter(row => row && typeof row === 'object') : [];
  let tokensIn = 0; let cacheRead = 0; let cacheWrite = 0; let wastedTokens = 0; let wastedUsd = 0;
  const breakpoints = [];
  items.forEach((row, index) => {
    const input = number(row.tokensIn ?? row.tokens_in ?? row.inputTokens);
    const read = number(row.cacheRead ?? row.cacheReadTokens ?? row.cache_read_tokens);
    const write = number(row.cacheWrite ?? row.cacheWriteTokens ?? row.cache_write_tokens);
    tokensIn += input; cacheRead += read; cacheWrite += write;
    const changed = row.prefixChanged === true || row.promptChangedEarly === true || row.cacheBreak === true;
    const missed = row.cacheRead === 0 && input > 0 && !row.prefixChanged;
    if (!changed && !missed) return;
    const waste = input;
    const usd = Number.isFinite(Number(breakpointCostUsd)) && Number(breakpointCostUsd) >= 0
      ? Number(row.breakpointCostUsd ?? breakpointCostUsd)
      : waste * (r.inputPerMillion - r.cacheReadPerMillion) / 1_000_000;
    wastedTokens += waste;
    wastedUsd += usd;
    breakpoints.push({
      index,
      reason: changed ? (text(row.breakpointReason, 120) || 'prompt 前缀提前变化') : '未命中缓存（首轮或断点丢失）',
      wastedTokens: waste,
      wastedUsd: Number(usd.toFixed(6)),
      model: text(row.model, 80) || 'unknown'
    });
  });
  const cacheable = tokensIn + cacheRead + cacheWrite;
  const hitRate = cacheable > 0 ? cacheRead / cacheable : 0;
  return {
    calls: items.length,
    tokensIn, cacheRead, cacheWrite,
    hitRate: Number(hitRate.toFixed(4)),
    wastedTokens,
    wastedUsd: Number(wastedUsd.toFixed(6)),
    breakpoints: breakpoints.slice(0, 50),
    suggestions: breakpoints.length
      ? ['把稳定系统提示、工具定义与项目档案放在最前，目标与最新消息放到后面。', '同一步内避免插入时间戳或随机 ID 改变前缀；工具列表按任务裁剪并保持稳定排序。']
      : ['当前未发现明显缓存断点。']
  };
}

// 稳定 prompt 前缀 + 工具裁剪：前缀只包含系统提示与按名称排序的选中工具；目标和上下文放后缀。
export function buildStablePrompt({ system = '', goal = '', context = '', tools = [], maxTools = 12 } = {}) {
  const goalText = text(goal, 4000);
  const contextText = text(context, 8000);
  const relevance = goalText.toLowerCase() + ' ' + contextText.toLowerCase();
  const parsed = (Array.isArray(tools) ? tools : []).map(item => {
    const tool = typeof item === 'string' ? { name: item } : { ...(item || {}) };
    const name = text(tool.name, 80) || `tool-${Math.random().toString(36).slice(2, 8)}`;
    const description = text(tool.description, 240);
    const essential = tool.essential === true;
    const score = essential ? 100 : (name && relevance.includes(name.toLowerCase()) ? 10 : 0) + description.split(/\s+/).filter(word => word.length > 2 && relevance.includes(word.toLowerCase())).length;
    return { name, description, essential, score };
  }).sort((left, right) => right.score - left.score || left.name.localeCompare(right.name));
  const cap = Number.isInteger(maxTools) && maxTools > 0 ? Math.min(maxTools, 64) : 12;
  const kept = parsed.slice(0, cap);
  const dropped = parsed.slice(cap);
  const toolLines = kept.slice().sort((left, right) => left.name.localeCompare(right.name))
    .map(tool => `- ${tool.name}${tool.description ? `: ${tool.description}` : ''}`);
  const prefix = `${text(system, 8000)}\n\n[可用工具]\n${toolLines.join('\n') || '（无）'}\n`;
  const suffix = `\n[目标]\n${goalText}\n${contextText ? `\n[上下文]\n${contextText}\n` : ''}`;
  return {
    prefix,
    suffix,
    full: prefix + suffix,
    prefixHash: sha(prefix),
    tools: {
      kept: kept.map(tool => tool.name).sort(),
      dropped: dropped.map(tool => tool.name).sort(),
      total: parsed.length
    }
  };
}

export function defaultStageModels(environment = {}) {
  const raw = environment?.[STAGE_MODELS_FLAG];
  if (typeof raw !== 'string' || !raw.trim()) return { plan: '', execute: '', verify: '', summarize: '', title: '' };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { plan: '', execute: '', verify: '', summarize: '', title: '' };
    return Object.fromEntries(Object.keys(STAGE_TIERS).map(stage => [stage, text(parsed[stage], 120)]));
  } catch {
    return { plan: '', execute: '', verify: '', summarize: '', title: '' };
  }
}

export function routeStageModel(stageInput, { explicitModel = '', models = {} } = {}) {
  const stage = text(stageInput, 30) || 'execute';
  const tier = STAGE_TIERS[stage] || 'default';
  const explicit = text(explicitModel, 120);
  if (explicit) return { stage, model: explicit, tier, source: 'explicit', reason: '显式指定模型优先' };
  const mapped = text(models[stage], 120);
  if (mapped) return { stage, model: mapped, tier, source: 'stage', reason: `阶段 ${stage} 的路由模型` };
  return { stage, model: '', tier, source: 'default', reason: '沿用配置档默认模型' };
}

export function createCostGuard({ store = null, usageRows = () => [], environment = {}, enabled, now = () => Date.now(), rates = DEFAULT_RATES } = {}) {
  const on = enabled === undefined ? costGuardEnabled(environment) : enabled === true;
  const requireOn = () => { if (!on) throw fail('成本闸门未启用（LAGENT_COST_GUARD=1）', 403, 'COST_GUARD_DISABLED'); };
  const read = id => { try { return store?.get?.('cost-override', id) || null; } catch { return null; } };
  const write = (id, value) => { try { store?.put?.('cost-override', { id, ...value }); } catch { /* 存储失败不阻断检查。 */ } };
  const remove = id => { try { store?.delete?.('cost-override', id); } catch { /* 忽略。 */ } };
  const keyOf = (ticketId, stepId) => `${text(ticketId, 100)}:${text(stepId, 100) || 'ticket'}`;
  const stageModels = defaultStageModels(environment);

  function rowsFor(ticketId) {
    const id = text(ticketId, 100);
    if (!id) return [];
    try { return (usageRows() || []).filter(row => row && row.ticketId === id); } catch { return []; }
  }

  function effectiveBudget(ticketId, stepId, budgetInput) {
    const key = keyOf(ticketId, stepId);
    const record = read(key) || read(keyOf(ticketId, ''));
    let base = DEFAULT_COST_BUDGET;
    if (record?.budget) base = normalizeBudget(record.budget, base);
    if (budgetInput) base = normalizeBudget(budgetInput, base);
    return { budget: base, override: record || null, confirmed: Boolean(record && (record.mode === 'confirmed' || record.budget)) };
  }

  function status() {
    return {
      enabled: on,
      flag: COST_GUARD_FLAG,
      defaultBudget: { ...DEFAULT_COST_BUDGET },
      warnRatio: WARN_RATIO,
      stageTiers: { ...STAGE_TIERS },
      stageModels: { ...stageModels },
      rates: parseRates(rates),
      keyPool: keyPoolPolicy()
    };
  }

  function keyPoolPolicy() {
    return {
      reuse: 'model-hub 凭据池',
      switching: 'Key 池由 pool.execute 按请求逐 Key 切换并记录路由；model.js 对 429/5xx 额外重试一次；429 归一化为 RATE_LIMITED。',
      retryOn429: true,
      newDependency: false
    };
  }

  function check({ ticketId, stepId, usage, budget, rows } = {}) {
    requireOn();
    const ticket = text(ticketId, 100);
    if (!ticket && !Array.isArray(rows) && !usage) throw fail('需要 ticketId 或 usage/rows', 400);
    const sourceRows = Array.isArray(rows) ? rows : ticket ? rowsFor(ticket) : [];
    const summary = summarizeUsageRows(sourceRows);
    const mergedUsage = { ...summary, ...(usage && typeof usage === 'object' ? usage : {}) };
    if (usage?.totalTokens === undefined && sourceRows.length) mergedUsage.totalTokens = summary.totalTokens;
    const { budget: effective, override, confirmed } = effectiveBudget(ticket, stepId, budget);
    const result = evaluateBudget(mergedUsage, effective, { confirmed });
    const frozen = result.paused ? { ticketId: ticket, stepId: text(stepId, 100) || null, reasons: result.reasons, at: new Date(now()).toISOString() } : null;
    if (frozen) write(`pause:${keyOf(ticket, stepId)}`, { ticketId: ticket, stepId: frozen.stepId, paused: true, at: frozen.at });
    else if (ticket) remove(`pause:${keyOf(ticket, stepId)}`);
    return {
      enabled: true,
      ticketId: ticket,
      stepId: text(stepId, 100) || null,
      ledger: ticket ? { source: 'work-usage', rows: sourceRows.length, summary } : { source: 'inline', rows: Array.isArray(rows) ? rows.length : 0, summary },
      override: override ? { id: override.id, mode: override.mode, by: override.by, at: override.at } : null,
      ...result,
      ...(frozen ? { pause: frozen, hint: '预算硬闸门已暂停；确认追加预算后继续（POST /api/work/cost/confirm）。' } : {})
    };
  }

  function confirm({ ticketId, stepId, budget, addTokens, addCostUsd, addRuntimeMs, addCalls, by = 'desktop' } = {}) {
    requireOn();
    const ticket = text(ticketId, 100);
    if (!ticket) throw fail('需要 ticketId', 400);
    const step = text(stepId, 100);
    const { budget: current } = effectiveBudget(ticket, step, undefined);
    const base = budget && typeof budget === 'object' ? budget : {
      maxTokens: current.maxTokens + integer(addTokens),
      maxCostUsd: current.maxCostUsd + number(addCostUsd),
      maxRuntimeMs: current.maxRuntimeMs + integer(addRuntimeMs),
      maxCalls: current.maxCalls + integer(addCalls)
    };
    const nextBudget = normalizeBudget(base, current);
    const key = keyOf(ticket, step);
    const record = { ticketId: ticket, stepId: step || null, mode: 'confirmed', budget: nextBudget, by: text(by, 80) || 'desktop', at: new Date(now()).toISOString() };
    write(key, record);
    remove(`pause:${key}`);
    return { enabled: true, ticketId: ticket, stepId: step || null, override: { id: key, ...record }, budget: nextBudget, status: 'ok', allowed: true, confirmed: true };
  }

  function clear({ ticketId, stepId } = {}) {
    requireOn();
    const ticket = text(ticketId, 100);
    if (!ticket) throw fail('需要 ticketId', 400);
    remove(keyOf(ticket, stepId));
    return { enabled: true, ticketId: ticket, stepId: text(stepId, 100) || null, cleared: true };
  }

  function cacheAnalyze({ ticketId, rows, rates: rateOverride, breakpointCostUsd } = {}) {
    requireOn();
    const source = Array.isArray(rows) ? rows : ticketId ? rowsFor(ticketId) : [];
    const effectiveRates = rateOverride && typeof rateOverride === 'object' ? parseRates(rateOverride) : parseRates(rates);
    return { enabled: true, ticketId: text(ticketId, 100) || null, ...analyzeCacheBreakpoints(source, { rates: effectiveRates, breakpointCostUsd }) };
  }

  function planPrompt(input = {}) {
    requireOn();
    return { enabled: true, ...buildStablePrompt(input) };
  }

  function stageRoute(input = {}) {
    requireOn();
    return { enabled: true, ...routeStageModel(input.stage, { explicitModel: input.model || input.explicitModel || '', models: { ...stageModels, ...(input.models && typeof input.models === 'object' ? input.models : {}) } }) };
  }

  return { enabled: on, status, check, confirm, clear, cacheAnalyze, planPrompt, stageRoute, keyPoolPolicy };
}
