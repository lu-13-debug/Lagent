import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryDreamScheduler } from './work/memory-dream-scheduler.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(overrides = {}) {
  const calls = [];
  const logs = [];
  const scheduler = createMemoryDreamScheduler({
    engine: {
      listProjects: () => [{ id: 'p1' }, { id: 'p2' }, { id: '' }]
    },
    notes: {
      enabledFor: id => id === 'p1' || id === 'p2',
      dreamOnce: (id, options) => {
        if (overrides.failOn && id === overrides.failOn) throw new Error('来源库不可用');
        calls.push({ id, trigger: options.trigger });
      }
    },
    intervalMs: overrides.intervalMs,
    runOnStart: overrides.runOnStart,
    log: entry => logs.push(entry)
  });
  return { scheduler, calls, logs };
}

test('定时 dreaming 只处理已启用记忆的项目，并标记 scheduled 触发', () => {
  const { scheduler, calls } = fixture();
  const result = scheduler.tick();
  assert.deepEqual(calls, [
    { id: 'p1', trigger: 'scheduled' },
    { id: 'p2', trigger: 'scheduled' }
  ]);
  assert.equal(result.projects, 2);
  assert.equal(result.dreams, 2);
  assert.deepEqual(result.errors, []);
});

test('单个项目核对失败不影响其它项目，并记录不含正文的错误', () => {
  const { scheduler, calls, logs } = fixture({ failOn: 'p1' });
  const result = scheduler.tick();
  assert.deepEqual(calls, [{ id: 'p2', trigger: 'scheduled' }]);
  assert.equal(result.projects, 2);
  assert.equal(result.dreams, 1);
  assert.deepEqual(result.errors, [{ projectId: 'p1', message: '来源库不可用' }]);
  assert.deepEqual(logs, [{ projectId: 'p1', error: '来源库不可用' }]);
});

test('项目列表读取失败时返回错误，不让定时器抛出', () => {
  const logs = [];
  const scheduler = createMemoryDreamScheduler({
    engine: { listProjects: () => { throw new Error('数据库忙'); } },
    notes: { enabledFor: () => true, dreamOnce: () => {} },
    intervalMs: 0,
    log: entry => logs.push(entry)
  });
  const result = scheduler.tick();
  assert.deepEqual(result.errors, [{ projectId: '', message: '数据库忙' }]);
  assert.deepEqual(logs, [{ projectId: '', error: '数据库忙' }]);
});

test('intervalMs 为正数时启动定时器，stop 后不再触发', async () => {
  const { scheduler, calls } = fixture({ intervalMs: 20 });
  assert.equal(scheduler.start(), true);
  assert.equal(scheduler.started, true);
  await delay(70);
  scheduler.stop();
  const count = calls.length;
  assert.ok(count >= 2, `应至少触发两次，实际 ${count} 次`);
  await delay(50);
  assert.equal(calls.length, count, 'stop 后不应继续触发');
});

test('runOnStart 在启动时先跑一轮；intervalMs 为 0 时不启动', async () => {
  const onStart = fixture({ intervalMs: 1000, runOnStart: true });
  assert.equal(onStart.scheduler.start(), true);
  assert.equal(onStart.calls.length, 2);
  onStart.scheduler.stop();

  const disabled = fixture({ intervalMs: 0 });
  assert.equal(disabled.scheduler.start(), false);
  assert.equal(disabled.scheduler.started, false);
});
