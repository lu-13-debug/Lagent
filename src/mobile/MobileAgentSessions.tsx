import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, ArchiveRestore, Bot, ChevronDown, ChevronLeft, ChevronRight, RefreshCw, Search } from 'lucide-react';
import { mobileApi, type MobileExternalMessage, type MobileExternalSession } from './mobile-api';
import { time } from './display';
import { formatCount, formatTokens, relativeTime } from './mobile-format';
import { agentOptions, filterMessages, groupMessages, projectOptions, sessionInsight, toolGroupLabel } from './sessions-model';
import { Skeleton, Switch } from './components/MobileUi';

type Props = { token: string; refreshKey?: number; onToast?: (message: string) => void; onDetailChange?: (open: boolean) => void };

const STATUS_TEXT: Record<string, string> = { running: '运行中', idle: '空闲', ended: '已结束' };
const PHASE_TEXT: Record<string, string> = { thinking: '思考中', responding: '回复中', 'running-command': '执行命令', idle: '空闲', done: '已完成' };
const ROLE_TEXT: Record<string, string> = { user: '用户', assistant: '助手', tool: '工具' };
const KIND_TEXT: Record<string, string> = { thinking: '思考', tool: '工具调用', result: '工具结果' };

export function MobileAgentSessions({ token, refreshKey = 0, onToast, onDetailChange }: Props) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [sessions, setSessions] = useState<MobileExternalSession[]>([]);
  const [total, setTotal] = useState(0);
  const [archivedTotal, setArchivedTotal] = useState<number | null>(null);
  const [archiveSupported, setArchiveSupported] = useState(false);
  const [status, setStatus] = useState<'' | 'running' | 'idle' | 'ended'>('');
  const [agent, setAgent] = useState('');
  const [project, setProject] = useState('');
  const [archived, setArchived] = useState<'exclude' | 'only'>('exclude');
  const [searchInput, setSearchInput] = useState('');
  const [query, setQuery] = useState('');
  const [knownAgents, setKnownAgents] = useState<{ id: string; label: string }[]>([]);
  const [knownProjects, setKnownProjects] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [messages, setMessages] = useState<MobileExternalMessage[]>([]);
  const [messageTotal, setMessageTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [conversationOnly, setConversationOnly] = useState(false);
  const [openTools, setOpenTools] = useState<Record<number, boolean>>({});
  const [archiving, setArchiving] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const requestSeq = useRef(0);

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(searchInput.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = await mobileApi.agentSessions(token, { status, agent, project, q: query, archived });
      setEnabled(result.enabled); setSessions(result.sessions); setTotal(result.total);
      if (typeof result.archivedTotal === 'number') {
        setArchivedTotal(result.archivedTotal);
        setArchiveSupported(true);
      }
      if (result.archiveFilter !== undefined) {
        setArchiveSupported(true);
        if (typeof result.archivedTotal !== 'number') setArchivedTotal(null);
      }
      const nextAgents = agentOptions(result.sessions);
      setKnownAgents(previous => {
        const map = new Map(previous.map(item => [item.id, item]));
        for (const item of nextAgents) map.set(item.id, item);
        if (agent && !map.has(agent)) map.set(agent, { id: agent, label: agent });
        return [...map.values()];
      });
      const nextProjects = projectOptions(result.sessions);
      setKnownProjects(previous => {
        const set = new Set(previous);
        for (const item of nextProjects) set.add(item);
        if (project) set.add(project);
        return [...set];
      });
      setSelectedId(previous => previous && result.sessions.some(item => item.id === previous) ? previous : '');
    } catch (cause) {
      setError((cause as Error).message || '读取外部会话失败');
    } finally { setLoading(false); }
  }, [token, status, agent, project, archived, query]);

  useEffect(() => { void load(); }, [load, refreshKey]);
  // 手机端只做只读轮询，不在离线缓存正文。
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void load();
      if (selectedId) setReloadKey(value => value + 1);
    }, 15000);
    return () => window.clearInterval(timer);
  }, [load, selectedId]);

  useEffect(() => { onDetailChange?.(Boolean(selectedId)); }, [selectedId, onDetailChange]);

  const selected = sessions.find(item => item.id === selectedId) || null;
  useEffect(() => {
    setOpenTools({});
    setConversationOnly(false);
    if (!selectedId) { setMessages([]); setMessageTotal(0); setTruncated(false); return; }
    const seq = ++requestSeq.current;
    setMessagesLoading(true);
    mobileApi.agentSessionMessages(token, selectedId, 100)
      .then(result => {
        if (seq !== requestSeq.current) return;
        setMessages(result.messages); setMessageTotal(result.total); setTruncated(result.truncated);
      })
      .catch(cause => { if (seq === requestSeq.current) onToast?.((cause as Error).message || '读取会话消息失败'); })
      .finally(() => { if (seq === requestSeq.current) setMessagesLoading(false); });
  }, [token, selectedId, refreshKey, reloadKey, onToast]);

  const archiveSelected = async () => {
    if (!selected || archiving) return;
    const next = !selected.archived;
    setArchiving(true);
    try {
      await mobileApi.agentSessionArchive(token, selected.id, next);
      onToast?.(next ? '会话已归档' : '已取消归档');
      setSelectedId('');
      await load();
    } catch (cause) {
      onToast?.((cause as Error).message || '归档操作失败');
    } finally { setArchiving(false); }
  };

  if (selected) {
    const visible = filterMessages(messages, { conversationOnly });
    const blocks = groupMessages(visible);
    return <section className="mob-page mob-ext-page">
      <button type="button" className="mob-back" onClick={() => setSelectedId('')}><ChevronLeft size={16} /> 全部会话</button>
      <div className="mob-ext-head">
        <div>
          <p className="mob-kicker">{selected.agentName} · {STATUS_TEXT[selected.status] || selected.status}{selected.archived ? ' · 已归档' : ''}</p>
          <h1>{selected.title}</h1>
          <p className="mob-lead">{selected.projectName || '未知项目'} · {PHASE_TEXT[selected.phase] || selected.phase} · <span className="mob-num">{time(selected.updatedAt)}</span></p>
        </div>
        <button type="button" className="mob-icon" aria-label="刷新消息" onClick={() => { void load(); setReloadKey(value => value + 1); }}><RefreshCw size={17} className={loading ? 'mob-spin' : ''} /></button>
      </div>
      <div className="mob-ext-stats">
        <div><small>输入</small><strong className="mob-num">{formatCount(selected.tokens.in)}</strong></div>
        <div><small>输出</small><strong className="mob-num">{formatCount(selected.tokens.out)}</strong></div>
        <div><small>合计</small><strong className="mob-num">{formatCount(selected.tokens.total)}</strong></div>
      </div>
      <div className="mob-ext-toolbar">
        <label className="mob-ext-toggle"><Switch checked={conversationOnly} label="只看对话" onChange={setConversationOnly} /><span>只看对话</span></label>
        <span className="mob-hint"><span className="mob-num">{formatTokens(selected.tokens.total)}</span> token</span>
      </div>
      {messagesLoading ? <Skeleton count={2} card /> : null}
      {!messagesLoading && !visible.length ? <p className="mob-hint">{conversationOnly ? '这次会话没有文字对话。' : '这个会话没有可展示的消息正文。'}</p> : null}
      <div className="mob-ext-messages">
        {blocks.map(block => {
          if (block.type === 'message') {
            const message = block.message;
            return <article key={`${message.ts || ''}-${block.index}`} className={`mob-ext-msg is-${message.role} is-${message.kind}`}>
              <header>
                <strong>{ROLE_TEXT[message.role] || message.role}</strong>
                {message.kind !== 'text' ? <em>{KIND_TEXT[message.kind] || message.kind}{message.toolName ? ` · ${message.toolName}` : ''}</em> : null}
                <time>{message.ts ? time(message.ts) : ''}</time>
              </header>
              <p>{message.text}</p>
            </article>;
          }
          const open = Boolean(openTools[block.start]);
          return <div className="mob-ext-tool-group" key={`tools-${block.start}`}>
            <button type="button" className="mob-ext-tool-head" aria-expanded={open} onClick={() => setOpenTools(previous => ({ ...previous, [block.start]: !open }))}>
              <span>{toolGroupLabel(block.items)}</span>
              <span className="mob-num">{block.items.length}</span>
              <ChevronDown size={15} className={open ? 'rotate' : ''} />
            </button>
            {open && <div className="mob-ext-tool-body">
              {block.items.map((item, index) => <pre key={`${item.ts || ''}-${block.start}-${index}`}>{item.text}</pre>)}
            </div>}
          </div>;
        })}
      </div>
      <p className="mob-ext-insight">{sessionInsight({ messages, total: messageTotal, truncated, conversationOnly })}</p>
      {(archiveSupported || selected.archived) && <div className="mob-ext-actions">
        <button type="button" className="mob-secondary" disabled={archiving} onClick={() => void archiveSelected()}>
          {selected.archived ? <ArchiveRestore size={15} /> : <Archive size={15} />}
          {archiving ? '正在处理…' : selected.archived ? '取消归档' : '归档会话'}
        </button>
      </div>}
    </section>;
  }

  return <section className="mob-page mob-ext-page">
    <div className="mob-ext-head">
      <div>
        <p className="mob-kicker">只读 · 本机 Agent</p>
        <p className="mob-lead">查看电脑上其他 Agent 的会话进度与最近消息；消息不缓存到离线。</p>
      </div>
      <button type="button" className="mob-icon" aria-label="刷新外部会话" onClick={() => void load()}><RefreshCw size={17} className={loading ? 'mob-spin' : ''} /></button>
    </div>
    <div className="mob-sessions-search">
      <input type="search" value={searchInput} aria-label="搜索外部会话" placeholder="搜索标题、项目或摘要" maxLength={80} onChange={event => setSearchInput(event.target.value)} />
      <Search size={18} aria-hidden="true" />
    </div>
    <div className="mob-seg mob-ext-seg" role="tablist" aria-label="会话状态">
      {([['', '全部'], ['running', '运行中'], ['idle', '空闲'], ['ended', '已结束']] as const).map(([value, label]) =>
        <button type="button" key={value} role="tab" aria-selected={status === value} className={status === value ? 'active' : ''} onClick={() => setStatus(value)}>{label}</button>)}
    </div>
    {knownAgents.length > 0 && <div className="mob-chip-row" role="group" aria-label="按 Agent 筛选">
      <button type="button" className={`mob-chip-btn${agent === '' ? ' active' : ''}`} onClick={() => setAgent('')}>全部 Agent</button>
      {knownAgents.map(item => <button type="button" key={item.id} className={`mob-chip-btn${agent === item.id ? ' active' : ''}`} onClick={() => setAgent(item.id)}>{item.label}</button>)}
    </div>}
    {knownProjects.length > 0 && <div className="mob-chip-row" role="group" aria-label="按项目筛选">
      <button type="button" className={`mob-chip-btn${project === '' ? ' active' : ''}`} onClick={() => setProject('')}>全部项目</button>
      {knownProjects.map(name => <button type="button" key={name} className={`mob-chip-btn${project === name ? ' active' : ''}`} onClick={() => setProject(name)}>{name}</button>)}
    </div>}
    {archiveSupported && <div className="mob-chip-row" role="group" aria-label="归档筛选">
      <button type="button" className={`mob-chip-btn${archived === 'exclude' ? ' active' : ''}`} onClick={() => setArchived('exclude')}>未归档</button>
      <button type="button" className={`mob-chip-btn${archived === 'only' ? ' active' : ''}`} onClick={() => setArchived('only')}>已归档{(archivedTotal ?? 0) > 0 ? ` ${archivedTotal}` : ''}</button>
    </div>}
    {error ? <div className="mob-error" role="alert">{error}<button type="button" className="mob-link" onClick={() => void load()}>重试</button></div> : null}
    {enabled === false ? <div className="mob-ext-off">
      <Bot size={22} />
      <h2>外部会话未开启</h2>
      <p>在运行 Lagent 的电脑上设置环境变量 <code>LAGENT_EXTERNAL_SESSIONS=1</code> 并重启后，这里会显示 Claude Code、Codex、OpenCode 与 Copilot CLI 的本地会话。</p>
    </div> : null}
    {enabled !== false && loading && !sessions.length ? <Skeleton count={2} card /> : null}
    {enabled !== false && !loading && !sessions.length && !error ? <p className="mob-empty-inline">{query || agent || project || status || archived === 'only' ? '没有符合筛选条件的会话。' : '还没有外部会话。可以先在电脑上运行任意一个已支持的 Agent。'}</p> : null}
    {enabled !== false && sessions.length > 0 ? <>
      <p className="mob-hint">共 <span className="mob-num">{formatCount(total)}</span> 个会话</p>
      <div className="mob-ext-list">
        {sessions.map(session => <button type="button" key={session.id} className="mob-ext-item" onClick={() => setSelectedId(session.id)}>
          <span className={`mob-ext-dot is-${session.status}`} aria-hidden="true" />
          <span className="mob-ext-item-main">
            <strong>{session.title}</strong>
            <small>{session.agentName} · {session.projectName || '未知项目'} · <span className="mob-num">{relativeTime(session.updatedAt)}</span></small>
            <small>{STATUS_TEXT[session.status] || session.status} · {PHASE_TEXT[session.phase] || session.phase} · <span className="mob-num">{formatCount(session.messageCount)}</span> 条 · <span className="mob-num">{formatTokens(session.tokens.total)}</span> token{session.archived ? ' · 已归档' : ''}</small>
          </span>
          <ChevronRight size={16} />
        </button>)}
      </div>
    </> : null}
  </section>;
}
