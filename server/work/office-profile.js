// 办公 Workspace Profile：交付物固定落在 deliverables/，生成后重新打开校验并写 manifest。
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { verifyOfficeFile } from './office-verify.js';

export const WORKSPACE_PROFILES = Object.freeze(['code', 'office', 'personal', 'auto']);
export const OFFICE_TOOL_DENY = Object.freeze(['run_command', 'project_changes', 'delete_path', 'move_path']);
const OFFICE_EXTENSIONS = new Set(['.docx', '.pptx', '.xlsx', '.pdf', '.md', '.csv', '.txt']);
const TYPE_OF = { '.docx': 'docx', '.pptx': 'pptx', '.xlsx': 'xlsx', '.pdf': 'pdf', '.md': 'markdown', '.csv': 'csv', '.txt': 'text' };

export function normalizeWorkspaceProfile(value) {
  return WORKSPACE_PROFILES.includes(value) ? value : 'auto';
}

export function isOfficeProfile(value) {
  return value === 'office';
}

export function officeToolAllowed(name) {
  return typeof name === 'string' && !OFFICE_TOOL_DENY.includes(name);
}

async function inspectDocx(buf) {
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('docx 缺少正文');
  return { paragraphs: (xml.match(/<w:p(?:\s|\/|>)/g) || []).length };
}

async function inspectPptx(buf) {
  const zip = await JSZip.loadAsync(buf);
  return { slides: Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name)).length };
}

async function inspectXlsx(file) {
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  return { sheets: workbook.worksheets.length, sheetNames: workbook.worksheets.map(sheet => sheet.name).slice(0, 20) };
}

const inside = (root, target) => {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

/**
 * 扫描 <root>/deliverables，重开每个 Office 文件做最小校验，并把结果写回 manifest.json。
 * 返回的文件名是项目内相对路径，不落绝对路径。
 */
export async function inspectDeliverables(projectPath, { now = () => new Date().toISOString() } = {}) {
  const root = path.resolve(String(projectPath || ''));
  const dir = path.join(root, 'deliverables');
  const entries = [];
  let names = [];
  try { names = await fs.readdir(dir); } catch { names = []; }
  for (const name of names.sort()) {
    if (name === 'manifest.json' || name.startsWith('.')) continue;
    const absolute = path.join(dir, name);
    if (!inside(root, absolute)) continue;
    const stat = await fs.stat(absolute).catch(() => null);
    if (!stat?.isFile()) continue;
    const ext = path.extname(name).toLowerCase();
    if (!OFFICE_EXTENSIONS.has(ext)) continue;
    const entry = { name: `deliverables/${name}`, type: TYPE_OF[ext] || ext.slice(1), bytes: stat.size, mtime: stat.mtime.toISOString(), at: now() };
    try {
      if (ext === '.docx') Object.assign(entry, await inspectDocx(await fs.readFile(absolute)));
      if (ext === '.pptx') Object.assign(entry, await inspectPptx(await fs.readFile(absolute)));
      if (ext === '.xlsx') Object.assign(entry, await inspectXlsx(absolute));
      if (['.docx', '.pptx', '.xlsx'].includes(ext)) {
        const review = await verifyOfficeFile(absolute, { root, now });
        entry.review = review;
        if (review.reasons.length) entry.reasons = review.reasons;
        if (review.status === 'needs_review') entry.status = 'needs_review';
      }
      if ((entry.paragraphs === 0) || (entry.slides === 0) || (entry.sheets === 0)) entry.status = 'needs_review';
    } catch (error) {
      entry.status = 'needs_review';
      entry.error = String(error?.message || '文件无法重新打开').slice(0, 160);
    }
    entries.push(entry);
  }
  const manifest = { version: 1, generatedAt: now(), deliverables: entries, status: entries.some(entry => entry.status === 'needs_review') ? 'needs_review' : 'ready' };
  if (existsSync(dir)) await fs.writeFile(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8').catch(() => {});
  return manifest;
}
