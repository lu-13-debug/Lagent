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

function fakeHub(replies) {
  const queue = [...replies];
  return {
    context: () => ({ settings: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }, key: 'test-key', maxTokens: 800, timeoutMs: 5000 }),
    reply: () => queue.shift() ?? '{"final":{"summary":"结束","files":[]}}'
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

test('大工具结果落盘，上下文只收到 artifact_ref 与摘要', async t => {
  const dir = createTempDir('model-tool-artifact-');
  t.after(() => removeTempDir(dir));
  const big = [
    '开头标记',
    ...Array.from({ length: 100 }, (_, index) => `第${index}行：${'内容'.repeat(30)}`),
    '尾部唯一标记'
  ].join('\n');
  fs.writeFileSync(path.join(dir, 'big.txt'), big);
  const hub = fakeHub([
    '{"tool":"read_file","args":{"path":"big.txt"}}',
    '{"final":{"summary":"读完了","files":[]}}'
  ]);
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push(String(init?.body || ''));
    const body = { choices: [{ message: { content: hub.reply() } }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
    return { ok: true, status: 200, headers: { get: () => null }, async json() { return body; }, async text() { return JSON.stringify(body); } };
  };
  const executor = modelExecutor({ store: memoryStore(), cwd: dir, context: () => hub.context(), fetchImpl });
  executor.start({ command: '读大文件' }, { id: 'assign-tool-artifact' }, {
    executorInput: { prompt: '读大文件', workspace: dir, write: false },
  });
  const done = await settle(executor, 'assign-tool-artifact');
  assert.equal(done.status, 'completed', done.error || '');
  const second = JSON.parse(seen[1]);
  const toolMessage = second.messages.find(message => message.role === 'user' && String(message.content).startsWith('工具结果（read_file）：'));
  const brief = JSON.parse(String(toolMessage.content).split('\n').slice(1).join('\n'));
  assert.equal(brief.truncated, true);
  assert.ok(brief.artifact_ref.startsWith(path.join(dir, '.lagent', 'tool-results')), brief.artifact_ref);
  assert.ok(!seen[1].includes('尾部唯一标记'), '大输出不应整段进入模型上下文');
  assert.match(fs.readFileSync(brief.artifact_ref, 'utf8'), /尾部唯一标记/);
  assert.deepEqual(done.artifacts.cli.toolArtifacts, [brief.artifact_ref]);
});
