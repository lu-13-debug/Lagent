// 事件触发：邮件、日历与文件变化统一收口成「建议工单」。
// 事件只保存去重键与短摘要（来源 + 事件 id），不保存凭据或邮件全文。
import { createHash } from 'node:crypto';
import { workError } from './domain.js';

export const EVENT_SOURCES = Object.freeze(['file', 'email', 'calendar']);
export const EVENT_KIND = 'work-event';
const CURSOR_KIND = 'work-event-cursor';
const MAX_EVENTS_PER_BATCH = 50;
const MAX_TICKETS_PER_BATCH = 20;
const EVENT_ID_MAX = 200;
const TITLE_MAX = 120;
const TEXT_MAX = 2000;

const clean = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

// 邮件/日历默认没有凭据：适配器只能显式注入，缺省时保持 available=false，不假装能连。
const unavailable = reason => ({ available: false, reason, async pull() { throw workError(reason, 503); } });

export function normalizeEvent(source, payload = {}) {
  if (!EVENT_SOURCES.includes(source)) throw workError('事件来源仅支持 file/email/calendar', 400);
  const id = clean(payload.id, EVENT_ID_MAX);
  if (!id) throw workError('事件必须带 id（来源 + 事件 id 是去重键）', 400);
  const at = Date.parse(payload.at || '');
  const title = clean(payload.title || payload.subject, TITLE_MAX) || `${source} 事件`;
  const text = clean(payload.text || payload.summary || payload.body, TEXT_MAX);
  return {
    source,
    id,
    key: `${source}:${id}`,
    at: Number.isFinite(at) ? new Date(at).toISOString() : '',
    title,
    text,
    executorId: clean(payload.executorId, 80)
  };
}

// store 的 id 只接受安全字符，事件键里的冒号不能直接当主键：先哈希，查重与落库用同一个值。
const receiptId = key => createHash('sha256').update(key).digest('hex').slice(0, 32);

// 只保留事件键与结果，不落邮件正文；摘要最多 200 字，便于审计。
function receipt(event, extra = {}) {
  return {
    id: receiptId(event.key),
    source: event.source,
    eventId: event.id.slice(0, EVENT_ID_MAX),
    at: event.at,
    receivedAt: new Date().toISOString(),
    ...extra
  };
}

export function createEventTriggerService({ store, engine, adapters = {}, now = Date.now } = {}) {
  if (!store || !engine) throw new TypeError('事件触发服务需要 store 与 engine');
  const list = source => {
    const injected = adapters?.[source];
    if (injected) return { source, available: injected.available !== false, mode: 'pull', ...(injected.reason ? { reason: injected.reason } : {}) };
    if (source === 'file') return { source, available: true, mode: 'poll', note: '在例行任务里配置监听的文件路径' };
    return { source, available: false, mode: 'webhook', reason: '未配置适配器凭据，可先通过 POST /api/work/events/:source 注入事件（待联调）' };
  };
  const sources = () => EVENT_SOURCES.map(list);

  function cursorOf(source) {
    return store.get(CURSOR_KIND, source) || { id: source, lastAt: '', updatedAt: '' };
  }

  function createSuggestion(event) {
    const agents = engine.bootstrap().agents || [];
    const executorId = event.executorId || agents.find(agent => agent.status === 'available')?.id || agents[0]?.id || '';
    if (!executorId) throw workError('没有可用执行器，事件已记录但未建单', 503);
    const text = [`【${event.source} 事件】${event.title}`, event.text].filter(Boolean).join('\n').slice(0, TEXT_MAX);
    // 默认只建建议工单：显式 autoRun=false，事件入口永远不自动执行。
    return engine.command({ text, title: event.title, executorId, autoRun: false });
  }

  // events 可以不按时间顺序到达：先按 at 排序，再逐个去重；迟到的旧事件仍然记录但标 late。
  function ingest(source, rawEvents = []) {
    if (!Array.isArray(rawEvents)) throw workError('events 必须是数组', 400);
    const dropped = Math.max(0, rawEvents.length - MAX_EVENTS_PER_BATCH);
    const incoming = rawEvents.slice(0, MAX_EVENTS_PER_BATCH).map(payload => normalizeEvent(source, payload));
    incoming.sort((left, right) => (left.at || '').localeCompare(right.at || ''));
    const previous = cursorOf(source);
    const result = { source, accepted: 0, duplicates: 0, late: 0, failed: 0, dropped, tickets: [], errors: [] };
    let lastAt = previous.lastAt || '';
    let created = 0;
    for (let index = 0; index < incoming.length; index++) {
      const event = incoming[index];
      if (store.get(EVENT_KIND, receiptId(event.key))) { result.duplicates++; continue; }
      // 洪峰上限：超过本批建单上限的事件整体延后，不落半截记录，下一次可重放。
      if (created >= MAX_TICKETS_PER_BATCH) {
        result.dropped += incoming.length - index;
        result.errors.push(`本批建单已达上限 ${MAX_TICKETS_PER_BATCH}，其余事件已延后`);
        break;
      }
      if (lastAt && event.at && event.at < lastAt) result.late++;
      result.accepted++;
      try {
        const ticket = createSuggestion(event);
        created++;
        store.put(EVENT_KIND, receipt(event, { status: 'ticket', ticketId: ticket.id }));
        result.tickets.push({ eventId: event.id, ticketId: ticket.id, status: ticket.status });
      } catch (error) {
        result.failed++;
        result.errors.push(`${event.id.slice(0, 80)}：${String(error?.message || error).slice(0, 120)}`);
        // 建单失败也记录，避免同一事件反复冲击主服务；失败原因脱敏后最多保留 3 条。
        store.put(EVENT_KIND, receipt(event, { status: 'failed', error: String(error?.message || error).slice(0, 120) }));
      }
      if (event.at && event.at > lastAt) lastAt = event.at;
    }
    if (lastAt) store.put(CURSOR_KIND, { id: source, lastAt, updatedAt: new Date(now()).toISOString() });
    result.errors = result.errors.slice(0, 3);
    return result;
  }

  // 适配器拉取失败只返回降级信息，不向调用方抛错，更不影响主服务。
  async function pull(source, options = {}) {
    const adapter = adapters?.[source];
    if (!adapter || adapter.available === false) return { source, available: false, events: [], reason: list(source).reason || '未配置适配器' };
    try {
      const events = await adapter.pull(options);
      const result = ingest(source, Array.isArray(events) ? events : []);
      return { source, available: true, ...result };
    } catch (error) {
      return { source, available: false, events: [], error: String(error?.message || error).slice(0, 160) };
    }
  }

  function history(source, { limit = 50 } = {}) {
    const rows = store.list(EVENT_KIND).filter(row => row.source === source);
    return rows.sort((left, right) => String(right.receivedAt).localeCompare(String(left.receivedAt))).slice(0, Math.min(Math.max(Number(limit) || 50, 1), 200));
  }

  return { sources, ingest, pull, history };
}
