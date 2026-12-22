// 外部会话补充操作与项目会话设置路由（WP5/WP6 遗留）；关闭时动作接口由服务层返回 403。
export function registerSessionActionsRoutes(app, { actions } = {}) {
  if (!actions) throw new TypeError('会话操作路由需要 actions 服务');
  const handle = fn => async (req, res, next) => { try { await fn(req, res); } catch (error) { next(error); } };
  const bodyOf = req => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});
  app.get('/api/work/session-actions', handle((_req, res) => res.json(actions.status())));
  app.post('/api/work/session-actions/archive', handle((req, res) => res.json(actions.archive(bodyOf(req)))));
  app.post('/api/work/session-actions/open-location', handle((req, res) => res.json(actions.openLocation(bodyOf(req)))));
  app.post('/api/work/session-actions/new-task', handle((req, res) => res.json(actions.createTask(bodyOf(req)))));
  app.post('/api/work/session-actions/handoff', handle((req, res) => res.json(actions.handoff(bodyOf(req)))));
  app.get('/api/work/projects/:id/session-settings', handle((req, res) => res.json(actions.projectSettings(req.params.id))));
  app.put('/api/work/projects/:id/session-settings', handle((req, res) => res.json(actions.projectSettings(req.params.id, bodyOf(req)))));
}
