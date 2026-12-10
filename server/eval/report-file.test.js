import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveEvalReport } from './report-file.js';
import { createEvalRecord, reportOf } from './record.js';
import { createTempDir, removeTempDir } from '../test-temp.js';

function report() {
  return reportOf([createEvalRecord({
    task: { id: 'docs-readme', name: 'README', category: 'docs' },
    passed: true,
    finishedAt: '2026-12-07T10:00:00.000Z'
  })]);
}

function workspace() {
  const dir = createTempDir('lagent-eval-file-');
  return { dir, cleanup: () => removeTempDir(dir) };
}

test('报告落盘：文件名带时间与规范化标签，内容可被重新读取', () => {
  const { dir, cleanup } = workspace();
  try {
    const file = saveEvalReport(report(), { dir, name: 'live:claude-code+opencode' });
    assert.equal(path.dirname(file), dir);
    assert.match(path.basename(file), /^\d{8}-\d{6}-live-claude-code-opencode\.json$/);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(saved.schema, 'lagent.eval/v1');
    assert.equal(saved.records.length, 1);
  } finally { cleanup(); }
});

test('报告落盘：拒绝非 lagent.eval/v1 结构，空标签回退为 eval', () => {
  const { dir, cleanup } = workspace();
  try {
    assert.throws(() => saveEvalReport({ schema: 'other', records: [] }, { dir }), /lagent\.eval\/v1/);
    assert.throws(() => saveEvalReport({ schema: 'lagent.eval/v1', records: 'nope' }, { dir }), /lagent\.eval\/v1/);
    const file = saveEvalReport(report(), { dir, name: '   ' });
    assert.match(path.basename(file), /-eval\.json$/);
  } finally { cleanup(); }
});
