import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  createCostGuard, costGuardEnabled, evaluateBudget, analyzeCacheBreakpoints, buildStablePrompt, routeStageModel,
  DEFAULT_COST_BUDGET, COST_GUARD_FLAG
} from './work/cost-guard.js';
import { registerCostRoutes } from './work/cost-routes.js';

function memoryStore() {
  const map = new Map();
  return {
    get: (kind, id) => map.get(`${kind}:${id}`) || null,
    put: (kind, record) => { map.set(`${kind}:${record.id}`, record); return record; },
    delete: (kind, id) => map.delete(`${kind}:${id}`),
    size: () => map.size
  };
}

test('成本闸门默认关闭：状态 enabled:false，检查与确认接口 403', async () => {
  assert.equal(costGuardEnabled({}), false);
  assert.equal(costGuardEnabled({ [COST_GUARD_FLAG]: '1' }), true);
  const cost = createCostGuard({ environment: {}, store: memoryStore(), usageRows: () => [] });
  assert.equal(cost.status().enabled, false);
  assert.equal(cost.status().flag, COST_GUARD_FLAG);
  assert.throws(() => cost.check({ ticketId: 't1' }), error => error.status === 403 && error.code === 'COST_GUARD_DISABLED');
  assert.throws(() => cost.confirm({ ticketId: 't1' }), error => error.status === 403);

  const app = express();
  app.use(express.json());
  registerCostRoutes(app, { cost });
  const layer = app.router.stack.find(item => item.route?.path === '/api/work/cost/check' && item.route.methods.post);
  const error = await new Promise(resolve => layer.route.stack[0].handle({ body: { ticketId: 't1' }, params: {}, query: {} }, {}, cause => resolve(cause)));
  assert.equal(error.status, 403);
  assert.equal(error.code, 'COST_GUARD_DISABLED');
});

test('默认预算宽松不阻断；任务/步骤超限暂停求确认，确认追加预算后放行', () => {
  const loose = evaluateBudget({ totalTokens: 120_000, durationMs: 60_000, calls: 3, costEstimate: 0.5 }, DEFAULT_COST_BUDGET);
  assert.equal(loose.status, 'ok');
  assert.equal(loose.allowed, true);
  assert.equal(loose.paused, false);

  const warn = evaluateBudget({ totalTokens: 1_700_000, durationMs: 1000, calls: 1, costEstimate: 0.1 }, DEFAULT_COST_BUDGET);
  assert.equal(warn.status, 'warning');
  assert.equal(warn.allowed, true);
  assert.ok(warn.warnings.length >= 1);

  const over = evaluateBudget({ totalTokens: 2_000_000, durationMs: 1000, calls: 1, costEstimate: 0.1 }, DEFAULT_COST_BUDGET);
  assert.equal(over.status, 'pause_required');
  assert.equal(over.paused, true);
  assert.equal(over.requiresConfirmation, true);
  assert.equal(over.allowed, false);
  assert.equal(over.reasons[0].dimension, 'maxTokens');

  const rows = [
    { ticketId: 't-cost', calls: 1, tokensIn: 900_000, tokensOut: 1_100_000, totalTokens: 2_000_000, durationMs: 50_000, costEstimate: 1.25 },
    { ticketId: 'other', calls: 1, tokensIn: 5_000_000, tokensOut: 1_000_000, totalTokens: 6_000_000, durationMs: 1000, costEstimate: 30 }
  ];
  const store = memoryStore();
  const cost = createCostGuard({ environment: { LAGENT_COST_GUARD: '1' }, store, usageRows: () => rows, now: () => Date.parse('2026-12-21T00:00:00Z') });
  const blocked = cost.check({ ticketId: 't-cost' });
  assert.equal(blocked.enabled, true);
  assert.equal(blocked.status, 'pause_required');
  assert.equal(blocked.ledger.source, 'work-usage');
  assert.equal(blocked.ledger.rows, 1);
  assert.equal(blocked.usage.costEstimateUsd, 1.25);
  assert.equal(blocked.pause.ticketId, 't-cost');

  // 步骤级检查显式传入当前步骤用量时，以传入值为准且任务暂停不串到步骤。
  const stepOk = cost.check({ ticketId: 't-cost', stepId: 's1', usage: { totalTokens: 10_000, costEstimate: 0.01, calls: 1, durationMs: 1000 } });
  assert.equal(stepOk.allowed, true);
  assert.equal(stepOk.confirmed, false);
  // 步骤显式传入更小预算也能单独触发。
  const stepTight = cost.check({ ticketId: 't-other', stepId: 's2', usage: { totalTokens: 500, costEstimate: 0.01, calls: 1, durationMs: 1000 }, budget: { maxTokens: 400 } });
  assert.equal(stepTight.paused, true);
  assert.equal(stepTight.reasons[0].dimension, 'maxTokens');

  const confirmed = cost.confirm({ ticketId: 't-cost', addTokens: 500_000, addCostUsd: 2, by: 'tester' });
  assert.equal(confirmed.status, 'ok');
  assert.equal(confirmed.confirmed, true);
  assert.equal(confirmed.budget.maxTokens, 2_500_000);
  const allowed = cost.check({ ticketId: 't-cost' });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.status, 'warning');
  assert.equal(allowed.confirmed, false);
  assert.equal(allowed.override.by, 'tester');
  assert.equal(allowed.override.by, 'tester');

  // 清理覆盖后再次暂停。
  cost.clear({ ticketId: 't-cost' });
  assert.equal(cost.check({ ticketId: 't-cost' }).paused, true);
  // 直接给步骤级预算覆盖。
  const stepOverride = cost.confirm({ ticketId: 't-other', stepId: 's2', budget: { maxTokens: 600 } });
  assert.equal(stepOverride.budget.maxTokens, 600);
  assert.equal(cost.check({ ticketId: 't-other', stepId: 's2', usage: { totalTokens: 500, calls: 1, durationMs: 1000 } }).allowed, true);
});

test('缓存断点浪费归因：命中率、断点原因与改进建议', () => {
  const rows = [
    { tokensIn: 1000, cacheRead: 0, cacheWrite: 1200, prefixChanged: false },
    { tokensIn: 4000, cacheRead: 500, cacheWrite: 0, prefixChanged: true, breakpointReason: '在系统提示里塞入时间戳', model: 'deepseek-v4' },
    { tokensIn: 3000, cacheRead: 3000, cacheWrite: 0 },
    { tokensIn: 2000, cacheRead: 0, cacheWrite: 0, cacheBreak: true }
  ];
  const result = analyzeCacheBreakpoints(rows, { breakpointCostUsd: 0.01 });
  assert.equal(result.calls, 4);
  assert.equal(result.tokensIn, 10_000);
  assert.ok(result.hitRate > 0 && result.hitRate < 1);
  assert.equal(result.wastedTokens, 7000);
  assert.equal(result.breakpoints.length, 3);
  assert.match(result.breakpoints[0].reason, /未命中缓存/);
  assert.match(result.breakpoints[1].reason, /时间戳/);
  assert.equal(result.breakpoints[1].model, 'deepseek-v4');
  assert.equal(result.wastedUsd, 0.03);
  assert.ok(result.suggestions.length >= 1);
  const clean = analyzeCacheBreakpoints([{ tokensIn: 100, cacheRead: 900, cacheWrite: 0 }]);
  assert.equal(clean.breakpoints.length, 0);
  assert.equal(clean.hitRate, 0.9);

  const cost = createCostGuard({ environment: { LAGENT_COST_GUARD: '1' }, store: memoryStore(), usageRows: () => [{ ticketId: 't', tokensIn: 100, prefixChanged: true }] });
  const viaTicket = cost.cacheAnalyze({ ticketId: 't' });
  assert.equal(viaTicket.enabled, true);
  assert.equal(viaTicket.breakpoints.length, 1);
});

test('稳定 prompt 前缀与工具裁剪：前缀不随目标变化，工具按相关性保留并稳定排序', () => {
  const tools = [
    { name: 'read_file', description: '读取文件内容' },
    { name: 'run_command', description: '运行命令', essential: true },
    { name: 'office_export', description: '导出表格与演示文稿' },
    { name: 'weather_lookup', description: '查询天气' }
  ];
  const first = buildStablePrompt({ system: '你是 Lagent。', goal: '把数据导出成 office 表格', tools });
  const second = buildStablePrompt({ system: '你是 Lagent。', goal: '排查登录失败', tools: tools.slice().reverse() });
  assert.equal(first.prefixHash.length, 64);
  assert.equal(first.tools.kept.includes('run_command'), true);
  assert.equal(first.tools.kept.includes('office_export'), true);
  assert.equal(first.tools.kept.indexOf('office_export') >= 0, true);
  assert.ok(first.prefix.includes('run_command'));
  assert.ok(first.suffix.includes('office 表格'));
  assert.equal(first.suffix.includes('可用工具'), false);
  // 目标/上下文变化不进入前缀。
  const third = buildStablePrompt({ system: '你是 Lagent。', goal: '另一件完全不同的事', tools });
  assert.equal(first.prefix, third.prefix);
  assert.notEqual(first.suffix, third.suffix);
  // 工具数量上限触发裁剪，essential 仍保留。
  const limited = buildStablePrompt({ system: 'S', goal: '导出 office', tools, maxTools: 2 });
  assert.equal(limited.tools.kept.length, 2);
  assert.equal(limited.tools.kept.includes('run_command'), true);
  assert.ok(limited.tools.dropped.length >= 2);

  const cost = createCostGuard({ environment: { LAGENT_COST_GUARD: '1' }, store: memoryStore() });
  assert.equal(cost.planPrompt({ system: 'S', goal: 'G', tools }).enabled, true);
});

test('阶段级模型路由与既有 Key 池 429 切换说明', () => {
  const models = { plan: 'claude-opus-5-5', execute: 'deepseek-v4', verify: 'gpt-5-codex', summarize: 'claude-haiku-5-5', title: 'claude-haiku-5-5' };
  assert.equal(routeStageModel('plan', { models }).model, 'claude-opus-5-5');
  assert.equal(routeStageModel('plan', { models }).tier, 'strong');
  assert.equal(routeStageModel('summarize', { models }).tier, 'cheap');
  assert.equal(routeStageModel('unknown', { models }).source, 'default');
  assert.deepEqual(routeStageModel('verify', { models, explicitModel: 'manual-model' }), { stage: 'verify', model: 'manual-model', tier: 'balanced', source: 'explicit', reason: '显式指定模型优先' });

  const cost = createCostGuard({ environment: { LAGENT_COST_GUARD: '1', LAGENT_STAGE_MODELS: JSON.stringify(models) }, store: memoryStore() });
  const routed = cost.stageRoute({ stage: 'plan' });
  assert.equal(routed.model, 'claude-opus-5-5');
  assert.equal(routed.source, 'stage');
  assert.equal(cost.stageRoute({ stage: 'summarize' }).model, 'claude-haiku-5-5');
  const policy = cost.status().keyPool;
  assert.equal(policy.retryOn429, true);
  assert.equal(policy.newDependency, false);
  assert.match(policy.reuse, /model-hub/);
  // 坏 JSON 不影响启动，回退默认模型。
  const fallback = createCostGuard({ environment: { LAGENT_COST_GUARD: '1', LAGENT_STAGE_MODELS: '{bad' }, store: memoryStore() });
  assert.equal(fallback.stageRoute({ stage: 'plan' }).model, '');
});
