import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  auditOriginalConstraints, buildEvidenceBundle, buildMergeReadyChecklist, buildReworkInstruction,
  classifyQaFailure, coversText, createQaEngine, normalizeHandoffContract, QA_MAX_REWORK_HARD
} from './work/qa-engine.js';
import { registerQaRoutes } from './work/qa-routes.js';

const onEnv = { LAGENT_QA_ENGINE: '1' };
const vlmEnv = { LAGENT_QA_ENGINE: '1', LAGENT_VLM_CHECK: '1' };

test('验收引擎默认关闭：状态 enabled:false，核对/运行/返工/证据/Merge 清单 403', async () => {
  const qa = createQaEngine({ environment: {}, enabled: false });
  assert.equal(qa.status().enabled, false);
  assert.equal(qa.status().vlmEnabled, false);
  assert.throws(() => qa.audit({ original: { goal: 'x' }, handoff: {}, reportText: '' }), { status: 403 });
  await assert.rejects(qa.run({ goal: 'x' }), { status: 403 });
  assert.throws(() => qa.rework({}), { status: 403 });
  assert.throws(() => qa.evidence({}), { status: 403 });
  assert.throws(() => qa.mergeReady({}), { status: 403 });
});

test('结构化交接契约与约束逐条核对：未覆盖项拦截为 ACCEPTED_BUT_WRONG，覆盖完整才通过', () => {
  const handoff = normalizeHandoffContract({
    goal: '修复登录接口并补测试',
    constraints: ['必须保持响应字段 user_id 不变'],
    prohibitions: ['不要修改数据库表结构'],
    verifyCommands: ['npm test'],
    evidencePaths: ['reports/login.md'],
    openQuestions: ['是否需要兼容旧 token？'],
    changedFiles: ['src/login.js', 'test/login.test.js']
  });
  assert.equal(handoff.constraints[0], '必须保持响应字段 user_id 不变');
  assert.throws(() => normalizeHandoffContract({}), { status: 400 });
  assert.equal(coversText('已确认：必须保持响应字段 user_id 不变', '必须保持响应字段 user_id 不变'), true);
  assert.equal(coversText('改了登录接口', '不要修改数据库表结构'), false);

  const partial = auditOriginalConstraints({
    original: { goal: '修复登录接口并补测试', constraints: ['必须保持响应字段 user_id 不变'], prohibitions: ['不要修改数据库表结构'], verifyCommands: ['npm test'] },
    handoff: { ...handoff, prohibitions: [] },
    reportText: '已修复登录，响应字段 user_id 保持不变，npm test 通过'
  });
  assert.equal(partial.passed, false);
  assert.equal(partial.status, 'needs_rework');
  assert.equal(partial.intercept, 'ACCEPTED_BUT_WRONG');
  assert.deepEqual(partial.uncovered.map(entry => entry.kind), ['prohibition']);

  const full = auditOriginalConstraints({
    original: { goal: '修复登录接口并补测试', constraints: ['必须保持响应字段 user_id 不变'], prohibitions: ['不要修改数据库表结构'], verifyCommands: ['npm test'] },
    handoff,
    reportText: '已修复登录，响应字段 user_id 保持不变，未改数据库表结构，npm test 通过'
  });
  assert.equal(full.passed, true);
  assert.equal(full.intercept, null);
  assert.equal(full.coverage.every(entry => entry.covered), true);
});

test('验收流水线：确定性脚本失败分类、模型审查拒绝、人工闸门；VLM 默认关闭并有参考基线才检查', async () => {
  const qa = createQaEngine({ environment: onEnv, modelReview: async () => ({ verdict: 'accept' }) });
  const original = { constraints: ['保留 user_id'], verifyCommands: ['npm test'] };
  const handoff = { goal: '修复', constraints: ['保留 user_id'], prohibitions: [], verifyCommands: ['npm test'] };
  const passed = await qa.run({ goal: '修复', original, handoff, reportText: '保留 user_id，npm test 通过', scriptResults: [{ name: '测试', command: 'npm test', exitCode: 0, output: 'ok' }, { name: '构建', command: 'npm run build', exitCode: 0, output: 'ok' }] });
  assert.equal(passed.status, 'passed');
  assert.equal(passed.accepted, true);
  const visualOff = passed.stages.find(stage => stage.stage === 'visual');
  assert.equal(visualOff.status, 'skipped');

  const failedRun = await qa.run({
    goal: '修复', original, handoff, reportText: '保留 user_id，npm test 通过',
    scriptResults: [{ name: '测试', command: 'npm test', exitCode: 1, output: 'AssertionError: expected 200' }, { name: '构建', command: 'npm run build', output: 'Timed out after 30s', timedOut: true }],
    visual: { enabled: true, baseline: ['base.png'], screenshot: { hash: 'x' }, judge: async () => ({ match: false, issues: ['按钮错位'] }) }
  });
  assert.equal(failedRun.status, 'failed');
  assert.equal(failedRun.accepted, false);
  assert.equal(failedRun.failures.some(failure => failure.code === 'SCRIPT_FAILED' && failure.category === 'script'), true);
  assert.equal(failedRun.failures.some(failure => failure.code === 'TIMEOUT' && failure.category === 'timeout'), true);
  assert.equal(failedRun.stages.find(stage => stage.stage === 'visual').status, 'skipped', '默认关闭 VLM 时不调用视觉审查');
  assert.equal(failedRun.stages.find(stage => stage.stage === 'manual').status, 'pending');

  const rejecting = await qa.run({ goal: '修复', original, handoff, reportText: '保留 user_id，npm test 通过', reviewer: async () => ({ verdict: 'reject', issues: ['没有写迁移说明'] }) });
  assert.equal(rejecting.status, 'failed');
  assert.equal(rejecting.failures[0].code, 'MODEL_REJECTED');
  assert.match(rejecting.failures[0].message, /迁移说明/);

  const manual = await qa.run({ goal: '修复', original, handoff, reportText: '保留 user_id，npm test 通过', manualRequired: true, reviewer: async () => ({ verdict: 'accept' }) });
  assert.equal(manual.status, 'needs_human');
  assert.equal(manual.accepted, false);
  assert.equal(manual.stages.find(stage => stage.stage === 'manual').status, 'pending');

  assert.equal(classifyQaFailure({ stage: 'deterministic', output: 'ENOENT: no such file deliverables/a.docx' }).code, 'MISSING_ARTIFACT');
  assert.equal(classifyQaFailure({ stage: 'deterministic', output: 'EACCES permission denied' }).category, 'environment');
  assert.equal(classifyQaFailure({ stage: 'visual', output: 'layout mismatch' }).code, 'VISUAL_MISMATCH');

  // 视觉检查开启：缺基线跳过；提供基线与截图时调用 judge；不一致判失败。
  const vlm = createQaEngine({ environment: vlmEnv });
  assert.equal(vlm.status().vlmEnabled, true);
  const noBaseline = await vlm.run({ goal: '修复', original, handoff, reportText: '保留 user_id，npm test 通过', visual: { enabled: true, judge: async () => ({ match: true }) } });
  assert.equal(noBaseline.stages.find(stage => stage.stage === 'visual').status, 'skipped');
  assert.match(noBaseline.stages.find(stage => stage.stage === 'visual').detail, /缺少参考基线/);
  let judged = 0;
  const visualFail = await vlm.run({
    goal: '修复', original, handoff, reportText: '保留 user_id，npm test 通过',
    visual: { enabled: true, baseline: ['baseline.png'], renderer: async () => ({ hash: 'shot-1' }), judge: async input => { judged += 1; assert.ok(input.screenshot && Array.isArray(input.baseline) && input.baseline.length === 1); return { match: false, issues: ['表格溢出'] }; } }
  });
  assert.equal(judged, 1);
  assert.equal(visualFail.stages.find(stage => stage.stage === 'visual').status, 'failed');
  assert.equal(visualFail.failures.some(failure => failure.code === 'VISUAL_MISMATCH'), true);
  const visualPass = await vlm.run({
    goal: '修复', original, handoff, reportText: '保留 user_id，npm test 通过',
    visual: { enabled: true, baseline: ['baseline.png'], screenshot: { hash: 'shot-1' }, judge: async () => ({ match: true }) }
  });
  assert.equal(visualPass.status, 'passed');
});

test('返工指令：默认最多 2 轮、硬上限 5 轮，超限转人工；证据包脱敏与 Merge-ready 清单', () => {
  const audit = { uncovered: [{ kind: 'prohibition', item: '不要修改数据库表结构' }] };
  const failures = [{ code: 'SCRIPT_FAILED', message: 'npm test 失败' }];
  const first = buildReworkInstruction({ audit, failures, round: 1, goal: '修复登录' });
  assert.equal(first.status, 'rework');
  assert.equal(first.maxRounds, 2);
  assert.equal(first.remaining, 1);
  assert.match(first.instruction, /【返工 · 第 1 轮】/);
  assert.match(first.instruction, /不要修改数据库表结构/);
  assert.match(first.instruction, /npm test 失败/);
  const second = buildReworkInstruction({ audit, failures, round: 2 });
  assert.equal(second.maxRounds, 2);
  const third = buildReworkInstruction({ audit, failures, round: 3 });
  assert.equal(third.exceeded, true);
  assert.equal(third.status, 'escalate');
  const wide = buildReworkInstruction({ audit, failures, round: 2, maxRounds: 99 });
  assert.equal(wide.maxRounds, QA_MAX_REWORK_HARD);
  assert.equal(wide.exceeded, false);

  const evidence = buildEvidenceBundle({
    ticketId: 't1', commands: [{ command: 'npm test', exitCode: 0, output: 'ok' }, { command: 'npm run build', exitCode: 1, output: 'failed sk-abcdefgh12345678' }],
    diff: '+ const key = "sk-abcdefgh12345678";\n+ Authorization: Bearer supersecrettoken',
    hashes: { 'dist/app.js': 'abc123' }, approvals: [{ id: 'a1', decision: 'allow_once' }], screenshots: [{ name: 'slide-1.png', digest: 'sha-1' }]
  });
  assert.equal(evidence.commands.length, 2);
  assert.equal(evidence.hashes['dist/app.js'], 'abc123');
  assert.doesNotMatch(evidence.diff, /sk-abcdefgh12345678|supersecrettoken/);
  assert.ok(evidence.commands[1].outputDigest.length === 64);

  const auditPass = auditOriginalConstraints({ original: { goal: 'x' }, handoff: { goal: 'x' }, reportText: 'x 完成' });
  const qaPass = { status: 'passed' };
  const ready = buildMergeReadyChecklist({ audit: auditPass, qa: qaPass, evidence, worktree: { committed: true, dirty: false, conflicts: 0 } });
  assert.equal(ready.mergeReady, true);
  assert.equal(ready.items.every(item => item.ok), true);
  const blocked = buildMergeReadyChecklist({ audit: { passed: false, uncovered: [{}, {}] }, qa: { status: 'failed' }, evidence: { commands: [], hashes: {}, approvals: [{ id: 'a', decision: 'pending' }] }, worktree: { committed: true, dirty: true, conflicts: 2 } });
  assert.equal(blocked.mergeReady, false);
  assert.equal(blocked.items.find(item => item.id === 'constraints_covered').ok, false);
  assert.equal(blocked.items.find(item => item.id === 'approvals_resolved').ok, false);
  assert.equal(blocked.items.find(item => item.id === 'worktree_clean').ok, false);
});

test('验收路由：状态、核对、工单运行、返工回派与 Merge-ready', async () => {
  const qa = createQaEngine({
    environment: onEnv,
    loadTicket: id => {
      if (id !== 't1') throw Object.assign(new Error('工单不存在'), { status: 404 });
      return { ticket: { id: 't1', goal: '修复登录', command: '修复登录', summary: '已保留 user_id 并通过 npm test', constraints: ['保留 user_id'], verifyCommands: ['npm test'] }, reports: [{ summary: '保留 user_id，npm test 通过' }] };
    }
  });
  const dispatched = [];
  const app = express();
  app.use(express.json());
  registerQaRoutes(app, { qa, dispatchRework: async (ticketId, instruction) => { dispatched.push({ ticketId, instruction }); } });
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
  const status = await invoke('/api/work/qa', 'GET');
  assert.equal(status.body.enabled, true);
  assert.equal(status.body.maxRework, 2);
  const ran = await invoke('/api/work/tickets/:id/qa/run', 'POST', { params: { id: 't1' }, body: { scriptResults: [{ name: '测试', command: 'npm test', exitCode: 0, output: 'ok' }] } });
  assert.equal(ran.body.status, 'passed');
  const rework = await invoke('/api/work/tickets/:id/qa/rework', 'POST', { params: { id: 't1' }, body: { apply: true, round: 1, failures: [{ code: 'SCRIPT_FAILED', message: '失败' }], audit: { uncovered: [] } } });
  assert.equal(rework.body.applied, true);
  assert.equal(dispatched.length, 1);
  assert.match(dispatched[0].instruction, /【返工 · 第 1 轮】/);
  const exceeded = await invoke('/api/work/tickets/:id/qa/rework', 'POST', { params: { id: 't1' }, body: { round: 3 } });
  assert.equal(exceeded.status, 409);
  const missing = await invoke('/api/work/tickets/:id/qa/run', 'POST', { params: { id: 'nope' }, body: {} });
  assert.equal(missing.status, 404);
  const evidence = await invoke('/api/work/qa/evidence', 'POST', { body: { commands: [{ command: 'npm test', exitCode: 0 }] } });
  assert.equal(evidence.body.commands.length, 1);
  const off = createQaEngine({ environment: {}, enabled: false });
  const offApp = express();
  offApp.use(express.json());
  registerQaRoutes(offApp, { qa: off });
  const offLayer = offApp.router.stack.find(layer => layer.route?.path === '/api/work/qa/audit');
  let code = 200; let body = null;
  offLayer.route.stack[0].handle({ body: {} }, { status(v) { code = v; return this; }, json(v) { body = v; return this; } }, error => { if (error) { code = error.status; body = { error: error.message }; } });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(code, 403);
  assert.match(body.error, /未开启/);
});
