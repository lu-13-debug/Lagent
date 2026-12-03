import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_FILES, formatAttachmentSize, newAttachmentTaskId,
  uploadAttachment, validateAttachmentFile
} from './attachments.ts';

test('附件：任务标识可用于服务端目录名，每次草稿独立', () => {
  const first = newAttachmentTaskId();
  const second = newAttachmentTaskId();
  assert.match(first, /^draft-[A-Za-z0-9-]{8,40}$/);
  assert.notEqual(first, second);
  assert.equal(ATTACHMENT_MAX_FILES, 30);
});

test('附件：空文件与超过 100MB 的单个文件在前端就拒绝', () => {
  assert.equal(validateAttachmentFile(new File(['hello'], 'a.txt', { type: 'text/plain' })), null);
  assert.equal(validateAttachmentFile(new File([], 'empty.txt')), '「empty.txt」是空文件，没有可上传的内容。');
  assert.equal(validateAttachmentFile(new File(['x'], '')), '文件没有名字，无法上传。');
  const oversized = { name: '大文件.bin', size: ATTACHMENT_MAX_BYTES + 1 };
  assert.match(validateAttachmentFile(oversized) || '', /单个文件不能超过 100 MB/);
});

test('附件：大小文案按 KB/MB 取整，上传前取消给出明确错误', async () => {
  assert.equal(formatAttachmentSize(0), '0 KB');
  assert.equal(formatAttachmentSize(900), '1 KB');
  assert.equal(formatAttachmentSize(1536 * 1024), '1.5 MB');
  assert.equal(formatAttachmentSize(1024 * 1024 * 100), '100.0 MB');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    uploadAttachment({ file: new File(['x'], 'a.txt', { type: 'text/plain' }), taskId: 'draft-a', source: 'picker', signal: controller.signal }),
    error => error.code === 'ATTACHMENT_ABORTED' && /上传已取消/.test(error.message)
  );
});
