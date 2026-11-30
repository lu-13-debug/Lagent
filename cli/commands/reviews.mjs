import { intFlag, stringFlag } from '../lib/args.mjs';
import { CliError } from '../lib/client.mjs';

function scopeOf(flags) {
  const workspaceId = stringFlag(flags, 'workspace', '');
  const threadId = stringFlag(flags, 'thread', '');
  if (!workspaceId && !threadId) throw new CliError('需要 --workspace <id> 或 --thread <id>', { code: 'USAGE' });
  return { ...(workspaceId ? { workspaceId } : {}), ...(threadId ? { threadId } : {}) };
}

export async function reviews({ client, positionals, flags, output }) {
  const action = positionals[1] || 'list';
  if (action === 'list') {
    const result = await client.request('/work/reviews', {
      query: { ...scopeOf(flags), status: stringFlag(flags, 'status', '') }
    });
    const rows = result.reviews || [];
    output.ok({ reviews: rows }, value => {
      if (!value.reviews.length) { output.line('还没有批注。'); return; }
      for (const row of value.reviews) {
        output.line(`${row.status}\t${row.file}:${row.line}\t${row.body.slice(0, 80)}${row.sentAt ? '\t已发送' : ''}`);
      }
    });
    return;
  }
  if (action === 'prompt') {
    const result = await client.request('/work/reviews/prompt', { query: scopeOf(flags) });
    output.ok(result, value => output.line(value.prompt || '没有待发送的批注。'));
    return;
  }
  if (action === 'send') {
    const result = await client.request('/work/reviews/send', {
      method: 'POST',
      body: { ...scopeOf(flags), ...(stringFlag(flags, 'executor', '') ? { executorId: stringFlag(flags, 'executor', '') } : {}) }
    });
    output.ok(result, value => {
      output.line(`已发送 ${value.count} 条批注${value.ticketId ? `，工单 ${value.ticketId}` : ''}。`);
    });
    return;
  }
  if (action === 'add') {
    const file = stringFlag(flags, 'file', '');
    const line = intFlag(flags, 'line', 0);
    const body = stringFlag(flags, 'body', '') || positionals.slice(2).join(' ').trim();
    if (!file || !line || !body) throw new CliError('需要 --file、--line 和 --body', { code: 'USAGE' });
    const result = await client.request('/work/reviews', {
      method: 'POST',
      body: { ...scopeOf(flags), file, line, side: stringFlag(flags, 'side', 'new'), body }
    });
    output.ok({ review: result.review }, value => output.line(`已添加批注 ${value.review.id}：${value.review.file}:${value.review.line}`));
    return;
  }
  if (['resolve', 'reopen', 'delete'].includes(action)) {
    const id = positionals[2];
    if (!id) throw new CliError(`用法：lagent reviews ${action} <reviewId>`, { code: 'USAGE' });
    if (action === 'delete') {
      const result = await client.request(`/work/reviews/${encodeURIComponent(id)}`, { method: 'DELETE' });
      output.ok(result, value => output.line(`已删除批注 ${value.id}。`));
      return;
    }
    const result = await client.request(`/work/reviews/${encodeURIComponent(id)}`, {
      method: 'PATCH', body: { status: action === 'resolve' ? 'resolved' : 'open' }
    });
    output.ok({ review: result.review }, value => output.line(`批注 ${value.review.id} 现在是 ${value.review.status}。`));
    return;
  }
  throw new CliError(`未知子命令：reviews ${action}`, { code: 'USAGE' });
}
