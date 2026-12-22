import { test, expect } from '@playwright/test';

const step0 = {
  id: 'p-0', title: '检查 CI', status: 'awaiting_review', stage: 'approval', source: 'plan', executor: 'codex',
  summary: '请确认只读 CLI 任务后批准执行', planId: 'plan-1', planStep: 0, planTotal: 2,
  createdAt: '2026-11-06T03:00:00.000Z', updatedAt: '2026-11-06T03:00:00.000Z',
  attention: { question: '请确认只读 CLI 任务', createdAt: '2026-11-06T03:00:00.000Z', options: [{ id: 'approve', label: '批准', action: 'approve' }] },
};
const step1 = {
  ...step0, id: 'p-1', title: '修复失败项', status: 'waiting', stage: 'approval', planStep: 1, attention: undefined,
};
const plan = {
  id: 'plan-1', goal: '修复 CI 失败', status: 'active', currentStep: 0, totalSteps: 2,
  steps: [{ index: 0, ticketId: 'p-0', executorId: 'codex', title: '检查 CI', status: 'awaiting_review', dependsOn: [] }, { index: 1, ticketId: 'p-1', executorId: 'codex', title: '修复失败项', status: 'waiting', dependsOn: [0] }],
  createdAt: '2026-11-06T03:00:00.000Z', updatedAt: '2026-11-06T03:00:00.000Z',
};
const bootstrap = {
  capabilities: { work: true }, tickets: [step0, step1], attention: [], datasets: [], tools: [],
  agents: [{ id: 'codex', name: 'Codex CLI', kind: 'codex', status: 'available', capabilities: ['readonly', 'project-write'] }],
  policy: { mode: 'personal', allowedExecutors: ['codex'] },
  plans: [{ id: plan.id, goal: plan.goal, status: plan.status, currentStep: 0, totalSteps: 2, updatedAt: plan.updatedAt }],
};

test('多步计划一次性创建并按步骤展示', async ({ page }) => {
  const created: any[] = [];
  await page.request.post('/api/auth/register', { data: { username: `plan${Date.now()}`, displayName: '计划测试', password: 'test-password-123' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '1.1.0', capabilities: { superagent: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: bootstrap }));
  await page.route('**/api/work/tickets/p-0', route => route.fulfill({ json: { ticket: step0, assignments: [], reports: [], team: null } }));
  await page.route(/\/api\/work\/plans(?:\?.*)?$/, async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { plans: [plan] } });
    created.push(route.request().postDataJSON());
    await route.fulfill({ status: 201, json: { plan } });
  });
  await page.route('**/api/work/plans/suggest', route => route.fulfill({ json: { steps: [{ executorId: 'codex', text: '检查 CI' }, { executorId: 'codex', text: '修复失败项', dependsOn: [0] }] } }));
  await page.route('**/api/work/plans/plan-1', route => route.fulfill({ json: { plan, tickets: [step0, step1] } }));

  await page.goto('/');
  // 手动多步计划收在多 Agent 模式的高级入口里，不再是独立的派活模式。
  await page.locator('.sa-composer textarea').focus();
  await page.getByRole('button', { name: '多 Agent', exact: true }).click();
  await page.getByRole('button', { name: /Codex CLI/ }).first().click();
  await page.getByRole('button', { name: '手动编排多步计划', exact: true }).click();

  // 整页编辑器而不是弹窗；默认 2 步，可添加至 8 步。
  await expect(page).toHaveURL(/view=plan-new/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '新建计划', exact: true })).toBeVisible();
  await expect(page.locator('.plan-editor-step')).toHaveCount(2);
  await page.getByLabel('计划目标').fill('修复 CI 失败');
  await page.getByRole('button', { name: 'AI 帮我规划' }).click();
  await expect(page.getByLabel('第1 步说明')).toHaveValue('检查 CI');
  await expect(page.getByLabel('第2 步说明')).toHaveValue('修复失败项');
  await expect(page.getByRole('button', { name: /移除依赖第 1 步/ })).toBeVisible();
  await page.getByRole('button', { name: '创建并执行' }).click();

  await expect.poll(() => created.length).toBe(1);
  expect(created[0].goal).toBe('修复 CI 失败');
  expect(created[0].steps).toHaveLength(2);
  expect(created[0].steps[1].dependsOn).toEqual([0]);
  // 创建后跳到计划详情页。
  await expect(page).toHaveURL(/view=plan/);
  await expect(page).toHaveURL(/plan=plan-1/);
  await expect(page.getByRole('heading', { name: '修复 CI 失败', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: '步骤时间线' })).toBeVisible();
  await expect(page.getByText('检查 CI', { exact: true })).toBeVisible();
  await expect(page.getByText('修复失败项', { exact: true })).toBeVisible();
});

test('失败计划可以在详情里重新规划剩余步骤', async ({ page }) => {
  const failedTicket = {
    ...step1, id: 'p-fail', title: '修复失败项', status: 'failed', summary: '接口地址变了，写入失败', planId: 'plan-old', planStep: 1, planTotal: 2,
  };
  const failedPlan = {
    ...plan, id: 'plan-old', status: 'failed', currentStep: 1,
    steps: [
      { index: 0, ticketId: 'p-0', executorId: 'codex', title: '检查 CI', status: 'completed', dependsOn: [] },
      { index: 1, ticketId: 'p-fail', executorId: 'codex', title: '修复失败项', status: 'failed', dependsOn: [0] },
    ],
  };
  const nextPlan = {
    id: 'plan-new', goal: '修复 CI 失败\n【重新规划上下文】\n失败步骤与原因：接口地址变了，写入失败', status: 'active',
    replanOf: 'plan-old', replanFromStep: 1, replanCount: 1, currentStep: 0, totalSteps: 2,
    steps: [
      { index: 0, ticketId: 'p-new-0', executorId: 'codex', title: '核对接口地址后重试', status: 'awaiting_review', dependsOn: [] },
      { index: 1, ticketId: 'p-new-1', executorId: 'codex', title: '重新验收 CI', status: 'waiting', dependsOn: [0] },
    ],
    createdAt: plan.createdAt, updatedAt: plan.updatedAt,
  };
  let posted: any = null;

  await page.request.post('/api/auth/register', { data: { username: `replan${Date.now()}`, displayName: '重规划测试', password: 'test-password-123' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.3.0', capabilities: { superagent: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({
    json: { ...bootstrap, capabilities: { work: true, planReplan: true }, tickets: [failedTicket], plans: [{ id: failedPlan.id, goal: failedPlan.goal, status: failedPlan.status, currentStep: 1, totalSteps: 2, updatedAt: failedPlan.updatedAt }] },
  }));
  await page.route('**/api/work/tickets/p-fail', route => route.fulfill({ json: { ticket: failedTicket, assignments: [], reports: [], team: null } }));
  await page.route('**/api/work/plans/plan-old/replan', async route => {
    posted = route.request().postDataJSON();
    await route.fulfill({ status: 201, json: { plan: nextPlan, previousPlanId: failedPlan.id } });
  });
  await page.route('**/api/work/plans/plan-old', route => route.fulfill({ json: { plan: failedPlan, tickets: [step0, failedTicket] } }));
  await page.route('**/api/work/plans/plan-new', route => route.fulfill({ json: { plan: nextPlan, tickets: [nextPlan.steps[0]] } }));

  // 深链直接打开失败计划详情。
  await page.goto('/?view=plan&plan=plan-old');
  await expect(page.getByRole('heading', { name: '修复 CI 失败', exact: true })).toBeVisible();
  await expect(page.getByText('检查 CI', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '重新规划剩余步骤' }).click();
  await page.getByLabel('失败或要调整的原因（可选）').fill('先核对接口地址');
  await page.getByRole('button', { name: '生成新计划' }).click();

  await expect(page).toHaveURL(/plan=plan-new/);
  await expect(page.getByRole('heading', { name: '核对接口地址后重试' })).toBeVisible();
  await expect.poll(() => posted?.reason).toBe('先核对接口地址');
});

test('已被重规划的计划提供「查看后继计划」入口', async ({ page }) => {
  const oldTicket = {
    ...step1, id: 'p-old', title: '修复失败项', status: 'failed', summary: '接口地址变了，写入失败', planId: 'plan-old', planStep: 1, planTotal: 2,
  };
  const oldPlan = {
    ...plan, id: 'plan-old', status: 'cancelled', currentStep: 1, replannedTo: 'plan-new', summary: '已重规划为 plan-new',
    steps: [
      { index: 0, ticketId: 'p-0', executorId: 'codex', title: '检查 CI', status: 'completed', dependsOn: [] },
      { index: 1, ticketId: 'p-old', executorId: 'codex', title: '修复失败项', status: 'failed', dependsOn: [0] },
    ],
  };
  const nextPlan = {
    id: 'plan-new', goal: '修复 CI 失败（后继）', status: 'active',
    replanOf: 'plan-old', replanFromStep: 1, replanCount: 1, currentStep: 0, totalSteps: 1,
    steps: [{ index: 0, ticketId: 'p-new-0', executorId: 'codex', title: '核对接口地址后重试', status: 'awaiting_review', dependsOn: [] }],
    createdAt: plan.createdAt, updatedAt: plan.updatedAt,
  };

  await page.request.post('/api/auth/register', { data: { username: `replanlink${Date.now()}`, displayName: '后继计划', password: 'test-password-123' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.3.0', capabilities: { superagent: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({
    json: { ...bootstrap, capabilities: { work: true, planReplan: true }, tickets: [oldTicket], plans: [{ id: oldPlan.id, goal: oldPlan.goal, status: oldPlan.status, currentStep: 1, totalSteps: 2, updatedAt: oldPlan.updatedAt }] },
  }));
  await page.route('**/api/work/tickets/p-old', route => route.fulfill({ json: { ticket: oldTicket, assignments: [], reports: [], team: null } }));
  await page.route('**/api/work/plans/plan-old', route => route.fulfill({ json: { plan: oldPlan, tickets: [step0, oldTicket] } }));
  await page.route('**/api/work/plans/plan-new', route => route.fulfill({ json: { plan: nextPlan, tickets: [nextPlan.steps[0]] } }));

  await page.goto('/?view=plan&plan=plan-old');
  await expect(page.getByRole('heading', { name: '修复 CI 失败', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '查看后继计划' }).click();
  await expect(page).toHaveURL(/plan=plan-new/);
  await expect(page.getByRole('heading', { name: '修复 CI 失败（后继）', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '核对接口地址后重试' })).toBeVisible();
});

test('重规划开关未开启时，失败计划详情没有重规划入口', async ({ page }) => {
  const failedTicket = {
    ...step1, id: 'p-fail-off', title: '修复失败项', status: 'failed', summary: '接口地址变了，写入失败', planId: 'plan-off', planStep: 1, planTotal: 2,
  };
  const failedPlan = {
    ...plan, id: 'plan-off', status: 'failed', currentStep: 1,
    steps: [
      { index: 0, ticketId: 'p-0', executorId: 'codex', title: '检查 CI', status: 'completed', dependsOn: [] },
      { index: 1, ticketId: 'p-fail-off', executorId: 'codex', title: '修复失败项', status: 'failed', dependsOn: [0] },
    ],
  };

  await page.request.post('/api/auth/register', { data: { username: `replanoff${Date.now()}`, displayName: '重规划关闭', password: 'test-password-123' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.3.0', capabilities: { superagent: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({
    json: { ...bootstrap, capabilities: { work: true }, tickets: [failedTicket], plans: [{ id: failedPlan.id, goal: failedPlan.goal, status: failedPlan.status, currentStep: 1, totalSteps: 2, updatedAt: failedPlan.updatedAt }] },
  }));
  await page.route('**/api/work/tickets/p-fail-off', route => route.fulfill({ json: { ticket: failedTicket, assignments: [], reports: [], team: null } }));
  await page.route('**/api/work/plans/plan-off', route => route.fulfill({ json: { plan: failedPlan, tickets: [step0, failedTicket] } }));

  await page.goto('/?view=plan&plan=plan-off');
  await expect(page.getByRole('heading', { name: '修复 CI 失败', exact: true })).toBeVisible();
  await expect(page.getByText('检查 CI', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '重新规划剩余步骤' })).toHaveCount(0);
});

