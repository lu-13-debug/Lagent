import { useCallback, useEffect, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import { api } from '../api';
import type { WorkEvalReport, WorkEvalReportMeta } from '../superagent';
import { AsyncRegion } from './AsyncRegion';

const percent = (value: number) => `${Math.round((Number(value) || 0) * 100)}%`;
const tokens = (value: number) => (Number(value) || 0).toLocaleString();
const when = (value: string) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : '';
};

export function EvalReportsPanel() {
  const [rows, setRows] = useState<WorkEvalReportMeta[]>([]);
  const [detail, setDetail] = useState<WorkEvalReport | null>(null);
  const [openId, setOpenId] = useState('');
  const [executor, setExecutor] = useState('');
  const [version, setVersion] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try { setRows((await api.workEvalReports(50)).reports); }
    catch (cause) { setError((cause as Error).message || '读取评测报告失败'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const executors = [...new Set(rows.map(row => row.executorId).filter(Boolean))];
  const versions = [...new Set(rows.map(row => row.version || row.commit || '').filter(Boolean))];
  const visible = rows.filter(row => (!executor || row.executorId === executor) && (!version || (row.version || row.commit) === version));

  const open = async (id: string) => {
    if (openId === id) { setOpenId(''); setDetail(null); return; }
    setOpenId(id);
    setError('');
    try { setDetail((await api.workEvalReport(id)).report); }
    catch (cause) { setError((cause as Error).message || '读取评测详情失败'); }
  };

  // 云端连的是服务器自己的数据目录，评测报告只会生成在跑评测的那台机器上；
  // 没有报告时不要把一张空卡片留在运行页占位。
  if (!rows.length && !loading && !error) return null;

  return <section className="sa-card sa-eval-reports" aria-label="评测结果">
    <div className="sa-section-head">
      <h2><Activity size={16} />评测结果</h2>
      <button type="button" className="sa-link" disabled={loading} onClick={() => void load()}><RefreshCw size={13} />{loading ? '刷新中…' : '刷新'}</button>
    </div>
    {error && <p className="sa-error-text" role="alert">{error}</p>}
    {(executors.length > 1 || versions.length > 1) && <div className="sa-eval-filters">
      {executors.length > 1 && <label>执行器<select value={executor} onChange={event => setExecutor(event.target.value)}>
        <option value="">全部</option>
        {executors.map(id => <option key={id} value={id}>{id}</option>)}
      </select></label>}
      {versions.length > 1 && <label>版本<select value={version} onChange={event => setVersion(event.target.value)}>
        <option value="">全部</option>
        {versions.map(id => <option key={id} value={id}>{id}</option>)}
      </select></label>}
    </div>}
    <AsyncRegion loading={loading && !rows.length} error="" empty={!loading && !visible.length}
      loadingText="正在读取评测报告…" emptyText={rows.length ? '没有符合筛选条件的报告。' : '还没有评测报告。运行 npm run eval:live，或 npm run eval:golden -- --save 后出现在这里。'}
      onRetry={() => void load()}>
      <div className="sa-eval-report-list">
        {visible.map(row => <article key={row.id} className={`sa-eval-report ${row.summary.failed ? 'has-failure' : ''}`}>
          <button type="button" className="sa-eval-report-head" aria-expanded={openId === row.id} onClick={() => void open(row.id)}>
            <span className="sa-eval-report-mode">{row.mode || row.name}</span>
            <span className="sa-eval-report-rate">{percent(row.summary.passRate)}</span>
            <span className="sa-eval-report-meta">{row.summary.passed}/{row.summary.total} 通过 · {tokens(row.summary.totalTokens)} tok{row.summary.totalCostUsd > 0 ? ` · $${row.summary.totalCostUsd.toFixed(4)}` : ''}{row.summary.steps ? ` · ${row.summary.avgSteps} 步/次 · 步骤失败 ${percent(row.summary.stepFailureRate || 0)}` : ''}{row.summary.errored ? ` · ${row.summary.errored} 条错误` : ''}</span>
            <span className="sa-eval-report-time">{when(row.at)}</span>
          </button>
          {row.summary.failed > 0 && <p className="sa-eval-report-failed">失败：{row.failed.join('、') || `${row.summary.failed} 条`}</p>}
          {row.regression && (row.regression.regressed.length > 0 || row.regression.improved.length > 0) && <p className="sa-eval-report-regression">
            {row.regression.regressed.length > 0 && <>回归：{row.regression.regressed.join('、')} </>}
            {row.regression.improved.length > 0 && <>改善：{row.regression.improved.join('、')}</>}
          </p>}
          {row.summary.byCategory && Object.keys(row.summary.byCategory).length > 0 && <p className="sa-eval-report-categories">
            {Object.entries(row.summary.byCategory).map(([name, category]) =>
              <span key={name}>{name} {percent(category.passRate)}（{category.passed}/{category.total}）</span>)}
          </p>}
          {openId === row.id && detail && <div className="sa-eval-report-detail">
            {detail.records.map((record, index) => <p key={`${record.taskId || index}`} className={record.passed ? 'is-passed' : 'is-failed'}>
              <span>{record.passed ? 'PASS' : 'FAIL'}</span>
              <strong>{record.taskId || record.name || `任务 ${index + 1}`}</strong>
              <span>{record.category || ''}{record.durationMs ? ` · ${record.durationMs}ms` : ''}{record.error ? ` · ${record.error}` : ''}</span>
            </p>)}
          </div>}
        </article>)}
      </div>
    </AsyncRegion>
  </section>;
}
