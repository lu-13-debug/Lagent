import test from 'node:test';
import assert from 'node:assert/strict';
import { applyRoutingLearning, replayRoutingEvents, routingLearningEnabled, routingPreferenceOf, settleRoutingOutcome } from './work/routing-learn.js';
import { routeTask } from './work/router.js';
import { analyzeTask } from './work/task-analyzer.js';

const now = '2026-12-13T00:00:00.000Z';
const daysAgo = days => new Date(Date.parse(now) - days * 86400000).toISOString();
const event = (patch = {}) => ({ kind: 'routing', domain: 'office', deliverable: 'docx', risk: 'local-write', chosenExecutor: 'model', createdAt: daysAgo(1), ...patch });
const roster = () => [
  { id: 'model', name: 'Lagent', kind: 'model', health: 'available', capabilities: ['office'], domains: ['code', 'office'], deliverables: ['docx', 'pptx'], executionLocation: 'cloud', dataBoundary: 'cloud-ok', costTier: 2, latencyTier: 1, permissions: { allowed: true }, reliability: { successRate: 0.5, finished: 2 } },
  { id: 'workbuddy', name: 'WorkBuddy', kind: 'window', health: 'available', capabilities: ['office', 'reads', 'writes'], domains: ['office', 'desktop'], deliverables: ['docx'], executionLocation: 'local-node', dataBoundary: 'local-only', costTier: 2, latencyTier: 2, permissions: { allowed: true }, reliability: { successRate: 0.5, finished: 2 } },
];

test('回放 100 条改选：单个执行器权重变化不超过 ±0.05', () => {
  const events = Array.from({ length: 100 }, () => event({ chosenExecutor: 'model', overriddenTo: 'workbuddy', overrideReason: '格式不对' }));
  const snapshot = replayRoutingEvents(events, { now });
  assert.equal(snapshot.total, 100);
  assert.equal(snapshot.calibrationBucket, 1);
  assert.ok(snapshot.weightChanges.model >= -0.05);
  assert.equal(snapshot.weightChanges.model, -0.05);
  assert.ok(snapshot.weightChanges.workbuddy <= 0.05);
  assert.ok(Object.values(snapshot.weightChanges).every(value => Math.abs(value) <= 0.05));
});

test('成功率按 30 天半衰期衰减，90 天前的事件不再计入', () => {
  const fresh = replayRoutingEvents([event({ outcome: 'success', createdAt: daysAgo(0) })], { now });
  const month = replayRoutingEvents([event({ outcome: 'success', createdAt: daysAgo(30) })], { now });
  const stale = replayRoutingEvents([event({ outcome: 'failure', createdAt: daysAgo(91) })], { now });
  assert.ok(fresh.executors.model.decayedWeight > month.executors.model.decayedWeight);
  assert.equal(month.executors.model.decayedWeight, 0.5);
  assert.equal(stale.total, 0);
  assert.deepEqual(stale.weightChanges, {});
});

test('置信度每 100 条校准一次：改选率高时提问阈值上调，样本不足保持 0.55', () => {
  const few = replayRoutingEvents([event({ overriddenTo: 'workbuddy' })], { now });
  assert.equal(few.askThreshold, 0.55);
  const many = replayRoutingEvents(Array.from({ length: 100 }, () => event({ overriddenTo: 'workbuddy' })), { now });
  assert.ok(many.askThreshold > 0.55);
  const calm = replayRoutingEvents(Array.from({ length: 100 }, () => event({ outcome: 'success' })), { now });
  assert.ok(calm.askThreshold <= 0.55);
});

test('学习只改成功率且高风险任务不应用；关闭开关时名册原样返回', () => {
  const snapshot = replayRoutingEvents(Array.from({ length: 20 }, () => event({ outcome: 'failure' })), { now });
  const learned = applyRoutingLearning(roster(), snapshot, { risk: 'local-write' });
  assert.equal(learned[0].reliability.successRate, 0.45);
  assert.equal(learned[0].reliability.learning.bias, -0.05);
  assert.equal(learned[0].reliability.baseSuccessRate, 0.5);
  assert.equal(applyRoutingLearning(roster(), snapshot, { risk: 'external-send' })[0].reliability.successRate, 0.5);
  assert.deepEqual(applyRoutingLearning(roster(), null), roster());
  assert.equal(routingLearningEnabled({ LAGENT_ROUTING_LEARN: '0' }), false);
  assert.equal(routingLearningEnabled({ LAGENT_ROUTING_LEARN: '1' }), true);
});

test('项目偏好按域 + 交付物匹配，路由优先选记住的执行器', () => {
  const project = { routingPreferences: [
    { domain: 'office', deliverable: 'pptx', executorId: 'workbuddy' },
    { domain: 'office', deliverable: 'any', executorId: 'model' }
  ] };
  assert.equal(routingPreferenceOf(project, { domain: 'office', deliverable: 'pptx' }), 'workbuddy');
  assert.equal(routingPreferenceOf(project, { domain: 'office', deliverable: 'docx' }), 'model');
  assert.equal(routingPreferenceOf(project, { domain: 'code', deliverable: 'patch' }), '');
  const analysis = analyzeTask({ goal: '做一份汇报 PPT', executors: ['model', 'workbuddy'] });
  const routing = routeTask({ goal: '做一份汇报 PPT', analysis, roster: roster(), project, policy: {}, nodes: [] });
  assert.equal(routing.chosenExecutor, 'workbuddy');
  assert.ok(routing.reasonCodes.includes('remembered-choice'));
});

test('工单结束写回结果：只结同项目、7 天内、命中执行器或候选的事件', () => {
  const updates = [];
  const rows = [
    { id: 'hit', projectId: 'p1', chosenExecutor: 'model', candidates: ['model'], createdAt: daysAgo(2) },
    { id: 'by-candidate', projectId: 'p1', chosenExecutor: 'model', candidates: ['workbuddy'], createdAt: daysAgo(2) },
    { id: 'stale', projectId: 'p1', chosenExecutor: 'model', candidates: ['model'], createdAt: daysAgo(8) },
    { id: 'done', projectId: 'p1', chosenExecutor: 'model', candidates: ['model'], outcome: 'success', createdAt: daysAgo(1) },
    { id: 'other-project', projectId: 'p2', chosenExecutor: 'model', candidates: ['model'], createdAt: daysAgo(1) }
  ];
  const fake = { list: ({ projectId }) => rows.filter(row => row.projectId === projectId && !row.outcome), update: (id, patch) => updates.push([id, patch.outcome]) };
  settleRoutingOutcome(fake, 'p1', 'model', 'completed', Date.parse(now));
  assert.deepEqual(updates, [['hit', 'success']]);
  updates.length = 0;
  settleRoutingOutcome(fake, 'p1', 'workbuddy', 'failed', Date.parse(now));
  assert.deepEqual(updates, [['by-candidate', 'failure']]);
  updates.length = 0;
  settleRoutingOutcome(fake, 'p1', 'model', 'cancelled', Date.parse(now));
  assert.deepEqual(updates, [['hit', 'cancelled']]);
});
