import { normalizeManifest, safePluginName, safeVersion, safeRelativePath } from './market/manifest.js';

// 领域专家包 v1（lagent.domain-pack/0.1，默认关闭 LAGENT_DOMAIN_PACKS=1）：
// 内置办公 office-pack 与调研 research-pack；路由三层漏斗（规则 → 分类器 → LLM 仲裁，含置信度/理由/一键改派/日志）；
// 每次只选一个包，规划 prompt 注入领域包摘要、约束与 roster；QA 契约交给验收引擎；
// 外部 CLI 通过 skills/agents 清单映射接入；安装校验复用插件市场 manifest 规则。
export const DOMAIN_PACK_FLAG = 'LAGENT_DOMAIN_PACKS';
export const DOMAIN_PACK_SCHEMA = 'lagent.domain-pack/0.1';
export const DOMAIN_PACK_LIMIT = 20;

export const domainPacksEnabled = environment => String(environment?.[DOMAIN_PACK_FLAG] ?? '').trim() === '1';

const fail = (message, status = 400, code = 'DOMAIN_PACK_ERROR') => Object.assign(new Error(message), { status, code });
const text = (value, max = 1000) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const list = (value, maxItems = 40, maxLen = 80) => Array.isArray(value)
  ? [...new Set(value.map(item => text(item, maxLen)).filter(Boolean))].slice(0, maxItems)
  : [];
const clone = value => JSON.parse(JSON.stringify(value));
const SLUG = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const EXECUTOR_ID = /^[a-z0-9][a-z0-9_-]{0,59}$/;
const DELIVERABLE = /^[a-z0-9][a-z0-9._-]{0,39}$/;
const PERMISSIONS = ['read', 'workspace', 'full'];
const EFFORT = /^[a-z]{2,10}$/;

function normalizeSkill(raw, index) {
  const body = typeof raw === 'string' ? { name: raw } : raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!body) throw fail(`第 ${index + 1} 个领域技能配置无效`, 400);
  const name = text(body.name, 64);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) throw fail(`领域技能名「${name}」不合法`, 400, 'DOMAIN_PACK_INVALID');
  const path = safeRelativePath(text(body.path, 200) || `skills/${name}`);
  return { name, description: text(body.description, 400), path };
}

function normalizeAgent(raw, index) {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!body) throw fail(`第 ${index + 1} 个领域 Agent 配置无效`, 400);
  const name = text(body.name, 64);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) throw fail(`领域 Agent 名「${name}」不合法`, 400, 'DOMAIN_PACK_INVALID');
  const executorId = text(body.executorId, 60);
  if (!EXECUTOR_ID.test(executorId)) throw fail(`领域 Agent「${name}」缺少合法 executorId`, 400, 'DOMAIN_PACK_INVALID');
  const permission = body.permission === undefined ? 'workspace' : body.permission;
  if (!PERMISSIONS.includes(permission)) throw fail(`领域 Agent「${name}」permission 仅支持 read/workspace/full`, 400, 'DOMAIN_PACK_INVALID');
  const effort = body.effort === undefined ? '' : text(body.effort, 20);
  if (effort && !EFFORT.test(effort)) throw fail(`领域 Agent「${name}」effort 无效`, 400, 'DOMAIN_PACK_INVALID');
  return {
    name,
    executorId,
    description: text(body.description, 400),
    permission,
    ...(effort ? { effort } : {}),
    instructions: list(body.instructions, 20, 300)
  };
}

export function normalizeDomainPack(raw) {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  if (body.schema !== DOMAIN_PACK_SCHEMA) throw fail(`领域包 schema 必须为 ${DOMAIN_PACK_SCHEMA}`, 400, 'DOMAIN_PACK_INVALID');
  const id = safePluginName(text(body.id, 64));
  const version = safeVersion(text(body.version, 40));
  const name = text(body.name, 80);
  if (!name) throw fail('领域包必须声明名称 name', 400, 'DOMAIN_PACK_INVALID');
  const description = text(body.description, 1000);
  const license = text(body.license, 80);
  if (!license) throw fail('领域包必须声明 license', 400, 'DOMAIN_PACK_INVALID');
  const domain = text(body.domain, 40) || 'general';
  const instructions = text(body.instructions, 6000);
  if (!instructions) throw fail('领域包必须包含 instructions 领域说明', 400, 'DOMAIN_PACK_INVALID');
  const deliverables = (Array.isArray(body.deliverables) ? body.deliverables : []).slice(0, 20).map(item => text(item, 40));
  for (const item of deliverables) if (!DELIVERABLE.test(item)) throw fail(`领域包交付物「${item}」无效`, 400, 'DOMAIN_PACK_INVALID');
  const routingRaw = body.routing && typeof body.routing === 'object' && !Array.isArray(body.routing) ? body.routing : {};
  const keywords = list([...(Array.isArray(routingRaw.keywords) ? routingRaw.keywords : []), ...(Array.isArray(body.keywords) ? body.keywords : [])], 80, 40);
  const routing = { keywords, ...(list(routingRaw.hints, 20, 80).length ? { hints: list(routingRaw.hints, 20, 80) } : {}) };
  const rosterRaw = body.roster && typeof body.roster === 'object' && !Array.isArray(body.roster) ? body.roster : {};
  const preferredExecutors = (Array.isArray(rosterRaw.preferredExecutors) ? rosterRaw.preferredExecutors : []).slice(0, 12).map(item => text(item, 60));
  for (const item of preferredExecutors) if (!EXECUTOR_ID.test(item)) throw fail(`领域包 roster 执行器「${item}」无效`, 400, 'DOMAIN_PACK_INVALID');
  const roster = {
    preferredExecutors: [...new Set(preferredExecutors)],
    requiredCapabilities: list(rosterRaw.requiredCapabilities, 12, 40),
    notes: text(rosterRaw.notes, 600)
  };
  const skills = (Array.isArray(body.skills) ? body.skills : []).slice(0, 30).map(normalizeSkill);
  const agents = (Array.isArray(body.agents) ? body.agents : []).slice(0, 20).map(normalizeAgent);
  for (const group of [skills.map(item => item.name), agents.map(item => item.name)]) {
    if (new Set(group).size !== group.length) throw fail('领域包技能或 Agent 名称不能重复', 400, 'DOMAIN_PACK_INVALID');
  }
  const qaRaw = body.qa && typeof body.qa === 'object' && !Array.isArray(body.qa) ? body.qa : {};
  const constraints = list(qaRaw.constraints, 30, 300);
  const verifyCommands = list(qaRaw.verifyCommands, 10, 300);
  const checks = (Array.isArray(qaRaw.checks) ? qaRaw.checks : []).slice(0, 30).map((item, index) => {
    const entry = typeof item === 'string' ? { label: item } : item && typeof item === 'object' && !Array.isArray(item) ? item : null;
    if (!entry) throw fail(`第 ${index + 1} 个领域 QA 检查项无效`, 400, 'DOMAIN_PACK_INVALID');
    const label = text(entry.label, 300);
    if (!label) throw fail(`第 ${index + 1} 个领域 QA 检查项缺少 label`, 400, 'DOMAIN_PACK_INVALID');
    return { id: text(entry.id, 60) || `check-${index + 1}`, label, ...(text(entry.constraint, 300) ? { constraint: text(entry.constraint, 300) } : {}) };
  });
  const qa = { constraints, checks, verifyCommands };
  // 复用插件市场校验：名称/版本/许可证/技能名与路径（禁止穿越、敏感目录）必须通过同一套规则。
  normalizeManifest({
    schema: 1,
    name: id,
    version,
    displayName: name,
    description: description || name,
    author: text(body.author, 80),
    license,
    tags: list(body.tags, 8, 24),
    components: {
      skills: skills.map(skill => ({ name: skill.name, path: skill.path, description: skill.description })),
      commands: [],
      mcp: []
    }
  });
  return {
    schema: DOMAIN_PACK_SCHEMA,
    id,
    name,
    version,
    description,
    license,
    author: text(body.author, 80),
    domain,
    instructions,
    deliverables: [...new Set(deliverables)],
    routing,
    roster,
    skills,
    agents,
    qa
  };
}

export function externalCliMapping(pack) {
  return {
    packId: pack.id,
    skills: pack.skills.map(skill => ({ name: skill.name, path: skill.path, description: skill.description, exposure: `skills/${skill.path.replace(/\/+$/, '')}` })),
    agents: pack.agents.map(agent => ({
      id: agent.name,
      executorId: agent.executorId,
      role: agent.description,
      permission: agent.permission,
      ...(agent.effort ? { effort: agent.effort } : {}),
      instructions: agent.instructions
    })),
    note: '外部 CLI 以 skills/agents 清单映射接入；不改写任何全局 CLI 配置。'
  };
}

export function packQaContract(pack) {
  return {
    packId: pack.id,
    version: pack.version,
    original: {
      goal: pack.instructions.split('\n')[0].slice(0, 300) || pack.name,
      constraints: [...pack.qa.constraints, ...pack.qa.checks.map(check => check.constraint || check.label)].filter(Boolean),
      prohibitions: [],
      verifyCommands: [...pack.qa.verifyCommands]
    },
    checks: clone(pack.qa.checks)
  };
}

export function planningContext(pack, { goal = '' } = {}) {
  const mapping = externalCliMapping(pack);
  const rosterHint = {
    preferredExecutors: [...pack.roster.preferredExecutors],
    requiredCapabilities: [...pack.roster.requiredCapabilities],
    notes: pack.roster.notes,
    agents: mapping.agents.map(agent => ({ name: agent.id, executorId: agent.executorId, role: agent.role, permission: agent.permission }))
  };
  const lines = [
    `【领域包 · ${pack.name}（${pack.id}@${pack.version}）】`,
    pack.instructions.slice(0, 1600),
    pack.deliverables.length ? `交付物：${pack.deliverables.join('、')}` : '',
    pack.qa.constraints.length ? `必须满足的约束：\n${pack.qa.constraints.map(item => `- ${item}`).join('\n')}` : '',
    pack.qa.checks.length ? `验收检查：\n${pack.qa.checks.map(item => `- ${item.label}`).join('\n')}` : '',
    rosterHint.agents.length ? `可用领域角色：\n${rosterHint.agents.map(agent => `- ${agent.name}（执行器 ${agent.executorId}，权限 ${agent.permission}）：${agent.role}`).join('\n')}` : '',
    goal ? `本次目标：${goal.slice(0, 800)}` : ''
  ].filter(Boolean);
  return {
    packId: pack.id,
    version: pack.version,
    prefix: `【领域包 · ${pack.name} v${pack.version}】`,
    summary: pack.instructions.slice(0, 1200),
    constraints: [...pack.qa.constraints],
    checks: clone(pack.qa.checks),
    deliverables: [...pack.deliverables],
    roster: rosterHint,
    externalCli: mapping,
    prompt: lines.join('\n')
  };
}

const OFFICE_PACK_RAW = {
  schema: DOMAIN_PACK_SCHEMA,
  id: 'office-pack',
  name: '办公交付包',
  version: '0.1.0',
  description: '面向周报、汇报 PPT、表格与 Word/PDF 文档的办公交付专家包；强调先页纲/表头再生成、落盘可读与打开核对。',
  license: 'MIT',
  author: 'Lagent',
  domain: 'office',
  instructions: '你负责把业务材料整理成可直接使用的办公交付物（docx / pptx / xlsx / pdf）。先确认受众、结论和必须出现的数据，再给出大纲或表头；每个结论要有依据，不编造数字。文件统一写到 deliverables/，生成后重新打开核对页数、段落或单元格。',
  deliverables: ['docx', 'pptx', 'xlsx', 'pdf', 'message'],
  routing: { keywords: ['周报', '汇报', 'ppt', '幻灯片', '演示文稿', '表格', 'excel', 'xlsx', 'word', 'docx', '会议纪要', '邮件', '调研报告', '说明书', '汇报材料', '月报', 'pdf'], hints: ['先列大纲', '办公文档'] },
  roster: { preferredExecutors: ['model', 'codex', 'claude-code'], requiredCapabilities: ['office'], notes: '复杂版式优先本机模型/Codex；只读评审交给 claude-code。' },
  skills: [
    { name: 'office-outline', description: '把目标整理成页纲、表头或文档结构', path: 'skills/office-outline' },
    { name: 'office-readback', description: '生成后重新打开交付物核对页数/段落/单元格', path: 'skills/office-readback' }
  ],
  agents: [
    { name: 'office-writer', executorId: 'model', description: '生成与修改办公文件', permission: 'workspace', effort: 'medium', instructions: ['先大纲再生成', '交付物写入 deliverables/'] },
    { name: 'office-reviewer', executorId: 'claude-code', description: '核对版式与数据一致性', permission: 'read', effort: 'medium', instructions: ['只读检查', '列出文件与问题'] }
  ],
  qa: {
    constraints: ['交付物必须落在 deliverables/ 目录并可被打开读取', '结论中的数字与来源材料一致，不编造', '先结构大纲再生成最终文件'],
    verifyCommands: [],
    checks: [
      { id: 'deliverable-present', label: '交付物文件存在且在 deliverables/ 内' },
      { id: 'readback', label: '重新打开交付物核对页数/段落/单元格数量', constraint: '生成后重新打开核对' },
      { id: 'numbers-grounded', label: '报告中的数字有来源依据' }
    ]
  }
};

const RESEARCH_PACK_RAW = {
  schema: DOMAIN_PACK_SCHEMA,
  id: 'research-pack',
  name: '调研分析包',
  version: '0.1.0',
  description: '面向选型、竞品、开源方案与可行性调研；先列问题与来源，区分事实与推测，输出带引用来源的报告。',
  license: 'MIT',
  author: 'Lagent',
  domain: 'research',
  instructions: '你负责做可核验的调研与对比。先列出研究问题与检索范围，再收集来源（链接、版本、日期），区分已证实事实、推断与未知。输出对比表与建议，附来源清单；无法验证的内容明确标注，不虚构引用。',
  deliverables: ['report', 'markdown', 'xlsx', 'docx'],
  routing: { keywords: ['调研', '对比', '选型', '竞品', '可行性', '研究', '方案评估', '开源', '文献', '综述', 'benchmark', 'research', 'evaluate'], hints: ['引用来源', '对比表'] },
  roster: { preferredExecutors: ['model', 'claude-code', 'opencode'], requiredCapabilities: ['reads', 'browser'], notes: '需要浏览时优先支持 browser 的执行器；综合与引用核对可由只读 Agent 完成。' },
  skills: [
    { name: 'research-synthesis', description: '把来源整理成事实/推断/未知三类与对比表', path: 'skills/research-synthesis' },
    { name: 'citation-check', description: '逐条核对引用与原文来源', path: 'skills/citation-check' }
  ],
  agents: [
    { name: 'researcher', executorId: 'model', description: '拆解问题与汇总报告', permission: 'read', effort: 'high', instructions: ['先列问题', '标明来源与日期'] },
    { name: 'verifier', executorId: 'claude-code', description: '核对引用与事实一致性', permission: 'read', effort: 'medium', instructions: ['只读核验', '指出无法验证的结论'] }
  ],
  qa: {
    constraints: ['报告附来源清单（名称/链接/日期）', '明确区分事实、推断与未知', '不虚构引用或不存在的版本'],
    verifyCommands: [],
    checks: [
      { id: 'sources-listed', label: '报告包含来源清单', constraint: '报告附来源清单' },
      { id: 'fact-vs-inference', label: '区分事实与推测' },
      { id: 'no-fabricated-citation', label: '引用可核验，无编造来源' }
    ]
  }
};

export const BUILTIN_DOMAIN_PACKS = Object.freeze({
  'office-pack': normalizeDomainPack(OFFICE_PACK_RAW),
  'research-pack': normalizeDomainPack(RESEARCH_PACK_RAW)
});

const tokensOf = textValue => String(textValue || '').toLowerCase();
const hitCount = (haystack, words) => (Array.isArray(words) ? words : []).reduce((count, word) => haystack.includes(String(word).toLowerCase()) ? count + 1 : count, 0);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function publicPack(pack, extra = {}) {
  return {
    schema: pack.schema,
    id: pack.id,
    name: pack.name,
    version: pack.version,
    description: pack.description,
    license: pack.license,
    author: pack.author,
    domain: pack.domain,
    instructions: pack.instructions,
    deliverables: pack.deliverables,
    routing: clone(pack.routing),
    keywords: pack.routing.keywords,
    roster: pack.roster,
    skills: pack.skills,
    agents: pack.agents,
    qa: pack.qa,
    ...extra
  };
}

export function createDomainPackService({ store = null, environment = {}, enabled, llmArbiter = null, now = () => new Date().toISOString() } = {}) {
  const on = enabled === undefined ? domainPacksEnabled(environment) : enabled === true;
  let routeSeq = 0;
  const requireOn = () => { if (!on) throw fail('领域专家包未启用（LAGENT_DOMAIN_PACKS=1）', 403, 'DOMAIN_PACKS_DISABLED'); };
  const rowList = kind => { try { return store?.list?.(kind) || []; } catch { return []; } };
  const rowGet = (kind, id) => { try { return store?.get?.(kind, id) || null; } catch { return null; } };
  const rowPut = (kind, record) => { try { store?.put?.(kind, record); return record; } catch { return record; } };
  const rowDelete = (kind, id) => { try { store?.delete?.(kind, id); } catch { /* 忽略存储错误。 */ } };

  function allPacks() {
    const installed = rowList('domain-pack').map(row => publicPack(row, { installed: true, source: row.source || 'installed', installedAt: row.installedAt || null }));
    const builtins = Object.values(BUILTIN_DOMAIN_PACKS).map(pack => publicPack(pack, { installed: false, source: 'builtin' }));
    return [...builtins, ...installed];
  }

  function fullPack(id) {
    const key = text(id, 64);
    if (Object.prototype.hasOwnProperty.call(BUILTIN_DOMAIN_PACKS, key)) return BUILTIN_DOMAIN_PACKS[key];
    const row = rowGet('domain-pack', key);
    return row ? publicPack(row) : null;
  }

  function status() {
    return {
      enabled: on,
      flag: DOMAIN_PACK_FLAG,
      schema: DOMAIN_PACK_SCHEMA,
      builtinIds: Object.keys(BUILTIN_DOMAIN_PACKS),
      installedCount: rowList('domain-pack').length,
      routeCount: rowList('domain-route').length
    };
  }

  function listPacks() {
    return {
      enabled: on,
      schema: DOMAIN_PACK_SCHEMA,
      packs: on ? allPacks() : [],
      builtinIds: Object.keys(BUILTIN_DOMAIN_PACKS)
    };
  }

  function getPack(id) {
    requireOn();
    const pack = fullPack(id);
    if (!pack) throw fail('领域包不存在', 404, 'DOMAIN_PACK_NOT_FOUND');
    const builtin = Object.prototype.hasOwnProperty.call(BUILTIN_DOMAIN_PACKS, pack.id);
    return { enabled: true, pack: publicPack(pack, { installed: !builtin, source: builtin ? 'builtin' : 'installed' }), mapping: externalCliMapping(pack), planning: planningContext(pack), qa: packQaContract(pack) };
  }

  function install(raw) {
    requireOn();
    const pack = normalizeDomainPack(raw);
    if (Object.prototype.hasOwnProperty.call(BUILTIN_DOMAIN_PACKS, pack.id)) throw fail(`领域包 id「${pack.id}」与内置包重名`, 409, 'DOMAIN_PACK_CONFLICT');
    const existing = rowList('domain-pack');
    if (!existing.some(row => row.id === pack.id) && existing.length >= DOMAIN_PACK_LIMIT) throw fail(`最多安装 ${DOMAIN_PACK_LIMIT} 个领域包`, 429, 'DOMAIN_PACK_LIMIT');
    const record = { ...pack, source: 'installed', installedAt: now() };
    rowPut('domain-pack', record);
    return { enabled: true, pack: publicPack(record, { installed: true, source: 'installed', installedAt: record.installedAt }), mapping: externalCliMapping(pack) };
  }

  function remove(id) {
    requireOn();
    const key = text(id, 64);
    if (Object.prototype.hasOwnProperty.call(BUILTIN_DOMAIN_PACKS, key)) throw fail('内置领域包不能删除', 403, 'DOMAIN_PACK_BUILTIN');
    if (!rowGet('domain-pack', key)) throw fail('领域包不存在', 404, 'DOMAIN_PACK_NOT_FOUND');
    rowDelete('domain-pack', key);
    return { enabled: true, removed: key };
  }

  function scorePacks(goal, analysis = {}) {
    const haystack = tokensOf(goal);
    const domain = text(analysis?.domain, 40).toLowerCase();
    const deliverable = text(analysis?.deliverable, 40).toLowerCase();
    return allPacks().map(pack => {
      const hits = hitCount(haystack, pack.routing.keywords);
      const hintHits = hitCount(haystack, pack.routing.hints);
      const domainMatch = domain && (domain === pack.domain || (pack.id === 'office-pack' && ['office', 'mixed'].includes(domain))) ? 1 : 0;
      const deliverableMatch = deliverable && pack.deliverables.includes(deliverable) ? 1 : 0;
      const capNeeded = (pack.roster.requiredCapabilities || []).length;
      const score = Math.round((hits * 2 + hintHits + domainMatch * 1.5 + deliverableMatch) * 100) / 100;
      return { pack, hits, hintHits, domainMatch, deliverableMatch, score, capNeeded };
    });
  }

  function logRoute(record) {
    const entry = {
      id: record.id,
      at: record.at,
      seq: ++routeSeq,
      goal: text(record.goal, 400),
      ticketId: text(record.ticketId, 100) || null,
      projectId: text(record.projectId, 100) || null,
      source: text(record.source, 30) || 'api',
      selectedPackId: record.selectedPackId || null,
      previousPackId: record.previousPackId || null,
      layer: record.layer,
      confidence: record.confidence,
      reason: text(record.reason, 400),
      scores: record.scores || [],
      onePackOnly: true,
      overridden: record.overridden === true,
      ...(record.by ? { by: text(record.by, 80) } : {}),
      ...(record.error ? { error: text(record.error, 200) } : {})
    };
    rowPut('domain-route', entry);
    return entry;
  }

  function routeLogId() {
    return `route-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  async function route({ goal, analysis = {}, ticketId, projectId, source = 'api' } = {}) {
    requireOn();
    const goalText = text(goal, 2000);
    if (!goalText) throw fail('需要 goal 才能路由领域包', 400, 'DOMAIN_PACK_GOAL_REQUIRED');
    const scored = scorePacks(goalText, analysis);
    const summaries = scored.map(item => ({ packId: item.pack.id, name: item.pack.name, score: item.score, hits: item.hits, keywords: item.pack.routing.keywords.slice(0, 12), description: item.pack.description }));
    const sorted = scored.slice().sort((left, right) => right.score - left.score);
    const top = sorted[0];
    const second = sorted[1];
    const ruleHits = sorted.filter(item => item.hits > 0);
    let layer = 'llm';
    let selected = null;
    let confidence = 0;
    let reason = '';
    let needsClarification = false;
    let ask = null;

    if (ruleHits.length === 1 && (ruleHits[0].hits >= 2 || scored.length === 1)) {
      selected = ruleHits[0].pack;
      layer = 'rules';
      confidence = clamp(0.55 + ruleHits[0].hits * 0.1, 0.55, 0.95);
      reason = `关键词命中：${ruleHits[0].hits} 个（${ruleHits[0].pack.name}）`;
    } else if (top && top.score >= 2 && (!second || top.score - second.score >= 1)) {
      selected = top.pack;
      layer = 'classifier';
      confidence = clamp(0.4 + top.score * 0.08, 0.45, 0.85);
      reason = `本地分类器得分最高：${top.pack.name}（${top.score} 分，领先 ${second ? top.score - second.score : top.score}）`;
    } else if (typeof llmArbiter === 'function') {
      try {
        const verdict = await llmArbiter({ goal: goalText, analysis, packs: summaries, scores: summaries.map(item => ({ packId: item.packId, score: item.score })) });
        const verdictId = text(verdict?.packId, 64);
        const found = scored.find(item => item.pack.id === verdictId);
        const verdictConfidence = Number(verdict?.confidence);
        if (found) {
          selected = found.pack;
          confidence = Number.isFinite(verdictConfidence) ? clamp(verdictConfidence, 0, 1) : 0.5;
          reason = `LLM 仲裁：${text(verdict?.reason, 300) || '模型选择'}`;
          layer = 'llm';
        } else {
          needsClarification = true;
          ask = text(verdict?.ask, 300) || '无法确定领域包，请补充任务说明或手动选择。';
          reason = 'LLM 仲裁未选择有效领域包';
        }
      } catch (cause) {
        needsClarification = true;
        ask = 'LLM 仲裁暂时不可用，请补充任务说明或手动选择领域包。';
        reason = 'LLM 仲裁失败';
      }
    } else {
      needsClarification = true;
      ask = '规则与分类器都无法确定领域，请补充任务说明或手动选择领域包。';
      reason = '规则未命中且未配置 LLM 仲裁';
    }

    const log = logRoute({
      id: routeLogId(), at: now(), goal: goalText, ticketId, projectId, source,
      selectedPackId: selected?.id || null, layer, confidence: Math.round(confidence * 100) / 100, reason,
      scores: scored.map(item => ({ packId: item.pack.id, score: item.score, hits: item.hits }))
    });
    return {
      enabled: true,
      goal: goalText,
      packId: selected?.id || null,
      selectedPack: selected ? { id: selected.id, name: selected.name, version: selected.version, summary: selected.instructions.slice(0, 400) } : null,
      layer,
      confidence: log.confidence,
      reason,
      onePackOnly: true,
      needsClarification,
      ask,
      scores: log.scores,
      logId: log.id,
      planning: selected ? planningContext(selected, { goal: goalText }) : null
    };
  }

  function reassign({ ticketId, packId, reason, by = 'desktop', goal = '' } = {}) {
    requireOn();
    const ticketKey = text(ticketId, 100);
    if (!ticketKey) throw fail('需要 ticketId 才能一键改派领域包', 400, 'DOMAIN_PACK_TICKET_REQUIRED');
    const pack = fullPack(packId);
    if (!pack) throw fail('领域包不存在', 404, 'DOMAIN_PACK_NOT_FOUND');
    const history = routes({ ticketId: ticketKey, limit: 1 }).routes;
    const previousPackId = history[0]?.selectedPackId || null;
    const log = logRoute({
      id: routeLogId(), at: now(), goal: goal || history[0]?.goal || '', ticketId: ticketKey, source: 'reassign',
      selectedPackId: pack.id, previousPackId, layer: 'manual', confidence: 1,
      reason: text(reason, 300) || '人工一键改派', overridden: true, by
    });
    return {
      enabled: true,
      ticketId: ticketKey,
      packId: pack.id,
      previousPackId,
      confidence: 1,
      layer: 'manual',
      onePackOnly: true,
      planning: planningContext(pack, { goal: goal || '' }),
      log
    };
  }

  function routes({ ticketId, limit = 50 } = {}) {
    requireOn();
    const ticket = text(ticketId, 100);
    const cap = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 200) : 50;
    const rows = rowList('domain-route')
      .filter(row => !ticket || row.ticketId === ticket)
      .sort((left, right) => String(right.at).localeCompare(String(left.at)) || (Number(right.seq) || 0) - (Number(left.seq) || 0))
      .slice(0, cap);
    return { enabled: true, routes: rows, total: rows.length };
  }

  function mapping(id) {
    requireOn();
    const pack = fullPack(id);
    if (!pack) throw fail('领域包不存在', 404, 'DOMAIN_PACK_NOT_FOUND');
    return { enabled: true, ...externalCliMapping(pack) };
  }

  function qaContract(id) {
    requireOn();
    const pack = fullPack(id);
    if (!pack) throw fail('领域包不存在', 404, 'DOMAIN_PACK_NOT_FOUND');
    return { enabled: true, ...packQaContract(pack) };
  }

  return { enabled: on, status, listPacks, getPack, install, remove, route, reassign, routes, mapping, qaContract };
}
