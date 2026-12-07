import { deriveFailureLesson } from './project-memory.js';
import { isKeyChange } from './prompt-refiner.js';

// P0 候选抽取：把一次 run 的结论压成「规则 + 证据 + 陷阱」。
// 只读 run-event 的事件段做 provenance；没有事件段就不入库。
const text = (value, max = 200) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const fileList = (files, max = 60) => (Array.isArray(files)
  ? files.filter(file => typeof file === 'string' && file.trim()).slice(0, max).map(file => file.trim())
  : []);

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

function whereOf(files, project) {
  const first = files[0];
  if (first) {
    const directory = String(first).replaceAll('\\', '/').split('/').slice(0, -1).join('/');
    if (directory) return directory;
  }
  return text(project?.name, 80) || '本项目';
}

function buildNote({ project, ticket, status, summary, files, provenance }) {
  const changed = fileList(files);
  const failed = status === 'failed' || status === 'blocked';
  const title = text(ticket?.title, 200) || '一次执行';
  const body = text(summary, 2400).replace(/\s+/g, ' ').trim();
  const excerpt = body.replace(/[。！？!?]+$/, '').slice(0, 240);
  const where = whereOf(changed, project);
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
    confidence: failed ? 0.6 : 0.7
  };
}

export function createMemoryCapture({
  store,
  memoryNotes,
  scheduler = fn => setImmediate(fn),
  log = () => {}
} = {}) {
  if (!store?.db) throw new TypeError('候选抽取需要 Store');
  const pending = new Set();

  function capture(input = {}) {
    const project = input.project;
    if (!project?.id || !memoryNotes?.enabledFor?.(project.id)) return null;
    if (!['completed', 'failed', 'blocked'].includes(input.status)) return null;
    if (!isKeyChange({ summary: input.summary || '', files: input.files || [], status: input.status })) return null;
    const provenance = provenanceOf(store, input.ticket?.id);
    if (!provenance) return null;
    const note = buildNote({ ...input, provenance });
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

  return { afterRun, capture, flush };
}
