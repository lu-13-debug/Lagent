import test from 'node:test';
import assert from 'node:assert/strict';
import { candidateRows, overrideReasons, routingHeadline, routingMeta, routingTier } from './routing-card-data.ts';

const routing = (confidence, extra = {}) => ({ chosenExecutor: 'model', candidates: [{ executorId: 'model', score: 0.82 }, { executorId: 'claude-code', score: 0.71 }], confidence, reasonCodes: [], ...extra });
const analysis = { domain: 'office', deliverable: 'docx', risk: 'write-local' };

test('置信度分档：高自动、中显示卡片、低询问', () => {
  assert.equal(routingTier(0.82), 'auto');
  assert.equal(routingTier(0.62), 'card');
  assert.equal(routingTier(0.4), 'ask');
});

test('标题优先显示执行器与任务域，等待节点时说明原因', () => {
  assert.equal(routingHeadline(routing(0.9), analysis, () => 'Lagent'), 'Lagent · 办公');
  assert.match(routingHeadline({ ...routing(0.4), waitingNode: true, chosenExecutor: null }, analysis, () => 'Lagent'), /上线/);
  assert.match(routingHeadline({ ...routing(0.4), chosenExecutor: null, ask: '交给谁？' }, analysis, () => 'Lagent'), /交给谁/);
});

test('第二行只写交付物与风险，不堆解释', () => {
  assert.equal(routingMeta(analysis), '文档 · 本地写入');
  assert.equal(routingMeta(null), '按当前任务推断');
});

test('候选行带名称、百分制分数与可用状态', () => {
  const rows = candidateRows(routing(0.8), [{ id: 'model', name: 'Lagent', status: 'available' }, { id: 'claude-code', name: 'Claude Code', status: 'needs_setup' }]);
  assert.deepEqual(rows[0], { id: 'model', name: 'Lagent', score: 82, health: 'available' });
  assert.equal(rows[1].name, 'Claude Code');
});

test('改选原因固定五个标签', () => {
  assert.deepEqual(overrideReasons(), ['太慢', '工具不对', '权限不够', '质量不行', '就是想用这个']);
});
