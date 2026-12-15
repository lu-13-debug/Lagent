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

function writeReport(evals, name, { passed = true, tokens = 100, finishedAt = '2026-12-07T10:00:00.000Z', mode = 'golden:golden', meta = {}, environment = null, trajectory = [], durationMs = 12, error = null } = {}) {
  const record = createEvalRecord({
    task: { id: passed ? 'docs-readme' : 'code-sum', name: '任务', category: passed ? 'docs' : 'code' },
    passed,
    durationMs,
    trajectory,
    error,
    cost: { tokens, usd: 0.01 },
    finishedAt,
    environment
  });
  const report = { ...reportOf([record]), meta: { mode, executorId: 'scripted', model: '', ...meta } };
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

test('评测报告：按执行器、项目与版本筛选', () => {
  const { dir, evals, cleanup } = workspace();
  try {
    writeReport(evals, 'claude-a.json', { mode: 'live:claude-code', finishedAt: '2026-12-07T09:00:00.000Z', meta: { executorId: 'claude-code', projectId: 'p1', version: '2.4.1', commit: 'abc1234' } });
    writeReport(evals, 'codex-a.json', { mode: 'live:codex', finishedAt: '2026-12-07T10:00:00.000Z', meta: { executorId: 'codex', projectId: 'p1', version: '2.4.2', commit: 'def5678' } });
    writeReport(evals, 'other.json', { mode: 'golden:golden', finishedAt: '2026-12-07T11:00:00.000Z', meta: { executorId: 'scripted', projectId: 'p2' } });
    const service = createEvalReports({ dataDir: dir });
    assert.deepEqual(service.list({ executorId: 'codex' }).map(row => row.id), ['codex-a']);
    assert.deepEqual(service.list({ projectId: 'p1' }).map(row => row.id), ['codex-a', 'claude-a']);
    assert.deepEqual(service.list({ version: '2.4.1' }).map(row => row.id), ['claude-a']);
    assert.deepEqual(service.list({ version: 'def5678' }).map(row => row.id), ['codex-a'], 'commit 也可以作为版本筛选');
    assert.equal(service.list({ projectId: 'p1' })[0].projectId, 'p1');
  } finally { cleanup(); }
});

test('评测报告：轨迹指标按报告与环境聚合', () => {
  const { dir, evals, cleanup } = workspace();
  try {
    const environment = { platform: 'win32', arch: 'x64', node: 'v22.0.0', commit: 'abc1234', isolated: true };
    writeReport(evals, 'a.json', {
      finishedAt: '2026-12-07T09:00:00.000Z', durationMs: 30, error: '工具超时', environment,
      trajectory: [{ step: 1, status: 'completed' }, { step: 2, status: 'failed' }]
    });
    writeReport(evals, 'b.json', {
      passed: false, finishedAt: '2026-12-07T10:00:00.000Z', durationMs: 10, environment,
      trajectory: [{ step: 1, status: 'completed' }]
    });
    const service = createEvalReports({ dataDir: dir });
    const report = service.list().find(row => row.id === 'a');
    assert.equal(report.summary.steps, 2);
    assert.equal(report.summary.stepFailures, 1);
    assert.equal(report.summary.stepFailureRate, 0.5);
    assert.equal(report.summary.avgSteps, 2);
    assert.equal(report.summary.avgDurationMs, 30);
    assert.equal(report.summary.errored, 1);

    const [group] = service.environments();
    assert.equal(group.steps, 3);
    assert.equal(group.stepFailures, 1);
    assert.equal(group.stepFailureRate, 0.333);
    assert.equal(group.avgSteps, 1.5);
    assert.equal(group.avgDurationMs, 20);
    assert.equal(group.errored, 1);
    assert.equal('durationMs' in group, false, '内部累加字段不对外返回');
  } finally { cleanup(); }
});

test('评测报告：按环境聚合，隔离环境单独成组', () => {
  const { dir, evals, cleanup } = workspace();
  try {
    const base = { platform: 'win32', arch: 'x64', node: 'v22.0.0', commit: 'abc1234', isolated: true };
    writeReport(evals, 'a.json', { finishedAt: '2026-12-07T09:00:00.000Z', environment: base });
    writeReport(evals, 'b.json', { passed: false, finishedAt: '2026-12-07T10:00:00.000Z', environment: base });
    writeReport(evals, 'c.json', { finishedAt: '2026-12-07T11:00:00.000Z', environment: { ...base, commit: 'def5678', isolated: false } });
    const groups = createEvalReports({ dataDir: dir }).environments();
    assert.equal(groups.length, 2);
    const isolated = groups.find(row => row.commit === 'abc1234');
    assert.equal(isolated.isolated, true);
    assert.equal(isolated.runs, 2);
    assert.equal(isolated.total, 2);
    assert.equal(isolated.passed, 1);
    assert.equal(isolated.passRate, 0.5);
    assert.equal(groups.find(row => row.commit === 'def5678').isolated, false);
  } finally { cleanup(); }
});

test('评测报告：五类通过率与同模式上一份报告的回归项', () => {
  const { dir, evals, cleanup } = workspace();
  try {
    const write = (name, at, records) => {
      const report = { ...reportOf(records), meta: { mode: 'live:claude-code', executorId: 'claude-code', model: '' } };
      fs.writeFileSync(path.join(evals, name), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    };
    const rec = (id, category, passed, finishedAt) => createEvalRecord({
      task: { id, name: id, category }, passed, cost: { tokens: 1, usd: 0 }, finishedAt
    });
    write('base.json', '2026-12-07T09:00:00.000Z', [
      rec('a', 'docs', true, '2026-12-07T09:00:00.000Z'),
      rec('b', 'code', false, '2026-12-07T09:00:00.000Z'),
      rec('c', 'approval', true, '2026-12-07T09:00:00.000Z')
    ]);
    write('next.json', '2026-12-07T10:00:00.000Z', [
      rec('a', 'docs', false, '2026-12-07T10:00:00.000Z'),
      rec('b', 'code', true, '2026-12-07T10:00:00.000Z'),
      rec('c', 'approval', true, '2026-12-07T10:00:00.000Z')
    ]);
    const [next, base] = createEvalReports({ dataDir: dir }).list();
    assert.equal(next.id, 'next');
    assert.equal(next.summary.byCategory.docs.passRate, 0);
    assert.equal(next.summary.byCategory.code.passRate, 1);
    assert.equal(next.summary.byCategory.approval.passed, 1);
    assert.deepEqual(next.regression, { baseId: 'base', baseAt: '2026-12-07T09:00:00.000Z', regressed: ['a'], improved: ['b'] });
    assert.equal(base.regression, undefined);
    assert.equal('allFailed' in next, false);
  } finally { cleanup(); }
});
