import { workError } from './domain.js';

const safeFilename = name => `${String(name || 'project').replace(/[^\w\u4e00-\u9fff-]+/g, '-').slice(0, 60) || 'project'}-Project-Bible.md`;

// Project Bible 路由：未开启时读接口返回 enabled:false，写接口由服务层抛 403 说明如何开启。
export function registerProjectBibleRoutes(app, { bible } = {}) {
  if (!bible) throw new TypeError('Project Bible 路由需要 bible 服务');
  app.get('/api/work/projects/:id/bible', (req, res) => res.json({ bible: bible.get(req.params.id) }));
  app.put('/api/work/projects/:id/bible', (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const doc = body.doc !== undefined ? body.doc : body;
    res.json({ bible: bible.save(req.params.id, doc, { source: 'ui', note: body.note }) });
  });
  app.get('/api/work/projects/:id/bible/markdown', (req, res) => {
    const current = bible.get(req.params.id);
    if (!current.enabled) throw workError('Project Bible 未开启：请在服务端设置 LAGENT_PROJECT_BIBLE=1 后重启', 403);
    res.json({ filename: safeFilename(current.projectName), markdown: current.markdown });
  });
  app.get('/api/work/projects/:id/bible/history', (req, res) => res.json(bible.history(req.params.id)));
  app.post('/api/work/projects/:id/bible/restore', (req, res) => res.json({ bible: bible.restore(req.params.id, req.body?.versionId) }));
  app.get('/api/work/projects/:id/bible/suggestions', (req, res) => res.json(bible.suggestions(req.params.id)));
  app.post('/api/work/projects/:id/bible/suggestions/accept', (req, res) => res.json({ bible: bible.accept(req.params.id, req.body?.ids) }));
}
