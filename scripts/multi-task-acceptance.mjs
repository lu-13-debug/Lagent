#!/usr/bin/env node
// 多 Agent 实际任务验收：对着正在运行的 Lagent 本地服务（默认 127.0.0.1:3001），
// 用 multi + autoTeam 连跑「代码 / 办公 / 混合」三类任务，输出每步执行器与证据。
//
//   node scripts/multi-task-acceptance.mjs                 # 只派单，不调用模型（默认）
//   node scripts/multi-task-acceptance.mjs --run           # 真实执行（会消耗模型额度）
//   node scripts/multi-task-acceptance.mjs --run --only mixed
//   node scripts/multi-task-acceptance.mjs --run --deny claude-code
//   node scripts/multi-task-acceptance.mjs --run --strict-fallback
//
// --deny 会临时把执行器移出 allowedExecutors（结束后恢复），用来验证
// 「没有 claude-code 时多 Agent 仍能工作」，而不是所有活都落到它身上。
// --strict-fallback 会把任何回退提示都算失败；默认只拦真正的单 Agent 降级。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkMixedDocx } from './lib/mixed-docx-check.mjs';

const argv = process.argv.slice(2);
const option = (name, fallback = '') => {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  return value && !value.startsWith('--') ? value : fallback;
};
const flag = name => argv.includes(name);

const base = option('--base', process.env.LAGENT_BASE || 'http://127.0.0.1:3001').replace(/\/$/, '');
const run = flag('--run');
const strictFallback = flag('--strict-fallback');
const only = option('--only', '');
const deny = option('--deny', '').split(',').map(item => item.trim()).filter(Boolean);
const timeoutMs = Number(option('--timeout-ms', '1200000'));
const pollMs = Number(option('--poll-ms', '1500'));
const jsonOut = option('--json', '');
const workspace = option('--workspace', '') || fs.mkdtempSync(path.join(os.tmpdir(), 'lagent-multi-acceptance-work-'));

const TASKS = [
  {
    id: 'code',
    text: '在项目里新增一个纯函数 slugify(text)：转小写、空格转连字符、去掉非字母数字；同时补一个覆盖中文/空串/连续空格的单元测试，并运行测试。',
    expect: ['slugify', '测试']
  },
  {
    id: 'office',
    text: '根据当前项目写一份 3 页的项目周报（docx）和一份 5 页的汇报 PPT（pptx），包含本周进展、风险、下周计划。',
    expect: ['docx', 'pptx']
  },
  {
    id: 'mixed',
    text: '先阅读 README 和 package.json，列出这个项目的 3 个核心能力；然后写一份 2 页的能力说明文档（docx），并给其中一个能力补一条最小可运行的示例代码和测试。',
    expect: ['docx', '示例', '测试']
  }
];

const terminal = new Set(['completed', 'failed', 'blocked', 'cancelled', 'awaiting_review']);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function api(path, init = {}) {
  const response = await fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers || {}) }
  });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 400) }; }
  if (!response.ok) {
    const message = body?.error || body?.message || `HTTP ${response.status}`;
    throw new Error(`${init.method || 'GET'} ${path} -> ${message}`);
  }
  return body;
}

const asArray = value => Array.isArray(value) ? value : [];

async function roster() {
  const data = await api('/api/work/agents/roster');
  return asArray(data.agents);
}

async function waitPlan(planId) {
  const deadline = Date.now() + timeoutMs;
  let plan = null;
  for (;;) {
    const data = await api(`/api/work/plans/${planId}`);
    plan = data.plan;
    const steps = asArray(plan?.steps);
    if (!steps.length) throw new Error('计划没有步骤');
    const details = await Promise.all(steps.map(step => api(`/api/work/tickets/${step.ticketId}`).catch(() => null)));
    const done = details.every(detail => {
      const ticket = detail?.ticket;
      if (!ticket) return false;
      if (ticket.status === 'awaiting_review') return true;
      return terminal.has(ticket.status);
    }) && details.every(detail => {
      const ticket = detail?.ticket;
      if (!ticket || ticket.role !== 'verify') return true;
      if (['failed', 'blocked', 'cancelled'].includes(ticket.status)) return true;
      return Boolean(ticket.acceptance);
    });
    if (done) return { plan, details };
    if (Date.now() > deadline) {
      const latest = (await api(`/api/work/plans/${planId}`)).plan;
      if (latest?.status === 'completed') {
        const latestDetails = await Promise.all(asArray(latest.steps).map(step => api(`/api/work/tickets/${step.ticketId}`).catch(() => null)));
        return { plan: latest, details: latestDetails };
      }
      return { plan, details, timedOut: true };
    }
    await sleep(pollMs);
  }
}

function acceptanceOf(ticket) {
  const acceptance = ticket?.acceptance;
  if (!acceptance) return ticket?.role === 'verify' ? '完成但未验证' : '—';
  if (acceptance.passed === true || acceptance.status === 'passed') return '通过';
  if (acceptance.status === 'unverified') return '完成但未验证';
  if (acceptance.passed === false || acceptance.status === 'failed') return '未通过';
  return typeof acceptance.status === 'string' ? acceptance.status : '已验收';
}

function spanOf(detail) {
  const assignment = asArray(detail?.assignments).at(-1);
  const start = Date.parse(assignment?.startedAt || detail?.ticket?.createdAt || '') || 0;
  const end = Date.parse(assignment?.endedAt || '') || 0;
  return { start, end, durationMs: start && end ? Math.max(0, end - start) : null };
}

async function runTask(task, allAgents, projectId) {
  const kindOf = new Map(allAgents.map(agent => [agent.id, agent.category || (['model', 'cli', 'window'].includes(agent.kind) ? 'agent' : 'tool')]));
  const { conversation } = await api('/api/work/conversations', {
    method: 'POST',
    body: JSON.stringify({ title: `多任务验收 · ${task.id}`, goal: task.text, agentIds: ['model'], ...(projectId ? { projectId } : {}) })
  });
  const startedMs = Date.now();
  const result = await api(`/api/work/conversations/${conversation.id}/messages`, {
    method: 'POST',
    body: JSON.stringify({
      text: task.text,
      mode: 'multi',
      agentIds: ['model'],
      autoTeam: true,
      autoRun: run
    })
  });
  const tickets = asArray(result.tickets);
  const planId = tickets[0]?.planId;
  const out = {
    id: task.id,
    conversationId: conversation.id,
    turnId: result.turn?.id,
    startedAt: new Date(startedMs).toISOString(),
    participants: result.turn?.agentIds || [],
    notice: result.turn?.notice || '',
    tickets: tickets.map(ticket => ({ id: ticket.id, executor: ticket.executor, status: ticket.status, role: ticket.role || '' })),
    steps: [], timedOut: false, error: ''
  };
  if (!planId) {
    out.error = '没有生成计划（可能被降级为单 Agent）';
    return out;
  }
  try {
    if (run) {
      const { plan, details, timedOut } = await waitPlan(planId);
      out.timedOut = Boolean(timedOut);
      out.steps = asArray(plan.steps).map((step, index) => {
        const detail = details[index];
        const ticket = detail?.ticket || {};
        const span = spanOf(detail);
        return {
          index: step.index,
          executor: step.executorId,
          role: step.role,
          scope: step.scope || [],
          dependsOn: step.dependsOn || [],
          category: kindOf.get(step.executorId) || 'unknown',
          status: ticket.status || 'missing',
          acceptance: acceptanceOf(ticket),
          acceptanceStatus: ticket.acceptance?.status || '',
          acceptancePassed: ticket.acceptance?.passed === true || ticket.acceptance?.status === 'passed',
          acceptanceCommand: ticket.acceptance?.command || ticket.verify?.command || '',
          exitCode: Number.isInteger(ticket.acceptance?.exitCode) ? ticket.acceptance.exitCode : null,
          approvalId: ticket.approvalId || '',
          summary: String(ticket.summary || '').slice(0, 160),
          startedAt: span.start ? new Date(span.start).toISOString() : '',
          endedAt: span.end ? new Date(span.end).toISOString() : '',
          durationMs: span.durationMs
        };
      });
    } else {
      const { plan } = await api(`/api/work/plans/${planId}`);
      out.steps = asArray(plan.steps).map(step => ({
        index: step.index,
        executor: step.executorId,
        role: step.role,
        scope: step.scope || [],
        dependsOn: step.dependsOn || [],
        category: kindOf.get(step.executorId) || 'unknown',
        status: 'dispatched（未执行）'
      }));
    }
  } catch (error) {
    out.error = error.message;
  }
  out.unverified = out.steps.filter(step => step.acceptanceStatus === 'unverified').length;
  out.wallMs = Date.now() - startedMs;
  return out;
}

function judge(task, result, allAgents) {
  const problems = [];
  const tools = result.steps.filter(step => step.category !== 'agent');
  if (tools.length) problems.push(`工具被执行器当成了 Agent：${tools.map(step => step.executor).join('、')}`);
  const external = new Set(result.steps.map(step => step.executor).filter(id => id !== 'model'));
  if (allAgents.filter(agent => (agent.category || 'agent') === 'agent' && agent.health === 'available' && agent.id !== 'model').length >= 2 && external.size < 2) {
    problems.push(`可用外部 Agent 不少于 2 个，但只有 ${external.size || 0} 个真正接到活`);
  }
  // WorkBuddy 未就绪的回退是预期行为；只有真正落到单 Agent 的提示才算失败。
  const downgraded = /只检测到\s*1\s*个可用执行器|角色都只能落到同一个执行器|没有可用的协作 Agent|没有可用执行器/.test(String(result.notice || ''));
  if (result.notice && (strictFallback || downgraded)) problems.push(`组队已降级：${result.notice}`);
  for (const id of deny) {
    if (result.steps.some(step => step.executor === id)) problems.push(`已禁用 ${id}，但仍有步骤派给它`);
  }
  if (run) {
    const failed = result.steps.filter(step => ['failed', 'blocked', 'cancelled'].includes(step.status) || step.acceptanceStatus === 'failed');
    if (failed.length) problems.push(`失败步骤：${failed.map(step => `${step.executor}#${step.index}`).join('、')}`);
    if (result.timedOut) problems.push(`等待超时（${timeoutMs}ms）`);
  }
  if (result.error) problems.push(result.error);
  return problems;
}

function printTask(result, problems) {
  console.log(`\n=== ${result.id} ===`);
  console.log(`会话 ${result.conversationId} · 参与者 ${result.participants.join('、') || '—'}${result.notice ? ` · 提示：${result.notice}` : ''}`);
  if (!result.steps.length) {
    console.log('  没有计划步骤');
  } else {
    console.log('  步骤  执行器        角色          类别   范围              依赖        状态 / 验收');
    for (const step of result.steps) {
      const deps = step.dependsOn.length ? step.dependsOn.join(',') : '—';
      const scope = step.scope.length ? step.scope.join(',') : '—';
      const receipt = step.acceptanceCommand ? ` · ${step.acceptanceCommand}${step.exitCode === null ? '' : ` (exit ${step.exitCode})`}` : '';
      const tail = run ? `${step.status} · ${step.acceptance}${receipt}${step.approvalId ? ' · 待人工审批' : ''}` : step.status;
      console.log(`  #${String(step.index).padEnd(3)} ${String(step.executor).padEnd(13)} ${String(step.role).padEnd(12)} ${String(step.category).padEnd(6)} ${scope.padEnd(17)} ${deps.padEnd(10)} ${tail}`);
    }
    const external = [...new Set(result.steps.map(step => step.executor).filter(id => id !== 'model'))];
    console.log(`  外部 Agent 分布：${external.join('、') || '无'}；模型主控步骤：${result.steps.filter(step => step.executor === 'model').length}`);
    if (run) {
      for (const doc of result.docx || []) {
        console.log(`  docx 正文：${doc.name} · ${doc.paragraphs} 段 · ${doc.chars} 字 · 关键词 ${doc.keywords.join('/') || '无'}`);
      }
      const finished = result.steps.filter(step => step.durationMs);
      if (finished.length) {
        const wall = Math.max(...finished.map(step => step.endedAt ? Date.parse(step.endedAt) : 0)) - Math.min(...finished.map(step => step.startedAt ? Date.parse(step.startedAt) : Infinity));
        const sum = finished.reduce((total, step) => total + step.durationMs, 0);
        console.log(`  墙钟 ${Math.round(wall / 1000)}s · 步骤累计 ${Math.round(sum / 1000)}s · 并行度 ${wall > 0 ? (sum / wall).toFixed(2) : '—'}x`);
      }
    }
  }
  const unverified = run && result.unverified ? `（另有 ${result.unverified} 个未验证）` : '';
  console.log(problems.length ? `  结论：不通过 —— ${problems.join('；')}` : `  结论：通过${unverified}`);
}

const all = await roster().catch(error => {
  console.error(`无法连接 ${base}：${error.message}`);
  console.error('请先启动 Lagent（npm run dev 或桌面应用），再运行本脚本。');
  process.exit(2);
});
console.log(`服务：${base}`);
console.log(`执行器：${all.map(agent => `${agent.id}(${agent.category || agent.kind}${agent.health === 'available' ? '' : `,${agent.health}`})`).join('  ')}`);

let previousPolicy = null;
if (deny.length) {
  previousPolicy = (await api('/api/work/policy')).policy;
  const allowed = asArray(previousPolicy.allowedExecutors);
  if (allowed.length === 0) {
    console.error('当前策略未限制 allowedExecutors，--deny 需要先有白名单；请在设置里勾选执行器后重试。');
    process.exit(2);
  }
  const next = allowed.filter(id => !deny.includes(id));
  if (next.length === allowed.length) {
    console.error(`--deny ${deny.join(',')}：这些执行器本来就不在白名单里。`);
    process.exit(2);
  }
  await api('/api/work/policy', { method: 'PUT', body: JSON.stringify({ ...previousPolicy, allowedExecutors: next }) });
  console.log(`已临时禁用 ${deny.join(',')}，结束后恢复。`);
}

fs.mkdirSync(workspace, { recursive: true });
if (!fs.existsSync(path.join(workspace, 'README.md'))) {
  fs.writeFileSync(path.join(workspace, 'README.md'), [
    '# 验收用示例项目',
    '',
    '这是一个用于多 Agent 验收的临时项目，包含三个核心能力：',
    '1. 文本规范化（slugify）',
    '2. 简单任务清单（todos）',
    '3. 周报生成（report）',
    ''
  ].join('\n'), 'utf8');
}
if (!fs.existsSync(path.join(workspace, 'package.json'))) {
  fs.writeFileSync(path.join(workspace, 'package.json'), `${JSON.stringify({ name: 'lagent-multi-acceptance', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`, 'utf8');
}
const imported = await api('/api/work/projects', {
  method: 'POST',
  body: JSON.stringify({ path: workspace, name: `多 Agent 验收 ${new Date().toISOString().slice(0, 10)}` })
});
const projectId = imported.project?.id || '';
console.log(`工作区：${workspace}${projectId ? `（项目 ${projectId}）` : ''}`);

const outcomes = [];
try {
  const tasks = only ? TASKS.filter(task => task.id === only) : TASKS;
  if (!tasks.length) {
    console.error(`--only 只能是：${TASKS.map(task => task.id).join('、')}`);
    process.exit(2);
  }
  for (const task of tasks) {
    const result = await runTask(task, all, projectId);
    const content = run ? await checkMixedDocx({ workspace, startedAt: result.startedAt, id: result.id }) : { problems: [], docs: [] };
    result.docx = content.docs;
    const problems = [...judge(task, result, all), ...content.problems];
    printTask(result, problems);
    outcomes.push({ ...result, workspace, problems, passed: problems.length === 0 });
  }
} finally {
  if (previousPolicy) {
    await api('/api/work/policy', { method: 'PUT', body: JSON.stringify(previousPolicy) }).catch(error => {
      console.error(`恢复执行器策略失败，请在设置里确认：${error.message}`);
    });
  }
}

const summary = {
  base,
  workspace,
  projectId,
  run,
  deny: deny.length ? deny : null,
  total: outcomes.length,
  passed: outcomes.filter(item => item.passed).length,
  unverified: outcomes.reduce((total, item) => total + (item.unverified || 0), 0),
  outcomes
};
console.log(`\n${summary.passed}/${summary.total} 通过${run ? '' : '（派单模式，未调用模型；加 --run 执行真实任务）'}`);
if (jsonOut) {
  fs.writeFileSync(jsonOut, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  console.log(`证据：${jsonOut}`);
}
process.exitCode = summary.passed === summary.total ? 0 : 1;
