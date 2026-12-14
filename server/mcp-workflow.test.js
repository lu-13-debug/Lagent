import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { registerMcpRoutes } from './work/mcp.js';

function createEngine() {
  const tickets = new Map();
  const calls = [];
  return {
    calls,
    tickets,
    bootstrap: () => ({ tickets: [...tickets.values()], attention: [], agents: [{ id: 'model', status: 'available' }], plans: [] }),
    detail: id => {
      const ticket = tickets.get(id);
      if (!ticket) { const error = new Error('工单不存在'); error.status = 404; throw error; }
      return { ticket, reports: [{ id: `r-${id}`, summary: '完成', artifacts: { report: { summary: 'ok' } } }] };
    },
    command: input => {
      calls.push(['command', input]);
      // 模拟真实引擎：MCP 发起的任务默认落在等待审批，低风险才自动排队。
      const ticket = { id: `t${tickets.size + 1}`, title: input.text, status: 'awaiting_review', approvalSnapshot: { requestId: 'req-1', risk: 'medium' } };
      tickets.set(ticket.id, ticket);
      return ticket;
    },
    action: (id, action) => { calls.push(['action', id, action]); return { id, status: 'working' }; },
    auditExternal: (...args) => calls.push(['audit', ...args])
  };
}

async function fixture(t) {
  const engine = createEngine();
  const owner = { token: 'B'.repeat(43), id: 'device-mcp' };
  const gateway = {
    authenticateRequest(req, { ownerId }) {
      if (req.headers.authorization !== `Bearer ${owner.token}` || ownerId !== 'local') { const error = new Error('设备认证失败'); error.status = 401; throw error; }
      return owner;
    }
  };
  const app = express();
  app.use(express.json());
  registerMcpRoutes(app, { engine, gateway, ownerId: 'local' });
  app.use((error, _req, res, _next) => res.status(error.status || 400).json({ error: error.message }));
  const server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  let nextId = 1;
  const rpc = async (method, params) => {
    const body = await (await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${owner.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) })
    })).json();
    return body;
  };
  const call = async (name, args = {}) => {
    const body = await rpc('tools/call', { name, arguments: args });
    if (body.error) throw Object.assign(new Error(body.error.message), { code: body.error.code });
    return JSON.parse(body.result.content[0].text);
  };
  return { engine, rpc, call };
}

test('外部 MCP 客户端完成「建任务 → 查状态 → 取产物 → 请求审批」', async t => {
  const f = await fixture(t);
  const created = await f.call('work_send_command', { text: '整理本周评审纪要' });
  assert.equal(created.ticket.status, 'awaiting_review');
  assert.equal(f.engine.calls[0][1].origin, 'mcp');

  const status = await f.call('work_get_ticket', { id: created.ticket.id });
  assert.equal(status.ticket.status, 'awaiting_review');

  const artifacts = await f.call('work_artifact_read', { id: created.ticket.id });
  assert.ok(artifacts.artifacts.report);

  const requested = await f.call('work_request_approval', { id: created.ticket.id, note: '客户在等' });
  assert.equal(requested.requested, true);
  assert.equal(requested.ticket.status, 'awaiting_review');
  assert.equal(requested.approval.requestId, 'req-1');
  assert.match(requested.message, /不能代签/);
  assert.equal(f.engine.calls.some(call => call[0] === 'action'), false, '请求审批不触发任何工单动作');

  const blocked = await f.rpc('tools/call', { name: 'work_ticket_action', arguments: { id: created.ticket.id, action: 'approve' } });
  assert.equal(blocked.error.code, 403);
  assert.match(blocked.error.message, /不能批准/);
});

test('MCP 只暴露任务与产物工具，不暴露文件读写或终端', async t => {
  const f = await fixture(t);
  const names = (await f.rpc('tools/list')).result.tools.map(tool => tool.name);
  for (const expected of ['work_send_command', 'work_get_ticket', 'work_artifact_read', 'work_request_approval']) assert.ok(names.includes(expected), expected);
  for (const name of names) assert.doesNotMatch(name, /file|read_file|write_file|shell|terminal|command_run|exec/i);
});

test('已完成工单再请求审批返回 409，而不是假装还能等审批', async t => {
  const f = await fixture(t);
  const created = await f.call('work_send_command', { text: '写周报' });
  f.engine.tickets.get(created.ticket.id).status = 'completed';
  await assert.rejects(f.call('work_request_approval', { id: created.ticket.id }), error => error.code === 409);
});
