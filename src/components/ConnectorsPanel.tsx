import { useEffect, useState } from 'react';
import { Bot, Github, Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { WorkAgent, WorkBotProfile, WorkGithubConnectorStatus, WorkProject } from '../superagent';
import { AsyncRegion } from './AsyncRegion';

type Notify = (message: string, isError?: boolean) => void;
type RepoRow = { repo: string; projectId: string };

// P1-2：GitHub 连接器与 Bot 身份。默认关闭；保存后才生效，密钥始终只读环境变量。
export function ConnectorsPanel({ notify, agents, projects }: { notify: Notify; agents: WorkAgent[]; projects: WorkProject[] }) {
  const [status, setStatus] = useState<WorkGithubConnectorStatus | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [mention, setMention] = useState('@lagent');
  const [labels, setLabels] = useState('lagent');
  const [replyComments, setReplyComments] = useState(true);
  const [repos, setRepos] = useState<RepoRow[]>([]);

  const agentChoices = agents.length ? agents : [{ id: 'model', name: 'Lagent' } as WorkAgent];
  const [agentId, setAgentId] = useState(agentChoices[0]?.id || 'model');
  const [profile, setProfile] = useState<WorkBotProfile | null>(null);
  const [soul, setSoul] = useState('');
  const [memory, setMemory] = useState('');
  const [profileBusy, setProfileBusy] = useState(false);

  const applyStatus = (next: WorkGithubConnectorStatus) => {
    setStatus(next);
    setEnabled(next.enabled);
    setMention(next.mention);
    setLabels(next.labels.join(', '));
    setReplyComments(next.replyComments);
    setRepos(Object.entries(next.repos).map(([repo, projectId]) => ({ repo, projectId })));
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    void api.workGithubConnector()
      .then(result => { if (!cancelled) applyStatus(result.connector); })
      .catch(error => {
        if (cancelled) return;
        if (error?.code === 'CONNECTOR_DISABLED') setDisabled(true);
        else {
          const message = error instanceof Error ? error.message : '读取 GitHub 连接器失败';
          setLoadError(message);
          notify(message, true);
        }
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // notify 由父组件传入，变化频率低；只在挂载或点「重试」时拉取。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadTick]);

  useEffect(() => {
    let cancelled = false;
    setProfile(null);
    void api.workBotProfile(agentId)
      .then(result => {
        if (cancelled) return;
        setProfile(result.profile);
        setSoul(result.profile.soul || '');
        setMemory(result.profile.memory || '');
      })
      .catch(error => { if (!cancelled) notify(error instanceof Error ? error.message : '读取 Agent 身份失败', true); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId]);

  const saveGithub = async () => {
    const mapping: Record<string, string> = {};
    for (const row of repos) {
      const repo = row.repo.trim().toLowerCase();
      if (!repo && !row.projectId) continue;
      if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(repo)) { notify(`仓库名无效：${row.repo || '（空）'}，应为 owner/repo`, true); return; }
      if (!row.projectId) { notify(`请为 ${repo} 选择项目`, true); return; }
      mapping[repo] = row.projectId;
    }
    setSaving(true);
    try {
      const result = await api.workGithubConnectorSave({
        enabled,
        repos: mapping,
        labels: labels.split(',').map(item => item.trim()).filter(Boolean),
        mention,
        replyComments
      });
      applyStatus(result.connector);
      notify(enabled ? 'GitHub 连接器已启用' : 'GitHub 连接器设置已保存');
    } catch (error) { notify(error instanceof Error ? error.message : '保存 GitHub 连接器失败', true); }
    finally { setSaving(false); }
  };

  const saveProfile = async () => {
    setProfileBusy(true);
    try {
      const result = await api.workBotProfileSave(agentId, { soul, memory });
      setProfile(result.profile);
      notify('Agent 身份已保存，下一次派发时生效');
    } catch (error) { notify(error instanceof Error ? error.message : '保存 Agent 身份失败', true); }
    finally { setProfileBusy(false); }
  };

  if (loading || loadError) return <article className="sa-card"><h2><Github size={16} />GitHub 连接器</h2><AsyncRegion loading={loading} error={loadError} loadingText="正在读取连接器…" onRetry={() => setReloadTick(value => value + 1)}><></></AsyncRegion></article>;

  return <article className="sa-card sa-connector-card">
    <h2><Github size={16} />GitHub 连接器</h2>
    {disabled ? <p className="sa-inline-note">服务端已用 <code>LAGENT_GITHUB_CONNECTOR=0</code> 关闭连接器。去掉该环境变量并重启后即可配置。</p> : <>
      <p>Issue、评审意见和失败的检查会转成工单，完成后回帖摘要。</p>
      <label className="sa-policy-toggle"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)} /><span>启用连接器<em>需配置 <code>LAGENT_GITHUB_WEBHOOK_SECRET</code>；回帖另需 <code>LAGENT_GITHUB_TOKEN</code>。</em></span></label>
      <p className="sa-inline-note">
        {status?.secretConfigured ? 'webhook 密钥已配置' : '未配置 webhook 密钥：启用会被拒绝'}
        {' · '}
        {status?.tokenConfigured ? '回帖令牌已配置' : '未配置回帖令牌：只建单，不回帖'}
        {status ? ` · 已收到 ${status.deliveries} 次投递 · ${status.pendingReplies} 条待回帖` : ''}
      </p>
      <div className="sa-policy-budgets">
        <label>@提及<input value={mention} placeholder="@lagent" onChange={event => setMention(event.target.value)} /></label>
        <label>触发标签<input value={labels} placeholder="lagent, bug" onChange={event => setLabels(event.target.value)} /></label>
      </div>
      <label className="sa-policy-toggle"><input type="checkbox" checked={replyComments} onChange={event => setReplyComments(event.target.checked)} /><span>完成或失败后回帖<em>只发摘要和线程链接，不发执行日志、提示词或密钥。</em></span></label>
      <div className="sa-connector-repos">
        <div className="sa-connector-repos-head"><strong>仓库 → 项目</strong><em>未映射的仓库不建单。</em></div>
        {repos.map((row, index) => <div className="sa-connector-repo-row" key={`${index}-${row.repo}`}>
          <input value={row.repo} placeholder="owner/repo" onChange={event => setRepos(previous => previous.map((item, at) => at === index ? { ...item, repo: event.target.value } : item))} />
          <select value={row.projectId} onChange={event => setRepos(previous => previous.map((item, at) => at === index ? { ...item, projectId: event.target.value } : item))}>
            <option value="">选择项目…</option>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
          <button type="button" className="sa-link" title="移除映射" onClick={() => setRepos(previous => previous.filter((_item, at) => at !== index))}><Trash2 size={14} /></button>
        </div>)}
        {!projects.length && <p className="sa-inline-note">还没有项目。先导入一个文件夹。</p>}
        <button type="button" className="sa-button" disabled={!projects.length} onClick={() => setRepos(previous => [...previous, { repo: '', projectId: projects[0]?.id || '' }])}><Plus size={14} />添加仓库映射</button>
      </div>
      <div className="sa-settings-actions"><button className="sa-button sa-primary" disabled={saving} onClick={() => void saveGithub()}>{saving ? <RefreshCw size={14} className="sa-spin" /> : <Save size={14} />}{saving ? '保存中…' : '保存连接器'}</button></div>
      {status?.lastEvent && <p className="sa-inline-note">最近事件：{status.lastEvent.event} · {status.lastEvent.result}{status.lastEvent.repo ? ` · ${status.lastEvent.repo}` : ''} · {new Date(status.lastEvent.at).toLocaleString('zh-CN')}</p>}
    </>}

    <div className="sa-connector-profile">
      <h3><Bot size={15} />Agent 身份（SOUL / MEMORY）</h3>
      <p>SOUL 与 MEMORY 会注入该执行器的项目任务；每段最多 8KB，疑似密钥会被拒绝保存。</p>
      <label className="sa-connector-profile-agent">执行器<select value={agentId} onChange={event => setAgentId(event.target.value)}>{agentChoices.map(agent => <option key={agent.id} value={agent.id}>{agent.name || agent.id}</option>)}</select></label>
      <label className="sa-connector-profile-field">SOUL<textarea value={soul} rows={5} maxLength={8192} placeholder="例如：你是 Lagent，回答简洁；先读代码再动手。" onChange={event => setSoul(event.target.value)} /></label>
      <label className="sa-connector-profile-field">MEMORY<textarea value={memory} rows={5} maxLength={8192} placeholder="例如：用户偏好简体中文；提交前必须跑测试。" onChange={event => setMemory(event.target.value)} /></label>
      <div className="sa-settings-actions"><button className="sa-button" disabled={profileBusy} onClick={() => void saveProfile()}>{profileBusy ? '保存中…' : '保存身份'}</button>{profile && <span className="sa-inline-note">版本 {profile.version}{profile.updatedAt ? ` · ${new Date(profile.updatedAt).toLocaleString('zh-CN')}` : ''}</span>}</div>
    </div>
  </article>;
}
