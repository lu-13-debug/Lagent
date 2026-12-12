import test from 'node:test';
import assert from 'node:assert/strict';

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { registerWork } from './work/routes.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createTempDir, removeTempDir } from './test-temp.js';

process.env.LAGENT_MEMORY_LAYERS = '1';
process.env.LAGENT_RUN_EVENTS = '1';

const route = (app, path, method = 'GET') => app.router.stack
  .find(layer => layer.route?.path === path && layer.route.methods?.[method.toLowerCase()])?.route.stack[0].handle;
const invoke = async (app, path, req = {}) => {
  let output;
  const res = {
    statusCode: 200,
    status(value) { this.statusCode = value; return this; },
    json(value) { output = value; return this; },
    send(value) { output = value; return this; },
    type() { return this; },
    set() { return this; },
    flushHeaders() {}, write() {}, end() {}
  };
  await route(app, path, req.method || 'GET')(req, res);
  return { status: res.statusCode, ...(output && typeof output === 'object' ? output : { value: output }) };
};

function fixture(t) {
  const dir = createTempDir('lagent-memory-routes-');
  const store = new Store(join(dir, 'data'));
  const app = express();
  app.use(express.json());
  const executor = {
    id: 'terminal', name: '受控终端', kind: 'terminal', available: true, requiresDataset: false, capabilities: [],
    defaultInput: text => ({ command: text }),
    validateInput: input => input,
    start(ticket, assignment) {
      const task = { id: assignment.id, status: 'running', goal: ticket.command };
      store.put('task', task);
      return task;
    },
    get: id => id && store.get('task', id),
    stop(task) { store.put('task', { ...task, status: 'cancelled' }); }
  };
  const close = registerWork(app, store, createExecutorRegistry([executor]), { workspace: dir, ownerId: 'local' });
  t.after(() => {
    close();
    store.close();
    removeTempDir(dir);
  });
  const engine = app.locals.workEngine;
  const project = engine.importProject({ path: dir }).project;
  return { app, engine, store, project, dir };
}

const candidate = (projectId, index) => ({
  projectId,
  kind: 'rule',
  title: `项目规则 ${index}`,
  body: `规则：第 ${index} 条。\n证据：run r${index}，event ${index}-${index + 1}。\n陷阱：无。`,
  provenanceRunId: `r${index}`,
  provenanceThreadId: `t${index}`,
  provenanceEventFrom: index,
  provenanceEventTo: index + 1
});

const decide = (app, noteId, decision) => invoke(app, '/api/work/memory-notes/:noteId/decision', {
  method: 'POST', params: { noteId }, body: { decision }
});

test('记忆层默认关闭时路由不存在', t => {
  const previous = process.env.LAGENT_MEMORY_LAYERS;
  try {
    process.env.LAGENT_MEMORY_LAYERS = '0';
    const f = fixture(t);
    assert.equal(route(f.app, '/api/work/projects/:id/memory-notes'), undefined);
    assert.equal(route(f.app, '/api/work/projects/:id/memory-settings'), undefined);
  } finally {
    process.env.LAGENT_MEMORY_LAYERS = previous;
  }
});

test('项目未启用时读取返回 403，设置开关本身可以写入', async t => {
  const f = fixture(t);
  const blocked = await invoke(f.app, '/api/work/projects/:id/memory-notes', { params: { id: f.project.id } });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.code, 'MEMORY_LAYERS_DISABLED');

  const saved = await invoke(f.app, '/api/work/projects/:id/memory-settings', {
    method: 'PUT', params: { id: f.project.id }, body: { enabled: true }
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.enabled, true);

  const listed = await invoke(f.app, '/api/work/projects/:id/memory-notes', { params: { id: f.project.id } });
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.notes, []);
  assert.equal(listed.stats.total, 0);
});

test('候选笔记只读展示来源，批准后生成注入快照，可回滚到旧快照', async t => {
  const f = fixture(t);
  await invoke(f.app, '/api/work/projects/:id/memory-settings', {
    method: 'PUT', params: { id: f.project.id }, body: { enabled: true }
  });
  const first = f.engine.memoryNotes.createCandidate(candidate(f.project.id, 1));
  const second = f.engine.memoryNotes.createCandidate(candidate(f.project.id, 2));
  assert.equal(first.created, true);
  assert.equal(second.created, true);

  const listed = await invoke(f.app, '/api/work/projects/:id/memory-notes', {
    params: { id: f.project.id }, query: { status: 'candidate' }
  });
  assert.equal(listed.notes.length, 2);
  assert.equal(listed.notes[0].status, 'candidate');
  assert.equal(typeof listed.notes[0].provenanceEventFrom, 'number');

  const approved = await decide(f.app, first.note.id, 'approve');
  assert.equal(approved.status, 200);
  assert.equal(approved.note.status, 'confirmed');
  assert.ok(approved.snapshot?.id, '批准后应立即编译快照');

  const snapshots = await invoke(f.app, '/api/work/projects/:id/injected-snapshots', { params: { id: f.project.id } });
  assert.equal(snapshots.snapshots.length, 1);
  const detail = await invoke(f.app, '/api/work/projects/:id/injected-snapshots/:snapshotId', {
    params: { id: f.project.id, snapshotId: approved.snapshot.id }
  });
  assert.match(detail.content, /项目规则 1/);

  const secondApproved = await decide(f.app, second.note.id, 'approve');
  assert.equal(secondApproved.note.status, 'confirmed');
  assert.match(secondApproved.snapshot.content, /项目规则 2/);
  assert.equal(secondApproved.snapshot.previousSnapshotId, approved.snapshot.id);

  const rolled = await invoke(f.app, '/api/work/projects/:id/injected-snapshots/:snapshotId/rollback', {
    method: 'POST', params: { id: f.project.id, snapshotId: approved.snapshot.id }
  });
  assert.equal(rolled.status, 200);
  assert.equal(rolled.snapshot.content, detail.content);
  assert.doesNotMatch(rolled.snapshot.content, /项目规则 2/);
});

test('驳回候选后不再出现在候选列表，非法决议返回 400', async t => {
  const f = fixture(t);
  await invoke(f.app, '/api/work/projects/:id/memory-settings', {
    method: 'PUT', params: { id: f.project.id }, body: { enabled: true }
  });
  const created = f.engine.memoryNotes.createCandidate(candidate(f.project.id, 1));

  const rejected = await decide(f.app, created.note.id, 'reject');
  assert.equal(rejected.status, 200);
  assert.equal(rejected.note.status, 'rejected');

  const candidates = await invoke(f.app, '/api/work/projects/:id/memory-notes', {
    params: { id: f.project.id }, query: { status: 'candidate' }
  });
  assert.equal(candidates.notes.length, 0);

  const invalid = await invoke(f.app, '/api/work/memory-notes/:noteId/decision', {
    method: 'POST', params: { noteId: created.note.id }, body: { decision: 'maybe' }
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.code, 'INVALID_ARGUMENT');
});

test('未知项目返回 404，未知笔记返回 404', async t => {
  const f = fixture(t);
  const missingProject = await invoke(f.app, '/api/work/projects/:id/memory-settings', { params: { id: 'no-such-project' } });
  assert.equal(missingProject.status, 404);
  const missingNote = await decide(f.app, 'no-such-note', 'approve');
  assert.equal(missingNote.status, 404);
  assert.equal(missingNote.code, 'MEMORY_NOTE_NOT_FOUND');
});

test('手动核对只记录结果，不自动改变已确认状态', async t => {
  const f = fixture(t);
  await invoke(f.app, '/api/work/projects/:id/memory-settings', {
    method: 'PUT', params: { id: f.project.id }, body: { enabled: true }
  });
  const created = f.engine.memoryNotes.createCandidate(candidate(f.project.id, 1));
  await decide(f.app, created.note.id, 'approve');

  const dream = await invoke(f.app, '/api/work/projects/:id/memory-dream', {
    method: 'POST', params: { id: f.project.id }
  });
  assert.equal(dream.status, 200);
  assert.equal(dream.dream.checked, 1);
  // 没有对应 run-event，来源核验应算作 stale，但状态仍是 confirmed。
  assert.equal(dream.dream.stale, 1);
  const dreams = await invoke(f.app, '/api/work/projects/:id/memory-dreams', { params: { id: f.project.id } });
  assert.equal(dreams.status, 200);
  assert.equal(dreams.dreams.length, 1);
  assert.equal(dreams.dreams[0].report.stale, 1);
  assert.equal(dreams.dreams[0].trigger, 'manual');
  const note = f.engine.memoryNotes.get(created.note.id);
  assert.equal(note.status, 'confirmed');
  assert.equal(note.confidence, 0.6);
});

test('已确认笔记可以人工退役，退役后不再进入注入快照', async t => {
  const f = fixture(t);
  await invoke(f.app, '/api/work/projects/:id/memory-settings', {
    method: 'PUT', params: { id: f.project.id }, body: { enabled: true }
  });
  const created = f.engine.memoryNotes.createCandidate(candidate(f.project.id, 1));
  await decide(f.app, created.note.id, 'approve');
  assert.equal(f.engine.memoryInjection.latest(f.project.id).noteIds.length, 1);

  const retired = await invoke(f.app, '/api/work/memory-notes/:noteId/retire', {
    method: 'POST', params: { noteId: created.note.id }
  });
  assert.equal(retired.status, 200);
  assert.equal(retired.note.status, 'retired');
  assert.equal(retired.snapshot, null, '没有其它可注入笔记时快照为空');
  assert.equal(f.engine.memoryNotes.list(f.project.id, { status: 'retired' }).length, 1);
  assert.equal(f.engine.memoryInjection.blockFor(f.project.id), '');
});

test('手动重编译忽略固定快照，生成非固定快照；没有笔记时返回空', async t => {
  const f = fixture(t);
  await invoke(f.app, '/api/work/projects/:id/memory-settings', {
    method: 'PUT', params: { id: f.project.id }, body: { enabled: true }
  });
  const first = f.engine.memoryNotes.createCandidate(candidate(f.project.id, 1));
  const second = f.engine.memoryNotes.createCandidate(candidate(f.project.id, 2));
  const approved = await decide(f.app, first.note.id, 'approve');
  await decide(f.app, second.note.id, 'approve');
  await invoke(f.app, '/api/work/projects/:id/injected-snapshots/:snapshotId/rollback', {
    method: 'POST', params: { id: f.project.id, snapshotId: approved.snapshot.id }
  });
  assert.equal(f.engine.memoryInjection.latest(f.project.id).pinned, true);

  const rebuilt = await invoke(f.app, '/api/work/projects/:id/memory-recompile', {
    method: 'POST', params: { id: f.project.id }
  });
  assert.equal(rebuilt.status, 200);
  assert.equal(rebuilt.snapshot.pinned, false);
  assert.match(rebuilt.snapshot.content, /项目规则 1/);
  assert.match(rebuilt.snapshot.content, /项目规则 2/);
  assert.equal(f.engine.memoryInjection.latest(f.project.id).id, rebuilt.snapshot.id);

  for (const note of [first, second]) {
    await invoke(f.app, '/api/work/memory-notes/:noteId/retire', {
      method: 'POST', params: { noteId: note.note.id }
    });
  }
  const empty = await invoke(f.app, '/api/work/projects/:id/memory-recompile', {
    method: 'POST', params: { id: f.project.id }
  });
  assert.equal(empty.status, 200);
  assert.equal(empty.snapshot, null);
});

test('记忆页 API：创建、更新、一页一主与删除', async t => {
  const f = fixture(t);
  await invoke(f.app, '/api/work/projects/:id/memory-settings', {
    method: 'PUT', params: { id: f.project.id }, body: { enabled: true }
  });
  const created = await invoke(f.app, '/api/work/projects/:id/memory-pages', {
    method: 'POST', params: { id: f.project.id }, body: { title: '发布流程', body: '先构建再发布。参见 [[术语表]]。', writer: 'desktop' }
  });
  assert.equal(created.status, 201);
  assert.equal(created.page.version, 1);
  assert.deepEqual(created.page.links, ['术语表']);

  const listed = await invoke(f.app, '/api/work/projects/:id/memory-pages', { params: { id: f.project.id } });
  assert.equal(listed.pages.length, 1);
  assert.deepEqual(listed.graph.dangling, ['术语表']);

  const updated = await invoke(f.app, '/api/work/projects/:id/memory-pages', {
    method: 'POST', params: { id: f.project.id }, body: { title: '发布流程', body: '先构建再发布，然后打 tag。', writer: 'desktop', expectedVersion: 1 }
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.page.version, 2);

  const denied = await invoke(f.app, '/api/work/projects/:id/memory-pages/:pageId', {
    method: 'DELETE', params: { id: f.project.id, pageId: created.page.id }, body: { writer: 'other' }
  });
  assert.equal(denied.status, 409);

  const removed = await invoke(f.app, '/api/work/projects/:id/memory-pages/:pageId', {
    method: 'DELETE', params: { id: f.project.id, pageId: created.page.id }, body: { writer: 'desktop' }
  });
  assert.equal(removed.status, 200);
  assert.equal(removed.page.id, created.page.id);
});

test('笔记范围 API：提升为 user 并拒绝 agent 缺少 scopeKey', async t => {
  const f = fixture(t);
  await invoke(f.app, '/api/work/projects/:id/memory-settings', {
    method: 'PUT', params: { id: f.project.id }, body: { enabled: true }
  });
  const note = f.engine.memoryNotes.createCandidate(candidate(f.project.id, 1)).note;
  f.engine.memoryNotes.approve(note.id);
  const moved = await invoke(f.app, '/api/work/memory-notes/:noteId/scope', {
    method: 'POST', params: { noteId: note.id }, body: { scope: 'user' }
  });
  assert.equal(moved.status, 200);
  assert.equal(moved.note.scope, 'user');
  const rejected = await invoke(f.app, '/api/work/memory-notes/:noteId/scope', {
    method: 'POST', params: { noteId: note.id }, body: { scope: 'agent' }
  });
  assert.equal(rejected.status, 400);
});
