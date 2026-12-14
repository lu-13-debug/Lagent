import test from 'node:test';
import assert from 'node:assert/strict';
import { cozeExecutor, normalizeCozeInput, queryCoze, safeCozeFiles } from './work/executors/coze.js';

const TOKEN = ['pat', 'coze', 'test', 'token'].join('_');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const memoryStore = () => {
  const rows = new Map();
  return {
    get: (kind, id) => (id === undefined ? rows.get(kind) || null : rows.get(id) || null),
    put: (kind, value) => { const row = value === undefined ? kind : value; rows.set(row.id, row); },
  };
};
const assignment = (id = 'task-coze-1') => ({ id });

function router({ retrieve = () => 'completed', messages = [], chat = {}, postStatus = 200, postBody = null, listStatus = 200, onPost = null } = {}) {
  return async (url, init) => {
    const href = String(url);
    if (href.endsWith('/v3/chat')) {
      onPost?.(JSON.parse(init.body));
      if (postStatus !== 200) return json(postBody || { msg: 'bad request' }, postStatus);
      return json(postBody || { code: 0, data: { id: 'chat-1', conversation_id: 'conv-1', status: 'in_progress', ...chat } });
    }
    if (href.includes('/v3/chat/retrieve')) return json({ code: 0, data: { id: 'chat-1', status: retrieve() } });
    if (href.includes('/v3/chat/message/list')) {
      if (listStatus !== 200) return json({ msg: 'list failed' }, listStatus);
      return json({ code: 0, data: messages });
    }
    throw new Error(`unexpected url ${href}`);
  };
}

const settled = async read => {
  for (let index = 0; index < 300; index += 1) {
    const task = read();
    if (task && ['completed', 'failed', 'cancelled'].includes(task.status)) return task;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('任务没有在期限内结束');
};

test('输入校验：botId、prompt、userId、timeoutMs 与缺省值', () => {
  assert.deepEqual(normalizeCozeInput({ botId: 'bot_1', prompt: ' 写周报 ' }), { botId: 'bot_1', userId: 'lagent', prompt: '写周报', timeoutMs: 300000 });
  assert.equal(normalizeCozeInput({ botId: 'bot_1', prompt: 'x', userId: 'user-9' }).userId, 'user-9');
  assert.throws(() => normalizeCozeInput({ botId: 'bad bot', prompt: 'x' }), /botId/);
  assert.throws(() => normalizeCozeInput({ botId: 'b', prompt: '' }), /不能为空/);
  assert.throws(() => normalizeCozeInput({ botId: 'b', prompt: 'x', userId: '用户' }), /userId/);
  assert.throws(() => normalizeCozeInput({ botId: 'b', prompt: 'x', timeoutMs: 10 }), /timeoutMs/);
  assert.deepEqual(safeCozeFiles(['https://cdn.example/a.docx', 'http://cdn.example/b.docx', 'https://u:p@cdn.example/c.docx', 'https://cdn.example/a.docx']), ['https://cdn.example/a.docx']);
});

test('正常回复：轮询完成、取 assistant 文本、默认 user_id=lagent、只保留 https 文件', async () => {
  let posted = null;
  const result = await queryCoze(normalizeCozeInput({ botId: 'bot-1', prompt: '做一份周报', timeoutMs: 2000 }), {
    token: TOKEN,
    pollMs: 1,
    fetchImpl: router({
      onPost: body => { posted = body; },
      messages: [
        { role: 'assistant', type: 'answer', content_type: 'text', content: '周报已生成' },
        { role: 'assistant', type: 'verbose', content_type: 'text', content: '内部过程' },
        { role: 'assistant', type: 'answer', content_type: 'file', content: { url: 'https://cdn.example/week.docx' } },
        { role: 'assistant', type: 'answer', content_type: 'text', content: 'https://insecure.example/x' },
      ],
    }),
  });
  assert.equal(result.text, '周报已生成\n\nhttps://insecure.example/x');
  assert.equal(result.chatId, 'chat-1');
  assert.deepEqual(result.files, ['https://cdn.example/week.docx']);
  assert.equal(posted.user_id, 'lagent');
  assert.equal(posted.bot_id, 'bot-1');
  assert.equal(posted.stream, false);
});

test('429、空回复、超时分别给出可区分错误', async () => {
  await assert.rejects(queryCoze(normalizeCozeInput({ botId: 'b', prompt: 'x', timeoutMs: 2000 }), { token: TOKEN, pollMs: 1, fetchImpl: router({ postStatus: 429, postBody: { msg: 'too many' } }) }), error => error.code === 'COZE_RATE_LIMITED');
  await assert.rejects(queryCoze(normalizeCozeInput({ botId: 'b', prompt: 'x', timeoutMs: 2000 }), { token: TOKEN, pollMs: 1, fetchImpl: router({ messages: [] }) }), error => error.code === 'COZE_EMPTY');
  await assert.rejects(queryCoze(normalizeCozeInput({ botId: 'b', prompt: 'x', timeoutMs: 500 }), { token: TOKEN, pollMs: 5, fetchImpl: router({ retrieve: () => 'in_progress' }) }), error => error.code === 'COZE_TIMEOUT');
});

test('超时中断：任务记为 failed 并标记 timedOut，不重试已完成的轮次', async () => {
  const store = memoryStore();
  const executor = cozeExecutor({ store, environment: { LAGENT_COZE_TOKEN: TOKEN }, pollMs: 5, fetchImpl: router({ retrieve: () => 'in_progress' }) });
  const started = executor.start({ command: '写周报' }, assignment(), { executorInput: { botId: 'b', prompt: '写周报', timeoutMs: 500 } });
  assert.equal(started.status, 'running');
  const done = await settled(() => store.get('task-coze-1'));
  assert.equal(done.status, 'failed');
  assert.equal(done.artifacts.coze.timedOut, true);
  assert.match(done.error, /超时/);
});

test('成功落盘：artifacts 含会话与文件链接，任务摘要截断到 600 字', async () => {
  const store = memoryStore();
  const executor = cozeExecutor({
    store,
    environment: { LAGENT_COZE_TOKEN: TOKEN, LAGENT_COZE_BOT_ID: 'bot-env' },
    pollMs: 1,
    fetchImpl: router({ messages: [{ role: 'assistant', type: 'answer', content_type: 'text', content: '完成'.repeat(400) }] }),
  });
  executor.start({ command: '长文' }, assignment('task-coze-2'), { executorInput: { prompt: '长文' } });
  const done = await settled(() => store.get('task-coze-2'));
  assert.equal(done.status, 'completed');
  assert.equal(done.summary.length, 600);
  assert.equal(done.artifacts.coze.chatId, 'chat-1');
  assert.equal(done.artifacts.coze.conversationId, 'conv-1');
  assert.deepEqual(done.artifacts.coze.files, []);
});

test('未配置 token：执行器不可用，启动后明确失败', async () => {
  const store = memoryStore();
  const executor = cozeExecutor({ store, environment: {}, fetchImpl: router() });
  assert.equal(executor.available, false);
  executor.start({ command: 'x' }, assignment('task-coze-3'), { executorInput: { botId: 'b', prompt: 'x' } });
  const done = await settled(() => store.get('task-coze-3'));
  assert.equal(done.status, 'failed');
  assert.match(done.error, /API Token/);
});

test('凭据不落盘：错误信息、任务 JSON 与 artifacts 都不含 token', async () => {
  const store = memoryStore();
  const executor = cozeExecutor({
    store,
    environment: { LAGENT_COZE_TOKEN: TOKEN },
    fetchImpl: async () => json({ msg: `invalid token ${TOKEN}` }, 401),
  });
  executor.start({ command: 'x' }, assignment('task-coze-4'), { executorInput: { botId: 'b', prompt: 'x' } });
  const done = await settled(() => store.get('task-coze-4'));
  assert.equal(done.status, 'failed');
  assert.match(done.error, /凭据无效/);
  assert.ok(!JSON.stringify(done).includes(TOKEN));
});

test('从凭据库取 token：每次调用重新读取，失败不缓存', async () => {
  const store = memoryStore();
  let reads = 0;
  const executor = cozeExecutor({
    store,
    environment: {},
    getToken: async () => { reads += 1; return reads === 1 ? TOKEN : ''; },
    fetchImpl: router({ messages: [{ role: 'assistant', type: 'answer', content_type: 'text', content: 'ok' }] }),
  });
  assert.equal(executor.available, true);
  executor.start({ command: 'x' }, assignment('task-coze-5'), { executorInput: { botId: 'b', prompt: 'x' } });
  assert.equal((await settled(() => store.get('task-coze-5'))).status, 'completed');
  executor.start({ command: 'y' }, assignment('task-coze-6'), { executorInput: { botId: 'b', prompt: 'y' } });
  assert.equal((await settled(() => store.get('task-coze-6'))).status, 'failed');
});
