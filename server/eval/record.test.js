import test from 'node:test';
import assert from 'node:assert/strict';
import { collectEvalEnvironment, createEvalRecord, summarizeRecords } from './record.js';

const task = { id: 't1', name: '示例', category: 'code', criteria: ['能跑'] };

test('EvalRecord 带环境快照与轨迹统计', () => {
  const record = createEvalRecord({
    task,
    passed: true,
    durationMs: 120,
    environment: { platform: 'test-os', node: 'v0', commit: 'abc123' },
    trajectory: [
      { step: 0, executor: 'model', status: 'completed' },
      { step: 1, executor: 'model', status: 'failed' },
      { step: 2, executor: 'model', status: 'blocked' },
      { step: 3, executor: 'model', status: 'weird' }
    ]
  });
  assert.deepEqual(record.environment, { platform: 'test-os', node: 'v0', commit: 'abc123' });
  assert.deepEqual(record.trajectoryStats, {
    steps: 4, completed: 1, failed: 1, blocked: 1, cancelled: 0, missing: 0, other: 1
  });
});

test('默认环境快照只包含复现所需的机器与构建字段', () => {
  const env = collectEvalEnvironment({ env: { LAGENT_GIT_COMMIT: 'deadbeef', LAGENT_BUILD_ID: 'build-1', LAGENT_EVAL_PERMISSION: 'workspace', LAGENT_EVAL_MCP_SERVERS: 'calc,search' } });
  assert.equal(env.commit, 'deadbeef');
  assert.equal(env.build, 'build-1');
  assert.equal(env.permission, 'workspace');
  assert.equal(env.mcpServers, 'calc,search');
  assert.equal(typeof env.platform, 'string');
  assert.equal(typeof env.node, 'string');
  assert.equal('cwd' in env, false);
  assert.equal('token' in env, false);
});

test('汇总把各任务的轨迹统计相加，不改变通过率', () => {
  const one = createEvalRecord({ task, passed: true, trajectory: [{ status: 'completed' }, { status: 'completed' }] });
  const two = createEvalRecord({ task: { ...task, id: 't2' }, passed: false, trajectory: [{ status: 'failed' }] });
  const summary = summarizeRecords([one, two]);
  assert.equal(summary.total, 2);
  assert.equal(summary.passed, 1);
  assert.equal(summary.passRate, 0.5);
  assert.deepEqual(summary.trajectory, { steps: 3, completed: 2, failed: 1, blocked: 0, missing: 0 });
});
