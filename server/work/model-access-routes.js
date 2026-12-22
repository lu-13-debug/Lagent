// 模型接入引导路由（LAGENT_MODEL_ACCESS=1 默认关闭；关闭时状态 enabled:false，动作 403）。
export function registerModelAccessRoutes(app, { modelAccess } = {}) {
  if (!modelAccess) throw new TypeError('模型接入路由需要服务');
  const handle = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };
  app.get('/api/work/model-access', (_req, res) => res.json(modelAccess.status()));
  app.get('/api/work/model-access/tools', (_req, res) => res.json(modelAccess.tools()));
  app.post('/api/work/model-access/snippets', handle((req, res) => res.json(modelAccess.snippets(req.body || {}))));
  app.post('/api/work/model-access/test', handle((req, res) => res.json(modelAccess.testTarget(req.body || {}))));
  app.post('/api/work/model-access/usage', handle((req, res) => res.status(201).json(modelAccess.recordUsage(req.body || {}))));
  app.get('/api/work/model-access/gateway', (_req, res) => res.json(modelAccess.gatewayStatus()));
  app.post('/api/work/model-access/gateway/start', handle((req, res) => res.json(modelAccess.startGateway(req.body || {}))));
  app.post('/api/work/model-access/gateway/stop', handle((req, res) => res.json(modelAccess.stopGateway())));
}
