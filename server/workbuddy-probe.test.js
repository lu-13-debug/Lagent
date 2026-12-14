import test from 'node:test';
import assert from 'node:assert/strict';
import { probeWorkbuddy } from './work/executors/workbuddy.js';

test('调试端口可连时 WorkBuddy 才算可用', async () => {
  const result = await probeWorkbuddy({ port: 9222, connect: async () => true, processRunning: async () => false });
  assert.equal(result.available, true);
});

test('进程在但调试端口不可连时判为未就绪', async () => {
  const result = await probeWorkbuddy({ port: 9222, connect: async () => false, processRunning: async () => true });
  assert.equal(result.available, false);
  assert.match(result.reason, /9222/);
});
