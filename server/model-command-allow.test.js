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

async function answerAccess(executor, taskId, decision = 'allow', timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let answered = 0;
  while (Date.now() < deadline) {
    const task = executor.get(taskId);
    if (task && task.status === 'awaiting_approval') {
      executor.approve(task, { decision });
      answered += 1;
      await new Promise(resolve => setTimeout(resolve, 20));
      continue;
    }
    if (task && ['completed', 'failed', 'cancelled'].includes(task.status)) return { task, answered };
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('等待授权超时');
}

test('白名单外的命令允许后真正执行（带引号的命令不被 shell 吃掉）', async t => {
  const store = memoryStore();
  const dir = createTempDir('model-cmd-allow-');
  t.after(() => removeTempDir(dir));
  const command = 'node -e "require(\'fs\').writeFileSync(\'made.txt\',\'x\')"';
  const hub = fakeModelHub([
    JSON.stringify({ tool: 'run_command', args: { command } }),
    '{"final":{"summary":"命令已执行","files":["made.txt"]}}',
  ]);
  const executor = modelExecutor({ store, cwd: dir, context: () => hub.context(), fetchImpl: fakeFetch(hub) });
  executor.start({ command: '跑个命令' }, { id: 'assign-cmd-allow' }, {
    executorInput: { prompt: '跑个命令', workspace: dir, write: true },
  });
  const { task: done, answered } = await answerAccess(executor, 'assign-cmd-allow', 'allow');
  assert.equal(answered, 1, '白名单外的命令必须询问');
  assert.equal(done.status, 'completed', done.error || '');
  assert.equal(fs.existsSync(path.join(dir, 'made.txt')), true, '允许后命令必须真正产生副作用');
});
