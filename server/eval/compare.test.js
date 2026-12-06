import test from 'node:test';
import assert from 'node:assert/strict';
import { compareReports, renderComparison } from './compare.js';
import { createEvalRecord } from './record.js';

const record = (id, category, passed) => createEvalRecord({
  task: { id, name: id, category, criteria: ['a', 'b'] },
  passed,
  status: passed ? 'completed' : 'failed',
  durationMs: passed ? 10 : 20
});

test('A/B 对比：识别改进、回归与缺失任务', () => {
  const left = [record('docs-readme', 'docs', false), record('code-test', 'code', true), record('only-a', 'slides', true)];
  const right = [record('docs-readme', 'docs', true), record('code-test', 'code', false), record('only-b', 'tables', true)];
  const comparison = compareReports(left, right);
  assert.equal(comparison.schema, 'lagent.eval.compare/v1');
  assert.equal(comparison.summary.improved, 1);
  assert.equal(comparison.summary.regressed, 1);
  assert.equal(comparison.summary.onlyA, 1);
  assert.equal(comparison.summary.onlyB, 1);
  assert.equal(comparison.summary.a.total, 3);
  assert.equal(comparison.summary.b.total, 3);
  const readme = comparison.tasks.find(item => item.taskId === 'docs-readme');
  assert.equal(readme.changed, 'improved');
  const code = comparison.tasks.find(item => item.taskId === 'code-test');
  assert.equal(code.changed, 'regressed');
  assert.equal(comparison.tasks.find(item => item.taskId === 'only-a').a.passed, true);
  assert.equal(comparison.tasks.find(item => item.taskId === 'only-a').b, null);
});

test('A/B 对比：分类通过率与文本渲染', () => {
  const left = [record('docs-readme', 'docs', false), record('docs-spec', 'docs', true)];
  const right = [record('docs-readme', 'docs', true), record('docs-spec', 'docs', true)];
  const comparison = compareReports(left, right);
  assert.equal(comparison.categories.docs.a.passRate, 0.5);
  assert.equal(comparison.categories.docs.b.passRate, 1);
  assert.equal(comparison.categories.docs.passRateDelta, 0.5);
  const text = renderComparison(comparison);
  assert.match(text, /A: 1\/2/);
  assert.match(text, /B: 2\/2/);
  assert.match(text, /IMPROVED\s+docs\s+docs-readme/);
});

test('A/B 对比：成本与耗时差异', () => {
  const row = (id, passed, durationMs, tokens) => createEvalRecord({
    task: { id, name: id, category: 'code', criteria: ['a'] },
    passed, durationMs,
    cost: { tokens, usd: 0 }
  });
  const comparison = compareReports(
    [row('one', true, 100, 1000), row('two', false, 300, 2000)],
    [row('one', true, 250, 2500), row('two', true, 500, 3500)]
  );
  assert.equal(comparison.summary.cost.tokens.a, 3000);
  assert.equal(comparison.summary.cost.tokens.b, 6000);
  assert.equal(comparison.summary.cost.tokens.ratio, 2);
  assert.equal(comparison.summary.cost.durationMs.a, 400);
  assert.equal(comparison.summary.cost.durationMs.b, 750);
  assert.match(renderComparison(comparison), /B\/A：tokens 2×/);
});

test('A/B 对比：空报告不崩', () => {
  const comparison = compareReports([], []);
  assert.equal(comparison.tasks.length, 0);
  assert.equal(comparison.summary.passRateDelta, 0);
  assert.equal(comparison.summary.improved, 0);
});
