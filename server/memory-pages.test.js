import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from './store.js';
import { createMemoryNotes } from './work/memory-notes.js';
import { createMemoryPages, pageLinks } from './work/memory-pages.js';
import { createMemoryInjection } from './work/memory-inject.js';
import { createTempDir, removeTempDir } from './test-temp.js';

function fixture(t) {
  const dir = createTempDir('lagent-memory-pages-');
  const store = new Store(dir);
  const notes = createMemoryNotes(store, { masterEnabled: true, now: () => '2026-12-07T10:00:00.000Z' });
  const pages = createMemoryPages(store, { now: () => '2026-12-07T10:00:00.000Z' });
  const injection = createMemoryInjection({ store, memoryNotes: notes, memoryPages: pages });
  notes.saveSettings('p1', { enabled: true });
  t.after(() => { store.close(); removeTempDir(dir); });
  return { store, notes, pages, injection };
}

test('双链解析：去重、按出现顺序、限制条数', () => {
  assert.deepEqual(pageLinks('参见 [[发布流程]] 和 [[术语表]]，再看 [[发布流程]]。'), ['发布流程', '术语表']);
  assert.deepEqual(pageLinks('没有链接'), []);
});

test('记忆页一页一主，writer 不能覆盖别人的页', t => {
  const { pages } = fixture(t);
  const page = pages.save('p1', { title: '发布流程', body: '先构建再发布。参见 [[术语表]]。', writer: 'desktop' });
  assert.equal(page.version, 1);
  assert.deepEqual(page.links, ['术语表']);
  assert.throws(() => pages.save('p1', { title: '发布流程', body: '改一版', writer: 'other' }), /维护/);
  const updated = pages.save('p1', { title: '发布流程', body: '先构建再发布，然后打 tag。', writer: 'desktop', expectedVersion: 1 });
  assert.equal(updated.version, 2);
  assert.throws(() => pages.save('p1', { title: '发布流程', body: '并发覆盖', writer: 'desktop', expectedVersion: 1 }), /已被更新/);
});

test('双链图给出反向链接与悬空链接', t => {
  const { pages } = fixture(t);
  pages.save('p1', { title: '发布流程', body: '参见 [[术语表]] 与 [[还不存在的页]]。', writer: 'desktop' });
  pages.save('p1', { title: '术语表', body: '术语定义。', writer: 'desktop' });
  const graph = pages.graph('p1');
  assert.deepEqual(graph.backlinks['术语表'].map(item => item.title), ['发布流程']);
  assert.deepEqual(graph.dangling, ['还不存在的页']);
});

test('记忆页进入注入索引，snapshot 记录 pageIds', t => {
  const { pages, injection } = fixture(t);
  pages.save('p1', { title: '发布流程', body: '先构建再发布。', writer: 'desktop' });
  const snapshot = injection.compile('p1');
  assert.ok(snapshot);
  assert.match(snapshot.content, /## 记忆页/);
  assert.match(snapshot.content, /\[发布流程\]\(memory:\/\/page\//);
  assert.equal(snapshot.pageIds.length, 1);
  assert.equal(injection.blockFor('p1'), snapshot.content);
});
