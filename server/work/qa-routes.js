// 验收引擎路由（LAGENT_QA_ENGINE=1）：契约核对、验收流水线、返工指令、证据包与 Merge-ready 清单；关闭时 403。
export function registerQaRoutes(app, { qa, dispatchRework = null } = {}) {
  if (!qa) throw new TypeError('验收引擎路由需要验收服务');
  const handle = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };
  app.get('/api/work/qa', (_req, res) => res.json(qa.status()));
  app.post('/api/work/qa/audit', handle((req, res) => res.json(qa.audit(req.body || {}))));
  app.post('/api/work/qa/run', handle(async (req, res) => res.json(await qa.run(req.body || {}))));
  app.post('/api/work/qa/rework', handle((req, res) => res.json(qa.rework(req.body || {}))));
  app.post('/api/work/qa/evidence', handle((req, res) => res.json(qa.evidence(req.body || {}))));
  app.post('/api/work/qa/merge-ready', handle((req, res) => res.json(qa.mergeReady(req.body || {}))));
  app.post('/api/work/tickets/:id/qa/run', handle(async (req, res) => res.json(await qa.runForTicket(req.params.id, req.body || {}))));
  app.post('/api/work/tickets/:id/qa/rework', handle(async (req, res) => {
    const result = qa.rework(req.body || {});
    if (result.exceeded) return res.status(409).json({ ...result, error: result.message });
    if (req.body?.apply === true && typeof dispatchRework === 'function') {
      try {
        await dispatchRework(req.params.id, result.instruction);
        return res.json({ ...result, applied: true, ticketId: req.params.id });
      } catch (cause) {
        return res.status(409).json({ ...result, applied: false, error: `返工未能回派：${cause?.message || cause}` });
      }
    }
    res.json({ ...result, applied: false, ticketId: req.params.id });
  }));
}
