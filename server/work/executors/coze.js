import { workError } from '../domain.js';

// Coze（扣子）Bot 执行器：把已经配好技能与连接器的办公 Bot 当成云端办公执行器。
// Token 只从环境变量或凭据库读取，不写进任务、错误或 artifacts。
const DEFAULT_BASE_URL = 'https://api.coze.cn';
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 30 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
const POLL_MS = 1000;
const MAX_REPLY = 20000;
const statusError = (message, status = 400, code = '') => Object.assign(workError(message, status), { status, ...(code ? { code } : {}) });
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function normalizeCozeInput(input, { defaultBotId = '', defaultTimeoutMs = DEFAULT_TIMEOUT_MS, defaultUserId = 'lagent' } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw statusError('Coze 输入必须为对象');
  const botId = typeof input.botId === 'string' && input.botId.trim() ? input.botId.trim() : String(defaultBotId || '').trim();
  if (!botId || botId.length > 100 || !/^[A-Za-z0-9_-]+$/.test(botId)) throw statusError('请填写有效的 Coze botId');
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if (!prompt) throw statusError('Coze 任务内容不能为空');
  if (prompt.length > 8000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(prompt)) throw statusError('Coze 任务内容无效或过长');
  const userId = typeof input.userId === 'string' && input.userId.trim() ? input.userId.trim() : String(defaultUserId || 'lagent').trim();
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(userId)) throw statusError('Coze userId 必须是 1-64 位字母、数字、下划线或短横线');
  const conversationId = typeof input.conversationId === 'string' ? input.conversationId.trim() : '';
  if (conversationId && (conversationId.length > 100 || !/^[A-Za-z0-9_-]+$/.test(conversationId))) throw statusError('Coze conversationId 无效');
  const timeoutMs = input.timeoutMs === undefined ? defaultTimeoutMs : input.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) throw statusError(`timeoutMs 必须是 ${MIN_TIMEOUT_MS}-${MAX_TIMEOUT_MS} 的整数`);
  return { botId, userId, prompt, ...(conversationId ? { conversationId } : {}), timeoutMs };
}

const redact = (value, token, limit = 2000) => {
  let text = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  if (token) text = text.split(token).join('[REDACTED]');
  text = text.replace(/\b(?:authorization|bearer|token|secret|pat_)\b\s*[:=]?\s*\S+/gi, '[REDACTED]');
  return text.slice(0, limit);
};

// 只保留 https 文件链接；不把任意协议或内网地址交给后续下载。
export function safeCozeFiles(value) {
  const urls = Array.isArray(value) ? value : [];
  const found = [];
  for (const raw of urls) {
    try {
      const url = new URL(String(raw));
      if (url.protocol !== 'https:' || url.username || url.href.slice(url.protocol.length + 2).split('/')[0].includes('@') || !url.hostname) continue;
      const href = url.href.slice(0, 2048);
      if (!found.includes(href)) found.push(href);
    } catch { /* 非法链接直接跳过。 */ }
  }
  return found.slice(0, 10);
}

function apiError(status, body, token) {
  if (status === 401 || status === 403) return statusError(redact('Coze 凭据无效或没有 Bot 权限', token), 401, 'COZE_UNAUTHORIZED');
  if (status === 429) return statusError('Coze 请求过于频繁，请稍后重试', 429, 'COZE_RATE_LIMITED');
  if (status === 404) return statusError('Coze Bot 或会话不存在', 404, 'COZE_NOT_FOUND');
  const detail = body?.msg || body?.message || `HTTP ${status}`;
  return statusError(redact(`Coze 请求失败：${detail}`, token), 502, 'COZE_REQUEST_FAILED');
}

async function postJson(fetchImpl, url, body, token, signal) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw statusError('Coze 请求已停止', 499, 'COZE_CANCELLED');
    throw statusError(redact(`Coze 网络请求失败：${error?.message || ''}`, token), 502, 'COZE_NETWORK');
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw apiError(response.status, payload, token);
  if (payload?.code && payload.code !== 0) throw statusError(redact(`Coze 返回错误：${payload.msg || payload.message || payload.code}`, token), 502, 'COZE_API_ERROR');
  return payload?.data ?? payload;
}

async function getJson(fetchImpl, url, token, signal) {
  let response;
  try {
    response = await fetchImpl(url, { method: 'GET', headers: { authorization: `Bearer ${token}` }, signal });
  } catch (error) {
    if (signal?.aborted) throw statusError('Coze 请求已停止', 499, 'COZE_CANCELLED');
    throw statusError(redact(`Coze 网络请求失败：${error?.message || ''}`, token), 502, 'COZE_NETWORK');
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw apiError(response.status, payload, token);
  if (payload?.code && payload.code !== 0) throw statusError(redact(`Coze 返回错误：${payload.msg || payload.message || payload.code}`, token), 502, 'COZE_API_ERROR');
  return payload?.data ?? payload;
}

export async function queryCoze(input, { baseUrl = DEFAULT_BASE_URL, token, fetchImpl = fetch, signal, pollMs = POLL_MS } = {}) {
  if (!token) throw statusError('Coze 未配置 API Token', 503, 'COZE_NOT_CONFIGURED');
  const root = String(baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const data = await postJson(fetchImpl, `${root}/v3/chat`, {
    bot_id: input.botId,
    stream: false,
    auto_save_history: false,
    user_id: input.userId,
    ...(input.conversationId ? { conversation_id: input.conversationId } : {}),
    additional_messages: [{ role: 'user', content: input.prompt, content_type: 'text' }],
  }, token, signal);
  const chatId = String(data?.id || '');
  const conversationId = String(data?.conversation_id || input.conversationId || '');
  if (!chatId || !conversationId) throw statusError('Coze 没有返回会话 id', 502, 'COZE_PROTOCOL');
  let status = String(data?.status || 'in_progress');
  const deadline = Date.now() + input.timeoutMs;
  while (!['completed', 'failed', 'requires_action', 'canceled'].includes(status)) {
    if (Date.now() >= deadline) throw statusError('Coze 回复超时', 504, 'COZE_TIMEOUT');
    await sleep(pollMs);
    const latest = await getJson(fetchImpl, `${root}/v3/chat/retrieve?conversation_id=${encodeURIComponent(conversationId)}&chat_id=${encodeURIComponent(chatId)}`, token, signal);
    status = String(latest?.status || status);
  }
  if (status !== 'completed') throw statusError(redact(`Coze 会话未完成：${status}`, token), 502, status === 'failed' ? 'COZE_FAILED' : 'COZE_INCOMPLETE');
  const list = await getJson(fetchImpl, `${root}/v3/chat/message/list?conversation_id=${encodeURIComponent(conversationId)}&chat_id=${encodeURIComponent(chatId)}`, token, signal);
  const messages = Array.isArray(list) ? list : Array.isArray(list?.data) ? list.data : [];
  const answers = messages
    .filter(message => message?.role === 'assistant' && message?.type === 'answer' && message?.content_type !== 'file')
    .map(message => String(message.content || '').trim())
    .filter(Boolean);
  const text = answers.join('\n\n').slice(0, MAX_REPLY);
  if (!text) throw statusError('Coze 没有返回文本回复', 502, 'COZE_EMPTY');
  const files = safeCozeFiles(messages.flatMap(message => [
    ...(Array.isArray(message?.content) ? message.content : []),
    ...(typeof message?.content === 'object' && message.content?.url ? [message.content.url] : []),
  ]));
  return { text, chatId, conversationId, files, status };
}

export function cozeExecutor({ store, environment = process.env, fetchImpl = fetch, getToken = null, baseUrl = DEFAULT_BASE_URL, timeoutMs = DEFAULT_TIMEOUT_MS, pollMs = POLL_MS } = {}) {
  if (!store) throw new TypeError('cozeExecutor 需要 store');
  const envToken = typeof environment.LAGENT_COZE_TOKEN === 'string' ? environment.LAGENT_COZE_TOKEN.trim() : '';
  const defaultBotId = typeof environment.LAGENT_COZE_BOT_ID === 'string' ? environment.LAGENT_COZE_BOT_ID.trim() : '';
  const configured = Boolean(envToken) || typeof getToken === 'function';
  const controllers = new Map();

  async function tokenOf() {
    if (envToken) return envToken;
    if (typeof getToken !== 'function') return '';
    try { return String((await getToken()) || '').trim(); } catch { return ''; }
  }

  function fail(task, controller, error) {
    if (controller.done || controller.cancelled) return;
    controller.done = true;
    clearTimeout(controller.timer);
    task.status = 'failed';
    task.endedAt = new Date().toISOString();
    task.updatedAt = task.endedAt;
    task.error = String(error?.message || 'Coze 调用失败').slice(0, 300);
    task.artifacts = { ...(task.artifacts || {}), coze: { status: 'failed', timedOut: Boolean(controller.timedOut), error: task.error } };
    store.put('task', task);
  }

  function launch(task, input) {
    const abortController = new AbortController();
    const controller = { abortController, done: false, cancelled: false, timedOut: false, timer: null };
    controllers.set(task.id, controller);
    controller.timer = setTimeout(() => {
      controller.timedOut = true;
      abortController.abort(new Error('Coze 回复超时'));
    }, input.timeoutMs);
    controller.timer.unref?.();
    void (async () => {
      try {
        const token = await tokenOf();
        const result = await queryCoze(input, { baseUrl, token, fetchImpl, signal: abortController.signal, pollMs });
        if (controller.done || controller.cancelled) return;
        controller.done = true;
        clearTimeout(controller.timer);
        task.status = 'completed';
        task.endedAt = new Date().toISOString();
        task.updatedAt = task.endedAt;
        task.error = undefined;
        task.summary = result.text.slice(0, 600);
        task.artifacts = { ...(task.artifacts || {}), coze: { chatId: result.chatId, conversationId: result.conversationId, files: result.files, text: result.text, fetchedAt: task.endedAt } };
        store.put('task', task);
      } catch (error) {
        // queryCoze 自己的截止时间可能比 AbortController 早几毫秒触发；以错误码为准标记超时。
        if (error?.code === 'COZE_TIMEOUT') controller.timedOut = true;
        fail(task, controller, error);
      } finally {
        controllers.delete(task.id);
      }
    })();
  }

  return {
    id: 'coze',
    name: 'Coze Bot',
    kind: 'tool',
    available: configured,
    requiresDataset: false,
    capabilities: ['office', 'document', 'bot', 'cloud', 'external'],
    domains: ['office'],
    deliverables: ['docx', 'pptx', 'xlsx', 'pdf', 'message'],
    executionLocation: 'cloud',
    dataBoundary: 'cloud-ok',
    validateInput: input => normalizeCozeInput(input, { defaultBotId }),
    defaultInput: text => normalizeCozeInput({ prompt: text, timeoutMs }, { defaultBotId }),
    start(ticket, assignment, input) {
      const normalized = normalizeCozeInput(input?.executorInput ?? input, { defaultBotId });
      const prior = store.get('task', assignment.id);
      if (prior) return prior;
      const stamp = new Date().toISOString();
      const task = { id: assignment.id, workAssignmentId: assignment.id, executorId: 'coze', goal: ticket.command, status: 'running', createdAt: stamp, updatedAt: stamp, executionStarted: true, cozeInput: normalized, artifacts: {} };
      store.put('task', task);
      launch(task, normalized);
      return task;
    },
    get: id => id && store.get('task', id),
    resume(task) {
      if (!task || task.status !== 'running' || controllers.has(task.id)) return;
      task.status = 'failed';
      task.error = '服务已重启，Coze 调用已中断';
      task.endedAt = new Date().toISOString();
      task.updatedAt = task.endedAt;
      store.put('task', task);
    },
    stop(task) {
      if (!task) return;
      const controller = controllers.get(task.id);
      if (controller) {
        controller.cancelled = true;
        controller.done = true;
        clearTimeout(controller.timer);
        controller.abortController.abort(new Error('Coze 调用已停止'));
      }
      task.status = 'cancelled';
      task.endedAt = new Date().toISOString();
      task.updatedAt = task.endedAt;
      store.put('task', task);
    },
    close() {
      for (const controller of controllers.values()) {
        controller.cancelled = true;
        controller.done = true;
        clearTimeout(controller.timer);
        controller.abortController.abort();
      }
      controllers.clear();
    },
  };
}
