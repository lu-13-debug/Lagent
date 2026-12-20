import { test, expect, type Page } from '@playwright/test';

async function stage(page: Page) {
  await page.request.post('/api/auth/register', { data: { username: `sk${Date.now()}`, displayName: '技能测试', password: '{{SECRET_c9k3v1pa}}' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '1.4.9', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: { capabilities: { work: true }, tickets: [], attention: [], datasets: [], agents: [], tools: [], policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: [] }, lagent: { ready: true, configured: true, available: true } } }));
  await page.route('**/api/work/conversations', route => route.fulfill({ json: { conversations: [] } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  await page.route('**/api/work/plugins**', route => route.fulfill({ json: { available: false, catalog: [], installed: [], marketplaces: [] } }));
}

test('技能：停用、启用、更新与卸载走对应接口', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stage(page);
  const calls: string[] = [];
  let enabled = true;
  let skills: Record<string, unknown>[] = [{
    id: 'sk-1', name: 'demo-skill', description: '演示技能', version: 'aaaaaaaaaaaa', digest: 'aaaaaaaaaaaa',
    scope: 'global', projectId: null, source: { type: 'local', repo: 'local', commit: 'local', ref: '', path: '.', localPath: '/tmp/source' }, targetPath: '/tmp/demo-skill', files: [],
    enabled: true, missing: false, installedAt: '2026-11-05T03:00:00.000Z', updatedAt: '2026-11-05T03:00:00.000Z',
  }];
  await page.route('**/api/work/skills**', route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const action = path.split('/').filter(Boolean).at(-1) || '';
    if (request.method() === 'GET') return route.fulfill({ json: { skills, catalog: [] } });
    if (request.method() === 'DELETE') {
      calls.push('remove');
      skills = [];
      return route.fulfill({ json: { id: 'sk-1', removed: true, backup: '/tmp/backup-demo-skill' } });
    }
    if (action === 'disable' || action === 'enable') {
      enabled = action === 'enable';
      calls.push(action);
      skills = skills.map(skill => ({ ...skill, enabled }));
      return route.fulfill({ json: { skill: skills[0] } });
    }
    if (action === 'update') {
      calls.push('update');
      skills = skills.map(skill => ({ ...skill, version: 'bbbbbbbbbbbb', updatedAt: '2026-11-06T03:00:00.000Z' }));
      return route.fulfill({ json: { skill: skills[0], backup: '/tmp/backup-demo-skill' } });
    }
    return route.fulfill({ status: 404, json: { error: 'unknown skill action' } });
  });

  await page.goto('/?view=skills');
  await expect(page.getByText('演示技能')).toBeVisible();
  await expect(page.getByRole('button', { name: '启用', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '停用', exact: true })).toBeEnabled();

  // 停用 → 列表刷新为已停用，按钮互换。
  await page.getByRole('button', { name: '停用', exact: true }).click();
  await expect.poll(() => calls).toContain('disable');
  await expect(page.getByText('· 已停用')).toBeVisible();
  await expect(page.getByRole('button', { name: '启用', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: '停用', exact: true })).toBeDisabled();

  // 启用 → 恢复。
  await page.getByRole('button', { name: '启用', exact: true }).click();
  await expect.poll(() => calls).toContain('enable');
  await expect(page.getByText('· 已停用')).toHaveCount(0);

  // 更新 → 调更新接口并提示备份。
  await page.getByRole('button', { name: '更新', exact: true }).click();
  await expect.poll(() => calls).toContain('update');
  await expect(page.getByText('技能已更新，旧版本已备份。')).toBeVisible();

  // 卸载 → 确认后删除，列表变空。
  page.on('dialog', dialog => void dialog.accept());
  await page.getByRole('button', { name: /卸载/ }).first().click();
  await expect.poll(() => calls).toContain('remove');
  await expect(page.getByText('还没有安装技能。去「发现」里选一个，或贴一个 GitHub 仓库地址。')).toBeVisible();
});

test('插件命令页按当前项目读取项目级插件命令', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stage(page);
  let commandQuery = '';
  await page.route('**/api/work/projects**', route => route.fulfill({ json: { projects: [{ id: 'p1', name: '演示项目', path: 'D:\\demo', chats: [] }] } }));
  await page.route('**/api/market/plugins**', route => route.fulfill({ json: { source: 'local', url: '', plugins: [] } }));
  await page.route('**/api/work/market/installed', route => route.fulfill({ json: { plugins: [] } }));
  await page.route('**/api/work/commands**', route => {
    commandQuery = new URL(route.request().url()).search;
    return route.fulfill({ json: { commands: [{ id: 'cmd-1', name: 'demo-command', description: '演示命令', body: '请先检查项目，再给出结论。', pluginName: 'demo-pack', scope: 'project', projectId: 'p1' }] } });
  });

  await page.goto('/?view=skills');
  await page.getByRole('tab', { name: '命令', exact: true }).click();
  await expect(page.locator('.sa-ops-row').filter({ hasText: 'demo-command' })).toBeVisible();
  expect(commandQuery).toContain('projectId=p1');
});
