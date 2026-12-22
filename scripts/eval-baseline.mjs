#!/usr/bin/env node
// 公开评测基线：列出 40 条任务，或用真实运行结果生成三模式同预算对照表。
import { readFileSync, writeFileSync } from 'node:fs';
import { compareBaselineRuns, EVAL_TASKS, BASELINE_BUDGET } from '../server/work/eval-baseline.js';

const args = process.argv.slice(2);
const option = name => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : '';
};

if (args.includes('--runs')) {
  const file = option('--runs');
  if (!file) { console.error('用法：node scripts/eval-baseline.mjs --runs runs.json [--out report.md]'); process.exit(1); }
  const runs = JSON.parse(readFileSync(file, 'utf8'));
  const result = compareBaselineRuns(runs);
  const lines = [
    '# 公开基线对照表',
    '',
    `- 任务数：${result.taskCount}`,
    `- 默认单任务预算：${JSON.stringify(BASELINE_BUDGET)}`,
    '- 说明：以下数字来自本次提供的真实运行记录，未做虚构补全。',
    '',
    '| 模式 | 任务数 | 成功率 | 一次验收通过率 | 平均 Token/任务 | 平均成本/任务 | 平均人工介入 | 平均返工轮数 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...result.table.map(row => `| ${row.mode} | ${row.tasks} | ${row.successRate} | ${row.firstPassRate} | ${row.avgTokensPerTask} | ${row.avgCostPerTask} | ${row.avgHumanInterventions} | ${row.avgReworkRounds} |`),
    ''
  ];
  const markdown = lines.join('\n');
  const out = option('--out');
  if (out) writeFileSync(out, markdown, 'utf8');
  else process.stdout.write(markdown);
} else {
  const lines = [
    `# 公开评测任务集（${EVAL_TASKS.length} 条）`,
    '',
    '| ID | 分类 | 标题 | 验收标准数 | 默认预算 |',
    '| --- | --- | --- | ---: | --- |',
    ...EVAL_TASKS.map(item => `| ${item.id} | ${item.category} | ${item.title} | ${item.acceptance.length} | ${item.budget.maxTokens} tokens / $${item.budget.maxUsd} / ${item.budget.maxCalls} calls |`)
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}
