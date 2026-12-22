#!/usr/bin/env node
/**
 * 本机执行节点。
 *
 * 由桌面端在连接云端服务后拉起：扫描本机装了哪些 CLI Agent，注册到账号下，
 * 然后长轮询领任务，在本机执行，把过程与结果回传。执行部分直接复用
 * server/work/executors 里的 CLI 封装，行为与本地模式完全一致。
 *
 * 环境变量：
 *   LAGENT_NODE_URL        服务根地址，例如 https://lagent.site
 *   LAGENT_NODE_COOKIE     登录后的 Cookie 头，只在注册时用一次
 *   LAGENT_NODE_STATE      节点状态目录（存 nodeId / token）
 *   LAGENT_NODE_WORKSPACE  默认工作目录，默认 ~/Lagent Workspace
 *   LAGENT_NODE_WORKSPACES 额外允许的工作目录，按系统路径分隔符（Windows 为 ;）拆开
 *   LAGENT_NODE_PAIRING_CODE 首次注册的配对码；也可以写到 <stateDir>/pairing-code.txt
 */
import { mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createNodeAgentExecutors } from './node-agents.mjs';
import { loadCustomClis } from '../server/work/custom-cli.js';
import { createProviderRegistry } from '../server/work/providers.js';
import { createProjectFiles } from '../server/work/project-files.js';

const origin = String(process.env.LAGENT_NODE_URL || '').replace(/\/+$/, '');
// 外部 Agent 会话桥接默认关闭；打开后节点扫描本机会话摘要上报，正文按需从本机读取。
const externalSessionsFlag = /^(?:1|true|on)$/i.test(String(process.env.LAGENT_EXTERNAL_SESSIONS || '').trim());
const stateDir = process.env.LAGENT_NODE_STATE || path.join(homedir(), '.lagent-node');
const workspace = process.env.LAGENT_NODE_WORKSPACE || path.join(homedir(), 'Lagent Workspace');
// 声明允许派发的工作区：主电脑只能把项目绑定到这些目录，节点拒绝其它路径。
// 用户在桌面端系统对话框里选中的目录会由主进程写进 workspaces.json，这里每次注册都重读，
// 重启或令牌续期时不会把新目录丢掉。
const baseWorkspaces = [...new Set([
  workspace,
  ...String(process.env.LAGENT_NODE_WORKSPACES || '').split(path.delimiter)
].map(item => String(item || '').trim()).filter(Boolean))];
const workspaceFile = path.join(stateDir, 'workspaces.json');
function declaredWorkspaces() {
  let approved = [];
  try {
    const value = JSON.parse(readFileSync(workspaceFile, 'utf8'));
    if (Array.isArray(value)) approved = value.filter(item => typeof item === 'string' && item.trim());
  } catch { /* 还没登记过目录 */ }
  return [...new Set([...baseWorkspaces, ...approved.map(item => item.trim())])];
}
const pairingFile = path.join(stateDir, 'pairing-code.txt');
const stateFile = path.join(stateDir, 'node-state.json');
const pidFile = path.join(stateDir, 'node.pid');
// 每个进程只把第一次成功注册标记成 fresh；之后的令牌刷新重连不算重启。
let registeredOnce = false;
// 上次注册时使用的登录会话；桌面端换账号后这里会变，节点需要重新注册到新账号。
let registeredCookie = '';
const log = (...args) => console.log(new Date().toISOString(), ...args);

// 单实例锁：pid 文件里记着还活着的节点，新进程直接退出，交给旧节点继续领任务。
function acquireNodeLock() {
  try {
    const previous = Number(readFileSync(pidFile, 'utf8').trim());
    if (Number.isSafeInteger(previous) && previous > 0 && previous !== process.pid) {
      try { process.kill(previous, 0); return false; } catch { /* 旧进程已退出，接管锁 */ }
    }
  } catch { /* 没有锁文件 */ }
  try { writeFileSync(pidFile, String(process.pid)); } catch { /* 锁不可写时仍继续运行 */ }
  return true;
}

function releaseNodeLock() {
  try {
    if (readFileSync(pidFile, 'utf8').trim() === String(process.pid)) unlinkSync(pidFile);
  } catch { /* 已被清理 */ }
}

process.on('exit', releaseNodeLock);

if (!origin) {
  console.error('缺少 LAGENT_NODE_URL');
  process.exit(1);
}

mkdirSync(stateDir, { recursive: true });
try { mkdirSync(workspace, { recursive: true }); } catch { /* 用默认目录失败时下面会报错。 */ }

// CLI 执行器需要一个能按 kind/id 存取任务的 store；节点只在内存里保留任务。
const tasks = new Map();
const store = {
  put: (kind, body) => { tasks.set(`${kind}:${body.id}`, body); return body; },
  get: (kind, id) => tasks.get(`${kind}:${id}`) || undefined
};

// Claude Code / Codex 有专门的结构化解析；其余（opencode、dsh、gemini 等）用通用适配器。
// WorkBuddy 也一并注册：不注册的话，用户电脑上装了也无法从手机或云端派活。
const customCliFile = process.env.LAGENT_CUSTOM_CLI_FILE || path.join(stateDir, 'custom-cli.json');
const executors = createNodeAgentExecutors({ store, cwd: workspace, customClis: loadCustomClis(customCliFile) });
const agents = executors
  .filter(executor => executor.available)
  .map(executor => ({ id: executor.id, name: executor.name, kind: executor.kind, capabilities: executor.capabilities || [], executionLocation: 'local-node', workspaceProfiles: ['code', 'personal', 'auto'] }));

if (!agents.length) {
  log('本机没有检测到可用的 CLI Agent（claude / codex），节点退出。');
  process.exit(0);
}
log(`检测到本机 Agent：${agents.map(agent => agent.name).join('、')}；工作目录：${workspace}`);

let externalSessionService = null;
if (externalSessionsFlag) {
  try {
    const { createExternalSessionService } = await import('../server/work/external-sessions/index.js');
    externalSessionService = createExternalSessionService({ env: process.env });
    if (!externalSessionService.enabled) externalSessionService = null;
  } catch (error) {
    log(`外部会话扫描初始化失败：${error?.message || error}`);
    externalSessionService = null;
  }
}
if (externalSessionService) log('外部会话桥接已启用：摘要会上报，正文按需从本机读取。');

// 云端探测跑在服务器上，看不到这台电脑装了什么。节点用同一套探测在本机跑一遍，
// 把「装了但暂时没有可调用适配器」的产品（WorkBuddy、桌面版、仅识别的 CLI）也报上去。
const providerRegistry = createProviderRegistry({ env: process.env });
const detectedProducts = (async () => {
  try {
    const snapshots = await providerRegistry.snapshots({ force: true });
    const products = snapshots.filter(item => item.installed).map(item => ({
      id: item.id,
      name: item.name,
      kind: item.kind,
      version: item.version || '',
      command: item.command || '',
      status: item.status === 'ready' ? 'ready' : item.status,
      // 只有这台电脑真的能调起来的才给执行器 id；WorkBuddy 这类桌面产品只做识别。
      executorId: executors.some(executor => executor.id === item.executorId) ? item.executorId : ''
    }));
    if (products.length) log(`本机已安装的产品：${products.map(product => product.name).join('、')}`);
    return products;
  } catch (error) {
    log(`本机产品探测失败：${error?.message || error}`);
    return [];
  }
})();

function readState() {
  try {
    const value = JSON.parse(readFileSync(stateFile, 'utf8'));
    if (value && typeof value.token === 'string' && typeof value.nodeId === 'string') return value;
  } catch { /* 首次启动没有状态文件。 */ }
  return null;
}

function saveState(state) {
  try { writeFileSync(stateFile, JSON.stringify(state, null, 2), { mode: 0o600 }); } catch { /* 写不进去就每次重新注册。 */ }
}

// 登录凭据由桌面端写到这个文件里：用户可能在节点启动后才登录，所以每次注册都重新读。
function readCookie() {
  try {
    const value = readFileSync(path.join(stateDir, 'session-cookie.txt'), 'utf8').trim();
    if (value) return value;
  } catch { /* 还没登录 */ }
  return String(process.env.LAGENT_NODE_COOKIE || '');
}

function readPairingCode() {
  try {
    const value = readFileSync(pairingFile, 'utf8').trim();
    if (value) return value;
  } catch { /* 没有配对码文件，看环境变量。 */ }
  return String(process.env.LAGENT_NODE_PAIRING_CODE || '').trim();
}

async function postRegister(payload, headers = {}) {
  return fetch(`${origin}/api/node/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(payload)
  });
}

async function acceptRegistration(response) {
  if (!response.ok) return null;
  const body = await response.json().catch(() => null);
  if (typeof body?.nodeId !== 'string' || typeof body?.token !== 'string') return null;
  const state = { nodeId: body.nodeId, token: body.token };
  saveState(state);
  registeredOnce = true;
  return state;
}

async function register(previous) {
  // fresh 只在新进程的第一次注册时上报：服务端据此把上一进程遗留的「运行中」任务标失败。
  const features = ['files', 'files-list', ...(externalSessionService ? ['external-sessions'] : [])];
  const base = { agents, detected: await detectedProducts, features, workspaces: declaredWorkspaces(), ...(registeredOnce ? {} : { fresh: true }) };
  // 注册时永远带上桌面端当前登录会话：换了账号后服务端才能把节点转到新账号，而不是继续用旧令牌。
  const cookie = readCookie();
  registeredCookie = cookie;
  const sessionHeader = cookie ? { cookie } : {};
  // 1. 已有令牌：续注册保持同一个 nodeId，服务端会把离线期间排队的任务接回队列。
  if (previous?.token) {
    const response = await postRegister(base, { authorization: `Bearer ${previous.token}`, ...sessionHeader });
    const state = await acceptRegistration(response);
    if (state) {
      log(`节点已重连：${state.nodeId}`);
      return state;
    }
    if (response.status !== 401) {
      throw new Error(`注册失败：HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
    }
    log('节点令牌已失效，尝试配对码或登录会话');
    try { unlinkSync(stateFile); } catch { /* 状态文件可能已不存在 */ }
  }
  // 2. 配对码：第二台电脑第一次接入时用，主电脑生成一次即可。
  const pairingCode = readPairingCode();
  if (pairingCode) {
    const response = await postRegister({ ...base, pairingCode });
    if (response.status === 401) throw new Error('配对码无效或已过期，请在主电脑重新生成');
    const state = await acceptRegistration(response);
    if (!state) throw new Error(`注册失败：HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
    try { unlinkSync(pairingFile); } catch { /* 环境变量提供的配对码没有文件 */ }
    log(`节点已用配对码注册：${state.nodeId}`);
    return state;
  }
  // 3. 本机登录会话：本地服务不需要登录；云端没登录时返回 401，外层隔一会儿重试。
  const response = await postRegister(base, cookie ? { cookie } : {});
  const state = await acceptRegistration(response);
  if (!state) throw new Error(`注册失败：HTTP ${response.status} ${(await response.text()).slice(0, 200)}`);
  log(`节点已注册：${state.nodeId}`);
  return state;
}

async function call(pathname, init = {}, state) {
  const response = await fetch(`${origin}${pathname}`, {
    ...init,
    headers: { ...(init.headers || {}), authorization: `Bearer ${state.token}`, 'content-type': 'application/json' }
  });
  return response;
}

const signature = task => `${task?.status || ''}|${Array.isArray(task?.activity) ? task.activity.length : 0}|${Array.isArray(task?.activity) ? (task.activity.at(-1)?.text || '').length : 0}`;

async function report(state, jobId, status, task, extra = {}) {
  const payload = {
    status,
    ...(task ? { task: { ...task, id: jobId } } : {}),
    ...extra
  };
  const response = await call(`/api/node/jobs/${encodeURIComponent(jobId)}`, { method: 'POST', body: JSON.stringify(payload) }, state);
  if (!response.ok) return { ok: false, status: response.status };
  return { ok: true, ...(await response.json()) };
}

function startJob(job) {
  const executor = executors.find(item => item.id === job.agentId);
  if (!executor) throw new Error(`本机没有执行器 ${job.agentId}`);
  const ticket = { id: job.ticketId || job.id, command: '' };
  const assignment = { id: job.id };
  return executor.start(ticket, assignment, { executorInput: job.input || {} });
}

// 文件请求与 Agent 执行分开：长任务正在跑时，手机仍能预览和下载项目文件。
function describeNodeFiles(service, paths) {
  const groups = new Map();
  for (const filePath of Array.isArray(paths) ? paths : []) {
    if (typeof filePath !== 'string' || !filePath) continue;
    const slash = filePath.lastIndexOf('/');
    const dir = slash < 0 ? '' : filePath.slice(0, slash);
    if (!groups.has(dir)) groups.set(dir, new Set());
    groups.get(dir).add(filePath);
  }
  const found = new Map();
  for (const [dir, members] of groups) {
    try {
      const listing = service.list('node', dir);
      for (const entry of Array.isArray(listing?.entries) ? listing.entries : []) {
        if (!members.has(entry.path) || entry.type !== 'file' || entry.locked) continue;
        found.set(entry.path, entry);
      }
    } catch { /* 文件已删除或目录不可读。 */ }
  }
  return [...groups.values()].flatMap(members => [...members]).map(item => found.get(item)).filter(Boolean);
}

async function runFileJob(state, job) {
  const file = job.file || {};
  try {
    const service = createProjectFiles({ getProject: () => ({ id: 'node', path: String(file.workspace || '') }) });
    if (file.op === 'read') {
      const source = service.file('node', file.path);
      const bytes = readFileSync(source.absolute);
      const response = await fetch(`${origin}/api/node/files/${encodeURIComponent(job.id)}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${state.token}`,
          'content-type': 'application/octet-stream',
          'x-lagent-name': encodeURIComponent(source.name),
          'x-lagent-mime': source.mime
        },
        body: bytes
      });
      if (!response.ok) throw new Error(`文件上传失败：HTTP ${response.status}`);
      log(`已回传文件 ${source.name}（${bytes.length} 字节）`);
      return;
    }
    const result = file.op === 'describe'
      ? { entries: describeNodeFiles(service, file.paths) }
      : file.op === 'list'
        ? service.list('node', file.path || '')
        : file.op === 'search'
          ? service.search('node', file.query)
          : await service.preview('node', file.path);
    const response = await call(`/api/node/jobs/${encodeURIComponent(job.id)}`, {
      method: 'POST', body: JSON.stringify({ status: 'completed', result })
    }, state);
    if (!response.ok) throw new Error(`文件结果回传失败：HTTP ${response.status}`);
  } catch (error) {
    try {
      await call(`/api/node/jobs/${encodeURIComponent(job.id)}`, {
        method: 'POST', body: JSON.stringify({ status: 'failed', error: error?.message || '文件读取失败' })
      }, state);
    } catch { /* 节点已断开时服务器会自行超时。 */ }
    log(`文件请求 ${job.id} 失败：${error?.message || error}`);
  }
}

async function runJob(state, job) {
  let task;
  try {
    task = startJob(job);
  } catch (error) {
    await report(state, job.id, 'failed', { id: job.id, ticketId: job.ticketId, status: 'failed', error: error?.message || '本机启动失败', activity: [] });
    log(`任务 ${job.id} 启动失败：${error?.message || error}`);
    return;
  }
  log(`开始执行任务 ${job.id}（${job.agentId}）`);
  let last = '';
  let cancelled = false;
  while (!cancelled) {
    await new Promise(resolve => setTimeout(resolve, 900));
    const current = executors.find(item => item.id === job.agentId)?.get(job.id) || task;
    const status = current?.status || 'running';
    const mark = signature(current);
    if (mark !== last) {
      last = mark;
      const result = await report(state, job.id, status, current);
      if (result.cancelled) {
        cancelled = true;
        try { executors.find(item => item.id === job.agentId)?.stop(current); } catch { /* 已经停了 */ }
      }
    }
    if (['completed', 'failed', 'cancelled'].includes(status)) {
      log(`任务 ${job.id} 结束：${status}`);
      return;
    }
  }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function main() {
  // 窗口退出后节点继续驻留；再次打开应用时用 pid 锁复用它，避免同一账号起两个节点。
  if (!acquireNodeLock()) {
    console.error(`已有本机执行节点在运行（pid ${readFileSync(pidFile, 'utf8').trim()}），本次启动退出。`);
    process.exit(0);
  }
  let state = readState();
  let refreshing = null;
  const ensureState = async () => {
    if (state) return state;
    if (!refreshing) {
      refreshing = (async () => {
        while (!state) {
          try { state = await register(state || readState()); }
          catch (error) {
            log(`等待注册：${error?.message || error}`);
            await sleep(10_000);
          }
        }
        return state;
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  };
  await ensureState();

  // 桌面端换账号后会话 cookie 会变；节点继续用旧令牌会挂在看不见的账号下。
  const cookieWatch = setInterval(() => {
    const current = readCookie();
    if (!current || current === registeredCookie) return;
    registeredCookie = current;
    log('登录账号已变化，重新注册本机节点');
    state = null;
  }, 30_000);
  cookieWatch.unref();

  // 第二个长轮询只领文件请求，避免 Agent 长任务把手机预览卡住。
  const fileLoop = async () => {
    for (;;) {
      const current = await ensureState();
      let response;
      try {
        response = await call('/api/node/next?wait=25&kind=file', { method: 'GET' }, current);
      } catch {
        await sleep(3000);
        continue;
      }
      if (response.status === 401 || response.status === 409) { state = null; continue; }
      if (response.status === 204) continue;
      if (!response.ok) { await sleep(3000); continue; }
      const body = await response.json().catch(() => null);
      if (body?.job?.kind === 'file') await runFileJob(current, body.job);
    }
  };
  void fileLoop();

  // 外部会话摘要上报：服务端的列表/进度读这份快照，正文不在这里上传。
  const externalSessionsLoop = async () => {
    if (!externalSessionService) return;
    for (;;) {
      const current = await ensureState();
      try {
        const scanned = externalSessionService.scan({ force: false });
        if (scanned.enabled) {
          const response = await call('/api/node/external-sessions', {
            method: 'POST', body: JSON.stringify({ sessions: scanned.sessions, generatedAt: scanned.generatedAt })
          }, current);
          if (response.status === 401 || response.status === 409) state = null;
        }
      } catch (error) {
        log(`上报外部会话失败：${error?.message || error}`);
      }
      await sleep(8000);
    }
  };
  void externalSessionsLoop();

  // 外部会话正文按需读取：请求来自云端页面的消息查看，结果只走任务回传。
  const runSessionJob = async (current, job) => {
    const request = job.session || {};
    try {
      if (!externalSessionService) throw new Error('这台电脑未开启外部会话读取');
      if (request.op !== 'messages') throw new Error('不支持的会话请求');
      const result = externalSessionService.messages(request.id, { limit: request.limit });
      if (!result) throw new Error('会话不存在或已被清理');
      const response = await call(`/api/node/jobs/${encodeURIComponent(job.id)}`, {
        method: 'POST', body: JSON.stringify({ status: 'completed', result })
      }, current);
      if (!response.ok) throw new Error(`会话结果回传失败：HTTP ${response.status}`);
    } catch (error) {
      try {
        await call(`/api/node/jobs/${encodeURIComponent(job.id)}`, {
          method: 'POST', body: JSON.stringify({ status: 'failed', error: error?.message || '读取会话失败' })
        }, current);
      } catch { /* 节点已断开时服务器会自行超时。 */ }
      log(`会话请求 ${job.id} 失败：${error?.message || error}`);
    }
  };
  const sessionLoop = async () => {
    if (!externalSessionService) return;
    for (;;) {
      const current = await ensureState();
      let response;
      try {
        response = await call('/api/node/next?wait=25&kind=session', { method: 'GET' }, current);
      } catch {
        await sleep(3000);
        continue;
      }
      if (response.status === 401 || response.status === 409) { state = null; continue; }
      if (response.status === 204) continue;
      if (!response.ok) { await sleep(3000); continue; }
      const body = await response.json().catch(() => null);
      if (body?.job?.kind === 'session') await runSessionJob(current, body.job);
    }
  };
  void sessionLoop();

  for (;;) {
    const current = await ensureState();
    let response;
    try {
      response = await call('/api/node/next?wait=25&kind=agent', { method: 'GET' }, current);
    } catch (error) {
      log(`连接服务失败：${error?.message || error}`);
      await new Promise(resolve => setTimeout(resolve, 5000));
      continue;
    }
    if (response.status === 401 || response.status === 409) {
      log('节点令牌失效，重新注册');
      state = null;
      continue;
    }
    if (response.status === 204) continue;
    if (!response.ok) {
      log(`领任务失败：HTTP ${response.status}`);
      await new Promise(resolve => setTimeout(resolve, 5000));
      continue;
    }
    const body = await response.json().catch(() => null);
    if (!body?.job) continue;
    await runJob(current, body.job);
  }
}

process.on('SIGTERM', () => process.exit(0));
process.on('SIGINT', () => process.exit(0));
main().catch(error => {
  console.error(error);
  process.exit(1);
});
