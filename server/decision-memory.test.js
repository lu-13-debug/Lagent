import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createDecisionMemory } from './work/decision-memory.js';
import { createDecisionLog, diffPlanSteps } from './work/decision-log.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, { timeoutMs = 4000, intervalMs = 30 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('等待计划结束超时');
    await wait(intervalMs);
  }
}

const executor = (id, kind, result = { status: 'completed', report: { summary: '' }, artifacts: {} }) => ({
  id, name: id, kind, available: true, capabilities: ['reads', 'writes', 'commands'],
  validateInput: input => input,
  start: (ticket, assignment) => ({ id: assignment.id, ...result }),
  get: () => null
});

function fixture(t, { env = { LAGENT_DECISION_LOG: '1' }, extraExecutors = [] } = {}) {
  const dir = createTempDir('lagent-decision-memory-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('claude-code', 'cli'),
    executor('model', 'model'),
    ...extraExecutors
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', ...env },
    policy: { allowedExecutors: ['claude-code', 'model', 'terminal', 'codex'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) },
    planner: async () => ({
      steps: [
        { executorId: 'claude-code', text: '实现登录接口并补测试' },
        { executorId: 'model', text: '写一份发布说明文档' }
      ],
      model: { provider: 'local', model: 'test' }
    })
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  return { dir, store, engine };
}

test('计划 diff：原样接受 vs 改动、增删、顺序与脱敏', () => {
  const suggested = [
    { executorId: 'claude-code', text: '实现登录接口并补测试', scope: ['src'] },
    { executorId: 'model', text: '写一份发布说明文档', dependsOn: [0], verify: { command: 'npm test' } }
  ];
  const accepted = diffPlanSteps(suggested, suggested);
  assert.equal(accepted.action, 'accepted');
  assert.equal(accepted.executorChanges.length, 0);
  assert.equal(accepted.reordered, false);

  const edited = diffPlanSteps(suggested, [
    { executorId: 'model', text: '实现登录接口并补测试', scope: ['src', 'tests'] },
    { executorId: 'model', text: '写一份发布说明文档', dependsOn: [] },
    { executorId: 'claude-code', text: '补一条回归测试' }
  ]);
  assert.equal(edited.action, 'edited');
  assert.equal(edited.stepCount.suggested, 2);
  assert.equal(edited.stepCount.final, 3);
  assert.deepEqual(edited.executorChanges, [{ index: 0, from: 'claude-code', to: 'model' }]);
  assert.equal(edited.textChanges.length, 0);
  assert.equal(edited.scopeChanges[0].to.join(','), 'src,tests');
  assert.equal(edited.dependsOnChanges[0].to.length, 0);
  assert.equal(edited.added.length, 1);
  assert.equal(edited.added[0].index, 2);

  const swapped = diffPlanSteps(suggested, [suggested[1], suggested[0]]);
  assert.equal(swapped.reordered, true);
  assert.equal(swapped.action, 'edited');

  const removed = diffPlanSteps(suggested, [suggested[0]]);
  assert.equal(removed.removed.length, 1);
  assert.equal(removed.removed[0].executorId, 'model');

  const secret = diffPlanSteps(
    [{ executorId: 'model', text: '用 token sk_live_SECRET_123456 修改脚本' }],
    [{ executorId: 'model', text: '用 token sk_live_SECRET_123456 修改脚本并测试' }]
  );
  const serialized = JSON.stringify(secret);
  assert.doesNotMatch(serialized, /sk_live_SECRET/);
  assert.match(serialized, /已隐藏凭据/);
});

test('默认关闭：不写计划决策事件，建议不返回 suggestionId，详情没有建议依据', async t => {
  const { store, engine } = fixture(t, { env: {} });
  const suggestion = await engine.suggestPlan({ goal: '改完登录接口后写一份发布说明', executors: ['claude-code', 'model'] });
  assert.equal(suggestion.suggestionId, undefined);
  assert.equal(store.list('decision-event').filter(row => row.kind === 'plan').length, 0);
  const plan = engine.plan({ goal: suggestion.steps ? '改完登录接口后写一份发布说明' : '', steps: suggestion.steps, autoRun: false });
  assert.equal(engine.detail(plan.steps[0].ticketId).decisionBasis, undefined);
  assert.equal(store.list('decision-event').filter(row => row.kind === 'plan').length, 0);
});

test('开启后：建议与最终计划关联同一事件，详情展示只读依据，取消回填结果', async t => {
  const { store, engine } = fixture(t);
  const secretGoal = `改完登录接口后写一份发布说明 token sk_live_SECRET_123456 ${'很长需求'.repeat(30)} END-OF-PROMPT-MARKER`;
  const suggestion = await engine.suggestPlan({ goal: secretGoal, executors: ['claude-code', 'model'] });
  assert.ok(suggestion.suggestionId);
  const recorded = store.list('decision-event').filter(row => row.kind === 'plan');
  assert.equal(recorded.length, 1);
  const event = recorded[0];
  assert.equal(event.id, suggestion.suggestionId);
  assert.equal(event.source, 'suggestion');
  assert.equal(event.basis, 'model');
  assert.equal(event.suggested.length, 2);
  assert.equal(event.suggestedExecutor, suggestion.routing.chosenExecutor);
  assert.equal(event.taskLabel.length <= 80, true);
  const serialized = JSON.stringify(store.list('decision-event'));
  assert.doesNotMatch(serialized, /sk_live_SECRET/);
  assert.doesNotMatch(serialized, /END-OF-PROMPT-MARKER/);
  assert.equal(event.task, undefined);

  const plan = engine.plan({ goal: secretGoal, steps: suggestion.steps, suggestionId: suggestion.suggestionId, autoRun: false });
  const updated = store.list('decision-event').find(row => row.id === suggestion.suggestionId);
  assert.equal(updated.planId, plan.id);
  assert.equal(updated.taskId, plan.id);
  assert.equal(updated.userAction, 'accepted');
  assert.equal(updated.diff.action, 'accepted');
  assert.equal(updated.outcome, 'created');
  assert.equal(updated.final.length, 2);
  assert.ok(Array.isArray(updated.final));
  assert.equal(updated.final[0].executorId, suggestion.steps[0].executorId);

  const detail = engine.detail(plan.steps[0].ticketId);
  assert.equal(detail.decisionBasis.suggestionId, suggestion.suggestionId);
  assert.equal(detail.decisionBasis.suggestedStepCount, 2);
  assert.equal(detail.decisionBasis.basis, 'model');
  assert.equal(typeof detail.decisionBasis.confidence, 'number');

  engine.cancelPlan(plan.id);
  assert.equal(store.list('decision-event').find(row => row.id === suggestion.suggestionId).outcome, 'cancelled');
});

test('用户改动计划：记录 edited 与结构化 diff，敏感值不落库', async t => {
  const { store, engine } = fixture(t);
  const suggestion = await engine.suggestPlan({ goal: '改完登录接口后写一份发布说明', executors: ['claude-code', 'model'] });
  const changedSteps = [
    { executorId: 'model', text: '用 token sk_live_SECRET_123456 实现登录接口并补测试', scope: ['src', 'tests'] },
    { executorId: 'model', text: '写一份发布说明文档', dependsOn: [0] },
    { executorId: 'claude-code', text: '补一条回归测试', dependsOn: [1] }
  ];
  const plan = engine.plan({ goal: '改完登录接口后写一份发布说明', steps: changedSteps, suggestionId: suggestion.suggestionId, autoRun: false });
  const event = store.list('decision-event').find(row => row.id === suggestion.suggestionId);
  assert.equal(event.userAction, 'edited');
  assert.equal(event.diff.action, 'edited');
  assert.equal(event.diff.stepCount.final, 3);
  assert.equal(event.diff.executorChanges[0].from, 'claude-code');
  assert.equal(event.diff.executorChanges[0].to, 'model');
  assert.equal(event.diff.scopeChanges[0].to.join(','), 'src,tests');
  assert.equal(event.diff.added.length, 1);
  assert.equal(JSON.stringify(event).includes('sk_live_SECRET'), false);
  assert.equal(JSON.stringify(event).includes('已隐藏凭据'), true);
  assert.ok(plan.id);
});

test('老客户端不传 suggestionId：计划正常创建并记 source=user', async t => {
  const { store, engine } = fixture(t);
  const plan = engine.plan({
    goal: '手动创建的计划',
    steps: [
      { executorId: 'claude-code', text: '第一步' },
      { executorId: 'model', text: '第二步', dependsOn: [0] }
    ],
    autoRun: false
  });
  const event = store.list('decision-event').find(row => row.kind === 'plan' && row.planId === plan.id);
  assert.ok(event);
  assert.equal(event.source, 'user');
  assert.equal(event.outcome, 'created');
  assert.equal(engine.detail(plan.steps[0].ticketId).decisionBasis, undefined, '用户自建计划不显示建议依据');
});

test('跨项目或跨 owner 的 suggestionId 被拒绝', async t => {
  const { store, engine, dir } = fixture(t);
  const suggestion = await engine.suggestPlan({ goal: '改完登录接口后写一份发布说明', executors: ['claude-code', 'model'] });
  const projectA = engine.importProject({ path: dir, name: 'A' }).project;
  const otherDir = createTempDir('lagent-decision-memory-other-');
  t.after(() => removeTempDir(otherDir));
  const projectB = engine.importProject({ path: otherDir, name: 'B' }).project;
  // 用真实项目事件校验项目匹配：先为项目 A 规划一条建议。
  const scoped = await engine.suggestPlan({ goal: '做一个项目计划', executors: ['claude-code', 'model'], projectId: projectA.id });
  assert.throws(() => engine.plan({
    goal: '做一个项目计划', steps: scoped.steps, suggestionId: scoped.suggestionId, projectId: projectB.id, autoRun: false
  }), { status: 403 });

  const otherLog = createDecisionMemory({ store, env: { ...process.env, LAGENT_DECISION_LOG: '1' }, ownerId: 'other' });
  const foreign = otherLog.recordSuggestion({
    goal: '另一个账号的计划',
    projectId: '',
    analysis: { domain: 'code', deliverable: 'patch', risk: 'write-local' },
    routing: { chosenExecutor: 'model', candidates: [{ executorId: 'model' }], reasonCodes: ['only-ready'], confidence: 0.8 },
    steps: [{ executorId: 'model', text: '另一个账号的步骤' }]
  });
  assert.throws(() => engine.plan({ goal: '借用别的账号建议', steps: suggestion.steps, suggestionId: foreign.id, autoRun: false }), { status: 403 });
  // 找不到的旧 suggestionId 不报错，按用户计划降级记录。
  const legacy = engine.plan({ goal: '旧客户端计划', steps: suggestion.steps, suggestionId: 'missing-suggestion-id', autoRun: false });
  const event = store.list('decision-event').find(row => row.kind === 'plan' && row.planId === legacy.id);
  assert.equal(event.source, 'user');
});

test('保留期与清理：配置生效，0 表示不清理，关闭后历史仍可读', async t => {
  const dir = createTempDir('lagent-decision-memory-retention-');
  const store = new Store(dir);
  t.after(() => { store.close(); removeTempDir(dir); });
  const old = { id: 'old-event', ownerId: 'local', projectId: null, kind: 'plan', taskHash: 'h', taskLabel: 'old', createdAt: '2025-01-01T00:00:00.000Z', source: 'user' };
  store.put('decision-event', old);
  const keepAll = createDecisionMemory({ store, env: { LAGENT_DECISION_RETENTION_DAYS: '0' } });
  assert.equal(keepAll.cleanup(), 0);
  assert.ok(keepAll.log.get('old-event'));
  const short = createDecisionMemory({ store, env: { LAGENT_DECISION_RETENTION_DAYS: '30' } });
  assert.equal(short.retentionDays, 30);
  assert.equal(short.list({ ownerId: 'local' }).length, 1);
  assert.equal(short.cleanup(), 1);
  assert.equal(short.log.get('old-event'), null);
});

test('只读查询：按项目 / 类型筛选，跨 owner 不可见', t => {
  const dir = createTempDir('lagent-decision-memory-query-');
  const store = new Store(dir);
  t.after(() => { store.close(); removeTempDir(dir); });
  const log = createDecisionLog({ store, ownerId: 'local' });
  log.record({ kind: 'plan', projectId: 'p1', task: '任务一', source: 'user' });
  log.record({ kind: 'routing', projectId: 'p1', task: '任务二', chosenExecutor: 'model' });
  log.record({ kind: 'plan', projectId: 'p2', task: '任务三', source: 'suggestion' });
  log.record({ ownerId: 'other', kind: 'plan', projectId: 'p1', task: '别人的任务', source: 'user' });
  const local = createDecisionMemory({ store, env: {} });
  assert.equal(local.list({ projectId: 'p1' }).length, 2);
  assert.equal(local.list({ projectId: 'p1', kind: 'plan' }).length, 1);
  assert.equal(local.list({ type: 'routing' }).length, 1);
  assert.ok(local.list().every(row => row.ownerId === 'local'));
});

test('决策记忆接口：关闭时 GET /api/work/decisions 返回空列表而不是报错', async t => {
  const express = (await import('express')).default;
  const { registerWork } = await import('./work/routes.js');
  const dir = createTempDir('lagent-decision-routes-');
  const store = new Store(dir);
  const app = express();
  app.use(express.json());
  const previous = process.env.LAGENT_DECISION_LOG;
  delete process.env.LAGENT_DECISION_LOG;
  const close = registerWork(app, store, createExecutorRegistry([executor('claude-code', 'cli')]), { workspace: dir, ownerId: 'local' });
  t.after(() => {
    if (previous === undefined) delete process.env.LAGENT_DECISION_LOG;
    else process.env.LAGENT_DECISION_LOG = previous;
    close();
    store.close();
    removeTempDir(dir);
  });
  const layer = app.router.stack.find(item => item.route?.path === '/api/work/decisions' && item.route.methods?.get);
  assert.ok(layer, 'GET /api/work/decisions 路由已注册');
  let output;
  const res = {
    statusCode: 200,
    status(value) { this.statusCode = value; return this; },
    json(value) { output = value; return this; }
  };
  await layer.route.stack[0].handle({ query: { kind: 'plan', projectId: 'p1' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(output, { events: [] });
});
