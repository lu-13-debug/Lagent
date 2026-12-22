import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import type { WorkModelGatewayState } from '../api';

type LedgerSyncResult = Awaited<ReturnType<typeof api.workLedgerGitSync>>;

const PROTOCOL_LABEL: Record<string, string> = { 'chat-completions': 'OpenAI 兼容', anthropic: 'Anthropic', responses: 'Responses' };
const numberText = (value: number) => new Intl.NumberFormat('zh-CN').format(Number(value) || 0);
const timeText = (value: string) => {
  const stamp = Date.parse(value);
  if (!Number.isFinite(stamp)) return '–';
  return new Date(stamp).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
};

export function ModelAccessPanel({ notify }: { notify: (text: string, error?: boolean) => void }) {
  const [gateway, setGateway] = useState<WorkModelGatewayState | null>(null);
  const [showToken, setShowToken] = useState(false);
  const [ledgerEnabled, setLedgerEnabled] = useState(false);
  const [repo, setRepo] = useState('');
  const [syncResult, setSyncResult] = useState<LedgerSyncResult | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const origin = typeof window === 'undefined' ? '' : window.location.origin;

  const load = useCallback(async () => {
    try {
      const next = await api.workModelGateway();
      setGateway(next);
      setError('');
    } catch (cause) { setError((cause as Error).message); }
    try {
      const ledger = await api.workLedgerGit();
      setLedgerEnabled(Boolean(ledger.enabled));
    } catch { setLedgerEnabled(false); }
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

  const usableProfiles = useMemo(() => (gateway?.profiles || []).filter(profile => !profile.unavailable && profile.protocol), [gateway]);
  const snippets = useMemo(() => {
    if (!gateway?.token) return [];
    const anthropic = usableProfiles.find(profile => profile.protocol === 'anthropic');
    const chat = usableProfiles.find(profile => profile.protocol === 'chat-completions');
    const responses = usableProfiles.find(profile => profile.protocol === 'responses');
    const list: { id: string; label: string; hint: string; snippet: string }[] = [];
    if (anthropic) {
      list.push({
        id: 'claude', label: 'Claude Code（Anthropic）', hint: `终端里设置以下环境变量后启动 claude；模型填配置档「${anthropic.name}」里的 ${anthropic.model}。`,
        snippet: [
          `export ANTHROPIC_BASE_URL="${origin}${gateway.anthropicBase}"`,
          `export ANTHROPIC_AUTH_TOKEN="${gateway.token}"`,
          `export ANTHROPIC_MODEL="${anthropic.model}"`
        ].join('\n')
      });
    }
    if (chat) {
      list.push({
        id: 'openai', label: 'Codex / OpenAI 兼容客户端', hint: `Base URL 指向网关的 /v1；模型名可写 ${chat.model}，写其它名字会按默认配置档转发。`,
        snippet: [
          `export OPENAI_BASE_URL="${origin}${gateway.endpoint}"`,
          `export OPENAI_API_KEY="${gateway.token}"`
        ].join('\n')
      });
    }
    if (responses) {
      list.push({
        id: 'responses', label: 'Responses 接口测试', hint: '也可以把 /v1 作为对端地址，模型名对应 Responses 配置档。',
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

  if (gateway && !gateway.enabled) {
    return <section className="sa-page">
      <header className="sa-page-head"><div><p className="sa-eyebrow">内置模型网关</p><h1>模型接入</h1><p>用 Lagent 里已保存的模型凭据，对外提供 OpenAI / Anthropic 兼容接口。</p></div></header>
      <div className="sa-card">
        <h2>模型接入未开启</h2>
        <p>在服务端设置 <code>LAGENT_MODEL_ACCESS=1</code> 并重启后可用。Lagent 不会自动修改 <code>~/.claude/settings.json</code> 或 <code>~/.codex/config.toml</code>。</p>
        <button type="button" className="sa-button" onClick={() => void load()}>重新检查</button>
      </div>
    </section>;
  }

  const stats = gateway?.stats;
  const profilesByUsage = Object.entries(stats?.byProfile || {});

  return <section className="sa-page">
    <header className="sa-page-head">
      <div><p className="sa-eyebrow">内置模型网关</p><h1>模型接入</h1><p>复用「模型与 API」中的凭据与配置档，对外提供兼容端点；CLI 工具只需填地址和网关密钥，不会改写任何全局配置。</p></div>
      <button type="button" className="sa-button" onClick={() => void load()}>刷新</button>
    </header>
    {error && <p className="sa-error-text" role="alert">{error}</p>}

    <div className="sa-card-grid">
      <div className="sa-card">
        <h2>网关密钥</h2>
        {!gateway?.token ? <>
          <p>还没有生成网关密钥。生成后，把它填到客户端的 <code>Authorization: Bearer</code> 或 <code>x-api-key</code>。</p>
          <button type="button" className="sa-button sa-primary" disabled={busy === 'token'} onClick={() => void rotateToken()}>{busy === 'token' ? '生成中…' : '生成网关密钥'}</button>
        </> : <>
          <p>填到客户端的 <code>Authorization: Bearer</code> 或 <code>x-api-key</code>；重置后旧密钥立即失效。</p>
          <label className="sa-field"><span>网关密钥（生成于 {timeText(gateway.tokenCreatedAt)}）</span>
            <input readOnly type={showToken ? 'text' : 'password'} value={gateway.token} onFocus={event => event.currentTarget.select()} />
          </label>
          <p className="sa-inbox-actions">
            <button type="button" className="sa-button sa-primary" onClick={() => void copy(gateway.token, '网关密钥')}>复制密钥</button>
            <button type="button" className="sa-button" onClick={() => setShowToken(value => !value)}>{showToken ? '隐藏' : '显示'}</button>
            <button type="button" className="sa-button sa-danger" disabled={busy === 'token'} onClick={() => void rotateToken()}>{busy === 'token' ? '重置中…' : '重置密钥'}</button>
          </p>
        </>}
      </div>
      <div className="sa-card">
        <h2>接口地址</h2>
        <dl className="sa-inbox-dl">
          <div><dt>OpenAI 兼容 / Codex Base URL</dt><dd><code>{origin}{gateway?.endpoint || '/api/model-gateway/v1'}</code> <button type="button" className="sa-button" onClick={() => void copy(`${origin}${gateway?.endpoint || '/api/model-gateway/v1'}`, '地址')}>复制</button></dd></div>
          <div><dt>Anthropic Base URL（Claude Code）</dt><dd><code>{origin}{gateway?.anthropicBase || '/api/model-gateway'}</code> <button type="button" className="sa-button" onClick={() => void copy(`${origin}${gateway?.anthropicBase || '/api/model-gateway'}`, '地址')}>复制</button></dd></div>
          <div><dt>模型列表</dt><dd><code>{origin}{gateway?.endpoint || '/api/model-gateway/v1'}/models</code></dd></div>
        </dl>
        <p>{gateway?.note || '网关复用「模型与 API」中的凭据与配置档，不保存对话正文。'}</p>
      </div>
    </div>

    <section className="sa-card" style={{ marginTop: 14 }}>
      <h2>可用模型（来自「模型与 API」配置档）</h2>
      {!gateway?.profiles?.length ? <p>还没有模型配置档。请先到「模型与 API」添加凭据并创建配置档，网关会自动按协议选用。</p> : <>
        <p>请求按协议与模型名匹配配置档，并替换成配置档里的模型；未命中时回落到该协议的默认配置档。</p>
        {gateway.profiles.map(profile => <div key={profile.id} className="sa-inbox-card" style={{ marginTop: 10 }}>
          <div className="sa-inbox-card-head">
            <strong>{profile.name}</strong>
            <span className="sa-inbox-chip">{profile.unavailable ? '不可用' : (PROTOCOL_LABEL[profile.protocol] || profile.protocol || '未绑定')}</span>
          </div>
          <p><code>{profile.model}</code>{profile.provider ? ` · ${profile.provider}` : ''}{profile.host ? ` · ${profile.host}` : ''}{profile.isDefault ? ' · 默认' : ''}{profile.unavailable ? ' · 引用的凭据或 Key 池已删除，请重新关联' : ''}</p>
        </div>)}
      </>}
    </section>

    <section className="sa-card" style={{ marginTop: 14 }}>
      <h2>接入片段</h2>
      {!gateway?.token ? <p>生成网关密钥后，这里会给出可直接复制的接入片段。</p>
        : snippets.length === 0 ? <p>缺少对应协议的模型配置档。请先到「模型与 API」用 Anthropic / OpenAI 协议的凭据创建配置档。</p>
          : snippets.map(item => <div key={item.id} className="sa-inbox-card" style={{ marginTop: 10 }}>
            <div className="sa-inbox-card-head">
              <strong>{item.label}</strong>
              <button type="button" className="sa-button" onClick={() => void copy(item.snippet, '接入片段')}>复制</button>
            </div>
            <p>{item.hint}</p>
            <pre className="sa-mono" style={{ whiteSpace: 'pre-wrap', overflowX: 'auto', margin: 0 }}><code>{item.snippet}</code></pre>
          </div>)}
    </section>

    <section className="sa-card" style={{ marginTop: 14 }}>
      <h2>网关用量</h2>
      {!stats?.requests ? <p>还没有通过网关的请求。客户端接入后，这里的请求数和 Token 用量会自动累计。</p> : <>
        <dl className="sa-inbox-dl">
          <div><dt>请求</dt><dd>{numberText(stats.requests)} 次{stats.failures ? `（失败 ${numberText(stats.failures)} 次）` : ''}</dd></div>
          <div><dt>Token</dt><dd>输入 {numberText(stats.inputTokens)} · 输出 {numberText(stats.outputTokens)} · 合计 {numberText(stats.totalTokens)}</dd></div>
          {stats.updatedAt && <div><dt>最近更新</dt><dd>{timeText(stats.updatedAt)}</dd></div>}
        </dl>
        {profilesByUsage.length > 0 && <div style={{ marginTop: 10 }}>
          {profilesByUsage.map(([id, row]) => <p key={id} style={{ margin: '4px 0' }}><strong>{row.name}</strong>（{row.model}）：{numberText(row.requests)} 次 · 失败 {numberText(row.failures)} · 合计 {numberText(row.totalTokens)} tokens</p>)}
        </div>}
        {stats.recent.length > 0 && <div style={{ marginTop: 10 }}>
          <p>最近请求</p>
          {stats.recent.slice(0, 8).map((item, index) => <p key={`${item.at}-${index}`} className="sa-mono" style={{ margin: '4px 0' }}>
            {timeText(item.at)} · {item.profileName}（{item.model}）· {item.ok ? (item.stream ? '流式' : '成功') : `失败 HTTP ${item.status}`} · {numberText(item.totalTokens)} tokens · {item.latencyMs}ms{item.error ? ` · ${item.error}` : ''}
          </p>)}
        </div>}
      </>}
    </section>

    <section className="sa-card" style={{ marginTop: 14 }}>
      <h2>账本 Git 同步（可选）</h2>
      {!ledgerEnabled ? <p>未开启：在服务端设置 <code>LAGENT_LEDGER_GIT=1</code> 并重启后可用。Lagent 不会自动发现仓库或 force push。</p> : <>
        <p>只把脱敏后的用量账本写入你显式指定的自管仓库的 <code>lagent-ledger/usage.jsonl</code>；不包含提示词或密钥。</p>
        <label className="sa-field"><span>自管 Git 仓库绝对路径</span>
          <input value={repo} onChange={event => setRepo(event.target.value)} placeholder="D:\\my-ledger-repo" />
        </label>
        <p className="sa-inbox-actions">
          <button type="button" className="sa-button" disabled={busy === 'ledger:inspect'} onClick={() => void ledgerAction('inspect')}>检查仓库</button>
          <button type="button" className="sa-button sa-primary" disabled={busy === 'ledger:sync'} onClick={() => void ledgerAction('sync')}>同步并提交</button>
        </p>
        {syncResult && <p role="status">{syncResult.changed ? '已写入账本' : '内容无变化'}；{syncResult.committed ? `已提交${syncResult.commitHash ? ` ${syncResult.commitHash.slice(0, 8)}` : ''}` : '未产生新提交'}；{syncResult.pushed ? '已推送' : '未推送到远程'}。</p>}
      </>}
    </section>
  </section>;
}
