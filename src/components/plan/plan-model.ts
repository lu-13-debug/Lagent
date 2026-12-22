import type { PillTone } from '../../ui';
import type { WorkPlan, WorkPlanStep } from '../../superagent';

export type PlanPhase = 'draft' | 'pending' | 'running' | 'attention' | 'blocked' | 'completed' | 'partial' | 'failed' | 'cancelled' | 'replanned';
export type PlanFilter = 'all' | 'active' | 'attention' | 'ended';
export type PlanViewMode = 'list' | 'board';

export const PLAN_PHASE_LABELS: Record<PlanPhase, string> = {
  draft: '草稿',
  pending: '待开始',
  running: '进行中',
  attention: '需要你',
  blocked: '受阻',
  completed: '已完成',
  partial: '部分完成',
  failed: '失败',
  cancelled: '已取消',
  replanned: '已重规划'
};

const PLAN_STEP_STATUS_LABELS: Record<string, string> = {
  waiting: '等待中',
  queued: '排队中',
  working: '执行中',
  awaiting_review: '需要你',
  blocked: '受阻',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  skipped: '已跳过',
  pending: '待开始',
  missing: '缺失'
};

const DONE_STATUSES = new Set(['completed', 'skipped', 'cancelled']);
const ACTIVE_STEP_STATUSES = new Set(['working', 'queued']);
const ATTENTION_STATUSES = new Set(['awaiting_review']);
const BLOCKED_STATUSES = new Set(['blocked', 'failed']);

export function stepTone(status?: string): PillTone {
  if (status === 'completed' || status === 'skipped') return 'success';
  if (status === 'failed' || status === 'blocked') return 'danger';
  if (status === 'awaiting_review') return 'warning';
  if (status === 'working' || status === 'queued') return 'accent';
  if (status === 'cancelled' || status === 'missing') return 'muted';
  return 'neutral';
}

export function stepStatusLabel(status?: string): string {
  if (!status) return '待开始';
  return PLAN_STEP_STATUS_LABELS[status] || status;
}

export function planPhaseTone(phase: PlanPhase): PillTone {
  if (phase === 'completed') return 'success';
  if (phase === 'running') return 'accent';
  if (phase === 'attention') return 'warning';
  if (phase === 'blocked' || phase === 'failed' || phase === 'partial') return 'danger';
  if (phase === 'cancelled' || phase === 'replanned' || phase === 'draft') return 'muted';
  return 'neutral';
}

export function derivePlanPhase(plan: Pick<WorkPlan, 'status' | 'steps'> & { replannedTo?: string }): PlanPhase {
  if (plan.replannedTo) return 'replanned';
  if (plan.status === 'completed') return 'completed';
  if (plan.status === 'partial') return 'partial';
  if (plan.status === 'failed') return 'failed';
  if (plan.status === 'cancelled') return 'cancelled';
  const statuses = (plan.steps || []).map(step => step.status || 'waiting');
  if (statuses.some(status => ATTENTION_STATUSES.has(status))) return 'attention';
  if (statuses.some(status => BLOCKED_STATUSES.has(status))) return 'blocked';
  if (statuses.some(status => ACTIVE_STEP_STATUSES.has(status) || DONE_STATUSES.has(status))) return 'running';
  return 'pending';
}

export function planProgress(plan: Pick<WorkPlan, 'steps' | 'currentStep' | 'totalSteps'>) {
  const list = plan.steps || [];
  const total = list.length || plan.totalSteps || 0;
  const done = list.filter(step => DONE_STATUSES.has(step.status || '')).length;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const current = list.find(step => !DONE_STATUSES.has(step.status || ''))?.index ?? Math.min(plan.currentStep || 0, Math.max(0, total - 1));
  return { total, done, current, percent };
}

export function nextStep(plan: Pick<WorkPlan, 'steps'>): WorkPlanStep | null {
  const steps = plan.steps || [];
  return steps.find(step => step.status === 'awaiting_review')
    || steps.find(step => step.status === 'working' || step.status === 'queued')
    || steps.find(step => step.status === 'waiting' || !step.status || step.status === 'pending')
    || null;
}

export function canReplan(plan: Pick<WorkPlan, 'status' | 'replannedTo' | 'replanCount'>, capabilities?: { planReplan?: boolean } | null): boolean {
  if (!capabilities?.planReplan) return false;
  if (plan.replannedTo) return false;
  if (!['failed', 'partial', 'cancelled'].includes(plan.status)) return false;
  return (plan.replanCount ?? 0) < 2;
}

export function matchesPlanFilter(plan: WorkPlan, filter: PlanFilter): boolean {
  const phase = derivePlanPhase(plan);
  if (filter === 'all') return true;
  if (filter === 'attention') return phase === 'attention';
  if (filter === 'active') return ['pending', 'running', 'attention', 'blocked'].includes(phase);
  return ['completed', 'partial', 'failed', 'cancelled', 'replanned'].includes(phase);
}

/** 列表/看板只按更新时间与状态展示；看板列只读，不允许拖拽改状态。 */
export const PLAN_BOARD_COLUMNS: { id: string; label: string; phases: PlanPhase[] }[] = [
  { id: 'pending', label: '待开始', phases: ['pending', 'draft'] },
  { id: 'running', label: '进行中', phases: ['running'] },
  { id: 'attention', label: '等待审批', phases: ['attention'] },
  { id: 'done', label: '已完成', phases: ['completed', 'partial'] }
];
