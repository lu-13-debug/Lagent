// 读取落盘的评测报告，供运行页展示。报告由 scripts/eval-live.mjs --save 写入
// <dataDir>/evals/*.json；这里只读，不执行评测，也不接受任意路径。
import fs from 'node:fs';
import path from 'node:path';
import { EVAL_SCHEMA, summarizeRecords } from './record.js';

const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.json$/;
const text = (value, limit = 120) => (typeof value === 'string' ? value.trim().slice(0, limit) : '');

export function createEvalReports({ dataDir } = {}) {
  if (!dataDir) throw new Error('评测报告服务需要 dataDir');
  const dir = path.join(dataDir, 'evals');

  const read = file => {
    try {
      const report = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      if (!report || report.schema !== EVAL_SCHEMA || !Array.isArray(report.records)) return null;
      return report;
    } catch {
      return null;
    }
  };

  function list({ limit = 20, executorId = '', projectId = '', version = '' } = {}) {
    let files = [];
    try { files = fs.readdirSync(dir).filter(name => FILE.test(name)); } catch { return []; }
    const cap = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20;
    const rows = files
      .map(file => {
        const report = read(file);
        if (!report) return null;
        const summary = report.summary || summarizeRecords(report.records);
        const meta = report.meta && typeof report.meta === 'object' ? report.meta : {};
        const allFailed = report.records.filter(row => !row?.passed).map(row => text(row?.taskId, 100)).filter(Boolean);
        const failed = allFailed.slice(0, 12);
        const finished = report.records
          .map(row => text(row?.finishedAt, 40))
          .filter(Boolean)
          .sort()
          .at(-1) || '';
        // 轨迹指标：步数、失败步数、错误数与平均耗时，用来区分「结果对了但绕了很多路」。
        const trajectory = summary.trajectory || {};
        const steps = Number(trajectory.steps) || 0;
        const stepFailures = (Number(trajectory.failed) || 0) + (Number(trajectory.blocked) || 0) + (Number(trajectory.missing) || 0);
        const durationMs = report.records.reduce((total, row) => total + (Number(row?.durationMs) || 0), 0);
        const total = summary.total || 0;
        const byCategory = {};
        for (const record of report.records) {
          const category = text(record?.category, 40);
          if (!category) continue;
          if (!byCategory[category]) byCategory[category] = { total: 0, passed: 0, failed: 0, passRate: 0 };
          byCategory[category].total += 1;
          if (record?.passed) byCategory[category].passed += 1;
        }
        for (const row of Object.values(byCategory)) {
          row.failed = row.total - row.passed;
          row.passRate = row.total ? Number((row.passed / row.total).toFixed(3)) : 0;
        }
        return {
          id: file.slice(0, -5),
          name: text(meta.mode, 80) || file.slice(0, -5),
          mode: text(meta.mode, 80),
          executorId: text(meta.executorId, 60),
          model: text(meta.model, 80),
          projectId: text(meta.projectId, 100),
          version: text(meta.version, 40) || text(meta.build, 40),
          commit: text(meta.commit, 40),
          at: text(report.finishedAt, 40) || finished,
          summary: {
            total,
            passed: summary.passed || 0,
            failed: summary.failed || 0,
            passRate: summary.passRate || 0,
            totalTokens: summary.totalTokens || 0,
            totalCostUsd: summary.totalCostUsd || 0,
            steps,
            stepFailures,
            stepFailureRate: steps ? Number((stepFailures / steps).toFixed(3)) : 0,
            avgSteps: total ? Number((steps / total).toFixed(2)) : 0,
            avgDurationMs: total ? Math.round(durationMs / total) : 0,
            errored: report.records.filter(row => row?.error).length,
            byCategory
          },
          failed,
          allFailed
        };
      })
      .filter(Boolean)
      .filter(row => !executorId || row.executorId === executorId)
      .filter(row => !projectId || row.projectId === projectId)
      .filter(row => !version || row.version === version || row.commit === version)
      .sort((left, right) => String(right.at || '').localeCompare(String(left.at || '')));
    // 回归：同一模式、同一执行器、同任务数的上一份报告里通过、这次失败的任务。
    for (const row of rows) {
      const previous = rows.find(other => other !== row
        && other.mode === row.mode && other.executorId === row.executorId
        && other.summary.total === row.summary.total && String(other.at || '') < String(row.at || ''));
      if (!previous) continue;
      const regressed = row.allFailed.filter(id => !previous.allFailed.includes(id));
      const improved = previous.allFailed.filter(id => !row.allFailed.includes(id));
      if (regressed.length || improved.length) row.regression = { baseId: previous.id, baseAt: previous.at, regressed, improved };
    }
    return rows.slice(0, cap).map(({ allFailed, ...row }) => row);
  }

  function get(id) {
    const raw = text(id, 140);
    const base = raw.endsWith('.json') ? raw.slice(0, -5) : raw;
    const name = `${base}.json`;
    if (!FILE.test(name)) throw Object.assign(new Error('评测报告 id 无效'), { status: 400 });
    const report = read(name);
    if (!report) throw Object.assign(new Error('评测报告不存在'), { status: 404 });
    return { id: base, ...report };
  }

  // 跨环境对比：同一台机器 / Node / 提交视为一个环境；isolated 单独标记。
  function environments({ limit = 20 } = {}) {
    let files = [];
    try { files = fs.readdirSync(dir).filter(name => FILE.test(name)); } catch { return []; }
    const groups = new Map();
    for (const file of files) {
      const report = read(file);
      if (!report || !Array.isArray(report.records) || !report.records.length) continue;
      const environment = report.records.find(row => row?.environment)?.environment || {};
      const key = [
        text(environment.platform, 30) || 'unknown',
        text(environment.arch, 20) || 'unknown',
        text(environment.node, 20) || 'unknown',
        text(environment.commit, 40) || text(environment.build, 60) || 'unknown',
        environment.isolated === true ? 'isolated' : 'shared'
      ].join(' / ');
      if (!groups.has(key)) groups.set(key, {
        key, platform: text(environment.platform, 30), arch: text(environment.arch, 20),
        node: text(environment.node, 20), commit: text(environment.commit, 40) || text(environment.build, 60),
        isolated: environment.isolated === true, runs: 0, total: 0, passed: 0,
        totalTokens: 0, totalCostUsd: 0, steps: 0, stepFailures: 0, errored: 0, durationMs: 0, lastAt: ''
      });
      const group = groups.get(key);
      const summary = report.summary || summarizeRecords(report.records);
      const trajectory = summary.trajectory || {};
      group.runs += 1;
      group.total += summary.total || 0;
      group.passed += summary.passed || 0;
      group.totalTokens += summary.totalTokens || 0;
      group.totalCostUsd += summary.totalCostUsd || 0;
      group.steps += Number(trajectory.steps) || 0;
      group.stepFailures += (Number(trajectory.failed) || 0) + (Number(trajectory.blocked) || 0) + (Number(trajectory.missing) || 0);
      group.errored += report.records.filter(row => row?.error).length;
      group.durationMs += report.records.reduce((total, row) => total + (Number(row?.durationMs) || 0), 0);
      const at = text(report.finishedAt, 40);
      if (at > group.lastAt) group.lastAt = at;
    }
    return [...groups.values()]
      .map(group => ({
        ...group,
        passRate: group.total ? Number((group.passed / group.total).toFixed(3)) : 0,
        stepFailureRate: group.steps ? Number((group.stepFailures / group.steps).toFixed(3)) : 0,
        avgSteps: group.total ? Number((group.steps / group.total).toFixed(2)) : 0,
        avgDurationMs: group.total ? Math.round(group.durationMs / group.total) : 0
      }))
      .map(({ durationMs, ...group }) => group)
      .sort((left, right) => String(right.lastAt).localeCompare(String(left.lastAt)))
      .slice(0, Math.max(1, Math.min(Number(limit) || 20, 50)));
  }

  return { list, get, environments };
}
