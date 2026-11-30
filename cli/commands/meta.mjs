import { execFileSync } from 'node:child_process';
import { statfsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { boolFlag, stringFlag } from '../lib/args.mjs';
import { CliError } from '../lib/client.mjs';
import { clearSession, writeSession } from '../lib/session.mjs';

const MIN_FREE_BYTES = 1024 ** 3;
const MIN_NODE_MAJOR = 22;

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** index).toFixed(index >= 3 ? 1 : 0)} ${units[index]}`;
}

function freeDiskBytes(directory) {
  try {
    const stats = statfsSync(directory);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return NaN;
  }
}

// 诊断包只放环境与状态摘要：不含提示词、命令输出、Cookie、令牌或项目路径。
function diagnosticBundle({ client, runtime, bootstrap, providers, checks, ok }) {
  let url = client.baseUrl;
  try {
    const parsed = new URL(client.baseUrl);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    url = parsed.toString().replace(/\/$/, '');
  } catch { /* 保留原值 */ }
  const tickets = Array.isArray(bootstrap?.tickets) ? bootstrap.tickets : [];
  const failed = tickets.filter(ticket => ticket?.status === 'failed');
  return {
    format: 'lagent-diagnostic/1',
    generatedAt: new Date().toISOString(),
    ok,
    summary: {
      url,
      version: runtime?.version || '',
      mode: runtime?.mode || 'unknown',
      serviceName: runtime?.serviceName || 'Lagent',
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      nodeMajor: Number(process.versions.node.split('.')[0]),
      freeDisk: freeDiskBytes(process.cwd())
    },
    checks,
    executors: (providers?.providers || []).map(provider => ({
      id: provider.id || '',
      name: provider.name || '',
      kind: provider.kind || '',
      installed: Boolean(provider.installed),
      version: provider.version || '',
      loggedIn: provider.auth?.loggedIn !== false
    })),
    tickets: {
      total: tickets.length,
      byStatus: tickets.reduce((counts, ticket) => {
        const status = String(ticket?.status || 'unknown');
        counts[status] = (counts[status] || 0) + 1;
        return counts;
      }, {}),
      recentFailed: failed.slice(0, 10).map(ticket => ({ id: ticket.id, status: ticket.status }))
    }
  };
}

function writeDiagnosticBundle(options) {
  const out = stringFlag(options.flags, 'out', '')
    || path.join(process.cwd(), `lagent-diagnostic-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  const file = path.resolve(out);
  writeFileSync(file, `${JSON.stringify(diagnosticBundle(options), null, 2)}\n`, { mode: 0o600 });
  return file;
}

function commandVersion(binary, args = ['--version']) {
  try { return execFileSync(binary, args, { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim().split(/\r?\n/)[0]; }
  catch { return ''; }
}

export async function status({ client, output }) {
  const [runtime, bootstrap] = await Promise.all([
    client.request('/runtime'),
    client.request('/work/bootstrap')
  ]);
  const agents = Array.isArray(bootstrap?.agents) ? bootstrap.agents : [];
  const tickets = Array.isArray(bootstrap?.tickets) ? bootstrap.tickets : [];
  const result = {
    url: client.baseUrl,
    version: runtime?.version || '',
    mode: runtime?.mode || 'local',
    serviceName: runtime?.serviceName || 'Lagent',
    agents: agents.map(agent => ({ id: agent.id, name: agent.name, kind: agent.kind, status: agent.status })),
    tickets: tickets.length,
    working: tickets.filter(ticket => ticket.status === 'working').length,
    awaiting: tickets.filter(ticket => ticket.status === 'awaiting_review').length
  };
  output.ok(result, r => {
    output.line(`${r.serviceName} ${r.version} · ${r.url} · ${r.mode}`);
    output.line(`执行器 ${r.agents.filter(agent => agent.status === 'available').length}/${r.agents.length} 可用 · 工单 ${r.tickets} 个（执行中 ${r.working}，待确认 ${r.awaiting}）`);
  });
}

export async function doctor({ client, flags = {}, output }) {
  const checks = [];
  const push = (name, ok, detail, level = 'error') => checks.push({ name, ok, detail, level: ok ? 'ok' : level });
  let runtime = null;
  let bootstrap = null;
  let providers = null;

  const started = Date.now();
  try {
    runtime = await client.request('/runtime');
    const latency = Date.now() - started;
    push('服务', true, `${client.baseUrl} · ${runtime?.version || ''}`);
    push('网络', latency < 1500, `服务响应 ${latency}ms`, 'warn');
  } catch (error) {
    push('服务', false, error.message);
  }

  if (runtime) {
    const [bootstrapResult, providersResult] = await Promise.allSettled([
      client.request('/work/bootstrap'),
      client.request('/work/providers', { query: { refresh: 1 } })
    ]);
    if (bootstrapResult.status === 'rejected') push('工作台', false, bootstrapResult.reason.message);
    else {
      bootstrap = bootstrapResult.value;
      push('工作台', true, `${(bootstrap.agents || []).filter(agent => agent.status === 'available').length} 个执行器可用`);
    }
    if (providersResult.status === 'rejected') push('执行器探测', false, providersResult.reason.message, 'warn');
    else {
      providers = providersResult.value;
      const installed = (providers.providers || []).filter(provider => provider.installed);
      push('执行器', installed.length > 0, installed.length ? `${installed.length} 个已安装` : '没有检测到已安装的 Agent', 'warn');
      for (const provider of installed) {
        push(`执行器 ${provider.name}`, Boolean(provider.auth?.loggedIn !== false), provider.auth?.loggedIn === false ? '未登录' : (provider.version || '已安装'), 'warn');
      }
    }
  }

  const major = Number(process.versions.node.split('.')[0]);
  push('Node', major >= MIN_NODE_MAJOR, `${process.version}${major >= MIN_NODE_MAJOR ? '' : `（需要 ${MIN_NODE_MAJOR} 以上）`}`, 'warn');
  const gitVersion = commandVersion('git');
  push('Git', Boolean(gitVersion), gitVersion || '未安装');
  const freeDisk = freeDiskBytes(process.cwd());
  push('磁盘', Number.isFinite(freeDisk) && freeDisk >= MIN_FREE_BYTES, Number.isFinite(freeDisk) ? `${formatBytes(freeDisk)} 可用` : '无法读取磁盘信息', 'warn');

  const ok = checks.every(check => check.ok || check.level === 'warn');
  let bundle = '';
  if (boolFlag(flags, 'bundle')) {
    bundle = writeDiagnosticBundle({ flags, client, runtime, bootstrap, providers, checks, ok });
  }
  output.ok({ ok, url: client.baseUrl, checks, ...(bundle ? { bundle } : {}) }, () => {
    output.line('Lagent 体检');
    for (const check of checks) output.line(`${check.ok ? '✓' : check.level === 'warn' ? '!' : '✗'} ${check.name}：${check.detail}`);
    if (bundle) output.line(`诊断包已写入 ${bundle}（不含提示词、命令输出与凭据）`);
    output.line(ok ? '没有阻断项。' : '有阻断项，请先处理 ✗ 项。');
  });
  return ok ? 0 : 1;
}

async function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try { return await rl.question(question); } finally { rl.close(); }
}

export async function login({ client, flags, output }) {
  const username = stringFlag(flags, 'username', '') || await ask('用户名：');
  const password = stringFlag(flags, 'password', '') || await ask('密码（明文回显，脚本请用 --password）：');
  if (!username || !password) throw new CliError('需要用户名和密码', { code: 'MISSING_CREDENTIALS' });
  const response = await client.request('/auth/login', { method: 'POST', body: { username, password }, raw: true });
  const setCookie = typeof response.headers?.getSetCookie === 'function' ? response.headers.getSetCookie()?.[0] : response.headers?.get?.('set-cookie');
  const cookie = String(setCookie || '').split(';')[0];
  if (!cookie) throw new CliError('登录成功但没有拿到会话 Cookie', { code: 'NO_SESSION_COOKIE' });
  const file = writeSession({ url: client.baseUrl, cookie });
  output.ok({ url: client.baseUrl, user: response.payload?.user || null, session: file }, result => {
    output.line(`已登录 ${result.url}${result.user?.displayName ? `（${result.user.displayName}）` : ''}`);
    output.line(`会话保存在 ${result.session}`);
  });
}

export async function logout({ client, output }) {
  try { await client.request('/auth/logout', { method: 'POST', body: {} }); } catch { /* 本地本来就没有登录。 */ }
  clearSession();
  output.ok({ ok: true }, () => output.line('已退出，并删除本地会话文件。'));
}
