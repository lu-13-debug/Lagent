import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createCustomCliService } from './work/custom-cli.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const route = (app, path, method = 'GET') => app.router.stack
  .find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()])?.route.stack[0].handle;
const invoke = async (app, path, req = {}) => {
  let output;
  const res = {
    statusCode: 200,
    status(value) { this.statusCode = value; return this; },
    json(value) { output = value; return this; },
  };
  await route(app, path, req.method || 'GET')(req, res);
  return output;
};

test('自定义 CLI 接口：列表、保存后注册、健康检查与删除', async t => {
  const dir = createTempDir('lagent-custom-cli-routes-');
  const store = new Store(join(dir, 'data'));
  const app = express();
  app.use(express.json());
  const base = { id: 'terminal', name: '受控终端', kind: 'terminal', available: true, requiresSession: false, capabilities: [], validateInput: input => input, start: (ticket, assignment) => ({ id: assignment.id, status: 'running' }), get: () => null, stop() {} };
  const registry = createExecutorRegistry([base]);
  const customClis = createCustomCliService({ file: join(dir, 'custom-cli.json'), store, cwd: dir });
  const close = registerWork(app, store, registry, { workspace: dir, ownerId: 'local', customClis });
  t.after(() => { close(); store.close(); removeTempDir(dir); });

  assert.deepEqual(await invoke(app, '/api/work/custom-clis'), { items: [] });
  const saved = await invoke(app, '/api/work/custom-clis', { method: 'POST', body: { name: '路由测试', command: process.execPath, args: ['{prompt}'], healthArgs: ['--version'] } });
  assert.equal(saved.item.name, '路由测试');
  assert.equal(saved.item.inputMode, 'arg');
  assert.equal((await invoke(app, '/api/work/custom-clis')).items.length, 1);
  assert.ok(registry.list().some(item => item.id === saved.item.id), '保存后立即出现在执行器名册里');

  const health = await invoke(app, '/api/work/custom-clis/:id/health', { method: 'POST', params: { id: saved.item.id } });
  assert.equal(health.health.ok, true);
  assert.match(health.health.version, /^v?\d+/);

  const removed = await invoke(app, '/api/work/custom-clis/:id', { method: 'DELETE', params: { id: saved.item.id } });
  assert.equal(removed.id, saved.item.id);
  assert.ok(!registry.list().some(item => item.id === saved.item.id));
  assert.deepEqual(await invoke(app, '/api/work/custom-clis'), { items: [] });
});
