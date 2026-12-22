import test from 'node:test';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import express from 'express';
import { Store } from './store.js';
import { createGlobalSearch } from './work/global-search.js';
import { registerGlobalSearchRoutes } from './work/global-search-routes.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fakeExternal(extraText = '') {
  return {
    snapshot: () => [{ id: 's-1', title: 'Tune panel 调参记录', projectName: '像素游戏', agentName: 'Claude Code', agentId: 'claude', status: 'running', lastMessagePreview: '在调重力参数' }],
    messages: () => ({ session: {}, messages: [{ text: `用户说过：${extraText}` }, { text: '改了 gravity' }], total: 2, truncated: false })
  };
}

function fixture(t, { enabled = true, externalIndex = false, external = fakeExternal('这段是消息正文里的隐藏关键词'), ownerId = 'local', extra = [] } = {}) {
  const dir = createTempDir('lagent-global-search-');
  const store = new Store(join(dir, 'data'));
  store.put('work-project', { id: 'p1', name: '像素游戏项目', goal: '做一个竖屏小游戏', gitBranch: 'main', updatedAt: '2026-12-21T10:00:00.000Z' });
  store.put('work-project-bible', { id: 'b1', projectId: 'p1', version: 2, updatedAt: '2026-12-21T10:01:00.000Z', doc: { goal: '调参手感要跟手', rules: ['先读 Bible'], prohibitions: ['不改全身'], verifyCommands: ['npm test'], notes: 'gemini 目标也同步' } });
  store.put('work-project-reference', { id: 'r1', projectId: 'p1', name: '主菜单参考图', kind: 'image', purpose: 'layout', note: '按钮圆角与间距对照', promptCard: { prompt: '暖色扁平卡片风格' }, updatedAt: '2026-12-21T10:02:00.000Z' });
  store.put('work-captured-skill', { id: 'k1', projectId: 'p1', slug: 'export-fix', name: '导出修复', description: '修复导出按钮点击无响应', body: '## 步骤\n调参排查事件绑定', status: 'enabled', version: 2, updatedAt: '2026-12-21T10:03:00.000Z' });
  store.put('work-work-skill', { id: 'k2', name: '代码评审', description: '通用评审技能', scope: 'global', updatedAt: '2026-12-21T10:04:00.000Z' });
  store.put('work-report', { id: 'd1', projectId: 'p1', ticketId: 't1', kind: 'ready', title: '调参面板交付', summary: '完成滑块与撤销功能并附截图', createdAt: '2026-12-21T10:05:00.000Z' });
  store.put('decision-rule', { id: 'c1', projectId: 'p1', ownerId: 'local', title: '小型改动走模板', type: 'template', status: 'confirmed', description: '调参模板：小改动用模板', createdAt: '2026-12-21T10:06:00.000Z' });
  store.put('decision-rule', { id: 'c-other', projectId: 'p1', ownerId: 'someone-else', title: '别人的调参规则', type: 'template', status: 'confirmed', description: '调参面板不应跨账号看到', createdAt: '2026-12-21T10:06:30.000Z' });
  store.put('decision-event', { id: 'c2', projectId: 'p1', ownerId: 'local', kind: 'plan', summary: '选择执行器调参计划', reason: '历史成功率高', createdAt: '2026-12-21T10:07:00.000Z' });
  for (const row of extra) store.put(row.kind, row.body);
  const service = createGlobalSearch({
    store, externalSessions: external, ownerId, enabled, externalIndex,
    environment: { LAGENT_GLOBAL_SEARCH: enabled ? '1' : '0', LAGENT_EXTERNAL_INDEX: externalIndex ? '1' : '0' },
    now: () => Date.parse('2026-12-21T10:08:00.000Z')
  });
  t.after(() => { store.close(); removeTempDir(dir); });
  return { store, service };
}

test('全局搜索默认关闭：查询返回 enabled:false、无结果，重建 403', t => {
  const f = fixture(t, { enabled: false });
  const result = f.service.search({ q: '调参' });
  assert.deepEqual(result, { enabled: false, query: '调参', groups: [], total: 0 });
  assert.throws(() => f.service.rebuild(), { status: 403 });
});

test('全局搜索跨来源分组：项目、Bible、参考、技能、交付物、决策都能命中并带高亮', t => {
  const f = fixture(t);
  const result = f.service.search({ q: '调参', limit: 5 });
  assert.equal(result.enabled, true);
  const bySource = Object.fromEntries(result.groups.map(group => [group.source, group.items]));
  assert.ok(bySource.bible?.some(item => item.projectName === '像素游戏项目'), 'bible 命中');
  assert.ok(bySource.deliverables?.some(item => item.id === 'd1'));
  assert.ok(bySource.decisions?.some(item => item.id === 'c1'));
  assert.ok(bySource.decisions?.some(item => item.id === 'c2'));
  assert.ok(bySource.skills?.some(item => item.id === 'k1'));
  assert.ok(bySource.external?.some(item => item.id === 's-1'));
  const bible = bySource.bible.find(item => item.id === 'p1:bible');
  assert.ok(bible.highlights.length > 0, '包含高亮位置');
  assert.match(bible.snippet, /调参/);
  const all = result.groups.flatMap(group => group.items);
  assert.ok(all.every(item => item.ownerId === undefined), '不暴露内部字段');
  assert.ok(!all.some(item => item.id === 'c-other'), '其它账号的决策规则被隔离');
});

test('按项目过滤与按来源筛选；中文片段与多词查询都能命中', t => {
  const f = fixture(t);
  const scoped = f.service.search({ q: '调参', projectId: 'p1' });
  assert.ok(scoped.groups.some(group => group.source === 'bible'));
  const none = f.service.search({ q: '调参', projectId: 'p-none' });
  assert.equal(none.total, 0);
  const onlyRefs = f.service.search({ q: '按钮圆角', sources: ['references'] });
  assert.deepEqual(onlyRefs.groups.map(group => group.source), ['references']);
  assert.equal(onlyRefs.groups[0].items[0].id, 'r1');
  const multi = f.service.search({ q: '导出 事件绑定' });
  assert.ok(multi.groups.some(group => group.source === 'skills' && group.items.some(item => item.id === 'k1')));
  const fuzzy = f.service.search({ q: '评审技能' });
  assert.ok(fuzzy.groups.some(group => group.source === 'skills' && group.items.some(item => item.id === 'k2')));
  assert.equal(f.service.search({ q: '完全不存在的词xyz' }).total, 0);
  assert.equal(f.service.search({ q: '' }).groups.length, 0);
});

test('外部会话正文仅 LAGENT_EXTERNAL_INDEX=1 时入索引；关闭时只能搜标题与预览', t => {
  const off = fixture(t, { externalIndex: false });
  const hidden = off.service.search({ q: '隐藏关键词' });
  assert.equal(hidden.groups.some(group => group.source === 'external'), false);
  assert.equal(off.service.externalIndex, false);
  const preview = off.service.search({ q: '调重力参数' });
  assert.ok(preview.groups.some(group => group.source === 'external' && group.items[0].id === 's-1'));

  const on = fixture(t, { externalIndex: true });
  const found = on.service.search({ q: '隐藏关键词' });
  const external = found.groups.find(group => group.source === 'external');
  assert.ok(external, '开启正文索引后消息正文可被搜索');
  assert.equal(external.items[0].id, 's-1');
  assert.equal(external.items[0].url, '/external-sessions/s-1');
  assert.equal(on.service.externalIndex, true);
});

test('索引可重建：新写入的项目内容在重建后可搜到', t => {
  const f = fixture(t);
  assert.equal(f.service.search({ q: '新冒出来的词' }).total, 0);
  f.store.put('work-project', { id: 'p2', name: '新冒出来的词项目', goal: '重建索引验证', updatedAt: '2026-12-21T10:09:00.000Z' });
  assert.equal(f.service.search({ q: '新冒出来的词' }).total, 0, '15 秒 TTL 内使用缓存');
  const rebuilt = f.service.rebuild();
  assert.equal(rebuilt.enabled, true);
  assert.ok(rebuilt.docs >= 8);
  assert.ok(f.service.search({ q: '新冒出来的词' }).groups.some(group => group.source === 'projects' && group.items[0].id === 'p2'));
});

test('全局搜索路由：搜索与重建返回 JSON', async t => {
  const f = fixture(t);
  const app = express();
  app.use(express.json());
  registerGlobalSearchRoutes(app, { search: f.service });
  app.use((error, _req, res, _next) => res.status(error.status || 400).json({ error: error.message }));
  const layerOf = (path, method) => app.router.stack.find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()]);
  const invoke = async (path, method = 'GET', req = {}) => {
    let output; let statusCode = 200;
    const res = { status(value) { statusCode = value; return this; }, json(value) { output = value; return this; } };
    const layer = layerOf(path, method);
    assert.ok(layer, `${method} ${path}`);
    const next = error => { if (error) res.status(error.status || 400).json({ error: error.message }); };
    try { layer.route.stack[0].handle({ query: {}, params: {}, body: {}, ...req }, res, next); }
    catch (error) { next(error); }
    return { status: statusCode, body: output };
  };
  const searched = await invoke('/api/work/search', 'GET', { query: { q: '调参', sources: 'bible,references', limit: '3' } });
  assert.equal(searched.status, 200);
  assert.equal(searched.body.enabled, true);
  assert.ok(searched.body.groups.every(group => ['bible', 'references'].includes(group.source)));
  const rebuilt = await invoke('/api/work/search/rebuild', 'POST');
  assert.equal(rebuilt.body.enabled, true);
  assert.ok(rebuilt.body.docs > 0);
});
