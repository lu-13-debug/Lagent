// 执行器任务画像：路由不能只看「会不会写代码」，还要知道它在哪跑、能不能碰云端数据、多贵、多慢。
// 缺省值保守：能读代码的 CLI 默认只在本机跑，模型/浏览器默认云端可跑。
const CLOUD_IDS = new Set(['model', 'browser', 'github', 'web-search']);
const OFFICE_IDS = new Set(['workbuddy', 'window']);
const RESEARCH_IDS = new Set(['browser', 'github', 'web-search', 'analysis']);
const CODE_IDS = new Set(['claude-code', 'codex', 'opencode', 'dsh', 'gemini', 'qwen', 'cursor-agent', 'codebuddy', 'qoder', 'iflow', 'kimi']);
const COST = { 'claude-code': 3, codex: 3, model: 2, dsh: 2, workbuddy: 2, opencode: 1, browser: 1, github: 1, 'web-search': 1, analysis: 1, terminal: 0, window: 2 };
const LATENCY = { model: 1, browser: 2, github: 2, 'web-search': 2, terminal: 1, analysis: 1, workbuddy: 2, window: 2 };

const list = (value, allowed, fallback) => {
  const rows = Array.isArray(value) ? value.filter(item => typeof item === 'string' && item.trim()) : [];
  const unique = [...new Set(rows.map(item => item.trim()))];
  return unique.length ? unique : fallback;
};
const tier = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, Math.min(3, Math.round(number))) : fallback;
};

function defaultsFor(id, kind) {
  const cloud = CLOUD_IDS.has(id) || kind === 'model' || kind === 'tool' && CLOUD_IDS.has(id);
  const domains = OFFICE_IDS.has(id) ? ['office', 'desktop'] : RESEARCH_IDS.has(id) ? ['research'] : CODE_IDS.has(id) || kind === 'cli' ? ['code'] : id === 'model' ? ['code', 'office'] : ['code'];
  const deliverables = id === 'model' ? ['docx', 'pptx', 'xlsx', 'pdf', 'web', 'message', 'plan']
    : OFFICE_IDS.has(id) ? ['docx', 'pptx', 'xlsx']
      : id === 'browser' ? ['web']
        : id === 'github' || id === 'web-search' || id === 'analysis' ? ['plan']
          : ['patch'];
  return {
    domains,
    deliverables,
    executionLocation: cloud ? 'cloud' : 'local-node',
    dataBoundary: cloud ? 'cloud-ok' : 'local-only',
    costTier: tier(COST[id], 2),
    latencyTier: tier(LATENCY[id], 2)
  };
}

export function taskProfileOf(executor) {
  const fallback = defaultsFor(executor?.id || '', executor?.kind || '');
  return {
    domains: list(executor?.domains, null, fallback.domains),
    deliverables: list(executor?.deliverables, null, fallback.deliverables),
    executionLocation: ['local-node', 'cloud', 'either'].includes(executor?.executionLocation) ? executor.executionLocation : fallback.executionLocation,
    dataBoundary: ['local-only', 'cloud-ok'].includes(executor?.dataBoundary) ? executor.dataBoundary : fallback.dataBoundary,
    costTier: tier(executor?.costTier, fallback.costTier),
    latencyTier: tier(executor?.latencyTier, fallback.latencyTier)
  };
}
