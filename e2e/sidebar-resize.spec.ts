import { test, expect, type Page } from '@playwright/test';

// 新用户的空指挥台：停在首页也能看到左栏把手。
async function stage(page: Page) {
  await page.request.post('/api/auth/register', { data: { username: `sb${Date.now()}`, displayName: '侧栏测试', password: '{{SECRET_9hj3m2kw}}' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '1.4.9', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: { capabilities: { work: true }, tickets: [], attention: [], datasets: [], agents: [], tools: [], policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: [] }, lagent: { ready: true, configured: true, available: true } } }));
  await page.route('**/api/work/conversations', route => route.fulfill({ json: { conversations: [] } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
}

const sidebarWidth = async (page: Page) => (await page.locator('.sa-sidebar').boundingBox())?.width || 0;
const handle = (page: Page) => page.locator('.sa-side-resize');

async function dragSidebar(page: Page, deltaX: number) {
  const box = await handle(page).boundingBox();
  if (!box) throw new Error('左栏分隔条不可见');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaX, y, { steps: 10 });
  await page.mouse.up();
}

test('左栏可拖宽：刷新保留、折叠 56px、上限不挤主区', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stage(page);
  await page.goto('/');
  await expect(page.locator('.sa-shell')).toBeVisible();

  await expect(handle(page)).toBeVisible();
  await expect(handle(page)).toHaveAttribute('aria-valuenow', '224');
  await expect(handle(page)).toHaveAttribute('aria-valuemin', '200');
  await expect(handle(page)).toHaveAttribute('aria-valuemax', '360');
  await expect.poll(() => sidebarWidth(page)).toBe(224);

  // 拖动变宽，刷新后保留。
  await dragSidebar(page, 100);
  await expect.poll(() => sidebarWidth(page)).toBeGreaterThanOrEqual(320);
  await expect.poll(() => sidebarWidth(page)).toBeLessThanOrEqual(328);
  await page.reload();
  await expect.poll(() => sidebarWidth(page)).toBeGreaterThanOrEqual(320);

  // 键盘：Home/End 到两端，每次 ±8px。
  await handle(page).focus();
  await page.keyboard.press('End');
  await expect.poll(() => sidebarWidth(page)).toBe(360);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => sidebarWidth(page)).toBe(352);
  await page.keyboard.press('Home');
  await expect.poll(() => sidebarWidth(page)).toBe(200);

  // 拖到很远也不会超过 360，主区保持 ≥520。
  await dragSidebar(page, 800);
  await expect.poll(() => sidebarWidth(page)).toBe(360);
  const main = (await page.locator('.sa-main').boundingBox())?.width || 0;
  expect(main).toBeGreaterThanOrEqual(520);

  // 折叠后内联宽度不能盖掉 56px；展开恢复到折叠前的宽度。
  await page.locator('.sa-panel-collapse').click();
  await expect.poll(() => sidebarWidth(page)).toBe(56);
  await expect(handle(page)).toBeHidden();
  await page.locator('.sa-rail-toggle').click();
  await expect.poll(() => sidebarWidth(page)).toBe(360);

  // 1024 宽时上限仍是 360，主区不被压塌，也没有横向滚动。
  await page.setViewportSize({ width: 1024, height: 900 });
  await expect.poll(() => sidebarWidth(page)).toBe(360);
  const narrowMain = (await page.locator('.sa-main').boundingBox())?.width || 0;
  expect(narrowMain).toBeGreaterThanOrEqual(520);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  expect(fits).toBe(true);
});

test('最近对话：点开不重排，只有会话更新后才置顶', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stage(page);
  const at = '2026-11-05T03:00:00.000Z';
  const summary = (id: string, title: string, updatedAt = at) => ({
    id, title, goal: title, host: 'lagent', projectId: null, participants: ['model'],
    ticketIds: [], turnCount: 1, lastPrompt: title, lastMode: 'auto', status: 'waiting', createdAt: at, updatedAt,
  });
  const conversations = [
    summary('c1', '第一条', '2026-11-05T04:00:00.000Z'),
    summary('c2', '第二条', '2026-11-05T03:30:00.000Z'),
    summary('c3', '第三条', '2026-11-05T03:20:00.000Z'),
    summary('c4', '第四条', '2026-11-05T03:10:00.000Z'),
  ];
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: {
    capabilities: { work: true }, tickets: [], attention: [], datasets: [], agents: [], tools: [],
    policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: [] },
    lagent: { ready: true, configured: true, available: true }, conversations,
  } }));
  await page.route('**/api/work/conversations**', route => {
    const path = new URL(route.request().url()).pathname;
    const id = path.split('/').filter(Boolean).at(-1) || '';
    if (!conversations.some(item => item.id === id)) return route.fulfill({ json: { conversations } });
    return route.fulfill({ json: { conversation: { ...conversations.find(item => item.id === id), turns: [] }, tickets: [] } });
  });

  await page.goto('/');
  const rows = page.locator('.sa-conv-section .sa-conv-title');
  await expect(rows).toHaveCount(4);
  const order = async () => rows.allTextContents();
  expect(await order()).toEqual(['第一条', '第二条', '第三条', '第四条']);

  // 点开第三条：内容换了，顺序不动；它不会把第一条顶下去。
  await page.locator('.sa-conv-section .sa-conv', { hasText: '第三条' }).click();
  await expect(page.locator('.sa-topbar')).toContainText('第三条');
  await page.waitForTimeout(800);
  expect(await order()).toEqual(['第一条', '第二条', '第三条', '第四条']);
});
