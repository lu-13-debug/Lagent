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

async function settle(executor, taskId, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const task = executor.get(taskId);
    if (task && task.status !== 'running') return task;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  throw new Error('模型 Agent 超时未结束');
}

test('命令审批有结果后清掉等待状态与挂起请求，避免引擎生成幽灵审批并重启任务', async t => {
  const dir = createTempDir('model-cmd-clean-');
  t.after(() => removeTempDir(dir));
  const command = 'node -e "require(\'fs\').writeFileSync(\'made.txt\',\'x\')"';
  const context = () => ({
    settings: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    key: 'test-key',
    maxTokens: 800,
    timeoutMs: 5000,
  });
  for (const [decision, answer] of [['allow', (executor, task) => executor.approve(task, { decision: 'allow' })], ['deny', (executor, task) => executor.reject(task)]]) {
    const store = memoryStore();
    const replies = [
      JSON.stringify({ tool: 'run_command', args: { command } }),
      '{"final":{"summary":"命令审批已处理","files":[]}}',
    ];
    let releaseGate;
    const gate = new Promise(resolve => { releaseGate = resolve; });
    let fetchCalls = 0;
    const fetchImpl = async () => {
      fetchCalls += 1;
      if (fetchCalls === 2) await gate;
      const content = replies.shift() ?? '{"final":{"summary":"结束","files":[]}}';
      const body = { choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
      return { ok: true, status: 200, headers: { get: () => null }, async json() { return body; }, async text() { return JSON.stringify(body); } };
    };
    const id = `assign-clean-${decision}`;
    const executor = modelExecutor({ store, cwd: dir, context, fetchImpl });
    executor.start({ command: '跑个命令' }, { id }, {
      executorInput: { prompt: '跑个命令', workspace: dir, write: true },
    });
    let task = null;
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      task = executor.get(id);
      if (task?.status === 'awaiting_approval' && task.accessRequest) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(task?.accessRequest, `${decision}：应先挂起等确认`);
    assert.equal(answer(executor, task), true);
    // 等模型循环进入下一步（第二个请求被门闩挡住），此时审批的清理已经落盘。
    while (fetchCalls < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(fetchCalls, 2, `${decision}：审批有结果后任务应继续执行`);
    const persisted = store.get('task', id);
    assert.equal(persisted.status, 'running', `${decision}：审批后任务必须回到 running`);
    assert.equal(persisted.accessRequest, undefined, `${decision}：挂起请求必须清掉`);
    if (decision === 'allow') assert.ok(persisted.activity.some(item => item.kind === 'tool' && item.tool === 'run_command'), '允许后命令工具应继续执行');
    releaseGate();
    const done = await settle(executor, id);
    assert.equal(done.status, 'completed', done.error || '');
    if (decision === 'deny') assert.equal(fs.existsSync(path.join(dir, 'made.txt')), false, '拒绝后命令不能执行');
    fs.rmSync(path.join(dir, 'made.txt'), { force: true });
  }
});
