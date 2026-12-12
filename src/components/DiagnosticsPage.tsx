import { useEffect, useState } from 'react';
import { Activity, Monitor, RefreshCw } from 'lucide-react';
import { api } from '../api';
import type { WorkEnvironment, WorkEvalEnvironment } from '../superagent';
import { AsyncRegion } from './AsyncRegion';
import { DiagnosticsCard } from './DiagnosticsCard';
import { EvalReportsPanel } from './EvalReportsPanel';

// 独立运行诊断页：服务状态、环境能力和评测结果放在同一处，
// 不用再进设置里翻卡片；所有数据只读，不触发任何执行。
export function DiagnosticsPage() {
  const [environments, setEnvironments] = useState<WorkEnvironment[]>([]);
  const [evalEnvironments, setEvalEnvironments] = useState<WorkEvalEnvironment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      const [result, evalResult] = await Promise.all([
        api.workEnvironments(),
        api.workEvalEnvironments(20).catch(() => ({ environments: [] as WorkEvalEnvironment[] }))
      ]);
      setEnvironments(result.environments);
      setEvalEnvironments(evalResult.environments);
    } catch (cause) { setError((cause as Error).message || '读取环境失败'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);

  return <section className="sa-page sa-diagnostics-page">
    <header className="sa-page-head">
      <div>
        <p className="sa-eyebrow">运行与质量</p>
        <h1>运行诊断</h1>
        <p>服务状态、环境能力与评测结果；只有聚合计数，不含任务原文。</p>
      </div>
      <button type="button" className="sa-button" disabled={loading} onClick={() => void load()}><RefreshCw size={14} className={loading ? 'sa-spin' : ''} />刷新</button>
    </header>

    <DiagnosticsCard />

    <article className="sa-card">
      <div className="sa-section-head">
        <h2><Monitor size={16} />环境能力</h2>
        <span className="sa-tag">{environments.length} 个环境</span>
      </div>
      <AsyncRegion loading={loading && !environments.length} error={error} empty={!loading && !environments.length}
        loadingText="正在读取环境…" emptyText="还没有可用的运行环境。" onRetry={() => void load()}>
        <div className="sa-eval-report-list">
          {environments.map(environment => <div key={environment.id} className="sa-rail-change">
            <strong><span className={`sa-node-dot${environment.online ? ' is-online' : ''}`} aria-hidden="true" /> {environment.name}</strong>
            <span className="sa-inline-note">
              {environment.kind === 'local' ? '本机' : '远程节点'} · {environment.online ? '在线' : '离线'} · {environment.capabilities.executorsAvailable} 个执行器 · {environment.projects} 个项目
            </span>
            {environment.capabilities.executors.length > 0 && <span className="sa-inline-note">
              可用：{environment.capabilities.executors.map(item => item.name).join('、')}
            </span>}
            {environment.capabilities.workspaces?.length ? <span className="sa-inline-note">允许目录：{environment.capabilities.workspaces.join('、')}</span> : null}
          </div>)}
        </div>
      </AsyncRegion>
    </article>

    {evalEnvironments.length > 0 && <article className="sa-card">
      <div className="sa-section-head">
        <h2><Activity size={16} />跨环境对比</h2>
        <span className="sa-tag">{evalEnvironments.length} 个环境</span>
      </div>
      <p className="sa-inline-note">按平台 / Node / 提交聚合；标为「隔离」的评测关闭了记忆层与 MCP 配置，结果更适合横向比较。</p>
      <div className="sa-eval-report-list">
        {evalEnvironments.map(row => <div key={row.key} className="sa-rail-change">
          <strong>{row.key}</strong>
          <span className="sa-inline-note">
            {row.runs} 次 · {row.passed}/{row.total} 通过（{Math.round(row.passRate * 100)}%）· {row.totalTokens.toLocaleString()} tok
            {row.totalCostUsd > 0 ? ` · $${row.totalCostUsd.toFixed(4)}` : ''}{row.isolated ? ' · 隔离' : ''}
            {row.steps ? ` · ${row.avgSteps} 步/次 · 步骤失败 ${Math.round((row.stepFailureRate || 0) * 100)}%` : ''}
            {row.errored ? ` · ${row.errored} 条带错误` : ''}
          </span>
        </div>)}
      </div>
    </article>}

    <EvalReportsPanel />
  </section>;
}
