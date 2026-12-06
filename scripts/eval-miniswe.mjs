#!/usr/bin/env node
// mini-swe-agent 对照评测：把同一批 Lagent 任务交给 mini-swe-agent 执行，
// 用同一份 expect / verify 判分，输出 lagent.eval/v1 记录，可直接与 eval-ab 对比。
//
// 依赖：python 环境里安装 mini-swe-agent（见 docs/eval-system-validation.md），
// 以及一个 OpenAI 兼容的模型端点。缺少依赖或凭据时只报错退出，不写假数据。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { LIVE_TASKS } from '../server/eval/live.js';
import { createEvalRecord, reportOf, summarizeRecords } from '../server/eval/record.js';
import { saveEvalReport } from '../server/eval/report-file.js';
import { writeSeed } from '../server/eval/live-runner.js';
import { runVerify } from '../server/work/verify.js';

const argv = process.argv.slice(2);
const option = (name, fallback = '') => {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  return value && !value.startsWith('--') ? value : fallback;
};
const flag = name => argv.includes(name);

if (flag('--help') || flag('-h')) {
  console.log('用法：node scripts/eval-miniswe.mjs --model <provider/model> [--api-base <url>] [--task <id>] [--category docs] [--limit 3] [--step-limit 12] [--timeout-ms 180000] [--python <python>] [--keep-failed] [--save|--no-save] [--out <file>] [--json]');
  process.exit(0);
}

const model = option('--model', process.env.MINISWE_MODEL || process.env.MSWEA_MODEL_NAME || '');
const apiBase = option('--api-base', process.env.OPENAI_API_BASE || process.env.MINISWE_API_BASE || '');
const apiKey = option('--api-key', process.env.OPENAI_API_KEY || process.env.MINISWE_API_KEY || '');
if (!model) {
  console.error('缺少模型：用 --model 或 MINISWE_MODEL 指定，例如 --model openai/<model-id>。');
  process.exit(2);
}
if (!apiBase) {
  console.error('缺少模型端点：用 --api-base 或 OPENAI_API_BASE 指定 OpenAI 兼容地址（通常以 /v1 结尾）。');
  process.exit(2);
}
if (!apiKey) {
  console.error('缺少模型凭据：用 --api-key 或 OPENAI_API_KEY 指定；凭据只传给本机 python 进程，不写入报告。');
  process.exit(2);
}

const defaultPython = process.platform === 'win32'
  ? path.resolve(process.cwd(), '.cache', 'miniswe-venv', 'Scripts', 'python.exe')
  : path.resolve(process.cwd(), '.cache', 'miniswe-venv', 'bin', 'python');
const python = option('--python', process.env.MINISWE_PYTHON || (fs.existsSync(defaultPython) ? defaultPython : 'python'));
const runner = path.resolve(import.meta.dirname, 'eval-miniswe.py');
const stepLimit = Number(option('--step-limit', '12')) || 12;
const timeLimitMs = Number(option('--timeout-ms', '180000')) || 180000;
const timeLimit = Math.max(30, Math.round(timeLimitMs / 1000));
const category = option('--category', '');
const taskId = option('--task', '');
const limit = Number(option('--limit', '0')) || 0;

const probe = spawnSync(python, ['-c', 'import minisweagent'], { encoding: 'utf8' });
if (probe.status !== 0) {
  console.error(`当前 python 没有安装 mini-swe-agent：${python}`);
  console.error('先按 docs/eval-system-validation.md 创建 venv 并 pip install mini-swe-agent，再用 --python 指向它。');
  process.exit(2);
}

let tasks = LIVE_TASKS.filter(task => (!category || task.category === category) && (!taskId || task.id === taskId));
if (limit > 0) tasks = tasks.slice(0, limit);
if (!tasks.length) {
  console.error('没有匹配的任务。');
  process.exit(2);
}

const label = model.replace(/^openai\//, '').replace(/[^A-Za-z0-9._:-]+/g, '-').slice(0, 60) || 'model';
const mode = `miniswe:${label}`;
const results = [];
const records = [];

for (const task of tasks) {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lagent-miniswe-work-'));
  const ioDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lagent-miniswe-io-'));
  const requestPath = path.join(ioDir, 'request.json');
  const outputPath = path.join(ioDir, 'result.json');
  let runnerResult = null;
  let error = '';
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  try {
    writeSeed(workDir, task.seed);
    fs.writeFileSync(requestPath, JSON.stringify({
      task: task.goal,
      workdir: workDir,
      output: outputPath,
      model,
      apiBase,
      stepLimit,
      timeLimit
    }), 'utf8');
    const run = spawnSync(python, [runner, requestPath], {
      encoding: 'utf8',
      timeout: (timeLimit + 60) * 1000,
      env: { ...process.env, MSWEA_COST_TRACKING: 'ignore_errors', MINISWE_API_KEY: apiKey }
    });
    if (run.error) throw run.error;
    if (fs.existsSync(outputPath)) runnerResult = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    else error = `mini-swe-agent 没有产出结果（exit ${run.status}）${(run.stderr || run.stdout || '').trim().slice(-300)}`;
  } catch (caught) {
    error = caught?.message || String(caught);
  }

  let acceptance = null;
  if (task.verify) {
    try { acceptance = await runVerify({ verify: task.verify, projectPath: workDir }); }
    catch (caught) { acceptance = { status: 'failed', command: task.verify.command }; error = error || (caught?.message || String(caught)); }
    if (acceptance.status !== 'passed' && !error) {
      error = `验收失败（${acceptance.command || task.verify.command}）${acceptance.output ? `：${String(acceptance.output).trim().slice(-300)}` : ''}`;
    }
  }
  let passed = false;
  try { passed = Boolean(await task.expect({ dir: workDir, acceptance })); }
  catch (caught) { error = error || (caught?.message || String(caught)); }

  const record = createEvalRecord({
    task,
    passed,
    status: runnerResult?.exitStatus || 'error',
    durationMs: Date.now() - startedMs,
    trajectory: [{ step: 0, executor: 'mini-swe-agent', status: runnerResult?.exitStatus || 'error' }],
    acceptance,
    error: error || null,
    mode,
    startedAt,
    finishedAt: new Date().toISOString(),
    cost: { tokens: runnerResult?.tokens || 0, usd: runnerResult?.usd || 0 }
  });
  records.push(record);
  results.push({
    id: task.id, name: task.name, category: record.category, deliverable: record.deliverable,
    passed, status: record.status, durationMs: record.durationMs,
    tokens: record.cost.tokens, usd: record.cost.usd, steps: runnerResult?.steps || 0, record
  });
  const mark = passed ? 'PASS' : 'FAIL';
  console.log(`${mark}  ${task.id.padEnd(24)} [${task.category}] ${String(record.durationMs).padStart(7)}ms  ${String(record.cost.tokens).padStart(7)} tok  ${record.status}${record.error ? `  — ${record.error.slice(0, 160)}` : ''}`);
  if (!passed && flag('--keep-failed')) console.log(`kept: ${workDir}`);
  else {
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    fs.rmSync(ioDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

const summary = summarizeRecords(records);
const report = { ...reportOf(records), meta: { mode, executorId: 'mini-swe-agent', model, stepLimit, timeLimit } };
console.log(`\n${summary.passed}/${summary.total} passed · passRate ${summary.passRate} · ${summary.totalTokens} tok · $${summary.totalCostUsd}`);

const out = option('--out', '');
if (out) {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`report: ${out}`);
}
if (!flag('--no-save')) console.log(`saved: ${saveEvalReport(report, { name: `miniswe-${label}` })}`);
if (flag('--json')) console.log(JSON.stringify(report, null, 2));
process.exitCode = summary.failed ? 1 : 0;
