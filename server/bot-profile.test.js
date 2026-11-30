import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createBotProfileService } from './work/bot-profile.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';

function profileFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-bot-profile-'));
  const store = new Store(dir);
  const profiles = createBotProfileService(store, { now: () => '2026-11-28T08:00:00.000Z' });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { store, profiles };
}

test('身份档案：默认空、保存后版本递增且可重新读取', t => {
  const { store, profiles } = profileFixture(t);
  assert.deepEqual(profiles.get('model'), { executorId: 'model', version: 0 });

  const saved = profiles.save('model', { soul: '你是 Lagent，回答简洁。', memory: '用户偏好中文。' });
  assert.equal(saved.version, 1);
  assert.equal(saved.soul, '你是 Lagent，回答简洁。');
  assert.equal(saved.updatedAt, '2026-11-28T08:00:00.000Z');

  // 只改一个字段时保留另一个；重新实例化仍能读到。
  const updated = profiles.save('model', { memory: '用户偏好中文与短句。' });
  assert.equal(updated.version, 2);
  assert.equal(updated.soul, '你是 Lagent，回答简洁。');
  const reloaded = createBotProfileService(store);
  assert.equal(reloaded.get('model').memory, '用户偏好中文与短句。');

  const cleared = profiles.save('model', { soul: '' });
  assert.equal(cleared.soul, undefined, '空 SOUL 不返回空字符串字段');
  assert.equal(cleared.memory, '用户偏好中文与短句。');
});

test('身份档案：拒绝非文本、超长与疑似密钥', t => {
  const { profiles } = profileFixture(t);
  assert.throws(() => profiles.save('model', { soul: 42 }), error => error.code === 'BOT_PROFILE_INVALID');
  assert.throws(() => profiles.save('model', { soul: 'x'.repeat(8 * 1024 + 1) }), /超过/);
  assert.throws(() => profiles.save('model', { soul: 'token: ' + 'abcdefghijklmnop' }), /疑似包含密钥/);
  assert.throws(() => profiles.save('model', { memory: 'sk-' + 'a'.repeat(24) }), /疑似包含密钥/);
  assert.throws(() => profiles.save('model', { memory: 'ghp_' + 'b'.repeat(24) }), /疑似包含密钥/);
  assert.throws(() => profiles.save('model', { soul: '', memory: '' }), /不能同时为空/);
  assert.throws(() => profiles.get(''), /执行器 id 无效/);
});

test('身份档案：作为稳定前缀注入项目任务的提示词', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-bot-inject-'));
  const store = new Store(dir);
  let captured = '';
  const executor = {
    id: 'model', name: 'Lagent', kind: 'cli', available: true, capabilities: [],
    defaultInput: text => ({ prompt: text }),
    validateInput: input => input,
    start(_ticket, assignment, input) {
      captured = input?.executorInput?.prompt;
      return { id: assignment.id, status: 'completed', report: { summary: '完成' } };
    },
    get() { return null; }
  };
  const engine = createWorkEngine(store, createExecutorRegistry([executor]), () => {}, {
    workspace: dir,
    policy: { allowedExecutors: ['model'], requireApproval: false },
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1' }
  });
  t.after(() => { engine.close(); store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

  engine.saveBotProfile('model', { soul: 'SOUL-固定身份', memory: 'MEMORY-长期记忆' });
  const { project } = engine.importProject({ path: dir });
  const chat = engine.createProjectChat(project.id, { executorId: 'model', title: '主对话' }).chat;
  engine.command({ text: '检查项目', projectId: project.id, projectChatId: chat.id, executorId: 'model' });

  assert.match(captured, /【身份 · SOUL】\nSOUL-固定身份/);
  assert.match(captured, /【长期记忆 · MEMORY】\nMEMORY-长期记忆/);
  assert.ok(captured.indexOf('SOUL-固定身份') < captured.indexOf('检查项目'), '身份前缀应位于任务正文之前');

  // 执行器之间互不串档。
  assert.equal(engine.getBotProfile('codex').version, 0);
});
