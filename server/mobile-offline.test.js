import test from 'node:test';
import assert from 'node:assert/strict';
import { createMobileOfflineService, mobileOfflineEnabled, MOBILE_OFFLINE_FLAG } from './work/mobile-offline.js';

function memoryStore() {
  const buckets = new Map();
  const bucket = kind => { if (!buckets.has(kind)) buckets.set(kind, new Map()); return buckets.get(kind); };
  return {
    get: (kind, id) => bucket(kind).get(id) || null,
    list: kind => [...bucket(kind).values()],
    put: (kind, row) => { bucket(kind).set(row.id, { ...row }); return row; },
    delete: (kind, id) => bucket(kind).delete(id)
  };
}

test('移动离线队列默认关闭：状态 enabled:false，入队 403', () => {
  assert.equal(mobileOfflineEnabled({}), false);
  assert.equal(mobileOfflineEnabled({ [MOBILE_OFFLINE_FLAG]: '1' }), true);
  const service = createMobileOfflineService({ store: memoryStore(), environment: {} });
  assert.equal(service.status('u1').enabled, false);
  assert.throws(() => service.enqueue('u1', { clientId: 'c1-1234', text: '速记' }), error => error.status === 403 && error.code === 'MOBILE_OFFLINE_DISABLED');
  assert.throws(() => service.list('u1'), error => error.status === 403);
});

test('离线速记/想法幂等入队与批量同步，只允许无副作用输入', () => {
  const service = createMobileOfflineService({ store: memoryStore(), environment: { [MOBILE_OFFLINE_FLAG]: '1' } });
  assert.equal(service.status('u1').queueOnly, true);
  assert.throws(() => service.enqueue('u1', { clientId: 'abc', text: '短 id' }), error => error.code === 'MOBILE_OFFLINE_CLIENT_ID_REQUIRED');
  assert.throws(() => service.enqueue('u1', { clientId: 'client-1', text: '   ' }), error => error.code === 'MOBILE_OFFLINE_EMPTY');
  const created = service.enqueue('u1', { clientId: 'client-1', type: 'idea', text: '给周报加图表', projectId: 'p1', createdAt: '2026-12-21T08:00:00.000Z' });
  assert.equal(created.queued, true);
  assert.equal(created.item.status, 'pending');
  assert.equal(created.item.createdAt, '2026-12-21T08:00:00.000Z');
  const duplicate = service.enqueue('u1', { clientId: 'client-1', text: '重复内容不会覆盖' });
  assert.equal(duplicate.idempotent, true);
  assert.equal(duplicate.queued, false);
  assert.equal(duplicate.item.text, '给周报加图表');
  assert.equal(service.list('u1', { status: 'all' }).items.length, 1);
  assert.equal(service.list('u2').items.length, 0, '不同账号/设备的数据隔离');

  const synced = service.sync('u1', {
    deviceId: 'dev-1',
    items: [
      { clientId: 'client-1', type: 'idea', text: '给周报加图表', projectId: 'p1' },
      { clientId: 'client-2', type: 'voice', text: '语音转写的待办：确认合同', projectId: 'p1' },
      { clientId: 'x', type: 'note', text: 'clientId 太短会被逐项拒绝' }
    ]
  });
  assert.equal(synced.accepted.length, 1);
  assert.equal(synced.duplicates.length, 1);
  assert.equal(synced.rejected.length, 1);
  assert.equal(synced.rejected[0].index, 2);
  assert.equal(service.status('u1').counts.pending, 2);
  assert.throws(() => service.sync('u1', { items: new Array(51).fill({ clientId: 'c-1234', text: 'x' }) }), error => error.code === 'MOBILE_OFFLINE_BATCH_TOO_LARGE');
});

test('离线队列投递到想法收件箱或丢弃，离开 pending 后不可重复投递', () => {
  const store = memoryStore();
  let ideaEnabled = false;
  const added = [];
  const ideas = {
    get enabled() { return ideaEnabled; },
    add: (projectId, input) => { const id = `idea-${added.length + 1}`; added.push({ id, projectId, input }); return { id }; }
  };
  const service = createMobileOfflineService({ store, environment: { [MOBILE_OFFLINE_FLAG]: '1' }, ideas });
  const one = service.enqueue('u1', { clientId: 'client-a', type: 'voice', text: '语音速记：周五发布', projectId: 'p1' }).item;
  const noProject = service.enqueue('u1', { clientId: 'client-b', type: 'note', text: '没有项目' }).item;
  assert.throws(() => service.apply('u1', { ids: [one.id], action: 'deliver' }), error => error.status === 409 && error.code === 'IDEA_INBOX_DISABLED');
  ideaEnabled = true;
  assert.throws(() => service.apply('u1', { ids: [noProject.id], action: 'deliver' }), error => error.code === 'MOBILE_OFFLINE_PROJECT_REQUIRED');
  const delivered = service.apply('u1', { ids: [one.id], action: 'deliver' });
  assert.equal(delivered.items[0].status, 'delivered');
  assert.equal(delivered.items[0].ideaId, 'idea-1');
  assert.deepEqual(added, [{ id: 'idea-1', projectId: 'p1', input: { text: '语音速记：周五发布', source: 'voice', references: [] } }]);
  assert.throws(() => service.apply('u1', { ids: [one.id], action: 'deliver' }), error => error.status === 404);
  const discarded = service.apply('u1', { ids: [noProject.id], action: 'discard' });
  assert.equal(discarded.items[0].status, 'discarded');
  assert.equal(service.status('u1').counts.pending, 0);
  assert.deepEqual(service.status('u1').counts, { pending: 0, delivered: 1, discarded: 1 });
  assert.throws(() => service.apply('u1', { ids: [], action: 'discard' }), error => error.status === 400);
  assert.throws(() => service.apply('u2', { ids: [one.id], action: 'discard' }), error => error.status === 404, '不能处理其他账号的条目');
});
