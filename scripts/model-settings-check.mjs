import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createCloudApp } from '../server/cloud-app.js';

process.env.LAGENT_INBOX = '0';
process.env.LAGENT_MODEL_ACCESS = '0';
process.env.LAGENT_EXTERNAL_SESSIONS = '0';

const { chromium } = createRequire(import.meta.url)(process.argv[2] || 'playwright');
const directory = path.resolve('artifacts', `model-settings-${Date.now()}`);
await mkdir(directory, { recursive: true });
const calls = [];
const app = createCloudApp({
  dataDir: path.join(directory, 'server-data'),
  distDir: path.resolve('dist'),
  production: false,
  authRateLimit: { maxIp: 1000 },
  credentialMasterKey: Buffer.alloc(32, 4).toString('base64'),
  modelHosts: ['model.example.test'],
  fetchImpl: async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    if ((init.method || 'GET') === 'GET') return Response.json({ data: [{ id: 'qa-model-a', name: '验收模型 A' }, { id: 'qa-model-b', name: '验收模型 B' }] });
    return Response.json({ choices: [{ message: { content: 'OK' } }] });
  },
});
const server = await new Promise((resolve, reject) => {
  const value = app.listen(0, '127.0.0.1', () => resolve(value));
  value.once('error', reject);
});
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const context = await browser.newContext({ baseURL: base, viewport: { width: 1440, height: 960 }, reducedMotion: 'reduce' });
  const registered = await context.request.post('/api/auth/register', {
    headers: { origin: base },
    data: { username: `model_${Date.now().toString(36)}`, displayName: '模型验收', password: '{{SECRET_m4p7x2wd}}' },
  });
  assert.equal(registered.status(), 201, await registered.text());
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.locator('.sa-shell').waitFor();
  await page.locator('.sa-side-fold-toggle').click();
  await page.getByRole('menu', { name: '更多入口' }).getByRole('menuitem', { name: '设置', exact: true }).click();
  await page.locator('.sa-settings-page').waitFor();
  await page.getByRole('button', { name: '模型与 API', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '模型设置' });
  await dialog.waitFor();
  const hub = dialog.getByRole('region', { name: '模型中心与工作流' });
  await hub.waitFor();
  const nav = hub.getByRole('navigation', { name: '模型中心分区' });
  assert.deepEqual(await nav.getByRole('button').allInnerTexts(), ['规划设置', '凭据库', '模型配置', 'Key 池', 'Skill 与插件']);
  assert.ok(await hub.getByLabel('工作流默认模型').count() === 1, '规划设置应显示默认模型选择');

  await nav.getByRole('button', { name: '凭据库' }).click();
  await hub.getByRole('button', { name: '新增凭据' }).click();
  await hub.getByLabel('凭据名称').fill('验收凭据');
  await hub.getByLabel('供应商名称').fill('验收供应商');
  await hub.getByLabel('API 基础地址').fill('https://model.example.test/v1');
  await hub.getByLabel('API Key').fill('{{SECRET_k8s2n6qf}}');
  await hub.getByRole('button', { name: '保存凭据' }).click();
  const card = hub.locator('.hub-card', { hasText: '验收凭据' });
  await card.waitFor();
  assert.match(await card.innerText(), /验收供应商/);
  assert.match(await card.innerText(), /已保存/, '凭据保存后应显示已加密保存状态');
  const catalog = hub.getByRole('status').filter({ hasText: '检测到 2 个模型' });
  await catalog.waitFor();
  assert.match(await catalog.innerText(), /qa-model-a/);
  assert.match(await catalog.innerText(), /qa-model-b/);
  assert.ok(calls.some(call => call.url.includes('model.example.test') && call.method === 'GET'), '应真实请求模型列表接口');
  await page.screenshot({ path: path.join(directory, 'model-settings.png'), animations: 'disabled' });

  await dialog.getByRole('button', { name: '关闭' }).first().click().catch(async () => { await page.keyboard.press('Escape'); });
  assert.deepEqual(errors, []);
  const result = { directory, sections: 5, credential: '验收凭据', detected: ['qa-model-a', 'qa-model-b'], modelListCalls: calls.length, errors };
  await writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  console.log('模型设置验收通过：模型中心分区、凭据加密保存与自动检测模型。');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  app.locals.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
