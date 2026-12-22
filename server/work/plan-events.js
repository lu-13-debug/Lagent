import fs from 'node:fs';
import path from 'node:path';

// 计划状态追加事件（N17）：JSONL 只追加，不建表、不改旧 plan 字段。
// 读模型由事件重放得出；旧计划没有事件时调用方回退到存储里的 plan 记录。
export const PLAN_EVENT_TYPES = Object.freeze([
  'plan_created',
  'step_started',
  'step_verified',
  'step_failed',
  'approval_requested',
  'replanned',
  'rolled_back',
  'cancelled',
]);

const EVENT_TYPE_SET = new Set(PLAN_EVENT_TYPES);
const ACTIVE_STEP_STATUSES = ['awaiting_review', 'working', 'queued', 'waiting'];
const MAX_SUMMARY = 200;
const DEFAULT_FILE = 'plan-events.jsonl';

// 摘要只保留面向人的短句：去掉换行与控制字符，遮掉常见凭据形态，不写提示词全文。
export function sanitizePlanEventSummary(value, max = MAX_SUMMARY) {
  let text = typeof value === 'string' ? value : '';
  text = text.replace(/[\r\n\t]+/g, ' ').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  text = text
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***')
    .replace(/\b(sk|pk|rk)-[A-Za-z0-9_-]{6,}\b/g, '***')
    .replace(/\bgh[pousr]_[A-Za-z0-9]{8,}\b/g, '***')
    .replace(/\blgw_[A-Za-z0-9_-]{6,}\b/g, '***')
    .replace(/((?:access[_-]?token|refresh[_-]?token|token|secret|password|passwd|api[_-]?key|authorization|credential)\s*[:=]\s*)[^\s,;]+/gi, '$1***');
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

const SENSITIVE_DATA_KEY = /^(?:access[_-]?token|refresh[_-]?token|token|secret|passwd|password|api[_-]?key|authorization|credential)$/i;

function sanitizeDataValue(value, depth = 0) {
  if (typeof value === 'string') return sanitizePlanEventSummary(value, 240);
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (Array.isArray(value)) return depth > 2 ? [] : value.slice(0, 64).map(item => sanitizeDataValue(item, depth + 1));
  if (value && typeof value === 'object') {
    if (depth > 2) return null;
    return Object.fromEntries(Object.entries(value).slice(0, 32).map(([key, item]) => { const name = String(key).slice(0, 40); return [name, SENSITIVE_DATA_KEY.test(name) ? '***' : sanitizeDataValue(item, depth + 1)]; }));
  }
  return undefined;
}

function normalizeSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps
    .filter(step => step && typeof step === 'object' && typeof step.stepId === 'string' && step.stepId)
    .map((step, order) => ({
      stepId: step.stepId,
      index: Number.isSafeInteger(step.index) ? step.index : order,
      status: typeof step.status === 'string' && step.status ? step.status : 'waiting',
      dependsOn: Array.isArray(step.dependsOn) ? step.dependsOn.filter(item => Number.isSafeInteger(item)).slice(0, 16) : [],
      updatedAt: typeof step.updatedAt === 'string' ? step.updatedAt : null,
      startedAt: null,
      verifiedAt: null,
      failedAt: null,
      approvalRequestedAt: null,
      errorSummary: null,
    }))
    .sort((left, right) => left.index - right.index);
}

// 以步骤状态推导计划状态：与 engine.advancePlan 里的规则保持一致。
function derivePlanState(state) {
  const steps = state.steps;
  const activeIndex = steps.findIndex(step => ACTIVE_STEP_STATUSES.includes(step.status));
  state.currentStep = activeIndex >= 0 ? steps[activeIndex].index : Math.max(0, steps.length - 1);
  if (state.locked) return;
  if (activeIndex >= 0) { state.status = 'active'; return; }
  if (steps.length && steps.every(step => step.status === 'completed')) { state.status = 'completed'; return; }
  if (!steps.length) { state.status = 'active'; return; }
  const hasFailed = steps.some(step => step.status === 'failed');
  const anyCompleted = steps.some(step => step.status === 'completed');
  const anyCancelled = steps.some(step => step.status === 'cancelled');
  const blocked = steps.filter(step => step.status === 'blocked');
  const blockedByCancelled = blocked.every(step => step.dependsOn.length > 0 && step.dependsOn.some(index => steps.find(item => item.index === index)?.status === 'cancelled'));
  if (anyCancelled && !hasFailed && blockedByCancelled) state.status = 'cancelled';
  else state.status = anyCompleted ? 'partial' : 'failed';
}

function emptyState(planId) {
  return {
    planId,
    hasEvents: false,
    status: 'active',
    currentStep: 0,
    createdAt: null,
    updatedAt: null,
    goal: null,
    autoRun: null,
    projectId: null,
    projectChatId: null,
    replannedTo: null,
    replannedAt: null,
    cancelledAt: null,
    rolledBack: false,
    rolledBackAt: null,
    rollback: null,
    locked: false,
    steps: [],
    lastSeq: 0,
    eventCount: 0,
  };
}

function stepOf(state, stepId, stepIndex) {
  let step = state.steps.find(item => item.stepId === stepId);
  if (step) return step;
  const index = Number.isSafeInteger(stepIndex) ? stepIndex : state.steps.length;
  step = {
    stepId,
    index,
    status: 'waiting',
    dependsOn: [],
    updatedAt: null,
    startedAt: null,
    verifiedAt: null,
    failedAt: null,
    approvalRequestedAt: null,
    errorSummary: null,
  };
  state.steps.push(step);
  state.steps.sort((left, right) => left.index - right.index);
  return step;
}

function applyEvent(state, event) {
  const at = typeof event.at === 'string' && event.at ? event.at : null;
  const stepId = typeof event.stepId === 'string' && event.stepId ? event.stepId : null;
  const data = event.data && typeof event.data === 'object' && !Array.isArray(event.data) ? event.data : {};
  state.hasEvents = true;
  state.eventCount += 1;
  if (Number.isSafeInteger(event.seq)) state.lastSeq = Math.max(state.lastSeq, event.seq);
  switch (event.type) {
    case 'plan_created': {
      state.status = 'active';
      state.locked = false;
      state.createdAt = at || state.createdAt;
      state.updatedAt = at || state.updatedAt;
      if (typeof data.goal === 'string' && data.goal) state.goal = sanitizePlanEventSummary(data.goal, 120);
      if (typeof data.autoRun === 'boolean') state.autoRun = data.autoRun;
      if (typeof data.projectId === 'string') state.projectId = data.projectId;
      if (typeof data.projectChatId === 'string') state.projectChatId = data.projectChatId;
      const steps = normalizeSteps(data.steps);
      if (steps.length) state.steps = steps;
      if (Number.isSafeInteger(data.currentStep) && !steps.some(step => ACTIVE_STEP_STATUSES.includes(step.status))) state.currentStep = data.currentStep;
      if (at) state.steps.forEach(step => { step.updatedAt = step.updatedAt || at; });
      derivePlanState(state);
      return;
    }
    case 'step_started': {
      if (!stepId) return;
      const step = stepOf(state, stepId, event.stepIndex);
      step.status = 'working';
      step.startedAt = at || step.startedAt;
      step.updatedAt = at || step.updatedAt;
      step.errorSummary = null;
      if (at) state.updatedAt = at;
      derivePlanState(state);
      return;
    }
    case 'approval_requested': {
      if (!stepId) return;
      const step = stepOf(state, stepId, event.stepIndex);
      step.status = 'awaiting_review';
      step.approvalRequestedAt = at || step.approvalRequestedAt;
      step.updatedAt = at || step.updatedAt;
      if (at) state.updatedAt = at;
      derivePlanState(state);
      return;
    }
    case 'step_verified': {
      if (!stepId) return;
      const step = stepOf(state, stepId, event.stepIndex);
      step.status = 'completed';
      step.verifiedAt = at || step.verifiedAt;
      step.updatedAt = at || step.updatedAt;
      step.errorSummary = null;
      if (at) state.updatedAt = at;
      derivePlanState(state);
      return;
    }
    case 'step_failed': {
      if (!stepId) return;
      const step = stepOf(state, stepId, event.stepIndex);
      step.status = data.status === 'blocked' ? 'blocked' : 'failed';
      step.failedAt = at || step.failedAt;
      step.updatedAt = at || step.updatedAt;
      step.errorSummary = sanitizePlanEventSummary(event.summary || '');
      if (at) state.updatedAt = at;
      derivePlanState(state);
      return;
    }
    case 'cancelled': {
      if (stepId) {
        const step = stepOf(state, stepId, event.stepIndex);
        step.status = 'cancelled';
        step.updatedAt = at || step.updatedAt;
        if (at) state.updatedAt = at;
        derivePlanState(state);
        return;
      }
      state.status = 'cancelled';
      state.locked = true;
      state.cancelledAt = at || state.cancelledAt;
      state.updatedAt = at || state.updatedAt;
      for (const step of state.steps) {
        if (!['completed', 'failed', 'cancelled'].includes(step.status)) { step.status = 'cancelled'; step.updatedAt = at || step.updatedAt; }
      }
      return;
    }
    case 'replanned': {
      state.status = 'cancelled';
      state.locked = true;
      if (typeof data.replannedTo === 'string' && data.replannedTo) state.replannedTo = data.replannedTo;
      state.replannedAt = at || state.replannedAt;
      state.updatedAt = at || state.updatedAt;
      for (const step of state.steps) {
        if (!['completed', 'failed', 'cancelled'].includes(step.status)) { step.status = 'cancelled'; step.updatedAt = at || step.updatedAt; }
      }
      return;
    }
    case 'rolled_back': {
      state.rolledBack = true;
      state.rolledBackAt = at || state.rolledBackAt;
      state.rollback = { ok: data.ok !== false, results: Array.isArray(data.results) ? data.results.map(row => ({ step: row?.step ?? null, status: typeof row?.status === 'string' ? row.status : 'unknown' })).slice(0, 32) : [] };
      return;
    }
    default:
      return;
  }
}

// 异常恢复时（例如崩溃后工单已落盘但事件还没追加），按存储里的工单状态补齐缺失事件，保证重放一致。
export function diffPlanTicketEvents(readState, planId, steps, tickets) {
  if (!readState || !readState.hasEvents || !Array.isArray(steps) || !Array.isArray(tickets)) return [];
  const out = [];
  for (const step of steps) {
    const ticket = tickets.find(item => item?.id === step.ticketId);
    if (!ticket) continue;
    const known = readState.stepStatus?.[step.ticketId];
    const next = ticket.status;
    if (!known || known === next) continue;
    const base = { planId, stepId: ticket.id, stepIndex: step.index, at: ticket.updatedAt || null, actor: ticket.executor || 'plan', summary: ticket.summary || '' };
    if (next === 'completed') out.push({ ...base, type: 'step_verified' });
    else if (next === 'failed' || next === 'blocked') out.push({ ...base, type: 'step_failed', data: { status: next } });
    else if (next === 'cancelled') out.push({ ...base, type: 'cancelled', data: { scope: 'step' } });
    else if (next === 'awaiting_review') out.push({ ...base, type: 'approval_requested' });
    else if (next === 'working') out.push({ ...base, type: 'step_started' });
  }
  return out;
}

// 纯重放：输入事件数组，返回 { [planId]: 读模型状态 }。列表/详情/手机投影共用。
export function replayPlanEvents(events) {
  const states = new Map();
  for (const event of Array.isArray(events) ? events : []) {
    if (!event || typeof event !== 'object' || !EVENT_TYPE_SET.has(event.type) || typeof event.planId !== 'string' || !event.planId) continue;
    let state = states.get(event.planId);
    if (!state) { state = emptyState(event.planId); states.set(event.planId, state); }
    applyEvent(state, event);
  }
  return states;
}

function publicState(state) {
  if (!state || !state.hasEvents) return null;
  return {
    planId: state.planId,
    hasEvents: true,
    status: state.status,
    currentStep: state.currentStep,
    createdAt: state.createdAt,
    updatedAt: state.updatedAt,
    replannedTo: state.replannedTo,
    replannedAt: state.replannedAt,
    cancelledAt: state.cancelledAt,
    rolledBack: state.rolledBack,
    rolledBackAt: state.rolledBackAt,
    rollback: state.rollback,
    steps: state.steps.map(step => ({ stepId: step.stepId, index: step.index, status: step.status, updatedAt: step.updatedAt, startedAt: step.startedAt, verifiedAt: step.verifiedAt, failedAt: step.failedAt, approvalRequestedAt: step.approvalRequestedAt, errorSummary: step.errorSummary })),
    stepStatus: Object.fromEntries(state.steps.map(step => [step.stepId, step.status])),
    lastSeq: state.lastSeq,
    eventCount: state.eventCount,
  };
}

function validStoredEvent(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  if (typeof row.type !== 'string' || !EVENT_TYPE_SET.has(row.type)) return false;
  if (typeof row.planId !== 'string' || !row.planId) return false;
  if (row.at !== undefined && typeof row.at !== 'string') return false;
  return true;
}

// 追加式 JSONL 事件日志：读时跳过损坏/截断行；写失败进入内存待写队列，下次追加或 flush 重试。
export function createPlanEventLog(options = {}) {
  const dir = typeof options.dir === 'string' ? options.dir.trim() : '';
  const file = typeof options.file === 'string' && options.file.trim() ? options.file.trim() : DEFAULT_FILE;
  const filePath = dir ? path.join(dir, file) : null;
  const clock = typeof options.now === 'function' ? options.now : () => new Date().toISOString();
  const appendFile = typeof options.appendFile === 'function' ? options.appendFile : (target, payload) => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.appendFileSync(target, payload, 'utf8');
  };
  const readFile = typeof options.readFile === 'function' ? options.readFile : target => fs.readFileSync(target, 'utf8');
  const onError = typeof options.onError === 'function' ? options.onError : null;

  let events = [];
  let pending = [];
  let lastSeq = 0;
  let needsNewline = false;
  let corruptLines = 0;
  let lastError = null;
  let failedAttempts = 0;
  let statesCache = null;
  let loadedSignature = '';

  function fileSignature() {
    if (!filePath) return '';
    try { const stat = fs.statSync(filePath); return `${stat.size}:${stat.mtimeMs}`; } catch { return ''; }
  }

  function load() {
    events = [];
    corruptLines = 0;
    needsNewline = false;
    if (!filePath) { loadedSignature = ''; return; }
    let raw = '';
    try { raw = readFile(filePath, 'utf8'); } catch (error) {
      loadedSignature = '';
      if (error?.code === 'ENOENT') return;
      lastError = sanitizePlanEventSummary(String(error?.message || '读取计划事件失败'));
      return;
    }
    loadedSignature = fileSignature();
    if (typeof raw !== 'string' || !raw) return;
    needsNewline = !raw.endsWith('\n');
    let maxSeq = 0;
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); } catch { corruptLines += 1; continue; }
      if (!validStoredEvent(row)) { corruptLines += 1; continue; }
      events.push(row);
      if (Number.isSafeInteger(row.seq)) maxSeq = Math.max(maxSeq, row.seq);
    }
    lastSeq = Math.max(lastSeq, maxSeq);
  }
  load();

  // 其他实例/进程可能向同一文件追加；文件签名变化时重读，跳过损坏行。
  function refresh() {
    if (!filePath) return;
    if (fileSignature() === loadedSignature) return;
    load();
    statesCache = null;
  }

  function rebuild() {
    statesCache = replayPlanEvents(allEvents());
  }
  function allEvents() {
    return pending.length ? [...events, ...pending] : events;
  }
  function verifyAndNormalize(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('计划事件必须为对象');
    if (!EVENT_TYPE_SET.has(input.type)) throw new TypeError(`未知的计划事件类型：${String(input.type)}`);
    if (typeof input.planId !== 'string' || !input.planId.trim()) throw new TypeError('计划事件缺少 planId');
    const stepId = typeof input.stepId === 'string' && input.stepId.trim() ? input.stepId.trim() : null;
    const stepIndex = Number.isSafeInteger(input.stepIndex) ? input.stepIndex : null;
    const data = input.data && typeof input.data === 'object' && !Array.isArray(input.data) ? sanitizeDataValue(input.data) : undefined;
    return {
      seq: lastSeq + 1,
      type: input.type,
      planId: input.planId.trim(),
      stepId,
      stepIndex,
      at: typeof input.at === 'string' && input.at ? input.at : clock(),
      actor: typeof input.actor === 'string' && input.actor.trim() ? input.actor.trim().slice(0, 60) : 'system',
      summary: sanitizePlanEventSummary(input.summary || ''),
      ...(data ? { data } : {}),
    };
  }

  function flush() {
    if (!pending.length) return true;
    statesCache = null;
    if (!filePath) {
      events.push(...pending);
      pending = [];
      return true;
    }
    try {
      const payload = `${needsNewline ? '\n' : ''}${pending.map(event => JSON.stringify(event)).join('\n')}\n`;
      appendFile(filePath, payload);
      events.push(...pending);
      pending = [];
      needsNewline = false;
      loadedSignature = fileSignature();
      lastError = null;
      failedAttempts = 0;
      return true;
    } catch (error) {
      lastError = sanitizePlanEventSummary(String(error?.message || '计划事件追加失败'));
      failedAttempts += 1;
      if (onError) { try { onError(error); } catch { /* 记录失败不影响主流程 */ } }
      return false;
    }
  }

  // 追加失败不抛错：事件留在内存队列里，保证当前进程读模型一致，下次追加/读取时重试落盘。
  function append(input) {
    const event = verifyAndNormalize(input);
    lastSeq = event.seq;
    pending.push(event);
    statesCache = null;
    flush();
    return event;
  }

  function listEvents(filter = {}) {
    refresh();
    const planId = typeof filter?.planId === 'string' ? filter.planId : '';
    const type = typeof filter?.type === 'string' ? filter.type : '';
    const types = Array.isArray(filter?.types) ? new Set(filter.types) : null;
    return allEvents().filter(event => (!planId || event.planId === planId) && (!type || event.type === type) && (!types || types.has(event.type)));
  }

  function readState(planId) {
    if (typeof planId !== 'string' || !planId) return null;
    refresh();
    if (pending.length) flush();
    if (!statesCache) rebuild();
    return publicState(statesCache.get(planId));
  }

  function replay() {
    refresh();
    if (pending.length) flush();
    rebuild();
    return [...statesCache.values()].map(publicState).filter(Boolean);
  }

  function status() {
    return { filePath, file, persisted: Boolean(filePath), pending: pending.length, events: events.length, lastSeq, corruptLines, lastError, failedAttempts };
  }

  return { append, flush, listEvents, readState, replay, status, filePath };
}
