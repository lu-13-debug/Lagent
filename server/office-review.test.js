import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { officeReviewReasons, watchOfficeDelivery } from './work/office-review.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const wait = () => new Promise(resolve => setTimeout(resolve, 30));

async function blankSlides(file) {
  const zip = new JSZip();
  zip.file('ppt/slides/slide1.xml', '<p:sld><p:cSld><p:spTree><p:sp><a:t>标题</a:t></p:sp></p:spTree></p:cSld></p:sld>');
  zip.file('ppt/slides/slide2.xml', '<p:sld/>');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
}

test('交付物复核：不合格时写 attention 与原因，合格或非办公项目不写', async t => {
  const dir = createTempDir('lagent-office-review-');
  t.after(() => removeTempDir(dir));
  await blankSlides(path.join(dir, 'deliverables', '汇报.pptx'));
  const writes = [];
  const call = project => watchOfficeDelivery({
    ticket: { id: 't1' }, project,
    readTicket: () => ({ id: 't1', status: 'completed', summary: '完成', control: 'keep' }),
    readControl: () => ({ frozenInput: { prompt: 'x' } }),
    writeTicket: value => writes.push(value),
    review: summary => ({ kind: 'review', summary }),
    now: () => '2026-12-13T00:00:00.000Z'
  });
  call({ path: dir, workspaceProfile: 'code' });
  await wait();
  assert.equal(writes.length, 0, '非办公项目不做交付物复核');
  call({ path: dir, workspaceProfile: 'office' });
  await wait();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].status, 'completed');
  assert.equal(writes[0].stage, 'verify');
  assert.equal(writes[0].frozenInput.prompt, 'x');
  assert.match(writes[0].summary, /交付物需复核/);
  assert.match(writes[0].summary, /blank-slide:2|汇报\.pptx/);
  assert.ok(!JSON.stringify(writes[0]).includes(dir), '不复核结果不带绝对路径');
});

test('已失败或已删除的工单不再补 attention；原因最多三条', async t => {
  const dir = createTempDir('lagent-office-review-stale-');
  t.after(() => removeTempDir(dir));
  const writes = [];
  watchOfficeDelivery({
    ticket: { id: 'gone' }, project: { path: dir, workspaceProfile: 'office' },
    readTicket: () => null, writeTicket: value => writes.push(value), review: summary => ({ summary })
  });
  await wait();
  assert.equal(writes.length, 0);
  assert.deepEqual(officeReviewReasons({ deliverables: [{ status: 'needs_review', name: 'a.pptx', reasons: ['r1', 'r2', 'r3', 'r4'] }] }), ['r1', 'r2', 'r3']);
});
