import { test, expect, type Page } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

const device = {
  deviceId: 'device-nav', deviceToken: 'N'.repeat(43),
  expiresAt: new Date(Date.now() + 86400000).toISOString(), name: '导航测试',
  pairedAt: new Date(Date.now() - 3600000).toISOString()
};
const day = 86400000;
const iso = (offset: number) => new Date(Date.now() - offset).toISOString();
const attention = [
  { ticketId: 't1', title: '修复 CI', question: '允许运行 npm test？', createdAt: iso(1000), options: [{ action: 'approve', label: '允许一次' }, { action: 'deny', label: '拒绝' }] },
  { ticketId: 't2', title: '补测试', question: '允许写入 src？', createdAt: iso(2000), options: [{ action: 'approve', label: '允许一次' }] },
  { ticketId: 't3', title: '更新文档', question: '允许提交？', createdAt: iso(3000), options: [{ action: 'approve', label: '允许一次' }] }
];
const agents = [
  { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['chat'] },
  { id: 'claude-code', name: 'Claude Code', kind: 'cli', status: 'available', capabilities: ['code', 'review'] },
  { id: 'codex', name: 'Codex CLI', kind: 'cli', status: 'available', capabilities: ['code'] }
];
const tickets = [
  { id: 't1', title: '修复 CI', status: 'working', executor: 'claude-code', createdAt: iso(1000), updatedAt: iso(1000), attention: { question: '允许运行 npm test？', options: [{ action: 'approve', label: '允许一次' }] } },
  { id: 't2', title: '补测试', status: 'completed', executor: 'codex', createdAt: iso(day), updatedAt: iso(day) },
  { id: 't3', title: '更新文档', status: 'failed', executor: 'codex', createdAt: iso(day * 3), updatedAt: iso(day * 3) }
];
const conversation = {
  id: 'c1', title: '修复 CI', goal: '修复 CI', projectId: null, participants: ['claude-code'],
  status: 'working', turnCount: 1, lastPrompt: '修复 CI', lastMode: 'auto', createdAt: iso(day), updatedAt: iso(1000)
};

async function open(page: Page, path: string) {
  await page.addInitScript(value => localStorage.setItem('lagent:mobile:device:v1', JSON.stringify(value)), device);
  await page.addInitScript(() => localStorage.setItem('lagent:appearance:boot:v1', JSON.stringify({ theme: 'light', view: 'concise' })));
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, capabilities: { superagent: true } } }));
  await page.route('**/api/mobile/events', route => route.abort());
  await page.route('**/api/mobile/notifications**', route => route.fulfill({ json: { notifications: [], unread: 0 } }));
  await page.route('**/api/mobile/approvals**', route => route.fulfill({ json: { approvals: [] } }));
  await page.route('**/api/mobile/agent-sessions**', route => route.fulfill({ json: { enabled: false, sessions: [], total: 0 } }));
  await page.route('**/api/mobile/plans', route => route.fulfill({ json: { plans: [] } }));
  await page.route('**/api/mobile/plans/*', route => route.fulfill({ status: 404, json: { error: '计划不存在', code: 'PLAN_NOT_FOUND' } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({
    json: {
      capabilities: { work: true }, tickets, attention, agents,
      policy: { allowedExecutors: agents.map(agent => agent.id) },
      conversations: [conversation],
      lagent: { name: 'Lagent', executorId: 'model', ready: true, configured: true }
    }
  }));
  await page.route('**/api/mobile/tickets/t1/files', route => route.fulfill({ json: { files: [] } }));
  await page.route('**/api/mobile/tickets/t1', route => route.fulfill({
    json: { ticket: tickets[0], assignments: [], activity: [{ kind: 'thought', text: '先看失败用例', at: iso(900) }], reports: [] }
  }));
  await page.goto(path);
}

test('五个一级入口可切换、同步深链并显示待处理收发角标', async ({ page }) => {
  await open(page, '/m');
  const nav = page.getByRole('navigation', { name: '主导航' });
  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
  expect(page.url()).not.toContain('tab=');
  await expect(nav.getByRole('button')).toHaveCount(5);
  await expect(nav.getByRole('button', { name: /需要你/ }).locator('em')).toHaveText('3');

  await nav.getByRole('button', { name: /需要你/ }).click();
  await expect(page.getByRole('heading', { name: '需要你', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: '修复 CI' }).first()).toBeVisible();
  expect(new URL(page.url()).searchParams.get('tab')).toBe('needs');

  await nav.getByRole('button', { name: '运行' }).click();
  await expect(page.getByRole('heading', { name: '运行', level: 1 })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('tab')).toBe('runs');

  await nav.getByRole('button', { name: '会话' }).click();
  await expect(page.getByRole('heading', { name: '会话', level: 1 })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('tab')).toBe('sessions');

  await nav.getByRole('button', { name: '我的' }).click();
  await expect(page.getByRole('heading', { name: '我的', level: 1 })).toBeVisible();
  expect(new URL(page.url()).searchParams.get('tab')).toBe('me');

  await nav.getByRole('button', { name: '工作台' }).click();
  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('tab')).toBe(false);
});

test('深链直接落位，旧 tab 值兼容到新入口并归一化 URL', async ({ page }) => {
  await open(page, '/m?tab=tickets');
  await expect(page.getByRole('heading', { name: '运行', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('runs');

  await page.goto('/m?tab=settings');
  await expect(page.getByRole('heading', { name: '我的', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('me');

  await page.goto('/m?tab=agents');
  await expect(page.getByRole('heading', { name: 'Agents', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('me');
  await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('agents');
});

test('旧 inbox 与 focus 深链落到需要你页', async ({ page }) => {
  await open(page, '/m?tab=inbox');
  await expect(page.getByRole('heading', { name: '需要你', level: 1 })).toBeVisible();
  await expect(page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: /需要你/ })).toHaveAttribute('aria-current', 'page');

  await page.goto('/m?focus=needs');
  await expect(page.getByRole('heading', { name: '需要你', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.has('focus')).toBe(false);
});

test('ticket 深链直接打开运行详情，返回回到工作台', async ({ page }) => {
  await open(page, '/m?ticket=t1');
  await expect(page.getByRole('heading', { name: '修复 CI', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: '任务详情', level: 1 })).toBeVisible();
  await expect(page.getByText('先看失败用例')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('ticket')).toBe('t1');
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.has('ticket')).toBe(false);
});

test('?mobile=0 归一化到新界并移除旧参数', async ({ page }) => {
  await open(page, '/m?mobile=0');
  const nav = page.getByRole('navigation', { name: '主导航' });
  await expect(nav.getByRole('button', { name: '工作台' })).toBeVisible();
  await expect(nav.getByRole('button', { name: '需要你' }).first()).toBeVisible();
  await expect(nav.getByRole('button', { name: '运行' })).toBeVisible();
  await expect(nav.getByRole('button', { name: '会话' })).toBeVisible();
  await expect(nav.getByRole('button', { name: '我的' })).toBeVisible();
  await expect(nav.getByRole('button', { name: '任务' })).toHaveCount(0);
  await expect.poll(() => new URL(page.url()).searchParams.has('mobile')).toBe(false);
});
