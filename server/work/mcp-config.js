// MCP 配置原来只在 routes.js 里读写；插件市场也要维护同一份配置，
// 抽成小模块，避免两处各拼一次 key 后数据对不上。
import { createHash } from 'node:crypto';

export const mcpConfigKey = ownerId => `mcp-servers-v1:${ownerId || 'local'}`;

// 网络白名单归一化：小写、去端口、去 scheme/路径/用户信息，
// `*.example.com` 统一成 `.example.com`（后缀通配）；最多 50 条。
export function normalizeNetworkAllowlist(input) {
  const rows = Array.isArray(input) ? input : [];
  const result = [];
  for (const raw of rows.slice(0, 50)) {
    if (typeof raw !== 'string') continue;
    let value = raw.trim().toLowerCase();
    if (!value) continue;
    value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
    value = value.split('/')[0].split('?')[0].split('#')[0].split('@').pop();
    if (!value.startsWith('[') && value.includes(':')) value = value.slice(0, value.indexOf(':'));
    value = value.replace(/^\*\./, '.').replace(/\.$/, '');
    if (!value) continue;
    const host = value.startsWith('.') ? value.slice(1) : value;
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(host)) continue;
    result.push(value);
  }
  return [...new Set(result)].slice(0, 50);
}

// 主机命中：精确 host，或 `.example.com` 后缀（只匹配子域，不含 apex）。
// 入参可以带端口或 IPv6 方括号，这里统一去掉。
export function hostAllowed(host, allowlist) {
  let normalized = String(host || '').trim().toLowerCase();
  if (normalized.startsWith('[')) normalized = normalized.slice(1, normalized.includes(']') ? normalized.indexOf(']') : undefined);
  else if (normalized.split(':').length === 2 && /:\d+$/.test(normalized)) normalized = normalized.slice(0, normalized.lastIndexOf(':'));
  normalized = normalized.replace(/^\[|\]$/g, '');
  if (!normalized) return false;
  return normalizeNetworkAllowlist(allowlist).some(rule => (
    rule.startsWith('.') ? normalized.endsWith(rule) : normalized === rule
  ));
}

// 哈希覆盖会真正影响启动行为的字段；环境变量与白名单先排序，避免顺序造成假变更。
function configHash(row = {}, { toolsMode = true } = {}) {
  const env = Object.entries(row.env && typeof row.env === 'object' ? row.env : {})
    .sort(([left], [right]) => left.localeCompare(right));
  const tools = Array.isArray(row.tools) ? [...row.tools].sort() : [];
  const headers = Object.entries(row.headers && typeof row.headers === 'object' ? row.headers : {})
    .sort(([left], [right]) => left.localeCompare(right));
  const shape = {
    command: row.command || '',
    args: Array.isArray(row.args) ? row.args : [],
    cwd: row.cwd || '',
    env,
    tools,
    networkAllowlist: normalizeNetworkAllowlist(row.networkAllowlist),
    ...(row.transport === 'http' ? { transport: 'http', url: row.url || '', headers } : {}),
    ...(toolsMode ? { toolsMode: row.toolsMode || (tools.length ? 'list' : 'all') } : {})
  };
  return createHash('sha256').update(JSON.stringify(shape)).digest('hex');
}

export function mcpConfigHash(row = {}) {
  return configHash(row);
}

// 命令、参数、网络白名单或工具范围变化后必须由用户再确认一次；
// 旧行缺少新字段时用对应的旧字段集比较，避免升级后第一次保存被误判。
export function mcpChangeRequiresConfirmation(existing, next, confirmChange = false) {
  if (!existing) return false;
  const withAllowlist = existing.networkAllowlist !== undefined;
  const withToolsMode = existing.toolsMode !== undefined;
  const algorithm = row => configHash(row, { toolsMode: withToolsMode });
  const previousHash = withAllowlist && existing.configHash ? existing.configHash : algorithm(existing);
  const nextHash = algorithm(next);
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
  const transport = row.transport === 'http' ? 'http' : 'stdio';
  return {
    id: row.id,
    name: row.name,
    transport,
    command: row.command || '',
    args: row.args || [],
    ...(transport === 'http' ? {
      url: row.url || '',
      headerKeys: Object.keys(row.headers && typeof row.headers === 'object' ? row.headers : {}),
    } : {}),
    enabled: row.enabled !== false,
    toolsMode: row.toolsMode || ((row.tools || []).length ? 'list' : 'all'),
    tools: row.tools || [],
    approval: row.approval === 'always' ? 'always' : 'never',
    networkAllowlist: normalizeNetworkAllowlist(row.networkAllowlist),
    envKeys: [...new Set([...Object.keys(row.env || {}), ...(Array.isArray(row.envKeys) ? row.envKeys : [])])],
    cwd: row.cwd || '',
    source: row.pluginId ? 'plugin' : 'manual',
    ...(row.pluginId ? { pluginId: row.pluginId, pluginName: row.pluginName || '' } : {}),
  };
}
