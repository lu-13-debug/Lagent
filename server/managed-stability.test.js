import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createCheckpointService } from './work/checkpoints.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { modelExecutor } from './work/executors/model.js';

// 模型每调用一次就从队列取一条回复；队列耗尽时返回一句收尾，避免测试挂住。
function fakeModel(queue) {
  return {
    context: () => ({ settings: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }, key: 'test-key', maxTokens: 800, timeoutMs: 5000 }),
    fetch: async () => {
      const content = queue.shift() ?? '{"final":{"summary":"测试收尾","files":[]}}';
      const body = { choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
      return { ok: true, status: 200, headers: { get: () => null }, async json() { return body; }, async text() { return JSON.stringify(body); } };
    },
  };
}

function fakeCli(id, status) {
  return {
    id, name: id, kind: 'cli', available: true, capabilities: [],
    validateInput: value => value,
    start(ticket, assignment) {
      return { id: assignment.id, status, ...(status === 'failed' ? { error: '模拟失败' } : {}), activity: [], artifacts: {} };
    },
    get() { return null; },
    stop() {},
  };
}

async function waitFor(predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return false;
}

function harness(t, queue) {
  const root = mkdtempSync(join(tmpdir(), 'lagent-managed-stability-'));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const store = new Store(join(home, 'store.sqlite'));
  const model = fakeModel(queue);
  const engine = createWorkEngine(store, createExecutorRegistry([
    modelExecutor({ store, cwd: root, context: () => model.context(), fetchImpl: model.fetch }),
    fakeCli('codex', 'completed'),
    fakeCli('opencode', 'failed'),
  ]), () => {}, {
    policy: { allowedExecutors: ['codex', 'opencode', 'model'] },
    managedProjectChats: true,
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    brain: { availability: () => ({ ok: true, model: 'deepseek-chat' }) },
    home
  });
  t.after(() => { engine.close(); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return { engine, store, root };
}

test('远程项目的拆解与汇总：不挂工作区、关掉文件工具，并明确告诉模型文件不在本机', async t => {
  const root = mkdtempSync(join(tmpdir(), 'lagent-managed-remote-'));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const store = new Store(join(home, 'store.sqlite'));
  const model = fakeModel([]);
  const engine = createWorkEngine(store, createExecutorRegistry([
    modelExecutor({ store, cwd: root, context: () => model.context(), fetchImpl: model.fetch }),
    fakeCli('codex', 'completed'),
  ]), () => {}, {
    policy: { allowedExecutors: ['codex', 'model'] },
    managedProjectChats: true,
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    brain: { availability: () => ({ ok: true, model: 'deepseek-chat' }) },
    home
  });
  t.after(() => { engine.close(); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  const project = {
    id: 'proj-remote-managed',
    name: '远程项目',
    path: 'E:/remote/demo',
    remote: true,
    nodeId: 'pc-x',
    nodePath: 'E:/remote/demo',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  store.put('work-project', project);
  const { conversation } = engine.createConversation({ goal: '改远程页面', projectId: project.id, agentIds: ['codex'] });
  const result = await engine.conversationMessage(conversation.id, {
    text: '改一下远程项目的页面',
    mode: 'review',
    agentIds: ['codex'],
    autoRun: false
  });
  const control = ticket => store.get('work-control', ticket.id).executorInput;
  const coordination = result.tickets.find(ticket => ticket.role === 'coordination');
  const synthesis = result.tickets.find(ticket => ticket.role === 'synthesis');
  assert.ok(coordination && synthesis, '远程项目仍要拆解与汇总');
  for (const ticket of [coordination, synthesis]) {
    const input = control(ticket);
    assert.equal(input.noTools, true, '主控步骤不应再拿到文件工具');
    assert.equal(input.workspace, undefined, '不应把服务器工作区当成项目目录');
    assert.match(input.prompt, /【远程工作文件夹】/);
    assert.match(input.prompt, /读不到也改不了/);
  }
});

test('一位协作方失败时，汇总仍会执行并带上未完成清单', async t => {
  const { engine, store } = harness(t, [
    '{"final":{"summary":"分工：codex 做前半段，opencode 做后半段","files":[]}}',
    '{"final":{"summary":"codex 完成，opencode 失败","files":[]}}',
  ]);
  const { conversation } = engine.createConversation({ goal: '并行改两处', agentIds: ['codex', 'opencode'] });
  const result = await engine.conversationMessage(conversation.id, {
    text: '分别改两处并说明结论',
    mode: 'review',
    agentIds: ['codex', 'opencode'],
    autoRun: true
  });
  const synthesis = result.tickets.find(ticket => ticket.role === 'synthesis');
  assert.ok(synthesis, '应生成汇总工单');
  const settled = await waitFor(() => ['completed', 'failed'].includes(store.get('work-ticket', synthesis.id)?.status));
  assert.ok(settled, '汇总应结束而不是一直卡住');
  const stored = store.get('work-ticket', synthesis.id);
  assert.equal(stored.status, 'completed', `汇总应完成，实际：${stored.status} ${stored.summary || ''}`);
  const prompt = store.get('work-control', synthesis.id).executorInput.prompt;
  assert.match(prompt, /【未完成步骤】/, '汇总任务书应列出没完成的步骤');
  assert.match(prompt, /opencode/, '应写明是哪一路没完成');
});

test('本地 Git 项目的受管回合：计划开始拍检查点，收尾补上本次改动的文件', async t => {
  const root = mkdtempSync(join(tmpdir(), 'lagent-plan-checkpoint-'));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const projectDir = join(root, 'repo');
  mkdirSync(projectDir, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', projectDir, ...args], { stdio: 'ignore' });
  git('init');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  writeFileSync(join(projectDir, 'a.txt'), 'one\n');
  git('add', '.');
  git('commit', '-m', 'init');

  const store = new Store(join(home, 'store.sqlite'));
  const checkpoints = createCheckpointService(store, { dataDir: home });
  const model = fakeModel([
    '{"final":{"summary":"分工：codex 改 a.txt","files":[]}}',
    '{"final":{"summary":"汇总：a.txt 已改","files":[]}}',
  ]);
  const writer = {
    id: 'codex', name: 'codex', kind: 'cli', available: true, capabilities: [],
    validateInput: value => value,
    start(ticket, assignment) {
      writeFileSync(join(projectDir, 'a.txt'), 'two\n');
      writeFileSync(join(projectDir, 'b.txt'), 'new\n');
      return { id: assignment.id, status: 'completed', activity: [], artifacts: {} };
    },
    get() { return null; },
    stop() {},
  };
  const engine = createWorkEngine(store, createExecutorRegistry([
    modelExecutor({ store, cwd: root, context: () => model.context(), fetchImpl: model.fetch }),
    writer,
  ]), () => {}, {
    policy: { allowedExecutors: ['codex', 'model'] },
    managedProjectChats: true,
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    brain: { availability: () => ({ ok: true, model: 'deepseek-chat' }) },
    home,
    checkpoints
  });
  t.after(() => { engine.close(); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  const project = {
    id: 'proj-local-checkpoint',
    name: '本地项目',
    path: projectDir,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  store.put('work-project', project);
  const { conversation } = engine.createConversation({ goal: '改 a.txt', projectId: project.id, agentIds: ['codex'] });
  await engine.conversationMessage(conversation.id, {
    text: '改一下 a.txt',
    mode: 'review',
    agentIds: ['codex'],
    autoRun: true
  });

  const plan = store.list('work-plan').find(row => row.goal === '改一下 a.txt');
  assert.ok(plan?.checkpointId, '计划应记录检查点 id');
  const captured = store.get('checkpoint', plan.checkpointId);
  assert.ok(captured, '计划开始就拍下检查点');
  assert.equal(captured.threadId, conversation.id, '检查点按会话归集，「本轮改动」才查得到');

  const settled = await waitFor(() => {
    const row = store.get('checkpoint', plan.checkpointId);
    return Boolean(row?.files.some(file => file.path === 'a.txt') && row?.files.some(file => file.path === 'b.txt'));
  });
  assert.ok(settled, `收尾后检查点应带上本次改动的文件：${JSON.stringify(store.get('checkpoint', plan.checkpointId)?.files)}`);
});
