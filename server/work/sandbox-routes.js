// 沙箱配置与节点能力路由（LAGENT_SANDBOX_PROFILES=1 默认关闭；关闭时状态返回 enabled:false，写/规划/路由 403）。
export function registerSandboxRoutes(app, { sandbox } = {}) {
  if (!sandbox) throw new TypeError('沙箱路由需要沙箱服务');
  const handle = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };
  app.get('/api/work/sandbox', (_req, res) => res.json(sandbox.status()));
  app.get('/api/work/sandbox/profiles', (_req, res) => res.json(sandbox.profiles()));
  app.post('/api/work/sandbox/plan', handle((req, res) => res.json(sandbox.plan(req.body || {}))));
  app.post('/api/work/sandbox/route', handle((req, res) => res.json(sandbox.route(req.body || {}))));
  app.get('/api/work/sandbox/nodes', handle((req, res) => res.json(sandbox.reportedNodes())));
}
