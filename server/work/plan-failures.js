// 汇总失败清单：从直接依赖向上追到根因，相同原因只保留一次。
const BROKEN = new Set(['failed', 'blocked', 'cancelled']);
const MAX_DEPTH = 8;
const MAX_REASON = 300;

export function failureNoteOf({ steps = [], tickets = [], dependsOn = [], limit = 12 } = {}) {
  const lines = [];
  const visited = new Set();
  const reasons = new Set();
  const visit = (index, depth = 0) => {
    if (!Number.isInteger(index) || index < 0 || depth > MAX_DEPTH || visited.has(index)) return;
    visited.add(index);
    const step = steps[index];
    const ticket = tickets[index];
    if (!step || !ticket) return;
    if (BROKEN.has(ticket.status)) {
      const reason = String(ticket.summary || ticket.status).trim().slice(0, MAX_REASON);
      if (reason && !reasons.has(reason)) {
        reasons.add(reason);
        lines.push(`第 ${index + 1} 步「${step.title || ''}」：${reason}`);
      }
    }
    for (const dep of step.dependsOn || []) visit(dep, depth + 1);
  };
  (Array.isArray(dependsOn) ? dependsOn : []).forEach(index => visit(index));
  if (!lines.length) return '';
  return `【未完成步骤】${lines.slice(0, limit).join('；')}。请明确写出哪些部分没有做成、原因是什么，不要把未完成的步骤算作已完成。\n\n`;
}
