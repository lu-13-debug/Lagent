import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { workError } from '../domain.js';
import { chatAgentIds, createDriver, resolveSpec, spawnArgsFor, CHAT_PERMISSIONS, EXTERNAL_CHAT_AGENTS } from './drivers.js';

// 外部会话续聊进程池：按 agent+sessionId 常驻子进程，stdin 多轮，事件统一后推给界面。
// 默认关闭（LAGENT_EXTERNAL_CHAT=1）；逐会话显式 open 才启动，close 立即杀进程，空闲 15 分钟回收，静默看门狗兜底。
// 子进程只在本机运行，云端模式由 app.js 不注入本服务；凭据只在 spawn 时放进子进程环境，不回传、不落盘、不进日志。

export const EXTERNAL_CHAT_FLAG = 'LAGENT_EXTERNAL_CHAT';
export const IDLE_RECYCLE_MS = 15 * 60 * 1000;
const MAX_TRANSCRIPT = 120;
const MAX_TEXT = 16000;
const MAX_BUFFER = 1024 * 1024;
const MAX_STDERR = 2000;

export function externalChatEnabled(environment = process.env) {
  return environment?.[EXTERNAL_CHAT_FLAG] === '1';
}

function positiveInt(value, fallback) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : fallback;
}

// Codex 未设置 OPENAI_API_KEY 时，从其本机 auth.json 读取令牌注入子进程环境；只用于子进程，不出现在任何返回值里。
export function codexChildEnv(environment = process.env, home = os.homedir()) {
  const env = { ...environment };
  if (env.OPENAI_API_KEY || !env.CODEX_HOME && !home) return env;
  const codexHome = env.CODEX_HOME || path.join(home, '.codex');
  try {
    const file = path.join(codexHome, 'auth.json');
    if (!fs.existsSync(file)) return env;
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const token = typeof data?.OPENAI_API_KEY === 'string' && data.OPENAI_API_KEY.trim()
      ? data.OPENAI_API_KEY.trim()
      : (typeof data?.tokens?.access_token === 'string' ? data.tokens.access_token.trim() : '');
    if (token) env.OPENAI_API_KEY = token;
  } catch { /* 读取失败时按无令牌启动，由 CLI 自己报错 */ }
  return env;
}

function childEnvFor(agentId, environment, home) {
  const env = agentId === 'codex' ? codexChildEnv(environment, home) : { ...environment };
  // 不把 Lagent 自己的服务密钥透传给外部 CLI。
  for (const key of ['LAGENT_MASTER_KEY', 'LAGENT_CREDENTIAL_MASTER_KEY', 'SESSION_SECRET']) delete env[key];
  return env;
}

export function createExternalChatService({ spawnImpl = spawn, environment = process.env, home = os.homedir(), now = Date.now, enabled = externalChatEnabled(environment), idleMs = positiveInt(environment?.LAGENT_EXTERNAL_CHAT_IDLE_MS, IDLE_RECYCLE_MS), silenceMs = positiveInt(environment?.LAGENT_EXTERNAL_CHAT_SILENCE_MS, 120000), reapMs = positiveInt(environment?.LAGENT_EXTERNAL_CHAT_REAP_MS, 60000), startTimer = true } = {}) {
  const entries = new Map();
  const listeners = new Set();
  let timer = null;

  function requireEnabled() {
    if (!enabled) throw workError('外部会话续聊未开启：请在服务端设置 LAGENT_EXTERNAL_CHAT=1 后重启（云端模式不可用）', 403);
  }

  function publicEntry(entry) {
    return {
      chatId: entry.chatId, agent: entry.agent, sessionId: entry.sessionId, draftSession: Boolean(entry.draftSession),
      projectPath: entry.projectPath, permission: entry.permission, model: entry.model || '',
      title: entry.title || '', status: entry.status, createdAt: entry.createdAt, lastUsedAt: entry.lastUsedAt,
      pid: entry.child?.pid || null, ...(entry.lastError ? { lastError: entry.lastError } : {}),
      ...(entry.pendingPermission ? { pendingPermission: entry.pendingPermission } : {})
    };
  }

  function pushMessage(entry, message) {
    entry.transcript.push(message);
    if (entry.transcript.length > MAX_TRANSCRIPT) entry.transcript.splice(0, entry.transcript.length - MAX_TRANSCRIPT);
  }

  function broadcast(event) {
    for (const listener of listeners) {
      try { listener(event); } catch { /* 单个订阅者异常不影响其它连接 */ }
    }
  }

  function emitFor(entry) {
    return (type, payload = {}) => {
      if (type === 'session') {
        const sessionId = typeof payload.sessionId === 'string' && payload.sessionId.trim() ? payload.sessionId.trim() : '';
        if (sessionId) entry.sessionId = sessionId;
        entry.draftSession = false;
        if (payload.model) entry.model = String(payload.model);
        broadcast({ chatId: entry.chatId, type: 'session', sessionId: entry.sessionId, model: entry.model || '', at: now() });
        return;
      }
      if (type === 'delta') {
        const text = String(payload.text || '').slice(0, MAX_TEXT);
        if (!text) return;
        entry.lastOutputAt = now();
        if (payload.thinking) entry.thinking = `${entry.thinking || ''}${text}`.slice(-MAX_TEXT);
        else entry.partial = `${entry.partial || ''}${text}`.slice(-MAX_TEXT);
        broadcast({ chatId: entry.chatId, type: 'delta', text, thinking: Boolean(payload.thinking), at: now() });
        return;
      }
      if (type === 'message') {
        const text = String(payload.text || '').slice(0, MAX_TEXT);
        entry.lastOutputAt = now();
        if (!text || entry.partial === text) { entry.partial = ''; return; }
        entry.partial = '';
        pushMessage(entry, { id: randomUUID(), role: 'assistant', text, at: now() });
        broadcast({ chatId: entry.chatId, type: 'message', text, at: now() });
        return;
      }
      if (type === 'done') {
        entry.lastOutputAt = now();
        const text = String(payload.text || entry.partial || '').slice(0, MAX_TEXT);
        entry.partial = '';
        entry.thinking = '';
        entry.status = 'idle';
        entry.lastUsedAt = now();
        if (text) {
          const last = entry.transcript[entry.transcript.length - 1];
          if (!last || last.role !== 'assistant' || last.text !== text) pushMessage(entry, { id: randomUUID(), role: 'assistant', text, at: now() });
        }
        broadcast({ chatId: entry.chatId, type: 'done', text, usage: payload.usage || null, sessionId: entry.sessionId, at: now() });
        return;
      }
      if (type === 'error') {
        const message = String(payload.message || '外部 Agent 出错').slice(0, 400);
        entry.lastError = message;
        entry.status = 'idle';
        broadcast({ chatId: entry.chatId, type: 'error', message, at: now() });
        return;
      }
      if (type === 'permission') {
        entry.pendingPermission = String(payload.message || '请求额外权限').slice(0, 300);
        broadcast({ chatId: entry.chatId, type: 'permission', message: entry.pendingPermission, at: now() });
        return;
      }
      if (type === 'tool') {
        broadcast({ chatId: entry.chatId, type: 'tool', title: String(payload.title || '').slice(0, 160), status: String(payload.status || ''), at: now() });
        return;
      }
      if (type === 'models') {
        entry.models = Array.isArray(payload.models) ? payload.models.slice(0, 40) : entry.models;
        broadcast({ chatId: entry.chatId, type: 'models', models: entry.models || [], at: now() });
      }
    };
  }

  function killChild(entry) {
    const child = entry.child;
    if (!child || child.killed) return;
    entry.closing = true;
    try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
    const hardKill = setTimeout(() => {
      try { if (!child.killed) child.kill('SIGKILL'); } catch { /* 已退出 */ }
    }, 1500);
    hardKill.unref?.();
  }

  function startEntry(entry, spec) {
    const args = spawnArgsFor(entry, spec);
    let child;
    try {
      child = spawnImpl(spec.bin, args, {
        cwd: entry.projectPath, env: childEnvFor(entry.agent, environment, home),
        stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false
      });
    } catch (error) {
      entry.status = 'exited';
      entry.lastError = `无法启动 ${spec.label}：${error?.code === 'ENOENT' ? `找不到命令 ${spec.bin}` : String(error?.message || error)}`;
      broadcast({ chatId: entry.chatId, type: 'error', message: entry.lastError, at: now() });
      return;
    }
    entry.child = child;
    entry.draftSession = !entry.sessionId || entry.sessionId.startsWith('draft-');
    entry.status = 'starting';
    entry.lastOutputAt = now();
    const emit = emitFor(entry);
    const driver = createDriver(entry, spec, emit);
    entry.driver = driver;
    let buffer = '';
    const onStdout = chunk => {
      if (entry.closing) return;
      entry.lastOutputAt = now();
      buffer += chunk.toString('utf8');
      if (buffer.length > MAX_BUFFER) buffer = buffer.slice(-MAX_BUFFER / 2);
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) {
          try { driver.onLine(line); } catch { /* 单行解析失败继续读后续事件 */ }
        }
        newline = buffer.indexOf('\n');
      }
    };
    child.stdout?.on?.('data', onStdout);
    child.stderr?.on?.('data', chunk => {
      entry.stderrTail = `${entry.stderrTail || ''}${chunk.toString('utf8')}`.slice(-MAX_STDERR);
    });
    child.on?.('error', error => {
      entry.status = 'exited';
      entry.lastError = error?.code === 'ENOENT'
        ? `找不到 ${spec.label} 命令（${spec.bin}）：请确认已安装并在 PATH 中，或设置 ${spec.envBin} 指向可执行文件`
        : `启动 ${spec.label} 失败：${String(error?.message || error)}`;
      broadcast({ chatId: entry.chatId, type: 'error', message: entry.lastError, at: now() });
    });
    child.on?.('exit', (code, signal) => {
      entry.status = 'exited';
      if (entry.closing) return;
      entry.lastError = `进程已退出（code=${code ?? 'null'}${signal ? `, signal=${signal}` : ''}）`;
      if (entry.partial) { entry.partial = ''; }
      broadcast({ chatId: entry.chatId, type: 'exit', code, signal, message: entry.lastError, at: now() });
    });
    try { driver.onSpawn(); } catch { /* 初始化发送失败由进程错误兜底 */ }
    broadcast({ chatId: entry.chatId, type: 'started', sessionId: entry.sessionId, at: now() });
  }

  function open(input = {}) {
    requireEnabled();
    const agent = String(input.agent || '').trim();
    if (!chatAgentIds().includes(agent)) throw workError(`不支持的续聊 Agent：${agent || '（空）'}（支持：${chatAgentIds().join('、')}）`, 400);
    const projectPath = typeof input.projectPath === 'string' ? input.projectPath.trim() : '';
    if (!projectPath) throw workError('缺少项目路径，无法确定工作目录', 400);
    const permission = CHAT_PERMISSIONS.includes(input.permission) ? input.permission : 'read-only';
    const providedSession = typeof input.sessionId === 'string' && input.sessionId.trim() ? input.sessionId.trim().slice(0, 120) : '';
    const sessionId = providedSession || `draft-${randomUUID()}`;
    if (providedSession) {
      const existing = [...entries.values()].find(entry => entry.agent === agent && entry.sessionId === providedSession && entry.status !== 'exited');
      if (existing) return { chat: publicEntry(existing), reused: true };
    }
    const spec = resolveSpec(agent, { env: environment, home });
    const entry = {
      chatId: randomUUID(), agent, sessionId, draftSession: !providedSession, projectPath,
      permission, model: typeof input.model === 'string' ? input.model.trim().slice(0, 100) : '',
      title: typeof input.title === 'string' ? input.title.trim().slice(0, 120) : '',
      status: 'starting', createdAt: now(), lastUsedAt: now(), transcript: [], partial: '', thinking: '', stderrTail: ''
    };
    entries.set(entry.chatId, entry);
    startEntry(entry, spec);
    return { chat: publicEntry(entry), reused: false };
  }

  function getEntry(chatId) {
    const entry = entries.get(String(chatId || ''));
    if (!entry) throw workError('续聊会话不存在或已关闭', 404);
    return entry;
  }

  function send(chatId, input = {}) {
    requireEnabled();
    const entry = getEntry(chatId);
    if (entry.status === 'exited' || !entry.child) throw workError('该会话的 Agent 进程已退出，请重新开启续聊', 409);
    const text = typeof input === 'string' ? input : input.text;
    if (typeof text !== 'string' || !text.trim()) throw workError('消息内容不能为空', 400);
    if (text.length > MAX_TEXT) throw workError(`消息过长（上限 ${MAX_TEXT} 字）`, 400);
    if (entry.status === 'running') throw workError('上一轮还在进行中，请等待完成或先停止', 409);
    if (entry.pendingPermission) throw workError('存在待处理的权限请求，请先关闭会话或切换权限档后重开', 409);
    const trimmed = text.trim();
    pushMessage(entry, { id: randomUUID(), role: 'user', text: trimmed, at: now() });
    entry.status = 'running';
    entry.lastUsedAt = now();
    entry.lastOutputAt = now();
    entry.lastError = '';
    try {
      entry.driver.send(trimmed);
    } catch (error) {
      entry.status = 'idle';
      throw workError(`发送消息失败：${String(error?.message || error)}`, 500);
    }
    broadcast({ chatId: entry.chatId, type: 'user', text: trimmed, at: now() });
    return { accepted: true, chat: publicEntry(entry) };
  }

  function stopTurn(chatId) {
    requireEnabled();
    const entry = getEntry(chatId);
    if (entry.status !== 'running') return { stopped: false, chat: publicEntry(entry) };
    // 不同 CLI 的中断协议不一致：保守做法是结束本轮进程并标记退出，由用户重新开启。
    killChild(entry);
    entry.status = 'exited';
    entry.lastError = '已停止当前轮次（进程结束）';
    broadcast({ chatId: entry.chatId, type: 'stopped', at: now() });
    return { stopped: true, chat: publicEntry(entry) };
  }

  function close(chatId) {
    requireEnabled();
    const entry = entries.get(String(chatId || ''));
    if (!entry) return { closed: false };
    killChild(entry);
    entries.delete(entry.chatId);
    broadcast({ chatId: entry.chatId, type: 'closed', at: now() });
    return { closed: true };
  }

  function setModel(chatId, model) {
    requireEnabled();
    const entry = getEntry(chatId);
    const next = typeof model === 'string' ? model.trim().slice(0, 100) : '';
    if (!next) throw workError('模型名不能为空', 400);
    if (entry.status === 'exited' || !entry.child) throw workError('进程已退出，无法切换模型', 409);
    entry.model = next;
    try { entry.driver.setModel?.(next); } catch { throw workError('切换模型失败', 500); }
    broadcast({ chatId: entry.chatId, type: 'model', model: next, at: now() });
    return { chat: publicEntry(entry) };
  }

  function list() {
    if (!enabled) return { enabled: false, agents: [], chats: [], idleMs, silenceMs };
    return {
      enabled: true, idleMs, silenceMs,
      agents: chatAgentIds().map(id => ({ ...EXTERNAL_CHAT_AGENTS[id] })),
      chats: [...entries.values()].map(publicEntry)
    };
  }

  function messages(chatId) {
    requireEnabled();
    const entry = getEntry(chatId);
    return { chat: publicEntry(entry), messages: entry.transcript.slice(-MAX_TRANSCRIPT).map(item => ({ ...item })) };
  }

  function sweep(at = now()) {
    const recycled = [];
    for (const entry of [...entries.values()]) {
      if (entry.status === 'running') {
        if (at - (entry.lastOutputAt || entry.lastUsedAt) >= silenceMs) {
          entry.lastError = `静默看门狗：超过 ${Math.round(silenceMs / 1000)} 秒没有输出，已结束进程`;
          killChild(entry);
          entry.status = 'exited';
          broadcast({ chatId: entry.chatId, type: 'error', message: entry.lastError, at });
        }
        continue;
      }
      if (at - entry.lastUsedAt >= idleMs) {
        killChild(entry);
        entries.delete(entry.chatId);
        recycled.push(entry.chatId);
        broadcast({ chatId: entry.chatId, type: 'closed', reason: 'idle-recycle', at });
      }
    }
    return { recycled };
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function closeAll() {
    for (const entry of [...entries.values()]) killChild(entry);
    entries.clear();
    if (timer) { clearInterval(timer); timer = null; }
    listeners.clear();
  }

  if (enabled && startTimer) {
    timer = setInterval(() => { try { sweep(); } catch { /* 回收异常不关闭服务 */ } }, reapMs);
    timer.unref?.();
  }

  return { enabled, idleMs, silenceMs, open, send, stopTurn, close, closeAll, setModel, list, get: chatId => publicEntry(getEntry(chatId)), messages, subscribe, sweep };
}
