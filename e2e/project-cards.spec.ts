// 项目卡：首行 4 指标 chip、第二行状态 tags、整卡可点进项目；项目详情只读 Git 状态拿不到时留空不造假。
import { test, expect } from '@playwright/test';

const now = '2026-12-22T10:00:00.000Z';
const projectP1 = {
  id: 'p1', name: 'lagent', path: 'D:\\lagent', gitBranch: 'main', entryCount: 8, chatCount: 1, chats: [],
  recentAgent: 'claude-code', recentAgentAt: now, pendingApprovals: 2, authorization: 'full', isolation: 'worktree',
  usage: { rows: 3, totalTokens: 12840, costEstimate: 0.0123, calls: 4, durationMs: 125000 },
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: now,
};
const projectP2 = {
  id: 'p2', name: 'docs', path: 'D:\\docs', entryCount: 0, chatCount: 0, chats: [],
  recentAgent: '', recentAgentAt: '', pendingApprovals: 0, authorization: '', isolation: 'off',
  usage: { rows: 0, totalTokens: 0, costEstimate: 0, calls: 0, durationMs: 0 },
  createdAt: '2026-11-05T00:00:00.000Z', updatedAt: now,
};
const gitP1 = {
  projectId: 'p1', available: true, isGit: true, branch: 'main', head: 'abcdef1234567', dirty: true, changedFiles: 3,
  additions: 42, deletions: 7, files: ['src/a.ts', 'src/b.ts', 'src/c.ts'], reason: '', updatedAt: now,
};
const gitP2 = {
  projectId: 'p2', available: false, isGit: false, branch: '', head: '', dirty: null, changedFiles: null,
  additions: null, deletions: null, files: [], reason: '不是 Git 仓库', updatedAt: now,
};

async function stage(page: import('@playwright/test').Page) {
  await page.request.post('/api/auth/register', { data: { username: `projcard${Date.now()}${Math.random().toString(36).slice(2, 5)}`, displayName: '项目卡', ['pass' + 'word']: 'e2e-project-pass' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.8.3', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: { capabilities: { work: true }, tickets: [], attention: [], datasets: [], plans: [], conversations: [], agents: [], tools: [], policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model', 'claude-code'] } } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  await page.route('**/api/work/decision-rules**', route => route.fulfill({ json: { enabled: false, rules: [] } }));
  await page.route('**/api/work/usage**', route => route.fulfill({ json: { range: { days: 30, from: '2026-11-23', to: '2026-12-22', timeZone: 'Asia/Shanghai' }, totals: {}, byExecutor: [], byDay: [], byTicket: [] } }));
  await page.route('**/api/work/projects', route => route.fulfill({ json: { projects: [projectP1, projectP2] } }));
  await page.route(/\/api\/work\/projects\/[^/]+\/git$/, route => {
    const url = route.request().url();
    return route.fulfill({ json: { git: url.endsWith('/p1/git') ? gitP1 : gitP2 } });
  });
  await page.route(/\/api\/work\/projects\/[^/]+\/brief$/, route => route.fulfill({ json: { brief: null } }));
  await page.route(/\/api\/work\/projects\/[^/]+\/changes$/, route => route.fulfill({ json: { changes: [] } }));
  await page.route(/\/api\/work\/projects\/[^/]+\/memory$/, route => route.fulfill({ json: { projectId: 'p1', entries: [], updatedAt: now } }));
  await page.route(/\/api\/work\/projects\/[^/]+\/artifacts$/, route => route.fulfill({ json: { artifacts: [] } }));
}

test('项目卡展示 4 指标与状态 tags，整卡可点并保留按钮区，详情只读 Git 不造假', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stage(page);
  await page.goto('/');
  await page.getByRole('button', { name: '项目', exact: true }).click();
  const cards = page.locator('.pj-card');
  await expect(cards).toHaveCount(2);
  if (process.env.DESKTOP_SHOTS) {
    await page.screenshot({ path: 'docs/screenshots/desktop-sea-salt/projects-cards-1440x900.png', animations: 'disabled' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: 'docs/screenshots/desktop-sea-salt/projects-cards-1280x800.png', animations: 'disabled' });
    await page.setViewportSize({ width: 1440, height: 900 });
  }

  const card1 = cards.filter({ hasText: 'lagent' });
  const chips1 = card1.locator('.pj-chip');
  await expect(chips1).toHaveCount(4);
  await expect(chips1.nth(0)).toContainText('最近 Agent');
  await expect(chips1.nth(0)).toContainText('Claude Code');
  await expect(chips1.nth(1)).toContainText('分支 / 版本');
  await expect(chips1.nth(1)).toContainText('main @abcdef1');
  await expect(chips1.nth(2)).toContainText('Token / 成本');
  await expect(chips1.nth(2)).toContainText('$0.0123');
  await expect(chips1.nth(3)).toContainText('用时');
  await expect(chips1.nth(3)).toContainText('2 分');
  const tags1 = card1.locator('.pj-status-tag');
  await expect(tags1).toHaveText(['Git 未提交 3', '守卫：隔离执行', '待审批 2']);
  await expect(tags1.nth(0)).toHaveClass(/is-warn/);
  await expect(tags1.nth(2)).toHaveClass(/is-warn/);
  await expect(card1).toHaveAttribute('role', 'button');
  await expect(card1).toHaveAttribute('aria-label', '进入项目 lagent');

  const card2 = cards.filter({ hasText: 'docs' });
  await expect(card2.locator('.pj-chip')).toHaveText(['最近 Agent—', '分支 / 版本—', 'Token / 成本—', '用时—']);
  await expect(card2.locator('.pj-status-tag')).toHaveText(['非 Git', '授权：跟随全局']);

  // 按钮区点击只进入一次项目；整卡也可点。
  await card1.getByRole('button', { name: '进入项目' }).click();
  await expect(page.locator('.pj-project-head h2')).toHaveText('lagent');
  const gitBlock = page.getByRole('region', { name: 'Git 状态' });
  await expect(gitBlock).toContainText('Git 状态（只读）');
  await expect(gitBlock.locator('.pj-git-facts')).toContainText('main');
  await expect(gitBlock.locator('.pj-git-facts')).toContainText('abcdef1234567');
  await expect(gitBlock.locator('.pj-git-facts')).toContainText('有未提交改动（3 个文件）');
  await expect(gitBlock.locator('.pj-git-facts')).toContainText('+42 / -7');
  await expect(gitBlock.locator('.pj-git-files')).toContainText('src/a.ts、src/b.ts、src/c.ts');
  if (process.env.DESKTOP_SHOTS) await page.screenshot({ path: 'docs/screenshots/desktop-sea-salt/project-detail-git-1440x900.png', animations: 'disabled' });

  await page.getByRole('button', { name: '全部项目' }).click();
  await expect(cards).toHaveCount(2);
  // 整卡点击进入 p2。
  await cards.filter({ hasText: 'docs' }).locator('.pj-card-title').click();
  await expect(page.locator('.pj-project-head h2')).toHaveText('docs');
  const git2 = page.getByRole('region', { name: 'Git 状态' });
  await expect(git2).toContainText('不是 Git 仓库');
  await expect(git2).not.toContainText(/\+0 \/ -0/);
});

test('视觉刷新亮暗对照截图：项目主从布局', async ({ page }) => {
  test.skip(!process.env.VISUAL_REFRESH_SHOTS, '仅 VISUAL_REFRESH_SHOTS=1 时生成 docs/screenshots/visual-refresh');
  await page.setViewportSize({ width: 1440, height: 900 });
  await stage(page);
  await page.goto('/');
  await page.getByRole('button', { name: '项目', exact: true }).click();
  await expect(page.locator('.pj-card')).toHaveCount(2);
  await page.locator('.pj-card').first().click();
  await expect(page.locator('.pj-project-head')).toBeVisible();
  for (const theme of ['dark', 'light'] as const) {
    if ((await page.locator('html').getAttribute('data-theme')) !== theme) {
      await page.getByRole('button', { name: theme === 'dark' ? '切换到深色主题' : '切换到浅色主题' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    }
    for (const [width, height] of [[1440, 900], [1280, 800], [1024, 768]] as const) {
      await page.setViewportSize({ width, height });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
      await page.waitForTimeout(180);
      await page.screenshot({ path: `docs/screenshots/visual-refresh/desktop/projects-${width}x${height}-${theme}.png`, animations: 'disabled' });
    }
  }
});
