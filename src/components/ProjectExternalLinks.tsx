import { useEffect, useState } from 'react';
import { ChevronRight, FolderOpen, Link2, RefreshCw, SquareTerminal, Unlink } from 'lucide-react';
import { api } from '../api';
import type { WorkProjectLinkGroup, WorkSessionActionsStatus } from '../api';
import { EXECUTOR_LABELS } from '../executor-label';
import type { WorkProject } from '../superagent';

type LinksSnapshot = {
  enabled: boolean;
  groups: WorkProjectLinkGroup[];
  byProject: Record<string, WorkProjectLinkGroup>;
  sessions: { id: string; agentId: string; agentName: string; title: string; projectPath: string; status: string; updatedAt: string }[];
};

const statusText = (status: string) => status === 'running' ? '运行中' : status === 'idle' ? '空闲' : '已结束';
const linkTime = (value: string) => value ? new Date(value).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
const agentsSummary = (group: WorkProjectLinkGroup) => group.agents
  .map(agent => `${agent.agentName || agent.agentId} ×${agent.count}${agent.runningCount ? `（${agent.runningCount} 运行中）` : ''}`)
  .join(' · ');

function useProjectLinksDeps() {
  const [links, setLinks] = useState<LinksSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [tick, setTick] = useState(0);
  const load = async () => {
    setLoading(true);
    try { setLinks(await api.workProjectLinks()); } catch { setLinks(null); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [tick]);
  return { links, loading, busy, setBusy, reload: () => setTick(value => value + 1) };
}

/** 全部项目页：把只被外部 Agent 用过的目录纳入 Lagent 项目。 */
export function ExternalProjectsSection({ notify, onImported }: { notify: (text: string, error?: boolean) => void; onImported?: () => void }) {
  const { links, loading, busy, setBusy, reload } = useProjectLinksDeps();
  const externalGroups = links?.enabled ? links.groups.filter(group => !group.projectId) : [];
  const importProject = async (group: WorkProjectLinkGroup) => {
    setBusy(`import:${group.path}`);
    try {
      const result = await api.workImportExternalProject({ path: group.path, name: group.name });
      reload();
      onImported?.();
      notify(result.created ? `已把「${result.project.name}」纳入 Lagent 项目。` : '这个目录已经是 Lagent 项目。');
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };
  if (!externalGroups.length) return null;
  return <section className="pj-ext-projects">
    <div className="pj-ext-projects-head">
      <div>
        <h2><Link2 size={15} /> 外部 Agent 项目</h2>
        <p>这些目录里有其他 Agent 的本地会话，还没有纳入 Lagent 项目。纳入后可以统一管理、挂接和查看用量。</p>
      </div>
      <button type="button" className="pj-btn" onClick={reload} disabled={loading}><RefreshCw size={14} className={loading ? 'pj-spin' : ''} />刷新</button>
    </div>
    <div className="pj-ext-project-list">
      {externalGroups.map(group => <article key={group.key} className="pj-ext-project">
        <div className="pj-ext-project-main">
          <strong>{group.name}</strong>
          <code>{group.path}</code>
          <span>{agentsSummary(group)} · 共 {group.sessionCount} 个会话{group.runningCount ? ` · ${group.runningCount} 个运行中` : ''} · 最近 {linkTime(group.lastActivityAt)}</span>
        </div>
        <button type="button" className="pj-btn pj-primary" disabled={busy === `import:${group.path}`} onClick={() => void importProject(group)}>
          {busy === `import:${group.path}` ? '纳入中…' : '纳入项目'}
        </button>
      </article>)}
    </div>
  </section>;
}

/** 项目概览：展示使用本项目目录的外部 Agent 会话、用量，支持挂接和解除。 */
export function ProjectExternalUsage({ project, notify, onOpenSessions, executors = [] }: { project: WorkProject | null; notify: (text: string, error?: boolean) => void; onOpenSessions?: () => void; executors?: { id: string; name: string }[] }) {
  const { links, loading, busy, setBusy, reload } = useProjectLinksDeps();
  const [pick, setPick] = useState('');
  const [actions, setActions] = useState<WorkSessionActionsStatus | null>(null);
  const [settings, setSettings] = useState<Awaited<ReturnType<typeof api.workProjectSessionSettings>> | null>(null);
  const [settingsBusy, setSettingsBusy] = useState('');
  const [locationBusy, setLocationBusy] = useState('');
  const remote = Boolean(project?.remote || project?.nodeId);
  const projectId = project?.id || '';

  useEffect(() => {
    let alive = true;
    api.workSessionActions().then(result => { if (alive) setActions(result); }).catch(() => { if (alive) setActions(null); });
    if (projectId && !remote) {
      api.workProjectSessionSettings(projectId).then(result => { if (alive) setSettings(result); }).catch(() => { if (alive) setSettings(null); });
    } else setSettings(null);
    return () => { alive = false; };
  }, [projectId, remote]);

  const openLocal = async (target: 'directory' | 'terminal') => {
    if (!project) return;
    setLocationBusy(target);
    try {
      const result = await api.workSessionLocation({ projectId: project.id, target });
      const bridge = window.lagentDesktop;
      if (target === 'directory' && bridge?.openPath) {
        try {
          const opened = await bridge.openPath(result.path) as { ok?: boolean; error?: string } | undefined;
          if (!opened || opened.ok !== false) { notify('已在本机打开项目目录。'); return; }
          notify(opened.error || '桌面端无法打开该目录，请检查路径是否存在。', true);
          return;
        } catch { /* 落到复制路径 */ }
      }
      if (target === 'terminal' && bridge?.openTerminal) {
        try {
          const opened = await bridge.openTerminal(result.path) as { ok?: boolean; error?: string } | undefined;
          if (!opened || opened.ok !== false) { notify('已在本机终端中打开项目目录。'); return; }
          notify(opened.error || '桌面端无法打开终端。', true);
          return;
        } catch { /* 落到复制路径 */ }
      }
      try { await navigator.clipboard.writeText(result.path); notify(`当前环境不能直接打开${target === 'terminal' ? '终端' : '目录'}，已复制路径。`); }
      catch { notify(`项目路径：${result.path}`); }
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setLocationBusy(''); }
  };

  const saveSettings = async (patch: { defaultExecutorId?: string; rulesSyncEnabled?: boolean }, key: string) => {
    if (!project) return;
    setSettingsBusy(key);
    try {
      const result = await api.workUpdateProjectSessionSettings(project.id, patch);
      setSettings(previous => previous ? { ...previous, ...result } : previous);
      notify('已保存项目默认执行器与规则同步设置。');
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setSettingsBusy(''); }
  };
  const group = project && links?.enabled ? links.byProject[project.id] : undefined;
  const linkable = links?.enabled ? links.sessions.filter(item => !group?.sessions.some(session => session.id === item.id)) : [];
  const setLink = async (sessionId: string, linked: boolean) => {
    if (!project || !sessionId) return;
    setBusy(sessionId);
    try {
      await api.workSetExternalLink(project.id, sessionId, linked);
      reload();
      notify(linked ? '已把外部会话挂接到当前项目。' : '已解除该外部会话的自动关联。');
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };
  const restore = async (sessionId: string) => {
    if (!project) return;
    setBusy(sessionId);
    try {
      await api.workRestoreExternalLink(project.id, sessionId);
      reload();
      notify('已恢复外部会话的自动关联。');
    } catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };
  return <section className="pj-overview-block pj-ext-usage">
    <h3><Link2 size={14} /> 外部 Agent 使用情况</h3>
    {!links ? <p>{loading ? '正在读取外部会话关联…' : '暂时无法读取外部会话关联。'}</p> : !links.enabled ? <p>外部会话未开启。在本机设置 <code>LAGENT_EXTERNAL_SESSIONS=1</code> 重启后，这里会显示其他 Agent 在本项目上的会话、进度和用量。</p> : <>
      {group
        ? <p>{agentsSummary(group)} · 共 {group.sessionCount} 个会话{group.runningCount ? ` · ${group.runningCount} 个运行中` : ''} · 用量 {group.tokens.total.toLocaleString('zh-CN')} token（输入 {group.tokens.in.toLocaleString('zh-CN')} / 输出 {group.tokens.out.toLocaleString('zh-CN')} / 缓存写 {group.tokens.cacheWrite.toLocaleString('zh-CN')}；缓存读 {group.tokens.cacheRead.toLocaleString('zh-CN')} 不计入合计）</p>
        : <p>还没有发现其他 Agent 在这个目录下的会话。</p>}
      {group ? <ul className="pj-ext-sessions">{group.sessions.map(session => <li key={session.id}>
        <span className={`pj-ext-status is-${session.status}`}>{statusText(session.status)}</span>
        <span className="pj-ext-session-main">
          <strong>{session.title}</strong>
          <small>{session.agentName || session.agentId} · {linkTime(session.updatedAt)} · {session.messageCount} 条 · {session.tokens.total.toLocaleString('zh-CN')} token</small>
        </span>
        {session.explicit
          ? <button type="button" className="pj-link" disabled={busy === session.id} onClick={() => void restore(session.id)}>恢复自动</button>
          : <button type="button" className="pj-link" disabled={busy === session.id} onClick={() => void setLink(session.id, false)}><Unlink size={12} /> 解除关联</button>}
      </li>)}</ul> : null}
      {linkable.length ? <div className="pj-ext-link-pick">
        <select value={pick} aria-label="选择要挂接的外部会话" onChange={event => setPick(event.target.value)}>
          <option value="">选择其他外部会话挂接到本项目…</option>
          {linkable.map(item => <option key={item.id} value={item.id}>{item.agentName} · {item.title} · {item.projectPath}</option>)}
        </select>
        <button type="button" className="pj-btn" disabled={!pick || busy === pick} onClick={() => { const picked = pick; setPick(''); void setLink(picked, true); }}>{busy && busy === pick ? '挂接中…' : '挂接'}</button>
      </div> : null}
      {onOpenSessions ? <button type="button" className="pj-btn" onClick={onOpenSessions}>打开「Agent 会话」查看消息 <ChevronRight size={13} /></button> : null}
    </>}
    {project && (remote ? <p>远程节点项目：打开目录、终端与项目设置请在对应电脑的 Lagent 中操作，服务器不会在本机路径上执行。</p> : <>
      {actions?.enabled ? <div className="pj-ext-link-pick">
        <button type="button" className="pj-btn" disabled={locationBusy === 'directory'} onClick={() => void openLocal('directory')}><FolderOpen size={14} />{locationBusy === 'directory' ? '打开中…' : '打开目录'}</button>
        <button type="button" className="pj-btn" disabled={locationBusy === 'terminal'} onClick={() => void openLocal('terminal')}><SquareTerminal size={14} />{locationBusy === 'terminal' ? '打开中…' : '打开终端'}</button>
      </div> : null}
      {settings ? (settings.enabled ? <div className="pj-ext-link-pick">
        <label>默认执行器
          <select value={settings.defaultExecutorId} disabled={Boolean(settingsBusy)} aria-label="项目默认执行器" onChange={event => void saveSettings({ defaultExecutorId: event.target.value }, 'executor')}>
            <option value="">不指定（新建时再选）</option>
            {(settings.options || []).map(id => <option key={id} value={id}>{executors.find(item => item.id === id)?.name || EXECUTOR_LABELS[id] || id}</option>)}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={settings.rulesSyncEnabled} disabled={Boolean(settingsBusy)} onChange={event => void saveSettings({ rulesSyncEnabled: event.target.checked }, 'rules')} />
          项目记忆更新后自动同步托管的规则文件（CLAUDE.md / AGENTS.md 等）
        </label>
      </div> : <p>项目会话设置未开启：在服务端设置 <code>LAGENT_SESSION_ACTIONS=1</code> 后重启，可设置默认执行器与规则同步开关。</p>) : null}
    </>)}
  </section>;
}
