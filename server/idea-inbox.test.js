import test from 'node:test';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import express from 'express';
import { Store } from './store.js';
import { workStore } from './work/store.js';
import { compileIdeaLocally, createIdeaInbox, ideaTaskText } from './work/idea-inbox.js';
import { registerIdeaRoutes } from './work/idea-routes.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fixture(t, { enabled = true, compiler = null } = {}) {
  const dir = createTempDir('lagent-ideas-');
  const store = new Store(join(dir, 'data'));
  const db = workStore(store, () => {});
  const projects = new Map([['p1', { id: 'p1', name: '演示项目', path: join(dir, 'p1') }]]);
  const clock = { value: Date.parse('2026-12-21T10:00:00.000Z') };
  const ideas = createIdeaInbox({
    store: db, compiler,
    projects: { getProject: id => { const row = projects.get(id); if (!row) throw Object.assign(new Error('项目不存在'), { status: 404 }); return row; } },
    enabled, environment: { LAGENT_IDEA_INBOX: enabled ? '1' : '0' },
    now: () => { clock.value += 1000; return clock.value; }
  });
  t.after(() => { store.close(); removeTempDir(dir); });
  return { store, db, ideas, clock };
}

test('想法收件箱默认关闭：列表为空、写入 403、确认不可用', t => {
  const f = fixture(t, { enabled: false });
  assert.deepEqual(f.ideas.list('p1'), { enabled: false, ideas: [] });
  assert.throws(() => f.ideas.add('p1', { text: '做个登录页' }), { status: 403 });
  assert.throws(() => f.ideas.confirm('p1', 'x'), { status: 403 });
  assert.throws(() => f.ideas.feedback({ ticketId: 't1', text: '不对' }, () => {}), { status: 403 });
});

test('口语化想法编译为结构化草稿：目标、约束、禁止项、验收命令与优先级', async t => {
  const f = fixture(t);
  const local = compileIdeaLocally('做一个登录页。必须支持手机号验证码登录。不要改后端接口。验收命令 npm test。很紧急！');
  assert.equal(local.goal, '做一个登录页');
  assert.deepEqual(local.constraints, ['必须支持手机号验证码登录']);
  assert.deepEqual(local.prohibitions, ['不要改后端接口']);
  assert.deepEqual(local.verifyCommands, ['npm test']);
  assert.equal(local.priority, 'high');

  const idea = f.ideas.add('p1', { text: '做一个登录页，必须支持手机号，不要改后端，验收命令 `npm run check:changed`，不急' });
  assert.equal(idea.status, 'inbox');
  assert.equal(idea.draft, null);
  const compiled = await f.ideas.compile('p1', idea.id);
  assert.equal(compiled.status, 'draft');
  assert.equal(compiled.draft.goal, '做一个登录页');
  assert.ok(compiled.draft.constraints.includes('必须支持手机号'));
  assert.ok(compiled.draft.prohibitions.includes('不要改后端'));
  assert.deepEqual(compiled.draft.verifyCommands, ['npm run check:changed']);
  assert.equal(compiled.draft.priority, 'low');
  assert.match(ideaTaskText(compiled.draft), /目标：做一个登录页/);
  assert.match(ideaTaskText(compiled.draft), /验收命令：/);
  assert.equal(compiled.compiledBy, 'local');
});

test('模型编译器可用时采用其结果，失败时退回本地草稿', async t => {
  let calls = 0;
  const f = fixture(t, { compiler: async input => { calls += 1; assert.match(input.text, /登录/); return { draft: { goal: '模型整理的目标', constraints: ['用手机号'], prohibitions: ['不改后端'], verifyCommands: ['npm test'], priority: 'high' } }; } });
  const idea = f.ideas.add('p1', { text: '登录那个事情你帮我弄一下' });
  const compiled = await f.ideas.compile('p1', idea.id);
  assert.equal(compiled.compiledBy, 'model');
  assert.equal(compiled.draft.goal, '模型整理的目标');
  assert.equal(compiled.draft.priority, 'high');
  assert.equal(calls, 1);
  const failing = fixture(t, { compiler: async () => { throw Object.assign(new Error('模型不可用'), { status: 503 }); } });
  const second = failing.ideas.add('p1', { text: '做一个导出按钮，不要动数据库' });
  const fallback = await failing.ideas.compile('p1', second.id);
  assert.equal(fallback.compiledBy, 'local');
  assert.match(fallback.draft.goal, /导出按钮/);
  assert.ok(fallback.draft.prohibitions.includes('不要动数据库'));
});

test('确认草稿才能建任务，可修改草稿；多条想法合并去重', async t => {
  const f = fixture(t);
  const first = f.ideas.add('p1', { text: '做一个导出按钮\n必须支持 CSV\n不要动数据库' });
  assert.throws(() => f.ideas.confirm('p1', first.id), { status: 409 });
  await f.ideas.compile('p1', first.id);
  const confirmed = f.ideas.confirm('p1', first.id, { goal: '导出订单为 CSV', constraints: ['必须支持 CSV'], prohibitions: ['不要动数据库'], verifyCommands: ['npm test'], priority: 'normal' });
  assert.equal(confirmed.idea.status, 'confirmed');
  assert.equal(confirmed.text.includes('目标：导出订单为 CSV'), true);
  const dispatched = f.ideas.markDispatched('p1', first.id, 'ticket-1');
  assert.equal(dispatched.status, 'dispatched');
  assert.equal(dispatched.ticketId, 'ticket-1');
  const a = f.ideas.add('p1', { text: '首页要快。支持导出 CSV' });
  const b = f.ideas.add('p1', { text: '首页要快。支持导出 CSV。不要改后端' });
  const merged = f.ideas.merge('p1', [a.id, b.id]);
  assert.equal(merged.idea.text, '首页要快；支持导出 CSV；不要改后端');
  assert.deepEqual(merged.merged.sort(), [a.id, b.id].sort());
  const list = f.ideas.list('p1').ideas;
  assert.equal(list.find(item => item.id === a.id).status, 'merged');
  assert.equal(list.find(item => item.id === a.id).mergedInto, merged.idea.id);
  assert.throws(() => f.ideas.merge('p1', [a.id]), { status: 400 });
  assert.throws(() => f.ideas.add('p1', { text: '' }), { status: 400 });
  assert.throws(() => f.ideas.add('p1', { text: 'x'.repeat(3001) }), { status: 400 });
  f.ideas.remove('p1', merged.idea.id);
  assert.equal(f.ideas.list('p1').ideas.some(item => item.id === merged.idea.id), false);
});

test('失败任务反馈返工：带反馈调用重试，轮次超限 409，重试失败不记轮次', t => {
  const f = fixture(t);
  const calls = [];
  const retry = (ticketId, feedback) => { calls.push({ ticketId, feedback }); };
  const one = f.ideas.feedback({ ticketId: 't1', text: '按钮颜色不对' }, retry);
  assert.equal(one.rounds, 1);
  assert.equal(one.remaining, 1);
  assert.match(calls[0].feedback, /第 1 轮/);
  assert.match(calls[0].feedback, /按钮颜色不对/);
  const two = f.ideas.feedback({ ticketId: 't1', text: '还是不对，看设计稿' }, retry);
  assert.equal(two.rounds, 2);
  assert.equal(two.remaining, 0);
  assert.throws(() => f.ideas.feedback({ ticketId: 't1', text: '第三轮' }, retry), { status: 409 });
  assert.equal(calls.length, 2);
  let attempts = 0;
  assert.throws(() => f.ideas.feedback({ ticketId: 't2', text: '第一轮' }, () => { attempts += 1; throw Object.assign(new Error('工单当前不可重试'), { status: 409 }); }), { status: 409 });
  assert.equal(attempts, 1);
  const ok = f.ideas.feedback({ ticketId: 't2', text: '修好了再来' }, () => {});
  assert.equal(ok.rounds, 1, '重试失败不占用返工轮次');
  assert.throws(() => f.ideas.feedback({ ticketId: 't1', text: '' }, retry), { status: 400 });
  assert.throws(() => f.ideas.feedback({ ticketId: 't1', text: 'x'.repeat(1201) }, retry), { status: 400 });
});

test('想法路由：编译、确认派单与反馈返工路由', async t => {
  const f = fixture(t);
  const dispatched = [];
  const retried = [];
  const engine = {
    createProjectChat(projectId, input) { return { chat: { id: 'chat-1', projectId, executorId: input.executorId } }; },
    projectChatMessages(chatId, input) { dispatched.push({ chatId, input }); return [{ id: 'ticket-new', conversationId: 'conv-1' }]; },
    action(ticketId, action, input) { retried.push({ ticketId, action, input }); return { id: ticketId, status: 'working' }; }
  };
  const app = express();
  app.use(express.json());
  registerIdeaRoutes(app, { ideas: f.ideas, engine });
  app.use((error, _req, res, _next) => res.status(error.status || 400).json({ error: error.message }));
  const routeOf = (path, method) => app.router.stack.find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()])?.route.stack[0].handle;
  const invoke = async (path, method = 'GET', req = {}) => {
    let output; let statusCode = 200;
    const res = { status(value) { statusCode = value; return this; }, json(value) { output = value; return this; } };
    await routeOf(path, method)({ query: {}, params: {}, body: {}, ...req }, res);
    return { status: statusCode, body: output };
  };
  const added = await invoke('/api/work/projects/:id/ideas', 'POST', { params: { id: 'p1' }, body: { text: '做一个搜索框，必须支持模糊匹配，不要改索引' } });
  assert.equal(added.status, 201);
  const ideaId = added.body.idea.id;
  const compiled = await invoke('/api/work/projects/:id/ideas/:ideaId/compile', 'POST', { params: { id: 'p1', ideaId } });
  assert.equal(compiled.body.idea.status, 'draft');
  const confirmed = await invoke('/api/work/projects/:id/ideas/:ideaId/confirm', 'POST', { params: { id: 'p1', ideaId }, body: {} });
  assert.equal(confirmed.status, 201);
  assert.equal(confirmed.body.idea.status, 'dispatched');
  assert.equal(confirmed.body.ticket.id, 'ticket-new');
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].chatId, 'chat-1');
  assert.match(dispatched[0].input.text, /目标：/);
  assert.match(dispatched[0].input.text, /不要改索引/);
  const feedback = await invoke('/api/work/ideas/feedback', 'POST', { body: { ticketId: 'ticket-new', text: '模糊匹配结果排序不对' } });
  assert.equal(feedback.status, 200);
  assert.equal(feedback.body.rounds, 1);
  assert.equal(retried.length, 1);
  assert.equal(retried[0].action, 'retry');
  assert.match(retried[0].input.feedback, /模糊匹配结果排序不对/);
  const listed = await invoke('/api/work/projects/:id/ideas', 'GET', { params: { id: 'p1' } });
  assert.equal(listed.body.ideas.length, 1);
});
