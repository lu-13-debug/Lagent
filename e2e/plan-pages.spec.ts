import { test, expect, type Page } from '@playwright/test';

const at = '2026-12-20T03:00:00.000Z';
const baseAgent = { id: 'codex', name: 'Codex CLI', kind: 'codex', status: 'available', capabilities: ['project-write'] };
const baseBootstrap = {
  capabilities: { work: true },
  tickets: [],
  attention: [],
  datasets: [],
  projects: [{ id: 'proj-1', name: '示例项目', path: 'D:/demo', chats: [] }],
  agents: [baseAgent],
  tools: [],
  policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['codex'] },
  lagent: { ready: true, configured: true, available: true },
};

const makePlan = (id: string, goal: string, overrides: Record<string, unknown> = {}) => ({
  id,
  goal,
  status: 'active',
  autoRun: false,
  projectId: 'proj-1',
  currentStep: 1,
  totalSteps: 2,
  steps: [
    { index: 0, ticketId: `${id}-t0`, executorId: 'codex', title: '检查 CI', status: 'completed', dependsOn: [] },
    { index: 1, ticketId: `${id}-t1`, executorId: 'codex', title: '修复失败项', status: 'working', dependsOn: [0] }
  ],
  createdAt: at,
  updatedAt: at,
  ...overrides,
});

async function stage(page: Page, plans: unknown[]) {
  await page.request.post('/api/auth/register', {
    data: { username: `planpage${Date.now()}${Math.floor(Math.random() * 1000)}`, displayName: '计划页测试', password: 'test-password-123' }
  });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.8.3', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: baseBootstrap }));
  await page.route('**/api/work/conversations', route => route.fulfill({ json: { conversations: [] } }));
  await page.route('**/api/work/projects', route => route.fulfill({ json: { projects: baseBootstrap.projects } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  await page.route('**/api/work/decision-rules**', route => route.fulfill({ json: { enabled: false, rules: [] } }));
  const listQueries: string[] = [];
  await page.route(/\/api\/work\/plans(?:\?.*)?$/, route => {
    const url = new URL(route.request().url());
    listQueries.push(url.search);
    return route.fulfill({ json: { plans } });
  });
  return { listQueries };
}

test('计划列表：列表/看板只读切换、筛选、空态与项目筛选', async ({ page }) => {
  const running = makePlan('p-run', '修复 CI 失败');
  const attention = makePlan('p-attn', '发布前检查', {
    steps: [
      { index: 0, ticketId: 't-attn', executorId: 'codex', title: '确认变更范围', status: 'awaiting_review', dependsOn: [] },
      { index: 1, executorId: 'codex', title: '发布', status: 'waiting', dependsOn: [0] }
    ]
  });
  // 旧计划缺 steps/autoRun 字段时列表仍可渲染，不崩溃。
  const legacy = { id: 'p-old', goal: '旧计划', status: 'completed', projectId: 'proj-2', currentStep: 0, totalSteps: 3, createdAt: at, updatedAt: at };
  const { listQueries } = await stage(page, [running, attention, legacy]);
  await page.route(/\/api\/work\/plans\/p-run$/, route => route.fulfill({ json: { plan: running, tickets: [] } }));
  await page.goto('/?view=plans');

  await expect(page.getByRole('heading', { name: '计划', exact: true, level: 1 })).toBeVisible();
  await expect(page.locator('.plan-row')).toHaveCount(3);
  expect(listQueries.some(query => query.includes('limit=100'))).toBe(true);
  await expect(page.getByText('旧计划', { exact: true })).toBeVisible();

  // 筛选：需要你只留下待审批的计划。
  await page.getByRole('group', { name: '筛选计划' }).getByRole('button', { name: /^需要你/ }).click();
  await expect(page.locator('.plan-row')).toHaveCount(1);
  await expect(page.locator('.plan-row')).toContainText('发布前检查');
  await page.getByRole('group', { name: '筛选计划' }).getByRole('button', { name: /^全部/ }).click();

  // 按项目筛选会带上 projectId 重新请求。
  await page.getByLabel('按项目筛选').selectOption('proj-1');
  await expect.poll(() => listQueries.some(query => query.includes('projectId=proj-1'))).toBe(true);
  await expect(page.locator('.plan-row')).toHaveCount(2);
  await page.getByLabel('按项目筛选').selectOption('');
  await expect(page.locator('.plan-row')).toHaveCount(3);

  // 看板只读：四列、不允许拖拽改状态，切到看板后刷新保持。
  await page.getByRole('button', { name: '看板', exact: true }).click();
  const board = page.getByRole('group', { name: '计划看板（只读，拖拽不改状态）' });
  await expect(board).toBeVisible();
  await expect(board.locator('.plan-board-column')).toHaveCount(4);
  await expect(board.locator('.plan-board-card')).toHaveCount(3);
  expect(await board.locator('.plan-board-card').first().getAttribute('draggable')).toBeNull();
  await page.reload();
  await expect(page.getByRole('group', { name: '计划看板（只读，拖拽不改状态）' })).toBeVisible();

  // 看板卡片进入计划详情深链。
  await page.locator('.plan-board-card', { hasText: '修复 CI 失败' }).click();
  await expect(page).toHaveURL(/view=plan/);
  await expect(page).toHaveURL(/plan=p-run/);
  await expect(page.getByRole('heading', { name: '修复 CI 失败', exact: true })).toBeVisible();
});

test('计划列表：空态、加载失败可重试', async ({ page }) => {
  await page.request.post('/api/auth/register', {
    data: { username: `planempty${Date.now()}`, displayName: '空计划', password: 'test-password-123' }
  });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.8.3', capabilities: { superagent: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: baseBootstrap }));
  await page.route('**/api/work/conversations', route => route.fulfill({ json: { conversations: [] } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  let fail = true;
  await page.route(/\/api\/work\/plans(?:\?.*)?$/, route => fail
    ? route.fulfill({ status: 500, json: { error: '计划库暂时不可用，请稍后重试。' } })
    : route.fulfill({ json: { plans: [] } }));

  await page.goto('/?view=plans');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('计划列表加载失败');
  await expect(alert).toContainText('计划库暂时不可用，请稍后重试。');
  fail = false;
  await alert.getByRole('button', { name: '重试' }).click();
  await expect(page.getByText('还没有计划', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '新建计划' }).first()).toBeVisible();
});

test('计划详情：主列时间线 + 右栏产物与证据、需要你、取消二次确认与交接单', async ({ page }) => {
  const ticket = {
    id: 't-attn', title: '确认变更范围', status: 'awaiting_review', stage: 'approval', source: 'plan', executor: 'codex',
    summary: '等待确认发布范围。', createdAt: at, updatedAt: at,
    attention: { question: '确认发布这两项变更？', createdAt: at, options: [{ id: 'approve', label: '批准', action: 'approve' }] }
  };
  const plan = makePlan('p-detail', '发布前检查', {
    steps: [
      { index: 0, ticketId: 't-attn', executorId: 'codex', title: '确认变更范围', status: 'awaiting_review', dependsOn: [], verify: { command: 'npm test' }, acceptance: { status: 'passed', exitCode: 0, output: 'ok' }, contract: { deliverables: ['dist/app.js'] } },
      { index: 1, ticketId: 't-next', executorId: 'codex', title: '发布', status: 'waiting', dependsOn: [0] }
    ]
  });
  await stage(page, []);
  await page.route('**/api/work/plans/p-detail', route => route.fulfill({ json: { plan, tickets: [ticket] } }));
  await page.route('**/api/work/plans/p-detail/sheet', route => route.fulfill({ json: { plan, rows: [], brief: null, markdown: '# 交接单\n' } }));
  let cancelCalls = 0;
  await page.route('**/api/work/plans/p-detail/cancel', route => {
    cancelCalls += 1;
    return route.fulfill({ json: { plan: { ...plan, status: 'cancelled' } } });
  });
  await page.route('**/api/work/tickets/t-attn', route => route.fulfill({ json: { ticket, assignments: [], reports: [], team: null } }));

  await page.goto('/?view=plan&plan=p-detail');
  await expect(page.getByRole('heading', { name: '发布前检查', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '步骤时间线' })).toBeVisible();
  await expect(page.locator('.plan-step-card')).toHaveCount(2);
  await expect(page.locator('.plan-step-card').first()).toContainText('验收命令');
  await expect(page.getByRole('region', { name: '产物与证据' })).toContainText('dist/app.js');
  await expect(page.getByText('逐步确认（每一步等你确认；权限与预算限制不变）')).toBeVisible();
  const attentionCard = page.getByRole('region', { name: '当前需要你' });
  await expect(attentionCard).toContainText('确认发布这两项变更？');
  await attentionCard.getByRole('button', { name: '处理审批' }).click();

  // 回到计划详情再测取消二次确认。
  await page.goto('/?view=plan&plan=p-detail');
  await page.getByRole('button', { name: '取消计划', exact: true }).click();
  await expect.poll(() => cancelCalls).toBe(0);
  await page.getByRole('button', { name: '再想想' }).click();
  await page.getByRole('button', { name: '取消计划', exact: true }).click();
  await page.getByRole('button', { name: '确认取消计划' }).click();
  await expect.poll(() => cancelCalls).toBe(1);
  await expect(page.getByText('计划已取消')).toBeVisible();

  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出交接单' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('lagent-handoff-p-detail.md');
});

test('计划详情：超长目标拆成标题与分段卡片，可收起展开', async ({ page }) => {
  const longGoal = '项目：D:\\stock-dashboard（本地行情看板）。需求：把首页改成分时图 + 自选列表，并修复移动端溢出。实现建议：先重构数据层，再改 UI。多 Agent 分工：1）codex 负责后端接口；2）claude-code 负责前端页面；3）Lagent 负责验收。约束：不能新增依赖；必须保留旧接口。';
  const plan = makePlan('p-long', longGoal);
  await stage(page, []);
  await page.route('**/api/work/plans/p-long', route => route.fulfill({ json: { plan, tickets: [] } }));
  await page.goto('/?view=plan&plan=p-long');
  await expect(page.getByRole('heading', { name: '把首页改成分时图 + 自选列表，并修复移动端溢出', exact: true })).toBeVisible();
  const goalCard = page.getByRole('region', { name: '计划目标' });
  await expect(goalCard).toContainText('需求');
  await expect(goalCard).toContainText('实现建议');
  await expect(goalCard).toContainText('多 Agent 分工');
  await expect(goalCard.getByRole('listitem')).toHaveCount(3);
  await expect(goalCard.getByRole('listitem').first()).toHaveText('codex 负责后端接口');
  await goalCard.getByRole('button', { name: '收起' }).click();
  await expect(goalCard.getByRole('button', { name: '展开完整目标' })).toBeVisible();
  await expect(goalCard).not.toContainText('codex 负责后端接口');
  await goalCard.getByRole('button', { name: '展开完整目标' }).click();
  await expect(goalCard).toContainText('codex 负责后端接口');
});

test('计划编辑器：草稿自动保存与恢复、8 步上限与校验', async ({ page }) => {
  await stage(page, []);
  await page.goto('/?view=plan-new');
  await expect(page.getByRole('heading', { name: '新建计划', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.plan-editor-step')).toHaveCount(2);

  await page.getByLabel('计划目标').fill('整理周报');
  await page.getByLabel('第1 步说明').fill('收集数据');
  await page.getByRole('button', { name: '保存草稿' }).click();
  await expect(page.getByText('草稿已保存')).toBeVisible();
  await page.reload();
  await expect(page.getByText(/已恢复上次保存的草稿/)).toBeVisible();
  await expect(page.getByLabel('计划目标')).toHaveValue('整理周报');
  await expect(page.getByLabel('第1 步说明')).toHaveValue('收集数据');
  await expect(page.getByLabel('第2 步说明')).toHaveValue('');

  // 至少 2 步：2 步时没有删除按钮，加到 8 步后禁用添加。
  await expect(page.getByRole('button', { name: /删除第/ })).toHaveCount(0);
  const add = page.getByRole('button', { name: '添加一步' });
  for (let count = 3; count <= 8; count += 1) {
    await add.click();
    await expect(page.locator('.plan-editor-step')).toHaveCount(count);
  }
  await expect(add).toBeDisabled();
  await expect(page.getByText(/最多 8 步（已填 8 步）/)).toBeVisible();
  await page.getByRole('button', { name: '删除第8 步' }).click();
  await expect(page.locator('.plan-editor-step')).toHaveCount(7);
  await expect(add).toBeEnabled();

  // 就地校验：空目标与空步骤在底部与步骤下方同时提示。
  await page.getByLabel('计划目标').fill('');
  await page.getByLabel('第2 步说明').fill('');
  await page.getByRole('button', { name: '创建并执行', exact: true }).click();
  await expect(page.locator('.plan-editor-error')).toContainText('请填写计划目标');
  await expect(page.locator('.plan-step-error')).toHaveCount(6);
  await expect(page.locator('.plan-step-error').first()).toContainText('请填写这一步要做什么');
  await page.getByRole('button', { name: '返回计划列表' }).click();
  await expect(page).toHaveURL(/view=plans/);
});

test('计划编辑器：AI 建议不静默覆盖、可撤销；逐步确认文案与提交后跳详情', async ({ page }) => {
  const created: any[] = [];
  const made = makePlan('plan-created', '发布流程', {
    autoRun: false,
    steps: [
      { index: 0, executorId: 'codex', title: '构建', status: 'waiting', dependsOn: [] },
      { index: 1, executorId: 'codex', title: '发布', status: 'waiting', dependsOn: [0] }
    ]
  });
  await stage(page, []);
  await page.route('**/api/work/plans/suggest', route => route.fulfill({
    json: { steps: [{ executorId: 'codex', text: '检查依赖' }, { executorId: 'codex', text: '执行构建', dependsOn: [0] }] }
  }));
  await page.route(/\/api\/work\/plans(?:\?.*)?$/, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { plans: [] } });
    created.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { plan: made } });
  });
  await page.route('**/api/work/plans/plan-created', route => route.fulfill({ json: { plan: made, tickets: [] } }));

  await page.goto('/?view=plan-new');
  await page.getByLabel('计划目标').fill('发布流程');
  await page.getByLabel('第1 步说明').fill('我自己的步骤');
  await page.getByRole('button', { name: 'AI 帮我规划' }).click();

  const confirm = page.getByRole('alertdialog', { name: 'AI 规划结果确认' });
  await expect(confirm).toContainText('你已经填写了步骤');
  await expect(page.getByLabel('第1 步说明')).toHaveValue('我自己的步骤');
  await confirm.getByRole('button', { name: '保留我的' }).click();
  await expect(page.getByLabel('第1 步说明')).toHaveValue('我自己的步骤');

  await page.getByRole('button', { name: 'AI 帮我规划' }).click();
  await page.getByRole('alertdialog', { name: 'AI 规划结果确认' }).getByRole('button', { name: '替换为 AI 规划' }).click();
  await expect(page.getByLabel('第1 步说明')).toHaveValue('检查依赖');
  await expect(page.getByLabel('第2 步说明')).toHaveValue('执行构建');
  await expect(page.getByRole('button', { name: /移除依赖第 1 步/ })).toBeVisible();
  await page.getByRole('button', { name: '撤销到规划前' }).click();
  await expect(page.getByLabel('第1 步说明')).toHaveValue('我自己的步骤');
  await expect(page.getByLabel('第2 步说明')).toHaveValue('');

  await page.getByLabel('第2 步说明').fill('发布');
  await page.getByRole('button', { name: '逐步确认', exact: true }).click();
  await expect(page.getByText('每一步等你确认；权限与预算限制不变')).toBeVisible();
  await page.getByRole('button', { name: '创建计划', exact: true }).click();

  await expect.poll(() => created.length).toBe(1);
  expect(created[0]).toMatchObject({ goal: '发布流程', autoRun: false });
  expect(created[0].steps.map((step: any) => step.text)).toEqual(['我自己的步骤', '发布']);
  await expect(page).toHaveURL(/view=plan/);
  await expect(page).toHaveURL(/plan=plan-created/);
  await expect(page.getByText('计划已创建')).toBeVisible();
  await expect(page.getByRole('heading', { name: '发布流程', exact: true })).toBeVisible();
});

test('计划编辑器：空表单提交时就地显示错误', async ({ page }) => {
  await stage(page, []);
  await page.goto('/?view=plan-new');
  await page.getByRole('button', { name: '创建并执行', exact: true }).click();
  await expect(page.locator('.plan-editor-error')).toContainText('请填写计划目标');
  await expect(page.locator('.plan-step-error')).toHaveCount(2);
  await expect(page.locator('.plan-step-error').first()).toContainText('请填写这一步要做什么');
});
