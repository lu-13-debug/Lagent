import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createAttentionService, deriveAttention } from './work/attention.js';

function fixture(t, { projectOf } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-attention-'));
  const store = new Store(dir);
  let time = Date.parse('2026-11-28T09:00:00.000Z');
  const events = [];
  const service = createAttentionService(store, {
    publish: event => events.push(event),
    now: () => time,
    clock: () => new Date(time).toISOString(),
    mergeMs: 30_000,
    projectOf: projectOf || (item => item.projectId || '')
  });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return {
    store,
    events,
    service,
    advance: ms => { time += ms; },
    ticket: (id, status, extra = {}) => ({
      type: 'ticket',
      id: `ev-${id}-${status}-${Math.round(time)}`,
      payload: { id: 't-1', title: '修复结算页', status, conversationId: 'th-1', ...extra }
    })
  };
}

test('工单状态折算成注意力状态；只有终态与待确认会通知', t => {
  assert.equal(deriveAttention('queued'), 'queued');
  assert.equal(deriveAttention('working'), 'working');
  assert.equal(deriveAttention('awaiting_review'), 'needs_you');
  assert.equal(deriveAttention('completed'), 'done');
  assert.equal(deriveAttention('failed'), 'failed');
  assert.equal(deriveAttention('blocked'), 'failed');
  assert.equal(deriveAttention('unknown'), 'idle');

  const { service, events, ticket } = fixture(t);
  service.observe(ticket('t-1', 'working'));
  service.observe(ticket('t-1', 'working'));
  assert.equal(events.filter(event => event.type === 'attention' && event.payload.notify).length, 0, '执行中不发通知');

  service.observe(ticket('t-1', 'awaiting_review'));
  const notified = events.filter(event => event.type === 'attention' && event.payload.notify);
  assert.equal(notified.length, 1);
  assert.equal(notified[0].payload.state, 'needs_you');
  assert.equal(notified[0].payload.notify, true);
  assert.equal(notified[0].payload.notification.body, '修复结算页');
  assert.equal(notified[0].payload.unread, true, '记录本身带布尔未读标记');
  assert.equal(notified[0].payload.unreadCount, 1, '事件额外带全局未读数');
  assert.equal(service.unread(), 1);

  // 事件重放：同一个事件 id 只处理一次。
  const replay = { type: 'ticket', id: 'fixed', payload: { id: 't-1', title: '修复结算页', status: 'awaiting_review', conversationId: 'th-1' } };
  service.observe(replay);
  const afterFirst = events.filter(event => event.type === 'attention').length;
  service.observe(replay);
  assert.equal(events.filter(event => event.type === 'attention').length, afterFirst, '重连补发不重复推');
  assert.equal(service.unread(), 1);

  // 已读后，同一状态继续到来不会重新变红。
  service.ack('th-1');
  assert.equal(service.unread(), 0);
  service.observe({ ...replay, id: 'other' });
  assert.equal(service.unread(), 0);
  assert.equal(service.list({ unreadOnly: true }).length, 0);
});

test('同一会话 30 秒内的多次完成合并为一条通知，超时后重新通知', t => {
  const { service, events, ticket, advance } = fixture(t);
  const notifications = () => events.filter(event => event.type === 'attention' && event.payload.notify);

  service.observe(ticket('t-1', 'completed'));
  assert.equal(notifications().length, 1);
  const first = notifications()[0].payload;
  assert.equal(first.state, 'done');
  assert.equal(first.count, 1);

  advance(10_000);
  service.observe({ ...ticket('t-2', 'completed'), payload: { id: 't-2', title: '补齐导出', status: 'completed', conversationId: 'th-1' } });
  assert.equal(notifications().length, 1, '30 秒内不再弹第二条');
  const merged = service.list({ state: 'done' })[0];
  assert.equal(merged.count, 2);
  assert.equal(merged.ticketId, 't-2');

  advance(31_000);
  service.observe({ ...ticket('t-3', 'completed'), payload: { id: 't-3', title: '更新文档', status: 'completed', conversationId: 'th-1' } });
  assert.equal(notifications().length, 2);
  assert.equal(notifications()[1].payload.count, 1);

  advance(1_000);
  service.observe({ ...ticket('t-3', 'failed'), payload: { id: 't-3', title: '更新文档', status: 'failed', conversationId: 'th-1' } });
  assert.equal(notifications().length, 3);
  assert.equal(notifications()[2].payload.state, 'failed');
});

test('通知设置：分类静音、项目静音、安静时段与通用文案都生效', t => {
  const { service, events, ticket } = fixture(t);
  const lastNotify = () => events.filter(event => event.type === 'attention').at(-1)?.payload;

  service.updateSettings({ mute: { done: true } });
  service.observe(ticket('t-1', 'completed'));
  assert.equal(lastNotify().notify, false, '静音的完成状态仍记录，但不通知');
  assert.equal(service.list()[0].state, 'done');

  service.updateSettings({ mute: { done: false }, mutedProjects: ['p1'] });
  service.observe({ ...ticket('t-2', 'failed'), payload: { id: 't-2', title: '部署失败', status: 'failed', conversationId: 'th-2', projectId: 'p1' } });
  assert.equal(lastNotify().notify, false, '项目静音不通知');

  const { service: quiet, events: quietEvents, ticket: quietTicket } = fixture(t, { projectOf: item => item.projectId || '' });
  quiet.updateSettings({ quietHours: [{ start: '00:00', end: '23:59' }] });
  quiet.observe({ ...quietTicket('t-1', 'completed'), payload: { id: 't-1', title: '夜间完成', status: 'completed', conversationId: 'th-9' } });
  assert.equal(quietEvents.filter(event => event.type === 'attention').at(-1).payload.notify, false);

  quiet.updateSettings({ quietHours: [], generic: true });
  quiet.observe({ ...quietTicket('t-2', 'completed'), payload: { id: 't-2', title: '不要出现在通知里的标题', status: 'completed', conversationId: 'th-10' } });
  const generic = quietEvents.filter(event => event.type === 'attention').at(-1).payload;
  assert.equal(generic.notify, true);
  assert.doesNotMatch(generic.notification.body, /不要出现/);
  assert.equal(generic.notification.title, 'Lagent');

  assert.throws(() => service.updateSettings({ quietHours: [{ start: '25:00', end: '07:00' }] }), /HH:MM/);
  assert.throws(() => service.updateSettings({ unexpected: true }), /未知字段/);
});

test('审批待确认进入 needs_you，决议后回到审批前状态', t => {
  const { service, events, ticket } = fixture(t);
  service.observe(ticket('t-1', 'working'));
  const approval = id => ({
    type: 'approval',
    id,
    threadId: 'th-1',
    payload: { approvalId: 'a-1', ticketId: 't-1', title: '需要访问项目文件', status: 'pending' }
  });
  service.observe(approval('a-pending'));
  const needs = service.list({ state: 'needs_you' })[0];
  assert.ok(needs);
  assert.equal(needs.ticketId, 't-1');
  assert.equal(events.filter(event => event.type === 'attention' && event.payload.notify).at(-1).payload.state, 'needs_you');

  service.observe({ ...approval('a-resolved'), payload: { approvalId: 'a-1', ticketId: 't-1', title: '需要访问项目文件', status: 'resolved', decision: 'allow_once' } });
  assert.equal(service.list({ state: 'needs_you' }).length, 0);
  assert.equal(service.list({ state: 'working' }).length, 1, '回到审批前的执行中');

  // 没有历史状态时，审批结束落到空闲，而不是假装完成。
  const other = fixture(t);
  other.service.observe({ type: 'approval', id: 'x', threadId: 'th-x', payload: { approvalId: 'a-9', status: 'pending' } });
  other.service.observe({ type: 'approval', id: 'y', threadId: 'th-x', payload: { approvalId: 'a-9', status: 'expired' } });
  assert.equal(other.service.list({ state: 'idle' }).length, 1);
});

test('状态与设置落库，重启后仍可读；全部已读清零', t => {
  const { store, service, events, ticket } = fixture(t);
  service.observe(ticket('t-1', 'awaiting_review'));
  service.updateSettings({ generic: true });
  const restarted = createAttentionService(store, {
    publish: event => events.push(event),
    now: () => Date.now(),
    projectOf: () => ''
  });
  assert.equal(restarted.list()[0].state, 'needs_you');
  assert.equal(restarted.settings().generic, true);
  assert.equal(restarted.unread(), 1);
  assert.deepEqual(restarted.ackAll(), { acked: 1, unread: 0 });
  assert.equal(events.at(-1).eventType, 'ack');
  assert.equal(restarted.snapshot().unread, 0);
});
