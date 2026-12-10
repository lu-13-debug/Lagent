import test from 'node:test';
import assert from 'node:assert/strict';
import {
  hostAllowed,
  listMcpConfig,
  mcpChangeRequiresConfirmation,
  mcpConfigHash,
  normalizeNetworkAllowlist,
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

test('网络白名单归一化：去端口、大小写与通配写法，拒绝非法项', () => {
  assert.deepEqual(
    normalizeNetworkAllowlist([' API.Example.com:443 ', '*.example.com', '.example.com', 'https://api.foo.dev/path?x=1', 'localhost', 'bad host', '*', 42]),
    ['api.example.com', '.example.com', 'api.foo.dev', 'localhost']
  );
});

test('网络白名单匹配：精确 host、子域后缀与端口/大小写', () => {
  assert.equal(hostAllowed('api.example.com', ['api.example.com']), true);
  assert.equal(hostAllowed('API.Example.com:443', ['api.example.com']), true);
  assert.equal(hostAllowed('api.example.com', ['.example.com']), true);
  assert.equal(hostAllowed('a.b.example.com', ['.example.com']), true);
  assert.equal(hostAllowed('example.com', ['.example.com']), false, '后缀通配只匹配子域');
  assert.equal(hostAllowed('evil.example.com', ['api.example.com']), false);
  assert.equal(hostAllowed('api.example.com', []), false, '空白名单默认拒绝');
  assert.equal(hostAllowed('[::1]', []), false);
  assert.equal(hostAllowed('api.example.com', ['*.Example.COM']), true);
});

test('网络白名单写入哈希与公开视图；旧行补空名单不触发确认', () => {
  const base = { command: 'npx', args: ['a'], toolsMode: 'all' };
  assert.notEqual(mcpConfigHash(base), mcpConfigHash({ ...base, networkAllowlist: ['api.example.com'] }));
  assert.equal(
    mcpConfigHash({ ...base, networkAllowlist: ['API.example.com:443'] }),
    mcpConfigHash({ ...base, networkAllowlist: ['api.example.com'] })
  );
  assert.deepEqual(publicMcpServer({ ...base, id: 'fs', name: 'fs', networkAllowlist: ['*.Example.com'] }).networkAllowlist, ['.example.com']);

  // 升级前保存的行没有 networkAllowlist：补空数组不算变化，新增名单才要求确认。
  const legacyToolsMode = { id: 'fs', command: 'npx', toolsMode: 'all' };
  assert.equal(mcpChangeRequiresConfirmation(legacyToolsMode, { ...legacyToolsMode, networkAllowlist: [] }), false);
  assert.equal(mcpChangeRequiresConfirmation(legacyToolsMode, { ...legacyToolsMode, networkAllowlist: ['api.example.com'] }), true);

  const legacy = { id: 'fs', command: 'npx' };
  assert.equal(mcpChangeRequiresConfirmation(legacy, { ...legacy, toolsMode: 'all', networkAllowlist: [] }), false);
  assert.equal(mcpChangeRequiresConfirmation(legacy, { ...legacy, toolsMode: 'all', networkAllowlist: ['api.example.com'] }), true);

  const current = { ...legacyToolsMode, networkAllowlist: ['api.example.com'], configHash: mcpConfigHash({ ...legacyToolsMode, networkAllowlist: ['api.example.com'] }) };
  assert.equal(mcpChangeRequiresConfirmation(current, { ...current, networkAllowlist: ['api.example.com'] }), false);
  assert.equal(mcpChangeRequiresConfirmation(current, { ...current, networkAllowlist: ['other.example.com'] }), true);
  assert.equal(mcpChangeRequiresConfirmation(current, { ...current, networkAllowlist: ['other.example.com'] }, true), false);
});
