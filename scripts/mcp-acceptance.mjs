// 真实 MCP 协议验收：spawn fixture 跑全流程，逐项打印 PASS/FAIL。
// `--live` 尝试 npx @modelcontextprotocol/server-everything；网络不可用时报 SKIP，不算失败。
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMcpClient } from '../server/work/mcp-client.js';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, 'fixtures', 'mcp-echo-server.mjs');
const live = process.argv.includes('--live');
let failed = 0;

const pass = name => console.log(`PASS ${name}`);
const fail = (name, error) => {
  failed += 1;
  console.log(`FAIL ${name}：${error?.message || error}`);
};

async function scenario(name, run) {
  try {
    await run();
    pass(name);
  } catch (error) {
    fail(name, error);
  }
}

async function withClient(args, options, run) {
  const client = createMcpClient({
    id: 'acceptance',
    name: 'echo fixture',
    command: process.execPath,
    args: [FIXTURE, ...args],
    cwd: here,
    env: process.env,
    timeoutMs: 8000,
    toolTimeoutMs: 3000,
    ...options
  });
  try {
    return await run(client);
  } finally {
    try { await client.close(); } catch { /* 回收失败不影响验收结论。 */ }
  }
}

const expectReject = async (promise, check, label) => {
  try {
    await promise;
  } catch (error) {
    if (!check(error)) throw new Error(`${label}：错误不符合预期（${error?.code || '无 code'}：${error?.message || error}）`);
    return;
  }
  throw new Error(`${label}：应当失败但成功了`);
};

async function runFixtureSuite() {
  await scenario('初始化握手（protocolVersion 2024-11-05 / serverInfo）', () => withClient([], {}, async client => {
    const init = await client.initialize();
    if (init.protocolVersion !== '2024-11-05') throw new Error(`协议版本不符：${init.protocolVersion}`);
    if (init.serverInfo?.name !== 'lagent-echo') throw new Error(`serverInfo 不符：${JSON.stringify(init.serverInfo)}`);
  }));

  await scenario('工具列表返回 echo / fail / slow', () => withClient([], {}, async client => {
    const tools = await client.listTools();
    const names = tools.map(tool => tool.name);
    if (names.join(',') !== 'echo,fail,slow') throw new Error(`工具列表不符：${names.join(',')}`);
  }));

  await scenario('echo 调用与参数透传', () => withClient([], {}, async client => {
    const direct = await client.callTool('echo', { message: '验收通过' });
    if (direct.content !== '验收通过') throw new Error(`文本不符：${direct.content}`);
    const nested = await client.callTool('echo', { payload: { a: 1, b: [2, 3] } });
    const parsed = JSON.parse(nested.content);
    if (parsed?.payload?.b?.[1] !== 3) throw new Error(`嵌套参数不符：${nested.content}`);
  }));

  await scenario('工具错误可读（MCP_TOOL_ERROR）', () => withClient([], {}, async client => {
    await expectReject(client.callTool('fail', {}), error => error.code === 'MCP_TOOL_ERROR', 'fail');
  }));

  await scenario('慢工具触发超时（MCP_TIMEOUT）', () => withClient([], { toolTimeoutMs: 1000 }, async client => {
    await expectReject(client.callTool('slow', { ms: 3000 }), error => error.code === 'MCP_TIMEOUT', 'slow');
  }));

  await scenario('非 JSON 输出不崩溃且后续可用', () => withClient(['--malformed'], {}, async client => {
    const tools = await client.listTools();
    if (tools.length !== 3) throw new Error(`工具数量不符：${tools.length}`);
    const result = await client.callTool('echo', { message: '仍可用' });
    if (result.content !== '仍可用') throw new Error('容错后调用失败');
  }));

  await scenario('进程退出时挂起请求得到可读错误', () => withClient(['--exit-after-init'], {}, async client => {
    await client.initialize();
    await expectReject(client.callTool('echo', { message: '不会返回' }), error => error.code === 'MCP_CLOSED', '退出');
    await client.close();
  }));

  await scenario('不存在的命令在初始化时报启动失败', async () => {
    const client = createMcpClient({ id: 'missing', name: '缺失命令', command: 'lagent-mcp-missing-command-xyz', args: [], env: process.env });
    try {
      await expectReject(client.initialize(), error => /启动失败/.test(error.message), '缺失命令');
    } finally {
      await client.close().catch(() => {});
    }
  });
}

async function runLive() {
  const pkg = '@modelcontextprotocol/server-everything';
  const candidates = [];
  // Windows 下直接 spawn npx / npx.cmd 可能 EINVAL；优先用 Node 自带的 npx-cli.js。
  const bundled = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js');
  if (existsSync(bundled)) candidates.push({ command: process.execPath, args: [bundled, '-y', pkg] });
  candidates.push({ command: process.platform === 'win32' ? 'npx.cmd' : 'npx', args: ['-y', pkg] });
  let lastError = null;
  for (const candidate of candidates) {
    const client = createMcpClient({
      id: 'server-everything',
      name: pkg,
      command: candidate.command,
      args: candidate.args,
      cwd: here,
      env: process.env,
      timeoutMs: 30000,
      toolTimeoutMs: 30000
    });
    try {
      const init = await client.initialize();
      const tools = await client.listTools();
      console.log(`PASS live：server-everything 初始化成功，工具 ${tools.length} 个（serverInfo: ${init.serverInfo?.name || '未知'}）`);
      return;
    } catch (error) {
      lastError = error;
    } finally {
      await client.close().catch(() => {});
    }
  }
  console.log(`SKIP live：无法连接 ${pkg}（${lastError?.message || lastError}）`);
}

await runFixtureSuite();
if (live) await runLive();
console.log(failed ? `\n验收失败：${failed} 项` : '\n验收通过：fixture 全流程 PASS');
process.exit(failed ? 1 : 0);
