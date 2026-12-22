// 外部会话续聊路由：逐会话显式开启（POST），文本多轮、切换模型、停轮与关闭；SSE 推送统一事件。
// 只在注入 externalChat 服务（本机节点、非云端）时注册；关闭时列表返回 enabled:false，写操作 403。
export function registerExternalChatRoutes(app, { externalChat } = {}) {
  if (!externalChat) return;
  const send = handler => (req, res, next) => {
    try { handler(req, res, next); }
    catch (error) { next(error); }
  };

  app.get('/api/work/external-chat', send((_req, res) => res.json(externalChat.list())));
  app.post('/api/work/external-chat/sessions', send((req, res) => {
    res.status(201).json(externalChat.open(req.body || {}));
  }));
  app.get('/api/work/external-chat/sessions/:chatId', send((req, res) => {
    const result = externalChat.messages(req.params.chatId);
    res.json(result);
  }));
  app.post('/api/work/external-chat/sessions/:chatId/messages', send((req, res) => {
    res.status(202).json(externalChat.send(req.params.chatId, req.body || {}));
  }));
  app.post('/api/work/external-chat/sessions/:chatId/model', send((req, res) => {
    res.json(externalChat.setModel(req.params.chatId, req.body?.model));
  }));
  app.post('/api/work/external-chat/sessions/:chatId/stop', send((req, res) => {
    res.json(externalChat.stopTurn(req.params.chatId));
  }));
  app.delete('/api/work/external-chat/sessions/:chatId', send((req, res) => {
    res.json(externalChat.close(req.params.chatId));
  }));
  app.get('/api/work/external-chat/stream', (req, res) => {
    if (!externalChat.enabled) {
      res.status(409).json({ error: '外部会话续聊未开启（需要 LAGENT_EXTERNAL_CHAT=1）', code: 'EXTERNAL_CHAT_DISABLED', retryable: false });
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    const push = event => {
      try { res.write(`event: chat\ndata: ${JSON.stringify(event)}\n\n`); } catch { /* 连接已断开 */ }
    };
    const unsubscribe = externalChat.subscribe(push);
    const heartbeat = setInterval(() => {
      try { res.write(': ping\n\n'); } catch { /* 连接已断开 */ }
    }, 15000);
    heartbeat.unref?.();
    const cleanup = () => { clearInterval(heartbeat); unsubscribe(); };
    req.on('close', cleanup);
    res.on('close', cleanup);
    try { res.write(`event: ready\ndata: ${JSON.stringify({ enabled: true })}\n\n`); } catch { cleanup(); }
  });
}
