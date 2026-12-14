import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Store } from './store.js';
import { createOrchestrator } from './work/orchestrator/index.js';
import {
  applyArtifactDependencies,
  artifactDigest,
  inputDigestOf,
  producedPaths,
  resetForResume,
  staleArtifacts
} from './work/orchestrator/checkpoints.js';

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'lagent-orch-checkpoint-'));
}

function staleRun(root, extra = {}) {
  return {
    id: 'run-stale',
    goal: '改一下登录页',
    projectId: 'p1',
    status: 'paused',
    steps: [
      { index: 0, role: 'research', kind: 'research', status: 'done', checkpoint: { artifacts: [{ path: 'outline.md', digest: null }] } },
      { index: 1, role: 'implement', kind: 'implement', status: 'done', dependsOn: [0] },
      { index: 2, role: 'verify', kind: 'verify', status: 'done', dependsOn: [1] },
      { index: 3, role: 'summary', kind: 'summary', status: 'done', dependsOn: [] }
    ],
    board: [],
    ...extra
  };
}

function orchestratorFor(dir, store) {
  const engine = {
    bootstrap: () => ({ agents: [{ id: 'model', status: 'available' }], policy: { allowedExecutors: ['model'] } }),
    getProject: () => ({ path: dir, chats: [] })
  };
  return createOrchestrator({ engine, store, listAgents: () => [{ id: 'model', status: 'available' }], storageUrl: 'file::memory:' });
}

test('consumes 命中生产者时自动补 dependsOn', () => {
  const steps = [
    { index: 0, produces: ['outline.md'] },
    { index: 1, consumes: ['./outline.md'] },
    { index: 2, consumes: ['report.docx'], dependsOn: [0] }
  ];
  applyArtifactDependencies(steps);
  assert.deepEqual(steps[1].dependsOn, [0]);
  assert.deepEqual(steps[2].dependsOn, [0], '没有生产者时保留原有依赖');
  assert.deepEqual(producedPaths({ produces: ['../escape.md', 'C:/abs.md', '/abs.md', 'ok.md'] }), ['ok.md'], '只接受项目内相对路径');
});

test('产物摘要变化或文件缺失时标记 producer 及下游为 stale', async () => {
  const dir = tempDir();
  try {
    writeFileSync(join(dir, 'outline.md'), 'v1');
    const digest = await artifactDigest(join(dir, 'outline.md'));
    const steps = [
      { index: 0, role: 'research', checkpoint: { artifacts: [{ path: 'outline.md', digest }] } },
      { index: 1, role: 'implement', dependsOn: [0] },
      { index: 2, role: 'verify', dependsOn: [1] },
      { index: 3, role: 'summary' }
    ];
    assert.deepEqual(await staleArtifacts(steps, dir), { changed: [], affected: [] });
    writeFileSync(join(dir, 'outline.md'), 'v2');
    utimesSync(join(dir, 'outline.md'), new Date(), new Date(Date.now() + 5000));
    const changed = await staleArtifacts(steps, dir);
    assert.deepEqual(changed.changed.map(step => step.index), [0]);
    assert.deepEqual(changed.affected, [0, 1, 2], '只影响 producer 及其 dependsOn 下游');
    rmSync(join(dir, 'outline.md'));
    assert.deepEqual((await staleArtifacts(steps, dir)).affected, [0, 1, 2], '文件缺失同样算变化');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('恢复只重置中断/失败/阻塞步骤，已完成步骤不动', () => {
  const steps = ['done', 'failed', 'running', 'blocked', 'skipped', 'pending'].map((status, index) => ({ index, status }));
  assert.deepEqual(resetForResume(steps), [1, 2, 3]);
  assert.deepEqual(steps.map(step => step.status), ['done', 'pending', 'pending', 'pending', 'skipped', 'pending']);
});

test('续跑前产物变化未确认时返回 409，不修改运行', async () => {
  const dir = tempDir();
  const store = new Store(dir);
  try {
    writeFileSync(join(dir, 'outline.md'), 'v1');
    const run = staleRun(dir);
    run.steps[0].checkpoint.artifacts = [{ path: 'outline.md', digest: await artifactDigest(join(dir, 'outline.md')) }];
    store.put('work-run', run);
    const orchestrator = orchestratorFor(dir, store);
    writeFileSync(join(dir, 'outline.md'), 'changed');
    utimesSync(join(dir, 'outline.md'), new Date(), new Date(Date.now() + 5000));
    await assert.rejects(orchestrator._internal.prepareResume(store.get('work-run', run.id)), error => {
      assert.equal(error.status, 409);
      assert.equal(error.code, 'STALE_ARTIFACTS');
      assert.deepEqual(error.stale.affected, [0, 1, 2]);
      return true;
    });
    assert.deepEqual(store.get('work-run', run.id).steps.map(step => step.status), ['done', 'done', 'done', 'done']);
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('确认 stale 后只重置受影响与验收步骤，并记一条说明', async () => {
  const dir = tempDir();
  const store = new Store(dir);
  try {
    writeFileSync(join(dir, 'outline.md'), 'v1');
    const run = staleRun(dir);
    run.steps[0].checkpoint.artifacts = [{ path: 'outline.md', digest: await artifactDigest(join(dir, 'outline.md')) }];
    store.put('work-run', run);
    const orchestrator = orchestratorFor(dir, store);
    writeFileSync(join(dir, 'outline.md'), 'changed');
    utimesSync(join(dir, 'outline.md'), new Date(), new Date(Date.now() + 5000));
    const current = store.get('work-run', run.id);
    await orchestrator._internal.prepareResume(current, { confirmStale: true });
    const saved = store.get('work-run', run.id);
    assert.deepEqual(saved.steps.map(step => step.status), ['pending', 'pending', 'pending', 'done'], '未受影响的汇总步骤保持完成');
    assert.match(saved.board.at(-1).text, /第 1、2、3 步/);
    assert.doesNotMatch(saved.board.at(-1).text, /[A-Za-z]:\\/, '说明里不出现绝对路径');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('步骤完成时写入 checkpoint（输入摘要、产物、执行器、成本）', async () => {
  const dir = tempDir();
  const store = new Store(dir);
  try {
    const engine = {
      bootstrap: () => ({ agents: [{ id: 'model', status: 'available' }], policy: { allowedExecutors: ['model'] } }),
      getProject: () => ({ path: dir, chats: [] }),
      createProjectChat: () => ({ chat: { id: 'chat-checkpoint' } }),
      command: () => ({ id: 't-checkpoint', status: 'completed' })
    };
    const orchestrator = createOrchestrator({ engine, store, listAgents: () => [{ id: 'model', status: 'available' }], storageUrl: 'file::memory:' });
    const run = {
      id: 'run-checkpoint',
      goal: '写一份说明',
      projectId: 'p1',
      chatId: null,
      steps: [],
      board: [],
      maxRounds: 0,
      rounds: 0
    };
    const step = { index: 0, role: 'implement', kind: 'implement', title: '实现', status: 'pending', executorId: 'model', prompt: '写说明', produces: ['note.md'], need: { goal: '写说明' } };
    run.steps = [step];
    store.put('work-run', run);
    store.put('work-ticket', { id: 't-checkpoint', status: 'completed', summary: 'done', updatedAt: 'now' });
    store.put('work-usage', { id: 'u1', ticketId: 't-checkpoint', costEstimate: 0.0123 });
    await orchestrator._internal.dispatch(run, step);
    const saved = store.get('work-run', run.id).steps[0];
    assert.equal(saved.checkpoint.inputDigest, inputDigestOf(step));
    assert.equal(saved.checkpoint.executorId, 'model');
    assert.equal(saved.checkpoint.costUsd, 0.0123);
    assert.deepEqual(saved.checkpoint.artifacts, [{ path: 'note.md', digest: null }], '产物未落盘时摘要为 null，不抛错');
  } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
});
