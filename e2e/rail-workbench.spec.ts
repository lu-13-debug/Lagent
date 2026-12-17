import { test, expect, type Page } from '@playwright/test';

const created = '2026-11-05T03:00:00.000Z';
const ticket = {
  id: 't-1', title: '检查 GitHub 仓库状态', status: 'awaiting_review' as const, stage: 'awaiting_review',
  source: 'manual', executor: 'analysis', summary: '已完成初步检查，等待确认。', datasetId: 'd1',
  createdAt: created, updatedAt: '2026-11-05T03:01:00.000Z',
};
const bootstrap = {
  capabilities: { work: true },
  tickets: [ticket],
  attention: [{ ticketId: 't-1', title: ticket.title, question: '是否继续执行下一步？', options: [{ id: 'approve', label: '确认继续', action: 'approve' }], createdAt: created }],
  datasets: [{ id: 'd1', name: '演示数据', rowCount: 120, source: 'demo' }],
  agents: [
    { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: [] },
    { id: 'analysis', name: '分析执行器', kind: 'analysis', status: 'available', capabilities: ['data analysis', 'reports'] },
  ],
  tools: [],
  policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model', 'analysis'] },
  lagent: { ready: true, configured: true, available: true },
};

async function stage(page: Page) {
  await page.request.post('/api/auth/register', { data: { username: `rail${Date.now()}`, displayName: '右坞测试', password: 'Lagent-e2e-2026' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '1.4.9', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: bootstrap }));
  await page.route('**/api/work/conversations', route => route.fulfill({ json: { conversations: [] } }));
  await page.route('**/api/work/tickets/t-1', route => route.fulfill({ json: { ticket, assignments: [], reports: [], activity: [], artifacts: [] } }));
  await page.route('**/api/work/threads/t-1', route => route.fulfill({ json: { thread: { id: 't-1', timeline: [], inspector: { pendingApprovals: [] } } } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
}

const railWidth = async (page: Page) => {
  const box = await page.locator('.sa-workbench').boundingBox();
  return box?.width || 0;
};

async function dragRail(page: Page, deltaX: number) {
  const box = await page.locator('.sa-rail-resize').boundingBox();
  if (!box) throw new Error('右坞分隔条不可见');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaX, y, { steps: 10 });
  await page.mouse.up();
}

test('右坞工作台：三个 tab、宽度联动与按任务记忆', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await stage(page);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.goto('/?ticket=t-1');
  const rail = page.locator('.sa-workbench');
  await expect(rail).toBeVisible();

  // 五个 tab 按固定顺序出现。
  const tabs = rail.getByRole('tab');
  await expect(tabs).toHaveCount(5);
  await expect(tabs.nth(0)).toHaveAccessibleName(/需要你/);
  await expect(tabs.nth(1)).toHaveAccessibleName(/文件/);
  await expect(tabs.nth(2)).toHaveAccessibleName(/任务/);
  await expect(tabs.nth(3)).toHaveAccessibleName(/改动/);
  await expect(tabs.nth(4)).toHaveAccessibleName(/追问/);
  await expect(tabs.nth(0)).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.sa-workbench .sa-tab-count').first()).toHaveText('1');
  // 300px 下三个 tab 全部可见，tablist 不横向裁切。
  const railBox = await rail.boundingBox();
  for (const tab of await tabs.all()) {
    const box = await tab.boundingBox();
    expect(box!.width).toBeGreaterThan(20);
    expect(box!.x + box!.width).toBeLessThanOrEqual(railBox!.x + railBox!.width + 0.5);
  }
  expect(await rail.locator('.sa-rail-tabs').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

  // 切换 tab 只动右坞：主区文本与滚动位置保持不变。
  await expect(page.getByText('是否继续执行下一步？').first()).toBeVisible();
  await rail.getByRole('tab', { name: /^任务/ }).click();
  await expect(rail.getByRole('tab', { name: /^任务/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('是否继续执行下一步？').first()).toBeVisible();

  // 按任务记忆：切到任务，刷新后仍停在任务。
  await rail.getByRole('tab', { name: /^任务/ }).click();
  await expect(rail).toHaveCSS('width', '300px');
  await page.reload();
  await expect(rail.getByRole('tab', { name: /^任务/ })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => railWidth(page)).toBe(300);

  // 拖宽到 520，刷新后宽度还在。
  await dragRail(page, -220);
  await expect.poll(() => railWidth(page)).toBeGreaterThanOrEqual(515);
  await expect.poll(() => railWidth(page)).toBeLessThanOrEqual(525);
  await page.reload();
  await expect.poll(() => railWidth(page)).toBeGreaterThanOrEqual(515);

  // 双击复位到 300。
  await page.locator('.sa-rail-resize').dblclick();
  await expect.poll(() => railWidth(page)).toBe(300);

  // 边界：往右拖不窄于 300；往左拖不宽于 720，且对话区 ≥ 520。
  await dragRail(page, 900);
  await expect.poll(() => railWidth(page)).toBe(300);
  await dragRail(page, -1200);
  await expect.poll(() => railWidth(page)).toBe(720);
  const mainWidth = (await page.locator('.sa-main').boundingBox())?.width || 0;
  expect(mainWidth).toBeGreaterThanOrEqual(520);

  // C 模式（≤900）自动收起右坞，可从顶栏「切换会话页面」菜单重新打开成固定浮层；<768 全宽，全程无横向滚动。
  await page.setViewportSize({ width: 900, height: 960 });
  await expect(rail).toHaveCount(0);
  await page.locator('.sa-c-pages > summary').click();
  await page.getByRole('menuitem', { name: '工作台' }).click();
  await expect(rail).toHaveCSS('position', 'fixed');
  await expect.poll(() => railWidth(page)).toBe(420);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  expect(fits).toBe(true);

  await page.setViewportSize({ width: 700, height: 960 });
  await expect(rail).toHaveCount(0);
  await page.locator('.sa-c-pages > summary').click();
  await page.getByRole('menuitem', { name: '工作台' }).click();
  await expect.poll(() => railWidth(page)).toBeGreaterThanOrEqual(690);
  const fitsNarrow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  expect(fitsNarrow).toBe(true);

  expect(pageErrors).toEqual([]);
});

test('feature flag 关闭时回退到 1.4.9 的两 tab 右栏', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await stage(page);
  await page.goto('/?ticket=t-1&ui.railWorkbench=0');
  await expect(page.locator('.sa-workbench')).toHaveCount(0);
  await expect(page.locator('aside.sa-inspector')).toBeVisible();
  await expect(page.getByRole('tab', { name: /需要你/ })).toBeVisible();
  await expect(page.getByRole('tab', { name: /产物/ })).toBeVisible();
});

test('右坞基线截图（1440 / 1024 / 768）', async ({ page }, testInfo) => {
  await stage(page);
  await page.goto('/?ticket=t-1');
  await expect(page.locator('.sa-workbench')).toBeVisible();
  for (const width of [1440, 1024, 768]) {
    await page.setViewportSize({ width, height: 960 });
    await page.waitForTimeout(250);
    await page.screenshot({ path: testInfo.outputPath(`rail-baseline-${width}.png`) });
  }
});
