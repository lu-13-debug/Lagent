import { test, expect, type Page } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

const day = 86400000;
const iso = (offset: number) => new Date(Date.now() - offset).toISOString();
const device = {
  deviceId: 'device-projects', deviceToken: 'P'.repeat(43),
  expiresAt: new Date(Date.now() + day).toISOString(), name: '项目测试',
  pairedAt: iso(3600000)
};
const agents = [
  { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['chat'] },
  { id: 'codex', name: 'Codex CLI', kind: 'cli', status: 'available', capabilities: ['code'] }
];
const projects = [
  { id: 'p1', name: '发布仓库', path: 'D:\\work\\release', gitBranch: 'main' },
  { id: 'p2', name: '无分支项目', path: 'D:\\work\\plain' }
];
const detailP1 = {
  project: projects[0],
  settings: { enabled: true, defaultExecutorId: 'codex', rulesSyncEnabled: false, updatedAt: iso(1000) },
  bible: {
    enabled: true, projectId: 'p1', projectName: '发布仓库', version: 3, updatedAt: iso(3600000),
    doc: {
      goal: '稳定发布移动端与桌面端',
      rules: ['每次改动先跑测试', '保持 16px 共享左缘'],
      style: ['简洁、无装饰色'],
      glossary: [{ term: 'Project Bible', meaning: '项目级结构化知识库' }],
      references: [{ title: '发布清单', note: '发版前逐项确认' }],
      decisions: [{ text: '只读投影不下发 markdown', at: '2026-12-20' }],
      prohibitions: ['不提交密钥与 data 目录'],
      verifyCommands: ['npm run check:changed', 'npm run build'],
      milestones: [{ title: '移动版 2.0', status: 'done', note: '已完成验收' }, { title: '项目只读页', status: 'doing' }],
      notes: '编辑仍在电脑端完成。'
    }
  },
  memory: {
    digest: '项目记忆（最近 2 条）',
    entries: [
      {
        id: 'm1', title: '修复分页游标', summary: '改成基于序号的游标分页，避免重复读。', kind: 'change',
        scope: 'server/work', executorId: 'codex', status: 'completed', tags: ['分页'],
        files: ['server/work/routes.js'], improvements: ['补了两条回归测试'], openQuestions: ['是否保留旧参数'],
        createdAt: iso(7200000), updatedAt: iso(3600000)
      },
      {
        id: 'm2', title: '确认配色方向', summary: '先出三套备选配色给用户预览。', kind: 'note',
        scope: 'src/mobile', executorId: 'model', status: 'completed', tags: ['UI'],
        files: [], improvements: [], openQuestions: [], createdAt: iso(day), updatedAt: iso(day)
      }
    ]
  }
};
const detailP2 = {
  project: projects[1],
  settings: { enabled: false, defaultExecutorId: '', rulesSyncEnabled: true, updatedAt: null },
  bible: { enabled: false, projectId: 'p2', projectName: '无分支项目', version: 0, updatedAt: null, doc: null },
  memory: { digest: '', entries: [] }
};

type OpenOptions = { failDetailOnce?: boolean; failProjects?: boolean };

async function open(page: Page, path: string, options: OpenOptions = {}) {
  const detailRequests: string[] = [];
  await page.addInitScript(value => localStorage.setItem('lagent:mobile:device:v1', JSON.stringify(value)), device);
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, capabilities: { superagent: true } } }));
  await page.route('**/api/mobile/events', route => route.abort());
  await page.route('**/api/mobile/notifications**', route => route.fulfill({ json: { notifications: [], unread: 0 } }));
  await page.route('**/api/mobile/approvals**', route => route.fulfill({ json: { approvals: [] } }));
  await page.route('**/api/mobile/plans', route => route.fulfill({ json: { plans: [] } }));
  await page.route('**/api/mobile/plans/*', route => route.fulfill({ status: 404, json: { error: '计划不存在', code: 'PLAN_NOT_FOUND' } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({
    json: {
      capabilities: { work: true }, tickets: [], attention: [], agents,
      policy: { allowedExecutors: agents.map(agent => agent.id) }, projects,
      conversations: [], plans: [], notifications: { unread: 0 },
      lagent: { name: 'Lagent', executorId: 'model', ready: true, configured: true }
    }
  }));
  let detailCalls = 0;
  await page.route('**/api/mobile/projects**', route => {
    const url = new URL(route.request().url());
    const rest = url.pathname.replace(/^\/api\/mobile\/projects/, '').replace(/\/$/, '');
    if (options.failProjects) return route.fulfill({ status: 500, json: { error: '读取项目列表失败，请稍后重试' } });
    if (!rest) return route.fulfill({ json: { projects } });
    const id = decodeURIComponent(rest.slice(1));
    detailRequests.push(id);
    detailCalls += 1;
    if (options.failDetailOnce && detailCalls === 1) return route.fulfill({ status: 500, json: { error: '读取项目详情失败，请稍后重试' } });
    if (id === 'p1') return route.fulfill({ json: detailP1 });
    if (id === 'p2') return route.fulfill({ json: detailP2 });
    return route.fulfill({ status: 404, json: { error: '项目不存在' } });
  });
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  return { detailRequests };
}

test('我的进入项目列表，详情只读展示 Bible、记忆与会话设置', async ({ page }) => {
  await open(page, '/m?tab=me');
  await expect(page.getByRole('heading', { name: '我的', level: 1 })).toBeVisible();
  const row = page.locator('.mob-me-row').filter({ hasText: '项目与工作区' });
  await expect(row).toContainText('Project Bible');
  await row.click();
  await expect(page.getByRole('heading', { name: '项目与工作区', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('page')).toBe('projects');
  await expect(page.locator('.mob-nav')).toHaveCount(0);
  await expect(page.locator('.mob-proj-row')).toHaveCount(2);
  await expect(page.locator('.mob-proj-row').filter({ hasText: '发布仓库' })).toContainText('main');
  await expect(page.locator('.mob-proj-row').filter({ hasText: '无分支项目' })).toContainText('D:\\work\\plain');

  await page.locator('.mob-proj-row').filter({ hasText: '发布仓库' }).click();
  await expect(page.getByRole('heading', { name: '发布仓库', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('project')).toBe('p1');
  await expect(page.getByText('项目 · 只读')).toBeVisible();
  // 会话设置：执行器名称解析为可读名称，规则同步显示开关状态。
  await expect(page.locator('.mob-kv').filter({ hasText: '默认执行器' }).getByText('Codex CLI')).toBeVisible();
  await expect(page.locator('.mob-kv').filter({ hasText: '规则文件同步' }).getByText('关闭')).toBeVisible();
  await expect(page.getByText('只读展示，修改请在电脑端进行。')).toBeVisible();
  // Project Bible 结构化内容。
  await expect(page.getByRole('heading', { name: 'Project Bible', level: 2 })).toBeVisible();
  await expect(page.getByText('稳定发布移动端与桌面端')).toBeVisible();
  await expect(page.locator('.mob-bible-list').getByText('每次改动先跑测试')).toBeVisible();
  await expect(page.getByText('Project Bible：项目级结构化知识库')).toBeVisible();
  await expect(page.locator('.mob-bible-list code').getByText('npm run check:changed')).toBeVisible();
  await expect(page.getByText('移动版 2.0 · 已完成 · 已完成验收')).toBeVisible();
  await expect(page.getByText('编辑仍在电脑端完成。')).toBeVisible();
  // 项目记忆。
  await expect(page.getByRole('heading', { name: '项目记忆', level: 2 })).toBeVisible();
  await expect(page.locator('.mob-proj-memory-item').filter({ hasText: '修复分页游标' })).toContainText('改成基于序号的游标分页');
  await expect(page.locator('.mob-proj-memory-item').filter({ hasText: '修复分页游标' })).toContainText('待办：是否保留旧参数');
  await expect(page.locator('.mob-proj-memory-item').filter({ hasText: '确认配色方向' })).toContainText('结论 · model · src/mobile');
  // 只读：没有可编辑控件与保存/编辑按钮。
  await expect(page.locator('.mob-projects input, .mob-projects textarea, .mob-projects select')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /保存|编辑/ })).toHaveCount(0);

  // 返回列表，再返回我的。
  await page.getByRole('button', { name: '全部项目' }).click();
  await expect(page.getByRole('heading', { name: '项目与工作区', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('project')).toBeNull();
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page.getByRole('heading', { name: '我的', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('project')).toBeNull();
});

test('未开启 Bible 与会话设置的项目显示默认只读提示', async ({ page }) => {
  await open(page, '/m?tab=me&page=projects&project=p2');
  await expect(page.getByRole('heading', { name: '无分支项目', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-kv').filter({ hasText: '默认执行器' }).getByText('未设置（跟随全局）')).toBeVisible();
  await expect(page.locator('.mob-kv').filter({ hasText: '规则文件同步' }).getByText('开启')).toBeVisible();
  await expect(page.getByText('项目会话设置未开启（LAGENT_SESSION_ACTIONS=1），当前显示默认值。')).toBeVisible();
  await expect(page.getByText('Project Bible 未开启：在电脑端服务设置 LAGENT_PROJECT_BIBLE=1 后重启即可查看。')).toBeVisible();
  await expect(page.getByText('这个项目还没有可查看的记忆。')).toBeVisible();
  // 深链直达时返回替换为项目列表。
  await page.getByRole('button', { name: '全部项目' }).click();
  await expect(page.getByRole('heading', { name: '项目与工作区', level: 1 })).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get('project')).toBeNull();
});

test('详情加载失败可重试，列表失败保留工作台已知项目并提示', async ({ page }) => {
  const { detailRequests } = await open(page, '/m?tab=me&page=projects&project=p1', { failDetailOnce: true });
  await expect(page.getByRole('heading', { name: '无法打开项目' })).toBeVisible();
  await expect(page.getByText('读取项目详情失败，请稍后重试')).toBeVisible();
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.getByRole('heading', { name: '发布仓库', level: 1 })).toBeVisible();
  expect(detailRequests).toEqual(['p1', 'p1']);

  await open(page, '/m?tab=me&page=projects', { failProjects: true });
  await expect(page.getByRole('heading', { name: '项目与工作区', level: 1 })).toBeVisible();
  await expect(page.getByText('读取项目列表失败，请稍后重试')).toBeVisible();
  await expect(page.locator('.mob-proj-row')).toHaveCount(2);
});

test('项目列表与详情在 360/390 宽度和明暗主题下不横向溢出', async ({ page }) => {
  await open(page, '/m?tab=me&page=projects&project=p1');
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
      await expect(page.getByRole('heading', { name: '发布仓库', level: 1 })).toBeVisible();
      expect(await noOverflow(), `detail ${width} ${theme}`).toBe(true);
      const box = await page.locator('.mob-settings-card').first().boundingBox();
      expect(Math.round(box!.x), `detail card ${width}`).toBe(16);
      await page.getByRole('button', { name: '全部项目' }).click();
      await expect(page.getByRole('heading', { name: '项目与工作区', level: 1 })).toBeVisible();
      expect(await noOverflow(), `list ${width} ${theme}`).toBe(true);
      await page.locator('.mob-proj-row').first().click();
      await expect(page.getByRole('heading', { name: '发布仓库', level: 1 })).toBeVisible();
    }
  }
});
