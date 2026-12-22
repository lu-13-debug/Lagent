import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Archive, ArrowRightLeft, Download, FolderOpen, Plus, RefreshCw, Search } from 'lucide-react';
import { api } from '../api';
import type { WorkExternalMessage, WorkExternalSession, WorkSessionActionsStatus, WorkSessionHandoffPreview, WorkSessionHandoffResult } from '../api';
import { EXECUTOR_LABELS } from '../executor-label';
import { BrandGlyph } from './AgentThinkingPanel';
import { ExternalChatPanel } from './ExternalChatPanel';
import { Modal } from './ui';
import { PageHeader } from '../ui';
import '../external-sessions.css';

const AGENTS: { id: string; name: string; text: string; bg: string; icon: string; mono?: boolean }[] = [
  { id: 'claude-code', name: 'Claude Code', text: 'CL', bg: '#d97757', icon: 'anthropic.svg', mono: true },
  { id: 'codex', name: 'Codex', text: 'CX', bg: '#101014', icon: 'openai.svg', mono: true },
  { id: 'opencode', name: 'OpenCode', text: 'OC', bg: '#1b1b1f', icon: 'opencode.svg', mono: true },
  { id: 'copilot-cli', name: 'GitHub Copilot', text: 'GH', bg: '#24292f', icon: 'githubcopilot.svg', mono: true }
];
const AGENT_MAP = new Map(AGENTS.map(item => [item.id, item]));
const brandOf = (agentId: string) => {
  const found = AGENT_MAP.get(agentId);
  if (found) return found;
  return { id: agentId, name: agentId, text: agentId.slice(0, 2).toUpperCase(), bg: '#4f46e5' };
};

const STATUS_LABEL: Record<string, string> = { running: '运行中', idle: '空闲', ended: '已结束' };
const PHASE_LABEL: Record<string, string> = { thinking: '思考中', responding: '回复中', 'running-command': '执行命令', idle: '空闲', done: '已完成' };
const KIND_LABEL: Record<string, string> = { text: '文本', thinking: '思考', tool: '工具调用', result: '工具结果' };
const ROLE_LABEL: Record<string, string> = { user: '用户', assistant: '助手', tool: '工具' };

const numberText = (value: number) => new Intl.NumberFormat('zh-CN').format(Number(value) || 0);
const timeText = (value?: string) => {
  if (!value) return '–';
  const stamp = Date.parse(value);
  if (!Number.isFinite(stamp)) return '–';
  const diff = Date.now() - stamp;
  if (diff >= 0 && diff < 60_000) return '刚刚';
  if (diff >= 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff >= 0 && diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Date(stamp).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
};
const clockText = (value?: string) => value ? new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '–';

function summaryMarkdown(session: WorkExternalSession, messages: WorkExternalMessage[]) {
  const lines = [
    `# ${session.title}`,
    '',
    `- Agent：${session.agentName}`,
    `- 项目：${session.projectPath || session.projectName || '未知'}`,
    `- 会话：${session.id}`,
    `- 状态：${STATUS_LABEL[session.status] || session.status}（${PHASE_LABEL[session.phase] || session.phase}）`,
    `- 时间：${session.createdAt} → ${session.updatedAt}`,
    `- Token：输入 ${session.tokens.in} / 输出 ${session.tokens.out} / 缓存读 ${session.tokens.cacheRead} / 缓存写 ${session.tokens.cacheWrite} / 合计 ${session.tokens.total}`,
    '',
    '## 消息',
    ''
  ];
  for (const message of messages) {
    const role = ROLE_LABEL[message.role] || message.role;
    const kind = message.kind === 'text' ? '' : `（${KIND_LABEL[message.kind] || message.kind}${message.toolName ? ` · ${message.toolName}` : ''}）`;
    lines.push(`### ${role}${kind}${message.ts ? ` · ${message.ts}` : ''}`, '', message.text, '');
  }
  return lines.join('\n');
}

export function ExternalSessionsPanel({ notify, focusSessionId = '' }: { notify: (message: string, error?: boolean) => void; focusSessionId?: string }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [sessions, setSessions] = useState<WorkExternalSession[]>([]);
  const [total, setTotal] = useState(0);
  const [generatedAt, setGeneratedAt] = useState('');
  const [loading, setLoading] = useState(false);
  const [agent, setAgent] = useState('');
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [messages, setMessages] = useState<WorkExternalMessage[]>([]);
  const [messageTotal, setMessageTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [showThinking, setShowThinking] = useState(false);
  const [actions, setActions] = useState<WorkSessionActionsStatus | null>(null);
  const [archiveView, setArchiveView] = useState<'exclude' | 'only'>('exclude');
  const [archivedTotal, setArchivedTotal] = useState(0);
  const [actionBusy, setActionBusy] = useState('');
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [handoffTarget, setHandoffTarget] = useState('');
  const [handoffPreview, setHandoffPreview] = useState<WorkSessionHandoffPreview | null>(null);
  const [handoffBusy, setHandoffBusy] = useState('');
  const [handoffError, setHandoffError] = useState('');
  const requestId = useRef(0);

  useEffect(() => {
    let alive = true;
    api.workSessionActions()
      .then(result => { if (alive) setActions(result); })
      .catch(() => { if (alive) setActions(null); });
    return () => { alive = false; };
  }, []);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const result = await api.workExternalSessions({ agent, status, q: query.trim(), limit: 100, ...(actions?.enabled ? { archived: archiveView } : {}) });
      setEnabled(result.enabled);
      setSessions(result.sessions);
      setTotal(result.total);
      setGeneratedAt(result.generatedAt);
      setArchivedTotal(result.archivedTotal || 0);
    } catch (cause) {
      notify((cause as Error).message || '读取外部会话失败', true);
      setEnabled(false);
    } finally {
      setLoading(false);
    }
  }, [agent, status, query, notify, actions?.enabled, archiveView]);

  useEffect(() => { void loadList(); }, [loadList]);

  // 云端页面可能在节点首次上报前打开：未开启时每 10 秒复查一次，节点上线后自动切到列表。
  useEffect(() => {
    if (enabled !== false) return;
    const timer = setInterval(() => { void loadList(); }, 10_000);
    return () => clearInterval(timer);
  }, [enabled, loadList]);

  const selected = useMemo(() => sessions.find(item => item.id === selectedId) || null, [sessions, selectedId]);

  useEffect(() => {
    if (focusSessionId && sessions.some(item => item.id === focusSessionId)) setSelectedId(focusSessionId);
  }, [focusSessionId, sessions]);

  useEffect(() => {
    if (!selectedId && sessions.length) setSelectedId(sessions[0].id);
  }, [sessions, selectedId]);

  useEffect(() => {
    if (!selectedId) { setMessages([]); setMessageTotal(0); setTruncated(false); return; }
    const current = ++requestId.current;
    setMessagesLoading(true);
    api.workExternalSessionMessages(selectedId, 300)
      .then(result => {
        if (current !== requestId.current) return;
        setMessages(result.messages);
        setMessageTotal(result.total);
        setTruncated(result.truncated);
      })
      .catch(cause => { if (current === requestId.current) notify((cause as Error).message || '读取会话消息失败', true); })
      .finally(() => { if (current === requestId.current) setMessagesLoading(false); });
  }, [selectedId, generatedAt, notify]);

  // 本机 SSE 推送：会话签名变化时刷新列表；断线不报错，下次筛选/刷新仍可拉取。
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    const source = new EventSource('/api/work/external-sessions/stream', { withCredentials: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onSessions = () => {
      if (timer) return;
      timer = setTimeout(() => { timer = undefined; void loadList(); }, 800);
    };
    source.addEventListener('sessions', onSessions);
    return () => { if (timer) clearTimeout(timer); source.removeEventListener('sessions', onSessions); source.close(); };
  }, [enabled, loadList]);

  const copySummary = async () => {
    if (!selected) return;
    const text = summaryMarkdown(selected, messages);
    try { await navigator.clipboard.writeText(text); notify('已复制会话摘要与消息'); }
    catch { notify('复制失败，请检查浏览器剪贴板权限', true); }
  };

  const exportMarkdown = () => {
    if (!selected) return;
    const blob = new Blob([summaryMarkdown(selected, messages)], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${selected.agentId}-${selected.id.split(':')[1] || 'session'}.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const openLocation = async () => {
    if (!selected) return;
    setActionBusy('location');
    try {
      const result = await api.workSessionLocation({ sessionId: selected.id, target: 'directory' });
      const bridge = window.lagentDesktop;
      if (bridge?.openPath) {
        try {
          const opened = await bridge.openPath(result.path) as { ok?: boolean; error?: string } | undefined;
          if (!opened || opened.ok !== false) { notify('已在本机打开会话所在目录。'); return; }
          notify(opened.error || '桌面端无法打开该目录，请检查路径是否存在。', true);
          return;
        } catch { /* 落到复制路径 */ }
      }
      try { await navigator.clipboard.writeText(result.path); notify('当前环境不能直接打开目录，已复制路径。'); }
      catch { notify(`目录路径：${result.path}`); }
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setActionBusy(''); }
  };

  const newTaskFromSession = async () => {
    if (!selected) return;
    const input = window.prompt('新建任务并引用这个外部会话：想继续做什么？（留空则让 Agent 先给出计划）', '');
    if (input === null) return;
    setActionBusy('task');
    try {
      const result = await api.workSessionNewTask({ sessionId: selected.id, ...(input.trim() ? { text: input.trim() } : {}) });
      notify(`已新建引用任务「${result.chat.title}」，停在待确认状态，不会自动执行。`);
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setActionBusy(''); }
  };

  const handoffTargets = actions?.handoffTargets?.length ? actions.handoffTargets : ['claude-code', 'codex', 'model'];
  const closeHandoff = () => {
    if (handoffBusy) return;
    setHandoffOpen(false);
    setHandoffPreview(null);
    setHandoffError('');
  };
  const openHandoff = async () => {
    if (!selected) return;
    const target = handoffTargets.find(id => id !== selected.agentId) || handoffTargets[0] || 'model';
    setHandoffTarget(target);
    setHandoffOpen(true);
    setHandoffPreview(null);
    setHandoffError('');
    setHandoffBusy('preview');
    try {
      const result = await api.workSessionHandoff({ sessionId: selected.id, targetExecutorId: target, preview: true });
      setHandoffPreview(result as WorkSessionHandoffPreview);
    } catch (cause) {
      setHandoffError((cause as Error).message || '无法生成转交摘要');
    } finally {
      setHandoffBusy('');
    }
  };
  const confirmHandoff = async () => {
    if (!selected || !handoffPreview) return;
    setHandoffBusy('confirm');
    setHandoffError('');
    try {
      const result = await api.workSessionHandoff({ sessionId: selected.id, targetExecutorId: handoffTarget, title: handoffPreview.title, confirm: true }) as WorkSessionHandoffResult;
      const label = EXECUTOR_LABELS[handoffTarget] || handoffTarget;
      notify(result.note || `已转交给 ${label}：新会话「${result.chat?.title || handoffPreview.title}」，原会话保持不变。`);
      setHandoffOpen(false);
      setHandoffPreview(null);
    } catch (cause) {
      // 失败时不关闭弹窗、不删除原会话；保留错误提示让用户调整后重试。
      setHandoffError((cause as Error).message || '转交失败，原会话已保留');
    } finally {
      setHandoffBusy('');
    }
  };

  const toggleArchive = async () => {
    if (!selected) return;
    setActionBusy('archive');
    try {
      const result = await api.workSessionArchive(selected.id, !selected.archived);
      notify(result.archived ? '已归档该会话，默认列表不再显示。' : '已取消归档，会话回到列表。');
      await loadList();
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setActionBusy(''); }
  };

  const visibleMessages = showThinking ? messages : messages.filter(item => item.kind !== 'thinking');

  return <><section className="sa-page es-page">
    <PageHeader
      eyebrow="外部 Agent · 只读"
      title="Agent 会话"
      description="本机读取 Claude Code、Codex、OpenCode 与 GitHub Copilot CLI 的会话、进度和用量；摘要同步到当前账号，正文按需从本机读取、不在云端落盘。"
      actions={<button type="button" className="sa-button" onClick={() => void loadList()} disabled={loading}>
        <RefreshCw size={15} /> {loading ? '刷新中…' : '刷新'}
      </button>}
    />

    {enabled === false ? <article className="sa-card es-disabled">
      <h2>外部会话尚未开启</h2>
      <p>这是默认关闭的只读能力。在运行 Lagent 的本机设置环境变量 <code>LAGENT_EXTERNAL_SESSIONS=1</code> 后重启，即可在这里看到其他 Agent 的会话与进度。</p>
      <p>云端模式需要桌面端或本机节点运行新版 Lagent 并开启该开关；节点上报后本页会自动出现会话，正文按需从本机读取。</p>
      <button type="button" className="sa-button" onClick={() => void loadList()} disabled={loading}>
        <RefreshCw size={15} /> {loading ? '检查中…' : '重新检查'}
      </button>
    </article> : <>
      <div className="es-toolbar">
        <label className="es-search">
          <Search size={15} aria-hidden="true" />
          <input type="search" value={query} placeholder="搜索标题、项目或最近消息" aria-label="搜索外部会话" onChange={event => setQuery(event.target.value)} />
        </label>
        <select value={agent} aria-label="按 Agent 筛选" onChange={event => setAgent(event.target.value)}>
          <option value="">全部 Agent</option>
          {AGENTS.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <select value={status} aria-label="按状态筛选" onChange={event => setStatus(event.target.value)}>
          <option value="">全部状态</option>
          <option value="running">运行中</option>
          <option value="idle">空闲</option>
          <option value="ended">已结束</option>
        </select>
        {actions?.enabled ? <select value={archiveView} aria-label="按归档筛选" onChange={event => setArchiveView(event.target.value === 'only' ? 'only' : 'exclude')}>
          <option value="exclude">未归档</option>
          <option value="only">已归档{archivedTotal ? `（${archivedTotal}）` : ''}</option>
        </select> : null}
        <span className="es-meta">{total} 个会话{generatedAt ? ` · 更新于 ${timeText(generatedAt)}` : ''}</span>
      </div>

      <div className="es-layout">
        <aside className="es-list" aria-label="外部会话列表">
          {sessions.length === 0 && !loading ? <p className="sa-empty">没有找到符合条件的会话。可先在本机运行任意一个已支持的 Agent，或放宽筛选条件。</p> : null}
          {sessions.map(session => {
            const brand = brandOf(session.agentId);
            return <button type="button" key={session.id} className={`es-item ${session.id === selectedId ? 'active' : ''}`} onClick={() => setSelectedId(session.id)}>
              <BrandGlyph brand={brand} size={26} />
              <span className="es-item-main">
                <span className="es-item-title">{session.title}</span>
                <span className="es-item-sub">{session.agentName} · {session.projectName || session.projectPath || '未知项目'}</span>
                <span className="es-item-foot">
                  <span className={`es-status es-status-${session.status}`}><i aria-hidden="true" />{STATUS_LABEL[session.status] || session.status}</span>
                  <span>{timeText(session.updatedAt)}</span>
                  <span>{numberText(session.tokens.total)} tok</span>
                </span>
              </span>
            </button>;
          })}
        </aside>

        <section className="es-detail" aria-label="会话详情">
          {selected ? <>
            <header className="es-detail-head">
              <div className="es-detail-title">
                <BrandGlyph brand={brandOf(selected.agentId)} size={30} />
                <div>
                  <h2>{selected.title}</h2>
                  <p>{selected.agentName} · {selected.projectPath || selected.projectName || '未知项目'}</p>
                </div>
              </div>
              <div className="es-actions">
                {actions?.enabled ? <>
                  <button type="button" className="sa-button" onClick={() => void openLocation()} disabled={actionBusy === 'location'}><FolderOpen size={14} /> {actionBusy === 'location' ? '打开中…' : '打开所在目录'}</button>
                  <button type="button" className="sa-button" onClick={() => void newTaskFromSession()} disabled={actionBusy === 'task'}><Plus size={14} /> {actionBusy === 'task' ? '创建中…' : '新建任务并引用'}</button>
                  <button type="button" className="sa-button" onClick={() => void openHandoff()}><ArrowRightLeft size={14} /> 转交给其他 Agent</button>
                  <button type="button" className="sa-button" onClick={() => void toggleArchive()} disabled={actionBusy === 'archive'}><Archive size={14} /> {selected.archived ? '取消归档' : '归档'}</button>
                </> : null}
                <button type="button" className="sa-button" onClick={() => void copySummary()}>复制摘要</button>
                <button type="button" className="sa-button" onClick={exportMarkdown}><Download size={14} /> 导出 Markdown</button>
              </div>
            </header>

            <div className="es-cards">
              <div className="es-card">
                <span>进度</span>
                <strong className={`es-phase es-status-${selected.status}`}>{PHASE_LABEL[selected.phase] || selected.phase}</strong>
                <small>最后活动 {clockText(selected.updatedAt)}</small>
              </div>
              <div className="es-card">
                <span>用量</span>
                <strong>{numberText(selected.tokens.total)}</strong>
                <small>输入 {numberText(selected.tokens.in)} · 输出 {numberText(selected.tokens.out)} · 缓存读 {numberText(selected.tokens.cacheRead)} · 缓存写 {numberText(selected.tokens.cacheWrite)}</small>
              </div>
              <div className="es-card">
                <span>模型</span>
                <strong>{selected.model || '未记录'}</strong>
                <small>{Math.max(selected.messageCount, messageTotal)} 条消息 · 本地文件只读</small>
              </div>
            </div>

            <div className="es-detail-meta">
              <span>状态：{STATUS_LABEL[selected.status] || selected.status}</span>
              <span>来源：{selected.source === 'sqlite' ? 'SQLite（只读）' : 'JSONL'}</span>
              <span>创建：{clockText(selected.createdAt)}</span>
              <span>能力：{selected.capabilities.messages ? '可读消息' : '不可读消息'}{selected.capabilities.resume ? ' · 可续聊' : ''}{selected.capabilities.modelSwitch ? ' · 可换模型' : ''}</span>
              <label className="es-toggle"><input type="checkbox" checked={showThinking} onChange={event => setShowThinking(event.target.checked)} /> 显示思考过程</label>
            </div>

            <div className="es-messages">
              {messagesLoading ? <p className="sa-empty" role="status">正在读取消息…</p> : null}
              {!messagesLoading && visibleMessages.length === 0 ? <p className="sa-empty">这个会话没有可展示的消息正文。</p> : null}
              {truncated ? <p className="es-truncated">仅显示最近 {messages.length} 条，共 {messageTotal} 条。</p> : null}
              {visibleMessages.map((message, index) => {
                const isTool = message.kind === 'tool' || message.kind === 'result';
                return <article key={`${message.ts || ''}-${index}`} className={`es-msg es-msg-${message.role} es-kind-${message.kind}`}>
                  <header>
                    <span className="es-msg-role">{ROLE_LABEL[message.role] || message.role}</span>
                    {message.kind !== 'text' ? <span className="es-msg-kind">{KIND_LABEL[message.kind] || message.kind}{message.toolName ? ` · ${message.toolName}` : ''}</span> : null}
                    <time>{message.ts ? clockText(message.ts) : ''}</time>
                  </header>
                  {isTool
                    ? <details>
                      <summary>{message.kind === 'tool' ? `调用 ${message.toolName || '工具'}：` : '查看输出：'}{message.text.slice(0, 120)}</summary>
                      <pre>{message.text}</pre>
                    </details>
                    : <p>{message.text}</p>}
                </article>;
              })}
            </div>
          </> : <p className="sa-empty">从左侧选择一个会话查看消息与进度。</p>}
        </section>
      </div>
    </>}
  </section>
  {handoffOpen && selected && <Modal
    title="转交给其他 Agent"
    subtitle={`来源：${selected.agentName} · ${selected.title}`}
    close={closeHandoff}
  >
    <div className="es-handoff">
      <label className="es-handoff-field">目标 Agent
        <select value={handoffTarget} disabled={handoffBusy !== ''} onChange={event => setHandoffTarget(event.target.value)}>
          {handoffTargets.map(id => <option key={id} value={id}>{EXECUTOR_LABELS[id] || id}</option>)}
        </select>
      </label>
      <p className="es-handoff-note">确认后会在目标 Agent 下新建项目会话并写入以下上下文摘要；原外部会话不会被删除。</p>
      {handoffBusy === 'preview' ? <p className="sa-empty" role="status">正在整理上下文摘要…</p> : null}
      {handoffError ? <p className="es-handoff-error" role="alert">{handoffError}</p> : null}
      {handoffPreview ? <>
        <div className="es-handoff-meta"><span>新会话标题：{handoffPreview.title}</span><span>所属项目：{handoffPreview.project.name}</span></div>
        <pre className="es-handoff-summary" aria-label="将转交的上下文摘要">{handoffPreview.summary}</pre>
      </> : null}
      <div className="es-handoff-actions">
        <button type="button" className="sa-button" disabled={handoffBusy !== ''} onClick={closeHandoff}>取消</button>
        <button type="button" className="sa-button sa-primary" disabled={!handoffPreview || handoffBusy !== ''} onClick={() => void confirmHandoff()}>{handoffBusy === 'confirm' ? '转交中…' : '确认转交'}</button>
      </div>
    </div>
  </Modal>}
  </>;
}
