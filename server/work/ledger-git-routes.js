// 账本 Git 同步路由（LAGENT_LEDGER_GIT=1 默认关闭；关闭时状态 enabled:false，检查/同步 403）。
export function registerLedgerGitRoutes(app, { ledgerGit } = {}) {
  if (!ledgerGit) throw new TypeError('账本 Git 路由需要服务');
  const handle = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };
  app.get('/api/work/ledger-git', (_req, res) => res.json(ledgerGit.status()));
  app.post('/api/work/ledger-git/inspect', handle((req, res) => res.json(ledgerGit.inspect(req.body || {}))));
  app.post('/api/work/ledger-git/sync', handle((req, res) => res.json(ledgerGit.sync(req.body || {}))));
}
