import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createCloudApp } from '../server/cloud-app.js';

process.env.LAGENT_INBOX = '0';
process.env.LAGENT_MODEL_ACCESS = '0';
process.env.LAGENT_EXTERNAL_SESSIONS = '0';

const { chromium } = createRequire(import.meta.url)(process.argv[2] || 'playwright');
const directory = path.resolve('artifacts', `browser-check-${Date.now()}`);
await mkdir(directory, { recursive: true });
const app = createCloudApp({
  dataDir: path.join(directory, 'server-data'),
  distDir: path.resolve('dist'),
  production: false,
  authRateLimit: { maxIp: 1000 },
});
const server = await new Promise((resolve, reject) => {
  const value = app.listen(0, '127.0.0.1', () => resolve(value));
  value.once('error', reject);
});
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const errors = [];
const results = {};
try {
  const context = await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const registered = await context.request.post('/api/auth/register', {
    headers: { origin: base },
    data: { username: `browser_${Date.now().toString(36)}`, displayName: '浏览器验收', password: 'Passw0rd!browser-check' },
  });
  assert.equal(registered.status(), 201, await registered.text());
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));

  await page.goto('/');
  await page.locator('.sa-shell').waitFor();
  const nav = page.locator('.sa-sidebar nav[aria-label="主导航"] .sa-nav-item');
  await nav.first().waitFor();
  assert.deepEqual(await nav.allInnerTexts(), ['工作台', '需要你', '计划', '项目', 'Agents']);
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  await page.locator('.sa-composer textarea').waitFor();
  await page.screenshot({ path: path.join(directory, 'workbench-desktop.png'), animations: 'disabled' });

  const desktopPages = [
    ['/?view=plans', '计划'],
    ['/?view=runs', '运行'],
    ['/?view=reports', '产物'],
    ['/?view=agents', 'Agents'],
    ['/?view=routines', '定时任务'],
  ];
  results.desktopPages = [];
  for (const [url, label] of desktopPages) {
    await page.goto(url);
    await page.locator('.sa-shell').waitFor();
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `${url} 桌面不应横向溢出`);
    const heading = (await page.locator('h1, h2').first().innerText().catch(() => '')).trim();
    results.desktopPages.push({ url, heading });
    await page.screenshot({ path: path.join(directory, `desktop-${label}.png`), animations: 'disabled' });
  }

  await page.setViewportSize({ width: 390, height: 844 });
  results.mobilePages = [];
  for (const url of ['/', '/?view=plans', '/?view=runs', '/?view=reports', '/?view=agents']) {
    await page.goto(url);
    await page.locator('.sa-shell').waitFor();
    await page.waitForTimeout(300);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    assert.equal(overflow, false, `${url} 手机不应横向溢出`);
    results.mobilePages.push({ url, overflow });
  }
  await page.goto('/');
  await page.locator('.sa-shell').waitFor();
  await page.screenshot({ path: path.join(directory, 'workbench-mobile.png'), animations: 'disabled' });

  assert.deepEqual(errors, [], `页面不应有未捕获错误：${errors.join('; ')}`);
  results.passed = true;
  results.errors = errors;
  results.screenshots = 8;
  await writeFile(path.join(directory, 'result.json'), JSON.stringify({ directory, ...results }, null, 2));
  console.log(JSON.stringify({ directory, ...results }, null, 2));
  console.log('浏览器验收通过：登录、五入口导航、桌面与手机布局、主要页面与输入条。');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  app.locals.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
