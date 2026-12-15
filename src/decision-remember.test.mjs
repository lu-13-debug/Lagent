import assert from 'node:assert/strict';
import test from 'node:test';
import { decisionRuleDraft } from './superagent.ts';

test('记住这个选择：项目/全局生成 confirmed 规则，仅这次不产生规则', () => {
  const project = decisionRuleDraft({ goal: ' 修复登录接口 bug ', action: 'model', scope: 'project', projectId: 'p1' });
  assert.deepEqual(project, { type: 'executor', goal: '修复登录接口 bug', action: 'model', status: 'confirmed', projectId: 'p1' });
  const all = decisionRuleDraft({ goal: '修复登录接口 bug', action: 'model', scope: 'all', projectId: 'p1' });
  assert.deepEqual(all, { type: 'executor', goal: '修复登录接口 bug', action: 'model', status: 'confirmed' });
  assert.equal(decisionRuleDraft({ goal: '修复登录接口 bug', action: 'model', scope: 'none', projectId: 'p1' }), null);
  assert.equal(decisionRuleDraft({ goal: '修复登录接口 bug', action: '', scope: 'all' }), null);
  assert.equal(decisionRuleDraft({ goal: ' ', action: 'model', scope: 'project', projectId: 'p1' }), null);
});
