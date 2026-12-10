import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMcpClient } from './work/mcp-client.js';

// 真 spawn node 跑 fixture，不 mock spawn；覆盖协议握手、工具发现/调用、超时与异常退出。
const FIXTURE = fileURLToPath(new URL('../scripts/fixtures/mcp-echo-server.mjs', import.meta.url));

function clientWith(t, args = [], options = {}) {
  const client = createMcpClient({
    id: 'fixture',
    name: 'echo fixture',
    command: process.execPath,
    args: [FIXTURE, ...args],
    cwd: dirname(FIXTURE),
    env: process.env,
    timeoutMs: 5000,
    toolTimeoutMs: 5000,
    ...options
  });
  t.after(async () => {
    try { await client.close(); } catch { /* 用例已失败时仍要回收子进程。 */ }
  });
  return client;
}

test('真实 MCP 服务器完成初始化握手并发现三个工具', async t => {
  const client = clientWith(t);
  const init = await client.initialize();
  assert.equal(init.protocolVersion, '2024-11-05');
  assert.deepEqual(init.capabilities.tools, {});
  assert.equal(init.serverInfo.name, 'lagent-echo');
  const tools = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name), ['echo', 'fail', 'slow']);
  assert.equal(tools[0].inputSchema.properties.message.type, 'string');
});

test('echo 调用透传结果与嵌套参数', async t => {
  const client = clientWith(t);
  const direct = await client.callTool('echo', { message: '你好，MCP' });
  assert.equal(direct.server, 'fixture');
  assert.equal(direct.tool, 'echo');
  assert.equal(direct.content, '你好，MCP');
  const passthrough = await client.callTool('echo', { payload: { a: 1, nested: { b: [1, 2] } } });
  assert.deepEqual(JSON.parse(passthrough.content), { payload: { a: 1, nested: { b: [1, 2] } } });
});

test('工具返回 isError 时抛出可读的 MCP_TOOL_ERROR', async t => {
  const client = clientWith(t);
  await assert.rejects(
    client.callTool('fail', {}),
    error => error.code === 'MCP_TOOL_ERROR' && /故意失败/.test(error.message)
  );
});

test('未知工具返回 JSON-RPC 错误码与消息', async t => {
  const client = clientWith(t);
  await assert.rejects(
    client.callTool('missing', {}),
    error => error.code === -32602 && /未知工具：missing/.test(error.message)
  );
});

test('慢工具超过 toolTimeoutMs 时报 MCP_TIMEOUT', async t => {
  const client = clientWith(t, [], { toolTimeoutMs: 1000 });
  await assert.rejects(
    client.callTool('slow', { ms: 3000 }),
    error => error.code === 'MCP_TIMEOUT' && /tools\/call/.test(error.message)
  );
});

test('服务器输出非 JSON 行时不崩溃，后续调用仍然可用', async t => {
  const client = clientWith(t, ['--malformed']);
  const init = await client.initialize();
  assert.equal(init.serverInfo.name, 'lagent-echo');
  const tools = await client.listTools();
  assert.equal(tools.length, 3);
  const result = await client.callTool('echo', { message: '仍可用' });
  assert.equal(result.content, '仍可用');
});

test('进程在处理请求时退出，挂起请求得到可读错误且 close 可回收', async t => {
  const client = clientWith(t, ['--exit-after-init']);
  const init = await client.initialize();
  assert.equal(init.serverInfo.name, 'lagent-echo');
  await assert.rejects(
    client.callTool('echo', { message: '不会返回' }),
    error => error.code === 'MCP_CLOSED' && /已退出/.test(error.message)
  );
  await assert.doesNotReject(client.close());
});

test('不存在的命令在初始化时就报启动失败', async () => {
  const client = createMcpClient({ id: 'missing', name: '缺失命令', command: 'lagent-mcp-missing-command-xyz', args: [], env: process.env });
  await assert.rejects(client.initialize(), /启动失败/);
  await assert.doesNotReject(client.close());
});
