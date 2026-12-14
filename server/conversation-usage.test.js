import test from 'node:test';
import assert from 'node:assert/strict';

import { conversationUsage } from './work/conversation-usage.js';

const usage = (ticketId, { tokensIn = 0, tokensOut = 0, cacheRead = 0, cost = 0, model = '', recordedAt = '2026-12-12T01:00:00.000Z' } = {}) => ({
  ticketId,
  calls: 1,
  tokensIn,
  tokensOut,
  cacheReadTokens: cacheRead,
  totalTokens: tokensIn + tokensOut,
  durationMs: 1000,
  costEstimate: cost,
  model,
  recordedAt
});

const conversation = {
  id: 'conv-1',
  turns: [
    {
      id: 'turn-1', index: 0, prompt: '先拆解', mode: 'review', createdAt: '2026-12-12T00:00:00.000Z',
      runs: [
        { ticketId: 't-coord', agentId: 'model', role: 'coordination' },
        { ticketId: 't-work', agentId: 'claude-code', role: 'answer' }
      ],
      synthesisTicketId: 't-synth', synthesisAgentId: 'model'
    },
    {
      id: 'turn-2', index: 1, prompt: '只跑命令', mode: 'auto', createdAt: '2026-12-12T02:00:00.000Z',
      runs: [{ ticketId: 't-shell', agentId: 'terminal', role: 'answer' }]
    }
  ]
};

const tickets = [
  { id: 't-coord', title: '理解并拆解', status: 'completed', executor: 'model', agentId: 'model', role: 'coordination', createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T00:01:00.000Z' },
  { id: 't-work', title: '执行任务第 1 部分', status: 'completed', executor: 'claude-code', agentId: 'claude-code', role: 'answer', createdAt: '2026-12-12T00:01:00.000Z', updatedAt: '2026-12-12T00:03:00.000Z' },
  { id: 't-synth', title: '汇总', status: 'completed', executor: 'model', agentId: 'model', role: 'synthesis', createdAt: '2026-12-12T00:03:00.000Z', updatedAt: '2026-12-12T00:04:00.000Z' },
  { id: 't-shell', title: '跑一次测试', status: 'completed', executor: 'terminal', agentId: 'terminal', role: 'answer', createdAt: '2026-12-12T02:00:00.000Z', updatedAt: '2026-12-12T02:00:10.000Z' }
];

test('会话用量按轮次与任务聚合，没有回报的任务显示 0', () => {
  const report = conversationUsage({
    conversation,
    tickets,
    usageRows: [
      usage('t-coord', { tokensIn: 100, tokensOut: 20, model: 'deepseek-v4.1-flash' }),
      usage('t-work', { tokensIn: 2000, tokensOut: 300, cacheRead: 5000, cost: 0.02, model: 'claude-sonnet-5-5' }),
      usage('t-synth', { tokensIn: 400, tokensOut: 80, model: 'deepseek-v4.1-flash' }),
      // 不属于这个会话的用量必须被忽略，否则看板会把别的对话算进来。
      usage('t-other', { tokensIn: 9999, tokensOut: 9999 })
    ]
  });

  assert.equal(report.total.calls, 3);
  assert.equal(report.total.totalTokens, 2900);
  assert.equal(report.total.cacheReadTokens, 5000);
  assert.equal(report.total.costEstimate, 0.02);
  assert.equal(report.turns.length, 2);

  const first = report.turns[0];
  assert.equal(first.id, 'turn-1');
  assert.deepEqual(first.tasks.map(task => task.ticketId), ['t-coord', 't-work', 't-synth']);
  assert.equal(first.total.totalTokens, 2900);
  assert.equal(first.tasks.find(task => task.ticketId === 't-work').model, 'claude-sonnet-5-5');

  const second = report.turns[1];
  assert.deepEqual(second.tasks.map(task => task.ticketId), ['t-shell']);
  assert.equal(second.total.totalTokens, 0);
  assert.equal(second.total.calls, 0);

  assert.deepEqual(report.byAgent.map(row => row.agentId), ['claude-code', 'model', 'terminal']);
  assert.equal(report.byModel.find(row => row.model === '未标注模型').totalTokens, 0);
});

test('同一工单多次回报只汇总一次，轮次按 index 排序', () => {
  const reversed = { ...conversation, turns: [...conversation.turns].reverse() };
  const report = conversationUsage({
    conversation: reversed,
    tickets,
    usageRows: [
      usage('t-work', { tokensIn: 10, tokensOut: 5 }),
      usage('t-work', { tokensIn: 20, tokensOut: 5 })
    ]
  });
  assert.deepEqual(report.turns.map(turn => turn.id), ['turn-1', 'turn-2']);
  const task = report.turns[0].tasks.find(row => row.ticketId === 't-work');
  assert.equal(task.calls, 2);
  assert.equal(task.totalTokens, 40);
  assert.equal(report.turns[0].tasks.filter(row => row.ticketId === 't-work').length, 1);
});

test('历史工单只带 turnId 时补一条轮次，不丢用量', () => {
  const legacy = {
    id: 'conv-legacy',
    turns: [{ id: 'turn-known', index: 0, prompt: '已知轮次', runs: [] }]
  };
  const report = conversationUsage({
    conversation: legacy,
    tickets: [{ id: 't-legacy', title: '历史任务', status: 'completed', executor: 'codex', turnId: 'turn-lost', agentId: 'codex' }],
    usageRows: [usage('t-legacy', { tokensIn: 30, tokensOut: 10, model: 'gpt-codex' })]
  });
  assert.equal(report.turns.length, 2);
  assert.equal(report.turns[1].id, 'turn-lost');
  assert.equal(report.turns[1].tasks[0].totalTokens, 40);
  assert.equal(report.total.totalTokens, 40);
});
