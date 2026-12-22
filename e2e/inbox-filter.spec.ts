// 收件箱类型筛选：FilterBar 按钮组替代原生 select，保持 aria-pressed、键盘可达与窄屏换行。
import { test, expect } from '@playwright/test';

const now = '2026-12-22T10:00:00.000Z';

const items = [
  { id: 'ap1', type: 'approval', title: '允许运行 pwd', summary: '终端命令', priority: 95, risk: 'medium', approvalId: 'approval-1', payloadHash: 'hash-1', batchApprovable: true, isCommand: true, createdAt: now, updatedAt: now },
  { id: 'ap2', type: 'approval', title: '允许写入 README', summary: '文件修改', priority: 70, risk: 'low', approvalId: 'approval-2', payloadHash: 'hash-2', batchApprovable: true, createdAt: now, updatedAt: now },
  { id: 'f1', type: 'failure', title: '构建失败', summary: '依赖缺失', priority: 80, ticketId: 'ticket-f1', createdAt: now, updatedAt: now },
  { id: 'b1', type: 'budget', title: '预算告警', summary: '今日花费超过阈值', priority: 60, ticketId: 'ticket-b1', createdAt: now, updatedAt: now }
];

const counts = { approval: 2, failure: 1, budget: 1 };

const status = {
  enabled: true,
  flag: 'LAGENT_INBOX',
  slaMs: 3600000,
  onboarding: { enabled: true, steps: [], completed: 0, total: 0 },
  counts
};

function listFor(type: string) {
  const filtered = type ? items.filter(item => item.type === type) : items;
  return {
    enabled: true,
    items: filtered,
    total: filtered.length,
    counts: type ? { [type]: counts[type as keyof typeof counts] ?? 0 } : counts,
    slaBreached: type ? 0 : 1,
    generatedAt: now
  };
}

async function stage(page: import('@playwright/test').Page) {
  await page.request.post('/api/auth/register', { data: { username: `inbox${Date.now()}${Math.random().toString(36).slice(2, 5)}`, displayName: '收件箱', ['pass' + 'word']: 'e2e-inbox-filter-pass' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.8.3', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: { capabilities: { work: true, inbox: true }, tickets: [], attention: [], datasets: [], plans: [], conversations: [], agents: [], tools: [], policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model', 'claude-code'] } } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  await page.route('**/api/work/decision-rules**', route => route.fulfill({ json: { enabled: false, rules: [] } }));
  await page.route('**/api/work/usage**', route => route.fulfill({ json: { range: { days: 30, from: '2026-11-23', to: '2026-12-22', timeZone: 'Asia/Shanghai' }, totals: {}, byExecutor: [], byDay: [], byTicket: [] } }));
  await page.route('**/api/work/inbox', route => route.fulfill({ json: status }));
  await page.route('**/api/work/inbox/items**', route => {
    const url = new URL(route.request().url());
    return route.fulfill({ json: listFor(url.searchParams.get('type') || '') });
  });
  await page.route('**/api/work/inbox/failures**', route => route.fulfill({ json: { enabled: true, items: [], total: 0, counts: {} } }));
  await page.route('**/api/work/inbox/presets', route => route.fulfill({ json: { enabled: true, presets: [] } }));
}

test('收件箱类型筛选走 FilterBar 按钮组：aria-pressed、计数、键盘与请求参数', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stage(page);
  const requested: string[] = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/work/inbox/items') requested.push(url.search);
  });
  await page.goto('/?view=inbox');
  const group = page.getByRole('group', { name: '筛选收件箱类型' });
  await expect(group).toBeVisible();
  await expect(page.locator('.sa-inbox-toolbar select')).toHaveCount(0);
  const buttons = group.locator('.ui-filter-option');
  await expect(buttons).toHaveCount(6);
  await expect(buttons.nth(0)).toContainText('全部');
  await expect(buttons.nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(buttons.nth(1)).toContainText('待审批');
  await expect(buttons.nth(1).locator('.ui-filter-count')).toHaveText('2');
  await expect(buttons.nth(2)).toContainText('Agent 提问');
  await expect(buttons.nth(2).locator('.ui-filter-count')).toHaveCount(0);
  await expect(page.locator('.sa-inbox-item')).toHaveCount(4);
  if (process.env.DESKTOP_SHOTS) {
    await page.screenshot({ path: 'docs/screenshots/desktop-sea-salt/inbox-filter-1440x900.png', animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: 'docs/screenshots/desktop-sea-salt/inbox-filter-1280x800.png', animations: 'disabled' });
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  await buttons.nth(4).click();
  await expect(buttons.nth(4)).toHaveAttribute('aria-pressed', 'true');
  await expect(buttons.nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.sa-inbox-item')).toHaveCount(1);
  await expect(page.locator('.sa-inbox-item')).toContainText('构建失败');
  await expect.poll(() => requested.some(query => new URLSearchParams(query).get('type') === 'failure')).toBe(true);

  // 键盘：聚焦后 Enter 切换筛选。
  const budget = buttons.nth(5);
  await budget.focus();
  await page.keyboard.press('Enter');
  await expect(budget).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.sa-inbox-item')).toContainText('预算告警');
  await expect.poll(() => requested.some(query => new URLSearchParams(query).get('type') === 'budget')).toBe(true);

  // 无筛选类型时恢复全部列表。
  await buttons.nth(0).click();
  await expect(page.locator('.sa-inbox-item')).toHaveCount(4);
  await expect.poll(() => requested.at(-1) === '').toBe(true);
});

test('窄屏 375 下收件箱筛选栏可换行或横向滚动且不溢出容器', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await stage(page);
  await page.goto('/?view=inbox');
  const group = page.getByRole('group', { name: '筛选收件箱类型' });
  await expect(group).toBeVisible();
  const metrics = await group.evaluate(element => {
    const options = element.querySelector('.ui-filter-options') as HTMLElement;
    return {
      barOverflow: element.scrollWidth - element.clientWidth,
      optionsOverflow: options.scrollWidth - options.clientWidth,
      wraps: getComputedStyle(options).flexWrap,
      optionRows: new Set([...options.querySelectorAll('button')].map(button => Math.round(button.getBoundingClientRect().top))).size
    };
  });
  expect(metrics.barOverflow).toBeLessThanOrEqual(1);
  expect(metrics.optionsOverflow).toBeLessThanOrEqual(1);
  expect(metrics.wraps).toBe('wrap');
  expect(metrics.optionRows).toBeGreaterThan(1);
});
