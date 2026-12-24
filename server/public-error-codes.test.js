import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp } from './app.js';
import { artifactDigest } from './work/orchestrator/checkpoints.js';
import { createTempDir, removeTempDir } from './test-temp.js';

test('HTTP 续跑遇到上游产物变化时返回 STALE_ARTIFACTS 与受影响步骤', async t => {
  const root = createTempDir('lagent-public-errors-');
  const dataDir = join(root, 'data');
  const projectPath = join(root, 'project');
  mkdirSync(projectPath, { recursive: true });
  const artifact = join(projectPath, 'outline.md');
  writeFileSync(artifact, 'v1');
  const digest = await artifactDigest(artifact);
  const app = createApp({
    dataDir, home: join(root, 'home'), workEnabled: true, cloud: false, serveStatic: false,
    marketDir: join(root, 'market'), pluginMarketUrl: ''
  });
  const server = await new Promise(resolve => { const started = app.listen(0, '127.0.0.1', () => resolve(started)); });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    app.locals.close();
    removeTempDir(root);
  });
  const call = async (route, { method = 'GET', body } = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`, {
      method,
      ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, data: await response.json() };
  };

  const imported = await call('/api/work/projects', { method: 'POST', body: { path: projectPath } });
  assert.equal(imported.status, 201, imported.data?.error);
  const projectId = imported.data.project.id;
  app.locals.store.put('work-run', {
    id: 'run-stale-http',
    goal: '改一下登录页',
    projectId,
    status: 'paused',
    steps: [
      { index: 0, role: 'research', kind: 'research', status: 'done', checkpoint: { artifacts: [{ path: 'outline.md', digest }] } },
      { index: 1, role: 'implement', kind: 'implement', status: 'done', dependsOn: [0] },
      { index: 2, role: 'verify', kind: 'verify', status: 'done', dependsOn: [1] },
      { index: 3, role: 'summary', kind: 'summary', status: 'done', dependsOn: [] }
    ],
    board: []
  });
  // 产物摘要是「大小:毫秒 mtime」；内容长度不同才能不依赖文件系统时间戳精度地触发变化。
  writeFileSync(artifact, 'v2 changed content');

  const resumed = await call('/api/work/runs/run-stale-http/resume', { method: 'POST', body: {} });
  assert.equal(resumed.status, 409, JSON.stringify(resumed.data));
  assert.equal(resumed.data.code, 'STALE_ARTIFACTS');
  assert.deepEqual(resumed.data.stale?.affected, [0, 1, 2]);
});
