import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { inspectDeliverables, normalizeWorkspaceProfile, officeToolAllowed } from './work/office-profile.js';
import { createTempDir, removeTempDir } from './test-temp.js';

test('workspaceProfile 默认 auto，未知值也回 auto', () => {
  assert.equal(normalizeWorkspaceProfile('office'), 'office');
  assert.equal(normalizeWorkspaceProfile('code'), 'code');
  assert.equal(normalizeWorkspaceProfile('unknown'), 'auto');
  assert.equal(normalizeWorkspaceProfile(undefined), 'auto');
});

test('办公模式禁止终端与 git 工具，保留文档读写', () => {
  assert.equal(officeToolAllowed('read_office'), true);
  assert.equal(officeToolAllowed('write_file'), true);
  assert.equal(officeToolAllowed('run_command'), false);
  assert.equal(officeToolAllowed('project_changes'), false);
});

test('deliverables manifest 重新打开 docx/pptx 并统计段落与幻灯片', async t => {
  const dir = createTempDir('lagent-office-');
  t.after(() => removeTempDir(dir));
  fs.mkdirSync(path.join(dir, 'deliverables'));
  const docx = new JSZip();
  docx.file('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>第一段</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:body></w:document>');
  fs.writeFileSync(path.join(dir, 'deliverables', '周报.docx'), await docx.generateAsync({ type: 'nodebuffer' }));
  const pptx = new JSZip();
  pptx.file('ppt/slides/slide1.xml', '<p:sld><p:cSld><p:spTree><p:sp><a:t>第一页</a:t></p:sp></p:spTree></p:cSld></p:sld>');
  pptx.file('ppt/slides/slide2.xml', '<p:sld><p:cSld><p:spTree><p:sp><a:t>第二页</a:t></p:sp></p:spTree></p:cSld></p:sld>');
  fs.writeFileSync(path.join(dir, 'deliverables', '汇报.pptx'), await pptx.generateAsync({ type: 'nodebuffer' }));

  const manifest = await inspectDeliverables(dir, { now: () => '2026-12-13T00:00:00.000Z' });
  assert.equal(manifest.status, 'ready');
  const doc = manifest.deliverables.find(item => item.type === 'docx');
  const slides = manifest.deliverables.find(item => item.type === 'pptx');
  assert.equal(doc.paragraphs, 2);
  assert.equal(slides.slides, 2);
  assert.ok(!JSON.stringify(manifest).includes(dir), 'manifest 不写绝对路径');
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'deliverables', 'manifest.json'), 'utf8'));
  assert.equal(saved.deliverables.length, 2);
});

test('无法重新打开或零内容的交付物标 needs_review', async t => {
  const dir = createTempDir('lagent-office-bad-');
  t.after(() => removeTempDir(dir));
  fs.mkdirSync(path.join(dir, 'deliverables'));
  fs.writeFileSync(path.join(dir, 'deliverables', '坏文件.docx'), 'not a zip');
  const pptx = new JSZip();
  pptx.file('ppt/presentation.xml', '<p:presentation/>');
  fs.writeFileSync(path.join(dir, 'deliverables', '空.pptx'), await pptx.generateAsync({ type: 'nodebuffer' }));
  const manifest = await inspectDeliverables(dir);
  assert.equal(manifest.status, 'needs_review');
  assert.ok(manifest.deliverables.every(item => item.status === 'needs_review'));
});
