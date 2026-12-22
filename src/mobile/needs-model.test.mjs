import test from 'node:test';
import assert from 'node:assert/strict';

const model = await import('./needs-model.ts');

test('审批中心与工单 attention 合并且按 ticket 去重', () => {
  const approvals = [
    { id: 'a1', ticketId: 't1', kind: 'command', title: '运行命令', summary: 'npm test', options: ['allow_once', 'deny'], risk: 'high', status: 'pending', createdAt: '2026-12-21T10:00:00Z' },
    { id: 'a0', ticketId: 't0', kind: 'write', title: '写入文件', summary: 'x', options: ['allow_once', 'deny'], risk: 'low', status: 'resolved', decision: 'deny', resolvedAt: '2026-12-20T10:00:00Z' }
  ];
  const attention = [
    { ticketId: 't1', title: '重复', question: '不应出现' },
    { ticketId: 't2', title: '任务确认', question: '继续吗？', options: [{ action: 'approve', label: '批准' }, { action: 'reject', label: '拒绝' }] }
  ];
  const merged = model.mergeNeeds(approvals, attention);
  assert.equal(merged.pending.length, 2);
  assert.equal(merged.count, 2);
  assert.deepEqual(merged.pending.map(item => item.key).sort(), ['approval:a1', 'ticket:t2']);
  assert.deepEqual(merged.pending.find(item => item.key === 'approval:a1').options.map(option => option.label), ['允许一次', '拒绝']);
  assert.equal(merged.pending.find(item => item.key === 'approval:a1').risk, 'high');
  assert.equal(merged.processed.length, 1);
  assert.equal(model.decisionTone(merged.processed[0].decision), 'deny');
  assert.equal(model.decisionLabel('allow_once'), '已允许');
});

test('审批中心不可用时回退到 ticket attention', () => {
  const merged = model.mergeNeeds(null, [{ ticketId: 't1', question: '确认？' }]);
  assert.equal(merged.approvalEnabled, false);
  assert.equal(merged.pending.length, 1);
  assert.equal(merged.pending[0].kind, 'ticket');
  assert.equal(model.isApprovalsUnavailable({ status: 404, message: '审批中心未启用' }), true);
  assert.equal(model.isApprovalsUnavailable({ status: 500, message: 'boom' }), false);
});

test('主次按钮与洞察文案', () => {
  const options = [{ id: 'allow_once', label: '允许一次', action: 'allow_once' }, { id: 'allow_session', label: '本会话允许', action: 'allow_session' }, { id: 'deny', label: '拒绝', action: 'deny' }];
  assert.equal(model.primaryNeedOption(options).action, 'allow_once');
  assert.equal(model.secondaryNeedOption(options).action, 'deny');
  assert.deepEqual(model.otherNeedOptions(options).map(item => item.action), ['allow_session']);
  assert.equal(model.needKindLabel('secret'), '密钥');
  assert.equal(model.needRiskLabel('medium'), '中');
  assert.equal(model.needsInsight([{}], [{}, {}]).includes('1 项待处理'), true);
});
