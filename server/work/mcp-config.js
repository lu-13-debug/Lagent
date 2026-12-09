// MCP 配置原来只在 routes.js 里读写；插件市场也要维护同一份配置，
// 抽成小模块，避免两处各拼一次 key 后数据对不上。
import { createHash } from 'node:crypto';

export const mcpConfigKey = ownerId => `mcp-servers-v1:${ownerId || 'local'}`;

// 哈希覆盖会真正影响启动行为的字段；环境变量先按 key 排序，避免键顺序造成假变更。
export function mcpConfigHash(row = {}) {
  const env = Object.entries(row.env && typeof row.env === 'object' ? row.env : {})
    .sort(([left], [right]) => left.localeCompare(right));
  const tools = Array.isArray(row.tools) ? [...row.tools].sort() : [];
  const toolsMode = row.toolsMode || (tools.length ? 'list' : 'all');
  return createHash('sha256')
    .update(JSON.stringify({
      command: row.command || '',
      args: Array.isArray(row.args) ? row.args : [],
      cwd: row.cwd || '',
      env,
      tools,
      toolsMode
    }))
    .digest('hex');
}

function legacyMcpConfigHash(row = {}) {
  const env = Object.entries(row.env && typeof row.env === 'object' ? row.env : {})
    .sort(([left], [right]) => left.localeCompare(right));
  const tools = Array.isArray(row.tools) ? [...row.tools].sort() : [];
  return createHash('sha256')
    .update(JSON.stringify({ command: row.command || '', args: Array.isArray(row.args) ? row.args : [], cwd: row.cwd || '', env, tools }))
    .digest('hex');
}

// 命令、参数或环境变化后必须由用户再确认一次；旧配置没有哈希时按现有字段补算，
// 不能把升级后的第一次修改当成基线而绕过确认。
export function mcpChangeRequiresConfirmation(existing, next, confirmChange = false) {
  if (!existing) return false;
  // 升级前写入的哈希不含 toolsMode，用旧算法比较，避免只补字段就触发一次假变更。
  // 旧行没有哈希（或测试内直接构造）时按字段补算；有哈希则尊重落库值。
  const previousHash = existing.configHash || (existing.toolsMode ? mcpConfigHash(existing) : legacyMcpConfigHash(existing));
  const nextHash = existing.toolsMode ? mcpConfigHash(next) : legacyMcpConfigHash(next);
  const previousMode = existing.toolsMode || ((existing.tools || []).length ? 'list' : 'all');
  const nextMode = next.toolsMode || previousMode;
  return (previousHash !== nextHash || previousMode !== nextMode) && confirmChange !== true;
}

export function listMcpConfig(store, ownerId) {
  const rows = store?.config?.(mcpConfigKey(ownerId));
  return Array.isArray(rows) ? rows : [];
}

export function saveMcpConfig(store, ownerId, rows) {
  if (!store?.config) throw new TypeError('MCP 配置需要可写 Store');
  const next = (Array.isArray(rows) ? rows : []).map(row => ({ ...row, configHash: mcpConfigHash(row) }));
  store.config(mcpConfigKey(ownerId), next);
  return listMcpConfig(store, ownerId);
}

export function publicMcpServer(row) {
  return {
    id: row.id,
    name: row.name,
    command: row.command,
    args: row.args || [],
    enabled: row.enabled !== false,
    toolsMode: row.toolsMode || ((row.tools || []).length ? 'list' : 'all'),
    tools: row.tools || [],
    envKeys: [...new Set([...Object.keys(row.env || {}), ...(Array.isArray(row.envKeys) ? row.envKeys : [])])],
    cwd: row.cwd || '',
    source: row.pluginId ? 'plugin' : 'manual',
    ...(row.pluginId ? { pluginId: row.pluginId, pluginName: row.pluginName || '' } : {}),
  };
}
