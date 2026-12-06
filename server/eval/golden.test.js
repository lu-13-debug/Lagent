import test from 'node:test';
import assert from 'node:assert/strict';
import { runEval } from './runner.js';
import { GOLDEN_TASKS, goldenSummary } from './golden.js';

test('黄金集 30 条：文档/表格/演示/代码/审批各 6 条', () => {
  const summary = goldenSummary();
  assert.equal(summary.total, 30);
  assert.deepEqual(summary.byCategory, { docs: 6, tables: 6, slides: 6, code: 6, approval: 6 });
  assert.equal(new Set(GOLDEN_TASKS.map(task => task.id)).size, 30);
  assert.ok(GOLDEN_TASKS.every(task => task.criteria.length >= 2));
});

test('黄金集全部通过，并输出统一 EvalRecord', async () => {
  const { results, records, summary, report } = await runEval({ tasks: GOLDEN_TASKS, mode: 'golden' });
  assert.equal(summary.total, 30);
  assert.equal(summary.failed, 0, JSON.stringify(results.filter(row => !row.passed), null, 2));
  assert.equal(summary.passRate, 1);
  assert.equal(records.length, 30);
  assert.equal(report.schema, 'lagent.eval/v1');
  assert.equal(report.records.length, 30);
  for (const record of records) {
    assert.equal(record.schema, 'lagent.eval/v1');
    assert.ok(record.taskId);
    assert.ok(['docs', 'tables', 'slides', 'code', 'approval'].includes(record.category));
    assert.equal(record.passed, true);
    assert.equal(record.outcome, 'passed');
    assert.ok(Array.isArray(record.trajectory) && record.trajectory.length >= 1);
    assert.ok(Array.isArray(record.criteria) && record.criteria.length >= 2);
    assert.ok(record.durationMs >= 0);
  }
  assert.deepEqual(Object.keys(summary.byCategory).sort(), ['approval', 'code', 'docs', 'slides', 'tables']);
  assert.ok(Object.values(summary.byCategory).every(row => row.passed === 6 && row.failed === 0));
});

test('黄金集分类过滤后仍可单独运行', async () => {
  const docs = GOLDEN_TASKS.filter(task => task.category === 'docs');
  const { summary } = await runEval({ tasks: docs, mode: 'golden' });
  assert.equal(summary.total, 6);
  assert.equal(summary.failed, 0);
  assert.equal(summary.byCategory.docs.passed, 6);
  assert.equal(summary.byCategory.code.total, 0);
});
