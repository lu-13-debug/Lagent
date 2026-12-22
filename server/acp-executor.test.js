import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from './store.js';
import { localAgentExecutor } from './work/executors/local-agent.js';
import { createTempDir, removeTempDir } from './test-temp.js';

async function waitFor(predicate, message = '等待条件超时', timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolveWait => setTimeout(resolveWait, 5));
  }
  assert.fail(message);
}

function fixture(t) {
  const dir = createTempDir('lagent-acp-');
  const binary = join(dir, 'fake-agent.exe');
  writeFileSync(binary, '');
  if (process.platform !== 'win32') chmodSync(binary, 0o755);
  const store = new Store(join(dir, 'data'));
  t.after(() => { store.close(); removeTempDir(dir); });
  return { dir, binary, store };
}

function fakeAcpChild({ onPrompt }) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.pid = 9999;
  child.received = [];
  child.killed = false;
  child.kill = () => { child.killed = true; queueMicrotask(() => child.emit('close', null, 'SIGTERM')); return true; };
  let buffer = '';
  const send = message => child.stdout.write(`${JSON.stringify(message)}\n`);
  child.stdin.on('data', chunk => {
    buffer += chunk.toString('utf8');
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      child.received.push(message);
      if (message.method === 'initialize') send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
      else if (message.method === 'session/new') send({ jsonrpc: '2.0', id: message.id, result: { sessionId: 'acp-session-1' } });
      else if (message.method === 'session/prompt') onPrompt({ message, send, child });
      else if (message.method === undefined && message.id !== undefined && (message.result !== undefined || message.error !== undefined)) child.permissionReply = message;
    }
  });
  return child;
}

test('ACP 默认关闭：local-agent 仍走文本模式，环境开关开启后才使用 ACP 执行器', t => {
  const { dir, binary, store } = fixture(t);
  const off = localAgentExecutor('opencode', { store, cwd: dir, binary, spawnImpl: () => { throw new Error('不应启动'); }, environment: { PATH: process.env.PATH } });
  assert.equal(off.capabilities.includes('acp'), false);
  assert.ok(off.capabilities.includes('text-output'));
  const on = localAgentExecutor('opencode', { store, cwd: dir, binary, environment: { PATH: process.env.PATH, LAGENT_ACP_EXECUTORS: '1' } });
  assert.equal(on.capabilities.includes('acp'), true);
  assert.equal(on.capabilities.includes('stream-acp'), true);
  // 不支持 ACP 的档位保持原样。
  const dsh = localAgentExecutor('dsh', { store, cwd: dir, binary, environment: { PATH: process.env.PATH, LAGENT_ACP_EXECUTORS: '1' } });
  assert.equal(dsh.capabilities.includes('acp'), false);
});

test('ACP 单趟执行：initialize → session/new → session/prompt，流式消息/思考/工具写入摘要与活动', async t => {
  const { dir, binary, store } = fixture(t);
  let spawnedArgs = null;
  const child = fakeAcpChild({
    onPrompt: ({ message, send }) => {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-session-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先看目录' } } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-session-1', update: { sessionUpdate: 'tool_call', title: '读取 README.md', status: 'pending' } } });
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-session-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '完成检查' } } } });
      send({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn' } });
    }
  });
  const executor = localAgentExecutor('gemini', {
    store, cwd: dir, binary, environment: { PATH: process.env.PATH, LAGENT_ACP_EXECUTORS: '1' },
    spawnImpl: (bin, args, options) => { spawnedArgs = { bin, args, options }; queueMicrotask(() => child.stdin.write('')); return child; }
  });
  const task = executor.start({ id: 't1', command: '检查 README' }, { id: 'a1' }, { prompt: '检查 README', model: 'gemini-pro' });
  await waitFor(() => executor.get(task.id).status === 'completed', 'ACP 任务未完成');
  assert.deepEqual(spawnedArgs.args, ['--experimental-acp']);
  assert.equal(spawnedArgs.options.cwd, dir);
  const methods = child.received.filter(message => message.method).map(message => message.method);
  assert.deepEqual(methods.slice(0, 2), ['initialize', 'session/new']);
  assert.ok(methods.includes('session/prompt'));
  assert.ok(child.received.some(message => message.method === 'session/set_model' && message.params.modelId === 'gemini-pro'));
  const prompt = child.received.find(message => message.method === 'session/prompt').params.prompt[0].text;
  assert.match(prompt, /检查 README/);
  const finished = executor.get(task.id);
  assert.equal(finished.artifacts.cli.summary, '完成检查');
  assert.equal(finished.artifacts.cli.stats.tools, 1);
  assert.equal(finished.artifacts.cli.executorId, 'gemini');
  assert.ok(finished.activity.some(item => item.kind === 'thought' && item.text.includes('先看目录')));
});

test('ACP 权限：默认只读档取消权限请求并判失败；写任务完全权限档才选择 allow 选项', async t => {
  const { dir, binary, store } = fixture(t);
  let readChild = null;
  const readSpawn = () => {
    readChild = fakeAcpChild({
      onPrompt: ({ message, send, child: current }) => {
        send({ jsonrpc: '2.0', id: 900, method: 'session/request_permission', params: { sessionId: 'acp-session-1', options: [{ optionId: 'allow_once', kind: 'allow_once', name: '允许一次' }, { optionId: 'deny', kind: 'reject_once', name: '拒绝' }] } });
        const timer = setInterval(() => {
          if (!current.permissionReply) return;
          clearInterval(timer);
          send({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'cancelled' } });
        }, 5);
        timer.unref?.();
      }
    });
    return readChild;
  };
  const readOnly = localAgentExecutor('opencode', { store, cwd: dir, binary, environment: { PATH: process.env.PATH, LAGENT_ACP_EXECUTORS: '1' }, spawnImpl: readSpawn });
  const readTask = readOnly.start({ id: 't2', command: '改文件' }, { id: 'a2' }, { prompt: '改文件', write: true, permission: 'read' });
  await waitFor(() => readOnly.get(readTask.id).status === 'failed', '只读档应失败');
  assert.equal(readChild.permissionReply.result.outcome.outcome, 'cancelled');
  assert.match(readOnly.get(readTask.id).artifacts.cli.error, /权限请求被拒绝/);

  const fullChild = fakeAcpChild({
    onPrompt: ({ message, send, child: current }) => {
      send({ jsonrpc: '2.0', id: 901, method: 'session/request_permission', params: { options: [{ optionId: 'allow_once', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] } });
      const timer = setInterval(() => {
        if (!current.permissionReply) return;
        clearInterval(timer);
        send({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已获授权并完成' } } } });
        send({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn' } });
      }, 5);
      timer.unref?.();
    }
  });
  const full = localAgentExecutor('opencode', { store, cwd: dir, binary, environment: { PATH: process.env.PATH, LAGENT_ACP_EXECUTORS: '1' }, spawnImpl: () => fullChild });
  const fullTask = full.start({ id: 't3', command: '改文件' }, { id: 'a3' }, { prompt: '改文件', write: true, permission: 'full' });
  await waitFor(() => full.get(fullTask.id).status === 'completed', '完全权限档应完成');
  assert.equal(fullChild.permissionReply.result.outcome.outcome, 'selected');
  assert.equal(fullChild.permissionReply.result.outcome.optionId, 'allow_once');
  assert.equal(full.get(fullTask.id).artifacts.cli.summary, '已获授权并完成');
});

test('ACP 支持 slash 命令与停止任务', async t => {
  const { dir, binary, store } = fixture(t);
  let promptText = '';
  const child = fakeAcpChild({
    onPrompt: ({ message, send }) => {
      promptText = message.params.prompt[0].text;
      // 不立即结束，留时间给手动 stop。
    }
  });
  const executor = localAgentExecutor('kimi', { store, cwd: dir, binary, environment: { PATH: process.env.PATH, LAGENT_ACP_EXECUTORS: '1' }, spawnImpl: () => child });
  const task = executor.start({ id: 't4', command: '/review' }, { id: 'a4' }, { prompt: '看看改动', slash: '/review' });
  await waitFor(() => promptText.includes('/review'), 'slash 命令未发送');
  assert.match(promptText, /^\/review 看看改动/);
  assert.throws(() => executor.start({ id: 't4b', command: 'x' }, { id: 'a4b' }, { prompt: 'x', slash: 'bad command' }), { status: 400 });
  executor.stop(executor.get(task.id));
  assert.equal(executor.get(task.id).status, 'cancelled');
  assert.equal(executor.get(task.id).artifacts.cli.cancelled, true);
});
