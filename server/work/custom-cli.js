// 自定义 CLI：用户在设置里填命令、参数模板、输入方式与输出解析，不改代码就能接入清单外的 Agent。
// 全部通过 execFile/spawn（shell:false）启动，参数按数组传递；配置只写本地 JSON 文件。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createCliExecutor, normalizeCliInput, sanitizeText } from './executors/cli.js';
import { resolveLocalCommand } from './providers.js';

export const CUSTOM_CLI_LIMITS = Object.freeze({ max: 10, maxArgs: 30, maxArgChars: 200, maxOutputBytes: 16 * 1024 * 1024 });
const CAPABILITIES = new Set(['cli', 'reads', 'writes', 'commands', 'project-write', 'read-only', 'text-output', 'jsonl-output', 'office', 'browser', 'search']);
const INPUT_MODES = new Set(['arg', 'stdin']);
const OUTPUT_PARSERS = new Set(['text', 'jsonl']);
const ID_RE = /^custom-[a-z0-9-]{1,32}$/;
const statusError = (message, status = 400) => Object.assign(new Error(message), { status });

const text = (value, label, max) => {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw statusError(`${label}不能为空`);
  if (raw.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)) throw statusError(`${label}无效或过长`);
  return raw;
};

const stringList = (value, label, max, maxChars) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max) throw statusError(`${label}必须是最多 ${max} 项的数组`);
  return value.map(item => {
    if (typeof item !== 'string' || item.length > maxChars || /[\u0000\r\n]/.test(item)) throw statusError(`${label}格式无效`);
    return item;
  });
};

export function normalizeCustomCli(input = {}, existing = null) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw statusError('自定义 Agent 参数必须为对象');
  const name = text(input.name ?? existing?.name, '名称', 40);
  const command = text(input.command ?? existing?.command, '命令', 260);
  const inputMode = INPUT_MODES.has(input.inputMode ?? existing?.inputMode) ? (input.inputMode ?? existing?.inputMode) : 'arg';
  const outputParser = OUTPUT_PARSERS.has(input.outputParser ?? existing?.outputParser) ? (input.outputParser ?? existing?.outputParser) : 'text';
  const args = stringList(input.args ?? existing?.args, '参数模板', CUSTOM_CLI_LIMITS.maxArgs, CUSTOM_CLI_LIMITS.maxArgChars);
  if (inputMode === 'arg' && !args.some(item => item.includes('{prompt}'))) throw statusError('arg 模式至少要在参数模板里放一个 {prompt}');
  if (inputMode === 'stdin' && args.some(item => item.includes('{prompt}'))) throw statusError('stdin 模式的参数模板不能包含 {prompt}');
  const capabilities = [...new Set(['cli', ...stringList(input.capabilities ?? existing?.capabilities, '能力标签', 20, 30)])];
  const unknown = capabilities.filter(item => !CAPABILITIES.has(item));
  if (unknown.length) throw statusError(`不支持的能力标签：${unknown.join('、')}`);
  const healthArgs = stringList(input.healthArgs ?? existing?.healthArgs ?? ['--version'], '健康检查参数', 10, CUSTOM_CLI_LIMITS.maxArgChars);
  const timeoutMs = Number(input.timeoutMs ?? existing?.timeoutMs ?? 20 * 60 * 1000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 2 * 60 * 60 * 1000) throw statusError('超时必须是 1 秒到 2 小时的整数毫秒');
  const maxOutputBytes = Number(input.maxOutputBytes ?? existing?.maxOutputBytes ?? 8 * 1024 * 1024);
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1024 || maxOutputBytes > CUSTOM_CLI_LIMITS.maxOutputBytes) throw statusError('输出上限必须是 1KB-16MB 的整数');
  const id = existing?.id || (ID_RE.test(input.id || '') ? input.id : `custom-${createHash('sha1').update(name).digest('hex').slice(0, 8)}`);
  return { id, name, command, args, inputMode, outputParser, capabilities, healthArgs, timeoutMs, maxOutputBytes, enabled: typeof input.enabled === 'boolean' ? input.enabled : existing?.enabled ?? true, ...(existing?.createdAt ? { createdAt: existing.createdAt } : {}) };
}

function parseTextOutput({ stdout, stderr, exitCode }) {
  const output = String(stdout || '').trim();
  const error = exitCode === 0 ? '' : sanitizeText(String(stderr || '').trim(), 2000) || `CLI 退出码 ${exitCode}`;
  return { summary: sanitizeText(output, 6000), usage: {}, error, artifacts: [], stats: { events: 0, stdoutBytes: Buffer.byteLength(stdout || ''), stderrBytes: Buffer.byteLength(stderr || '') } };
}

export function parseJsonlOutput({ stdout, stderr, exitCode }) {
  const lines = String(stdout || '').split(/\r?\n/).filter(line => line.trim());
  const texts = [];
  const artifacts = [];
  let events = 0;
  for (const line of lines) {
    let value;
    try { value = JSON.parse(line); } catch { continue; }
    events += 1;
    const content = [value?.text, value?.content, value?.message, value?.result].find(item => typeof item === 'string' && item.trim());
    if (content) texts.push(content.trim());
    for (const file of Array.isArray(value?.artifacts) ? value.artifacts : []) {
      if (typeof file === 'string' && file && !file.startsWith('/') && !/^[A-Za-z]:/.test(file)) artifacts.push(file.replaceAll('\\', '/'));
    }
  }
  const error = exitCode === 0 ? '' : sanitizeText(texts.join('\n') || String(stderr || '').trim(), 2000) || `CLI 退出码 ${exitCode}`;
  return {
    summary: sanitizeText(texts.join('\n') || String(stdout || '').trim(), 6000),
    usage: {},
    error,
    artifacts: [...new Set(artifacts)].slice(0, 50),
    stats: { events, stdoutBytes: Buffer.byteLength(stdout || ''), stderrBytes: Buffer.byteLength(stderr || '') }
  };
}

// 用户通常填 `agent` 而不是绝对路径：先按 PATH（含 npm 的 .cmd 垫片）解析；
// 解析不到时保留原文，createCliExecutor 会以 available=false 出现，不参与路由。
function resolvedCommand(config, environment) {
  const resolved = resolveLocalCommand(config.command, environment);
  if (!resolved) return { binary: config.command, prefix: [] };
  return { binary: resolved.command, prefix: Array.isArray(resolved.args) ? resolved.args : [] };
}

// 能力标签是用户能看懂的说法，路由用的是标准能力名与任务画像；
// project-write/read-only/office/search 在注册时翻译一次，避免自定义 Agent 永远只被当成写代码的。
const TAG_CAPABILITY = new Map([['project-write', 'writes'], ['read-only', 'reads']]);
function routedProfile(config) {
  const tags = new Set(config.capabilities);
  const capabilities = [...new Set(config.capabilities.map(tag => TAG_CAPABILITY.get(tag) || tag))];
  const research = tags.has('search') || tags.has('browser');
  return {
    capabilities,
    domains: tags.has('office') ? ['office', 'desktop'] : research ? ['research'] : ['code'],
    deliverables: tags.has('office') ? ['docx', 'pptx', 'xlsx'] : research ? ['plan'] : ['patch']
  };
}

export function customCliExecutor(config, { store, cwd, environment = process.env } = {}) {
  if (!store || typeof cwd !== 'string' || !cwd) throw new TypeError('自定义 CLI 执行器需要 store 与 cwd');
  const command = resolvedCommand(config, environment);
  const profile = routedProfile(config);
  return Object.assign(createCliExecutor({
    id: config.id,
    name: config.name,
    store,
    cwd,
    binary: command.binary,
    binaryPrefix: command.prefix,
    capabilities: profile.capabilities,
    timeoutMs: config.timeoutMs,
    maxOutputBytes: config.maxOutputBytes,
    environment,
    validateInput: input => normalizeCliInput(input, { defaultMaxTurns: 8, maxTurns: 120, maxPromptBytes: 64 * 1024 }),
    buildArgs: (input, workspace) => config.args.map(item => item.replaceAll('{prompt}', input.prompt).replaceAll('{workspace}', workspace)),
    parseOutput: config.outputParser === 'jsonl' ? parseJsonlOutput : parseTextOutput,
    stdinPrompt: config.inputMode === 'stdin',
    streamText: true
  }), { domains: profile.domains, deliverables: profile.deliverables });
}

export function loadCustomClis(file) {
  try {
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(rows)) return [];
    return rows.slice(0, CUSTOM_CLI_LIMITS.max).flatMap(row => {
      try { return [normalizeCustomCli(row)]; } catch { return []; }
    });
  } catch {
    return [];
  }
}

function writeCustomClis(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(rows, null, 2)}\n`, 'utf8');
  fs.renameSync(temp, file);
}

const execFileAsync = (command, args, options) => new Promise((resolve, reject) => {
  execFile(command, args, options, (error, stdout, stderr) => error
    ? reject(Object.assign(error, { stdout: String(stdout || ''), stderr: String(stderr || '') }))
    : resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') }));
});

export function createCustomCliService({ file, store, cwd, environment = process.env } = {}) {
  if (!file || !store || !cwd) throw new TypeError('自定义 CLI 服务需要 file、store 与 cwd');
  const list = () => loadCustomClis(file);
  const publicOf = config => ({ ...config, command: config.command, args: [...config.args], capabilities: [...config.capabilities], healthArgs: [...config.healthArgs] });
  function save(input = {}) {
    const rows = list();
    const existing = input.id ? rows.find(row => row.id === input.id) || null : null;
    if (!existing && rows.length >= CUSTOM_CLI_LIMITS.max) throw statusError(`最多配置 ${CUSTOM_CLI_LIMITS.max} 个自定义 Agent`, 429);
    const normalized = normalizeCustomCli(input, existing);
    // 同名新建会得到同一个 sha1 短 id：补序号，避免两条配置共用一个执行器 id。
    let config = normalized;
    if (!existing) {
      let suffix = 1;
      while (rows.some(row => row.id === config.id)) {
        suffix += 1;
        config = { ...normalized, id: `${normalized.id}-${suffix}` };
      }
    }
    const next = existing ? rows.map(row => row.id === config.id ? config : row) : [...rows, config];
    writeCustomClis(file, next);
    return publicOf(config);
  }
  function remove(id) {
    const rows = list();
    if (!rows.some(row => row.id === id)) throw statusError('自定义 Agent 不存在', 404);
    writeCustomClis(file, rows.filter(row => row.id !== id));
    return { id };
  }
  async function health(id) {
    const config = list().find(row => row.id === id);
    if (!config) throw statusError('自定义 Agent 不存在', 404);
    const startedAt = Date.now();
    const command = resolvedCommand(config, environment);
    try {
      const { stdout } = await execFileAsync(command.binary, [...command.prefix, ...config.healthArgs], { timeout: 5000, windowsHide: true, shell: false, maxBuffer: 64 * 1024 });
      const version = stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean) || '';
      return { ok: true, version: sanitizeText(version, 120), durationMs: Date.now() - startedAt };
    } catch (error) {
      const message = error?.code === 'ENOENT'
        ? '命令不存在或不在 PATH 中'
        : error?.code === 'EACCES'
          ? '命令没有执行权限'
          // 健康检查失败只回原因，不把本机绝对路径带进界面或日志。
          : sanitizeText(String(error?.stderr || error?.message || '健康检查失败'), 200).replace(/(?:[A-Za-z]:[\\/]|\/)[^\s"'，。；]+/g, '[路径]');
      return { ok: false, exitCode: Number.isInteger(error?.code) ? error.code : null, message, durationMs: Date.now() - startedAt };
    }
  }
  function executors() {
    return list().filter(config => config.enabled).map(config => customCliExecutor(config, { store, cwd, environment }));
  }
  return { list: () => list().map(publicOf), save, remove, health, executors, file };
}
