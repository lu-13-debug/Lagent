import test from 'node:test';
import assert from 'node:assert/strict';
import { createWidgetService, normalizeLayout, widgetsEnabled, WIDGET_CATALOG, WIDGET_SIZES } from './work/widgets.js';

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

test('小组件默认关闭：状态 enabled:false，保存/重置 403，目录仍可只读获取', () => {
  assert.equal(widgetsEnabled({}), false);
  assert.equal(widgetsEnabled({ LAGENT_WIDGETS: '1' }), true);
  const service = createWidgetService({ store: memoryStore(), environment: {} });
  assert.equal(service.status().enabled, false);
  assert.equal(service.status().arbitraryHtmlAllowed, false);
  assert.equal(service.catalog().total, WIDGET_CATALOG.length);
  assert.equal(service.catalog().catalog.length, 5);
  assert.throws(() => service.saveLayout({ clientId: 'desk', widgets: [] }), error => error.status === 403 && error.code === 'WIDGETS_DISABLED');
  assert.throws(() => service.resetLayout({ clientId: 'desk' }), error => error.status === 403);
  assert.deepEqual(service.layout({ clientId: 'desk' }).widgets.map(item => item.id), ['attention', 'usage', 'nodes']);
});

test('布局校验：未知/重复/超限/非法尺寸，保存、重置与数据聚合隔离宿主', () => {
  const store = memoryStore();
  const service = createWidgetService({ store, environment: { LAGENT_WIDGETS: '1' }, providers: { attention: () => ({ total: 3 }), usage: () => { throw new Error('boom'); } } });
  const saved = service.saveLayout({ clientId: 'desktop-1', widgets: [{ id: 'usage', size: '2x2', order: 1 }, { id: 'attention', size: '2x1', order: 0 }, { id: 'quick-capture', size: 'bad' }] });
  assert.deepEqual(saved.widgets.map(item => item.id), ['attention', 'usage', 'quick-capture']);
  assert.equal(saved.widgets.find(item => item.id === 'quick-capture').size, '1x1', '非法尺寸回退默认');
  assert.equal(service.layout({ clientId: 'desktop-1' }).widgets.length, 3);
  assert.equal(service.layout({ clientId: 'desktop-2' }).widgets.length, 3);
  assert.deepEqual(service.layout({ clientId: 'desktop-2' }).widgets.map(item => item.id), ['attention', 'usage', 'nodes']);

  assert.throws(() => normalizeLayout([{ id: 'evil' }]), error => error.code === 'WIDGET_UNKNOWN');
  assert.throws(() => normalizeLayout([{ id: 'usage' }, { id: 'usage' }]), error => error.code === 'WIDGET_DUPLICATE');
  assert.throws(() => normalizeLayout(new Array(13).fill({ id: 'usage' })), error => error.code === 'WIDGETS_LAYOUT_TOO_LARGE');
  assert.throws(() => service.saveLayout({ widgets: [] }), error => error.code === 'WIDGETS_CLIENT_REQUIRED');
  assert.deepEqual(WIDGET_SIZES, ['1x1', '2x1', '2x2']);

  const data = service.data({ clientId: 'desktop-1' });
  assert.equal(data.widgets.length, 3);
  assert.deepEqual(data.widgets.find(item => item.id === 'attention').data, { total: 3 });
  const usage = data.widgets.find(item => item.id === 'usage');
  assert.equal(usage.available, false);
  assert.ok(usage.reason);
  const quick = data.widgets.find(item => item.id === 'quick-capture');
  assert.equal(quick.available, false);

  service.resetLayout({ clientId: 'desktop-1' });
  assert.deepEqual(service.layout({ clientId: 'desktop-1' }).widgets.map(item => item.id), ['attention', 'usage', 'nodes']);
});
