// 调参面板路由：声明文件、当前值、写回、历史与撤销、独立 HTML 导出；未开启时列表返回 enabled:false，写操作 403。
export function registerTuneRoutes(app, { tunes } = {}) {
  if (!tunes) throw new TypeError('调参路由需要调参服务');
  app.get('/api/work/projects/:id/tunes', (req, res) => res.json(tunes.list(req.params.id)));
  app.put('/api/work/projects/:id/tunes/schema', (req, res) => res.json(tunes.saveSchema(req.params.id, req.body?.schema)));
  app.put('/api/work/projects/:id/tunes/values', (req, res) => res.json(tunes.applyValues(req.params.id, req.body || {})));
  app.get('/api/work/projects/:id/tunes/history', (req, res) => res.json(tunes.history(req.params.id)));
  app.post('/api/work/projects/:id/tunes/undo', (req, res) => res.json(tunes.undo(req.params.id, typeof req.body?.historyId === 'string' ? req.body.historyId : '')));
  app.get('/api/work/projects/:id/tunes/export', (req, res) => res.json(tunes.exportHtml(req.params.id)));
}
