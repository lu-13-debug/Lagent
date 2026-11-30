import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from './index.mjs';

function harness(t, routes) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const calls = [];
  let out = '';
  let err = '';
  const fetchImpl = async (url, options = {}) => {
    const pathname = new URL(String(url)).pathname;
    const method = options.method || 'GET';
    calls.push({ pathname, method, body: options.body ? JSON.parse(options.body) : undefined, headers: options.headers || {} });
    const handler = routes[`${method} ${pathname}`];
    if (!handler) return new Response(JSON.stringify({ error: 'not found', code: 'NOT_FOUND' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    const result = typeof handler === 'function' ? await handler({ pathname, method, body: options.body ? JSON.parse(options.body) : undefined }) : handler;
    return new Response(JSON.stringify(result.body ?? result), { status: result.status || 200, headers: { 'Content-Type': 'application/json', ...(result.headers || {}) } });
  };
  const env = { LAGENT_CLI_SESSION: join(dir, 'session.json'), LAGENT_URL: '', LAGENT_TOKEN: '' };
  const run = async argv => {
    out = '';
    err = '';
    const code = await main(argv, { env, fetchImpl, stdout: { write: chunk => { out += chunk; } }, stderr: { write: chunk => { err += chunk; } } });
    return { code, out, err };
  };
  return { run, calls, dir };
}

test('status --json 输出稳定结构；服务不可达时给出可读错误', async t => {
  const success = harness(t, {
    'GET /api/runtime': { version: '1.3.0', mode: 'local', serviceName: 'Lagent' },
    'GET /api/work/bootstrap': { agents: [{ id: 'codex', name: 'Codex', kind: 'cli', status: 'available' }], tickets: [{ id: 't1', status: 'working' }], policy: { allowedExecutors: ['codex'] } }
  });
  const ok = await success.run(['status', '--json']);
  assert.equal(ok.code, 0);
  const parsed = JSON.parse(ok.out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.result.version, '1.3.0');
  assert.equal(parsed.result.agents.length, 1);
  assert.equal(parsed.result.working, 1);

  const failing = harness(t, {});
  let errText = '';
  const code = await main(['status'], {
    env: { LAGENT_CLI_SESSION: join(failing.dir, 'session.json') },
    fetchImpl: async () => { throw new Error('connect ECONNREFUSED'); },
    stdout: { write() {} },
    stderr: { write(chunk) { errText += chunk; } }
  });
  assert.equal(code, 1);
  assert.match(errText, /^error: CONNECTION_FAILED: 无法连接/);
  assert.doesNotMatch(errText, /\n\s+at /, '不把堆栈抛给用户');
});

test('tickets create --wait 创建并等待到终态', async t => {
  const { run, calls } = harness(t, {
    'POST /api/work/command': { status: 201, body: { ticket: { id: 't1', status: 'queued', title: '修复结算页' } } },
    'GET /api/work/tickets/t1': { ticket: { id: 't1', status: 'completed', title: '修复结算页', summary: '已修复' } }
  });
  const result = await run(['tickets', 'create', '--project', 'p1', '--command', '修复结算页', '--executor', 'codex', '--wait', '--json']);
  assert.equal(result.code, 0);
  const parsed = JSON.parse(result.out);
  assert.equal(parsed.result.ticket.status, 'completed');
  assert.equal(parsed.result.timedOut, false);
  assert.equal(calls[0].pathname, '/api/work/command');
  assert.deepEqual(calls[0].body, { text: '修复结算页', projectId: 'p1', executorId: 'codex' });
});

test('workspaces merge 没有 --confirm 时拒绝，且不发请求', async t => {
  const { run, calls } = harness(t, {});
  const result = await run(['workspaces', 'merge', 'w1']);
  assert.equal(result.code, 1);
  assert.match(result.err, /error: CONFIRM_REQUIRED:/);
  assert.equal(calls.length, 0);
});

test('reviews send 带执行器，输出工单号；未知命令给出用法', async t => {
  const { run, calls } = harness(t, {
    'POST /api/work/reviews/send': { count: 2, ticketId: 't9', prompt: '...', ids: ['r1', 'r2'], comments: [] }
  });
  const sent = await run(['reviews', 'send', '--workspace', 'w1', '--executor', 'codex', '--json']);
  assert.equal(sent.code, 0);
  assert.equal(JSON.parse(sent.out).result.ticketId, 't9');
  assert.deepEqual(calls[0].body, { workspaceId: 'w1', executorId: 'codex' });

  const unknown = await run(['nope']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /error: UNKNOWN_COMMAND:/);
});

test('workers/gates 命令：派发、带退出码结算、闸门决议', async t => {
  const { run, calls } = harness(t, {
    'POST /api/work/runs/r1/tasks': { status: 201, body: { task: { id: 't1', status: 'ready', title: '迁移' } } },
    'POST /api/work/tasks/t1/dispatch': { status: 201, body: { dispatch: { id: 'd1', status: 'starting', taskId: 't1' } } },
    'POST /api/work/dispatches/d1/worker-done': { body: { dispatch: { id: 'd1', status: 'settled', outcome: 'succeeded' }, task: { id: 't1', status: 'completed' } } },
    'POST /api/work/gates/g1/resolve': { body: { gate: { id: 'g1', status: 'resolved', decision: 'allow' } } }
  });
  const task = await run(['workers', 'task', '--run', 'r1', '--title', '迁移', '--json']);
  assert.equal(task.code, 0);
  assert.equal(JSON.parse(task.out).result.task.id, 't1');
  assert.deepEqual(calls[0].body, { title: '迁移' });

  const dispatch = await run(['workers', 'dispatch', 't1', '--executor', 'codex', '--json']);
  assert.equal(JSON.parse(dispatch.out).result.dispatch.id, 'd1');
  assert.deepEqual(calls[1].body, { executorId: 'codex' });

  const done = await run(['workers', 'done', 'd1', '--outcome', 'succeeded', '--exit-code', '0', '--json']);
  assert.equal(JSON.parse(done.out).result.task.status, 'completed');
  assert.deepEqual(calls[2].body, { outcome: 'succeeded', exitCode: 0 });

  const gate = await run(['gates', 'resolve', 'g1', '--decision', 'allow', '--note', '已备份', '--json']);
  assert.equal(JSON.parse(gate.out).result.gate.decision, 'allow');
  assert.deepEqual(calls[3].body, { decision: 'allow', note: '已备份' });
});

test('HTTP 错误保留服务端 code，退出码非 0', async t => {
  const { run } = harness(t, {
    'POST /api/work/command': { status: 403, body: { error: '执行器「codex」未启用', code: 'EXECUTOR_DISABLED' } }
  });
  const result = await run(['tickets', 'create', '--project', 'p1', '--command', 'x']);
  assert.equal(result.code, 1);
  assert.equal(result.err.trim(), 'error: EXECUTOR_DISABLED: 执行器「codex」未启用');
});

test('doctor 检查环境，并可生成不含提示词与凭据的诊断包', async t => {
  const { run, dir } = harness(t, {
    'GET /api/runtime': { version: '1.4.0', mode: 'local', serviceName: 'Lagent' },
    'GET /api/work/bootstrap': {
      agents: [{ id: 'codex', name: 'Codex', kind: 'cli', status: 'available' }],
      tickets: [{ id: 't1', status: 'failed', error: '不该出现在诊断包里的内容' }, { id: 't2', status: 'completed' }]
    },
    'GET /api/work/providers': {
      providers: [{ id: 'codex', name: 'Codex', kind: 'cli', installed: true, version: '1.2.3', auth: { loggedIn: true } }]
    }
  });

  const plain = await run(['doctor', '--json']);
  assert.equal(plain.code, 0);
  const result = JSON.parse(plain.out).result;
  const names = result.checks.map(check => check.name);
  for (const name of ['服务', '网络', 'Node', 'Git', '磁盘', '执行器']) assert.ok(names.includes(name), `缺少检查项 ${name}`);
  assert.equal(result.ok, true);
  assert.equal(result.checks.find(check => check.name === '执行器 Codex').detail, '1.2.3');

  const target = join(dir, 'diagnostic.json');
  const bundled = await run(['doctor', '--bundle', '--out', target, '--json']);
  assert.equal(bundled.code, 0);
  assert.equal(JSON.parse(bundled.out).result.bundle, target);
  assert.ok(existsSync(target));

  const text = readFileSync(target, 'utf8');
  const bundle = JSON.parse(text);
  assert.equal(bundle.format, 'lagent-diagnostic/1');
  assert.equal(bundle.summary.version, '1.4.0');
  assert.equal(bundle.summary.nodeMajor, Number(process.versions.node.split('.')[0]));
  assert.equal(bundle.executors[0].id, 'codex');
  assert.equal(bundle.executors[0].loggedIn, true);
  assert.equal(bundle.tickets.byStatus.failed, 1);
  assert.deepEqual(bundle.tickets.recentFailed, [{ id: 't1', status: 'failed' }]);
  assert.doesNotMatch(text, /不该出现|prompt|cookie|authorization|password/i);
});

test('doctor 在服务不可达时仍检查本机环境，并明确失败', async t => {
  const { run, dir } = harness(t, {});
  const target = join(dir, 'offline-diagnostic.json');
  const result = await run(['doctor', '--bundle', '--out', target, '--json']);
  assert.equal(result.code, 1, '有阻断项时退出码非 0');
  const parsed = JSON.parse(result.out).result;
  assert.equal(parsed.ok, false);
  assert.equal(parsed.checks.find(check => check.name === '服务').ok, false);
  assert.ok(parsed.checks.some(check => check.name === 'Node'));
  assert.ok(existsSync(target));
  assert.equal(JSON.parse(readFileSync(target, 'utf8')).ok, false);
});
