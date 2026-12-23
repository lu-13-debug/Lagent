import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePlanGoal } from './plan-goal.ts';

test('短目标保持原文，不拆分段', () => {
  const parsed = parsePlanGoal('修复 CI 失败');
  assert.equal(parsed.long, false);
  assert.equal(parsed.title, '修复 CI 失败');
  assert.deepEqual(parsed.sections, []);
});

test('长目标按标签与编号拆成可读分段，标题取需求句而不是整段原文', () => {
  const goal = '项目：D:\\stock-dashboard（本地行情看板）。需求：把首页改成分时图 + 自选列表，并修复移动端溢出。实现建议：先重构数据层，再改 UI。多 Agent 分工：1）codex 负责后端接口；2）claude-code 负责前端页面；3）Lagent 负责验收。约束：不能新增依赖；必须保留旧接口。';
  const parsed = parsePlanGoal(goal);
  assert.equal(parsed.long, true);
  assert.equal(parsed.title, '把首页改成分时图 + 自选列表，并修复移动端溢出');
  assert.deepEqual(parsed.sections.map(section => section.label), ['项目', '需求', '实现建议', '多 Agent 分工', '约束']);
  const split = parsed.sections.find(section => section.label === '多 Agent 分工');
  assert.equal(split.list, true);
  assert.deepEqual(split.items, ['codex 负责后端接口', 'claude-code 负责前端页面', 'Lagent 负责验收。']);
});

test('方括号标题、换行与列表项也能分段', () => {
  const goal = [
    '【目标】上线新的设置页',
    '【约束】',
    '- 不新增依赖',
    '- 保留旧接口',
    '【验收】',
    '1. 单测通过',
    '2. 页面不横向滚动'
  ].join('\n');
  const parsed = parsePlanGoal(goal);
  assert.equal(parsed.long, true);
  assert.equal(parsed.title, '上线新的设置页');
  assert.deepEqual(parsed.sections.map(section => section.label), ['目标', '约束', '验收']);
  assert.deepEqual(parsed.sections[1].items, ['不新增依赖', '保留旧接口']);
  assert.deepEqual(parsed.sections[2].items, ['单测通过', '页面不横向滚动']);
});
