// 本机 Agent 发现：只读地收集安装痕迹，不启动任何 Agent、不修改用户文件。
// 数据源：配置目录、PATH 命令、开始菜单/桌面快捷方式、Programs/AppData 目录、
// 注册表卸载项、LOCALAPPDATA 数据目录、运行中进程、用户自定义 profiles。
import { access, readFile, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {
  AGENT_CATALOG, agentMeta, isNoiseName, looksLikeAgentName, matchAgentByName, slugifyDiscovered
} from '../application/agent-registry.js';

const COMMAND_TIMEOUT_MS = 5000;
const MAX_COMMAND_OUTPUT = 2 * 1024 * 1024;
const MAX_EVIDENCE = 16;
const MAX_SHORTCUT_FILES = 400;
const MAX_SCAN_DIRS = 300;
const MAX_SCAN_FILES = 1500;
const MAX_LNK_TARGETS = 12;
const MAX_PROFILE_BYTES = 256 * 1024;

const UNC_OR_DRIVE = String.raw`(?:[A-Za-z]:\\|\\\\[^\\/\s]+\\[^\\/\s]+\\)[^\x00-\x1f"'<>|?*]{0,220}?\.(?:exe|cmd|bat)`;

function decodeCommandOutput(buffer) {
  if (typeof buffer === 'string') return buffer;
  if (!buffer || !buffer.length) return '';
  const utf8 = new TextDecoder('utf-8').decode(buffer);
  if (!utf8.includes('\uFFFD')) return utf8;
  try { return new TextDecoder('gbk').decode(buffer); } catch { return utf8; }
}

function defaultRunCommand(file, args, { env, timeoutMs = COMMAND_TIMEOUT_MS } = {}) {
  return new Promise(resolve => {
    try {
      execFile(file, args, {
        env, timeout: timeoutMs, windowsHide: true, maxBuffer: MAX_COMMAND_OUTPUT, encoding: 'buffer'
      }, (error, stdout, stderr) => {
        resolve({
          ok: !error,
          code: typeof error?.code === 'number' ? error.code : error ? 1 : 0,
          stdout: decodeCommandOutput(stdout),
          stderr: decodeCommandOutput(stderr)
        });
      });
    } catch (error) {
      resolve({ ok: false, code: 1, stdout: '', stderr: String(error?.message || error) });
    }
  });
}

// .lnk 是二进制格式；不引入解析库，只在原始字节里找指向真实 .exe/.cmd/.bat 的绝对路径。
export function parseLnkTargets(buffer) {
  if (!buffer || !buffer.length) return [];
  const texts = [];
  try { texts.push(buffer.toString('utf16le')); } catch { /* ignore */ }
  texts.push(buffer.toString('latin1'));
  const hits = new Set();
  const pattern = new RegExp(UNC_OR_DRIVE, 'gi');
  for (const text of texts) {
    for (const match of text.matchAll(pattern)) {
      const value = match[0].replace(/[\u0000-\u001f]+$/g, '').replace(/^"|"$/g, '').trim();
      if (value.length > 4 && value.length < 320) hits.add(value);
    }
  }
  return [...hits].slice(0, MAX_LNK_TARGETS);
}

export function parseRegUninstall(text) {
  const rows = [];
  let current = null;
  const flush = () => {
    if (current?.displayName) rows.push(current);
    current = null;
  };
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^\s*HKEY_/i.test(line)) { flush(); continue; }
    const match = line.match(/^\s*(DisplayName|InstallLocation|DisplayIcon)\s+REG_(?:SZ|EXPAND_SZ)\s+(.*)$/i);
    if (!match) continue;
    if (!current) current = { displayName: '', installLocation: '', displayIcon: '' };
    const key = match[1].toLowerCase();
    const value = match[2].trim();
    if (key === 'displayname') current.displayName = value;
    else if (key === 'installlocation') current.installLocation = value;
    else current.displayIcon = value;
  }
  flush();
  return rows;
}

export function parseTasklistCsv(text) {
  const names = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const quoted = line.match(/^"([^"]+)"/);
    const value = quoted ? quoted[1] : line.trim().split(/[,\t]/)[0];
    const name = String(value || '').trim().replace(/^"|"$/g, '');
    if (name) names.push(name);
  }
  return [...new Set(names)];
}

function parseProcessList(text, platform) {
  if (platform === 'win32') return parseTasklistCsv(text);
  return [...new Set(String(text || '').split(/\r?\n/).map(line => path.basename(line.trim())).filter(Boolean))];
}

export function parseAgentProfiles(text) {
  const parsed = JSON.parse(String(text || ''));
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.agents) ? parsed.agents : [];
  const profiles = [];
  for (const raw of list.slice(0, 50)) {
    if (!raw || typeof raw !== 'object') continue;
    const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 80) : '';
    if (!name) continue;
    const detectPaths = Array.isArray(raw.detectPaths)
      ? raw.detectPaths.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim().slice(0, 300)).slice(0, 20)
      : [];
    const instructionFiles = Array.isArray(raw.instructionFiles)
      ? raw.instructionFiles.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim().slice(0, 120)).slice(0, 20)
      : [];
    const rawId = typeof raw.id === 'string' ? raw.id.trim().toLowerCase() : '';
    const id = /^[a-z][a-z0-9-]{1,39}$/.test(rawId) ? rawId : `profile-${slugifyDiscovered(name, createHash('sha1').update(name).digest('hex'))}`;
    profiles.push({ id, name, detectPaths, instructionFiles });
  }
  return profiles;
}

export function expandAgentPath(raw, { env = process.env, home = '', platform = process.platform } = {}) {
  let value = String(raw || '');
  if (!value) return '';
  if (value === '~') value = home;
  else if (value.startsWith('~/') || value.startsWith('~\\')) value = (platform === 'win32' ? path.win32 : path.posix).join(home, value.slice(2));
  value = value.replace(/%([^%]+)%/g, (_, key) => env[key] ?? env[key.toUpperCase()] ?? env[key.toLowerCase()] ?? '');
  if (platform !== 'win32') value = value.replace(/\\/g, '/');
  return value;
}

async function exists(target) {
  if (!target) return false;
  try { await access(target, constants.F_OK); return true; } catch { return false; }
}

async function readdirSafe(directory) {
  try { return await readdir(directory, { withFileTypes: true }); } catch { return []; }
}

async function findOnPath(command, env, platform) {
  const rawPath = env.PATH ?? env.Path ?? env.path ?? '';
  const extensions = platform === 'win32'
    ? String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').map(item => item.trim().toLowerCase()).filter(Boolean).map(item => item.startsWith('.') ? item : `.${item}`)
    : [''];
  for (const entry of String(rawPath).split(path.delimiter)) {
    const directory = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!directory) continue;
    for (const commandName of [command]) {
      for (const extension of extensions) {
        const candidate = path.join(directory, platform === 'win32' ? `${commandName}${extension}` : commandName);
        if (await exists(candidate)) return candidate;
      }
    }
  }
  return null;
}

function normalizeInstallPath(value) {
  if (!value) return '';
  let text = String(value).trim().replace(/^"|"$/g, '');
  text = text.replace(/,\s*-?\d+\s*$/, '').trim();
  return text.slice(0, 300);
}

function makeCollector() {
  const entries = new Map();
  const discovered = new Map();
  const ensure = id => {
    if (!entries.has(id)) entries.set(id, { evidence: [], running: false });
    return entries.get(id);
  };
  const add = (id, evidence) => {
    const target = ensure(id);
    if (evidence && !target.evidence.some(item => item.kind === evidence.kind && (item.path || '') === (evidence.path || ''))) {
      if (target.evidence.length < MAX_EVIDENCE) target.evidence.push(evidence);
    }
    if (evidence?.kind === 'shortcut' || evidence?.kind === 'registry' || evidence?.kind === 'program-dir') {
      if (!target.installPath && evidence.target) target.installPath = evidence.target;
    }
    if (evidence?.kind === 'process') target.running = true;
    return target;
  };
  const addDiscovered = (name, evidence, hint) => {
    const base = looksLikeAgentName(name) || hint ? slugifyDiscovered(hint || name, createHash('sha1').update(String(name)).digest('hex')) : '';
    if (!base) return null;
    const id = `found-${base}`.slice(0, 40);
    if (!discovered.has(id)) discovered.set(id, { id, name: String(name || base).slice(0, 80), evidence: [], running: false });
    const item = discovered.get(id);
    if (evidence && !item.evidence.some(row => row.kind === evidence.kind && (row.path || '') === (evidence.path || ''))) {
      if (item.evidence.length < MAX_EVIDENCE) item.evidence.push(evidence);
    }
    if (evidence?.target && !item.installPath) item.installPath = evidence.target;
    if (evidence?.kind === 'process') item.running = true;
    return id;
  };
  return { entries, discovered, add, addDiscovered };
}

async function collectConfigDirs(collector, env, home, platform) {
  await Promise.all(AGENT_CATALOG.map(async meta => {
    for (const raw of meta.configPaths || []) {
      const expanded = expandAgentPath(raw, { env, home, platform });
      if (!expanded) continue;
      if (await exists(expanded)) collector.add(meta.id, { kind: 'config-dir', path: expanded, target: raw });
    }
  }));
}

async function collectCommands(collector, env, platform) {
  await Promise.all(AGENT_CATALOG.filter(meta => meta.commands?.length).map(async meta => {
    for (const command of meta.commands) {
      const found = await findOnPath(command, env, platform);
      if (found) {
        collector.add(meta.id, { kind: 'command', path: found, target: command });
        break;
      }
    }
  }));
}

async function walkShortcuts(directory, depth, budget, out) {
  if (depth < 0 || budget.files >= MAX_SHORTCUT_FILES) return;
  for (const item of await readdirSafe(directory)) {
    if (budget.files >= MAX_SHORTCUT_FILES) return;
    const full = path.join(directory, item.name);
    if (item.isDirectory()) await walkShortcuts(full, depth - 1, budget, out);
    else if (item.isFile() && item.name.toLowerCase().endsWith('.lnk')) {
      budget.files += 1;
      out.push(full);
    }
  }
}

async function collectShortcuts(collector, env, home, platform, runCommand) {
  if (platform !== 'win32') return;
  const roots = [
    env.APPDATA && path.join(env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    env.PROGRAMDATA && path.join(env.PROGRAMDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    env.USERPROFILE && path.join(env.USERPROFILE, 'Desktop'),
    env.PUBLIC && path.join(env.PUBLIC, 'Desktop'),
    home && path.join(home, 'Desktop')
  ].filter(Boolean);
  const files = [];
  const budget = { files: 0 };
  for (const root of new Set(roots.map(item => path.resolve(item)))) await walkShortcuts(root, 4, budget, files);
  for (const shortcut of files) {
    let buffer;
    try { buffer = await readFile(shortcut); } catch { continue; }
    const targets = parseLnkTargets(buffer);
    const shortcutBase = path.basename(shortcut, path.extname(shortcut));
    for (const target of targets) {
      if (!(await exists(target))) continue;
      const targetBase = path.basename(target, path.extname(target));
      const matched = matchAgentByName(targetBase) || matchAgentByName(shortcutBase);
      if (matched) {
        collector.add(matched, { kind: 'shortcut', path: shortcut, target });
        break;
      }
      if (looksLikeAgentName(targetBase) && !isNoiseName(targetBase)) {
        collector.addDiscovered(targetBase, { kind: 'shortcut', path: shortcut, target });
        break;
      }
    }
  }
}

async function scanExeDirectory(root, depth, budget, out, currentDepth = 0) {
  if (currentDepth > depth || budget.dirs >= MAX_SCAN_DIRS || budget.files >= MAX_SCAN_FILES) return;
  budget.dirs += 1;
  for (const item of await readdirSafe(root)) {
    if (budget.dirs >= MAX_SCAN_DIRS || budget.files >= MAX_SCAN_FILES) return;
    const full = path.join(root, item.name);
    if (item.isDirectory()) await scanExeDirectory(full, depth, budget, out, currentDepth + 1);
    else if (item.isFile() && /\.(?:exe|cmd|bat)$/i.test(item.name)) {
      budget.files += 1;
      out.push(full);
    }
  }
}

async function collectProgramDirs(collector, env, platform) {
  if (platform !== 'win32') return;
  const roots = [
    env.LOCALAPPDATA && { dir: path.join(env.LOCALAPPDATA, 'Programs'), depth: 2 },
    env.APPDATA && { dir: env.APPDATA, depth: 2 }
  ].filter(Boolean);
  for (const { dir, depth } of roots) {
    if (!(await exists(dir))) continue;
    const exes = [];
    await scanExeDirectory(dir, depth, { dirs: 0, files: 0 }, exes);
    for (const exe of exes) {
      const base = path.basename(exe, path.extname(exe));
      const parent = path.basename(path.dirname(exe));
      const matched = matchAgentByName(base) || matchAgentByName(parent);
      if (matched) {
        collector.add(matched, { kind: 'program-dir', path: exe, target: exe });
        continue;
      }
      if (looksLikeAgentName(base) && !isNoiseName(base) && !isNoiseName(exe)) {
        collector.addDiscovered(base, { kind: 'program-dir', path: exe, target: exe });
      } else if (/^(app|electron|main|launcher)$/i.test(base) && looksLikeAgentName(parent) && !isNoiseName(parent)) {
        collector.addDiscovered(parent, { kind: 'program-dir', path: exe, target: exe });
      }
    }
  }
}

async function collectRegistry(collector, env, platform, runCommand) {
  if (platform !== 'win32') return;
  const keys = [
    'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
  ];
  const results = await Promise.all(keys.map(key => runCommand('reg', ['query', key, '/s'], { env }).catch(() => null)));
  const rows = results.flatMap(result => result?.stdout ? parseRegUninstall(result.stdout) : []);
  for (const row of rows) {
    const icon = normalizeInstallPath(row.displayIcon);
    const location = normalizeInstallPath(row.installLocation);
    const name = String(row.displayName || '').slice(0, 80);
    if (!name) continue;
    const target = location || (/\.(?:exe|cmd|bat)$/i.test(icon) ? icon : '');
    const base = target ? path.basename(target, path.extname(target)) : '';
    const matched = matchAgentByName(name) || matchAgentByName(base);
    if (matched) {
      collector.add(matched, { kind: 'registry', path: target || name, target });
      continue;
    }
    if (looksLikeAgentName(name) && !isNoiseName(name) && !isNoiseName(base)) {
      collector.addDiscovered(name, { kind: 'registry', path: target || name, target });
    }
  }
}

async function collectDataDirs(collector, env, platform) {
  if (platform !== 'win32' || !env.LOCALAPPDATA) return;
  const mappings = [
    ['Qianwen', 'qwen'], ['com.tencent.yuanbao', 'yuanbao'], ['Doubao', 'doubao'],
    ['doubao', 'doubao'], ['kimi-desktop', 'kimi'], ['Moonshot', 'kimi']
  ];
  for (const [dir, id] of mappings) {
    const full = path.join(env.LOCALAPPDATA, dir);
    if (await exists(full)) collector.add(id, { kind: 'data-dir', path: full, target: dir });
  }
}

async function collectProcesses(collector, env, platform, runCommand) {
  const result = platform === 'win32'
    ? await runCommand('tasklist', ['/FO', 'CSV', '/NH'], { env }).catch(() => null)
    : await runCommand('ps', ['-eo', 'comm='], { env }).catch(() => null);
  if (!result?.stdout) return;
  for (const processName of parseProcessList(result.stdout, platform)) {
    const base = path.basename(processName, path.extname(processName));
    if (isNoiseName(base)) continue;
    const matched = matchAgentByName(base);
    if (matched) collector.add(matched, { kind: 'process', path: processName });
  }
}

async function collectUserProfiles(collector, env, home, platform) {
  if (!home) return;
  const file = path.join(home, '.lagent', 'agent-profiles.json');
  let text;
  try {
    const buffer = await readFile(file);
    if (buffer.length > MAX_PROFILE_BYTES) return;
    text = buffer.toString('utf8');
  } catch { return; }
  let profiles = [];
  try { profiles = parseAgentProfiles(text); } catch { return; }
  for (const profile of profiles) {
    const hits = [];
    for (const raw of profile.detectPaths) {
      const expanded = expandAgentPath(raw, { env, home, platform });
      if (expanded && await exists(expanded)) hits.push(expanded);
    }
    if (!hits.length) continue;
    const meta = agentMeta(profile.id);
    if (meta) {
      for (const hit of hits) collector.add(meta.id, { kind: 'profile', path: hit, target: file });
      continue;
    }
    const id = profile.id.startsWith('found-') ? profile.id : `found-${profile.id}`.slice(0, 40);
    if (!collector.discovered.has(id)) {
      collector.discovered.set(id, {
        id, name: profile.name, evidence: [], running: false,
        configPaths: profile.detectPaths, instructionFiles: profile.instructionFiles
      });
    }
    const item = collector.discovered.get(id);
    for (const hit of hits) {
      if (item.evidence.length < MAX_EVIDENCE) item.evidence.push({ kind: 'profile', path: hit, target: file });
    }
    if (!item.installPath) item.installPath = hits[0];
  }
}

export async function discoverLocalAgents({
  env = process.env, platform = process.platform, home = '', runCommand = defaultRunCommand, now = Date.now
} = {}) {
  const resolvedHome = home || env.USERPROFILE || env.HOME || os.homedir();
  const collector = makeCollector();
  const options = { env, home: resolvedHome, platform };
  await Promise.all([
    collectConfigDirs(collector, env, resolvedHome, platform),
    collectCommands(collector, env, platform),
    collectShortcuts(collector, env, resolvedHome, platform, runCommand),
    collectProgramDirs(collector, env, platform),
    collectRegistry(collector, env, platform, runCommand),
    collectDataDirs(collector, env, platform),
    collectProcesses(collector, env, platform, runCommand),
    collectUserProfiles(collector, env, resolvedHome, platform)
  ]);
  const entries = {};
  for (const [id, value] of collector.entries) entries[id] = value;
  // 发现项如果已经被注册表匹配到静态 Agent，就不再重复出现。
  const discovered = [...collector.discovered.values()].filter(item => !entries[item.id]);
  return { generatedAt: now(), platform, entries, discovered };
}
