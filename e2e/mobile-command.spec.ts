import { test, expect } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

const ticket = {
  id: 't-1', title: '检查 GitHub 仓库状态', status: 'awaiting_review', stage: 'approval', source: 'manual',
  executor: 'analysis', summary: '已完成初步检查，等待确认。', datasetId: 'd1',
  planId: 'plan-1', planStep: 0, planTotal: 2,
  createdAt: '2026-11-05T03:00:00.000Z', updatedAt: '2026-11-05T03:01:00.000Z',
  attention: { question: '是否继续执行下一步？', createdAt: '2026-11-05T03:01:00.000Z', options: [{ id: 'approve', label: '确认继续', action: 'approve' }, { id: 'reject', label: '退回', action: 'reject' }] },
};
const baseBootstrap = {
  capabilities: { work: true },
  tickets: [ticket],
  attention: [{ ticketId: 't-1', title: ticket.title, question: ticket.attention.question, options: ticket.attention.options, createdAt: ticket.createdAt }],
  datasets: [{ id: 'd1', name: '演示数据', rowCount: 120, source: 'demo' }],
  agents: [
    { id: 'analysis', name: '分析执行器', kind: 'analysis', status: 'available', capabilities: ['data analysis'] },
    { id: 'terminal', name: '受控终端', kind: 'terminal', status: 'available', capabilities: ['git'] }
  ],
  policy: { mode: 'personal', allowedExecutors: ['analysis', 'terminal'] },
  plans: [{ id: 'plan-1', goal: '检查并修复', status: 'active', currentStep: 0, totalSteps: 2, updatedAt: '2026-11-05T03:01:00.000Z' }],
  projects: [],
  conversations: [],
  lagent: { name: 'Lagent', executorId: 'model', ready: true, configured: true }
};

test('手机配对后落地页、审批中心回退、任务与工具指令、我的子页可用', async ({ page }, info) => {
  const actions: { url: string; body: unknown }[] = [];
  let bootstrap: Record<string, unknown> = baseBootstrap;
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, capabilities: { superagent: true } } }));
  await page.route('**/api/mobile/pair/claim', route => route.fulfill({ status: 201, json: { deviceId: 'device-mobile-1', deviceToken: 'A'.repeat(43), expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString() } }));
  await page.route('**/api/mobile/events', route => route.abort());
  await page.route('**/api/mobile/plans', route => route.fulfill({ json: { plans: baseBootstrap.plans } }));
  await page.route('**/api/mobile/plans/*', route => route.fulfill({ status: 404, json: { error: '计划不存在', code: 'PLAN_NOT_FOUND' } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({ json: bootstrap }));
  await page.route('**/api/mobile/approvals**', route => route.fulfill({ status: 404, json: { error: '审批中心未启用', code: 'APPROVALS_DISABLED' } }));
  await page.route('**/api/mobile/notifications**', route => route.request().url().endsWith('/read-all') ? route.fulfill({ json: { ok: true, unread: 0 } }) : route.fulfill({ json: { notifications: [{ id: 'n1', ticketId: 't-1', title: '检查 GitHub 仓库状态', status: 'awaiting_review', summary: '等待确认。', createdAt: ticket.updatedAt, unread: true }], unread: 1 } }));
  await page.route('**/api/mobile/push/config', route => route.fulfill({ json: { enabled: false, publicKey: '', subscriptions: 0 } }));
  await page.route('**/api/mobile/capabilities', route => route.fulfill({ json: { tools: [], summary: { total: 0, enabled: 0 }, market: { listings: [], remote: { configured: false, url: '' } } } }));
  await page.route('**/api/mobile/offline', route => route.fulfill({ json: { enabled: false, queueOnly: true, counts: { pending: 0, delivered: 0, discarded: 0 }, limits: { pending: 100, batch: 50 } } }));
  await page.route('**/api/mobile/offline/queue**', route => route.fulfill({ json: { enabled: false, items: [], total: 0 } }));
  await page.route('**/api/mobile/command', route => route.fulfill({ json: { ticket: { ...ticket, id: 't-new', title: '运行终端命令', status: 'working', attention: undefined } } }));
  await page.route('**/api/mobile/tickets/t-new', route => route.fulfill({ json: { ticket: { ...ticket, id: 't-new', title: '运行终端命令', status: 'working', attention: undefined }, assignments: [], reports: [{ id: 'r-new', kind: 'ready', summary: '指令已进入执行队列。', createdAt: ticket.updatedAt }] } }));
  await page.route('**/api/mobile/tickets/t-new/files', route => route.fulfill({ json: { files: [] } }));
  await page.route('**/api/mobile/tickets/t-1', route => route.fulfill({ json: { ticket, assignments: [], reports: [{ id: 'r1', kind: 'ready', summary: '检查完成', createdAt: ticket.updatedAt }] } }));
  await page.route('**/api/mobile/tickets/t-1/files', route => route.fulfill({ json: { files: [] } }));
  await page.route('**/api/mobile/tickets/t-1/actions', route => {
    actions.push({ url: route.request().url(), body: route.request().postDataJSON() });
    bootstrap = { ...baseBootstrap, tickets: [{ ...ticket, status: 'working', attention: undefined }], attention: [] };
    return route.fulfill({ json: { ticket: { ...ticket, status: 'working', attention: undefined } } });
  });

  await page.goto('/m');
  await expect(page.getByRole('heading', { name: '连接你的指挥台' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('mobile-pair.png'), fullPage: true });
  await page.getByLabel('六位配对码').fill('123456');
  await page.getByRole('button', { name: '连接', exact: true }).click();

  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('mobile-chat.png'), fullPage: true });

  // 需要你：审批中心未启用时回退到工单 attention。
  const nav = page.getByRole('navigation', { name: '主导航' });
  await nav.getByRole('button', { name: /需要你/ }).click();
  await expect(page.getByRole('heading', { name: '需要你', level: 1 })).toBeVisible();
  await expect(page.getByText('审批中心未启用，当前只列出任务确认。')).toBeVisible();
  await expect(page.getByText('检查 GitHub 仓库状态').first()).toBeVisible();
  await page.getByRole('button', { name: '确认继续' }).click();
  await expect.poll(() => actions.length).toBe(1);
  expect(actions[0].body).toEqual({ action: 'approve' });
  await expect(page.getByRole('status').filter({ hasText: '已提交：确认继续' })).toBeVisible();
  await expect(page.locator('.mob-need-card')).toHaveCount(0);

  // 运行：计划与工单。
  await nav.getByRole('button', { name: '运行' }).click();
  await expect(page.getByRole('heading', { name: '运行', level: 1 })).toBeVisible();
  await expect(page.getByText('检查并修复')).toBeVisible();
  await expect(page.getByText(/第 1\/2 步/)).toBeVisible();

  // 工作台 → 更多操作 → 工具指令。
  await nav.getByRole('button', { name: '工作台' }).click();
  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
  await page.getByRole('button', { name: '更多操作' }).click();
  const more = page.getByRole('dialog', { name: '更多' });
  await expect(more).toBeVisible();
  await more.getByRole('button', { name: /工具指令/ }).click();
  const command = page.getByRole('dialog', { name: '工具指令' });
  await expect(command).toBeVisible();
  await command.getByRole('textbox', { name: '指令' }).fill('运行 git status');
  await command.getByRole('combobox').selectOption('terminal');
  await command.getByRole('button', { name: '发送指令' }).click();
  await expect(page.getByRole('heading', { name: '运行终端命令' })).toBeVisible();
  await expect(page.getByText('指令已进入执行队列。')).toBeVisible();

  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();

  // 我的 → 账户与设备 / 能力与市场 / 通知与推送。
  await nav.getByRole('button', { name: '我的' }).click();
  await expect(page.getByRole('heading', { name: '我的', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: /账户与设备/ }).click();
  await expect(page.getByRole('heading', { name: '账户与设备', level: 1 })).toBeVisible();
  await expect(page.getByText('撤销这台设备')).toBeVisible();
  await page.getByRole('button', { name: '返回' }).click();

  await page.getByRole('button', { name: /能力与市场/ }).click();
  await expect(page.getByRole('heading', { name: '能力与市场', level: 1 })).toBeVisible();
  await expect(page.getByText('可为会话选择 Lagent 模型与各 Agent 思考强度')).toBeVisible();
  await page.getByRole('button', { name: '返回' }).click();

  await page.getByRole('button', { name: /通知与推送/ }).click();
  await expect(page.getByRole('heading', { name: '通知与推送', level: 1 })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: '已提交：确认继续' })).toHaveCount(0);
});
