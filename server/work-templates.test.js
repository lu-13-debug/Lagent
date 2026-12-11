import test from 'node:test';
import assert from 'node:assert/strict';

import { TEMPLATES, buildSteps, repairStep } from './work/orchestrator/templates.js';

test('四套模板的每一步都有可展示的完成清单', () => {
  for (const template of TEMPLATES) {
    const steps = buildSteps(template, '把这件事做完');
    assert.equal(steps.length, 3);
    for (const step of steps) {
      assert.ok(Array.isArray(step.checklist) && step.checklist.length >= 2, `${template.id}/${step.role} 缺少清单`);
      assert.ok(step.checklist.every(item => typeof item === 'string' && item.trim()));
    }
  }
});

test('返工步骤也带清单，不靠自由文本提醒', () => {
  const step = repairStep('修登录页', '验收未通过：npm test');
  assert.ok(step.checklist.length >= 2);
  assert.match(step.prompt, /修掉这个问题/);
});
