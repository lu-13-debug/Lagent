import test from 'node:test';
import assert from 'node:assert/strict';

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { Store } from './store.js';
import { createToolRegistry } from './work/tool-registry.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fixture(t) {
  const dir = createTempDir('lagent-tools-');
  const store = new Store(dir);
  t.after(() => { store.close(); removeTempDir(dir); });
  const mcpTools = ['read_file', { name: 'write_file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }];
  const registry = createToolRegistry({
    store,
    listExecutors: () => [
      { id: 'model', name: 'Lagent', kind: 'model', available: true, capabilities: ['prompt'] },
      { id: 'terminal', name: '受控终端', kind: 'terminal', available: true, capabilities: [] }
    ],
    listSkills: () => [{ id: 's1', name: '发布说明', description: '生成变更记录', enabled: true }],
    listMcpServers: () => [{ id: 'fs', name: 'files', enabled: true, tools: mcpTools }]
  });
  return { store, registry, mcpTools };
}

test('工具注册表：合并内置、执行器、MCP 与技能，并给出统计', t => {
  const { registry } = fixture(t);
  const tools = registry.list();
  assert.equal(tools.filter(tool => tool.source === 'builtin').length, 4);
  assert.equal(tools.filter(tool => tool.source === 'executor').length, 2);
  assert.equal(tools.filter(tool => tool.source === 'mcp').length, 2);
  assert.equal(tools.filter(tool => tool.source === 'skill').length, 1);
  assert.ok(tools.every(tool => tool.enabled));

  const summary = registry.summary();
  assert.equal(summary.total, 9);
  assert.equal(summary.enabled, 9);
  assert.equal(summary.bySource.mcp, 2);
  assert.ok(summary.byRisk.high >= 2, '终端与窗口属于高风险');
  assert.equal(summary.byTrust.local, 7);
  assert.equal(summary.byTrust['third-party'], 2);
  assert.equal(tools.find(tool => tool.id === 'mcp:files:read_file').trust, 'third-party');
  assert.equal(tools.find(tool => tool.id === 'builtin:terminal').approvalRequired, true);
  assert.equal(tools.find(tool => tool.id === 'builtin:browser').approvalRequired, false);
  assert.equal(new Set(tools.map(tool => tool.id)).size, tools.length, 'id 不重复');
});

test('工具注册表：启停与风险级别落库，可恢复默认', t => {
  const { store, registry } = fixture(t);
  const terminal = registry.find('builtin:terminal');
  assert.equal(terminal.risk, 'high');

  const disabled = registry.setState('builtin:terminal', { enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(registry.list({ enabled: true }).some(tool => tool.id === 'builtin:terminal'), false);
  assert.equal(registry.list({ enabled: false }).length, 1);

  const relaxed = registry.setState('builtin:terminal', { risk: 'medium' });
  assert.equal(relaxed.risk, 'medium');
  assert.equal(store.list('tool-state').length, 1);

  const restored = registry.removeState('builtin:terminal');
  assert.equal(restored.enabled, true);
  assert.equal(restored.risk, 'high');
  assert.equal(store.list('tool-state').length, 0);

  assert.throws(() => registry.find('missing:tool'), error => error.status === 404);
  assert.throws(() => registry.setState('missing:tool', { enabled: false }), error => error.status === 404);
});

test('工具注册表：MCP schema 变化后标记需重新批准，批准后恢复', t => {
  const { registry, mcpTools } = fixture(t);
  const tool = registry.find('mcp:files:write_file');
  assert.equal(typeof tool.detail?.schemaHash, 'string');
  assert.equal(tool.schemaChanged, false);

  // 第一次写状态时把当前 schema 记为已批准基线。
  assert.equal(registry.setState(tool.id, { risk: 'medium' }).schemaChanged, false);

  mcpTools[1].parameters = { type: 'object', properties: { path: { type: 'string' }, mode: { type: 'string' } } };
  const changed = registry.find(tool.id);
  assert.equal(changed.schemaChanged, true);
  assert.equal(changed.approvalRequired, true);

  const approved = registry.setState(tool.id, { approveSchema: true });
  assert.equal(approved.schemaChanged, false);
  assert.equal(approved.approvalRequired, false);
});

test('工具注册表：停用的 MCP 服务器与技能仍列出，但标记不可用', t => {
  const dir = createTempDir('lagent-tools-off-');
  const store = new Store(dir);
  t.after(() => { store.close(); removeTempDir(dir); });
  const registry = createToolRegistry({
    store,
    listExecutors: () => [],
    listSkills: () => [{ id: 's1', name: '离线技能', enabled: false }],
    listMcpServers: () => [{ id: 'fs', name: 'files', enabled: false, tools: ['read_file'] }]
  });
  const tools = registry.list();
  assert.equal(tools.find(tool => tool.id === 'mcp:files:read_file').available, false);
  assert.equal(tools.find(tool => tool.id === 'skill:s1').available, false);
  assert.equal(registry.list({ source: 'mcp' }).length, 1);
});

test('能力中心：生命周期、可用 Agent 与调用记录', t => {
  const dir = createTempDir('lagent-tools-cap-');
  const store = new Store(dir);
  t.after(() => { store.close(); removeTempDir(dir); });
  store.put('ticket', { id: 't1', executor: 'model' });
  store.put('run-event', { id: 'e1', type: 'tool.call', ticketId: 't1', payload: { tool: 'files · read_file' }, createdAt: '2026-12-12T00:00:00.000Z' });
  const registry = createToolRegistry({
    store,
    listExecutors: () => [{ id: 'model', name: 'Lagent', kind: 'model', available: true, capabilities: ['tools', 'project-write'] }],
    listSkills: () => [{ id: 's1', name: '发布说明', description: '生成变更记录', enabled: true }],
    listMcpServers: () => [{ id: 'fs', name: 'files', enabled: true, tools: ['read_file'] }]
  });

  const read = registry.find('mcp:files:read_file');
  assert.equal(read.lifecycle, 'active');
  assert.deepEqual(read.availableTo.map(item => item.id), ['model']);
  assert.equal(read.usedBy[0].count, 1);
  assert.equal(read.usedBy[0].id, 'model');

  const skill = registry.find('skill:s1');
  assert.deepEqual(skill.availableTo.map(item => item.id), ['model']);

  const disabled = registry.setState('mcp:files:read_file', { enabled: false });
  assert.equal(disabled.lifecycle, 'disabled');
  assert.equal(registry.summary().byLifecycle.disabled, 1);
});

test('能力中心：单个 MCP 工具与技能可以自检', t => {
  const dir = createTempDir('lagent-tools-smoke-');
  const store = new Store(dir);
  const skillDir = join(dir, 'skills', 'release');
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(join(skillDir, 'SKILL.md'), '# 发布说明\n');
  t.after(() => { store.close(); removeTempDir(dir); });
  const registry = createToolRegistry({
    store,
    listExecutors: () => [{ id: 'model', name: 'Lagent', kind: 'model', available: true, capabilities: ['tools'] }],
    listSkills: () => [{ id: 's1', name: '发布说明', enabled: true, targetPath: skillDir, files: ['SKILL.md'], missing: false }],
    listMcpServers: () => [{
      id: 'fs', name: 'files', enabled: true,
      tools: [{ name: 'write_file', parameters: { type: 'object' } }, 'read_file']
    }]
  });

  const mcp = registry.smoke('mcp:files:write_file');
  assert.equal(mcp.passed, true);
  assert.equal(mcp.checks.find(check => check.name === '参数 schema 已记录').passed, true);
  assert.equal(mcp.source, 'mcp');
  assert.equal(typeof mcp.at, 'string');

  // 白名单里只写名字的工具没有参数 schema，自检要指出「无法发现 schema 漂移」。
  const bare = registry.smoke('mcp:files:read_file');
  assert.equal(bare.passed, false);
  assert.equal(bare.checks.find(check => check.name === '参数 schema 已记录').passed, false);

  const skill = registry.smoke('skill:s1');
  assert.equal(skill.passed, true);
  assert.equal(skill.checks.find(check => check.name === 'SKILL.md 可读').passed, true);
  assert.deepEqual(skill.checks.map(check => check.name), ['已启用', '可用', '可信状态已确认', '技能已注册', '目录存在', 'SKILL.md 可读', '文件清单完整']);

  assert.throws(() => registry.smoke('missing:tool'), error => error.status === 404);
});
