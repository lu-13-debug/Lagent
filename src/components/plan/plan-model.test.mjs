import test from 'node:test';
import assert from 'node:assert/strict';
import { canReplan, derivePlanPhase, matchesPlanFilter, nextStep, planProgress, stepTone } from './plan-model.ts';

const step = (index, status) => ({ index, ticketId: `t-${index}`, executorId: 'codex', title: `第 ${index + 1} 步`, status, dependsOn: [] });
const plan = (status, statuses, extra = {}) => ({ id: 'plan-1', goal: '目标', status, autoRun: false, currentStep: 0, totalSteps: statuses.length, steps: statuses.map((status, index) => step(index, status)), createdAt: '', updatedAt: '', ...extra });

test('展示状态由 plan.status 与步骤状态推导，不改后端状态机', () => {
  assert.equal(derivePlanPhase(plan('active', ['waiting', 'waiting'])), 'pending');
  assert.equal(derivePlanPhase(plan('active', ['working', 'waiting'])), 'running');
  assert.equal(derivePlanPhase(plan('active', ['completed', 'working'])), 'running');
  assert.equal(derivePlanPhase(plan('active', ['completed', 'awaiting_review'])), 'attention');
  assert.equal(derivePlanPhase(plan('active', ['blocked', 'waiting'])), 'blocked');
  assert.equal(derivePlanPhase(plan('completed', ['completed', 'completed'])), 'completed');
  assert.equal(derivePlanPhase(plan('partial', ['completed', 'failed'])), 'partial');
  assert.equal(derivePlanPhase(plan('failed', ['completed', 'failed'])), 'failed');
  assert.equal(derivePlanPhase(plan('cancelled', ['cancelled', 'cancelled'])), 'cancelled');
  assert.equal(derivePlanPhase(plan('cancelled', ['completed', 'failed'], { replannedTo: 'plan-2' })), 'replanned');
});

test('进度、当前步与下一步取第一个未完成步骤', () => {
  const active = plan('active', ['completed', 'working', 'waiting']);
  assert.deepEqual(planProgress(active), { total: 3, done: 1, current: 1, percent: 33 });
  assert.equal(nextStep(active)?.title, '第 2 步');
  const waitingReview = plan('active', ['completed', 'awaiting_review', 'working']);
  assert.equal(nextStep(waitingReview)?.title, '第 2 步');
  const done = plan('completed', ['completed', 'completed']);
  assert.equal(nextStep(done), null);
  assert.equal(planProgress(done).percent, 100);
});

test('重规划只在失败/部分完成/已取消、capability 开启且未超 2 次时允许', () => {
  const failed = plan('failed', ['failed', 'waiting']);
  assert.equal(canReplan(failed, { planReplan: true }), true);
  assert.equal(canReplan(failed, { planReplan: false }), false);
  assert.equal(canReplan(failed, null), false);
  assert.equal(canReplan(failed, {}), false);
  assert.equal(canReplan(plan('partial', ['completed', 'failed']), { planReplan: true }), true);
  assert.equal(canReplan(plan('cancelled', ['cancelled']), { planReplan: true }), true);
  assert.equal(canReplan(plan('active', ['working']), { planReplan: true }), false);
  assert.equal(canReplan({ ...failed, replannedTo: 'plan-2' }, { planReplan: true }), false);
  assert.equal(canReplan({ ...failed, replanCount: 2 }, { planReplan: true }), false);
});

test('筛选与步骤色调映射', () => {
  assert.equal(matchesPlanFilter(plan('active', ['awaiting_review', 'waiting']), 'attention'), true);
  assert.equal(matchesPlanFilter(plan('active', ['working', 'waiting']), 'active'), true);
  assert.equal(matchesPlanFilter(plan('completed', ['completed', 'completed']), 'ended'), true);
  assert.equal(matchesPlanFilter(plan('completed', ['completed', 'completed']), 'active'), false);
  assert.equal(stepTone('completed'), 'success');
  assert.equal(stepTone('awaiting_review'), 'warning');
  assert.equal(stepTone('failed'), 'danger');
  assert.equal(stepTone('working'), 'accent');
});

test('旧计划缺少 steps 时仍可推导状态与进度', () => {
  const legacy = { id: 'old', goal: '旧计划', status: 'active', autoRun: false, currentStep: 0, totalSteps: 2, createdAt: '', updatedAt: '' };
  assert.equal(derivePlanPhase(legacy), 'pending');
  assert.deepEqual(planProgress(legacy), { total: 2, done: 0, current: 0, percent: 0 });
  assert.equal(nextStep(legacy), null);
});
