import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createWorkTelemetry } from './work/telemetry.js';

test('遥测：只累计聚合次数，未知类型与失败码归一化', () => {
  let clock = 1000;
  const telemetry = createWorkTelemetry({ now: () => clock });
  telemetry.command('skill', true);
  telemetry.command('skill', true);
  telemetry.command('builtin', false, 'SKILL_NOT_FOUND');
  telemetry.command('用户输入的名字', true);
  telemetry.command('skill', false, 'not a code');
  telemetry.attachment('upload', true);
  telemetry.attachment('upload', false, 'ATTACHMENT_TOO_LARGE');
  telemetry.attachment('删除', true);
  telemetry.preview(true);
  telemetry.preview(false, 'FILE_NOT_FOUND');
  clock = 1500;
  const snapshot = telemetry.snapshot();
  assert.equal(snapshot.startedAt, '1970-01-01T00:00:01.000Z');
  assert.equal(snapshot.uptimeMs, 500);
  assert.deepEqual(snapshot.commands, {
    'ok:skill': 2,
    'fail:builtin:SKILL_NOT_FOUND': 1,
    'ok:other': 1,
    'fail:skill:UNKNOWN': 1
  });
  assert.deepEqual(snapshot.attachments, {
    'upload:ok': 1,
    'upload:fail:ATTACHMENT_TOO_LARGE': 1,
    'other:ok': 1
  });
  assert.deepEqual(snapshot.previews, { ok: 1, 'fail:FILE_NOT_FOUND': 1 });
});

test('遥测：快照是副本，不含用户、项目、任务或附件标识', () => {
  const telemetry = createWorkTelemetry();
  telemetry.command('plugin', true);
  const first = telemetry.snapshot();
  first.commands['ok:plugin'] = 99;
  first.extra = 'tampered';
  const second = telemetry.snapshot();
  assert.equal(second.commands['ok:plugin'], 1);
  assert.equal(second.extra, undefined);

  const keys = JSON.stringify(second);
  for (const banned of ['userId', 'ownerId', 'projectId', 'taskId', 'attachmentId', 'sha256', 'prompt', 'path']) {
    assert.equal(keys.includes(banned), false, `快照不应包含 ${banned}`);
  }
});

test('遥测：计数键长度受限，超长失败码不会撑爆快照', () => {
  const telemetry = createWorkTelemetry();
  telemetry.command('skill', false, 'A'.repeat(200));
  telemetry.attachment('B'.repeat(200), true);
  const snapshot = telemetry.snapshot();
  for (const key of [...Object.keys(snapshot.commands), ...Object.keys(snapshot.attachments)]) {
    assert.ok(key.length <= 96, `键过长：${key.length}`);
  }
});

const withDir = t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lagent-telemetry-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const readEvents = dir => {
  const name = readdirSync(dir).filter(file => file.endsWith('.jsonl')).sort()[0];
  return readFileSync(path.join(dir, name), 'utf8').trim().split('\n').map(line => JSON.parse(line));
};

test('遥测：追加写 JSONL，字段只有 ts/name/props', async t => {
  const dir = withDir(t);
  const clock = Date.UTC(2026, 11, 4, 1, 0, 0);
  const telemetry = createWorkTelemetry({ now: () => clock, dir });
  telemetry.command('skill', true);
  telemetry.command('mcp', false, 'MCP_PROMPT_FAILED');
  telemetry.attachment('upload', true);
  telemetry.preview(false, 'FILE_NOT_FOUND');
  await telemetry.flush();

  const events = readEvents(dir);
  assert.equal(events.length, 4);
  assert.deepEqual(events[0], { ts: '2026-12-04T01:00:00.000Z', name: 'command', props: { kind: 'skill', ok: true } });
  assert.deepEqual(events[1], { ts: '2026-12-04T01:00:00.000Z', name: 'command', props: { kind: 'mcp', ok: false, code: 'MCP_PROMPT_FAILED' } });
  assert.deepEqual(events[2], { ts: '2026-12-04T01:00:00.000Z', name: 'attachment', props: { action: 'upload', ok: true } });
  assert.deepEqual(events[3], { ts: '2026-12-04T01:00:00.000Z', name: 'preview', props: { ok: false, code: 'FILE_NOT_FOUND' } });
  assert.equal(Object.keys(events[0]).sort().join(','), 'name,props,ts');
});

test('遥测：重启后回放历史，计数连续', async t => {
  const dir = withDir(t);
  const clock = Date.UTC(2026, 11, 4, 2, 0, 0);
  const first = createWorkTelemetry({ now: () => clock, dir });
  first.command('builtin', true);
  first.command('builtin', true);
  first.attachment('remove', true);
  await first.flush();

  const second = createWorkTelemetry({ now: () => clock, dir });
  second.command('builtin', true);
  const snapshot = second.snapshot();
  assert.equal(snapshot.commands['ok:builtin'], 3);
  assert.equal(snapshot.attachments['remove:ok'], 1);
});

test('遥测：单文件超过上限滚动，聚合不丢事件', async t => {
  const dir = withDir(t);
  const telemetry = createWorkTelemetry({ now: () => Date.UTC(2026, 11, 4), dir, maxFileBytes: 120 });
  for (let index = 0; index < 12; index += 1) telemetry.command('skill', true);
  await telemetry.flush();
  const files = await telemetry.files();
  assert.ok(files.length > 1, `应滚动出多个文件，实际 ${files.length}`);
  assert.equal(telemetry.snapshot().commands['ok:skill'], 12);
  for (const file of files) {
    assert.ok(readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean).length > 0);
  }
});

test('遥测：跨月写入不同文件', async t => {
  const dir = withDir(t);
  let clock = Date.UTC(2026, 11, 31, 23, 59, 0);
  const telemetry = createWorkTelemetry({ now: () => clock, dir });
  telemetry.command('project', true);
  clock = Date.UTC(2027, 0, 1, 0, 1, 0);
  telemetry.command('project', true);
  await telemetry.flush();
  const files = await telemetry.files();
  assert.ok(files.some(file => file.startsWith('events-2026-12')));
  assert.ok(files.some(file => file.startsWith('events-2027-01')));
  assert.equal(telemetry.snapshot().commands['ok:project'], 2);
});

test('遥测：JSONL 不写用户、项目、任务、附件标识或路径', async t => {
  const dir = withDir(t);
  const telemetry = createWorkTelemetry({ now: () => Date.UTC(2026, 11, 4), dir });
  telemetry.command('skill', false, 'SKILL_NOT_FOUND');
  telemetry.attachment('upload', false, 'ATTACHMENT_TOO_LARGE');
  telemetry.preview(true);
  await telemetry.flush();
  const file = (await telemetry.files())[0];
  const text = readFileSync(path.join(dir, file), 'utf8');
  for (const banned of ['ownerId', 'userId', 'projectId', 'taskId', 'attachmentId', 'sha256', 'storedPath', 'secret.png', 'C:\\']) {
    assert.equal(text.includes(banned), false, `事件文件不应包含 ${banned}`);
  }
  assert.ok(existsSync(path.join(dir, file)));
});
