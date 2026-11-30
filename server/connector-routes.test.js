import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';

const SECRET = 'whsec-routes-test';
const route = (app, path, method = 'GET') => app.router.stack
  .find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()])?.route.stack[0].handle;
const invoke = async (app, path, req = {}) => {
  let output;
  const res = {
    statusCode: 200,
    status(value) { this.statusCode = value; return this; },
    json(value) { output = value; return this; },
    send(value) { output = value; return this; },
    type() { return this; }, set() { return this; },
    flushHeaders() {}, write() {}, end() {}
  };
  await route(app, path, req.method || 'GET')(req, res);
  return { status: res.statusCode, ...(output && typeof output === 'object' ? output : { value: output }) };
};

function fixture(t, { disabled = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-connector-routes-'));
  const store = new Store(join(dir, 'data'));
  process.env.LAGENT_GITHUB_WEBHOOK_SECRET = SECRET;
  if (disabled) process.env.LAGENT_GITHUB_CONNECTOR = '0';
  else delete process.env.LAGENT_GITHUB_CONNECTOR;
  const app = express();
  app.use(express.json({ verify: (req, _res, buffer) => { if (req.path === '/api/work/connectors/github/webhook') req.rawBody = Buffer.from(buffer); } }));
  const executor = id => ({
    id, name: id, kind: 'cli', available: true, capabilities: [],
    defaultInput: text => ({ prompt: text }), validateInput: input => input,
    start(ticket, assignment) { return { id: assignment.id, status: 'running', goal: ticket.title }; },
    get: () => null, stop() {}
  });
  const close = registerWork(app, store, createExecutorRegistry([executor('model')]), { workspace: dir, ownerId: 'local' });
  delete process.env.LAGENT_GITHUB_CONNECTOR;
  t.after(() => {
    close(); store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    delete process.env.LAGENT_GITHUB_WEBHOOK_SECRET; delete process.env.LAGENT_GITHUB_CONNECTOR;
  });
  return { app, store, dir, engine: app.locals.workEngine };
}

const issueBody = () => ({
  action: 'opened',
  repository: { full_name: 'acme/repo' },
  sender: { login: 'alice' },
  issue: { number: 12, title: '结算页报错', body: '复现步骤', html_url: 'https://github.com/acme/repo/issues/12', labels: [{ name: 'lagent' }] }
});

const signed = body => {
  const raw = Buffer.from(JSON.stringify(body));
  return { rawBody: raw, body, headers: { 'x-github-event': 'issues', 'x-github-delivery': 'route-d-1', 'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}` } };
};

test('连接器路由：鉴权关闭、配置、webhook 建单与错误码', async t => {
  const { app, engine, dir } = fixture(t);
  const initial = await invoke(app, '/api/work/connectors/github');
  assert.equal(initial.status, 200);
  assert.equal(initial.connector.enabled, false);
  assert.equal(initial.connector.secretConfigured, true);

  const bad = await invoke(app, '/api/work/connectors/github', { method: 'PUT', body: { enabled: true, repos: { 'acme/repo': 'p1' }, nope: 1 } });
  assert.equal(bad.status, 400);
  assert.equal(bad.code, 'CONNECTOR_INVALID');

  const { project } = engine.importProject({ path: dir });
  engine.createProjectChat(project.id, { executorId: 'model', title: '主对话' });
  const saved = await invoke(app, '/api/work/connectors/github', { method: 'PUT', body: { enabled: true, repos: { 'acme/repo': project.id } } });
  assert.equal(saved.status, 200);
  assert.equal(saved.connector.enabled, true);

  const body = issueBody();
  const forged = await invoke(app, '/api/work/connectors/github/webhook', {
    method: 'POST', body, rawBody: Buffer.from(JSON.stringify(body)),
    headers: { 'x-github-event': 'issues', 'x-github-delivery': 'route-bad', 'x-hub-signature-256': 'sha256=0000' }
  });
  assert.equal(forged.status, 401);
  assert.equal(forged.code, 'INVALID_SIGNATURE');

  const accepted = await invoke(app, '/api/work/connectors/github/webhook', { method: 'POST', ...signed(body) });
  assert.equal(accepted.status, 202, JSON.stringify(accepted));
  assert.equal(accepted.accepted, true);
  assert.ok(accepted.ticketId);
  assert.equal(app.locals.githubConnector.pendingReplies().length, 1);
});

test('连接器路由：LAGENT_GITHUB_CONNECTOR=0 时配置与 webhook 均返回 503', async t => {
  const { app } = fixture(t, { disabled: true });
  const status = await invoke(app, '/api/work/connectors/github');
  assert.equal(status.status, 503);
  assert.equal(status.code, 'CONNECTOR_DISABLED');
  const saved = await invoke(app, '/api/work/connectors/github', { method: 'PUT', body: { enabled: true } });
  assert.equal(saved.status, 503);
  const webhook = await invoke(app, '/api/work/connectors/github/webhook', { method: 'POST', headers: {}, body: {} });
  assert.equal(webhook.status, 503);
});

test('Bot 身份路由：读取、保存与密钥拒绝', async t => {
  const { app } = fixture(t);
  const initial = await invoke(app, '/api/work/agents/:id/profile', { params: { id: 'model' } });
  assert.equal(initial.status, 200);
  assert.equal(initial.profile.version, 0);

  const saved = await invoke(app, '/api/work/agents/:id/profile', { method: 'PUT', params: { id: 'model' }, body: { soul: '你是 Lagent。', memory: '用户偏好中文。' } });
  assert.equal(saved.status, 200);
  assert.equal(saved.profile.version, 1);
  assert.equal(saved.profile.soul, '你是 Lagent。');

  const leaked = await invoke(app, '/api/work/agents/:id/profile', { method: 'PUT', params: { id: 'model' }, body: { soul: 'token: ' + 'abcdefghijklmnop' } });
  assert.equal(leaked.status, 400);
  assert.equal(leaked.code, 'BOT_PROFILE_INVALID');
});
