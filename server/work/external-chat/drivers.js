// 外部会话续聊的协议适配：把各 CLI 的 JSON/ACP 事件统一成 delta / message / done / error / session 事件。
// 只负责翻译事件与拼装首轮/续聊请求，不接触前端；权限档默认只读（plan），模型切换按各 CLI 约定发送。

export const EXTERNAL_CHAT_AGENTS = Object.freeze({
  'claude-code': { id: 'claude-code', label: 'Claude Code', bin: 'claude', envBin: 'LAGENT_CLAUDE_BIN', protocol: 'claude' },
  codex: { id: 'codex', label: 'Codex', bin: 'codex', envBin: 'LAGENT_CODEX_BIN', protocol: 'codex' },
  opencode: { id: 'opencode', label: 'OpenCode', bin: 'opencode', envBin: 'LAGENT_OPENCODE_BIN', protocol: 'acp' },
  'copilot-cli': { id: 'copilot-cli', label: 'GitHub Copilot CLI', bin: 'copilot', envBin: 'LAGENT_COPILOT_BIN', protocol: 'acp', acpArgs: ['--acp'] }
});

export const CHAT_PERMISSIONS = Object.freeze(['read-only', 'edit']);

export function chatAgentIds() {
  return Object.keys(EXTERNAL_CHAT_AGENTS);
}

export function resolveSpec(agentId, { env = process.env, home } = {}) {
  const meta = EXTERNAL_CHAT_AGENTS[agentId];
  if (!meta) return null;
  const override = env?.[meta.envBin];
  const bin = typeof override === 'string' && override.trim() ? override.trim() : meta.bin;
  return { ...meta, bin, home };
}

function claudeArgs(entry, spec) {
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-mode', entry.permission === 'edit' ? 'acceptEdits' : 'plan'];
  if (entry.sessionId && !entry.sessionId.startsWith('draft-')) args.push('--resume', entry.sessionId);
  else if (entry.sessionId) args.push('--session-id', entry.sessionId);
  if (entry.model) args.push('--model', entry.model);
  return args;
}

function acpArgs(agentId) {
  if (agentId === 'opencode') return ['acp'];
  if (agentId === 'copilot-cli') return ['--acp'];
  return [];
}

export function spawnArgsFor(entry, spec) {
  if (spec.protocol === 'claude') return claudeArgs(entry, spec);
  if (spec.protocol === 'codex') return ['app-server'];
  return acpArgs(spec.id);
}

function pickText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part && typeof part.text === 'string' ? part.text : '')).join('');
  return '';
}

function createClaudeDriver(entry, emit) {
  return {
    onSpawn() {},
    send(text) {
      entry.child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } })}\n`);
    },
    setModel(model) {
      entry.child.stdin.write(`${JSON.stringify({ type: 'set_model', model })}\n`);
    },
    onLine(line) {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (!event || typeof event !== 'object') return;
      if (event.type === 'system' && event.subtype === 'init' && typeof event.session_id === 'string') {
        emit('session', { sessionId: event.session_id, model: event.model });
        return;
      }
      if (event.type === 'stream_event' && event.event?.type === 'content_block_delta') {
        const text = event.event.delta?.text ?? event.event.delta?.thinking;
        if (typeof text === 'string' && text) emit('delta', { text, thinking: event.event.delta?.type === 'thinking_delta' });
        return;
      }
      if (event.type === 'assistant') {
        const text = pickText(event.message?.content);
        if (text) emit('message', { text });
        return;
      }
      if (event.type === 'result') {
        if (event.is_error || event.subtype === 'error') emit('error', { message: String(event.result || event.error || 'Claude Code 返回错误') });
        else emit('done', { text: typeof event.result === 'string' ? event.result : '', usage: event.usage || null, sessionId: event.session_id });
      }
    }
  };
}

function createCodexDriver(entry, emit) {
  let nextId = 1;
  const pending = new Map();
  const sendRpc = (method, params) => {
    const id = nextId++;
    pending.set(id, method);
    if (entry.child?.stdin?.writable) entry.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return id;
  };
  return {
    onSpawn() {
      sendRpc('initialize', { clientInfo: { name: 'lagent', version: '1' } });
    },
    send(text) {
      sendRpc('turn/start', {
        ...(entry.sessionId && !entry.sessionId.startsWith('draft-') ? { threadId: entry.sessionId } : {}),
        input: [{ type: 'text', text }],
        ...(entry.model ? { model: entry.model } : {}),
        permission: entry.permission === 'edit' ? 'edit' : 'read-only'
      });
    },
    setModel(model) {
      sendRpc('model/set', { ...(entry.sessionId && !entry.sessionId.startsWith('draft-') ? { threadId: entry.sessionId } : {}), model });
    },
    onLine(line) {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (!message || typeof message !== 'object') return;
      if (message.error && (message.id !== undefined || message.code !== undefined)) {
        emit('error', { message: String(message.error.message || message.error || 'Codex 返回错误') });
        return;
      }
      const method = typeof message.method === 'string' ? message.method : '';
      const params = message.params || message;
      if (method === 'thread/started' || method === 'session/started' || method === 'conversation/started') {
        const id = params.threadId || params.sessionId || params.thread?.id;
        if (typeof id === 'string') emit('session', { sessionId: id, model: params.model });
        return;
      }
      if (method === 'model/list' && Array.isArray(params.data || params.models)) {
        emit('models', { models: (params.data || params.models).map(item => ({ id: item.id || item.model, label: item.displayName || item.id || item.model })) });
        return;
      }
      const delta = params.delta ?? params.text ?? message.delta;
      if (/(delta|chunk|token|output_text)/i.test(method) && typeof delta === 'string') {
        emit('delta', { text: delta });
        return;
      }
      if (method === 'turn/completed' || method === 'turn/done' || method === 'agent/turnCompleted') {
        emit('done', { text: typeof params.text === 'string' ? params.text : '', usage: params.usage || null, sessionId: params.threadId || params.sessionId });
        return;
      }
      if (typeof message.type === 'string') {
        if (message.type === 'delta' && typeof message.text === 'string') emit('delta', { text: message.text });
        else if (message.type === 'message' && typeof message.text === 'string') emit('message', { text: message.text });
        else if (message.type === 'done') emit('done', { text: message.text || '', usage: message.usage || null });
        else if (message.type === 'session' && message.sessionId) emit('session', { sessionId: message.sessionId });
      }
    }
  };
}

// ACP（Agent Client Protocol）最小客户端：OpenCode / Copilot CLI 共用，JSON-RPC over stdio。
function createAcpDriver(entry, emit) {
  let nextId = 1;
  let ready = false;
  let acpSessionId = entry.sessionId && !entry.sessionId.startsWith('draft-') ? entry.sessionId : '';
  const queued = [];
  const write = payload => { if (entry.child?.stdin?.writable) entry.child.stdin.write(`${JSON.stringify(payload)}\n`); };
  const request = (method, params) => { const id = nextId++; write({ jsonrpc: '2.0', id, method, params }); return id; };
  const flush = () => {
    while (ready && acpSessionId && queued.length) {
      const text = queued.shift();
      request('session/prompt', { sessionId: acpSessionId, prompt: [{ type: 'text', text }] });
    }
  };
  return {
    onSpawn() {
      request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } } });
    },
    send(text) {
      if (ready && acpSessionId) request('session/prompt', { sessionId: acpSessionId, prompt: [{ type: 'text', text }] });
      else queued.push(text);
    },
    setModel(model) {
      if (!acpSessionId) return;
      request('session/set_config_option', { sessionId: acpSessionId, configId: 'model', value: model });
    },
    onLine(line) {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (!message || typeof message !== 'object') return;
      if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
        if (message.error) { emit('error', { message: String(message.error.message || 'ACP 返回错误') }); return; }
        const result = message.result || {};
        if (!ready) {
          ready = true;
          request('session/new', { cwd: entry.projectPath || process.cwd(), mcpServers: [] });
          return;
        }
        if (result.sessionId && !acpSessionId) {
          acpSessionId = result.sessionId;
          emit('session', { sessionId: acpSessionId, model: result.models?.currentModelId });
          flush();
          return;
        }
        if (result.stopReason || result.stop_reason || result.content) {
          emit('done', { text: typeof result.text === 'string' ? result.text : '', usage: result.usage || null, sessionId: acpSessionId });
          return;
        }
        if (Array.isArray(result.models?.availableModels)) {
          emit('models', { models: result.models.availableModels.map(item => ({ id: item.modelId || item.id, label: item.name || item.modelId || item.id })) });
        }
        return;
      }
      if (message.method === 'session/update' && message.params) {
        const update = message.params.update || message.params;
        const kind = update.sessionUpdate || update.type || '';
        if (/agent_message_chunk/i.test(kind) && update.content?.text) emit('delta', { text: update.content.text });
        else if (/agent_thought_chunk/i.test(kind) && update.content?.text) emit('delta', { text: update.content.text, thinking: true });
        else if (/tool_call/i.test(kind)) emit('tool', { title: update.title || update.toolCall?.title || '', status: update.status || '' });
        return;
      }
      if (message.method === 'session/request_permission' && message.id !== undefined) {
        // 保守默认：只读会话一律拒绝写权限请求，并告诉前端发生了什么。
        write({ jsonrpc: '2.0', id: message.id, result: { outcome: { outcome: 'cancelled' } } });
        emit('permission', { message: '外部 Agent 请求额外权限，已默认拒绝；如需写入请显式切换到 edit 档并重新发起。' });
        return;
      }
      if (message.method === 'fs/write_text_file' || message.method === 'fs/read_text_file') {
        if (message.id !== undefined) write({ jsonrpc: '2.0', id: message.id, error: { code: -32000, message: '外部会话只读，文件访问由该 CLI 自身完成' } });
      }
    }
  };
}

export function createDriver(entry, spec, emit) {
  const safeEmit = (type, payload = {}) => { try { emit(type, payload); } catch { /* 事件监听失败不影响协议读取 */ } };
  if (spec.protocol === 'claude') return createClaudeDriver(entry, safeEmit);
  if (spec.protocol === 'codex') return createCodexDriver(entry, safeEmit);
  return createAcpDriver(entry, safeEmit);
}
