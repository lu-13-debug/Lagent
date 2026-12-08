import { useEffect, useState } from 'react';
import { Check, RefreshCw, RotateCcw, X } from 'lucide-react';
import { api } from '../api';
import { formatFileSize } from './ProjectFilePreview';
import type { WorkMemoryNote, WorkMemorySetting, WorkMemorySnapshot, WorkMemoryStats } from '../superagent';

const MEMORY_KIND_LABELS: Record<string, string> = {
  rule: '规则', trap: '陷阱', decision: '决策', constraint: '约束', fact: '事实', preference: '偏好'
};
const timeLabel = (value: string | null) => value
  ? new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  : '未核对';

type Props = {
  projectId: string;
  notify: (text: string, error?: boolean) => void;
  // 父级「刷新」只负责旧记忆列表；递增该值让分层区域一起重读。
  refreshToken?: number;
};

export function ProjectMemoryLayers({ projectId, notify, refreshToken = 0 }: Props) {
  const [available, setAvailable] = useState(false);
  const [setting, setSetting] = useState<WorkMemorySetting | null>(null);
  const [notes, setNotes] = useState<WorkMemoryNote[]>([]);
  const [stats, setStats] = useState<WorkMemoryStats | null>(null);
  const [snapshots, setSnapshots] = useState<WorkMemorySnapshot[]>([]);
  const [busy, setBusy] = useState('');

  const load = async () => {
    if (!projectId) return;
    setBusy('load');
    try {
      const next = await api.workMemorySettings(projectId);
      setSetting(next);
      setAvailable(true);
      if (!next.enabled) {
        setNotes([]);
        setStats(null);
        setSnapshots([]);
        return;
      }
      const [listed, rows] = await Promise.all([
        api.workMemoryNotes(projectId, { limit: 100 }),
        api.workMemorySnapshots(projectId)
      ]);
      setNotes(listed.notes);
      setStats(listed.stats);
      setSnapshots(rows.snapshots);
    } catch (cause) {
      // 全局开关关闭时接口是 404：安静隐藏，不影响原有项目记忆。
      if ((cause as { status?: number }).status === 404) {
        setAvailable(false);
        setSetting(null);
        return;
      }
      notify((cause as Error).message, true);
    } finally { setBusy(''); }
  };

  useEffect(() => { void load(); }, [projectId, refreshToken]);

  const toggle = async (enabled: boolean) => {
    setBusy('toggle');
    try {
      setSetting(await api.workSaveMemorySettings(projectId, enabled));
      notify(enabled ? '已开启经验记忆：确认后的笔记会注入新会话。' : '已关闭经验记忆；已有笔记与快照保留。');
      await load();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };
  const decide = async (note: WorkMemoryNote, decision: 'approve' | 'reject') => {
    setBusy(note.id);
    try {
      await api.workMemoryNoteDecision(note.id, decision);
      notify(decision === 'approve' ? '已确认这条笔记，会进入下一次注入快照。' : '已驳回这条笔记。');
      await load();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };
  const retire = async (note: WorkMemoryNote) => {
    setBusy(note.id);
    try {
      await api.workMemoryRetireNote(note.id);
      notify('已退役这条笔记：保留来源记录，不再注入新会话。');
      await load();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };
  const dream = async () => {
    setBusy('dream');
    try {
      const { dream: result } = await api.workMemoryDream(projectId);
      notify(`来源核对完成：${result.verified} 条仍有事件来源，${result.stale} 条已找不到来源${result.needsReview ? `，${result.needsReview} 条转入待复核` : ''}。`);
      await load();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };
  const recompile = async () => {
    setBusy('recompile');
    try {
      const { snapshot } = await api.workMemoryRecompile(projectId);
      notify(snapshot ? '已重新编译注入快照，下一次会话使用新内容。' : '没有可注入的已确认笔记；注入内容为空，旧 digest 会接管。');
      await load();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };
  const rollback = async (snapshot: WorkMemorySnapshot) => {
    setBusy(snapshot.id);
    try {
      await api.workRollbackMemorySnapshot(projectId, snapshot.id);
      notify('已回滚到这份注入快照；之后的新会话会使用它。');
      await load();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  if (!available || !setting) return null;
  const candidates = notes.filter(note => note.status === 'candidate');
  const needsReview = notes.filter(note => note.status === 'needs_review');
  const confirmed = notes.filter(note => note.status === 'confirmed');
  const trustBadge = (note: WorkMemoryNote) => note.sourceTrust === 'external' || note.sourceTrust === 'mixed'
    ? <span className="pj-layer-kind is-trap">来源含外部内容</span>
    : null;
  return <section className="pj-layer-memory">
    <div className="pj-layer-head">
      <div>
        <strong>经验记忆</strong>
        <p className="pj-note">执行后提取候选笔记；人工确认后才注入新会话。</p>
      </div>
      <label className="pj-layer-toggle">
        <input type="checkbox" checked={setting.enabled} disabled={busy === 'toggle'} onChange={event => void toggle(event.target.checked)} />
        启用
      </label>
    </div>
    {!setting.enabled
      ? <p className="pj-empty">开启后，新会话开始时只读注入已确认的规则；候选笔记不会自动生效。</p>
      : <>
        <div className="pj-layer-stats">
          <span>候选 {stats?.candidate ?? 0}</span>
          <span>待复核 {stats?.needsReview ?? 0}</span>
          <span>已确认 {stats?.confirmed ?? 0}</span>
          <span>已退役 {stats?.retired ?? 0}</span>
          <button type="button" className="pj-link" disabled={busy === 'dream'} onClick={() => void dream()}>{busy === 'dream' ? '核对中…' : '手动核对来源'}</button>
        </div>
        {needsReview.length > 0 && <ul className="pj-layer-list">
          {needsReview.map(note => <li key={note.id} className="pj-layer-note is-review">
            <div className="pj-layer-note-head">
              <strong>{note.title}</strong>
              <span className="pj-layer-kind is-trap">待复核 · 连续 {note.staleChecks} 次找不到来源</span>
              {trustBadge(note)}
            </div>
            <pre className="pj-layer-body">{note.body}</pre>
            <div className="pj-layer-meta">
              <span>来源 {note.provenanceRunId} · 事件 {note.provenanceEventFrom}-{note.provenanceEventTo}</span>
              <span>置信度 {note.confidence.toFixed(2)}</span>
              <span>最后核对 {timeLabel(note.lastVerifiedAt)}</span>
            </div>
            <div className="pj-layer-actions">
              <button type="button" className="pj-link pj-ok" disabled={Boolean(busy)} onClick={() => void decide(note, 'approve')}><Check size={12} />重新确认</button>
              <button type="button" className="pj-link pj-danger" disabled={Boolean(busy)} onClick={() => void retire(note)}><X size={12} />退役</button>
            </div>
          </li>)}
        </ul>}
        {candidates.length === 0
          ? <p className="pj-empty">没有待确认的候选笔记。</p>
          : <ul className="pj-layer-list">
            {candidates.map(note => <li key={note.id} className="pj-layer-note">
              <div className="pj-layer-note-head">
                <strong>{note.title}</strong>
                <span className={`pj-layer-kind is-${note.kind}`}>{MEMORY_KIND_LABELS[note.kind] || note.kind}</span>
                {trustBadge(note)}
              </div>
              <pre className="pj-layer-body">{note.body}</pre>
              <div className="pj-layer-meta">
                <span>来源 {note.provenanceRunId} · 事件 {note.provenanceEventFrom}-{note.provenanceEventTo}</span>
                <span>置信度 {note.confidence.toFixed(2)}</span>
                <span>最后核对 {timeLabel(note.lastVerifiedAt)}</span>
              </div>
              <div className="pj-layer-actions">
                <button type="button" className="pj-link pj-ok" disabled={Boolean(busy)} onClick={() => void decide(note, 'approve')}><Check size={12} />确认</button>
                <button type="button" className="pj-link pj-danger" disabled={Boolean(busy)} onClick={() => void decide(note, 'reject')}><X size={12} />驳回</button>
              </div>
            </li>)}
          </ul>}
        <details className="pj-layer-fold">
          <summary>已确认笔记 {confirmed.length} 条</summary>
          {confirmed.length === 0
            ? <p className="pj-empty">还没有确认的笔记。</p>
            : <ul className="pj-layer-list">
              {confirmed.map(note => <li key={note.id} className="pj-layer-note">
                <div className="pj-layer-note-head">
                  <strong>{note.title}</strong>
                  <span className={`pj-layer-kind is-${note.kind}`}>{MEMORY_KIND_LABELS[note.kind] || note.kind}</span>
                  {trustBadge(note)}
                </div>
                <pre className="pj-layer-body">{note.body}</pre>
                <div className="pj-layer-meta">
                  <span>来源 {note.provenanceRunId} · 事件 {note.provenanceEventFrom}-{note.provenanceEventTo}</span>
                  <span>置信度 {note.confidence.toFixed(2)}</span>
                  <span>最后核对 {timeLabel(note.lastVerifiedAt)}</span>
                  <span>批准于 {timeLabel(note.lastApprovedAt)}</span>
                </div>
                <div className="pj-layer-actions">
                  <button type="button" className="pj-link pj-danger" disabled={Boolean(busy)} onClick={() => void retire(note)}><X size={12} />退役</button>
                </div>
              </li>)}
            </ul>}
        </details>
        <details className="pj-layer-fold">
          <summary>注入快照 {snapshots.length} 份
            <button type="button" className="pj-link" disabled={Boolean(busy)} onClick={event => { event.preventDefault(); event.stopPropagation(); void recompile(); }}>
              <RefreshCw size={12} />{busy === 'recompile' ? '编译中…' : '重新编译'}
            </button>
          </summary>
          {snapshots.length === 0
            ? <p className="pj-empty">确认至少一条笔记后会生成第一份快照。</p>
            : <ul className="pj-layer-snapshots">
              {snapshots.map(snapshot => <li key={snapshot.id} className="pj-layer-snapshot">
                <div>
                  <strong>{timeLabel(snapshot.compiledAt)}{snapshot.pinned ? ' · 已固定' : ''}</strong>
                  <span>{snapshot.noteIds.length} 条笔记 · {formatFileSize(snapshot.bytes)} · {snapshot.hash.slice(0, 8)}</span>
                </div>
                <button type="button" className="pj-link" disabled={Boolean(busy) || snapshots[0]?.id === snapshot.id} onClick={() => void rollback(snapshot)}>
                  <RotateCcw size={12} />{snapshots[0]?.id === snapshot.id ? '当前' : '回滚至此'}
                </button>
              </li>)}
            </ul>}
        </details>
      </>}
  </section>;
}
