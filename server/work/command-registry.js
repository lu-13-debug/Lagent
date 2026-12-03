import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { createMcpClient } from './mcp-client.js';

// 斜杠命令注册表：把内置命令、技能、插件命令、MCP prompts 与项目命令合并成一份菜单。
// 菜单请求只读缓存；MCP prompts 在后台刷新，避免为了一个 `/` 去启子进程。

const MCP_TTL_MS = 30_000;
const MCP_CONNECT_TIMEOUT_MS = 8_000;
const MAX_PROMPT_TEXT = 12_000;
const MAX_COMMAND_FILE_BYTES = 64 * 1024;
const SAFE_COMMAND_NAME = /^[\p{L}\p{N}][\p{L}\p{N}_.-]*$/u;

export const BUILTIN_COMMANDS = Object.freeze([
  { id: 'builtin:new', command: '/new', title: '新建任务', description: '清空输入，回到新任务', kind: 'builtin', action: 'new' },
  { id: 'builtin:stop', command: '/stop', title: '停止本轮', description: '停止当前正在执行的任务', kind: 'builtin', action: 'stop' },
  { id: 'builtin:model', command: '/model', title: '切换模型', description: '把焦点移到本次对话的模型选择', kind: 'builtin', action: 'model' },
  { id: 'builtin:permission', command: '/permission', title: '切换权限', description: '在只读 / 工作区 / 完全访问之间切换', kind: 'builtin', action: 'permission' },
  { id: 'builtin:compact', command: '/compact', title: '压缩上下文', description: '填入一段让 Lagent 归纳上下文的指令', kind: 'builtin', action: 'compact' },
  { id: 'builtin:review', command: '/review', title: '查看本轮改动', description: '打开本轮改动与批注面板', kind: 'builtin', action: 'review' }
]);

const commandOf = name => {
  const value = String(name || '').trim().replace(/^\/+/, '');
  return value ? `/${value}` : '';
};

const item = (row = {}) => ({
  id: String(row.id || row.command || '').slice(0, 160),
  command: commandOf(row.command || row.name),
  title: String(row.title || row.name || '').slice(0, 120),
  description: String(row.description || '').slice(0, 240),
  kind: row.kind || 'builtin',
  ...(row.action ? { action: row.action } : {}),
  ...(row.body ? { body: String(row.body) } : {}),
  ...(row.argsHint ? { argsHint: String(row.argsHint).slice(0, 160) } : {}),
  ...(row.permissions && typeof row.permissions === 'object' ? { permissions: row.permissions } : {}),
  ...(row.risk ? { risk: row.risk } : {}),
  ...(row.serverId ? { serverId: String(row.serverId).slice(0, 80) } : {}),
  ...(row.prompt ? { prompt: String(row.prompt).slice(0, 120) } : {}),
  ...(Array.isArray(row.arguments) ? { arguments: row.arguments } : {}),
  ...(row.source ? { source: String(row.source).slice(0, 40) } : {})
});

const dedupe = items => {
  const seen = new Set();
  const result = [];
  for (const entry of items) {
    if (!entry.command || seen.has(entry.command)) continue;
    seen.add(entry.command);
    result.push(entry);
  }
  return result;
};

const descriptionOf = text => {
  const line = String(text || '').split(/\r?\n/).map(value => value.trim())
    .find(value => value && !value.startsWith('#') && !value.startsWith('---') && !value.startsWith('```'));
  return line ? line.replace(/^[-*]\s+/, '').slice(0, 160) : '';
};

// 技能声明的权限与本次会话权限不匹配时，给出可以直接展示给用户的拒绝原因。
export function skillPermissionError(skill, permission) {
  const permissions = skill?.permissions && typeof skill.permissions === 'object' ? skill.permissions : {};
  const has = key => Array.isArray(permissions[key]) && permissions[key].length > 0;
  if (has('files') && permission === 'read') {
    return { status: 403, code: 'SKILL_PERMISSION_DENIED', message: '这个技能需要写文件，请把工作权限切到「工作区」或「完全访问」后再试。' };
  }
  if ((has('exec') || has('network') || has('secrets')) && permission !== 'full') {
    return { status: 403, code: 'SKILL_PERMISSION_DENIED', message: '这个技能会执行命令或访问网络/凭据，请把工作权限切到「完全访问」后再试。' };
  }
  return null;
}

// 只读取 <project>/.lagent/commands/*.md；realpath 必须留在项目内，软链接与越界文件直接忽略。
export function readProjectCommands(projectDir, { maxBytes = MAX_COMMAND_FILE_BYTES } = {}) {
  if (typeof projectDir !== 'string' || !projectDir.trim()) return [];
  let projectRoot;
  let commandRoot;
  try {
    projectRoot = realpathSync(projectDir);
    commandRoot = realpathSync(path.join(projectRoot, '.lagent', 'commands'));
    if (commandRoot !== projectRoot && !commandRoot.startsWith(projectRoot + path.sep)) return [];
  } catch {
    return [];
  }
  let entries;
  try { entries = readdirSync(commandRoot, { withFileTypes: true }); } catch { return []; }
  const rows = [];
  for (const entry of entries) {
    if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
    const name = entry.name.replace(/\.md$/i, '').trim();
    if (!SAFE_COMMAND_NAME.test(name)) continue;
    let file;
    let stat;
    try {
      file = realpathSync(path.join(commandRoot, entry.name));
      if (!file.startsWith(commandRoot + path.sep)) continue;
      stat = statSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.size > maxBytes) continue;
    let body;
    try { body = readFileSync(file, 'utf8'); } catch { continue; }
    rows.push({ name, description: descriptionOf(body), body, file });
  }
  return rows.sort((left, right) => left.name.localeCompare(right.name));
}

export function createCommandRegistry({
  listSkills = () => [],
  listPluginCommands = () => [],
  listMcpServers = () => [],
  readProjectCommandFiles = () => [],
  createMcpClientImpl = createMcpClient,
  now = () => Date.now()
} = {}) {
  let promptCache = [];
  let promptCacheAt = 0;
  let promptCacheLoaded = false;
  let promptError = '';
  let refreshing = null;

  function promptRows() {
    return promptCache.map((row, index) => item({
      id: `mcp:${row.serverId}:${row.name}:${index}`,
      command: row.command,
      title: row.name,
      description: row.description,
      kind: 'mcp',
      serverId: row.serverId,
      prompt: row.name,
      arguments: row.arguments,
      source: row.serverName || row.serverId
    }));
  }

  function mcpState() {
    // stale 就是「需要后台补一次」：首次没加载、或缓存超过 30 秒；旧列表继续先给用户看。
    const stale = !promptCacheLoaded || now() - promptCacheAt > MCP_TTL_MS;
    return { items: promptRows(), pending: stale, error: promptError };
  }

  async function refreshMcp() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const servers = (listMcpServers() || []).filter(server => server && server.enabled !== false && typeof server.id === 'string' && server.id.trim());
      const next = [];
      const errors = [];
      for (const server of servers) {
        let client = null;
        try {
          client = createMcpClientImpl({
            ...server,
            id: server.id,
            name: server.name || server.id,
            timeoutMs: MCP_CONNECT_TIMEOUT_MS,
            toolTimeoutMs: MCP_CONNECT_TIMEOUT_MS
          });
          const init = await client.initialize();
          if (!init?.capabilities?.prompts) continue;
          const prompts = await client.listPrompts();
          const used = new Set();
          for (const prompt of prompts) {
            const raw = String(prompt?.name || '').trim();
            if (!raw) continue;
            let name = raw.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '') || 'prompt';
            let command = `/${name}`;
            for (let suffix = 2; used.has(command) && suffix < 20; suffix += 1) command = `/${name}-${suffix}`;
            used.add(command);
            next.push({
              serverId: server.id,
              serverName: server.name || server.id,
              name: raw,
              command,
              description: String(prompt?.description || '').slice(0, 240),
              arguments: Array.isArray(prompt?.arguments)
                ? prompt.arguments.slice(0, 12).map(arg => ({
                    name: String(arg?.name || '').slice(0, 80),
                    description: String(arg?.description || '').slice(0, 160),
                    required: arg?.required === true
                  })).filter(arg => arg.name)
                : []
            });
          }
        } catch (failure) {
          errors.push(`${server.name || server.id}：${String(failure?.message || failure).slice(0, 120)}`);
        } finally {
          try { await client?.close(); } catch { /* 子进程已退出。 */ }
        }
      }
      promptCache = next;
      promptCacheAt = now();
      promptCacheLoaded = true;
      promptError = errors.join('；');
      return next;
    })().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function getPrompt(serverId, promptName, args = {}) {
    const server = (listMcpServers() || []).find(row => row && row.id === serverId && row.enabled !== false);
    if (!server) throw Object.assign(new Error('这个连接没有配置或已停用'), { status: 404, code: 'MCP_SERVER_NOT_FOUND' });
    const name = String(promptName || '').trim();
    if (!name || name.length > 120) throw Object.assign(new Error('连接提示名称无效'), { status: 400, code: 'MCP_PROMPT_INVALID' });
    const client = createMcpClientImpl({
      ...server,
      id: server.id,
      name: server.name || server.id,
      timeoutMs: MCP_CONNECT_TIMEOUT_MS,
      toolTimeoutMs: MCP_CONNECT_TIMEOUT_MS
    });
    try {
      await client.initialize();
      const result = await client.getPrompt(name, args && typeof args === 'object' && !Array.isArray(args) ? args : {});
      const text = String(result?.content || '').trim().slice(0, MAX_PROMPT_TEXT);
      if (!text) throw Object.assign(new Error('这个连接提示没有可发送的文本'), { status: 502, code: 'MCP_PROMPT_EMPTY' });
      return { serverId: server.id, serverName: server.name || server.id, name, content: text };
    } finally {
      try { await client.close(); } catch { /* 已关闭。 */ }
    }
  }

  function groups(projectId = '') {
    const builtin = { id: 'builtin', label: '命令', items: BUILTIN_COMMANDS.map(item) };
    const skills = {
      id: 'skills',
      label: '技能',
      items: dedupe((listSkills(projectId) || []).map(skill => item({
        id: `skill:${skill.name}`,
        command: skill.name,
        title: skill.name,
        description: skill.description,
        kind: 'skill',
        permissions: skill.permissions,
        risk: skill.risk,
        argsHint: skill.argsHint || '可补充具体要求',
        source: skill.scope === 'project' ? '项目技能' : '技能'
      })))
    };
    const plugins = {
      id: 'plugins',
      label: '插件',
      items: dedupe((listPluginCommands(projectId) || []).map(command => item({
        id: `plugin:${command.id || command.name}`,
        command: command.name,
        title: command.name,
        description: command.description,
        body: command.body,
        kind: 'plugin',
        source: command.pluginName || '插件'
      })))
    };
    const mcp = { id: 'mcp', label: '连接', items: dedupe(mcpState().items) };
    const project = {
      id: 'project',
      label: '项目命令',
      items: dedupe((readProjectCommandFiles(projectId) || []).map(command => item({
        id: `project:${command.name}`,
        command: command.name,
        title: command.name,
        description: command.description,
        body: command.body,
        kind: 'project',
        source: '项目'
      })))
    };
    // 同名命令只保留优先级最高的一项：内置 > 技能 > 插件 > 连接提示 > 项目命令。
    const order = [builtin, skills, plugins, mcp, project];
    const seen = new Set();
    for (const group of order) {
      group.items = group.items.filter(entry => {
        if (!entry.command || seen.has(entry.command)) return false;
        seen.add(entry.command);
        return true;
      });
    }
    return order.filter(group => group.items.length || group.id === 'builtin');
  }

  return {
    groups,
    refreshMcp,
    getPrompt,
    mcpState: () => mcpState(),
    promptRows: () => promptRows()
  };
}
