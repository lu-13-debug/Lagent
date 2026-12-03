import assert from 'node:assert/strict';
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
