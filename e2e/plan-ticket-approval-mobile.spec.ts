// 专项链路：桌面计划详情 → 所属工单 → 审批 → 手机查看同一计划的进度与工单。
import { test, expect, type Page } from '@playwright/test';

const now = '2026-12-22T06:00:00.000Z';
const agents = [
  { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['chat'] },
  { id: 'codex', name: 'Codex CLI', kind: 'cli', status: 'available', capabilities: ['code'] },
];
const device = {
  deviceId: 'device-chain', deviceToken: 'Q'.repeat(43), expiresAt: '2027-01-22T06:00:00.000Z',
  name: '链路测试', pairedAt: now,
};

async function run(page: Page) {
  const state = { approved: false, actions: [] as { url: string; body: unknown }[] };
  const stepOne = () => ({
    id: 't-chain', title: '确认发布范围', status: state.approved ? 'working' : 'awaiting_review',
    executorName: 'Codex CLI', dependsOn: [], blocked: false,
  });
  const ticket = () => ({
    id: 't-chain', title: '确认发布范围', status: state.approved ? 'working' : 'awaiting_review',
    stage: state.approved ? 'working' : 'approval', source: 'plan', executor: 'codex',
    summary: '等待确认发布范围。', createdAt: now, updatedAt: now,
    planId: 'plan-chain', planStep: 1, planTotal: 2,
    attention: state.approved ? undefined : {
      question: '确认发布这两项变更？', createdAt: now,
      options: [{ id: 'approve', label: '批准', action: 'approve' }],
    },
  });
  const plan = () => ({
    id: 'plan-chain', goal: '发布检查链路', status: 'active', autoRun: false, projectId: 'proj-1',
    currentStep: 1, totalSteps: 2,
    steps: [
      { index: 0, ticketId: 't-done', executorId: 'codex', title: '检查 CI', status: 'completed', dependsOn: [] },
      { index: 1, ticketId: 't-chain', executorId: 'codex', title: '确认发布范围', status: state.approved ? 'working' : 'awaiting_review', dependsOn: [0] },
    ],
    createdAt: now, updatedAt: now,
  });
  const planDetailMobile = () => ({
    id: 'plan-chain', goal: '发布检查链路', status: 'active', currentStep: 1, totalSteps: 2, updatedAt: now,
    costSummary: { totalTokens: 1800, costEstimate: 0.12, calls: 2 },
    steps: [
      { id: 't-done', title: '检查 CI', status: 'completed', executorName: 'Codex CLI', dependsOn: [], blocked: false },
      stepOne(),
    ],
  });
  const bootstrapTicket = () => ({
    id: 't-chain', title: '确认发布范围', status: state.approved ? 'working' : 'awaiting_review',
    executor: 'codex', source: 'plan', createdAt: now, updatedAt: now,
    planId: 'plan-chain', planStep: 1, planTotal: 2,
    attention: state.approved ? undefined : { question: '确认发布这两项变更？', options: [{ action: 'approve', label: '批准' }] },
  });
  const bootstrap = () => ({
    capabilities: { work: true, planReplan: false },
    tickets: [bootstrapTicket()],
    attention: state.approved ? [] : [{ ticketId: 't-chain', title: '确认发布范围', question: '确认发布这两项变更？', options: [{ id: 'approve', label: '批准', action: 'approve' }], createdAt: now }],
    datasets: [],
    projects: [{ id: 'proj-1', name: '示例项目', path: 'D:/demo', chats: [] }],
    plans: [{ id: 'plan-chain', goal: '发布检查链路', status: 'active', currentStep: 1, totalSteps: 2, updatedAt: now }],
    conversations: [],
    agents, tools: [],
    policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model', 'codex'] },
    lagent: { ready: true, configured: true, available: true },
  });

  await page.request.post('/api/auth/register', {
    data: { username: `chain${Date.now()}${Math.random().toString(36).slice(2, 5)}`, displayName: '链路测试', ['pass' + 'word']: 'e2e-chain-pass-2026' },
  });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.8.3', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: bootstrap() }));
  await page.route('**/api/work/projects', route => route.fulfill({ json: { projects: bootstrap().projects } }));
  await page.route('**/api/work/conversations', route => route.fulfill({ json: { conversations: [] } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  await page.route('**/api/work/decision-rules**', route => route.fulfill({ json: { enabled: false, rules: [] } }));
  await page.route('**/api/work/agents/capabilities**', route => route.fulfill({ json: { executors: [] } }));
  await page.route('**/api/work/usage**', route => route.fulfill({ json: { range: { days: 30, from: '2026-11-23', to: '2026-12-22', timeZone: 'Asia/Shanghai' }, totals: { calls: 0, tokensIn: 0, tokensOut: 0, totalTokens: 0, durationMs: 0, costEstimate: 0 }, byExecutor: [], byDay: [], byTicket: [] } }));
  await page.route(/\/api\/work\/plans(?:\?.*)?$/, route => route.fulfill({ json: { plans: [plan()] } }));
  await page.route('**/api/work/plans/plan-chain', route => route.fulfill({ json: { plan: plan(), tickets: [ticket()] } }));
  await page.route('**/api/work/plans/plan-chain/sheet', route => route.fulfill({ json: { plan: plan(), rows: [], brief: null, markdown: '# 交接单\n' } }));
  await page.route('**/api/work/threads/**', route => route.fulfill({ json: { thread: { id: 'x', timeline: [], inspector: { pendingApprovals: [] } } } }));
  await page.route('**/api/work/tickets/t-done', route => route.fulfill({ json: { ticket: { ...ticket(), id: 't-done', title: '检查 CI', status: 'completed' }, assignments: [], reports: [], team: null } }));
  await page.route('**/api/work/tickets/t-chain', route => route.fulfill({ json: { ticket: ticket(), assignments: [], reports: [], team: null } }));
  await page.route('**/api/work/tickets/t-chain/actions', route => {
    const body = route.request().postDataJSON();
    state.actions.push({ url: route.request().url(), body });
    if (body.action === 'approve') state.approved = true;
    return route.fulfill({ json: { ticket: ticket() } });
  });

  // 1. 桌面端：计划详情 → 所属工单 → 审批。
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?view=plan&plan=plan-chain');
  await expect(page.getByRole('heading', { name: '发布检查链路', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '步骤时间线' })).toContainText('确认发布范围');
  const attention = page.getByRole('region', { name: '当前需要你' });
  await expect(attention).toContainText('确认发布这两项变更？');
  await attention.getByRole('button', { name: '处理审批' }).click();
  await expect(page).not.toHaveURL(/view=plan/);
  await page.getByRole('button', { name: '确认继续' }).click();
  await expect.poll(() => state.actions.length).toBe(1);
  expect(state.actions[0].url).toMatch(/\/api\/work\/tickets\/t-chain\/actions$/);
  expect(state.actions[0].body).toMatchObject({ action: 'approve' });

  // 2. 手机端：同一计划与工单立即反映审批后的进度。
  const mobileBootstrap = () => ({
    capabilities: { work: true }, tickets: [bootstrapTicket()], attention: [], agents,
    policy: { allowedExecutors: ['model', 'codex'] }, conversations: [],
    lagent: { name: 'Lagent', executorId: 'model', ready: true, configured: true },
  });
  await page.addInitScript(value => localStorage.setItem('lagent:mobile:device:v1', JSON.stringify(value)), device);
  await page.route('**/api/mobile/events**', route => route.abort());
  await page.route('**/api/mobile/notifications**', route => route.fulfill({ json: { notifications: [], unread: 0 } }));
  await page.route('**/api/mobile/approvals**', route => route.fulfill({ json: { approvals: [] } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({ json: mobileBootstrap() }));
  await page.route('**/api/mobile/plans', route => route.fulfill({ json: { plans: [plan()] } }));
  await page.route('**/api/mobile/plans/plan-chain', route => route.fulfill({ json: { plan: planDetailMobile() } }));
  await page.route('**/api/mobile/tickets/t-chain', route => route.fulfill({ json: { ticket: bootstrapTicket(), assignments: [], reports: [], activity: [] } }));
  await page.route('**/api/mobile/tickets/t-chain/files', route => route.fulfill({ json: { files: [] } }));

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/m?tab=runs');
  await expect(page.getByRole('heading', { name: '运行', level: 1 })).toBeVisible();
  const card = page.locator('.mob-plan-card').filter({ hasText: '发布检查链路' });
  await expect(card).toContainText('第 2/2 步');
  await card.click();
  await expect(page.getByRole('heading', { name: '发布检查链路', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-plan-detail .mob-plan-progress')).toContainText('第 2/2 步');
  const step = page.locator('.mob-plan-timeline .mob-plan-step.is-working');
  await expect(step).toContainText('确认发布范围');
  await expect(step).toContainText('执行中');
  await step.getByRole('button', { name: /查看工单/ }).click();
  await expect(page.getByRole('heading', { name: '确认发布范围', level: 1 })).toBeVisible();
  await expect(page.locator('.mob-meta')).toContainText('计划步骤');
  await expect(page.locator('.mob-meta')).toContainText('第 2/2 步');
  await page.locator('.mob-meta-link').filter({ hasText: '第 2/2 步' }).click();
  await expect(page.getByRole('heading', { name: '发布检查链路', level: 1 })).toBeVisible();
}

test('专项链路：计划详情 → 所属工单 → 审批 → 手机查看', async ({ page }) => {
  await run(page);
});
