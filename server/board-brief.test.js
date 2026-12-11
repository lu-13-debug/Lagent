import test from 'node:test';
import assert from 'node:assert/strict';

import { boardBrief } from './work/orchestrator/board-brief.js';

function runWith(board) {
  return { goal: '实现登录', board };
}

test('黑板按已决策 / 未决 / 证据三栏注入，不把通过项算成未决', () => {
  const text = boardBrief(runWith([
    { kind: 'decision', text: '选用模板：功能实现' },
    { kind: 'step', text: '实现 → codex' },
    { kind: 'result', text: '实现：登录接口已改完' },
    { kind: 'check', text: '「实现」验收没通过：npm test 退出码 1' },
    { kind: 'check', text: '「实现」验收通过' },
    { kind: 'note', text: '计划已批准，开始执行' }
  ]), { step: { index: 1, role: '验证', status: 'running' } });
  assert.match(text, /【黑板】/);
  assert.match(text, /已决策：[\s\S]*选用模板/);
  assert.match(text, /已决策：[\s\S]*登录接口已改完/);
  assert.match(text, /未决：[\s\S]*验收没通过/);
  assert.match(text, /未决：[\s\S]*当前：第 2 步「验证」进行中/);
  assert.match(text, /证据：[\s\S]*实现 → codex/);
  assert.match(text, /证据：[\s\S]*验收通过/);
  assert.doesNotMatch(text, /未决：[^证]*「实现」验收通过/);
});

test('超过预算时先保留未决，再砍较早的证据', () => {
  const board = [
    { kind: 'check', text: `早期确实没通过：${'原因'.repeat(60)}` },
    ...Array.from({ length: 12 }, (_, index) => ({ kind: 'step', text: `第${index}步输出：${'细节'.repeat(80)}` })),
    { kind: 'result', text: '最新结果：已经改完' }
  ];
  const text = boardBrief(runWith(board), { maxChars: 600 });
  assert.ok([...text].length <= 600, `实际长度 ${[...text].length}`);
  assert.match(text, /早期确实没通过/);
  assert.match(text, /最新结果/);
  assert.doesNotMatch(text, /第0步输出/);
});

test('第一步还没有运行记录时不注入空的黑板', () => {
  assert.equal(boardBrief(runWith([])), '');
  assert.equal(boardBrief(runWith([]), { step: { index: 0, role: '实现', status: 'running' } }), '');
  const text = boardBrief(runWith([{ kind: 'step', text: '分析 → codex' }]), { step: { index: 1, role: '实现', status: 'running' } });
  assert.match(text, /未决：[\s\S]*当前：第 2 步「实现」进行中/);
});

test('未决很多时仍先保留当前步骤，不让历史失败把它挤掉', () => {
  const board = Array.from({ length: 10 }, (_, index) => ({ kind: 'check', text: `第${index}次验收没通过：${'原因'.repeat(50)}` }));
  const text = boardBrief(runWith(board), { step: { index: 4, role: '返工', status: 'running' }, maxChars: 300 });
  assert.ok([...text].length <= 300);
  assert.match(text, /当前：第 5 步「返工」进行中/);
});

test('非对象输入不会被当成黑板', () => {
  assert.equal(boardBrief(null), '');
  assert.equal(boardBrief({ board: 'not-an-array' }), '');
});
