import { createHash, randomUUID } from 'node:crypto';

// 验收引擎（默认关闭，LAGENT_QA_ENGINE=1）：结构化交接契约 → 约束逐条核对 → 确定性脚本 → 模型审查 →
// 可选视觉/VLM 检查（需 LAGENT_VLM_CHECK=1 且提供参考基线）→ 人工闸门；验收失败生成返工指令，最多 2 轮（硬上限 5）。
export const QA_ENGINE_FLAG = 'LAGENT_QA_ENGINE';
export const VLM_CHECK_FLAG = 'LAGENT_VLM_CHECK';
export const QA_MAX_REWORK_DEFAULT = 2;
export const QA_MAX_REWORK_HARD = 5;
export const qaEnabled = environment => String(environment?.[QA_ENGINE_FLAG] ?? '').trim() === '1';
export const vlmCheckEnabled = environment => qaEnabled(environment) && String(environment?.[VLM_CHECK_FLAG] ?? '').trim() === '1';

const error = (message, status = 400) => Object.assign(new Error(message), { status });
const text = (value, max = 2000) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const list = (value, maxItems = 20, maxLen = 400) => Array.isArray(value)
  ? [...new Set(value.map(item => text(item, maxLen)).filter(Boolean))].slice(0, maxItems)
  : [];
const sha = value => createHash('sha256').update(String(value ?? '')).digest('hex');
const redact = value => String(value ?? '')
  .replace(/(?:sk-|pk-|rk-)[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
  .replace(/(Bearer\s+)[^\s"']+/gi, '$1[REDACTED]')
  .replace(/((?:api[_-]?key|token|secret|pass[a-z]*)\s*[:=]\s*)[^\s,;"']+/gi, '$1[REDACTED]');

export function normalizeHandoffContract(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw error('交接契约必须是对象');
  const goal = text(input.goal, 1000);
  if (!goal) throw error('交接契约需要目标 goal');
  return {
    goal,
    constraints: list(input.constraints),
    prohibitions: list(input.prohibitions),
    verifyCommands: list(input.verifyCommands),
    evidencePaths: list(input.evidencePaths, 30, 300),
    openQuestions: list(input.openQuestions),
    changedFiles: list(input.changedFiles, 60, 300)
  };
}

function compact(value) {
  return String(value || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

// 一条约束是否被交接/报告覆盖：完整包含，或按词全部出现，或中文字符二元组覆盖 ≥80%。
export function coversText(haystack, item) {
  const hay = String(haystack || '').toLowerCase();
  const needle = text(item, 400).toLowerCase();
  if (!hay || !needle) return false;
  if (hay.includes(needle)) return true;
  const tokens = needle.split(/[\s,，。；;、:：()（）]+/).filter(token => token.length >= 2);
  if (tokens.length > 1 && tokens.every(token => hay.includes(token))) return true;
  const compactNeedle = compact(needle);
  const compactHay = compact(hay);
  if (!compactNeedle) return false;
  if (compactHay.includes(compactNeedle)) return true;
  if (compactNeedle.length < 4) return false;
  const grams = [];
  for (let index = 0; index <= compactNeedle.length - 2; index += 1) grams.push(compactNeedle.slice(index, index + 2));
  const unique = [...new Set(grams)];
  const hits = unique.filter(gram => compactHay.includes(gram)).length;
  return unique.length > 0 && hits / unique.length >= 0.8;
}

export function auditOriginalConstraints({ original = {}, handoff = {}, reportText = '' } = {}) {
  const haystack = [handoff.goal, ...(Array.isArray(handoff.constraints) ? handoff.constraints : []), ...(Array.isArray(handoff.prohibitions) ? handoff.prohibitions : []), ...(Array.isArray(handoff.verifyCommands) ? handoff.verifyCommands : []), ...(Array.isArray(handoff.evidencePaths) ? handoff.evidencePaths : []), reportText].join('\n');
  const entries = [];
  const add = (kind, items) => {
    for (const item of list(items)) entries.push({ kind, item, covered: coversText(haystack, item) });
  };
  add('goal', original.goal ? [original.goal] : []);
  add('constraint', original.constraints);
  add('prohibition', original.prohibitions);
  add('verify', original.verifyCommands);
  const uncovered = entries.filter(entry => !entry.covered);
  const passed = uncovered.length === 0 && entries.length > 0;
  return {
    passed,
    status: passed ? 'passed' : 'needs_rework',
    intercept: passed ? null : 'ACCEPTED_BUT_WRONG',
    checked: entries.length,
    coverage: entries,
    uncovered,
    message: passed ? '原始约束已逐条覆盖' : `有 ${uncovered.length} 项原始约束未在交接或报告中体现，不能当作已验收`
  };
}

const FAILURES = {
  CONSTRAINT_UNCOVERED: { category: 'constraint', label: '原始约束未覆盖', hint: '让执行者补充说明/实现未覆盖的约束或禁止项', retryable: true },
  SCRIPT_FAILED: { category: 'script', label: '确定性检查失败', hint: '按失败命令输出修复后重跑检查', retryable: true },
  MISSING_ARTIFACT: { category: 'script', label: '交付物缺失', hint: '确认产物已生成且路径正确', retryable: true },
  TIMEOUT: { category: 'timeout', label: '检查超时', hint: '缩小检查范围或拆分任务', retryable: true },
  MODEL_REJECTED: { category: 'model', label: '模型审查未通过', hint: '按审查意见逐条修正', retryable: true },
  VISUAL_MISMATCH: { category: 'visual', label: '视觉检查不一致', hint: '对照参考基线修正渲染/版式差异', retryable: true },
  ENVIRONMENT: { category: 'environment', label: '环境问题', hint: '检查依赖、权限或运行环境', retryable: false },
  QA_FAILED: { category: 'unknown', label: '验收失败', hint: '查看失败详情后人工确认', retryable: true }
};

export function classifyQaFailure(input = {}) {
  const stage = text(input.stage, 40) || 'deterministic';
  const exitCode = Number.isFinite(input.exitCode) ? input.exitCode : null;
  const output = text(input.output || input.message || input.error, 2000);
  let code = 'QA_FAILED';
  if (stage === 'constraint' || input.reason === 'CONSTRAINT_UNCOVERED') code = 'CONSTRAINT_UNCOVERED';
  else if (stage === 'visual') code = 'VISUAL_MISMATCH';
  else if (stage === 'model') code = 'MODEL_REJECTED';
  else if (/timed?\s*out|timeout|超时/i.test(output)) code = 'TIMEOUT';
  else if (/not found|missing|ENOENT|不存在|找不到/i.test(output)) code = 'MISSING_ARTIFACT';
  else if (/EACCES|EPERM|permission denied|权限不足/i.test(output)) code = 'ENVIRONMENT';
  else if (exitCode !== null && exitCode !== 0) code = 'SCRIPT_FAILED';
  else if (input.reason && FAILURES[input.reason]) code = input.reason;
  const meta = FAILURES[code] || FAILURES.QA_FAILED;
  return { code, ...meta, stage, ...(exitCode !== null ? { exitCode } : {}), detail: output.slice(0, 300) };
}

export function buildReworkInstruction({ audit = null, failures = [], round = 1, maxRounds, goal = '' } = {}) {
  const requested = Number.isSafeInteger(maxRounds) && maxRounds > 0 ? maxRounds : QA_MAX_REWORK_DEFAULT;
  const limit = Math.min(QA_MAX_REWORK_HARD, requested);
  const currentRound = Number.isSafeInteger(round) && round >= 1 ? round : 1;
  const items = [];
  for (const entry of Array.isArray(audit?.uncovered) ? audit.uncovered : []) items.push(`- [${entry.kind}] ${entry.item}`);
  for (const failure of Array.isArray(failures) ? failures : []) items.push(`- [${failure.code || 'QA_FAILED'}] ${failure.message || failure.detail || failure.label || ''}`);
  if (currentRound > limit) {
    return { exceeded: true, status: 'escalate', round: currentRound, maxRounds: limit, message: `返工轮次已达上限（${limit} 轮），转人工处理`, instruction: '' };
  }
  const instruction = [`【返工 · 第 ${currentRound} 轮】验收未通过，请只修复以下问题，完成后重新给出验证结果：`, ...items, goal ? `原目标：${goal}` : ''].filter(Boolean).join('\n').slice(0, 4000);
  return { exceeded: false, status: 'rework', round: currentRound, maxRounds: limit, remaining: limit - currentRound, instruction };
}

function evidenceCommand(entry, index) {
  const command = text(typeof entry === 'string' ? entry : entry?.command, 400);
  if (!command) return null;
  const output = typeof entry?.output === 'string' ? entry.output.slice(0, 8000) : '';
  const exitCode = Number.isInteger(entry?.exitCode) ? entry.exitCode : null;
  return { command, exitCode, outputDigest: text(entry?.outputDigest, 80) || sha(output || command), at: text(entry?.at, 40) || null };
}

export function buildEvidenceBundle(input = {}) {
  const commands = (Array.isArray(input.commands) ? input.commands : []).slice(0, 50).map(evidenceCommand).filter(Boolean);
  const hashes = {};
  if (input.hashes && typeof input.hashes === 'object' && !Array.isArray(input.hashes)) {
    for (const [file, hash] of Object.entries(input.hashes).slice(0, 100)) {
      if (text(file, 300) && typeof hash === 'string') hashes[file.slice(0, 300)] = hash.slice(0, 128);
    }
  }
  const approvals = (Array.isArray(input.approvals) ? input.approvals : []).slice(0, 50).map(item => ({
    id: text(item?.id, 80),
    decision: text(item?.decision, 40) || 'pending',
    ...(text(item?.at, 40) ? { at: text(item?.at, 40) } : {})
  }));
  const screenshots = (Array.isArray(input.screenshots) ? input.screenshots : []).slice(0, 30).map(item => ({
    name: text(item?.name, 200) || 'screenshot',
    digest: text(item?.digest || item?.hash, 80) || '',
    ...(text(item?.at, 40) ? { at: text(item?.at, 40) } : {})
  }));
  return {
    id: randomUUID(),
    ticketId: text(input.ticketId, 100) || null,
    generatedAt: text(input.generatedAt, 40) || new Date().toISOString(),
    commands,
    diff: redact(typeof input.diff === 'string' ? input.diff : '').slice(0, 20000),
    hashes,
    approvals,
    screenshots
  };
}

export function buildMergeReadyChecklist({ audit = null, qa = null, evidence = null, worktree = null } = {}) {
  const uncovered = Array.isArray(audit?.uncovered) ? audit.uncovered.length : 0;
  const approvals = Array.isArray(evidence?.approvals) ? evidence.approvals : [];
  const pendingApprovals = approvals.filter(item => item.decision === 'pending');
  const deniedApprovals = approvals.filter(item => item.decision === 'deny');
  const items = [
    { id: 'constraints_covered', label: '原始约束逐条覆盖', ok: Boolean(audit?.passed), detail: audit ? (uncovered ? `${uncovered} 项未覆盖` : '全部覆盖') : '缺少约束核对结果' },
    { id: 'qa_passed', label: '验收引擎通过', ok: qa?.status === 'passed', detail: qa ? `状态：${qa.status}` : '缺少验收结果' },
    { id: 'evidence', label: '证据包已记录命令与哈希', ok: Boolean(evidence && (evidence.commands?.length || Object.keys(evidence.hashes || {}).length)), detail: evidence ? `${evidence.commands?.length || 0} 条命令 / ${Object.keys(evidence.hashes || {}).length} 个哈希` : '缺少证据包' },
    { id: 'approvals_resolved', label: '审批全部处理且无拒绝', ok: pendingApprovals.length === 0 && deniedApprovals.length === 0, detail: pendingApprovals.length ? `${pendingApprovals.length} 条待审批` : deniedApprovals.length ? `${deniedApprovals.length} 条被拒绝` : '无待处理或拒绝项' },
    { id: 'worktree_clean', label: '工作区改动已提交且无合并冲突', ok: !worktree || (worktree.dirty !== true && worktree.committed !== false && !(Number(worktree.conflicts) > 0)), detail: worktree ? (worktree.dirty ? '仍有未提交改动' : Number(worktree.conflicts) > 0 ? `${worktree.conflicts} 处合并冲突` : worktree.committed === false ? '尚未提交' : '工作区干净') : '未提供工作区信息（跳过）' }
  ];
  return { mergeReady: items.every(item => item.ok), items };
}

export function createQaEngine({
  environment = process.env,
  enabled = qaEnabled(environment),
  vlmEnabled = vlmCheckEnabled(environment),
  modelReview = null,
  loadTicket = null,
  now = () => new Date().toISOString()
} = {}) {
  function requireEnabled() {
    if (!enabled) throw error('验收引擎未开启（需要 LAGENT_QA_ENGINE=1）', 403);
  }
  function state() {
    return {
      enabled,
      vlmEnabled: Boolean(enabled && vlmEnabled),
      maxRework: QA_MAX_REWORK_DEFAULT,
      hardMaxRework: QA_MAX_REWORK_HARD,
      stages: ['audit', 'deterministic', 'model', 'visual', 'manual']
    };
  }
  return {
    status: state,
    audit(input = {}) {
      requireEnabled();
      const { original = {}, handoff = {}, reportText = '' } = input || {};
      return auditOriginalConstraints({ original, handoff, reportText });
    },
    classify(input = {}) { return classifyQaFailure(input); },
    rework(input = {}) {
      requireEnabled();
      return buildReworkInstruction(input || {});
    },
    evidence(input = {}) {
      requireEnabled();
      return buildEvidenceBundle(input || {});
    },
    mergeReady(input = {}) {
      requireEnabled();
      return buildMergeReadyChecklist(input || {});
    },
    async run(input = {}) {
      requireEnabled();
      const { goal = '', original = {}, handoff = {}, reportText = '', scriptResults = [], manualRequired = false, visual = null, reviewer = modelReview } = input || {};
      const failures = [];
      const stages = [];
      const audit = auditOriginalConstraints({ original: { goal, ...original }, handoff, reportText });
      stages.push({ stage: 'audit', status: audit.passed ? 'passed' : 'failed', detail: audit.message });
      for (const entry of audit.uncovered) {
        failures.push({ ...classifyQaFailure({ stage: 'constraint', reason: 'CONSTRAINT_UNCOVERED', output: entry.item }), message: `未覆盖 ${entry.kind}：${entry.item}` });
      }
      // 确定性脚本结果：按传入回执判定，不在验收引擎里直接执行命令。
      const scripts = Array.isArray(scriptResults) ? scriptResults : [];
      let scriptFailed = 0;
      if (!scripts.length) stages.push({ stage: 'deterministic', status: 'skipped', detail: '未提供确定性检查回执' });
      else {
        for (const script of scripts) {
          const output = text(script?.output || script?.stderr || script?.error, 2000);
          const failed = script?.passed === false || (Number.isInteger(script?.exitCode) && script.exitCode !== 0) || Boolean(script?.timedOut) || Boolean(script?.error);
          if (!failed) continue;
          scriptFailed += 1;
          const failure = classifyQaFailure({ stage: 'deterministic', exitCode: Number.isInteger(script?.exitCode) ? script.exitCode : null, output, reason: script?.timedOut ? 'TIMEOUT' : undefined });
          failures.push({ ...failure, command: text(script?.command || script?.name, 200), message: `${text(script?.name || script?.command, 120)}：${failure.detail || failure.label}` });
        }
        stages.push({ stage: 'deterministic', status: scriptFailed ? 'failed' : 'passed', detail: scriptFailed ? `${scriptFailed}/${scripts.length} 项检查失败` : `${scripts.length} 项检查通过` });
      }
      // 模型审查（可选：未配置时跳过）。
      if (typeof reviewer === 'function') {
        try {
          const review = await reviewer({ goal, handoff, reportText, audit });
          const rejected = review?.verdict === 'reject' || review?.verdict === 'failed' || review?.passed === false;
          if (rejected) {
            const issues = Array.isArray(review?.issues) ? review.issues.map(item => text(typeof item === 'string' ? item : item?.message, 300)).filter(Boolean) : [];
            const failure = classifyQaFailure({ stage: 'model', output: issues.join('；') || text(review?.summary, 300) });
            failures.push({ ...failure, message: `模型审查未通过：${issues.join('；') || failure.detail || failure.label}` });
            stages.push({ stage: 'model', status: 'failed', detail: issues.join('；') || '审查拒绝' });
          } else stages.push({ stage: 'model', status: 'passed', detail: '模型审查通过' });
        } catch (cause) {
          const failure = classifyQaFailure({ stage: 'model', output: String(cause?.message || cause) });
          failures.push({ ...failure, message: `模型审查失败：${failure.detail || failure.label}` });
          stages.push({ stage: 'model', status: 'failed', detail: failure.detail || '审查调用失败' });
        }
      } else stages.push({ stage: 'model', status: 'skipped', detail: '未配置模型审查' });
      // 视觉/VLM 检查：默认关闭；开启时必须有参考基线与截图/渲染结果。
      if (!visual || visual.enabled === false) stages.push({ stage: 'visual', status: 'skipped', detail: '未请求视觉检查' });
      else if (!vlmEnabled) stages.push({ stage: 'visual', status: 'skipped', detail: '视觉/VLM 检查未开启（需要 LAGENT_VLM_CHECK=1）' });
      else {
        const baseline = Array.isArray(visual.baseline) ? visual.baseline.filter(Boolean) : (visual.baseline ? [visual.baseline] : []);
        if (!baseline.length) stages.push({ stage: 'visual', status: 'skipped', detail: '缺少参考基线，已跳过视觉检查' });
        else if (typeof visual.judge !== 'function') stages.push({ stage: 'visual', status: 'skipped', detail: '未配置视觉审查器（VLM）' });
        else {
          try {
            const screenshot = visual.screenshot || (typeof visual.renderer === 'function' ? await visual.renderer() : null);
            if (!screenshot) stages.push({ stage: 'visual', status: 'skipped', detail: '未提供截图或渲染结果' });
            else {
              const verdict = await visual.judge({ screenshot, baseline, goal });
              const mismatch = verdict?.match === false || verdict?.verdict === 'mismatch' || verdict?.passed === false;
              if (mismatch) {
                const issues = Array.isArray(verdict?.issues) ? verdict.issues.map(item => text(item, 300)).filter(Boolean) : [];
                const failure = classifyQaFailure({ stage: 'visual', output: issues.join('；') || '视觉不一致' });
                failures.push({ ...failure, message: `视觉检查不一致：${issues.join('；') || failure.label}` });
                stages.push({ stage: 'visual', status: 'failed', detail: issues.join('；') || '与参考基线不一致' });
              } else stages.push({ stage: 'visual', status: 'passed', detail: '与参考基线一致' });
            }
          } catch (cause) {
            const failure = classifyQaFailure({ stage: 'visual', output: String(cause?.message || cause) });
            failures.push({ ...failure, message: `视觉检查失败：${failure.detail || failure.label}` });
            stages.push({ stage: 'visual', status: 'failed', detail: failure.detail || '视觉审查调用失败' });
          }
        }
      }
      // 人工闸门：自动检查失败或显式要求时必须有人确认；不能自动判通过。
      if (failures.length > 0) stages.push({ stage: 'manual', status: 'pending', detail: '自动检查未通过，需要人工复核后决定返工或放行' });
      else if (manualRequired === true) stages.push({ stage: 'manual', status: 'pending', detail: '已启用人工闸门，等待人工确认' });
      else stages.push({ stage: 'manual', status: 'passed', detail: '无需人工介入' });
      const status = failures.length > 0 ? 'failed' : manualRequired === true ? 'needs_human' : 'passed';
      return { enabled: true, status, accepted: status === 'passed', audit, stages, failures, reworkSuggested: failures.length > 0, at: now() };
    },
    async runForTicket(ticketId, input = {}) {
      requireEnabled();
      if (typeof loadTicket !== 'function') throw error('验收引擎未绑定工单查询', 400);
      const detail = loadTicket(ticketId);
      const ticket = detail?.ticket;
      if (!ticket) throw error('工单不存在', 404);
      const reports = Array.isArray(detail.reports) ? detail.reports : [];
      const reportText = typeof input.reportText === 'string' && input.reportText.trim()
        ? input.reportText
        : [ticket.summary, ...reports.map(report => report.summary)].filter(Boolean).join('\n');
      return this.run({
        ...input,
        goal: ticket.goal || ticket.command || ticket.title || '',
        original: { constraints: ticket.constraints, prohibitions: ticket.prohibitions, verifyCommands: ticket.verifyCommands ? [ticket.verifyCommands] : [], ...(input.original || {}) },
        handoff: input.handoff || { goal: ticket.command || ticket.goal || '' },
        reportText
      });
    }
  };
}
