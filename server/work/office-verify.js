// 办公交付物验收：生成成功不等于交付合格。结构校验始终执行；装了 LibreOffice 时再渲染取页数与截图。
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';

const SHEET_ERRORS = ['#DIV/0!', '#REF!', '#N/A', '#VALUE!', '#NAME?', '#NUM!', '#NULL!', '#GETTING_DATA'];
const DEFAULT_TIMEOUT_MS = 60000;
const MAX_SLIDE_CHARS = 700;

export function findSoffice({ environment = process.env, platform = process.platform, exists = existsSync } = {}) {
  const env = typeof environment.LAGENT_SOFFICE_BIN === 'string' ? environment.LAGENT_SOFFICE_BIN.trim() : '';
  if (env && exists(env)) return env;
  const candidates = platform === 'win32'
    ? ['C:/Program Files/LibreOffice/program/soffice.exe', 'C:/Program Files (x86)/LibreOffice/program/soffice.exe']
    : platform === 'darwin'
      ? ['/Applications/LibreOffice.app/Contents/MacOS/soffice']
      : ['/usr/bin/soffice', '/usr/local/bin/soffice', '/opt/libreoffice/program/soffice'];
  return candidates.find(candidate => exists(candidate)) || null;
}

export function countPdfPages(buffer) {
  const text = Buffer.isBuffer(buffer) ? buffer.toString('latin1') : String(buffer || '');
  const pages = (text.match(/\/Type\s*\/Page(?![s])/g) || []).length;
  if (pages) return pages;
  const count = text.match(/\/Count\s+(\d+)/);
  return count ? Number(count[1]) : 0;
}

const decodeXml = text => String(text)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

// 生成成功不等于内容正常：模型把对象 String() 成 "[object Object]" 时，
// 正文依然非空，结构校验也过得去，所以必须单独识别占位文本。
const PLACEHOLDER_EXACT = /^(?:\[object Object\]|undefined|null)$/i;
const PLACEHOLDER_REPEAT = /(?:\[object Object\]|undefined|null|todo|tbd|placeholder|占位(?:符|文本)?)/i;

function isPlaceholderText(value) {
  const text = String(value ?? '').trim();
  if (!text) return false;
  if (PLACEHOLDER_EXACT.test(text) || text.includes('[object Object]')) return true;
  return false;
}

function textHasPlaceholder(texts) {
  const values = texts.map(value => String(value ?? '').trim()).filter(Boolean);
  if (values.some(isPlaceholderText)) return true;
  return values.length >= 2 && values.every(value => value === values[0]) && PLACEHOLDER_REPEAT.test(values[0]);
}

function cellDisplay(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (typeof value.text === 'string') return value.text;
    if (typeof value.result === 'string') return value.result;
  }
  return '';
}

function slideText(xml) {
  return [...String(xml).matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(match => decodeXml(match[1])).join('').trim();
}

// 按文本框边界估算容量：宽 × 高各能放多少个字（按字号近似），不依赖视觉渲染。
function overflowOf(xml, text) {
  const boxes = [...String(xml).matchAll(/<p:sp>([\s\S]*?)<\/p:sp>/g)].map(match => match[1]);
  if (!boxes.length) return text.length > MAX_SLIDE_CHARS;
  let overflow = false;
  for (const box of boxes) {
    const ext = box.match(/<a:ext\s+cx="(\d+)"\s+cy="(\d+)"/);
    const body = [...box.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map(match => decodeXml(match[1])).join('');
    if (!body) continue;
    const size = Number(box.match(/<a:rPr[^>]*\bsz="(\d+)"/)?.[1] || 1800) / 100;
    if (!ext) { if (body.length > MAX_SLIDE_CHARS) overflow = true; continue; }
    const widthPt = Number(ext[1]) / 12700, heightPt = Number(ext[2]) / 12700;
    const perLine = Math.max(4, Math.floor(widthPt / (size * 0.55)));
    const lines = Math.max(1, Math.floor(heightPt / (size * 1.25)));
    if (body.length > perLine * lines) overflow = true;
  }
  return overflow;
}

export async function inspectPresentation(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/.test(name))
    .sort((left, right) => Number(left.match(/(\d+)\.xml$/)[1]) - Number(right.match(/(\d+)\.xml$/)[1]));
  const reasons = [];
  const slides = [];
  for (const name of names) {
    const xml = await zip.file(name).async('string');
    const text = slideText(xml);
    const blank = !text && !/<p:pic|<a:blip/.test(xml);
    const overflow = !blank && overflowOf(xml, text);
    const index = Number(name.match(/(\d+)\.xml$/)[1]);
    if (blank) reasons.push(`blank-slide:${index}`);
    if (overflow) reasons.push(`text-overflow:${index}`);
    if (!blank && textHasPlaceholder([text]) && !reasons.includes('placeholder-text')) reasons.push('placeholder-text');
    slides.push({ index, blank, overflow });
  }
  if (!names.length) reasons.push('no-slides');
  return { slides: names.length, slideDetails: slides.slice(0, 50), reasons };
}

export async function inspectDocument(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('docx 缺少正文');
  const paragraphs = [...xml.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)];
  const texts = paragraphs.map(match => decodeXml(match[1].replace(/<[^>]+>/g, '')).trim()).filter(Boolean);
  const text = texts.join('').trim();
  const reasons = [];
  if (!text) reasons.push('empty-document');
  else if (textHasPlaceholder(texts)) reasons.push('placeholder-text');
  return { paragraphs: paragraphs.length, reasons };
}

export async function inspectWorkbook(file) {
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(file);
  const reasons = [];
  for (const sheet of workbook.worksheets) {
    if (!sheet.actualRowCount) reasons.push(`blank-sheet:${sheet.name}`.slice(0, 60));
    sheet.eachRow({ includeEmpty: false }, row => {
      row.eachCell({ includeEmpty: false }, cell => {
        const value = cell.value;
        const error = value && typeof value === 'object' ? (value.error || value.result?.error) : (typeof value === 'string' && SHEET_ERRORS.includes(value) ? value : null);
        if (error) reasons.push(`formula-error:${sheet.name}!${cell.address}`.slice(0, 80));
        if (isPlaceholderText(cellDisplay(value)) && !reasons.includes('placeholder-text')) reasons.push('placeholder-text');
      });
    });
  }
  if (!workbook.worksheets.length) reasons.push('no-sheets');
  return { sheets: workbook.worksheets.length, sheetNames: workbook.worksheets.map(sheet => sheet.name).slice(0, 20), reasons };
}

const execFileAsync = (file, args, options) => new Promise((resolve, reject) => {
  execFile(file, args, options, (error, stdout, stderr) => error ? reject(Object.assign(error, { stderr: String(stderr || '') })) : resolve({ stdout, stderr }));
});

async function render(file, { soffice, outputDir, timeoutMs }) {
  await fs.mkdir(outputDir, { recursive: true });
  const base = path.basename(file, path.extname(file));
  const run = args => execFileAsync(soffice, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
  try {
    await run(['--headless', '--norestore', '--convert-to', 'pdf', '--outdir', outputDir, file]);
    const pdf = path.join(outputDir, `${base}.pdf`);
    const buffer = await fs.readFile(pdf);
    const pages = countPdfPages(buffer);
    const artifacts = [pdf];
    try {
      await run(['--headless', '--norestore', '--convert-to', 'png', '--outdir', outputDir, file]);
      const png = path.join(outputDir, `${base}.png`);
      if (existsSync(png)) artifacts.push(png);
    } catch { /* 截图失败不影响 PDF 页数校验。 */ }
    return { pages, artifacts };
  } catch (error) {
    const detail = String(error?.stderr || error?.message || '').replace(file, path.basename(file)).slice(0, 200);
    return { pages: 0, artifacts: [], error: detail || 'LibreOffice 渲染失败' };
  }
}

/**
 * 校验单个交付物。返回项目内相对 artifact 路径；绝不把绝对路径写进结果或错误。
 * LibreOffice 不可用时保留结构校验并标 render:'skipped'，不因此判失败。
 */
export async function verifyOfficeFile(file, {
  root = path.dirname(file),
  soffice = null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  renderImpl = render,
  now = () => new Date().toISOString()
} = {}) {
  const ext = path.extname(file).toLowerCase();
  const result = { type: ext.slice(1), status: 'ready', reasons: [], render: 'skipped', artifacts: [], checkedAt: now() };
  try {
    if (ext === '.docx') Object.assign(result, await inspectDocument(await fs.readFile(file)));
    else if (ext === '.pptx') Object.assign(result, await inspectPresentation(await fs.readFile(file)));
    else if (ext === '.xlsx') Object.assign(result, await inspectWorkbook(file));
    else return result;
  } catch (error) {
    result.status = 'needs_review';
    result.reasons.push(`unreadable:${String(error?.message || '文件无法重新打开').slice(0, 120)}`);
    return result;
  }
  const binary = soffice === null ? findSoffice() : soffice;
  if (binary && ['.docx', '.pptx'].includes(ext)) {
    const outputDir = path.join(root, 'deliverables', '.review');
    const rendered = await renderImpl(file, { soffice: binary, outputDir, timeoutMs });
    result.render = rendered.error ? 'failed' : 'completed';
    result.pages = rendered.pages || undefined;
    if (rendered.error) result.reasons.push(`render-failed:${rendered.error}`);
    if (rendered.pages === 0) result.reasons.push('render-empty-page-count');
    result.artifacts = rendered.artifacts.map(item => path.relative(root, item).replaceAll('\\', '/'));
  }
  if (result.reasons.length) result.status = 'needs_review';
  return result;
}

