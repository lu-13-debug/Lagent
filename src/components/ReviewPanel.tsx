import { Fragment, useEffect, useMemo, useState } from 'react';
import { Check, MessageSquarePlus, RefreshCw, Send, Trash2, X } from 'lucide-react';
import { api } from '../api';
import type { WorkDiff, WorkDiffFile, WorkDiffLine, WorkLineReview } from '../superagent';
import '../projects.css';

// 行级评审：左侧文件、中间 diff、右侧批注。批注按「文件 + 侧 + 行」锚定，
// 发送时把所有未发送批注合成一条提示，交给指定 Agent 执行。
type Props = {
  threadId?: string;
  workspaceId?: string;
  executors?: { id: string; name: string }[];
  notify?: (text: string, error?: boolean) => void;
  onSent?: (ticketId: string) => void;
};

const STATUS_LABEL: Record<string, string> = { open: '未解决', resolved: '已解决', stale: '已失联' };

function lineOf(line: WorkDiffLine): { side: 'new' | 'old'; number: number } | null {
  if (typeof line.newLine === 'number') return { side: 'new', number: line.newLine };
  if (typeof line.oldLine === 'number') return { side: 'old', number: line.oldLine };
  return null;
}

function fileReviews(reviews: WorkLineReview[], file: string) {
  return reviews.filter(row => row.file === file);
}

export function ReviewPanel({ threadId = '', workspaceId = '', executors = [], notify, onSent }: Props) {
  const source = useMemo(() => ({
    ...(workspaceId ? { workspaceId } : {}),
    ...(threadId ? { threadId } : {})
  }), [workspaceId, threadId]);
  const [diff, setDiff] = useState<WorkDiff | null>(null);
  const [reviews, setReviews] = useState<WorkLineReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedFile, setSelectedFile] = useState('');
  const [draft, setDraft] = useState<{ file: string; side: 'new' | 'old'; line: number; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [sendOpen, setSendOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [promptCount, setPromptCount] = useState(0);
  const [executorId, setExecutorId] = useState(executors[0]?.id || '');

  const load = async () => {
    if (!workspaceId && !threadId) { setDiff(null); setReviews([]); setLoading(false); return; }
    setLoading(true);
    setError('');
    try {
      const [nextDiff, nextReviews] = await Promise.all([api.workReviewDiff(source), api.workReviews(source)]);
      setDiff(nextDiff);
      setReviews(nextReviews.reviews);
      setSelectedFile(previous => previous && nextDiff.files.some(file => file.path === previous) ? previous : '');
    } catch (cause) {
      setError((cause as Error).message);
      setDiff(null);
      setReviews([]);
    } finally { setLoading(false); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [workspaceId, threadId]);
  useEffect(() => { setExecutorId(previous => previous || executors[0]?.id || ''); }, [executors]);

  const openCount = reviews.filter(row => row.status === 'open').length;
  const files = diff?.files || [];
  const visibleFiles = selectedFile ? files.filter(file => file.path === selectedFile) : files;

  const saveDraft = async () => {
    if (!draft || !draft.text.trim()) return;
    setBusy('save');
    try {
      const result = await api.workCreateReview({ ...source, file: draft.file, side: draft.side, line: draft.line, body: draft.text.trim() });
      setReviews(previous => [...previous, result.review]);
      setDraft(null);
    } catch (cause) { notify?.((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const setStatus = async (row: WorkLineReview, status: 'open' | 'resolved') => {
    setBusy(row.id);
    try {
      const result = await api.workUpdateReview(row.id, { status });
      setReviews(previous => previous.map(item => item.id === row.id ? result.review : item));
    } catch (cause) { notify?.((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const remove = async (row: WorkLineReview) => {
    setBusy(row.id);
    try {
      await api.workDeleteReview(row.id);
      setReviews(previous => previous.filter(item => item.id !== row.id));
    } catch (cause) { notify?.((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const openSend = async () => {
    setBusy('preview');
    try {
      const result = await api.workReviewPrompt(source);
      if (!result.count) { notify?.('没有待发送的批注。', true); return; }
      setPrompt(result.prompt);
      setPromptCount(result.count);
      setSendOpen(true);
    } catch (cause) { notify?.((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const doSend = async () => {
    setBusy('send');
    try {
      const result = await api.workSendReviews({ ...source, executorId: executorId || undefined });
      notify?.(`已发送 ${result.count} 条批注${result.ticketId ? `，工单 ${result.ticketId.slice(0, 8)}` : ''}。`);
      setSendOpen(false);
      await load();
      onSent?.(result.ticketId);
    } catch (cause) { notify?.((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const renderFile = (file: WorkDiffFile) => {
    const fileComments = fileReviews(reviews, file.path);
    return <section className="rv-file" key={file.path} id={`rv-${file.path}`}>
      <header className="rv-file-head">
        <code>{file.path}</code>
        <span>{file.additions > 0 ? <em className="ws-diff-add">+{file.additions}</em> : null} {file.deletions > 0 ? <em className="ws-diff-del">-{file.deletions}</em> : null}</span>
      </header>
      {file.binary ? <p className="rv-note">二进制文件，无法逐行批注。</p> : file.hunks.map((hunk, hunkIndex) => <div className="rv-hunk" key={hunkIndex}>
        <div className="rv-hunk-head">{hunk.header}</div>
        <table className="rv-table"><tbody>
          {hunk.lines.map((line, lineIndex) => {
            const spot = lineOf(line);
            const marked = spot ? fileComments.filter(row => row.side === spot.side && row.line === spot.number) : [];
            const isDraft = Boolean(draft && spot && draft.file === file.path && draft.side === spot.side && draft.line === spot.number);
            return <Fragment key={lineIndex}>
              <tr className={`rv-line is-${line.kind}${marked.length ? ' has-review' : ''}`}>
                <td className="rv-gutter">
                  {spot && <button type="button" title={`批注第 ${spot.number} 行`} aria-label="添加批注" onClick={() => setDraft({ file: file.path, side: spot.side, line: spot.number, text: '' })}><MessageSquarePlus size={11} /></button>}
                </td>
                <td className="ws-diff-num">{line.oldLine ?? ''}</td>
                <td className="ws-diff-num">{line.newLine ?? ''}</td>
                <td className="ws-diff-mark">{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}</td>
                <td className="ws-diff-text">{line.text || ' '}{marked.length ? <em className="rv-line-count" title={marked.map(row => row.body).join('\n')}>{marked.length}</em> : null}</td>
              </tr>
              {isDraft && draft && <tr className="rv-draft-row"><td colSpan={5}>
                <div className="rv-draft">
                  <span className="rv-draft-anchor">{draft.file}:{draft.line}（{draft.side === 'new' ? '新行' : '旧行'}）</span>
                  <textarea
                    autoFocus
                    rows={3}
                    value={draft.text}
                    maxLength={4096}
                    placeholder="写清楚要改什么；保存后会出现在右侧批注列表。"
                    onChange={event => setDraft({ ...draft, text: event.target.value })}
                    onKeyDown={event => {
                      if (event.key === 'Escape') { event.preventDefault(); setDraft(null); }
                      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void saveDraft(); }
                    }}
                  />
                  <span className="rv-draft-actions">
                    <button type="button" className="pj-btn" onClick={() => setDraft(null)}>取消<kbd>Esc</kbd></button>
                    <button type="button" className="pj-btn pj-primary" disabled={busy === 'save' || !draft.text.trim()} onClick={() => void saveDraft()}>保存批注<kbd>Ctrl↵</kbd></button>
                  </span>
                </div>
              </td></tr>}
            </Fragment>;
          })}
        </tbody></table>
      </div>)}
      {fileComments.length > 0 && <p className="rv-note">这个文件有 {fileComments.length} 条批注。</p>}
    </section>;
  };

  if (!workspaceId && !threadId) return <p className="pj-empty">这个任务没有可评审的改动。</p>;

  return <div className="rv-panel">
    <aside className="rv-files" aria-label="改动文件">
      <button type="button" className={selectedFile ? '' : 'is-active'} onClick={() => setSelectedFile('')}>
        全部改动<span>{files.length}</span>
      </button>
      {files.map(file => <button type="button" key={file.path} className={selectedFile === file.path ? 'is-active' : ''} onClick={() => setSelectedFile(file.path)} title={file.path}>
        <span className="rv-file-name">{file.path}</span>
        {fileReviews(reviews, file.path).filter(row => row.status === 'open').length > 0 && <em>{fileReviews(reviews, file.path).filter(row => row.status === 'open').length}</em>}
      </button>)}
      <span className="rv-files-hint">点行号前的按钮添加批注；批注跟随行内容，不跟行号。</span>
    </aside>

    <div className="rv-main">
      <header className="rv-toolbar">
        <span><strong>{openCount}</strong> 条未解决{reviews.some(row => row.status === 'stale') ? ` · ${reviews.filter(row => row.status === 'stale').length} 条已失联` : ''}</span>
        <span className="pj-head-actions">
          <button type="button" className="pj-btn" disabled={loading} onClick={() => void load()}><RefreshCw size={12} />刷新</button>
          <button type="button" className="pj-btn pj-primary" disabled={!openCount || busy === 'preview'} onClick={() => void openSend()}><Send size={12} />发送给 Agent</button>
        </span>
      </header>

      {sendOpen && <div className="rv-send">
        <div className="rv-send-head">
          <strong>发送 {promptCount} 条批注</strong>
          <button type="button" className="pj-link" onClick={() => setSendOpen(false)}><X size={12} />关闭</button>
        </div>
        <p className="rv-note">发送后会新建一个工单；请先确认提示里没有密钥或隐私内容。</p>
        <pre className="rv-prompt">{prompt}</pre>
        <div className="rv-send-actions">
          {executors.length > 0 && <label className="sa-field"><span>交给</span>
            <select value={executorId} onChange={event => setExecutorId(event.target.value)}>
              {executors.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>}
          <button type="button" className="pj-btn pj-primary" disabled={busy === 'send'} onClick={() => void doSend()}>{busy === 'send' ? '发送中…' : '确认发送'}</button>
        </div>
      </div>}

      {loading ? <p className="pj-empty">正在读取改动…</p> : error ? <p className="pj-empty pj-error">{error}</p> : files.length ? <div className="rv-diff">{visibleFiles.map(renderFile)}</div> : <p className="pj-empty">没有可评审的改动。工作区里还没有文件变化，或直接模式没有检查点。</p>}
    </div>

    <aside className="rv-comments" aria-label="批注列表">
      <header><strong>批注</strong><span>{reviews.length}</span></header>
      {reviews.length ? <ul>
        {reviews.map(row => <li key={row.id} className={`rv-comment is-${row.status}`}>
          <div className="rv-comment-head">
            <button type="button" className="pj-link" onClick={() => { setSelectedFile(row.file); setDraft(null); }}>{row.file}:{row.line}</button>
            <em className={`rv-comment-status is-${row.status}`}>{STATUS_LABEL[row.status] || row.status}</em>
          </div>
          <p>{row.body}</p>
          <div className="rv-comment-meta">
            {row.sentAt ? <span title={row.sentAt}>已发送{row.ticketId ? ` · 工单 ${row.ticketId.slice(0, 8)}` : ''}</span> : <span>未发送</span>}
            <span className="rv-comment-actions">
              <button type="button" className="pj-link" disabled={busy === row.id} onClick={() => void setStatus(row, row.status === 'open' ? 'resolved' : 'open')}>
                {row.status === 'open' ? <><Check size={11} />解决</> : '重新打开'}
              </button>
              <button type="button" className="pj-icon" aria-label="删除批注" disabled={busy === row.id} onClick={() => void remove(row)}><Trash2 size={11} /></button>
            </span>
          </div>
        </li>)}
      </ul> : <p className="pj-empty">还没有批注。在中间 diff 的任意行点 + 写意见。</p>}
    </aside>
  </div>;
}
