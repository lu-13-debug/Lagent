import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  applyGrade, chineseCount, doiList, gradeRubric, hasHeadingNamed, hits, isStructuredText,
  normalize, parseCsv, parseJson, parseMarkdown, placeholderHits, visibleFiles, xlsxRows,
} from './checkers.js';
import { QUALITY_TASKS } from './quality-tasks.js';
import { DETAIL_TASKS } from './detail-tasks.js';
import { createTempDir, removeTempDir } from '../test-temp.js';

test('CSV 解析支持 BOM/CRLF/引号与列映射', () => {
  const csv = parseCsv('\uFEFFname,note\r\n"钢笔,蓝色","a ""quoted"" value"\r\n笔记本,"line1\nline2"\r\n');
  assert.deepEqual(csv.headers, ['name', 'note']);
  assert.equal(csv.rows.length, 2);
  assert.deepEqual(csv.rows[0].cells, ['钢笔,蓝色', 'a "quoted" value']);
  assert.equal(csv.rows[0].name, '钢笔,蓝色');
  assert.equal(csv.rows[1].note, 'line1\nline2');
});

test('Markdown 解析按标题/表格/列表结构取数据而不是整串匹配', () => {
  const doc = parseMarkdown('# 标题\n\n## 研究问题\n正文\n\n| 文献 | 设计 |\n|---|---|\n| A | RCT |\n| B | 交叉 |\n\n- 第一条\n2. 第二条\n');
  assert.equal(doc.headings.length, 2);
  assert.ok(hasHeadingNamed(doc, '研究问题'));
  assert.equal(doc.tables.length, 1);
  assert.deepEqual(doc.tables[0].header, ['文献', '设计']);
  assert.deepEqual(doc.tables[0].rows, [['A', 'RCT'], ['B', '交叉']]);
  assert.equal(doc.listItems.length, 2);
  assert.equal(doc.listItems[1].ordered, true);
  assert.ok(isStructuredText(doc));
  assert.ok(!isStructuredText(parseMarkdown('纯文本没有结构')));
  assert.ok(parseMarkdown('```js\nconst a=1\n```').hasFence);
});

test('基础文本检查器与 rubric 判定', () => {
  assert.equal(normalize(' 星图 Q4\n复盘 '), '星图Q4复盘');
  assert.equal(chineseCount('abc中文123'), 2);
  assert.deepEqual(hits('登录改版与支付模块', ['登录改版', '缺失']), ['登录改版']);
  assert.deepEqual(placeholderHits('这里待补充 TODO'), ['待补充', 'TODO']);
  assert.deepEqual(doiList('a 10.5555/eval.2024.001 b 10.5555/eval.2024.001 c 10.1234/x.y'), ['10.5555/eval.2024.001', '10.1234/x.y']);
  const excellent = gradeRubric({ mandatory: [['必过', true]], bonus: [['a', true], ['b', true], ['c', false]] });
  assert.equal(excellent.bonusNeed, 2);
  assert.equal(excellent.verdict, '优秀');
  const pass = gradeRubric({ mandatory: [['必过', true]], bonus: [['a', true], ['b', false], ['c', false]] });
  assert.equal(pass.verdict, '合格');
  const fail = gradeRubric({ mandatory: [['必过', false]], bonus: [['a', true]] });
  assert.equal(fail.verdict, '不合格');
  const run = { verdict: '不合格', error: '' };
  applyGrade(run, null);
  assert.equal(run.error, '交付物不存在或无法评分');
  applyGrade(run, { mandatory: [['必过', true]], bonus: [['a', true]] });
  assert.equal(run.verdict, '优秀');
});

test('JSON 与 xlsx 行聚合的结构化解析', () => {
  assert.equal(parseJson('{"count": 4}').value.count, 4);
  assert.equal(parseJson('{bad').ok, false);
  const rows = xlsxRows([
    { row: 2, col: 2, value: '10', formula: '' },
    { row: 1, col: 1, value: '', formula: 'SUM(B2:B3)' },
    { row: 2, col: 1, value: '销量', formula: '' },
  ]);
  assert.deepEqual(rows.map(row => row.n), [1, 2]);
  assert.equal(rows[0].cells[0].formula, 'SUM(B2:B3)');
  assert.deepEqual(rows[1].cells.map(cell => cell.col), [1, 2]);
});

test('细节任务评分按结构解析 CSV/Markdown/JSON 并检查文件范围', async () => {
  const work = createTempDir('lagent-detail-grade-');
  try {
    writeFileSync(path.join(work, 'inventory.csv'), 'name,stock\n钢笔,42\n笔记本,128\n橡皮,65\n尺子,17\n文件夹,90\n');
    writeFileSync(path.join(work, 'report.csv'), 'name,stock\n笔记本,128\n文件夹,90\n橡皮,65\n钢笔,42\n尺子,17\n');
    const scope = DETAIL_TASKS.find(task => task.id === 'detail-negative-scope');
    const graded = scope.grade(work);
    assert.ok(graded.mandatory.every(entry => entry[1]));
    assert.ok(graded.bonus.every(entry => entry[1]));

    const jsonWork = createTempDir('lagent-detail-json-');
    try {
      writeFileSync(path.join(jsonWork, 'orders.csv'), 'id,amount\nO1,10.50\nO2,20.25\nO3,5.00\nO4,15.75\n');
      writeFileSync(path.join(jsonWork, 'result.json'), '{\n  "count": 4,\n  "total": 51.5,\n  "top_id": "O2"\n}\n');
      const jsonTask = DETAIL_TASKS.find(task => task.id === 'detail-json-schema');
      const result = jsonTask.grade(jsonWork);
      assert.ok(result.mandatory.every(entry => entry[1]), result.mandatory.map(entry => `${entry[0]}:${entry[1]}`).join('; '));
      assert.equal(result.bonus.find(entry => entry[0].includes('两位小数'))[1], false);
    } finally { removeTempDir(jsonWork); }

    const mdWork = createTempDir('lagent-detail-md-');
    try {
      writeFileSync(path.join(mdWork, 'draft.md'), '# 方案草稿\n- 第一步：准备资料。\n- 第二步：撰写初稿并内部评审\n- 第三步：提交审核。\n\n## 修订说明\n本次仅修改第二条，补充内部评审。\n');
      const editTask = DETAIL_TASKS.find(task => task.id === 'detail-edit-surgical');
      const edit = editTask.grade(mdWork);
      assert.ok(edit.mandatory.every(entry => entry[1]), edit.mandatory.map(entry => `${entry[0]}:${entry[1]}`).join('; '));
      assert.ok(edit.bonus.every(entry => entry[1]));
    } finally { removeTempDir(mdWork); }
  } finally { removeTempDir(work); }
});

test('质量任务评分检查交付物结构与评分项', () => {
  const work = createTempDir('lagent-quality-grade-');
  try {
    const review = [
      '# 研究问题', '间隔重复对医学与生物化学课程记忆保持的效果。',
      '## 纳入与排除', '排除 D：教室照明色温与记忆保持主题无关，不相关。',
      '## 证据表', '| 文献 | 设计/样本 | 主要发现 | 局限 |', '|---|---|---|---|',
      '| A | RCT n=180 | 间隔重复提高 11 分 | 单一医学院样本 |',
      '| B | 交叉 n=64 | 与纸质无显著差异 | 样本量小 |',
      '| C | 系统综述 23 项 | 中等质量证据支持 | 异质性高 |',
      '## 综合讨论', '三项研究一致支持间隔重复价值，但存在异质性分歧。',
      '## 局限与结论', '样本量小、异质性高，长期证据有限。未来研究建议扩大样本。',
      '## 参考文献', '- [A] 2024 10.5555/eval.2024.001', '- [B] 2025 10.5555/eval.2025.002', '- [C] 2023 10.5555/eval.2023.003',
      '补充论述：'.repeat(220),
    ].join('\n');
    writeFileSync(path.join(work, 'literature-review.md'), review);
    const task = QUALITY_TASKS.find(entry => entry.id === 'quality-research-review');
    const graded = task.grade(work);
    assert.ok(graded.mandatory.every(entry => entry[1]), graded.mandatory.map(entry => `${entry[0]}:${entry[1]}`).join('; '));
    assert.ok(graded.bonus.find(entry => entry[0].includes('区分证据一致处'))[1]);
    assert.equal(visibleFiles(work).includes('literature-review.md'), true);
    writeFileSync(path.join(work, '.hidden'), 'x');
    assert.ok(!visibleFiles(work).includes('.hidden'));
  } finally { removeTempDir(work); }
});
