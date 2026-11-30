import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';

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

function fixture(t, { enabled = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-attention-routes-'));
  const store = new Store(join(dir, 'data'));
  if (enabled) delete process.env.LAGENT_ATTENTION;
  else process.env.LAGENT_ATTENTION = '0';
  const app = express();
  app.use(express.json());
  const executor = {
    id: 'terminal', name: '受控终端', kind: 'terminal', available: true, requiresDataset: false, capabilities: [],
    defaultInput: text => ({ command: text }), validateInput: input => input,
    start(ticket, assignment) { return { id: assignment.id, status: 'running', goal: ticket.command }; },
    get: () => null,
    stop() {}
  };
  const close = registerWork(app, store, createExecutorRegistry([executor]), { workspace: dir, ownerId: 'local' });
  delete process.env.LAGENT_ATTENTION;
  t.after(() => { close(); store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { app, store };
}

const ticketEvent = (id, status, extra = {}) => ({
  type: 'ticket',
  id,
  payload: { id: 't-1', title: '修复结算页', status, conversationId: 'th-1', ...extra }
});

test('注意力接口：bootstrap 带上状态，列表、已读与设置可用', async t => {
  const { app } = fixture(t);
  app.locals.attention.observe(ticketEvent('e1', 'working'));
  app.locals.attention.observe(ticketEvent('e2', 'awaiting_review'));

  const bootstrap = await invoke(app, '/api/work/bootstrap');
  assert.equal(bootstrap.attentionStates.length, 1);
  assert.equal(bootstrap.attentionStates[0].state, 'needs_you');
  assert.equal(bootstrap.attentionUnread, 1);
  assert.equal(bootstrap.attentionSettings.enabled, true);

  const listed = await invoke(app, '/api/work/attention', { query: { unread: '1' } });
  assert.equal(listed.status, 200);
  assert.equal(listed.states.length, 1);
  assert.equal(listed.unread, 1);

  const acked = await invoke(app, '/api/work/attention/:threadId/ack', { method: 'POST', params: { threadId: 'th-1' } });
  assert.equal(acked.status, 200);
  assert.equal(acked.state.unread, false);
  assert.equal((await invoke(app, '/api/work/attention')).unread, 0);

  const saved = await invoke(app, '/api/work/attention/settings', {
    method: 'PUT', body: { mute: { done: true }, quietHours: [{ start: '22:00', end: '07:00' }], generic: true }
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.settings.mute.done, true);
  assert.equal(saved.settings.generic, true);
  assert.equal(saved.settings.quietHours[0].end, '07:00');

  const invalid = await invoke(app, '/api/work/attention/settings', { method: 'PUT', body: { quietHours: [{ start: '9:00', end: '10:00' }] } });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.code, 'ATTENTION_INVALID');

  app.locals.attention.observe(ticketEvent('e3', 'failed'));
  const all = await invoke(app, '/api/work/attention/ack-all', { method: 'POST' });
  assert.equal(all.acked, 1);
  assert.equal(all.unread, 0);
});

test('LAGENT_ATTENTION=0 时接口明确返回关闭，bootstrap 不带状态', async t => {
  const { app } = fixture(t, { enabled: false });
  const listed = await invoke(app, '/api/work/attention');
  assert.equal(listed.status, 409);
  assert.equal(listed.code, 'ATTENTION_DISABLED');
  const bootstrap = await invoke(app, '/api/work/bootstrap');
  assert.equal(bootstrap.attentionStates, undefined);
});
