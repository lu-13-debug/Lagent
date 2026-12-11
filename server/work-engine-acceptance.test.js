import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { Store } from './store.js';
import { createWorkEngine } from './work/engine.js';
import { createExecutorRegistry } from './work/executors/index.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(t) {
  const dir = createTempDir('lagent-engine-acceptance-');
  const store = new Store(dir);
  const terminal = {
    id: 'terminal', name: '受控终端', kind: 'tool', available: true, requiresDataset: false, capabilities: ['commands'],
    validateInput: input => input,
    start(ticket, assignment) {
      return { id: assignment.id, status: 'completed', report: { summary: 'done' }, artifacts: { terminal: { command: 'pwd', exitCode: 0 } } };
    },
    get() { return null; }
  };
  const engine = createWorkEngine(store, createExecutorRegistry([terminal]), () => {}, { workspace: dir });
  t.after(() => { engine.close(); store.close(); removeTempDir(dir); });
  return { engine, dir, store };
}

test('runAcceptance 通过时返回回执与评审', async t => {
  const { engine, dir } = fixture(t);
  const got = await engine.runAcceptance({ verify: { command: 'node --version' }, projectPath: dir });
  assert.equal(got.acceptance.status, 'passed');
  assert.equal(got.acceptance.command, 'node --version');
  assert.match(got.acceptance.outputDigest, /^[a-f0-9]{64}$/);
  assert.equal(typeof got.acceptance.outputTail, 'string');
  assert.equal(got.review.verdict, 'pass');
  assert.equal(got.review.evidence.level, 'verified');
});

test('runAcceptance 失败时评审必须 reject', async t => {
  const { engine, dir } = fixture(t);
  writeFileSync(join(dir, 'fail.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('fail', () => assert.equal(1, 2));\n", 'utf8');
  const got = await engine.runAcceptance({ verify: { command: 'node --test fail.test.mjs' }, projectPath: dir });
  assert.equal(got.acceptance.status, 'failed');
  assert.equal(got.review.verdict, 'reject');
});

test('runAcceptance 拒绝白名单外的命令', async t => {
  const { engine, dir } = fixture(t);
  await assert.rejects(
    () => engine.runAcceptance({ verify: { command: 'rm -rf .' }, projectPath: dir }),
    error => error.status === 400
  );
});

test('verifyDeferred 的工单不会自动验收，手动 verifyTicket 才写回执', async t => {
  const { engine } = fixture(t);
  const ticket = engine.command({
    text: '延迟验收',
    executorId: 'terminal',
    executorInput: { program: 'pwd', args: [] },
    verify: { command: 'node --version' },
    verifyDeferred: true
  });
  assert.equal(ticket.status, 'completed');
  await wait(80);

  const pending = engine.detail(ticket.id);
  assert.equal(pending.ticket.acceptance, null);

  const result = await engine.verifyTicket(ticket.id);
  assert.equal(result.acceptance.status, 'passed');
  assert.equal(engine.detail(ticket.id).ticket.acceptance.status, 'passed');
});
