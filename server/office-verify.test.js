import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { countPdfPages, findSoffice, verifyOfficeFile } from './work/office-verify.js';
import { inspectDeliverables } from './work/office-profile.js';
import { writeDocx, writePptx, writeXlsx } from './work/office-files.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const now = () => '2026-12-13T00:00:00.000Z';
const slide = (body = '') => `<p:sld><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
const box = (text, { cx = 5486400, cy = 3200400 } = {}) => `<p:sp><p:txBody><a:bodyPr/><a:ext cx="${cx}" cy="${cy}"/><a:p><a:r><a:rPr sz="1800"/><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;

async function writePptxFixture(file, slides) {
  const zip = new JSZip();
  slides.forEach((xml, index) => zip.file(`ppt/slides/slide${index + 1}.xml`, xml));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
}

test('5 份样例：正常 / 空白页 / 文字溢出 / 公式错误 / 损坏文件', async t => {
  const dir = createTempDir('lagent-office-verify-');
  t.after(() => removeTempDir(dir));
  const deliverables = path.join(dir, 'deliverables');
  fs.mkdirSync(deliverables, { recursive: true });

  await writeDocx(path.join(deliverables, '正常.docx'), { paragraphs: ['第一段', '第二段'] });
  await writePptx(path.join(deliverables, '正常.pptx'), { slides: [{ title: '标题', lines: ['要点'] }] });
  await writePptxFixture(path.join(deliverables, '空白.pptx'), [slide(box('第一页')), slide()]);
  await writePptxFixture(path.join(deliverables, '溢出.pptx'), [slide(box('长'.repeat(300), { cx: 914400, cy: 457200 }))]);
  await writeXlsx(path.join(deliverables, '表.xlsx'), { sheets: [{ name: '统计', rows: [['名称', '数量'], ['苹果', 3]] }] });
  fs.writeFileSync(path.join(deliverables, '坏文件.docx'), 'not a zip');

  const normal = await verifyOfficeFile(path.join(deliverables, '正常.docx'), { root: dir, soffice: '', now });
  assert.equal(normal.status, 'ready');
  assert.equal(normal.render, 'skipped');
  const goodPptx = await verifyOfficeFile(path.join(deliverables, '正常.pptx'), { root: dir, soffice: '', now });
  assert.equal(goodPptx.status, 'ready');
  const blank = await verifyOfficeFile(path.join(deliverables, '空白.pptx'), { root: dir, soffice: '', now });
  assert.equal(blank.status, 'needs_review');
  assert.deepEqual(blank.reasons, ['blank-slide:2']);
  const overflow = await verifyOfficeFile(path.join(deliverables, '溢出.pptx'), { root: dir, soffice: '', now });
  assert.ok(overflow.reasons.some(reason => reason.startsWith('text-overflow:1')));
  const damaged = await verifyOfficeFile(path.join(deliverables, '坏文件.docx'), { root: dir, soffice: '', now });
  assert.equal(damaged.status, 'needs_review');
  assert.ok(damaged.reasons[0].startsWith('unreadable:'));

  // 公式错误：exceljs 写入 #DIV/0! 结果，重新打开后必须被识别。
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('计算');
  sheet.getCell('A1').value = 1;
  sheet.getCell('A2').value = 0;
  sheet.getCell('A3').value = { formula: 'A1/A2', result: { error: '#DIV/0!' } };
  await workbook.xlsx.writeFile(path.join(deliverables, '公式.xlsx'));
  const formula = await verifyOfficeFile(path.join(deliverables, '公式.xlsx'), { root: dir, soffice: '', now });
  assert.equal(formula.status, 'needs_review');
  assert.ok(formula.reasons.some(reason => reason.startsWith('formula-error:计算!A3')), formula.reasons.join(','));

  const manifest = await inspectDeliverables(dir, { now });
  assert.equal(manifest.status, 'needs_review');
  const names = manifest.deliverables.map(entry => entry.name);
  assert.ok(names.includes('deliverables/空白.pptx'));
  assert.ok(!JSON.stringify(manifest).includes(dir), 'manifest 不写绝对路径');
});

test('占位符正文（[object Object]/undefined/null）判 needs_review，正常文档仍通过', async t => {
  const dir = createTempDir('lagent-office-placeholder-');
  t.after(() => removeTempDir(dir));
  const deliverables = path.join(dir, 'deliverables');
  fs.mkdirSync(deliverables, { recursive: true });
  const JSZip = (await import('jszip')).default;
  const docx = new JSZip();
  const body = Array.from({ length: 15 }, () => '<w:p><w:r><w:t>[object Object]</w:t></w:r></w:p>').join('');
  docx.file('word/document.xml', `<w:document><w:body>${body}</w:body></w:document>`);
  const file = path.join(deliverables, '占位.docx');
  fs.writeFileSync(file, await docx.generateAsync({ type: 'nodebuffer' }));
  const checked = await verifyOfficeFile(file, { root: dir, soffice: '', now });
  assert.equal(checked.status, 'needs_review');
  assert.ok(checked.reasons.includes('placeholder-text'), checked.reasons.join(','));
  const manifest = await inspectDeliverables(dir, { now });
  assert.equal(manifest.status, 'needs_review');
  const entry = manifest.deliverables.find(item => item.name === 'deliverables/占位.docx');
  assert.equal(entry.status, 'needs_review');
  assert.ok(entry.reasons.includes('placeholder-text'));

  const pptx = new JSZip();
  pptx.file('ppt/slides/slide1.xml', '<p:sld><p:cSld><p:spTree><p:sp><a:t>undefined</a:t></p:sp></p:spTree></p:cSld></p:sld>');
  const pptxFile = path.join(deliverables, '占位.pptx');
  fs.writeFileSync(pptxFile, await pptx.generateAsync({ type: 'nodebuffer' }));
  const slides = await verifyOfficeFile(pptxFile, { root: dir, soffice: '', now });
  assert.equal(slides.status, 'needs_review');
  assert.ok(slides.reasons.includes('placeholder-text'), slides.reasons.join(','));

  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('表').getCell('A1').value = '[object Object]';
  const xlsxFile = path.join(deliverables, '占位.xlsx');
  await workbook.xlsx.writeFile(xlsxFile);
  const sheets = await verifyOfficeFile(xlsxFile, { root: dir, soffice: '', now });
  assert.equal(sheets.status, 'needs_review');
  assert.ok(sheets.reasons.includes('placeholder-text'), sheets.reasons.join(','));
});

test('LibreOffice 渲染：页数可复现，渲染失败标 needs_review 且只回文件名', async t => {
  const dir = createTempDir('lagent-office-render-');
  t.after(() => removeTempDir(dir));
  const file = path.join(dir, 'deliverables', '汇报.pptx');
  await writePptx(file, { slides: [{ title: '一', lines: [] }, { title: '二', lines: [] }] });
  fs.mkdirSync(path.join(dir, 'deliverables', '.review'), { recursive: true });
  const pdf = path.join(dir, 'deliverables', '.review', '汇报.pdf');
  fs.writeFileSync(pdf, '%PDF-1.4 /Type /Page /Type /Page /Count 2');
  const ok = await verifyOfficeFile(file, { root: dir, soffice: '/fake/soffice', now, renderImpl: async () => ({ pages: countPdfPages(fs.readFileSync(pdf)), artifacts: [pdf] }) });
  assert.equal(ok.render, 'completed');
  assert.equal(ok.pages, 2);
  assert.deepEqual(ok.artifacts, ['deliverables/.review/汇报.pdf']);
  assert.equal(ok.status, 'ready');
  const missing = await verifyOfficeFile(file, { root: dir, soffice: '/fake/soffice', now, renderImpl: async () => ({ pages: 0, artifacts: [], error: 'LibreOffice 渲染失败' }) });
  assert.equal(missing.render, 'failed');
  assert.equal(missing.status, 'needs_review');
  assert.ok(missing.reasons[0].startsWith('render-failed:'));
  assert.ok(!missing.reasons[0].includes(dir));
});

test('页数与 LibreOffice 探测：最小 PDF 也能数页，常见路径按平台查找', () => {
  assert.equal(countPdfPages(Buffer.from('%PDF-1.4\n1 0 obj<</Type /Page>>\n2 0 obj<</Type /Pages /Count 1>>')), 1);
  assert.equal(countPdfPages(Buffer.from('%PDF-1.4\n/Count 7')), 7);
  assert.equal(findSoffice({ environment: { LAGENT_SOFFICE_BIN: '/custom/soffice' }, platform: 'linux', exists: value => value === '/custom/soffice' }), '/custom/soffice');
  assert.equal(findSoffice({ environment: {}, platform: 'linux', exists: value => value === '/usr/bin/soffice' }), '/usr/bin/soffice');
  assert.equal(findSoffice({ environment: {}, platform: 'linux', exists: () => false }), null);
});
