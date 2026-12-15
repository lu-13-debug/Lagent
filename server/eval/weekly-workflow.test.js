import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('每周评测 workflow：门禁跳过不造占位，任务未全过仍继续对比，回归退出码生效且报告保留', () => {
  const workflow = read('.github/workflows/eval-weekly.yml');
  const live = read('scripts/eval-live.mjs');
  const ab = read('scripts/eval-ab.mjs');

  assert.match(workflow, /cron:\s*'0 3 \* \* 1'/);
  assert.match(workflow, /workflow_dispatch:[\s\S]*?category:/);
  assert.match(workflow, /workflow_dispatch:[\s\S]*?model:/);

  assert.match(workflow, /ANTHROPIC_API_KEY/);
  assert.match(workflow, /command -v claude/);
  assert.match(workflow, /echo "ready=false" >> "\$GITHUB_OUTPUT"/);
  assert.match(workflow, /echo "ready=true" >> "\$GITHUB_OUTPUT"/);
  assert.equal(workflow.includes('> eval-weekly-a.json\n') || workflow.includes('> eval-weekly-b.json\n'), false, '门禁不写占位报告');

  assert.match(workflow, /--executor claude-code --no-save --out eval-weekly-a\.json/);
  assert.match(workflow, /--executor claude-code --relay --no-save --out eval-weekly-b\.json/);
  assert.match(workflow, /if \[ ! -s eval-weekly-a\.json \][\s\S]*?单 Agent 有未通过任务/);
  assert.match(workflow, /if \[ ! -s eval-weekly-b\.json \][\s\S]*?两段式 relay 有未通过任务/);
  assert.match(workflow, /eval-ab\.mjs eval-weekly-a\.json eval-weekly-b\.json --json > eval-weekly-ab\.json/);
  assert.match(workflow, /if \[ ! -s eval-weekly-ab\.json \]/);
  assert.match(workflow, /exit \$status/);
  assert.match(workflow, /if: \$\{\{ !cancelled\(\) && steps\.gate\.outputs\.ready == 'true' \}\}/);
  assert.match(workflow, /retention-days: 90/);

  for (const flag of ['--no-save', '--relay', '--category', '--model', '--out', '--json']) {
    assert.ok(live.includes(flag) || ab.includes(flag), `CLI 应支持参数 ${flag}`);
  }
});
