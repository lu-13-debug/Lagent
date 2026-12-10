import test from 'node:test';
import assert from 'node:assert/strict';

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.js';
import { normalizeMcpServers } from './work/mcp-client.js';
import { createToolRegistry } from './work/tool-registry.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fixture(t) {
  const dir = createTempDir('lagent-mcp-routes-');
  const app = createApp({ dataDir: dir, cloud: true, workEnabled: true, serveStatic: false });
  t.after(() => {
    app.locals.close();
    removeTempDir(dir);
  });
  return { app, store: app.locals.store, dir };
}

async function callRoute(app, path, { method = 'GET', params = {}, body } = {}) {
  let status = 200;
  let payload;
  const res = {
    status(code) { status = code; return this; },
    json(value) { payload = value; return this; },
    set() { return this; },
  };
  const layer = app.router.stack.find(item => item.route?.path === path && item.route.methods?.[method.toLowerCase()]);
  assert.ok(layer, `找不到路由 ${method} ${path}`);
  await layer.route.stack[0].handle({ params, body, method }, res);
  return { status, body: payload };
}

test('保存 MCP 服务器时工具白名单落库，启停状态不丢', async t => {
  const { app, store } = fixture(t);
  const response = await callRoute(app, '/api/work/mcp/servers', {
    method: 'POST',
    body: {
      name: 'calc',
      command: process.execPath,
      args: ['server.cjs'],
      tools: ['add', 'subtract'],
      enabled: false,
    },
  });
  assert.equal(response.status, 201);
  assert.equal(response.body.server.enabled, false);
  const rows = store.config('mcp-servers-v1:local');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].tools, ['add', 'subtract']);
  assert.equal(rows[0].enabled, false);
  const registry = createToolRegistry({ store, listMcpServers: () => store.config('mcp-servers-v1:local') });
  assert.deepEqual(registry.list({ source: 'mcp' }).map(tool => tool.id).sort(), ['mcp:calc:add', 'mcp:calc:subtract']);
});

test('旧配置改命令先要求确认，确认后保存并保留工具与启停状态', async t => {
  const { app, store } = fixture(t);
  store.config('mcp-servers-v1:local', [{
    id: 'calc',
    name: 'calc',
    command: process.execPath,
    args: ['old.cjs'],
    enabled: false,
    tools: ['add'],
  }]);
  const body = {
    name: 'calc',
    command: process.execPath,
    args: ['new.cjs'],
    tools: ['add', 'subtract'],
    enabled: false,
  };

  const first = await callRoute(app, '/api/work/mcp/servers', { method: 'POST', body });
  assert.equal(first.status, 409);
  assert.equal(first.body.code, 'MCP_CONFIG_CHANGED');
  assert.deepEqual(store.config('mcp-servers-v1:local')[0].args, ['old.cjs'], '未确认时不能改库');

  const second = await callRoute(app, '/api/work/mcp/servers', { method: 'POST', body: { ...body, confirmChange: true } });
  assert.equal(second.status, 201);
  const [row] = store.config('mcp-servers-v1:local');
  assert.deepEqual(row.args, ['new.cjs']);
  assert.deepEqual(row.tools, ['add', 'subtract']);
  assert.equal(row.enabled, false);
});

test('新保存总是写明工具范围；禁用后注册表不再列出工具', async t => {
  const { app, store } = fixture(t);
  const all = await callRoute(app, '/api/work/mcp/servers', {
    method: 'POST',
    body: { name: 'calc', command: process.execPath, args: ['server.cjs'] },
  });
  assert.equal(all.status, 201);
  assert.equal(all.body.server.toolsMode, 'all');
  assert.equal(store.config('mcp-servers-v1:local')[0].toolsMode, 'all');

  const none = await callRoute(app, '/api/work/mcp/servers', {
    method: 'POST',
    body: { name: 'calc', command: process.execPath, args: ['server.cjs'], toolsMode: 'none', tools: ['add'], confirmChange: true },
  });
  assert.equal(none.status, 201);
  assert.equal(none.body.server.toolsMode, 'none');
  const registry = createToolRegistry({ store, listMcpServers: () => store.config('mcp-servers-v1:local') });
  assert.deepEqual(registry.list({ source: 'mcp' }), [], '禁用范围的服务器不应再出现在工具清单里');
});

test('旧配置补写同义工具范围不触发确认，真正改变范围才要求确认', async t => {
  const { app, store, dir } = fixture(t);
  // 模拟升级前落库的行：没有 toolsMode，但 env/cwd 已经是运行时会补上的值。
  const [normalized] = normalizeMcpServers([{ name: 'calc', command: process.execPath, args: ['server.cjs'], tools: ['add'], enabled: true }], { workspace: dir, env: process.env });
  const { toolsMode: _mode, ...legacy } = normalized;
  store.config('mcp-servers-v1:local', [legacy]);
  const body = { name: 'calc', command: process.execPath, args: ['server.cjs'], tools: ['add'], env: {}, enabled: true };

  // 旧配置没有 toolsMode，有白名单即等价于 list；补写显式值不应被当成配置变更。
  const upgraded = await callRoute(app, '/api/work/mcp/servers', { method: 'POST', body });
  assert.equal(upgraded.status, 201);
  assert.equal(store.config('mcp-servers-v1:local')[0].toolsMode, 'list');

  const widened = await callRoute(app, '/api/work/mcp/servers', { method: 'POST', body: { ...body, toolsMode: 'all' } });
  assert.equal(widened.status, 409);
  assert.equal(widened.body.code, 'MCP_CONFIG_CHANGED');
  assert.equal(store.config('mcp-servers-v1:local')[0].toolsMode, 'list');

  const confirmed = await callRoute(app, '/api/work/mcp/servers', { method: 'POST', body: { ...body, toolsMode: 'all', confirmChange: true } });
  assert.equal(confirmed.status, 201);
  assert.equal(store.config('mcp-servers-v1:local')[0].toolsMode, 'all');
});

test('同名编辑插件来源的 MCP 服务器保留 pluginId 与来源标记', async t => {
  const { app, store } = fixture(t);
  store.config('mcp-servers-v1:local', [{
    id: 'calc',
    name: 'calc',
    command: process.execPath,
    args: ['old.cjs'],
    enabled: false,
    tools: ['add'],
    pluginId: 'demo-plugin',
    pluginName: '演示插件',
  }]);

  const response = await callRoute(app, '/api/work/mcp/servers', {
    method: 'POST',
    body: {
      name: 'calc',
      command: process.execPath,
      args: ['new.cjs'],
      tools: ['add', 'subtract'],
      enabled: false,
      confirmChange: true,
    },
  });
  assert.equal(response.status, 201);
  assert.equal(response.body.server.pluginId, 'demo-plugin');
  assert.equal(response.body.server.source, 'plugin');
  const [row] = store.config('mcp-servers-v1:local');
  assert.equal(row.pluginId, 'demo-plugin');
  assert.equal(row.pluginName, '演示插件');
  assert.deepEqual(row.args, ['new.cjs']);
  assert.deepEqual(row.tools, ['add', 'subtract']);
  assert.equal(row.enabled, false);
});

test('保存网络白名单：归一化落库，修改名单需要确认并更新哈希', async t => {
  const { app, store } = fixture(t);
  const first = await callRoute(app, '/api/work/mcp/servers', {
    method: 'POST',
    body: {
      name: 'calc',
      command: process.execPath,
      args: ['server.cjs'],
      networkAllowlist: [' *.Example.com:443 ', 'api.example.com', 'bad host'],
    },
  });
  assert.equal(first.status, 201);
  assert.deepEqual(first.body.server.networkAllowlist, ['.example.com', 'api.example.com']);
  const rows = store.config('mcp-servers-v1:local');
  assert.deepEqual(rows[0].networkAllowlist, ['.example.com', 'api.example.com']);
  const firstHash = rows[0].configHash;

  const changed = await callRoute(app, '/api/work/mcp/servers', {
    method: 'POST',
    body: { name: 'calc', command: process.execPath, args: ['server.cjs'], networkAllowlist: ['other.example.com'] },
  });
  assert.equal(changed.status, 409);
  assert.equal(changed.body.code, 'MCP_CONFIG_CHANGED');

  const confirmed = await callRoute(app, '/api/work/mcp/servers', {
    method: 'POST',
    body: { name: 'calc', command: process.execPath, args: ['server.cjs'], networkAllowlist: ['other.example.com'], confirmChange: true },
  });
  assert.equal(confirmed.status, 201);
  assert.deepEqual(confirmed.body.server.networkAllowlist, ['other.example.com']);
  assert.notEqual(store.config('mcp-servers-v1:local')[0].configHash, firstHash);
});

test('旧配置补写空网络白名单不触发确认', async t => {
  const { app, store, dir } = fixture(t);
  // 升级前保存的行：有 toolsMode 与运行时补上的 env/cwd，没有 networkAllowlist。
  const [normalized] = normalizeMcpServers([{ name: 'calc', command: process.execPath, args: ['server.cjs'], toolsMode: 'all', enabled: true }], { workspace: dir, env: process.env });
  const { networkAllowlist: _list, ...legacy } = normalized;
  store.config('mcp-servers-v1:local', [legacy]);
  const response = await callRoute(app, '/api/work/mcp/servers', {
    method: 'POST',
    body: { name: 'calc', command: process.execPath, args: ['server.cjs'], toolsMode: 'all', env: {}, enabled: true },
  });
  assert.equal(response.status, 201);
  assert.deepEqual(response.body.server.networkAllowlist, []);
});
