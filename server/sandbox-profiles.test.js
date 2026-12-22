import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSandboxService, planSandbox, normalizeCapabilityReport, routeWithCapabilities,
  sandboxProfilesEnabled, SANDBOX_PROFILE_FLAG, PLATFORM_PROFILES
} from './work/sandbox-profiles.js';

test('沙箱配置默认关闭：状态 enabled:false，规划接口 403', () => {
  assert.equal(sandboxProfilesEnabled({}), false);
  assert.equal(sandboxProfilesEnabled({ [SANDBOX_PROFILE_FLAG]: '1' }), true);
  const service = createSandboxService({ environment: {}, platform: 'win32' });
  const status = service.status();
  assert.equal(status.enabled, false);
  assert.equal(status.networkDefault, 'deny');
  assert.equal(status.secretIsolation, true);
  assert.deepEqual(status.backends, ['appcontainer', 'restricted-token', 'wsl']);
  assert.throws(() => service.plan({ workspace: 'C:/work' }), error => error.status === 403 && error.code === 'SANDBOX_DISABLED');
  assert.throws(() => service.route({ agentId: 'claude-code' }), error => error.status === 403);
});

test('跨平台沙箱规划：默认禁网、域名白名单、密钥永不进入沙箱', () => {
  const env = { PATH: 'C:/bin', OPENAI_API_KEY: 'sk-secret-value', DEEPSEEK_TOKEN: 'another-secret', HOME: 'C:/Users/me' };
  const win = planSandbox({ platform: 'win32', workspace: 'C:/work/demo', env });
  assert.equal(win.backend, 'appcontainer');
  assert.equal(win.network.mode, 'deny');
  assert.deepEqual(win.secretIsolation.excludedEnvKeys, ['DEEPSEEK_TOKEN', 'OPENAI_API_KEY']);
  assert.equal(JSON.stringify(win).includes('sk-secret-value'), false);
  assert.equal(JSON.stringify(win).includes('another-secret'), false);
  assert.deepEqual(win.secretIsolation.sandboxEnvKeys, ['HOME', 'PATH']);
  assert.equal(win.enforcement.type, 'appcontainer');

  const allow = planSandbox({ platform: 'win32', backend: 'wsl', workspace: 'C:/work/demo', allowDomains: ['https://API.Example.com:443/path', '*.docs.example.com', 'bad domain'] });
  assert.equal(allow.backend, 'wsl');
  assert.equal(allow.network.mode, 'allowlist');
  assert.deepEqual(allow.network.allowDomains, ['api.example.com', '*.docs.example.com']);
  assert.equal(allow.enforcement.type, 'wsl');
  assert.throws(() => planSandbox({ platform: 'win32', backend: 'bwrap' }), error => error.code === 'SANDBOX_BACKEND_UNSUPPORTED');

  const mac = planSandbox({ platform: 'darwin', workspace: '/Users/me/project', allowDomains: ['api.anthropic.com'] });
  assert.equal(mac.backend, 'seatbelt');
  assert.equal(mac.network.mode, 'allowlist');
  assert.match(mac.enforcement.profile, /deny network\*/);
  assert.match(mac.enforcement.profile, /api\.anthropic\.com/);

  const linux = planSandbox({ platform: 'linux', workspace: '/home/me/project' });
  assert.equal(linux.backend, 'bwrap');
  assert.ok(linux.enforcement.args.includes('--unshare-net'));
  const landlock = planSandbox({ platform: 'linux', backend: 'landlock', workspace: '/home/me/project' });
  assert.equal(landlock.enforcement.type, 'landlock');
  assert.equal(landlock.enforcement.rules.network.denyConnect, true);

  const other = planSandbox({ platform: 'freebsd', workspace: '/tmp/x' });
  assert.equal(other.supported, false);
  assert.equal(other.degrade, true);
  assert.equal(other.backend, null);
  const unavailable = planSandbox({ platform: 'linux', workspace: '/tmp/x', probe: () => false });
  assert.equal(unavailable.supported, false);
  assert.equal(unavailable.degrade, true);
  assert.ok(unavailable.reason);
  assert.equal(PLATFORM_PROFILES.win32.length, 3);
});

test('节点能力上报归一化并按能力路由：命中节点，缺失回退内置模型或明示不可用', () => {
  const report = normalizeCapabilityReport({
    platform: 'win32', arch: 'x64', runtime: 'node 24.14.0',
    runtimes: ['node 24.14.0', { name: 'python', version: '3.12' }],
    tools: ['git', 'pnpm', { name: 'soffice' }],
    installedAgents: [{ id: 'claude-code', version: '2.1.0' }, { id: 'codex', version: '0.9' }],
    sandbox: { backend: 'appcontainer', available: true, allowDomains: ['api.example.com'] }
  });
  assert.equal(report.platform, 'win32');
  assert.deepEqual(report.runtimes.map(item => item.name), ['node', 'python']);
  assert.deepEqual(report.tools, ['git', 'pnpm', 'soffice']);
  assert.deepEqual(report.installedAgents.map(item => item.id), ['claude-code', 'codex']);
  assert.equal(report.sandbox.available, true);
  assert.deepEqual(report.sandbox.allowDomains, ['api.example.com']);

  const node = {
    nodeId: 'pc-1', capabilities: report,
    agents: [{ id: 'claude-code', capabilities: ['docx', 'patch'] }, { id: 'codex', capabilities: ['patch'] }]
  };
  const hit = routeWithCapabilities({
    requirement: { platform: 'win32', agentId: 'claude-code', capabilities: ['docx'], requiresSandbox: true, allowDomains: ['api.example.com'] },
    nodes: [node]
  });
  assert.equal(hit.route, 'node');
  assert.equal(hit.nodeId, 'pc-1');
  assert.equal(hit.explicitUnavailable, false);

  const fallback = routeWithCapabilities({ requirement: { capabilities: ['pdf'] }, nodes: [node] });
  assert.equal(fallback.route, 'model');
  assert.equal(fallback.fallbackUsed, true);
  assert.equal(fallback.reason, 'CAPABILITY_MISSING');

  const unavailable = routeWithCapabilities({ requirement: { capabilities: ['pdf'], requiresSandbox: true }, nodes: [node] });
  assert.equal(unavailable.route, 'unavailable');
  assert.equal(unavailable.explicitUnavailable, true);
  assert.equal(unavailable.reason, 'CAPABILITY_MISSING');

  const platformMiss = routeWithCapabilities({ requirement: { platform: 'darwin', requiresSandbox: true }, nodes: [node] });
  assert.equal(platformMiss.route, 'unavailable');
  assert.equal(platformMiss.reason, 'PLATFORM_MISMATCH');

  const networkMiss = routeWithCapabilities({ requirement: { requiresSandbox: true, allowDomains: ['other.example.com'] }, nodes: [node] });
  assert.equal(networkMiss.route, 'unavailable');
  assert.equal(networkMiss.reason, 'NETWORK_ALLOWLIST_UNSUPPORTED');

  const noNodes = routeWithCapabilities({ requirement: { agentId: 'claude-code' }, nodes: [] });
  assert.equal(noNodes.route, 'model');
  assert.equal(noNodes.reason, 'NO_NODES');
  const noNodesSandbox = routeWithCapabilities({ requirement: { requiresSandbox: true }, nodes: [] });
  assert.equal(noNodesSandbox.route, 'unavailable');
  assert.equal(noNodesSandbox.explicitUnavailable, true);
  assert.equal(noNodesSandbox.reason, 'NO_NODES');

  const noSandboxNode = { nodeId: 'pc-2', capabilities: normalizeCapabilityReport({ platform: 'linux', sandbox: { backend: 'bwrap', available: false } }), agents: [] };
  assert.equal(routeWithCapabilities({ requirement: { requiresSandbox: true }, nodes: [noSandboxNode] }).reason, 'SANDBOX_UNAVAILABLE');
});

test('沙箱服务路由与上报节点列表（开启时）', () => {
  const service = createSandboxService({
    environment: { [SANDBOX_PROFILE_FLAG]: '1' }, platform: 'linux',
    nodes: () => [{ nodeId: 'n1', lastSeen: 1, capabilities: null, agents: [{ id: 'codex', capabilities: ['patch'] }] }]
  });
  const status = service.status();
  assert.equal(status.enabled, true);
  assert.equal(status.nodesReported, 0);
  assert.deepEqual(service.profiles().backends ?? service.profiles().profiles.map(item => item.id), ['bwrap', 'landlock']);
  const plan = service.plan({ workspace: '/work/demo', allowDomains: ['api.example.com'] });
  assert.equal(plan.platform, 'linux');
  assert.equal(plan.backend, 'bwrap');
  const routed = service.route({ requirement: { agentId: 'codex', capabilities: ['patch'] } });
  assert.equal(routed.route, 'node');
  assert.equal(routed.nodeId, 'n1');
  const reported = service.reportedNodes();
  assert.equal(reported.nodes[0].capabilities.installedAgents[0].id, 'codex');
});
