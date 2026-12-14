// 会话内用量投影：只聚合已有 work-usage 行与工单归属，不新建表。
// 一次打开会话就能回答「这一轮、这次任务花了多少」，而不是去全局用量页里翻。
const integer = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const number = value => Number.isFinite(value) && value >= 0 ? value : 0;
const text = value => typeof value === 'string' ? value.replace(/[\r\n]/g, '').slice(0, 200) : '';

const counters = () => ({
  calls: 0, tokensIn: 0, tokensOut: 0, cacheReadTokens: 0, cacheWriteTokens: 0,
  totalTokens: 0, durationMs: 0, costEstimate: 0
});

function add(target, row) {
  const tokensIn = integer(row.tokensIn);
  const tokensOut = integer(row.tokensOut);
  target.calls += integer(row.calls);
  target.tokensIn += tokensIn;
  target.tokensOut += tokensOut;
  target.cacheReadTokens += integer(row.cacheReadTokens);
  target.cacheWriteTokens += integer(row.cacheWriteTokens);
  target.totalTokens += integer(row.totalTokens) || tokensIn + tokensOut;
  target.durationMs += integer(row.durationMs);
  target.costEstimate += number(row.costEstimate);
  return target;
}

const losingCost = total => Math.round(total.costEstimate * 1e6) / 1e6;

function turnMapOf(conversation) {
  const map = new Map();
  const turns = Array.isArray(conversation?.turns) ? conversation.turns : [];
  for (const turn of turns) {
    for (const run of Array.isArray(turn.runs) ? turn.runs : []) {
      if (run?.ticketId) map.set(run.ticketId, { turnId: turn.id, role: run.role, agentId: run.agentId });
    }
    if (turn.synthesisTicketId) {
      map.set(turn.synthesisTicketId, { turnId: turn.id, role: 'synthesis', agentId: turn.synthesisAgentId || 'model' });
    }
  }
  return map;
}

/**
 * @param {object} input
 * @param {object} input.conversation 会话原始行（含 turns）
 * @param {Array<object>} input.tickets 会话内工单
 * @param {Array<object>} input.usageRows work-usage 行
 */
export function conversationUsage({ conversation, tickets = [], usageRows = [] } = {}) {
  const conversationId = text(conversation?.id);
  const ticketIds = new Set((Array.isArray(conversation?.ticketIds) ? conversation.ticketIds : []).map(id => text(id)).filter(Boolean));
  for (const ticket of tickets) if (ticket?.id) ticketIds.add(text(ticket.id));
  const ticketById = new Map(tickets.filter(ticket => ticket?.id).map(ticket => [ticket.id, ticket]));
  const runInfo = turnMapOf(conversation);
  const usageByTicket = new Map();
  const total = counters();

  for (const row of usageRows) {
    const ticketId = text(row?.ticketId);
    if (!ticketId || !ticketIds.has(ticketId)) continue;
    if (!usageByTicket.has(ticketId)) usageByTicket.set(ticketId, { rows: [], total: counters(), recordedAt: '' });
    const bucket = usageByTicket.get(ticketId);
    bucket.rows.push(row);
    add(bucket.total, row);
    if (typeof row.recordedAt === 'string' && row.recordedAt > bucket.recordedAt) bucket.recordedAt = row.recordedAt;
    add(total, row);
  }

  // 一轮里可能出现同一工单被多次引用；任务按工单去重，避免重复计数。
  const turns = [];
  const turnById = new Map();
  const knownTurns = Array.isArray(conversation?.turns) ? conversation.turns : [];
  const ensureTurn = (turnId, turn) => {
    if (!turnById.has(turnId)) {
      const created = {
        id: turnId,
        index: Number.isSafeInteger(turn?.index) ? turn.index : turns.length,
        prompt: text(turn?.prompt) || '',
        mode: text(turn?.mode) || 'auto',
        createdAt: turn?.createdAt || '',
        total: counters(),
        tasks: []
      };
      turnById.set(turnId, created);
      turns.push(created);
    }
    return turnById.get(turnId);
  };
  for (const turn of knownTurns) ensureTurn(text(turn?.id) || `turn-${turns.length}`, turn);

  const seenTickets = new Set();
  const taskOf = (ticketId, fallback = {}) => {
    if (!ticketId || seenTickets.has(ticketId)) return null;
    seenTickets.add(ticketId);
    const ticket = ticketById.get(ticketId) || {};
    const info = runInfo.get(ticketId) || {};
    const bucket = usageByTicket.get(ticketId) || { rows: [], total: counters(), recordedAt: '' };
    const turn = ensureTurn(text(ticket.turnId) || text(info.turnId) || 'turn-unassigned');
    const task = {
      ticketId,
      agentId: text(ticket.agentId) || text(info.agentId) || text(ticket.executor) || text(fallback.agentId) || 'lagent',
      role: text(ticket.role) || text(info.role) || text(fallback.role) || 'answer',
      title: text(ticket.title) || text(fallback.title) || '',
      status: text(ticket.status) || 'unknown',
      executor: text(ticket.executor),
      model: text(bucket.rows.find(row => text(row.model))?.model),
      ...bucket.total,
      startedAt: ticket.createdAt || '',
      endedAt: ticket.updatedAt || '',
      usageAt: bucket.recordedAt
    };
    add(turn.total, task);
    turn.tasks.push(task);
    return task;
  };

  for (const turn of knownTurns) {
    for (const run of Array.isArray(turn.runs) ? turn.runs : []) taskOf(text(run?.ticketId), { agentId: run?.agentId, role: run?.role });
    if (turn.synthesisTicketId) taskOf(text(turn.synthesisTicketId), { agentId: turn.synthesisAgentId || 'model', role: 'synthesis' });
  }
  for (const ticket of tickets) taskOf(text(ticket?.id));

  const byAgent = new Map();
  const byModel = new Map();
  for (const turn of turns) {
    for (const task of turn.tasks) {
      if (!byAgent.has(task.agentId)) byAgent.set(task.agentId, { agentId: task.agentId, ...counters() });
      add(byAgent.get(task.agentId), task);
      const model = task.model || '未标注模型';
      if (!byModel.has(model)) byModel.set(model, { model, ...counters() });
      add(byModel.get(model), task);
    }
  }

  turns.sort((left, right) => left.index - right.index);
  const list = rows => rows.map(row => ({ ...row, costEstimate: losingCost(row) }));
  return {
    conversationId,
    total: { ...total, costEstimate: losingCost(total) },
    turns: turns.map(turn => ({ ...turn, total: { ...turn.total, costEstimate: losingCost(turn.total) } })),
    byAgent: list([...byAgent.values()]).sort((left, right) => right.totalTokens - left.totalTokens),
    byModel: list([...byModel.values()]).sort((left, right) => right.totalTokens - left.totalTokens),
    // 执行器只在回报了单价/费用时才计入；没有回报就是 0，不按未知单价猜。
    note: 'Token 来自执行器回报；费用只在执行器给出时计入，否则按 0 显示。'
  };
}
