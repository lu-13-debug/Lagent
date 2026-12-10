import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTempDir, removeTempDir } from './test-temp.js';

test('createTempDir 创建唯一目录，removeTempDir 递归删除嵌套内容', () => {
  const first = createTempDir('lagent-test-temp-');
  const second = createTempDir('lagent-test-temp-');
  assert.notEqual(first, second);
  writeFileSync(join(first, 'a.txt'), 'x');
  mkdirSync(join(first, 'nested', 'deep'), { recursive: true });
  removeTempDir(first);
  removeTempDir(second);
  assert.equal(existsSync(first), false);
  assert.equal(existsSync(second), false);
});

test('removeTempDir 对已删除或非法的目标不抛错', () => {
  const dir = createTempDir('lagent-test-gone-');
  removeTempDir(dir);
  assert.doesNotThrow(() => removeTempDir(dir));
  assert.doesNotThrow(() => removeTempDir(null));
  assert.doesNotThrow(() => removeTempDir(''));
});
