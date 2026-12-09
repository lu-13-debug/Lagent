import test from 'node:test';
import assert from 'node:assert/strict';
import {
  listMcpConfig,
  mcpChangeRequiresConfirmation,
  mcpConfigHash,
  publicMcpServer,
  saveMcpConfig
} from './work/mcp-config.js';

function memoryStore() {
  const configs = new Map();
  return {
    config(key, value) {
      if (value === undefined) return configs.get(key);
      configs.set(key, structuredClone(value));
      return value;
    }
  };
}

test('配置哈希对命令、参数与环境变量变化敏感，对键顺序不敏感', () => {
  const base = { command: 'npx', args: ['-y', 'server'], env: { B: '2', A: '1' } };
  assert.equal(mcpConfigHash(base), mcpConfigHash({ ...base, env: { A: '1', B: '2' } }));
  assert.notEqual(mcpConfigHash(base), mcpConfigHash({ ...base, command: 'node' }));
  assert.notEqual(mcpConfigHash(base), mcpConfigHash({ ...base, args: ['-y', 'server', '--extra'] }));
  assert.notEqual(mcpConfigHash(base), mcpConfigHash({ ...base, env: { A: '1', B: '3' } }));
});

test('保存配置时记录哈希，公开视图展示命令、参数与来源', () => {
  const store = memoryStore();
  saveMcpConfig(store, 'local', [{ id: 'fs', name: 'fs', command: 'npx', args: ['-y', 'server'], enabled: true }]);
  const [row] = listMcpConfig(store, 'local');
  assert.equal(row.configHash, mcpConfigHash(row));
  const view = publicMcpServer(row);
  assert.equal(view.command, 'npx');
  assert.deepEqual(view.args, ['-y', 'server']);
  assert.equal(view.source, 'manual');
  assert.equal(publicMcpServer({ ...row, pluginId: 'docs', pluginName: '文档插件' }).source, 'plugin');
  assert.equal('configHash' in view, false, '哈希只落库，不回显给客户端');
});

test('命令或参数变化时必须显式确认，旧配置没有哈希也要补算', () => {
  const existing = { id: 'fs', command: 'npx', args: ['a'], toolsMode: 'all' };
  const same = { id: 'fs', command: 'npx', args: ['a'] };
  const changed = { id: 'fs', command: 'npx', args: ['b'] };
  assert.equal(mcpChangeRequiresConfirmation(existing, same), false);
  assert.equal(mcpChangeRequiresConfirmation(existing, changed), true);
  assert.equal(mcpChangeRequiresConfirmation(existing, changed, true), false);

  const legacy = { id: 'fs', command: 'npx', args: ['a'] };
  assert.equal(mcpChangeRequiresConfirmation(legacy, same), false, '旧配置未变化时直接保存');
  assert.equal(mcpChangeRequiresConfirmation(legacy, changed), true, '旧配置第一次修改也要重新确认');
  assert.equal(mcpChangeRequiresConfirmation(legacy, changed, true), false);
});

test('工具范围写入哈希与公开视图，旧配置按工具列表推断', () => {
  const base = { command: 'npx', args: ['a'], toolsMode: 'all' };
  assert.notEqual(mcpConfigHash(base), mcpConfigHash({ ...base, toolsMode: 'none' }));
  assert.equal(publicMcpServer({ ...base, id: 'fs', name: 'fs' }).toolsMode, 'all');
  assert.equal(publicMcpServer({ id: 'fs', name: 'fs', command: 'npx', tools: ['add'] }).toolsMode, 'list');
  assert.equal(publicMcpServer({ id: 'fs', name: 'fs', command: 'npx' }).toolsMode, 'all');
});

test('旧配置显式补写同义范围不要求确认，放大范围才要求确认', () => {
  const legacy = { id: 'fs', command: 'npx', args: ['a'], tools: ['add'] };
  assert.equal(mcpChangeRequiresConfirmation(legacy, { ...legacy, toolsMode: 'list' }), false);
  assert.equal(mcpChangeRequiresConfirmation(legacy, { ...legacy, toolsMode: 'all' }), true);
  assert.equal(mcpChangeRequiresConfirmation(legacy, { ...legacy, toolsMode: 'none' }), true);
  assert.equal(mcpChangeRequiresConfirmation(legacy, { ...legacy, toolsMode: 'none' }, true), false);
});
