// 工作台底部输入条与卡片的安全间距：1440×900 与 1280×800 下输入条不压住最后一张卡，页面无横向溢出。
import { test, expect, type Page } from '@playwright/test';

const now = new Date().toISOString();
const ticket = (id: string, title: string, status: string) => ({ id, title, status, stage: status, source: 'manual', executor: 'codex', summary: '示例摘要。', createdAt: now, updatedAt: now });
const tickets = [
  ticket('t-attn-1', '确认发布范围', 'awaiting_review'),
  ticket('t-attn-2', '批准写入工作区外的笔记', 'awaiting_review'),
  ticket('t-run-1', '整理发布说明', 'working'),
  ticket('t-done-1', '修复登录页样式', 'completed'),
];
const attention = tickets.slice(0, 2).map(item => ({
  ticketId: item.id, title: item.title, question: `是否继续：${item.title}？`,
  options: [{ id: 'approve', label: '确认继续', action: 'approve' }], createdAt: now,
}));
const planSummary = { id: 'plan-1', goal: '发布 2.8.4', status: 'active', currentStep: 0, totalSteps: 2, updatedAt: now };
const bootstrap = {
  capabilities: { work: true, planReplan: false },
  tickets, attention, datasets: [],
  projects: [{ id: 'proj-1', name: '示例项目', path: 'D:/demo', chats: [] }],
  plans: [planSummary],
  conversations: [{ id: 'conv-1', title: '发布前检查', goal: '发布前检查', host: 'lagent', projectId: null, participants: ['codex'], ticketIds: tickets.map(item => item.id), turnCount: 2, lastPrompt: '发布前检查', lastMode: 'auto', status: 'waiting', createdAt: now, updatedAt: now }],
  agents: [
    { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: [] },
    { id: 'codex', name: 'Codex CLI', kind: 'codex', status: 'available', capabilities: ['project-write'] },
  ],
  tools: [],
  policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model', 'codex'] },
  lagent: { ready: true, configured: true, available: true },
};

async function stage(page: Page) {
  const username = `dock${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  await page.request.post('/api/auth/register', { data: { username, displayName: '布局测试', ['pass' + 'word']: 'e2e-dock-pass' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.8.3', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: bootstrap }));
  await page.route('**/api/work/projects', route => route.fulfill({ json: { projects: bootstrap.projects } }));
  await page.route('**/api/work/conversations', route => route.fulfill({ json: { conversations: bootstrap.conversations } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  await page.route('**/api/work/decision-rules**', route => route.fulfill({ json: { enabled: false, rules: [] } }));
  await page.route(/\/api\/work\/plans(?:\?.*)?$/, route => route.fulfill({ json: { plans: [planSummary] } }));
  await page.route('**/api/work/usage**', route => route.fulfill({ json: { range: { days: 30, from: '2026-11-23', to: '2026-12-22', timeZone: 'Asia/Shanghai' }, totals: { calls: 0, tokensIn: 0, tokensOut: 0, totalTokens: 0, durationMs: 0, costEstimate: 0 }, byExecutor: [], byDay: [], byTicket: [] } }));
  await page.route('**/api/work/agents/capabilities**', route => route.fulfill({ json: { executors: [] } }));
}

const shotPath = (name: string) => process.env.DESKTOP_SHOTS ? `docs/screenshots/desktop-sea-salt/${name}.png` : test.info().outputPath(`${name}.png`);

for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
  test(`工作台输入条不压住卡片：${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await stage(page);
    await page.goto('/');
    await page.getByRole('button', { name: '新对话' }).click();
    const landing = page.locator('.sa-landing');
    const dock = page.locator('.sa-composer-dock');
    await expect(page.locator('.wb-landing')).toBeVisible();
    await expect(dock).toBeVisible();

    const initial = await page.evaluate(() => {
      const landingEl = document.querySelector('.sa-landing') as HTMLElement;
      const dockEl = document.querySelector('.sa-composer-dock') as HTMLElement;
      const lr = landingEl.getBoundingClientRect();
      const dr = dockEl.getBoundingClientRect();
      const style = getComputedStyle(dockEl);
      return { landingBottom: lr.bottom, dockTop: dr.top, background: style.backgroundColor, borderTop: parseFloat(style.borderTopWidth) };
    });
    expect(initial.landingBottom).toBeLessThanOrEqual(initial.dockTop + 1);
    // 输入条是实底并用分隔线与内容区分开，不再透明地压在卡片上。
    expect(initial.borderTop).toBeGreaterThanOrEqual(1);
    expect(initial.background).not.toBe('rgba(0, 0, 0, 0)');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
    const slug = `${viewport.width}x${viewport.height}`;
    await page.screenshot({ path: shotPath(`workbench-dock-${slug}-top`), animations: 'disabled' });

    // 滚到底：最后一张卡片整体可见，并与输入条保留安全间距。
    await landing.evaluate(el => el.scrollTo({ top: el.scrollHeight }));
    await page.waitForTimeout(80);
    const bottomState = await page.evaluate(() => {
      const landingEl = document.querySelector('.sa-landing') as HTMLElement;
      const dockEl = document.querySelector('.sa-composer-dock') as HTMLElement;
      const sections = Array.from(document.querySelectorAll('.wb-section')) as HTMLElement[];
      const last = sections.reduce((a, b) => (b.getBoundingClientRect().bottom > a.getBoundingClientRect().bottom ? b : a), sections[0]);
      const lr = landingEl.getBoundingClientRect();
      const dr = dockEl.getBoundingClientRect();
      const lastRect = last.getBoundingClientRect();
      return { lastTop: lastRect.top, lastBottom: lastRect.bottom, landingTop: lr.top, dockTop: dr.top };
    });
    expect(bottomState.lastTop).toBeGreaterThanOrEqual(bottomState.landingTop - 1);
    expect(bottomState.dockTop - bottomState.lastBottom).toBeGreaterThanOrEqual(20);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

    await page.screenshot({ path: shotPath(`workbench-dock-${slug}-bottom`), fullPage: true, animations: 'disabled' });
  });
}

test('其它主要页面 1440×900 与 1280×800 无横向溢出', async ({ page }) => {
  await stage(page);
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
    await page.setViewportSize(viewport);
    for (const path of ['/?view=plans', '/?view=projects', '/?view=agents', '/?view=runs', '/?view=settings', '/?view=inbox']) {
      await page.goto(path);
      await page.waitForTimeout(120);
      const overflow = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth);
      expect(overflow, `${path} @ ${viewport.width}`).toBeLessThanOrEqual(1);
    }
  }
});
