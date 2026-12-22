// 公开基线路由（LAGENT_EVAL_BASELINE=1 默认关闭；关闭时读列表返回 enabled:false，写/比对/发布门禁 403）。
export function registerEvalBaselineRoutes(app, { baseline } = {}) {
  if (!baseline) throw new TypeError('基线路由需要基线服务');
  const handle = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };
  app.get('/api/work/eval-baseline', (_req, res) => res.json(baseline.status()));
  app.get('/api/work/eval-baseline/tasks', (_req, res) => res.json(baseline.tasks()));
  app.get('/api/work/eval-baseline/invariants', (_req, res) => res.json(baseline.invariants()));
  app.post('/api/work/eval-baseline/compare', handle((req, res) => res.json(baseline.compare(req.body || {}))));
  app.post('/api/work/eval-baseline/release-gate', handle((req, res) => res.json(baseline.releaseGate(req.body || {}))));
}
