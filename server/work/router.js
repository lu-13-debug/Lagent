import { routingPreferenceOf } from './routing-learn.js';

// 任务级路由：硬约束 → 打分 → 置信度 → 回退。
// 只做选择与解释，不派工单、不改审批；高风险仍然交给人。
const DOMAIN_FIT = (agent, domain) => {
  const domains = Array.isArray(agent.domains) ? agent.domains : [];
  if (domain === 'mixed') return domains.includes('code') || domains.includes('office') ? 1 : 0;
  if (domain === 'code' && domains.includes('code')) return domains.includes('office') ? 0.9 : 1;
  return domains.includes(domain) ? 1 : 0;
};
const DELIVERABLE_FIT = (agent, analysis) => {
  const deliverables = Array.isArray(agent.deliverables) ? agent.deliverables : [];
  if (deliverables.includes(analysis.deliverable)) return 1;
  if (analysis.deliverable === 'patch' && (agent.domains || []).includes('code')) return 0.8;
  if (['docx', 'pptx', 'xlsx', 'pdf'].includes(analysis.deliverable) && (agent.domains || []).includes('office')) return 0.8;
  return 0;
};

function capabilityOk(agent, required = []) {
  const capabilities = new Set(agent.capabilities || []);
  return required.every(need => {
    if (need === 'reads') return capabilities.has('reads') || capabilities.has('read') || capabilities.has('code');
    if (need === 'writes') return capabilities.has('writes') || capabilities.has('write') || capabilities.has('code');
    if (need === 'commands') return capabilities.has('commands') || capabilities.has('terminal') || capabilities.has('code');
    if (need === 'browser') return capabilities.has('browser') || capabilities.has('search');
    if (need === 'office') return (agent.domains || []).includes('office');
    return capabilities.has(need);
  });
}

function locationOk(agent, project = {}) {
  if (project.dataBoundary === 'local-only' && agent.executionLocation === 'cloud') return 'data-boundary';
  if (project.remote === true && agent.executionLocation === 'local-node') return 'data-boundary';
  return '';
}

function namedIn(goal, roster) {
  const text = String(goal || '');
  return roster.find(agent => {
    const id = String(agent.id || '');
    if (!id) return false;
    return new RegExp(`(^|[\\s，,。.:：])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[\\s，,。.:：])`, 'i').test(text);
  })?.id || '';
}

function scoreOf(agent, analysis, policy = {}, remembered = '', learned = []) {
  const success = Number.isFinite(agent.reliability?.successRate) ? agent.reliability.successRate : 0.5;
  const preferred = Array.isArray(policy.preferredExecutors) ? policy.preferredExecutors : [];
  const index = preferred.indexOf(agent.id);
  const preference = remembered === agent.id ? 1 : index === -1 ? 0 : Math.max(0, 1 - index * 0.1);
  const learnedIndex = Array.isArray(learned) ? learned.indexOf(agent.id) : -1;
  const learnedPreference = learnedIndex === -1 ? 0 : Math.max(0, 1 - learnedIndex * 0.1);
  const cost = 1 - Math.max(0, Math.min(3, Number(agent.costTier) || 0)) / 3;
  const latency = 1 - Math.max(0, Math.min(3, Number(agent.latencyTier) || 0)) / 3;
  return 0.30 * DOMAIN_FIT(agent, analysis.domain)
    + 0.25 * DELIVERABLE_FIT(agent, analysis)
    + 0.20 * success
    + (learnedIndex === -1 ? 0.10 * preference : 0.20 * learnedPreference)
    + 0.075 * cost
    + 0.075 * latency;
}

export function routeTask({ goal = '', analysis = {}, roster = [], project = null, policy = {}, nodes = [], askThreshold = 0.55, learnedPreferred = [] } = {}) {
  const risk = analysis.risk || 'read-only';
  const requiresApproval = ['external-send', 'destructive'].includes(risk);
  const reasonCodes = new Set();
  // 节点列表来自 node-hub：字段是 nodeId 且只在已连接时出现；项目绑定的节点查不到就按离线等它。
  const node = project?.nodeId && Array.isArray(nodes) ? nodes.find(item => (item.id || item.nodeId) === project.nodeId) : null;
  if (project?.nodeId && Array.isArray(nodes) && (!node || node.status === 'offline' || node.online === false)) {
    return { chosenExecutor: null, candidates: [], confidence: 0, reasonCodes: ['node-offline'], requiresApproval, waitingNode: true, ask: '这台电脑当前离线，任务会等它上线后继续。' };
  }
  const remembered = routingPreferenceOf(project, analysis);
  const allowed = Array.isArray(policy.allowedExecutors) && policy.allowedExecutors.length ? new Set(policy.allowedExecutors) : null;
  const usable = roster.filter(agent => agent.health === 'available' && agent.permissions?.allowed !== false && (!allowed || allowed.has(agent.id)));
  const named = namedIn(goal, usable) || (typeof policy.pinnedExecutor === 'string' ? policy.pinnedExecutor : '');
  if (named) {
    const agent = usable.find(item => item.id === named);
    if (agent) {
      const confidence = Math.min(0.95, Math.max(analysis.confidence || 0.5, 0.9));
      return { chosenExecutor: agent.id, candidates: [{ executorId: agent.id, score: 1 }], confidence, reasonCodes: ['user-named'], requiresApproval, waitingNode: false, ask: null };
    }
  }
  let candidates = usable.filter(agent => {
    if (!capabilityOk(agent, analysis.requiredCapabilities)) return false;
    const location = locationOk(agent, project || {});
    if (location) { reasonCodes.add(location); return false; }
    return true;
  });
  if (!candidates.length) {
    // 能力不匹配时只升级一次：用 model 兜底，而不是默认 claude-code。
    const model = usable.find(agent => agent.id === 'model' && !locationOk(agent, project || {}));
    if (model) {
      reasonCodes.add('upgrade-model');
      const confidence = Math.max(0.35, Math.min(0.6, (analysis.confidence || 0.5) * 0.7));
      return { chosenExecutor: model.id, candidates: [{ executorId: model.id, score: 0.5 }], confidence, reasonCodes: [...reasonCodes], requiresApproval, waitingNode: false, ask: analysis.ask || null };
    }
    reasonCodes.add('no-candidate');
    return { chosenExecutor: null, candidates: [], confidence: 0, reasonCodes: [...reasonCodes], requiresApproval, waitingNode: false, ask: analysis.ask || '没有可用执行器，请先配置 Agent。' };
  }
  const scored = candidates
    .map(agent => ({ executorId: agent.id, score: Math.round(scoreOf(agent, analysis, policy, remembered, learnedPreferred) * 1000) / 1000, agent }))
    .sort((left, right) => right.score - left.score || left.agent.costTier - right.agent.costTier);
  // 前两名分差很小且成本不同时，选更便宜、可回滚的那个。
  if (scored.length > 1 && scored[0].score - scored[1].score < 0.08 && scored[1].agent.costTier < scored[0].agent.costTier) {
    [scored[0], scored[1]] = [scored[1], scored[0]];
    reasonCodes.add('low-cost-tie');
  }
  const top = scored[0];
  if (remembered && top.agent.id === remembered) reasonCodes.add('remembered-choice');
  if (DOMAIN_FIT(top.agent, analysis.domain) >= 0.9) reasonCodes.add('domain-fit');
  if (DELIVERABLE_FIT(top.agent, analysis) >= 0.8) reasonCodes.add('deliverable-fit');
  if (Number.isFinite(top.agent.reliability?.successRate)) reasonCodes.add('project-success');
  const confidence = Math.round(Math.min(0.95, Math.max(0.1, (analysis.confidence ?? 0.5) * 0.6 + top.score * 0.4)) * 100) / 100;
  const threshold = Math.max(0.45, Math.min(0.7, Number(askThreshold) || 0.55));
  const ask = confidence < threshold ? (analysis.ask || '我不太确定该交给谁，确认一下交付物再继续？') : null;
  return {
    chosenExecutor: top.executorId,
    candidates: scored.map(({ executorId, score }) => ({ executorId, score })),
    confidence,
    reasonCodes: [...reasonCodes],
    requiresApproval,
    waitingNode: false,
    ask
  };
}
