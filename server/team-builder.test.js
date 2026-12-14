import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTeam } from './work/team-builder.js';

const agent = (id, overrides = {}) => ({
  id, name: id, kind: 'cli', health: 'available', capabilities: ['reads', 'writes', 'commands'],
  permissions: { allowed: true }, domains: ['code'], deliverables: ['patch'],
  executionLocation: 'local-node', dataBoundary: 'local-only', costTier: 2, latencyTier: 2,
  reliability: { successRate: 0.8 },
  ...overrides
});

test('自动组队：终端、浏览器这类工具不会被选成团队成员', () => {
  const team = buildTeam({
    goal: '实现接口并写发布说明',
    analysis: { domain: 'mixed', deliverable: 'docx' },
    roster: [
      agent('terminal', { kind: 'terminal', category: 'tool', capabilities: ['controlled-command', 'git', 'npm'] }),
      agent('claude-code'),
      agent('model', { kind: 'model', domains: ['code', 'office'], deliverables: ['docx'] })
    ]
  });
  assert.equal(team.downgraded, false);
  assert.ok(team.agents.every(item => item.executorId !== 'terminal'));
  assert.ok(team.agents.some(item => item.executorId === 'claude-code'));
  assert.ok(team.agents.some(item => item.executorId === 'model'));
});

test('自动组队：exclude 里的主控不会被选成实现或文档角色', () => {
  const team = buildTeam({
    goal: '实现接口并写发布说明',
    analysis: { domain: 'mixed', deliverable: 'docx' },
    exclude: ['model'],
    roster: [
      agent('claude-code'),
      agent('opencode', { domains: ['code'], deliverables: ['patch'] }),
      agent('model', { kind: 'model', domains: ['code', 'office'], deliverables: ['docx'] })
    ]
  });
  assert.equal(team.downgraded, false);
  assert.ok(team.agents.every(item => item.executorId !== 'model'));
  assert.ok(new Set(team.agents.map(item => item.executorId)).size >= 2);
});

test('自动组队：代码 + 文档任务至少产出两个互补角色', () => {
  const team = buildTeam({
    goal: '改完接口后写发布说明',
    analysis: { domain: 'mixed', deliverable: 'docx', requiredCapabilities: ['reads', 'writes'] },
    roster: [agent('claude-code'), agent('model', { domains: ['code', 'office'], deliverables: ['docx'], executionLocation: 'cloud', dataBoundary: 'cloud-ok' })]
  });
  assert.equal(team.downgraded, false);
  assert.ok(team.agents.length >= 2);
  assert.ok(new Set(team.agents.map(item => item.executorId)).size >= 2);
  assert.ok(team.agents.every(item => item.reason && item.executorId));
});

test('自动组队：只有一个执行器时降级并说明原因', () => {
  const team = buildTeam({
    goal: '改完接口后写发布说明',
    analysis: { domain: 'mixed', deliverable: 'docx' },
    roster: [agent('claude-code')]
  });
  assert.equal(team.downgraded, true);
  assert.equal(team.agents.length, 1);
  assert.match(team.message, /1 个可用执行器/);
});

test('自动组队：角色都落到同一个人时同样降级', () => {
  const team = buildTeam({
    goal: '随便做点东西',
    analysis: { domain: 'mixed', deliverable: 'docx' },
    roster: [agent('claude-code'), agent('claude-code-unavailable', { health: 'unavailable' })]
  });
  assert.equal(team.downgraded, true);
});
