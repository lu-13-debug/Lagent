import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchNotice } from './dispatch-notice.ts';

test('降级提示优先于任何分发文案', () => {
  const text = dispatchNotice({ mode: 'multi', collaborators: [], notice: '只检测到 1 个可用执行器，多 Agent 未启用' });
  assert.match(text, /只检测到 1 个可用执行器/);
  assert.ok(!text.includes('已分发给'));
});

test('自动组队没选中协作方时不说「已分发给 0 个」', () => {
  const text = dispatchNotice({ mode: 'multi', autoTeam: true, collaborators: [] });
  assert.match(text, /自动组队/);
  assert.ok(!text.includes('已分发给 0'));
});

test('关闭自动组队且没有协作方时退回普通提示', () => {
  assert.equal(dispatchNotice({ mode: 'multi', autoTeam: false, collaborators: [] }), 'Lagent 正在处理。');
});

test('确有协作方时才报数量', () => {
  assert.match(dispatchNotice({ mode: 'multi', collaborators: ['codex', 'dsh'] }), /2 个 Agent/);
});
