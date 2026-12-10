// 测试专用：Windows 上临时目录清理偶发 EPERM/EBUSY，隔离复跑又能通过。
// 这里统一创建与清理；清理失败只打警告，不把清理噪声变成测试失败。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const RETRYABLE = new Set(['EPERM', 'EBUSY', 'ENOTEMPTY']);
const BACKOFF_MS = [20, 50, 100, 200];

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 在系统临时目录下创建一个唯一目录。prefix 直接传给 mkdtempSync。 */
export function createTempDir(prefix = 'lagent-') {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

/**
 * 删除测试临时目录。
 * rmSync 自带 maxRetries/retryDelay；EPERM/EBUSY/ENOTEMPTY 再退避重试几次。
 * 最终仍失败时打印警告并返回，只吞清理错误，不吞测试断言。
 */
export function removeTempDir(dir) {
  if (typeof dir !== 'string' || !dir) return;
  let lastError = null;
  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt++) {
    if (attempt > 0) sleepSync(BACKOFF_MS[attempt - 1]);
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      return;
    } catch (error) {
      lastError = error;
      if (!RETRYABLE.has(error?.code)) break;
    }
  }
  console.warn(`[test-temp] 临时目录清理失败（已忽略）：${dir}（${lastError?.code || lastError?.message || '未知错误'}）`);
}
