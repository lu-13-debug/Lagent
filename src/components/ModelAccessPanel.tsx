import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { WorkModelAccessSnippet, WorkModelAccessStatus, WorkModelAccessTool, WorkUsageGatewayStatus } from '../api';

type LedgerSyncResult = Awaited<ReturnType<typeof api.workLedgerGitSync>>;

export function ModelAccessPanel({ notify }: { notify: (text: string, error?: boolean) => void }) {
  const [status, setStatus] = useState<WorkModelAccessStatus | null>(null);
  const [tools, setTools] = useState<WorkModelAccessTool[]>([]);
  const [baseUrl, setBaseUrl] = useState('http://127.0.0.1:8787/v1');
  const [snippets, setSnippets] = useState<WorkModelAccessSnippet[]>([]);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string; latencyMs: number; models?: string[]; statusCode?: number } | null>(null);
  const [gateway, setGateway] = useState<WorkUsageGatewayStatus | null>(null);
  const [ledgerEnabled, setLedgerEnabled] = useState(false);
  const [repo, setRepo] = useState('');
  const [syncResult, setSyncResult] = useState<LedgerSyncResult | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [nextStatus, nextTools] = await Promise.all([api.workModelAccess(), api.workModelAccessTools()]);
      setStatus(nextStatus);
      setGateway(nextStatus.gateway);
      setTools(nextTools.tools || []);
      const firstProxy = (nextTools.tools || []).find(item => item.id === 'local-proxy' && item.url);
      if (firstProxy?.url) setBaseUrl(firstProxy.url.endsWith('/v1') ? firstProxy.url : `${firstProxy.url.replace(/\/$/, '')}/v1`);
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

  const makeSnippets = () => run('snippets', async () => {
    const result = await api.workModelAccessSnippets({ baseUrl: baseUrl.trim() });
    setSnippets(result.snippets || []);
  });

  const testProxy = () => run('test', async () => {
    const result = await api.workModelAccessTest({ url: baseUrl.trim() });
    setTestResult(result);
    notify(result.message, !result.ok);
  });

  const copySnippet = async (snippet: string) => {
    try { await navigator.clipboard?.writeText(snippet); notify('已复制，请自行粘贴到你的终端或配置中'); }
    catch { notify('复制失败，请手动选中复制', true); }
  };

  const toggleGateway = () => run('gateway', async () => {
    const result = gateway?.running ? await api.workModelAccessGatewayStop() : await api.workModelAccessGatewayStart({ port: 0 });
    setGateway(result.gateway);
    notify(result.gateway.running ? `只读用量网关已启动：${result.gateway.url}` : '只读用量网关已停止');
  });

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

  if (status && !status.enabled) {
    return <section className="sa-page">
      <header className="sa-page-head"><div><p className="sa-eyebrow">本机模型入口</p><h1>模型接入</h1><p>检测本机 Magpie / cc-switch / 本地代理，提供手动复制片段。</p></div></header>
      <div className="sa-card">
        <h2>模型接入未开启</h2>
        <p>在服务端设置 <code>LAGENT_MODEL_ACCESS=1</code> 并重启后可用。Lagent 不会自动修改 <code>~/.claude/settings.json</code> 或 <code>~/.codex/config.toml</code>。</p>
        <button type="button" className="sa-button" onClick={() => void load()}>重新检查</button>
      </div>
    </section>;
  }

  return <section className="sa-page">
    <header className="sa-page-head">
      <div><p className="sa-eyebrow">本机模型入口</p><h1>模型接入</h1><p>只检测与生成手动复制片段；不会静默改写任何全局 CLI 配置。</p></div>
      <button type="button" className="sa-button" onClick={() => void load()}>刷新</button>
    </header>
    {error && <p className="sa-error-text" role="alert">{error}</p>}
    <div className="sa-card-grid">
      <div className="sa-card">
        <h2>本机工具检测</h2>
        <p>只读检查安装痕迹与回环代理配置，不读取其中的密钥。</p>
        {tools.map(tool => <div key={tool.id} className="sa-inbox-card" style={{ marginTop: 10 }}>
          <div className="sa-inbox-card-head">
            <strong>{tool.name}</strong>
            <span className="sa-inbox-chip">{tool.detected ? '已发现' : '未发现'}</span>
          </div>
          <p>{tool.note}</p>
          {tool.evidence.length > 0 && <p className="sa-mono"><code>{tool.evidence.join('；')}</code></p>}
          {tool.id === 'local-proxy' && tool.url && <button type="button" className="sa-button" disabled={busy === 'test'} onClick={() => { setBaseUrl(tool.url!.endsWith('/v1') ? tool.url! : `${tool.url!.replace(/\/$/, '')}/v1`); }}>使用该地址</button>}
        </div>)}
        {!tools.length && <p>尚未发现本机工具。可设置 <code>LAGENT_LOCAL_PROXY_URL=http://127.0.0.1:&lt;端口&gt;</code> 指向你的本地代理。</p>}
      </div>
      <div className="sa-card">
        <h2>本地代理地址与一键测试</h2>
        <label className="sa-field"><span>回环地址（仅 127.0.0.1 / localhost / ::1）</span>
          <input value={baseUrl} onChange={event => setBaseUrl(event.target.value)} placeholder="http://127.0.0.1:8787/v1" />
        </label>
        <p className="sa-inbox-actions">
          <button type="button" className="sa-button sa-primary" disabled={busy === 'test'} onClick={() => void testProxy()}>{busy === 'test' ? '测试中…' : '一键测试'}</button>
          <button type="button" className="sa-button" disabled={busy === 'snippets'} onClick={() => void makeSnippets()}>{busy === 'snippets' ? '生成中…' : '生成手动复制片段'}</button>
        </p>
        {testResult && <p className={testResult.ok ? 'sa-inbox-chip' : 'sa-error-text'} role="status">
          {testResult.message}{testResult.statusCode ? `（HTTP ${testResult.statusCode}，${testResult.latencyMs}ms）` : `（${testResult.latencyMs}ms）`}
          {testResult.models && testResult.models.length > 0 ? `：${testResult.models.join('、')}` : ''}
        </p>}
      </div>
    </div>

    {snippets.length > 0 && <section className="sa-card" style={{ marginTop: 14 }}>
      <h2>手动复制配置片段</h2>
      <p>请由你自己复制并粘贴到终端或客户端设置；Lagent 不会自动写入。</p>
      {snippets.map(item => <div key={item.id} className="sa-inbox-card" style={{ marginTop: 10 }}>
        <div className="sa-inbox-card-head">
          <strong>{item.label}</strong>
          <button type="button" className="sa-button" onClick={() => void copySnippet(item.snippet)}>复制</button>
        </div>
        <p>{item.warning}（目标：{item.target}）</p>
        <pre className="sa-mono" style={{ whiteSpace: 'pre-wrap', overflowX: 'auto', margin: 0 }}><code>{item.snippet}</code></pre>
      </div>)}
    </section>}

    <section className="sa-card" style={{ marginTop: 14 }}>
      <h2>只读本地用量网关</h2>
      <p>由你显式启动，只绑定 <code>127.0.0.1</code>，只记录用量数字，不转发模型请求、不改写配置、不接收提示词或密钥。</p>
      {gateway && <dl className="sa-inbox-dl">
        <div><dt>状态</dt><dd>{gateway.running ? `运行中 · ${gateway.url}` : '未启动'}</dd></div>
        <div><dt>已记录</dt><dd>{gateway.records} 条 · {gateway.totalTokens} tokens · ${gateway.totalCostUsd}</dd></div>
      </dl>}
      <p className="sa-inbox-actions">
        <button type="button" className={`sa-button ${gateway?.running ? 'sa-danger' : 'sa-primary'}`} disabled={busy === 'gateway'} onClick={() => void toggleGateway()}>
          {gateway?.running ? '停止只读网关' : '启动只读网关'}
        </button>
      </p>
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
