// 从项目现状推断一条可执行的验收命令。只认固定命令，不拼接项目里的任意脚本内容。
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { normalizeVerify } from '../verify.js';
import { expectedFiles } from '../artifacts.js';

const NPM_SCRIPTS = ['test', 'build', 'lint', 'typecheck', 'check'];
const STACK_FILES = [
  ['pyproject.toml', 'python -m pytest'],
  ['pytest.ini', 'python -m pytest'],
  ['tox.ini', 'python -m pytest'],
  ['Cargo.toml', 'cargo test'],
  ['go.mod', 'go test']
];

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function command(raw, source) {
  try {
    const normalized = normalizeVerify({ command: raw });
    if (!normalized) return null;
    return { kind: 'command', command: normalized.command, expect: 'exit=0', source };
  } catch {
    return null;
  }
}

function inferCommand(root) {
  const pkg = readJson(path.join(root, 'package.json'));
  if (pkg?.scripts) {
    for (const name of NPM_SCRIPTS) {
      if (typeof pkg.scripts[name] !== 'string') continue;
      const got = command(name === 'test' ? 'npm test' : `npm run ${name}`, `package.json#scripts.${name}`);
      if (got) return got;
    }
  }
  for (const [file, raw] of STACK_FILES) {
    if (!existsSync(path.join(root, file))) continue;
    const got = command(raw, file);
    if (got) return got;
  }
  return null;
}

/**
 * 返回 { kind:'command', command, expect, source }、
 * { kind:'artifacts', files, source }，或 null（不猜）。
 * 只有实现/验证步骤需要验收；研究步骤不跑无关命令。
 */
export function inferAcceptance({ root, goal = '', stepKind = '' } = {}) {
  if (typeof root !== 'string' || !root.trim()) return null;
  // 命令只挂在验证步骤：实现步骤也跑一遍测试会让同一次运行重复执行测试。
  if (stepKind === 'verify') return inferCommand(root);
  if (stepKind !== 'implement') return null;
  const files = expectedFiles(goal);
  return files.length ? { kind: 'artifacts', files, source: 'goal' } : null;
}
