import test from 'node:test';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import express from 'express';
import { Store } from './store.js';
import { workStore } from './work/store.js';
import { createSkillCapture, skillCaptureExport, skillCaptureContextFor, SWARM_SKILL_TEMPLATE } from './work/skill-capture.js';
import { registerSkillCaptureRoutes } from './work/skill-capture-routes.js';
import { createLibrarySync } from './work/library-sync.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fixture(t, { enabled = true, tickets = {} } = {}) {
  const dir = createTempDir('lagent-skill-capture-');
  const store = new Store(join(dir, 'data'));
  const db = workStore(store, () => {});
  const projectPath = join(dir, 'p1');
  const projects = new Map([['p1', { id: 'p1', name: '演示项目', path: projectPath, gitBranch: 'main' }]]);
  const clock = { value: Date.parse('2026-12-21T10:00:00.000Z') };
  const service = createSkillCapture({
    store: db,
    projects: { getProject: id => { const row = projects.get(id); if (!row) throw Object.assign(new Error('项目不存在'), { status: 404 }); return row; } },
    loadTicket: id => tickets[id] || null,
    enabled, environment: { LAGENT_SKILL_CAPTURE: enabled ? '1' : '0' },
    now: () => { clock.value += 1000; return clock.value; }
  });
  t.after(() => { store.close(); removeTempDir(dir); });
  return { store, db, service, projectPath, projects };
}

const successTicket = {
  ticket: { id: 't1', title: '修复导出按钮点击无响应', status: 'completed', goal: '修复导出按钮点击后不下载的问题', verify: { command: 'npm test' } },
  steps: [{ text: '定位导出按钮事件绑定丢失' }, { text: '恢复事件绑定并补充回归测试' }],
  trace: { summary: { exitCode: 0, changedFiles: 2 } }
};

test('Skill 捕获默认关闭：列表不可用、捕获/启用 403、库同步不含技能块', async t => {
  const f = fixture(t, { enabled: false, tickets: { t1: successTicket } });
  assert.deepEqual(f.service.list('p1'), { enabled: false, skills: [], templates: [] });
  assert.throws(() => f.service.installTemplate('p1'), { status: 403 });
  await assert.rejects(() => f.service.capture('p1', { ticketId: 't1' }), { status: 403 });
  assert.throws(() => f.service.enable('p1', 'x'), { status: 403 });
  assert.equal(skillCaptureExport(f.db, 'p1', { environment: { LAGENT_SKILL_CAPTURE: '0' } }).length, 0);
  assert.equal(skillCaptureContextFor(f.db, 'p1', '修复导出按钮', { environment: { LAGENT_SKILL_CAPTURE: '0' } }), '');
});

test('从成功任务捕获 SKILL.md 草稿：触发条件、步骤、验证、常见坑、示例命令；失败任务拒绝', async t => {
  const failed = { ticket: { id: 't2', title: '失败任务', status: 'failed' } };
  const f = fixture(t, { tickets: { t1: successTicket, t2: failed } });
  const skill = await f.service.capture('p1', { ticketId: 't1' });
  assert.equal(skill.status, 'draft', '捕获结果默认草稿，需人工启用');
  assert.equal(skill.version, 1);
  assert.match(skill.slug, /^skill-[0-9a-f]{8}$/, '中文标题走哈希 slug');
  assert.equal(skill.name, '修复导出按钮点击无响应');
  for (const heading of ['## 触发条件', '## 步骤', '## 验证', '## 常见坑', '## 示例命令']) assert.ok(skill.body.includes(heading), heading);
  assert.match(skill.body, /修复导出按钮点击后不下载的问题/);
  assert.match(skill.body, /1\. 定位导出按钮事件绑定丢失/);
  assert.match(skill.body, /npm test/);
  assert.equal(skill.capturedFromTicketId, 't1');
  await assert.rejects(() => f.service.capture('p1', { ticketId: 't2' }), { status: 409 });
  await assert.rejects(() => f.service.capture('p1', { ticketId: 'missing' }), { status: 404 });
  const dangerous = await f.service.capture('p1', { ticketId: 't1', name: 'danger <script>', slug: 'danger' });
  assert.throws(() => f.service.save('p1', dangerous.slug, { body: '## 步骤\n<script>alert(1)</script>' }), { status: 400 });
});

test('技能编辑版本化、启用停用与回滚', async t => {
  const f = fixture(t, { tickets: { t1: successTicket } });
  const saved = await f.service.capture('p1', { ticketId: 't1', name: '导出修复', slug: 'export-fix' });
  assert.equal(saved.slug, 'export-fix');
  const edited = f.service.save('p1', 'export-fix', { body: '## 步骤\n1. 新步骤', description: '更新说明' });
  assert.equal(edited.version, 2);
  assert.equal(edited.status, 'draft');
  const enabled = f.service.enable('p1', 'export-fix');
  assert.equal(enabled.status, 'enabled');
  assert.equal(enabled.version, 3);
  const history = f.service.history('p1', 'export-fix');
  assert.equal(history.versions.length, 3);
  const first = history.versions.find(row => row.version === 1);
  const rolled = f.service.rollback('p1', 'export-fix', first.id);
  assert.equal(rolled.version, 4);
  assert.equal(rolled.rollbackFrom, '1');
  assert.match(rolled.body, /定位导出按钮事件绑定丢失/);
  assert.equal(rolled.status, 'draft');
  assert.equal(f.service.get('p1', 'export-fix').version, 4);
  assert.equal(f.service.disable('p1', 'export-fix').status, 'disabled');
  assert.throws(() => f.service.rollback('p1', 'export-fix', 'nope'), { status: 404 });
  f.service.remove('p1', 'export-fix');
  assert.equal(f.service.list('p1').skills.length, 0);
});

test('内置 Swarm 协作模板：拆解→子智能体→整合→验证，安装后默认启用', t => {
  const f = fixture(t);
  assert.equal(f.service.templates().templates[0].id, 'swarm');
  for (const word of ['拆解', '子智能体', '整合', '验证']) assert.ok(SWARM_SKILL_TEMPLATE.body.includes(word));
  const installed = f.service.installTemplate('p1', 'swarm');
  assert.equal(installed.status, 'enabled');
  assert.equal(installed.slug, 'swarm-collab');
  assert.equal(f.service.installTemplate('p1', 'swarm').id, installed.id, '重复安装幂等');
  assert.throws(() => f.service.installTemplate('p1', 'nope'), { status: 404 });
});

test('技能按关键词与项目推荐，并注入上下文与 Library 托管块', async t => {
  const f = fixture(t, { tickets: { t1: successTicket } });
  await f.service.capture('p1', { ticketId: 't1', name: '导出修复', slug: 'export-fix' });
  assert.equal(f.service.recommend('p1', { goal: '导出按钮' }).skills.length, 0, '草稿不参与推荐');
  f.service.enable('p1', 'export-fix');
  f.service.installTemplate('p1', 'swarm');
  assert.equal(f.service.list('p1').skills.length, 2);
  const rec = f.service.recommend('p1', { goal: '帮我修复导出按钮' });
  assert.equal(rec.skills[0].slug, 'export-fix');
  const swarm = f.service.recommend('p1', { goal: '这个任务需要并行拆解给子任务' });
  assert.equal(swarm.skills[0].slug, 'swarm-collab');
  assert.throws(() => f.service.recommend('p2', { goal: 'x' }), { status: 404 });

  const context = skillCaptureContextFor(f.db, 'p1', '修复导出按钮', { environment: { LAGENT_SKILL_CAPTURE: '1' }, maxChars: 500 });
  assert.match(context, /可用技能/);
  assert.match(context, /export-fix/);
  assert.ok(context.length <= 500);
  assert.equal(skillCaptureContextFor(f.db, 'p1', '毫不相关', { environment: { LAGENT_SKILL_CAPTURE: '1' }, maxChars: 40 }), '');

  const exported = skillCaptureExport(f.db, 'p1', { environment: { LAGENT_SKILL_CAPTURE: '1' } });
  assert.deepEqual(exported.map(row => row.slug).sort(), ['export-fix', 'swarm-collab']);
  const library = createLibrarySync(f.db, {
    projects: {
      getProject: id => f.projects.get(id),
      getBrief: () => ({ goal: '演示目标' }),
      recordChange: () => ({})
    },
    memory: { digest: () => '' }
  });
  const applied = library.apply('p1', { targets: ['claude'], capturedSkills: exported });
  assert.deepEqual(applied.sync.changedFiles, ['CLAUDE.md']);
  const content = readFileSync(join(f.projectPath, 'CLAUDE.md'), 'utf8');
  assert.match(content, /### 可用技能（来自 Lagent 技能捕获，仅启用项）/);
  assert.match(content, /export-fix/);
  const plain = library.preview('p1', { targets: ['claude'] });
  assert.doesNotMatch(plain.targets[0].after, /可用技能（来自 Lagent 技能捕获/);
});

test('Skill 捕获路由：模板安装、从任务捕获、启用、SKILL.md 导出与关闭返回', async t => {
  const f = fixture(t, { tickets: { t1: successTicket } });
  const app = express();
  app.use(express.json());
  registerSkillCaptureRoutes(app, { capture: f.service });
  app.use((error, _req, res, _next) => res.status(error.status || 400).json({ error: error.message }));
  const layerOf = (path, method) => app.router.stack.find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()]);
  const invoke = async (path, method = 'GET', req = {}) => {
    let output; let statusCode = 200; let headers = {};
    const res = {
      status(value) { statusCode = value; return this; },
      json(value) { output = value; return this; },
      type() { return this; },
      setHeader(key, value) { headers[key] = value; return this; },
      send(value) { output = value; return this; }
    };
    const layer = layerOf(path, method);
    assert.ok(layer, `${method} ${path}`);
    const handlers = layer.route.stack.map(item => item.handle);
    const next = error => { if (error) res.status(error.status || 400).json({ error: error.message }); };
    const response = await handlers[0]({ query: {}, params: {}, body: {}, ...req }, res, next);
    if (response && typeof response.then === 'function') await response.catch(next);
    return { status: statusCode, body: output, headers };
  };
  const template = await invoke('/api/work/projects/:id/skills/captured/templates', 'POST', { params: { id: 'p1' }, body: {} });
  assert.equal(template.status, 201);
  assert.equal(template.body.skill.slug, 'swarm-collab');
  const captured = await invoke('/api/work/projects/:id/skills/captured/capture', 'POST', { params: { id: 'p1' }, body: { ticketId: 't1', slug: 'export-fix' } });
  assert.equal(captured.status, 201);
  assert.equal(captured.body.skill.status, 'draft');
  const enabled = await invoke('/api/work/projects/:id/skills/captured/:slug/enable', 'POST', { params: { id: 'p1', slug: 'export-fix' }, body: {} });
  assert.equal(enabled.body.skill.status, 'enabled');
  const markdown = await invoke('/api/work/projects/:id/skills/captured/:slug/skill.md', 'GET', { params: { id: 'p1', slug: 'export-fix' } });
  assert.equal(markdown.status, 200);
  assert.match(markdown.body, /^---\nname: export-fix\n/);
  assert.match(markdown.body, /## 步骤/);
  const listed = await invoke('/api/work/projects/:id/skills/captured', 'GET', { params: { id: 'p1' } });
  assert.equal(listed.body.skills.length, 2);
  const recommend = await invoke('/api/work/projects/:id/skills/captured/recommend', 'GET', { params: { id: 'p1' }, query: { goal: '修复导出按钮' } });
  assert.equal(recommend.body.skills[0].slug, 'export-fix');
});
