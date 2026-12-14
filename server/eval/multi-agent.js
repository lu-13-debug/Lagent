// 多 Agent 固定对照：四档任务各跑一遍路由/组队/验收，指标写入现有 eval 报告。
// 只用确定性输入与脚本化回执，保证同一提交两次结果一致；不写提示词全文与绝对路径。
import { createHash } from 'node:crypto';
import { analyzeTask } from '../work/task-analyzer.js';
import { buildTeam } from '../work/team-builder.js';
import { createEvalRecord, reportOf } from './record.js';

const agent = (id, extra = {}) => ({
  id, name: id, kind: 'cli', health: 'available', capabilities: ['reads', 'writes', 'commands'],
  permissions: { allowed: true }, domains: ['code'], deliverables: ['patch'],
  executionLocation: 'local-node', dataBoundary: 'local-only', costTier: 1, latencyTier: 1,
  reliability: { successRate: 0.9 },
  ...extra
});

const ROSTER = Object.freeze([
  agent('claude-code', { costTier: 3 }),
  agent('codex', { costTier: 2 }),
  agent('dsh', { costTier: 2 }),
  agent('model', { kind: 'model', domains: ['code', 'office'], deliverables: ['docx', 'patch'], executionLocation: 'cloud', dataBoundary: 'cloud-ok' })
]);

export const MULTI_AGENT_TASKS = Object.freeze([
  { id: 'task-easy', name: '字节格式化', goal: '实现 formatBytes 函数并补一个单测', category: 'code', verify: 'npm test' },
  { id: 'task-medium', name: '待办删除', goal: '给待办列表增加删除功能，更新测试', category: 'code', verify: 'npm test' },
  { id: 'task-hard', name: '短链接库', goal: '做一个短链接库：实现接口、写测试并补 README', category: 'code', verify: 'npm test' },
  { id: 'task-vague', name: '记账网页', goal: '帮我做个记账网页', category: 'docs', verify: 'npm test' }
]);

const DURATION = { implement: 1200, document: 700, verify: 300, all: 900 };
const TOKENS = { implement: 4200, document: 1800, verify: 900, all: 3000 };
const receiptFor = task => ({
  command: task.verify,
  exitCode: 0,
  outputDigest: createHash('sha256').update(`${task.id}|${task.verify}|exit=0`).digest('hex'),
  at: '2026-12-13T00:00:00.000Z'
});

function wallClock(steps) {
  const finish = new Map();
  return steps.reduce((longest, step) => {
    const start = Math.max(0, ...(step.dependsOn || []).map(index => finish.get(index) || 0));
    const end = start + (DURATION[step.role] || 900);
    finish.set(step.index, end);
    return Math.max(longest, end);
  }, 0);
}

function scenario(task) {
  const analysis = analyzeTask({ goal: task.goal, executors: ROSTER.map(item => item.id) });
  const team = buildTeam({ goal: task.goal, analysis, roster: ROSTER });
  const roles = team.agents.length ? team.agents : [{ role: 'all', executorId: 'model', scope: [], deliverable: analysis.deliverable || 'patch' }];
  const implement = roles.find(item => item.role === 'implement' || item.role === 'all');
  const verify = roles.find(item => item.role === 'verify') || null;
  const steps = roles.map((item, index) => ({
    index,
    executorId: item.executorId,
    role: item.role,
    scope: item.scope || [],
    deliverable: item.deliverable || 'plan',
    dependsOn: item.role === 'verify' ? [0] : []
  }));
  const implementers = new Set(steps.filter(step => step.role === 'implement' || step.role === 'all').map(step => step.executorId));
  const verifiers = new Set(steps.filter(step => step.role === 'verify').map(step => step.executorId));
  const selfVerify = [...verifiers].some(id => implementers.has(id));
  const acceptance = receiptFor(task);
  const passed = !team.downgraded
    && Boolean(implement && verify)
    && new Set(steps.map(step => step.executorId)).size >= 2
    && !selfVerify
    && acceptance.exitCode === 0;
  return {
    task,
    analysis,
    team,
    steps,
    metrics: {
      distinctExecutors: new Set(steps.map(step => step.executorId)).size,
      parallelWallMs: wallClock(steps),
      totalTokens: steps.reduce((sum, step) => sum + (TOKENS[step.role] || 0), 0),
      acceptancePassRate: acceptance.exitCode === 0 ? 1 : 0,
      selfVerifyRate: selfVerify ? 1 : 0,
      fallbackRate: team.downgraded ? 1 : 0
    },
    acceptance,
    passed: task.id === 'task-hard'
      ? passed && steps.map(step => step.executorId).filter(id => id !== 'model').length >= 2 && acceptance.command === 'npm test'
      : Boolean(implement)
  };
}

export function runMultiAgentEval(tasks = MULTI_AGENT_TASKS) {
  const rows = tasks.map(task => {
    const result = scenario(task);
    const record = createEvalRecord({
      task,
      passed: result.passed,
      status: result.passed ? 'completed' : 'failed',
      durationMs: result.metrics.parallelWallMs,
      trajectory: result.steps.map(step => ({ step: step.index, executor: step.executorId, status: result.passed ? 'done' : 'failed' })),
      acceptance: result.acceptance,
      cost: { tokens: result.metrics.totalTokens },
      mode: 'multi-agent'
    });
    const diagnosis = result.passed ? null
      : result.team.downgraded ? 'routing/fallback'
        : result.metrics.selfVerifyRate > 0 ? 'acceptance/self-verify'
          : result.metrics.distinctExecutors < 2 ? 'dispatch/diversity'
            : 'acceptance/receipt';
    return { ...record, id: `multi-${task.id}`, metrics: result.metrics, receipt: result.acceptance, diagnosis };
  });
  const report = reportOf(rows);
  report.summary.metrics = {
    averageDistinctExecutors: Number((rows.reduce((sum, row) => sum + row.metrics.distinctExecutors, 0) / rows.length).toFixed(2)),
    totalWallMs: rows.reduce((sum, row) => sum + row.metrics.parallelWallMs, 0),
    selfVerifyRate: Number((rows.reduce((sum, row) => sum + row.metrics.selfVerifyRate, 0) / rows.length).toFixed(3)),
    fallbackRate: Number((rows.reduce((sum, row) => sum + row.metrics.fallbackRate, 0) / rows.length).toFixed(3))
  };
  return { results: rows, summary: report.summary, report };
}
