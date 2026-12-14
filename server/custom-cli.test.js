import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CUSTOM_CLI_LIMITS, createCustomCliService, customCliExecutor, normalizeCustomCli } from './work/custom-cli.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const memoryStore = () => {
  const rows = new Map();
  return {
    get: (kind, id) => rows.get(id) || null,
    put: (kind, value) => { rows.set(value.id, value); return value; }
  };
};

const settled = async (store, id) => {
  for (let index = 0; index < 300; index += 1) {
    const task = store.get('task', id);
    if (task && ['completed', 'failed', 'cancelled'].includes(task.status)) return task;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('任务没有在期限内结束');
};

const FIXTURE = `#!/usr/bin/env node
(async () => {
const mode = process.argv[2];
if (mode === '--version') { console.log('fake-cli 1.2.3'); process.exit(0); }
if (mode === '--fail') { console.error('fixture failed'); process.exit(3); }
if (mode === '--huge') { process.stdout.write('x'.repeat(4 * 1024 * 1024)); process.exit(0); }
if (mode === '--sleep') { await new Promise(resolve => setTimeout(resolve, 60000)); console.log('late'); return; }
if (mode === '--stdin') {
  let input = '';
  process.stdin.on('data', chunk => { input += chunk; });
  process.stdin.on('end', () => { console.log('STDIN:' + input); });
  return;
}
if (mode === '--jsonl') {
  console.log(JSON.stringify({ type: 'message', text: '第一段' }));
  console.log(JSON.stringify({ type: 'message', text: '第二段', artifacts: ['out/result.md', 'C:/absolute.md', '/etc/passwd'] }));
  process.exit(0);
}
console.log(JSON.stringify({ argv: process.argv.slice(3), cwd: process.cwd() }));
})().catch(error => { console.error(error); process.exit(1); });
`;

function setup(t, prefix) {
  const dir = createTempDir(prefix);
  t.after(() => removeTempDir(dir));
  const script = path.join(dir, 'fake-cli.mjs');
  fs.writeFileSync(script, FIXTURE);
  const store = memoryStore();
  const file = path.join(dir, 'custom-cli.json');
  const service = createCustomCliService({ file, store, cwd: dir });
  return { dir, script, store, file, service };
}

test('配置校验：arg/stdin 占位符、能力标签、ID 与上限', () => {
  assert.throws(() => normalizeCustomCli({ name: '测试', command: 'node', args: [] }), /\{prompt\}/);
  assert.throws(() => normalizeCustomCli({ name: '测试', command: 'node', args: ['{prompt}'], inputMode: 'stdin' }), /不能包含 \{prompt\}/);
  assert.throws(() => normalizeCustomCli({ name: '测试', command: 'node', args: ['{prompt}'], capabilities: ['unknown'] }), /不支持的能力/);
  assert.throws(() => normalizeCustomCli({ name: '测试', command: 'node', args: ['{prompt}'], timeoutMs: 10 }), /超时/);
  const config = normalizeCustomCli({ name: '测试 CLI', command: 'node', args: ['{prompt}'] });
  assert.match(config.id, /^custom-[a-z0-9]+$/);
  assert.equal(config.inputMode, 'arg');
  assert.equal(config.outputParser, 'text');
  assert.ok(config.capabilities.includes('cli'));
  assert.equal(CUSTOM_CLI_LIMITS.max, 10);
});

test('假 CLI：正常参数模式，输出可解析，配置落本地文件', async t => {
  const { dir, script, store, file, service } = setup(t, 'lagent-custom-cli-');
  const saved = service.save({ name: '假 Agent', command: process.execPath, args: [script, '--argv', '{prompt}'] });
  assert.ok(fs.existsSync(file));
  assert.equal(service.list().length, 1);
  const executor = service.executors()[0];
  assert.equal(executor.id, saved.id);
  executor.start({ command: '跑一下' }, { id: 'task-a' }, { executorInput: { prompt: '检查登录接口' } });
  const task = await settled(store, 'task-a');
  assert.equal(task.status, 'completed', task.error);
  const parsed = JSON.parse(task.artifacts.cli.summary);
  assert.ok(parsed.argv[0].startsWith('检查登录接口\n\n语言要求'));
  assert.ok(task.artifacts.cli.summary.includes('检查登录接口'));
  assert.equal(parsed.cwd.replaceAll('\\', '/'), dir.replaceAll('\\', '/'));
});

test('命令注入：参数里的 ; | $() 原样传入，不被 shell 解释', async t => {
  const { dir, script, store, service } = setup(t, 'lagent-custom-cli-inject-');
  service.save({ name: '注入测试', command: process.execPath, args: [script, '--argv', '{prompt}'] });
  const marker = path.join(dir, 'injected.txt');
  const prompt = `; touch ${marker} | $(echo hacked > ${marker}) \`echo x\``;
  service.executors()[0].start({ command: '注入' }, { id: 'task-inject' }, { executorInput: { prompt } });
  const task = await settled(store, 'task-inject');
  assert.equal(task.status, 'completed');
  const parsed = JSON.parse(task.artifacts.cli.summary);
  assert.equal(parsed.argv[0].split('\n\n')[0], prompt);
  assert.equal(fs.existsSync(marker), false, 'shell 元字符不能被执行');
});

test('stdin 输入模式：提示词从标准输入写入', async t => {
  const { script, store, service } = setup(t, 'lagent-custom-cli-stdin-');
  service.save({ name: 'stdin Agent', command: process.execPath, args: [script, '--stdin'], inputMode: 'stdin' });
  service.executors()[0].start({ command: 'stdin' }, { id: 'task-stdin' }, { executorInput: { prompt: '来自标准输入' } });
  const task = await settled(store, 'task-stdin');
  assert.equal(task.status, 'completed');
  assert.match(task.artifacts.cli.summary, /^STDIN:来自标准输入/);
});

test('非零退出、超时与输出过大都能落到明确状态', async t => {
  const { script, store, service } = setup(t, 'lagent-custom-cli-fail-');
  service.save({ name: '失败 Agent', command: process.execPath, args: [script, '--fail', '{prompt}'], timeoutMs: 5000 });
  service.executors()[0].start({ command: '失败' }, { id: 'task-fail' }, { executorInput: { prompt: 'x' } });
  const failed = await settled(store, 'task-fail');
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /退出码 3|fixture failed/);

  service.save({ name: '慢 Agent', command: process.execPath, args: [script, '--sleep', '{prompt}'], timeoutMs: 1000 });
  service.executors().find(item => item.name === '慢 Agent').start({ command: '慢' }, { id: 'task-slow' }, { executorInput: { prompt: 'x' } });
  const slow = await settled(store, 'task-slow');
  assert.equal(slow.status, 'failed');
  assert.match(slow.error, /超过|中止/);

  service.save({ name: '大输出', command: process.execPath, args: [script, '--huge', '{prompt}'], timeoutMs: 5000, maxOutputBytes: 2048 });
  service.executors().find(item => item.name === '大输出').start({ command: '大' }, { id: 'task-huge' }, { executorInput: { prompt: 'x' } });
  const huge = await settled(store, 'task-huge');
  assert.equal(huge.status, 'completed');
  assert.equal(huge.artifacts.cli.truncated, true);
  assert.ok(huge.artifacts.cli.summary.length <= 6000);
});

test('jsonl 输出解析只保留项目内相对产物；健康检查返回版本且不暴露路径', async t => {
  const { script, store, service, dir } = setup(t, 'lagent-custom-cli-jsonl-');
  const config = service.save({ name: 'JSONL Agent', command: process.execPath, args: [script, '--jsonl', '{prompt}'], outputParser: 'jsonl', healthArgs: [script, '--version'] });
  service.executors()[0].start({ command: 'jsonl' }, { id: 'task-jsonl' }, { executorInput: { prompt: 'x' } });
  const task = await settled(store, 'task-jsonl');
  assert.equal(task.status, 'completed');
  assert.equal(task.artifacts.cli.summary, '第一段\n第二段');
  assert.deepEqual(task.artifacts.cli.artifacts, ['out/result.md']);
  const health = await service.health(config.id);
  assert.equal(health.ok, true);
  assert.equal(health.version, 'fake-cli 1.2.3');
  assert.ok(!JSON.stringify(health).includes(dir));

  const missing = service.save({ name: '不存在的命令', command: 'lagent-missing-cli-xyz', args: ['{prompt}'] });
  const broken = await service.health(missing.id);
  assert.equal(broken.ok, false);
  assert.match(broken.message, /命令不存在|ENOENT/);
  const removed = service.remove(config.id);
  assert.equal(removed.id, config.id);
  assert.ok(!service.list().some(item => item.id === config.id));
});

test('能力标签映射到路由画像：office / search / 读写别名', () => {
  const store = memoryStore();
  const office = customCliExecutor(normalizeCustomCli({ name: '办公 CLI', command: process.execPath, args: ['{prompt}'], capabilities: ['office', 'read-only', 'project-write'] }), { store, cwd: process.cwd() });
  assert.deepEqual(office.domains, ['office', 'desktop']);
  assert.ok(office.deliverables.includes('pptx'));
  assert.ok(office.capabilities.includes('reads'));
  assert.ok(office.capabilities.includes('writes'));
  const search = customCliExecutor(normalizeCustomCli({ name: '搜索 CLI', command: process.execPath, args: ['{prompt}'], capabilities: ['search'] }), { store, cwd: process.cwd() });
  assert.deepEqual(search.domains, ['research']);
  assert.deepEqual(search.deliverables, ['plan']);
});

test('命令按 PATH 解析：填 node 也能执行；同名新建不共用执行器 id', async t => {
  const dir = createTempDir('lagent-custom-cli-path-');
  t.after(() => removeTempDir(dir));
  const script = path.join(dir, 'fake-cli.mjs');
  fs.writeFileSync(script, FIXTURE);
  const store = memoryStore();
  const environment = { ...process.env, PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH || ''}` };
  const service = createCustomCliService({ file: path.join(dir, 'custom-cli.json'), store, cwd: dir, environment });
  const name = path.basename(process.execPath).replace(/\.exe$/i, '');
  const first = service.save({ name: 'PATH Agent', command: name, args: [script, '--argv', '{prompt}'] });
  const second = service.save({ name: 'PATH Agent', command: name, args: [script, '--argv', '{prompt}'] });
  assert.notEqual(first.id, second.id, '同名配置不能共用同一个执行器 id');
  const executor = service.executors().find(item => item.id === first.id);
  assert.equal(executor.available, true, 'PATH 上的命令应被识别为可用');
  executor.start({ command: 'PATH' }, { id: 'task-path' }, { executorInput: { prompt: 'PATH 解析' } });
  const task = await settled(store, 'task-path');
  assert.equal(task.status, 'completed', task.error);
  assert.ok(task.artifacts.cli.summary.includes('PATH 解析'));
  const health = await service.health(first.id);
  assert.equal(health.ok, true);
});
