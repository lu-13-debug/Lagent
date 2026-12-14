import test from 'node:test';
import assert from 'node:assert/strict';
import { capabilitiesOf, matches, pickExecutor, pickExecutors, reassignIndependentVerify } from './work/orchestrator/capabilities.js';

test('能力表补全本机 CLI：dsh / opencode / workbuddy 不再返回全 false', () => {
  for (const id of ['dsh', 'opencode', 'workbuddy', 'codebuddy', 'qoder', 'iflow', 'kimi']) {
    assert.equal(typeof capabilitiesOf(id).writes, 'boolean', id);
  }
  assert.equal(matches('dsh', { writes: true }), true);
  assert.equal(matches('opencode', { writes: true }), true);
  assert.equal(matches('workbuddy', { writes: true }), true);
});

test('挑人：实现 + 文档 + 验证至少落到两个不同执行器', () => {
  const available = ['claude-code', 'codex', 'model', 'dsh', 'opencode'];
  const picked = pickExecutors(available, [
    { kind: 'implement', need: { reads: true, writes: true } },
    { kind: 'summarize', need: { reads: true, summarize: true } },
    { kind: 'verify', need: { commands: true } }
  ]);
  assert.equal(picked.length, 3);
  assert.ok(new Set(picked.map(item => item.executorId)).size >= 2);
});

test('挑人：只有一个满足硬需求时允许复用并标记 only-capable', () => {
  const picked = pickExecutors(['model', 'browser'], [
    { kind: 'implement', need: { writes: true } },
    { kind: 'verify', need: { writes: true } }
  ]);
  assert.equal(picked[0].executorId, 'model');
  assert.equal(picked[1].executorId, 'model');
  assert.ok(picked[1].reasonCodes.includes('only-capable'));
});

test('写的人不验自己：验证步骤改派给另一个能跑命令的执行器', () => {
  const steps = reassignIndependentVerify([
    { kind: 'implement', executorId: 'model', need: { writes: true } },
    { kind: 'verify', executorId: 'model', need: { commands: true } }
  ], ['model', 'codex']);
  assert.equal(steps[1].executorId, 'codex');
  assert.ok(steps[1].reasonCodes.includes('independent-verify'));
});

test('只有一个执行器时无法独立验收，保留原人并留痕', () => {
  const steps = reassignIndependentVerify([
    { kind: 'implement', executorId: 'model', need: { writes: true } },
    { kind: 'verify', executorId: 'model', need: { commands: true } }
  ], ['model']);
  assert.equal(steps[1].executorId, 'model');
  assert.ok(steps[1].reasonCodes.includes('self-verify-unavailable'));
});

test('挑人：没有匹配时回退 model，不默认 claude-code', () => {
  assert.equal(pickExecutor(['model', 'terminal'], { writes: true }), 'model');
  assert.equal(pickExecutor(['claude-code', 'model'], { browser: true }), null);
});
