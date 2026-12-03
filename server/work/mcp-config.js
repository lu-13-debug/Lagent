// MCP 配置原来只在 routes.js 里读写；插件市场也要维护同一份配置，
// 抽成小模块，避免两处各拼一次 key 后数据对不上。
export const mcpConfigKey = ownerId => `mcp-servers-v1:${ownerId || 'local'}`;

export function listMcpConfig(store, ownerId) {
  const rows = store?.config?.(mcpConfigKey(ownerId));
  return Array.isArray(rows) ? rows : [];
}

export function saveMcpConfig(store, ownerId, rows) {
  if (!store?.config) throw new TypeError('MCP 配置需要可写 Store');
  store.config(mcpConfigKey(ownerId), Array.isArray(rows) ? rows : []);
  return listMcpConfig(store, ownerId);
}

export function publicMcpServer(row) {
  return {
    id: row.id,
    name: row.name,
    command: row.command,
    args: row.args || [],
    enabled: row.enabled !== false,
    tools: row.tools || [],
    envKeys: [...new Set([...Object.keys(row.env || {}), ...(Array.isArray(row.envKeys) ? row.envKeys : [])])],
    cwd: row.cwd || '',
    ...(row.pluginId ? { pluginId: row.pluginId, pluginName: row.pluginName || '' } : {}),
  };
}
