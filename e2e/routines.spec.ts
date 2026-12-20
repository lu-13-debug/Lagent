import { test, expect } from '@playwright/test';

const project = { id: 'p1', name: '功能测试项目', path: 'D:\\work\\demo', chats: [] };
const workBootstrap = {
  capabilities: { work: true }, tickets: [], attention: [], datasets: [], tools: [],
  projects: [project],
  agents: [{ id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: [] }],
  // 新账号默认策略只勾了 terminal；定时任务仍应能选始终可用的 Lagent（model）。
  policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['terminal'] },
  lagent: { ready: true, configured: true, available: true },
};

test('定时任务：默认策略下仍可用 Lagent 校验、创建、立即运行、停用与删除', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'local', authRequired: false, serviceName: 'Lagent', version: '2.8.0', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/bootstrap', route => route.fulfill({ json: { settings: { provider: '自定义兼容接口', baseUrl: 'https://api.openai.com/v1', model: '', hasKey: false } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: workBootstrap }));
  await page.route('**/api/work/projects', route => route.fulfill({ json: { projects: [project] } }));
  await page.route('**/api/work/conversations', route => route.fulfill({ json: { conversations: [] } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  await page.route('**/api/work/plugins**', route => route.fulfill({ json: { available: false, reason: '未找到 Claude Code CLI', installed: [], catalog: [], marketplaces: [] } }));

  let seq = 0;
  let routines: any[] = [];
  let createdBody: any = null;
  const calls: string[] = [];
  await page.route('**/api/work/routines**', route => {
    const request = route.request();
    const segments = new URL(request.url()).pathname.split('/').filter(Boolean);
    const method = request.method();
    if (segments.length === 3 && method === 'GET') return route.fulfill({ json: { routines, kinds: ['task', 'daily-brief', 'stall-followup'] } });
    if (segments.length === 3 && method === 'POST') {
      createdBody = request.postDataJSON();
      calls.push('create');
      const routine = {
        id: `r${++seq}`, name: createdBody.name, kind: createdBody.kind, projectId: createdBody.projectId, projectChatId: 'chat-1',
        executorId: createdBody.executorId, schedule: createdBody.schedule, budget: {}, promptTemplate: createdBody.promptTemplate,
        question: '', mode: createdBody.mode, stallMs: 1800000, enabled: createdBody.enabled, nextAt: '2027-01-01T00:00:00.000Z',
        lastRunAt: null, lastTicketId: null, lastError: '', webhookConfigured: false, createdAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z',
      };
      routines = [routine, ...routines];
      return route.fulfill({ status: 201, json: { routine } });
    }
    if (segments.length === 5 && (segments[4] === 'run' || segments[4] === 'run-now')) {
      calls.push('run');
      return route.fulfill({ json: { text: '已创建建议工单', autoApproved: false, tickets: [{ id: 't1', title: '界面巡检任务', status: 'awaiting_review', source: 'routine' }] } });
    }
    if (segments.length === 5 && segments[4] === 'runs') return route.fulfill({ json: { runs: [] } });
    if (segments.length === 4) {
      const id = segments[3];
      if (method === 'PATCH') {
        const patch = request.postDataJSON();
        calls.push('patch');
        routines = routines.map(item => item.id === id ? { ...item, ...patch } : item);
        return route.fulfill({ json: { routine: routines.find(item => item.id === id) } });
      }
      if (method === 'DELETE') {
        calls.push('delete');
        routines = routines.filter(item => item.id !== id);
        return route.fulfill({ json: { ok: true, id } });
      }
    }
    return route.fulfill({ status: 404, json: { error: 'unexpected routine request' } });
  });

  await page.goto('/?view=routines');
  await expect(page.getByRole('heading', { name: '定时任务', level: 1 })).toBeVisible();
  await expect(page.getByText('还没有例行任务。')).toBeVisible();
  const field = (label: string) => page.locator('.sa-ops-form label').filter({ hasText: new RegExp(`^${label}`) });
  await expect(field('执行器').locator('select')).toHaveValue('model');

  await field('名称').locator('input').fill('界面巡检任务');
  await field('任务说明').locator('textarea').fill('检查 {{project}} 的待办');
  // 固定日期默认值合法；切到不存在的 2 月 30 日后报错并禁用创建。
  await page.getByLabel('月份', { exact: true }).selectOption('2');
  await page.getByLabel('日期', { exact: true }).selectOption('30');
  await expect(page.getByText('所选日期不存在，请检查月份和日期')).toBeVisible();
  const create = page.getByRole('button', { name: '创建例行任务', exact: true });
  await expect(create).toBeDisabled();

  await field('触发').locator('select').selectOption('interval');
  await field('间隔').locator('input').fill('2');
  await expect(create).toBeDisabled();
  await field('间隔').locator('input').fill('30');
  await expect(create).toBeEnabled();
  await create.click();

  await expect(page.getByText('例行任务已创建。')).toBeVisible();
  expect(createdBody).toMatchObject({
    name: '界面巡检任务', projectId: 'p1', executorId: 'model', kind: 'task', mode: 'suggest', enabled: true,
    schedule: { kind: 'interval', intervalMs: 1800000 }, promptTemplate: '检查 {{project}} 的待办',
  });
  const row = page.locator('.sa-ops-row').filter({ hasText: '界面巡检任务' });
  await expect(row).toContainText('功能测试项目 · model · task · 每 30 分钟 · 已启用');

  await row.getByRole('button', { name: '立即运行', exact: true }).click();
  await expect(page.getByText('已创建建议工单。')).toBeVisible();

  await row.getByRole('button', { name: '详情', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '界面巡检任务' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('已启用 · 建议后人工批准');
  await expect(dialog).toContainText('检查 {{project}} 的待办');
  await dialog.getByRole('button', { name: '关闭弹窗' }).click();
  await expect(dialog).toBeHidden();

  await row.getByRole('button', { name: '停用', exact: true }).click();
  await expect(row).toContainText('已停用');
  await row.getByRole('button', { name: '启用', exact: true }).click();
  await expect(row).toContainText('已启用');

  await row.getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.getByText('还没有例行任务。')).toBeVisible();
  expect(calls).toEqual(['create', 'run', 'patch', 'patch', 'delete']);
});
