import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateOffice, evaluateRouting, evaluateSchedules, runWorkflowEval, OFFICE_TASKS, ROUTING_GOLDEN } from './workflow.js';

test('路由黄金集 30–50 条，固定花名册下全部命中期望域与交付物', () => {
  assert.ok(ROUTING_GOLDEN.length >= 30 && ROUTING_GOLDEN.length <= 50);
  const { results, summary } = evaluateRouting();
  assert.equal(summary.total, ROUTING_GOLDEN.length);
  assert.equal(summary.passed, ROUTING_GOLDEN.length, JSON.stringify(results.filter(row => !row.passed)));
  assert.equal(summary.noOverrideRate, 1);
  assert.equal(summary.overrideRate, 0);
  assert.ok(results.every(row => row.actual.chosenExecutor));
});

test('办公评测至少 10 条，生成后重新打开全部 ready', async () => {
  assert.ok(OFFICE_TASKS.length >= 10);
  const { results, summary } = await evaluateOffice();
  assert.equal(summary.total, OFFICE_TASKS.length);
  assert.equal(summary.passed, OFFICE_TASKS.length, JSON.stringify(results.filter(row => !row.passed)));
  assert.equal(summary.firstPassRate, 1);
  assert.ok(results.some(row => row.id === 'office-cross-app'));
});

test('定时评测覆盖时区、DST 与重复触发，按时率/错过率可量化', () => {
  const { results, summary } = evaluateSchedules();
  assert.equal(summary.passed, results.length);
  assert.equal(summary.onTimeRate, 1);
  assert.equal(summary.missedRate, 0);
  const dst = results.find(row => row.id === 'daily-new-york-dst');
  assert.equal(dst.onTime, dst.slots);
});

test('统一报告包含六项指标且不落绝对路径', async () => {
  const { results, summary, report } = await runWorkflowEval();
  assert.equal(summary.total, results.length);
  for (const key of ['noOverrideRate', 'overrideRate', 'firstPassAcceptanceRate', 'costPerSuccessUsd', 'onTimeRate', 'missedRate']) {
    assert.equal(typeof summary.metrics[key], 'number', key);
  }
  const text = JSON.stringify(report);
  assert.doesNotMatch(text, /[A-Za-z]:\\\\|[A-Za-z]:\//, '报告片段不出现 Windows 绝对路径');
  assert.doesNotMatch(text, /\/(?:tmp|var\/folders)\//, '报告片段不出现 Unix 临时目录');
});
