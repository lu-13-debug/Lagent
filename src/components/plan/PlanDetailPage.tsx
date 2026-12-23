import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronDown, ChevronRight, FileText, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { api } from '../../api';
import type { WorkPlan, WorkPlanStep, WorkTicket } from '../../superagent';
import { EXECUTOR_LABELS } from '../../executor-label';
import { PageHeader, StatusPill } from '../../ui';
import { PLAN_PHASE_LABELS, canReplan, derivePlanPhase, nextStep, planPhaseTone, planProgress, stepStatusLabel, stepTone } from './plan-model';
import { parsePlanGoal } from './plan-goal';
import '../../plan.css';

function formatDateTime(value?: string) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function executorName(id?: string) {
  if (!id) return '未分配';
  return EXECUTOR_LABELS[id] || id;
}

function saveMarkdown(markdown: string, id: string) {
  const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `lagent-handoff-${id.slice(0, 8)}.md`;
  link.click();
  URL.revokeObjectURL(url);
}

function acceptanceLabel(status?: string) {
  if (status === 'passed') return '通过';
  if (status === 'failed') return '未通过';
  if (status === 'unverified') return '未验证';
  return '待执行';
}

export function PlanDetailPage({ planId, projects = [], capabilities, onBack, onOpenPlan, onOpenTicket, onChanged, notify }: {
  planId: string;
  projects?: { id: string; name: string }[];
  capabilities?: { planReplan?: boolean } | null;
  onBack: () => void;
  onOpenPlan: (id: string) => void;
  onOpenTicket: (ticketId: string) => void;
  onChanged?: () => void;
  notify: (text: string, error?: boolean) => void;
}) {
  const [plan, setPlan] = useState<WorkPlan | null>(null);
  const [tickets, setTickets] = useState<WorkTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [replanOpen, setReplanOpen] = useState(false);
  const [replanReason, setReplanReason] = useState('');
  const [replanBusy, setReplanBusy] = useState(false);
  const [sheetBusy, setSheetBusy] = useState(false);
  const [cancelConfirm, setCancelConfirm] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [goalOpen, setGoalOpen] = useState(true);

  const goalView = useMemo(() => parsePlanGoal(plan?.goal || ''), [plan?.goal]);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError('');
    try {
      const result = await api.workPlan(planId);
      setPlan(result.plan);
      setTickets(result.tickets || []);
      setReplanOpen(false);
      setReplanReason('');
      setCancelConfirm(false);
    } catch (cause) {
      setPlan(null);
      setTickets([]);
      setError((cause as Error).message || '读取计划失败');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [planId]);

  useEffect(() => { void load(); }, [load]);

  const ticketById = useMemo(() => new Map(tickets.map(ticket => [ticket.id, ticket])), [tickets]);
  const projectName = plan?.projectId ? (projects.find(project => project.id === plan.projectId)?.name || '工作文件夹') : '未绑定项目';

  const exportSheet = async () => {
    if (!plan || sheetBusy) return;
    setSheetBusy(true);
    try {
      const sheet = await api.workPlanSheet(plan.id);
      saveMarkdown(sheet.markdown, plan.id);
      notify('交接单已导出');
    } catch (cause) {
      notify((cause as Error).message || '导出交接单失败', true);
    } finally {
      setSheetBusy(false);
    }
  };

  const replan = async () => {
    if (!plan || replanBusy) return;
    setReplanBusy(true);
    try {
      const result = await api.replanWorkPlan(plan.id, replanReason.trim());
      notify('已生成新的计划，旧计划保留为已重规划');
      onChanged?.();
      onOpenPlan(result.plan.id);
    } catch (cause) {
      notify((cause as Error).message || '重新规划失败', true);
    } finally {
      setReplanBusy(false);
    }
  };

  const cancelPlan = async () => {
    if (!plan || cancelBusy) return;
    setCancelBusy(true);
    try {
      const result = await api.cancelWorkPlan(plan.id);
      setPlan(current => current ? { ...current, ...result.plan } : result.plan);
      setCancelConfirm(false);
      notify('计划已取消');
      onChanged?.();
      void load(true);
    } catch (cause) {
      notify((cause as Error).message || '取消计划失败', true);
    } finally {
      setCancelBusy(false);
    }
  };

  if (loading && !plan) {
    return <section className="sa-page plan-page plan-detail-page">
      <button type="button" className="sa-link plan-back" onClick={onBack}><ArrowLeft size={14} />返回计划列表</button>
      <div className="plan-state" role="status" aria-busy="true"><span className="sa-thinking-dot" /><span>正在加载计划…</span></div>
    </section>;
  }

  if (error || !plan) {
    return <section className="sa-page plan-page plan-detail-page">
      <button type="button" className="sa-link plan-back" onClick={onBack}><ArrowLeft size={14} />返回计划列表</button>
      <div className="plan-state plan-state-error" role="alert">
        <AlertTriangle size={20} />
        <strong>计划加载失败</strong>
        <p>{error || '计划不存在或已被删除。'}</p>
        <div className="plan-state-actions">
          <button type="button" className="sa-button" onClick={() => void load()}><RefreshCw size={14} />重试</button>
          <button type="button" className="sa-button" onClick={onBack}>返回计划列表</button>
        </div>
      </div>
    </section>;
  }

  const phase = derivePlanPhase(plan);
  const progress = planProgress(plan);
  const upcoming = nextStep(plan);
  const replanAllowed = canReplan(plan, capabilities);
  const showingReplan = replanAllowed && ['failed', 'partial', 'cancelled'].includes(plan.status);
  const steps = plan.steps || [];
  const counts = {
    completed: steps.filter(step => step.status === 'completed').length,
    attention: steps.filter(step => step.status === 'awaiting_review').length,
    failed: steps.filter(step => step.status === 'failed' || step.status === 'blocked').length
  };
  const progressParts = [
    upcoming ? `第 ${upcoming.index + 1} 步${stepStatusLabel(upcoming.status)}` : phase === 'completed' ? '全部步骤已完成' : PLAN_PHASE_LABELS[phase],
    counts.completed ? `${counts.completed} 步已完成` : '',
    counts.attention ? `${counts.attention} 步等你确认` : '',
    counts.failed ? `${counts.failed} 步受阻或失败` : ''
  ].filter(Boolean);
  const nextTicket = upcoming ? ticketById.get(upcoming.ticketId) : null;
  const attentionStep = steps.find(step => step.status === 'awaiting_review') || null;
  const attentionTicket = attentionStep ? ticketById.get(attentionStep.ticketId) : null;
  const evidenceSteps = steps.filter(step => step.verify || step.acceptance || step.contract?.deliverables?.length);
  const verifyPassed = steps.filter(step => step.acceptance?.status === 'passed').length;
  const verifyFailed = steps.filter(step => step.acceptance?.status === 'failed').length;

  const renderStep = (step: WorkPlanStep) => {
    const ticket = ticketById.get(step.ticketId);
    const checklist = step.contract?.acceptance || [];
    const deliverables = step.contract?.deliverables || [];
    const isCurrent = upcoming?.index === step.index;
    const tone = stepTone(step.status);
    return <article key={step.index} className={`plan-step-card${isCurrent ? ' is-current' : ''}${step.status === 'completed' ? ' is-completed' : ''}`} data-status={step.status || 'waiting'}>
      <div className="plan-step-node" aria-hidden="true">{step.index + 1}</div>
      <div className="plan-step-content">
        <header className="plan-step-head">
          <div className="plan-step-title">
            <h3>{step.title}</h3>
            <div className="plan-step-meta">
              <span>{executorName(step.executorId)}</span>
              {step.dependsOn?.length ? <span>依赖第 {step.dependsOn.map(item => item + 1).join('、')} 步</span> : <span>无依赖，可并行</span>}
              {step.contract?.deliverables?.length ? <span>必须落盘 {deliverables.length} 项</span> : null}
            </div>
          </div>
          <StatusPill tone={tone} dot>{stepStatusLabel(step.status)}</StatusPill>
        </header>
        {(step.verify || checklist.length || deliverables.length || ticket?.diagnosis) ? <details className="plan-step-details" open={isCurrent || step.status === 'awaiting_review' || step.status === 'failed' || undefined}>
          <summary>验收与交付详情</summary>
          <div className="plan-step-detail-body">
            {step.verify ? <div className="plan-step-line">
              <span className="plan-step-label">验收命令</span>
              <code>{step.verify.command}</code>
              <span className="plan-step-evidence">{step.acceptance ? `${acceptanceLabel(step.acceptance.status)}${step.acceptance.exitCode !== undefined && step.acceptance.exitCode !== null ? ` · 退出码 ${step.acceptance.exitCode}` : ''}` : '等待执行验收'}</span>
            </div> : null}
            {step.acceptance?.output ? <pre className="plan-step-output">{step.acceptance.output.slice(-2000)}</pre> : null}
            {checklist.length ? <div className="plan-step-line plan-step-block">
              <span className="plan-step-label">完成清单</span>
              <ul className="plan-step-list">{checklist.map(item => <li key={item}>{item}</li>)}</ul>
            </div> : null}
            {deliverables.length ? <div className="plan-step-line plan-step-block">
              <span className="plan-step-label">必须落盘</span>
              <ul className="plan-step-list">{deliverables.map(item => <li key={item}><code>{item}</code></li>)}</ul>
            </div> : null}
            {ticket?.diagnosis ? <div className="plan-step-diagnosis" role="note">
              <strong>{ticket.diagnosis.label}</strong>
              <p>{ticket.diagnosis.message}</p>
              {ticket.diagnosis.hint ? <p>建议：{ticket.diagnosis.hint}</p> : null}
            </div> : null}
            {ticket?.summary && !ticket.diagnosis ? <p className="plan-step-summary">{ticket.summary}</p> : null}
            {step.ticketId ? <button type="button" className="sa-link plan-step-ticket" onClick={() => onOpenTicket(step.ticketId)}>查看工单<ChevronRight size={13} /></button> : null}
          </div>
        </details> : <div className="plan-step-foot">
          {step.ticketId ? <button type="button" className="sa-link" onClick={() => onOpenTicket(step.ticketId)}>查看工单<ChevronRight size={13} /></button> : null}
        </div>}
      </div>
    </article>;
  };

  return <section className="sa-page plan-page plan-detail-page">
    <div className="plan-detail-topline">
      <button type="button" className="sa-link plan-back" onClick={onBack}><ArrowLeft size={14} />返回计划列表</button>
      <span className="plan-detail-project">{projectName}</span>
    </div>
    <PageHeader
      eyebrow="交付计划"
      title={<span className="plan-detail-title">{goalView.title}</span>}
      description={<span className="plan-detail-meta">
        <StatusPill tone={planPhaseTone(phase)} dot>{PLAN_PHASE_LABELS[phase]}</StatusPill>
        <span>{plan.autoRun ? '自动执行' : '逐步确认'}</span>
        <span>创建 {formatDateTime(plan.createdAt)}</span>
        <span>更新 {formatDateTime(plan.updatedAt)}</span>
      </span>}
      actions={<>
        {plan.status === 'active' && (cancelConfirm
          ? <><button type="button" className="sa-button sa-danger" disabled={cancelBusy} onClick={() => void cancelPlan()}>{cancelBusy ? '取消中…' : '确认取消计划'}</button><button type="button" className="sa-button" disabled={cancelBusy} onClick={() => setCancelConfirm(false)}>再想想</button></>
          : <button type="button" className="sa-button" onClick={() => setCancelConfirm(true)}>取消计划</button>)}
        {showingReplan && <button type="button" className="sa-button" onClick={() => setReplanOpen(open => !open)}>重新规划剩余步骤</button>}
        <button type="button" className="sa-button" disabled={sheetBusy} onClick={() => void exportSheet()}><FileText size={14} />{sheetBusy ? '生成中…' : '导出交接单'}</button>
      </>}
    />
    {goalView.long && <section className="ui-card plan-goal-panel" aria-label="计划目标">
      <div className="plan-goal-panel-head">
        <h2>计划目标</h2>
        <span className="plan-goal-panel-hint">{goalView.sections.filter(section => section.items.length).length} 部分</span>
        <button type="button" className="sa-link plan-goal-panel-toggle" aria-expanded={goalOpen} onClick={() => setGoalOpen(open => !open)}>{goalOpen ? '收起' : '展开完整目标'}<ChevronDown size={13} className={goalOpen ? 'is-open' : ''} /></button>
      </div>
      {goalOpen && <div className="plan-goal-panel-sections">
        {goalView.sections.filter(section => section.items.length).map((section, index) => <div className="plan-goal-panel-section" key={`${section.label}-${index}`}>
          {section.label ? <h3>{section.label}</h3> : null}
          {section.list ? <ul className="plan-goal-panel-list">{section.items.map((item, itemIndex) => <li key={itemIndex}>{item}</li>)}</ul>
            : <div className="plan-goal-panel-paras">{section.items.map((item, itemIndex) => <p key={itemIndex}>{item}</p>)}</div>}
        </div>)}
      </div>}
    </section>}
    <div className="plan-detail-progress">
      <div className="plan-detail-progress-head">
        <strong className="ui-num">第 {Math.min(progress.current + 1, Math.max(progress.total, 1))}/{progress.total || plan.totalSteps} 步</strong>
        <span>{progressParts.join(' · ')}</span>
        <span className="ui-num plan-detail-percent">{progress.percent}%</span>
      </div>
      <span className="plan-progress-track" aria-hidden="true"><i style={{ width: `${progress.percent}%` }} /></span>
    </div>
    {showingReplan && plan.replanCount !== undefined && <p className="sa-inline-note">这是第 {plan.replanCount} 次重规划，最多 2 次。</p>}
    {plan.replannedTo && <p className="sa-inline-note">这条计划已被重新规划。<button type="button" className="sa-link" onClick={() => onOpenPlan(plan.replannedTo!)}>查看后继计划<ChevronRight size={13} /></button></p>}
    {plan.replanOf && <p className="sa-inline-note">这是对旧计划的重规划{plan.replanFromStep !== null && plan.replanFromStep !== undefined ? `，从第 ${plan.replanFromStep + 1} 步起替换` : ''}。</p>}
    {showingReplan && replanOpen && <div className="plan-replan-card">
      <h3>重新规划剩余步骤</h3>
      <p className="sa-inline-note">新计划只包含剩余步骤；旧计划会标记为已重规划，已完成的工作保留在旧计划里。</p>
      <label className="sa-field"><span>失败或要调整的原因（可选）</span><textarea value={replanReason} maxLength={500} rows={3} onChange={event => setReplanReason(event.target.value)} placeholder="例如：接口地址变了，先核对配置再重试" /></label>
      <div className="sa-detail-actions">
        <button type="button" className="sa-button sa-primary" disabled={replanBusy} onClick={() => void replan()}>{replanBusy ? '规划中…' : '生成新计划'}</button>
        <button type="button" className="sa-button" disabled={replanBusy} onClick={() => setReplanOpen(false)}>取消</button>
      </div>
    </div>}
    <div className="plan-detail-grid">
      <div className="plan-detail-main">
        <section aria-label="步骤时间线">
          <div className="plan-section-head"><h2>步骤时间线</h2><span className="ui-num">{steps.length} 步</span></div>
          <div className="plan-timeline">{steps.length ? steps.map(renderStep) : <p className="sa-empty">这条计划没有步骤。</p>}</div>
        </section>
      </div>
      <aside className="plan-detail-side">
        {attentionStep ? <section className="ui-card plan-side-card plan-side-attention" aria-label="当前需要你">
          <h2>当前需要你</h2>
          <p>{attentionTicket?.attention?.question || attentionTicket?.title || attentionStep.title}</p>
          <div className="plan-side-actions">
            <button type="button" className="sa-button sa-primary" onClick={() => onOpenTicket(attentionStep.ticketId)}>处理审批</button>
            {nextTicket && upcoming && nextTicket.id !== attentionStep.ticketId ? <button type="button" className="sa-link" onClick={() => onOpenTicket(nextTicket.id)}>查看当前工单</button> : null}
          </div>
        </section> : null}
        <section className="ui-card plan-side-card" aria-label="计划信息">
          <h2>计划信息</h2>
          <dl className="plan-info-list">
            <div><dt>项目</dt><dd>{projectName}</dd></div>
            <div><dt>执行方式</dt><dd>{plan.autoRun ? '自动执行' : '逐步确认（每一步等你确认；权限与预算限制不变）'}</dd></div>
            <div><dt>重规划</dt><dd className="ui-num">{plan.replanCount ?? 0}/2 次</dd></div>
            <div><dt>创建时间</dt><dd className="ui-num">{formatDateTime(plan.createdAt)}</dd></div>
            <div><dt>最近更新</dt><dd className="ui-num">{formatDateTime(plan.updatedAt)}</dd></div>
          </dl>
          {plan.summary ? <p className="sa-inline-note">{plan.summary}</p> : null}
        </section>
        <section className="ui-card plan-side-card" aria-label="产物与证据">
          <h2>产物与证据</h2>
          <div className="plan-evidence-stats">
            <span><ShieldCheck size={13} />验收通过 <strong className="ui-num">{verifyPassed}</strong></span>
            <span><XCircle size={13} />未通过 <strong className="ui-num">{verifyFailed}</strong></span>
            <span><CheckCircle2 size={13} />已结束步骤 <strong className="ui-num">{progress.done}/{progress.total}</strong></span>
          </div>
          {evidenceSteps.length ? <ul className="plan-evidence-list">{evidenceSteps.map(step => <li key={step.index}>
            <strong className="ui-num">#{step.index + 1}</strong>
            <div>
              <span>{step.title}</span>
              {step.verify ? <code>{step.verify.command}</code> : null}
              {step.contract?.deliverables?.length ? <small>{step.contract.deliverables.join('、')}</small> : null}
            </div>
            <StatusPill tone={stepTone(step.status)}>{stepStatusLabel(step.status)}</StatusPill>
          </li>)}</ul> : <p className="sa-inline-note">步骤结束后，验收命令、产物与证据会显示在这里。</p>}
        </section>
        <section className="ui-card plan-side-card" aria-label="关联">
          <h2>关联</h2>
          <div className="plan-related-links">
            {upcoming?.ticketId ? <button type="button" className="sa-link" onClick={() => onOpenTicket(upcoming.ticketId)}>当前步骤工单<ChevronRight size={13} /></button> : null}
            {plan.replannedTo ? <button type="button" className="sa-link" onClick={() => onOpenPlan(plan.replannedTo!)}>后继计划<ChevronRight size={13} /></button> : null}
            {plan.replanOf ? <button type="button" className="sa-link" onClick={() => onOpenPlan(plan.replanOf!)}>原计划<ChevronRight size={13} /></button> : null}
          </div>
        </section>
      </aside>
    </div>
  </section>;
}
