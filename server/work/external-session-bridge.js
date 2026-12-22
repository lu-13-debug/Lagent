// 云端外部会话桥接：本机节点主动上报会话摘要（只读），页面列表与进度直接读内存快照；
// 会话正文按需从节点读取，不落云端存储。节点离线时保留最后一次摘要，避免列表突然清空。
const MAX_SESSIONS = 600;
const MAX_MESSAGES = 200;

const clip = (value, max) => typeof value === 'string' ? value.slice(0, max) : '';
const count = value => Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : 0;

function cleanSession(input) {
  if (!input || typeof input !== 'object') return null;
  const id = clip(input.id, 160);
  if (!id) return null;
  const tokens = input.tokens && typeof input.tokens === 'object' ? input.tokens : {};
  const capabilities = input.capabilities && typeof input.capabilities === 'object' ? input.capabilities : {};
  const progress = input.progress && typeof input.progress === 'object' ? input.progress : {};
  const status = ['running', 'idle', 'ended'].includes(input.status) ? input.status : 'ended';
  const phase = ['thinking', 'responding', 'running-command', 'idle', 'done'].includes(input.phase) ? input.phase : 'done';
  return {
    id,
    agentId: clip(input.agentId, 40),
    agentName: clip(input.agentName, 80),
    source: input.source === 'sqlite' ? 'sqlite' : 'jsonl',
    sourcePath: clip(input.sourcePath, 600),
    nativeId: clip(input.nativeId, 160),
    projectPath: clip(input.projectPath, 600),
    projectName: clip(input.projectName, 160),
    title: clip(input.title, 300) || '未命名会话',
    createdAt: clip(input.createdAt, 40),
    updatedAt: clip(input.updatedAt, 40),
    status,
    phase,
    model: clip(input.model, 120),
    messageCount: count(input.messageCount),
    lastMessagePreview: clip(input.lastMessagePreview, 400),
    tokens: {
      in: count(tokens.in),
      out: count(tokens.out),
      cacheRead: count(tokens.cacheRead),
      cacheWrite: count(tokens.cacheWrite),
      total: count(tokens.total)
    },
    capabilities: {
      messages: capabilities.messages !== false,
      resume: Boolean(capabilities.resume),
      modelSwitch: Boolean(capabilities.modelSwitch)
    },
    progress: {
      phase,
      lastActivityAt: clip(progress.lastActivityAt, 40) || clip(input.updatedAt, 40),
      signals: ['file-mtime']
    }
  };
}

function cleanMessage(input) {
  if (!input || typeof input !== 'object') return null;
  const role = ['user', 'assistant', 'tool'].includes(input.role) ? input.role : 'assistant';
  const kind = ['text', 'thinking', 'tool', 'result'].includes(input.kind) ? input.kind : 'text';
  return {
    role,
    kind,
    text: clip(typeof input.text === 'string' ? input.text : '', 8000),
    ...(input.toolName ? { toolName: clip(String(input.toolName), 80) } : {}),
    ...(input.ts ? { ts: clip(String(input.ts), 40) } : {})
  };
}

export function createExternalSessionBridge({ now = Date.now } = {}) {
  const states = new Map();
  const listeners = new Map();
  const listenersOf = userId => {
    if (!listeners.has(userId)) listeners.set(userId, new Set());
    return listeners.get(userId);
  };

  function push({ userId, nodeId, body } = {}) {
    if (typeof userId !== 'string' || !userId) return { accepted: 0 };
    const rows = (Array.isArray(body?.sessions) ? body.sessions.slice(0, MAX_SESSIONS) : []).map(cleanSession).filter(Boolean);
    const stamp = typeof body?.generatedAt === 'string' && Number.isFinite(Date.parse(body.generatedAt))
      ? new Date(Date.parse(body.generatedAt)).toISOString()
      : new Date(now()).toISOString();
    const state = { nodeId: typeof nodeId === 'string' ? nodeId : '', sessions: rows, generatedAt: stamp, receivedAt: now() };
    states.set(userId, state);
    const payload = { enabled: true, sessions: rows.map(item => ({ ...item })), total: rows.length, generatedAt: stamp };
    for (const listener of [...listenersOf(userId)]) { try { listener(payload); } catch { /* 单个订阅失败不影响上报 */ } }
    return { accepted: rows.length };
  }

  function serviceFor(userId, { requestMessages } = {}) {
    const view = () => states.get(userId) || null;
    const snapshot = () => {
      const state = view();
      return state ? state.sessions.map(item => ({ ...item })) : [];
    };
    const list = ({ agent = '', project = '', status = '', q = '', limit = 100, offset = 0 } = {}) => {
      const state = view();
      if (!state) return { enabled: false, sessions: [], total: 0, generatedAt: new Date(now()).toISOString() };
      const query = String(q || '').trim().toLowerCase();
      const projectFilter = String(project || '').trim().toLowerCase();
      const filtered = state.sessions.filter(session => {
        if (agent && session.agentId !== agent) return false;
        if (status && session.status !== status) return false;
        if (projectFilter && ![session.projectPath, session.projectName].some(value => String(value || '').toLowerCase().includes(projectFilter))) return false;
        if (!query) return true;
        return [session.title, session.projectPath, session.projectName, session.lastMessagePreview, session.agentName]
          .some(value => String(value || '').toLowerCase().includes(query));
      });
      const start = Math.max(0, Number(offset) || 0);
      const take = Math.min(200, Math.max(1, Number(limit) || 100));
      return {
        enabled: true,
        sessions: filtered.slice(start, start + take).map(item => ({ ...item })),
        total: filtered.length,
        generatedAt: state.generatedAt
      };
    };
    const get = id => {
      const state = view();
      if (!state) return null;
      const found = state.sessions.find(item => item.id === id);
      return found ? { ...found } : null;
    };
    const messages = async (id, { limit = 200 } = {}) => {
      const state = view();
      if (!state) return null;
      const session = state.sessions.find(item => item.id === id);
      if (!session) return null;
      if (typeof requestMessages !== 'function') return null;
      const take = Math.min(MAX_MESSAGES, Math.max(1, Number(limit) || 200));
      const result = await requestMessages({ nodeId: state.nodeId, id: session.id, limit: take, userId });
      if (!result || typeof result !== 'object') return null;
      const rows = (Array.isArray(result.messages) ? result.messages : []).map(cleanMessage).filter(Boolean);
      return {
        session: cleanSession(result.session) || session,
        messages: rows,
        total: count(result.total) || rows.length,
        truncated: Boolean(result.truncated)
      };
    };
    return {
      get enabled() { return Boolean(view()); },
      agents: {
        'claude-code': { label: 'Claude Code', resume: true },
        codex: { label: 'Codex', resume: true },
        opencode: { label: 'OpenCode', resume: true },
        'copilot-cli': { label: 'GitHub Copilot', resume: true }
      },
      list,
      get,
      snapshot,
      messages,
      scan() {
        const state = view();
        return { enabled: Boolean(state), sessions: snapshot(), scanned: { files: 0, agents: [] }, generatedAt: state?.generatedAt || new Date(now()).toISOString() };
      },
      subscribe(listener) {
        if (typeof listener !== 'function') return () => {};
        const set = listenersOf(userId);
        set.add(listener);
        return () => set.delete(listener);
      },
      clear() { /* 摘要由节点上报维护，节点离线时保留最后一次快照。 */ }
    };
  }

  return { push, serviceFor, stateOf: userId => states.get(userId) || null };
}
