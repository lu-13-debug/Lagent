import test from 'node:test';
import assert from 'node:assert/strict';
import { applyScopeConflicts, runDag, waitsForStep } from './work/orchestrator/dag.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

test('无关步骤并行，墙钟时间小于串行总和', async () => {
  const steps = [0, 1, 2].map(index => ({ index, status: 'pending', dependsOn: [], kind: 'implement' }));
  const started = Date.now();
  await runDag(steps, async step => { await delay(120); step.status = 'done'; }, { maxConcurrent: 3 });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 300, `实际耗时 ${elapsed}ms`);
  assert.ok(steps.every(step => step.status === 'done'));
});

test('scope 重叠的写步骤串行化并记录原因', () => {
  const steps = [
    { index: 0, kind: 'implement', scope: ['src/api.js'], dependsOn: [] },
    { index: 1, kind: 'implement', scope: ['src/api.test.js'], dependsOn: [] },
    { index: 2, kind: 'verify', scope: [], dependsOn: [] }
  ];
  applyScopeConflicts(steps);
  assert.deepEqual(steps[1].dependsOn, [0]);
  assert.equal(steps[1].reason, 'scope-conflict');
  assert.deepEqual(steps[2].dependsOn, []);
});

test('依赖链能识别下游等待，避免验收步骤等待自己的下游而自锁', () => {
  const steps = [
    { index: 0, dependsOn: [] },
    { index: 1, dependsOn: [0] },
    { index: 2, dependsOn: [0, 1] },
    { index: 3, dependsOn: [2] }
  ];
  assert.equal(waitsForStep(steps, 2, 1), true);
  assert.equal(waitsForStep(steps, 3, 1), true);
  assert.equal(waitsForStep(steps, 1, 2), false);
});

test('一步失败只阻塞它的下游，无关分支继续执行', async () => {
  const blocked = [];
  const steps = [
    { index: 0, status: 'pending', dependsOn: [], kind: 'implement' },
    { index: 1, status: 'pending', dependsOn: [0], kind: 'implement' },
    { index: 2, status: 'pending', dependsOn: [], kind: 'implement' }
  ];
  await runDag(steps, async step => { step.status = step.index === 0 ? 'failed' : 'done'; }, { onBlocked: step => blocked.push(step.index) });
  assert.deepEqual(blocked, [1]);
  assert.equal(steps[0].status, 'failed');
  assert.equal(steps[1].status, 'blocked');
  assert.equal(steps[2].status, 'done');
});

test('最多同时执行 maxConcurrent 个步骤', async () => {
  let active = 0;
  let peak = 0;
  const steps = [0, 1, 2, 3].map(index => ({ index, status: 'pending', dependsOn: [], kind: 'implement' }));
  await runDag(steps, async step => {
    active += 1;
    peak = Math.max(peak, active);
    await delay(30);
    active -= 1;
    step.status = 'done';
  }, { maxConcurrent: 2 });
  assert.equal(peak, 2);
});
