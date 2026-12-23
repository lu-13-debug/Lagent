import { createHash } from 'node:crypto';

// 统一注意力收件箱 + 审批硬安全 + 失败分类/局部恢复 + 一键 Preset 与首次启动向导（默认关闭，LAGENT_INBOX=1）。
// 关闭时所有动作返回 403，已有审批/工单/配置档行为保持不变。
export const INBOX_FLAG = 'LAGENT_INBOX';
export const INBOX_SLA_MS = 4 * 60 * 60 * 1000;
export const INBOX_MAX_AGE_ESCALATE = 60;
export const INBOX_BATCH_LIMIT = 50;
export const ONBOARDING_STEPS = Object.freeze([
  { id: 'preset', title: '选择使用方式', description: '个人、小团队或安全优先；之后可随时在配置档里调整。' },
  { id: 'model', title: '配置模型与 Key', description: '在设置页填写模型供应商与 API Key；引导不会保存密钥。' },
  { id: 'agents', title: '确认本机 Agents 与权限', description: '勾选允许的 Agent 与默认权限档，未安装的可以稍后再连。' }
]);

export const RECOVERY_LABELS = Object.freeze({
  retry: '重试',
  switch_executor: '换执行器',
  skip: '跳过',
  split: '拆小',
  degrade: '降级',
  rework: '回派返工',
  manual: '转人工'
});

export const FAILURE_CATEGORIES = Object.freeze({
  understanding: { label: '理解', defaultAction: 'manual', hint: '先补充需求或澄清歧义，再重试。' },
  planning: { label: '计划', defaultAction: 'split', hint: '把目标拆成更小的步骤或调高回合上限。' },
  division: { label: '分工', defaultAction: 'switch_executor', hint: '当前执行器不适合，换一个可用 Agent 继续。' },
  tool: { label: '工具', defaultAction: 'retry', hint: '查看失败输出后重试，持续失败再换执行器。' },
  handoff: { label: '交接', defaultAction: 'rework', hint: '检查交接契约与已产出文件，回派返工补齐。' },
  acceptance: { label: '验收', defaultAction: 'rework', hint: '按验收意见修复后重新验收。' },
  environment: { label: '环境', defaultAction: 'manual', hint: '检查网络、凭据、权限或 CLI 安装后重试。' },
  budget: { label: '预算', defaultAction: 'degrade', hint: '预算已触顶：缩小范围、降级模型或拆成更小的任务。' }
});

const FEATURE_FLAGS = Object.freeze({
  externalCli: 'LAGENT_ALLOW_EXTERNAL_EXECUTORS',
  swarmV2: 'LAGENT_SWARM_V2',
  qa: 'LAGENT_QA_ENGINE',
  vlm: 'LAGENT_VLM_CHECK',
  worktree: 'LAGENT_WORKTREE',
  approvals: 'LAGENT_APPROVALS',
  inbox: INBOX_FLAG
});

const PERSONAL_BUDGETS = Object.freeze({ maxConcurrent: 2, maxCallsPerTicket: 12, maxRuntimeMs: 3600000, maxTokensPerTicket: 200000 });
const TEAM_BUDGETS = Object.freeze({ maxConcurrent: 4, maxCallsPerTicket: 20, maxRuntimeMs: 7200000, maxTokensPerTicket: 500000 });
const SECURE_BUDGETS = Object.freeze({ maxConcurrent: 1, maxCallsPerTicket: 8, maxRuntimeMs: 1800000, maxTokensPerTicket: 100000 });

export const INBOX_PRESETS = Object.freeze({
  personal: {
    id: 'personal',
    name: '个人',
    description: '默认工作区权限，外部 CLI 与常用 Agent 可用；不自动批准、不默认开启 Swarm。',
    settings: { permission: 'workspace' },
    policy: {
      permission: 'workspace',
      acceptMode: 'explicit',
      allowedExecutors: ['terminal', 'claude-code', 'codex', 'opencode', 'gemini', 'qwen'],
      requireApproval: false,
      budgets: PERSONAL_BUDGETS
    },
    features: { externalCli: true, swarmV2: false, qa: false, vlm: false, worktree: true, approvals: true, inbox: true }
  },
  team: {
    id: 'team',
    name: '小团队',
    description: '更高并发与预算，要求审批，开启 Swarm 与验收引擎；仍由本机确认关键动作。',
    settings: { permission: 'workspace' },
    policy: {
      permission: 'workspace',
      acceptMode: 'explicit',
      allowedExecutors: ['terminal', 'claude-code', 'codex', 'opencode', 'gemini', 'qwen'],
      requireApproval: true,
      budgets: TEAM_BUDGETS
    },
    features: { externalCli: true, swarmV2: true, qa: true, vlm: false, worktree: true, approvals: true, inbox: true }
  },
  secure: {
    id: 'secure',
    name: '安全优先',
    description: '只读权限与受控终端，关闭外部 CLI，强制审批，串行执行并开启验收与视觉核对。',
    settings: { permission: 'read' },
    policy: {
      permission: 'read',
      acceptMode: 'explicit',
      allowedExecutors: ['terminal'],
      requireApproval: true,
      budgets: SECURE_BUDGETS
    },
    features: { externalCli: false, swarmV2: false, qa: true, vlm: true, worktree: true, approvals: true, inbox: true }
  }
});

export const inboxEnabled = environment => String(environment?.[INBOX_FLAG] ?? '').trim() === '1';

const fail = (message, status = 400, code = 'INBOX_ERROR') => Object.assign(new Error(message), { status, code });
const text = (value, max = 600) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const sha = value => createHash('sha256').update(String(value ?? '')).digest('hex');
const redact = value => String(value ?? '')
  .replace(/(?:sk-|pk-|rk-)[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
  .replace(/(Bearer\s+)[^\s"']+/gi, '$1[REDACTED]')
  .replace(/((?:api[_-]?key|token|secret|pass[a-z]*)\s*[:=]\s*)[^\s,;"']+/gi, '$1[REDACTED]');

// 确定性 JSON：对象键排序、忽略 undefined，作为审批载荷绑定哈希的输入。
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(item => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

export function approvalPayloadHash(input) {
  return sha(canonicalJson(input === undefined ? null : input));
}

export function classifyWorkFailure(input = {}) {
  const diagnosis = input.diagnosis && typeof input.diagnosis === 'object' ? input.diagnosis : {};
  const code = text(diagnosis.code || input.code, 60).toUpperCase();
  const source = redact(`${diagnosis.code || ''} ${diagnosis.label || ''} ${diagnosis.message || ''} ${diagnosis.hint || ''} ${input.error || ''} ${input.summary || ''} ${input.message || ''}`).slice(0, 1000);
  const pick = (category, action) => ({ category, action: action || FAILURE_CATEGORIES[category].defaultAction });
  let result;
  if (/budget|预算|maxTokens|token 预算/i.test(source) || /^BUDGET/.test(code)) result = pick('budget');
  else if (code === 'ACCEPTANCE_FAILED' || /验收未通过|评审未通过|验收失败|acceptance/i.test(source)) result = pick('acceptance');
  else if (/handoff|交接|返工|rework/i.test(code) || /交接|返工/i.test(source)) result = pick('handoff');
  else if (/clarify|理解|歧义|需求不明确|not clear|ambig/i.test(source) || /^(NEED_CLARIFY|UNDERSTANDING)/.test(code)) result = pick('understanding');
  else if (code === 'MAX_TURNS' || /回合(?:数)?(?:已)?(?:用完|用尽|达到上限)|步数上限|plan(?:ning)?|计划|拆分/i.test(diagnosis.label || diagnosis.message || '') || /^(PLAN|STEP_|MAX_TURNS)/.test(code)) result = pick('planning');
  else if (/分工|派发|无可用执行器|不再接收任务|parallel|swarm/i.test(source) || /^DIVISION/.test(code)) result = pick('division');
  else if (code === 'AUTH_FAILED' || code === 'PERMISSION_DENIED' || code === 'EXECUTOR_UNAVAILABLE' || code === 'NETWORK' || code === 'RATE_LIMITED'
    || /(?:401|403)|\b429\b|unauthori|api key|凭据|权限|不可用|未配置可用|未找到.*CLI|网络/i.test(source)) {
    const retry = code === 'NETWORK' || code === 'RATE_LIMITED' || /ECONN|网络|限流/i.test(source);
    result = pick('environment', retry ? 'retry' : 'manual');
  } else if (code === 'PARSE_ERROR' || code === 'TIMEOUT' || code === 'EXECUTOR_EXIT' || code === 'PROVIDER_INPUT_UNSUPPORTED' || code === 'PROVIDER_REJECTED'
    || /解析|超时|退出码|命令执行|工具|tool/i.test(source)) result = pick('tool');
  else result = pick('tool');
  const meta = FAILURE_CATEGORIES[result.category];
  const action = result.action || meta.defaultAction;
  return {
    category: result.category,
    label: meta.label,
    code,
    hint: meta.hint,
    message: text(redact(diagnosis.message || input.error || input.summary || ''), 300),
    defaultAction: action,
    defaultActionLabel: RECOVERY_LABELS[action] || action,
    // 恢复动作默认只给建议，不在后台自动重试或换执行器。
    auto: false,
    requiresConfirmation: true
  };
}

function describeDiff(input = {}) {
  if (!input || typeof input !== 'object') return '';
  if (typeof input.diff === 'string' && input.diff.trim()) return redact(input.diff).slice(0, 2000);
  const paths = Array.isArray(input.paths) ? input.paths : Array.isArray(input.files) ? input.files : [];
  if (paths.length) return `改动文件：${paths.map(item => text(item, 160)).filter(Boolean).join('、')}`;
  if (input.before !== undefined && input.after !== undefined) return `变更前：${text(redact(JSON.stringify(input.before)), 400)}\n变更后：${text(redact(JSON.stringify(input.after)), 400)}`;
  if (typeof input.summary === 'string' && input.summary.trim()) return text(redact(input.summary), 400);
  return '';
}

function describeCommand(input = {}) {
  if (!input || typeof input !== 'object') return '';
  if (typeof input.line === 'string' && input.line.trim()) return text(redact(input.line), 600);
  if (typeof input.program === 'string' && input.program.trim()) {
    const args = Array.isArray(input.args) ? input.args.map(item => text(item, 120)).filter(Boolean) : [];
    return text(redact([input.program, ...args].join(' ')), 600);
  }
  if (typeof input.command === 'string' && input.command.trim()) return text(redact(input.command), 600);
  return '';
}

function impactOf(detail) {
  switch (detail.kind) {
    case 'command': return '在项目目录执行命令，可能改动文件或消耗外部资源。';
    case 'permission': return '提升执行权限到完全权限，Agent 可写入工作区之外的范围。';
    case 'write': return '写入或覆盖项目文件。';
    case 'network': return '访问外部网络或上游服务。';
    case 'secret': return '读取或使用本机凭据。';
    case 'tool': return '调用工具执行该操作。';
    case 'run': return '继续已暂停的计划编排运行。';
    case 'access': return '允许执行器访问额外路径或浏览器域名。';
    default: return '继续执行等待确认的工单步骤。';
  }
}

function isDangerousCommand(command) {
  return /\b(?:rm|rmdir|del|erase|format|mkfs|drop|truncate|reset|push\s+--force|git\s+clean)\b/i.test(command);
}

export function createInboxService({
  approvals = null, engine = null, snapshot = null, ticketOf = null, store = null, applyDecision = null,
  environment = {}, enabled, now = () => Date.now(), slaMs = INBOX_SLA_MS
} = {}) {
  const on = enabled === undefined ? inboxEnabled(environment) : enabled === true;
  const nowMs = () => { const value = typeof now === 'function' ? now() : now; return typeof value === 'number' ? value : Date.parse(value); };
  const requireOn = () => { if (!on) throw fail('注意力收件箱未启用（LAGENT_INBOX=1）', 403, 'INBOX_DISABLED'); };
  const readState = id => { try { return store?.get?.('inbox-state', id) || null; } catch { return null; } };
  const writeState = (id, value) => { try { store?.put?.('inbox-state', { id, ...value }); } catch { /* 状态写入失败不阻断主流程。 */ } };
  const deleteState = id => { try { store?.delete?.('inbox-state', id); } catch { /* 忽略。 */ } };

  function pendingApprovals() {
    if (!approvals) return [];
    try { approvals.expireStale?.(); } catch { /* 过期维护失败时沿用当前列表。 */ }
    try { return approvals.list({ status: 'pending', limit: 200 }) || []; } catch { return []; }
  }

  function publicDetail(id) {
    if (!approvals) return null;
    try { return approvals.detail(id); } catch { return null; }
  }

  function tickets() {
    try {
      const value = typeof snapshot === 'function' ? snapshot() : snapshot;
      const rows = Array.isArray(value) ? value : Array.isArray(value?.tickets) ? value.tickets : [];
      return rows.filter(item => item && typeof item === 'object');
    } catch { return []; }
  }

  function ticketById(id) {
    if (typeof ticketOf === 'function') {
      try { return ticketOf(id) || null; } catch { return null; }
    }
    return tickets().find(item => item.id === id) || null;
  }

  function ageOf(createdAt) {
    const created = Date.parse(createdAt || '');
    return Number.isFinite(created) ? Math.max(0, nowMs() - created) : 0;
  }

  function buildItems() {
    const items = [];
    for (const row of pendingApprovals()) {
      const detail = publicDetail(row.id) || row;
      const input = detail.input && typeof detail.input === 'object' ? detail.input : {};
      const risk = ['low', 'medium', 'high'].includes(detail.risk) ? detail.risk : 'medium';
      const ageMs = ageOf(detail.createdAt);
      const escalated = ageMs > slaMs;
      const isCommand = detail.kind === 'command' || Boolean(input.program) || Boolean(input.line);
      let priority = risk === 'high' ? 100 : risk === 'medium' ? 70 : 40;
      if (isCommand) priority += 5;
      if (escalated) priority += INBOX_MAX_AGE_ESCALATE;
      items.push({
        id: detail.id,
        type: 'approval',
        approvalId: detail.id,
        projectId: text(detail.scope?.projectId || input.projectId, 100) || null,
        ticketId: detail.ticketId || null,
        title: detail.title || '等待确认',
        summary: detail.summary || '',
        approvalKind: detail.kind,
        risk,
        options: Array.isArray(detail.options) ? detail.options : [],
        batchApprovable: risk === 'low' && !isCommand && Array.isArray(detail.options) && detail.options.includes('allow_once') && !['secret', 'permission'].includes(detail.kind),
        isCommand,
        payloadHash: approvalPayloadHash(input),
        createdAt: detail.createdAt || null,
        expiresAt: detail.expiresAt || null,
        ageMs,
        escalated,
        priority
      });
    }
    for (const ticket of tickets()) {
      if (!ticket.id) continue;
      const status = ticket.status;
      const ageMs = ageOf(ticket.updatedAt || ticket.createdAt);
      const escalated = ageMs > slaMs;
      const base = {
        projectId: text(ticket.projectId, 100) || null,
        ticketId: ticket.id,
        executor: ticket.executor || ticket.executorId || '',
        createdAt: ticket.createdAt || null,
        updatedAt: ticket.updatedAt || null,
        ageMs,
        escalated
      };
      if (status === 'failed' || status === 'blocked') {
        const classification = classifyWorkFailure({ diagnosis: ticket.diagnosis, status, summary: ticket.summary || ticket.title || '' });
        const budget = classification.category === 'budget';
        items.push({
          ...base,
          id: ticket.id,
          type: budget ? 'budget' : 'failure',
          title: ticket.title || ticket.summary || '执行失败',
          summary: text(ticket.diagnosis?.message || ticket.summary || '', 400),
          category: classification.category,
          categoryLabel: classification.label,
          defaultAction: classification.defaultAction,
          defaultActionLabel: classification.defaultActionLabel,
          priority: (budget ? 85 : status === 'blocked' ? 80 : 75) + (escalated ? 30 : 0)
        });
      } else if (status === 'awaiting_review') {
        const permission = ticket.approvalSnapshot?.kind === 'permission' || ticket.attention?.kind === 'permission';
        items.push({
          ...base,
          id: ticket.id,
          type: permission ? 'question' : 'review',
          title: ticket.title || '等待确认',
          summary: text(ticket.summary || ticket.attention?.summary || ticket.approvalSnapshot?.summary || '', 400),
          approvalId: ticket.approvalId || null,
          priority: (permission ? 90 : 55) + (escalated ? 30 : 0)
        });
      }
    }
    return items;
  }

  function status() {
    return {
      enabled: on,
      flag: INBOX_FLAG,
      slaMs,
      onboarding: onboarding(),
      counts: on ? countsOf(buildItems()) : {}
    };
  }

  function countsOf(items) {
    const counts = {};
    for (const item of items) counts[item.type] = (counts[item.type] || 0) + 1;
    return counts;
  }

  function list({ projectId, type, limit = 100 } = {}) {
    if (!on) return { enabled: false, items: [], total: 0, counts: {}, slaBreached: 0 };
    const project = text(projectId, 100);
    const kind = text(type, 40);
    const cap = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 500) : 100;
    const all = buildItems()
      .filter(item => !project || item.projectId === project)
      .filter(item => !kind || item.type === kind || item.approvalKind === kind)
      .sort((left, right) => right.priority - left.priority || String(right.updatedAt || right.createdAt || '').localeCompare(String(left.updatedAt || left.createdAt || '')));
    return {
      enabled: true,
      items: all.slice(0, cap),
      total: all.length,
      counts: countsOf(all),
      slaBreached: all.filter(item => item.escalated).length,
      generatedAt: new Date(nowMs()).toISOString()
    };
  }

  function previewOf(detail) {
    const input = detail.input && typeof detail.input === 'object' ? detail.input : {};
    return {
      approvalId: detail.id,
      title: detail.title || '',
      risk: detail.risk || 'medium',
      command: describeCommand(input),
      diff: describeDiff(input)
    };
  }

  function safeSettled(approval) {
    return {
      id: approval.id,
      status: approval.status,
      decision: approval.decision || null,
      decidedBy: approval.decidedBy || null,
      resolvedAt: approval.resolvedAt || null,
      ...(approval.resolutionNote ? { resolutionNote: approval.resolutionNote } : {})
    };
  }

  function ticketStateValid(detail) {
    if (!detail.ticketId || typeof ticketOf !== 'function') return;
    const ticket = ticketById(detail.ticketId);
    if (!ticket) throw fail('绑定的工单已不存在，审批已失效', 409, 'STATE_CHANGED');
    if (['completed', 'cancelled'].includes(ticket.status)) throw fail('绑定工单已结束，无需再确认', 409, 'STATE_CHANGED');
  }

  const processed = new Map();

  function expireAfterApply(approvalId, error) {
    try { approvals?.expire?.(approvalId, error?.message || '审批执行失败'); } catch { /* 已结束或已过期。 */ }
  }

  function resolveApproval(id, decision, { by = 'desktop', expectedPayloadHash = '' } = {}) {
    requireOn();
    if (!approvals) throw fail('审批中心未启用（LAGENT_APPROVALS=1）', 404, 'APPROVALS_DISABLED');
    const approvalId = text(id, 100);
    if (!approvalId) throw fail('审批 id 无效', 400);
    const detail = publicDetail(approvalId);
    if (!detail) throw fail('审批不存在', 404, 'APPROVAL_NOT_FOUND');
    const input = detail.input && typeof detail.input === 'object' ? detail.input : {};
    const currentHash = approvalPayloadHash(input);
    const choice = text(decision, 30);
    if (!['allow_once', 'deny'].includes(choice)) throw fail('仅支持 allow_once 或 deny', 400, 'APPROVAL_DECISION_INVALID');
    const expected = text(expectedPayloadHash, 128);
    if (expected && expected !== currentHash) throw fail('审批载荷已变化，请重新查看后再决定', 409, 'PAYLOAD_MISMATCH');
    // 幂等键由审批 id、载荷哈希与决定组成：同一次重复点击直接拿回原结果，不再触发副作用。
    const idempotencyKey = sha(`${approvalId}:${currentHash}:${choice}`);
    if (processed.has(idempotencyKey)) return { enabled: true, approval: processed.get(idempotencyKey), idempotencyKey, stateVerified: true, payloadHash: currentHash, idempotent: true, applied: false };
    if (detail.status !== 'pending') throw fail('审批已处理或已失效', 409, 'APPROVAL_ALREADY_SETTLED');
    if (Number.isFinite(detail.expiresAt) && detail.expiresAt <= nowMs()) throw fail('审批已过期', 409, 'APPROVAL_EXPIRED');
    ticketStateValid(detail);
    if (!Array.isArray(detail.options) || !detail.options.includes(choice)) throw fail('这个审批不支持该选项', 400, 'APPROVAL_OPTION_UNSUPPORTED');
    const record = approvals.resolve(approvalId, choice, { by });
    // 决议落库后必须触发工单/工具/运行的真实副作用，否则收件箱批准只会改审批记录、工单永远停在 awaiting_review。
    if (typeof applyDecision === 'function') {
      try {
        const pending = applyDecision(record);
        if (pending && typeof pending.catch === 'function') pending.catch(error => expireAfterApply(approvalId, error));
      } catch (error) {
        expireAfterApply(approvalId, error);
        throw error;
      }
    }
    const settled = safeSettled(record);
    processed.set(idempotencyKey, settled);
    return { enabled: true, approval: settled, idempotencyKey, stateVerified: true, payloadHash: currentHash, idempotent: false, applied: true };
  }

  function batchApprove({ ids, by = 'desktop' } = {}) {
    requireOn();
    if (!approvals) throw fail('审批中心未启用（LAGENT_APPROVALS=1）', 404, 'APPROVALS_DISABLED');
    if (!Array.isArray(ids) || !ids.length) throw fail('请选择要批量批准的审批', 400);
    const unique = [...new Set(ids.map(item => text(item, 100)).filter(Boolean))];
    if (!unique.length) throw fail('请选择要批量批准的审批', 400);
    if (unique.length > INBOX_BATCH_LIMIT) throw fail(`一次最多批量处理 ${INBOX_BATCH_LIMIT} 条审批`, 400);
    const results = [];
    let approved = 0;
    for (const approvalId of unique) {
      const detail = publicDetail(approvalId);
      if (!detail) { results.push({ id: approvalId, ok: false, code: 'APPROVAL_NOT_FOUND', error: '审批不存在' }); continue; }
      const input = detail.input && typeof detail.input === 'object' ? detail.input : {};
      const command = describeCommand(input);
      const isCommand = detail.kind === 'command' || Boolean(command);
      if (isCommand) { results.push({ id: approvalId, ok: false, code: 'BATCH_COMMAND_FORBIDDEN', error: '命令类审批必须逐项处理', preview: previewOf(detail) }); continue; }
      if (['secret', 'permission'].includes(detail.kind)) { results.push({ id: approvalId, ok: false, code: 'BATCH_HIGH_IMPACT', error: '凭据或提权类审批必须逐项处理', preview: previewOf(detail) }); continue; }
      if (detail.risk !== 'low') { results.push({ id: approvalId, ok: false, code: 'BATCH_RISK_TOO_HIGH', error: '仅低风险审批支持批量批准', preview: previewOf(detail) }); continue; }
      if (!Array.isArray(detail.options) || !detail.options.includes('allow_once')) { results.push({ id: approvalId, ok: false, code: 'APPROVAL_OPTION_UNSUPPORTED', error: '该审批不支持仅本次批准', preview: previewOf(detail) }); continue; }
      try {
        const resolved = resolveApproval(approvalId, 'allow_once', { by, expectedPayloadHash: approvalPayloadHash(input) });
        approved++;
        results.push({ id: approvalId, ok: true, decision: 'allow_once', preview: previewOf(detail), approval: resolved.approval, idempotent: resolved.idempotent });
      } catch (cause) {
        results.push({ id: approvalId, ok: false, code: cause.code || 'BATCH_FAILED', error: cause?.message || '批准失败', preview: previewOf(detail) });
      }
    }
    return { enabled: true, approved, results, by };
  }

  function decisionCard(approvalId) {
    requireOn();
    const detail = publicDetail(text(approvalId, 100));
    if (!detail) throw fail('审批不存在', 404, 'APPROVAL_NOT_FOUND');
    const input = detail.input && typeof detail.input === 'object' ? detail.input : {};
    const command = describeCommand(input);
    const files = (Array.isArray(input.paths) ? input.paths : Array.isArray(input.files) ? input.files : []).map(item => text(item, 200)).filter(Boolean);
    let history = [];
    try {
      history = (approvals?.list({ limit: 200 }) || [])
        .filter(row => row.id !== detail.id && ((detail.ticketId && row.ticketId === detail.ticketId) || (row.kind === detail.kind && (row.executor || '') === (detail.executor || ''))))
        .slice(0, 5)
        .map(row => ({ id: row.id, title: row.title || '', status: row.status, decision: row.decision || null, createdAt: row.createdAt || null, resolvedAt: row.resolvedAt || null }));
    } catch { history = []; }
    const cost = [input.estimatedCostUsd, input.estimatedCost, input.estimatedCostUSD].find(value => typeof value === 'number' && Number.isFinite(value) && value >= 0);
    const dangerous = Boolean(command) && isDangerousCommand(command);
    const reversible = typeof input.reversible === 'boolean' ? input.reversible : !dangerous;
    return {
      enabled: true,
      approvalId: detail.id,
      title: detail.title || '',
      summary: detail.summary || '',
      kind: detail.kind,
      risk: detail.risk || 'medium',
      status: detail.status,
      payloadHash: approvalPayloadHash(input),
      whatChanged: describeDiff(input) || detail.summary || detail.title || '',
      command,
      files,
      impact: impactOf(detail),
      reversible,
      reversibleNote: reversible ? '可撤回或重试恢复' : '该操作可能不可逆，请确认影响范围',
      estimatedCostUsd: cost === undefined ? null : cost,
      history
    };
  }

  function failures({ projectId, limit = 100 } = {}) {
    if (!on) return { enabled: false, items: [], counts: {}, total: 0 };
    const project = text(projectId, 100);
    const cap = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 500) : 100;
    const counts = {};
    const items = [];
    for (const ticket of tickets()) {
      if (!ticket?.id || !['failed', 'blocked'].includes(ticket.status)) continue;
      if (project && ticket.projectId !== project) continue;
      const classification = classifyWorkFailure({ diagnosis: ticket.diagnosis, status: ticket.status, summary: ticket.summary || ticket.title || '' });
      counts[classification.category] = (counts[classification.category] || 0) + 1;
      items.push({
        ticketId: ticket.id,
        projectId: ticket.projectId || null,
        title: ticket.title || '执行失败',
        status: ticket.status,
        executor: ticket.executor || ticket.executorId || '',
        ...classification,
        updatedAt: ticket.updatedAt || ticket.createdAt || null,
        priority: (ticket.status === 'blocked' ? 80 : 75) + (ageOf(ticket.updatedAt || ticket.createdAt) > slaMs ? 30 : 0)
      });
    }
    items.sort((left, right) => right.priority - left.priority || String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
    return { enabled: true, items: items.slice(0, cap), total: items.length, counts };
  }

  async function recover({ ticketId, action, executorId, reason, confirm = false, by = 'desktop' } = {}) {
    requireOn();
    const id = text(ticketId, 100);
    if (!id) throw fail('工单 id 无效', 400);
    const ticket = ticketById(id);
    if (!ticket) throw fail('工单不存在', 404, 'TICKET_NOT_FOUND');
    const classification = classifyWorkFailure({ diagnosis: ticket.diagnosis, status: ticket.status, summary: ticket.summary || ticket.title || '' });
    const chosen = text(action, 30) || classification.defaultAction;
    if (!RECOVERY_LABELS[chosen]) throw fail('未知的恢复动作', 400);
    const base = { enabled: true, ticketId: id, category: classification.category, classification, action: chosen, actionLabel: RECOVERY_LABELS[chosen] };
    if (!confirm) return { ...base, recommended: classification.defaultAction, requiresConfirmation: true, applied: false };
    if (!['retry', 'switch_executor', 'rework'].includes(chosen)) {
      return { ...base, applied: false, requiresManual: true, note: `「${RECOVERY_LABELS[chosen]}」需要你处理后重新派发` };
    }
    if (typeof engine?.action !== 'function') throw fail('当前引擎不支持自动恢复', 409, 'RECOVERY_UNAVAILABLE');
    let input;
    if (chosen === 'switch_executor') {
      const target = text(executorId, 60);
      if (!target) throw fail('换执行器需要指定 executorId', 400);
      input = { executorId: target };
    } else if (chosen === 'rework') {
      input = { feedback: text(reason, 2000) || `【自动返工】${classification.label}：${classification.hint}` };
    }
    const result = await engine.action(id, 'retry', input);
    return { ...base, applied: true, by, result };
  }

  function presetFlags(preset) {
    const flags = {};
    for (const [key, flag] of Object.entries(FEATURE_FLAGS)) flags[flag] = preset.features[key] ? '1' : '0';
    return flags;
  }

  function mismatchFlags(preset) {
    const flags = presetFlags(preset);
    return Object.entries(flags)
      .filter(([flag, desired]) => {
        const actual = String(environment?.[flag] ?? '').trim();
        return desired === '1' ? actual !== '1' : actual === '1';
      })
      .map(([flag, desired]) => ({ flag, desired, reason: desired === '1' ? `需要设置 ${flag}=1 并重启服务` : `当前 ${flag}=1，建议改为 0 并重启服务` }));
  }

  function presetState() {
    return readState('presets')?.applied || {};
  }

  function presets() {
    return {
      enabled: on,
      presets: Object.values(INBOX_PRESETS).map(preset => ({
        id: preset.id,
        name: preset.name,
        description: preset.description,
        settings: { ...preset.settings },
        policy: JSON.parse(JSON.stringify(preset.policy)),
        features: { ...preset.features },
        featureFlags: presetFlags(preset),
        restartRequired: on ? mismatchFlags(preset) : [],
        applied: presetState()[preset.id] || null
      }))
    };
  }

  function applyPreset(presetId, { projectId, apply = true, settings } = {}) {
    requireOn();
    const id = text(presetId, 40);
    const preset = INBOX_PRESETS[id];
    if (!preset) throw fail('未知的预设', 404, 'PRESET_NOT_FOUND');
    if (!engine || typeof engine.saveProfile !== 'function') throw fail('配置档服务不可用', 409);
    const project = text(projectId, 100);
    const profileName = `预设 · ${preset.name}`;
    const wanted = { ...preset.settings, ...(settings && typeof settings === 'object' && !Array.isArray(settings) ? settings : {}) };
    const existing = (engine.listProfiles?.() || []).find(item => item.name === profileName);
    const payload = {
      name: profileName,
      description: preset.description,
      settings: wanted,
      policy: JSON.parse(JSON.stringify(preset.policy)),
      library: { skills: [], mcpServers: [], instructions: [] }
    };
    const profile = existing ? engine.updateProfile(existing.id, payload) : engine.saveProfile(payload);
    let applied = null;
    if (apply !== false) applied = project ? engine.applyProfile(profile.id, { projectId: project }) : engine.applyProfile(profile.id, {});
    const state = readState('presets')?.applied || {};
    state[id] = { presetId: id, profileId: profile.id, projectId: project || null, appliedAt: new Date(nowMs()).toISOString() };
    writeState('presets', { applied: state });
    return {
      enabled: true,
      preset: { id: preset.id, name: preset.name, features: { ...preset.features }, featureFlags: presetFlags(preset) },
      profile,
      applied,
      restartRequired: mismatchFlags(preset)
    };
  }

  function onboarding() {
    const record = readState('onboarding') || {};
    const done = Array.isArray(record.steps) ? record.steps.filter(step => ONBOARDING_STEPS.some(item => item.id === step)) : [];
    const next = ONBOARDING_STEPS.find(step => !done.includes(step.id));
    return {
      enabled: on,
      steps: ONBOARDING_STEPS.map(step => ({ ...step, done: done.includes(step.id) })),
      done,
      currentStep: next ? next.id : null,
      completed: done.length === ONBOARDING_STEPS.length,
      skipped: record.skipped === true,
      data: record.data && typeof record.data === 'object' ? record.data : {}
    };
  }

  function completeStep({ step, data } = {}) {
    requireOn();
    const id = text(step, 30);
    if (!ONBOARDING_STEPS.some(item => item.id === id)) throw fail('未知的向导步骤', 400, 'ONBOARDING_STEP_INVALID');
    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const secretKeys = Object.keys(data).filter(key => /^(api[-_]?key|key|token|secret|access[-_]?token|pass(?:word)?)$/i.test(key));
      if (secretKeys.length) throw fail('引导不会保存 API Key 或凭据，请到设置页填写', 400, 'ONBOARDING_SECRET_REJECTED');
    }
    const record = readState('onboarding') || {};
    const done = new Set(Array.isArray(record.steps) ? record.steps : []);
    const stored = record.data && typeof record.data === 'object' ? record.data : {};
    const patch = {};
    const source = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
    if (id === 'preset') {
      const presetId = text(source.presetId, 40);
      if (presetId) {
        if (!INBOX_PRESETS[presetId]) throw fail('未知的预设', 404, 'PRESET_NOT_FOUND');
        applyPreset(presetId, { projectId: text(source.projectId, 100) || undefined });
        patch.presetId = presetId;
      }
    } else if (id === 'model') {
      if (source.providerId) patch.providerId = text(source.providerId, 80);
      if (source.model) patch.model = text(source.model, 120);
      if (source.effort) patch.effort = text(source.effort, 20);
    } else if (id === 'agents') {
      if (Array.isArray(source.agents)) patch.agents = source.agents.map(item => text(item, 60)).filter(Boolean).slice(0, 24);
      if (source.permission && ['read', 'workspace', 'full'].includes(source.permission)) patch.permission = source.permission;
    }
    done.add(id);
    const next = { steps: [...done], data: { ...stored, ...patch }, updatedAt: new Date(nowMs()).toISOString(), ...(done.size === ONBOARDING_STEPS.length ? { completedAt: new Date(nowMs()).toISOString() } : {}) };
    writeState('onboarding', next);
    return onboarding();
  }

  function resetOnboarding() {
    requireOn();
    deleteState('onboarding');
    return onboarding();
  }

  return {
    enabled: on,
    status,
    list,
    decisionCard,
    batchApprove,
    resolveApproval,
    failures,
    recover,
    presets,
    applyPreset,
    onboarding,
    completeStep,
    resetOnboarding
  };
}
