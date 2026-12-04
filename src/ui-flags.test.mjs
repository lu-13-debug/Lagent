import assert from 'node:assert/strict';
import test from 'node:test';
import { getUiFlags, setUiFlag } from './ui-flags.ts';

test('界面开关默认全开，且能单独关闭回退', () => {
  assert.deepEqual(getUiFlags(), { shellV2: true, railWorkbench: true, slashCommands: true, attachments: true });
  setUiFlag('attachments', false);
  assert.equal(getUiFlags().attachments, false);
  assert.equal(getUiFlags().slashCommands, true);
  setUiFlag('slashCommands', false);
  assert.equal(getUiFlags().slashCommands, false);
  assert.equal(getUiFlags().railWorkbench, true);
  setUiFlag('attachments', true);
  assert.equal(getUiFlags().attachments, true);
});
