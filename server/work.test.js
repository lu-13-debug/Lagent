import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { workEvents } from './work/effects.js';
import { workStore } from './work/store.js';
import { createApp } from './app.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { terminalExecutor, validateTerminalInput } from './work/executors/terminal.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fixture(t, options = {}) {
  const dir = createTempDir('lagent-work-');
  const store = new Store(dir);
  const events = [];
  const starts = [];
  const startInputs = [];
  let engine;
  const executor = {
    // 测试里的通用执行器：Lagent 时代不再有数据分析，统一用受控终端代表任何可派活的执行器。
    id: 'terminal',
    name: '受控终端',
    kind: 'terminal',
    available: true,
    concurrency: [],
    setConcurrency(value) { this.concurrency.push(value); },
    start(ticket, assignment, input) {
      starts.push(assignment.id);
      startInputs.push(input);
      const task = { id: assignment.id, status: 'running', goal: ticket.command };
      store.put('task', task);
      return task;
    },
    get: id => id && store.get('task', id),
    resume() {},
    approve(task) { store.put('task', { ...task, status: 'running' }); },
    stop(task) { store.put('task', { ...task, status: 'cancelled' }); }
  };
  // 这些用例直接验证执行器本身；默认的「外部 Agent 必须受管」由 lagent-enforcement 覆盖。
  const open = () => { engine = createWorkEngine(store, options.executorFactory ? options.executorFactory(executor) : executor, event => events.push(event), { env: { ...process.env, LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' }, ...(options.planner ? { planner: options.planner } : {}), ...(options.windowBridge ? { windowBridge: options.windowBridge } : {}) }); };
  open();
  // 这些用例验证的是「先批准再执行」的审批链路，需要显式打开该策略；产品默认已改成直接执行。
  engine.updatePolicy({ requireApproval: true, allowedExecutors: ['terminal'] });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  return {
    engine,
    store,
    executor,
    starts,
    startInputs,
    events,
    restart() { engine.close(); open(); engine.recover(); return engine; }
  };
}

function route(target, path) { return target.router.stack.find(layer => layer.route?.path === path)?.route.stack[0].handle; }
function call(target, path, req = {}) {
  let output;
  const res = { status() { return this; }, json(value) { output = value; }, set() { return this; }, flushHeaders() {}, write() {}, end() {} };
  route(target, path)(req, res);
  return output;
}
function sseResponse() {
  const response = new EventEmitter();
  const chunks = [];
  response.set = () => {};
  response.flushHeaders = () => {};
  response.write = chunk => chunks.push(chunk);
  response.end = () => response.emit('close');
  return { response, chunks };
}

test('Work契约字段、命令幂等、输入校验及严格投影', t => {
  const f = fixture(t);
  assert.throws(() => f.engine.command({ text: '   ' }), { status: 400 });
  assert.throws(() => f.engine.command({ text: 'x'.repeat(3001) }), { status: 400 });
  assert.throws(() => f.engine.command({ text: '有效指令', clientRequestId: 'x'.repeat(121) }), { status: 400 });
  const ticket = f.engine.command({ text: '检查留存', clientRequestId: 'once' });
  assert.equal(f.engine.command({ text: ' 检查留存 ', clientRequestId: 'once' }).id, ticket.id);
  assert.throws(() => f.engine.command({ text: '不同指令', clientRequestId: 'once' }), { status: 409 });
  assert.deepEqual(Object.keys(ticket).sort(), ['acceptance', 'attention', 'chainRootId', 'contract', 'createdAt', 'diagnosis', 'executor', 'handoff', 'handoffChildId', 'handoffDepth', 'handoffSummary', 'id', 'parentTicketId', 'planId', 'planStep', 'planTotal', 'preview', 'source', 'stage', 'status', 'summary', 'title', 'updatedAt', 'verify']);
  const bootstrap = f.engine.bootstrap();
  assert.deepEqual(Object.keys(bootstrap).sort(), ['activeProfile', 'agents', 'attention', 'capabilities', 'conversations', 'externalExecutors', 'lagent', 'plans', 'policy', 'profiles', 'projects', 'queue', 'tickets', 'tools', 'workspace']);
  assert.deepEqual(bootstrap.projects, []);
  assert.deepEqual(bootstrap.conversations, []);
  assert.equal(bootstrap.capabilities.work, true);
  assert.equal(bootstrap.policy.acceptMode, 'explicit');
  assert.deepEqual(Object.keys(bootstrap.attention[0]).sort(), ['createdAt', 'options', 'question', 'ticketId', 'title']);
  assert.deepEqual(Object.keys(bootstrap.attention[0].options[0]).sort(), ['action', 'id', 'label']);
  const detail = f.engine.detail(ticket.id);
  assert.deepEqual(Object.keys(detail).sort(), ['assignments', 'reports', 'team', 'ticket']);
  assert.equal(detail.team, null);
  assert.doesNotMatch(JSON.stringify({ ticket, bootstrap, detail }), /clientRequestId|lastAction|approvalSnapshot|private-record|privateToken|"command":/);
  assert.throws(() => f.engine.detail('missing'), { status: 404 });
  assert.throws(() => f.engine.action(ticket.id, 'explode'), { status: 400 });
  assert.throws(() => f.engine.action(ticket.id, 'resume'), { status: 409 });
});

test('Work审批、退回、恢复、停止及重派幂等，工作区隔离', t => {
  const a = fixture(t), b = fixture(t);
  const ticket = a.engine.command({ text: '检查收益' });
  assert.throws(() => b.engine.detail(ticket.id), { status: 404 });
  assert.deepEqual(b.engine.bootstrap().tickets, []);
  assert.equal(a.engine.action(ticket.id, 'reject').status, 'waiting');
  assert.equal(a.engine.action(ticket.id, 'reject').status, 'waiting');
  assert.equal(a.engine.action(ticket.id, 'resume').status, 'awaiting_review');
  a.engine.action(ticket.id, 'approve');
  assert.equal(a.engine.action(ticket.id, 'stop').status, 'cancelled');
  assert.equal(a.engine.action(ticket.id, 'stop').status, 'cancelled');
  assert.equal(a.engine.action(ticket.id, 'retry').status, 'working');
  assert.equal(a.engine.action(ticket.id, 'retry').status, 'working');
  assert.equal(a.starts.length, 2);
});

test('Work任务状态同步、报告 artifacts 与工作重启恢复', async t => {
  const f = fixture(t), ticket = f.engine.command({ text: '检查留存', clientRequestId: 'run' });
  f.engine.action(ticket.id, 'approve');
  const assignment = f.engine.detail(ticket.id).assignments[0];
  f.store.put('task', { id: assignment.sessionId, status: 'awaiting_approval' });
  await Promise.resolve();
  assert.equal(f.engine.detail(ticket.id).ticket.status, 'awaiting_review');
  const engine = f.restart();
  assert.equal(engine.detail(ticket.id).ticket.status, 'awaiting_review');
  engine.action(ticket.id, 'approve');
  f.store.put('task', { id: assignment.sessionId, status: 'completed', report: { summary: '结果' } });
  await Promise.resolve();
  const detail = engine.detail(ticket.id);
  assert.equal(detail.ticket.status, 'completed');
  assert.equal(detail.assignments[0].status, 'completed');
  assert.equal(detail.reports[0].kind, 'ready');
  assert.equal(detail.reports[0].artifacts.taskId, assignment.sessionId);
  assert.equal(detail.reports[0].artifacts.report.summary, '结果');
  assert.deepEqual(new Set(f.events.map(event => event.type)), new Set(['ticket', 'assignment', 'report']));
});

test('Work服务重启后待确认工单同步为失败并可重试', async t => {
  const f = fixture(t), ticket = f.engine.command({ text: '等待计划确认' });
  f.engine.action(ticket.id, 'approve');
  const assignment = f.engine.detail(ticket.id).assignments[0];
  f.store.put('task', { id: assignment.sessionId, status: 'awaiting_approval' });
  await Promise.resolve();
  assert.equal(f.engine.detail(ticket.id).ticket.status, 'awaiting_review');
  f.engine.close();
  f.store.put('task', { id: assignment.sessionId, status: 'failed', error: '服务已重启，先前任务中断' });
  const engine = f.restart();
  const detail = engine.detail(ticket.id);
  assert.equal(detail.ticket.status, 'failed');
  assert.equal(detail.assignments[0].status, 'failed');
  assert.equal(detail.reports.find(report => report.kind === 'failed')?.kind, 'failed');
  assert.match(detail.ticket.summary, /重启|中断/);
  assert.equal(engine.action(ticket.id, 'retry').status, 'working');
  assert.equal(f.starts.length, 2);
});

test('启动恢复时执行器已不可用，只收尾那张工单，不会让工作区启动失败', t => {
  const f = fixture(t, {
    executorFactory: base => createExecutorRegistry([
      { ...base, id: 'analysis', name: '数据分析', kind: 'analysis', available: true },
      {
        id: 'claude-code', name: 'Claude Code CLI', kind: 'cli', available: false,
        validateInput: value => value,
        start: () => { throw new Error('不可用的执行器不该被调用'); }
      }
    ])
  });
  const stamp = new Date().toISOString();
  f.store.put('work-ticket', {
    id: 't-unavailable', title: '被中断的任务', command: '改一下导出按钮', status: 'working', executor: 'claude-code', createdAt: stamp, updatedAt: stamp
  });
  f.store.put('work-assignment', {
    id: 'a-unavailable', ticketId: 't-unavailable', executor: 'claude-code', status: 'working', sessionId: 'old-session', startedAt: stamp, createdAt: stamp
  });

  // 之前这里会把 400 一路抛到 createApp，导致该账号的每个请求都只看到「执行器当前不可用」。
  assert.doesNotThrow(() => f.engine.recover());
  const ticket = f.store.get('work-ticket', 't-unavailable');
  assert.equal(ticket.status, 'blocked');
  assert.match(ticket.summary, /启动受阻/);
  assert.equal(f.store.get('work-assignment', 'a-unavailable').status, 'blocked');
  assert.doesNotThrow(() => f.engine.bootstrap(), '工作区其余功能必须照常可用');
});

test('Work event 在写入事务内裁剪为每 ticket 500 条及全局 5000 条', t => {
  const f = fixture(t, { datasets: [] });
  const store = workStore(f.store, () => {});
  const event = (ticketId, id) => ['assignment', { id, ticketId, status: 'working' }];
  store.write(Array.from({ length: 510 }, (_, index) => event('ticket-a', `a-${index}`)));
  let retained = f.store.list('work-event');
  assert.equal(retained.length, 500);
  assert.equal(retained[0].payload.id, 'a-509');
  assert.equal(retained.at(-1).payload.id, 'a-10');
  assert.equal(retained.filter(item => item.ticketId === 'ticket-a').length, 500);

  const more = [];
  for (let ticketIndex = 0; ticketIndex < 9; ticketIndex++) {
    const ticketId = `ticket-${ticketIndex}`;
    for (let index = 0; index < 500; index++) more.push(event(ticketId, `${ticketId}-${index}`));
  }
  for (let index = 0; index < 5; index++) more.push(event('ticket-tail', `tail-${index}`));
  store.write(more);
  retained = f.store.list('work-event');
  assert.equal(retained.length, 5000);
  assert.equal(retained[0].payload.id, 'tail-4');
  assert.equal(retained.filter(item => item.ticketId === 'ticket-a').length, 495);
  assert.equal(retained.some(item => item.payload.id === 'a-0' || item.payload.id === 'a-14'), false);
  assert.ok(retained.every(item => retained.filter(candidate => candidate.ticketId === item.ticketId).length <= 500));
});

test('Work SSE发送三类事件、空闲心跳并关闭连接', async () => {
  const effects = workEvents({ heartbeatMs: 5 });
  const { response, chunks } = sseResponse();
  effects.connect({}, response);
  await new Promise(resolve => setTimeout(resolve, 15));
  for (const type of ['ticket', 'assignment', 'report']) effects.publish({ type, ticketId: 'id', payload: { type } });
  effects.close();
  assert.ok(chunks.includes(': heartbeat\n\n'));
  const messages = chunks.filter(chunk => chunk.startsWith('data: ')).map(chunk => JSON.parse(chunk.slice(6)));
  assert.deepEqual(messages.map(message => message.type), ['ticket', 'assignment', 'report']);
  assert.deepEqual(Object.keys(messages[0]).sort(), ['payload', 'ticketId', 'type']);
});

test('Work SSE 支持 Last-Event-ID 断线重放', () => {
  const store = new Store(tmpdir());
  store.put('work-event', { id: 'e1', type: 'ticket', ticketId: 't1', payload: { x: 1 }, createdAt: '2026-11-12T00:00:01.000Z' });
  store.put('work-event', { id: 'e2', type: 'assignment', ticketId: 't1', payload: { x: 2 }, createdAt: '2026-11-12T00:00:02.000Z' });
  const effects = workEvents({ store, heartbeatMs: 5 });
  const { response: replay, chunks: replayChunks } = sseResponse();
  effects.connect({ headers: { 'last-event-id': '2026-11-12T00:00:01.000Z' } }, replay);
  effects.close();
  const replayMessages = replayChunks.filter(chunk => chunk.startsWith('data: ')).map(chunk => JSON.parse(chunk.slice(6)));
  assert.equal(replayMessages.length, 1);
  assert.equal(replayMessages[0].type, 'assignment');
  store.close();
});

test('创建接口支持 Idempotency-Key 重放与冲突', async t => {
  const dir = createTempDir('lagent-idem-');
  const app = createApp({ dataDir: join(dir, 'data'), workEnabled: true });
  t.after(() => { app.locals.close(); removeTempDir(dir); });
  const invoke = (body, key) => {
    let output; const headers = {};
    const req = { body, get: name => String(name).toLowerCase() === 'idempotency-key' ? key : '' };
    const res = { status() { return this; }, json(value) { output = value; return this; }, set(name, value) { headers[String(name).toLowerCase()] = value; return this; } };
    route(app, '/api/work/command')(req, res);
    return { output, headers };
  };
  const invokePlan = (body, key) => {
    let output; const headers = {};
    const req = { body, get: name => String(name).toLowerCase() === 'idempotency-key' ? key : '' };
    const res = { status() { return this; }, json(value) { output = value; return this; }, set(name, value) { headers[String(name).toLowerCase()] = value; return this; } };
    route(app, '/api/work/plans')(req, res);
    return { output, headers };
  };
  const base = { text: '核对当前目录', executorInput: { program: 'pwd', args: [] } };
  const first = invoke(base, 'header-once');
  const second = invoke({ ...base }, 'header-once');
  assert.equal(first.output.ticket.id, second.output.ticket.id, '同键同请求应复用同一工单');
  assert.equal(first.headers['idempotent-replayed'], undefined, '首次创建不带重放标记');
  assert.equal(second.headers['idempotent-replayed'], 'true', '同键重放要标明');
  assert.throws(() => invoke({ ...base, text: '不同指令' }, 'header-once'), error => error.status === 409);
  assert.throws(() => invoke(base, 'x'.repeat(121)), error => error.status === 400);

  const planBody = { goal: '幂等计划', autoRun: false, steps: [
    { executorId: 'terminal', text: '第一步', executorInput: { program: 'pwd', args: [] } },
    { executorId: 'terminal', text: '第二步', executorInput: { program: 'pwd', args: [] }, dependsOn: [0] }
  ] };
  const planFirst = invokePlan(planBody, 'plan-header');
  const planSecond = invokePlan(planBody, 'plan-header');
  assert.equal(planFirst.output.plan.id, planSecond.output.plan.id);
  assert.equal(planFirst.headers['idempotent-replayed'], undefined);
  assert.equal(planSecond.headers['idempotent-replayed'], 'true');
});

test('运行详情汇总各步骤工单的共享用量', async t => {
  const dir = createTempDir('lagent-work-run-usage-');
  const app = createApp({ dataDir: dir, cloud: true, workEnabled: true, serveStatic: false });
  t.after(() => { app.locals.close(); removeTempDir(dir); });
  const plan = call(app, '/api/work/plans', {
    body: { goal: '用量汇总', autoRun: false, steps: [
      { executorId: 'terminal', text: '第一步', executorInput: { program: 'pwd', args: [] } },
      { executorId: 'terminal', text: '第二步', executorInput: { program: 'pwd', args: [] }, dependsOn: [0] }
    ] }
  }).plan;
  app.locals.store.put('work-usage', { id: 'u1', ticketId: plan.steps[0].ticketId, calls: 2, totalTokens: 300, costEstimate: 0.01 });
  app.locals.store.put('work-usage', { id: 'u2', ticketId: plan.steps[1].ticketId, calls: 1, totalTokens: 120, costEstimate: 0.02 });
  const getRun = async id => {
    let output;
    const res = { status() { return this; }, json(value) { output = value; return this; }, set() { return this; } };
    await route(app, '/api/work/runs/:id')({ params: { id } }, res);
    return output;
  };
  const run = (await getRun(plan.id)).run;
  assert.deepEqual(run.usage, { calls: 3, tokens: 420, cost: 0.03 });
});

test('Work默认关闭，开启后契约路由与 SSE 可用', async t => {
  const dir = createTempDir('lagent-work-app-');
  const app = createApp({ dataDir: join(dir, 'enabled'), workEnabled: true });
  const old = createApp({ dataDir: join(dir, 'old'), workEnabled: false });
  t.after(() => { app.locals.close(); old.locals.close(); removeTempDir(dir); });
  assert.equal(route(old, '/api/work/bootstrap'), undefined);
  assert.equal(call(old, '/api/runtime').capabilities.superagent, undefined);
  assert.equal(call(app, '/api/runtime').capabilities.superagent, true);
  assert.equal(typeof route(app, '/api/work/tickets/:id/team/:nodeId/review'), 'function');
  assert.equal(typeof route(app, '/api/work/tickets/:id/team/:nodeId/proposals/:proposalId'), 'function');
  const boot = call(app, '/api/work/bootstrap');
  assert.equal(boot.datasets, undefined);
  const { response, chunks } = sseResponse();
  route(app, '/api/work/events')({}, response);
  const ticket = call(app, '/api/work/command', { body: { text: '核对当前目录', executorInput: { program: 'pwd', args: [] } } }).ticket;
  assert.equal(ticket.datasetId, undefined);
  const read = () => call(app, '/api/work/tickets/:id', { params: { id: ticket.id } });
  const approve = input => call(app, '/api/work/tickets/:id/actions', { params: { id: ticket.id }, body: { action: 'approve', input } });
  for (let attempt = 0; attempt < 500; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    const state = read();
    if (state.ticket.status === 'completed') {
      const report = state.reports.find(item => item.kind === 'ready');
      assert.ok(report?.artifacts.terminal);
      assert.equal(app.locals.store.get('task', report.artifacts.taskId).goal, '核对当前目录');
      break;
    }
    assert.ok(!['failed', 'blocked', 'cancelled'].includes(state.ticket.status), state.ticket.summary);
    if (state.ticket.status === 'awaiting_review') approve();
  }
  assert.equal(read().ticket.status, 'completed');
  const messages = chunks
    .filter(chunk => chunk.split('\n').some(line => line.startsWith('data: ')))
    .map(chunk => JSON.parse(chunk.split('\n').find(line => line.startsWith('data: ')).slice(6)));
  // attention 是 P0-4 的派生事件，与工单状态同一条 SSE 下发。
  assert.deepEqual(new Set(messages.map(message => message.type)), new Set(['ticket', 'assignment', 'report', 'attention']));
});

function teamArtifact() {
  return {
    summary: 'PRIVATE_ARTIFACT_SUMMARY',
    team: {
      limits: { maxDepth: 3, maxNodes: 12, maxSubtasks: 12, maxConcurrent: 3, maxCalls: 48, maxTokens: 65536, timeoutMs: 600000 },
      usage: { calls: 3, totalTokens: 900, reservedTokens: 0 },
      cancelled: false,
      nodes: [
        { id: 'root', parentId: null, depth: 1, name: '洞察', status: 'completed', dependsOn: [], retries: 0, proposals: [], PRIVATE: 'PRIVATE_ROOT' },
        { id: 'accept-node', parentId: 'root', depth: 2, name: '核查A', status: 'completed', dependsOn: [], retries: 0, proposals: [{ id: 'chart-proposal', kind: 'chart', status: 'proposed', summary: '新增留存图', privatePrompt: 'PRIVATE_PROMPT', privateRows: [1, 2, 3] }], PRIVATE: 'PRIVATE_ACCEPT' },
        { id: 'reject-node', parentId: 'root', depth: 2, name: '核查B', status: 'failed', dependsOn: [], retries: 0, proposals: [{ id: 'clean-proposal', kind: 'clean', status: 'needsApproval', summary: '清洗空值', privatePrompt: 'PRIVATE_CLEAN' }], PRIVATE: 'PRIVATE_REJECT' }
      ]
    },
    events: [
      { type: 'node.created', nodeId: 'accept-node', status: 'pending', seq: 1, createdAt: '2026-11-05T00:00:00.000Z', privatePrompt: 'PRIVATE_EVENT' },
      { type: 'node.updated', nodeId: 'accept-node', status: 'completed', seq: 2, createdAt: '2026-11-05T00:00:01.000Z', privateRows: [1] }
    ],
    revision: 1,
    updatedAt: '2026-11-05T00:00:02.000Z',
    PRIVATE: 'PRIVATE_TOP'
  };
}

function approvedTeamFixture(t) {
  const f = fixture(t);
  const ticket = f.engine.command({ text: '团队验收' });
  f.engine.action(ticket.id, 'approve');
  const assignment = f.engine.detail(ticket.id).assignments[0];
  const task = f.store.get('task', assignment.sessionId);
  f.store.put('task', { ...task, artifacts: { ...(task.artifacts || {}), team: teamArtifact() } });
  return { f, ticketId: ticket.id, assignment };
}

test('Work团队投影仅暴露白名单，节点验收和提案决策持久化并发布去重SSE', t => {
  const { f, ticketId, assignment } = approvedTeamFixture(t);
  const detail = f.engine.detail(ticketId);
  assert.deepEqual(Object.keys(detail.team).sort(), ['cancelled', 'events', 'limits', 'nodes', 'revision', 'updatedAt', 'usage']);
  assert.equal(detail.team.revision, 1);
  assert.equal(detail.team.nodes.length, 3);
  assert.deepEqual(Object.keys(detail.team.nodes[1].proposals[0]).sort(), ['id', 'kind', 'status', 'summary']);
  assert.equal(detail.team.events.length, 2);
  assert.deepEqual(Object.keys(detail.team.events[0]).sort(), ['createdAt', 'nodeId', 'seq', 'status', 'type']);
  assert.doesNotMatch(JSON.stringify(detail), /PRIVATE|privatePrompt|privateRows/);

  assert.throws(() => f.engine.reviewTeamNode(ticketId, 'root', 'accept'), { status: 403 });
  assert.throws(() => f.engine.reviewTeamNode(ticketId, 'missing-node', 'accept'), { status: 404 });
  assert.throws(() => f.engine.reviewTeamNode(ticketId, 'accept-node', 'maybe'), { status: 400 });

  const beforeEvents = f.events.length;
  const accepted = f.engine.reviewTeamNode(ticketId, 'accept-node', 'accept');
  assert.equal(accepted.revision, 2);
  assert.equal(accepted.nodes.find(node => node.id === 'accept-node').status, 'accepted');
  const rejected = f.engine.reviewTeamNode(ticketId, 'reject-node', 'reject');
  assert.equal(rejected.revision, 3);
  const rejectedNode = rejected.nodes.find(node => node.id === 'reject-node');
  assert.equal(rejectedNode.status, 'pending');
  assert.equal(rejectedNode.retries, 1);
  assert.throws(() => f.engine.reviewTeamNode(ticketId, 'reject-node', 'reject'), { status: 409 });

  const decided = f.engine.decideTeamProposal(ticketId, 'accept-node', 'chart-proposal', 'accept');
  assert.equal(decided.revision, 4);
  assert.equal(decided.nodes.find(node => node.id === 'accept-node').proposals[0].status, 'accepted');
  assert.throws(() => f.engine.decideTeamProposal(ticketId, 'accept-node', 'chart-proposal', 'reject'), { status: 409 });

  const teamEvents = f.events.slice(beforeEvents).filter(event => event.type === 'team' && event.ticketId === ticketId);
  assert.deepEqual(teamEvents.map(event => event.payload.revision), [2, 3, 4]);
  assert.ok(teamEvents.every(event => event.payload.events.length <= 100));

  const persisted = f.store.get('task', assignment.sessionId).artifacts.team;
  assert.equal(persisted.team.nodes.find(node => node.id === 'reject-node').retries, 1);
  assert.equal(persisted.team.nodes.find(node => node.id === 'accept-node').proposals[0].status, 'accepted');

  const restarted = f.restart();
  const restored = restarted.detail(ticketId).team;
  assert.equal(restored.nodes.find(node => node.id === 'reject-node').status, 'pending');
  assert.equal(restored.nodes.find(node => node.id === 'accept-node').proposals[0].status, 'accepted');

  const other = fixture(t);
  assert.throws(() => other.engine.detail(ticketId), { status: 404 });
  assert.throws(() => other.engine.reviewTeamNode(ticketId, 'accept-node', 'accept'), { status: 404 });
});


async function waitFor(predicate, message = '等待条件超时', timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolveWait => setTimeout(resolveWait, 5));
  }
  assert.fail(message);
}

async function completeWork(f, id) {
  const before = f.engine.detail(id);
  if (before.ticket.status === 'awaiting_review') f.engine.action(id, 'approve');
  await waitFor(() => f.engine.detail(id).ticket.status === 'working', '工单未进入执行中');
  const assignment = f.engine.detail(id).assignments[0];
  assert.ok(assignment?.sessionId, '执行任务缺少 sessionId');
  const task = f.store.get('task', assignment.sessionId);
  assert.ok(task, '执行任务不存在');
  f.store.put('task', { ...task, status: 'completed', report: { id: `report-${id}`, summary: '完成' } });
  await waitFor(() => f.engine.detail(id).ticket.status === 'completed', '工单未进入已完成');
  return f.engine.detail(id).ticket;
}

function fakeTerminalChild({ stdout = '', stderr = '', code = 0, hang = false } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = signal => {
    child.killSignal = signal;
    queueMicrotask(() => child.emit('close', null, signal || 'SIGTERM'));
    return true;
  };
  queueMicrotask(() => {
    if (stdout) child.stdout.emit('data', Buffer.from(stdout));
    if (stderr) child.stderr.emit('data', Buffer.from(stderr));
    if (!hang) child.emit('close', code, null);
  });
  return child;
}

test('E1 执行器注册表校验 ID、可用性与真实 bootstrap 投影', t => {
  const records = [];
  const terminal = {
    id: 'terminal', name: '受控终端', kind: 'terminal', available: true, capabilities: ['command', 'report'],
    start() { return null; }, get() { return null; }, resume() {}
  };
  const offline = {
    id: 'offline', name: '离线执行器', kind: 'tool', available: false, capabilities: ['tool'],
    start() { records.push('offline'); }, get() { return null; }
  };
  const registry = createExecutorRegistry([terminal, offline]);
  assert.deepEqual(registry.list(), [
    { id: 'terminal', name: '受控终端', kind: 'terminal', available: true, nodeBacked: false, capabilities: ['command', 'report'], domains: ['code'], deliverables: ['patch'], executionLocation: 'local-node', dataBoundary: 'local-only', costTier: 0, latencyTier: 1 },
    { id: 'offline', name: '离线执行器', kind: 'tool', available: false, nodeBacked: false, capabilities: ['tool'], domains: ['code'], deliverables: ['patch'], executionLocation: 'local-node', dataBoundary: 'local-only', costTier: 2, latencyTier: 2 }
  ]);
  assert.throws(() => registry.requireAvailable('missing'), { status: 400 });
  assert.throws(() => registry.requireAvailable('offline'), /不可用/);
  assert.throws(() => createExecutorRegistry([terminal, { ...terminal }]), /重复/);

  const dir = createTempDir('lagent-executor-registry-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, registry);
  engine.updatePolicy({ requireApproval: true, allowedExecutors: ['terminal'] });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  assert.throws(() => engine.command({ text: '未知执行器', executorId: 'missing' }), { status: 400 });
  assert.throws(() => engine.command({ text: '不可用执行器', executorId: 'offline' }), { status: 400 });
  const ticket = engine.command({ text: '默认执行器' });
  assert.equal(ticket.executor, 'terminal');
  const agents = engine.bootstrap().agents;
  assert.deepEqual(agents.map(agent => ({ id: agent.id, status: agent.status })), [
    { id: 'terminal', status: 'available' },
    { id: 'offline', status: 'unavailable' }
  ]);
  assert.deepEqual(Object.keys(agents[0]).sort(), ['capabilities', 'costTier', 'dataBoundary', 'deliverables', 'domains', 'executionLocation', 'id', 'kind', 'latencyTier', 'name', 'status']);
  assert.equal(records.length, 0);
});

test('E1 terminal command 批准前冻结输入，批准后才启动并生成 terminal report', async t => {
  const dir = createTempDir('lagent-terminal-engine-');
  const store = new Store(dir);
  const spawned = [];
  const terminal = terminalExecutor({
    store,
    cwd: dir,
    resolveProgram: () => 'C:\\trusted\\git.exe',
    spawnImpl: (executable, args, options) => {
      spawned.push({ executable, args, options });
      return fakeTerminalChild({ stdout: 'clean' });
    }
  });
  const engine = createWorkEngine(store, createExecutorRegistry([terminal]));
  engine.updatePolicy({ requireApproval: true, allowedExecutors: ['terminal'] });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const ticket = engine.command({
    text: '检查工作区状态',
    clientRequestId: 'terminal-once',
    executorId: 'terminal',
    executorInput: { program: 'git', args: ['status', '--short'] }
  });
  assert.equal(ticket.executor, 'terminal');
  assert.equal(ticket.stage, 'approval');
  assert.doesNotMatch(JSON.stringify(ticket), /executorInput/);
  assert.equal(spawned.length, 0);
  assert.equal(engine.detail(ticket.id).assignments.length, 0);
  assert.equal(engine.detail(ticket.id).team, null);
  assert.equal(engine.command({
    text: ' 检查工作区状态 ',
    clientRequestId: 'terminal-once',
    executorId: 'terminal',
    executorInput: { program: 'git', args: ['status', '--short'] }
  }).id, ticket.id);
  assert.throws(() => engine.command({
    text: '检查工作区状态',
    clientRequestId: 'terminal-once',
    executorId: 'terminal',
    executorInput: { program: 'git', args: ['diff'] }
  }), { status: 409 });
  assert.equal(store.get('work-control', ticket.id).executorInput.program, 'git');

  engine.action(ticket.id, 'approve', {
    executorInput: { program: 'git', args: ['--version'] }
  });
  assert.equal(spawned.length, 1);
  assert.deepEqual(spawned[0].args, ['status', '--short']);
  await waitFor(() => engine.detail(ticket.id).ticket.status === 'completed', 'terminal 未完成');
  const detail = engine.detail(ticket.id);
  assert.equal(detail.assignments[0].executor, 'terminal');
  assert.equal(detail.reports[0].kind, 'ready');
  assert.equal(detail.reports[0].artifacts.terminal.exitCode, 0);
  assert.equal(detail.reports[0].artifacts.terminal.stdout, 'clean');
  assert.doesNotMatch(JSON.stringify(detail), /executorInput|terminalInput|_terminalOutput/);
});

test('E1 terminal 白名单、输出截断、环境过滤、超时、非零退出与 Abort', async t => {
  assert.deepEqual(validateTerminalInput({ program: 'git', args: ['status', '--short'] }), { program: 'git', args: ['status', '--short'] });
  assert.throws(() => validateTerminalInput({ program: 'powershell', args: [] }), { status: 400 });
  assert.throws(() => validateTerminalInput({ program: 'git', args: ['status', ';', 'rm'] }), { status: 400 });
  assert.throws(() => validateTerminalInput({ program: 'git', args: ['status', '>', 'out.txt'] }), { status: 400 });
  assert.throws(() => validateTerminalInput({ program: 'git', args: ['status', '$(whoami)'] }), { status: 400 });
  assert.throws(() => validateTerminalInput({ program: 'git', args: ['status', '%PATH%'] }), { status: 400 });
  assert.throws(() => validateTerminalInput({ program: 'ls', args: ['../secret'] }), { status: 400 });
  assert.throws(() => validateTerminalInput({ program: 'pwd', args: ['-a'] }), { status: 400 });

  const dir = createTempDir('lagent-terminal-unit-');
  const store = new Store(dir);
  t.after(() => { store.close(); removeTempDir(dir); });
  const run = async (name, child, options = {}) => {
    let captured;
    const executor = terminalExecutor({
      store,
      cwd: dir,
      timeoutMs: 1000,
      resolveProgram: () => 'C:\\trusted\\git.exe',
      spawnImpl: (_executable, _args, spawnOptions) => {
        captured = spawnOptions;
        return child;
      },
      ...options
    });
    const assignmentId = `assignment-${name}`;
    executor.start(
      { id: `ticket-${name}`, command: name },
      { id: assignmentId, ticketId: `ticket-${name}`, executor: 'terminal' },
      { executorInput: { program: 'git', args: ['status'] } }
    );
    await waitFor(() => store.get('task', assignmentId)?.status !== 'running', `${name} 未结束`);
    const task = store.get('task', assignmentId);
    executor.close();
    return { task, captured };
  };

  const filtered = await run('filtered', fakeTerminalChild({ stdout: 'abcdefghijk' }), {
    maxOutputBytes: 8,
    environment: {
      PATH: process.env.PATH,
      Path: process.env.Path,
      OPENAI_API_KEY: 'must-not-leak',
      LAGENT_CREDENTIAL_MASTER_KEY: 'must-not-leak'
    }
  });
  assert.equal(filtered.task.status, 'completed');
  assert.equal(filtered.task.artifacts.terminal.stdout, 'abcdefgh');
  assert.equal(filtered.task.artifacts.terminal.truncated, true);
  assert.equal(filtered.captured.cwd, resolve(dir));
  assert.equal(filtered.captured.shell, false);
  assert.equal(filtered.captured.env.OPENAI_API_KEY, undefined);
  assert.equal(filtered.captured.env.LAGENT_CREDENTIAL_MASTER_KEY, undefined);

  const nonzero = await run('nonzero', fakeTerminalChild({ stderr: 'bad state', code: 7 }));
  assert.equal(nonzero.task.status, 'failed');
  assert.equal(nonzero.task.artifacts.terminal.exitCode, 7);
  assert.equal(nonzero.task.artifacts.terminal.stderr, 'bad state');

  const timedOut = await run('timeout', fakeTerminalChild({ hang: true }), { timeoutMs: 10 });
  assert.equal(timedOut.task.status, 'failed');
  assert.equal(timedOut.task.artifacts.terminal.timedOut, true);

  const abortChild = fakeTerminalChild({ hang: true });
  const abortExecutor = terminalExecutor({
    store,
    cwd: dir,
    resolveProgram: () => 'C:\\trusted\\git.exe',
    spawnImpl: () => abortChild
  });
  const abortTask = abortExecutor.start(
    { id: 'ticket-abort', command: 'abort' },
    { id: 'assignment-abort', ticketId: 'ticket-abort', executor: 'terminal' },
    { executorInput: { program: 'git', args: ['status'] } }
  );
  abortExecutor.stop(abortTask);
  await waitFor(() => store.get('task', 'assignment-abort')?.status === 'cancelled');
  assert.ok(abortChild.killSignal);
  assert.equal(store.get('task', 'assignment-abort').artifacts.terminal.cancelled, true);
  abortExecutor.close();
});

test('E1 terminal 非零退出通过 Work failed report 暴露退出码', async t => {
  const dir = createTempDir('lagent-terminal-report-');
  const store = new Store(dir);
  const terminal = terminalExecutor({
    store,
    cwd: dir,
    resolveProgram: () => 'C:\\trusted\\git.exe',
    spawnImpl: () => fakeTerminalChild({ stderr: 'denied', code: 9 })
  });
  const engine = createWorkEngine(store, createExecutorRegistry([terminal]));
  engine.updatePolicy({ requireApproval: true, allowedExecutors: ['terminal'] });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const ticket = engine.command({
    text: '失败命令',
    executorId: 'terminal',
    executorInput: { program: 'git', args: ['status'] }
  });
  engine.action(ticket.id, 'approve');
  await waitFor(() => engine.detail(ticket.id).ticket.status === 'failed', 'terminal 失败未同步');
  const detail = engine.detail(ticket.id);
  const report = detail.reports.find(item => item.kind === 'failed');
  assert.equal(report.artifacts.terminal.exitCode, 9);
  assert.equal(report.artifacts.terminal.stderr, 'denied');
});

test('E1 Work app 注册 terminal，cloud 账号使用各自 dataDir 作为 cwd', async t => {
  const dir = createTempDir('lagent-terminal-app-');
  const apps = [];
  t.after(() => {
    for (const app of apps) app.locals.close();
    removeTempDir(dir);
  });
  const run = async account => {
    const app = createApp({ dataDir: join(dir, account), cloud: true, workEnabled: true });
    apps.push(app);
    const agents = call(app, '/api/work/bootstrap').agents;
    assert.equal(agents.find(agent => agent.id === 'terminal').status, 'available');
    const ticket = call(app, '/api/work/command', {
      body: { text: `pwd ${account}`, executorId: 'terminal', executorInput: { program: 'pwd', args: [] } }
    }).ticket;
    assert.equal(ticket.executor, 'terminal');
    // 默认策略是直接执行：工单创建后立即进入工作，不需要再点一次批准。
    assert.notEqual(ticket.status, 'awaiting_review');
    await waitFor(() => call(app, '/api/work/tickets/:id', { params: { id: ticket.id } }).ticket.status === 'completed', `${account} terminal 未完成`);
    const detail = call(app, '/api/work/tickets/:id', { params: { id: ticket.id } });
    const report = detail.reports.find(item => item.kind === 'ready');
    return resolve(report.artifacts.terminal.stdout.trim());
  };
  const accountA = await run('account-a');
  const accountB = await run('account-b');
  assert.equal(accountA, resolve(join(dir, 'account-a')));
  assert.equal(accountB, resolve(join(dir, 'account-b')));
  assert.notEqual(accountA, accountB);
});

test('E8 已完成工单交接冻结输入、幂等并发且深度不超过 3', async t => {
  const f = fixture(t);
  const root = f.engine.command({ text: '根任务' });
  const source = await completeWork(f, root.id);

  f.events.length = 0;
  const other = createWorkEngine(f.store, f.executor);
  t.after(() => other.close());
  const results = [
    f.engine.handoff(root.id, { executorId: 'terminal', text: '交接子任务' }),
    other.handoff(root.id, { executorId: 'terminal', text: '交接子任务' })
  ];
  assert.deepEqual(results.map(result => result.created), [true, false]);
  assert.equal(results[0].ticket.id, results[1].ticket.id);

  const child = results[0].ticket;
  const parentDetail = f.engine.detail(root.id);
  const childDetail = f.engine.detail(child.id);
  assert.equal(parentDetail.ticket.handoffChildId, child.id);
  assert.equal(childDetail.ticket.parentTicketId, root.id);
  assert.equal(childDetail.ticket.chainRootId, root.id);
  assert.equal(childDetail.ticket.handoffDepth, 1);
  assert.equal(childDetail.ticket.handoffSummary, source.summary);
  assert.equal(childDetail.ticket.datasetId, undefined);
  assert.equal(childDetail.ticket.source, 'handoff');
  assert.equal(childDetail.ticket.status, 'awaiting_review');
  assert.doesNotMatch(JSON.stringify(childDetail), /executorInput|"command":/);

  const ticketEvents = f.events.filter(event => event.type === 'ticket');
  assert.equal(ticketEvents.length, 1);
  assert.equal(ticketEvents[0].ticketId, child.id);
  assert.equal(ticketEvents[0].payload.id, child.id);

  const control = f.store.get('work-control', child.id);
  assert.equal(control.command, '交接子任务');
  assert.equal(control.executorInput, null);
  assert.equal(f.store.get('work-control', root.id).command, '根任务');

  const audit = f.store.list('work-audit').find(row => row.ticketId === child.id && row.action === 'handoff');
  assert.ok(audit);
  assert.deepEqual(Object.keys(audit).sort(), ['action', 'at', 'executor', 'id', 'reason', 'result', 'ticketId']);
  assert.equal(audit.executor, 'terminal');
  assert.equal(audit.result, 'created');
  assert.doesNotMatch(JSON.stringify(audit), /executorInput|prompt|command/);

  let current = child;
  for (let depth = 1; depth < 3; depth++) {
    await completeWork(f, current.id);
    const next = f.engine.handoff(current.id, { executorId: 'terminal' });
    assert.equal(next.created, true);
    assert.equal(next.ticket.handoffDepth, depth + 1);
    assert.equal(next.ticket.chainRootId, root.id);
    current = next.ticket;
  }
  await completeWork(f, current.id);
  assert.throws(() => f.engine.handoff(current.id, { executorId: 'terminal' }), { status: 409 });
});

test('E8 交接校验 completed、executor、policy、可用性与只读输入并保持审计脱敏', async t => {
  const secret = 'E8_SECRET_PROMPT_AND_EXECUTOR_INPUT';
  const f = fixture(t, {
    executorFactory: analysis => createExecutorRegistry([
      { ...analysis, id: 'terminal', name: '受控终端', kind: 'terminal', available: true, validateInput: validateTerminalInput },
      {
        id: 'codex', name: '只读 Codex', kind: 'cli', available: true,
        validateInput: input => input,
        start() { return null; }, get() { return null; }
      },
      {
        id: 'browser', name: '受控浏览器', kind: 'tool', available: false,
        validateInput: input => input,
        start() { return null; }, get() { return null; }
      }
    ])
  });
  const source = f.engine.command({ text: '待交接源', executorInput: { program: 'pwd', args: [] } });
  assert.throws(() => f.engine.handoff(source.id, { executorId: 'terminal' }), { status: 409 });
  await completeWork(f, source.id);

  assert.throws(() => f.engine.handoff(source.id, { executorId: 'missing' }), { status: 400 });
  assert.throws(
    () => f.engine.handoff(source.id, { executorId: 'codex', executorInput: { prompt: secret } }),
    { status: 403 }
  );
  assert.throws(
    () => f.engine.handoff(source.id, { executorId: 'terminal', executorInput: { program: 'git', args: ['status;whoami'] } }),
    { status: 400 }
  );
  assert.throws(() => f.engine.handoff(source.id, { executorId: 'browser' }), { status: 400 });
  assert.equal(f.engine.detail(source.id).ticket.handoffChildId, null);

  const title = '交接标题'.repeat(30);
  const created = f.engine.handoff(source.id, {
    executorId: 'terminal',
    text: title,
    executorInput: { program: 'git', args: ['status'] }
  });
  assert.equal(created.created, true);
  assert.equal(created.ticket.title.length, 100);
  assert.equal(created.ticket.stage, 'approval');
  assert.equal(created.ticket.handoffDepth, 1);
  assert.equal(created.ticket.handoffSummary, f.engine.detail(source.id).ticket.summary);
  assert.doesNotMatch(JSON.stringify(created.ticket), /executorInput|"command":/);
  assert.deepEqual(f.store.get('work-control', created.ticket.id).executorInput, { program: 'git', args: ['status'] });

  const audits = f.store.list('work-audit').filter(row => row.action === 'handoff');
  const denied = audits.find(row => row.executor === 'codex' && row.result === 'denied');
  assert.ok(denied);
  assert.doesNotMatch(JSON.stringify(audits), new RegExp(secret));
});

test('E8 父子工单按工作区隔离，其他工作区不可查看或交接', async t => {
  const owner = fixture(t);
  const other = fixture(t);
  const source = owner.engine.command({ text: '隔离源工单' });
  await completeWork(owner, source.id);
  const child = owner.engine.handoff(source.id, { executorId: 'terminal' }).ticket;

  assert.throws(() => other.engine.detail(source.id), { status: 404 });
  assert.throws(() => other.engine.detail(child.id), { status: 404 });
  assert.throws(() => other.engine.handoff(source.id, { executorId: 'terminal' }), { status: 404 });
  assert.deepEqual(other.engine.bootstrap().tickets, []);
});

test('E8 handoff action 首次返回 201，重复交接返回 200 和同一子工单', async t => {
  const dir = createTempDir('lagent-work-handoff-route-');
  const app = createApp({ dataDir: dir, cloud: true, workEnabled: true });
  t.after(() => { app.locals.close(); removeTempDir(dir); });
  const source = call(app, '/api/work/command', {
    body: { text: 'HTTP 交接源', executorId: 'terminal', executorInput: { program: 'pwd', args: [] } }
  }).ticket;
  // 默认策略直接执行，创建后不需要再点一次批准。
  await waitFor(() => call(app, '/api/work/tickets/:id', { params: { id: source.id } }).ticket.status === 'completed', 'HTTP 源工单未完成');

  const invoke = input => {
    let body;
    let status = 200;
    const response = {
      status(code) { status = code; return this; },
      json(value) { body = value; return this; },
      set() { return this; }, flushHeaders() {}, write() {}, end() {}
    };
    route(app, '/api/work/tickets/:id/actions')({ params: { id: source.id }, body: { action: 'handoff', input } }, response);
    return { status, body };
  };
  const first = invoke({ executorId: 'terminal', text: 'HTTP 子工单', executorInput: { program: 'pwd', args: [] } });
  const duplicate = invoke({ executorId: 'terminal', text: '不同标题也不重复创建', executorInput: { program: 'pwd', args: [] } });
  assert.equal(first.status, 201);
  assert.equal(first.body.ticket.parentTicketId, source.id);
  assert.equal(first.body.ticket.handoffDepth, 1);
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.ticket.id, first.body.ticket.id);
});

test('E9 多步计划一次创建、自动推进且不自动执行', async t => {
  const f = fixture(t);
  const plan = f.engine.plan({
    goal: '检查并修复',
    clientRequestId: 'plan-once',
    steps: [
      { executorId: 'terminal', text: '第一步检查' },
      { executorId: 'terminal', text: '第二步修复', dependsOn: [0] }
    ]
  });
  assert.equal(plan.totalSteps, 2);
  assert.equal(plan.currentStep, 0);
  assert.deepEqual(plan.steps.map(step => step.status), ['awaiting_review', 'waiting']);
  assert.equal(f.engine.plan({ goal: '检查并修复', clientRequestId: 'plan-once', steps: [{ executorId: 'terminal', text: 'A' }, { executorId: 'terminal', text: 'B' }] }).id, plan.id);
  assert.equal(f.engine.bootstrap().plans[0].id, plan.id);
  const [first, second] = plan.steps;
  assert.equal(f.engine.detail(first.ticketId).ticket.planStep, 0);
  assert.equal(f.engine.detail(second.ticketId).ticket.status, 'waiting');
  assert.throws(() => f.engine.action(second.ticketId, 'approve'), { status: 409 });
  assert.throws(() => f.engine.action(second.ticketId, 'stop'), { status: 409 });

  await completeWork(f, first.ticketId);
  const advanced = f.engine.getPlan(plan.id);
  assert.equal(advanced.status, 'active');
  assert.equal(advanced.currentStep, 1);
  assert.equal(advanced.steps[1].status, 'awaiting_review');
  assert.equal(f.engine.detail(second.ticketId).assignments.length, 0);

  await completeWork(f, second.ticketId);
  const done = f.engine.getPlan(plan.id);
  assert.equal(done.status, 'completed');
  assert.deepEqual(done.steps.map(step => step.status), ['completed', 'completed']);
});

test('E9 计划校验、取消与跨工作区隔离', async t => {
  const f = fixture(t);
  assert.throws(() => f.engine.plan({ goal: '一步', steps: [{ executorId: 'terminal', text: 'A' }] }), { status: 400 });
  assert.throws(() => f.engine.plan({ goal: '九步', steps: Array.from({ length: 9 }, (_, index) => ({ executorId: 'terminal', text: `步骤${index}` })) }), { status: 400 });
  assert.throws(() => f.engine.plan({ goal: '未知执行器', steps: [{ executorId: 'codex', text: 'A' }, { executorId: 'terminal', text: 'B' }] }), { status: 400 });
  assert.throws(() => f.engine.plan({ goal: '非法输入', steps: [{ executorId: 'terminal', text: 'A', executorInput: { prompt: '不允许' } }, { executorId: 'terminal', text: 'B' }] }), { status: 400 });
  const plan = f.engine.plan({ goal: '取消计划', steps: [{ executorId: 'terminal', text: '第一步' }, { executorId: 'terminal', text: '第二步' }] });
  const cancelled = f.engine.cancelPlan(plan.id);
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(cancelled.steps.map(step => step.status), ['cancelled', 'cancelled']);
  assert.equal(f.engine.getPlan(plan.id).status, 'cancelled');
  const other = fixture(t);
  assert.throws(() => other.engine.getPlan(plan.id), { status: 404 });
  assert.deepEqual(other.engine.bootstrap().plans, []);
});

test('E9 计划推进在重启后保持幂等', async t => {
  const f = fixture(t);
  const plan = f.engine.plan({ goal: '重启计划', steps: [{ executorId: 'terminal', text: '第一步' }, { executorId: 'terminal', text: '第二步', dependsOn: [0] }, { executorId: 'terminal', text: '第三步', dependsOn: [1] }] });
  await completeWork(f, plan.steps[0].ticketId);
  assert.equal(f.engine.getPlan(plan.id).currentStep, 1);
  const eventsBefore = f.events.length;
  f.restart();
  assert.equal(f.engine.getPlan(plan.id).currentStep, 1);
  assert.equal(f.engine.detail(plan.steps[1].ticketId).ticket.status, 'awaiting_review');
  assert.equal(f.events.filter(event => event.type === 'ticket' && event.payload?.id === plan.steps[1].ticketId).length, 1);
  assert.ok(f.events.length >= eventsBefore);
});

test('E9 计划路由创建、查询与取消', async t => {
  const dir = createTempDir('lagent-work-plan-route-');
  const app = createApp({ dataDir: dir, cloud: true, workEnabled: true, serveStatic: false });
  t.after(() => { app.locals.close(); removeTempDir(dir); });
  const created = call(app, '/api/work/plans', {
    body: { goal: '路由计划', clientRequestId: 'plan-route', autoRun: false, steps: [
      { executorId: 'terminal', text: '第一步', executorInput: { program: 'pwd', args: [] } },
      { executorId: 'terminal', text: '第二步', executorInput: { program: 'pwd', args: [] }, dependsOn: [0] }
    ] }
  }).plan;
  assert.equal(created.totalSteps, 2);
  assert.equal(created.steps[0].status, 'awaiting_review');
  assert.equal(created.steps[1].status, 'waiting');
  assert.equal(call(app, '/api/work/plans/:id', { params: { id: created.id } }).plan.id, created.id);
  const cancelled = call(app, '/api/work/plans/:id/cancel', { method: 'POST', params: { id: created.id }, body: {} }).plan;
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(cancelled.steps.map(step => step.status), ['cancelled', 'cancelled']);
});

test('E9 计划步骤失败后停止推进', async t => {
  const f = fixture(t);
  const plan = f.engine.plan({ goal: '失败计划', steps: [{ executorId: 'terminal', text: '第一步' }, { executorId: 'terminal', text: '第二步', dependsOn: [0] }] });
  const first = f.engine.detail(plan.steps[0].ticketId).ticket;
  f.engine.action(first.id, 'approve');
  await waitFor(() => f.engine.detail(first.id).ticket.status === 'working', '计划第一步未开始');
  const assignment = f.engine.detail(first.id).assignments[0];
  const task = f.store.get('task', assignment.sessionId);
  f.store.put('task', { ...task, status: 'failed', error: '模拟失败' });
  await waitFor(() => f.engine.detail(first.id).ticket.status === 'failed', '计划第一步未失败');
  const stopped = f.engine.getPlan(plan.id);
  assert.equal(stopped.status, 'failed');
  assert.equal(f.engine.detail(plan.steps[1].ticketId).ticket.status, 'blocked');
  assert.throws(() => f.engine.action(plan.steps[1].ticketId, 'approve'), { status: 409 });
});

test('E9 计划步骤因回合上限失败后自动续跑，整条计划不跟着作废', async t => {
  const f = fixture(t);
  const plan = f.engine.plan({ goal: '续跑计划', steps: [
    { executorId: 'terminal', text: '第一步' },
    { executorId: 'terminal', text: '第二步', dependsOn: [0] }
  ] });
  const first = plan.steps[0].ticketId;
  f.engine.action(first, 'approve');
  await waitFor(() => f.engine.detail(first).ticket.status === 'working', '第一步未开始');
  const assignment = f.engine.detail(first).assignments[0];
  const task = f.store.get('task', assignment.sessionId);
  f.store.put('task', { ...task, status: 'failed', error: 'Claude Code error_max_turns' });
  await waitFor(() => f.engine.detail(first).ticket.continuations === 1 && f.engine.detail(first).ticket.status === 'working', '没有自动续跑');
  assert.equal(f.engine.getPlan(plan.id).status, 'active');
  assert.equal(f.engine.detail(first).assignments.length, 2);
  assert.equal(f.engine.detail(first).ticket.continuations, 1);
  const secondTask = f.store.get('task', f.engine.detail(first).assignments[0].sessionId);
  f.store.put('task', { ...secondTask, status: 'completed', report: { id: 'report-resume', summary: '续跑完成' } });
  await waitFor(() => f.engine.detail(first).ticket.status === 'completed', '续跑后仍未完成');
  assert.equal(f.engine.getPlan(plan.id).status, 'active');
  assert.equal(f.engine.getPlan(plan.id).currentStep, 1);
  await completeWork(f, plan.steps[1].ticketId);
  assert.equal(f.engine.getPlan(plan.id).status, 'completed');
});

test('E10 规划建议经引擎校验且不创建工单', async t => {
  const calls = [];
  const f = fixture(t, { planner: async input => { calls.push(input); return { steps: [
    { executorId: 'terminal', text: '第一步检查', reason: '先核验' },
    { executorId: 'terminal', text: '第二步处理' }
  ] }; } });
  const suggestion = await f.engine.suggestPlan({ goal: '检查并处理', executors: ['terminal'] });
  assert.deepEqual(suggestion.steps.map(step => step.text), ['第一步检查', '第二步处理']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].goal, '检查并处理');
  assert.deepEqual(calls[0].executors, ['terminal']);
  assert.equal(f.engine.bootstrap().tickets.length, 0);
  assert.deepEqual(f.engine.bootstrap().plans, []);
  await assert.rejects(() => f.engine.suggestPlan({ goal: '', executors: ['terminal'] }), { status: 400 });
  await assert.rejects(() => f.engine.suggestPlan({ goal: '目标', executors: ['codex'] }), { status: 400 });
});

test('E10 前序步骤把完整报告传给后续步骤，而不是只传 300 字摘要', async t => {
  const f = fixture(t, { planner: async () => ({ steps: [
    { executorId: 'terminal', text: '先审查' },
    { executorId: 'terminal', text: '再实现', dependsOn: [0] }
  ] }) });
  const plan = f.engine.plan({ goal: '审查后实现', steps: [
    { executorId: 'terminal', text: '先审查' },
    { executorId: 'terminal', text: '再实现', dependsOn: [0] }
  ] });
  const first = plan.steps[0].ticketId;
  f.engine.action(first, 'approve');
  await waitFor(() => f.engine.detail(first).ticket.status === 'working', '第一步未开始');
  const task = f.store.get('task', f.engine.detail(first).assignments[0].sessionId);
  const longTail = '审查结论尾部：必须修复公告长尾筛选';
  f.store.put('task', { ...task, status: 'completed', report: { id: `report-${first}`, summary: `${'审查细节'.repeat(900)}\n${longTail}` } });
  await waitFor(() => f.engine.detail(first).ticket.status === 'completed', '第一步未完成');
  const artifact = readFileSync(join(tmpdir(), 'lagent-runs', plan.id, '01-terminal.md'), 'utf8');
  assert.match(artifact, /审查结论尾部/);
  assert.ok(artifact.length > 3000, '步骤产物不能只剩摘要开头');
  t.after(() => removeTempDir(join(tmpdir(), 'lagent-runs', plan.id)));
});

test('E10 窗口桥不可用时仍能生成规划建议', async t => {
  let calls = 0;
  const f = fixture(t, {
    windowBridge: { listWindows: async () => { throw Object.assign(new Error('窗口操作失败'), { status: 502, code: 'bridge_failed' }); } },
    planner: async () => { calls++; return { steps: [
      { executorId: 'terminal', text: '第一步检查' },
      { executorId: 'terminal', text: '第二步处理', dependsOn: [0] }
    ] }; }
  });
  const suggestion = await f.engine.suggestPlan({ goal: '检查并处理', executors: ['terminal'] });
  assert.equal(suggestion.steps.length, 2);
  assert.equal(calls, 1);
});

test('E10 规划输出非法或规划器缺失时拒绝', async t => {
  const bad = fixture(t, { planner: async () => ({ steps: [{ executorId: 'codex', text: '不允许' }, { executorId: 'terminal', text: '第二步' }] }) });
  await assert.rejects(() => bad.engine.suggestPlan({ goal: '目标', executors: ['terminal'] }), { status: 502 });
  const missing = fixture(t);
  await assert.rejects(() => missing.engine.suggestPlan({ goal: '目标', executors: ['terminal'] }), { status: 503 });
});

test('E10 规划建议路由只返回步骤且不创建工单', async t => {
  const dir = createTempDir('lagent-work-plan-suggest-');
  const app = createApp({ dataDir: dir, cloud: true, workEnabled: true, serveStatic: false, workPlanner: async () => ({ steps: [{ executorId: 'terminal', text: '查看目录' }, { executorId: 'terminal', text: '确认版本' }] }) });
  t.after(() => { app.locals.close(); removeTempDir(dir); });
  let output;
  const res = { status() { return this; }, json(value) { output = value; return this; }, set() { return this; }, flushHeaders() {}, write() {}, end() {} };
  await route(app, '/api/work/plans/suggest')({ body: { goal: '查看项目', executors: ['terminal'] } }, res);
  assert.deepEqual(output.steps.map(step => step.text), ['查看目录', '确认版本']);
  assert.deepEqual(call(app, '/api/work/bootstrap').tickets, []);
  assert.deepEqual(call(app, '/api/work/bootstrap').plans, []);
});

test('P1 多 Agent DAG 支持并行分支与独立分支继续', async t => {
  const f = fixture(t);
  const parallel = f.engine.plan({ goal: '并行检查', steps: [
    { executorId: 'terminal', text: '检查 A' },
    { executorId: 'terminal', text: '检查 B' }
  ] });
  assert.deepEqual(parallel.steps.map(step => step.status), ['awaiting_review', 'awaiting_review']);
  await completeWork(f, parallel.steps[0].ticketId);
  assert.equal(f.engine.getPlan(parallel.id).status, 'active');
  assert.equal(f.engine.detail(parallel.steps[1].ticketId).ticket.status, 'awaiting_review');
  await completeWork(f, parallel.steps[1].ticketId);
  assert.equal(f.engine.getPlan(parallel.id).status, 'completed');

  const branch = f.engine.plan({ goal: '分支失败', steps: [
    { executorId: 'terminal', text: '依赖根' },
    { executorId: 'terminal', text: '依赖子项', dependsOn: [0] },
    { executorId: 'terminal', text: '独立分支' }
  ] });
  const first = branch.steps[0].ticketId;
  f.engine.action(first, 'approve');
  await waitFor(() => f.engine.detail(first).ticket.status === 'working', 'DAG 根步骤未开始');
  const assignment = f.engine.detail(first).assignments[0];
  const task = f.store.get('task', assignment.sessionId);
  f.store.put('task', { ...task, status: 'failed', error: '模拟失败' });
  await waitFor(() => f.engine.detail(first).ticket.status === 'failed', 'DAG 根步骤未失败');
  const afterFailure = f.engine.getPlan(branch.id);
  assert.equal(afterFailure.status, 'active');
  assert.equal(afterFailure.steps[1].status, 'blocked');
  assert.equal(afterFailure.steps[2].status, 'awaiting_review');
  await completeWork(f, branch.steps[2].ticketId);
  const ended = f.engine.getPlan(branch.id);
  assert.equal(ended.status, 'partial', '有完成的独立分支时不能显示为全部失败');
  assert.equal(ended.steps[1].status, 'blocked');
});

test('P1 DAG 依赖校验拒绝前向、自依赖、重复与超过 3 项', async t => {
  const f = fixture(t);
  const step = (extra = {}) => ({ executorId: 'terminal', text: '步骤', ...extra });
  assert.throws(() => f.engine.plan({ goal: '前向依赖', steps: [step({ dependsOn: [1] }), step()] }), { status: 400 });
  assert.throws(() => f.engine.plan({ goal: '自依赖', steps: [step({ dependsOn: [0] }), step()] }), { status: 400 });
  assert.throws(() => f.engine.plan({ goal: '重复依赖', steps: [step(), step({ dependsOn: [0, 0] })] }), { status: 400 });
  assert.throws(() => f.engine.plan({ goal: '依赖过多', steps: [step(), step(), step(), step(), step({ dependsOn: [0, 1, 2, 3] })] }), { status: 400 });
});

test('P1 计划步骤 reject 后可 resume，失败计划可 retry 复活', async t => {
  const f = fixture(t);
  const rejected = f.engine.plan({ goal: '退回恢复', steps: [
    { executorId: 'terminal', text: '第一步' },
    { executorId: 'terminal', text: '第二步', dependsOn: [0] }
  ] });
  const first = rejected.steps[0].ticketId;
  f.engine.action(first, 'reject');
  assert.equal(f.engine.detail(first).ticket.status, 'waiting');
  f.engine.action(first, 'resume');
  assert.equal(f.engine.detail(first).ticket.status, 'awaiting_review');

  const failed = f.engine.plan({ goal: '失败重试', steps: [
    { executorId: 'terminal', text: '根步骤' },
    { executorId: 'terminal', text: '下游步骤', dependsOn: [0] }
  ] });
  const root = failed.steps[0].ticketId;
  f.engine.action(root, 'approve');
  await waitFor(() => f.engine.detail(root).ticket.status === 'working', '重试根步骤未开始');
  const assignment = f.engine.detail(root).assignments[0];
  const task = f.store.get('task', assignment.sessionId);
  f.store.put('task', { ...task, status: 'failed', error: '模拟失败' });
  await waitFor(() => f.engine.detail(root).ticket.status === 'failed', '重试根步骤未失败');
  assert.equal(f.engine.getPlan(failed.id).status, 'failed');
  f.engine.action(root, 'retry');
  await waitFor(() => f.engine.detail(root).ticket.status === 'working', '重试未重新开始');
  const retryAssignment = f.engine.detail(root).assignments[0];
  const retryTask = f.store.get('task', retryAssignment.sessionId);
  f.store.put('task', { ...retryTask, status: 'completed', report: { id: `retry-${root}`, summary: '重试完成' } });
  await waitFor(() => f.engine.detail(root).ticket.status === 'completed', '重试未完成');
  assert.equal(f.engine.getPlan(failed.id).status, 'active');
  assert.equal(f.engine.detail(failed.steps[1].ticketId).ticket.status, 'awaiting_review');
  await completeWork(f, failed.steps[1].ticketId);
  assert.equal(f.engine.getPlan(failed.id).status, 'completed');
});

test('CLI 完成摘要优先使用执行器报告正文，而不是通用「执行完成」', async t => {
  const dir = createTempDir('lagent-cli-summary-');
  const store = new Store(dir);
  const executor = {
    id: 'opencode', name: 'OpenCode', kind: 'cli', available: true, requiresDataset: false, capabilities: ['cli'],
    start(ticket, assignment) {
      const task = { id: assignment.id, status: 'running' };
      store.put('task', task);
      return task;
    },
    get: id => id && store.get('task', id),
    stop() {},
    resume() {}
  };
  const engine = createWorkEngine(store, createExecutorRegistry([executor]), () => {}, { env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' } });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  engine.updatePolicy({ requireApproval: false, allowedExecutors: ['opencode'] });
  const ticket = engine.command({ text: '只读评审', executorId: 'opencode' });
  if (engine.detail(ticket.id).ticket.status === 'awaiting_review') engine.action(ticket.id, 'approve');
  await waitFor(() => engine.detail(ticket.id).ticket.status === 'working', '未进入执行');
  const assignment = engine.detail(ticket.id).assignments[0];
  store.put('task', { ...store.get('task', assignment.sessionId), status: 'completed', report: { summary: '评审正文：发现 2 个问题' } });
  await waitFor(() => engine.detail(ticket.id).ticket.status === 'completed', '未完成');
  assert.equal(engine.detail(ticket.id).ticket.summary, '评审正文：发现 2 个问题');
});

test('策略并发变化会下发给执行器，恢复默认时也跟着回退', t => {
  const f = fixture(t);
  assert.equal(f.executor.concurrency.at(-1), 2, '引擎启动时按默认策略下发一次');
  f.engine.updatePolicy({ budgets: { maxConcurrent: 4 } });
  assert.equal(f.executor.concurrency.at(-1), 4);
  f.engine.resetProfile({});
  assert.equal(f.executor.concurrency.at(-1), 2, '恢复默认策略后并发回到 2');
});

test('并发满退回 waiting 的计划步骤会在名额释放后自动继续', async t => {
  const f = fixture(t);
  f.engine.updatePolicy({ requireApproval: false, budgets: { maxConcurrent: 1 } });
  const step = () => ({ executorId: 'terminal', text: '步骤' });
  const first = f.engine.plan({ goal: '先占住名额', steps: [step(), { ...step(), dependsOn: [0] }] });
  await waitFor(() => f.engine.detail(first.steps[0].ticketId).ticket.status === 'working', '第一个计划未开始');
  const second = f.engine.plan({ goal: '被并发挡住', steps: [step(), { ...step(), dependsOn: [0] }] });
  await waitFor(() => f.engine.detail(second.steps[0].ticketId).ticket.status === 'waiting', '第二个计划未退回等待');
  // 退回等待只能改状态，不能把原始指令弄丢；否则恢复时只剩空 prompt，永远起不来。
  assert.equal(f.store.get('work-control', second.steps[0].ticketId)?.command, '步骤');
  await completeWork(f, first.steps[0].ticketId);
  await completeWork(f, first.steps[1].ticketId);
  await waitFor(() => f.engine.detail(second.steps[0].ticketId).ticket.status === 'working', '名额释放后第二个计划仍未启动');
});

test('并发已满时自动执行的单工单保持排队，名额释放后自动启动', async t => {
  const f = fixture(t);
  f.engine.updatePolicy({ requireApproval: false, budgets: { maxConcurrent: 1 } });
  const first = f.engine.command({ text: '先占住名额' });
  assert.equal(first.status, 'working');
  const second = f.engine.command({ text: '被并发挡住的单工单' });
  assert.equal(second.status, 'queued');
  assert.match(second.summary, /排队中.*并发执行达到策略上限/);
  assert.deepEqual(f.engine.bootstrap().queue, { maxConcurrent: 1, running: 1, queued: 1, full: true });
  const assignment = f.engine.detail(first.id).assignments[0];
  f.store.put('task', { ...f.store.get('task', assignment.sessionId), status: 'completed', report: { summary: '完成' } });
  await waitFor(() => f.engine.detail(second.id).ticket.status === 'working', '名额释放后排队工单未自动启动');
  assert.equal(f.engine.detail(second.id).assignments.length, 1);
  assert.equal(f.store.get('work-control', second.id)?.command, '被并发挡住的单工单');
});

test('停止占用名额的工单后，排队中的单工单会自动接上', async t => {
  const f = fixture(t);
  f.engine.updatePolicy({ requireApproval: false, budgets: { maxConcurrent: 1 } });
  const first = f.engine.command({ text: '先占住名额' });
  const second = f.engine.command({ text: '排队等待的工单' });
  assert.equal(second.status, 'queued');
  f.engine.action(first.id, 'stop');
  await waitFor(() => f.engine.detail(second.id).ticket.status === 'working', '停止后排队工单未自动启动');
});

test('重启恢复会拉起遗留的排队工单，启动不了的写明原因', t => {
  const f = fixture(t);
  const stamp = new Date().toISOString();
  f.store.put('work-ticket', { id: 't-orphan-ok', status: 'queued', stage: 'launch', source: 'manual', executor: 'terminal', title: '正常排队任务', summary: '排队中', createdAt: stamp, updatedAt: stamp });
  f.store.put('work-ticket', { id: 't-orphan-bad', status: 'queued', stage: 'launch', source: 'manual', executor: 'ghost', title: '执行器已失效的排队任务', summary: '排队中', createdAt: stamp, updatedAt: stamp });
  const restarted = f.restart();
  assert.equal(restarted.detail('t-orphan-ok').ticket.status, 'working');
  const bad = restarted.detail('t-orphan-bad').ticket;
  assert.equal(bad.status, 'blocked');
  assert.match(bad.summary, /未能启动/);
});

test('P1 重试时可以补回合预算，避免大任务再次被 error_max_turns 截断', async t => {
  const f = fixture(t);
  const ticket = f.engine.command({ text: '长时间的实现任务' });
  f.engine.action(ticket.id, 'approve');
  assert.equal(f.startInputs[0].executorInput?.maxTurns, undefined, '首次执行不应凭空多出回合上限');
  const assignment = f.engine.detail(ticket.id).assignments[0];
  f.store.put('task', { ...f.store.get('task', assignment.sessionId), status: 'failed', error: 'error_max_turns' });
  await waitFor(() => f.engine.detail(ticket.id).ticket.status === 'failed', '工单未进入失败状态');
  f.engine.action(ticket.id, 'retry', { maxTurns: 120 });
  assert.equal(f.startInputs.at(-1).executorInput.maxTurns, 120);
  // 越界的回合数不写进执行输入，避免把非法值传给 CLI。
  const retryAssignment = f.engine.detail(ticket.id).assignments[0];
  f.store.put('task', { ...f.store.get('task', retryAssignment.sessionId), status: 'failed', error: 'error_max_turns' });
  await waitFor(() => f.engine.detail(ticket.id).ticket.status === 'failed', '重试后的工单未再次失败');
  f.engine.action(ticket.id, 'retry', { maxTurns: 121 });
  assert.equal(f.startInputs.at(-1).executorInput.maxTurns, 120);
});

test('P1 重启恢复活跃计划，补齐崩溃前未推进的下一步', async t => {
  const f = fixture(t);
  const plan = f.engine.plan({ goal: '崩溃恢复', steps: [
    { executorId: 'terminal', text: '已完成步骤' },
    { executorId: 'terminal', text: '待推进步骤', dependsOn: [0] }
  ] });
  const doneId = plan.steps[0].ticketId;
  const raw = f.store.get('work-ticket', doneId);
  f.store.put('work-ticket', { ...raw, status: 'completed', summary: '已提交但未推进' });
  assert.equal(f.engine.detail(plan.steps[1].ticketId).ticket.status, 'waiting');
  f.restart();
  assert.equal(f.engine.detail(doneId).ticket.status, 'completed');
  assert.equal(f.engine.detail(plan.steps[1].ticketId).ticket.status, 'awaiting_review');
  assert.equal(f.engine.getPlan(plan.id).currentStep, 1);
});

test('P1 重启后读取已持久化策略不因实体 id 字段崩溃', async t => {
  const f = fixture(t);
  f.engine.updatePolicy({ allowedExecutors: ['terminal'], budgets: { maxConcurrent: 1, maxCallsPerTicket: 3, maxRuntimeMs: 1000, maxTokensPerTicket: 1000 }, limits: { browserHosts: [], githubRepos: [] } });
  const restarted = f.restart();
  assert.deepEqual(restarted.policy().allowedExecutors, ['terminal']);
  assert.equal(restarted.policy().budgets.maxConcurrent, 1);
});

test('P2 窗口桥 API 列出、读取、发送并写脱敏审计', async t => {
  const dir = createTempDir('lagent-window-api-');
  const calls = [];
  const bridge = {
    listWindows: async () => [{ id: '42', handle: 42, pid: 7, process: 'Codex', title: 'Codex 窗口' }],
    readWindow: async handle => { calls.push(['read', handle]); return { text: '终端输出' }; },
    sendToWindow: async (handle, text, options) => { calls.push(['send', handle, text, options.submit]); return { ok: true, process: 'Codex', submitted: options.submit }; }
  };
  const app = createApp({ dataDir: dir, workEnabled: true, serveStatic: false, windowBridge: bridge });
  t.after(() => { app.locals.close(); removeTempDir(dir); });
  const invoke = async (path, req = {}) => {
    let output;
    const res = { status() { return this; }, json(value) { output = value; return this; }, set() { return this; }, flushHeaders() {}, write() {}, end() {} };
    await route(app, path)(req, res);
    return output;
  };
  assert.deepEqual((await invoke('/api/work/windows')).windows[0].process, 'Codex');
  assert.deepEqual(await invoke('/api/work/windows/:id/text', { params: { id: '42' } }), { text: '终端输出' });
  assert.deepEqual(await invoke('/api/work/windows/:id/send', { params: { id: '42' }, body: { text: '继续处理', submit: true } }), { ok: true, process: 'Codex', submitted: true });
  assert.deepEqual(calls, [['read', 42], ['send', 42, '继续处理', true]]);
  const audit = app.locals.store.list('work-audit').find(row => row.action === 'window/send');
  assert.ok(audit);
  assert.equal(JSON.stringify(audit).includes('继续处理'), false);
});

test('P4 自动计划创建后直接启动，并在完成后自动启动下一步', async t => {
  const f = fixture(t);
  const plan = f.engine.plan({ goal: '自动计划', autoRun: true, steps: [
    { executorId: 'terminal', text: '自动第一步' },
    { executorId: 'terminal', text: '自动第二步', dependsOn: [0] }
  ] });
  assert.equal(plan.autoRun, true);
  assert.equal(f.engine.detail(plan.steps[0].ticketId).ticket.status, 'working');
  assert.equal(f.engine.detail(plan.steps[0].ticketId).assignments.length, 1);
  assert.equal(f.engine.detail(plan.steps[1].ticketId).ticket.status, 'waiting');

  const first = f.engine.detail(plan.steps[0].ticketId);
  const task = f.store.get('task', first.assignments[0].sessionId);
  f.store.put('task', { ...task, status: 'completed', report: { id: `auto-${first.ticket.id}`, summary: '自动完成' } });
  await waitFor(() => f.engine.detail(plan.steps[1].ticketId).ticket.status === 'working', '自动第二步未启动');
  const second = f.engine.detail(plan.steps[1].ticketId);
  const secondTask = f.store.get('task', second.assignments[0].sessionId);
  f.store.put('task', { ...secondTask, status: 'completed', report: { id: `auto-${second.ticket.id}`, summary: '自动完成' } });
  await waitFor(() => f.engine.getPlan(plan.id).status === 'completed', '自动计划未完成');
});

test('计划里某一步失败后可以跳过，后面的步骤接着跑', async t => {
  const f = fixture(t);
  const plan = f.engine.plan({ goal: '跳过失败步骤', autoRun: true, steps: [
    { executorId: 'terminal', text: '会失败的第一步' },
    { executorId: 'terminal', text: '后面的第二步', dependsOn: [0] }
  ] });
  const first = f.engine.detail(plan.steps[0].ticketId);
  const task = f.store.get('task', first.assignments[0].sessionId);
  f.store.put('task', { ...task, status: 'failed', error: '外部 CLI 起不来' });
  await waitFor(() => f.engine.detail(plan.steps[0].ticketId).ticket.status === 'failed', '第一步没有失败');

  const skipped = f.engine.action(plan.steps[0].ticketId, 'skip', { reason: '外部 CLI 环境缺变量，先跳过' });
  assert.equal(skipped.status, 'completed');
  assert.match(skipped.summary, /跳过/);
  await waitFor(() => f.engine.detail(plan.steps[1].ticketId).ticket.status === 'working', '跳过之后第二步没启动');
  assert.equal(f.engine.getPlan(plan.id).status, 'active');
});

test('默认策略下计划一路执行，不需要逐步点批准', t => {
  const f = fixture(t);
  f.engine.updatePolicy({ requireApproval: false });
  assert.equal(f.engine.policy().requireApproval, false);
  const plan = f.engine.plan({ goal: '直接执行', steps: [
    { executorId: 'terminal', text: '第一步' },
    { executorId: 'terminal', text: '第二步', dependsOn: [0] }
  ] });
  assert.equal(plan.autoRun, true);
  assert.equal(f.engine.detail(plan.steps[0].ticketId).ticket.status, 'working');
  assert.deepEqual(f.engine.bootstrap().attention, []);
});
