import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { createCloudApp } from '../server/cloud-app.js';

process.env.LAGENT_INBOX = '0';
process.env.LAGENT_MODEL_ACCESS = '0';
process.env.LAGENT_EXTERNAL_SESSIONS = '0';

const { chromium } = createRequire(import.meta.url)(process.argv[2] || 'playwright');
const directory = path.resolve('artifacts', `appearance-check-${Date.now()}`);
await mkdir(directory, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const servers = [];
const results = [];
try {
  for (const cloud of [false, true]) {
    const app = (cloud ? createCloudApp : createApp)({
      dataDir: path.join(directory, cloud ? 'cloud' : 'local'),
      distDir: path.resolve('dist'),
      production: false,
      authRateLimit: { maxIp: 1000 },
    });
    const server = await new Promise((resolve, reject) => {
      const value = app.listen(0, '127.0.0.1', () => resolve(value));
      value.once('error', reject);
    });
    servers.push({ app, server });
    const base = `http://127.0.0.1:${server.address().port}`;
    const context = await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 900 }, colorScheme: 'light', reducedMotion: 'reduce' });
    try {
      if (cloud) {
        const registered = await context.request.post('/api/auth/register', {
          headers: { origin: base },
          data: { username: `appearance_${Date.now().toString(36)}`, displayName: '外观验收', password: '{{SECRET_w8r2k5sh}}' },
        });
        assert.equal(registered.status(), 201, await registered.text());
      }
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const openDisplay = async () => {
        if (await page.getByRole('menu', { name: '更多入口' }).count() === 0) await page.locator('.sa-side-fold-toggle').click();
        await page.getByRole('menu', { name: '更多入口' }).getByRole('menuitem', { name: '设置', exact: true }).click();
        await page.locator('.sa-settings-page').waitFor();
        await page.getByRole('button', { name: '显示设置', exact: true }).click();
        const modal = page.getByRole('dialog', { name: '显示设置' });
        await modal.waitFor();
        return modal;
      };

      await page.goto('/');
      await page.locator('.sa-shell').waitFor();
      let modal = await openDisplay();
      const themes = [
        ['夜间', 'dark'],
        ['白天', 'light'],
        ['跟随系统', 'light'],
        ['白天', 'light'],
      ];
      for (const [label, expected] of themes) {
        await modal.getByRole('button', { name: label, exact: true }).click();
        assert.equal(await page.locator('html').getAttribute('data-theme'), expected, `${label} 应解析为 ${expected}`);
        const pressed = await modal.getByRole('button', { name: label, exact: true }).getAttribute('aria-pressed');
        assert.equal(pressed, 'true');
      }
      await modal.getByRole('button', { name: '关闭', exact: true }).click();
      await modal.waitFor({ state: 'hidden' });
      await page.reload();
      await page.locator('.sa-shell').waitFor();
      assert.equal(await page.locator('html').getAttribute('data-theme'), 'light', '主题应跨刷新保留');

      modal = await openDisplay();
      const railButton = modal.getByRole('button', { name: /折叠侧栏|展开侧栏/ });
      const before = await railButton.getAttribute('aria-pressed');
      await railButton.click();
      const after = await railButton.getAttribute('aria-pressed');
      assert.notEqual(after, before, '侧栏折叠按钮应切换状态');
      assert.match(await railButton.innerText(), after === 'true' ? /展开侧栏/ : /折叠侧栏/);
      await modal.getByRole('button', { name: '关闭', exact: true }).click();
      await page.screenshot({ path: path.join(directory, `${cloud ? 'cloud' : 'local'}-appearance.png`), animations: 'disabled' });
      assert.deepEqual(errors, []);
      results.push({ runtime: cloud ? 'cloud' : 'local', theme: 'light', persisted: true, railCollapsed: after === 'true', errors });
    } finally {
      await context.close();
    }
  }
  await writeFile(path.join(directory, 'result.json'), JSON.stringify({ directory, results }, null, 2));
  console.log(JSON.stringify({ directory, results }, null, 2));
  console.log('外观验收通过：主题切换、跟随系统、刷新保留与侧栏折叠。');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  for (const { app, server } of servers) {
    app.locals.close();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
