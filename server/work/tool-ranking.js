// MCP 工具可能很多，全部声明进每次模型请求会摊薄注意力、推高 token。
// 这里只做轻量词法检索：工具名命中权重最高，描述命中次之，中文按二元组切分。
const ASCII_WORD = /[a-z0-9_]+/g;
const HAN_RUN = /[\p{Script=Han}]+/gu;
const NAME_SPLIT = /[^a-z0-9_]+/g;
const DEFAULT_TOP_K = 16;
// 偏好只用于排序提示，权重上限低于任何词法命中的最低分（描述命中至少 1），不能压过工具名命中。
const MAX_PREFERENCE_WEIGHT = 0.5;

export function tokenizeToolText(value) {
  const text = String(value ?? '').normalize('NFKC').toLowerCase();
  const words = text.match(ASCII_WORD) || [];
  const han = (text.match(HAN_RUN) || []).flatMap(run => (
    run.length === 1 ? [run] : Array.from({ length: run.length - 1 }, (_, index) => run.slice(index, index + 2))
  ));
  return [...words, ...han];
}

function toolParts(tool) {
  const fn = tool?.function && typeof tool.function === 'object' ? tool.function : {};
  return { name: String(fn.name || '').toLowerCase(), description: String(fn.description || '') };
}

// MCP 工具名是 mcp__<server>__<tool>；没有这个前缀的内置/执行器工具归为 core。
// 工具很多时先选服务器（类别），再在类别内选工具，避免 50+ 个工具摊薄注意力。
export function categoryOf(tool) {
  const name = toolParts(tool).name;
  if (!name.startsWith('mcp__')) return 'core';
  const parts = name.split('__');
  return parts.length >= 3 && parts[1] ? `mcp:${parts[1]}` : 'core';
}

export function scoreTool(tool, queryTokens) {
  const { name, description } = toolParts(tool);
  if (!name) return 0;
  const nameTokens = new Set(name.split(NAME_SPLIT).filter(Boolean));
  const frequencies = new Map();
  for (const token of tokenizeToolText(description)) frequencies.set(token, (frequencies.get(token) || 0) + 1);
  let score = 0;
  for (const token of queryTokens) {
    if (nameTokens.has(token)) score += 4;
    else if (name.includes(token)) score += 2;
    const hits = frequencies.get(token) || 0;
    if (hits) score += 1 + Math.log(hits);
  }
  return score;
}

function preferenceWeights(preferred, usage) {
  const weights = new Map();
  const add = (name, value) => {
    const key = String(name || '').trim();
    const weight = Number(value);
    if (!key || !Number.isFinite(weight) || weight <= 0) return;
    const bounded = Math.min(MAX_PREFERENCE_WEIGHT, weight);
    weights.set(key, Math.max(weights.get(key) || 0, bounded));
  };
  if (Array.isArray(preferred)) {
    let rank = 0;
    for (const item of preferred) {
      if (typeof item === 'string') {
        add(item, Math.max(0.1, MAX_PREFERENCE_WEIGHT - rank * 0.05));
        rank += 1;
      } else if (item && typeof item === 'object') {
        add(item.name || item.tool, Number.isFinite(Number(item.weight)) ? Number(item.weight) : Math.max(0.1, MAX_PREFERENCE_WEIGHT - rank * 0.05));
        rank += 1;
      }
    }
  } else if (preferred && typeof preferred === 'object') {
    for (const [name, value] of Object.entries(preferred)) {
      const number = typeof value === 'object' && value ? Number(value.weight ?? value.calls ?? 0) : Number(value);
      add(name, number);
    }
  }
  const usageTotals = new Map();
  const collect = (name, value) => {
    const key = String(name || '').trim();
    const count = Number(value);
    if (!key || !Number.isFinite(count) || count <= 0) return;
    usageTotals.set(key, (usageTotals.get(key) || 0) + count);
  };
  if (Array.isArray(usage)) {
    for (const row of usage) {
      if (!row || typeof row !== 'object') continue;
      const name = row.tool || row.name || row.function?.name;
      const count = Number.isFinite(Number(row.calls)) ? Number(row.calls) : Number(row.successes || 0) + Number(row.failures || 0);
      collect(name, count);
    }
  } else if (usage && typeof usage === 'object') {
    for (const [name, value] of Object.entries(usage)) {
      const count = typeof value === 'object' && value ? Number(value.calls ?? value.count ?? 0) : Number(value);
      collect(name, count);
    }
  }
  const maxUsage = Math.max(0, ...usageTotals.values());
  if (maxUsage > 0) {
    for (const [name, count] of usageTotals) add(name, MAX_PREFERENCE_WEIGHT * (count / maxUsage));
  }
  return weights;
}

/**
 * 选出与任务最相关的 k 个工具；`keep` 里的工具（例如本轮已经用过的）一定保留。
 * 结果按原始声明顺序返回，避免工具顺序随查询漂移。
 * `route: true` 时先按 MCP 服务器分组选类别，再在类别内选工具；用于 50+ 工具的场景。
 * `preferred` / `usage` 只加不超过 0.5 的排序权重；工具数不超过 k 或没有偏好时完全不改排序。
 */
export function rankTools(tools, query, { k = DEFAULT_TOP_K, keep = [], route = false, preferred = null, usage = null } = {}) {
  const list = Array.isArray(tools)
    ? tools.filter(tool => tool?.function && typeof tool.function.name === 'string' && tool.function.name)
    : [];
  const limit = Number.isSafeInteger(k) && k > 0 ? k : DEFAULT_TOP_K;
  if (list.length <= limit) return list;
  const queryTokens = new Set(tokenizeToolText(query));
  const pinned = new Set((Array.isArray(keep) ? keep : []).map(name => String(name)));
  const weights = preferenceWeights(preferred, usage);
  const hasPreference = weights.size > 0;
  let scored = list.map((tool, index) => {
    const name = tool.function.name;
    const base = scoreTool(tool, queryTokens);
    const preference = hasPreference ? weights.get(name) || 0 : 0;
    // 只有存在偏好时才把 core 固定保留，避免无偏好路径发生任何排序变化。
    const corePinned = hasPreference && categoryOf(tool) === 'core';
    return {
      tool,
      index,
      score: base + preference,
      pinned: pinned.has(name) || corePinned
    };
  });
  // 工具超过 k 的三倍时做两级路由：core 始终保留，再按得分挑 MCP 服务器。
  if (route && list.length > limit * 3) {
    // core（内置/执行器）始终保留；MCP 服务器按最高分排序后再挑。
    for (const row of scored) if (categoryOf(row.tool) === 'core') row.score += 10_000;
    const groups = new Map();
    for (const row of scored) {
      const category = categoryOf(row.tool);
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(row);
    }
    const ranked = [...groups.entries()].map(([category, rows]) => ({
      category,
      rows,
      score: Math.max(...rows.map(row => row.score)) + (category === 'core' ? 10_000 : 0)
    })).sort((left, right) => right.score - left.score);
    const picked = new Map();
    for (const group of ranked) {
      if (picked.size >= limit * 2 && !group.rows.some(row => row.pinned)) break;
      for (const row of group.rows) picked.set(row.index, row);
    }
    for (const row of scored.filter(item => item.pinned)) picked.set(row.index, row);
    scored = [...picked.values()];
  }
  scored.sort((left, right) => Number(right.pinned) - Number(left.pinned) || right.score - left.score || left.index - right.index);
  return scored.slice(0, limit).sort((left, right) => left.index - right.index).map(row => row.tool);
}
