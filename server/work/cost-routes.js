// 成本闸门与缓存工程路由（LAGENT_COST_GUARD=1 默认关闭；关闭时除状态外均 403）。
export function registerCostRoutes(app, { cost } = {}) {
  if (!cost) throw new TypeError('成本闸门路由需要成本服务');
  const handle = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };
  app.get('/api/work/cost', (_req, res) => res.json(cost.status()));
  app.get('/api/work/cost/key-pool', (_req, res) => res.json({ enabled: cost.enabled, ...cost.keyPoolPolicy() }));
  app.post('/api/work/cost/check', handle((req, res) => res.json(cost.check(req.body || {}))));
  app.post('/api/work/cost/confirm', handle((req, res) => res.json(cost.confirm(req.body || {}))));
  app.post('/api/work/cost/clear', handle((req, res) => res.json(cost.clear(req.body || {}))));
  app.post('/api/work/cost/cache/analyze', handle((req, res) => res.json(cost.cacheAnalyze(req.body || {}))));
  app.post('/api/work/cost/prompt/plan', handle((req, res) => res.json(cost.planPrompt(req.body || {}))));
  app.post('/api/work/cost/stage-route', handle((req, res) => res.json(cost.stageRoute(req.body || {}))));
  app.post('/api/work/tickets/:id/cost/check', handle((req, res) => res.json(cost.check({ ...(req.body || {}), ticketId: req.params.id }))));
}
