import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  createInboxService, inboxEnabled, classifyWorkFailure, approvalPayloadHash, RECOVERY_LABELS, INBOX_PRESETS
} from './work/inbox.js';
import { registerInboxRoutes } from './work/inbox-routes.js';

const NOW = Date.parse('2026-12-21T12:00:00.000Z');
const iso = offsetMs => new Date(NOW + offsetMs).toISOString();

function memoryStore() {
  const map = new Map();
  return {
    get: (kind, id) => map.get(`${kind}:${id}`) || null,
    put: (kind, record) => { map.set(`${kind}:${record.id}`, record); return record; },
    delete: (kind, id) => map.delete(`${kind}:${id}`),
    size: () => map.size
  };
}

function approvalRow(overrides = {}) {
  const base = {
    threadId: 'th-1',
    kind: 'ticket',
    title: '确认执行',
    summary: '等待确认后继续',
    options: ['allow_once', 'deny'],
    risk: 'low',
    status: 'pending',
    createdAt: iso(-60_000),
    expiresAt: NOW + 24 * 3600_000
  };
  return { id: 'ap-default', ...base, ...overrides };
}

function fakeApprovals(rows) {
  const store = new Map(rows.map(row => [row.id, { ...row }]));
  let resolves = 0;
  return {
    get resolves() { return resolves; },
    expireStale() {},
    list({ status = null, limit = 100 } = {}) {
      return [...store.values()].filter(row => !status || row.status === status).slice(0, limit).map(({ input: _input, ...pub }) => pub);
    },
    detail(id) {
      const row = store.get(id);
      if (!row) throw Object.assign(new Error('审批不存在'), { status: 404, code: 'APPROVAL_NOT_FOUND' });
      return { ...row };
    },
    get(id) {
      const row = store.get(id);
      if (!row) throw Object.assign(new Error('审批不存在'), { status: 404, code: 'APPROVAL_NOT_FOUND' });
      return row;
    },
    resolve(id, decision, { by = 'desktop' } = {}) {
      const row = store.get(id);
      if (!row || row.status !== 'pending') throw Object.assign(new Error('这条审批已经处理过了'), { status: 409, code: 'APPROVAL_ALREADY_SETTLED' });
      resolves++;
      Object.assign(row, { status: 'resolved', decision, decidedBy: by, resolvedAt: new Date(NOW).toISOString() });
      return { ...row };
    },
    expire(id, reason = '审批已失效') {
      const row = store.get(id);
      if (!row) throw Object.assign(new Error('审批不存在'), { status: 404, code: 'APPROVAL_NOT_FOUND' });
      if (!['expired', 'cancelled'].includes(row.status)) Object.assign(row, { status: 'expired', resolvedAt: new Date(NOW).toISOString(), resolutionNote: reason });
      return { ...row };
    }
  };
}

function fakeEngine() {
  const profiles = new Map();
  const applied = [];
  let seq = 0;
  return {
    profiles,
    applied,
    actionCalls: [],
    listProfiles: () => [...profiles.values()],
    saveProfile: input => {
      const row = { id: `profile-${++seq}`, ...input };
      profiles.set(row.id, row);
      return { ...row };
    },
    updateProfile: (id, input) => {
      const row = { ...profiles.get(id), ...input };
      profiles.set(id, row);
      return { ...row };
    },
    applyProfile: (id, input) => {
      applied.push({ id, input });
      return { profileId: id, ...input };
    },
    async action(id, action, input) {
      this.actionCalls.push({ id, action, input });
      return { id, action, accepted: true };
    }
  };
}

test('默认关闭：状态、列表与所有动作保持不可用', async () => {
  const service = createInboxService({ environment: {}, now: () => NOW });
  assert.equal(service.enabled, false);
  assert.equal(inboxEnabled({}), false);
  assert.equal(inboxEnabled({ LAGENT_INBOX: '1' }), true);
  assert.equal(service.status().enabled, false);
  assert.deepEqual(service.list(), { enabled: false, items: [], total: 0, counts: {}, slaBreached: 0 });
  assert.equal(service.failures().enabled, false);
  assert.throws(() => service.applyPreset('personal'), error => error.status === 403 && error.code === 'INBOX_DISABLED');
  assert.throws(() => service.completeStep({ step: 'model' }), error => error.status === 403);

  const app = express();
  app.use(express.json());
  registerInboxRoutes(app, { inbox: service });
  const layer = app.router.stack.find(item => item.route?.path === '/api/work/inbox/batch-approve' && item.route.methods.post);
  assert.ok(layer);
  const error = await new Promise(resolve => layer.route.stack[0].handle({ body: { ids: ['a'] }, query: {}, params: {} }, {}, cause => resolve(cause)));
  assert.equal(error.status, 403);
  assert.equal(error.code, 'INBOX_DISABLED');
});

test('跨项目聚合待审批、待确认、失败与预算，按优先级排序并做 SLA 升级', () => {
  const approvals = fakeApprovals([
    approvalRow({ id: 'ap-old', title: '两小时前的低风险写入', risk: 'low', createdAt: iso(-2 * 3600_000), input: { paths: ['src/a.ts'] } }),
    approvalRow({ id: 'ap-new', title: '刚到的中风险确认', risk: 'medium', createdAt: iso(-1000), input: { diff: '+ hello' } }),
    approvalRow({ id: 'ap-cmd', title: '运行命令', kind: 'command', risk: 'low', createdAt: iso(-500), input: { line: 'npm test' } })
  ]);
  const tickets = [
    { id: 't-fail', projectId: 'p1', title: '改导出', status: 'failed', updatedAt: iso(-1000), diagnosis: { code: 'MAX_TURNS', label: '回合或步数用尽', message: '到达步数上限' } },
    { id: 't-question', projectId: 'p1', title: '需要完全权限', status: 'awaiting_review', updatedAt: iso(-500), approvalSnapshot: { kind: 'permission' } },
    { id: 't-review', projectId: 'p2', title: '等你看一眼', status: 'awaiting_review', updatedAt: iso(-500) },
    { id: 't-budget', projectId: 'p2', title: '批量整理', status: 'failed', updatedAt: iso(-500), diagnosis: { message: '预算已触顶' } },
    { id: 't-done', projectId: 'p1', title: '完成了', status: 'completed', updatedAt: iso(-500) }
  ];
  const service = createInboxService({
    approvals, snapshot: () => tickets, environment: { LAGENT_INBOX: '1' }, now: () => NOW, slaMs: 3600_000, store: memoryStore()
  });
  const all = service.list();
  assert.equal(all.enabled, true);
  assert.equal(all.total, 7);
  assert.equal(all.slaBreached, 1);
  assert.deepEqual(all.counts, { approval: 3, failure: 1, question: 1, review: 1, budget: 1 });
  // 超时的低风险审批（40+60=100）与待提权问题（90）排在最前；命令审批与普通审批属于 approval。
  assert.equal(all.items[0].id, 'ap-old');
  assert.equal(all.items[0].escalated, true);
  assert.equal(all.items[1].type, 'question');
  assert.equal(all.items[1].priority, 90);
  const cmd = all.items.find(item => item.id === 'ap-cmd');
  assert.equal(cmd.isCommand, true);
  assert.equal(cmd.batchApprovable, false);
  const failed = all.items.find(item => item.id === 't-fail');
  assert.equal(failed.category, 'planning');
  assert.equal(failed.defaultAction, 'split');
  assert.equal(all.items.find(item => item.id === 't-budget').type, 'budget');
  assert.equal(all.items.some(item => item.id === 't-done'), false);

  const p2 = service.list({ projectId: 'p2' });
  assert.deepEqual(p2.items.map(item => item.id).sort(), ['t-budget', 't-review']);
  const onlyBudget = service.list({ type: 'budget' });
  assert.deepEqual(onlyBudget.items.map(item => item.id), ['t-budget']);
});

test('批量低风险批准：逐项校验、命令与高影响拒绝、附带差异预览', () => {
  const approvals = fakeApprovals([
    approvalRow({ id: 'ok-low', risk: 'low', input: { paths: ['src/a.ts'], diff: '+ const a = 1;' } }),
    approvalRow({ id: 'cmd', kind: 'command', risk: 'low', input: { line: 'git status' } }),
    approvalRow({ id: 'medium', risk: 'medium', input: { summary: '中风险' } }),
    approvalRow({ id: 'secret', kind: 'secret', risk: 'low', input: { name: 'OPENAI_API_KEY' } }),
    approvalRow({ id: 'no-option', risk: 'low', options: ['deny'], input: {} })
  ]);
  const service = createInboxService({ approvals, environment: { LAGENT_INBOX: '1' }, now: () => NOW, store: memoryStore() });
  const result = service.batchApprove({ ids: ['ok-low', 'cmd', 'medium', 'secret', 'no-option', 'missing'], by: 'tester' });
  assert.equal(result.approved, 1);
  const byId = Object.fromEntries(result.results.map(item => [item.id, item]));
  assert.equal(byId['ok-low'].ok, true);
  assert.equal(byId['ok-low'].decision, 'allow_once');
  assert.match(byId['ok-low'].preview.diff, /const a = 1/);
  assert.equal(byId.cmd.code, 'BATCH_COMMAND_FORBIDDEN');
  assert.equal(byId.cmd.preview.command, 'git status');
  assert.equal(byId.medium.code, 'BATCH_RISK_TOO_HIGH');
  assert.equal(byId.secret.code, 'BATCH_HIGH_IMPACT');
  assert.equal(byId['no-option'].code, 'APPROVAL_OPTION_UNSUPPORTED');
  assert.equal(byId.missing.code, 'APPROVAL_NOT_FOUND');
  assert.equal(approvals.get('ok-low').status, 'resolved');
  assert.equal(approvals.get('cmd').status, 'pending');
  assert.equal(approvals.get('medium').status, 'pending');
  assert.equal(approvals.resolves, 1);
  assert.throws(() => service.batchApprove({ ids: [] }), error => error.status === 400);
  assert.throws(() => service.batchApprove({ ids: Array.from({ length: 51 }, (_, index) => `id-${index}`) }), error => error.status === 400);
});

test('审批硬安全：决策卡、载荷哈希绑定、执行前状态重验与幂等键', () => {
  const approvals = fakeApprovals([
    approvalRow({ id: 'ap-target', ticketId: 't-1', kind: 'command', risk: 'high', title: '清理构建目录', input: { line: 'rm -rf build', paths: ['build'], estimatedCostUsd: 0.12 } }),
    approvalRow({ id: 'ap-history', kind: 'command', risk: 'high', title: '上一次清理', status: 'resolved', decision: 'deny', resolvedAt: iso(-3600_000) }),
    approvalRow({ id: 'ap-direct', risk: 'low', input: { paths: ['src/b.ts'] } })
  ]);
  const ticket = { status: 'awaiting_review' };
  const service = createInboxService({ approvals, ticketOf: id => (id === 't-1' && ticket ? ticket : null), environment: { LAGENT_INBOX: '1' }, now: () => NOW, store: memoryStore() });

  const card = service.decisionCard('ap-target');
  assert.equal(card.command, 'rm -rf build');
  assert.equal(card.reversible, false);
  assert.equal(card.estimatedCostUsd, 0.12);
  assert.deepEqual(card.files, ['build']);
  assert.match(card.impact, /命令/);
  assert.equal(card.history.length, 1);
  assert.equal(card.history[0].id, 'ap-history');
  assert.equal(card.payloadHash, approvalPayloadHash({ line: 'rm -rf build', paths: ['build'], estimatedCostUsd: 0.12 }));

  const hash = card.payloadHash;
  assert.throws(() => service.resolveApproval('ap-target', 'allow_once', { expectedPayloadHash: 'bad-hash' }), error => error.status === 409 && error.code === 'PAYLOAD_MISMATCH');
  // 载荷未变但工单已经结束：执行前状态重验拦下。
  ticket.status = 'completed';
  assert.throws(() => service.resolveApproval('ap-target', 'allow_once', { expectedPayloadHash: hash }), error => error.status === 409 && error.code === 'STATE_CHANGED');
  assert.equal(approvals.get('ap-target').status, 'pending');
  ticket.status = 'awaiting_review';

  assert.throws(() => service.resolveApproval('ap-direct', 'allow_always'), error => error.status === 400);
  const first = service.resolveApproval('ap-direct', 'allow_once', { by: 'phone' });
  assert.equal(first.applied, true);
  assert.equal(first.idempotent, false);
  assert.equal(first.approval.decision, 'allow_once');
  assert.equal('input' in first.approval, false);
  const second = service.resolveApproval('ap-direct', 'allow_once', { by: 'phone' });
  assert.equal(second.applied, false);
  assert.equal(second.idempotent, true);
  assert.equal(second.idempotencyKey, first.idempotencyKey);
  assert.equal(approvals.resolves, 1);
  assert.throws(() => service.resolveApproval('ap-missing', 'deny'), error => error.status === 404);
});

test('收件箱审批决议触发副作用：单条、幂等重复与批量均到达执行方，失败时过期', () => {
  const approvals = fakeApprovals([
    approvalRow({ id: 'ap-allow', ticketId: 't-allow', input: { paths: ['src/a.ts'] } }),
    approvalRow({ id: 'ap-deny', ticketId: 't-deny', input: { paths: ['src/b.ts'] } }),
    approvalRow({ id: 'ap-batch', ticketId: 't-batch', input: { paths: ['src/c.ts'] } }),
    approvalRow({ id: 'ap-fail', ticketId: 't-fail', input: { paths: ['src/d.ts'] } })
  ]);
  const calls = [];
  const service = createInboxService({
    approvals,
    applyDecision: settled => {
      if (settled.id === 'ap-fail') throw new Error('执行器已退出');
      calls.push({ id: settled.id, kind: settled.kind, ticketId: settled.ticketId, decision: settled.decision });
    },
    environment: { LAGENT_INBOX: '1' }, now: () => NOW, store: memoryStore()
  });
  const first = service.resolveApproval('ap-allow', 'allow_once', { by: 'phone' });
  assert.equal(first.applied, true);
  const repeat = service.resolveApproval('ap-allow', 'allow_once', { by: 'phone' });
  assert.equal(repeat.applied, false);
  assert.equal(repeat.idempotent, true);
  service.resolveApproval('ap-deny', 'deny');
  const batch = service.batchApprove({ ids: ['ap-batch'] });
  assert.equal(batch.approved, 1);
  assert.deepEqual(calls, [
    { id: 'ap-allow', kind: 'ticket', ticketId: 't-allow', decision: 'allow_once' },
    { id: 'ap-deny', kind: 'ticket', ticketId: 't-deny', decision: 'deny' },
    { id: 'ap-batch', kind: 'ticket', ticketId: 't-batch', decision: 'allow_once' }
  ]);
  assert.throws(() => service.resolveApproval('ap-fail', 'allow_once'), /执行器已退出/);
  assert.equal(approvals.get('ap-fail').status, 'expired', '副作用失败不能假装批准成功');
  assert.equal(approvals.detail('ap-fail').status, 'expired');
});

test('失败分类、诊断统计与需确认的局部恢复动作', async () => {
  const cases = [
    [{ diagnosis: { code: 'NEED_CLARIFY', message: '需求不明确，有歧义' } }, 'understanding', 'manual'],
    [{ diagnosis: { code: 'MAX_TURNS', label: '回合或步数用尽' } }, 'planning', 'split'],
    [{ diagnosis: { message: '分工失败：没有可用执行器' } }, 'division', 'switch_executor'],
    [{ diagnosis: { code: 'PARSE_ERROR', label: '输出解析失败' } }, 'tool', 'retry'],
    [{ diagnosis: { message: '交接契约缺少验收命令' } }, 'handoff', 'rework'],
    [{ diagnosis: { code: 'ACCEPTANCE_FAILED', label: '验收未通过' } }, 'acceptance', 'rework'],
    [{ diagnosis: { code: 'AUTH_FAILED', label: '凭据或权限校验失败' } }, 'environment', 'manual'],
    [{ diagnosis: { code: 'NETWORK', label: '网络或上游服务异常' } }, 'environment', 'retry'],
    [{ diagnosis: { message: 'token 预算已超限' } }, 'budget', 'degrade']
  ];
  for (const [input, category, action] of cases) {
    const result = classifyWorkFailure(input);
    assert.equal(result.category, category, JSON.stringify(input));
    assert.equal(result.defaultAction, action, JSON.stringify(input));
    assert.equal(result.auto, false);
    assert.equal(result.requiresConfirmation, true);
    assert.equal(result.defaultActionLabel, RECOVERY_LABELS[action]);
  }

  const tickets = [
    { id: 't1', projectId: 'p1', title: 'AUTH 失败', status: 'failed', updatedAt: iso(-1000), diagnosis: { code: 'AUTH_FAILED', message: 'invalid api key sk-1234567890abcdef' } },
    { id: 't2', projectId: 'p1', title: '步数用尽', status: 'failed', updatedAt: iso(-500), diagnosis: { code: 'MAX_TURNS', message: '到达步数上限' } },
    { id: 't3', projectId: 'p2', title: '被阻塞', status: 'blocked', updatedAt: iso(-500), diagnosis: { code: 'HANDOFF_MISSING', message: '交接产物缺失' } }
  ];
  const engine = fakeEngine();
  const service = createInboxService({ snapshot: () => tickets, ticketOf: id => tickets.find(item => item.id === id) || null, engine, environment: { LAGENT_INBOX: '1' }, now: () => NOW, store: memoryStore() });
  const diagnostics = service.failures({ projectId: 'p1' });
  assert.equal(diagnostics.total, 2);
  assert.deepEqual(diagnostics.counts, { environment: 1, planning: 1 });
  assert.equal(JSON.stringify(diagnostics).includes('sk-1234567890abcdef'), false);

  const hint = await service.recover({ ticketId: 't2' });
  assert.equal(hint.requiresConfirmation, true);
  assert.equal(hint.applied, false);
  assert.equal(hint.action, 'split');
  assert.equal(engine.actionCalls.length, 0);

  const manual = await service.recover({ ticketId: 't2', action: 'switch_executor', executorId: 'codex', confirm: true, by: 'tester' });
  assert.equal(manual.applied, true);
  assert.deepEqual(engine.actionCalls[0], { id: 't2', action: 'retry', input: { executorId: 'codex' } });

  const notAuto = await service.recover({ ticketId: 't2', action: 'split', confirm: true });
  assert.equal(notAuto.applied, false);
  assert.equal(notAuto.requiresManual, true);
  assert.equal(engine.actionCalls.length, 1);
  await assert.rejects(() => service.recover({ ticketId: 't2', action: 'switch_executor', confirm: true }), error => error.status === 400);
  await assert.rejects(() => service.recover({ ticketId: 'missing', confirm: true }), error => error.status === 404);
});

test('失败恢复路由：返回建议与执行结果而不是空对象', async () => {
  const tickets = [{ id: 't-fail', projectId: 'p1', title: '网络异常', status: 'failed', diagnosis: { code: 'NETWORK', message: '上游超时' } }];
  const engine = fakeEngine();
  const service = createInboxService({ snapshot: () => tickets, ticketOf: id => tickets.find(item => item.id === id) || null, engine, environment: { LAGENT_INBOX: '1' }, now: () => NOW, store: memoryStore() });
  const app = express();
  app.use(express.json());
  registerInboxRoutes(app, { inbox: service });
  const layer = app.router.stack.find(item => item.route?.path === '/api/work/inbox/failures/:ticketId/recover' && item.route.methods.post);
  assert.ok(layer);
  const call = async body => {
    let output;
    const res = { status() { return this; }, json(value) { output = value; return this; } };
    await layer.route.stack[0].handle({ body, params: { ticketId: 't-fail' }, query: {} }, res, error => { throw error; });
    return output;
  };
  const hint = await call({});
  assert.equal(hint.enabled, true);
  assert.equal(hint.requiresConfirmation, true);
  assert.equal(hint.action, 'retry');
  assert.equal(engine.actionCalls.length, 0);
  const applied = await call({ confirm: true });
  assert.equal(applied.applied, true);
  assert.equal(applied.action, 'retry');
  assert.equal(engine.actionCalls.length, 1);
  assert.equal(engine.actionCalls[0].id, 't-fail');
  assert.equal(engine.actionCalls[0].action, 'retry');
});

test('三个一键 Preset 经配置档创建/更新/应用，首次启动 3 步向导持久化且拒绝保存密钥', () => {
  const engine = fakeEngine();
  const store = memoryStore();
  const environment = { LAGENT_INBOX: '1', LAGENT_SWARM_V2: '0', LAGENT_QA_ENGINE: '0' };
  const service = createInboxService({ engine, store, environment, now: () => NOW });

  const list = service.presets();
  assert.deepEqual(list.presets.map(item => item.id), ['personal', 'team', 'secure']);
  assert.deepEqual(Object.keys(INBOX_PRESETS).sort(), ['personal', 'secure', 'team']);

  const team = service.applyPreset('team');
  assert.equal(team.profile.name, '预设 · 小团队');
  assert.equal(team.profile.policy.requireApproval, true);
  assert.equal(team.profile.policy.budgets.maxConcurrent, 4);
  assert.equal(team.profile.settings.permission, 'workspace');
  assert.equal(engine.applied.length, 1);
  assert.equal(team.restartRequired.some(item => item.flag === 'LAGENT_SWARM_V2' && item.desired === '1'), true);
  // 再次应用更新同一个配置档，不重复占名额。
  const teamAgain = service.applyPreset('team', { projectId: 'p1', apply: false });
  assert.equal(teamAgain.profile.id, team.profile.id);
  assert.equal(engine.profiles.size, 1);
  assert.equal(engine.applied.length, 1);

  const secure = service.applyPreset('secure', { projectId: 'p1' });
  assert.equal(secure.profile.settings.permission, 'read');
  assert.equal(secure.profile.policy.allowedExecutors.includes('claude-code'), false);
  assert.equal(secure.profile.policy.budgets.maxConcurrent, 1);
  assert.equal(engine.applied.at(-1).input.projectId, 'p1');
  assert.throws(() => service.applyPreset('unknown'), error => error.status === 404);

  assert.equal(service.onboarding().completed, false);
  assert.equal(service.onboarding().currentStep, 'preset');
  assert.throws(() => service.completeStep({ step: 'unknown' }), error => error.status === 400);
  assert.throws(() => service.completeStep({ step: 'model', data: { apiKey: 'sk-should-not-store' } }), error => error.code === 'ONBOARDING_SECRET_REJECTED');
  assert.throws(() => service.completeStep({ step: 'model', data: { PASSWORD: 'x' } }), error => error.code === 'ONBOARDING_SECRET_REJECTED');

  const afterPreset = service.completeStep({ step: 'preset', data: { presetId: 'team' } });
  assert.equal(afterPreset.currentStep, 'model');
  assert.equal(afterPreset.data.presetId, 'team');
  assert.equal(engine.profiles.size, 2);
  const afterModel = service.completeStep({ step: 'model', data: { providerId: 'deepseek', model: 'deepseek-v4', effort: 'high' } });
  assert.equal(afterModel.currentStep, 'agents');
  assert.equal(afterModel.data.model, 'deepseek-v4');
  const done = service.completeStep({ step: 'agents', data: { agents: ['codex'], permission: 'workspace' } });
  assert.equal(done.completed, true);
  assert.equal(done.currentStep, null);
  assert.deepEqual(done.data.agents, ['codex']);
  // 新实例读同一份存储，进度仍在。
  const reloaded = createInboxService({ store, environment, now: () => NOW });
  assert.equal(reloaded.onboarding().completed, true);
  assert.equal(reloaded.onboarding().data.model, 'deepseek-v4');
  const reset = reloaded.resetOnboarding();
  assert.equal(reset.completed, false);
  assert.equal(reset.currentStep, 'preset');
  assert.ok(reloaded.presets().presets.find(item => item.id === 'team').applied?.profileId);
  assert.equal(store.size() >= 1, true);
});
