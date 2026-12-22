import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import http from 'node:http';
import express from 'express';
import { Store } from './store.js';
import { workStore } from './work/store.js';
import { createReferenceService } from './work/references.js';
import { registerReferenceRoutes } from './work/reference-routes.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489', 'hex');

function fixture(t, { enabled = true, analyzer = null } = {}) {
  const dir = createTempDir('lagent-references-');
  const dataDir = join(dir, 'data');
  const store = new Store(dataDir);
  const db = workStore(store, () => {});
  const projects = new Map([
    ['p1', { id: 'p1', name: '演示项目', path: join(dir, 'p1') }],
    ['p2', { id: 'p2', name: '另一个项目', path: join(dir, 'p2') }]
  ]);
  const clock = { value: Date.parse('2026-12-21T09:00:00.000Z') };
  const service = createReferenceService({
    store: db, dataDir, analyzer,
    projects: { getProject: id => { const row = projects.get(id); if (!row) throw Object.assign(new Error('项目不存在'), { status: 404 }); return row; } },
    enabled, environment: { LAGENT_PROJECT_REFERENCES: enabled ? '1' : '0' },
    now: () => { clock.value += 1000; return clock.value; }
  });
  t.after(() => { store.close(); removeTempDir(dir); });
  return { dir, dataDir, store, db, service };
}

test('参考库默认关闭：列表不可见、写入 403、任务上下文为空', async t => {
  const f = fixture(t, { enabled: false });
  assert.deepEqual(f.service.list('p1'), { enabled: false, references: [] });
  assert.throws(() => f.service.add('p1', { kind: 'url', name: '首页', url: 'https://example.com' }), { status: 403 });
  await assert.rejects(() => f.service.analyze('p1', 'x'), { status: 403 });
  assert.deepEqual(f.service.contextFor('p1', ['x']), { ids: [], text: '' });
});

test('参考库上传图片/视频/链接/示范：校验类型与大小，删除会清理文件', t => {
  const f = fixture(t);
  const image = f.service.add('p1', { kind: 'image', name: '首页截图.png', mime: 'image/png', purpose: 'layout', note: '看信息层级', dataBase64: PNG_BYTES.toString('base64') });
  assert.equal(image.kind, 'image');
  assert.equal(image.hasFile, true);
  assert.equal(image.purposeLabel, '布局');
  assert.equal(JSON.stringify(image).includes('file'), false, '不暴露服务器文件路径');
  const filesBefore = f.service.contentOf('p1', image.id);
  assert.equal(existsSync(filesBefore.file), true);
  assert.equal(filesBefore.mime, 'image/png');
  const updated = f.service.update('p1', image.id, { purpose: 'art', note: '改为美术风格' });
  assert.equal(updated.purpose, 'art');
  assert.equal(updated.note, '改为美术风格');
  const video = f.service.add('p1', { kind: 'video', name: '录屏.mp4', mime: 'video/mp4', purpose: 'interaction', dataBase64: Buffer.from('ftypmp42').toString('base64') });
  assert.equal(video.kind, 'video');
  const link = f.service.add('p1', { kind: 'url', name: '灵感站', url: 'https://example.com/inspiration', purpose: 'copy' });
  assert.equal(link.url, 'https://example.com/inspiration');
  const demo = f.service.add('p1', { kind: 'demo', name: '登录流程示范', steps: ['打开首页', '点击登录', '输入验证码'], frames: [{ mime: 'image/png', name: '第一步', dataBase64: PNG_BYTES.toString('base64') }] });
  assert.equal(demo.purpose, 'demo');
  assert.equal(demo.demo.frameCount, 1);
  assert.equal(f.service.list('p1').references.length, 4);
  assert.throws(() => f.service.add('p1', { kind: 'image', mime: 'image/svg+xml', dataBase64: PNG_BYTES.toString('base64') }), { status: 400 });
  assert.throws(() => f.service.add('p1', { kind: 'image', mime: 'image/png', dataBase64: Buffer.alloc(8 * 1024 * 1024 + 1).toString('base64') }), { status: 400 });
  assert.throws(() => f.service.add('p1', { kind: 'url', name: '坏链接', url: 'javascript:alert(1)' }), { status: 400 });
  assert.throws(() => f.service.add('p1', { kind: 'demo', steps: [] }), { status: 400 });
  assert.throws(() => f.service.add('p1', { kind: 'demo', steps: Array.from({ length: 41 }, () => '点一下') }), { status: 400 });
  assert.throws(() => f.service.add('p1', { kind: 'url', name: 'x', url: 'https://example.com', purpose: 'unknown' }), { status: 400 });
  assert.throws(() => f.service.remove('p2', image.id), { status: 404 }, '不能跨项目删除');
  f.service.remove('p1', image.id);
  assert.equal(existsSync(filesBefore.file), false, '删除参考时清理磁盘文件');
  assert.equal(f.service.list('p1').references.length, 3);
});

test('参考图分析生成风格提示词卡；未配置模型返回 503，非图片 400', async t => {
  const calls = [];
  const f = fixture(t, { analyzer: async input => { calls.push(input); return { text: '## 风格提示词卡\n- 关键词：极简\n- 可复用提示词：白色卡片配深色文字', model: { provider: 'test', model: 'vision-1' } }; } });
  const image = f.service.add('p1', { kind: 'image', name: '参考.png', mime: 'image/png', purpose: 'art', note: '喜欢这个留白', dataBase64: PNG_BYTES.toString('base64') });
  const card = await f.service.analyze('p1', image.id);
  assert.match(card.promptCard.prompt, /可复用提示词/);
  assert.equal(card.promptCard.model, 'vision-1');
  assert.equal(card.promptCard.purpose, 'art');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].base64, PNG_BYTES.toString('base64'), '只有显式分析时才把图片内容交给模型');
  assert.equal(calls[0].note, '喜欢这个留白');
  const link = f.service.add('p1', { kind: 'url', name: '链接', url: 'https://example.com' });
  await assert.rejects(() => f.service.analyze('p1', link.id), { status: 400 });
  const noModel = fixture(t);
  const picture = noModel.service.add('p1', { kind: 'image', name: '参考.png', mime: 'image/png', dataBase64: PNG_BYTES.toString('base64') });
  await assert.rejects(() => noModel.service.analyze('p1', picture.id), { status: 503 });
});

test('参考只把勾选条目的摘要与提示词卡带入任务，不含原图字节与文件路径，未勾选不出现', async t => {
  const f = fixture(t, { analyzer: async () => ({ text: '风格提示词卡：暖色按钮与大留白', model: { model: 'vision-1' } }) });
  const selected = f.service.add('p1', { kind: 'image', name: '按钮参考.png', mime: 'image/png', purpose: 'art', note: '主按钮要暖色', dataBase64: PNG_BYTES.toString('base64') });
  await f.service.analyze('p1', selected.id);
  const unselected = f.service.add('p1', { kind: 'url', name: '不要带上的链接', url: 'https://secret.example.com/page', note: '敏感说明' });
  const demo = f.service.add('p1', { kind: 'demo', name: '下单示范', steps: ['选商品', '填地址', '确认下单'] });
  const ctx = f.service.contextFor('p1', [selected.id, demo.id]);
  assert.deepEqual(ctx.ids.sort(), [selected.id, demo.id].sort());
  assert.match(ctx.text, /按钮参考\.png/);
  assert.match(ctx.text, /风格提示词卡：暖色按钮与大留白/);
  assert.match(ctx.text, /示范步骤：1\. 选商品；2\. 填地址；3\. 确认下单/);
  assert.doesNotMatch(ctx.text, /不要带上的链接|secret\.example\.com|敏感说明/);
  assert.equal(ctx.text.includes(PNG_BYTES.toString('base64').slice(0, 16)), false, '不带原图字节');
  assert.equal(ctx.text.includes('project-references'), false, '不带服务器文件路径');
  assert.deepEqual(f.service.contextFor('p1', []), { ids: [], text: '' });
  assert.deepEqual(f.service.contextFor('p2', [selected.id]), { ids: [], text: '' }, '跨项目不可带入');
  assert.ok([...f.service.contextFor('p1', [selected.id, demo.id], { maxChars: 10 }).text].length <= 1200);
});

test('参考库 HTTP 上传：二进制流路由、列表、分析、内容与删除', async t => {
  const dir = createTempDir('lagent-ref-http-');
  const projectDir = join(dir, 'demo');
  mkdirSync(projectDir, { recursive: true });
  const store = new Store(join(dir, 'data'));
  const project = { id: 'p1', name: '演示项目', path: projectDir };
  const service = createReferenceService({
    store: workStore(store, () => {}), dataDir: join(dir, 'data'), projects: { getProject: () => project },
    analyzer: async () => ({ text: '提示词卡：蓝色系数据看板', model: { model: 'vision-test' } }),
    environment: { LAGENT_PROJECT_REFERENCES: '1' }
  });
  const app = express();
  app.use(express.json());
  registerReferenceRoutes(app, { references: service });
  app.use((error, _req, res, _next) => res.status(error.status || 400).json({ error: error.message }));
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); removeTempDir(dir); });
  const upload = await fetch(`${base}/api/work/projects/p1/references/upload`, {
    method: 'POST', body: PNG_BYTES,
    headers: { 'Content-Type': 'application/octet-stream', 'X-Reference-Kind': 'image', 'X-Reference-Mime': 'image/png', 'X-Reference-Name': encodeURIComponent('首页截图.png'), 'X-Reference-Purpose': 'layout', 'X-Reference-Note': encodeURIComponent('看布局') }
  });
  assert.equal(upload.status, 201);
  const uploaded = (await upload.json()).reference;
  assert.equal(uploaded.name, '首页截图.png');
  const listed = await (await fetch(`${base}/api/work/projects/p1/references`)).json();
  assert.equal(listed.enabled, true);
  assert.equal(listed.references.length, 1);
  const analyzed = await (await fetch(`${base}/api/work/projects/p1/references/${uploaded.id}/analyze`, { method: 'POST' })).json();
  assert.match(analyzed.reference.promptCard.prompt, /提示词卡/);
  const content = await fetch(`${base}/api/work/projects/p1/references/${uploaded.id}/content`);
  assert.equal(content.status, 200);
  assert.equal(content.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await content.arrayBuffer()), PNG_BYTES);
  const removed = await (await fetch(`${base}/api/work/projects/p1/references/${uploaded.id}`, { method: 'DELETE' })).json();
  assert.equal(removed.id, uploaded.id);
  const after = await (await fetch(`${base}/api/work/projects/p1/references`)).json();
  assert.equal(after.references.length, 0);
});

test('项目对话路由会把勾选参考摘要注入任务上下文，未勾选时不出现', async t => {
  const dir = createTempDir('lagent-ref-chat-');
  const projectDir = join(dir, 'demo');
  mkdirSync(projectDir, { recursive: true });
  const store = new Store(join(dir, 'data'));
  const seenPrompts = [];
  const executor = {
    id: 'model', name: '测试模型', kind: 'model', available: true, requiresDataset: false, capabilities: [],
    defaultInput: text => ({ prompt: text }), validateInput: input => input,
    start(ticket) { seenPrompts.push(String(ticket.executorInput?.prompt || ticket.prompt || ticket.goal || '')); return { id: ticket.id, status: 'completed', report: { summary: 'ok' }, artifacts: {} }; },
    get: () => null, stop() {}
  };
  const previous = process.env.LAGENT_PROJECT_REFERENCES;
  process.env.LAGENT_PROJECT_REFERENCES = '1';
  const app = express();
  app.use(express.json());
  const close = registerWork(app, store, createExecutorRegistry([executor]), { workspace: dir, ownerId: 'local', home: dir });
  t.after(() => { close(); if (previous === undefined) delete process.env.LAGENT_PROJECT_REFERENCES; else process.env.LAGENT_PROJECT_REFERENCES = previous; store.close(); removeTempDir(dir); });
  const routeOf = (path, method) => app.router.stack.find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()])?.route.stack[0].handle;
  const invoke = async (path, method = 'GET', req = {}) => {
    let output; let statusCode = 200;
    const res = { status(value) { statusCode = value; return this; }, json(value) { output = value; return this; }, send(value) { output = value; return this; }, set() { return this; }, type() { return this; } };
    await routeOf(path, method)({ query: {}, params: {}, body: {}, ...req }, res);
    return { status: statusCode, body: output };
  };
  const created = await invoke('/api/work/projects', 'POST', { body: { path: projectDir, name: '演示项目' } });
  const id = created.body.project.id;
  const reference = await invoke('/api/work/projects/:id/references', 'POST', { params: { id }, body: { kind: 'url', name: '首页参考', url: 'https://example.com/ref', purpose: 'layout', note: '保留大留白' } });
  assert.equal(reference.status, 201, JSON.stringify(reference.body));
  const link = reference.body.reference;
  const chat = await invoke('/api/work/projects/:id/chats', 'POST', { params: { id }, body: { executorId: 'model' } });
  assert.equal(chat.status, 201, JSON.stringify(chat.body));
  const chatId = chat.body.chat.id;
  const withRef = await invoke('/api/work/chats/:id/messages', 'POST', { params: { id: chatId }, body: { text: '做首页', references: [link.id] } });
  assert.equal(withRef.status, 201, JSON.stringify(withRef.body));
  assert.ok(seenPrompts.some(text => text.includes('参考素材') && text.includes('首页参考') && text.includes('保留大留白') && text.includes('https://example.com/ref')), '选中的参考摘要进入任务上下文');
  assert.ok(seenPrompts.every(text => !text.includes('data:image') && !text.includes('project-references')), '不携带原图字节或服务器文件路径');
  seenPrompts.length = 0;
  const withoutRef = await invoke('/api/work/chats/:id/messages', 'POST', { params: { id: chatId }, body: { text: '再改一下' } });
  assert.equal(withoutRef.status, 201);
  assert.ok(seenPrompts.length > 0);
  assert.ok(seenPrompts.every(text => !text.includes('参考素材')), '未勾选时不注入参考');
});
