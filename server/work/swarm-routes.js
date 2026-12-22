// Swarm v2 路由：规划分析、合并冲突检测与失败降级；未开启时只返回状态，其余 403。
export function registerSwarmRoutes(app, { swarm } = {}) {
  if (!swarm) throw new TypeError('Swarm 路由需要 Swarm 服务');
  app.get('/api/work/swarm', (_req, res) => res.json(swarm.status()));
  app.post('/api/work/projects/:id/swarm/analyze', (req, res) => {
    res.json(swarm.analyze(req.params.id, req.body || {}));
  });
  app.post('/api/work/swarm/conflicts', (req, res) => {
    res.json(swarm.conflicts(req.body || {}));
  });
  app.post('/api/work/swarm/degrade', (req, res) => {
    res.json(swarm.degrade(req.body || {}));
  });
}
