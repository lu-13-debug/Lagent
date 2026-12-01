import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { modelExecutor } from './work/executors/model.js';
import { createNodeHub } from './work/node-hub.js';
import { registerNodeRoutes } from './work/node-routes.js';
import { projectService } from './work/projects.js';
import { createWorkEngine } from './work/engine.js';

function memoryStore() {
  const rows = new Map();
  return {
    subscribe: () => () => {},
    put: (kind, body) => { rows.set(`${kind}:${body.id}`, structuredClone(body)); return body; },
    get: (kind, id) => (rows.has(`${kind}:${id}`) ? structuredClone(rows.get(`${kind}:${id}`)) : null),
    list: kind => [...rows.entries()].filter(([key]) => key.startsWith(`${kind}:`)).map(([, body]) => structuredClone(body)),
    delete: (kind, id) => rows.delete(`${kind}:${id}`)
  };
}

function harness({ graceMs = 0, clock } = {}) {
  const store = memoryStore();
  const registry = createExecutorRegistry([{
    id: 'model', name: 'Lagent', kind: 'model', available: true,
    validateInput: value => value, start: () => ({ id: 'x' }), get: () => null
  }]);
  const policy = { allowedExecutors: ['model'] };
  const engine = {
    policy: () => ({ allowedExecutors: [...policy.allowedExecutors] }),
    updatePolicy: input => { policy.allowedExecutors = [...input.allowedExecutors]; }
  };
  const hub = createNodeHub({ store, registry, engine, now: () => clock.value, offlineGraceMs: graceMs });
  return { store, registry, hub, policy, clock };
}

const cliAgent = { id: 'claude-code', name: 'Claude Code', kind: 'cli' };

async function withServer(handler) {
  const app = express();
  const nodeRouter = express.Router();
  app.use('/api/node', nodeRouter);
  app.use(express.json({ limit: '128kb' }));
  handler(nodeRouter, app);
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise(resolve => server.close(resolve)) };
}

async function waitFor(check, message, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail(message || '等待超时');
}

test('配对码注册：一次生成可注册，超过次数或过期后拒绝', async t => {
  const clock = { value: 1_700_000_000_000 };
  const { hub } = harness({ clock });
  const secret = 'p'.repeat(32);
  let authenticated = 0;
  const { base, close } = await withServer(router => {
    registerNodeRoutes(router, {
      resolveHub: () => hub, secret, now: () => clock.value,
      authenticate: () => { authenticated++; return 'u1'; }
    });
  });
  t.after(async () => { await close(); hub.close(); });

  const paired = await fetch(`${base}/api/node/pair`, { method: 'POST' });
  assert.equal(paired.status, 201);
  const pairing = await paired.json();
  assert.match(pairing.code, /^[A-Z2-9]{8}$/);
  assert.equal(pairing.maxUses, 5);
  assert.equal(authenticated, 1, '生成配对码必须先通过身份校验');

  const register = code => fetch(`${base}/api/node/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agents: [cliAgent], workspaces: ['D:\\work\\demo'], ...(code ? { pairingCode: code } : {}) })
  });

  const first = await register(pairing.code);
  assert.equal(first.status, 201);
  const body = await first.json();
  assert.ok(body.token);
  assert.deepEqual(hub.listNodes().find(node => node.nodeId === body.nodeId).workspaces, ['d:/work/demo']);

  // 令牌续注册：同一个 nodeId 回来，不需要配对码，也不会多出一台电脑。
  const resumed = await fetch(`${base}/api/node/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${body.token}` },
    body: JSON.stringify({ agents: [cliAgent], workspaces: ['D:\\work\\demo'] })
  });
  assert.equal(resumed.status, 201);
  assert.equal((await resumed.json()).nodeId, body.nodeId);
  assert.equal(hub.listNodes().length, 1);

  for (let index = 0; index < 4; index++) assert.equal((await register(pairing.code)).status, 201, '同码最多注册 5 次');
  const exhausted = await register(pairing.code);
  assert.equal(exhausted.status, 401);
  assert.equal((await exhausted.json()).code, 'NODE_PAIRING_INVALID');

  const invalid = await register('NOPE0000');
  assert.equal(invalid.status, 401);

  const secondPair = await (await fetch(`${base}/api/node/pair`, { method: 'POST' })).json();
  clock.value += 10 * 60 * 1000 + 1;
  const expired = await register(secondPair.code);
  assert.equal(expired.status, 401, '配对码 10 分钟后失效');
});

test('节点工作区白名单：未声明目录拒绝执行与文件请求，子目录允许', () => {
  const clock = { value: 1_700_000_000_000 };
  const { hub, registry } = harness({ clock });
  const { nodeId, agents } = hub.registerNode({
    nodeId: 'pc-allow-1', userId: 'u1', agents: [cliAgent], features: ['files'],
    workspaces: ['D:\\work', 'D:\\work']
  });
  const executor = registry.resolve(agents[0].executorId);
  assert.throws(() => executor.start({ id: 't-1' }, { id: 'a-1' }, { executorInput: { workspace: 'D:/secret' } }), error => error.code === 'NODE_WORKSPACE_NOT_MAPPED');
  // 前缀共用不能当成子目录：D:/workspace 不属于 D:/work。
  assert.throws(() => executor.start({ id: 't-3' }, { id: 'a-3' }, { executorInput: { workspace: 'D:/workspace' } }), error => error.code === 'NODE_WORKSPACE_NOT_MAPPED');
  assert.ok(executor.start({ id: 't-2' }, { id: 'a-2' }, { executorInput: { workspace: 'D:\\work\\demo' } }));
  assert.throws(() => hub.requestFile(nodeId, { op: 'preview', workspace: 'D:/secret', path: 'a.md' }), error => error.code === 'NODE_WORKSPACE_NOT_MAPPED');
  assert.deepEqual(hub.nodeForWorkspace('D:/work/demo'), { nodeId }, '声明目录的子项目可以接收文件请求');
  assert.equal(hub.nodeForWorkspace('D:/secret'), null);
});

test('节点离线宽限：排队任务保留、重连接回队列，超时后明确失败', async () => {
  const clock = { value: 1_700_000_000_000 };
  const { hub, registry } = harness({ clock, graceMs: 60_000 });
  const { nodeId, agents } = hub.registerNode({ nodeId: 'pc-grace-1', userId: 'u1', agents: [cliAgent] });
  const executor = registry.resolve(agents[0].executorId);
  const task = executor.start({ id: 'ticket-g' }, { id: 'assign-g' }, { executorInput: { workspace: 'D:/work/g' } });

  hub.unregisterNode(nodeId, { reason: '网络中断' });
  assert.equal(hub.getJob(task.id).status, 'queued', '宽限期内保留排队任务');
  assert.equal(hub.getJob(task.id).nodeOfflineAt, clock.value);

  hub.registerNode({ nodeId, userId: 'u1', agents: [cliAgent] });
  assert.equal(hub.getJob(task.id).nodeOfflineAt, undefined);
  const claimed = await hub.nextJob(nodeId, 0, 'agent');
  assert.equal(claimed.job.id, task.id, '重连后任务回到队列最前面');

  // 第二个任务：掉线后超过宽限期，扫描器把它标失败并写明原因。
  const again = registry.resolve(agents[0].executorId).start({ id: 'ticket-h' }, { id: 'assign-h' }, { executorInput: { workspace: 'D:/work/h' } });
  hub.unregisterNode(nodeId, { reason: '再次掉线' });
  clock.value += 60_001;
  hub.expireOfflineJobs();
  const expired = hub.getJob(again.id);
  assert.equal(expired.status, 'failed');
  assert.match(expired.error, /离线超时/);
  hub.close();
});

test('节点进程重启：上一进程运行中的任务明确失败，令牌续注册不会误伤', async () => {
  const clock = { value: 1_700_000_000_000 };
  const { hub, registry, store } = harness({ clock, graceMs: 60_000 });
  const { nodeId, agents } = hub.registerNode({ nodeId: 'pc-restart-1', userId: 'u1', agents: [cliAgent] });
  const executor = registry.resolve(agents[0].executorId);
  const running = executor.start({ id: 'ticket-r1' }, { id: 'assign-r1' }, { executorInput: { workspace: 'D:/work/r1' } });
  await hub.nextJob(nodeId, 0, 'agent');

  // 同一进程因令牌刷新重连：正在跑的任务不能被当成重启。
  hub.registerNode({ nodeId, userId: 'u1', agents: [cliAgent] });
  assert.equal(hub.getJob(running.id).status, 'running');

  // 新进程第一次注册：上一进程的运行中任务没人执行了，必须明确失败并通知引擎。
  hub.registerNode({ nodeId, userId: 'u1', agents: [cliAgent], fresh: true });
  const interrupted = hub.getJob(running.id);
  assert.equal(interrupted.status, 'failed');
  assert.match(interrupted.error, /重启/);
  assert.equal(store.get('task', running.id).status, 'failed');
  hub.close();
});

test('远程项目：导入不校验服务器本地路径，绑定后派发使用那台电脑的路径', async t => {
  const root = mkdtempSync(join(tmpdir(), 'lagent-node-remote-'));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const store = new Store(join(root, 'data'));
  const started = [];
  const fileCalls = [];
  let nodeOnline = true;
  const hub = {
    listNodes: () => (nodeOnline ? [{ nodeId: 'pc-remote-1' }] : []),
    requestFile: async (nodeId, input) => {
      fileCalls.push({ nodeId, input });
      return { op: input.op, path: input.path || '', entries: [] };
    }
  };
  const remote = {
    id: 'claude-code', name: 'Claude Code', kind: 'cli', available: true,
    nodeId: 'pc-remote-1', capabilities: [],
    validateInput: value => value,
    start(ticket, assignment, options) {
      started.push({ ticket, input: options?.executorInput });
      return { id: assignment.id, ticketId: ticket.id, status: 'completed', activity: [], artifacts: { cli: { summary: 'ok' } } };
    },
    get: () => null, stop() {}
  };
  const engine = createWorkEngine(store, createExecutorRegistry([remote]), () => {}, {
    policy: { allowedExecutors: ['claude-code'], requireApproval: false },
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' },
    nodeHub: () => hub,
    home
  });
  t.after(() => { engine.close(); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  // 服务器上不存在 D:\work\demo，远程导入不应报错。
  const imported = engine.importProject({ nodeId: 'pc-remote-1', path: 'D:\\work\\demo', name: '远程项目' });
  assert.equal(imported.created, true);
  assert.equal(imported.project.path, 'D:/work/demo');
  assert.equal(imported.project.nodePath, 'D:/work/demo');
  assert.equal(imported.project.nodeId, 'pc-remote-1');
  assert.equal(imported.project.remote, true);
  // 文件浏览交给绑定节点在它本机执行，服务器不读远程路径。
  const listing = await engine.projectFiles(imported.project.id, '');
  assert.equal(listing.op, 'list');
  assert.deepEqual(fileCalls[0], { nodeId: 'pc-remote-1', input: { op: 'list', path: '', workspace: 'D:/work/demo' } });
  const found = await engine.searchProjectFiles(imported.project.id, 'read');
  assert.equal(found.op, 'search');
  assert.equal(fileCalls[1].input.query, 'read');
  const preview = await engine.projectFilePreview(imported.project.id, 'README.md');
  assert.equal(preview.op, 'preview');
  assert.equal(fileCalls[2].input.path, 'README.md');
  // 节点离线时明确告诉用户，而不是显示空目录。
  nodeOnline = false;
  assert.throws(() => engine.projectFiles(imported.project.id), error => error.code === 'NODE_OFFLINE');
  nodeOnline = true;
  // 原始文件下载仍要求在本机，云端没有可 sendFile 的远程路径。
  assert.throws(() => engine.projectFileSource(imported.project.id, 'README.md'), error => error.code === 'PROJECT_REMOTE');

  const { chat } = engine.createProjectChat(imported.project.id, { executorId: 'claude-code' });
  engine.projectChatMessage(chat.id, { text: '看看项目结构' });
  await waitFor(() => started.length === 1, '远程项目任务未启动');
  assert.equal(started[0].input.workspace, 'D:/work/demo');

  // 本机项目绑定到同一台电脑：本机派发用本地路径，远程执行器用 nodePath。
  const localDir = join(root, 'local-demo');
  mkdirSync(localDir);
  const local = engine.importProject({ path: localDir });
  assert.equal(local.created, true);
  const bound = engine.bindProjectNode(local.project.id, { nodeId: 'pc-remote-1', path: 'D:\\work\\mirror' });
  assert.equal(bound.nodePath, 'D:/work/mirror');
  assert.equal(bound.path, local.project.path, '本机路径保留，供本机执行器使用');
  const localChat = engine.createProjectChat(local.project.id, { executorId: 'claude-code' });
  engine.projectChatMessage(localChat.chat.id, { text: '在镜像目录里改一下' });
  await waitFor(() => started.length === 2, '绑定后的远程任务未启动');
  assert.equal(started[1].input.workspace, 'D:/work/mirror');

  const unbound = engine.unbindProjectNode(local.project.id);
  assert.equal(unbound.nodeId, undefined);
  assert.throws(() => engine.unbindProjectNode(imported.project.id), error => error.status === 409, '纯远程项目不能只解除绑定');
});

test('远程项目建计划不校验服务器本地路径，路径交给那台电脑执行', async t => {
  const root = mkdtempSync(join(tmpdir(), 'lagent-node-remote-plan-'));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const store = new Store(join(root, 'data'));
  const remote = {
    id: 'claude-code', name: 'Claude Code', kind: 'cli', available: true,
    nodeId: 'pc-remote-1', capabilities: [],
    validateInput: value => value,
    start: () => ({ id: 'x', status: 'completed', activity: [], artifacts: {} }),
    get: () => null, stop() {}
  };
  const engine = createWorkEngine(store, createExecutorRegistry([remote]), () => {}, {
    policy: { allowedExecutors: ['claude-code'], requireApproval: false },
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' },
    home
  });
  t.after(() => { engine.close(); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  const imported = engine.importProject({ nodeId: 'pc-remote-1', path: 'E:\\remote\\demo', name: '远程计划' });
  assert.equal(imported.project.remote, true);
  // 受管回合只传 projectId、不带 projectChatId；服务器本机没有 E:\remote\demo。
  const plan = engine.plan({
    goal: '在远程项目里完成两段工作',
    projectId: imported.project.id,
    steps: [
      { executorId: 'claude-code', text: '先分析项目结构' },
      { executorId: 'claude-code', text: '再按分析结果修改', dependsOn: [0] }
    ],
    deferLaunch: true
  });
  assert.equal(plan.status, 'active');
  assert.equal(plan.steps.length, 2);
  assert.equal(plan.projectId, imported.project.id);
});

test('远程项目的受管回合：Lagent 拆解与汇总不挂服务器工作区，执行步骤用那台电脑的路径', async t => {
  const root = mkdtempSync(join(tmpdir(), 'lagent-node-remote-managed-'));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const store = new Store(join(root, 'data'));
  const model = modelExecutor({
    store,
    cwd: root,
    context: () => ({ settings: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }, key: 'test-key', maxTokens: 800, timeoutMs: 5000 }),
    fetchImpl: async () => { throw new Error('测试不应该真的调用模型'); }
  });
  const remote = {
    id: 'claude-code', name: 'Claude Code', kind: 'cli', available: true,
    nodeId: 'pc-remote-1', capabilities: [],
    validateInput: value => value,
    start: () => ({ id: 'x', status: 'completed', activity: [], artifacts: {} }),
    get: () => null, stop() {}
  };
  const engine = createWorkEngine(store, createExecutorRegistry([model, remote]), () => {}, {
    policy: { allowedExecutors: ['claude-code'], requireApproval: false },
    managedProjectChats: true,
    brain: { availability: () => ({ ok: true, model: 'deepseek-chat' }) },
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' },
    home
  });
  t.after(() => { engine.close(); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  const imported = engine.importProject({ nodeId: 'pc-remote-1', path: 'E:\\remote\\demo', name: '远程受管' });
  const { conversation } = engine.createConversation({ goal: '修远程项目', projectId: imported.project.id, agentIds: ['claude-code'] });
  const result = await engine.conversationMessage(conversation.id, {
    text: '修一下远程项目的页面',
    mode: 'review',
    agentIds: ['claude-code'],
    autoRun: false
  });
  assert.deepEqual(result.tickets.map(ticket => ticket.role), ['coordination', 'answer', 'synthesis']);
  const [coordination, answer, synthesis] = result.tickets;
  // 主控两步不在服务器上读写文件，因此不绑定项目工作区。
  assert.equal(coordination.projectChatId, undefined);
  assert.equal(synthesis.projectChatId, undefined);
  assert.ok(answer.projectChatId, '执行步骤仍挂在远程项目对话上');
  // 执行步骤的路径由节点侧接手；本机路径校验只对非远程项目生效。
  assert.equal(result.plan.steps.length, 3);
});

test('项目服务：远程路径必须绝对，重复导入幂等', () => {
  const store = memoryStore();
  const service = projectService(store);
  assert.throws(() => service.importProject({ nodeId: 'pc-1', path: 'relative/demo' }), /绝对路径/);
  const first = service.importProject({ nodeId: 'pc-1', path: '\\\\server\\share\\demo' });
  assert.equal(first.created, true);
  assert.equal(first.project.name, 'demo');
  const again = service.importProject({ nodeId: 'pc-1', path: '//SERVER/share/demo/' });
  assert.equal(again.created, false);
  assert.equal(again.project.id, first.project.id);
  // 绑定时 nodeId 与路径都必填。
  assert.throws(() => service.bindProjectNode(first.project.id, { path: 'D:/x' }), /选择要绑定的电脑/);
  assert.throws(() => service.bindProjectNode(first.project.id, { nodeId: 'pc-1', path: 'relative' }), /绝对路径/);
});
test('节点用自身令牌追加桌面端选中的目录，未认证或离线时拒绝', async t => {
  const clock = { value: 1_700_000_000_000 };
  const { hub } = harness({ clock });
  const secret = 'w'.repeat(32);
  const { base, close } = await withServer(router => {
    registerNodeRoutes(router, { resolveHub: () => hub, secret, now: () => clock.value, authenticate: () => 'u1' });
  });
  t.after(async () => { await close(); hub.close(); });

  const registered = await fetch(`${base}/api/node/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agents: [cliAgent], features: ['files'], workspaces: ['D:\\work'] })
  });
  const { token, nodeId } = await registered.json();
  const append = (workspaces, headers = { authorization: `Bearer ${token}` }) => fetch(`${base}/api/node/workspaces`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ workspaces })
  });

  const added = await append(['D:\\lagent']);
  assert.equal(added.status, 200);
  assert.deepEqual((await added.json()).workspaces, ['d:/work', 'd:/lagent']);
  assert.deepEqual(hub.listNodes()[0].workspaces, ['d:/work', 'd:/lagent'], '列表接口要立刻反映追加的目录');

  assert.equal((await append(['D:\\other'], {})).status, 401, '没有节点令牌不能改白名单');
  hub.unregisterNode(nodeId);
  assert.equal((await append(['D:\\other'])).status, 409, '节点下线后要求重新注册');
});

test('账号重建后旧节点令牌失效，节点改用桌面当前登录账号重新注册', async t => {
  const clock = { value: 1_700_000_000_000 };
  const { hub } = harness({ clock });
  const secret = 'q'.repeat(32);
  let sessionUser = 'u-deleted';
  const { base, close } = await withServer(router => {
    registerNodeRoutes(router, {
      resolveHub: () => hub, secret, now: () => clock.value,
      authenticate: () => sessionUser,
      isKnownUser: userId => userId === 'u-current'
    });
  });
  t.after(async () => { await close(); hub.close(); });

  const register = headers => fetch(`${base}/api/node/register`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ agents: [cliAgent] })
  });

  const first = await register({});
  assert.equal(first.status, 201);
  const stale = await first.json();

  // 账号被删除后，旧令牌不再能领任务；否则节点会挂在没人看得到的工作区里。
  const poll = await fetch(`${base}/api/node/next?wait=0`, { headers: { authorization: `Bearer ${stale.token}` } });
  assert.equal(poll.status, 401);

  // 桌面端换成当前账号后，令牌 + 会话一起注册时应落到会话账号，并换新的 nodeId。
  sessionUser = 'u-current';
  const healed = await register({ authorization: `Bearer ${stale.token}`, cookie: 'da_session=current' });
  assert.equal(healed.status, 201);
  const fresh = await healed.json();
  assert.notEqual(fresh.nodeId, stale.nodeId);
  assert.equal(hub.listNodes().some(node => node.nodeId === fresh.nodeId), true);
  const works = await fetch(`${base}/api/node/next?wait=0`, { headers: { authorization: `Bearer ${fresh.token}` } });
  assert.equal(works.status, 204);
});

test('远程项目里 Lagent 主控可以对话：用服务器侧工作区，不碰那台电脑的路径', async t => {
  const root = mkdtempSync(join(tmpdir(), 'lagent-node-remote-coordinator-'));
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const store = new Store(join(root, 'data'));
  const started = [];
  const model = {
    id: 'model', name: 'Lagent', kind: 'model', available: true, capabilities: [],
    validateInput: value => value,
    start(ticket, assignment, options) {
      started.push(options?.executorInput || {});
      return { id: assignment.id, ticketId: ticket.id, status: 'completed', activity: [], artifacts: { summary: 'ok' } };
    },
    get: () => null,
    stop() {}
  };
  const engine = createWorkEngine(store, createExecutorRegistry([model]), () => {}, {
    policy: { allowedExecutors: ['model'], requireApproval: false },
    managedProjectChats: true,
    brain: { availability: () => ({ ok: true, model: 'deepseek-chat' }) },
    workspace: home,
    env: { ...process.env },
    home
  });
  t.after(() => { engine.close(); store.close(); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });

  const imported = engine.importProject({ nodeId: 'pc-remote-1', path: 'E:/remote/demo', name: '远程单主控' });
  const { conversation } = engine.createConversation({ goal: '总结远程项目', projectId: imported.project.id });
  const result = await engine.conversationMessage(conversation.id, {
    text: '总结一下这个项目',
    mode: 'review',
    agentIds: [],
    autoRun: true
  });
  assert.equal(result.tickets.length, 1);
  await waitFor(() => started.length === 1, '主控任务未启动');
  assert.equal(started[0].workspace, home, '主控只能用服务器侧工作区');
  assert.equal(started[0].write, false, '主控不写文件');
  assert.match(started[0].prompt, /远程工作文件夹/);
});

test('文件请求支持列目录与搜索：旧节点明确提示升级，新节点按原样回传结果', async () => {
  const clock = { value: 1_700_000_000_000 };
  const { hub } = harness({ clock });
  const old = hub.registerNode({ nodeId: 'pc-old-files', userId: 'u1', agents: [cliAgent], features: ['files'], workspaces: ['D:/work'] });
  assert.throws(() => hub.requestFile(old.nodeId, { op: 'list', workspace: 'D:/work', path: '' }), error => error.code === 'NODE_FILES_UNSUPPORTED');
  const { nodeId } = hub.registerNode({ nodeId: 'pc-new-files', userId: 'u1', agents: [cliAgent], features: ['files', 'files-list'], workspaces: ['D:/work'] });

  const listing = hub.requestFile(nodeId, { op: 'list', workspace: 'D:/work', path: '' });
  const listJob = await hub.nextJob(nodeId, 0, 'file');
  assert.deepEqual(listJob.job.file, { op: 'list', workspace: 'D:/work', path: '' });
  hub.updateJob(nodeId, listJob.job.id, { status: 'completed', result: { path: '', entries: [{ name: 'README.md', path: 'README.md', type: 'file' }] } });
  assert.equal((await listing).entries[0].name, 'README.md');

  const search = hub.requestFile(nodeId, { op: 'search', workspace: 'D:/work', query: 'read' });
  const searchJob = await hub.nextJob(nodeId, 0, 'file');
  assert.deepEqual(searchJob.job.file, { op: 'search', workspace: 'D:/work', query: 'read' });
  hub.updateJob(nodeId, searchJob.job.id, { status: 'completed', result: { query: 'read', entries: [] } });
  assert.deepEqual(await search, { query: 'read', entries: [] });
  hub.close();
});
