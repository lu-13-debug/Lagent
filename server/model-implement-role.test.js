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

const WRITE_REPLY = '{"tool":"write_file","args":{"path":"src/inventory.mjs","content":"export function restock(){}\\n"}}';

test('分工实现步骤写了文件后，说明队友职责尚未完成不算本步骤失败', async t => {
  const dir = createTempDir('model-implement-role-');
  t.after(() => removeTempDir(dir));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  const hub = fakeModelHub([
    WRITE_REPLY,
    '{"final":{"done":true,"summary":"我负责的 model 部分已完成：已修改 src/inventory.mjs。尚未完成（属 claude-code 职责，不归我改）：补充测试。","files":["src/inventory.mjs"]}}'
  ]);
  const executor = modelExecutor({ store: memoryStore(), cwd: dir, context: () => hub.context(), fetchImpl: fakeFetch(hub) });
  executor.start({ command: '实现 restock' }, { id: 'assign-implement-role' }, {
    executorInput: { prompt: '实现 restock', workspace: dir, write: true, permission: 'workspace', role: 'implement' }
  });
  const done = await settle(executor, 'assign-implement-role');
  assert.equal(done.status, 'completed', done.error || '');
  assert.equal(fs.existsSync(path.join(dir, 'src/inventory.mjs')), true);
});

test('分工实现步骤步数用完但已写文件并给出结论时仍按完成处理', async t => {
  const dir = createTempDir('model-implement-steps-');
  t.after(() => removeTempDir(dir));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  const hub = fakeModelHub([
    WRITE_REPLY,
    '{"final":{"done":true,"summary":"已修改 src/inventory.mjs；尚未完成（属队友职责）：补充测试。","files":["src/inventory.mjs"]}}'
  ]);
  const executor = modelExecutor({ store: memoryStore(), cwd: dir, context: () => hub.context(), fetchImpl: fakeFetch(hub) });
  executor.start({ command: '实现 restock' }, { id: 'assign-implement-steps' }, {
    executorInput: { prompt: '实现 restock', workspace: dir, write: true, permission: 'workspace', role: 'implement', maxSteps: 1 }
  });
  const done = await settle(executor, 'assign-implement-steps');
  assert.equal(done.status, 'completed', done.error || '');
});

test('分工实现步骤明确 done:false 时仍判失败', async t => {
  const dir = createTempDir('model-implement-false-');
  t.after(() => removeTempDir(dir));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  const hub = fakeModelHub([
    WRITE_REPLY,
    '{"final":{"done":false,"summary":"只写了函数，还没验证。","files":["src/inventory.mjs"]}}'
  ]);
  const executor = modelExecutor({ store: memoryStore(), cwd: dir, context: () => hub.context(), fetchImpl: fakeFetch(hub) });
  executor.start({ command: '实现 restock' }, { id: 'assign-implement-false' }, {
    executorInput: { prompt: '实现 restock', workspace: dir, write: true, permission: 'workspace', role: 'implement' }
  });
  const done = await settle(executor, 'assign-implement-false');
  assert.equal(done.status, 'failed');
  assert.match(String(done.error || ''), /任务没有完成/);
});

test('只读梳理步骤没有改文件，总结提到后续步骤尚未执行也不算失败', async t => {
  const dir = createTempDir('model-implement-readonly-');
  t.after(() => removeTempDir(dir));
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'items.mjs'), 'export function totalUnits(products){return products.reduce((sum, item) => sum + item.qty, 0);}\n');
  const hub = fakeModelHub([
    '{"tool":"read_file","args":{"path":"src/items.mjs"}}',
    '{"final":{"summary":"已只读梳理 src/items.mjs，未修改任何文件。本步已完成；第2步实现与第3步测试由队友负责，尚未执行。","files":[]}}'
  ]);
  const executor = modelExecutor({ store: memoryStore(), cwd: dir, context: () => hub.context(), fetchImpl: fakeFetch(hub) });
  executor.start({ command: '仅只读查看 src/items.mjs，梳理既有导出与约束，不修改任何文件；' }, { id: 'assign-implement-readonly' }, {
    executorInput: { prompt: '仅只读查看 src/items.mjs，梳理既有导出与约束，不修改任何文件；', workspace: dir, write: true, permission: 'workspace', role: 'implement' }
  });
  const done = await settle(executor, 'assign-implement-readonly');
  assert.equal(done.status, 'completed', done.error || '');
});

test('只读步骤如果真的被拒绝读取仍判失败', async t => {
  const dir = createTempDir('model-implement-readonly-denied-');
  t.after(() => removeTempDir(dir));
  const hub = fakeModelHub([
    '{"final":{"summary":"无法读取 src/items.mjs：没有读权限，未执行梳理。","files":[]}}'
  ]);
  const executor = modelExecutor({ store: memoryStore(), cwd: dir, context: () => hub.context(), fetchImpl: fakeFetch(hub) });
  executor.start({ command: '仅只读查看 src/items.mjs，不修改任何文件' }, { id: 'assign-implement-readonly-denied' }, {
    executorInput: { prompt: '仅只读查看 src/items.mjs，不修改任何文件', workspace: dir, write: true, permission: 'workspace', role: 'implement' }
  });
  const done = await settle(executor, 'assign-implement-readonly-denied');
  assert.equal(done.status, 'failed');
  assert.match(String(done.error || ''), /任务没有完成/);
});
