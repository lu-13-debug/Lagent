import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { aggregateLedger, createUsageLedger, externalSessionEntry, ledgerDay, normalizeLedgerRow } from './work/usage-ledger.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const usageRow = (id, extra = {}) => ({
  id, projectId: 'p1', executorId: 'model', model: 'claude-sonnet-5-5', source: 'ticket',
  recordedAt: '2026-12-21T01:00:00.000Z', calls: 1,
  tokensIn: 100, tokensOut: 50, cacheReadTokens: 1000, cacheWriteTokens: 10, totalTokens: 160, costEstimate: 0.01, ...extra
});

const externalSession = (agentId, tokens, extra = {}) => ({
  id: `${agentId}:abc`, agentId, agentName: agentId, model: 'gpt-5', projectPath: '/home/dev/demo', projectName: 'demo',
  updatedAt: '2026-12-21T03:00:00.000Z', messageCount: 2, tokens, ...extra
});

test('账本归一化：total 不含缓存读取，缺少 total 时按输入+输出+缓存写计算', () => {
  assert.equal(ledgerDay('2026-12-21T17:00:00.000Z'), '2026-12-22', '按北京时间切天');
  const record = normalizeLedgerRow(usageRow('u1'));
  assert.equal(record.schema, 'lagent-ledger/1');
  assert.equal(record.totalTokens, 160);
  assert.equal(record.cacheRead, 1000);
  assert.equal(record.projectName, '');
  const entry = externalSessionEntry(externalSession('opencode', { in: 10, out: 5, cacheRead: 100, cacheWrite: 2, total: 17 }));
  assert.equal(entry.executorId, 'opencode');
  assert.equal(entry.totalTokens, 17);
  const derived = normalizeLedgerRow({ id: 'x', executorId: 'codex', tokensIn: 5, tokensOut: 4, cacheReadTokens: 99, cacheWriteTokens: 1 });
  assert.equal(derived.totalTokens, 10);
  assert.equal(derived.cacheRead, 99);
});

test('统一账本：合并 Lagent 调用与外部会话，按 Agent/项目/模型/天/会话聚合', () => {
  const dir = createTempDir('lagent-usage-ledger-');
  const store = new Store(join(dir, 'data'));
  store.put('project', { id: 'p1', name: '演示项目', path: '/home/dev/demo', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
  store.put('work-usage', usageRow('u1'));
  const sessions = [
    externalSession('opencode', { in: 10, out: 5, cacheRead: 100, cacheWrite: 2, total: 17 }),
    externalSession('copilot-cli', { in: 20, out: 10, cacheRead: 50, cacheWrite: 0, total: 30 }),
    // Claude/Codex 由历史扫描负责，外部会话里的同名 Agent 不能再算一次。
    externalSession('claude-code', { in: 999, out: 999, cacheRead: 0, cacheWrite: 0, total: 1998 })
  ];
  const ledger = createUsageLedger({ store, externalSessions: { snapshot: () => sessions }, environment: {}, home: dir });
  const history = ledger.historyEntries();
  assert.equal(history.entries.length, 2);
  assert.equal(history.scanned.externalEntries, 2);
  const report = ledger.ledger({ includeHistory: true });
  assert.equal(report.summary.records, 3);
  assert.equal(report.summary.sessions, 3);
  assert.equal(report.summary.tokensIn, 130);
  assert.equal(report.summary.tokensOut, 65);
  assert.equal(report.summary.cacheRead, 1150);
  assert.equal(report.summary.cacheWrite, 12);
  assert.equal(report.summary.totalTokens, 207);
  assert.ok(Math.abs(report.summary.costEstimateUsd - 0.01) < 1e-9);
  assert.deepEqual(report.byAgent.map(row => row.executorId).sort(), ['copilot-cli', 'model', 'opencode']);
  const projectRow = report.byProject.find(row => row.projectId === 'p1');
  assert.equal(projectRow.name, '演示项目');
  assert.equal(projectRow.totalTokens, 160);
  const externalProject = report.byProject.find(row => row.projectPath === '/home/dev/demo');
  assert.equal(externalProject.totalTokens, 47);
  assert.equal(report.byModel.some(row => row.model === 'claude-sonnet-5-5'), true);
  assert.equal(report.byDay[0].day, '2026-12-21');
  assert.equal(report.bySession.length, 3);

  const onlyProject = ledger.ledger({ includeHistory: true, projectId: 'p1' });
  assert.equal(onlyProject.summary.records, 1);
  assert.equal(onlyProject.summary.totalTokens, 160);
  assert.equal(ledger.ledger({ includeHistory: false }).summary.records, 1);

  const jsonl = ledger.exportJsonl({ includeHistory: true });
  const lines = jsonl.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 3);
  assert.deepEqual(Object.keys(lines[0]).slice(0, 5), ['schema', 'id', 'source', 'agentId', 'executorId']);
  assert.equal(lines.some(line => line.source === 'external' && line.totalTokens === 17), true);
  store.close();
  removeTempDir(dir);
});

test('账本性能：4000 条记录聚合在 100ms 内完成', () => {
  const records = Array.from({ length: 4000 }, (_, index) => normalizeLedgerRow({
    id: `r${index}`, projectId: `p${index % 20}`, executorId: `agent${index % 5}`, model: `model${index % 7}`,
    source: index % 3 === 0 ? 'history' : index % 3 === 1 ? 'external' : 'ticket',
    recordedAt: new Date(Date.UTC(2026, 11, 1 + (index % 20), index % 24)).toISOString(),
    calls: 1, tokensIn: 100, tokensOut: 40, cacheReadTokens: 500, cacheWriteTokens: 5, totalTokens: 145
  }));
  const started = performance.now();
  const report = aggregateLedger(records);
  const elapsed = performance.now() - started;
  assert.equal(report.summary.records, 4000);
  assert.equal(report.summary.totalTokens, 580000);
  assert.equal(report.byDay.length, 21, 'UTC+8 切天后跨 21 个自然日');
  assert.equal(report.bySession.length, 4000);
  assert.ok(elapsed < 100, `聚合耗时 ${elapsed.toFixed(1)}ms 超过 100ms`);
});

test('账本路由：聚合查询与 JSONL 导出，过滤参数生效', async t => {
  const dir = createTempDir('lagent-usage-ledger-routes-');
  const store = new Store(join(dir, 'data'));
  store.put('project', { id: 'p1', name: '演示项目', path: '/home/dev/demo', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' });
  store.put('work-usage', usageRow('u1'));
  const sessions = [externalSession('opencode', { in: 10, out: 5, cacheRead: 100, cacheWrite: 2, total: 17 })];
  const externalSessions = {
    snapshot: () => sessions,
    get: () => null, list: () => ({ enabled: true, sessions, total: 1 }), messages: () => null,
    subscribe: () => () => {}, scan: () => {}, clear: () => {}
  };
  const executor = {
    id: 'terminal', name: '受控终端', kind: 'terminal', available: true, requiresDataset: false, capabilities: [],
    defaultInput: text => ({ command: text }), validateInput: input => input,
    start(ticket, assignment) { return { id: assignment.id, status: 'running', goal: ticket.command }; },
    get: () => null, stop() {}
  };
  const app = express();
  app.use(express.json());
  const close = registerWork(app, store, createExecutorRegistry([executor]), { workspace: dir, ownerId: 'local', externalSessions, home: dir });
  const routeOf = path => app.router.stack.find(layer => layer.route?.path === path && layer.route.methods?.get)?.route.stack[0].handle;
  const invoke = async (path, query = {}) => {
    let body; const headers = {}; let statusCode = 200;
    const res = {
      status(value) { statusCode = value; return this; },
      json(value) { body = value; return this; }, send(value) { body = value; return this; },
      type() { return this; }, setHeader(key, value) { headers[key] = value; return this; }
    };
    await routeOf(path)({ query }, res);
    return { status: statusCode, body, headers };
  };
  t.after(() => { close(); store.close(); removeTempDir(dir); });

  const report = await invoke('/api/work/usage/ledger');
  assert.equal(report.status, 200);
  assert.equal(report.body.summary.records, 2);
  assert.equal(report.body.summary.totalTokens, 177);
  const filtered = await invoke('/api/work/usage/ledger', { projectId: 'p1' });
  assert.equal(filtered.body.summary.records, 1);
  const noHistory = await invoke('/api/work/usage/ledger', { includeHistory: '0' });
  assert.equal(noHistory.body.summary.records, 1);
  assert.equal(noHistory.body.summary.records, 1);

  const exported = await invoke('/api/work/usage/ledger.jsonl');
  assert.equal(exported.status, 200);
  assert.match(exported.headers['Content-Disposition'], /lagent-ledger-.*\.jsonl/);
  const lines = exported.body.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 2);
  assert.equal(lines.some(line => line.source === 'external' && line.tokensIn === 10), true);
});
