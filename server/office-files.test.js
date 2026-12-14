import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeDocx, writePptx, writeXlsx } from './work/office-files.js';
import { inspectDeliverables } from './work/office-profile.js';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('write_docx 生成可重新打开的 docx，并计入 manifest', async t => {
  const dir = tempDir('office-docx-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await writeDocx(path.join(dir, 'deliverables', 'report.docx'), { paragraphs: ['第一段', '第二段', '第三段'] });
  const manifest = await inspectDeliverables(dir, { now: () => '2026-12-13T00:00:00.000Z' });
  const entry = manifest.deliverables.find(item => item.name === 'deliverables/report.docx');
  assert.equal(entry.type, 'docx');
  assert.equal(entry.paragraphs, 3);
  assert.notEqual(entry.status, 'needs_review');
  assert.equal(manifest.status, 'ready');
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(fs.readFileSync(path.join(dir, 'deliverables', 'report.docx')));
  const body = await zip.file('word/document.xml').async('string');
  assert.match(body, /第一段/);
  assert.match(body, /第三段/);
});

test('write_docx 只接受字符串或 {text/content}，不再把对象写成 [object Object]', async t => {
  const dir = tempDir('office-docx-shape-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await writeDocx(path.join(dir, 'deliverables', 'shape.docx'), {
    paragraphs: [{ text: '第一段' }, { content: '第二段' }, '第三段'],
  });
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(fs.readFileSync(path.join(dir, 'deliverables', 'shape.docx')));
  const body = await zip.file('word/document.xml').async('string');
  assert.match(body, /第一段/);
  assert.match(body, /第二段/);
  assert.match(body, /第三段/);
  assert.doesNotMatch(body, /\[object Object\]/);
});

test('write_docx 拒绝数字、多字段对象和 null，且不落盘', async t => {
  const dir = tempDir('office-docx-invalid-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'deliverables', 'bad.docx');
  await assert.rejects(() => writeDocx(file, { paragraphs: [{ foo: 1 }] }), /paragraphs\[0\].*收到/);
  await assert.rejects(() => writeDocx(file, { paragraphs: [123] }), /paragraphs\[0\].*收到/);
  await assert.rejects(() => writeDocx(file, { paragraphs: [null] }), /paragraphs\[0\].*收到/);
  assert.equal(fs.existsSync(file), false);
});

test('write_pptx 对 title/lines 使用同样的严格归一化', async t => {
  const dir = tempDir('office-pptx-shape-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'deliverables', 'shape.pptx');
  await writePptx(file, { slides: [{ title: { text: '标题' }, lines: [{ content: '要点一' }, '要点二'] }] });
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const body = await zip.file('ppt/slides/slide1.xml').async('string');
  assert.match(body, /标题/);
  assert.match(body, /要点一/);
  assert.match(body, /要点二/);
  await assert.rejects(() => writePptx(path.join(dir, 'deliverables', 'bad.pptx'), { slides: [{ lines: [{ foo: 1 }] }] }), /slides\[0\]\.lines\[0\]/);
  assert.equal(fs.existsSync(path.join(dir, 'deliverables', 'bad.pptx')), false);
});

test('write_xlsx 拒绝对象单元格，且不落盘', async t => {
  const dir = tempDir('office-xlsx-invalid-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'deliverables', 'bad.xlsx');
  await assert.rejects(() => writeXlsx(file, { sheets: [{ name: '统计', rows: [['名称', { foo: 1 }]] }] }), /sheets\[0\]\.rows\[0\]\[1\].*收到/);
  assert.equal(fs.existsSync(file), false);
});

test('write_pptx 生成 12 页可重新打开的 pptx', async t => {
  const dir = tempDir('office-pptx-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await writePptx(path.join(dir, 'deliverables', 'slides.pptx'), {
    slides: Array.from({ length: 12 }, (_, index) => ({ title: `第 ${index + 1} 页`, lines: ['要点一', '要点二'] })),
  });
  const manifest = await inspectDeliverables(dir, { now: () => '2026-12-13T00:00:00.000Z' });
  const entry = manifest.deliverables.find(item => item.name === 'deliverables/slides.pptx');
  assert.equal(entry.slides, 12);
  assert.notEqual(entry.status, 'needs_review');
});

test('write_xlsx 生成可重新打开的 xlsx，工作表名保留', async t => {
  const dir = tempDir('office-xlsx-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await writeXlsx(path.join(dir, 'deliverables', 'data.xlsx'), {
    sheets: [{ name: '统计', rows: [['名称', '数量'], ['苹果', 3]] }],
  });
  const manifest = await inspectDeliverables(dir, { now: () => '2026-12-13T00:00:00.000Z' });
  const entry = manifest.deliverables.find(item => item.name === 'deliverables/data.xlsx');
  assert.equal(entry.sheets, 1);
  assert.deepEqual(entry.sheetNames, ['统计']);
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(path.join(dir, 'deliverables', 'data.xlsx'));
  assert.equal(workbook.getWorksheet('统计').getCell('B2').value, 3);
});
