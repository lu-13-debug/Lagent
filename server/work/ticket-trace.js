// 工单时间线：把执行、报告、用量与事件按时间排序，失败时能直接定位到哪一步。
// 抽离自 engine.js，保持 engine 行数棘轮不增长；依赖由调用方传入，不直接读存储实现。
export function buildTicketTrace(id, { get, related, store, ticketTokensUsed }) {
  const ticket = get(id);
  const assignments = related('assignment', id);
  const reports = related('report', id);
  const usageRows = store.list('work-usage').filter(row => row.ticketId === id);
  const events = store.list('work-event').filter(row => row.ticketId === id);
  const spans = [];
  for (const row of assignments) {
    const started = row.startedAt || row.createdAt || '';
    const ended = row.endedAt || null;
    spans.push({
      kind: 'assignment',
      id: row.id,
      executor: row.executor,
      status: row.status,
      at: started,
      endedAt: ended,
      durationMs: ended && started ? Math.max(0, Date.parse(ended) - Date.parse(started)) : null
    });
  }
  for (const row of reports) {
    spans.push({ kind: 'report', id: row.id, reportKind: row.kind, summary: row.summary, diagnosis: row.diagnosis || null, at: row.createdAt });
  }
  for (const row of usageRows) {
    spans.push({ kind: 'usage', id: row.id, executorId: row.executorId, calls: row.calls || 0, tokens: row.totalTokens || 0, cost: row.costEstimate || 0, at: row.recordedAt });
  }
  for (const row of events) spans.push({ kind: 'event', id: row.id, eventType: row.type, at: row.createdAt });
  spans.sort((left, right) => String(left.at || '').localeCompare(String(right.at || '')));
  const ended = ticket.updatedAt || null;
  const startedAt = ticket.createdAt || null;
  return {
    ticket,
    spans,
    summary: {
      startedAt,
      endedAt: ended,
      durationMs: startedAt && ended ? Math.max(0, Date.parse(ended) - Date.parse(startedAt)) : null,
      assignments: assignments.length,
      reports: reports.length,
      events: events.length,
      calls: usageRows.reduce((sum, row) => sum + (Number.isSafeInteger(row.calls) ? row.calls : 0), 0),
      tokens: ticketTokensUsed(store, id),
      cost: Math.round(usageRows.reduce((sum, row) => sum + (Number.isFinite(row.costEstimate) ? row.costEstimate : 0), 0) * 10000) / 10000
    }
  };
}
