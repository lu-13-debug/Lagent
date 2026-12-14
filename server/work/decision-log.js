import { createHash, randomUUID } from 'node:crypto';
import { redactSecrets } from './risk.js';

// 决策日志与决策记忆共用一张事件表；这里只负责 routing 等结构化字段，不保存提示词原文。
const KINDS = new Set(['routing', 'plan', 'tool', 'approval']);
const DEFAULT_RETENTION_DAYS = 90;

export function hashTask(task, projectId = '') {
  const normalized = String(task || '').replace(/\s+/g, ' ').trim().toLowerCase();
  return createHash('sha256').update(`${projectId}\u0000${normalized}`).digest('hex').slice(0, 32);
}

function labelOf(task) {
  const clean = redactSecrets(String(task || '')).replace(/\s+/g, ' ').trim();
  return clean.slice(0, 80);
}

export function createDecisionLog({ store, ownerId = 'local', now = () => new Date().toISOString(), retentionDays = DEFAULT_RETENTION_DAYS } = {}) {
  const rows = () => store.list('decision-event');

  function record(input = {}) {
    const kind = typeof input.kind === 'string' ? input.kind.trim() : '';
    if (!KINDS.has(kind)) throw new Error(`decision event kind 无效：${kind || '空'}`);
    const row = {
      id: randomUUID(),
      ownerId: typeof input.ownerId === 'string' && input.ownerId ? input.ownerId : ownerId,
      projectId: typeof input.projectId === 'string' ? input.projectId : null,
      conversationId: typeof input.conversationId === 'string' ? input.conversationId : null,
      runId: typeof input.runId === 'string' ? input.runId : null,
      kind,
      taskHash: typeof input.taskHash === 'string' ? input.taskHash : hashTask(input.task || '', input.projectId || ''),
      taskLabel: typeof input.taskLabel === 'string' ? input.taskLabel.slice(0, 80) : labelOf(input.task),
      domain: typeof input.domain === 'string' ? input.domain.slice(0, 20) : null,
      deliverable: typeof input.deliverable === 'string' ? input.deliverable.slice(0, 20) : null,
      risk: typeof input.risk === 'string' ? input.risk.slice(0, 20) : null,
      candidates: Array.isArray(input.candidates) ? input.candidates.filter(item => typeof item === 'string').slice(0, 12) : [],
      chosenExecutor: typeof input.chosenExecutor === 'string' ? input.chosenExecutor.slice(0, 60) : null,
      reasonCodes: Array.isArray(input.reasonCodes) ? input.reasonCodes.filter(item => typeof item === 'string').slice(0, 12) : [],
      confidence: Number.isFinite(input.confidence) ? Math.max(0, Math.min(1, input.confidence)) : null,
      overriddenTo: typeof input.overriddenTo === 'string' ? input.overriddenTo.slice(0, 60) : null,
      overrideReason: typeof input.overrideReason === 'string' ? input.overrideReason.slice(0, 80) : null,
      outcome: typeof input.outcome === 'string' ? input.outcome.slice(0, 40) : null,
      costUsd: Number.isFinite(input.costUsd) ? input.costUsd : null,
      durationMs: Number.isFinite(input.durationMs) ? input.durationMs : null,
      createdAt: now()
    };
    store.put('decision-event', row);
    return row;
  }

  function list({ ownerId: owner = ownerId, projectId = null, kind = null, limit = 50 } = {}) {
    const max = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 50;
    return rows()
      .filter(row => row.ownerId === owner)
      .filter(row => !projectId || row.projectId === projectId)
      .filter(row => !kind || row.kind === kind)
      .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
      .slice(0, max);
  }

  function get(id) {
    return rows().find(row => row.id === id) || null;
  }

  function update(id, patch = {}) {
    const current = get(id);
    if (!current) return null;
    const next = { ...current };
    for (const key of ['overriddenTo', 'overrideReason', 'outcome', 'costUsd', 'durationMs']) if (patch[key] !== undefined) next[key] = patch[key];
    store.put('decision-event', next);
    return next;
  }

  function cleanup(days = retentionDays) {
    const keep = Number.isSafeInteger(days) ? days : DEFAULT_RETENTION_DAYS;
    if (keep === 0) return 0;
    const cutoff = Date.parse(now()) - keep * 24 * 60 * 60 * 1000;
    let removed = 0;
    for (const row of rows()) {
      if (Date.parse(row.createdAt) >= cutoff) continue;
      store.delete('decision-event', row.id);
      removed += 1;
    }
    return removed;
  }

  return { record, list, get, update, cleanup, hashTask };
}
