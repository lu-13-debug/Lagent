import { createHash, randomUUID } from 'node:crypto';

// P0-4：统一注意力状态。工单、审批、执行器最终都折算成同一组状态，
// 通知只在「需要你 / 完成 / 失败」时发一次，重连与事件重放不会重复弹。
export const ATTENTION_STATES = Object.freeze(['queued', 'working', 'needs_you', 'done', 'failed', 'idle']);
export const NOTIFY_STATES = Object.freeze(['needs_you', 'done', 'failed']);
const TERMINAL_STATUSES = new Set(['completed']);
const FAILED_STATUSES = new Set(['failed', 'blocked', 'cancelled', 'rejected']);
const MERGE_MS = 30 * 1000;
const MAX_STATES = 200;
const MAX_QUIET = 5;
const MAX_MUTED_PROJECTS = 50;
// Store 的 ID 只接受字母数字与 _ -，会话/账号 ID 统一哈希后再落库。
const idOf = value => createHash('sha1').update(String(value)).digest('hex');
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export function deriveAttention(status) {
  if (status === 'awaiting_review') return 'needs_you';
  if (status === 'queued' || status === 'waiting') return 'queued';
  if (status === 'working' || status === 'verifying' || status === 'retrying' || status === 'resuming') return 'working';
  if (TERMINAL_STATUSES.has(status)) return 'done';
  if (FAILED_STATUSES.has(status)) return 'failed';
  return 'idle';
}

function attentionError(message, status = 400, code = 'ATTENTION_INVALID') {
  return Object.assign(new Error(message), { status, code });
}

function text(value, max = 120) {
  return typeof value === 'string' ? value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max) : '';
}

function defaultSettings() {
  return {
    enabled: true,
    mute: { needs_you: false, done: false, failed: false },
    quietHours: [],
    mutedProjects: [],
    generic: false
  };
}

function normalizeSettings(input, base = defaultSettings()) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw attentionError('通知设置格式无效');
  const unknown = Object.keys(input).filter(key => !['enabled', 'mute', 'quietHours', 'mutedProjects', 'generic'].includes(key));
  if (unknown.length) throw attentionError(`通知设置含未知字段：${unknown[0]}`);
  const next = {
    ...base,
    mute: { ...base.mute },
    quietHours: [...base.quietHours],
    mutedProjects: [...base.mutedProjects]
  };
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') throw attentionError('enabled 必须是布尔值');
    next.enabled = input.enabled;
  }
  if (input.generic !== undefined) {
    if (typeof input.generic !== 'boolean') throw attentionError('generic 必须是布尔值');
    next.generic = input.generic;
  }
  if (input.mute !== undefined) {
    if (!input.mute || typeof input.mute !== 'object' || Array.isArray(input.mute)) throw attentionError('mute 格式无效');
    for (const [key, value] of Object.entries(input.mute)) {
      if (!['needs_you', 'done', 'failed'].includes(key)) throw attentionError(`未知通知分类：${key}`);
      if (typeof value !== 'boolean') throw attentionError(`mute.${key} 必须是布尔值`);
      next.mute[key] = value;
    }
  }
  if (input.mutedProjects !== undefined) {
    if (!Array.isArray(input.mutedProjects) || input.mutedProjects.length > MAX_MUTED_PROJECTS) throw attentionError('mutedProjects 最多 50 项');
    next.mutedProjects = [...new Set(input.mutedProjects.map(value => {
      if (typeof value !== 'string' || !value.trim() || value.length > 128) throw attentionError('项目标识无效');
      return value.trim();
    }))];
  }
  if (input.quietHours !== undefined) {
    if (!Array.isArray(input.quietHours) || input.quietHours.length > MAX_QUIET) throw attentionError('安静时段最多 5 段');
    next.quietHours = input.quietHours.map(entry => {
      const start = text(entry?.start, 5);
      const end = text(entry?.end, 5);
      if (!TIME_PATTERN.test(start) || !TIME_PATTERN.test(end)) throw attentionError('安静时段必须是 HH:MM');
      return { start, end };
    });
  }
  return next;
}

function inQuietHours(ranges, ms) {
  if (!ranges.length) return false;
  const date = new Date(ms);
  const minutes = date.getHours() * 60 + date.getMinutes();
  const toMinutes = value => {
    const [hour, minute] = value.split(':').map(Number);
    return hour * 60 + minute;
  };
  return ranges.some(({ start, end }) => {
    const from = toMinutes(start);
    const to = toMinutes(end);
    if (from === to) return false;
    return from < to ? minutes >= from && minutes < to : minutes >= from || minutes < to;
  });
}

function publicRecord(record) {
  return {
    threadId: record.threadId,
    state: record.state,
    ...(record.ticketId ? { ticketId: record.ticketId } : {}),
    ...(record.title ? { title: record.title } : {}),
    ...(record.projectId ? { projectId: record.projectId } : {}),
    ...(record.previousState ? { previousState: record.previousState } : {}),
    count: record.count || 1,
    updatedAt: record.updatedAt,
    ...(record.notifiedAt ? { notifiedAt: record.notifiedAt } : {}),
    ...(record.ackedAt ? { ackedAt: record.ackedAt } : {}),
    unread: Boolean(record.ackedAt) ? false : NOTIFY_STATES.includes(record.state)
  };
}

function notificationFor(record, settings) {
  const label = record.state === 'needs_you' ? '需要你确认' : record.state === 'done' ? '任务完成' : '任务失败';
  if (settings.generic || !record.title) {
    return { title: 'Lagent', body: `${label}，打开 Lagent 查看详情。`, threadId: record.threadId };
  }
  return { title: `Lagent · ${label}`, body: text(record.title, 80), threadId: record.threadId };
}

export function createAttentionService(store, {
  ownerId = 'local',
  publish = () => {},
  now = () => Date.now(),
  clock = () => new Date().toISOString(),
  mergeMs = MERGE_MS,
  projectOf = () => ''
} = {}) {
  if (!store?.put || !store?.list) throw new TypeError('注意力状态需要 Store');

  const keyOf = threadId => idOf(`${ownerId}\u0000${threadId}`);
  const settingsKey = `attention-settings-${idOf(ownerId)}`;

  const settings = () => {
    const saved = store.get('attention-settings', settingsKey);
    if (!saved) return defaultSettings();
    const { id: _id, ownerId: _ownerId, ...values } = saved;
    try { return normalizeSettings(values, defaultSettings()); }
    catch { return defaultSettings(); }
  };

  const all = () => store.list('attention-state').filter(record => record.ownerId === ownerId);
  const unread = () => all().filter(record => !record.ackedAt && NOTIFY_STATES.includes(record.state)).length;

  const allowed = (record, values) => {
    if (!values.enabled) return false;
    if (values.mute[record.state]) return false;
    if (record.projectId && values.mutedProjects.includes(record.projectId)) return false;
    if (inQuietHours(values.quietHours, now())) return false;
    return true;
  };

  function publishState(eventType, record, extra = {}) {
    try {
      publish({
        type: 'attention',
        eventType,
        threadId: record.threadId,
        ...(record.ticketId ? { ticketId: record.ticketId } : {}),
        payload: {
          ...publicRecord(record),
          ...extra
        }
      });
    } catch { /* 推送失败不影响状态落库。 */ }
  }

  function apply({ threadId, ticketId = '', state, title = '', projectId = '', sourceEventId = '' }) {
    const id = typeof threadId === 'string' ? threadId.trim() : '';
    if (!id || !ATTENTION_STATES.includes(state)) return null;
    const existing = store.get('attention-state', keyOf(id));
    const same = Boolean(existing && existing.state === state && (existing.ticketId || '') === (ticketId || ''));
    if (same && sourceEventId && existing.lastEventId === sourceEventId) return existing;
    const at = clock();
    const lastNotified = Date.parse(existing?.notifiedAt || '') || 0;
    // 只合并「完成」的连发；需要你和失败每次都提醒，避免把问题合并掉。
    const merged = state === 'done' && now() - lastNotified < mergeMs;
    const count = same ? Number(existing.count || 1) : merged && NOTIFY_STATES.includes(state) && existing ? Number(existing.count || 1) + 1 : 1;
    const record = {
      id: keyOf(id),
      ownerId,
      threadId: id,
      ticketId: ticketId || existing?.ticketId || '',
      state,
      ...(text(title) ? { title: text(title) } : existing?.title ? { title: existing.title } : {}),
      ...(projectId || existing?.projectId ? { projectId: projectId || existing.projectId } : {}),
      previousState: existing?.state || null,
      count,
      createdAt: existing?.createdAt || at,
      updatedAt: at,
      lastEventId: sourceEventId || existing?.lastEventId || '',
      ...(existing?.notifiedAt ? { notifiedAt: existing.notifiedAt } : {}),
      ...(existing?.ackedAt && same ? { ackedAt: existing.ackedAt } : {})
    };
    const values = settings();
    const notify = Boolean(!same && NOTIFY_STATES.includes(state) && !merged && allowed(record, values));
    if (notify) record.notifiedAt = at;
    store.put('attention-state', record);
    // 超出上限时按更新时间裁掉最旧的安静记录，保留「需要你」。
    const rows = all();
    if (rows.length > MAX_STATES) {
      const removable = rows
        .filter(row => row.state !== 'needs_you')
        .sort((left, right) => String(left.updatedAt).localeCompare(String(right.updatedAt)))
        .slice(0, rows.length - MAX_STATES);
      for (const row of removable) store.delete('attention-state', row.id);
    }
    publishState('changed', record, {
      notify,
      ...(notify ? { notification: notificationFor(record, values) } : {}),
      unreadCount: unread()
    });
    return record;
  }

  function observe(event) {
    if (!event || typeof event !== 'object') return null;
    if (event.type === 'ticket') {
      const ticket = event.payload?.ticket || event.payload;
      if (!ticket?.id || !ticket.status) return null;
      const threadId = ticket.conversationId || ticket.projectChatId || ticket.id;
      return apply({
        threadId,
        ticketId: ticket.id,
        state: deriveAttention(ticket.status),
        title: ticket.title || ticket.summary || '',
        projectId: typeof projectOf === 'function' ? (projectOf(ticket) || '') : '',
        sourceEventId: event.id || `${ticket.id}:${ticket.status}:${ticket.updatedAt || ''}`
      });
    }
    if (event.type === 'approval') {
      const payload = event.payload || {};
      const threadId = event.threadId || payload.threadId;
      if (!threadId) return null;
      if (payload.status === 'pending') {
        return apply({
          threadId,
          ticketId: payload.ticketId || '',
          state: 'needs_you',
          title: payload.title || '待确认',
          sourceEventId: event.id || payload.approvalId || `${threadId}:approval:${randomUUID()}`
        });
      }
      if (['resolved', 'expired', 'cancelled'].includes(payload.status)) {
        const existing = store.get('attention-state', keyOf(threadId));
        if (existing?.state !== 'needs_you') return existing || null;
        // 审批结束后回到审批前的状态；没有可用历史就当作空闲，不假装任务已完成。
        const restore = ['working', 'queued'].includes(existing.previousState) ? existing.previousState : 'idle';
        return apply({
          threadId,
          ticketId: existing.ticketId,
          state: restore,
          title: existing.title,
          projectId: existing.projectId,
          sourceEventId: `${payload.approvalId || threadId}:${payload.status}`
        });
      }
    }
    return null;
  }

  function list({ state = '', unreadOnly = false, limit = 100 } = {}) {
    const amount = Number.isSafeInteger(Number(limit)) && Number(limit) > 0 ? Math.min(Number(limit), 200) : 100;
    return all()
      .filter(record => (!state || record.state === state) && (!unreadOnly || (!record.ackedAt && NOTIFY_STATES.includes(record.state))))
      .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)))
      .slice(0, amount)
      .map(publicRecord);
  }

  function ack(threadId) {
    const existing = store.get('attention-state', keyOf(String(threadId || '')));
    if (!existing || existing.ownerId !== ownerId) throw attentionError('没有这条注意力状态', 404, 'ATTENTION_NOT_FOUND');
    if (existing.ackedAt) return publicRecord(existing);
    const record = { ...existing, ackedAt: clock() };
    store.put('attention-state', record);
    publishState('ack', record, { unreadCount: unread() });
    return publicRecord(record);
  }

  function ackAll() {
    const at = clock();
    const rows = all().filter(record => !record.ackedAt && NOTIFY_STATES.includes(record.state));
    for (const row of rows) store.put('attention-state', { ...row, ackedAt: at });
    if (rows.length) {
      try { publish({ type: 'attention', eventType: 'ack', payload: { unreadCount: 0 } }); } catch { /* 同上 */ }
    }
    return { acked: rows.length, unread: unread() };
  }

  function updateSettings(input) {
    const next = normalizeSettings(input, settings());
    store.put('attention-settings', { id: settingsKey, ownerId, ...next });
    try { publish({ type: 'attention', eventType: 'settings', payload: { settings: next } }); } catch { /* 同上 */ }
    return next;
  }

  function snapshot() {
    return { states: list({ limit: 200 }), unread: unread(), settings: settings() };
  }

  return { observe, apply, list, unread, ack, ackAll, settings, updateSettings, snapshot };
}
