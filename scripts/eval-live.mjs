#!/usr/bin/env node
// 真实模型评测：node scripts/eval-live.mjs [--executor claude-code] [--task live-docs-readme]
// [--category docs] [--model <id>] [--max-turns 12] [--relay [--relay-executor claude-code]]
// [--team [--teammate opencode]] [--out report.json] [--dry-run]
// 会真实调用本机 Agent CLI，产生模型费用；先用 --dry-run 或单条任务验证链路。
import fs from 'node:fs';
import path from 'node:path';
import { runLiveEval, liveExecutorIds, defaultTeammate } from '../server/eval/live-runner.js';
import { LIVE_TASKS, liveSummary } from '../server/eval/live.js';
import { saveEvalReport } from '../server/eval/report-file.js';

const argv = process.argv.slice(2);
const option = (name, fallback = '') => {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  return value && !value.startsWith('--') ? value : fallback;
};
const flag = name => argv.includes(name);

if (flag('--help') || flag('-h')) {
  console.log('用法：node scripts/eval-live.mjs [--executor claude-code|opencode|...|scripted] [--task <id>] [--category docs|tables|slides|code|approval] [--model <id>] [--max-turns 12] [--timeout-ms 240000] [--relay [--relay-executor <id>]] [--team [--teammate <id>]] [--dry-run] [--out <file>] [--no-save] [--json]');
  console.log(`可用执行器：${liveExecutorIds().join('、')}`);
  process.exit(0);
}
if (flag('--list')) {
  const summary = liveSummary();
  console.log(`真实模型冒烟集：${summary.total} 条`);
  for (const task of LIVE_TASKS) console.log(`${task.id.padEnd(24)} [${task.category}]  ${task.name}`);
  process.exit(0);
}

const executorId = option('--executor', flag('--dry-run') ? 'scripted' : 'claude-code');
if (!liveExecutorIds().includes(executorId)) {
  console.error(`未知执行器：${executorId}（可用：${liveExecutorIds().join('、')}）`);
  process.exit(2);
}
const taskId = option('--task', '');
const category = option('--category', '');
const maxTurns = Number(option('--max-turns', '12'));
const timeoutMs = Number(option('--timeout-ms', '240000'));
if (!Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 120) {
  console.error('--max-turns 必须是 1-120 的整数');
  process.exit(2);
}
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 60000 || timeoutMs > 7200000) {
  console.error('--timeout-ms 必须是 60000-7200000 的整数');
  process.exit(2);
}

const relay = flag('--relay');
const team = flag('--team');
const relayExecutorId = option('--relay-executor', executorId);
const teammateId = flag('--team') ? option('--teammate', defaultTeammate(executorId)) : '';
if (relay && team) {
  console.error('--relay 与 --team 只能选一种');
  process.exit(2);
}
if (relay && !liveExecutorIds().includes(relayExecutorId)) {
  console.error(`未知 relay 执行器：${relayExecutorId}`);
  process.exit(2);
}
if (team && !liveExecutorIds().includes(teammateId)) {
  console.error(`未知 team 协作执行器：${teammateId}（可用：${liveExecutorIds().join('、')}）`);
  process.exit(2);
}
if (relay && (executorId === 'scripted' || relayExecutorId === 'scripted')) {
  console.error('scripted 是 dry-run 执行器，不能用于 --relay');
  process.exit(2);
}
if (team && executorId === 'scripted') {
  console.error('scripted 是 dry-run 执行器，不能用于 --team');
  process.exit(2);
}

let tasks = LIVE_TASKS;
if (taskId) tasks = tasks.filter(task => task.id === taskId);
if (category) tasks = tasks.filter(task => task.category === category);
if (!tasks.length) {
  console.error('没有匹配的任务');
  process.exit(2);
}

const teamExecutorIds = [...new Set(tasks.flatMap(task => (Array.isArray(task.steps) && task.steps.length
  ? task.steps.map(step => step.executorId)
  : [executorId, teammateId])))];
const modeLabel = team ? `team（${teamExecutorIds.join(' + ')}）` : relay ? `${executorId} → ${relayExecutorId}` : executorId;
console.log(`执行器：${modeLabel}${executorId === 'scripted' ? '（dry-run，不调用模型）' : ''} · ${tasks.length} 条任务 · maxTurns ${maxTurns}`);
const { results, summary, report, meta } = await runLiveEval({
  tasks, executorId, relay, relayExecutorId, team, teammateId,
  model: option('--model', ''),
  maxTurns,
  timeoutMs
});
for (const result of results) {
  const mark = result.passed ? 'PASS' : 'FAIL';
  const cost = result.tokens || result.usd ? `  ${result.tokens || 0} tok · $${(result.usd || 0).toFixed(4)}` : '';
  console.log(`${mark}  ${result.id.padEnd(24)} [${result.category}] ${String(result.durationMs).padStart(7)}ms${cost}${result.error ? `  — ${result.error}` : result.status ? `  (${result.status})` : ''}`);
}
console.log(`\n${summary.passed}/${summary.total} passed · passRate ${summary.passRate}`);
for (const [name, row] of Object.entries(summary.byCategory)) {
  if (row.total) console.log(`  ${name.padEnd(8)} ${row.passed}/${row.total}  ${row.passRate}`);
}
console.log(`cost：${summary.totalTokens} tokens · $${summary.totalCostUsd.toFixed(4)}`);

const out = option('--out', '');
if (out) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify({ ...report, meta }, null, 2)}\n`, 'utf8');
  console.log(`report: ${out}`);
}
if (!flag('--no-save')) {
  const saved = saveEvalReport({ ...report, meta }, { name: meta.mode });
  console.log(`saved: ${saved}`);
}
if (flag('--json')) console.log(JSON.stringify({ ...report, meta }, null, 2));
process.exitCode = summary.failed ? 1 : 0;
