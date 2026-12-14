import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { claudeCodeExecutor } from './work/executors/claude-code.js';
import { modelExecutor } from './work/executors/model.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function harness(t, extraEnv = {}) {
  const root = createTempDir('lagent-migrate-');
  const home = join(root, 'home');
  mkdirSync(home, { recursive: true });
  const store = new Store(join(home, 'store.sqlite'));
  const claude = claudeCodeExecutor({ store, cwd: root, binary: process.execPath, spawnImpl: () => { throw new Error('迁移测试不应该启动 CLI'); } });
  const model = modelExecutor({
    store,
    cwd: root,
    context: () => ({ settings: { provider: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }, key: 'test-key', maxTokens: 800, timeoutMs: 5000 }),
    fetchImpl: async () => { throw new Error('迁移测试不应该调用模型'); }
  });
  const engine = createWorkEngine(store, createExecutorRegistry([claude, model]), () => {}, {
    policy: { allowedExecutors: ['claude-code'] },
    managedProjectChats: true,
    env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', ...extraEnv },
    brain: { availability: () => ({ ok: true, model: 'deepseek-chat' }) },
    home
  });
  t.after(() => { engine.close(); store.close(); removeTempDir(root); });
  return { engine, store, root };
}

function seedLegacyChat(store, projectId, { status = 'completed', extra = {} } = {}) {
  const stamp = new Date().toISOString();
  const chat = {
    id: 'legacy-chat-1',
    projectId,
    executorId: 'claude-code',
    title: '旧项目对话',
    autoTitle: false,
    sessionId: 'session-legacy',
    writable: true,
    source: 'manual',
    createdAt: stamp,
    updatedAt: stamp,
    ...extra
  };
  store.put('work-project-chat', chat);
  store.put('work-ticket', {
    id: 'legacy-ticket-1',
    projectChatId: chat.id,
    executor: 'claude-code',
    title: '旧任务',
    status,
    summary: '旧结论',
    createdAt: stamp,
    updatedAt: stamp
  });
  return chat;
}

test('启动迁移把有结论的旧项目对话收成 Lagent 宿主', async t => {
  const { engine, store, root } = harness(t);
  const project = engine.importProject({ path: root, name: '旧项目' }).project;
  seedLegacyChat(store, project.id);
  engine.recover();
  const host = store.get('work-project-chat', 'legacy-chat-1');
  assert.equal(host.executorId, 'model');
  assert.equal(host.role, 'host');
  assert.ok(host.conversationId, '宿主归属一条会话');
  const hidden = store.list('work-project-chat').find(chat => chat.conversationId === host.conversationId && chat.hidden === true);
  assert.equal(hidden.executorId, 'claude-code');
  assert.equal(hidden.sessionId, 'session-legacy', 'CLI 会话跟着旧执行器迁移，续接不断');
  assert.ok(!host.sessionId, '宿主不再持有执行器 session');
  const conversation = engine.getConversation(host.conversationId).conversation;
  assert.deepEqual(conversation.participants, ['model', 'claude-code']);
});

test('运行中的旧对话不会被迁移打断', async t => {
  const { engine, store, root } = harness(t);
  const project = engine.importProject({ path: root, name: '在跑项目' }).project;
  seedLegacyChat(store, project.id, { status: 'working' });
  engine.recover();
  const chat = store.get('work-project-chat', 'legacy-chat-1');
  assert.equal(chat.executorId, 'claude-code', '等任务结束后再物化');
  assert.equal(store.list('work-project-chat').filter(item => item.hidden === true).length, 0, '不提前迁移 session');
});

test('重复启动迁移是幂等的，不会重复建隐藏执行对话', async t => {
  const { engine, store, root } = harness(t);
  const project = engine.importProject({ path: root, name: '幂等项目' }).project;
  seedLegacyChat(store, project.id);
  engine.recover();
  const first = store.get('work-project-chat', 'legacy-chat-1');
  engine.recover();
  const second = store.get('work-project-chat', 'legacy-chat-1');
  assert.equal(second.conversationId, first.conversationId);
  const hidden = store.list('work-project-chat').filter(chat => chat.hidden === true && chat.conversationId === first.conversationId);
  assert.equal(hidden.length, 1);
  assert.equal(store.list('work-conversation').length, 1);
});

test('项目会话会在工作文件夹里生成可见入口', async t => {
  const { engine, store, root } = harness(t);
  const project = engine.importProject({ path: root, name: '文件夹入口' }).project;
  const { conversation } = engine.createConversation({ title: '做一个小工具', goal: '做一个小工具', projectId: project.id, agentIds: ['model'] });
  const chats = store.list('work-project-chat').filter(chat => chat.projectId === project.id);
  assert.equal(chats.length, 1);
  assert.equal(chats[0].conversationId, conversation.id);
  assert.equal(chats[0].executorId, 'model');
  assert.equal(chats[0].role, 'host');
  const listed = engine.listProjects().find(item => item.id === project.id);
  assert.equal(listed.chats.length, 1);
  assert.equal(listed.chats[0].conversationId, conversation.id);
});

test('启动迁移复用隐藏执行对话做文件夹入口，不再新建无用对话', async t => {
  const { engine, store, root } = harness(t);
  const project = engine.importProject({ path: root, name: '旧会话' }).project;
  const stamp = new Date().toISOString();
  store.put('work-conversation', { id: 'conv-orphan', title: '旧会话', goal: '旧会话', host: 'lagent', projectId: project.id, participants: ['model'], turns: [], createdAt: stamp, updatedAt: stamp });
  store.put('work-project-chat', { id: 'hidden-model', projectId: project.id, executorId: 'model', title: '旧会话 · Lagent', hidden: true, sessionId: 'session-keep', conversationId: 'conv-orphan', createdAt: stamp, updatedAt: stamp });
  engine.recover();
  const chats = store.list('work-project-chat').filter(item => item.projectId === project.id);
  assert.equal(chats.length, 1, '复用已有的隐藏执行对话');
  assert.equal(chats[0].id, 'hidden-model');
  assert.equal(chats[0].hidden, undefined, '提成可见入口');
  assert.equal(chats[0].sessionId, 'session-keep', '执行器 session 不丢');
  assert.equal(chats[0].role, 'host');
  assert.equal(chats[0].title, '旧会话');
  assert.equal(engine.listProjects().find(item => item.id === project.id).chats.length, 1);
});

test('删除会话会收掉文件夹入口，工单引用的对话隐藏保留并解除归属', async t => {
  const { engine, store, root } = harness(t);
  const project = engine.importProject({ path: root, name: '删除入口' }).project;
  const { conversation } = engine.createConversation({ title: '待删会话', goal: '待删会话', projectId: project.id, agentIds: ['model'] });
  const stamp = new Date().toISOString();
  store.put('work-project-chat', { id: 'hidden-ref', projectId: project.id, executorId: 'model', title: '执行对话', hidden: true, sessionId: 's1', conversationId: conversation.id, createdAt: stamp, updatedAt: stamp });
  store.put('work-ticket', { id: 'ticket-ref', projectChatId: 'hidden-ref', executor: 'model', title: '任务', status: 'completed', summary: '', createdAt: stamp, updatedAt: stamp });
  engine.deleteConversation(conversation.id);
  const visible = store.list('work-project-chat').filter(chat => chat.projectId === project.id && chat.hidden !== true);
  assert.equal(visible.length, 0, '可见入口收掉');
  const kept = store.get('work-project-chat', 'hidden-ref');
  assert.ok(kept, '隐藏执行对话保留给工单详情');
  assert.equal(kept.hidden, true);
  assert.equal(kept.conversationId, undefined, '旧会话归属解除');
  assert.equal(store.get('work-ticket', 'ticket-ref').projectChatId, 'hidden-ref');
});

test('启动回填按更新时间倒序，只处理最近的 N 条会话', t => {
  const { engine, store, root } = harness(t, { LAGENT_CONVERSATION_BACKFILL_LIMIT: '2' });
  const project = engine.importProject({ path: root, name: '回填项目' }).project;
  for (let index = 0; index < 3; index += 1) {
    const stamp = `2026-12-0${index + 1}T00:00:00.000Z`;
    store.put('work-conversation', {
      id: `conv-backfill-${index}`, title: `回填 ${index}`, goal: `回填 ${index}`, projectId: project.id,
      participants: ['model'], turns: [], createdAt: stamp, updatedAt: stamp
    });
  }
  engine.recover();
  const visible = store.list('work-project-chat')
    .filter(chat => chat.projectId === project.id && chat.hidden !== true && chat.conversationId)
    .map(chat => chat.conversationId)
    .sort();
  assert.deepEqual(visible, ['conv-backfill-1', 'conv-backfill-2'], '只回填最近两条');
});

test('回填失败写 audit 并继续处理其它会话，不阻塞启动', t => {
  const { engine, store, root } = harness(t, { LAGENT_CONVERSATION_BACKFILL_LIMIT: '10' });
  const full = engine.importProject({ path: root, name: '满额项目' }).project;
  const otherDir = join(root, 'other-project');
  mkdirSync(otherDir, { recursive: true });
  const other = engine.importProject({ path: otherDir, name: '其它项目' }).project;
  for (let index = 0; index < 50; index += 1) {
    // 创建时间拉开，避免启动迁移把它们按「相邻 60 秒」归并成一条会话。
    const stamp = new Date(Date.UTC(2026, 10, 1, 0, index * 20)).toISOString();
    store.put('work-project-chat', {
      id: `full-${index}`, projectId: full.id, executorId: 'model', title: `已满 ${index}`,
      createdAt: stamp, updatedAt: stamp
    });
  }
  store.put('work-conversation', {
    id: 'conv-blocked', title: '建不出入口', goal: '建不出入口', projectId: full.id,
    participants: ['model'], turns: [], createdAt: '2026-12-13T00:00:00.000Z', updatedAt: '2026-12-13T00:00:00.000Z'
  });
  store.put('work-conversation', {
    id: 'conv-after-block', title: '后续会话', goal: '后续会话', projectId: other.id,
    participants: ['model'], turns: [], createdAt: '2026-12-12T00:00:00.000Z', updatedAt: '2026-12-12T00:00:00.000Z'
  });

  assert.doesNotThrow(() => engine.recover());
  const audits = store.list('work-audit').filter(row => row.action === 'conversation-backfill');
  assert.ok(audits.length >= 1, '失败写 audit');
  assert.match(audits[0].reason, /conversation-backfill|入口|50/, 'audit 说明失败原因');
  const otherChat = store.list('work-project-chat').find(chat => chat.projectId === other.id && chat.hidden !== true);
  assert.ok(otherChat, '失败后的会话继续回填');
});

test('LAGENT_CONVERSATION_BACKFILL_LIMIT=0 关闭启动回填', t => {
  const { engine, store, root } = harness(t, { LAGENT_CONVERSATION_BACKFILL_LIMIT: '0' });
  const project = engine.importProject({ path: root, name: '关闭回填' }).project;
  store.put('work-conversation', {
    id: 'conv-no-backfill', title: '不补入口', goal: '不补入口', projectId: project.id,
    participants: ['model'], turns: [], createdAt: '2026-12-13T00:00:00.000Z', updatedAt: '2026-12-13T00:00:00.000Z'
  });
  engine.recover();
  const chats = store.list('work-project-chat').filter(chat => chat.projectId === project.id);
  assert.equal(chats.length, 0, '关闭后不创建入口');
});
