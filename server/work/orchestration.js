import { randomUUID } from 'node:crypto';

// P1-1：编排协议。Task 是工作项，Dispatch 是一次执行尝试，Message 是邮箱，Gate 是显式闸门。
// 默认关闭（LAGENT_ORCH_PROTOCOL=1 才注册路由），旧调度路径不受影响；ticket 仍是审计真相。
export const TASK_STATUSES = Object.freeze(['ready', 'dispatched', 'blocked', 'completed', 'failed', 'cancelled']);
export const DISPATCH_STATUSES = Object.freeze(['starting', 'live', 'settled', 'unverifiable', 'stale']);
export const MESSAGE_KINDS = Object.freeze(['status', 'question', 'answer', 'worker_done', 'escalation', 'heartbeat']);

const OUTCOMES = new Set(['succeeded', 'failed']);
const DECISIONS = new Set(['allow', 'deny']);
const DEFAULT_UNVERIFIABLE_MS = 90 * 1000;

function orchestrationError(message, status = 400, code = 'ORCH_INVALID') {
  return Object.assign(new Error(message), { status, code });
}

function text(value, max = 2000) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function publicTask(task) {
  return {
    id: task.id,
    runId: task.runId,
    title: task.title,
    ...(task.ticketId ? { ticketId: task.ticketId } : {}),
    status: task.status,
    dependsOn: task.dependsOn || [],
    ...(task.gateId ? { gateId: task.gateId } : {}),
    ...(task.currentDispatchId ? { currentDispatchId: task.currentDispatchId } : {}),
    ...(task.reason ? { reason: task.reason } : {}),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt
  };
}

function publicDispatch(dispatch) {
  return {
    id: dispatch.id,
    taskId: dispatch.taskId,
    runId: dispatch.runId,
    status: dispatch.status,
    ...(dispatch.executorId ? { executorId: dispatch.executorId } : {}),
    ...(dispatch.workerId ? { workerId: dispatch.workerId } : {}),
    ...(dispatch.workspaceId ? { workspaceId: dispatch.workspaceId } : {}),
    ...(dispatch.outcome ? { outcome: dispatch.outcome } : {}),
    ...(dispatch.exitCode !== undefined ? { exitCode: dispatch.exitCode } : {}),
    ...(dispatch.summary ? { summary: dispatch.summary } : {}),
    ...(dispatch.reason ? { reason: dispatch.reason } : {}),
    awaitingQuestion: Boolean(dispatch.awaitingQuestion),
    startedAt: dispatch.startedAt,
    lastHeartbeatAt: dispatch.lastHeartbeatAt,
    ...(dispatch.settledAt ? { settledAt: dispatch.settledAt } : {})
  };
}

function publicGate(gate) {
  return {
    id: gate.id,
    taskId: gate.taskId,
    runId: gate.runId,
    title: gate.title,
    status: gate.status,
    ...(gate.decision ? { decision: gate.decision } : {}),
    ...(gate.decidedBy ? { decidedBy: gate.decidedBy } : {}),
    ...(gate.note ? { note: gate.note } : {}),
    createdAt: gate.createdAt,
    ...(gate.resolvedAt ? { resolvedAt: gate.resolvedAt } : {})
  };
}

function publicMessage(message) {
  return {
    id: message.id,
    kind: message.kind,
    from: message.from,
    body: message.body,
    ...(message.taskId ? { taskId: message.taskId } : {}),
    ...(message.dispatchId ? { dispatchId: message.dispatchId } : {}),
    ...(message.payload ? { payload: message.payload } : {}),
    createdAt: message.createdAt
  };
}

export function createOrchestrationService(store, {
  publish = () => {},
  clock = () => new Date().toISOString(),
  now = () => Date.now(),
  unverifiableMs = DEFAULT_UNVERIFIABLE_MS
} = {}) {
  if (!store?.put || !store?.list) throw new TypeError('编排协议需要 Store');

  const tasks = () => store.list('orch-task');
  const dispatchList = () => store.list('orch-dispatch');
  const messages = () => store.list('orch-message');
  const gateList = () => store.list('orch-gate');
  const getTask = id => {
    const task = store.get('orch-task', String(id || ''));
    if (!task) throw orchestrationError('任务不存在', 404, 'TASK_NOT_FOUND');
    return task;
  };
  const getDispatch = id => {
    const dispatch = store.get('orch-dispatch', String(id || ''));
    if (!dispatch) throw orchestrationError('执行尝试不存在', 404, 'DISPATCH_NOT_FOUND');
    return dispatch;
  };
  const getGate = id => {
    const gate = store.get('orch-gate', String(id || ''));
    if (!gate) throw orchestrationError('闸门不存在', 404, 'GATE_NOT_FOUND');
    return gate;
  };

  const emit = (eventType, { runId, taskId, payload }) => {
    try { publish({ type: 'orchestration', eventType, runId, ...(taskId ? { taskId } : {}), payload }); }
    catch { /* 推送失败不影响落库。 */ }
  };

  function putTask(task) {
    store.put('orch-task', task);
    emit('task', { runId: task.runId, taskId: task.id, payload: publicTask(task) });
    return task;
  }
  function putDispatch(dispatch) {
    store.put('orch-dispatch', dispatch);
    emit('dispatch', { runId: dispatch.runId, taskId: dispatch.taskId, payload: publicDispatch(dispatch) });
    return dispatch;
  }
  function putGate(gate) {
    store.put('orch-gate', gate);
    emit('gate', { runId: gate.runId, taskId: gate.taskId, payload: publicGate(gate) });
    return gate;
  }

  function message({ taskId = '', dispatchId = '', runId = '', from = 'worker', kind, body = '', payload = undefined }) {
    if (!MESSAGE_KINDS.includes(kind)) throw orchestrationError('消息类型无效');
    const record = {
      id: randomUUID(),
      taskId,
      dispatchId,
      runId,
      from: ['worker', 'coordinator', 'system'].includes(from) ? from : 'worker',
      kind,
      body: text(body),
      ...(payload && typeof payload === 'object' ? { payload } : {}),
      createdAt: clock()
    };
    store.put('orch-message', record);
    emit('message', { runId, taskId, payload: publicMessage(record) });
    return record;
  }

  function createTask({ runId, title, ticketId = '', dependsOn = [], gate = null } = {}) {
    const run = text(runId, 128);
    const name = text(title, 200);
    if (!run || !name) throw orchestrationError('需要 runId 和 title');
    for (const dependency of dependsOn) if (!store.get('orch-task', String(dependency))) throw orchestrationError(`依赖任务不存在：${dependency}`, 404, 'TASK_NOT_FOUND');
    const at = clock();
    const task = {
      id: randomUUID(),
      runId: run,
      title: name,
      ...(text(ticketId, 128) ? { ticketId: text(ticketId, 128) } : {}),
      status: 'ready',
      dependsOn: [...new Set(dependsOn.map(String))],
      createdAt: at,
      updatedAt: at
    };
    putTask(task);
    if (gate) createGate(task.id, { title: typeof gate === 'string' ? gate : '等待决策' });
    return publicTask(getTask(task.id));
  }

  function createGate(taskId, { title = '等待决策' } = {}) {
    const task = getTask(taskId);
    const existing = task.gateId ? store.get('orch-gate', task.gateId) : null;
    if (existing?.status === 'open') throw orchestrationError('该任务已有未决议的闸门', 409, 'GATE_OPEN');
    const at = clock();
    const gate = {
      id: randomUUID(),
      taskId: task.id,
      runId: task.runId,
      title: text(title, 200) || '等待决策',
      status: 'open',
      createdAt: at
    };
    putGate(gate);
    if (!['completed', 'cancelled'].includes(task.status)) {
      putTask({ ...task, status: 'blocked', gateId: gate.id, updatedAt: at });
    }
    return publicGate(gate);
  }

  function resolveGate(gateId, { decision, by = 'desktop', note = '' } = {}) {
    const gate = getGate(gateId);
    if (!DECISIONS.has(decision)) throw orchestrationError('decision 只能是 allow 或 deny');
    if (gate.status === 'resolved') {
      if (gate.decision === decision) return publicGate(gate);
      throw orchestrationError('闸门已经按另一种决定关闭，不能改写', 409, 'GATE_CONFLICT');
    }
    if (gate.status !== 'open') throw orchestrationError('闸门已关闭', 409, 'GATE_CLOSED');
    const resolved = {
      ...gate,
      status: 'resolved',
      decision,
      decidedBy: text(by, 120) || 'desktop',
      ...(text(note, 500) ? { note: text(note, 500) } : {}),
      resolvedAt: clock()
    };
    putGate(resolved);
    const task = getTask(gate.taskId);
    if (task.gateId === gate.id) {
      const next = {
        ...task,
        status: decision === 'allow' ? 'ready' : 'cancelled',
        gateId: undefined,
        updatedAt: clock(),
        ...(decision === 'deny' ? { reason: '闸门被拒绝' } : {})
      };
      delete next.gateId;
      putTask(next);
      message({ taskId: task.id, runId: task.runId, from: 'system', kind: 'status', body: decision === 'allow' ? '闸门已放行' : '闸门被拒绝，任务取消' });
    }
    return publicGate(resolved);
  }

  function dispatch(taskId, { executorId = '', workerId = '', workspaceId = '' } = {}) {
    const task = getTask(taskId);
    if (task.gateId) {
      const gate = store.get('orch-gate', task.gateId);
      if (gate?.status === 'open') throw orchestrationError('闸门未决议，任务不能派发', 409, 'GATE_OPEN');
    }
    if (task.status === 'completed') throw orchestrationError('任务已完成，不能重复派发', 409, 'TASK_COMPLETED');
    if (task.status === 'cancelled') throw orchestrationError('任务已取消', 409, 'TASK_CANCELLED');
    const unmet = (task.dependsOn || []).filter(id => store.get('orch-task', id)?.status !== 'completed');
    if (unmet.length) throw orchestrationError(`依赖任务尚未完成：${unmet.join(', ')}`, 409, 'DEPENDENCY_PENDING');
    if (task.currentDispatchId) {
      const current = store.get('orch-dispatch', task.currentDispatchId);
      if (current && ['starting', 'live'].includes(current.status)) throw orchestrationError('上一次尝试仍在进行', 409, 'DISPATCH_ACTIVE');
    }
    const at = clock();
    const attempt = {
      id: randomUUID(),
      taskId: task.id,
      runId: task.runId,
      ...(text(executorId, 128) ? { executorId: text(executorId, 128) } : {}),
      ...(text(workerId, 128) ? { workerId: text(workerId, 128) } : {}),
      ...(text(workspaceId, 128) ? { workspaceId: text(workspaceId, 128) } : {}),
      status: 'starting',
      startedAt: at,
      lastHeartbeatAt: at
    };
    putDispatch(attempt);
    putTask({ ...task, status: 'dispatched', currentDispatchId: attempt.id, updatedAt: at });
    message({ taskId: task.id, dispatchId: attempt.id, runId: task.runId, from: 'system', kind: 'status', body: '已派发，等待 worker 启动' });
    return publicDispatch(attempt);
  }

  function activeDispatch(dispatchId) {
    const attempt = getDispatch(dispatchId);
    const task = getTask(attempt.taskId);
    if (task.currentDispatchId !== attempt.id) return { attempt, task, current: false };
    return { attempt, task, current: true };
  }

  function heartbeat(dispatchId) {
    const { attempt, task, current } = activeDispatch(dispatchId);
    if (!current) throw orchestrationError('不是当前尝试，心跳忽略', 409, 'DISPATCH_STALE');
    if (!['starting', 'live'].includes(attempt.status)) throw orchestrationError('尝试已结束', 409, 'DISPATCH_SETTLED');
    const next = { ...attempt, status: 'live', lastHeartbeatAt: clock() };
    putDispatch(next);
    return publicDispatch(next);
  }

  function workerMessage(dispatchId, input = {}) {
    const kind = input.kind;
    const body = text(input.body, 2000);
    if (!MESSAGE_KINDS.includes(kind) || kind === 'worker_done' || kind === 'escalation') throw orchestrationError('请通过 worker_done 结算，或使用 status/question/answer/heartbeat');
    const { attempt, task, current } = activeDispatch(dispatchId);
    if (!current) return { stale: true, message: '旧尝试的消息已记录，不改变任务状态', task: publicTask(task) };
    if (kind === 'heartbeat') return { dispatch: heartbeat(dispatchId) };
    if (kind === 'status') {
      const next = { ...attempt, status: input.status === 'live' ? 'live' : attempt.status, lastHeartbeatAt: clock() };
      putDispatch(next);
      message({ taskId: task.id, dispatchId: attempt.id, runId: task.runId, from: 'worker', kind, body });
      return { dispatch: publicDispatch(next) };
    }
    if (kind === 'question') {
      const next = { ...attempt, awaitingQuestion: true, lastHeartbeatAt: clock() };
      putDispatch(next);
      message({ taskId: task.id, dispatchId: attempt.id, runId: task.runId, from: 'worker', kind, body });
      return { dispatch: publicDispatch(next), question: body };
    }
    // answer：只对当前尝试生效，清掉待回答标记。
    const next = { ...attempt, awaitingQuestion: false, lastHeartbeatAt: clock() };
    putDispatch(next);
    message({ taskId: task.id, dispatchId: attempt.id, runId: task.runId, from: 'coordinator', kind, body });
    return { dispatch: publicDispatch(next) };
  }

  function answer(dispatchId, body) {
    return workerMessage(dispatchId, { kind: 'answer', body });
  }

  function workerDone(dispatchId, input = {}) {
    const outcome = input.outcome;
    if (!OUTCOMES.has(outcome)) throw orchestrationError('outcome 只能是 succeeded 或 failed');
    const exitCode = Number.isSafeInteger(input.exitCode) ? input.exitCode : undefined;
    const confirmed = exitCode !== undefined || input.confirmedExit === true;
    if (!confirmed) throw orchestrationError('worker_done 必须带退出码或确认进程已退出', 409, 'EXIT_UNCONFIRMED');
    const { attempt, task, current } = activeDispatch(dispatchId);
    if (input.taskId && input.taskId !== task.id) throw orchestrationError('taskId 与尝试不一致', 409, 'TASK_MISMATCH');
    if (!current || !['starting', 'live'].includes(attempt.status)) {
      // 旧尝试迟到的结算：只记录，不改任务；这是重试后最常见的事故来源。
      if (['starting', 'live'].includes(attempt.status)) putDispatch({ ...attempt, status: 'stale', reason: '旧尝试迟到的 worker_done' });
      message({ taskId: task.id, dispatchId: attempt.id, runId: task.runId, from: 'system', kind: 'escalation', body: '旧尝试的完成回报已忽略' });
      return { stale: true, task: publicTask(getTask(task.id)) };
    }
    const at = clock();
    const settled = {
      ...attempt,
      status: 'settled',
      outcome,
      ...(exitCode !== undefined ? { exitCode } : {}),
      ...(text(input.summary, 1000) ? { summary: text(input.summary, 1000) } : {}),
      awaitingQuestion: false,
      settledAt: at
    };
    putDispatch(settled);
    const next = {
      ...task,
      status: outcome === 'succeeded' ? 'completed' : 'failed',
      currentDispatchId: undefined,
      updatedAt: at,
      ...(outcome === 'failed' && text(input.summary, 500) ? { reason: text(input.summary, 500) } : {})
    };
    delete next.currentDispatchId;
    putTask(next);
    message({ taskId: task.id, dispatchId: attempt.id, runId: task.runId, from: 'worker', kind: 'worker_done', body: text(input.summary, 1000), payload: { outcome, ...(exitCode !== undefined ? { exitCode } : {}) } });
    return { dispatch: publicDispatch(settled), task: publicTask(getTask(task.id)) };
  }

  // 心跳/启动超时：标 unverifiable 并把任务退回 ready，绝不把「失联」当成「已退出」。
  function sweep() {
    const cutoff = now() - Math.max(1000, Number(unverifiableMs) || DEFAULT_UNVERIFIABLE_MS);
    const changed = [];
    for (const attempt of dispatchList()) {
      if (!['starting', 'live'].includes(attempt.status)) continue;
      const last = Date.parse(attempt.lastHeartbeatAt || attempt.startedAt || '');
      if (!Number.isFinite(last) || last > cutoff) continue;
      const lost = { ...attempt, status: 'unverifiable', reason: '心跳超时，未确认进程退出', lastHeartbeatAt: clock() };
      putDispatch(lost);
      const task = store.get('orch-task', attempt.taskId);
      if (task?.currentDispatchId === attempt.id) {
        const next = { ...task, status: 'ready', updatedAt: clock(), reason: '执行尝试失联，等待重新派发' };
        delete next.currentDispatchId;
        putTask(next);
      }
      message({ taskId: attempt.taskId, dispatchId: attempt.id, runId: attempt.runId, from: 'system', kind: 'escalation', body: '执行尝试失联，请确认进程状态后重新派发' });
      changed.push(publicDispatch(lost));
    }
    return changed;
  }

  function startMaintenance(intervalMs = 30_000) {
    const timer = setInterval(() => { try { sweep(); } catch { /* 巡检失败下一轮再试 */ } }, intervalMs);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  function workers(runId) {
    const runTasks = tasks().filter(task => task.runId === runId);
    const taskIds = new Set(runTasks.map(task => task.id));
    const attempts = dispatchList().filter(attempt => taskIds.has(attempt.taskId));
    const latestMessages = messages().filter(entry => taskIds.has(entry.taskId)).slice(0, 50).map(publicMessage);
    return {
      runId,
      tasks: runTasks.map(task => ({
        ...publicTask(task),
        attempts: attempts.filter(attempt => attempt.taskId === task.id).map(publicDispatch)
      })),
      gates: gateList().filter(gate => gate.runId === runId).map(publicGate),
      messages: latestMessages
    };
  }

  function listMessages(dispatchId, limit = 100) {
    getDispatch(dispatchId);
    return messages().filter(entry => entry.dispatchId === dispatchId).slice(0, Math.min(Math.max(Number(limit) || 100, 1), 200)).map(publicMessage);
  }

  return { createTask, createGate, resolveGate, dispatch, workerMessage, answer, workerDone, heartbeat, sweep, startMaintenance, workers, listMessages };
}
