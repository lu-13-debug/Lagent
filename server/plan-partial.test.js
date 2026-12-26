import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, { timeoutMs = 4000, intervalMs = 30 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('等待计划结束超时');
    await wait(intervalMs);
  }
}

function fixture(t) {
  const dir = createTempDir('lagent-plan-partial-');
  const store = new Store(dir);
  const prompts = new Map();
  const tool = (id, result) => ({
    id, name: id, kind: 'tool', available: true, requiresDataset: false, capabilities: ['commands'],
    validateInput: input => input,
    start(ticket, assignment, input) {
      prompts.set(id, String(input?.executorInput?.prompt || ''));
      return { id: assignment.id, ...result };
    },
    get() { return null; }
  });
  const engine = createWorkEngine(store, createExecutorRegistry([
    tool('terminal', { status: 'completed', report: { summary: '第一部分完成' }, artifacts: {} }),
    tool('codex', { status: 'failed', error: 'boom：依赖服务不可用', artifacts: {} }),
    tool('model', { status: 'completed', report: { summary: '已汇总' }, artifacts: {} })
  ]), () => {}, { env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' }, policy: { allowedExecutors: ['terminal', 'codex', 'model'] }, workspace: dir });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  return { engine, prompts };
}

test('单个步骤失败时汇总仍执行，计划标记 partial 并带失败原因', async t => {
  const { engine, prompts } = fixture(t);
  const plan = engine.plan({ goal: '部分失败也要汇总', autoRun: true, steps: [
    { executorId: 'terminal', text: '第一部分实现', role: 'implement' },
    { executorId: 'codex', text: '第二部分实现', role: 'implement', dependsOn: [0] },
    { executorId: 'model', text: '汇总结果与下一步', role: 'synthesis', dependsOn: [0, 1], executorInput: { prompt: '汇总已完成与未完成的部分' } }
  ] });
  const finished = await until(() => {
    const current = engine.getPlan(plan.id);
    return current.status === 'partial' ? current : null;
  });
  assert.equal(finished.status, 'partial', '有完成也有失败，计划不能显示为全绿或全部失败');
  const synth = finished.steps.find(step => step.role === 'synthesis');
  assert.equal(engine.detail(synth.ticketId).ticket.status, 'completed', '汇总步骤要真的跑完');
  const prompt = prompts.get('model') || '';
  assert.match(prompt, /【未完成步骤】/);
  assert.match(prompt, /boom/);
  assert.match(prompt, /状态：completed/, '汇总任务书要保留已完成部分');
  assert.match(prompt, /终端命令执行完成/);
});

test('汇总失败清单沿依赖追到上游根因，并保留直接失败步骤', async t => {
  const dir = createTempDir('lagent-plan-root-cause-');
  const store = new Store(dir);
  const prompts = new Map();
  const tool = (id, result) => ({
    id, name: id, kind: 'tool', available: true, requiresDataset: false, capabilities: ['commands'],
    validateInput: input => input,
    start(ticket, assignment, input) {
      prompts.set(id, String(input?.executorInput?.prompt || ''));
      return { id: assignment.id, ...result };
    },
    get() { return null; }
  });
  const engine = createWorkEngine(store, createExecutorRegistry([
    tool('codex', { status: 'failed', error: 'WorkBuddy 45 秒内没有等到调试端口 9222', artifacts: {} }),
    tool('terminal', { status: 'completed', report: { summary: '验收完成' }, artifacts: {} }),
    tool('model', { status: 'completed', report: { summary: '已汇总' }, artifacts: {} })
  ]), () => {}, { env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' }, policy: { allowedExecutors: ['codex', 'terminal', 'model'] }, workspace: dir });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const plan = engine.plan({ goal: '写 docx 并验收', autoRun: true, steps: [
    { executorId: 'terminal', text: '准备材料', role: 'implement' },
    { executorId: 'codex', text: '写 docx 周报', role: 'document', dependsOn: [0] },
    { executorId: 'terminal', text: '交叉验收', role: 'verify', dependsOn: [1] },
    { executorId: 'model', text: '汇总结果与下一步', role: 'synthesis', dependsOn: [0, 2], executorInput: { prompt: '汇总已完成与未完成的部分' } }
  ] });
  const finished = await until(() => {
    const current = engine.getPlan(plan.id);
    return current.status === 'partial' ? current : null;
  });
  const prompt = prompts.get('model') || '';
  assert.match(prompt, /【未完成步骤】/);
  assert.match(prompt, /交叉验收/, '直接依赖的阻塞步骤要保留');
  assert.match(prompt, /调试端口 9222/, '沿依赖向上追溯最上游失败原因');
  assert.match(prompt, /状态：completed/, '已完成步骤信息仍要保留');
  assert.equal(finished.status, 'partial');
});

test('计划步骤的 role 进入执行器输入，验收步骤据此获得只读边界', async t => {
  const dir = createTempDir('lagent-plan-role-');
  const store = new Store(dir);
  const inputs = new Map();
  const tool = id => ({
    id, name: id, kind: 'tool', available: true, requiresDataset: false, capabilities: ['commands'],
    validateInput: input => input,
    start(ticket, assignment, input) {
      inputs.set(id, input?.executorInput || {});
      return { id: assignment.id, status: 'completed', report: { summary: '完成' } };
    },
    get() { return null; }
  });
  const engine = createWorkEngine(store, createExecutorRegistry([tool('terminal'), tool('model')]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['terminal', 'model'] },
    workspace: dir
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const plan = engine.plan({ goal: '实现并验收', autoRun: true, steps: [
    { executorId: 'terminal', text: '实现功能', role: 'implement' },
    { executorId: 'model', text: '运行验收', role: 'verify', dependsOn: [0] }
  ] });
  const finished = await until(() => {
    const current = engine.getPlan(plan.id);
    return current.status === 'completed' ? current : null;
  });
  assert.equal(finished.status, 'completed');
  assert.equal(inputs.get('terminal')?.role, 'implement');
  assert.equal(inputs.get('model')?.role, 'verify');
});
