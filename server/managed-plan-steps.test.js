import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { buildSuggestedManagedSteps } from './work/managed-suggested-steps.js';
import { normalizeManagedPlanSteps } from './work/plan-steps.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const executor = (id, kind) => ({
  id, name: id, kind, available: true, capabilities: ['reads', 'writes', 'commands'],
  validateInput: input => input,
  start: () => ({ status: 'completed', report: { summary: '' }, artifacts: {} }),
  get: () => null
});

test('计划落单：写范围重叠的步骤自动串行，验收与实现同人时补依赖', () => {
  const steps = normalizeManagedPlanSteps([
    { executorId: 'claude-code', text: '实现 A', scope: ['src/**'], kind: 'implement' },
    { executorId: 'claude-code', text: '实现 B', scope: ['src/**'], kind: 'implement' },
    { executorId: 'claude-code', text: '验证', scope: [], kind: 'verify' }
  ]);
  assert.deepEqual(steps[1].dependsOn, [0]);
  assert.ok(steps[2].dependsOn.includes(1));
  assert.ok(steps[2].reasonCodes.includes('self-verify-serialized'));
});

test('multi 没有计划时按协作方均分，并在工单摘要里说明', async t => {
  const dir = createTempDir('lagent-managed-no-plan-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([executor('codex', 'cli'), executor('dsh', 'cli'), executor('model', 'model')]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['codex', 'dsh', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const { conversation } = engine.createConversation({ title: '无计划', goal: '无计划', agentIds: ['model', 'codex', 'dsh'] });
  const result = await engine.conversationMessage(conversation.id, { text: '实现登录接口并写发布说明', mode: 'multi', agentIds: ['model', 'codex', 'dsh'], autoRun: false });
  const coordinator = result.tickets.find(ticket => ticket.role === 'coordination');
  assert.match(coordinator.title, /未获得计划，按协作方均分/);
});

test('三个协作方时每个 work 都有非本人的 verify，依赖只指向自己的目标', async t => {
  const dir = createTempDir('lagent-managed-coverage-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('codex', 'cli'), executor('dsh', 'cli'), executor('opencode', 'cli'), executor('model', 'model')
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['codex', 'dsh', 'opencode', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const { conversation } = engine.createConversation({ title: '覆盖', goal: '覆盖', agentIds: ['model', 'codex', 'dsh', 'opencode'] });
  const result = await engine.conversationMessage(conversation.id, { text: '实现登录接口', mode: 'multi', agentIds: ['model', 'codex', 'dsh', 'opencode'], autoRun: false });
  const work = result.plan.steps.filter(step => step.role !== 'verify' && step.executorId !== 'model');
  const verifies = result.plan.steps.filter(step => step.role === 'verify');
  assert.equal(work.length, 3);
  assert.equal(verifies.length, 3);
  for (const target of work) {
    const matching = verifies.filter(step => step.dependsOn.includes(target.index));
    assert.equal(matching.length, 1, `work #${target.index} 必须恰好有一个验收`);
    assert.deepEqual(matching[0].dependsOn, [0, target.index], '验收只依赖目标 work，不等其它 work');
    assert.notEqual(matching[0].executorId, target.executorId, '验收不能由自己执行');
  }
});

test('手动勾选协作方时保留 kind：实现/文档/验收各自落位', async t => {
  const dir = createTempDir('lagent-managed-kinds-');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test' } }), 'utf8');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('codex', 'cli'), executor('dsh', 'cli'), executor('opencode', 'cli'), executor('model', 'model')
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['codex', 'dsh', 'opencode', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) },
    workspace: dir,
    planner: async () => ({ steps: [
      { executorId: 'codex', text: '实现导出接口', scope: ['src/**'], kind: 'implement' },
      { executorId: 'dsh', text: '写能力说明文档 docx 和汇报 pptx', kind: 'write' },
      { executorId: 'opencode', text: '运行 npm test 做交叉验收', kind: 'verify', dependsOn: [0, 1] }
    ] })
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const project = engine.importProject({ path: dir, name: '计划角色' }).project;
  const { conversation } = engine.createConversation({ title: '计划角色', goal: '计划角色', agentIds: ['model', 'codex', 'dsh', 'opencode'], projectId: project.id });
  const result = await engine.conversationMessage(conversation.id, { text: '实现导出接口，并写 docx 文档和 pptx 汇报，最后验收', mode: 'multi', agentIds: ['model', 'codex', 'dsh', 'opencode'], autoRun: false });
  const implement = result.plan.steps.find(step => step.role === 'implement');
  const document = result.plan.steps.find(step => step.role === 'document');
  const verify = result.plan.steps.find(step => step.role === 'verify');
  assert.ok(implement, 'kind=implement 要保留为 implement');
  assert.ok(document, 'kind=write 且点名 docx/pptx 时按 document 落位');
  assert.ok(verify, 'kind=verify 要保留为 verify');
  assert.ok(document.scope.includes('deliverables/**'), `文档 scope 实际 ${JSON.stringify(document.scope)}`);
  const documentTicket = result.tickets.find(ticket => ticket.planStep === document.index);
  assert.deepEqual([...documentTicket.officeArtifacts].sort(), ['docx', 'pptx']);
  const verifies = result.plan.steps.filter(step => step.role === 'verify');
  assert.equal(verifies.length, 2, '同时覆盖代码和文档时拆成两条验收');
  const officeVerify = verifies.find(step => result.tickets.find(ticket => ticket.planStep === step.index)?.officeArtifacts);
  const codeVerify = verifies.find(step => result.tickets.find(ticket => ticket.planStep === step.index)?.verify?.command === 'npm test');
  assert.ok(officeVerify, '文档验收要挂 officeArtifacts');
  assert.ok(codeVerify, '代码验收要保留真实测试命令');
  const officeTicket = result.tickets.find(ticket => ticket.planStep === officeVerify.index);
  assert.deepEqual([...officeTicket.officeArtifacts].sort(), ['docx', 'pptx']);
  assert.equal(officeTicket.verify, null, '文档验收不能被 npm test 顶替');
  assert.ok(officeVerify.dependsOn.includes(document.index), '文档验收要等文档步骤完成');
  const codeTicket = result.tickets.find(ticket => ticket.planStep === codeVerify.index);
  assert.equal(codeTicket.verify?.timeoutMs, 600000);
});

test('纯文档手动计划只检查 artifacts，不因为项目有 package.json 就挂 npm test', async t => {
  const dir = createTempDir('lagent-managed-doc-only-');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test' } }), 'utf8');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('dsh', 'cli'), executor('opencode', 'cli'), executor('model', 'model')
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['dsh', 'opencode', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) },
    workspace: dir,
    planner: async () => ({ steps: [
      { executorId: 'dsh', text: '写 docx 周报和 pptx 汇报', kind: 'write' },
      { executorId: 'opencode', text: '验收 docx 和 pptx 是否落盘', kind: 'verify', dependsOn: [0] }
    ] })
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const project = engine.importProject({ path: dir, name: '纯文档计划' }).project;
  const { conversation } = engine.createConversation({ title: '纯文档计划', goal: '纯文档计划', agentIds: ['model', 'dsh', 'opencode'], projectId: project.id });
  const result = await engine.conversationMessage(conversation.id, { text: '写 docx 周报和 pptx 汇报并验收', mode: 'multi', agentIds: ['model', 'dsh', 'opencode'], autoRun: false });
  const verifies = result.plan.steps.filter(step => step.role === 'verify');
  assert.equal(verifies.length, 1);
  const ticket = result.tickets.find(item => item.planStep === verifies[0].index);
  assert.deepEqual([...ticket.officeArtifacts].sort(), ['docx', 'pptx']);
  assert.equal(ticket.verify, null, '纯文档计划不能推断 npm test');
});

test('纯代码手动计划保留 npm test 600s，不挂 officeArtifacts', async t => {
  const dir = createTempDir('lagent-managed-code-only-');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test' } }), 'utf8');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('codex', 'cli'), executor('dsh', 'cli'), executor('model', 'model')
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['codex', 'dsh', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) },
    workspace: dir,
    planner: async () => ({ steps: [
      { executorId: 'codex', text: '实现导出接口', scope: ['src/**'], kind: 'implement' },
      { executorId: 'dsh', text: '运行 npm test 做交叉验收', kind: 'verify', dependsOn: [0] }
    ] })
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const project = engine.importProject({ path: dir, name: '纯代码计划' }).project;
  const { conversation } = engine.createConversation({ title: '纯代码计划', goal: '纯代码计划', agentIds: ['model', 'codex', 'dsh'], projectId: project.id });
  const result = await engine.conversationMessage(conversation.id, { text: '实现导出接口并验收', mode: 'multi', agentIds: ['model', 'codex', 'dsh'], autoRun: false });
  const verify = result.plan.steps.find(step => step.role === 'verify');
  const ticket = result.tickets.find(item => item.planStep === verify.index);
  assert.equal(ticket.verify?.command, 'npm test');
  assert.equal(ticket.verify?.timeoutMs, 600000);
  assert.equal(ticket.officeArtifacts, undefined);
});

test('planned verify 与写步骤同人时换执行器，避免自证', async t => {
  const dir = createTempDir('lagent-managed-self-verify-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('dsh', 'cli'), executor('codex', 'cli'), executor('model', 'model')
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['dsh', 'codex', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) },
    planner: async () => ({ steps: [
      { executorId: 'dsh', text: '写发布说明文档', scope: ['docs/**'], kind: 'write' },
      { executorId: 'dsh', text: '检查发布说明', kind: 'verify', dependsOn: [0] }
    ] })
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const { conversation } = engine.createConversation({ title: '自验收', goal: '自验收', agentIds: ['model', 'dsh', 'codex'] });
  const result = await engine.conversationMessage(conversation.id, { text: '写发布说明文档并验收', mode: 'multi', agentIds: ['model', 'dsh', 'codex'], autoRun: false });
  const verify = result.plan.steps.find(step => step.role === 'verify');
  assert.ok(verify, '验收步骤仍然存在');
  assert.notEqual(verify.executorId, 'dsh', '同人写和验时优先换一个执行器');
});

test('规划把工作分给 model 时保留步骤，且依赖索引不会落到自己或未来步骤', async t => {
  const dir = createTempDir('lagent-managed-model-steps-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([executor('claude-code', 'cli'), executor('model', 'model')]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['claude-code', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) },
    workspace: dir,
    planner: async () => ({ steps: [
      { executorId: 'model', text: '仅修改 src/cart.mjs：导出 countItems，不改动 src/cart.test.mjs 或其它测试文件', scope: ['src/cart.mjs'] },
      { executorId: 'claude-code', text: '仅修改 src/cart.test.mjs：补充测试', scope: ['src/cart.test.mjs'], kind: 'verify', dependsOn: [0] },
      { executorId: 'model', text: '只读复核并运行 npm test', kind: 'verify', dependsOn: [0, 1] }
    ] })
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const { conversation } = engine.createConversation({ title: '保留主控工作步骤', goal: '实现 countItems 并测试', agentIds: ['model', 'claude-code'] });
  const result = await engine.conversationMessage(conversation.id, {
    text: '实现 countItems 并测试', mode: 'multi', agentIds: ['model', 'claude-code'], autoRun: false
  });
  assert.equal(result.plan.steps.length, 5, '拆解 + 三个计划步骤 + 汇总');
  assert.equal(result.plan.steps[1].executorId, 'model', '规划分给 model 的实现步骤要保留');
  assert.equal(result.plan.steps[1].role, 'implement', '只提到“不改测试文件”的步骤仍按实现分类');
  const claudeStep = result.plan.steps.find(step => step.executorId === 'claude-code');
  assert.ok(claudeStep, '协作方的步骤仍在');
  assert.ok(claudeStep.dependsOn.includes(1), '协作方步骤依赖 model 的实现步骤');
  for (const step of result.plan.steps) {
    assert.ok(step.dependsOn.every(index => index < step.index), `第 ${step.index} 步依赖必须是更早步骤：${JSON.stringify(step.dependsOn)}`);
  }
});

test('multi 模式按计划步骤建工单，不再只按协作方数量建一张', async t => {
  const dir = createTempDir('lagent-managed-plan-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([executor('codex', 'cli'), executor('dsh', 'cli'), executor('model', 'model')]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['codex', 'dsh', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) },
    planner: async () => ({ steps: [
      { executorId: 'codex', text: '实现登录接口', scope: ['src/**'], kind: 'implement' },
      { executorId: 'dsh', text: '写发布说明', scope: ['docs/**'], kind: 'implement' }
    ] })
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const { conversation } = engine.createConversation({ title: '多 Agent 计划', goal: '多 Agent 计划', agentIds: ['model', 'codex', 'dsh'] });
  const result = await engine.conversationMessage(conversation.id, { text: '改完登录接口后写一份发布说明', mode: 'multi', agentIds: ['model', 'codex', 'dsh'], autoRun: false });
  assert.equal(result.tickets.length, 4, '拆解 + 两个计划步骤 + 汇总');
  const stepTickets = result.tickets.filter(ticket => ['implement', 'document'].includes(ticket.role));
  assert.equal(stepTickets.length, 2);
  assert.deepEqual(stepTickets.map(ticket => ticket.executor), ['codex', 'dsh']);
  assert.notEqual(stepTickets[0].executor, stepTickets[1].executor);
});

test('建议步骤把协作角色传给 stepInput，内置模型的验收步骤不会退化成普通任务', () => {
  const steps = buildSuggestedManagedSteps({
    goal: '实现并验收',
    suggestedSteps: [
      { executorId: 'model', text: '实现 restock', kind: 'implement' },
      { executorId: 'model', text: '验收 restock', kind: 'verify', dependsOn: [0] }
    ],
    collaborators: ['model'],
    availableIds: ['model'],
    coordinatorInput: () => ({ role: 'coordination' }),
    stepInput: (executorId, prompt, role) => ({ executorId, prompt, role }),
    synthesisInput: () => ({ role: 'synthesis' })
  });
  const implement = steps.find(step => step.role === 'implement');
  const verify = steps.find(step => step.role === 'verify');
  assert.equal(implement.executorInput.role, 'implement');
  assert.equal(verify?.executorInput?.role, 'verify', '验收步骤必须带 verify 角色，模型执行器才不会按普通任务判失败');
});
