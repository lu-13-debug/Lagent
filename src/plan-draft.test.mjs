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
