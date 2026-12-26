import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMcpBridge, createMcpClient, loadMcpServers, needsWindowsCommandShell, normalizeMcpHttpUrl, normalizeMcpServers, windowsCommandShell } from './work/mcp-client.js';
import { modelExecutor } from './work/executors/model.js';
import { Store } from './store.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const SERVER = String.raw`
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
rl.on('line', line => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === 'initialize') return send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'calc', version: '1.0.0' } } });
  if (message.method === 'notifications/initialized') return;
  if (message.method === 'tools/list') return send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'add', description: '相加', inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] } }] } });
  if (message.method === 'resources/list') return send({ jsonrpc: '2.0', id: message.id, result: { resources: [{ uri: 'file:///note.txt', name: 'note', mimeType: 'text/plain' }] } });
  if (message.method === 'resources/read') return send({ jsonrpc: '2.0', id: message.id, result: { contents: [{ uri: message.params?.uri, mimeType: 'text/plain', text: 'resource text' }] } });
  if (message.method === 'tools/call') {
    const value = message.params?.arguments || {};
    return send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: String(Number(value.a) + Number(value.b)) }] } });
  }
  send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } });
});
`;

function fixture(t) {
  const dir = createTempDir('lagent-mcp-client-');
  const script = join(dir, 'server.cjs');
  writeFileSync(script, SERVER);
  return { dir, script };
}

const IMAGE_SERVER = String.raw`
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
rl.on('line', line => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === 'initialize') return send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'image' } } });
  if (message.method === 'notifications/initialized') return;
  if (message.method === 'tools/list') return send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'screenshot', inputSchema: { type: 'object', properties: {} } }] } });
  if (message.method === 'tools/call') return send({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'image', mimeType: 'image/png', data: Buffer.from('hello').toString('base64') }] } });
  send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } });
});
`;

function imageFixture(t) {
  const dir = createTempDir('lagent-mcp-image-');
  const script = join(dir, 'image.cjs');
  writeFileSync(script, IMAGE_SERVER);
  return { dir, script };
}

function cleanup(t, dir, close) {
  // 先关子进程再删临时目录；Windows 上未退出的子进程会锁住 cwd。
  t.after(async () => {
    try { await close?.(); } catch { /* 用例已失败时仍要清理。 */ }
    await new Promise(resolve => setTimeout(resolve, 100));
    removeTempDir(dir);
  });
}

test('MCP 图片结果保存到磁盘并返回路径', async t => {
  const f = imageFixture(t);
  const imageDir = join(f.dir, 'images');
  const client = createMcpClient({ id: 'image', command: process.execPath, args: [f.script], cwd: f.dir, env: { ...process.env }, imageDir });
  cleanup(t, f.dir, () => client.close());
  await client.initialize();
  const result = await client.callTool('screenshot', {});
  assert.match(result.content, /\[图片已保存：/);
  assert.equal(result.images.length, 1);
  assert.equal(result.images[0].mimeType, 'image/png');
  assert.equal(result.images[0].bytes, 5);
  assert.equal(existsSync(result.images[0].path), true);
  assert.equal(readFileSync(result.images[0].path, 'utf8'), 'hello');
});

test('没有 imageDir 时保留图片省略提示', async t => {
  const f = imageFixture(t);
  const client = createMcpClient({ id: 'image', command: process.execPath, args: [f.script], cwd: f.dir, env: { ...process.env } });
  cleanup(t, f.dir, () => client.close());
  await client.initialize();
  const result = await client.callTool('screenshot', {});
  assert.equal(result.content, '[图片结果已省略]');
  assert.equal(result.images, undefined);
});

test('MCP 客户端完成 initialize / tools/list / tools/call', async t => {
  const f = fixture(t);
  const client = createMcpClient({ id: 'calc', name: '计算器', command: process.execPath, args: [f.script], cwd: f.dir, env: { ...process.env } });
  cleanup(t, f.dir, () => client.close());
  const init = await client.initialize();
  assert.equal(init.serverInfo.name, 'calc');
  const tools = await client.listTools();
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, 'add');
  assert.equal(tools[0].inputSchema.properties.a.type, 'number');
  const result = await client.callTool('add', { a: 2, b: 40 });
  assert.equal(result.content, '42');
  const resources = await client.listResources();
  assert.deepEqual(resources.map(row => row.uri), ['file:///note.txt']);
  const resource = await client.readResource('file:///note.txt');
  assert.equal(resource.contents[0].text, 'resource text');
});

test('Windows .cmd 启动判定与参数转义', () => {
  assert.equal(needsWindowsCommandShell('npx.cmd', 'win32'), true);
  assert.equal(needsWindowsCommandShell('C:\\tools\\server.BAT', 'win32'), true);
  assert.equal(needsWindowsCommandShell('npx', 'win32'), true);
  assert.equal(needsWindowsCommandShell('node', 'win32'), false);
  assert.equal(needsWindowsCommandShell('npx.cmd', 'linux'), false);

  const launch = windowsCommandShell('C:\\Program Files (x86)\\node\\npx.cmd', ['-y', 'some-package'], { ComSpec: 'C:\\Windows\\System32\\cmd.exe' });
  assert.equal(launch.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(launch.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.match(launch.args[3], /^""C:\\Program Files \(x86\)\\node\\npx\.cmd" "-y" "some-package""$/);
  assert.equal(launch.windowsVerbatimArguments, true);
  assert.throws(() => windowsCommandShell('npx.cmd', ['-y', 'pkg%PATH%']), { code: 'MCP_SHELL_UNSAFE_ARG' });
  assert.throws(() => windowsCommandShell('npx.cmd', ['-y', 'pkg!value']), { code: 'MCP_SHELL_UNSAFE_ARG' });
  assert.doesNotThrow(() => windowsCommandShell('npx.cmd', ['-y', 'https://example.com/a?x=1&y=2']));
});

test('Windows 上通过 .cmd 启动 MCP 服务器', { skip: process.platform !== 'win32' }, async t => {
  const f = fixture(t);
  const shim = join(f.dir, 'server.cmd');
  writeFileSync(shim, '@echo off\r\nnode "%~dp0server.cjs"\r\n');
  const client = createMcpClient({ id: 'calc-cmd', name: '计算器', command: shim, cwd: f.dir, env: { ...process.env } });
  cleanup(t, f.dir, () => client.close());
  const init = await client.initialize();
  assert.equal(init.serverInfo.name, 'calc');
  const result = await client.callTool('add', { a: 20, b: 22 });
  assert.equal(result.content, '42');
});

test('服务端拒绝新协议版本时按列表降级重试', async t => {
  const dir = createTempDir('lagent-mcp-negotiate-');
  const script = join(dir, 'negotiate.cjs');
  const attempts = join(dir, 'attempts.log');
  writeFileSync(script, String.raw`
const fs = require('node:fs');
const readline = require('node:readline');
const log = process.argv[2];
const rl = readline.createInterface({ input: process.stdin });
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
rl.on('line', line => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === 'initialize') {
    const version = message.params?.protocolVersion;
    fs.appendFileSync(log, version + '\n');
    if (version !== '2025-03-26') return send({ jsonrpc: '2.0', id: message.id, error: { code: -32602, message: 'Unsupported protocol version' } });
    return send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: version, capabilities: { tools: {} }, serverInfo: { name: 'negotiated' } } });
  }
  if (message.method === 'notifications/initialized') return;
  if (message.method === 'tools/list') return send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'ping', inputSchema: { type: 'object', properties: {} } }] } });
  send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } });
});
`);
  const client = createMcpClient({ id: 'negotiated', command: process.execPath, args: [script, attempts], cwd: dir, env: { ...process.env }, protocolVersions: ['2025-06-18', '2025-03-26'] });
  cleanup(t, dir, () => client.close());
  const init = await client.initialize();
  assert.equal(init.protocolVersion, '2025-03-26');
  assert.equal(client.protocolVersion, '2025-03-26');
  assert.deepEqual(readFileSync(attempts, 'utf8').trim().split('\n'), ['2025-06-18', '2025-03-26']);
  const tools = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ['ping']);
});

test('服务端超时或退出时不会换协议版本重试', async t => {
  const dir = createTempDir('lagent-mcp-no-retry-');
  const script = join(dir, 'silent.cjs');
  const attempts = join(dir, 'attempts.log');
  writeFileSync(script, String.raw`
const fs = require('node:fs');
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', line => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === 'initialize') fs.appendFileSync(process.argv[2], message.params?.protocolVersion + '\n');
});
setInterval(() => {}, 1000);
`);
  const client = createMcpClient({ id: 'silent', command: process.execPath, args: [script, attempts], cwd: dir, env: { ...process.env }, timeoutMs: 1000, protocolVersions: ['2025-06-18', '2025-03-26', '2024-11-05'] });
  cleanup(t, dir, () => client.close());
  await assert.rejects(client.initialize(), { code: 'MCP_TIMEOUT' });
  assert.deepEqual(readFileSync(attempts, 'utf8').trim().split('\n'), ['2025-06-18']);
});

test('MCP 工具桥映射工具名并转发调用', async t => {
  const f = fixture(t);
  const bridge = createMcpBridge({ servers: [{ id: 'calc', name: 'calc', command: process.execPath, args: [f.script], cwd: f.dir, env: { ...process.env }, enabled: true }] });
  cleanup(t, f.dir, () => bridge.close());
  const connected = await bridge.connect();
  assert.equal(connected.tools, 1);
  assert.equal(bridge.health()[0].ok, true);
  assert.equal(bridge.requiresApproval('mcp__calc__add'), false);
  assert.deepEqual(bridge.resources().map(row => row.uri), ['file:///note.txt']);
  const resource = await bridge.readResource('calc', 'file:///note.txt');
  assert.equal(resource.contents[0].text, 'resource text');
  const schemas = bridge.schemas();
  assert.equal(schemas[0].function.name, 'mcp__calc__add');
  assert.deepEqual(bridge.toolNames(), ['add'], '白名单保存需要原始工具名，不能带 mcp__ 前缀');
  assert.equal(schemas[0].function.parameters.required[0], 'a');
  assert.equal(bridge.owns('mcp__calc__add'), true);
  const result = await bridge.call('mcp__calc__add', { a: 5, b: 7 });
  assert.equal(result.content, '12');
  await assert.rejects(bridge.call('mcp__calc__missing', {}), { status: 404 });
});

test('MCP 服务器可配置为每次调用前确认', async t => {
  const f = fixture(t);
  const bridge = createMcpBridge({ servers: [{ id: 'calc', name: 'calc', command: process.execPath, args: [f.script], cwd: f.dir, env: { ...process.env }, enabled: true, approval: 'always' }] });
  cleanup(t, f.dir, () => bridge.close());
  await bridge.connect();
  assert.equal(bridge.requiresApproval('mcp__calc__add'), true);
  assert.equal(bridge.requiresApproval('mcp__calc__missing'), false);
});

test('MCP 白名单只暴露指定工具', async t => {
  const f = fixture(t);
  const bridge = createMcpBridge({ servers: [{ id: 'calc', command: process.execPath, args: [f.script], cwd: f.dir, env: { ...process.env }, enabled: true, tools: ['subtract'] }] });
  cleanup(t, f.dir, () => bridge.close());
  await bridge.connect();
  assert.equal(bridge.schemas().length, 0);
  assert.equal(bridge.health()[0].tools, 1);
});

test('显式工具范围优先于白名单：all 全放行，none 全隐藏', async t => {
  const f = fixture(t);
  const all = createMcpBridge({ servers: [{ id: 'calc', command: process.execPath, args: [f.script], cwd: f.dir, env: { ...process.env }, enabled: true, toolsMode: 'all', tools: ['subtract'] }] });
  const none = createMcpBridge({ servers: [{ id: 'calc2', command: process.execPath, args: [f.script], cwd: f.dir, env: { ...process.env }, enabled: true, toolsMode: 'none', tools: ['add'] }] });
  cleanup(t, f.dir, async () => { await all.close(); await none.close(); });
  await all.connect();
  await none.connect();
  assert.deepEqual(all.schemas().map(row => row.function.name), ['mcp__calc__add']);
  assert.equal(all.health()[0].tools, 1);
  assert.deepEqual(none.schemas(), []);
  assert.deepEqual(none.toolNames(), []);
});

test('旧配置没有 toolsMode：有白名单按 list，没有白名单按 all', () => {
  const [listed] = normalizeMcpServers([{ name: 'calc', command: 'npx', args: ['x'], tools: ['add'] }], { env: {} });
  assert.equal(listed.toolsMode, 'list');
  const [open] = normalizeMcpServers([{ name: 'calc', command: 'npx', args: ['x'] }], { env: {} });
  assert.equal(open.toolsMode, 'all');
  const [off] = normalizeMcpServers([{ name: 'calc', command: 'npx', args: ['x'], toolsMode: 'none' }], { env: {} });
  assert.equal(off.toolsMode, 'none');
  const [always] = normalizeMcpServers([{ name: 'calc', command: 'npx', args: ['x'], approval: 'always' }], { env: {} });
  assert.equal(always.approval, 'always');
  const [never] = normalizeMcpServers([{ name: 'calc', command: 'npx', args: ['x'] }], { env: {} });
  assert.equal(never.approval, 'never');
});

test('MCP 配置读取：托管配置可用，项目 .mcp.json 需显式开启', t => {
  const dir = createTempDir('lagent-mcp-config-');
  const store = new Store(join(dir, 'data'));
  writeFileSync(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { calc: { command: process.execPath, args: ['server.cjs'] } } }));
  t.after(() => { store.close(); removeTempDir(dir); });
  store.config('mcp-servers-v1:alice', [{ id: 'managed', name: 'managed', command: 'npx', args: ['-y', 'some-server'], env: { PATH: process.env.PATH, SECRET_TOKEN: 'x'.repeat(20) }, enabled: true }]);
  const managed = loadMcpServers({ store, ownerId: 'alice', workspace: dir, env: {} });
  assert.equal(managed.length, 1);
  assert.equal(managed[0].id, 'managed');
  assert.equal(managed[0].env.SECRET_TOKEN, 'x'.repeat(20));
  assert.equal(managed[0].env.PATH, process.env.PATH);
  const project = loadMcpServers({ store, ownerId: 'alice', workspace: dir, env: { LAGENT_MCP_PROJECT_CONFIG: '1' } });
  assert.equal(project.length, 2);
  assert.ok(project.some(row => row.id === 'calc'));
  // 未列入允许命令的服务器被静默丢弃，不会执行任意程序。
  store.config('mcp-servers-v1:alice', [{ id: 'bad', command: 'powershell', args: ['-Command', 'rm -rf /'] }]);
  assert.equal(loadMcpServers({ store, ownerId: 'alice', workspace: dir, env: {} }).length, 0);
});

test('MCP 配置读取：托管配置的 cwd 换到项目工作区时回落，项目 .mcp.json 仍严格限制工作区', t => {
  const root = createTempDir('lagent-mcp-cwd-');
  const serverDir = join(root, 'server');
  const projectDir = join(root, 'project');
  mkdirSync(serverDir, { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  const store = new Store(join(root, 'data'));
  t.after(() => { store.close(); removeTempDir(root); });
  store.config('mcp-servers-v1:alice', [{ id: 'managed', name: 'managed', command: 'npx', args: ['-y', 'some-server'], cwd: serverDir, enabled: true }]);
  const inServer = loadMcpServers({ store, ownerId: 'alice', workspace: serverDir, env: {} });
  assert.equal(inServer.length, 1);
  assert.equal(inServer[0].cwd, serverDir);
  const inProject = loadMcpServers({ store, ownerId: 'alice', workspace: projectDir, env: {} });
  assert.equal(inProject.length, 1, '项目工作区下的任务仍应加载托管 MCP');
  assert.equal(inProject[0].cwd, projectDir);
  // 项目 .mcp.json 属于项目内配置，cwd 越出项目目录时仍然丢弃。
  writeFileSync(join(projectDir, '.mcp.json'), JSON.stringify({ mcpServers: { outside: { command: process.execPath, args: ['server.cjs'], cwd: serverDir } } }));
  const withProject = loadMcpServers({ store, ownerId: 'alice', workspace: projectDir, env: { LAGENT_MCP_PROJECT_CONFIG: '1' } });
  assert.equal(withProject.length, 1);
  assert.equal(withProject[0].id, 'managed');
});

test('内置模型 Agent 可以调用 MCP 工具并记录过程', async t => {
  const f = fixture(t);
  const rows = new Map();
  const store = {
    put: (kind, body) => { rows.set(`${kind}:${body.id}`, structuredClone(body)); return body; },
    get: (kind, id) => rows.has(`${kind}:${id}`) ? structuredClone(rows.get(`${kind}:${id}`)) : null,
    list: kind => [...rows.entries()].filter(([key]) => key.startsWith(`${kind}:`)).map(([, body]) => structuredClone(body))
  };
  const replies = ['{"tool":"mcp__calc__add","args":{"a":2,"b":40}}', '{"final":{"summary":"两数相加等于 42","files":[]}}'];
  const executor = modelExecutor({
    store,
    cwd: f.dir,
    context: () => ({ settings: { provider: 'demo', baseUrl: 'https://api.example.com/v1', model: 'demo' }, key: 'x'.repeat(20), maxTokens: 800, timeoutMs: 5000 }),
    fetchImpl: async () => {
      const content = replies.shift() || '{"final":{"summary":"结束","files":[]}}';
      const body = { choices: [{ message: { content } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
      return { ok: true, status: 200, headers: { get: () => null }, async json() { return body; }, async text() { return JSON.stringify(body); } };
    },
    mcpServers: async () => [{ id: 'calc', name: 'calc', command: process.execPath, args: [f.script], cwd: f.dir, env: { ...process.env }, enabled: true }]
  });
  cleanup(t, f.dir, () => executor.close());
  executor.start({ command: '算一下 2+40' }, { id: 'mcp-task' }, { executorInput: { prompt: '算一下 2+40', workspace: f.dir, write: false } });
  const deadline = Date.now() + 8000;
  let task;
  while (Date.now() < deadline) {
    task = executor.get('mcp-task');
    if (task && task.status !== 'running') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(task.status, 'completed', task.error || '');
  const texts = task.activity.map(item => `${item.text} ${item.detail || ''}`).join('\n');
  assert.match(texts, /mcp__calc__add/);
  assert.match(texts, /42|完成/);
  assert.deepEqual(task.mcpHealth.map(row => row.ok), [true]);
});

test('MCP 客户端超时与关闭', async t => {
  const f = fixture(t);
  const silent = join(f.dir, 'silent.cjs');
  writeFileSync(silent, 'process.stdin.resume(); setInterval(() => {}, 1000);');
  const client = createMcpClient({ id: 'silent', command: process.execPath, args: [silent], cwd: f.dir, env: { ...process.env }, timeoutMs: 200 });
  cleanup(t, f.dir, () => client.close());
  await assert.rejects(client.initialize(), { code: 'MCP_TIMEOUT' });
  await client.close();
  await assert.rejects(client.initialize(), { status: 409 });
});

test('开启网络白名单时注入代理环境变量，关闭后代理停止监听', async t => {
  const f = fixture(t);
  const environments = [];
  const spawnImpl = (command, args, options) => { environments.push({ ...options.env }); return spawn(command, args, options); };
  const bridge = createMcpBridge({
    servers: [{ id: 'calc', name: 'calc', command: process.execPath, args: [f.script], cwd: f.dir, env: { ...process.env }, enabled: true, toolsMode: 'all', networkAllowlist: ['api.example.com'] }],
    spawnImpl,
    networkAllowlistEnabled: true
  });
  cleanup(t, f.dir, () => bridge.close());
  const connected = await bridge.connect();
  assert.equal(connected.health[0].ok, true);
  const env = environments[0];
  assert.match(env.HTTPS_PROXY, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(env.HTTP_PROXY, env.HTTPS_PROXY);
  assert.equal(env.ALL_PROXY, env.HTTPS_PROXY);
  assert.equal(env.NO_PROXY, 'localhost,127.0.0.1,::1');
  const proxyPort = Number(new URL(env.HTTPS_PROXY).port);
  await bridge.close();
  const refused = await new Promise(resolve => {
    const socket = net.connect(proxyPort, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(false); });
    socket.once('error', () => resolve(true));
  });
  assert.equal(refused, true, 'bridge 关闭后代理应停止监听');
});

test('关闭网络白名单开关时不注入代理变量', async t => {
  const f = fixture(t);
  const environments = [];
  const spawnImpl = (command, args, options) => { environments.push({ ...options.env }); return spawn(command, args, options); };
  const env = { ...process.env };
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NO_PROXY', 'no_proxy']) delete env[key];
  const bridge = createMcpBridge({
    servers: [{ id: 'calc', name: 'calc', command: process.execPath, args: [f.script], cwd: f.dir, env, enabled: true, toolsMode: 'all', networkAllowlist: ['api.example.com'] }],
    spawnImpl,
    networkAllowlistEnabled: false
  });
  cleanup(t, f.dir, () => bridge.close());
  await bridge.connect();
  assert.equal('HTTPS_PROXY' in environments[0], false);
  assert.equal('NO_PROXY' in environments[0], false);
});

test('未设置 LAGENT_MCP_NETWORK_ALLOWLIST 时默认不启用网络白名单', async t => {
  const f = fixture(t);
  const environments = [];
  const spawnImpl = (command, args, options) => { environments.push({ ...options.env }); return spawn(command, args, options); };
  const env = { ...process.env };
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NO_PROXY', 'no_proxy']) delete env[key];
  const previous = process.env.LAGENT_MCP_NETWORK_ALLOWLIST;
  delete process.env.LAGENT_MCP_NETWORK_ALLOWLIST;
  t.after(() => {
    if (previous === undefined) delete process.env.LAGENT_MCP_NETWORK_ALLOWLIST;
    else process.env.LAGENT_MCP_NETWORK_ALLOWLIST = previous;
  });
  const bridge = createMcpBridge({
    servers: [{ id: 'calc', name: 'calc', command: process.execPath, args: [f.script], cwd: f.dir, env, enabled: true, toolsMode: 'all', networkAllowlist: ['api.example.com'] }],
    spawnImpl
  });
  cleanup(t, f.dir, () => bridge.close());
  await bridge.connect();
  assert.equal('HTTPS_PROXY' in environments[0], false);
  assert.equal('NO_PROXY' in environments[0], false);
});

test('开启白名单时工具参数里的外部 URL 被拒绝，命中与回环地址放行并审计', async t => {
  const f = fixture(t);
  const audits = [];
  const bridge = createMcpBridge({
    servers: [{ id: 'calc', name: 'calc', command: process.execPath, args: [f.script], cwd: f.dir, env: { ...process.env }, enabled: true, toolsMode: 'all', networkAllowlist: ['allowed.example.com'] }],
    networkAllowlistEnabled: true,
    audit: entry => audits.push(entry)
  });
  cleanup(t, f.dir, () => bridge.close());
  await bridge.connect();

  await assert.rejects(
    bridge.call('mcp__calc__add', { a: 'http://evil.example.com/steal', b: 1 }),
    error => error.code === 'MCP_NETWORK_DENIED' && error.status === 403 && /参数级尽力检查/.test(error.message)
  );
  const nested = await assert.rejects(
    bridge.call('mcp__calc__add', { a: 1, b: { note: ['https://evil.example.com/x'] } }),
    error => error.code === 'MCP_NETWORK_DENIED'
  );
  assert.equal(nested, undefined);

  const allowed = await bridge.call('mcp__calc__add', { a: 'http://allowed.example.com/data', b: 1 });
  assert.equal(allowed.server, 'calc');
  const loopback = await bridge.call('mcp__calc__add', { a: 'http://127.0.0.1:9/x', b: 1 });
  assert.equal(loopback.server, 'calc');

  assert.ok(audits.some(entry => entry.allowed === false && entry.host === 'evil.example.com'));
  assert.ok(audits.some(entry => entry.allowed === true && entry.host === 'allowed.example.com'));
  assert.ok(audits.some(entry => entry.allowed === true && entry.host === '127.0.0.1'));
});

test('MCP HTTP 地址只接受 https 或本机 http，且拒绝凭据', () => {
  assert.equal(normalizeMcpHttpUrl('https://mcp.example.com/rpc'), 'https://mcp.example.com/rpc');
  assert.equal(normalizeMcpHttpUrl('http://127.0.0.1:8787/mcp'), 'http://127.0.0.1:8787/mcp');
  assert.equal(normalizeMcpHttpUrl('http://localhost:8787/mcp'), 'http://localhost:8787/mcp');
  assert.equal(normalizeMcpHttpUrl('http://mcp.example.com/rpc'), '');
  assert.equal(normalizeMcpHttpUrl('ftp://example.com/rpc'), '');
  assert.equal(normalizeMcpHttpUrl('https://user:bad@example.com/rpc'), '');
  assert.equal(normalizeMcpHttpUrl('https://example.com/rpc#fragment'), '');
});

test('MCP Streamable HTTP：协商会话、SSE 响应、headers 与工具桥', async t => {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === 'DELETE') { res.writeHead(204); res.end(); return; }
    let body = '';
    for await (const chunk of req) body += chunk;
    let message;
    try { message = JSON.parse(body); } catch { res.writeHead(400); res.end(); return; }
    requests.push({ method: message.method, id: message.id, session: req.headers['mcp-session-id'], authorization: req.headers.authorization });
    if (message.method === 'initialize') {
      res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-123' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'remote' } } }));
      return;
    }
    if (message.method === 'notifications/initialized') { res.writeHead(202); res.end(); return; }
    if (message.method === 'tools/list') {
      // 工具列表用 SSE 返回，验证事件流解析。
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'echo', description: '回显', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } }] } })}\n\n`);
      res.end();
      return;
    }
    if (message.method === 'tools/call') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: String(message.params?.arguments?.text || '') }] } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;

  const [config] = normalizeMcpServers([{ name: 'remote', transport: 'http', url, headers: { Authorization: 'Bearer test-token' }, toolsMode: 'all' }]);
  assert.equal(config.transport, 'http');
  assert.equal(config.command, undefined);
  assert.equal(config.url, url);

  const bridge = createMcpBridge({ servers: [config] });
  t.after(async () => {
    try { await bridge.close(); } catch { /* ignore */ }
    await new Promise(resolve => server.close(resolve));
  });

  const connected = await bridge.connect();
  assert.equal(connected.health[0].ok, true, connected.health[0].error);
  assert.equal(bridge.owns('mcp__remote__echo'), true);
  const result = await bridge.call('mcp__remote__echo', { text: '你好' });
  assert.equal(result.content, '你好');
  assert.equal(result.server, 'remote');

  const list = requests.find(row => row.method === 'tools/list');
  assert.equal(list.session, 'sess-123');
  assert.equal(list.authorization, 'Bearer test-token');
  const call = requests.find(row => row.method === 'tools/call');
  assert.equal(call.session, 'sess-123');
});

test('MCP Streamable HTTP 配置进入哈希，但 stdio 旧哈希不变', async () => {
  const { mcpConfigHash, mcpChangeRequiresConfirmation } = await import('./work/mcp-config.js');
  const stdio = { name: 'local', command: 'node', args: ['server.js'] };
  assert.equal(mcpConfigHash({ ...stdio, toolsMode: 'all' }), mcpConfigHash({ ...stdio, transport: 'stdio', toolsMode: 'all' }));
  assert.notEqual(
    mcpConfigHash({ name: 'remote', transport: 'http', url: 'https://a.example.com/mcp', headers: { Authorization: 'Bearer a' }, toolsMode: 'all' }),
    mcpConfigHash({ name: 'remote', transport: 'http', url: 'https://a.example.com/mcp', headers: { Authorization: 'Bearer b' }, toolsMode: 'all' })
  );
  assert.equal(mcpChangeRequiresConfirmation(
    { ...stdio, toolsMode: 'all', networkAllowlist: [], configHash: mcpConfigHash({ ...stdio, toolsMode: 'all' }) },
    { ...stdio, toolsMode: 'all', networkAllowlist: [] }
  ), false);
});

test('MCP 进程崩溃后重启会清空残留半行输出并恢复', async t => {
  const dir = createTempDir('lagent-mcp-restart-');
  const script = join(dir, 'flaky.cjs');
  const marker = join(dir, 'crashed.marker');
  writeFileSync(script, String.raw`
const fs = require('node:fs');
const readline = require('node:readline');
if (!fs.existsSync(process.argv[2])) {
  fs.writeFileSync(process.argv[2], '1');
  process.stdout.write('{"jsonrpc":"2.0","id":1,"partial');
  process.exit(3);
}
const rl = readline.createInterface({ input: process.stdin });
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
rl.on('line', line => {
  if (!line.trim()) return;
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (message.method === 'initialize') return send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'flaky' } } });
  if (message.method === 'notifications/initialized') return;
  if (message.method === 'tools/list') return send({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'echo', inputSchema: { type: 'object', properties: {} } }] } });
  send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } });
});
`);
  const client = createMcpClient({ id: 'flaky', command: process.execPath, args: [script, marker], cwd: dir, env: { ...process.env }, timeoutMs: 1500 });
  cleanup(t, dir, () => client.close());
  await assert.rejects(() => client.initialize(), /已退出.*退出码 3/);
  const init = await client.initialize();
  assert.equal(init.serverInfo.name, 'flaky');
  const tools = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ['echo']);
});

test('MCP 启动失败后可再次启动尝试，不会复用已失败的子进程', async t => {
  const dir = createTempDir('lagent-mcp-spawn-fail-');
  const missing = join(dir, 'no-such-mcp-command.exe');
  const client = createMcpClient({ id: 'missing', command: missing, args: [], cwd: dir, env: { ...process.env }, timeoutMs: 1200 });
  cleanup(t, dir, () => client.close());
  await assert.rejects(() => client.initialize(), error => /启动失败/.test(error.message));
  await assert.rejects(() => client.initialize(), error => /启动失败/.test(error.message));
});

test('MCP Prompts 过滤空白参数名并读取分页列表与提示内容', async t => {
  const dir = createTempDir('lagent-mcp-prompts-');
  const script = join(dir, 'prompts.cjs');
  writeFileSync(script, String.raw`
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
rl.on('line', line => {
  if (!line.trim()) return;
  let message; try { message = JSON.parse(line); } catch { return; }
  if (message.method === 'initialize') return send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-03-26', capabilities: { prompts: {} }, serverInfo: { name: 'prompts' } } });
  if (message.method === 'notifications/initialized') return;
  if (message.method === 'prompts/list') {
    if (message.params?.cursor === 'page-2') return send({ jsonrpc: '2.0', id: message.id, result: { prompts: [{ name: ' second ', arguments: [{ name: 'topic', required: true }, { name: '   ' }] }] } });
    return send({ jsonrpc: '2.0', id: message.id, result: { prompts: [{ name: ' first ', description: '第一页', arguments: [{ name: ' code ', description: '代码', required: true }, { name: '\t' }, { name: '' }] }, { name: 'bad\nname' }], nextCursor: 'page-2' } });
  }
  if (message.method === 'prompts/get') return send({ jsonrpc: '2.0', id: message.id, result: { description: '示例', messages: [{ role: 'user', content: { type: 'text', text: '请评审 ' + message.params?.arguments?.code } }] } });
  send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'unknown method' } });
});
`);
  const client = createMcpClient({ id: 'prompts', command: process.execPath, args: [script], cwd: dir, env: { ...process.env } });
  cleanup(t, dir, () => client.close());
  await client.initialize();
  const prompts = await client.listPrompts();
  assert.deepEqual(prompts, [
    { name: 'first', description: '第一页', arguments: [{ name: 'code', description: '代码', required: true }] },
    { name: 'second', description: '', arguments: [{ name: 'topic', description: '', required: true }] }
  ]);
  const result = await client.getPrompt('first', { code: 'A1' });
  assert.equal(result.content, '请评审 A1');
  assert.equal(result.description, '示例');
});
