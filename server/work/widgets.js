import { createHash } from 'node:crypto';

// 小组件目录与布局（LAGENT_WIDGETS=1 默认关闭；组件是声明式数据卡片，不接受任意 HTML/脚本或远程代码）。
export const WIDGETS_FLAG = 'LAGENT_WIDGETS';
export const WIDGETS_SCHEMA = 'lagent.widgets/1';
export const widgetsEnabled = environment => String(environment?.[WIDGETS_FLAG] ?? '').trim() === '1';
export const WIDGET_MAX = 12;
export const WIDGET_SIZES = Object.freeze(['1x1', '2x1', '2x2']);

export const WIDGET_CATALOG = Object.freeze([
  { id: 'attention', name: '需要你', kind: 'status', defaultSize: '2x1', description: '待审批、提问、失败与预算告警的聚合数量', dataSource: 'inbox' },
  { id: 'usage', name: '用量与成本', kind: 'metric', defaultSize: '2x1', description: '近期 Token 与成本概览', dataSource: 'usage' },
  { id: 'nodes', name: '本机节点', kind: 'status', defaultSize: '1x1', description: '在线节点数量与最近心跳', dataSource: 'nodes' },
  { id: 'routines', name: '定时任务', kind: 'list', defaultSize: '2x1', description: '定时任务启用与最近运行状态', dataSource: 'routines' },
  { id: 'quick-capture', name: '快捷速记', kind: 'action', defaultSize: '1x1', description: '一键录入想法或速记，离线时保存在本机', dataSource: 'ideas' }
]);

const fail = (message, status = 400, code = 'WIDGETS_ERROR') => Object.assign(new Error(message), { status, code });
const text = (value, max = 100) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const clientKey = clientId => `wl-${createHash('sha256').update(clientId).digest('hex').slice(0, 24)}`;
const defaultLayout = () => WIDGET_CATALOG.slice(0, 3).map((item, index) => ({ id: item.id, size: item.defaultSize, order: index }));

export function normalizeLayout(input) {
  if (!Array.isArray(input)) throw fail('widgets 必须是数组', 400, 'WIDGETS_LAYOUT_INVALID');
  if (input.length > WIDGET_MAX) throw fail(`最多放置 ${WIDGET_MAX} 个小组件`, 400, 'WIDGETS_LAYOUT_TOO_LARGE');
  const known = new Set(WIDGET_CATALOG.map(item => item.id));
  const seen = new Set();
  const widgets = [];
  for (const raw of input) {
    const id = text(raw?.id, 60);
    if (!known.has(id)) throw fail(`未知的小组件：${id || '空'}`, 400, 'WIDGET_UNKNOWN');
    if (seen.has(id)) throw fail(`重复的小组件：${id}`, 400, 'WIDGET_DUPLICATE');
    seen.add(id);
    const size = WIDGET_SIZES.includes(raw?.size) ? raw.size : (WIDGET_CATALOG.find(item => item.id === id)?.defaultSize || '1x1');
    const order = Number.isFinite(Number(raw?.order)) ? Number(raw.order) : widgets.length;
    widgets.push({ id, size, order });
  }
  return widgets.sort((left, right) => left.order - right.order || left.id.localeCompare(right.id)).map((item, index) => ({ ...item, order: index }));
}

export function createWidgetService({ store = null, providers = {}, environment = {}, enabled, now = () => new Date().toISOString() } = {}) {
  const on = enabled === undefined ? widgetsEnabled(environment) : enabled === true;
  const requireOn = () => { if (!on) throw fail('小组件未启用（LAGENT_WIDGETS=1）', 403, 'WIDGETS_DISABLED'); };
  const cleanClient = clientId => {
    const value = text(clientId, 120);
    if (!value) throw fail('需要 clientId 标识小组件宿主', 400, 'WIDGETS_CLIENT_REQUIRED');
    return value;
  };
  function layoutOf(clientId) {
    if (!store) return defaultLayout();
    const row = store.get('widget-layout', clientKey(clientId));
    return row && Array.isArray(row.widgets) ? row.widgets : defaultLayout();
  }
  return {
    enabled: on,
    status() {
      return {
        enabled: on, flag: WIDGETS_FLAG, schema: WIDGETS_SCHEMA,
        catalogCount: WIDGET_CATALOG.length, builtinIds: WIDGET_CATALOG.map(item => item.id),
        maxWidgets: WIDGET_MAX, sizes: [...WIDGET_SIZES], declaredDataOnly: true,
        arbitraryHtmlAllowed: false, remoteCodeAllowed: false, generatedAt: now()
      };
    },
    catalog() {
      return { enabled: on, schema: WIDGETS_SCHEMA, catalog: WIDGET_CATALOG.map(item => ({ ...item })), total: WIDGET_CATALOG.length };
    },
    layout({ clientId } = {}) {
      const client = cleanClient(clientId);
      const widgets = layoutOf(client);
      return { enabled: on, clientId: client, widgets, total: widgets.length };
    },
    saveLayout({ clientId, widgets } = {}) {
      requireOn();
      const client = cleanClient(clientId);
      const normalized = normalizeLayout(widgets);
      if (store) store.put('widget-layout', { id: clientKey(client), clientId: client, widgets: normalized, updatedAt: now() });
      return { enabled: true, clientId: client, widgets: normalized, total: normalized.length, savedAt: now() };
    },
    resetLayout({ clientId } = {}) {
      requireOn();
      const client = cleanClient(clientId);
      if (store) store.delete('widget-layout', clientKey(client));
      const widgets = defaultLayout();
      return { enabled: true, clientId: client, widgets, total: widgets.length, reset: true };
    },
    data({ clientId } = {}) {
      const client = cleanClient(clientId);
      const widgets = layoutOf(client).map(item => {
        const meta = WIDGET_CATALOG.find(entry => entry.id === item.id);
        const provider = providers?.[item.id] || providers?.[meta?.dataSource];
        let data;
        let available = typeof provider === 'function';
        if (available) {
          try { data = provider({ clientId: client }); }
          catch { available = false; data = null; }
        }
        return {
          id: item.id, size: item.size, order: item.order,
          name: meta?.name || item.id, kind: meta?.kind || 'status', description: meta?.description || '',
          available, ...(available ? { data } : { reason: '数据源未接入或暂不可用' })
        };
      });
      return { enabled: on, clientId: client, widgets, generatedAt: now() };
    }
  };
}
