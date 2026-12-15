#!/usr/bin/env node
// 决策记忆评估：只读回放 decision_events，不调用外部网络，不修改任何数据。
// 影子模式：隐藏 final 用规则预测；guardrail 模式：统计误自动率与任务成功率，按阈值 gate。
// 用法：node scripts/eval-decision.mjs [--guardrail] [--fixture] [--data-dir <dir>] [--events <json>] [--rules <json>] [--max-misauto <0-1>] [--min-success <0-1>] [--min-samples <n>] [--min-auto-samples <n>] [--min-settled <n>] [--json] [--out <file>]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const flag = name => argv.includes(name);
const option = (name, fallback = '') => {
  const index = argv.indexOf(name);
  return index >= 0 && typeof argv[index + 1] === 'string' && !argv[index + 1].startsWith('--') ? argv[index + 1] : fallback;
};

export const FIXTURE = {
  events: [
    {
      id: 'fixture-1', kind: 'plan', projectId: 'p1', taskLabel: '修复登录接口并补测试', source: 'suggestion',
      candidates: ['claude-code', 'model'], suggested: [{ executorId: 'claude-code' }], final: [{ executorId: 'model' }],
      signature: { category: 'bugfix', verbs: ['fix'], scopes: ['src/**'], needs: ['reads', 'writes'], projectId: 'p1', risk: 'write-local', size: 'small' }
    },
    {
      id: 'fixture-2', kind: 'plan', projectId: 'p1', taskLabel: '修复支付回调异常', source: 'suggestion',
      candidates: ['claude-code', 'model'], suggested: [{ executorId: 'claude-code' }], final: [{ executorId: 'model' }],
      signature: { category: 'bugfix', verbs: ['fix'], scopes: ['src/**'], needs: ['reads', 'writes'], projectId: 'p1', risk: 'write-local', size: 'small' }
    },
    {
      id: 'fixture-3', kind: 'plan', projectId: 'p1', taskLabel: '修复列表筛选报错', source: 'suggestion',
      candidates: ['claude-code', 'model'], suggested: [{ executorId: 'claude-code' }], final: [{ executorId: 'model' }],
      signature: { category: 'bugfix', verbs: ['fix'], scopes: ['src/**'], needs: ['reads', 'writes'], projectId: 'p1', risk: 'write-local', size: 'small' }
    },
    {
      id: 'fixture-4', kind: 'plan', projectId: 'p1', taskLabel: '撰写发布说明文档', source: 'suggestion',
      candidates: ['claude-code', 'model'], suggested: [{ executorId: 'model' }], final: [{ executorId: 'model' }],
      signature: { category: 'docs', verbs: ['write'], scopes: ['docs/**'], needs: ['reads'], projectId: 'p1', risk: 'write-local', size: 'medium' }
    }
  ],
  rules: [
    {
      id: 'fixture-rule-1', ownerId: 'local', projectId: 'p1', type: 'executor', action: 'model', status: 'confirmed', confidence: 0.9, support: 3,
      provenance: ['fixture-1', 'fixture-2', 'fixture-3'],
      match: { category: 'bugfix', verbs: ['fix'], scopes: ['src/**'], needs: ['reads', 'writes'], projectId: 'p1', risk: 'write-local', size: 'small' }
    }
  ]
};

export const GUARDRAIL_DEFAULTS = Object.freeze({
  minSamples: 10,
  minAutoSamples: 3,
  minSettledSamples: 5,
  maxMisAutoRate: 0.2,
  minTaskSuccessRate: 0.8
});

// 固定护栏样本：5 次自动（4 完成 + 1 撤销），5 次非自动（4 完成 + 1 失败）。
// 期望指标：误自动率 1/5 = 0.2，任务成功率 8/10 = 0.8，稳定可复现。
export const GUARDRAIL_FIXTURE = {
  events: [
    { id: 'g-auto-1', kind: 'plan', projectId: 'p1', source: 'auto', autoApplied: true, applied: true, outcome: 'completed' },
    { id: 'g-auto-2', kind: 'plan', projectId: 'p1', source: 'auto', autoApplied: true, applied: true, outcome: 'completed' },
    { id: 'g-auto-3', kind: 'plan', projectId: 'p1', source: 'auto', autoApplied: true, applied: true, outcome: 'completed' },
    { id: 'g-auto-4', kind: 'plan', projectId: 'p1', source: 'auto', autoApplied: true, applied: true, outcome: 'completed' },
    { id: 'g-auto-5', kind: 'plan', projectId: 'p1', source: 'auto', autoApplied: true, applied: true, cancelled: true, outcome: 'cancelled' },
    { id: 'g-manual-1', kind: 'plan', projectId: 'p1', source: 'suggestion', outcome: 'completed' },
    { id: 'g-manual-2', kind: 'plan', projectId: 'p1', source: 'suggestion', outcome: 'completed' },
    { id: 'g-manual-3', kind: 'plan', projectId: 'p1', source: 'suggestion', outcome: 'completed' },
    { id: 'g-manual-4', kind: 'plan', projectId: 'p1', source: 'suggestion', outcome: 'completed' },
    { id: 'g-manual-5', kind: 'plan', projectId: 'p1', source: 'suggestion', outcome: 'failed' }
  ]
};

const SETTLED_OUTCOMES = new Set(['completed', 'success', 'failed', 'partial', 'cancelled']);
const SUCCESS_OUTCOMES = new Set(['completed', 'success']);
const MIS_AUTO_OUTCOMES = new Set(['failed', 'partial', 'cancelled']);

function ratio(numerator, denominator) {
  return denominator > 0 ? Math.round((numerator / denominator) * 1000) / 1000 : null;
}

function numberInRange(raw, fallback, { min = 0, max = 1 } = {}) {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) return fallback;
  return parsed;
}

function integerAtLeast(raw, fallback, min = 0) {
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min) return fallback;
  return parsed;
}

export function evaluateGuardrail(events = [], options = {}) {
  const list = Array.isArray(events) ? events : [];
  const thresholds = {
    minSamples: integerAtLeast(options.minSamples, GUARDRAIL_DEFAULTS.minSamples, 0),
    minAutoSamples: integerAtLeast(options.minAutoSamples, GUARDRAIL_DEFAULTS.minAutoSamples, 0),
    minSettledSamples: integerAtLeast(options.minSettledSamples, GUARDRAIL_DEFAULTS.minSettledSamples, 0),
    maxMisAutoRate: numberInRange(options.maxMisAutoRate, GUARDRAIL_DEFAULTS.maxMisAutoRate),
    minTaskSuccessRate: numberInRange(options.minTaskSuccessRate, GUARDRAIL_DEFAULTS.minTaskSuccessRate)
  };
  let samples = 0;
  let autoSamples = 0;
  let misAuto = 0;
  let settled = 0;
  let completed = 0;
  for (const event of list) {
    if (!event || typeof event !== 'object') continue;
    samples += 1;
    const outcome = typeof event.outcome === 'string' ? event.outcome : '';
    const isSettled = SETTLED_OUTCOMES.has(outcome);
    if (isSettled) {
      settled += 1;
      if (SUCCESS_OUTCOMES.has(outcome)) completed += 1;
    }
    const isAuto = event.autoApplied === true || event.applied === true;
    if (isAuto) {
      autoSamples += 1;
      if (event.cancelled === true || MIS_AUTO_OUTCOMES.has(outcome)) misAuto += 1;
    }
  }
  const misAutoRate = ratio(misAuto, autoSamples);
  const taskSuccessRate = ratio(completed, settled);
  const insufficient = [];
  if (samples < thresholds.minSamples) insufficient.push(`样本 ${samples} < ${thresholds.minSamples}`);
  if (autoSamples < thresholds.minAutoSamples) insufficient.push(`自动样本 ${autoSamples} < ${thresholds.minAutoSamples}`);
  if (settled < thresholds.minSettledSamples) insufficient.push(`已结算样本 ${settled} < ${thresholds.minSettledSamples}`);
  const gated = insufficient.length === 0;
  const reasons = [];
  if (gated) {
    if (misAutoRate === null || misAutoRate > thresholds.maxMisAutoRate) reasons.push(`误自动率 ${misAutoRate ?? '—'} 超过上限 ${thresholds.maxMisAutoRate}`);
    if (taskSuccessRate === null || taskSuccessRate < thresholds.minTaskSuccessRate) reasons.push(`任务成功率 ${taskSuccessRate ?? '—'} 低于下限 ${thresholds.minTaskSuccessRate}`);
  }
  return {
    mode: 'guardrail',
    samples,
    autoSamples,
    misAuto,
    misAutoRate,
    settled,
    completed,
    taskSuccessRate,
    ...thresholds,
    gated,
    insufficient,
    passed: gated ? reasons.length === 0 : null,
    reasons
  };
}

export function renderGuardrail(result, source) {
  const rate = value => value === null ? '—' : `${Math.round(value * 1000) / 10}%`;
  const verdict = !result.gated
    ? `样本不足，仅报告不 gate（${result.insufficient.join('；')}）`
    : result.passed ? '通过' : `未通过（${result.reasons.join('；')}）`;
  return [
    `决策护栏评估（${source}）`,
    `样本：${result.samples} · 自动 ${result.autoSamples} · 已结算 ${result.settled}`,
    `误自动：${result.misAuto}/${result.autoSamples}（${rate(result.misAutoRate)} · 上限 ${rate(result.maxMisAutoRate)}）`,
    `任务成功率：${result.completed}/${result.settled}（${rate(result.taskSuccessRate)} · 下限 ${rate(result.minTaskSuccessRate)}）`,
    `结果：${verdict}`
  ].join('\n');
}

async function loadFromStore(dir) {
  const { Store } = await import('../server/store.js');
  const store = new Store(dir);
  try {
    return { events: store.list('decision-event'), rules: store.list('decision-rule') };
  } finally {
    store.close();
  }
}

function emptyResult() {
  return { samples: 0, top1: 0, top1Rate: null, ask: 0, askRate: null, byType: {} };
}

function render(result, source) {
  const rate = value => value === null ? '—' : `${Math.round(value * 1000) / 10}%`;
  if (!result.samples) return `决策影子评估（${source}）\n样本：0（无决策事件）`;
  const lines = [
    `决策影子评估（${source}）`,
    `样本：${result.samples} · top-1 一致 ${result.top1}（${rate(result.top1Rate)}） · ask ${result.ask}（${rate(result.askRate)}）`
  ];
  for (const [type, row] of Object.entries(result.byType)) {
    lines.push(`  ${type}: ${row.samples} 样本 · top-1 ${row.top1}（${rate(row.top1Rate)}） · ask ${row.ask}（${rate(row.askRate)}）`);
  }
  return lines.join('\n');
}

async function main() {
  if (flag('--help') || flag('-h')) {
    console.log('用法：node scripts/eval-decision.mjs [--guardrail] [--fixture] [--data-dir <dir>] [--events <json>] [--rules <json>] [--max-misauto <0-1>] [--min-success <0-1>] [--json] [--out <file>]');
    return;
  }
  const guardrail = flag('--guardrail');
  const { evaluateShadow } = await import('../server/work/decision-rules.js');
  let events = [];
  let rules = [];
  let source = '无数据';
  if (flag('--fixture')) {
    events = guardrail ? GUARDRAIL_FIXTURE.events : FIXTURE.events;
    rules = guardrail ? [] : FIXTURE.rules;
    source = 'fixture';
  } else if (option('--events')) {
    events = JSON.parse(fs.readFileSync(option('--events'), 'utf8'));
    rules = option('--rules') ? JSON.parse(fs.readFileSync(option('--rules'), 'utf8')) : [];
    source = path.basename(option('--events'));
  } else if (option('--data-dir')) {
    const loaded = await loadFromStore(option('--data-dir'));
    events = loaded.events;
    rules = loaded.rules;
    source = option('--data-dir');
  }
  let payload;
  let text;
  if (guardrail) {
    const result = evaluateGuardrail(events, {
      minSamples: Number(option('--min-samples', NaN)),
      minAutoSamples: Number(option('--min-auto-samples', NaN)),
      minSettledSamples: Number(option('--min-settled', NaN)),
      maxMisAutoRate: Number(option('--max-misauto', option('--max-misauto-rate', NaN))),
      minTaskSuccessRate: Number(option('--min-success', option('--min-task-success', NaN)))
    });
    payload = { ...result, source };
    text = renderGuardrail(result, source);
    if (result.gated && !result.passed) process.exitCode = 1;
  } else {
    const result = Array.isArray(events) && events.length ? evaluateShadow(events, { rules: Array.isArray(rules) ? rules : [] }) : emptyResult();
    payload = { ...result, source, rules: Array.isArray(rules) ? rules.length : 0 };
    text = render(result, source);
  }
  if (flag('--json')) console.log(JSON.stringify(payload, null, 2));
  else console.log(text);
  const out = option('--out');
  if (out) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    if (!flag('--json')) console.log(`report: ${out}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
