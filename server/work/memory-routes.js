import {
  MemoryDreamQuery, MemoryNoteDecisionBody, MemoryNoteQuery, MemoryNoteScopeBody, MemoryPageBody, MemoryPageDeleteBody, MemorySettingBody, MemorySnapshotQuery,
  parseBody, parseQuery
} from './schemas.js';

const disabled = () => Object.assign(new Error('项目记忆层未启用'), {
  status: 403,
  code: 'MEMORY_LAYERS_DISABLED'
});

// 记忆层 P0 的最小 API：项目设置、候选审批、注入快照与手动核对。
// 全部挂在项目之下；全局开关关闭时整个路由组不注册，前端看到的是 404。
export function registerMemoryRoutes(app, { engine, enabled = false } = {}) {
  if (!enabled) return;
  const notes = () => engine.memoryNotes;
  const pages = () => engine.memoryPages;
  const injection = () => engine.memoryInjection;
  const project = id => engine.getProject(id);
  const assertEnabled = id => {
    if (!notes().enabledFor(id)) throw disabled();
  };
  const fail = (res, error, fallback) => res.status(error?.status || 500).json({
    error: error?.message || fallback,
    ...(error?.code ? { code: error.code } : {})
  });

  app.get('/api/work/projects/:id/memory-settings', (req, res) => {
    try {
      project(req.params.id);
      res.json(notes().settings(req.params.id));
    } catch (error) { fail(res, error, '读取记忆设置失败'); }
  });

  // 设置本身允许在项目未启用时写入，否则用户永远无法打开开关。
  app.put('/api/work/projects/:id/memory-settings', (req, res) => {
    try {
      project(req.params.id);
      const body = parseBody(MemorySettingBody, req.body, '记忆设置');
      res.json(notes().saveSettings(req.params.id, body));
    } catch (error) { fail(res, error, '保存记忆设置失败'); }
  });

  app.get('/api/work/projects/:id/memory-notes', (req, res) => {
    try {
      project(req.params.id);
      assertEnabled(req.params.id);
      const query = parseQuery(MemoryNoteQuery, req.query, {});
      const projectId = req.params.id;
      res.json({
        notes: notes().list(projectId, { status: query.status || null, limit: query.limit || 50 }),
        stats: notes().stats(projectId)
      });
    } catch (error) { fail(res, error, '读取记忆笔记失败'); }
  });

  app.post('/api/work/memory-notes/:noteId/decision', (req, res) => {
    try {
      const note = notes().get(req.params.noteId);
      assertEnabled(note.projectId);
      const body = parseBody(MemoryNoteDecisionBody, req.body, '笔记决议');
      if (body.decision === 'approve') {
        const approved = notes().approve(note.id, { by: 'desktop' });
        // 批准后立刻重编译，界面马上能看到当前注入内容；没有其它已确认笔记时返回 null。
        const snapshot = injection().compile(note.projectId);
        res.json({ note: approved, snapshot });
        return;
      }
      res.json({ note: notes().reject(note.id, { by: 'desktop' }) });
    } catch (error) { fail(res, error, '处理记忆笔记失败'); }
  });

  // 调整作用范围：项目笔记可提升为跨项目 user，或绑定到某个 Agent / 会话。
  app.post('/api/work/memory-notes/:noteId/scope', (req, res) => {
    try {
      const note = notes().get(req.params.noteId);
      assertEnabled(note.projectId);
      const body = parseBody(MemoryNoteScopeBody, req.body, '笔记范围');
      res.json({ note: notes().setScope(note.id, body) });
    } catch (error) { fail(res, error, '调整记忆笔记范围失败'); }
  });

  // 人工退役：保留来源与审计，只从注入层移除。
  app.post('/api/work/memory-notes/:noteId/retire', (req, res) => {
    try {
      const note = notes().get(req.params.noteId);
      assertEnabled(note.projectId);
      const retired = notes().retire(note.id, { by: 'desktop' });
      // 退役后立刻重编译，避免当前会话继续拿到旧内容。
      const snapshot = injection().compile(note.projectId);
      res.json({ note: retired, snapshot });
    } catch (error) { fail(res, error, '退役记忆笔记失败'); }
  });

  // 记忆页：一页一主，writer 首次写入后不能换人；保存后用 expectedVersion 防并发覆盖。
  app.get('/api/work/projects/:id/memory-pages', (req, res) => {
    try {
      project(req.params.id);
      assertEnabled(req.params.id);
      res.json({ pages: pages().list(req.params.id), graph: pages().graph(req.params.id) });
    } catch (error) { fail(res, error, '读取记忆页失败'); }
  });

  app.post('/api/work/projects/:id/memory-pages', (req, res) => {
    try {
      project(req.params.id);
      assertEnabled(req.params.id);
      const body = parseBody(MemoryPageBody, req.body, '记忆页');
      const page = pages().save(req.params.id, body);
      // 页面变化后立刻重编译，下一次注入就能看到新的索引。
      const snapshot = injection().compile(req.params.id, { force: true });
      res.status(page.version > 1 ? 200 : 201).json({ page, snapshot });
    } catch (error) { fail(res, error, '保存记忆页失败'); }
  });

  app.delete('/api/work/projects/:id/memory-pages/:pageId', (req, res) => {
    try {
      project(req.params.id);
      assertEnabled(req.params.id);
      const page = pages().get(req.params.id, req.params.pageId);
      const body = parseBody(MemoryPageDeleteBody, req.body, '删除记忆页');
      res.json({ page: pages().remove(page.projectId, page.id, body), snapshot: injection().compile(page.projectId, { force: true }) });
    } catch (error) { fail(res, error, '删除记忆页失败'); }
  });

  app.get('/api/work/projects/:id/injected-snapshots', (req, res) => {
    try {
      project(req.params.id);
      assertEnabled(req.params.id);
      const query = parseQuery(MemorySnapshotQuery, req.query, {});
      res.json({ snapshots: injection().list(req.params.id, { limit: query.limit || 20 }) });
    } catch (error) { fail(res, error, '读取注入快照失败'); }
  });

  app.get('/api/work/projects/:id/injected-snapshots/:snapshotId', (req, res) => {
    try {
      project(req.params.id);
      assertEnabled(req.params.id);
      res.json(injection().get(req.params.id, req.params.snapshotId));
    } catch (error) { fail(res, error, '读取注入快照失败'); }
  });

  app.post('/api/work/projects/:id/injected-snapshots/:snapshotId/rollback', (req, res) => {
    try {
      project(req.params.id);
      assertEnabled(req.params.id);
      res.json({ snapshot: injection().rollback(req.params.id, req.params.snapshotId) });
    } catch (error) { fail(res, error, '回滚注入快照失败'); }
  });

  app.post('/api/work/projects/:id/memory-dream', (req, res) => {
    try {
      project(req.params.id);
      assertEnabled(req.params.id);
      res.json({ dream: notes().dreamOnce(req.params.id, { trigger: 'manual' }) });
    } catch (error) { fail(res, error, '核对记忆来源失败'); }
  });

  app.get('/api/work/projects/:id/memory-dreams', (req, res) => {
    try {
      project(req.params.id);
      assertEnabled(req.params.id);
      const query = parseQuery(MemoryDreamQuery, req.query, {});
      res.json({ dreams: notes().listDreams(req.params.id, { limit: query.limit || 20 }) });
    } catch (error) { fail(res, error, '读取记忆核对记录失败'); }
  });

  // 手动重编译：忽略 pin 与同 hash 复用，新建一份非固定快照；没有可注入笔记时返回 null。
  app.post('/api/work/projects/:id/memory-recompile', (req, res) => {
    try {
      project(req.params.id);
      assertEnabled(req.params.id);
      res.json({ snapshot: injection().recompile(req.params.id) });
    } catch (error) { fail(res, error, '重新编译注入快照失败'); }
  });
}
