import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { codexExecutor } from './work/executors/codex.js';
import { claudeCodeExecutor } from './work/executors/claude-code.js';
import { createTempDir, removeTempDir } from './test-temp.js';

async function waitFor(predicate, message = '等待条件超时', timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolveWait => setTimeout(resolveWait, 5));
  }
  assert.fail(message);
}

function fakeChild({ stdout = '', stderr = '', code = 0 }) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = signal => { queueMicrotask(() => child.emit('close', null, signal || 'SIGTERM')); return true; };
  queueMicrotask(() => {
    if (stdout) child.stdout.emit('data', Buffer.from(stdout));
    if (stderr) child.stderr.emit('data', Buffer.from(stderr));
    child.emit('close', code, null);
  });
  return child;
}

test('同一工单中途换 Agent：failed 工单 retry 带 executorId 切换到新执行器，保留原目标与上一轮摘要，不新开单', async t => {
  const dir = createTempDir('lagent-switch-agent-');
  const store = new Store(dir);
  const spawned = [];
  const environment = { PATH: process.env.PATH };
  const codex = codexExecutor({
    store, cwd: dir, binary: process.execPath, environment,
    spawnImpl: (_bin, args) => {
      spawned.push({ executor: 'codex', args });
      return fakeChild({ stderr: 'codex 第一次没跑通', code: 1 });
    }
  });
  const claude = claudeCodeExecutor({
    store, cwd: dir, binary: process.execPath, environment,
    spawnImpl: (_bin, args) => {
      spawned.push({ executor: 'claude-code', args });
      return fakeChild({ stdout: JSON.stringify({ type: 'result', subtype: 'success', result: '接手完成', usage: { input_tokens: 3, output_tokens: 2 }, num_turns: 1, duration_ms: 10 }) + '\n' });
    }
  });
  const engine = createWorkEngine(store, createExecutorRegistry([codex, claude]), () => {}, {
    policy: { allowedExecutors: ['codex', 'claude-code'], requireApproval: true },
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const ticket = engine.command({ text: '修复登录并补测试', clientRequestId: 'switch-1', executorId: 'codex', executorInput: { prompt: '修复登录并补测试', maxTurns: 2 } });
  engine.action(ticket.id, 'approve');
  await waitFor(() => engine.detail(ticket.id).ticket.status === 'failed', '第一次执行应失败');
  const before = engine.detail(ticket.id).ticket;
  assert.equal(before.executor, 'codex');
  assert.equal(spawned.length, 1);

  const switched = engine.action(ticket.id, 'retry', { executorId: 'claude-code' });
  assert.equal(switched.id, ticket.id, '不新开工单');
  assert.equal(switched.executor, 'claude-code');
  await waitFor(() => engine.detail(ticket.id).ticket.status === 'completed', '换 Agent 后应完成');
  assert.equal(spawned.length, 2);
  assert.equal(spawned[1].executor, 'claude-code');
  const prompt = spawned[1].args.at(-1);
  assert.match(prompt, /【换 Agent 交接 · codex → claude-code】/);
  assert.match(prompt, /原目标：修复登录并补测试/);
  assert.match(prompt, /修复登录并补测试/);
  const detail = engine.detail(ticket.id);
  assert.equal(detail.ticket.executor, 'claude-code');
  assert.match(detail.reports.find(report => report.kind === 'ready').artifacts.cli.summary, /接手完成/);
  // 既不是已完成也不存在/不可用的执行器 → 明确失败，不悄悄换回旧执行器。
  const second = engine.command({ text: '另外一件事', clientRequestId: 'switch-2', executorId: 'codex', executorInput: { prompt: '另外一件事' } });
  engine.action(second.id, 'approve');
  await waitFor(() => engine.detail(second.id).ticket.status === 'failed', '第二张工单应失败');
  assert.throws(() => engine.action(second.id, 'retry', { executorId: 'no-such-agent' }), { status: 400 });
  assert.equal(spawned.filter(item => item.executor === 'codex').length, 2);
});
