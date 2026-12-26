import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { modelExecutor, normalizeModelInput } from './work/executors/model.js';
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

function recordingFetch(hub, seen) {
  return async (_url, options) => {
    seen.push(JSON.parse(options.body));
    const content = hub.reply();
    const body = { choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
    return {
      ok: true, status: 200, headers: { get: () => null },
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

test('汇总/拆解/验收角色在归一化时收紧权限：只读且拆解/汇总禁命令', () => {
  const synthesisInput = normalizeModelInput({ prompt: '汇总', write: true, permission: 'workspace', role: 'synthesis' });
  assert.equal(synthesisInput.role, 'synthesis');
  assert.equal(synthesisInput.write, false, '汇总步骤不能写文件');
  assert.equal(synthesisInput.permission, 'read', '汇总步骤强制按只读权限运行');
  assert.equal(synthesisInput.readOnlyRole, true);
  assert.equal(synthesisInput.roleNoCommand, true);
  const coordinationInput = normalizeModelInput({ prompt: '拆解', write: true, permission: 'full', role: 'coordination' });
  assert.equal(coordinationInput.write, false);
  assert.equal(coordinationInput.permission, 'read');
  assert.equal(coordinationInput.roleNoCommand, true);
  const verifyInput = normalizeModelInput({ prompt: '验收', write: true, permission: 'workspace', role: 'verify' });
  assert.equal(verifyInput.write, false, '验收步骤不能写文件');
  assert.equal(verifyInput.permission, 'workspace', '验收仍可按权限档位运行必要的测试命令');
  assert.equal(verifyInput.readOnlyRole, true);
  assert.equal(verifyInput.roleNoCommand, undefined);
  // 普通执行步骤不受影响。
  const worker = normalizeModelInput({ prompt: '实现', write: true, permission: 'workspace' });
  assert.equal(worker.write, true);
  assert.equal(worker.readOnlyRole, undefined);
});

test('汇总步骤即使传入写权限也不能写文件或生成 PPT，工具声明全部过滤掉', async t => {
  const store = memoryStore();
  const dir = createTempDir('model-role-readonly-');
  t.after(() => removeTempDir(dir));
  const hub = fakeModelHub([
    '{"tool":"write_file","args":{"path":"extra.md","content":"不应该生成"}}',
    '{"tool":"write_pptx","args":{"path":"deck.pptx","slides":[{"title":"不应该生成"}]}}',
    '{"final":{"done":true,"summary":"完整汇总：无文件改动，未验证。","files":[]}}',
  ]);
  const seen = [];
  const executor = modelExecutor({ store, cwd: dir, context: () => hub.context(), fetchImpl: recordingFetch(hub, seen) });
  executor.start({ command: '汇总' }, { id: 'assign-synthesis-readonly' }, {
    executorInput: { prompt: '汇总材料', workspace: dir, write: true, permission: 'workspace', role: 'synthesis' },
  });
  const done = await settle(executor, 'assign-synthesis-readonly');
  assert.equal(done.status, 'completed', done.error || '');
  assert.equal(fs.existsSync(path.join(dir, 'extra.md')), false, '写文件工具必须被拒绝');
  assert.equal(fs.existsSync(path.join(dir, 'deck.pptx')), false, '写 PPT 工具必须被拒绝');
  assert.deepEqual(done.artifacts.cli.artifacts, []);
  assert.match(done.artifacts.cli.summary, /完整汇总/);
  const errors = done.activity.filter(item => item.kind === 'error').map(item => `${item.text} ${item.detail || ''}`).join('\n');
  assert.match(errors, /只读/);
  const toolNames = (seen[0].tools || []).map(item => item.function?.name).filter(Boolean);
  for (const name of ['write_file', 'replace_in_file', 'move_path', 'delete_path', 'write_docx', 'write_pptx', 'write_xlsx', 'run_command']) {
    assert.equal(toolNames.includes(name), false, `汇总步骤不应声明 ${name}`);
  }
  assert.match(JSON.stringify(seen[0]), /【汇总步骤边界】/);
});

test('拆解步骤即使全局是完全权限也不能执行命令，避免借 shell 写脚本', async t => {
  const store = memoryStore();
  const dir = createTempDir('model-role-coordination-');
  t.after(() => removeTempDir(dir));
  const marker = path.join(dir, 'ran.txt');
  const hub = fakeModelHub([
    JSON.stringify({ tool: 'run_command', args: { command: `node -e "require('fs').writeFileSync('ran.txt','x')"` } }),
    '{"final":{"summary":"分工完成，无文件改动。","files":[]}}',
  ]);
  const seen = [];
  const executor = modelExecutor({ store, cwd: dir, context: () => hub.context(), fetchImpl: recordingFetch(hub, seen) });
  executor.start({ command: '拆解' }, { id: 'assign-coordination-readonly' }, {
    executorInput: { prompt: '拆解任务', workspace: dir, write: true, permission: 'full', role: 'coordination' },
  });
  const done = await settle(executor, 'assign-coordination-readonly');
  assert.equal(done.status, 'completed', done.error || '');
  assert.equal(fs.existsSync(marker), false, '拆解步骤的 run_command 必须被拒绝');
  const errors = done.activity.filter(item => item.kind === 'error').map(item => `${item.text} ${item.detail || ''}`).join('\n');
  assert.match(errors, /不能执行命令|拒绝执行命令/);
  const toolNames = (seen[0].tools || []).map(item => item.function?.name).filter(Boolean);
  assert.equal(toolNames.includes('run_command'), false, '拆解步骤不应声明 run_command');
  assert.equal(toolNames.includes('write_file'), false);
});

test('验收步骤不能写文件，但保留运行验收命令的能力', async t => {
  const store = memoryStore();
  const dir = createTempDir('model-role-verify-');
  t.after(() => removeTempDir(dir));
  const hub = fakeModelHub([
    '{"tool":"write_file","args":{"path":"fixed.txt","content":"不应该替对方修改"}}',
    '{"final":{"summary":"验收通过：未运行命令，未修改文件。","files":[]}}',
  ]);
  const seen = [];
  const executor = modelExecutor({ store, cwd: dir, context: () => hub.context(), fetchImpl: recordingFetch(hub, seen) });
  executor.start({ command: '验收' }, { id: 'assign-verify-readonly' }, {
    executorInput: { prompt: '验收工作', workspace: dir, write: true, permission: 'workspace', role: 'verify' },
  });
  const done = await settle(executor, 'assign-verify-readonly');
  assert.equal(done.status, 'completed', done.error || '');
  assert.equal(fs.existsSync(path.join(dir, 'fixed.txt')), false, '验收步骤不能写文件');
  const toolNames = (seen[0].tools || []).map(item => item.function?.name).filter(Boolean);
  assert.equal(toolNames.includes('write_file'), false, '验收步骤不应声明写文件工具');
  assert.equal(toolNames.includes('run_command'), true, '验收步骤应保留运行测试命令的能力');
  assert.match(JSON.stringify(seen[0]), /【验收步骤边界】/);
});

test('list_files 省略 path 时列出工作区根目录，不当作参数错误', async t => {
  const store = memoryStore();
  const dir = createTempDir('model-list-root-');
  t.after(() => removeTempDir(dir));
  fs.writeFileSync(path.join(dir, 'hello.txt'), 'hi');
  const hub = fakeModelHub([
    '{"tool":"list_files","args":{}}',
    '{"final":{"summary":"根目录有 hello.txt","files":[]}}',
  ]);
  const seen = [];
  const executor = modelExecutor({ store, cwd: dir, context: () => hub.context(), fetchImpl: recordingFetch(hub, seen) });
  executor.start({ command: '看看目录' }, { id: 'assign-list-root' }, {
    executorInput: { prompt: '列出根目录', workspace: dir, write: false, permission: 'workspace' },
  });
  const done = await settle(executor, 'assign-list-root');
  assert.equal(done.status, 'completed', done.error || '');
  const toolResult = JSON.stringify(seen[1]);
  assert.match(toolResult, /hello\.txt/);
  assert.doesNotMatch(toolResult, /path 不能为空/);
});
