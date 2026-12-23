import { test, expect, type Cookie, type Page } from '@playwright/test';

// 外壳用例共用同一个账号，避免整套 e2e 因反复注册触发同 IP 限流。
let cookies: Cookie[] = [];

test.beforeAll(async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL });
  await context.request.post('/api/auth/register', { data: { username: `shell${Date.now()}`, displayName: '外壳测试', password: 'test-password-123' } });
  cookies = (await context.storageState()).cookies;
  await context.close();
});

const emptyBootstrap = {
  capabilities: { work: true },
  tickets: [],
  attention: [],
  datasets: [],
  projects: [],
  agents: [{ id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: [] }],
  tools: [],
  policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model'] },
  lagent: { ready: true, configured: true, available: true },
};

const ticket = (index: number) => ({
  id: `t${index}`,
  title: `待确认任务 ${index}`,
  status: 'awaiting_review',
  stage: 'awaiting_review',
  source: 'manual',
  executor: 'model',
  summary: '等待确认。',
  createdAt: `2026-12-0${index}T03:00:00.000Z`,
  updatedAt: `2026-12-0${index}T03:01:00.000Z`,
});

const prepare = async (page: Page, bootstrap: Record<string, unknown> = emptyBootstrap) => {
  await page.context().addCookies(cookies);
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '1.5.0', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: bootstrap }));
  await page.route('**/api/work/projects', route => route.fulfill({ json: { projects: [] } }));
  await page.route('**/api/work/conversations', route => route.fulfill({ json: { conversations: [] } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  await page.route('**/api/work/reports?*', route => route.fulfill({ json: { group: 'conversation', total: 0, reportTotal: 0, cursor: null, items: [] } }));
  await page.route('**/api/work/usage**', route => route.fulfill({ json: { range: { days: 30, from: '2026-11-04', to: '2026-12-04', timeZone: 'Asia/Shanghai' }, totals: { calls: 0, tokensIn: 0, tokensOut: 0, totalTokens: 0, durationMs: 0, costEstimate: 0 }, byExecutor: [], byDay: [], byTicket: [] } }));
};

test('侧栏只保留五个一级入口，运行、Agent 会话与设置等收进左下角折叠菜单', async ({ page }) => {
  await prepare(page);
  await page.goto('/');

  const nav = page.locator('.sa-sidebar nav.sa-nav[aria-label="主导航"] .sa-nav-item');
  await expect(nav).toHaveCount(5);
  await expect(nav).toHaveText(['工作台', '需要你', '计划', '项目', 'Agents']);
  await expect(page.getByRole('button', { name: '更多', exact: true })).toHaveCount(0);
  // 宽屏导航必须是图标 + 文字，不能只剩纯图标轨。
  const workbenchLabel = nav.first().locator('span').first();
  await expect(workbenchLabel).toBeVisible();
  expect((await workbenchLabel.boundingBox())?.width || 0).toBeGreaterThan(20);
  await expect(page.getByRole('button', { name: '设置', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Agents', exact: true })).toBeVisible();

  const fold = page.locator('.sa-side-fold-toggle');
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  const workbench = await page.getByRole('button', { name: '工作台', exact: true }).boundingBox();
  const foldBox = await fold.boundingBox();
  expect(foldBox?.y || 0).toBeGreaterThan((workbench?.y || 0) + 120);

  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  const menu = page.getByRole('menu', { name: '更多入口' });
  await expect(menu.getByRole('menuitem')).toHaveText(['运行', 'Agent 会话', '模型接入', '运行诊断', '设置']);
  await menu.getByRole('menuitem', { name: '设置', exact: true }).click();
  await expect(page.locator('.sa-settings-page')).toBeVisible();
  await expect(page.getByRole('menu', { name: '更多入口' })).toHaveCount(0);
  await page.getByRole('button', { name: /展开更多入口/ }).click();
  await expect(page.getByRole('menuitem', { name: '设置', exact: true })).toHaveClass(/active/);
  await page.getByRole('button', { name: '关闭更多入口' }).click();
  await expect(page.getByRole('menu', { name: '更多入口' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Agents', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible();
});

test('旧地址落到对应页面，Agents 二级 tab 承载工具、技能与记忆', async ({ page }) => {
  await prepare(page);

  await page.goto('/?view=reports');
  await expect(page.getByRole('heading', { name: '产物', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: '产物', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: /更多入口/ }).click();
  await expect(page.getByRole('menuitem', { name: '运行', exact: true })).toHaveClass(/active/);

  await page.goto('/?view=memory');
  await expect(page.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: '记忆', exact: true })).toHaveAttribute('aria-selected', 'true');

  await page.goto('/?view=tools');
  await expect(page.getByRole('tab', { name: '工具', exact: true })).toHaveAttribute('aria-selected', 'true');

  await page.goto('/?view=routines');
  await expect(page.getByRole('heading', { name: '定时任务', exact: true, level: 1 })).toBeVisible();
  await expect(page.getByRole('tab', { name: '定时任务', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/view=runs/);
  await expect(page).toHaveURL(/tab=routines/);

  await page.goto('/?view=plans');
  await expect(page.getByRole('heading', { name: '计划', exact: true, level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: '计划', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('Ctrl+K 仍能搜到不再占一级的能力页', async ({ page }) => {
  await prepare(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: '工作台', exact: true })).toBeVisible();

  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: '命令面板' });
  await expect(palette).toBeVisible();
  await palette.getByLabel('命令面板搜索').fill('技能');
  await palette.getByRole('option', { name: /技能与插件/ }).click();

  await expect(page.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: '技能', exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('?ui.shellV2=0 回退到旧导航，页面仍可用', async ({ page }) => {
  await prepare(page);
  await page.goto('/?ui.shellV2=0');

  const nav = page.locator('.sa-edge nav.sa-nav .sa-nav-item');
  await expect(nav).toHaveText(['指挥台', '需要你', '项目', 'Agent 会话', '运行', '定时任务', '设置', '更多']);
  await expect(page.getByRole('button', { name: '工作台', exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: '更多', exact: true }).click();
  await page.getByRole('menuitem', { name: '团队', exact: true }).click();
  await expect(page.getByRole('heading', { name: '团队', exact: true })).toBeVisible();

  await page.goto('/?ui.shellV2=0&view=reports');
  await expect(page.getByRole('heading', { name: '运行与报告', exact: true })).toBeVisible();
});

test('390px 左栏收成 56px 图标轨，页面不横向滚动', async ({ page }) => {
  await prepare(page);
  await page.setViewportSize({ width: 390, height: 844 });

  for (const url of ['/', '/?view=plans', '/?view=runs', '/?view=reports', '/?view=agents']) {
    await page.goto(url);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }

  await page.goto('/');
  await expect(page.locator('.sa-sidebar')).toHaveCSS('width', '56px');
  await expect(page.getByRole('button', { name: '打开导航' })).toHaveCount(0);
  for (const name of ['工作台', '计划', 'Agents']) {
    await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: '设置', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /更多入口/ }).click();
  await expect(page.getByRole('menuitem', { name: '运行', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Agent 会话', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '模型接入', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '运行诊断', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '设置', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('首页模板只填充输入；需要你最多 2 条，最近任务最多 5 条', async ({ page }) => {
  const tickets = [1, 2, 3, 4, 5, 6].map(ticket);
  const attention = tickets.slice(0, 3).map(item => ({ ticketId: item.id, title: item.title, question: '是否继续？', options: [{ id: 'approve', label: '确认继续', action: 'approve' }], createdAt: item.createdAt }));
  await prepare(page, { ...emptyBootstrap, tickets, attention });

  let commands = 0;
  await page.route('**/api/work/command', route => { commands += 1; return route.fulfill({ json: { ticket: tickets[0] } }); });

  await page.goto('/');
  await page.getByRole('button', { name: '新对话' }).click();
  await expect(page.locator('.sa-landing-v2 .ui-page-header')).toHaveCount(0);
  await expect(page.locator('.sa-landing-v2 .ui-stat-strip')).toBeVisible();
  await expect(page.locator('.sa-topbar-title')).toHaveText('工作台');
  await expect(page.locator('.sa-landing-needs .sa-bcard')).toHaveCount(2);
  await expect(page.locator('.sa-landing-recent .sa-recent-item')).toHaveCount(5);

  await page.locator('.sa-landing-templates').getByRole('button', { name: /修 Bug/ }).click();
  await expect(page.locator('.sa-composer textarea')).toHaveValue('帮我定位并修复这个 Bug：');
  expect(commands).toBe(0);
});

test('没有需要你与最近任务时，首页整块隐藏', async ({ page }) => {
  await prepare(page);
  await page.goto('/');

  await expect(page.locator('.sa-landing-needs')).toHaveCount(0);
  await expect(page.locator('.sa-landing-recent')).toHaveCount(0);
  await expect(page.getByText('没有需要你确认的事。')).toHaveCount(0);
});
