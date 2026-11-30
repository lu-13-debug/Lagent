import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addedFileDiff, lineHash, parseUnifiedDiff } from './work/diff.js';

const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

test('解析 unified diff：新增/删除/修改与行号', () => {
  const diff = [
    'diff --git a/src/a.js b/src/a.js',
    'index 1111111..2222222 100644',
    '--- a/src/a.js',
    '+++ b/src/a.js',
    '@@ -1,3 +1,4 @@ function demo() {',
    ' const kept = 1;',
    '-const old = 2;',
    '+const next = 2;',
    '+const extra = 3;',
    ' return kept;',
    'diff --git a/new.txt b/new.txt',
    'new file mode 100644',
    'index 0000000..3333333',
    '--- /dev/null',
    '+++ b/new.txt',
    '@@ -0,0 +1,2 @@',
    '+hello',
    '+world',
    ''
  ].join('\n');
  const parsed = parseUnifiedDiff(diff);
  assert.equal(parsed.files.length, 2);
  const first = parsed.files[0];
  assert.equal(first.path, 'src/a.js');
  assert.equal(first.status, 'modified');
  assert.equal(first.additions, 2);
  assert.equal(first.deletions, 1);
  const lines = first.hunks[0].lines;
  assert.deepEqual(lines[0], { kind: 'context', oldLine: 1, newLine: 1, text: 'const kept = 1;' });
  assert.deepEqual(lines[1], { kind: 'del', oldLine: 2, newLine: null, text: 'const old = 2;' });
  assert.deepEqual(lines[2], { kind: 'add', oldLine: null, newLine: 2, text: 'const next = 2;' });
  assert.deepEqual(lines[3], { kind: 'add', oldLine: null, newLine: 3, text: 'const extra = 3;' });
  const second = parsed.files[1];
  assert.equal(second.status, 'added');
  assert.equal(second.oldPath, '');
  assert.equal(parsed.additions, 4);
  assert.equal(parsed.deletions, 1);
});

test('新增文件合成 diff，行内容指纹忽略首尾空白', () => {
  const file = addedFileDiff('docs/说明.md', '# 标题\n\n第二行\n');
  assert.equal(file.status, 'added');
  assert.equal(file.additions, 3);
  assert.equal(file.hunks[0].lines[2].text, '第二行');
  assert.equal(lineHash('  缩进  '), lineHash('缩进'), '首尾空白不影响锚定');
  assert.notEqual(lineHash('缩进'), lineHash('缩 进'));
});

test('真实 git diff：重命名、二进制与截断标记', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-diff-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  git(dir, ['init']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  writeFileSync(join(dir, 'old.txt'), 'alpha\nbeta\n');
  writeFileSync(join(dir, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'init']);
  git(dir, ['mv', 'old.txt', 'renamed.txt']);
  writeFileSync(join(dir, 'renamed.txt'), 'alpha\nbeta\ngamma\n');
  writeFileSync(join(dir, 'bin.dat'), Buffer.from([0, 9, 9]));
  const raw = git(dir, ['diff', '--no-color', 'HEAD']);
  const parsed = parseUnifiedDiff(raw);
  const renamed = parsed.files.find(file => file.path === 'renamed.txt');
  assert.ok(renamed, '重命名后的路径要能解析');
  assert.equal(renamed.status, 'renamed');
  assert.equal(renamed.oldPath, 'old.txt');
  const binary = parsed.files.find(file => file.path === 'bin.dat');
  assert.equal(binary.binary, true);
  assert.equal(binary.hunks.length, 0);
});
