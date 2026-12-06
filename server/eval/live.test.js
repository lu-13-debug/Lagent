import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runLiveEval } from './live-runner.js';
import { LIVE_TASKS, liveSummary } from './live.js';

test('真实评测集：五类交付物各 6 条共 30 条，脚本 dry-run 全部通过', async () => {
  const summary = liveSummary();
  assert.equal(summary.total, 30);
  assert.deepEqual(summary.byCategory, { docs: 6, tables: 6, slides: 6, code: 6, approval: 6 });
  assert.equal(new Set(LIVE_TASKS.map(task => task.id)).size, 30);
  assert.ok(LIVE_TASKS.every(task => task.goal.length >= 20 && task.criteria.length >= 2));

  const { results, records, summary: report } = await runLiveEval({ tasks: LIVE_TASKS, executorId: 'scripted' });
  assert.equal(results.length, 30);
  assert.equal(report.failed, 0, JSON.stringify(results.filter(row => !row.passed), null, 2));
  assert.equal(report.passRate, 1);
  assert.equal(records.length, 30);
  assert.ok(records.every(record => record.mode === 'live:scripted'));
  assert.equal(records.filter(record => record.category === 'code').length, 6);
  assert.equal(LIVE_TASKS.find(task => task.id === 'live-release-package').steps.length, 3);
});

// 不调用真实模型，验证 team 模式的分工、依赖与最终判分链路。
function fakeExecutor(id, { cwd }) {
  return {
    id, name: id, kind: 'cli', available: true, capabilities: ['commands'],
    validateInput(input) { return input; },
    start(ticket, assignment, input) {
      const prompt = input?.executorInput?.prompt || input?.prompt || ticket?.command || '';
      const files = [
        ['README.md', '# Product\n\n## Install\n\nnpm install\n'],
        ['release.csv', 'item,status\ndocs,done\nbuild,done\n'],
        ['pitch.html', '<main><section><h1>Product</h1></section><section><h1>Thank you</h1></section></main>\n']
      ];
      for (const [file, content] of files) {
        if (prompt.includes(file)) fs.writeFileSync(path.join(cwd, file), content, 'utf8');
      }
      return { id: assignment.id, status: 'completed', report: { summary: 'fake' }, artifacts: { cli: { summary: 'fake' } } };
    },
    get() { return null; }
  };
}

test('team 模式：按依赖并行分工，最终验收通过', async () => {
  const task = LIVE_TASKS.find(item => item.id === 'live-release-package');
  const { results, records, meta } = await runLiveEval({
    tasks: [task], executorId: 'claude-code', team: true, executorFactory: fakeExecutor
  });
  assert.equal(results[0].passed, true, JSON.stringify(results[0], null, 2));
  assert.equal(records[0].mode, 'team:claude-code+opencode');
  assert.equal(records[0].trajectory.length, 3);
  assert.deepEqual(records[0].trajectory.map(step => step.status), ['completed', 'completed', 'completed']);
  assert.equal(meta.mode, 'team:claude-code+opencode');
});
