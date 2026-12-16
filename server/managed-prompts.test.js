import assert from 'node:assert/strict';
import test from 'node:test';
import { coordinatorPrompt, crossTestPrompt, isReadOnlyGoal, synthesisPrompt } from './work/managed-prompts.js';

test('拆解提示词：只输出分工文本，不创建文件或目标未要求的产物', () => {
  const prompt = coordinatorPrompt('修复 bug，不要生成实验报告或 PPT', ['codex', 'claude-code']);
  assert.match(prompt, /不要创建、修改、删除或移动任何文件/);
  assert.match(prompt, /不要创建交付清单、说明文档、脚本或报告文件/);
  assert.match(prompt, /原始目标里的限制优先于任何分工建议/);
  assert.match(prompt, /不要写任何文件/);
  assert.match(prompt, /codex（协作 Agent）、claude-code（协作 Agent）/);
  // 离线时仍然明确读不到文件，且不安排额外产物。
  const offline = coordinatorPrompt('只读统计', ['codex'], { offline: true });
  assert.match(offline, /文件不在这台机器上/);
  assert.match(offline, /不要创建、修改、删除或移动任何文件/);
});

test('汇总提示词：禁止写文件/PPT/报告，要求完整结构化汇总与真实证据', () => {
  const prompt = synthesisPrompt('修复 bug 并运行 npm test，不要生成实验报告、PPT 或额外文档', ['codex', 'model'], { crossTested: true });
  assert.match(prompt, /【硬性边界】不要创建、修改、删除或移动任何文件/);
  assert.match(prompt, /不要调用 write_file、replace_in_file、write_docx、write_pptx、write_xlsx/);
  assert.match(prompt, /只能在汇总中指出，不能继续补写或扩展/);
  assert.match(prompt, /原始目标里的限制优先于任何通用交付建议/);
  assert.match(prompt, /验证证据：实际执行过的测试\/验收命令、退出码与通过\/失败数量/);
  assert.match(prompt, /明确写“未验证”/);
  assert.match(prompt, /目标与限制核对/);
  assert.match(prompt, /未完成与风险/);
  assert.match(prompt, /下一步建议/);
  assert.match(prompt, /完整、结构化的中文团队汇总（final\.summary）/);
  assert.match(prompt, /不要自己动手修改或补写文件/);
  const offline = synthesisPrompt('只读统计', ['codex'], { offline: true });
  assert.match(offline, /文件不在这台机器上/);
  assert.match(offline, /【硬性边界】/);
});

test('交叉验收提示词：只读检查和验收命令，不改对方文件', () => {
  const prompt = crossTestPrompt('修复 bug 并运行测试', 'claude-code', 'codex');
  assert.match(prompt, /不要重写、修改或删除他的任何文件/);
  assert.match(prompt, /不要生成新的报告\/PPT\/脚本或交付清单/);
  assert.match(prompt, /只读检查或运行必要的测试\/验收命令/);
  assert.match(prompt, /不要替对方改文件，也不要创建文件/);
  assert.match(prompt, /没有实际运行就写“未验证”/);
  assert.match(prompt, /通过」「有条件通过」或「不通过/);
});

test('只读目标判定：整体只读才切只读，限制部分文件不误判', () => {
  for (const text of ['只读检查这个项目', '请分析代码，不要修改任何文件', '不要修改项目里的文件', '不要写文件', '不要运行测试']) {
    assert.equal(isReadOnlyGoal(text), true, text);
  }
  for (const text of [
    '只修改 src/account.js，不要修改 README.md 或 test/，完成后运行 npm test',
    'Codex 负责 src/scores.js，Claude Code 负责 src/ranking.js；各自只允许修改自己负责的 src 文件，不要修改 test/、README.md 或对方文件',
    '修复 bug，不要生成实验报告、PPT、脚本或交付清单',
    '只修 a.js，不要修改其他文件'
  ]) {
    assert.equal(isReadOnlyGoal(text), false, text);
  }
});
