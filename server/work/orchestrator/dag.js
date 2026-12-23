// 编排步骤的 DAG 调度：互不依赖的步骤并跑，写同一片文件的步骤串行，失败只停下游。
const WRITE_KINDS = new Set(['write', 'implement', 'patch', 'edit']);
const DONE = new Set(['done', 'skipped', 'unverified']);
const STOPPED = new Set(['failed', 'blocked']);

export function scopeOverlap(left, right) {
  const a = Array.isArray(left) ? left : [];
  const b = Array.isArray(right) ? right : [];
  return a.some(one => b.some(two => one === two || one.startsWith(`${two}/`) || two.startsWith(`${one}/`) || one.split('/')[0] === two.split('/')[0]));
}

// 后写的步骤依赖先写的步骤；只补依赖，不改用户已经写好的顺序。
const isWriteStep = step => WRITE_KINDS.has(String(step.kind || '').toLowerCase())
  || (!step.kind && Array.isArray(step.scope) && step.scope.length > 0);

// fromIndex 的依赖链里是否（直接或间接）包含 targetIndex；用于避免验收等待依赖它的下游步骤而自锁。
export function waitsForStep(steps = [], fromIndex, targetIndex, seen = new Set()) {
  if (fromIndex <= targetIndex || seen.has(fromIndex)) return false;
  seen.add(fromIndex);
  const deps = Array.isArray(steps[fromIndex]?.dependsOn) ? steps[fromIndex].dependsOn : [];
  return deps.includes(targetIndex) || deps.some(dep => waitsForStep(steps, dep, targetIndex, seen));
}

export function applyScopeConflicts(steps = []) {
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index];
    if (!isWriteStep(step)) continue;
    const conflict = steps.slice(0, index).findIndex(previous => isWriteStep(previous) && scopeOverlap(previous.scope, step.scope));
    if (conflict === -1) continue;
    step.dependsOn = [...new Set([...(Array.isArray(step.dependsOn) ? step.dependsOn : []), conflict])];
    step.reason = 'scope-conflict';
    step.reasonCodes = [...new Set([...(step.reasonCodes || []), 'scope-conflict'])];
  }
  return steps;
}

const dependencyOf = (steps, index) => steps.find(step => step.index === index);
const blockedBy = (steps, step) => (Array.isArray(step.dependsOn) ? step.dependsOn : [])
  .map(index => dependencyOf(steps, index))
  .find(dependency => dependency && STOPPED.has(dependency.status)) || null;

export async function runDag(steps = [], dispatch, { maxConcurrent = 3, onBlocked = () => {} } = {}) {
  const limit = Math.max(1, Math.min(Number(maxConcurrent) || 1, 3));
  for (;;) {
    // 上游失败的分支先标阻塞，不再派发；无关分支照常推进。
    let changed = false;
    for (const step of steps) {
      if (step.status !== 'pending' || !blockedBy(steps, step)) continue;
      step.status = 'blocked';
      step.summary = '上游步骤失败，未执行';
      onBlocked(step);
      changed = true;
    }
    const ready = steps.filter(step => {
      if (step.status !== 'pending') return false;
      return (Array.isArray(step.dependsOn) ? step.dependsOn : []).every(index => {
        const dependency = dependencyOf(steps, index);
        return !dependency || DONE.has(dependency.status);
      });
    }).slice(0, limit);
    if (!ready.length) {
      if (changed) continue;
      break;
    }
    // 一波最多 limit 个；各自完成后才进入下一波，避免在共享状态上做半并发写。
    await Promise.all(ready.map(step => dispatch(step)));
  }
  return steps;
}
