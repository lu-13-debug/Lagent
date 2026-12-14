import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Store } from './store.js';
import { createEventTriggerService, EVENT_KIND } from './work/event-triggers.js';

function fixture(t, { adapters = {}, failFor = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-events-'));
  const store = new Store(dir);
  const commands = [];
  let sequence = 0;
  const engine = {
    bootstrap: () => ({ agents: [{ id: 'model', status: 'available' }] }),
    command(input) {
      commands.push(input);
      if (failFor.includes(input.title)) { const error = new Error('执行器不可用'); error.status = 503; throw error; }
      sequence += 1;
      return { id: `t${sequence}`, status: 'awaiting_review', title: input.title };
    }
  };
  const service = createEventTriggerService({ store, engine, adapters });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { store, service, commands };
}

test('重复事件只建一次建议工单，且永不自动执行', t => {
  const f = fixture(t);
  const first = f.service.ingest('email', [{ id: 'msg-1', at: '2026-12-13T10:00:00.000Z', subject: '客户来信', text: '请整理需求' }]);
  assert.equal(first.accepted, 1);
  assert.equal(first.tickets.length, 1);
  assert.equal(f.commands.length, 1);
  assert.equal(f.commands[0].autoRun, false, '事件入口默认只生成建议工单');
  assert.match(f.commands[0].text, /客户来信/);

  const replay = f.service.ingest('email', [{ id: 'msg-1', at: '2026-12-13T10:00:00.000Z', subject: '客户来信', text: '请整理需求' }]);
  assert.equal(replay.duplicates, 1);
  assert.equal(replay.tickets.length, 0);
  assert.equal(f.commands.length, 1);
  assert.equal(f.store.list(EVENT_KIND).length, 1);
});

test('乱序到达：旧事件标 late 但仍只处理一次，游标停在最新时间', t => {
  const f = fixture(t);
  f.service.ingest('calendar', [{ id: 'evt-2', at: '2026-12-13T10:00:00.000Z', title: '评审会' }]);
  const late = f.service.ingest('calendar', [
    { id: 'evt-1', at: '2026-12-13T09:00:00.000Z', title: '准备材料' },
    { id: 'evt-2', at: '2026-12-13T10:00:00.000Z', title: '评审会' }
  ]);
  assert.equal(late.late, 1);
  assert.equal(late.duplicates, 1);
  assert.equal(late.tickets.length, 1);
  assert.equal(f.store.get('work-event-cursor', 'calendar').lastAt, '2026-12-13T10:00:00.000Z');
});

test('事件洪峰：单批有上限，超出部分延后且服务不抛错', t => {
  const f = fixture(t);
  const events = Array.from({ length: 80 }, (_, index) => ({ id: `flood-${index}`, at: '2026-12-13T10:00:00.000Z', title: `事件 ${index}` }));
  const result = f.service.ingest('email', events);
  assert.ok(result.tickets.length <= 20, '单批建单上限 20');
  assert.ok(result.dropped >= 60, '超出部分延后');
  assert.equal(result.accepted, result.tickets.length);
  assert.equal(f.commands.length, result.tickets.length);
});

test('单条事件失败不影响同批其他事件，失败记录不含正文', t => {
  const f = fixture(t, { failFor: ['坏事件'] });
  const result = f.service.ingest('email', [
    { id: 'bad-1', title: '坏事件', text: '包含客户原文的正文' },
    { id: 'good-1', title: '好事件' }
  ]);
  assert.equal(result.failed, 1);
  assert.equal(result.tickets.length, 1);
  assert.equal(result.errors.length, 1);
  const failed = f.store.list(EVENT_KIND).find(row => row.status === 'failed');
  assert.ok(failed);
  assert.doesNotMatch(JSON.stringify(failed), /包含客户原文的正文/);
  assert.equal(failed.eventId, 'bad-1');
});

test('邮件/日历默认不可用；适配器拉取失败只降级不抛错', async t => {
  const f = fixture(t, { adapters: { email: { available: true, pull: async () => { throw new Error('imap 连接超时 token=secret'); } } } });
  const sources = f.service.sources();
  assert.equal(sources.find(row => row.source === 'email').available, true);
  const calendar = sources.find(row => row.source === 'calendar');
  assert.equal(calendar.available, false);
  assert.match(calendar.reason, /未配置适配器/);
  assert.equal(sources.find(row => row.source === 'file').available, true);
  const pulled = await f.service.pull('email');
  assert.equal(pulled.available, false);
  assert.match(pulled.error, /imap 连接超时/);
  assert.equal((await f.service.pull('calendar')).available, false);
});

test('适配器正常拉取时走同一套去重与建单逻辑', async t => {
  const f = fixture(t, { adapters: { calendar: { available: true, pull: async () => [{ id: 'c-1', title: '周会' }, { id: 'c-1', title: '周会' }] } } });
  const pulled = await f.service.pull('calendar');
  assert.equal(pulled.available, true);
  assert.equal(pulled.tickets.length, 1);
  assert.equal(pulled.duplicates, 1);
  assert.equal(f.commands[0].autoRun, false);
});
