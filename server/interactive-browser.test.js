import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { Store } from './store.js';
import { interactiveBrowserExecutor, validateInteractiveInput, stopReasonOf } from './work/executors/interactive-browser.js';

class FakePage {
  constructor(site) {
    this.site = site;
    this.current = site;
    this.urlValue = site.url;
    this.filled = [];
    this.clicks = [];
    this.presses = [];
    this.screenshots = [];
    this.closed = false;
  }
  async goto(url) { this.urlValue = url; this.current = this.site.pages?.[url] || this.site; }
  url() { return this.urlValue; }
  async innerText(selector) {
    if (selector === 'body') return this.current?.text || '';
    if (selector) {
      if (this.current?.texts?.[selector] !== undefined) return this.current.texts[selector];
      throw new Error('未找到元素');
    }
    return this.current?.text || '';
  }
  async textContent(selector) { return this.current?.texts?.[selector] || ''; }
  setDefaultTimeout() {}
  async fill(selector, value) { this.filled.push([selector, value]); }
  async click(selector) {
    this.clicks.push(selector);
    if (this.current?.afterClick?.[selector]) {
      this.current = this.current.afterClick[selector];
      this.urlValue = this.current.url || this.urlValue;
    }
  }
  async press(selector, key) { this.presses.push([selector, key]); }
  async screenshot(options = {}) {
    this.screenshots.push(options.path || '');
    if (options.path) {
      mkdirSync(dirname(options.path), { recursive: true });
      writeFileSync(options.path, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }
  }
  async close() { this.closed = true; }
}

function fakePlaywright(site) {
  const pages = [];
  const contexts = [];
  const browser = {
    async newContext(options = {}) {
      const context = {
        options,
        async newPage() { const page = new FakePage(site); pages.push(page); return page; },
        async close() {},
        async storageState() { return typeof site.storageState === 'function' ? site.storageState() : { cookies: [], origins: [] }; }
      };
      contexts.push(context);
      return context;
    },
    async close() {}
  };
  return { chromium: { launch: async () => browser }, pages, contexts };
}

async function waitFor(read, predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (predicate(value)) return value;
    if (Date.now() > deadline) throw new Error(`等待超时：${JSON.stringify(value)}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

function fixture(t, { site = {}, env = { LAGENT_INTERACTIVE_BROWSER: '1' }, projectEnabled = true, domains, masterKey, projectPath } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-live-browser-'));
  const store = new Store(dir);
  store.put('project-chat', { id: 'pc1', projectId: 'p1' });
  if (projectPath) store.put('project', { id: 'p1', path: projectPath });
  if (projectEnabled) store.put('project-browser', { id: 'p1', enabled: true, ...(domains ? { domains } : {}) });
  const playwright = fakePlaywright({ url: 'https://example.com/form', text: '联系人表单', ...site });
  const executor = interactiveBrowserExecutor({ store, environment: env, playwright, allowPrivate: true, timeoutMs: 2000, masterKey });
  const ticket = { id: 't1', command: '填写表单', projectChatId: 'pc1' };
  t.after(() => { executor.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  return { dir, store, executor, ticket, playwright };
}

const baseSteps = [
  { action: 'fill', selector: '#name', value: '张三' },
  { action: 'click', selector: '#next' },
  { action: 'submit', selector: '#submit' }
];

test('默认关闭，项目未开启时拒绝启动', t => {
  const off = fixture(t, { env: {} });
  assert.equal(off.executor.available, false);
  assert.throws(() => off.executor.start(off.ticket, { id: 'a0' }, { url: 'https://example.com', steps: [{ action: 'wait', ms: 1 }] }), { status: 503 });

  const closed = fixture(t, { projectEnabled: false });
  assert.throws(() => closed.executor.start(closed.ticket, { id: 'a1' }, { url: 'https://example.com', steps: [{ action: 'wait', ms: 1 }] }), { status: 403 });
});

test('提交前停下等审批，人批准后才真正提交', async t => {
  const f = fixture(t);
  const task = f.executor.start(f.ticket, { id: 'a1' }, { url: 'https://example.com/form', steps: baseSteps });
  const paused = await waitFor(() => f.store.get('task', task.id), row => row?.status === 'awaiting_approval');
  assert.equal(paused.artifacts.interactive.pending.selector, '#submit');
  assert.deepEqual(f.playwright.pages[0].clicks, ['#next'], '未批准前不点提交');

  f.executor.start(f.ticket, { id: 'a1' }, { url: 'https://example.com/form', steps: baseSteps });
  const done = await waitFor(() => f.store.get('task', task.id), row => row?.status === 'completed');
  assert.equal(f.playwright.pages.length, 1, '等待审批时保留同一页面，不重新打开浏览器');
  assert.deepEqual(f.playwright.pages[0].clicks, ['#next', '#submit'], '批准后在同一页面执行提交');
  assert.equal(done.artifacts.interactive.text, '联系人表单');
});

test('验证码、支付、二次验证出现立即停，不继续后续步骤', async t => {
  for (const [id, text, reason] of [['captcha', '请输入验证码', '验证码'], ['payment', '确认支付订单', '支付'], ['2fa', '需要二次验证', '二次验证']]) {
    const f = fixture(t, { site: { text } });
    const task = f.executor.start(f.ticket, { id: `a-${id}` }, { url: 'https://example.com/form', steps: baseSteps });
    const failed = await waitFor(() => f.store.get('task', task.id), row => row?.status === 'failed');
    assert.match(failed.error, new RegExp(reason));
    assert.equal(failed.artifacts.interactive.stopReason, reason);
    assert.deepEqual(f.playwright.pages[0].clicks, [], '发现拦截页后不再操作');
  }
});

test('点击后跳到支付页也会立即停', async t => {
  const payment = { url: 'https://example.com/pay', text: '扫码支付' };
  const f = fixture(t, { site: { afterClick: { '#next': payment } } });
  const task = f.executor.start(f.ticket, { id: 'a-pay' }, { url: 'https://example.com/form', steps: [{ action: 'click', selector: '#next' }, { action: 'wait', ms: 1 }] });
  const failed = await waitFor(() => f.store.get('task', task.id), row => row?.status === 'failed');
  assert.equal(failed.artifacts.interactive.stopReason, '支付');
});

test('输入校验拒绝越界步骤与内嵌凭据的 url', () => {
  assert.throws(() => validateInteractiveInput({ url: `https://user:${['sec', 'ret'].join('')}@example.com`, steps: [{ action: 'wait', ms: 1 }] }), { status: 400 });
  assert.throws(() => validateInteractiveInput({ url: 'https://example.com', steps: [{ action: 'download' }] }), { status: 400 });
  assert.throws(() => validateInteractiveInput({ url: 'https://example.com', steps: Array.from({ length: 30 }, () => ({ action: 'wait', ms: 1 })) }), { status: 400 });
  assert.equal(validateInteractiveInput({ url: 'https://example.com', steps: [{ action: 'wait', ms: 1 }] }).steps.length, 1);
  assert.equal(stopReasonOf('普通页面内容'), '');
});

test('每次提交都要单独审批：批准第一次不会放行第二次', async t => {
  const f = fixture(t);
  const steps = [
    { action: 'fill', selector: '#name', value: '张三' },
    { action: 'submit', selector: '#s1' },
    { action: 'submit', selector: '#s2' }
  ];
  const task = f.executor.start(f.ticket, { id: 'a-two' }, { url: 'https://example.com/form', steps });
  const first = await waitFor(() => f.store.get('task', task.id), row => row?.status === 'awaiting_approval');
  assert.equal(first.artifacts.interactive.pending.selector, '#s1');
  f.executor.start(f.ticket, { id: 'a-two' }, {});
  const second = await waitFor(() => f.store.get('task', task.id), row => row?.status === 'awaiting_approval' && row?.artifacts?.interactive?.pending?.selector === '#s2');
  assert.deepEqual(f.playwright.pages.at(-1).clicks, ['#s1'], '第二次提交仍要停下等审批');
  assert.equal(second.artifacts.interactive.pending.index, 2);
});

test('项目域名白名单拒绝白名单外地址，且不启动浏览器', async t => {
  const f = fixture(t, { domains: ['example.com'] });
  const task = f.executor.start(f.ticket, { id: 'a-domain' }, { url: 'https://evil.test/form', steps: [{ action: 'wait', ms: 1 }] });
  const failed = await waitFor(() => f.store.get('task', task.id), row => ['failed', 'completed'].includes(row?.status));
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /白名单/);
  assert.equal(f.playwright.pages.length, 0);
});

test('extract 只读摘取文本，screenshot 保存到工单产物目录，且校验输入', async t => {
  const validated = validateInteractiveInput({
    url: 'https://example.com/form',
    steps: [
      { action: 'extract', selector: '#title', name: '标题' },
      { action: 'extract' },
      { action: 'screenshot', name: 'capture', fullPage: false },
      { action: 'wait', ms: 1 }
    ]
  });
  assert.deepEqual(validated.steps[0], { action: 'extract', selector: '#title', value: '', waitMs: 0, name: '标题' });
  assert.equal(validated.steps[2].fullPage, false);
  assert.equal(validated.steps[2].name, 'capture');

  const project = mkdtempSync(join(tmpdir(), 'lagent-project-'));
  const f = fixture(t, { site: { text: '联系人表单', texts: { '#title': ' 页面标题 ' } }, projectPath: project });
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const steps = [
    { action: 'extract', selector: '#title', name: '标题' },
    { action: 'extract' },
    { action: 'screenshot', name: 'capture', fullPage: false },
    { action: 'wait', ms: 1 }
  ];
  const task = f.executor.start(f.ticket, { id: 'a-extract' }, { url: 'https://example.com/form', steps });
  const done = await waitFor(() => f.store.get('task', task.id), row => row?.status === 'completed');
  assert.deepEqual(done.artifacts.interactive.extracts, [
    { index: 0, name: '标题', selector: '#title', text: '页面标题' },
    { index: 1, name: 'extract-2', selector: '', text: '联系人表单' }
  ]);
  const shot = done.artifacts.interactive.screenshots[0];
  assert.equal(shot.path, `.lagent/artifacts/interactive/${task.id}/capture.png`);
  assert.equal(shot.bytes, 8);
  assert.deepEqual(readFileSync(join(project, shot.path)), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  assert.equal(f.playwright.pages[0].screenshots.length, 1);
});

test('暂停时加密保存 storageState，重启后可恢复会话；不落明文 cookie', async t => {
  const masterKey = Buffer.alloc(32, 7).toString('base64');
  const site = {
    text: '联系人表单',
    storageState: () => ({ cookies: [{ name: 'sid', value: 'secret-cookie-value', domain: 'example.com', path: '/' }], origins: [] })
  };
  const f = fixture(t, { site, masterKey });
  const task = f.executor.start(f.ticket, { id: 'a-enc' }, { url: 'https://example.com/form', steps: baseSteps });
  await waitFor(() => f.store.get('task', task.id), row => row?.status === 'awaiting_approval');
  const saved = f.store.config('interactive-browser-session-v1:a-enc');
  assert.ok(saved && saved.version === 1, '暂停时应保存加密会话');
  assert.equal(JSON.stringify(saved).includes('secret-cookie-value'), false, '配置里不能出现明文 cookie');
  assert.equal(JSON.stringify(f.store.get('task', task.id)).includes('secret-cookie-value'), false);
  assert.deepEqual(f.playwright.pages[0].clicks, ['#next'], '重启前不应点提交');

  f.executor.close();
  const playwright2 = fakePlaywright(site);
  const executor2 = interactiveBrowserExecutor({ store: f.store, environment: { LAGENT_INTERACTIVE_BROWSER: '1' }, playwright: playwright2, allowPrivate: true, timeoutMs: 2000, masterKey });
  t.after(() => executor2.close());
  executor2.start(f.ticket, { id: 'a-enc' }, { url: 'https://example.com/form', steps: baseSteps });
  const done = await waitFor(() => f.store.get('task', task.id), row => row?.status === 'completed');
  const context = playwright2.contexts[0];
  assert.deepEqual(context.options.storageState, { cookies: [{ name: 'sid', value: 'secret-cookie-value', domain: 'example.com', path: '/' }], origins: [] });
  assert.deepEqual(playwright2.pages[0].clicks, ['#submit']);
  assert.equal(done.artifacts.interactive.text, '联系人表单');
  assert.equal(f.store.config('interactive-browser-session-v1:a-enc'), null, '任务完成后清理保存的会话');
});

test('没有加密会话时，重启后的待审批任务明确失败而不是假装恢复', async t => {
  const f = fixture(t);
  const task = f.executor.start(f.ticket, { id: 'a-expired' }, { url: 'https://example.com/form', steps: baseSteps });
  await waitFor(() => f.store.get('task', task.id), row => row?.status === 'awaiting_approval');
  f.executor.close();
  const playwright2 = fakePlaywright({ url: 'https://example.com/form', text: '联系人表单' });
  const executor2 = interactiveBrowserExecutor({ store: f.store, environment: { LAGENT_INTERACTIVE_BROWSER: '1' }, playwright: playwright2, allowPrivate: true, timeoutMs: 2000 });
  t.after(() => executor2.close());
  executor2.start(f.ticket, { id: 'a-expired' }, {});
  const failed = await waitFor(() => f.store.get('task', task.id), row => row?.status === 'failed');
  assert.match(failed.error, /会话已失效/);
  assert.equal(playwright2.pages.length, 0);
});
