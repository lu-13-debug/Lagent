// 项目与外部 Agent 会话的关联：按会话 cwd/git 根归并到 Lagent 项目，非 git 目录降级为目录键。
import { existsSync as fsExists } from 'node:fs';
import path from 'node:path';

export function normalizeProjectPath(value) {
  let raw = String(value || '').trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) raw = raw.slice(1, -1).trim();
  if (raw.startsWith('\\\\?\\')) raw = raw.slice(4);
  if (!raw) return '';
  const unc = /^(?:\\\\|\/\/)[^\\/]/.test(raw);
  raw = raw.replace(/\\/g, '/');
  raw = unc ? `//${raw.slice(2).replace(/\/{2,}/g, '/')}` : raw.replace(/\/{2,}/g, '/');
  if (/^[A-Za-z]:\//.test(raw)) raw = `${raw[0].toUpperCase()}${raw.slice(1)}`;
  if (raw.length > 1 && raw.endsWith('/') && !/^[A-Za-z]:\/$/.test(raw)) raw = raw.replace(/\/+$/, '');
  return raw;
}

export function isAbsoluteProjectPath(value) {
  const raw = String(value || '').trim();
  return path.win32.isAbsolute(raw) || path.posix.isAbsolute(raw);
}

// Windows 盘符与 UNC 路径大小写不敏感；POSIX 路径保留大小写。
export function projectPathKey(value) {
  const normalized = normalizeProjectPath(value);
  if (!normalized) return '';
  if (/^[A-Za-z]:\//.test(normalized) || normalized.startsWith('//')) return normalized.toLowerCase();
  return normalized;
}

export function projectNameOf(value) {
  const normalized = normalizeProjectPath(value);
  if (!normalized) return '';
  const parts = normalized.split('/').filter(Boolean);
  return parts[parts.length - 1] || normalized;
}

// 向上查找 .git（文件或目录都算，支持 worktree/submodule）；找不到返回 ''。
export function findGitRoot(dir, { exists = fsExists, maxDepth = 10 } = {}) {
  let current = normalizeProjectPath(dir);
  if (!current || !isAbsoluteProjectPath(current)) return '';
  for (let depth = 0; depth <= maxDepth; depth += 1) {
    if (exists(`${current}/.git`)) return current;
    if (/^[A-Za-z]:\/$/.test(current) || current === '/') break;
    const next = /^[A-Za-z]:\//.test(current)
      ? normalizeProjectPath(path.win32.dirname(current.replace(/\//g, '\\')))
      : normalizeProjectPath(path.posix.dirname(current));
    if (!next || next === current) break;
    current = next;
  }
  return '';
}

export function projectLinkKey(projectPath, { gitRoot = '', nodeId = '' } = {}) {
  const base = gitRoot || projectPath;
  const key = projectPathKey(base);
  if (!key) return '';
  return nodeId ? `node:${nodeId}:${key}` : key;
}

const emptyTokens = () => ({ in: 0, out: 0, cacheRead: 0, cacheWrite: 0, total: 0 });
const addTokenFields = (target, tokens) => {
  if (!tokens || typeof tokens !== 'object') return target;
  for (const key of ['in', 'out', 'cacheRead', 'cacheWrite', 'total']) {
    const value = Number(tokens[key]);
    if (Number.isFinite(value) && value > 0) target[key] += value;
  }
  return target;
};

function summarizeGroup(group, project) {
  const agents = new Map();
  const tokens = emptyTokens();
  let runningCount = 0;
  let lastActivityAt = '';
  let latestPreview = '';
  let latestTitle = '';
  const sessions = [];
  for (const session of group.sessions) {
    const agent = agents.get(session.agentId) || { agentId: session.agentId, agentName: session.agentName, count: 0, runningCount: 0, lastActivityAt: '', tokens: emptyTokens() };
    agent.count += 1;
    const running = session.status === 'running';
    if (running) { agent.runningCount += 1; runningCount += 1; }
    if (String(session.updatedAt || '') > agent.lastActivityAt) agent.lastActivityAt = String(session.updatedAt || '');
    addTokenFields(agent.tokens, session.tokens);
    agents.set(session.agentId, agent);
    addTokenFields(tokens, session.tokens);
    const stamp = String(session.updatedAt || '');
    if (stamp > lastActivityAt) {
      lastActivityAt = stamp;
      latestPreview = String(session.lastMessagePreview || '');
      latestTitle = String(session.title || '');
    }
    sessions.push({
      id: session.id, agentId: session.agentId, agentName: session.agentName, title: session.title,
      status: session.status, phase: session.phase, updatedAt: session.updatedAt, createdAt: session.createdAt,
      messageCount: session.messageCount || 0, tokens: session.tokens || emptyTokens(),
      lastMessagePreview: session.lastMessagePreview || '', explicit: session.explicit === true
    });
  }
  sessions.sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')));
  return {
    key: group.key,
    projectId: project?.id || null,
    name: project?.name || projectNameOf(group.path) || '未知项目',
    path: project?.path || group.path,
    gitRoot: group.gitRoot || '',
    isGit: Boolean(group.gitRoot),
    remote: Boolean(group.nodeId),
    nodeId: group.nodeId || '',
    sessionCount: sessions.length,
    runningCount,
    lastActivityAt,
    latestTitle,
    latestPreview,
    tokens,
    agents: [...agents.values()].sort((left, right) => String(right.lastActivityAt || '').localeCompare(String(left.lastActivityAt || ''))),
    sessions
  };
}

// sessions 来自外部会话服务；links 是用户手动挂接/解除的覆盖记录（id=sessionId, projectId, linked）。
export function buildProjectLinks({ projects = [], sessions = [], links = [], gitRootOf = findGitRoot } = {}) {
  const projectRoots = new Map();
  const registerProjectKey = (key, project) => { if (key && !projectRoots.has(key)) projectRoots.set(key, project); };
  for (const project of projects) {
    if (!project?.id) continue;
    const nodePrefix = project.nodeId ? `node:${project.nodeId}:` : '';
    const pathKey = projectPathKey(project.path);
    if (pathKey) registerProjectKey(`${nodePrefix}${pathKey}`, project);
    if (!project.nodeId && !project.remote) {
      const root = gitRootOf(project.path);
      const rootKey = root ? projectPathKey(root) : '';
      if (rootKey) registerProjectKey(rootKey, project);
    }
  }
  const overrideBySession = new Map();
  for (const link of links) {
    if (link?.id && typeof link.linked === 'boolean') overrideBySession.set(link.id, link);
  }
  const projectById = new Map(projects.filter(project => project?.id).map(project => [project.id, project]));
  const groups = new Map();
  for (const session of sessions) {
    const override = overrideBySession.get(session.id);
    if (override && override.linked === false) continue;
    const pathKey = projectPathKey(session.projectPath);
    if (!pathKey) continue;
    const remote = session.nodeId ? String(session.nodeId) : '';
    const gitRoot = !remote && isAbsoluteProjectPath(session.projectPath) ? (gitRootOf(session.projectPath) || '') : '';
    const rootKey = gitRoot ? projectPathKey(gitRoot) : '';
    const lookupKey = remote ? `node:${remote}:${pathKey}` : pathKey;
    const lookupRootKey = remote ? `node:${remote}:${rootKey}` : rootKey;
    let project = null;
    if (override?.linked && projectById.has(override.projectId)) project = projectById.get(override.projectId);
    else if (override?.linked) project = null;
    if (!project) project = (lookupRootKey && projectRoots.get(lookupRootKey)) || projectRoots.get(lookupKey) || null;
    const groupKey = project ? `project:${project.id}` : `external:${remote ? `node:${remote}:` : ''}${rootKey || pathKey}`;
    let group = groups.get(groupKey);
    if (!group) {
      group = {
        key: groupKey, projectId: project?.id || null, path: project?.path || session.projectPath || '',
        gitRoot, nodeId: remote, sessions: []
      };
      groups.set(groupKey, group);
    }
    if (override?.linked && session) group.sessions.push({ ...session, explicit: true });
    else group.sessions.push(session);
  }
  const result = [...groups.values()].map(group => summarizeGroup(group, group.projectId ? projectById.get(group.projectId) : null))
    .sort((left, right) => String(right.lastActivityAt || '').localeCompare(String(left.lastActivityAt || '')));
  const byProject = {};
  for (const group of result) if (group.projectId) byProject[group.projectId] = group;
  return { groups: result, byProject };
}
