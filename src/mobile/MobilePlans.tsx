import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ListChecks } from 'lucide-react';
import { mobileApi, MobileApiError } from './mobile-api';
import { statusNames, time } from './display';
import { ErrorState, Loading } from './components/MobileUi';
import type { MobilePlanDetail, MobilePlanStep, MobilePlanSummary } from './types';

const PLAN_STATUS_LABELS: Record<string, string> = {
  active: '进行中', completed: '已完成', failed: '失败', cancelled: '已取消', partial: '部分完成'
};
const PLAN_PILL_CLASS: Record<string, string> = {
  active: 'working', completed: 'completed', failed: 'failed', cancelled: 'cancelled', partial: 'waiting'
};
const STEP_PILL_CLASS: Record<string, string> = {
  missing: 'pending', pending: 'pending', queued: 'queued', waiting: 'waiting', working: 'working',
  awaiting_review: 'awaiting_review', completed: 'completed', failed: 'failed', blocked: 'blocked', cancelled: 'cancelled'
};

export const planStatusLabel = (status: string) => PLAN_STATUS_LABELS[status] || status || '未知';
export const planPillClass = (status: string) => `mob-status mob-status-${PLAN_PILL_CLASS[status] || 'pending'}`;
const stepStatusLabel = (status: string) => status === 'missing' ? '未开始' : (statusNames[status] || status || '未知');
const stepPillClass = (status: string) => `mob-status mob-status-${STEP_PILL_CLASS[status] || 'pending'}`;
const stepProgress = (plan: Pick<MobilePlanSummary, 'currentStep' | 'totalSteps'>) =>
  Math.min(Math.max(1, plan.currentStep + 1), Math.max(1, plan.totalSteps));

export function PlanCards({ plans, onOpenPlan }: { plans: MobilePlanSummary[]; onOpenPlan: (id: string) => void }) {
  if (!plans.length) return null;
  return <div className="mob-plan-list" aria-label="计划">
    {plans.map(plan => {
      const current = stepProgress(plan);
      const total = Math.max(1, plan.totalSteps);
      return <button type="button" key={plan.id} className={`mob-plan-card is-${plan.status}`} onClick={() => onOpenPlan(plan.id)}>
        <span className="mob-plan-card-top">
          <strong>{plan.goal || '未命名计划'}</strong>
          <span className={planPillClass(plan.status)}>{planStatusLabel(plan.status)}</span>
        </span>
        <span className="mob-plan-card-meta">第 <span className="mob-num">{current}/{total}</span> 步 · 查看计划<ChevronRight size={14} /></span>
        <span className="mob-plan-bar" aria-hidden="true"><i style={{ width: `${Math.round((current / total) * 100)}%` }} /></span>
      </button>;
    })}
  </div>;
}

export function PlanDetailPage({ token, planId, refreshKey, onOpenTicket, onUnauthorized }: {
  token: string;
  planId: string;
  refreshKey: number;
  onOpenTicket: (ticketId: string) => void;
  onUnauthorized: () => void;
}) {
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const [plan, setPlan] = useState<MobilePlanDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [showCompleted, setShowCompleted] = useState(false);

  useEffect(() => {
    let alive = true;
    setError('');
    if (!plan || plan.id !== planId) setLoading(true);
    mobileApi.plan(token, planId)
      .then(result => { if (alive) { setPlan(result.plan || null); setError(''); } })
      .catch(cause => {
        if (!alive) return;
        if (cause instanceof MobileApiError && cause.status === 401) { unauthorizedRef.current(); return; }
        setError((cause as Error).message || '读取计划详情失败，请稍后重试');
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [token, planId, refreshKey, reloadKey]);

  if (!plan && loading) return <section className="mob-page mob-plan-detail" aria-label="计划详情"><Loading label="正在读取计划详情…" /></section>;
  if (!plan && error) return <section className="mob-page mob-plan-detail" aria-label="计划详情">
    <ErrorState title="无法打开计划" message={error} onRetry={() => setReloadKey(key => key + 1)} retrying={loading} />
  </section>;
  if (!plan) return null;

  const total = Math.max(1, plan.totalSteps);
  const current = plan.status === 'completed' ? total : stepProgress(plan);
  const currentStep = plan.steps[plan.currentStep];
  const completed = plan.steps.filter(step => step.status === 'completed');
  const visible = plan.steps.map((step, index) => ({ step, index }))
    .filter(item => item.step.status !== 'completed' || showCompleted);

  return <section className="mob-page mob-plan-detail" aria-label="计划详情">
    <div className="mob-detail-head">
      <span className={planPillClass(plan.status)}>{planStatusLabel(plan.status)}</span>
      {plan.updatedAt && <time className="mob-num">{time(plan.updatedAt)}</time>}
    </div>
    <h1>{plan.goal || '计划详情'}</h1>
    {error && <p className="mob-hint is-error" role="alert">{error}</p>}
    <div className="mob-plan-progress">
      <div className="mob-plan-progress-head">
        <strong>进度</strong>
        <span className="mob-num">第 {current}/{total} 步</span>
      </div>
      <span className="mob-plan-bar" aria-hidden="true"><i style={{ width: `${Math.round((current / total) * 100)}%` }} /></span>
      {currentStep && <p className="mob-plan-progress-step">{plan.status === 'completed' ? '已完成全部步骤' : <>当前步骤：{currentStep.title}{currentStep.executorName ? ` · ${currentStep.executorName}` : ''}</>}</p>}
      {plan.costSummary && (plan.costSummary.totalTokens !== undefined || plan.costSummary.costEstimate !== undefined || plan.costSummary.calls !== undefined)
        && <p className="mob-plan-progress-cost">
          {plan.costSummary.totalTokens !== undefined && <>Token <span className="mob-num">{plan.costSummary.totalTokens}</span></>}
          {plan.costSummary.costEstimate !== undefined && <> · 成本 <span className="mob-num">${plan.costSummary.costEstimate.toFixed(2)}</span></>}
          {plan.costSummary.calls !== undefined && <> · 调用 <span className="mob-num">{plan.costSummary.calls}</span></>}
        </p>}
    </div>
    <section className="mob-plan-steps" aria-label="步骤时间线">
      <h2 className="mob-section-title">步骤</h2>
      {completed.length > 0 && <button type="button" className="mob-plan-completed-toggle" aria-expanded={showCompleted} onClick={() => setShowCompleted(value => !value)}>
        <span><ListChecks size={16} />已完成步骤 <span className="mob-num">{completed.length}</span></span>
        <ChevronDown size={16} className={showCompleted ? 'open' : ''} />
      </button>}
      <ol className="mob-plan-timeline">
        {visible.map(({ step, index }) => <PlanStepRow key={`${step.id}-${index}`} step={step} index={index} onOpenTicket={onOpenTicket} />)}
      </ol>
    </section>
  </section>;
}

function PlanStepRow({ step, index, onOpenTicket }: { step: MobilePlanStep; index: number; onOpenTicket: (ticketId: string) => void }) {
  const deps = Array.isArray(step.dependsOn) ? step.dependsOn.filter(value => Number.isSafeInteger(value) && value >= 0) : [];
  return <li className={`mob-plan-step is-${step.status}${step.blocked ? ' is-blocked' : ''}`}>
    <span className="mob-plan-step-node" aria-hidden="true"><span className="mob-num">{index + 1}</span></span>
    <div className="mob-plan-step-body">
      <div className="mob-plan-step-head">
        <strong>{step.title || `第 ${index + 1} 步`}</strong>
        <span className={stepPillClass(step.status)}>{stepStatusLabel(step.status)}</span>
      </div>
      <p className="mob-plan-step-meta">
        {step.executorName || 'Agent'}{deps.length > 0 ? ` · 依赖第 ${deps.map(dep => dep + 1).join('、')} 步` : ''}
      </p>
      {step.blocked && <p className="mob-plan-step-blocked">依赖步骤未完成或失败，当前步骤受阻。</p>}
      {step.errorSummary && <p className="mob-plan-step-error">{step.errorSummary}</p>}
      {step.id && <button type="button" className="mob-tiny mob-plan-step-ticket" onClick={() => onOpenTicket(step.id)}>查看工单<ChevronRight size={14} /></button>}
    </div>
  </li>;
}
