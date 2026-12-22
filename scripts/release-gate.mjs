#!/usr/bin/env node
// 发布门禁：默认检查仓库内可离线验证的静态信任项；传 --checks checks.json 时叠加类型检查/测试/签名等真实声明。
import { readFileSync } from 'node:fs';
import { evaluateReleaseGate } from '../server/work/eval-baseline.js';

const args = process.argv.slice(2);
const index = args.indexOf('--checks');
let checks = {};
if (index >= 0) {
  const file = args[index + 1];
  if (!file) { console.error('用法：node scripts/release-gate.mjs [--checks checks.json]'); process.exit(2); }
  checks = JSON.parse(readFileSync(file, 'utf8'));
}
const full = index >= 0;
const result = evaluateReleaseGate({ checks });
if (!full) {
  const staticChecks = result.checks.filter(item => !item.claim);
  const blockers = staticChecks.filter(item => !item.ok).map(item => item.id);
  const passed = blockers.length === 0;
  console.log(JSON.stringify({ ...result, passed, checks: staticChecks, blockers }, null, 2));
  process.exit(passed ? 0 : 1);
}
console.log(JSON.stringify(result, null, 2));
process.exit(result.passed ? 0 : 1);
