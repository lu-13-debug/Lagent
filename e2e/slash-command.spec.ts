import { test, expect, type Page } from '@playwright/test';

const now = '2026-11-05T03:00:00.000Z';
const bootstrap = {
  capabilities: { work: true },
  tickets: [],
  attention: [],
  datasets: [],
  agents: [
    { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: [] }
  ],
  tools: [],
  policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model'] },
  lagent: { ready: true, configured: true, available: true }
};

const palette = {
  groups: [
    { id: 'builtin', label: '命令', items: [
      { id: 'builtin:new', command: '/new', title: '新建任务', description: '清空输入，回到新任务', kind: 'builtin', action: 'new' },
      { id: 'builtin:stop', command: '/stop', title: '停止本轮', description: '停止当前正在执行的任务', kind: 'builtin', action: 'stop' }
    ] },
    { id: 'skills', label: '技能', items: [
      { id: 'skill:ppt', command: '/ppt', title: '生成演示文稿', description: '按主题生成 PPT', kind: 'skill', risk: 'high', argsHint: '补充页数与风格' }
    ] },
    { id: 'plugins', label: '插件', items: [
      { id: 'plugin:week', command: '/week', title: '周报', description: '按模板写周报', kind: 'plugin', body: '请写一份本周周报：\n1. 完成的事\n2. 风险与求助\n' }
    ] },
    { id: 'mcp', label: '连接', items: [
      { id: 'mcp:notes:notes:0', command: '/notes', title: 'notes', description: '读取笔记', kind: 'mcp', serverId: 'notes', prompt: 'notes' }
    ] },
    { id: 'project', label: '项目命令', items: [
      { id: 'project:release', command: '/release', title: 'release', description: '发版步骤', kind: 'project', body: '发布步骤：\n1. 跑测试\n2. 打包\n' }
    ] }
  ],
  recent: [] as string[],
  mcpPending: false
};

const conversation = {
  id: 'conv-1', title: '做十页复盘', goal: '做十页复盘', host: 'lagent', projectId: null,
  participants: ['model'], ticketIds: [], turnCount: 1, lastPrompt: '做十页复盘', lastMode: 'auto',
  status: 'working', createdAt: now, updatedAt: now, turns: []
};

async function stage(page: Page, { flag = true, messageStatus = 201 }: { flag?: boolean; messageStatus?: number } = {}) {
  await page.request.post('/api/auth/register', { data: { username: `slash${Date.now()}`, displayName: '斜杠测试', password: '{{SECRET_5m2lqvua}}' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '1.4.9', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: bootstrap }));
  await page.route('**/api/work/conversations', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { conversations: [] } });
    return route.fulfill({ status: 201, json: { conversation } });
  });
  await page.route('**/api/work/conversations/conv-1', route => route.fulfill({ json: { conversation, tickets: [] } }));
  const state: { paletteHits: number; sent: any; created: any } = { paletteHits: 0, sent: null, created: null };
  await page.route('**/api/work/command-palette**', route => {
    state.paletteHits += 1;
    return route.fulfill({ json: palette });
  });
  await page.route('**/api/work/conversations/conv-1/messages', route => {
    state.sent = route.request().postDataJSON();
    if (messageStatus !== 201) return route.fulfill({ status: messageStatus, json: { error: '这个技能需要写文件，请把工作权限切到「工作区」或「完全访问」后再试。', code: 'SKILL_PERMISSION_DENIED' } });
    return route.fulfill({ status: 201, json: { conversation, turn: { id: 'turn-1' }, tickets: [] } });
  });
  await page.route('**/api/work/conversations/conv-1/tickets', route => route.fulfill({ json: { tickets: [] } }));
  await page.route('**/api/work/threads/conv-1', route => route.fulfill({ json: { thread: { id: 'conv-1', timeline: [
    { id: 'ev-1', kind: 'skill', title: '技能 · ppt', text: '做十页复盘', status: 'resolved', at: now }
  ], inspector: { pendingApprovals: [] } } } }));
  await page.route('**/api/work/tickets**', route => route.fulfill({ json: { tickets: [] } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  await page.route('**/api/work/checkpoints**', route => route.fulfill({ json: { checkpoints: [] } }));
  await page.route('**/api/work/commands**', route => route.fulfill({ json: { commands: [] } }));
  void flag;
  return state;
}

const menu = (page: Page) => page.locator('#sa-slash-menu');
const input = (page: Page) => page.locator('#sa-command');

test('斜杠命令：五类来源、键盘选择与 100ms 内出现', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const state = await stage(page);
  await page.goto('/?ui.slashCommands=1');
  await expect(page.locator('.sa-shell')).toBeVisible();
  await expect.poll(() => state.paletteHits).toBeGreaterThan(0);
  await expect(input(page)).toBeVisible();

  // 打开菜单的耗时：从输入 `/` 到面板可见（面板数据已预取，只做本地过滤）。
  const elapsed = await page.evaluate(async () => {
    const textarea = document.querySelector<HTMLTextAreaElement>('#sa-command');
    if (!textarea) throw new Error('输入框不存在');
    textarea.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    const start = performance.now();
    setter?.call(textarea, '/');
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise<void>(resolve => {
      const check = () => document.querySelector('#sa-slash-menu') ? resolve() : requestAnimationFrame(check);
      check();
    });
    return performance.now() - start;
  });
  expect(elapsed).toBeLessThan(100);

  await expect(menu(page)).toBeVisible();
  // 五类来源各成一组，顺序与注册表一致。
  await expect(menu(page).locator('.sa-slash-label')).toHaveText(['命令', '技能', '插件', '连接', '项目命令']);
  await page.screenshot({ path: 'test-results/slash-menu-all.png' });
  await expect(menu(page).locator('.sa-slash-item')).toHaveCount(6);
  // 中文与命令名都能过滤。
  await input(page).fill('/风');
  await expect(menu(page).locator('.sa-slash-item')).toHaveCount(0);
  await expect(menu(page).getByText(/没有匹配的命令/)).toBeVisible();
  await page.screenshot({ path: 'test-results/slash-menu-empty.png' });

  await input(page).fill('/');
  await expect(menu(page).locator('.sa-slash-item')).toHaveCount(6);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(menu(page).locator('.sa-slash-item').nth(2)).toHaveAttribute('aria-selected', 'true');
  // Tab 补全为 `/命令 `，菜单关闭，光标停在参数位置。
  await page.keyboard.press('Tab');
  await expect(menu(page)).toHaveCount(0);
  await expect(input(page)).toHaveValue('/ppt ');

  await input(page).fill('/inc');
  await expect(menu(page).getByRole('option', { name: /release/ })).toHaveCount(0);
  await input(page).fill('/rel');
  await expect(menu(page).getByRole('option', { name: /release/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  // Esc 只收起菜单，输入不丢。
  await expect(input(page)).toHaveValue('/rel');

  // 插件命令选中后填模板，不直接发送。
  await input(page).fill('/week');
  await expect(menu(page).getByRole('option', { name: /周报/ })).toBeVisible();
  await page.screenshot({ path: 'test-results/slash-menu.png' });
  await page.keyboard.press('Enter');
  await expect(input(page)).toHaveValue(/请写一份本周周报/);
  await expect(page.getByText('已填入「周报」，可以改完再发送。')).toBeVisible();
  expect(state.sent).toBeNull();
});

test('技能调用：时间线出现技能行，发送体带 command 元数据', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const state = await stage(page);
  await page.goto('/?ui.slashCommands=1');
  await expect(input(page)).toBeVisible();
  await expect.poll(() => state.paletteHits).toBeGreaterThan(0);

  // 选中技能后补参数再发送。
  await input(page).fill('/ppt');
  await menu(page).getByRole('option', { name: /生成演示文稿/ }).click();
  await expect(input(page)).toHaveValue('/ppt ');
  await page.keyboard.type('做十页复盘');
  await page.keyboard.press('Enter');

  await expect.poll(() => state.sent?.text).toBe('做十页复盘');
  expect(state.sent?.command).toMatchObject({ kind: 'skill', name: 'ppt', args: '做十页复盘' });

  // 时间线里能看到技能被调用，而不是只有一句用户消息。
  await page.getByRole('tab', { name: /时间线/ }).click();
  await expect(page.locator('.sa-timeline li[data-kind="skill"]')).toHaveCount(1);
  await expect(page.getByText('技能 · ppt')).toBeVisible();
  await expect(page.getByText('技能', { exact: true })).toBeVisible();
});

test('未知命令不丢：第一次 Enter 提示，第二次按普通消息发送', async ({ page }) => {
  const state = await stage(page);
  await page.goto('/?ui.slashCommands=1');
  await expect(input(page)).toBeVisible();
  await expect.poll(() => state.paletteHits).toBeGreaterThan(0);

  await input(page).fill('/nope');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: '没有「/nope」这个命令' })).toBeVisible();
  expect(state.sent).toBeNull();
  await expect(input(page)).toHaveValue('/nope');

  await page.keyboard.press('Enter');
  await expect.poll(() => state.sent?.text).toBe('/nope');
  expect(state.sent?.command).toBeUndefined();
});

test('权限不足：服务端拒绝原因原样显示，输入不丢', async ({ page }) => {
  const state = await stage(page, { messageStatus: 403 });
  await page.goto('/?ui.slashCommands=1');
  await expect(input(page)).toBeVisible();
  await expect.poll(() => state.paletteHits).toBeGreaterThan(0);

  await input(page).fill('/ppt 做十页');
  await page.keyboard.press('Enter');
  await expect.poll(() => state.sent?.command?.name).toBe('ppt');
  await expect(page.getByText('这个技能需要写文件，请把工作权限切到「工作区」或「完全访问」后再试。')).toBeVisible();
  await expect(input(page)).toHaveValue('/ppt 做十页');
});

test('内置命令：/new 清空输入并回到新任务', async ({ page }) => {
  const state = await stage(page);
  await page.goto('/?ui.slashCommands=1');
  await expect(input(page)).toBeVisible();
  await expect.poll(() => state.paletteHits).toBeGreaterThan(0);

  await input(page).fill('先写个草稿');
  await page.getByRole('button', { name: '命令', exact: true }).click();
  await expect(menu(page)).toBeVisible();
  await expect(input(page)).toHaveValue('先写个草稿 /');
  await menu(page).getByRole('option', { name: /新建任务/ }).click();
  await expect(input(page)).toHaveValue('');
  await expect(page.getByText('已回到新任务，直接输入目标。')).toBeVisible();
  expect(state.sent).toBeNull();
});

test('开关关闭：不出菜单，/ 按普通字符发送', async ({ page }) => {
  const state = await stage(page, { flag: false });
  await page.goto('/?ui.slashCommands=0');
  await expect(input(page)).toBeVisible();
  await input(page).fill('/new');
  await page.keyboard.press('Enter');
  await expect(menu(page)).toHaveCount(0);
  await expect.poll(() => state.sent?.text).toBe('/new');
  expect(state.sent?.command).toBeUndefined();
  expect(state.paletteHits).toBe(0);
});
