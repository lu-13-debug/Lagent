#!/usr/bin/env node
// 记忆分层 2×2 评测：memory off/on × dreaming off/on。
// 独立于 server/eval，用固定任务仿真与真实记忆服务，输出可复现的对比指标。
// 用法：node scripts/memory-eval.mjs [--out artifacts/memory-eval.json] [--json]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../server/store.js';
import { createMemoryNotes } from '../server/work/memory-notes.js';
import { createMemoryInjection } from '../server/work/memory-inject.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const option = (name, fallback = '') => {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  return value && !value.startsWith('--') ? value : fallback;
};
const flag = name => argv.includes(name);

const fixturePath = path.join(root, 'scripts', 'fixtures', 'memory-eval', 'tasks.json');
const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const outPath = path.resolve(root, option('--out', 'artifacts/memory-eval.json'));
const projectId = fixture.projectId;
const threshold = Number(fixture.trustThreshold) || 0.5;
const at = '2026-12-07T12:00:00.000Z';

const eventRange = (task, index) => ({
  from: index * 10 + 1,
  to: index * 10 + 4,
  threadId: task.note.provenance === 'fresh' ? `thread-${task.id}` : `thread-missing-${task.id}`
});

function seed(store, notes) {
  fixture.tasks.forEach((task, index) => {
    const range = eventRange(task, index);
    if (task.note.provenance === 'fresh') {
      for (let seq = range.from; seq <= range.to; seq += 1) {
        // provenancePresent 认 owner + threadId + seq；owner 必须与记忆服务一致。
        store.put('run-event', { id: `evt-${task.id}-${seq}`, ownerId: 'eval', threadId: range.threadId, seq, type: 'run.status', createdAt: at });
      }
    }
    const created = notes.createCandidate({
      projectId,
      kind: task.note.kind,
      title: task.note.title,
      body: task.note.body,
      provenanceRunId: `run-${task.id}`,
      provenanceThreadId: range.threadId,
      provenanceEventFrom: range.from,
      provenanceEventTo: range.to,
      confidence: task.note.confidence
    });
    if (!created.created) throw new Error(`fixture ${task.id} 候选创建失败：${created.skipped}`);
    notes.approve(created.note.id);
  });
}

function runGroup({ memory, dreaming }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lagent-memory-eval-'));
  const store = new Store(path.join(dir, 'data'));
  const notes = createMemoryNotes(store, { ownerId: 'eval', masterEnabled: true });
  const injection = createMemoryInjection({ store, memoryNotes: notes, minConfidence: threshold });
  let dreamRun = null;
  try {
    notes.saveSettings(projectId, { enabled: true });
    seed(store, notes);
    // dreaming 只在记忆层开启时有意义；关闭记忆时该列与对照组相同，报告里明确标记。
    if (dreaming && memory) dreamRun = notes.dreamOnce(projectId, { trigger: 'manual' });
    if (!memory) notes.saveSettings(projectId, { enabled: false });

    const results = [];
    let injectedBytes = 0;
    fixture.tasks.forEach(task => {
      const block = memory ? injection.blockFor(projectId) : '';
      const bytes = Buffer.byteLength(block, 'utf8');
      injectedBytes += bytes;
      const latest = memory ? injection.latest(projectId) : null;
      const note = notes.list(projectId, { status: 'confirmed', limit: 100 })
        .find(item => item.provenanceRunId === `run-${task.id}`) || null;
      const trusted = Boolean(note) && note.confidence >= threshold;
      const included = Boolean(note) && Boolean(latest?.noteIds.includes(note.id));
      const active = Boolean(memory && trusted && included);
      const wrong = Boolean(active && task.note.assist?.wrong);
      let steps = task.steps;
      let interventions = task.interventions;
      if (active && wrong) {
        steps += Number(task.note.assist.wrong.penaltySteps) || 0;
        interventions += Number(task.note.assist.wrong.extraInterventions) || 0;
      } else if (active) {
        steps -= Number(task.note.assist?.savedSteps) || 0;
        interventions -= Number(task.note.assist?.savedInterventions) || 0;
      }
      results.push({
        id: task.id,
        passed: !wrong,
        steps: Math.max(0, steps),
        interventions: Math.max(0, interventions),
        tokens: Math.max(0, steps) * 120 + Math.ceil(bytes / 4),
        wrongNote: wrong,
        noteTrusted: trusted,
        injectedBytes: bytes
      });
    });

    // 手动 dreaming 本身算一次人工介入；它只复核，不自动改状态。
    const dreamInterventions = dreamRun ? 1 : 0;
    const confirmed = notes.list(projectId, { status: 'confirmed', limit: 100 });
    const staleTrusted = memory ? confirmed.filter(note => {
      const task = fixture.tasks.find(item => `run-${item.id}` === note.provenanceRunId);
      return task?.note.provenance === 'stale' && note.confidence >= threshold;
    }).length : 0;
    const totals = results.reduce((sum, row) => ({
      steps: sum.steps + row.steps,
      tokens: sum.tokens + row.tokens,
      interventions: sum.interventions + row.interventions,
      wrongNoteIncidents: sum.wrongNoteIncidents + (row.wrongNote ? 1 : 0)
    }), { steps: 0, tokens: 0, interventions: 0, wrongNoteIncidents: 0 });
    const passed = results.filter(row => row.passed).length;
    return {
      id: `memory-${memory ? 'on' : 'off'}__dream-${dreaming ? 'on' : 'off'}`,
      memory,
      dreaming,
      dreamingSkipped: dreaming && !memory,
      successRate: passed / results.length,
      passed,
      total: results.length,
      steps: totals.steps,
      tokens: totals.tokens,
      humanInterventions: totals.interventions + dreamInterventions,
      staleNoteRate: confirmed.length ? Number((staleTrusted / confirmed.length).toFixed(3)) : 0,
      staleNoteCount: staleTrusted,
      wrongNoteIncidents: totals.wrongNoteIncidents,
      injectedBytes,
      dreamVerified: dreamRun?.verified ?? 0,
      dreamStale: dreamRun?.stale ?? 0,
      dreamNeedsReview: dreamRun?.needsReview ?? 0,
      tasks: results
    };
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const groups = [
  runGroup({ memory: false, dreaming: false }),
  runGroup({ memory: false, dreaming: true }),
  runGroup({ memory: true, dreaming: false }),
  runGroup({ memory: true, dreaming: true })
];
const report = { generatedAt: new Date().toISOString(), fixture: path.relative(root, fixturePath), trustThreshold: threshold, groups };

const header = ['组', '成功率', '步数', '估算 tokens', '人工介入', '过期仍被信任', '错误笔记事故', '注入字节', 'dream 核对(有效/失效)', 'dream 转待复核'];
console.log('记忆分层 2×2（固定任务，不调用模型）');
console.log(header.join(' | '));
for (const group of groups) {
  console.log([
    group.id, `${group.passed}/${group.total}`, group.steps, group.tokens,
    group.humanInterventions, group.staleNoteCount, group.wrongNoteIncidents, group.injectedBytes,
    `${group.dreamVerified}/${group.dreamStale}`, group.dreamNeedsReview ?? 0
  ].join(' | '));
}

// 断言 dreaming 真的命中了 fake run-event，避免 fixture 失真时报告继续“好看”。
const expectedVerified = fixture.tasks.filter(task => task.note.provenance === 'fresh').length;
const expectedStale = fixture.tasks.length - expectedVerified;
const dreamOn = groups.find(group => group.memory && group.dreaming);
const dreamOff = groups.find(group => group.memory && !group.dreaming);
if (dreamOn && (dreamOn.dreamVerified !== expectedVerified || dreamOn.dreamStale !== expectedStale)) {
  throw new Error(`dream-on 期望 ${expectedVerified} 条有效 / ${expectedStale} 条失效，实际 ${dreamOn.dreamVerified}/${dreamOn.dreamStale}`);
}
if (dreamOff && (dreamOff.dreamVerified !== 0 || dreamOff.dreamStale !== 0)) {
  throw new Error(`dream-off 不应执行来源核对，实际 ${dreamOff.dreamVerified}/${dreamOff.dreamStale}`);
}
const base = groups[0];
const best = groups[3];
console.log(`\n对照 ${base.id}：成功率 ${(base.successRate * 100).toFixed(0)}%，错误笔记事故 ${base.wrongNoteIncidents}`);
console.log(`最优 ${best.id}：成功率 ${(best.successRate * 100).toFixed(0)}%，步数 ${best.steps}，人工介入 ${best.humanInterventions}，错误笔记事故 ${best.wrongNoteIncidents}`);
console.log('说明：dreaming 列在 memory off 时不执行；单次 stale 只降置信度，连续达到上限才转待复核。');

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
console.log(`report: ${path.relative(root, outPath)}`);
if (flag('--json')) console.log(JSON.stringify(report, null, 2));
