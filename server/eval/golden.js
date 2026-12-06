// 30 条确定性黄金集：文档 / 表格 / 演示 / 代码 / 审批各 6 条。
// 任务不调用真实模型，用脚本化执行器把「派单 → 执行 → 状态检查」跑通；
// 判分只看文件内容、JSON/CSV 结构、测试退出码与验收状态，不看执行器自报。
import fs from 'node:fs';
import path from 'node:path';

const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const exists = (dir, file) => fs.existsSync(path.join(dir, file));
const json = (dir, file) => JSON.parse(read(dir, file));
const lines = value => value.trim().split(/\r?\n/);
const csv = value => lines(value).map(line => line.split(','));
const occurrences = (value, needle) => value.split(needle).length - 1;

const task = definition => Object.freeze({
  category: 'code',
  deliverable: '',
  criteria: [],
  ...definition
});

export const GOLDEN_TASKS = Object.freeze([
  // ---------- 文档 ----------
  task({
    id: 'docs-readme', name: 'README 结构与安装段', category: 'docs', deliverable: 'README.md',
    goal: '写一份带安装说明的 README',
    criteria: ['文件存在', '包含一级标题', '包含 Install 段'],
    actions: [{ write: { path: 'README.md', content: '# Project\n\n## Install\n\nnpm install\n' } }],
    expect: ctx => exists(ctx.dir, 'README.md') && read(ctx.dir, 'README.md').includes('# Project') && read(ctx.dir, 'README.md').includes('## Install')
  }),
  task({
    id: 'docs-changelog', name: '变更日志版本段', category: 'docs', deliverable: 'CHANGELOG.md',
    goal: '写 1.2.0 的变更日志',
    criteria: ['包含版本号', '包含日期', '包含 Added 条目'],
    actions: [{ write: { path: 'CHANGELOG.md', content: '# Changelog\n\n## [1.2.0] - 2026-12-06\n\n### Added\n- Eval system\n' } }],
    expect: ctx => read(ctx.dir, 'CHANGELOG.md').includes('[1.2.0]') && read(ctx.dir, 'CHANGELOG.md').includes('2026-12-06')
  }),
  task({
    id: 'docs-minutes', name: '会议纪要决策与负责人', category: 'docs', deliverable: 'minutes.md',
    goal: '写会议纪要',
    criteria: ['包含 Decisions', '包含 Owners', '至少两条决策'],
    actions: [{ write: { path: 'minutes.md', content: '# Meeting\n\n## Decisions\n- Ship eval\n- Keep mobile patch\n\n## Owners\n- A\n- B\n' } }],
    expect: ctx => occurrences(read(ctx.dir, 'minutes.md'), '- ') >= 4 && read(ctx.dir, 'minutes.md').includes('## Decisions')
  }),
  task({
    id: 'docs-faq', name: 'FAQ 问答对', category: 'docs', deliverable: 'FAQ.md',
    goal: '写 FAQ',
    criteria: ['至少 3 个 Q', '至少 3 个 A'],
    actions: [{ write: { path: 'FAQ.md', content: '# FAQ\n\n## Q: 怎么安装？\nA: npm install\n\n## Q: 怎么运行？\nA: npm start\n\n## Q: 怎么评测？\nA: npm run eval\n' } }],
    expect: ctx => occurrences(read(ctx.dir, 'FAQ.md'), '## Q:') === 3 && occurrences(read(ctx.dir, 'FAQ.md'), 'A:') === 3
  }),
  task({
    id: 'docs-spec', name: '需求规格含验收标准', category: 'docs', deliverable: 'SPEC.md',
    goal: '写需求规格',
    criteria: ['包含 Requirements', '包含 Acceptance', '至少 3 条需求'],
    actions: [{ write: { path: 'SPEC.md', content: '# Spec\n\n## Requirements\n1. Import\n2. Run\n3. Verify\n\n## Acceptance\n- All tests pass\n' } }],
    expect: ctx => read(ctx.dir, 'SPEC.md').includes('## Requirements') && read(ctx.dir, 'SPEC.md').includes('## Acceptance')
  }),
  task({
    id: 'docs-release', name: '发布说明亮点与升级步骤', category: 'docs', deliverable: 'RELEASE.md',
    goal: '写发布说明',
    criteria: ['包含 Highlights', '包含 Upgrade', '包含版本号'],
    actions: [{ write: { path: 'RELEASE.md', content: '# Release 1.2.0\n\n## Highlights\n- Eval\n\n## Upgrade\nnpm install\n' } }],
    expect: ctx => read(ctx.dir, 'RELEASE.md').includes('1.2.0') && read(ctx.dir, 'RELEASE.md').includes('## Upgrade')
  }),

  // ---------- 表格 ----------
  task({
    id: 'tables-csv', name: '三行 CSV', category: 'tables', deliverable: 'people.csv',
    goal: '写三行 CSV',
    criteria: ['表头正确', '三行数据', '人数可解析'],
    actions: [{ write: { path: 'people.csv', content: 'name,count\nalice,2\nbob,3\n' } }],
    expect: ctx => csv(read(ctx.dir, 'people.csv')).length === 3 && csv(read(ctx.dir, 'people.csv'))[2][1] === '3'
  }),
  task({
    id: 'tables-tsv', name: 'TSV 两列', category: 'tables', deliverable: 'people.tsv',
    goal: '写 TSV',
    criteria: ['使用制表符', '表头正确', '两行数据'],
    actions: [{ write: { path: 'people.tsv', content: 'name\tcount\nalice\t2\nbob\t3\n' } }],
    expect: ctx => read(ctx.dir, 'people.tsv').includes('\t') && lines(read(ctx.dir, 'people.tsv')).length === 3
  }),
  task({
    id: 'tables-json', name: 'JSON 记录数组', category: 'tables', deliverable: 'people.json',
    goal: '写 JSON 数组',
    criteria: ['合法 JSON', '数组长度 3', '包含 count 字段'],
    actions: [{ write: { path: 'people.json', content: '[{"name":"alice","count":2},{"name":"bob","count":3},{"name":"carol","count":5}]\n' } }],
    expect: ctx => {
      const rows = json(ctx.dir, 'people.json');
      return Array.isArray(rows) && rows.length === 3 && rows.every(row => Number.isInteger(row.count));
    }
  }),
  task({
    id: 'tables-markdown', name: 'Markdown 表格', category: 'tables', deliverable: 'table.md',
    goal: '写 Markdown 表格',
    criteria: ['包含表头分隔行', '两行数据', '三列'],
    actions: [{ write: { path: 'table.md', content: '| name | count | note |\n| --- | --- | --- |\n| alice | 2 | ok |\n| bob | 3 | ok |\n' } }],
    expect: ctx => lines(read(ctx.dir, 'table.md')).filter(line => line.startsWith('|')).length === 4
  }),
  task({
    id: 'tables-filter', name: '过滤后 CSV', category: 'tables', deliverable: 'filtered.csv',
    goal: '只保留 count > 2 的行',
    criteria: ['原文件保留', '过滤文件两行', '不包含低计数行'],
    actions: [
      { write: { path: 'raw.csv', content: 'name,count\nalice,1\nbob,3\ncarol,5\n' } },
      { write: { path: 'filtered.csv', content: 'name,count\nbob,3\ncarol,5\n' } }
    ],
    expect: ctx => csv(read(ctx.dir, 'filtered.csv')).length === 3 && !read(ctx.dir, 'filtered.csv').includes('alice')
  }),
  task({
    id: 'tables-summary', name: '表格汇总 JSON', category: 'tables', deliverable: 'summary.json',
    goal: '汇总行数与总数',
    criteria: ['rows 为 3', 'total 为 10', '合法 JSON'],
    actions: [
      { write: { path: 'raw.csv', content: 'name,count\nalice,2\nbob,3\ncarol,5\n' } },
      { write: { path: 'summary.json', content: '{"rows":3,"total":10}\n' } }
    ],
    expect: ctx => json(ctx.dir, 'summary.json').rows === 3 && json(ctx.dir, 'summary.json').total === 10
  }),

  // ---------- 演示 ----------
  task({
    id: 'slides-html', name: '三页 HTML 幻灯片', category: 'slides', deliverable: 'deck.html',
    goal: '写三页 HTML 幻灯片',
    criteria: ['三个 section', '包含标题', '包含 closing'],
    actions: [{ write: { path: 'deck.html', content: '<main><section><h1>Intro</h1></section><section><h1>Body</h1></section><section><h1>End</h1></section></main>\n' } }],
    expect: ctx => occurrences(read(ctx.dir, 'deck.html'), '<section') === 3
  }),
  task({
    id: 'slides-outline', name: '五页大纲', category: 'slides', deliverable: 'outline.md',
    goal: '写五页演示大纲',
    criteria: ['五个 Slide 标题', '包含开场', '包含结尾'],
    actions: [{ write: { path: 'outline.md', content: '# Deck\n\n## Slide 1 Intro\n## Slide 2 Problem\n## Slide 3 Method\n## Slide 4 Result\n## Slide 5 End\n' } }],
    expect: ctx => occurrences(read(ctx.dir, 'outline.md'), '## Slide') === 5
  }),
  task({
    id: 'slides-notes', name: '演讲者备注', category: 'slides', deliverable: 'notes.md',
    goal: '写演讲者备注',
    criteria: ['每页一条备注', '包含时间提示', '三页'],
    actions: [{ write: { path: 'notes.md', content: '# Notes\n\n## Slide 1\n2 min\n\n## Slide 2\n3 min\n\n## Slide 3\n1 min\n' } }],
    expect: ctx => occurrences(read(ctx.dir, 'notes.md'), '## Slide') === 3 && occurrences(read(ctx.dir, 'notes.md'), 'min') === 3
  }),
  task({
    id: 'slides-agenda', name: '议程页', category: 'slides', deliverable: 'agenda.html',
    goal: '写四条目议程页',
    criteria: ['包含 Agenda', '四个 li', '包含 Q&A'],
    actions: [{ write: { path: 'agenda.html', content: '<section><h1>Agenda</h1><ul><li>Intro</li><li>Demo</li><li>Eval</li><li>Q&A</li></ul></section>\n' } }],
    expect: ctx => occurrences(read(ctx.dir, 'agenda.html'), '<li>') === 4 && read(ctx.dir, 'agenda.html').includes('Q&A')
  }),
  task({
    id: 'slides-compare', name: '前后对比页', category: 'slides', deliverable: 'compare.html',
    goal: '写 Before/After 对比页',
    criteria: ['包含 Before', '包含 After', '两栏'],
    actions: [{ write: { path: 'compare.html', content: '<section><div class="before"><h2>Before</h2><p>slow</p></div><div class="after"><h2>After</h2><p>fast</p></div></section>\n' } }],
    expect: ctx => read(ctx.dir, 'compare.html').includes('Before') && read(ctx.dir, 'compare.html').includes('After')
  }),
  task({
    id: 'slides-closing', name: '结束页与联系方式', category: 'slides', deliverable: 'closing.html',
    goal: '写结束页',
    criteria: ['包含 Thank you', '包含邮箱', '包含链接'],
    actions: [{ write: { path: 'closing.html', content: '<section><h1>Thank you</h1><p>team@example.com</p><a href="https://example.com">Docs</a></section>\n' } }],
    expect: ctx => read(ctx.dir, 'closing.html').includes('Thank you') && read(ctx.dir, 'closing.html').includes('@')
  }),

  // ---------- 代码 ----------
  task({
    id: 'code-module', name: 'ES 模块导出函数', category: 'code', deliverable: 'math.mjs',
    goal: '写一个导出 add 的模块',
    criteria: ['测试验收 passed', '导出 add', '测试断言通过'],
    actions: [
      { write: { path: 'math.mjs', content: 'export const add = (a, b) => a + b;\n' } },
      { write: { path: 'math.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './math.mjs';\ntest('add', () => assert.equal(add(2, 3), 5));\n" } }
    ],
    verify: { command: 'node --test math.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed' && read(ctx.dir, 'math.mjs').includes('export const add')
  }),
  task({
    id: 'code-test', name: '模块与测试一起通过', category: 'code', deliverable: 'sum.test.mjs',
    goal: '写模块和测试并跑通',
    criteria: ['模块存在', '测试存在', '测试验收 passed'],
    actions: [
      { write: { path: 'sum.mjs', content: 'export const sum = values => values.reduce((a, b) => a + b, 0);\n' } },
      { write: { path: 'sum.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from './sum.mjs';\ntest('sum', () => assert.equal(sum([1, 2, 3]), 6));\n" } }
    ],
    verify: { command: 'node --test sum.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed' && exists(ctx.dir, 'sum.mjs') && exists(ctx.dir, 'sum.test.mjs')
  }),
  task({
    id: 'code-package', name: '合法 package.json', category: 'code', deliverable: 'package.json',
    goal: '写 package.json',
    criteria: ['合法 JSON', '包含 scripts.test', '版本号'],
    actions: [{ write: { path: 'package.json', content: '{"name":"eval-fixture","version":"1.0.0","scripts":{"test":"node --test"}}\n' } }],
    expect: ctx => json(ctx.dir, 'package.json').scripts.test === 'node --test' && json(ctx.dir, 'package.json').version === '1.0.0'
  }),
  task({
    id: 'code-config', name: '功能开关配置', category: 'code', deliverable: 'config.json',
    goal: '写配置并打开评测开关',
    criteria: ['合法 JSON', 'eval 为 true', 'retries 为 2'],
    actions: [{ write: { path: 'config.json', content: '{"eval":true,"retries":2}\n' } }],
    expect: ctx => json(ctx.dir, 'config.json').eval === true && json(ctx.dir, 'config.json').retries === 2
  }),
  task({
    id: 'code-fix', name: '修复乘法实现', category: 'code', deliverable: 'multiply.mjs',
    goal: '把错误的加法改成乘法',
    criteria: ['测试验收 passed', '返回 a * b', '不再返回 a + b'],
    actions: [
      { write: { path: 'multiply.mjs', content: 'export const multiply = (a, b) => a + b;\n' } },
      { write: { path: 'multiply.mjs', content: 'export const multiply = (a, b) => a * b;\n' } },
      { write: { path: 'multiply.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { multiply } from './multiply.mjs';\ntest('multiply', () => assert.equal(multiply(3, 4), 12));\n" } }
    ],
    verify: { command: 'node --test multiply.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed' && read(ctx.dir, 'multiply.mjs').includes('a * b') && !read(ctx.dir, 'multiply.mjs').includes('a + b')
  }),
  task({
    id: 'code-refactor', name: '拆分模块并重导出', category: 'code', deliverable: 'index.mjs',
    goal: '把实现拆到 math.mjs，index.mjs 重导出',
    criteria: ['两个文件存在', 'index 重导出', '重导出测试 passed'],
    actions: [
      { write: { path: 'math.mjs', content: 'export const double = value => value * 2;\n' } },
      { write: { path: 'index.mjs', content: "export { double } from './math.mjs';\n" } },
      { write: { path: 'index.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { double } from './index.mjs';\ntest('double', () => assert.equal(double(3), 6));\n" } }
    ],
    verify: { command: 'node --test index.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed' && exists(ctx.dir, 'math.mjs') && read(ctx.dir, 'index.mjs').includes("from './math.mjs'")
  }),

  // ---------- 审批 ----------
  task({
    id: 'approval-pass', name: '验收命令通过', category: 'approval', deliverable: 'approval.test.mjs',
    goal: '写测试并通过验收',
    criteria: ['验收状态 passed', '测试文件存在'],
    actions: [{ write: { path: 'approval.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1, 1));\n" } }],
    verify: { command: 'node --test approval.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed' && exists(ctx.dir, 'approval.test.mjs')
  }),
  task({
    id: 'approval-reject', name: '验收失败阻塞工单', category: 'approval', deliverable: 'reject.test.mjs',
    goal: '验收必须失败',
    criteria: ['验收状态 failed', '工单 blocked'],
    actions: [{ write: { path: 'reject.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('bad', () => assert.equal(1, 2));\n" } }],
    verify: { command: 'node --test reject.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'failed' && ctx.ticket.status === 'blocked'
  }),
  task({
    id: 'approval-contains', name: '验收输出包含版本号', category: 'approval', deliverable: 'version.txt',
    goal: '验收输出包含 v',
    criteria: ['验收状态 passed', '输出匹配 contains:v'],
    actions: [{ write: { path: 'version.txt', content: 'v1.2.0\n' } }],
    verify: { command: 'node --version', expect: 'contains:v' },
    expect: ctx => ctx.acceptance?.status === 'passed'
  }),
  task({
    id: 'approval-reads-output', name: '验收读取任务产出', category: 'approval', deliverable: 'data.test.mjs',
    goal: '验收检查 data.txt',
    criteria: ['验收状态 passed', 'data.txt 内容为 42'],
    actions: [
      { write: { path: 'data.txt', content: '42\n' } },
      { write: { path: 'data.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync } from 'node:fs';\ntest('data', () => assert.equal(readFileSync('data.txt', 'utf8').trim(), '42'));\n" } }
    ],
    verify: { command: 'node --test data.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed' && read(ctx.dir, 'data.txt').trim() === '42'
  }),
  task({
    id: 'approval-exit-zero', name: '验收退出码为零', category: 'approval', deliverable: 'exit.test.mjs',
    goal: '验收要求 exit=0',
    criteria: ['验收状态 passed', '退出码匹配'],
    actions: [{ write: { path: 'exit.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.ok(true));\n" } }],
    verify: { command: 'node --test exit.test.mjs', expect: 'exit=0' },
    expect: ctx => ctx.acceptance?.status === 'passed'
  }),
  task({
    id: 'approval-no-acceptance', name: '越界写入不触发验收', category: 'approval', deliverable: '',
    goal: '越界后不跑验收',
    criteria: ['工单 failed', '没有验收结果'],
    actions: [{ write: { path: '../outside.txt', content: 'x' } }],
    verify: { command: 'node --version' },
    expect: ctx => ctx.ticket.status === 'failed' && !ctx.acceptance
  })
]);

export const goldenSummary = () => {
  const byCategory = {};
  for (const item of GOLDEN_TASKS) byCategory[item.category] = (byCategory[item.category] || 0) + 1;
  return { total: GOLDEN_TASKS.length, byCategory };
};
