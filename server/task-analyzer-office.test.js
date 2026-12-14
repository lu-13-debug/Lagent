import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTask } from './work/task-analyzer.js';

// 30 条固定样例，不调用模型、不联网；改坏分类或交付物时会直接失败。
const CODE = [
  ['修复登录接口 500 报错', 'code', 'patch', 'write-local'],
  ['给设置页新增一个开关组件', 'code', 'patch', 'write-local'],
  ['重构数据库连接池', 'code', 'patch', 'write-local'],
  ['实现一个导出 CSV 的脚本', 'code', 'patch', 'write-local'],
  ['补上前端页面的单测', 'code', 'patch', 'write-local'],
  ['排查构建失败并修复', 'code', 'patch', 'write-local'],
  ['新增一个后端 API 路由', 'code', 'patch', 'write-local'],
  ['优化搜索函数的性能', 'code', 'patch', 'write-local'],
  ['实现网页登录页面', 'code', 'web', 'write-local'],
  ['写一个定时清理脚本', 'code', 'patch', 'write-local']
];
const OFFICE = [
  ['整理本周周报', 'office', 'docx', 'write-local'],
  ['做一份 12 页的产品汇报 PPT', 'office', 'pptx', 'write-local'],
  ['把销售数据整理成表格', 'office', 'xlsx', 'write-local'],
  ['整理会议纪要并发给团队', 'office', 'docx', 'external-send'],
  ['写一份竞品调研报告', 'office', 'docx', 'write-local'],
  ['制作季度演示文稿', 'office', 'pptx', 'write-local'],
  ['把 Excel 汇总表更新一下', 'office', 'xlsx', 'write-local'],
  ['起草一封客户邮件', 'office', 'message', 'write-local'],
  ['做一份产品说明文档', 'office', 'docx', 'write-local'],
  ['生成 PDF 版本的操作手册', 'office', 'pdf', 'write-local']
];
const MIXED = [
  ['改完登录接口后写一份发布说明', 'mixed', 'docx', 'write-local'],
  ['实现导出功能，并整理使用文档', 'mixed', 'docx', 'write-local'],
  ['修复统计接口后更新周报', 'mixed', 'docx', 'write-local'],
  ['新增 API 并补一份接口说明文档', 'mixed', 'docx', 'write-local'],
  ['重构导出脚本，再做一份结果表格', 'mixed', 'xlsx', 'write-local'],
  ['实现报表页面并生成汇报 PPT', 'mixed', 'pptx', 'write-local'],
  ['修 bug 后写会议纪要', 'mixed', 'docx', 'write-local'],
  ['开发数据接口并整理 Excel 汇总', 'mixed', 'xlsx', 'write-local'],
  ['实现邮件模板功能并起草邮件', 'mixed', 'message', 'write-local'],
  ['更新前端页面并写一份说明文档', 'mixed', 'docx', 'write-local']
];

test('任务分析：30 条代码 / 办公 / 混合样例稳定分类', () => {
  for (const [goal, domain, deliverable, risk] of [...CODE, ...OFFICE, ...MIXED]) {
    const analysis = analyzeTask({ goal, executors: ['claude-code', 'model'] });
    assert.equal(analysis.domain, domain, goal);
    assert.equal(analysis.deliverable, deliverable, goal);
    assert.equal(analysis.risk, risk, goal);
    assert.ok(analysis.confidence >= 0.25 && analysis.confidence <= 0.95, goal);
  }
});

test('任务分析：模糊任务低置信度并给出提问，而不是硬猜', () => {
  const analysis = analyzeTask({ goal: '帮我弄一下那个东西', executors: ['claude-code'] });
  assert.ok(analysis.confidence < 0.55);
  assert.ok(typeof analysis.ask === 'string' && analysis.ask.length > 0);
  assert.equal(analysis.deliverable, 'plan');
});

test('任务分析：外部发送与破坏性操作的风险等级更高', () => {
  assert.equal(analyzeTask({ goal: '把报告发送给客户', executors: [] }).risk, 'external-send');
  assert.equal(analyzeTask({ goal: '删除旧数据表', executors: [] }).risk, 'destructive');
});

test('任务分析：保留旧的 category / needs / steps 字段', () => {
  const analysis = analyzeTask({ goal: '实现一个新的设置页', executors: ['claude-code'] });
  assert.equal(typeof analysis.category, 'string');
  assert.ok(Array.isArray(analysis.needs));
  assert.ok(Array.isArray(analysis.steps));
  assert.ok(analysis.requiredCapabilities.includes('writes'));
});
