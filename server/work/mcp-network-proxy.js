// MCP 网络代理（方案 2）：尽力而为的本地 HTTP 代理，只放行 allowlist 命中的主机。
// 子进程可以不读代理环境变量直接联网，所以这不是安全边界；开关默认关闭。
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { hostAllowed, normalizeNetworkAllowlist } from './mcp-config.js';

export function isLoopbackHost(host) {
  const value = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  return value === 'localhost' || value === '::1' || /^127(?:\.\d{1,3}){3}$/.test(value);
}

function splitHostPort(value, defaultPort) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    if (end < 0) return null;
    const host = raw.slice(1, end);
    const port = Number(raw.slice(end + 1).replace(/^:/, ''));
    return { host, port: Number.isInteger(port) && port > 0 ? port : defaultPort };
  }
  const index = raw.lastIndexOf(':');
  if (index > 0 && /^\d+$/.test(raw.slice(index + 1))) return { host: raw.slice(0, index), port: Number(raw.slice(index + 1)) };
  return { host: raw, port: defaultPort };
}

/**
 * 每个 MCP 服务器一个代理；空 allowlist 在开关开启时默认拒绝外部主机。
 * onAccess({ host, port, allowed, layer }) 用于审计，异常不影响转发。
 */
export function createMcpNetworkProxy({ allowlist = [], serverId = '', onAccess = null, timeoutMs = 120_000 } = {}) {
  const rules = normalizeNetworkAllowlist(allowlist);
  const upstreamTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 120_000;
  const sockets = new Set();
  const upstreams = new Set();
  let address = null;

  const record = entry => {
    try { onAccess?.({ server: serverId, at: new Date().toISOString(), ...entry }); } catch { /* 审计失败不影响转发。 */ }
  };
  const allow = (host, port, layer) => {
    const allowed = isLoopbackHost(host) || hostAllowed(host, rules);
    record({ host, port, allowed, layer });
    return allowed;
  };

  const server = http.createServer((req, res) => {
    let target;
    try { target = new URL(req.url); } catch { target = null; }
    if (!target || !/^https?:$/.test(target.protocol)) {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('MCP 网络代理需要绝对 URI');
      return;
    }
    const port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
    if (!allow(target.hostname, port, 'proxy')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('目标主机不在 MCP 网络白名单内');
      return;
    }
    const transport = target.protocol === 'https:' ? https : http;
    const upstream = transport.request({
      hostname: target.hostname,
      port: target.port || undefined,
      path: `${target.pathname}${target.search}`,
      method: req.method,
      headers: req.headers
    }, response => {
      if (res.destroyed || res.writableEnded) { response.destroy(); return; }
      res.writeHead(response.statusCode || 502, response.headers);
      res.on('close', () => { if (!res.writableEnded) response.destroy(); });
      response.pipe(res);
    });
    upstreams.add(upstream);
    const abort = () => { try { upstream.destroy(); } catch { /* ignore */ } };
    upstream.on('close', () => upstreams.delete(upstream));
    upstream.on('error', error => {
      if (res.destroyed || res.writableEnded) return;
      const timedOut = error?.code === 'UPSTREAM_TIMEOUT';
      if (!res.headersSent) res.writeHead(timedOut ? 504 : 502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(timedOut ? '上游请求超时' : '上游请求失败');
    });
    upstream.setTimeout(upstreamTimeoutMs, () => {
      upstream.destroy(Object.assign(new Error('MCP 代理上游超时'), { code: 'UPSTREAM_TIMEOUT' }));
    });
    req.on('aborted', abort);
    res.on('close', () => { if (!res.writableEnded) abort(); });
    req.pipe(upstream);
  });

  server.on('connect', (req, socket, head) => {
    const target = splitHostPort(req.url, 443);
    if (!target || !allow(target.host, target.port, 'proxy')) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const upstream = net.connect(target.port, target.host);
    upstreams.add(upstream);
    upstream.setTimeout(upstreamTimeoutMs, () => { try { upstream.destroy(); } catch { /* ignore */ } });
    const connected = () => {
      upstream.setTimeout(0);
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    };
    upstream.once('connect', connected);
    // 任意一侧断开都回收另一侧，避免隧道泄漏句柄。
    const teardown = () => {
      upstreams.delete(upstream);
      try { socket.destroy(); } catch { /* ignore */ }
      try { upstream.destroy(); } catch { /* ignore */ }
    };
    socket.on('error', teardown);
    socket.on('close', teardown);
    upstream.on('error', teardown);
    upstream.on('close', teardown);
  });

  server.on('connection', socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('clientError', (_error, socket) => {
    try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { /* ignore */ }
  });

  return {
    get url() { return address ? `http://127.0.0.1:${address.port}` : ''; },
    start() {
      if (address) return Promise.resolve(this.url);
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
          server.off('error', reject);
          address = server.address();
          resolve(this.url);
        });
      });
    },
    close() {
      for (const socket of sockets) { try { socket.destroy(); } catch { /* ignore */ } }
      for (const upstream of upstreams) { try { upstream.destroy(); } catch { /* ignore */ } }
      sockets.clear();
      upstreams.clear();
      return new Promise(resolve => {
        if (!address) { resolve(); return; }
        address = null;
        server.close(() => resolve());
      });
    }
  };
}
