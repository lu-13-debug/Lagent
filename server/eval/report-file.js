// 把一份评测报告写入 <dataDir>/evals，运行页从同一目录读取。
import fs from 'node:fs';
import path from 'node:path';

export function defaultEvalDir(environment = process.env, cwd = process.cwd()) {
  return path.join(environment.LAGENT_DATA_DIR || path.join(cwd, 'data'), 'evals');
}

export function saveEvalReport(report, { dir = defaultEvalDir(), name = '' } = {}) {
  if (!report || report.schema !== 'lagent.eval/v1' || !Array.isArray(report.records)) throw new Error('不是有效的 lagent.eval/v1 报告');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  const label = String(name || report.meta?.mode || 'eval').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'eval';
  const file = path.join(dir, `${stamp}-${label}.json`);
  fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return file;
}
