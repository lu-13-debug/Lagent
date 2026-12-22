// 项目卡指标聚合：只读现有 project-chat / ticket / work-usage，不新增存储。
const numberOrZero = value => (Number.isFinite(Number(value)) ? Number(value) : 0);

function roundCost(value) {
  return Math.round(value * 1e6) / 1e6;
}

const stampOf = row => String(row?.updatedAt || row?.createdAt || '');

/**
 * 聚合项目卡的最近 Agent、用量/成本/用时、待审批与授权摘要。
 * 缺失字段返回空字符串或 0，由界面显示为「—」，不编造数据。
 */
export function projectMetrics(db, project, chats, tickets, enriched) {
  const chatIds = new Set(chats.map(chat => chat.id));
  const projectTickets = tickets.filter(ticket => ticket && (
    (typeof ticket.projectChatId === 'string' && ticket.projectChatId && chatIds.has(ticket.projectChatId))
    || ticket.projectId === project.id
  ));
  const ticketIds = new Set(projectTickets.map(ticket => ticket.id));
  let recentAgent = '';
  let recentAgentAt = '';
  for (const chat of enriched) {
    const chatStamp = stampOf(chat);
    const ticketStamp = String(chat.lastTicketAt || '');
    const usingTicket = ticketStamp > chatStamp;
    const at = usingTicket ? ticketStamp : chatStamp;
    const executor = usingTicket && chat.lastTicketExecutor ? chat.lastTicketExecutor : chat.executorId;
    if (at > recentAgentAt && executor) {
      recentAgentAt = at;
      recentAgent = String(executor).slice(0, 60);
    }
  }
  const usageRows = db.list('work-usage').filter(row => row && (
    row.projectId === project.id || (typeof row.ticketId === 'string' && ticketIds.has(row.ticketId))
  ));
  let totalTokens = 0;
  let costEstimate = 0;
  let calls = 0;
  let usageDurationMs = 0;
  for (const row of usageRows) {
    const total = numberOrZero(row.totalTokens);
    totalTokens += total > 0 ? total : numberOrZero(row.tokensIn) + numberOrZero(row.tokensOut);
    costEstimate += numberOrZero(row.costEstimate);
    calls += numberOrZero(row.calls);
    usageDurationMs += numberOrZero(row.durationMs);
  }
  if (!recentAgent && usageRows.length) {
    const latest = usageRows.reduce((acc, row) => {
      const rowStamp = String(row.createdAt || row.recordedAt || '');
      return (!acc || rowStamp > String(acc.createdAt || acc.recordedAt || '')) ? row : acc;
    }, null);
    if (latest?.executorId) {
      recentAgent = String(latest.executorId).slice(0, 60);
      recentAgentAt = String(latest.createdAt || latest.recordedAt || '');
    }
  }
  let ticketDurationMs = 0;
  let pendingApprovals = 0;
  for (const ticket of projectTickets) {
    if (ticket.status === 'awaiting_review') pendingApprovals += 1;
    const start = Date.parse(ticket.createdAt || '');
    const end = Date.parse(ticket.updatedAt || '');
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) ticketDurationMs += end - start;
  }
  const permissions = chats.map(chat => chat.permission);
  const authorization = permissions.includes('full') ? 'full'
    : permissions.includes('workspace') ? 'workspace'
      : permissions.includes('read') || chats.some(chat => chat.writable === false) ? 'read' : '';
  return {
    recentAgent,
    recentAgentAt,
    pendingApprovals,
    authorization,
    usage: {
      rows: usageRows.length,
      totalTokens,
      costEstimate: roundCost(costEstimate),
      calls,
      durationMs: usageDurationMs > 0 ? usageDurationMs : ticketDurationMs
    }
  };
}
