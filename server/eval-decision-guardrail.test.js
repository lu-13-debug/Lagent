import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { GUARDRAIL_FIXTURE, evaluateGuardrail, renderGuardrail } from '../scripts/eval-decision.mjs';
import { createTempDir, removeTempDir } from './test-temp.js';

const script = path.resolve('scripts/eval-decision.mjs');

function runCli(args) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
}

test('D2-5 护栏固定数据：指标稳定可复现，达到阈值通过', () => {
  const snapshot = JSON.stringify(GUARDRAIL_FIXTURE.events);
  const first = evaluateGuardrail(GUARDRAIL_FIXTURE.events);
  const second = evaluateGuardrail(GUARDRAIL_FIXTURE.events);
  assert.deepEqual(first, second, '固定数据指标稳定');
  assert.equal(JSON.stringify(GUARDRAIL_FIXTURE.events), snapshot, '评估不修改输入');
  assert.equal(first.mode, 'guardrail');
  assert.equal(first.samples, 10);
  assert.equal(first.autoSamples, 5);
  assert.equal(first.misAuto, 1);
  assert.equal(first.misAutoRate, 0.2);
  assert.equal(first.settled, 10);
  assert.equal(first.completed, 8);
  assert.equal(first.taskSuccessRate, 0.8);
  assert.equal(first.gated, true);
  assert.equal(first.passed, true);
  assert.deepEqual(first.reasons, []);
  assert.match(renderGuardrail(first, 'fixture'), /通过/);
});

test('D2-5 护栏：样本不足只报告不 gate，退出码 0', t => {
  const dir = createTempDir('lagent-eval-guardrail-');
  t.after(() => removeTempDir(dir));
  const eventsFile = path.join(dir, 'events.json');
  fs.writeFileSync(eventsFile, JSON.stringify(GUARDRAIL_FIXTURE.events.slice(0, 2)), 'utf8');
  const before = fs.readFileSync(eventsFile, 'utf8');
  const run = runCli(['--guardrail', '--events', eventsFile, '--json']);
  assert.equal(run.status, 0, run.stderr);
  const payload = JSON.parse(run.stdout);
  assert.equal(payload.samples, 2);
  assert.equal(payload.gated, false);
  assert.equal(payload.passed, null);
  assert.ok(payload.insufficient.length > 0);
  assert.equal(fs.readFileSync(eventsFile, 'utf8'), before, '只读，不改输入文件');
  const text = runCli(['--guardrail', '--events', eventsFile]);
  assert.equal(text.status, 0);
  assert.match(text.stdout, /样本不足，仅报告不 gate/);
  // 固定 fixture CLI 同样可复现
  const fixtureRun = runCli(['--guardrail', '--fixture', '--json']);
  assert.equal(fixtureRun.status, 0, fixtureRun.stderr);
  const fixture = JSON.parse(fixtureRun.stdout);
  assert.equal(fixture.gated, true);
  assert.equal(fixture.passed, true);
  assert.equal(fixture.misAutoRate, 0.2);
  assert.equal(fixture.taskSuccessRate, 0.8);
});

test('D2-5 护栏：误自动率超限或成功率不足时 gate 失败，退出码非 0 且可 --out 落报告', t => {
  const dir = createTempDir('lagent-eval-guardrail-fail-');
  t.after(() => removeTempDir(dir));
  const failing = GUARDRAIL_FIXTURE.events.map(event => event.id === 'g-auto-1' ? { ...event, outcome: 'failed' } : event);
  const eventsFile = path.join(dir, 'events.json');
  const out = path.join(dir, 'report.json');
  fs.writeFileSync(eventsFile, JSON.stringify(failing), 'utf8');
  const before = fs.readFileSync(eventsFile, 'utf8');
  const run = runCli(['--guardrail', '--events', eventsFile, '--json', '--out', out]);
  assert.notEqual(run.status, 0, 'gate 失败退出码非 0');
  const payload = JSON.parse(run.stdout);
  assert.equal(payload.gated, true);
  assert.equal(payload.passed, false);
  assert.equal(payload.misAuto, 2);
  assert.equal(payload.misAutoRate, 0.4);
  assert.equal(payload.taskSuccessRate, 0.7);
  assert.equal(payload.reasons.length, 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), payload);
  assert.equal(fs.readFileSync(eventsFile, 'utf8'), before, '只读，不改输入文件');
  const text = runCli(['--guardrail', '--events', eventsFile]);
  assert.notEqual(text.status, 0);
  assert.match(text.stdout, /未通过/);
  // 调整阈值后可放行，验证阈值参数生效
  const relaxed = runCli(['--guardrail', '--events', eventsFile, '--max-misauto', '0.5', '--min-success', '0.5', '--json']);
  assert.equal(relaxed.status, 0, relaxed.stderr);
  assert.equal(JSON.parse(relaxed.stdout).passed, true);
});

test('D2-5 影子模式保持原行为；脚本只读本地文件不联网', () => {
  const shadow = runCli(['--fixture', '--json']);
  assert.equal(shadow.status, 0, shadow.stderr);
  const payload = JSON.parse(shadow.stdout);
  assert.equal(payload.samples, 4);
  assert.equal(payload.top1, 3);
  assert.equal(payload.ask, 1);
  assert.equal(payload.mode, undefined);
  const source = fs.readFileSync(script, 'utf8');
  assert.equal(/\bfetch\s*\(|node:https?|node:net|node:dgram|WebSocket/.test(source), false);
  assert.match(source, /不调用外部网络/);
});
