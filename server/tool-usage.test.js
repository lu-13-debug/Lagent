import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.js';
import { createToolUsage } from './work/tool-usage.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fixture(t, options = {}) {
  const dir = createTempDir('lagent-tool-usage-');
  const store = new Store(dir);
  t.after(() => { store.close(); removeTempDir(dir); });
  const usage = createToolUsage({
    store,
    env: options.env || { LAGENT_DECISION_LOG: '1' },
    ownerId: options.ownerId || 'local',
    now: options.now,
    retentionDays: options.retentionDays
  });
  return { dir, store, usage };
}

test('D2-1 工具统计：按天聚合调用次数与成功/失败，失败也记录', t => {
  const now = () => '2026-12-15T10:00:00.000Z';
  const { usage } = fixture(t, { now });
  const changed = usage.recordTask({
    activity: [
      { kind: 'tool', tool: 'read_file', at: '2026-12-15T01:00:00.000Z' },
      { kind: 'observation', tool: 'read_file', ok: true, at: '2026-12-15T01:00:01.000Z' },
      { kind: 'tool', tool: 'read_file', at: '2026-12-15T02:00:00.000Z' },
      { kind: 'observation', tool: 'read_file', ok: true, at: '2026-12-15T02:00:01.000Z' },
      { kind: 'tool', tool: 'write_file', at: '2026-12-15T03:00:00.000Z' },
      { kind: 'error', tool: 'write_file', ok: false, at: '2026-12-15T03:00:01.000Z' },
      { kind: 'error', tool: 'write_file', ok: false, at: '2026-12-16T03:00:01.000Z' }
    ]
  }, { projectId: 'p1' });
  assert.equal(changed.length, 3, 'read_file 当天一条、write_file 两天各一条');
  const rows = usage.list({ projectId: 'p1' });
  const read = rows.find(row => row.tool === 'read_file');
  assert.equal(read.calls, 2);
  assert.equal(read.successes, 2);
  assert.equal(read.failures, 0);
  assert.equal(read.day, '2026-12-15');
  assert.equal(read.projectId, 'p1');
  const write15 = rows.find(row => row.tool === 'write_file' && row.day === '2026-12-15');
  const write16 = rows.find(row => row.tool === 'write_file' && row.day === '2026-12-16');
  assert.equal(write15.calls, 1);
  assert.equal(write15.failures, 1);
  assert.equal(write16.calls, 1);
  assert.equal(write16.failures, 1);
  assert.deepEqual(usage.counts({ projectId: 'p1' }), { read_file: 2, write_file: 2 });
  assert.deepEqual(usage.preferences({ projectId: 'p1' }).preferred, ['read_file', 'write_file']);
});

test('D2-1 工具统计：不保存工具参数、命令文本、文件内容或提示词全文', t => {
  const { store, usage } = fixture(t);
  const secretArgs = { token: 'sk_live_SECRET', content: 'DO-NOT-STORE-CONTENT', prompt: 'END-OF-PROMPT-MARKER' };
  usage.recordActivity([
    {
      kind: 'tool',
      tool: 'write_file',
      text: 'write_file path=secret.txt content=DO-NOT-STORE-CONTENT',
      detail: JSON.stringify(secretArgs),
      args: secretArgs,
      input: secretArgs,
      at: '2026-12-15T00:00:00.000Z'
    },
    {
      kind: 'observation',
      tool: 'write_file',
      ok: true,
      text: 'START-OF-PROMPT-MARKER full prompt text',
      detail: 'file content DO-NOT-STORE-CONTENT',
      at: '2026-12-15T00:00:01.000Z'
    }
  ], { projectId: 'p1' });
  const rows = store.list('tool-usage');
  assert.equal(rows.length, 1);
  const serialized = JSON.stringify(rows);
  for (const forbidden of ['sk_live_SECRET', 'DO-NOT-STORE-CONTENT', 'END-OF-PROMPT-MARKER', 'START-OF-PROMPT-MARKER', 'path=secret.txt', 'args', 'detail', 'prompt']) {
    assert.equal(serialized.includes(forbidden), false, `不能持久化 ${forbidden}`);
  }
  assert.equal(rows[0].tool, 'write_file');
  assert.equal(rows[0].calls, 1);
  assert.equal(usage.list().length, 1);
});

test('D2-1 工具统计：默认关闭；跨 owner 不可见；保留期清理', t => {
  const off = fixture(t, { env: {} });
  assert.equal(off.usage.enabled, false);
  off.usage.recordActivity([{ kind: 'observation', tool: 'read_file', ok: true }], { projectId: 'p1' });
  assert.deepEqual(off.usage.list(), []);
  assert.deepEqual(off.usage.counts(), {});
  assert.deepEqual(off.usage.preferences(), { preferred: [], usage: {} });
  assert.equal(off.store.list('tool-usage').length, 0);

  const { store, usage } = fixture(t, { ownerId: 'alice' });
  usage.recordActivity([{ kind: 'observation', tool: 'read_file', ok: true, at: '2026-12-01T00:00:00.000Z' }], { projectId: 'p1' });
  const bob = createToolUsage({ store, env: { LAGENT_DECISION_LOG: '1' }, ownerId: 'bob' });
  assert.equal(bob.list().length, 0, 'bob 看不到 alice 的统计');
  assert.deepEqual(bob.counts(), {});
  assert.deepEqual(bob.preferences(), { preferred: [], usage: {} });
  assert.throws(() => usage.recordActivity([{ kind: 'observation', tool: 'x', ok: true }], { ownerId: 'bob' }), /其他账号|owner/i, '不允许写入其他 owner');
  bob.recordActivity([{ kind: 'observation', tool: 'write_file', ok: true, at: '2026-12-01T00:00:00.000Z' }], { projectId: 'p1' });
  assert.deepEqual(usage.list().map(row => row.tool), ['read_file']);
  assert.deepEqual(bob.list().map(row => row.tool), ['write_file']);

  let clock = '2026-01-01T00:00:00.000Z';
  const dir = createTempDir('lagent-tool-usage-retention-');
  const retentionStore = new Store(dir);
  t.after(() => { retentionStore.close(); removeTempDir(dir); });
  const retention = createToolUsage({ store: retentionStore, env: { LAGENT_DECISION_LOG: '1' }, now: () => clock, retentionDays: 90 });
  retention.recordActivity([{ kind: 'observation', tool: 'read_file', ok: true, at: clock }], { projectId: 'p1' });
  clock = '2026-06-01T00:00:00.000Z';
  retention.recordActivity([{ kind: 'observation', tool: 'write_file', ok: true, at: clock }], { projectId: 'p1' });
  assert.equal(retention.cleanup(), 1);
  assert.deepEqual(retention.list().map(row => row.tool), ['write_file']);
  const keepAll = createToolUsage({ store: retentionStore, env: { LAGENT_DECISION_LOG: '1' }, now: () => clock, retentionDays: 0 });
  assert.equal(keepAll.cleanup(), 0, '保留期 0 不清理');
  assert.equal(keepAll.list().length, 1);
});
