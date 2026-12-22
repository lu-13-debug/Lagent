import { runFile } from '../adapter/process.js';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// 账本可选 Git 同步（LAGENT_LEDGER_GIT=1 默认关闭）。
// 只把脱敏后的用量账本写入用户显式指定的自管 Git 仓库；不自动发现/修改全局配置，不 force push，不写密钥或提示词。
export const LEDGER_GIT_FLAG = 'LAGENT_LEDGER_GIT';
export const LEDGER_GIT_SCHEMA = 'lagent.ledger-git/1';
export const LEDGER_RELATIVE_FILE = path.join('lagent-ledger', 'usage.jsonl');
export const ledgerGitEnabled = environment => String(environment?.[LEDGER_GIT_FLAG] ?? '').trim() === '1';

const fail = (message, status = 400, code = 'LEDGER_GIT_ERROR') => Object.assign(new Error(message), { status, code });
const text = (value, max = 300) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const ALLOWED_FIELDS = ['id', 'ticketId', 'runId', 'executor', 'provider', 'model', 'inputTokens', 'outputTokens', 'totalTokens', 'costEstimate', 'costUsd', 'createdAt', 'at'];

function defaultRunGit(args, timeoutMs = 15000) {
  try {
    return runFile('git', args, { encoding: 'utf8', timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    const detail = String(error?.stderr || error?.message || '').trim().slice(0, 400);
    throw fail(`Git 操作失败：${detail || '请确认已安装 git 并可在目标仓库执行'}`, 502, 'LEDGER_GIT_COMMAND_FAILED');
  }
}

export function sanitizeUsageRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null;
  const picked = {};
  for (const key of ALLOWED_FIELDS) {
    if (!(key in row)) continue;
    const value = row[key];
    if (typeof value === 'number' && Number.isFinite(value)) picked[key] = value;
    else if (typeof value === 'string') picked[key] = value.slice(0, key === 'id' || key === 'ticketId' || key === 'runId' ? 120 : 80);
  }
  if (!picked.id && !picked.ticketId && !picked.createdAt && !picked.at) return null;
  return picked;
}

export function createLedgerGitService({ rows = () => [], environment = process.env, enabled, now = () => new Date().toISOString(), runGit = defaultRunGit, rootExists = existsSync } = {}) {
  const on = enabled === undefined ? ledgerGitEnabled(environment) : enabled === true;
  const requireOn = () => { if (!on) throw fail('Git 账本同步未启用（LAGENT_LEDGER_GIT=1）', 403, 'LEDGER_GIT_DISABLED'); };
  const configuredRepo = () => text(environment?.LAGENT_LEDGER_GIT_REPO, 500);

  function safeRows() {
    let source = [];
    try { source = typeof rows === 'function' ? rows() || [] : []; } catch { source = []; }
    return source.map(sanitizeUsageRow).filter(Boolean)
      .sort((left, right) => String(left.createdAt || left.at || '').localeCompare(String(right.createdAt || right.at || '')) || String(left.id || '').localeCompare(String(right.id || '')))
      .slice(-5000);
  }

  function resolveRepo(repoInput) {
    const raw = text(repoInput, 500) || configuredRepo();
    if (!raw) throw fail('需要指定用户自管的 Git 仓库目录 repo（或设置 LAGENT_LEDGER_GIT_REPO）', 400, 'LEDGER_GIT_REPO_REQUIRED');
    const resolved = path.resolve(raw);
    if (!path.isAbsolute(raw)) throw fail('repo 必须是绝对路径', 400, 'LEDGER_GIT_REPO_INVALID');
    let directory = false;
    try { directory = rootExists(resolved) && statSync(resolved).isDirectory(); } catch { directory = false; }
    if (!directory) throw fail('指定的账本 Git 仓库目录不存在', 400, 'LEDGER_GIT_REPO_NOT_FOUND');
    let top = '';
    try { top = text(runGit(['-C', resolved, 'rev-parse', '--show-toplevel'], 8000), 500) || resolved; } catch { throw fail('目标目录不是有效的 Git 仓库', 400, 'LEDGER_GIT_NOT_REPOSITORY'); }
    const topResolved = path.resolve(top || resolved);
    return { requested: resolved, top: topResolved, ledgerPath: path.join(topResolved, LEDGER_RELATIVE_FILE) };
  }

  function snapshotJsonl() {
    const safe = safeRows();
    const content = safe.map(row => JSON.stringify(row)).join('\n') + (safe.length ? '\n' : '');
    return { rows: safe, content, hash: createHash('sha256').update(content).digest('hex') };
  }

  return {
    enabled: on,
    status() {
      return {
        enabled: on, flag: LEDGER_GIT_FLAG, schema: LEDGER_GIT_SCHEMA,
        relativeFile: LEDGER_RELATIVE_FILE.split(path.sep).join('/'),
        configuredRepo: configuredRepo() ? true : false,
        userManagedRepo: true, writesOnlyWhenExplicit: true, allowForcePush: false,
        includesSecrets: false, rowCount: on ? safeRows().length : 0, generatedAt: now()
      };
    },
    inspect(input = {}) {
      requireOn();
      const repo = resolveRepo(input.repo);
      const snapshot = snapshotJsonl();
      let hasFile = false;
      try { hasFile = existsSync(repo.ledgerPath); } catch { hasFile = false; }
      return { enabled: true, repo: repo.top, relativeFile: LEDGER_RELATIVE_FILE.split(path.sep).join('/'), repoValid: true, hasFile, rowCount: snapshot.rows.length, contentHash: snapshot.hash };
    },
    sync(input = {}) {
      requireOn();
      const repo = resolveRepo(input.repo);
      const snapshot = snapshotJsonl();
      const message = text(input.message, 200) || 'chore(ledger): sync lagent usage ledger';
      const relativeFile = LEDGER_RELATIVE_FILE.split(path.sep).join('/');
      if (input.dryRun === true) {
        return { enabled: true, dryRun: true, repo: repo.top, relativeFile, rows: snapshot.rows.length, contentHash: snapshot.hash, staged: false, changed: false, committed: false, pushed: false };
      }
      mkdirSync(path.dirname(repo.ledgerPath), { recursive: true });
      let previous = '';
      try { previous = readFileSync(repo.ledgerPath, 'utf8'); } catch { previous = ''; }
      const changed = previous !== snapshot.content;
      if (changed) {
        const temp = `${repo.ledgerPath}.${process.pid}.tmp`;
        writeFileSync(temp, snapshot.content, 'utf8');
        renameSync(temp, repo.ledgerPath);
      }
      runGit(['-C', repo.top, 'add', '--', relativeFile]);
      let statusOut = '';
      try { statusOut = text(runGit(['-C', repo.top, 'status', '--porcelain', '--', relativeFile], 8000), 1000); } catch { statusOut = ''; }
      const hasStaged = changed || Boolean(statusOut);
      let committed = false;
      let commitHash = '';
      if (hasStaged && input.commit !== false) {
        runGit(['-C', repo.top, 'commit', '-m', message, '--', relativeFile]);
        committed = true;
        try { commitHash = text(runGit(['-C', repo.top, 'rev-parse', 'HEAD'], 8000), 80); } catch { commitHash = ''; }
      }
      let pushed = false;
      if (input.push === true) {
        try { runGit(['-C', repo.top, 'push'], 30000); }
        catch (error) { throw fail(error?.message || '推送 Git 账本失败，请确认远程仓库与凭据由你自行配置', 502, 'LEDGER_GIT_PUSH_FAILED'); }
        pushed = true;
      }
      return {
        enabled: true, dryRun: false, repo: repo.top, relativeFile, rows: snapshot.rows.length,
        contentHash: snapshot.hash, staged: true, changed: hasStaged, committed, commitHash, pushed,
        ...(input.commit === false ? { note: '已写入并暂存，未提交（commit:false）。' } : {})
      };
    }
  };
}
