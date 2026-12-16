import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createRoutineService } from './work/routines.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fixture(t, { requireApproval = false, notify = null, nodes = () => [] } = {}) {
  const dir = createTempDir('lagent-routines-');
  const store = new Store(join(dir, 'data'));
  const started = [];
  const cli = {
    id: 'codex', name: 'Codex', kind: 'cli', available: true, requiresDataset: false, capabilities: [],
    defaultInput: text => ({ prompt: text }), validateInput: input => input,
    start(ticket, assignment) {
      started.push(ticket.id);
      return { id: assignment.id, status: 'completed', report: { summary: 'done' }, artifacts: {} };
    },
    get: () => null
  };
  const engine = createWorkEngine(store, createExecutorRegistry([cli]), () => {}, {
    workspace: dir,
    policy: { allowedExecutors: ['codex'], requireApproval, budgets: { maxConcurrent: 2, maxCallsPerTicket: 12, maxRuntimeMs: 3600000, maxTokensPerTicket: 100000 } },
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' }
  });
  const project = engine.importProject({ path: dir, name: 'Routine 项目' }).project;
  let time = Date.parse('2026-11-14T08:00:00.000Z');
  const routines = createRoutineService({ store, engine, now: () => time, notify, nodes });
  t.after(() => { routines.stop(); engine.close(); store.close(); removeTempDir(dir); });
  return { dir, store, engine, project, routines, started, cli, advance: ms => { time += ms; }, advanceTo: ts => { time = ts; }, now: () => time };
}

test('Routine 默认创建待批准的建议工单，不自动执行', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: '每日检查', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '检查 {{project}} 的 {{date}} 状态', enabled: true, schedule: { kind: 'interval', intervalMs: 3600000 } });
  assert.equal(saved.routine.enabled, true);
  assert.ok(saved.routine.nextAt > f.now());
  const result = f.routines.runNow(saved.routine.id);
  assert.equal(result.text, '已创建建议工单');
  const ticket = result.tickets[0];
  assert.equal(ticket.status, 'awaiting_review');
  assert.equal(ticket.source, 'routine');
  assert.equal(ticket.routineId, saved.routine.id);
  const command = f.store.get('work-control', ticket.id).command;
  assert.match(command, /Routine 项目/);
  assert.match(command, /2026-11-14/);
  assert.equal(f.started.length, 0);
  assert.equal(f.routines.get(saved.routine.id).lastTicketId, ticket.id);
});

test('Routine auto 模式在策略允许时批准执行', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: '自动日报', projectId: f.project.id, executorId: 'codex', kind: 'daily-brief', mode: 'auto', enabled: true, schedule: { kind: 'manual' } });
  const result = f.routines.runNow(saved.routine.id);
  assert.equal(result.autoApproved, true);
  assert.equal(f.started.length, 1);
  assert.equal(f.engine.detail(result.tickets[0].id).ticket.status, 'completed');
});

test('Routine 每日计划只创建一次 nextAt，禁用后不调度', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: '每日九点', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '日报', enabled: true, schedule: { kind: 'daily', at: '09:00' } });
  assert.ok(saved.routine.nextAt > f.now());
  assert.ok(saved.routine.nextAt <= f.now() + 24 * 60 * 60 * 1000);
  const row = f.store.get('work-routine', saved.routine.id);
  f.store.put('work-routine', { ...row, nextAt: f.now() - 1 });
  const ticked = f.routines.tick();
  assert.equal(ticked.ran, 1);
  assert.ok(f.store.get('work-routine', saved.routine.id).nextAt > f.now());
  const disabled = f.routines.save({ id: saved.routine.id, enabled: false });
  assert.equal(disabled.routine.nextAt, null);
  assert.equal(f.routines.tick().ran, 0);
});

test('Routine Webhook 令牌只显示一次，错误令牌拒绝', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: 'Webhook 触发', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '处理触发', enabled: true, schedule: { kind: 'webhook' } });
  assert.ok(saved.webhookToken);
  assert.doesNotMatch(JSON.stringify(f.routines.list()), new RegExp(saved.webhookToken));
  assert.throws(() => f.routines.triggerWebhook('wrong-token', {}), { status: 401 });
  const triggered = f.routines.triggerWebhook(saved.webhookToken, { text: '来自 CI 的提醒' });
  assert.equal(triggered.tickets.length, 1);
  assert.match(f.store.get('work-control', triggered.tickets[0].id).command, /来自 CI 的提醒/);
  // 轮换后旧令牌失效。
  const rotated = f.routines.save({ id: saved.routine.id, rotateWebhook: true });
  assert.notEqual(rotated.webhookToken, saved.webhookToken);
  assert.throws(() => f.routines.triggerWebhook(saved.webhookToken, {}), { status: 401 });
});

test('停滞跟进只为超时工单创建建议', t => {
  const f = fixture(t);
  const chat = f.engine.createProjectChat(f.project.id, { executorId: 'codex' }).chat;
  const old = new Date(f.now() - 60 * 60 * 1000).toISOString();
  f.store.put('work-ticket', { id: 'stale-ticket', title: '卡住的恢复任务', status: 'working', executor: 'codex', projectChatId: chat.id, createdAt: old, updatedAt: old });
  f.store.put('work-control', { id: 'stale-ticket', command: '恢复', executor: 'codex', executorInput: {}, projectChatId: chat.id });
  const saved = f.routines.save({ name: '停滞跟进', projectId: f.project.id, executorId: 'codex', kind: 'stall-followup', stallMs: 30 * 60 * 1000, enabled: true, schedule: { kind: 'manual' } });
  const result = f.routines.runNow(saved.routine.id);
  assert.equal(result.tickets.length, 1);
  assert.match(result.tickets[0].title, /停滞跟进/);
  assert.match(result.tickets[0].attention.question, /疑似停滞/);
});

test('单条例行任务的项目失效不会中断整轮调度', t => {
  const f = fixture(t);
  const broken = f.routines.save({ name: '坏监控', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: 'x', enabled: true, schedule: { kind: 'file', path: 'a.txt' } });
  f.store.put('work-routine', { ...f.store.get('work-routine', broken.routine.id), projectId: 'missing-project', updatedAt: '2099-01-02T00:00:00.000Z' });
  const good = f.routines.save({ name: '好例程', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '检查', enabled: true, schedule: { kind: 'interval', intervalMs: 3600000 } });
  f.store.put('work-routine', { ...f.store.get('work-routine', good.routine.id), nextAt: f.now() - 1, updatedAt: '2099-01-01T00:00:00.000Z' });
  const ticked = f.routines.tick();
  assert.equal(ticked.ran, 1, '坏记录之后的例程仍要执行');
  assert.ok(f.routines.get(good.routine.id).lastRunAt);
  assert.match(f.store.get('work-routine', broken.routine.id).lastError, /不存在|项目/);
});

test('自动执行失败的原因会保留在例行任务上，而不是被清空', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: '自动失败', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '检查', mode: 'auto', enabled: true, schedule: { kind: 'manual' } });
  const original = f.engine.action;
  f.engine.action = () => { throw new Error('执行器不可用'); };
  try {
    const result = f.routines.runNow(saved.routine.id);
    assert.match(result.lastError, /自动执行失败/);
    assert.match(f.routines.get(saved.routine.id).lastError, /执行器不可用/);
  } finally {
    f.engine.action = original;
  }
});

test('cron 按 Asia/Shanghai 计算下一次并按计划落运行记录', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: '九点定时', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '早报', enabled: true, schedule: { kind: 'cron', expression: '0 9 * * *', tz: 'Asia/Shanghai' } });
  assert.equal(new Date(saved.routine.nextAt).toISOString(), '2026-11-15T01:00:00.000Z');
  f.advanceTo(Date.parse('2026-11-15T01:00:00.000Z'));
  assert.equal(f.routines.tick().ran, 1);
  const runs = f.store.list('routine-run').filter(run => run.routineId === saved.routine.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].scheduledFor, '2026-11-15T01:00:00.000Z');
  assert.equal(runs[0].status, 'completed');
  assert.equal(runs[0].ticketIds.length, 1);
});

test('同一 scheduledFor 重试只保留一条运行记录与一份交付物', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: '重试幂等', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '幂等检查', enabled: true, schedule: { kind: 'interval', intervalMs: 3600000 } });
  const slot = f.now() - 10 * 60 * 1000;
  f.store.put('work-routine', { ...f.store.get('work-routine', saved.routine.id), nextAt: slot });
  assert.equal(f.routines.tick().ran, 1);
  const runs = f.store.list('routine-run').filter(run => run.routineId === saved.routine.id);
  const tickets = f.store.list('work-ticket').filter(ticket => ticket.routineId === saved.routine.id);
  assert.equal(runs.length, 1);
  assert.equal(tickets.length, 1);
  // 模拟“记录已写、调度位置还没推进就重启”：同一个 scheduledFor 再跑一次不得重复。
  f.store.put('work-routine', { ...f.store.get('work-routine', saved.routine.id), nextAt: slot });
  assert.equal(f.routines.tick().ran, 0);
  assert.equal(f.store.list('routine-run').filter(run => run.routineId === saved.routine.id).length, 1);
  assert.equal(f.store.list('work-ticket').filter(ticket => ticket.routineId === saved.routine.id).length, 1);
});

test('服务重启后补跑一次到期任务，下一次不重复', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: '重启恢复', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '恢复检查', enabled: true, schedule: { kind: 'interval', intervalMs: 3600000 } });
  f.routines.stop();
  const slot = f.now() - 5 * 60 * 1000;
  f.store.put('work-routine', { ...f.store.get('work-routine', saved.routine.id), nextAt: slot });
  const restarted = createRoutineService({ store: f.store, engine: f.engine, now: f.now });
  t.after(() => restarted.stop());
  assert.equal(restarted.tick().ran, 1);
  assert.equal(restarted.tick().ran, 0);
  assert.equal(f.store.list('routine-run').filter(run => run.routineId === saved.routine.id).length, 1);
});

test('每日运行上限超限时不启动，并记录跳过原因', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: '每日一次', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '预算', enabled: true, schedule: { kind: 'manual' }, budget: { maxRunsPerDay: 1 } });
  f.routines.runNow(saved.routine.id);
  f.advance(1000);
  const second = f.routines.runNow(saved.routine.id);
  assert.equal(second.tickets.length, 0);
  assert.match(second.run.reason, /上限/);
  const runs = f.routines.history(saved.routine.id);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].status, 'skipped');
});

test('misfire skip 不补跑，catchup-n 只补指定条数', t => {
  const f = fixture(t);
  const skipped = f.routines.save({ name: '日报跳过', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '日报', enabled: true, schedule: { kind: 'interval', intervalMs: 3600000, misfire: 'skip' } });
  f.store.put('work-routine', { ...f.store.get('work-routine', skipped.routine.id), nextAt: f.now() - 5 * 60 * 60 * 1000 });
  assert.equal(f.routines.tick().ran, 1);
  const skipRuns = f.routines.history(skipped.routine.id);
  assert.equal(skipRuns.length, 1);
  assert.equal(skipRuns[0].status, 'skipped');
  assert.match(skipRuns[0].reason, /misfire/);

  const catchup = f.routines.save({ name: '补跑两次', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '补跑', enabled: true, schedule: { kind: 'interval', intervalMs: 3600000, misfire: { mode: 'catchup-n', count: 2 } } });
  f.store.put('work-routine', { ...f.store.get('work-routine', catchup.routine.id), nextAt: f.now() - 3 * 60 * 60 * 1000 - 60000 });
  assert.equal(f.routines.tick().ran, 2);
  assert.equal(f.routines.history(catchup.routine.id).length, 2);
});

test('连续失败 3 次自动暂停', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: '连续失败', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '失败', enabled: true, schedule: { kind: 'manual' } });
  const original = f.engine.createSuggestion;
  f.engine.createSuggestion = () => { throw new Error('执行器不可用'); };
  try {
    for (let index = 0; index < 3; index++) {
      assert.throws(() => f.routines.runNow(saved.routine.id), /执行器不可用/);
      f.advance(1000);
    }
  } finally {
    f.engine.createSuggestion = original;
  }
  const row = f.routines.get(saved.routine.id);
  assert.equal(row.enabled, false);
  assert.equal(row.failures, 3);
  assert.match(row.lastError, /自动暂停/);
});

test('单条例行任务串行，重入直接拒绝', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: '串行', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '串行检查', enabled: true, schedule: { kind: 'manual' } });
  const original = f.engine.createSuggestion;
  let reentry = null;
  f.engine.createSuggestion = input => {
    try { f.routines.runNow(saved.routine.id); } catch (error) { reentry = error; }
    return original(input);
  };
  try {
    f.routines.runNow(saved.routine.id);
  } finally {
    f.engine.createSuggestion = original;
  }
  assert.equal(reentry?.status, 409);
});

test('运行历史保留 90 天，tick 时清理旧记录', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: '历史', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '历史检查', enabled: false, schedule: { kind: 'manual' } });
  const old = new Date(f.now() - 120 * 24 * 60 * 60 * 1000).toISOString();
  const recent = new Date(f.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
  f.store.put('routine-run', { id: 'old-run', routineId: saved.routine.id, scheduledFor: old, status: 'completed', idempotencyKey: `${saved.routine.id}:${old}`, createdAt: old });
  f.store.put('routine-run', { id: 'recent-run', routineId: saved.routine.id, scheduledFor: recent, status: 'completed', idempotencyKey: `${saved.routine.id}:${recent}`, createdAt: recent });
  f.routines.tick();
  assert.equal(f.store.get('routine-run', 'old-run'), null);
  assert.ok(f.store.get('routine-run', 'recent-run'));
});

test('待审批建议触发 IM 通知事件', async t => {
  const events = [];
  const f = fixture(t, { notify: event => { events.push(event); } });
  const saved = f.routines.save({ name: '通知', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '通知检查', enabled: true, schedule: { kind: 'manual' } });
  f.routines.runNow(saved.routine.id);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(events.some(event => event.type === 'routine' && event.payload?.status === 'awaiting_review'));
});

test('目标节点离线时等待，上线后补跑一次且不重复建工单', t => {
  let nodeList = [];
  const f = fixture(t, { nodes: () => nodeList });
  const project = f.engine.importProject({ nodeId: 'node-remote-1', path: 'D:/remote/work', name: '远程项目' }).project;
  f.cli.nodeId = 'node-remote-1';
  const saved = f.routines.save({ name: '远程巡检', projectId: project.id, executorId: 'codex', kind: 'task', promptTemplate: '检查', enabled: true, schedule: { kind: 'interval', intervalMs: 3600000 } });
  f.store.put('work-routine', { ...f.store.get('work-routine', saved.routine.id), nextAt: f.now() - 60000 });
  assert.equal(f.routines.tick().ran, 1);
  let runs = f.routines.history(saved.routine.id);
  assert.equal(runs[0].status, 'waiting_node');
  assert.equal(f.store.list('work-ticket').filter(ticket => ticket.routineId === saved.routine.id).length, 0);

  nodeList = [{ nodeId: 'node-remote-1', agents: [{ id: 'codex', executorId: 'codex', workspaceProfiles: ['code'] }] }];
  assert.equal(f.routines.tick().ran, 1);
  runs = f.routines.history(saved.routine.id);
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, 'completed', runs[0].error);
  assert.equal(f.store.list('work-ticket').filter(ticket => ticket.routineId === saved.routine.id).length, 1);
});

test('等待节点超过 2 小时标 skipped 并通知', async t => {
  const events = [];
  const f = fixture(t, { notify: event => { events.push(event); }, nodes: () => [] });
  const project = f.engine.importProject({ nodeId: 'node-gone', path: 'D:/remote/gone', name: '离线项目' }).project;
  f.cli.nodeId = 'node-gone';
  const saved = f.routines.save({ name: '离线等待', projectId: project.id, executorId: 'codex', kind: 'task', promptTemplate: '检查', enabled: true, schedule: { kind: 'interval', intervalMs: 3600000 } });
  f.store.put('work-routine', { ...f.store.get('work-routine', saved.routine.id), nextAt: f.now() - 60000 });
  f.routines.tick();
  f.advance(2 * 60 * 60 * 1000 + 1000);
  f.routines.tick();
  const runs = f.routines.history(saved.routine.id);
  assert.equal(runs[0].status, 'skipped');
  assert.match(runs[0].reason, /2 小时/);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(events.some(event => /跳过/.test(event.payload?.title || '')));
});

test('节点未声明 office 时不接办公任务', t => {
  const f = fixture(t, { nodes: () => [{ nodeId: 'node-code-only', agents: [{ id: 'codex', executorId: 'codex', workspaceProfiles: ['code'] }] }] });
  const project = f.engine.importProject({ nodeId: 'node-code-only', path: 'D:/remote/office', name: '办公项目', workspaceProfile: 'office' }).project;
  f.cli.nodeId = 'node-code-only';
  const saved = f.routines.save({ name: '办公定时', projectId: project.id, executorId: 'codex', kind: 'task', promptTemplate: '整理周报', enabled: true, schedule: { kind: 'interval', intervalMs: 3600000 } });
  f.store.put('work-routine', { ...f.store.get('work-routine', saved.routine.id), nextAt: f.now() - 60000 });
  f.routines.tick();
  const runs = f.routines.history(saved.routine.id);
  assert.equal(runs[0].status, 'skipped');
  assert.match(runs[0].reason, /办公/);
  assert.equal(f.store.list('work-ticket').filter(ticket => ticket.routineId === saved.routine.id).length, 0);
});

test('Routine 校验间隔与必填字段', t => {
  const f = fixture(t);
  assert.throws(() => f.routines.save({ name: 'x', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: 'x', schedule: { kind: 'interval', intervalMs: 1000 } }), { status: 400 });
  assert.throws(() => f.routines.save({ name: 'x', projectId: f.project.id, executorId: 'codex', kind: 'task', schedule: { kind: 'manual' } }), { status: 400 });
});

test('固定日期按北京时间触发一次后自动停用', t => {
  const f = fixture(t);
  const saved = f.routines.save({ name: '单次触发', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '到点检查', enabled: true, schedule: { kind: 'date', at: '2026-11-15T09:30', tz: 'America/New_York' } });
  assert.equal(saved.routine.schedule.tz, 'Asia/Shanghai');
  assert.equal(new Date(saved.routine.nextAt).toISOString(), '2026-11-15T01:30:00.000Z');
  f.advanceTo(Date.parse('2026-11-15T01:30:00.000Z'));
  assert.equal(f.routines.tick().ran, 1);
  const routine = f.routines.get(saved.routine.id);
  assert.equal(routine.enabled, false);
  assert.equal(routine.nextAt, null);
  assert.ok(routine.lastTicketId);
  assert.equal(f.routines.tick().ran, 0);
  assert.throws(() => f.routines.save({ name: '过期', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: 'x', enabled: true, schedule: { kind: 'date', at: '2026-11-15T09:30' } }), { status: 400 });
});

test('文件与 Git 触发只在变化时创建一次建议', t => {
  const f = fixture(t);
  writeFileSync(join(f.dir, 'notes.md'), 'v1');
  const fileRoutine = f.routines.save({ name: '文件变化', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '处理文件变化', enabled: true, schedule: { kind: 'file', path: 'notes.md' } });
  assert.equal(fileRoutine.routine.nextAt, null);
  assert.equal(f.routines.tick().ran, 0);
  writeFileSync(join(f.dir, 'notes.md'), 'v2-changed');
  assert.equal(f.routines.tick().ran, 1);
  assert.equal(f.routines.tick().ran, 0);
  const tickets = f.store.list('work-ticket').filter(ticket => ticket.routineId === fileRoutine.routine.id);
  assert.equal(tickets.length, 1);
  assert.match(f.store.get('work-control', tickets[0].id).command, /处理文件变化/);
  // 敏感路径不能被监视；Git 触发在非仓库项目里保持静默。
  assert.throws(() => f.routines.save({ name: '禁', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: 'x', schedule: { kind: 'file', path: '../outside' } }), { status: 400 });
  assert.throws(() => f.routines.save({ name: '禁', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: 'x', schedule: { kind: 'file', path: '.env.local' } }), { status: 403 });
  const gitRoutine = f.routines.save({ name: 'Git 变化', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '处理提交', enabled: true, schedule: { kind: 'git' } });
  assert.equal(gitRoutine.routine.nextAt, null);
  assert.equal(f.routines.tick().ran, 0);
});

test('文件触发支持防抖：变化后等窗口结束只触发一次', t => {
  const f = fixture(t);
  writeFileSync(join(f.dir, 'report.md'), 'v1');
  const saved = f.routines.save({ name: '防抖监控', projectId: f.project.id, executorId: 'codex', kind: 'task', promptTemplate: '处理报表', enabled: true, schedule: { kind: 'file', path: 'report.md', debounceMs: 5000 } });
  assert.equal(f.routines.tick().ran, 0, '初始签名不触发');
  writeFileSync(join(f.dir, 'report.md'), 'v2-longer');
  assert.equal(f.routines.tick().ran, 0, '窗口内先记待处理');
  f.advance(6000);
  assert.equal(f.routines.tick().ran, 1);
  assert.equal(f.routines.tick().ran, 0, '同一签名不再重复触发');
  const tickets = f.store.list('work-ticket').filter(ticket => ticket.routineId === saved.routine.id);
  assert.equal(tickets.length, 1);
});
