import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { root, desktopEnvironment, startCloudFixture } from './desktop-cloud-harness.mjs';

process.env.LAGENT_INBOX = '0';
process.env.LAGENT_MODEL_ACCESS = '0';
process.env.LAGENT_EXTERNAL_SESSIONS = '0';

const require = createRequire(import.meta.url);
const { _electron } = require(process.argv[2] || 'playwright');
const executablePath = path.resolve(process.argv[3] || path.join(root, 'release/win-unpacked/Lagent.exe'));
const packageVersion = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
const directory = path.join(root, 'artifacts', `desktop-check-cloud-${Date.now()}`);
const clientDirectory = path.join(directory, 'client');
await mkdir(clientDirectory, { recursive: true });
const fixture = await startCloudFixture(directory);
let app;
const pageErrors = [];
try {
  app = await _electron.launch({ executablePath, args: [`--lagent-user-data=${clientDirectory}`], env: desktopEnvironment(fixture.origin), timeout: 30000 });
  const page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => pageErrors.push(String(error)));
  const username = `desktop_qa_${Date.now().toString(36)}`;
  const displayName = '桌面云端验收';
  await page.getByRole('button', { name: '创建账号', exact: true }).click();
  await page.getByLabel('显示名称', { exact: true }).waitFor();
  await page.getByLabel('用户名', { exact: true }).fill(username);
  await page.getByLabel('显示名称', { exact: true }).fill(displayName);
  await page.getByLabel('密码', { exact: true }).fill('Desktop-Cloud-2026!');
  await page.getByLabel('确认密码', { exact: true }).fill('Desktop-Cloud-2026!');
  await page.getByRole('button', { name: '注册并进入工作台', exact: true }).click();
  await page.locator('.sa-shell').waitFor();
  await page.getByText(displayName, { exact: true }).first().waitFor();
  await page.getByText('工作台', { exact: true }).first().waitFor();

  const runtime = await page.evaluate(async () => (await fetch('/api/runtime')).json());
  assert.equal(runtime.mode, 'cloud');
  assert.equal(runtime.serviceName, 'Lagent');
  assert.equal(runtime.version, packageVersion, '云端运行时版本应与客户端版本一致');
  const nav = page.locator('.sa-sidebar nav[aria-label="主导航"] .sa-nav-item');
  assert.deepEqual(await nav.allInnerTexts(), ['工作台', '需要你', '计划', '项目', 'Agents']);

  await page.locator('.sa-side-fold-toggle').click();
  await page.getByRole('menu', { name: '更多入口' }).getByRole('menuitem', { name: '设置', exact: true }).click();
  await page.locator('.sa-settings-page').waitFor();
  await page.getByRole('button', { name: '显示设置', exact: true }).click();
  const display = page.getByRole('dialog', { name: '显示设置' });
  await display.waitFor();
  await display.getByRole('button', { name: '夜间', exact: true }).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await display.getByRole('button', { name: '白天', exact: true }).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await display.getByRole('button', { name: '关闭', exact: true }).click();
  await display.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '模型与 API', exact: true }).click();
  const modelDialog = page.getByRole('dialog', { name: '模型设置' });
  await modelDialog.waitFor();
  await modelDialog.getByRole('region', { name: '模型中心与工作流' }).waitFor();
  await page.screenshot({ path: path.join(directory, 'workbench.png'), timeout: 5000 }).catch(() => {});

  const userAgent = await page.evaluate(() => navigator.userAgent);
  assert.match(userAgent, new RegExp(`Lagent/${packageVersion.replaceAll('.', '\\.')}`), 'User-Agent 应包含客户端版本');
  assert.deepEqual(pageErrors, [], `页面不应有未捕获错误：${pageErrors.join('; ')}`);
  const result = {
    ok: true,
    executablePath,
    username,
    displayName,
    appVersion: runtime.version,
    mode: runtime.mode,
    version: runtime.version,
    nav: ['工作台', '需要你', '计划', '项目', 'Agents'],
    themeSwitched: true,
    modelSettingsOpened: true,
    userAgent,
    pageErrors,
    directory,
  };
  await writeFile(path.join(directory, 'result.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  console.log('桌面端完整流程通过：真实账号注册、进入工作台、显示设置与模型设置。');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app) await app.close().catch(() => {});
  await fixture.close();
}
