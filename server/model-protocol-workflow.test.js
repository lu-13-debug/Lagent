import test from 'node:test';
import assert from 'node:assert/strict';
import { chat, normalizeBaseUrl } from './gateway.js';
import * as protocol from './model-protocol.js';
const messages = [{ role: 'system', content: '聚合数据分析' }, { role: 'user', content: '请返回结果' }];
test('Responses实际发送所选effort并只读取最终文本与真实用量', async () => {
  let request, usage;
  const result = await chat({ settings: { provider: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.4', protocol: 'responses', effort: 'xhigh' }, key: 'fake-protocol-key', messages, maxTokens: 2048, onUsage: value => { usage = value; }, fetchImpl: async (url, init) => {
    request = { url, ...init, body: JSON.parse(init.body) };
    return Response.json({ status: 'completed', output: [{ type: 'reasoning', summary: [{ text: 'private-thought' }] }, { type: 'message', content: [{ type: 'output_text', text: '分析完成' }] }], usage: { input_tokens: 20, output_tokens: 12, total_tokens: 32, output_tokens_details: { reasoning_tokens: 8 } } });
  } });
  assert.equal(request.url, 'https://api.openai.com/v1/responses');
  assert.deepEqual(request.body, { model: 'gpt-5.4', input: messages, max_output_tokens: 2048, reasoning: { effort: 'xhigh' } });
  assert.equal(result, '分析完成'); assert.equal(usage.protocol, 'responses'); assert.equal(usage.reasoningTokens, 8); assert.equal(usage.totalTokens, 32);
  assert.equal(normalizeBaseUrl('https://api.openai.com/v1/responses'), 'https://api.openai.com/v1');
});
test('Chat和Anthropic发送各自effort字段，不把默认档发为原生字段', async () => {
  const captured = [];
  const fetchImpl = async (_url, init) => { const body = JSON.parse(init.body); captured.push(body); return Response.json(body.system !== undefined ? { content: [{ type: 'text', text: 'OK' }] } : { choices: [{ message: { content: 'OK' } }] }); };
  await chat({ settings: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.5', protocol: 'chat-completions', effort: 'high' }, key: 'fake-key', messages, fetchImpl });
  assert.equal(captured[0].reasoning_effort, 'high'); assert.equal(captured[0].temperature, undefined);
  await chat({ settings: { baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-6', protocol: 'anthropic', effort: 'max' }, key: 'fake-key', messages, fetchImpl });
  assert.deepEqual(captured[1].output_config, { effort: 'max' }); assert.deepEqual(captured[1].thinking, { type: 'adaptive' });
  await chat({ settings: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.5', protocol: 'chat-completions', effort: 'default' }, key: 'fake-key', messages, fetchImpl });
  assert.equal(captured[2].reasoning_effort, undefined);
});
test('第三方兼容接口里的推理模型同样省略采样参数', async () => {
  const captured = [];
  const fetchImpl = async (_url, init) => { captured.push(JSON.parse(init.body)); return Response.json({ choices: [{ message: { content: 'OK' } }] }); };
  for (const model of ['deepseek-ai/DeepSeek-R1', 'Qwen/Qwen3-235B-A22B-Thinking-2507', 'gpt-5-codex', 'o3-mini']) {
    await chat({ settings: { baseUrl: 'https://api.siliconflow.cn/v1', model, protocol: 'chat-completions' }, key: 'fake-key', messages, fetchImpl });
  }
  await chat({ settings: { baseUrl: 'https://api.siliconflow.cn/v1', model: 'glm-4.6', protocol: 'chat-completions' }, key: 'fake-key', messages, fetchImpl });
  assert.deepEqual(captured.slice(0, 4).map(body => body.temperature), [undefined, undefined, undefined, undefined]);
  assert.equal(captured[4].temperature, 0.2, '普通对话模型仍应带采样温度');
});
test('未知型号、代理主机与不支持档位在发请求前拒绝，能力表必须精确匹配', async () => {
  assert.equal(typeof protocol.modelCapabilities, 'function', '必须提供模型能力表');
  assert.deepEqual(protocol.modelCapabilities({ baseUrl: 'https://api.openai.com/v1', protocol: 'responses', model: 'gpt-5.4-future' }).efforts, ['default']);
  assert.deepEqual(protocol.modelCapabilities({ baseUrl: 'https://proxy.example/v1', protocol: 'responses', model: 'gpt-5.4' }).efforts, ['default']);
  for (const [model, effort] of [['unknown', 'high'], ['gpt-5.4', 'max']]) {
    await assert.rejects(chat({ settings: { baseUrl: 'https://api.openai.com/v1', protocol: 'responses', model, effort }, key: 'fake-key', messages, fetchImpl: async () => { assert.fail('不应请求'); } }), error => error.code === 'EFFORT_UNSUPPORTED');
  }
});
test('Responses拒绝、截断、空白和只推理响应给出明确错误', async () => {
  const options = { settings: { baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.4', protocol: 'responses' }, key: 'fake-key', messages };
  for (const [payload, code] of [
    [{ status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'private refusal' }] }] }, 'REFUSED'],
    [{ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'message', content: [{ type: 'output_text', text: 'unfinished' }] }] }, 'OUTPUT_TRUNCATED'],
    [{ status: 'completed', output: [] }, 'EMPTY_RESPONSE'],
    [{ status: 'completed', output: [{ type: 'reasoning', summary: [] }] }, 'REASONING_ONLY'],
  ]) await assert.rejects(chat({ ...options, fetchImpl: async () => Response.json(payload) }), error => error.code === code);
});

test('多模态图片按协议转换：chat/转 Anthropic/转 Responses', () => {
  const dataUrl = 'data:image/png;base64,aGVsbG8=';
  const multimodal = [
    { role: 'system', content: '系统提示' },
    { role: 'user', content: [{ type: 'text', text: '看这张图' }, { type: 'image_url', image_url: { url: dataUrl } }] },
  ];
  const chatReq = protocol.modelRequest('https://api.openai.com/v1', 'gpt-5.5', multimodal, 'k', 1024, false, { protocol: 'chat-completions' });
  assert.deepEqual(chatReq.body.messages[1].content[1], { type: 'image_url', image_url: { url: dataUrl } });
  const anthropicReq = protocol.modelRequest('https://api.anthropic.com/v1', 'claude-sonnet-4-6', multimodal, 'k', 1024, false, { protocol: 'anthropic' });
  assert.equal(anthropicReq.body.messages[0].content[1].type, 'image');
  assert.deepEqual(anthropicReq.body.messages[0].content[1].source, { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' });
  const responsesReq = protocol.modelRequest('https://api.openai.com/v1', 'gpt-5.4', multimodal, 'k', 1024, false, { protocol: 'responses' });
  assert.deepEqual(responsesReq.body.input[1].content[0], { type: 'input_text', text: '看这张图' });
  assert.deepEqual(responsesReq.body.input[1].content[1], { type: 'input_image', image_url: dataUrl });
});
