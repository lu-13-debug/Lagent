import { useEffect, useState } from 'react';
import { Check, RefreshCw, RotateCcw, X } from 'lucide-react';
import { api } from '../api';
import { formatFileSize } from './ProjectFilePreview';
import type { WorkMemoryDreamRun, WorkMemoryNote, WorkMemoryPage, WorkMemoryPageGraph, WorkMemorySetting, WorkMemorySnapshot, WorkMemoryStats } from '../superagent';

const MEMORY_KIND_LABELS: Record<string, string> = {
  rule: '规则', trap: '陷阱', decision: '决策', constraint: '约束', fact: '事实', preference: '偏好'
};
const DREAM_CHANGE_LABELS: Record<string, string> = {
  'transcript-mismatch': '措辞与来源不符',
  'source-missing': '来源缺失',
  'needs-review': '转待复核'
};
const SCOPE_LABELS: Record<string, string> = {
  project: '本项目',
  user: '跨项目',
  agent: '指定 Agent',
  session: '指定会话'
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
  const [dreams, setDreams] = useState<WorkMemoryDreamRun[]>([]);
  const [pages, setPages] = useState<WorkMemoryPage[]>([]);
  const [pageGraph, setPageGraph] = useState<WorkMemoryPageGraph | null>(null);
  const [pageDraft, setPageDraft] = useState({ title: '', body: '', writer: 'desktop', expectedVersion: 0 });
  const [pageBusy, setPageBusy] = useState(false);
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
        setDreams([]);
        setPages([]);
        setPageGraph(null);
        return;
      }
      const [listed, rows, dreamRows, pageRows] = await Promise.all([
        api.workMemoryNotes(projectId, { limit: 100 }),
        api.workMemorySnapshots(projectId),
        api.workMemoryDreams(projectId),
        api.workMemoryPages(projectId)
      ]);
      setNotes(listed.notes);
      setStats(listed.stats);
      setSnapshots(rows.snapshots);
      setDreams(dreamRows.dreams);
      setPages(pageRows.pages);
      setPageGraph(pageRows.graph);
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
  const changeScope = async (note: WorkMemoryNote, scope: 'project' | 'user' | 'agent' | 'session') => {
    if (note.scope === scope) return;
    let scopeKey = '';
    if (scope === 'agent' || scope === 'session') {
      const value = window.prompt(scope === 'agent' ? '输入执行器 ID（例如 model / codex）' : '输入会话 ID', note.scopeKey || '');
      scopeKey = (value || '').trim();
      if (!scopeKey) return;
    }
    setBusy(note.id);
    try {
      await api.workMemoryNoteScope(note.id, scope, scopeKey);
      notify(scope === 'project' ? '已改为仅本项目可见。' : scope === 'user' ? '已改为跨项目可见。' : '已绑定到指定范围。');
      await load();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };
  const openPage = (page: WorkMemoryPage) => setPageDraft({ title: page.title, body: page.body, writer: page.writer, expectedVersion: page.version });
  const newPage = () => setPageDraft({ title: '', body: '', writer: pageDraft.writer || 'desktop', expectedVersion: 0 });
  const savePage = async () => {
    if (!pageDraft.title.trim() || !pageDraft.body.trim()) { notify('记忆页标题和正文不能为空。', true); return; }
    setPageBusy(true);
    try {
      await api.workSaveMemoryPage(projectId, {
        title: pageDraft.title.trim(),
        body: pageDraft.body,
        writer: pageDraft.writer.trim() || 'desktop',
        ...(pageDraft.expectedVersion ? { expectedVersion: pageDraft.expectedVersion } : {})
      });
      notify('记忆页已保存并重新编译。');
      setPageDraft(previous => ({ ...previous, expectedVersion: 0 }));
      await load();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setPageBusy(false); }
  };
  const deletePage = async (page: WorkMemoryPage) => {
    if (!window.confirm(`删除记忆页「${page.title}」？`)) return;
    setPageBusy(true);
    try {
      await api.workDeleteMemoryPage(projectId, page.id, page.writer);
      notify('记忆页已删除。');
      if (pageDraft.title === page.title) newPage();
      await load();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setPageBusy(false); }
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
      const transcript = result.transcriptMismatched
        ? `，${result.transcriptMismatched} 条来源在、但措辞对不上（已小幅降低置信度）`
        : '';
      notify(`来源核对完成：${result.verified} 条仍有事件来源，${result.stale} 条已找不到来源${transcript}${result.needsReview ? `，${result.needsReview} 条转入待复核` : ''}。`);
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
                  <span>范围 {SCOPE_LABELS[note.scope] || note.scope}{note.scopeKey ? `（${note.scopeKey}）` : ''}</span>
                  <span>来源 {note.provenanceRunId} · 事件 {note.provenanceEventFrom}-{note.provenanceEventTo}</span>
                  <span>置信度 {note.confidence.toFixed(2)}</span>
                  <span>最后核对 {timeLabel(note.lastVerifiedAt)}</span>
                  <span>批准于 {timeLabel(note.lastApprovedAt)}</span>
                </div>
                <div className="pj-layer-actions">
                  <select value={note.scope} disabled={Boolean(busy)} onChange={event => void changeScope(note, event.target.value as 'project' | 'user' | 'agent' | 'session')} aria-label="笔记作用范围">
                    {Object.entries(SCOPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                  <button type="button" className="pj-link pj-danger" disabled={Boolean(busy)} onClick={() => void retire(note)}><X size={12} />退役</button>
                </div>
              </li>)}
            </ul>}
        </details>
        <details className="pj-layer-fold">
          <summary>记忆页 {pages.length} 个
            <button type="button" className="pj-link" onClick={event => { event.preventDefault(); event.stopPropagation(); newPage(); }}>新建</button>
          </summary>
          {pages.length === 0
            ? <p className="pj-empty">还没有记忆页。把稳定的项目规则、术语或决策写成一页，用 [[双链]] 连接其他页。</p>
            : <ul className="pj-layer-list">
              {pages.map(page => <li key={page.id} className="pj-layer-note">
                <div className="pj-layer-note-head"><strong>{page.title}</strong><span className="pj-layer-kind">v{page.version} · {page.writer}</span></div>
                <div className="pj-layer-meta"><span>链接 {(pageGraph?.backlinks?.[page.title] || []).length} 个反向链接 · 更新 {timeLabel(page.updatedAt)}</span></div>
                <div className="pj-layer-actions"><button type="button" className="pj-link" onClick={() => openPage(page)}>编辑</button><button type="button" className="pj-link pj-danger" disabled={pageBusy} onClick={() => void deletePage(page)}>删除</button></div>
              </li>)}
            </ul>}
          {pageGraph?.dangling?.length ? <p className="pj-inline-note">悬空链接：{pageGraph.dangling.map(title => `[[${title}]]`).join('、')}</p> : null}
          <div className="pj-page-editor">
            <label>标题<input value={pageDraft.title} maxLength={120} placeholder="例如：发布流程" onChange={event => setPageDraft(previous => ({ ...previous, title: event.target.value }))} /></label>
            <label>writer<input value={pageDraft.writer} maxLength={80} placeholder="只有同一 writer 能覆盖" onChange={event => setPageDraft(previous => ({ ...previous, writer: event.target.value }))} /></label>
            <label>正文<textarea rows={6} value={pageDraft.body} maxLength={20000} placeholder={'规则……\n参见 [[发布流程]]'} onChange={event => setPageDraft(previous => ({ ...previous, body: event.target.value }))} /></label>
            <div className="pj-layer-actions"><button type="button" className="sa-button sa-primary" disabled={pageBusy || !pageDraft.title.trim() || !pageDraft.body.trim()} onClick={() => void savePage()}>{pageBusy ? '保存中…' : pageDraft.expectedVersion ? '保存更新' : '保存新页'}</button></div>
          </div>
        </details>
        <details className="pj-layer-fold">
          <summary>核对记录 {dreams.length} 次</summary>
          {dreams.length === 0
            ? <p className="pj-empty">还没有核对记录。手动核对或开启定时 dreaming 后会出现在这里。</p>
            : <ul className="pj-layer-snapshots">
              {dreams.map(run => <li key={run.id} className="pj-layer-snapshot pj-layer-dream">
                <div>
                  <strong>{timeLabel(run.startedAt)} · {run.trigger === 'scheduled' ? '定时' : '手动'}</strong>
                  <span>{run.report
                    ? `来源 ${run.report.verified} · 失效 ${run.report.stale} · 待复核 ${run.report.needsReview}${run.report.transcriptMismatched ? ` · 措辞不符 ${run.report.transcriptMismatched}` : ''}`
                    : '旧记录没有报告明细'}</span>
                </div>
                {run.report?.changes?.length ? <ul className="pj-layer-diff">
                  {run.report.changes.map(change => <li key={change.noteId} className={`is-${change.kind}`}>
                    <span className="pj-layer-diff-kind">{DREAM_CHANGE_LABELS[change.kind] || change.kind}</span>
                    <strong>{change.title}</strong>
                    <span>置信度 {change.confidenceFrom.toFixed(2)} → {change.confidenceTo.toFixed(2)}{change.statusTo && change.statusTo !== change.statusFrom ? ` · 状态 ${change.statusFrom} → ${change.statusTo}` : ''}</span>
                  </li>)}
                </ul> : null}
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
