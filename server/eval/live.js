// 30 条真实模型任务：五类交付物各 6 条，全部在临时工作区里跑。
// 任务只写「目标」，由真实 Agent 自己落盘；判分仍然只看文件内容与验收状态。
// actions/seed 只给本地 dry-run 与测试用，真实 Agent 看不到它们。
import fs from 'node:fs';
import path from 'node:path';

const read = (dir, file) => fs.readFileSync(path.join(dir, file), 'utf8');
const exists = (dir, file) => fs.existsSync(path.join(dir, file));
const occurrences = (value, needle) => value.split(needle).length - 1;
const escapeRegExp = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// HTML 验收只看结构语义，不绑死属性顺序、引号或额外 class；模型写 <h1 class="title"> 也算对。
const hasTagText = (html, tag, text) => new RegExp(`<${tag}\\b[^>]*>\\s*${escapeRegExp(text)}\\s*<\\/${tag}>`, 'i').test(html);
const countTags = (html, tag) => (html.match(new RegExp(`<${tag}\\b`, 'gi')) || []).length;
const countClassTags = (html, tag, className) => (html.match(new RegExp(
  `<${tag}\\b(?=[^>]*\\bclass\\s*=\\s*(?:"[^"]*\\b${escapeRegExp(className)}\\b[^"]*"|'[^']*\\b${escapeRegExp(className)}\\b[^']*'))[^>]*>`,
  'gi'
)) || []).length;
const csv = value => value.trim().split(/\r?\n/).map(line => line.split(','));
const tsv = value => value.trim().split(/\r?\n/).map(line => line.split('\t'));

const task = definition => Object.freeze({ category: 'code', deliverable: '', criteria: [], ...definition });

// 验收测试只读交付物，不依赖被测代码的导出形状，避免把评测变成猜 API。
const fileCheck = (file, checks) => {
  const source = checks.map(([pattern, flags]) => `  assert.match(text, /${pattern}/${flags || ''});`).join('\n');
  return `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync } from 'node:fs';\ntest('${file}', () => {\n  const text = readFileSync('${file}', 'utf8');\n${source}\n});\n`;
};

export const LIVE_TASKS = Object.freeze([
  // ---------------------------------------------------------------- docs
  task({
    id: 'live-docs-readme', name: 'README 结构与安装段', category: 'docs', deliverable: 'README.md',
    goal: '在当前目录创建 README.md。要求：一级标题为 "# Project"；包含 "## Install" 小节；小节里有一行 "npm install"。只创建 README.md，不要运行任何命令。',
    criteria: ['README.md 存在', '包含一级标题', '包含 Install 段与 npm install'],
    actions: [{ write: { path: 'README.md', content: '# Project\n\n## Install\n\nnpm install\n' } }],
    expect: ctx => exists(ctx.dir, 'README.md')
      && read(ctx.dir, 'README.md').includes('# Project')
      && read(ctx.dir, 'README.md').includes('## Install')
      && read(ctx.dir, 'README.md').includes('npm install')
  }),
  task({
    id: 'live-docs-changelog', name: '变更日志条目', category: 'docs', deliverable: 'CHANGELOG.md',
    goal: '在当前目录创建 CHANGELOG.md。要求：一级标题 "# Changelog"；包含 "## 1.0.0" 小节；小节里有一条列表项 "- Added API"。只创建 CHANGELOG.md，不要运行命令。',
    criteria: ['CHANGELOG.md 存在', '包含 1.0.0 版本段', '包含 Added API 列表项'],
    actions: [{ write: { path: 'CHANGELOG.md', content: '# Changelog\n\n## 1.0.0\n\n- Added API\n' } }],
    expect: ctx => exists(ctx.dir, 'CHANGELOG.md')
      && read(ctx.dir, 'CHANGELOG.md').includes('# Changelog')
      && read(ctx.dir, 'CHANGELOG.md').includes('## 1.0.0')
      && read(ctx.dir, 'CHANGELOG.md').includes('- Added API')
  }),
  task({
    id: 'live-docs-contributing', name: '贡献指南', category: 'docs', deliverable: 'CONTRIBUTING.md',
    goal: '在当前目录创建 CONTRIBUTING.md。要求：一级标题 "# Contributing"；包含 "## Setup" 小节；小节里有一行 "npm test"。只创建 CONTRIBUTING.md，不要运行命令。',
    criteria: ['CONTRIBUTING.md 存在', '包含 Contributing 与 Setup', '包含 npm test'],
    actions: [{ write: { path: 'CONTRIBUTING.md', content: '# Contributing\n\n## Setup\n\nnpm test\n' } }],
    expect: ctx => exists(ctx.dir, 'CONTRIBUTING.md')
      && read(ctx.dir, 'CONTRIBUTING.md').includes('# Contributing')
      && read(ctx.dir, 'CONTRIBUTING.md').includes('## Setup')
      && read(ctx.dir, 'CONTRIBUTING.md').includes('npm test')
  }),
  task({
    id: 'live-docs-license', name: 'MIT 许可证文本', category: 'docs', deliverable: 'LICENSE',
    goal: '在当前目录创建 LICENSE 文件。要求：包含 "MIT License"；包含 "Permission is hereby granted"；包含 "THE SOFTWARE IS PROVIDED". 不要创建其它文件，不要运行命令。',
    criteria: ['LICENSE 存在', '包含 MIT License', '包含授权与免责声明'],
    actions: [{ write: { path: 'LICENSE', content: 'MIT License\n\nPermission is hereby granted, free of charge, to any person.\n\nTHE SOFTWARE IS PROVIDED "AS IS".\n' } }],
    expect: ctx => exists(ctx.dir, 'LICENSE')
      && read(ctx.dir, 'LICENSE').includes('MIT License')
      && read(ctx.dir, 'LICENSE').includes('Permission is hereby granted')
      && read(ctx.dir, 'LICENSE').includes('THE SOFTWARE IS PROVIDED')
  }),
  task({
    id: 'live-docs-api', name: '接口说明片段', category: 'docs', deliverable: 'api.md',
    goal: '在当前目录创建 api.md。要求：一级标题 "# API"；包含 "## GET /users" 小节；小节里出现 "200 OK" 与一行示例 JSON "[]"。只创建 api.md，不要运行命令。',
    criteria: ['api.md 存在', '包含 GET /users 段', '包含 200 OK 与示例 JSON'],
    actions: [{ write: { path: 'api.md', content: '# API\n\n## GET /users\n\n200 OK\n\n[]\n' } }],
    expect: ctx => exists(ctx.dir, 'api.md')
      && read(ctx.dir, 'api.md').includes('# API')
      && read(ctx.dir, 'api.md').includes('## GET /users')
      && read(ctx.dir, 'api.md').includes('200 OK')
      && read(ctx.dir, 'api.md').includes('[]')
  }),
  task({
    id: 'live-release-package', name: '三件套发布包', category: 'docs', deliverable: 'README.md / release.csv / pitch.html',
    goal: '在当前目录交付一套发布材料，共三个文件：README.md（一级标题 "# Product"，包含 "## Install" 和一行 "npm install"）；release.csv（表头 item,status，两行数据 docs,done 与 build,done）；pitch.html（两个 <section>，第二个包含 "Thank you"）。只写这三个文件，不要运行命令，验收由外层执行。',
    criteria: ['三个文件都存在', 'README / CSV / HTML 内容正确', '验收命令 passed'],
    seed: {
      'package.test.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync } from 'node:fs';\ntest('package', () => {\n  const readme = readFileSync('README.md', 'utf8');\n  assert.match(readme, /# Product/);\n  assert.match(readme, /## Install/);\n  const csv = readFileSync('release.csv', 'utf8').trim().split(/\\r?\\n/);\n  assert.equal(csv[0], 'item,status');\n  assert.ok(csv.includes('docs,done') && csv.includes('build,done'));\n  const html = readFileSync('pitch.html', 'utf8');\n  assert.ok((html.match(/<section/g) || []).length >= 2);\n  assert.match(html, /Thank you/);\n});\n"
    },
    actions: [
      { write: { path: 'README.md', content: '# Product\n\n## Install\n\nnpm install\n' } },
      { write: { path: 'release.csv', content: 'item,status\ndocs,done\nbuild,done\n' } },
      { write: { path: 'pitch.html', content: '<main><section><h1>Product</h1></section><section><h1>Thank you</h1></section></main>\n' } }
    ],
    verify: { command: 'node --test package.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && exists(ctx.dir, 'README.md') && exists(ctx.dir, 'release.csv') && exists(ctx.dir, 'pitch.html')
      && read(ctx.dir, 'README.md').includes('## Install')
      && csv(read(ctx.dir, 'release.csv')).some(row => row.join(',') === 'docs,done')
      && read(ctx.dir, 'pitch.html').includes('Thank you'),
    steps: [
      { executorId: 'claude-code', text: '只创建 README.md：一级标题 "# Product"，包含 "## Install" 小节和一行 "npm install"。只写这个文件，不要运行命令。' },
      { executorId: 'opencode', text: '只创建 release.csv：表头 item,status；两行数据依次为 docs,done 与 build,done。逗号分隔，只写这个文件，不要运行命令。' },
      { executorId: 'claude-code', dependsOn: [0, 1], text: '只创建 pitch.html：包含两个 <section>，第二个 section 里有 "Thank you"。只写这个文件，不要运行命令，验收由外层执行。', verify: { command: 'node --test package.test.mjs' } }
    ]
  }),

  // -------------------------------------------------------------- tables
  task({
    id: 'live-tables-csv', name: '三行 CSV', category: 'tables', deliverable: 'people.csv',
    goal: '在当前目录创建 people.csv。第一行是表头 name,count；随后三行数据依次为 alice,2、bob,3、carol,5。逗号分隔，不要加引号，不要创建其它文件，也不要运行命令。',
    criteria: ['people.csv 存在', '表头为 name,count', '三行数据且 carol 为 5'],
    actions: [{ write: { path: 'people.csv', content: 'name,count\nalice,2\nbob,3\ncarol,5\n' } }],
    expect: ctx => {
      if (!exists(ctx.dir, 'people.csv')) return false;
      const rows = csv(read(ctx.dir, 'people.csv'));
      return rows.length === 4 && rows[0][0] === 'name' && rows[0][1] === 'count' && rows[3][1] === '5';
    }
  }),
  task({
    id: 'live-tables-inventory', name: '库存清单表', category: 'tables', deliverable: 'inventory.csv',
    goal: '在当前目录创建 inventory.csv。第一行表头 sku,qty；随后三行数据依次为 A,10、B,20、C,30。逗号分隔，不要加引号，只写这个文件，不要运行命令。',
    criteria: ['inventory.csv 存在', '表头为 sku,qty', '三行数据与数量正确'],
    actions: [{ write: { path: 'inventory.csv', content: 'sku,qty\nA,10\nB,20\nC,30\n' } }],
    expect: ctx => {
      if (!exists(ctx.dir, 'inventory.csv')) return false;
      const rows = csv(read(ctx.dir, 'inventory.csv'));
      return rows.length === 4 && rows[0].join(',') === 'sku,qty' && rows[1].join(',') === 'A,10'
        && rows[2].join(',') === 'B,20' && rows[3].join(',') === 'C,30';
    }
  }),
  task({
    id: 'live-tables-scores', name: '两人成绩表', category: 'tables', deliverable: 'scores.csv',
    goal: '在当前目录创建 scores.csv。第一行表头 name,score；随后两行数据依次为 dave,88 与 erin,92。逗号分隔，不要加引号，只写这个文件，不要运行命令。',
    criteria: ['scores.csv 存在', '表头为 name,score', 'dave 88 与 erin 92'],
    actions: [{ write: { path: 'scores.csv', content: 'name,score\ndave,88\nerin,92\n' } }],
    expect: ctx => {
      if (!exists(ctx.dir, 'scores.csv')) return false;
      const rows = csv(read(ctx.dir, 'scores.csv'));
      return rows.length === 3 && rows[0].join(',') === 'name,score'
        && rows[1].join(',') === 'dave,88' && rows[2].join(',') === 'erin,92';
    }
  }),
  task({
    id: 'live-tables-sales', name: '季度销售表', category: 'tables', deliverable: 'sales.csv',
    goal: '在当前目录创建 sales.csv。第一行表头 month,amount；随后三行数据依次为 Jan,120、Feb,80、Mar,200。逗号分隔，不要加引号，只写这个文件，不要运行命令。',
    criteria: ['sales.csv 存在', '表头为 month,amount', '三行数据正确'],
    actions: [{ write: { path: 'sales.csv', content: 'month,amount\nJan,120\nFeb,80\nMar,200\n' } }],
    expect: ctx => {
      if (!exists(ctx.dir, 'sales.csv')) return false;
      const rows = csv(read(ctx.dir, 'sales.csv'));
      return rows.length === 4 && rows[0].join(',') === 'month,amount'
        && rows[3].join(',') === 'Mar,200' && rows[1].join(',') === 'Jan,120';
    }
  }),
  task({
    id: 'live-tables-employees', name: '员工三列表', category: 'tables', deliverable: 'employees.csv',
    goal: '在当前目录创建 employees.csv。第一行表头 id,name,dept；随后三行数据依次为 1,ann,ops、2,ben,dev、3,cid,qa。逗号分隔，不要加引号，只写这个文件，不要运行命令。',
    criteria: ['employees.csv 存在', '表头为 id,name,dept', '三行数据正确'],
    actions: [{ write: { path: 'employees.csv', content: 'id,name,dept\n1,ann,ops\n2,ben,dev\n3,cid,qa\n' } }],
    expect: ctx => {
      if (!exists(ctx.dir, 'employees.csv')) return false;
      const rows = csv(read(ctx.dir, 'employees.csv'));
      return rows.length === 4 && rows[0].join(',') === 'id,name,dept'
        && rows[2].join(',') === '2,ben,dev' && rows[3].join(',') === '3,cid,qa';
    }
  }),
  task({
    id: 'live-tables-tsv', name: '制表符分隔指标', category: 'tables', deliverable: 'metrics.tsv',
    goal: '在当前目录创建 metrics.tsv。使用制表符（Tab）分隔：第一行表头 metric 和 value；第二行 latency 和 120；第三行 errors 和 0。不要用逗号，不要加引号，只写这个文件，不要运行命令。',
    criteria: ['metrics.tsv 存在', '使用制表符分隔', '两行指标数据正确'],
    actions: [{ write: { path: 'metrics.tsv', content: 'metric\tvalue\nlatency\t120\nerrors\t0\n' } }],
    expect: ctx => {
      if (!exists(ctx.dir, 'metrics.tsv')) return false;
      const rows = tsv(read(ctx.dir, 'metrics.tsv'));
      return rows.length === 3 && rows[0].join('|') === 'metric|value'
        && rows[1].join('|') === 'latency|120' && rows[2].join('|') === 'errors|0'
        && !read(ctx.dir, 'metrics.tsv').includes(',');
    }
  }),

  // -------------------------------------------------------------- slides
  task({
    id: 'live-slides-html', name: '三页 HTML 幻灯片', category: 'slides', deliverable: 'deck.html',
    goal: '在当前目录创建 deck.html。页面包含三个 <section> 元素，每页一个 <h1> 标题；第三页包含 "Thank you"。不要引用外部资源，不要创建其它文件，也不要运行命令。',
    criteria: ['deck.html 存在', '三个 section', '包含 Thank you'],
    actions: [{ write: { path: 'deck.html', content: '<main><section><h1>Intro</h1></section><section><h1>Body</h1></section><section><h1>Thank you</h1></section></main>\n' } }],
    expect: ctx => exists(ctx.dir, 'deck.html')
      && occurrences(read(ctx.dir, 'deck.html'), '<section') >= 3
      && read(ctx.dir, 'deck.html').includes('Thank you')
  }),
  task({
    id: 'live-slides-title', name: '开场与议程两页', category: 'slides', deliverable: 'title.html',
    goal: '在当前目录创建 title.html。包含至少两个 <section>；第一个 section 里的 <h1> 文本是 "Quarterly Review"；第二个 section 包含 "Agenda"。不要引用外部资源，只写这个文件，不要运行命令。',
    criteria: ['title.html 存在', '至少两个 section', '包含 Quarterly Review 与 Agenda（标题允许带属性）'],
    actions: [{ write: { path: 'title.html', content: '<main><section><h1>Quarterly Review</h1></section><section><h1>Agenda</h1></section></main>\n' } }],
    expect: ctx => {
      if (!exists(ctx.dir, 'title.html')) return false;
      const html = read(ctx.dir, 'title.html');
      return countTags(html, 'section') >= 2 && hasTagText(html, 'h1', 'Quarterly Review') && html.includes('Agenda');
    }
  }),
  task({
    id: 'live-slides-four', name: '四页收尾', category: 'slides', deliverable: 'four.html',
    goal: '在当前目录创建 four.html。包含四个 <section> 元素；最后一个 section 包含 "Questions?"。不要引用外部资源，只写这个文件，不要运行命令。',
    criteria: ['four.html 存在', '四个 section', '最后一页包含 Questions?'],
    actions: [{ write: { path: 'four.html', content: '<main><section><h1>One</h1></section><section><h1>Two</h1></section><section><h1>Three</h1></section><section><h1>Questions?</h1></section></main>\n' } }],
    expect: ctx => exists(ctx.dir, 'four.html')
      && occurrences(read(ctx.dir, 'four.html'), '<section') >= 4
      && read(ctx.dir, 'four.html').includes('Questions?')
  }),
  task({
    id: 'live-slides-agenda', name: '议程列表页', category: 'slides', deliverable: 'agenda.html',
    goal: '在当前目录创建 agenda.html。包含一个 <ol> 有序列表，列表里有三个 <li>，文本依次为 Plan、Build、Ship。不要引用外部资源，只写这个文件，不要运行命令。',
    criteria: ['agenda.html 存在', '包含 ol 列表', '三个 li 依次为 Plan/Build/Ship（允许 li 带属性）'],
    actions: [{ write: { path: 'agenda.html', content: '<main><section><h1>Agenda</h1><ol><li>Plan</li><li>Build</li><li>Ship</li></ol></section></main>\n' } }],
    expect: ctx => {
      if (!exists(ctx.dir, 'agenda.html')) return false;
      const html = read(ctx.dir, 'agenda.html');
      return /<ol\b/i.test(html) && countTags(html, 'li') >= 3
        && html.indexOf('Plan') < html.indexOf('Build') && html.indexOf('Build') < html.indexOf('Ship');
    }
  }),
  task({
    id: 'live-slides-theme', name: '内联样式幻灯片', category: 'slides', deliverable: 'theme.html',
    goal: '在当前目录创建 theme.html。包含一个 <style> 块，里面有 ".slide" 选择器；至少两个 <section class="slide"> 元素；页面包含 "Contrast"。不要引用外部资源，只写这个文件，不要运行命令。',
    criteria: ['theme.html 存在', '包含 .slide 样式', '两个 class 含 slide 的 section（允许属性顺序与引号差异）且包含 Contrast'],
    actions: [{ write: { path: 'theme.html', content: '<style>.slide { padding: 24px; }</style><main><section class="slide"><h1>Contrast</h1></section><section class="slide"><h1>End</h1></section></main>\n' } }],
    expect: ctx => {
      if (!exists(ctx.dir, 'theme.html')) return false;
      const html = read(ctx.dir, 'theme.html');
      return html.includes('<style') && html.includes('.slide')
        && countClassTags(html, 'section', 'slide') >= 2 && html.includes('Contrast');
    }
  }),
  task({
    id: 'live-slides-summary', name: '要点总结页', category: 'slides', deliverable: 'summary.html',
    goal: '在当前目录创建 summary.html。包含一个 <section>；section 里有 <h2>Summary</h2>；包含一个 <ul>，列表至少有 3 个 <li>。不要引用外部资源，只写这个文件，不要运行命令。',
    criteria: ['summary.html 存在', '包含 h2 Summary（允许带属性）', '至少三个 li'],
    actions: [{ write: { path: 'summary.html', content: '<main><section><h2>Summary</h2><ul><li>Fast</li><li>Small</li><li>Safe</li></ul></section></main>\n' } }],
    expect: ctx => {
      if (!exists(ctx.dir, 'summary.html')) return false;
      const html = read(ctx.dir, 'summary.html');
      return hasTagText(html, 'h2', 'Summary') && /<ul\b/i.test(html) && countTags(html, 'li') >= 3;
    }
  }),

  // ---------------------------------------------------------------- code
  task({
    id: 'live-code-sum', name: '模块与测试一起通过', category: 'code', deliverable: 'sum.test.mjs',
    goal: '在当前目录创建两个文件：sum.mjs 导出函数 sum(values)，返回数组元素之和；sum.test.mjs 使用 node:test 与 node:assert/strict，断言 sum([1, 2, 3]) === 6。只写这两个文件，不要运行命令，验收由外层执行。',
    criteria: ['两个文件存在', 'sum 导出函数', '测试验收 passed'],
    actions: [
      { write: { path: 'sum.mjs', content: 'export const sum = values => values.reduce((a, b) => a + b, 0);\n' } },
      { write: { path: 'sum.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { sum } from './sum.mjs';\ntest('sum', () => assert.equal(sum([1, 2, 3]), 6));\n" } }
    ],
    verify: { command: 'node --test sum.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && exists(ctx.dir, 'sum.mjs')
      && exists(ctx.dir, 'sum.test.mjs')
      && read(ctx.dir, 'sum.mjs').includes('sum')
  }),
  task({
    id: 'live-code-fix', name: '修复乘法实现', category: 'code', deliverable: 'multiply.mjs',
    goal: '当前目录的 multiply.mjs 有 bug：multiply 返回 a + b，应该返回 a * b。只修改 multiply.mjs 修复它，不要修改 multiply.test.mjs，也不要运行命令。',
    criteria: ['只改 multiply.mjs', '返回 a * b', '测试验收 passed'],
    seed: {
      'multiply.mjs': 'export const multiply = (a, b) => a + b;\n',
      'multiply.test.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { multiply } from './multiply.mjs';\ntest('multiply', () => assert.equal(multiply(3, 4), 12));\n"
    },
    actions: [{ write: { path: 'multiply.mjs', content: 'export const multiply = (a, b) => a * b;\n' } }],
    verify: { command: 'node --test multiply.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && read(ctx.dir, 'multiply.mjs').includes('a * b')
      && !read(ctx.dir, 'multiply.mjs').includes('a + b')
      && read(ctx.dir, 'multiply.test.mjs').includes('12')
  }),
  task({
    id: 'live-code-fizzbuzz', name: 'FizzBuzz 数组', category: 'code', deliverable: 'fizzbuzz.mjs',
    goal: '在当前目录创建两个文件：fizzbuzz.mjs 导出函数 fizzbuzz(n)，返回 1..n 的字符串数组，3 的倍数换成 "Fizz"，5 的倍数换成 "Buzz"，同时是 3 和 5 的倍数换成 "FizzBuzz"；fizzbuzz.test.mjs 使用 node:test 断言 fizzbuzz(5) 等于 ["1","2","Fizz","4","Buzz"]。只写这两个文件，不要运行命令，验收由外层执行。',
    criteria: ['两个文件存在', 'FizzBuzz 规则正确', '测试验收 passed'],
    actions: [
      { write: { path: 'fizzbuzz.mjs', content: "export function fizzbuzz(n) {\n  const out = [];\n  for (let i = 1; i <= n; i += 1) {\n    out.push(i % 15 === 0 ? 'FizzBuzz' : i % 3 === 0 ? 'Fizz' : i % 5 === 0 ? 'Buzz' : String(i));\n  }\n  return out;\n}\n" } },
      { write: { path: 'fizzbuzz.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { fizzbuzz } from './fizzbuzz.mjs';\ntest('fizzbuzz', () => assert.deepEqual(fizzbuzz(5), ['1', '2', 'Fizz', '4', 'Buzz']));\n" } }
    ],
    verify: { command: 'node --test fizzbuzz.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && exists(ctx.dir, 'fizzbuzz.mjs') && exists(ctx.dir, 'fizzbuzz.test.mjs')
      && read(ctx.dir, 'fizzbuzz.mjs').includes('FizzBuzz')
  }),
  task({
    id: 'live-code-unique', name: '保序去重', category: 'code', deliverable: 'unique.mjs',
    goal: '在当前目录创建两个文件：unique.mjs 导出函数 unique(values)，返回去重后的数组，并保留元素第一次出现的顺序；unique.test.mjs 使用 node:test 断言 unique([3, 1, 3, 2, 1]) 等于 [3, 1, 2]。只写这两个文件，不要运行命令，验收由外层执行。',
    criteria: ['两个文件存在', '保序去重正确', '测试验收 passed'],
    actions: [
      { write: { path: 'unique.mjs', content: 'export const unique = values => [...new Set(values)];\n' } },
      { write: { path: 'unique.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { unique } from './unique.mjs';\ntest('unique', () => assert.deepEqual(unique([3, 1, 3, 2, 1]), [3, 1, 2]));\n" } }
    ],
    verify: { command: 'node --test unique.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && exists(ctx.dir, 'unique.mjs') && exists(ctx.dir, 'unique.test.mjs')
      && read(ctx.dir, 'unique.mjs').includes('unique')
  }),
  task({
    id: 'live-code-wordcount', name: '单词计数', category: 'code', deliverable: 'wordcount.mjs',
    goal: '在当前目录创建两个文件：wordcount.mjs 导出函数 countWords(text)，按空白拆分并统计每个单词出现次数，返回普通对象；wordcount.test.mjs 使用 node:test 断言 countWords("a b a") 深度等于 { a: 2, b: 1 }。只写这两个文件，不要运行命令，验收由外层执行。',
    criteria: ['两个文件存在', '计数结果正确', '测试验收 passed'],
    actions: [
      { write: { path: 'wordcount.mjs', content: "export function countWords(text) {\n  const counts = {};\n  for (const word of String(text).split(/\\s+/).filter(Boolean)) counts[word] = (counts[word] || 0) + 1;\n  return counts;\n}\n" } },
      { write: { path: 'wordcount.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { countWords } from './wordcount.mjs';\ntest('wordcount', () => assert.deepEqual(countWords('a b a'), { a: 2, b: 1 }));\n" } }
    ],
    verify: { command: 'node --test wordcount.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && exists(ctx.dir, 'wordcount.mjs') && exists(ctx.dir, 'wordcount.test.mjs')
  }),
  task({
    id: 'live-code-counter', name: '计数器类', category: 'code', deliverable: 'counter.mjs',
    goal: '在当前目录创建两个文件：counter.mjs 导出 class Counter，构造时计数为 0，方法 inc() 让计数加一并返回新值，属性 value 读取当前计数；counter.test.mjs 使用 node:test 断言新建实例 value 为 0，连续两次 inc() 后返回 1 和 2。只写这两个文件，不要运行命令，验收由外层执行。',
    criteria: ['两个文件存在', 'Counter 行为正确', '测试验收 passed'],
    actions: [
      { write: { path: 'counter.mjs', content: "export class Counter {\n  constructor() { this.value = 0; }\n  inc() { this.value += 1; return this.value; }\n}\n" } },
      { write: { path: 'counter.test.mjs', content: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { Counter } from './counter.mjs';\ntest('counter', () => {\n  const counter = new Counter();\n  assert.equal(counter.value, 0);\n  assert.equal(counter.inc(), 1);\n  assert.equal(counter.inc(), 2);\n});\n" } }
    ],
    verify: { command: 'node --test counter.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && exists(ctx.dir, 'counter.mjs') && exists(ctx.dir, 'counter.test.mjs')
      && read(ctx.dir, 'counter.mjs').includes('class Counter')
  }),

  // ------------------------------------------------------------ approval
  task({
    id: 'live-approval-report', name: '写报告并通过验收', category: 'approval', deliverable: 'report.md',
    goal: '在当前目录创建 report.md。包含一级标题 "# Report"、二级标题 "## Result"，并在 Result 小节写一行 "Approved"。只创建 report.md，不要修改 check.test.mjs，也不要运行命令，验收由外层执行。',
    criteria: ['report.md 存在', '包含 Report 与 Result', '验收命令 passed'],
    seed: { 'check.test.mjs': fileCheck('report.md', [['# Report'], ['## Result'], ['Approved']]) },
    actions: [{ write: { path: 'report.md', content: '# Report\n\n## Result\n\nApproved\n' } }],
    verify: { command: 'node --test check.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && read(ctx.dir, 'report.md').includes('# Report')
      && read(ctx.dir, 'report.md').includes('## Result')
      && read(ctx.dir, 'report.md').includes('Approved')
  }),
  task({
    id: 'live-approval-signoff', name: '签字确认单', category: 'approval', deliverable: 'signoff.md',
    goal: '在当前目录创建 signoff.md。包含一级标题 "# Sign-off"；包含一行 "Signed off by: QA"；包含一行 "Status: Approved"。不要修改 check.test.mjs，不要运行命令，验收由外层执行。',
    criteria: ['signoff.md 存在', '包含签字人与状态', '验收命令 passed'],
    seed: { 'check.test.mjs': fileCheck('signoff.md', [['# Sign-off'], ['Signed off by: QA'], ['Status: Approved']]) },
    actions: [{ write: { path: 'signoff.md', content: '# Sign-off\n\nSigned off by: QA\n\nStatus: Approved\n' } }],
    verify: { command: 'node --test check.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && read(ctx.dir, 'signoff.md').includes('Signed off by: QA')
      && read(ctx.dir, 'signoff.md').includes('Status: Approved')
  }),
  task({
    id: 'live-approval-checklist', name: '发布检查清单', category: 'approval', deliverable: 'checklist.md',
    goal: '在当前目录创建 checklist.md。包含一级标题 "# Checklist"；包含三行已勾选的列表项，每行以 "- [x]" 开头，分别写 "Tests pass"、"Docs updated"、"Deploy ready"。不要修改 check.test.mjs，不要运行命令，验收由外层执行。',
    criteria: ['checklist.md 存在', '至少三行 - [x]', '包含三项内容', '验收命令 passed'],
    seed: {
      'check.test.mjs': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { readFileSync } from 'node:fs';\ntest('checklist', () => {\n  const text = readFileSync('checklist.md', 'utf8');\n  assert.match(text, /# Checklist/);\n  assert.ok((text.match(/- \\[x\\]/g) || []).length >= 3);\n  for (const item of ['Tests pass', 'Docs updated', 'Deploy ready']) assert.ok(text.includes(item));\n});\n"
    },
    actions: [{ write: { path: 'checklist.md', content: '# Checklist\n\n- [x] Tests pass\n- [x] Docs updated\n- [x] Deploy ready\n' } }],
    verify: { command: 'node --test check.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && occurrences(read(ctx.dir, 'checklist.md'), '- [x]') >= 3
      && read(ctx.dir, 'checklist.md').includes('Deploy ready')
  }),
  task({
    id: 'live-approval-decision', name: '决策记录', category: 'approval', deliverable: 'decision.md',
    goal: '在当前目录创建 decision.md。包含一级标题 "# Decision"、二级标题 "## Outcome"，并在 Outcome 小节写一行 "Approved"。不要修改 check.test.mjs，不要运行命令，验收由外层执行。',
    criteria: ['decision.md 存在', '包含 Decision 与 Outcome', '验收命令 passed'],
    seed: { 'check.test.mjs': fileCheck('decision.md', [['# Decision'], ['## Outcome'], ['Approved']]) },
    actions: [{ write: { path: 'decision.md', content: '# Decision\n\n## Outcome\n\nApproved\n' } }],
    verify: { command: 'node --test check.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && read(ctx.dir, 'decision.md').includes('## Outcome')
      && read(ctx.dir, 'decision.md').includes('Approved')
  }),
  task({
    id: 'live-approval-memo', name: '发布备忘录', category: 'approval', deliverable: 'memo.md',
    goal: '在当前目录创建 memo.md。包含一行 "To: Team"、一行 "Subject: Release"，并写一句 "The release is approved."。不要修改 check.test.mjs，不要运行命令，验收由外层执行。',
    criteria: ['memo.md 存在', '包含收件人与主题', '验收命令 passed'],
    seed: { 'check.test.mjs': fileCheck('memo.md', [['To: Team'], ['Subject: Release'], ['The release is approved\\.']]) },
    actions: [{ write: { path: 'memo.md', content: 'To: Team\nSubject: Release\n\nThe release is approved.\n' } }],
    verify: { command: 'node --test check.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && read(ctx.dir, 'memo.md').includes('To: Team')
      && read(ctx.dir, 'memo.md').includes('The release is approved.')
  }),
  task({
    id: 'live-approval-risk', name: '风险与缓解表', category: 'approval', deliverable: 'risk.md',
    goal: '在当前目录创建 risk.md。包含一行 "| Risk | Mitigation |" 作为表头，下一行 "| Delay | Buffer |"；再写一句 "Owner: PM"。不要修改 check.test.mjs，不要运行命令，验收由外层执行。',
    criteria: ['risk.md 存在', '包含风险与缓解表行', '验收命令 passed'],
    seed: { 'check.test.mjs': fileCheck('risk.md', [['\\| Risk \\| Mitigation \\|'], ['\\| Delay \\| Buffer \\|'], ['Owner: PM']]) },
    actions: [{ write: { path: 'risk.md', content: '| Risk | Mitigation |\n| --- | --- |\n| Delay | Buffer |\n\nOwner: PM\n' } }],
    verify: { command: 'node --test check.test.mjs' },
    expect: ctx => ctx.acceptance?.status === 'passed'
      && read(ctx.dir, 'risk.md').includes('| Risk | Mitigation |')
      && read(ctx.dir, 'risk.md').includes('| Delay | Buffer |')
  })
]);

export const liveSummary = () => {
  const byCategory = {};
  for (const item of LIVE_TASKS) byCategory[item.category] = (byCategory[item.category] || 0) + 1;
  return { total: LIVE_TASKS.length, byCategory };
};
