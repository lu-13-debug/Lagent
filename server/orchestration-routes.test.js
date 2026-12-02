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
  const dir = mkdtempSync(join(tmpdir(), 'lagent-orch-routes-'));
  const store = new Store(join(dir, 'data'));
  // enabled: true=显式开启；'default'=不设环境变量；false=显式关闭。
  if (enabled === 'default') delete process.env.LAGENT_ORCH_PROTOCOL;
  else process.env.LAGENT_ORCH_PROTOCOL = enabled ? '1' : '0';
  const executor = {
    id: 'terminal', name: '受控终端', kind: 'terminal', available: true, requiresDataset: false, capabilities: [],
    defaultInput: text => ({ command: text }), validateInput: input => input,
    start(ticket, assignment) { return { id: assignment.id, status: 'running', goal: ticket.command }; },
    get: () => null,
    stop() {}
  };
  const app = express();
  app.use(express.json());
  const close = registerWork(app, store, createExecutorRegistry([executor]), { workspace: dir, ownerId: 'local' });
  delete process.env.LAGENT_ORCH_PROTOCOL;
  t.after(() => { close(); store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { app, store };
}

test('编排路由：创建任务、派发、提问回答、结算与 workers 投影', async t => {
  const { app } = fixture(t);
  const created = await invoke(app, '/api/work/runs/:id/tasks', { method: 'POST', params: { id: 'r1' }, body: { title: '迁移配置' } });
  assert.equal(created.status, 201);
  assert.equal(created.task.status, 'ready');

  const refused = await invoke(app, '/api/work/tasks/:id/dispatch', { method: 'POST', params: { id: created.task.id }, body: {} });
  assert.equal(refused.status, 201);
  const dispatch = refused.dispatch;

  const asked = await invoke(app, '/api/work/dispatches/:id/messages', {
    method: 'POST', params: { id: dispatch.id }, body: { kind: 'question', body: '旧字段保留吗？' }
  });
  assert.equal(asked.dispatch.awaitingQuestion, true);
  const unconfirmed = await invoke(app, '/api/work/dispatches/:id/worker-done', {
    method: 'POST', params: { id: dispatch.id }, body: { outcome: 'succeeded' }
  });
  assert.equal(unconfirmed.status, 409);
  assert.equal(unconfirmed.code, 'EXIT_UNCONFIRMED');

  const answered = await invoke(app, '/api/work/dispatches/:id/messages', {
    method: 'POST', params: { id: dispatch.id }, body: { kind: 'answer', body: '保留' }
  });
  assert.equal(answered.dispatch.awaitingQuestion, false);

  const settled = await invoke(app, '/api/work/dispatches/:id/worker-done', {
    method: 'POST', params: { id: dispatch.id }, body: { outcome: 'succeeded', exitCode: 0, summary: '迁移完成' }
  });
  assert.equal(settled.status, 200);
  assert.equal(settled.task.status, 'completed');

  const workers = await invoke(app, '/api/work/runs/:id/workers', { params: { id: 'r1' } });
  assert.equal(workers.tasks.length, 1);
  assert.equal(workers.tasks[0].attempts[0].status, 'settled');
  assert.ok(workers.messages.some(item => item.kind === 'question'));
  const messages = await invoke(app, '/api/work/dispatches/:id/messages', { params: { id: dispatch.id } });
  assert.ok(messages.messages.some(item => item.kind === 'answer'));
});

test('编排路由：闸门阻断派发，决议后放行；关闭开关返回 503', async t => {
  const { app } = fixture(t);
  const gated = await invoke(app, '/api/work/runs/:id/tasks', {
    method: 'POST', params: { id: 'r2' }, body: { title: '删旧表', gate: '确认已备份' }
  });
  assert.equal(gated.task.status, 'blocked');
  const blocked = await invoke(app, '/api/work/tasks/:id/dispatch', { method: 'POST', params: { id: gated.task.id }, body: {} });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.code, 'GATE_OPEN');
  const resolved = await invoke(app, '/api/work/gates/:id/resolve', {
    method: 'POST', params: { id: gated.task.gateId }, body: { decision: 'allow', note: '已备份' }
  });
  assert.equal(resolved.gate.decision, 'allow');
  assert.equal((await invoke(app, '/api/work/tasks/:id/dispatch', { method: 'POST', params: { id: gated.task.id }, body: {} })).status, 201);

  // 不设环境变量时默认开启，只有显式设为 0 才关闭。
  const byDefault = fixture(t, { enabled: 'default' });
  const defaultTask = await invoke(byDefault.app, '/api/work/runs/:id/tasks', { method: 'POST', params: { id: 'r-default' }, body: { title: '默认开启' } });
  assert.equal(defaultTask.status, 201);
  assert.equal(defaultTask.task.status, 'ready');

  const off = fixture(t, { enabled: false });
  const disabled = await invoke(off.app, '/api/work/runs/:id/tasks', { method: 'POST', params: { id: 'r1' }, body: { title: 'x' } });
  assert.equal(disabled.status, 503);
  assert.equal(disabled.code, 'ORCH_DISABLED');
  assert.equal((await invoke(off.app, '/api/work/runs/:id/workers', { params: { id: 'r1' } })).status, 503);
});
