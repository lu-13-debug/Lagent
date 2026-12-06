#!/usr/bin/env node
// 运行确定性 eval：node scripts/eval.mjs [--suite golden|smoke] [--category docs] [--json] [--out report.json]
// 每个任务在临时目录里跑，不污染真实项目；失败返回非零退出码，可用于 CI。
import fs from 'node:fs';
import path from 'node:path';
import { runEval } from '../server/eval/runner.js';
import { EVAL_TASKS } from '../server/eval/tasks.js';
import { GOLDEN_TASKS } from '../server/eval/golden.js';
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
  console.log('用法：node scripts/eval.mjs [--suite golden|smoke] [--category docs|tables|slides|code|approval] [--save] [--json] [--out <file>]');
  process.exit(0);
}

const suite = option('--suite', 'golden');
if (!['golden', 'smoke'].includes(suite)) {
  console.error(`未知套件：${suite}（仅支持 golden / smoke）`);
  process.exit(2);
}
const category = option('--category', '');
const source = suite === 'smoke' ? EVAL_TASKS : GOLDEN_TASKS;
const tasks = category ? source.filter(task => task.category === category) : source;
if (!tasks.length) {
  console.error(`套件 ${suite} 里没有分类 ${category} 的任务`);
  process.exit(2);
}

const { results, summary, report } = await runEval({ tasks, mode: suite });
for (const result of results) {
  const mark = result.passed ? 'PASS' : 'FAIL';
  const categoryLabel = result.category ? `[${result.category}]` : '';
  console.log(`${mark}  ${result.id.padEnd(24)} ${categoryLabel.padEnd(10)} ${String(result.durationMs).padStart(6)}ms${result.error ? `  — ${result.error}` : result.status ? `  (${result.status})` : ''}`);
}
console.log(`\n${summary.passed}/${summary.total} passed · passRate ${summary.passRate}`);
for (const [name, row] of Object.entries(summary.byCategory)) {
  if (row.total) console.log(`  ${name.padEnd(8)} ${row.passed}/${row.total}  ${row.passRate}`);
}

const out = option('--out', '');
if (out) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`report: ${out}`);
}
if (flag('--save')) {
  const saved = saveEvalReport({ ...report, meta: { mode: `golden:${suite}`, executorId: 'scripted' } }, { name: `golden-${suite}` });
  console.log(`saved: ${saved}`);
}
if (flag('--json')) console.log(JSON.stringify(report, null, 2));
process.exitCode = summary.failed ? 1 : 0;
