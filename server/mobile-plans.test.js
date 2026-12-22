import test from 'node:test';
import assert from 'node:assert/strict';

import { join } from 'node:path';
import express from 'express';
import {
  MobileGateway,
  registerMobileWorkRoutes,
  sanitizeMobileBootstrap,
  sanitizeMobilePlanDetail,
  sanitizeMobilePlanSummary
} from './mobile-gateway.js';
import { createTempDir, removeTempDir } from './test-temp.js';

async function serve(app) {
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

function issueDevice(gateway, ownerId = 'owner-a') {
  const pair = gateway.createPair(ownerId);
  return gateway.claim(pair.code, '计划测试手机', { address: '127.0.0.1', userAgent: 'test' });
}

async function request(base, path, token) {
  return fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
}

const makeSteps = (count, overrides = {}) => Array.from({ length: count }, (_, index) => ({
  ticketId: `ticket-${index + 1}`,
  index,
  title: `步骤 ${index + 1}`,
  executorId: 'claude-code',
  status: index === 0 ? 'completed' : index === 1 ? 'working' : 'queued',
  dependsOn: index === 0 ? [] : [index - 1],
  ...(overrides[index] || {})
}));

const makePlan = (count, extra = {}) => ({
  id: 'plan-1',
  goal: '发布 2.0',
  status: 'active',
  currentStep: 1,
  totalSteps: count,
  updatedAt: '2026-12-20T00:00:00.000Z',
  steps: makeSteps(count),
  ...extra
});

test('手机计划投影与引擎 2–8 步对齐：2、5、8 步通过，9 步与越界拒绝', () => {
  for (const count of [2, 5, 8]) {
    const plan = makePlan(count);
    assert.equal(sanitizeMobilePlanSummary(plan).totalSteps, count);
    const detail = sanitizeMobilePlanDetail(plan, { executors: [{ id: 'claude-code', name: 'Claude Code' }] });
    assert.equal(detail.steps.length, count);
    assert.equal(detail.steps[0].executorName, 'Claude Code');
  }
  const nine = makePlan(9);
  assert.equal(sanitizeMobilePlanSummary(nine), null);
  assert.equal(sanitizeMobilePlanDetail(nine), null);
  assert.equal(sanitizeMobilePlanSummary(makePlan(8, { totalSteps: 1, steps: makeSteps(1) })), null);
  assert.equal(sanitizeMobilePlanDetail(makePlan(8, { steps: makeSteps(7) })), null);
  assert.equal(sanitizeMobilePlanSummary(makePlan(5, { status: 'bogus' })), null);

  const bootstrap = sanitizeMobileBootstrap({
    tickets: [],
    agents: [],
    policy: {},
    plans: [makePlan(2), makePlan(5), makePlan(8), makePlan(9)].map((plan, index) => ({ ...plan, id: `plan-${index}` }))
  });
  assert.deepEqual(bootstrap.plans.map(plan => plan.totalSteps), [2, 5, 8]);
});

test('手机计划投影字段白名单：未知字段、提示词与密钥不泄露，依赖阻塞可推导', () => {
  const secret = 'MOBILE_PLAN_SECRET_COMMAND_TOKEN';
  const plan = makePlan(5, {
    prompt: secret,
    token: secret,
    executorInput: secret,
    costSummary: { totalTokens: 3200, costEstimate: 0.42, calls: 4, secret },
    steps: makeSteps(5, {
      0: { status: 'failed', errorSummary: '测试失败\n请重试', prompt: secret, secret },
      1: { dependsOn: [0], status: 'queued', token: secret },
      2: { status: 'blocked', dependsOn: [1], error: secret },
      3: { status: 'completed', dependsOn: [], acceptance: { command: secret } },
      4: { status: 'cancelled', dependsOn: [3], verify: { command: secret } }
    })
  });
  const detail = sanitizeMobilePlanDetail(plan, { list: () => [{ id: 'claude-code', name: 'Claude Code' }] });
  const serialized = JSON.stringify(detail);
  assert.equal(serialized.includes(secret), false);
  assert.deepEqual(Object.keys(detail).sort(), ['costSummary', 'currentStep', 'goal', 'id', 'status', 'steps', 'totalSteps', 'updatedAt']);
  assert.deepEqual(detail.costSummary, { totalTokens: 3200, costEstimate: 0.42, calls: 4 });
  assert.deepEqual(Object.keys(detail.steps[0]).sort(), ['blocked', 'dependsOn', 'errorSummary', 'executorName', 'id', 'status', 'title']);
  assert.equal(detail.steps[0].errorSummary, '测试失败 请重试');
  assert.equal(detail.steps[1].dependsOn[0], 0);
  assert.equal(detail.steps[1].blocked, true, '依赖失败时后续步骤标记受阻');
  assert.equal(detail.steps[2].blocked, true);
  assert.equal(detail.steps[3].blocked, false);
  assert.deepEqual(detail.steps.map(step => step.id), ['ticket-1', 'ticket-2', 'ticket-3', 'ticket-4', 'ticket-5']);
});

test('手机计划只读接口：设备鉴权、筛选、白名单投影与 404', async t => {
  const dir = createTempDir('mobile-plans-');
  const secret = 'MOBILE_PLAN_ROUTE_SECRET';
  const listCalls = [];
  const plans = [
    makePlan(5, { id: 'p1', projectId: 'proj-1', prompt: secret }),
    makePlan(2, { id: 'p2', totalSteps: 9, steps: makeSteps(9) }),
    makePlan(8, { id: 'p3', status: 'partial' })
  ];
  const engine = {
    policy: () => ({}),
    listPlans: options => { listCalls.push(options); return plans; },
    getPlan: id => {
      if (id === 'p1') return makePlan(5, {
        id: 'p1',
        steps: makeSteps(5, {
          0: { status: 'failed', ticketId: 'ticket-failed', prompt: secret },
          1: { dependsOn: [0], status: 'queued' }
        })
      });
      if (id === 'p2') return plans[1];
      return null;
    },
    detail: ticketId => {
      assert.equal(ticketId, 'ticket-failed');
      return { ticket: { id: ticketId, status: 'failed', summary: '三个用例未通过', prompt: secret, command: secret } };
    }
  };
  const executors = { list: () => [{ id: 'claude-code', name: 'Claude Code' }] };
  const gateway = new MobileGateway({ dataDir: join(dir, 'gateway') });
  const app = express();
  app.use(express.json());
  registerMobileWorkRoutes(app, gateway, { engine, executors, ownerId: 'owner-a' });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message, code: error.code }));
  const { server, base } = await serve(app);
  t.after(async () => { await stopServer(server, app); gateway.close(); removeTempDir(dir); });
  const token = issueDevice(gateway).deviceToken;

  assert.equal((await request(base, '/api/mobile/plans')).status, 401);
  assert.equal((await request(base, '/api/mobile/plans/p1')).status, 401);

  const listResponse = await request(base, '/api/mobile/plans?projectId=proj-1', token);
  assert.equal(listResponse.status, 200);
  assert.equal(listResponse.headers.get('cache-control'), 'no-store');
  const list = await listResponse.json();
  assert.deepEqual(list.plans.map(plan => plan.id), ['p1', 'p3']);
  assert.equal(JSON.stringify(list).includes(secret), false);
  assert.deepEqual(Object.keys(list.plans[0]).sort(), ['currentStep', 'goal', 'id', 'status', 'totalSteps', 'updatedAt']);
  assert.deepEqual(listCalls.at(-1), { projectId: 'proj-1', limit: 50 });

  const badFilter = await request(base, '/api/mobile/plans?projectId=bad%20id!', token);
  assert.equal(badFilter.status, 400);
  assert.match((await badFilter.json()).error, /项目筛选/);

  const detailResponse = await request(base, '/api/mobile/plans/p1', token);
  assert.equal(detailResponse.status, 200);
  assert.equal(detailResponse.headers.get('cache-control'), 'no-store');
  const detail = await detailResponse.json();
  assert.equal(JSON.stringify(detail).includes(secret), false);
  assert.equal(detail.plan.steps[0].errorSummary, '三个用例未通过');
  assert.equal(detail.plan.steps[1].blocked, true);
  assert.equal(detail.plan.steps[0].executorName, 'Claude Code');
  assert.deepEqual(detail.plan.steps.map(step => step.id), ['ticket-failed', 'ticket-2', 'ticket-3', 'ticket-4', 'ticket-5']);

  const nineSteps = await request(base, '/api/mobile/plans/p2', token);
  assert.equal(nineSteps.status, 404);
  const missing = await request(base, '/api/mobile/plans/unknown', token);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, 'PLAN_NOT_FOUND');
});

async function stopServer(server, app) {
  await new Promise(resolve => server.close(resolve));
  await app.locals.close?.();
}

test('手机计划投影缺少字段时降级：缺标题/依赖/状态补默认，缺核心字段返回 null 不抛错', () => {
  assert.equal(sanitizeMobilePlanSummary(null), null);
  assert.equal(sanitizeMobilePlanSummary({}), null);
  assert.equal(sanitizeMobilePlanSummary({ id: 'p', goal: '缺状态', currentStep: 0, totalSteps: 2 }), null);
  const detail = sanitizeMobilePlanDetail({ ...makePlan(2), steps: [{}, { status: 'nonsense', dependsOn: ['bad', 9] }] }, { executors: [] });
  assert.deepEqual(detail.steps.map(step => step.id), ['plan-1-1', 'plan-1-2']);
  assert.deepEqual(detail.steps.map(step => step.title), ['第 1 步', '第 2 步']);
  assert.deepEqual(detail.steps.map(step => step.status), ['missing', 'missing']);
  assert.deepEqual(detail.steps[1].dependsOn, []);
  assert.equal(detail.steps[1].blocked, false);

  const sparse = sanitizeMobilePlanDetail({ ...makePlan(2), updatedAt: undefined, costSummary: { totalTokens: 'NaN', costEstimate: -1, calls: 2 } }, {});
  assert.equal('updatedAt' in sparse, false);
  assert.deepEqual(sparse.costSummary, { calls: 2 });
  assert.equal(sanitizeMobilePlanDetail({ ...makePlan(2), steps: null }), null);
  assert.equal(sanitizeMobilePlanDetail({ ...makePlan(2), steps: [{}, 'bad'] }), null);
});
