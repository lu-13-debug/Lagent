import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { Store } from './store.js';
import { createDecisionRules, evaluateShadow } from './work/decision-rules.js';
import { createDecisionMemory } from './work/decision-memory.js';
import { taskSignature } from './work/task-signature.js';
import { buildPlannerPrompt } from './work/agent-planner.js';
import { pickExecutor } from './work/orchestrator/capabilities.js';
import { routeTask } from './work/router.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createWorkEngine } from './work/engine.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fixture(t, options = {}) {
  const dir = createTempDir('lagent-decision-rules-');
  const store = new Store(dir);
  t.after(() => { store.close(); removeTempDir(dir); });
  const env = options.env || { LAGENT_DECISION_LOG: '1' };
  return { dir, store, rules: createDecisionRules({ store, env, ownerId: options.ownerId || 'local' }), env };
}

test('D1-2 规则生命周期：候选→确认→退役、去重合并、跨 owner 拒绝、默认关闭', t => {
  const off = fixture(t, { env: {} });
  assert.equal(off.rules.enabled, false);
  assert.deepEqual(off.rules.list(), []);
  assert.throws(() => off.rules.create({ type: 'executor', goal: '修复登录 bug', action: 'model' }), { status: 503 });

  const { rules, store } = fixture(t);
  const first = rules.create({ type: 'executor', goal: '修复登录接口 bug', action: 'model', projectId: 'p1', provenance: ['e1'], confidence: 0.7 });
  assert.equal(first.status, 'candidate');
  assert.equal(first.support, 1);
  const sameEvidence = rules.create({ type: 'executor', goal: '修复登录接口 bug', action: 'model', projectId: 'p1', provenance: ['e1'] });
  assert.equal(sameEvidence.id, first.id);
  assert.equal(sameEvidence.support, 1, '重复归纳同一证据不重复累加');
  const merged = rules.create({ type: 'executor', goal: '修复登录接口 bug', action: 'model', projectId: 'p1', provenance: ['e2', 'e3'], support: 2 });
  assert.equal(merged.id, first.id);
  assert.equal(merged.support, 3);
  assert.deepEqual(merged.provenance, ['e1', 'e2', 'e3']);
  assert.equal(rules.list({ projectId: 'p1' }).length, 1);
  assert.equal(rules.list({ projectId: 'p2' }).length, 0, '项目作用域隔离');

  const confirmed = rules.confirm(first.id);
  assert.equal(confirmed.status, 'confirmed');
  const retired = rules.retire(first.id);
  assert.equal(retired.status, 'retired');
  assert.throws(() => rules.confirm('missing-id'), { status: 404 });

  const otherRules = createDecisionRules({ store, env: { LAGENT_DECISION_LOG: '1' }, ownerId: 'other' });
  const foreign = otherRules.create({ type: 'executor', goal: '另一个账号的规则', action: 'claude-code' });
  assert.throws(() => rules.confirm(foreign.id), { status: 403 });
  assert.throws(() => rules.retire(foreign.id), { status: 403 });
  assert.equal(rules.get(foreign.id), null);
  assert.equal(rules.list().every(row => row.ownerId === 'local'), true);
});

test('D1-3 规则归纳：三次相同修正生成候选，两次/冲突不生成，重复不建，不自动确认', t => {
  const { rules } = fixture(t);
  const signature = taskSignature('修复登录接口 bug 并补测试', { projectId: 'p1' });
  const event = (id, action, sig = signature) => ({
    id, ownerId: 'local', kind: 'plan', projectId: 'p1', taskLabel: '修复登录接口 bug 并补测试',
    signature: sig, candidates: ['claude-code', 'model'],
    suggested: [{ executorId: 'claude-code' }], final: [{ executorId: action }],
    diff: { executorChanges: [{ index: 0, from: 'claude-code', to: action }] }
  });
  const three = [event('e1', 'model'), event('e2', 'model'), event('e3', 'model')];
  assert.deepEqual(rules.induce(three.slice(0, 2)), [], '两次相同修正不生成');
  const created = rules.induce(three);
  assert.equal(created.length, 1);
  assert.equal(created[0].status, 'candidate', '默认只生成候选');
  assert.equal(created[0].action, 'model');
  assert.equal(created[0].support, 3);
  assert.deepEqual(rules.induce(three), [], '重复归纳不重复建');
  assert.equal(storeCount(rules), 1);

  const conflict = [event('c1', 'model'), event('c2', 'model'), event('c3', 'claude-code'), event('c4', 'claude-code')];
  const conflictRules = fixture(t).rules;
  assert.deepEqual(conflictRules.induce(conflict), [], '选择冲突不生成');
  assert.deepEqual(rules.induce([{}]), [], '异常事件不影响收尾');

  // 候选规则不参与 confirmed 偏好与 decide。
  assert.deepEqual(rules.preferredExecutors({ signature, projectId: 'p1' }), []);
  assert.equal(rules.decide({ signature, projectId: 'p1', candidates: ['claude-code', 'model'] }).ask, true);
  rules.confirm(created[0].id);
  assert.deepEqual(rules.preferredExecutors({ signature, projectId: 'p1' }), ['model']);
  assert.match(rules.preferencesFor({ signature, projectId: 'p1' })[0], /优先 model/);
});

function storeCount(rules) {
  return rules.list({ type: 'executor', status: 'candidate' }).length;
}

test('D1-2 规则匹配与 decide：优先已确认规则，候选/不可用/低置信度回退', t => {
  const { rules } = fixture(t);
  const signature = taskSignature('修复登录接口 bug', { projectId: 'p1' });
  const rule = rules.create({ type: 'executor', goal: '修复登录接口 bug', action: 'model', projectId: 'p1', status: 'confirmed', confidence: 0.9, provenance: ['e1', 'e2', 'e3'] });
  const decision = rules.decide({ signature, projectId: 'p1', candidates: ['claude-code', 'model'] });
  assert.equal(decision.ask, false);
  assert.equal(decision.action, 'model');
  assert.deepEqual(decision.evidence, ['e1', 'e2', 'e3']);
  assert.equal(rules.decide({ signature, projectId: 'p1', candidates: ['claude-code'] }).ask, true, '候选集合没有该执行器时回退询问');
  assert.equal(rules.decide({ signature, projectId: 'p2', candidates: ['claude-code', 'model'] }).ask, true, '跨项目规则不命中');
  assert.equal(rules.decide({ signature: taskSignature('做一份发布演示文稿', { projectId: 'p1' }), projectId: 'p1', candidates: ['model'] }).ask, true, '无规则时 ask');
  const candidate = rules.create({ type: 'executor', goal: '修复支付回调异常', action: 'codex', projectId: 'p1', confidence: 0.9 });
  assert.equal(candidate.status, 'candidate');
  assert.equal(rules.decide({ goal: '修复支付回调异常', projectId: 'p1', candidates: ['codex', 'claude-code'] }).ask, true);

  // 执行器偏好：有规则可选偏好，不可用安全回退；无规则保留原行为。
  const available = ['claude-code', 'codex'];
  assert.deepEqual(rules.preferredExecutors({ signature, projectId: 'p1', available: ['claude-code'] }), []);
  assert.equal(pickExecutor(available, { writes: true }, ['model']), 'claude-code');
  const codexRule = rules.create({ type: 'executor', goal: '修复登录接口 bug', action: 'codex', projectId: 'p1', status: 'confirmed', confidence: 0.9 });
  assert.deepEqual(rules.preferredExecutors({ goal: '修复登录接口 bug', projectId: 'p1', available }), ['codex']);
  assert.equal(pickExecutor(available, { writes: true }, ['codex']), 'codex');
  const roster = id => ({
    id, health: 'available', permissions: { allowed: true }, capabilities: ['reads', 'writes', 'commands'],
    domains: ['code'], deliverables: ['patch'], executionLocation: 'local', costTier: 2, latencyTier: 1, reliability: { successRate: 0.8 }
  });
  const base = routeTask({ goal: '修复登录接口 bug', analysis: { domain: 'code', deliverable: 'patch', requiredCapabilities: ['reads', 'writes'], risk: 'write-local', confidence: 0.8 }, roster: [roster('claude-code'), roster('codex')], policy: {} });
  const learned = routeTask({ goal: '修复登录接口 bug', analysis: { domain: 'code', deliverable: 'patch', requiredCapabilities: ['reads', 'writes'], risk: 'write-local', confidence: 0.8 }, roster: [roster('claude-code'), roster('codex')], policy: {}, learnedPreferred: ['codex'] });
  assert.equal(base.chosenExecutor, 'claude-code');
  assert.equal(learned.chosenExecutor, 'codex');
  assert.ok(rule.id);
  assert.ok(codexRule.id);
});

test('D1-4 规划提示注入偏好：有规则才加段，无规则 prompt 完全不变', () => {
  const base = { goal: '修复登录接口 bug', executors: ['claude-code', 'model'], agents: [{ id: 'claude-code', name: 'Claude', capabilities: ['writes'] }], analysis: { steps: [] } };
  const without = buildPlannerPrompt(base);
  assert.equal(without.includes('用户偏好'), false);
  const withEmpty = buildPlannerPrompt({ ...base, decisionPreferences: [] });
  assert.equal(withEmpty, without);
  const withRule = buildPlannerPrompt({ ...base, decisionPreferences: ['当 fix · src/** 时，优先 model（置信度 90% / 依据 3 条）'] });
  assert.match(withRule, /用户偏好/);
  assert.match(withRule, /优先 model/);
  assert.match(withRule, /不得违反安全策略/);
});

test('D1-4/D1-5 引擎规划把已确认规则传给规划器', async t => {
  const dir = createTempDir('lagent-decision-engine-');
  const store = new Store(dir);
  let seen = null;
  const executor = (id, kind) => ({ id, name: id, kind, available: true, capabilities: ['reads', 'writes', 'commands'], validateInput: input => input, start: (t, a) => ({ id: a.id }), get: () => null });
  const engine = createWorkEngine(store, createExecutorRegistry([executor('claude-code', 'cli'), executor('model', 'model')]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_DECISION_LOG: '1' },
    policy: { allowedExecutors: ['claude-code', 'model'] },
    planner: async input => { seen = input; return { steps: [{ executorId: 'claude-code', text: '实现登录接口' }, { executorId: 'model', text: '写发布说明' }], model: { provider: 'local', model: 'test' } }; }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  await engine.suggestPlan({ goal: '实现登录接口并写发布说明', executors: ['claude-code', 'model'] });
  assert.deepEqual(seen.decisionPreferences, [], '无规则时不注入偏好');
  engine.createDecisionRule({ type: 'executor', goal: '实现登录接口并写发布说明', action: 'model', status: 'confirmed', confidence: 0.9 });
  await engine.suggestPlan({ goal: '实现登录接口并写发布说明', executors: ['claude-code', 'model'] });
  assert.equal(seen.decisionPreferences.length, 1);
  assert.match(seen.decisionPreferences[0], /优先 model/);
});

test('D1-7 影子评估：隐藏 final 统计 top-1 与 ask，无数据输出 0 样本', () => {
  const signature = { category: 'bugfix', verbs: ['fix'], scopes: ['src/**'], needs: ['reads', 'writes'], projectId: 'p1', risk: 'write-local', size: 'small' };
  const events = [
    { id: 'e1', kind: 'plan', projectId: 'p1', signature, candidates: ['claude-code', 'model'], suggested: [{ executorId: 'claude-code' }], final: [{ executorId: 'model' }] },
    { id: 'e2', kind: 'plan', projectId: 'p1', signature, candidates: ['claude-code', 'model'], suggested: [{ executorId: 'claude-code' }], final: [{ executorId: 'model' }] },
    { id: 'e3', kind: 'plan', projectId: 'p1', signature, candidates: ['claude-code', 'model'], suggested: [{ executorId: 'model' }], final: [{ executorId: 'model' }] },
    { id: 'e4', kind: 'plan', projectId: 'p1', signature: { ...signature, category: 'docs', verbs: ['write'] }, candidates: ['model'], suggested: [{ executorId: 'model' }], final: [{ executorId: 'model' }] }
  ];
  const rules = [{ id: 'r1', type: 'executor', projectId: 'p1', status: 'confirmed', action: 'model', confidence: 0.9, provenance: ['e1'], match: signature }];
  const result = evaluateShadow(events, { rules });
  assert.equal(result.samples, 4);
  assert.equal(result.top1, 3);
  assert.equal(result.top1Rate, 0.75);
  assert.equal(result.ask, 1);
  assert.equal(result.askRate, 0.25);
  assert.equal(result.byType.executor.samples, 4);
  assert.deepEqual(evaluateShadow([], { rules }), { samples: 0, top1: 0, top1Rate: null, ask: 0, askRate: null, byType: {} });
});

test('D1-2 路由：decision-rules CRUD/确认/停用与开关关闭时返回空', async t => {
  const dir = createTempDir('lagent-decision-rule-routes-');
  const store = new Store(dir);
  const app = express();
  app.use(express.json());
  const previous = process.env.LAGENT_DECISION_LOG;
  process.env.LAGENT_DECISION_LOG = '1';
  const close = registerWork(app, store, createExecutorRegistry([{ id: 'claude-code', name: 'claude-code', kind: 'cli', available: true, capabilities: ['reads', 'writes'], validateInput: input => input, start: () => ({}), get: () => null }]), { workspace: dir, ownerId: 'local' });
  t.after(() => {
    if (previous === undefined) delete process.env.LAGENT_DECISION_LOG; else process.env.LAGENT_DECISION_LOG = previous;
    close(); store.close(); removeTempDir(dir);
  });
  const layer = (method, path) => app.router.stack.find(item => item.route?.path === path && item.route.methods?.[method]);
  const call = async (method, path, { query = {}, body = {}, params = {} } = {}) => {
    let output;
    const res = { statusCode: 200, status(value) { this.statusCode = value; return this; }, json(value) { output = value; return this; } };
    await layer(method, path).route.stack[0].handle({ query, body, params }, res);
    return { status: res.statusCode, body: output };
  };
  const get = await call('get', '/api/work/decision-rules');
  assert.equal(get.status, 200);
  assert.equal(get.body.enabled, true);
  assert.deepEqual(get.body.rules, []);
  const created = await call('post', '/api/work/decision-rules', { body: { type: 'executor', goal: '修复登录接口 bug', action: 'model', status: 'confirmed', projectId: 'p1' } });
  assert.equal(created.body.rule.status, 'confirmed');
  const listed = await call('get', '/api/work/decision-rules', { query: { projectId: 'p1' } });
  assert.equal(listed.body.rules.length, 1);
  const retired = await call('post', '/api/work/decision-rules/:id/retire', { params: { id: created.body.rule.id } });
  assert.equal(retired.body.rule.status, 'retired');
  const confirmed = await call('post', '/api/work/decision-rules/:id/confirm', { params: { id: created.body.rule.id } });
  assert.equal(confirmed.body.rule.status, 'confirmed');
});
