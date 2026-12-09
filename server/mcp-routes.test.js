import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from './app.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-mcp-routes-'));
  const app = createApp({ dataDir: dir, cloud: true, workEnabled: true, serveStatic: false });
  t.after(() => {
    app.locals.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return { app, store: app.locals.store };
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
});
