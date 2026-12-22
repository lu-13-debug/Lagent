import test from 'node:test';
import assert from 'node:assert/strict';

import { join } from 'node:path';
import express from 'express';
import { MobileGateway, registerMobileWorkRoutes } from './mobile-gateway.js';
import { createTempDir, removeTempDir } from './test-temp.js';

async function serve(app) {
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function request(base, path, { token } = {}) {
  return fetch(base + path, { headers: token ? { authorization: `Bearer ${token}` } : {} });
}

function fixture(t, { bible, settings } = {}) {
  const dir = createTempDir('mobile-projects-');
  const project = {
    id: 'p1', name: '发布仓库', path: 'C:/work/release', gitBranch: 'main',
    apiKey: 'secret-key', routingPreferences: [{ executorId: 'codex' }]
  };
  const engine = {
    listProjects: () => [project, { id: 'p2', name: '无分支项目', path: 'C:/work/plain', token: 'hidden' }],
    getProject: id => {
      if (id !== project.id) throw Object.assign(new Error('项目不存在'), { status: 404 });
      return project;
    },
    projectMemoryDigest: (_id, options) => {
      assert.equal(options.limit, 20);
      return {
        digest: '项目记忆（最近 1 条）',
        entries: [
          {
            id: 'm1', title: '修复分页', summary: '改成游标分页', kind: 'change',
            scope: 'server/work', executorId: 'codex', status: 'completed',
            tags: ['分页'], files: ['server/work/routes.js'], improvements: ['补了测试'],
            openQuestions: ['重试上限'], createdAt: '2026-12-20T08:00:00.000Z', updatedAt: '2026-12-20T08:30:00.000Z',
            secret: 'should-not-leak'
          },
          { title: '没有 id 的条目应被丢弃' }
        ]
      };
    }
  };
  const projectBible = bible === undefined ? {
    get: id => ({
      enabled: true, projectId: id, projectName: '发布仓库', version: 3, updatedAt: '2026-12-21T02:00:00.000Z',
      source: 'ui', markdown: '# 不应下发', doc: {
        goal: '稳定发布', rules: ['先跑测试'], style: ['简洁'],
        glossary: [{ term: '分页', meaning: '游标分页' }],
        references: [{ title: '文档', note: '内部' }],
        decisions: [{ text: '只用游标', at: '2026-12-20' }],
        prohibitions: ['不提交密钥'], verifyCommands: ['npm test'],
        milestones: [{ title: 'M1', status: 'done', note: '完成' }, { title: 'M2', status: 'bad' }],
        notes: '备注', secret: 'bible-secret'
      }
    })
  } : bible;
  const projectSettings = settings === undefined ? {
    read: id => ({
      enabled: true, projectId: id, defaultExecutorId: 'codex', rulesSyncEnabled: false,
      updatedAt: '2026-12-21T03:00:00.000Z', defaults: { defaultExecutorId: '', rulesSyncEnabled: true }, schema: 'x'
    })
  } : settings;
  const gateway = new MobileGateway({ dataDir: join(dir, 'gateway') });
  const app = express();
  app.use(express.json());
  registerMobileWorkRoutes(app, gateway, { engine, ownerId: 'owner-a', projectBible, projectSettings });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
  t.after(() => {
    gateway.close();
    removeTempDir(dir);
  });
  const pair = gateway.createPair('owner-a');
  const token = gateway.claim(pair.code, '测试手机', 'actor-mobile').deviceToken;
  return { app, token };
}

test('手机项目列表与详情只返回白名单字段', async t => {
  const { app, token } = fixture(t);
  const { server, base } = await serve(app);
  t.after(() => new Promise(resolve => server.close(resolve)));

  assert.equal((await request(base, '/api/mobile/projects')).status, 401);
  assert.equal((await request(base, '/api/mobile/projects/p1')).status, 401);

  const listResponse = await request(base, '/api/mobile/projects', { token });
  assert.equal(listResponse.status, 200);
  assert.equal(listResponse.headers.get('cache-control'), 'no-store');
  const list = await listResponse.json();
  assert.deepEqual(list.projects, [
    { id: 'p1', name: '发布仓库', path: 'C:/work/release', gitBranch: 'main' },
    { id: 'p2', name: '无分支项目', path: 'C:/work/plain' }
  ]);

  const detailResponse = await request(base, '/api/mobile/projects/p1', { token });
  assert.equal(detailResponse.status, 200);
  assert.equal(detailResponse.headers.get('cache-control'), 'no-store');
  const detail = await detailResponse.json();
  assert.deepEqual(detail.project, { id: 'p1', name: '发布仓库', path: 'C:/work/release', gitBranch: 'main' });
  assert.equal(detail.project.apiKey, undefined);
  assert.equal(detail.bible.enabled, true);
  assert.equal(detail.bible.version, 3);
  assert.equal(detail.bible.markdown, undefined);
  assert.deepEqual(detail.bible.doc, {
    goal: '稳定发布',
    rules: ['先跑测试'],
    style: ['简洁'],
    glossary: [{ term: '分页', meaning: '游标分页' }],
    references: [{ title: '文档', note: '内部' }],
    decisions: [{ text: '只用游标', at: '2026-12-20' }],
    prohibitions: ['不提交密钥'],
    verifyCommands: ['npm test'],
    milestones: [{ title: 'M1', status: 'done', note: '完成' }, { title: 'M2', status: 'todo' }],
    notes: '备注'
  });
  assert.equal(detail.bible.doc.secret, undefined);
  assert.deepEqual(detail.memory, {
    digest: '项目记忆（最近 1 条）',
    entries: [{
      id: 'm1', title: '修复分页', summary: '改成游标分页', kind: 'change',
      scope: 'server/work', executorId: 'codex', status: 'completed',
      tags: ['分页'], files: ['server/work/routes.js'], improvements: ['补了测试'],
      openQuestions: ['重试上限'], createdAt: '2026-12-20T08:00:00.000Z', updatedAt: '2026-12-20T08:30:00.000Z'
    }]
  });
  assert.equal(detail.memory.entries[0].secret, undefined);
  assert.deepEqual(detail.settings, {
    enabled: true, defaultExecutorId: 'codex', rulesSyncEnabled: false, updatedAt: '2026-12-21T03:00:00.000Z'
  });

  assert.equal((await request(base, '/api/mobile/projects/missing', { token })).status, 404);
});

test('Project Bible 与会话设置未开启时返回默认只读投影', async t => {
  const { app, token } = fixture(t, {
    bible: { get: id => ({ enabled: false, projectId: id, projectName: '发布仓库', version: 0, updatedAt: null, doc: null, markdown: '' }) },
    settings: { read: () => ({ enabled: false, defaultExecutorId: '', rulesSyncEnabled: true, updatedAt: null, defaults: {} }) }
  });
  const { server, base } = await serve(app);
  t.after(() => new Promise(resolve => server.close(resolve)));

  const detail = await (await request(base, '/api/mobile/projects/p1', { token })).json();
  assert.equal(detail.bible.enabled, false);
  assert.equal(detail.bible.doc, null);
  assert.deepEqual(detail.settings, { enabled: false, defaultExecutorId: '', rulesSyncEnabled: true, updatedAt: null });
});

test('未提供 Bible 与会话设置服务时不报错', async t => {
  const { app, token } = fixture(t, { bible: null, settings: null });
  const { server, base } = await serve(app);
  t.after(() => new Promise(resolve => server.close(resolve)));

  const detail = await (await request(base, '/api/mobile/projects/p1', { token })).json();
  assert.equal(detail.bible, null);
  assert.deepEqual(detail.settings, { enabled: false, defaultExecutorId: '', rulesSyncEnabled: true, updatedAt: null });
});
