// 执行器能力表：编排时按「这步需要什么」挑人，而不是让模型瞎点名。
// 与 executors 的 capabilities 字段互补；未知 CLI 也给出保守默认值，避免整张表漏掉本机已装工具。
const CODE_CAPS = { reads: true, writes: true, commands: true, browser: false, github: true, summarize: true, parallelSafe: false };
const EMPTY = Object.freeze({ reads: false, writes: false, commands: false, browser: false, github: false, summarize: false, parallelSafe: false, weight: 0 });

export const CAPABILITY_TABLE = Object.freeze({
  model: { reads: true, writes: true, commands: true, browser: false, github: false, summarize: true, parallelSafe: false, weight: 2, domain: 'docs' },
  'claude-code': { ...CODE_CAPS, weight: 3, domain: 'code' },
  codex: { ...CODE_CAPS, weight: 3, domain: 'code' },
  dsh: { ...CODE_CAPS, weight: 2, domain: 'code' },
  opencode: { ...CODE_CAPS, github: false, weight: 1, domain: 'code' },
  codebuddy: { ...CODE_CAPS, github: false, weight: 2, domain: 'code' },
  qoder: { ...CODE_CAPS, github: false, weight: 2, domain: 'code' },
  iflow: { ...CODE_CAPS, github: false, weight: 1, domain: 'code' },
  kimi: { ...CODE_CAPS, github: false, weight: 1, domain: 'code' },
  gemini: { ...CODE_CAPS, github: false, weight: 2, domain: 'code' },
  qwen: { ...CODE_CAPS, github: false, weight: 1, domain: 'code' },
  'cursor-agent': { ...CODE_CAPS, github: false, weight: 2, domain: 'code' },
  workbuddy: { reads: true, writes: true, commands: false, browser: false, github: false, summarize: true, parallelSafe: false, weight: 2, domain: 'docs' },
  analysis: { reads: true, writes: false, commands: false, browser: false, github: false, summarize: true, parallelSafe: false, weight: 1, domain: 'research' },
  coze: { reads: false, writes: false, commands: false, browser: false, github: false, summarize: true, parallelSafe: true, weight: 1, domain: 'docs' },
  terminal: { reads: true, writes: false, commands: true, browser: false, github: false, summarize: false, parallelSafe: false, weight: 1, domain: 'verify' },
  browser: { reads: false, writes: false, commands: false, browser: true, github: false, summarize: false, parallelSafe: true, weight: 1, domain: 'research' },
  github: { reads: true, writes: false, commands: false, browser: false, github: true, summarize: false, parallelSafe: true, weight: 1, domain: 'research' }
});

export function capabilitiesOf(executorId) {
  return CAPABILITY_TABLE[executorId] || EMPTY;
}

// need 例：{ writes: true, commands: true }；只有写 true 的键才参与匹配。
export function matches(executorId, need = {}) {
  const caps = capabilitiesOf(executorId);
  return Object.keys(need).every(key => (need[key] ? caps[key] === true : true));
}

const DOMAIN_ORDER = {
  code: ['claude-code', 'codex', 'dsh', 'opencode', 'codebuddy', 'qoder', 'iflow', 'kimi', 'cursor-agent', 'model'],
  docs: ['model', 'coze', 'workbuddy', 'dsh', 'codex', 'claude-code'],
  research: ['github', 'browser', 'analysis', 'model'],
  verify: ['model', 'codex', 'claude-code', 'terminal', 'dsh']
};

function orderFor(need = {}, preferred = null) {
  if (Array.isArray(preferred) && preferred.length) return preferred;
  if (need.summarize && !need.writes) return DOMAIN_ORDER.docs;
  if (need.commands && !need.writes) return DOMAIN_ORDER.verify;
  if (need.browser || need.github) return DOMAIN_ORDER.research;
  return DOMAIN_ORDER.code;
}

// 兼容旧调用：默认按任务域偏好、权重排序，不再固定 claude-code。
export function pickExecutor(available, need = {}, preferred = null) {
  const candidates = available.filter(id => matches(id, need));
  if (!candidates.length) return null;
  const order = orderFor(need, preferred);
  const score = id => {
    const index = order.indexOf(id);
    const preference = index === -1 ? 0 : (order.length - index) * 10;
    return preference + capabilitiesOf(id).weight;
  };
  return candidates.slice().sort((left, right) => score(right) - score(left))[0];
}

// 按一组步骤挑人：同一轮里已经用过的执行器降权；只有一个能满足硬需求时复用并留下理由。
export function pickExecutors(available, steps = []) {
  const used = new Set();
  return steps.map(step => {
    const candidates = available.filter(id => matches(id, step?.need || {}));
    if (!candidates.length) return { executorId: null, reasonCodes: ['no-capable'] };
    if (candidates.length === 1) {
      const executorId = candidates[0];
      used.add(executorId);
      return { executorId, reasonCodes: ['only-capable'] };
    }
    const order = orderFor(step?.need || {});
    const score = id => {
      const index = order.indexOf(id);
      return (index === -1 ? 0 : (order.length - index) * 10) + capabilitiesOf(id).weight - (used.has(id) ? 6 : 0);
    };
    const executorId = candidates.slice().sort((left, right) => score(right) - score(left))[0];
    used.add(executorId);
    return { executorId, reasonCodes: used.size === 1 ? ['domain-fit'] : ['diversity'] };
  });
}

// 写的人不验自己：验证步骤和执行过实现的执行器撞车时，换一个能跑命令的人。
export function reassignIndependentVerify(steps = [], available = []) {
  const written = new Set();
  return steps.map(step => {
    const next = { ...step, reasonCodes: [...(step?.reasonCodes || [])] };
    const kind = String(next.kind || '').toLowerCase();
    if ((kind === 'implement' || kind === 'write') && next.executorId) written.add(next.executorId);
    if (kind !== 'verify' || !next.executorId || !written.has(next.executorId)) return next;
    const need = next.need && typeof next.need === 'object' ? next.need : { commands: true };
    const alternatives = available.filter(id => !written.has(id) && matches(id, need));
    const executorId = pickExecutor(alternatives, need);
    if (executorId) {
      next.executorId = executorId;
      next.reasonCodes = [...new Set([...next.reasonCodes, 'independent-verify'])];
    } else {
      next.reasonCodes = [...new Set([...next.reasonCodes, 'self-verify-unavailable'])];
    }
    return next;
  });
}

// 能不能并行：同一轮里两个步骤都不动文件，且互不依赖，才可以同时跑。
export function parallelSafe(executorId) {
  return capabilitiesOf(executorId).parallelSafe === true;
}
