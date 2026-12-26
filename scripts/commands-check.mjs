import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createCloudApp } from '../server/cloud-app.js';

process.env.LAGENT_INBOX = '0';
process.env.LAGENT_MODEL_ACCESS = '0';
process.env.LAGENT_EXTERNAL_SESSIONS = '0';

const { chromium } = createRequire(import.meta.url)(process.argv[2] || 'playwright');
const directory = path.resolve('artifacts', `commands-check-${Date.now()}`);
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
try {
  const context = await browser.newContext({ baseURL: base, viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' });
  const registered = await context.request.post('/api/auth/register', {
    headers: { origin: base },
    data: { username: `commands_${Date.now().toString(36)}`, displayName: '命令验收', password: '{{SECRET_9f3kq2xz}}' },
  });
  assert.equal(registered.status(), 201, await registered.text());
  const paletteResponse = await context.request.get('/api/work/command-palette');
  assert.equal(paletteResponse.status(), 200);
  const palette = await paletteResponse.json();
  const builtin = palette.groups.find(group => group.id === 'builtin');
  assert.ok(builtin, '命令面板应包含内置命令组');
  assert.deepEqual(builtin.items.map(item => item.command), ['/new', '/stop', '/model', '/permission', '/compact', '/review']);

  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.locator('.sa-shell').waitFor();
  await page.getByRole('button', { name: '新对话', exact: true }).click();
  const input = page.locator('.sa-composer textarea');
  await input.waitFor();
  await input.focus();
  const menu = page.locator('#sa-slash-menu');

  await input.fill('/');
  await menu.waitFor();
  const labels = await menu.locator('.sa-slash-label').allInnerTexts();
  assert.ok(labels.includes('命令'), `应显示命令分组：${labels.join(',')}`);
  assert.ok(await menu.getByRole('option', { name: /新建任务/ }).count() === 1, '应显示 /new 选项');
  assert.ok(await menu.getByRole('option', { name: /停止本轮/ }).count() === 1, '应显示 /stop 选项');

  await input.fill('/rev');
  await menu.getByRole('option', { name: /查看本轮改动/ }).waitFor();
  assert.equal(await menu.getByRole('option').count(), 1, '/rev 只匹配查看本轮改动');
  await page.screenshot({ path: path.join(directory, 'slash-filter.png'), animations: 'disabled' });

  // 内置命令选中后直接执行并清空输入：/new 回到新任务；/compact 填入可编辑的压缩指令。
  await input.fill('/compact');
  await menu.getByRole('option', { name: /压缩上下文/ }).waitFor();
  await page.keyboard.press('Enter');
  await menu.waitFor({ state: 'detached' });
  const compact = await input.inputValue();
  assert.match(compact, /压缩成简短摘要/, '选中 /compact 应填入压缩指令');
  await input.fill('/new');
  await menu.getByRole('option', { name: /新建任务/ }).waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await input.inputValue(), '/new', 'Esc 只收起菜单，不丢失输入');
  await input.fill('');
  await input.fill('/new');
  await menu.getByRole('option', { name: /新建任务/ }).waitFor();
  await page.keyboard.press('Enter');
  await menu.waitFor({ state: 'detached' });
  assert.equal(await input.inputValue(), '', '/new 执行后应清空输入');

  await input.fill('/不存在');
  await menu.getByText(/没有匹配的命令/).waitFor();
  await input.fill('');
  assert.deepEqual(errors, []);
  const result = { directory, groups: palette.groups.map(group => ({ id: group.id, items: group.items.length })), builtin: builtin.items.length, compactFilled: compact.slice(0, 20), errors };
  await writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  console.log('命令验收通过：真实命令面板、分组、过滤、Esc 收起与内置命令执行。');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  app.locals.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
