import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { inferAcceptance } from './work/orchestrator/acceptance.js';
import { normalizeVerify } from './work/verify.js';

function project(files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-acceptance-'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body, 'utf8');
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('Node 项目：优先用 test 脚本，命令必须能过白名单', () => {
  const p = project({ 'package.json': JSON.stringify({ scripts: { test: 'node --test', build: 'vite build' } }) });
  try {
    const got = inferAcceptance({ root: p.dir, goal: '改一下登录页', stepKind: 'verify' });
    assert.equal(got.kind, 'command');
    assert.equal(got.command, 'npm test');
    assert.equal(got.source, 'package.json#scripts.test');
    assert.equal(got.timeoutMs, 600000);
    assert.equal(normalizeVerify({ command: got.command, expect: got.expect, timeoutMs: got.timeoutMs }).timeoutMs, 600000);
  } finally { p.done(); }
});

test('Node 项目没有 test 脚本时退回 build，不执行任意脚本', () => {
  const p = project({ 'package.json': JSON.stringify({ scripts: { build: 'vite build', deploy: 'rm -rf /' } }) });
  try {
    const got = inferAcceptance({ root: p.dir, stepKind: 'verify' });
    assert.equal(got.command, 'npm run build');
    assert.equal(got.source, 'package.json#scripts.build');
  } finally { p.done(); }
});

test('Python 项目用 python -m pytest', () => {
  const p = project({ 'pyproject.toml': '[project]\nname="x"\n' });
  try {
    const got = inferAcceptance({ root: p.dir, stepKind: 'verify' });
    assert.equal(got.command, 'python -m pytest');
    assert.equal(got.source, 'pyproject.toml');
  } finally { p.done(); }
});

test('Rust 项目用 cargo test', () => {
  const p = project({ 'Cargo.toml': '[package]\nname="x"\n' });
  try {
    assert.equal(inferAcceptance({ root: p.dir, stepKind: 'verify' }).command, 'cargo test');
  } finally { p.done(); }
});

test('Go 项目用 go test', () => {
  const p = project({ 'go.mod': 'module x\n' });
  try {
    assert.equal(inferAcceptance({ root: p.dir, stepKind: 'verify' }).command, 'go test');
  } finally { p.done(); }
});

test('研究类步骤不推断命令，避免跑无关测试', () => {
  const p = project({ 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
  try {
    assert.equal(inferAcceptance({ root: p.dir, stepKind: 'research' }), null);
  } finally { p.done(); }
});

test('推断不出命令时，实现步骤回退到目标里点名的产物', () => {
  const p = project();
  try {
    const got = inferAcceptance({ root: p.dir, goal: '创建 hello.txt', stepKind: 'implement' });
    assert.equal(got.kind, 'artifacts');
    assert.deepEqual(got.files, ['hello.txt']);
  } finally { p.done(); }
});

test('实现步骤不挂测试命令，避免同一次运行把测试跑两遍', () => {
  const p = project({ 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) });
  try {
    assert.equal(inferAcceptance({ root: p.dir, goal: '改一下登录页', stepKind: 'implement' }), null);
    assert.equal(inferAcceptance({ root: p.dir, stepKind: 'verify' }).command, 'npm test');
  } finally { p.done(); }
});

test('没有项目根或没有线索时返回 null，不猜命令', () => {
  assert.equal(inferAcceptance({ root: '', stepKind: 'verify' }), null);
  const p = project();
  try {
    assert.equal(inferAcceptance({ root: p.dir, goal: '看看这个项目', stepKind: 'verify' }), null);
  } finally { p.done(); }
});

test('损坏的 package.json 不让推断抛错', () => {
  const p = project({ 'package.json': '{ not json' });
  try {
    assert.equal(inferAcceptance({ root: p.dir, goal: '看看', stepKind: 'verify' }), null);
  } finally { p.done(); }
});
