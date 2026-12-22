import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildPlanPayload, contractForPayload, draftFromSuggestion, dropChecklistItem,
  emptyPlanStep, restoreChecklistItem, setDropReason, validatePlanDrafts
} from './plan-draft.ts';

const options = {
  goal: '修登录页',
  wantsPrompt: () => false,
  isWindowAgent: () => false,
  windows: []
};

test('AI 建议里的契约、验收命令与范围不丢', () => {
  const draft = draftFromSuggestion({
    executorId: 'claude-code',
    text: '改登录页',
    dependsOn: [0],
    scope: ['src/login'],
    verify: { command: 'npm test', expect: 'exit=0' },
    contract: { objective: '登录页可用', acceptance: ['输入框能提交'], deliverables: ['src/login.tsx'] }
  }, { defaultExecutor: 'model', isWindowAgent: () => false, windows: [] });
  assert.equal(draft.executorId, 'claude-code');
  assert.deepEqual(draft.scope, ['src/login']);
  assert.deepEqual(draft.verify, { command: 'npm test', expect: 'exit=0' });
  assert.deepEqual(draft.contract.acceptance, ['输入框能提交']);
  assert.deepEqual(draft.contract.deliverables, ['src/login.tsx']);
});

test('提交时把契约、验收命令与范围带回接口', () => {
  const draft = {
    ...emptyPlanStep('claude-code'),
    text: '改登录页',
    scope: ['src/login'],
    verify: { command: 'npm test', expect: 'exit=0' },
    contract: { objective: '登录页可用', acceptance: ['输入框能提交'], deliverables: ['src/login.tsx'] }
  };
  const [step] = buildPlanPayload([draft], options);
  assert.deepEqual(step.scope, ['src/login']);
  assert.deepEqual(step.verify, { command: 'npm test', expect: 'exit=0' });
  assert.deepEqual(step.contract.acceptance, ['输入框能提交']);
  assert.deepEqual(step.contract.deliverables, ['src/login.tsx']);
});

test('禁用验收后不传命令，但产物清单仍保留', () => {
  const draft = {
    ...emptyPlanStep('claude-code'),
    text: '改登录页',
    verify: { command: 'npm test', expect: 'exit=0' },
    verifyOff: true,
    contract: { deliverables: ['src/login.tsx'] }
  };
  const [step] = buildPlanPayload([draft], options);
  assert.equal(step.verify, undefined);
  assert.deepEqual(step.contract.deliverables, ['src/login.tsx']);
});

test('勾掉清单项必须填原因，原因写进约束', () => {
  const draft = {
    ...emptyPlanStep('claude-code'),
    contract: { acceptance: ['输入框能提交', '错误提示可见'], constraints: ['只改登录页'] }
  };
  const dropped = dropChecklistItem(draft, 1);
  assert.deepEqual(dropped.contract.acceptance, ['输入框能提交']);
  assert.equal(validatePlanDrafts([dropped]), '勾掉清单项要填原因');
  const explained = setDropReason(dropped, '错误提示可见', '这次只做提交链路');
  assert.equal(validatePlanDrafts([explained]), '');
  const contract = contractForPayload(explained);
  assert.deepEqual(contract.acceptance, ['输入框能提交']);
  assert.ok(contract.constraints.includes('不适用：错误提示可见（这次只做提交链路）'));
});

test('恢复清单项时同时移除原因记录', () => {
  const draft = dropChecklistItem({ ...emptyPlanStep('claude-code'), contract: { acceptance: ['甲', '乙'] } }, 0);
  const restored = restoreChecklistItem(setDropReason(draft, '甲', '不适用'), '甲');
  assert.deepEqual(restored.contract.acceptance, ['甲', '乙']);
  assert.equal(restored.dropped.length, 0);
});

test('空步骤说明回落到计划目标，旧行为不变', () => {
  const [step] = buildPlanPayload([{ ...emptyPlanStep('model'), text: '' }], options);
  assert.equal(step.text, '修登录页');
});

test('草稿带版本写入与恢复；损坏、版本不符或空步骤回退 null', async () => {
  const { PLAN_DRAFT_VERSION, draftFromStorage, draftToStorage, planDraftStorageKey } = await import('./plan-draft.ts');
  const step = { ...emptyPlanStep('codex'), text: '修复 CI', dependsOn: [0], contract: { objective: '通过测试', acceptance: ['测试通过'], deliverables: ['src/a.ts'] } };
  const raw = draftToStorage({ id: 'd1', projectId: 'proj-a', goal: '修 CI', autoRun: false, suggestionId: 's1', steps: [step] });
  const parsed = JSON.parse(raw);
  assert.equal(parsed.version, PLAN_DRAFT_VERSION);
  const restored = draftFromStorage(raw);
  assert.equal(restored.goal, '修 CI');
  assert.equal(restored.autoRun, false);
  assert.equal(restored.projectId, 'proj-a');
  assert.equal(restored.suggestionId, 's1');
  assert.equal(restored.steps[0].text, '修复 CI');
  assert.deepEqual(restored.steps[0].contract.acceptance, ['测试通过']);
  assert.equal(draftFromStorage('{bad json'), null);
  assert.equal(draftFromStorage(JSON.stringify({ ...parsed, version: 999 })), null);
  assert.equal(draftFromStorage(JSON.stringify({ ...parsed, steps: [] })), null);
  assert.match(planDraftStorageKey('proj-a', 'd1'), /^lagent\.plan\.draft\.v1\.proj-a\.d1$/);
});
