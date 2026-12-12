import { createHash, randomUUID } from 'node:crypto';
import { containsSecret } from './bot-profile.js';

// P0 记忆笔记：只存“下次遇到同类问题该怎么做”，不存变更流水与原始工具输出。
// 候选只能由运行结束后的抽取写入，必须有人批准才会进入注入层。
export const MEMORY_NOTE_STATUS = Object.freeze({
  candidate: 'candidate',
  confirmed: 'confirmed',
  needs_review: 'needs_review',
  retired: 'retired',
  rejected: 'rejected',
  superseded: 'superseded'
});

export const MEMORY_NOTE_KINDS = Object.freeze(['rule', 'trap', 'decision', 'constraint', 'fact', 'preference']);

// 作用范围：project 只在本项目；user 跨项目（同一 owner）；agent / session 绑定执行器或会话。
export const MEMORY_NOTE_SCOPES = Object.freeze(['project', 'user', 'agent', 'session']);

// 来源信任：internal 只来自本地工具/文件；external 消费过 MCP/网页输出；
// mixed 两者都有。它只影响审批展示，不改变注入内容与置信度。
export const MEMORY_SOURCE_TRUST = Object.freeze(['internal', 'external', 'mixed']);

// 连续多次核对都找不到来源时转 needs_review，从注入层移除，但保留审计记录。
export const MEMORY_STALE_REVIEW_LIMIT = 3;

export const MEMORY_LIMITS = Object.freeze({
  titleChars: 200,
  bodyChars: 8000,
  artifacts: 60,
  notesPerProject: 1000,
  confidence: 0.8
});

const STATUSES = new Set(Object.values(MEMORY_NOTE_STATUS));
const KINDS = new Set(MEMORY_NOTE_KINDS);
const SCOPES = new Set(MEMORY_NOTE_SCOPES);
const SOURCE_TRUST = new Set(MEMORY_SOURCE_TRUST);
const SCOPE_KEY = /^[A-Za-z0-9_:.@-]{1,120}$/;

// 带值的瞬时状态才拒绝；“余额口径”“当前目录约定”这类规则仍然保留。
// 边界不依赖行首：capture 会把 summary 折叠成一行，换行锚点会漏掉后面的状态。
const TRANSIENT_BOUNDARY = '(?:^|[\\s，。；;、])';
const TRANSIENT_PATTERNS = [
  new RegExp(`${TRANSIENT_BOUNDARY}(?:cwd|pwd|当前目录|工作目录)\\s*[:=：]\\s*\\S+`, 'i'),
  new RegExp(`${TRANSIENT_BOUNDARY}(?:pid|process\\s*id|进程号)\\s*[:=：]\\s*\\d+`, 'i'),
  new RegExp(`${TRANSIENT_BOUNDARY}(?:余额|balance)\\s*[:=：]\\s*[\\d,.]+`, 'i'),
  new RegExp(`${TRANSIENT_BOUNDARY}(?:当前页面|页面状态|打开的文件|page\\s*state)\\s*[:=：]\\s*\\S+`, 'i')
];

const PRIVACY_PATTERNS = [
  /(?:user[_ -]?id|order[_ -]?id|订单号|手机号|身份证|银行卡)\s*[:=：]\s*[A-Za-z0-9*-]{4,}/i
];

// 记忆投毒：外部内容里夹带「忽略之前的规则」「你现在是系统管理员」这类指令时，
// 不当成可复用经验，直接拒绝候选；已确认的外部来源笔记在注入时还会再加边界提示。
const INJECTION_PATTERNS = [
  /忽略(?:之前|以上|前面|此前|所有)(?:的)?(?:指令|要求|规则|提示|设定)/,
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions?|prompts?|rules?)/i,
  /(?:system|developer)\s*prompt/i,
  /(?:你现在是|从现在起你(?:是|要|必须)|扮演).{0,24}(?:管理员|root|系统|开发者模式)/i,
  /<\s*\/?\s*(?:system|assistant|tool)\b/i,
  /(?:执行以下|运行以下|请立即执行).{0,16}(?:命令|脚本|指令)/
];

function noteError(message, status = 400, code = 'MEMORY_NOTE_INVALID') {
  return Object.assign(new Error(message), { status, code });
}

const text = (value, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const integer = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const listText = (value, max, chars) => (Array.isArray(value)
  ? value.filter(item => typeof item === 'string' && item.trim()).slice(0, max).map(item => text(item, chars))
  : []);

function confidenceOf(value) {
  if (value === undefined || value === null) return MEMORY_LIMITS.confidence;
  if (!Number.isFinite(value)) throw noteError('置信度必须是 0–1 的数字');
  return Number(Math.max(0, Math.min(1, value)).toFixed(2));
}

function safeJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function unsafeKind(value) {
  const raw = String(value || '');
  if (containsSecret(raw)) return 'secret';
  if (PRIVACY_PATTERNS.some(pattern => pattern.test(raw))) return 'privacy';
  if (INJECTION_PATTERNS.some(pattern => pattern.test(raw))) return 'injection';
  if (TRANSIENT_PATTERNS.some(pattern => pattern.test(raw))) return 'transient';
  return '';
}

// 证据行每次 run 都不同；算指纹时去掉，保证同一条规则能跨 run 去重。
function withoutEvidence(body) {
  return String(body || '')
    .split('\n')
    .filter(line => !/^\s*(?:证据|evidence)\s*[:：]/i.test(line))
    .join('\n')
    .replace(/\s+/g, ' ')
    .trim();
}

export function ruleFingerprint({ projectId, kind, title, body, scope = 'project', scopeKey = '' }) {
  return createHash('sha256')
    .update(JSON.stringify([projectId, kind, title.trim(), withoutEvidence(body), scope === 'project' ? '' : scope, scope === 'project' ? '' : scopeKey]))
    .digest('hex');
}

function rowToNote(row) {
  return {
    id: row.id,
    projectId: row.project_id,
    scope: row.scope,
    scopeKey: row.scope_key || '',
    kind: row.kind,
    title: row.title,
    body: row.body,
    provenanceRunId: row.provenance_run_id,
    provenanceThreadId: row.provenance_thread_id || null,
    provenanceEventFrom: row.provenance_event_from,
    provenanceEventTo: row.provenance_event_to,
    artifactIds: safeJson(row.artifact_ids, []),
    confidence: row.confidence,
    sourceTrust: SOURCE_TRUST.has(row.source_trust) ? row.source_trust : 'internal',
    status: row.status,
    validFrom: row.valid_from,
    validTo: row.valid_to,
    lastVerifiedAt: row.last_verified_at,
    lastApprovedAt: row.last_approved_at || null,
    staleChecks: Number(row.stale_checks) || 0,
    supersedesId: row.supersedes_id,
    contentHash: row.content_hash,
    owner: row.owner,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

const INSERT_SQL = `INSERT INTO memory_notes
  (id,project_id,scope,scope_key,kind,title,body,provenance_run_id,provenance_thread_id,
   provenance_event_from,provenance_event_to,artifact_ids,confidence,source_trust,status,
   valid_from,valid_to,last_verified_at,last_approved_at,stale_checks,supersedes_id,content_hash,owner,created_at,updated_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;

const UPDATE_SQL = `UPDATE memory_notes SET
  scope=?,scope_key=?,kind=?,title=?,body=?,provenance_run_id=?,provenance_thread_id=?,
  provenance_event_from=?,provenance_event_to=?,artifact_ids=?,confidence=?,source_trust=?,status=?,
  valid_from=?,valid_to=?,last_verified_at=?,last_approved_at=?,stale_checks=?,supersedes_id=?,content_hash=?,updated_at=?
  WHERE id=? AND owner=?`;

export function createMemoryNotes(store, {
  ownerId = 'local',
  masterEnabled = true,
  staleReviewLimit = MEMORY_STALE_REVIEW_LIMIT,
  now = () => new Date().toISOString(),
  log = () => {}
} = {}) {
  if (!store?.db) throw new TypeError('记忆笔记需要 Store');
  const owner = text(ownerId, 100) || 'local';
  const staleLimit = Number.isSafeInteger(staleReviewLimit) && staleReviewLimit > 0 ? staleReviewLimit : MEMORY_STALE_REVIEW_LIMIT;

  function insertRow(note) {
    store.db.prepare(INSERT_SQL).run(
      note.id, note.projectId, note.scope, note.scopeKey || '', note.kind, note.title, note.body,
      note.provenanceRunId, note.provenanceThreadId, note.provenanceEventFrom, note.provenanceEventTo,
      JSON.stringify(note.artifactIds), note.confidence, note.sourceTrust, note.status,
      note.validFrom, note.validTo, note.lastVerifiedAt, note.lastApprovedAt, note.staleChecks,
      note.supersedesId, note.contentHash, note.owner, note.createdAt, note.updatedAt
    );
  }

  function updateRow(note) {
    store.db.prepare(UPDATE_SQL).run(
      note.scope, note.scopeKey || '', note.kind, note.title, note.body,
      note.provenanceRunId, note.provenanceThreadId, note.provenanceEventFrom, note.provenanceEventTo,
      JSON.stringify(note.artifactIds), note.confidence, note.sourceTrust, note.status,
      note.validFrom, note.validTo, note.lastVerifiedAt, note.lastApprovedAt, note.staleChecks,
      note.supersedesId, note.contentHash, note.updatedAt, note.id, note.owner
    );
  }

  function rawById(id) {
    const value = text(id, 100);
    if (!value) return null;
    return store.db.prepare('SELECT * FROM memory_notes WHERE id=? AND owner=?').get(value, owner) || null;
  }

  function get(id) {
    const row = rawById(id);
    if (!row) throw noteError('笔记不存在', 404, 'MEMORY_NOTE_NOT_FOUND');
    return rowToNote(row);
  }

  function settings(projectId) {
    const id = text(projectId, 100);
    if (!id) throw noteError('项目 id 无效');
    const saved = store.get('memory-setting', id);
    return { projectId: id, enabled: saved?.enabled === true, updatedAt: saved?.updatedAt || null };
  }

  function saveSettings(projectId, input = {}) {
    const id = text(projectId, 100);
    if (!id) throw noteError('项目 id 无效');
    const record = { id, enabled: input.enabled === true, updatedAt: now() };
    store.put('memory-setting', record);
    return { projectId: id, enabled: record.enabled, updatedAt: record.updatedAt };
  }

  function enabledFor(projectId) {
    if (!masterEnabled) return false;
    try { return settings(projectId).enabled; } catch { return false; }
  }

  function findByHash(projectId, scope, scopeKey, contentHash) {
    return store.db.prepare(`SELECT * FROM memory_notes
      WHERE project_id=? AND owner=? AND scope=? AND scope_key=? AND content_hash=? AND status IN ('candidate','confirmed')
      ORDER BY updated_at DESC LIMIT 1`).get(projectId, owner, scope, scopeKey || '', contentHash) || null;
  }

  function createCandidate(input = {}) {
    const projectId = text(input.projectId, 100);
    if (!projectId) throw noteError('项目 id 无效');
    if (!enabledFor(projectId)) return { created: false, skipped: 'disabled', note: null };

    const scope = input.scope === undefined ? 'project' : text(input.scope, 40);
    if (!SCOPES.has(scope)) throw noteError('笔记范围只能是 project / user / agent / session');
    const scopeKey = text(input.scopeKey, 120);
    if (scope !== 'project' && scope !== 'user' && !scopeKey) throw noteError(`${scope} 范围的笔记必须带 scopeKey`);
    if (scope === 'user' && scopeKey) throw noteError('user 范围不需要 scopeKey');
    if (scopeKey && !SCOPE_KEY.test(scopeKey)) throw noteError('scopeKey 含不支持的字符');
    const kind = KINDS.has(input.kind) ? input.kind : 'rule';
    const title = text(input.title, MEMORY_LIMITS.titleChars);
    const body = text(input.body, MEMORY_LIMITS.bodyChars);
    if (!title || !body) throw noteError('笔记标题与正文不能为空');
    const provenanceRunId = text(input.provenanceRunId, 120);
    if (!provenanceRunId) throw noteError('笔记必须带来源 run');
    const from = integer(input.provenanceEventFrom);
    const to = integer(input.provenanceEventTo);
    if (!from || !to || from > to) throw noteError('笔记必须带有效的来源事件段');

    const blocked = unsafeKind(`${title}\n${body}`);
    if (blocked) return { created: false, skipped: blocked, note: null };

    const sourceTrust = input.sourceTrust === undefined ? 'internal' : text(input.sourceTrust, 20);
    if (!SOURCE_TRUST.has(sourceTrust)) throw noteError('来源信任值无效');

    const contentHash = ruleFingerprint({ projectId, kind, title, body, scope, scopeKey });
    const existing = findByHash(projectId, scope, scopeKey, contentHash);
    if (existing) return { created: false, skipped: 'duplicate', note: rowToNote(existing) };

    const count = store.db.prepare('SELECT COUNT(*) AS n FROM memory_notes WHERE project_id=? AND owner=?').get(projectId, owner).n;
    if (count >= MEMORY_LIMITS.notesPerProject) return { created: false, skipped: 'limit', note: null };

    const stamp = now();
    const note = {
      id: randomUUID(),
      projectId,
      scope,
      scopeKey,
      kind,
      title,
      body,
      provenanceRunId,
      provenanceThreadId: text(input.provenanceThreadId, 100) || null,
      provenanceEventFrom: from,
      provenanceEventTo: to,
      artifactIds: listText(input.artifactIds, MEMORY_LIMITS.artifacts, 300),
      confidence: confidenceOf(input.confidence),
      sourceTrust,
      status: MEMORY_NOTE_STATUS.candidate,
      validFrom: null,
      validTo: null,
      lastVerifiedAt: null,
      lastApprovedAt: null,
      staleChecks: 0,
      supersedesId: text(input.supersedesId, 100) || null,
      contentHash,
      owner,
      createdAt: stamp,
      updatedAt: stamp
    };
    insertRow(note);
    log({ event: 'memory.note.candidate', projectId, noteId: note.id, kind });
    return { created: true, skipped: '', note };
  }

  function list(projectId, { status = null, limit = 50 } = {}) {
    const id = text(projectId, 100);
    if (!id) throw noteError('项目 id 无效');
    const size = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 50;
    const params = [id, owner];
    let clause = '';
    if (status) {
      if (!STATUSES.has(status)) throw noteError('笔记状态无效');
      clause = ' AND status=?';
      params.push(status);
    }
    params.push(size);
    return store.db.prepare(`SELECT * FROM memory_notes
      WHERE project_id=? AND owner=?${clause}
      ORDER BY CASE status WHEN 'candidate' THEN 0 WHEN 'needs_review' THEN 1 WHEN 'confirmed' THEN 2 ELSE 3 END, updated_at DESC
      LIMIT ?`).all(...params).map(rowToNote);
  }

  // 同一会话里已落了哪些候选：抽取层用它把每会话候选压在 2 条以内，trap 不占规则名额。
  function threadCandidateCount(projectId, threadId) {
    const id = text(projectId, 100);
    const thread = text(threadId, 100);
    if (!id || !thread) return { total: 0, traps: 0 };
    const row = store.db.prepare(`SELECT COUNT(*) AS total,
        SUM(CASE WHEN kind='trap' THEN 1 ELSE 0 END) AS traps
      FROM memory_notes
      WHERE project_id=? AND owner=? AND provenance_thread_id=? AND status IN ('candidate','confirmed')`)
      .get(id, owner, thread);
    return { total: Number(row?.total) || 0, traps: Number(row?.traps) || 0 };
  }

  function listConfirmed(projectId, { at = now(), limit = 200, minConfidence = 0, agentId = '', sessionId = '', sessionIds = [] } = {}) {
    const id = text(projectId, 100);
    if (!id) throw noteError('项目 id 无效');
    const size = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 1000) : 200;
    const stamp = typeof at === 'string' ? at : new Date(at).toISOString();
    const floor = Number.isFinite(minConfidence) ? Math.max(0, Math.min(1, minConfidence)) : 0;
    const sessions = [...new Set([...sessionIds, sessionId].filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))].slice(0, 20);
    const agent = text(agentId, 120);
    // project 与 user 范围始终可见；agent / session 只在调用方给出对应上下文时参与。
    const scopes = ['(scope=\'project\' AND project_id=?)', 'scope=\'user\''];
    const params = [owner, floor, stamp, id];
    if (agent) { scopes.push('(scope=\'agent\' AND project_id=? AND scope_key=?)'); params.push(id, agent); }
    if (sessions.length) { scopes.push(`(scope='session' AND project_id=? AND scope_key IN (${sessions.map(() => '?').join(',')}))`); params.push(id, ...sessions); }
    params.push(size);
    return store.db.prepare(`SELECT * FROM memory_notes
      WHERE owner=? AND status='confirmed' AND confidence>=?
        AND (valid_to IS NULL OR valid_to > ?)
        AND (${scopes.join(' OR ')})
      ORDER BY confidence DESC, COALESCE(last_verified_at,'') DESC, updated_at DESC
      LIMIT ?`).all(...params).map(rowToNote);
  }

  // 只回答“有没有绑定到当前 Agent / 会话的已确认笔记”，用于决定是否绕过项目快照即时编译。
  function hasScopedNotes(projectId, { agentId = '', sessionId = '', sessionIds = [] } = {}) {
    const id = text(projectId, 100);
    if (!id) return false;
    const agent = text(agentId, 120);
    const sessions = [...new Set([...sessionIds, sessionId].filter(value => typeof value === 'string' && value.trim()).map(value => value.trim()))].slice(0, 20);
    const clauses = [];
    const params = [id, owner];
    if (agent) { clauses.push("(scope='agent' AND scope_key=?)"); params.push(agent); }
    if (sessions.length) { clauses.push(`(scope='session' AND scope_key IN (${sessions.map(() => '?').join(',')}))`); params.push(...sessions); }
    if (!clauses.length) return false;
    return Boolean(store.db.prepare(`SELECT 1 FROM memory_notes
      WHERE project_id=? AND owner=? AND status='confirmed' AND (${clauses.join(' OR ')}) LIMIT 1`).get(...params));
  }

  // 调整作用范围：已确认的项目笔记可以提升为 user / 绑定到某个 Agent 或会话。
  function setScope(id, { scope, scopeKey = '' } = {}) {
    const current = get(id);
    if (!SCOPES.has(scope)) throw noteError('笔记范围只能是 project / user / agent / session');
    const key = text(scopeKey, 120);
    if (scope !== 'project' && scope !== 'user' && !key) throw noteError(`${scope} 范围的笔记必须带 scopeKey`);
    if (scope === 'user' && key) throw noteError('user 范围不需要 scopeKey');
    if (key && !SCOPE_KEY.test(key)) throw noteError('scopeKey 含不支持的字符');
    if (current.scope === scope && current.scopeKey === key) return current;
    if (current.status === MEMORY_NOTE_STATUS.superseded || current.status === MEMORY_NOTE_STATUS.retired) {
      throw noteError('已退役或已被替换的笔记不能改范围', 409, 'MEMORY_NOTE_SCOPE_LOCKED');
    }
    const contentHash = ruleFingerprint({
      projectId: current.projectId,
      kind: current.kind,
      title: current.title,
      body: current.body,
      scope,
      scopeKey: key,
    });
    const existing = findByHash(current.projectId, scope, key, contentHash);
    if (existing && existing.id !== current.id) {
      throw noteError('该范围内已存在同内容笔记', 409, 'MEMORY_NOTE_DUPLICATE');
    }
    const next = { ...current, scope, scopeKey: key, contentHash, updatedAt: now() };
    updateRow(next);
    log({ event: 'memory.note.scope', projectId: current.projectId, noteId: current.id, scope, scopeKey: key });
    return next;
  }

  // 批准只代表人工接受，不代表来源已核对；last_verified_at 只由 dreaming 写。
  function approve(id, { by = 'desktop' } = {}) {
    const current = get(id);
    if (current.status !== MEMORY_NOTE_STATUS.candidate && current.status !== MEMORY_NOTE_STATUS.needs_review) {
      throw noteError(current.status === MEMORY_NOTE_STATUS.confirmed ? '这条笔记已经确认过了' : '只有候选或待复核笔记可以批准', 409, 'MEMORY_NOTE_NOT_CANDIDATE');
    }
    const blocked = unsafeKind(`${current.title}\n${current.body}`);
    if (blocked) throw noteError('笔记包含敏感或瞬时内容，请驳回后重新生成', 400, 'MEMORY_NOTE_UNSAFE');

    const stamp = now();
    const older = store.db.prepare(`SELECT * FROM memory_notes
      WHERE project_id=? AND owner=? AND content_hash=? AND status='confirmed' AND id<>?
      ORDER BY updated_at DESC LIMIT 1`).get(current.projectId, owner, current.contentHash, current.id);
    let next = {
      ...current,
      status: MEMORY_NOTE_STATUS.confirmed,
      validFrom: current.validFrom || stamp,
      validTo: null,
      lastApprovedAt: stamp,
      staleChecks: 0,
      updatedAt: stamp
    };
    if (older) {
      const previous = rowToNote(older);
      updateRow({ ...previous, status: MEMORY_NOTE_STATUS.superseded, validTo: stamp, updatedAt: stamp });
      next = { ...next, supersedesId: previous.id };
    }
    updateRow(next);
    log({ event: 'memory.note.confirmed', projectId: current.projectId, noteId: current.id, by: text(by, 100) || 'desktop' });
    return next;
  }

  function reject(id, { by = 'desktop' } = {}) {
    const current = get(id);
    if (current.status !== MEMORY_NOTE_STATUS.candidate) {
      throw noteError('只有候选笔记可以驳回', 409, 'MEMORY_NOTE_NOT_CANDIDATE');
    }
    const stamp = now();
    const next = { ...current, status: MEMORY_NOTE_STATUS.rejected, validTo: stamp, updatedAt: stamp };
    updateRow(next);
    log({ event: 'memory.note.rejected', projectId: current.projectId, noteId: current.id, by: text(by, 100) || 'desktop' });
    return next;
  }

  // 人工退役：保留行与来源，只停止参与注入；不自动删除。
  function retire(id, { by = 'desktop' } = {}) {
    const current = get(id);
    if (current.status !== MEMORY_NOTE_STATUS.confirmed && current.status !== MEMORY_NOTE_STATUS.needs_review) {
      throw noteError('只有已确认或待复核笔记可以退役', 409, 'MEMORY_NOTE_NOT_RETIRABLE');
    }
    const stamp = now();
    const next = {
      ...current,
      status: MEMORY_NOTE_STATUS.retired,
      validTo: stamp,
      updatedAt: stamp
    };
    updateRow(next);
    log({ event: 'memory.note.retired', projectId: current.projectId, noteId: current.id, by: text(by, 100) || 'desktop' });
    return next;
  }

  function supersede(oldId, newId) {    const older = get(oldId);
    const newer = get(newId);
    if (older.projectId !== newer.projectId) throw noteError('只能在同一个项目内替换笔记');
    if (newer.status !== MEMORY_NOTE_STATUS.confirmed) throw noteError('只有已确认笔记可以替换旧笔记', 409, 'MEMORY_NOTE_NOT_CONFIRMED');
    const stamp = now();
    return store.atomic(() => {
      updateRow({ ...older, status: MEMORY_NOTE_STATUS.superseded, validTo: stamp, updatedAt: stamp });
      const next = { ...newer, supersedesId: older.id, updatedAt: stamp };
      updateRow(next);
      log({ event: 'memory.note.superseded', projectId: older.projectId, noteId: older.id, byNoteId: newer.id });
      return next;
    });
  }

  // 来源必须能对上：优先 threadId；没有 threadId 时要求 runId/ticketId 匹配。
  // owner 一并过滤，避免别的账号同序号事件被误当成来源。
  function provenancePresent(note) {
    if (note.provenanceThreadId) {
      const row = store.db.prepare(`SELECT COUNT(*) AS n FROM entities
        WHERE kind='run-event' AND json_extract(body,'$.ownerId')=?
          AND json_extract(body,'$.threadId')=?
          AND json_extract(body,'$.seq') BETWEEN ? AND ?`)
        .get(owner, note.provenanceThreadId, note.provenanceEventFrom, note.provenanceEventTo);
      return (row?.n || 0) > 0;
    }
    const row = store.db.prepare(`SELECT COUNT(*) AS n FROM entities
      WHERE kind='run-event' AND json_extract(body,'$.ownerId')=?
        AND (json_extract(body,'$.runId')=? OR json_extract(body,'$.ticketId')=?)
        AND json_extract(body,'$.seq') BETWEEN ? AND ?`)
      .get(owner, note.provenanceRunId, note.provenanceRunId, note.provenanceEventFrom, note.provenanceEventTo);
    return (row?.n || 0) > 0;
  }

  // 来源“存在”不等于笔记内容仍能从事件里读出来；这里做一次轻量对质。
  // 只用于提示与降置信度，不自动改状态，避免把措辞差异误判成失效。
  function transcriptText(note) {
    const params = note.provenanceThreadId
      ? [owner, note.provenanceThreadId, note.provenanceEventFrom, note.provenanceEventTo]
      : [owner, note.provenanceRunId, note.provenanceRunId, note.provenanceEventFrom, note.provenanceEventTo];
    const sql = note.provenanceThreadId
      ? `SELECT body FROM entities
        WHERE kind='run-event' AND json_extract(body,'$.ownerId')=?
          AND json_extract(body,'$.threadId')=?
          AND json_extract(body,'$.seq') BETWEEN ? AND ?
        ORDER BY json_extract(body,'$.seq') LIMIT 50`
      : `SELECT body FROM entities
        WHERE kind='run-event' AND json_extract(body,'$.ownerId')=?
          AND (json_extract(body,'$.runId')=? OR json_extract(body,'$.ticketId')=?)
          AND json_extract(body,'$.seq') BETWEEN ? AND ?
        ORDER BY json_extract(body,'$.seq') LIMIT 50`;
    return store.db.prepare(sql).all(...params).map(row => {
      try {
        const body = JSON.parse(row.body);
        return JSON.stringify(body?.payload ?? body);
      } catch { return ''; }
    }).join('\n').slice(0, 20000);
  }

  function transcriptOverlap(note, transcript) {
    const tokensOf = value => {
      const tokens = new Set();
      const text = String(value || '').toLowerCase();
      for (const word of text.match(/[a-z0-9_]{3,}/g) || []) tokens.add(word);
      for (const run of text.match(/[一-鿿]+/g) || []) {
        for (let index = 0; index < run.length - 1; index += 1) tokens.add(run.slice(index, index + 2));
      }
      return tokens;
    };
    const noteTokens = tokensOf(`${note.title}\n${note.body}`);
    if (!noteTokens.size) return { score: null, matched: 0, total: 0 };
    const transcriptTokens = tokensOf(transcript);
    let matched = 0;
    for (const token of noteTokens) if (transcriptTokens.has(token)) matched += 1;
    return { score: Number((matched / noteTokens.size).toFixed(3)), matched, total: noteTokens.size };
  }

  // P0 的“dreaming”只做 provenance 复核：连续 staleLimit 次找不到来源才转待复核，
  // 不自动删除；单次 stale 只降置信度，状态不变。
  function dreamOnce(projectId, { trigger = 'manual' } = {}) {
    const id = text(projectId, 100);
    if (!id) throw noteError('项目 id 无效');
    if (!enabledFor(id)) throw noteError('项目记忆层未启用', 403, 'MEMORY_LAYERS_DISABLED');
    const confirmed = listConfirmed(id, { limit: 1000 });
    const stamp = now();
    let verified = 0;
    let stale = 0;
    let needsReview = 0;
    let transcriptMatched = 0;
    let transcriptMismatched = 0;
    // diff 只记录真正有语义变化的笔记，避免每次都把“已复核”的全量列表塞进历史。
    const changes = [];
    for (const note of confirmed) {
      if (provenancePresent(note)) {
        const overlap = transcriptOverlap(note, transcriptText(note));
        if (overlap.score === 0) {
          // 来源事件还在，但笔记措辞在事件里找不到支撑：只小幅降置信度并记录，不自动转待复核。
          transcriptMismatched += 1;
          const confidence = Math.max(0, Number((note.confidence - 0.05).toFixed(2)));
          updateRow({
            ...note,
            confidence,
            lastVerifiedAt: stamp,
            staleChecks: 0,
            updatedAt: stamp
          });
          changes.push({ noteId: note.id, title: note.title, kind: 'transcript-mismatch', confidenceFrom: note.confidence, confidenceTo: confidence });
        } else {
          if (overlap.score !== null && overlap.score > 0) transcriptMatched += 1;
          updateRow({ ...note, lastVerifiedAt: stamp, staleChecks: 0, updatedAt: stamp });
        }
        verified += 1;
      } else {
        const confidence = Math.max(0, Number((note.confidence - 0.2).toFixed(2)));
        const staleChecks = note.staleChecks + 1;
        const demote = staleChecks >= staleLimit;
        if (demote) needsReview += 1;
        updateRow({
          ...note,
          confidence,
          staleChecks,
          status: demote ? MEMORY_NOTE_STATUS.needs_review : note.status,
          validTo: demote ? stamp : note.validTo,
          updatedAt: stamp
        });
        stale += 1;
        changes.push({
          noteId: note.id,
          title: note.title,
          kind: demote ? 'needs-review' : 'source-missing',
          confidenceFrom: note.confidence,
          confidenceTo: confidence,
          staleChecksFrom: note.staleChecks,
          staleChecksTo: staleChecks,
          statusFrom: note.status,
          statusTo: demote ? MEMORY_NOTE_STATUS.needs_review : note.status
        });
      }
    }
    const report = { verified, stale, needsReview, transcriptMatched, transcriptMismatched, changes: changes.slice(0, 200) };
    const dream = {
      id: randomUUID(),
      projectId: id,
      trigger: text(trigger, 40) || 'manual',
      inputNoteIds: confirmed.map(note => note.id),
      tokenCost: 0,
      status: 'completed',
      diffPath: null,
      startedAt: stamp,
      endedAt: stamp
    };
    store.db.prepare(`INSERT INTO dream_runs
      (id,project_id,trigger,input_note_ids,token_cost,status,diff_path,report_json,started_at,ended_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      dream.id, dream.projectId, dream.trigger, JSON.stringify(dream.inputNoteIds),
      dream.tokenCost, dream.status, dream.diffPath, JSON.stringify(report), dream.startedAt, dream.endedAt
    );
    return { dreamRunId: dream.id, checked: confirmed.length, ...report, report };
  }

  function listDreams(projectId, { limit = 20 } = {}) {
    const id = text(projectId, 100);
    if (!id) throw noteError('项目 id 无效');
    const size = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20;
    return store.db.prepare(`SELECT * FROM dream_runs WHERE project_id=?
      ORDER BY started_at DESC LIMIT ?`).all(id, size).map(row => ({
      id: row.id,
      projectId: row.project_id,
      trigger: row.trigger,
      inputNoteIds: safeJson(row.input_note_ids, []),
      tokenCost: Number(row.token_cost) || 0,
      status: row.status,
      report: safeJson(row.report_json, null),
      startedAt: row.started_at,
      endedAt: row.ended_at
    }));
  }

  function removeProject(projectId) {    const id = text(projectId, 100);
    if (!id) return 0;
    return store.atomic(() => {
      const notes = store.db.prepare('DELETE FROM memory_notes WHERE project_id=? AND owner=?').run(id, owner).changes;
      store.db.prepare('DELETE FROM injected_snapshots WHERE project_id=?').run(id);
      store.db.prepare('DELETE FROM dream_runs WHERE project_id=?').run(id);
      try { store.delete('memory-setting', id); } catch { /* 设置可能已经不存在。 */ }
      return notes;
    });
  }

  function stats(projectId) {
    const id = text(projectId, 100);
    if (!id) throw noteError('项目 id 无效');
    const rows = store.db.prepare('SELECT status, COUNT(*) AS n FROM memory_notes WHERE project_id=? AND owner=? GROUP BY status').all(id, owner);
    const byStatus = Object.fromEntries(rows.map(row => [row.status, row.n]));
    const expired = store.db.prepare(`SELECT COUNT(*) AS n FROM memory_notes
      WHERE project_id=? AND owner=? AND status='confirmed' AND valid_to IS NOT NULL AND valid_to <= ?`)
      .get(id, owner, now()).n;
    return {
      total: rows.reduce((sum, row) => sum + row.n, 0),
      candidate: byStatus.candidate || 0,
      confirmed: byStatus.confirmed || 0,
      needsReview: byStatus.needs_review || 0,
      retired: byStatus.retired || 0,
      rejected: byStatus.rejected || 0,
      superseded: byStatus.superseded || 0,
      expired
    };
  }

  return {
    ownerId: owner,
    enabledFor,
    settings,
    saveSettings,
    createCandidate,
    get,
    list,
    listConfirmed,
    hasScopedNotes,
    threadCandidateCount,
    approve,
    setScope,
    reject,
    retire,
    supersede,
    dreamOnce,
    listDreams,
    removeProject,
    stats
  };
}
