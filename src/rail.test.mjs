import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAT_MIN_WIDTH, RAIL_WIDTH_DEFAULT, RAIL_WIDTH_MAX, RAIL_WIDTH_MIN,
  clampRailWidth, railStorageKey, railWidthLimit, readRailState, writeRailState
} from './rail.ts';

function memoryStorage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, String(value)), data };
}

test('右坞宽度夹在 300–720，非法值回退默认', () => {
  assert.equal(clampRailWidth(200), RAIL_WIDTH_MIN);
  assert.equal(clampRailWidth(1000), RAIL_WIDTH_MAX);
  assert.equal(clampRailWidth(Number.NaN), RAIL_WIDTH_DEFAULT);
  assert.equal(clampRailWidth(412.6), 413);
  assert.equal(clampRailWidth(RAIL_WIDTH_DEFAULT), RAIL_WIDTH_DEFAULT);
});

test('对话区 520 是硬下限，可用空间不足时退回最小宽度', () => {
  assert.equal(railWidthLimit(1440, 244), 628);
  assert.equal(railWidthLimit(1920, 244), RAIL_WIDTH_MAX);
  assert.equal(clampRailWidth(720, railWidthLimit(1440, 244)), 628);
  assert.equal(clampRailWidth(720, railWidthLimit(1024, 196)), RAIL_WIDTH_MIN);
  assert.ok(1440 - 244 - 48 - 628 >= CHAT_MIN_WIDTH);
});

test('按任务读写，tab 与宽度互不影响', () => {
  const storage = memoryStorage();
  writeRailState(storage, 'conv:a', { tab: 'artifacts', width: 520, previewPath: 'docs/a.md' });
  writeRailState(storage, 'conv:b', { tab: 'results', width: 360, previewPath: null });
  assert.deepEqual(readRailState(storage, 'conv:a'), { tab: 'artifacts', width: 520, previewPath: 'docs/a.md' });
  assert.deepEqual(readRailState(storage, 'conv:b'), { tab: 'results', width: 360, previewPath: null });
  assert.deepEqual(readRailState(storage, 'missing'), { tab: 'results', width: 300, previewPath: null });
  assert.notEqual(railStorageKey('conv:a'), railStorageKey('conv:b'));
});

test('损坏的存储与未知 tab 不会打穿右坞', () => {
  const storage = memoryStorage();
  storage.setItem(railStorageKey('x'), '{not json');
  assert.deepEqual(readRailState(storage, 'x'), { tab: 'results', width: 300, previewPath: null });
  storage.setItem(railStorageKey('y'), JSON.stringify({ tab: 'terminal', width: 9999, previewPath: 42 }));
  assert.deepEqual(readRailState(storage, 'y'), { tab: 'results', width: 720, previewPath: null });
  // 旧 tab 名迁移到新的四个 tab；已撤掉的 tab 按默认打开，而不是白屏。
  storage.setItem(railStorageKey('z'), JSON.stringify({ tab: 'retired-tab', width: 300, previewPath: null }));
  assert.deepEqual(readRailState(storage, 'z'), { tab: 'results', width: 300, previewPath: null });
  storage.setItem(railStorageKey('w'), JSON.stringify({ tab: 'changes', width: 300, previewPath: null }));
  assert.deepEqual(readRailState(storage, 'w'), { tab: 'changes', width: 300, previewPath: null });
});

test('旧 tab 名迁移到 结果/变更/产物/上下文', () => {
  const storage = memoryStorage();
  const put = (tab) => storage.setItem(railStorageKey('t:' + tab), JSON.stringify({ tab, width: 320, previewPath: null }));
  ['inbox', 'tasks', 'files', 'changes', 'followup'].forEach(put);
  assert.equal(readRailState(storage, 't:inbox').tab, 'results');
  assert.equal(readRailState(storage, 't:tasks').tab, 'results');
  assert.equal(readRailState(storage, 't:files').tab, 'artifacts');
  assert.equal(readRailState(storage, 't:changes').tab, 'changes');
  assert.equal(readRailState(storage, 't:followup').tab, 'context');
});
