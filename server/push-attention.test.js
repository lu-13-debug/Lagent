import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-push-attention-'));
  const store = new Store(join(dir, 'data'));
  const sent = [];
  const fakePush = {
    enabled: true,
    send(ownerId, notification) { sent.push({ ownerId, notification }); return Promise.resolve({ sent: 1, removed: 0, failed: 0 }); }
  };
  const executor = {
    id: 'terminal', name: '受控终端', kind: 'terminal', available: true, capabilities: [],
    defaultInput: text => ({ command: text }), validateInput: input => input,
    start(ticket, assignment) { return { id: assignment.id, status: 'running', goal: ticket.title }; },
    get: () => null, stop() {}
  };
  const app = express();
  app.use(express.json());
  const close = registerWork(app, store, createExecutorRegistry([executor]), { workspace: dir, ownerId: 'local', webPush: fakePush });
  t.after(() => { close(); store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { app, store, sent };
}

const ticket = (id, status, extra = {}) => ({
  type: 'ticket',
  id: `e-${id}-${status}`,
  payload: { id, title: '修复结算页', status, conversationId: 'th-1', ...extra }
});

test('注意力通知同时投递 Web Push：只推需提醒状态，并带 /m 工单深链', async t => {
  const { app, sent } = fixture(t);
  const attention = app.locals.attention;

  attention.observe(ticket('t-1', 'working'));
  attention.observe(ticket('t-1', 'queued'));
  assert.equal(sent.length, 0, '执行中与排队不推送');

  attention.observe(ticket('t-1', 'awaiting_review'));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].ownerId, 'local');
  assert.equal(sent[0].notification.threadId, 'th-1');
  assert.equal(sent[0].notification.url, '/m?ticket=t-1');
  assert.match(sent[0].notification.title, /需要你|确认/);

  const failed = ticket('t-1', 'failed');
  attention.observe(failed);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].notification.url, '/m?ticket=t-1');

  // 同一事件重复投递不重复提醒；完成态在 30 秒内合并。
  attention.observe(failed);
  assert.equal(sent.length, 2);
  attention.observe(ticket('t-1', 'completed'));
  attention.observe(ticket('t-1', 'completed'));
  assert.equal(sent.length, 2, '失败后 30 秒内的完成合并为一次提醒，不重复推送');
});

test('通知设置静音后不投递 Web Push', async t => {
  const { app, sent } = fixture(t);
  app.locals.attention.updateSettings({ mute: { needs_you: true, failed: true, done: true } });
  app.locals.attention.observe(ticket('t-2', 'awaiting_review'));
  app.locals.attention.observe(ticket('t-2', 'failed'));
  assert.equal(sent.length, 0);
});
