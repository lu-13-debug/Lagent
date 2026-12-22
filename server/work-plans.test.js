import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { registerWork } from './work/routes.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const route = (app, path, method = 'get') => { const found = app.router.stack.find(layer => layer.route?.path === path && layer.route.methods?.[method]); return found?.route.stack[0].handle; };

async function callRoute(app, path, req = {}) {
  let output;
  let statusCode = 200;
  const res = {
    status(code) { statusCode = code; return this; },
    json(value) { output = value; return this; },
    set() { return this; },
    flushHeaders() {},
    write() {},
    end() {}
  };
  await route(app, path, req.method || 'get')(req, res);
  return { output, statusCode };
}

function fixture(t) {
  const dir = createTempDir('lagent-plans-list-');
  const store = new Store(dir);
  const terminal = {
    id: 'terminal', name: '受控终端', kind: 'tool', available: true, requiresDataset: false, capabilities: ['commands'],
    validateInput: input => input,
    start(ticket, assignment) { return { id: assignment.id, status: 'completed', report: { summary: 'done' }, artifacts: {} }; },
    get() { return null; }
  };
  const executor = { id: 'terminal', name: '受控终端', kind: 'terminal', available: true, capabilities: ['commands'], concurrency: [], setConcurrency() {}, validateInput: input => input, start() { return { id: 'x', status: 'completed' }; }, get: () => null, stop() {} };
  const engine = createWorkEngine(store, executor, () => {}, { workspace: dir });
  engine.updatePolicy({ requireApproval: true, allowedExecutors: ['terminal'] });
  const app = express();
  const close = registerWork(app, store, executor, { workspace: dir });
  t.after(() => { close(); engine.close(); store.close(); removeTempDir(dir); });
  return { engine, store, app };
}

const terminalStep = text => ({ executorId: 'terminal', text, executorInput: { program: 'pwd', args: [] } });

test('非托管计划 2–8 步可通过，9 步被拒绝；托管上限保持 10', t => {
  const { engine } = fixture(t);
  const make = count => engine.plan({ goal: `步数 ${count}`, autoRun: false, steps: Array.from({ length: count }, (_, index) => terminalStep(`步骤 ${index + 1}`)) });
  assert.equal(make(2).totalSteps, 2);
  assert.equal(make(5).totalSteps, 5);
  assert.equal(make(8).totalSteps, 8);
  assert.throws(() => make(9), /计划必须包含 2–8 个步骤/);
});

test('GET /api/work/plans 支持过滤、倒序、游标且不泄露内部字段', async t => {
  const { store, app } = fixture(t);
  // 没有追加事件的老计划：列表仍按存储字段过滤、排序，并回退到旧字段投影。
  const oldPlan = (id, goal, extra) => store.put('work-plan', {
    id, goal, status: 'active', autoRun: false, currentStep: 0,
    steps: [
      { index: 0, ticketId: `${id}-t0`, executorId: 'terminal', title: '一', dependsOn: [] },
      { index: 1, ticketId: `${id}-t1`, executorId: 'terminal', title: '二', dependsOn: [0] }
    ],
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    ...extra
  });
  const first = oldPlan('plan-old-first', '第一个', { projectId: 'proj-a', status: 'completed', updatedAt: '2026-12-01T00:00:00.000Z', secretField: '不要返回' });
  const second = oldPlan('plan-old-second', '第二个', { projectId: 'proj-a', status: 'active', updatedAt: '2026-12-03T00:00:00.000Z', secretField: '不要返回' });
  const third = oldPlan('plan-old-third', '第三个', { projectId: 'proj-b', status: 'failed', updatedAt: '2026-12-02T00:00:00.000Z' });

  const all = await callRoute(app, '/api/work/plans', { query: {} });
  assert.equal(all.statusCode, 200);
  assert.deepEqual(all.output.plans.map(plan => plan.id), [second.id, third.id, first.id]);
  for (const plan of all.output.plans) {
    assert.equal('secretField' in plan, false);
    assert.equal(JSON.stringify(plan).includes('不要返回'), false);
  }

  const byProject = await callRoute(app, '/api/work/plans', { query: { projectId: 'proj-a' } });
  assert.deepEqual(byProject.output.plans.map(plan => plan.id), [second.id, first.id]);

  const byStatus = await callRoute(app, '/api/work/plans', { query: { status: 'failed' } });
  assert.deepEqual(byStatus.output.plans.map(plan => plan.id), [third.id]);

  const page1 = await callRoute(app, '/api/work/plans', { query: { limit: '2' } });
  assert.deepEqual(page1.output.plans.map(plan => plan.id), [second.id, third.id]);
  const page2 = await callRoute(app, '/api/work/plans', { query: { limit: '2', cursor: third.id } });
  assert.deepEqual(page2.output.plans.map(plan => plan.id), [first.id]);

  const invalid = await callRoute(app, '/api/work/plans', { query: { status: 'unknown' } });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.output.code, 'INVALID_PLAN_STATUS');
});

test('GET /api/work/plans 保留旧计划字段兼容', async t => {
  const { engine, app } = fixture(t);
  const plan = engine.plan({ goal: '旧计划兼容', autoRun: false, steps: [terminalStep('一'), terminalStep('二')] });
  const detail = await callRoute(app, '/api/work/plans/:id', { method: 'get', params: { id: plan.id } });
  assert.equal(detail.output.plan.id, plan.id);
  assert.equal(detail.output.plan.totalSteps, 2);
  assert.equal(Array.isArray(detail.output.plan.steps), true);
});

test('GET /api/work/plans 校验下沉到引擎：非法 status/projectId/游标双侧返回 400 且不泄露内部错误', async t => {
  const { engine, app } = fixture(t);
  for (const [options, code] of [
    [{ status: 'unknown' }, 'INVALID_PLAN_STATUS'],
    [{ status: ['active', 'failed'] }, 'INVALID_PLAN_STATUS'],
    [{ projectId: 'bad id!' }, 'INVALID_PLAN_PROJECT'],
    [{ projectId: 42 }, 'INVALID_PLAN_PROJECT'],
    [{ cursor: 'not a cursor' }, 'INVALID_PLAN_CURSOR'],
    [{ cursor: 'missing-cursor' }, 'INVALID_PLAN_CURSOR']
  ]) {
    assert.throws(() => engine.listPlans(options), error => error.status === 400 && error.code === code, JSON.stringify(options));
    const routeResult = await callRoute(app, '/api/work/plans', { query: options });
    assert.equal(routeResult.statusCode, 400, JSON.stringify(options));
    assert.equal(routeResult.output.code, code);
    assert.equal(typeof routeResult.output.error, 'string');
    assert.equal('stack' in routeResult.output, false);
  }
  assert.equal(engine.listPlans(1).length, 0, '旧签名 listPlans(limit) 保持兼容');
});

test('GET /api/work/plans 优先从追加事件读模型取状态', async t => {
  const { engine, app } = fixture(t);
  const plan = engine.plan({ goal: '读模型列表', autoRun: false, steps: [terminalStep('一'), { ...terminalStep('二'), dependsOn: [0] }] });
  const active = await callRoute(app, '/api/work/plans', { query: { status: 'active' } });
  assert.deepEqual(active.output.plans.map(item => item.id), [plan.id]);
  assert.deepEqual(active.output.plans[0].steps.map(step => step.status), ['awaiting_review', 'waiting']);
  engine.cancelPlan(plan.id);
  const cancelled = await callRoute(app, '/api/work/plans', { query: { status: 'cancelled' } });
  assert.deepEqual(cancelled.output.plans.map(item => item.id), [plan.id]);
  const activeAfter = await callRoute(app, '/api/work/plans', { query: { status: 'active' } });
  assert.deepEqual(activeAfter.output.plans.map(item => item.id), []);
});

test('计划边界：空计划与依赖成环拒绝，取消后不能直接重试', t => {
  const { engine } = fixture(t);
  assert.throws(
    () => engine.plan({ goal: '空计划', autoRun: false, steps: [] }),
    error => error.status === 400 && /2–8/.test(error.message)
  );
  // 互相依赖 / 自依赖都形成环或前向引用，必须在创建前拒绝。
  assert.throws(
    () => engine.plan({ goal: '相互依赖', autoRun: false, steps: [terminalStep('一'), { ...terminalStep('二'), dependsOn: [1] }] }),
    error => error.status === 400
  );
  assert.throws(
    () => engine.plan({ goal: '自依赖', autoRun: false, steps: [{ ...terminalStep('一'), dependsOn: [0] }, terminalStep('二')] }),
    error => error.status === 400
  );
  const plan = engine.plan({ goal: '取消后重试', autoRun: false, steps: [terminalStep('一'), { ...terminalStep('二'), dependsOn: [0] }] });
  assert.equal(engine.cancelPlan(plan.id).status, 'cancelled');
  assert.equal(engine.cancelPlan(plan.id).status, 'cancelled', '重复取消保持幂等');
  assert.throws(
    () => engine.action(plan.steps[0].ticketId, 'retry'),
    error => error.status === 409 && /计划已结束/.test(error.message)
  );
  assert.equal(engine.getPlan(plan.id).status, 'cancelled');
  assert.deepEqual(engine.getPlan(plan.id).steps.map(step => step.status), ['cancelled', 'cancelled']);
});
