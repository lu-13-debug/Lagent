import test from 'node:test';
import assert from 'node:assert/strict';

const model = await import('./sessions-model.ts');

const messages = [
  { role: 'user', kind: 'text', text: '你好' },
  { role: 'assistant', kind: 'thinking', text: '想想' },
  { role: 'tool', kind: 'tool', text: 'ls', toolName: 'Bash' },
  { role: 'tool', kind: 'result', text: 'a.txt', toolName: 'Bash' },
  { role: 'assistant', kind: 'text', text: '完成' },
  { role: 'tool', kind: 'tool', text: 'read', toolName: 'Read' }
];

test('连续工具/思考合并为一组，文字消息保持独立', () => {
  const blocks = model.groupMessages(messages);
  assert.deepEqual(blocks.map(block => block.type), ['message', 'tools', 'message', 'tools']);
  assert.equal(blocks[1].items.length, 3);
  assert.equal(blocks[3].items.length, 1);
  assert.match(model.toolGroupLabel(blocks[1].items), /工具调用 · Bash/);
});

test('只看对话只保留用户与助手文本', () => {
  const filtered = model.filterMessages(messages, { conversationOnly: true });
  assert.deepEqual(filtered.map(item => item.text), ['你好', '完成']);
  assert.deepEqual(model.messageCounts(messages), { total: 6, tools: 4, user: 1, assistant: 1 });
  assert.match(model.sessionInsight({ messages, total: 50, truncated: true }), /共 6 条 · 工具 4 次 · 已截断显示最近 6 条（总计 50 条）/);
  assert.match(model.sessionInsight({ messages, total: 6, conversationOnly: true }), /共 2 条 · 仅看对话/);
});

test('Agent 与项目筛选项去重排序，本地项目过滤', () => {
  const sessions = [
    { id: 's1', agentId: 'codex', agentName: 'Codex', projectName: 'b', status: 'running', archived: false },
    { id: 's2', agentId: 'claude-code', agentName: 'Claude Code', projectName: 'a', status: 'idle', archived: true },
    { id: 's3', agentId: 'codex', agentName: 'Codex', projectName: 'a', status: 'ended' }
  ];
  assert.deepEqual(model.agentOptions(sessions).map(item => item.id), ['claude-code', 'codex']);
  assert.deepEqual(model.projectOptions(sessions), ['a', 'b']);
  assert.deepEqual(model.filterSessionsLocal(sessions, { projectName: 'a' }).map(item => item.id), ['s2', 's3']);
  assert.deepEqual(model.filterSessionsLocal(sessions, { onlyArchived: true }).map(item => item.id), ['s2']);
});
