import { randomUUID } from 'node:crypto';

// 记忆底座（默认关闭，LAGENT_MEMORY_LEDGER=1）：
// append-only 原始事件日志作为唯一真源；SQLite FTS5 查询时检索（不可用/无命中回退 LIKE）+ 可选向量重排；
// 精选笔记投影带 provenance / supersede / expiry / 删除传播；改口旧规则立即失效；
// 决策记忆默认 suggest（不自动应用）；附带改口/过期/长程/删除传播评测用例。
export const MEMORY_LEDGER_FLAG = 'LAGENT_MEMORY_LEDGER';
export const MEMORY_LEDGER_SCHEMA = 'lagent.memory-ledger/1';
export const MEMORY_DEBUG_LIMIT = 500;
export const MEMORY_LEDGER_EVAL_CASES = Object.freeze([
  { id: 'correction-invalidates-old', title: '改口后旧规则立即失效', checks: ['旧规则不再出现在有效列表与检索结果', '新规则可被检索', '引用旧规则的精选笔记标为 superseded'] },
  { id: 'expiry', title: '过期笔记与事件自动失效', checks: ['expiresAt 到期的笔记状态为 expired 且不出现在默认检索/列表', '未过期内容保持 active'] },
  { id: 'long-term-retrieval', title: '长程检索与可选向量重排', checks: ['按关键词检索跨时间保留的长期事件', '传入向量时按余弦相似度重排且可单独用向量检索'] },
  { id: 'provenance-delete-propagation', title: 'provenance 与删除传播', checks: ['精选笔记必须引用存在的原始事件', '撤回/硬删除原始事件后关联笔记失效并从检索移除'] }
]);

export const memoryLedgerEnabled = environment => String(environment?.[MEMORY_LEDGER_FLAG] ?? '').trim() === '1';

const fail = (message, status = 400, code = 'MEMORY_LEDGER_ERROR') => Object.assign(new Error(message), { status, code });
const text = (value, max = 4000) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const listText = (value, maxItems = 30, maxLen = 120) => Array.isArray(value)
  ? [...new Set(value.map(item => text(item, maxLen)).filter(Boolean))].slice(0, maxItems)
  : [];
const ISO = '1970-01-01T00:00:00.000Z';
const EVENT_KINDS = new Set(['fact', 'rule', 'decision', 'preference', 'procedure', 'note', 'retraction', 'erase_audit']);
const SCOPES = new Set(['project', 'user', 'session', 'agent']);
const VECTOR_LIMIT = 256;

function parseTime(value, label) {
  if (value === undefined || value === null || value === '') return null;
  const stamp = Date.parse(String(value));
  if (!Number.isFinite(stamp)) throw fail(`${label} 必须是有效时间`, 400, 'MEMORY_LEDGER_INVALID');
  return new Date(stamp).toISOString();
}

function cosine(left, right) {
  if (!Array.isArray(left) || !Array.isArray(right) || !left.length || left.length !== right.length) return 0;
  let dot = 0; let a = 0; let b = 0;
  for (let index = 0; index < left.length; index += 1) {
    const x = Number(left[index]); const y = Number(right[index]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    dot += x * y; a += x * x; b += y * y;
  }
  if (!a || !b) return 0;
  return dot / Math.sqrt(a * b);
}

function searchTerms(query) {
  return [...new Set((String(query || '').match(/[\p{L}\p{N}_-]+/gu) || []).map(term => term.slice(0, 40)).filter(Boolean))].slice(0, 8);
}

export function createMemoryLedger({ store = null, environment = {}, enabled, now = () => new Date().toISOString(), fts = true } = {}) {
  if (!store) throw new TypeError('记忆底座需要 Store');
  const on = enabled === undefined ? memoryLedgerEnabled(environment) : enabled === true;
  const requireOn = () => { if (!on) throw fail('记忆底座未启用（LAGENT_MEMORY_LEDGER=1）', 403, 'MEMORY_LEDGER_DISABLED'); };
  const stamp = () => typeof now === 'function' ? now() : now;
  const nowMs = () => Date.parse(stamp());
  const db = store.db || null;
  let ftsReady = false;

  const events = ({ projectId, includeInactive = false, limit = 200 } = {}) => {
    const project = text(projectId, 100);
    const cap = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), MEMORY_DEBUG_LIMIT) : 200;
    const links = store.list('memory-ledger-link');
    const superseded = new Map();
    const retracted = new Map();
    for (const link of links) {
      if (link.type === 'supersede') superseded.set(link.previousEventId, link);
      if (link.type === 'retract' || link.type === 'erase') retracted.set(link.previousEventId, link);
    }
    const rows = store.list('memory-ledger-event')
      .filter(row => !project || row.projectId === project)
      .map(row => {
        const expired = Boolean(row.expiresAt && Date.parse(row.expiresAt) <= nowMs());
        const isSuperseded = superseded.has(row.id);
        const isRetracted = retracted.has(row.id);
        const active = !expired && !isSuperseded && !isRetracted && row.kind !== 'retraction' && row.kind !== 'erase_audit';
        return {
          ...row,
          active,
          status: isRetracted ? 'retracted' : isSuperseded ? 'superseded' : expired ? 'expired' : active ? 'active' : row.kind === 'retraction' ? 'retraction' : 'audit',
          ...(isSuperseded ? { supersededBy: superseded.get(row.id).noteId || superseded.get(row.id).by || null } : {})
        };
      })
      .filter(row => includeInactive || row.active)
      .sort((left, right) => Number(right.seq) - Number(left.seq));
    return rows.slice(0, cap);
  };

  function ftsInsert(event) {
    if (!ftsReady || !db) return;
    try { db.prepare('INSERT INTO memory_ledger_fts(event_id, project_id, text) VALUES(?,?,?)').run(event.id, event.projectId || '', event.text); } catch { /* FTS 失败回退扫描。 */ }
  }

  function ftsDelete(eventId) {
    if (!ftsReady || !db) return;
    try { db.prepare('DELETE FROM memory_ledger_fts WHERE event_id=?').run(eventId); } catch { /* 忽略。 */ }
  }

  // FTS5 查询时索引在 events() 定义之后初始化；老库首次开启时把已有事件补进索引。
  if (fts && db) {
    try {
      db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS memory_ledger_fts USING fts5(event_id UNINDEXED, project_id UNINDEXED, text)');
      ftsReady = true;
      const count = Number(db.prepare('SELECT COUNT(*) AS n FROM memory_ledger_fts').get()?.n || 0);
      if (count === 0) {
        for (const event of store.list('memory-ledger-event')) {
          db.prepare('INSERT INTO memory_ledger_fts(event_id, project_id, text) VALUES(?,?,?)').run(event.id, event.projectId || '', event.text);
        }
      }
    } catch { ftsReady = false; }
  }

  function append({ kind = 'fact', text: body, projectId = '', scope = 'project', source = 'user', expiresAt, tags, metadata } = {}) {
    requireOn();
    const normalizedKind = text(kind, 30) || 'fact';
    if (!EVENT_KINDS.has(normalizedKind)) throw fail('未知的记忆事件类型', 400, 'MEMORY_LEDGER_INVALID');
    const content = text(body, 4000);
    if (!content) throw fail('记忆事件正文不能为空', 400, 'MEMORY_LEDGER_INVALID');
    const normalizedScope = SCOPES.has(scope) ? scope : 'project';
    const existing = store.list('memory-ledger-event');
    const seq = existing.reduce((max, row) => Math.max(max, Number(row.seq) || 0), 0) + 1;
    const event = {
      id: `me-${randomUUID()}`,
      schema: MEMORY_LEDGER_SCHEMA,
      seq,
      kind: normalizedKind,
      text: content,
      projectId: text(projectId, 100),
      scope: normalizedScope,
      source: text(source, 60) || 'user',
      tags: listText(tags, 10, 32),
      ...(metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? { metadata } : {}),
      ...(parseTime(expiresAt, 'expiresAt') ? { expiresAt: parseTime(expiresAt, 'expiresAt') } : {}),
      createdAt: stamp()
    };
    store.put('memory-ledger-event', event);
    ftsInsert(event);
    return { enabled: true, event: events({ projectId: event.projectId, includeInactive: true, limit: MEMORY_DEBUG_LIMIT }).find(row => row.id === event.id) || event };
  }

  function correct({ previousEventId, text: body, projectId, expiresAt, source = 'user' } = {}) {
    requireOn();
    const previous = store.get('memory-ledger-event', text(previousEventId, 80));
    if (!previous) throw fail('被改口的原事件不存在', 404, 'MEMORY_LEDGER_EVENT_NOT_FOUND');
    const content = text(body, 4000);
    if (!content) throw fail('改口后的新内容不能为空', 400, 'MEMORY_LEDGER_INVALID');
    const created = append({
      kind: previous.kind === 'correction' ? 'rule' : previous.kind,
      text: content,
      projectId: projectId ?? previous.projectId,
      scope: previous.scope,
      source,
      expiresAt,
      tags: previous.tags,
      metadata: { ...(previous.metadata || {}), corrects: previous.id }
    });
    store.put('memory-ledger-link', { id: `ml-${randomUUID()}`, type: 'supersede', previousEventId: previous.id, noteId: created.event.id, at: stamp() });
    // 引用旧事件的精选笔记立即标记为 superseded（投影传播）。
    const affected = [];
    for (const note of store.list('memory-ledger-note')) {
      if (!Array.isArray(note.provenance) || !note.provenance.includes(previous.id)) continue;
      if (note.baseStatus !== 'active') continue;
      store.put('memory-ledger-link', { id: `ml-${randomUUID()}`, type: 'note-supersede', previousNoteId: note.id, noteId: 'correction', reason: `原事件 ${previous.id} 已被改口`, at: stamp() });
      affected.push(note.id);
    }
    return { enabled: true, previousEventId: previous.id, event: created.event, superseded: true, affectedNotes: affected };
  }

  function retract({ eventId, reason } = {}) {
    requireOn();
    const target = store.get('memory-ledger-event', text(eventId, 80));
    if (!target) throw fail('要撤回的事件不存在', 404, 'MEMORY_LEDGER_EVENT_NOT_FOUND');
    const note = append({ kind: 'retraction', text: text(reason, 600) || `撤回事件 ${target.id}`, projectId: target.projectId, scope: target.scope, source: 'system', metadata: { targetEventId: target.id } });
    store.put('memory-ledger-link', { id: `ml-${randomUUID()}`, type: 'retract', previousEventId: target.id, by: note.event.id, at: stamp() });
    const affected = propagateNoteDeletion(target.id, 'retracted');
    return { enabled: true, retraction: note.event, targetEventId: target.id, active: false, affectedNotes: affected };
  }

  function propagateNoteDeletion(eventId, reason) {
    const affected = [];
    for (const note of store.list('memory-ledger-note')) {
      if (!Array.isArray(note.provenance) || !note.provenance.includes(eventId)) continue;
      if (note.baseStatus === 'deleted') continue;
      store.put('memory-ledger-note', { ...note, baseStatus: 'deleted', deletedReason: reason, updatedAt: stamp() });
      affected.push(note.id);
    }
    return affected;
  }

  function erase({ eventIds, reason = '用户删除' } = {}) {
    requireOn();
    const ids = listText(eventIds, 50, 80);
    if (!ids.length) throw fail('需要 eventIds 才能删除原始事件', 400, 'MEMORY_LEDGER_INVALID');
    const removed = [];
    const affected = new Set();
    for (const id of ids) {
      const event = store.get('memory-ledger-event', id);
      if (!event) continue;
      store.delete('memory-ledger-event', id);
      store.delete('memory-ledger-vector', id);
      ftsDelete(id);
      store.put('memory-ledger-link', { id: `ml-${randomUUID()}`, type: 'erase', previousEventId: id, reason: text(reason, 200), at: stamp() });
      for (const noteId of propagateNoteDeletion(id, 'erased-source')) affected.add(noteId);
      removed.push(id);
    }
    if (!removed.length) throw fail('没有找到要删除的事件', 404, 'MEMORY_LEDGER_EVENT_NOT_FOUND');
    // 审计记录只保留数量与原因，不保留被删除原文。
    store.put('memory-ledger-event', {
      id: `me-${randomUUID()}`, schema: MEMORY_LEDGER_SCHEMA, seq: store.list('memory-ledger-event').length + 1,
      kind: 'erase_audit', text: `已删除 ${removed.length} 条原始事件（${text(reason, 100)}）`, projectId: '', scope: 'user', source: 'system', tags: [], createdAt: stamp()
    });
    return { enabled: true, erased: removed, affectedNotes: [...affected], mode: 'hard-delete', reason: text(reason, 200) };
  }

  function supersededOrRetracted() {
    const superseded = new Set();
    const inactive = new Set();
    for (const link of store.list('memory-ledger-link')) {
      if (link.type === 'supersede') superseded.add(link.previousEventId);
      if (link.type === 'retract' || link.type === 'erase') inactive.add(link.previousEventId);
    }
    return { superseded, inactive };
  }

  function publicNote(note, { links, eventIds } = {}) {
    const allLinks = links || store.list('memory-ledger-link');
    const existingEvents = eventIds || new Set(store.list('memory-ledger-event').map(row => row.id));
    const superseded = new Set(allLinks.filter(link => link.type === 'supersede').map(link => link.previousEventId));
    const retracted = new Set(allLinks.filter(link => link.type === 'retract' || link.type === 'erase').map(link => link.previousEventId));
    const noteSuperseded = allLinks.some(link => link.type === 'note-supersede' && link.previousNoteId === note.id);
    let status = 'active';
    let reason = '';
    if (note.baseStatus === 'deleted') { status = 'deleted'; reason = note.deletedReason || '已删除'; }
    else if (noteSuperseded) { status = 'superseded'; reason = '被新笔记或改口替代'; }
    else if (note.expiresAt && Date.parse(note.expiresAt) <= nowMs()) { status = 'expired'; reason = '已过期'; }
    else if ((note.provenance || []).some(id => !existingEvents.has(id))) { status = 'deleted'; reason = '来源事件已删除'; }
    else if ((note.provenance || []).some(id => superseded.has(id) || retracted.has(id))) { status = 'superseded'; reason = '来源事件已改口或撤回'; }
    return { ...note, status, active: status === 'active', ...(reason ? { statusReason: reason } : {}) };
  }

  function curate({ title, body, eventIds, projectId = '', scope = 'project', expiresAt, supersedes, tags } = {}) {
    requireOn();
    const provenance = listText(eventIds, 30, 80);
    if (!provenance.length) throw fail('精选笔记必须声明来源事件 eventIds（provenance）', 400, 'MEMORY_LEDGER_PROVENANCE_REQUIRED');
    for (const id of provenance) if (!store.get('memory-ledger-event', id)) throw fail(`来源事件不存在：${id}`, 400, 'MEMORY_LEDGER_PROVENANCE_MISSING');
    const heading = text(title, 200) || text(body, 80);
    if (!heading) throw fail('精选笔记需要标题或正文', 400, 'MEMORY_LEDGER_INVALID');
    const expires = parseTime(expiresAt, 'expiresAt');
    let previous = null;
    if (supersedes) {
      previous = store.get('memory-ledger-note', text(supersedes, 80));
      if (!previous) throw fail('被替代的精选笔记不存在', 404, 'MEMORY_LEDGER_NOTE_NOT_FOUND');
    }
    const note = {
      id: `mn-${randomUUID()}`,
      schema: MEMORY_LEDGER_SCHEMA,
      title: heading,
      body: text(body, 8000),
      provenance,
      projectId: text(projectId, 100),
      scope: SCOPES.has(scope) ? scope : 'project',
      tags: listText(tags, 10, 32),
      baseStatus: 'active',
      expiresAt: expires,
      createdAt: stamp(),
      updatedAt: stamp()
    };
    store.put('memory-ledger-note', note);
    if (previous) store.put('memory-ledger-link', { id: `ml-${randomUUID()}`, type: 'note-supersede', previousNoteId: previous.id, noteId: note.id, at: stamp() });
    return { enabled: true, note: publicNote(note) };
  }

  function notes({ projectId, includeInactive = false, limit = 100 } = {}) {
    requireOn();
    const project = text(projectId, 100);
    const cap = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 500) : 100;
    const links = store.list('memory-ledger-link');
    const eventIds = new Set(store.list('memory-ledger-event').map(row => row.id));
    return store.list('memory-ledger-note')
      .filter(note => !project || note.projectId === project)
      .map(note => publicNote(note, { links, eventIds }))
      .filter(note => includeInactive || note.active)
      .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)))
      .slice(0, cap);
  }

  function note(noteId) {
    requireOn();
    const row = store.get('memory-ledger-note', text(noteId, 80));
    if (!row) throw fail('精选笔记不存在', 404, 'MEMORY_LEDGER_NOTE_NOT_FOUND');
    return { enabled: true, note: publicNote(row) };
  }

  function deleteNote({ noteId, reason = '用户删除笔记' } = {}) {
    requireOn();
    const row = store.get('memory-ledger-note', text(noteId, 80));
    if (!row) throw fail('精选笔记不存在', 404, 'MEMORY_LEDGER_NOTE_NOT_FOUND');
    store.put('memory-ledger-note', { ...row, baseStatus: 'deleted', deletedReason: text(reason, 200), updatedAt: stamp() });
    return { enabled: true, deleted: row.id, note: publicNote({ ...row, baseStatus: 'deleted' }) };
  }

  function setVector(eventId, vector) {
    requireOn();
    const event = store.get('memory-ledger-event', text(eventId, 80));
    if (!event) throw fail('事件不存在', 404, 'MEMORY_LEDGER_EVENT_NOT_FOUND');
    if (!Array.isArray(vector) || !vector.length || vector.length > VECTOR_LIMIT || vector.some(value => !Number.isFinite(Number(value)))) {
      throw fail(`向量必须是不超过 ${VECTOR_LIMIT} 维的有限数字数组`, 400, 'MEMORY_LEDGER_VECTOR_INVALID');
    }
    const record = { id: event.id, vector: vector.map(Number), at: stamp() };
    store.put('memory-ledger-vector', record);
    return { enabled: true, eventId: event.id, dimensions: record.vector.length };
  }

  function keywordMatches(query, project) {
    const terms = searchTerms(query);
    if (!terms.length) return [];
    const scored = new Map();
    if (ftsReady && db) {
      try {
        const match = terms.map(term => `"${term.replace(/"/g, '""')}"`).join(' OR ');
        const rows = db.prepare('SELECT event_id, bm25(memory_ledger_fts) AS rank FROM memory_ledger_fts WHERE memory_ledger_fts MATCH ? LIMIT 200').all(match) || [];
        rows.forEach((row, index) => scored.set(String(row.event_id), Number(1 / (1 + index))));
      } catch { /* 回退 LIKE。 */ }
    }
    if (!scored.size) {
      for (const event of store.list('memory-ledger-event')) {
        if (project && event.projectId !== project) continue;
        const lower = String(event.text || '').toLowerCase();
        const hits = terms.filter(term => lower.includes(term.toLowerCase())).length;
        if (hits) scored.set(event.id, hits / terms.length);
      }
    }
    return [...scored.entries()].map(([eventId, score]) => ({ eventId, score, mode: ftsReady && scored.size ? 'fts5' : 'like' }));
  }

  function search({ query = '', vector, projectId = '', limit = 10, includeInactive = false } = {}) {
    requireOn();
    const project = text(projectId, 100);
    const cap = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 50) : 10;
    const terms = searchTerms(query);
    const activeEvents = new Map(events({ projectId: project, includeInactive, limit: MEMORY_DEBUG_LIMIT }).map(event => [event.id, event]));
    const vectorMap = new Map(store.list('memory-ledger-vector').map(row => [row.id, row.vector]));
    const hasVector = Array.isArray(vector) && vector.length > 0;
    if (!terms.length && !hasVector) return { enabled: true, query: '', mode: 'none', vector: false, items: [] };
    const byId = new Map();
    let mode = 'vector';
    if (terms.length) {
      const keyword = keywordMatches(terms.join(' '), project);
      mode = keyword[0]?.mode || 'like';
      for (const item of keyword) {
        const event = activeEvents.get(item.eventId);
        if (!event) continue;
        byId.set(item.eventId, { event, score: item.score });
      }
    }
    if (hasVector) {
      for (const [id, stored] of vectorMap) {
        if (!activeEvents.has(id)) continue;
        const similarity = cosine(vector, stored);
        if (similarity <= 0) continue;
        const current = byId.get(id);
        if (current) current.score += similarity * 0.5;
        else byId.set(id, { event: activeEvents.get(id), score: similarity });
      }
    }
    const items = [...byId.values()]
      .sort((left, right) => right.score - left.score || Number(right.event.seq) - Number(left.event.seq))
      .slice(0, cap)
      .map(({ event, score }) => ({
        eventId: event.id, kind: event.kind, text: event.text, projectId: event.projectId, scope: event.scope,
        source: event.source, tags: event.tags, seq: event.seq, createdAt: event.createdAt,
        score: Number(score.toFixed(4)), vectorScore: vectorMap.has(event.id) ? Number(cosine(vector || [], vectorMap.get(event.id)).toFixed(4)) : null
      }));
    return { enabled: true, query: text(query, 300), mode, vector: hasVector, items };
  }

  function decisionMode() {
    const configured = text(environment?.LAGENT_DECISION_MODE, 30);
    return { mode: 'suggest', autoApply: false, configured: configured || 'suggest', note: '决策记忆默认只给建议（suggest），不会自动应用到计划或执行。' };
  }

  function suggest({ goal, suggestion, projectId = '', mode } = {}) {
    requireOn();
    const goalText = text(goal, 1000);
    if (!goalText) throw fail('需要 goal 才能记录决策建议', 400, 'MEMORY_LEDGER_INVALID');
    const requested = text(mode, 30);
    if (requested && requested !== 'suggest') throw fail('决策记忆默认且当前仅支持 suggest 模式，不会自动应用', 400, 'MEMORY_LEDGER_AUTO_DISABLED');
    const record = {
      id: `ms-${randomUUID()}`,
      schema: MEMORY_LEDGER_SCHEMA,
      goal: goalText,
      suggestion: suggestion && typeof suggestion === 'object' && !Array.isArray(suggestion) ? suggestion : { text: text(suggestion, 1000) },
      projectId: text(projectId, 100),
      mode: 'suggest',
      autoApplied: false,
      status: 'suggested',
      createdAt: stamp()
    };
    store.put('memory-ledger-suggestion', record);
    return { enabled: true, mode: 'suggest', autoApplied: false, suggestion: record };
  }

  function suggestions({ projectId = '', limit = 50 } = {}) {
    requireOn();
    const project = text(projectId, 100);
    const cap = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 200) : 50;
    const rows = store.list('memory-ledger-suggestion')
      .filter(row => !project || row.projectId === project)
      .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)))
      .slice(0, cap);
    return { enabled: true, mode: 'suggest', suggestions: rows };
  }

  function acceptSuggestion({ id, by = 'desktop' } = {}) {
    requireOn();
    const row = store.get('memory-ledger-suggestion', text(id, 80));
    if (!row) throw fail('决策建议不存在', 404, 'MEMORY_LEDGER_SUGGESTION_NOT_FOUND');
    if (row.status === 'accepted') return { enabled: true, suggestion: row, idempotent: true };
    const next = { ...row, status: 'accepted', acceptedBy: text(by, 80) || 'desktop', acceptedAt: stamp(), autoApplied: false };
    store.put('memory-ledger-suggestion', next);
    return { enabled: true, suggestion: next, idempotent: false };
  }

  function status() {
    let noteCount = 0;
    let activeNotes = 0;
    try { const all = notes({ includeInactive: true, limit: 500 }); noteCount = all.length; activeNotes = all.filter(item => item.active).length; } catch { /* 忽略。 */ }
    return {
      enabled: on,
      flag: MEMORY_LEDGER_FLAG,
      schema: MEMORY_LEDGER_SCHEMA,
      appendOnly: true,
      fts5: ftsReady,
      vector: true,
      events: store.list('memory-ledger-event').length,
      notes: noteCount,
      activeNotes,
      decision: decisionMode(),
      evalCases: MEMORY_LEDGER_EVAL_CASES.length
    };
  }

  function evalCases() {
    requireOn();
    return { enabled: true, schema: MEMORY_LEDGER_SCHEMA, cases: MEMORY_LEDGER_EVAL_CASES.map(item => ({ ...item, checks: [...item.checks] })), total: MEMORY_LEDGER_EVAL_CASES.length };
  }

  return { enabled: on, status, append, events, correct, retract, erase, curate, notes, note, deleteNote, setVector, search, decisionMode, suggest, suggestions, acceptSuggestion, evalCases };
}
