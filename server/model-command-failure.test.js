import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { modelExecutor } from './work/executors/model.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function memoryStore() {
  const rows = new Map();
  return {
    put: (kind, body) => { rows.set(`${kind}:${body.id}`, structuredClone(body)); return body; },
    get: (kind, id) => (rows.has(`${kind}:${id}`) ? structuredClone(rows.get(`${kind}:${id}`)) : null),
    list: kind => [...rows.entries()].filter(([key]) => key.startsWith(`${kind}:`)).map(([, body]) => structuredClone(body)),
    delete: (kind, id) => { rows.delete(`${kind}:${id}`); },
  };
}

function fakeModelHub(replies) {
  const queue = [...replies];
  return {
    context() {
      return {
        settings: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
        key: 'test-key',
        maxTokens: 800,
        timeoutMs: 5000,
      };
    },
    reply: () => queue.shift() ?? '{"final":{"summary":"结束","files":[]}}',
  };
}

function fakeFetch(hub) {
  return async () => {
    const content = hub.reply();
    const body = { choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      async json() { return body; },
      async text() { return JSON.stringify(body); },
    };
  };
}

async function settle(executor, taskId, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const task = executor.get(taskId);
    if (task && task.status !== 'running') return task;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('模型 Agent 超时未结束');
}

// 真实踩过的坑：node --check 失败时错误只在 stderr，之前被空 stdout 吃掉，模型只看到「退出码 1」反复重试。
test('命令失败时带回 stderr，模型能看到报错原因', async t => {
  const store = memoryStore();
  const dir = createTempDir('model-cmd-stderr-');
  t.after(() => removeTempDir(dir));
  fs.writeFileSync(path.join(dir, 'bad.js'), 'const = ;\n');
  const hub = fakeModelHub([
    '{"tool":"run_command","args":{"command":"node --check bad.js"}}',
    '{"final":{"summary":"语法有错","files":[]}}',
  ]);
  const executor = modelExecutor({ store, cwd: dir, context: () => hub.context(), fetchImpl: fakeFetch(hub) });
  executor.start({ command: '检查语法' }, { id: 'assign-cmd-stderr' }, {
    executorInput: { prompt: '检查语法', workspace: dir, write: false },
  });
  const done = await settle(executor, 'assign-cmd-stderr');
  assert.equal(done.status, 'completed', done.error || '');
  const observed = done.activity.filter(item => item.kind === 'observation').map(item => `${item.text || ''} ${item.detail || ''}`).join('\n');
  assert.match(observed, /退出码 1/);
  assert.match(observed, /bad\.js/);
});
