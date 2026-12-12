import { createHash, randomUUID } from 'node:crypto';

// 记忆页：比单条笔记更长、可互相 [[双链]] 的项目知识页。
// 一页一主：writer 首次写入后不可更换；并发写入用 expectedVersion 做乐观锁。
export const MEMORY_PAGE_LIMITS = Object.freeze({
  titleChars: 120,
  bodyChars: 20000,
  pagesPerProject: 200,
  linksPerPage: 80
});

const text = (value, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const pageError = (message, status = 400, code = 'MEMORY_PAGE_INVALID') => Object.assign(new Error(message), { status, code });
const safeJson = (value, fallback) => { try { return JSON.parse(value); } catch { return fallback; } };

export function pageLinks(body) {
  const found = [];
  const pattern = /\[\[([^\[\]\n]{1,120})\]\]/g;
  for (const match of String(body || '').matchAll(pattern)) {
    const title = match[1].trim();
    if (title && !found.includes(title)) found.push(title);
    if (found.length >= MEMORY_PAGE_LIMITS.linksPerPage) break;
  }
  return found;
}

function rowToPage(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    body: row.body,
    links: safeJson(row.links_json, []),
    noteIds: safeJson(row.note_ids_json, []),
    writer: row.writer,
    version: Number(row.version) || 1,
    contentHash: row.content_hash,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

export function createMemoryPages(store, {
  ownerId = 'local',
  now = () => new Date().toISOString(),
  log = () => {}
} = {}) {
  if (!store?.db) throw new TypeError('记忆页需要 Store');
  const owner = text(ownerId, 100) || 'local';

  function list(projectId) {
    const id = text(projectId, 100);
    if (!id) throw pageError('项目 id 无效');
    return store.db.prepare('SELECT * FROM memory_pages WHERE project_id=? AND owner=? ORDER BY updated_at DESC, title ASC')
      .all(id, owner).map(rowToPage);
  }

  function get(projectId, pageId) {
    const id = text(projectId, 100);
    const pid = text(pageId, 100);
    if (!id || !pid) throw pageError('记忆页 id 无效');
    const row = store.db.prepare('SELECT * FROM memory_pages WHERE id=? AND project_id=? AND owner=?').get(pid, id, owner);
    if (!row) throw pageError('记忆页不存在', 404, 'MEMORY_PAGE_NOT_FOUND');
    return rowToPage(row);
  }

  function byTitle(projectId, title) {
    return store.db.prepare('SELECT * FROM memory_pages WHERE project_id=? AND owner=? AND title=?')
      .get(text(projectId, 100), owner, text(title, MEMORY_PAGE_LIMITS.titleChars)) || null;
  }

  function save(projectId, input = {}) {
    const id = text(projectId, 100);
    if (!id) throw pageError('项目 id 无效');
    const title = text(input.title, MEMORY_PAGE_LIMITS.titleChars);
    const body = text(input.body, MEMORY_PAGE_LIMITS.bodyChars);
    const writer = text(input.writer, 80);
    if (!title) throw pageError('记忆页标题不能为空');
    if (!body) throw pageError('记忆页正文不能为空');
    if (!writer) throw pageError('记忆页必须带 writer');
    if (/[\r\n]/.test(title)) throw pageError('记忆页标题不能换行');
    const existing = byTitle(id, title);
    if (!existing) {
      const count = store.db.prepare('SELECT COUNT(*) AS n FROM memory_pages WHERE project_id=? AND owner=?').get(id, owner).n;
      if (count >= MEMORY_PAGE_LIMITS.pagesPerProject) throw pageError('记忆页数量已达上限', 409, 'MEMORY_PAGE_LIMIT');
    } else if (existing.writer !== writer) {
      // 一页一主：别人只能读，不能覆盖同一标题。
      throw pageError(`该页由 ${existing.writer} 维护，不能由 ${writer} 覆盖`, 409, 'MEMORY_PAGE_WRITER_MISMATCH');
    } else if (input.expectedVersion !== undefined && Number(input.expectedVersion) !== Number(existing.version)) {
      throw pageError('记忆页已被更新，请刷新后重试', 409, 'MEMORY_PAGE_CONFLICT');
    }
    const stamp = now();
    const links = pageLinks(body);
    const noteIds = Array.isArray(input.noteIds) ? [...new Set(input.noteIds.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim().slice(0, 100)))].slice(0, 100) : [];
    const contentHash = createHash('sha256').update(JSON.stringify([title, body, links, noteIds, writer])).digest('hex');
    if (existing) {
      const nextVersion = Number(existing.version) + 1;
      store.db.prepare(`UPDATE memory_pages SET body=?,links_json=?,note_ids_json=?,version=?,content_hash=?,updated_at=?
        WHERE id=? AND project_id=? AND owner=?`).run(
        body, JSON.stringify(links), JSON.stringify(noteIds), nextVersion, contentHash, stamp,
        existing.id, id, owner
      );
      const page = get(id, existing.id);
      log({ event: 'memory.page.update', projectId: id, pageId: page.id, version: page.version, writer });
      return page;
    }
    const page = {
      id: randomUUID(),
      projectId: id,
      title,
      body,
      links,
      noteIds,
      writer,
      version: 1,
      contentHash,
      createdAt: stamp,
      updatedAt: stamp
    };
    store.db.prepare(`INSERT INTO memory_pages
      (id,project_id,owner,title,body,links_json,note_ids_json,writer,version,content_hash,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      page.id, id, owner, title, body, JSON.stringify(links), JSON.stringify(noteIds),
      writer, 1, contentHash, stamp, stamp
    );
    log({ event: 'memory.page.create', projectId: id, pageId: page.id, writer });
    return page;
  }

  function remove(projectId, pageId, { writer = '' } = {}) {
    const page = get(projectId, pageId);
    if (!writer || writer !== page.writer) throw pageError('只有该页的 writer 可以删除', 409, 'MEMORY_PAGE_WRITER_MISMATCH');
    store.db.prepare('DELETE FROM memory_pages WHERE id=? AND project_id=? AND owner=?').run(page.id, page.projectId, owner);
    log({ event: 'memory.page.delete', projectId: page.projectId, pageId: page.id, writer });
    return page;
  }

  // 双链图：backlinks 按被链接标题索引；dangling 是没有对应页面的链接。
  function graph(projectId) {
    const pages = list(projectId);
    const titles = new Set(pages.map(page => page.title));
    const backlinks = {};
    const dangling = [];
    for (const page of pages) {
      for (const link of page.links) {
        if (!titles.has(link)) { if (!dangling.includes(link)) dangling.push(link); continue; }
        (backlinks[link] ||= []).push({ id: page.id, title: page.title });
      }
    }
    return { pages: pages.map(page => ({ id: page.id, title: page.title, links: page.links, writer: page.writer, version: page.version, updatedAt: page.updatedAt })), backlinks, dangling };
  }

  return { ownerId: owner, list, get, save, remove, graph };
}
