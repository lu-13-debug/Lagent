import { useCallback, useEffect, useState } from 'react';
import { Activity, BookOpen, Bot, GitBranch, MessageSquare, Package, Play, RefreshCw, ShieldCheck, Sparkles, Square, Users } from 'lucide-react';
import { api } from '../api';
import type { WorkAgentBundle, WorkDecisionRule, WorkEval, WorkImChannel, WorkImConfig, WorkLibraryPreview, WorkLibrarySync, WorkLiveSession, WorkMarketRemote, WorkMcpResource, WorkMcpResourceRead, WorkMcpServer, WorkProject, WorkRoutine, WorkRoutineKind, WorkRoutineSchedule, WorkRouting, WorkTaskAnalysis, WorkTeamRoom, WorkWorkflow, WorkWorkflowStep } from '../superagent';
import { RoutingCard } from '../RoutingCard';
import { Modal, Spinner } from './ui';
import { AsyncRegion } from './AsyncRegion';
import { STATUS_LABELS } from '../status';

type Tab = 'library' | 'routines' | 'workflows' | 'evals' | 'market' | 'mcp' | 'im' | 'rooms' | 'live';
type Notify = (message: string, error?: boolean) => void;

const TABS: { id: Tab; label: string; icon: typeof BookOpen }[] = [
  { id: 'library', label: 'Library 同步', icon: BookOpen },
  { id: 'routines', label: '例行任务', icon: RefreshCw },
  { id: 'workflows', label: '工作流', icon: GitBranch },
  { id: 'market', label: 'Agent 市场', icon: Package },
  { id: 'evals', label: '评测', icon: Activity },
  { id: 'mcp', label: 'MCP 客户端', icon: Bot },
  { id: 'im', label: 'IM 通知', icon: MessageSquare },
  { id: 'rooms', label: '团队房间', icon: Users },
  { id: 'live', label: '实时观察', icon: Play }
];

// 工单状态统一来自 src/status.ts，这里只补实时观察/团队房间自己的状态词。
const statusNames: Record<string, string> = {
  ...STATUS_LABELS,
  live: '观察中', paused: '已暂停', takeover: '已接管', error: '异常', open: '进行中', active: '进行中'
};

function projectName(projects: WorkProject[], id: string | null) {
  return projects.find(project => project.id === id)?.name || '未选择项目';
}

function scheduleText(schedule: WorkRoutineSchedule) {
  if (schedule.kind === 'interval') return `每 ${Math.round(schedule.intervalMs / 60000)} 分钟`;
  if (schedule.kind === 'daily') return `每天 ${schedule.at}`;
  if (schedule.kind === 'cron') return `cron ${schedule.expression}`;
  if (schedule.kind === 'webhook') return 'Webhook';
  if (schedule.kind === 'git') return 'Git 提交';
  if (schedule.kind === 'file') return `文件 ${schedule.path}`;
  return '手动';
}

async function attempt<T>(notify: Notify, action: () => Promise<T>): Promise<T | null> {
  try { return await action(); } catch (cause) { notify((cause as Error).message || '操作失败', true); return null; }
}

export function WorkOpsPanel({ projects, executors, windows, notify }: { projects: WorkProject[]; executors: string[]; windows: { handle: number; process: string; title: string }[]; notify: Notify }) {
  const [tab, setTab] = useState<Tab>('library');
  const [projectId, setProjectId] = useState(projects[0]?.id || '');
  // 列表读取失败在各面板内用 AsyncRegion 展示；操作失败（保存/删除/运行）仍可能
  // 一闪而过，这里留一条可关闭的常驻错误带，切到任意子标签都能看到原因。
  const [panelError, setPanelError] = useState('');
  const notifyPanel = useCallback<Notify>((message, error) => {
    if (error) setPanelError(message);
    notify(message, error);
  }, [notify]);
  useEffect(() => { if (!projectId && projects[0]) setProjectId(projects[0].id); }, [projects, projectId]);
  return <article className="sa-card sa-ops-card" id="p1-ops">
    <div className="sa-section-head"><h2><Sparkles size={16} />协作与自动化</h2><span className="sa-tag">P1</span></div>
    {panelError && <p className="sa-error-text sa-ops-banner" role="alert"><span>{panelError}</span><button type="button" className="sa-link" onClick={() => setPanelError('')}>关闭</button></p>}
    <div className="sa-ops-tabs" role="tablist">{TABS.map(item => <button key={item.id} type="button" role="tab" aria-selected={tab === item.id} className={tab === item.id ? 'is-on' : ''} onClick={() => setTab(item.id)}><item.icon size={14} />{item.label}</button>)}</div>
    {projects.length > 1 && <label className="sa-ops-project">项目<select value={projectId} onChange={event => setProjectId(event.target.value)}>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>}
    <DecisionRulesBar projectId={projectId} notify={notifyPanel} />
    <div className="sa-ops-body">
      {tab === 'library' && <LibraryPanel projectId={projectId} notify={notifyPanel} />}
      {tab === 'routines' && <RoutinesPanel projectId={projectId} projects={projects} executors={executors} notify={notifyPanel} />}
      {tab === 'workflows' && <WorkflowsPanel projectId={projectId} executors={executors} notify={notifyPanel} />}
      {tab === 'evals' && <EvalsPanel notify={notifyPanel} />}
      {tab === 'market' && <MarketPanel executors={executors} notify={notifyPanel} />}
      {tab === 'mcp' && <McpPanel notify={notifyPanel} />}
      {tab === 'im' && <ImPanel notify={notifyPanel} />}
      {tab === 'rooms' && <RoomsPanel projectId={projectId} projects={projects} notify={notifyPanel} />}
      {tab === 'live' && <LivePanel windows={windows} notify={notifyPanel} />}
    </div>
  </article>;
}

function DecisionRulesBar({ projectId, notify }: { projectId: string; notify: Notify }) {
  const [enabled, setEnabled] = useState(false);
  const [rules, setRules] = useState<WorkDecisionRule[]>([]);
  const [policy, setPolicy] = useState<{ enabled: boolean; active: boolean; mode: string; projectAuto: boolean; minConfidence: number; minStreak: number; dailyLimit: number; dailyCount: number } | null>(null);
  const load = async () => {
    try {
      const [result, policyResult] = await Promise.all([
        api.workDecisionRules(projectId || undefined),
        api.workDecisionPolicy(projectId || undefined)
      ]);
      setEnabled(result.enabled);
      setRules(result.rules || []);
      setPolicy(policyResult.policy || null);
    } catch { /* 关闭或不可用时隐藏入口，不影响其余操作。 */ }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [projectId]);
  if (!enabled || (!rules.length && !(policy?.active && policy.mode === 'auto'))) return null;
  const autoMode = policy?.active && policy.mode === 'auto';
  return <div className="sa-ops-list sa-decision-rules" aria-label="决策偏好规则">
    <div className="sa-section-head"><h3>已记住的决策偏好</h3></div>
    {autoMode && <div className="sa-ops-row">
      <div><strong>本项目自动应用低风险规则</strong><span>{policy.projectAuto ? '已开启（二次确认）' : '未开启'} · 同项目已确认规则 · 置信度≥{Math.round(policy.minConfidence * 100)}% · 连续成功≥{policy.minStreak} · 每日≤{policy.dailyLimit}（今日 {policy.dailyCount}）</span></div>
      <div className="sa-ops-row-actions"><button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { await api.workSetDecisionProjectAuto(projectId, !policy.projectAuto); await load(); })}>{policy.projectAuto ? '关闭' : '开启'}</button></div>
    </div>}
    {rules.map(rule => <div className="sa-ops-row" key={rule.id}>
      <div><strong>{rule.action}</strong><span>{rule.type} · {rule.status === 'confirmed' ? '已确认' : rule.status === 'candidate' ? '候选' : '已停用'} · 置信度 {Math.round((rule.confidence || 0) * 100)}% · 依据 {rule.support}</span></div>
      <div className="sa-ops-row-actions">{rule.status === 'confirmed' && <button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { await api.workRetireDecisionRule(rule.id); await load(); })}>停用</button>}</div>
    </div>)}
  </div>;
}

function MarketPanel({ executors, notify }: { executors: string[]; notify: Notify }) {
  const [rows, setRows] = useState<WorkAgentBundle[]>([]);
  const [remote, setRemote] = useState<WorkMarketRemote | null>(null);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [executorId, setExecutorId] = useState(executors[0] || 'model');
  const [permission, setPermission] = useState<'read' | 'workspace' | 'full'>('workspace');
  const [instructions, setInstructions] = useState('');
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const load = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const result = await api.workAgentMarket('all');
      setRows(result.listings);
      setRemote(result.remote || null);
    } catch (cause) { setLoadError((cause as Error).message || '读取市场失败'); }
    finally { setLoading(false); }
  };
  // 导出静态清单：托管到任意 HTTPS 站点后，把 LAGENT_MARKET_URL 指过去即可共享。
  const exportManifest = async () => {
    const manifest = await attempt(notify, () => api.workAgentMarketManifest());
    if (!manifest) return;
    const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = 'lagent-market.json'; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify(`已导出 ${manifest.listings.length} 套配置的市场清单。`);
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const install = async (id: string) => {
    setBusy(id);
    const result = await attempt(notify, () => api.workInstallAgentBundle(id));
    setBusy('');
    if (!result) return;
    notify(`已安装为配置档「${result.profile.name}」，可在模型设置里应用。`);
    await load();
  };
  const publish = async () => {
    setBusy('publish');
    const result = await attempt(notify, () => api.workPublishAgentBundle({
      name: name.trim(), description: description.trim(), executorId, permission,
      instructions: instructions.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean)
    }));
    setBusy('');
    if (!result) return;
    setOpen(false); setName(''); setDescription(''); setInstructions('');
    notify('已发布到市场，随时可以安装。');
    await load();
  };
  return <div className="sa-ops-section">
    {remote?.configured && <p className="sa-inline-note">
      远程清单：<code>{remote.url}</code>{remote.error ? ` · ${remote.error}` : ` · ${remote.listings?.length || 0} 套`}
      <button type="button" className="sa-link" onClick={() => void load()}>刷新</button>
      <button type="button" className="sa-link" onClick={() => void exportManifest()}>导出我的清单</button>
    </p>}
    {!remote?.configured && <p className="sa-inline-note">未配置远程清单。设置 <code>LAGENT_MARKET_URL</code> 指向市场 JSON。<button type="button" className="sa-link" onClick={() => void exportManifest()}>导出我的清单</button></p>}
    <AsyncRegion loading={loading} error={loadError} empty={!rows.length} loadingText="正在读取市场配置…" emptyText="市场暂时没有配置。可以发布一套自己的。" onRetry={() => void load()}>
      <div className="sa-ops-list">{rows.map(row => <div className="sa-ops-row" key={row.id}>
        <div>
          <strong>{row.name}{row.builtin ? <span className="sa-tag">内置</span> : null}{row.remote ? <span className="sa-tag">远程</span> : null}</strong>
          <span>{row.description || '没有说明'} · {row.executorId} · {row.permission === 'read' ? '只读' : row.permission === 'full' ? '完全放行' : '可写工作区'}{row.instructions.length ? ` · ${row.instructions.length} 条指令` : ''}</span>
        </div>
        <div className="sa-ops-row-actions">
          {row.installed
            ? <span className="sa-inline-note">已安装</span>
            : <button type="button" className="sa-link" disabled={busy === row.id} onClick={() => void install(row.id)}>{busy === row.id ? '安装中…' : '安装'}</button>}
          {!row.builtin && <button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { await api.workRemoveAgentBundle(row.id); await load(); })}>删除</button>}
        </div>
      </div>)}</div>
    </AsyncRegion>
    {open ? <div className="sa-ops-form">
      <label>名称<input value={name} onChange={event => setName(event.target.value)} placeholder="例如：夜间巡检" /></label>
      <label>执行器<input list="sa-market-executors" value={executorId} onChange={event => setExecutorId(event.target.value)} /><datalist id="sa-market-executors">{executors.map(id => <option key={id} value={id} />)}</datalist></label>
      <label>权限<select value={permission} onChange={event => setPermission(event.target.value as 'read' | 'workspace' | 'full')}><option value="read">只读</option><option value="workspace">可写工作区</option><option value="full">完全放行</option></select></label>
      <label className="sa-ops-wide">说明<input value={description} onChange={event => setDescription(event.target.value)} placeholder="这套配置适合做什么" /></label>
      <label className="sa-ops-wide">指令（每行一条，安装后写进配置档）<textarea rows={4} value={instructions} onChange={event => setInstructions(event.target.value)} placeholder="先读现有实现&#10;只改一处并说明原因" /></label>
      <div className="sa-ops-form-actions">
        <button type="button" className="sa-link" onClick={() => setOpen(false)}>取消</button>
        <button type="button" className="sa-button" disabled={busy === 'publish' || !name.trim() || !executorId.trim()} onClick={() => void publish()}>{busy === 'publish' ? '发布中…' : '发布配置'}</button>
      </div>
    </div> : <button type="button" className="sa-link" onClick={() => setOpen(true)}>发布自己的配置</button>}
  </div>;
}

function parseWorkflowSteps(textValue: string): WorkWorkflowStep[] {
  // 每行一步：执行器 | 说明。默认串成流水线（第 N 步依赖第 N-1 步），
  // 需要并行时把依赖写在行尾，例如 `-> 1,2`，序号从 1 开始。
  return textValue.split(/[\r\n]+/).map(line => line.trim()).filter(Boolean).map((line, index) => {
    const [executorId, ...rest] = line.split('|');
    const body = rest.join('|').trim();
    const dependsMatch = /->\s*([\d,]+)\s*$/.exec(body);
    const dependsOn = dependsMatch
      ? dependsMatch[1].split(',').map(value => Number(value.trim()) - 1).filter(value => Number.isInteger(value) && value >= 0 && value < index)
      : (index ? [index - 1] : []);
    const text = dependsMatch ? body.slice(0, dependsMatch.index).trim() : body;
    return { executorId: executorId.trim(), text, ...(dependsOn.length ? { dependsOn } : {}) };
  });
}

function WorkflowsPanel({ projectId, executors, notify }: { projectId: string; executors: string[]; notify: Notify }) {
  const [rows, setRows] = useState<WorkWorkflow[]>([]);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [stepsText, setStepsText] = useState('');
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const load = async () => {
    setLoading(true);
    setLoadError('');
    try { setRows((await api.workWorkflows()).workflows); }
    catch (cause) { setLoadError((cause as Error).message || '读取工作流失败'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const save = async () => {
    const steps = parseWorkflowSteps(stepsText);
    setBusy('save');
    const result = await attempt(notify, () => api.workSaveWorkflow({ name: name.trim(), goal: goal.trim(), steps, ...(projectId ? { projectId } : {}) }));
    setBusy('');
    if (!result) return;
    setRows(previous => [result.workflow, ...previous.filter(row => row.id !== result.workflow.id)]);
    setOpen(false); setName(''); setGoal(''); setStepsText('');
    notify('工作流已保存，可以重复运行。');
  };
  return <div className="sa-ops-section">
    <AsyncRegion loading={loading} error={loadError} empty={!rows.length} loadingText="正在读取工作流…" emptyText="还没有工作流。把常用的多步计划存下来，下次一条命令重跑。" onRetry={() => void load()}>
      <div className="sa-ops-list">{rows.map(row => <div className="sa-ops-row" key={row.id}>
        <div>
          <strong>{row.name}</strong>
          <span>{row.goal} · {row.steps.length} 步 · {row.steps.map(step => step.executorId).join(' → ')}{row.lastRunAt ? ` · 上次 ${new Date(row.lastRunAt).toLocaleString('zh-CN')}` : ''}</span>
        </div>
        <div className="sa-ops-row-actions">
          <button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { const result = await api.workRunWorkflow(row.id, false); notify(`已创建计划，确认后开始执行（${result.plan ? '计划已生成' : '等待批准'}）。`); await load(); })}>运行</button>
          <button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { await api.workDeleteWorkflow(row.id); await load(); })}>删除</button>
        </div>
      </div>)}</div>
    </AsyncRegion>
    {open ? <div className="sa-ops-form">
      <label>名称<input value={name} onChange={event => setName(event.target.value)} placeholder="例如：发布前检查" /></label>
      <label>目标<input value={goal} onChange={event => setGoal(event.target.value)} placeholder="这次运行要达成的结果" /></label>
      <label>步骤（每行一步：执行器 | 说明，行尾可写 -&gt; 1,2 指定依赖）<textarea rows={5} value={stepsText} onChange={event => setStepsText(event.target.value)} placeholder={`model | 检查最近的改动并列出风险
claude-code | 跑测试并修复失败`} /></label>
      <div className="sa-ops-form-actions">
        <button type="button" className="sa-link" onClick={() => setOpen(false)}>取消</button>
        <button type="button" className="sa-button" disabled={busy === 'save' || !name.trim() || !goal.trim()} onClick={() => void save()}>{busy === 'save' ? '保存中…' : '保存工作流'}</button>
      </div>
      {executors.length ? <p className="sa-inline-note">可用执行器：{executors.join('、')}</p> : null}
    </div> : <button type="button" className="sa-link" onClick={() => setOpen(true)}>新建工作流</button>}
  </div>;
}

function EvalsPanel({ notify }: { notify: Notify }) {
  const [rows, setRows] = useState<WorkEval[]>([]);
  const [current, setCurrent] = useState<WorkEval | null>(null);
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const load = async () => {
    setLoading(true);
    setLoadError('');
    try { setRows((await api.workEvals(20)).evals); }
    catch (cause) { setLoadError((cause as Error).message || '读取评测记录失败'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const run = async () => {
    setBusy('run');
    const result = await attempt(notify, () => api.workEvaluate({ limit: 20 }));
    setBusy('');
    if (!result) return;
    setCurrent(result.eval);
    notify(`评测完成：${result.eval.summary.passed}/${result.eval.summary.total} 通过。`);
    await load();
  };
  return <div className="sa-ops-section">
    <div className="sa-ops-row">
      <div><strong>最近 20 个已结束工单</strong><span>按真实运行记录汇总状态、耗时、Token、成本与验证结果，不重新执行任务。</span></div>
      <div className="sa-ops-row-actions"><button type="button" className="sa-link" disabled={busy === 'run'} onClick={() => void run()}>{busy === 'run' ? '评测中…' : '开始评测'}</button></div>
    </div>
    {current ? <div className="sa-eval">
      <div className="sa-eval-summary">
        <span><b>{current.summary.total}</b>工单</span>
        <span><b>{Math.round(current.summary.passRate * 100)}%</b>通过率</span>
        <span><b>{current.summary.verified}</b>验证通过</span>
        <span><b>{current.summary.avgDurationMs ? `${Math.round(current.summary.avgDurationMs / 1000)}s` : '—'}</b>平均耗时</span>
        <span><b>{current.summary.totalTokens}</b>Token</span>
        <span><b>{current.summary.totalCost}</b>成本</span>
      </div>
      <ul className="sa-eval-rows">{current.tickets.map(row => <li key={row.ticketId} data-outcome={row.outcome}>
        <span className="sa-eval-title">{row.title || row.ticketId.slice(0, 8)}</span>
        <span>{row.executor}</span>
        <span>{row.outcome === 'passed' ? '通过' : row.outcome === 'failed' ? '失败' : '未完成'}</span>
        <span>{row.verify === 'passed' ? '已验证' : row.verify === 'failed' ? '验证失败' : '未验证'}</span>
        <span>{row.durationMs ? `${Math.round(row.durationMs / 1000)}s` : '—'}</span>
        <span>{row.tokens} tok</span>
        <span>{row.files} 文件</span>
      </li>)}</ul>
    </div> : null}
    <AsyncRegion loading={loading} error={loadError} empty={!rows.length} loadingText="正在读取评测记录…" emptyText="还没有评测记录。点「开始评测」生成一份。" onRetry={() => void load()}>
      <div className="sa-ops-list">{rows.map(row => <div className="sa-ops-row" key={row.id}>
        <div><strong>{row.name}</strong><span>{new Date(row.at).toLocaleString('zh-CN')} · {row.summary.passed}/{row.summary.total} 通过 · {row.summary.totalTokens} Token</span></div>
        <div className="sa-ops-row-actions"><button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { const result = await api.workEval(row.id); setCurrent(result.eval); })}>查看</button></div>
      </div>)}</div>
    </AsyncRegion>
  </div>;
}

function LibraryPanel({ projectId, notify }: { projectId: string; notify: Notify }) {
  const [preview, setPreview] = useState<WorkLibraryPreview | null>(null);
  const [syncs, setSyncs] = useState<WorkLibrarySync[]>([]);
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpToken, setMcpToken] = useState('');
  const loadSyncs = async () => {
    if (!projectId) return;
    setLoading(true);
    setLoadError('');
    try { setSyncs((await api.workLibrarySyncs(projectId)).syncs); }
    catch (cause) { setLoadError((cause as Error).message || '读取同步记录失败'); }
    finally { setLoading(false); }
  };
  useEffect(() => { setPreview(null); setSyncs([]); void loadSyncs(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [projectId]);
  if (!projectId) return <p className="sa-empty">先导入一个项目。</p>;
  return <div className="sa-ops-section">
    <dl className="sa-ops-facts"><div><dt>目标</dt><dd>CLAUDE.md、AGENTS.md、.cursor/rules/lagent.mdc</dd></div><div><dt>写入方式</dt><dd>只替换托管块，保留你自己的内容；每次写入先备份</dd></div></dl>
    <div className="sa-ops-form"><label>可选：写入 .mcp.json 的 Lagent 服务地址<input value={mcpUrl} placeholder="https://your-lagent.example" onChange={event => setMcpUrl(event.target.value)} /></label><label>MCP 令牌（仅写入，不预览不回显）<input type="password" autoComplete="new-password" value={mcpToken} placeholder="Bearer 令牌，可留空" onChange={event => setMcpToken(event.target.value)} /></label></div>
    <div className="sa-ops-actions">
      <button type="button" className="sa-button" disabled={busy === 'preview'} onClick={() => void attempt(notify, async () => { setBusy('preview'); const result = await api.workLibraryPreview(projectId, mcpUrl.trim() ? { mcpUrl: mcpUrl.trim(), targets: ['claude', 'agents', 'cursor', 'mcp'] } : undefined); setPreview(result); return result; }).finally(() => setBusy(''))}>{busy === 'preview' ? <Spinner size={14} /> : <BookOpen size={14} />}预览差异</button>
      <button type="button" className="sa-button sa-primary" disabled={busy === 'apply'} onClick={() => void attempt(notify, async () => { setBusy('apply'); const result = await api.workLibraryApply(projectId, { ...(mcpUrl.trim() ? { mcpUrl: mcpUrl.trim(), ...(mcpToken.trim() ? { mcpToken: mcpToken.trim() } : {}), targets: ['claude', 'agents', 'cursor', 'mcp'] } : {}) }); notify(`已同步 ${result.sync.changed} 个文件。`); await loadSyncs(); return result; }).finally(() => setBusy(''))}>写入项目</button>
    </div>
    {preview && <div className="sa-ops-preview">{preview.targets.map(row => <details key={row.id} open={row.changed && !row.error}><summary><span>{row.label}</span><code>{row.path}</code><em className={row.error ? 'is-error' : row.changed ? 'is-changed' : ''}>{row.error || (row.changed ? '有变化' : '无变化')}</em></summary>{row.error ? <p className="sa-inline-note">{row.error}</p> : <><div className="sa-ops-diff"><div><strong>当前</strong><pre>{row.before || '（文件不存在）'}</pre></div><div><strong>同步后</strong><pre>{row.after}</pre></div></div></>}</details>)}</div>}
    <div className="sa-ops-list"><div className="sa-section-head"><h3>同步记录</h3><button type="button" className="sa-link" onClick={() => void loadSyncs()}>刷新</button></div>
      <AsyncRegion loading={loading} error={loadError} empty={!syncs.length} loadingText="正在读取同步记录…" emptyText="还没有同步记录。" onRetry={() => void loadSyncs()}>
        <div className="sa-ops-list">{syncs.slice(0, 5).map(sync => <div className="sa-ops-row" key={sync.id}><div><strong>{new Date(sync.createdAt).toLocaleString()}</strong><span>{sync.changedFiles?.length ? sync.changedFiles.join('、') : '无改动'}{sync.rolledBackAt ? ` · 已于 ${new Date(sync.rolledBackAt).toLocaleString()} 回滚` : ''}</span></div>{!sync.rolledBackAt && sync.changed > 0 && <button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { await api.workLibraryRollback(projectId, sync.id); notify('已回滚到同步前的内容。'); await loadSyncs(); })}>回滚</button>}</div>)}</div>
      </AsyncRegion>
    </div>
  </div>;
}

export function RoutinesPanel({ projectId, projects, executors, notify }: { projectId: string; projects: WorkProject[]; executors: string[]; notify: Notify }) {
  const [routines, setRoutines] = useState<WorkRoutine[]>([]);
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [webhookToken, setWebhookToken] = useState('');
  const [preview, setPreview] = useState<{ routing: WorkRouting; analysis: WorkTaskAnalysis } | null>(null);
  const [detail, setDetail] = useState<WorkRoutine | null>(null);
  const [detailPreview, setDetailPreview] = useState<{ routing: WorkRouting; analysis: WorkTaskAnalysis } | null>(null);
  const [draft, setDraft] = useState({ name: '', executorId: executors[0] || '', kind: 'task' as WorkRoutineKind, prompt: '', schedule: 'interval' as WorkRoutineSchedule['kind'], intervalMinutes: 60, at: '09:00', cron: '0 9 * * 1-5', tz: 'Asia/Shanghai', filePath: '', debounceMinutes: 1, mode: 'suggest', projectId: '' });
  const targetProject = draft.projectId || projectId;
  const load = async () => {
    setLoading(true);
    setLoadError('');
    try { setRoutines((await api.workRoutines()).routines); }
    catch (cause) { setLoadError((cause as Error).message || '读取例行任务失败'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const schedule: WorkRoutineSchedule = draft.schedule === 'interval'
    ? { kind: 'interval', intervalMs: Math.max(5, draft.intervalMinutes) * 60000 }
    : draft.schedule === 'daily' ? { kind: 'daily', at: draft.at, tz: draft.tz.trim() || 'Asia/Shanghai' }
      : draft.schedule === 'cron' ? { kind: 'cron', expression: draft.cron.trim(), tz: draft.tz.trim() || 'Asia/Shanghai' }
        : draft.schedule === 'webhook' ? { kind: 'webhook' }
        : draft.schedule === 'git' ? { kind: 'git' }
          : draft.schedule === 'file' ? { kind: 'file', path: draft.filePath.trim(), debounceMs: Math.max(0, draft.debounceMinutes) * 60000 }
            : { kind: 'manual' };
  const scheduleReady = (draft.schedule !== 'file' || Boolean(draft.filePath.trim())) && (draft.schedule !== 'cron' || Boolean(draft.cron.trim()));
  return <div className="sa-ops-section">
    <dl className="sa-ops-facts"><div><dt>默认行为</dt><dd>只创建「待确认」建议工单，不会自动执行</dd></div><div><dt>可用触发</dt><dd>固定间隔、每天定时、手动、签名 Webhook、Git 提交、文件变化</dd></div></dl>
    <div className="sa-ops-form">
      <label>名称<input value={draft.name} maxLength={80} placeholder="例如：每日项目巡检" onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
      <label>项目<select value={targetProject} onChange={event => setDraft({ ...draft, projectId: event.target.value })}>{projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}</select></label>
      <label>执行器<select value={draft.executorId} onChange={event => setDraft({ ...draft, executorId: event.target.value })}>{executors.map(id => <option key={id} value={id}>{id}</option>)}</select></label>
      <label>类型<select value={draft.kind} onChange={event => setDraft({ ...draft, kind: event.target.value as WorkRoutineKind })}><option value="task">通用任务</option><option value="daily-brief">每日简报</option><option value="stall-followup">停滞跟进</option></select></label>
      <label>触发<select value={draft.schedule} onChange={event => setDraft({ ...draft, schedule: event.target.value as WorkRoutineSchedule['kind'] })}><option value="interval">固定间隔</option><option value="daily">每天定时</option><option value="cron">cron 表达式</option><option value="manual">仅手动</option><option value="webhook">Webhook</option><option value="git">Git 提交</option><option value="file">文件变化</option></select></label>
      {draft.schedule === 'interval' ? <label>间隔（分钟，至少 5）<input type="number" min={5} value={draft.intervalMinutes} onChange={event => setDraft({ ...draft, intervalMinutes: event.target.valueAsNumber })} /></label> : draft.schedule === 'daily' ? <><label>每天时间<input type="time" value={draft.at} onChange={event => setDraft({ ...draft, at: event.target.value })} /></label><label>时区<input value={draft.tz} maxLength={60} placeholder="Asia/Shanghai" onChange={event => setDraft({ ...draft, tz: event.target.value })} /></label></> : draft.schedule === 'cron' ? <><label>cron（5 段，分 时 日 月 周）<input value={draft.cron} maxLength={120} placeholder="0 9 * * 1-5" onChange={event => setDraft({ ...draft, cron: event.target.value })} /></label><label>时区<input value={draft.tz} maxLength={60} placeholder="Asia/Shanghai" onChange={event => setDraft({ ...draft, tz: event.target.value })} /></label></> : draft.schedule === 'file' ? <><label>监视文件（项目内相对路径）<input value={draft.filePath} maxLength={300} placeholder="例如：docs/status.md" onChange={event => setDraft({ ...draft, filePath: event.target.value })} /></label><label>防抖（分钟）<input type="number" min={0} max={1} value={draft.debounceMinutes} onChange={event => setDraft({ ...draft, debounceMinutes: event.target.valueAsNumber || 0 })} /></label></> : <span />}
      <label>模式<select value={draft.mode} onChange={event => setDraft({ ...draft, mode: event.target.value })}><option value="suggest">建议后人工批准</option><option value="auto">低风险时自动执行</option></select></label>
      {draft.kind !== 'stall-followup' && <label className="sa-ops-wide">任务说明<textarea rows={3} value={draft.prompt} maxLength={3000} placeholder="支持 {{project}}、{{date}}、{{time}} 占位符" onChange={event => setDraft({ ...draft, prompt: event.target.value })} /></label>}
    </div>
    {preview ? <RoutingCard routing={preview.routing} analysis={preview.analysis} agents={executors.map(id => ({ id, name: id, status: 'available' }))} onOverride={async (executorId, reason) => {
      const id = preview.routing.id;
      if (!id) return;
      await attempt(notify, async () => { await api.workDecisionOverride(id, { executorId, reason }); setPreview({ ...preview, routing: { ...preview.routing, chosenExecutor: executorId } }); });
    }} /> : null}
    <div className="sa-ops-actions">
      <button type="button" className="sa-button" disabled={!draft.prompt.trim() || !targetProject} onClick={() => void attempt(notify, async () => setPreview(await api.workRoutePreview(draft.prompt, targetProject, true)))}>路由预览</button>
      <button type="button" className="sa-button sa-primary" disabled={busy === 'save' || !draft.name.trim() || !targetProject || !draft.executorId || !scheduleReady} onClick={() => void attempt(notify, async () => { setBusy('save'); const result = await api.workSaveRoutine({ name: draft.name.trim(), projectId: targetProject, executorId: draft.executorId, kind: draft.kind, mode: draft.mode as 'suggest' | 'auto', schedule, promptTemplate: draft.prompt, enabled: true }); setWebhookToken(result.webhookToken || ''); setDraft({ ...draft, name: '' }); notify('例行任务已创建。'); await load(); return result; }).finally(() => setBusy(''))}>{busy === 'save' ? '保存中…' : '创建例行任务'}</button></div>
    {webhookToken && <p className="sa-inline-note sa-tag-ok"><ShieldCheck size={13} />Webhook 令牌只显示一次：<code>{webhookToken}</code></p>}
    <AsyncRegion loading={loading} error={loadError} empty={!routines.length} loadingText="正在读取例行任务…" emptyText="还没有例行任务。" onRetry={() => void load()}>
      <div className="sa-ops-list">{routines.map(routine => <div className="sa-ops-row" key={routine.id}><div><strong>{routine.name}</strong><span>{projectName(projects, routine.projectId)} · {routine.executorId} · {routine.kind} · {scheduleText(routine.schedule)} · {routine.enabled ? '已启用' : '已停用'}{routine.nextAt ? ` · 下次 ${new Date(routine.nextAt).toLocaleString()}` : ''}{routine.lastError ? ` · ${routine.lastError}` : ''}</span></div><div className="sa-ops-row-actions"><button type="button" className="sa-link" onClick={() => { setDetail(routine); setDetailPreview(null); }}>详情</button><button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { const result = await api.workRunRoutine(routine.id); notify(result.autoApproved ? '已自动批准执行。' : '已创建建议工单。'); await load(); })}>立即运行</button><button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { await api.workUpdateRoutine(routine.id, { enabled: !routine.enabled }); await load(); })}>{routine.enabled ? '停用' : '启用'}</button><button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { await api.workDeleteRoutine(routine.id); await load(); })}>删除</button></div></div>)}</div>
    </AsyncRegion>
    {detail ? <Modal title={detail.name} subtitle={`${projectName(projects, detail.projectId)} · ${detail.executorId} · ${scheduleText(detail.schedule)}`} close={() => { setDetail(null); setDetailPreview(null); }}>
      <dl className="sa-ops-facts">
        <div><dt>状态</dt><dd>{detail.enabled ? '已启用' : '已停用'} · {detail.mode === 'auto' ? '低风险自动执行' : '建议后人工批准'}</dd></div>
        <div><dt>上次运行</dt><dd>{detail.lastRunAt ? new Date(detail.lastRunAt).toLocaleString() : '还没运行过'}{detail.lastError ? ` · ${detail.lastError}` : ''}</dd></div>
        <div><dt>任务说明</dt><dd>{detail.promptTemplate || detail.name}</dd></div>
        <div><dt>Webhook</dt><dd>{detail.webhookConfigured ? '已配置签名令牌' : '未配置'}</dd></div>
      </dl>
      {detailPreview ? <RoutingCard routing={detailPreview.routing} analysis={detailPreview.analysis} agents={executors.map(id => ({ id, name: id, status: 'available' }))} onOverride={async (executorId, reason) => {
        const id = detailPreview.routing.id;
        if (!id) return;
        await attempt(notify, async () => { await api.workDecisionOverride(id, { executorId, reason }); setDetailPreview({ ...detailPreview, routing: { ...detailPreview.routing, chosenExecutor: executorId } }); });
      }} /> : null}
      <div className="sa-ops-actions"><button type="button" className="sa-button" onClick={() => void attempt(notify, async () => setDetailPreview(await api.workRoutePreview(detail.promptTemplate || detail.name, detail.projectId, true)))}>路由预览</button></div>
    </Modal> : null}
  </div>;
}

// 测试结果只对当时那套连接配置有效；tools、enabled、confirmChange 不参与签名。
function mcpSignatureOf(config: { name: string; transport?: string; command?: string; args?: string[]; url?: string; headers?: Record<string, string>; env: Record<string, string> }) {
  return JSON.stringify([config.name, config.transport || 'stdio', config.command || '', config.args || [], config.url || '', Object.entries(config.headers || {}).sort(([left], [right]) => left.localeCompare(right)), Object.entries(config.env).sort(([left], [right]) => left.localeCompare(right))]);
}

function McpPanel({ notify }: { notify: Notify }) {
  const [servers, setServers] = useState<WorkMcpServer[]>([]);
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState({ name: '', transport: 'stdio' as 'stdio' | 'http', command: 'npx', args: '', url: '', headers: '', env: '', networkAllowlist: '', toolsMode: 'all' as 'all' | 'list' | 'none', approval: 'never' as 'never' | 'always', tools: [] as string[], confirmChange: false });
  // 测试连接总是发现全部工具；白名单只是其中的一个子集，编辑时可增删。
  const [availableTools, setAvailableTools] = useState<string[]>([]);
  const [testResult, setTestResult] = useState('');
  const [testedSignature, setTestedSignature] = useState('');
  const [testResultSignature, setTestResultSignature] = useState('');
  const [testOk, setTestOk] = useState(false);
  const [resourcePanel, setResourcePanel] = useState<{ serverId: string; serverName: string; loading: boolean; error: string; items: WorkMcpResource[] } | null>(null);
  const [resourceRead, setResourceRead] = useState<WorkMcpResourceRead | null>(null);
  const [resourceReadBusy, setResourceReadBusy] = useState('');
  const sourceLabel = (server: WorkMcpServer) => server.source === 'plugin'
    ? `插件 ${server.pluginName || server.pluginId || ''}`.trim()
    : '手动添加';
  const editing = servers.find(server => server.name === draft.name.trim());
  const modeLabel = (server: WorkMcpServer) => server.toolsMode === 'none'
    ? '工具已禁用'
    : server.toolsMode === 'all'
      ? '允许全部工具'
      : server.tools.length ? `白名单：${server.tools.join('、')}` : '白名单为空';
  const load = async () => {
    setLoading(true);
    setLoadError('');
    try { setServers((await api.workMcpServers()).servers); }
    catch (cause) { setLoadError((cause as Error).message || '读取 MCP 服务器失败'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  // 资源列表按需连接服务器读取，避免每次打开面板都为所有服务器建立连接。
  const openResources = async (server: WorkMcpServer) => {
    setResourceRead(null);
    setResourcePanel({ serverId: server.id, serverName: server.name, loading: true, error: '', items: [] });
    try {
      const result = await api.workMcpResources(server.id);
      setResourcePanel(previous => previous && previous.serverId === server.id ? { ...previous, loading: false, items: result.resources } : previous);
    } catch (cause) {
      setResourcePanel(previous => previous && previous.serverId === server.id ? { ...previous, loading: false, error: (cause as Error).message || '读取资源失败' } : previous);
    }
  };
  const readResource = async (uri: string) => {
    if (!resourcePanel || resourceReadBusy) return;
    setResourceReadBusy(uri);
    try { setResourceRead((await api.workReadMcpResource(resourcePanel.serverId, uri)).resource); }
    catch (cause) { notify((cause as Error).message, true); }
    finally { setResourceReadBusy(''); }
  };
  const input = () => ({
    name: draft.name.trim(),
    transport: draft.transport,
    ...(draft.transport === 'http'
      ? {
          url: draft.url.trim(),
          // 请求头一行一个，`Key: Value` 或 `KEY=VALUE`；值只留在本地配置里，不回显。
          headers: draft.headers.trim()
            ? Object.fromEntries(draft.headers.split(/\n/).map(line => {
                const text = line.trim();
                const index = text.indexOf(':') > 0 ? text.indexOf(':') : text.indexOf('=');
                return index > 0 ? [text.slice(0, index).trim(), text.slice(index + 1).trim()] : ['', ''];
              }).filter(([key, value]) => key && value))
            // 编辑时留空表示沿用已保存的请求头，避免只改地址就把认证信息清掉。
            : (editing?.transport === 'http' ? undefined : {}),
          env: {} as Record<string, string>,
          command: '',
          args: [] as string[],
        }
      : {
          command: draft.command.trim(),
          args: draft.args.split(/\s+/).filter(Boolean),
          url: '',
          headers: {} as Record<string, string>,
          env: Object.fromEntries(draft.env.split(/\s+/).filter(Boolean).map(item => { const index = item.indexOf('='); return index > 0 ? [item.slice(0, index), item.slice(index + 1)] : ['', '']; }).filter(([key]) => key)),
        }),
    // 保存总是写明确的工具范围：all 全部放行、list 只放行勾选、none 完全不暴露。
    toolsMode: draft.toolsMode,
    approval: draft.approval,
    tools: draft.toolsMode === 'list' ? draft.tools : [],
    // 网络白名单一行一个；只在 LAGENT_MCP_NETWORK_ALLOWLIST=1 时参与运行时拦截。
    networkAllowlist: draft.networkAllowlist.split(/\s|,|\n/).map(item => item.trim()).filter(Boolean),
    ...(editing ? { enabled: editing.enabled } : {})
  });
  const connectionOf = (config: ReturnType<typeof input>) => ({ name: config.name, transport: config.transport, command: config.command, args: config.args, url: config.url, headers: config.headers, env: config.env });
  const currentSignature = mcpSignatureOf(connectionOf(input()));
  const testSatisfied = testOk && testedSignature === currentSignature;
  // 输入的名称命中已保存服务器时，把它的工具范围载入草稿；改名等同于新建，不继承旧白名单。
  const editingId = editing?.id || '';
  useEffect(() => {
    setDraft(previous => ({
      ...previous,
      transport: editing?.transport === 'http' ? 'http' : 'stdio',
      url: editing?.transport === 'http' ? (editing.url || '') : '',
      headers: '',
      toolsMode: editing ? editing.toolsMode : 'all',
      approval: editing ? (editing.approval || 'never') : 'never',
      tools: editing ? [...editing.tools] : [],
      networkAllowlist: editing ? (editing.networkAllowlist || []).join('\n') : '',
      confirmChange: false
    }));
    setAvailableTools(editing ? [...editing.tools] : []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId]);
  // 连接配置一变，上一次测试的结论、签名和工具列表都作废，避免带进下一次测试或保存。
  const updateConnection = (patch: Partial<typeof draft>) => {
    setTestOk(false);
    setTestedSignature('');
    setTestResultSignature('');
    setTestResult('');
    setAvailableTools([]);
    // 更新已有服务器时保留工具勾选；新建草稿换了命令后旧工具名不再可信。
    setDraft(previous => (editing ? { ...previous, ...patch } : { ...previous, ...patch, tools: [] }));
  };
  return <div className="sa-ops-section">
    <dl className="sa-ops-facts"><div><dt>安全边界</dt><dd>只连接你显式添加的服务器；stdio 命令限制为 node/npx/python/uvx 等，HTTP 只允许 https 或本机 http，cwd 必须在工作区内</dd></div><div><dt>工具命名</dt><dd>模型看到的是 <code>mcp__服务器__工具</code>，只读权限下不会调用</dd></div></dl>
    <div className="sa-ops-form"><label>名称<input value={draft.name} maxLength={40} placeholder="例如：filesystem" onChange={event => updateConnection({ name: event.target.value })} /></label><label>传输<select value={draft.transport} onChange={event => updateConnection({ transport: event.target.value as 'stdio' | 'http', url: '', headers: '' })}><option value="stdio">stdio（本地进程）</option><option value="http">Streamable HTTP</option></select></label>{draft.transport === 'http' ? <><label className="sa-ops-wide">地址<input value={draft.url} placeholder="https://mcp.example.com/mcp" onChange={event => updateConnection({ url: event.target.value })} /></label><label className="sa-ops-wide">请求头（每行 <code>Key: Value</code>；编辑时留空沿用已保存值）<textarea value={draft.headers} rows={2} placeholder={'Authorization: Bearer …\nX-Api-Key: …'} onChange={event => updateConnection({ headers: event.target.value })} /></label></> : <><label>命令<input value={draft.command} onChange={event => updateConnection({ command: event.target.value })} /></label><label className="sa-ops-wide">参数（空格分隔）<input value={draft.args} placeholder="-y @modelcontextprotocol/server-filesystem D:\shared" onChange={event => updateConnection({ args: event.target.value })} /></label><label className="sa-ops-wide">环境变量（KEY=VAL 空格分隔）<input value={draft.env} placeholder="TOKEN=..." onChange={event => updateConnection({ env: event.target.value })} /></label></>}<label className="sa-ops-wide">网络白名单（每行一个 host 或 .example.com）<textarea value={draft.networkAllowlist} rows={2} placeholder={'api.example.com\n.example.com'} onChange={event => setDraft(previous => ({ ...previous, networkAllowlist: event.target.value }))} /></label><label className="sa-ops-wide">工具范围<select value={draft.toolsMode} onChange={event => { const toolsMode = event.target.value as 'all' | 'list' | 'none'; setDraft(previous => ({ ...previous, toolsMode, tools: toolsMode === 'list' && !previous.tools.length ? availableTools : previous.tools })); }}><option value="all">允许全部工具</option><option value="list">仅白名单</option><option value="none">禁用（不暴露任何工具）</option></select></label><label className="sa-ops-wide">调用确认<select value={draft.approval} onChange={event => setDraft(previous => ({ ...previous, approval: event.target.value as 'never' | 'always' }))}><option value="never">不逐次确认</option><option value="always">每次调用前确认</option></select></label></div>
    <p className="sa-inline-note">{draft.toolsMode === 'all' ? '允许该服务器发现的所有工具，包括以后新增的。' : draft.toolsMode === 'list' ? '只允许勾选的工具；未勾选的工具不会注册。' : '保存后不向模型暴露该服务器的任何工具，服务器仍可保留配置。'}</p>
    <p className="sa-inline-note">网络白名单只在设置了 LAGENT_MCP_NETWORK_ALLOWLIST=1 时生效，默认关闭；空白名单表示默认拒绝外部主机。stdio 通过代理环境变量与参数里的明文 URL 做尽力检查，子进程仍可能绕过；HTTP 在连接前校验目标主机。</p>
    {draft.toolsMode === 'list' && <div className="sa-inline-note">
      <p>{availableTools.length ? `测试发现 ${availableTools.length} 个工具，勾选允许模型调用的工具。` : '先测试连接查看可用工具；未出现在列表里的工具不会被放行。'}</p>
      {availableTools.length > 0 && <div className="sa-ops-actions"><button type="button" className="sa-link" onClick={() => setDraft(previous => ({ ...previous, tools: [...availableTools] }))}>全选</button><button type="button" className="sa-link" onClick={() => setDraft(previous => ({ ...previous, tools: [] }))}>清空</button></div>}
      {availableTools.map(name => <label key={name} style={{ display: 'block' }}><input type="checkbox" checked={draft.tools.includes(name)} onChange={event => setDraft(previous => ({ ...previous, tools: event.target.checked ? [...previous.tools, name] : previous.tools.filter(item => item !== name) }))} /> <code>{name}</code></label>)}
    </div>}
    <div className="sa-ops-actions"><button type="button" className="sa-button" disabled={busy === 'test' || !draft.name.trim()} onClick={() => void attempt(notify, async () => { setBusy('test'); const config = input(); const testConfig = connectionOf(config); const signature = mcpSignatureOf(testConfig); try { const result = await api.testWorkMcpServer(testConfig); const failed = (result.servers || []).find(server => !server.ok); const names = Array.isArray(result.toolNames) ? result.toolNames : []; if (result.ok) { setTestOk(true); setTestedSignature(signature); setAvailableTools(names); setDraft(previous => ({ ...previous, tools: editing ? previous.tools : names })); } else { setTestOk(false); setTestedSignature(''); setAvailableTools([]); } setTestResultSignature(signature); setTestResult(result.ok ? names.length ? `连接成功，发现 ${names.length} 个工具：${names.join('、')}` : '连接成功，但没有发现工具；保存后工具注册表不会显示该服务器的工具。' : failed?.error || result.error || '连接失败'); return result; } catch (cause) { setTestOk(false); setTestedSignature(''); setAvailableTools([]); setTestResultSignature(signature); setTestResult((cause as Error).message || '连接失败'); throw cause; } finally { setBusy(''); } })}>{busy === 'test' ? '测试中…' : '测试连接'}</button><button type="button" className="sa-button sa-primary" disabled={busy === 'save' || !draft.name.trim() || (!editing && !testSatisfied)} onClick={() => void attempt(notify, async () => { setBusy('save'); await api.addWorkMcpServer({ ...input(), ...(draft.confirmChange ? { confirmChange: true } : {}) }); setDraft({ ...draft, name: '', transport: 'stdio', url: '', headers: '', networkAllowlist: '', toolsMode: 'all', tools: [], confirmChange: false }); setAvailableTools([]); setTestResult(''); setTestResultSignature(''); setTestedSignature(''); setTestOk(false); notify('MCP 服务器已保存。'); await load(); }).finally(() => setBusy(''))}>保存服务器</button></div>
    {!editing && !testSatisfied && <p className="sa-inline-note">请先测试连接；修改命令、参数或环境变量后需要重新测试。</p>}
    {editing && <div className="sa-inline-note">
      <p>将更新已保存的服务器（来源：{sourceLabel(editing)}）。</p>
      <p>原连接：{editing.transport === 'http' ? `HTTP ${editing.url}` : `${editing.command} ${editing.args.join(' ')}`}</p>
      <p>新连接：{draft.transport === 'http' ? `HTTP ${draft.url || '（未填写地址）'}` : `${draft.command} ${draft.args || '（无参数）'}`}</p>
      <p>工具范围：{editing.toolsMode === 'all' ? '允许全部' : editing.toolsMode === 'none' ? '禁用' : editing.tools.join('、') || '白名单为空'} → {draft.toolsMode === 'all' ? '允许全部' : draft.toolsMode === 'none' ? '禁用' : draft.tools.join('、') || '白名单为空'}</p>
      <p>网络白名单：{(editing.networkAllowlist || []).join('、') || '未配置'} → {draft.networkAllowlist.split(/\s|,|\n/).map(item => item.trim()).filter(Boolean).join('、') || '未配置'}</p>
      <label><input type="checkbox" checked={draft.confirmChange} onChange={event => setDraft({ ...draft, confirmChange: event.target.checked })} /> 我确认修改连接方式、命令/地址、请求头、环境变量、网络白名单与工具范围</label>
    </div>}
    {testResult && testResultSignature === currentSignature && <p className="sa-inline-note">{testResult}</p>}
    {resourcePanel && <div className="sa-ops-section" style={{ border: '1px solid var(--sa-line)', borderRadius: 10, padding: 10 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'space-between' }}>
        <strong>{resourcePanel.serverName} · 资源</strong>
        <button type="button" className="sa-link" onClick={() => { setResourcePanel(null); setResourceRead(null); }}>关闭</button>
      </div>
      {resourcePanel.loading && <p className="sa-inline-note">正在连接并读取资源列表…</p>}
      {resourcePanel.error && <p className="sa-inline-note">{resourcePanel.error}</p>}
      {!resourcePanel.loading && !resourcePanel.error && resourcePanel.items.length === 0 && <p className="sa-inline-note">该服务器没有暴露 resources，或未声明 resources 能力。</p>}
      {resourcePanel.items.length > 0 && <div className="sa-ops-list">{resourcePanel.items.map(item => <div className="sa-ops-row" key={item.uri}>
        <div><strong>{item.name || item.uri}</strong><span>{item.uri}{item.mimeType ? ` · ${item.mimeType}` : ''}{item.description ? ` · ${item.description}` : ''}</span></div>
        <button type="button" className="sa-link" disabled={Boolean(resourceReadBusy)} onClick={() => void readResource(item.uri)}>{resourceReadBusy === item.uri ? '读取中…' : '读取'}</button>
      </div>)}</div>}
      {resourceRead && <div style={{ marginTop: 8 }}>
        <p className="sa-inline-note">读取结果：{resourceRead.uri}</p>
        <pre className="sa-ops-code" style={{ maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap' }}>{resourceRead.contents.map(item => item.text ?? `[二进制内容已省略${item.bytes ? ` · ${item.bytes} 字节` : ''}]`).join('\n\n') || '（空资源）'}</pre>
      </div>}
    </div>}
    <AsyncRegion loading={loading} error={loadError} empty={!servers.length} loadingText="正在读取 MCP 服务器…" emptyText="还没有配置 MCP 客户端服务器。" onRetry={() => void load()}>
      <div className="sa-ops-list">{servers.map(server => <div className="sa-ops-row" key={server.id}><div><strong>{server.name}</strong><span>{server.transport === 'http' ? `HTTP ${server.url}` : `${server.command} ${server.args.join(' ')}`} · 来源：{sourceLabel(server)} · {server.enabled ? '已启用' : '已停用'} · {modeLabel(server)}{server.approval === 'always' ? ' · 每次调用确认' : ''}{server.networkAllowlist?.length ? ` · 网络白名单：${server.networkAllowlist.join('、')}` : ''}{server.envKeys.length ? ` · 环境变量：${server.envKeys.join('、')}` : ''}{server.headerKeys?.length ? ` · 请求头：${server.headerKeys.join('、')}` : ''}</span></div><div className="sa-ops-actions"><button type="button" className="sa-link" disabled={!server.enabled} onClick={() => void openResources(server)}>资源</button><button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { await api.removeWorkMcpServer(server.id); await load(); })}>删除</button></div></div>)}</div>
    </AsyncRegion>
  </div>;
}

function ImPanel({ notify }: { notify: Notify }) {
  const [config, setConfig] = useState<WorkImConfig | null>(null);
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [draft, setDraft] = useState({ name: '', kind: 'slack' as WorkImChannel['kind'], webhookUrl: '', events: ['ticket'], baseUrl: '' });
  const load = async () => {
    setLoading(true);
    setLoadError('');
    try { setConfig(await api.workImConfig()); }
    catch (cause) { setLoadError((cause as Error).message || '读取通知配置失败'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  return <div className="sa-ops-section">
    <dl className="sa-ops-facts"><div><dt>审批链接</dt><dd>HMAC 签名、24 小时有效、只能使用一次；链接打开后还要再点一次确认</dd></div><div><dt>隐私</dt><dd>Webhook 地址只保存不回显；接口只返回域名</dd></div></dl>
    <div className="sa-ops-form"><label>渠道名<input value={draft.name} maxLength={40} placeholder="例如：研发群" onChange={event => setDraft({ ...draft, name: event.target.value })} /></label><label>类型<select value={draft.kind} onChange={event => setDraft({ ...draft, kind: event.target.value as WorkImChannel['kind'] })}>{(config?.kinds || ['slack', 'teams', 'feishu', 'wecom', 'dingtalk', 'generic']).map(kind => <option key={kind} value={kind}>{kind}</option>)}</select></label><label className="sa-ops-wide">Webhook（HTTPS）<input value={draft.webhookUrl} placeholder="https://hooks.example.com/..." onChange={event => setDraft({ ...draft, webhookUrl: event.target.value })} /></label><label className="sa-ops-wide">外部访问地址（用于生成审批链接，可留空）<input value={draft.baseUrl} placeholder="https://your-lagent.example" onChange={event => setDraft({ ...draft, baseUrl: event.target.value })} /></label><label className="sa-ops-wide">通知事件<select multiple value={draft.events} onChange={event => setDraft({ ...draft, events: [...event.target.selectedOptions].map(option => option.value) })}><option value="ticket">工单待确认 / 失败</option><option value="usage-alert">用量告警</option></select></label></div>
    <div className="sa-ops-actions"><button type="button" className="sa-button sa-primary" disabled={busy === 'save' || !draft.name.trim() || !draft.webhookUrl.trim()} onClick={() => void attempt(notify, async () => { setBusy('save'); await api.saveWorkImChannel({ name: draft.name.trim(), kind: draft.kind, webhookUrl: draft.webhookUrl.trim(), events: draft.events, baseUrl: draft.baseUrl.trim() || undefined }); setDraft({ ...draft, name: '', webhookUrl: '' }); notify('通知渠道已保存。'); await load(); }).finally(() => setBusy(''))}>保存渠道</button></div>
    <AsyncRegion loading={loading} error={loadError} empty={!config?.channels.length} loadingText="正在读取通知配置…" emptyText="还没有通知渠道。" onRetry={() => void load()}>
      <div className="sa-ops-list">{(config?.channels || []).map(channel => <div className="sa-ops-row" key={channel.id}><div><strong>{channel.name}</strong><span>{channel.kind} · {channel.webhookHost} · {channel.events.join('、')} · {channel.enabled ? '已启用' : '已停用'}</span></div><div className="sa-ops-row-actions"><button type="button" className="sa-link" disabled={busy === channel.id} onClick={() => void attempt(notify, async () => { setBusy(channel.id); await api.testWorkImChannel(channel.id); notify('测试通知已发送。'); }).finally(() => setBusy(''))}>发送测试</button><button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { await api.deleteWorkImChannel(channel.id); await load(); })}>删除</button></div></div>)}</div>
    </AsyncRegion>
  </div>;
}

function RoomsPanel({ projectId, projects, notify }: { projectId: string; projects: WorkProject[]; notify: Notify }) {
  const [rooms, setRooms] = useState<WorkTeamRoom[]>([]);
  const [active, setActive] = useState<WorkTeamRoom | null>(null);
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [title, setTitle] = useState('');
  const [planId, setPlanId] = useState('');
  const [message, setMessage] = useState('');
  const load = async () => {
    if (!projectId) return;
    setLoading(true);
    setLoadError('');
    try { setRooms((await api.workTeamRooms(projectId)).rooms); }
    catch (cause) { setLoadError((cause as Error).message || '读取团队房间失败'); }
    finally { setLoading(false); }
  };
  useEffect(() => { setActive(null); void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [projectId]);
  if (!projectId) return <p className="sa-empty">先导入一个项目。</p>;
  return <div className="sa-ops-section">
    <dl className="sa-ops-facts"><div><dt>用途</dt><dd>把一条计划里的步骤、工单状态、报告、消息、认领和决定放在同一个现场</dd></div><div><dt>执行</dt><dd>房间只做聚合，真正执行仍复用计划与工单</dd></div></dl>
    <div className="sa-ops-form"><label>房间标题<input value={title} maxLength={100} placeholder="例如：发布前联调" onChange={event => setTitle(event.target.value)} /></label><label>关联计划 id（可选）<input value={planId} placeholder="从「运行」页复制的计划 id" onChange={event => setPlanId(event.target.value)} /></label></div>
    <div className="sa-ops-actions"><button type="button" className="sa-button sa-primary" disabled={busy === 'create' || (!title.trim() && !planId.trim())} onClick={() => void attempt(notify, async () => { setBusy('create'); const result = await api.workCreateTeamRoom(projectId, { title: title.trim() || undefined, planId: planId.trim() || undefined }); setTitle(''); setPlanId(''); setActive(result.room); notify('团队房间已创建。'); await load(); }).finally(() => setBusy(''))}>创建房间</button></div>
    <AsyncRegion loading={loading} error={loadError} empty={!rooms.length} loadingText="正在读取团队房间…" emptyText="还没有团队房间。用上面的表单创建一个。" onRetry={() => void load()}>
      <div className="sa-ops-list">{rooms.map(room => <button type="button" className={`sa-ops-row sa-ops-row-button${active?.id === room.id ? ' is-on' : ''}`} key={room.id} onClick={() => void attempt(notify, async () => { const result = await api.workTeamRoom(room.id); setActive(result.room); }).then(() => {})}><div><strong>{room.title}</strong><span>{projectName(projects, room.projectId)} · {room.members.join('、') || '无成员'} · {statusNames[room.status] || room.status} · {room.messages.length} 条消息</span></div></button>)}</div>
    </AsyncRegion>
    {active && <div className="sa-room">
      <div className="sa-section-head"><h3>{active.title}</h3><div className="sa-ops-row-actions"><button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { const result = await api.workTeamRoom(active.id); setActive(result.room); })}>刷新</button><button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { await api.workDeleteTeamRoom(active.id); setActive(null); await load(); })}>删除</button></div></div>
      <p className="sa-inline-note">{active.goal || '没有填写目标'} · 负责人 {active.lead || '未指定'}</p>
      <div className="sa-room-steps">{active.steps.map(step => <div key={step.ticketId} className="sa-room-step"><span>{step.index + 1}</span><div><strong>{step.title}</strong><em>{step.executorId} · {statusNames[step.status] || step.status}{step.attention ? ` · ${step.attention}` : ''}{step.claimedBy ? ` · 认领：${step.claimedBy}` : ''}</em></div>{!step.claimedBy && <button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { const result = await api.workClaimTeamRoomTicket(active.id, { ticketId: step.ticketId, member: '我' }); setActive(result.room); })}>认领</button>}</div>)}</div>
      <div className="sa-room-messages">{active.messages.slice(-30).map(item => <p key={item.id}><time>{new Date(item.at).toLocaleTimeString()}</time><strong>{item.agent || item.kind}</strong><span>{item.text}</span></p>)}</div>
      <div className="sa-ops-actions"><input value={message} placeholder="给房间留一条消息" onChange={event => setMessage(event.target.value)} /><button type="button" className="sa-button" disabled={!message.trim()} onClick={() => void attempt(notify, async () => { const result = await api.workPostTeamRoomMessage(active.id, { text: message.trim(), agent: '我' }); setMessage(''); setActive(result.room); })}>发送</button></div>
      {active.decisions.length > 0 && <div className="sa-ops-list"><h4>决定日志</h4>{active.decisions.slice(-8).map(item => <div className="sa-ops-row" key={item.id}><div><strong>{item.by}</strong><span>{item.decision}</span></div></div>)}</div>}
    </div>}
  </div>;
}

function LivePanel({ windows, notify }: { windows: { handle: number; process: string; title: string }[]; notify: Notify }) {
  const [session, setSession] = useState<WorkLiveSession | null>(null);
  const [frame, setFrame] = useState('');
  const [busy, setBusy] = useState('');
  const [handle, setHandle] = useState(windows[0]?.handle || 0);
  useEffect(() => { if (!handle && windows[0]) setHandle(windows[0].handle); }, [windows, handle]);
  useEffect(() => {
    if (!session || session.status !== 'live') return;
    let alive = true;
    const pull = async () => {
      try {
        const result = await api.workLiveFrame(session.id);
        if (alive) setFrame(result.frame.image);
      } catch {
        // 暂停/接管或敏感标题触发后，同步会话状态并清掉最后一帧，避免界面继续显示旧画面。
        try {
          const current = await api.workLiveSession(session.id);
          if (!alive) return;
          setSession(current.session);
          if (current.session.status !== 'live') setFrame('');
        } catch { /* 会话已删除或网络中断，下一轮再试。 */ }
      }
    };
    void pull();
    const timer = setInterval(pull, 1000);
    return () => { alive = false; clearInterval(timer); };
  }, [session?.id, session?.status]);
  const selected = windows.find(item => item.handle === handle);
  return <div className="sa-ops-section">
    <dl className="sa-ops-facts"><div><dt>隐私门</dt><dd>窗口标题出现支付、密码、验证码、身份证等词时立即暂停并清空画面</dd></div><div><dt>接管</dt><dd>点「我接管」立即停止截图；画面只留在内存，不落盘</dd></div></dl>
    <div className="sa-ops-form"><label>窗口<select value={handle} onChange={event => setHandle(Number(event.target.value))}>{windows.length ? windows.map(window => <option key={window.handle} value={window.handle}>{window.title || window.process} · {window.process} · {window.handle}</option>) : <option value={0}>没有可用窗口</option>}</select></label></div>
    <div className="sa-ops-actions"><button type="button" className="sa-button sa-primary" disabled={busy === 'start' || !handle} onClick={() => void attempt(notify, async () => { setBusy('start'); const result = await api.startWorkLive({ handle, process: selected?.process, title: selected?.title }); setSession(result.session); setFrame(''); return result; }).finally(() => setBusy(''))}>开始观察</button></div>
    {!windows.length && <p className="sa-inline-note">没有检测到白名单窗口，请先在「团队」页刷新窗口列表。</p>}
    {session && <div className="sa-live">
      <div className="sa-section-head"><h3>{session.title || session.process} · {statusNames[session.status] || session.status}</h3><div className="sa-ops-row-actions">
        {session.status === 'live' && <button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { const result = await api.pauseWorkLive(session.id); setSession(result.session); })}>暂停</button>}
        {session.status === 'paused' && <button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { const result = await api.resumeWorkLive(session.id); setSession(result.session); })}>继续</button>}
        <button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { const result = await api.takeoverWorkLive(session.id); setSession(result.session); setFrame(''); notify('已接管，截图停止。'); })}>我接管</button>
        <button type="button" className="sa-link" onClick={() => void attempt(notify, async () => { await api.stopWorkLive(session.id); setSession(null); setFrame(''); })}>停止</button>
      </div></div>
      <p className="sa-inline-note">{session.pausedReason === 'sensitive-title' ? '标题包含敏感信息，采集已暂停。切换到普通页面后点「继续」。' : session.lastError || `每 ${session.intervalMs / 1000} 秒一帧 · 已采集 ${session.frames} 帧`}</p>
      {frame ? <img className="sa-live-frame" src={frame} alt="窗口实时画面" /> : <div className="sa-live-placeholder"><Square size={20} />{session.status === 'paused' ? '画面已暂停' : session.status === 'takeover' ? '已接管，不再显示远程画面' : '等待首帧…'}</div>}
    </div>}
  </div>;
}

