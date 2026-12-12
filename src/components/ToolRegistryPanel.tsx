import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../api';
import type { WorkToolEntry, WorkToolSmoke, WorkToolSummary } from '../superagent';
import { AsyncRegion } from './AsyncRegion';

type Notify = (message: string, error?: boolean) => void;

const SOURCE_LABELS: Record<string, string> = {
  builtin: '内置工具',
  executor: '执行器',
  mcp: 'MCP 工具',
  skill: '技能'
};
const RISK_LABELS: Record<WorkToolEntry['risk'], string> = { low: '低风险', medium: '中风险', high: '高风险' };

export function ToolRegistryPanel({ notify }: { notify: Notify }) {
  const [tools, setTools] = useState<WorkToolEntry[]>([]);
  const [summary, setSummary] = useState<WorkToolSummary | null>(null);
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState('');
  const [smokes, setSmokes] = useState<Record<string, WorkToolSmoke>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async (nextSource = source) => {
    setLoading(true);
    setError('');
    try {
      const result = await api.workToolsRegistry({ source: nextSource || undefined });
      setTools(result.tools);
      setSummary(result.summary);
    } catch (cause) {
      const message = (cause as Error).message || '读取工具清单失败';
      setError(message);
      notify(message, true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [source]);

  const update = async (tool: WorkToolEntry, input: { enabled?: boolean; risk?: WorkToolEntry['risk']; approveSchema?: boolean }) => {
    setBusy(tool.id);
    try {
      const result = await api.workSetToolState(tool.id, input);
      setTools(previous => previous.map(item => item.id === tool.id ? result.tool : item));
      notify(`${tool.name}已更新。`);
    } catch (cause) {
      notify((cause as Error).message || '更新工具状态失败', true);
    } finally { setBusy(''); }
  };

  const reset = async (tool: WorkToolEntry) => {
    setBusy(tool.id);
    try {
      const result = await api.workResetToolState(tool.id);
      setTools(previous => previous.map(item => item.id === tool.id ? result.tool : item));
      notify(`${tool.name}已恢复默认。`);
    } catch (cause) {
      notify((cause as Error).message || '恢复默认失败', true);
    } finally { setBusy(''); }
  };

  const smoke = async (tool: WorkToolEntry) => {
    setBusy(tool.id);
    try {
      const result = await api.workSmokeTool(tool.id);
      setSmokes(previous => ({ ...previous, [tool.id]: result.smoke }));
      notify(result.smoke.passed ? `${tool.name}自检通过。` : `${tool.name}自检发现 ${result.smoke.checks.filter(check => !check.passed).length} 项问题。`, !result.smoke.passed);
    } catch (cause) {
      notify((cause as Error).message || '工具自检失败', true);
    } finally { setBusy(''); }
  };

  const groups = ['builtin', 'executor', 'mcp', 'skill'].map(id => ({ id, rows: tools.filter(tool => tool.source === id) })).filter(group => group.rows.length);
  return <article className="sa-card sa-tool-registry">
    <div className="sa-section-head">
      <h2>工具注册表</h2>
      <span className="sa-tag">{summary ? `${summary.enabled}/${summary.total} 启用` : '载入中'}</span>
    </div>
    <div className="sa-ops-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={!source} className={!source ? 'is-on' : ''} onClick={() => setSource('')}>全部</button>
      {Object.entries(SOURCE_LABELS).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={source === id} className={source === id ? 'is-on' : ''} onClick={() => setSource(id)}>{label}</button>)}
      <button type="button" className="sa-link" disabled={loading} onClick={() => void load()}><RefreshCw size={13} className={loading ? 'sa-spin' : ''} />刷新</button>
    </div>
    {summary && <p className="sa-inline-note">{`可用 ${summary.byLifecycle?.active ?? 0} · 待处理 ${summary.byLifecycle?.attention ?? 0} · 已停用 ${summary.byLifecycle?.disabled ?? 0} · 第三方 ${summary.byTrust?.['third-party'] || 0}`}</p>}
    <AsyncRegion
      loading={loading}
      error={error}
      empty={!groups.length}
      loadingText="正在读取工具清单…"
      emptyText="这个分类下还没有工具。"
      onRetry={() => void load()}
    >
      {groups.map(group => <section key={group.id} className="sa-tool-group">
        <h3>{SOURCE_LABELS[group.id] || group.id}<span>{group.rows.length}</span></h3>
        <div className="sa-ops-list">{group.rows.map(tool => <div className="sa-ops-row" key={tool.id}>
          <div>
            <strong>{tool.name}{tool.available === false ? <span className="sa-tag">不可用</span> : null}{tool.lifecycle === 'disabled' ? <span className="sa-tag">已停用</span> : null}{tool.lifecycle === 'attention' ? <span className="sa-tag">待处理</span> : null}</strong>
            <span>{tool.description || tool.id} · {RISK_LABELS[tool.risk]}{tool.schemaChanged ? ' · schema 已变更，需重新批准' : ''}{tool.approvalRequired ? ' · 调用前审批' : ''}{tool.trust === 'third-party' ? ' · 第三方来源' : ''}</span>
            <span className="sa-tool-usage">
              可用：{tool.availableTo?.length ? tool.availableTo.map(item => item.name).join('、') : '无匹配 Agent'}
              {tool.usedBy?.length ? ` · 最近：${tool.usedBy.map(item => `${item.name} ${item.count} 次`).join('、')}` : ' · 暂无调用记录'}
            </span>
            {smokes[tool.id] && <span className="sa-tool-smoke">
              {smokes[tool.id].checks.map(check => <span key={check.name} className={check.passed ? 'is-ok' : 'is-bad'}>
                {check.passed ? '✓' : '✗'} {check.name}{check.detail ? `：${check.detail}` : ''}
              </span>)}
            </span>}
          </div>
          <div className="sa-ops-row-actions">
            <button type="button" className="sa-link" disabled={busy === tool.id} onClick={() => void smoke(tool)}>自检</button>
            {tool.schemaChanged && <button type="button" className="sa-button sa-primary" disabled={busy === tool.id} onClick={() => void update(tool, { approveSchema: true })}>批准新 schema</button>}
            <select aria-label={`${tool.name}风险级别`} value={tool.risk} disabled={busy === tool.id} onChange={event => void update(tool, { risk: event.target.value as WorkToolEntry['risk'] })}>
              <option value="low">低风险</option>
              <option value="medium">中风险</option>
              <option value="high">高风险</option>
            </select>
            <button type="button" className={tool.enabled ? 'sa-link' : 'sa-button sa-primary'} disabled={busy === tool.id} onClick={() => void update(tool, { enabled: !tool.enabled })}>
              {busy === tool.id ? '保存中…' : tool.enabled ? '停用' : '启用'}
            </button>
            <button type="button" className="sa-link" disabled={busy === tool.id} onClick={() => void reset(tool)}>恢复默认</button>
          </div>
        </div>)}</div>
      </section>)}
    </AsyncRegion>
  </article>;
}
