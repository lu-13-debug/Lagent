import test from 'node:test';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import express from 'express';
import { createExternalChatService, codexChildEnv, IDLE_RECYCLE_MS } from './work/external-chat/service.js';
import { registerExternalChatRoutes } from './work/external-chat/routes.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fakeSpawner() {
  const calls = [];
  const spawnImpl = (bin, args, options) => {
    const child = new EventEmitter();
    child.bin = bin; child.args = args; child.options = options;
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.written = '';
    child.stdin.on('data', chunk => { child.written += chunk.toString('utf8'); });
    child.killed = false; child.pid = 10000 + calls.length;
    child.kill = signal => { child.killed = true; child.killSignal = signal; return true; };
    calls.push(child);
    return child;
  };
  return { calls, spawnImpl };
}

function fixture(t, options = {}) {
  const dir = createTempDir('lagent-ext-chat-');
  const clock = { value: Date.parse('2026-12-21T10:00:00.000Z') };
  const { calls, spawnImpl } = fakeSpawner();
  const events = [];
  const service = createExternalChatService({
    spawnImpl, environment: { LAGENT_EXTERNAL_CHAT: '1', LAGENT_MASTER_KEY: 'lagent-secret' },
    home: options.home || join(dir, 'home'),
    now: () => clock.value, enabled: options.enabled !== false, idleMs: options.idleMs, silenceMs: options.silenceMs,
    startTimer: false
  });
  service.subscribe(event => events.push(event));
  t.after(() => { service.closeAll(); removeTempDir(dir); });
  const projectPath = join(dir, '中文 用户');
  mkdirSync(projectPath, { recursive: true });
  return { dir, clock, calls, service, events, projectPath };
}

test('外部会话续聊默认关闭：列表显示未开启，开启/发送 403', t => {
  const f = fixture(t, { enabled: false });
  assert.equal(f.service.list().enabled, false);
  assert.equal(f.service.list().chats.length, 0);
  assert.throws(() => f.service.open({ agent: 'claude-code', projectPath: f.projectPath }), { status: 403 });
  assert.throws(() => f.service.send('x', { text: 'hi' }), { status: 403 });
  assert.equal(f.calls.length, 0, '关闭时不启动任何进程');
  assert.equal(f.service.sweep().recycled.length, 0);
});

test('Claude Code 续聊：草稿会话随 init 迁移为真实 sessionId，流式事件转统一事件，关闭即杀进程', t => {
  const f = fixture(t);
  const opened = f.service.open({ agent: 'claude-code', projectPath: f.projectPath, title: '调布局', model: 'claude-sonnet-5-5' });
  assert.equal(opened.chat.status, 'starting');
  assert.match(opened.chat.sessionId, /^draft-/);
  assert.equal(f.calls.length, 1);
  const child = f.calls[0];
  assert.equal(child.bin, 'claude');
  assert.equal(child.options.shell, false);
  assert.equal(child.options.cwd, f.projectPath);
  assert.equal(child.options.env.OPENAI_API_KEY, undefined);
  assert.equal(child.options.env.LAGENT_MASTER_KEY, undefined, '不透传 Lagent 服务密钥');
  assert.ok(child.args.includes('--input-format') && child.args.includes('stream-json'));
  assert.ok(child.args.includes('--permission-mode') && child.args[child.args.indexOf('--permission-mode') + 1] === 'plan', '默认只读/计划档');
  assert.ok(child.args.includes('--session-id'), '新会话用草稿 id 作为 --session-id');
  assert.deepEqual(child.args.slice(child.args.indexOf('--model'), child.args.indexOf('--model') + 2), ['--model', 'claude-sonnet-5-5']);

  const sent = f.service.send(opened.chat.chatId, { text: '把按钮间距调大' });
  assert.equal(sent.accepted, true);
  assert.equal(sent.chat.status, 'running');
  const userLine = JSON.parse(child.written.trim().split('\n')[0]);
  assert.equal(userLine.type, 'user');
  assert.equal(userLine.message.content[0].text, '把按钮间距调大');
  assert.throws(() => f.service.send(opened.chat.chatId, { text: '连发' }), { status: 409 });

  child.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'real-session-123', model: 'claude-sonnet-5-5' })}\n`);
  child.stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '好的，' } } })}\n`);
  child.stdout.write(`${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '好的，已调整间距。' }] } })}\n`);
  child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', result: '好的，已调整间距。', session_id: 'real-session-123', usage: { input_tokens: 10, output_tokens: 5 } })}\n`);
  const chat = f.service.get(opened.chat.chatId);
  assert.equal(chat.sessionId, 'real-session-123');
  assert.equal(chat.draftSession, false);
  assert.equal(chat.status, 'idle');
  const types = f.events.map(event => event.type);
  assert.ok(types.includes('session') && types.includes('delta') && types.includes('message') && types.includes('done'));
  assert.equal(f.events.find(event => event.type === 'delta').text, '好的，');
  assert.equal(f.events.find(event => event.type === 'done').usage.output_tokens, 5);
  const transcript = f.service.messages(opened.chat.chatId).messages;
  assert.equal(transcript[0].role, 'user');
  assert.equal(transcript.filter(item => item.role === 'assistant').at(-1).text, '好的，已调整间距。');

  child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', result: '第二轮', session_id: 'real-session-123' })}\n`);
  const closed = f.service.close(opened.chat.chatId);
  assert.equal(closed.closed, true);
  assert.equal(child.killed, true);
  assert.throws(() => f.service.get(opened.chat.chatId), { status: 404 });

  const resumed = f.service.open({ agent: 'claude-code', projectPath: f.projectPath, sessionId: 'real-session-123', permission: 'edit' });
  const second = f.calls[1];
  assert.ok(second.args.includes('--resume'));
  assert.equal(second.args[second.args.indexOf('--resume') + 1], 'real-session-123');
  assert.equal(second.args[second.args.indexOf('--permission-mode') + 1], 'acceptEdits');
  assert.equal(second.args.includes('--session-id'), false);
  second.stdout.write(`${JSON.stringify({ type: 'set_model', model: 'x' })}\n`);
  f.service.send(resumed.chat.chatId, { text: '继续' });
  const model = f.service.setModel(resumed.chat.chatId, 'claude-opus-5-5');
  assert.equal(model.chat.model, 'claude-opus-5-5');
  assert.match(second.written, /"type":"set_model","model":"claude-opus-5-5"/);
});

test('Codex 续聊：没有 OPENAI_API_KEY 时读取本机 auth.json 注入子进程，但不出现在任何公开信息里', t => {
  const home = join(createTempDir('lagent-codex-home-'), 'user');
  const codexDir = join(home, '.codex');
  mkdirSync(codexDir, { recursive: true });
  writeFileSync(join(codexDir, 'auth.json'), JSON.stringify({ OPENAI_API_KEY: 'sk-codex-secret-token' }));
  const env = codexChildEnv({ LAGENT_EXTERNAL_CHAT: '1' }, home);
  assert.equal(env.OPENAI_API_KEY, 'sk-codex-secret-token');
  const f = fixture(t, { home });
  const opened = f.service.open({ agent: 'codex', projectPath: f.projectPath, sessionId: 'thread-abc' });
  const child = f.calls[0];
  assert.equal(child.bin, 'codex');
  assert.deepEqual(child.args, ['app-server']);
  assert.equal(child.options.env.OPENAI_API_KEY, 'sk-codex-secret-token');
  assert.ok(!JSON.stringify(f.service.list()).includes('sk-codex-secret-token'), '列表不泄露令牌');
  f.service.send(opened.chat.chatId, { text: '继续改样式' });
  assert.match(child.written, /"method":"turn\/start"/);
  child.stdout.write(`${JSON.stringify({ method: 'item/agentMessage/delta', params: { delta: '正在改' } })}\n`);
  child.stdout.write(`${JSON.stringify({ method: 'turn/completed', params: { threadId: 'thread-abc', usage: { input: 3 } } })}\n`);
  assert.equal(f.service.get(opened.chat.chatId).status, 'idle');
  assert.ok(f.events.some(event => event.type === 'delta' && event.text === '正在改'));
  assert.ok(f.events.some(event => event.type === 'done' && event.sessionId === 'thread-abc'));
  assert.ok(!JSON.stringify(f.events).includes('sk-codex-secret-token'), '事件流不泄露令牌');
  f.service.close(opened.chat.chatId);
  removeTempDir(join(home, '..'));
});

test('OpenCode ACP：initialize → session/new → session/prompt，权限请求默认拒绝，可切换模型；Copilot 用 --acp', t => {
  const f = fixture(t);
  const opened = f.service.open({ agent: 'opencode', projectPath: f.projectPath, sessionId: 'draft-acp' });
  const child = f.calls[0];
  assert.equal(child.bin, 'opencode');
  assert.deepEqual(child.args, ['acp']);
  const first = JSON.parse(child.written.trim().split('\n')[0]);
  assert.equal(first.method, 'initialize');
  child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: first.id, result: { protocolVersion: 1 } })}\n`);
  const lines = child.written.trim().split('\n').map(line => JSON.parse(line));
  const newSession = lines.find(line => line.method === 'session/new');
  assert.ok(newSession, '初始化后自动建会话');
  assert.equal(newSession.params.cwd, f.projectPath);
  f.service.send(opened.chat.chatId, { text: '检查按钮样式' });
  assert.ok(!child.written.includes('session/prompt'), 'ACP 会话就绪前先排队');
  child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: newSession.id, result: { sessionId: 'ses-1', models: { currentModelId: 'gpt-x' } } })}\n`);
  assert.equal(f.service.get(opened.chat.chatId).sessionId, 'ses-1');
  assert.match(child.written, /"method":"session\/prompt".*检查按钮样式/);
  child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '看到样式了' } } } })}\n`);
  assert.ok(f.events.some(event => event.type === 'delta' && event.text === '看到样式了'));
  child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: { sessionId: 'ses-1' } })}\n`);
  const reply = child.written.trim().split('\n').map(line => JSON.parse(line)).find(line => line.id === 99);
  assert.deepEqual(reply.result, { outcome: { outcome: 'cancelled' } });
  assert.ok(f.events.some(event => event.type === 'permission'));
  assert.equal(f.service.get(opened.chat.chatId).pendingPermission !== undefined, true);
  f.service.close(opened.chat.chatId);
  const copilot = f.service.open({ agent: 'copilot-cli', projectPath: f.projectPath });
  const copilotChild = f.calls[1];
  assert.deepEqual(copilotChild.args, ['--acp']);
  assert.equal(copilot.chat.agent, 'copilot-cli');
});

test('空闲 15 分钟回收与静默看门狗：运行中长时间无输出会报错并结束进程', t => {
  const f = fixture(t, { idleMs: IDLE_RECYCLE_MS, silenceMs: 5000 });
  const opened = f.service.open({ agent: 'claude-code', projectPath: f.projectPath });
  const child = f.calls[0];
  f.clock.value += IDLE_RECYCLE_MS - 1000;
  assert.equal(f.service.sweep().recycled.length, 0, '未到 15 分钟不回收');
  f.clock.value += 2000;
  const recycled = f.service.sweep();
  assert.deepEqual(recycled.recycled, [opened.chat.chatId]);
  assert.equal(child.killed, true);
  assert.equal(f.service.list().chats.length, 0);

  const running = f.service.open({ agent: 'claude-code', projectPath: f.projectPath });
  const second = f.calls[1];
  f.service.send(running.chat.chatId, { text: '开始' });
  f.clock.value += 6000;
  second.stdout.write(`${JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: '还在' } } })}\n`);
  assert.equal(f.service.sweep().recycled.length, 0, '有输出时看门狗不触发');
  f.clock.value += 6000;
  f.service.sweep();
  const chat = f.service.get(running.chat.chatId);
  assert.equal(chat.status, 'exited');
  assert.match(chat.lastError, /静默看门狗/);
  assert.equal(second.killed, true);
});

test('外部会话续聊路由：开启会话、发消息、切换模型、关闭；SSE 推送统一事件', async t => {
  const f = fixture(t);
  const app = express();
  app.use(express.json());
  registerExternalChatRoutes(app, { externalChat: f.service });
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
  const listed = await invoke('/api/work/external-chat', 'GET');
  assert.equal(listed.body.enabled, true);
  const created = await invoke('/api/work/external-chat/sessions', 'POST', { body: { agent: 'claude-code', projectPath: f.projectPath, sessionId: 'route-session' } });
  assert.equal(created.status, 201);
  const chatId = created.body.chat.chatId;
  const sent = await invoke('/api/work/external-chat/sessions/:chatId/messages', 'POST', { params: { chatId }, body: { text: '你好' } });
  assert.equal(sent.status, 202);
  assert.equal(sent.body.accepted, true);
  const model = await invoke('/api/work/external-chat/sessions/:chatId/model', 'POST', { params: { chatId }, body: { model: 'claude-opus-5-5' } });
  assert.equal(model.body.chat.model, 'claude-opus-5-5');
  const bad = await invoke('/api/work/external-chat/sessions/:chatId/messages', 'POST', { params: { chatId: 'missing' }, body: { text: 'x' } });
  assert.equal(bad.status, 404);
  const removed = await invoke('/api/work/external-chat/sessions/:chatId', 'DELETE', { params: { chatId } });
  assert.equal(removed.body.closed, true);
});
