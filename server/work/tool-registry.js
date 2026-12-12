import { createHash } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';

// 工具注册表：把「能派活的执行器、MCP 暴露的工具、已安装的技能、内置工具」
// 汇成一份统一清单。执行器注册表负责「怎么跑」，这里负责「有什么、能不能用」，
// 启停状态单独落库，不修改任何执行器本身。

const BUILTIN_TOOLS = Object.freeze([
  { id: 'builtin:terminal', name: '受控终端', source: 'builtin', risk: 'high', description: '在项目目录内执行白名单命令' },
  { id: 'builtin:window', name: '窗口 Agent', source: 'builtin', risk: 'high', description: '读取并操作本机窗口，发送文本与快捷键' },
  { id: 'builtin:browser', name: '网页读取', source: 'builtin', risk: 'low', description: '按 URL 抓取页面正文' },
  { id: 'builtin:github', name: '仓库检索', source: 'builtin', risk: 'medium', description: '读取 GitHub 仓库文件、提交与议题' }
]);

const SOURCES = ['builtin', 'executor', 'mcp', 'skill'];
export const TOOL_SOURCES = Object.freeze(SOURCES);
const RISKS = ['low', 'medium', 'high'];

const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const listOf = value => Array.isArray(value) ? value : [];
const riskOf = value => RISKS.includes(value) ? value : 'medium';
// 工具 id 含冒号且可能很长，Store 只接受 [A-Za-z0-9_-]{1,100}；用摘要做存储键，原 id 另存。
const stateId = id => createHash('sha1').update(id).digest('hex');

export function createToolRegistry({ store, listExecutors = () => [], listSkills = () => [], listMcpServers = () => [] } = {}) {
  if (!store?.list || !store?.put) throw new TypeError('工具注册表需要 Store');

  const states = () => new Map(listOf(store.list('tool-state')).map(row => [row.toolId || row.id, row]));

  function executorTools() {
    return listOf(listExecutors()).map(executor => ({
      id: `executor:${executor.id}`,
      name: executor.name || executor.id,
      source: 'executor',
      trust: 'local',
      risk: executor.kind === 'terminal' || executor.kind === 'window' ? 'high' : 'medium',
      description: `执行器 · ${executor.kind || 'agent'}${executor.available === false ? '（当前不可用）' : ''}`,
      available: executor.available !== false,
      detail: { kind: executor.kind || '', capabilities: listOf(executor.capabilities) }
    }));
  }

  function mcpTools() {
    return listOf(listMcpServers()).flatMap(server => {
      const serverName = text(server.name || server.id, 80);
      // 设为「禁用」时桥不会暴露任何工具，注册表也不该再列已停用的白名单。
      const mode = server.toolsMode || (listOf(server.tools).length ? 'list' : 'all');
      if (mode === 'none') return [];
      return listOf(server.tools).map(tool => {
        const name = text(typeof tool === 'string' ? tool : tool?.name, 120);
        if (!serverName || !name) return null;
        const description = text(typeof tool === 'string' ? '' : tool?.description, 240);
        // 第三方工具的可信度等于它能触达的权限；schema 哈希用于发现描述被悄悄替换。
        const schemaHash = tool?.parameters
          ? createHash('sha1').update(JSON.stringify(tool.parameters)).digest('hex').slice(0, 12)
          : '';
        return {
          id: `mcp:${serverName}:${name}`,
          name: `${serverName} · ${name}`,
          source: 'mcp',
          trust: 'third-party',
          risk: 'medium',
          description: description || `MCP 工具 · ${serverName}${server.enabled === false ? '（服务器已停用）' : ''}`,
          available: server.enabled !== false,
          detail: { server: serverName, ...(schemaHash ? { schemaHash } : {}) }
        };
      }).filter(Boolean);
    });
  }

  function skillTools() {
    return listOf(listSkills()).map(skill => {
      const id = text(skill.id || skill.name, 120);
      if (!id) return null;
      return {
        id: `skill:${id}`,
        name: skill.name || id,
        source: 'skill',
        trust: 'local',
        risk: 'medium',
        description: `技能 · ${text(skill.description, 160) || '按需加载的指令包'}`,
        available: skill.enabled !== false,
        detail: { enabled: skill.enabled !== false }
      };
    }).filter(Boolean);
  }

  function catalog() {
    const byId = new Map();
    for (const tool of [...BUILTIN_TOOLS, ...executorTools(), ...mcpTools(), ...skillTools()]) {
      if (!byId.has(tool.id)) byId.set(tool.id, tool);
    }
    return [...byId.values()];
  }

  // 最近 5000 条运行事件 → 工具/技能名 → 执行器调用次数。
  // tool.call 由模型工具循环记录，skill_invoked 由命令注册表记录；没有记录就是 0 次。
  function usageIndex() {
    const executorByTicket = new Map(listOf(store.list('ticket')).map(row => [row.id, row.executor]));
    const usage = new Map();
    const add = (key, executor, name) => {
      const value = text(key, 160);
      if (!value) return;
      if (!usage.has(value)) usage.set(value, new Map());
      const counts = usage.get(value);
      const by = text(executor, 80) || '未知';
      const row = counts.get(by) || { id: text(executor, 80), name: text(name, 80) || by, count: 0 };
      row.count += 1;
      counts.set(by, row);
    };
    let events = [];
    try { events = listOf(store.list('run-event')); } catch { return usage; }
    events.sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')));
    for (const event of events.slice(0, 5000)) {
      const payload = event?.payload && typeof event.payload === 'object' ? event.payload : {};
      const executor = executorByTicket.get(event?.ticketId) || '';
      if (event?.type === 'tool.call') add(payload.tool || payload.name, executor, payload.executorName);
      else if (event?.type === 'skill_invoked') add(payload.title || payload.command || payload.name || String(payload.id || '').replace(/^skill:/, ''), executor, payload.executorName);
    }
    return usage;
  }

  function usageFor(tool, usage) {
    const names = [tool.name, String(tool.id).replace(/^skill:/, '')];
    if (tool.source === 'mcp') {
      const server = text(tool.detail?.server, 80);
      if (server && tool.name.startsWith(`${server} · `)) names.push(tool.name.slice(server.length + 3));
    }
    const merged = new Map();
    for (const name of names) {
      for (const row of usage.get(name)?.values() || []) {
        const current = merged.get(row.id || row.name) || { ...row, count: 0 };
        current.count += row.count;
        merged.set(row.id || row.name, current);
      }
    }
    return [...merged.values()].sort((left, right) => right.count - left.count).slice(0, 5);
  }

  // 「哪些 Agent 能用」按能力标签判断：比逐个执行器写死名单更稳，新增执行器只要声明能力即可。
  function availableTo(tool, executors) {
    const capabilitiesOf = executor => listOf(executor.capabilities);
    let rows = [];
    if (tool.source === 'executor') {
      const id = tool.id.slice('executor:'.length);
      rows = executors.filter(executor => executor.id === id);
    } else if (tool.source === 'skill') {
      rows = executors.filter(executor => capabilitiesOf(executor).includes('tools') || capabilitiesOf(executor).includes('project-write'));
    } else if (tool.source === 'mcp') {
      rows = executors.filter(executor => capabilitiesOf(executor).includes('tools') || ['codex', 'claude-code'].includes(executor.kind));
    } else {
      const need = tool.id.split(':')[1] || '';
      rows = executors.filter(executor => capabilitiesOf(executor).includes(need) || capabilitiesOf(executor).includes('tools'));
    }
    return rows.slice(0, 8).map(executor => ({ id: executor.id, name: executor.name || executor.id }));
  }

  function list({ source = '', enabled } = {}) {
    const overrides = states();
    const usage = usageIndex();
    const executors = listOf(listExecutors());
    return catalog()
      .filter(tool => !source || tool.source === source)
      .map(tool => {
        const state = overrides.get(tool.id);
        const risk = riskOf(state?.risk || tool.risk);
        const currentHash = text(tool.detail?.schemaHash, 40);
        const approvedHash = text(state?.approvedSchemaHash, 40);
        const schemaChanged = Boolean(currentHash && approvedHash && currentHash !== approvedHash);
        const enabledNow = state ? state.enabled !== false : true;
        const approvalRequired = risk === 'high' || schemaChanged;
        return {
          ...tool,
          trust: tool.trust || 'local',
          enabled: enabledNow,
          risk,
          // 工具描述/参数被第三方改过时，启用状态仍保留，但必须重新确认才能继续当可信工具。
          schemaChanged,
          approvalRequired,
          lifecycle: !enabledNow ? 'disabled'
            : (schemaChanged || approvalRequired || tool.available === false) ? 'attention' : 'active',
          availableTo: availableTo(tool, executors),
          usedBy: usageFor(tool, usage)
        };
      })
      .filter(tool => enabled === undefined ? true : tool.enabled === Boolean(enabled));
  }

  function summary() {
    const tools = list();
    return {
      total: tools.length,
      enabled: tools.filter(tool => tool.enabled).length,
      bySource: Object.fromEntries(TOOL_SOURCES.map(source => [source, tools.filter(tool => tool.source === source).length])),
      byRisk: Object.fromEntries(RISKS.map(risk => [risk, tools.filter(tool => tool.risk === risk).length])),
      byLifecycle: {
        active: tools.filter(tool => tool.lifecycle === 'active').length,
        attention: tools.filter(tool => tool.lifecycle === 'attention').length,
        disabled: tools.filter(tool => tool.lifecycle === 'disabled').length
      },
      byTrust: {
        local: tools.filter(tool => tool.trust === 'local').length,
        'third-party': tools.filter(tool => tool.trust === 'third-party').length
      }
    };
  }

  function find(id) {
    const key = text(id, 200);
    const tool = list().find(item => item.id === key);
    if (!tool) {
      const error = new Error('工具不存在');
      error.status = 404;
      throw error;
    }
    return tool;
  }

  // 只允许改启停、风险级别与 schema 批准；工具本身来自执行器/MCP/技能，不在这里复制实现。
  function setState(id, { enabled, risk, approveSchema } = {}) {
    const tool = find(id);
    const previous = states().get(tool.id);
    const currentHash = text(tool.detail?.schemaHash, 40);
    const next = {
      id: stateId(tool.id),
      toolId: tool.id,
      enabled: typeof enabled === 'boolean' ? enabled : tool.enabled,
      risk: risk === undefined ? (previous?.risk || tool.risk) : riskOf(risk),
      ...(currentHash ? {
        approvedSchemaHash: approveSchema === true
          ? currentHash
          : (text(previous?.approvedSchemaHash, 40) || currentHash)
      } : {}),
      updatedAt: new Date().toISOString()
    };
    store.put('tool-state', next);
    return find(tool.id);
  }

  function removeState(id) {
    const tool = find(id);
    if (states().has(tool.id)) store.delete('tool-state', stateId(tool.id));
    return find(tool.id);
  }

  // 每个 MCP 工具 / 技能自带的最小自检：只验证「能被发现、文件/参数完整、没有失联」，
  // 不执行工具本身，因此不会产生外部副作用，也不花模型费用。
  function smoke(id) {
    const tool = find(id);
    const checks = [];
    const check = (name, passed, detail = '') => checks.push({ name, passed: Boolean(passed), detail: String(detail).slice(0, 240) });
    check('已启用', tool.enabled, tool.enabled ? '' : '工具处于停用状态');
    check('可用', tool.available !== false, tool.available === false ? '执行器或服务器当前离线' : '');
    check('可信状态已确认', !tool.schemaChanged, tool.schemaChanged ? 'schema 已变化，需要重新批准' : '');
    if (tool.source === 'skill') {
      const skills = listOf(listSkills());
      const name = String(tool.id).replace(/^skill:/, '');
      const skill = skills.find(item => String(item.id) === name || item.name === name || `skill:${item.name}` === tool.id);
      check('技能已注册', Boolean(skill), skill ? '' : '注册表里找不到这个技能');
      if (skill) {
        const target = String(skill.targetPath || '');
        const skillFile = target ? path.join(target, 'SKILL.md') : '';
        check('目录存在', Boolean(target && existsSync(target)), target);
        check('SKILL.md 可读', Boolean(skillFile && existsSync(skillFile) && statSync(skillFile).size > 0), skillFile || '缺少 SKILL.md');
        check('文件清单完整', !skill.missing && Array.isArray(skill.files) && skill.files.length > 0, `${(skill.files || []).length} 个文件`);
      }
    } else if (tool.source === 'mcp') {
      const serverName = String(tool.detail?.server || '');
      const servers = listOf(listMcpServers());
      const server = servers.find(item => String(item.name || item.id) === serverName);
      check('服务器存在', Boolean(server), serverName);
      if (server) {
        check('服务器已启用', server.enabled !== false, '');
        const mode = server.toolsMode || (listOf(server.tools).length ? 'list' : 'all');
        const bareName = String(tool.name).replace(`${serverName} · `, '');
        const listed = listOf(server.tools).some(item => String(typeof item === 'string' ? item : item?.name) === bareName);
        check('工具白名单命中', mode === 'all' || listed, mode === 'all' ? '服务器允许全部工具' : (listed ? bareName : '白名单未包含该工具'));
        check('参数 schema 已记录', Boolean(tool.detail?.schemaHash), '没有 schema 哈希，无法发现描述漂移');
      }
    } else if (tool.source === 'executor') {
      const executorId = String(tool.id).replace(/^executor:/, '');
      const executor = listOf(listExecutors()).find(item => item.id === executorId);
      check('执行器已注册', Boolean(executor), executorId);
      check('执行器可用', executor?.available !== false, '');
    }
    const passed = checks.every(item => item.passed);
    return {
      id: tool.id,
      name: tool.name,
      source: tool.source,
      passed,
      checks,
      at: new Date().toISOString()
    };
  }

  return { list, summary, find, setState, removeState, smoke, sources: TOOL_SOURCES };
}
