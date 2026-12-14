// 自动组队：按任务域和交付物挑 1–3 个互补执行器；只有一个人能用时老实降级。
// 只有 Agent 能进团队：终端、浏览器、GitHub 这类工具由 Agent 自己调用，
// 把它们摆进协作名单会让「实现」角色落到 terminal 上，派单直接报参数错误。
const usableOf = (roster, exclude = []) => {
  const blocked = new Set(exclude);
  return (Array.isArray(roster) ? roster : []).filter(agent =>
    agent?.health === 'available'
    && agent.permissions?.allowed !== false
    && agent.category !== 'tool'
    && !blocked.has(agent.id));
};

function reasonOf(agent, role) {
  const success = Number.isFinite(agent.reliability?.successRate) ? `近况成功率 ${Math.round(agent.reliability.successRate * 100)}%` : '暂无历史成功率';
  return `${role}：${agent.id} 能力匹配（${(agent.capabilities || []).join('/') || '通用'}），成本档 ${agent.costTier ?? '?'}/3，${success}`;
}
const pick = (pool, predicate) => pool.find(predicate) || pool[0] || null;

export function buildTeam({ goal = '', analysis = {}, roster = [], maxMembers = 3, exclude = [] } = {}) {
  const usable = usableOf(roster, exclude);
  if (usable.length < 2 || maxMembers < 2) {
    const only = usable[0] || null;
    return {
      downgraded: true,
      message: usable.length
        ? '只检测到 1 个可用执行器，多 Agent 未启用'
        : exclude.length ? '没有可用的协作 Agent，多 Agent 未启用' : '没有可用执行器，多 Agent 未启用',
      agents: only ? [{ role: 'all', executorId: only.id, scope: [], deliverable: analysis.deliverable || 'plan', verify: '', reason: reasonOf(only, '独自完成') }] : []
    };
  }
  const domain = analysis.domain || 'code';
  const implementer = pick(usable, agent => (agent.domains || []).includes('code') && (agent.deliverables || []).includes('patch'));
  // 没有办公能力就不硬塞给普通代码 Agent：交给 Lagent 的写文档工具兜底。
  const writer = usable.filter(agent => agent.id !== implementer?.id).find(agent => (agent.domains || []).includes('office') || (agent.deliverables || []).includes('docx')) || null;
  // 验收者不能同时是任何 work 角色的执行者；没有 commands 能力也可以做交叉验收。
  const plannedWorkers = [
    domain !== 'office' ? implementer?.id : '',
    domain !== 'code' ? writer?.id : ''
  ].filter(Boolean);
  const verifierPool = usable.filter(agent => !plannedWorkers.includes(agent.id));
  const verifier = pick(verifierPool, agent => (agent.capabilities || []).includes('commands')) || pick(usable, agent => (agent.capabilities || []).includes('commands'));
  const planned = [];
  if (domain !== 'office' && implementer) planned.push({ role: 'implement', executorId: implementer.id, scope: ['src/**'], deliverable: 'patch', verify: '', reason: reasonOf(implementer, '实现') });
  if (domain !== 'code' && writer) planned.push({ role: 'document', executorId: writer.id, scope: ['docs/**'], deliverable: analysis.deliverable || 'docx', verify: '', reason: reasonOf(writer, '文档') });
  if (verifier) planned.push({ role: 'verify', executorId: verifier.id, scope: [], deliverable: 'plan', verify: 'npm test', reason: reasonOf(verifier, '验收') });
  const unique = [];
  for (const item of planned) if (!unique.some(existing => existing.role === item.role)) unique.push(item);
  if (unique.length < 2 || new Set(unique.map(item => item.executorId)).size < 2) {
    const only = usable[0];
    return { downgraded: true, message: '角色都只能落到同一个执行器，多 Agent 未启用', agents: [{ role: 'all', executorId: only.id, scope: [], deliverable: analysis.deliverable || 'plan', verify: '', reason: reasonOf(only, '独自完成') }] };
  }
  return { downgraded: false, message: '', agents: unique.slice(0, Math.min(3, maxMembers)) };
}
