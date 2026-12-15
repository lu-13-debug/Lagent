import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createMcpHandler } from './work/mcp.js';
import { createDecisionLog } from './work/decision-log.js';
import { createDecisionMcp } from './work/decision-mcp.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const dummyExecutor = {
  id: 'model', name: '模型', kind: 'model', available: true, requiresDataset: false, capabilities: ['reads'],
  validateInput: value => value, start: (ticket, assignment) => ({ id: assignment.id, status: 'completed', report: { summary: '' }, artifacts: {} }), get: () => null
};

const GOAL = '修复登录接口并补测试';
const MCP_ON = { LAGENT_DECISION_LOG: '1', LAGENT_MCP_DECISION: '1' };

function fixture(t, env = MCP_ON) {
  const dir = createTempDir('lagent-decision-mcp-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([dummyExecutor]), () => {}, { workspace: dir, env: { ...process.env, ...env } });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const handler = createMcpHandler({ engine, env });
  const call = async (name, args, scope) => {
    try {
      const result = await handler.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { scope });
      return { ok: true, value: JSON.parse(result.content[0].text) };
    } catch (error) {
      return { ok: false, status: error.status, code: error.code, message: error.message };
    }
  };
  const list = async scope => (await handler.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, { scope })).tools.map(item => item.name);
  return { dir, store, engine, handler, call, list };
}

test('D3-1：work_decide 默认不可见且不可调用，显式开启后只读返回 action/confidence/evidence/ask', async t => {
  const off = fixture(t, { LAGENT_DECISION_LOG: '1' });
  assert.ok(!(await off.list()).includes('work_decide'));
  const hidden = await off.call('work_decide', { task: GOAL });
  assert.equal(hidden.ok, false);
  assert.equal(hidden.code, 'MCP_TOOL_NOT_FOUND');

  const f = fixture(t);
  assert.ok((await f.list()).includes('work_decide'));
  // 无规则时返回 ask:true，不瞎猜
  const none = await f.call('work_decide', { task: GOAL, projectId: 'p1', candidates: ['claude-code', 'model'] });
  assert.equal(none.ok, true);
  assert.deepEqual(none.value, { action: null, confidence: 0, evidence: [], ask: true });

  const rule = f.engine.createDecisionRule({ type: 'executor', goal: GOAL, action: 'model', projectId: 'p1', status: 'confirmed', confidence: 0.9, provenance: ['evt-1', 'evt-2'] });
  const decided = await f.call('work_decide', { type: 'executor', task: GOAL, projectId: 'p1', candidates: ['claude-code', 'model'] });
  assert.equal(decided.ok, true);
  assert.equal(decided.value.action, 'model');
  assert.equal(decided.value.ask, false);
  assert.ok(decided.value.confidence > 0.6);
  assert.deepEqual(decided.value.evidence, ['evt-1', 'evt-2']);
  assert.deepEqual(Object.keys(decided.value).sort(), ['action', 'ask', 'confidence', 'evidence']);
  // 候选不包含规则动作时仍 ask
  const other = await f.call('work_decide', { task: GOAL, projectId: 'p1', candidates: ['claude-code'] });
  assert.equal(other.value.ask, true);
  assert.equal(other.value.action, null);
  // 只读：不创建工单/计划/规则
  assert.equal(f.engine.bootstrap().tickets.length, 0);
  assert.equal((f.engine.bootstrap().plans || []).length, 0);
  assert.equal(f.engine.listDecisionRules({ projectId: 'p1' }).length, 1);
  // 非法输入与未知参数拒绝
  assert.equal((await f.call('work_decide', { task: '' })).status, 400);
  assert.equal((await f.call('work_decide', { task: GOAL, prompt: '泄露全文' })).status, 400);
  assert.equal((await f.call('work_decide', { task: GOAL, type: 'bad' })).status, 400);
  assert.ok(rule.id);
});

test('D3-1：work_decide 遵守 owner 隔离、作用域工具白名单与绑定项目', async t => {
  const f = fixture(t);
  f.engine.createDecisionRule({ type: 'executor', goal: GOAL, action: 'model', projectId: 'p1', status: 'confirmed', confidence: 0.9 });
  // 其他 owner 看不到本 owner 的规则
  const otherEngine = createWorkEngine(f.store, createExecutorRegistry([dummyExecutor]), () => {}, {
    workspace: f.dir, ownerId: 'bob', env: { ...process.env, ...MCP_ON }
  });
  t.after(() => otherEngine.close());
  const bobHandler = createMcpHandler({ engine: otherEngine, env: MCP_ON });
  const bobResult = await bobHandler.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'work_decide', arguments: { task: GOAL, projectId: 'p1' } } });
  assert.deepEqual(JSON.parse(bobResult.content[0].text), { action: null, confidence: 0, evidence: [], ask: true });
  // 工具白名单
  const denied = await f.call('work_decide', { task: GOAL, projectId: 'p1' }, { tools: ['work_get_ticket'] });
  assert.equal(denied.ok, false);
  assert.equal(denied.status, 403);
  // 绑定项目：自动填充 projectId，跨项目 403
  const bound = await f.call('work_decide', { task: GOAL, candidates: ['model'] }, { projectId: 'p1', tools: ['work_decide'] });
  assert.equal(bound.ok, true);
  assert.equal(bound.value.action, 'model');
  const mismatch = await f.call('work_decide', { task: GOAL, projectId: 'p2' }, { projectId: 'p1', tools: ['work_decide'] });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.status, 403);
});

test('D3-2：work_decision_feedback 默认关闭；跨 owner 403、非法 id 404；受限限流与只读令牌拒绝', async t => {
  const off = fixture(t, { LAGENT_DECISION_LOG: '1' });
  assert.ok(!(await off.list()).includes('work_decision_feedback'));
  assert.equal((await off.call('work_decision_feedback', { decisionId: 'x', outcome: 'success' })).code, 'MCP_TOOL_NOT_FOUND');

  const f = fixture(t, { ...MCP_ON, LAGENT_DECISION_FEEDBACK_LIMIT: '1' });
  const log = createDecisionLog({ store: f.store, ownerId: 'local' });
  const rule = f.engine.createDecisionRule({ type: 'executor', goal: GOAL, action: 'model', projectId: 'p1', status: 'confirmed', confidence: 0.8, provenance: ['a'] });
  const event = log.record({ kind: 'plan', projectId: 'p1', ruleId: rule.id, task: GOAL, outcome: 'created' });
  const bobEvent = log.record({ kind: 'plan', ownerId: 'bob', projectId: 'p1', task: GOAL, outcome: 'created' });
  assert.equal((await f.call('work_decision_feedback', { decisionId: 'missing', outcome: 'success' })).status, 404);
  const cross = await f.call('work_decision_feedback', { decisionId: bobEvent.id, outcome: 'success' });
  assert.equal(cross.ok, false);
  assert.equal(cross.status, 403);
  // 只接受 decisionId/outcome/note，拒绝任意 prompt/内容/密钥字段
  const extra = await f.call('work_decision_feedback', { decisionId: event.id, outcome: 'success', prompt: '原文' });
  assert.equal(extra.status, 400);
  const badOutcome = await f.call('work_decision_feedback', { decisionId: event.id, outcome: 'maybe' });
  assert.equal(badOutcome.status, 400);
  // 只读令牌不能调用反馈（写入置信度）
  const readonly = await f.call('work_decision_feedback', { decisionId: event.id, outcome: 'success' }, { readOnly: true, tools: ['work_decision_feedback'] });
  assert.equal(readonly.ok, false);
  assert.equal(readonly.status, 403);
  // 绑定项目令牌不能反馈其他项目事件
  const otherEvent = log.record({ kind: 'plan', projectId: 'p2', ruleId: rule.id, task: GOAL });
  const crossProject = await f.call('work_decision_feedback', { decisionId: otherEvent.id, outcome: 'success' }, { projectId: 'p1', tools: ['work_decision_feedback'] });
  assert.equal(crossProject.ok, false);
  assert.equal(crossProject.status, 403);

  // 成功反馈提升置信度，并写入脱敏后的短备注
  const ok = await f.call('work_decision_feedback', { decisionId: event.id, outcome: 'success', note: '有效 token=sk-secret1234567890 完成' });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.adjusted, true);
  assert.equal(ok.value.ruleId, rule.id);
  assert.ok(ok.value.confidence > 0.8);
  assert.ok(!ok.value.note.includes('sk-secret1234567890'));
  const updatedRule = f.engine.listDecisionRules({ projectId: 'p1' }).find(row => row.id === rule.id);
  assert.equal(updatedRule.action, rule.action);
  assert.equal(updatedRule.status, 'confirmed');
  assert.deepEqual(updatedRule.match, rule.match);
  assert.equal(updatedRule.ownerId, 'local');
  const updatedEvent = log.get(event.id);
  assert.equal(updatedEvent.outcome, 'success');
  assert.ok(updatedEvent.feedbackAt);
  assert.ok(!updatedEvent.feedbackNote.includes('sk-secret1234567890'));
  // 限流：每分钟 1 次，第 2 次 429
  const limited = await f.call('work_decision_feedback', { decisionId: event.id, outcome: 'failed' });
  assert.equal(limited.ok, false);
  assert.equal(limited.status, 429);
});

test('D3-2：成功/失败反馈只调整置信度并保留规则内容与历史', async t => {
  const dir = createTempDir('lagent-decision-feedback-');
  const store = new Store(dir);
  t.after(() => { store.close(); removeTempDir(dir); });
  let nowMs = 1000000;
  let clock = '2026-12-15T00:00:00.000Z';
  const log = createDecisionLog({ store, ownerId: 'local', now: () => clock });
  const rulesStore = [];
  const rules = {
    enabled: true,
    get: id => rulesStore.find(row => row.id === id) || null,
    decide: () => ({ action: null, confidence: 0, evidence: [], ask: true }),
    adjustConfidence(id, { delta = -0.15, floor = 0.1 } = {}) {
      const row = rulesStore.find(item => item.id === id);
      if (!row) return null;
      const before = row.confidence;
      row.confidence = Math.max(floor, Math.min(1, Math.round((before + delta) * 1000) / 1000));
      row.history = [...(row.history || []), before];
      return row;
    }
  };
  const rule = { id: 'r1', ownerId: 'local', type: 'executor', action: 'model', status: 'confirmed', confidence: 0.5, match: { verbs: ['fix'] } };
  rulesStore.push(rule);
  const event = log.record({ kind: 'plan', projectId: 'p1', ruleId: 'r1', outcome: 'created', task: '修复' });
  const service = createDecisionMcp({ log, rules, ownerId: 'local', now: () => clock, nowMs: () => nowMs, env: { LAGENT_DECISION_FEEDBACK_LIMIT: '10' } });
  const up = service.feedback({ decisionId: event.id, outcome: 'completed', note: '  ok  ' });
  assert.equal(up.adjusted, true);
  assert.equal(up.confidence, 0.55);
  assert.equal(up.note, 'ok');
  const down = service.feedback({ decisionId: event.id, outcome: 'failed', note: '结果不对' });
  assert.equal(down.confidence, 0.45);
  assert.equal(rulesStore[0].action, 'model');
  assert.equal(rulesStore[0].status, 'confirmed');
  assert.deepEqual(rulesStore[0].match, { verbs: ['fix'] });
  assert.equal(rulesStore[0].ownerId, 'local');
  assert.ok(Array.isArray(rulesStore[0].history) && rulesStore[0].history.length === 2);
  // 时间推进后限流恢复
  nowMs += 61000;
  const again = service.feedback({ decisionId: event.id, outcome: 'cancelled' });
  assert.equal(again.adjusted, true);
});

test('D3-2：决策日志关闭时即使暴露 MCP 工具也拒绝修改规则与事件', async t => {
  const f = fixture(t, { LAGENT_MCP_DECISION: '1' });
  const log = createDecisionLog({ store: f.store, ownerId: 'local' });
  const event = log.record({ kind: 'plan', projectId: 'p1', task: GOAL, outcome: 'created' });
  const result = await f.call('work_decision_feedback', { decisionId: event.id, outcome: 'success' });
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.equal(log.get(event.id).outcome, 'created');
  const decide = await f.call('work_decide', { task: GOAL, projectId: 'p1' });
  assert.equal(decide.ok, true);
  assert.equal(decide.value.ask, true);
});
