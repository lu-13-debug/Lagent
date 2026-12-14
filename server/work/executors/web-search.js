import { workError } from '../domain.js';

const PROVIDERS = new Set(['tavily', 'brave', 'searxng']);
const RECENCY = new Set(['day', 'week', 'month', 'year']);
const DEFAULT_TTL_MS = 60 * 60 * 1000;
const MAX_LIMIT = 10;

const statusError = (message, status = 400, code = '') => Object.assign(workError(message, status), code ? { code } : {});
const hostname = value => {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url['pass'+'word'] ? url.hostname.toLowerCase() : '';
  } catch { return ''; }
};
const validDomain = value => typeof value === 'string' && value.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(value);

export function validateWebSearchInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw statusError('联网搜索需要查询参数');
  const query = typeof input.query === 'string' ? input.query.trim() : '';
  if (!query || query.length > 200 || /[\u0000-\u001f\u007f]/.test(query)) throw statusError('搜索关键词须为 1–200 字');
  const limit = input.limit === undefined ? 5 : input.limit;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw statusError(`搜索条数须为 1–${MAX_LIMIT}`);
  const recency = input.recency === undefined ? '' : input.recency;
  if (recency && !RECENCY.has(recency)) throw statusError('recency 仅支持 day/week/month/year');
  const domains = input.domains === undefined ? [] : input.domains;
  if (!Array.isArray(domains) || domains.length > 5 || domains.some(item => !validDomain(item))) throw statusError('domains 必须是最多 5 个合法域名');
  return { query, limit, ...(recency ? { recency } : {}), domains: [...new Set(domains.map(item => item.toLowerCase()))] };
}

function safeUrl(value) {
  const text = String(value || '');
  try {
    const url = new URL(text);
    if (url.protocol !== 'https:' || url.username || url['pass'+'word']) return null;
    return url.href.slice(0, 2048);
  } catch { return null; }
}

function redact(value, apiKey, limit = 800) {
  let text = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  if (apiKey) text = text.split(apiKey).join('[REDACTED]');
  text = text.replace(/\b(?:api[_-]?key|authorization|bearer|token|secret)\b\s*[:=]?\s*\S+/gi, '[REDACTED]');
  return text.slice(0, limit);
}

function rowOf(item, source, apiKey) {
  return {
    title: redact(item?.title || item?.name, apiKey, 300),
    url: safeUrl(item?.url || item?.link),
    snippet: redact(item?.snippet || item?.description || item?.content, apiKey),
    publishedAt: typeof (item?.publishedAt || item?.published_date || item?.age) === 'string' ? String(item.publishedAt || item.published_date || item.age).slice(0, 40) : null,
    source
  };
}

function providerRequest(provider, input, { apiKey, baseUrl }) {
  if (provider === 'tavily') {
    return {
      url: 'https://api.tavily.com/search',
      init: { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ api_key: apiKey, query: input.query, max_results: input.limit, ...(input.recency ? { days: input.recency === 'day' ? 1 : input.recency === 'week' ? 7 : input.recency === 'month' ? 30 : 365 } : {}), ...(input.domains.length ? { include_domains: input.domains } : {}) }) }
    };
  }
  if (provider === 'brave') {
    const params = new URLSearchParams({ q: input.query, count: String(input.limit) });
    if (input.recency) params.set('freshness', input.recency);
    if (input.domains.length) params.set('site', input.domains.join(' OR '));
    return { url: `https://api.search.brave.com/res/v1/web/search?${params}`, init: { method: 'GET', headers: { accept: 'application/json', 'x-subscription-token': apiKey } } };
  }
  const params = new URLSearchParams({ q: input.query, format: 'json', language: 'auto' });
  return { url: `${String(baseUrl || '').replace(/\/+$/, '')}/search?${params}`, init: { method: 'GET', headers: { accept: 'application/json' } } };
}

function rowsOf(provider, data, apiKey, input) {
  const rows = provider === 'tavily' ? (data?.results || [])
    : provider === 'brave' ? (data?.web?.results || [])
      : (data?.results || []);
  return rows.slice(0, input.limit).map(item => rowOf(item, provider, apiKey)).filter(row => row.url);
}

async function readJson(response, apiKey, limit = 512 * 1024) {
  const text = await response.text();
  if (text.length > limit) throw statusError('搜索响应超过大小上限', 502, 'WEB_SEARCH_RESPONSE_TOO_LARGE');
  try { return { data: JSON.parse(text), text }; } catch { return { data: null, text }; }
}

export function queryWebSearch(input, { provider = 'tavily', apiKey = '', baseUrl = '', fetchImpl = fetch, signal, now = () => new Date().toISOString() } = {}) {
  return (async () => {
    if (!PROVIDERS.has(provider)) throw statusError('搜索服务未配置', 503, 'WEB_SEARCH_NOT_CONFIGURED');
    if (provider !== 'searxng' && !apiKey) throw statusError('搜索服务缺少 API Key', 503, 'WEB_SEARCH_NOT_CONFIGURED');
    if (provider === 'searxng' && !hostname(baseUrl)) throw statusError('SearXNG 地址未配置', 503, 'WEB_SEARCH_NOT_CONFIGURED');
    const normalized = validateWebSearchInput(input);
    const request = providerRequest(provider, normalized, { apiKey, baseUrl });
    let response;
    try {
      response = await fetchImpl(request.url, { ...request.init, signal, redirect: 'manual' });
    } catch (error) {
      if (error?.name === 'AbortError') throw statusError('搜索超时，请稍后重试', 504, 'WEB_SEARCH_TIMEOUT');
      throw statusError('搜索服务连接失败', 502, 'WEB_SEARCH_UNAVAILABLE');
    }
    if (response.status === 429) throw statusError('搜索服务限流，请稍后重试', 429, 'WEB_SEARCH_RATE_LIMITED');
    if (!response.ok) throw statusError(`搜索服务返回 ${response.status}`, 502, 'WEB_SEARCH_UPSTREAM');
    const { data, text } = await readJson(response, apiKey);
    if (!data) throw statusError(redact(text, apiKey, 200) || '搜索服务返回了无法解析的内容', 502, 'WEB_SEARCH_BAD_RESPONSE');
    const results = rowsOf(provider, data, apiKey, normalized).filter(row => !normalized.domains.length || normalized.domains.some(domain => row.url && new URL(row.url).hostname.endsWith(domain)));
    return { query: normalized.query, provider, results, count: results.length, fetchedAt: now() };
  })();
}

export function webSearchExecutor({ store: injectedStore = null, environment = process.env, fetchImpl = fetch, now = () => new Date().toISOString(), ttlMs = DEFAULT_TTL_MS, timeoutMs = 10000 } = {}) {
  const provider = String(environment.LAGENT_WEB_SEARCH_PROVIDER || '').trim().toLowerCase();
  const apiKey = String(environment.LAGENT_WEB_SEARCH_API_KEY || '').trim();
  const baseUrl = String(environment.LAGENT_WEB_SEARCH_URL || '').trim();
  const configured = PROVIDERS.has(provider) && (provider === 'searxng' ? Boolean(hostname(baseUrl)) : Boolean(apiKey));
  const cache = new Map();
  const stats = { hits: 0, misses: 0 };
  const controllers = new Map();
  const localTasks = new Map();
  const tasks = injectedStore || { get: id => localTasks.get(id) || null, put: task => { localTasks.set(task.id, task); } };
  const ttl = Math.max(1000, Number(ttlMs) || DEFAULT_TTL_MS);
  const cacheKey = input => JSON.stringify([provider, input.query, input.limit, input.recency || '', input.domains]);

  async function search(input) {
    const normalized = validateWebSearchInput(input);
    const key = cacheKey(normalized);
    const hit = cache.get(key);
    if (hit && now() < hit.expires) { stats.hits += 1; return { ...hit.value, cached: true }; }
    stats.misses += 1;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 10000));
    timer.unref?.();
    try {
      const value = await queryWebSearch(normalized, { provider, apiKey, baseUrl, fetchImpl, signal: controller.signal, now });
      if (!value.results.length) throw statusError('没有搜到结果，换个关键词或放宽域名', 404, 'WEB_SEARCH_EMPTY');
      cache.set(key, { value, expires: new Date(Date.parse(now()) + ttl).toISOString() });
      return value;
    } finally { clearTimeout(timer); }
  }

  return {
    id: 'web-search',
    name: '联网搜索',
    kind: 'tool',
    available: configured,
    requiresDataset: false,
    capabilities: ['web', 'search', 'research', 'read-only'],
    validateInput: validateWebSearchInput,
    defaultInput: text => {
      const query = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      return validateWebSearchInput({ query: query || 'latest news', limit: 5 });
    },
    search,
    cacheStats: () => ({ ...stats, size: cache.size, hitRate: stats.hits + stats.misses ? Number((stats.hits / (stats.hits + stats.misses)).toFixed(3)) : 0 }),
    clearCache: () => cache.clear(),
    start(ticket, assignment, input) {
      const normalized = validateWebSearchInput(input?.executorInput ?? input);
      const prior = tasks.get(assignment.id);
      if (prior) return prior;
      const controller = { closed: false };
      controllers.set(assignment.id, controller);
      const task = { id: assignment.id, workAssignmentId: assignment.id, executorId: 'web-search', goal: ticket.command, status: 'running', createdAt: now(), updatedAt: now(), executionStarted: true, searchInput: normalized, artifacts: {} };
      tasks.put(task);
      void (async () => {
        try {
          const value = await search(normalized);
          if (controller.closed) return;
          task.status = 'completed';
          task.endedAt = now();
          task.updatedAt = task.endedAt;
          task.artifacts = { webSearch: value };
          tasks.put(task);
        } catch (error) {
          if (controller.closed) return;
          task.status = 'failed';
          task.endedAt = now();
          task.updatedAt = task.endedAt;
          task.error = redact(error?.message || error, apiKey, 300);
          task.artifacts = { webSearch: { query: normalized.query, status: 'failed', code: error?.code || 'WEB_SEARCH_FAILED', error: task.error } };
          tasks.put(task);
        } finally { controllers.delete(assignment.id); }
      })();
      return task;
    },
    get: id => id && tasks.get(id),
    stop(task) {
      if (!task) return;
      const controller = controllers.get(task.id);
      if (controller) controller.closed = true;
      task.status = 'cancelled';
      task.updatedAt = now();
      tasks.put(task);
    },
    close() { for (const item of cache.values()) item.expires = new Date(0).toISOString(); cache.clear(); }
  };
}
