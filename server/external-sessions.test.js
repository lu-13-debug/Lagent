import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import { Store } from './store.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createExternalSessionService } from './work/external-sessions/index.js';
import { parseClaudeSessionFile, parseCodexSessionFile } from './work/external-sessions/jsonl-adapters.js';
import { openReadOnly, parseCopilotDb, parseOpencodeDb, readCopilotMessages, readOpencodeMessages } from './work/external-sessions/sqlite-adapters.js';
import { cleanChatText, finishTokens } from './work/external-sessions/text.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const jsonl = rows => `${rows.map(row => JSON.stringify(row)).join('\n')}\n`;
const STAMP = '2026-12-21T10:00:00.000Z';

function writeClaudeFixture(home, { sessionId = '11111111-2222-3333-4444-555555555555', title = '修复结算页' } = {}) {
  const dir = join(home, '.claude', 'projects', 'D--dev-demo');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${sessionId}.jsonl`);
  writeFileSync(file, jsonl([
    { type: 'user', sessionId, cwd: 'D:\\dev\\demo', timestamp: STAMP, message: { role: 'user', content: '<system-reminder>忽略我</system-reminder>\n帮我修结算页' } },
    { type: 'ai-title', sessionId, aiTitle: title },
    { type: 'assistant', sessionId, timestamp: '2026-12-21T10:00:05.000Z', message: { id: 'm1', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'thinking', thinking: '先看代码' }, { type: 'text', text: '我先读一下文件' }, { type: 'tool_use', name: 'Read', input: { file_path: 'src/a.ts' } }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 } } },
    { type: 'assistant', sessionId, timestamp: '2026-12-21T10:00:06.000Z', message: { id: 'm1', role: 'assistant', content: [], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 20 } } },
    { type: 'user', sessionId, timestamp: '2026-12-21T10:00:07.000Z', message: { role: 'user', content: [{ type: 'tool_result', content: [{ type: 'text', text: '文件内容 ok' }] }] } },
    { type: 'assistant', sessionId, timestamp: '2026-12-21T10:00:08.000Z', message: { id: 'm2', role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: '已修复并通过测试' }], usage: { input_tokens: 20, output_tokens: 10, cache_read_input_tokens: 50 } } }
  ]));
  return file;
}

function writeCodexFixture(home, { id = '0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee' } = {}) {
  const dir = join(home, '.codex', 'sessions', '2026', '12', '21');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `rollout-2026-12-21T10-00-00-${id}.jsonl`);
  writeFileSync(file, jsonl([
    { timestamp: STAMP, type: 'session_meta', payload: { id, session_id: id, cwd: 'D:\\dev\\demo' } },
    { timestamp: STAMP, type: 'turn_context', payload: { cwd: 'D:\\dev\\demo', model: 'gpt-5-codex' } },
    { timestamp: STAMP, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '跑一下测试' }] } },
    { timestamp: '2026-12-21T10:00:02.000Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"cmd":"npm test"}' } },
    { timestamp: '2026-12-21T10:00:03.000Z', type: 'response_item', payload: { type: 'function_call_output', output: 'all pass' } },
    { timestamp: '2026-12-21T10:00:04.000Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 50, cached_input_tokens: 30, output_tokens: 20, reasoning_tokens: 5 } } } },
    { timestamp: '2026-12-21T10:00:05.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '测试全部通过' }] } },
    { timestamp: '2026-12-21T10:00:06.000Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 40, reasoning_tokens: 0 } } } }
  ]));
  return file;
}

function writeOpencodeFixture(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, tokens_input INTEGER, tokens_output INTEGER, tokens_reasoning INTEGER, tokens_cache_write INTEGER, tokens_cache_read INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
  `);
  const at = (minute) => Date.parse(`2026-12-21T09:${String(minute).padStart(2, '0')}:00.000Z`);
  db.prepare('INSERT INTO session VALUES (?,?,?,?,?,?,?,?,?,?)').run('ses_oc_1', '/home/dev/demo', '重构登录流程', at(0), at(5), 120, 30, 7, 13, 900);
  db.prepare('INSERT INTO message VALUES (?,?,?)').run('msg_1', 'ses_oc_1', JSON.stringify({ role: 'user' }));
  db.prepare('INSERT INTO message VALUES (?,?,?)').run('msg_2', 'ses_oc_1', JSON.stringify({ role: 'assistant' }));
  db.prepare('INSERT INTO part VALUES (?,?,?,?,?)').run('part_1', 'msg_1', 'ses_oc_1', at(1), JSON.stringify({ type: 'text', text: '把登录拆成两步' }));
  db.prepare('INSERT INTO part VALUES (?,?,?,?,?)').run('part_2', 'msg_2', 'ses_oc_1', at(2), JSON.stringify({ type: 'tool', tool: 'read' }));
  db.prepare('INSERT INTO part VALUES (?,?,?,?,?)').run('part_3', 'msg_2', 'ses_oc_1', at(3), JSON.stringify({ type: 'text', text: '已完成拆分' }));
  db.close();
}

function writeCopilotFixture(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, cwd TEXT, summary TEXT, updated_at INTEGER);
    CREATE TABLE turns (session_id TEXT, turn_index INTEGER, user_message TEXT, assistant_response TEXT);
    CREATE TABLE assistant_usage_events (session_id TEXT, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, reasoning_tokens INTEGER);
  `);
  const at = Date.parse('2026-12-19T10:10:00.000Z');
  db.prepare('INSERT INTO sessions VALUES (?,?,?,?)').run('cp_1', 'D:\\dev\\demo', '修复导出', at);
  db.prepare('INSERT INTO turns VALUES (?,?,?,?)').run('cp_1', 0, '导出为什么是空的', '因为过滤条件写错了');
  db.prepare('INSERT INTO turns VALUES (?,?,?,?)').run('cp_1', 1, '修好了吗', '已修复，导出正常');
  db.prepare('INSERT INTO assistant_usage_events VALUES (?,?,?,?,?,?)').run('cp_1', 40, 12, 200, 8, 3);
  db.close();
}

function buildHome() {
  const home = createTempDir('lagent-external-sessions-');
  const claudeFile = writeClaudeFixture(home);
  const codexFile = writeCodexFixture(home);
  const opencodeDb = join(home, 'opencode.db');
  const copilotDb = join(home, 'session-store.db');
  writeOpencodeFixture(opencodeDb);
  writeCopilotFixture(copilotDb);
  return { home, claudeFile, codexFile, opencodeDb, copilotDb };
}

const envFor = (home, extra = {}) => ({ LAGENT_OPENCODE_DB: join(home, 'opencode.db'), LAGENT_COPILOT_DB: join(home, 'session-store.db'), ...extra });

test('外部会话：关闭时不扫描、不读文件，行为保持为空结果', () => {
  const home = createTempDir('lagent-external-sessions-off-');
  writeClaudeFixture(home);
  const service = createExternalSessionService({ env: envFor(home), home });
  assert.equal(service.enabled, false);
  const off = service.list();
  assert.equal(off.enabled, false);
  assert.deepEqual(off.sessions, []);
  assert.equal(off.total, 0);
  assert.equal(service.scan().sessions.length, 0);
  assert.equal(service.get('any'), null);
  assert.equal(service.messages('any'), null);
  service.clear();
  removeTempDir(home);
});

test('JSONL 解析：Claude usage 去重、system-reminder 清洗、工具与思考块归一化', () => {
  const home = createTempDir('lagent-external-sessions-claude-');
  const file = writeClaudeFixture(home, { title: '' });
  const parsed = parseClaudeSessionFile(file);
  assert.equal(parsed.nativeId, '11111111-2222-3333-4444-555555555555');
  assert.equal(parsed.projectPath, 'D:\\dev\\demo');
  assert.equal(parsed.title, '帮我修结算页');
  assert.equal(parsed.model, 'claude-sonnet-5-5');
  assert.deepEqual(parsed.tokens, { in: 30, out: 15, cacheRead: 150, cacheWrite: 20, total: 65 });
  assert.deepEqual(parsed.messages.map(item => [item.role, item.kind]), [
    ['user', 'text'], ['assistant', 'thinking'], ['assistant', 'text'], ['assistant', 'tool'], ['tool', 'result'], ['assistant', 'text']
  ]);
  assert.equal(parsed.messages[0].text, '帮我修结算页');
  assert.equal(parsed.messages[3].toolName, 'Read');
  assert.equal(parsed.messages[3].text, '{"file_path":"src/a.ts"}');
  assert.equal(parsed.messages[4].text, '文件内容 ok');
  assert.equal(parsed.messageCount, 6);
  assert.equal(parsed.lastMessagePreview, '已修复并通过测试');
  removeTempDir(home);
});

test('JSONL 解析：Codex 取累计 token_count 末值、工具调用与消息', () => {
  const home = createTempDir('lagent-external-sessions-codex-');
  const file = writeCodexFixture(home);
  const parsed = parseCodexSessionFile(file);
  assert.equal(parsed.nativeId, '0199aaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
  assert.equal(parsed.model, 'gpt-5-codex');
  assert.equal(parsed.projectPath, 'D:\\dev\\demo');
  assert.equal(parsed.title, '跑一下测试');
  assert.deepEqual(parsed.tokens, { in: 100, out: 40, cacheRead: 60, cacheWrite: 0, total: 140 });
  assert.deepEqual(parsed.messages.map(item => [item.role, item.kind]), [['user', 'text'], ['assistant', 'tool'], ['tool', 'result'], ['assistant', 'text']]);
  assert.equal(parsed.messages[1].text, '{"cmd":"npm test"}');
  assert.equal(parsed.lastMessagePreview, '测试全部通过');
  removeTempDir(home);
});

test('JSONL 容错：损坏行被跳过，截断文本清洗与 token 合计规则', () => {
  const home = createTempDir('lagent-external-sessions-corrupt-');
  const dir = join(home, '.claude', 'projects', 'D--dev-broken');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'broken.jsonl');
  writeFileSync(file, `not json\n{"type":"user","sessionId":"s-broken","message":{"content":[{"type":"text","text":"<user_query>只留这一句</user_query>\\n尾巴"}]}}\n{"type":"assistant"`);
  const parsed = parseClaudeSessionFile(file);
  assert.equal(parsed.nativeId, 's-broken');
  assert.equal(parsed.messages.length, 1);
  assert.equal(parsed.messages[0].text, '只留这一句');
  assert.equal(cleanChatText('a<system-reminder>x</system-reminder>b'), 'ab');
  assert.deepEqual(finishTokens({ in: 1, out: 2, cacheRead: 100, cacheWrite: 3 }), { in: 1, out: 2, cacheRead: 100, cacheWrite: 3, total: 6 });
  removeTempDir(home);
});

test('SQLite 解析：OpenCode 与 Copilot 只读读取会话、用量与消息', () => {
  const home = createTempDir('lagent-external-sessions-sqlite-');
  const opencodeDb = join(home, 'opencode.db');
  const copilotDb = join(home, 'session-store.db');
  writeOpencodeFixture(opencodeDb);
  writeCopilotFixture(copilotDb);

  const opencode = parseOpencodeDb(opencodeDb);
  assert.equal(opencode.length, 1);
  assert.equal(opencode[0].nativeId, 'ses_oc_1');
  assert.equal(opencode[0].projectPath, '/home/dev/demo');
  assert.equal(opencode[0].title, '重构登录流程');
  assert.deepEqual(opencode[0].tokens, { in: 120, out: 37, cacheRead: 900, cacheWrite: 13, total: 170 });
  assert.equal(opencode[0].messageCount, 2);
  assert.deepEqual(readOpencodeMessages(opencodeDb, 'ses_oc_1'), [
    { role: 'user', kind: 'text', text: '把登录拆成两步' },
    { role: 'assistant', kind: 'text', text: '已完成拆分' }
  ]);

  const copilot = parseCopilotDb(copilotDb);
  assert.equal(copilot.length, 1);
  assert.equal(copilot[0].nativeId, 'cp_1');
  assert.equal(copilot[0].projectPath, 'D:\\dev\\demo');
  assert.equal(copilot[0].title, '修复导出');
  assert.deepEqual(copilot[0].tokens, { in: 40, out: 15, cacheRead: 200, cacheWrite: 8, total: 63 });
  assert.equal(copilot[0].messageCount, 2);
  assert.deepEqual(readCopilotMessages(copilotDb, 'cp_1').map(item => item.text), ['导出为什么是空的', '因为过滤条件写错了', '修好了吗', '已修复，导出正常']);
  // 只读打开：写入会失败，不会修改用户数据库。
  const readOnly = openReadOnly(opencodeDb);
  assert.throws(() => readOnly.exec('DELETE FROM session'));
  readOnly.close();
  removeTempDir(home);
});

test('外部会话服务：开启后聚合四类 Agent，支持筛选、分页、详情与消息尾部截断', () => {
  const { home, opencodeDb, copilotDb } = buildHome();
  assert.ok(opencodeDb && copilotDb);
  const nowMs = Date.parse('2026-12-21T10:01:00.000Z');
  const service = createExternalSessionService({ env: envFor(home, { LAGENT_EXTERNAL_SESSIONS: '1' }), home, now: () => nowMs });
  const listed = service.list();
  assert.equal(listed.enabled, true);
  assert.equal(listed.total, 4);
  assert.deepEqual(listed.sessions.map(item => item.agentId).sort(), ['claude-code', 'codex', 'copilot-cli', 'opencode']);
  const claude = listed.sessions.find(item => item.agentId === 'claude-code');
  assert.equal(claude.projectName, 'demo');
  assert.equal(claude.status, 'running', '最近两分钟内有更新的会话视为运行中');
  assert.equal(claude.phase, 'responding');
  assert.deepEqual(claude.progress, { phase: 'responding', lastActivityAt: '2026-12-21T10:00:08.000Z', signals: ['file-mtime'] });
  assert.equal(claude.capabilities.messages, true);
  assert.equal(claude.sourcePath.endsWith('.jsonl'), true);

  assert.equal(service.list({ agent: 'codex' }).total, 1);
  assert.equal(service.list({ q: '结算' }).total, 1);
  assert.equal(service.list({ q: '登录' }).sessions[0].agentId, 'opencode');
  assert.equal(service.list({ project: '/home/dev/demo' }).total, 1);
  assert.equal(service.list({ project: 'D:\\dev\\demo' }).total, 3);
  assert.equal(service.list({ status: 'ended' }).total, 1);
  assert.equal(service.list({ status: 'idle' }).total, 1);
  assert.equal(service.list({ status: 'running' }).total, 2);
  const page = service.list({ limit: 2, offset: 1 });
  assert.equal(page.sessions.length, 2);
  assert.equal(page.total, 4);

  const detail = service.get(claude.id);
  assert.equal(detail.id, claude.id);
  assert.equal(service.get('claude-code:missing'), null);

  const full = service.messages(claude.id);
  assert.equal(full.total, 6);
  assert.equal(full.truncated, false);
  const tailed = service.messages(claude.id, { limit: 2 });
  assert.equal(tailed.messages.length, 2);
  assert.equal(tailed.total, 6);
  assert.equal(tailed.truncated, true);
  assert.equal(tailed.messages[1].text, '已修复并通过测试');

  const opencode = listed.sessions.find(item => item.agentId === 'opencode');
  assert.equal(service.messages(opencode.id).messages.length, 2);
  const copilot = listed.sessions.find(item => item.agentId === 'copilot-cli');
  assert.equal(service.messages(copilot.id).messages.length, 4);

  service.clear();
  removeTempDir(home);
});

test('外部会话服务：状态随活动时间变化，订阅只在会话签名变化时通知', () => {
  const { home } = buildHome();
  let current = Date.parse('2026-12-21T10:00:20.000Z');
  const service = createExternalSessionService({ env: envFor(home, { LAGENT_EXTERNAL_SESSIONS: '1' }), home, now: () => current, ttlMs: 0 });
  let events = 0;
  const unsubscribe = service.subscribe(() => { events += 1; });
  const first = service.scan({ force: true });
  assert.equal(events, 1);
  assert.equal(first.sessions.find(item => item.agentId === 'claude-code').status, 'running');
  service.scan({ force: true });
  assert.equal(events, 1, '内容没变不重复推送');

  current = Date.parse('2026-12-21T12:00:00.000Z');
  const idle = service.list();
  assert.equal(idle.sessions.find(item => item.agentId === 'claude-code').status, 'idle');
  assert.equal(idle.sessions.find(item => item.agentId === 'claude-code').phase, 'idle');
  current = Date.parse('2026-12-23T12:00:00.000Z');
  const ended = service.list();
  assert.equal(ended.sessions.find(item => item.agentId === 'claude-code').status, 'ended');
  assert.equal(ended.sessions.find(item => item.agentId === 'claude-code').phase, 'done');

  // 追加一条消息后签名变化，订阅者收到通知。
  const claudeFile = join(home, '.claude', 'projects', 'D--dev-demo', '11111111-2222-3333-4444-555555555555.jsonl');
  writeFileSync(claudeFile, jsonl([{ type: 'user', sessionId: '11111111-2222-3333-4444-555555555555', timestamp: '2026-12-23T12:00:01.000Z', message: { role: 'user', content: '再来一次' } }]), { flag: 'a' });
  const future = Date.now() / 1000 + 5;
  utimesSync(claudeFile, future, future);
  service.scan({ force: true });
  assert.equal(events, 2);
  unsubscribe();
  service.clear();
  removeTempDir(home);
});

test('外部会话路由：关闭时返回 enabled:false，开启后可读列表、详情与消息', async t => {
  const { home } = buildHome();
  const dir = createTempDir('lagent-external-sessions-routes-');
  const store = new Store(join(dir, 'data'));
  const app = express();
  app.use(express.json());
  const executor = {
    id: 'terminal', name: '受控终端', kind: 'terminal', available: true, requiresDataset: false, capabilities: [],
    defaultInput: text => ({ command: text }), validateInput: input => input,
    start(ticket, assignment) { return { id: assignment.id, status: 'running', goal: ticket.command }; },
    get: () => null, stop() {}
  };
  const off = createExternalSessionService({ env: envFor(home), home });
  const on = createExternalSessionService({ env: envFor(home, { LAGENT_EXTERNAL_SESSIONS: '1' }), home });
  // 两个独立应用分别验证关闭与开启。
  const offApp = express();
  const closeOff = registerWork(offApp, store, createExecutorRegistry([executor]), { workspace: dir, ownerId: 'local', externalSessions: off });
  const close = registerWork(app, store, createExecutorRegistry([executor]), { workspace: dir, ownerId: 'local', externalSessions: on });

  const routeOf = (target, path) => target.router.stack.find(layer => layer.route?.path === path && layer.route.methods?.get)?.route.stack[0].handle;
  const invoke = async (target, path, req = {}) => {
    let output;
    let statusCode = 200;
    const res = { status(value) { statusCode = value; return this; }, json(value) { output = value; return this; } };
    await routeOf(target, path)({ query: {}, params: {}, ...req }, res);
    return { status: statusCode, body: output };
  };

  const offList = await invoke(offApp, '/api/work/external-sessions');
  assert.equal(offList.status, 200);
  assert.equal(offList.body.enabled, false);
  assert.equal(offList.body.sessions.length, 0);
  assert.equal((await invoke(offApp, '/api/work/external-sessions/:id/messages', { params: { id: 'x' } })).status, 404);

  const onList = await invoke(app, '/api/work/external-sessions', { query: { agent: 'claude-code' } });
  assert.equal(onList.status, 200);
  assert.equal(onList.body.enabled, true);
  assert.equal(onList.body.total, 1);
  const id = onList.body.sessions[0].id;
  const detail = await invoke(app, '/api/work/external-sessions/:id', { params: { id } });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.session.id, id);
  const messages = await invoke(app, '/api/work/external-sessions/:id/messages', { params: { id }, query: { limit: '2' } });
  assert.equal(messages.status, 200);
  assert.equal(messages.body.messages.length, 2);
  assert.equal(messages.body.truncated, true);
  assert.equal((await invoke(app, '/api/work/external-sessions/:id', { params: { id: 'nope' } })).status, 404);

  off.clear();
  on.clear();
  closeOff();
  close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
  removeTempDir(home);
});
