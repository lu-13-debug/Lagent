import {
  createCliExecutor,
  cliDefaultMaxTurns,
  normalizeCliInput,
  parseJsonLines,
  readOnlyPrompt,
  safeArtifactPath,
  sanitizeText,
  slashPrompt,
  withChineseOutput,
  writablePrompt
} from './cli.js';
import { findCodexBinary } from './discover.js';

const MAX_SUMMARY = 6000;

const eventError = event => {
  if (event?.type === 'error') return event.message || event.error?.message || event.error;
  if (['turn.failed', 'thread.failed', 'error'].includes(event?.type)) return event.error?.message || event.message || event.error;
  if (event?.item?.type === 'error') return event.item.message || event.item.error?.message;
  return '';
};

export function parseCodexOutput({ stdout, stderr, exitCode }) {
  const { events, malformed } = parseJsonLines(stdout);
  const summaries = [];
  const artifacts = [];
  const fatal = [];
  const warnings = [];
  const stats = { events: events.length, malformedLines: malformed, agentMessages: 0, commands: 0, fileChanges: 0, tools: 0 };
  let usage = {};
  let sessionId = '';

  for (const event of events) {
    if (event.type === 'thread.started' && typeof event.thread_id === 'string') sessionId = event.thread_id;
    if (typeof event.thread_id === 'string' && event.thread_id && !sessionId) sessionId = event.thread_id;
    if (event.type === 'turn.completed' && event.usage) usage = event.usage;
    // codex 会把「配置项被忽略」这类无害提示也发成 error 事件；真正的失败是顶层 error 或 turn.failed。
    // 若不区分，用户只会看到噪音提示，看不到「Model is unavailable」这类真正的原因。
    const error = eventError(event);
    if (error) {
      const bucket = event?.item?.type === 'error' ? warnings : fatal;
      bucket.push(sanitizeText(String(error), 2000));
    }
    const item = event.item || event;
    if (event.type === 'item.completed' && item?.type === 'agent_message') {
      stats.agentMessages += 1;
      if (typeof item.text === 'string' && item.text.trim()) summaries.push(item.text.trim());
    }
    if (event.type === 'item.completed' && item?.type === 'command_execution') stats.commands += 1;
    if (event.type === 'item.completed' && item?.type === 'mcp_tool_call') stats.tools += 1;
    if (event.type === 'item.completed' && item?.type === 'file_change') {
      stats.fileChanges += 1;
      for (const change of Array.isArray(item.changes) ? item.changes : []) {
        if (change?.path) artifacts.push(change.path);
      }
      if (item.path) artifacts.push(item.path);
    }
  }

  const stderrText = sanitizeText(stderr, 2000);
  const failure = exitCode !== 0 ? (fatal.find(Boolean) || stderrText || warnings.find(Boolean) || '') : '';
  return {
    summary: sanitizeText(summaries.join('\n\n'), MAX_SUMMARY),
    usage,
    error: failure,
    artifacts,
    stats,
    ...(sessionId ? { sessionId } : {})
  };
}

// codex exec --json 边跑边吐 item.* 事件：reasoning 是它的思考，command_execution / file_change
// 是它在做什么。以前只在退出后解析一遍，界面十几分钟看不到东西，这里映射成 activity 实时推给界面。
export function codexStreamActivity(event) {
  const item = event?.item;
  if (!item || typeof item !== 'object') return null;
  const done = event.type === 'item.completed';
  if (item.type === 'reasoning') {
    const text = typeof item.text === 'string'
      ? item.text
      : Array.isArray(item.summary) ? item.summary.map(part => part?.text ?? part).filter(Boolean).join('\n') : '';
    return typeof text === 'string' && text.trim() ? { kind: 'thought', text } : null;
  }
  if (!done) return null;
  if (item.type === 'command_execution') return { kind: 'tool', text: String(item.command || item.name || '运行命令').slice(0, 200) };
  if (item.type === 'mcp_tool_call') return { kind: 'tool', text: `MCP 工具 ${item.server ? `${item.server}.` : ''}${item.tool || '调用'}` };
  if (item.type === 'file_change') {
    const changed = (Array.isArray(item.changes) ? item.changes : []).map(change => change?.path).filter(Boolean);
    const paths = changed.length ? changed : (item.path ? [item.path] : []);
    return { kind: 'note', text: paths.length ? `改写 ${paths.slice(0, 4).join('、')}` : '改写了文件' };
  }
  if (item.type === 'agent_message' && typeof item.text === 'string' && item.text.trim()) {
    return { kind: 'note', text: item.text.trim().slice(0, 240) };
  }
  return null;
}

export function codexExecutor({
  store,
  cwd,
  binary = process.env.LAGENT_CODEX_CLI,
  timeoutMs = Number(process.env.LAGENT_CLI_TIMEOUT_MS) || 3_600_000,
  maxOutputBytes = 8 * 1024 * 1024,
  spawnImpl,
  environment = process.env
}) {
  const validateInput = input => normalizeCliInput(input, { defaultMaxTurns: cliDefaultMaxTurns(environment), maxTurns: 120, maxPromptBytes: 64 * 1024 });
  const resolvedBinary = binary || findCodexBinary(environment);
  const buildArgs = (input, workspace) => {
    const write = input.write === true;
    // Windows 上 codex 的 apply_patch 是个 .bat 转发的，多行补丁经 cmd/PowerShell 转发时
    // 换行与引号会被吃掉，于是出现「Failed to write file …」这种假失败。明确让它改用
    // 直接写文件的方式，能省掉好几轮试错（实测同一任务从 14 分钟失败变成一次写成）。
    const windowsNote = process.platform === 'win32'
      ? '\n\n（Windows 环境：写多行文件不要用 apply_patch —— 这里的补丁会被 shell 的引号规则吃掉而写入失败。请直接用 shell 命令写文件，例如 powershell -NoProfile -Command "Set-Content -LiteralPath <路径> -Value <内容> -Encoding utf8"。）'
      : '';
    // 实测它会往用户项目里塞 .spec-workflow 脚手架和整个 .browser-smoke-profile 浏览器配置目录，
    // 几百个文件，用户打开项目只会一脸问号。产物只写任务要求的文件。
    const noScaffoldNote = '\n\n（只写任务要求的文件：不要在工作目录里生成工作流脚手架（如 .spec-workflow）、浏览器/调试配置（如 .browser-smoke-profile）、临时截图或临时页面；需要自检就用 node --check 或直接读文件。）\n（也不要在命令行里内联多行内容——here-string、@\'...\'@、$x = @"..."@ 这类写法在 Windows 上会把引号弄坏，命令直接起不来。要写文件就用写文件工具或 Set-Content，要自检就跑 node --check。）';
    const prompt = (input.slash ? withChineseOutput(slashPrompt(input)) : (write ? writablePrompt(input) : readOnlyPrompt(input))) + windowsNote + noScaffoldNote;
    // 项目目录不一定是 git 仓库（例如 D:\test），codex 默认会拒绝非受信目录并直接退出；
    // 写入范围已经由本软件的审批闸门与 sandbox 参数限制，这里放开仓库检查。
    const modelArgs = input.model ? ['-m', input.model] : [];
    // Codex 用 config 指定推理强度；最高档映射到它支持的 xhigh。
    const effortArgs = input.effort && input.effort !== 'default'
      ? ['-c', `model_reasoning_effort="${input.effort === 'max' ? 'xhigh' : input.effort}"`]
      : [];
    if (input.resume) {
      return ['exec', 'resume', '--json', '--skip-git-repo-check', ...modelArgs, ...effortArgs, ...(write ? ['-c', 'sandbox_mode="workspace-write"'] : []), input.resume, prompt];
    }
    return ['exec', '--json', '--sandbox', write ? 'workspace-write' : 'read-only', '--skip-git-repo-check', ...modelArgs, ...effortArgs, '-C', workspace, prompt];
  };
  const executor = createCliExecutor({
    id: 'codex',
    name: 'Codex CLI',
    kind: 'cli',
    store,
    cwd,
    binary: resolvedBinary,
    timeoutMs,
    maxOutputBytes,
    spawnImpl,
    environment,
    validateInput,
    buildArgs,
    parseOutput: parseCodexOutput,
    streamActivity: codexStreamActivity,
    capabilities: ['cli', 'codex', 'read-only', 'jsonl', 'human-approval', 'project-write', 'resume-session']
  });
  executor.buildArgs = buildArgs;
  executor.parseOutput = parseCodexOutput;
  executor.safeArtifactPath = value => safeArtifactPath(value, cwd);
  return executor;
}
