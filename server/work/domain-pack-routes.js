// 领域专家包路由（LAGENT_DOMAIN_PACKS=1 默认关闭；关闭时列表返回 enabled:false，其余接口 403）。
export function registerDomainPackRoutes(app, { domainPacks } = {}) {
  if (!domainPacks) throw new TypeError('领域包路由需要领域包服务');
  const handle = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };
  app.get('/api/work/domain-packs', (_req, res) => res.json(domainPacks.listPacks()));
  app.get('/api/work/domain-packs/routes', handle((req, res) => res.json(domainPacks.routes({ ticketId: req.query?.ticketId, limit: Number(req.query?.limit) || 50 }))));
  app.post('/api/work/domain-packs/route', handle(async (req, res) => res.json(await domainPacks.route(req.body || {}))));
  app.post('/api/work/domain-packs/reassign', handle((req, res) => res.json(domainPacks.reassign(req.body || {}))));
  app.post('/api/work/domain-packs/install', handle((req, res) => res.status(201).json(domainPacks.install(req.body || {}))));
  app.get('/api/work/domain-packs/:id', handle((req, res) => res.json(domainPacks.getPack(req.params.id))));
  app.get('/api/work/domain-packs/:id/mapping', handle((req, res) => res.json(domainPacks.mapping(req.params.id))));
  app.get('/api/work/domain-packs/:id/qa', handle((req, res) => res.json(domainPacks.qaContract(req.params.id))));
  app.delete('/api/work/domain-packs/:id', handle((req, res) => res.json(domainPacks.remove(req.params.id))));
}
