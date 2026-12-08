import { test, expect, type Page } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

const device = {
  deviceId: 'device-me', deviceToken: 'M'.repeat(43),
  expiresAt: new Date(Date.now() + 86400000).toISOString(), name: '我的手机',
  pairedAt: new Date(Date.now() - 3600000).toISOString()
};
const day = 86400000;
const iso = (offset: number) => new Date(Date.now() - offset).toISOString();
const agents = [
  { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['chat'] },
  { id: 'claude-code', name: 'Claude Code', kind: 'cli', status: 'available', capabilities: ['code', 'review'] },
  { id: 'codex', name: 'Codex CLI', kind: 'cli', status: 'unavailable', capabilities: ['code'] }
];
const tickets = [
  { id: 't1', title: '修复 CI', status: 'working', executor: 'claude-code', createdAt: iso(2000), updatedAt: iso(1000) },
  { id: 't2', title: '补测试', status: 'completed', executor: 'claude-code', createdAt: iso(day), updatedAt: iso(day) }
];
const conversation = {
  id: 'c1', title: '修复 CI', goal: '修复 CI', projectId: null, participants: ['claude-code'],
  status: 'working', turnCount: 1, lastPrompt: '修复 CI', lastMode: 'auto', createdAt: iso(day), updatedAt: iso(1000)
};
const project = { id: 'p1', name: '支付重构', path: 'D:\\work\\pay' };
const projectConversation = {
  id: 'c2', title: '支付页配色', goal: '支付页配色', projectId: 'p1', participants: ['codex'],
  status: 'completed', turnCount: 2, lastPrompt: '支付页配色', lastMode: 'auto', createdAt: iso(day * 2), updatedAt: iso(2000)
};

async function open(page: Page, path: string) {
  const actions: { url: string; body: unknown }[] = [];
  const revokes: string[] = [];
  await page.addInitScript(value => localStorage.setItem('lagent:mobile:device:v1', JSON.stringify(value)), device);
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, capabilities: { superagent: true } } }));
  await page.route('**/api/mobile/events', route => route.abort());
  await page.route('**/api/mobile/notifications**', route => route.fulfill({ json: { notifications: [], unread: 0 } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({
    json: {
      capabilities: { work: true }, tickets,
      attention: [{ ticketId: 't1', title: '修复 CI', question: '允许运行 npm test？', createdAt: iso(1000), options: [{ action: 'approve', label: '允许一次' }] }],
      agents, policy: { allowedExecutors: agents.map(agent => agent.id) },
      projects: [project],
      conversations: [conversation, projectConversation],
      lagent: { name: 'Lagent', executorId: 'model', ready: true, configured: true }
    }
  }));
  await page.route('**/api/mobile/conversations/c1?**', route => route.fulfill({
    json: {
      conversation: {
        ...conversation,
        turns: [{ id: 'turn-1', index: 0, prompt: '修复 CI', mode: 'auto', agentIds: ['claude-code'], runs: [{ ticketId: 't1', agentId: 'claude-code', role: 'answer' }], createdAt: iso(1500) }],
        hasMore: false, nextBefore: null
      },
      tickets
    }
  }));
  await page.route('**/api/mobile/tickets/t1', route => route.fulfill({
    json: { ticket: tickets[0], assignments: [], activity: [], reports: [] }
  }));
  await page.route('**/api/mobile/tickets/t1/files', route => route.fulfill({ json: { files: [] } }));
  await page.route('**/api/mobile/tickets/t1/actions', route => {
    actions.push({ url: route.request().url(), body: route.request().postDataJSON() });
    return route.fulfill({ json: { ticket: tickets[0] } });
  });
  await page.route('**/api/mobile/push/config', route => route.fulfill({ json: { enabled: false, publicKey: '', subscriptions: 0 } }));
  await page.route('**/api/mobile/capabilities', route => route.fulfill({
    json: { tools: [], summary: { total: 0, enabled: 0 }, market: { listings: [], remote: { configured: false, url: '' } } }
  }));
  await page.route('**/api/mobile/devices/**', route => {
    revokes.push(route.request().method());
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto(path);
  return { actions, revokes };
}

test('工作台展示需要你、模板与最近对话，模板可填进输入框', async ({ page }) => {
  const { actions } = await open(page, '/m');
  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '需要你' })).toBeVisible();
  await expect(page.getByText('允许运行 npm test？')).toBeVisible();
  await expect(page.locator('.mob-conv-row').filter({ hasText: '修复 CI' })).toBeVisible();

  await page.getByRole('button', { name: '处理' }).click();
  await expect.poll(() => actions.length).toBe(1);
  expect(actions[0].body).toMatchObject({ action: 'approve' });
  await expect(page.getByRole('status').filter({ hasText: '操作已提交' })).toBeVisible();

  await page.getByRole('button', { name: '写测试' }).click();
  await expect(page.getByLabel('消息')).toHaveValue('为这段代码补充测试');
  await expect(page.getByLabel('消息')).toBeFocused();
});

test('最近对话逐条标出所属工作区', async ({ page }) => {
  await open(page, '/m');
  await expect(page.locator('.mob-conv-row').filter({ hasText: '修复 CI' }).locator('.mob-conv-meta')).toContainText('默认工作区');
  await expect(page.locator('.mob-conv-row').filter({ hasText: '支付页配色' }).locator('.mob-conv-meta')).toContainText('支付重构');
});

test('会话历史从左侧滑出，并按工作区分组', async ({ page }) => {
  await open(page, '/m');
  await page.getByRole('button', { name: '全部' }).click();
  const drawer = page.getByRole('dialog', { name: '会话列表' });
  await expect(drawer).toBeVisible();
  const groups = drawer.locator('.mob-drawer-group');
  await expect(groups).toHaveCount(2);
  await expect(drawer.locator('.mob-drawer-group').filter({ hasText: '默认工作区' })).toHaveCount(1);
  await expect(drawer.locator('.mob-drawer-group').filter({ hasText: '支付重构' })).toHaveCount(1);
  await expect(drawer.getByText('修复 CI')).toBeVisible();
  await expect(drawer.getByText('支付页配色')).toBeVisible();
  await drawer.getByRole('button', { name: '关闭', exact: true }).click();
  await expect(drawer).toHaveCount(0);
});

test('最近对话打开会话并把 conversation 写进深链', async ({ page }) => {
  await open(page, '/m');
  await page.locator('.mob-conv-row').filter({ hasText: '修复 CI' }).click();
  await expect(page.locator('.mob-msg.user').filter({ hasText: '修复 CI' })).toBeVisible();
  await expect(page.locator('.mob-topbar-page')).toHaveText('对话');
  await expect.poll(() => new URL(page.url()).searchParams.get('conversation')).toBe('c1');
});

test('我的把后台通知压成开关说明与条件提示', async ({ page }) => {
  await open(page, '/m?tab=me');
  await expect(page.getByText('任务需要你时即使浏览器在后台也会提醒，只包含标题与摘要。')).toBeVisible();
  await expect(page.getByText('服务端已关闭后台通知（LAGENT_WEB_PUSH=0）。')).toBeVisible();
  await expect(page.locator('.mob-avatar svg')).toBeVisible();
});

test('退出登录只清本机凭证，不撤销设备', async ({ page }) => {
  const { revokes } = await open(page, '/m?tab=me');
  await page.getByRole('button', { name: '退出登录' }).click();
  await expect(page.getByRole('heading', { name: '连接你的指挥台' })).toBeVisible();
  expect(revokes).toHaveLength(0);
});

test('撤销设备会调用 DELETE 并回到配对页', async ({ page }) => {
  const { revokes } = await open(page, '/m?tab=me');
  await page.getByRole('button', { name: '撤销这台设备' }).click();
  await expect.poll(() => revokes.length).toBe(1);
  expect(revokes[0]).toBe('DELETE');
  await expect(page.getByRole('heading', { name: '连接你的指挥台' })).toBeVisible();
});

test('外观切换写入 boot 并在刷新后保持', async ({ page }) => {
  await open(page, '/m?tab=me');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('radio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('radio', { name: '深色' })).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('lagent:appearance:boot:v1') || 'null')?.theme)).toBe('dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('radio', { name: '浅色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('Agents 详情只读，用它开始回到工作台并预选', async ({ page }) => {
  await open(page, '/m?tab=agents');
  await expect(page.getByRole('heading', { name: 'Agents', level: 1 })).toBeVisible();
  await page.locator('.mob-agent-open').filter({ hasText: 'Claude Code' }).click();
  await expect(page.getByRole('heading', { name: 'Claude Code', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-agent-caps').getByText('code', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '用它开始' })).toBeEnabled();
  await page.getByRole('button', { name: '用它开始' }).click();

  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
  await expect(page.getByRole('button', { name: '协作 Agent (1)' })).toBeVisible();
  await expect(page.getByLabel('消息')).toHaveAttribute('placeholder', '描述任务，按分工执行…');
  await expect(page.getByLabel('消息')).toBeFocused();
});
