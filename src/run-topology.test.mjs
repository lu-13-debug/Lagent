import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRunTopology } from './run-topology.ts';

const task = (id, title, status, dependsOn = [], gateId) => ({
  id, runId: 'run-1', title, status, dependsOn,
  ...(gateId ? { gateId } : {}),
  attempts: [], createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z'
});

test('编排任务按依赖分层，并标出闸门归属', () => {
  const topology = buildRunTopology({
    tasks: [
      task('a', '读取代码', 'completed'),
      task('b', '写实现', 'dispatched', ['a']),
      task('c', '补测试', 'ready', ['a']),
      task('d', '合并', 'blocked', ['b', 'c'], 'gate-1')
    ],
    gates: [{ id: 'gate-1', taskId: 'd', runId: 'run-1', title: '合并前确认', status: 'open', createdAt: '2026-12-02T00:00:00.000Z' }]
  });
  assert.equal(topology.mode, 'tasks');
  assert.deepEqual(topology.layers.map(layer => layer.map(node => node.id)), [['a'], ['b', 'c'], ['d']]);
  assert.equal(topology.edges.length, 4);
  assert.equal(topology.openGates, 1);
  const merge = topology.nodes.find(node => node.id === 'd');
  assert.equal(merge.gateTitle, '合并前确认');
  assert.equal(merge.gateStatus, 'open');
});

test('依赖成环时仍返回有限层级，不会递归卡死', () => {
  const topology = buildRunTopology({
    tasks: [task('a', 'A', 'ready', ['b']), task('b', 'B', 'ready', ['a'])]
  });
  assert.equal(topology.nodes.length, 2);
  assert.ok(topology.layers.length >= 1 && topology.layers.length <= 3);
  assert.ok(topology.nodes.every(node => Number.isFinite(node.depth)));
});

test('没有编排任务时退回计划步骤的线性链', () => {
  const topology = buildRunTopology({
    tasks: [],
    steps: [
      { index: 0, role: '分析', executorId: null, ticketId: 't1', status: 'done' },
      { index: 1, role: '实现', executorId: 'codex', ticketId: 't2', status: 'running' }
    ]
  });
  assert.equal(topology.mode, 'steps');
  assert.deepEqual(topology.layers.map(layer => layer.length), [1, 1]);
  assert.deepEqual(topology.edges, [{ from: 'step-0', to: 'step-1' }]);
  assert.equal(topology.nodes[1].dependsOn[0], 'step-0');
});

test('同名子任务会被标出来，避免重复派发', () => {
  const topology = buildRunTopology({
    tasks: [task('a', '检查 代码', 'ready'), task('b', '检查  代码', 'dispatched'), task('c', '写实现', 'ready')]
  });
  assert.deepEqual(topology.duplicates, [{ title: '检查 代码', ids: ['a', 'b'] }]);
});

test('没有任何任务或步骤时返回空拓扑', () => {
  const topology = buildRunTopology({});
  assert.equal(topology.mode, 'empty');
  assert.equal(topology.nodes.length, 0);
  assert.equal(topology.openGates, 0);
  assert.deepEqual(topology.duplicates, []);
});
