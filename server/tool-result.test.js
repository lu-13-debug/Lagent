import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { toolErrorText, toolOfficeResultText, toolResultText } from './work/tool-result.js';
import { createTempDir, removeTempDir } from './test-temp.js';

test('小结果原样保留，标出 ok 与工具名', () => {
  const text = toolResultText({ tool: 'read_file', output: { path: 'a.js', content: 'const a = 1' } });
  const parsed = JSON.parse(text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.tool, 'read_file');
  assert.equal(parsed.truncated, undefined);
  assert.match(text, /const a = 1/);
});

test('超大结果截断并给出摘要与下一步提示，不把整段平铺进上下文', () => {
  const text = toolResultText({ tool: 'run_command', output: { output: 'x'.repeat(20000) }, limit: 500 });
  const parsed = JSON.parse(text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.truncated, true);
  assert.ok(parsed.summary.length <= 500);
  assert.match(parsed.hint, /截断/);
  assert.ok(text.length < 900, `实际长度 ${text.length}`);
});

test('超大结果落盘，只回 artifact_ref 与最多 5 行摘要', () => {
  const dir = createTempDir('lagent-tool-artifact-');
  try {
    const body = Array.from({ length: 400 }, (_, index) => `第${index}行：${'内容'.repeat(30)}`).join('\n');
    const text = toolResultText({
      tool: 'run_command',
      output: { output: body, exitCode: 0 },
      limit: 500,
      artifactDir: dir,
      artifactName: 'run-command'
    });
    const parsed = JSON.parse(text);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.truncated, true);
    assert.ok(parsed.artifact_ref, '要给模型一个可读的落盘路径');
    assert.equal(existsSync(parsed.artifact_ref), true);
    const stored = readFileSync(parsed.artifact_ref, 'utf8');
    assert.match(stored, /第399行/);
    assert.match(parsed.summary, /第0行/);
    assert.ok(parsed.summary.split('\n').length <= 5, `摘要行数 ${parsed.summary.split('\n').length}`);
    assert.ok(text.length < 1500, `回给模型的文本长度 ${text.length}`);
    assert.match(parsed.hint, /artifact_ref/);
  } finally {
    removeTempDir(dir);
  }
});

test('落盘失败时退回内联截断，不让工具调用直接失败', t => {
  const root = createTempDir('lagent-tool-artifact-missing-');
  t.after(() => removeTempDir(root));
  const text = toolResultText({
    tool: 'run_command',
    output: 'x'.repeat(9000),
    limit: 500,
    artifactDir: join(root, 'not-a-dir', '\0bad')
  });
  const parsed = JSON.parse(text);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.artifact_ref, undefined);
  assert.equal(parsed.summary.length <= 500, true);
});

test('Office 大文档落盘为纯文本，小文档保持原有正文格式', t => {
  const dir = createTempDir('lagent-office-artifact-');
  t.after(() => removeTempDir(dir));
  const small = toolOfficeResultText({ tool: 'read_office', path: '要求.docx', text: '第一段\n第二段' });
  assert.match(small, /^文件：要求\.docx\n第一段/);

  const body = Array.from({ length: 500 }, (_, index) => `第${index}段：${'要求'.repeat(30)}`).join('\n');
  const refs = [];
  const text = toolOfficeResultText({
    tool: 'read_office',
    path: '要求.docx',
    text: body,
    artifactDir: dir,
    artifactName: 'read-office',
    onArtifact: ref => refs.push(ref)
  });
  const parsed = JSON.parse(text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.path, '要求.docx');
  assert.equal(existsSync(parsed.artifact_ref), true);
  assert.match(parsed.artifact_ref, /\.txt$/);
  assert.match(readFileSync(parsed.artifact_ref, 'utf8'), /第499段/);
  assert.match(parsed.summary, /第0段/);
  assert.match(parsed.hint, /artifact_ref/);
  assert.deepEqual(refs, [parsed.artifact_ref]);
});

test('Office 大文档落盘失败时退回截断正文，不丢失结果', t => {
  const root = createTempDir('lagent-office-artifact-missing-');
  t.after(() => removeTempDir(root));
  const text = toolOfficeResultText({
    tool: 'read_office',
    path: '要求.docx',
    text: 'x'.repeat(25000),
    artifactDir: join(root, 'not-a-dir', '\0bad')
  });
  assert.match(text, /^文件：要求\.docx\n/);
  assert.match(text, /正文过长，已截断/);
});

test('二进制结果只报告字节数与提示，不展开 data 数组', () => {
  const text = toolResultText({ tool: 'read_file', output: Buffer.from([0, 1, 2, 255]) });
  const parsed = JSON.parse(text);
  assert.equal(parsed.binary, true);
  assert.equal(parsed.bytes, 4);
  assert.equal(parsed.data, undefined);
});

test('错误按类型给出 error_class、retryable 与下一步建议', () => {
  const timeout = JSON.parse(toolErrorText({ tool: 'run_command', error: new Error('命令超时 timeout') }));
  assert.equal(timeout.ok, false);
  assert.equal(timeout.error_class, 'timeout');
  assert.equal(timeout.retryable, true);
  assert.match(timeout.next_hint, /重试|缩小/);

  const missing = JSON.parse(toolErrorText({ tool: 'read_file', error: new Error('文件不存在') }));
  assert.equal(missing.error_class, 'not_found');
  assert.equal(missing.retryable, false);
  assert.match(missing.next_hint, /路径|确认/);

  const denied = JSON.parse(toolErrorText({ tool: 'run_command', error: new Error('用户拒绝了这条命令') }));
  assert.equal(denied.error_class, 'permission');
  assert.equal(denied.retryable, false);

  const network = JSON.parse(toolErrorText({ tool: 'fetch', error: new Error('fetch failed: ECONNRESET') }));
  assert.equal(network.error_class, 'network');
  assert.equal(network.retryable, true);

  const syntax = JSON.parse(toolErrorText({ tool: 'run_command', error: new Error('SyntaxError: unexpected token') }));
  assert.equal(syntax.error_class, 'syntax');
  assert.equal(syntax.retryable, false);
});

test('显式 code 优先于文案推断，原始 details 保留', () => {
  const parsed = JSON.parse(toolErrorText({
    tool: 'mcp_tool',
    error: { message: '调用失败', code: 'permission_denied', details: { host: 'example.com' } }
  }));
  assert.equal(parsed.code, 'permission_denied');
  assert.equal(parsed.error_class, 'permission');
  assert.deepEqual(parsed.details, { host: 'example.com' });
});
