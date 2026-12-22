import { test, expect, type Page } from '@playwright/test';

const widths = [390, 375, 360];

const day = 86400000;
// 冻结时间，保证同一版本重复跑出的截图逐字节一致。
const fixedNow = new Date('2026-12-06T12:00:00+08:00');
const iso = (offset: number) => new Date(fixedNow.getTime() - offset).toISOString();
const device = {
  deviceId: 'device-visual', deviceToken: 'V'.repeat(43),
  expiresAt: new Date(fixedNow.getTime() + day).toISOString(), name: '视觉测试',
  pairedAt: iso(3600000)
};
const agents = [
  { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['chat'] },
  { id: 'claude-code', name: 'Claude Code', kind: 'cli', status: 'available', capabilities: ['code', 'review', 'tests'] },
  { id: 'codex', name: 'Codex CLI', kind: 'cli', status: 'available', capabilities: ['code'] }
];
const tickets = [
  {
    id: 't1', title: '修复 2.0 回归测试', summary: '三条移动端用例失败，需要定位游标与滚动恢复。',
    status: 'working', executor: 'claude-code', source: 'conversation',
    createdAt: iso(3600000), updatedAt: iso(600000),
    attention: { question: '允许运行 npm run test 吗？', options: [{ action: 'approve', label: '允许一次' }, { action: 'deny', label: '拒绝' }] }
  },
  { id: 't2', title: '补充截图基线', status: 'completed', executor: 'claude-code', source: 'manual', createdAt: iso(day), updatedAt: iso(day) },
  { id: 't3', title: '整理发布说明', status: 'failed', executor: 'codex', source: 'manual', createdAt: iso(day * 3), updatedAt: iso(day * 3) },
  { id: 't4', title: '更新依赖审计', status: 'queued', executor: 'codex', source: 'manual', createdAt: iso(900000), updatedAt: iso(900000) }
];
const conversation = {
  id: 'c1', title: '修复 2.0 回归测试', goal: '修复 2.0 回归测试', projectId: null, participants: ['claude-code'],
  status: 'working', turnCount: 1, lastPrompt: '修复 2.0 回归测试', lastMode: 'auto', createdAt: iso(3600000), updatedAt: iso(600000)
};
const projects = [
  { id: 'p1', name: '发布文档', path: 'D:\\work\\release-docs', gitBranch: 'main' },
  { id: 'p2', name: '内部工具', path: 'D:\\work\\tools' }
];
const reportText = '## 结论\n\n已完成三处修复，main 上的测试全部通过。\n\n- 修正了分页游标\n- 补了两条回归测试\n- 详情返回恢复列表位置';

async function install(page: Page) {
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, capabilities: { superagent: true } } }));
  await page.route('**/api/mobile/notifications**', route => route.fulfill({ json: { notifications: [], unread: 0 } }));
  await page.route('**/api/mobile/approvals**', route => route.fulfill({ json: { approvals: [] } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({
    json: {
      capabilities: { work: true }, tickets,
      attention: [{ ticketId: 't1', title: '修复 2.0 回归测试', question: '允许运行 npm run test 吗？', createdAt: iso(600000), options: [{ action: 'approve', label: '允许一次' }] }],
      agents, policy: { allowedExecutors: agents.map(agent => agent.id) },
      projects,
      conversations: [
        conversation,
        { id: 'c2', title: '整理发布说明', goal: '整理发布说明', projectId: 'p1', participants: ['codex'], status: 'completed', turnCount: 3, createdAt: iso(day * 3), updatedAt: iso(day * 2) }
      ],
      plans: [
        { id: 'plan-1', goal: 'M10 手机版 2.0', status: 'active', currentStep: 1, totalSteps: 5 },
        { id: 'plan-2', goal: '发布 2.8 桌面版', status: 'active', currentStep: 2, totalSteps: 8 },
        { id: 'plan-3', goal: '补手机计划页面', status: 'completed', currentStep: 1, totalSteps: 2 }
      ],
      notifications: { unread: 1 },
      lagent: { name: 'Lagent', executorId: 'model', ready: true, configured: true }
    }
  }));
  await page.route('**/api/mobile/conversations?limit=60', route => route.fulfill({ json: { conversations: [conversation] } }));
  await page.route('**/api/mobile/conversations/c1?**', route => route.fulfill({
    json: {
      conversation: {
        ...conversation,
        turns: [{ id: 'turn-1', index: 0, prompt: '修复 2.0 回归测试', mode: 'auto', agentIds: ['claude-code'], runs: [{ ticketId: 't1', agentId: 'claude-code', role: 'answer' }], createdAt: iso(3600000) }],
        hasMore: false, nextBefore: null
      },
      tickets: [tickets[0]]
    }
  }));
  await page.route('**/api/mobile/tickets/t1', route => route.fulfill({
    json: {
      ticket: tickets[0],
      assignments: [{ id: 'a1', executor: 'claude-code', status: 'working' }],
      activity: [
        { kind: 'thought', text: '先复现三条失败用例', at: iso(1500000) },
        { kind: 'tool', text: 'npm run test:e2e', at: iso(1200000) },
        { kind: 'observation', text: '滚动恢复断言在 360 宽下失败', at: iso(900000) }
      ],
      reports: [{ id: 'r1', ticketId: 't1', kind: 'review', summary: '已修复三处失败用例', text: reportText, truncated: false, createdAt: iso(700000) }]
    }
  }));
  await page.route('**/api/mobile/tickets/t1/files', route => route.fulfill({
    json: { files: [{ name: 'mobile-2.0-review.md', path: 'docs/mobile-2.0-review.md', kind: 'markdown', size: 18234 }] }
  }));
  await page.route('**/api/mobile/plans', route => route.fulfill({
    json: { plans: [
      { id: 'plan-1', goal: 'M10 手机版 2.0', status: 'active', currentStep: 1, totalSteps: 5, updatedAt: iso(600000) },
      { id: 'plan-2', goal: '发布 2.8 桌面版', status: 'active', currentStep: 2, totalSteps: 8, updatedAt: iso(1800000) },
      { id: 'plan-3', goal: '补手机计划页面', status: 'completed', currentStep: 1, totalSteps: 2, updatedAt: iso(day) }
    ] }
  }));
  await page.route('**/api/mobile/plans/plan-1', route => route.fulfill({
    json: { plan: {
      id: 'plan-1', goal: 'M10 手机版 2.0', status: 'active', currentStep: 1, totalSteps: 5, updatedAt: iso(600000),
      costSummary: { totalTokens: 3200, costEstimate: 0.42, calls: 4 },
      steps: [
        { id: 't2', title: '整理发布说明', status: 'completed', executorName: 'Claude Code', dependsOn: [], blocked: false },
        { id: 't3', title: '修复回归失败用例', status: 'failed', executorName: 'Codex CLI', dependsOn: [0], blocked: false, errorSummary: '三条移动端用例未通过' },
        { id: 't4', title: '补截图基线', status: 'queued', executorName: 'Codex CLI', dependsOn: [1], blocked: true },
        { id: 't5', title: '更新手机文档', status: 'queued', executorName: 'Claude Code', dependsOn: [2], blocked: true },
        { id: 't6', title: '发布 2.0', status: 'queued', executorName: 'Codex CLI', dependsOn: [3], blocked: true }
      ]
    } }
  }));
  await page.route('**/api/mobile/push/config', route => route.fulfill({ json: { enabled: false, publicKey: '', subscriptions: 0 } }));
  await page.route('**/api/mobile/projects**', route => {
    const rest = new URL(route.request().url()).pathname.replace(/^\/api\/mobile\/projects/, '').replace(/\/$/, '');
    if (!rest) return route.fulfill({ json: { projects } });
    const id = decodeURIComponent(rest.slice(1));
    const project = projects.find(item => item.id === id) || projects[0];
    return route.fulfill({ json: {
      project,
      settings: { enabled: id === 'p1', defaultExecutorId: 'claude-code', rulesSyncEnabled: false, updatedAt: iso(3600000) },
      bible: { enabled: id === 'p1', projectId: id, projectName: project.name, version: id === 'p1' ? 3 : 0, updatedAt: id === 'p1' ? iso(3600000) : null,
        doc: id === 'p1' ? { goal: '稳定发布移动端与桌面端', rules: ['每次改动先跑测试'], style: ['简洁、无装饰色'], glossary: [], references: [], decisions: [], prohibitions: ['不提交密钥'], verifyCommands: ['npm run check:changed'], milestones: [{ title: '视觉刷新', status: 'doing' }], notes: '' } : null },
      memory: { digest: id === 'p1' ? '项目记忆（最近 1 条）' : '', entries: id === 'p1' ? [{ id: 'm1', title: '对齐中性石墨色板', summary: '统一桌面与手机令牌。', kind: 'change', scope: 'src', executorId: 'claude-code', status: 'completed', tags: ['UI'], files: [], improvements: [], openQuestions: [], createdAt: iso(7200000), updatedAt: iso(3600000) }] : [] }
    } });
  });
  await page.route('**/api/mobile/capabilities', route => route.fulfill({
    json: {
      tools: [
        { id: 'read', name: '读取文件', source: 'builtin', risk: 'low', description: '读取工作区文件', enabled: true, available: true },
        { id: 'shell', name: '运行命令', source: 'executor', risk: 'high', description: '在工作区执行命令', enabled: false, available: true }
      ],
      summary: { total: 2, enabled: 1 },
      market: { listings: [], remote: { configured: false, url: '' } }
    }
  }));
}

async function shoot(page: Page, width: number, theme: string, screen: string, path: string, ready: () => Promise<void>) {
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await ready();
  await expect(page.locator('.mob-online')).toHaveText('在线');
  await expect(page.getByText('已重新连接')).toHaveCount(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `${screen} @ ${width} ${theme} 不应横向溢出`).toBeLessThanOrEqual(1);
  // 默认只写入测试产物；MOBILE_SHOTS=1 时才更新仓库里的验收截图。
  const target = process.env.VISUAL_REFRESH_SHOTS
    ? `docs/screenshots/visual-refresh/mobile/${screen}-${width}x844-${theme}.png`
    : process.env.MOBILE_SHOTS
      ? `docs/screenshots/2.0-mobile/after/${screen}-${width}-${theme}.png`
      : test.info().outputPath(`${screen}-${width}-${theme}.png`);
  await page.screenshot({ path: target, animations: 'disabled' });
}

test.describe('2.0 手机版视觉基线', () => {
  for (const width of widths) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${width} ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.clock.setFixedTime(fixedNow);
        await page.addInitScript(value => localStorage.setItem('lagent:mobile:device:v1', JSON.stringify(value)), device);
        await page.addInitScript(value => localStorage.setItem('lagent:appearance:boot:v1', JSON.stringify(value)), { theme, view: 'concise' });
        await install(page);

        await shoot(page, width, theme, 'home', '/m', async () => {
          await expect(page.getByRole('heading', { name: '今天要做什么？' })).toBeVisible();
          await expect(page.locator('.mob-attention')).toHaveCount(1);
        });
        await shoot(page, width, theme, 'runs', '/m?tab=runs', async () => {
          await expect(page.getByRole('heading', { name: '运行', level: 1 })).toBeVisible();
          await expect(page.locator('.mob-run-row')).toHaveCount(4);
          await expect(page.locator('.mob-plan-card')).toHaveCount(3);
        });
        await shoot(page, width, theme, 'plan-detail', '/m?tab=runs&plan=plan-1', async () => {
          await expect(page.getByRole('heading', { name: 'M10 手机版 2.0', level: 1 })).toBeVisible();
          await expect(page.locator('.mob-plan-progress')).toContainText('第 2/5 步');
          await expect(page.locator('.mob-plan-step.is-failed .mob-plan-step-error')).toContainText('三条移动端用例未通过');
        });
        await shoot(page, width, theme, 'detail', '/m?ticket=t1', async () => {
          await expect(page.getByRole('heading', { name: '修复 2.0 回归测试', level: 1 })).toBeVisible();
          await expect(page.getByText('滚动恢复断言在 360 宽下失败')).toBeVisible();
          await expect(page.locator('.mob-reports li')).toHaveCount(1);
        });
        await shoot(page, width, theme, 'agents', '/m?tab=agents', async () => {
          await expect(page.getByRole('heading', { name: 'Agents', level: 1 })).toBeVisible();
          await expect(page.locator('.mob-agent-card')).toHaveCount(2);
        });
        await shoot(page, width, theme, 'me', '/m?tab=me', async () => {
          await expect(page.getByRole('heading', { name: '我的', level: 1 })).toBeVisible();
          await expect(page.locator('.mob-me-row').filter({ hasText: '能力' })).toBeVisible();
        });
        await shoot(page, width, theme, 'projects', '/m?tab=me&page=projects', async () => {
          await expect(page.getByRole('heading', { name: '项目与工作区', level: 1 })).toBeVisible();
          await expect(page.locator('.mob-proj-row')).toHaveCount(2);
        });
        await shoot(page, width, theme, 'project-detail', '/m?tab=me&page=projects&project=p1', async () => {
          await expect(page.getByRole('heading', { name: '发布文档', level: 1 })).toBeVisible();
          await expect(page.getByText('Project Bible')).toBeVisible();
        });
        await shoot(page, width, theme, 'chat', '/m?conversation=c1', async () => {
          await expect(page.locator('.mob-msg.user').filter({ hasText: '修复 2.0 回归测试' })).toBeVisible();
          // 等 Markdown 懒加载完成，避免截到纯文本回退。
          await expect(page.locator('.mob-md').getByRole('heading', { name: '结论' })).toBeVisible();
          await expect(page.getByText('已完成三处修复，main 上的测试全部通过。')).toBeVisible();
        });
      });
    }
  }
});
