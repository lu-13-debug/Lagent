import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

// 模型接入引导 + 可选只读本地用量网关（LAGENT_MODEL_ACCESS=1 默认关闭）。
// 绝不读写 ~/.claude/settings.json / ~/.codex/config.toml；只做本机回环检测、手动复制片段与显式启动的只读记录。
export const MODEL_ACCESS_FLAG = 'LAGENT_MODEL_ACCESS';
export const MODEL_ACCESS_SCHEMA = 'lagent.model-access/1';
export const USAGE_GATEWAY_SCHEMA = 'lagent.usage-gateway/1';
export const modelAccessEnabled = environment => String(environment?.[MODEL_ACCESS_FLAG] ?? '').trim() === '1';

const fail = (message, status = 400, code = 'MODEL_ACCESS_ERROR') => Object.assign(new Error(message), { status, code });
const text = (value, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const LIMIT_BODY = 16 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopbackUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    if (!['http:', 'https:'].includes(url.protocol)) return false;
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  } catch { return false; }
}

function normalizeLocalUrl(value) {
  const raw = text(value, 500);
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol) || !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return '';
    return url.toString().replace(/\/$/, '');
  } catch { return ''; }
}

const unique = list => [...new Set(list.filter(Boolean))];

export function detectLocalTools({ environment = process.env, platform = process.platform, exists = existsSync } = {}) {
  const env = environment || {};
  const home = text(env.HOME || env.USERPROFILE, 300);
  const appData = text(env.APPDATA, 300);
  const platformName = platform === 'win32' ? 'win32' : platform === 'darwin' ? 'darwin' : 'linux';
  const pjoin = (...parts) => platformName === 'win32' ? path.win32.join(...parts) : path.posix.join(...parts);
  const checkPaths = paths => unique(paths).filter(item => { try { return exists(item); } catch { return false; } });
  const ccPaths = platformName === 'win32'
    ? [env.CC_SWITCH_HOME, appData && pjoin(appData, 'cc-switch'), home && pjoin(home, 'AppData', 'Roaming', 'cc-switch')]
    : platformName === 'darwin'
      ? [env.CC_SWITCH_HOME, home && pjoin(home, 'Library', 'Application Support', 'cc-switch')]
      : [env.CC_SWITCH_HOME, home && pjoin(home, '.config', 'cc-switch')];
  const magpiePaths = platformName === 'win32'
    ? [env.MAGPIE_HOME, appData && pjoin(appData, 'Magpie'), home && pjoin(home, 'AppData', 'Roaming', 'Magpie')]
    : platformName === 'darwin'
      ? [env.MAGPIE_HOME, home && pjoin(home, 'Library', 'Application Support', 'Magpie'), home && pjoin(home, '.magpie')]
      : [env.MAGPIE_HOME, home && pjoin(home, '.config', 'magpie'), home && pjoin(home, '.magpie')];
  const ccEvidence = checkPaths(ccPaths);
  const magpieEvidence = checkPaths(magpiePaths);
  const proxyCandidates = [
    { source: MODEL_ACCESS_FLAG ? 'LAGENT_LOCAL_PROXY_URL' : 'LAGENT_LOCAL_PROXY_URL', url: normalizeLocalUrl(env.LAGENT_LOCAL_PROXY_URL) },
    { source: 'HTTP_PROXY', url: normalizeLocalUrl(env.HTTP_PROXY || env.http_proxy) },
    { source: 'HTTPS_PROXY', url: normalizeLocalUrl(env.HTTPS_PROXY || env.https_proxy) }
  ].filter(item => item.url);
  const proxyEvidence = unique(proxyCandidates.map(item => item.url));
  const ignoredProxy = [env.HTTP_PROXY, env.HTTPS_PROXY, env.ALL_PROXY].some(value => text(value, 300) && !normalizeLocalUrl(value));
  return {
    schema: MODEL_ACCESS_SCHEMA,
    platform: platformName,
    tools: [
      {
        id: 'magpie', name: 'Magpie', kind: 'router',
        detected: magpieEvidence.length > 0, evidence: magpieEvidence,
        note: '仅检测本机安装/数据目录是否存在，不读取其中的密钥；配置修改由你手动完成。'
      },
      {
        id: 'cc-switch', name: 'cc-switch', kind: 'config-manager',
        detected: ccEvidence.length > 0, evidence: ccEvidence,
        note: '仅检测安装痕迹，不读取和改写 ~/.claude/settings.json 或 ~/.codex/config.toml。'
      },
      {
        id: 'local-proxy', name: '本地代理', kind: 'proxy',
        detected: proxyEvidence.length > 0, evidence: proxyEvidence,
        url: proxyEvidence[0] || '',
        note: proxyEvidence.length
          ? '已发现回环代理配置，可一键测试连通性。'
          : (ignoredProxy ? '检测到非回环代理环境变量，出于安全考虑不做自动探测。' : '未发现本机回环代理配置；可设置 LAGENT_LOCAL_PROXY_URL=http://127.0.0.1:<端口>。')
      }
    ],
    writesGlobalConfig: false,
    manualCopyOnly: true
  };
}

export function configSnippets({ baseUrl = 'http://127.0.0.1:8787/v1' } = {}) {
  const normalized = normalizeLocalUrl(baseUrl);
  if (!normalized) throw fail('配置片段只接受本机回环地址（127.0.0.1 / localhost / ::1）', 400, 'LOCAL_ONLY_URL_REQUIRED');
  const root = normalized.endsWith('/v1') ? normalized.slice(0, -3) : normalized;
  const warning = '以下片段仅供你手动复制到自己的终端或配置中；Lagent 不会自动写入任何全局 CLI 配置文件。';
  return [
    {
      id: 'claude-code', label: 'Claude Code', target: '终端环境变量（或由你手动添加到 ~/.claude/settings.json）', manualOnly: true, warning,
      snippet: `export ANTHROPIC_BASE_URL="${root}"\nexport ANTHROPIC_AUTH_TOKEN="<你的本地代理密钥，请自行替换>"`
    },
    {
      id: 'codex', label: 'Codex', target: '终端环境变量（或由你手动添加到 ~/.codex/config.toml）', manualOnly: true, warning,
      snippet: `export OPENAI_BASE_URL="${normalized}"\nexport OPENAI_API_KEY="<你的本地代理密钥，请自行替换>"`
    },
    {
      id: 'openai-compatible', label: 'OpenAI 兼容客户端', target: '客户端设置中的 Base URL / API Key', manualOnly: true, warning,
      snippet: JSON.stringify({ baseUrl: normalized, apiKey: '<你的本地代理密钥，请自行替换>', note: '请在你使用的客户端里手动填写' }, null, 2)
    }
  ];
}

export function normalizeUsageRecord(input = {}, { now = () => new Date().toISOString() } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('用量上报必须是 JSON 对象', 400, 'USAGE_INVALID');
  const forbidden = ['messages', 'prompt', 'prompts', 'input', 'content', 'headers', 'authorization', 'apiKey', 'api_key', 'token', 'secret'];
  if (forbidden.some(key => Object.prototype.hasOwnProperty.call(input, key))) {
    throw fail('只读用量网关只记录用量数字，不接收提示词、消息内容、请求头或密钥', 400, 'USAGE_CONTENT_REJECTED');
  }
  const number = (value, label) => {
    const parsed = Number(value ?? 0);
    if (!Number.isFinite(parsed) || parsed < 0) throw fail(`${label} 必须是非负数字`, 400, 'USAGE_INVALID');
    return parsed;
  };
  const inputTokens = Math.round(number(input.inputTokens ?? input.promptTokens, 'inputTokens'));
  const outputTokens = Math.round(number(input.outputTokens ?? input.completionTokens, 'outputTokens'));
  const totalTokens = input.totalTokens !== undefined ? Math.round(number(input.totalTokens, 'totalTokens')) : inputTokens + outputTokens;
  const costUsd = Number(number(input.costUsd ?? input.cost, 'costUsd').toFixed(6));
  return {
    id: `ug-${randomUUID()}`,
    schema: USAGE_GATEWAY_SCHEMA,
    provider: text(input.provider, 60) || 'local',
    model: text(input.model, 120) || '',
    inputTokens, outputTokens, totalTokens, costUsd,
    requestId: text(input.requestId, 100),
    ...(text(input.projectId, 100) ? { projectId: text(input.projectId, 100) } : {}),
    ...(text(input.ticketId, 100) ? { ticketId: text(input.ticketId, 100) } : {}),
    at: Number.isFinite(Date.parse(String(input.at || ''))) ? new Date(Date.parse(String(input.at))).toISOString() : now(),
    recordedAt: now()
  };
}

function readBody(req, limit = LIMIT_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) { reject(fail('请求体过大', 413, 'USAGE_BODY_TOO_LARGE')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function createUsageGateway({ store = null, onUsage = null, now = () => new Date().toISOString() } = {}) {
  let server = null;
  let port = 0;
  let startedAt = '';
  const records = [];
  const persist = record => {
    records.push(record);
    if (records.length > 1000) records.shift();
    try { store?.put?.('model-usage-gateway', record); } catch { /* 存储失败不阻塞记录响应。 */ }
    try { onUsage?.(record); } catch { /* 回调异常不影响网关。 */ }
  };
  const stats = () => ({
    records: records.length,
    totalTokens: records.reduce((sum, item) => sum + item.totalTokens, 0),
    totalCostUsd: Number(records.reduce((sum, item) => sum + item.costUsd, 0).toFixed(6))
  });
  const gateway = {
    get running() { return Boolean(server); },
    status() {
      return { schema: USAGE_GATEWAY_SCHEMA, running: Boolean(server), host: '127.0.0.1', port: server ? port : 0, url: server ? `http://127.0.0.1:${port}` : '', startedAt: server ? startedAt : '', readOnly: true, forwardsRequests: false, rewritesConfig: false, ...stats() };
    },
    record(input) {
      const record = normalizeUsageRecord(input, { now });
      persist(record);
      return record;
    },
    recent(limit = 50) {
      const cap = Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), 200) : 50;
      return records.slice(-cap);
    },
    async start({ port: requestedPort = 0 } = {}) {
      if (server) return gateway.status();
      const wanted = Number(requestedPort);
      if (!Number.isInteger(wanted) || wanted < 0 || wanted > 65535) throw fail('port 必须是 0–65535 的整数', 400, 'USAGE_GATEWAY_INVALID_PORT');
      await new Promise((resolve, reject) => {
        const next = createServer(async (req, res) => {
          const send = (status, payload) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(payload)); };
          try {
            const url = new URL(req.url || '/', 'http://127.0.0.1');
            if (req.method === 'GET' && url.pathname === '/health') return send(200, { ok: true, readOnly: true, schema: USAGE_GATEWAY_SCHEMA, ...stats() });
            if (req.method === 'GET' && url.pathname === '/stats') return send(200, { ok: true, readOnly: true, ...stats() });
            if (req.method === 'GET' && url.pathname === '/usage') return send(200, { ok: true, records: gateway.recent(Number(url.searchParams.get('limit')) || 50) });
            if (req.method === 'POST' && url.pathname === '/ingest') {
              const raw = await readBody(req);
              let body;
              try { body = JSON.parse(raw || '{}'); } catch { return send(400, { error: '请求体不是有效 JSON', code: 'USAGE_INVALID' }); }
              let record;
              try { record = gateway.record(body); }
              catch (error) { return send(error.status || 400, { error: error.message, code: error.code || 'USAGE_INVALID' }); }
              return send(201, { ok: true, record });
            }
            if (req.method === 'POST' && url.pathname.startsWith('/v1/')) {
              return send(404, { error: '只读用量网关不转发模型请求，也不改写任何配置', code: 'USAGE_GATEWAY_READ_ONLY' });
            }
            return send(404, { error: '接口不存在', code: 'USAGE_GATEWAY_NOT_FOUND' });
          } catch (error) {
            return send(error.status || 500, { error: error.message || '用量网关处理失败', code: error.code || 'USAGE_GATEWAY_ERROR' });
          }
        });
        next.once('error', reject);
        next.listen(wanted, '127.0.0.1', () => {
          server = next;
          port = next.address().port;
          startedAt = now();
          resolve();
        });
      });
      return gateway.status();
    },
    async stop() {
      const current = server;
      if (!current) return gateway.status();
      server = null;
      await new Promise(resolve => current.close(() => resolve()));
      port = 0;
      return gateway.status();
    }
  };
  return gateway;
}

export function createModelAccessService({
  environment = process.env, enabled, now = () => new Date().toISOString(), fetcher = fetch,
  store = null, onUsage = null, exists = existsSync, platform = process.platform
} = {}) {
  const on = enabled === undefined ? modelAccessEnabled(environment) : enabled === true;
  const requireOn = () => { if (!on) throw fail('模型接入引导未启用（LAGENT_MODEL_ACCESS=1）', 403, 'MODEL_ACCESS_DISABLED'); };
  const gateway = createUsageGateway({ store, onUsage, now });
  const detected = () => detectLocalTools({ environment, platform, exists });
  return {
    enabled: on,
    gateway,
    status() {
      return {
        enabled: on, flag: MODEL_ACCESS_FLAG, schema: MODEL_ACCESS_SCHEMA, manualCopyOnly: true,
        writesGlobalConfig: false, cloudModelHostsEnforced: true,
        gateway: gateway.status(), tools: detected().tools,
        note: '仅检测与生成手动复制片段；不会修改 ~/.claude/settings.json 或 ~/.codex/config.toml。'
      };
    },
    tools() {
      const info = detected();
      return { enabled: on, ...info, tools: on ? info.tools : [] };
    },
    snippets(input = {}) {
      requireOn();
      return { enabled: true, schema: MODEL_ACCESS_SCHEMA, manualCopyOnly: true, writesGlobalConfig: false, snippets: configSnippets(input) };
    },
    async testTarget(input = {}) {
      requireOn();
      const tool = detected().tools.find(item => item.id === text(input.id, 40));
      const raw = text(input.url, 500) || tool?.url || '';
      const normalized = normalizeLocalUrl(raw);
      if (!normalized) throw fail('一键测试只允许本机回环地址（127.0.0.1 / localhost / ::1）', 400, 'LOCAL_ONLY_URL_REQUIRED');
      const timeout = Math.min(Math.max(Number(input.timeoutMs) || 3000, 500), 10000);
      const target = normalized.endsWith('/v1') ? `${normalized}/models` : `${normalized}/v1/models`;
      const started = Date.now();
      try {
        const response = await fetcher(target, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(timeout), headers: { Accept: 'application/json' } });
        let payload = null;
        try { payload = await response.json(); } catch { payload = null; }
        const models = Array.isArray(payload?.data)
          ? payload.data.map(item => text(item?.id, 80)).filter(Boolean).slice(0, 20)
          : (Array.isArray(payload?.models) ? payload.models.map(item => text(typeof item === 'string' ? item : item?.id || item?.name, 80)).filter(Boolean).slice(0, 20) : []);
        return {
          enabled: true, ok: response.ok, url: normalized, endpoint: target, statusCode: response.status,
          latencyMs: Date.now() - started, models,
          message: response.ok ? `本机入口可用，发现 ${models.length} 个模型` : `入口返回 HTTP ${response.status}`
        };
      } catch (error) {
        return {
          enabled: true, ok: false, url: normalized, endpoint: target, statusCode: 0,
          latencyMs: Date.now() - started, models: [],
          message: error?.name === 'TimeoutError' ? '连接本机入口超时' : '无法连接本机入口，请确认进程已启动且端口正确'
        };
      }
    },
    recordUsage(input = {}) {
      requireOn();
      return { enabled: true, record: gateway.record(input) };
    },
    async startGateway(input = {}) {
      requireOn();
      const status = await gateway.start({ port: input.port ?? 0 });
      return { enabled: true, gateway: status, note: '只读用量网关仅绑定 127.0.0.1，只记录用量，不转发请求也不改写配置。' };
    },
    async stopGateway() {
      requireOn();
      return { enabled: true, gateway: await gateway.stop() };
    },
    gatewayStatus() {
      return { enabled: on, gateway: gateway.status() };
    }
  };
}
