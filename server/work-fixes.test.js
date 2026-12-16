import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createTempDir, removeTempDir } from './test-temp.js';

async function waitFor(predicate, message = '等待条件超时', timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail(message);
}

function fakeCli(store, { onStart } = {}) {
  const live = new Set();
  return {
    id: 'codex', name: 'Codex CLI', kind: 'cli', available: true, capabilities: ['cli'],
    validateInput: value => value,
    start(ticket, assignment) {
      if (onStart) return onStart(ticket, assignment);
      live.add(assignment.id);
      const task = { id: assignment.id, ticketId: ticket.id, status: 'running', executionStarted: true };
      store.put('task', task);
      return task;
    },
    get: id => store.get('task', id),
    resume(task) {
      if (task?.status === 'running' && !live.has(task.id)) {
        store.put('task', { ...task, status: 'failed', error: '服务已重启，CLI 任务已中断', endedAt: new Date().toISOString() });
      }
    },
    stop() {}
  };
}

function engineFor(store, executor, options = {}) {
  return createWorkEngine(store, createExecutorRegistry([executor]), () => {}, {
    workspace: options.workspace || createTempDir('lagent-fix-ws-'),
    autoContinue: options.autoContinue === true,
    policy: { allowedExecutors: [executor.id], requireApproval: options.requireApproval === true, permission: 'workspace' },
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' },
    ...(options.outboxEnabled ? { outboxEnabled: true, outboxPollMs: 10 } : {})
  });
}

test('CLI 报告摘要保留执行器完整正文，不被 300 字截断', async t => {
  const dir = createTempDir('lagent-cli-report-');
  const store = new Store(dir);
  const engine = engineFor(store, fakeCli(store), { workspace: dir });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const ticket = engine.command({ text: '评审代码', executorId: 'codex' });
  if (engine.detail(ticket.id).ticket.status === 'awaiting_review') engine.action(ticket.id, 'approve');
  await waitFor(() => engine.detail(ticket.id).ticket.status === 'working', 'CLI 未进入执行');
  const assignment = engine.detail(ticket.id).assignments[0];
  const longSummary = `CLI 评审意见：${'详细问题与修复建议。'.repeat(80)}END`;
  store.put('task', { ...store.get('task', assignment.sessionId), status: 'completed', artifacts: { cli: { summary: longSummary } } });
  await waitFor(() => engine.detail(ticket.id).ticket.status === 'completed', 'CLI 未完成');
  const detail = engine.detail(ticket.id);
  const report = detail.reports.find(item => item.kind === 'ready');
  assert.equal(report.summary, longSummary.slice(0, 4000));
  assert.ok(report.summary.length > 300, '报告摘要不能只剩 300 字');
  assert.match(report.summary, /END$/);
});

test('项目里的可写 CLI 计划步骤使用可写文案，只读会话才显示只读', async t => {
  const dir = createTempDir('lagent-writable-copy-');
  const projectDir = join(dir, 'project');
  mkdirSync(projectDir, { recursive: true });
  const store = new Store(dir);
  const engine = engineFor(store, fakeCli(store), { workspace: projectDir, requireApproval: true });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const project = engine.importProject({ path: projectDir, name: '文案项目' }).project;
  const writableChat = engine.createProjectChat(project.id, { executorId: 'codex', title: '可写会话' }).chat;
  const writablePlan = engine.plan({ goal: '改代码', projectId: project.id, projectChatId: writableChat.id, autoRun: false, steps: [
    { executorId: 'codex', text: '实现功能' },
    { executorId: 'codex', text: '复核改动', dependsOn: [0] }
  ] });
  const writableTicket = engine.detail(writablePlan.steps[0].ticketId).ticket;
  assert.match(writableTicket.attention.question, /读取并修改项目文件/);
  const writableCommand = engine.command({ text: '改导出按钮', executorId: 'codex', projectChatId: writableChat.id });
  assert.match(writableCommand.summary, /请确认 CLI 任务后批准执行/);

  const raw = store.get('work-project-chat', writableChat.id);
  store.put('work-project-chat', { ...raw, permission: 'read' });
  const readonlyPlan = engine.plan({ goal: '只看代码', projectId: project.id, projectChatId: writableChat.id, autoRun: false, steps: [
    { executorId: 'codex', text: '检查实现' },
    { executorId: 'codex', text: '复核检查', dependsOn: [0] }
  ] });
  const readonlyTicket = engine.detail(readonlyPlan.steps[0].ticketId).ticket;
  assert.match(readonlyTicket.attention.question, /只读 CLI 任务/);
  const readonlyCommand = engine.command({ text: '检查导出按钮', executorId: 'codex', projectChatId: writableChat.id });
  assert.match(readonlyCommand.summary, /请确认只读 CLI 任务后批准执行/);
});

test('交叉验收等所有并行协作方结束，验收失败不自动重试且汇总如实收尾', async t => {
  const dir = createTempDir('lagent-verify-gate-');
  const store = new Store(dir);
  const startCounts = new Map();
  const executor = {
    id: 'terminal', name: '测试执行器', kind: 'tool', available: true, capabilities: ['commands'], validateInput: value => value,
    start(ticket, assignment) {
      const key = ticket.planStep;
      startCounts.set(key, (startCounts.get(key) || 0) + 1);
      if (String(ticket.command || '').includes('慢任务')) {
        const task = { id: assignment.id, ticketId: ticket.id, status: 'running' };
        store.put('task', task);
        return task;
      }
      return { id: assignment.id, status: 'completed', report: { summary: 'done' }, artifacts: { terminal: { command: 'pwd', exitCode: 0 } } };
    },
    get: id => store.get('task', id),
    resume() {},
    stop() {}
  };
  writeFileSync(join(dir, 'slow-fail.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('slow fail', async () => { await new Promise(resolve => setTimeout(resolve, 250)); assert.equal(1, 2); });\n", 'utf8');
  const engine = createWorkEngine(store, createExecutorRegistry([executor]), () => {}, { workspace: dir, policy: { allowedExecutors: ['terminal'], requireApproval: false }, autoContinue: false });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const plan = engine.plan({
    goal: '并行双工 + 交叉验收',
    autoRun: true,
    steps: [
      { executorId: 'terminal', text: '快任务', role: 'step' },
      { executorId: 'terminal', text: '慢任务', role: 'step' },
      { executorId: 'terminal', text: '交叉验收', role: 'verify', dependsOn: [0], verify: { command: 'node --test slow-fail.test.mjs' } },
      { executorId: 'terminal', text: '汇总', role: 'synthesis', dependsOn: [2] }
    ]
  });
  const [fast, slow, verify, synthesis] = plan.steps.map(step => step.ticketId);
  await waitFor(() => engine.detail(fast).ticket.status === 'completed' && engine.detail(slow).ticket.status === 'working', '快任务完成/慢任务启动状态不对');
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(engine.detail(verify).ticket.status, 'waiting', '慢任务未结束前不能启动交叉验收');
  assert.equal(engine.detail(synthesis).ticket.status, 'waiting', '验收未结束前不能启动汇总');

  const slowAssignment = engine.detail(slow).assignments[0];
  store.put('task', { ...store.get('task', slowAssignment.sessionId), status: 'completed', report: { summary: '慢任务完成' }, artifacts: { terminal: { command: 'pwd', exitCode: 0 } } });
  await waitFor(() => engine.detail(verify).ticket.status === 'completed', '所有协作方结束后应启动交叉验收');
  assert.equal(engine.detail(verify).ticket.acceptance, null, '验收命令还在运行');
  assert.equal(engine.getPlan(plan.id).status, 'active', '验收进行中时计划不能提前结束');
  assert.equal(engine.detail(synthesis).ticket.status, 'waiting', '验收结果未出前汇总应继续等待');

  await waitFor(() => engine.detail(verify).ticket.acceptance?.status === 'failed', '验收失败结果未写回');
  await waitFor(() => engine.detail(synthesis).ticket.status === 'completed', '验收失败后汇总应按部分完成收尾');
  await new Promise(resolve => setTimeout(resolve, 300));
  const verifyDetail = engine.detail(verify).ticket;
  assert.equal(verifyDetail.status, 'blocked');
  assert.equal(verifyDetail.recoveries || 0, 0, '验收失败的步骤不能被 blockedRecovery 反复复活');
  assert.equal(startCounts.get(2), 1, '交叉验收步骤只执行一次');
  assert.equal(engine.getPlan(plan.id).status, 'partial');
});

test('outbox 模式下服务重启会把僵尸 working 任务结算为中断失败并推进计划', async t => {
  const dir = createTempDir('lagent-restart-recover-');
  const store = new Store(dir);
  const first = engineFor(store, fakeCli(store), { workspace: dir, outboxEnabled: true });
  const plan = first.plan({ goal: '重启恢复计划', autoRun: true, steps: [
    { executorId: 'codex', text: '第一段', role: 'step' },
    { executorId: 'codex', text: '第二段', role: 'step', dependsOn: [0] }
  ] });
  const firstTicket = plan.steps[0].ticketId;
  await waitFor(() => first.detail(firstTicket).ticket.status === 'working', '第一步未进入执行');
  assert.equal(first.getPlan(plan.id).steps[1].status, 'waiting');
  first.close();

  const second = engineFor(store, fakeCli(store), { workspace: dir, outboxEnabled: true });
  t.after(() => { second.close(); store.close(); removeTempDir(dir); });
  second.recover();
  const detail = second.detail(firstTicket);
  assert.equal(detail.ticket.status, 'failed');
  assert.match(detail.ticket.summary, /重启|中断/);
  assert.equal(detail.assignments[0].status, 'failed');
  assert.equal(second.detail(plan.steps[1].ticketId).ticket.status, 'blocked');
  assert.equal(second.getPlan(plan.id).status, 'failed');
  assert.equal(store.list('work-ticket').filter(ticket => ticket.status === 'working').length, 0, '重启后不能留下僵尸 working 工单');
});

test('交叉验收中断自动续跑期间，汇总步骤保持等待不提前执行', async t => {
  const dir = createTempDir('lagent-verify-continue-');
  const store = new Store(dir);
  const starts = { step: 0, verify: 0, synthesis: 0 };
  const executor = {
    id: 'terminal', name: '测试执行器', kind: 'tool', available: true, capabilities: ['commands'], validateInput: value => value,
    start(ticket, assignment) {
      const role = ticket.role || 'step';
      starts[role] = (starts[role] || 0) + 1;
      if (role === 'verify' && starts.verify === 1) {
        return { id: assignment.id, ticketId: ticket.id, status: 'failed', error: '服务已重启，上次任务已中断' };
      }
      if (role === 'verify') {
        const task = { id: assignment.id, ticketId: ticket.id, status: 'running' };
        store.put('task', task);
        return task;
      }
      return { id: assignment.id, ticketId: ticket.id, status: 'completed', report: { summary: 'done' }, artifacts: { terminal: { command: 'pwd', exitCode: 0 } } };
    },
    get: id => store.get('task', id),
    resume() {},
    stop() {}
  };
  const engine = createWorkEngine(store, createExecutorRegistry([executor]), () => {}, {
    workspace: dir,
    autoContinue: true,
    policy: { allowedExecutors: ['terminal'], requireApproval: false }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const plan = engine.plan({
    goal: '验收中断续跑',
    autoRun: true,
    steps: [
      { executorId: 'terminal', text: '协作执行', role: 'step' },
      { executorId: 'terminal', text: '交叉验收', role: 'verify', dependsOn: [0] },
      { executorId: 'terminal', text: '汇总', role: 'synthesis', dependsOn: [1] }
    ]
  });
  const [worker, verify, synthesis] = plan.steps.map(step => step.ticketId);
  await waitFor(() => engine.detail(worker).ticket.status === 'completed', '协作步骤未完成');
  await waitFor(() => engine.detail(verify).ticket.continuations === 1 && engine.detail(verify).ticket.status === 'working', '验收未进入自动续跑');
  assert.equal(starts.synthesis, 0, '验收续跑期间汇总不能提前启动');
  assert.equal(engine.detail(synthesis).ticket.status, 'waiting', '汇总应继续等待验收结果');
  const retryAssignment = engine.detail(verify).assignments.find(item => item.status === 'working');
  store.put('task', { ...store.get('task', retryAssignment.sessionId), status: 'completed', report: { summary: '复核通过' }, artifacts: { terminal: { command: 'pwd', exitCode: 0 } } });
  await waitFor(() => engine.detail(synthesis).ticket.status === 'completed', '验收续跑完成后应继续汇总');
  assert.equal(starts.synthesis, 1);
  assert.equal(engine.getPlan(plan.id).status, 'completed');
});
