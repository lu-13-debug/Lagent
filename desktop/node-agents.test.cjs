const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const fixture = path.join(root, 'server', 'fixtures', 'workbuddy-stub.exe');

test('本机执行节点只上报 CLI 与已安装的 WorkBuddy，不再注册 ACP', async () => {
  const { createNodeAgentExecutors } = await import('./node-agents.mjs');
  const store = { put() { }, get() { } };
  const environment = {
    PATH: '',
    Path: '',
    PATHEXT: '.EXE',
    LAGENT_WORKBUDDY_EXE: fixture
  };
  const ids = createNodeAgentExecutors({ store, cwd: root, environment, workbuddyExe: fixture }).map(executor => executor.id);
  // 即使机器上装了 ACP 适配器，也不再把它注册成本机执行器。
  assert.equal(ids.some(id => id.endsWith('-acp')), false);
  assert.ok(ids.includes('workbuddy'));
  // 没装适配器的不应假装可用，节点会在注册时按 available 过滤。
  const withoutWorkbuddy = createNodeAgentExecutors({ store, cwd: root, environment, workbuddyExe: '' }).map(executor => executor.id);
  assert.ok(!withoutWorkbuddy.includes('workbuddy'));
});
