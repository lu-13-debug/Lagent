// 办公交付物验收：文档步骤不跑项目的测试命令，只检查目标点名的 Office 文件是否真的落盘。
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { inspectDeliverables } from './office-profile.js';

const OFFICE_EXTENSIONS = new Set(['docx', 'pptx', 'xlsx']);

/** 从目标/交付物文本里取出明确点名的 Office 扩展名；不猜默认格式。 */
export function officeExtensions(...texts) {
  const found = [];
  for (const text of texts) {
    for (const match of String(text || '').matchAll(/(docx|pptx|xlsx)/gi)) {
      const ext = match[1].toLowerCase();
      if (OFFICE_EXTENSIONS.has(ext) && !found.includes(ext)) found.push(ext);
    }
  }
  return found;
}

// 任务是不是办公工作：项目配置档、任务分析结果，或目标里明确点名了 Office 格式。
export const officeWorkOf = ({ goal = '', workspaceProfile = '', analysisDomain = '' } = {}) =>
  workspaceProfile === 'office' || analysisDomain === 'office' || officeExtensions(goal).length > 0;

// 文档步骤真正要验收的格式：先看明确点名，office 配置档再回退到任务分析给出的交付物。
export const officeArtifactsOf = ({ goal = '', texts = [], deliverable = '', analysisDeliverable = '', workspaceProfile = '' } = {}) => {
  const explicit = officeExtensions(goal, ...texts);
  if (explicit.length) return explicit;
  if (workspaceProfile !== 'office') return [];
  if (OFFICE_EXTENSIONS.has(analysisDeliverable)) return [analysisDeliverable];
  const found = [deliverable, ...texts].join(' ').match(/(docx|pptx|xlsx)/i);
  return found ? [found[1].toLowerCase()] : [];
};

/**
 * 重新扫描 deliverables/ 并生成验收回执。文件缺失或结构校验不通过都判 failed；
 * 不把绝对路径写进回执。结构校验复用 office-profile 的 inspectDeliverables。
 */
export async function inspectOfficeAcceptance({ root, extensions = [], since = '', files = null, now = () => new Date().toISOString() } = {}) {
  const wanted = [...new Set((Array.isArray(extensions) ? extensions : []).map(item => String(item || '').toLowerCase()).filter(item => OFFICE_EXTENSIONS.has(item)))];
  const manifest = await inspectDeliverables(root, { now });
  const entries = Array.isArray(manifest.deliverables) ? manifest.deliverables : [];
  // 只认本次执行开始后新生成的文件；声明了本次文件清单时，还必须在清单里。
  const normalizeFile = value => String(value || '').replaceAll('\\', '/').replace(/^\.\//, '');
  const declared = Array.isArray(files) ? new Set(files.map(normalizeFile).filter(Boolean)) : null;
  const sinceMs = since ? Date.parse(since) : 0;
  const matches = entries.filter(entry => wanted.some(ext => entry.name.toLowerCase().endsWith(`.${ext}`))
    && (!sinceMs || Date.parse(entry.mtime || '') >= sinceMs)
    && (!declared || declared.has(normalizeFile(entry.name))));
  const missing = wanted.filter(ext => !matches.some(entry => entry.name.toLowerCase().endsWith(`.${ext}`)));
  const rejected = matches.filter(entry => entry.status === 'needs_review' || (Array.isArray(entry.reasons) && entry.reasons.length));
  const passed = wanted.length > 0 && missing.length === 0 && rejected.length === 0;
  const detail = { missing, rejected: rejected.map(entry => ({ name: entry.name, reasons: entry.reasons || [] })), files: matches.map(entry => entry.name) };
  const output = JSON.stringify(detail).slice(0, 4000);
  return {
    status: passed ? 'passed' : 'failed',
    passed,
    command: `deliverables/**（${wanted.join('、')}）`,
    expect: 'artifacts',
    exitCode: null,
    signal: null,
    output,
    outputDigest: createHash('sha256').update(output).digest('hex'),
    outputTail: output.slice(-300),
    files: detail.files,
    missing,
    at: now()
  };
}

// 办公交付物目录允许放 PDF、图片等附件；只有代码/脚本才值得提醒。
const CODE_FILE_RE = /\.(?:js|mjs|cjs|jsx|ts|tsx|py|rb|php|go|rs|java|kt|kts|cs|swift|dart|lua|pl|r|sh|bash|zsh|fish|ps1|bat|cmd|html?|css|scss|sass|less|vue|svelte|astro|sql|graphql|gql|json5?|ya?ml|toml|ini|cfg|conf|xml|gradle)$/i;

/** 文档步骤完成后，deliverables/ 里不应出现的代码/脚本；只报告，不删除、不改工单状态。 */
export async function unexpectedOfficeFiles({ root } = {}) {
  const dir = path.join(path.resolve(String(root || '')), 'deliverables');
  let names = [];
  try { names = await fs.readdir(dir); } catch { return []; }
  return names
    .filter(name => !name.startsWith('.') && name !== 'manifest.json' && CODE_FILE_RE.test(name))
    .sort()
    .slice(0, 20)
    .map(name => `deliverables/${name}`);
}
