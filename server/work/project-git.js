// 项目只读 Git 状态：分支、脏状态与 diff 统计。拿不到的字段一律留空（null），不造假。
import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import os from 'node:os';

const MAX_FILES = 100;
const MAX_OUTPUT = 256 * 1024;

const digits = value => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
};

const isRuntimePath = value => {
  const normalized = String(value || '').trim().replaceAll('\\', '/').replace(/^\.\//, '');
  return normalized === '.lagent' || normalized.startsWith('.lagent/');
};

const runGit = (cwd, args, timeout = 4000) => new Promise(resolve => {
  execFile('git', ['-C', cwd, ...args], {
    cwd: os.tmpdir(),
    timeout,
    windowsHide: true,
    maxBuffer: MAX_OUTPUT,
    encoding: 'utf8'
  }, (error, stdout) => resolve({
    failed: Boolean(error),
    missingBinary: error?.code === 'ENOENT',
    timedOut: Boolean(error?.killed),
    out: String(stdout || '')
  }));
});

const emptyStatus = (project, overrides = {}) => ({
  projectId: project?.id || '',
  available: false,
  isGit: null,
  branch: typeof project?.gitBranch === 'string' ? project.gitBranch.slice(0, 120) : '',
  head: '',
  dirty: null,
  changedFiles: null,
  additions: null,
  deletions: null,
  files: [],
  reason: '',
  updatedAt: new Date().toISOString(),
  ...overrides
});

function parseChangedFiles(stdout) {
  const files = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (!line || line.length < 4) continue;
    let raw = line.slice(3).trim();
    if (!raw) continue;
    if (raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1);
    const arrow = raw.indexOf(' -> ');
    const candidates = arrow > 0 ? [raw.slice(0, arrow), raw.slice(arrow + 4)] : [raw];
    for (const item of candidates) {
      const normalized = item.replaceAll('\\', '/').replace(/^"|"$/g, '');
      if (!normalized || isRuntimePath(normalized) || files.includes(normalized)) continue;
      files.push(normalized);
      if (files.length >= MAX_FILES) return files;
    }
  }
  return files;
}

function parseNumstat(stdout) {
  let additions = 0;
  let deletions = 0;
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    if (!/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) continue;
    additions += digits(parts[0]);
    deletions += digits(parts[1]);
  }
  return { additions, deletions };
}

export async function projectGitStatus(project) {
  if (!project || typeof project.path !== 'string' || !project.path.trim()) {
    return emptyStatus(project, { reason: '项目路径为空' });
  }
  if (project.remote || project.nodeId) {
    return emptyStatus(project, { reason: '远程项目的 Git 状态请在对应电脑查看' });
  }
  const dir = project.path.trim();
  let isDirectory = false;
  try { isDirectory = existsSync(dir) && statSync(dir).isDirectory(); } catch { isDirectory = false; }
  if (!isDirectory) {
    return emptyStatus(project, { reason: '项目目录不可访问' });
  }
  const inside = await runGit(dir, ['rev-parse', '--is-inside-work-tree']);
  if (inside.failed) {
    if (inside.missingBinary || inside.timedOut) {
      return emptyStatus(project, { reason: inside.timedOut ? '读取 Git 状态超时' : '当前环境未安装 Git，无法读取状态' });
    }
    return emptyStatus(project, { isGit: false, branch: '', reason: '不是 Git 仓库' });
  }
  if (inside.out.trim().toLowerCase() !== 'true') {
    return emptyStatus(project, { isGit: false, branch: '', reason: '不是 Git 仓库' });
  }
  const [branchRaw, headRaw, statusRaw, numstatRaw] = await Promise.all([
    runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(dir, ['rev-parse', '--short', 'HEAD']),
    runGit(dir, ['status', '--porcelain']),
    runGit(dir, ['diff', 'HEAD', '--numstat'])
  ]);
  const head = headRaw.failed ? '' : headRaw.out.trim().slice(0, 40);
  let branch = branchRaw.failed ? '' : branchRaw.out.trim().slice(0, 120);
  if (branch === 'HEAD') branch = head ? `detached@${head.slice(0, 12)}` : 'HEAD';
  const files = statusRaw.failed ? [] : parseChangedFiles(statusRaw.out);
  const diff = numstatRaw.failed ? { additions: null, deletions: null } : parseNumstat(numstatRaw.out);
  return {
    projectId: project.id,
    available: true,
    isGit: true,
    branch,
    head,
    dirty: statusRaw.failed ? null : files.length > 0,
    changedFiles: statusRaw.failed ? null : files.length,
    additions: diff.additions,
    deletions: diff.deletions,
    files,
    reason: '',
    updatedAt: new Date().toISOString()
  };
}
