// 注意力收件箱、审批硬安全、失败统计与预设/向导路由（默认关闭，LAGENT_INBOX=1；关闭时动作返回 403）。
export function registerInboxRoutes(app, { inbox } = {}) {
  if (!inbox) throw new TypeError('收件箱路由需要收件箱服务');
  const handle = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };
  app.get('/api/work/inbox', (_req, res) => res.json(inbox.status()));
  app.get('/api/work/inbox/presets', (_req, res) => res.json(inbox.presets()));
  app.post('/api/work/inbox/presets/:id/apply', handle((req, res) => res.json(inbox.applyPreset(req.params.id, req.body || {}))));
  app.post('/api/work/inbox/batch-approve', handle((req, res) => res.json(inbox.batchApprove(req.body || {}))));
  app.get('/api/work/inbox/approvals/:id/card', handle((req, res) => res.json({ card: inbox.decisionCard(req.params.id) })));
  app.post('/api/work/inbox/approvals/:id/resolve', handle((req, res) => res.json(inbox.resolveApproval(req.params.id, req.body?.decision, req.body || {}))));
  app.get('/api/work/inbox/failures', (req, res) => res.json(inbox.failures({ projectId: req.query?.projectId, limit: Number(req.query?.limit) || 100 })));
  app.post('/api/work/inbox/failures/:ticketId/recover', handle(async (req, res) => res.json(await inbox.recover({ ...(req.body || {}), ticketId: req.params.ticketId }))));
  app.get('/api/work/onboarding', (_req, res) => res.json(inbox.onboarding()));
  app.post('/api/work/onboarding/step', handle((req, res) => res.json(inbox.completeStep(req.body || {}))));
  app.post('/api/work/onboarding/reset', handle((_req, res) => res.json(inbox.resetOnboarding())));
  // 聚合项列表按 type/projectId 过滤；GET /api/work/inbox 只返回开关与计数概览。
  app.get('/api/work/inbox/items', (req, res) => res.json(inbox.list({ projectId: req.query?.projectId, type: req.query?.type, limit: Number(req.query?.limit) || 100 })));
}
