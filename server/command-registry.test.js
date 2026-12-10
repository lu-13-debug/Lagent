import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { BUILTIN_COMMANDS, createCommandRegistry, readProjectCommands, skillPermissionError } from './work/command-registry.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const groupOf = (groups, id) => groups.find(group => group.id === id);
const names = group => (group?.items || []).map(item => item.command);

test('内置命令始终在菜单里，且顺序稳定', () => {
  const registry = createCommandRegistry();
  const groups = registry.groups('');
  assert.equal(groups[0].id, 'builtin');
  assert.deepEqual(names(groups[0]), ['/new', '/stop', '/model', '/permission', '/compact', '/review']);
  assert.equal(BUILTIN_COMMANDS.length, 6);
  assert.ok(registry.groups('').every(group => Array.isArray(group.items)));
});

test('五类来源合并，同名命令按内置 > 技能 > 插件 > 连接 > 项目去重', () => {
  const asked = [];
  const registry = createCommandRegistry({
    listSkills: projectId => {
      asked.push(projectId);
      return [
        { name: 'ppt', description: '生成演示文稿', scope: 'project', risk: 'high', permissions: { files: ['write'] } },
        { name: 'review', description: '和内置重名，应该被内置盖掉' }
      ];
    },
    listPluginCommands: () => [
      { id: 'p1', name: 'ppt', body: 'PPT 模板', pluginName: 'office' },
      { id: 'p2', name: 'deploy', body: '部署模板', pluginName: 'ops' }
    ],
    readProjectCommandFiles: () => [
      { name: 'release', body: '发布步骤', description: '发一版' },
      { name: 'deploy', body: '和插件重名，应该被插件盖掉' }
    ]
  });
  const groups = registry.groups('proj-1');
  assert.deepEqual(asked, ['proj-1']);
  assert.deepEqual(groups.map(group => group.id), ['builtin', 'skills', 'plugins', 'project']);
  assert.deepEqual(names(groupOf(groups, 'skills')), ['/ppt']);
  assert.deepEqual(names(groupOf(groups, 'plugins')), ['/deploy']);
  assert.deepEqual(names(groupOf(groups, 'project')), ['/release']);
  const ppt = groupOf(groups, 'skills').items[0];
  assert.equal(ppt.title, 'ppt');
  assert.equal(ppt.risk, 'high');
  assert.deepEqual(ppt.permissions, { files: ['write'] });
  assert.equal(ppt.source, '项目技能');
  assert.ok(ppt.argsHint);
  const deploy = groupOf(groups, 'plugins').items[0];
  assert.equal(deploy.body, '部署模板');
  assert.equal(deploy.source, 'ops');
});

test('项目命令只读 .lagent/commands/*.md，拒绝越界、目录与非 md 文件', t => {
  const root = createTempDir('lagent-cmd-');
  t.after(() => removeTempDir(root));
  const project = path.join(root, 'project');
  const commands = path.join(project, '.lagent', 'commands');
  fs.mkdirSync(commands, { recursive: true });
  fs.mkdirSync(path.join(root, 'empty'));
  fs.writeFileSync(path.join(commands, 'hello.md'), '# 标题\n\n- 生成周报摘要\n更多内容\n');
  fs.writeFileSync(path.join(commands, '带 空格.md'), '不安全的文件名');
  fs.writeFileSync(path.join(commands, 'note.txt'), '扩展名不对');
  fs.mkdirSync(path.join(commands, 'folder.md'));
  fs.writeFileSync(path.join(root, 'outside.md'), '项目外的文件');
  let linked = false;
  try {
    fs.symlinkSync(path.join(root, 'outside.md'), path.join(commands, 'leak.md'));
    linked = true;
  } catch { /* Windows 未开开发者模式时创建不了软链接，跳过这一条。 */ }

  const rows = readProjectCommands(project);
  assert.deepEqual(rows.map(row => row.name), ['hello']);
  assert.equal(rows[0].description, '生成周报摘要');
  assert.match(rows[0].body, /更多内容/);
  assert.ok(!rows.some(row => row.name === 'leak'), '软链接不能把项目外文件带进菜单');
  assert.deepEqual(readProjectCommands(project, { maxBytes: 10 }), [], '超大命令文件直接跳过');
  assert.deepEqual(readProjectCommands(path.join(root, 'empty')), [], '没有 .lagent 时安静返回空');
  assert.deepEqual(readProjectCommands(''), []);
  assert.equal(linked || true, true);
});

function fakeClient({ prompts = [], capabilities = { prompts: {} }, content = '提示正文', calls, fail } = {}) {
  return {
    initialize: async () => { if (fail) throw fail; return { capabilities }; },
    listPrompts: async () => prompts,
    getPrompt: async (name, args) => { calls?.push({ name, args }); return { content }; },
    close: async () => {}
  };
}

test('MCP prompts 后台刷新进菜单，同名提示自动加后缀，停用的连接跳过', async () => {
  const closed = [];
  const registry = createCommandRegistry({
    listMcpServers: () => [
      { id: 'notes', name: '笔记' },
      { id: 'off', name: '停用', enabled: false }
    ],
    createMcpClientImpl: options => {
      const client = fakeClient({ prompts: [
        { name: '每日 笔记', description: '按日期取笔记', arguments: [{ name: 'date', required: true }, { name: 'tag' }] },
        { name: '每日 笔记', description: '重复的同名提示' }
      ] });
      return { ...client, close: async () => { closed.push(options.id); } };
    }
  });
  assert.equal(registry.mcpState().pending, true);
  const rows = await registry.refreshMcp();
  assert.equal(rows.length, 2);
  const groups = registry.groups('');
  assert.deepEqual(names(groupOf(groups, 'mcp')), ['/每日-笔记', '/每日-笔记-2']);
  const first = groupOf(groups, 'mcp').items[0];
  assert.equal(first.kind, 'mcp');
  assert.equal(first.serverId, 'notes');
  assert.equal(first.prompt, '每日 笔记');
  assert.equal(first.source, '笔记');
  assert.deepEqual(first.arguments, [{ name: 'date', description: '', required: true }, { name: 'tag', description: '', required: false }]);
  assert.deepEqual(closed, ['notes'], '停用的连接不应被启动');
  assert.equal(registry.mcpState().pending, false);
});

test('没有 prompts 能力时不列提示；初始化失败写进 mcpError，菜单仍可用', async () => {
  const registry = createCommandRegistry({
    listMcpServers: () => [{ id: 'tools', name: '工具' }, { id: 'broken', name: '坏连接' }],
    createMcpClientImpl: ({ id }) => id === 'broken'
      ? fakeClient({ fail: new Error('子进程立刻退出') })
      : fakeClient({ capabilities: { tools: {} } })
  });
  await registry.refreshMcp();
  assert.deepEqual(registry.promptRows(), []);
  assert.match(registry.mcpState().error, /坏连接/);
  assert.match(registry.mcpState().error, /子进程立刻退出/);
  assert.equal(registry.groups('').length, 1, '只剩内置命令组');
});

test('取连接提示：参数透传，未知连接/空名称/空内容分别报 404/400/502', async () => {  const calls = [];
  const registry = createCommandRegistry({
    listMcpServers: () => [{ id: 'notes', name: '笔记' }, { id: 'empty', name: '空提示' }],
    createMcpClientImpl: ({ id }) => fakeClient({
      calls,
      content: id === 'empty' ? '   ' : `来自 ${id} 的正文`
    })
  });
  const result = await registry.getPrompt('notes', 'daily', { topic: '周报' });
  assert.deepEqual(result, { serverId: 'notes', serverName: '笔记', name: 'daily', content: '来自 notes 的正文' });
  assert.deepEqual(calls[0], { name: 'daily', args: { topic: '周报' } });
  await assert.rejects(registry.getPrompt('missing', 'daily'), error => error.status === 404 && error.code === 'MCP_SERVER_NOT_FOUND');
  await assert.rejects(registry.getPrompt('notes', ''), error => error.status === 400 && error.code === 'MCP_PROMPT_INVALID');
  await assert.rejects(registry.getPrompt('empty', 'daily'), error => error.status === 502 && error.code === 'MCP_PROMPT_EMPTY');
});

test('提示缓存 30 秒内复用，过期后标记待刷新', async () => {
  let clock = 1_000;
  let connects = 0;
  const registry = createCommandRegistry({
    now: () => clock,
    listMcpServers: () => [{ id: 'notes' }],
    createMcpClientImpl: () => {
      connects += 1;
      return fakeClient({ prompts: [{ name: 'today' }] });
    }
  });
  await registry.refreshMcp();
  assert.equal(connects, 1);
  assert.equal(registry.mcpState().pending, false);
  clock += 29_000;
  assert.equal(registry.mcpState().pending, false);
  clock += 2_000;
  assert.equal(registry.mcpState().pending, true);
  await registry.refreshMcp();
  assert.equal(connects, 2);
});

test('技能权限不足时给出可执行的复制（写文件 / 执行命令）', () => {
  const write = { permissions: { files: ['write'] } };
  assert.equal(skillPermissionError(write, 'read')?.code, 'SKILL_PERMISSION_DENIED');
  assert.match(skillPermissionError(write, 'read').message, /工作区/);
  assert.equal(skillPermissionError(write, 'workspace'), null);
  assert.equal(skillPermissionError(write, 'full'), null);

  const exec = { permissions: { exec: ['npm'] } };
  assert.equal(skillPermissionError(exec, 'workspace')?.status, 403);
  assert.match(skillPermissionError(exec, 'workspace').message, /完全访问/);
  assert.equal(skillPermissionError(exec, 'full'), null);

  const net = { permissions: { network: ['https'] } };
  assert.equal(skillPermissionError(net, 'workspace')?.code, 'SKILL_PERMISSION_DENIED');
  const secrets = { permissions: { secrets: ['token'] } };
  assert.equal(skillPermissionError(secrets, 'read')?.code, 'SKILL_PERMISSION_DENIED');
  assert.equal(skillPermissionError({}, 'read'), null, '没有声明权限的技能不拦');
  assert.equal(skillPermissionError(null, 'read'), null);
});
