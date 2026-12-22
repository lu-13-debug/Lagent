import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { createServer, request as httpRequest } from 'node:http';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { Store } from './store.js';
import { registerModelHub } from './model-hub.js';
import { registerModelGatewayRoutes, selectGatewayProfile } from './work/model-gateway.js';
import { createCloudApp } from './cloud-app.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const masterKey = Buffer.alloc(32, 7).toString('base64');
const openaiKey = 'sk-upstream-openai';
const anthropicKey = 'sk-ant-upstream';

async function startApp(app) {
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

async function localGateway(t, { fetchImpl, enabled = true } = {}) {
  const dir = createTempDir('model-gateway-');
  const store = new Store(dir);
  const app = express();
  app.use(express.json());
  const hub = registerModelHub(app, { store, ownerId: 'local', masterKey, fetchImpl });
  const issued = [];
  const revoked = [];
  registerModelGatewayRoutes(app, {
    store, modelHub: hub, ownerId: 'local', enabled, fetchImpl,
    onIssue: hash => issued.push(hash), onRevoke: hash => revoked.push(hash)
  });
  app.use((error, _req, res, _next) => { res.status(error.status || 500).json({ error: error.message }); });
  const { base, close } = await startApp(app);
  t.after(async () => { await close(); store.close(); removeTempDir(dir); });
  const call = async (route, { method = 'GET', body, headers = {} } = {}) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {})
    });
    const text = await response.text();
    let json = null; try { json = JSON.parse(text); } catch { /* SSE 或纯文本 */ }
    return { status: response.status, headers: response.headers, text, json };
  };
  const credential = async (input) => {
    const response = await call('/api/model-credentials', { method: 'POST', body: input });
    assert.equal(response.status, 200, response.text);
    return response.json.credential;
  };
  const profile = async (input) => {
    const response = await call('/api/model-profiles', { method: 'POST', body: input });
    assert.equal(response.status, 200, response.text);
    return response.json.profile;
  };
  return { base, call, store, hub, credential, profile, issued, revoked };
}

test('内置模型网关：关闭时状态关闭且不能生成密钥', async t => {
  const gateway = await localGateway(t, { enabled: false, fetchImpl: async () => { throw new Error('不应发出请求'); } });
  const state = await gateway.call('/api/work/model-gateway');
  assert.equal(state.status, 200);
  assert.equal(state.json.enabled, false);
  assert.equal(state.json.token, '');
  assert.equal(state.json.flag, 'LAGENT_MODEL_ACCESS');
  const rotate = await gateway.call('/api/work/model-gateway/token', { method: 'POST', body: {} });
  assert.equal(rotate.status, 403);
  assert.equal(rotate.json.error, '模型接入未开启：在服务端设置 LAGENT_MODEL_ACCESS=1 并重启 Lagent');
  const relay = await gateway.call('/api/model-gateway/v1/chat/completions', { method: 'POST', body: { model: 'x', messages: [] } });
  assert.equal(relay.status, 503);
});

test('内置模型网关：按协议与模型路由、替换模型、透传流式响应并统计用量', async t => {
  const upstream = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    upstream.push({ url, headers: init.headers, body });
    if (url === 'https://api.example.com/v1/chat/completions' && body.stream) {
      const chunks = [
        'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"好"}}],"usage":{"prompt_tokens":3,"completion_tokens":4,"total_tokens":7}}\n\n',
        'data: [DONE]\n\n'
      ];
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(encoder.encode(chunk)); controller.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (url === 'https://api.example.com/v1/chat/completions') {
      return Response.json({ id: 'chatcmpl-1', choices: [{ message: { role: 'assistant', content: '收到' } }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
    }
    if (url === 'https://api.anthropic.com/v1/messages') {
      const chunks = [
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_1","usage":{"input_tokens":11,"output_tokens":1}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"完成了"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":7}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n'
      ];
      const encoder = new TextEncoder();
      return new Response(new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(encoder.encode(chunk)); controller.close(); } }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (url === 'https://api.anthropic.com/v1/messages/count_tokens') {
      return Response.json({ input_tokens: 42 });
    }
    if (url === 'https://api.example.com/v1/responses') {
      return Response.json({ id: 'resp_1', status: 'completed', usage: { input_tokens: 5, output_tokens: 6, total_tokens: 11 } });
    }
    return Response.json({ error: { message: 'unexpected upstream' } }, { status: 500 });
  };
  const gateway = await localGateway(t, { fetchImpl });
  const chatCredential = await gateway.credential({ name: '兼容接口', provider: '测试兼容', baseUrl: 'https://api.example.com/v1', protocol: 'chat-completions', apiKey: openaiKey });
  const anthropicCredential = await gateway.credential({ name: 'Claude', provider: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', protocol: 'anthropic', apiKey: anthropicKey });
  const responsesCredential = await gateway.credential({ name: 'Responses', provider: 'OpenAI', baseUrl: 'https://api.example.com/v1', protocol: 'responses', apiKey: openaiKey });
  const main = await gateway.profile({ name: '默认对话', credentialId: chatCredential.id, model: 'deepseek-chat' });
  const backup = await gateway.profile({ name: '备用模型', credentialId: chatCredential.id, model: 'deepseek-reasoner' });
  const claude = await gateway.profile({ name: 'Claude 主力', credentialId: anthropicCredential.id, model: 'claude-sonnet-4-6' });
  const responses = await gateway.profile({ name: 'Responses 主力', credentialId: responsesCredential.id, model: 'gpt-5.5' });
  assert.ok(main && backup && claude && responses);

  // 路由选择：id / 名称 / lagent/<id> / 模型名精确匹配，未命中回落默认配置档。
  const described = [
    { id: 'a', name: '甲', model: 'm-a', protocol: 'chat-completions', isDefault: true, unavailable: false },
    { id: 'b', name: '乙', model: 'm-b', protocol: 'chat-completions', isDefault: false, unavailable: false },
    { id: 'c', name: '丙', model: 'm-c', protocol: 'anthropic', isDefault: false, unavailable: false }
  ];
  assert.equal(selectGatewayProfile(described, 'chat-completions', '').id, 'a');
  assert.equal(selectGatewayProfile(described, 'chat-completions', '乙').id, 'b');
  assert.equal(selectGatewayProfile(described, 'chat-completions', 'lagent/b').id, 'b');
  assert.equal(selectGatewayProfile(described, 'chat-completions', 'm-b').id, 'b');
  assert.equal(selectGatewayProfile(described, 'chat-completions', 'unknown-model').id, 'a');
  assert.equal(selectGatewayProfile(described, 'anthropic', 'claude-small').id, 'c');
  assert.equal(selectGatewayProfile(described, 'responses', 'x'), null);

  const before = await gateway.call('/api/work/model-gateway');
  assert.equal(before.json.enabled, true);
  assert.equal(before.json.token, '');
  assert.equal(before.json.profiles.find(item => item.id === main.id).protocol, 'chat-completions');
  assert.equal(before.json.profiles.find(item => item.id === main.id).isDefault, true);
  assert.equal(before.json.profiles.find(item => item.id === claude.id).protocol, 'anthropic');

  // 没有密钥时 OpenAI 与 Anthropic 各自返回对应形状的 401。
  const noKey = await gateway.call('/api/model-gateway/v1/chat/completions', { method: 'POST', body: { model: 'deepseek-chat', messages: [] } });
  assert.equal(noKey.status, 401);
  assert.equal(noKey.json.error.type, 'authentication_error');
  const noKeyAnthropic = await gateway.call('/api/model-gateway/v1/messages', { method: 'POST', body: { model: 'claude-sonnet-4-6', messages: [] } });
  assert.equal(noKeyAnthropic.status, 401);
  assert.equal(noKeyAnthropic.json.type, 'error');
  assert.equal(noKeyAnthropic.json.error.type, 'authentication_error');

  const rotated = await gateway.call('/api/work/model-gateway/token', { method: 'POST', body: {} });
  assert.equal(rotated.status, 200);
  const token = rotated.json.token;
  assert.match(token, /^lgw_[A-Za-z0-9_-]{43}$/);
  assert.equal(rotated.json.tokenCreatedAt.length > 10, true);
  assert.equal(gateway.issued.length, 1);
  assert.equal(gateway.revoked.length, 0);
  const bearer = { authorization: `Bearer ${token}` };

  const models = await gateway.call('/api/model-gateway/v1/models', { headers: bearer });
  assert.equal(models.status, 200);
  assert.equal(models.json.object, 'list');
  assert.deepEqual(models.json.data.map(item => item.id).sort(), ['claude-sonnet-4-6', 'deepseek-chat', 'deepseek-reasoner', 'gpt-5.5']);
  const anthropicModels = await gateway.call('/api/model-gateway/v1/models', { headers: { 'x-api-key': token, 'anthropic-version': '2025-06-18' } });
  assert.equal(anthropicModels.json.data[0].type, 'model');
  assert.equal(anthropicModels.json.has_more, false);
  assert.equal((await gateway.call('/api/model-gateway/v1/models/not-there', { headers: bearer })).status, 404);
  assert.equal((await gateway.call('/api/model-gateway/v1/models/deepseek-chat', { headers: bearer })).json.id, 'deepseek-chat');

  // Chat Completions：未指定到具体配置时按默认配置档，模型名被替换为配置档里的模型。
  const chat = await gateway.call('/api/model-gateway/v1/chat/completions', {
    method: 'POST', headers: bearer, body: { model: 'any-name', messages: [{ role: 'user', content: '你好' }] }
  });
  assert.equal(chat.status, 200);
  assert.equal(chat.json.choices[0].message.content, '收到');
  assert.equal(upstream[0].url, 'https://api.example.com/v1/chat/completions');
  assert.equal(upstream[0].headers.authorization, `Bearer ${openaiKey}`);
  assert.equal(upstream[0].body.model, 'deepseek-chat');
  assert.deepEqual(upstream[0].body.messages, [{ role: 'user', content: '你好' }]);

  // 按模型名或配置名命中备用配置档。
  const backupCall = await gateway.call('/api/model-gateway/v1/chat/completions', {
    method: 'POST', headers: bearer, body: { model: 'deepseek-reasoner', messages: [{ role: 'user', content: '推理' }] }
  });
  assert.equal(backupCall.status, 200);
  assert.equal(upstream.at(-1).body.model, 'deepseek-reasoner');

  // 流式 Chat Completions：逐块透传并在最后一帧统计用量。
  const streamed = await gateway.call('/api/model-gateway/v1/chat/completions', {
    method: 'POST', headers: bearer, body: { model: 'deepseek-chat', stream: true, messages: [{ role: 'user', content: '流式' }] }
  });
  assert.equal(streamed.status, 200);
  assert.match(streamed.headers.get('content-type'), /text\/event-stream/);
  assert.match(streamed.text, /"content":"你"/);
  assert.match(streamed.text, /data: \[DONE\]/);

  // Anthropic：接受 x-api-key 网关密钥，转发时换成上游 Key，并透传 anthropic-version。
  const anthropic = await gateway.call('/api/model-gateway/v1/messages', {
    method: 'POST', headers: { 'x-api-key': token, 'anthropic-version': '2025-06-18' },
    body: { model: 'claude-small-fast', max_tokens: 64, stream: true, messages: [{ role: 'user', content: '总结' }] }
  });
  assert.equal(anthropic.status, 200);
  assert.match(anthropic.text, /event: message_delta/);
  const anthropicUpstream = upstream.find(item => item.url === 'https://api.anthropic.com/v1/messages');
  assert.equal(anthropicUpstream.headers['x-api-key'], anthropicKey);
  assert.equal(anthropicUpstream.headers.authorization, undefined);
  assert.equal(anthropicUpstream.headers['anthropic-version'], '2025-06-18');
  assert.equal(anthropicUpstream.body.model, 'claude-sonnet-4-6');

  const countTokens = await gateway.call('/api/model-gateway/v1/messages/count_tokens', {
    method: 'POST', headers: { 'x-api-key': token }, body: { model: 'claude-sonnet-4-6', messages: [{ role: 'user', content: '你好' }] }
  });
  assert.equal(countTokens.status, 200);
  assert.equal(countTokens.json.input_tokens, 42);
  assert.equal(upstream.some(item => item.url === 'https://api.anthropic.com/v1/messages/count_tokens'), true);

  // Responses 协议：只命中 responses 配置档。
  const responsesCall = await gateway.call('/api/model-gateway/v1/responses', {
    method: 'POST', headers: bearer, body: { model: 'gpt-5.5', input: '你好' }
  });
  assert.equal(responsesCall.status, 200);
  assert.equal(responsesCall.json.id, 'resp_1');
  assert.equal(upstream.at(-1).url, 'https://api.example.com/v1/responses');
  assert.equal(upstream.at(-1).body.model, 'gpt-5.5');

  const stats = (await gateway.call('/api/work/model-gateway')).json.stats;
  assert.equal(stats.requests, 6);
  assert.equal(stats.failures, 0);
  // 10+5 两次 Chat（默认与备用）、3+4 流式、11+7 Anthropic、5+6 Responses；count_tokens 不计用量。
  assert.equal(stats.inputTokens, 10 + 10 + 3 + 11 + 5);
  assert.equal(stats.outputTokens, 5 + 5 + 4 + 7 + 6);
  assert.equal(stats.totalTokens, 15 + 15 + 7 + 18 + 11);
  assert.equal(stats.recent.length, 6);
  assert.equal(stats.recent[0].protocol, 'responses');
  assert.equal(stats.byProfile[main.id].requests, 2);
  assert.equal(stats.byProfile[backup.id].requests, 1);
  assert.equal(stats.byProfile[claude.id].requests, 2);
  assert.equal(stats.byProfile[claude.id].totalTokens, 18);
  assert.equal(JSON.stringify(await gateway.call('/api/work/model-gateway')).includes(openaiKey), false, '状态接口不暴露上游 Key');

  // 重置密钥后旧密钥立即失效，新密钥可用，并通知索引撤销旧哈希。
  const again = await gateway.call('/api/work/model-gateway/token', { method: 'POST', body: {} });
  assert.notEqual(again.json.token, token);
  assert.equal(gateway.issued.length, 2);
  assert.equal(gateway.revoked.length, 1);
  assert.equal((await gateway.call('/api/model-gateway/v1/chat/completions', { method: 'POST', headers: bearer, body: { model: 'deepseek-chat', messages: [] } })).status, 401);
  const stillWorks = await gateway.call('/api/model-gateway/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${again.json.token}` }, body: { model: 'deepseek-chat', messages: [] } });
  assert.equal(stillWorks.status, 200);
  // 协议没有可用配置档时给出明确 400。
  const noProfile = await localGateway(t, { fetchImpl });
  const credential = await noProfile.credential({ name: '只有兼容', provider: '测试', baseUrl: 'https://api.example.com/v1', protocol: 'chat-completions', apiKey: openaiKey });
  await noProfile.profile({ name: '默认', credentialId: credential.id, model: 'deepseek-chat' });
  const otherToken = (await noProfile.call('/api/work/model-gateway/token', { method: 'POST', body: {} })).json.token;
  const missing = await noProfile.call('/api/model-gateway/v1/messages', { method: 'POST', headers: { 'x-api-key': otherToken }, body: { model: 'x', messages: [] } });
  assert.equal(missing.status, 400);
  assert.match(missing.json.error.message, /没有可用于 Anthropic Messages 的模型配置档/);
});

test('内置模型网关：Key 池首次失败自动换下一把 Key，并原样回传上游错误', async t => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push({ url, authorization: init.headers.authorization, model: body.model });
    if (init.headers.authorization === 'Bearer key-bad') return Response.json({ error: { message: 'invalid key' } }, { status: 401 });
    if (body.messages?.[0]?.content === '报错') return Response.json({ error: { message: 'context too long', type: 'invalid_request_error' } }, { status: 400 });
    return Response.json({ choices: [{ message: { content: '池成功' } }], usage: { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 } });
  };
  const gateway = await localGateway(t, { fetchImpl });
  const bad = await gateway.credential({ name: '坏 Key', provider: '测试', baseUrl: 'https://api.example.com/v1', protocol: 'chat-completions', apiKey: 'key-bad' });
  const good = await gateway.credential({ name: '好 Key', provider: '测试', baseUrl: 'https://api.example.com/v1', protocol: 'chat-completions', apiKey: 'key-good' });
  const poolResponse = await gateway.call('/api/provider-pools', { method: 'POST', body: { name: '主池', strategy: 'priority', maxAttempts: 2, members: [{ credentialId: bad.id, priority: 0 }, { credentialId: good.id, priority: 1 }] } });
  assert.equal(poolResponse.status, 200, poolResponse.text);
  await gateway.profile({ name: '池配置', poolId: poolResponse.json.pool.id, model: 'pool-model' });
  const token = (await gateway.call('/api/work/model-gateway/token', { method: 'POST', body: {} })).json.token;
  const bearer = { authorization: `Bearer ${token}` };
  const ok = await gateway.call('/api/model-gateway/v1/chat/completions', { method: 'POST', headers: bearer, body: { model: 'pool-model', messages: [{ role: 'user', content: '你好' }] } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.choices[0].message.content, '池成功');
  assert.deepEqual(seen.map(item => item.authorization), ['Bearer key-bad', 'Bearer key-good']);
  assert.equal(seen.every(item => item.model === 'pool-model'), true);

  // 参数错误（400）不换 Key，直接把上游错误消息原样返回。
  const before = seen.length;
  const badRequest = await gateway.call('/api/model-gateway/v1/chat/completions', { method: 'POST', headers: bearer, body: { model: 'pool-model', messages: [{ role: 'user', content: '报错' }] } });
  assert.equal(badRequest.status, 400);
  assert.equal(badRequest.json.error.message, 'context too long');
  assert.equal(seen.length, before + 1);
  const stats = (await gateway.call('/api/work/model-gateway')).json.stats;
  assert.equal(stats.failures, 1);
});

test('云端账号通过内置模型网关密钥访问自己的配置档，重置后旧密钥失效', async t => {
  const previousFlag = process.env.LAGENT_MODEL_ACCESS;
  process.env.LAGENT_MODEL_ACCESS = '1';
  const dir = await mkdtemp(path.join(tmpdir(), 'lagent-cloud-gateway-'));
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return Response.json({ id: 'chatcmpl-cloud', choices: [{ message: { content: '云端网关' } }], usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 } });
  };
  const publicUrl = 'http://localhost:3002';
  const app = createCloudApp({ dataDir: dir, publicUrl, marketDir: path.join(dir, 'market'), modelHosts: ['api.example.com'], fetchImpl, credentialMasterKey: masterKey });
  const server = createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    app.locals.close();
    await rm(dir, { recursive: true, force: true });
    if (previousFlag === undefined) delete process.env.LAGENT_MODEL_ACCESS; else process.env.LAGENT_MODEL_ACCESS = previousFlag;
  });
  const raw = (route, { method = 'GET', body, cookie = '', gateway = '' } = {}) => new Promise((resolve, reject) => {
    const encoded = body !== undefined ? Buffer.from(JSON.stringify(body)) : undefined;
    const headers = { host: new URL(publicUrl).host, ...(cookie ? { cookie } : {}), ...(method !== 'GET' && !gateway ? { origin: publicUrl } : {}), ...(encoded ? { 'content-type': 'application/json', 'content-length': encoded.length } : {}), ...(gateway ? { authorization: `Bearer ${gateway}` } : {}) };
    const req = httpRequest(`http://127.0.0.1:${port}${route}`, { method, headers }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => { const text = Buffer.concat(chunks).toString(); let json = null; try { json = JSON.parse(text); } catch { /* 非 JSON */ } resolve({ status: res.statusCode, headers: res.headers, text, json, cookie: res.headers['set-cookie']?.[0]?.split(';')[0] || '' }); });
    });
    req.once('error', reject); req.end(encoded);
  });
  const register = async username => {
    const response = await raw('/api/auth/register', { method: 'POST', body: { username, displayName: username, password: '{{SECRET_g2pws0fh}}' } });
    assert.equal(response.status, 201, response.text);
    return response.cookie;
  };
  const alice = await register('gatewayalice');
  const saved = await raw('/api/model-credentials', { method: 'POST', cookie: alice, body: { name: '云端兼容', provider: '测试', baseUrl: 'https://api.example.com/v1', protocol: 'chat-completions', apiKey: 'sk-cloud-upstream' } });
  assert.equal(saved.status, 200, saved.text);
  const made = await raw('/api/model-profiles', { method: 'POST', cookie: alice, body: { name: '云端默认', credentialId: saved.json.credential.id, model: 'cloud-model' } });
  assert.equal(made.status, 200, made.text);

  const initial = await raw('/api/work/model-gateway', { cookie: alice });
  assert.equal(initial.status, 200);
  assert.equal(initial.json.enabled, true);
  assert.equal(initial.json.token, '');
  const rotated = await raw('/api/work/model-gateway/token', { method: 'POST', cookie: alice, body: {} });
  assert.equal(rotated.status, 200, rotated.text);
  const token = rotated.json.token;

  const relayed = await raw('/api/model-gateway/v1/chat/completions', { method: 'POST', gateway: token, body: { model: 'any', messages: [{ role: 'user', content: '你好' }] } });
  assert.equal(relayed.status, 200, relayed.text);
  assert.equal(relayed.json.choices[0].message.content, '云端网关');
  assert.equal(seen[0].url, 'https://api.example.com/v1/chat/completions');
  assert.equal(seen[0].headers.authorization, 'Bearer sk-cloud-upstream');
  assert.equal(seen[0].body.model, 'cloud-model');

  const stats = await raw('/api/work/model-gateway', { cookie: alice });
  assert.equal(stats.json.stats.requests, 1);
  assert.equal(stats.json.stats.totalTokens, 5);

  // 无效密钥返回 OpenAI 形状的 401；网关密钥不能访问其它接口。
  const forged = await raw('/api/model-gateway/v1/chat/completions', { method: 'POST', gateway: `lgw_${'a'.repeat(43)}`, body: { model: 'x', messages: [] } });
  assert.equal(forged.status, 401);
  assert.equal(forged.json.error.type, 'authentication_error');
  assert.equal((await raw('/api/model-hub', { gateway: token })).status, 401);

  // 另一个账号看不到 Alice 的密钥，也不能用 Alice 的配置档。
  const bob = await register('gatewaybob');
  assert.equal((await raw('/api/work/model-gateway', { cookie: bob })).json.token, '');
  const bobRotate = await raw('/api/work/model-gateway/token', { method: 'POST', cookie: bob, body: {} });
  assert.notEqual(bobRotate.json.token, token);
  // 重置 Alice 的密钥后旧密钥立即 401。
  const aliceRotate = await raw('/api/work/model-gateway/token', { method: 'POST', cookie: alice, body: {} });
  assert.notEqual(aliceRotate.json.token, token);
  const stale = await raw('/api/model-gateway/v1/chat/completions', { method: 'POST', gateway: token, body: { model: 'x', messages: [] } });
  assert.equal(stale.status, 401);
  const fresh = await raw('/api/model-gateway/v1/chat/completions', { method: 'POST', gateway: aliceRotate.json.token, body: { model: 'x', messages: [] } });
  assert.equal(fresh.status, 200);
});
