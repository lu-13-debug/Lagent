import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { workError } from './domain.js';

// 可视化调参面板：只读项目里的 lagent.tunes.json，只写其中显式声明的目标文件（JSON / YAML 单层键 / env）；
// 不执行项目里的任何代码；每次写入前留存快照，可撤销。默认关闭（LAGENT_TUNES=1）。

export const TUNES_FLAG = 'LAGENT_TUNES';
export const TUNES_SCHEMA_FILE = 'lagent.tunes.json';
export const TUNE_HISTORY_KIND = 'tune-history';
export const TUNE_TYPES = Object.freeze(['slider', 'number', 'color', 'select', 'toggle']);
const MAX_PARAMS = 60;
const MAX_HISTORY = 50;
const MAX_FILE_BYTES = 512 * 1024;
const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,39}$/;
const SEGMENT_RE = /^[A-Za-z0-9_$-]{1,40}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export function tunesEnabled(environment = process.env) {
  return environment?.[TUNES_FLAG] === '1';
}

function safeProjectFile(projectPath, relative, { allowSchema = false } = {}) {
  if (typeof relative !== 'string' || !relative.trim()) throw workError('目标文件不能为空', 400);
  const cleaned = relative.trim().replaceAll('\\', '/');
  if (cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) throw workError('目标文件必须是项目内的相对路径', 400);
  const root = path.resolve(projectPath);
  const resolved = path.resolve(root, cleaned);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) throw workError('目标文件超出项目目录，已拒绝', 403);
  const parts = path.relative(root, resolved).split(path.sep).map(part => part.toLowerCase());
  if (parts.some(part => ['.git', '.ssh', '.gnupg'].includes(part))) throw workError('不能写入受保护目录内的文件', 403);
  if (parts.some(part => /^(id_rsa|id_ed25519|credentials\.json)(\.|$)/.test(part))) throw workError('不能写入凭据文件', 403);
  if (!allowSchema && relative === TUNES_SCHEMA_FILE) throw workError('调参目标不能是参数声明文件本身', 400);
  let existing = resolved;
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  try {
    const realRoot = fs.realpathSync(root);
    const realExisting = fs.realpathSync(existing);
    if (realExisting !== realRoot && !realExisting.startsWith(realRoot + path.sep)) throw workError('目标文件通过符号链接指向项目之外，已拒绝', 403);
  } catch (error) {
    if (error?.status) throw error;
  }
  return resolved;
}

function splitJsonPath(raw) {
  if (typeof raw !== 'string' || !raw.trim()) throw workError('参数缺少 JSON 路径（jsonPath）', 400);
  const parts = raw.trim().split('.');
  if (!parts.length || parts.length > 8 || parts.some(part => !SEGMENT_RE.test(part) || part === '__proto__' || part === 'constructor' || part === 'prototype')) throw workError(`JSON 路径不合法：${raw}（只支持字母数字下划线分段，最多 8 层）`, 400);
  return parts;
}

function modeOfFile(file) {
  const lower = String(file || '').toLowerCase();
  const base = lower.split('/').pop() || '';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) return 'yaml';
  if (lower.endsWith('.env') || base.startsWith('.env.') || lower.endsWith('.env.local') || lower.endsWith('.env.example')) return 'env';
  return 'json';
}

function parseScalar(text) {
  const trimmed = String(text).trim();
  if (!trimmed) return '';
  if (/^(true|false)$/i.test(trimmed)) return trimmed.toLowerCase() === 'true';
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) return trimmed.slice(1, -1);
  return trimmed;
}

function formatScalar(value) {
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const text = String(value ?? '');
  return /^[A-Za-z0-9_#./-]+$/.test(text) && !/^(true|false|null)$/i.test(text) ? text : JSON.stringify(text);
}

function readFileText(file) {
  let stat;
  try { stat = fs.statSync(file); } catch { return null; }
  if (!stat.isFile()) throw workError('调参目标不是普通文件', 400);
  if (stat.size > MAX_FILE_BYTES) throw workError('调参目标文件过大（上限 512KB）', 400);
  return fs.readFileSync(file, 'utf8');
}

function readJsonAt(text, parts) {
  if (text === null) return undefined;
  let data;
  try { data = JSON.parse(text); } catch { throw workError('目标 JSON 文件不是合法 JSON，无法读写参数', 409); }
  let cursor = data;
  for (const part of parts) {
    if (cursor === null || typeof cursor !== 'object' || !(part in cursor)) return undefined;
    cursor = cursor[part];
  }
  return cursor;
}

function writeJsonAt(text, parts, value) {
  let data = text === null || !text.trim() ? {} : null;
  if (data === null) {
    try { data = JSON.parse(text); } catch { throw workError('目标 JSON 文件不是合法 JSON，无法写入', 409); }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw workError('目标 JSON 顶层必须是对象', 409);
  let cursor = data;
  for (let index = 0; index < parts.length - 1; index++) {
    const part = parts[index];
    if (cursor[part] === undefined) cursor[part] = {};
    if (!cursor[part] || typeof cursor[part] !== 'object' || Array.isArray(cursor[part])) throw workError(`JSON 路径 ${parts.slice(0, index + 1).join('.')} 不是对象，无法写入`, 409);
    cursor = cursor[part];
  }
  cursor[parts[parts.length - 1]] = value;
  return `${JSON.stringify(data, null, 2)}\n`;
}

function readEnv(text, key) {
  if (text === null) return undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (match && match[1] === key) return parseScalar(match[2]);
  }
  return undefined;
}

function writeEnv(text, key, value) {
  const lines = text === null || !text.trim() ? [] : text.replace(/\s+$/, '').split(/\r?\n/);
  const rendered = `${key}=${formatScalar(value)}`;
  let replaced = false;
  const next = lines.map(line => {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (match && match[1] === key) { replaced = true; return rendered; }
    return line;
  });
  if (!replaced) next.push(rendered);
  return `${next.join('\n')}\n`;
}

function readYaml(text, key) {
  if (text === null) return undefined;
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Za-z0-9_$-]+)\s*:\s*(.*)$/.exec(line);
    if (match && match[1] === key) return parseScalar(match[2]);
  }
  return undefined;
}

function writeYaml(text, key, value) {
  const lines = text === null || !text.trim() ? [] : text.replace(/\s+$/, '').split(/\r?\n/);
  const rendered = `${key}: ${formatScalar(value)}`;
  let replaced = false;
  const next = lines.map(line => {
    const match = /^([A-Za-z0-9_$-]+)\s*:/.exec(line);
    if (match && match[1] === key) { replaced = true; return rendered; }
    return line;
  });
  if (!replaced) next.push(rendered);
  return `${next.join('\n')}\n`;
}

function readTarget(file, mode, keyParts) {
  const text = readFileText(file);
  if (mode === 'json') return readJsonAt(text, keyParts);
  if (mode === 'env') return readEnv(text, keyParts[0]);
  return readYaml(text, keyParts[0]);
}

function writeTarget(text, mode, keyParts, value) {
  if (mode === 'json') return writeJsonAt(text, keyParts, value);
  if (mode === 'env') return writeEnv(text, keyParts[0], value);
  return writeYaml(text, keyParts[0], value);
}

function normalizeParam(raw, index) {
  if (!raw || typeof raw !== 'object') throw workError(`第 ${index + 1} 个参数格式无效`, 400);
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!NAME_RE.test(name)) throw workError(`参数名不合法：${name || '（空）'}（字母开头，仅字母数字下划线点横线，最长 40）`, 400);
  const type = TUNE_TYPES.includes(raw.type) ? raw.type : null;
  if (!type) throw workError(`参数 ${name} 的类型不支持：${raw.type || '（空）'}（可用：${TUNE_TYPES.join(' / ')}）`, 400);
  const file = typeof raw.file === 'string' ? raw.file.trim() : '';
  if (!file) throw workError(`参数 ${name} 缺少目标文件`, 400);
  const mode = modeOfFile(file);
  const rawKey = typeof raw.key === 'string' && raw.key.trim() ? raw.key.trim() : (typeof raw.jsonPath === 'string' ? raw.jsonPath.trim() : '');
  const segments = mode === 'json' ? splitJsonPath(rawKey) : (() => {
    const one = rawKey.split('.').pop();
    if (!ENV_KEY_RE.test(one) && !SEGMENT_RE.test(one)) throw workError(`参数 ${name} 的键名不合法：${rawKey || '（空）'}`, 400);
    return [one];
  })();
  if (mode === 'env' && !ENV_KEY_RE.test(segments[0])) throw workError(`参数 ${name} 的环境变量名不合法：${rawKey}`, 400);
  if (mode === 'yaml' && rawKey.includes('.')) throw workError(`参数 ${name} 的 YAML 目标只支持顶层键，请使用不含点的键名`, 400);
  const param = {
    name, type, file, key: segments.join('.'), ...(raw.label ? { label: String(raw.label).slice(0, 80) } : {}),
    ...(raw.description ? { description: String(raw.description).slice(0, 200) } : {}),
    ...(raw.step !== undefined && Number.isFinite(Number(raw.step)) && Number(raw.step) > 0 ? { step: Number(raw.step) } : {}),
    ...(raw.unit ? { unit: String(raw.unit).slice(0, 16) } : {})
  };
  if (raw.default !== undefined) param.default = raw.default;
  if (type === 'slider' || type === 'number') {
    if (param.default !== undefined && !Number.isFinite(Number(raw.default))) throw workError(`参数 ${name} 的默认值必须是数字`, 400);
    if (raw.min !== undefined) { if (!Number.isFinite(Number(raw.min))) throw workError(`参数 ${name} 的 min 必须是数字`, 400); param.min = Number(raw.min); }
    if (raw.max !== undefined) { if (!Number.isFinite(Number(raw.max))) throw workError(`参数 ${name} 的 max 必须是数字`, 400); param.max = Number(raw.max); }
    if (type === 'slider' && (param.min === undefined || param.max === undefined || param.min >= param.max)) throw workError(`参数 ${name} 是滑块，必须给出 min < max`, 400);
    if (param.max !== undefined && param.min !== undefined && param.min > param.max) throw workError(`参数 ${name} 的 min 不能大于 max`, 400);
    if (param.default === undefined) param.default = param.min !== undefined ? param.min : 0;
    if (type === 'slider' && raw.step === undefined) param.step = (param.max - param.min) / 100;
  }
  if (type === 'toggle') {
    if (raw.default !== undefined && typeof raw.default !== 'boolean') throw workError(`参数 ${name} 是开关，默认值必须是 true/false`, 400);
    if (raw.default === undefined) param.default = false;
  }
  if (type === 'select') {
    const options = Array.isArray(raw.options) ? raw.options.map(item => String(item)).filter(Boolean).slice(0, 30) : [];
    if (options.length < 2) throw workError(`参数 ${name} 是下拉选择，至少需要 2 个选项`, 400);
    param.options = options;
    if (raw.default === undefined) param.default = options[0];
    if (!options.includes(String(param.default))) throw workError(`参数 ${name} 的默认值不在选项中`, 400);
  }
  if (type === 'color') {
    if (raw.default === undefined) param.default = '#000000';
    if (!COLOR_RE.test(String(raw.default))) throw workError(`参数 ${name} 的颜色默认值需为 #RGB / #RRGGBB 形式`, 400);
  }
  param.mode = mode;
  param.segments = segments;
  return param;
}

function normalizeSchema(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw workError('调参声明必须是 JSON 对象', 400);
  const params = Array.isArray(raw.params) ? raw.params : [];
  if (!params.length) throw workError('调参声明至少需要 1 个参数', 400);
  if (params.length > MAX_PARAMS) throw workError(`调参参数最多 ${MAX_PARAMS} 个`, 400);
  const seen = new Set();
  const normalized = [];
  for (let index = 0; index < params.length; index++) {
    const param = normalizeParam(params[index], index);
    if (seen.has(param.name)) throw workError(`参数名重复：${param.name}`, 400);
    seen.add(param.name);
    normalized.push(param);
  }
  const previewUrl = typeof raw.previewUrl === 'string' ? raw.previewUrl.trim().slice(0, 500) : '';
  if (previewUrl && !/^(https?:\/\/|\/)[^\s]*$/i.test(previewUrl)) throw workError('预览地址必须是 http(s) URL 或以 / 开头的站内路径', 400);
  return {
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 80) : '调参面板',
    ...(previewUrl ? { previewUrl } : {}),
    params: normalized
  };
}

function publicParam(param) {
  const { mode: _mode, segments: _segments, ...rest } = param;
  return { ...rest };
}

function validateValue(param, value) {
  if (param.type === 'toggle') {
    if (typeof value !== 'boolean') throw workError(`参数 ${param.name} 需要 true/false`, 400);
    return value;
  }
  if (param.type === 'slider' || param.type === 'number') {
    const number = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(number)) throw workError(`参数 ${param.name} 需要数字`, 400);
    if (param.min !== undefined && number < param.min) throw workError(`参数 ${param.name} 不能小于 ${param.min}`, 400);
    if (param.max !== undefined && number > param.max) throw workError(`参数 ${param.name} 不能大于 ${param.max}`, 400);
    return number;
  }
  if (param.type === 'select') {
    const text = String(value ?? '');
    if (!param.options.includes(text)) throw workError(`参数 ${param.name} 的值不在可选范围内`, 400);
    return text;
  }
  if (param.type === 'color') {
    const text = String(value ?? '').trim();
    if (!COLOR_RE.test(text)) throw workError(`参数 ${param.name} 需要 #RGB 或 #RRGGBB 颜色值`, 400);
    return text;
  }
  throw workError(`参数 ${param.name} 类型无效`, 400);
}

function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function createTuneService({ store, projects, environment = process.env, now = Date.now, enabled = tunesEnabled(environment) } = {}) {
  if (!store || !projects) throw new TypeError('调参服务需要存储与项目服务');
  const iso = () => new Date(now()).toISOString();

  function requireEnabled() {
    if (!enabled) throw workError('调参面板未开启：请在服务端设置 LAGENT_TUNES=1 后重启', 403);
  }

  function projectRoot(projectId) {
    const project = projects.getProject(projectId);
    if (!project || typeof project.path !== 'string' || !project.path.trim()) throw workError('项目目录不可用，无法读取调参声明', 400);
    return project;
  }

  function loadSchema(projectId) {
    const project = projectRoot(projectId);
    const file = safeProjectFile(project.path, TUNES_SCHEMA_FILE, { allowSchema: true });
    const text = readFileText(file);
    if (text === null) return { project, schema: null, file };
    let raw;
    try { raw = JSON.parse(text); } catch { throw workError(`${TUNES_SCHEMA_FILE} 不是合法 JSON，请先修正`, 409); }
    return { project, schema: normalizeSchema(raw), file };
  }

  function currentValues(project, schema) {
    const cache = new Map();
    const values = {};
    for (const param of schema.params) {
      const file = safeProjectFile(project.path, param.file);
      if (!cache.has(param.file)) cache.set(param.file, readFileText(file));
      const stored = readTarget(file, param.mode, param.segments);
      values[param.name] = stored === undefined ? param.default : stored;
    }
    return values;
  }

  function list(projectId) {
    const project = projectRoot(projectId);
    if (!enabled) return { enabled: false, params: [], title: '', historyCount: 0 };
    const { schema } = loadSchema(project.id);
    const history = store.list(TUNE_HISTORY_KIND).filter(row => row.projectId === project.id);
    if (!schema) return { enabled: true, schemaPath: TUNES_SCHEMA_FILE, title: '', params: [], values: {}, historyCount: history.length };
    const values = currentValues(project, schema);
    return {
      enabled: true, schemaPath: TUNES_SCHEMA_FILE, title: schema.title,
      ...(schema.previewUrl ? { previewUrl: schema.previewUrl } : {}),
      params: schema.params.map(param => ({ ...publicParam(param), value: values[param.name] })),
      values, historyCount: history.length
    };
  }

  function saveSchema(projectId, raw) {
    requireEnabled();
    const project = projectRoot(projectId);
    const schema = normalizeSchema(raw);
    for (const param of schema.params) safeProjectFile(project.path, param.file);
    const file = safeProjectFile(project.path, TUNES_SCHEMA_FILE, { allowSchema: true });
    const stored = { title: schema.title, ...(schema.previewUrl ? { previewUrl: schema.previewUrl } : {}), params: schema.params.map(param => ({ name: param.name, ...(param.label !== undefined ? { label: param.label } : {}), type: param.type, file: param.file, key: param.key, ...(param.mode === 'json' ? { jsonPath: param.key } : {}), ...(param.options ? { options: param.options } : {}), ...(param.min !== undefined ? { min: param.min } : {}), ...(param.max !== undefined ? { max: param.max } : {}), ...(param.step !== undefined ? { step: param.step } : {}), ...(param.unit ? { unit: param.unit } : {}), ...(param.description ? { description: param.description } : {}), default: param.default })) };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.lagent-${process.pid}-${randomUUID().slice(0, 6)}.tmp`;
    fs.writeFileSync(temporary, `${JSON.stringify(stored, null, 2)}\n`, 'utf8');
    fs.renameSync(temporary, file);
    return list(project.id);
  }

  function history(projectId) {
    const project = projectRoot(projectId);
    if (!enabled) return { enabled: false, history: [] };
    const rows = store.list(TUNE_HISTORY_KIND).filter(row => row.projectId === project.id)
      .sort((left, right) => String(right.at).localeCompare(String(left.at)));
    return { enabled: true, history: rows.map(row => ({ id: row.id, at: row.at, changes: row.changes, undoneAt: row.undoneAt || null })) };
  }

  function applyValues(projectId, input = {}) {
    requireEnabled();
    const project = projectRoot(projectId);
    const { schema } = loadSchema(project.id);
    if (!schema) throw workError(`项目还没有 ${TUNES_SCHEMA_FILE}，请先生成或保存调参声明`, 404);
    const values = input.values && typeof input.values === 'object' && !Array.isArray(input.values) ? input.values : null;
    if (!values) throw workError('缺少要修改的参数值', 400);
    const names = Object.keys(values);
    if (!names.length) throw workError('没有要修改的参数', 400);
    const byName = new Map(schema.params.map(param => [param.name, param]));
    const targets = new Map();
    const changes = [];
    for (const name of names) {
      const param = byName.get(name);
      if (!param) throw workError(`未声明的参数：${name}（只能修改 ${TUNES_SCHEMA_FILE} 中声明的参数）`, 400);
      const value = validateValue(param, values[name]);
      if (param.mode === 'yaml' && param.segments[0] === param.key && !SEGMENT_RE.test(param.key)) throw workError(`参数 ${name} 的键名无效`, 400);
      const file = safeProjectFile(project.path, param.file);
      if (!targets.has(param.file)) targets.set(param.file, { file, mode: param.mode, text: readFileText(file) });
      const entry = targets.get(param.file);
      if (entry.mode !== param.mode) throw workError(`文件 ${param.file} 上混用了不兼容的解析方式`, 400);
    }
    // 逐文件按参数顺序组装新文本，保证同一文件多参数一次写回。
    for (const param of schema.params) {
      if (!names.includes(param.name)) continue;
      const value = validateValue(param, values[param.name]);
      const entry = targets.get(param.file);
      const before = readTarget(entry.file, entry.mode, param.segments);
      entry.text = writeTarget(entry.text, entry.mode, param.segments, value);
      changes.push({ param: param.name, file: param.file, ...(before !== undefined ? { from: before } : {}), to: value });
    }
    if (!changes.length) throw workError('没有实际修改', 400);
    const snapshot = [];
    for (const [relative, entry] of targets) {
      snapshot.push({ file: relative, before: readFileText(entry.file) });
      fs.mkdirSync(path.dirname(entry.file), { recursive: true });
      const temporary = `${entry.file}.lagent-${process.pid}-${randomUUID().slice(0, 6)}.tmp`;
      fs.writeFileSync(temporary, entry.text, 'utf8');
      fs.renameSync(temporary, entry.file);
    }
    const row = { id: randomUUID(), projectId: project.id, at: iso(), changes, snapshot };
    store.put(TUNE_HISTORY_KIND, row);
    const rows = store.list(TUNE_HISTORY_KIND).filter(item => item.projectId === project.id).sort((left, right) => String(right.at).localeCompare(String(left.at)));
    for (const extra of rows.slice(MAX_HISTORY)) store.delete(TUNE_HISTORY_KIND, extra.id);
    return {
      historyId: row.id, applied: changes, values: currentValues(project, schema),
      ...(schema.previewUrl ? { previewUrl: schema.previewUrl } : {}),
      rerunSuggested: !schema.previewUrl
    };
  }

  function undo(projectId, historyId = '') {
    requireEnabled();
    const project = projectRoot(projectId);
    const rows = store.list(TUNE_HISTORY_KIND).filter(row => row.projectId === project.id && !row.undoneAt)
      .sort((left, right) => String(right.at).localeCompare(String(left.at)));
    if (!rows.length) throw workError('没有可撤销的调参记录', 404);
    const target = historyId ? rows.find(row => row.id === historyId) : rows[0];
    if (!target) throw workError('该调参记录不存在或已经撤销', 404);
    const restored = [];
    for (const entry of target.snapshot || []) {
      const file = safeProjectFile(project.path, entry.file);
      if (entry.before === null) {
        try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      } else {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const temporary = `${file}.lagent-${process.pid}-${randomUUID().slice(0, 6)}.tmp`;
        fs.writeFileSync(temporary, entry.before, 'utf8');
        fs.renameSync(temporary, file);
      }
      restored.push(entry.file);
    }
    const undoneAt = iso();
    store.put(TUNE_HISTORY_KIND, { ...target, undoneAt });
    const { schema } = loadSchema(project.id);
    return { restored, historyId: target.id, undoneAt, ...(schema ? { values: currentValues(project, schema) } : {}) };
  }

  function exportHtml(projectId) {
    requireEnabled();
    const project = projectRoot(projectId);
    const { schema } = loadSchema(project.id);
    if (!schema) throw workError(`项目还没有 ${TUNES_SCHEMA_FILE}`, 404);
    const values = currentValues(project, schema);
    const data = JSON.stringify({ title: schema.title, params: schema.params.map(param => ({ ...publicParam(param), value: values[param.name] })) }).replace(/</g, '\\u003c');
    const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(schema.title)} · 调参面板</title>
<style>body{font-family:system-ui,sans-serif;margin:24px;max-width:720px;background:#fafafa;color:#111}h1{font-size:18px}.row{display:grid;grid-template-columns:180px 1fr 80px;gap:12px;align-items:center;padding:8px 0;border-bottom:1px solid #e5e5e5}input[type=range]{width:100%}pre{background:#111;color:#eee;padding:12px;border-radius:8px;overflow:auto;font-size:12px}button{padding:8px 14px;border-radius:6px;border:1px solid #ccc;cursor:pointer}</style></head>
<body><h1>${escapeHtml(schema.title)}</h1><p>独立调参面板：修改后把下方 JSON 复制回项目配置。不执行任何项目代码。</p><div id="rows"></div><h2 style="font-size:14px">当前值</h2><pre id="out"></pre><button id="reset">恢复初始值</button>
<script>const schema=${data};const state={};const rows=document.getElementById('rows');const out=document.getElementById('out');schema.params.forEach(p=>state[p.name]=p.value);
function render(){for(const p of schema.params){const row=document.createElement('div');row.className='row';const label=document.createElement('label');label.textContent=(p.label||p.name)+(p.unit?' ('+p.unit+')':'');
let el;if(p.type==='toggle'){el=document.createElement('input');el.type='checkbox';el.checked=Boolean(state[p.name]);el.oninput=()=>{state[p.name]=el.checked;render();};}else if(p.type==='select'){el=document.createElement('select');p.options.forEach(o=>{const opt=document.createElement('option');opt.value=o;opt.textContent=o;opt.selected=String(state[p.name])===o;el.appendChild(opt);});el.oninput=()=>{state[p.name]=el.value;render();};}else if(p.type==='color'){el=document.createElement('input');el.type='color';el.value=String(state[p.name]);el.oninput=()=>{state[p.name]=el.value;render();};}else{el=document.createElement('input');el.type='range';el.min=p.min??0;el.max=p.max??100;el.step=p.step??1;el.value=Number(state[p.name]);const val=document.createElement('span');val.textContent=String(state[p.name]);el.oninput=()=>{state[p.name]=Number(el.value);val.textContent=el.value;out.textContent=JSON.stringify(state,null,2);};row.append(label,el,val);rows.appendChild(row);continue;}row.append(label,el,document.createElement('span'));rows.appendChild(row);}out.textContent=JSON.stringify(state,null,2);}
render();document.getElementById('reset').onclick=()=>{schema.params.forEach(p=>state[p.name]=p.value);rows.textContent='';render();};</script></body></html>`;
    return { filename: `${project.name || 'project'}-tunes.html`, html };
  }

  return { enabled, list, saveSchema, applyValues, history, undo, exportHtml };
}
