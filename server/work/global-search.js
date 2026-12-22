import { workError } from './domain.js';

// 全局搜索：聚合项目、Bible、参考、技能、交付物、决策与外部会话的本地内存索引（懒构建、可重建、短 TTL）。
// 外部会话正文只在显式设置 LAGENT_EXTERNAL_INDEX=1 时建索引，且索引只存在本进程内存，不写盘、不上云。
// 整个能力默认关闭（LAGENT_GLOBAL_SEARCH=1）；关闭时返回 enabled:false，不改动既有 Ctrl+K 本地结果。

export const GLOBAL_SEARCH_FLAG = 'LAGENT_GLOBAL_SEARCH';
export const EXTERNAL_INDEX_FLAG = 'LAGENT_EXTERNAL_INDEX';
export const SEARCH_SOURCES = Object.freeze([
  { id: 'external', label: '外部 Agent 会话' },
  { id: 'projects', label: '项目' },
  { id: 'bible', label: 'Project Bible' },
  { id: 'references', label: '参考素材' },
  { id: 'skills', label: '技能' },
  { id: 'deliverables', label: '交付物' },
  { id: 'decisions', label: '决策' }
]);
const SOURCE_IDS = new Set(SEARCH_SOURCES.map(item => item.id));
const CACHE_TTL_MS = 15000;
const MAX_QUERY = 120;
const MAX_DOCS_PER_SOURCE = 800;
const PUBLIC_SOURCES = SEARCH_SOURCES.map(item => ({ ...item }));

export function globalSearchEnabled(environment = process.env) {
  return environment?.[GLOBAL_SEARCH_FLAG] === '1';
}

export function externalIndexEnabled(environment = process.env) {
  return environment?.[EXTERNAL_INDEX_FLAG] === '1';
}

const clip = (value, max) => {
  const text = String(value ?? '');
  return text.length > max ? text.slice(0, max) : text;
};

function linesOf(value, maxItems = 40) {
  if (Array.isArray(value)) return value.slice(0, maxItems).map(item => typeof item === 'string' ? item : (item && typeof item === 'object' ? Object.values(item).filter(part => typeof part === 'string').join(' ') : String(item ?? ''))).join('\n');
  if (value && typeof value === 'object') return Object.values(value).filter(part => typeof part === 'string').join('\n');
  return typeof value === 'string' ? value : '';
}

function bigramsOf(text) {
  const result = new Set();
  for (const chunk of String(text || '').toLowerCase().split(/[\s,，。；;、/!?！？()（）]+/)) {
    if (chunk.length >= 2) result.add(chunk);
    for (let index = 0; index + 1 < chunk.length; index++) result.add(chunk.slice(index, index + 2));
  }
  return [...result];
}

function buildSnippet(text, terms, radius = 44) {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  if (!source) return { snippet: '', highlights: [] };
  const lower = source.toLowerCase();
  let position = -1;
  for (const term of [...terms].sort((left, right) => right.length - left.length)) {
    const at = lower.indexOf(term);
    if (at >= 0 && (position < 0 || at < position)) position = at;
  }
  let start = position < 0 ? 0 : Math.max(0, position - radius);
  const end = position < 0 ? Math.min(source.length, radius * 2) : Math.min(source.length, position + radius + 44);
  if (start > 0) {
    const space = source.indexOf(' ', start);
    if (space >= 0 && space < position && space - start < 16) start = space + 1;
  }
  const raw = source.slice(start, end);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < source.length ? '…' : '';
  const snippet = `${prefix}${raw}${suffix}`;
  const snippetLower = raw.toLowerCase();
  const highlights = [];
  for (const term of terms) {
    if (!term) continue;
    let from = 0;
    while (highlights.length < 8) {
      const at = snippetLower.indexOf(term, from);
      if (at < 0) break;
      const range = [prefix.length + at, prefix.length + at + term.length];
      if (!highlights.some(existing => existing[0] === range[0] && existing[1] === range[1])) highlights.push(range);
      from = at + term.length;
    }
  }
  highlights.sort((left, right) => left[0] - right[0]);
  return { snippet, highlights };
}

function scoreDoc(doc, query, terms) {
  const title = doc.title.toLowerCase();
  const body = doc.body.toLowerCase();
  let score = 0;
  if (title === query) score += 12;
  else if (title.includes(query)) score += 6;
  if (body.includes(query)) score += 4;
  let matched = 0;
  for (const term of terms) {
    let hit = false;
    if (title.includes(term)) { score += 2; hit = true; }
    if (body.includes(term)) { score += 1; hit = true; }
    if (hit) matched += 1;
  }
  const full = title.includes(query) || body.includes(query);
  const enough = terms.length === 0 || matched >= Math.max(1, Math.ceil(terms.length * 0.5));
  return (full || enough) && score > 0 ? score : 0;
}

function projectNameOf(projects, projectId) {
  const project = projects.get(projectId);
  return project?.name || '';
}

export function createGlobalSearch({ store, externalSessions = null, projects = null, environment = process.env, ownerId = 'local', now = Date.now, enabled = globalSearchEnabled(environment), externalIndex = externalIndexEnabled(environment) } = {}) {
  if (!store) throw new TypeError('全局搜索需要存储');
  let cache = null;

  function visible(row) {
    if (!row || typeof row !== 'object') return false;
    return !row.ownerId || row.ownerId === ownerId;
  }

  function latestByName(rows, keyOf) {
    const latest = new Map();
    for (const row of rows) {
      const key = keyOf(row);
      const current = latest.get(key);
      if (!current || String(row.updatedAt || row.createdAt || '').localeCompare(String(current.updatedAt || current.createdAt || '')) >= 0) latest.set(key, row);
    }
    return [...latest.values()];
  }

  function projectDocs(projectsById) {
    const docs = [];
    for (const row of store.list('work-project').slice(0, MAX_DOCS_PER_SOURCE)) {
      if (!visible(row)) continue;
      projectsById.set(row.id, row);
      docs.push({
        id: row.id, source: 'projects', title: row.name || '未命名项目', projectId: row.id, projectName: row.name || '',
        url: `/projects/${row.id}`, ownerId: row.ownerId,
        body: [row.goal, row.description, row.gitBranch, row.summary].filter(part => typeof part === 'string' && part.trim()).join('\n'),
        meta: row.gitBranch ? `分支 ${row.gitBranch}` : '项目'
      });
    }
    return docs;
  }

  function bibleDocs(projectsById) {
    const rows = latestByName(store.list('work-project-bible').filter(visible), row => String(row.projectId || ''));
    return rows.slice(0, MAX_DOCS_PER_SOURCE).map(row => {
      const doc = row.doc || {};
      const name = projectNameOf(projectsById, row.projectId) || '项目';
      return {
        id: `${row.projectId}:bible`, source: 'bible', title: `${name} · Project Bible`, projectId: row.projectId, projectName: name,
        url: `/projects/${row.projectId}`, ownerId: row.ownerId, meta: `v${row.version || 1}`,
        body: [doc.goal, linesOf(doc.rules), linesOf(doc.style), linesOf(doc.prohibitions), linesOf(doc.decisions), linesOf(doc.verifyCommands), linesOf(doc.notes), linesOf(doc.glossary)].filter(Boolean).join('\n')
      };
    });
  }

  function referenceDocs(projectsById) {
    return store.list('work-project-reference').filter(visible).slice(0, MAX_DOCS_PER_SOURCE).map(row => {
      const name = projectNameOf(projectsById, row.projectId) || '项目';
      const steps = Array.isArray(row.steps) ? row.steps.join('\n') : '';
      return {
        id: row.id, source: 'references', title: row.name || '未命名参考', projectId: row.projectId, projectName: name,
        url: `/projects/${row.projectId}`, ownerId: row.ownerId, meta: `${row.kind || '参考'}${row.purpose ? ` · ${row.purpose}` : ''}`,
        body: [row.note, row.url, row.promptCard?.prompt, steps].filter(Boolean).join('\n')
      };
    });
  }

  function skillDocs() {
    const docs = [];
    for (const row of latestByName(store.list('work-captured-skill').filter(visible), item => `${item.projectId || ''}:${item.slug}`)) {
      const name = row.name || row.slug || '技能';
      docs.push({
        id: row.id, source: 'skills', title: name, projectId: row.projectId || '', projectName: row.projectId || '',
        url: row.projectId ? `/projects/${row.projectId}` : '/skills', ownerId: row.ownerId,
        meta: `${row.status === 'enabled' ? '已启用' : row.status === 'disabled' ? '已停用' : '草稿'} · v${row.version || 1}`,
        body: [row.description, row.body].filter(Boolean).join('\n')
      });
    }
    for (const row of store.list('work-work-skill').filter(visible).slice(0, MAX_DOCS_PER_SOURCE)) {
      docs.push({
        id: row.id, source: 'skills', title: row.name || row.title || '已安装技能', projectId: row.projectId || '', projectName: '',
        url: '/skills', ownerId: row.ownerId, meta: String(row.scope || 'skill'),
        body: [row.description, row.summary, row.body].filter(Boolean).join('\n')
      });
    }
    return docs;
  }

  function deliverableDocs(projectsById) {
    const rows = store.list('work-report').filter(visible)
      .sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')))
      .slice(0, MAX_DOCS_PER_SOURCE);
    return rows.map(row => {
      const projectId = row.projectId || '';
      const name = projectNameOf(projectsById, projectId) || '';
      const title = row.title || clip(row.summary, 48) || (row.kind === 'ready' ? '交付报告' : '执行报告');
      return {
        id: row.id, source: 'deliverables', title, projectId, projectName: name,
        url: row.ticketId ? `/tickets/${row.ticketId}` : '/runs', ownerId: row.ownerId,
        meta: `${row.kind || 'report'}${row.ticketId ? ` · 任务 ${String(row.ticketId).slice(0, 8)}` : ''}`,
        body: [row.summary, row.detail, row.output].filter(Boolean).join('\n')
      };
    });
  }

  function decisionDocs(projectsById) {
    const docs = [];
    for (const row of store.list('decision-rule').filter(visible).slice(0, MAX_DOCS_PER_SOURCE)) {
      const name = projectNameOf(projectsById, row.projectId) || '';
      docs.push({
        id: row.id, source: 'decisions', title: row.title || row.name || `决策规则 · ${row.type || 'rule'}`, projectId: row.projectId || '', projectName: name,
        url: '/settings', ownerId: row.ownerId, meta: `规则 · ${row.status || 'candidate'}`,
        body: [row.description, row.note, row.type, row.summary].filter(Boolean).join('\n')
      });
    }
    for (const row of store.list('decision-event').filter(visible).slice(0, MAX_DOCS_PER_SOURCE)) {
      if (row.ownerId !== ownerId) continue;
      const name = projectNameOf(projectsById, row.projectId) || '';
      docs.push({
        id: row.id, source: 'decisions', title: row.summary || `决策 · ${row.kind || 'event'}`, projectId: row.projectId || '', projectName: name,
        url: '/runs', ownerId: row.ownerId, meta: `决策事件 · ${row.kind || 'plan'}`,
        body: [row.reason, row.autoAction, row.userAction, row.cancelReason].filter(Boolean).join('\n')
      });
    }
    return docs;
  }

  function externalDocs() {
    if (!externalSessions || typeof externalSessions.snapshot !== 'function') return [];
    let sessions = [];
    try { sessions = externalSessions.snapshot(); } catch { return []; }
    return sessions.slice(0, MAX_DOCS_PER_SOURCE).map(session => {
      let body = [session.projectName, session.agentName, session.lastMessagePreview].filter(Boolean).join('\n');
      if (externalIndex && typeof externalSessions.messages === 'function') {
        try {
          const result = externalSessions.messages(session.id, { limit: 80 });
          const texts = (result?.messages || []).map(message => clip(typeof message.text === 'string' ? message.text : (Array.isArray(message.parts) ? message.parts.map(part => part?.text || '').join(' ') : ''), 400)).filter(Boolean);
          if (texts.length) body = `${body}\n${texts.join('\n')}`;
        } catch { /* 单个会话读取失败不影响其余结果 */ }
      }
      return {
        id: session.id, source: 'external', title: session.title || session.projectName || '外部会话',
        projectId: '', projectName: session.projectName || '', url: `/external-sessions/${encodeURIComponent(session.id)}`,
        meta: `${session.agentName || session.agentId || 'Agent'} · ${session.status || ''}`.trim(), body
      };
    });
  }

  function buildIndex() {
    const projectsById = new Map();
    const docs = [
      ...projectDocs(projectsById),
      ...bibleDocs(projectsById),
      ...referenceDocs(projectsById),
      ...skillDocs(),
      ...deliverableDocs(projectsById),
      ...decisionDocs(projectsById),
      ...externalDocs()
    ];
    return { docs, builtAt: now(), projectsById };
  }

  function index() {
    if (!cache || now() - cache.builtAt > CACHE_TTL_MS) cache = buildIndex();
    return cache;
  }

  function rebuild() {
    if (!enabled) throw workError('全局搜索未开启：请在服务端设置 LAGENT_GLOBAL_SEARCH=1 后重启', 403);
    cache = buildIndex();
    return { enabled: true, docs: cache.docs.length, builtAt: cache.builtAt, externalIndex };
  }

  function search(input = {}) {
    const q = clip(String(input.q || '').trim(), MAX_QUERY).toLowerCase();
    const sources = Array.isArray(input.sources) && input.sources.length ? input.sources.filter(id => SOURCE_IDS.has(id)) : SEARCH_SOURCES.map(item => item.id);
    if (!enabled) return { enabled: false, query: q, groups: [], total: 0 };
    if (!q) return { enabled: true, query: '', groups: [], total: 0, externalIndex, sources: PUBLIC_SOURCES };
    const buildFrom = index();
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
    const limit = Math.min(20, Math.max(1, Number(input.limit) || 5));
    const terms = q.includes(' ') ? q.split(/\s+/).filter(Boolean) : bigramsOf(q).slice(0, 8);
    const hits = [];
    for (const doc of buildFrom.docs) {
      if (!sources.includes(doc.source)) continue;
      if (projectId && doc.projectId !== projectId) continue;
      if (doc.ownerId && doc.ownerId !== ownerId) continue;
      const score = scoreDoc(doc, q, terms);
      if (score <= 0) continue;
      hits.push({ doc, score });
    }
    hits.sort((left, right) => right.score - left.score);
    const groups = [];
    let total = 0;
    for (const source of SEARCH_SOURCES) {
      if (!sources.includes(source.id)) continue;
      const items = hits.filter(hit => hit.doc.source === source.id).slice(0, limit).map(({ doc, score }) => {
        const { snippet, highlights } = buildSnippet(doc.title.includes(q) ? `${doc.title}\n${doc.body}` : doc.body || doc.title, terms.length ? terms : [q]);
        return {
          id: doc.id, source: doc.source, title: doc.title, snippet, highlights,
          url: doc.url || '', meta: doc.meta || '', projectId: doc.projectId || '', projectName: doc.projectName || '', score
        };
      });
      if (!items.length) continue;
      total += items.length;
      groups.push({ source: source.id, label: source.label, items });
    }
    return { enabled: true, query: q, groups, total, externalIndex, builtAt: buildFrom.builtAt, sources: PUBLIC_SOURCES };
  }

  return { enabled, externalIndex, search, rebuild, sources: () => PUBLIC_SOURCES.map(item => ({ ...item })) };
}
