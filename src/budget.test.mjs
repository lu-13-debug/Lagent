import test from 'node:test';
import assert from 'node:assert/strict';
import { teamBudget } from './budget.ts';

test('团队预算按调用与 Token 分别计算进度', () => {
  const budget = teamBudget({ calls: 10, totalTokens: 2000 }, { maxCalls: 48, maxTokens: 65536 });
  assert.equal(budget.calls.level, 'ok');
  assert.equal(budget.tokens.level, 'ok');
  assert.equal(budget.warning, false);
  assert.equal(budget.calls.ratio, 10 / 48);
  assert.equal(budget.tokens.ratio, 2000 / 65536);
});

test('接近上限时预警，在途预留计入 Token 占用', () => {
  const budget = teamBudget({ calls: 40, totalTokens: 59000, reservedTokens: 1000 }, { maxCalls: 48, maxTokens: 65536 });
  assert.equal(budget.calls.level, 'warn');
  assert.equal(budget.tokens.level, 'critical');
  assert.equal(budget.warning, true);
  assert.equal(budget.tokens.used, 60000);
});

test('超过上限时进度截断为 100%，但仍标记 critical', () => {
  const budget = teamBudget({ calls: 99, totalTokens: 999999 }, { maxCalls: 48, maxTokens: 65536 });
  assert.equal(budget.calls.ratio, 1);
  assert.equal(budget.tokens.ratio, 1);
  assert.equal(budget.calls.level, 'critical');
  assert.equal(budget.tokens.level, 'critical');
});

test('没有配置上限时不误报', () => {
  const budget = teamBudget({ calls: 3, totalTokens: 100 }, {});
  assert.equal(budget.warning, false);
  assert.equal(budget.calls.level, 'ok');
  assert.equal(budget.tokens.ratio, 0);
});
