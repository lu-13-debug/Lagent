import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.js';
import { createDecisionLog } from './work/decision-log.js';
import { createDecisionRules } from './work/decision-rules.js';
import { createDecisionPolicy, decisionAutoMode, riskLevelOf } from './work/decision-policy.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function policyFixture(t, { env = { LAGENT_DECISION_LOG: '1', LAGENT_DECISION_AUTO: 'auto' }, ownerId = 'local', overrides = {} } = {}) {
  const dir = createTempDir('lagent-decision-policy-');
  const store = new Store(dir);
  t.after(() => { store.close(); removeTempDir(dir); });
  let clock = '2026-12-15T08:00:00.000Z';
  const now = () => clock;
  const tick = ms => { clock = new Date(Date.parse(clock) + ms).toISOString(); };
  const log = createDecisionLog({ store, ownerId, now });
  const rules = createDecisionRules({ store, env, ownerId, now });
  const policy = createDecisionPolicy({ store, env, ownerId, now, log, rules, ...overrides });
  return { dir, store, log, rules, policy, now, tick };
}

const GOAL = '修复登录接口并补测试';

test('D2-3 开关：LAGENT_DECISION_AUTO 只支持 0|suggest|auto，默认 0，关闭时回退 ask', t => {
  assert.equal(decisionAutoMode({}), '0');
  assert.equal(decisionAutoMode({ LAGENT_DECISION_AUTO: 'auto' }), 'auto');
  assert.equal(decisionAutoMode({ LAGENT_DECISION_AUTO: 'suggest' }), 'suggest');
  assert.equal(decisionAutoMode({ LAGENT_DECISION_AUTO: 'AUTO ' }), 'auto');
  assert.equal(decisionAutoMode({ LAGENT_DECISION_AUTO: 'on' }), '0');
  assert.equal(decisionAutoMode({ LAGENT_DECISION_AUTO: 'force' }), '0');
  const off = policyFixture(t, { env: { LAGENT_DECISION_LOG: '1' } }).policy;
  assert.equal(off.mode, '0');
  assert.equal(off.enabled, false);
  const decision = off.evaluate({ goal: GOAL, projectId: 'p1', candidates: ['model'], risk: 'read-only' });
  assert.equal(decision.decision, 'ask');
  assert.equal(decision.applied, false);
  assert.equal(decision.reason, 'disabled');
  const high = riskLevelOf('destructive');
  assert.equal(high, 'high');
  assert.equal(riskLevelOf('write-local'), 'medium');
  assert.equal(riskLevelOf('read-only'), 'low');
});

test('D2-3 门控：仅命中已确认同项目规则、置信度达标、低/中风险且类型允许时才应用', t => {
  const { policy, rules, log, tick } = policyFixture(t);
  const rule = rules.create({ type: 'executor', goal: GOAL, action: 'model', projectId: 'p1', status: 'confirmed', confidence: 0.9, provenance: ['e1', 'e2', 'e3'] });
  const base = { goal: GOAL, projectId: 'p1', type: 'executor', candidates: ['claude-code', 'model'], risk: 'read-only' };
  // 未开启项目二次确认：回退 ask
  assert.equal(policy.evaluate(base).reason, 'project_not_enabled');
  policy.setProjectAuto('p1', true);
  // 连续成功不足 2 次
  assert.equal(policy.evaluate(base).reason, 'success_streak');
  log.record({ kind: 'plan', projectId: 'p1', ruleId: rule.id, outcome: 'completed', task: '历史1' });
  tick(1000);
  log.record({ kind: 'plan', projectId: 'p1', ruleId: rule.id, outcome: 'completed', task: '历史2' });
  tick(1000);
  const applied = policy.evaluate(base);
  assert.equal(applied.decision, 'apply');
  assert.equal(applied.applied, true);
  assert.equal(applied.action, 'model');
  assert.equal(applied.ruleId, rule.id);
  assert.equal(applied.reason, 'applied');

  // 高风险（external-send/destructive）永不自动应用
  assert.equal(policy.evaluate({ ...base, risk: 'external-send' }).decision, 'ask');
  assert.equal(policy.evaluate({ ...base, risk: 'destructive' }).reason, 'risk_too_high');
  assert.equal(policy.evaluate({ ...base, risk: 'write-local' }).decision, 'apply', '中等风险允许');
  // 类型限制：tool 不允许；template/plan_shape 允许（需规则命中）
  assert.equal(policy.evaluate({ ...base, type: 'tool' }).reason, 'type_not_allowed');
  const templateRule = rules.create({ type: 'template', goal: GOAL, action: 'tpl-1', projectId: 'p1', status: 'confirmed', confidence: 0.9 });
  assert.equal(policy.evaluate({ goal: GOAL, projectId: 'p1', type: 'template', candidates: [], risk: 'low' }).reason, 'success_streak');
  log.record({ kind: 'plan', projectId: 'p1', ruleId: templateRule.id, outcome: 'completed', task: '模板1' });
  tick(1000);
  log.record({ kind: 'plan', projectId: 'p1', ruleId: templateRule.id, outcome: 'completed', task: '模板2' });
  tick(1000);
  const shape = rules.create({ type: 'plan_shape', goal: GOAL, action: 'shape-1', projectId: 'p1', status: 'confirmed', confidence: 0.9 });
  assert.ok(templateRule.id && shape.id);
  assert.equal(policy.evaluate({ goal: GOAL, projectId: 'p1', type: 'template', candidates: [], risk: 'low' }).decision, 'apply');
  // 候选集合不含规则动作时回退
  assert.equal(policy.evaluate({ ...base, candidates: ['claude-code'] }).decision, 'ask');
});

test('D2-3 门控：低置信度、跨项目、连续失败中断、每日上限都回退 ask', t => {
  const { policy, rules, log, tick } = policyFixture(t, { overrides: { dailyLimit: 2 } });
  policy.setProjectAuto('p1', true);
  const low = rules.create({ type: 'executor', goal: '修复支付回调异常', action: 'model', projectId: 'p1', status: 'confirmed', confidence: 0.7, provenance: ['a', 'b', 'c'] });
  const lowResult = policy.evaluate({ goal: '修复支付回调异常', projectId: 'p1', candidates: ['claude-code', 'model'], risk: 'read-only' });
  assert.equal(lowResult.decision, 'ask');
  assert.equal(lowResult.reason, 'low_confidence', '规则置信度 0.7 低于 0.75 阈值');

  const rule = rules.create({ type: 'executor', goal: GOAL, action: 'model', projectId: 'p1', status: 'confirmed', confidence: 0.9 });
  // 跨项目：规则不生效；显式传入他项目规则也会被拒绝
  assert.equal(policy.evaluate({ goal: GOAL, projectId: 'p2', candidates: ['model'], risk: 'read-only' }).decision, 'ask');
  assert.equal(policy.evaluate({ goal: GOAL, projectId: 'p2', candidates: ['model'], risk: 'read-only', rule, decision: { action: 'model', confidence: 0.9, ruleId: rule.id, ask: false } }).reason, 'cross_project');
  // 连续成功中断：旧完成 → 中间失败 → 最新完成 = streak 1
  log.record({ kind: 'plan', projectId: 'p1', ruleId: rule.id, outcome: 'completed', task: '成功1' });
  tick(1000);
  log.record({ kind: 'plan', projectId: 'p1', ruleId: rule.id, outcome: 'failed', task: '失败1' });
  tick(1000);
  log.record({ kind: 'plan', projectId: 'p1', ruleId: rule.id, outcome: 'completed', task: '成功2' });
  tick(1000);
  assert.equal(policy.successStreak(rule.id, 'p1'), 1);
  assert.equal(policy.evaluate({ goal: GOAL, projectId: 'p1', candidates: ['model'], risk: 'read-only' }).reason, 'success_streak');
  log.record({ kind: 'plan', projectId: 'p1', ruleId: rule.id, outcome: 'completed', task: '成功3' });
  tick(1000);
  assert.equal(policy.evaluate({ goal: GOAL, projectId: 'p1', candidates: ['model'], risk: 'read-only' }).decision, 'apply');
  // 每日自动次数上限 2：已有 2 条自动记录则回退
  log.record({ kind: 'plan', projectId: 'p1', task: '自动1', autoApplied: true, applied: true, outcome: 'completed' });
  tick(1000);
  log.record({ kind: 'plan', projectId: 'p1', task: '自动2', autoApplied: true, applied: true, outcome: 'completed' });
  tick(1000);
  assert.equal(policy.dailyAppliedCount(), 2);
  const limited = policy.evaluate({ goal: GOAL, projectId: 'p1', candidates: ['model'], risk: 'read-only' });
  assert.equal(limited.decision, 'ask');
  assert.equal(limited.reason, 'daily_limit');
  assert.ok(low.id);
});

test('D2-3 门控：suggest 模式只给建议不改步骤；auto 模式需项目二次确认；无规则/关闭不写事件', async t => {
  const suggest = policyFixture(t, { env: { LAGENT_DECISION_LOG: '1', LAGENT_DECISION_AUTO: 'suggest' } });
  suggest.rules.create({ type: 'executor', goal: GOAL, action: 'model', projectId: 'p1', status: 'confirmed', confidence: 0.9 });
  const steps = [{ executorId: 'claude-code', text: '实现' }, { executorId: 'model', text: '测试' }];
  const suggestion = suggest.policy.applyPlanSuggestion({ goal: GOAL, projectId: 'p1', analysis: { risk: 'low' }, routing: { chosenExecutor: 'claude-code' }, steps, candidates: ['claude-code', 'model'] });
  assert.deepEqual(suggestion.steps, steps, 'suggest 模式不改步骤');
  assert.equal(suggestion.decision.decision, 'suggest');
  assert.equal(suggestion.decision.applied, false);
  assert.equal(suggestion.decision.reason, 'suggest_only');
  assert.equal(suggestion.decision.action, 'model');

  // 默认关闭的实例不提供任何自动决策字段
  const off = policyFixture(t, { env: { LAGENT_DECISION_LOG: '1' } });
  assert.deepEqual(off.policy.applyPlanSuggestion({ goal: GOAL, projectId: 'p1', analysis: { risk: 'low' }, steps, candidates: ['model'] }), { steps, decision: null });
  // 项目开关默认关闭且按 owner 隔离；关闭决策日志时拒绝设置
  const bob = createDecisionPolicy({ store: suggest.store, env: { LAGENT_DECISION_LOG: '1', LAGENT_DECISION_AUTO: 'auto' }, ownerId: 'bob' });
  assert.equal(bob.setProjectAuto('p1', true).auto, true);
  assert.equal(suggest.policy.projectAutoEnabled('p1'), false, '其他 owner 的项目开关不可见');
  assert.equal(bob.projectAutoEnabled('p1'), true);
  const disabled = createDecisionPolicy({ store: suggest.store, env: { LAGENT_DECISION_AUTO: 'auto' }, ownerId: 'local' });
  assert.throws(() => disabled.setProjectAuto('p1', true), { status: 503 });
});

function engineFixture(t, env = { LAGENT_DECISION_LOG: '1', LAGENT_DECISION_AUTO: 'auto' }) {
  const dir = createTempDir('lagent-decision-policy-engine-');
  const projectDir = createTempDir('lagent-decision-policy-project-');
  const store = new Store(dir);
  const executor = (id, kind) => ({
    id, name: id, kind, available: true, capabilities: ['reads', 'writes', 'commands'],
    validateInput: input => input,
    start: (ticket, assignment) => ({ id: assignment.id, status: 'completed', report: { summary: '' }, artifacts: {} }),
    get: () => null
  });
  const engine = createWorkEngine(store, createExecutorRegistry([executor('claude-code', 'cli'), executor('model', 'model')]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', ...env },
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
  const project = engine.importProject({ path: projectDir, name: '策略测试项目' }).project;
  return { dir, store, engine, project };
}

function seedSuccesses(store, projectId, ruleId, outcomes = ['completed', 'completed']) {
  const log = createDecisionLog({ store, ownerId: 'local' });
  let base = Date.parse('2026-12-15T00:00:00.000Z');
  for (const outcome of outcomes) {
    log.record({ kind: 'plan', projectId, ruleId, outcome, task: `历史 ${outcome}` });
    base += 1000;
  }
}

test('D2-3 引擎：关闭时行为完全不变；auto 模式应用规则并写 decision_event 与 audit；suggest 只建议', async t => {
  const off = engineFixture(t, { LAGENT_DECISION_LOG: '1' });
  const offGoal = '修复登录接口并补测试';
  off.engine.createDecisionRule({ type: 'executor', goal: offGoal, action: 'model', projectId: off.project.id, status: 'confirmed', confidence: 0.9 });
  off.engine.setDecisionProjectAuto({ projectId: off.project.id, enabled: true });
  seedSuccesses(off.store, off.project.id, 'irrelevant');
  const offSuggestion = await off.engine.suggestPlan({ goal: offGoal, projectId: off.project.id, executors: ['claude-code', 'model'] });
  assert.equal(offSuggestion.steps[0].executorId, 'claude-code');
  assert.equal('autoDecision' in offSuggestion, false, '关闭时不返回 autoDecision');
  const offEvent = off.store.list('decision-event').find(row => row.kind === 'plan');
  assert.equal(offEvent.source, 'suggestion');
  assert.equal(Boolean(offEvent.autoApplied), false);
  assert.equal(off.store.list('work-audit').some(row => row.action === 'decision-auto'), false);

  const suggest = engineFixture(t, { LAGENT_DECISION_LOG: '1', LAGENT_DECISION_AUTO: 'suggest' });
  suggest.engine.createDecisionRule({ type: 'executor', goal: offGoal, action: 'model', projectId: suggest.project.id, status: 'confirmed', confidence: 0.9 });
  suggest.engine.setDecisionProjectAuto({ projectId: suggest.project.id, enabled: true });
  seedSuccesses(suggest.store, suggest.project.id, 'x', []);
  const suggestResult = await suggest.engine.suggestPlan({ goal: offGoal, projectId: suggest.project.id, executors: ['claude-code', 'model'] });
  assert.equal(suggestResult.steps[0].executorId, 'claude-code', 'suggest 模式不改步骤');
  assert.equal(suggestResult.autoDecision.decision, 'suggest');
  assert.equal(suggestResult.autoDecision.applied, false);
  const suggestEvent = suggest.store.list('decision-event').find(row => row.kind === 'plan');
  assert.equal(suggestEvent.source, 'suggestion');
  assert.equal(Boolean(suggestEvent.autoApplied), false);

  const auto = engineFixture(t);
  const goal = '修复登录接口并补测试';
  const rule = auto.engine.createDecisionRule({ type: 'executor', goal, action: 'model', projectId: auto.project.id, status: 'confirmed', confidence: 0.9, provenance: ['e1', 'e2', 'e3'] });
  auto.engine.setDecisionProjectAuto({ projectId: auto.project.id, enabled: true });
  seedSuccesses(auto.store, auto.project.id, rule.id);
  const result = await auto.engine.suggestPlan({ goal, projectId: auto.project.id, executors: ['claude-code', 'model'] });
  assert.equal(result.steps[0].executorId, 'model', 'auto 模式应用规则到第 1 步');
  assert.equal(result.autoDecision.decision, 'apply');
  assert.equal(result.autoDecision.applied, true);
  assert.equal(result.autoDecision.ruleId, rule.id);
  assert.equal(result.autoDecision.action, 'model');
  assert.equal(result.autoDecision.from, 'claude-code');
  assert.equal(result.autoDecision.stepIndex, 0);
  assert.equal(result.autoDecision.mode, 'auto');
  const event = auto.store.list('decision-event').find(row => row.id === result.suggestionId);
  assert.ok(event);
  assert.equal(event.kind, 'plan');
  assert.equal(event.source, 'auto');
  assert.equal(event.basis, 'rule');
  assert.equal(event.ruleId, rule.id);
  assert.equal(event.autoApplied, true);
  assert.equal(event.applied, true);
  assert.equal(event.autoType, 'executor');
  assert.equal(event.autoMode, 'auto');
  assert.equal(event.autoAction, 'model');
  assert.equal(event.autoOriginal, 'claude-code');
  assert.equal(event.autoStepIndex, 0);
  assert.ok(event.appliedAt);
  const audits = auto.store.list('work-audit').filter(row => row.action === 'decision-auto');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].result, 'applied');
  assert.equal(audits[0].executor, 'model');

  const plan = auto.engine.plan({ goal, projectId: auto.project.id, steps: result.steps, autoRun: false, suggestionId: result.suggestionId });
  const ticket = plan.steps[0].ticketId;
  assert.equal(auto.engine.detail(ticket).autoDecision.action, 'model');
  assert.equal(auto.engine.detail(ticket).autoDecision.applied, true);
  assert.equal(auto.engine.detail(ticket).autoDecision.cancelled, false);
  const serialized = JSON.stringify(auto.store.list('decision-event'));
  assert.equal(serialized.includes('END-OF-PROMPT'), false);
});

test('D2-3 引擎：高风险、低置信度、无二次确认都回退 ask 且不写 autoApplied', async t => {
  const f = engineFixture(t);
  const goal = '修复登录接口并补测试';
  const rule = f.engine.createDecisionRule({ type: 'executor', goal, action: 'model', projectId: f.project.id, status: 'confirmed', confidence: 0.9 });
  seedSuccesses(f.store, f.project.id, rule.id);
  // 项目开关未打开：即使规则/连续成功都满足也回退 ask
  const noConfirm = await f.engine.suggestPlan({ goal, projectId: f.project.id, executors: ['claude-code', 'model'] });
  assert.equal(noConfirm.steps[0].executorId, 'claude-code');
  assert.equal(noConfirm.autoDecision.decision, 'ask');
  assert.equal(noConfirm.autoDecision.applied, false);
  assert.equal(noConfirm.autoDecision.reason, 'project_not_enabled');
  const events = f.store.list('decision-event').filter(row => row.kind === 'plan');
  assert.equal(events.some(row => row.autoApplied === true), false);
  assert.equal(f.store.list('work-audit').some(row => row.action === 'decision-auto' && row.result === 'applied'), false);
});

test('D2 边界：首步原本是 window 不得被自动替换，回退 ask；action 为 window 或缺少首步也拒绝', t => {
  const { policy, rules, log, tick } = policyFixture(t);
  const rule = rules.create({ type: 'executor', goal: GOAL, action: 'model', projectId: 'p1', status: 'confirmed', confidence: 0.9 });
  policy.setProjectAuto('p1', true);
  log.record({ kind: 'plan', projectId: 'p1', ruleId: rule.id, outcome: 'completed', task: '历史1' });
  tick(1000);
  log.record({ kind: 'plan', projectId: 'p1', ruleId: rule.id, outcome: 'completed', task: '历史2' });
  tick(1000);
  const windowSteps = [{ executorId: 'window', text: '操作桌面窗口' }, { executorId: 'model', text: '核对' }];
  const blocked = policy.applyPlanSuggestion({
    goal: GOAL, projectId: 'p1', analysis: { risk: 'low' }, routing: { chosenExecutor: 'window' }, steps: windowSteps, candidates: ['window', 'model']
  });
  assert.deepEqual(blocked.steps, windowSteps, '不能替换 window 首步');
  assert.equal(blocked.decision.decision, 'ask');
  assert.equal(blocked.decision.applied, false);
  assert.equal(blocked.decision.reason, 'window_not_replaceable');

  const windowAction = rules.create({ type: 'executor', goal: GOAL, action: 'window', projectId: 'p1', status: 'confirmed', confidence: 0.9 });
  log.record({ kind: 'plan', projectId: 'p1', ruleId: windowAction.id, outcome: 'completed', task: '窗口1' });
  tick(1000);
  log.record({ kind: 'plan', projectId: 'p1', ruleId: windowAction.id, outcome: 'completed', task: '窗口2' });
  tick(1000);
  // 让 window 规则排序优先：使用独立目标，避免与 model 规则竞争
  const goalWindow = '打开桌面窗口并导出设置';
  const windowRule = rules.create({ type: 'executor', goal: goalWindow, action: 'window', projectId: 'p2', status: 'confirmed', confidence: 0.95 });
  policy.setProjectAuto('p2', true);
  log.record({ kind: 'plan', projectId: 'p2', ruleId: windowRule.id, outcome: 'completed', task: '窗口历史1' });
  tick(1000);
  log.record({ kind: 'plan', projectId: 'p2', ruleId: windowRule.id, outcome: 'completed', task: '窗口历史2' });
  tick(1000);
  const plain = [{ executorId: 'model', text: '整理配置' }];
  const denied = policy.applyPlanSuggestion({
    goal: goalWindow, projectId: 'p2', analysis: { risk: 'low' }, routing: { chosenExecutor: 'model' }, steps: plain, candidates: ['model', 'window']
  });
  assert.equal(denied.decision.decision, 'ask');
  assert.equal(denied.decision.reason, 'action_not_allowed');
  assert.deepEqual(denied.steps, plain);

  const empty = policy.applyPlanSuggestion({
    goal: goalWindow, projectId: 'p2', analysis: { risk: 'low' }, routing: { chosenExecutor: 'model' }, steps: [], candidates: ['model', 'window']
  });
  assert.equal(empty.decision.decision, 'ask');
  assert.equal(empty.decision.reason, 'no_first_step');
});
