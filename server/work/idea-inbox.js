import { randomUUID } from 'node:crypto';
import { workError } from './domain.js';

// 想法收件箱：项目内的零散想法（文字/语音转写/外部摘录）→ 编译为结构化任务草稿 → 用户确认后派发；
// 失败任务的一键反馈会作为返工上下文回派原工单，轮次有上限。默认关闭（LAGENT_IDEA_INBOX=1）。

export const IDEA_FLAG = 'LAGENT_IDEA_INBOX';
export const IDEA_KIND = 'project-idea';
export const FEEDBACK_KIND = 'idea-feedback';
export const IDEA_LIMITS = Object.freeze({ text: 3000, maxPerProject: 200, draftGoal: 600, itemLen: 300, constraints: 12, prohibitions: 10, verify: 8, maxRounds: 2, hardMaxRounds: 5, feedbackLen: 1200, mergeItems: 12 });

export function ideasEnabled(environment = process.env) {
  return environment?.[IDEA_FLAG] === '1';
}

const trimList = (items, maxItems, maxLen) => {
  const seen = new Set();
  const result = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    result.push([...text].length > maxLen ? `${[...text].slice(0, maxLen - 1).join('')}…` : text);
    if (result.length >= maxItems) break;
  }
  return result;
};

function extractCommands(text) {
  const commands = [];
  const quoted = /`([^`\n]{1,200})`/g;
  let match;
  while ((match = quoted.exec(text))) commands.push(match[1].trim());
  const afterLabel = /验收(?:命令)?\s*[:：]?\s*([^\n；;。]{1,160})/g;
  while ((match = afterLabel.exec(text))) {
    const raw = match[1].replace(/^(?:是|用|运行|执行|跑)\s*/, '').trim();
    if (raw && /^[a-zA-Z0-9./:_@ -]+$/.test(raw)) commands.push(raw);
  }
  const direct = /\b(npm (?:run [\w:-]+|test|build|lint)|pytest|node --test|go test(?: [^\n]+)?|cargo test|dotnet test)\b/g;
  while ((match = direct.exec(text))) commands.push(match[1].trim());
  return trimList(commands, IDEA_LIMITS.verify, 200);
}

/** 本地确定性编译：模型不可用时也能得到可编辑草稿；规则泄露时只会更保守。 */
export function compileIdeaLocally(text) {
  const raw = String(text || '').trim();
  const clauses = raw.split(/[\n，,。；;！!]+/).map(item => item.trim()).filter(Boolean);
  const constraints = [];
  const prohibitions = [];
  const goalParts = [];
  for (const clause of clauses) {
    if (/(不要|禁止|不能|不得|不许|别再|千万别|勿)/.test(clause)) prohibitions.push(clause);
    else if (/(必须|需要|要求|要支持|支持|保持|兼容|包含|至少|带上|接入|提供)/.test(clause)) constraints.push(clause);
    else if (/(验收|\bnpm\b|\bpytest\b|\bnode --test\b|\bgo test\b|\bcargo test\b)/.test(clause) || /^(很紧急|紧急|尽快|立刻|马上|不急|有空|低优先|高优先)$/.test(clause)) continue;
    else goalParts.push(clause);
  }
  const goal = (goalParts.join('，') || clauses[0] || raw).slice(0, IDEA_LIMITS.draftGoal);
  const priority = /(紧急|尽快|立刻|马上|高优先|P0)/i.test(raw) ? 'high' : /(不急|有空|低优先|以后再说)/.test(raw) ? 'low' : 'normal';
  return {
    goal,
    constraints: trimList(constraints, IDEA_LIMITS.constraints, IDEA_LIMITS.itemLen),
    prohibitions: trimList(prohibitions, IDEA_LIMITS.prohibitions, IDEA_LIMITS.itemLen),
    verifyCommands: extractCommands(raw),
    priority,
    notes: ''
  };
}

export function normalizeDraft(input, fallback = compileIdeaLocally('')) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const goal = typeof source.goal === 'string' && source.goal.trim() ? source.goal.trim().slice(0, IDEA_LIMITS.draftGoal) : fallback.goal || '';
  const priority = ['low', 'normal', 'high'].includes(source.priority) ? source.priority : 'normal';
  return {
    goal,
    constraints: trimList(source.constraints !== undefined ? source.constraints : fallback.constraints, IDEA_LIMITS.constraints, IDEA_LIMITS.itemLen),
    prohibitions: trimList(source.prohibitions !== undefined ? source.prohibitions : fallback.prohibitions, IDEA_LIMITS.prohibitions, IDEA_LIMITS.itemLen),
    verifyCommands: trimList(source.verifyCommands !== undefined ? source.verifyCommands : fallback.verifyCommands, IDEA_LIMITS.verify, 200),
    priority,
    notes: typeof source.notes === 'string' ? source.notes.trim().slice(0, 600) : ''
  };
}

export function ideaTaskText(draft) {
  const lines = [`目标：${draft.goal}`];
  if (draft.constraints.length) lines.push('约束：', ...draft.constraints.map(item => `- ${item}`));
  if (draft.prohibitions.length) lines.push('禁止项：', ...draft.prohibitions.map(item => `- ${item}`));
  if (draft.verifyCommands.length) lines.push('验收命令：', ...draft.verifyCommands.map(item => `- ${item}`));
  if (draft.notes) lines.push(`补充：${draft.notes}`);
  if (draft.priority && draft.priority !== 'normal') lines.push(`优先级：${draft.priority === 'high' ? '高' : '低'}`);
  return lines.join('\n').slice(0, 2800);
}

export function createIdeaInbox({ store, projects, compiler = null, environment = process.env, now = Date.now, enabled = ideasEnabled(environment) } = {}) {
  if (!store || !projects) throw new TypeError('想法收件箱需要存储与项目服务');
  const iso = () => new Date(now()).toISOString();

  function requireEnabled() {
    if (!enabled) throw workError('想法收件箱未开启：请在服务端设置 LAGENT_IDEA_INBOX=1 后重启', 403);
  }

  function rowsOf(projectId) {
    return store.list(IDEA_KIND).filter(row => row.projectId === projectId).sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
  }

  function publicIdea(row) {
    return {
      id: row.id, projectId: row.projectId, text: row.text, source: row.source || 'text',
      status: row.status || 'inbox', references: row.references || [],
      draft: row.draft || null, compiledAt: row.compiledAt || null, compiledBy: row.compiledBy || '', ticketId: row.ticketId || '',
      mergedInto: row.mergedInto || '', createdAt: row.createdAt, updatedAt: row.updatedAt || row.createdAt
    };
  }

  function find(projectId, ideaId) {
    const row = rowsOf(projectId).find(item => item.id === ideaId);
    if (!row) throw workError('想法不存在或已删除', 404);
    return row;
  }

  function list(projectId) {
    const project = projects.getProject(projectId);
    if (!enabled) return { enabled: false, ideas: [] };
    return { enabled: true, ideas: rowsOf(project.id).map(publicIdea) };
  }

  function add(projectId, input = {}) {
    requireEnabled();
    const project = projects.getProject(projectId);
    const rows = rowsOf(project.id);
    if (rows.length >= IDEA_LIMITS.maxPerProject) throw workError(`每个项目最多保存 ${IDEA_LIMITS.maxPerProject} 条想法，请先合并或删除旧想法`, 400);
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (!text) throw workError('请先写下想法内容', 400);
    if ([...text].length > IDEA_LIMITS.text) throw workError(`想法内容过长（最多 ${IDEA_LIMITS.text} 字）`, 400);
    const source = ['text', 'voice', 'external'].includes(input.source) ? input.source : 'text';
    const references = trimList(input.references, 6, 80);
    const row = { id: randomUUID(), projectId: project.id, text, source, status: 'inbox', references, draft: null, createdAt: iso(), updatedAt: iso() };
    store.put(IDEA_KIND, row);
    return publicIdea(row);
  }

  function remove(projectId, ideaId) {
    requireEnabled();
    const project = projects.getProject(projectId);
    const row = find(project.id, ideaId);
    store.delete(IDEA_KIND, row.id);
    return { id: row.id };
  }

  function merge(projectId, ids) {
    requireEnabled();
    const project = projects.getProject(projectId);
    const wanted = [...new Set((Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && id.trim()))].slice(0, IDEA_LIMITS.mergeItems);
    if (wanted.length < 2) throw workError('请至少选择两条想法再合并', 400);
    const picked = rowsOf(project.id).filter(row => wanted.includes(row.id));
    if (picked.length < 2) throw workError('选中的想法不足两条，可能已被删除', 404);
    const seen = new Set();
    const parts = [];
    for (const row of picked) {
      for (const line of row.text.split(/[\n。；;]+/).map(item => item.trim()).filter(Boolean)) {
        const key = line.replace(/\s+/g, ' ');
        if (seen.has(key)) continue;
        seen.add(key);
        parts.push(line);
      }
    }
    const text = parts.join('；').slice(0, IDEA_LIMITS.text);
    const merged = add(project.id, { text, source: 'text', references: [...new Set(picked.flatMap(row => row.references || []))].slice(0, 6) });
    for (const row of picked) store.put(IDEA_KIND, { ...row, status: 'merged', mergedInto: merged.id, updatedAt: iso() });
    return { idea: merged, merged: picked.map(row => row.id) };
  }

  async function compile(projectId, ideaId) {
    requireEnabled();
    const project = projects.getProject(projectId);
    const row = find(project.id, ideaId);
    const local = normalizeDraft(compileIdeaLocally(row.text));
    let draft = local;
    let compiledBy = 'local';
    if (typeof compiler === 'function') {
      try {
        const result = await compiler({ text: row.text, projectName: project.name || '', references: row.references || [] });
        const candidate = result?.draft || result;
        if (candidate && typeof candidate === 'object' && typeof candidate.goal === 'string' && candidate.goal.trim()) {
          draft = normalizeDraft(candidate, local);
          compiledBy = 'model';
        }
      } catch { /* 模型编译失败时退回本地确定性草稿，不阻断用户。 */ }
    }
    const updated = { ...row, status: 'draft', draft, compiledBy, compiledAt: iso(), updatedAt: iso() };
    store.put(IDEA_KIND, updated);
    return publicIdea(updated);
  }

  function confirm(projectId, ideaId, patch) {
    requireEnabled();
    const project = projects.getProject(projectId);
    const row = find(project.id, ideaId);
    if (!row.draft) throw workError('请先编译这条想法生成任务草稿，确认后再建任务', 409);
    const draft = normalizeDraft(patch && Object.keys(patch).length ? patch : row.draft, row.draft);
    if (!draft.goal) throw workError('任务草稿缺少目标，请补充后再确认', 400);
    const updated = { ...row, status: 'confirmed', draft, updatedAt: iso() };
    store.put(IDEA_KIND, updated);
    return { idea: publicIdea(updated), text: ideaTaskText(draft), references: updated.references || [] };
  }

  function markDispatched(projectId, ideaId, ticketId) {
    const project = projects.getProject(projectId);
    const row = find(project.id, ideaId);
    const updated = { ...row, status: 'dispatched', ticketId: String(ticketId || ''), updatedAt: iso() };
    store.put(IDEA_KIND, updated);
    return publicIdea(updated);
  }

  function feedback(input = {}, retry) {
    requireEnabled();
    const ticketId = typeof input.ticketId === 'string' ? input.ticketId.trim() : '';
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    if (!ticketId) throw workError('缺少要反馈的工单 id', 400);
    if (!text) throw workError('请写下具体哪里不对、希望怎么改', 400);
    if ([...text].length > IDEA_LIMITS.feedbackLen) throw workError(`反馈内容过长（最多 ${IDEA_LIMITS.feedbackLen} 字）`, 400);
    const requested = Number(input.maxRounds);
    const maxRounds = Number.isInteger(requested) && requested >= 1 && requested <= IDEA_LIMITS.hardMaxRounds ? requested : IDEA_LIMITS.maxRounds;
    const used = store.list(FEEDBACK_KIND).filter(row => row.ticketId === ticketId);
    if (used.length >= maxRounds) throw workError(`这个任务已经返工 ${used.length} 轮，达到上限，请人工处理或调整任务后再试`, 409);
    if (typeof retry !== 'function') throw new TypeError('反馈返工需要重试回调');
    const round = used.length + 1;
    const guidance = `【返工反馈 · 第 ${round} 轮】用户对上一次结果不满意，请据此修正后重新提交：\n${text}\n\n`;
    retry(ticketId, guidance);
    const row = { id: randomUUID(), ticketId, round, text, createdAt: iso() };
    store.put(FEEDBACK_KIND, row);
    return { feedback: row, rounds: round, remaining: Math.max(0, maxRounds - round) };
  }

  return { enabled, list, add, remove, merge, compile, confirm, markDispatched, feedback };
}
