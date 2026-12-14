import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.js';
import { createDecisionLog, hashTask } from './work/decision-log.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const open = t => {
  const dir = createTempDir('lagent-decision-log-');
  const store = new Store(dir);
  t.after(() => { store.close(); removeTempDir(dir); });
  return { store, dir };
};

test('决策事件：写入 100 条并按项目 / 类型查询，跨 owner 不可见', t => {
  const { store } = open(t);
  const log = createDecisionLog({ store, now: () => '2026-12-13T00:00:00.000Z' });
  for (let index = 0; index < 100; index += 1) {
    log.record({
      ownerId: index % 2 ? 'other' : 'local',
      projectId: index % 3 ? 'p1' : 'p2',
      kind: 'routing',
      task: `实现第 ${index} 个接口`,
      domain: 'code',
      deliverable: 'patch',
      risk: 'write-local',
      candidates: ['model', 'claude-code'],
      chosenExecutor: 'model',
      reasonCodes: ['domain-fit'],
      confidence: 0.8
    });
  }
  const local = log.list({ ownerId: 'local', projectId: 'p1', limit: 200 });
  assert.equal(local.length, 33);
  assert.ok(local.every(row => row.ownerId === 'local' && row.projectId === 'p1' && row.kind === 'routing'));
  assert.ok(log.list({ ownerId: 'other', projectId: 'p1', limit: 200 }).every(row => row.ownerId === 'other'));
});

test('决策事件：只存 taskHash 与脱敏短标签，不落提示词全文和密钥', t => {
  const { store } = open(t);
  const log = createDecisionLog({ store });
  const prompt = `请用 token sk_live_SECRET_123456 修好登录，完整需求：${'很长的需求描述'.repeat(40)} END-OF-PROMPT-MARKER`;
  const row = log.record({ ownerId: 'local', projectId: 'p1', kind: 'routing', task: prompt, chosenExecutor: 'model', confidence: 0.9 });
  assert.equal(row.taskHash, hashTask(prompt, 'p1'));
  assert.ok(row.taskLabel.length <= 80);
  assert.doesNotMatch(row.taskLabel, /sk_live_SECRET/);
  const serialized = JSON.stringify(store.list('decision-event'));
  assert.doesNotMatch(serialized, /sk_live_SECRET/);
  assert.doesNotMatch(serialized, /END-OF-PROMPT-MARKER/);
  assert.ok(!('task' in row));
});

test('决策事件：项目隔离与保留期清理', t => {
  let clock = '2026-01-01T00:00:00.000Z';
  const { store } = open(t);
  const log = createDecisionLog({ store, now: () => clock, retentionDays: 90 });
  const old = log.record({ ownerId: 'local', projectId: 'p1', kind: 'routing', task: '老任务', chosenExecutor: 'model' });
  clock = '2026-06-01T00:00:00.000Z';
  const fresh = log.record({ ownerId: 'local', projectId: 'p2', kind: 'routing', task: '新任务', chosenExecutor: 'model' });
  assert.equal(log.cleanup(), 1);
  assert.equal(log.get(old.id), null);
  assert.ok(log.get(fresh.id));
});

test('决策事件：非法 kind 被拒绝，迁移可重复执行', t => {
  const { store, dir } = open(t);
  const log = createDecisionLog({ store });
  assert.throws(() => log.record({ kind: 'unknown', task: 'x' }), /kind/);
  const reopened = new Store(dir);
  reopened.close();
  assert.equal(log.list({ ownerId: 'local' }).length, 0);
});
