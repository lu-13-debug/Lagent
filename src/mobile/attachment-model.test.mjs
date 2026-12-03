import assert from 'node:assert/strict';
import test from 'node:test';
import { MOBILE_ATTACHMENT_MAX, attachmentsMatchProject, moveAttachment } from './attachment-model.ts';

const item = (key, projectId = 'p1') => ({ key, projectId });

test('手机附件：上限 9 个，跨工作文件夹不能混用', () => {
  assert.equal(MOBILE_ATTACHMENT_MAX, 9);
  assert.equal(attachmentsMatchProject([], 'p1'), true);
  assert.equal(attachmentsMatchProject([item('a'), item('b')], 'p1'), true);
  assert.equal(attachmentsMatchProject([item('a'), item('b', 'p2')], 'p1'), false);
  assert.equal(attachmentsMatchProject([item('a', '')], ''), true);
});

test('手机附件：9 宫格排序只交换相邻项，越界与未知 key 不变', () => {
  const items = [item('a'), item('b'), item('c')];
  assert.deepEqual(moveAttachment(items, 'b', -1).map(row => row.key), ['b', 'a', 'c']);
  assert.deepEqual(moveAttachment(items, 'b', 1).map(row => row.key), ['a', 'c', 'b']);
  assert.equal(moveAttachment(items, 'c', 1), items);
  assert.equal(moveAttachment(items, 'a', -1), items);
  assert.equal(moveAttachment(items, 'missing', 1), items);
  assert.deepEqual(moveAttachment([], 'a', 1), []);
  assert.deepEqual(items.map(row => row.key), ['a', 'b', 'c'], '原数组不被修改');
});
