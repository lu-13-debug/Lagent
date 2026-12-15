// 办公交付物收尾：工单完成后重新打开 deliverables；不合格时标 attention，不把整单改成失败。
import { inspectDeliverables } from './office-profile.js';

const MAX_REASONS = 3;

export function officeReviewReasons(manifest) {
  const rows = Array.isArray(manifest?.deliverables) ? manifest.deliverables : [];
  return rows
    .filter(entry => entry.status === 'needs_review')
    .flatMap(entry => (Array.isArray(entry.reasons) && entry.reasons.length ? entry.reasons : [entry.name]))
    .filter(reason => typeof reason === 'string' && reason)
    .slice(0, MAX_REASONS);
}

export function watchOfficeDelivery({ ticket, project, readTicket, readControl, writeTicket, review, now = () => new Date().toISOString() } = {}) {
  if (!ticket?.id || !project || project.workspaceProfile !== 'office') return;
  return inspectDeliverables(project.path)
    .then(manifest => {
      if (manifest.status !== 'needs_review') return;
      const stored = readTicket(ticket.id);
      if (!stored || stored.status !== 'completed') return;
      const current = { ...stored, ...(readControl?.(ticket.id) || {}) };
      const reasons = officeReviewReasons(manifest);
      if (!reasons.length) return;
      const summary = `交付物需复核：${reasons.join('；').slice(0, 160)}`;
      writeTicket({ ...current, stage: 'verify', summary, updatedAt: now(), attention: review(summary) });
    })
    .catch(() => { /* 交付物复核失败不改变工单状态，用户仍可手动检查。 */ });
}
