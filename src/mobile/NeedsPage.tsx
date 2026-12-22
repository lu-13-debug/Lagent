import { ChevronRight, Inbox, RefreshCw } from 'lucide-react';
import { EmptyState } from './components/MobileUi';
import { relativeTime } from './mobile-format';
import {
  decisionLabel, decisionTone, needKindLabel, needRiskLabel, otherNeedOptions, primaryNeedOption,
  secondaryNeedOption, type NeedItem
} from './needs-model';
import { time } from './display';

export type NeedsState = {
  pending: NeedItem[];
  processed: NeedItem[];
  count: number;
  approvalEnabled: boolean;
};

function evidenceRows(need: NeedItem) {
  const rows: [string, string][] = [];
  if (need.ticketId) rows.push(['工单', need.ticketId]);
  if (need.runId) rows.push(['运行', need.runId]);
  rows.push(['来源', need.source === 'approval' ? '审批中心' : '任务确认']);
  if (need.createdAt) rows.push(['创建时间', time(need.createdAt)]);
  if (need.expiresAt) rows.push(['到期时间', time(new Date(need.expiresAt).toISOString())]);
  return rows;
}

export function NeedsPage({ needs, acting, onResolve, onOpenTicket, onRefresh }: {
  needs: NeedsState;
  acting: string;
  onResolve: (need: NeedItem, option: { id: string; label: string; action: string }) => Promise<void>;
  onOpenTicket: (id: string) => void;
  onRefresh: () => void;
}) {
  return <section className="mob-page mob-needs" aria-label="需要你">
    <div className="mob-page-head">
      <p className="mob-needs-insight"><span className="mob-num">{needs.count}</span> 项待处理 · <span className="mob-num">{needs.processed.length}</span> 项已处理</p>
      <button type="button" className="mob-icon" aria-label="刷新需要你" onClick={onRefresh}><RefreshCw size={18} /></button>
    </div>
    {!needs.approvalEnabled && needs.pending.length > 0 && (
      <p className="mob-hint">审批中心未启用，当前只列出任务确认。</p>
    )}
    {needs.pending.length ? <div className="mob-need-list">{needs.pending.map(need => {
      const primary = primaryNeedOption(need.options);
      const secondary = secondaryNeedOption(need.options);
      const others = otherNeedOptions(need.options);
      const busy = acting.startsWith(`need:${need.key}:`);
      const optionBusy = (action: string) => acting === `need:${need.key}:${action}`;
      const button = (option: { id: string; label: string; action: string }, kind: 'primary' | 'secondary') => <button
        type="button" key={option.action}
        className={kind === 'primary' ? 'mob-primary' : 'mob-secondary'}
        disabled={busy}
        onClick={() => void onResolve(need, option)}
      >{optionBusy(option.action) ? '正在提交…' : option.label}</button>;
      return <article className={`mob-need-card is-${need.risk}`} key={need.key}>
        <div className="mob-need-head">
          <span className="mob-need-kind">{needKindLabel(need.kind)}</span>
          <span className={`mob-need-risk is-${need.risk}`}>风险 {needRiskLabel(need.risk)}</span>
          <time className="mob-num">{relativeTime(need.createdAt)}</time>
        </div>
        <h2 className="mob-need-title">{need.title}</h2>
        <p className="mob-need-summary">{need.summary}</p>
        <details className="mob-need-details">
          <summary>查看依据</summary>
          <dl className="mob-need-evidence">
            {evidenceRows(need).map(([label, value]) => <div key={label}>
              <dt>{label}</dt>
              <dd className="mob-num">{value}</dd>
            </div>)}
          </dl>
        </details>
        <div className="mob-need-actions">
          {primary && button(primary, 'primary')}
          {others.map(option => button(option, 'secondary'))}
          {secondary && button(secondary, 'secondary')}
          {need.ticketId && <button type="button" className="mob-link" onClick={() => onOpenTicket(need.ticketId!)}>查看任务<ChevronRight size={14} /></button>}
        </div>
      </article>;
    })}</div> : <EmptyState
      icon={<Inbox size={22} />}
      title="没有需要你决定的事项"
      description="新的审批与任务确认会出现在这里。"
    />}
    {needs.processed.length > 0 && <details className="mob-needs-processed">
      <summary>已处理 · <span className="mob-num">{needs.processed.length}</span> 条</summary>
      <div>{needs.processed.map(need => <div className="mob-need-done" key={need.key}>
        <div>
          <strong>{need.title}</strong>
          <small>{needKindLabel(need.kind)} · <span className="mob-num">{relativeTime(need.resolvedAt || need.createdAt)}</span></small>
        </div>
        <span className={`mob-decided is-${decisionTone(need.decision)}`}>{decisionLabel(need.decision)}</span>
      </div>)}</div>
    </details>}
  </section>;
}
