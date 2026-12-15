// 真实模型评测：同一个任务集分别交给真实 Agent 执行，产出与确定性评测相同的
// `lagent.eval/v1` 记录，方便直接用 scripts/eval-ab.mjs 对比。
// `relay` 模式在第一个 Agent 交付后再开一个独立会话复核/修复，用于同模型下单 Agent
// 与「两段式多 Agent」的对比；两段各自计费、各自留轨迹。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store.js';
import { createWorkEngine } from '../work/engine.js';
import { createExecutorRegistry } from '../work/executors/index.js';
import { claudeCodeExecutor } from '../work/executors/claude-code.js';
import { localAgentExecutor, LOCAL_AGENT_IDS } from '../work/executors/local-agent.js';
import { scriptedExecutor } from './tasks.js';
import { createEvalRecord, reportOf, summarizeRecords } from './record.js';
import { LIVE_TASKS } from './live.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const TERMINAL = new Set(['completed', 'failed', 'blocked', 'cancelled']);
const RELAY_SUFFIX = '\n\n上一轮 Agent 已经尝试完成这个任务。请先检查当前目录的交付物：不满足要求就修改或补齐；已经满足就不要改动。不要运行命令，验收由外层执行。';
const REVIEW_SUFFIX = '\n\n另一个 Agent 已经尝试完成这个任务。请先检查当前目录的交付物：不满足要求就修改或补齐；已经满足就不要改动。不要运行命令，验收由外层执行。';

async function until(check, { timeoutMs = 60000, intervalMs = 500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) return null;
    await sleep(intervalMs);
  }
}

export function liveExecutorIds() {
  return ['claude-code', ...LOCAL_AGENT_IDS, 'scripted'];
}

function buildExecutor(id, { store, cwd, timeoutMs }) {
  if (id === 'scripted') return scriptedExecutor({ workspace: cwd, id: 'terminal' });
  if (id === 'claude-code') return claudeCodeExecutor({ store, cwd, timeoutMs });
  if (LOCAL_AGENT_IDS.includes(id)) return localAgentExecutor(id, { store, cwd, timeoutMs });
  throw new Error(`不支持的评测执行器：${id}（可用：${liveExecutorIds().join('、')}）`);
}

export function defaultTeammate(executorId) {
  return executorId === 'opencode' ? 'claude-code' : 'opencode';
}

// 显式写了 steps 的任务按原分工跑；其余 30 条任务自动拆成「主执行 + 另一执行器复核」两步。
export function teamStepsFor(task, { executorId = 'claude-code', teammateId = '' } = {}) {
  if (Array.isArray(task?.steps) && task.steps.length) return task.steps;
  const reviewer = teammateId || defaultTeammate(executorId);
  return [
    { executorId, text: task.goal },
    {
      executorId: reviewer,
      dependsOn: [0],
      text: `${task.goal}${REVIEW_SUFFIX}`,
      ...(task.verify ? { verify: task.verify } : {})
    }
  ];
}

export function writeSeed(workDir, seed) {
  if (!seed || typeof seed !== 'object') return;
  for (const [relative, content] of Object.entries(seed)) {
    const target = path.resolve(workDir, relative);
    if (target !== workDir && !target.startsWith(workDir + path.sep)) throw new Error(`评测 seed 越界：${relative}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, String(content ?? ''), 'utf8');
  }
}

function cleanup(directory) {
  try { fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* 临时目录留给系统清理 */ }
}

/**
 * 跑一组真实任务。每次运行使用独立 store 与独立工作目录，任务之间不共享文件与会话。
 * `executorId: 'scripted'` 用于本地 dry-run 与测试，不调用任何模型。
 */
export async function runLiveEval({
  tasks = LIVE_TASKS,
  executorId = 'claude-code',
  relay = false,
  relayExecutorId = executorId,
  team = false,
  teammateId = '',
  root = os.tmpdir(),
  model = '',
  maxTurns = 12,
  timeoutMs = 240000,
  intervalMs = 500,
  executorFactory = buildExecutor
} = {}) {
  if (relay && executorId === 'scripted') throw new Error('scripted 是 dry-run 执行器，不支持 relay');
  if (team && executorId === 'scripted') throw new Error('scripted 是 dry-run 执行器，不支持 team');
  if (relay && team) throw new Error('relay 与 team 只能选一种');
  const results = [];
  const records = [];
  // 反污染：评测不继承用户的记忆层与 MCP 配置，只保留执行器所需的环境变量。
  const environment = {
    ...process.env,
    LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1',
    LAGENT_EVAL_ISOLATED: '1',
    LAGENT_MEMORY_LAYERS: '0'
  };
  delete environment.LAGENT_EVAL_MCP_SERVERS;
  const engineIdOf = id => (id === 'scripted' ? 'terminal' : id);
  const metaIds = new Set();

  for (const task of tasks) {
    const dataDir = fs.mkdtempSync(path.join(root, 'lagent-live-data-'));
    const workDir = fs.mkdtempSync(path.join(root, 'lagent-live-work-'));
    writeSeed(workDir, task.seed);
    const store = new Store(dataDir);
    const teamSteps = team ? teamStepsFor(task, { executorId, teammateId }) : [];
    const runIds = team
      ? [...new Set(teamSteps.map(step => step.executorId || executorId))]
      : [...new Set([executorId, ...(relay ? [relayExecutorId] : [])])];
    for (const id of runIds) metaIds.add(id);
    const executors = runIds.map(id => executorFactory(id, { store, cwd: workDir, timeoutMs }));
    const engine = createWorkEngine(store, createExecutorRegistry(executors), () => {}, {
      workspace: workDir,
      env: environment,
      policy: { permission: 'workspace', allowedExecutors: [...new Set(runIds.map(engineIdOf))] }
    });
    const startedAt = new Date().toISOString();
    const startedMs = Date.now();
    let ticket = null;
    let acceptance = null;
    let trajectory = [];
    let error = null;
    let tokens = 0;
    let usd = 0;

    const runStep = async ({ step, executor, goal, verify }) => {
      let projectChatId = '';
      if (executor !== 'scripted') {
        if (!workDirProject) throw new Error('评测项目尚未导入');
        projectChatId = engine.createProjectChat(workDirProject.id, { executorId: engineIdOf(executor), title: `Eval ${task.id} #${step + 1}`.slice(0, 60) }).chat.id;
      }
      const executorInput = executor === 'scripted'
        ? { actions: task.actions }
        : { maxTurns, timeoutMs, ...(model ? { model } : {}) };
      let current = engine.command({
        text: goal,
        executorId: engineIdOf(executor),
        ...(projectChatId ? { projectChatId } : {}),
        executorInput,
        ...(verify ? { verify } : {})
      });
      const settled = await until(() => {
        const detail = engine.detail(current.id);
        current = detail.ticket;
        if (current.acceptance) { acceptance = current.acceptance; return current; }
        if (!verify && TERMINAL.has(current.status)) return current;
        if (['failed', 'blocked', 'cancelled'].includes(current.status)) return current;
        return null;
      }, { intervalMs, timeoutMs: timeoutMs + 60000 });
      if (!settled) error = '等待任务结束超时';
      ticket = current;
      trajectory.push({ step, executor: engineIdOf(executor), status: current?.status || 'missing' });
      const trace = engine.ticketTrace(current.id).summary;
      tokens += trace.tokens || 0;
      usd += trace.cost || 0;
      return current;
    };

    let workDirProject = null;
    const mode = team ? `team:${runIds.join('+')}` : relay ? `live:${executorId}+${relayExecutorId}` : `live:${executorId}`;
    try {
      if (executorId !== 'scripted' || team) workDirProject = engine.importProject({ path: workDir, name: `eval-${task.id}`.slice(0, 80) }).project;
      if (team) {
        const planned = engine.plan({
          goal: task.goal,
          projectId: workDirProject.id,
          autoRun: true,
          steps: teamSteps.map(step => ({
            executorId: step.executorId || executorId,
            text: step.text,
            dependsOn: Array.isArray(step.dependsOn) ? step.dependsOn : [],
            ...(Array.isArray(step.scope) ? { scope: step.scope } : {}),
            ...(step.verify ? { verify: step.verify } : {})
          }))
        });
        const settled = await until(() => planned.steps.every(step => {
          const current = engine.detail(step.ticketId)?.ticket;
          if (!current) return false;
          if (current.acceptance) return true;
          // 有验收的步骤 completed 之后还要等自动验收，不能提前判结束。
          if (teamSteps[step.index]?.verify && !['failed', 'blocked', 'cancelled'].includes(current.status)) return false;
          return TERMINAL.has(current.status);
        }), { intervalMs, timeoutMs: timeoutMs * 2 + 60000 });
        if (!settled) error = '等待团队任务结束超时';
        for (const step of planned.steps) {
          const current = engine.detail(step.ticketId)?.ticket;
          trajectory.push({ step: step.index, executor: step.executorId, status: current?.status || 'missing' });
          const trace = engine.ticketTrace(step.ticketId).summary;
          tokens += trace.tokens || 0;
          usd += trace.cost || 0;
        }
        const last = planned.steps[planned.steps.length - 1];
        ticket = engine.detail(last.ticketId)?.ticket || null;
        acceptance = ticket?.acceptance || null;
      } else {
        await runStep({ step: 0, executor: executorId, goal: task.goal, verify: relay ? null : task.verify });
        if (relay) await runStep({ step: 1, executor: relayExecutorId, goal: `${task.goal}${RELAY_SUFFIX}`, verify: task.verify });
      }
      const passed = Boolean(await task.expect({ dir: workDir, engine, ticket, acceptance }));
      const record = createEvalRecord({
        task, passed, status: ticket?.status, durationMs: Date.now() - startedMs,
        trajectory, acceptance, error, mode,
        startedAt, finishedAt: new Date().toISOString(),
        cost: { tokens, usd }
      });
      results.push({
        id: task.id, name: task.name, category: record.category, deliverable: record.deliverable,
        passed, status: ticket?.status || null, durationMs: record.durationMs,
        tokens: record.cost.tokens, usd: record.cost.usd, record
      });
      records.push(record);
    } catch (caught) {
      error = caught?.message || String(caught);
      const record = createEvalRecord({
        task, passed: false, status: ticket?.status, durationMs: Date.now() - startedMs,
        trajectory, acceptance, error, mode,
        startedAt, finishedAt: new Date().toISOString(), cost: { tokens, usd }
      });
      results.push({
        id: task.id, name: task.name, category: record.category, deliverable: record.deliverable,
        passed: false, status: ticket?.status || null, durationMs: record.durationMs, error, record
      });
      records.push(record);
    } finally {
      engine.close();
      store.close();
      cleanup(dataDir);
      cleanup(workDir);
    }
  }
  const summary = summarizeRecords(records);
  return {
    results, records, summary, report: reportOf(records),
    meta: {
      executorId, relay, team, ...(team && teammateId ? { teammateId } : {}), ...(relay ? { relayExecutorId } : {}),
      model: model || 'default', maxTurns, timeoutMs,
      mode: team ? `team:${[...metaIds].join('+')}` : relay ? `live:${executorId}+${relayExecutorId}` : `live:${executorId}`
    }
  };
}
