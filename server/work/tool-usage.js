// 工具使用统计：只从任务活动流聚合工具名、调用次数、成功/失败、项目与时间。
// 不记录工具参数、命令文本、文件内容或提示词；复用 entities 的 tool-usage 集合，不新增 SQLite 表。
import { createHash } from 'node:crypto';

const COLLECTION = 'tool-usage';
const DEFAULT_RETENTION_DAYS = 90;
const DEFAULT_WINDOW_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function retentionOf(env, override) {
  if (Number.isSafeInteger(override) && override >= 0) return override;
  const raw = env?.LAGENT_DECISION_RETENTION_DAYS;
  if (raw === undefined || raw === null || raw === '') return DEFAULT_RETENTION_DAYS;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : DEFAULT_RETENTION_DAYS;
}

const cleanProject = value => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : '');
const cleanTool = value => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 120) : '');
const dayOf = (value, fallback) => {
  const raw = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : '';
  return raw || fallback.slice(0, 10);
};
const rowId = (ownerId, projectId, day, tool) => `tu_${createHash('sha256')
  .update(`${ownerId}\u0000${projectId}\u0000${day}\u0000${tool}`)
  .digest('hex')
  .slice(0, 40)}`;

export function createToolUsage({
  store,
  env = process.env,
  ownerId = 'local',
  now = () => new Date().toISOString(),
  retentionDays,
  enabled
} = {}) {
  if (!store) throw new TypeError('tool usage 需要 store');
  const on = enabled !== undefined ? enabled === true : env?.LAGENT_DECISION_LOG === '1';
  const days = retentionOf(env, retentionDays);

  function rowsOfOwner(owner = ownerId) {
    if (owner !== ownerId) return [];
    return store.list(COLLECTION).filter(row => row && row.ownerId === owner);
  }

  // 只消费带明确结果标记的活动条目；兼容旧活动流时忽略没有 tool 名称的事件。
  function recordActivity(activity, { projectId = '', ownerId: owner = ownerId } = {}) {
    if (!on) return [];
    if (owner !== ownerId) throw Object.assign(new Error('无权写入其他账号的工具统计'), { status: 403 });
    const fallbackDay = (typeof now === 'function' ? now() : new Date().toISOString()).slice(0, 10);
    const deltas = new Map();
    for (const entry of Array.isArray(activity) ? activity : []) {
      if (!entry || typeof entry !== 'object') continue;
      const tool = cleanTool(entry.tool);
      if (!tool) continue;
      let outcome = '';
      if (entry.kind === 'observation' && entry.ok !== false) outcome = 'success';
      else if (entry.kind === 'error' && entry.ok === false) outcome = 'failure';
      if (!outcome) continue;
      const day = dayOf(entry.at, fallbackDay);
      const key = `${day}\u0000${tool}`;
      const bucket = deltas.get(key) || { day, tool, successes: 0, failures: 0 };
      if (outcome === 'success') bucket.successes += 1;
      else bucket.failures += 1;
      deltas.set(key, bucket);
    }
    const changed = [];
    const project = cleanProject(projectId);
    const stamp = now();
    for (const bucket of deltas.values()) {
      const id = rowId(owner, project, bucket.day, bucket.tool);
      const existing = store.get(COLLECTION, id);
      const base = existing && existing.ownerId === owner
        ? existing
        : {
            id,
            ownerId: owner,
            projectId: project || null,
            day: bucket.day,
            tool: bucket.tool,
            calls: 0,
            successes: 0,
            failures: 0,
            createdAt: stamp
          };
      const row = {
        ...base,
        ownerId: owner,
        projectId: project || null,
        day: bucket.day,
        tool: bucket.tool,
        calls: (Number(base.calls) || 0) + bucket.successes + bucket.failures,
        successes: (Number(base.successes) || 0) + bucket.successes,
        failures: (Number(base.failures) || 0) + bucket.failures,
        lastUsedAt: stamp,
        updatedAt: stamp
      };
      store.put(COLLECTION, row);
      changed.push(row);
    }
    return changed;
  }

  function recordTask(task, { projectId = '', ownerId: owner = ownerId } = {}) {
    if (!on || !task) return [];
    return recordActivity(task.activity, { projectId, ownerId: owner });
  }

  function list({ ownerId: owner = ownerId, projectId = null, tool = null, limit = 100 } = {}) {
    if (!on) return [];
    const max = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 100;
    const wantedTool = cleanTool(tool);
    return rowsOfOwner(owner)
      .filter(row => projectId === null || projectId === undefined || (row.projectId || '') === cleanProject(projectId))
      .filter(row => !wantedTool || row.tool === wantedTool)
      .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')) || String(right.day || '').localeCompare(String(left.day || '')))
      .slice(0, max);
  }

  function counts({ ownerId: owner = ownerId, projectId = null, windowDays = DEFAULT_WINDOW_DAYS } = {}) {
    if (!on) return {};
    const window = Number.isFinite(Number(windowDays)) && Number(windowDays) > 0 ? Number(windowDays) : DEFAULT_WINDOW_DAYS;
    const cutoff = (typeof now === 'function' ? now() : new Date().toISOString()).slice(0, 10);
    const cutoffMs = Date.parse(`${cutoff}T00:00:00.000Z`) - window * DAY_MS;
    const totals = {};
    for (const row of rowsOfOwner(owner)) {
      if (projectId !== null && projectId !== undefined && (row.projectId || '') !== cleanProject(projectId)) continue;
      if (Date.parse(`${row.day || cutoff}T00:00:00.000Z`) < cutoffMs) continue;
      totals[row.tool] = (totals[row.tool] || 0) + (Number(row.calls) || 0);
    }
    return totals;
  }

  // 给 rankTools 的直接输入：常用工具名 + 原始调用次数；没有数据时返回空对象，排序完全不变。
  function preferences({ ownerId: owner = ownerId, projectId = null, windowDays = DEFAULT_WINDOW_DAYS, limit = 8 } = {}) {
    const usage = counts({ ownerId: owner, projectId, windowDays });
    const max = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 50) : 8;
    const preferred = Object.entries(usage)
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, max)
      .map(([tool]) => tool);
    return { preferred, usage };
  }

  function cleanup(daysOverride = days) {
    const keep = Number.isSafeInteger(daysOverride) && daysOverride >= 0 ? daysOverride : DEFAULT_RETENTION_DAYS;
    if (keep === 0) return 0;
    const current = typeof now === 'function' ? now() : new Date().toISOString();
    const cutoff = Date.parse(current) - keep * DAY_MS;
    let removed = 0;
    for (const row of store.list(COLLECTION)) {
      const stamp = row.updatedAt || row.createdAt || (row.day ? `${row.day}T00:00:00.000Z` : '');
      if (!stamp || Date.parse(stamp) >= cutoff) continue;
      store.delete(COLLECTION, row.id);
      removed += 1;
    }
    return removed;
  }

  return { enabled: on, ownerId, retentionDays: days, recordActivity, recordTask, list, counts, preferences, cleanup };
}
