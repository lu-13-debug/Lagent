import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.js';
import { createDecisionLog } from './work/decision-log.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const GOAL = '修复登录接口并补测试';

function fixture(t, { running = true } = {}) {
  const dir = createTempDir('lagent-decision-undo-');
  const projectDir = createTempDir('lagent-decision-undo-project-');
  const store = new Store(dir);
  const stats = { stops: 0 };
  const executor = (id, kind) => ({
    id, name: id, kind, available: true, capabilities: ['reads', 'writes', 'commands'],
    validateInput: input => input,
    start: (ticket, assignment) => ({
      id: assignment.id,
      status: running ? 'running' : 'completed',
      activity: []
    }),
    stop: () => { stats.stops += 1; },
    get: () => null
  });
  const engine = createWorkEngine(store, createExecutorRegistry([executor('claude-code', 'cli'), executor('model', 'model')]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_DECISION_LOG: '1', LAGENT_DECISION_AUTO: 'auto' },
    policy: { allowedExecutors: ['claude-code', 'model'] },
    planner: async () => ({
      steps: [
        { executorId: 'claude-code', text: '实现登录接口并补测试' },
        { executorId: 'model', text: '写一份发布说明文档' }
      ],
      model: { provider: 'local', model: 'test' }
    })
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); removeTempDir(projectDir); });
  const project = engine.importProject({ path: projectDir, name: '撤销测试项目' }).project;
  return { dir, store, engine, project, stats };
}

async function autoPlan(t, { deferLaunch = true } = {}) {
  const f = fixture(t);
  const rule = f.engine.createDecisionRule({ type: 'executor', goal: GOAL, action: 'model', projectId: f.project.id, status: 'confirmed', confidence: 0.9, provenance: ['e1', 'e2', 'e3'] });
  f.engine.setDecisionProjectAuto({ projectId: f.project.id, enabled: true });
  const log = createDecisionLog({ store: f.store, ownerId: 'local' });
  log.record({ kind: 'plan', projectId: f.project.id, ruleId: rule.id, outcome: 'completed', task: '历史成功1' });
  log.record({ kind: 'plan', projectId: f.project.id, ruleId: rule.id, outcome: 'completed', task: '历史成功2' });
  const suggestion = await f.engine.suggestPlan({ goal: GOAL, projectId: f.project.id, executors: ['claude-code', 'model'] });
  assert.equal(suggestion.autoDecision.applied, true);
  const plan = f.engine.plan({ goal: GOAL, projectId: f.project.id, steps: suggestion.steps, autoRun: true, deferLaunch, suggestionId: suggestion.suggestionId });
  const ticketId = plan.steps[0].ticketId;
  return { ...f, rule, log, suggestion, plan, ticketId };
}

test('D2-4 撤销：未启动的排队工单改回 awaiting_review，事件标记 cancelled，降低规则置信度并写审计', async t => {
  const f = await autoPlan(t, { deferLaunch: true });
  const before = f.engine.detail(f.ticketId);
  assert.equal(before.ticket.status, 'queued');
  assert.equal(before.autoDecision.status, 'applied');
  assert.equal(before.autoDecision.action, 'model');
  assert.equal(before.autoDecision.cancelled, false);

  const result = f.engine.undoAutoDecision(f.ticketId, { reason: '这次选错了执行器' });
  assert.equal(result.cancelled, true);
  assert.equal(result.alreadyCancelled, false);
  assert.equal(result.ticket.status, 'awaiting_review');
  assert.equal(result.ticket.stage, 'approval');
  assert.equal(result.ticket.summary, '已撤销自动选择，等待确认');
  assert.equal(result.ticket.attention?.question, '自动选择已撤销，请确认是否继续这一步。');
  assert.equal('command' in result.ticket, false, '返回投影不能暴露控制字段');

  const event = f.store.get('decision-event', f.suggestion.suggestionId);
  assert.equal(event.applied, true, '保留曾应用的历史');
  assert.ok(event.appliedAt);
  assert.equal(event.cancelled, true);
  assert.ok(event.cancelledAt);
  assert.equal(event.cancelReason, '这次选错了执行器');
  assert.equal(event.outcome, 'cancelled');
  assert.equal(event.ruleId, f.rule.id);
  const rule = f.store.get('decision-rule', f.rule.id);
  assert.ok(Math.abs(rule.confidence - 0.75) < 1e-9, `置信度应下降 0.15，实际 ${rule.confidence}`);
  assert.deepEqual(rule.provenance, ['e1', 'e2', 'e3'], '历史依据不丢');

  const audit = f.store.list('work-audit').find(row => row.action === 'decision-auto' && row.result === 'cancelled');
  assert.ok(audit);
  assert.equal(audit.ticketId, f.ticketId);
  assert.match(audit.reason, /这次选错了执行器/);

  const after = f.engine.detail(f.ticketId);
  assert.equal(after.ticket.status, 'awaiting_review');
  assert.equal(after.autoDecision.cancelled, true);
  assert.equal(after.autoDecision.status, 'cancelled');
  assert.equal(after.autoDecision.cancelReason, '这次选错了执行器');
  assert.ok(after.autoDecision.cancelledAt);
  assert.equal(after.autoDecision.applied, true);

  // 重复撤销幂等：不重复扣置信度、不覆盖撤销时间
  const again = f.engine.undoAutoDecision(f.ticketId, { reason: '再点一次' });
  assert.equal(again.cancelled, false);
  assert.equal(again.alreadyCancelled, true);
  assert.equal(again.ticket.status, 'awaiting_review');
  assert.equal('command' in again.ticket, false);
  assert.equal(f.store.get('decision-rule', f.rule.id).confidence, rule.confidence);
  assert.equal(f.store.get('decision-event', f.suggestion.suggestionId).cancelReason, '这次选错了执行器');
});

test('D2-4 撤销：已启动工单明确提示撤销太晚，409 且不杀进程、不改事件/置信度', async t => {
  const f = await autoPlan(t, { deferLaunch: false });
  const before = f.engine.detail(f.ticketId);
  assert.equal(before.ticket.status, 'working');
  assert.equal(before.autoDecision.status, 'applied');

  assert.throws(
    () => f.engine.undoAutoDecision(f.ticketId, { reason: '想撤销' }),
    error => error.status === 409 && error.code === 'AUTO_DECISION_TOO_LATE' && /撤销太晚/.test(error.message)
  );
  assert.equal(f.stats.stops, 0, '不能终止已启动进程');
  const event = f.store.get('decision-event', f.suggestion.suggestionId);
  assert.equal(event.cancelled, undefined);
  assert.equal(event.applied, true);
  assert.notEqual(event.outcome, 'cancelled');
  assert.equal(f.store.get('decision-rule', f.rule.id).confidence, 0.9);
  const tooLate = f.store.list('work-audit').find(row => row.action === 'decision-auto' && row.result === 'too_late');
  assert.ok(tooLate);
  assert.match(tooLate.reason, /撤销太晚/);
  const after = f.engine.detail(f.ticketId);
  assert.equal(after.ticket.status, 'working');
  assert.equal(after.autoDecision.cancelled, false);
});

test('D2-4 撤销：无自动选择的工单返回 409；跨 owner 撤销被拒绝并写审计', async t => {
  const f = fixture(t);
  const manual = f.engine.plan({
    goal: GOAL,
    projectId: f.project.id,
    steps: [
      { executorId: 'claude-code', text: '实现登录接口' },
      { executorId: 'model', text: '写发布说明' }
    ],
    autoRun: false
  });
  assert.throws(
    () => f.engine.undoAutoDecision(manual.steps[0].ticketId),
    error => error.status === 409 && error.code === 'NO_AUTO_DECISION'
  );

  const other = await autoPlan(t, { deferLaunch: true });
  const intruder = createWorkEngine(other.store, createExecutorRegistry([
    { id: 'model', name: 'model', kind: 'model', available: true, capabilities: ['reads', 'writes'], validateInput: input => input, start: () => ({}), get: () => null }
  ]), () => {}, {
    env: { ...process.env, LAGENT_DECISION_LOG: '1', LAGENT_DECISION_AUTO: 'auto' },
    policy: { allowedExecutors: ['model'] },
    ownerId: 'intruder'
  });
  t.after(() => intruder.close());
  assert.throws(
    () => intruder.undoAutoDecision(other.ticketId, { reason: '越权' }),
    error => error.status === 403 && error.code === 'AUTO_DECISION_FORBIDDEN'
  );
  const denied = other.store.list('work-audit').find(row => row.action === 'decision-auto' && row.result === 'denied');
  assert.ok(denied);
  const event = other.store.get('decision-event', other.suggestion.suggestionId);
  assert.equal(event.cancelled, undefined);
  assert.equal(other.store.get('decision-rule', other.rule.id).confidence, 0.9);
});
