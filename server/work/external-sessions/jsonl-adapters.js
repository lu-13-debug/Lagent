// Claude Code 与 Codex 的 JSONL 会话解析：只读文件，输出统一的会话摘要与消息列表。
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  addTokens, cleanChatText, emptyTokens, finishTokens, lastConversationMessage, previewOf, pushMessage, summarizeToolInput, toIso
} from './text.js';

const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_MESSAGES = 400;

function readTextBounded(file, maxBytes = MAX_FILE_BYTES) {
  let stat;
  try { stat = statSync(file); } catch { return { text: '', mtimeMs: 0 }; }
  if (!stat.isFile() || stat.size === 0) return { text: '', mtimeMs: stat.mtimeMs };
  if (stat.size <= maxBytes) {
    try { return { text: readFileSync(file, 'utf8'), mtimeMs: stat.mtimeMs }; } catch { return { text: '', mtimeMs: stat.mtimeMs }; }
  }
  let fd;
  try {
    fd = openSync(file, 'r');
    const buffer = Buffer.alloc(maxBytes);
    readSync(fd, buffer, 0, maxBytes, stat.size - maxBytes);
    const text = buffer.toString('utf8');
    const firstBreak = text.indexOf('\n');
    return { text: firstBreak >= 0 ? text.slice(firstBreak + 1) : text, mtimeMs: stat.mtimeMs };
  } catch { return { text: '', mtimeMs: stat.mtimeMs }; } finally { if (fd !== undefined) try { closeSync(fd); } catch { /* ignore */ } }
}

function blocksText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map(block => {
    if (typeof block === 'string') return block;
    if (!block || typeof block !== 'object') return '';
    if (typeof block.text === 'string') return block.text;
    if (typeof block.content === 'string') return block.content;
    if (Array.isArray(block.content)) return blocksText(block.content);
    return '';
  }).filter(Boolean).join('\n');
}

function decodeClaudeDir(dirName) {
  const match = /^([A-Za-z])--(.+)$/.exec(dirName || '');
  if (!match) return '';
  return `${match[1]}:\\${match[2].replace(/-/g, '\\')}`;
}

export function parseClaudeSessionFile(file, { agentId = 'claude-code', agentName = 'Claude Code' } = {}) {
  const { text, mtimeMs } = readTextBounded(file);
  const fallbackTime = toIso(mtimeMs, new Date().toISOString());
  let nativeId = path.basename(file, '.jsonl');
  let cwd = '';
  let title = '';
  let model = '';
  let createdAt = '';
  let updatedAt = '';
  const messages = [];
  const usageById = new Map();
  const fallbackUsage = emptyTokens();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (!event || typeof event !== 'object') continue;
    if (typeof event.sessionId === 'string' && event.sessionId) nativeId = event.sessionId;
    if (typeof event.cwd === 'string' && event.cwd) cwd = event.cwd;
    const timestamp = toIso(event.timestamp, '');
    if (timestamp) {
      if (!createdAt || timestamp < createdAt) createdAt = timestamp;
      if (!updatedAt || timestamp > updatedAt) updatedAt = timestamp;
    }
    if (event.type === 'ai-title' && typeof event.aiTitle === 'string' && event.aiTitle.trim() && !title) title = event.aiTitle.trim().slice(0, 120);
    if (event.type === 'summary' && typeof event.summary === 'string' && event.summary.trim() && !title) title = event.summary.trim().slice(0, 120);
    if (event.message && typeof event.message === 'object') {
      if (typeof event.message.model === 'string' && event.message.model) model = event.message.model;
      if (event.message.usage && typeof event.message.usage === 'object') {
        const id = typeof event.message.id === 'string' && event.message.id ? event.message.id : '';
        if (id) { if (!usageById.has(id)) usageById.set(id, event.message.usage); }
        else addTokens(fallbackUsage, event.message.usage);
      }
    }
    if (event.type !== 'user' && event.type !== 'assistant') continue;
    const content = event.message?.content ?? event.content;
    const blocks = Array.isArray(content) ? content : [{ type: 'text', text: typeof content === 'string' ? content : '' }];
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      const kind = block.type;
      if (kind === 'text' || typeof block.text === 'string') {
        const cleaned = cleanChatText(block.text, event.type);
        if (cleaned) pushMessage(messages, { role: event.type, kind: 'text', text: cleaned, ...(timestamp ? { ts: timestamp } : {}) }, MAX_MESSAGES);
      } else if (kind === 'thinking') {
        const thinking = cleanChatText(block.thinking || block.text || '', 'assistant').slice(0, 2000);
        if (thinking) pushMessage(messages, { role: 'assistant', kind: 'thinking', text: thinking, ...(timestamp ? { ts: timestamp } : {}) }, MAX_MESSAGES);
      } else if (kind === 'tool_use') {
        pushMessage(messages, { role: 'assistant', kind: 'tool', toolName: String(block.name || '').slice(0, 80), text: summarizeToolInput(block.input), ...(timestamp ? { ts: timestamp } : {}) }, MAX_MESSAGES);
      } else if (kind === 'tool_result') {
        const result = cleanChatText(blocksText(block.content), 'tool');
        if (result) pushMessage(messages, { role: 'tool', kind: 'result', text: result.slice(0, 1000), ...(timestamp ? { ts: timestamp } : {}) }, MAX_MESSAGES);
      } else if (kind === 'image') {
        pushMessage(messages, { role: event.type, kind: 'text', text: '[图片]', ...(timestamp ? { ts: timestamp } : {}) }, MAX_MESSAGES);
      }
    }
  }
  const tokens = emptyTokens();
  for (const usage of usageById.values()) addTokens(tokens, usage);
  tokens.in += fallbackUsage.in; tokens.out += fallbackUsage.out; tokens.cacheRead += fallbackUsage.cacheRead; tokens.cacheWrite += fallbackUsage.cacheWrite;
  if (!title) {
    const firstUser = messages.find(item => item.role === 'user' && item.kind === 'text');
    title = firstUser ? previewOf(firstUser.text, 80) : path.basename(file, '.jsonl');
  }
  const last = lastConversationMessage(messages);
  return {
    agentId, agentName,
    nativeId,
    sourcePath: file,
    source: 'jsonl',
    model,
    projectPath: cwd || decodeClaudeDir(path.basename(path.dirname(file))),
    title: title || `${agentName} 会话`,
    createdAt: createdAt || fallbackTime,
    updatedAt: updatedAt || fallbackTime,
    tokens: finishTokens(tokens),
    messageCount: messages.length,
    lastMessageRole: last?.role || '',
    lastMessageKind: last?.kind || '',
    lastMessagePreview: previewOf(last?.text || '', 180),
    messages,
    capabilities: { messages: true, resume: true, modelSwitch: true }
  };
}

export function parseCodexSessionFile(file, { agentId = 'codex', agentName = 'Codex' } = {}) {
  const { text, mtimeMs } = readTextBounded(file);
  const fallbackTime = toIso(mtimeMs, new Date().toISOString());
  let nativeId = path.basename(file, '.jsonl').replace(/^rollout-\d{4}-\d{2}-\d{2}T[\d-]+-/, '') || path.basename(file, '.jsonl');
  let cwd = '';
  let model = '';
  let title = '';
  let createdAt = '';
  let updatedAt = '';
  const messages = [];
  const tokens = emptyTokens();
  let lastUsage = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (!event || typeof event !== 'object') continue;
    const timestamp = toIso(event.timestamp, '');
    if (timestamp) {
      if (!createdAt || timestamp < createdAt) createdAt = timestamp;
      if (!updatedAt || timestamp > updatedAt) updatedAt = timestamp;
    }
    const payload = event.payload && typeof event.payload === 'object' ? event.payload : {};
    if (event.type === 'session_meta') {
      if (typeof payload.session_id === 'string' && payload.session_id) nativeId = payload.session_id;
      else if (typeof payload.id === 'string' && payload.id) nativeId = payload.id;
      if (typeof payload.cwd === 'string' && payload.cwd) cwd = payload.cwd;
    }
    if (event.type === 'turn_context') {
      if (typeof payload.cwd === 'string' && payload.cwd) cwd = payload.cwd;
      if (typeof payload.model === 'string' && payload.model) model = payload.model;
    }
    if (event.type === 'event_msg' && payload.type === 'token_count') {
      const info = payload.info && typeof payload.info === 'object' ? payload.info : {};
      if (info.total_token_usage && typeof info.total_token_usage === 'object') lastUsage = info.total_token_usage;
    }
    if (event.type !== 'response_item') continue;
    if (payload.type === 'message') {
      const role = payload.role;
      if (role !== 'user' && role !== 'assistant') continue;
      const content = Array.isArray(payload.content) ? payload.content : [{ type: 'text', text: typeof payload.content === 'string' ? payload.content : '' }];
      const raw = content.map(block => typeof block === 'string' ? block : (block?.text ?? block?.input_text ?? block?.output_text ?? '')).filter(Boolean).join('\n');
      const cleaned = cleanChatText(raw, role);
      if (cleaned) pushMessage(messages, { role, kind: 'text', text: cleaned, ...(timestamp ? { ts: timestamp } : {}) }, MAX_MESSAGES);
    } else if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
      pushMessage(messages, {
        role: 'assistant', kind: 'tool', toolName: String(payload.name || '').slice(0, 80),
        text: summarizeToolInput(payload.arguments ?? payload.input), ...(timestamp ? { ts: timestamp } : {})
      }, MAX_MESSAGES);
    } else if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
      const output = typeof payload.output === 'string' ? payload.output : blocksText(payload.output);
      const cleaned = cleanChatText(output, 'tool');
      if (cleaned) pushMessage(messages, { role: 'tool', kind: 'result', text: cleaned.slice(0, 1000), ...(timestamp ? { ts: timestamp } : {}) }, MAX_MESSAGES);
    }
  }
  if (lastUsage) addTokens(tokens, lastUsage);
  if (!title) {
    const firstUser = messages.find(item => item.role === 'user' && item.kind === 'text');
    title = firstUser ? previewOf(firstUser.text, 80) : '';
  }
  const last = lastConversationMessage(messages);
  return {
    agentId, agentName,
    nativeId,
    sourcePath: file,
    source: 'jsonl',
    model,
    projectPath: cwd,
    title: title || `${agentName} 会话`,
    createdAt: createdAt || fallbackTime,
    updatedAt: updatedAt || fallbackTime,
    tokens: finishTokens(tokens),
    messageCount: messages.length,
    lastMessageRole: last?.role || '',
    lastMessageKind: last?.kind || '',
    lastMessagePreview: previewOf(last?.text || '', 180),
    messages,
    capabilities: { messages: true, resume: true, modelSwitch: true }
  };
}

export { readTextBounded };
