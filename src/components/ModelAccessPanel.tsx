import { useCallback, useEffect, useMemo, useState } from 'react';
import { AppWindow, KeyRound, RefreshCw, Terminal } from 'lucide-react';
import { api } from '../api';
import type { WorkModelGatewayState } from '../api';
import { EXECUTOR_LABELS as executorNames } from '../executor-label';
import { PageHeader, StatusPill, type PillTone } from '../ui';
import { agentIconSrc, providerIconSrc } from './agents/agent-icons';

type LedgerSyncResult = Awaited<ReturnType<typeof api.workLedgerGitSync>>;
type AgentRow = { id: string; name?: string; kind?: string; status?: string; capabilities?: string[] };
type ProviderRow = { id: string; name: string; executorId?: string | null; kind?: string; command: string | null; installed: boolean; running?: boolean; version: string | null; status: string; message: string };
type AgentEntry = { id: string; name: string; kind: string; status: string; installed: boolean; provider: ProviderRow | null; executorId: string };

const PROTOCOL_LABEL: Record<string, string> = { 'chat-completions': 'OpenAI 兼容', anthropic: 'Anthropic', responses: 'Responses' };
const numberText = (value: number) => new Intl.NumberFormat('zh-CN').format(Number(value) || 0);
const timeText = (value: string) => {
  const stamp = Date.parse(value);
  if (!Number.isFinite(stamp)) return '–';
  return new Date(stamp).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
};
const statusLabel = (entry: AgentEntry) => entry.installed ? '可用' : entry.status === 'needs_setup' ? '待配置' : '未安装';
const statusTone = (entry: AgentEntry): PillTone => entry.installed ? 'success' : entry.status === 'needs_setup' ? 'warning' : 'neutral';
const kindText = (entry: AgentEntry) => entry.id === 'model' ? '内置' : entry.provider?.kind === 'desktop' ? '桌面版' : 'CLI';

export function ModelAccessPanel({
  notify, agents = [], providers = [], providersLoading = false, externalExecutorsEnabled = true,
  enabledExecutors = [], executorBusy = '', cliModels = {}, lagentProfile = '',
  onSetAgentModel, onSetExecutorEnabled, onRescan, onOpenModelSettings,
}: {
  notify: (text: string, error?: boolean) => void;
  agents?: AgentRow[];
  providers?: ProviderRow[];
  providersLoading?: boolean;
  externalExecutorsEnabled?: boolean;
  enabledExecutors?: string[];
  executorBusy?: string;
  cliModels?: Record<string, string>;
  lagentProfile?: string;
  onSetAgentModel?: (id: string, value: string) => void;
  onSetExecutorEnabled?: (id: string, enabled: boolean) => void;
  onRescan?: () => void;
  onOpenModelSettings?: () => void;
}) {
  const [gateway, setGateway] = useState<WorkModelGatewayState | null>(null);
  const [hub, setHub] = useState<Awaited<ReturnType<typeof api.modelHub>> | null>(null);
  const [hubError, setHubError] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [ledgerEnabled, setLedgerEnabled] = useState(false);
  const [repo, setRepo] = useState('');
  const [syncResult, setSyncResult] = useState<LedgerSyncResult | null>(null);
  const [busy, setBusy] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const next = await api.workModelGateway();
      setGateway(next);
      setError('');
    } catch (cause) { setError((cause as Error).message); }
    try {
      const next = await api.modelHub();
      setHub(next);
      setHubError('');
    } catch (cause) { setHubError((cause as Error).message || '读取模型中心失败'); }
    try {
      const ledger = await api.workLedgerGit();
      setLedgerEnabled(Boolean(ledger.enabled));
    } catch { setLedgerEnabled(false); }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (key: string, task: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try { await task(); }
    catch (cause) { notify((cause as Error).message, true); }
    finally { setBusy(''); }
  };

  const rotateToken = () => run('token', async () => {
    if (gateway?.token && typeof window !== 'undefined' && !window.confirm('重置后旧密钥立即失效，需要把新密钥重新填到各客户端，继续吗？')) return;
    const next = await api.workModelGatewayToken();
    setGateway(next);
    setShowToken(true);
    notify(gateway?.token ? '已生成新的网关密钥，旧密钥已失效' : '已生成网关密钥');
  });

  const copy = async (text: string, label: string) => {
    if (!text) return;
    try { await navigator.clipboard?.writeText(text); notify(`已复制${label}`); }
    catch { notify('复制失败，请手动选中复制', true); }
  };

  const ledgerAction = (kind: 'inspect' | 'sync') => run(`ledger:${kind}`, async () => {
    if (!repo.trim()) { notify('请填写你自管的 Git 仓库绝对路径', true); return; }
    if (kind === 'inspect') {
      const result = await api.workLedgerGitInspect(repo.trim());
      setSyncResult(null);
      notify(`仓库有效，账本文件${result.hasFile ? '已存在' : '尚未生成'}，共 ${result.rowCount} 条用量记录`);
      return;
    }
    const result = await api.workLedgerGitSync({ repo: repo.trim(), commit: true, push: false });
    setSyncResult(result);
    notify(result.committed ? `已提交到你的仓库${result.commitHash ? `（${result.commitHash.slice(0, 8)}）` : ''}` : '账本已写入并暂存，没有新的提交');
  });

  const entries = useMemo<AgentEntry[]>(() => {
    const map = new Map<string, AgentEntry>();
    for (const agent of agents) {
      if (!agent.id || (agent.kind && !['model', 'cli', 'desktop'].includes(agent.kind))) continue;
      map.set(agent.id, {
        id: agent.id, name: executorNames[agent.id] || agent.name || agent.id, kind: agent.kind || '',
        status: agent.status || 'unavailable', installed: agent.status === 'available', provider: null, executorId: agent.id
      });
    }
    for (const provider of providers) {
      const id = provider.executorId || provider.id;
      if (!id || (provider.kind && !['cli', 'desktop'].includes(provider.kind))) continue;
      const previous = map.get(id);
      map.set(id, {
        id, name: previous?.name || provider.name || id, kind: provider.kind || previous?.kind || '',
        status: provider.installed ? provider.status : previous?.installed ? previous.status : 'needs_setup',
        installed: Boolean(provider.installed || previous?.installed), provider, executorId: provider.executorId || id
      });
    }
    return [...map.values()].sort((left, right) => Number(right.installed) - Number(left.installed) || left.name.localeCompare(right.name, 'zh-CN'));
  }, [agents, providers]);

  const modelProfiles = useMemo(() => {
    const gatewayProfiles = gateway?.profiles || [];
    const fromHub = (hub?.profiles || []).map(profile => {
      const matched = gatewayProfiles.find(item => item.id === profile.id);
      return { ...profile, provider: matched?.provider as string | undefined, host: matched?.host as string | undefined, protocol: matched?.protocol as string | undefined, isDefault: matched?.isDefault === true };
    });
    if (fromHub.length) return fromHub;
    return gatewayProfiles.map(profile => ({ id: profile.id, name: profile.name, model: profile.model, credentialId: undefined as string | undefined, unavailable: profile.unavailable, provider: profile.provider, host: profile.host, protocol: profile.protocol, isDefault: profile.isDefault }));
  }, [hub, gateway]);
  const credentials = hub?.credentials || [];
  const cliModelNames = useMemo(() => [...new Set(modelProfiles.map(profile => profile.model).filter(Boolean))], [modelProfiles]);
  const defaultProfileName = modelProfiles.find(profile => profile.id === hub?.workflow?.defaultProfileId)?.name || '';

  const usableProfiles = useMemo(() => (gateway?.profiles || []).filter(profile => !profile.unavailable && profile.protocol), [gateway]);
  const snippets = useMemo(() => {
    if (!gateway?.token) return [];
    const anthropic = usableProfiles.find(profile => profile.protocol === 'anthropic');
    const chat = usableProfiles.find(profile => profile.protocol === 'chat-completions');
    const responses = usableProfiles.find(profile => profile.protocol === 'responses');
    const list: { id: string; label: string; hint: string; snippet: string }[] = [];
    if (anthropic) {
      list.push({
        id: 'claude', label: 'Claude Code（Anthropic）', hint: `设置以下环境变量后启动 claude；模型名对应配置档「${anthropic.name}」的 ${anthropic.model}。`,
        snippet: [
          `export ANTHROPIC_BASE_URL="${origin}${gateway.anthropicBase}"`,
          `export ANTHROPIC_AUTH_TOKEN="${gateway.token}"`,
          `export ANTHROPIC_MODEL="${anthropic.model}"`
        ].join('\n')
      });
    }
    if (chat) {
      list.push({
        id: 'openai', label: 'Codex / OpenAI 兼容客户端', hint: `Base URL 填网关的 /v1；模型名写 ${chat.model}，其它名字会按默认配置档转发。`,
        snippet: [
          `export OPENAI_BASE_URL="${origin}${gateway.endpoint}"`,
          `export OPENAI_API_KEY="${gateway.token}"`
        ].join('\n')
      });
    }
    if (responses) {
      list.push({
        id: 'responses', label: 'Responses 接口测试', hint: '把 /v1 作为对端地址，模型名对应 Responses 配置档。',
        snippet: [
          `curl "${origin}${gateway.endpoint}/responses" \\`,
          `  -H "Authorization: Bearer ${gateway.token}" \\`,
          `  -H "Content-Type: application/json" \\`,
          `  -d '{"model":"${responses.model}","input":"你好"}'`
        ].join('\n')
      });
    }
    return list;
  }, [gateway, usableProfiles, origin]);

  const renderModelSelect = (entry: AgentEntry) => {
    if (!onSetAgentModel) return null;
    if (!modelProfiles.length) return <span className="sa-ma-muted">未配置模型</span>;
    if (entry.id === 'model') {
      return <select className="sa-ma-select" aria-label={`${entry.name} 使用的模型`} value={lagentProfile} onChange={event => onSetAgentModel(entry.id, event.target.value)}>
        <option value="">默认模型{defaultProfileName ? ` · ${defaultProfileName}` : ''}</option>
        {modelProfiles.map(profile => <option key={profile.id} value={profile.id}>{profile.name === profile.model ? profile.name : `${profile.name} · ${profile.model}`}</option>)}
      </select>;
    }
    const current = cliModels[entry.id] || '';
    const options = current && !cliModelNames.includes(current) ? [...cliModelNames, current] : cliModelNames;
    return <select className="sa-ma-select" aria-label={`${entry.name} 使用的模型`} value={current} onChange={event => onSetAgentModel(entry.id, event.target.value)}>
      <option value="">默认（CLI 自带）</option>
      {options.map(name => <option key={name} value={name}>{name}</option>)}
    </select>;
  };

  const renderAgent = (entry: AgentEntry) => {
    const icon = agentIconSrc(entry.id, entry.provider?.id, entry.provider?.executorId);
    const executorId = entry.executorId || entry.id;
    const enabled = enabledExecutors.includes(executorId);
    const switchable = entry.installed && Boolean(onSetExecutorEnabled);
    const message = entry.provider?.message?.replace(/^未找到命令[^；;]*[；;]\s*/, '') || '';
    return <li className={`sa-agent-row sa-ma-agent-row${enabled ? ' is-on' : ''}${entry.installed ? '' : ' is-off'}`} key={entry.id}>
      <span className="sa-agent-glyph">
        {icon ? <img className="sa-brand-img" src={icon} alt="" aria-hidden="true" /> : entry.provider?.kind === 'desktop' ? <AppWindow size={18} /> : <Terminal size={18} />}
        <i className="sa-agent-term" aria-hidden="true">&gt;_</i>
      </span>
      <div className="sa-agent-main">
        <div className="sa-agent-line">
          <strong>{entry.name}</strong>
          <span className="sa-agent-kind">{kindText(entry)}</span>
          {entry.provider?.version ? <span className="sa-agent-ver">{entry.provider.version}</span> : null}
          <StatusPill tone={statusTone(entry)}>{statusLabel(entry)}</StatusPill>
          {entry.provider?.running ? <span className="sa-agent-tag">运行中</span> : null}
        </div>
        {entry.provider?.command ? <p className="sa-agent-path" title={entry.provider.command}>{entry.provider.command}</p> : null}
        {!entry.installed && message ? <p className="sa-agent-note-line">{message}</p> : null}
      </div>
      <div className="sa-agent-side">
        {renderModelSelect(entry)}
        {onSetExecutorEnabled && <button type="button" role="switch" aria-checked={enabled} aria-label={`${entry.name} 开关`} className={`sa-switch${enabled ? ' on' : ''}`} disabled={!switchable || executorBusy === executorId} onClick={() => onSetExecutorEnabled(executorId, !enabled)}><span /></button>}
      </div>
    </li>;
  };

  const headerActions = <>
    <button type="button" className="sa-button" onClick={() => void load()}><RefreshCw size={14} className={loading ? 'sa-spin' : undefined} />刷新</button>
    {onOpenModelSettings && <button type="button" className="sa-button sa-primary" onClick={onOpenModelSettings}><KeyRound size={14} />管理模型与凭据</button>}
  </>;

  return <section className="sa-page sa-ma-page">
    <PageHeader
      eyebrow="模型与 Agent"
      title="模型接入"
      description="为本机 Agent 选择默认模型，管理模型供应商与内置网关。"
      actions={headerActions}
    />
    {error && <p className="sa-error-text" role="alert">{error}</p>}

    <section className="sa-card sa-ma-section" aria-label="本机 Agent">
      <div className="sa-ma-head">
        <h2>本机 Agent</h2>
        <span>{entries.length ? `${entries.length} 个检测到` : '未检测到'}</span>
        <div className="sa-ma-head-actions">
          {onRescan && <button type="button" className="sa-button" disabled={providersLoading} onClick={onRescan}><RefreshCw size={14} className={providersLoading ? 'sa-spin' : undefined} />{providersLoading ? '扫描中…' : '重新扫描'}</button>}
        </div>
      </div>
      {!externalExecutorsEnabled && <p className="sa-policy-alert">服务未开启外部执行器总开关：CLI Agent 的开关虽能打开，派任务仍会被拒绝。请设置 <code>LAGENT_ALLOW_EXTERNAL_EXECUTORS=1</code> 后重启服务。</p>}
      {entries.length === 0
        ? <p className="sa-inline-note">{providersLoading ? '正在探测本机 Agent…' : '还没有检测到 Agent。安装 Claude Code、Codex 等 CLI 后点「重新扫描」。'}</p>
        : <ul className="sa-agent-list sa-ma-agent-list">{entries.map(renderAgent)}</ul>}
    </section>

    <section className="sa-card sa-ma-section" aria-label="模型供应商">
      <div className="sa-ma-head">
        <h2>模型供应商</h2>
        <span>{credentials.length ? `${credentials.length} 条凭据 · ${modelProfiles.length} 个配置` : '来自模型中心'}</span>
        {onOpenModelSettings && <div className="sa-ma-head-actions"><button type="button" className="sa-button" onClick={onOpenModelSettings}>管理凭据</button></div>}
      </div>
      {hubError && <p className="sa-inline-note">读取模型供应商失败：{hubError}</p>}
      {credentials.length ? <ul className="sa-ma-provider-list">{credentials.map(credential => {
        const count = modelProfiles.filter(profile => profile.credentialId === credential.id).length;
        const icon = providerIconSrc(credential.provider, credential.baseUrl);
        return <li className="sa-ma-provider-row" key={credential.id}>
          <span className="sa-agent-glyph">{icon ? <img className="sa-brand-img" src={icon} alt="" aria-hidden="true" /> : <KeyRound size={18} />}</span>
          <div className="sa-ma-provider-main">
            <div className="sa-ma-provider-line">
              <strong>{credential.provider || credential.name}</strong>
              {credential.provider && credential.name && credential.name !== credential.provider ? <span className="sa-agent-ver">{credential.name}</span> : null}
              <span className="sa-agent-kind">{PROTOCOL_LABEL[credential.protocol] || credential.protocol || '未绑定'}</span>
            </div>
            <p className="sa-agent-path" title={credential.baseUrl}>{credential.baseUrl || '未填写接口地址'}</p>
            <div className="sa-ma-provider-meta">
              <span><KeyRound size={11} />{credential.hasKey ? `密钥 ${credential.keyHint || '已加密保存'}` : '未保存密钥'}</span>
              <span>{count} 个模型</span>
            </div>
          </div>
          <div className="sa-ma-provider-side"><StatusPill tone={count ? 'success' : 'neutral'}>{count ? '使用中' : '未使用'}</StatusPill></div>
        </li>;
      })}</ul> : <p className="sa-inline-note">{hubError ? '可打开「模型与 API」检查凭据配置。' : hub?.vault?.enabled === false ? '模型凭据库未开启，无法保存供应商密钥。' : '还没有模型供应商凭据。到「模型与 API」添加供应商和密钥。'}</p>}
    </section>

    {modelProfiles.length > 0 && <section className="sa-card sa-ma-section" aria-label="可用模型">
      <div className="sa-ma-head"><h2>可用模型</h2><span>{modelProfiles.length} 个配置档</span></div>
      <ul className="sa-ma-list">{modelProfiles.map(profile => <li key={profile.id}>
        <div className="sa-ma-list-main">
          <strong>{profile.name}</strong>
          <span className="sa-ma-muted"><code>{profile.model}</code>{profile.provider ? ` · ${profile.provider}` : ''}{profile.host ? ` · ${profile.host}` : ''}</span>
        </div>
        <div className="sa-ma-list-tags">
          {profile.isDefault ? <span className="sa-agent-kind">默认</span> : null}
          {profile.protocol ? <span className="sa-agent-kind">{PROTOCOL_LABEL[profile.protocol] || profile.protocol}</span> : null}
          {profile.unavailable ? <StatusPill tone="warning">不可用</StatusPill> : null}
        </div>
      </li>)}</ul>
    </section>}

    {!gateway && loading ? <section className="sa-card sa-ma-section"><p className="sa-inline-note">正在读取内置模型网关…</p></section>
      : gateway && !gateway.enabled ? <section className="sa-card sa-ma-section" aria-label="内置模型网关">
        <div className="sa-ma-head"><h2>内置模型网关</h2><StatusPill tone="neutral">未开启</StatusPill></div>
        <p className="sa-inline-note">在服务端设置 <code>LAGENT_MODEL_ACCESS=1</code> 并重启后可用。Lagent 不会自动修改 <code>~/.claude/settings.json</code> 或 <code>~/.codex/config.toml</code>。</p>
        <div className="sa-ma-actions"><button type="button" className="sa-button" onClick={() => void load()}>重新检查</button></div>
      </section>
      : gateway && gateway.enabled ? <>
        <div className="sa-ma-gateway-grid">
          <section className="sa-card sa-ma-section" aria-label="网关密钥">
            <div className="sa-ma-head"><h2>网关密钥</h2></div>
            {!gateway.token ? <>
              <p className="sa-inline-note">还没有生成网关密钥。生成后填到客户端的 <code>Authorization: Bearer</code> 或 <code>x-api-key</code>。</p>
              <div className="sa-ma-actions"><button type="button" className="sa-button sa-primary" disabled={busy === 'token'} onClick={() => void rotateToken()}>{busy === 'token' ? '生成中…' : '生成网关密钥'}</button></div>
            </> : <>
              <p className="sa-inline-note">填到客户端的 <code>Authorization: Bearer</code> 或 <code>x-api-key</code>；重置后旧密钥立即失效。</p>
              <label className="sa-field"><span>网关密钥（生成于 {timeText(gateway.tokenCreatedAt)}）</span>
                <input readOnly type={showToken ? 'text' : 'password'} value={gateway.token} onFocus={event => event.currentTarget.select()} />
              </label>
              <div className="sa-ma-actions">
                <button type="button" className="sa-button sa-primary" onClick={() => void copy(gateway.token, '网关密钥')}>复制密钥</button>
                <button type="button" className="sa-button" onClick={() => setShowToken(value => !value)}>{showToken ? '隐藏' : '显示'}</button>
                <button type="button" className="sa-button sa-danger" disabled={busy === 'token'} onClick={() => void rotateToken()}>{busy === 'token' ? '重置中…' : '重置密钥'}</button>
              </div>
            </>}
          </section>
          <section className="sa-card sa-ma-section" aria-label="接口地址">
            <div className="sa-ma-head"><h2>接口地址</h2></div>
            <div className="sa-ma-endpoints">
              <div className="sa-ma-endpoint"><span>OpenAI 兼容 / Codex Base URL</span><div className="sa-ma-url"><code>{origin}{gateway.endpoint || '/api/model-gateway/v1'}</code><button type="button" className="sa-button" onClick={() => void copy(`${origin}${gateway.endpoint || '/api/model-gateway/v1'}`, '地址')}>复制</button></div></div>
              <div className="sa-ma-endpoint"><span>Anthropic Base URL（Claude Code）</span><div className="sa-ma-url"><code>{origin}{gateway.anthropicBase || '/api/model-gateway'}</code><button type="button" className="sa-button" onClick={() => void copy(`${origin}${gateway.anthropicBase || '/api/model-gateway'}`, '地址')}>复制</button></div></div>
              <div className="sa-ma-endpoint"><span>模型列表</span><div className="sa-ma-url"><code>{origin}{gateway.endpoint || '/api/model-gateway/v1'}/models</code></div></div>
            </div>
            <p className="sa-inline-note">{gateway.note || '网关复用「模型与 API」中的凭据与配置档，不保存对话正文。'}</p>
          </section>
        </div>

        <section className="sa-card sa-ma-section" aria-label="接入片段">
          <div className="sa-ma-head"><h2>接入片段</h2><span>复制到终端或客户端配置</span></div>
          {!gateway.token ? <p className="sa-inline-note">生成网关密钥后，这里会给出可直接复制的接入片段。</p>
            : snippets.length === 0 ? <p className="sa-inline-note">缺少对应协议的模型配置档。请先用 Anthropic / OpenAI 协议的凭据创建配置档。</p>
              : <div className="sa-ma-snippets">{snippets.map(item => <article key={item.id} className="sa-ma-snippet">
                <header><strong>{item.label}</strong><button type="button" className="sa-button" onClick={() => void copy(item.snippet, '接入片段')}>复制</button></header>
                <p className="sa-inline-note">{item.hint}</p>
                <pre><code>{item.snippet}</code></pre>
              </article>)}</div>}
        </section>

        <section className="sa-card sa-ma-section" aria-label="网关用量">
          <div className="sa-ma-head"><h2>网关用量</h2></div>
          {!gateway.stats?.requests ? <p className="sa-inline-note">还没有通过网关的请求。客户端接入后，这里的请求数和 Token 用量会自动累计。</p> : <>
            <dl className="sa-agents-facts">
              <div><dt>请求</dt><dd className="ui-num">{numberText(gateway.stats.requests)} 次{gateway.stats.failures ? `（失败 ${numberText(gateway.stats.failures)} 次）` : ''}</dd></div>
              <div><dt>Token</dt><dd className="ui-num">输入 {numberText(gateway.stats.inputTokens)} · 输出 {numberText(gateway.stats.outputTokens)}</dd></div>
              <div><dt>合计</dt><dd className="ui-num">{numberText(gateway.stats.totalTokens)} tokens</dd></div>
              {gateway.stats.updatedAt && <div><dt>最近更新</dt><dd>{timeText(gateway.stats.updatedAt)}</dd></div>}
            </dl>
            {Object.entries(gateway.stats.byProfile || {}).length > 0 && <ul className="sa-ma-list">{Object.entries(gateway.stats.byProfile).map(([id, row]) => <li key={id}>
              <div className="sa-ma-list-main"><strong>{row.name}</strong><span className="sa-ma-muted">{row.model}</span></div>
              <span className="sa-ma-muted">{numberText(row.requests)} 次 · 失败 {numberText(row.failures)} · {numberText(row.totalTokens)} tokens</span>
            </li>)}</ul>}
            {gateway.stats.recent.length > 0 && <>
              <h3 className="sa-ma-subtitle">最近请求</h3>
              <ul className="sa-ma-list">{gateway.stats.recent.slice(0, 8).map((item, index) => <li key={`${item.at}-${index}`}>
                <div className="sa-ma-list-main"><strong>{item.profileName}</strong><span className="sa-ma-muted">{item.model} · {item.ok ? (item.stream ? '流式' : '成功') : `失败 HTTP ${item.status}`}{item.error ? ` · ${item.error}` : ''}</span></div>
                <span className="sa-ma-muted ui-num">{timeText(item.at)} · {numberText(item.totalTokens)} tokens · {item.latencyMs}ms</span>
              </li>)}</ul>
            </>}
          </>}
        </section>

        <section className="sa-card sa-ma-section" aria-label="账本 Git 同步">
          <div className="sa-ma-head"><h2>账本 Git 同步（可选）</h2></div>
          {!ledgerEnabled ? <p className="sa-inline-note">未开启：在服务端设置 <code>LAGENT_LEDGER_GIT=1</code> 并重启后可用。Lagent 不会自动发现仓库或 force push。</p> : <>
            <p className="sa-inline-note">只把脱敏后的用量账本写入你显式指定的自管仓库的 <code>lagent-ledger/usage.jsonl</code>，不含提示词或密钥。</p>
            <label className="sa-field"><span>自管 Git 仓库绝对路径</span>
              <input value={repo} onChange={event => setRepo(event.target.value)} placeholder="D:\my-ledger-repo" />
            </label>
            <div className="sa-ma-actions">
              <button type="button" className="sa-button" disabled={busy === 'ledger:inspect'} onClick={() => void ledgerAction('inspect')}>检查仓库</button>
              <button type="button" className="sa-button sa-primary" disabled={busy === 'ledger:sync'} onClick={() => void ledgerAction('sync')}>同步并提交</button>
            </div>
            {syncResult && <p className="sa-inline-note" role="status">{syncResult.changed ? '已写入账本' : '内容无变化'}；{syncResult.committed ? `已提交${syncResult.commitHash ? ` ${syncResult.commitHash.slice(0, 8)}` : ''}` : '未产生新提交'}；{syncResult.pushed ? '已推送' : '未推送到远程'}。</p>}
          </>}
        </section>
      </> : null}
  </section>;
}
