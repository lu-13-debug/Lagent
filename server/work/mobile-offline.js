import { createHash } from 'node:crypto';

// 移动端离线速记/想法队列（LAGENT_MOBILE_OFFLINE=1 默认关闭）。
// 只排队「速记/想法/语音转写文本」这类无副作用输入；审批、派活、命令等高风险动作绝不离线重放。
export const MOBILE_OFFLINE_FLAG = 'LAGENT_MOBILE_OFFLINE';
export const MOBILE_OFFLINE_SCHEMA = 'lagent.mobile-offline/1';
export const MOBILE_OFFLINE_LIMIT = 100;
export const mobileOfflineEnabled = environment => String(environment?.[MOBILE_OFFLINE_FLAG] ?? '').trim() === '1';

const fail = (message, status = 400, code = 'MOBILE_OFFLINE_ERROR') => Object.assign(new Error(message), { status, code });
const text = (value, max = 4000) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const TYPES = new Set(['note', 'idea', 'voice']);
const itemId = (ownerId, clientId) => `mo-${createHash('sha256').update(`${ownerId}\n${clientId}`).digest('hex').slice(0, 24)}`;

export function createMobileOfflineService({ store = null, environment = {}, enabled, ideas = null, now = () => new Date().toISOString() } = {}) {
  if (!store) throw new TypeError('移动离线队列需要 Store');
  const on = enabled === undefined ? mobileOfflineEnabled(environment) : enabled === true;
  const requireOn = () => { if (!on) throw fail('移动离线队列未启用（LAGENT_MOBILE_OFFLINE=1）', 403, 'MOBILE_OFFLINE_DISABLED'); };
  const requireOwner = ownerId => {
    const owner = text(ownerId, 120);
    if (!owner) throw fail('缺少设备所属账号', 401, 'MOBILE_UNAUTHORIZED');
    return owner;
  };
  const rowsOf = ownerId => store.list('mobile-offline-item').filter(row => row.ownerId === ownerId);

  function publicItem(row) {
    return {
      id: row.id, clientId: row.clientId, type: row.type, text: row.text, projectId: row.projectId || '',
      status: row.status, ...(row.ideaId ? { ideaId: row.ideaId } : {}), ...(row.discardedBy ? { discardedBy: row.discardedBy } : {}),
      createdAt: row.createdAt, receivedAt: row.receivedAt, ...(row.appliedAt ? { appliedAt: row.appliedAt } : {})
    };
  }

  function validateItem(input, ownerId) {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
    const owner = requireOwner(ownerId);
    const clientId = text(source.clientId, 100);
    if (clientId.length < 4) throw fail('离线条目需要 clientId（至少 4 个字符）用于幂等去重', 400, 'MOBILE_OFFLINE_CLIENT_ID_REQUIRED');
    const content = text(source.text, 4000);
    if (!content) throw fail('离线速记内容不能为空', 400, 'MOBILE_OFFLINE_EMPTY');
    const type = TYPES.has(source.type) ? source.type : 'note';
    const createdAtRaw = source.createdAt ? Date.parse(String(source.createdAt)) : NaN;
    const createdAt = Number.isFinite(createdAtRaw) ? new Date(createdAtRaw).toISOString() : now();
    return {
      id: itemId(owner, clientId), ownerId: owner, clientId, type, text: content,
      projectId: text(source.projectId, 100), status: 'pending', createdAt, receivedAt: now()
    };
  }

  function enqueue(ownerId, input = {}) {
    requireOn();
    const item = validateItem(input, ownerId);
    const existing = store.get('mobile-offline-item', item.id);
    if (existing) return { enabled: true, item: publicItem(existing), idempotent: true, queued: false };
    if (rowsOf(item.ownerId).filter(row => row.status === 'pending').length >= MOBILE_OFFLINE_LIMIT) {
      throw fail(`待同步的离线条目已达上限（${MOBILE_OFFLINE_LIMIT} 条），请先处理旧条目`, 429, 'MOBILE_OFFLINE_QUEUE_FULL');
    }
    store.put('mobile-offline-item', { ...item, ...(input.deviceId ? { deviceId: text(input.deviceId, 100) } : {}) });
    return { enabled: true, item: publicItem(item), idempotent: false, queued: true };
  }

  function list(ownerId, { status = 'pending', limit = 100 } = {}) {
    requireOn();
    const owner = requireOwner(ownerId);
    const cap = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 200) : 100;
    const items = rowsOf(owner)
      .filter(row => status === 'all' || row.status === status)
      .sort((left, right) => String(right.receivedAt).localeCompare(String(left.receivedAt)))
      .slice(0, cap)
      .map(publicItem);
    return { enabled: true, items, total: items.length, queueOnly: true };
  }

  function sync(ownerId, { items, deviceId } = {}) {
    requireOn();
    const owner = requireOwner(ownerId);
    if (!Array.isArray(items)) throw fail('items 必须是离线条目数组', 400, 'MOBILE_OFFLINE_INVALID');
    if (items.length > 50) throw fail('单次最多同步 50 条离线记录', 400, 'MOBILE_OFFLINE_BATCH_TOO_LARGE');
    const accepted = [];
    const duplicates = [];
    const rejected = [];
    for (let index = 0; index < items.length; index += 1) {
      try {
        const result = enqueue(owner, { ...(items[index] || {}), ...(deviceId ? { deviceId } : {}) });
        if (result.idempotent) duplicates.push({ index, item: result.item });
        else accepted.push({ index, item: result.item });
      } catch (error) {
        rejected.push({ index, error: error?.message || '离线条目无效', code: error?.code || 'MOBILE_OFFLINE_INVALID' });
      }
    }
    return { enabled: true, accepted, duplicates, rejected, queueOnly: true };
  }

  function apply(ownerId, { ids, action = 'discard' } = {}) {
    requireOn();
    const owner = requireOwner(ownerId);
    const wanted = [...new Set((Array.isArray(ids) ? ids : []).map(id => text(id, 120)).filter(Boolean))].slice(0, 100);
    if (!wanted.length) throw fail('需要 ids 指定要处理或丢弃的离线条目', 400, 'MOBILE_OFFLINE_INVALID');
    if (!['discard', 'deliver'].includes(action)) throw fail('action 仅支持 discard 或 deliver', 400, 'MOBILE_OFFLINE_INVALID');
    const rows = wanted.map(id => store.get('mobile-offline-item', id)).filter(row => row && row.ownerId === owner && row.status === 'pending');
    if (!rows.length) throw fail('没有找到待处理的离线条目', 404, 'MOBILE_OFFLINE_NOT_FOUND');
    if (action === 'deliver') {
      if (!ideas?.enabled) throw fail('想法收件箱未开启，无法投递离线速记', 409, 'IDEA_INBOX_DISABLED');
      if (rows.some(row => !row.projectId)) throw fail('投递到想法收件箱需要条目声明 projectId', 400, 'MOBILE_OFFLINE_PROJECT_REQUIRED');
    }
    const updated = [];
    for (const row of rows) {
      if (action === 'discard') {
        const next = { ...row, status: 'discarded', appliedAt: now(), discardedBy: owner };
        store.put('mobile-offline-item', next);
        updated.push(publicItem(next));
        continue;
      }
      const added = ideas.add(row.projectId, { text: row.text, source: row.type === 'voice' ? 'voice' : 'text', references: [] });
      const ideaId = typeof added === 'string' ? added : added?.id || added?.idea?.id || '';
      const next = { ...row, status: 'delivered', appliedAt: now(), ...(ideaId ? { ideaId } : {}) };
      store.put('mobile-offline-item', next);
      updated.push(publicItem(next));
    }
    return { enabled: true, action, items: updated, total: updated.length };
  }

  function status(ownerId) {
    const owner = on ? text(ownerId, 120) : '';
    const rows = owner ? rowsOf(owner) : [];
    const counts = { pending: 0, delivered: 0, discarded: 0 };
    for (const row of rows) if (counts[row.status] !== undefined) counts[row.status] += 1;
    return {
      enabled: on, flag: MOBILE_OFFLINE_FLAG, schema: MOBILE_OFFLINE_SCHEMA,
      queueOnly: true, offlineApprovalsAllowed: false, offlineCommandsAllowed: false,
      limits: { pending: MOBILE_OFFLINE_LIMIT, batch: 50 }, counts
    };
  }

  return { enabled: on, status, enqueue, list, sync, apply };
}
