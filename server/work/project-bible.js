import { createHash, randomUUID } from 'node:crypto';
import { workError } from './domain.js';

// Project Bible：项目级结构化知识库，存在 entities 的 project-bible 集合里，按版本追加。
// 默认关闭；开启后只在用户确认或显式保存时写入，候选条目只从已有项目简报与变更里提出。

export const BIBLE_FLAG = 'LAGENT_PROJECT_BIBLE';
export const BIBLE_KIND = 'project-bible';
const MAX_VERSIONS = 20;
const MAX_TEXT = 4000;
const LIMITS = Object.freeze({
  rules: [60, 500], style: [60, 500], prohibitions: [60, 500], verifyCommands: [30, 300],
  glossary: [80, 80, 500], references: [60, 160, 600], decisions: [80, 600], milestones: [40, 160, 400]
});

export function bibleEnabled(environment = process.env) {
  return environment?.[BIBLE_FLAG] === '1';
}

export function emptyBibleDoc() {
  return {
    goal: '', rules: [], style: [], glossary: [], references: [], decisions: [],
    prohibitions: [], verifyCommands: [], milestones: [], notes: ''
  };
}

function textField(value, label, max) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw workError(`${label}必须是文本`, 400);
  const text = value.trim();
  if ([...text].length > max) throw workError(`${label}过长（最多 ${max} 字）`, 400);
  return text;
}

function textList(value, label, maxItems, maxLen, { dedupe = true } = {}) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw workError(`${label}必须是列表`, 400);
  if (value.length > maxItems) throw workError(`${label}最多 ${maxItems} 条`, 400);
  const seen = new Set();
  const result = [];
  for (const item of value) {
    const text = textField(item, label, maxLen);
    if (!text) continue;
    if (dedupe && seen.has(text)) continue;
    seen.add(text);
    result.push(text);
  }
  return result;
}

function objectList(value, label, maxItems, normalize) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw workError(`${label}必须是列表`, 400);
  if (value.length > maxItems) throw workError(`${label}最多 ${maxItems} 条`, 400);
  const result = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw workError(`${label}的每一项必须是对象`, 400);
    const normalized = normalize(item);
    if (normalized) result.push(normalized);
  }
  return result;
}

/** 校验并裁剪 Project Bible 文档；任何超限都明确报错，不静默丢弃用户内容。 */
export function normalizeBibleDoc(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw workError('Project Bible 内容必须是对象', 400);
  const [rulesMax, rulesLen] = LIMITS.rules;
  const [styleMax, styleLen] = LIMITS.style;
  const [prohMax, prohLen] = LIMITS.prohibitions;
  const [verifyMax, verifyLen] = LIMITS.verifyCommands;
  const [termMax, termLen, meaningLen] = LIMITS.glossary;
  const [refMax, refTitleLen, refNoteLen] = LIMITS.references;
  const [decMax, decLen] = LIMITS.decisions;
  const [msMax, msTitleLen, msNoteLen] = LIMITS.milestones;
  const glossary = objectList(input.glossary, '术语表', termMax, item => {
    const term = textField(item.term, '术语', termLen);
    if (!term) return null;
    return { term, meaning: textField(item.meaning, '术语释义', meaningLen) };
  });
  const references = objectList(input.references, '参考素材索引', refMax, item => {
    const title = textField(item.title, '参考标题', refTitleLen);
    if (!title) return null;
    return { title, note: textField(item.note, '参考说明', refNoteLen) };
  });
  const decisions = objectList(input.decisions, '设计决策', decMax, item => {
    const text = textField(item.text, '决策内容', decLen);
    if (!text) return null;
    const at = typeof item.at === 'string' && item.at.trim() ? item.at.trim().slice(0, 40) : '';
    return at ? { text, at } : { text };
  });
  const milestones = objectList(input.milestones, '里程碑', msMax, item => {
    const title = textField(item.title, '里程碑标题', msTitleLen);
    if (!title) return null;
    const status = ['todo', 'doing', 'done'].includes(item.status) ? item.status : 'todo';
    const note = textField(item.note, '里程碑备注', msNoteLen);
    return note ? { title, status, note } : { title, status };
  });
  return {
    goal: textField(input.goal, '核心目标', MAX_TEXT),
    rules: textList(input.rules, '核心规则', rulesMax, rulesLen),
    style: textList(input.style, '风格与约束', styleMax, styleLen),
    glossary,
    references,
    decisions,
    prohibitions: textList(input.prohibitions, '禁止项', prohMax, prohLen),
    verifyCommands: textList(input.verifyCommands, '验收命令', verifyMax, verifyLen),
    milestones,
    notes: textField(input.notes, '补充说明', MAX_TEXT)
  };
}

const STATUS_TEXT = { todo: '待开始', doing: '进行中', done: '已完成' };

export function renderBibleMarkdown(project, doc, { updatedAt = '', version = 0 } = {}) {
  const data = doc || emptyBibleDoc();
  const lines = [`# ${project?.name || '项目'} · Project Bible`, ''];
  if (updatedAt) lines.push(`> 版本 v${version || 1} · 更新于 ${updatedAt}`, '');
  const section = (title, rows) => {
    if (!rows.length) return;
    lines.push(`## ${title}`, '', ...rows, '');
  };
  if (data.goal) section('核心目标', [data.goal]);
  section('核心规则', data.rules.map(item => `- ${item}`));
  section('风格与约束', data.style.map(item => `- ${item}`));
  section('术语表', data.glossary.map(item => `- **${item.term}**：${item.meaning || '（待补充）'}`));
  section('参考素材索引', data.references.map(item => `- ${item.title}${item.note ? `：${item.note}` : ''}`));
  section('设计决策', data.decisions.map(item => `- ${item.at ? `（${item.at}）` : ''}${item.text}`));
  section('禁止项', data.prohibitions.map(item => `- ${item}`));
  section('验收命令', data.verifyCommands.map(item => `- \`${item.replaceAll('`', '')}\``));
  section('里程碑', data.milestones.map(item => `- [${item.status === 'done' ? 'x' : ' '}] ${item.title}（${STATUS_TEXT[item.status] || '待开始'}）${item.note ? `：${item.note}` : ''}`));
  if (data.notes) section('补充说明', [data.notes]);
  if (lines.length <= 2) lines.push('（暂无内容）', '');
  return lines.join('\n').trimEnd() + '\n';
}

const charLength = value => [...String(value)].length;
const clip = (value, max) => {
  const chars = [...String(value)];
  return chars.length > max ? `${chars.slice(0, Math.max(0, max - 1)).join('')}…` : chars.join('');
};

/** 注入上下文用的精简摘要：按重要度排序，严格控制在 maxChars 以内。 */
export function summarizeBible(doc, { maxChars = 700 } = {}) {
  if (!doc) return '';
  const header = '【Project Bible · 项目知识库，由用户确认维护，请优先遵守】';
  if (maxChars <= charLength(header)) return clip(header, maxChars);
  const blocks = [];
  if (doc.goal) blocks.push(`目标：${doc.goal}`);
  const list = (title, items, max = 6) => {
    if (!Array.isArray(items) || !items.length) return;
    blocks.push(`${title}：`, ...items.slice(0, max).map(item => `- ${item}`));
  };
  list('核心规则', doc.rules, 8);
  list('风格与约束', doc.style, 5);
  list('禁止项', doc.prohibitions, 6);
  list('验收命令', doc.verifyCommands, 5);
  list('设计决策', (doc.decisions || []).map(item => item.text), 5);
  if (Array.isArray(doc.glossary) && doc.glossary.length) {
    blocks.push(`术语：${doc.glossary.slice(0, 8).map(item => `${item.term}=${item.meaning || '（待补充）'}`).join('；')}`);
  }
  if (!blocks.length) return '';
  const keep = [header];
  let used = charLength(header);
  for (const line of blocks) {
    const need = charLength(line) + 1;
    if (used + need > maxChars) {
      if (used + 2 < maxChars) keep.push(clip(line, maxChars - used - 1));
      break;
    }
    keep.push(line);
    used += need;
  }
  return keep.join('\n');
}

/** 引擎上下文管线调用：不依赖服务对象，直接读已存版本；未开启或没有内容时返回空串。 */
export function bibleContextFor(store, projectId, { environment = process.env, maxChars = 700 } = {}) {
  try {
    if (!bibleEnabled(environment) || !store || !projectId) return '';
    const rows = store.list(BIBLE_KIND).filter(row => row.projectId === projectId);
    if (!rows.length) return '';
    rows.sort((left, right) => (right.version || 0) - (left.version || 0));
    return summarizeBible(rows[0].doc, { maxChars });
  } catch {
    return '';
  }
}

const suggestionId = (section, value) => createHash('sha1').update(`${section}\n${value}`).digest('hex').slice(0, 16);
const stripTag = value => String(value || '').replace(/^\s*\[[a-z0-9*_-]+\]\s*/i, '').trim();

function countsOf(doc) {
  return {
    rules: doc.rules.length, style: doc.style.length, glossary: doc.glossary.length,
    references: doc.references.length, decisions: doc.decisions.length,
    prohibitions: doc.prohibitions.length, verifyCommands: doc.verifyCommands.length,
    milestones: doc.milestones.length, hasGoal: Boolean(doc.goal), hasNotes: Boolean(doc.notes)
  };
}

function addCandidate(doc, section, value) {
  const text = stripTag(value);
  if (!text) return false;
  if (section === 'goal') {
    if (doc.goal) return false;
    doc.goal = clip(text, MAX_TEXT);
    return true;
  }
  if (section === 'decisions') {
    if (doc.decisions.some(item => item.text === text)) return false;
    if (doc.decisions.length >= LIMITS.decisions[0]) return false;
    doc.decisions.push({ text: clip(text, LIMITS.decisions[1]) });
    return true;
  }
  if (section === 'milestones') {
    if (doc.milestones.some(item => item.title === text)) return false;
    if (doc.milestones.length >= LIMITS.milestones[0]) return false;
    doc.milestones.push({ title: clip(text, LIMITS.milestones[1]), status: 'done' });
    return true;
  }
  if (!Array.isArray(doc[section])) return false;
  const [maxItems, maxLen] = LIMITS[section] || [0, 0];
  if (doc[section].includes(text) || doc[section].length >= maxItems) return false;
  doc[section].push(clip(text, maxLen));
  return true;
}

export function createProjectBible(store, { projects, environment = process.env, now = Date.now, enabled = bibleEnabled(environment) } = {}) {
  if (!store || !projects) throw new TypeError('Project Bible 需要存储与项目服务');
  const iso = () => new Date(now()).toISOString();

  function rowsOf(projectId) {
    return store.list(BIBLE_KIND)
      .filter(row => row.projectId === projectId)
      .sort((left, right) => (right.version || 0) - (left.version || 0));
  }

  function requireEnabled() {
    if (!enabled) throw workError('Project Bible 未开启：请在服务端设置 LAGENT_PROJECT_BIBLE=1 后重启', 403);
  }

  function publicBible(project, row) {
    const doc = row?.doc ? normalizeBibleDoc(row.doc) : emptyBibleDoc();
    return {
      enabled: true,
      projectId: project.id,
      projectName: project.name || '',
      version: row?.version || 0,
      updatedAt: row?.createdAt || null,
      source: row?.source || '',
      restoredFrom: row?.restoredFrom || '',
      doc,
      markdown: renderBibleMarkdown(project, doc, { updatedAt: row?.createdAt || '', version: row?.version || 0 })
    };
  }

  function get(projectId) {
    const project = projects.getProject(projectId);
    if (!enabled) return { enabled: false, projectId: project.id, projectName: project.name || '', version: 0, updatedAt: null, source: '', restoredFrom: '', doc: null, markdown: '' };
    return publicBible(project, rowsOf(project.id)[0] || null);
  }

  function save(projectId, input, { source = 'ui', note = '', restoredFrom = '' } = {}) {
    requireEnabled();
    const project = projects.getProject(projectId);
    const doc = normalizeBibleDoc(input);
    const rows = rowsOf(project.id);
    const version = (rows[0]?.version || 0) + 1;
    const row = {
      id: randomUUID(), projectId: project.id, version, doc,
      source: ['ui', 'suggestion', 'restore'].includes(source) ? source : 'ui',
      note: typeof note === 'string' ? note.trim().slice(0, 200) : '',
      ...(restoredFrom ? { restoredFrom } : {}),
      createdAt: iso()
    };
    store.put(BIBLE_KIND, row);
    for (const extra of rowsOf(project.id).slice(MAX_VERSIONS)) store.delete(BIBLE_KIND, extra.id);
    return publicBible(project, row);
  }

  function history(projectId) {
    const project = projects.getProject(projectId);
    if (!enabled) return { enabled: false, versions: [] };
    return {
      enabled: true,
      versions: rowsOf(project.id).map(row => ({
        id: row.id, version: row.version, createdAt: row.createdAt, source: row.source,
        note: row.note || '', ...(row.restoredFrom ? { restoredFrom: row.restoredFrom } : {}),
        counts: countsOf(normalizeBibleDoc(row.doc))
      }))
    };
  }

  function restore(projectId, versionId) {
    requireEnabled();
    if (typeof versionId !== 'string' || !versionId.trim()) throw workError('缺少要恢复的版本 id', 400);
    const project = projects.getProject(projectId);
    const target = rowsOf(project.id).find(row => row.id === versionId.trim());
    if (!target) throw workError('要恢复的 Project Bible 版本不存在', 404);
    return save(project.id, target.doc, { source: 'restore', note: `恢复自 v${target.version}`, restoredFrom: target.id });
  }

  function suggestions(projectId) {
    const project = projects.getProject(projectId);
    if (!enabled) return { enabled: false, suggestions: [] };
    const current = rowsOf(project.id)[0]?.doc ? normalizeBibleDoc(rowsOf(project.id)[0].doc) : emptyBibleDoc();
    let brief = {};
    try { brief = projects.getBrief?.(project.id) || {}; } catch { brief = {}; }
    let changes = [];
    try { changes = typeof projects.listChanges === 'function' ? projects.listChanges(project.id) || [] : []; } catch { changes = []; }
    const result = [];
    const seen = new Set();
    const push = (section, raw, reason) => {
      const value = stripTag(raw);
      if (!value) return;
      const id = suggestionId(section, value);
      if (seen.has(id)) return;
      const exists = section === 'goal' ? Boolean(current.goal)
        : section === 'decisions' ? current.decisions.some(item => item.text === value)
          : section === 'milestones' ? current.milestones.some(item => item.title === value)
            : (current[section] || []).includes(value);
      if (exists) return;
      seen.add(id);
      result.push({ id, section, value: clip(value, section === 'goal' ? 400 : 200), reason });
    };
    if (brief.goal) push('goal', brief.goal, '项目简报·目标');
    for (const item of Array.isArray(brief.keyPoints) ? brief.keyPoints : []) push('rules', item, '项目简报·任务要点');
    for (const item of Array.isArray(brief.constraints) ? brief.constraints : []) push('style', item, '项目简报·约束与边界');
    for (const item of Array.isArray(brief.decisions) ? brief.decisions : []) push('decisions', item, '项目简报·关键决定');
    for (const item of Array.isArray(brief.verifyCommands) ? brief.verifyCommands : []) push('verifyCommands', item, '项目简报·接手先跑');
    for (const change of changes.slice(0, 8)) {
      if (change?.title) push('milestones', String(change.title).slice(0, 120), '最近项目变更');
    }
    return { enabled: true, suggestions: result.slice(0, 40) };
  }

  function accept(projectId, ids, { source = 'suggestion' } = {}) {
    requireEnabled();
    const project = projects.getProject(projectId);
    const wanted = new Set((Array.isArray(ids) ? ids : []).filter(id => typeof id === 'string' && id.trim()).map(id => id.trim()));
    if (!wanted.size) throw workError('请选择要采纳的候选条目', 400);
    const picked = suggestions(project.id).suggestions.filter(item => wanted.has(item.id));
    if (!picked.length) throw workError('没有找到可采纳的候选条目，可能已入库或已过期', 400);
    const latest = rowsOf(project.id)[0];
    const doc = latest?.doc ? normalizeBibleDoc(latest.doc) : emptyBibleDoc();
    let added = 0;
    for (const item of picked) if (addCandidate(doc, item.section, item.value)) added += 1;
    if (!added) throw workError('候选条目已存在于 Project Bible 中', 409);
    const saved = save(project.id, doc, { source, note: `采纳 ${added} 条候选` });
    return { ...saved, accepted: added };
  }

  return { enabled, get, save, history, restore, suggestions, accept };
}
