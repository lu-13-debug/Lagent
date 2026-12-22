// 会话终端路由：行式命令，白名单只读直跑，其余命令逐条走审批中心；未开启时只返回 enabled:false。
export function registerSessionTerminalRoutes(app, { terminal } = {}) {
  if (!terminal) throw new TypeError('会话终端路由需要终端服务');
  app.get('/api/work/projects/:id/terminal', (req, res) => {
    res.json(terminal.list(req.params.id, String(req.query?.sessionId || 'default')));
  });
  app.post('/api/work/projects/:id/terminal/exec', async (req, res, next) => {
    try {
      res.json(await terminal.input(req.params.id, { line: req.body?.line, sessionId: req.body?.sessionId }));
    } catch (error) { next(error); }
  });
  app.get('/api/work/projects/:id/terminal/sessions/:sessionId', async (req, res, next) => {
    try {
      res.json(await terminal.refresh(req.params.id, req.params.sessionId));
    } catch (error) { next(error); }
  });
  app.post('/api/work/projects/:id/terminal/reset', (req, res) => {
    res.json(terminal.reset(req.params.id, req.body?.sessionId));
  });
}
