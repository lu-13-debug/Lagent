// 外部 Agent 会话正文的通用清洗与归一化，不依赖具体 Agent 格式。
const MAX_MESSAGE_CHARS = 8000;
const MAX_TOOL_CHARS = 400;

export const tokenCount = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;

export function toIso(value, fallback = '') {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e11 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value === 'string' && value.trim()) {
    const text = value.trim();
    if (/^\d+(?:\.\d+)?$/.test(text)) return toIso(Number(text), fallback);
    const parsed = Date.parse(text);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return fallback;
}

export function cleanChatText(raw, role = '') {
  let body = String(raw || '');
  const queryStart = body.indexOf('<user_query>');
  if (queryStart >= 0) {
    const rest = body.slice(queryStart + '<user_query>'.length);
    const end = rest.indexOf('</user_query>');
    body = end >= 0 ? rest.slice(0, end) : rest;
  }
  // 去掉 Claude 注入的 system-reminder 等噪声块（可能嵌套多段）。
  let guard = 0;
  while (guard < 30) {
    guard += 1;
    const start = body.indexOf('<system-reminder>');
    const end = body.indexOf('</system-reminder>');
    if (start < 0 || end < start) break;
    body = body.slice(0, start) + body.slice(end + '</system-reminder>'.length);
  }
  body = body.replace(/<system-reminder>[\s\S]*$/, '').trim();
  if (!body) return '';
  if (body.length > MAX_MESSAGE_CHARS) return `${body.slice(0, MAX_MESSAGE_CHARS)}\n…（已截断）`;
  return body;
}

export function summarizeToolInput(input) {
  if (input == null) return '';
  if (typeof input === 'string') return input.replace(/\s+/g, ' ').trim().slice(0, MAX_TOOL_CHARS);
  try {
    const text = JSON.stringify(input);
    return text.length > MAX_TOOL_CHARS ? `${text.slice(0, MAX_TOOL_CHARS)}…` : text;
  } catch { return ''; }
}

export function previewOf(text, max = 180) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

export function addTokens(target, usage) {
  if (!usage || typeof usage !== 'object') return target;
  const input = tokenCount(usage.input_tokens ?? usage.inputTokens ?? usage.tokens_input ?? usage.prompt_tokens);
  const output = tokenCount(usage.output_tokens ?? usage.outputTokens ?? usage.tokens_output ?? usage.completion_tokens);
  const cacheRead = tokenCount(usage.cache_read_input_tokens ?? usage.cacheReadInputTokens ?? usage.cached_input_tokens ?? usage.cache_read_tokens ?? usage.tokens_cache_read);
  const cacheWrite = tokenCount(usage.cache_creation_input_tokens ?? usage.cacheCreationInputTokens ?? usage.cache_write_tokens ?? usage.tokens_cache_write);
  const reasoning = tokenCount(usage.reasoning_tokens ?? usage.tokens_reasoning);
  target.in += input;
  target.out += output + reasoning;
  target.cacheRead += cacheRead;
  target.cacheWrite += cacheWrite;
  return target;
}

export function finishTokens(target) {
  // 与 Log Trace 一致：缓存读取在多轮里重复出现，不计入总消耗。
  const total = target.in + target.out + target.cacheWrite;
  return { in: target.in, out: target.out, cacheRead: target.cacheRead, cacheWrite: target.cacheWrite, total };
}

export function emptyTokens() {
  return { in: 0, out: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

export function pushMessage(list, message, max = 400) {
  if (!message || !message.text) return;
  list.push(message);
  if (list.length > max) list.splice(0, list.length - max);
}

export function lastConversationMessage(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const item = messages[index];
    if (item.kind !== 'thinking' && item.kind !== 'result' && item.text) return item;
  }
  return messages[messages.length - 1] || null;
}
