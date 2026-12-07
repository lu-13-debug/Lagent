import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createMemoryNotes } from './work/memory-notes.js';
import { createMemoryInjection } from './work/memory-inject.js';
import { createProjectMemoryContext } from './work/memory-context.js';

test('没有可注入笔记时继续使用旧 digest，第一条 confirmed 后才切换', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-memory-context-'));
  const store = new Store(dir);
  const notes = createMemoryNotes(store, { ownerId: 'local', masterEnabled: true });
  const injection = createMemoryInjection({ store, memoryNotes: notes });
  const memory = {
    digest: () => '旧的项目改动与待办',
    playbookDigest: () => '旧的失败教训'
  };
  const context = createProjectMemoryContext({ memory, memoryInjection: injection });
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  notes.saveSettings('p1', { enabled: true });
  const project = { id: 'p1', name: 'Lagent' };

  const before = context(project);
  assert.match(before, /旧的项目改动与待办/);
  assert.match(before, /旧的失败教训/);

  const created = notes.createCandidate({
    projectId: 'p1', kind: 'rule', title: '新规则',
    body: '规则：新规则。\n证据：run r1，event 1-2。\n陷阱：无。',
    provenanceRunId: 'r1', provenanceThreadId: 't1', provenanceEventFrom: 1, provenanceEventTo: 2
  });
  notes.approve(created.note.id);
  assert.equal(context(project), '', '有可注入笔记后旧 digest 让位');
});
