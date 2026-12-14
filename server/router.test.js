import test from 'node:test';
import assert from 'node:assert/strict';
import { routeTask } from './work/router.js';

const agent = (id, overrides = {}) => ({
  id, name: id, kind: 'cli', health: 'available', capabilities: ['reads', 'writes', 'commands'],
  permissions: { allowed: true, mode: 'workspace' },
  domains: ['code'], deliverables: ['patch'], executionLocation: 'local-node', dataBoundary: 'local-only',
  costTier: 2, latencyTier: 2, reliability: { finished: 4, succeeded: 3, failed: 1, successRate: 0.75 },
  ...overrides
});
const base = { domain: 'code', deliverable: 'patch', risk: 'write-local', requiredCapabilities: ['reads', 'writes'], confidence: 0.85 };

test('路由：代码任务选代码执行器，理由与候选分数可解释', () => {
  const result = routeTask({ goal: '修复登录接口', analysis: base, roster: [agent('claude-code'), agent('terminal', { capabilities: ['commands'], domains: ['code'], deliverables: ['patch'], costTier: 0 })] });
  assert.equal(result.chosenExecutor, 'claude-code');
  assert.equal(result.requiresApproval, false);
  assert.ok(result.candidates.length >= 1);
  assert.ok(result.candidates.every((item, index, all) => index === 0 || all[index - 1].score >= item.score));
  assert.ok(result.reasonCodes.includes('domain-fit'));
});

test('路由：办公任务优先办公画像，不默认 claude-code', () => {
  const result = routeTask({ goal: '做一份周报', analysis: { ...base, domain: 'office', deliverable: 'docx' }, roster: [agent('claude-code'), agent('model', { domains: ['code', 'office'], deliverables: ['docx'], executionLocation: 'cloud', dataBoundary: 'cloud-ok' })] });
  assert.equal(result.chosenExecutor, 'model');
});

test('路由：混合任务可以落到两个不同执行器', () => {
  const roster = [agent('model', { domains: ['code', 'office'], deliverables: ['docx', 'patch'], executionLocation: 'cloud', dataBoundary: 'cloud-ok' }), agent('claude-code')];
  assert.equal(routeTask({ goal: '改接口后写发布说明', analysis: { ...base, domain: 'mixed', deliverable: 'docx' }, roster }).chosenExecutor, 'model');
  assert.equal(routeTask({ goal: '改接口', analysis: base, roster }).chosenExecutor, 'claude-code');
});

test('路由：节点离线返回 waiting_node，不静默换机', () => {
  const result = routeTask({ goal: '整理本地文件', analysis: base, roster: [agent('claude-code')], project: { id: 'p', nodeId: 'n1' }, nodes: [{ id: 'n1', status: 'offline' }] });
  assert.equal(result.waitingNode, true);
  assert.equal(result.chosenExecutor, null);
  assert.ok(result.reasonCodes.includes('node-offline'));
  // node-hub 的列表只含已连接节点，字段是 nodeId：查不到同样按离线处理。
  const absent = routeTask({ goal: '整理本地文件', analysis: base, roster: [agent('claude-code')], project: { id: 'p', nodeId: 'n1' }, nodes: [] });
  assert.equal(absent.waitingNode, true);
  const online = routeTask({ goal: '整理本地文件', analysis: base, roster: [agent('claude-code')], project: { id: 'p', nodeId: 'n1' }, nodes: [{ nodeId: 'n1', lastSeen: '2026-12-13T00:00:00.000Z' }] });
  assert.equal(online.waitingNode, false);
  assert.equal(online.chosenExecutor, 'claude-code');
});

test('路由：权限不足与数据边界都会过滤候选', () => {
  const denied = routeTask({ goal: '修复接口', analysis: base, roster: [agent('claude-code', { permissions: { allowed: false, mode: 'read' } })] });
  assert.equal(denied.chosenExecutor, null);
  assert.ok(denied.reasonCodes.includes('no-candidate'));
  const boundary = routeTask({ goal: '修复接口', analysis: base, roster: [agent('model', { executionLocation: 'cloud', dataBoundary: 'cloud-ok' })], project: { dataBoundary: 'local-only' } });
  assert.equal(boundary.chosenExecutor, null);
  assert.ok(boundary.reasonCodes.includes('data-boundary'));
});

test('路由：用户点名覆盖域匹配，但仍然检查可用性', () => {
  const named = routeTask({ goal: '用 model 总结一下', analysis: base, roster: [agent('claude-code'), agent('model', { domains: ['office'], deliverables: ['docx'], executionLocation: 'cloud', dataBoundary: 'cloud-ok' })] });
  assert.equal(named.chosenExecutor, 'model');
  assert.ok(named.reasonCodes.includes('user-named'));
  const offline = routeTask({ goal: '用 model 总结一下', analysis: base, roster: [agent('model', { health: 'unavailable', executionLocation: 'cloud', dataBoundary: 'cloud-ok' })] });
  assert.notEqual(offline.chosenExecutor, 'model');
});

test('路由：低置信度提问而不是硬猜', () => {
  const result = routeTask({ goal: '弄一下那个东西', analysis: { ...base, confidence: 0.35, ask: '要交付什么？' }, roster: [agent('claude-code')] });
  assert.equal(result.ask, '要交付什么？');
  assert.equal(result.confidence < 0.55, true);
});

test('路由：外部发送 / 破坏性操作一律要求人批', () => {
  assert.equal(routeTask({ goal: '发送周报', analysis: { ...base, domain: 'office', deliverable: 'message', risk: 'external-send' }, roster: [agent('model', { domains: ['office'], deliverables: ['message'], executionLocation: 'cloud', dataBoundary: 'cloud-ok' })] }).requiresApproval, true);
  assert.equal(routeTask({ goal: '删除旧表', analysis: { ...base, risk: 'destructive' }, roster: [agent('claude-code')] }).requiresApproval, true);
});

test('路由：能力不匹配时升级一次再回退 model，而不是 claude-code', () => {
  const result = routeTask({ goal: '看看这个网页', analysis: { ...base, domain: 'office', deliverable: 'web', requiredCapabilities: ['reads', 'browser'] }, roster: [agent('claude-code'), agent('model', { domains: ['code', 'office'], deliverables: ['web'], executionLocation: 'cloud', dataBoundary: 'cloud-ok' })] });
  assert.equal(result.chosenExecutor, 'model');
  assert.ok(result.reasonCodes.includes('upgrade-model'));
});
