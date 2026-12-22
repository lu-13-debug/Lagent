import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDomainPackService, normalizeDomainPack, domainPacksEnabled, planningContext, externalCliMapping,
  DOMAIN_PACK_SCHEMA, BUILTIN_DOMAIN_PACKS
} from './work/domain-packs.js';

// 带真正 kind 索引的轻量存储，匹配 workStore 的 get/put/list/delete 语义。
function store() {
  const buckets = new Map();
  const bucket = kind => { if (!buckets.has(kind)) buckets.set(kind, new Map()); return buckets.get(kind); };
  return {
    buckets,
    get: (kind, id) => bucket(kind).get(id) || null,
    put: (kind, record) => { bucket(kind).set(record.id, { ...record }); return record; },
    list: kind => [...bucket(kind).values()],
    delete: (kind, id) => bucket(kind).delete(id)
  };
}

function customPack(overrides = {}) {
  return {
    schema: DOMAIN_PACK_SCHEMA,
    id: 'legal-pack',
    name: '法务审阅包',
    version: '0.1.0',
    description: '合同条款审阅与风险提示',
    license: 'MIT',
    domain: 'legal',
    instructions: '逐条审阅合同条款，标出风险等级并给出修改建议，不提供正式法律意见。',
    deliverables: ['docx', 'report'],
    routing: { keywords: ['合同', '条款', '法务', '违约'], hints: ['风险提示'] },
    roster: { preferredExecutors: ['model', 'claude-code'], requiredCapabilities: ['reads'] },
    skills: [{ name: 'clause-review', description: '逐条审阅条款' }],
    agents: [{ name: 'legal-reviewer', executorId: 'claude-code', description: '只读审阅合同', permission: 'read', effort: 'high', instructions: ['标出风险条款'] }],
    qa: { constraints: ['标出风险条款与修改建议', '不编造法条'], verifyCommands: [], checks: ['逐条列出风险', { id: 'no-fabrication', label: '法条引用可核验' }] },
    ...overrides
  };
}

test('领域包默认关闭：列表 enabled:false 且动作 403；内置构型始终可校验', async () => {
  assert.equal(domainPacksEnabled({}), false);
  assert.equal(domainPacksEnabled({ LAGENT_DOMAIN_PACKS: '1' }), true);
  const service = createDomainPackService({ environment: {}, store: store() });
  assert.equal(service.enabled, false);
  assert.equal(service.status().enabled, false);
  assert.deepEqual(service.listPacks(), { enabled: false, schema: DOMAIN_PACK_SCHEMA, packs: [], builtinIds: ['office-pack', 'research-pack'] });
  assert.throws(() => service.install(customPack()), error => error.status === 403 && error.code === 'DOMAIN_PACKS_DISABLED');
  assert.throws(() => service.reassign({ ticketId: 't1', packId: 'office-pack' }), error => error.status === 403);
  await assert.rejects(() => service.route({ goal: '做周报' }), error => error.status === 403);
  assert.equal(Object.keys(BUILTIN_DOMAIN_PACKS).length, 2);
  assert.equal(BUILTIN_DOMAIN_PACKS['office-pack'].schema, DOMAIN_PACK_SCHEMA);
});

test('内置 office-pack / research-pack 提供规划注入、roster、QA 契约与外部 CLI 映射', () => {
  const service = createDomainPackService({ environment: { LAGENT_DOMAIN_PACKS: '1' }, store: store() });
  const list = service.listPacks();
  assert.equal(list.enabled, true);
  assert.deepEqual(list.packs.map(item => item.id).sort(), ['office-pack', 'research-pack']);
  assert.equal(list.packs.every(item => item.source === 'builtin'), true);

  const office = service.getPack('office-pack');
  assert.equal(office.pack.schema, DOMAIN_PACK_SCHEMA);
  assert.ok(office.pack.deliverables.includes('pptx'));
  assert.ok(office.pack.keywords.includes('周报'));
  assert.ok(office.planning.prompt.includes('办公交付包'));
  assert.ok(office.planning.prompt.includes('office-writer'));
  assert.ok(office.planning.constraints.length >= 1);
  assert.equal(office.mapping.skills.length, 2);
  assert.equal(office.mapping.agents[0].executorId, 'model');
  assert.match(office.mapping.note, /不改写|不修改/);
  assert.equal(office.qa.packId, 'office-pack');
  assert.ok(office.qa.original.constraints.length >= 3);
  assert.ok(office.qa.checks.some(item => item.id === 'readback'));

  const research = service.getPack('research-pack');
  assert.ok(research.planning.prompt.includes('调研分析包'));
  assert.ok(research.pack.roster.requiredCapabilities.includes('browser'));
  assert.ok(research.qa.checks.some(item => item.id === 'sources-listed'));
  assert.throws(() => service.remove('office-pack'), error => error.status === 403 && error.code === 'DOMAIN_PACK_BUILTIN');
  assert.throws(() => service.getPack('missing-pack'), error => error.status === 404);
});

test('安装校验复用插件市场规则：路径穿越/重复技能/非法版本/缺许可证/重名内置包均拒绝', () => {
  const pack = normalizeDomainPack(customPack());
  assert.equal(pack.id, 'legal-pack');
  assert.equal(pack.skills[0].path, 'skills/clause-review');
  assert.deepEqual(pack.qa.checks.map(item => item.id), ['check-1', 'no-fabrication']);

  assert.throws(() => normalizeDomainPack(customPack({ schema: 'wrong' })), error => error.status === 400 && error.code === 'DOMAIN_PACK_INVALID');
  assert.throws(() => normalizeDomainPack(customPack({ version: 'v1' })), error => error.status === 400);
  assert.throws(() => normalizeDomainPack(customPack({ license: '' })), error => error.status === 400);
  assert.throws(() => normalizeDomainPack(customPack({ skills: [{ name: 'clause-review', path: '../escape' }] })), error => error.status === 400);
  assert.throws(() => normalizeDomainPack(customPack({ skills: [{ name: 'dup' }, { name: 'dup', path: 'skills/dup2' }] })), error => error.status === 400);
  assert.throws(() => normalizeDomainPack(customPack({ agents: [{ name: 'a', executorId: 'Bad Executor!' }] })), error => error.status === 400);
  assert.throws(() => normalizeDomainPack(customPack({ instructions: '' })), error => error.status === 400);

  const storeImpl = store();
  const service = createDomainPackService({ environment: { LAGENT_DOMAIN_PACKS: '1' }, store: storeImpl, now: () => '2026-12-21T00:00:00.000Z' });
  const installed = service.install(customPack());
  assert.equal(installed.pack.source, 'installed');
  assert.equal(installed.pack.installedAt, '2026-12-21T00:00:00.000Z');
  assert.equal(installed.mapping.agents[0].id, 'legal-reviewer');
  assert.equal(service.listPacks().packs.length, 3);
  assert.equal(service.status().installedCount, 1);
  assert.throws(() => service.install(customPack({ id: 'office-pack', name: '重名' })), error => error.status === 409 && error.code === 'DOMAIN_PACK_CONFLICT');
  assert.equal(service.remove('legal-pack').removed, 'legal-pack');
  assert.equal(service.listPacks().packs.length, 2);
  assert.throws(() => service.remove('legal-pack'), error => error.status === 404);

  for (let index = 0; index < 20; index += 1) service.install(customPack({ id: `pack-${index}`, name: `包${index}`, skills: [{ name: `skill-${index}` }] }));
  assert.throws(() => service.install(customPack({ id: 'pack-over', name: '超限', skills: [{ name: 'skill-over' }] })), error => error.status === 429);
});

test('路由三层漏斗：规则 → 分类器 → LLM 仲裁，每次只选一个包并记录日志', async () => {
  const storeImpl = store();
  const calls = [];
  const arbiter = async input => {
    calls.push(input);
    return { packId: 'office-pack', confidence: 0.72, reason: '把材料整理成给老板看的汇报' };
  };
  const service = createDomainPackService({ environment: { LAGENT_DOMAIN_PACKS: '1' }, store: storeImpl, now: () => '2026-12-21T03:00:00.000Z', llmArbiter: arbiter });

  const rules = await service.route({ goal: '帮我做一份周报 PPT 汇报', ticketId: 't-office' });
  assert.equal(rules.packId, 'office-pack');
  assert.equal(rules.layer, 'rules');
  assert.ok(rules.confidence >= 0.55 && rules.confidence <= 0.95);
  assert.match(rules.reason, /关键词命中/);
  assert.equal(rules.onePackOnly, true);
  assert.ok(rules.planning.prompt.includes('办公交付包'));
  assert.equal(calls.length, 0, '规则命中不调用 LLM');

  const classifier = await service.route({ goal: '整理一份研究材料', analysis: { domain: 'research' } });
  assert.equal(classifier.packId, 'research-pack');
  assert.equal(classifier.layer, 'classifier');
  assert.ok(classifier.confidence >= 0.45 && classifier.confidence <= 0.85);
  assert.match(classifier.reason, /分类器/);
  assert.equal(calls.length, 0, '分类器命中不调用 LLM');

  const llm = await service.route({ goal: '把这些内容做成给老板看的东西', ticketId: 't-llm' });
  assert.equal(calls.length, 1);
  assert.equal(llm.packId, 'office-pack');
  assert.equal(llm.layer, 'llm');
  assert.equal(llm.confidence, 0.72);
  assert.match(llm.reason, /LLM 仲裁/);
  assert.equal(calls[0].packs.length, 2);
  assert.equal(llm.onePackOnly, true);

  const unclear = createDomainPackService({
    environment: { LAGENT_DOMAIN_PACKS: '1' }, store: storeImpl,
    llmArbiter: async () => ({ packId: 'does-not-exist', confidence: 0.4, reason: '不确定' })
  });
  const none = await unclear.route({ goal: '随便处理一下这个' });
  assert.equal(none.packId, null);
  assert.equal(none.needsClarification, true);
  assert.ok(none.ask);
  assert.equal(none.onePackOnly, true);

  const tracked = service.routes({ ticketId: 't-office' });
  assert.equal(tracked.routes.length, 1);
  assert.equal(tracked.routes[0].selectedPackId, 'office-pack');
  assert.equal(tracked.routes[0].layer, 'rules');
  assert.equal(tracked.routes[0].onePackOnly, true);
  assert.equal(service.status().routeCount >= 4, true);
  await assert.rejects(() => service.route({ goal: '   ' }), error => error.status === 400);
});

test('一键改派保留历史并切换规划注入；规划上下文与 QA 契约可直接被其他模块复用', async () => {
  const service = createDomainPackService({ environment: { LAGENT_DOMAIN_PACKS: '1' }, store: store(), now: () => '2026-12-21T04:00:00.000Z' });
  const routed = await service.route({ goal: '做一份周报', ticketId: 't1', projectId: 'p1' });
  assert.equal(routed.packId, 'office-pack');
  const reassigned = service.reassign({ ticketId: 't1', packId: 'research-pack', reason: '其实是行业调研', by: 'phone', goal: '行业调研对比' });
  assert.equal(reassigned.packId, 'research-pack');
  assert.equal(reassigned.previousPackId, 'office-pack');
  assert.equal(reassigned.layer, 'manual');
  assert.equal(reassigned.confidence, 1);
  assert.equal(reassigned.log.overridden, true);
  assert.equal(reassigned.log.by, 'phone');
  assert.equal(reassigned.onePackOnly, true);
  assert.ok(reassigned.planning.prompt.includes('调研分析包'));
  assert.ok(reassigned.planning.prompt.includes('researcher'));

  const history = service.routes({ ticketId: 't1' }).routes;
  assert.equal(history.length, 2);
  assert.equal(history[0].selectedPackId, 'research-pack');
  assert.equal(history[0].previousPackId, 'office-pack');
  assert.equal(history[0].overridden, true);
  assert.equal(history[1].selectedPackId, 'office-pack');
  assert.throws(() => service.reassign({ ticketId: 't1', packId: 'nope' }), error => error.status === 404);
  assert.throws(() => service.reassign({ packId: 'office-pack' }), error => error.status === 400);

  const pack = BUILTIN_DOMAIN_PACKS['office-pack'];
  const planning = planningContext(pack, { goal: '做月报' });
  assert.equal(planning.packId, 'office-pack');
  assert.ok(planning.prompt.includes('做月报'));
  assert.ok(planning.roster.agents.some(agent => agent.executorId === 'claude-code'));
  assert.deepEqual(planning.externalCli.skills.map(item => item.name), ['office-outline', 'office-readback']);
  const contract = service.qaContract('office-pack');
  assert.equal(contract.original.verifyCommands.length, 0);
  assert.ok(contract.original.constraints.some(item => item.includes('deliverables/')));
  assert.ok(contract.checks.length >= 3);
  const mapping = service.mapping('research-pack');
  assert.equal(mapping.packId, 'research-pack');
  assert.equal(mapping.agents.some(agent => agent.permission === 'read'), true);
  assert.equal(externalCliMapping(pack).agents[0].id, 'office-writer');
});
