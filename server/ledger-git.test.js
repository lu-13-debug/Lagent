import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLedgerGitService, sanitizeUsageRow, ledgerGitEnabled } from './work/ledger-git.js';

const sampleRows = [
  { id: 'u2', ticketId: 't2', executor: 'codex', model: 'gpt', totalTokens: 500, costEstimate: 0.03, createdAt: '2026-12-21T02:00:00.000Z', prompt: '不应导出', apiKey: 'sk-secret' },
  { id: 'u1', ticketId: 't1', executor: 'claude-code', totalTokens: 300, costEstimate: 0.01, createdAt: '2026-12-21T01:00:00.000Z' },
  { promptOnly: true }
];

test('Git 账本同步默认关闭：状态 enabled:false，检查/同步 403', () => {
  assert.equal(ledgerGitEnabled({}), false);
  assert.equal(ledgerGitEnabled({ LAGENT_LEDGER_GIT: '1' }), true);
  const service = createLedgerGitService({ rows: () => sampleRows, environment: {} });
  assert.equal(service.status().enabled, false);
  assert.equal(service.status().includesSecrets, false);
  assert.throws(() => service.inspect({ repo: process.cwd() }), error => error.status === 403 && error.code === 'LEDGER_GIT_DISABLED');
  assert.throws(() => service.sync({ repo: process.cwd() }), error => error.status === 403);
});

test('脱敏用量行：只保留白名单字段，不导出提示词/密钥', () => {
  const safe = sanitizeUsageRow(sampleRows[0]);
  assert.deepEqual(safe, { id: 'u2', ticketId: 't2', executor: 'codex', model: 'gpt', totalTokens: 500, costEstimate: 0.03, createdAt: '2026-12-21T02:00:00.000Z' });
  assert.equal(JSON.stringify(safe).includes('sk-secret'), false);
  assert.equal(JSON.stringify(safe).includes('不应导出'), false);
  assert.equal(sanitizeUsageRow({ prompt: 'only' }), null);
  assert.equal(sanitizeUsageRow(null), null);
});

test('同步到用户自管仓库：显式目录、只写账本文件、提交信息可控、push 需显式开启', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lagent-ledger-git-'));
  const calls = [];
  const fakeGit = args => {
    calls.push(args);
    if (args.includes('rev-parse') && args.includes('--show-toplevel')) return `${dir}\n`;
    if (args.includes('status')) return '';
    if (args.includes('rev-parse')) return 'abc123def\n';
    return '';
  };
  try {
    const service = createLedgerGitService({ rows: () => sampleRows, environment: { LAGENT_LEDGER_GIT: '1', LAGENT_LEDGER_GIT_REPO: dir }, runGit: fakeGit });
    assert.equal(service.status().configuredRepo, true);
    const dry = service.sync({ dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.rows, 2);
    assert.equal(existsSync(path.join(dir, 'lagent-ledger', 'usage.jsonl')), false, 'dryRun 不应写文件');
    assert.equal(calls.length, 1);

    calls.length = 0;
    const synced = service.sync({ message: 'ledger: weekly sync' });
    assert.equal(synced.changed, true);
    assert.equal(synced.committed, true);
    assert.equal(synced.commitHash, 'abc123def');
    assert.equal(synced.pushed, false);
    const content = readFileSync(path.join(dir, 'lagent-ledger', 'usage.jsonl'), 'utf8').trim().split('\n');
    assert.equal(content.length, 2);
    assert.deepEqual(JSON.parse(content[0]).id, 'u1', '按时间排序导出');
    assert.equal(content.join('\n').includes('sk-secret'), false);
    assert.equal(content.join('\n').includes('不应导出'), false);
    assert.ok(calls.some(args => args.includes('add') && args.includes('lagent-ledger/usage.jsonl')));
    assert.ok(calls.some(args => args.includes('commit') && args.includes('ledger: weekly sync')));
    assert.equal(calls.some(args => args.includes('push')), false, '未传 push 不得推送');

    calls.length = 0;
    const pushed = service.sync({ push: true, commit: true });
    assert.equal(pushed.pushed, true);
    assert.ok(calls.some(args => args.includes('push')));

    const noCommit = service.sync({ commit: false });
    assert.equal(noCommit.committed, false);
    assert.ok(noCommit.note.includes('未提交'));

    const inspected = service.inspect({});
    assert.equal(inspected.repoValid, true);
    assert.equal(inspected.hasFile, true);
    assert.equal(inspected.rowCount, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Git 账本拒绝缺失/非仓库目录与相对路径', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lagent-ledger-git-bad-'));
  try {
    const notRepo = createLedgerGitService({
      rows: () => [], environment: { LAGENT_LEDGER_GIT: '1' },
      runGit: () => { throw Object.assign(new Error('fatal: not a git repository'), { status: 502 }); }
    });
    assert.throws(() => notRepo.sync({ repo: dir }), error => error.code === 'LEDGER_GIT_NOT_REPOSITORY');
    assert.throws(() => notRepo.sync({ repo: 'relative/path' }), error => error.code === 'LEDGER_GIT_REPO_INVALID');
    assert.throws(() => notRepo.sync({}), error => error.code === 'LEDGER_GIT_REPO_REQUIRED');
    assert.throws(() => notRepo.sync({ repo: path.join(dir, 'missing') }), error => error.code === 'LEDGER_GIT_REPO_NOT_FOUND');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
