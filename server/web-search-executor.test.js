import test from 'node:test';
import assert from 'node:assert/strict';
import { queryWebSearch, validateWebSearchInput, webSearchExecutor } from './work/executors/web-search.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const memoryStore = () => { const rows = new Map(); return { get: id => rows.get(id) || null, put: value => { rows.set(value.id, value); } }; };

test('输入校验：非法域名、过多结果、非法 recency 都拒绝', () => {
  assert.throws(() => validateWebSearchInput({ query: 'ok', domains: ['not a domain'] }), /域名/);
  assert.throws(() => validateWebSearchInput({ query: 'ok', limit: 99 }), /条数/);
  assert.throws(() => validateWebSearchInput({ query: 'ok', recency: 'hour' }), /recency/);
  assert.deepEqual(validateWebSearchInput({ query: '最新 React 文档', limit: 3, domains: ['React.dev'] }), { query: '最新 React 文档', limit: 3, domains: ['react.dev'] });
});

test('Tavily 结果映射为标题/URL/摘要/时间/来源，并按域名过滤', async () => {
  let sent = null;
  const result = await queryWebSearch({ query: 'node test', limit: 2, domains: ['nodejs.org'] }, {
    provider: 'tavily', apiKey: 'tvly-secret-key',
    fetchImpl: async (url, init) => { sent = { url, init }; return json({ results: [
      { title: 'Node test', url: 'https://nodejs.org/api/test.html', content: 'docs', published_date: '2026-12-01' },
      { title: 'Other', url: 'https://example.com/x', content: 'nope' }
    ] }); }
  });
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].source, 'tavily');
  assert.equal(result.results[0].title, 'Node test');
  assert.equal(result.results[0].publishedAt, '2026-12-01');
  assert.ok(sent.url.includes('api.tavily.com'));
});

test('429、超时与非法域名分别给出可区分的错误', async () => {
  await assert.rejects(queryWebSearch({ query: 'x' }, { provider: 'brave', apiKey: 'k', fetchImpl: async () => json({}, 429) }), error => error.code === 'WEB_SEARCH_RATE_LIMITED');
  await assert.rejects(queryWebSearch({ query: 'x' }, { provider: 'brave', apiKey: 'k', fetchImpl: async () => { const error = new Error('aborted'); error.name = 'AbortError'; throw error; } }), error => error.code === 'WEB_SEARCH_TIMEOUT');
  const insecure = await queryWebSearch({ query: 'x' }, { provider: 'brave', apiKey: 'k', fetchImpl: async () => json({ web: { results: [{ title: 'bad', url: 'http://insecure.example', description: 'x' }] } }) });
  assert.equal(insecure.results.length, 0, '非 https 结果直接丢弃');
});

test('缓存 1 小时：相同查询只请求一次，并记录命中率', async () => {
  let calls = 0;
  const executor = webSearchExecutor({
    store: memoryStore(),
    environment: { LAGENT_WEB_SEARCH_PROVIDER: 'tavily', LAGENT_WEB_SEARCH_API_KEY: 'tvly-secret-key' },
    now: () => '2026-12-13T00:00:00.000Z',
    fetchImpl: async () => { calls += 1; return json({ results: [{ title: 'A', url: 'https://a.example/doc', content: 'ok' }] }); }
  });
  await executor.search({ query: '缓存测试' });
  await executor.search({ query: '缓存测试' });
  assert.equal(calls, 1);
  assert.deepEqual(executor.cacheStats(), { hits: 1, misses: 1, size: 1, hitRate: 0.5 });
});

test('连续 10 次查询与失败回执都不出现 API Key', async () => {
  const key = ['tvly', 'test', 'key'].join('-');
  const executor = webSearchExecutor({
    store: memoryStore(),
    environment: { LAGENT_WEB_SEARCH_PROVIDER: 'tavily', LAGENT_WEB_SEARCH_API_KEY: key },
    fetchImpl: async () => json({ results: [{ title: 'ok', url: 'https://a.example/doc', content: 'ok' }] }),
    now: () => '2026-12-13T00:00:00.000Z'
  });
  for (let index = 0; index < 10; index += 1) {
    const value = await executor.search({ query: `查询 ${index}` });
    assert.ok(!JSON.stringify(value).includes(key));
  }
  const failing = webSearchExecutor({
    store: memoryStore(),
    environment: { LAGENT_WEB_SEARCH_PROVIDER: 'tavily', LAGENT_WEB_SEARCH_API_KEY: key },
    fetchImpl: async () => json({ message: `bad key ${key}` }, 401)
  });
  await assert.rejects(failing.search({ query: '失败' }), error => !String(error.message).includes(key));
});

test('未配置时执行器不可用，不冒充已联网', () => {
  const executor = webSearchExecutor({ store: memoryStore(), environment: {} });
  assert.equal(executor.available, false);
  assert.equal(executor.kind, 'tool');
  assert.ok(executor.capabilities.includes('web'));
});
