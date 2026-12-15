#!/usr/bin/env node
// 校验评测任务与 criteria 锁：node scripts/eval-criteria.mjs [--update]
// 修改任务判分/目标/夹具时，必须同时更新 criteria 再运行 --update 登记。
import { buildLock, readLock, writeLock, reviewLockUpdate, verifyLock } from '../server/eval/criteria-lock.js';

const update = process.argv.includes('--update');
const previous = readLock();
const current = buildLock();
if (update) {
  const review = reviewLockUpdate(previous, current);
  if (review.blocked.length) {
    for (const item of review.blocked) console.error(`拒绝更新 ${item.key}：${item.reason}`);
    console.error('请先修改对应任务的 criteria，再重新运行 --update。');
    process.exit(1);
  }
  writeLock(current);
  console.log(`criteria 锁已更新：新增 ${review.added.length}，变化 ${review.changed.length}，删除 ${review.removed.length}`);
  process.exit(0);
}
const result = verifyLock(current, previous);
if (!result.ok) {
  for (const line of result.errors) console.error(line);
  process.exit(1);
}
console.log(`criteria 锁一致：${Object.keys(current.entries).length} 条任务`);
