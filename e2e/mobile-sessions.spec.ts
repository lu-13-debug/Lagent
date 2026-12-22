import { test, expect, type Page } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

const device = {
  deviceId: 'device-sessions', deviceToken: 'S'.repeat(43),
  expiresAt: new Date(Date.now() + 86400000).toISOString(), name: '会话测试',
  pairedAt: new Date(Date.now() - 3600000).toISOString()
};
const iso = (offset: number) => new Date(Date.now() - offset).toISOString();

function session(overrides: Record<string, unknown>) {
  return {
    id: 's1', agentId: 'claude-code', agentName: 'Claude Code', title: '修复登录',
    projectName: 'Lagent 仓库', status: 'running', phase: 'thinking', model: 'sonnet',
    messageCount: 4, lastMessagePreview: '正在处理登录页', createdAt: iso(7200000), updatedAt: iso(60000),
    tokens: { in: 1200, out: 300, cacheRead: 0, cacheWrite: 0, total: 1500 },
    capabilities: { messages: true, resume: true, modelSwitch: false },
    progress: { phase: 'thinking', lastActivityAt: iso(60000), signals: [] },
    archived: false,
    ...overrides
  };
}

const baseSessions = [
  session({}),
  session({
    id: 's2', agentId: 'codex', agentName: 'Codex CLI', title: '重构支付', projectName: '支付重构',
    status: 'idle', phase: 'idle', messageCount: 2, lastMessagePreview: '重构进行中', updatedAt: iso(120000),
    tokens: { in: 800, out: 200, cacheRead: 0, cacheWrite: 0, total: 1000 }
  }),
  session({
    id: 's3', agentId: 'claude-code', agentName: 'Claude Code', title: '旧版迁移', projectName: 'Lagent 仓库',
    status: 'ended', phase: 'done', messageCount: 6, lastMessagePreview: '迁移完成', updatedAt: iso(86400000), archived: true,
    tokens: { in: 4000, out: 900, cacheRead: 0, cacheWrite: 0, total: 4900 }
  })
];

const messagesOf: Record<string, Record<string, unknown>[]> = {
  s1: [
    { role: 'user', kind: 'text', text: '登录页为什么失败？', ts: iso(70000) },
    { role: 'assistant', kind: 'thinking', text: '先看测试日志', ts: iso(68000) },
    { role: 'assistant', kind: 'text', text: '我先跑一下测试。', ts: iso(65000) },
    { role: 'tool', kind: 'tool', text: 'npm test', ts: iso(60000), toolName: 'bash' },
    { role: 'tool', kind: 'result', text: 'FAIL login.spec.ts', ts: iso(59000), toolName: 'bash' },
    { role: 'assistant', kind: 'text', text: '定位到登录页缺少兜底。', ts: iso(55000) }
  ],
  s2: [{ role: 'user', kind: 'text', text: '继续', ts: iso(120000) }],
  s3: [{ role: 'user', kind: 'text', text: '迁移旧版', ts: iso(86400000) }]
};

type Options = { enabled?: boolean; archive?: boolean; failOnce?: boolean };

async function open(page: Page, path = '/m?tab=sessions', options: Options = {}) {
  const enabled = options.enabled !== false;
  const archive = options.archive !== false;
  let sessions = baseSessions.map(item => ({ ...item }));
  const listUrls: string[] = [];
  const archiveCalls: { url: string; body: unknown }[] = [];
  let failures = options.failOnce ? 1 : 0;
  await page.addInitScript(value => localStorage.setItem('lagent:mobile:device:v1', JSON.stringify(value)), device);
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, capabilities: { superagent: true } } }));
  await page.route('**/api/mobile/events', route => route.abort());
  await page.route('**/api/mobile/notifications**', route => route.fulfill({ json: { notifications: [], unread: 0 } }));
  await page.route('**/api/mobile/approvals**', route => route.fulfill({ json: { approvals: [] } }));
  await page.route('**/api/mobile/plans', route => route.fulfill({ json: { plans: [] } }));
  await page.route('**/api/mobile/plans/*', route => route.fulfill({ status: 404, json: { error: '计划不存在', code: 'PLAN_NOT_FOUND' } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({
    json: {
      capabilities: { work: true }, tickets: [], attention: [],
      agents: [{ id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['chat'] }],
      policy: { allowedExecutors: ['model'] }, conversations: [],
      lagent: { name: 'Lagent', executorId: 'model', ready: true, configured: true }
    }
  }));
  await page.route('**/api/mobile/agent-sessions**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (failures > 0) {
      failures -= 1;
      return route.fulfill({ status: 500, json: { error: '本地会话索引正在重建' } });
    }
    if (!enabled) return route.fulfill({ json: { enabled: false, sessions: [], total: 0 } });
    if (request.method() === 'POST') {
      const match = url.pathname.match(/\/agent-sessions\/([^/]+)\/archive$/);
      if (match) {
        const id = decodeURIComponent(match[1]);
        const body = request.postDataJSON() as { archived: boolean };
        archiveCalls.push({ url: request.url(), body });
        sessions = sessions.map(item => item.id === id ? { ...item, archived: body.archived } : item);
        return route.fulfill({ json: { sessionId: id, archived: body.archived, archivedAt: body.archived ? iso(1000) : null } });
      }
    }
    const messagesMatch = url.pathname.match(/\/agent-sessions\/([^/]+)\/messages$/);
    if (messagesMatch) {
      const id = decodeURIComponent(messagesMatch[1]);
      const messages = messagesOf[id] || [];
      return route.fulfill({ json: { enabled: true, session: sessions.find(item => item.id === id), messages, total: messages.length, truncated: false } });
    }
    listUrls.push(request.url());
    const status = url.searchParams.get('status') || '';
    const agent = url.searchParams.get('agent') || '';
    const project = url.searchParams.get('project') || '';
    const q = (url.searchParams.get('q') || '').toLowerCase();
    const archived = url.searchParams.get('archived') || 'exclude';
    const base = sessions.filter(item =>
      (!status || item.status === status)
      && (!agent || item.agentId === agent)
      && (!project || item.projectName === project)
      && (!q || `${item.title} ${item.projectName} ${item.lastMessagePreview}`.toLowerCase().includes(q)));
    const archivedTotal = base.filter(item => item.archived).length;
    const filtered = base.filter(item => archived === 'all' ? true : archived === 'only' ? item.archived : !item.archived);
    return route.fulfill({
      json: archive
        ? { enabled: true, sessions: filtered, total: filtered.length, archivedTotal, archiveFilter: archived, generatedAt: iso(0) }
        : { enabled: true, sessions: filtered.map(({ archived: _archived, ...rest }) => rest), total: filtered.length, generatedAt: iso(0) }
    });
  });
  await page.goto(path);
  return { listUrls, archiveCalls };
}

test('外部会话未开启时给出环境变量说明', async ({ page }) => {
  await open(page, '/m?tab=sessions', { enabled: false });
  await expect(page.getByRole('heading', { name: '会话', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { name: '外部会话未开启' })).toBeVisible();
  await expect(page.locator('.mob-ext-off code')).toHaveText('LAGENT_EXTERNAL_SESSIONS=1');
});

test('搜索防抖 300ms，状态/Agent/项目/归档筛选都带上查询参数', async ({ page }) => {
  const { listUrls } = await open(page);
  await expect(page.getByRole('heading', { name: '会话', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-ext-item')).toHaveCount(2);
  await expect(page.locator('.mob-ext-item').filter({ hasText: '修复登录' })).toHaveAttribute('class', /mob-ext-item/);
  await expect(page.getByRole('button', { name: '已归档 1' })).toBeVisible();

  const input = page.getByLabel('搜索外部会话');
  await input.fill('登录');
  await page.waitForTimeout(120);
  expect(listUrls.some(url => url.includes('q='))).toBe(false);
  await expect(page.locator('.mob-ext-item')).toHaveCount(1);
  await expect(page.locator('.mob-ext-item').filter({ hasText: '修复登录' })).toBeVisible();
  await expect.poll(() => listUrls.some(url => new URL(url).searchParams.get('q') === '登录')).toBe(true);
  await input.fill('');
  await expect(page.locator('.mob-ext-item')).toHaveCount(2);

  await page.getByRole('tab', { name: '运行中' }).click();
  await expect(page.locator('.mob-ext-item')).toHaveCount(1);
  await expect.poll(() => listUrls[listUrls.length - 1]).toContain('status=running');

  await page.getByRole('tab', { name: '全部' }).click();
  await expect(page.locator('.mob-ext-item')).toHaveCount(2);
  await page.getByRole('group', { name: '按 Agent 筛选' }).getByRole('button', { name: 'Codex CLI' }).click();
  await expect(page.locator('.mob-ext-item')).toHaveCount(1);
  await expect(page.locator('.mob-ext-item').filter({ hasText: '重构支付' })).toBeVisible();
  expect(new URL(listUrls[listUrls.length - 1]).searchParams.get('agent')).toBe('codex');

  await page.getByRole('group', { name: '按 Agent 筛选' }).getByRole('button', { name: '全部 Agent' }).click();
  await page.getByRole('group', { name: '按项目筛选' }).getByRole('button', { name: '支付重构' }).click();
  await expect(page.locator('.mob-ext-item')).toHaveCount(1);
  expect(new URL(listUrls[listUrls.length - 1]).searchParams.get('project')).toBe('支付重构');

  await page.getByRole('group', { name: '按项目筛选' }).getByRole('button', { name: '全部项目' }).click();
  await page.getByRole('button', { name: '已归档 1' }).click();
  await expect(page.locator('.mob-ext-item')).toHaveCount(1);
  await expect(page.locator('.mob-ext-item').filter({ hasText: '旧版迁移' })).toContainText('已归档');
  expect(new URL(listUrls[listUrls.length - 1]).searchParams.get('archived')).toBe('only');

  await page.getByRole('button', { name: '未归档' }).click();
  await expect(page.locator('.mob-ext-item')).toHaveCount(2);
  expect(new URL(listUrls[listUrls.length - 1]).searchParams.get('archived')).toBe('exclude');
});

test('会话详情折叠工具组、只看对话，并可归档回列表', async ({ page }) => {
  const { archiveCalls } = await open(page);
  await page.locator('.mob-ext-item').filter({ hasText: '修复登录' }).click();
  await expect(page.getByRole('heading', { name: '修复登录', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-kicker')).toContainText('Claude Code · 运行中');
  await expect(page.locator('.mob-ext-stats')).toContainText('1,500');
  await expect(page.getByText('登录页为什么失败？')).toBeVisible();

  const toolHead = page.getByRole('button', { name: /工具调用 · bash/ });
  await expect(page.locator('.mob-ext-tool-head')).toHaveCount(2);
  await expect(page.getByRole('button', { name: '思考过程' })).toBeVisible();
  await expect(toolHead).toContainText('工具调用 · bash');
  await expect(toolHead.locator('.mob-num')).toHaveText('2');
  await expect(page.locator('.mob-ext-tool-body')).toHaveCount(0);
  await toolHead.click();
  await expect(page.locator('.mob-ext-tool-body pre')).toHaveCount(2);
  await expect(page.locator('.mob-ext-tool-body')).toContainText('FAIL login.spec.ts');

  await page.getByRole('switch', { name: '只看对话' }).click();
  await expect(page.locator('.mob-ext-tool-group')).toHaveCount(0);
  await expect(page.getByText('登录页为什么失败？')).toBeVisible();
  await expect(page.getByText('定位到登录页缺少兜底。')).toBeVisible();
  await expect(page.locator('.mob-ext-insight')).toContainText('仅看对话');

  await page.getByRole('button', { name: '归档会话' }).click();
  await expect.poll(() => archiveCalls.length).toBe(1);
  expect(archiveCalls[0].body).toEqual({ archived: true });
  await expect(page.getByRole('status').filter({ hasText: '会话已归档' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '会话', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-ext-item').filter({ hasText: '修复登录' })).toHaveCount(0);
  await expect(page.locator('.mob-ext-item').filter({ hasText: '重构支付' })).toBeVisible();
  await expect(page.getByRole('button', { name: '已归档 2' })).toBeVisible();
});

test('已归档会话可以取消归档', async ({ page }) => {
  const { archiveCalls } = await open(page);
  await page.getByRole('button', { name: '已归档 1' }).click();
  await page.locator('.mob-ext-item').filter({ hasText: '旧版迁移' }).click();
  await expect(page.getByRole('heading', { name: '旧版迁移', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-kicker')).toContainText('已归档');
  await page.getByRole('button', { name: '取消归档' }).click();
  await expect.poll(() => archiveCalls.length).toBe(1);
  expect(archiveCalls[0].body).toEqual({ archived: false });
  await expect(page.getByRole('status').filter({ hasText: '已取消归档' })).toBeVisible();
  await page.getByRole('button', { name: '未归档' }).click();
  await expect(page.locator('.mob-ext-item').filter({ hasText: '旧版迁移' })).toBeVisible();
  await expect(page.locator('.mob-ext-item')).toHaveCount(3);
});

test('服务端未开启会话动作时不显示归档入口', async ({ page }) => {
  await open(page, '/m?tab=sessions', { archive: false });
  await expect(page.locator('.mob-ext-item')).toHaveCount(2);
  await expect(page.getByRole('group', { name: '归档筛选' })).toHaveCount(0);
  await page.locator('.mob-ext-item').filter({ hasText: '修复登录' }).click();
  await expect(page.getByRole('heading', { name: '修复登录', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: '归档会话' })).toHaveCount(0);
  await page.getByRole('button', { name: '全部会话' }).click();
  await expect(page.getByRole('heading', { name: '会话', level: 1 })).toBeVisible();
});

test('列表失败显示错误并可重试', async ({ page }) => {
  await open(page, '/m?tab=sessions', { failOnce: true });
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('本地会话索引正在重建');
  await alert.getByRole('button', { name: '重试' }).click();
  await expect(page.locator('.mob-ext-item')).toHaveCount(2);
});
