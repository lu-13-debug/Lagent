// 记忆底座路由（LAGENT_MEMORY_LEDGER=1 默认关闭；关闭时状态/只读返回 enabled:false，写与检索 403）。
export function registerMemoryLedgerRoutes(app, { memoryLedger } = {}) {
  if (!memoryLedger) throw new TypeError('记忆底座路由需要记忆底座服务');
  const handle = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };
  const off = (res, extra = {}) => res.json({ enabled: false, ...extra });
  app.get('/api/work/memory-ledger', (_req, res) => res.json(memoryLedger.status()));
  app.get('/api/work/memory-ledger/events', handle((req, res) => {
    if (!memoryLedger.enabled) return off(res, { events: [], total: 0 });
    const items = memoryLedger.events({ projectId: req.query?.projectId, includeInactive: req.query?.includeInactive === '1', limit: Number(req.query?.limit) || 200 });
    return res.json({ enabled: true, events: items, total: items.length });
  }));
  app.post('/api/work/memory-ledger/events', handle((req, res) => res.status(201).json(memoryLedger.append(req.body || {}))));
  app.post('/api/work/memory-ledger/search', handle((req, res) => res.json(memoryLedger.search(req.body || {}))));
  app.get('/api/work/memory-ledger/notes', handle((req, res) => {
    if (!memoryLedger.enabled) return off(res, { notes: [] });
    const notes = memoryLedger.notes({ projectId: req.query?.projectId, includeInactive: req.query?.includeInactive === '1', limit: Number(req.query?.limit) || 100 });
    return res.json({ enabled: true, notes, total: notes.length });
  }));
  app.post('/api/work/memory-ledger/notes', handle((req, res) => res.status(201).json(memoryLedger.curate(req.body || {}))));
  app.get('/api/work/memory-ledger/notes/:id', handle((req, res) => res.json(memoryLedger.note(req.params.id))));
  app.post('/api/work/memory-ledger/notes/:id/delete', handle((req, res) => res.json(memoryLedger.deleteNote({ ...(req.body || {}), noteId: req.params.id }))));
  app.post('/api/work/memory-ledger/correct', handle((req, res) => res.status(201).json(memoryLedger.correct(req.body || {}))));
  app.post('/api/work/memory-ledger/retract', handle((req, res) => res.json(memoryLedger.retract(req.body || {}))));
  app.post('/api/work/memory-ledger/erase', handle((req, res) => res.json(memoryLedger.erase(req.body || {}))));
  app.post('/api/work/memory-ledger/vectors', handle((req, res) => res.json(memoryLedger.setVector(req.body?.eventId, req.body?.vector))));
  app.get('/api/work/memory-ledger/suggestions', handle((req, res) => {
    if (!memoryLedger.enabled) return off(res, { mode: 'suggest', suggestions: [] });
    return res.json(memoryLedger.suggestions({ projectId: req.query?.projectId, limit: Number(req.query?.limit) || 50 }));
  }));
  app.post('/api/work/memory-ledger/suggestions', handle((req, res) => res.status(201).json(memoryLedger.suggest(req.body || {}))));
  app.post('/api/work/memory-ledger/suggestions/:id/accept', handle((req, res) => res.json(memoryLedger.acceptSuggestion({ ...(req.body || {}), id: req.params.id }))));
  app.get('/api/work/memory-ledger/eval-cases', handle((req, res) => {
    if (!memoryLedger.enabled) return off(res, { cases: [], total: 0 });
    return res.json(memoryLedger.evalCases());
  }));
}
