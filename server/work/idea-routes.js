// 想法收件箱路由：收件 → 编译草稿 → 确认派单；失败任务反馈返工有轮次上限。
export function registerIdeaRoutes(app, { ideas, engine } = {}) {
  if (!ideas || !engine) throw new TypeError('想法收件箱路由需要想法服务与引擎');
  app.get('/api/work/projects/:id/ideas', (req, res) => res.json(ideas.list(req.params.id)));
  app.post('/api/work/projects/:id/ideas', (req, res) => res.status(201).json({ idea: ideas.add(req.params.id, req.body || {}) }));
  app.delete('/api/work/projects/:id/ideas/:ideaId', (req, res) => res.json(ideas.remove(req.params.id, req.params.ideaId)));
  app.post('/api/work/projects/:id/ideas/merge', (req, res) => res.json(ideas.merge(req.params.id, req.body?.ids)));
  app.post('/api/work/projects/:id/ideas/:ideaId/compile', async (req, res) => res.json({ idea: await ideas.compile(req.params.id, req.params.ideaId) }));
  app.post('/api/work/projects/:id/ideas/:ideaId/confirm', async (req, res) => {
    const body = req.body || {};
    const confirmed = ideas.confirm(req.params.id, req.params.ideaId, body.draft);
    let chatId = typeof body.chatId === 'string' && body.chatId.trim() ? body.chatId.trim() : '';
    if (!chatId) {
      const created = engine.createProjectChat(req.params.id, { executorId: 'model' });
      chatId = created.chat?.id || created.id;
    }
    const result = await engine.projectChatMessages(chatId, {
      text: confirmed.text,
      ...(confirmed.references.length ? { references: confirmed.references } : {})
    });
    const tickets = Array.isArray(result) ? result : [result];
    const idea = ideas.markDispatched(req.params.id, req.params.ideaId, tickets[0]?.id || '');
    res.status(201).json({ idea, chatId, ticket: tickets[0] || null, tickets, conversationId: tickets[0]?.conversationId || null });
  });
  app.post('/api/work/ideas/feedback', (req, res) => {
    const result = ideas.feedback(req.body || {}, (ticketId, feedback) => engine.action(ticketId, 'retry', { feedback }));
    res.json(result);
  });
}
