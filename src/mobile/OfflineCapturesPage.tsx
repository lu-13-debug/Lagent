import { useCallback, useEffect, useState } from 'react';
import { CloudOff, RefreshCw, Trash2 } from 'lucide-react';
import { mobileApi } from './mobile-api';
import { flushOfflineQueue, readOfflineQueue, removeOfflineCaptures, type OfflineCapture } from './mobile-offline';
import { relativeTime } from './mobile-format';
import { EmptyState } from './components/MobileUi';

type ServerState = {
  enabled: boolean;
  counts: { pending: number; delivered: number; discarded: number };
  queue: { clientId: string; status: string }[];
} | null;

const TYPE_LABELS: Record<string, string> = { note: '速记', idea: '想法', voice: '语音' };

export function OfflineCapturesPage({ token, onToast }: {
  token: string;
  onToast: (message: string, error?: boolean) => void;
}) {
  const [local, setLocal] = useState<OfflineCapture[]>(() => readOfflineQueue());
  const [server, setServer] = useState<ServerState>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const loadServer = useCallback(async () => {
    try {
      const status = await mobileApi.offlineStatus(token);
      let queue: { clientId: string; status: string }[] = [];
      if (status.enabled) {
        try {
          const result = await mobileApi.offlineQueue(token, 'all');
          queue = (result.items || []).map(item => ({ clientId: item.clientId, status: item.status }));
        } catch { /* 队列读取失败时仍展示统计。 */ }
      }
      setServer({ enabled: status.enabled, counts: status.counts, queue });
    } catch {
      setServer(null);
    } finally {
      setLoading(false);
    }
  }, [token]);

  useEffect(() => {
    setLocal(readOfflineQueue());
    void loadServer();
  }, [loadServer]);

  const syncNow = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const result = await flushOfflineQueue(token);
      setLocal(readOfflineQueue());
      await loadServer();
      if (!result.enabled) onToast('服务端未开启离线速记，速记仍保留在本机', true);
      else if (result.synced > 0) onToast(`已同步 ${result.synced} 条离线速记`);
      else onToast('没有可同步的离线速记');
    } finally { setBusy(false); }
  };

  const discard = (item: OfflineCapture) => {
    removeOfflineCaptures([item.clientId]);
    setLocal(readOfflineQueue());
    onToast('已丢弃这条离线速记');
  };

  const discardAll = () => {
    if (!local.length) return;
    removeOfflineCaptures(local.map(item => item.clientId));
    setLocal(readOfflineQueue());
    onToast('已丢弃全部离线速记');
  };

  return <div className="mob-offline-page">
    <div className="mob-offline-stats">
      <div><small>本机待同步</small><strong className="mob-num">{local.length}</strong></div>
      <div><small>服务端队列</small><strong className="mob-num">{loading ? '—' : server?.enabled ? server.counts.pending : '—'}</strong></div>
      <div><small>已送达</small><strong className="mob-num">{loading ? '—' : server?.enabled ? server.counts.delivered : '—'}</strong></div>
    </div>
    {!loading && server && !server.enabled && <p className="mob-hint">服务端未开启离线速记（LAGENT_OFFLINE=1），速记只保留在本机，联网后也不会自动上传。</p>}
    {!loading && !server && <p className="mob-hint">暂时读不到服务端队列状态，本机速记仍会保留。</p>}
    <div className="mob-me-actions">
      <button type="button" className="mob-primary mob-btn-sm" disabled={busy || !local.length} onClick={() => void syncNow()}>
        <RefreshCw size={15} className={busy ? 'mob-spin' : ''} />{busy ? '正在同步…' : '立即同步'}
      </button>
      <button type="button" className="mob-danger mob-btn-sm" disabled={busy || !local.length} onClick={discardAll}>
        <Trash2 size={15} />丢弃全部
      </button>
    </div>
    {local.length ? <ul className="mob-offline-list">{local.map(item => <li key={item.clientId} className="mob-offline-item">
      <div>
        <strong>{TYPE_LABELS[item.type] || '速记'}</strong>
        <p>{item.text}</p>
        <small className="mob-num">{relativeTime(item.createdAt)}{item.projectId ? ` · ${item.projectId}` : ''}</small>
      </div>
      <button type="button" className="mob-link" aria-label={`丢弃 ${item.text.slice(0, 12)}`} onClick={() => discard(item)}><Trash2 size={15} />丢弃</button>
    </li>)}</ul> : <EmptyState icon={<CloudOff size={22} />} title="本机没有待同步的离线速记" description="离线时在工作台发送的消息会先存成本机速记。" />}
  </div>;
}
