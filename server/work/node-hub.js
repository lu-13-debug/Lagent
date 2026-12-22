import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { normalizeCapabilityReport } from './sandbox-profiles.js';

/**
 * 本机执行节点：桌面端在自己的电脑上跑 CLI，把过程与结果回传给云端。
 *
 * 传输只用最朴素的 HTTP：
 *   节点注册 → 长轮询领任务 → 执行时上报快照 → 上报最终结果。
 * 不引入 WebSocket，是因为节点和服务器之间隔着 Nginx/Caddy，长轮询在任何代理下都能用。
 */

const JOB_KIND = 'node-job';
const NODE_JOB_STATUSES = ['queued', 'running', 'completed', 'failed', 'cancelled'];
const AGENT_ID = /^[a-z][a-z0-9_-]{0,39}$/;
const MAX_ACTIVITY = 40;
const MAX_NODES = 8;
const MAX_AGENTS = 12;
const MAX_PRODUCTS = 32;
const MAX_QUEUE = 32;
const MAX_FILE_PATHS = 100;
const MAX_WORKSPACES = 20;
const MAX_WORKSPACE_LENGTH = 500;
const NODE_FILE_TIMEOUT_MS = 30_000;
const NODE_SESSION_TIMEOUT_MS = 20_000;
export const NODE_TOKEN_TTL_MS = 180 * 24 * 60 * 60 * 1000;
export const NODE_IDLE_MS = 90_000;

// 项目路径可能来自 Windows，服务器跑在 Linux；只按字面归一化，不做 path.resolve。
const normalizeWorkspace = value => typeof value === 'string'
  ? value.trim().replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  : '';

function cleanFeatures(input) {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.filter(item => item === 'files' || item === 'files-list' || item === 'external-sessions'))];
}

// 节点在注册时上报自己允许执行的项目目录。只有声明过的目录才接受工单与文件请求；
// 旧版节点不上报时保持兼容（空集合 = 不限制），新版节点应尽可能显式上报。
function cleanWorkspaces(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  for (const raw of input) {
    const value = normalizeWorkspace(typeof raw === 'string' ? raw : '');
    if (!value || value.length > MAX_WORKSPACE_LENGTH || seen.has(value)) continue;
    seen.add(value);
    if (seen.size >= MAX_WORKSPACES) break;
  }
  return [...seen];
}

export function loadNodeSecret(dataDir, environment = process.env) {
  const explicit = typeof environment?.LAGENT_NODE_SECRET === 'string' ? environment.LAGENT_NODE_SECRET.trim() : '';
  if (explicit.length >= 16) return explicit;
  const file = path.join(dataDir, 'node-secret');
  try {
    const value = readFileSync(file, 'utf8').trim();
    if (value.length >= 32) return value;
  } catch { /* 首次启动还没有这个文件。 */ }
  const value = randomBytes(32).toString('hex');
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, value, { mode: 0o600 });
  } catch { /* 写不进去就只在本次进程内有效，节点会在重启后重新注册。 */ }
  return value;
}

export function signNodeToken(secret, { nodeId, userId, now = Date.now(), ttlMs = NODE_TOKEN_TTL_MS }) {
  const body = Buffer.from(JSON.stringify({ n: nodeId, u: userId, e: now + ttlMs })).toString('base64url');
  const signature = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

export function verifyNodeToken(secret, token, now = Date.now()) {
  if (typeof token !== 'string' || token.length > 4096) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const body = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1));
  const expected = Buffer.from(createHmac('sha256', secret).update(body).digest('base64url'));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (!payload || typeof payload.n !== 'string' || typeof payload.u !== 'string') return null;
  if (!Number.isFinite(payload.e) || payload.e < now) return null;
  return { nodeId: payload.n, userId: payload.u };
}

const text = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';

function cleanAgents(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const agents = [];
  for (const raw of input.slice(0, MAX_AGENTS)) {
    const id = typeof raw?.id === 'string' ? raw.id.trim().toLowerCase() : '';
    if (!AGENT_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    agents.push({
      id,
      name: text(raw?.name, 40).trim() || id,
      kind: text(raw?.kind, 20).trim() || 'cli',
      capabilities: Array.isArray(raw?.capabilities)
        ? raw.capabilities.filter(item => typeof item === 'string' && item.trim()).slice(0, 8).map(item => item.trim().slice(0, 40))
        : [],
      // 办公任务只派给明确声明支持 office 的节点；旧节点不上报时按仅代码处理。
      workspaceProfiles: Array.isArray(raw?.workspaceProfiles)
        ? [...new Set(raw.workspaceProfiles.filter(item => ['code', 'office', 'personal', 'auto'].includes(item)))]
        : (['code', 'office', 'personal', 'auto'].includes(raw?.workspaceProfile) ? [raw.workspaceProfile] : []),
      // 节点上报的任务画像；缺省按「本机执行」处理，云端不会误以为能在自己这里跑。
      executionLocation: ['local-node', 'cloud', 'either'].includes(raw?.executionLocation) ? raw.executionLocation : 'local-node',
      dataBoundary: ['local-only', 'cloud-ok'].includes(raw?.dataBoundary) ? raw.dataBoundary : 'local-only',
      ...(Array.isArray(raw?.domains) ? { domains: raw.domains.filter(item => typeof item === 'string').slice(0, 6) } : {}),
      ...(Array.isArray(raw?.deliverables) ? { deliverables: raw.deliverables.filter(item => typeof item === 'string').slice(0, 8) } : {}),
      ...(Number.isFinite(raw?.costTier) ? { costTier: Math.max(0, Math.min(3, Math.round(raw.costTier))) } : {}),
      ...(Number.isFinite(raw?.latencyTier) ? { latencyTier: Math.max(0, Math.min(3, Math.round(raw.latencyTier))) } : {})
    });
  }
  return agents;
}

// 节点上报的「本机已安装产品」：WorkBuddy、桌面版、没有适配器的 CLI 只做识别，
// 有适配器且节点能调起来的才带 executorId。
function cleanProducts(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const products = [];
  for (const raw of input.slice(0, MAX_PRODUCTS)) {
    const id = typeof raw?.id === 'string' ? raw.id.trim().toLowerCase() : '';
    if (!AGENT_ID.test(id) || seen.has(id)) continue;
    seen.add(id);
    const executorId = typeof raw?.executorId === 'string' ? raw.executorId.trim().toLowerCase() : '';
    const evidence = [];
    if (Array.isArray(raw?.evidence)) {
      for (const item of raw.evidence.slice(0, 12)) {
        const kind = text(item?.kind, 20).trim();
        if (!kind) continue;
        evidence.push({ kind, ...(item?.path ? { path: text(item.path, 300).trim() } : {}), ...(item?.target ? { target: text(item.target, 300).trim() } : {}) });
      }
    }
    products.push({
      id,
      name: text(raw?.name, 60).trim() || id,
      kind: text(raw?.kind, 20).trim() || 'cli',
      version: text(raw?.version, 40).trim(),
      command: text(raw?.command, 300).trim(),
      status: ['ready', 'needs_auth', 'error'].includes(raw?.status) ? raw.status : 'ready',
      executorId: AGENT_ID.test(executorId) ? executorId : '',
      ...(raw?.running === true ? { running: true } : {}),
      ...(raw?.discovered === true ? { discovered: true } : {}),
      ...(evidence.length ? { evidence } : {})
    });
  }
  return products;
}

export function createNodeHub({ store, registry, engine = null, now = Date.now, idleMs = NODE_IDLE_MS, offlineGraceMs = 0 }) {
  if (!store || typeof store.put !== 'function') throw new TypeError('节点中枢需要 store');
  if (!registry || typeof registry.register !== 'function') throw new TypeError('节点中枢需要支持动态注册的执行器表');
  const nodes = new Map();
  const jobs = new Map();
  const graceMs = Number.isFinite(offlineGraceMs) && offlineGraceMs > 0 ? offlineGraceMs : 0;
  // 文件请求不走执行器：服务器把 op 放进节点队列，节点读取后回传 JSON 或原始字节。
  const fileWaiters = new Map();
  // 外部会话正文按需从节点读取，不随摘要一起落到云端。
  const sessionWaiters = new Map();
  const jobKindOf = job => job?.kind === 'file' ? 'file' : job?.kind === 'session' ? 'session' : 'agent';
  const shortId = value => value.replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase() || 'node';

  const persist = job => {
    jobs.set(job.id, job);
    try { store.put(JOB_KIND, job); } catch { /* 落盘失败不该打断正在跑的任务。 */ }
  };
  const readJob = id => {
    if (typeof id !== 'string' || !id) return null;
    if (jobs.has(id)) return jobs.get(id);
    try {
      const row = store.get(JOB_KIND, id);
      if (row && row.id) { jobs.set(id, row); return row; }
    } catch { /* 忽略 */ }
    return null;
  };

  const taskOf = job => {
    const base = job.task && typeof job.task === 'object' ? job.task : {};
    return {
      ...base,
      id: job.id,
      ticketId: job.ticketId,
      executorId: job.executorId,
      status: job.status,
      // 服务端主动判失败（掉线、重启）时错误只写在 job 上，要一起带给引擎，工单才能显示原因。
      ...(typeof job.error === 'string' && job.error ? { error: job.error } : {}),
      activity: Array.isArray(job.activity) ? job.activity.slice(-MAX_ACTIVITY) : [],
      createdAt: base.createdAt || new Date(job.createdAt).toISOString(),
      updatedAt: new Date(job.updatedAt).toISOString()
    };
  };

  // 引擎是靠 store 里 task 的变更通知来回收执行器状态的（CLI 执行器自己就写这个表），
  // 节点任务只写 node-job 的话工单会一直停在「执行中」。所以每次进度变化都同步一份 task。
  const publishTask = job => {
    try { store.put('task', taskOf(job)); } catch { /* 通知写不进去不该打断本机任务。 */ }
  };

  // 从队列里取出第一份匹配的任务；执行与文件读取各有一个长轮询循环，不能互相抢任务。
  const takeQueued = (node, kind) => {
    for (let index = 0; index < node.queue.length; index += 1) {
      const job = readJob(node.queue[index]);
      if (!job || job.status !== 'queued') {
        node.queue.splice(index, 1);
        index -= 1;
        continue;
      }
      if (kind && jobKindOf(job) !== kind) continue;
      node.queue.splice(index, 1);
      job.status = 'running';
      job.startedAt = now();
      job.updatedAt = job.startedAt;
      persist(job);
      return job;
    }
    return null;
  };

  const settleWaiters = (node, kind) => {
    for (let index = 0; index < node.waiters.length; index += 1) {
      const waiter = node.waiters[index];
      if (waiter.kind && kind && waiter.kind !== kind) continue;
      const job = takeQueued(node, waiter.kind || kind);
      if (!job) continue;
      node.waiters.splice(index, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(job);
      return true;
    }
    return false;
  };

  // 远程节点只允许在注册时声明过的目录里执行；未声明时保持旧节点的兼容行为。
  // 节点上报的是「允许的根目录」，根目录下的子项目也应当可以执行；
  // 但不能把 /foo 当成 /foobar 的前缀。
  const workspaceDeclared = (node, wanted) => {
    if (!wanted || !node.allowedWorkspaces?.size) return false;
    if (node.allowedWorkspaces.has(wanted)) return true;
    for (const root of node.allowedWorkspaces) {
      if (wanted.startsWith(`${root}/`)) return true;
    }
    return false;
  };

  function assertWorkspaceAllowed(node, workspace) {
    const wanted = normalizeWorkspace(workspace);
    if (!wanted || !node.allowedWorkspaces?.size) return;
    if (workspaceDeclared(node, wanted)) return;
    throw Object.assign(new Error('该目录未在远程节点上登记，已拒绝执行'), { status: 403, code: 'NODE_WORKSPACE_NOT_MAPPED' });
  }

  function createRemoteExecutor(node, agent, executorId) {
    return {
      id: executorId,
      __nodeBacked: true,
      // 引擎用 nodeId 判断「这个项目是否属于这台电脑」，从而换用远程路径。
      nodeId: node.nodeId,
      name: `${agent.name}（本机）`,
      kind: agent.kind || 'cli',
      available: true,
      requiresDataset: false,
      capabilities: agent.capabilities,
      // 输入校验在节点上做：服务器只负责把引擎给的 executorInput 原样转发。
      validateInput: input => input && typeof input === 'object' ? input : { prompt: String(input ?? '') },
      defaultInput: value => ({ prompt: String(value ?? '') }),
      start(ticket, assignment, input) {
        if (node.closed) throw Object.assign(new Error('本机节点已断开'), { status: 503, code: 'NODE_OFFLINE' });
        if (node.queue.length >= MAX_QUEUE) throw Object.assign(new Error('本机节点任务队列已满'), { status: 429, code: 'NODE_BUSY' });
        const rawWorkspace = input?.executorInput?.workspace || input?.workspace;
        assertWorkspaceAllowed(node, rawWorkspace);
        const workspace = normalizeWorkspace(rawWorkspace);
        if (workspace) node.workspaces.add(workspace);
        const job = {
          id: `node-job-${randomUUID()}`,
          kind: 'agent',
          nodeId: node.nodeId,
          userId: node.userId,
          executorId,
          agentId: agent.id,
          ticketId: typeof ticket?.id === 'string' ? ticket.id : '',
          status: 'queued',
          input: input?.executorInput ?? input ?? {},
          activity: [],
          createdAt: now(),
          updatedAt: now()
        };
        persist(job);
        publishTask(job);
        node.queue.push(job.id);
        settleWaiters(node, 'agent');
        return taskOf(job);
      },
      get(taskId) {
        const job = readJob(taskId);
        return job && job.nodeId === node.nodeId ? taskOf(job) : null;
      },
      stop(task) {
        const job = readJob(task?.id);
        if (!job) return;
        job.status = 'cancelled';
        job.cancelledAt = now();
        job.updatedAt = job.cancelledAt;
        persist(job);
        publishTask(job);
      },
      close() { /* 节点断开时统一在 unregisterNode 里清理。 */ }
    };
  }

  function syncPolicy(ids, remove = false) {
    if (!engine || typeof engine.updatePolicy !== 'function' || !ids.length) return;
    try {
      const current = Array.isArray(engine.policy?.()?.allowedExecutors) ? engine.policy().allowedExecutors : [];
      const next = remove
        ? current.filter(id => !ids.includes(id))
        : [...new Set([...current, ...ids])];
      if (next.length !== current.length || next.some((id, index) => id !== current[index])) {
        engine.updatePolicy({ allowedExecutors: next });
      }
    } catch { /* 策略更新失败不影响节点本身可用。 */ }
  }

  function unregisterNode(nodeId, { reason = '节点已断开', preserveQueued = false } = {}) {
    const node = nodes.get(nodeId);
    if (!node) return false;
    node.closed = true;
    while (node.waiters.length) {
      const waiter = node.waiters.shift();
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    for (const waiters of [fileWaiters, sessionWaiters]) {
      for (const [jobId, waiter] of [...waiters]) {
        if (waiter.nodeId !== nodeId) continue;
        waiters.delete(jobId);
        clearTimeout(waiter.timer);
        waiter.reject(Object.assign(new Error('本机节点已离线'), { status: 503, code: 'NODE_OFFLINE' }));
      }
    }
    const executorIds = [...node.executors.values()];
    for (const executorId of executorIds) {
      try { registry.unregister(executorId); } catch { /* 忽略 */ }
    }
    // 被本机节点顶替掉的内置执行器（通常是「未安装」状态）要放回去，否则断开后它凭空消失。
    for (const [executorId, previous] of node.previous || []) {
      try { registry.register(previous); } catch { /* 已经有同名执行器就不覆盖 */ }
    }
    syncPolicy(executorIds, true);
    for (const jobId of node.queue) {
      const job = readJob(jobId);
      if (!job || job.status !== 'queued') continue;
      // 重连宽限期内保留排队任务，节点用同一 nodeId 重新注册后会重新领取；
      // 宽限期结束仍未回来，由清理器统一标为失败并给出明确原因。
      if (preserveQueued || graceMs > 0) {
        job.nodeOfflineAt = now();
        job.updatedAt = now();
        persist(job);
      } else {
        job.status = 'failed';
        job.error = reason;
        job.updatedAt = now();
        persist(job);
        if (jobKindOf(job) === 'agent') publishTask(job);
      }
    }
    nodes.delete(nodeId);
    return true;
  }

  function registerNode({ nodeId, userId, agents, detected, features, workspaces, fresh, capabilities, platform }) {
    if (typeof nodeId !== 'string' || !nodeId || nodeId.length > 80) throw Object.assign(new Error('节点 id 无效'), { status: 400 });
    if (typeof userId !== 'string' || !userId) throw Object.assign(new Error('节点缺少账号'), { status: 400 });
    const list = cleanAgents(agents);
    if (!list.length) throw Object.assign(new Error('节点没有上报任何可用 Agent'), { status: 400 });
    if (!nodes.has(nodeId) && nodes.size >= MAX_NODES) throw Object.assign(new Error('本账号连接的电脑已达上限'), { status: 429 });
    // 重新注册（令牌续期/服务重启）时不要把已排队任务判失败，下面会重新接回队列。
    unregisterNode(nodeId, { reason: '节点重新注册', preserveQueued: true });
    const node = {
      nodeId, userId,
      agents: [],
      detected: cleanProducts(detected),
      features: cleanFeatures(features),
      capabilities: normalizeCapabilityReport({ ...(capabilities && typeof capabilities === 'object' ? capabilities : {}), ...(platform ? { platform } : {}) }, { agents: list }),
      allowedWorkspaces: new Set(cleanWorkspaces(workspaces)),
      workspaces: new Set(),
      executors: new Map(), previous: new Map(), queue: [], waiters: [],
      lastSeen: now(), closed: false
    };
    for (const agent of list) {
      const existing = registry.resolve(agent.id);
      // 默认沿用原来的 id（claude-code / codex），界面上的图标、名称和策略都不用改。
      // 只有当同名执行器本来就可用（本地模式）或已被另一台电脑占用时，才退到带节点前缀的 id。
      let executorId = agent.id;
      if (existing && (existing.__nodeBacked || existing.available !== false)) {
        executorId = `node-${shortId(nodeId)}-${agent.id}`.slice(0, 40);
      }
      const occupant = registry.resolve(executorId);
      if (occupant) {
        node.previous.set(executorId, occupant);
        try { registry.unregister(executorId); } catch { continue; }
      }
      try {
        registry.register(createRemoteExecutor(node, agent, executorId));
      } catch { continue; }
      node.executors.set(agent.id, executorId);
      node.agents.push({ ...agent, executorId });
    }
    if (!node.agents.length) throw Object.assign(new Error('节点上报的 Agent 都无法注册'), { status: 409 });
    nodes.set(nodeId, node);
    // 服务重启或短暂断线后，把之前保留的排队任务接回同一节点的队列（旧的先跑）。
    try {
      const pending = store.list(JOB_KIND)
        .filter(job => job?.nodeId === nodeId && job.status === 'queued')
        .reverse();
      for (const job of pending) {
        const { nodeOfflineAt: _offlineAt, ...rest } = job;
        persist(rest);
        if (!node.queue.includes(rest.id)) node.queue.push(rest.id);
      }
    } catch { /* 任务表读不出来时放弃恢复，不阻塞注册。 */ }
    // 节点进程重启后，上一进程里「运行中」的任务已经没人执行了；明确失败，避免永远转圈。
    // fresh 只在新进程第一次注册时为 true，同一进程因令牌刷新重连不会误伤正在跑的任务。
    if (fresh === true) {
      try {
        for (const job of store.list(JOB_KIND)) {
          if (job?.nodeId !== nodeId || job.status !== 'running') continue;
          job.status = 'failed';
          job.error = '本机节点已重启，原任务中断，请重试';
          job.updatedAt = now();
          persist(job);
          if (jobKindOf(job) === 'agent') publishTask(job);
        }
      } catch { /* 清理失败不影响节点注册。 */ }
    }
    syncPolicy(node.agents.map(agent => agent.executorId));
    return { nodeId, agents: node.agents.map(agent => ({ ...agent })) };
  }

  // 用户在桌面端通过系统对话框选中的目录：节点用自身令牌追加到白名单。
  // 只增不减，避免误删正在使用的目录；数量上限与注册时一致。
  function updateWorkspaces(nodeId, input) {
    const node = nodes.get(nodeId);
    if (!node) return null;
    for (const item of cleanWorkspaces(input)) {
      if (node.allowedWorkspaces.size >= MAX_WORKSPACES) break;
      node.allowedWorkspaces.add(item);
    }
    return [...node.allowedWorkspaces];
  }

  function touch(nodeId) {
    const node = nodes.get(nodeId);
    if (!node) return null;
    node.lastSeen = now();
    return node;
  }

  function nextJob(nodeId, waitMs = 25_000, kind) {
    const node = touch(nodeId);
    if (!node) return Promise.resolve(null);
    const filter = kind === 'file' || kind === 'agent' || kind === 'session' ? kind : undefined;
    const payload = job => ({ job: publicJob(job), task: taskOf(job) });
    const job = takeQueued(node, filter);
    if (job) return Promise.resolve(payload(job));
    const wait = Number.isFinite(waitMs) ? Math.max(0, Math.min(waitMs, 30_000)) : 0;
    if (!wait) return Promise.resolve(null);
    return new Promise(resolve => {
      const entry = {
        kind: filter,
        timer: null,
        resolve: next => resolve(next ? payload(next) : null)
      };
      entry.timer = setTimeout(() => {
        const index = node.waiters.indexOf(entry);
        if (index >= 0) node.waiters.splice(index, 1);
        resolve(null);
      }, wait);
      entry.timer.unref?.();
      node.waiters.push(entry);
    });
  }

  // 节点只上报它实际跑过哪些工作区；服务器据此把「项目路径 → 本机节点」对上。
  function nodeForWorkspace(target) {
    const wanted = normalizeWorkspace(target);
    if (!wanted) return null;
    let found = null;
    for (const node of nodes.values()) {
      if (node.closed || !node.features.includes('files')) continue;
      const known = workspaceDeclared(node, wanted) || node.workspaces.has(wanted) || (() => {
        try {
          return store.list(JOB_KIND).some(job => job?.nodeId === node.nodeId
            && normalizeWorkspace(job.input?.workspace || job.input?.executorInput?.workspace || job.file?.workspace) === wanted);
        } catch { return false; }
      })();
      if (!known) continue;
      if (!found || node.lastSeen > found.lastSeen) found = node;
    }
    return found ? { nodeId: found.nodeId } : null;
  }

  // 按工作区 + 能力 + 执行位置选节点：工作区不匹配、能力不足、离线都不会被「就近」顶替。
  function nodeForTask({ workspace = '', capabilities = [], executionLocation = 'local-node', workspaceProfile = 'auto' } = {}) {
    const wanted = normalizeWorkspace(workspace);
    const needed = [...new Set((Array.isArray(capabilities) ? capabilities : [])
      .filter(item => typeof item === 'string').map(item => item.trim().toLowerCase()).filter(Boolean))];
    let found = null;
    for (const node of nodes.values()) {
      if (node.closed) continue;
      if (wanted) {
        const known = workspaceDeclared(node, wanted) || node.workspaces.has(wanted) || (() => {
          try {
            return store.list(JOB_KIND).some(job => job?.nodeId === node.nodeId
              && normalizeWorkspace(job.input?.workspace || job.input?.executorInput?.workspace || job.file?.workspace) === wanted);
          } catch { return false; }
        })();
        if (!known) continue;
      }
      if (workspaceProfile === 'office' && !node.agents.some(agent => Array.isArray(agent.workspaceProfiles) && agent.workspaceProfiles.includes('office'))) continue;
      const eligible = node.agents.filter(agent =>
        (!executionLocation || agent.executionLocation === executionLocation || agent.executionLocation === 'either')
        && needed.every(capability => (agent.capabilities || []).some(item => String(item).toLowerCase() === capability)));
      if (!eligible.length) continue;
      if (!found || node.lastSeen > found.lastSeen) found = node;
    }
    return found ? { nodeId: found.nodeId } : null;
  }

  // 让节点读取项目文件。describe 返回条目，list 列目录，search 搜文件名，preview 返回预览 JSON，
  // read 通过上传接口回传原始字节。
  function requestFile(nodeId, input = {}, timeoutMs = NODE_FILE_TIMEOUT_MS) {
    const node = touch(nodeId);
    if (!node) throw Object.assign(new Error('本机节点已离线'), { status: 503, code: 'NODE_OFFLINE' });
    if (!node.features.includes('files')) throw Object.assign(new Error('本机节点版本过旧，暂不支持文件回传'), { status: 409, code: 'NODE_FILES_UNSUPPORTED' });
    if (['list', 'search'].includes(input?.op) && !node.features.includes('files-list')) {
      throw Object.assign(new Error('那台电脑上的 Lagent 版本过旧，请更新后再浏览项目文件'), { status: 409, code: 'NODE_FILES_UNSUPPORTED' });
    }
    const op = ['describe', 'preview', 'read', 'list', 'search'].includes(input?.op) ? input.op : '';
    const workspace = typeof input?.workspace === 'string' ? input.workspace.trim() : '';
    if (!op || !workspace) throw Object.assign(new Error('文件请求参数无效'), { status: 400 });
    assertWorkspaceAllowed(node, workspace);
    const file = { op, workspace };
    if (op === 'describe') {
      file.paths = Array.isArray(input.paths) ? input.paths.filter(item => typeof item === 'string' && item).slice(0, MAX_FILE_PATHS) : [];
      if (!file.paths.length) throw Object.assign(new Error('文件请求参数无效'), { status: 400 });
    } else if (op === 'list') {
      // 空路径代表项目根目录。
      file.path = typeof input.path === 'string' ? input.path : '';
    } else if (op === 'search') {
      file.query = typeof input.query === 'string' ? input.query.trim().slice(0, 200) : '';
      if (!file.query) throw Object.assign(new Error('文件请求参数无效'), { status: 400 });
    } else {
      file.path = typeof input.path === 'string' ? input.path : '';
      if (!file.path) throw Object.assign(new Error('文件请求参数无效'), { status: 400 });
    }
    if (node.queue.length >= MAX_QUEUE) throw Object.assign(new Error('本机节点任务队列已满'), { status: 429, code: 'NODE_BUSY' });
    const job = {
      id: `node-file-${randomUUID()}`,
      kind: 'file',
      nodeId: node.nodeId,
      userId: node.userId,
      executorId: 'node-file',
      agentId: 'file',
      ticketId: '',
      file,
      status: 'queued',
      activity: [],
      createdAt: now(),
      updatedAt: now()
    };
    persist(job);
    node.queue.push(job.id);
    settleWaiters(node, 'file');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!fileWaiters.delete(job.id)) return;
        const latest = readJob(job.id);
        if (latest && latest.status === 'queued') {
          latest.status = 'failed';
          latest.error = '本机节点没有及时返回文件';
          latest.updatedAt = now();
          persist(latest);
        }
        reject(Object.assign(new Error('本机节点没有及时返回文件'), { status: 504, code: 'NODE_FILE_TIMEOUT' }));
      }, Math.max(1000, Math.min(Number.isFinite(timeoutMs) ? timeoutMs : NODE_FILE_TIMEOUT_MS, 120_000)));
      timer.unref?.();
      fileWaiters.set(job.id, { resolve, reject, timer, nodeId: node.nodeId });
    });
  }

  // 让本机节点按需返回外部会话正文；摘要由节点主动上报，正文不落云端存储。
  function requestSession(nodeId, input = {}, timeoutMs = NODE_SESSION_TIMEOUT_MS) {
    const node = touch(nodeId);
    if (!node) throw Object.assign(new Error('本机节点已离线'), { status: 503, code: 'NODE_OFFLINE' });
    if (!node.features.includes('external-sessions')) throw Object.assign(new Error('本机节点未开启外部会话，请在那台电脑设置 LAGENT_EXTERNAL_SESSIONS=1 后重启 Lagent'), { status: 409, code: 'NODE_SESSIONS_UNSUPPORTED' });
    const id = typeof input?.id === 'string' ? input.id.trim().slice(0, 160) : '';
    const limit = Math.min(200, Math.max(1, Number(input?.limit) || 100));
    if (!id) throw Object.assign(new Error('会话请求参数无效'), { status: 400 });
    if (node.queue.length >= MAX_QUEUE) throw Object.assign(new Error('本机节点任务队列已满'), { status: 429, code: 'NODE_BUSY' });
    const job = {
      id: `node-session-${randomUUID()}`,
      kind: 'session',
      nodeId: node.nodeId,
      userId: node.userId,
      executorId: 'node-session',
      agentId: 'session',
      ticketId: '',
      session: { op: 'messages', id, limit },
      status: 'queued',
      activity: [],
      createdAt: now(),
      updatedAt: now()
    };
    persist(job);
    node.queue.push(job.id);
    settleWaiters(node, 'session');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!sessionWaiters.delete(job.id)) return;
        const latest = readJob(job.id);
        if (latest && latest.status === 'queued') {
          latest.status = 'failed';
          latest.error = '本机节点没有及时返回会话内容';
          latest.updatedAt = now();
          persist(latest);
        }
        reject(Object.assign(new Error('本机节点没有及时返回会话内容'), { status: 504, code: 'NODE_SESSION_TIMEOUT' }));
      }, Math.max(1000, Math.min(Number.isFinite(timeoutMs) ? timeoutMs : NODE_SESSION_TIMEOUT_MS, 60_000)));
      timer.unref?.();
      sessionWaiters.set(job.id, { resolve, reject, timer, nodeId: node.nodeId });
    });
  }

  // 节点把原始文件 POST 上来后，由路由落盘，再把临时文件交给等待中的手机请求。
  function deliverFile(nodeId, jobId, file, cleanup) {
    const node = touch(nodeId);
    const job = readJob(jobId);
    if (!node || !job || job.nodeId !== nodeId || job.kind !== 'file') { cleanup?.(); return false; }
    const waiter = fileWaiters.get(jobId);
    if (!waiter) { cleanup?.(); return false; }
    fileWaiters.delete(jobId);
    clearTimeout(waiter.timer);
    job.status = 'completed';
    job.updatedAt = now();
    persist(job);
    waiter.resolve({ ...file, cleanup });
    return true;
  }

  function publicJob(job) {
    return {
      id: job.id,
      kind: jobKindOf(job),
      ...(job.kind === 'file' ? { file: job.file } : {}),
      ...(job.kind === 'session' ? { session: job.session } : {}),
      executorId: job.executorId,
      agentId: job.agentId,
      ticketId: job.ticketId,
      input: job.input,
      createdAt: job.createdAt
    };
  }

  function updateJob(nodeId, jobId, patch) {
    const node = touch(nodeId);
    if (!node) return null;
    const job = readJob(jobId);
    if (!job || job.nodeId !== nodeId) return null;
    const status = NODE_JOB_STATUSES.includes(patch?.status) ? patch.status : job.status;
    const reported = patch?.task && typeof patch.task === 'object' ? patch.task : null;
    const activity = Array.isArray(reported?.activity) ? reported.activity.slice(-MAX_ACTIVITY) : job.activity;
    const next = {
      ...job,
      status: job.status === 'cancelled' ? 'cancelled' : status,
      activity,
      ...(reported ? { task: { ...reported, id: job.id, ticketId: job.ticketId } } : {}),
      updatedAt: now()
    };
    persist(next);
    if (jobKindOf(job) === 'agent') publishTask(next);
    if (job.kind === 'file' && ['completed', 'failed', 'cancelled'].includes(next.status)) {
      const waiter = fileWaiters.get(job.id);
      if (waiter) {
        fileWaiters.delete(job.id);
        clearTimeout(waiter.timer);
        if (next.status === 'completed') waiter.resolve(patch?.result && typeof patch.result === 'object' ? patch.result : {});
        else waiter.reject(Object.assign(new Error(typeof patch?.error === 'string' && patch.error.trim() ? patch.error.slice(0, 300) : '本机读取文件失败'), { status: 422, code: 'NODE_FILE_FAILED' }));
      }
    }
    if (job.kind === 'session' && ['completed', 'failed', 'cancelled'].includes(next.status)) {
      const waiter = sessionWaiters.get(job.id);
      if (waiter) {
        sessionWaiters.delete(job.id);
        clearTimeout(waiter.timer);
        if (next.status === 'completed') waiter.resolve(patch?.result && typeof patch.result === 'object' ? patch.result : null);
        else waiter.reject(Object.assign(new Error(typeof patch?.error === 'string' && patch.error.trim() ? patch.error.slice(0, 300) : '本机读取会话内容失败'), { status: 422, code: 'NODE_SESSION_FAILED' }));
      }
    }
    return { status: next.status, cancelled: next.status === 'cancelled' };
  }

  function hasNodes() { return nodes.size > 0; }
  function listNodes() {
    return [...nodes.values()].map(node => ({
      nodeId: node.nodeId,
      lastSeen: node.lastSeen,
      agents: node.agents.map(agent => ({ ...agent })),
      detected: (node.detected || []).map(product => ({ ...product })),
      features: [...node.features],
      capabilities: node.capabilities ? { ...node.capabilities } : null,
      workspaces: [...node.allowedWorkspaces]
    }));
  }

  // 宽限期结束后，仍无人领取的排队任务标失败；已经重新连接的节点会先清除 nodeOfflineAt。
  function expireOfflineJobs() {
    if (!graceMs) return;
    const cutoff = now() - graceMs;
    try {
      for (const job of store.list(JOB_KIND)) {
        if (job?.status !== 'queued' || !Number.isFinite(job.nodeOfflineAt) || job.nodeOfflineAt > cutoff) continue;
        job.status = 'failed';
        job.error = '本机节点离线超时，任务未执行';
        job.updatedAt = now();
        persist(job);
        if (jobKindOf(job) === 'agent') publishTask(job);
      }
    } catch { /* 任务表不可读时下个周期再试。 */ }
  }

  const sweeper = setInterval(() => {
    const cutoff = now() - idleMs;
    for (const node of [...nodes.values()]) {
      if (node.lastSeen < cutoff) unregisterNode(node.nodeId, { reason: '本机节点已离线' });
    }
    expireOfflineJobs();
  }, Math.max(5000, Math.min(30_000, idleMs)));
  sweeper.unref?.();

  return {
    registerNode,
    updateWorkspaces,
    unregisterNode,
    nextJob,
    updateJob,
    nodeForWorkspace,
    nodeForTask,
    requestFile,
    deliverFile,
    requestSession,
    hasNodes,
    listNodes,
    expireOfflineJobs,
    getJob: id => readJob(id),
    close() {
      clearInterval(sweeper);
      // 配置了宽限期时，服务重启前的排队任务留给节点重连后继续；否则沿用旧的立即失败行为。
      for (const node of [...nodes.values()]) unregisterNode(node.nodeId, { reason: '服务关闭', preserveQueued: Boolean(graceMs) });
    }
  };
}
