import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { Store } from './store.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createDecisionLog } from './work/decision-log.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const GOAL = '修复登录接口并补测试';

test('D2-3/D2-4 路由：策略查询/项目二次确认、建议自动应用、运行详情撤销与撤销太晚 409', async t => {
  const dir = createTempDir('lagent-decision-routes-');
  const workspace = createTempDir('lagent-decision-routes-ws-');
  const projectDir = createTempDir('lagent-decision-routes-project-');
  const store = new Store(dir);
  const previous = {
    LOG: process.env.LAGENT_DECISION_LOG,
    AUTO: process.env.LAGENT_DECISION_AUTO,
    EXT: process.env.LAGENT_ALLOW_EXTERNAL_EXECUTORS,
    ARCHIVE: process.env.LAGENT_RUN_EVENT_ARCHIVE_DIR
  };
  process.env.LAGENT_DECISION_LOG = '1';
  process.env.LAGENT_DECISION_AUTO = 'auto';
  process.env.LAGENT_ALLOW_EXTERNAL_EXECUTORS = '1';
  process.env.LAGENT_RUN_EVENT_ARCHIVE_DIR = '0';
  const stats = { stops: 0 };
  const executor = (id, kind) => ({
    id, name: id, kind, available: true, capabilities: ['reads', 'writes', 'commands'],
    validateInput: input => input,
    start: (ticket, assignment) => ({ id: assignment.id, status: 'running', activity: [] }),
    stop: () => { stats.stops += 1; },
    get: () => null
  });
  const app = express();
  app.use(express.json());
  const close = registerWork(app, store, createExecutorRegistry([executor('claude-code', 'cli'), executor('model', 'model')]), {
    workspace,
    ownerId: 'local',
    planner: async () => ({
      steps: [
        { executorId: 'claude-code', text: '实现登录接口并补测试' },
        { executorId: 'model', text: '写一份发布说明文档' }
      ],
      model: { provider: 'local', model: 'test' }
    })
  });
  t.after(() => {
    close();
    store.close();
    removeTempDir(dir); removeTempDir(workspace); removeTempDir(projectDir);
    for (const [key, value] of [['LAGENT_DECISION_LOG', previous.LOG], ['LAGENT_DECISION_AUTO', previous.AUTO], ['LAGENT_ALLOW_EXTERNAL_EXECUTORS', previous.EXT], ['LAGENT_RUN_EVENT_ARCHIVE_DIR', previous.ARCHIVE]]) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  const layer = (method, path) => app.router.stack.find(item => item.route?.path === path && item.route.methods?.[method]);
  const call = async (method, path, { query = {}, body = {}, params = {} } = {}) => {
    let output;
    const res = { statusCode: 200, status(value) { this.statusCode = value; return this; }, json(value) { output = value; return this; } };
    await layer(method, path).route.stack[0].handle({ query, body, params, get: () => undefined }, res);
    return { status: res.statusCode, body: output };
  };

  const policyUpdate = await call('put', '/api/work/policy', { body: { allowedExecutors: ['terminal', 'model', 'claude-code'] } });
  assert.equal(policyUpdate.status, 200);
  const projectResult = await call('post', '/api/work/projects', { body: { path: projectDir, name: '路由测试项目' } });
  const projectId = projectResult.body.project?.id || projectResult.body.projectId;
  assert.ok(projectId, JSON.stringify(projectResult.body));

  const createdRule = await call('post', '/api/work/decision-rules', { body: { type: 'executor', goal: GOAL, action: 'model', projectId, status: 'confirmed', confidence: 0.9, provenance: ['e1', 'e2', 'e3'] } });
  assert.equal(createdRule.status, 200);
  const ruleId = createdRule.body.rule.id;
  const seedLog = createDecisionLog({ store, ownerId: 'local' });
  seedLog.record({ kind: 'plan', projectId, ruleId, outcome: 'completed', task: '历史成功1' });
  seedLog.record({ kind: 'plan', projectId, ruleId, outcome: 'completed', task: '历史成功2' });

  const policyBefore = await call('get', '/api/work/decision-policy', { query: { projectId } });
  assert.equal(policyBefore.status, 200);
  assert.equal(policyBefore.body.policy.active, true);
  assert.equal(policyBefore.body.policy.mode, 'auto');
  assert.equal(policyBefore.body.policy.projectAuto, false);
  assert.equal(policyBefore.body.policy.minConfidence, 0.75);
  assert.equal(policyBefore.body.policy.minStreak, 2);
  assert.equal(policyBefore.body.policy.dailyLimit, 5);

  const missingProject = await call('put', '/api/work/decision-policy', { body: { enabled: true } });
  assert.equal(missingProject.status, 400);
  const enabled = await call('put', '/api/work/decision-policy', { body: { projectId, enabled: true } });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.auto, true);
  assert.equal(enabled.body.policy.projectAuto, true);

  const suggestion = await call('post', '/api/work/plans/suggest', { body: { goal: GOAL, projectId, executors: ['claude-code', 'model'] } });
  assert.equal(suggestion.status, 200, JSON.stringify(suggestion.body));
  assert.equal(suggestion.body.autoDecision.applied, true);
  assert.equal(suggestion.body.autoDecision.ruleId, ruleId);
  assert.equal(suggestion.body.steps[0].executorId, 'model');

  const queuedPlan = await call('post', '/api/work/plans', { body: { goal: GOAL, projectId, steps: suggestion.body.steps, autoRun: true, deferLaunch: true, suggestionId: suggestion.body.suggestionId } });
  assert.equal(queuedPlan.status, 201, JSON.stringify(queuedPlan.body));
  const queuedTicket = queuedPlan.body.plan.steps[0].ticketId;
  const detail = await call('get', '/api/work/tickets/:id', { params: { id: queuedTicket } });
  assert.equal(detail.body.ticket.status, 'queued');
  assert.equal(detail.body.autoDecision.action, 'model');
  assert.equal(detail.body.autoDecision.cancelled, false);

  const undone = await call('post', '/api/work/tickets/:id/actions', { params: { id: queuedTicket }, body: { action: 'undo_auto', input: { reason: '路由撤销' } } });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(undone.body.cancelled, true);
  assert.equal(undone.body.ticket.status, 'awaiting_review');
  const afterUndo = await call('get', '/api/work/tickets/:id', { params: { id: queuedTicket } });
  assert.equal(afterUndo.body.autoDecision.cancelled, true);
  assert.equal(afterUndo.body.autoDecision.cancelReason, '路由撤销');

  // 再生成一条建议并立即启动：已启动后撤销返回 409 且不终止进程。
  const liveGoal = '修复登录回调并补测试';
  const liveRule = await call('post', '/api/work/decision-rules', { body: { type: 'executor', goal: liveGoal, action: 'model', projectId, status: 'confirmed', confidence: 0.9, provenance: ['e4', 'e5', 'e6'] } });
  assert.equal(liveRule.status, 200);
  seedLog.record({ kind: 'plan', projectId, ruleId: liveRule.body.rule.id, outcome: 'completed', task: '支付成功1' });
  seedLog.record({ kind: 'plan', projectId, ruleId: liveRule.body.rule.id, outcome: 'completed', task: '支付成功2' });
  const liveSuggestion = await call('post', '/api/work/plans/suggest', { body: { goal: liveGoal, projectId, executors: ['claude-code', 'model'] } });
  assert.equal(liveSuggestion.body.autoDecision.applied, true, JSON.stringify(liveSuggestion.body.autoDecision));
  const livePlan = await call('post', '/api/work/plans', { body: { goal: liveGoal, projectId, steps: liveSuggestion.body.steps, autoRun: true, suggestionId: liveSuggestion.body.suggestionId } });
  const liveTicket = livePlan.body.plan.steps[0].ticketId;
  const liveDetail = await call('get', '/api/work/tickets/:id', { params: { id: liveTicket } });
  assert.equal(liveDetail.body.ticket.status, 'working');
  const tooLate = await call('post', '/api/work/tickets/:id/actions', { params: { id: liveTicket }, body: { action: 'undo_auto' } });
  assert.equal(tooLate.status, 409);
  assert.equal(tooLate.body.code, 'AUTO_DECISION_TOO_LATE');
  assert.match(tooLate.body.error, /撤销太晚/);
  assert.equal(stats.stops, 0);
});
