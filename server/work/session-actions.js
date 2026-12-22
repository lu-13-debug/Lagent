// 外部会话与项目视图的补充操作（WP5/WP6 遗留）：归档、打开所在目录/终端、新建任务并引用。
// 默认关闭（LAGENT_SESSION_ACTIONS=1）；关闭时列表行为与原外部会话接口完全一致。
// 打开目录/终端只解析并返回本机路径，由桌面端在本机执行；云端/无权限成员拿不到路径。
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { findGitRoot, isAbsoluteProjectPath, projectPathKey } from './project-links.js';
import { wrapUntrusted } from './untrusted.js';
import { SELECTABLE_EXECUTORS, PROJECT_SETTINGS_DEFAULTS, PROJECT_SETTINGS_SCHEMA, createProjectSessionSettings } from './project-session-settings.js';

export const SESSION_ACTIONS_FLAG = 'LAGENT_SESSION_ACTIONS';
const SESSION_ACTIONS_SCHEMA = 'lagent.session-actions/1';
const ARCHIVE_KIND = 'external-session-archive';
export const TASK_REF_KIND = 'external-session-task-ref';
export const HANDOFF_KIND = 'external-session-handoff';
const NEW_TASK_DEFAULT_TEXT = '基于引用的外部会话继续处理，先给出计划，等待我确认后再执行。';
const MAX_REFERENCE_BODY = 1200;

export const sessionActionsEnabled = environment => String(environment?.[SESSION_ACTIONS_FLAG] ?? '').trim() === '1';

const fail = (message, status = 400, code = 'SESSION_ACTIONS_ERROR') => Object.assign(new Error(message), { status, code });
const iso = now => new Date(now()).toISOString();
const clip = (value, max) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

function archiveModeOf(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'only') return 'only';
  if (raw === 'all' || raw === 'include' || raw === '1' || raw === 'true') return 'all';
  return 'exclude';
}

export function buildSessionReference(session, messages = []) {
  const lines = [
    `Agent：${session.agentName || session.agentId || '未知'}`,
    `标题：${clip(session.title, 120) || '未命名会话'}`,
    `会话 ID：${session.id}`,
    `状态：${session.status}${session.phase ? `（${session.phase}）` : ''}`,
    `更新时间：${session.updatedAt || '未知'}`,
  ];
  const preview = clip(session.lastMessagePreview, 200);
  if (preview) lines.push(`最近摘要：${preview}`);
  const rows = Array.isArray(messages) ? messages.slice(-4) : [];
  if (rows.length) {
    lines.push('最近消息：');
    for (const message of rows) {
      const role = message.role === 'user' ? '用户' : message.role === 'assistant' ? '助手' : '工具';
      const kind = message.kind && message.kind !== 'text' ? `/${message.kind}` : '';
      lines.push(`- ${role}${kind}：${clip(message.text, 220)}`);
    }
  }
  return wrapUntrusted(lines.join('\n').slice(0, MAX_REFERENCE_BODY), { source: '外部 Agent 会话' });
}

function buildHandoffSummary(session, messages = []) {
  const source = clip(session.agentName || session.agentId || '外部 Agent', 60);
  const reference = buildSessionReference(session, messages);
  return `以下是从 ${source} 会话转交的上下文摘要：\n\n${reference}`.slice(0, 3000);
}

export function createSessionActions({
  store, externalSessions = null, engine = null, projectSettings = null,
  environment = process.env, enabled, now = Date.now, allowLocalOpen = false,
  isDirectory = value => { try { return statSync(value).isDirectory(); } catch { return false; } }
} = {}) {
  if (!store) throw new TypeError('会话操作服务需要存储');
  const on = enabled === undefined ? sessionActionsEnabled(environment) : Boolean(enabled);
  const settings = projectSettings || createProjectSessionSettings({ store, environment, enabled: on, now });
  const localOpen = allowLocalOpen === true;

  function requireEnabled() {
    if (!on) throw fail('会话操作与项目设置未开启：请在服务端设置 LAGENT_SESSION_ACTIONS=1 后重启', 403, 'SESSION_ACTIONS_DISABLED');
  }

  function archiveRows() {
    return store.list(ARCHIVE_KIND).filter(row => row && typeof row.sessionId === 'string');
  }
  function archivedSet() {
    return new Set(archiveRows().map(row => row.sessionId));
  }

  function requireSession(sessionId) {
    const id = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!id) throw fail('缺少会话 id', 400, 'SESSION_ID_REQUIRED');
    if (!externalSessions || externalSessions.enabled === false) throw fail('外部会话未开启：请在服务端设置 LAGENT_EXTERNAL_SESSIONS=1 后重启', 409, 'EXTERNAL_SESSIONS_DISABLED');
    const session = externalSessions.get(id);
    if (!session) throw fail('外部会话不存在或已被移出索引', 404, 'EXTERNAL_SESSION_NOT_FOUND');
    return session;
  }

  function requireProject(projectId) {
    if (!engine || typeof engine.getProject !== 'function') throw fail('项目服务暂不可用', 503, 'PROJECTS_UNAVAILABLE');
    const project = engine.getProject(projectId);
    if (!project) throw fail('项目不存在', 404, 'PROJECT_NOT_FOUND');
    return project;
  }

  function status() {
    return {
      enabled: on,
      flag: SESSION_ACTIONS_FLAG,
      schema: SESSION_ACTIONS_SCHEMA,
      archiveCount: archiveRows().length,
      taskRefCount: store.list(TASK_REF_KIND).length,
      handoffCount: store.list(HANDOFF_KIND).length,
      handoffTargets: [...SELECTABLE_EXECUTORS],
      localOpenAvailable: localOpen,
      projectSettingsEnabled: Boolean(settings.enabled),
      defaults: {
        rulesSyncEnabled: PROJECT_SETTINGS_DEFAULTS.rulesSyncEnabled,
        defaultExecutorId: PROJECT_SETTINGS_DEFAULTS.defaultExecutorId,
        archivedFilter: 'exclude'
      }
    };
  }

  function archive(input = {}) {
    requireEnabled();
    const session = requireSession(input.sessionId || input.id);
    const archived = input.archived !== false;
    const existing = store.get(ARCHIVE_KIND, session.id);
    if (archived) {
      const row = { id: session.id, sessionId: session.id, archivedAt: existing?.archivedAt || iso(now), updatedAt: iso(now) };
      store.put(ARCHIVE_KIND, row);
      return { sessionId: session.id, archived: true, archivedAt: row.archivedAt };
    }
    if (existing) store.delete(ARCHIVE_KIND, session.id);
    return { sessionId: session.id, archived: false, archivedAt: null };
  }

  function isArchived(sessionId) {
    if (!on || typeof sessionId !== 'string' || !sessionId.trim()) return false;
    return archivedSet().has(sessionId.trim());
  }

  // 外部会话列表：开启后附加 archived 字段并按归档筛选；关闭时原样透传。
  function listSessions(params = {}) {
    if (!on || !externalSessions) return externalSessions.list(params);
    const probe = externalSessions.list({ limit: 1 });
    if (!probe.enabled) return externalSessions.list(params);
    const mode = archiveModeOf(params.archived);
    const archived = archivedSet();
    const all = typeof externalSessions.snapshot === 'function'
      ? externalSessions.snapshot()
      : externalSessions.list({ limit: 200, offset: 0 }).sessions;
    const query = String(params.q || '').trim().toLowerCase();
    const projectFilter = String(params.project || '').trim().toLowerCase();
    const annotated = all.map(session => ({ ...session, archived: archived.has(session.id) }));
    const filtered = annotated.filter(session => {
      if (mode === 'exclude' && session.archived) return false;
      if (mode === 'only' && !session.archived) return false;
      if (params.agent && session.agentId !== params.agent) return false;
      if (params.status && session.status !== params.status) return false;
      if (projectFilter && ![session.projectPath, session.projectName].some(value => String(value || '').toLowerCase().includes(projectFilter))) return false;
      if (!query) return true;
      return [session.title, session.projectPath, session.projectName, session.lastMessagePreview, session.agentName]
        .some(value => String(value || '').toLowerCase().includes(query));
    });
    const start = Math.max(0, Number(params.offset) || 0);
    const take = Math.min(200, Math.max(1, Number(params.limit) || 100));
    return {
      enabled: true,
      sessions: filtered.slice(start, start + take),
      total: filtered.length,
      archivedTotal: annotated.filter(session => session.archived).length,
      archiveFilter: mode,
      generatedAt: iso(now)
    };
  }

  function openLocation(input = {}) {
    requireEnabled();
    if (!localOpen) throw fail('仅本机模式可以打开目录或终端；云端不会返回本机路径', 403, 'LOCAL_OPEN_UNAVAILABLE');
    const target = input.target === 'terminal' ? 'terminal' : 'directory';
    const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : '';
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
    let rawPath = '';
    let resolvedSessionId = null;
    let resolvedProjectId = null;
    if (sessionId) {
      const session = requireSession(sessionId);
      if (session.nodeId) throw fail('远程节点上的会话只能在对应电脑上打开目录', 409, 'REMOTE_SESSION_LOCAL_ONLY');
      rawPath = session.projectPath;
      resolvedSessionId = session.id;
    } else if (projectId) {
      const project = requireProject(projectId);
      if (project.remote || project.nodeId) throw fail('远程节点上的项目只能在对应电脑上打开目录或终端', 409, 'REMOTE_PROJECT_LOCAL_ONLY');
      rawPath = project.path;
      resolvedProjectId = project.id;
    } else {
      throw fail('请选择要打开的项目或外部会话', 400, 'LOCATION_TARGET_REQUIRED');
    }
    const location = String(rawPath || '').trim();
    if (!location || !isAbsoluteProjectPath(location)) throw fail('这个项目或会话没有可打开的本地目录', 409, 'LOCATION_UNAVAILABLE');
    if (!isDirectory(location)) throw fail('目录不存在或已被移动', 404, 'LOCATION_NOT_FOUND');
    return {
      enabled: true,
      schema: SESSION_ACTIONS_SCHEMA,
      action: target === 'terminal' ? 'open-terminal' : 'open-location',
      target,
      path: location,
      projectId: resolvedProjectId,
      sessionId: resolvedSessionId,
      remote: false,
      desktopRecommended: true,
      note: '由桌面客户端在本机打开；浏览器模式请复制路径后手动打开'
    };
  }

  function findProjectForSession(session) {
    if (!engine || typeof engine.listProjects !== 'function') return null;
    const projects = engine.listProjects().filter(project => project && !project.remote && !project.nodeId);
    const pathKey = projectPathKey(session.projectPath);
    if (!pathKey) return null;
    const direct = projects.find(project => projectPathKey(project.path) === pathKey);
    if (direct) return direct;
    if (!isAbsoluteProjectPath(session.projectPath)) return null;
    const root = findGitRoot(session.projectPath);
    const rootKey = root ? projectPathKey(root) : '';
    if (!rootKey) return null;
    return projects.find(project => projectPathKey(project.path) === rootKey || projectPathKey(findGitRoot(project.path)) === rootKey) || null;
  }

  function createTask(input = {}) {
    requireEnabled();
    const session = requireSession(input.sessionId || input.id);
    const explicitProject = typeof input.projectId === 'string' && input.projectId.trim() ? requireProject(input.projectId.trim()) : null;
    const project = explicitProject || findProjectForSession(session);
    if (!project) throw fail('请先把该会话所在目录纳入 Lagent 项目，再新建任务引用它', 409, 'PROJECT_REQUIRED');
    if (project.remote || project.nodeId) throw fail('远程节点上的项目请在对应电脑的 Lagent 中新建任务', 409, 'REMOTE_PROJECT_LOCAL_ONLY');
    if (!engine || typeof engine.createProjectChat !== 'function' || typeof engine.projectChatMessages !== 'function') {
      throw fail('项目会话服务暂不可用，无法新建任务', 503, 'PROJECT_CHAT_UNAVAILABLE');
    }
    const rawExecutor = typeof input.executorId === 'string' && input.executorId.trim()
      ? input.executorId.trim()
      : (settings.defaultExecutorId(project.id) || 'model');
    if (!SELECTABLE_EXECUTORS.includes(rawExecutor)) throw fail(`不能使用「${rawExecutor}」执行这个任务`, 400, 'EXECUTOR_INVALID');
    const instruction = typeof input.text === 'string' && input.text.trim()
      ? input.text.trim().slice(0, 1000)
      : NEW_TASK_DEFAULT_TEXT;
    const title = (typeof input.title === 'string' && input.title.trim() ? input.title.trim() : `引用：${clip(session.title, 60) || '外部会话'}`).slice(0, 80);
    const detail = typeof externalSessions.messages === 'function' ? externalSessions.messages(session.id, { limit: 4 }) : null;
    const reference = buildSessionReference(session, detail?.messages || []);
    const text = `${instruction}\n\n${reference}`.slice(0, 3000);
    const clientRequestId = typeof input.clientRequestId === 'string' && input.clientRequestId.trim() ? input.clientRequestId.trim().slice(0, 120) : undefined;
    const created = engine.createProjectChat(project.id, { executorId: rawExecutor, title });
    const chat = created?.chat || created;
    if (!chat?.id) throw fail('新建项目对话失败', 500, 'PROJECT_CHAT_FAILED');
    let tickets;
    try {
      tickets = engine.projectChatMessages(chat.id, { text, autoRun: false, ...(clientRequestId ? { clientRequestId } : {}) });
    } catch (error) {
      try { engine.deleteProjectChat?.(chat.id); } catch { /* 回滚失败不掩盖原错误 */ }
      throw error;
    }
    const rows = Array.isArray(tickets) ? tickets : [];
    const taskRef = {
      id: randomUUID(), sessionId: session.id, projectId: project.id, chatId: chat.id,
      ticketId: rows[0]?.id || '', conversationId: rows[0]?.conversationId || null, createdAt: iso(now)
    };
    store.put(TASK_REF_KIND, taskRef);
    return {
      enabled: true,
      taskRef,
      chat,
      ticket: rows[0] || null,
      tickets: rows,
      conversationId: rows[0]?.conversationId || null,
      autoRun: false,
      note: '已新建引用该外部会话的任务；任务停在待确认状态，不会自动执行。'
    };
  }

  function handoff(input = {}) {
    requireEnabled();
    const session = requireSession(input.sessionId || input.id);
    const targetExecutorId = typeof input.targetExecutorId === 'string' && input.targetExecutorId.trim()
      ? input.targetExecutorId.trim()
      : (typeof input.executorId === 'string' && input.executorId.trim() ? input.executorId.trim() : '');
    if (!targetExecutorId) throw fail('请选择要转交到的目标 Agent', 400, 'HANDOFF_TARGET_REQUIRED');
    if (!SELECTABLE_EXECUTORS.includes(targetExecutorId)) throw fail(`不能转交给「${targetExecutorId}」`, 400, 'HANDOFF_TARGET_INVALID');
    const explicitProject = typeof input.projectId === 'string' && input.projectId.trim() ? requireProject(input.projectId.trim()) : null;
    const project = explicitProject || findProjectForSession(session);
    if (!project) throw fail('请先把该会话所在目录纳入 Lagent 项目，再转交给其他 Agent', 409, 'PROJECT_REQUIRED');
    if (project.remote || project.nodeId) throw fail('远程节点上的项目请在对应电脑的 Lagent 中转交会话', 409, 'REMOTE_PROJECT_LOCAL_ONLY');
    const detail = externalSessions && typeof externalSessions.messages === 'function' ? externalSessions.messages(session.id, { limit: 6 }) : null;
    const summary = buildHandoffSummary(session, detail?.messages || []);
    const title = (typeof input.title === 'string' && input.title.trim() ? input.title.trim() : `转交：${clip(session.title, 60) || '外部会话'}`).slice(0, 80);
    if (input.preview === true || input.confirm !== true) {
      return {
        enabled: true, preview: true, sessionId: session.id, sourceAgentId: session.agentId,
        targetExecutorId, project: { id: project.id, name: project.name, path: project.path },
        title, summary,
        note: '确认后会在目标 Agent 开新会话并写入这份摘要；原会话不会被删除。'
      };
    }
    if (!engine || typeof engine.createProjectChat !== 'function' || typeof engine.projectChatMessages !== 'function') {
      throw fail('项目会话服务暂不可用，无法转交会话', 503, 'PROJECT_CHAT_UNAVAILABLE');
    }
    const source = session.agentName || session.agentId || '外部 Agent';
    const initialMessage = `以下是从 ${source} 会话转交的上下文摘要，请在此基础上继续；先说明你的理解与计划，等待我确认后再执行。\n\n${summary}`;
    const created = engine.createProjectChat(project.id, { executorId: targetExecutorId, title });
    const chat = created?.chat || created;
    if (!chat?.id) throw fail('新建目标 Agent 会话失败', 500, 'PROJECT_CHAT_FAILED');
    const clientRequestId = typeof input.clientRequestId === 'string' && input.clientRequestId.trim() ? input.clientRequestId.trim().slice(0, 120) : undefined;
    let tickets;
    try {
      tickets = engine.projectChatMessages(chat.id, { text: initialMessage.slice(0, 3000), autoRun: false, ...(clientRequestId ? { clientRequestId } : {}) });
    } catch (error) {
      try { engine.deleteProjectChat?.(chat.id); } catch { /* 回滚失败不掩盖原错误，原会话始终保留 */ }
      throw error;
    }
    const rows = Array.isArray(tickets) ? tickets : [];
    const record = {
      id: randomUUID(), sessionId: session.id, targetExecutorId, projectId: project.id, chatId: chat.id,
      ticketId: rows[0]?.id || '', createdAt: iso(now)
    };
    store.put(HANDOFF_KIND, record);
    return {
      enabled: true, preview: false, handoff: record, chat,
      ticket: rows[0] || null, tickets: rows, conversationId: rows[0]?.conversationId || null,
      autoRun: false, summary,
      note: '已在目标 Agent 开新会话并写入摘要；原会话保持不变。'
    };
  }

  function projectSettingsFor(projectId, input) {
    const project = requireProject(projectId);
    if (project.remote || project.nodeId) throw fail('远程节点上的项目请在对应电脑的 Lagent 中查看和修改项目设置', 409, 'REMOTE_PROJECT_LOCAL_ONLY');
    const options = [...SELECTABLE_EXECUTORS];
    if (!on) {
      if (input !== undefined) requireEnabled();
      return {
        enabled: false, schema: PROJECT_SETTINGS_SCHEMA, projectId: project.id, remote: false,
        defaultExecutorId: '', rulesSyncEnabled: true, updatedAt: null,
        defaults: { ...PROJECT_SETTINGS_DEFAULTS }, options
      };
    }
    if (input !== undefined) {
      if (typeof settings.update !== 'function') throw fail('项目设置服务暂不可用', 503, 'PROJECT_SETTINGS_UNAVAILABLE');
      return { remote: false, options, ...settings.update(project.id, input) };
    }
    return { remote: false, options, ...settings.read(project.id) };
  }

  return {
    get enabled() { return on; },
    schema: SESSION_ACTIONS_SCHEMA,
    status,
    archive,
    isArchived,
    listSessions,
    openLocation,
    createTask,
    handoff,
    projectSettings: projectSettingsFor
  };
}
