import { test, expect, type Page } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

const device = {
  deviceId: 'device-needs', deviceToken: 'P'.repeat(43),
  expiresAt: new Date(Date.now() + 86400000).toISOString(), name: '审批测试',
  pairedAt: new Date(Date.now() - 3600000).toISOString()
};
const iso = (offset: number) => new Date(Date.now() - offset).toISOString();

function pendingApproval(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ap1', ticketId: 't1', runId: 'run-1', kind: 'command', title: '运行测试',
    summary: '允许运行 npm test？', options: ['allow_once', 'allow_session', 'deny'], risk: 'high',
    status: 'pending', createdAt: iso(1000), ...overrides
  };
}
function processedApproval(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ap2', ticketId: 't2', kind: 'write', title: '写入文件',
    summary: '允许修改 src/app.ts？', options: ['allow_once', 'deny'], risk: 'medium',
    status: 'resolved', decision: 'deny', decidedBy: 'cli', createdAt: iso(3000), resolvedAt: iso(2000), ...overrides
  };
}
const baseBootstrap = {
  capabilities: { work: true },
  tickets: [{ id: 't1', title: '修复 CI', status: 'working', executor: 'claude-code', createdAt: iso(5000), updatedAt: iso(1000) }],
  attention: [{ ticketId: 't9', title: '发布确认', question: '是否发布到预发？', createdAt: iso(1500), options: [{ action: 'approve', label: '批准' }] }],
  agents: [
    { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['chat'] },
    { id: 'claude-code', name: 'Claude Code', kind: 'cli', status: 'available', capabilities: ['code'] }
  ],
  policy: { allowedExecutors: ['model', 'claude-code'] },
  conversations: [],
  lagent: { name: 'Lagent', executorId: 'model', ready: true, configured: true }
};

async function open(page: Page, options: { decisionError?: boolean; unauthorized?: boolean; decisionDelayMs?: number } = {}) {
  const decisions: { url: string; body: unknown }[] = [];
  const actions: { url: string; body: unknown }[] = [];
  let approvals = [pendingApproval(), processedApproval()];
  await page.addInitScript(value => localStorage.setItem('lagent:mobile:device:v1', JSON.stringify(value)), device);
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, capabilities: { superagent: true } } }));
  await page.route('**/api/mobile/events', route => route.abort());
  await page.route('**/api/mobile/notifications**', route => route.fulfill({ json: { notifications: [], unread: 0 } }));
  await page.route('**/api/mobile/offline', route => route.fulfill({ json: { enabled: false, queueOnly: true, counts: { pending: 0, delivered: 0, discarded: 0 }, limits: { pending: 100, batch: 50 } } }));
  await page.route('**/api/mobile/offline/queue**', route => route.fulfill({ json: { enabled: false, items: [], total: 0 } }));
  await page.route('**/api/mobile/plans', route => route.fulfill({ json: { plans: [] } }));
  await page.route('**/api/mobile/plans/*', route => route.fulfill({ status: 404, json: { error: '计划不存在', code: 'PLAN_NOT_FOUND' } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({ json: baseBootstrap }));
  await page.route('**/api/mobile/approvals**', async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      decisions.push({ url: request.url(), body: request.postDataJSON() });
      if (options.decisionDelayMs) await new Promise(resolve => setTimeout(resolve, options.decisionDelayMs));
      if (options.decisionError) return route.fulfill({ status: 409, json: { error: '审批已过期或已处理' } });
      const body = request.postDataJSON();
      approvals = approvals.map(item => item.id === 'ap1'
        ? { ...item, status: 'resolved', decision: body.decision, resolvedAt: iso(100) }
        : item);
      return route.fulfill({ json: { approval: approvals[0] } });
    }
    if (options.unauthorized) return route.fulfill({ status: 401, json: { error: '设备已失效' } });
    return route.fulfill({ json: { approvals } });
  });
  await page.route('**/api/mobile/tickets/t1', route => route.fulfill({ json: { ticket: baseBootstrap.tickets[0], assignments: [], reports: [] } }));
  await page.route('**/api/mobile/tickets/t1/files', route => route.fulfill({ json: { files: [] } }));
  await page.route('**/api/mobile/tickets/t9', route => route.fulfill({
    json: { ticket: { id: 't9', title: '发布确认', status: 'awaiting_review', executor: 'claude-code', createdAt: iso(5000), updatedAt: iso(1500) }, assignments: [], reports: [] }
  }));
  await page.route('**/api/mobile/tickets/*/actions', route => {
    actions.push({ url: route.request().url(), body: route.request().postDataJSON() });
    return route.fulfill({ json: { ticket: baseBootstrap.tickets[0] } });
  });
  await page.goto('/m?tab=needs');
  return { decisions, actions };
}

test('审批中心待处理与已处理分区展示，允许一次提交后归档到已处理', async ({ page }) => {
  const { decisions } = await open(page);
  await expect(page.getByRole('heading', { name: '需要你', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-needs-insight')).toContainText('2 项待处理');
  await expect(page.locator('.mob-needs-insight')).toContainText('1 项已处理');
  await expect(page.locator('.mob-need-card')).toHaveCount(2);
  const commandCard = page.locator('.mob-need-card').filter({ hasText: '运行测试' });
  await expect(commandCard).toBeVisible();
  await expect(commandCard).toContainText('风险 高');
  await expect(commandCard).toContainText('允许运行 npm test？');
  // 回退工单 attention 只保留未被审批中心覆盖的 t9。
  await expect(page.locator('.mob-need-card').filter({ hasText: '发布确认' })).toBeVisible();

  await commandCard.getByText('查看依据').click();
  await expect(commandCard.locator('.mob-need-evidence')).toContainText('审批中心');
  await expect(commandCard.locator('.mob-need-evidence')).toContainText('t1');
  await expect(commandCard.locator('.mob-need-evidence')).toContainText('run-1');

  await commandCard.getByRole('button', { name: '允许一次' }).click();
  await expect.poll(() => decisions.length).toBe(1);
  expect(decisions[0].url).toContain('/api/mobile/approvals/ap1/decision');
  expect(decisions[0].body).toEqual({ decision: 'allow_once' });
  await expect(page.getByRole('status').filter({ hasText: '已提交：允许一次' })).toBeVisible();
  await expect(page.locator('.mob-need-card').filter({ hasText: '运行测试' })).toHaveCount(0);
  await page.getByText(/已处理 ·/).click();
  const done = page.locator('.mob-need-done').filter({ hasText: '运行测试' });
  await expect(done).toBeVisible();
  await expect(done).toContainText('已允许');
  await expect(page.locator('.mob-need-done').filter({ hasText: '写入文件' })).toContainText('已拒绝');
  await expect(page.locator('.mob-needs-insight')).toContainText('1 项待处理');
  await expect(page.locator('.mob-needs-insight')).toContainText('2 项已处理');
});

test('拒绝会提交 deny，任务确认直接走工单审批', async ({ page }) => {
  const { decisions, actions } = await open(page);
  const card = page.locator('.mob-need-card').filter({ hasText: '运行测试' });
  await card.getByRole('button', { name: '拒绝' }).click();
  await expect.poll(() => decisions.length).toBe(1);
  expect(decisions[0].body).toEqual({ decision: 'deny' });

  const ticketCard = page.locator('.mob-need-card').filter({ hasText: '发布确认' });
  await ticketCard.getByRole('button', { name: '批准' }).click();
  await expect.poll(() => actions.length).toBe(1);
  expect(actions[0].body).toEqual({ action: 'approve' });
  await expect(page.getByRole('status').filter({ hasText: '已提交：批准' })).toBeVisible();
});

test('审批提交失败保留待处理卡片并用错误样式提示', async ({ page }) => {
  const { decisions } = await open(page, { decisionError: true });
  const card = page.locator('.mob-need-card').filter({ hasText: '运行测试' });
  await card.getByRole('button', { name: '允许一次' }).click();
  await expect.poll(() => decisions.length).toBe(1);
  const toast = page.locator('.mob-toast.is-error');
  await expect(toast).toContainText('审批已过期或已处理');
  await expect(card).toBeVisible();
  await expect(card.getByRole('button', { name: '允许一次' })).toBeEnabled();
});

test('提交过程中按钮禁用防重复提交', async ({ page }) => {
  const { decisions } = await open(page, { decisionDelayMs: 600 });
  const card = page.locator('.mob-need-card').filter({ hasText: '运行测试' });
  await card.getByRole('button', { name: '允许一次' }).click();
  await expect(card.getByRole('button', { name: '正在提交…' })).toBeDisabled();
  await expect(card.getByRole('button', { name: '拒绝' })).toBeDisabled();
  await expect.poll(() => decisions.length).toBe(1);
  await expect(card).toHaveCount(0);
});

test('需要你卡片可跳到任务详情并返回需要你页', async ({ page }) => {
  await open(page);
  const card = page.locator('.mob-need-card').filter({ hasText: '运行测试' });
  await card.getByRole('button', { name: /查看任务/ }).click();
  await expect(page.getByRole('heading', { name: '任务详情', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: '修复 CI', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('ticket')).toBe('t1');
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.getByRole('heading', { name: '需要你', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-need-card').filter({ hasText: '运行测试' })).toBeVisible();
});

test('审批接口 401 会触发设备失效回配对页', async ({ page }) => {
  await open(page, { unauthorized: true });
  await expect(page.getByRole('heading', { name: '连接你的指挥台' })).toBeVisible();
});
