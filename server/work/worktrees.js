import { execFileSync } from 'node:child_process';
import {
  copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { parseStatus, safeRelativePath } from './checkpoints.js';
import { addedFileDiff, lineCount, parseUnifiedDiff } from './diff.js';
import { runFile } from '../adapter/process.js';

// 工作区：把一次任务放进独立的 git worktree 里跑，改坏也只坏在这个工作区，
// 主工作区不动。任务结束后停在 review 状态，由人决定提交、合并还是丢弃。
const MAX_COPY_FILES = 200;
const DEFAULT_KEEP_DAYS = 7;
const MAX_INCLUDE_FILES = 200;
const MAX_INCLUDE_FILE_BYTES = 2 * 1024 * 1024;
const MAX_INCLUDE_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_SHARED_DIRS = 8;
const MAX_DIFF_FILES = 200;
const MAX_UNTRACKED_BYTES = 512 * 1024;

// active 是旧数据里的状态名；ready/working/review 都算「还没结束」。
const LIVE_STATUSES = new Set(['active', 'ready', 'working', 'review']);

const text = (value, max = 200) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : '';

// 文件内容摘要：目录或读不到的文件记为空串，等价于「不在基线里」。
function hashFile(file) {
  try {
    if (!statSync(file).isFile()) return '';
    return createHash('sha1').update(readFileSync(file)).digest('hex');
  } catch { return ''; }
}

function worktreeError(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function git(root, args, options = {}) {
  return execFileSync('git', ['-C', root, ...args], {
    cwd: tmpdir(), timeout: 20000, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options
  });
}

function gitErrorText(error) {
  return String(error?.stderr || error?.stdout || error?.message || error).trim().slice(0, 300);
}

function isIgnored(projectPath, relative) {
  try {
    git(projectPath, ['check-ignore', '-q', '--', relative], { stdio: ['ignore', 'ignore', 'ignore'] });
    return true;
  } catch { return false; }
}

// porcelain 的 XY 两位：X 是暂存区，Y 是工作区。评审台要分别显示「已暂存 / 未暂存」，
// 所以不能复用只保留一个 state 的 parseStatus。
function parseReviewStatus(stdout) {
  const entries = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (!line.trim() || line.length < 4) continue;
    const code = line.slice(0, 2);
    let raw = line.slice(3).trim();
    if (!raw) continue;
    if (raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);
    if (code === '??') {
      const file = safeRelativePath(raw);
      if (file) entries.push({ path: file, oldPath: '', status: 'untracked', staged: false, unstaged: true });
      continue;
    }
    let oldPath = '';
    let pathValue = raw;
    const arrow = raw.indexOf(' -> ');
    if (arrow > 0) {
      oldPath = safeRelativePath(raw.slice(0, arrow));
      pathValue = raw.slice(arrow + 4);
    }
    const file = safeRelativePath(pathValue);
    if (!file) continue;
    const letter = (code.trim()[0] || 'M').toUpperCase();
    entries.push({
      path: file,
      oldPath,
      status: letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : letter === 'R' ? 'renamed' : 'modified',
      staged: code[0] !== ' ',
      unstaged: code[1] !== ' '
    });
  }
  return entries;
}

export function createWorktreeService(store, {
  dataDir = store?.dbPath ? path.dirname(store.dbPath) : path.join(process.cwd(), 'data'),
  enabled = false,
  now = () => new Date().toISOString(),
  keepDays = DEFAULT_KEEP_DAYS
} = {}) {
  if (!store?.put) throw new TypeError('工作区服务需要 Store');
  const root = path.join(dataDir, 'worktrees');

  function isRepo(projectPath) {
    try { return String(git(projectPath, ['rev-parse', '--is-inside-work-tree'], { stdio: ['ignore', 'pipe', 'ignore'] })).trim() === 'true'; }
    catch { return false; }
  }

  function hasCommit(projectPath) {
    try { git(projectPath, ['rev-parse', 'HEAD'], { stdio: ['ignore', 'pipe', 'ignore'] }); return true; }
    catch { return false; }
  }

  function headOf(projectPath) {
    try { return String(git(projectPath, ['rev-parse', 'HEAD'])).trim(); } catch { return ''; }
  }

  // 把主工作区里未提交的改动复制到新工作区：Agent 看到的应该是用户此刻的项目，
  // 而不是上一次提交的版本。
  function copyDirtyFiles(projectPath, targetPath) {
    let status = '';
    try { status = git(projectPath, ['status', '--porcelain']); } catch { return 0; }
    let copied = 0;
    for (const entry of parseStatus(status).slice(0, MAX_COPY_FILES)) {
      const source = safeRelativePath(entry.path);
      if (!source) continue;
      const from = path.join(projectPath, source);
      const to = path.join(targetPath, source);
      let fromIsFile = false;
      try { fromIsFile = statSync(from).isFile(); } catch { fromIsFile = false; }
      if (fromIsFile) {
        mkdirSync(path.dirname(to), { recursive: true });
        copyFileSync(from, to);
        copied += 1;
        continue;
      }
      // 主工作区删掉的文件，在工作区里也要删，否则 Agent 会以为它还在。
      if (entry.state === 'deleted' && existsSync(to)) { try { unlinkSync(to); } catch { /* ignore */ } }
    }
    return copied;
  }

  // .worktreeinclude：每行一个字面路径；只复制被 gitignore 的普通文件。
  function copyIncludedFiles(projectPath, targetPath) {
    const manifest = path.join(projectPath, '.worktreeinclude');
    if (!existsSync(manifest)) return { copied: 0, skipped: [] };
    let lines = [];
    try { lines = readFileSync(manifest, 'utf8').split(/\r?\n/); } catch { return { copied: 0, skipped: [] }; }
    let copied = 0;
    let bytes = 0;
    const skipped = [];
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      if (copied + skipped.length >= MAX_INCLUDE_FILES) break;
      const relative = safeRelativePath(line);
      if (!relative) { skipped.push({ path: line.slice(0, 120), reason: '路径不合法' }); continue; }
      const from = path.join(projectPath, relative);
      let info;
      try { info = statSync(from); } catch { skipped.push({ path: relative, reason: '文件不存在' }); continue; }
      if (!info.isFile()) { skipped.push({ path: relative, reason: '不是文件' }); continue; }
      if (!isIgnored(projectPath, relative)) { skipped.push({ path: relative, reason: '未被 gitignore' }); continue; }
      if (info.size > MAX_INCLUDE_FILE_BYTES) { skipped.push({ path: relative, reason: '单文件超过 2MB' }); continue; }
      if (bytes + info.size > MAX_INCLUDE_TOTAL_BYTES) { skipped.push({ path: relative, reason: '总大小超过 50MB' }); continue; }
      const to = path.join(targetPath, relative);
      mkdirSync(path.dirname(to), { recursive: true });
      copyFileSync(from, to);
      copied += 1;
      bytes += info.size;
    }
    return { copied, skipped };
  }

  function configuredShared(projectPath, extra = []) {
    const values = [...(Array.isArray(extra) ? extra : [])];
    try {
      const file = path.join(projectPath, '.lagent', 'worktree.json');
      if (existsSync(file)) {
        const parsed = JSON.parse(readFileSync(file, 'utf8'));
        if (Array.isArray(parsed?.shared)) values.push(...parsed.shared);
      }
    } catch { /* 配置损坏就当没配，不阻断任务。 */ }
    return [...new Set(values.map(value => safeRelativePath(value)).filter(Boolean))].slice(0, MAX_SHARED_DIRS);
  }

  // 共享目录：node_modules / .cache 这类大目录不复制，用链接指回主工作区。
  function linkSharedDirs(projectPath, targetPath, sharedDirs = []) {
    const linked = [];
    const skipped = [];
    for (const relative of configuredShared(projectPath, sharedDirs)) {
      const from = path.join(projectPath, relative);
      const to = path.join(targetPath, relative);
      let info;
      try { info = statSync(from); } catch { skipped.push({ path: relative, reason: '目录不存在' }); continue; }
      if (!info.isDirectory()) { skipped.push({ path: relative, reason: '不是目录' }); continue; }
      if (!isIgnored(projectPath, relative)) { skipped.push({ path: relative, reason: '未被 gitignore' }); continue; }
      if (existsSync(to) || linkEntryExists(to)) { skipped.push({ path: relative, reason: '目标已存在' }); continue; }
      try {
        mkdirSync(path.dirname(to), { recursive: true });
        symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');
        linked.push(relative);
      } catch (error) {
        skipped.push({ path: relative, reason: String(error?.message || error).slice(0, 100) });
      }
    }
    return { linked, skipped };
  }

  function linkEntryExists(target) {
    try { lstatSync(target); return true; } catch { return false; }
  }

  // 准备隔离工作区。关闭、非 git、空仓库都返回 null，调用方回退到直接执行。
  function prepare({ projectPath, ticketId = '', threadId = '', changeId = '', name = '', startRef = '', sharedDirs = [] } = {}) {
    if (!enabled) return null;
    const project = typeof projectPath === 'string' && projectPath.trim() ? path.resolve(projectPath.trim()) : '';
    if (!project || !existsSync(project) || !isRepo(project) || !hasCommit(project)) return null;
    const ticketKey = text(ticketId, 120);
    if (ticketKey) {
      const existing = byTicket(ticketKey);
      if (existing && existsSync(existing.path)) return existing;
    }
    const id = randomUUID();
    const branch = `lagent/${id.slice(0, 8)}`;
    const target = path.join(root, id);
    const base = headOf(project) || startRef;
    const from = text(startRef, 100) || 'HEAD';
    mkdirSync(root, { recursive: true });
    try {
      git(project, ['worktree', 'add', '-b', branch, target, from]);
    } catch (error) {
      throw worktreeError(`创建工作区失败：${gitErrorText(error)}`, 409);
    }
    const copied = copyDirtyFiles(project, target);
    const includes = copyIncludedFiles(project, target);
    const shared = linkSharedDirs(project, target, sharedDirs);
    // 基线：复制完用户已有改动后，工作区里本来就脏的文件及其内容摘要。
    // 任务结束后按摘要比对：新增文件、内容又变过的文件才算「本次运行改的」，
    // 不能简单用路径差集，否则 Agent 接着改同一个文件会被漏掉。
    let baseline = {};
    try {
      for (const entry of parseStatus(git(target, ['status', '--porcelain']))) {
        baseline[entry.path] = hashFile(path.join(target, entry.path));
      }
    } catch { baseline = {}; }
    const row = {
      id,
      ...(ticketKey ? { ticketId: ticketKey } : {}),
      ...(text(threadId, 120) ? { threadId: text(threadId, 120) } : {}),
      ...(text(changeId, 200) ? { changeId: text(changeId, 200) } : {}),
      ...(text(name, 80) ? { name: text(name, 80) } : {}),
      projectPath: project, path: target, branch,
      baseRef: 'HEAD', startRef: headOf(target) || base, base,
      status: 'ready', parentId: null,
      copied, baseline,
      includes: { copied: includes.copied, skipped: includes.skipped.slice(0, 20) },
      shared: { linked: shared.linked, skipped: shared.skipped.slice(0, 20) },
      changedFiles: 0, additions: 0, deletions: 0,
      lastCheckedAt: now(),
      createdAt: now(), updatedAt: now()
    };
    store.put('worktree', row);
    return row;
  }

  function list({ projectPath = '', threadId = '', status = 'active', limit = 30 } = {}) {
    const cap = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 30;
    const wanted = typeof status === 'string' ? status.trim() : '';
    return store.list('worktree')
      .filter(row => !projectPath || row.projectPath === path.resolve(projectPath))
      .filter(row => !threadId || row.threadId === threadId)
      .filter(row => !wanted || (wanted === 'active' ? LIVE_STATUSES.has(row.status) : row.status === wanted))
      .sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')))
      .slice(0, cap);
  }

  function get(id) {
    const row = store.get('worktree', text(id, 100));
    if (!row) throw worktreeError('工作区不存在', 404);
    return row;
  }

  function byTicket(ticketId) {
    const key = text(ticketId, 120);
    if (!key) return null;
    return store.list('worktree').find(row => row.ticketId === key && LIVE_STATUSES.has(row.status)) || null;
  }

  // 本次运行真正造成的改动：新出现的文件，或内容相对基线又变过的文件。
  function changedSince(id) {
    const row = get(id);
    if (!existsSync(row.path)) return [];
    let files = [];
    try { files = parseStatus(git(row.path, ['status', '--porcelain'])).map(entry => entry.path); } catch { return []; }
    const baseline = row.baseline && !Array.isArray(row.baseline) ? row.baseline : {};
    return files.filter(file => baseline[file] === undefined || baseline[file] !== hashFile(path.join(row.path, file)));
  }

  // 相对起始提交统计：tracked 用 numstat，untracked 按行数补 additions。
  function statsOf(row) {
    let additions = 0;
    let deletions = 0;
    let changedFiles = 0;
    let numstat = '';
    try { numstat = String(git(row.path, ['diff', '--numstat', row.startRef || 'HEAD'])); } catch { numstat = ''; }
    for (const line of numstat.split(/\r?\n/)) {
      if (!line) continue;
      const parts = line.split('\t');
      if (parts.length < 3 || !parts[2]) continue;
      changedFiles += 1;
      if (parts[0] === '-') continue;
      additions += Number(parts[0]) || 0;
      deletions += Number(parts[1]) || 0;
    }
    try {
      for (const entry of parseStatus(git(row.path, ['status', '--porcelain']))) {
        if (entry.state !== 'untracked') continue;
        changedFiles += 1;
        const full = path.join(row.path, entry.path);
        let info;
        try { info = statSync(full); } catch { continue; }
        if (!info.isFile() || info.size > MAX_UNTRACKED_BYTES) { additions += 1; continue; }
        try { additions += lineCount(readFileSync(full, 'utf8')); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    return { changedFiles, additions, deletions };
  }

  function diffStatOf(row) {
    try {
      return String(git(row.path, ['diff', '--stat', row.startRef || 'HEAD'])).trim().slice(0, 4000);
    } catch { return ''; }
  }

  // 工作区相对起始提交的改动：文件列表 + 统计。供界面在合并前查看。
  function status(id) {
    const row = get(id);
    if (!existsSync(row.path)) return { ...row, files: [], changedFiles: 0, missing: true };
    let files = [];
    try { files = parseStatus(git(row.path, ['status', '--porcelain'])).map(entry => entry.path); } catch { files = []; }
    return { ...row, files, ...statsOf(row), diffStat: diffStatOf(row) };
  }

  // 结构化 diff：base=start（默认，相对任务起点）或 head（只看未提交改动）。
  function diff(id, { base = 'start', maxFiles = MAX_DIFF_FILES } = {}) {
    const row = get(id);
    if (!existsSync(row.path)) throw worktreeError('工作区目录已不存在', 409);
    const baseRef = base === 'head' ? 'HEAD' : (row.startRef || row.baseRef || 'HEAD');
    let raw = '';
    try {
      raw = String(git(row.path, ['diff', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', baseRef]));
    } catch (error) {
      throw worktreeError(`读取 diff 失败：${gitErrorText(error)}`, 409);
    }
    const parsed = parseUnifiedDiff(raw, { maxFiles });
    if (base !== 'head') {
      // untracked 文件不进 git diff，界面里必须能看到 Agent 新建的文件。
      try {
        for (const entry of parseStatus(git(row.path, ['status', '--porcelain']))) {
          if (entry.state !== 'untracked') continue;
          if (parsed.files.length >= maxFiles) { parsed.truncated = true; break; }
          const full = path.join(row.path, entry.path);
          let info;
          try { info = statSync(full); } catch { continue; }
          if (!info.isFile()) continue;
          if (info.size > MAX_UNTRACKED_BYTES) {
            parsed.files.push({ path: entry.path, oldPath: '', status: 'added', binary: true, additions: 0, deletions: 0, truncated: false, hunks: [] });
            continue;
          }
          const content = readFileSync(full);
          if (content.includes(0)) {
            parsed.files.push({ path: entry.path, oldPath: '', status: 'added', binary: true, additions: 0, deletions: 0, truncated: false, hunks: [] });
            continue;
          }
          const file = addedFileDiff(entry.path, content.toString('utf8'));
          parsed.files.push(file);
          parsed.additions += file.additions;
        }
      } catch { /* untracked 读取失败不影响已跟踪文件的 diff。 */ }
    }
    return {
      workspaceId: row.id,
      base,
      baseRef,
      files: parsed.files,
      truncated: parsed.truncated,
      additions: parsed.additions,
      deletions: parsed.deletions
    };
  }

  function put(row, patch = {}) {
    const next = { ...row, ...patch, id: row.id, updatedAt: now() };
    store.put('worktree', next);
    return next;
  }

  // 任务开始执行：ready → working。
  function markWorking(id) {
    const row = store.get('worktree', text(id, 100));
    if (!row) return null;
    if (!['active', 'ready'].includes(row.status)) return row;
    return put(row, { status: 'working' });
  }

  // 任务结束：完成 → review（等人提交/合并），失败 → failed（保留现场）。
  function finish(id, { status = 'review' } = {}) {
    const row = get(id);
    const value = status === 'failed' ? 'failed' : 'review';
    const stats = existsSync(row.path) ? statsOf(row) : { changedFiles: 0, additions: 0, deletions: 0 };
    return put(row, { status: value, ...stats, lastCheckedAt: now(), endedAt: now() });
  }

  // 提交工作区里的全部改动到独立分支。不合回、不推送。
  function commit(id, message = '') {
    const row = get(id);
    if (!existsSync(row.path)) throw worktreeError('工作区目录已不存在', 409);
    const body = text(message, 200) || `lagent: 工单 ${row.ticketId || row.id}`;
    try { git(row.path, ['add', '-A']); } catch (error) { throw worktreeError(`暂存改动失败：${gitErrorText(error)}`, 409); }
    let committed = false;
    try {
      git(row.path, ['-c', 'user.name=Lagent', '-c', 'user.email=lagent@local', 'commit', '-m', body]);
      committed = true;
    } catch (error) {
      const output = `${error?.stdout || ''}${error?.stderr || ''}`;
      if (!/nothing to commit|无文件要提交|nothing added/i.test(output)) throw worktreeError(`提交失败：${gitErrorText(error)}`, 409);
    }
    const head = headOf(row.path);
    const stats = statsOf(row);
    const next = put(row, { status: 'committed', commit: head, committedAt: now(), message: body, ...stats });
    return { ...next, committed };
  }

  // 合并回主工作区：要求主工作区干净；冲突自动中止并保留现场；不推送远程。
  function merge(id, { strategy = 'squash', confirm = false, message = '' } = {}) {
    const row = get(id);
    if (confirm !== true) throw worktreeError('合并需要显式确认', 400);
    if (row.status === 'merged') return row;
    if (!['committed', 'review'].includes(row.status)) throw worktreeError('请先提交工作区改动，再合并', 409);
    if (!existsSync(row.projectPath)) throw worktreeError('项目目录已不存在', 409);
    if (existsSync(row.path)) {
      let dirty = '';
      try { dirty = String(git(row.path, ['status', '--porcelain'])).trim(); } catch { dirty = ''; }
      if (dirty) throw worktreeError('工作区里还有未提交的改动，请先提交', 409);
    }
    let mainDirty = '';
    try { mainDirty = String(git(row.projectPath, ['status', '--porcelain'])).trim(); } catch (error) { throw worktreeError(`无法读取主工作区状态：${gitErrorText(error)}`, 409); }
    if (mainDirty) throw worktreeError('主工作区有未提交改动，请先提交或暂存后再合并', 409);
    const body = text(message, 200) || `lagent: 合并 ${row.branch}`;
    try {
      if (strategy === 'no-ff') {
        git(row.projectPath, ['-c', 'user.name=Lagent', '-c', 'user.email=lagent@local', 'merge', '--no-ff', '-m', body, row.branch]);
      } else {
        git(row.projectPath, ['merge', '--squash', row.branch]);
        try {
          git(row.projectPath, ['-c', 'user.name=Lagent', '-c', 'user.email=lagent@local', 'commit', '-m', body]);
        } catch (error) {
          const output = `${error?.stdout || ''}${error?.stderr || ''}`;
          if (!/nothing to commit|无文件要提交|nothing added/i.test(output)) throw error;
        }
      }
    } catch (error) {
      try { git(row.projectPath, ['merge', '--abort']); }
      catch { try { git(row.projectPath, ['reset', '--merge']); } catch { /* 尽力恢复；失败也不隐藏原始错误。 */ } }
      throw worktreeError(`合并失败，已中止并保留工作区：${gitErrorText(error)}`, 409);
    }
    return put(row, { status: 'merged', mergeCommit: headOf(row.projectPath), mergedAt: now(), mergeStrategy: strategy === 'no-ff' ? 'no-ff' : 'squash' });
  }

  // 清理工作区目录，保留分支（分支在主仓库里，供人工 diff / merge）。
  function release(id, { deleteBranch = false } = {}) {
    const row = get(id);
    try { git(row.projectPath, ['worktree', 'remove', '--force', row.path]); }
    catch { try { rmSync(row.path, { recursive: true, force: true }); } catch { /* ignore */ } }
    if (deleteBranch) { try { git(row.projectPath, ['branch', '-D', row.branch]); } catch { /* 已合并或已删除。 */ } }
    put(row, { status: deleteBranch ? 'removed' : 'released', releasedAt: now() });
    return { id: row.id, branch: row.branch, deleteBranch };
  }

  // 到期清理：只动已提交/已合并/已释放/失败且超过保留期的工作区，活跃的不碰。
  function prune({ days = keepDays } = {}) {
    const cutoff = Date.now() - Math.max(1, Number(days) || keepDays) * 24 * 60 * 60 * 1000;
    let removed = 0;
    for (const row of store.list('worktree')) {
      if (LIVE_STATUSES.has(row.status)) continue;
      const at = Date.parse(row.mergedAt || row.committedAt || row.releasedAt || row.endedAt || row.createdAt || '') || 0;
      if (at && at > cutoff) continue;
      release(row.id);
      removed += 1;
    }
    return removed;
  }

  function selectedPaths(value) {
    const list = (Array.isArray(value) ? value : []).map(safeRelativePath).filter(Boolean);
    if (!list.length) throw worktreeError('请选择要操作的文件', 400);
    if (list.length > MAX_DIFF_FILES) throw worktreeError('一次最多操作 200 个文件', 400);
    return [...new Set(list)];
  }

  // 评审台的文件清单：带暂存状态，供 Stage / Unstage / Revert 使用。
  function reviewFiles(id) {
    const row = get(id);
    if (!existsSync(row.path)) throw worktreeError('工作区目录已不存在', 409);
    let raw = '';
    try { raw = String(git(row.path, ['status', '--porcelain'])); }
    catch (error) { throw worktreeError(`读取工作区状态失败：${gitErrorText(error)}`, 409); }
    return {
      workspaceId: row.id,
      branch: row.branch,
      head: headOf(row.path),
      files: parseReviewStatus(raw)
    };
  }

  // 只动暂存区，不碰文件内容。stage → git add；unstage → 恢复索引到 HEAD。
  function stage(id, { paths = [], action = 'stage' } = {}) {
    const row = get(id);
    if (!existsSync(row.path)) throw worktreeError('工作区目录已不存在', 409);
    const list = selectedPaths(paths);
    if (!['stage', 'unstage'].includes(action)) throw worktreeError('未知的暂存操作', 400);
    try {
      if (action === 'stage') git(row.path, ['add', '--', ...list]);
      else git(row.path, ['restore', '--staged', '--', ...list]);
    } catch (error) {
      if (action === 'unstage') {
        try { git(row.path, ['reset', '-q', 'HEAD', '--', ...list]); }
        catch { throw worktreeError(`取消暂存失败：${gitErrorText(error)}`, 409); }
      } else {
        throw worktreeError(`暂存失败：${gitErrorText(error)}`, 409);
      }
    }
    return reviewFiles(id);
  }

  // 丢弃改动是破坏性操作：必须显式 confirm；只处理传入的路径，不碰其它文件。
  function revert(id, { paths = [], confirm = false } = {}) {
    if (confirm !== true) throw worktreeError('撤销改动需要显式确认', 400);
    const row = get(id);
    if (!existsSync(row.path)) throw worktreeError('工作区目录已不存在', 409);
    const list = selectedPaths(paths);
    const results = [];
    for (const relative of list) {
      let inHead = true;
      try { git(row.path, ['cat-file', '-e', `HEAD:${relative}`], { stdio: ['ignore', 'ignore', 'ignore'] }); }
      catch { inHead = false; }
      try {
        if (inHead) {
          try { git(row.path, ['reset', '-q', 'HEAD', '--', relative]); } catch { /* 没有 HEAD 时 checkout 也会失败，交给下面统一报错。 */ }
          git(row.path, ['checkout', 'HEAD', '--', relative]);
          results.push({ path: relative, action: 'restored' });
        } else {
          // 新增文件不在 HEAD 里：先取消暂存，再删掉文件。
          try { git(row.path, ['reset', '-q', 'HEAD', '--', relative]); } catch { /* 未暂存时本来就不在索引里。 */ }
          const full = path.join(row.path, relative);
          if (existsSync(full)) {
            if (lstatSync(full).isDirectory()) rmSync(full, { recursive: true, force: true });
            else unlinkSync(full);
          }
          results.push({ path: relative, action: 'removed' });
        }
      } catch (error) {
        throw worktreeError(`撤销 ${relative} 失败：${gitErrorText(error)}`, 409);
      }
    }
    return { ...reviewFiles(id), results };
  }

  // 推送只推工作区分支；不创建 PR，也不改主工作区。
  function push(id, { confirm = false } = {}) {
    if (confirm !== true) throw worktreeError('推送需要显式确认', 400);
    const row = get(id);
    if (!existsSync(row.path)) throw worktreeError('工作区目录已不存在', 409);
    try { git(row.path, ['push', '-u', 'origin', row.branch]); }
    catch (error) { throw worktreeError(`推送失败：${gitErrorText(error)}`, 409); }
    return { workspaceId: row.id, branch: row.branch, pushed: true };
  }

  // 一键 PR 的预览不做任何外部写入；真正创建需要 confirm 且先推送分支。
  function pullRequestPreview(id, { base = '', title = '', body = '' } = {}) {
    const row = get(id);
    const baseBranch = text(base, 100) || 'main';
    const nextTitle = text(title, 200) || `lagent: ${row.branch}`;
    const nextBody = text(body, 6000) || `由 Lagent 工作区 ${row.branch} 生成。\n\n提交：${row.commit || '未提交'}`;
    return {
      workspaceId: row.id,
      branch: row.branch,
      base: baseBranch,
      head: existsSync(row.path) ? headOf(row.path) : '',
      title: nextTitle,
      body: nextBody,
      ready: Boolean(row.commit),
      command: `gh pr create --head ${row.branch} --base ${baseBranch} --title "${nextTitle}"`
    };
  }

  function createPullRequest(id, { confirm = false, base = '', title = '', body = '' } = {}) {
    if (confirm !== true) throw worktreeError('创建 PR 需要显式确认', 400);
    const preview = pullRequestPreview(id, { base, title, body });
    if (!preview.ready) throw worktreeError('请先提交工作区改动，再创建 PR', 409);
    const row = get(id);
    push(id, { confirm: true });
    let output = '';
    try {
      output = String(runFile('gh', ['pr', 'create', '--head', preview.branch, '--base', preview.base, '--title', preview.title, '--body', preview.body], {
        cwd: row.path, timeout: 60000
      })).trim();
    } catch (error) {
      const detail = String(error?.stderr || error?.stdout || error?.message || '').trim();
      if (error?.code === 'ENOENT') throw worktreeError('未安装 GitHub CLI（gh），无法一键创建 PR；分支已推送', 409);
      throw worktreeError(`创建 PR 失败：${detail.slice(0, 300)}`, 409);
    }
    const url = output.split(/\r?\n/).map(line => line.trim()).find(line => /^https?:\/\//.test(line)) || '';
    return { ...preview, url, created: true };
  }

  return {
    enabled, prepare, list, get, byTicket, status, changedSince, diff, markWorking, finish,
    commit, merge, release, prune, reviewFiles, stage, revert, push, pullRequestPreview, createPullRequest,
    root: () => root
  };
}
