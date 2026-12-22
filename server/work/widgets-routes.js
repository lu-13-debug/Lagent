// 小组件路由（LAGENT_WIDGETS=1 默认关闭；关闭时列表返回 enabled:false，保存/重置 403）。
export function registerWidgetRoutes(app, { widgets } = {}) {
  if (!widgets) throw new TypeError('小组件路由需要服务');
  const handle = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };
  app.get('/api/work/widgets', (_req, res) => res.json(widgets.status()));
  app.get('/api/work/widgets/catalog', (_req, res) => res.json(widgets.catalog()));
  app.get('/api/work/widgets/layout', handle((req, res) => res.json(widgets.layout({ clientId: req.query?.clientId }))));
  app.post('/api/work/widgets/layout', handle((req, res) => res.json(widgets.saveLayout(req.body || {}))));
  app.delete('/api/work/widgets/layout', handle((req, res) => res.json(widgets.resetLayout({ clientId: req.query?.clientId || req.body?.clientId }))));
  app.get('/api/work/widgets/data', handle((req, res) => res.json(widgets.data({ clientId: req.query?.clientId }))));
}
