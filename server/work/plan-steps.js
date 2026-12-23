// 计划步骤落单前的整理：实现和验收不能同一个人；写范围重叠的步骤自动串行。
const WRITE_KINDS = new Set(['write', 'implement', 'patch', 'edit']);
const overlap = (left, right) => {
  const a = Array.isArray(left) ? left : [];
  const b = Array.isArray(right) ? right : [];
  return a.some(one => b.some(two => one === two || one.startsWith(`${two}/`) || two.startsWith(`${one}/`) || one.split('/')[0] === two.split('/')[0]));
};

export function normalizeManagedPlanSteps(steps = []) {
  const body = steps.map(step => ({ ...step, dependsOn: Array.isArray(step.dependsOn) ? [...step.dependsOn] : [] }));
  let lastWriter = '';
  for (let index = 0; index < body.length; index += 1) {
    const step = body[index];
    // “不要改测试文件”是在约束写入范围，不是验收步骤；先去掉否定分句再判断。
    const textWithoutExclusions = String(step.text || '').replace(/(?:不要|不改|不改动|不修改|不动|不得|勿|禁止|避免)[^，。；\n]*/g, '');
    const kind = String(step.kind || (/(测试|验证|验收)/.test(textWithoutExclusions) ? 'verify' : 'implement')).toLowerCase();
    step.kind = kind;
    if (kind === 'verify' && step.executorId && step.executorId === lastWriter) {
      // 同一执行器既写又验时，至少把依赖指向上一步，避免自证；执行器分配由路由/编排再决定。
      if (index > 0 && !step.dependsOn.includes(index - 1)) step.dependsOn.push(index - 1);
      step.reasonCodes = [...new Set([...(step.reasonCodes || []), 'self-verify-serialized'])];
    }
    if (WRITE_KINDS.has(kind)) {
      const previousWrite = body.slice(0, index).findIndex(item => WRITE_KINDS.has(String(item.kind).toLowerCase()) && overlap(item.scope, step.scope));
      if (previousWrite !== -1 && !step.dependsOn.includes(previousWrite)) step.dependsOn.push(previousWrite);
      lastWriter = step.executorId || lastWriter;
    }
  }
  return body.map(step => ({ ...step, dependsOn: [...new Set(step.dependsOn)].filter(item => Number.isInteger(item) && item >= 0).slice(0, 3) }));
}
