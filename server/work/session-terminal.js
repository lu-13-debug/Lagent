import { spawn } from 'node:child_process';
import { constants, accessSync, existsSync, statSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { validateTerminalInput } from './executors/terminal.js';

export const SESSION_TERMINAL_FLAG = 'LAGENT_SESSION_TERMINAL';
export const terminalEnabled = environment => String(environment?.[SESSION_TERMINAL_FLAG] ?? '').trim() === '1';
export const TERMINAL_META = /[;&|><`$\r\n\0(){}]/;
const READ_ONLY_PROGRAMS = new Set(['git', 'npm', 'ls', 'pwd']);
const MAX_ENTRIES = 200;
const MAX_OUTPUT = 64 * 1024;
const SESSION_ID = /^[A-Za-z0-9_-]{1,40}$/;

const statusError = (message, status = 400) => Object.assign(new Error(message), { status });

export function tokenizeTerminalLine(input) {
  if (typeof input !== 'string') throw statusError('终端命令必须是字符串');
  const line = input.trim();
  if (!line) throw statusError('终端命令不能为空');
  if (line.length > 2000) throw statusError('终端命令最多 2000 字');
  if (TERMINAL_META.test(line)) throw statusError('终端不支持 shell 语法（管道、重定向、变量、子命令等）；请逐条输入命令');
  const tokens = [];
  let current = '';
  let quote = null;
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = null;
      else current += char;
    } else if (char === '"' || char === "'") quote = char;
    else if (/\s/.test(char)) {
      if (current) { tokens.push(current); current = ''; }
    } else current += char;
  }
  if (quote) throw statusError('终端命令引号未闭合');
  if (current) tokens.push(current);
  if (!tokens.length) throw statusError('终端命令不能为空');
  const [program, ...args] = tokens;
  if (!/^[A-Za-z0-9._+-]{1,80}$/.test(program)) throw statusError('命令名不合法');
  if (args.length > 32 || args.some(arg => arg.length > 1000)) throw statusError('终端参数过多或过长');
  for (const arg of args) {
    if (TERMINAL_META.test(arg) || /%[A-Za-z_][A-Za-z0-9_]*%/.test(arg)) throw statusError('终端参数不允许 shell 元字符、重定向或变量展开');
  }
  return { program, args };
}

function isWhitelisted(program, args) {
  if (!READ_ONLY_PROGRAMS.has(program)) return false;
  try {
    validateTerminalInput({ program, args });
    return true;
  } catch {
    return false;
  }
}

function findExecutable(program, environment, cwd) {
  const pathValue = environment.PATH || environment.Path || '';
  const extensions = process.platform === 'win32'
    ? String(environment.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];
  for (const directory of pathValue.split(path.delimiter).filter(Boolean)) {
    for (const extension of extensions) {
      const candidate = path.join(directory, `${program}${program.includes('.') ? '' : extension}`);
      if (!existsSync(candidate)) continue;
      try {
        if (!statSync(candidate).isFile()) continue;
        if (process.platform !== 'win32') accessSync(candidate, constants.X_OK);
        return candidate;
      } catch { /* 继续查找下一个可信路径。 */ }
    }
  }
  return null;
}

function safeEnvironment(source = process.env, cwd) {
  const allowed = ['PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'COMSPEC', 'ComSpec', 'TEMP', 'TMP', 'TZ', 'LANG', 'LC_ALL'];
  const env = {};
  for (const key of allowed) if (typeof source?.[key] === 'string') env[key] = source[key];
  env.GIT_PAGER = 'cat'; env.PAGER = 'cat'; env.GIT_TERMINAL_PROMPT = '0';
  env.npm_config_yes = 'false'; env.NO_COLOR = '1'; env.CI = '1';
  return env;
}

function runProcess(spawnImpl, executable, args, { cwd, environment, timeoutMs = 60_000 }) {
  return new Promise(resolve => {
    let child;
    try {
      child = spawnImpl(executable, args, { cwd, env: environment, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ stdout: '', stderr: '', exitCode: null, error: `启动失败：${error?.message || error}` });
      return;
    }
    let stdout = ''; let stderr = ''; let settled = false; let timedOut = false;
    const finish = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => { timedOut = true; try { child.kill('SIGTERM'); } catch { /* 进程可能已退出。 */ } }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', chunk => { stdout = (stdout + chunk.toString('utf8')).slice(-MAX_OUTPUT); });
    child.stderr?.on('data', chunk => { stderr = (stderr + chunk.toString('utf8')).slice(-MAX_OUTPUT); });
    child.once('error', error => finish({ stdout, stderr, exitCode: null, error: `启动失败：${error?.message || error}` }));
    child.once('close', (code, signal) => finish({ stdout, stderr, exitCode: code, signal, timedOut, error: timedOut ? '命令执行超时' : '' }));
  });
}

async function runLs(args, cwd) {
  const flags = args.filter(arg => arg.startsWith('-'));
  const targets = args.filter(arg => !arg.startsWith('-'));
  const all = flags.some(flag => ['-a', '-A', '-al', '-la', '--all'].includes(flag));
  const long = flags.some(flag => ['-l', '-la', '-al'].includes(flag));
  const lines = [];
  for (const target of targets.length ? targets : ['.']) {
    const directory = path.resolve(cwd, target);
    if (directory !== path.resolve(cwd) && !directory.startsWith(`${path.resolve(cwd)}${path.sep}`)) throw statusError('ls 路径必须位于当前工作区');
    const entries = await readdir(directory, { withFileTypes: true });
    const filtered = entries.filter(entry => all || !entry.name.startsWith('.')).sort((left, right) => left.name.localeCompare(right.name));
    if (targets.length > 1) lines.push(`${target}:`);
    for (const entry of filtered) {
      if (!long) lines.push(entry.name);
      else {
        const info = await stat(path.join(directory, entry.name)).catch(() => null);
        lines.push(`${entry.isDirectory() ? 'd' : '-'}${String(info?.size ?? 0).padStart(8)} ${entry.name}`);
      }
    }
  }
  return { stdout: `${lines.join('\n')}${lines.length ? '\n' : ''}`, stderr: '', exitCode: 0 };
}

export function createSessionTerminal({
  projects,
  approvals = null,
  spawnImpl = spawn,
  environment = process.env,
  enabled = terminalEnabled(environment),
  now = () => new Date().toISOString()
} = {}) {
  if (!projects || typeof projects.getProject !== 'function') throw new TypeError('会话终端需要项目查询服务');
  const sessions = new Map();
  const pendings = new Map();

  function projectOf(projectId) {
    const project = projects.getProject(projectId);
    if (!project) throw statusError('项目不存在', 404);
    if (project.remote === true) throw statusError('远程项目不能在本机终端执行；请在它所在的节点操作', 403);
    if (typeof project.path !== 'string' || !project.path) throw statusError('项目路径不可用', 409);
    return project;
  }

  function sessionOf(projectId, sessionId = 'default') {
    const id = SESSION_ID.test(String(sessionId || 'default')) ? String(sessionId || 'default') : 'default';
    const key = `${projectId}:${id}`;
    if (!sessions.has(key)) sessions.set(key, { projectId, sessionId: id, entries: [] });
    return sessions.get(key);
  }

  function pushEntry(session, entry) {
    session.entries = [...session.entries, { at: now(), ...entry }].slice(-MAX_ENTRIES);
    return session.entries;
  }

  function pendingView(projectId, sessionId) {
    return [...pendings.values()].filter(item => item.projectId === projectId && item.sessionId === sessionId && item.status === 'pending')
      .map(item => ({ approvalId: item.approvalId, line: item.line }));
  }

  function view(projectId, sessionId = 'default') {
    if (!enabled) return { enabled: false, sessionId: sessionId || 'default', entries: [], pending: [] };
    projectOf(projectId);
    const session = sessionOf(projectId, sessionId);
    return { enabled: true, projectId, sessionId: session.sessionId, entries: session.entries, pending: pendingView(projectId, session.sessionId) };
  }

  async function execute(project, session, line, command) {
    pushEntry(session, { kind: 'input', text: line });
    let result;
    if (isWhitelisted(command.program, command.args)) {
      const cwd = path.resolve(project.path);
      const env = safeEnvironment(environment, cwd);
      if (command.program === 'pwd') result = { stdout: `${cwd}\n`, stderr: '', exitCode: 0 };
      else if (command.program === 'ls') result = await runLs(command.args, cwd);
      else if (command.program === 'npm') {
        const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
        if (!existsSync(npmCli)) result = { stdout: '', stderr: '', exitCode: null, error: '当前运行时无法在不启用 shell 的情况下启动 npm' };
        else result = await runProcess(spawnImpl, process.execPath, [npmCli, ...command.args], { cwd, environment: env, timeoutMs: 120_000 });
      } else {
        const git = findExecutable('git', env, cwd);
        result = git
          ? await runProcess(spawnImpl, git, command.args, { cwd, environment: env })
          : { stdout: '', stderr: '', exitCode: null, error: '找不到可信的 git 可执行文件' };
      }
    } else {
      const cwd = path.resolve(project.path);
      const env = safeEnvironment(environment, cwd);
      const executable = findExecutable(command.program, env, cwd);
      result = executable
        ? await runProcess(spawnImpl, executable, command.args, { cwd, environment: env, timeoutMs: 120_000 })
        : { stdout: '', stderr: '', exitCode: null, error: `找不到可执行文件：${command.program}` };
    }
    if (result.stdout) pushEntry(session, { kind: 'stdout', text: result.stdout });
    if (result.stderr) pushEntry(session, { kind: 'stderr', text: result.stderr });
    if (result.error) pushEntry(session, { kind: 'error', text: result.error });
    pushEntry(session, { kind: 'note', text: `退出码 ${result.exitCode ?? '无'}` });
    return { status: result.error || result.exitCode !== 0 ? 'failed' : 'completed', exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr, ...(result.error ? { error: result.error } : {}) };
  }

  async function resolvePending(approvalId, approval) {
    const pending = pendings.get(approvalId);
    if (!pending || pending.status !== 'pending' || !approval) return;
    if (!['resolved', 'denied', 'expired', 'cancelled'].includes(approval.status)) return;
    pending.status = 'done';
    const project = projectOf(pending.projectId);
    const session = sessionOf(pending.projectId, pending.sessionId);
    if (approval.status === 'resolved' && approval.decision === 'allow_once') {
      pushEntry(session, { kind: 'note', text: `审批通过：${pending.line}` });
      await execute(project, session, pending.line, pending.command);
    } else {
      pushEntry(session, { kind: 'error', text: `已拒绝或过期：${pending.line}` });
    }
    pendings.delete(approvalId);
  }

  return {
    list(projectId, sessionId) { return view(projectId, sessionId); },
    async input(projectId, { line, sessionId = 'default' } = {}) {
      if (!enabled) throw statusError('会话终端未开启（需要 LAGENT_SESSION_TERMINAL=1）', 403);
      const project = projectOf(projectId);
      const session = sessionOf(projectId, sessionId);
      let command;
      try { command = tokenizeTerminalLine(line); }
      catch (error) { pushEntry(session, { kind: 'error', text: error.message }); return { sessionId: session.sessionId, entries: session.entries, result: { status: 'rejected', error: error.message } }; }
      if (isWhitelisted(command.program, command.args)) {
        const result = await execute(project, session, line.trim(), command);
        return { sessionId: session.sessionId, entries: session.entries, result };
      }
      if (!approvals) {
        const message = '审批中心未启用（需要 LAGENT_APPROVALS=1）；当前仅允许只读白名单命令（git status/diff/log、npm test/lint/build、ls、pwd）';
        pushEntry(session, { kind: 'error', text: message });
        return { sessionId: session.sessionId, entries: session.entries, result: { status: 'rejected', error: message } };
      }
      const lineText = line.trim();
      const approval = approvals.request({
        threadId: `terminal:${project.id}:${session.sessionId}`,
        kind: 'command',
        executor: 'terminal',
        title: `终端命令：${lineText.slice(0, 60)}`,
        summary: `项目「${project.name || project.id}」请求执行：${lineText.slice(0, 300)}`,
        options: ['allow_once', 'deny'],
        risk: 'high',
        input: { projectId: project.id, program: command.program, args: command.args, line: lineText }
      });
      pendings.set(approval.id, { projectId: project.id, sessionId: session.sessionId, line: lineText, command, approvalId: approval.id, status: 'pending' });
      pushEntry(session, { kind: 'pending', text: `等待审批：${lineText}（${approval.id.slice(0, 8)}）` });
      return { sessionId: session.sessionId, entries: session.entries, result: { status: 'pending', approvalId: approval.id, pending: true } };
    },
    async refresh(projectId, sessionId = 'default') {
      if (!enabled) return { enabled: false, sessionId: sessionId || 'default', entries: [], pending: [] };
      projectOf(projectId);
      for (const pending of [...pendings.values()]) {
        if (pending.projectId !== projectId || pending.sessionId !== sessionId) continue;
        const approval = approvals?.get?.(pending.approvalId);
        await resolvePending(pending.approvalId, approval);
      }
      return view(projectId, sessionId);
    },
    reset(projectId, sessionId = 'default') {
      if (!enabled) throw statusError('会话终端未开启（需要 LAGENT_SESSION_TERMINAL=1）', 403);
      projectOf(projectId);
      const session = sessionOf(projectId, sessionId);
      session.entries = [];
      return view(projectId, session.sessionId);
    }
  };
}
