// OS 沙箱配置与远程节点能力上报（LAGENT_SANDBOX_PROFILES=1 默认关闭；关闭时写/规划/路由 403）。
// 只生成跨平台沙箱约束与启动参数说明，不直接执行系统命令；钥匙/密钥即使传入也永不进入沙箱环境。
export const SANDBOX_PROFILE_FLAG = 'LAGENT_SANDBOX_PROFILES';
export const SANDBOX_SCHEMA = 'lagent.sandbox-profile/1';
export const NODE_CAPABILITY_SCHEMA = 'lagent.node-capabilities/1';
export const sandboxProfilesEnabled = environment => String(environment?.[SANDBOX_PROFILE_FLAG] ?? '').trim() === '1';

const fail = (message, status = 400, code = 'SANDBOX_ERROR') => Object.assign(new Error(message), { status, code });
const text = (value, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const list = value => Array.isArray(value) ? value : [];

export const PLATFORM_PROFILES = Object.freeze({
  win32: Object.freeze([
    { id: 'appcontainer', name: 'Windows AppContainer', kind: 'os-sandbox', networkControl: 'deny-default + allowlist', requiresAdmin: false, constraint: 'AppContainer 低权限令牌，默认无网络能力，按域名白名单经受控代理放行' },
    { id: 'restricted-token', name: 'Windows 受限令牌', kind: 'os-sandbox', networkControl: 'deny-default + allowlist', requiresAdmin: false, constraint: 'CreateRestrictedToken 丢弃管理员权限与网络写能力，仅授予工作区目录访问' },
    { id: 'wsl', name: 'WSL 容器（bwrap）', kind: 'vm-container', networkControl: 'deny-default + allowlist', requiresAdmin: false, constraint: 'WSL 隔离发行版内再套 bubblewrap，隔离宿主盘符与凭据目录' }
  ]),
  darwin: Object.freeze([
    { id: 'seatbelt', name: 'macOS Seatbelt', kind: 'os-sandbox', networkControl: 'deny-default + allowlist', requiresAdmin: false, constraint: 'sandbox-exec 采用 deny default 策略，仅允许工作区读写与指定域名网络' }
  ]),
  linux: Object.freeze([
    { id: 'bwrap', name: 'Linux bubblewrap', kind: 'os-sandbox', networkControl: 'deny-default + allowlist', requiresAdmin: false, constraint: 'bubblewrap 取消共享网络命名空间，只读挂载系统目录并绑定工作区' },
    { id: 'landlock', name: 'Linux Landlock', kind: 'os-sandbox', networkControl: 'deny-default + allowlist', requiresAdmin: false, constraint: 'Landlock 文件系统与网络访问控制规则，仅允许工作区与声明域名' }
  ]),
  other: Object.freeze([])
});

const normalizePlatform = value => ['win32', 'darwin', 'linux'].includes(value) ? value : 'other';
const backendList = platform => PLATFORM_PROFILES[normalizePlatform(platform)] || [];

const DOMAIN_RE = /^(?=.{1,253}$)(?:\*\.)?([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

export function normalizeAllowDomains(input) {
  const domains = [];
  for (const raw of list(input).slice(0, 80)) {
    let value = text(raw, 300).toLowerCase();
    if (!value) continue;
    value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split('/')[0].replace(/:\d+$/, '');
    if (!DOMAIN_RE.test(value)) continue;
    if (!domains.includes(value)) domains.push(value);
    if (domains.length >= 50) break;
  }
  return domains;
}

export function selectBackend(platform, preferred) {
  const wanted = normalizePlatform(platform);
  const backends = backendList(wanted);
  if (!backends.length) return null;
  if (preferred) {
    const found = backends.find(item => item.id === preferred);
    if (!found) throw fail(`当前平台不支持沙箱后端：${preferred}`, 400, 'SANDBOX_BACKEND_UNSUPPORTED');
    return found;
  }
  return backends[0];
}

// 从环境变量中剔除密钥类键；只返回键名，不返回值，密钥永远不进入沙箱子进程环境。
const SECRET_KEY_RE = /(api[-_]?key|secret|token|pass(?:word|wd)?|credential|private[-_]?key|auth|session[-_]?key|cookie)/i;
export function splitEnvironment(env = {}) {
  const safe = {};
  const excluded = [];
  if (!env || typeof env !== 'object') return { env: safe, excluded };
  for (const [key, value] of Object.entries(env)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (SECRET_KEY_RE.test(key)) { excluded.push(key); continue; }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') safe[key] = String(value).slice(0, 2000);
  }
  return { env: safe, excluded: excluded.sort() };
}

export function planSandbox({ platform = process.platform, backend, network = 'deny', allowDomains = [], workspace = '', writablePaths = [], readOnlyPaths = [], env = {}, probe = null } = {}) {
  const normalizedPlatform = normalizePlatform(platform);
  const chosen = selectBackend(normalizedPlatform, backend);
  if (!chosen) {
    return {
      schema: SANDBOX_SCHEMA, platform: normalizedPlatform, backend: null, supported: false, degrade: true,
      reason: '当前操作系统没有内置沙箱配置，任务应显式标记为不可沙箱运行',
      network: { mode: 'deny', allowDomains: [] }, secretIsolation: { enabled: true, excludedEnvKeys: [] }
    };
  }
  const domains = network === 'deny' && !list(allowDomains).length ? [] : normalizeAllowDomains(allowDomains);
  const mode = domains.length ? 'allowlist' : 'deny';
  const { env: sandboxEnv, excluded } = splitEnvironment(env);
  const work = text(workspace, 500);
  const writable = [work, ...list(writablePaths).map(item => text(item, 500)).filter(Boolean)].filter((item, index, array) => item && array.indexOf(item) === index).slice(0, 20);
  const readOnly = list(readOnlyPaths).map(item => text(item, 500)).filter(Boolean).slice(0, 20);
  let available = true;
  if (typeof probe === 'function') {
    try { available = probe({ platform: normalizedPlatform, backend: chosen.id }) !== false; } catch { available = false; }
  }
  let enforcement;
  if (normalizedPlatform === 'win32' && chosen.id === 'appcontainer') {
    enforcement = { type: 'appcontainer', capabilitySids: domains.length ? ['internetClient'] : [], commandPreview: ['appcontainer-run', '--no-network', '--workspace', work, '--', '<command>'] };
  } else if (normalizedPlatform === 'win32' && chosen.id === 'restricted-token') {
    enforcement = { type: 'restricted-token', privileges: ['SeChangeNotifyPrivilege'], denyNetwork: true, commandPreview: ['lagent-win-sandbox', '--restricted-token', '--workspace', work, '--', '<command>'] };
  } else if (normalizedPlatform === 'win32' && chosen.id === 'wsl') {
    enforcement = { type: 'wsl', distro: 'lagent-sandbox', commandPreview: ['wsl', '-d', 'lagent-sandbox', '--', 'bwrap', '--unshare-net', '--ro-bind', '/', '/', '--bind', work, work, '--', '<command>'] };
  } else if (normalizedPlatform === 'darwin') {
    const networkRule = domains.length
      ? `(deny network*)(allow network* (remote domain ${domains.map(domain => `"${domain}"`).join(' ')}))`
      : '(deny network*)';
    const profile = `(version 1)(allow default)(deny file-write*)(allow file-write* (subpath "${work || '/tmp'}"))${networkRule}`;
    enforcement = { type: 'seatbelt', profile, commandPreview: ['sandbox-exec', '-p', profile, '--', 'sh', '-lc', '<command>'] };
  } else if (normalizedPlatform === 'linux' && chosen.id === 'bwrap') {
    const args = ['--unshare-net', '--new-session', '--die-with-parent', '--ro-bind', '/', '/', ...(work ? ['--bind', work, work, '--chdir', work] : [])];
    enforcement = { type: 'bwrap', args, commandPreview: ['bwrap', ...args, '--', '<command>'], networkArgs: domains.length ? ['--proxy', '127.0.0.1:18080'] : [] };
  } else {
    enforcement = { type: 'landlock', rules: { filesystem: { writable, readOnly: readOnly.length ? readOnly : ['/usr', '/bin', '/lib'] }, network: { denyConnect: true, allowDomains: domains } } };
  }
  return {
    schema: SANDBOX_SCHEMA,
    platform: normalizedPlatform,
    backend: chosen.id,
    backendName: chosen.name,
    supported: available,
    degrade: !available,
    ...(available ? {} : { reason: `沙箱后端 ${chosen.id} 在本机不可用，已降级为明示不可沙箱运行` }),
    network: { mode, allowDomains: domains },
    secretIsolation: { enabled: true, excludedEnvKeys: excluded, sandboxEnvKeys: Object.keys(sandboxEnv).sort() },
    filesystem: { workspace: work, writablePaths: writable, readOnlyPaths: readOnly },
    enforcement,
    warnings: domains.length ? ['域名白名单需沙箱侧代理/ACL 配合生效'] : ['默认禁止网络访问']
  };
}

export function normalizeCapabilityReport(input = {}, extras = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const agents = list(extras.agents).map(agent => ({ id: text(agent?.id, 60), version: text(agent?.version, 40) })).filter(item => item.id);
  const runtimes = list(source.runtimes).slice(0, 20).map(item => {
    if (typeof item === 'string') {
      const parts = text(item, 80).split(/\s+/);
      return parts[0] ? { name: parts[0].slice(0, 40), version: (parts[1] || '').slice(0, 40) } : null;
    }
    const name = text(item?.name, 40);
    return name ? { name, version: text(item?.version, 40) } : null;
  }).filter(Boolean);
  const tools = [...new Set(list(source.tools).map(item => typeof item === 'string' ? text(item, 60) : text(item?.name, 60)).filter(Boolean))].slice(0, 60);
  const installedAgents = list(source.installedAgents).length
    ? list(source.installedAgents).slice(0, 20).map(item => ({ id: text(item?.id, 60), version: text(item?.version, 40) })).filter(item => item.id)
    : agents;
  const sandbox = source.sandbox && typeof source.sandbox === 'object' ? source.sandbox : {};
  const sandboxPlatform = normalizePlatform(source.platform || sandbox.platform);
  const profiles = backendList(sandboxPlatform).map(item => item.id);
  const requestedBackend = text(sandbox.backend, 40);
  const backend = requestedBackend && profiles.includes(requestedBackend) ? requestedBackend : (profiles[0] || null);
  const allowDomains = normalizeAllowDomains(sandbox.allowDomains);
  return {
    schema: NODE_CAPABILITY_SCHEMA,
    platform: sandboxPlatform,
    arch: text(source.arch, 40),
    runtime: text(source.runtime, 80),
    runtimes,
    tools,
    installedAgents,
    sandbox: {
      backend,
      available: backend ? sandbox.available !== false : false,
      network: allowDomains.length ? 'allowlist' : 'deny',
      allowDomains
    }
  };
}

export function routeWithCapabilities({ requirement = {}, nodes = [], fallbackModel = true } = {}) {
  const req = requirement && typeof requirement === 'object' ? requirement : {};
  const neededCaps = [...new Set(list(req.capabilities).map(item => text(item, 60).toLowerCase()).filter(Boolean))];
  const requireSandbox = req.requiresSandbox === true;
  const normalizedNodes = list(nodes).filter(node => node && typeof node.nodeId === 'string');
  if (!normalizedNodes.length) {
    return unavailableOrFallback({ allowFallback: fallbackModel && !requireSandbox, reason: 'NO_NODES' });
  }
  const reasons = new Set();
  for (const node of normalizedNodes) {
    const report = node.capabilities && typeof node.capabilities === 'object' ? node.capabilities : null;
    const platform = report?.platform || normalizePlatform(node.platform);
    if (req.platform && normalizePlatform(req.platform) !== platform) { reasons.add('PLATFORM_MISMATCH'); continue; }
    const installed = new Set(list(report?.installedAgents).map(item => item.id).concat(list(node.agents).map(item => item.id)));
    if (req.agentId && !installed.has(req.agentId)) { reasons.add('AGENT_MISSING'); continue; }
    const agentCaps = new Set(list(node.agents).flatMap(agent => list(agent.capabilities)).map(item => String(item).toLowerCase()));
    if (neededCaps.length && !neededCaps.every(cap => agentCaps.has(cap))) { reasons.add('CAPABILITY_MISSING'); continue; }
    if (requireSandbox) {
      const sandbox = report?.sandbox;
      if (!sandbox || !sandbox.available || !sandbox.backend) { reasons.add('SANDBOX_UNAVAILABLE'); continue; }
      if (req.backend && req.backend !== sandbox.backend) { reasons.add('SANDBOX_BACKEND_MISMATCH'); continue; }
      const wantedDomains = normalizeAllowDomains(req.allowDomains);
      if (wantedDomains.length && !wantedDomains.every(domain => (sandbox.allowDomains || []).includes(domain))) {
        reasons.add('NETWORK_ALLOWLIST_UNSUPPORTED'); continue;
      }
    }
    return {
      route: 'node', nodeId: node.nodeId, explicitUnavailable: false, fallbackUsed: false,
      reason: 'CAPABLE_NODE', platform, sandbox: report?.sandbox || null
    };
  }
  const reason = ['SANDBOX_UNAVAILABLE', 'SANDBOX_BACKEND_MISMATCH', 'NETWORK_ALLOWLIST_UNSUPPORTED', 'PLATFORM_MISMATCH', 'AGENT_MISSING', 'CAPABILITY_MISSING'].find(item => reasons.has(item)) || 'NO_CAPABLE_NODE';
  return unavailableOrFallback({ allowFallback: fallbackModel && !requireSandbox, reason });
}

function unavailableOrFallback({ allowFallback, reason }) {
  if (allowFallback) {
    return {
      route: 'model', nodeId: null, explicitUnavailable: false, fallbackUsed: true, reason,
      message: '没有满足条件的远程节点，已回退内置模型'
    };
  }
  const messages = {
    NO_NODES: '没有在线节点，且该任务要求沙箱或指定能力，无法回退内置模型',
    SANDBOX_UNAVAILABLE: '节点没有可用的 OS 沙箱后端，任务无法在沙箱内执行',
    NETWORK_ALLOWLIST_UNSUPPORTED: '节点沙箱不支持所需的域名白名单',
    SANDBOX_BACKEND_MISMATCH: '节点沙箱后端与任务要求不一致',
    PLATFORM_MISMATCH: '没有符合目标操作系统的节点',
    AGENT_MISSING: '节点未安装所需 Agent',
    CAPABILITY_MISSING: '节点缺少任务所需能力'
  };
  return { route: 'unavailable', nodeId: null, explicitUnavailable: true, fallbackUsed: false, reason, message: messages[reason] || '没有满足条件的节点' };
}

export function createSandboxService({ environment = {}, platform = process.platform, nodes = () => [], probe = null, enabled, now = () => new Date().toISOString() } = {}) {
  const on = enabled === undefined ? sandboxProfilesEnabled(environment) : enabled === true;
  const requireOn = () => { if (!on) throw fail('沙箱配置未启用（LAGENT_SANDBOX_PROFILES=1）', 403, 'SANDBOX_DISABLED'); };
  const nodeList = () => { try { return typeof nodes === 'function' ? nodes() || [] : []; } catch { return []; } };
  const currentPlatform = normalizePlatform(platform);
  return {
    enabled: on,
    status() {
      const profiles = backendList(currentPlatform);
      return {
        enabled: on, flag: SANDBOX_PROFILE_FLAG, schema: SANDBOX_SCHEMA, capabilitySchema: NODE_CAPABILITY_SCHEMA,
        platform: currentPlatform, profiles: profiles.map(item => ({ ...item })), backends: profiles.map(item => item.id),
        networkDefault: 'deny', allowlistSupported: true, secretIsolation: true,
        nodesReported: nodeList().filter(node => node?.capabilities).length, generatedAt: now()
      };
    },
    profiles() {
      return { enabled: on, platform: currentPlatform, profiles: backendList(currentPlatform).map(item => ({ ...item })), networkDefault: 'deny', secretIsolation: true };
    },
    plan(input = {}) {
      requireOn();
      return planSandbox({ ...input, platform: input.platform || currentPlatform, probe });
    },
    route(input = {}) {
      requireOn();
      const requirement = input.requirement && typeof input.requirement === 'object' ? input.requirement : input;
      const sourceNodes = Array.isArray(input.nodes) ? input.nodes : nodeList();
      return { ...routeWithCapabilities({ requirement, nodes: sourceNodes, fallbackModel: input.fallbackModel !== false }), at: now() };
    },
    reportedNodes() {
      return {
        enabled: on,
        nodes: nodeList().map(node => ({
          nodeId: node.nodeId,
          lastSeen: node.lastSeen,
          capabilities: node.capabilities || normalizeCapabilityReport({}, { agents: node.agents || [] })
        }))
      };
    }
  };
}
