import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createEvalBaselineService, compareBaselineRuns, evaluateReleaseGate, evalBaselineEnabled,
  EVAL_BASELINE_FLAG, EVAL_TASKS, BASELINE_CATEGORIES, CAPABILITY_INVARIANTS
} from './work/eval-baseline.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('公开评测基线默认关闭：状态 enabled:false，比对与发布门禁 403', () => {
  assert.equal(evalBaselineEnabled({}), false);
  assert.equal(evalBaselineEnabled({ [EVAL_BASELINE_FLAG]: '1' }), true);
  const service = createEvalBaselineService({ environment: {} });
  assert.equal(service.status().enabled, false);
  assert.equal(service.status().taskCount, 40);
  assert.equal(service.tasks().tasks.length, 40);
  assert.throws(() => service.compare({ runs: [] }), error => error.status === 403 && error.code === 'EVAL_BASELINE_DISABLED');
  assert.throws(() => service.releaseGate({ checks: {} }), error => error.status === 403);
});

test('公开基准包含 40 条编码/文档/表格/检索任务与可验证验收标准、预算', () => {
  assert.equal(EVAL_TASKS.length, 40);
  assert.deepEqual(BASELINE_CATEGORIES, ['code', 'docs', 'sheet', 'retrieval']);
  for (const category of BASELINE_CATEGORIES) {
    assert.equal(EVAL_TASKS.filter(item => item.category === category).length, 10);
  }
  const ids = new Set(EVAL_TASKS.map(item => item.id));
  assert.equal(ids.size, 40);
  for (const item of EVAL_TASKS) {
    assert.ok(item.title && item.prompt && item.prompt.length > 10);
    assert.ok(Array.isArray(item.acceptance) && item.acceptance.length >= 2);
    assert.ok(item.budget.maxTokens > 0 && item.budget.maxUsd > 0 && item.budget.maxCalls > 0);
  }
  const service = createEvalBaselineService({ environment: { [EVAL_BASELINE_FLAG]: '1' } });
  const tasks = service.tasks().tasks;
  tasks[0].acceptance.push('篡改克隆');
  assert.equal(EVAL_TASKS[0].acceptance.includes('篡改克隆'), false, '返回给客户端的任务定义必须是副本');
});

test('单 Agent / relay / 多 Agent 同预算对照计算成功率、一次通过率、token、人工介入与返工', () => {
  const baseBudget = { maxTokens: 60000, maxUsd: 0.6, maxCalls: 12 };
  const runs = [
    { mode: 'single', taskId: 'code-01', passed: true, firstPass: true, tokens: 1000, cost: 0.01, humanInterventions: 0, reworkRounds: 0, budget: baseBudget },
    { mode: 'single', taskId: 'docs-01', passed: false, firstPass: false, tokens: 3000, cost: 0.03, humanInterventions: 1, reworkRounds: 2 },
    { mode: 'relay', taskId: 'code-01', passed: true, firstPass: false, tokens: 2000, cost: 0.02, humanInterventions: 1, reworkRounds: 1 },
    { mode: 'multi', taskId: 'code-01', passed: true, firstPass: true, tokens: 1500, cost: 0.015, humanInterventions: 0, reworkRounds: 0 },
    { mode: 'multi', taskId: 'docs-01', passed: true, firstPass: true, tokens: 2500, cost: 0.025, humanInterventions: 0, reworkRounds: 0 }
  ];
  const result = compareBaselineRuns(runs);
  assert.equal(result.budgetsMatch, true);
  assert.equal(result.sameBudgetPerTask, true);
  assert.equal(result.taskCount, 2);
  const single = result.table.find(row => row.mode === 'single');
  assert.equal(single.tasks, 2);
  assert.equal(single.successRate, 0.5);
  assert.equal(single.firstPassRate, 0.5);
  assert.equal(single.avgTokensPerTask, 2000);
  assert.equal(single.avgCostPerTask, 0.02);
  assert.equal(single.avgHumanInterventions, 0.5);
  assert.equal(single.avgReworkRounds, 1);
  const multi = result.table.find(row => row.mode === 'multi');
  assert.equal(multi.successRate, 1);
  assert.equal(multi.firstPassRate, 1);
  const relay = result.table.find(row => row.mode === 'relay');
  assert.equal(relay.tasks, 1);
  assert.equal(relay.firstPassRate, 0);

  assert.throws(() => compareBaselineRuns([{ mode: 'relay', taskId: 'code-01', budget: { maxTokens: 1000, maxUsd: 0.6, maxCalls: 12 } }, { mode: 'single', taskId: 'code-01' }]),
    error => error.status === 400 && error.code === 'EVAL_BASELINE_BUDGET_MISMATCH');
  assert.throws(() => compareBaselineRuns([{ mode: 'auto', taskId: 'code-01' }]), error => error.code === 'EVAL_BASELINE_MODE_INVALID');
  assert.throws(() => compareBaselineRuns([{ mode: 'single', taskId: 'missing-task' }]), error => error.code === 'EVAL_BASELINE_TASK_UNKNOWN');
  assert.throws(() => compareBaselineRuns([{ mode: 'single', taskId: 'code-01' }, { mode: 'single', taskId: 'code-01' }]), error => error.code === 'EVAL_BASELINE_DUPLICATE_RUN');
  assert.throws(() => compareBaselineRuns([{ mode: 'single', taskId: 'code-01', tokens: 999999 }]), error => error.code === 'EVAL_BASELINE_OVER_BUDGET');
});

test('每条新能力配专项测试与评测用例，发布门禁可被阻塞也可在全部通过时放行', () => {
  assert.ok(CAPABILITY_INVARIANTS.length >= 7);
  for (const item of CAPABILITY_INVARIANTS) {
    assert.ok(item.flag.startsWith('LAGENT_'));
    assert.ok(item.testFile && item.evalCase && item.invariant);
    assert.equal(existsSync(path.join(ROOT, item.testFile)), true, `${item.testFile} 应存在`);
  }
  const incomplete = evaluateReleaseGate({ checks: {} });
  assert.equal(incomplete.passed, false);
  assert.ok(incomplete.blockers.includes('typecheck'));
  assert.ok(incomplete.blockers.includes('codeSigning'));
  const staticChecks = incomplete.checks.filter(item => !item.claim);
  assert.equal(staticChecks.every(item => item.ok), true, `静态信任项应全部就绪：${JSON.stringify(staticChecks.filter(item => !item.ok))}`);

  const all = {
    typecheck: true, architecture: true, tests: true, evalCriteria: true, evalGolden: true, baseline: true, codeSigning: true
  };
  const passed = evaluateReleaseGate({ checks: all });
  assert.equal(passed.passed, true);
  assert.deepEqual(passed.blockers, []);
  const unsigned = evaluateReleaseGate({ checks: { ...all, unsignedArtifacts: ['Lagent-Setup-x64.exe'] } });
  assert.equal(unsigned.passed, false);
  assert.ok(unsigned.blockers.includes('codeSigning'));

  const service = createEvalBaselineService({ environment: { [EVAL_BASELINE_FLAG]: '1' } });
  const viaService = service.releaseGate({ checks: all });
  assert.equal(viaService.enabled, true);
  assert.equal(viaService.passed, true);
  const compared = service.compare({ runs: [{ mode: 'single', taskId: 'code-01', passed: true, firstPass: true, tokens: 1000, cost: 0.01 }] });
  assert.equal(compared.enabled, true);
  assert.equal(compared.table.find(row => row.mode === 'multi').tasks, 0);
});
