import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelAccessService, detectLocalTools, configSnippets, isLoopbackUrl, modelAccessEnabled } from './work/local-proxy.js';

test('模型接入默认关闭：状态 enabled:false，手动片段/测试/网关启动 403', async () => {
  assert.equal(modelAccessEnabled({}), false);
  assert.equal(modelAccessEnabled({ LAGENT_MODEL_ACCESS: '1' }), true);
  const service = createModelAccessService({ environment: {}, exists: () => false });
  assert.equal(service.status().enabled, false);
  assert.equal(service.status().writesGlobalConfig, false);
  assert.equal(service.status().gateway.running, false);
  assert.deepEqual(service.tools().tools, []);
  assert.throws(() => service.snippets({}), error => error.status === 403 && error.code === 'MODEL_ACCESS_DISABLED');
  await assert.rejects(() => service.testTarget({ url: 'http://127.0.0.1:9999' }), error => error.status === 403);
  await assert.rejects(() => service.startGateway({}), error => error.status === 403);
});

test('本机工具检测只读目录痕迹，不读取和改写全局 CLI 配置，不回显非回环代理', () => {
  const env = {
    HOME: '/home/me', platform: 'linux',
    LAGENT_LOCAL_PROXY_URL: 'http://127.0.0.1:8787', HTTP_PROXY: 'http://proxy.example.com:8080'
  };
  const tools = detectLocalTools({ environment: env, platform: 'linux', exists: p => p.includes('/.config/cc-switch') });
  assert.equal(tools.writesGlobalConfig, false);
  assert.equal(tools.manualCopyOnly, true);
  const cc = tools.tools.find(item => item.id === 'cc-switch');
  assert.equal(cc.detected, true);
  assert.ok(cc.evidence[0].includes('cc-switch'));
  const magpie = tools.tools.find(item => item.id === 'magpie');
  assert.equal(magpie.detected, false);
  const proxy = tools.tools.find(item => item.id === 'local-proxy');
  assert.equal(proxy.detected, true);
  assert.equal(proxy.url, 'http://127.0.0.1:8787');
  const onlyExternal = detectLocalTools({ environment: { HOME: '/home/me', HTTPS_PROXY: 'https://proxy.example.com' }, platform: 'linux', exists: () => false });
  assert.equal(onlyExternal.tools.find(item => item.id === 'local-proxy').detected, false);
  assert.equal(isLoopbackUrl('http://127.0.0.1:8787/v1'), true);
  assert.equal(isLoopbackUrl('http://localhost:8787'), true);
  assert.equal(isLoopbackUrl('http://[::1]:8787'), true);
  assert.equal(isLoopbackUrl('https://api.example.com'), false);
  assert.equal(isLoopbackUrl('file:///C:/secret'), false);
});

test('配置片段仅供手动复制，一键测试只允许回环地址且不发送密钥', async () => {
  const snippets = configSnippets({ baseUrl: 'http://127.0.0.1:8787' });
  assert.equal(snippets.length, 3);
  for (const item of snippets) {
    assert.equal(item.manualOnly, true);
    assert.ok(item.warning.includes('不会自动写入'));
    assert.ok(item.snippet.includes('http://127.0.0.1:8787'));
    assert.ok(item.snippet.includes('请自行替换'));
  }
  assert.throws(() => configSnippets({ baseUrl: 'https://api.example.com' }), error => error.code === 'LOCAL_ONLY_URL_REQUIRED');

  let calledUrl = '';
  const service = createModelAccessService({
    environment: { LAGENT_MODEL_ACCESS: '1' }, exists: () => false,
    fetcher: async (url, options) => {
      calledUrl = url;
      assert.equal(options.method, 'GET');
      assert.equal(options.headers.Authorization, undefined);
      return { ok: true, status: 200, json: async () => ({ data: [{ id: 'local-qwen' }, { id: 'local-deepseek' }] }) };
    }
  });
  const ok = await service.testTarget({ url: 'http://127.0.0.1:8787', timeoutMs: 20 });
  assert.equal(ok.ok, true);
  assert.equal(calledUrl, 'http://127.0.0.1:8787/v1/models');
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.models, ['local-qwen', 'local-deepseek']);
  await assert.rejects(() => service.testTarget({ url: 'https://api.example.com/v1' }), error => error.code === 'LOCAL_ONLY_URL_REQUIRED');
  assert.throws(() => service.snippets({ baseUrl: 'http://192.168.1.5:8787' }), error => error.code === 'LOCAL_ONLY_URL_REQUIRED');
});

test('可选只读用量网关：显式启动仅绑定 127.0.0.1，只记录用量、拒绝提示词/密钥、不转发模型请求', async () => {
  const recorded = [];
  const service = createModelAccessService({ environment: { LAGENT_MODEL_ACCESS: '1' }, exists: () => false, onUsage: row => recorded.push(row) });
  const started = await service.startGateway({ port: 0 });
  assert.equal(started.gateway.running, true);
  assert.equal(started.gateway.host, '127.0.0.1');
  assert.ok(started.gateway.port > 0);
  const base = `http://127.0.0.1:${started.gateway.port}`;
  try {
    const health = await (await fetch(`${base}/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.readOnly, true);
    const post = async (path, payload) => fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const accepted = await post('/ingest', { provider: 'local', model: 'qwen', inputTokens: 100, outputTokens: 50, costUsd: 0.002, requestId: 'req-1', messages: undefined });
    assert.equal(accepted.status, 201);
    const acceptedBody = await accepted.json();
    assert.equal(acceptedBody.record.totalTokens, 150);
    assert.equal(recorded.length, 1);
    const rejected = await post('/ingest', { provider: 'local', model: 'qwen', inputTokens: 1, messages: [{ role: 'user', content: 'secret prompt' }] });
    assert.equal(rejected.status, 400);
    const rejectedBody = await rejected.json();
    assert.equal(rejectedBody.code, 'USAGE_CONTENT_REJECTED');
    assert.equal(recorded.length, 1);
    const forwarded = await post('/v1/chat/completions', { model: 'x', messages: [] });
    assert.equal(forwarded.status, 404);
    assert.equal((await forwarded.json()).code, 'USAGE_GATEWAY_READ_ONLY');
    const usage = await (await fetch(`${base}/usage?limit=5`)).json();
    assert.equal(usage.records.length, 1);
    assert.equal(usage.records[0].totalTokens, 150);
    assert.equal(JSON.stringify(usage).includes('secret prompt'), false);
  } finally {
    const stopped = await service.stopGateway();
    assert.equal(stopped.gateway.running, false);
  }
  assert.throws(() => service.recordUsage({ inputTokens: 1, apiKey: 'sk-secret' }), error => error.code === 'USAGE_CONTENT_REJECTED');
});
