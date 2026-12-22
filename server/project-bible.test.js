import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { workStore } from './work/store.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createLibrarySync, LIBRARY_TARGETS } from './work/library-sync.js';
import { bibleContextFor, createProjectBible, normalizeBibleDoc, summarizeBible } from './work/project-bible.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fixture(t, { enabled = true } = {}) {
  const dir = createTempDir('lagent-bible-');
  const projectPath = join(dir, 'project');
  mkdirSync(projectPath, { recursive: true });
  const store = new Store(join(dir, 'data'));
  const db = workStore(store, () => {});
  const project = { id: 'p1', name: '演示项目', path: projectPath, gitBranch: 'main' };
  const brief = {
    goal: '把项目知识沉淀成 Bible', summary: '已接通', keyPoints: ['先读 Bible 再动手'],
    decisions: ['默认关闭需要显式开关'], constraints: ['不覆盖手写规则'], openQuestions: [],
    nextSteps: [], verifyCommands: ['npm test']
  };
  const changes = [{ id: 'c1', title: '接入 Bible 路由', summary: '新增读取接口' }, { id: 'c2', title: '接入 Bible 路由' }];
  const projects = {
    getProject: id => { if (id !== project.id) throw Object.assign(new Error('项目不存在'), { status: 404 }); return project; },
    getBrief: () => brief,
    listChanges: () => changes,
    recordChange: () => ({})
  };
  const clock = { value: Date.parse('2026-12-21T08:00:00.000Z') };
  const bible = createProjectBible(db, {
    projects, enabled, environment: { LAGENT_PROJECT_BIBLE: enabled ? '1' : '0' },
    now: () => { clock.value += 1000; return clock.value; }
  });
  const memory = { digest: () => '项目记忆：上次改过同步器。' };
  const library = createLibrarySync(db, { projects, memory });
  t.after(() => { store.close(); removeTempDir(dir); });
  return { dir, projectPath, store, db, bible, library, clock };
}

test('Project Bible 默认关闭：读返回 enabled:false，写入 403，上下文注入为空', t => {
  const f = fixture(t, { enabled: false });
  assert.equal(f.bible.get('p1').enabled, false);
  assert.equal(f.bible.get('p1').doc, null);
  assert.deepEqual(f.bible.history('p1'), { enabled: false, versions: [] });
  assert.deepEqual(f.bible.suggestions('p1'), { enabled: false, suggestions: [] });
  assert.throws(() => f.bible.save('p1', { goal: 'x' }), { status: 403 });
  assert.throws(() => f.bible.accept('p1', ['x']), { status: 403 });
  // 即使集合里已有历史数据，关闭开关时上下文管线也不注入。
  f.db.put('project-bible', { id: 'old', projectId: 'p1', version: 1, doc: normalizeBibleDoc({ goal: '不应注入' }), createdAt: '2026-12-20T00:00:00.000Z' });
  assert.equal(bibleContextFor(f.db, 'p1', { environment: { LAGENT_PROJECT_BIBLE: '0' } }), '');
  assert.match(bibleContextFor(f.db, 'p1', { environment: { LAGENT_PROJECT_BIBLE: '1' } }), /不应注入/);
});

test('Project Bible 保存生成新版本、写校验拒绝超限、恢复旧版本追加新版本且上限 20 条', t => {
  const f = fixture(t);
  assert.equal(f.bible.get('p1').version, 0);
  const first = f.bible.save('p1', {
    goal: '做一个跨 Agent 工作台',
    rules: ['先读 Bible', '先读 Bible', ' 恢复时不要覆盖手写块 '],
    style: ['界面保持克制'],
    glossary: [{ term: 'Bible', meaning: '项目知识库' }],
    references: [{ title: '首页参考', note: '截图 1' }],
    decisions: [{ text: '默认关闭', at: '2026-12-21' }],
    prohibitions: ['不把正文默认上云'],
    verifyCommands: ['npm run check:changed'],
    milestones: [{ title: 'R1 观测台', status: 'done' }],
    notes: '补充'
  });
  assert.equal(first.version, 1);
  assert.deepEqual(first.doc.rules, ['先读 Bible', '恢复时不要覆盖手写块'], '去重并裁剪空白');
  assert.match(first.markdown, /^# 演示项目 · Project Bible/m);
  assert.match(first.markdown, /## 核心规则/);
  assert.match(first.markdown, /- \[x\] R1 观测台（已完成）/);
  const second = f.bible.save('p1', { ...first.doc, goal: '改过的目标' });
  assert.equal(second.version, 2);
  const restored = f.bible.restore('p1', first.version ? f.bible.history('p1').versions[1].id : '');
  assert.equal(restored.version, 3);
  assert.equal(restored.doc.goal, '做一个跨 Agent 工作台');
  assert.equal(restored.source, 'restore');
  assert.ok(restored.restoredFrom);
  assert.throws(() => f.bible.restore('p1', 'missing'), { status: 404 });
  assert.throws(() => f.bible.save('p1', { goal: 'x'.repeat(4001) }), { status: 400 });
  assert.throws(() => f.bible.save('p1', { rules: 'not-array' }), { status: 400 });
  assert.throws(() => f.bible.save('p1', { prohibitions: Array.from({ length: 61 }, (_, i) => `禁止${i}`) }), { status: 400 });
  assert.throws(() => f.bible.save('missing', { goal: 'x' }), { status: 404 });
  for (let i = 0; i < 22; i += 1) f.bible.save('p1', { goal: `第 ${i} 版` });
  const history = f.bible.history('p1');
  assert.equal(history.versions.length, 20);
  assert.ok(history.versions.every((row, index, list) => index === 0 || list[index - 1].version > row.version));
  assert.equal(f.bible.get('p1').doc.goal, '第 21 版');
});

test('Project Bible 候选只来自已有简报与变更，人工确认后入库且不重复', t => {
  const f = fixture(t);
  const before = f.bible.suggestions('p1');
  const first = before.suggestions.find(item => item.section === 'goal' && item.value === '把项目知识沉淀成 Bible');
  const rule = before.suggestions.find(item => item.section === 'rules' && item.value === '先读 Bible 再动手');
  const verify = before.suggestions.find(item => item.section === 'verifyCommands' && item.value === 'npm test');
  const decision = before.suggestions.find(item => item.section === 'decisions' && item.value === '默认关闭需要显式开关');
  const milestone = before.suggestions.find(item => item.section === 'milestones' && item.value === '接入 Bible 路由');
  assert.ok(first && rule && verify && decision && milestone);
  assert.equal(before.suggestions.filter(item => item.section === 'milestones').length, 1, '相同变更标题去重');
  assert.equal(f.bible.get('p1').version, 0, '候选本身不写入');
  const accepted = f.bible.accept('p1', [rule.id, milestone.id]);
  assert.equal(accepted.accepted, 2);
  assert.equal(accepted.version, 1);
  assert.deepEqual(accepted.doc.rules, ['先读 Bible 再动手']);
  assert.deepEqual(accepted.doc.milestones, [{ title: '接入 Bible 路由', status: 'done' }]);
  const after = f.bible.suggestions('p1').suggestions;
  assert.equal(after.some(item => item.id === rule.id), false, '已入库不再出现');
  assert.ok(after.some(item => item.id === verify.id));
  assert.throws(() => f.bible.accept('p1', [rule.id]), { status: 400 });
  assert.throws(() => f.bible.accept('p1', []), { status: 400 });
  assert.equal(f.bible.get('p1').doc.goal, '', '未选中的目标不自动写入');
});

test('Project Bible 摘要控制字符上限且优先保留目标与规则', t => {
  const doc = normalizeBibleDoc({
    goal: '目标'.repeat(100), rules: ['规则一', '规则二', '规则三'], prohibitions: ['禁止项'],
    verifyCommands: ['npm test'], glossary: [{ term: 'A', meaning: '甲' }]
  });
  const full = summarizeBible(doc, { maxChars: 2000 });
  assert.match(full, /^【Project Bible/);
  assert.match(full, /禁止项/);
  const tight = summarizeBible(doc, { maxChars: 80 });
  assert.ok([...tight].length <= 80, `长度 ${[...tight].length}`);
  assert.match(tight, /Project Bible/);
  assert.equal(summarizeBible(null), '');
  assert.equal(summarizeBible(normalizeBibleDoc({})), '');
});

test('Library 同步支持 Gemini/Copilot/Windsurf/OpenCode/Qwen/Kimi 目标，保留手写内容并可回滚', t => {
  const f = fixture(t);
  const ids = LIBRARY_TARGETS.map(row => row.id);
  for (const id of ['gemini', 'copilot', 'windsurf', 'opencode', 'qwen', 'kimi']) assert.ok(ids.includes(id), `缺少目标 ${id}`);
  const targets = ['gemini', 'copilot', 'windsurf', 'opencode', 'qwen', 'kimi'];
  assert.deepEqual(f.library.preview('p1').targets.map(row => row.id), ['claude', 'agents', 'cursor'], '默认目标不变');
  writeFileSync(join(f.projectPath, 'GEMINI.md'), '# 手写标题\n\n自己的内容\n');
  const applied = f.library.apply('p1', { targets });
  assert.equal(applied.sync.changed, 6);
  const files = {
    gemini: 'GEMINI.md', copilot: '.github/copilot-instructions.md', windsurf: '.windsurf/rules/lagent.md',
    opencode: '.opencode/rules/lagent.md', qwen: 'QWEN.md', kimi: 'KIMI.md'
  };
  for (const [id, rel] of Object.entries(files)) {
    const content = readFileSync(join(f.projectPath, rel), 'utf8');
    assert.match(content, /lagent:begin/, `${id} 缺少托管块`);
    assert.doesNotMatch(content, /Project Bible/, '未显式勾选时不写入 Bible 摘要');
    const second = f.library.apply('p1', { targets: [id] });
    assert.equal(second.sync.changed, 0, `${id} 重复同步应无变化`);
  }
  assert.match(readFileSync(join(f.projectPath, 'GEMINI.md'), 'utf8'), /# 手写标题[\s\S]*自己的内容[\s\S]*lagent:begin/);
  const rolled = f.library.rollback('p1', applied.sync.id);
  assert.equal(rolled.restored.length, 6);
  assert.equal(readFileSync(join(f.projectPath, 'GEMINI.md'), 'utf8'), '# 手写标题\n\n自己的内容\n');
  assert.equal(existsSync(join(f.projectPath, '.github/copilot-instructions.md')), false);
  assert.equal(existsSync(join(f.projectPath, 'QWEN.md')), false);
  assert.throws(() => f.library.preview('p1', { targets: ['../../etc/passwd'] }), { status: 400 });
  assert.throws(() => f.library.preview('p1', { targets: Array.from({ length: 20 }, () => 'gemini') }), { status: 400 });
});

test('Library 同步显式包含 Bible 摘要时才写入托管块', t => {
  const f = fixture(t);
  f.bible.save('p1', { goal: '显式写入规则的目标', rules: ['禁止直接改全局配置'] });
  const plain = f.library.apply('p1', { targets: ['claude'] });
  const plainText = readFileSync(join(f.projectPath, 'CLAUDE.md'), 'utf8');
  assert.doesNotMatch(plainText, /Project Bible/);
  assert.equal(plain.sync.changed, 1);
  const summary = bibleContextFor(f.db, 'p1', { environment: { LAGENT_PROJECT_BIBLE: '1' } });
  const withBible = f.library.apply('p1', { targets: ['claude'], bible: summary });
  assert.equal(withBible.sync.changed, 1);
  const text = readFileSync(join(f.projectPath, 'CLAUDE.md'), 'utf8');
  assert.match(text, /### Project Bible（项目知识库摘要/);
  assert.match(text, /显式写入规则的目标/);
  assert.equal((text.match(/lagent:begin/g) || []).length, 1, '仍只有一个托管块');
  f.library.rollback('p1', withBible.sync.id);
  assert.doesNotMatch(readFileSync(join(f.projectPath, 'CLAUDE.md'), 'utf8'), /Project Bible/);
});

test('Project Bible 路由：未开启只读可查、写 403；开启后保存/历史/恢复/采纳/导出可用', async t => {
  const dir = createTempDir('lagent-bible-routes-');
  const projectDir = join(dir, 'demo');
  mkdirSync(projectDir, { recursive: true });
  const store = new Store(join(dir, 'data'));
  const executor = {
    id: 'terminal', name: '受控终端', kind: 'terminal', available: true, requiresDataset: false, capabilities: [],
    defaultInput: text => ({ command: text }), validateInput: input => input,
    start(ticket, assignment) { return { id: assignment.id, status: 'running', goal: ticket.command }; },
    get: () => null, stop() {}
  };
  const buildApp = flag => {
    const previous = process.env.LAGENT_PROJECT_BIBLE;
    if (flag) process.env.LAGENT_PROJECT_BIBLE = '1'; else delete process.env.LAGENT_PROJECT_BIBLE;
    const app = express();
    app.use(express.json());
    const close = registerWork(app, store, createExecutorRegistry([executor]), { workspace: dir, ownerId: 'local', home: dir });
    if (previous === undefined) delete process.env.LAGENT_PROJECT_BIBLE; else process.env.LAGENT_PROJECT_BIBLE = previous;
    return { app, close };
  };
  const off = buildApp(false);
  const on = buildApp(true);
  process.env.LAGENT_PROJECT_BIBLE = '1';
  t.after(() => { delete process.env.LAGENT_PROJECT_BIBLE; off.close(); on.close(); store.close(); removeTempDir(dir); });
  const routeOf = (target, path, method) => target.router.stack
    .find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()])?.route.stack[0].handle;
  const invoke = async (target, path, method = 'GET', req = {}) => {
    let output; let statusCode = 200;
    const res = { status(value) { statusCode = value; return this; }, json(value) { output = value; return this; }, send(value) { output = value; return this; }, set() { return this; }, type() { return this; } };
    await routeOf(target, path, method)({ query: {}, params: {}, body: {}, ...req }, res);
    return { status: statusCode, body: output };
  };
  const created = await invoke(on.app, '/api/work/projects', 'POST', { body: { path: projectDir, name: '演示项目' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.project.id;
  const offGet = await invoke(off.app, '/api/work/projects/:id/bible', 'GET', { params: { id } });
  assert.equal(offGet.status, 200);
  assert.equal(offGet.body.bible.enabled, false);
  await assert.rejects(async () => routeOf(off.app, '/api/work/projects/:id/bible', 'PUT')({ params: { id }, body: { goal: 'x' } }, {}), { status: 403 });
  const saved = await invoke(on.app, '/api/work/projects/:id/bible', 'PUT', { params: { id }, body: { goal: '让新会话先读 Bible', rules: ['不改全局配置'] } });
  assert.equal(saved.body.bible.version, 1);
  assert.equal(saved.body.bible.projectName, '演示项目');
  const md = await invoke(on.app, '/api/work/projects/:id/bible/markdown', 'GET', { params: { id } });
  assert.equal(md.body.filename, '演示项目-Project-Bible.md');
  assert.match(md.body.markdown, /让新会话先读 Bible/);
  const second = await invoke(on.app, '/api/work/projects/:id/bible', 'PUT', { params: { id }, body: { goal: '第二版' } });
  const history = await invoke(on.app, '/api/work/projects/:id/bible/history', 'GET', { params: { id } });
  assert.equal(history.body.versions.length, 2);
  const firstId = history.body.versions[1].id;
  const restored = await invoke(on.app, '/api/work/projects/:id/bible/restore', 'POST', { params: { id }, body: { versionId: firstId } });
  assert.equal(restored.body.bible.version, 3);
  assert.equal(restored.body.bible.doc.goal, '让新会话先读 Bible');
  assert.equal(second.body.bible.version, 2);
  const preview = await invoke(on.app, '/api/work/projects/:id/library/preview', 'GET', { params: { id }, query: { targets: 'claude,gemini' } });
  assert.equal(preview.body.targets.length, 2);
  assert.doesNotMatch(preview.body.targets[0].after, /Project Bible/);
  const withBible = await invoke(on.app, '/api/work/projects/:id/library/preview', 'GET', { params: { id }, query: { targets: 'claude', includeBible: '1' } });
  assert.match(withBible.body.targets[0].after, /Project Bible（项目知识库摘要/);
  assert.match(withBible.body.targets[0].after, /让新会话先读 Bible/);
});
