import { useEffect, useState } from 'react';
import { Pause, Play, Plus, RefreshCw, X } from 'lucide-react';
import { mobileApi } from './mobile-api';
import { time } from './display';
import type { MobileProject, MobileRoutine, MobileRoutineSchedule } from './types';
import { buildBeijingDateSchedule, defaultRoutineDate, formatWallClock } from '../routine-time';

export type RoutineExecutor = { id: string; name: string };
const DEFAULT_EXECUTORS: RoutineExecutor[] = [{ id: 'model', name: 'Lagent' }];

function scheduleText(schedule: MobileRoutine['schedule']) {
  if (schedule.kind === 'interval') return `每 ${Math.max(5, Math.round(Number(schedule.intervalMs) / 60000))} 分钟`;
  if (schedule.kind === 'date') return `固定日期 ${formatWallClock(String(schedule.at || ''))}`;
  if (schedule.kind === 'daily') return `每天 ${String(schedule.at || '')}`;
  if (schedule.kind === 'cron') return `cron ${String(schedule.expression || '')}`;
  if (schedule.kind === 'webhook') return 'Webhook';
  if (schedule.kind === 'git') return 'Git 提交';
  if (schedule.kind === 'file') return '文件变化';
  return '仅手动';
}

export function MobileRoutines({ token, projects, executors, onToast }: {
  token: string; projects: MobileProject[]; executors: RoutineExecutor[];
  onToast: (message: string, error?: boolean) => void;
}) {
  const executorOptions = executors.length ? executors : DEFAULT_EXECUTORS;
  const [rows, setRows] = useState<MobileRoutine[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [projectId, setProjectId] = useState(projects[0]?.id || '');
  const [executorId, setExecutorId] = useState(executorOptions[0].id);
  const [prompt, setPrompt] = useState('');
  const [scheduleKind, setScheduleKind] = useState<'date' | 'interval'>('date');
  const initialDate = useState(() => defaultRoutineDate())[0];
  const [month, setMonth] = useState(initialDate.month);
  const [day, setDay] = useState(initialDate.day);
  const [at, setAt] = useState(initialDate.time);
  const [intervalMinutes, setIntervalMinutes] = useState(60);
  const dateSchedule = scheduleKind === 'date' ? buildBeijingDateSchedule(month, day, at) : null;

  useEffect(() => {
    if (!projects.some(project => project.id === projectId)) setProjectId(projects[0]?.id || '');
  }, [projects, projectId]);
  useEffect(() => {
    if (!executorOptions.some(executor => executor.id === executorId)) setExecutorId(executorOptions[0].id);
  }, [executorOptions, executorId]);

  const load = async () => {
    setLoading(true);
    try { setRows((await mobileApi.routines(token)).routines); }
    catch (error) { onToast((error as Error).message || '读取定时任务失败', true); }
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

  const canPublish = Boolean(name.trim() && projectId && executorId && prompt.trim()
    && (scheduleKind === 'interval' ? Number.isFinite(intervalMinutes) && intervalMinutes >= 5 : dateSchedule?.ok));
  const publish = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canPublish || saving) return;
    setSaving(true);
    try {
      const schedule: MobileRoutineSchedule = scheduleKind === 'date'
        ? (dateSchedule?.ok ? { kind: 'date', at: dateSchedule.at, tz: dateSchedule.tz } : { kind: 'date', at: '', tz: 'Asia/Shanghai' })
        : { kind: 'interval', intervalMs: Math.max(5, Math.round(intervalMinutes)) * 60000 };
      const result = await mobileApi.createRoutine(token, {
        name: name.trim(), projectId, executorId, promptTemplate: prompt.trim(), schedule
      });
      setRows(previous => [result.routine, ...previous.filter(item => item.id !== result.routine.id)]);
      setCreating(false);
      setName(''); setPrompt('');
      onToast('定时任务已发布。');
    } catch (error) { onToast((error as Error).message || '发布失败', true); }
    finally { setSaving(false); }
  };

  return <section className="mob-routines" aria-label="定时任务">
    <div className="mob-routine-head">
      <span className="mob-routine-count">{loading && !rows.length ? '读取中…' : `${rows.length} 个定时任务`}</span>
      <div className="mob-routine-tools">
        <button type="button" className="mob-icon mob-routine-refresh" aria-label="刷新定时任务" disabled={loading} onClick={() => void load()}><RefreshCw size={16} className={loading ? 'mob-spin' : ''} /></button>
        <button type="button" className="mob-primary mob-routine-new" disabled={!projects.length} onClick={() => setCreating(value => !value)}>{creating ? <X size={15} /> : <Plus size={15} />}{creating ? '取消' : '新建'}</button>
      </div>
    </div>
    {creating && <form className="mob-routine-form" onSubmit={publish}>
      <div className="mob-routine-grid">
        <label className="wide">名称<input value={name} maxLength={80} placeholder="例如：每日项目巡检" onChange={event => setName(event.target.value)} /></label>
        <label>项目<select value={projectId} onChange={event => setProjectId(event.target.value)}>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
        <label>执行者<select value={executorId} onChange={event => setExecutorId(event.target.value)}>{executorOptions.map(executor => <option key={executor.id} value={executor.id}>{executor.name}</option>)}</select></label>
        <label>触发<select value={scheduleKind} onChange={event => setScheduleKind(event.target.value as 'date' | 'interval')}><option value="date">固定日期（北京时间）</option><option value="interval">固定间隔</option></select></label>
        {scheduleKind === 'date' && <><label>月份<select aria-label="月份" value={month} onChange={event => setMonth(Number(event.target.value) || 1)}>{Array.from({ length: 12 }, (_, index) => index + 1).map(value => <option key={value} value={value}>{value} 月</option>)}</select></label><label>日期<select aria-label="日期" value={day} onChange={event => setDay(Number(event.target.value) || 1)}>{Array.from({ length: 31 }, (_, index) => index + 1).map(value => <option key={value} value={value}>{value} 日</option>)}</select></label><label>时间（时:分）<input aria-label="时间" type="time" value={at} required onChange={event => setAt(event.target.value)} /></label></>}
        {scheduleKind === 'interval' && <label>间隔（分钟，至少 5）<input type="number" min={5} max={43200} value={intervalMinutes} onChange={event => setIntervalMinutes(event.target.valueAsNumber)} /></label>}
        <label className="wide">任务说明<textarea rows={3} maxLength={4000} value={prompt} placeholder="要检查什么、输出什么；支持 {{project}}、{{date}}" onChange={event => setPrompt(event.target.value)} /></label>
      </div>
      {scheduleKind === 'date' && <p className={`mob-hint ${dateSchedule?.ok ? '' : 'is-error'}`}>{dateSchedule?.ok ? `将于 ${formatWallClock(dateSchedule.at)} 触发一次，到点后自动停用` : dateSchedule?.error}</p>}
      <p className="mob-hint">发布后只创建建议工单，批准后才执行；固定日期按北京时间选择，跟随电脑时钟。</p>
      <div className="mob-routine-form-actions">
        <button type="button" className="mob-secondary" onClick={() => setCreating(false)}>取消</button>
        <button type="submit" className="mob-primary" disabled={!canPublish || saving}>{saving ? '发布中…' : '发布任务'}</button>
      </div>
    </form>}
    {loading && !rows.length ? <div className="mob-skeleton is-card" /> : null}
    {!loading && !rows.length ? <p className="mob-empty-inline">{projects.length ? '还没有定时任务，点「新建」发布一个。' : '还没有可用项目，先在电脑端导入工作文件夹。'}</p> : null}
    <ul className="mob-routine-list">{rows.map(row => {
      const project = projects.find(item => item.id === row.projectId)?.name || '';
      const next = row.nextAt ? `下次 ${time(row.nextAt)}`.replace(' ', '\u00a0') : '';
      const meta = [project, scheduleText(row.schedule), next].filter(Boolean);
      return <li key={row.id} className="mob-routine">
        <div className="mob-routine-main">
          <strong>{row.name}</strong>
          <small className="mob-routine-meta">{meta.map(part => <span key={part}>{part}</span>)}</small>
          {row.lastError ? <small className="mob-routine-error">{row.lastError}</small> : null}
        </div>
        <div className="mob-routine-actions">
          <button type="button" className="mob-link mob-routine-run" disabled={busy === row.id} onClick={() => void run(row)}><Play size={14} />运行</button>
          <button type="button" className="mob-link" disabled={busy === row.id} onClick={() => void toggle(row)}>{row.enabled ? <><Pause size={13} />暂停</> : <><Play size={13} />恢复</>}</button>
        </div>
      </li>;
    })}</ul>
  </section>;
}
