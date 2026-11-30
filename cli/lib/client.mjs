// HTTP 客户端：CLI 只做薄封装，不实现任何服务端逻辑。
export class CliError extends Error {
  constructor(message, { code = 'CLI_ERROR', status = 0, payload = null } = {}) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.status = status;
    this.payload = payload;
  }
}

function queryString(query) {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

export function createClient({ baseUrl, cookie = '', token = '', fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== 'function') throw new CliError('当前 Node 版本缺少 fetch，请升级到 20 以上', { code: 'NO_FETCH' });
  const root = String(baseUrl || 'http://127.0.0.1:3001').replace(/\/+$/, '');

  async function request(path, { method = 'GET', body, query, raw = false } = {}) {
    const url = `${root}/api${path}${queryString(query)}`;
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    if (token) headers.Authorization = `Bearer ${token}`;
    let response;
    try {
      response = await fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (cause) {
      throw new CliError(`无法连接 ${root}：${cause?.message || cause}。请先启动 Lagent（npm start），或用 --url 指定地址。`, { code: 'CONNECTION_FAILED' });
    }
    const text = await response.text().catch(() => '');
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = null; }
    if (!response.ok) {
      throw new CliError(payload?.error || payload?.message || `HTTP ${response.status}`, {
        code: payload?.code || `HTTP_${response.status}`,
        status: response.status,
        payload
      });
    }
    if (raw) return { status: response.status, headers: response.headers, payload: payload ?? {} };
    return payload ?? {};
  }

  return { baseUrl: root, request };
}
