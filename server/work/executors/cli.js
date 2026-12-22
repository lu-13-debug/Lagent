import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import { workError } from '../domain.js';
import { pruneClutter } from '../cleanup.js';

const statusError = (message, status = 400) => Object.assign(workError(message, status), { status });
const ALLOWED_ENVIRONMENT = [
  'PATH', 'Path', 'PATHEXT', 'SYSTEMROOT', 'SystemRoot', 'WINDIR', 'COMSPEC', 'ComSpec',
  'TEMP', 'TMP', 'TZ', 'LANG', 'LC_ALL', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'TERM', 'NO_COLOR', 'CI'
];
const USAGE_KEYS = [
  'input_tokens', 'output_tokens', 'cached_input_tokens', 'cache_creation_input_tokens',
  'cache_read_input_tokens', 'reasoning_output_tokens', 'total_tokens', 'total_cost_usd',
  'num_turns', 'duration_ms', 'duration_api_ms'
];
const ARTIFACT_PATH_LIMIT = 100;
// CLI 偶尔会在 stderr 打这种一句话的提示，它不是错误原因，别拿它当失败理由。
const STDERR_NOISE = /^Reading additional input from stdin\.{0,3}$/i;

function stderrNoise(text) {
  const value = String(text || '').trim();
  if (!value) return true;
  return value.split('\n').map(line => line.trim()).filter(Boolean).every(line => STDERR_NOISE.test(line));
}

function executableStatus(binary) {
  if (typeof binary !== 'string' || !binary.trim()) return { available: false, executable: null };
  if (!path.isAbsolute(binary.trim())) return { available: false, executable: null };
  const executable = path.resolve(binary.trim());
  try {
    if (!statSync(executable).isFile()) return { available: false, executable };
    if (process.platform !== 'win32') accessSync(executable, constants.X_OK);
    return { available: true, executable };
  } catch {
    return { available: false, executable };
  }
}

// CLI 的默认回合数。大型项目（从零建站、完整游戏）12 回合不够用，
// 会在快完成时因 error_max_turns 中止；默认给 30，可用环境变量调整。
export function cliDefaultMaxTurns(environment = process.env, fallback = 30) {
  const value = Number(environment?.LAGENT_CLI_MAX_TURNS);
  return Number.isInteger(value) && value >= 1 && value <= 120 ? value : fallback;
}

// 所有外部 CLI 共用一条语言要求：思考过程与最终结论都用简体中文，
// 命令、代码、路径、专有名词保持原样。放在 normalize 层，claude/codex/国产 CLI 都覆盖。
export const CHINESE_OUTPUT_RULE = '语言要求：请全程使用简体中文思考和输出。命令、代码、文件路径、专有名词可以保留原文；需要英文命令时，先给命令，再用中文说明它做什么。不要把思考过程或结论改成英文。';

export function withChineseOutput(prompt) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  if (!text || text.includes('请全程使用简体中文思考和输出')) return text;
  return `${text}\n\n${CHINESE_OUTPUT_RULE}`;
}

export function normalizeCliInput(input, { defaultMaxTurns = 5, maxTurns = 20, maxPromptBytes = 16 * 1024 } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw statusError('executorInput 必须为结构化对象');
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt) throw statusError('CLI prompt 必须是非空字符串');
  if (prompt.includes('\0')) throw statusError('CLI prompt 不允许 NUL 字符');
  // 语言要求不写进校验后的 prompt：输入上限按用户原文计算，真正拼参数时再追加。
  if (Buffer.byteLength(prompt) > maxPromptBytes) throw statusError(`CLI prompt 不能超过 ${maxPromptBytes} 字节`);
  const turns = input.maxTurns === undefined ? defaultMaxTurns : input.maxTurns;
  if (!Number.isInteger(turns) || turns < 1 || turns > maxTurns) {
    throw statusError(`maxTurns 必须是 1-${maxTurns} 的整数`);
  }
  const workspace = typeof input.workspace === 'string' ? input.workspace.trim() : '';
  if (workspace && (!path.isAbsolute(workspace) || workspace.length > 500 || workspace.includes('\0'))) {
    throw statusError('workspace 必须是有效的工作目录绝对路径');
  }
  const resume = typeof input.resume === 'string' ? input.resume.trim() : '';
  if (resume && !/^[A-Za-z0-9._:-]{1,128}$/.test(resume)) throw statusError('resume 会话 id 无效');
  // 个别 CLI 支持用 --model 指定模型；不传就沿用该 CLI 自己的配置。
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  if (model && !/^[A-Za-z0-9._:/-]{1,120}$/.test(model)) throw statusError('model 名称无效');
  // 思考强度：不同 CLI 的原生档位不同，由各执行器自己决定是否拼进参数。
  const effort = typeof input.effort === 'string' ? input.effort.trim() : '';
  if (effort && !/^[a-z]{2,10}$/.test(effort)) throw statusError('effort 无效');
  // 每步可选的 slash 命令（CLI 自带命令，如 /review）：只做名字校验，由各 CLI 自己解释。
  const slash = typeof input.slash === 'string' ? input.slash.trim() : '';
  if (slash && !/^\/[A-Za-z0-9_:-]{1,40}$/.test(slash)) throw statusError('slash 命令无效（形如 /review）');
  // 权限档位：read / workspace / full。CLI 自己决定怎么映射；不认识就按 workspace 处理。
  const permission = ['read', 'workspace', 'full'].includes(input.permission) ? input.permission : '';
  // 单步执行可以覆盖默认超时：大型项目一步跑 30 分钟以上很常见，但也不允许无限挂起。
  const timeoutMs = input.timeoutMs === undefined ? 0 : input.timeoutMs;
  if (timeoutMs !== 0 && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 60_000 || timeoutMs > 7_200_000)) {
    throw statusError('timeoutMs 必须是 60000-7200000 的整数');
  }
  return {
    prompt,
    maxTurns: turns,
    ...(workspace ? { workspace: path.resolve(workspace) } : {}),
    ...(resume ? { resume } : {}),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(slash ? { slash } : {}),
    ...(permission ? { permission } : {}),
    ...(timeoutMs ? { timeoutMs } : {}),
    ...(input.write === true ? { write: true } : {})
  };
}

// slash 命令只在用户显式给出时拼到任务最前面；不影响任何未传 slash 的既有参数。
export function slashPrompt(input) {
  const prompt = typeof input?.prompt === 'string' ? input.prompt : '';
  if (!input?.slash) return prompt;
  return `${input.slash}${prompt ? ` ${prompt}` : ''}`;
}

const CLARIFY_RULE = '遇到关键文件缺失、数据矛盾或需求有歧义时，先明确指出缺失或不确定之处，说明你的假设，必要时请用户确认；不得编造缺失内容，也不要在口径未说明时默默下结论。';

export function readOnlyPrompt(input) {
  return [
    '只读分析模式：不得修改、创建、删除或重命名文件；不得运行写入命令；不得安装依赖或发起网络请求；不得启动子智能体、后台任务或其他持久进程。',
    `只检查当前工作区已有内容，并在最多 ${input.maxTurns} 个回合内给出简洁摘要。`,
    CLARIFY_RULE,
    '',
    '用户任务：',
    input.prompt
  ].join('\n');
}

export function writablePrompt(input) {
  return [
    '项目修改模式：你与用户共享当前项目目录。可以读取、编辑、创建文件；修改必须限定在当前项目目录内。',
    '不得删除项目目录之外的文件，不得执行 git push、发布、部署，不得安装全局依赖，不得发起与当前任务无关的网络请求。',
    '先阅读项目现状，再动手修改；完成后用简短摘要列出改动文件与验证方式。',
    CLARIFY_RULE,
    // 大型 UI 任务里，Agent 常把回合预算耗在自启开发服务器和浏览器自检上，最后被回合上限截断；
    // 命令行测试/构建足以验证，浏览器复核应由外层或专门的验收步骤负责。
    '验证优先使用测试、构建等命令行命令；不要自行启动开发服务器、浏览器自动化或桌面自动化，除非任务明确要求。',
    `最多 ${input.maxTurns} 个回合。`,
    '',
    '用户任务：',
    input.prompt
  ].join('\n');
}

export const CLI_ENV_PASSTHROUGH = 'LAGENT_CLI_ENV_PASSTHROUGH';

// 默认只给 CLI 子进程最小环境（不带任何 API Key），避免把本地凭据泄露给它读到的任意命令。
// 但本机 CLI 往往自带 provider 配置（例如 ~/.codex/config.toml 里 env_key = "OPENCODE_API_KEY"），
// 所以留一个显式开关：只有操作者在 LAGENT_CLI_ENV_PASSTHROUGH 里点名的变量才会透传。
export function cliEnvironment(source = process.env) {
  const env = {};
  for (const key of ALLOWED_ENVIRONMENT) {
    if (typeof source?.[key] === 'string') env[key] = source[key];
  }
  const declared = String(source?.[CLI_ENV_PASSTHROUGH] ?? '').split(',').map(item => item.trim()).filter(Boolean);
  for (const key of declared) {
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof source?.[key] === 'string') env[key] = source[key];
  }
  env.NO_COLOR = '1';
  env.CI = '1';
  env.TERM = 'dumb';
  env.GIT_TERMINAL_PROMPT = '0';
  return env;
}

export function parseJsonLines(value) {
  const events = [];
  let malformed = 0;
  for (const line of String(value || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event && typeof event === 'object' && !Array.isArray(event)) events.push(event);
      else malformed += 1;
    } catch {
      malformed += 1;
    }
  }
  return { events, malformed };
}

export function sanitizeText(value, limit = 6000) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/(?:sk-|pk-|rk-)[A-Za-z0-9_-]{8,}/g, '[REDACTED]')
    .replace(/(Bearer\s+)[^\s]+/gi, '$1[REDACTED]')
    .replace(/((?:api[_-]?key|token|secret)\s*[=:]\s*)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/\0/g, '')
    .slice(0, limit);
}

export function sanitizeUsage(value) {
  const usage = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return usage;
  for (const key of USAGE_KEYS) {
    if (Number.isFinite(value[key])) usage[key] = value[key];
  }
  return usage;
}

export function safeArtifactPath(value, cwd) {
  if (typeof value !== 'string' || !value || value.includes('\0')) return null;
  const candidate = value.trim();
  if (!candidate) return null;
  let relative = candidate;
  if (path.isAbsolute(candidate) || path.win32.isAbsolute(candidate)) {
    relative = path.relative(path.resolve(cwd), path.resolve(candidate));
    if (!relative || path.isAbsolute(relative) || relative.startsWith('..')) return null;
  }
  const normalized = relative.replaceAll('\\', '/');
  if (!normalized || normalized.startsWith('../') || normalized.includes('/../') || normalized === '..') return null;
  return normalized.length <= ARTIFACT_PATH_LIMIT ? normalized : null;
}

function safeStats(extra, parsed, controller) {
  const stats = {
    events: Number.isInteger(parsed.stats?.events) ? parsed.stats.events : 0,
    malformedLines: Number.isInteger(parsed.stats?.malformedLines) ? parsed.stats.malformedLines : 0,
    stdoutBytes: controller.stdoutBytes,
    stderrBytes: controller.stderrBytes
  };
  for (const [key, value] of Object.entries(extra || {})) {
    if (Number.isInteger(value) && value >= 0) stats[key] = value;
  }
  for (const [key, value] of Object.entries(parsed.stats || {})) {
    if (Number.isInteger(value) && value >= 0) stats[key] = value;
  }
  return stats;
}

export function createCliExecutor({
  id,
  name,
  kind = 'cli',
  store,
  cwd,
  binary,
  binaryPrefix = [],
  capabilities = [],
  timeoutMs = 300_000,
  maxOutputBytes = 512 * 1024,
  maxConcurrent = 2,

  spawnImpl = spawn,
  environment = process.env,
  validateInput,
  buildArgs,
  parseOutput,
  streamActivity,
  // 只吐纯文本的 CLI（例如 dsh --profile headless）没有结构化事件，
  // 关掉这个开关时它们的过程流会是空的；打开后把 stdout 当作「它正在说什么」逐段记下来。
  streamText = false,
  // stdin 输入模式：提示词从标准输入写入，参数模板里不再放 {prompt}。
  stdinPrompt = false
}) {
  if (typeof id !== 'string' || !id || typeof name !== 'string' || !name) throw new TypeError('CLI 执行器需要 id 和 name');
  if (!store || typeof cwd !== 'string' || !cwd) throw new TypeError(`${id} 执行器需要 store 和 cwd`);
  if (typeof validateInput !== 'function' || typeof buildArgs !== 'function' || typeof parseOutput !== 'function') {
    throw new TypeError(`${id} 执行器缺少输入、参数或输出解析函数`);
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('timeoutMs 必须为正数');
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes <= 0) throw new TypeError('maxOutputBytes 必须为正整数');
  const workspace = path.resolve(cwd);
  const binaryInfo = executableStatus(binary);
  const prefixArgs = Array.isArray(binaryPrefix) ? binaryPrefix.filter(item => typeof item === 'string' && item && !item.includes('\0')) : [];
  const controllers = new Map();
  // 并发名额可由引擎按策略动态下发；缺省仍保留执行器自己的保守值。
  let concurrency = Number.isSafeInteger(maxConcurrent) && maxConcurrent >= 1 ? maxConcurrent : 2;
  const persist = task => { store.put('task', task); return task; };

  const emptyController = () => ({
    done: false, stdout: [], stderr: [], outputBytes: 0, stdoutBytes: 0, stderrBytes: 0,
    truncated: false, timedOut: false, startedAt: Date.now(), timer: null, child: null,
    timeoutMs: 0, lineBuffer: '', streamDirty: false, flusher: null
  });

  // CLI 的 stdout 是 JSON Lines，关掉进程才解析一次的话，界面上十几分钟只看到「还在执行」。
  // 这里逐行喂给执行器自己的 streamActivity，把思考与工具调用即时写成 activity。
  function recordActivity(task, controller, entry) {
    if (!entry || typeof entry.text !== 'string') return;
    const kind = entry.kind || 'note';
    // 流式分片（思考 delta、纯文本 chunk）不该铺成几十条碎片：同类的上一段还在就往后接。
    const list = Array.isArray(task.activity) ? task.activity : [];
    const last = list[list.length - 1];
    if (entry.append === true && last && last.kind === kind && last.text.length < 800) {
      last.text = sanitizeText(`${last.text}${entry.text}`, 4000);
      last.at = new Date().toISOString();
      task.updatedAt = last.at;
      controller.streamDirty = true;
      return;
    }
    const text = sanitizeText(entry.text, 4000).trim();
    if (!text) return;
    if (last && last.kind === kind && last.text === text) return;
    const detail = typeof entry.detail === 'string' ? sanitizeText(entry.detail, 2000) : '';
    task.activity = [...list, { at: new Date().toISOString(), kind, text, ...(detail ? { detail } : {}) }].slice(-60);
    task.updatedAt = new Date().toISOString();
    controller.streamDirty = true;
  }

  function trackStream(task, controller, chunk) {
    if (typeof streamActivity !== 'function') {
      // 纯文本 CLI：整段 stdout 就是它此刻在说的话，追加到同一条里，进度就是「越写越长」。
      if (streamText) recordActivity(task, controller, { kind: 'note', text: Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk), append: true });
      return;
    }
    controller.lineBuffer = `${controller.lineBuffer || ''}${Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)}`;
    // 单行异常超长（例如把整个文件打进一行）时别让缓冲无限涨。
    if (controller.lineBuffer.length > 1_000_000) controller.lineBuffer = controller.lineBuffer.slice(-200_000);
    let newline;
    while ((newline = controller.lineBuffer.indexOf('\n')) >= 0) {
      const line = controller.lineBuffer.slice(0, newline).trim();
      controller.lineBuffer = controller.lineBuffer.slice(newline + 1);
      if (!line) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (!event || typeof event !== 'object' || Array.isArray(event)) continue;
      let entries;
      try { entries = streamActivity(event); } catch { entries = null; }
      if (!entries) continue;
      for (const entry of Array.isArray(entries) ? entries : [entries]) recordActivity(task, controller, entry);
    }
  }

  const addOutput = (controller, target, chunk, label) => {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    controller[`${label}Bytes`] += bytes.length;
    const remaining = Math.max(0, maxOutputBytes - controller.outputBytes);
    if (remaining) target.push(bytes.subarray(0, remaining));
    if (bytes.length > remaining) controller.truncated = true;
    controller.outputBytes += Math.min(bytes.length, remaining);
  };

  function artifact(task, controller, parsed, extra = {}, runWorkspace = workspace) {
    const error = sanitizeText(parsed.error, 2000);
    // 会话 id 与工作目录只在项目对话（显式 workspace）中回传，普通 CLI 任务不暴露本地路径与会话。
    const projectScoped = Boolean(task?.cliInput?.workspace);
    return {
      executorId: id,
      summary: sanitizeText(parsed.summary, 6000),
      usage: sanitizeUsage(parsed.usage),
      error: error || undefined,
      artifacts: Array.isArray(parsed.artifacts)
        ? [...new Set(parsed.artifacts.map(item => safeArtifactPath(item, runWorkspace)).filter(Boolean))]
        : [],
      stats: safeStats(parsed.stats, parsed, controller),
      exitCode: Number.isInteger(extra.exitCode) ? extra.exitCode : null,
      signal: extra.signal || null,
      timedOut: controller.timedOut,
      truncated: controller.truncated,
      durationMs: Date.now() - controller.startedAt,
      ...(projectScoped && parsed.sessionId ? { sessionId: String(parsed.sessionId).slice(0, 200) } : {}),
      ...(projectScoped && runWorkspace ? { workspace: runWorkspace } : {}),
      ...(extra.cancelled ? { cancelled: true } : {}),
      ...(extra.interrupted ? { interrupted: true } : {})
    };
  }

  function finalize(task, controller, { code = null, signal = null, error } = {}) {
    if (controller.done) return task;
    controller.done = true;
    clearTimeout(controller.timer);
    clearTimeout(controller.exitFallback);
    if (controller.ticker) clearInterval(controller.ticker);
    if (controller.flusher) clearInterval(controller.flusher);
    controllers.delete(task.id);
    const stdout = Buffer.concat(controller.stdout).toString('utf8');
    const stderr = Buffer.concat(controller.stderr).toString('utf8');
    let parsed;
    try {
      parsed = parseOutput({ stdout, stderr, exitCode: code, signal, timedOut: controller.timedOut, spawnError: error });
    } catch {
      parsed = { summary: '', usage: {}, error: 'CLI 结构化输出解析失败', artifacts: [], stats: {} };
    }
    if (!parsed || typeof parsed !== 'object') parsed = { summary: '', usage: {}, error: 'CLI 结构化输出无效', artifacts: [], stats: {} };
    // 超时是最需要说清的原因：它会盖掉 stderr 里的噪声（比如 codex 那句 "Reading additional input from stdin..."），
    // 并且明确告诉用户「文件可能已经改了一半」，否则只会看到一句看不懂的报错。
    if (controller.timedOut) {
      const minutes = Math.max(1, Math.round(((controller.timeoutMs || timeoutMs) / 60000) * 10) / 10);
      parsed.error = `${name} 执行超过 ${minutes} 分钟被中止，已停止等待；它可能已经改了一部分文件，先看产出再决定重试还是手动收尾。`;
    } else if (stderrNoise(parsed.error)) {
      parsed.error = '';
    }
    if (!parsed.error && error) parsed.error = `CLI 启动失败：${error.message}`;
    if (!parsed.error && code !== 0) parsed.error = `CLI 退出码 ${code ?? 'unknown'}`;
    const success = !controller.timedOut && !error && code === 0 && !parsed.error;
    task.status = success ? 'completed' : 'failed';
    task.endedAt = new Date().toISOString();
    task.updatedAt = task.endedAt;
    task.error = success ? undefined : sanitizeText(parsed.error, 2000) || 'CLI 执行失败';
    const cleaned = pruneClutter(task.workspace || workspace, task.startedAt);
    task.artifacts = {
      ...(task.artifacts || {}),
      cli: { ...artifact(task, controller, parsed, { exitCode: code, signal }, task.workspace || workspace), ...(cleaned.length ? { cleaned } : {}) }
    };
    return persist(task);
  }

  function kill(child) {
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM');
      else child.kill('SIGTERM');
    } catch {
      try { child.kill('SIGKILL'); } catch { /* Process may have exited already. */ }
    }
  }

  function launch(task, input, runWorkspace = workspace) {
    if (!binaryInfo.available) throw statusError(`${name} 未配置可用的可执行文件`, 503);
    task.executionStarted = true;
    task.startedAt = new Date().toISOString();
    task.updatedAt = task.startedAt;
    task.cliInput = { ...input };
    task.workspace = runWorkspace;
    persist(task);
    let args;
    try {
      // 真正交给 CLI 的提示词附带统一语言要求；task.cliInput 仍保留用户原文，恢复时不会越叠越长。
      args = buildArgs({ ...input, prompt: withChineseOutput(input.prompt) }, runWorkspace);
      if (!Array.isArray(args) || !args.every(item => typeof item === 'string' && !item.includes('\0'))) throw new Error('CLI 参数模板无效');
    } catch (error) {
      return finalize(task, emptyController(), { error });
    }
    let child;
    // 打包后的 process.execPath 是 electron.exe；用 node 垫片启动时必须显式以 Node 模式运行。
    const childEnv = cliEnvironment(environment);
    if (binaryInfo.executable === process.execPath && environment?.ELECTRON_RUN_AS_NODE === '1') childEnv.ELECTRON_RUN_AS_NODE = '1';
    try {
      child = spawnImpl(binaryInfo.executable, [...prefixArgs, ...args], {
        cwd: runWorkspace,
        env: childEnv,
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: [stdinPrompt ? 'pipe' : 'ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      return finalize(task, emptyController(), { error });
    }
    const runTimeoutMs = input.timeoutMs || timeoutMs;
    const controller = { ...emptyController(), child, timeoutMs: runTimeoutMs };
    controllers.set(task.id, controller);
    // 外部 CLI 一跑就是十几分钟，界面上只写「CLI执行中」用户完全不知道在干什么。
    // 每分钟往 activity 里补一条心跳，详情面板就能看到它还在干活。
    const startedAt = Date.now();
    controller.ticker = setInterval(() => {
      if (controller.done) return;
      const minutes = Math.max(1, Math.round((Date.now() - startedAt) / 60000));
      const list = Array.isArray(task.activity) ? task.activity : [];
      task.activity = [...list, { at: new Date().toISOString(), kind: 'note', text: `${name} 还在执行（已 ${minutes} 分钟）` }].slice(-60);
      persist(task);
    }, 60_000);
    if (typeof controller.ticker.unref === 'function') controller.ticker.unref();
    controller.flusher = setInterval(() => {
      if (controller.done || !controller.streamDirty) return;
      controller.streamDirty = false;
      persist(task);
    }, 500);
    if (typeof controller.flusher.unref === 'function') controller.flusher.unref();
    if (stdinPrompt) {
      child.stdin?.on('error', () => { /* 子进程提前退出时写入会 EPIPE，交给 close 统一结算。 */ });
      child.stdin?.end(withChineseOutput(input.prompt));
    }
    child.stdout?.on('data', chunk => {
      addOutput(controller, controller.stdout, chunk, 'stdout');
      trackStream(task, controller, chunk);
    });
    child.stderr?.on('data', chunk => addOutput(controller, controller.stderr, chunk, 'stderr'));
    child.once('error', error => finalize(task, controller, { error }));
    // 外部 CLI 可能拉起后台同步进程（例如 Codex 的 git fetch）并继承 stdout 管道：
    // 主进程已经退出，close 却要等后台进程关闭管道才触发，工单会一直停在执行中。
    // 以 exit 为准给输出留一点排空时间再结算；close 先到时清除定时器，finalize 本身幂等。
    child.once('exit', (code, signal) => {
      controller.exitFallback = setTimeout(() => finalize(task, controller, { code, signal }), 800);
      controller.exitFallback.unref?.();
    });
    child.once('close', (code, signal) => {
      clearTimeout(controller.exitFallback);
      finalize(task, controller, { code, signal });
    });
    controller.timer = setTimeout(() => {
      if (controller.done) return;
      controller.timedOut = true;
      kill(child);
    }, runTimeoutMs);
    controller.timer.unref?.();
    return task;
  }

  return {
    id,
    name,
    kind,
    available: binaryInfo.available,
    requiresDataset: false,
    capabilities,
    validateInput,
    // 计划/指挥里只给一句话时，按「只读提问」补成结构化输入。
    defaultInput: text => validateInput({ prompt: text }),
    // 引擎在策略变化时调用：让设置页的并发数真正约束执行器，而不是永远卡在 2。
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
        // 工单 id 记在任务上，进程重启后历史工单才读得回过程流（engine.taskFor 靠它核对归属）。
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
        task.status = 'failed';
        task.error = '服务已重启，CLI 任务已中断';
        task.endedAt = new Date().toISOString();
        task.updatedAt = task.endedAt;
        task.artifacts = {
          ...(task.artifacts || {}),
          cli: artifact(task, emptyController(), {
            summary: '', usage: {}, error: task.error, artifacts: [], stats: {}
          }, { interrupted: true })
        };
        persist(task);
        return;
      }
      const cliInput = task.cliInput || { prompt: '', maxTurns: 1 };
      const runWorkspace = cliInput.workspace ? path.resolve(cliInput.workspace) : workspace;
      launch(task, cliInput, runWorkspace);
    },
    stop(task) {
      if (!task) return;
      const controller = controllers.get(task.id);
      if (controller) {
        controller.done = true;
        clearTimeout(controller.timer);
        kill(controller.child);
        controllers.delete(task.id);
      }
      task.status = 'cancelled';
      task.endedAt = new Date().toISOString();
      task.updatedAt = task.endedAt;
      task.error = 'CLI 任务已停止';
      task.artifacts = {
        ...(task.artifacts || {}),
        cli: artifact(task, controller || emptyController(), {
          summary: '', usage: {}, error: task.error, artifacts: [], stats: {}
        }, { cancelled: true })
      };
      persist(task);
    },
    close() {
      for (const [taskId, controller] of controllers) {
        controller.done = true;
        clearTimeout(controller.timer);
        kill(controller.child);
        controllers.delete(taskId);
      }
    }
  };
}

export const cliBinaryStatus = binary => executableStatus(binary);
