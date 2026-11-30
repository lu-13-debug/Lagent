// --wait 只做轮询，不假设成功：超时就返回当前状态，让调用方自己判断。
const TERMINAL = new Set(['completed', 'failed', 'blocked', 'cancelled', 'rejected', 'awaiting_review']);

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function waitForTicket(client, id, { timeoutMs = 600_000, intervalMs = 1000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let ticket = null;
  while (Date.now() < deadline) {
    const result = await client.request(`/work/tickets/${encodeURIComponent(id)}`);
    ticket = result.ticket || null;
    if (ticket && TERMINAL.has(ticket.status)) return { ticket, timedOut: false };
    await sleep(intervalMs);
  }
  if (!ticket) {
    const result = await client.request(`/work/tickets/${encodeURIComponent(id)}`);
    ticket = result.ticket || null;
  }
  return { ticket, timedOut: true };
}
