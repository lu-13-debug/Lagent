import { mobileApi } from './mobile-api';

export type OfflineCaptureType = 'note' | 'idea' | 'voice';
export type OfflineCapture = {
  clientId: string; type: OfflineCaptureType; text: string; projectId?: string; createdAt: string;
};

const QUEUE_KEY = 'lagent:mobile:offline:v1';
const MAX_QUEUE = 100;

export function readOfflineQueue(): OfflineCapture[] {
  try {
    const raw = localStorage.getItem(QUEUE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is OfflineCapture => Boolean(item && typeof item.clientId === 'string' && typeof item.text === 'string' && item.text.trim()));
  } catch { return []; }
}

function writeOfflineQueue(items: OfflineCapture[]) {
  try { localStorage.setItem(QUEUE_KEY, JSON.stringify(items)); } catch { /* 存储空间不可用时仅保留本次内存状态。 */ }
}

function newClientId() {
  try { if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return `mob-${crypto.randomUUID()}`; } catch { /* 回退。 */ }
  return `mob-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function queueOfflineCapture(input: { type?: OfflineCaptureType; text: string; projectId?: string }): OfflineCapture | null {
  const text = input.text.trim().slice(0, 3000);
  if (!text) return null;
  const item: OfflineCapture = {
    clientId: newClientId(), type: input.type || 'note', text,
    ...(input.projectId ? { projectId: input.projectId } : {}), createdAt: new Date().toISOString()
  };
  const next = [item, ...readOfflineQueue()].slice(0, MAX_QUEUE);
  writeOfflineQueue(next);
  return item;
}

export function removeOfflineCaptures(clientIds: string[]) {
  if (!clientIds.length) return;
  const drop = new Set(clientIds);
  writeOfflineQueue(readOfflineQueue().filter(item => !drop.has(item.clientId)));
}

export async function flushOfflineQueue(token: string): Promise<{ enabled: boolean; synced: number; pending: number }> {
  const items = readOfflineQueue();
  if (!items.length) return { enabled: true, synced: 0, pending: 0 };
  let status: { enabled: boolean } | null = null;
  try { status = await mobileApi.offlineStatus(token); } catch { return { enabled: false, synced: 0, pending: items.length }; }
  if (!status?.enabled) return { enabled: false, synced: 0, pending: items.length };
  try {
    const result = await mobileApi.offlineSync(token, items);
    const done = [...(result.accepted || []), ...(result.duplicates || [])]
      .map(entry => items[entry.index]?.clientId)
      .filter((id): id is string => Boolean(id));
    removeOfflineCaptures(done);
    return { enabled: true, synced: done.length, pending: readOfflineQueue().length };
  } catch {
    return { enabled: true, synced: 0, pending: items.length };
  }
}
