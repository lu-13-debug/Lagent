import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const executor = (id, kind, extra = {}) => ({
  id, name: id, kind, available: true, capabilities: ['reads', 'writes', 'commands'],
  domains: ['code'], deliverables: ['patch'], costTier: 1, latencyTier: 1, ...extra,
  validateInput: input => input,
  start: () => ({ status: 'completed', report: { summary: '' }, artifacts: {} }),
  get: () => null
});

test('multi 未手动选协作方时自动组队，至少两个执行器参与', async t => {
  const dir = createTempDir('lagent-auto-team-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('codex', 'cli'),
    executor('opencode', 'cli'),
    executor('model', 'model', { domains: ['code', 'office'], deliverables: ['patch', 'docx'] })
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['codex', 'opencode', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const { conversation } = engine.createConversation({ title: '自动组队', goal: '自动组队', agentIds: ['model'] });
  const result = await engine.conversationMessage(conversation.id, { text: '实现接口并写发布说明', mode: 'multi', agentIds: ['model'], autoRun: false });
  assert.ok(result.tickets.length >= 3);
  assert.ok(result.turn.agentIds.includes('codex'));
  assert.equal(result.turn.notice, undefined);
});

test('受控终端在名册里也不会被自动组队选成协作方', async t => {
  const dir = createTempDir('lagent-auto-team-terminal-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('terminal', 'terminal', { capabilities: ['controlled-command', 'git', 'npm'], domains: ['code'], deliverables: ['patch'] }),
    executor('claude-code', 'cli'),
    executor('opencode', 'cli', { capabilities: ['reads', 'writes', 'commands'] }),
    executor('model', 'model', { domains: ['code', 'office'], deliverables: ['patch', 'docx'] })
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['terminal', 'claude-code', 'opencode', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const { conversation } = engine.createConversation({ title: '含终端名册', goal: '含终端名册', agentIds: ['model'] });
  const result = await engine.conversationMessage(conversation.id, { text: '实现接口并写发布说明', mode: 'multi', agentIds: ['model'], autoRun: false });
  assert.ok(result.tickets.every(ticket => ticket.executor !== 'terminal'), '终端是工具，不能作为协作 Agent 派单');
  const agents = new Set(result.tickets.map(ticket => ticket.executor).filter(id => id !== 'model'));
  assert.ok(agents.size >= 1, '至少有一个外部 Agent 真正接到活');
});

test('只有主控可用时降级为单 Agent，并在会话里说明原因', async t => {
  const dir = createTempDir('lagent-auto-team-single-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([executor('model', 'model')]), () => {}, {
    env: { ...process.env },
    policy: { allowedExecutors: ['model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const { conversation } = engine.createConversation({ title: '单执行器', goal: '单执行器', agentIds: ['model'] });
  const result = await engine.conversationMessage(conversation.id, { text: '实现接口并写发布说明', mode: 'multi', agentIds: ['model'], autoRun: false });
  assert.equal(result.tickets.length, 1);
  assert.match(result.turn.notice, /没有可用的协作 Agent，多 Agent 未启用/);
  assert.ok(!result.turn.notice.includes('已分发给'));
});

test('没有协作者时 model 文档步骤也带文档角色和交付物工具边界', async t => {
  const dir = createTempDir('lagent-auto-team-single-office-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('model', 'model', { domains: ['office'], deliverables: ['docx'] })
  ]), () => {}, {
    env: { ...process.env },
    policy: { allowedExecutors: ['model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const { conversation } = engine.createConversation({ title: '单执行器办公', goal: '单执行器办公', agentIds: ['model'] });
  const result = await engine.conversationMessage(conversation.id, { text: '写一份项目周报 docx', mode: 'multi', agentIds: ['model'], autoRun: false });
  const document = result.plan.steps.find(step => step.role === 'document');
  assert.ok(document, '办公任务仍要生成文档步骤');
  assert.equal(document.executorId, 'model');
  const ticket = result.tickets.find(item => item.planStep === document.index);
  const control = store.get('work-control', ticket.id);
  assert.equal(control.executorInput.role, 'document');
  assert.equal(control.executorInput.deliverableOnly, true);
  assert.deepEqual(control.executorInput.allowedExtensions, ['.docx']);
});

test('autoTeam=false 时不自动组队', async t => {
  const dir = createTempDir('lagent-auto-team-off-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('codex', 'cli'),
    executor('model', 'model', { domains: ['code', 'office'], deliverables: ['patch', 'docx'] })
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['codex', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const { conversation } = engine.createConversation({ title: '关闭自动组队', goal: '关闭自动组队', agentIds: ['model'] });
  const result = await engine.conversationMessage(conversation.id, { text: '实现接口并写发布说明', mode: 'multi', agentIds: ['model'], autoTeam: false, autoRun: false });
  assert.equal(result.tickets.length, 1);
  assert.deepEqual(result.turn.agentIds, ['model']);
});

test('autoTeam 把角色与 scope 带进计划：实现不重叠、文档明确交付物、验收不验自己', async t => {
  const dir = createTempDir('lagent-auto-team-scope-');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', type: 'module', scripts: { test: 'node --test' } }), 'utf8');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('codex', 'cli', { domains: ['code'], deliverables: ['patch'] }),
    executor('workbuddy', 'cli', { domains: ['office'], deliverables: ['docx', 'pptx'], capabilities: ['reads', 'writes', 'office'] }),
    executor('model', 'model', { domains: ['code', 'office'], deliverables: ['patch', 'docx'] })
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['codex', 'workbuddy', 'model'] },
    workspace: dir
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const project = engine.importProject({ path: dir, name: '组队项目' }).project;

  const code = await engine.conversationMessage(engine.createConversation({ title: 'code', goal: 'code', agentIds: ['model'], projectId: project.id }).conversation.id, {
    text: '实现 slugify 纯函数并补单元测试', mode: 'multi', agentIds: ['model'], autoRun: false
  });
  const codeSteps = code.plan.steps;
  const implement = codeSteps.find(step => step.role === 'implement');
  const verify = codeSteps.find(step => step.role === 'verify');
  assert.ok(implement, '存在 implement 步骤');
  assert.ok(verify, '存在 verify 步骤');
  assert.ok(implement.scope.includes('src/**'), `实现步骤 scope 应含 src/**，实际 ${JSON.stringify(implement.scope)}`);
  assert.notEqual(verify.executorId, implement.executorId, '验收不能由被验收者自己做');
  assert.ok(verify.dependsOn.includes(implement.index), '验收步骤应依赖被验收的实现步骤');
  const verifyTicket = code.tickets.find(ticket => ticket.planStep === verify.index);
  assert.equal(verifyTicket.verify?.command, 'npm test', '验收步骤必须带真实命令回执');
  assert.equal(verifyTicket.verify?.timeoutMs, 600000, '长测试不能被 2 分钟默认超时杀掉');

  const office = await engine.conversationMessage(engine.createConversation({ title: 'office', goal: 'office', agentIds: ['model'], projectId: project.id }).conversation.id, {
    text: '写一份项目周报 docx 和汇报 pptx，包含进展、风险与计划', mode: 'multi', agentIds: ['model'], autoRun: false
  });
  const officeSteps = office.plan.steps;
  const document = officeSteps.find(step => step.role === 'document');
  assert.ok(document, '存在 document 步骤');
  assert.ok(document.scope.some(item => item.includes('docs') || item.includes('deliverables')), `文档 scope 应落到 docs/ 或 deliverables，实际 ${JSON.stringify(document.scope)}`);
  const documentTicket = office.tickets.find(ticket => ticket.planStep === document.index);
  assert.match(documentTicket.title, /docx|pptx/, '文档步骤标题必须点名交付物');
  const workScopes = officeSteps.filter(step => ['implement', 'document'].includes(step.role)).flatMap(step => step.scope);
  assert.equal(new Set(workScopes).size, workScopes.length, '实现/文档 scope 不能重叠');
});

test('真实名册没有 commands 能力时仍生成 verify 与真实命令', async t => {
  const dir = createTempDir('lagent-auto-team-real-roster-');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test' } }), 'utf8');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('claude-code', 'cli', { capabilities: ['reads', 'writes', 'terminal'] }),
    executor('codex', 'cli', { capabilities: ['reads', 'writes'] }),
    executor('model', 'model', { domains: ['code', 'office'], deliverables: ['patch', 'docx'], capabilities: ['reads', 'writes'] })
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['claude-code', 'codex', 'model'] },
    workspace: dir
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const project = engine.importProject({ path: dir, name: '真实名册' }).project;
  const result = await engine.conversationMessage(engine.createConversation({ title: '真实名册', goal: '真实名册', agentIds: ['model'], projectId: project.id }).conversation.id, {
    text: '实现 slugify 纯函数并补单元测试', mode: 'multi', agentIds: ['model'], autoRun: false
  });
  const implement = result.plan.steps.find(step => step.role === 'implement');
  const verify = result.plan.steps.find(step => step.role === 'verify');
  assert.ok(implement, '存在 implement 步骤');
  assert.ok(verify, '没有 commands 能力也要有 verify 步骤');
  assert.notEqual(verify.executorId, implement.executorId, '验收不能由实现者自己做');
  const verifyTicket = result.tickets.find(ticket => ticket.planStep === verify.index);
  assert.equal(verifyTicket.verify?.command, 'npm test');
});

test('WorkBuddy 探测失败时 autoTeam 不选它，办公任务回退到 model 写文档', async t => {
  const dir = createTempDir('lagent-auto-team-workbuddy-down-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('workbuddy', 'cli', { domains: ['office'], deliverables: ['docx', 'pptx'], capabilities: ['reads', 'writes', 'office'], probe: async () => ({ available: false, reason: '调试端口 9222 不可用' }) }),
    executor('codex', 'cli'),
    executor('claude-code', 'cli'),
    executor('model', 'model', { domains: ['code', 'office'], deliverables: ['patch', 'docx'] })
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['workbuddy', 'codex', 'claude-code', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const result = await engine.conversationMessage(engine.createConversation({ title: 'office-down', goal: 'office-down', agentIds: ['model'] }).conversation.id, {
    text: '写一份项目周报 docx 和汇报 pptx', mode: 'multi', agentIds: ['model'], autoRun: false
  });
  assert.ok(!result.tickets.some(ticket => ticket.executor === 'workbuddy'), 'WorkBuddy 未就绪时不能派单');
  const document = result.plan.steps.find(step => step.role === 'document');
  assert.ok(document, '办公任务仍要有文档步骤');
  assert.equal(document.executorId, 'model', '没有办公 Agent 时回退到 model');
  assert.ok(document.scope.includes('deliverables/**'));
  const documentTicket = result.tickets.find(ticket => ticket.planStep === document.index);
  assert.deepEqual([...documentTicket.officeArtifacts].sort(), ['docx', 'pptx']);
  assert.match(result.turn.notice, /WorkBuddy 未就绪.*model/);
  assert.ok(!result.plan.steps.some(step => step.role === 'implement'), '纯办公任务不能强行加代码实现');
  assert.ok(!result.turn.notice.includes('多 Agent 未启用'), '补充了验收协作方后不应再报多 Agent 未启用');
  assert.ok(result.turn.agentIds.length >= 2, '办公回退仍应有多个协作方参与');
});

test('mixed 办公回退只有一个外部 Agent 时，代码实现不能丢，代码和文档分别验收', async t => {
  const dir = createTempDir('lagent-auto-team-mixed-one-');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test' } }), 'utf8');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('claude-code', 'cli'),
    executor('codex', 'cli'),
    executor('workbuddy', 'cli', { domains: ['office'], deliverables: ['docx', 'pptx'], probe: async () => ({ available: false, reason: '调试端口 9222 不可用' }) }),
    executor('model', 'model', { domains: ['code', 'office'], deliverables: ['patch', 'docx'] })
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['claude-code', 'workbuddy', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) },
    workspace: dir
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const project = engine.importProject({ path: dir, name: 'mixed 单协作方' }).project;
  const result = await engine.conversationMessage(engine.createConversation({ title: 'mixed-one', goal: 'mixed-one', agentIds: ['model'], projectId: project.id }).conversation.id, {
    text: '实现导出接口，并写一份 docx 说明', mode: 'multi', agentIds: ['model'], autoRun: false
  });
  const implement = result.plan.steps.find(step => step.role === 'implement');
  const document = result.plan.steps.find(step => step.role === 'document');
  assert.ok(implement, '代码实现步骤不能因为 officeFallback 被删掉');
  assert.equal(implement.executorId, 'claude-code');
  assert.ok(implement.scope.includes('src/**'));
  assert.ok(document, '文档仍由 model 负责');
  assert.equal(document.executorId, 'model');
  assert.ok(document.scope.includes('deliverables/**'));
  const implementTicket = result.tickets.find(ticket => ticket.planStep === implement.index);
  const documentTicket = result.tickets.find(ticket => ticket.planStep === document.index);
  assert.equal(implementTicket.officeArtifacts, undefined);
  assert.deepEqual([...documentTicket.officeArtifacts], ['docx']);
  const verifies = result.plan.steps.filter(step => step.role === 'verify');
  const codeVerify = verifies.find(step => result.tickets.find(ticket => ticket.planStep === step.index)?.verify?.command === 'npm test');
  const docVerify = verifies.find(step => result.tickets.find(ticket => ticket.planStep === step.index)?.officeArtifacts?.includes('docx'));
  assert.ok(codeVerify, '代码步骤必须有 npm test 验收');
  assert.equal(result.tickets.find(ticket => ticket.planStep === codeVerify.index)?.verify?.timeoutMs, 600000);
  assert.ok(docVerify, '文档步骤必须有 artifacts 验收');
  assert.notEqual(docVerify.executorId, 'model', '文档验收不能由文档作者自己做');
  assert.match(result.turn.notice, /WorkBuddy 未就绪/);
  assert.match(result.turn.notice, /代码由 claude-code 负责/);
  assert.match(result.turn.notice, /model（Lagent）的 write_docx/);
  assert.ok(result.tickets.every(ticket => ticket.executor !== 'workbuddy'));
  assert.ok(result.tickets.every(ticket => ticket.executor !== 'codex'), '回退补验收方也必须遵守执行器策略');
});

test('办公任务即使名册里有 window，也不会把 window 派进计划；两条验收都检查 artifacts', async t => {
  const dir = createTempDir('lagent-auto-team-window-office-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('claude-code', 'cli'),
    executor('codex', 'cli'),
    executor('window', 'window', { capabilities: ['window'], domains: ['office'], deliverables: ['docx'] }),
    executor('workbuddy', 'cli', { domains: ['office'], deliverables: ['docx', 'pptx'], probe: async () => ({ available: false, reason: '调试端口 9222 不可用' }) }),
    executor('model', 'model', { domains: ['code', 'office'], deliverables: ['patch', 'docx'] })
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['claude-code', 'codex', 'window', 'workbuddy', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const result = await engine.conversationMessage(engine.createConversation({ title: 'window-office', goal: 'window-office', agentIds: ['model'] }).conversation.id, {
    text: '写一份项目周报 docx 和汇报 pptx', mode: 'multi', agentIds: ['model'], autoRun: false
  });
  assert.ok(result.tickets.every(ticket => ticket.executor !== 'window'), 'window 不能被自动组队派单');
  assert.ok(result.plan.steps.every(step => step.executorId !== 'window'), '计划步骤里不能出现 window');
  const document = result.plan.steps.find(step => step.role === 'document');
  assert.equal(document.executorId, 'model');
  assert.ok(document.scope.includes('deliverables/**'));
  assert.match(result.turn.notice, /WorkBuddy 未就绪/);
  assert.match(result.turn.notice, /9222/);
  const verifies = result.plan.steps.filter(step => step.role === 'verify');
  assert.equal(verifies.length, 2, '办公回退保留两条交叉验收');
  for (const verify of verifies) {
    const ticket = result.tickets.find(item => item.planStep === verify.index);
    assert.deepEqual([...ticket.officeArtifacts].sort(), ['docx', 'pptx'], '两条验收都要检查 docx/pptx');
    assert.equal(ticket.verify, null, '文档验收不能挂 npm test');
  }
});

test('mixed 任务里只有明确点名 docx/pptx 时才进 deliverables，普通说明文档仍走 docs', async t => {
  const dir = createTempDir('lagent-auto-team-mixed-office-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('codex', 'cli', { domains: ['code'], deliverables: ['patch'] }),
    executor('claude-code', 'cli', { domains: ['office'], deliverables: ['docx', 'pptx'], capabilities: ['reads', 'writes', 'office'] }),
    executor('model', 'model', { domains: ['code', 'office'], deliverables: ['patch', 'docx'] })
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['codex', 'claude-code', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const explicit = await engine.conversationMessage(engine.createConversation({ title: 'mixed-office', goal: 'mixed-office', agentIds: ['model'] }).conversation.id, {
    text: '实现导出接口，并写一份 docx 说明和 pptx 汇报', mode: 'multi', agentIds: ['model'], autoRun: false
  });
  const implement = explicit.plan.steps.find(step => step.role === 'implement');
  const document = explicit.plan.steps.find(step => step.role === 'document');
  assert.ok(implement.scope.includes('src/**'), '代码步骤不受办公交付物影响');
  assert.equal(explicit.tickets.find(ticket => ticket.planStep === implement.index)?.officeArtifacts, undefined, '代码步骤不应带办公交付物验收');
  assert.ok(document.scope.includes('deliverables/**'), `明确点名 Office 格式时进 deliverables，实际 ${JSON.stringify(document.scope)}`);
  const documentTicket = explicit.tickets.find(ticket => ticket.planStep === document.index);
  assert.deepEqual([...documentTicket.officeArtifacts].sort(), ['docx', 'pptx']);

  const plain = await engine.conversationMessage(engine.createConversation({ title: 'mixed-docs', goal: 'mixed-docs', agentIds: ['model'] }).conversation.id, {
    text: '实现导出接口，并补一份说明文档', mode: 'multi', agentIds: ['model'], autoRun: false
  });
  const plainDocument = plain.plan.steps.find(step => step.role === 'document');
  assert.ok(plainDocument.scope.includes('docs/**'), `没点名 Office 格式时仍走 docs，实际 ${JSON.stringify(plainDocument.scope)}`);
  assert.ok(!plainDocument.scope.includes('deliverables/**'));
  const plainTicket = plain.tickets.find(ticket => ticket.planStep === plainDocument.index);
  assert.equal(plainTicket.officeArtifacts, undefined);
});

test('office workspaceProfile：文档落 deliverables，verify 不跑 npm test', async t => {
  const dir = createTempDir('lagent-auto-team-office-');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'node --test' } }), 'utf8');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([
    executor('claude-code', 'cli', { capabilities: ['reads', 'writes'] }),
    executor('workbuddy', 'cli', { domains: ['office'], deliverables: ['docx', 'pptx'], capabilities: ['reads', 'writes', 'office'] }),
    executor('model', 'model', { domains: ['code', 'office'], deliverables: ['patch', 'docx'], capabilities: ['reads', 'writes'] })
  ]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['claude-code', 'workbuddy', 'model'] },
    workspace: dir
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const project = engine.importProject({ path: dir, name: '办公项目' }).project;
  engine.setWorkspaceProfile(project.id, 'office');
  const result = await engine.conversationMessage(engine.createConversation({ title: 'office', goal: 'office', agentIds: ['model'], projectId: project.id }).conversation.id, {
    text: '写一份项目周报 docx 和汇报 pptx，包含进展、风险与计划', mode: 'multi', agentIds: ['model'], autoRun: false
  });
  const document = result.plan.steps.find(step => step.role === 'document');
  const verify = result.plan.steps.find(step => step.role === 'verify');
  assert.ok(document, '存在 document 步骤');
  assert.ok(document.scope.includes('deliverables/**'), `文档 scope 应含 deliverables/**，实际 ${JSON.stringify(document.scope)}`);
  assert.notEqual(verify.executorId, document.executorId, '验收不能由文档作者自己做');
  const documentTicket = result.tickets.find(ticket => ticket.planStep === document.index);
  const verifyTicket = result.tickets.find(ticket => ticket.planStep === verify.index);
  assert.equal(documentTicket.verify, null, '文档步骤不能挂 npm test');
  assert.equal(verifyTicket.verify, null, 'office 验收步骤不能挂 npm test');
  assert.deepEqual([...documentTicket.officeArtifacts].sort(), ['docx', 'pptx']);
});
