import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { imageExtension, imagePreviewNames, prepareImage, sniffImage } from './image-pipeline.js';

// 附件存储：文件落在 <project>/.lagent/attachments/<scope>/，元数据集中在一个索引里。
// 同一份内容只存一个 blob；同名不同内容自动加序号；扩展名与 MIME 必须一致。
export const ATTACHMENT_LIMITS = Object.freeze({
  maxFileBytes: 100 * 1024 * 1024,
  maxTaskBytes: 1024 * 1024 * 1024,
  maxPerTask: 30,
  maxTextLines: 200,
  maxTextChars: 32_000,
  maxContextChars: 12_000
});

const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'log', 'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg',
  'xml', 'html', 'htm', 'css', 'scss', 'less', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'vue', 'svelte',
  'py', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'swift', 'sh', 'bash', 'zsh',
  'ps1', 'bat', 'cmd', 'sql', 'graphql', 'gql', 'env', 'gitignore', 'dockerfile', 'makefile'
]);
const SHEET_EXT = new Set(['csv', 'tsv', 'xls', 'xlsx']);
const OFFICE_EXT = new Set(['doc', 'docx', 'ppt', 'pptx', 'odt', 'odp', 'ods', 'rtf', 'pages', 'key']);
const ARCHIVE_EXT = new Set(['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz']);
const EXECUTABLE_EXT = new Set(['exe', 'com', 'msi', 'bat', 'cmd', 'ps1', 'sh', 'bash', 'zsh', 'vbs', 'hta', 'lnk', 'scr', 'reg', 'jar', 'app', 'dmg', 'pkg', 'deb', 'rpm', 'apk', 'dll', 'so', 'dylib']);
const DANGEROUS_EXT = new Set(['html', 'htm', 'xhtml', 'svg']);
const IMAGE_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };

const TASK_ID = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,79}$/;

export function sanitizeTaskId(value) {
  const taskId = String(value || '').trim();
  if (!TASK_ID.test(taskId)) throw attachmentError('任务标识无效，请刷新页面后重试。', 400, 'ATTACHMENT_TASK_INVALID');
  return taskId;
}

// 名字只保留文件名本身：路径、控制字符与 Windows 非法字符都清掉。
export function sanitizeAttachmentName(value) {
  const raw = String(value || '').replace(/\\/g, '/');
  const base = path.basename(raw).replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').replace(/\s+/g, ' ').trim();
  if (!base || base === '.' || base === '..') throw attachmentError('文件名无效，请换一个名字再上传。', 400, 'ATTACHMENT_NAME_INVALID');
  if (base.length <= 180) return base;
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 && base.length - dot <= 20 ? base.slice(dot) : '';
  return base.slice(0, 180 - ext.length) + ext;
}

export function attachmentError(message, status, code) {
  return Object.assign(new Error(message), { status, code });
}

const extOf = name => {
  const index = String(name || '').lastIndexOf('.');
  return index > 0 ? String(name).slice(index + 1).toLowerCase() : '';
};

export function attachmentKind(name, mime, buffer = null) {
  const ext = extOf(name);
  if (imageExtension(ext) || /^image\//i.test(mime || '')) return 'image';
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (SHEET_EXT.has(ext) || /spreadsheet|csv/i.test(mime || '')) return 'sheet';
  if (OFFICE_EXT.has(ext) || /officedocument|msword|ms-powerpoint|opendocument/i.test(mime || '')) return 'office';
  if (ARCHIVE_EXT.has(ext) || /zip|7z|rar|tar|gzip/i.test(mime || '')) return 'archive';
  if (TEXT_EXT.has(ext) || /^text\//i.test(mime || '') || /json|xml|yaml|javascript|sql/i.test(mime || '')) return 'text';
  if (buffer) {
    // 没有扩展名时看内容：文本优先，其余按二进制。
    const head = buffer.subarray(0, 4096);
    if (!head.includes(0)) {
      try { new TextDecoder('utf-8', { fatal: true }).decode(head); return 'text'; } catch { /* 不是 UTF-8。 */ }
    }
  }
  return 'binary';
}

const declaredMimeFamilyOk = (kind, declared) => {
  if (!declared || declared === 'application/octet-stream') return true;
  if (kind === 'image') return declared.startsWith('image/');
  if (kind === 'pdf') return declared === 'application/pdf';
  if (kind === 'text') return declared.startsWith('text/') || /json|xml|yaml|javascript|sql|x-sh/i.test(declared);
  if (kind === 'sheet') return declared.startsWith('text/') || /spreadsheet|ms-excel|csv/i.test(declared);
  if (kind === 'office') return /officedocument|msword|ms-powerpoint|ms-excel|opendocument|rtf|pages|keynote/i.test(declared);
  if (kind === 'archive') return /zip|7z|rar|tar|gzip|x-tar|x-gzip|compressed/i.test(declared);
  return !declared.startsWith('image/') && declared !== 'application/pdf';
};

const magicMatches = (name, mime, kind, buffer) => {
  const ext = extOf(name);
  if (kind === 'image') {
    if (ext === 'svg') return /<svg/i.test(buffer.subarray(0, 2048).toString('utf8'));
    const sniffed = sniffImage(buffer);
    if (!sniffed) return false;
    if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) {
      const wanted = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
      return sniffed.mime === wanted;
    }
    return true;
  }
  if (kind === 'pdf') return buffer.subarray(0, 5).toString('latin1') === '%PDF-';
  if (ext === 'zip' || kind === 'archive' && ext === 'zip') {
    return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  }
  if (kind === 'sheet' && (ext === 'xlsx' || ext === 'xls')) {
    return ext === 'xlsx' ? buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b : buffer.length >= 8 && buffer.readUInt32BE(0) === 0xd0cf11e0;
  }
  return true;
};

function textPreviewOf(buffer, limits) {
  const text = buffer.toString('utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const lines = text.split('\n').slice(0, limits.maxTextLines).join('\n');
  return lines.slice(0, limits.maxTextChars);
}

async function zipEntries(buffer) {
  try {
    const { default: JSZip } = await import('jszip');
    const zip = await JSZip.loadAsync(buffer);
    return Object.keys(zip.files).slice(0, 50).map(name => ({
      name,
      dir: Boolean(zip.files[name]?.dir),
      size: Number(zip.files[name]?._data?.uncompressedSize) || 0
    }));
  } catch {
    return [];
  }
}

async function ensureGitExclude(projectPath) {
  // 用 .git/info/exclude 而不是改仓库里的 .gitignore：附件不会出现在 git status 里，也不需要用户提交。
  const dotGit = path.join(projectPath, '.git');
  let gitDir = dotGit;
  try {
    const info = await stat(dotGit);
    if (info.isFile()) {
      const pointer = await readFile(dotGit, 'utf8');
      const match = /^gitdir:\s*(.+)$/m.exec(pointer);
      if (!match) return;
      gitDir = path.resolve(projectPath, match[1].trim());
    }
    const exclude = path.join(gitDir, 'info', 'exclude');
    const current = await readFile(exclude, 'utf8').catch(() => '');
    if (/^\/?\.lagent\/?$/m.test(current)) return;
    await mkdir(path.dirname(exclude), { recursive: true });
    await appendFile(exclude, `${current && !current.endsWith('\n') ? '\n' : ''}.lagent/\n`);
  } catch {
    // 非 git 文件夹或没有写权限时不阻塞上传。
  }
}

const readableSize = size => size >= 1024 * 1024 ? `${(size / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(size / 1024))} KB`;

export function createAttachmentService({
  dataDir,
  projectOf = () => null,
  now = () => new Date().toISOString(),
  limits = {},
  prepare = prepareImage
} = {}) {
  if (!dataDir) throw new Error('附件服务需要 dataDir');
  const config = { ...ATTACHMENT_LIMITS, ...limits };
  const indexFile = path.join(dataDir, 'attachments', 'index.json');
  let rows = null;
  let saveChain = Promise.resolve();
  let mutateChain = Promise.resolve();

  const load = async () => {
    if (rows) return rows;
    try {
      const parsed = JSON.parse(await readFile(indexFile, 'utf8'));
      rows = parsed && typeof parsed.attachments === 'object' ? parsed.attachments : {};
    } catch {
      rows = {};
    }
    return rows;
  };

  const save = () => {
    const snapshot = JSON.stringify({ version: 1, attachments: rows });
    const pending = saveChain.catch(() => {}).then(async () => {
      await mkdir(path.dirname(indexFile), { recursive: true });
      const tmp = `${indexFile}.${randomUUID()}.tmp`;
      try {
        await writeFile(tmp, snapshot);
        await rename(tmp, indexFile);
      } catch (error) {
        await rm(tmp, { force: true }).catch(() => {});
        throw error;
      }
    });
    saveChain = pending;
    return pending;
  };

  const mutate = fn => {
    const next = mutateChain.then(fn, fn);
    mutateChain = next.catch(() => {});
    return next;
  };

  const projectOfId = projectId => {
    if (!projectId) return null;
    try { return projectOf(projectId) || null; } catch { return null; }
  };

  const storageFor = (projectId, taskId) => {
    const project = projectOfId(projectId);
    if (project && project.remote !== true && typeof project.path === 'string' && project.path.trim()) {
      return {
        dir: path.join(project.path, '.lagent', 'attachments', taskId),
        projectPath: project.path,
        remote: false,
        label: (name) => `.lagent/attachments/${taskId}/${name}`
      };
    }
    return {
      dir: path.join(dataDir, 'attachments', 'files', taskId),
      projectPath: '',
      remote: Boolean(project && project.remote),
      label: (name) => path.join(dataDir, 'attachments', 'files', taskId, name)
    };
  };

  const publicRecord = (row, { fullText = false } = {}) => ({
    id: row.id,
    taskId: row.taskId,
    projectId: row.projectId,
    name: row.name,
    mime: row.mime,
    size: row.size,
    sha256: row.sha256,
    kind: row.kind,
    storedPath: row.storedPath,
    previewPath: row.previewPath || '',
    thumbPath: row.thumbPath || '',
    width: row.width || 0,
    height: row.height || 0,
    source: row.source,
    state: row.state,
    executable: row.executable === true,
    dangerous: row.dangerous === true,
    ...(row.entries ? { entries: row.entries } : {}),
    ...(row.textPreview ? { textPreview: fullText ? row.textPreview : row.textPreview.slice(0, 2000) } : {}),
    createdAt: row.createdAt,
    error: row.error || null
  });

  async function add({ projectId = '', taskId, name, mime = '', buffer, source = 'picker', confirmExecutable = false, signal = null }) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) throw attachmentError('文件是空的，没有可上传的内容。', 400, 'ATTACHMENT_EMPTY');
    const scope = sanitizeTaskId(taskId);
    const safeName = sanitizeAttachmentName(name);
    const declared = String(mime || '').split(';')[0].trim().toLowerCase();
    const ext = extOf(safeName);
    const executable = EXECUTABLE_EXT.has(ext);
    const dangerous = DANGEROUS_EXT.has(ext);
    if (executable && !confirmExecutable) {
      throw attachmentError(`「${safeName}」是可执行文件或脚本。确认只作为资料上传、不会运行后，再拖一次并点确认。`, 409, 'ATTACHMENT_EXECUTABLE_CONFIRM');
    }
    if (buffer.length > config.maxFileBytes) {
      throw attachmentError(`单个文件不能超过 ${readableSize(config.maxFileBytes)}，这个文件有 ${readableSize(buffer.length)}。`, 413, 'ATTACHMENT_TOO_LARGE');
    }
    const kind = attachmentKind(safeName, declared, buffer);
    if (!declaredMimeFamilyOk(kind, declared)) {
      throw attachmentError(`文件扩展名是 .${ext || '无'}，但声明的类型是 ${declared}，两者对不上，已拒绝上传。`, 415, 'ATTACHMENT_TYPE_MISMATCH');
    }
    if (!magicMatches(safeName, declared, kind, buffer)) {
      throw attachmentError('文件内容和扩展名不一致，可能是被改名的文件，已拒绝上传。', 415, 'ATTACHMENT_TYPE_MISMATCH');
    }

    return mutate(async () => {
      const index = await load();
      const storage = storageFor(projectId, scope);
      const sha256 = createHash('sha256').update(buffer).digest('hex');
      const taskRows = Object.values(index).filter(row => row.taskId === scope && row.projectId === (projectId || ''));
      if (taskRows.length >= config.maxPerTask) {
        throw attachmentError(`一条任务最多带 ${config.maxPerTask} 个附件，请先删掉一些再上传。`, 413, 'ATTACHMENT_COUNT_EXCEEDED');
      }
      const taskBytes = taskRows.reduce((sum, row) => sum + (Number(row.size) || 0), 0);
      if (taskBytes + buffer.length > config.maxTaskBytes) {
        throw attachmentError(`这条任务的附件总额不能超过 ${readableSize(config.maxTaskBytes)}，请先删掉一些再上传。`, 413, 'ATTACHMENT_QUOTA_EXCEEDED');
      }
      // 同一任务里重复上传同一个文件：直接返回已有记录，不重复占容量。
      const duplicate = taskRows.find(row => row.sha256 === sha256 && row.name === safeName && row.state === 'ready');
      if (duplicate) return { attachment: publicRecord(duplicate), deduped: true };

      const taken = new Set(taskRows.map(row => row.name));
      let finalName = safeName;
      if (taken.has(finalName)) {
        const dot = safeName.lastIndexOf('.');
        const base = dot > 0 ? safeName.slice(0, dot) : safeName;
        const suffix = dot > 0 ? safeName.slice(dot) : '';
        for (let index = 2; index < 100; index += 1) {
          const candidate = `${base} (${index})${suffix}`;
          if (!taken.has(candidate)) { finalName = candidate; break; }
        }
        if (taken.has(finalName)) throw attachmentError('同名文件太多，请换一个名字再上传。', 409, 'ATTACHMENT_NAME_CONFLICT');
      }

      const aborted = () => Boolean(signal?.aborted);
      const cancelled = () => attachmentError('上传已取消。', 499, 'ATTACHMENT_ABORTED');
      if (aborted()) throw cancelled();
      await mkdir(storage.dir, { recursive: true });
      if (storage.projectPath) await ensureGitExclude(storage.projectPath);
      const blobName = ext ? `${sha256}.${ext}` : sha256;
      const blobPath = path.join(storage.dir, blobName);
      let createdBlob = false;
      await writeFile(blobPath, buffer, { mode: 0o600, flag: 'wx' })
        .then(() => { createdBlob = true; })
        .catch(error => { if (error?.code !== 'EEXIST') throw error; });
      const discard = async extra => {
        // 只清理本次请求新建的 blob；被其它附件共享的文件不能动。
        if (createdBlob) await rm(blobPath, { force: true }).catch(() => {});
        for (const file of extra) await rm(file, { force: true }).catch(() => {});
      };

      let width = 0;
      let height = 0;
      let previewPath = '';
      let thumbPath = '';
      const created = [];
      const keepNewFile = async (file, data) => {
        try { await writeFile(file, data, { mode: 0o600, flag: 'wx' }); created.push(file); return true; }
        catch (error) { return error?.code === 'EEXIST'; }
      };
      if (kind === 'image' && ext !== 'svg') {
        const processed = await prepare(buffer);
        if (aborted()) { await discard([]); throw cancelled(); }
        width = processed.width || 0;
        height = processed.height || 0;
        if (processed.preview && processed.thumbnail) {
          const names = imagePreviewNames(sha256);
          const previewFile = path.join(storage.dir, names.preview);
          const thumbFile = path.join(storage.dir, names.thumb);
          const previewOk = await keepNewFile(previewFile, processed.preview);
          const thumbOk = await keepNewFile(thumbFile, processed.thumbnail);
          if (aborted()) { await discard(created); throw cancelled(); }
          if (previewOk && thumbOk) {
            previewPath = storage.label(names.preview);
            thumbPath = storage.label(names.thumb);
          }
        }
      }
      if (aborted()) { await discard(created); throw cancelled(); }

      const textPreview = ['text', 'sheet'].includes(kind) && !EXECUTABLE_EXT.has(ext) ? textPreviewOf(buffer, config) : '';
      const entries = kind === 'archive' && ext === 'zip' ? await zipEntries(buffer) : [];
      if (aborted()) { await discard(created); throw cancelled(); }
      const stamp = now();
      const row = {
        id: `att_${randomUUID().replace(/-/g, '').slice(0, 20)}`,
        taskId: scope,
        projectId: projectId || '',
        name: finalName,
        mime: declared || (kind === 'image' ? sniffImage(buffer)?.mime || '' : 'application/octet-stream'),
        size: buffer.length,
        sha256,
        kind,
        storedPath: storage.label(blobName),
        base: storage.dir,
        file: blobPath,
        previewPath,
        thumbPath,
        width,
        height,
        source,
        state: 'ready',
        executable,
        dangerous,
        entries,
        textPreview,
        createdAt: stamp,
        updatedAt: stamp
      };
      index[row.id] = row;
      try { await save(); }
      catch (error) {
        delete index[row.id];
        await discard(created);
        throw error;
      }
      return { attachment: publicRecord(row), deduped: false };
    });
  }

  async function list({ projectId = '', taskId } = {}) {
    const scope = sanitizeTaskId(taskId);
    const index = await load();
    return Object.values(index)
      .filter(row => row.taskId === scope && row.projectId === (projectId || ''))
      .sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)))
      .map(row => publicRecord(row));
  }

  async function findRow(id) {
    const index = await load();
    return Object.values(index).find(row => row.id === String(id || '')) || null;
  }

  async function get(id) {
    const row = await findRow(id);
    return row ? publicRecord(row) : null;
  }

  async function fileOf(id) {
    const row = await findRow(id);
    if (!row) return null;
    return {
      row,
      file: row.file,
      previewFile: row.previewPath ? path.join(row.base, path.basename(row.previewPath)) : '',
      thumbFile: row.thumbPath ? path.join(row.base, path.basename(row.thumbPath)) : '',
      name: row.name,
      mime: row.mime,
      kind: row.kind,
      dangerous: row.dangerous === true,
      size: row.size
    };
  }

  // 给 Agent 的上下文：名称、类型、大小、路径与文本预览；图片另以 images 返回图片文件，
  // 由内置模型执行器按多模态消息发给支持视觉的模型（不在文本提示词里塞 base64）。
  async function contextFor(ids, { projectId = '' } = {}) {
    const wanted = Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === 'string' && id.trim()).slice(0, config.maxPerTask))] : [];
    if (!wanted.length) return { ids: [], rows: [], block: '', images: [] };
    const index = await load();
    const found = wanted.map(id => Object.values(index).find(row => row.id === id)).filter(row => row && row.state === 'ready' && row.projectId === (projectId || ''));
    if (!found.length) return { ids: [], rows: [], block: '', images: [] };
    const project = projectOfId(projectId);
    const remote = project?.remote === true;
    const images = [];
    const imageByRow = new Map();
    for (const row of found) {
      if (row.kind !== 'image' || row.dangerous === true) continue;
      // 优先用归一化后的 webp 预览（体积小、各视觉模型都认）；没有预览时退回原图。
      const previewFile = row.previewPath ? path.join(row.base, path.basename(row.previewPath)) : '';
      const previewOk = previewFile && existsSync(previewFile);
      const originalExt = path.extname(row.name || '').toLowerCase();
      const originalMime = IMAGE_MIME[originalExt];
      const file = previewOk ? previewFile : (originalMime && row.file ? row.file : '');
      const mime = previewOk ? 'image/webp' : originalMime;
      if (!file || !mime || (file !== previewFile && !existsSync(file))) continue;
      const image = { name: row.name, mime, path: file };
      images.push(image);
      imageByRow.set(row.id, image);
    }
    const lines = [`【用户附加了 ${found.length} 个文件】`];
    found.forEach((row, indexNumber) => {
      const flags = [row.executable ? '可执行文件，未运行' : '', row.dangerous ? '只能作为资料查看' : ''].filter(Boolean).join('；');
      lines.push(`${indexNumber + 1}. ${row.name}（${row.kind}，${readableSize(row.size)}${flags ? `，${flags}` : ''}）`);
      if (imageByRow.has(row.id)) lines.push('   图片内容已作为图像随消息附带，请直接查看图片内容作答；不要用 read_file 读取图片路径。');
      else if (remote) lines.push('   路径在远端节点不可用，请按文件名引用，不要猜测本地路径。');
      else lines.push(`   路径：${row.storedPath}`);
    });
    for (const row of found) {
      if (!row.textPreview) continue;
      lines.push('', `—— ${row.name} 的前 ${config.maxTextLines} 行 ——`, row.textPreview);
    }
    const block = lines.join('\n').slice(0, config.maxContextChars);
    return { ids: found.map(row => row.id), rows: found.map(row => publicRecord(row)), block, images: images.slice(0, 6) };
  }

  async function remove(id) {
    return mutate(async () => {
      const index = await load();
      const row = index[id];
      if (!row) throw attachmentError('这个附件已经不存在了。', 404, 'ATTACHMENT_NOT_FOUND');
      delete index[id];
      try { await save(); }
      catch (error) { index[id] = row; throw error; }
      const shared = Object.values(index).some(other => other.sha256 === row.sha256 && other.base === row.base);
      if (!shared) {
        for (const file of [row.file, row.previewPath ? path.join(row.base, path.basename(row.previewPath)) : '', row.thumbPath ? path.join(row.base, path.basename(row.thumbPath)) : '']) {
          if (file) await rm(file, { force: true }).catch(() => {});
        }
      }
      return { removed: true, id: row.id, attachment: publicRecord(row) };
    });
  }

  return { add, list, get, fileOf, contextFor, remove, limits: config };
}
