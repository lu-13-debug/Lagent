// 统一用量账本：把 Lagent 调用的 work-usage、Claude/Codex 历史与外部会话用量合成一份只读账本视图。
// 只聚合与导出，不新增数据表；正文与会话内容不进入账本。
import os from 'node:os';
import { scanHistoricalUsage } from './session-usage.js';

const TOKEN_FIELDS = ['tokensIn', 'tokensOut', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens'];

const count = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0;

export function ledgerDay(value) {
  const stamp = Date.parse(String(value || ''));
  if (!Number.isFinite(stamp)) return '';
  // 与 CSV 导出一致，按北京时间（UTC+8）切天。
  return new Date(stamp + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export function externalSessionEntry(session) {
  const tokens = session?.tokens || {};
  const cacheWrite = count(tokens.cacheWrite);
  const total = count(tokens.total) || count(tokens.in) + count(tokens.out) + cacheWrite;
  return {
    sessionId: session.id || session.nativeId || '',
    projectPath: session.projectPath || '',
    projectName: session.projectName || '',
    executorId: session.agentId || 'unknown',
    model: session.model || 'unknown',
    source: 'external',
    recordedAt: session.updatedAt || session.createdAt || '',
    calls: count(session.messageCount) || 1,
    tokensIn: count(tokens.in),
    tokensOut: count(tokens.out),
    cacheReadTokens: count(tokens.cacheRead),
    cacheWriteTokens: cacheWrite,
    totalTokens: total,
    costEstimate: 0
  };
}

export function normalizeLedgerRow(row, projectNames = new Map()) {
  if (!row || typeof row !== 'object') return null;
  const tokensIn = count(row.tokensIn);
  const tokensOut = count(row.tokensOut);
  const cacheRead = count(row.cacheReadTokens ?? row.cacheRead);
  const cacheWrite = count(row.cacheWriteTokens ?? row.cacheWrite);
  const totalTokens = count(row.totalTokens) || tokensIn + tokensOut + cacheWrite;
  const recordedAt = String(row.recordedAt || '');
  const projectId = String(row.projectId || '');
  const projectPath = String(row.projectPath || '');
  const executorId = String(row.executorId || row.agentId || 'unknown');
  const sessionId = String(row.sessionId || row.id || '');
  const source = row.source === 'history' ? 'history' : row.source === 'external' ? 'external' : 'lagent';
  if (!totalTokens && !tokensIn && !tokensOut && !cacheRead && !cacheWrite) return null;
  return {
    schema: 'lagent-ledger/1',
    id: String(row.id || `${source}:${executorId}:${sessionId}:${row.model || 'unknown'}:${recordedAt}`),
    source,
    agentId: executorId,
    executorId,
    model: String(row.model || 'unknown'),
    projectId,
    projectPath,
    projectName: String(row.projectName || projectNames.get(projectId) || (projectPath ? projectPath.split(/[\\/]/).filter(Boolean).pop() : '')),
    sessionId,
    day: ledgerDay(recordedAt),
    recordedAt,
    calls: count(row.calls),
    tokensIn,
    tokensOut,
    cacheRead,
    cacheWrite,
    totalTokens,
    costEstimateUsd: Number(row.costEstimate) || 0
  };
}

function blankTotals() {
  return { calls: 0, tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costEstimateUsd: 0 };
}

function addTo(target, record) {
  target.calls += record.calls;
  for (const field of TOKEN_FIELDS) {
    if (field === 'totalTokens') continue;
    const outKey = field === 'cacheReadTokens' ? 'cacheRead' : field === 'cacheWriteTokens' ? 'cacheWrite' : field;
    target[outKey] += record[outKey];
  }
  target.totalTokens += record.totalTokens;
  target.costEstimateUsd += record.costEstimateUsd;
  return target;
}

export function aggregateLedger(records) {
  const summary = blankTotals();
  const dims = {
    days: new Map(), agents: new Map(), projects: new Map(), models: new Map(), sessions: new Map()
  };
  const bump = (map, key, seed, record) => {
    let row = map.get(key);
    if (!row) { row = { ...seed, ...blankTotals() }; map.set(key, row); }
    addTo(row, record);
    if (!row.lastRecordedAt || record.recordedAt > row.lastRecordedAt) row.lastRecordedAt = record.recordedAt;
    return row;
  };
  for (const record of records) {
    addTo(summary, record);
    bump(dims.days, record.day || 'unknown', { day: record.day || 'unknown' }, record);
    bump(dims.agents, record.executorId, { executorId: record.executorId, agentId: record.executorId, agentName: record.executorId }, record);
    const projectKey = record.projectId || record.projectPath || 'unlinked';
    bump(dims.projects, projectKey, { projectId: record.projectId, projectPath: record.projectPath, name: record.projectName || record.projectPath || '未关联项目' }, record);
    bump(dims.models, record.model, { model: record.model }, record);
    bump(dims.sessions, `${record.executorId}:${record.sessionId || record.id}`, {
      sessionId: record.sessionId, executorId: record.executorId, model: record.model, projectId: record.projectId, projectPath: record.projectPath
    }, record);
  }
  const sortByTotal = rows => rows.sort((left, right) => right.totalTokens - left.totalTokens || String(right.lastRecordedAt || '').localeCompare(String(left.lastRecordedAt || '')));
  return {
    summary: { ...summary, records: records.length, sessions: dims.sessions.size },
    byDay: [...dims.days.values()].sort((left, right) => right.day.localeCompare(left.day)),
    byAgent: sortByTotal([...dims.agents.values()]),
    byProject: sortByTotal([...dims.projects.values()]),
    byModel: sortByTotal([...dims.models.values()]),
    bySession: [...dims.sessions.values()].sort((left, right) => String(right.lastRecordedAt || '').localeCompare(String(left.lastRecordedAt || '')))
  };
}

export function createUsageLedger({ store, externalSessions = null, environment = process.env, home = os.homedir(), now = () => new Date().toISOString() } = {}) {
  function historyEntries() {
    const base = scanHistoricalUsage({ home: environment.LAGENT_HOME || home, environment });
    const sessions = externalSessions?.snapshot?.() || [];
    // Claude/Codex 已由历史扫描按文件+模型聚合；外部会话只补 OpenCode、Copilot 等其余 Agent，避免重复计数。
    const extra = sessions
      .filter(item => !['claude-code', 'codex'].includes(item.agentId))
      .map(externalSessionEntry)
      .filter(item => item.totalTokens > 0);
    return {
      entries: [...base.entries, ...extra],
      scanned: { ...base.scanned, externalSessions: sessions.length, externalEntries: extra.length },
      note: base.note
    };
  }

  function rows({ includeHistory = false, projectId = '', executorId = '', from = '', to = '' } = {}) {
    const stored = store.list('work-usage');
    const history = includeHistory ? historyEntries().entries : [];
    const merged = [...stored, ...history];
    const fromDay = from ? ledgerDay(from.length === 10 ? `${from}T00:00:00+08:00` : from) : '';
    const toDay = to ? ledgerDay(to.length === 10 ? `${to}T00:00:00+08:00` : to) : '';
    return merged.filter(row => {
      if (projectId && row.projectId !== projectId) return false;
      if (executorId && row.executorId !== executorId) return false;
      if (!fromDay && !toDay) return true;
      const day = ledgerDay(row.recordedAt);
      if (!day) return false;
      if (fromDay && day < fromDay) return false;
      if (toDay && day > toDay) return false;
      return true;
    });
  }

  function ledger(options = {}) {
    const projectNames = new Map(store.list('project').map(project => [project.id, project.name]));
    const normalized = rows(options).map(row => normalizeLedgerRow(row, projectNames)).filter(Boolean);
    const generatedAt = now();
    return { enabled: true, generatedAt, ...aggregateLedger(normalized) };
  }

  function exportJsonl(options = {}) {
    const projectNames = new Map(store.list('project').map(project => [project.id, project.name]));
    const records = rows(options).map(row => normalizeLedgerRow(row, projectNames)).filter(Boolean)
      .sort((left, right) => String(left.recordedAt).localeCompare(String(right.recordedAt)));
    return `${records.map(record => JSON.stringify(record)).join('\n')}${records.length ? '\n' : ''}`;
  }

  function summaryWithHistory(options = {}) {
    const includeHistory = options.includeHistory === true;
    const history = includeHistory ? historyEntries() : { entries: [], scanned: { files: 0, claudeFiles: 0, codexFiles: 0, externalSessions: 0, externalEntries: 0 }, note: '' };
    return { history, extraRows: history.entries };
  }

  return { historyEntries, rows, ledger, exportJsonl, summaryWithHistory };
}
