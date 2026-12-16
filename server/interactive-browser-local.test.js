import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { Store } from './store.js';
import { interactiveBrowserExecutor } from './work/executors/interactive-browser.js';
import { startFixtureSite } from '../scripts/browser-site-fixture.mjs';
import { createTempDir, removeTempDir } from './test-temp.js';

const SCRIPTS = path.resolve(import.meta.dirname, '..', 'examples', 'interactive-browser');
const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
].filter(Boolean);

async function waitFor(read, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (predicate(value)) return value;
    if (Date.now() > deadline) throw new Error(`等待超时：${JSON.stringify(value)}`);
    await new Promise(resolve => setTimeout(resolve, 30));
  }
}

const loadScript = (name, base) => {
  const raw = fs.readFileSync(path.join(SCRIPTS, `${name}.json`), 'utf8').replaceAll('{BASE}', base);
  return JSON.parse(raw);
};

test('本地测试站点：搜索 / 表单 / 分页 / 提取截图脚本用真实浏览器跑通，提交前停下等审批', async t => {
  const executablePath = CHROME_CANDIDATES.find(candidate => fs.existsSync(candidate));
  if (!executablePath) {
    t.skip('未找到系统 Chrome/Chromium，跳过本地站点真实浏览器联调');
    return;
  }
  const site = await startFixtureSite();
  const dir = createTempDir('lagent-interactive-local-');
  const store = new Store(dir);
  store.put('project-chat', { id: 'pc1', projectId: 'p1' });
  store.put('project-browser', { id: 'p1', enabled: true, domains: ['127.0.0.1'] });
  const library = { chromium: { launch: options => chromium.launch({ ...options, executablePath }) } };
  const executor = interactiveBrowserExecutor({ store, environment: { LAGENT_INTERACTIVE_BROWSER: '1' }, playwright: library, allowPrivate: true, timeoutMs: 15000 });
  const ticket = { id: 't1', command: '本地站点联调', projectChatId: 'pc1' };
  t.after(async () => { executor.close(); store.close(); removeTempDir(dir); await site.close(); });

  // 1. 搜索：提交前不应请求结果页。
  const search = loadScript('search', site.url);
  const searchTask = executor.start(ticket, { id: 'search-task' }, { url: search.url, steps: search.steps });
  const searchPaused = await waitFor(() => store.get('task', searchTask.id), row => row?.status === 'awaiting_approval');
  assert.equal(searchPaused.artifacts.interactive.pending.selector, '#search-btn');
  assert.equal(site.requests.some(item => item.path.startsWith('/results')), false, '未批准前不能产生搜索结果请求');
  executor.start(ticket, { id: 'search-task' }, {});
  const searchDone = await waitFor(() => store.get('task', searchTask.id), row => row?.status === 'completed');
  assert.match(searchDone.artifacts.interactive.text, /结果：lagent/);
  assert.match(searchDone.artifacts.interactive.url, /\/results\?q=lagent/);

  // 2. 表单：未批准前没有 POST /submitted；批准后两字段一起提交。
  const form = loadScript('form', site.url);
  const formTask = executor.start(ticket, { id: 'form-task' }, { url: form.url, steps: form.steps });
  await waitFor(() => store.get('task', formTask.id), row => row?.status === 'awaiting_approval');
  assert.equal(site.requests.some(item => item.path === '/submitted'), false, '未批准前表单不能提交');
  executor.start(ticket, { id: 'form-task' }, {});
  const formDone = await waitFor(() => store.get('task', formTask.id), row => row?.status === 'completed');
  assert.match(formDone.artifacts.interactive.text, /提交成功：张三/);
  const submitted = site.requests.find(item => item.path === '/submitted');
  assert.equal(submitted.method, 'POST');
  assert.match(submitted.body, /name=/);

  // 3. 分页：连续点击下一页，最终读到第三页内容。
  const paginate = loadScript('paginate', site.url);
  const pageTask = executor.start(ticket, { id: 'page-task' }, { url: paginate.url, steps: paginate.steps });
  const pageDone = await waitFor(() => store.get('task', pageTask.id), row => row?.status === 'completed');
  assert.match(pageDone.artifacts.interactive.text, /PAGE-3-END/);
  assert.match(pageDone.artifacts.interactive.url, /page=3/);
  assert.equal(site.requests.filter(item => item.path === '/list?page=2').length, 1);
  assert.equal(site.requests.filter(item => item.path === '/list?page=3').length, 1);

  // 4. 提取与截图：只读提取元素文本，截图写到产物目录且不记录绝对路径。
  const capture = loadScript('extract-screenshot', site.url);
  const captureTask = executor.start(ticket, { id: 'capture-task' }, { url: capture.url, steps: capture.steps });
  const captureDone = await waitFor(() => store.get('task', captureTask.id), row => row?.status === 'completed');
  assert.deepEqual(captureDone.artifacts.interactive.extracts, [
    { index: 0, name: '第一项', selector: '#item-1', text: 'ITEM-1' }
  ]);
  const shot = captureDone.artifacts.interactive.screenshots[0];
  assert.equal(shot.path, `interactive-artifacts/capture-task/list-page-1.png`);
  assert.ok(shot.bytes > 0);
  const stored = path.join(dir, '.lagent', 'artifacts', 'interactive', 'capture-task', 'list-page-1.png');
  assert.ok(fs.existsSync(stored), '截图应落在工单产物目录');
  assert.deepEqual([...fs.readFileSync(stored).subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(JSON.stringify(captureDone).includes(dir), false, '任务结果不记录本机绝对路径');
});
