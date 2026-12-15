// 撤销低风险自动选择：只允许未启动工单退回 awaiting_review，绝不终止已启动的进程。
import { workError } from './domain.js';

const STARTED_STATUSES = new Set(['working', 'completed', 'failed', 'blocked', 'cancelled']);
const STARTED_ASSIGNMENT_STATUSES = new Set(['working', 'completed', 'failed', 'blocked', 'cancelled']);

function pendingReview(stamp) {
  return {
    question: '自动选择已撤销，请确认是否继续这一步。',
    createdAt: stamp,
    options: [
      { id: 'approve', label: '确认继续', action: 'approve' },
      { id: 'reject', label: '退回', action: 'reject' }
    ]
  };
}

export function undoAutoDecision({
  ticketId,
  reason = '',
  ticket,
  assignments = [],
  log,
  rules,
  ownerId = 'local',
  write,
  publicView = value => value,
  cancelEffects = null,
  audit = () => {},
  now = () => new Date().toISOString()
} = {}) {
  if (!ticket) throw workError('工单不存在', 404);
  const stamp = now();
  const event = ticket.autoDecisionId ? log?.get?.(ticket.autoDecisionId) : null;
  if (!event || !event.ruleId || !event.autoAction || event.applied !== true) {
    throw Object.assign(workError('没有可撤销的自动选择', 409), { code: 'NO_AUTO_DECISION' });
  }
  if (event.ownerId !== ownerId) {
    audit(ticket.id, 'decision-auto', 'auto', 'denied', '无权撤销其他账号的自动选择');
    throw Object.assign(workError('无权撤销其他账号的自动选择', 403), { code: 'AUTO_DECISION_FORBIDDEN' });
  }
  if (event.cancelled === true) {
    return { ticket: publicView(ticket), event, cancelled: false, alreadyCancelled: true, rule: null };
  }
  const started = STARTED_STATUSES.has(ticket.status)
    || assignments.some(row => row && (row.startedAt || STARTED_ASSIGNMENT_STATUSES.has(row.status)));
  if (started) {
    const message = '撤销太晚：工单已经启动，不能撤销这次自动选择';
    audit(ticket.id, 'decision-auto', 'auto', 'too_late', message);
    throw Object.assign(workError(message, 409), { code: 'AUTO_DECISION_TOO_LATE' });
  }
  const cleanReason = typeof reason === 'string' && reason.trim()
    ? reason.trim().slice(0, 120)
    : '用户撤销自动选择';
  let rule = null;
  if (rules && typeof rules.adjustConfidence === 'function') {
    try { rule = rules.adjustConfidence(event.ruleId, { delta: -0.15 }); }
    catch { rule = null; }
  }
  const updated = log.update(event.id, {
    cancelled: true,
    cancelledAt: stamp,
    cancelReason: cleanReason,
    outcome: 'cancelled'
  });
  if (cancelEffects) {
    try { cancelEffects(); } catch { /* 取消失效的排队效果不影响撤销记录。 */ }
  }
  let nextTicket = publicView(ticket);
  if (ticket.status !== 'awaiting_review') {
    const next = {
      ...ticket,
      status: 'awaiting_review',
      stage: 'approval',
      summary: '已撤销自动选择，等待确认',
      attention: pendingReview(stamp),
      lastAction: 'undo_auto',
      updatedAt: stamp
    };
    nextTicket = write(next);
  }
  audit(ticket.id, 'decision-auto', 'auto', 'cancelled', `${event.id} ${cleanReason}`);
  return { ticket: nextTicket, event: updated, cancelled: true, alreadyCancelled: false, rule };
}
