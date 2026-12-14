import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { writeDocx } from './work/office-files.js';
import { checkMixedDocx } from '../scripts/lib/mixed-docx-check.mjs';
import { createTempDir, removeTempDir } from './test-temp.js';

test('mixed docx 正文正常时通过，并返回段数、字数与关键词', async t => {
  const dir = createTempDir('lagent-mixed-docx-good-');
  t.after(() => removeTempDir(dir));
  const file = path.join(dir, 'deliverables', 'capabilities.docx');
  await writeDocx(file, { paragraphs: ['本项目包含 slugify、todos、report 三个核心能力。'.repeat(20)] });
  const result = await checkMixedDocx({ workspace: dir, startedAt: new Date(Date.now() - 60000).toISOString(), id: 'mixed' });
  assert.deepEqual(result.problems, []);
  assert.equal(result.docs[0].paragraphs, 1);
  assert.ok(result.docs[0].chars >= 200);
  assert.deepEqual(result.docs[0].keywords, ['slugify', 'todos', 'report']);
});

test('mixed docx 正文是占位符、过短或缺关键词时判失败', async t => {
  const dir = createTempDir('lagent-mixed-docx-bad-');
  t.after(() => removeTempDir(dir));
  const bad = path.join(dir, 'deliverables', 'placeholder.docx');
  await writeDocx(bad, { paragraphs: Array.from({ length: 15 }, () => '[object Object]') });
  const placeholder = await checkMixedDocx({ workspace: dir, startedAt: new Date(Date.now() - 60000).toISOString(), id: 'mixed' });
  assert.ok(placeholder.problems.some(problem => problem.includes('占位符')), placeholder.problems.join('；'));

  const short = path.join(dir, 'deliverables', 'short.docx');
  await writeDocx(short, { paragraphs: ['短'] });
  const shortResult = await checkMixedDocx({ workspace: dir, startedAt: new Date(Date.now() - 60000).toISOString(), id: 'mixed' });
  assert.ok(shortResult.problems.some(problem => problem.includes('不足 200 字')), shortResult.problems.join('；'));
  assert.ok(shortResult.problems.some(problem => problem.includes('未包含')), shortResult.problems.join('；'));
});

test('mixed docx 只接受本次生成的文件，旧文件不算', async t => {
  const dir = createTempDir('lagent-mixed-docx-stale-');
  t.after(() => removeTempDir(dir));
  const file = path.join(dir, 'deliverables', 'old.docx');
  await writeDocx(file, { paragraphs: ['slugify todos report '.repeat(30)] });
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  fs.utimesSync(file, old, old);
  const result = await checkMixedDocx({ workspace: dir, startedAt: new Date().toISOString(), id: 'mixed' });
  assert.deepEqual(result.problems, ['mixed 任务没有生成本次 docx']);
  assert.deepEqual(result.docs, []);
});

test('非 mixed 任务不检查 docx', async () => {
  const result = await checkMixedDocx({ workspace: '', startedAt: '', id: 'code' });
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.docs, []);
});
