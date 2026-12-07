import { createHash, randomUUID } from 'node:crypto';

// P0 注入编译器：只把 confirmed 笔记压成一份有上限的 MEMORY.md 块。
// 头部是索引与链接，细节下移；行数和字节数先到者为准。
export const MEMORY_INJECT_DEFAULTS = Object.freeze({
  maxLines: 200,
  maxBytes: 8 * 1024,
  detailNotes: 6,
  minConfidence: 0.5
});

const text = (value, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const bytesOf = value => Buffer.byteLength(String(value || ''), 'utf8');

// 索引里的每条笔记都带一行摘要；细节区只放前 N 条，避免后面的链接没有实际内容。
function summaryOf(note) {
  const lines = String(note.body || '').split('\n').map(line => line.trim()).filter(Boolean);
  const rule = lines.find(line => /^(?:规则|rule)\s*[:：]/i.test(line)) || lines[0] || '';
  return text(rule.replace(/^(?:规则|rule)\s*[:：]\s*/i, ''), 160);
}

function snapshotError(message, status = 400, code = 'MEMORY_SNAPSHOT_INVALID') {
  return Object.assign(new Error(message), { status, code });
}

function rowToSnapshot(row, { includeContent = true } = {}) {
  const snapshot = {
    id: row.id,
    projectId: row.project_id,
    compiledAt: row.compiled_at,
    noteIds: JSON.parse(row.note_ids || '[]'),
    pageIds: JSON.parse(row.page_ids || '[]'),
    bytes: row.bytes,
    hash: row.hash,
    previousSnapshotId: row.previous_snapshot_id || null,
    pinned: row.pinned === 1
  };
  if (includeContent) snapshot.content = row.content;
  return snapshot;
}

function compose({ notes, at, maxLines, maxBytes, detailNotes }) {
  const entries = [];
  const push = (line, noteId = null) => entries.push({ line: String(line ?? ''), noteId });
  push('# 项目经验记忆（Lagent 自动编译）');
  push(`> 只读索引；细节以来源事件为准。已确认 ${notes.length} 条。`);
  push('');
  push('## 索引');
  for (const note of notes) {
    const summary = summaryOf(note);
    push(`- [${text(note.title, 80)}](memory://note/${note.id}) · ${note.kind} · 置信度 ${Number(note.confidence || 0).toFixed(2)} · 核对 ${note.lastVerifiedAt || '未核对'}`, note.id);
    if (summary) push(`  ${summary}`, note.id);
  }
  push('');
  const details = notes.slice(0, detailNotes);
  if (details.length) {
    push('## 细节（按置信度与最近核对排序）');
    for (const note of details) {
      push(`### ${text(note.title, 120)}`, note.id);
      for (const line of String(note.body || '').split('\n')) push(line, note.id);
      push('', note.id);
    }
  }

  const kept = [];
  const included = new Set();
  let bytes = 0;
  for (const entry of entries) {
    if (kept.length >= maxLines) break;
    const next = bytes + bytesOf(entry.line) + (kept.length ? 1 : 0);
    if (next > maxBytes) break;
    kept.push(entry.line);
    bytes = next;
    if (entry.noteId) included.add(entry.noteId);
  }
  const content = kept.join('\n');
  if (!content) return null;
  return {
    content,
    bytes: bytesOf(content),
    noteIds: notes.filter(note => included.has(note.id)).map(note => note.id)
  };
}

export function createMemoryInjection({
  store,
  memoryNotes,
  maxLines = MEMORY_INJECT_DEFAULTS.maxLines,
  maxBytes = MEMORY_INJECT_DEFAULTS.maxBytes,
  detailNotes = MEMORY_INJECT_DEFAULTS.detailNotes,
  minConfidence = MEMORY_INJECT_DEFAULTS.minConfidence,
  now = () => new Date().toISOString(),
  log = () => {}
} = {}) {
  if (!store?.db) throw new TypeError('注入编译器需要 Store');
  if (!memoryNotes?.listConfirmed) throw new TypeError('注入编译器需要记忆笔记服务');
  const limitLines = Number.isSafeInteger(maxLines) && maxLines > 0 ? maxLines : MEMORY_INJECT_DEFAULTS.maxLines;
  const limitBytes = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : MEMORY_INJECT_DEFAULTS.maxBytes;
  const limitDetails = Number.isSafeInteger(detailNotes) && detailNotes >= 0 ? detailNotes : MEMORY_INJECT_DEFAULTS.detailNotes;
  const limitConfidence = Number.isFinite(minConfidence) ? Math.max(0, Math.min(1, minConfidence)) : MEMORY_INJECT_DEFAULTS.minConfidence;

  const enabledFor = projectId => {
    try { return Boolean(memoryNotes.enabledFor?.(projectId)); } catch { return false; }
  };

  // 没有达到置信度阈值的笔记视为不可注入；此时旧 digest 仍然负责兜底。
  function injectable(projectId, { at = now(), limit = 1000 } = {}) {
    return memoryNotes.listConfirmed(projectId, { at, limit, minConfidence: limitConfidence });
  }

  function latest(projectId) {
    const id = text(projectId, 100);
    if (!id) return null;
    const stored = store.db.prepare(`SELECT * FROM injected_snapshots
      WHERE project_id=? ORDER BY compiled_at DESC, rowid DESC LIMIT 1`).get(id);
    return stored ? rowToSnapshot(stored) : null;
  }

  function insert(snapshot) {
    store.db.prepare(`INSERT INTO injected_snapshots
      (id,project_id,compiled_at,note_ids,page_ids,bytes,hash,previous_snapshot_id,pinned,content)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      snapshot.id, snapshot.projectId, snapshot.compiledAt,
      JSON.stringify(snapshot.noteIds), JSON.stringify(snapshot.pageIds),
      snapshot.bytes, snapshot.hash, snapshot.previousSnapshotId, snapshot.pinned ? 1 : 0, snapshot.content
    );
  }

  function compile(projectId, { at = now() } = {}) {
    const id = text(projectId, 100);
    if (!id) throw snapshotError('项目 id 无效');
    if (!enabledFor(id)) return null;
    const notes = injectable(id, { at });
    if (!notes.length) return null;
    const composed = compose({ notes, at, maxLines: limitLines, maxBytes: limitBytes, detailNotes: limitDetails });
    if (!composed) return null;
    const hash = createHash('sha256').update(composed.content).digest('hex');
    const previous = latest(id);
    if (previous && previous.hash === hash && JSON.stringify(previous.noteIds) === JSON.stringify(composed.noteIds)) {
      return previous;
    }
    const snapshot = {
      id: randomUUID(),
      projectId: id,
      compiledAt: at,
      noteIds: composed.noteIds,
      pageIds: [],
      bytes: composed.bytes,
      hash,
      previousSnapshotId: previous?.id || null,
      pinned: false,
      content: composed.content
    };
    insert(snapshot);
    log({ event: 'memory.snapshot.compiled', projectId: id, snapshotId: snapshot.id, bytes: snapshot.bytes, notes: snapshot.noteIds.length });
    return snapshot;
  }

  function blockFor(projectId) {
    try {
      if (!enabledFor(projectId)) return '';
      const notes = injectable(projectId);
      const previous = latest(projectId);
      if (previous) {
        const newest = notes.length
          ? Math.max(...notes.map(note => Date.parse(note.updatedAt || note.createdAt || '') || 0))
          : 0;
        // 回滚快照会 pinned；在用户再次批准/新增笔记或手动重编译之前，保持旧内容。
        if (previous.pinned && Date.parse(previous.compiledAt) >= newest) return previous.content;
        if (!notes.length) return '';
        const currentIds = new Set(notes.map(note => note.id));
        const removed = previous.noteIds.some(id => !currentIds.has(id));
        // 回滚出的普通快照也保持内容；只有新增/过期/替换笔记才重编译。
        if (!removed && Date.parse(previous.compiledAt) >= newest) return previous.content;
      }
      if (!notes.length) return '';
      return compile(projectId)?.content || '';
    } catch {
      return '';
    }
  }

  // 旧项目 digest 是否应该让位：存在可注入笔记，或当前有固定回滚快照。
  function ready(projectId) {
    try {
      if (!enabledFor(projectId)) return false;
      if (latest(projectId)?.pinned) return true;
      return injectable(projectId, { limit: 1 }).length > 0;
    } catch {
      return false;
    }
  }

  function list(projectId, { limit = 20 } = {}) {
    const id = text(projectId, 100);
    if (!id) return [];
    const size = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20;
    return store.db.prepare(`SELECT * FROM injected_snapshots
      WHERE project_id=? ORDER BY compiled_at DESC, rowid DESC LIMIT ?`).all(id, size)
      .map(row => rowToSnapshot(row, { includeContent: false }));
  }

  function get(projectId, snapshotId) {
    const id = text(projectId, 100);
    const sid = text(snapshotId, 100);
    if (!id || !sid) throw snapshotError('快照 id 无效');
    const row = store.db.prepare('SELECT * FROM injected_snapshots WHERE id=? AND project_id=?').get(sid, id);
    if (!row) throw snapshotError('注入快照不存在', 404, 'MEMORY_SNAPSHOT_NOT_FOUND');
    return rowToSnapshot(row);
  }

  // 回滚不删历史：用旧快照内容新建一份“当前快照”，previous 指向回滚前的最新快照。
  function rollback(projectId, snapshotId) {
    const id = text(projectId, 100);
    if (!id) throw snapshotError('项目 id 无效');
    const target = get(id, snapshotId);
    const current = latest(id);
    if (current && current.id === target.id) return current;
    const snapshot = {
      id: randomUUID(),
      projectId: id,
      compiledAt: now(),
      noteIds: target.noteIds,
      pageIds: target.pageIds,
      bytes: target.bytes,
      hash: target.hash,
      previousSnapshotId: current?.id || null,
      pinned: true,
      content: target.content
    };
    insert(snapshot);
    log({ event: 'memory.snapshot.rollback', projectId: id, snapshotId: snapshot.id, previous: snapshot.previousSnapshotId });
    return snapshot;
  }

  return {
    enabledFor,
    limits: { maxLines: limitLines, maxBytes: limitBytes, detailNotes: limitDetails, minConfidence: limitConfidence },
    compile,
    blockFor,
    ready,
    latest,
    list,
    get,
    rollback
  };
}
