import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import JSZip from 'jszip';
import sharp from 'sharp';
import { createAttachmentService, sanitizeAttachmentName, sanitizeTaskId } from './work/attachments.js';
import { registerAttachmentRoutes } from './work/attachment-routes.js';
import { createWorkTelemetry } from './work/telemetry.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fixture(t, { limits, projectPath, prepare } = {}) {
  const root = createTempDir('lagent-attachments-');
  const project = { id: 'p1', name: '演示项目', path: projectPath || path.join(root, 'project'), remote: false };
  mkdirSync(project.path, { recursive: true });
  const other = { id: 'p2', name: '另一个项目', path: path.join(root, 'other'), remote: false };
  mkdirSync(other.path, { recursive: true });
  const projects = { p1: project, p2: other };
  const attachments = createAttachmentService({
    dataDir: path.join(root, 'data'),
    projectOf: id => projects[id] || null,
    now: () => '2026-12-04T00:00:00.000Z',
    limits,
    ...(prepare ? { prepare } : {})
  });
  t.after(() => removeTempDir(root));
  return { root, project, other, attachments };
}

const text = value => Buffer.from(value, 'utf8');

test('文件名只保留 basename，任务标识拒绝越界字符', () => {
  assert.equal(sanitizeAttachmentName('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeAttachmentName('C:\\temp\\..\\报告.csv'), '报告.csv');
  assert.equal(sanitizeAttachmentName('a<b>c.txt'), 'a_b_c.txt');
  assert.equal(sanitizeAttachmentName('  季度 报告 .xlsx '), '季度 报告 .xlsx');
  assert.throws(() => sanitizeAttachmentName('..'), { status: 400, code: 'ATTACHMENT_NAME_INVALID' });
  assert.equal(sanitizeTaskId('draft-abc_1'), 'draft-abc_1');
  assert.throws(() => sanitizeTaskId('../x'), { code: 'ATTACHMENT_TASK_INVALID' });
  assert.throws(() => sanitizeTaskId(''), { code: 'ATTACHMENT_TASK_INVALID' });
});

test('文本附件：同名序号、同内容去重、预览只取前 200 行', async t => {
  const { attachments } = fixture(t);
  const first = await attachments.add({ projectId: 'p1', taskId: 'draft-1', name: '记录.txt', mime: 'text/plain', buffer: text('第一行\n第二行') });
  assert.equal(first.attachment.name, '记录.txt');
  assert.equal(first.attachment.kind, 'text');
  assert.match(first.attachment.storedPath, /^\.lagent\/attachments\/draft-1\/[0-9a-f]{64}\.txt$/);
  assert.equal(first.attachment.textPreview, '第一行\n第二行');

  const duplicate = await attachments.add({ projectId: 'p1', taskId: 'draft-1', name: '记录.txt', mime: 'text/plain', buffer: text('第一行\n第二行') });
  assert.equal(duplicate.deduped, true);
  assert.equal(duplicate.attachment.id, first.attachment.id);

  const renamed = await attachments.add({ projectId: 'p1', taskId: 'draft-1', name: '记录.txt', mime: 'text/plain', buffer: text('不同内容') });
  assert.equal(renamed.attachment.name, '记录 (2).txt');
  assert.notEqual(renamed.attachment.sha256, first.attachment.sha256);

  const shared = await attachments.add({ projectId: 'p1', taskId: 'draft-1', name: '副本.txt', mime: 'text/plain', buffer: text('第一行\n第二行') });
  assert.equal(shared.attachment.sha256, first.attachment.sha256, '同内容不同名共享 blob');

  const long = Array.from({ length: 260 }, (_, index) => `第 ${index + 1} 行`).join('\n');
  const big = await attachments.add({ projectId: 'p1', taskId: 'draft-2', name: '长文本.log', mime: 'text/plain', buffer: text(long) });
  assert.equal(big.attachment.textPreview.split('\n').length, 200);
});

test('扩展名与 MIME 双校验：改名的图片、伪装成文本的二进制都拒绝', async t => {
  const { attachments } = fixture(t);
  await assert.rejects(
    attachments.add({ projectId: 'p1', taskId: 't', name: '图.png', mime: 'image/png', buffer: text('这不是图片') }),
    error => error.status === 415 && error.code === 'ATTACHMENT_TYPE_MISMATCH'
  );
  await assert.rejects(
    attachments.add({ projectId: 'p1', taskId: 't', name: '说明.txt', mime: 'image/png', buffer: text('纯文本') }),
    error => error.status === 415 && error.code === 'ATTACHMENT_TYPE_MISMATCH'
  );
  await assert.rejects(
    attachments.add({ projectId: 'p1', taskId: 't', name: '文档.pdf', mime: 'application/pdf', buffer: text('不是 PDF') }),
    error => error.code === 'ATTACHMENT_TYPE_MISMATCH'
  );
  const ok = await attachments.add({ projectId: 'p1', taskId: 't', name: '说明.md', mime: 'text/markdown', buffer: text('# 标题') });
  assert.equal(ok.attachment.kind, 'text');
});

test('可执行文件必须二次确认，确认后只作为资料保存', async t => {
  const { attachments } = fixture(t);
  await assert.rejects(
    attachments.add({ projectId: 'p1', taskId: 't', name: 'install.exe', mime: 'application/octet-stream', buffer: Buffer.from('MZ') }),
    error => error.status === 409 && error.code === 'ATTACHMENT_EXECUTABLE_CONFIRM'
  );
  const confirmed = await attachments.add({ projectId: 'p1', taskId: 't', name: 'install.exe', mime: 'application/octet-stream', buffer: Buffer.from('MZ'), confirmExecutable: true });
  assert.equal(confirmed.attachment.executable, true);
  assert.equal(confirmed.attachment.state, 'ready');
  assert.equal(confirmed.attachment.textPreview, undefined, '可执行文件不把内容塞进提示词');

  const shell = await attachments.add({ projectId: 'p1', taskId: 't', name: 'setup.sh', mime: 'text/x-shellscript', buffer: text('rm -rf /'), confirmExecutable: true });
  assert.equal(shell.attachment.executable, true);
  assert.equal(shell.attachment.kind, 'text');
});

test('单文件与任务配额按上限拒绝，并给出可读提示', async t => {
  const { attachments } = fixture(t, { limits: { maxFileBytes: 8, maxTaskBytes: 12, maxPerTask: 3 } });
  await assert.rejects(
    attachments.add({ projectId: 'p1', taskId: 't', name: 'a.txt', mime: 'text/plain', buffer: text('123456789') }),
    error => error.status === 413 && error.code === 'ATTACHMENT_TOO_LARGE'
  );
  await attachments.add({ projectId: 'p1', taskId: 't', name: 'a.txt', mime: 'text/plain', buffer: text('12345678') });
  await assert.rejects(
    attachments.add({ projectId: 'p1', taskId: 't', name: 'b.txt', mime: 'text/plain', buffer: text('12345') }),
    error => error.status === 413 && error.code === 'ATTACHMENT_QUOTA_EXCEEDED' && /附件总额/.test(error.message)
  );
  const fits = await attachments.add({ projectId: 'p1', taskId: 't', name: 'b.txt', mime: 'text/plain', buffer: text('123') });
  assert.equal(fits.attachment.size, 3);
});

test('图片管道生成 webp 预览与缩略图，尺寸按 EXIF 方向修正', async t => {
  const { attachments, project } = fixture(t);
  const png = await sharp({ create: { width: 32, height: 20, channels: 3, background: { r: 220, g: 80, b: 40 } } }).png().toBuffer();
  const result = await attachments.add({ projectId: 'p1', taskId: 'img', name: '截图.png', mime: 'image/png', buffer: png, source: 'paste' });
  const row = result.attachment;
  assert.equal(row.kind, 'image');
  assert.equal(row.width, 32);
  assert.equal(row.height, 20);
  assert.equal(row.source, 'paste');
  assert.match(row.previewPath, /\.preview\.webp$/);
  assert.match(row.thumbPath, /\.thumb\.webp$/);
  const preview = readFileSync(path.join(project.path, row.previewPath));
  assert.equal(preview.subarray(8, 12).toString('latin1'), 'WEBP');
});

test('AVIF 转码为 webp，预览不带 EXIF/GPS，原图保留', async t => {
  const { attachments, project } = fixture(t);
  const avif = await sharp({ create: { width: 24, height: 16, channels: 3, background: { r: 10, g: 20, b: 30 } } }).avif().toBuffer();
  const converted = await attachments.add({ projectId: 'p1', taskId: 'media', name: '照片.avif', mime: 'image/avif', buffer: avif });
  const webp = readFileSync(path.join(project.path, converted.attachment.previewPath));
  assert.equal(webp.subarray(8, 12).toString('latin1'), 'WEBP');
  assert.equal(converted.attachment.width, 24);

  const jpeg = await sharp({ create: { width: 20, height: 20, channels: 3, background: { r: 1, g: 2, b: 3 } } })
    .jpeg().withMetadata({ exif: { IFD0: { Copyright: 'LAGENT-EXIF' } } }).toBuffer();
  assert.equal(jpeg.includes(Buffer.from('LAGENT-EXIF')), true, '测试图片确实带 EXIF');
  const photo = await attachments.add({ projectId: 'p1', taskId: 'media', name: '带定位.jpg', mime: 'image/jpeg', buffer: jpeg });
  const preview = readFileSync(path.join(project.path, photo.attachment.previewPath));
  assert.equal(preview.includes(Buffer.from('LAGENT-EXIF')), false, '预览不能带原图 EXIF');
  assert.equal((await sharp(preview).metadata()).exif, undefined);
  assert.ok(existsSync(path.join(project.path, photo.attachment.storedPath)), '原图保留');
});

test('压缩包只列目录，不解压', async t => {
  const { attachments } = fixture(t);
  const zip = new JSZip();
  zip.file('a.txt', 'hello');
  zip.folder('docs').file('b.md', '# b');
  const buffer = await zip.generateAsync({ type: 'nodebuffer' });
  const result = await attachments.add({ projectId: 'p1', taskId: 'z', name: '资料.zip', mime: 'application/zip', buffer });
  assert.equal(result.attachment.kind, 'archive');
  assert.deepEqual(result.attachment.entries.map(entry => entry.name).sort(), ['a.txt', 'docs/', 'docs/b.md']);
  assert.ok(result.attachment.entries.every(entry => !entry.name.includes('..')));
});

test('项目附件落在 .lagent/attachments，且不会出现在 git status', async t => {
  const { attachments, project, root } = fixture(t);
  execFileSync('git', ['init', '-q', project.path]);
  writeFileSync(path.join(project.path, 'README.md'), '# demo\n');
  execFileSync('git', ['-C', project.path, 'add', 'README.md']);
  execFileSync('git', ['-C', project.path, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'init']);
  await attachments.add({ projectId: 'p1', taskId: 'task-1', name: '数据.csv', mime: 'text/csv', buffer: text('a,b\n1,2') });
  const status = execFileSync('git', ['-C', project.path, 'status', '--porcelain'], { encoding: 'utf8' });
  assert.equal(status.trim(), '', '附件与 .lagent 不能污染 git status');
  assert.match(readFileSync(path.join(project.path, '.git', 'info', 'exclude'), 'utf8'), /^\.lagent\/$/m);
  assert.ok(existsSync(path.join(project.path, '.lagent', 'attachments', 'task-1')));
  assert.ok(!existsSync(path.join(root, 'data', 'attachments', 'files', 'task-1', '数据.csv')));
});

test('删除：共享 blob 保留，最后一个引用删掉才清理文件', async t => {
  const { attachments, project } = fixture(t);
  const a = await attachments.add({ projectId: 'p1', taskId: 'd', name: 'a.txt', mime: 'text/plain', buffer: text('same-bytes') });
  const b = await attachments.add({ projectId: 'p1', taskId: 'd', name: 'b.txt', mime: 'text/plain', buffer: text('same-bytes') });
  const blob = path.join(project.path, a.attachment.storedPath);
  assert.ok(existsSync(blob));
  await attachments.remove(a.attachment.id);
  assert.ok(existsSync(blob), '还有别的附件引用同一内容');
  await attachments.remove(b.attachment.id);
  assert.ok(!existsSync(blob), '最后一个引用删除后清理 blob');
  assert.deepEqual(await attachments.list({ projectId: 'p1', taskId: 'd' }), []);
  await assert.rejects(attachments.remove(a.attachment.id), { status: 404 });
});

test('Agent 上下文只带名称、类型、路径与文本预览，可执行文件标注未运行', async t => {
  const { attachments } = fixture(t);
  const doc = await attachments.add({ projectId: 'p1', taskId: 'ctx', name: '日报.md', mime: 'text/markdown', buffer: text('# 今日\n完成 A') });
  const exe = await attachments.add({ projectId: 'p1', taskId: 'ctx', name: 'tool.exe', mime: 'application/octet-stream', buffer: Buffer.from('MZ'), confirmExecutable: true });
  const context = await attachments.contextFor([doc.attachment.id, exe.attachment.id, 'att_missing'], { projectId: 'p1' });
  assert.deepEqual(context.ids, [doc.attachment.id, exe.attachment.id]);
  assert.match(context.block, /用户附加了 2 个文件/);
  assert.match(context.block, /日报\.md/);
  assert.match(context.block, /完成 A/);
  assert.match(context.block, /可执行文件，未运行/);
  const other = await attachments.contextFor([doc.attachment.id], { projectId: 'p2' });
  assert.equal(other.block, '', '不能跨项目引用附件');
});

test('上传/列表/Range/预览/删除路由走真实 HTTP', async t => {
  const { attachments } = fixture(t);
  const events = [];
  const telemetry = createWorkTelemetry();
  const app = express();
  app.use(express.json());
  registerAttachmentRoutes(app, { attachments, publish: event => events.push(event.type), telemetry });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 1, g: 2, b: 3 } } }).png().toBuffer();

  const upload = await fetch(`${base}/api/work/attachments`, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      'x-attachment-task': 'route-1',
      'x-attachment-project': 'p1',
      'x-attachment-name': encodeURIComponent('截图 1.png'),
      'x-attachment-mime': 'image/png',
      'x-attachment-source': 'drag'
    },
    body: png
  });
  assert.equal(upload.status, 201, await upload.clone().text());
  const { attachment } = await upload.json();
  assert.equal(attachment.name, '截图 1.png');
  assert.equal(attachment.source, 'drag');
  assert.deepEqual(events, ['attachment.added']);

  const list = await (await fetch(`${base}/api/work/attachments?projectId=p1&taskId=route-1`)).json();
  assert.equal(list.attachments.length, 1);

  const range = await fetch(`${base}/api/work/attachments/${attachment.id}/content`, { headers: { range: 'bytes=0-7' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), `bytes 0-7/${png.length}`);
  const bytes = Buffer.from(await range.arrayBuffer());
  assert.equal(bytes.length, 8);

  const preview = await fetch(`${base}/api/work/attachments/${attachment.id}/preview?thumb=1`);
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('content-type'), 'image/webp');
  assert.match(preview.headers.get('content-disposition'), /^inline/);

  const badRange = await fetch(`${base}/api/work/attachments/${attachment.id}/content`, { headers: { range: 'bytes=9999-' } });
  assert.equal(badRange.status, 416);

  const missingTask = await fetch(`${base}/api/work/attachments`);
  assert.equal(missingTask.status, 400);

  const removed = await fetch(`${base}/api/work/attachments/${attachment.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  assert.deepEqual(events, ['attachment.added', 'attachment.removed']);
  assert.equal((await fetch(`${base}/api/work/attachments/${attachment.id}/content`)).status, 404);

  // 聚合遥测：只记动作与结果，不出现附件 id / 名称。
  const snapshot = telemetry.snapshot();
  assert.equal(snapshot.attachments['upload:ok'], 1);
  assert.equal(snapshot.attachments['content:ok'], 1);
  assert.equal(snapshot.attachments['preview:ok'], 1);
  assert.equal(snapshot.attachments['remove:ok'], 1);
  assert.equal(snapshot.attachments['content:fail:ATTACHMENT_NOT_FOUND'], 1);
  assert.equal(JSON.stringify(snapshot).includes(attachment.id), false);
});

test('HTML 附件只作为下载，不以内联页面返回', async t => {
  const { attachments } = fixture(t);
  const app = express();
  registerAttachmentRoutes(app, { attachments });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const upload = await fetch(`${base}/api/work/attachments`, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      'x-attachment-task': 'html-1',
      'x-attachment-project': 'p1',
      'x-attachment-name': 'page.html',
      'x-attachment-mime': 'text/html'
    },
    body: Buffer.from('<script>alert(1)</script>')
  });
  const { attachment } = await upload.json();
  const content = await fetch(`${base}/api/work/attachments/${attachment.id}/content`);
  assert.match(content.headers.get('content-disposition'), /^attachment/);
  assert.match(content.headers.get('content-security-policy') || '', /sandbox/);
  assert.equal(content.headers.get('x-content-type-options'), 'nosniff');
});

test('上传取消：处理中被中止不留 blob、预览或索引记录', async t => {
  let controller;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z4z8AAAAASUVORK5CYII=', 'base64');
  const { attachments, project } = fixture(t, {
    prepare: async () => {
      controller.abort();
      await new Promise(resolve => setTimeout(resolve, 20));
      return { width: 1, height: 1, mime: 'image/webp', preview: Buffer.from('preview'), thumbnail: Buffer.from('thumb') };
    }
  });
  controller = new AbortController();
  await assert.rejects(
    attachments.add({ projectId: 'p1', taskId: 'cancel-1', name: '取消.png', mime: 'image/png', buffer: png, signal: controller.signal }),
    error => error.code === 'ATTACHMENT_ABORTED'
  );
  assert.equal((await attachments.list({ projectId: 'p1', taskId: 'cancel-1' })).length, 0);
  const dir = path.join(project.path, '.lagent', 'attachments', 'cancel-1');
  assert.equal(existsSync(dir) ? readdirSync(dir).length : 0, 0);
});

test('上传取消：已中止的信号在写入前直接拒绝', async t => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z4z8AAAAASUVORK5CYII=', 'base64');
  const { attachments } = fixture(t);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    attachments.add({ projectId: 'p1', taskId: 'cancel-2', name: '取消.png', mime: 'image/png', buffer: png, signal: controller.signal }),
    error => error.code === 'ATTACHMENT_ABORTED'
  );
  assert.equal((await attachments.list({ projectId: 'p1', taskId: 'cancel-2' })).length, 0);
});

test('上传中途断开连接：服务端不崩溃，也不留下附件', async t => {
  const { attachments, project } = fixture(t);
  const app = express();
  registerAttachmentRoutes(app, { attachments });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => server.close());
  const port = server.address().port;
  await new Promise(resolve => {
    const req = http.request({
      host: '127.0.0.1', port, path: '/api/work/attachments', method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(1024 * 1024),
        'x-attachment-task': 'abort-1',
        'x-attachment-project': 'p1',
        'x-attachment-name': encodeURIComponent('半成品.txt')
      }
    });
    req.on('error', () => resolve());
    req.write(Buffer.alloc(1024, 1));
    setTimeout(() => { req.destroy(); resolve(); }, 50);
  });
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal((await attachments.list({ projectId: 'p1', taskId: 'abort-1' })).length, 0);
  const dir = path.join(project.path, '.lagent', 'attachments', 'abort-1');
  assert.equal(existsSync(dir) ? readdirSync(dir).length : 0, 0);
});

test('图片附件以视觉输入提供给模型，而不是只给文件名', async t => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z4z8AAAAASUVORK5CYII=', 'base64');
  const { attachments } = fixture(t);
  const { attachment } = await attachments.add({ projectId: 'p1', taskId: 'photo-1', name: '截图.png', mime: 'image/png', buffer: png });
  const ctx = await attachments.contextFor([attachment.id], { projectId: 'p1' });
  assert.equal(ctx.images.length, 1);
  assert.equal(ctx.images[0].name, '截图.png');
  assert.match(ctx.images[0].mime, /^image\//);
  assert.ok(existsSync(ctx.images[0].path), '图片文件必须真实存在，供模型执行器读取');
  assert.match(ctx.block, /图像/);
});

test('索引写入失败会回滚新增与删除，清理临时文件，并在恢复后可重试', async t => {
  const root = createTempDir('lagent-attachments-index-');
  const projectPath = path.join(root, 'project');
  mkdirSync(projectPath, { recursive: true });
  const dataDir = path.join(root, 'data');
  const indexFile = path.join(dataDir, 'attachments', 'index.json');
  const projectOf = id => (id === 'p1' ? { id: 'p1', name: '演示项目', path: projectPath, remote: false } : null);
  const attachments = createAttachmentService({ dataDir, projectOf, now: () => '2026-12-19T00:00:00.000Z' });
  t.after(() => removeTempDir(root));

  mkdirSync(indexFile, { recursive: true });
  await assert.rejects(attachments.add({ projectId: 'p1', taskId: 't1', name: 'a.txt', mime: 'text/plain', buffer: text('alpha') }));
  assert.deepEqual(await attachments.list({ projectId: 'p1', taskId: 't1' }), [], '写入失败的新增不留在内存索引');
  const blobDir = path.join(projectPath, '.lagent', 'attachments', 't1');
  assert.deepEqual(existsSync(blobDir) ? readdirSync(blobDir) : [], [], '写入失败时清理本次新建的 blob');
  assert.deepEqual(readdirSync(path.dirname(indexFile)).filter(name => name.endsWith('.tmp')), [], '失败时清理临时索引文件');

  rmSync(indexFile, { recursive: true, force: true });
  const added = await attachments.add({ projectId: 'p1', taskId: 't1', name: 'b.txt', mime: 'text/plain', buffer: text('beta') });
  assert.equal(added.attachment.name, 'b.txt');
  assert.equal(existsSync(indexFile), true, '前一次失败不应让后续保存永久失效');

  const backup = readFileSync(indexFile, 'utf8');
  rmSync(indexFile, { force: true });
  mkdirSync(indexFile, { recursive: true });
  await assert.rejects(attachments.remove(added.attachment.id));
  const still = await attachments.list({ projectId: 'p1', taskId: 't1' });
  assert.equal(still.length, 1, '删除写索引失败时恢复内存记录');
  assert.equal(still[0].id, added.attachment.id);
  assert.equal(existsSync(path.join(projectPath, added.attachment.storedPath)), true, '删除写索引失败时不清理 blob');

  rmSync(indexFile, { recursive: true, force: true });
  writeFileSync(indexFile, backup);
  const reloaded = createAttachmentService({ dataDir, projectOf });
  assert.equal((await reloaded.list({ projectId: 'p1', taskId: 't1' })).length, 1, '重启后能读到成功保存的索引');
  assert.equal((await reloaded.remove(added.attachment.id)).removed, true);
  assert.equal(existsSync(path.join(projectPath, added.attachment.storedPath)), false);
  const restarted = createAttachmentService({ dataDir, projectOf });
  assert.deepEqual(await restarted.list({ projectId: 'p1', taskId: 't1' }), []);
});
