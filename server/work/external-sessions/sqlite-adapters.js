// OpenCode 与 GitHub Copilot CLI 的本地 SQLite 会话读取：只读打开，不抢写锁。
import { DatabaseSync } from 'node:sqlite';
import { cleanChatText, previewOf, toIso } from './text.js';

function openReadOnly(file) {
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try { db.exec('PRAGMA busy_timeout = 500'); } catch { /* 旧版本忽略 */ }
    return db;
  } catch { return null; }
}

function tableColumns(db, table) {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all();
    return new Set(rows.map(row => String(row.name || '').toLowerCase()));
  } catch { return new Set(); }
}

function sumExpr(columns, names) {
  const parts = names.filter(name => columns.has(name)).map(name => `COALESCE(${name},0)`);
  return parts.length ? parts.join('+') : '0';
}

function countBy(db, table, keyColumn) {
  const map = new Map();
  const columns = tableColumns(db, table);
  if (!columns.has(keyColumn)) return map;
  try {
    const rows = db.prepare(`SELECT ${keyColumn} AS k, COUNT(*) AS c FROM ${table} GROUP BY ${keyColumn}`).all();
    for (const row of rows) if (row?.k != null) map.set(String(row.k), Number(row.c) || 0);
  } catch { /* 表结构不同就跳过计数 */ }
  return map;
}

export function parseOpencodeDb(dbPath, { agentId = 'opencode', agentName = 'OpenCode' } = {}) {
  const db = openReadOnly(dbPath);
  if (!db) return [];
  try {
    const columns = tableColumns(db, 'session');
    if (!columns.has('id')) return [];
    const directory = columns.has('directory') ? 'COALESCE(directory,\'\')' : '\'\'';
    const title = columns.has('title') ? 'COALESCE(title,\'\')' : '\'\'';
    const created = columns.has('time_created') ? 'COALESCE(time_created,0)' : '0';
    const updated = columns.has('time_updated') ? 'COALESCE(time_updated,0)' : '0';
    const input = sumExpr(columns, ['tokens_input']);
    const output = sumExpr(columns, ['tokens_output', 'tokens_reasoning']);
    const cacheWrite = sumExpr(columns, ['tokens_cache_write']);
    const cacheRead = sumExpr(columns, ['tokens_cache_read']);
    const total = `(${input})+(${output})+(${cacheWrite})`;
    const rows = db.prepare(
      `SELECT id, ${directory} AS directory, ${title} AS title, ${created} AS created, ${updated} AS updated, ` +
      `${input} AS tokens_in, ${output} AS tokens_out, ${cacheRead} AS cache_read, ${cacheWrite} AS cache_write, ${total} AS total ` +
      'FROM session ORDER BY updated DESC LIMIT 200'
    ).all();
    const counts = countBy(db, 'message', 'session_id');
    const fallback = toIso(Date.now());
    return rows.filter(row => row?.id).map(row => {
      const id = String(row.id);
      const updatedAt = toIso(row.updated, fallback) || fallback;
      const dir = String(row.directory || '');
      const name = String(row.title || '').trim();
      return {
        agentId, agentName,
        nativeId: id,
        sourcePath: dbPath,
        source: 'sqlite',
        model: '',
        projectPath: dir,
        title: name || `${agentName} 会话`,
        createdAt: toIso(row.created, updatedAt) || updatedAt,
        updatedAt,
        tokens: {
          in: Number(row.tokens_in) || 0, out: Number(row.tokens_out) || 0,
          cacheRead: Number(row.cache_read) || 0, cacheWrite: Number(row.cache_write) || 0,
          total: Number(row.total) || 0
        },
        messageCount: counts.get(id) || 0,
        lastMessageRole: '',
        lastMessageKind: '',
        lastMessagePreview: previewOf(name, 180),
        capabilities: { messages: true, resume: true, modelSwitch: true }
      };
    });
  } catch { return []; } finally { try { db.close(); } catch { /* ignore */ } }
}

export function readOpencodeMessages(dbPath, nativeId, limit = 200) {
  const db = openReadOnly(dbPath);
  if (!db) return [];
  try {
    const rows = db.prepare(
      'SELECT m.data AS message, p.data AS part FROM part p JOIN message m ON m.id = p.message_id ' +
      'WHERE p.session_id = ? ORDER BY p.time_created ASC, p.id ASC'
    ).all(nativeId);
    const messages = [];
    for (const row of rows) {
      let message; let part;
      try { message = JSON.parse(row.message); part = JSON.parse(row.part); } catch { continue; }
      if (part?.type !== 'text') continue;
      const role = message?.role === 'user' ? 'user' : 'assistant';
      const text = cleanChatText(part?.text || '', role);
      if (!text) continue;
      messages.push({ role, kind: 'text', text });
      if (messages.length > limit) messages.splice(0, messages.length - limit);
    }
    return messages;
  } catch { return []; } finally { try { db.close(); } catch { /* ignore */ } }
}

export function parseCopilotDb(dbPath, { agentId = 'copilot-cli', agentName = 'GitHub Copilot' } = {}) {
  const db = openReadOnly(dbPath);
  if (!db) return [];
  try {
    const columns = tableColumns(db, 'sessions');
    if (!columns.has('id') || !columns.has('cwd')) return [];
    const summary = columns.has('summary') ? 'COALESCE(summary,\'\')' : '\'\'';
    const updated = columns.has('updated_at') ? 'COALESCE(updated_at,0)' : '0';
    const order = columns.has('updated_at') ? 'ORDER BY updated DESC LIMIT 120' : 'LIMIT 120';
    const rows = db.prepare(`SELECT id, cwd, ${summary} AS summary, ${updated} AS updated FROM sessions ${order}`).all();
    const counts = countBy(db, 'turns', 'session_id');
    const usage = new Map();
    const usageColumns = tableColumns(db, 'assistant_usage_events');
    if (usageColumns.has('session_id')) {
      const inExpr = sumExpr(usageColumns, ['input_tokens']);
      const outExpr = sumExpr(usageColumns, ['output_tokens', 'reasoning_tokens']);
      const readExpr = sumExpr(usageColumns, ['cache_read_tokens']);
      const writeExpr = sumExpr(usageColumns, ['cache_write_tokens']);
      try {
        const rows2 = db.prepare(
          `SELECT session_id AS sid, ${inExpr} AS t_in, ${outExpr} AS t_out, ${readExpr} AS t_read, ${writeExpr} AS t_write, ` +
          `(${inExpr})+(${outExpr})+(${writeExpr}) AS t_total FROM assistant_usage_events GROUP BY session_id`
        ).all();
        for (const row of rows2) usage.set(String(row.sid), row);
      } catch { /* 忽略统计失败 */ }
    }
    const fallback = toIso(Date.now());
    return rows.filter(row => row?.id && row?.cwd).map(row => {
      const id = String(row.id);
      const updatedAt = toIso(row.updated, fallback) || fallback;
      const tokenRow = usage.get(id) || {};
      const cwd = String(row.cwd);
      const title = String(row.summary || '').trim();
      return {
        agentId, agentName,
        nativeId: id,
        sourcePath: dbPath,
        source: 'sqlite',
        model: '',
        projectPath: cwd,
        title: title || `${agentName} 会话`,
        createdAt: updatedAt,
        updatedAt,
        tokens: {
          in: Number(tokenRow.t_in) || 0, out: Number(tokenRow.t_out) || 0,
          cacheRead: Number(tokenRow.t_read) || 0, cacheWrite: Number(tokenRow.t_write) || 0,
          total: Number(tokenRow.t_total) || 0
        },
        messageCount: counts.get(id) || 0,
        lastMessageRole: '',
        lastMessageKind: '',
        lastMessagePreview: previewOf(title, 180),
        capabilities: { messages: true, resume: true, modelSwitch: true }
      };
    });
  } catch { return []; } finally { try { db.close(); } catch { /* ignore */ } }
}

export function readCopilotMessages(dbPath, nativeId, limit = 200) {
  const db = openReadOnly(dbPath);
  if (!db) return [];
  try {
    const order = tableColumns(db, 'turns').has('turn_index') ? 'ORDER BY turn_index ASC' : '';
    const rows = db.prepare(`SELECT user_message, assistant_response FROM turns WHERE session_id = ? ${order}`).all(nativeId);
    const messages = [];
    for (const row of rows) {
      const user = cleanChatText(row.user_message || '', 'user');
      if (user) messages.push({ role: 'user', kind: 'text', text: user });
      const assistant = cleanChatText(row.assistant_response || '', 'assistant');
      if (assistant) messages.push({ role: 'assistant', kind: 'text', text: assistant });
      if (messages.length > limit) messages.splice(0, messages.length - limit);
    }
    return messages;
  } catch { return []; } finally { try { db.close(); } catch { /* ignore */ } }
}

export { openReadOnly, tableColumns };
