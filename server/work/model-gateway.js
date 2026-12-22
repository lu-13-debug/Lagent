// 内置模型网关：复用「模型与 API」里已保存的凭据、配置档与 Key 池，对外提供
// OpenAI Chat Completions / Responses 与 Anthropic Messages 兼容端点（LAGENT_MODEL_ACCESS=1 开启）。
// 网关只做路由与透传：按协议和模型名选配置档、替换成目标模型、透传流式响应并记录用量，不保存对话正文。
import express from 'express';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { normalizeBaseUrl } from '../gateway.js';
import { providerUsage } from '../model-protocol.js';
import { APP_VERSION } from '../version.js';
import { modelAccessEnabled, MODEL_ACCESS_FLAG } from './local-proxy.js';

export const MODEL_GATEWAY_TOKEN_PREFIX = 'lgw_';
export const MODEL_GATEWAY_TOKEN_PATTERN = /^lgw_[A-Za-z0-9_-]{43}$/;
export const MODEL_GATEWAY_MOUNT = '/api/model-gateway/v1';
const CONFIG_KEY = 'model-gateway-token-v1';
const USAGE_KEY = 'model-gateway-usage-v1';
const MAX_RECENT = 20;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const PROTOCOL_LABEL = {
  'chat-completions': 'OpenAI 兼容（Chat Completions）',
  anthropic: 'Anthropic Messages',
  responses: 'OpenAI Responses'
};

const gatewayError = (message, status = 400, code = 'MODEL_GATEWAY_ERROR') => Object.assign(new Error(message), { status, code });
export const modelGatewayTokenHash = token => createHash('sha256').update(token).digest('hex');

function sameTokenHash(expected, candidate) {
  if (typeof expected !== 'string' || expected.length !== 64) return false;
  const left = Buffer.from(expected, 'hex');
  const right = Buffer.from(modelGatewayTokenHash(candidate), 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

function hostOf(baseUrl) {
  try { return new URL(baseUrl).hostname; } catch { return ''; }
}

function finalizeUsage(usage, protocol) {
  if (!usage) return null;
  const input = usage.inputTokens ?? 0;
  const output = usage.outputTokens ?? 0;
  const cacheRead = usage.cacheReadInputTokens ?? 0;
  const cacheWrite = usage.cacheCreationInputTokens ?? 0;
  return {
    protocol,
    inputTokens: input,
    outputTokens: output,
    totalTokens: usage.totalTokens ?? input + output + cacheRead + cacheWrite,
    cacheReadInputTokens: usage.cacheReadInputTokens ?? null,
    cacheCreationInputTokens: usage.cacheCreationInputTokens ?? null
  };
}

// 流式响应按行读取 SSE 事件里的 usage：Anthropic 在 message_start/message_delta，OpenAI 在末尾数据块。
function createUsageAccumulator(protocol) {
  let input = null; let output = null; let total = null; let cacheRead = null; let cacheWrite = null;
  const merge = raw => {
    const usage = providerUsage(raw, protocol);
    if (!usage) return;
    if (usage.inputTokens !== null) input = Math.max(input ?? 0, usage.inputTokens);
    if (usage.outputTokens !== null) output = Math.max(output ?? 0, usage.outputTokens);
    if (usage.totalTokens !== null) total = Math.max(total ?? 0, usage.totalTokens);
    if (usage.cacheReadInputTokens !== null) cacheRead = Math.max(cacheRead ?? 0, usage.cacheReadInputTokens);
    if (usage.cacheCreationInputTokens !== null) cacheWrite = Math.max(cacheWrite ?? 0, usage.cacheCreationInputTokens);
  };
  const feed = line => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let payload;
    try { payload = JSON.parse(data); } catch { return; }
    if (!payload || typeof payload !== 'object') return;
    if (protocol === 'anthropic') {
      if (payload.type === 'message_start' && payload.message?.usage) merge(payload.message.usage);
      if (payload.type === 'message_delta' && payload.usage) merge(payload.usage);
      return;
    }
    if (protocol === 'responses') {
      if (payload.response?.usage) merge(payload.response.usage);
      else if (payload.usage) merge(payload.usage);
      return;
    }
    if (payload.usage) merge(payload.usage);
  };
  const result = () => {
    if (input === null && output === null && total === null && cacheRead === null && cacheWrite === null) return null;
    return finalizeUsage({ inputTokens: input, outputTokens: output, totalTokens: total, cacheReadInputTokens: cacheRead, cacheCreationInputTokens: cacheWrite }, protocol);
  };
  return { feed, result };
}

function upstreamHeaders(protocol, key, baseUrl, req) {
  const headers = {
    'content-type': 'application/json',
    accept: String(req.get('accept') || 'application/json').slice(0, 120)
  };
  if (protocol === 'anthropic') {
    headers['x-api-key'] = key;
    headers['anthropic-version'] = String(req.get('anthropic-version') || '2026-10-21').slice(0, 40);
    const beta = req.get('anthropic-beta');
    if (beta) headers['anthropic-beta'] = String(beta).slice(0, 400);
  } else {
    headers.authorization = `Bearer ${key}`;
    const beta = req.get('openai-beta');
    if (beta) headers['openai-beta'] = String(beta).slice(0, 400);
  }
  if (baseUrl === 'https://opencode.ai/inference/go/openai/v1') {
    headers['user-agent'] = `Lagent/${APP_VERSION}`;
    const session = String(req.get('x-opencode-session') || '').trim();
    headers['x-opencode-session'] = /^[A-Za-z0-9_-]{1,128}$/.test(session) ? session : randomUUID();
  }
  return headers;
}

export function selectGatewayProfile(profiles, protocol, requestedModel) {
  const candidates = profiles.filter(profile => !profile.unavailable && profile.protocol === protocol);
  const key = typeof requestedModel === 'string' ? requestedModel.trim() : '';
  if (key) {
    const bare = key.replace(/^lagent\//i, '');
    const named = candidates.find(profile => profile.id === bare || profile.name === bare || `lagent/${profile.id}` === key || `lagent:${profile.id}` === key);
    if (named) return named;
    const byModel = candidates.filter(profile => profile.model === key);
    if (byModel.length) return byModel.find(profile => profile.isDefault) || byModel[0];
  }
  // 未指定或未命中时回落到该协议的默认配置档，兼容 Claude Code 等会自行附带小模型名的客户端。
  return candidates.find(profile => profile.isDefault) || candidates[0] || null;
}

export function registerModelGatewayRoutes(app, {
  store, modelHub, ownerId = 'local', fetchImpl = fetch, environment = process.env,
  enabled, now = Date.now, onIssue = null, onRevoke = null, timeoutMs = DEFAULT_TIMEOUT_MS
} = {}) {
  if (!store) throw new TypeError('模型网关需要 store');
  if (!modelHub) throw new TypeError('模型网关需要 modelHub');
  const on = enabled === undefined ? modelAccessEnabled(environment) : enabled === true;
  const storedConfig = () => {
    const value = store.config(CONFIG_KEY);
    return value && typeof value === 'object' ? value : null;
  };
  let stats = null;
  const blankStats = () => ({ requests: 0, failures: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, byProfile: {}, recent: [], updatedAt: '' });
  function loadStats() {
    if (stats) return stats;
    const stored = store.config(USAGE_KEY);
    stats = stored && typeof stored === 'object'
      ? { ...blankStats(), ...stored, byProfile: { ...(stored.byProfile && typeof stored.byProfile === 'object' ? stored.byProfile : {}) }, recent: Array.isArray(stored.recent) ? stored.recent.slice(0, MAX_RECENT) : [] }
      : blankStats();
    return stats;
  }
  function record({ profile, protocol, model, ok, status, stream = false, latencyMs = 0, usage = null, error = '' }) {
    const current = loadStats();
    const input = usage?.inputTokens || 0;
    const output = usage?.outputTokens || 0;
    const total = usage?.totalTokens || 0;
    const at = new Date(now()).toISOString();
    current.requests++;
    if (!ok) current.failures++;
    current.inputTokens += input; current.outputTokens += output; current.totalTokens += total;
    const entry = current.byProfile[profile.id] || { name: profile.name, model, protocol, requests: 0, failures: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, lastUsedAt: '' };
    entry.requests++; if (!ok) entry.failures++;
    entry.inputTokens += input; entry.outputTokens += output; entry.totalTokens += total; entry.lastUsedAt = at;
    current.byProfile[profile.id] = entry;
    current.recent.unshift({
      at, profileId: profile.id, profileName: profile.name, model, protocol, ok: Boolean(ok), status: Number(status) || 0, stream: Boolean(stream),
      latencyMs: Math.max(0, Math.round(Number(latencyMs) || 0)), inputTokens: input, outputTokens: output, totalTokens: total,
      ...(error ? { error: String(error).slice(0, 200) } : {})
    });
    if (current.recent.length > MAX_RECENT) current.recent.length = MAX_RECENT;
    current.updatedAt = at;
    try { store.config(USAGE_KEY, current); } catch { /* 统计写入失败不能影响模型响应。 */ }
  }

  function describeProfiles() {
    const state = modelHub.publicState();
    const poolById = new Map((state.pools || []).map(pool => [pool.id, pool]));
    const credentialById = new Map((state.credentials || []).map(item => [item.id, item]));
    const defaultId = state.workflow?.defaultProfileId || '';
    return (state.profiles || []).map(profile => {
      const binding = profile.poolId ? poolById.get(profile.poolId) : credentialById.get(profile.credentialId);
      return {
        id: profile.id,
        name: profile.name,
        model: profile.model,
        protocol: binding?.protocol || '',
        provider: binding?.provider || '',
        host: hostOf(binding?.baseUrl || ''),
        unavailable: Boolean(profile.unavailable || !binding),
        isDefault: profile.id === defaultId
      };
    });
  }

  function adminState() {
    const config = storedConfig();
    const profiles = describeProfiles();
    return {
      enabled: on,
      flag: MODEL_ACCESS_FLAG,
      schema: 'lagent.model-gateway/1',
      endpoint: MODEL_GATEWAY_MOUNT,
      anthropicBase: '/api/model-gateway',
      token: on ? (config?.token || '') : '',
      tokenCreatedAt: config?.tokenCreatedAt || '',
      profiles,
      stats: loadStats(),
      note: '网关复用「模型与 API」中的凭据与配置档，按协议与模型名路由；不保存对话正文。'
    };
  }

  app.get('/api/work/model-gateway', (_req, res) => res.json(adminState()));
  app.post('/api/work/model-gateway/token', (_req, res) => {
    if (!on) throw gatewayError(`模型接入未开启：在服务端设置 ${MODEL_ACCESS_FLAG}=1 并重启 Lagent`, 403, 'MODEL_GATEWAY_DISABLED');
    const previous = storedConfig();
    const token = MODEL_GATEWAY_TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const tokenCreatedAt = new Date(now()).toISOString();
    store.config(CONFIG_KEY, { token, tokenCreatedAt });
    if (previous?.token) { try { onRevoke?.(modelGatewayTokenHash(previous.token)); } catch { /* 旧索引清理失败时旧密钥仍会因哈希不匹配失效。 */ } }
    try { onIssue?.(modelGatewayTokenHash(token)); } catch { /* 索引失败时令牌仍可在当前工作区使用。 */ }
    res.json(adminState());
  });

  // 兼容 relay 与旧版 admin 调用方：导出 404 之外的错误都按协议形状返回。
  const relay = express.Router();
  const jsonParser = express.json({ limit: '25mb' });
  relay.use((req, res, next) => (req.method === 'GET' || req.method === 'HEAD' ? next() : jsonParser(req, res, next)));

  const isAnthropicRequest = req => /\/api\/model-gateway\/v1\/messages(?:\/|\?|$)/.test(String(req.originalUrl || req.url || ''));
  function sendError(req, res, status, message, type) {
    if (res.headersSent) { try { res.end(); } catch { /* 连接已关闭 */ } return; }
    const errorType = type || (status === 401 ? 'authentication_error' : status === 400 ? 'invalid_request_error' : status === 404 ? 'not_found_error' : status === 429 ? 'rate_limit_error' : status >= 500 ? 'api_error' : 'invalid_request_error');
    if (isAnthropicRequest(req)) return res.status(status).json({ type: 'error', error: { type: errorType, message } });
    res.status(status).json({ error: { message, type: errorType, code: errorType } });
  }
  const presentedToken = req => {
    const bearer = /^Bearer\s+(.+)$/i.exec(String(req.get('authorization') || '').trim())?.[1]?.trim() || '';
    if (bearer) return bearer;
    return String(req.get('x-api-key') || '').trim();
  };
  function authenticate(req, res) {
    if (!on) { sendError(req, res, 503, `内置模型网关未开启：请在服务端设置 ${MODEL_ACCESS_FLAG}=1 并重启 Lagent`, 'api_error'); return false; }
    const config = storedConfig();
    if (!config?.token) { sendError(req, res, 401, '尚未生成网关密钥，请先登录 Lagent 打开「模型接入」生成密钥', 'authentication_error'); return false; }
    const token = presentedToken(req);
    if (!token || !MODEL_GATEWAY_TOKEN_PATTERN.test(token) || !sameTokenHash(modelGatewayTokenHash(config.token), token)) {
      sendError(req, res, 401, '网关密钥无效或已重置，请在 Lagent 的「模型接入」中查看当前密钥', 'authentication_error');
      return false;
    }
    return true;
  }

  relay.get('/models', (req, res) => {
    if (!authenticate(req, res)) return;
    const available = describeProfiles().filter(profile => !profile.unavailable && profile.protocol);
    const anthropicShape = Boolean(req.get('anthropic-version')) || Boolean(String(req.get('x-api-key') || '').trim());
    if (anthropicShape) {
      const data = available.map(profile => ({ type: 'model', id: profile.model, display_name: profile.name, created_at: '2026-01-01T00:00:00Z' }));
      return res.json({ data, has_more: false, first_id: data[0]?.id || null, last_id: data.at(-1)?.id || null });
    }
    res.json({ object: 'list', data: available.map(profile => ({ id: profile.model, object: 'model', created: Math.floor(now() / 1000), owned_by: profile.provider || 'lagent' })) });
  });
  relay.get('/models/:id', (req, res) => {
    if (!authenticate(req, res)) return;
    const id = String(req.params.id || '');
    const profile = describeProfiles().find(item => !item.unavailable && item.protocol && (item.model === id || item.id === id || `lagent/${item.id}` === id || item.name === id));
    if (!profile) return sendError(req, res, 404, `模型不存在：${id.slice(0, 100)}`, 'not_found_error');
    if (Boolean(req.get('anthropic-version')) || Boolean(String(req.get('x-api-key') || '').trim())) {
      return res.json({ type: 'model', id: profile.model, display_name: profile.name, created_at: '2026-01-01T00:00:00Z' });
    }
    res.json({ id: profile.model, object: 'model', created: Math.floor(now() / 1000), owned_by: profile.provider || 'lagent' });
  });

  function relayHandler(protocol) {
    return async (req, res) => {
      if (!authenticate(req, res)) return;
      const startedAt = now();
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : null;
      if (!body) { sendError(req, res, 400, '请求体必须是 JSON 对象', 'invalid_request_error'); return; }
      const requestedModel = typeof body.model === 'string' ? body.model.trim().slice(0, 200) : '';
      const profiles = describeProfiles();
      const profile = selectGatewayProfile(profiles, protocol, requestedModel);
      if (!profile) {
        const configured = profiles.filter(item => !item.unavailable && item.protocol).map(item => `${item.name}（${PROTOCOL_LABEL[item.protocol] || item.protocol}）`);
        sendError(req, res, 400, `没有可用于 ${PROTOCOL_LABEL[protocol] || protocol} 的模型配置档${configured.length ? `；已配置：${configured.join('、')}` : ''}。请先在 Lagent 的「模型与 API」中添加对应协议的凭据并创建配置档。`, 'invalid_request_error');
        return;
      }
      let context;
      try { context = modelHub.contextForProfile(profile.id); }
      catch (error) {
        record({ profile, protocol, model: profile.model, ok: false, status: Number(error?.status) || 502, latencyMs: now() - startedAt, error: error?.message || '模型配置档不可用' });
        sendError(req, res, error?.status && error.status < 500 ? error.status : 502, error?.message || '模型配置档暂不可用，请到「模型与 API」检查凭据与接口地址', 'api_error');
        return;
      }
      const controller = new AbortController();
      let timedOut = false;
      const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, limit);
      timer.unref?.();
      let clientGone = false;
      const onClose = () => { if (!res.writableEnded) { clientGone = true; controller.abort(); } };
      res.on('close', onClose);
      const cleanup = () => { clearTimeout(timer); res.off('close', onClose); };
      const payload = JSON.stringify({ ...body, model: context.settings.model });
      const upstreamPath = req.path;
      const send = async ({ key, settings }) => {
        const base = normalizeBaseUrl(settings.baseUrl);
        let response;
        try {
          response = await fetchImpl(`${base}${upstreamPath}`, { method: 'POST', headers: upstreamHeaders(protocol, key, base, req), body: payload, signal: controller.signal, redirect: 'error' });
        } catch (error) {
          if (controller.signal.aborted) throw Object.assign(new Error(timedOut ? '模型服务响应超时' : '请求已取消'), { status: 499, code: 'ABORTED' });
          throw error;
        }
        if (response.ok) return response;
        const text = await response.text().catch(() => '');
        const headers = new Headers();
        const type = response.headers.get('content-type');
        if (type) headers.set('content-type', type);
        const retryAfter = response.headers.get('retry-after');
        if (retryAfter) headers.set('retry-after', retryAfter);
        return new Response(text, { status: response.status, headers });
      };

      let upstream = null;
      try {
        if (context.pool) {
          const executed = await context.pool.execute(context.poolId, ({ key, settings }) => send({ key, settings }), { model: context.settings.model });
          upstream = executed.result;
        } else {
          upstream = await send({ key: context.key, settings: context.settings });
        }
      } catch (error) {
        cleanup();
        if (clientGone || timedOut) {
          if (!clientGone) sendError(req, res, 504, '模型服务响应超时，请稍后重试', 'api_error');
          record({ profile, protocol, model: context.settings.model, ok: false, status: timedOut ? 504 : 499, latencyMs: now() - startedAt, error: timedOut ? '模型服务响应超时' : '客户端已断开' });
          return;
        }
        if (error?.response && typeof error.response.text === 'function') {
          upstream = error.response;
        } else {
          record({ profile, protocol, model: context.settings.model, ok: false, status: 502, latencyMs: now() - startedAt, error: error?.message || '无法连接上游模型服务' });
          sendError(req, res, 502, '无法连接上游模型服务，请检查「模型与 API」中的接口地址、网络与 Key 状态', 'api_error');
          return;
        }
      }
      if (!upstream) {
        cleanup();
        record({ profile, protocol, model: context.settings.model, ok: false, status: 502, latencyMs: now() - startedAt, error: '上游未返回响应' });
        sendError(req, res, 502, '上游模型服务未返回响应，请稍后重试', 'api_error');
        return;
      }
      if (!upstream.ok) {
        const text = await upstream.text().catch(() => '');
        cleanup();
        record({ profile, protocol, model: context.settings.model, ok: false, status: upstream.status, latencyMs: now() - startedAt, error: `HTTP ${upstream.status}` });
        if (clientGone) return;
        if (!text.trim()) { sendError(req, res, upstream.status, `上游模型服务返回 HTTP ${upstream.status}`, upstream.status >= 500 ? 'api_error' : 'invalid_request_error'); return; }
        res.status(upstream.status);
        res.setHeader('content-type', upstream.headers.get('content-type') || 'application/json; charset=utf-8');
        const retryAfter = upstream.headers.get('retry-after');
        if (retryAfter) res.setHeader('retry-after', retryAfter);
        res.send(text);
        return;
      }
      const contentType = String(upstream.headers.get('content-type') || '');
      const isEventStream = contentType.toLowerCase().includes('text/event-stream');
      if (!isEventStream || !upstream.body) {
        const text = await upstream.text();
        let usage = null;
        try {
          const parsed = JSON.parse(text);
          // count_tokens 只是估算，不计入真实用量。
          usage = upstreamPath.endsWith('/count_tokens') ? null : finalizeUsage(providerUsage(parsed?.usage, protocol), protocol);
        } catch { /* 非 JSON 响应不统计用量 */ }
        cleanup();
        record({ profile, protocol, model: context.settings.model, ok: true, status: upstream.status, latencyMs: now() - startedAt, usage });
        if (clientGone) return;
        res.status(upstream.status);
        res.setHeader('content-type', contentType || 'application/json; charset=utf-8');
        res.send(text);
        return;
      }
      res.status(upstream.status);
      res.setHeader('content-type', contentType || 'text/event-stream; charset=utf-8');
      res.setHeader('cache-control', 'no-cache, no-transform');
      res.setHeader('connection', 'keep-alive');
      res.setHeader('x-accel-buffering', 'no');
      res.flushHeaders?.();
      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      const accumulator = createUsageAccumulator(protocol);
      let pending = '';
      let streamError = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value?.length) continue;
          if (res.destroyed || res.writableEnded) { controller.abort(); break; }
          res.write(Buffer.from(value));
          pending += decoder.decode(value, { stream: true });
          let cut;
          while ((cut = pending.indexOf('\n')) >= 0) {
            const line = pending.slice(0, cut).replace(/\r$/, '');
            pending = pending.slice(cut + 1);
            accumulator.feed(line);
          }
          if (pending.length > 1_000_000) pending = '';
        }
        if (pending) accumulator.feed(pending.replace(/\r$/, ''));
      } catch (error) {
        streamError = timedOut ? '模型服务响应超时' : clientGone || res.destroyed ? '客户端已断开' : '模型响应中断';
      } finally {
        try { await reader.cancel(); } catch { /* 流已关闭 */ }
        cleanup();
        if (!res.writableEnded) res.end();
        const usage = accumulator.result();
        const failed = Boolean(streamError) && streamError !== '客户端已断开';
        record({ profile, protocol, model: context.settings.model, ok: !streamError, status: failed ? 504 : 200, stream: true, latencyMs: now() - startedAt, usage, error: streamError });
      }
    };
  }

  relay.post('/chat/completions', relayHandler('chat-completions'));
  relay.post('/messages', relayHandler('anthropic'));
  relay.post('/messages/count_tokens', relayHandler('anthropic'));
  relay.post('/responses', relayHandler('responses'));
  relay.use((error, req, res, _next) => {
    const status = error?.type === 'entity.too.large' ? 413 : error?.type === 'entity.parse.failed' ? 400 : Number(error?.status) || 500;
    const message = status === 413 ? '请求体过大（上限 25MB）' : status === 400 ? 'JSON 请求格式无效' : status >= 500 ? '模型网关处理失败，请稍后重试' : error.message;
    sendError(req, res, status, message, status === 413 ? 'invalid_request_error' : status === 400 ? 'invalid_request_error' : 'api_error');
  });
  app.use(MODEL_GATEWAY_MOUNT, relay);

  return { adminState, rotateToken: () => app, on };
}

// 给本地/云端 global 解析器用：网关请求体可能含图片与长上下文，不能走 128kb 限制，由 relay 自己解析。
export const isModelGatewayBodyPath = pathname => {
  const value = String(pathname || '');
  return value === MODEL_GATEWAY_MOUNT || value.startsWith(`${MODEL_GATEWAY_MOUNT}/`);
};
