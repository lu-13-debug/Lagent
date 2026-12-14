import { useEffect, useState } from 'react';
import { Play, Pause, RefreshCw } from 'lucide-react';
import { mobileApi } from './mobile-api';
import type { MobileRoutine } from './types';

function scheduleText(schedule: MobileRoutine['schedule']) {
  if (schedule.kind === 'interval') return `每 ${Math.max(5, Math.round(Number(schedule.intervalMs) / 60000))} 分钟`;
  if (schedule.kind === 'daily') return `每天 ${String(schedule.at || '')}`;
  if (schedule.kind === 'cron') return `cron ${String(schedule.expression || '')}`;
  if (schedule.kind === 'webhook') return 'Webhook';
  if (schedule.kind === 'git') return 'Git 提交';
  if (schedule.kind === 'file') return '文件变化';
  return '仅手动';
}

export function MobileRoutines({ token, onToast }: { token: string; onToast: (message: string, error?: boolean) => void }) {
  const [rows, setRows] = useState<MobileRoutine[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const load = async () => {
    setLoading(true);
    try { setRows((await mobileApi.routines(token)).routines); }
    catch (error) { onToast((error as Error).message || '读取例行任务失败', true); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [token]);
  const toggle = async (row: MobileRoutine) => {
    setBusy(row.id);
    try {
      const result = await mobileApi.setRoutineEnabled(token, row.id, !row.enabled);
      setRows(previous => previous.map(item => item.id === row.id ? result.routine : item));
    } catch (error) { onToast((error as Error).message || '操作失败', true); }
    finally { setBusy(''); }
  };
  const run = async (row: MobileRoutine) => {
    setBusy(row.id);
    try {
      const result = await mobileApi.runRoutine(token, row.id);
      setRows(previous => previous.map(item => item.id === row.id ? result.routine : item));
      onToast(result.skipped || (result.waitingNode ? '目标电脑离线，已排队等待上线。' : result.autoApproved ? '已自动执行。' : '已创建建议工单，等待批准。'));
    } catch (error) { onToast((error as Error).message || '运行失败', true); }
    finally { setBusy(''); }
  };
  return <section className="mob-routines" aria-label="例行任务">
    <div className="mob-routine-head"><div><p className="mob-kicker">定时</p><h2>例行任务</h2></div><button type="button" className="mob-link" disabled={loading} onClick={() => void load()}><RefreshCw size={14} />刷新</button></div>
    {loading && !rows.length ? <div className="mob-skeleton is-card" /> : null}
    {!loading && !rows.length ? <p className="mob-empty-inline">还没有例行任务，可在电脑端创建。</p> : null}
    <ul className="mob-routine-list">{rows.map(row => <li key={row.id} className="mob-routine">
      <div className="mob-routine-main">
        <strong>{row.name}</strong>
        <small>{scheduleText(row.schedule)}{row.nextAt ? ` · 下次 ${new Date(row.nextAt).toLocaleString('zh-CN')}` : ''}</small>
        {row.lastError ? <small className="mob-routine-error">{row.lastError}</small> : null}
      </div>
      <div className="mob-routine-actions">
        <button type="button" className="mob-secondary" disabled={busy === row.id} onClick={() => void run(row)}><Play size={14} />运行</button>
        <button type="button" className="mob-link" disabled={busy === row.id} onClick={() => void toggle(row)}>{row.enabled ? <><Pause size={13} />暂停</> : <><Play size={13} />恢复</>}</button>
      </div>
    </li>)}</ul>
  </section>;
}
