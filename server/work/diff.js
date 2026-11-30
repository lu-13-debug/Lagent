import { createHash } from 'node:crypto';

// 把 git 的 unified diff 解析成结构化数据：文件 → hunk → 行。
// 界面只认这里的结构，不再各自解析文本；行级评审也按 path/side/行号 锚定。
const MAX_FILES = 300;
const MAX_HUNKS_PER_FILE = 500;
const MAX_LINES_PER_FILE = 4000;

function unquote(value) {
  let text = String(value || '').trim();
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    text = text.slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .replace(/\\t/g, '\t')
      .replace(/\\n/g, '\n');
  }
  return text;
}

// a/xxx 或 b/xxx → xxx；/dev/null 表示新增/删除，返回空串。
function stripDiffPrefix(value) {
  const file = unquote(value);
  if (!file || file === '/dev/null') return '';
  return /^[ab]\//.test(file) ? file.slice(2) : file;
}

function headerPaths(line) {
  const rest = line.slice('diff --git '.length);
  // 路径里可能有空格，git 用引号包起来；没引号时用最后一个 " b/" 分隔。
  const split = stripDiffPrefixQuoted(rest);
  return split;
}

function stripDiffPrefixQuoted(rest) {
  const value = String(rest || '').trim();
  if (value.startsWith('"')) {
    // "a/path with space" "b/path with space"
    const match = /^("(?:[^"\\]|\\.)*")\s+("(?:[^"\\]|\\.)*")$/.exec(value);
    if (match) return { oldPath: stripDiffPrefix(match[1]), path: stripDiffPrefix(match[2]) };
  }
  const index = value.lastIndexOf(' b/');
  if (index > 0) return { oldPath: stripDiffPrefix(value.slice(0, index)), path: stripDiffPrefix(value.slice(index + 1)) };
  const legacy = value.lastIndexOf(' ');
  if (legacy > 0) return { oldPath: stripDiffPrefix(value.slice(0, legacy)), path: stripDiffPrefix(value.slice(legacy + 1)) };
  return { oldPath: stripDiffPrefix(value), path: stripDiffPrefix(value) };
}

function countLines(text) {
  const value = String(text ?? '');
  if (!value) return 0;
  const lines = value.split(/\r?\n/);
  return lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
}

/** 行内容指纹：评审批注用它跟随被移动的行；忽略首尾空白，保留缩进变化以外的一切。 */
export function lineHash(text) {
  return createHash('sha1').update(String(text ?? '').trim()).digest('hex');
}

// 新增文件没有 diff 头：直接按内容合成一个全 + 的 hunk。
export function addedFileDiff(filePath, content, { maxLines = MAX_LINES_PER_FILE } = {}) {
  const lines = String(content ?? '').split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const kept = maxLines > 0 ? lines.slice(0, maxLines) : lines;
  return {
    path: String(filePath || ''),
    oldPath: '',
    status: 'added',
    binary: false,
    additions: lines.length,
    deletions: 0,
    truncated: kept.length < lines.length,
    hunks: [{
      header: `@@ -0,0 +1,${lines.length} @@`,
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: lines.length,
      lines: kept.map((text, index) => ({ kind: 'add', oldLine: null, newLine: index + 1, text }))
    }]
  };
}

/**
 * 解析 `git diff` 输出。
 * @returns {{ files: Array, truncated: boolean, additions: number, deletions: number }}
 */
export function parseUnifiedDiff(input, { maxFiles = MAX_FILES } = {}) {
  const files = [];
  let current = null;
  let hunk = null;
  let oldLine = 0;
  let newLine = 0;
  let truncated = false;
  let lineBudget = 0;

  const finishFile = () => {
    if (!current) return;
    files.push(current);
    current = null;
    hunk = null;
  };
  const ensureFile = (oldPath, filePath) => {
    if (current) return;
    if (files.length >= maxFiles) { truncated = true; return; }
    current = {
      path: filePath || oldPath || '',
      oldPath: oldPath || '',
      status: 'modified',
      binary: false,
      additions: 0,
      deletions: 0,
      truncated: false,
      hunks: []
    };
    lineBudget = 0;
  };

  for (const raw of String(input || '').split(/\r?\n/)) {
    if (raw.startsWith('diff --git ')) {
      finishFile();
      if (files.length >= maxFiles) { truncated = true; continue; }
      const paths = headerPaths(raw);
      current = {
        path: paths.path,
        oldPath: paths.oldPath,
        status: 'modified',
        binary: false,
        additions: 0,
        deletions: 0,
        truncated: false,
        hunks: []
      };
      hunk = null;
      lineBudget = 0;
      continue;
    }
    if (raw.startsWith('--- ')) {
      const filePath = stripDiffPrefix(raw.slice(4));
      if (!current) { ensureFile(filePath, filePath); if (!current) continue; }
      if (filePath) current.oldPath = filePath;
      else { current.status = 'added'; current.oldPath = ''; }
      continue;
    }
    if (raw.startsWith('+++ ')) {
      const filePath = stripDiffPrefix(raw.slice(4));
      if (!current) { ensureFile('', filePath); if (!current) continue; }
      if (filePath) current.path = filePath;
      else current.status = 'deleted';
      continue;
    }
    if (!current) continue;
    if (raw.startsWith('new file mode')) { current.status = 'added'; continue; }
    if (raw.startsWith('deleted file mode')) { current.status = 'deleted'; continue; }
    if (raw.startsWith('rename from ')) { current.status = 'renamed'; current.oldPath = unquote(raw.slice(12)); continue; }
    if (raw.startsWith('rename to ')) { current.status = 'renamed'; current.path = unquote(raw.slice(10)); continue; }
    if (raw.startsWith('similarity index ') || raw.startsWith('index ') || raw.startsWith('old mode ') || raw.startsWith('new mode ') || raw.startsWith('dissimilarity index ')) continue;
    if (raw.startsWith('Binary files ') || raw === 'GIT binary patch') { current.binary = true; continue; }
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(raw);
    if (header) {
      oldLine = Number(header[1]);
      newLine = Number(header[3]);
      if (current.hunks.length >= MAX_HUNKS_PER_FILE) { current.truncated = true; hunk = null; continue; }
      hunk = {
        header: raw,
        section: header[5] || '',
        oldStart: oldLine,
        oldLines: header[2] === undefined ? 1 : Number(header[2]),
        newStart: newLine,
        newLines: header[4] === undefined ? 1 : Number(header[4]),
        lines: []
      };
      current.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (raw === '') continue;
    if (raw.startsWith('\\')) {
      const previous = hunk.lines[hunk.lines.length - 1];
      if (previous) previous.noNewline = true;
      continue;
    }
    const marker = raw[0];
    if (marker !== ' ' && marker !== '+' && marker !== '-') continue;
    if (lineBudget >= MAX_LINES_PER_FILE) { current.truncated = true; continue; }
    lineBudget += 1;
    const text = raw.slice(1);
    if (marker === '+') {
      current.additions += 1;
      hunk.lines.push({ kind: 'add', oldLine: null, newLine, text });
      newLine += 1;
    } else if (marker === '-') {
      current.deletions += 1;
      hunk.lines.push({ kind: 'del', oldLine, newLine: null, text });
      oldLine += 1;
    } else {
      hunk.lines.push({ kind: 'context', oldLine, newLine, text });
      oldLine += 1;
      newLine += 1;
    }
  }
  finishFile();

  return {
    files,
    truncated,
    additions: files.reduce((sum, file) => sum + (file.additions || 0), 0),
    deletions: files.reduce((sum, file) => sum + (file.deletions || 0), 0)
  };
}

/** 统计一段文本的行数，给未跟踪文件补 additions 用。 */
export function lineCount(content) {
  return countLines(content);
}
