// 真实 stdio MCP server fixture：按 JSON-RPC 逐行收发，用于验收协议细节。
// 覆盖 initialize / notifications/initialized / tools/list / tools/call / ping / 未知方法。
// 参数：--malformed 在合法响应前插入非 JSON 行；--exit-after-init 收到下一个请求时退出。
const malformed = process.argv.includes('--malformed');
const exitAfterInit = process.argv.includes('--exit-after-init');

const TOOLS = [
  {
    name: 'echo',
    description: '原样返回 message，或返回参数 JSON',
    inputSchema: { type: 'object', properties: { message: { type: 'string' }, payload: { type: 'object' } }, required: [] }
  },
  {
    name: 'fail',
    description: '总是返回 isError，用于验证错误透传',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'slow',
    description: '延迟指定毫秒数再返回，用于验证工具超时',
    inputSchema: { type: 'object', properties: { ms: { type: 'number' } } }
  }
];

const send = message => process.stdout.write(`${JSON.stringify(message)}\n`);
const sendJunk = () => { if (malformed) process.stdout.write('this-is-not-json\n'); };
let exitOnNextRequest = false;

function handle(message) {
  if (!message || typeof message !== 'object') return;
  const { id, method, params } = message;
  if (exitOnNextRequest && id !== undefined && id !== null) {
    // 模拟进程在处理请求时死亡：请求已收下，但不会再回复。
    setTimeout(() => process.exit(0), 10);
    return;
  }
  if (method === 'initialize') {
    sendJunk();
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {}, prompts: {} },
        serverInfo: { name: 'lagent-echo', version: '1.0.0' }
      }
    });
    if (exitAfterInit) exitOnNextRequest = true;
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (method === 'tools/list') {
    sendJunk();
    return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  }
  if (method === 'tools/call') {
    const name = params?.name;
    const input = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    if (name === 'fail') {
      return send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: '工具 fail 故意失败' }] } });
    }
    if (name === 'slow') {
      const ms = Number(input.ms) > 0 ? Number(input.ms) : 3000;
      return setTimeout(() => send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `慢工具完成（${ms}ms）` }] } }), ms);
    }
    if (name !== 'echo') {
      return send({ jsonrpc: '2.0', id, error: { code: -32602, message: `未知工具：${name}` } });
    }
    const text = typeof input.message === 'string' ? input.message : JSON.stringify(input);
    return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
  }
  if (id !== undefined && id !== null) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `未知方法：${method}` } });
  }
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buffer += chunk;
  for (;;) {
    const index = buffer.indexOf('\n');
    if (index < 0) break;
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (!line) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    handle(message);
  }
});
process.stdin.on('end', () => process.exit(0));
