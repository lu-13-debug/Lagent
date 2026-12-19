// 可选真实模型评测套件运行器：驱动真实 Lagent 引擎 + claude-code 执行器，
// 用于 eval:details / eval:quality。不挂入默认 check:changed。
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../store.js';
import { createWorkEngine } from '../work/engine.js';
import { createExecutorRegistry } from '../work/executors/index.js';
import { claudeCodeExecutor } from '../work/executors/claude-code.js';
import { applyGrade } from './checkers.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const TERMINAL = new Set(['completed', 'failed', 'blocked', 'cancelled']);

async function installSkill(engine, projectId, catalogId) {
  let last = '';
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const preview = await engine.previewSkill({ source: { catalogId } });
      if (!preview?.token) throw new Error(`预览未返回 token：${JSON.stringify(preview).slice(0, 160)}`);
      const installed = engine.installSkill({ token: preview.token, scope: 'project', projectId, digest: preview.digest, confirmed: true });
      return { ok: true, name: installed.skill?.name || catalogId, files: installed.skill?.files?.length || 0 };
    } catch (error) {
      last = error?.message || String(error);
      await sleep(1500);
    }
  }
  return { ok: false, error: last };
}

function reportLines(items, label, options) {
  const detail = Boolean(options.detail);
  const header = detail
    ? `| 任务 | 考察点/依据 | 结论 | 状态 | 耗时 s | tokens | 必过 | 加分 |`
    : `| 任务 | 类别 | 结论 | 状态 | 耗时 s | tokens | 必过 | 加分 |`;
  const lines = [`# ${options.title}（${label}）`, '', header, '|---|---|---|---|---|---|---|---|'];
  for (const run of items) {
    const middle = detail ? run.basis : run.category;
    const status = detail ? (run.statuses || []).join('→') : run.status;
    lines.push(`| ${run.name} | ${middle} | **${run.verdict}** | ${status} | ${(run.durationMs / 1000).toFixed(1)} | ${run.tokens} | ${run.mandatory.filter(entry => entry.ok).length}/${run.mandatory.length} | ${run.bonus.filter(entry => entry.ok).length}/${run.bonus.length} |`);
  }
  for (const run of items) {
    const status = detail ? (run.statuses || []).join('→') : run.status;
    lines.push('', `## ${run.name}（${run.verdict}）`, '');
    if (detail) lines.push(`- 依据：${run.basis}`);
    lines.push(`- 产物目录：${run.workDir}`);
    if (run.skill) lines.push(`- 技能：${run.skill.ok ? run.skill.name : '安装失败'}`);
    lines.push(`- 状态：${status} · 耗时 ${(run.durationMs / 1000).toFixed(1)}s · ${run.tokens} tokens${run.error ? ` · 错误：${run.error}` : ''}`, '');
    lines.push('**必过项**', ...run.mandatory.map(entry => `- ${entry.ok ? '✓' : '✗'} ${entry.item}${entry.detail ? `（${entry.detail}）` : ''}`), '', '**加分项（≥2/3 为优秀）**', ...run.bonus.map(entry => `- ${entry.ok ? '✓' : '✗'} ${entry.item}${entry.detail ? `（${entry.detail}）` : ''}`));
  }
  return lines.join('\n') + '\n';
}

export async function runLiveSuite(options) {
  const argv = process.argv.slice(2);
  const option = (name, fallback = '') => {
    const index = argv.indexOf(name);
    return index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--') ? argv[index + 1] : fallback;
  };
  const onlyTask = option('--task', '');
  const regradeDir = option('--regrade', '');
  const keepData = Boolean(options.supportsKeepData) && argv.includes('--keep-data');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outRoot = path.join(repo, 'tmp', options.dirName, stamp);

  const select = task => !onlyTask || task.id === onlyTask || task.id.endsWith(onlyTask);
  if (regradeDir) {
    const target = path.resolve(repo, regradeDir);
    const previous = JSON.parse(readFileSync(path.join(target, 'results.json'), 'utf8'));
    for (const item of previous) {
      if (!select({ id: item.id })) continue;
      const task = options.tasks.find(entry => entry.id === item.id);
      const graded = task ? await task.grade(item.workDir) : null;
      if (graded) {
        applyGrade(item, graded);
        if (item.status !== 'failed' || item.verdict !== '不合格') item.error = '';
      } else item.error = item.error || '交付物不存在或无法评分';
      console.log(`\n[${item.id}] ${item.verdict} · 必过 ${item.mandatory.filter(entry => entry.ok).length}/${item.mandatory.length} · 加分 ${item.bonus.filter(entry => entry.ok).length}/${item.bonus.length}`);
      for (const entry of [...item.mandatory, ...item.bonus]) console.log(`   ${entry.ok ? '✓' : '✗'} ${entry.item}${entry.detail ? `（${entry.detail}）` : ''}`);
    }
    writeFileSync(path.join(target, 'results.json'), JSON.stringify(previous, null, 2), 'utf8');
    writeFileSync(path.join(target, 'summary.md'), reportLines(previous, path.basename(target), options), 'utf8');
    console.log(`\n复核报告：${path.join(target, 'summary.md')}`);
    return { regraded: true, outRoot: target };
  }

  mkdirSync(outRoot, { recursive: true });
  const selected = options.tasks.filter(select);
  if (!selected.length) {
    console.error('没有匹配任务');
    process.exit(2);
  }
  const results = [];
  for (const task of selected) {
    const workDir = path.join(outRoot, 'work-' + task.id);
    const dataDir = path.join(outRoot, 'data-' + task.id);
    mkdirSync(workDir, { recursive: true });
    mkdirSync(dataDir, { recursive: true });
    for (const [relative, content] of Object.entries(task.seed || {})) {
      const target = path.resolve(workDir, relative);
      if (!target.startsWith(workDir + path.sep)) throw new Error('seed 越界');
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, content, Buffer.isBuffer(content) ? undefined : 'utf8');
    }
    if (typeof task.setup === 'function') task.setup(workDir);
    const started = Date.now();
    let store = null;
    let engine = null;
    const detail = Boolean(options.detail);
    const run = {
      id: task.id, name: task.name,
      ...(detail ? { basis: task.basis, statuses: [] } : { category: task.category }),
      verdict: '不合格', mandatory: [], bonus: [], tokens: 0, durationMs: 0, workDir, skill: null, error: '',
    };
    try {
      store = new Store(dataDir);
      const permission = task.permission || options.permission || 'workspace';
      const executor = claudeCodeExecutor({ store, cwd: workDir, timeoutMs: options.timeoutMs });
      engine = createWorkEngine(store, createExecutorRegistry([executor]), () => {}, {
        workspace: workDir,
        env: { ...process.env, LAGENT_ALLOW_EXTERNAL_EXECUTORS: '1', LAGENT_EVAL_ISOLATED: '1', LAGENT_MEMORY_LAYERS: '0' },
        policy: { permission, allowedExecutors: ['claude-code'] },
      });
      const project = engine.importProject({ path: workDir, name: 'eval-' + task.id }).project;
      if (task.skill) {
        run.skill = await installSkill(engine, project.id, task.skill);
        console.log(`[${task.id}] 技能 ${task.skill}：${run.skill.ok ? `已安装 ${run.skill.name}（${run.skill.files} 文件）` : `安装失败 ${run.skill.error}`}`);
      }
      const chat = engine.createProjectChat(project.id, { executorId: 'claude-code', title: `${options.title} ${task.id}`.slice(0, 60) }).chat;
      const commands = task.commands || [task.goal];
      for (const command of commands) {
        let ticket = engine.command({
          text: command, executorId: 'claude-code', projectChatId: chat.id,
          executorInput: { maxTurns: options.maxTurns, timeoutMs: options.timeoutMs },
        });
        const deadline = Date.now() + options.timeoutMs + 60000;
        while (Date.now() < deadline) {
          ticket = engine.detail(ticket.id).ticket;
          if (ticket.acceptance || TERMINAL.has(ticket.status)) break;
          await sleep(1000);
        }
        if (detail) run.statuses.push(ticket?.status || 'missing');
        else run.status = ticket?.status || 'missing';
        try { run.tokens += engine.ticketTrace(ticket.id).summary.tokens || 0; } catch { /* ignore */ }
        if (ticket?.error && !run.error) run.error = ticket.error;
        if (['failed', 'blocked', 'cancelled'].includes(ticket?.status)) break;
      }
      const graded = await task.grade(workDir);
      applyGrade(run, graded);
      if (!graded) run.status = detail ? run.statuses.at(-1) || 'missing' : (run.status || 'missing');
    } catch (error) {
      run.error = error?.message || String(error);
    } finally {
      run.durationMs = Date.now() - started;
      try { engine?.close(); } catch { /* ignore */ }
      try { store?.close(); } catch { /* ignore */ }
      if (!keepData) { try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    }
    results.push(run);
    const mPassed = run.mandatory.filter(entry => entry.ok).length;
    const bPassed = run.bonus.filter(entry => entry.ok).length;
    const status = detail ? run.statuses.join('→') : run.status;
    console.log(`\n[${run.id}] ${run.verdict} · ${status} · ${(run.durationMs / 1000).toFixed(1)}s · ${run.tokens} tok · 必过 ${mPassed}/${run.mandatory.length} · 加分 ${bPassed}/${run.bonus.length}${run.error ? ` · 错误：${run.error}` : ''}`);
    for (const entry of [...run.mandatory, ...run.bonus]) console.log(`   ${entry.ok ? '✓' : '✗'} ${entry.item}${entry.detail ? `（${entry.detail}）` : ''}`);
    writeFileSync(path.join(outRoot, 'results.json'), JSON.stringify(results, null, 2), 'utf8');
  }
  writeFileSync(path.join(outRoot, 'summary.md'), reportLines(results, stamp, options), 'utf8');
  console.log(`\n结果：${path.join(outRoot, 'results.json')}`);
  console.log(`报告：${path.join(outRoot, 'summary.md')}`);
  return { results, outRoot };
}
