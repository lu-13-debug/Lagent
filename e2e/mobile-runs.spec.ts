import { test, expect, type Page } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

const device = {
  deviceId: 'device-runs', deviceToken: 'R'.repeat(43),
  expiresAt: new Date(Date.now() + 86400000).toISOString(), name: '运行测试',
  pairedAt: new Date(Date.now() - 3600000).toISOString()
};
const day = 86400000;
const iso = (offset: number) => new Date(Date.now() - offset).toISOString();
const agents = [
  { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['chat'] },
  { id: 'claude-code', name: 'Claude Code', kind: 'cli', status: 'available', capabilities: ['code'] },
  { id: 'codex', name: 'Codex CLI', kind: 'cli', status: 'available', capabilities: ['code'] }
];
const tickets = [
  {
    id: 't1', title: '修复 CI', summary: '测试失败需要定位', status: 'working', executor: 'claude-code',
    source: 'conversation', createdAt: iso(2000), updatedAt: iso(1000),
    attention: { question: '允许运行 npm test？', options: [{ action: 'approve', label: '允许一次' }, { action: 'deny', label: '拒绝' }] }
  },
  { id: 't2', title: '补测试', status: 'completed', executor: 'claude-code', source: 'manual', createdAt: iso(day), updatedAt: iso(day + 1000) },
  { id: 't3', title: '更新文档', status: 'failed', executor: 'codex', source: 'manual', createdAt: iso(day * 3), updatedAt: iso(day * 3) },
  { id: 't4', title: '等待验收', status: 'awaiting_review', executor: 'codex', source: 'manual', createdAt: iso(5000), updatedAt: iso(4000) }
];
const detail = (ticket: typeof tickets[number], activity = [{ kind: 'thought' as const, text: '先看失败用例', at: iso(900) }]) => ({
  ticket, assignments: [], reports: [], activity
});

async function open(page: Page, path = '/m?tab=runs') {
  const actions: { url: string; body: unknown }[] = [];
  await page.addInitScript(value => localStorage.setItem('lagent:mobile:device:v1', JSON.stringify(value)), device);
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, capabilities: { superagent: true } } }));
  await page.route('**/api/mobile/events', route => route.abort());
  await page.route('**/api/mobile/notifications**', route => route.fulfill({ json: { notifications: [], unread: 0 } }));
  await page.route('**/api/mobile/approvals**', route => route.fulfill({ json: { approvals: [] } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({
    json: {
      capabilities: { work: true }, tickets, attention: [], agents,
      policy: { allowedExecutors: agents.map(agent => agent.id) }, conversations: [],
      plans: [{ id: 'plan-1', goal: '发布 2.0', status: 'active', currentStep: 1, totalSteps: 4 }],
      lagent: { name: 'Lagent', executorId: 'model', ready: true, configured: true }
    }
  }));
  for (const ticket of tickets) {
    await page.route(`**/api/mobile/tickets/${ticket.id}`, route => route.fulfill({ json: detail(ticket) }));
    await page.route(`**/api/mobile/tickets/${ticket.id}/files`, route => route.fulfill({ json: { files: [] } }));
    await page.route(`**/api/mobile/tickets/${ticket.id}/actions`, route => {
      actions.push({ url: route.request().url(), body: route.request().postDataJSON() });
      return route.fulfill({ json: { ticket: { ...ticket, status: 'working' } } });
    });
  }
  await page.goto(path);
  return actions;
}

test('运行列表按日期分组，筛选只显示匹配的工单', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('heading', { name: '运行', level: 1 })).toBeVisible();
  await expect(page.getByRole('tab', { name: '全部' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText('今天', { exact: true })).toBeVisible();
  await expect(page.getByText('昨天', { exact: true })).toBeVisible();
  await expect(page.getByText('发布 2.0')).toBeVisible();
  await expect(page.locator('.mob-run-row')).toHaveCount(4);

  await page.getByRole('tab', { name: '需要你' }).click();
  await expect(page.locator('.mob-run-row')).toHaveCount(2);
  await expect(page.locator('.mob-run-row').filter({ hasText: '修复 CI' })).toBeVisible();
  await expect(page.locator('.mob-run-row').filter({ hasText: '等待验收' })).toBeVisible();
  await expect(page.locator('.mob-run-row').filter({ hasText: '补测试' })).toHaveCount(0);

  await page.getByRole('tab', { name: '已结束' }).click();
  await expect(page.locator('.mob-run-row')).toHaveCount(2);
  await expect(page.locator('.mob-run-row').filter({ hasText: '补测试' })).toBeVisible();
  await expect(page.locator('.mob-run-row').filter({ hasText: '更新文档' })).toBeVisible();

  await page.getByRole('tab', { name: '进行中' }).click();
  await expect(page.locator('.mob-run-row')).toHaveCount(1);
  await expect(page.locator('.mob-run-row').filter({ hasText: '修复 CI' })).toBeVisible();
});

test('详情展示执行者与时间线，审批提交主操作', async ({ page }) => {
  const actions = await open(page);
  await page.locator('.mob-run-row').filter({ hasText: '修复 CI' }).click();

  await expect(page.getByRole('heading', { name: '修复 CI', level: 1 })).toBeVisible();
  await expect(page.getByText('claude-code')).toBeVisible();
  await expect(page.getByText('需要确认')).toBeVisible();
  await expect(page.getByText('先看失败用例')).toBeVisible();
  await expect(page.getByRole('button', { name: '允许一次' })).toHaveClass(/mob-primary/);
  await expect(page.getByRole('button', { name: '拒绝' })).toHaveClass(/mob-secondary/);

  await page.getByRole('button', { name: '允许一次' }).click();
  await expect.poll(() => actions.length).toBe(1);
  expect(actions[0].body).toMatchObject({ action: 'approve' });

  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.getByRole('heading', { name: '运行', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-run-row')).toHaveCount(4);
});

test('已完成工单可以交给下一个 Agent', async ({ page }) => {
  const actions = await open(page);
  await page.locator('.mob-run-row').filter({ hasText: '补测试' }).click();
  await page.getByRole('button', { name: /交给另一个 Agent/ }).click();
  const sheet = page.getByRole('dialog', { name: '交给另一个 Agent' });
  await expect(sheet).toBeVisible();
  await expect(page.getByLabel('目标执行器')).toHaveValue('claude-code');
  await page.getByLabel('目标执行器').selectOption('codex');
  await page.getByLabel('补充说明').fill('请复核测试覆盖');
  await sheet.getByRole('button', { name: '交接' }).click();
  await expect.poll(() => actions.length).toBe(1);
  expect(actions[0].body).toMatchObject({ action: 'handoff', input: { executorId: 'codex', text: '请复核测试覆盖' } });
  await expect(sheet).toHaveCount(0);
});
