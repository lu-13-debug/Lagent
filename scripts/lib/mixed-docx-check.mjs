import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';

const decodeXml = text => String(text)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

// 步骤状态和 artifacts 都通过，也不代表 docx 正文可用：模型可能把对象写成了
// 字面量 [object Object]。mixed 任务必须解包正文，检查占位符、长度和关键词。
export async function checkMixedDocx({ workspace, startedAt = '', id = 'mixed' } = {}) {
  if (id !== 'mixed') return { problems: [], docs: [] };
  const dir = path.join(String(workspace || ''), 'deliverables');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { names = []; }
  const since = Date.parse(startedAt) || 0;
  const files = names
    .filter(name => /\.docx$/i.test(name))
    .map(name => path.join(dir, name))
    .filter(file => {
      try { return !since || fs.statSync(file).mtimeMs >= since - 2000; } catch { return false; }
    });
  if (!files.length) return { problems: ['mixed 任务没有生成本次 docx'], docs: [] };
  const problems = [];
  const docs = [];
  for (const file of files) {
    const name = path.basename(file);
    try {
      const zip = await JSZip.loadAsync(fs.readFileSync(file));
      const xml = await zip.file('word/document.xml')?.async('string');
      if (!xml) throw new Error('缺少 word/document.xml');
      const paragraphs = [...xml.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)]
        .map(match => decodeXml(match[1].replace(/<[^>]+>/g, '')).trim())
        .filter(Boolean);
      const text = paragraphs.join('');
      const compact = text.replace(/\s+/g, '');
      const keywords = ['slugify', 'todos', 'report'].filter(keyword => text.toLowerCase().includes(keyword));
      docs.push({ name, paragraphs: paragraphs.length, chars: compact.length, keywords });
      if (/\[object Object\]|\b(?:undefined|null)\b/i.test(text)) problems.push(`${name} 正文含占位符`);
      if (compact.length < 200) problems.push(`${name} 正文不足 200 字（${compact.length}）`);
      if (!keywords.length) problems.push(`${name} 未包含 slugify/todos/report 关键词`);
    } catch (error) {
      problems.push(`${name} 无法读取：${error.message}`);
    }
  }
  return { problems, docs };
}
