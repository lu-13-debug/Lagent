// 工具结果进入模型上下文前的统一整形：成功结果带 ok/tool，超大输出落盘只留摘要；
// 错误统一成 error_class + retryable + next_hint，模型不需要从自由文本里猜该怎么补救。
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const HINTS = {
  timeout: '重试或缩小命令范围；长时间任务请放到后台。',
  network: '检查网络或代理后重试；不要连续重试同一地址。',
  permission: '需要用户授权或换只读方式；不要绕道执行。',
  not_found: '确认路径或名称；先用 list_files 或 search 找到目标再读。',
  syntax: '先修正语法错误再运行；不要忽略退出码。',
  unknown: '检查参数与前置条件；仍失败就把原始错误告诉用户。'
};

function classOf(code, message) {
  const value = `${code || ''} ${message || ''}`;
  if (/timeout|timed out|超时/i.test(value)) return 'timeout';
  if (/network|econn|enotfound|eai_again|fetch failed|网络|连接失败/i.test(value)) return 'network';
  if (/permission|denied|eacces|eperm|拒绝|权限|无权|不允许/i.test(value)) return 'permission';
  if (/not_found|enoent|不存在|没有找到|找不到/i.test(value)) return 'not_found';
  if (/syntax|unexpected token|语法/i.test(value)) return 'syntax';
  return 'unknown';
}

function inferredCode(message) {
  if (/超时|timeout/i.test(message)) return 'timeout';
  if (/不存在|没有找到|找不到/i.test(message)) return 'not_found';
  if (/拒绝|权限|无权|不允许/i.test(message)) return 'permission_denied';
  if (/已存在|重复|冲突/i.test(message)) return 'conflict';
  if (/超过|过大|太多|不能|必须|无效/i.test(message)) return 'invalid_argument';
  return 'tool_failed';
}

function safeName(name) {
  const value = String(name || 'tool').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return value.slice(0, 40) || 'tool';
}

/** 3–5 行摘要：优先取结果里的正文，避免给模型一串转义后的 JSON。 */
function summarizeOutput(output, { lines = 5, width = 160 } = {}) {
  let text = '';
  if (typeof output === 'string') text = output;
  else if (output && typeof output === 'object' && !Buffer.isBuffer(output)) {
    for (const key of ['output', 'stdout', 'content', 'text', 'message']) {
      if (typeof output[key] === 'string' && output[key].trim()) { text = output[key]; break; }
    }
    if (!text) text = JSON.stringify(output);
  } else text = String(output ?? '');
  return text.split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .slice(0, lines)
    .map(line => (line.length > width ? `${line.slice(0, width)}…` : line))
    .join('\n')
    .slice(0, 800);
}

function persistArtifact({ dir, name, raw, ext = '.json' }) {
  if (!dir) return null;
  try {
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${safeName(name)}-${Date.now()}-${randomUUID().slice(0, 8)}${ext}`);
    writeFileSync(file, raw, 'utf8');
    return file;
  } catch {
    return null;
  }
}

/** 成功结果：小结果保留字段，超大结果落盘后只回引用与摘要，二进制只回字节数。 */
export function toolResultText({ tool, output, limit = 6000, artifactDir, artifactName, onArtifact } = {}) {
  if (Buffer.isBuffer(output)) {
    return JSON.stringify({ ok: true, tool, binary: true, bytes: output.length, hint: '二进制输出已省略；需要内容请用对应的解析工具。' });
  }
  const raw = JSON.stringify(output ?? null);
  const size = typeof raw === 'string' ? raw.length : 0;
  if (size > limit) {
    const ref = persistArtifact({ dir: artifactDir, name: artifactName || tool, raw });
    if (ref) {
      if (typeof onArtifact === 'function') onArtifact(ref);
      return JSON.stringify({
        ok: true,
        tool,
        truncated: true,
        bytes: size,
        artifact_ref: ref,
        summary: summarizeOutput(output),
        hint: `完整输出已写入 artifact_ref（${size} 字符）；先看摘要，需要细节再读取该文件，不要重复执行同一操作。`
      });
    }
    return JSON.stringify({
      ok: true,
      tool,
      truncated: true,
      summary: String(raw).slice(0, limit),
      hint: `输出超过 ${limit} 字符，已截断；需要细节请缩小查询范围或分段读取。`
    });
  }
  const body = output && typeof output === 'object' && !Array.isArray(output) ? output : { data: output ?? null };
  return JSON.stringify({ ...body, ok: true, tool });
}

/** Office 文档：小文档保持「文件：路径 + 正文」，超过上限时落盘为纯文本，只回摘要与引用。 */
export function toolOfficeResultText({ tool = 'read_office', path: filePath, text, limit = 20000, truncated = false, artifactDir, artifactName, onArtifact } = {}) {
  const body = String(text || '');
  if (body.length > limit) {
    const ref = persistArtifact({ dir: artifactDir, name: artifactName || tool, raw: body, ext: '.txt' });
    if (ref) {
      if (typeof onArtifact === 'function') onArtifact(ref);
      return JSON.stringify({
        ok: true,
        tool,
        path: filePath,
        truncated: true,
        bytes: body.length,
        artifact_ref: ref,
        summary: summarizeOutput(body),
        hint: `正文超过 ${limit} 字符已落盘；先看摘要，需要细节用 read_file 读 artifact_ref，不要整篇重读。`
      });
    }
  }
  return `文件：${filePath}\n${body.slice(0, limit)}${body.length > limit || truncated ? '\n（正文过长，已截断）' : ''}`;
}

/** 错误结果：保留原始 code，同时给出机器可判别的 error_class 与下一步建议。 */
export function toolErrorText({ tool, error } = {}) {
  const message = String(error?.message || '工具执行失败').slice(0, 1000);
  const code = typeof error?.code === 'string' && error.code ? error.code : inferredCode(message);
  const errorClass = classOf(code, message);
  return JSON.stringify({
    ok: false,
    tool,
    code,
    error_class: errorClass,
    retryable: error?.retryable === true || errorClass === 'timeout' || errorClass === 'network',
    message,
    next_hint: HINTS[errorClass],
    ...(error?.details && typeof error.details === 'object' ? { details: error.details } : {})
  });
}
