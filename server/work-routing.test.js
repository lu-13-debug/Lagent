import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const executor = (id, kind) => ({
  id, name: id, kind, available: true, capabilities: ['reads', 'writes', 'commands'],
  validateInput: input => input,
  start: () => ({ status: 'completed', report: { summary: '' }, artifacts: {} }),
  get: () => null
});

test('路由接入规划：返回可解释结果并写入 decision_events', async t => {
  const dir = createTempDir('lagent-work-routing-');
  const store = new Store(dir);
  let seen = null;
  const engine = createWorkEngine(store, createExecutorRegistry([executor('claude-code', 'cli'), executor('model', 'model')]), () => {}, {
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' },
    policy: { allowedExecutors: ['claude-code', 'model'] },
    brain: { availability: () => ({ ok: true, model: 'test' }) },
    planner: async input => {
      seen = input;
      return { steps: [{ executorId: 'claude-code', text: '实现接口' }, { executorId: 'model', text: '写发布说明' }] };
    }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });

  const result = await engine.suggestPlan({ goal: '改完登录接口后写一份发布说明', executors: ['claude-code', 'model'] });
  assert.ok(result.routing);
  assert.ok(result.routing.chosenExecutor, '名册健康状态映射正确，必须有可执行器');
  assert.ok(Array.isArray(result.routing.candidates));
  assert.equal(typeof result.routing.confidence, 'number');
  assert.ok(seen?.routing);
  assert.ok(Array.isArray(seen.roster) && seen.roster.every(item => Number.isFinite(item.costTier)));

  const events = store.list('decision-event').filter(row => row.kind === 'routing');
  assert.equal(events.length, 1);
  assert.equal(events[0].chosenExecutor, result.routing.chosenExecutor);
  assert.equal(events[0].domain, 'mixed');
  assert.ok(events[0].taskHash);
  assert.ok(events[0].taskLabel.length <= 80);
  assert.ok(!JSON.stringify(events[0]).includes('改完登录接口后写一份发布说明 END'));
  assert.equal(result.routing.id, events[0].id);
  // 用户改选只补决策事件，不换已派出的工单。
  const overridden = engine.overrideRouting(result.routing.id, { executorId: 'model', reason: '工具不对' });
  assert.equal(overridden.overriddenTo, 'model');
  assert.equal(overridden.overrideReason, '工具不对');
  assert.equal(engine.overrideRouting('missing-id', { executorId: 'model' }), null);
});

test('启动恢复会清理过期决策事件，保留近期记录', async t => {
  const dir = createTempDir('lagent-work-routing-cleanup-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([executor('model', 'model')]), () => {}, { env: { ...process.env } });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const row = (id, daysAgo) => ({ id, ownerId: 'local', projectId: null, kind: 'routing', taskHash: id, taskLabel: id, createdAt: new Date(Date.now() - daysAgo * 86400000).toISOString() });
  store.put('decision-event', row('old', 120));
  store.put('decision-event', row('fresh', 3));
  engine.recover();
  const ids = store.list('decision-event').map(item => item.id);
  assert.deepEqual(ids, ['fresh']);
});

test('任务启动的路由预览可显式记录决策事件并支持改选', async t => {
  const dir = createTempDir('lagent-work-routing-preview-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([executor('model', 'model')]), () => {}, { env: { ...process.env } });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const routing = { candidates: [{ executorId: 'model', score: 0.9 }], chosenExecutor: 'model', reasonCodes: ['only-ready'], confidence: 0.82, requiresApproval: false };
  const id = engine.recordRouting('整理这周的会议记录', { domain: 'office', deliverable: 'document', risk: 'low' }, routing, null);
  assert.ok(id);
  const event = store.list('decision-event').find(row => row.id === id);
  assert.equal(event.kind, 'routing');
  assert.equal(event.chosenExecutor, 'model');
  assert.equal(event.domain, 'office');
  assert.ok(event.taskHash);
  assert.equal(event.task, undefined, '事件只存短标签，不存提示词原文');
  assert.ok(event.taskLabel.length <= 80);
  const overridden = engine.overrideRouting(id, { executorId: 'model', reason: '质量不行' });
  assert.equal(overridden.overrideReason, '质量不行');
});

test('项目工作区画像默认 auto，可切到 office，未知值回 auto', async t => {
  const dir = createTempDir('lagent-work-profile-');
  const projectDir = createTempDir('lagent-profile-project-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([executor('model', 'model')]), () => {}, { env: { ...process.env } });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); removeTempDir(projectDir); });
  const project = engine.importProject({ path: projectDir, name: '办公项目' }).project;
  assert.equal(project.workspaceProfile, 'auto');
  assert.equal(engine.setWorkspaceProfile(project.id, 'office').workspaceProfile, 'office');
  assert.equal(engine.getProject(project.id).workspaceProfile, 'office');
  assert.equal(engine.setWorkspaceProfile(project.id, 'nonsense').workspaceProfile, 'auto');
});

test('路由学习：项目事件影响成功率，关闭开关后名册不变', async t => {
  const dir = createTempDir('lagent-routing-learn-');
  const store = new Store(dir);
  const make = env => createWorkEngine(store, createExecutorRegistry([executor('model', 'model')]), () => {}, { env });
  const on = make({ ...process.env, LAGENT_ROUTING_LEARN: '1' });
  t.after(() => { on.close(); store.close(); removeTempDir(dir); });
  const project = on.importProject({ path: dir, name: 'demo' }).project;
  for (let index = 0; index < 20; index += 1) {
    store.put('decision-event', { id: `evt-${index}`, ownerId: 'local', projectId: project.id, kind: 'routing', taskHash: `t-${index}`, taskLabel: '写周报', domain: 'office', deliverable: 'docx', chosenExecutor: 'model', candidates: ['model'], outcome: 'failure', createdAt: new Date().toISOString() });
  }
  const base = on.agentRoster().find(agent => agent.id === 'model');
  const learned = on.learnRouting(on.agentRoster(), project.id, 'write-local').roster.find(agent => agent.id === 'model');
  assert.equal(learned.reliability.successRate, 0.45);
  assert.equal(base.reliability.successRate, null);
  const off = make({ ...process.env, LAGENT_ROUTING_LEARN: '0' });
  const unchecked = off.learnRouting(off.agentRoster(), project.id, 'write-local').roster.find(agent => agent.id === 'model');
  assert.equal(unchecked.reliability.successRate, null);
  off.close();
});

test('记住这个选择：写入项目偏好并校验执行器，可再删除', async t => {
  const dir = createTempDir('lagent-routing-preference-');
  const store = new Store(dir);
  const engine = createWorkEngine(store, createExecutorRegistry([executor('model', 'model')]), () => {}, { env: { ...process.env } });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const project = engine.importProject({ path: dir, name: 'demo' }).project;
  const saved = engine.rememberRoutingChoice(project.id, { domain: 'office', deliverable: 'docx', executorId: 'model' });
  assert.deepEqual(saved.routingPreferences.map(row => [row.domain, row.deliverable, row.executorId]), [['office', 'docx', 'model']]);
  assert.equal(engine.getProject(project.id).routingPreferences[0].executorId, 'model');
  assert.throws(() => engine.rememberRoutingChoice(project.id, { domain: 'office', executorId: 'missing' }), /执行器不存在/);
  const cleared = engine.forgetRoutingChoice(project.id, { domain: 'office', deliverable: 'docx' });
  assert.deepEqual(cleared.routingPreferences, []);
});
