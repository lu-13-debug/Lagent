import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, AppWindow, RefreshCw, Search, ShieldCheck, Terminal } from 'lucide-react';
import { api } from '../../api';
import type { WorkExternalSession } from '../../api';
import type { WorkRosterEntry, WorkTeamTemplate } from '../../superagent';
import { STATUS_LABELS } from '../../status';
import { baseExecutorId, EXECUTOR_LABELS as executorNames } from '../../executor-label';
import { EmptyState, StatusPill, type PillTone } from '../../ui';

type Provider = {
  id: string; name: string; executorId?: string | null; kind?: string; command: string | null; installed: boolean;
  running?: boolean; discovered?: boolean; version: string | null; status: string; message: string;
};
type WindowRow = { id: string; handle: number; pid: number; process: string; title: string };
type AgentRow = { id: string; name?: string; kind?: string; status?: string; capabilities?: string[] };

const BRAND_ICON: Record<string, string> = {
  model: '/favicon.svg',
  'claude-code': '/brands/anthropic.svg',
  codex: '/brands/openai.svg',
  opencode: '/brands/opencode.svg',
  'copilot-cli': '/brands/githubcopilot.svg'
};
const CAPABILITY_LABEL: Record<string, string> = { reads: '读', writes: '写', commands: '命令', browser: '浏览器', github: 'GitHub', summarize: '总结', parallelSafe: '可并行' };
const STATUS_TONE = (status: string): PillTone => {
  if (['available', 'ready', 'installed', 'running'].includes(status)) return 'success';
  if (['needs_setup', 'queued', 'waiting', 'awaiting_review'].includes(status)) return 'warning';
  if (['unavailable', 'failed', 'blocked'].includes(status)) return 'danger';
  if (['working', 'verifying'].includes(status)) return 'accent';
  return 'neutral';
};
const statusText = (status: string) => {
  if (status === 'available' || status === 'ready' || status === 'installed') return '可用';
  if (status === 'needs_setup') return '待配置';
  if (status === 'unavailable') return '不可用';
  return STATUS_LABELS[status] || status || '未知';
};
const shortTime = (value?: string | null) => {
  if (!value) return '未使用';
  const stamp = Date.parse(value);
  if (!Number.isFinite(stamp)) return '未使用';
  const date = new Date(stamp);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
};

type AgentEntry = {
  id: string;
  name: string;
  status: string;
  installed: boolean;
  provider: Provider | null;
  roster: WorkRosterEntry | null;
  capabilities: string[];
  executorId: string;
  sessionCount: number;
  lastUsedAt: string | null;
};

export function AgentsWorkspace({
  agents = [], providers = [], roster = [], teamTemplates = [], windows = [], windowDrafts = {}, windowOutputs = {},
  providersLoading = false, windowsLoading = false, enabledExecutors = [], executorBusy = '', externalExecutorsEnabled = true,
  onRescan, onSetExecutorEnabled, onOpenSettings, onOpenSessions, onCreateTeamTemplate, onDeleteTeamTemplate,
  onRefreshWindows, onWindowDraft, onSendWindow, onReadWindow, onStartWindowChat
}: {
  agents?: AgentRow[];
  providers?: Provider[];
  roster?: WorkRosterEntry[];
  teamTemplates?: WorkTeamTemplate[];
  windows?: WindowRow[];
  windowDrafts?: Record<string, string>;
  windowOutputs?: Record<string, string>;
  providersLoading?: boolean;
  windowsLoading?: boolean;
  enabledExecutors?: string[];
  executorBusy?: string;
  externalExecutorsEnabled?: boolean;
  onRescan: () => void;
  onSetExecutorEnabled: (id: string, enabled: boolean) => void;
  onOpenSettings: () => void;
  onOpenSessions: (sessionId?: string) => void;
  onCreateTeamTemplate: () => void;
  onDeleteTeamTemplate: (id: string) => void;
  onRefreshWindows: () => void;
  onWindowDraft: (id: string, value: string) => void;
  onSendWindow: (window: WindowRow) => void;
  onReadWindow: (window: WindowRow) => void;
  onStartWindowChat: (window: WindowRow) => void;
}) {
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState('');
  const [sessions, setSessions] = useState<WorkExternalSession[]>([]);
  const [sessionsAvailable, setSessionsAvailable] = useState<boolean | null>(null);

  useEffect(() => {
    let alive = true;
    api.workExternalSessions({ limit: 100 })
      .then(result => { if (!alive) return; setSessions(Array.isArray(result.sessions) ? result.sessions : []); setSessionsAvailable(result.enabled !== false); })
      .catch(() => { if (alive) { setSessions([]); setSessionsAvailable(false); } });
    return () => { alive = false; };
  }, []);

  const entries = useMemo<AgentEntry[]>(() => {
    const map = new Map<string, AgentEntry>();
    const ensure = (id: string, seed: Partial<AgentEntry> & { name: string }) => {
      const key = id || seed.name;
      const current = map.get(key);
      if (current) {
        map.set(key, {
          ...current,
          ...seed,
          name: current.name || seed.name,
          provider: seed.provider || current.provider,
          roster: seed.roster || current.roster,
          capabilities: current.capabilities.length ? current.capabilities : (seed.capabilities || []),
          installed: current.installed || seed.installed === true
        });
        return map.get(key)!;
      }
      const next: AgentEntry = {
        id: key, name: seed.name, status: seed.status || 'unavailable', installed: seed.installed === true,
        provider: seed.provider || null, roster: seed.roster || null, capabilities: seed.capabilities || [],
        executorId: seed.executorId ?? key, sessionCount: 0, lastUsedAt: seed.lastUsedAt ?? null
      };
      map.set(key, next);
      return next;
    };
    for (const agent of agents) {
      ensure(agent.id, { name: executorNames[agent.id] || agent.name || agent.id, status: agent.status || 'unavailable', installed: agent.status === 'available', capabilities: agent.capabilities || [], executorId: agent.id });
    }
    for (const provider of providers) {
      const id = provider.executorId || provider.id;
      ensure(id, { name: provider.name, status: provider.installed ? provider.status : 'needs_setup', installed: provider.installed, provider, executorId: provider.executorId || provider.id });
    }
    for (const row of roster) {
      if (row.category === 'tool') continue;
      ensure(row.id, {
        name: row.name, status: row.health, installed: row.health === 'available', roster: row,
        capabilities: row.capabilities || [], executorId: row.id, lastUsedAt: row.lastUsedAt || null
      });
    }
    for (const entry of map.values()) {
      const ids = new Set([entry.id, entry.executorId, baseExecutorId(entry.id), baseExecutorId(entry.executorId)]);
      const matched = sessions.filter(session => ids.has(session.agentId));
      entry.sessionCount = matched.length;
      const latestSession = matched.reduce<string | null>((latest, session) => (!latest || String(session.updatedAt) > latest ? session.updatedAt : latest), null);
      if (latestSession && (!entry.lastUsedAt || latestSession > entry.lastUsedAt)) entry.lastUsedAt = latestSession;
    }
    return [...map.values()].sort((left, right) => Number(right.installed) - Number(left.installed) || left.name.localeCompare(right.name, 'zh-CN'));
  }, [agents, providers, roster, sessions]);

  const selected = entries.find(entry => entry.id === selectedId) || entries[0] || null;
  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? entries.filter(entry => `${entry.name} ${entry.id} ${entry.roster?.bestFor || ''} ${entry.capabilities.join(' ')}`.toLowerCase().includes(needle))
    : entries;
  const selectedSessions = selected
    ? sessions.filter(session => new Set([selected.id, selected.executorId, baseExecutorId(selected.id), baseExecutorId(selected.executorId)]).has(session.agentId)).slice(0, 6)
    : [];

  const glyph = (entry: AgentEntry) => {
    const icon = BRAND_ICON[baseExecutorId(entry.id)] || (entry.provider ? BRAND_ICON[baseExecutorId(entry.provider.id)] : '');
    return <span className="sa-agent-glyph">{icon ? <img className="sa-brand-img" src={icon} alt="" aria-hidden="true" /> : <Terminal size={18} />}</span>;
  };
  const renderProvider = (provider: Provider) => {
    const executorId = provider.executorId || '';
    const switchable = Boolean(executorId) && provider.installed;
    const enabled = switchable && enabledExecutors.includes(executorId);
    return <li className={`sa-agent-row${enabled ? ' is-on' : ''}${provider.installed ? '' : ' is-off'}`} key={provider.id}>
      <span className="sa-agent-glyph">{BRAND_ICON[baseExecutorId(provider.executorId || provider.id)] ? <img className="sa-brand-img" src={BRAND_ICON[baseExecutorId(provider.executorId || provider.id)]} alt="" aria-hidden="true" /> : provider.kind === 'desktop' ? <AppWindow size={18} /> : <Terminal size={18} />}<i className="sa-agent-term" aria-hidden="true">&gt;_</i></span>
      <div className="sa-agent-main">
        <div className="sa-agent-line"><strong>{provider.name}</strong><span className="sa-agent-kind">{provider.kind === 'desktop' ? '桌面版' : 'CLI'}</span>{provider.version ? <span className="sa-agent-ver">{provider.version}</span> : null}</div>
        {provider.command ? <p className="sa-agent-path" title={provider.command}>{provider.command}</p> : null}
        {provider.message ? <p className="sa-agent-note-line">{provider.message.replace(/^未找到命令[^；;]*[；;]\s*/, '')}</p> : null}
      </div>
      <div className="sa-agent-side">
        <StatusPill tone={STATUS_TONE(provider.status)}>{statusText(provider.status)}</StatusPill>{provider.running ? <span className="sa-agent-tag">运行中</span> : null}
        {executorId ? <button type="button" role="switch" aria-checked={enabled} aria-label={`${provider.name} 开关`} className={`sa-switch${enabled ? ' on' : ''}`} disabled={!switchable || executorBusy === executorId} onClick={() => onSetExecutorEnabled(executorId, !enabled)}><span /></button> : <span className="sa-agent-tag">仅识别</span>}
      </div>
    </li>;
  };

  return <div className="sa-agents-workspace">
    <div className="sa-agents-toolbar">
      <label className="sa-agents-search"><Search size={14} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索 Agent 或能力" aria-label="搜索 Agent" /></label>
      <button type="button" className="sa-button" disabled={providersLoading} onClick={onRescan}><RefreshCw size={14} className={providersLoading ? 'sa-spin' : undefined} /><span>{providersLoading ? '扫描中…' : '重新扫描'}</span></button>
    </div>
    {entries.length === 0
      ? <EmptyState icon={Terminal} title="还没有可用的 Agent" description="安装 Claude Code、Codex 等 CLI 后重新扫描，或在设置里启用内置 Lagent。" action={<button type="button" className="sa-button sa-primary" disabled={providersLoading} onClick={onRescan}>重新扫描</button>} />
      : <div className="sa-agents-layout">
        <aside className="sa-agents-master" aria-label="Agent 列表">
          {filtered.length === 0
            ? <EmptyState title="没有匹配的 Agent" description={`没有找到与「${query.trim()}」匹配的 Agent。`} action={<button type="button" className="sa-link" onClick={() => setQuery('')}>清除搜索</button>} />
            : <ul className="sa-agents-list">{filtered.map(entry => <li key={entry.id}>
              <button type="button" className={`sa-agent-list-item${selected?.id === entry.id ? ' is-selected' : ''}`} aria-current={selected?.id === entry.id ? 'true' : undefined} onClick={() => setSelectedId(entry.id)}>
                {glyph(entry)}
                <span className="sa-agent-list-copy">
                  <strong>{entry.name}</strong>
                  <span className="sa-agent-list-meta">
                    <StatusPill tone={STATUS_TONE(entry.status)}>{entry.installed ? '已安装' : entry.status === 'needs_setup' ? '未配置' : '未安装'}</StatusPill>
                    <span>{entry.sessionCount} 个会话</span>
                    <span>最近 {shortTime(entry.lastUsedAt)}</span>
                  </span>
                </span>
              </button>
            </li>)}</ul>}
        </aside>
        <section className="sa-agents-detail" aria-label={`${selected?.name || 'Agent'} 详情`}>
          {selected ? <>
            <header className="sa-agents-detail-head">
              {glyph(selected)}
              <div>
                <h2>{selected.name}</h2>
                <p>{selected.roster?.bestFor || selected.provider?.message || (selected.installed ? '可以派进对话并完成目标。' : '尚未安装或未配置，安装后重新扫描即可启用。')}</p>
              </div>
              <StatusPill tone={STATUS_TONE(selected.status)}>{statusText(selected.status)}</StatusPill>
            </header>
            <dl className="sa-agents-facts">
              <div><dt>可用状态</dt><dd>{selected.installed ? '已安装，可直接使用' : selected.status === 'needs_setup' ? '已安装，等待配置' : '当前不可用'}</dd></div>
              <div><dt>会话</dt><dd>{selected.sessionCount} 个</dd></div>
              <div><dt>最近使用</dt><dd>{shortTime(selected.lastUsedAt)}</dd></div>
              {selected.roster && <div><dt>历史表现</dt><dd>完成 {selected.roster.reliability.finished} · 成功率 {selected.roster.reliability.successRate === null ? '—' : `${Math.round(selected.roster.reliability.successRate * 100)}%`}</dd></div>}
            </dl>
            <div className="sa-agents-block">
              <h3>能力</h3>
              {selected.capabilities.length
                ? <div className="sa-agent-caps">{selected.capabilities.map(capability => <span key={capability}>{CAPABILITY_LABEL[capability] || capability}</span>)}</div>
                : <p className="sa-inline-note">暂无能力说明。</p>}
            </div>
            <div className="sa-agents-block">
              <h3>授权</h3>
              <div className="sa-agents-auth">
                <span className={`sa-tag${enabledExecutors.includes(selected.executorId) ? ' sa-tag-ok' : ''}`}>{enabledExecutors.includes(selected.executorId) ? '已启用，可在新对话里选择' : '未启用，不会出现在新对话里'}</span>
                {selected.executorId && <button type="button" role="switch" aria-checked={enabledExecutors.includes(selected.executorId)} aria-label={`${selected.name} 开关`} className={`sa-switch${enabledExecutors.includes(selected.executorId) ? ' on' : ''}`} disabled={!selected.installed || executorBusy === selected.executorId} onClick={() => onSetExecutorEnabled(selected.executorId, !enabledExecutors.includes(selected.executorId))}><span /></button>}
                <button type="button" className="sa-link" onClick={onOpenSettings}><ShieldCheck size={13} />在设置中调整权限</button>
              </div>
            </div>
            <div className="sa-agents-block">
              <div className="sa-agents-block-head"><h3>最近会话</h3><button type="button" className="sa-link" onClick={() => onOpenSessions()}>查看全部会话</button></div>
              {selectedSessions.length > 0
                ? <ul className="sa-agents-sessions">{selectedSessions.map(session => <li key={session.id}>
                  <button type="button" className="sa-agents-session" onClick={() => onOpenSessions(session.id)}>
                    <strong>{session.title || session.projectName || session.id}</strong>
                    <span>{session.projectName || session.projectPath || '未关联项目'} · {shortTime(session.updatedAt)}</span>
                  </button>
                </li>)}</ul>
                : <p className="sa-inline-note">{sessionsAvailable === false ? '外部会话统计未开启，开启后这里会列出该 Agent 的会话。' : '这个 Agent 还没有外部会话。'}</p>}
            </div>
          </> : null}
        </section>
      </div>}
    {teamTemplates.length > 0 && <section className="sa-roster">
      <div className="sa-agent-group"><h2>团队模板</h2><span>角色与权限预设，派活时一键套用</span></div>
      <div className="sa-roster-grid">{teamTemplates.map(template => <article className="sa-roster-card" key={template.id}>
        <header><strong>{template.name}</strong><button type="button" className="sa-link" onClick={() => onDeleteTeamTemplate(template.id)}>删除</button></header>
        <p>{template.roles.map(role => `${role.role}：${executorNames[role.executorId] || role.executorId}（${role.permissions}）`).join(' · ')}</p>
        <div className="sa-roster-stats"><span>默认模式 {template.defaultMode}</span><span>{template.roles.length} 个角色</span></div>
      </article>)}</div>
      <div className="sa-plan-actions-inline"><button type="button" className="sa-button" onClick={onCreateTeamTemplate}>用当前 Agent 生成模板</button></div>
    </section>}
    <section className="sa-providers">
      <p className="sa-inline-note"><ShieldCheck size={13} />按 PATH 探测版本，不保存输出原文；停用的 Agent 不会出现在新对话里。</p>
      {!externalExecutorsEnabled && <p className="sa-policy-alert"><AlertTriangle size={14} />服务未开启外部执行器总开关，这里的 CLI 开关虽然能打开，派任务时仍会被拒绝。请设置 <code>LAGENT_ALLOW_EXTERNAL_EXECUTORS=1</code> 后重启服务；用「启动 Lagent.cmd」或 <code>npm run dev</code> 启动会自动开启。</p>}
      <div className="sa-agent-group"><h2>本机 Agent</h2><span>探测到的 CLI 与内置 Lagent</span></div>
      <ul className="sa-agent-list">
        {providers.filter(provider => provider.installed).map(renderProvider)}
        {providers.filter(provider => !provider.installed).map(renderProvider)}
      </ul>
      {!providers.length && !providersLoading && <p className="sa-empty">还没有探测到本机 Agent，点上方「重新扫描」试试。</p>}
    </section>
    <section className="sa-windows"><div className="sa-section-head"><h2>已打开的 Agent 窗口</h2><button type="button" className="sa-link" disabled={windowsLoading} onClick={onRefreshWindows}>{windowsLoading ? '刷新中…' : '刷新窗口'}</button></div>
      <p className="sa-inline-note"><ShieldCheck size={13} />只向白名单窗口发送；发送会直接键入并回车，请先确认标题。</p>
      {windows.length ? <ul className="sa-window-list">{windows.map(window => <li className="sa-window" key={window.id}>
        <div className="sa-window-head"><div><strong>{window.title || window.process}</strong><span>{window.process} · PID {window.pid} · 句柄 {window.handle}</span></div><span className="sa-tag-ok">可操作</span></div>
        <div className="sa-window-actions"><input value={windowDrafts[window.id] || ''} onChange={event => onWindowDraft(window.id, event.target.value)} placeholder="输入要发送给该窗口的指令" aria-label={`向${window.process} 发送指令`} /><button type="button" className="sa-button sa-primary" disabled={!(windowDrafts[window.id] || '').trim()} onClick={() => onSendWindow(window)}>发送</button><button type="button" className="sa-button" onClick={() => onReadWindow(window)}>读取</button><button type="button" className="sa-button" title={`与「${window.title || window.process}」开始一段新对话`} onClick={() => onStartWindowChat(window)}>新对话</button></div>
        {windowOutputs[window.id] && <pre className="sa-window-output">{windowOutputs[window.id].slice(-2000)}</pre>}
      </li>)}</ul> : <div className="sa-empty-card"><h2>没有检测到可操作的 Agent 窗口</h2><p>请先打开 Codex、Claude Code、DeepSeek Harness 或终端窗口，然后刷新。</p></div>}
    </section>
  </div>;
}
