import assert from 'node:assert/strict';
import test from 'node:test';
import { composerDraftKey, mobileDraftKey, setDraftEntry } from './composer-draft.ts';

test('草稿分桶：已有会话优先于工单/项目对话，新建对话独立成桶', () => {
  assert.equal(composerDraftKey({}), 'new');
  assert.equal(composerDraftKey({ activeConversationId: 'c1' }), 'conv:c1');
  assert.equal(composerDraftKey({ activeConversationId: 'c1', activeTicketId: 't1' }), 'conv:c1');
  assert.equal(composerDraftKey({ activeTicketId: 't1', projectChatId: 'p1' }), 'ticket:t1');
  assert.equal(composerDraftKey({ projectChatId: 'p1' }), 'chat:p1');
  assert.equal(composerDraftKey({ activeGroupId: 'g1', activeConversationId: 'c1' }), 'group:g1');
});

test('草稿分桶：切换会话不会覆盖其他会话的草稿，手机端新会话按工作区区分', () => {
  let drafts = {};
  drafts = setDraftEntry(drafts, composerDraftKey({ activeConversationId: 'a' }), '给 A 的字');
  drafts = setDraftEntry(drafts, composerDraftKey({ activeConversationId: 'b' }), '给 B 的字');
  assert.equal(drafts['conv:a'], '给 A 的字');
  assert.equal(drafts['conv:b'], '给 B 的字');
  drafts = setDraftEntry(drafts, 'conv:a', '');
  assert.equal(drafts['conv:a'], undefined);
  assert.equal(drafts['conv:b'], '给 B 的字');
  assert.equal(mobileDraftKey('', 'proj-1'), 'new:proj-1');
  assert.equal(mobileDraftKey('', 'proj-2'), 'new:proj-2');
  assert.equal(mobileDraftKey('c1', 'proj-1'), 'conv:c1');
});
