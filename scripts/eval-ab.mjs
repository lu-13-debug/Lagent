#!/usr/bin/env node
// 对比两份 eval 报告：node scripts/eval-ab.mjs a.json b.json [--json]
// 报告由 `node scripts/eval.mjs --out a.json` 生成；同一批任务、不同执行器/策略时可直接看差异。
import fs from 'node:fs';
import { compareReports, renderComparison } from '../server/eval/compare.js';

const argv = process.argv.slice(2);
if (argv.includes('--help') || argv.includes('-h') || argv.length < 2) {
  console.log('用法：node scripts/eval-ab.mjs <a.json> <b.json> [--json]');
  process.exit(argv.length < 2 ? 2 : 0);
}
const files = argv.filter(item => !item.startsWith('--')).slice(0, 2);
if (files.length !== 2) {
  console.error('需要两份报告文件');
  process.exit(2);
}
const read = file => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    console.error(`读取报告失败：${file} — ${error.message}`);
    process.exit(1);
  }
};
const comparison = compareReports(read(files[0]), read(files[1]));
if (argv.includes('--json')) console.log(JSON.stringify(comparison, null, 2));
else console.log(renderComparison(comparison));
process.exitCode = comparison.summary.regressed ? 1 : 0;
