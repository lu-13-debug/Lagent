import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ListChecks, Plus, RefreshCw } from 'lucide-react';
import { api } from '../../api';
import type { WorkPlan } from '../../superagent';
import { EXECUTOR_LABELS } from '../../executor-label';
import { EmptyState, FilterBar, PageHeader, StatStrip, StatusPill } from '../../ui';
import { PLAN_BOARD_COLUMNS, PLAN_PHASE_LABELS, derivePlanPhase, matchesPlanFilter, nextStep, planPhaseTone, planProgress, stepTone, type PlanFilter, type PlanViewMode } from './plan-model';
import '../../plan.css';

const VIEW_KEY = 'lagent.plans.view.v1';

function readViewMode(): PlanViewMode {
  try { return window.localStorage.getItem(VIEW_KEY) === 'board' ? 'board' : 'list'; }
  catch { return 'list'; }
}

function formatTime(value?: string) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function executorName(id?: string) {
  if (!id) return '未分配';
  return EXECUTOR_LABELS[id] || id;
}

function planSummaryLine(plan: WorkPlan) {
  const upcoming = nextStep(plan);
  if (!upcoming) return '所有步骤已结束';
  return `下一步：第 ${upcoming.index + 1} 步 · ${executorName(upcoming.executorId)}`;
}

export function PlanListPage({ projects = [], onOpen, onNew, onOpenTicket, notify, initialProjectId = '', reloadKey = 0 }: {
  projects?: { id: string; name: string }[];
  onOpen: (id: string) => void;
  onNew: (projectId?: string) => void;
  onOpenTicket?: (ticketId: string) => void;
  notify: (text: string, error?: boolean) => void;
  initialProjectId?: string;
  reloadKey?: number;
}) {
  const [plans, setPlans] = useState<WorkPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<PlanFilter>('all');
  const [projectId, setProjectId] = useState(initialProjectId);
  const [viewMode, setViewMode] = useState<PlanViewMode>(readViewMode);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError('');
    try {
      const query = { limit: 100, ...(projectId ? { projectId } : {}) };
      const result = await api.workPlans(query);
      setPlans(Array.isArray(result.plans) ? result.plans : []);
    } catch (cause) {
      setError((cause as Error).message || '读取计划失败');
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => { void load(); }, [load, reloadKey]);

  const changeView = (next: PlanViewMode) => {
    setViewMode(next);
    try { window.localStorage.setItem(VIEW_KEY, next); } catch { /* 隐私模式忽略。 */ }
  };

  const scoped = useMemo(() => projectId ? plans.filter(plan => plan.projectId === projectId) : plans, [plans, projectId]);
  const filtered = useMemo(() => scoped.filter(plan => matchesPlanFilter(plan, filter)), [scoped, filter]);
  const stats = useMemo(() => ({
    active: scoped.filter(plan => matchesPlanFilter(plan, 'active')).length,
    attention: scoped.filter(plan => matchesPlanFilter(plan, 'attention')).length,
    completed: scoped.filter(plan => derivePlanPhase(plan) === 'completed').length,
    blocked: scoped.filter(plan => ['blocked', 'partial', 'failed'].includes(derivePlanPhase(plan))).length
  }), [scoped]);
  const projectName = (plan: WorkPlan) => plan.projectId ? (projects.find(project => project.id === plan.projectId)?.name || '工作文件夹') : '未绑定项目';

  const primaryAction = (plan: WorkPlan) => {
    const phase = derivePlanPhase(plan);
    if (phase === 'attention') return { label: '处理审批', run: () => { const step = nextStep(plan); if (step?.ticketId && onOpenTicket) onOpenTicket(step.ticketId); else onOpen(plan.id); } };
    if (['failed', 'partial', 'cancelled'].includes(plan.status) && !plan.replannedTo) return { label: '重新规划', run: () => onOpen(plan.id) };
    return { label: '查看', run: () => onOpen(plan.id) };
  };

  const planRow = (plan: WorkPlan) => {
    const phase = derivePlanPhase(plan);
    const progress = planProgress(plan);
    const action = primaryAction(plan);
    return <article key={plan.id} className="plan-row" data-plan-id={plan.id}>
      <button type="button" className="plan-row-main" onClick={() => onOpen(plan.id)} aria-label={`打开计划：${plan.goal}`}>
        <span className="plan-row-top">
          <strong className="plan-row-title">{plan.goal}</strong>
          <StatusPill tone={planPhaseTone(phase)} dot>{PLAN_PHASE_LABELS[phase]}</StatusPill>
        </span>
        <span className="plan-row-progress">
          <span className="plan-progress-track" aria-hidden="true"><i style={{ width: `${progress.percent}%` }} /></span>
          <span className="plan-row-step ui-num">第 {Math.min(progress.current + 1, Math.max(progress.total, 1))}/{progress.total || plan.totalSteps} 步</span>
        </span>
        <span className="plan-row-meta">
          <span>{planSummaryLine(plan)}</span>
          <span>{projectName(plan)}</span>
          <time className="ui-num">{formatTime(plan.updatedAt)}</time>
        </span>
      </button>
      <div className="plan-row-actions">
        <button type="button" className="sa-button" onClick={action.run}>{action.label}</button>
      </div>
    </article>;
  };

  const boardColumn = (column: typeof PLAN_BOARD_COLUMNS[number]) => {
    const items = filtered.filter(plan => column.phases.includes(derivePlanPhase(plan)));
    return <section key={column.id} className="plan-board-column" aria-label={column.label} data-column={column.id}>
      <header className="plan-board-head">
        <strong>{column.label}</strong>
        <span className="ui-num">{items.length}</span>
      </header>
      <div className="plan-board-cards">
        {items.length ? items.map(plan => {
          const phase = derivePlanPhase(plan);
          const progress = planProgress(plan);
          const upcoming = nextStep(plan);
          return <button type="button" key={plan.id} className="plan-board-card" onClick={() => onOpen(plan.id)} aria-label={`打开计划：${plan.goal}`}>
            <span className="plan-board-card-top"><strong>{plan.goal}</strong><StatusPill tone={planPhaseTone(phase)}>{PLAN_PHASE_LABELS[phase]}</StatusPill></span>
            <span className="plan-progress-track" aria-hidden="true"><i style={{ width: `${progress.percent}%` }} /></span>
            <span className="plan-board-card-meta">
              <span className="ui-num">第 {Math.min(progress.current + 1, Math.max(progress.total, 1))}/{progress.total || plan.totalSteps} 步</span>
              {upcoming ? <span>{executorName(upcoming.executorId)}</span> : null}
            </span>
            <span className="plan-board-card-foot"><span>{projectName(plan)}</span><time className="ui-num">{formatTime(plan.updatedAt)}</time></span>
          </button>;
        }) : <p className="plan-board-empty">这一列暂时没有计划。</p>}
      </div>
    </section>;
  };

  return <section className="sa-page plan-page">
    <PageHeader
      eyebrow="交付计划"
      title="计划"
      description="把多步工作拆成可验收的计划，按依赖推进"
      actions={<button type="button" className="sa-button sa-primary" onClick={() => onNew(projectId || undefined)}><Plus size={15} />新建计划</button>}
    />
    <div className="plan-stack">
      <StatStrip label="计划统计" items={[
        { label: '进行中', value: stats.active, tone: 'accent' },
        { label: '待你确认', value: stats.attention, tone: stats.attention ? 'warning' : 'neutral' },
        { label: '已完成', value: stats.completed, tone: 'success' },
        { label: '受阻', value: stats.blocked, tone: stats.blocked ? 'danger' : 'neutral' }
      ]} />
      <FilterBar
        label="筛选计划"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'all', label: '全部', count: scoped.length },
          { value: 'active', label: '进行中', count: scoped.filter(plan => matchesPlanFilter(plan, 'active')).length },
          { value: 'attention', label: '需要你', count: stats.attention },
          { value: 'ended', label: '已结束', count: scoped.filter(plan => matchesPlanFilter(plan, 'ended')).length }
        ]}
      >
        <label className="plan-select-label">
          <span>项目</span>
          <select value={projectId} aria-label="按项目筛选" onChange={event => setProjectId(event.target.value)}>
            <option value="">全部项目</option>
            {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </label>
        <div className="plan-view-toggle" role="group" aria-label="视图切换">
          <button type="button" className={viewMode === 'list' ? 'is-active' : ''} aria-pressed={viewMode === 'list'} onClick={() => changeView('list')}>列表</button>
          <button type="button" className={viewMode === 'board' ? 'is-active' : ''} aria-pressed={viewMode === 'board'} onClick={() => changeView('board')}>看板</button>
        </div>
        <button type="button" className="sa-icon" aria-label="刷新计划" title="刷新计划" onClick={() => { void load(true); notify('计划列表已刷新'); }}><RefreshCw size={15} /></button>
      </FilterBar>
      {loading ? <div className="plan-state" role="status" aria-busy="true"><span className="sa-thinking-dot" /><span>正在加载计划…</span></div>
        : error ? <div className="plan-state plan-state-error" role="alert">
            <AlertTriangle size={20} />
            <strong>计划列表加载失败</strong>
            <p>{error}</p>
            <button type="button" className="sa-button" onClick={() => void load()}><RefreshCw size={14} />重试</button>
          </div>
        : !scoped.length ? <div className="plan-empty-card">
            <EmptyState
              icon={ListChecks}
              title="还没有计划"
              description="还没有计划。把一个多步目标交给 Lagent 拆解，每一步都可以验收。"
              action={<button type="button" className="sa-button sa-primary" onClick={() => onNew(projectId || undefined)}><Plus size={15} />新建计划</button>}
            />
          </div>
        : !filtered.length ? <div className="plan-empty-card">
            <EmptyState icon={ListChecks} title="没有符合条件的计划" description="换个筛选条件，或者新建一个计划。" action={<button type="button" className="sa-button" onClick={() => { setFilter('all'); setProjectId(''); }}>清除筛选</button>} />
          </div>
        : viewMode === 'list'
          ? <div className="plan-list" role="list" aria-label="计划列表">{filtered.map(planRow)}</div>
          : <div className="plan-board" role="group" aria-label="计划看板（只读，拖拽不改状态）">{PLAN_BOARD_COLUMNS.map(boardColumn)}</div>}
    </div>
  </section>;
}
