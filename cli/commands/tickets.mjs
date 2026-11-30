import { boolFlag, intFlag, stringFlag } from '../lib/args.mjs';
import { CliError } from '../lib/client.mjs';
import { waitForTicket } from '../lib/wait.mjs';

function printTicket(output, ticket) {
  output.line(`${ticket.id}\t${ticket.status}\t${ticket.title || ticket.summary || ''}`);
  if (ticket.summary && ticket.title) output.line(`摘要：${ticket.summary}`);
  if (ticket.worktreeBranch) output.line(`工作区：${ticket.worktreeBranch}`);
}

export async function tickets({ client, positionals, flags, output }) {
  const action = positionals[1] || 'list';
  if (action === 'list') {
    const bootstrap = await client.request('/work/bootstrap');
    const status = stringFlag(flags, 'status', '');
    const limit = intFlag(flags, 'limit', 30);
    const rows = (bootstrap.tickets || []).filter(ticket => !status || ticket.status === status).slice(0, limit);
    output.ok({ tickets: rows }, value => {
      if (!value.tickets.length) { output.line(status ? `没有状态为 ${status} 的工单。` : '还没有工单。'); return; }
      for (const ticket of value.tickets) printTicket(output, ticket);
    });
    return;
  }
  if (action === 'get') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent tickets get <ticketId>', { code: 'USAGE' });
    const detail = await client.request(`/work/tickets/${encodeURIComponent(id)}`);
    output.ok(detail, value => {
      const ticket = value.ticket;
      output.line(`${ticket.id} · ${ticket.status} · ${ticket.title}`);
      if (ticket.summary) output.line(ticket.summary);
      if (ticket.worktreeBranch) output.line(`工作区 ${ticket.worktreeBranch}`);
      for (const report of value.reports || []) output.line(`- ${report.kind}: ${report.summary || ''}`);
    });
    return;
  }
  if (action === 'create') {
    const text = stringFlag(flags, 'command', '') || stringFlag(flags, 'text', '') || positionals.slice(2).join(' ').trim();
    if (!text) throw new CliError('需要 --command "要做什么"（或 --text）', { code: 'USAGE' });
    const body = {
      text,
      ...(stringFlag(flags, 'project', '') ? { projectId: stringFlag(flags, 'project', '') } : {}),
      ...(stringFlag(flags, 'executor', '') ? { executorId: stringFlag(flags, 'executor', '') } : {})
    };
    const result = await client.request('/work/command', { method: 'POST', body });
    let ticket = result.ticket;
    if (boolFlag(flags, 'wait') && ticket?.id) {
      const waited = await waitForTicket(client, ticket.id, {
        timeoutMs: intFlag(flags, 'timeout', 600) * 1000,
        intervalMs: intFlag(flags, 'interval', 1) * 1000
      });
      ticket = waited.ticket || ticket;
      output.ok({ ticket, timedOut: waited.timedOut }, value => {
        printTicket(output, value.ticket);
        if (value.timedOut) output.line('等待超时：工单仍在执行或等待确认，状态如上，不能当成已完成。');
      });
      return;
    }
    output.ok({ ticket }, value => printTicket(output, value.ticket));
    return;
  }
  if (['approve', 'reject', 'stop', 'retry', 'resume', 'skip'].includes(action)) {
    const id = positionals[2];
    if (!id) throw new CliError(`用法：lagent tickets ${action} <ticketId>`, { code: 'USAGE' });
    const decision = stringFlag(flags, 'decision', '');
    const mapped = action === 'approve' && (decision === 'deny' || decision === 'reject') ? 'reject' : action;
    const result = await client.request(`/work/tickets/${encodeURIComponent(id)}/actions`, { method: 'POST', body: { action: mapped } });
    output.ok({ ticket: result.ticket }, value => printTicket(output, value.ticket));
    return;
  }
  if (action === 'action') {
    const id = positionals[2];
    const name = positionals[3];
    if (!id || !name) throw new CliError('用法：lagent tickets action <ticketId> <approve|reject|stop|retry|resume|skip>', { code: 'USAGE' });
    const result = await client.request(`/work/tickets/${encodeURIComponent(id)}/actions`, { method: 'POST', body: { action: name } });
    output.ok({ ticket: result.ticket }, value => printTicket(output, value.ticket));
    return;
  }
  throw new CliError(`未知子命令：tickets ${action}`, { code: 'USAGE' });
}

export async function runs({ client, positionals, flags, output }) {
  const action = positionals[1] || 'list';
  if (action === 'list') {
    const result = await client.request('/work/runs', { query: { limit: intFlag(flags, 'limit', 20) } });
    output.ok(result, value => {
      for (const run of value.runs || []) output.line(`${run.id}\t${run.status}\t${run.goal || run.title || ''}`);
    });
    return;
  }
  if (action === 'create') {
    const goal = stringFlag(flags, 'goal', '') || positionals.slice(2).join(' ').trim();
    if (!goal) throw new CliError('需要 --goal "目标"', { code: 'USAGE' });
    const result = await client.request('/work/runs', {
      method: 'POST',
      body: { goal, ...(stringFlag(flags, 'project', '') ? { projectId: stringFlag(flags, 'project', '') } : {}) }
    });
    output.ok(result, value => output.line(`${value.run?.id || ''}\t${value.run?.status || ''}\t${value.run?.goal || goal}`));
    return;
  }
  if (action === 'get') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent runs get <runId>', { code: 'USAGE' });
    const result = await client.request(`/work/runs/${encodeURIComponent(id)}`);
    output.ok(result, value => {
      const run = value.run || {};
      output.line(`${run.id} · ${run.status} · ${run.goal || ''}`);
      for (const step of run.steps || []) output.line(`- [${step.status}] ${step.role || ''} ${step.title || ''}`);
    });
    return;
  }
  if (action === 'approve') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent runs approve <runId> [--decision approve|deny]', { code: 'USAGE' });
    const decision = stringFlag(flags, 'decision', 'approve') === 'deny' ? 'deny' : 'approve';
    const result = await client.request(`/work/runs/${encodeURIComponent(id)}/approve`, { method: 'POST', body: { decision } });
    output.ok(result, value => output.line(`${value.run?.id || id}\t${value.run?.status || ''}`));
    return;
  }
  if (action === 'cancel') {
    const id = positionals[2];
    if (!id) throw new CliError('用法：lagent runs cancel <runId>', { code: 'USAGE' });
    const result = await client.request(`/work/runs/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} });
    output.ok(result, value => output.line(`${value.run?.id || id}\t${value.run?.status || ''}`));
    return;
  }
  throw new CliError(`未知子命令：runs ${action}`, { code: 'USAGE' });
}
