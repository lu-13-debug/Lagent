import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { workError } from '../domain.js';
import { MANIFEST_FILE, normalizeManifest, safeRelativePath } from './manifest.js';

export const PACKAGE_LIMITS = Object.freeze({
  bytes: 25 * 1024 * 1024,
  files: 1000,
  fileBytes: 4 * 1024 * 1024,
  totalBytes: 20 * 1024 * 1024,
  manifestBytes: 256 * 1024,
});

const BLOCKED_SEGMENT = /^(node_modules|\.git|\.svn|__pycache__)$/i;
const BLOCKED_FILE = /^(\.env|\.env\..+|id_rsa|id_ed25519|id_ecdsa|.*\.pem|.*\.key|.*\.p12|.*\.pfx)$/i;
const FIXED_DATE = new Date('1980-01-01T00:00:00.000Z');

export const sha256 = buffer => createHash('sha256').update(buffer).digest('hex');

function blocked(relative) {
  const parts = relative.split('/');
  if (parts.some(part => BLOCKED_SEGMENT.test(part))) return true;
  const base = parts[parts.length - 1] || '';
  return BLOCKED_FILE.test(base);
}

function walk(root) {
  const files = [];
  const visit = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(root, absolute).split(path.sep).join('/');
      if (entry.isSymbolicLink()) throw workError(`插件目录不能包含符号链接：${relative}`, 400);
      if (entry.isDirectory()) { visit(absolute); continue; }
      if (!entry.isFile()) continue;
      if (blocked(relative)) continue;
      const size = statSync(absolute).size;
      if (size > PACKAGE_LIMITS.fileBytes) throw workError(`文件过大：${relative}`, 400);
      files.push({ path: safeRelativePath(relative), absolute, size });
    }
  };
  visit(root);
  files.sort((left, right) => left.path.localeCompare(right.path));
  if (!files.some(file => file.path === MANIFEST_FILE)) throw workError(`插件目录缺少 ${MANIFEST_FILE}`, 400);
  return files;
}

/** 从目录构建确定性 zip；同一份内容得到同一个 digest。 */
export async function buildPackageFromDirectory(directory) {
  const root = path.resolve(String(directory || ''));
  const manifestRaw = JSON.parse(readFileSync(path.join(root, MANIFEST_FILE), 'utf8'));
  const manifest = normalizeManifest(manifestRaw);
  const files = walk(root);
  if (files.length > PACKAGE_LIMITS.files) throw workError('插件文件数量超过上限', 400);
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > PACKAGE_LIMITS.totalBytes) throw workError('插件解压后体积超过 20MB', 400);
  const zip = new JSZip();
  const list = [];
  for (const file of files) {
    const content = readFileSync(file.absolute);
    zip.file(file.path, content, { date: FIXED_DATE, unixPermissions: 0o100644, createFolders: false });
    list.push({ path: file.path, sha256: sha256(content), size: content.length });
  }
  const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 }, platform: 'UNIX' });
  if (buffer.length > PACKAGE_LIMITS.bytes) throw workError('插件包超过 25MB', 400);
  return { manifest, buffer, files: list, digest: sha256(buffer) };
}

function entryMode(entry) {
  const mode = Number(entry?.unixPermissions);
  if (!Number.isFinite(mode)) return 0;
  return (mode & 0o170000) || ((mode >> 16) & 0o170000);
}

/** 读取并校验 zip；返回清单、逐文件哈希与解压后的内容。 */
export async function inspectPackage(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw workError('插件包为空', 400);
  if (buffer.length > PACKAGE_LIMITS.bytes) throw workError('插件包超过 25MB', 400);
  let zip;
  try {
    zip = await JSZip.loadAsync(buffer, { checkCRC32: true });
  } catch {
    throw workError('插件包不是有效的 zip 或已损坏', 400);
  }
  const entries = Object.values(zip.files).filter(entry => !entry.dir);
  if (!entries.length) throw workError('插件包为空', 400);
  if (entries.length > PACKAGE_LIMITS.files) throw workError('插件文件数量超过上限', 400);
  const contents = new Map();
  const files = [];
  let total = 0;
  for (const entry of entries) {
    if (entryMode(entry) === 0o120000) throw workError(`插件包不能包含符号链接：${entry.name}`, 400);
    const relative = safeRelativePath(entry.name);
    if (blocked(relative)) throw workError(`插件包包含不允许的文件：${relative}`, 400);
    if (contents.has(relative)) throw workError(`插件包包含重复路径：${relative}`, 400);
    const data = await entry.async('nodebuffer');
    if (data.length > PACKAGE_LIMITS.fileBytes) throw workError(`文件过大：${relative}`, 400);
    total += data.length;
    if (total > PACKAGE_LIMITS.totalBytes) throw workError('插件解压后体积超过 20MB', 400);
    contents.set(relative, data);
    files.push({ path: relative, sha256: sha256(data), size: data.length });
  }
  const manifestBuffer = contents.get(MANIFEST_FILE);
  if (!manifestBuffer) throw workError(`插件包缺少 ${MANIFEST_FILE}`, 400);
  if (manifestBuffer.length > PACKAGE_LIMITS.manifestBytes) throw workError('插件清单过大', 400);
  let manifestRaw;
  try { manifestRaw = JSON.parse(manifestBuffer.toString('utf8')); }
  catch { throw workError('插件清单不是有效 JSON', 400); }
  const manifest = normalizeManifest(manifestRaw);
  for (const skill of manifest.components.skills) {
    if (!contents.has(`${skill.path}/SKILL.md`)) throw workError(`技能「${skill.name}」缺少 SKILL.md`, 400);
  }
  for (const command of manifest.components.commands) {
    if (!contents.has(command.file)) throw workError(`命令「${command.name}」缺少正文文件`, 400);
  }
  files.sort((left, right) => left.path.localeCompare(right.path));
  return { manifest, files, contents, digest: sha256(buffer) };
}

/** 把校验后的内容写到临时目录；路径已经过 safeRelativePath。 */
export function writePackageFiles(directory, contents) {
  const root = path.resolve(directory);
  mkdirSync(root, { recursive: true });
  for (const [relative, data] of contents) {
    const target = path.join(root, ...relative.split('/'));
    const resolved = path.resolve(target);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) throw workError('插件包路径越界', 400);
    mkdirSync(path.dirname(resolved), { recursive: true });
    writeFileSync(resolved, data);
  }
  return root;
}

export function filesUnder(files, prefix) {
  const normalized = String(prefix || '').replace(/\\/g, '/').replace(/\/+$/, '');
  return files
    .filter(file => file.path === normalized || file.path.startsWith(`${normalized}/`))
    .map(file => ({ ...file, path: file.path.slice(normalized.length + 1) }))
    .filter(file => file.path);
}
