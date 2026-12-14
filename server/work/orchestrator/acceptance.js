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
    // 测试/构建可能超过 2 分钟；用 normalizeVerify 允许的上限，避免长测试被误杀。
    return { kind: 'command', command: normalized.command, expect: 'exit=0', timeoutMs: 600000, source };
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
  if (stepKind === 'verify') return inferCommand(root);
  // 实现步骤不挂测试命令，避免同一次运行把测试跑两遍；只在目标点名产物时检查文件是否存在。
  if (stepKind === 'implement') {
    const files = expectedFiles(goal);
    return files.length ? { kind: 'artifacts', files, source: 'goal' } : null;
  }
  return null;
}
