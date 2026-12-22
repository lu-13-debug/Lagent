// 外部 Agent 会话转交：先预览上下文摘要，确认后在目标 Agent 新建会话并保留原会话；失败保留原会话与弹窗。
import { test, expect, type Page } from '@playwright/test';

const now = new Date().toISOString();
const sourceSession = {
  id: 's1', agentId: 'claude-code', agentName: 'Claude Code', title: '修复登录', projectName: 'lagent',
  projectPath: 'D:\\lagent', status: 'running', phase: 'thinking', model: 'sonnet', messageCount: 2,
  lastMessagePreview: '定位到登录页缺少兜底。', createdAt: now, updatedAt: now,
  tokens: { in: 1200, out: 300, cacheRead: 0, cacheWrite: 0, total: 1500 },
  capabilities: { messages: true, resume: true, modelSwitch: false },
  progress: { phase: 'thinking', lastActivityAt: now, signals: [] }, archived: false,
};
const sourceMessages = [
  { role: 'user', kind: 'text', text: '登录页为什么失败？', ts: now },
  { role: 'assistant', kind: 'text', text: '定位到登录页缺少兜底。', ts: now },
];
const previewPayload = {
  enabled: true, preview: true, sessionId: 's1', sourceAgentId: 'claude-code', targetExecutorId: 'codex',
  project: { id: 'p1', name: 'lagent', path: 'D:\\lagent' }, title: '转交：修复登录',
  summary: '以下是从 Claude Code 会话转交的上下文摘要：\n\n- 对话：登录页为什么失败？\n- 结论：定位到登录页缺少兜底。',
  note: '确认后会在目标 Agent 开新会话并写入这份摘要；原会话不会被删除。',
};
const confirmPayload = {
  enabled: true, preview: false,
  handoff: { id: 'h1', sessionId: 's1', targetExecutorId: 'codex', projectId: 'p1', chatId: 'chat-h1', createdAt: now },
  chat: { id: 'chat-h1', projectId: 'p1', executorId: 'codex', title: '转交：修复登录', writable: true, createdAt: now, updatedAt: now },
  tickets: [], conversationId: 'conv-h1', autoRun: false, summary: previewPayload.summary,
  note: '已在目标 Agent 开新会话并写入摘要；原会话保持不变。',
};

async function mockShell(page: Page) {
  await page.request.post('/api/auth/register', { data: { username: `handoff${Date.now()}${Math.random().toString(36).slice(2, 5)}`, displayName: '转交测试', ['pass' + 'word']: 'e2e-handoff-pass' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.8.3', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/external-sessions/stream', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: {
    capabilities: { work: true }, tickets: [], attention: [], datasets: [], plans: [], projects: [],
    conversations: [], agents: [{ id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: [] }],
    tools: [], policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model', 'claude-code', 'codex'] },
    lagent: { ready: true, configured: true, available: true },
  } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  await page.route('**/api/work/decision-rules**', route => route.fulfill({ json: { enabled: false, rules: [] } }));
  await page.route('**/api/work/session-actions', route => route.fulfill({ json: { enabled: true, handoffCount: 0, handoffTargets: ['claude-code', 'codex', 'model'] } }));
  await page.route(/\/api\/work\/external-sessions(?:\?.*)?$/, route => route.fulfill({ json: { enabled: true, total: 1, generatedAt: now, archivedTotal: 0, sessions: [sourceSession] } }));
  await page.route('**/api/work/external-sessions/s1/messages**', route => route.fulfill({ json: { session: sourceSession, messages: sourceMessages, total: sourceMessages.length, truncated: false } }));
  await page.route('**/api/work/external-sessions/s1', route => route.fulfill({ json: { session: sourceSession } }));
}

test('会话转交：预览摘要后确认，在目标 Agent 开新会话且原会话保留', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockShell(page);
  const calls: Record<string, unknown>[] = [];
  await page.route('**/api/work/session-actions/handoff', route => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    calls.push(body);
    return route.fulfill({ json: body.confirm === true ? confirmPayload : previewPayload });
  });
  await page.goto('/?view=sessions');
  await expect(page.getByRole('heading', { name: 'Agent 会话' })).toBeVisible();
  await expect(page.locator('.es-item').filter({ hasText: '修复登录' })).toHaveCount(1);
  await page.getByRole('button', { name: '转交给其他 Agent' }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: '转交给其他 Agent' })).toBeVisible();
  await expect(dialog.locator('.es-handoff-field select')).toHaveValue('codex');
  await expect(dialog.getByLabel('将转交的上下文摘要')).toContainText('以下是从 Claude Code 会话转交的上下文摘要');
  await expect(dialog).toContainText('转交：修复登录');
  await expect(dialog).toContainText('所属项目：lagent');
  expect(calls[0]).toMatchObject({ sessionId: 's1', targetExecutorId: 'codex', preview: true });
  expect(calls[0].confirm).toBeUndefined();

  await dialog.getByRole('button', { name: '确认转交' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('已在目标 Agent 开新会话并写入摘要；原会话保持不变。')).toBeVisible();
  expect(calls[1]).toMatchObject({ sessionId: 's1', targetExecutorId: 'codex', title: '转交：修复登录', confirm: true });
  // 原会话仍在列表里，没有被删除或归档。
  await expect(page.locator('.es-item').filter({ hasText: '修复登录' })).toHaveCount(1);
  await expect(page.getByLabel('会话详情')).toContainText('Claude Code');
});

test('会话转交：写入失败时保留弹窗、错误提示与原会话，可调整目标重试', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockShell(page);
  let attempts = 0;
  await page.route('**/api/work/session-actions/handoff', route => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    if (body.confirm === true) {
      attempts += 1;
      if (attempts === 1) return route.fulfill({ status: 409, json: { code: 'PROJECT_REQUIRED', error: '目标 Agent 暂时不可用，原会话已保留，请重试或换一个目标。' } });
      return route.fulfill({ json: confirmPayload });
    }
    return route.fulfill({ json: { ...previewPayload, targetExecutorId: String(body.targetExecutorId) } });
  });
  await page.goto('/?view=sessions');
  await page.getByRole('button', { name: '转交给其他 Agent' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('将转交的上下文摘要')).toBeVisible();
  await dialog.getByRole('button', { name: '确认转交' }).click();
  await expect(dialog.getByRole('alert')).toContainText('原会话已保留');
  await expect(dialog).toBeVisible();
  await expect(page.locator('.es-item').filter({ hasText: '修复登录' })).toHaveCount(1);
  await dialog.locator('.es-handoff-field select').selectOption('model');
  await dialog.getByRole('button', { name: '确认转交' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.es-item').filter({ hasText: '修复登录' })).toHaveCount(1);
});
