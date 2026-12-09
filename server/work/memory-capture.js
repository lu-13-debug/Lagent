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

// CLI 访问网络的启发式：只看工具活动里的 curl/wget/PowerShell 下载命令，且目标不能是回环地址。
// 这只是提示字段，不覆盖 ssh、包管理器或自定义脚本；参数写成「curl 太慢」也不会误判。
const NETWORK_COMMANDS = new Set(['curl', 'wget', 'invoke-webrequest', 'invoke-restmethod', 'iwr', 'irm']);
const LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|::1|\[::1\])$/i;

function commandBody(value) {
  const raw = String(value || '');
  const separator = raw.indexOf(' · ');
  return (separator >= 0 ? raw.slice(separator + 3) : raw).trim();
}

function networkAccessIn(value) {
  for (const segment of commandBody(value).split(/&&|\|\||[;|\n]/)) {
    const [first] = segment.trim().split(/\s+/);
    if (!first) continue;
    const command = first.replace(/^["']|["']$/g, '').split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
    if (!NETWORK_COMMANDS.has(command)) continue;
    const urls = segment.match(/https?:\/\/[^\s'"<>]+/gi) || [];
    if (urls.some(url => {
      try { return !LOOPBACK_HOST.test(new URL(url).hostname); } catch { return false; }
    })) return true;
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
