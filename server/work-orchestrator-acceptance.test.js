import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Store } from './store.js';
import { createOrchestrator } from './work/orchestrator/index.js';

function project(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-orch-acceptance-'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body, 'utf8');
  return dir;
}

function fixture({ verifyStatus = 'passed', withProject = true, enabled = true } = {}) {
  const dir = project({ 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
  const store = new Store(dir);
  store.put('work-ticket', { id: 't1', status: 'completed', summary: 'done', updatedAt: 'now' });
  const calls = [];
  const engine = {
    calls,
    bootstrap: () => ({ agents: [{ id: 'model', status: 'available' }], policy: { allowedExecutors: ['model'] } }),
    getProject: () => ({ path: dir, chats: [] }),
    createProjectChat: () => ({ chat: { id: 'chat-1' } }),
    command(input) { calls.push(input); return { id: 't1', status: 'completed' }; },
    action() {},
    verifyTicket() {
      return {
        acceptance: { status: verifyStatus, command: 'npm test', exitCode: verifyStatus === 'passed' ? 0 : 1, output: '', outputDigest: 'digest-1', at: '2026-12-13T00:00:00.000Z' },
        review: { verdict: verifyStatus === 'passed' ? 'pass' : 'reject' }
      };
    },
    runAcceptance() {
      return {
        acceptance: { status: verifyStatus, command: 'npm test', exitCode: verifyStatus === 'passed' ? 0 : 1, output: '', outputDigest: 'digest-1', at: '2026-12-13T00:00:00.000Z' },
        review: { verdict: verifyStatus === 'passed' ? 'pass' : 'reject' }
      };
    }
  };
  const orchestrator = createOrchestrator({
    engine,
    store,
    listAgents: () => [{ id: 'model', status: 'available' }],
    storageUrl: 'file::memory:',
    acceptanceEnabled: enabled
  });
  const run = {
    id: 'run-1',
    goal: '改一下登录页',
    projectId: withProject ? 'p1' : null,
    chatId: null,
    steps: [],
    board: [],
    maxRounds: 0,
    rounds: 0
  };
  return { dir, store, engine, orchestrator, run, cleanup: () => { store.close(); try { rmSync(dir, { recursive: true, force: true }); } catch { /* 文件句柄由 Mastra 持有，测试结束自动释放 */ } } };
}

test('开启后，验证步骤带推断出的验收命令', () => {
  const f = fixture();
  try {
    const { steps } = f.orchestrator._internal.planStepsFor(f.run);
    const verify = steps.find(step => step.kind === 'verify');
    assert.equal(verify.acceptance.kind, 'command');
    assert.equal(verify.acceptance.command, 'npm test');
    assert.equal(verify.acceptance.timeoutMs, 600000);
    assert.equal(steps.find(step => step.kind === 'research').acceptance, null);
    assert.equal(steps.find(step => step.kind === 'implement').acceptance, null, '实现步骤不重复挂测试命令');
  } finally { f.cleanup(); }
});

test('实现步骤没有可执行验收时标 unverified，而不是假装完成', async () => {
  const f = fixture({ withProject: false });
  try {
    const { steps } = f.orchestrator._internal.planStepsFor(f.run);
    f.run.steps = steps;
    const implement = steps.find(step => step.kind === 'implement');
    const result = await f.orchestrator._internal.dispatch(f.run, implement);
    assert.equal(result.status, 'unverified');
    assert.match(implement.summary, /未被真实运行验证/);
    assert.equal(implement.status, 'unverified');
  } finally { f.cleanup(); }
});

test('关闭或没有项目根时不推断验收，行为与旧版一致', () => {
  const f = fixture({ withProject: false });
  try {
    const { steps } = f.orchestrator._internal.planStepsFor(f.run);
    assert.ok(steps.every(step => step.acceptance === null));
  } finally { f.cleanup(); }
});

test('派单把验收命令传给工单，并标记延迟自动验收', async () => {
  const f = fixture();
  try {
    const { steps } = f.orchestrator._internal.planStepsFor(f.run);
    f.run.steps = steps;
    const implement = steps.find(step => step.kind === 'implement');
    // 当前模板只在验证步骤挂命令；这里显式给实现步骤挂上，单测派单机制本身。
    implement.acceptance = { kind: 'command', command: 'npm test', expect: 'exit=0' };
    const result = await f.orchestrator._internal.dispatch(f.run, implement);
    assert.equal(result.status, 'completed');
    assert.equal(f.engine.calls[0].verify.command, 'npm test');
    assert.equal(f.engine.calls[0].verifyDeferred, true);
    assert.equal(implement.acceptance.status, 'passed');
    assert.equal(implement.acceptance.command, 'npm test');
    assert.equal(implement.acceptance.exitCode, 0);
    assert.equal(implement.acceptance.outputDigest, 'digest-1');
    assert.ok(implement.acceptance.at);
  } finally { f.cleanup(); }
});

test('清单随工单下发，执行器能看到完成标准', async () => {
  const f = fixture();
  try {
    const { steps } = f.orchestrator._internal.planStepsFor(f.run);
    f.run.steps = steps;
    const research = steps.find(step => step.kind === 'research');
    await f.orchestrator._internal.dispatch(f.run, research);
    assert.match(f.engine.calls[0].text, /【完成清单】/);
    assert.match(f.engine.calls[0].text, /列出相关文件与关键函数/);
  } finally { f.cleanup(); }
});

test('验收失败时，即使工单 completed，步骤也判失败', async () => {
  const f = fixture({ verifyStatus: 'failed' });
  try {
    const { steps } = f.orchestrator._internal.planStepsFor(f.run);
    f.run.steps = steps;
    const implement = steps.find(step => step.kind === 'implement');
    implement.acceptance = { kind: 'command', command: 'npm test', expect: 'exit=0' };
    const result = await f.orchestrator._internal.dispatch(f.run, implement);
    assert.equal(result.status, 'failed');
    assert.equal(implement.status, 'failed');
    assert.match(implement.summary, /验收未通过/);
  } finally { f.cleanup(); }
});

test('验收命令被权限拒绝时标 unverified，并说明转人工审批', async () => {
  const f = fixture();
  try {
    const { steps } = f.orchestrator._internal.planStepsFor(f.run);
    f.run.steps = steps;
    const implement = steps.find(step => step.kind === 'implement');
    implement.acceptance = { kind: 'command', command: 'npm test', expect: 'exit=0' };
    f.engine.verifyTicket = () => { throw new Error('权限被拒绝：没有执行 npm 的授权'); };
    const result = await f.orchestrator._internal.dispatch(f.run, implement);
    assert.equal(result.status, 'unverified');
    assert.match(implement.summary, /权限拒绝/);
    assert.match(implement.summary, /人工审批/);
  } finally { f.cleanup(); }
});

test('verify 步骤走确定性验收，不派模型；失败则整次运行失败', async () => {
  const f = fixture({ verifyStatus: 'failed' });
  try {
    const { steps } = f.orchestrator._internal.planStepsFor(f.run);
    f.run.steps = steps.map(step => ({ ...step, status: step.kind === 'verify' ? 'pending' : 'done' }));
    await f.orchestrator._internal.verifyRun(f.run);
    assert.equal(f.run.status, 'failed');
    assert.equal(f.engine.calls.length, 0);
    assert.equal(f.run.steps.find(step => step.kind === 'verify').acceptance.status, 'failed');
  } finally { f.cleanup(); }
});

test('verify 步骤通过时不派模型，运行继续', async () => {
  const f = fixture();
  try {
    const { steps } = f.orchestrator._internal.planStepsFor(f.run);
    f.run.steps = steps.map(step => ({ ...step, status: step.kind === 'verify' ? 'pending' : 'done' }));
    await f.orchestrator._internal.verifyRun(f.run);
    assert.notEqual(f.run.status, 'failed');
    assert.equal(f.engine.calls.length, 0);
    const verify = f.run.steps.find(step => step.kind === 'verify');
    assert.equal(verify.status, 'done');
    assert.equal(verify.acceptance.status, 'passed');
    // 通过结果必须已经落盘：汇总步骤会重新从库里读，不能让它看到 pending。
    const saved = f.store.get('work-run', 'run-1');
    assert.equal(saved.steps.find(step => step.kind === 'verify').status, 'done');
  } finally { f.cleanup(); }
});

test('返工后验收回执没有变化就停下，不重复同样的失败', async () => {
  const f = fixture({ verifyStatus: 'failed' });
  try {
    f.run.maxRounds = 2;
    const receipt = { status: 'failed', command: 'npm test', exitCode: 1, output: '', outputDigest: 'same', at: 'now' };
    f.engine.runAcceptance = () => ({ acceptance: receipt, review: { verdict: 'reject' } });
    const { steps } = f.orchestrator._internal.planStepsFor(f.run);
    f.run.steps = steps.map(step => ({ ...step, status: step.kind === 'verify' ? 'pending' : 'done' }));
    await f.orchestrator._internal.verifyRun(f.run);
    assert.equal(f.run.status, 'failed');
    assert.equal(f.engine.calls.length, 1);
    assert.ok(f.run.board.some(entry => /没有变化/.test(entry.text)));
  } finally { f.cleanup(); }
});

test('开关关闭时不推断验收，verify 步骤行为与旧版一致', async () => {
  const f = fixture({ enabled: false });
  try {
    const { steps } = f.orchestrator._internal.planStepsFor(f.run);
    assert.ok(steps.every(step => step.acceptance === null));
    f.run.steps = steps.map(step => ({ ...step, status: step.kind === 'verify' ? 'pending' : 'done' }));
    await f.orchestrator._internal.verifyRun(f.run);
    assert.notEqual(f.run.status, 'failed');
    assert.equal(f.engine.calls.length, 1);
  } finally { f.cleanup(); }
});

test('没有可执行命令时保留模型兜底，不阻断运行', async () => {
  const f = fixture();
  try {
    const { steps } = f.orchestrator._internal.planStepsFor(f.run);
    const verify = steps.find(step => step.kind === 'verify');
    verify.acceptance = null;
    f.run.steps = steps.map(step => ({ ...step, status: step.kind === 'verify' ? 'pending' : 'done' }));
    await f.orchestrator._internal.verifyRun(f.run);
    assert.notEqual(f.run.status, 'failed');
    assert.equal(f.engine.calls.length, 1);
  } finally { f.cleanup(); }
});
