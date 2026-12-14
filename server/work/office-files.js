// 办公文件生成：不依赖终端，不引入新依赖。docx/pptx 用 JSZip 写最小 OOXML，xlsx 用现有 exceljs。
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';

const xml = value => String(value ?? '').replace(/[<>&"']/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[char]));
const ensureDir = file => fs.mkdirSync(path.dirname(file), { recursive: true });

// 模型经常把段落写成 {text: '...'}；只接受这一种对象，其余类型直接报错，
// 不能 String() 成 "[object Object]" 再落盘成一份看起来非空的坏文档。
const previewOf = value => {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    return `「${String(text).replace(/\s+/g, ' ').slice(0, 80)}」`;
  } catch {
    return `（${Array.isArray(value) ? 'array' : typeof value}）`;
  }
};

function textItemOf(value, label) {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1 && (keys[0] === 'text' || keys[0] === 'content') && typeof value[keys[0]] === 'string') {
      return value[keys[0]];
    }
  }
  throw new Error(`${label} 必须是字符串，或只含一个 text/content 字符串的对象；收到 ${previewOf(value)}`);
}

function textListOf(value, field) {
  if (!Array.isArray(value)) throw new Error(`${field} 必须是数组（每项是字符串或 {text:"..."}）；收到 ${previewOf(value)}`);
  return value.map((item, index) => textItemOf(item, `${field}[${index}]`)).filter(Boolean).slice(0, 500);
}

function cellOf(value, label) {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value instanceof Date) return value;
  throw new Error(`${label} 只支持字符串、数字、布尔、日期或 null；收到 ${previewOf(value)}`);
}

export async function writeDocx(file, input = {}) {
  const source = input.paragraphs !== undefined
    ? input.paragraphs
    : (typeof input.text === 'string' ? input.text.split(/\r?\n/) : input.text);
  const paragraphs = textListOf(source, 'paragraphs');
  const body = paragraphs.map(line => `<w:p><w:r><w:t xml:space="preserve">${xml(line)}</w:t></w:r></w:p>`).join('');
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr/></w:body></w:document>`);
  ensureDir(file);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return { path: file, paragraphs: paragraphs.length };
}

export async function writePptx(file, input = {}) {
  if (input.slides !== undefined && !Array.isArray(input.slides)) throw new Error(`slides 必须是数组；收到 ${previewOf(input.slides)}`);
  const slides = (Array.isArray(input.slides) ? input.slides : []).slice(0, 100);
  slides.forEach((slide, index) => {
    if (!slide || typeof slide !== 'object' || Array.isArray(slide)) throw new Error(`slides[${index}] 必须是对象；收到 ${previewOf(slide)}`);
    if (slide.title !== undefined) textItemOf(slide.title, `slides[${index}].title`);
    if (slide.lines !== undefined && !Array.isArray(slide.lines)) throw new Error(`slides[${index}].lines 必须是数组；收到 ${previewOf(slide.lines)}`);
    if (slide.lines === undefined && slide.text !== undefined && typeof slide.text !== 'string') throw new Error(`slides[${index}].text 必须是字符串；收到 ${previewOf(slide.text)}`);
    for (const [lineIndex, line] of (Array.isArray(slide.lines) ? slide.lines : []).entries()) textItemOf(line, `slides[${index}].lines[${lineIndex}]`);
  });
  const zip = new JSZip();
  const overrides = slides.map((_, index) => `<Override PartName="/ppt/slides/slide${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('');
  zip.file('[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>${overrides}</Types>`);
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>');
  const ids = slides.map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 1}"/>`).join('');
  zip.file('ppt/presentation.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${ids}</p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${slides.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${index + 1}.xml"/>`).join('')}</Relationships>`);
  slides.forEach((slide, index) => {
    const rawLines = slide.lines !== undefined ? slide.lines : (typeof slide.text === 'string' ? slide.text.split(/\r?\n/) : []);
    const lines = textListOf(rawLines, `slides[${index}].lines`);
    const titleText = slide.title === undefined ? '' : textItemOf(slide.title, `slides[${index}].title`);
    const title = titleText ? `<p:sp><p:txBody><a:bodyPr/><a:p><a:r><a:t>${xml(titleText)}</a:t></a:r></a:p></p:txBody></p:sp>` : '';
    const text = lines.map(line => `<a:p><a:r><a:t>${xml(line)}</a:t></a:r></a:p>`).join('');
    zip.file(`ppt/slides/slide${index + 1}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>${title}<p:sp><p:txBody><a:bodyPr/><a:lstStyle/>${text || '<a:p/>'}</p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
  });
  ensureDir(file);
  fs.writeFileSync(file, await zip.generateAsync({ type: 'nodebuffer' }));
  return { path: file, slides: slides.length };
}

export async function writeXlsx(file, input = {}) {
  if (input.sheets !== undefined && !Array.isArray(input.sheets)) throw new Error(`sheets 必须是数组；收到 ${previewOf(input.sheets)}`);
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  const sheets = (Array.isArray(input.sheets) ? input.sheets : [{ name: 'Sheet1', rows: input.rows }]).slice(0, 50);
  for (const [sheetIndex, sheet] of sheets.entries()) {
    if (!sheet || typeof sheet !== 'object' || Array.isArray(sheet)) throw new Error(`sheets[${sheetIndex}] 必须是对象；收到 ${previewOf(sheet)}`);
    if (sheet.name !== undefined && typeof sheet.name !== 'string') throw new Error(`sheets[${sheetIndex}].name 必须是字符串；收到 ${previewOf(sheet.name)}`);
    if (sheet.rows !== undefined && !Array.isArray(sheet.rows)) throw new Error(`sheets[${sheetIndex}].rows 必须是数组；收到 ${previewOf(sheet.rows)}`);
    const rows = Array.isArray(sheet.rows) ? sheet.rows.slice(0, 5000) : [];
    for (const [rowIndex, row] of rows.entries()) {
      if (!Array.isArray(row)) throw new Error(`sheets[${sheetIndex}].rows[${rowIndex}] 必须是数组；收到 ${previewOf(row)}`);
      for (const [cellIndex, cell] of row.slice(0, 100).entries()) cellOf(cell, `sheets[${sheetIndex}].rows[${rowIndex}][${cellIndex}]`);
    }
    const worksheet = workbook.addWorksheet(String(sheet.name || 'Sheet1').slice(0, 31));
    for (const row of rows) worksheet.addRow(row.slice(0, 100));
  }
  ensureDir(file);
  await workbook.xlsx.writeFile(file);
  return { path: file, sheets: sheets.length };
}
