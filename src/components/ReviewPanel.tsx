import { Fragment, useEffect, useMemo, useState } from 'react';
import {
  Check, GitBranch, GitCommit, GitPullRequest, History, MessageSquare, MessageSquarePlus,
  RefreshCw, Send, Trash2, Upload, X
} from 'lucide-react';
import { api } from '../api';
import type {
  WorkCheckpoint, WorkDiff, WorkDiffFile, WorkDiffLine, WorkLineReview, WorkPullRequestPreview, WorkReviewFiles
} from '../superagent';
import '../projects.css';

// 评审台：改动 / 批注 / 检查点 / 提交 / PR 五个 tab。
// 批注锚定「文件 + 侧 + 行内容指纹」，发送时合成一条提示交给 Agent。
type Props = {
  threadId?: string;
  workspaceId?: string;
  executors?: { id: string; name: string }[];
  notify?: (text: string, error?: boolean) => void;
  onSent?: (ticketId: string) => void;
};

type Tab = 'changes' | 'comments' | 'checkpoints' | 'stage' | 'pr';

const TABS: { id: Tab; label: string; icon: typeof MessageSquare }[] = [
  { id: 'changes', label: '改动', icon: MessageSquare },
  { id: 'comments', label: '批注', icon: MessageSquarePlus },
  { id: 'checkpoints', label: '检查点', icon: History },
  { id: 'stage', label: '提交', icon: GitCommit },
  { id: 'pr', label: 'PR', icon: GitPullRequest }
];

const STATUS_LABEL: Record<string, string> = { open: '未解决', resolved: '已解决', stale: '已失联' };
const FILE_STATUS_LABEL: Record<string, string> = {
  added: '新增', modified: '修改', deleted: '删除', renamed: '重命名', untracked: '未跟踪'
};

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
  const [tab, setTab] = useState<Tab>('changes');
  const [diff, setDiff] = useState<WorkDiff | null>(null);
  const [reviews, setReviews] = useState<WorkLineReview[]>([]);
  const [reviewFiles, setReviewFiles] = useState<WorkReviewFiles | null>(null);
  const [checkpoints, setCheckpoints] = useState<WorkCheckpoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedFile, setSelectedFile] = useState('');
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [draft, setDraft] = useState<{ file: string; side: 'new' | 'old'; line: number; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  const [sendOpen, setSendOpen] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [promptCount, setPromptCount] = useState(0);
  const [executorId, setExecutorId] = useState(executors[0]?.id || '');
  const [commitMessage, setCommitMessage] = useState('');
  const [pr, setPr] = useState<WorkPullRequestPreview | null>(null);

  const load = async () => {
    if (!workspaceId && !threadId) { setDiff(null); setReviews([]); setReviewFiles(null); setCheckpoints([]); setLoading(false); return; }
    setLoading(true);
    setError('');
    try {
      const [nextDiff, nextReviews, nextFiles, nextCheckpoints] = await Promise.all([
        api.workReviewDiff(source),
        api.workReviews(source),
        workspaceId ? api.workReviewFiles(workspaceId) : Promise.resolve(null),
        api.workCheckpoints({ threadId: threadId || undefined, limit: 30 }).catch(() => ({ checkpoints: [] }))
      ]);
      setDiff(nextDiff);
      setReviews(nextReviews.reviews);
      setReviewFiles(nextFiles);
      setCheckpoints(nextCheckpoints.checkpoints);
      setSelectedPaths(previous => previous.filter(item => nextFiles?.files.some(file => file.path === item)));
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
  const diffFiles = diff?.files || [];
  const visibleFiles = selectedFile ? diffFiles.filter(file => file.path === selectedFile) : diffFiles;
  const workingFiles = reviewFiles?.files || [];
  const stagedCount = workingFiles.filter(file => file.staged).length;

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

  const togglePath = (path: string) => {
    setSelectedPaths(previous => previous.includes(path) ? previous.filter(item => item !== path) : [...previous, path]);
  };

  const doStage = async (action: 'stage' | 'unstage') => {
    if (!workspaceId || !selectedPaths.length) return;
    setBusy(action);
    try {
      const next = await api.workStageReviews({ workspaceId, paths: selectedPaths, action });
      setReviewFiles(next);
      setSelectedPaths([]);
      notify?.(action === 'stage' ? `已暂存 ${next.files.filter(file => file.staged).length} 个文件。` : '已取消暂存。');
    } catch (cause) { notify?.((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const doRevert = async () => {
    if (!workspaceId || !selectedPaths.length) return;
    if (!window.confirm(`撤销 ${selectedPaths.length} 个文件的改动？这会丢弃工作区里的内容，无法恢复。`)) return;
    setBusy('revert');
    try {
      const next = await api.workRevertReviews({ workspaceId, paths: selectedPaths, confirm: true });
      setReviewFiles(next);
      setSelectedPaths([]);
      notify?.('已撤销所选改动。');
      await load();
    } catch (cause) { notify?.((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const doCommit = async () => {
    if (!workspaceId) return;
    setBusy('commit');
    try {
      await api.workCommitWorktree(workspaceId, commitMessage.trim() || undefined);
      setCommitMessage('');
      notify?.('已提交到工作区分支。');
      await load();
    } catch (cause) { notify?.((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const loadPr = async () => {
    if (!workspaceId) return;
    setBusy('pr-preview');
    try {
      const result = await api.workPullRequestPreview(workspaceId);
      setPr(result.preview);
    } catch (cause) { notify?.((cause as Error).message, true); }
    finally { setBusy(''); }
  };
  useEffect(() => {
    if (tab === 'pr' && workspaceId && !pr) void loadPr();
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [tab, workspaceId]);

  const createPr = async () => {
    if (!workspaceId || !pr) return;
    if (!window.confirm(`把分支 ${pr.branch} 推送并创建 PR？这会写入远程仓库。`)) return;
    setBusy('pr-create');
    try {
      const result = await api.workCreatePullRequest({
        workspaceId, base: pr.base, title: pr.title, body: pr.body, confirm: true
      });
      setPr(result.pullRequest);
      notify?.(result.pullRequest.url ? `PR 已创建：${result.pullRequest.url}` : 'PR 已创建。');
    } catch (cause) { notify?.((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const restoreCheckpoint = async (row: WorkCheckpoint) => {
    setBusy(row.id);
    try {
      const preview = await api.workCheckpointPreview({ checkpointId: row.id, scope: 'workspace' });
      const list = preview.preview.files.slice(0, 5).map(file => file.path).join('\n');
      if (!window.confirm(`回滚到检查点 ${row.id.slice(0, 8)}？\n\n${list}${preview.preview.files.length > 5 ? '\n…' : ''}`)) return;
      await api.workCheckpointRestore({ checkpointId: row.id, scope: 'workspace', token: preview.preview.token });
      notify?.('已回滚到检查点。');
      await load();
    } catch (cause) { notify?.((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const renderComments = (compact = false) => reviews.length ? <ul className={compact ? 'rv-comment-list is-compact' : 'rv-comment-list'}>
    {reviews.map(row => <li key={row.id} className={`rv-comment is-${row.status}`}>
      <div className="rv-comment-head">
        <button type="button" className="pj-link" onClick={() => { setTab('changes'); setSelectedFile(row.file); setDraft(null); }}>{row.file}:{row.line}</button>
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
  </ul> : <p className="pj-empty">还没有批注。在「改动」里点行号前的按钮写意见。</p>;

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
                    placeholder="写清楚要改什么；保存后会出现在批注列表。"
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

  const renderBody = () => {
    if (loading) return <p className="pj-empty">正在读取…</p>;
    if (tab === 'checkpoints') return checkpoints.length ? <ul className="rv-checkpoints">
      {checkpoints.map(row => <li key={row.id}>
        <div>
          <strong>{row.id.slice(0, 8)}</strong>
          <span className="rv-note"> · {row.files.length} 个文件 · {row.createdAt.slice(0, 19).replace('T', ' ')}</span>
          {row.lastRestoredAt && <em className="rv-note"> · 已回滚</em>}
        </div>
        <button type="button" className="pj-btn" disabled={busy === row.id} onClick={() => void restoreCheckpoint(row)}>回滚到这里</button>
      </li>)}
    </ul> : <p className="pj-empty">没有检查点。任务开始前会自动存档工作区改动。</p>;
    if (tab === 'comments') return renderComments();
    if (tab === 'stage') {
      if (!workspaceId) return <p className="pj-empty">直接模式没有隔离工作区；暂存、提交和推送只在隔离工作区可用。</p>;
      return <div className="rv-stage">
        <div className="rv-stage-head">
          <span><strong>{workingFiles.length}</strong> 个文件改动，<strong>{stagedCount}</strong> 个已暂存</span>
          <span className="pj-head-actions">
            <button type="button" className="pj-btn" disabled={!selectedPaths.length || Boolean(busy)} onClick={() => void doStage('stage')}><Upload size={12} />暂存</button>
            <button type="button" className="pj-btn" disabled={!selectedPaths.length || Boolean(busy)} onClick={() => void doStage('unstage')}>取消暂存</button>
            <button type="button" className="pj-btn pj-danger" disabled={!selectedPaths.length || Boolean(busy)} onClick={() => void doRevert()}>撤销改动</button>
          </span>
        </div>
        {workingFiles.length ? <ul className="rv-stage-files">
          {workingFiles.map(file => <li key={file.path}>
            <label>
              <input type="checkbox" checked={selectedPaths.includes(file.path)} onChange={() => togglePath(file.path)} />
              <code>{file.path}</code>
            </label>
            <span className={`rv-stage-flag is-${file.status}`}>{FILE_STATUS_LABEL[file.status] || file.status}</span>
            <span className="rv-stage-flag">{file.staged ? '已暂存' : file.unstaged ? '未暂存' : ''}</span>
          </li>)}
        </ul> : <p className="pj-empty">工作区没有未提交的改动。</p>}
        <div className="rv-commit">
          <input value={commitMessage} maxLength={200} placeholder="提交信息（留空使用默认）" onChange={event => setCommitMessage(event.target.value)} />
          <button type="button" className="pj-btn pj-primary" disabled={Boolean(busy) || !workingFiles.length} onClick={() => void doCommit()}>
            <GitCommit size={12} />{busy === 'commit' ? '提交中…' : '提交到分支'}
          </button>
        </div>
        <p className="rv-note">提交只写工作区分支，不合并、不推送。推送与 PR 在「PR」页。</p>
      </div>;
    }
    if (tab === 'pr') {
      if (!workspaceId) return <p className="pj-empty">直接模式没有隔离工作区；PR 只在隔离工作区可用。</p>;
      if (!pr) return <p className="pj-empty">{busy === 'pr-preview' ? '正在生成 PR 预览…' : '还没有 PR 预览。'}</p>;
      return <div className="rv-pr">
        <label className="sa-field"><span>标题</span>
          <input value={pr.title} maxLength={200} onChange={event => setPr({ ...pr, title: event.target.value })} />
        </label>
        <label className="sa-field"><span>目标分支</span>
          <input value={pr.base} maxLength={100} onChange={event => setPr({ ...pr, base: event.target.value })} />
        </label>
        <label className="sa-field"><span>说明</span>
          <textarea rows={5} value={pr.body} maxLength={6000} onChange={event => setPr({ ...pr, body: event.target.value })} />
        </label>
        <p className="rv-note"><GitBranch size={11} /> {pr.branch} → {pr.base}{pr.head ? ` · ${pr.head.slice(0, 8)}` : ''}{pr.ready ? '' : ' · 还没有提交'}</p>
        <pre className="rv-prompt">{pr.command}</pre>
        {pr.url ? <p className="rv-note">已创建：<a href={pr.url} target="_blank" rel="noreferrer">{pr.url}</a></p> : <div className="rv-send-actions">
          <button type="button" className="pj-btn pj-primary" disabled={Boolean(busy) || !pr.ready} onClick={() => void createPr()}>
            <GitPullRequest size={12} />{busy === 'pr-create' ? '创建中…' : '推送并创建 PR'}
          </button>
        </div>}
      </div>;
    }
    return diffFiles.length ? <div className="rv-diff">{visibleFiles.map(renderFile)}</div> : <p className="pj-empty">没有可评审的改动。工作区里还没有文件变化，或直接模式没有检查点。</p>;
  };

  if (!workspaceId && !threadId) return <p className="pj-empty">这个任务没有可评审的改动。</p>;

  return <div className={tab === 'changes' ? 'rv-panel' : 'rv-panel is-full'}>
    <aside className="rv-files" aria-label="改动文件">
      <button type="button" className={selectedFile ? '' : 'is-active'} onClick={() => setSelectedFile('')}>
        全部改动<span>{diffFiles.length}</span>
      </button>
      {diffFiles.map(file => <button type="button" key={file.path} className={selectedFile === file.path ? 'is-active' : ''} onClick={() => { setSelectedFile(file.path); setTab('changes'); }} title={file.path}>
        <span className="rv-file-name">{file.path}</span>
        {fileReviews(reviews, file.path).filter(row => row.status === 'open').length > 0 && <em>{fileReviews(reviews, file.path).filter(row => row.status === 'open').length}</em>}
      </button>)}
      <span className="rv-files-hint">点行号前的按钮添加批注；批注跟随行内容，不跟行号。</span>
    </aside>

    <div className="rv-main">
      <header className="rv-tabs" role="tablist">
        {TABS.map(item => {
          const Icon = item.icon;
          const count = item.id === 'comments' ? openCount : item.id === 'checkpoints' ? checkpoints.length : item.id === 'stage' ? workingFiles.length : 0;
          return <button
            type="button" role="tab" key={item.id} aria-selected={tab === item.id}
            className={tab === item.id ? 'is-active' : ''}
            onClick={() => { setTab(item.id); if (item.id === 'changes') setSendOpen(false); }}
          ><Icon size={12} />{item.label}{count > 0 && <em>{count}</em>}</button>;
        })}
      </header>
      <header className="rv-toolbar">
        <span>
          {tab === 'changes' ? <><strong>{openCount}</strong> 条未解决{reviews.some(row => row.status === 'stale') ? ` · ${reviews.filter(row => row.status === 'stale').length} 条已失联` : ''}</> : null}
          {tab === 'comments' ? <>共 <strong>{reviews.length}</strong> 条批注</> : null}
          {tab === 'checkpoints' ? <><strong>{checkpoints.length}</strong> 个检查点</> : null}
          {tab === 'stage' ? <>分支 <strong>{reviewFiles?.branch || '—'}</strong></> : null}
          {tab === 'pr' ? <><strong>{pr?.branch || reviewFiles?.branch || '—'}</strong> → {pr?.base || 'main'}</> : null}
        </span>
        <span className="pj-head-actions">
          <button type="button" className="pj-btn" disabled={loading} onClick={() => void load()}><RefreshCw size={12} />刷新</button>
          {tab === 'changes' && <button type="button" className="pj-btn pj-primary" disabled={!openCount || busy === 'preview'} onClick={() => void openSend()}><Send size={12} />发送给 Agent</button>}
          {tab === 'pr' && <button type="button" className="pj-btn" disabled={Boolean(busy)} onClick={() => void loadPr()}>重新生成预览</button>}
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

      {error ? <p className="pj-empty pj-error">{error}</p> : renderBody()}
    </div>

    {tab === 'changes' && <aside className="rv-comments" aria-label="批注列表">
      <header><strong>批注</strong><span>{reviews.length}</span></header>
      {renderComments(true)}
    </aside>}
  </div>;
}
