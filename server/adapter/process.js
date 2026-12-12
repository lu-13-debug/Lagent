import { execFileSync } from 'node:child_process';

// 外部进程出口：业务层只调用 runFile，不直接依赖 child_process。
// 这样替换执行方式（超时、沙箱、日志）只改这里。
export function runFile(file, args, options = {}) {
  return execFileSync(file, args, {
    timeout: 30000,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options
  });
}
