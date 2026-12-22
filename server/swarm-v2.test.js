import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { buildSwarmPlan, createSwarmService, degradeSwarmResult, detectMergeConflicts, isSimpleGoal, scopesOverlap, SWARM_LIMITS } from './work/swarm-v2.js';
import { registerSwarmRoutes } from './work/swarm-routes.js';

const projects = {
  getProject(id) {
    if (id === 'p1') return { id: 'p1', name: '演示项目', path: '/tmp/p1' };
    throw Object.assign(new Error('项目不存在'), { status: 404 });
  }
};
const serviceOf = (environment = {}) => createSwarmService({ projects, environment, enabled: environment.LAGENT_SWARM_V2 === '1' || environment.LAGENT_PRESET === 'team' });

test('Swarm v2 默认关闭：状态 enabled:false，规划/冲突/降级 403', () => {
  const service = serviceOf({});
  assert.equal(service.status().enabled, false);
  assert.throws(() => service.analyze('p1', { goal: '做点事情' }), { status: 403 });
  assert.throws(() => service.conflicts({ workspaces: [] }), { status: 403 });
  assert.throws(() => service.degrade({}), { status: 403 });
  // Preset「团队」或显式开关任一生效。
  assert.equal(serviceOf({ LAGENT_SWARM_V2: '1' }).status().enabled, true);
  assert.equal(serviceOf({ LAGENT_PRESET: 'team' }).status().enabled, true);
});

test('简单任务默认单 Agent；复杂任务生成依赖图并强制带主智能体集成与测试步骤', () => {
  assert.equal(isSimpleGoal('把按钮文字改成确定'), true);
  assert.equal(isSimpleGoal('同时重构前端和后端接口并补充集成测试'), false);
  const service = serviceOf({ LAGENT_SWARM_V2: '1' });
  const single = service.analyze('p1', { goal: '修改变量名' });
  assert.equal(single.mode, 'single');
  assert.equal(single.steps.length, 1);
  assert.equal(single.isolation, 'shared');
  assert.equal(single.steps[0].executorId, 'model');

  const swarm = service.analyze('p1', { goal: '同时重构前端和后端接口并补充集成测试' });
  assert.equal(swarm.mode, 'swarm');
  assert.equal(swarm.isolation, 'worktree', '写任务默认 worktree 隔离');
  assert.equal(swarm.worktreeRequired, true);
  const integrate = swarm.steps.find(step => step.role === 'integrate');
  assert.ok(integrate, '必须存在集成与测试步骤');
  assert.equal(integrate.dependsOn.includes(0) && integrate.dependsOn.includes(1), true);
  assert.ok(swarm.warnings.some(item => item.includes('集成与测试步骤')));
  assert.ok(swarm.planInput.steps.length === swarm.steps.length);
  assert.equal(swarm.planInput.autoRun, false);
  assert.ok(swarm.steps.every(step => step.budgetTokens > 0));
  assert.ok(swarm.steps.reduce((sum, step) => sum + step.budgetTokens, 0) <= swarm.budget.totalTokens);

  // 调用方自带步骤时不再造默认步骤；缺集成步也会补齐。
  const provided = service.analyze('p1', { goal: '并行做三个模块', steps: [
    { title: '写文档', role: 'document', scope: ['docs/**'], executorId: 'claude-code' },
    { title: '写前端', role: 'implement', scope: ['web/**'], executorId: 'codex', dependsOn: [0] }
  ] });
  assert.equal(provided.steps.length, 3);
  assert.equal(provided.steps[2].role, 'integrate');
  assert.equal(provided.steps[0].executorId, 'claude-code');
});

test('并行范围冲突自动串行（scope 互斥），strict 模式 409；Preset 可关闭 worktree 隔离', () => {
  assert.equal(scopesOverlap(['src/**'], ['src/a.js']), true);
  assert.equal(scopesOverlap(['docs/**'], ['src/**']), false);
  assert.equal(scopesOverlap([], ['src/**']), true, '未声明范围按可能冲突处理');
  const base = { goal: '并行修改', solo: true, steps: [
    { title: '改 A', scope: ['src/a/**'], dependsOn: [] },
    { title: '改 B', scope: ['src/b/**'], dependsOn: [] },
    { title: '改 C', scope: ['src/c/**'], dependsOn: [] },
    { title: '集成并运行测试', role: 'integrate', scope: ['integration'], dependsOn: [0] }
  ] };
  const auto = buildSwarmPlan(base);
  assert.equal(auto.conflicts.length, 0, '同目录子路径视为同一模块，同层 steps 0/1/2 两两冲突应串行');
  assert.equal(auto.steps.length, 4);
  // 上方 steps 0/1/2 互相重叠（src/a 与 src/b 首段 src 相同），自动串行后不再并行。
  const normalized = buildSwarmPlan({ ...base, steps: [
    { title: '改 A', scope: ['src/a/**'], dependsOn: [] },
    { title: '改 B', scope: ['src/b/**'], dependsOn: [0] },
    { title: '写文档', role: 'document', scope: ['docs/**'], dependsOn: [] }
  ] });
  assert.equal(normalized.steps.length, 4);
  // 互不重叠的并行步骤可以同层。
  const parallel = buildSwarmPlan({ ...base, steps: [
    { title: '改前端', scope: ['web/**'], dependsOn: [] },
    { title: '改后端', scope: ['api/**'], dependsOn: [] }
  ] });
  assert.equal(parallel.conflicts.length, 0);
  assert.equal(parallel.steps[0].dependsOn.length, 0);
  assert.equal(parallel.steps[1].dependsOn.length, 0);
  // 明确重叠时自动加依赖；strict 直接拒绝。
  const overlapping = buildSwarmPlan({ ...base, steps: [
    { title: '改页面', scope: ['src/**'], dependsOn: [] },
    { title: '改接口', scope: ['src/api/**'], dependsOn: [] }
  ] });
  assert.equal(overlapping.conflicts.length, 1);
  assert.equal(overlapping.steps[1].dependsOn.includes(0), true);
  assert.throws(() => buildSwarmPlan({ ...base, strict: true, steps: [
    { title: '改页面', scope: ['src/**'], dependsOn: [] },
    { title: '改接口', scope: ['src/api/**'], dependsOn: [] }
  ] }), { status: 409 });
  const noWorktree = buildSwarmPlan({ ...base, presetSettings: { swarmWorktree: false } });
  assert.equal(noWorktree.isolation, 'shared');
  assert.ok(noWorktree.warnings.some(item => item.includes('Preset 已关闭 worktree 隔离')));
});

test('上限：步骤数、深度、并行数、预算；非法依赖 400', () => {
  const goal = '复杂任务';
  const tooMany = Array.from({ length: SWARM_LIMITS.maxSteps }, (_, index) => ({ title: `步骤 ${index}`, role: 'document', scope: [`dir${index}/**`], dependsOn: [] }));
  assert.throws(() => buildSwarmPlan({ goal, steps: tooMany }), { status: 400 });
  const tooDeep = Array.from({ length: SWARM_LIMITS.maxDepth + 1 }, (_, index) => ({ title: `步骤 ${index}`, role: 'document', scope: [`dir${index}/**`], dependsOn: index ? [index - 1] : [] }));
  assert.throws(() => buildSwarmPlan({ goal, steps: tooDeep }), { status: 400 });
  const budget = buildSwarmPlan({ goal, steps: [{ title: '一', scope: ['a/**'] }], budget: 5000 });
  assert.equal(budget.budget.totalTokens, 5000);
  assert.throws(() => buildSwarmPlan({ goal, steps: [{ title: '一', scope: ['a/**'] }], budget: SWARM_LIMITS.maxTokens + 1 }), { status: 400 });
  assert.throws(() => buildSwarmPlan({ goal, steps: [{ title: '一', dependsOn: [1] }, { title: '二' }] }), { status: 400 });
  assert.throws(() => buildSwarmPlan({ goal: '   ' }), { status: 400 });
});

test('合并冲突检测暂停、失败降级草稿明示与路由', async () => {
  const conflict = detectMergeConflicts([{ id: 'w1', files: ['src/a.js', 'readme.md'] }, { id: 'w2', files: ['src/a.js'] }, { id: 'w3', files: ['docs/x.md'] }]);
  assert.equal(conflict.pause, true);
  assert.deepEqual(conflict.conflicts, [{ a: 'w1', b: 'w2', files: ['src/a.js'] }]);
  assert.equal(detectMergeConflicts([{ id: 'w1', files: ['a.js'] }, { id: 'w2', files: ['b.js'] }]).pause, false);
  const draft = degradeSwarmResult({ goal: '做三件事', failedStep: { index: 1, title: '改接口' }, reason: '执行器不可用', steps: [{ status: 'completed' }, { status: 'failed' }, { status: 'waiting' }] });
  assert.equal(draft.status, 'draft');
  assert.equal(draft.degraded, true);
  assert.equal(draft.completedSteps, 1);
  assert.match(draft.notice, /1\/3/);

  const service = serviceOf({ LAGENT_PRESET: 'team' });
  const app = express();
  app.use(express.json());
  registerSwarmRoutes(app, { swarm: service });
  app.use((error, _req, res, _next) => res.status(error.status || 400).json({ error: error.message }));
  const layerOf = (routePath, method) => app.router.stack.find(layer => layer.route?.path === routePath && layer.route.methods?.[method.toLowerCase()]);
  const invoke = async (routePath, method = 'POST', req = {}) => {
    let output; let statusCode = 200;
    const res = { status(value) { statusCode = value; return this; }, json(value) { output = value; return this; } };
    const layer = layerOf(routePath, method);
    assert.ok(layer, `${method} ${routePath}`);
    const next = error => { if (error) res.status(error.status || 400).json({ error: error.message }); };
    try { await layer.route.stack[0].handle({ query: {}, params: {}, body: {}, ...req }, res, next); }
    catch (error) { next(error); }
    return { status: statusCode, body: output };
  };
  const status = await invoke('/api/work/swarm', 'GET');
  assert.equal(status.body.enabled, true);
  const analyzed = await invoke('/api/work/projects/:id/swarm/analyze', 'POST', { params: { id: 'p1' }, body: { goal: '同时重构前后端并测试' } });
  assert.equal(analyzed.body.mode, 'swarm');
  const conflicts = await invoke('/api/work/swarm/conflicts', 'POST', { body: { workspaces: [{ id: 'a', files: ['x'] }, { id: 'b', files: ['x'] }] } });
  assert.equal(conflicts.body.pause, true);
  const degraded = await invoke('/api/work/swarm/degrade', 'POST', { body: { goal: 'x', steps: [{ status: 'failed' }] } });
  assert.equal(degraded.body.status, 'draft');
  const missing = await invoke('/api/work/projects/:id/swarm/analyze', 'POST', { params: { id: 'nope' }, body: { goal: 'x' } });
  assert.equal(missing.status, 404);
});
