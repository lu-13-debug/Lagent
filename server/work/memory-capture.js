import { deriveFailureLesson } from './project-memory.js';
import { isKeyChange } from './prompt-refiner.js';

// P0 候选抽取：把一次 run 的结论压成「规则 + 证据 + 陷阱」。
// 只读 run-event 的事件段做 provenance；没有事件段就不入库。
const text = (value, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const fileList = (files, max = 60) => (Array.isArray(files)
  ? files.filter(file => typeof file === 'string' && file.trim()).slice(0, max).map(file => file.trim())
  : []);

// V2 降噪：工单标题里的通用词说明它是一次过程步骤，而不是可复用结论。
const GENERIC_TITLE = /理解并拆解|汇总结果与下一步|执行任务第\s*\d+\s*部分|完成情况|下一步/;
// 「本次改了什么」的写法：命中越多越像变更流水，而不是结论。
const CHANGELOG_SIGNAL = /新建|创建|新增|更新|追加|改动如下|已核验|落盘|完成情况|同步更新|修改了|删除了/g;
// 可复用结论的痕迹：原因、边界、教训。有它就不能只按「通用标题」一刀切。
const CONCLUSION_HINT = /原因|由于|因为|注意|否则|必须|不要|避免|教训|结论|取舍|边界|约定|约束|规则|导致/;

function changelogSignals(summary) {
  return new Set(String(summary || '').match(CHANGELOG_SIGNAL) || []).size;
}

function renameTitle(summary, fallback) {
  const first = String(summary || '').split(/[。！？!?\n]/).map(line => line.trim()).find(Boolean) || '';
  const title = first.replace(/^[-*#\s]+/, '').replace(/\s+/g, ' ').slice(0, 40).trim();
  return title || fallback;
}

/**
 * V2 候选判定（纯函数，便于用真实候选 replay）。
 * 规则 1：非失败工单里，coordination / synthesis 只是一次 run 的分工与汇总，不产生记忆。
 * 规则 2+3：通用标题或正文像变更流水时丢弃；失败工单保留，但通用标题从正文首句重命名。
 */
export function assessCapture({ role = '', status = '', title = '', summary = '' } = {}) {
  const failed = status === 'failed' || status === 'blocked';
  if (!failed && (role === 'coordination' || role === 'synthesis')) return { keep: false, reason: 'stage' };
  const generic = GENERIC_TITLE.test(String(title || ''));
  const signals = changelogSignals(summary);
  if (!failed) {
    const conclusion = CONCLUSION_HINT.test(String(summary || ''));
    if (generic && (signals >= 2 || !conclusion)) return { keep: false, reason: 'changelog' };
    if (!generic && signals >= 2 && !conclusion) return { keep: false, reason: 'changelog' };
  }
  return { keep: true, title: generic ? renameTitle(summary, String(title || '')) : String(title || '') };
}

function provenanceOf(store, ticketId) {
  const id = text(ticketId, 100);
  if (!id) return null;
  const range = store.db.prepare(`SELECT
      MIN(json_extract(body,'$.seq')) AS from_seq,
      MAX(json_extract(body,'$.seq')) AS to_seq,
      COUNT(*) AS n
    FROM entities WHERE kind='run-event' AND json_extract(body,'$.ticketId')=?`).get(id);
  if (!range || !range.n || !Number.isSafeInteger(range.from_seq) || !Number.isSafeInteger(range.to_seq)) return null;
  const latest = store.db.prepare(`SELECT
      json_extract(body,'$.threadId') AS thread_id,
      json_extract(body,'$.runId') AS run_id
    FROM entities WHERE kind='run-event' AND json_extract(body,'$.ticketId')=?
    ORDER BY json_extract(body,'$.seq') DESC LIMIT 1`).get(id);
  return {
    from: range.from_seq,
    to: range.to_seq,
    threadId: text(latest?.thread_id, 100) || null,
    runId: text(latest?.run_id, 120) || null
  };
}

function trapFrom(summary) {
  const match = String(summary || '').match(/[^。！？\n]*(?:注意|否则|必须|不要|陷阱|避免)[^。！？\n]*[。！？]?/);
  const value = text(match?.[0] || '', 120);
  return value || '无（本次未发现）';
}

// 浏览器与 GitHub 执行器天然读取外部内容；模型 Agent 是否消费外部内容看活动里的 MCP 工具调用。
const EXTERNAL_EXECUTORS = new Set(['browser', 'github']);

// CLI 访问网络的启发式：只做审批提示，不是拦截。
// 按命令段拆开，剥掉 sudo/env 等包装，再看命令族的子命令或目标主机；
// 回环地址、本地路径、npm --offline 与 echo 文本不算。解释器脚本、别名与动态拼接仍可能漏判。
const MAX_SEGMENT_CHARS = 500;
const PREFIX_COMMANDS = new Set(['sudo', 'env', 'command', 'nohup', 'time', 'xargs']);
const HTTP_CLIENTS = new Set(['curl', 'wget', 'http', 'httpie', 'invoke-webrequest', 'invoke-restmethod', 'iwr', 'irm']);
const HOST_CLIENTS = new Set(['nc', 'netcat', 'telnet', 'ssh', 'scp', 'sftp', 'rsync']);
const GIT_NETWORK_SUBCOMMANDS = new Set(['clone', 'fetch', 'pull', 'push', 'submodule', 'ls-remote']);
const PACKAGE_NETWORK_SUBCOMMANDS = new Map([
  ['npm', new Set(['install', 'i', 'add', 'publish'])],
  ['pnpm', new Set(['install', 'i', 'add', 'publish'])],
  ['yarn', new Set(['install', 'add', 'publish'])],
  ['pip', new Set(['install', 'add'])],
  ['pip3', new Set(['install', 'add'])],
  ['uv', new Set(['install', 'add'])],
  ['cargo', new Set(['install'])],
  ['go', new Set(['get'])],
  ['dotnet', new Set(['add'])],
  ['docker', new Set(['pull', 'push', 'login'])],
  ['brew', new Set(['install'])],
  ['apt-get', new Set(['install'])],
  ['apt', new Set(['install'])],
  ['choco', new Set(['install'])],
  ['winget', new Set(['install'])]
]);
const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|::1)$/i;
const URL_PATTERN = /https?:\/\/[^\s'"<>]+/gi;
// 带值选项：探测子命令时跳过它们的值，避免把 registry 地址当成子命令。
const OPTION_WITH_VALUE = new Set(['-C', '-c', '-r', '-t', '--git-dir', '--work-tree', '--namespace', '--registry', '--prefix', '--target', '--platform', '--index-url', '--extra-index-url']);
// 本地目标：相对/绝对路径、家目录、Windows 盘符、UNC。
const LOCAL_TARGET = /^(?:\.{1,2}(?:[\\/]|$)|[\\/]|~[\\/]?|[A-Za-z]:[\\/]|\\\\|[A-Za-z]:$)/;

function commandBody(value) {
  const raw = String(value || '');
  const separator = raw.indexOf(' · ');
  return (separator >= 0 ? raw.slice(separator + 3) : raw).trim();
}

function tokenName(token) {
  return String(token || '').replace(/^["']|["']$/g, '').split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
}

function unwrapPrefixes(tokens) {
  let index = 0;
  while (index < tokens.length) {
    const name = tokenName(tokens[index]);
    if (!PREFIX_COMMANDS.has(name)) break;
    index += 1;
    while (index < tokens.length) {
      const token = tokens[index];
      if (token.startsWith('-') || (name === 'env' && token.includes('='))) { index += 1; continue; }
      break;
    }
  }
  return { command: index < tokens.length ? tokenName(tokens[index]) : '', rest: tokens.slice(index + 1) };
}

// 第一个位置参数（跳过选项与带值选项的值）。
function firstPositional(tokens) {
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index].replace(/^["']|["']$/g, '');
    if (!token) continue;
    if (token.startsWith('-')) {
      if (OPTION_WITH_VALUE.has(token.split('=')[0])) index += 1;
      continue;
    }
    return token;
  }
  return '';
}

function isLoopbackHost(host) {
  return LOOPBACK_HOST.test(String(host || '').replace(/^\[|\]$/g, ''));
}

function externalUrlIn(tokens) {
  for (const token of tokens) {
    const value = token.replace(/^["']|["']$/g, '');
    for (const url of value.match(URL_PATTERN) || []) {
      try { if (!isLoopbackHost(new URL(url).hostname)) return true; } catch { /* 坏 URL 忽略。 */ }
    }
  }
  return false;
}

// ssh/scp/rsync/nc 的目标主机：user@host、host:path、ssh://host、裸主机名。
function remoteHostIn(tokens) {
  for (const raw of tokens) {
    const value = raw.replace(/^["']|["']$/g, '');
    if (!value || value.startsWith('-') || LOCAL_TARGET.test(value)) continue;
    const sshUrl = /^ssh:\/\/(?:[^@/]+@)?(\[[^\]]+\]|[^/:?#]+)/i.exec(value);
    if (sshUrl) return sshUrl[1];
    const scpLike = /^(?:[^@\s:]+@)?(\[[^\]]+\]|[^:/\\\s]+):[\\/]?/.exec(value);
    // 单字母视为 Windows 盘符（C:\...），不是主机。
    if (scpLike && !/^[A-Za-z]$/.test(scpLike[1])) return scpLike[1];
    if (/^[^@\s]+@[^@\s]+$/.test(value)) return value.slice(value.indexOf('@') + 1);
    if (/^[\w.-]+$/.test(value) && value.includes('.') && !/^\d+$/.test(value)) return value;
  }
  return null;
}

function gitUsesNetwork(rest) {
  const index = rest.findIndex(token => !token.startsWith('-') && GIT_NETWORK_SUBCOMMANDS.has(tokenName(token)));
  if (index < 0) return false;
  if (tokenName(rest[index]) !== 'clone') return true;
  const target = firstPositional(rest.slice(index + 1));
  if (!target) return false;
  // 本地路径与 file:// 不产生网络访问；远端 URL 或 scp 形式才算。
  return !/^file:\/\//i.test(target) && !LOCAL_TARGET.test(target);
}

function packageUsesNetwork(command, rest) {
  if (rest.includes('--offline')) return false;
  let sub = firstPositional(rest);
  // uv pip install X：跳过 pip 这层。
  if (command === 'uv' && (sub === 'pip' || sub === 'pip3')) {
    sub = firstPositional(rest.slice(rest.indexOf(sub) + 1));
  }
  return PACKAGE_NETWORK_SUBCOMMANDS.get(command).has(sub.toLowerCase());
}

function segmentUsesNetwork(segment) {
  const tokens = segment.split(/\s+/).filter(Boolean);
  const { command, rest } = unwrapPrefixes(tokens);
  if (!command) return false;
  if (HTTP_CLIENTS.has(command)) return externalUrlIn(rest);
  if (HOST_CLIENTS.has(command)) {
    const host = remoteHostIn(rest);
    return Boolean(host) && !isLoopbackHost(host);
  }
  if (command === 'git') return gitUsesNetwork(rest);
  if (PACKAGE_NETWORK_SUBCOMMANDS.has(command)) return packageUsesNetwork(command, rest);
  return false;
}

function networkAccessIn(value) {
  const body = commandBody(value).slice(0, 4000);
  for (const segment of body.split(/&&|\|\||[;|\n]/)) {
    const trimmed = segment.trim().slice(0, MAX_SEGMENT_CHARS);
    if (trimmed && segmentUsesNetwork(trimmed)) return true;
  }
  return false;
}

// 只用于审批提示：external/mixed 会在候选上显示「来源含外部内容」，
// 不改变置信度、正文或注入内容，也不自动驳回。
function sourceTrustOf(store, input = {}) {
  let external = EXTERNAL_EXECUTORS.has(String(input.executorId || '').toLowerCase());
  let local = false;
  const ticketId = text(input.ticket?.id, 100);
  if (ticketId) {
    // 长任务可能有几百条活动；单独查一次 MCP 痕迹，避免较早的调用被后续事件挤出窗口。
    // 超长活动被截断时会留下 containsMcp 标记，不再依赖预览里是否还看得到工具名。
    const mcpHit = store.db.prepare(`SELECT 1 AS hit FROM entities
      WHERE kind='run-event'
        AND json_extract(body,'$.type')='activity'
        AND json_extract(body,'$.ticketId')=?
        AND (json_extract(body,'$.payload.containsMcp')=1 OR json_extract(body,'$.payload.activity') LIKE '%mcp__%')
      LIMIT 1`).get(ticketId);
    if (mcpHit) external = true;
    const rows = store.db.prepare(`SELECT json_extract(body,'$.payload.activity') AS activity,
        json_extract(body,'$.payload.containsMcp') AS contains_mcp
      FROM entities
      WHERE kind='run-event'
        AND json_extract(body,'$.type')='activity'
        AND json_extract(body,'$.ticketId')=?
      ORDER BY json_extract(body,'$.seq') DESC LIMIT 500`).all(ticketId);
    for (const row of rows) {
      if (row.contains_mcp) external = true;
      let activity;
      try { activity = JSON.parse(row.activity || '[]'); } catch { activity = null; }
      if (!Array.isArray(activity)) {
        // 超长活动会被截断成 preview；能认出 MCP 工具名时仍按外部内容处理。
        if (String(row.activity || '').includes('"mcp__')) external = true;
        continue;
      }
      for (const item of activity) {
        if (!item || item.kind !== 'tool') continue;
        const toolText = String(item.text || '');
        // 内置模型用 mcp__ 前缀，Codex 的 MCP 调用写作「MCP 工具 server.tool」。
        if (toolText.startsWith('mcp__') || /^MCP 工具(?:\s|$)/.test(toolText) || networkAccessIn(toolText)) external = true;
        else local = true;
      }
    }
  }
  if (!external) return 'internal';
  const changed = Array.isArray(input.files) && input.files.some(file => typeof file === 'string' && file.trim());
  return changed || local ? 'mixed' : 'external';
}

function whereOf(files, project) {
  const first = files[0];
  if (first) {
    const directory = String(first).replaceAll('\\', '/').split('/').slice(0, -1).join('/');
    if (directory) return directory;
  }
  return text(project?.name, 80) || '本项目';
}

// V2：只在全部文件同属一个一级目录时才写目录，否则退到项目名——不拿第一个文件猜。
function whereOfStrict(files, project) {
  const tops = new Set(files.map(file => {
    const parts = String(file).replaceAll('\\', '/').split('/').filter(Boolean);
    return parts.length > 1 ? parts[0] : '';
  }));
  if (tops.size === 1) {
    const [top] = tops;
    if (top) return top;
  }
  return text(project?.name, 80) || '本项目';
}

function buildNote({ project, ticket, status, summary, files, provenance, v2 = false, titleOverride = '', sourceTrust = 'internal' }) {
  const changed = fileList(files);
  const failed = status === 'failed' || status === 'blocked';
  const title = text(titleOverride, 200) || text(ticket?.title, 200) || '一次执行';
  const body = text(summary, 2400).replace(/\s+/g, ' ').trim();
  const excerpt = body.replace(/[。！？!?]+$/, '').slice(0, 240);
  const where = v2 ? whereOfStrict(changed, project) : whereOf(changed, project);
  const rule = failed
    ? `在 ${where} 做「${title}」时，先避开上次的失败路径${excerpt ? `：${excerpt}` : ''}。`
    : `在 ${where} 做「${title}」时，采用这次验证过的做法${excerpt ? `：${excerpt}` : ''}。`;
  const trap = failed ? deriveFailureLesson({ summary: body, status }) : trapFrom(body);
  const evidence = `run ${provenance.runId || ticket?.runId || ticket?.id}，event ${provenance.from}-${provenance.to}${changed.length ? `；文件：${changed.slice(0, 6).join('、')}` : ''}。`;
  return {
    projectId: project.id,
    kind: failed ? 'trap' : changed.length ? 'rule' : 'decision',
    title,
    body: [`规则：${rule}`, `证据：${evidence}`, `陷阱：${trap}`].join('\n'),
    provenanceRunId: provenance.runId || ticket?.runId || ticket?.id,
    provenanceThreadId: provenance.threadId || ticket?.conversationId || null,
    provenanceEventFrom: provenance.from,
    provenanceEventTo: provenance.to,
    artifactIds: changed,
    confidence: failed ? 0.6 : 0.7,
    sourceTrust
  };
}

export function createMemoryCapture({
  store,
  memoryNotes,
  scheduler = fn => setImmediate(fn),
  log = () => {},
  captureV2 = process.env.LAGENT_MEMORY_CAPTURE_V2 === '1'
} = {}) {
  if (!store?.db) throw new TypeError('候选抽取需要 Store');
  const pending = new Set();

  // 同一会话最多留 2 条；trap 单独占一个名额，避免教训被规则挤掉。
  function threadFull(projectId, threadId, kind) {
    if (typeof memoryNotes?.threadCandidateCount !== 'function') return false;
    const counts = memoryNotes.threadCandidateCount(projectId, threadId);
    return counts.total >= 2 && !(kind === 'trap' && counts.traps === 0);
  }

  function capture(input = {}) {
    const project = input.project;
    if (!project?.id || !memoryNotes?.enabledFor?.(project.id)) return null;
    if (!['completed', 'failed', 'blocked'].includes(input.status)) return null;
    if (!isKeyChange({ summary: input.summary || '', files: input.files || [], status: input.status })) return null;
    const role = text(input.role || input.ticket?.role, 40);
    const verdict = captureV2
      ? assessCapture({ role, status: input.status, title: input.ticket?.title || '', summary: input.summary || '' })
      : { keep: true, title: '' };
    if (!verdict.keep) {
      log({ event: 'memory.capture.skipped', projectId: project.id, reason: verdict.reason, role });
      return null;
    }
    const provenance = provenanceOf(store, input.ticket?.id);
    if (!provenance) return null;
    const note = buildNote({
      ...input,
      provenance,
      v2: captureV2,
      titleOverride: verdict.title || '',
      sourceTrust: sourceTrustOf(store, input)
    });
    if (captureV2 && note.provenanceThreadId && threadFull(project.id, note.provenanceThreadId, note.kind)) {
      log({ event: 'memory.capture.skipped', projectId: project.id, reason: 'thread-limit', role });
      return null;
    }
    const result = memoryNotes.createCandidate(note);
    if (result?.created) {
      // 日志只记录标识与体积，不打印笔记正文。
      log({ event: 'memory.capture.created', projectId: project.id, noteId: result.note.id, kind: note.kind });
    }
    return result?.note || null;
  }

  function afterRun(input = {}) {
    if (!memoryNotes?.enabledFor?.(input.project?.id)) return;
    const task = () => {
      pending.delete(task);
      try { capture(input); }
      catch (error) { log({ event: 'memory.capture.failed', code: error?.code || 'MEMORY_CAPTURE_FAILED', status: error?.status }); }
    };
    pending.add(task);
    scheduler(task);
  }

  // 测试和收尾用：等所有已排队的抽取执行完。
  async function flush() {
    while (pending.size) await new Promise(resolve => setImmediate(resolve));
  }

  return { afterRun, capture, flush, v2: captureV2 };
}
