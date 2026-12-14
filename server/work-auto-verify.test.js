import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { runVerify } from './work/verify.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, { timeoutMs = 8000, intervalMs = 40 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('等待自动验收超时');
    await wait(intervalMs);
  }
}

function fixture(t, { documentFails = false, documentFiles = [], refreshDocument = false, documentUsage = null, executorId = 'terminal', kind = 'tool', autoContinue = true } = {}) {
  const dir = createTempDir('lagent-auto-verify-');
  const store = new Store(dir);
  const terminal = {
    id: executorId, name: executorId === 'terminal' ? '受控终端' : executorId, kind, available: true, requiresDataset: false, capabilities: ['commands'],
    validateInput: input => input,
    start(ticket, assignment) {
      if (ticket.role === 'document') {
        if (refreshDocument) for (const file of documentFiles) {
          const absolute = join(dir, file);
          if (existsSync(absolute)) { const stamp = new Date(); utimesSync(absolute, stamp, stamp); }
        }
        if (documentFails) return { id: assignment.id, status: 'failed', error: '到达步数上限（3 步），任务没有做完' };
        return { id: assignment.id, status: 'completed', report: { summary: 'done' }, artifacts: { files: documentFiles, ...(documentUsage ? { cli: { usage: documentUsage } } : {}) } };
      }
      return { id: assignment.id, status: 'completed', report: { summary: 'done' }, artifacts: { terminal: { command: 'pwd', exitCode: 0 } } };
    },
    get() { return null; }
  };
  const engine = createWorkEngine(store, createExecutorRegistry([terminal]), () => {}, { workspace: dir, ...(autoContinue === false ? { autoContinue: false } : {}) });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  return { engine, dir, store };
}

test('工单完成后自动执行验收并通过', async t => {
  const { engine, store } = fixture(t);
  const ticket = engine.command({ text: '自动验收通过', executorId: 'terminal', executorInput: { program: 'pwd', args: [] }, verify: { command: 'npm --version' } });
  assert.equal(ticket.status, 'completed');
  const detail = await until(() => {
    const current = engine.detail(ticket.id);
    return current.ticket.acceptance ? current : null;
  });
  assert.equal(detail.ticket.acceptance.status, 'passed');
  assert.equal(detail.ticket.acceptance.passed, true);
  assert.equal(detail.ticket.status, 'completed');
  assert.match(detail.ticket.summary, /验收通过：npm --version/);
  assert.equal(detail.ticket.review.verdict, 'pass');
  assert.equal(detail.ticket.review.evidence.level, 'verified');
  assert.deepEqual(detail.ticket.review.failureModes, []);
  assert.equal(detail.reports[0].artifacts.review.evidence.level, 'verified');
  // 自动验收回写不能把批准前冻结的执行输入冲掉，否则失败后重试会丢参数。
  assert.deepEqual(store.get('work-control', ticket.id).executorInput, { program: 'pwd', args: [] });
});

test('自动验收失败时工单进入 blocked 并保留证据', async t => {
  const { engine, dir } = fixture(t);
  writeFileSync(join(dir, 'fail.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('fail', () => assert.equal(1, 2));\n", 'utf8');
  const ticket = engine.command({ text: '自动验收失败', executorId: 'terminal', executorInput: { program: 'pwd', args: [] }, verify: { command: 'node --test fail.test.mjs' } });
  const detail = await until(() => {
    const current = engine.detail(ticket.id);
    return current.ticket.acceptance ? current : null;
  });
  assert.equal(detail.ticket.acceptance.status, 'failed');
  assert.equal(detail.ticket.status, 'blocked');
  assert.match(detail.ticket.summary, /验收未通过/);
  assert.ok(detail.ticket.attention);
  assert.match(detail.reports[0].summary, /验收未通过/);
  assert.equal(detail.ticket.review.verdict, 'reject');
  assert.equal(detail.ticket.review.evidence.level, 'failed');
  assert.ok(detail.ticket.review.issues.some(issue => issue.code === 'CRITIC_VERIFY_FAILED'));
});

test('验收步骤没有命令回执时标记 unverified，不能算验收通过', async t => {
  const { engine } = fixture(t);
  const plan = engine.plan({ goal: '人工交叉验收', steps: [
    { executorId: 'terminal', text: '实现第一部分', role: 'answer' },
    { executorId: 'terminal', text: '交叉验收：另一位 Agent 的工作', role: 'verify', dependsOn: [0] }
  ], autoRun: true });
  const verifyTicket = plan.steps.find(step => step.role === 'verify');
  assert.ok(verifyTicket);
  const detail = await until(() => {
    const current = engine.detail(verifyTicket.ticketId);
    return current.ticket.acceptance ? current : null;
  });
  assert.equal(detail.ticket.acceptance.status, 'unverified');
  assert.equal(detail.ticket.acceptance.passed, null);
  assert.match(detail.ticket.summary, /未被真实运行验证/);
  assert.notEqual(detail.ticket.review?.verdict, 'pass');
});

async function writeOfficeFixtures(dir) {
  const target = join(dir, 'deliverables');
  mkdirSync(target, { recursive: true });
  const docx = new JSZip();
  docx.file('word/document.xml', '<w:document><w:body><w:p><w:r><w:t>周报</w:t></w:r></w:p></w:body></w:document>');
  writeFileSync(join(target, '周报.docx'), await docx.generateAsync({ type: 'nodebuffer' }));
  const pptx = new JSZip();
  pptx.file('ppt/slides/slide1.xml', '<p:sld><p:cSld><p:spTree><p:sp><a:t>第一页</a:t></p:sp></p:spTree></p:cSld></p:sld>');
  writeFileSync(join(target, '汇报.pptx'), await pptx.generateAsync({ type: 'nodebuffer' }));
}

async function writePlaceholderDocx(dir) {
  const target = join(dir, 'deliverables');
  mkdirSync(target, { recursive: true });
  const docx = new JSZip();
  const body = Array.from({ length: 15 }, () => '<w:p><w:r><w:t>[object Object]</w:t></w:r></w:p>').join('');
  docx.file('word/document.xml', `<w:document><w:body>${body}</w:body></w:document>`);
  writeFileSync(join(target, '周报.docx'), await docx.generateAsync({ type: 'nodebuffer' }));
}

test('本次生成的 docx 正文全是占位符时 artifacts 验收失败并阻塞', async t => {
  const { engine, dir } = fixture(t, { documentFiles: ['deliverables/周报.docx'], refreshDocument: true });
  await writeOfficeFixtures(dir);
  await writePlaceholderDocx(dir);
  const plan = engine.plan({ goal: '写周报 docx', autoRun: true, steps: [
    { executorId: 'terminal', text: '写文档', role: 'document', scope: ['deliverables/**'], officeArtifacts: ['docx'] },
    { executorId: 'terminal', text: '交叉验收文档', role: 'verify', dependsOn: [0] }
  ] });
  const document = plan.steps.find(step => step.role === 'document');
  const detail = await until(() => {
    const current = engine.detail(document.ticketId);
    return current.ticket.acceptance ? current : null;
  });
  assert.equal(detail.ticket.acceptance.status, 'failed');
  assert.equal(detail.ticket.status, 'blocked');
  assert.match(detail.ticket.summary, /验收未通过/);
  assert.ok(detail.ticket.attention);
  assert.match(detail.ticket.acceptance.output, /placeholder-text/);
});

test('deliverables 下的 PDF 和图片不算非办公文件', async t => {
  const { engine, dir } = fixture(t, { documentFiles: ['deliverables/周报.docx'], refreshDocument: true });
  await writeOfficeFixtures(dir);
  writeFileSync(join(dir, 'deliverables', '周报.pdf'), '%PDF-1.4\n');
  writeFileSync(join(dir, 'deliverables', '封面.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const plan = engine.plan({ goal: '写周报 docx', autoRun: true, steps: [
    { executorId: 'terminal', text: '写文档', role: 'document', scope: ['deliverables/**'], officeArtifacts: ['docx'] },
    { executorId: 'terminal', text: '交叉验收文档', role: 'verify', dependsOn: [0] }
  ] });
  const document = plan.steps.find(step => step.role === 'document');
  const detail = await until(() => {
    const current = engine.detail(document.ticketId);
    return current.ticket.acceptance ? current : null;
  });
  assert.equal(detail.ticket.acceptance.status, 'passed');
  assert.equal(detail.ticket.attention, undefined);
  assert.doesNotMatch(detail.ticket.summary, /非办公文件/);
});

test('本次生成的办公交付物 artifacts 验收通过，不跑 npm test', async t => {
  const { engine, dir } = fixture(t, { documentFiles: ['deliverables/周报.docx', 'deliverables/汇报.pptx'], refreshDocument: true });
  await writeOfficeFixtures(dir);
  const plan = engine.plan({ goal: '写周报 docx 和汇报 pptx', autoRun: true, steps: [
    { executorId: 'terminal', text: '写文档', role: 'document', scope: ['deliverables/**'], officeArtifacts: ['docx', 'pptx'] },
    { executorId: 'terminal', text: '交叉验收文档', role: 'verify', dependsOn: [0] }
  ] });
  const document = plan.steps.find(step => step.role === 'document');
  const detail = await until(() => {
    const current = engine.detail(document.ticketId);
    return current.ticket.acceptance ? current : null;
  });
  assert.equal(detail.ticket.acceptance.status, 'passed');
  assert.equal(detail.ticket.acceptance.passed, true);
  assert.match(detail.ticket.acceptance.command, /deliverables/);
  assert.doesNotMatch(detail.ticket.acceptance.command, /npm/);
});

test('办公交付物缺失时 artifacts 验收失败并阻塞', async t => {
  const { engine } = fixture(t);
  const plan = engine.plan({ goal: '写周报 docx 和汇报 pptx', autoRun: true, steps: [
    { executorId: 'terminal', text: '写文档', role: 'document', scope: ['deliverables/**'], officeArtifacts: ['docx', 'pptx'] },
    { executorId: 'terminal', text: '交叉验收文档', role: 'verify', dependsOn: [0] }
  ] });
  const document = plan.steps.find(step => step.role === 'document');
  const detail = await until(() => {
    const current = engine.detail(document.ticketId);
    return current.ticket.acceptance ? current : null;
  });
  assert.equal(detail.ticket.acceptance.status, 'failed');
  assert.equal(detail.ticket.acceptance.passed, false);
  assert.equal(detail.ticket.status, 'blocked');
  assert.match(detail.ticket.summary, /验收未通过/);
});

test('deliverables 里已有的旧 docx 不算本次产物', async t => {
  const { engine, dir } = fixture(t);
  await writeOfficeFixtures(dir);
  const plan = engine.plan({ goal: '写周报 docx', autoRun: true, steps: [
    { executorId: 'terminal', text: '写文档', role: 'document', scope: ['deliverables/**'], officeArtifacts: ['docx'] },
    { executorId: 'terminal', text: '交叉验收文档', role: 'verify', dependsOn: [0] }
  ] });
  const document = plan.steps.find(step => step.role === 'document');
  const detail = await until(() => {
    const current = engine.detail(document.ticketId);
    return current.ticket.acceptance ? current : null;
  });
  assert.equal(detail.ticket.acceptance.status, 'failed');
  assert.equal(detail.ticket.status, 'blocked');
});

test('文档步骤失败且没有本次产物时保持 failed，不能被旧 docx 救活', async t => {
  const { engine, dir } = fixture(t, { documentFails: true, autoContinue: false });
  await writeOfficeFixtures(dir);
  const plan = engine.plan({ goal: '写周报 docx', autoRun: true, steps: [
    { executorId: 'terminal', text: '写文档', role: 'document', scope: ['deliverables/**'], officeArtifacts: ['docx'] },
    { executorId: 'terminal', text: '交叉验收文档', role: 'verify', dependsOn: [0] }
  ] });
  const document = plan.steps.find(step => step.role === 'document');
  const detail = await until(() => {
    const current = engine.detail(document.ticketId);
    return ['failed', 'completed', 'blocked'].includes(current.ticket.status) ? current : null;
  });
  assert.equal(detail.ticket.status, 'failed');
  assert.equal(detail.ticket.acceptance, null);
});

test('本次写了 docx 再自报未完成时按 document 角色正常完成并通过 artifacts 验收', async t => {
  const { engine, dir } = fixture(t, { documentFiles: ['deliverables/周报.docx'], refreshDocument: true });
  await writeOfficeFixtures(dir);
  const plan = engine.plan({ goal: '写周报 docx', autoRun: true, steps: [
    { executorId: 'terminal', text: '写文档', role: 'document', scope: ['deliverables/**'], officeArtifacts: ['docx'] },
    { executorId: 'terminal', text: '交叉验收文档', role: 'verify', dependsOn: [0] }
  ] });
  const document = plan.steps.find(step => step.role === 'document');
  const detail = await until(() => {
    const current = engine.detail(document.ticketId);
    return current.ticket.acceptance ? current : null;
  });
  assert.equal(detail.ticket.status, 'completed');
  assert.equal(detail.ticket.acceptance.status, 'passed');
  const verify = plan.steps.find(step => step.role === 'verify');
  const downstream = await until(() => {
    const current = engine.detail(verify.ticketId);
    return ['completed', 'failed', 'blocked', 'cancelled'].includes(current.ticket.status) ? current : null;
  });
  assert.notEqual(downstream.ticket.status, 'blocked');
});

test('恢复完成的文档步骤仍记录 work-usage 和变更档案', async t => {
  const { engine, dir, store } = fixture(t, {
    executorId: 'model',
    kind: 'model',
    documentFiles: ['deliverables/周报.docx'],
    refreshDocument: true,
    documentUsage: { input_tokens: 21, output_tokens: 9 }
  });
  await writeOfficeFixtures(dir);
  const project = engine.importProject({ path: dir, name: '自动验收用量' }).project;
  const plan = engine.plan({ goal: '写周报 docx', projectId: project.id, autoRun: true, steps: [
    { executorId: 'model', text: '写文档', role: 'document', scope: ['deliverables/**'], officeArtifacts: ['docx'] },
    { executorId: 'model', text: '交叉验收文档', role: 'verify', dependsOn: [0] }
  ] });
  const document = plan.steps.find(step => step.role === 'document');
  const detail = await until(() => {
    const current = engine.detail(document.ticketId);
    return current.ticket.acceptance ? current : null;
  });
  assert.equal(detail.ticket.acceptance.status, 'passed');
  const usage = store.list('work-usage').filter(row => row.ticketId === document.ticketId);
  assert.ok(usage.length >= 1, '完成结算必须记录 work-usage');
  assert.equal(usage[0].totalTokens, 30);
  const changes = engine.projectChanges(project.id);
  assert.ok(changes.some(change => (change.files || []).some(file => file.includes('周报.docx'))), 'docx 必须进入变更档案');
});

test('文档步骤在 deliverables 下写代码文件时只写 attention，不改 completed', async t => {
  const { engine, dir } = fixture(t, { documentFiles: ['deliverables/周报.docx'], refreshDocument: true });
  await writeOfficeFixtures(dir);
  writeFileSync(join(dir, 'deliverables', 'slugify.js'), 'export const slugify = value => value;\n', 'utf8');
  const plan = engine.plan({ goal: '写周报 docx', autoRun: true, steps: [
    { executorId: 'terminal', text: '写文档', role: 'document', scope: ['deliverables/**'], officeArtifacts: ['docx'] },
    { executorId: 'terminal', text: '交叉验收文档', role: 'verify', dependsOn: [0] }
  ] });
  const document = plan.steps.find(step => step.role === 'document');
  const detail = await until(() => {
    const current = engine.detail(document.ticketId);
    return current.ticket.acceptance ? current : null;
  });
  assert.equal(detail.ticket.status, 'completed');
  assert.equal(detail.ticket.acceptance.status, 'passed');
  assert.ok(detail.ticket.attention, '非办公文件要写 attention');
  assert.match(detail.ticket.summary, /slugify\.js/);
  assert.equal(existsSync(join(dir, 'deliverables', 'slugify.js')), true, '只报告，不删除');
});

test('文档步骤因步数用尽失败且没有产物时仍会安排续跑', async t => {
  const { engine } = fixture(t, { documentFails: true });
  const plan = engine.plan({ goal: '写周报 docx', autoRun: true, steps: [
    { executorId: 'terminal', text: '写文档', role: 'document', scope: ['deliverables/**'], officeArtifacts: ['docx'] },
    { executorId: 'terminal', text: '交叉验收文档', role: 'verify', dependsOn: [0] }
  ] });
  const document = plan.steps.find(step => step.role === 'document');
  const detail = await until(() => {
    const current = engine.detail(document.ticketId);
    return current.ticket.continuations ? current : null;
  });
  assert.ok(detail.ticket.continuations >= 1, '步数用尽必须进入自动续跑');
  engine.cancelPlan(plan.id);
});

test('显式短超时仍然生效，不能被推断出的长超时掩盖', async t => {
  const dir = createTempDir('lagent-short-timeout-');
  writeFileSync(join(dir, 'slow.test.mjs'), "import test from 'node:test';\ntest('slow', async () => { await new Promise(resolve => setTimeout(resolve, 3000)); });\n", 'utf8');
  t.after(() => removeTempDir(dir));
  const acceptance = await runVerify({ verify: { command: 'node --test slow.test.mjs', timeoutMs: 1000 }, projectPath: dir });
  assert.equal(acceptance.status, 'failed');
  assert.ok(acceptance.durationMs < 10000, `超时应在 10s 内返回，实际 ${acceptance.durationMs}ms`);
});

test('autoVerify:false 时不会自动跑验收', async t => {
  const dir = createTempDir('lagent-auto-verify-off-');
  const store = new Store(dir);
  const terminal = {
    id: 'terminal', name: '受控终端', kind: 'tool', available: true, requiresDataset: false, capabilities: ['commands'],
    validateInput: input => input,
    start(ticket, assignment) {
      return { id: assignment.id, status: 'completed', report: { summary: 'done' }, artifacts: { terminal: { command: 'pwd', exitCode: 0 } } };
    },
    get() { return null; }
  };
  const engine = createWorkEngine(store, createExecutorRegistry([terminal]), () => {}, { workspace: dir, autoVerify: false });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  const ticket = engine.command({ text: '关闭自动验收', executorId: 'terminal', executorInput: { program: 'pwd', args: [] }, verify: { command: 'npm --version' } });
  await wait(600);
  assert.equal(engine.detail(ticket.id).ticket.acceptance, null);
  assert.equal(engine.detail(ticket.id).ticket.status, 'completed');
});
