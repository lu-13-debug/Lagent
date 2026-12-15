import test from 'node:test';
import assert from 'node:assert/strict';
import { rankTools, scoreTool, tokenizeToolText, categoryOf } from './work/tool-ranking.js';

const tool = (name, description = '') => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties: {} } } });
const names = rows => rows.map(row => row.function.name);

test('工具 top-k：按任务选中相关 MCP 工具，不相关的尾部工具被排除', () => {
  const tools = [
    ...Array.from({ length: 30 }, (_, index) => tool(`generic_${index}`, `通用工具 ${index}`)),
    tool('db_migrate', '数据库迁移执行器'),
    ...Array.from({ length: 8 }, (_, index) => tool(`misc_${index}`, `杂项 ${index}`)),
    tool('migration_rollback', '数据库迁移失败后的回滚'),
    tool('weather', '查询天气'),
  ];
  const picked = names(rankTools(tools, '数据库迁移失败，需要回滚', { k: 16 }));
  assert.equal(picked.length, 16);
  assert.ok(picked.includes('db_migrate'));
  assert.ok(picked.includes('migration_rollback'));
  assert.ok(!picked.includes('weather'));
});

test('工具 top-k：已经用过的工具即使不含任务词也会保留', () => {
  const tools = Array.from({ length: 40 }, (_, index) => tool(`tool_${index}`, `工具 ${index}`));
  const picked = names(rankTools(tools, '和工具无关的任务', { k: 5, keep: ['tool_39'] }));
  assert.equal(picked.length, 5);
  assert.ok(picked.includes('tool_39'));
});

test('工具 top-k：工具很多时按 MCP 服务器做两级路由', () => {
  const tools = [
    tool('read_file', '读取文件'),
    ...Array.from({ length: 20 }, (_, index) => tool(`mcp__weather__w${index}`, `天气查询 ${index}`)),
    ...Array.from({ length: 20 }, (_, index) => tool(`mcp__chat__c${index}`, `聊天 ${index}`)),
    ...Array.from({ length: 20 }, (_, index) => tool(`mcp__db__d${index}`, `数据库 ${index}`)),
    tool('mcp__db__migrate', '数据库迁移执行器'),
    tool('mcp__db__rollback', '数据库迁移失败后的回滚')
  ];
  assert.equal(categoryOf(tools[0]), 'core');
  assert.equal(categoryOf(tools[1]), 'mcp:weather');
  const picked = names(rankTools(tools, '数据库迁移失败，需要回滚', { k: 16, route: true }));
  assert.equal(picked.length, 16);
  assert.ok(picked.includes('read_file'), 'core 工具始终保留');
  assert.ok(picked.includes('mcp__db__migrate'));
  assert.ok(picked.includes('mcp__db__rollback'));
  assert.ok(!picked.includes('mcp__weather__w0'), '不相关服务器被排除');
});

test('工具 top-k：工具不足 k 个时保持原顺序，中文描述可命中', () => {
  const tools = [tool('mystery', '查询天气与温度'), tool('other', '写入文件')];
  assert.deepEqual(names(rankTools(tools, '天气', { k: 16 })), ['mystery', 'other']);
  assert.ok(scoreTool(tools[0], new Set(tokenizeToolText('天气'))) > 0);
  assert.deepEqual(tokenizeToolText('MCP 天气'), ['mcp', '天气']);
});

test('D2-2 偏好权重：无偏好或工具数不超过 k 时排序完全不变', () => {
  const tools = [
    ...Array.from({ length: 24 }, (_, index) => tool(`mcp__s__tool_${index}`, `通用工具 ${index}`)),
    tool('mcp__a__alpha', '文件整理'),
    tool('mcp__b__beta', '描述里带 alpha 的检索工具')
  ];
  const query = 'alpha';
  const baseline = names(rankTools(tools, query, { k: 4 }));
  assert.deepEqual(names(rankTools(tools, query, { k: 4, preferred: null, usage: null })), baseline);
  assert.deepEqual(names(rankTools(tools, query, { k: 4, preferred: [], usage: {} })), baseline);
  const small = tools.slice(0, 3);
  const original = names(small);
  assert.deepEqual(names(rankTools(small, query, { k: 16, preferred: ['mcp__s__tool_2'], usage: { mcp__s__tool_2: 99 } })), original, '工具不超过 top-k 时不重排');
});

test('D2-2 偏好权重：只加小权重，能提升常用工具但不能压过工具名/描述命中', () => {
  const tools = [
    ...Array.from({ length: 24 }, (_, index) => tool(`mcp__s__tool_${index}`, `通用工具 ${index}`)),
    tool('mcp__a__alpha', '文件整理'),
    tool('mcp__b__beta', '描述里带 alpha 的检索工具')
  ];
  const query = 'alpha';
  const without = names(rankTools(tools, query, { k: 3 }));
  assert.ok(!without.includes('mcp__s__tool_20'));
  const preferred = names(rankTools(tools, query, { k: 3, preferred: ['mcp__s__tool_20'] }));
  assert.ok(preferred.includes('mcp__a__alpha'), '工具名命中保留');
  assert.ok(preferred.includes('mcp__b__beta'), '描述命中保留，偏好不能压过');
  assert.ok(!preferred.includes('mcp__b__beta2'));
  // k=1 时工具名命中必须压过偏好。
  const top1 = names(rankTools(tools, query, { k: 1, preferred: ['mcp__s__tool_20'] }));
  assert.deepEqual(top1, ['mcp__a__alpha']);
  // 偏好可以把零分工具提升进 top-k。
  const lifted = names(rankTools(tools, query, { k: 4, preferred: ['mcp__s__tool_20'] }));
  assert.ok(lifted.includes('mcp__s__tool_20'), '偏好提升常用工具');
  // usage 映射同样只加小权重，并受上限约束。
  const byUsage = names(rankTools(tools, query, { k: 4, usage: { 'mcp__s__tool_21': 500, 'mcp__s__tool_20': 1 } }));
  assert.ok(byUsage.includes('mcp__s__tool_21'));
  assert.deepEqual(names(rankTools(tools, query, { k: 1, usage: { 'mcp__s__tool_21': 500 } })), ['mcp__a__alpha']);
});

test('D2-2 偏好权重：存在偏好时核心工具始终保留', () => {
  const tools = [
    ...Array.from({ length: 20 }, (_, index) => tool(`mcp__s__tool_${index}`, `通用工具 ${index}`)),
    tool('read_file', '读取文件'),
    tool('write_file', '写入文件')
  ];
  const query = '完全无关的任务';
  const without = names(rankTools(tools, query, { k: 3 }));
  assert.ok(!without.includes('read_file'), '无偏好时保持原有排序行为');
  const withPreference = names(rankTools(tools, query, { k: 3, preferred: ['mcp__s__tool_5'] }));
  assert.ok(withPreference.includes('read_file'));
  assert.ok(withPreference.includes('write_file'));
  assert.ok(withPreference.includes('mcp__s__tool_5'));
  assert.equal(withPreference.length, 3);
});
