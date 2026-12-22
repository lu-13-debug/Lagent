// 手机端计划查看：运行页计划卡不截断、筛选计数、计划详情时间线、工单↔计划跳转与跨端 toast。
import { test, expect, type Page } from '@playwright/test';

const now = '2026-12-22T02:00:00.000Z';
const device = {
  deviceId: 'device-plans', deviceToken: 'P'.repeat(43), expiresAt: '2027-01-22T02:00:00.000Z',
  name: '计划测试', pairedAt: '2026-12-22T01:00:00.000Z',
};
const agents = [
  { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['chat'] },
  { id: 'claude-code', name: 'Claude Code', kind: 'cli', status: 'available', capabilities: ['code'] },
  { id: 'codex', name: 'Codex CLI', kind: 'cli', status: 'available', capabilities: ['code'] },
];
const tickets = [
  { id: 't-run', title: '正在运行的任务', status: 'working', executor: 'claude-code', source: 'chat', createdAt: now, updatedAt: now, attention: { question: '允许运行测试？', options: [{ action: 'approve', label: '允许一次' }] } },
  { id: 't-fail', title: '修复失败用例', status: 'failed', executor: 'codex', source: 'chat', createdAt: now, updatedAt: now, planId: 'plan-1', planStep: 1, planTotal: 5 },
  { id: 't-done', title: '已完成任务', status: 'completed', executor: 'claude-code', source: 'chat', createdAt: now, updatedAt: now },
  { id: 't-review', title: '等待验收', status: 'awaiting_review', executor: 'codex', source: 'chat', createdAt: now, updatedAt: now },
];
const plans = [
  { id: 'plan-1', goal: '发布 2.0', status: 'active', currentStep: 1, totalSteps: 5, updatedAt: now },
  { id: 'plan-2', goal: '整理发布说明', status: 'completed', currentStep: 4, totalSteps: 5, updatedAt: now },
  { id: 'plan-3', goal: '第三份计划', status: 'failed', currentStep: 0, totalSteps: 2, updatedAt: now },
];
const planDetail = {
  ...plans[0],
  costSummary: { totalTokens: 3200, costEstimate: 0.42, calls: 4 },
  steps: [
    { id: 't-done', title: '检查 CI', status: 'completed', executorName: 'Claude Code', dependsOn: [], blocked: false },
    { id: 't-fail', title: '修复失败用例', status: 'failed', executorName: 'Codex CLI', dependsOn: [0], blocked: false, errorSummary: '测试失败：login.spec.ts' },
    { id: 't-3', title: '补回归测试', status: 'queued', executorName: 'Codex CLI', dependsOn: [1], blocked: true },
    { id: 't-4', title: '更新文档', status: 'queued', executorName: 'Claude Code', dependsOn: [2], blocked: true },
    { id: 't-5', title: '发布', status: 'queued', executorName: 'Codex CLI', dependsOn: [3], blocked: true },
  ],
};

type StubState = { status: number; body?: unknown };
async function mockMobile(page: Page, options: { events?: string; plansState?: StubState; planDetailState?: StubState } = {}) {
  await page.addInitScript(value => localStorage.setItem('lagent:mobile:device:v1', JSON.stringify(value)), device);
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, capabilities: { superagent: true } } }));
  if (options.events) {
    await page.route('**/api/mobile/events**', async route => {
      await new Promise(resolve => setTimeout(resolve, 120));
      return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }, body: options.events });
    });
  } else {
    await page.route('**/api/mobile/events**', route => route.abort());
  }
  await page.route('**/api/mobile/notifications**', route => route.fulfill({ json: { notifications: [], unread: 0 } }));
  await page.route('**/api/mobile/approvals**', route => route.fulfill({ json: { approvals: [] } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({
    json: {
      capabilities: { work: true }, tickets, attention: [], agents,
      policy: { allowedExecutors: agents.map(agent => agent.id) }, conversations: [],
      // 旧 bootstrap 仍然只带 2 条；完整列表以 /api/mobile/plans 为准。
      plans: plans.slice(0, 2),
      lagent: { name: 'Lagent', executorId: 'model', ready: true, configured: true },
    },
  }));
  await page.route('**/api/mobile/plans', route => {
    if (!options.plansState) return route.fulfill({ json: { plans } });
    if (options.plansState.status === 0) return route.abort();
    return route.fulfill({ status: options.plansState.status, json: options.plansState.body ?? { error: '请求失败' } });
  });
  await page.route('**/api/mobile/plans/plan-1', route => {
    if (!options.planDetailState) return route.fulfill({ json: { plan: planDetail } });
    if (options.planDetailState.status === 0) return route.abort();
    return route.fulfill({ status: options.planDetailState.status, json: options.planDetailState.body ?? { error: '请求失败' } });
  });
  for (const ticket of tickets) {
    await page.route(`**/api/mobile/tickets/${ticket.id}`, route => route.fulfill({
      json: { ticket, assignments: [], reports: [], activity: [] },
    }));
    await page.route(`**/api/mobile/tickets/${ticket.id}/files`, route => route.fulfill({ json: { files: [] } }));
  }
}

test('运行页：计划列表不截断、状态筛选带计数、胶囊跳运行页', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockMobile(page);
  await page.goto('/m?tab=runs');
  await expect(page.getByRole('heading', { name: '运行', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-plan-card')).toHaveCount(3);
  await expect(page.locator('.mob-plan-card').filter({ hasText: '发布 2.0' })).toContainText('第 2/5 步');
  await expect(page.locator('.mob-plan-card').filter({ hasText: '第三份计划' })).toBeVisible();

  const filters = page.locator('.mob-run-filters [role="tab"]');
  await expect(filters).toHaveText(['全部4', '进行中1', '需要你2', '已结束2']);
  await filters.filter({ hasText: '需要你' }).click();
  await expect(page.locator('.mob-run-row')).toHaveCount(2);

  await page.goto('/m?tab=runs&plan=plan-1');
  await expect(page.getByRole('heading', { name: '计划详情' })).toBeVisible();
  await page.locator('.mob-running-pill').click();
  await expect(page.getByRole('heading', { name: '运行', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-plan-card')).toHaveCount(3);
});

test('计划详情：进度、完成步骤折叠、失败原因/受阻展开、查看工单与工单跳回计划', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockMobile(page);
  await page.goto('/m?tab=runs');
  await page.locator('.mob-plan-card').filter({ hasText: '发布 2.0' }).click();

  await expect(page.getByRole('heading', { name: '发布 2.0', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: '计划详情' })).toBeVisible();
  await expect(page.locator('.mob-plan-detail .mob-plan-progress')).toContainText('第 2/5 步');
  await expect(page.locator('.mob-plan-progress-step')).toContainText('当前步骤：修复失败用例 · Codex CLI');
  await expect(page.locator('.mob-plan-progress-cost')).toContainText('3200');
  await expect(page.locator('.mob-plan-timeline .mob-plan-step')).toHaveCount(4);
  await expect(page.locator('.mob-plan-timeline')).not.toContainText('检查 CI');
  await expect(page.locator('.mob-plan-step.is-failed .mob-plan-step-error')).toHaveText('测试失败：login.spec.ts');
  await expect(page.locator('.mob-plan-step.is-queued').first()).toContainText('依赖步骤未完成或失败，当前步骤受阻');

  const toggle = page.locator('.mob-plan-completed-toggle');
  await expect(toggle).toContainText('已完成步骤 1');
  await toggle.click();
  await expect(page.locator('.mob-plan-timeline .mob-plan-step')).toHaveCount(5);
  await expect(page.locator('.mob-plan-timeline')).toContainText('检查 CI');

  await page.locator('.mob-plan-step.is-failed').getByRole('button', { name: /查看工单/ }).click();
  await expect(page.getByRole('heading', { name: '修复失败用例', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-meta')).toContainText('计划步骤');
  await page.locator('.mob-meta-link').filter({ hasText: '第 2/5 步' }).click();
  await expect(page.getByRole('heading', { name: '发布 2.0', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.getByRole('heading', { name: '修复失败用例', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.getByRole('heading', { name: '发布 2.0', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.getByRole('heading', { name: '运行', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-plan-card')).toHaveCount(3);
});

test('360/375/390 宽运行列表与计划详情无横向溢出', async ({ page }) => {
  await mockMobile(page);
  for (const width of [360, 375, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const path of ['/m?tab=runs', '/m?tab=runs&plan=plan-1']) {
      await page.goto(path);
      await expect(page.locator('.mob-content')).toBeVisible();
      await page.waitForTimeout(100);
      const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
      expect(overflow, `${path} @ ${width}`).toBeLessThanOrEqual(1);
    }
  }
});

test('跨端事件用现有 toast 提示完成、失败与待审批', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const cases = [
    { key: 'done', events: 'data: {"type":"ticket","ticketId":"t-done","seq":11,"payload":{"status":"completed"}}\n\n', text: '「已完成任务」已完成' },
    { key: 'failed', events: 'data: {"type":"ticket","ticketId":"t-fail","seq":12,"payload":{"status":"failed"}}\n\n', text: '「修复失败用例」执行失败' },
    { key: 'approval', events: 'data: {"type":"approval","seq":13,"payload":{"status":"pending","approvalId":"a1"}}\n\n', text: '有新的待审批事项' },
  ];
  for (const item of cases) {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await mockMobile(page, { events: item.events });
    await page.goto('/m?tab=runs');
    await expect(page.locator('.mob-toast'), item.key).toContainText(item.text);
  }
});

test('计划列表 500 与网络错误不登出、保留旧数据并可重试，且无未处理拒绝', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    (window as unknown as { __unhandled: string[] }).__unhandled = [];
    window.addEventListener('unhandledrejection', event => {
      (window as unknown as { __unhandled: string[] }).__unhandled.push(String(event.reason));
    });
  });
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const state: StubState = { status: 500, body: { error: '服务暂时不可用' } };
  await mockMobile(page, { plansState: state });

  await page.goto('/m?tab=runs');
  await expect(page.getByRole('heading', { name: '运行', level: 1 })).toBeVisible();
  // 500 时保留 bootstrap 的旧计划，并显示可重试提示；不触发登出。
  await expect(page.locator('.mob-plan-card')).toHaveCount(2);
  await expect(page.locator('.mob-plan-error')).toContainText('服务暂时不可用');
  await expect(page.locator('.mob-running-pill')).toBeVisible();

  // 重试时网络中断：仍不登出，错误提示保留；恢复后点重试成功拿到完整列表。
  state.status = 0;
  await page.locator('.mob-plan-error').getByRole('button', { name: '重试' }).click();
  await expect(page.locator('.mob-plan-error')).toBeVisible();
  await expect(page.locator('.mob-plan-card')).toHaveCount(2);
  state.status = 200;
  state.body = { plans };
  await page.locator('.mob-plan-error').getByRole('button', { name: '重试' }).click();
  await expect(page.locator('.mob-plan-card')).toHaveCount(3);
  await expect(page.locator('.mob-plan-error')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { __unhandled: string[] }).__unhandled)).toEqual([]);
});

test('计划详情 500 可重试保留页面，401 按设备失效回配对页', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state: StubState = { status: 500, body: { error: '计划详情暂时不可用' } };
  await mockMobile(page, { planDetailState: state });
  await page.goto('/m?tab=runs&plan=plan-1');
  await expect(page.getByRole('heading', { name: '无法打开计划' })).toBeVisible();
  await expect(page.getByText('计划详情暂时不可用')).toBeVisible();
  state.status = 200;
  state.body = { plan: planDetail };
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByRole('heading', { name: '发布 2.0', level: 1 })).toBeVisible();

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  state.status = 401;
  state.body = { error: '设备已失效' };
  await mockMobile(page, { planDetailState: state });
  await page.goto('/m?tab=runs&plan=plan-1');
  await expect(page.getByRole('heading', { name: '连接你的指挥台' })).toBeVisible();
});
