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

  function list({ limit = 20 } = {}) {
    let files = [];
    try { files = fs.readdirSync(dir).filter(name => FILE.test(name)); } catch { return []; }
    const cap = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 100) : 20;
    return files
      .map(file => {
        const report = read(file);
        if (!report) return null;
        const summary = report.summary || summarizeRecords(report.records);
        const meta = report.meta && typeof report.meta === 'object' ? report.meta : {};
        const failed = report.records.filter(row => !row?.passed).map(row => text(row?.taskId, 100)).filter(Boolean).slice(0, 12);
        const finished = report.records
          .map(row => text(row?.finishedAt, 40))
          .filter(Boolean)
          .sort()
          .at(-1) || '';
        return {
          id: file.slice(0, -5),
          name: text(meta.mode, 80) || file.slice(0, -5),
          mode: text(meta.mode, 80),
          executorId: text(meta.executorId, 60),
          model: text(meta.model, 80),
          at: text(report.finishedAt, 40) || finished,
          summary: {
            total: summary.total || 0,
            passed: summary.passed || 0,
            failed: summary.failed || 0,
            passRate: summary.passRate || 0,
            totalTokens: summary.totalTokens || 0,
            totalCostUsd: summary.totalCostUsd || 0
          },
          failed
        };
      })
      .filter(Boolean)
      .sort((left, right) => String(right.at || '').localeCompare(String(left.at || '')))
      .slice(0, cap);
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

  return { list, get };
}
