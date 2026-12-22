import { test, expect, type Page } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

const device = {
  deviceId: 'device-design', deviceToken: 'G'.repeat(43),
  expiresAt: new Date(Date.now() + 86400000).toISOString(), name: '设计规则测试',
  pairedAt: new Date(Date.now() - 3600000).toISOString()
};
const iso = (offset: number) => new Date(Date.now() - offset).toISOString();
const agents = [
  { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['chat'] },
  { id: 'claude-code', name: 'Claude Code', kind: 'cli', status: 'available', capabilities: ['code'] }
];
const tickets = [
  { id: 't1', title: '修复 CI', summary: '测试失败', status: 'working', executor: 'claude-code', createdAt: iso(3000), updatedAt: iso(1000) },
  { id: 't2', title: '补测试', status: 'completed', executor: 'claude-code', createdAt: iso(86400000), updatedAt: iso(86400000) }
];
const conversations = [
  { id: 'c1', title: '修复 CI', goal: '修复 CI', projectId: null, participants: ['claude-code'], status: 'working', turnCount: 1, lastPrompt: '修复 CI', lastMode: 'auto', createdAt: iso(86400000), updatedAt: iso(1000) }
];
const approval = {
  id: 'ap1', ticketId: 't1', kind: 'tool', title: '运行测试', summary: '允许运行 npm test？',
  options: ['allow_once', 'deny'], risk: 'medium', status: 'pending', createdAt: iso(500)
};

async function open(page: Page, path = '/m') {
  await page.addInitScript(value => localStorage.setItem('lagent:mobile:device:v1', JSON.stringify(value)), device);
  await page.addInitScript(() => localStorage.setItem('lagent:appearance:boot:v1', JSON.stringify({ theme: 'light', view: 'concise' })));
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, capabilities: { superagent: true } } }));
  await page.route('**/api/mobile/events', route => route.abort());
  await page.route('**/api/mobile/notifications**', route => route.fulfill({ json: { notifications: [], unread: 0 } }));
  await page.route('**/api/mobile/approvals**', route => route.fulfill({ json: { approvals: [approval] } }));
  await page.route('**/api/mobile/plans', route => route.fulfill({ json: { plans: [{ id: 'plan-1', goal: '发布 2.0', status: 'active', currentStep: 1, totalSteps: 4, updatedAt: iso(1000) }] } }));
  await page.route('**/api/mobile/plans/*', route => route.fulfill({ status: 404, json: { error: '计划不存在', code: 'PLAN_NOT_FOUND' } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({
    json: {
      capabilities: { work: true }, tickets,
      attention: [{ ticketId: 't1', title: '修复 CI', question: '允许运行 npm test？', createdAt: iso(600), options: [{ action: 'approve', label: '允许一次' }] }],
      agents, policy: { allowedExecutors: agents.map(item => item.id) },
      projects: [], conversations,
      plans: [{ id: 'plan-1', goal: '发布 2.0', status: 'active', currentStep: 1, totalSteps: 4 }],
      lagent: { name: 'Lagent', executorId: 'model', ready: true, configured: true }
    }
  }));
  await page.route('**/api/mobile/conversations/c1?**', route => route.fulfill({
    json: {
      conversation: {
        ...conversations[0],
        turns: [{ id: 'turn-1', index: 0, prompt: '修复 CI', mode: 'auto', agentIds: ['claude-code'], runs: [{ ticketId: 't1', agentId: 'claude-code', role: 'answer' }], createdAt: iso(2000) }],
        hasMore: false, nextBefore: null
      },
      tickets
    }
  }));
  await page.route('**/api/mobile/tickets/t1', route => route.fulfill({
    json: { ticket: tickets[0], assignments: [], activity: [{ kind: 'thought', text: '先看失败用例', at: iso(900) }], reports: [] }
  }));
  await page.route('**/api/mobile/tickets/t1/files', route => route.fulfill({ json: { files: [] } }));
  await page.goto(path);
}

const box = (page: Page, selector: string) => page.locator(selector).first().evaluate(element => {
  const rect = element.getBoundingClientRect();
  return { left: rect.left, right: rect.right, top: rect.top, width: rect.width, height: rect.height };
});

test('四条规则令牌生效：间距刻度、两种字体分工、海盐蓝灰三强调色、共用左缘', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();

  const tokens = await page.locator('.mob-ia').first().evaluate(element => {
    const style = getComputedStyle(element);
    const read = (name: string) => style.getPropertyValue(name).trim();
    return {
      spaces: ['--m-space-1', '--m-space-2', '--m-space-3', '--m-space-4', '--m-space-5', '--m-space-6'].map(read),
      sans: read('--m-font-sans'), mono: read('--m-font-mono'),
      accent: read('--sa-accent'), accent2nd: read('--sa-accent-2nd'), accent3rd: read('--sa-accent-3rd'),
      touch: read('--m-touch'), row: read('--m-row')
    };
  });
  expect(tokens.spaces).toEqual(['4px', '8px', '12px', '16px', '24px', '32px']);
  expect(tokens.sans).toContain('system-ui');
  expect(tokens.mono).toContain('IBM Plex Mono');
  expect(tokens.accent).toMatch(/#2c628a|rgb\(44, 98, 138\)/i);
  expect(tokens.accent2nd).toMatch(/#3f6b5c|rgb\(63, 107, 92\)/i);
  expect(tokens.accent3rd).toMatch(/#7a5f86|rgb\(122, 95, 134\)/i);
  expect(tokens.touch).toBe('44px');
  expect(tokens.row).toBe('52px');

  // 间距刻度：页面外边距只用 16 / 24，落地页区块间隔 24，区块内间隔 12。
  const pageStyle = await page.locator('.mob-chat-body').first().evaluate(element => {
    const style = getComputedStyle(element);
    return { top: style.paddingTop, left: style.paddingLeft, right: style.paddingRight, bottom: style.paddingBottom };
  });
  expect(pageStyle).toEqual({ top: '16px', left: '16px', right: '16px', bottom: '16px' });
  expect(await page.locator('.mob-home').evaluate(element => getComputedStyle(element).rowGap)).toBe('24px');
  expect(await page.locator('.mob-home-section').first().evaluate(element => getComputedStyle(element).rowGap)).toBe('12px');

  // 两种字体分工：标题与正文用无衬线，数字用等宽 + tabular-nums。
  const typography = await page.evaluate(() => {
    const sans = getComputedStyle(document.querySelector('.mob-ia')!).getPropertyValue('--m-font-sans').trim();
    const mono = getComputedStyle(document.querySelector('.mob-ia')!).getPropertyValue('--m-font-mono').trim();
    const heading = getComputedStyle(document.querySelector('.mob-home-head h1')!);
    const number = getComputedStyle(document.querySelector('.mob-conv-meta time.mob-num')!);
    const body = getComputedStyle(document.querySelector('.mob-lead')!);
    return {
      sans, mono,
      heading: heading.fontFamily, body: body.fontFamily,
      number: number.fontFamily, numberVariant: number.fontVariantNumeric
    };
  });
  expect(typography.heading).toBe(typography.sans);
  expect(typography.body).toBe(typography.sans);
  expect(typography.number).toBe(typography.mono);
  expect(typography.numberVariant).toContain('tabular-nums');

  // 主操作与激活态共用主强调色：主按钮底色与激活态底栏图标颜色一致。
  const primaryBackground = await page.locator('.mob-primary').first().evaluate(element => getComputedStyle(element).backgroundColor);
  const activeNavColor = await page.locator('.mob-nav button.active svg').first().evaluate(element => getComputedStyle(element).color);
  expect(activeNavColor).toBe(primaryBackground);
  // 普通正文保持低饱和度蓝灰墨色（r/g/b 接近）。
  const neutral = await page.locator('.mob-lead').evaluate(element => getComputedStyle(element).color.match(/\d+/g)!.slice(0, 3).map(Number));
  expect(Math.max(...neutral) - Math.min(...neutral)).toBeLessThanOrEqual(32);

  // 共用左缘：头部、卡片、列表行与顶栏标题全部落在 16px 左缘上。
  for (const selector of ['.mob-home-head h1', '.mob-attention', '.mob-conv-row', '.mob-chat-head .mob-icon']) {
    const rect = await box(page, selector);
    expect(Math.round(rect.left), selector).toBe(16);
  }
  const nav = await page.locator('.mob-nav').evaluate(element => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return { height: rect.height, bottom: rect.bottom, viewport: window.innerHeight, paddingBottom: style.paddingBottom };
  });
  expect(nav.height).toBeGreaterThanOrEqual(44);
  expect(Math.round(nav.bottom)).toBe(nav.viewport);

  // 触控目标不小于 44。
  const template = await page.getByRole('button', { name: '写测试' }).evaluate(element => element.getBoundingClientRect().height);
  expect(template).toBeGreaterThanOrEqual(44);
  const icon = await page.getByRole('button', { name: '更多操作' }).evaluate(element => element.getBoundingClientRect().height);
  expect(icon).toBeGreaterThanOrEqual(44);
});

test('运行、详情、我的与对话页共用 16px 左缘且右侧贴边，对话/详情隐藏底栏', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();

  // 运行页。
  await page.locator('.mob-nav').getByRole('button', { name: '运行' }).click();
  await expect(page.getByRole('heading', { name: '运行', level: 1 })).toBeVisible();
  for (const selector of ['.mob-topbar-title', '.mob-run-row', '.mob-plan-card']) {
    const rect = await box(page, selector);
    expect(Math.round(rect.left), selector).toBe(16);
  }
  for (const selector of ['.mob-run-row', '.mob-plan-card']) {
    const rect = await box(page, selector);
    expect(Math.round(rect.right), selector).toBe(374);
  }
  const topbar = await box(page, '.mob-topbar');
  expect(topbar.height).toBeGreaterThanOrEqual(52);
  const runRow = await box(page, '.mob-run-row');
  expect(runRow.height).toBeGreaterThanOrEqual(52);

  // 详情页：无底栏，返回按钮 44 触控，返回后底栏恢复。
  await page.locator('.mob-run-row').filter({ hasText: '修复 CI' }).click();
  await expect(page.getByRole('heading', { name: '任务详情', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-nav')).toHaveCount(0);
  await expect(page.locator('.mob-shell')).not.toHaveClass(/has-nav/);
  const back = await page.getByRole('button', { name: '返回' }).evaluate(element => element.getBoundingClientRect());
  expect(back.width).toBeGreaterThanOrEqual(44);
  expect(back.height).toBeGreaterThanOrEqual(44);
  const detail = await box(page, '.mob-detail h1');
  expect(Math.round(detail.left)).toBe(16);
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.locator('.mob-nav')).toBeVisible();

  // 我的页。
  await page.locator('.mob-nav').getByRole('button', { name: '我的' }).click();
  await expect(page.getByRole('heading', { name: '我的', level: 1 })).toBeVisible();
  for (const selector of ['.mob-me-card', '.mob-me-row']) {
    const rect = await box(page, selector);
    expect(Math.round(rect.left), selector).toBe(16);
    expect(Math.round(rect.right), selector).toBe(374);
  }
  const meRow = await box(page, '.mob-me-row');
  expect(meRow.height).toBeGreaterThanOrEqual(52);
  const leadingIcon = await page.locator('.mob-me-icon').first().evaluate(element => element.getBoundingClientRect().width);
  expect(leadingIcon).toBeGreaterThanOrEqual(20);

  // 我的子页隐藏底栏。
  await page.getByRole('button', { name: /外观/ }).click();
  await expect(page.getByRole('heading', { name: '外观', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-nav')).toHaveCount(0);
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.locator('.mob-nav')).toBeVisible();

  // 工作台 → 打开历史会话：隐藏底栏，头部左缘仍为 16。
  await page.locator('.mob-nav').getByRole('button', { name: '工作台' }).click();
  await page.locator('.mob-conv-row').filter({ hasText: '修复 CI' }).click();
  await expect(page.locator('.mob-chat')).toBeVisible();
  await expect(page.locator('.mob-nav')).toHaveCount(0);
  for (const selector of ['.mob-chat-head .mob-icon', '.mob-chat-head .mob-chat-title']) {
    const rect = await box(page, selector);
    const expected = selector.includes('mob-icon') ? 16 : null;
    if (expected !== null) expect(Math.round(rect.left), selector).toBe(expected);
  }
  const body = await box(page, '.mob-chat-body');
  expect(Math.round(body.left)).toBe(0);
  const composer = await box(page, '.mob-composer-bar');
  expect(Math.round(composer.left)).toBe(0);
  expect(Math.round(composer.right)).toBe(390);
});

test('360/390/430 手机与 768 平板、明暗主题下各主页面都不横向溢出', async ({ page }) => {
  await open(page);
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  const viewports = [
    { width: 360, height: 800 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 768, height: 1024 }
  ];
  for (const { width, height } of viewports) {
    await page.setViewportSize({ width, height });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      const nav = page.locator('.mob-nav');
      if (!(await nav.isVisible())) {
        if (await page.getByRole('button', { name: '返回工作台' }).isVisible()) await page.getByRole('button', { name: '返回工作台' }).click();
      }
      await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
      expect(await noOverflow(), `home ${width} ${theme}`).toBe(true);
      for (const tab of ['需要你', '运行', '我的']) {
        await nav.getByRole('button', { name: new RegExp(tab) }).click();
        await expect(page.locator('.mob-topbar-title')).toBeVisible();
        expect(await noOverflow(), `${tab} ${width} ${theme}`).toBe(true);
      }
      await page.locator('.mob-nav').getByRole('button', { name: '工作台' }).click();
      await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
    }
  }
});
