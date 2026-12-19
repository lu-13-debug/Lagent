import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createApprovalService } from './work/approvals.js';
import { cliPermissionPlan, permissionEscalation } from './work/permission-broker.js';
import { createTempDir, removeTempDir } from './test-temp.js';

async function waitFor(predicate, message = '等待条件超时', timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail(message);
}

test('权限中介把统一档位映射为 CLI 参数，workspace 不再默默等待交互确认', () => {
  const read = cliPermissionPlan({ permission: 'workspace', write: false });
  assert.deepEqual(read.args, ['--permission-mode', 'plan', '--permission-prompts', 'none']);
  assert.equal(read.scope, 'read');
  const workspace = cliPermissionPlan({ permission: 'workspace', write: true });
  assert.deepEqual(workspace.args, ['--permission-mode', 'auto', '--permission-prompts', 'none']);
  assert.equal(workspace.scope, 'workspace');
  assert.equal(workspace.permission, 'workspace');
  const full = cliPermissionPlan({ permission: 'full', write: true });
  assert.deepEqual(full.args, ['--dangerously-skip-permissions']);
  assert.equal(full.scope, 'unrestricted');
});

test('权限升级只为非 full 的 CLI 写任务发起一次', () => {
  const base = { id: 't1' };
  const diagnosis = { code: 'PERMISSION_DENIED' };
  const active = { id: 'codex', kind: 'cli' };
  const task = { cliInput: { write: true, permission: 'workspace' } };
  const snapshot = permissionEscalation({ diagnosis, ticket: base, task, activeId: 'codex', active });
  assert.equal(snapshot.kind, 'permission');
  assert.equal(snapshot.from, 'workspace');
  assert.equal(snapshot.to, 'full');
  assert.equal(snapshot.requestId, 'perm-t1');
  assert.equal(permissionEscalation({ diagnosis, ticket: { ...base, permissionEscalated: true }, task, activeId: 'codex', active }), null);
  assert.equal(permissionEscalation({ diagnosis, ticket: base, task: { cliInput: { write: true, permission: 'full' } }, activeId: 'codex', active }), null);
  assert.equal(permissionEscalation({ diagnosis, ticket: base, task: { cliInput: { write: false, permission: 'workspace' } }, activeId: 'codex', active }), null);
  assert.equal(permissionEscalation({ diagnosis: { code: 'TIMEOUT' }, ticket: base, task, activeId: 'codex', active }), null);
  assert.equal(permissionEscalation({ diagnosis, ticket: base, task, activeId: 'model', active: { id: 'model', kind: 'model' } }), null);
});

test('CLI 权限拒绝进入待审批，批准后用完全权限重跑；拒绝则落失败诊断', async t => {
  const root = createTempDir('lagent-permission-');
  const projectDir = join(root, 'project');
  mkdirSync(projectDir, { recursive: true });
  const store = new Store(join(root, 'data'));
  const approvals = createApprovalService(store, { ownerId: 'local' });
  const seen = [];
  let fail = true;
  const executor = {
    id: 'codex', name: 'Codex CLI', kind: 'cli', available: true, capabilities: ['cli'],
    validateInput: value => value,
    start(ticket, assignment, input) {
      const cliInput = input?.executorInput || input;
      seen.push({ permission: cliInput.permission, write: cliInput.write, workspace: cliInput.workspace });
      if (fail) return { id: assignment.id, ticketId: ticket.id, status: 'failed', cliInput, error: 'Bash tool requires approval (permission denied)' };
      return { id: assignment.id, ticketId: ticket.id, status: 'completed', cliInput, report: { summary: '已完成' }, artifacts: {} };
    },
    get: () => null
  };
  const engine = createWorkEngine(store, createExecutorRegistry([executor]), () => {}, {
    workspace: projectDir,
    approvals,
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' },
    policy: { allowedExecutors: ['codex'], requireApproval: false, permission: 'workspace' }
  });
  t.after(() => { engine.close(); approvals.close(); store.close(); removeTempDir(root); });

  const project = engine.importProject({ path: projectDir, name: '权限项目' }).project;
  const chat = engine.createProjectChat(project.id, { executorId: 'codex' }).chat;
  const ticket = engine.projectChatMessage(chat.id, { text: '跑测试并修一下' });
  assert.equal(seen[0].permission, 'workspace');
  assert.equal(seen[0].write, true);
  assert.equal(ticket.status, 'awaiting_review');
  const detail = engine.detail(ticket.id).ticket;
  assert.equal(detail.summary, '执行被权限策略拦截，等待你批准以完全权限重试');
  assert.equal(detail.attention?.kind, 'permission');
  assert.equal(detail.attention?.permission, 'full');
  assert.equal(detail.attention?.fromPermission, 'workspace');
  const pending = approvals.list({ status: 'pending' });
  assert.equal(pending.length, 1);
  assert.equal(pending[0].kind, 'permission');
  assert.equal(pending[0].risk, 'high');
  assert.deepEqual(pending[0].scope, { from: 'workspace', to: 'full' });

  fail = false;
  const approved = engine.action(ticket.id, 'approve');
  assert.equal(approved.status, 'completed');
  assert.equal(seen.length, 2);
  assert.equal(seen[1].permission, 'full');
  assert.equal(seen[1].write, true);
  assert.equal(engine.detail(ticket.id).ticket.diagnosis, null);
  assert.equal(approvals.list({ status: 'pending', ticketId: ticket.id }).length, 0);
});

test('拒绝权限升级后工单失败并保留可操作诊断', async t => {
  const root = createTempDir('lagent-permission-reject-');
  const projectDir = join(root, 'project');
  mkdirSync(projectDir, { recursive: true });
  const store = new Store(join(root, 'data'));
  const executor = {
    id: 'codex', name: 'Codex CLI', kind: 'cli', available: true, capabilities: ['cli'],
    validateInput: value => value,
    start(ticket, assignment, input) {
      return { id: assignment.id, ticketId: ticket.id, status: 'failed', cliInput: input?.executorInput || input, error: 'permission denied by acceptEdits' };
    },
    get: () => null
  };
  const engine = createWorkEngine(store, createExecutorRegistry([executor]), () => {}, {
    workspace: projectDir,
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' },
    policy: { allowedExecutors: ['codex'], requireApproval: false, permission: 'workspace' }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(root); });
  const project = engine.importProject({ path: projectDir, name: '拒绝项目' }).project;
  const chat = engine.createProjectChat(project.id, { executorId: 'codex' }).chat;
  const ticket = engine.projectChatMessage(chat.id, { text: '改文件' });
  assert.equal(ticket.status, 'awaiting_review');
  const rejected = engine.action(ticket.id, 'reject');
  assert.equal(rejected.status, 'failed');
  const detail = engine.detail(ticket.id).ticket;
  assert.equal(detail.diagnosis?.code, 'PERMISSION_DENIED');
  assert.ok(!detail.attention);
});

test('批准升级后若仍被拦截，不会反复要求提权而是失败收尾', async t => {
  const root = createTempDir('lagent-permission-loop-');
  const projectDir = join(root, 'project');
  mkdirSync(projectDir, { recursive: true });
  const store = new Store(join(root, 'data'));
  const seen = [];
  const executor = {
    id: 'codex', name: 'Codex CLI', kind: 'cli', available: true, capabilities: ['cli'],
    validateInput: value => value,
    start(ticket, assignment, input) {
      const cliInput = input?.executorInput || input;
      seen.push(cliInput.permission);
      return { id: assignment.id, ticketId: ticket.id, status: 'failed', cliInput, error: 'permission denied: restricted setting' };
    },
    get: () => null
  };
  const engine = createWorkEngine(store, createExecutorRegistry([executor]), () => {}, {
    workspace: projectDir,
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' },
    policy: { allowedExecutors: ['codex'], requireApproval: false, permission: 'workspace' }
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(root); });
  const project = engine.importProject({ path: projectDir, name: '循环项目' }).project;
  const chat = engine.createProjectChat(project.id, { executorId: 'codex' }).chat;
  const ticket = engine.projectChatMessage(chat.id, { text: '改文件' });
  assert.equal(ticket.status, 'awaiting_review');
  const approved = engine.action(ticket.id, 'approve');
  assert.equal(approved.status, 'failed');
  assert.equal(seen.length, 2);
  assert.deepEqual(seen, ['workspace', 'full']);
  const detail = engine.detail(ticket.id).ticket;
  assert.equal(detail.diagnosis?.code, 'PERMISSION_DENIED');
  assert.ok(!detail.attention);
});

test('挂起审批在重启后失效时，批准会重新启动任务而不是卡死', async t => {
  const root = createTempDir('lagent-approval-recover-');
  const store = new Store(join(root, 'data'));
  const approvals = createApprovalService(store, { ownerId: 'local' });
  let calls = 0;
  let taskRecord = null;
  const executor = {
    id: 'codex', name: 'Codex CLI', kind: 'cli', available: true, capabilities: ['cli'],
    validateInput: value => value,
    start(ticket, assignment) {
      calls += 1;
      if (calls === 1) {
        taskRecord = {
          id: assignment.id, ticketId: ticket.id, status: 'awaiting_approval',
          accessRequest: { id: 'acc-1', path: '/tmp/out.txt', mode: 'write', reason: '越界写入' }
        };
        return taskRecord;
      }
      taskRecord = { id: assignment.id, ticketId: ticket.id, status: 'completed', report: { summary: '恢复后完成' }, artifacts: {} };
      return taskRecord;
    },
    get: id => (taskRecord && taskRecord.id === id ? taskRecord : null),
    approval: () => ({ version: 1, kind: 'access', requestId: 'acc-1', path: '/tmp/out.txt', mode: 'write' }),
    approve() { return false; },
    stop() {}
  };
  const engine = createWorkEngine(store, createExecutorRegistry([executor]), () => {}, {
    workspace: root,
    approvals,
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_ALLOW_UNMANAGED_EXTERNAL: '1' },
    policy: { allowedExecutors: ['codex'], requireApproval: false, permission: 'workspace' }
  });
  t.after(() => { engine.close(); approvals.close(); store.close(); removeTempDir(root); });

  const created = engine.command({ text: '访问外部文件', executorId: 'codex', executorInput: { prompt: '访问外部文件' } });
  assert.equal(created.status, 'awaiting_review');
  assert.equal(approvals.list({ status: 'pending', ticketId: created.id }).length, 1);

  const approved = engine.action(created.id, 'approve');
  assert.equal(calls, 2);
  assert.equal(approved.status, 'completed');
  assert.equal(approvals.list({ status: 'pending', ticketId: created.id }).length, 0);
  assert.ok(approvals.list({ ticketId: created.id }).some(item => item.status === 'expired'));
});
