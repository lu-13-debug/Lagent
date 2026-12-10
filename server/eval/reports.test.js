import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createEvalReports } from './reports.js';
import { createEvalRecord, reportOf } from './record.js';
import { createTempDir, removeTempDir } from '../test-temp.js';

function workspace() {
  const dir = createTempDir('lagent-eval-reports-');
  const evals = path.join(dir, 'evals');
  fs.mkdirSync(evals, { recursive: true });
  return { dir, evals, cleanup: () => removeTempDir(dir) };
}

function writeReport(evals, name, { passed = true, tokens = 100, finishedAt = '2026-12-07T10:00:00.000Z', mode = 'golden:golden' } = {}) {
  const record = createEvalRecord({
    task: { id: passed ? 'docs-readme' : 'code-sum', name: '任务', category: passed ? 'docs' : 'code' },
    passed,
    durationMs: 12,
    cost: { tokens, usd: 0.01 },
    finishedAt
  });
  const report = { ...reportOf([record]), meta: { mode, executorId: 'scripted', model: '' } };
  fs.writeFileSync(path.join(evals, name), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return report;
}

test('评测报告：列表按时间倒序并过滤非法文件', () => {
  const { dir, evals, cleanup } = workspace();
  try {
    writeReport(evals, 'older.json', { finishedAt: '2026-12-07T09:00:00.000Z' });
    writeReport(evals, 'newer.json', { passed: false, tokens: 250, finishedAt: '2026-12-07T11:00:00.000Z' });
    fs.writeFileSync(path.join(evals, 'broken.json'), '{not json', 'utf8');
    fs.writeFileSync(path.join(evals, 'wrong-schema.json'), JSON.stringify({ schema: 'other', records: [] }), 'utf8');
    fs.writeFileSync(path.join(evals, 'notes.txt'), 'ignored', 'utf8');

    const reports = createEvalReports({ dataDir: dir }).list();
    assert.deepEqual(reports.map(row => row.id), ['newer', 'older']);
    const [newer, older] = reports;
    assert.equal(newer.summary.total, 1);
    assert.equal(newer.summary.passed, 0);
    assert.equal(newer.summary.totalTokens, 250);
    assert.deepEqual(newer.failed, ['code-sum']);
    assert.equal(newer.name, 'golden:golden');
    assert.equal(newer.at, '2026-12-07T11:00:00.000Z');
    assert.equal(older.summary.passed, 1);
    assert.deepEqual(older.failed, []);
  } finally { cleanup(); }
});

test('评测报告：limit 限制条数，空目录返回空数组', () => {
  const { dir, evals, cleanup } = workspace();
  try {
    writeReport(evals, 'a.json', { finishedAt: '2026-12-07T09:00:00.000Z' });
    writeReport(evals, 'b.json', { finishedAt: '2026-12-07T10:00:00.000Z' });
    const service = createEvalReports({ dataDir: dir });
    assert.deepEqual(service.list({ limit: 1 }).map(row => row.id), ['b']);
    assert.equal(service.list({ limit: 0 }).length, 2);
    assert.deepEqual(createEvalReports({ dataDir: path.join(dir, 'missing') }).list(), []);
  } finally { cleanup(); }
});

test('评测报告：按 id 读取，拒绝目录穿越', () => {
  const { dir, evals, cleanup } = workspace();
  try {
    writeReport(evals, 'run-one.json', { mode: 'live:claude-code' });
    const service = createEvalReports({ dataDir: dir });
    const report = service.get('run-one');
    assert.equal(report.id, 'run-one');
    assert.equal(report.schema, 'lagent.eval/v1');
    assert.equal(report.records.length, 1);
    assert.equal(service.get('run-one.json').id, 'run-one');

    for (const id of ['../run-one', 'a/b', '..', '']) {
      assert.throws(() => service.get(id), error => error.status === 400, `应拒绝 ${JSON.stringify(id)}`);
    }
    assert.throws(() => service.get('missing'), error => error.status === 404);
    fs.writeFileSync(path.join(evals, 'broken.json'), '{not json', 'utf8');
    assert.throws(() => service.get('broken'), error => error.status === 404);
  } finally { cleanup(); }
});
