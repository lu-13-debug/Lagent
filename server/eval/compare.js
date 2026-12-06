// 对比两份评测报告：同一批任务在两个执行器/两种策略下的通过率与逐任务差异。
// 只读 EvalRecord，不依赖具体执行器，因此确定性套件与真实模型 A/B 共用。
import { summarizeRecords } from './record.js';

const rowsOf = report => (Array.isArray(report) ? report : Array.isArray(report?.records) ? report.records : []);
const keyOf = row => row?.taskId || row?.id || '';
const nameOf = row => row?.name || row?.taskId || row?.id || '';
const categoryOf = row => row?.category || 'code';

function index(report) {
  const map = new Map();
  for (const row of rowsOf(report)) if (keyOf(row)) map.set(keyOf(row), row);
  return map;
}

/**
 * 返回逐任务差异 + 汇总差异。changed 表示两次运行结果不同：
 * improved（A 失败/B 通过）、regressed（A 通过/B 失败）、same（一致）。
 */
export function compareReports(left, right) {
  const a = index(left);
  const b = index(right);
  const ids = [...new Set([...a.keys(), ...b.keys()])].sort();
  const tasks = ids.map(taskId => {
    const leftRow = a.get(taskId) || null;
    const rightRow = b.get(taskId) || null;
    const aPassed = Boolean(leftRow?.passed);
    const bPassed = Boolean(rightRow?.passed);
    const changed = leftRow && rightRow && aPassed !== bPassed
      ? (bPassed ? 'improved' : 'regressed')
      : 'same';
    return {
      taskId,
      name: nameOf(leftRow || rightRow),
      category: categoryOf(leftRow || rightRow),
      a: leftRow ? { passed: aPassed, outcome: leftRow.outcome || (aPassed ? 'passed' : 'failed'), durationMs: leftRow.durationMs || 0 } : null,
      b: rightRow ? { passed: bPassed, outcome: rightRow.outcome || (bPassed ? 'passed' : 'failed'), durationMs: rightRow.durationMs || 0 } : null,
      changed
    };
  });

  const summaryA = summarizeRecords(rowsOf(left));
  const summaryB = summarizeRecords(rowsOf(right));
  const durationA = rowsOf(left).reduce((sum, row) => sum + (Number(row?.durationMs) || 0), 0);
  const durationB = rowsOf(right).reduce((sum, row) => sum + (Number(row?.durationMs) || 0), 0);
  const ratio = (b, a) => (a > 0 ? Number((b / a).toFixed(2)) : null);
  const categories = {};
  for (const category of Object.keys(summaryA.byCategory)) {
    const ca = summaryA.byCategory[category];
    const cb = summaryB.byCategory[category];
    categories[category] = {
      a: ca,
      b: cb,
      passRateDelta: Number((cb.passRate - ca.passRate).toFixed(3))
    };
  }
  return {
    schema: 'lagent.eval.compare/v1',
    tasks,
    summary: {
      a: summaryA,
      b: summaryB,
      passRateDelta: Number((summaryB.passRate - summaryA.passRate).toFixed(3)),
      improved: tasks.filter(item => item.changed === 'improved').length,
      regressed: tasks.filter(item => item.changed === 'regressed').length,
      onlyA: tasks.filter(item => item.a && !item.b).length,
      onlyB: tasks.filter(item => item.b && !item.a).length,
      cost: {
        tokens: { a: summaryA.totalTokens, b: summaryB.totalTokens, delta: summaryB.totalTokens - summaryA.totalTokens, ratio: ratio(summaryB.totalTokens, summaryA.totalTokens) },
        usd: { a: summaryA.totalCostUsd, b: summaryB.totalCostUsd, delta: Number((summaryB.totalCostUsd - summaryA.totalCostUsd).toFixed(6)), ratio: ratio(summaryB.totalCostUsd, summaryA.totalCostUsd) },
        durationMs: { a: durationA, b: durationB, delta: durationB - durationA, ratio: ratio(durationB, durationA) }
      }
    },
    categories
  };
}

export function renderComparison(comparison) {
  const { summary } = comparison;
  const lines = [
    `A: ${summary.a.passed}/${summary.a.total}  passRate ${summary.a.passRate}`,
    `B: ${summary.b.passed}/${summary.b.total}  passRate ${summary.b.passRate}`,
    `Δ passRate ${summary.passRateDelta >= 0 ? '+' : ''}${summary.passRateDelta}  improved ${summary.improved}  regressed ${summary.regressed}`,
    `cost A: ${summary.cost.tokens.a} tok · $${summary.cost.usd.a.toFixed(4)} · ${summary.cost.durationMs.a}ms`,
    `cost B: ${summary.cost.tokens.b} tok · $${summary.cost.usd.b.toFixed(4)} · ${summary.cost.durationMs.b}ms`
  ];
  if (summary.cost.tokens.ratio || summary.cost.durationMs.ratio) {
    lines.push(`B/A：tokens ${summary.cost.tokens.ratio ?? '—'}× · duration ${summary.cost.durationMs.ratio ?? '—'}×`);
  }
  for (const task of comparison.tasks.filter(item => item.changed !== 'same')) {
    lines.push(`  ${task.changed.toUpperCase().padEnd(9)} ${task.category.padEnd(8)} ${task.taskId}`);
  }
  return lines.join('\n');
}
