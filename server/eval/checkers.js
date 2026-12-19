// 评测验收共用的结构化解析与判分工具：优先解析标题/表格/列表/CSV/JSON/Office 结构，
// 只在语义判断时退回文本匹配，避免靠整串文本猜结构。
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';

export const normalize = value => String(value ?? '').replace(/\s+/g, '');
export const chineseCount = value => (String(value ?? '').match(/[\u3400-\u9fff]/g) || []).length;
export const hits = (text, tokens) => { const source = String(text ?? ''); return tokens.filter(token => source.includes(token)); };
export const visibleFiles = dir => readdirSync(dir).filter(name => !name.startsWith('.') && !name.startsWith('~$'));
export const placeholderHits = text => String(text ?? '').match(/待补充|TODO|TBD|占位|XXX|Lorem/g) || [];
export const doiList = text => [...new Set(String(text ?? '').match(/10\.\d{4,}\/[A-Za-z0-9._-]+/g) || [])];

// RFC 4180 风格 CSV：支持 BOM、CRLF、引号与转义引号。
export function parseCsv(input) {
  const text = String(input ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const pushRow = () => {
    row.push(cell);
    cell = '';
    if (!(row.length === 1 && row[0] === '')) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      pushRow();
    } else cell += ch;
  }
  if (cell !== '' || row.length) pushRow();
  const headers = rows[0] || [];
  return {
    headers,
    rows: rows.slice(1).map(cells => ({ cells, ...Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? ''])) })),
  };
}

export function parseJson(text) {
  try { return { ok: true, value: JSON.parse(String(text ?? '').trim()) }; }
  catch (error) { return { ok: false, value: null, error: error?.message || 'JSON 解析失败' }; }
}

const splitTableRow = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());

export function parseMarkdown(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n');
  const lines = source.split('\n');
  const headings = [];
  const sections = [];
  const listItems = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const heading = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading) {
      const entry = { level: heading[1].length, text: heading[2].trim(), line: index };
      headings.push(entry);
      sections.push({ ...entry, bodyLines: [] });
      continue;
    }
    if (sections.length) sections.at(-1).bodyLines.push(line);
    const item = line.match(/^\s*(?:([-*+])|(\d+)[.)、])\s+(.+)$/);
    if (item) listItems.push({ ordered: Boolean(item[2]), marker: item[1] || `${item[2]}${line.trim()[item[2].length]}`, text: item[3], line: index });
  }
  const tables = [];
  const isRow = line => /^\s*\|.*\|\s*$/.test(line);
  const isSeparator = line => /^\s*\|[\s:|-]+\|\s*$/.test(line);
  for (let index = 0; index < lines.length; index += 1) {
    if (!isRow(lines[index]) || !isSeparator(lines[index + 1] || '')) continue;
    const header = splitTableRow(lines[index]);
    const rows = [];
    let cursor = index + 2;
    while (cursor < lines.length && isRow(lines[cursor])) { rows.push(splitTableRow(lines[cursor])); cursor += 1; }
    tables.push({ header, rows, startLine: index });
    index = cursor - 1;
  }
  return {
    text: source,
    lines,
    headings,
    sections: sections.map(section => ({ ...section, body: section.bodyLines.join('\n') })),
    tables,
    listItems,
    hasTable: tables.length > 0,
    hasFence: lines.some(line => line.trim().startsWith('```')),
  };
}

export function hasHeadingNamed(doc, names) {
  const list = Array.isArray(names) ? names : [names];
  return list.some(name => doc.headings.some(heading => heading.text.includes(name)));
}

export function isStructuredText(doc) {
  return doc.headings.length > 0 || doc.listItems.length > 0 || doc.tables.length > 0;
}

export function gradeRubric(graded) {
  if (!graded) return { mandatory: [], bonus: [], bonusNeed: 0, verdict: '不合格' };
  const mandatory = graded.mandatory.map(([item, ok, detail]) => ({ item, ok: Boolean(ok), detail: detail === undefined ? '' : String(detail) }));
  const bonus = graded.bonus.map(([item, ok, detail]) => ({ item, ok: Boolean(ok), detail: detail === undefined ? '' : String(detail) }));
  const mOk = mandatory.length > 0 && mandatory.every(entry => entry.ok);
  const bOk = bonus.filter(entry => entry.ok).length;
  const bonusNeed = Math.ceil(bonus.length * 2 / 3 - 1e-9);
  return { mandatory, bonus, bonusNeed, verdict: mOk ? (bOk >= bonusNeed ? '优秀' : '合格') : '不合格' };
}

export function applyGrade(run, graded) {
  if (!graded) { run.error = run.error || '交付物不存在或无法评分'; return; }
  const result = gradeRubric(graded);
  run.mandatory = result.mandatory;
  run.bonus = result.bonus;
  run.bonusNeed = result.bonusNeed;
  run.verdict = result.verdict;
}

export function pythonJson(code, args, { timeoutMs = 60000 } = {}) {
  const result = spawnSync(process.env.LAGENT_PYTHON || 'python', ['-c', code, ...args], {
    encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  if (result.status !== 0) throw new Error(`python 读取失败：${(result.stderr || result.stdout || '').slice(-300)}`);
  return JSON.parse(result.stdout);
}

const DOCX_PY = `
import sys, json
from docx import Document
doc = Document(sys.argv[1])
paras = doc.paragraphs
texts = [p.text.strip() for p in paras if p.text.strip()]
styles = [p.style.name if p.style is not None else '' for p in paras if p.text.strip()]
lists = 0
for p in paras:
    pPr = p._p.pPr
    styled = p.style is not None and p.style.name.lower().startswith('list')
    if (pPr is not None and pPr.numPr is not None) or styled: lists += 1
tables = [[[c.text.strip() for c in row.cells] for row in t.rows] for t in doc.tables]
flat = '\\n'.join(texts) + '\\n' + '\\n'.join('\\t'.join('|'.join(r) for r in t) for t in tables)
headings = [{'text': t, 'style': s} for t, s in zip(texts, styles) if s.startswith('Heading') or s.startswith('标题') or s == 'Title']
print(json.dumps({'paragraphs': len(texts), 'chinese': len([ch for ch in flat if '\\u4e00' <= ch <= '\\u9fff']), 'tables': tables, 'lists': lists, 'headings': headings, 'allText': flat}, ensure_ascii=False))
`;

const PPTX_PY = `
import sys, json
from pptx import Presentation
prs = Presentation(sys.argv[1])
slides = []
for s in prs.slides:
    texts = []
    tables = charts = pictures = 0
    for sh in s.shapes:
        if sh.__class__.__name__ == 'Picture': pictures += 1
        if sh.has_text_frame: texts.append(sh.text_frame.text)
        if getattr(sh, 'has_table', False) and sh.has_table: tables += 1
        if getattr(sh, 'has_chart', False) and sh.has_chart: charts += 1
    notes = ''
    if s.has_notes_slide and s.notes_slide.notes_text_frame is not None: notes = s.notes_slide.notes_text_frame.text
    slides.append({'text': '\\n'.join(texts), 'notes': notes, 'tables': tables, 'charts': charts, 'pictures': pictures, 'shapes': len(s.shapes)})
print(json.dumps({'width': prs.slide_width, 'height': prs.slide_height, 'slides': slides}, ensure_ascii=False))
`;

const XLSX_PY = `
import sys, json
from openpyxl import load_workbook
wb = load_workbook(sys.argv[1], data_only=False)
out = {}
for ws in wb.worksheets:
    cells = []
    for row in ws.iter_rows():
        for c in row:
            v = c.value
            if v is None: continue
            formula = ''
            if isinstance(v, str) and v.startswith('='):
                formula = v[1:]
            cells.append({'row': c.row, 'col': c.column, 'value': '' if formula else str(v), 'formula': formula})
    out[ws.title] = cells
print(json.dumps(out, ensure_ascii=False))
`;

export const readDocx = file => pythonJson(DOCX_PY, [file]);
export const readPptx = file => pythonJson(PPTX_PY, [file]);
export const readXlsx = file => pythonJson(XLSX_PY, [file]);

// 把 openpyxl 单元格列表按行聚合，便于按表头/公式列做结构判断。
export function xlsxRows(cells) {
  const grouped = new Map();
  for (const cell of cells || []) {
    if (!grouped.has(cell.row)) grouped.set(cell.row, { n: cell.row, cells: [] });
    grouped.get(cell.row).cells.push({ col: cell.col, value: cell.value ?? '', formula: cell.formula || '' });
  }
  return [...grouped.values()].sort((a, b) => a.n - b.n).map(row => ({ n: row.n, cells: row.cells.sort((a, b) => a.col - b.col) }));
}

export function readTextFile(file) {
  return readFileSync(file, 'utf8');
}
