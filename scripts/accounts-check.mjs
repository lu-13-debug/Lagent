import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createCloudApp } from '../server/cloud-app.js';

process.env.LAGENT_INBOX = '0';
process.env.LAGENT_MODEL_ACCESS = '0';
process.env.LAGENT_EXTERNAL_SESSIONS = '0';

const { chromium } = createRequire(import.meta.url)(process.argv[2] || 'playwright');
const directory = path.resolve('artifacts', `accounts-check-${Date.now()}`);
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
const suffix = Date.now().toString(36);
const alice = { username: `qa_a_${suffix}`, displayName: '验收运营A', password: 'QA-Passphrase-2026' };
const bob = { username: `qa_b_${suffix}`, displayName: '验收运营B', password: 'QA-Passphrase-2026' };
try {
  const context = await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));

  const register = async user => {
    const create = page.getByRole('button', { name: '创建账号', exact: true });
    await create.waitFor();
    await create.click();
    await page.getByLabel('显示名称', { exact: true }).waitFor();
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('显示名称', { exact: true }).fill(user.displayName);
    await page.getByLabel('密码', { exact: true }).fill(user.password);
    await page.getByLabel('确认密码', { exact: true }).fill(user.password);
    await page.getByRole('button', { name: '注册并进入工作台', exact: true }).click();
    await page.locator('.sa-shell').waitFor();
    await page.getByText('工作台', { exact: true }).first().waitFor();
  };
  const login = async user => {
    const submit = page.getByRole('button', { name: '登录工作台', exact: true });
    if (await submit.count() === 0) await page.getByRole('button', { name: '登录', exact: true }).click();
    await submit.waitFor();
    await page.getByLabel('用户名', { exact: true }).fill(user.username);
    await page.getByLabel('密码', { exact: true }).fill(user.password);
    await submit.click();
    await page.locator('.sa-shell').waitFor();
    await page.getByText('工作台', { exact: true }).first().waitFor();
  };
  const openAccountModal = async () => {
    if (await page.getByRole('menu', { name: '更多入口' }).count() === 0) await page.locator('.sa-side-fold-toggle').click();
    await page.getByRole('menu', { name: '更多入口' }).getByRole('menuitem', { name: '设置', exact: true }).click();
    await page.locator('.sa-settings-page').waitFor();
    const toggle = page.locator('.sa-settings-advanced-toggle');
    if ((await toggle.innerText()).includes('显示高级设置')) await toggle.click();
    await page.locator('.sa-settings-nav').getByRole('button', { name: '账号与安全', exact: true }).click();
    await page.locator('.sa-settings-panel').getByRole('button', { name: '账号与安全', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '账号与安全' });
    await modal.waitFor();
    return modal;
  };

  await page.goto('/');
  await register(alice);
  await page.getByText(alice.displayName, { exact: true }).first().waitFor();
  let modal = await openAccountModal();
  assert.match(await modal.innerText(), new RegExp(`@${alice.username}`), '账号弹窗应显示当前账号');
  await page.screenshot({ path: path.join(directory, 'account-modal.png'), animations: 'disabled' });

  await modal.getByRole('button', { name: '切换账号', exact: true }).click();
  await page.getByRole('button', { name: '登录工作台', exact: true }).waitFor();
  assert.ok((await page.locator('body').innerText()).includes('已退出当前账号'), '切换账号应回到登录页并提示');
  await register(bob);
  await page.getByText(bob.displayName, { exact: true }).first().waitFor();
  assert.equal(await page.getByText(alice.displayName, { exact: true }).count(), 0, '切换后不应残留上一个账号身份');

  modal = await openAccountModal();
  await modal.getByRole('button', { name: '退出登录', exact: true }).click();
  await page.getByRole('button', { name: '登录工作台', exact: true }).waitFor();
  await login(alice);
  await page.getByText(alice.displayName, { exact: true }).first().waitFor();
  modal = await openAccountModal();
  assert.match(await modal.innerText(), new RegExp(`@${alice.username}`), '重新登录应回到账号 A');

  assert.deepEqual(errors, []);
  const result = { directory, registered: [alice.username, bob.username], switched: true, loggedOut: true, loggedBackIn: alice.username, errors };
  await writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  console.log('账号验收通过：创建账号、切换账号、退出登录与重新登录。');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  app.locals.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
