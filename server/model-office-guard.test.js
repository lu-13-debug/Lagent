import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

async function settle(executor, taskId, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const task = executor.get(taskId);
    if (task && task.status !== 'running') return task;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('模型 Agent 超时未结束');
}

test('办公模式：Office 交付物只能进 deliverables，项目内中间文件放行，越界写入直接拒绝', async t => {
  const dir = createTempDir('model-office-guard-');
  const parent = path.dirname(dir);
  t.after(() => removeTempDir(dir));
  const replies = [
    '{"tool":"write_docx","args":{"path":"report.docx","paragraphs":["正文"]}}',
    '{"tool":"write_file","args":{"path":"notes.md","content":"中间稿"}}',
    '{"tool":"write_docx","args":{"path":"../escape.docx","paragraphs":["越界"]}}',
    '{"final":{"done":false,"summary":"办公边界已验证","files":[]}}',
  ];
  const seen = [];
  const fetchImpl = async (_url, options) => {
    seen.push(JSON.parse(options.body));
    const content = replies.shift() ?? '{"final":{"summary":"结束","files":[]}}';
    const body = { choices: [{ message: { content } }], usage: {} };
    return {
      ok: true, status: 200, headers: { get: () => null },
      async json() { return body; },
      async text() { return JSON.stringify(body); },
    };
  };
  const executor = modelExecutor({
    store: memoryStore(),
    cwd: dir,
    fetchImpl,
    context: () => ({ settings: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }, key: 'test-key', maxTokens: 800, timeoutMs: 5000 }),
  });
  executor.start({ command: '办公任务' }, { id: 'assign-office-guard' }, {
    executorInput: { prompt: '办公任务', workspace: dir, write: true, workspaceProfile: 'office' },
  });
  await settle(executor, 'assign-office-guard');
  assert.equal(fs.existsSync(path.join(dir, 'report.docx')), false);
  assert.equal(fs.existsSync(path.join(dir, 'notes.md')), true);
  assert.equal(fs.existsSync(path.join(parent, 'escape.docx')), false);
  const conversation = JSON.stringify(seen);
  assert.match(conversation, /deliverables/);
  assert.match(conversation, /项目目录内/);
});

function documentExecutor(dir, replies) {
  const seen = [];
  const fetchImpl = async (_url, options) => {
    seen.push(JSON.parse(options.body));
    const content = replies.shift() ?? '{"final":{"done":true,"summary":"结束","files":[]}}';
    const body = { choices: [{ message: { content } }], usage: {} };
    return {
      ok: true, status: 200, headers: { get: () => null },
      async json() { return body; },
      async text() { return JSON.stringify(body); },
    };
  };
  return {
    seen,
    executor: modelExecutor({
      store: memoryStore(),
      cwd: dir,
      fetchImpl,
      context: () => ({ settings: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }, key: 'test-key', maxTokens: 800, timeoutMs: 5000 }),
    }),
  };
}

test('文档步骤的工具层只允许 deliverables 下的办公格式，代码文件直接拒绝', async t => {
  const dir = createTempDir('model-deliverable-only-');
  t.after(() => removeTempDir(dir));
  const { executor, seen } = documentExecutor(dir, [
    '{"tool":"write_file","args":{"path":"deliverables/slugify.js","content":"export const slugify = text => text;"}}',
    '{"tool":"write_docx","args":{"path":"deliverables/capabilities.docx","paragraphs":["能力说明"]}}',
    '{"tool":"write_file","args":{"path":"src/slugify.js","content":"export const slugify = text => text;"}}',
    '{"final":{"done":true,"summary":"文档完成","files":[]}}',
  ]);
  executor.start({ command: '写文档' }, { id: 'assign-deliverable-only' }, {
    executorInput: { prompt: '写文档', workspace: dir, write: true, role: 'document', deliverableOnly: true, allowedExtensions: ['.docx'] },
  });
  const done = await settle(executor, 'assign-deliverable-only');
  assert.equal(done.status, 'completed', done.error || '');
  assert.equal(fs.existsSync(path.join(dir, 'deliverables', 'slugify.js')), false);
  assert.equal(fs.existsSync(path.join(dir, 'src', 'slugify.js')), false);
  assert.equal(fs.existsSync(path.join(dir, 'deliverables', 'capabilities.docx')), true);
  const conversation = JSON.stringify(seen);
  assert.match(conversation, /文档步骤只能写 deliverables/);
});

test('document 角色下模型自报未完成仍按完成结算', async t => {
  const dir = createTempDir('model-document-role-');
  t.after(() => removeTempDir(dir));
  const { executor } = documentExecutor(dir, [
    '{"final":{"done":false,"summary":"文档已完成，代码和测试由其他 Agent 负责"}}',
  ]);
  executor.start({ command: '写文档' }, { id: 'assign-document-role' }, {
    executorInput: { prompt: '写文档', workspace: dir, write: true, role: 'document' },
  });
  const done = await settle(executor, 'assign-document-role');
  assert.equal(done.status, 'completed', done.error || '');
});

test('普通代码步骤不受 deliverableOnly 限制', async t => {
  const dir = createTempDir('model-code-step-');
  t.after(() => removeTempDir(dir));
  const { executor } = documentExecutor(dir, [
    '{"tool":"write_file","args":{"path":"src/slugify.js","content":"export const slugify = text => text;"}}',
    '{"final":{"done":true,"summary":"代码完成","files":["src/slugify.js"]}}',
  ]);
  executor.start({ command: '写代码' }, { id: 'assign-code-step' }, {
    executorInput: { prompt: '写代码', workspace: dir, write: true },
  });
  const done = await settle(executor, 'assign-code-step');
  assert.equal(done.status, 'completed', done.error || '');
  assert.equal(fs.existsSync(path.join(dir, 'src', 'slugify.js')), true);
});
