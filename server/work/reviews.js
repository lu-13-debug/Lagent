import { randomUUID } from 'node:crypto';
import { lineHash, parseUnifiedDiff } from './diff.js';
import { safeRelativePath } from './checkpoints.js';

// 行级评审：批注锚定到「文件 + 新旧侧 + 行内容指纹」，行号只作初始位置。
// Agent 改完行号偏移时按指纹重新锚定；找不到就标 stale，绝不静默丢弃。
const MAX_BODY = 4096;
const MAX_COMMENTS = 50;
// 工单指令的硬上限是 3000 字（manualTrigger），评审提示也按同一上限走，超出要求分批。
const MAX_PROMPT = 3000;
const CONTEXT_LINES = 3;

const text = (value, max = 200) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : '';

function reviewError(message, status = 400, code = undefined) {
  const error = new Error(message);
  error.status = status;
  if (code) error.code = code;
  return error;
}

function emptyDiff() {
  return { workspaceId: '', base: 'start', baseRef: '', files: [], truncated: false, additions: 0, deletions: 0 };
}

export function createReviewService(store, {
  worktrees = null,
  checkpoints = null,
  now = () => new Date().toISOString()
} = {}) {
  if (!store?.put) throw new TypeError('评审服务需要 Store');

  function diffFor({ workspaceId = '', threadId = '' } = {}) {
    if (workspaceId) {
      if (!worktrees) throw reviewError('工作区评审未启用', 409);
      return worktrees.diff(workspaceId, { base: 'start' });
    }
    if (threadId && checkpoints) {
      let source;
      try { source = checkpoints.reviewDiff({ threadId }); }
      catch { return emptyDiff(); }
      const files = [];
      for (const item of source.files) {
        try { files.push(...parseUnifiedDiff(item.diff).files); }
        catch { /* 单个文件解析失败不影响其它文件。 */ }
      }
      return {
        workspaceId: '', base: 'start', baseRef: 'HEAD', files, truncated: false,
        additions: files.reduce((sum, file) => sum + (file.additions || 0), 0),
        deletions: files.reduce((sum, file) => sum + (file.deletions || 0), 0)
      };
    }
    return emptyDiff();
  }

  function entriesOf(file, side) {
    const wanted = side === 'old' ? 'oldLine' : 'newLine';
    const entries = [];
    (file.hunks || []).forEach(hunk => {
      hunk.lines.forEach((line, lineIndex) => {
        const number = line[wanted];
        if (!Number.isSafeInteger(number)) return;
        entries.push({ ...line, line: number, hunk, lineIndex });
      });
    });
    return entries;
  }

  function contextOf(entry) {
    const lines = entry.hunk.lines;
    const before = [];
    const after = [];
    for (let index = Math.max(0, entry.lineIndex - CONTEXT_LINES); index < entry.lineIndex; index += 1) before.push(lines[index].text);
    for (let index = entry.lineIndex + 1; index <= Math.min(lines.length - 1, entry.lineIndex + CONTEXT_LINES); index += 1) after.push(lines[index].text);
    return { contextBefore: before, contextAfter: after };
  }

  // 在 diff 里找一条批注的落点：精确行号 + 指纹；再 ±50 行；再全文件唯一匹配。
  function locate(diff, row) {
    const file = diff.files.find(item => item.path === row.file) || diff.files.find(item => item.oldPath === row.file);
    if (!file) return null;
    const entries = entriesOf(file, row.side === 'old' ? 'old' : 'new');
    if (!entries.length) return null;
    const hash = typeof row.lineHash === 'string' ? row.lineHash : '';
    let index = entries.findIndex(entry => entry.line === row.line && (!hash || lineHash(entry.text) === hash));
    if (index < 0 && hash) {
      const near = entries.filter(entry => Math.abs(entry.line - row.line) <= 50 && lineHash(entry.text) === hash);
      if (near.length === 1) index = entries.indexOf(near[0]);
      if (index < 0) {
        const all = entries.filter(entry => lineHash(entry.text) === hash);
        if (all.length === 1) index = entries.indexOf(all[0]);
      }
    }
    if (index < 0) return null;
    const entry = entries[index];
    return {
      line: entry.line,
      lineHash: lineHash(entry.text),
      hunkHeader: entry.hunk.header,
      ...contextOf(entry)
    };
  }

  function reanchor(rows) {
    const bySource = new Map();
    const updated = [];
    for (const row of rows) {
      if (row.status !== 'open') { updated.push(row); continue; }
      const key = row.workspaceId ? `w:${row.workspaceId}` : `t:${row.threadId || ''}`;
      if (!bySource.has(key)) {
        let diff = emptyDiff();
        try { diff = diffFor({ workspaceId: row.workspaceId || '', threadId: row.threadId || '' }); } catch { diff = emptyDiff(); }
        bySource.set(key, diff);
      }
      const spot = locate(bySource.get(key), row);
      if (!spot) {
        const stale = { ...row, status: 'stale' };
        store.put('work-review', stale);
        updated.push(stale);
        continue;
      }
      const patch = {
        line: spot.line, lineHash: spot.lineHash, hunkHeader: spot.hunkHeader,
        contextBefore: spot.contextBefore, contextAfter: spot.contextAfter
      };
      const changed = Object.entries(patch).some(([field, value]) => JSON.stringify(row[field]) !== JSON.stringify(value));
      if (!changed) { updated.push(row); continue; }
      const moved = { ...row, ...patch };
      store.put('work-review', moved);
      updated.push(moved);
    }
    return updated;
  }

  function matches(row, { threadId = '', workspaceId = '' } = {}) {
    if (workspaceId && row.workspaceId !== workspaceId) return false;
    if (threadId && row.threadId !== threadId) return false;
    return true;
  }

  function list({ threadId = '', workspaceId = '', status = '', limit = 200, reanchorRows = true } = {}) {
    const cap = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 200;
    let rows = store.list('work-review').filter(row => matches(row, { threadId, workspaceId }));
    if (reanchorRows && rows.some(row => row.status === 'open')) rows = reanchor(rows);
    if (status) rows = rows.filter(row => row.status === status);
    return rows
      .sort((left, right) => String(left.file || '').localeCompare(String(right.file || '')) || (left.line || 0) - (right.line || 0))
      .slice(0, cap);
  }

  function validateTarget({ workspaceId = '', threadId = '' }) {
    const workspace = text(workspaceId, 100);
    const thread = text(threadId, 120);
    if (!workspace && !thread) throw reviewError('批注需要 workspaceId 或 threadId', 400);
    if (workspace) {
      if (!worktrees) throw reviewError('工作区评审未启用', 409);
      worktrees.get(workspace);
    }
    return { workspaceId: workspace, threadId: thread };
  }

  function create(input = {}) {
    const target = validateTarget(input);
    const file = safeRelativePath(input.file);
    if (!file) throw reviewError('文件路径不合法', 400);
    const side = input.side === 'old' ? 'old' : 'new';
    const line = Number(input.line);
    if (!Number.isSafeInteger(line) || line < 0) throw reviewError('行号不合法', 400);
    const body = typeof input.body === 'string' ? input.body.trim() : '';
    if (!body) throw reviewError('批注内容不能为空', 400);
    if (body.length > MAX_BODY) throw reviewError(`批注最多 ${MAX_BODY} 字`, 400);
    const diff = diffFor(target);
    const spot = locate(diff, { ...target, file, side, line, lineHash: '' });
    if (!spot) throw reviewError('该行不在当前改动里，文件或行号可能已经变化', 400);
    const row = {
      id: randomUUID(),
      ...target,
      ...(text(input.checkpointId, 100) ? { checkpointId: text(input.checkpointId, 100) } : {}),
      file, side, line: spot.line, lineHash: spot.lineHash,
      hunkHeader: spot.hunkHeader,
      contextBefore: spot.contextBefore,
      contextAfter: spot.contextAfter,
      body,
      status: 'open',
      sentAt: null,
      ticketId: null,
      createdAt: now(),
      updatedAt: now()
    };
    store.put('work-review', row);
    return row;
  }

  function get(id) {
    const row = store.get('work-review', text(id, 100));
    if (!row) throw reviewError('批注不存在', 404);
    return row;
  }

  function update(id, input = {}) {
    const row = get(id);
    const patch = {};
    if (Object.hasOwn(input, 'status')) {
      if (!['open', 'resolved'].includes(input.status)) throw reviewError('状态只能是 open 或 resolved', 400);
      patch.status = input.status;
    }
    if (Object.hasOwn(input, 'body')) {
      const body = typeof input.body === 'string' ? input.body.trim() : '';
      if (!body) throw reviewError('批注内容不能为空', 400);
      if (body.length > MAX_BODY) throw reviewError(`批注最多 ${MAX_BODY} 字`, 400);
      patch.body = body;
    }
    const next = { ...row, ...patch, updatedAt: now() };
    if (next.status === 'open') {
      try {
        const spot = locate(diffFor(next), next);
        if (spot) Object.assign(next, { line: spot.line, lineHash: spot.lineHash, hunkHeader: spot.hunkHeader, contextBefore: spot.contextBefore, contextAfter: spot.contextAfter });
      } catch { /* 重新锚定失败时保留原位置，下一次列表再判 stale。 */ }
    }
    store.put('work-review', next);
    return next;
  }

  function remove(id) {
    const row = get(id);
    store.delete('work-review', row.id);
    return { id: row.id, removed: true };
  }

  function pending({ threadId = '', workspaceId = '', commentIds = [] } = {}) {
    const wanted = new Set(Array.isArray(commentIds) ? commentIds.filter(id => typeof id === 'string') : []);
    return list({ threadId, workspaceId, status: 'open', reanchorRows: true })
      .filter(row => wanted.size ? wanted.has(row.id) : (!row.sentAt || String(row.updatedAt || '') > String(row.sentAt)));
  }

  function buildPrompt(rows) {
    if (rows.length > MAX_COMMENTS) throw reviewError(`一次最多发送 ${MAX_COMMENTS} 条批注，请分批发送`, 400, 'TOO_MANY_COMMENTS');
    const lines = ['请按以下评审意见修改当前工作区。只改这些点，不要顺带重构。', ''];
    rows.forEach((row, index) => {
      lines.push(`[${index + 1}] ${row.file}:${row.line}（${row.side === 'old' ? '旧行' : '新行'}）`);
      lines.push(row.body);
      lines.push('');
    });
    lines.push('修改完成后：', '- 逐条说明如何处理；', '- 不要解决未提到的批注；', '- 不要提交，不要推送。');
    const prompt = lines.join('\n');
    if (prompt.length > MAX_PROMPT) {
      throw reviewError(`提示词 ${prompt.length} 字，超过单条消息 ${MAX_PROMPT} 字上限，请分批发送`, 400, 'PROMPT_TOO_LONG');
    }
    return prompt;
  }

  function preview(input = {}) {
    const rows = pending(input);
    if (!rows.length) return { prompt: '', count: 0, ids: [] };
    return { prompt: buildPrompt(rows), count: rows.length, ids: rows.map(row => row.id) };
  }

  async function send(input = {}) {
    const target = validateTarget(input);
    const rows = pending({ ...target, commentIds: input.commentIds });
    if (!rows.length) throw reviewError('没有待发送的批注', 400, 'NO_PENDING_REVIEWS');
    const prompt = buildPrompt(rows);
    if (typeof input.dispatch !== 'function') throw reviewError('发送通道未配置', 500);
    const result = await input.dispatch({
      threadId: target.threadId,
      workspaceId: target.workspaceId,
      executorId: text(input.executorId, 60),
      prompt,
      reviews: rows
    });
    const stamp = now();
    const sent = rows.map(row => {
      const next = { ...row, sentAt: stamp, ticketId: result?.ticketId || null };
      store.put('work-review', next);
      return next;
    });
    return {
      prompt,
      count: sent.length,
      ids: sent.map(row => row.id),
      ticketId: result?.ticketId || '',
      conversationId: result?.conversationId || '',
      comments: sent
    };
  }

  function workspaceOnly(input, label) {
    const workspaceId = text(input?.workspaceId, 100);
    if (!workspaceId) throw reviewError(`${label}只支持隔离工作区`, 409, 'WORKSPACE_ONLY');
    if (!worktrees) throw reviewError('工作区评审未启用', 409);
    return workspaceId;
  }

  const reviewFiles = (input = {}) => worktrees.reviewFiles(workspaceOnly(input, '文件状态'));
  const stage = (input = {}) => worktrees.stage(workspaceOnly(input, '暂存操作'), {
    paths: input.paths, action: input.action
  });
  const revert = (input = {}) => worktrees.revert(workspaceOnly(input, '撤销改动'), {
    paths: input.paths, confirm: input.confirm === true
  });
  const push = (input = {}) => worktrees.push(workspaceOnly(input, '推送'), { confirm: input.confirm === true });
  const pullRequestPreview = (input = {}) => worktrees.pullRequestPreview(workspaceOnly(input, '创建 PR'), {
    base: input.base, title: input.title, body: input.body
  });
  async function createPullRequest(input = {}) {
    return worktrees.createPullRequest(workspaceOnly(input, '创建 PR'), {
      confirm: input.confirm === true, base: input.base, title: input.title, body: input.body
    });
  }

  return {
    list, get, create, update, remove, preview, send, diffFor,
    reviewFiles, stage, revert, push, pullRequestPreview, createPullRequest
  };
}
