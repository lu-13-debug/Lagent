import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createApp } from './app.js';

function fixture(t, { replan = true, planner } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-plan-replan-'));
  const store = new Store(dir);
  const events = [];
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
    get: id => id && store.get('task', id),
    resume() {},
    approve(task) { store.put('task', { ...task, status: 'running' }); },
    stop(task) { store.put('task', { ...task, status: 'cancelled' }); },
  };
  const engine = createWorkEngine(store, executor, event => events.push(event), {
    env: { ...process.env, LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1', LAGENT_PLAN_REPLAN: replan ? '1' : '' },
    ...(planner ? { planner } : {}),
  });
  engine.updatePolicy({ requireApproval: true, allowedExecutors: ['terminal'] });
  t.after(() => { engine.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { engine, store, events };
}

async function waitFor(predicate, message = '等待条件超时', timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(message);
}

async function completeWork(f, id) {
  if (f.engine.detail(id).ticket.status === 'awaiting_review') f.engine.action(id, 'approve');
  await waitFor(() => f.engine.detail(id).ticket.status === 'working', '工单未进入执行中');
  const assignment = f.engine.detail(id).assignments[0];
  const task = f.store.get('task', assignment.sessionId);
  f.store.put('task', { ...task, status: 'completed', report: { id: `report-${id}`, summary: '完成' } });
  await waitFor(() => f.engine.detail(id).ticket.status === 'completed', '工单未进入已完成');
}

async function failWork(f, id, error = '模拟失败') {
  if (f.engine.detail(id).ticket.status === 'awaiting_review') f.engine.action(id, 'approve');
  await waitFor(() => f.engine.detail(id).ticket.status === 'working', '工单未进入执行中');
  const assignment = f.engine.detail(id).assignments[0];
  const task = f.store.get('task', assignment.sessionId);
  f.store.put('task', { ...task, status: 'failed', error });
  await waitFor(() => f.engine.detail(id).ticket.status === 'failed', '工单未进入失败');
}

function threeStepPlan(engine) {
  return engine.plan({
    goal: '交付 a/b/c 三个文件',
    steps: [
      { executorId: 'terminal', text: '写 a.txt' },
      { executorId: 'terminal', text: '写 b.txt', dependsOn: [0] },
      { executorId: 'terminal', text: '写 c.txt', dependsOn: [1] },
    ],
  });
}

const replannedSteps = () => [
  { executorId: 'terminal', text: '重试写 b.txt' },
  { executorId: 'terminal', text: '写 c.txt', dependsOn: [0] },
];

test('失败计划重规划为后继计划，旧计划取消并保留审计链', async t => {
  const inputs = [];
  const f = fixture(t, {
    planner: async input => { inputs.push(input); return { steps: replannedSteps() }; },
  });
  const plan = threeStepPlan(f.engine);
  await completeWork(f, plan.steps[0].ticketId);
  await failWork(f, plan.steps[1].ticketId, 'b.txt 写入失败');
  assert.equal(f.engine.getPlan(plan.id).status, 'failed');

  const result = await f.engine.replanPlan(plan.id, { reason: '换一种拆分方式' });
  const next = result.plan;
  assert.equal(result.previousPlanId, plan.id);
  assert.equal(next.replanOf, plan.id);
  assert.equal(next.replanFromStep, 1);
  assert.equal(next.replanCount, 1);
  assert.equal(next.autoRun, false, '新计划默认逐步确认');
  assert.equal(next.totalSteps, 2);
  assert.deepEqual(next.steps.map(step => step.title), ['重试写 b.txt', '写 c.txt']);

  const previous = f.engine.getPlan(plan.id);
  assert.equal(previous.status, 'cancelled');
  assert.match(String(previous.summary || ''), new RegExp(next.id));
  assert.equal(f.engine.detail(plan.steps[0].ticketId).ticket.status, 'completed', '已完成步骤保持原状');
  assert.equal(f.engine.detail(plan.steps[1].ticketId).ticket.status, 'failed', '已失败步骤保持原状');
  assert.equal(f.engine.detail(plan.steps[2].ticketId).ticket.status, 'cancelled', '未完成步骤被取消');

  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].goal, '交付 a/b/c 三个文件');
  assert.deepEqual(inputs[0].context.completed.map(item => item.title), ['写 a.txt']);
  assert.equal(inputs[0].context.failure[0].status, 'failed');
  assert.match(inputs[0].context.failure[0].reason, /b\.txt 写入失败/);
  assert.equal(inputs[0].context.reason, '换一种拆分方式');
  assert.match(next.goal, /【重新规划上下文】/);
  assert.match(next.goal, /已完成步骤：第 1 步「写 a\.txt」/);
  assert.match(next.goal, /失败步骤与原因：/);
  assert.match(next.goal, /剩余约束：/);
});

test('活跃计划不能重规划', async t => {
  const inputs = [];
  const f = fixture(t, { planner: async input => { inputs.push(input); return { steps: replannedSteps() }; } });
  const plan = threeStepPlan(f.engine);
  await assert.rejects(
    () => f.engine.replanPlan(plan.id),
    error => error.status === 409 && /只有失败或已取消/.test(error.message),
  );
  assert.equal(inputs.length, 0, '被拒绝时不应调用规划器');
});

test('同一条计划最多重规划 2 次', async t => {
  const f = fixture(t, { planner: async () => ({ steps: replannedSteps() }) });
  const first = threeStepPlan(f.engine);
  f.engine.cancelPlan(first.id);
  const second = (await f.engine.replanPlan(first.id)).plan;
  assert.equal(second.replanCount, 1);
  f.engine.cancelPlan(second.id);
  const third = (await f.engine.replanPlan(second.id)).plan;
  assert.equal(third.replanCount, 2);
  f.engine.cancelPlan(third.id);
  await assert.rejects(
    () => f.engine.replanPlan(third.id),
    error => error.status === 409 && error.code === 'PLAN_REPLAN_LIMIT',
  );
});

test('重规划出来的依赖越界会被拒绝', async t => {
  const f = fixture(t, {
    planner: async () => ({ steps: [
      { executorId: 'terminal', text: '依赖了后面的步骤', dependsOn: [1] },
      { executorId: 'terminal', text: '另一个步骤' },
    ] }),
  });
  const plan = threeStepPlan(f.engine);
  f.engine.cancelPlan(plan.id);
  await assert.rejects(
    () => f.engine.replanPlan(plan.id),
    error => error.status === 502 && /依赖/.test(error.message),
  );
  assert.equal(f.engine.getPlan(plan.id).status, 'cancelled', '失败的重规划不改变旧计划');
});

test('已完成步骤不进入新计划，只作为摘要进入规划上下文', async t => {
  const inputs = [];
  const f = fixture(t, {
    planner: async input => { inputs.push(input); return { steps: [
      { executorId: 'terminal', text: '重试写 c.txt' },
      { executorId: 'terminal', text: '补一个检查', dependsOn: [0] },
    ] }; },
  });
  const plan = threeStepPlan(f.engine);
  await completeWork(f, plan.steps[0].ticketId);
  await completeWork(f, plan.steps[1].ticketId);
  await failWork(f, plan.steps[2].ticketId, 'c.txt 写入失败');

  const next = (await f.engine.replanPlan(plan.id)).plan;
  assert.equal(next.replanFromStep, 2);
  assert.deepEqual(inputs[0].context.completed.map(item => item.title), ['写 a.txt', '写 b.txt']);
  assert.equal(inputs[0].context.remaining.length, 1);
  assert.equal(inputs[0].context.remaining[0].title, '写 c.txt');
  assert.deepEqual(next.steps.map(step => step.title), ['重试写 c.txt', '补一个检查']);
  assert.equal(next.steps.some(step => /写 a\.txt|写 b\.txt/.test(step.title)), false);
});

test('已经重规划过的计划不能再次重规划', async t => {
  const f = fixture(t, { planner: async () => ({ steps: replannedSteps() }) });
  const first = threeStepPlan(f.engine);
  f.engine.cancelPlan(first.id);
  const next = (await f.engine.replanPlan(first.id)).plan;
  await assert.rejects(
    () => f.engine.replanPlan(first.id),
    error => error.status === 409 && error.code === 'PLAN_ALREADY_REPLANNED',
  );
  assert.equal(f.store.get('work-plan', first.id).replannedTo, next.id);
  assert.equal(f.store.list('work-plan').length, 2, '不能生成第二个后继计划');
});

test('并发重规划只保留一个后继计划', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const f = fixture(t, {
    planner: async () => {
      calls += 1;
      if (calls === 2) release();
      await gate;
      return { steps: replannedSteps() };
    },
  });
  const plan = threeStepPlan(f.engine);
  f.engine.cancelPlan(plan.id);
  const results = await Promise.allSettled([
    f.engine.replanPlan(plan.id),
    f.engine.replanPlan(plan.id),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const rejected = results.find(result => result.status === 'rejected');
  assert.equal(rejected.reason.code, 'PLAN_ALREADY_REPLANNED');
  assert.equal(f.store.list('work-plan').length, 2, '落败方创建的计划与工单应被清理');
  const orphanAudit = f.store.list('work-audit').filter(row => row.action === 'plan/replan-orphan');
  assert.equal(orphanAudit.length, 1, '清理落败计划要留审计');
  assert.equal(orphanAudit[0].result, 'deleted');
  assert.equal(f.store.get('work-plan', orphanAudit[0].reason), null, '审计 reason 是被清理的 planId');
});

test('第二次重规划会合并前一计划的已完成步骤', async t => {
  const inputs = [];
  const f = fixture(t, {
    planner: async input => { inputs.push(input); return { steps: replannedSteps() }; },
  });
  const first = threeStepPlan(f.engine);
  await completeWork(f, first.steps[0].ticketId);
  await failWork(f, first.steps[1].ticketId, 'b.txt 写入失败');
  const second = (await f.engine.replanPlan(first.id)).plan;

  await completeWork(f, second.steps[0].ticketId);
  await failWork(f, second.steps[1].ticketId, 'c.txt 再次失败');
  const third = (await f.engine.replanPlan(second.id)).plan;

  assert.equal(third.replanCount, 2);
  assert.deepEqual(inputs[1].context.completed.map(item => item.title).sort(), ['写 a.txt', '重试写 b.txt'].sort());
  assert.match(third.goal, /第 1 步「写 a\.txt」/);
  assert.match(third.goal, /重试写 b\.txt/);
});

test('开关开启时重规划路由返回后继计划', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-plan-replan-route-on-'));
  const previous = process.env.LAGENT_PLAN_REPLAN;
  process.env.LAGENT_PLAN_REPLAN = '1';
  const app = createApp({
    dataDir: dir,
    cloud: true,
    workEnabled: true,
    serveStatic: false,
    workPlanner: async () => ({ steps: [
      { executorId: 'terminal', text: '重试写 a.txt', executorInput: { program: 'pwd', args: [] } },
      { executorId: 'terminal', text: '写 b.txt', dependsOn: [0], executorInput: { program: 'pwd', args: [] } },
    ] }),
  });
  t.after(() => {
    app.locals.close();
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.LAGENT_PLAN_REPLAN;
    else process.env.LAGENT_PLAN_REPLAN = previous;
  });
  const engine = app.locals.workEngine;
  engine.updatePolicy({ requireApproval: true, allowedExecutors: ['terminal'] });
  const plan = engine.plan({
    goal: '原始目标',
    steps: [
      { executorId: 'terminal', text: '写 a.txt', executorInput: { program: 'pwd', args: [] } },
      { executorId: 'terminal', text: '写 b.txt', executorInput: { program: 'pwd', args: [] } },
    ],
  });
  engine.cancelPlan(plan.id);

  const response = await callRoute(app, '/api/work/plans/:id/replan', {
    params: { id: plan.id },
    body: { reason: '接口变了' },
  });
  assert.equal(response.status, 201);
  assert.equal(response.body.previousPlanId, plan.id);
  assert.equal(response.body.plan.replanOf, plan.id);
  assert.equal(response.body.plan.replanFromStep, 0);
  assert.equal(response.body.plan.replanCount, 1);
  assert.equal(response.body.plan.autoRun, false);
  assert.deepEqual(response.body.plan.steps.map(step => step.title), ['重试写 a.txt', '写 b.txt']);
});

test('开关关闭时重规划接口返回 404，引擎行为不变', async t => {
  const f = fixture(t, { replan: false });
  const plan = threeStepPlan(f.engine);
  f.engine.cancelPlan(plan.id);
  await assert.rejects(
    () => f.engine.replanPlan(plan.id),
    error => error.status === 404 && /未启用/.test(error.message),
  );

  const dir = mkdtempSync(join(tmpdir(), 'lagent-plan-replan-route-'));
  const previous = process.env.LAGENT_PLAN_REPLAN;
  delete process.env.LAGENT_PLAN_REPLAN;
  const app = createApp({ dataDir: dir, cloud: true, workEnabled: true, serveStatic: false });
  t.after(() => {
    app.locals.close();
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.LAGENT_PLAN_REPLAN;
    else process.env.LAGENT_PLAN_REPLAN = previous;
  });
  const response = await callRoute(app, '/api/work/plans/:id/replan', { params: { id: plan.id }, body: {} });
  assert.equal(response.status, 404);
  assert.equal(response.body.code, 'PLAN_REPLAN_DISABLED');
});

test('HTTP 层：第三次重规划返回 409 PLAN_REPLAN_LIMIT', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-plan-replan-http-limit-'));
  const previous = process.env.LAGENT_PLAN_REPLAN;
  process.env.LAGENT_PLAN_REPLAN = '1';
  const app = createApp({
    dataDir: dir,
    cloud: true,
    workEnabled: true,
    serveStatic: false,
    workPlanner: async () => ({ steps: [{ executorId: 'terminal', text: '重试一步', executorInput: { program: 'pwd', args: [] } }, { executorId: 'terminal', text: '再验收', dependsOn: [0], executorInput: { program: 'pwd', args: [] } }] }),
  });
  t.after(() => {
    app.locals.close();
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.LAGENT_PLAN_REPLAN;
    else process.env.LAGENT_PLAN_REPLAN = previous;
  });
  const engine = app.locals.workEngine;
  engine.updatePolicy({ requireApproval: true, allowedExecutors: ['terminal'] });
  const plan = engine.plan({
    goal: '限制重规划次数',
    steps: [
      { executorId: 'terminal', text: '写 a.txt', executorInput: { program: 'pwd', args: [] } },
      { executorId: 'terminal', text: '写 b.txt', executorInput: { program: 'pwd', args: [] } },
    ],
  });
  engine.cancelPlan(plan.id);
  const first = await callRoute(app, '/api/work/plans/:id/replan', { params: { id: plan.id }, body: {} });
  assert.equal(first.status, 201);
  engine.cancelPlan(first.body.plan.id);
  const second = await callRoute(app, '/api/work/plans/:id/replan', { params: { id: first.body.plan.id }, body: {} });
  assert.equal(second.status, 201);
  assert.equal(second.body.plan.replanCount, 2);
  engine.cancelPlan(second.body.plan.id);
  const third = await callRoute(app, '/api/work/plans/:id/replan', { params: { id: second.body.plan.id }, body: {} });
  assert.equal(third.status, 409);
  assert.equal(third.body.code, 'PLAN_REPLAN_LIMIT');
});

test('HTTP 层：并发重规划只有一个 201，落败方返回 409', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-plan-replan-http-race-'));
  const previous = process.env.LAGENT_PLAN_REPLAN;
  process.env.LAGENT_PLAN_REPLAN = '1';
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let calls = 0;
  const app = createApp({
    dataDir: dir,
    cloud: true,
    workEnabled: true,
    serveStatic: false,
    workPlanner: async () => {
      calls += 1;
      if (calls === 2) release();
      await gate;
      return { steps: [{ executorId: 'terminal', text: '重试一步', executorInput: { program: 'pwd', args: [] } }, { executorId: 'terminal', text: '再验收', dependsOn: [0], executorInput: { program: 'pwd', args: [] } }] };
    },
  });
  t.after(() => {
    app.locals.close();
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.LAGENT_PLAN_REPLAN;
    else process.env.LAGENT_PLAN_REPLAN = previous;
  });
  const engine = app.locals.workEngine;
  engine.updatePolicy({ requireApproval: true, allowedExecutors: ['terminal'] });
  const plan = engine.plan({
    goal: '并发重规划',
    steps: [
      { executorId: 'terminal', text: '写 a.txt', executorInput: { program: 'pwd', args: [] } },
      { executorId: 'terminal', text: '写 b.txt', executorInput: { program: 'pwd', args: [] } },
    ],
  });
  engine.cancelPlan(plan.id);
  const [left, right] = await Promise.all([
    callRoute(app, '/api/work/plans/:id/replan', { params: { id: plan.id }, body: {} }),
    callRoute(app, '/api/work/plans/:id/replan', { params: { id: plan.id }, body: {} }),
  ]);
  const statuses = [left.status, right.status].sort();
  assert.deepEqual(statuses, [201, 409]);
  const rejected = left.status === 409 ? left : right;
  assert.equal(rejected.body.code, 'PLAN_ALREADY_REPLANNED');
  assert.equal(engine.listPlans(10).length, 2, '只保留旧计划与一个后继计划');
});

async function callRoute(app, path, req = {}) {
  let status = 200;
  let body;
  const res = {
    status(code) { status = code; return this; },
    json(value) { body = value; return this; },
    set() { return this; },
  };
  const layer = app.router.stack.find(item => item.route?.path === path);
  assert.ok(layer, `找不到路由 ${path}`);
  await layer.route.stack[0].handle(req, res);
  return { status, body };
}
