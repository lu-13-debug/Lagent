import test from 'node:test';
import assert from 'node:assert/strict';
import { runMultiAgentEval } from './eval/multi-agent.js';

test('四档多 Agent 对照可重复，指标稳定', () => {
  const first = runMultiAgentEval();
  const second = runMultiAgentEval();
  assert.deepEqual(first.summary, second.summary);
  assert.deepEqual(first.results.map(row => row.metrics), second.results.map(row => row.metrics));
  assert.equal(first.results.length, 4);
});

test('task-hard 至少两个不同执行器，实现与验收不同人，并有 npm test 回执', () => {
  const { results } = runMultiAgentEval();
  const hard = results.find(row => row.taskId === 'task-hard');
  assert.ok(hard.metrics.distinctExecutors >= 2);
  assert.equal(hard.metrics.selfVerifyRate, 0);
  assert.equal(hard.metrics.acceptancePassRate, 1);
  assert.equal(hard.acceptance.command, 'npm test');
  assert.equal(hard.receipt.exitCode, 0);
  assert.ok(hard.receipt.outputDigest);
  assert.ok(hard.receipt.at);
  assert.ok(!JSON.stringify(hard).includes('D:\\'), '报告不能写绝对路径');
  assert.ok(!JSON.stringify(hard).includes('做一个短链接库'), '报告不能写提示词全文');
});

test('报告汇总给出回退率与自验率', () => {
  const { summary } = runMultiAgentEval();
  assert.equal(typeof summary.metrics.averageDistinctExecutors, 'number');
  assert.equal(typeof summary.metrics.selfVerifyRate, 'number');
  assert.equal(typeof summary.metrics.fallbackRate, 'number');
});
