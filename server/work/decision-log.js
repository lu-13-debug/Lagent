import { createHash, randomUUID } from 'node:crypto';
import { redactPreview, redactSecrets } from './risk.js';
import { sanitizeSignature } from './task-signature.js';

// 决策日志与决策记忆共用一张事件表；这里只负责结构化字段，不保存提示词原文。
const KINDS = new Set(['routing', 'plan', 'tool', 'approval']);
const DEFAULT_RETENTION_DAYS = 90;
const MAX_STEPS = 12;

export function hashTask(task, projectId = '') {
  const normalized = String(task || '').replace(/\s+/g, ' ').trim().toLowerCase();
  return createHash('sha256').update(`${projectId}\u0000${normalized}`).digest('hex').slice(0, 32);
}

function labelOf(task) {
  const clean = redactSecrets(String(task || '')).replace(/\s+/g, ' ').trim();
  return clean.slice(0, 80);
}

function summaryOf(step, index) {
  return {
    index,
    executorId: typeof step?.executorId === 'string' ? step.executorId.trim().slice(0, 60) : '',
    textSummary: redactPreview(step?.textSummary ?? step?.text ?? '', 80),
    scope: Array.isArray(step?.scope)
      ? [...new Set(step.scope.filter(item => typeof item === 'string' && item.trim()).map(item => redactPreview(item.trim(), 80)))].slice(0, 6)
      : [],
    dependsOn: Array.isArray(step?.dependsOn) ? step.dependsOn.filter(Number.isInteger).slice(0, 3) : [],
    hasVerify: Boolean(step?.hasVerify ?? step?.verify)
  };
}

export function summarizePlanSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.slice(0, MAX_STEPS).map((step, index) => summaryOf(step, index));
}

const listOfStrings = value => (Array.isArray(value) ? value.filter(item => typeof item === 'string') : []);
const sameList = (left, right) => left.length === right.length && left.every((item, index) => item === right[index]);
const stepKey = step => `${step.executorId}\u0000${step.textSummary}`;

// 只比较结构化摘要：步骤增删、执行器/文本/范围/依赖变更与顺序变化；不含整段提示词。
export function diffPlanSteps(suggestedSteps, finalSteps) {
  const suggested = summarizePlanSteps(suggestedSteps);
  const final = summarizePlanSteps(finalSteps);
  const shared = Math.min(suggested.length, final.length);
  const executorChanges = [];
  const textChanges = [];
  const scopeChanges = [];
  const dependsOnChanges = [];
  for (let index = 0; index < shared; index += 1) {
    const before = suggested[index];
    const after = final[index];
    if (before.executorId !== after.executorId) executorChanges.push({ index, from: before.executorId, to: after.executorId });
    if (before.textSummary !== after.textSummary) textChanges.push({ index, from: before.textSummary, to: after.textSummary });
    if (!sameList(before.scope, after.scope)) scopeChanges.push({ index, from: before.scope, to: after.scope });
    if (!sameList(before.dependsOn, after.dependsOn)) dependsOnChanges.push({ index, from: before.dependsOn, to: after.dependsOn });
  }
  const pickAdded = step => ({ index: step.index, executorId: step.executorId, textSummary: step.textSummary });
  const added = final.slice(shared).map(pickAdded);
  const removed = suggested.slice(shared).map(pickAdded);
  const suggestedKeys = suggested.map(stepKey);
  const finalKeys = final.map(stepKey);
  const reordered = suggested.length === final.length && suggested.length > 1
    && !sameList(suggestedKeys, finalKeys)
    && [...suggestedKeys].sort().join('\u0001') === [...finalKeys].sort().join('\u0001');
  const changed = Boolean(added.length || removed.length || executorChanges.length || textChanges.length || scopeChanges.length || dependsOnChanges.length || reordered);
  return {
    action: changed ? 'edited' : 'accepted',
    stepCount: { suggested: suggested.length, final: final.length },
    added,
    removed,
    executorChanges,
    textChanges,
    scopeChanges,
    dependsOnChanges,
    reordered
  };
}

function sanitizeDiff(diff) {
  if (!diff || typeof diff !== 'object' || Array.isArray(diff)) return null;
  const slice = list => (Array.isArray(list) ? list.slice(0, MAX_STEPS) : []);
  const cleanStep = (item, index) => ({
    index: Number.isInteger(item?.index) ? item.index : index,
    executorId: typeof item?.executorId === 'string' ? item.executorId.slice(0, 60) : '',
    textSummary: redactPreview(item?.textSummary ?? '', 80)
  });
  const cleanScopes = value => listOfStrings(value).map(item => redactPreview(item, 80)).slice(0, 6);
  return {
    action: diff.action === 'accepted' ? 'accepted' : 'edited',
    stepCount: {
      suggested: Math.max(0, Math.min(MAX_STEPS, Number(diff.stepCount?.suggested) || 0)),
      final: Math.max(0, Math.min(MAX_STEPS, Number(diff.stepCount?.final) || 0))
    },
    added: slice(diff.added).map(cleanStep),
    removed: slice(diff.removed).map(cleanStep),
    executorChanges: slice(diff.executorChanges).map((row, index) => ({
      index: Number.isInteger(row?.index) ? row.index : index,
      from: typeof row?.from === 'string' ? row.from.slice(0, 60) : '',
      to: typeof row?.to === 'string' ? row.to.slice(0, 60) : ''
    })),
    textChanges: slice(diff.textChanges).map((row, index) => ({
      index: Number.isInteger(row?.index) ? row.index : index,
      from: redactPreview(row?.from ?? '', 80),
      to: redactPreview(row?.to ?? '', 80)
    })),
    scopeChanges: slice(diff.scopeChanges).map((row, index) => ({
      index: Number.isInteger(row?.index) ? row.index : index,
      from: cleanScopes(row?.from),
      to: cleanScopes(row?.to)
    })),
    dependsOnChanges: slice(diff.dependsOnChanges).map((row, index) => ({
      index: Number.isInteger(row?.index) ? row.index : index,
      from: Array.isArray(row?.from) ? row.from.filter(Number.isInteger).slice(0, 3) : [],
      to: Array.isArray(row?.to) ? row.to.filter(Number.isInteger).slice(0, 3) : []
    })),
    reordered: diff.reordered === true
  };
}

export function createDecisionLog({ store, ownerId = 'local', now = () => new Date().toISOString(), retentionDays = DEFAULT_RETENTION_DAYS, enabled = true } = {}) {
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
      taskLabel: typeof input.taskLabel === 'string' ? redactPreview(input.taskLabel, 80) : labelOf(input.task),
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
    if (typeof input.planId === 'string' && input.planId) row.planId = input.planId.slice(0, 100);
    if (typeof input.taskId === 'string' && input.taskId) row.taskId = input.taskId.slice(0, 100);
    if (typeof input.source === 'string' && input.source) row.source = input.source.slice(0, 40);
    if (typeof input.basis === 'string' && input.basis) row.basis = input.basis.slice(0, 20);
    if (typeof input.suggestedExecutor === 'string' && input.suggestedExecutor) row.suggestedExecutor = input.suggestedExecutor.slice(0, 60);
    if (typeof input.userAction === 'string' && input.userAction) row.userAction = input.userAction.slice(0, 40);
    if (Array.isArray(input.suggested)) row.suggested = summarizePlanSteps(input.suggested);
    if (Array.isArray(input.final)) row.final = summarizePlanSteps(input.final);
    if (input.signature && typeof input.signature === 'object' && !Array.isArray(input.signature)) row.signature = sanitizeSignature(input.signature);
    for (const key of ['ruleId', 'appliedAt', 'cancelledAt']) {
      if (typeof input[key] === 'string' && input[key]) row[key] = input[key].slice(0, key === 'ruleId' ? 100 : 40);
    }
    for (const key of ['autoType', 'autoMode']) {
      if (typeof input[key] === 'string' && input[key]) row[key] = input[key].slice(0, 30);
    }
    for (const key of ['autoAction', 'autoOriginal']) {
      if (typeof input[key] === 'string' && input[key]) row[key] = input[key].slice(0, 100);
    }
    if (typeof input.cancelReason === 'string' && input.cancelReason) row.cancelReason = input.cancelReason.slice(0, 120);
    if (Number.isSafeInteger(input.autoStepIndex) && input.autoStepIndex >= 0) row.autoStepIndex = Math.min(MAX_STEPS - 1, input.autoStepIndex);
    for (const key of ['autoApplied', 'applied', 'cancelled']) if (typeof input[key] === 'boolean') row[key] = input[key];
    const diff = sanitizeDiff(input.diff);
    if (diff) row.diff = diff;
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

  function findByPlanId(planId) {
    if (typeof planId !== 'string' || !planId) return null;
    return rows()
      .filter(row => row.ownerId === ownerId && row.kind === 'plan' && row.planId === planId)
      .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))[0] || null;
  }

  const UPDATABLE = new Set(['overriddenTo', 'overrideReason', 'outcome', 'costUsd', 'durationMs', 'final', 'userAction', 'diff', 'planId', 'taskId', 'ruleId', 'autoApplied', 'applied', 'appliedAt', 'cancelled', 'cancelledAt', 'cancelReason', 'autoType', 'autoMode', 'autoAction', 'autoOriginal', 'autoStepIndex', 'feedbackAt', 'feedbackNote']);

  function update(id, patch = {}) {
    const current = get(id);
    if (!current || current.ownerId !== ownerId) return null;
    const next = { ...current };
    for (const key of UPDATABLE) {
      if (patch[key] === undefined) continue;
      if (key === 'final') next.final = summarizePlanSteps(patch.final);
      else if (key === 'diff') {
        const clean = sanitizeDiff(patch.diff);
        if (clean) next.diff = clean;
      } else if (key === 'planId' || key === 'taskId') next[key] = String(patch[key]).slice(0, 100);
      else if (key === 'overriddenTo') next[key] = String(patch[key]).slice(0, 60);
      else if (key === 'overrideReason') next[key] = String(patch[key]).slice(0, 80);
      else if (key === 'outcome' || key === 'userAction') next[key] = String(patch[key]).slice(0, 40);
      else if (key === 'ruleId') next[key] = String(patch[key]).slice(0, 100);
      else if (key === 'appliedAt' || key === 'cancelledAt') next[key] = String(patch[key]).slice(0, 40);
      else if (key === 'cancelReason') next[key] = String(patch[key]).slice(0, 120);
      else if (key === 'feedbackAt') next[key] = String(patch[key]).slice(0, 40);
      else if (key === 'feedbackNote') next[key] = String(patch[key]).slice(0, 200);
      else if (key === 'autoType' || key === 'autoMode') next[key] = String(patch[key]).slice(0, 30);
      else if (key === 'autoAction' || key === 'autoOriginal') next[key] = String(patch[key]).slice(0, 100);
      else if (key === 'autoStepIndex') { if (Number.isSafeInteger(patch[key]) && patch[key] >= 0) next[key] = Math.min(MAX_STEPS - 1, patch[key]); }
      else if (['autoApplied', 'applied', 'cancelled'].includes(key)) { if (typeof patch[key] === 'boolean') next[key] = patch[key]; }
      else next[key] = patch[key];
    }
    store.put('decision-event', next);
    return next;
  }

  function cleanup(days = retentionDays) {
    const keep = Number.isSafeInteger(days) && days >= 0 ? days : DEFAULT_RETENTION_DAYS;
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

  return { record, list, get, findByPlanId, update, cleanup, hashTask, enabled: enabled === true, ownerId, retentionDays };
}
