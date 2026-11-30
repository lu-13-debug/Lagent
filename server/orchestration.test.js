import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createOrchestrationService } from './work/orchestration.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-orch-'));
  const store = new Store(dir);
  let time = Date.parse('2026-11-28T10:00:00.000Z');
  const events = [];
  const orch = createOrchestrationService(store, {
    publish: event => events.push(event),
    now: () => time,
    clock: () => new Date(time).toISOString(),
    unverifiableMs: 60_000
  });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { orch, events, store, advance: ms => { time += ms; } };
}

const done = (orch, dispatchId, outcome = 'succeeded', extra = {}) => orch.workerDone(dispatchId, {
  outcome, exitCode: outcome === 'succeeded' ? 0 : 1, summary: outcome === 'succeeded' ? '完成' : '失败', ...extra
});

test('重试后旧尝试迟到的 worker_done 不会结算新尝试', t => {
  const { orch, advance } = fixture(t);
  const task = orch.createTask({ runId: 'r1', title: '修复导出' });
  const first = orch.dispatch(task.id);
  orch.workerMessage(first.id, { kind: 'status', status: 'live' });
  assert.equal(done(orch, first.id, 'failed').task.status, 'failed');

  const retry = orch.dispatch(task.id);
  assert.notEqual(retry.id, first.id);
  advance(5_000);
  const late = done(orch, first.id, 'succeeded');
  assert.equal(late.stale, true, '旧尝试的完成回报只记录');
  assert.equal(late.task.status, 'dispatched', '新尝试仍在执行');
  assert.equal(late.task.currentDispatchId, retry.id);

  const current = done(orch, retry.id, 'succeeded');
  assert.equal(current.stale, undefined);
  assert.equal(current.task.status, 'completed');
  // 已完成任务的重复回报也不改写状态。
  assert.equal(done(orch, retry.id, 'failed').stale, true);
  assert.equal(orch.workers('r1').tasks[0].status, 'completed');
});

test('worker 提问进入收件箱，回答后清除待回答；心跳刷新活动时间', t => {
  const { orch, events, advance } = fixture(t);
  const task = orch.createTask({ runId: 'r1', title: '迁移配置' });
  const attempt = orch.dispatch(task.id, { executorId: 'codex', workerId: 'w1' });
  const question = orch.workerMessage(attempt.id, { kind: 'question', body: '要不要保留旧字段？' });
  assert.equal(question.dispatch.awaitingQuestion, true);
  const view = orch.workers('r1');
  assert.equal(view.tasks[0].attempts[0].awaitingQuestion, true);
  assert.equal(view.messages[0].kind, 'question');
  assert.equal(view.messages[0].body, '要不要保留旧字段？');
  assert.ok(events.some(event => event.type === 'orchestration' && event.eventType === 'message'));

  advance(3_000);
  const answered = orch.answer(attempt.id, '保留，兼容旧数据。');
  assert.equal(answered.dispatch.awaitingQuestion, false);
  const before = orch.workers('r1').tasks[0].attempts[0].lastHeartbeatAt;
  advance(2_000);
  orch.heartbeat(attempt.id);
  assert.ok(orch.workers('r1').tasks[0].attempts[0].lastHeartbeatAt > before);
  assert.equal(orch.listMessages(attempt.id).filter(item => item.kind === 'answer').length, 1);
});

test('失联只标 unverifiable，不当作退出；结算必须有退出证明', t => {
  const { orch, advance } = fixture(t);
  const task = orch.createTask({ runId: 'r1', title: '跑测试' });
  const attempt = orch.dispatch(task.id);
  orch.workerMessage(attempt.id, { kind: 'status', status: 'live' });

  assert.throws(() => orch.workerDone(attempt.id, { outcome: 'succeeded' }), /退出码/);
  advance(61_000);
  const swept = orch.sweep();
  assert.equal(swept.length, 1);
  assert.equal(swept[0].status, 'unverifiable');
  assert.equal(orch.workers('r1').tasks[0].status, 'ready', '任务退回可派发');
  assert.equal(orch.workers('r1').tasks[0].currentDispatchId, undefined);
  assert.ok(orch.workers('r1').messages.some(item => item.kind === 'escalation'));

  const late = done(orch, attempt.id, 'succeeded');
  assert.equal(late.stale, true);
  assert.equal(orch.workers('r1').tasks[0].status, 'ready', '失联后迟到的完成不改任务');

  const next = orch.dispatch(task.id);
  const settled = orch.workerDone(next.id, { outcome: 'succeeded', confirmedExit: true });
  assert.equal(settled.task.status, 'completed');
});

test('闸门未决议不能派发；重复决议幂等，冲突决议拒绝', t => {
  const { orch } = fixture(t);
  const task = orch.createTask({ runId: 'r1', title: '清理旧表', gate: '确认可以删表' });
  assert.equal(task.status, 'blocked');
  assert.throws(() => orch.dispatch(task.id), error => error.code === 'GATE_OPEN');

  const first = orch.resolveGate(task.gateId, { decision: 'allow', by: 'desktop', note: '已备份' });
  assert.equal(first.status, 'resolved');
  assert.equal(orch.workers('r1').tasks[0].status, 'ready');
  assert.equal(orch.resolveGate(task.gateId, { decision: 'allow' }).decision, 'allow', '相同决议幂等');
  assert.throws(() => orch.resolveGate(task.gateId, { decision: 'deny' }), error => error.code === 'GATE_CONFLICT');
  assert.equal(orch.dispatch(task.id).taskId, task.id);

  const denied = orch.createTask({ runId: 'r1', title: '上线脚本', gate: true });
  orch.resolveGate(denied.gateId, { decision: 'deny' });
  assert.equal(orch.workers('r1').tasks.find(item => item.id === denied.id).status, 'cancelled');
  assert.throws(() => orch.dispatch(denied.id), error => error.code === 'TASK_CANCELLED');
});

test('依赖未完成不能派发；完成后可派发', t => {
  const { orch } = fixture(t);
  const base = orch.createTask({ runId: 'r1', title: '生成 schema' });
  const dependent = orch.createTask({ runId: 'r1', title: '迁移数据', dependsOn: [base.id] });
  assert.throws(() => orch.dispatch(dependent.id), error => error.code === 'DEPENDENCY_PENDING');
  const attempt = orch.dispatch(base.id);
  done(orch, attempt.id, 'succeeded');
  assert.equal(orch.dispatch(dependent.id).status, 'starting');
});
