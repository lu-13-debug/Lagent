// 黑板注入：把运行记录切成「已决策 / 未决 / 证据」三栏，按当前步骤和字符预算择优注入。
// 旧实现只取最后 6 条结果再硬截 800 字，失败项和早期决策谁先被砍全看时间顺序。
const FAILURE = /没通过|未通过|不通过|失败|错误|缺少|缺了|没有|找不到|超时|停止/;
const MAX_ITEMS = 4;
const HEADER = '【黑板】';

const charLength = value => [...String(value)].length;

const clean = value => String(value || '').replace(/\s+/g, ' ').trim();

const statusText = status => (status === 'running' ? '进行中' : status === 'failed' ? '失败' : '');

/** 按字符截断一行，超限时给省略号；返回 null 表示连一个字都放不下。 */
function clipLine(line, budget) {
  if (budget <= 0) return null;
  const chars = [...line];
  if (chars.length <= budget) return line;
  if (budget <= 1) return null;
  return `${chars.slice(0, budget - 1).join('')}…`;
}

export function boardBrief(run, { step = null, maxChars = 1200 } = {}) {
  if (!run || !Array.isArray(run.board)) return '';
  if (maxChars <= charLength(HEADER) + 1) return '';
  const entries = run.board.filter(item => item && typeof item.text === 'string' && item.text.trim());
  if (!entries.length) return '';
  const open = entries.filter(item => item.kind === 'check' && FAILURE.test(item.text)).map(item => item.text);
  if (step && Number.isSafeInteger(step.index)) {
    open.push(`当前：第 ${step.index + 1} 步「${step.role || '下一步'}」${statusText(step.status)}`);
  }
  const columns = [
    { title: '已决策', items: entries.filter(item => item.kind === 'decision' || item.kind === 'result').map(item => item.text) },
    { title: '未决', items: open },
    { title: '证据', items: entries.filter(item => item.kind === 'step' || item.kind === 'note' || (item.kind === 'check' && !FAILURE.test(item.text))).map(item => item.text) }
  ];
  if (!columns.some(column => column.items.length)) return '';

  const selected = new Map();
  const render = () => {
    const sections = columns
      .map((column, index) => {
        const lines = selected.get(index);
        return lines && lines.length ? `${column.title}：\n${[...lines].reverse().join('\n')}` : '';
      })
      .filter(Boolean);
    return sections.length ? `${HEADER}\n${sections.join('\n')}` : '';
  };

  // 未决最重要，先占预算；然后是已决策，最后才是证据。
  for (const index of [1, 0, 2]) {
    const column = columns[index];
    if (!column.items.length) continue;
    const lines = [];
    for (let cursor = column.items.length - 1; cursor >= 0 && lines.length < MAX_ITEMS; cursor -= 1) {
      const line = clipLine(`- ${clean(column.items[cursor])}`, 260);
      if (!line) break;
      lines.push(line);
      selected.set(index, [...lines]);
      if (charLength(render()) > maxChars) {
        lines.pop();
        if (lines.length) selected.set(index, [...lines]);
        else selected.delete(index);
        break;
      }
    }
  }
  return render();
}
