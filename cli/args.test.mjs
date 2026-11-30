import test from 'node:test';
import assert from 'node:assert/strict';
import { boolFlag, intFlag, parseArgs, stringFlag } from './lib/args.mjs';

test('解析 --key value、--key=value、布尔与位置参数', () => {
  const { flags, positionals } = parseArgs(['tickets', 'create', '--project', 'p1', '--command=修复结算页', '--wait', '--timeout', '30', 'extra']);
  assert.deepEqual(positionals, ['tickets', 'create', 'extra']);
  assert.equal(flags.project, 'p1');
  assert.equal(flags.command, '修复结算页');
  assert.equal(flags.wait, true);
  assert.equal(flags.timeout, '30');
  assert.equal(stringFlag(flags, 'project'), 'p1');
  assert.equal(stringFlag(flags, 'missing', 'fallback'), 'fallback');
  assert.equal(boolFlag(flags, 'wait'), true);
  assert.equal(boolFlag(flags, 'missing'), false);
  assert.equal(intFlag(flags, 'timeout', 10), 30);
  assert.equal(intFlag(flags, 'missing', 10), 10);
});

test('-- 之后全部按位置参数处理，负值不会当成选项', () => {
  const { flags, positionals } = parseArgs(['run', '--', '--literal', '-1']);
  assert.equal(flags.literal, undefined);
  assert.deepEqual(positionals, ['run', '--literal', '-1']);
});
