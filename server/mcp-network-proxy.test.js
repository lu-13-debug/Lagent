import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createMcpNetworkProxy } from './work/mcp-network-proxy.js';

function listen(server) {
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function closeServer(server) {
  return new Promise(resolve => server.close(() => resolve()));
}

// 向代理发绝对 URI 请求（HTTP 代理的标准用法）。
function proxyRequest(proxyUrl, target) {
  return new Promise((resolve, reject) => {
    const url = new URL(proxyUrl);
    const req = http.request({ host: url.hostname, port: url.port, path: target, method: 'GET', timeout: 3000 }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body }));
    });
    req.on('timeout', () => req.destroy(new Error('代理请求超时')));
    req.on('error', reject);
    req.end();
  });
}

// 建立 CONNECT 隧道；成功时返回状态行，失败时返回状态行（403）。
function connectStatus(proxyUrl, target) {
  return new Promise((resolve, reject) => {
    const url = new URL(proxyUrl);
    const socket = net.connect(Number(url.port), url.hostname);
    let buffer = '';
    socket.setEncoding('utf8');
    socket.setTimeout(3000);
    socket.on('connect', () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    socket.on('data', chunk => {
      buffer += chunk;
      const end = buffer.indexOf('\r\n\r\n');
      if (end >= 0) {
        socket.destroy();
        resolve({ status: buffer.slice(0, buffer.indexOf('\r\n')), rest: buffer.slice(end + 4) });
      }
    });
    socket.on('timeout', () => { socket.destroy(); reject(new Error('CONNECT 超时')); });
    socket.on('error', reject);
  });
}

// 在已建立的隧道里做一次回显，确认数据双向转发。
function tunnelEcho(proxyUrl, target, payload) {
  return new Promise((resolve, reject) => {
    const url = new URL(proxyUrl);
    const socket = net.connect(Number(url.port), url.hostname);
    let buffer = '';
    let established = false;
    socket.setEncoding('utf8');
    socket.setTimeout(3000);
    socket.on('connect', () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    socket.on('data', chunk => {
      buffer += chunk;
      if (!established) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) return;
        if (!buffer.startsWith('HTTP/1.1 200')) { socket.destroy(); reject(new Error(`隧道未建立：${buffer.slice(0, 40)}`)); return; }
        established = true;
        buffer = buffer.slice(end + 4);
        socket.write(payload);
      }
      if (buffer.includes(payload)) { socket.end(); resolve(true); }
    });
    socket.on('timeout', () => { socket.destroy(); reject(new Error('隧道回显超时')); });
    socket.on('error', reject);
  });
}

test('绝对 URI：白名单外的外部主机 403，回环目标可转发', async t => {
  const target = http.createServer((_req, res) => res.end('upstream-ok'));
  const port = await listen(target);
  const seen = [];
  const proxy = createMcpNetworkProxy({ allowlist: [], serverId: 'calc', onAccess: entry => seen.push(entry) });
  const url = await proxy.start();
  t.after(async () => { await proxy.close(); await closeServer(target); });

  const denied = await proxyRequest(url, 'http://blocked.example.com/secret');
  assert.equal(denied.status, 403);
  assert.ok(seen.some(entry => entry.allowed === false && entry.host === 'blocked.example.com' && entry.layer === 'proxy'));

  const ok = await proxyRequest(url, `http://127.0.0.1:${port}/data`);
  assert.equal(ok.status, 200);
  assert.equal(ok.body, 'upstream-ok');
});

test('CONNECT：空白名单默认拒绝外部主机，回环目标可建立隧道并双向转发', async t => {
  const echo = net.createServer(socket => socket.pipe(socket));
  const port = await listen(echo);
  const seen = [];
  const proxy = createMcpNetworkProxy({ allowlist: [], serverId: 'calc', onAccess: entry => seen.push(entry) });
  const url = await proxy.start();
  t.after(async () => { await proxy.close(); await closeServer(echo); });

  const denied = await connectStatus(url, 'blocked.example.com:443');
  assert.match(denied.status, /403/);
  assert.ok(seen.some(entry => entry.allowed === false && entry.host === 'blocked.example.com'));

  assert.equal(await tunnelEcho(url, `127.0.0.1:${port}`, 'ping'), true);
  assert.ok(seen.some(entry => entry.allowed === true && entry.host === '127.0.0.1' && entry.port === port));
});

test('allowlist 命中才放行外部主机，端口与大小写不影响匹配', async t => {
  const seen = [];
  const proxy = createMcpNetworkProxy({ allowlist: ['*.Example.com:443'], serverId: 'calc', onAccess: entry => seen.push(entry) });
  const url = await proxy.start();
  t.after(() => proxy.close());

  // 放行后会尝试真实连接；DNS 失败返回 502，而不是 403，说明主机检查通过了。
  const allowed = await proxyRequest(url, 'http://api.example.com/');
  assert.notEqual(allowed.status, 403);
  const denied = await proxyRequest(url, 'http://example.com/');
  assert.equal(denied.status, 403);
  assert.ok(seen.some(entry => entry.host === 'api.example.com' && entry.allowed === true));
  assert.ok(seen.some(entry => entry.host === 'example.com' && entry.allowed === false));
});

test('代理关闭后不再接受连接', async () => {
  const proxy = createMcpNetworkProxy({ allowlist: [] });
  const url = await proxy.start();
  const port = Number(new URL(url).port);
  await proxy.close();
  const refused = await new Promise(resolve => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => { socket.destroy(); resolve(false); });
    socket.once('error', () => resolve(true));
  });
  assert.equal(refused, true);
});

test('上游请求超时返回 504，并释放上游连接', async t => {
  const hung = http.createServer(() => {});
  const port = await listen(hung);
  const proxy = createMcpNetworkProxy({ allowlist: [], timeoutMs: 80 });
  const url = await proxy.start();
  t.after(async () => { await proxy.close(); await closeServer(hung); });
  const started = Date.now();
  const result = await proxyRequest(url, `http://127.0.0.1:${port}/slow`);
  assert.equal(result.status, 504);
  assert.equal(result.body, '上游请求超时');
  assert.ok(Date.now() - started < 1500);
});

test('客户端断开后代理同步销毁上游请求，不留下悬挂连接', async t => {
  let markStarted;
  let markClosed;
  const started = new Promise(resolve => { markStarted = resolve; });
  const closed = new Promise(resolve => { markClosed = resolve; });
  const hung = http.createServer((req, res) => {
    markStarted();
    req.on('close', () => markClosed());
    res.on('close', () => markClosed());
  });
  const port = await listen(hung);
  const proxy = createMcpNetworkProxy({ allowlist: [], timeoutMs: 3000 });
  const url = await proxy.start();
  t.after(async () => { await proxy.close(); await closeServer(hung); });
  const proxyUrl = new URL(url);
  const client = http.request({ host: proxyUrl.hostname, port: proxyUrl.port, path: `http://127.0.0.1:${port}/hang`, method: 'GET' });
  client.on('error', () => {});
  client.end();
  await started;
  client.destroy();
  await Promise.race([
    closed,
    new Promise((_, reject) => setTimeout(() => reject(new Error('上游请求未随客户端断开而释放')), 1500))
  ]);
});
