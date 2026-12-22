// Skill 捕获路由：任务成功后提炼草稿，人工编辑/启用/回滚；未开启时列表返回 enabled:false，其余 403。
export function registerSkillCaptureRoutes(app, { capture } = {}) {
  if (!capture) throw new TypeError('Skill 捕获路由需要捕获服务');
  const scopeOf = req => (String(req.query?.scope || req.body?.scope || '') === 'global' ? 'global' : 'project');

  app.get('/api/work/projects/:id/skills/captured', (req, res) => res.json(capture.list(req.params.id)));
  app.get('/api/work/skills/captured/templates', (_req, res) => res.json(capture.templates()));
  app.get('/api/work/projects/:id/skills/captured/recommend', (req, res) => {
    res.json(capture.recommend(req.params.id, { goal: String(req.query?.goal || ''), limit: Number(req.query?.limit) || 5 }));
  });
  app.post('/api/work/projects/:id/skills/captured/templates', (req, res) => {
    res.status(201).json({ skill: capture.installTemplate(req.params.id, 'swarm', req.body || {}) });
  });
  app.post('/api/work/projects/:id/skills/captured/capture', async (req, res) => {
    const skill = await capture.capture(req.params.id, { ...(req.body || {}), ticketId: req.body?.ticketId });
    res.status(201).json({ skill });
  });
  app.put('/api/work/projects/:id/skills/captured/:slug', (req, res) => {
    res.json({ skill: capture.save(req.params.id, req.params.slug, { ...(req.body || {}), scope: scopeOf(req) }) });
  });
  app.get('/api/work/projects/:id/skills/captured/:slug/history', (req, res) => {
    res.json(capture.history(req.params.id, req.params.slug, scopeOf(req)));
  });
  app.post('/api/work/projects/:id/skills/captured/:slug/enable', (req, res) => {
    res.json({ skill: capture.enable(req.params.id, req.params.slug, scopeOf(req)) });
  });
  app.post('/api/work/projects/:id/skills/captured/:slug/disable', (req, res) => {
    res.json({ skill: capture.disable(req.params.id, req.params.slug, scopeOf(req)) });
  });
  app.post('/api/work/projects/:id/skills/captured/:slug/rollback', (req, res) => {
    res.json({ skill: capture.rollback(req.params.id, req.params.slug, req.body?.versionId, scopeOf(req)) });
  });
  app.delete('/api/work/projects/:id/skills/captured/:slug', (req, res) => {
    res.json(capture.remove(req.params.id, req.params.slug, scopeOf(req)));
  });
  app.get('/api/work/projects/:id/skills/captured/:slug/skill.md', (req, res) => {
    const skill = capture.get(req.params.id, req.params.slug, scopeOf(req));
    const front = `---\nname: ${skill.slug}\ndescription: ${skill.description}\n---\n\n`;
    res.type('text/markdown; charset=utf-8').setHeader('Content-Disposition', `inline; filename="${skill.slug}-SKILL.md"`);
    res.send(front + skill.body + '\n');
  });
}
