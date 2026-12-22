// 外部 Agent 会话聚合：扫描 Claude Code / Codex / OpenCode / Copilot CLI 的本地会话，
// 提供只读的会话列表、进度推断与消息读取。正文默认只在本机/节点读取，不上云。
import { createHash } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { parseClaudeSessionFile, parseCodexSessionFile } from './jsonl-adapters.js';
import { parseCopilotDb, parseOpencodeDb, readCopilotMessages, readOpencodeMessages } from './sqlite-adapters.js';

const CACHE_TTL_MS = 30 * 1000;
const RUNNING_WINDOW_MS = 2 * 60 * 1000;
const IDLE_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_CLAUDE_FILES = 100;
const MAX_CODEX_FILES = 48;
const MAX_SESSIONS = 600;
const MAX_MESSAGES = 500;
const MAX_CACHE_FILES = 400;

const FIRST_BATCH = Object.freeze({
  'claude-code': { label: 'Claude Code', resume: true },
  codex: { label: 'Codex', resume: true },
  opencode: { label: 'OpenCode', resume: true },
  'copilot-cli': { label: 'GitHub Copilot', resume: true }
});

function listDeep(directory, suffix, depth, out = []) {
  if (depth < 0) return out;
  let entries = [];
  try { entries = readdirSync(directory, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) listDeep(full, suffix, depth - 1, out);
    else if (entry.isFile() && entry.name.endsWith(suffix)) out.push(full);
  }
  return out;
}

function newestFiles(root, suffix, depth, max) {
  const files = [];
  for (const file of listDeep(root, suffix, depth)) {
    try {
      const stat = statSync(file);
      if (stat.isFile() && stat.size > 0) files.push({ file, mtimeMs: stat.mtimeMs, size: stat.size });
    } catch { /* 扫描中消失的文件忽略 */ }
  }
  return files.sort((left, right) => right.mtimeMs - left.mtimeMs).slice(0, max);
}

function sessionIdOf(agentId, sourcePath, nativeId) {
  const hash = createHash('sha1').update(`${agentId}\0${sourcePath}\0${nativeId || ''}`).digest('hex').slice(0, 12);
  return `${agentId}:${hash}`;
}

function summaryOf(parsed) {
  const { messages: _messages, ...summary } = parsed;
  return summary;
}

function tail(list, limit) {
  if (!Array.isArray(list)) return [];
  return list.length > limit ? list.slice(list.length - limit) : list;
}

function statusOf(updatedAt, nowMs, lastRole, lastKind) {
  const stamp = Date.parse(updatedAt || '');
  const age = Number.isFinite(stamp) ? nowMs - stamp : Infinity;
  let status = 'ended';
  if (age <= RUNNING_WINDOW_MS) status = 'running';
  else if (age <= IDLE_WINDOW_MS) status = 'idle';
  let phase = 'done';
  if (status === 'running') {
    if (lastKind === 'tool' || lastKind === 'result') phase = 'running-command';
    else if (lastRole === 'user') phase = 'thinking';
    else phase = 'responding';
  } else if (status === 'idle') phase = 'idle';
  return { status, phase };
}

export function createExternalSessionService({
  env = process.env, home = '', now = Date.now, enabled = null, ttlMs = CACHE_TTL_MS
} = {}) {
  const resolvedHome = home || env.USERPROFILE || env.HOME || os.homedir();
  const isEnabled = enabled === null ? /^(?:1|true|on)$/i.test(String(env.LAGENT_EXTERNAL_SESSIONS || '')) : Boolean(enabled);
  const fileCache = new Map();
  const listeners = new Set();
  let cache = null;
  let cacheAt = 0;
  let lastSignature = '';

  function claudeRoot() { return env.CLAUDE_CONFIG_DIR || path.join(resolvedHome, '.claude'); }
  function codexRoot() { return env.CODEX_HOME || path.join(resolvedHome, '.codex'); }
  function opencodeDbs() {
    return [...new Set([
      env.LAGENT_OPENCODE_DB,
      path.join(resolvedHome, '.local', 'share', 'opencode', 'opencode.db'),
      env.XDG_DATA_HOME && path.join(env.XDG_DATA_HOME, 'opencode', 'opencode.db'),
      env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'opencode', 'opencode.db')
    ].filter(Boolean))].filter(file => { try { return statSync(file).isFile(); } catch { return false; } });
  }
  function copilotDb() {
    const file = env.LAGENT_COPILOT_DB || path.join(resolvedHome, '.copilot', 'session-store.db');
    try { return statSync(file).isFile() ? file : ''; } catch { return ''; }
  }

  function cachedParse(key, file, mtimeMs, size, parser) {
    const cached = fileCache.get(key);
    if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached.summary;
    const parsed = parser();
    const summary = summaryOf(parsed);
    summary.id = sessionIdOf(summary.agentId, summary.sourcePath, summary.nativeId);
    fileCache.set(key, { mtimeMs, size, summary });
    return summary;
  }

  function scanJsonl(agentId, files, parser) {
    const out = [];
    for (const item of files) {
      const summary = cachedParse(`${agentId}:${item.file}`, item.file, item.mtimeMs, item.size, () => parser(item.file));
      out.push(summary);
    }
    return out;
  }

  function scanSqlite(agentId, files, parser) {
    const out = [];
    for (const item of files) {
      const cached = fileCache.get(`${agentId}:${item.file}`);
      if (cached && cached.mtimeMs === item.mtimeMs && cached.size === item.size) { out.push(...cached.summaries); continue; }
      const rows = parser(item.file).map(row => ({ ...row, id: sessionIdOf(agentId, row.sourcePath, row.nativeId) }));
      fileCache.set(`${agentId}:${item.file}`, { mtimeMs: item.mtimeMs, size: item.size, summaries: rows });
      out.push(...rows);
    }
    return out;
  }

  function scanNow() {
    const seen = new Set();
    let filesScanned = 0;
    const sessions = [];
    const claudeFiles = newestFiles(path.join(claudeRoot(), 'projects'), '.jsonl', 2, MAX_CLAUDE_FILES);
    filesScanned += claudeFiles.length;
    for (const item of claudeFiles) seen.add(`claude-code:${item.file}`);
    sessions.push(...scanJsonl('claude-code', claudeFiles, file => parseClaudeSessionFile(file, { agentId: 'claude-code', agentName: FIRST_BATCH['claude-code'].label })));
    const codexFiles = newestFiles(path.join(codexRoot(), 'sessions'), '.jsonl', 3, MAX_CODEX_FILES);
    filesScanned += codexFiles.length;
    for (const item of codexFiles) seen.add(`codex:${item.file}`);
    sessions.push(...scanJsonl('codex', codexFiles, file => parseCodexSessionFile(file, { agentId: 'codex', agentName: FIRST_BATCH.codex.label })));
    const opencodeFiles = opencodeDbs().map(file => {
      try { const stat = statSync(file); return { file, mtimeMs: stat.mtimeMs, size: stat.size }; } catch { return null; }
    }).filter(Boolean);
    filesScanned += opencodeFiles.length;
    for (const item of opencodeFiles) seen.add(`opencode:${item.file}`);
    sessions.push(...scanSqlite('opencode', opencodeFiles, file => parseOpencodeDb(file, { agentId: 'opencode', agentName: FIRST_BATCH.opencode.label })));
    const copilot = copilotDb();
    const copilotFiles = copilot ? [{ file: copilot, ...(() => { const stat = statSync(copilot); return { mtimeMs: stat.mtimeMs, size: stat.size }; })() }] : [];
    filesScanned += copilotFiles.length;
    for (const item of copilotFiles) seen.add(`copilot-cli:${item.file}`);
    sessions.push(...scanSqlite('copilot-cli', copilotFiles, file => parseCopilotDb(file, { agentId: 'copilot-cli', agentName: FIRST_BATCH['copilot-cli'].label })));
    // 缓存只保留本轮仍存在的文件，避免长期运行时堆积路径。
    for (const key of fileCache.keys()) if (!seen.has(key)) fileCache.delete(key);
    if (fileCache.size > MAX_CACHE_FILES) {
      const keys = [...fileCache.keys()].slice(0, fileCache.size - MAX_CACHE_FILES);
      for (const key of keys) fileCache.delete(key);
    }
    sessions.sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
    return { sessions: sessions.slice(0, MAX_SESSIONS), scanned: { files: filesScanned, agents: Object.keys(FIRST_BATCH) } };
  }

  function refresh(force = false) {
    if (!isEnabled) return { enabled: false, sessions: [], scanned: { files: 0, agents: [] }, generatedAt: new Date(now()).toISOString() };
    if (!force && cache && now() - cacheAt < ttlMs) return cache;
    const result = scanNow();
    const timestamp = now();
    cache = { enabled: true, ...result, generatedAt: new Date(timestamp).toISOString() };
    cacheAt = timestamp;
    const signature = result.sessions.map(item => `${item.id}:${item.updatedAt}:${item.messageCount}`).join('|');
    if (signature !== lastSignature) {
      lastSignature = signature;
      for (const listener of listeners) { try { listener(cache); } catch { /* 监听方异常不影响扫描 */ } }
    }
    return cache;
  }

  function publicSession(session, nowMs = now()) {
    const { status, phase } = statusOf(session.updatedAt, nowMs, session.lastMessageRole, session.lastMessageKind);
    return {
      id: session.id,
      agentId: session.agentId,
      agentName: session.agentName,
      source: session.source,
      sourcePath: session.sourcePath,
      nativeId: session.nativeId,
      projectPath: session.projectPath || '',
      projectName: session.projectPath ? String(session.projectPath).replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '' : '',
      title: session.title,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      status,
      phase,
      model: session.model || '',
      messageCount: session.messageCount || 0,
      lastMessagePreview: session.lastMessagePreview || '',
      tokens: session.tokens,
      capabilities: session.capabilities,
      progress: { phase, lastActivityAt: session.updatedAt, signals: ['file-mtime'] }
    };
  }

  function list({ agent = '', project = '', status = '', q = '', limit = 100, offset = 0 } = {}) {
    const snapshot = refresh();
    if (!snapshot.enabled) return { enabled: false, sessions: [], total: 0, generatedAt: snapshot.generatedAt };
    const query = String(q || '').trim().toLowerCase();
    const projectFilter = String(project || '').trim().toLowerCase();
    const current = now();
    const filtered = snapshot.sessions.map(session => publicSession(session, current)).filter(session => {
      if (agent && session.agentId !== agent) return false;
      if (status && session.status !== status) return false;
      if (projectFilter && ![session.projectPath, session.projectName].some(value => String(value || '').toLowerCase().includes(projectFilter))) return false;
      if (!query) return true;
      return [session.title, session.projectPath, session.projectName, session.lastMessagePreview, session.agentName]
        .some(value => String(value || '').toLowerCase().includes(query));
    });
    const start = Math.max(0, Number(offset) || 0);
    const take = Math.min(200, Math.max(1, Number(limit) || 100));
    return { enabled: true, sessions: filtered.slice(start, start + take), total: filtered.length, generatedAt: snapshot.generatedAt };
  }

  function findSession(id) {
    const snapshot = refresh();
    return snapshot.enabled ? snapshot.sessions.find(item => item.id === id) || null : null;
  }

  function get(id) {
    const session = findSession(id);
    return session ? publicSession(session) : null;
  }

  // 供项目关联聚合使用：返回当前全部已索引会话（未开启时为空数组）。
  function snapshot() {
    const current = refresh();
    if (!current.enabled) return [];
    const nowMs = now();
    return current.sessions.map(session => publicSession(session, nowMs));
  }

  function messages(id, { limit = 200 } = {}) {
    const session = findSession(id);
    if (!session) return null;
    const take = Math.min(MAX_MESSAGES, Math.max(1, Number(limit) || 200));
    let all = [];
    try {
      if (session.sourcePath.endsWith('.jsonl')) {
        const parsed = session.agentId === 'codex'
          ? parseCodexSessionFile(session.sourcePath, { agentId: 'codex', agentName: FIRST_BATCH.codex.label })
          : parseClaudeSessionFile(session.sourcePath, { agentId: session.agentId, agentName: session.agentName });
        all = parsed.messages || [];
      } else if (session.agentId === 'opencode') all = readOpencodeMessages(session.sourcePath, session.nativeId, take);
      else if (session.agentId === 'copilot-cli') all = readCopilotMessages(session.sourcePath, session.nativeId, take);
    } catch { all = []; }
    const sliced = tail(all, take);
    return { session: publicSession(session), messages: sliced, total: all.length, truncated: all.length > sliced.length };
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return {
    enabled: isEnabled,
    agents: FIRST_BATCH,
    scan({ force = false } = {}) { const snapshot = refresh(force); return { enabled: snapshot.enabled, sessions: snapshot.sessions.map(session => publicSession(session)), scanned: snapshot.scanned, generatedAt: snapshot.generatedAt }; },
    list, get, snapshot, messages, subscribe,
    clear() { cache = null; cacheAt = 0; fileCache.clear(); lastSignature = ''; }
  };
}
