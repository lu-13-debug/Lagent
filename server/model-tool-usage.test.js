import test from 'node:test';
import assert from 'node:assert/strict';
import { modelExecutor } from './work/executors/model.js';

function memoryStore() {
  const rows = new Map();
  return {
    put: (kind, body) => { rows.set(`${kind}:${body.id}`, structuredClone(body)); return body; },
    get: (kind, id) => (rows.has(`${kind}:${id}`) ? structuredClone(rows.get(`${kind}:${id}`)) : null),
    list: kind => [...rows.entries()].filter(([key]) => key.startsWith(`${kind}:`)).map(([, body]) => structuredClone(body)),
    delete: (kind, id) => { rows.delete(`${kind}:${id}`); },
  };
}

function fakeFetch(replies) {
  const queue = [...replies];
  return async () => {
    const content = queue.shift() ?? '{"final":{"summary":"结束","files":[]}}';
    const body = { choices: [{ message: { content } }], usage: { prompt_tokens: 5, completion_tokens: 3 } };
    return { ok: true, status: 200, headers: { get: () => null }, async json() { return body; }, async text() { return JSON.stringify(body); } };
  };
}

function hub() {
  return {
    settings: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    key: 'test-key',
    maxTokens: 800,
    timeoutMs: 5000
  };
}

async function settle(executor, taskId) {
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    const task = executor.get(taskId);
    if (task && task.status !== 'running') return task;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('模型 Agent 超时未结束');
}

test('D2-1 模型活动流带工具名与成功/失败标记，并写入按项目聚合的工具统计', async () => {
  const store = memoryStore();
  store.put('work-project-chat', { id: 'chat-1', projectId: 'proj-1', executorId: 'model', title: '项目' });
  const replies = [
    '{"tool":"list_files","args":{"path":"."}}',
    '{"tool":"list_files","args":{"path":"."}}',
    '{"final":{"summary":"看完了","files":[]}}'
  ];
  const executor = modelExecutor({
    store,
    cwd: process.cwd(),
    context: () => hub(),
    fetchImpl: fakeFetch(replies),
    env: { LAGENT_DECISION_LOG: '1' },
    ownerId: 'alice'
  });
  executor.start({ command: '看看目录', projectChatId: 'chat-1' }, { id: 'assign-usage' }, {
    executorInput: { prompt: '看看目录', workspace: process.cwd(), write: false }
  });
  const done = await settle(executor, 'assign-usage');
  assert.equal(done.status, 'completed', done.error || '');
  const toolEntry = done.activity.find(item => item.kind === 'tool');
  const okEntry = done.activity.find(item => item.kind === 'observation');
  const failEntry = done.activity.find(item => item.kind === 'error' && item.tool);
  assert.equal(toolEntry.tool, 'list_files');
  assert.equal(okEntry.tool, 'list_files');
  assert.equal(okEntry.ok, true);
  assert.equal(failEntry.tool, 'list_files');
  assert.equal(failEntry.ok, false);

  const rows = store.list('tool-usage');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].ownerId, 'alice');
  assert.equal(rows[0].projectId, 'proj-1');
  assert.equal(rows[0].tool, 'list_files');
  assert.equal(rows[0].calls, 2);
  assert.equal(rows[0].successes, 1);
  assert.equal(rows[0].failures, 1, '重复调用拦截也记为失败');
  const serialized = JSON.stringify(rows);
  assert.doesNotMatch(serialized, /prompt|看看目录|args/);
});

test('D2-2 模型执行按项目读取工具偏好并传给排序，记录也带项目 id', async () => {
  const store = memoryStore();
  store.put('work-project-chat', { id: 'chat-2', projectId: 'proj-2', executorId: 'model', title: '项目' });
  const seen = { preferences: [], recorded: [] };
  const fakeUsage = {
    preferences(options) {
      seen.preferences.push(options);
      return { preferred: ['list_files'], usage: { list_files: 3 } };
    },
    recordTask(task, options) {
      seen.recorded.push({ task, options });
      return [];
    }
  };
  const executor = modelExecutor({
    store,
    cwd: process.cwd(),
    context: () => hub(),
    fetchImpl: fakeFetch(['{"tool":"list_files","args":{"path":"."}}', '{"final":{"summary":"完成","files":[]}}']),
    env: { LAGENT_DECISION_LOG: '1' },
    toolUsage: fakeUsage,
    ownerId: 'alice'
  });
  executor.start({ command: '整理目录', projectChatId: 'chat-2' }, { id: 'assign-pref' }, {
    executorInput: { prompt: '整理目录', workspace: process.cwd(), write: false }
  });
  const done = await settle(executor, 'assign-pref');
  assert.equal(done.status, 'completed', done.error || '');
  assert.equal(seen.preferences.length, 1);
  assert.deepEqual(seen.preferences[0], { projectId: 'proj-2' });
  assert.equal(seen.recorded.length, 1);
  assert.equal(seen.recorded[0].options.projectId, 'proj-2');
});

test('D2-1 模型统计默认关闭：未设置 LAGENT_DECISION_LOG=1 时不写 tool-usage', async () => {
  const store = memoryStore();
  const executor = modelExecutor({
    store,
    cwd: process.cwd(),
    context: () => hub(),
    fetchImpl: fakeFetch(['{"tool":"list_files","args":{"path":"."}}', '{"final":{"summary":"完成","files":[]}}']),
    env: {},
    ownerId: 'alice'
  });
  executor.start({ command: '看目录' }, { id: 'assign-off' }, {
    executorInput: { prompt: '看目录', workspace: process.cwd(), write: false }
  });
  const done = await settle(executor, 'assign-off');
  assert.equal(done.status, 'completed', done.error || '');
  assert.equal(store.list('tool-usage').length, 0);
});
