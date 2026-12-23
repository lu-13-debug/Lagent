// 桌面布局与截图基线：默认写入 Playwright 测试产物；DESKTOP_SHOTS=1 时更新 docs/screenshots/desktop-sea-salt/ 下的基线截图。
import { test, expect, type Page } from '@playwright/test';

const now = new Date().toISOString();
const ticket = (id: string, title: string, status: string, updatedAt = now) => ({
  id, title, status, stage: status, source: 'manual', executor: 'codex', summary: '示例摘要。', createdAt: now, updatedAt,
});
const tickets = [
  ticket('t-attn-1', '确认发布范围', 'awaiting_review'),
  ticket('t-attn-2', '批准写入工作区外的笔记', 'awaiting_review'),
  ticket('t-run-1', '整理发布说明', 'working'),
  ticket('t-done-1', '修复登录页样式', 'completed'),
];
const attention = tickets.slice(0, 2).map(item => ({
  ticketId: item.id, title: item.title, question: `是否继续：${item.title}？`,
  options: [{ id: 'approve', label: '确认继续', action: 'approve' }], createdAt: now,
}));
const planSummary = { id: 'plan-1', goal: '发布 2.8.4', status: 'active', currentStep: 0, totalSteps: 2, updatedAt: now };
const detailPlan = {
  id: 'plan-1', goal: '发布 2.8.4', status: 'active', autoRun: false, projectId: null, currentStep: 1, totalSteps: 2,
  steps: [
    { index: 0, ticketId: 't-done-1', executorId: 'codex', title: '检查 CI 与变更', status: 'completed', dependsOn: [], verify: { command: 'npm test' }, acceptance: { status: 'passed', exitCode: 0, output: 'ok' }, contract: { deliverables: ['dist/app.js'] } },
    { index: 1, ticketId: 't-run-1', executorId: 'codex', title: '整理并发布说明', status: 'working', dependsOn: [0] }
  ],
  createdAt: now, updatedAt: now,
};
const conversation = {
  id: 'conv-1', title: '发布前检查', goal: '发布前检查', host: 'lagent', projectId: null, participants: ['codex'],
  ticketIds: tickets.map(item => item.id), turnCount: 2, lastPrompt: '发布前检查', lastMode: 'auto', status: 'waiting', createdAt: now, updatedAt: now,
};
const bootstrap = {
  capabilities: { work: true, planReplan: false },
  tickets,
  attention,
  datasets: [],
  projects: [{ id: 'proj-1', name: '示例项目', path: 'D:/demo', chats: [] }],
  plans: [planSummary],
  conversations: [conversation],
  agents: [
    { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: [] },
    { id: 'codex', name: 'Codex CLI', kind: 'codex', status: 'available', capabilities: ['project-write'] }
  ],
  tools: [],
  policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model', 'codex'] },
  lagent: { ready: true, configured: true, available: true },
};

async function shot(page: Page, name: string) {
  const path = process.env.DESKTOP_SHOTS ? `docs/screenshots/desktop-sea-salt/${name}.png` : test.info().outputPath(`${name}.png`);
  await page.screenshot({ path, animations: 'disabled' });
}

async function stage(page: Page) {
  await page.request.post('/api/auth/register', {
    data: { username: `desklayout${Date.now()}`, displayName: '布局测试', password: 'test-password-123' }
  });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.8.3', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: bootstrap }));
  await page.route('**/api/work/projects', route => route.fulfill({ json: { projects: bootstrap.projects } }));
  await page.route('**/api/work/conversations', route => route.fulfill({ json: { conversations: [conversation] } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  await page.route('**/api/work/decision-rules**', route => route.fulfill({ json: { enabled: false, rules: [] } }));
  await page.route(/\/api\/work\/plans(?:\?.*)?$/, route => route.fulfill({ json: { plans: [detailPlan] } }));
  await page.route('**/api/work/plans/plan-1', route => route.fulfill({ json: { plan: detailPlan, tickets } }));
  await page.route('**/api/work/tickets/t-attn-1', route => route.fulfill({ json: { ticket: tickets[0], assignments: [], reports: [], activity: [], artifacts: [], team: null } }));
  await page.route('**/api/work/tickets/t-attn-2', route => route.fulfill({ json: { ticket: tickets[1], assignments: [], reports: [], activity: [], artifacts: [], team: null } }));
  await page.route('**/api/work/tickets/t-run-1', route => route.fulfill({ json: { ticket: tickets[2], assignments: [], reports: [], activity: [], artifacts: [], team: null } }));
  await page.route('**/api/work/threads/**', route => route.fulfill({ json: { thread: { id: 'x', timeline: [], inspector: { pendingApprovals: [] } } } }));
  await page.route('**/api/work/usage**', route => route.fulfill({ json: { range: { days: 30, from: '2026-11-23', to: '2026-12-22', timeZone: 'Asia/Shanghai' }, totals: { calls: 0, tokensIn: 0, tokensOut: 0, totalTokens: 0, durationMs: 0, costEstimate: 0 }, byExecutor: [], byDay: [], byTicket: [] } }));
}

test('工作台落地页：无大标题 hero + 四段 StatStrip + 2/3+1/3，无右坞与重复需要你，角标只给需要你与运行中', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await stage(page);
  await page.goto('/');
  await page.getByRole('button', { name: '新对话' }).click();

  const landing = page.locator('.wb-landing');
  await expect(landing).toBeVisible();
  await expect(landing.locator('.ui-page-header')).toHaveCount(0);
  await expect(page.locator('.sa-topbar-title')).toHaveText('工作台');
  await expect(landing.locator('.ui-stat-strip[aria-label="工作台概览"] .ui-stat-cell')).toHaveCount(4);
  await expect(landing.locator('.ui-stat-label')).toHaveText(['待你决定', '运行中', '进行中计划', '今日完成']);
  await expect(landing.locator('.ui-stat-value')).toHaveText(['2', '1', '1', '1']);
  await expect(landing.locator('.wb-grid > .wb-main')).toHaveCount(1);
  await expect(landing.locator('.wb-grid > .wb-side')).toHaveCount(1);
  const ratio = await landing.evaluate(el => {
    const main = el.querySelector('.wb-main')?.getBoundingClientRect().width || 0;
    const side = el.querySelector('.wb-side')?.getBoundingClientRect().width || 0;
    return side > 0 ? main / side : 0;
  });
  expect(ratio).toBeGreaterThan(1.6);
  expect(ratio).toBeLessThan(2.4);
  await expect(landing.locator('.sa-landing-needs .sa-bcard')).toHaveCount(2);
  await expect(landing.locator('.wb-plans .wb-plan-row')).toHaveCount(1);
  // 落地页隐藏右坞：没有 dock、没有 dock 开关、没有第三处「需要你」。
  await expect(page.locator('.sa-workbench')).toHaveCount(0);
  await expect(page.locator('aside.sa-inspector')).toHaveCount(0);
  await expect(page.locator('.sa-dock-toggle')).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /需要你/ })).toHaveCount(0);
  // 全局动作在顶栏。
  await expect(page.getByRole('button', { name: '搜索与命令' })).toBeVisible();
  await expect(page.getByRole('button', { name: /切换到.*主题/ })).toBeVisible();
  // 角标只给需要你（警示）与运行中（中性）；运行已收进更多入口菜单。
  const badges = page.locator('.sa-sidebar nav[aria-label="主导航"] .sa-nav-count');
  await expect(badges).toHaveCount(1);
  await expect(badges.nth(0)).toHaveText('2');
  await expect(badges.nth(0)).toHaveClass(/is-alert/);
  await page.locator('.sa-side-fold-toggle').click();
  const runBadge = page.getByRole('menu', { name: '更多入口' }).locator('.sa-nav-count');
  await expect(runBadge).toHaveCount(1);
  await expect(runBadge).toHaveText('1');
  await expect(runBadge.first()).toHaveClass(/is-neutral/);
  await page.locator('.sa-side-more-shade').click();
});

test('工作台与计划页截图基线（1440 / 1280 / 1024）', async ({ page }) => {
  await stage(page);
  await page.goto('/');
  await page.getByRole('button', { name: '新对话' }).click();
  await expect(page.locator('.wb-landing')).toBeVisible();
  for (const [width, height] of [[1440, 900], [1280, 800], [1024, 768]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await page.waitForTimeout(200);
    await shot(page, `workbench-v2-${width}`);
  }

  const sizes = [[1440, 900, '1440'], [1280, 800, '1280x800']] as const;
  const capture = async (path: string, ready: () => Promise<unknown>, name: string) => {
    await page.goto(path);
    await ready();
    for (const [width, height, suffix] of sizes) {
      await page.setViewportSize({ width, height });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      await page.waitForTimeout(150);
      await shot(page, `${name}-${suffix}`);
    }
  };

  await capture('/?view=plans', async () => { await expect(page.locator('.plan-row')).toHaveCount(1); }, 'plans-list');
  await page.getByRole('button', { name: '看板', exact: true }).click();
  await expect(page.getByRole('group', { name: '计划看板（只读，拖拽不改状态）' })).toBeVisible();
  for (const [width, height, suffix] of sizes) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    await page.waitForTimeout(150);
    await shot(page, `plans-board-${suffix}`);
  }

  await capture('/?view=plan&plan=plan-1', async () => { await expect(page.getByRole('region', { name: '步骤时间线' })).toBeVisible(); }, 'plan-detail');
  await capture('/?view=plan-new', async () => { await expect(page.getByRole('heading', { name: '新建计划', exact: true })).toBeVisible(); }, 'plan-editor');
});

test('顶栏 dock 开关与布局偏好持久化，有工单时才显示右坞', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await stage(page);
  await page.goto('/?ticket=t-attn-1');
  const rail = page.locator('.sa-workbench');
  await expect(rail).toBeVisible();
  const toggle = page.locator('.sa-dock-toggle');
  await expect(toggle).toHaveAttribute('aria-label', '隐藏右侧工作台');
  await toggle.click();
  await expect(rail).toHaveCount(0);
  await expect(page.locator('.sa-workbench-tab')).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-label', '显示右侧工作台');
  await page.reload();
  await expect(page.locator('.sa-workbench')).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-label', '显示右侧工作台');
  await toggle.click();
  await expect(page.locator('.sa-workbench')).toBeVisible();
  await page.reload();
  await expect(page.locator('.sa-workbench')).toBeVisible();
});

test('视觉刷新亮暗对照截图（工作台 / 计划列表 / 看板 / 详情 / Agents / 设置）', async ({ page }) => {
  test.skip(!process.env.VISUAL_REFRESH_SHOTS, '仅 VISUAL_REFRESH_SHOTS=1 时生成 docs/screenshots/visual-refresh');
  await stage(page);
  const sizes = [[1440, 900], [1280, 800], [1024, 768]] as const;
  const ensureTheme = async (theme: 'light' | 'dark') => {
    if ((await page.locator('html').getAttribute('data-theme')) !== theme) {
      await page.getByRole('button', { name: theme === 'dark' ? '切换到深色主题' : '切换到浅色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    }
  };
  const capture = async (name: string, theme: 'light' | 'dark') => {
    await ensureTheme(theme);
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      await page.waitForTimeout(180);
      await page.screenshot({ path: `docs/screenshots/visual-refresh/desktop/${name}-${width}x${height}-${theme}.png`, animations: 'disabled' });
    }
  };
  for (const theme of ['dark', 'light'] as const) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page.getByRole('button', { name: '新对话' }).click();
    await expect(page.locator('.wb-landing')).toBeVisible();
    await capture('workbench', theme);

    await page.goto('/?view=plans');
    await expect(page.getByRole('group', { name: '视图切换' })).toBeVisible();
    await page.getByRole('button', { name: '列表', exact: true }).click();
    await expect(page.locator('.plan-row')).toHaveCount(1);
    await capture('plans-list', theme);
    await page.getByRole('button', { name: '看板', exact: true }).click();
    await expect(page.getByRole('group', { name: '计划看板（只读，拖拽不改状态）' })).toBeVisible();
    await capture('plans-board', theme);

    await page.goto('/?view=plan&plan=plan-1');
    await expect(page.getByRole('region', { name: '步骤时间线' })).toBeVisible();
    await capture('plan-detail', theme);

    await page.goto('/?view=agents');
    await expect(page.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible();
    await capture('agents', theme);

    await page.goto('/?view=settings');
    await expect(page.locator('.sa-settings-page')).toBeVisible();
    await capture('settings', theme);
  }
});
