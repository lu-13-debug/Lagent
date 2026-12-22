import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { createSessionTerminal, tokenizeTerminalLine } from './work/session-terminal.js';
import { registerSessionTerminalRoutes } from './work/session-terminal-routes.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fakeProcess({ stdout = '', stderr = '', code = 0 } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => { queueMicrotask(() => child.emit('close', null, 'SIGTERM')); return true; };
  queueMicrotask(() => {
    if (stdout) child.stdout.emit('data', Buffer.from(stdout));
    if (stderr) child.stderr.emit('data', Buffer.from(stderr));
    child.emit('close', code, null);
  });
  return child;
}

function fakeApprovals() {
  const records = new Map();
  let seq = 0;
  return {
    requests: [],
    request(input) {
      this.requests.push(input);
      const id = `ap-${++seq}`;
      const record = { id, status: 'pending', decision: null, options: ['allow_once', 'deny'], ...input };
      records.set(id, record);
      return { id, status: 'pending', options: record.options };
    },
    get(id) { return records.get(id) || null; },
    settle(id, decision) {
      const record = records.get(id);
      record.status = decision === 'expire' ? 'expired' : decision === 'cancel' ? 'cancelled' : 'resolved';
      record.decision = decision === 'allow_once' || decision === 'deny' ? decision : null;
    }
  };
}

function fixture(t, { enabled = true, withApprovals = true } = {}) {
  const dir = createTempDir('lagent-terminal-');
  const projectDir = join(dir, '项目 中文');
  const binDir = join(dir, 'bin');
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(projectDir, 'readme.md'), '# 演示\n');
  // 伪造一个在 PATH 里的可执行文件，供审批通过后的非白名单命令使用。
  const toolName = process.platform === 'win32' ? 'custom-tool.exe' : 'custom-tool';
  const toolPath = join(binDir, toolName);
  writeFileSync(toolPath, '');
  if (process.platform !== 'win32') chmodSync(toolPath, 0o755);
  const primitive = process.platform === 'win32' ? 'custom-tool' : 'custom-tool';
  const spawns = [];
  const spawnImpl = (executable, args, options) => {
    spawns.push({ executable, args, options });
    return fakeProcess({ stdout: `运行成功 ${args.join(' ')}\n` });
  };
  const approvals = withApprovals ? fakeApprovals() : null;
  const service = createSessionTerminal({
    projects: {
      getProject(id) {
        if (id === 'p1') return { id: 'p1', name: '演示项目', path: projectDir };
        if (id === 'remote') return { id: 'remote', name: '远程项目', path: 'C:/remote', remote: true };
        throw Object.assign(new Error('项目不存在'), { status: 404 });
      }
    },
    approvals, spawnImpl, environment: { PATH: `${binDir}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`, PATHEXT: process.env.PATHEXT, LAGENT_SESSION_TERMINAL: enabled ? '1' : '0' },
    enabled
  });
  t.after(() => removeTempDir(dir));
  return { dir, projectDir, service, spawns, approvals, primitive };
}

test('会话终端默认关闭：状态 enabled:false，输入与重置 403，不启动任何进程', async t => {
  const f = fixture(t, { enabled: false });
  assert.deepEqual(f.service.list('p1'), { enabled: false, sessionId: 'default', entries: [], pending: [] });
  await assert.rejects(f.service.input('p1', { line: 'ls' }), { status: 403 });
  assert.throws(() => f.service.reset('p1'), { status: 403 });
  assert.equal(f.spawns.length, 0);
});

test('会话终端：只读白名单命令直接执行（pwd/ls），shell 元字符被拒绝，远程项目不执行', async t => {
  const f = fixture(t);
  const listed = f.service.list('p1');
  assert.equal(listed.enabled, true);
  const pwd = await f.service.input('p1', { line: 'pwd' });
  assert.equal(pwd.result.status, 'completed');
  assert.match(pwd.entries.find(entry => entry.kind === 'stdout').text, /项目 中文/);
  const ls = await f.service.input('p1', { line: 'ls -a' });
  assert.equal(ls.result.status, 'completed');
  assert.match(ls.entries.filter(entry => entry.kind === 'stdout').at(-1).text, /readme\.md/);
  const blocked = await f.service.input('p1', { line: 'git status; rm -rf /' });
  assert.equal(blocked.result.status, 'rejected');
  assert.match(blocked.result.error, /不支持 shell 语法/);
  assert.equal(f.spawns.length, 0);
  assert.throws(() => f.service.list('remote'), { status: 403 });
  await assert.rejects(f.service.input('remote', { line: 'pwd' }), { status: 403 });
  assert.throws(() => tokenizeTerminalLine('echo "未闭合'), { status: 400 });
  assert.deepEqual(tokenizeTerminalLine('custom-tool "参数 一" --ok'), { program: 'custom-tool', args: ['参数 一', '--ok'] });
});

test('会话终端：非白名单命令逐条走审批中心，允许后执行、拒绝/过期不执行', async t => {
  const f = fixture(t);
  const pending = await f.service.input('p1', { line: 'custom-tool --hello "世界"' });
  assert.equal(pending.result.status, 'pending');
  assert.equal(pending.result.pending, true);
  assert.equal(f.spawns.length, 0, '审批前不执行');
  assert.equal(f.approvals.requests.length, 1);
  assert.equal(f.approvals.requests[0].kind, 'command');
  assert.equal(f.approvals.requests[0].options.includes('allow_once'), true);
  assert.equal(f.service.list('p1').pending.length, 1);
  assert.equal(f.service.list('p1').pending[0].line, 'custom-tool --hello "世界"');

  f.approvals.settle(pending.result.approvalId, 'allow_once');
  const refreshed = await f.service.refresh('p1');
  assert.equal(refreshed.pending.length, 0);
  assert.equal(f.spawns.length, 1);
  assert.deepEqual(f.spawns[0].args, ['--hello', '世界']);
  assert.equal(f.spawns[0].options.shell, false);
  assert.match(refreshed.entries.find(entry => entry.kind === 'stdout' && entry.text.includes('运行成功')).text, /运行成功 --hello 世界/);

  const second = await f.service.input('p1', { line: 'custom-tool --deny' });
  f.approvals.settle(second.result.approvalId, 'deny');
  const afterDeny = await f.service.refresh('p1');
  assert.equal(f.spawns.length, 1, '拒绝后不执行');
  assert.ok(afterDeny.entries.some(entry => entry.kind === 'error' && entry.text.includes('已拒绝或过期')));

  const third = await f.service.input('p1', { line: 'custom-tool --expire' });
  f.approvals.settle(third.result.approvalId, 'expire');
  await f.service.refresh('p1');
  assert.equal(f.spawns.length, 1);
  assert.equal(f.service.list('p1').entries.some(entry => entry.text.includes('已拒绝或过期')), true);

  const missing = await f.service.input('p1', { line: 'not-installed-tool --x' });
  assert.equal(missing.result.status, 'pending');
  f.approvals.settle(missing.result.approvalId, 'allow_once');
  const missingAfter = await f.service.refresh('p1');
  assert.equal(f.spawns.length, 1, '找不到可执行文件时不调用 spawn');
  assert.ok(missingAfter.entries.some(entry => entry.kind === 'error' && entry.text.includes('找不到可执行文件')));

  const reset = f.service.reset('p1');
  assert.equal(reset.entries.length, 0);

  const noApprovals = fixture(t, { withApprovals: false });
  const refused = await noApprovals.service.input('p1', { line: 'custom-tool --x' });
  assert.equal(refused.result.status, 'rejected');
  assert.match(refused.result.error, /审批中心未启用/);
  assert.equal(noApprovals.spawns.length, 0);
});

test('会话终端路由：查询、执行、过期会话刷新与重置', async t => {
  const f = fixture(t);
  const app = express();
  app.use(express.json());
  registerSessionTerminalRoutes(app, { terminal: f.service });
  app.use((error, _req, res, _next) => res.status(error.status || 400).json({ error: error.message }));
  const layerOf = (routePath, method) => app.router.stack.find(layer => layer.route?.path === routePath && layer.route.methods?.[method.toLowerCase()]);
  const invoke = async (routePath, method = 'GET', req = {}) => {
    let output; let statusCode = 200;
    const res = { status(value) { statusCode = value; return this; }, json(value) { output = value; return this; } };
    const layer = layerOf(routePath, method);
    assert.ok(layer, `${method} ${routePath}`);
    const next = error => { if (error) res.status(error.status || 400).json({ error: error.message }); };
    try { await layer.route.stack[0].handle({ query: {}, params: {}, body: {}, ...req }, res, next); }
    catch (error) { next(error); }
    return { status: statusCode, body: output };
  };
  const initial = await invoke('/api/work/projects/:id/terminal', 'GET', { params: { id: 'p1' } });
  assert.equal(initial.body.enabled, true);
  const exec = await invoke('/api/work/projects/:id/terminal/exec', 'POST', { params: { id: 'p1' }, body: { line: 'pwd' } });
  assert.equal(exec.body.result.status, 'completed');
  const pending = await invoke('/api/work/projects/:id/terminal/exec', 'POST', { params: { id: 'p1' }, body: { line: 'custom-tool --route' } });
  assert.equal(pending.body.result.pending, true);
  f.approvals.settle(pending.body.result.approvalId, 'allow_once');
  const refreshed = await invoke('/api/work/projects/:id/terminal/sessions/:sessionId', 'GET', { params: { id: 'p1', sessionId: 'default' } });
  assert.equal(refreshed.body.pending.length, 0);
  assert.ok(refreshed.body.entries.some(entry => entry.text.includes('运行成功 --route')));
  const reset = await invoke('/api/work/projects/:id/terminal/reset', 'POST', { params: { id: 'p1' }, body: {} });
  assert.equal(reset.body.entries.length, 0);
});
