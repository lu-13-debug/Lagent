// 全局搜索路由：`GET /api/work/search?q=&sources=&projectId=&limit=` 与 `POST /api/work/search/rebuild`。
export function registerGlobalSearchRoutes(app, { search } = {}) {
  if (!search) throw new TypeError('全局搜索路由需要搜索服务');
  app.get('/api/work/search', (req, res) => {
    const sources = typeof req.query?.sources === 'string' && req.query.sources.trim() ? req.query.sources.split(',').map(item => item.trim()).filter(Boolean) : [];
    res.json(search.search({ q: req.query?.q, sources, projectId: req.query?.projectId, limit: req.query?.limit }));
  });
  app.post('/api/work/search/rebuild', (_req, res) => res.json(search.rebuild()));
}
