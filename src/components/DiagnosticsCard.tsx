import { useEffect, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import { api } from '../api';

type Snapshot = Awaited<ReturnType<typeof api.workTelemetry>>;

const duration = (ms: number) => {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分钟`;
};

const rows = (bucket: Record<string, number>) => Object.entries(bucket || {}).sort((left, right) => right[1] - left[1]).slice(0, 8);

// 诊断只读聚合计数，不含用户、项目、任务与原文；用来判断“失败集中在哪类命令/附件”。
export function DiagnosticsCard() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try { setSnapshot(await api.workTelemetry()); }
    catch (cause) { setError((cause as Error).message || '读取诊断信息失败'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  return <article className="sa-card">
    <div className="sa-section-head">
      <h2><Activity size={16} />运行诊断</h2>
      <button type="button" className="sa-link" disabled={loading} onClick={() => void load()}><RefreshCw size={13} />{loading ? '读取中…' : '刷新'}</button>
    </div>
    <p>只有聚合计数与运行时长，不含用户、项目、任务、附件 ID 或任何原文。</p>
    {error && <p className="sa-error-text" role="alert">{error}</p>}
    {snapshot && <>
      <p className="sa-inline-note">服务启动于 {new Date(snapshot.startedAt).toLocaleString('zh-CN', { hour12: false })}，已运行 {duration(snapshot.uptimeMs)}。</p>
      <div className="sa-eval-report-list">
        {([['命令', snapshot.commands], ['附件', snapshot.attachments], ['预览', snapshot.previews]] as const).map(([label, bucket]) => <div key={label} className="sa-rail-change">
          <strong>{label}</strong>
          {rows(bucket).length
            ? <ul className="sa-eval-report-failed">{rows(bucket).map(([key, count]) => <li key={key}><code>{key}</code> · {count}</li>)}</ul>
            : <span className="sa-inline-note">还没有记录。</span>}
        </div>)}
      </div>
    </>}
  </article>;
}
