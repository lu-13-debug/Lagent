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
const attention = [{ ticketId: 't1', title: '修复 CI', question: '允许运行 npm test？', createdAt: iso(1000), options: [{ action: 'approve', label: '允许一次' }] }];
const approval = {
  id: 'ap1', ticketId: 't1', kind: 'tool', title: '运行测试', summary: '允许运行 npm test？',
  options: ['allow_once', 'deny'], risk: 'medium', status: 'pending', createdAt: iso(1000)
};
const conversation = {
  id: 'c1', title: '修复 CI', goal: '修复 CI', projectId: null, participants: ['claude-code'],
  status: 'working', turnCount: 1, lastPrompt: '修复 CI', lastMode: 'auto', createdAt: iso(day), updatedAt: iso(1000)
};
const project = { id: 'p1', name: '支付重构', path: 'D:\\work\\pay' };
const projectConversation = {
  id: 'c2', title: '支付页配色', goal: '支付页配色', projectId: 'p1', participants: ['codex'],
  status: 'completed', turnCount: 2, lastPrompt: '支付页配色', lastMode: 'auto', createdAt: iso(day * 2), updatedAt: iso(2000)
};

type OpenOptions = { offline?: 'disabled' | 'enabled'; seedOffline?: unknown[] };

async function open(page: Page, path: string, options: OpenOptions = {}) {
  const actions: { url: string; body: unknown }[] = [];
  const decisions: { url: string; body: unknown }[] = [];
  const revokes: string[] = [];
  const syncs: unknown[] = [];
  await page.addInitScript(value => localStorage.setItem('lagent:mobile:device:v1', JSON.stringify(value)), device);
  if (options.seedOffline) {
    await page.addInitScript(value => localStorage.setItem('lagent:mobile:offline:v1', JSON.stringify(value)), options.seedOffline);
  }
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, capabilities: { superagent: true } } }));
  await page.route('**/api/mobile/events', route => route.abort());
  await page.route('**/api/mobile/notifications**', route => route.fulfill({ json: { notifications: [], unread: 0 } }));
  let approvalState = { ...approval, status: 'pending' as string, decision: '' as string };
  await page.route('**/api/mobile/approvals**', route => {
    const request = route.request();
    if (request.method() === 'POST') {
      const body = request.postDataJSON();
      decisions.push({ url: request.url(), body });
      approvalState = { ...approvalState, status: 'resolved', decision: body.decision };
      return route.fulfill({ json: { approval: approvalState } });
    }
    return route.fulfill({ json: { approvals: [approvalState] } });
  });
  await page.route('**/api/mobile/offline', route => {
    const enabled = options.offline === 'enabled';
    return route.fulfill({ json: { enabled, queueOnly: true, counts: { pending: enabled ? 1 : 0, delivered: enabled ? 2 : 0, discarded: 0 }, limits: { pending: 100, batch: 50 } } });
  });
  await page.route('**/api/mobile/offline/queue**', route => route.fulfill({
    json: {
      enabled: options.offline === 'enabled',
      items: options.offline === 'enabled' ? [{ id: 'q1', clientId: 'local-1', type: 'note', text: '离线记一下', projectId: '', status: 'pending' }] : [],
      total: options.offline === 'enabled' ? 1 : 0
    }
  }));
  await page.route('**/api/mobile/offline/sync', route => {
    syncs.push(route.request().postDataJSON());
    return route.fulfill({ json: { enabled: true, accepted: [{ index: 0, item: {} }], duplicates: [], rejected: [], queueOnly: true } });
  });
  await page.route('**/api/mobile/plans', route => route.fulfill({ json: { plans: [] } }));
  await page.route('**/api/mobile/plans/*', route => route.fulfill({ status: 404, json: { error: '计划不存在', code: 'PLAN_NOT_FOUND' } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({
    json: {
      capabilities: { work: true }, tickets, attention,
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
  return { actions, decisions, revokes, syncs };
}

test('工作台展示审批中心的需要你、模板与最近对话，模板可填进输入框', async ({ page }) => {
  const { decisions } = await open(page, '/m');
  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '需要你' })).toBeVisible();
  await expect(page.locator('.mob-attention')).toHaveCount(1);
  await expect(page.locator('.mob-attention').getByText('运行测试')).toBeVisible();
  await expect(page.getByText('允许运行 npm test？')).toBeVisible();
  await expect(page.locator('.mob-conv-row').filter({ hasText: '修复 CI' })).toBeVisible();

  await page.locator('.mob-attention').getByRole('button', { name: '允许一次' }).click();
  await expect.poll(() => decisions.length).toBe(1);
  expect(decisions[0].url).toContain('/api/mobile/approvals/ap1/decision');
  expect(decisions[0].body).toEqual({ decision: 'allow_once' });
  await expect(page.getByRole('status').filter({ hasText: '已提交：允许一次' })).toBeVisible();
  await expect(page.locator('.mob-attention')).toHaveCount(0);

  await page.getByRole('button', { name: '写测试' }).click();
  await expect(page.getByLabel('消息')).toHaveValue('为这段代码补充测试');
  await expect(page.getByLabel('消息')).toBeFocused();
});

test('最近对话逐条标出所属工作区', async ({ page }) => {
  await open(page, '/m');
  await expect(page.locator('.mob-conv-row').filter({ hasText: '修复 CI' }).locator('.mob-conv-meta')).toContainText('默认工作区');
  await expect(page.locator('.mob-conv-row').filter({ hasText: '支付页配色' }).locator('.mob-conv-meta')).toContainText('支付重构');
});

test('抽屉可用返回键关闭', async ({ page }) => {
  await open(page, '/m');
  await page.getByRole('button', { name: '打开导航' }).click();
  const drawer = page.getByRole('dialog', { name: '导航菜单' });
  await expect(drawer).toBeVisible();
  await page.goBack();
  await expect(drawer).toHaveCount(0);
});

test('抽屉只保留对话、工作文件夹与我的入口', async ({ page }) => {
  await open(page, '/m');
  await page.getByRole('button', { name: '打开导航' }).click();
  const drawer = page.getByRole('dialog', { name: '导航菜单' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('对话', { exact: true })).toBeVisible();
  await expect(drawer.getByText('工作文件夹', { exact: true })).toBeVisible();
  await expect(drawer.getByRole('button', { name: '新对话' })).toBeVisible();
  await expect(drawer.getByRole('button', { name: '查看全部' })).toBeVisible();
  await expect(drawer.locator('.mob-drawer-workspace-label').filter({ hasText: '默认工作区' })).toHaveCount(1);
  await expect(drawer.locator('.mob-drawer-workspace-label').filter({ hasText: '支付重构' })).toHaveCount(1);
  await expect(drawer.getByRole('button', { name: '运行' })).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: 'Agents' })).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: '设置' })).toHaveCount(0);
  await expect(drawer.getByRole('button', { name: /我的手机/ })).toBeVisible();
  await drawer.getByRole('button', { name: '我的', exact: true }).click();
  await expect(page.getByRole('heading', { name: '我的', level: 1 })).toBeVisible();
});

test('抽屉里点会话会打开会话并写进深链', async ({ page }) => {
  await open(page, '/m');
  await page.getByRole('button', { name: '打开导航' }).click();
  const drawer = page.getByRole('dialog', { name: '导航菜单' });
  await drawer.getByRole('button', { name: /修复 CI/ }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page.locator('.mob-msg.user').filter({ hasText: '修复 CI' })).toBeVisible();
  await expect(page.locator('.mob-chat')).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('conversation')).toBe('c1');
});

test('抽屉里点工作文件夹会切换工作区并开新会话', async ({ page }) => {
  await open(page, '/m');
  await page.getByRole('button', { name: '打开导航' }).click();
  const drawer = page.getByRole('dialog', { name: '导航菜单' });
  await drawer.getByRole('button', { name: '支付重构' }).click();
  await expect(drawer).toHaveCount(0);
  await expect(page.getByRole('button', { name: '本次对话设置' })).toContainText('支付重构');
  await expect(page.locator('.mob-msg.user')).toHaveCount(0);
});

test('查看全部进入完整对话历史并按工作区分组', async ({ page }) => {
  await open(page, '/m');
  await page.getByRole('button', { name: '全部', exact: true }).click();
  await expect(page.getByRole('heading', { name: '全部对话', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: '默认工作区' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '支付重构' })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('history')).toBe('1');
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('history')).toBeNull();
});

test('最近对话打开会话并把 conversation 写进深链', async ({ page }) => {
  await open(page, '/m');
  await page.locator('.mob-conv-row').filter({ hasText: '修复 CI' }).click();
  await expect(page.locator('.mob-msg.user').filter({ hasText: '修复 CI' })).toBeVisible();
  await expect(page.locator('.mob-chat')).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('conversation')).toBe('c1');
});

test('我的首页进入账户子页、返回，并记录 URL', async ({ page }) => {
  await open(page, '/m?tab=me');
  await expect(page.getByRole('heading', { name: '我的', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-me-row').filter({ hasText: '能力' })).toBeVisible();
  await page.getByRole('button', { name: '账户与设备', exact: true }).click();
  await expect(page.getByRole('heading', { name: '账户与设备', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('account');
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.getByRole('heading', { name: '我的', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBeNull();
});

test('我的子页可用返回键回到首页', async ({ page }) => {
  await open(page, '/m?tab=me');
  await page.getByRole('button', { name: /外观/ }).click();
  await expect(page.getByRole('heading', { name: '外观', level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: '我的', level: 1 })).toBeVisible();
});

test('旧参数 ?mobile=0 归一化到新 5 tab 工作台', async ({ page }) => {
  await open(page, '/m?mobile=0');
  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
  await expect(page.locator('.mob-nav').getByRole('button')).toHaveCount(5);
  await expect.poll(() => new URL(page.url()).searchParams.has('mobile')).toBe(false);
});

test('我的把后台通知压成开关说明与条件提示', async ({ page }) => {
  await open(page, '/m?tab=me');
  await page.getByRole('button', { name: /通知与推送/ }).click();
  await expect(page.getByRole('heading', { name: '通知与推送', level: 1 })).toBeVisible();
  await expect(page.getByText('任务需要你时即使浏览器在后台也会提醒，只包含标题与摘要。')).toBeVisible();
  await expect(page.getByText('服务端已关闭后台通知（LAGENT_WEB_PUSH=0）。')).toBeVisible();
  await expect(page.locator('.mob-online')).toBeVisible();
});

test('退出登录只清本机凭证，不撤销设备', async ({ page }) => {
  const { revokes } = await open(page, '/m?tab=me');
  await page.getByRole('button', { name: /退出登录/ }).click();
  await expect(page.getByRole('heading', { name: '退出登录', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '连接你的指挥台' })).toBeVisible();
  expect(revokes).toHaveLength(0);
});

test('撤销设备需要二次确认，确认后调用 DELETE 并回到配对页', async ({ page }) => {
  const { revokes } = await open(page, '/m?tab=me');
  await page.getByRole('button', { name: '账户与设备', exact: true }).click();
  await page.getByRole('button', { name: '撤销这台设备' }).click();
  const confirm = page.getByRole('dialog', { name: '撤销这台设备' });
  await expect(confirm).toBeVisible();
  expect(revokes).toHaveLength(0);
  await confirm.getByRole('button', { name: '撤销设备' }).click();
  await expect.poll(() => revokes.length).toBe(1);
  expect(revokes[0]).toBe('DELETE');
  await expect(page.getByRole('heading', { name: '连接你的指挥台' })).toBeVisible();
});

test('外观切换写入 boot 并在刷新后保持', async ({ page }) => {
  await open(page, '/m?tab=me');
  await page.getByRole('button', { name: /外观/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('radio', { name: '浅色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByRole('radio', { name: '浅色' })).toHaveAttribute('aria-checked', 'true');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('lagent:appearance:boot:v1') || 'null')?.theme)).toBe('light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByRole('heading', { name: '外观', level: 1 })).toBeVisible();
  await page.getByRole('radio', { name: '深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('离线速记展示本机队列、可手动同步并清空', async ({ page }) => {
  const seed = [{ clientId: 'local-1', type: 'note', text: '离线记一下', projectId: '', createdAt: iso(1000) }];
  const { syncs } = await open(page, '/m?tab=me&page=offline', { offline: 'enabled', seedOffline: seed });
  await expect(page.getByRole('heading', { name: '离线速记', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-offline-item').getByText('离线记一下')).toBeVisible();
  await expect(page.locator('.mob-offline-stats strong').first()).toHaveText('1');
  await page.getByRole('button', { name: '立即同步' }).click();
  await expect.poll(() => syncs.length).toBe(1);
  expect(syncs[0]).toMatchObject({ items: [{ clientId: 'local-1', text: '离线记一下' }] });
  await expect(page.getByText('本机没有待同步的离线速记')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: '已同步 1 条离线速记' })).toBeVisible();
});

test('Agents 详情只读，用它开始回到工作台并预选', async ({ page }) => {
  await open(page, '/m?tab=agents');
  await expect(page.getByRole('heading', { name: 'Agents', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('agents');
  await expect.poll(() => new URL(page.url()).searchParams.get('tab')).toBe('me');
  await page.locator('.mob-agent-open').filter({ hasText: 'Claude Code' }).click();
  await expect(page.getByRole('heading', { name: 'Claude Code', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-agent-caps').getByText('code', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '用它开始' })).toBeEnabled();
  await page.getByRole('button', { name: '用它开始' }).click();

  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
  await expect(page.getByRole('button', { name: '本次对话设置' })).toContainText('多 Agent (1)');
  await expect(page.getByLabel('消息')).toHaveAttribute('placeholder', '描述任务，按分工执行…');
  await expect(page.getByLabel('消息')).toBeFocused();
});

test('360/375/390 宽度与明暗主题都不横向溢出', async ({ page }) => {
  await open(page, '/m');
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  for (const width of [360, 375, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await noOverflow()).toBe(true);
    await page.getByRole('button', { name: '打开导航' }).click();
    const drawer = page.getByRole('dialog', { name: '导航菜单' });
    await expect(drawer).toBeVisible();
    expect(await noOverflow()).toBe(true);
    await drawer.getByRole('button', { name: '关闭导航' }).last().click();
    await expect(drawer).toHaveCount(0);

    await page.locator('.mob-nav').getByRole('button', { name: '我的' }).click();
    await expect(page.getByRole('heading', { name: '我的', level: 1 })).toBeVisible();
    expect(await noOverflow()).toBe(true);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    expect(await noOverflow()).toBe(true);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
    await page.locator('.mob-nav').getByRole('button', { name: '工作台' }).click();
  }
});
