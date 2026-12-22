import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { PLAN_EVENT_TYPES, createPlanEventLog, diffPlanTicketEvents, replayPlanEvents, sanitizePlanEventSummary } from './work/plan-events.js';
import { publicPlan } from './application/plan/projection.js';
import { createTempDir, removeTempDir } from './test-temp.js';

async function waitFor(predicate, message = '等待条件超时', timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(message);
}

function fixture(t, options = {}) {
  const dir = createTempDir('lagent-plan-events-');
  const store = new Store(dir);
  const executor = {
    id: 'terminal',
    name: '受控终端',
    kind: 'terminal',
    available: true,
    concurrency: [],
    setConcurrency() {},
    start(ticket, assignment) {
      const task = { id: assignment.id, status: 'running', goal: ticket.command };
      store.put('task', task);
      return task;
    },
    get: id => (id && store.get('task', id)) || null,
    resume() {},
    approve() {},
    stop() {}
  };
  const engine = createWorkEngine(store, executor, () => {}, {
    env: { ...process.env, LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1', LAGENT_PLAN_REPLAN: '1' },
    ...options
  });
  engine.updatePolicy({ requireApproval: true, allowedExecutors: ['terminal'] });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  return { dir, store, engine, eventFile: path.join(dir, 'plan-events.jsonl') };
}

function readEvents(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
}

const step = (text, extra = {}) => ({ executorId: 'terminal', text, ...extra });

async function completeWork(f, ticketId) {
  if (f.engine.detail(ticketId).ticket.status === 'awaiting_review') f.engine.action(ticketId, 'approve');
  await waitFor(() => f.engine.detail(ticketId).ticket.status === 'working', '工单未进入执行中');
  const assignment = f.engine.detail(ticketId).assignments[0];
  const task = f.store.get('task', assignment.sessionId);
  f.store.put('task', { ...task, status: 'completed', report: { id: `report-${ticketId}`, summary: '完成' } });
  await waitFor(() => f.engine.detail(ticketId).ticket.status === 'completed', '工单未进入已完成');
}

async function failWork(f, ticketId, error = '模拟失败') {
  if (f.engine.detail(ticketId).ticket.status === 'awaiting_review') f.engine.action(ticketId, 'approve');
  await waitFor(() => f.engine.detail(ticketId).ticket.status === 'working', '工单未进入执行中');
  const assignment = f.engine.detail(ticketId).assignments[0];
  const task = f.store.get('task', assignment.sessionId);
  f.store.put('task', { ...task, status: 'failed', error });
  await waitFor(() => f.engine.detail(ticketId).ticket.status === 'failed', '工单未进入失败');
}

test('事件日志脱敏摘要与数据，类型白名单完整', () => {
  assert.deepEqual([...PLAN_EVENT_TYPES], ['plan_created', 'step_started', 'step_verified', 'step_failed', 'approval_requested', 'replanned', 'rolled_back', 'cancelled']);
  const redacted = sanitizePlanEventSummary('调用 token=supersecret123\nAuthorization: Bearer abc.def.ghi');
  assert.equal(redacted.includes('supersecret123'), false);
  assert.equal(redacted.includes('abc.def.ghi'), false);
  assert.match(redacted, /token=\*\*\*/);
});

test('追加事件：顺序递增、损坏尾部行容错、重试后落盘且重放一致', t => {
  const dir = createTempDir('lagent-plan-event-log-');
  t.after(() => removeTempDir(dir));
  const file = path.join(dir, 'plan-events.jsonl');
  const first = { seq: 1, type: 'plan_created', planId: 'plan-a', stepId: null, stepIndex: null, at: '2026-12-22T00:00:00.000Z', actor: 'user', summary: '目标', data: { goal: '目标', autoRun: false, steps: [{ stepId: 't1', index: 0, status: 'awaiting_review', dependsOn: [] }] } };
  fs.writeFileSync(file, `${JSON.stringify(first)}\n{"seq":2,"type":"step_started","planId":"plan-a","stepId":"t1"`, 'utf8');

  let failures = 0;
  const log = createPlanEventLog({
    dir,
    appendFile(target, payload) {
      if (failures < 2) { failures += 1; throw new Error('磁盘暂时不可写'); }
      fs.appendFileSync(target, payload, 'utf8');
    }
  });
  assert.equal(log.status().corruptLines, 1);
  assert.equal(log.readState('plan-a').status, 'active');

  const started = log.append({ type: 'step_started', planId: 'plan-a', stepId: 't1', stepIndex: 0, at: '2026-12-22T00:00:01.000Z', actor: 'terminal', summary: '开始', data: { token: 'supersecret' } });
  assert.equal(started.seq, 2);
  assert.equal(started.data.token.includes('supersecret'), false);
  assert.equal(log.status().pending, 1);
  assert.equal(log.status().persisted, true);
  assert.equal(log.readState('plan-a').stepStatus.t1, 'working', '追加失败时读模型仍包含内存待写事件');

  assert.equal(log.flush(), true);
  assert.equal(log.status().pending, 0);
  const verified = log.append({ type: 'step_verified', planId: 'plan-a', stepId: 't1', stepIndex: 0, at: '2026-12-22T00:00:02.000Z', actor: 'terminal', summary: '完成' });
  assert.equal(verified.seq, 3);

  const reloaded = createPlanEventLog({ dir });
  assert.equal(reloaded.status().corruptLines, 1, '损坏行被跳过但不阻断其余事件');
  const events = reloaded.listEvents({ planId: 'plan-a' });
  assert.deepEqual(events.map(event => event.seq), [1, 2, 3]);
  const state = reloaded.readState('plan-a');
  assert.equal(state.status, 'completed');
  assert.deepEqual(state.stepStatus, { t1: 'completed' });
  const replay = replayPlanEvents(events);
  assert.equal(replay.get('plan-a').status, 'completed');
  assert.equal(replay.get('plan-a').currentStep, 0);
  assert.equal(reloaded.readState('plan-without-events'), null);
});

test('计划事件顺序完整，重放与引擎读模型一致且不含提示词与密钥', async t => {
  const f = fixture(t);
  const secretPrompt = 'TOP_SECRET_PROMPT 只发送给执行器 token=supersecret123';
  const plan = f.engine.plan({
    goal: '完成两步 token=supersecret123',
    autoRun: false,
    steps: [step(secretPrompt), step('第二步', { dependsOn: [0] })]
  });
  let events = readEvents(f.eventFile);
  assert.deepEqual(events.map(event => event.type), ['plan_created', 'approval_requested']);
  assert.equal(events[0].planId, plan.id);
  assert.equal(events[0].stepId, null);
  assert.equal(typeof events[0].at, 'string');
  assert.equal(events[0].actor, 'user');
  assert.equal(events[0].summary.includes('supersecret123'), false);
  assert.equal(JSON.stringify(events).includes(secretPrompt), false, '事件不能写出提示词全文');
  assert.equal(JSON.stringify(events).includes('supersecret123'), false, '事件不能写出密钥');

  await completeWork(f, plan.steps[0].ticketId);
  await completeWork(f, plan.steps[1].ticketId);
  events = readEvents(f.eventFile);
  assert.deepEqual(events.map(event => event.type), [
    'plan_created', 'approval_requested', 'step_started', 'step_verified',
    'approval_requested', 'step_started', 'step_verified'
  ]);
  assert.deepEqual(events.map(event => event.seq), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(events.filter(event => event.stepId === plan.steps[0].ticketId).map(event => event.type), ['approval_requested', 'step_started', 'step_verified']);
  assert.deepEqual(events.filter(event => event.stepId === plan.steps[1].ticketId).map(event => event.type), ['approval_requested', 'step_started', 'step_verified']);
  for (const event of events) {
    assert.equal(event.planId, plan.id);
    assert.equal(typeof event.actor, 'string');
    assert.ok(event.actor.length > 0);
    assert.equal(typeof event.at, 'string');
  }
  const state = replayPlanEvents(events).get(plan.id);
  const detail = f.engine.getPlan(plan.id);
  assert.equal(state.status, 'completed');
  assert.equal(detail.status, 'completed');
  assert.equal(state.currentStep, detail.currentStep);
  assert.deepEqual(state.steps.map(item => item.status), detail.steps.map(item => item.status));
  assert.equal(state.updatedAt, detail.updatedAt);
});

test('步骤失败与阻塞事件可重放，旧计划无事件时回退存储字段', async t => {
  const f = fixture(t);
  const plan = f.engine.plan({ goal: '失败计划', autoRun: false, steps: [step('第一步'), step('第二步', { dependsOn: [0] })] });
  await failWork(f, plan.steps[0].ticketId);
  await waitFor(() => f.engine.getPlan(plan.id).status === 'failed', '计划未进入失败');
  const events = readEvents(f.eventFile).filter(event => event.planId === plan.id);
  const failedEvents = events.filter(event => event.type === 'step_failed');
  assert.deepEqual(failedEvents.map(event => event.stepId), [plan.steps[0].ticketId, plan.steps[1].ticketId]);
  assert.deepEqual(failedEvents.map(event => event.data.status), ['failed', 'blocked']);
  const state = replayPlanEvents(events).get(plan.id);
  const detail = f.engine.getPlan(plan.id);
  assert.equal(state.status, 'failed');
  assert.equal(detail.status, 'failed');
  assert.equal(state.currentStep, detail.currentStep);
  assert.deepEqual(state.steps.map(item => item.status), detail.steps.map(item => item.status));

  // 没有追加事件的旧计划仍按旧字段对外投影。
  f.store.put('work-plan', { id: 'legacy-plan', goal: '旧计划', status: 'partial', autoRun: false, currentStep: 1, steps: [{ index: 0, ticketId: 'legacy-t0', executorId: 'terminal', title: '一', dependsOn: [] }, { index: 1, ticketId: 'legacy-t1', executorId: 'terminal', title: '二', dependsOn: [0] }], createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
  const legacy = f.engine.getPlan('legacy-plan');
  assert.equal(legacy.status, 'partial');
  assert.equal(legacy.currentStep, 1);
  assert.equal(legacy.totalSteps, 2);
  assert.equal(replayPlanEvents(events).has('legacy-plan'), false);
});

test('取消、重规划与回滚事件都写入日志并可重放', async t => {
  const f = fixture(t, {
    planner: async () => ({ steps: [{ executorId: 'terminal', text: '新第一步' }, { executorId: 'terminal', text: '新第二步' }] })
  });
  const plan = f.engine.plan({ goal: '取消后重规划', autoRun: false, steps: [step('第一步', { compensate: { command: 'node undo.js' } }), step('第二步', { dependsOn: [0] })] });
  await completeWork(f, plan.steps[0].ticketId);
  const cancelled = f.engine.cancelPlan(plan.id);
  assert.equal(cancelled.status, 'cancelled');
  let events = readEvents(f.eventFile);
  const cancelEvent = events.find(event => event.type === 'cancelled' && event.planId === plan.id);
  assert.ok(cancelEvent);
  assert.equal(cancelEvent.stepId, null);
  assert.equal(cancelEvent.actor, 'user');
  assert.equal(replayPlanEvents(events).get(plan.id).status, 'cancelled');

  const replanned = await f.engine.replanPlan(plan.id, { reason: '换一种拆分方式' });
  events = readEvents(f.eventFile);
  const replannedEvent = events.find(event => event.type === 'replanned' && event.planId === plan.id);
  assert.ok(replannedEvent);
  assert.equal(replannedEvent.data.replannedTo, replanned.plan.id);
  assert.ok(events.some(event => event.type === 'plan_created' && event.planId === replanned.plan.id));
  const oldState = replayPlanEvents(events).get(plan.id);
  assert.equal(oldState.status, 'cancelled');
  assert.equal(oldState.replannedTo, replanned.plan.id);
  assert.equal(f.engine.getPlan(plan.id).replannedTo, replanned.plan.id);

  const rollback = await f.engine.rollbackPlan(plan.id);
  assert.ok(Array.isArray(rollback.results));
  events = readEvents(f.eventFile);
  const rolledBack = events.find(event => event.type === 'rolled_back' && event.planId === plan.id);
  assert.ok(rolledBack);
  assert.equal(rolledBack.stepId, null);
  assert.equal(typeof rolledBack.data.ok, 'boolean');
  const replayState = replayPlanEvents(events).get(plan.id);
  assert.equal(replayState.rolledBack, true);
  assert.equal(replayState.status, 'cancelled');
  assert.equal(replayState.replannedTo, replanned.plan.id);
});

test('事件追加持续失败不打断计划流程，恢复后可重试补齐', async t => {
  let failWrites = 3;
  const dir = createTempDir('lagent-plan-event-fail-');
  const log = createPlanEventLog({
    dir,
    appendFile(target, payload) {
      if (failWrites > 0) { failWrites -= 1; throw new Error('磁盘已满'); }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.appendFileSync(target, payload, 'utf8');
    }
  });
  const store = new Store(dir);
  const executor = { id: 'terminal', name: '受控终端', kind: 'terminal', available: true, concurrency: [], setConcurrency() {}, start: () => ({ id: 't', status: 'running' }), get: () => null, stop() {} };
  const engine = createWorkEngine(store, executor, () => {}, { env: { ...process.env, LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' }, planEvents: log });
  engine.updatePolicy({ requireApproval: true, allowedExecutors: ['terminal'] });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const plan = engine.plan({ goal: '磁盘故障计划', autoRun: false, steps: [step('一'), step('二')] });
  assert.equal(plan.id.length > 0, true);
  assert.equal(log.status().pending >= 2, true);
  assert.match(log.status().lastError, /磁盘已满/);
  assert.equal(engine.getPlan(plan.id).steps[0].status, 'awaiting_review', '读模型包含内存待写事件');
  assert.equal(engine.cancelPlan(plan.id).status, 'cancelled');

  assert.equal(log.flush(), true);
  assert.equal(log.status().pending, 0);
  const events = readEvents(path.join(dir, 'plan-events.jsonl'));
  assert.ok(events.some(event => event.type === 'plan_created' && event.planId === plan.id));
  assert.ok(events.some(event => event.type === 'cancelled' && event.planId === plan.id));
  assert.deepEqual(events.map(event => event.seq), events.map((_, index) => index + 1));
  assert.equal(replayPlanEvents(events).get(plan.id).status, 'cancelled');
});

test('容错：损坏/未知事件、缺字段事件与旧状态不一致时重放和投影降级', () => {
  const events = [
    null, 'bad', { type: 'unknown', planId: 'p-x' }, { type: 'step_started', stepId: 't1' },
    { seq: 1, type: 'plan_created', planId: 'p-x', at: '2026-12-22T00:00:00.000Z', data: { goal: '缺步骤', steps: [{ stepId: 't1' }, null, { stepId: 't2', status: 7 }] } },
    { seq: 2, type: 'step_verified', planId: 'p-x', stepId: 'ghost-step', stepIndex: 9 },
    { seq: 3, type: 'step_verified', planId: 'p-x', stepId: 't1', data: 'not-object' }
  ];
  const states = replayPlanEvents(events);
  const state = states.get('p-x');
  assert.ok(state);
  assert.equal(state.eventCount, 3, '未知类型/缺 planId 的事件被跳过');
  assert.equal(state.steps.find(step => step.stepId === 't1').status, 'completed');
  assert.equal(state.steps.find(step => step.stepId === 't2').status, 'waiting', '缺少状态的步骤降级为 waiting');
  assert.equal(state.steps.find(step => step.stepId === 'ghost-step').status, 'completed', '未知步骤按事件补出');

  const plan = {
    id: 'p-y', goal: '旧计划', status: 'active', autoRun: false, currentStep: 0,
    steps: [
      { index: 0, ticketId: 'tk0', executorId: 'terminal', title: '一', dependsOn: [] },
      { index: 1, ticketId: 'tk1', executorId: 'terminal', title: '二', dependsOn: [0] }
    ],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z'
  };
  // 事件里只有对不上的步骤 ID：投影退回工单状态而不是报错或显示 missing。
  const projected = publicPlan(plan, id => id === 'tk0' ? { status: 'completed' } : { status: 'working' }, {
    hasEvents: true, status: 'active', currentStep: 1, updatedAt: '2026-12-22T00:00:02.000Z', stepStatus: { other: 'failed' }
  });
  assert.deepEqual(projected.steps.map(step => step.status), ['completed', 'working']);
  assert.equal(projected.updatedAt, '2026-12-22T00:00:02.000Z');
  assert.deepEqual(publicPlan(plan, () => null, null).steps.map(step => step.status), ['missing', 'missing']);

  // 崩溃后工单已落盘但事件落后：diff 补齐缺失事件；无事件旧计划返回空。
  const recovery = diffPlanTicketEvents(
    { hasEvents: true, stepStatus: { tk0: 'working', tk1: 'waiting' } },
    plan.id,
    plan.steps,
    [{ id: 'tk0', status: 'completed', updatedAt: '2026-12-22T00:00:03.000Z' }, { id: 'tk1', status: 'blocked', updatedAt: '2026-12-22T00:00:03.000Z' }]
  );
  assert.deepEqual(recovery.map(event => event.type), ['step_verified', 'step_failed']);
  assert.equal(recovery[1].data.status, 'blocked');
  assert.equal(diffPlanTicketEvents(null, plan.id, plan.steps, []).length, 0);
  assert.equal(diffPlanTicketEvents({ hasEvents: false, stepStatus: {} }, plan.id, plan.steps, [{ id: 'tk0', status: 'completed' }]).length, 0);
});
