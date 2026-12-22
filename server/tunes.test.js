import test from 'node:test';
import { join } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import express from 'express';
import { Store } from './store.js';
import { workStore } from './work/store.js';
import { createTuneService } from './work/tunes.js';
import { registerTuneRoutes } from './work/tune-routes.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const sampleSchema = {
  title: '游戏手感调参',
  previewUrl: 'http://localhost:5173/',
  params: [
    { name: 'gravity', label: '重力', type: 'slider', file: 'src/config.json', jsonPath: 'physics.gravity', min: 0, max: 50, step: 0.5, default: 9.8 },
    { name: 'speed', type: 'number', file: 'src/config.json', jsonPath: 'player.speed', min: 1, max: 20, default: 5 },
    { name: 'theme', type: 'select', file: 'src/config.json', jsonPath: 'ui.theme', options: ['dark', 'light'], default: 'dark' },
    { name: 'accent', type: 'color', file: 'src/config.json', jsonPath: 'ui.accent', default: '#336699' },
    { name: 'debug', type: 'toggle', file: 'settings.yaml', jsonPath: 'debug', default: false },
    { name: 'API_TIMEOUT', type: 'number', file: '.env.local', jsonPath: 'API_TIMEOUT', min: 100, max: 60000, default: 3000 }
  ]
};

function fixture(t, { enabled = true } = {}) {
  const dir = createTempDir('lagent-tunes-');
  const projectDir = join(dir, 'p1');
  mkdirSync(join(projectDir, 'src'), { recursive: true });
  writeFileSync(join(projectDir, 'src', 'config.json'), JSON.stringify({ physics: { gravity: 12 }, player: { speed: 7 }, ui: { theme: 'light', accent: '#112233' }, other: 1 }, null, 2));
  writeFileSync(join(projectDir, 'settings.yaml'), 'debug: true\nname: demo\n');
  writeFileSync(join(projectDir, '.env.local'), 'API_TIMEOUT=5000\nOTHER=keep\n');
  const store = new Store(join(dir, 'data'));
  const db = workStore(store, () => {});
  const clock = { value: Date.parse('2026-12-21T10:00:00.000Z') };
  const service = createTuneService({
    store: db,
    projects: { getProject: id => { if (id !== 'p1') throw Object.assign(new Error('项目不存在'), { status: 404 }); return { id: 'p1', name: '演示', path: projectDir }; } },
    enabled, environment: { LAGENT_TUNES: enabled ? '1' : '0' },
    now: () => { clock.value += 1000; return clock.value; }
  });
  t.after(() => { store.close(); removeTempDir(dir); });
  return { service, projectDir, clock };
}

test('调参面板默认关闭：读列表返回 enabled:false，写操作 403', t => {
  const f = fixture(t, { enabled: false });
  assert.deepEqual(f.service.list('p1'), { enabled: false, params: [], title: '', historyCount: 0 });
  assert.throws(() => f.service.saveSchema('p1', sampleSchema), { status: 403 });
  assert.throws(() => f.service.applyValues('p1', { values: { gravity: 10 } }), { status: 403 });
  assert.throws(() => f.service.undo('p1'), { status: 403 });
});

test('声明驱动的调参面板：读取当前值、校验类型与范围、写回 JSON/YAML/env 并保留未声明内容', t => {
  const f = fixture(t);
  assert.equal(f.service.list('p1').params.length, 0, '没有 schema 时为空面板');
  const saved = f.service.saveSchema('p1', sampleSchema);
  assert.equal(saved.enabled, true);
  const gravity = saved.params.find(param => param.name === 'gravity');
  assert.equal(gravity.value, 12);
  assert.equal(gravity.mode, undefined, '内部解析细节不返回前端');
  assert.equal(saved.params.find(param => param.name === 'debug').value, true);
  assert.equal(saved.params.find(param => param.name === 'API_TIMEOUT').value, 5000);
  assert.ok(existsSync(join(f.projectDir, 'lagent.tunes.json')));

  const result = f.service.applyValues('p1', { values: { gravity: 20, theme: 'dark', accent: '#ff0000', debug: false, API_TIMEOUT: 8000 } });
  assert.equal(result.applied.length, 5);
  assert.equal(result.rerunSuggested, false, '有预览 URL 时不需要重跑');
  assert.equal(result.previewUrl, 'http://localhost:5173/');
  const config = JSON.parse(readFileSync(join(f.projectDir, 'src', 'config.json'), 'utf8'));
  assert.equal(config.physics.gravity, 20);
  assert.equal(config.player.speed, 7, '未改动的参数保持原值');
  assert.equal(config.ui.theme, 'dark');
  assert.equal(config.ui.accent, '#ff0000');
  assert.equal(config.other, 1, '无关字段原样保留');
  const yaml = readFileSync(join(f.projectDir, 'settings.yaml'), 'utf8');
  assert.match(yaml, /debug: false/);
  assert.match(yaml, /name: demo/);
  const env = readFileSync(join(f.projectDir, '.env.local'), 'utf8');
  assert.match(env, /API_TIMEOUT=8000/);
  assert.match(env, /OTHER=keep/);

  assert.throws(() => f.service.applyValues('p1', { values: { nope: 1 } }), { status: 400 });
  assert.throws(() => f.service.applyValues('p1', { values: { gravity: 999 } }), { status: 400 });
  assert.throws(() => f.service.applyValues('p1', { values: { gravity: 'abc' } }), { status: 400 });
  assert.throws(() => f.service.applyValues('p1', { values: { theme: 'neon' } }), { status: 400 });
  assert.throws(() => f.service.applyValues('p1', { values: { accent: 'red' } }), { status: 400 });
  assert.throws(() => f.service.applyValues('p1', { values: { debug: 'yes' } }), { status: 400 });
  assert.equal(JSON.parse(readFileSync(join(f.projectDir, 'src', 'config.json'), 'utf8')).physics.gravity, 20, '校验失败不写部分改动');
});

test('调参只能写项目目录内声明的安全文件：越界、受保护目录与符号链接逃逸均拒绝', t => {
  const f = fixture(t);
  const unsafe = () => ({ ...sampleSchema, params: [{ name: 'x', type: 'slider', file: 'src/config.json', jsonPath: 'a', default: 1 }] });
  f.service.saveSchema('p1', sampleSchema);
  assert.throws(() => f.service.saveSchema('p1', { ...sampleSchema, params: [{ ...sampleSchema.params[0], file: '../outside.json' }] }), { status: 403 });
  assert.throws(() => f.service.saveSchema('p1', { ...sampleSchema, params: [{ ...sampleSchema.params[0], file: 'C:/Windows/win.ini' }] }), { status: 400 });
  assert.throws(() => f.service.saveSchema('p1', { ...sampleSchema, params: [{ ...sampleSchema.params[0], file: '.git/config' }] }), { status: 403 });
  assert.throws(() => f.service.saveSchema('p1', { ...sampleSchema, params: [{ ...sampleSchema.params[0], file: 'lagent.tunes.json' }] }), { status: 400 });
  assert.throws(() => f.service.saveSchema('p1', { ...sampleSchema, params: [{ ...sampleSchema.params[0], jsonPath: '__proto__.polluted' }] }), { status: 400 });
  assert.throws(() => f.service.saveSchema('p1', unsafe()), { status: 400 }, '缺少 min/max 的 slider 拒绝');
  const rawSchema = { params: [{ name: 'x', type: 'toggle', file: 'toggle.json', jsonPath: 'flag', default: false }] };
  writeFileSync(join(f.projectDir, 'lagent.tunes.json'), JSON.stringify(rawSchema));
  assert.throws(() => f.service.applyValues('p1', { values: { x: true, y: 1 } }), { status: 400 });
  const applied = f.service.applyValues('p1', { values: { x: true } });
  assert.equal(applied.rerunSuggested, true, '无预览 URL 时提示需要重跑');
  assert.equal(JSON.parse(readFileSync(join(f.projectDir, 'toggle.json'), 'utf8')).flag, true);
});

test('调参历史与撤销：恢复改动前文件内容，支持多条记录，已撤销不能再撤销', t => {
  const f = fixture(t);
  f.service.saveSchema('p1', sampleSchema);
  const beforeConfig = readFileSync(join(f.projectDir, 'src', 'config.json'), 'utf8');
  const first = f.service.applyValues('p1', { values: { gravity: 15 } });
  const second = f.service.applyValues('p1', { values: { gravity: 25, theme: 'light' } });
  const list = f.service.history('p1');
  assert.equal(list.history.length, 2);
  assert.equal(list.history[0].id, second.historyId);
  assert.equal(list.history[0].changes[0].from, 15);
  assert.equal(list.history[0].changes[0].to, 25);
  const undone = f.service.undo('p1');
  assert.equal(undone.historyId, second.historyId);
  assert.equal(JSON.parse(readFileSync(join(f.projectDir, 'src', 'config.json'), 'utf8')).physics.gravity, 15);
  assert.equal(f.service.undo('p1').historyId, first.historyId);
  assert.equal(readFileSync(join(f.projectDir, 'src', 'config.json'), 'utf8'), beforeConfig, '全部撤销后与原始文件完全一致');
  assert.throws(() => f.service.undo('p1'), { status: 404 });
  assert.throws(() => f.service.undo('p1', second.historyId), { status: 404 });
});

test('导出独立调参 HTML：内嵌 schema 与当前值且转义脚本标签', t => {
  const f = fixture(t);
  f.service.saveSchema('p1', { ...sampleSchema, title: '面板 </script><img src=x>' });
  const exported = f.service.exportHtml('p1');
  assert.equal(exported.filename, '演示-tunes.html');
  assert.match(exported.html, /<!doctype html>/);
  assert.match(exported.html, /恢复初始值/);
  assert.doesNotMatch(exported.html, /<\/script><img/);
  assert.match(exported.html, /\\u003c\/script>/);
  assert.match(exported.html, /"gravity".*"value":12/);
});

test('调参路由：列表、保存声明、写回值、历史、撤销与导出', async t => {
  const f = fixture(t);
  const app = express();
  app.use(express.json());
  registerTuneRoutes(app, { tunes: f.service });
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
  const empty = await invoke('/api/work/projects/:id/tunes', 'GET', { params: { id: 'p1' } });
  assert.equal(empty.body.enabled, true);
  const saved = await invoke('/api/work/projects/:id/tunes/schema', 'PUT', { params: { id: 'p1' }, body: { schema: sampleSchema } });
  assert.equal(saved.body.params.length, 6);
  const applied = await invoke('/api/work/projects/:id/tunes/values', 'PUT', { params: { id: 'p1' }, body: { values: { gravity: 30 } } });
  assert.equal(applied.body.values.gravity, 30);
  const history = await invoke('/api/work/projects/:id/tunes/history', 'GET', { params: { id: 'p1' } });
  assert.equal(history.body.history.length, 1);
  const undone = await invoke('/api/work/projects/:id/tunes/undo', 'POST', { params: { id: 'p1' }, body: {} });
  assert.equal(undone.body.values.gravity, 12);
  const exported = await invoke('/api/work/projects/:id/tunes/export', 'GET', { params: { id: 'p1' } });
  assert.match(exported.body.html, /调参面板/);
});
