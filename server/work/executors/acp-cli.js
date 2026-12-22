import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import path from 'node:path';
import { workError } from '../domain.js';
import {
  cliBinaryStatus,
  cliEnvironment,
  sanitizeText,
  slashPrompt,
  withChineseOutput
} from './cli.js';

const statusError = (message, status = 400) => Object.assign(workError(message, status), { status });
const MAX_SUMMARY = 6000;
const MAX_ERROR = 2000;

function killChild(child) {
  try {
    if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM');
    else child.kill('SIGTERM');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* 进程可能已经退出。 */ }
  }
}

// 单趟 ACP 执行器：用 Agent Client Protocol 与外部 Agent 通信（initialize → session/new → session/prompt），
// 把 session/update 的流式消息、思考与工具调用写进任务活动，产物形状与文本/CLI 执行器一致。
// 默认只读：权限请求一律取消；只有写任务显式传 permission:'full' 时才选择 allow 选项。
// 不读写用户全局配置，不启动子智能体，不提供 fs/terminal 客户端能力（ACP 请求一律拒绝）。
export function createAcpCliExecutor({
  id,
  name,
  store,
  cwd,
  binary,
  binaryPrefix = [],
  acpArgs = [],
  capabilities = [],
  timeoutMs = Number(process.env.LAGENT_CLI_TIMEOUT_MS) || 3_600_000,
  maxOutputBytes = 8 * 1024 * 1024,
  maxConcurrent = 2,
  spawnImpl = spawn,
  environment = process.env,
  validateInput
} = {}) {
  if (typeof id !== 'string' || !id || typeof name !== 'string' || !name) throw new TypeError('ACP 执行器需要 id 和 name');
  if (!store || typeof cwd !== 'string' || !cwd) throw new TypeError(`${id} 执行器需要 store 和 cwd`);
  if (typeof validateInput !== 'function') throw new TypeError(`${id} 执行器缺少输入校验函数`);
  const binaryInfo = cliBinaryStatus(binary);
  const prefixArgs = Array.isArray(binaryPrefix) ? binaryPrefix.filter(item => typeof item === 'string' && item && !item.includes('\0')) : [];
  const protocolArgs = Array.isArray(acpArgs) ? acpArgs.filter(item => typeof item === 'string' && item && !item.includes('\0')) : [];
  const workspace = path.resolve(cwd);
  const controllers = new Map();
  let concurrency = Number.isSafeInteger(maxConcurrent) && maxConcurrent >= 1 ? maxConcurrent : 2;
  const persist = task => { store.put('task', task); return task; };

  function activity(task, kind, text) {
    if (!text) return;
    task.activity = [...(Array.isArray(task.activity) ? task.activity : []), { at: new Date().toISOString(), kind, text: String(text).slice(0, 400) }].slice(-60);
  }

  function artifact(task, controller, extra = {}) {
    const projectScoped = Boolean(task?.cliInput?.workspace);
    const durationMs = Date.now() - controller.startedAt;
    return {
      executorId: id,
      summary: sanitizeText(controller.summary, MAX_SUMMARY),
      usage: controller.usage && typeof controller.usage === 'object' ? controller.usage : {},
      error: controller.error ? sanitizeText(controller.error, MAX_ERROR) : undefined,
      artifacts: [],
      stats: {
        events: controller.events,
        malformedLines: controller.malformedLines,
        stdoutBytes: controller.stdoutBytes,
        stderrBytes: controller.stderrBytes,
        tools: controller.toolCalls
      },
      exitCode: Number.isInteger(extra.exitCode) ? extra.exitCode : null,
      signal: extra.signal || null,
      timedOut: controller.timedOut,
      truncated: false,
      durationMs,
      ...(projectScoped && controller.sessionId ? { sessionId: String(controller.sessionId).slice(0, 200) } : {}),
      ...(extra.cancelled ? { cancelled: true } : {}),
      ...(extra.interrupted ? { interrupted: true } : {})
    };
  }

  function finalize(task, controller, outcome = {}) {
    if (!controller || controller.done) return task;
    controller.done = true;
    clearTimeout(controller.timer);
    controllers.delete(task.id);
    let error = outcome.error || '';
    if (controller.timedOut) error = `${name} 执行超过 ${Math.max(1, Math.round((controller.timeoutMs || timeoutMs) / 60000))} 分钟被中止，已停止等待；可能已改了一部分文件，先看产出再决定重试。`;
    else if (!error && controller.permissionDenied) error = 'ACP 权限请求被拒绝（当前只读/工作区档）；如需自动允许，请显式使用完全权限档。';
    else if (!error && ['cancelled', 'refusal'].includes(outcome.stopReason)) error = outcome.stopReason === 'refusal' ? 'Agent 拒绝执行该任务' : 'ACP 任务已取消';
    else if (!error && outcome.exitError) error = outcome.exitError;
    else if (!error && Number.isInteger(outcome.exitCode) && outcome.exitCode !== 0) error = `ACP 进程退出码 ${outcome.exitCode}`;
    if (error) controller.error = error;
    const success = !controller.timedOut && !error;
    task.status = outcome.cancelled ? 'cancelled' : success ? 'completed' : 'failed';
    task.endedAt = new Date().toISOString();
    task.updatedAt = task.endedAt;
    task.error = success ? undefined : sanitizeText(controller.error || 'ACP 执行失败', MAX_ERROR);
    if (!controller.summary && success) controller.summary = 'ACP 执行完成';
    task.artifacts = {
      ...(task.artifacts || {}),
      cli: artifact(task, controller, { exitCode: outcome.exitCode, signal: outcome.signal, cancelled: outcome.cancelled, interrupted: outcome.interrupted })
    };
    return persist(task);
  }

  function launch(task, input, runWorkspace) {
    if (!binaryInfo.available) {
      const controller = { done: false, startedAt: Date.now(), events: 0, malformedLines: 0, stdoutBytes: 0, stderrBytes: 0, toolCalls: 0, summary: '', error: `${name} 未配置可用的可执行文件` };
      controllers.set(task.id, controller);
      return finalize(task, controller, { error: controller.error });
    }
    task.executionStarted = true;
    task.startedAt = new Date().toISOString();
    task.updatedAt = task.startedAt;
    task.cliInput = { ...input };
    task.workspace = runWorkspace;
    persist(task);
    const controller = {
      done: false, child: null, buffer: '', nextId: 1, pending: new Map(), startedAt: Date.now(),
      events: 0, malformedLines: 0, stdoutBytes: 0, stderrBytes: 0, toolCalls: 0, summary: '', thinking: '',
      sessionId: '', permissionDenied: false, timedOut: false, timeoutMs: input.timeoutMs || timeoutMs, timer: null
    };
    controllers.set(task.id, controller);
    let child;
    try {
      child = spawnImpl(binaryInfo.executable, [...prefixArgs, ...protocolArgs], {
        cwd: runWorkspace,
        env: cliEnvironment(environment),
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (error) {
      return finalize(task, controller, { error: `ACP 启动失败：${error?.message || error}` });
    }
    controller.child = child;
    const send = message => {
      try { child.stdin?.write(`${JSON.stringify(message)}\n`); } catch { /* 子进程已退出，由 close 结算。 */ }
    };
    const rpc = (method, params) => new Promise((resolve, reject) => {
      if (controller.done) return reject(new Error('任务已结束'));
      const requestId = controller.nextId++;
      controller.pending.set(requestId, { resolve, reject });
      send({ jsonrpc: '2.0', id: requestId, method, params });
    });
    const reply = (requestId, result, error) => {
      if (error) send({ jsonrpc: '2.0', id: requestId, error });
      else send({ jsonrpc: '2.0', id: requestId, result });
    };
    const handleUpdate = update => {
      if (!update || typeof update !== 'object') return;
      const kind = update.sessionUpdate;
      if (kind === 'agent_message_chunk') {
        const text = typeof update.content?.text === 'string' ? update.content.text : '';
        if (!text) return;
        controller.summary = (controller.summary + text).slice(-MAX_SUMMARY * 2);
        activity(task, 'note', text.slice(0, 240));
      } else if (kind === 'agent_thought_chunk') {
        const text = typeof update.content?.text === 'string' ? update.content.text : '';
        if (!text) return;
        controller.thinking = (controller.thinking + text).slice(-2000);
        activity(task, 'thought', text.slice(0, 240));
      } else if (kind === 'tool_call' || kind === 'tool_call_update') {
        controller.toolCalls += 1;
        const label = String(update.title || update.kind || update.status || '工具调用').slice(0, 200);
        activity(task, 'tool', label);
      }
    };
    const onMessage = message => {
      if (!message || typeof message !== 'object' || Array.isArray(message)) return;
      if (message.id !== undefined && message.id !== null && message.method === undefined) {
        const pending = controller.pending.get(message.id);
        if (!pending) return;
        controller.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message || 'ACP 协议错误'));
        else pending.resolve(message.result || {});
        return;
      }
      if (message.method === 'session/update') {
        handleUpdate(message.params?.update);
        return;
      }
      if (message.method === 'session/request_permission' && message.id !== undefined) {
        const options = Array.isArray(message.params?.options) ? message.params.options : [];
        const allow = input.permission === 'full' && input.write === true
          ? options.find(option => /^allow/.test(String(option?.kind || ''))) || options.find(option => /allow/i.test(String(option?.optionId || '')))
          : null;
        if (allow?.optionId) reply(message.id, { outcome: { outcome: 'selected', optionId: allow.optionId } });
        else {
          controller.permissionDenied = true;
          activity(task, 'note', '已拒绝 ACP 权限请求（当前权限档不允许）');
          reply(message.id, { outcome: { outcome: 'cancelled' } });
        }
        return;
      }
      if (message.method && message.id !== undefined) {
        reply(message.id, undefined, { code: -32601, message: `Lagent ACP 客户端不支持方法 ${String(message.method).slice(0, 80)}` });
      }
    };
    child.stdout?.on('data', chunk => {
      controller.stdoutBytes += chunk.length;
      controller.buffer += chunk.toString('utf8');
      if (controller.buffer.length > maxOutputBytes) controller.buffer = controller.buffer.slice(-maxOutputBytes);
      let index;
      while ((index = controller.buffer.indexOf('\n')) >= 0) {
        const line = controller.buffer.slice(0, index).trim();
        controller.buffer = controller.buffer.slice(index + 1);
        if (!line) continue;
        let message;
        try { message = JSON.parse(line); } catch { controller.malformedLines += 1; continue; }
        controller.events += 1;
        onMessage(message);
      }
    });
    child.stderr?.on('data', chunk => { controller.stderrBytes += chunk.length; });
    const failPending = message => {
      for (const pending of controller.pending.values()) pending.reject(new Error(message));
      controller.pending.clear();
    };
    child.once('error', error => {
      failPending(error?.message || 'ACP 进程启动失败');
      finalize(task, controller, { error: `CLI 启动失败：${error?.message || error}` });
    });
    child.once('close', (code, signal) => {
      if (controller.done) return;
      failPending(`ACP 进程已退出（退出码 ${code ?? 'unknown'}）`);
      finalize(task, controller, { exitCode: code, signal, exitError: controller.sessionId ? `ACP 进程提前退出（退出码 ${code ?? 'unknown'}）` : '' });
    });
    controller.timer = setTimeout(() => {
      if (controller.done) return;
      controller.timedOut = true;
      killChild(child);
    }, controller.timeoutMs);
    controller.timer.unref?.();
    // ACP 握手与提示词：所有协议行按 JSON-RPC 2.0 换行分隔；不把任何凭据写进消息。
    void (async () => {
      try {
        await rpc('initialize', {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
          clientInfo: { name: 'Lagent', version: '1.0' }
        });
        const session = await rpc('session/new', { cwd: runWorkspace, mcpServers: [] });
        controller.sessionId = typeof session?.sessionId === 'string' ? session.sessionId : '';
        if (!controller.sessionId) throw new Error('ACP 会话创建失败：未返回 sessionId');
        if (input.model) send({ jsonrpc: '2.0', id: controller.nextId++, method: 'session/set_model', params: { sessionId: controller.sessionId, modelId: input.model } });
        const text = withChineseOutput(slashPrompt(input) || input.prompt);
        const result = await rpc('session/prompt', { sessionId: controller.sessionId, prompt: [{ type: 'text', text }] });
        finalize(task, controller, { stopReason: result?.stopReason });
      } catch (error) {
        finalize(task, controller, { error: error?.message || 'ACP 执行失败' });
      }
    })();
    return task;
  }

  return {
    id,
    name,
    kind: 'cli',
    available: binaryInfo.available,
    requiresDataset: false,
    capabilities: [...new Set([...capabilities, 'acp', 'stream-acp'])],
    validateInput,
    defaultInput: text => validateInput({ prompt: text }),
    setConcurrency(value) {
      if (!Number.isSafeInteger(value) || value < 1 || value > 16) throw new TypeError('执行器并发必须是 1-16 的整数');
      concurrency = value;
      return concurrency;
    },
    concurrencyLimit: () => concurrency,
    start(ticket, assignment, input) {
      if (!binaryInfo.available) throw statusError(`${name} 未配置可用的可执行文件`, 503);
      const normalized = validateInput(input?.executorInput ?? input);
      const runWorkspace = normalized.workspace ? path.resolve(normalized.workspace) : workspace;
      try {
        if (!statSync(runWorkspace).isDirectory()) throw new Error('not a directory');
      } catch {
        throw statusError('项目工作目录不存在或不可访问', 400);
      }
      const prior = store.get('task', assignment.id);
      if (prior) return prior;
      if (controllers.size >= concurrency) throw statusError(`${name} 并发执行已达上限`, 429);
      const stamp = new Date().toISOString();
      const task = {
        id: assignment.id,
        ticketId: ticket.id,
        workAssignmentId: assignment.id,
        executorId: id,
        goal: ticket.command,
        status: 'running',
        createdAt: stamp,
        updatedAt: stamp,
        artifacts: {}
      };
      persist(task);
      return launch(task, normalized, runWorkspace);
    },
    get: taskId => taskId && store.get('task', taskId),
    resume(task) {
      if (!task || task.status !== 'running' || controllers.has(task.id)) return;
      if (task.executionStarted) {
        const controller = { done: false, startedAt: Date.now(), events: 0, malformedLines: 0, stdoutBytes: 0, stderrBytes: 0, toolCalls: 0, summary: '', error: '服务已重启，ACP 任务已中断' };
        controllers.set(task.id, controller);
        finalize(task, controller, { interrupted: true, error: controller.error });
        return;
      }
      const acpInput = task.cliInput || { prompt: '' };
      launch(task, acpInput, acpInput.workspace ? path.resolve(acpInput.workspace) : workspace);
    },
    stop(task) {
      if (!task) return;
      const controller = controllers.get(task.id);
      if (controller) {
        controller.done = true;
        clearTimeout(controller.timer);
        killChild(controller.child);
        for (const pending of controller.pending.values()) pending.reject(new Error('任务已停止'));
        controller.pending.clear();
        controllers.delete(task.id);
      }
      task.status = 'cancelled';
      task.endedAt = new Date().toISOString();
      task.updatedAt = task.endedAt;
      task.error = 'ACP 任务已停止';
      task.artifacts = {
        ...(task.artifacts || {}),
        cli: artifact(task, controller || { startedAt: Date.now(), events: 0, malformedLines: 0, stdoutBytes: 0, stderrBytes: 0, toolCalls: 0, summary: '', error: task.error }, { cancelled: true })
      };
      persist(task);
    },
    close() {
      for (const [taskId, controller] of controllers) {
        controller.done = true;
        clearTimeout(controller.timer);
        if (controller.child) killChild(controller.child);
        controllers.delete(taskId);
      }
    }
  };
}

