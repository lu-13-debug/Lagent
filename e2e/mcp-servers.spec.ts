import { test, expect } from '@playwright/test';

const runtime = { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.3.0', capabilities: { superagent: true } };
const bootstrap = {
  capabilities: { work: true }, tickets: [], attention: [], datasets: [], tools: [],
  agents: [{ id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: [] }],
  policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model'] }
};

async function mockShell(page: any) {
  await page.route('**/api/runtime', route => route.fulfill({ json: runtime }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: bootstrap }));
  await page.route('**/api/work/projects', route => route.fulfill({ json: { projects: [] } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
}

async function openMcpPanel(page: any) {
  await page.goto('/');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('button', { name: '协作与自动化', exact: true }).click();
  await page.getByRole('tab', { name: 'MCP 客户端' }).click();
  await expect(page.locator('.sa-ops-card')).toBeVisible();
}

test('新建 MCP 服务器：测试连接拿到的原始工具名会随保存提交', async ({ page }) => {
  await page.request.post('/api/auth/register', { data: { username: `mcpnew${Date.now()}`, displayName: 'MCP 新建', password: 'test-password-123' } });
  const posted: any[] = [];
  let servers: any[] = [];
  let tested: any = null;
  await mockShell(page);
  await page.route('**/api/work/mcp/servers', route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      posted.push(body);
      const row = { id: body.name, name: body.name, command: body.command, args: body.args || [], enabled: body.enabled !== false, tools: body.tools || [], envKeys: [], cwd: '', source: 'manual' };
      servers = [...servers.filter(item => item.id !== row.id), row];
      return route.fulfill({ status: 201, json: { server: row } });
    }
    return route.fulfill({ json: { servers, projectConfig: false } });
  });
  await page.route('**/api/work/mcp/test', route => {
    tested = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true, tools: 2, schemas: ['mcp__calc__add', 'mcp__calc__subtract'], toolNames: ['add', 'subtract'], servers: [{ id: 'calc', ok: true, tools: 2 }] } });
  });

  await openMcpPanel(page);
  const save = page.getByRole('button', { name: '保存服务器' });
  await page.getByLabel('名称').fill('calc');
  await page.getByRole('textbox', { name: '命令', exact: true }).fill('node');
  await expect(save).toBeDisabled();
  await expect(page.getByText('请先测试连接；修改命令、参数或环境变量后需要重新测试。')).toBeVisible();
  await page.getByRole('button', { name: '测试连接' }).click();
  await expect(page.getByText('连接成功，发现 2 个工具：add、subtract')).toBeVisible();
  await expect.poll(() => tested?.name).toBe('calc');
  expect('tools' in tested).toBe(false);
  expect('enabled' in tested).toBe(false);
  expect('confirmChange' in tested).toBe(false);
  await expect(save).toBeEnabled();
  await save.click();

  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0].tools).toEqual(['add', 'subtract']);
  expect(posted[0].tools.some((name: string) => name.startsWith('mcp__'))).toBe(false);
});

test('测试成功后修改参数会失效，重新测试后恢复保存', async ({ page }) => {
  await page.request.post('/api/auth/register', { data: { username: `mcpretest${Date.now()}`, displayName: 'MCP 重测', password: 'test-password-123' } });
  const posted: any[] = [];
  const testBodies: any[] = [];
  await mockShell(page);
  await page.route('**/api/work/mcp/servers', route => {
    if (route.request().method() === 'POST') {
      posted.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: { server: {} } });
    }
    return route.fulfill({ json: { servers: [], projectConfig: false } });
  });
  await page.route('**/api/work/mcp/test', route => {
    const body = route.request().postDataJSON();
    testBodies.push(body);
    const toolNames = testBodies.length === 1 ? ['add', 'subtract'] : ['multiply'];
    return route.fulfill({ json: { ok: true, tools: toolNames.length, schemas: toolNames.map(name => `mcp__calc__${name}`), toolNames, servers: [{ id: 'calc', ok: true, tools: toolNames.length }] } });
  });

  await openMcpPanel(page);
  const save = page.getByRole('button', { name: '保存服务器' });
  const success = page.getByText('连接成功，发现 2 个工具：add、subtract');
  await page.getByLabel('名称').fill('calc');
  await page.getByRole('textbox', { name: '命令', exact: true }).fill('node');
  await page.getByRole('button', { name: '测试连接' }).click();
  await expect(success).toBeVisible();
  await expect(save).toBeEnabled();
  expect('tools' in testBodies[0]).toBe(false);
  expect('enabled' in testBodies[0]).toBe(false);
  expect('confirmChange' in testBodies[0]).toBe(false);

  await page.getByLabel('参数（空格分隔）').fill('new.js');
  await expect(save).toBeDisabled();
  await expect(success).toHaveCount(0);
  await expect(page.getByText('请先测试连接；修改命令、参数或环境变量后需要重新测试。')).toBeVisible();
  expect(posted.length).toBe(0);

  const retested = page.getByText('连接成功，发现 1 个工具：multiply');
  await page.getByRole('button', { name: '测试连接' }).click();
  await expect(retested).toBeVisible();
  await expect(save).toBeEnabled();
  expect(testBodies).toHaveLength(2);
  expect('tools' in testBodies[1]).toBe(false);
  expect('enabled' in testBodies[1]).toBe(false);
  expect('confirmChange' in testBodies[1]).toBe(false);

  await save.click();
  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0].tools).toEqual(['multiply']);
  expect(posted[0].args).toEqual(['new.js']);
});

test('同名编辑 MCP 服务器：工具白名单与启停状态不丢', async ({ page }) => {
  await page.request.post('/api/auth/register', { data: { username: `mcpedit${Date.now()}`, displayName: 'MCP 编辑', password: 'test-password-123' } });
  const posted: any[] = [];
  const existing = { id: 'calc', name: 'calc', command: 'node', args: ['old.js'], enabled: false, tools: ['add', 'subtract'], envKeys: [], cwd: '', source: 'manual' };
  await mockShell(page);
  await page.route('**/api/work/mcp/servers', route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      posted.push(body);
      return route.fulfill({ status: 201, json: { server: { ...existing, ...body } } });
    }
    return route.fulfill({ json: { servers: [existing], projectConfig: false } });
  });

  await openMcpPanel(page);
  await page.getByLabel('名称').fill('calc');
  await page.getByLabel('参数（空格分隔）').fill('new.js');
  await expect(page.getByText('将更新已保存的服务器（来源：手动添加）。')).toBeVisible();
  await expect(page.getByText('工具白名单：add、subtract（保存时保留）')).toBeVisible();
  await page.getByLabel('我确认修改命令、参数、环境变量与工具白名单').check();
  await page.getByRole('button', { name: '保存服务器' }).click();

  await expect.poll(() => posted.length).toBe(1);
  expect(posted[0].tools).toEqual(['add', 'subtract']);
  expect(posted[0].enabled).toBe(false);
  expect(posted[0].args).toEqual(['new.js']);
  expect(posted[0].confirmChange).toBe(true);
});

test('测试连接没有发现工具时给出明确提示', async ({ page }) => {
  await page.request.post('/api/auth/register', { data: { username: `mcpempty${Date.now()}`, displayName: 'MCP 空工具', password: 'test-password-123' } });
  await mockShell(page);
  await page.route('**/api/work/mcp/servers', route => route.fulfill({ json: { servers: [], projectConfig: false } }));
  await page.route('**/api/work/mcp/test', route => route.fulfill({ json: { ok: true, tools: 0, schemas: [], toolNames: [], servers: [{ id: 'calc', ok: true, tools: 0 }] } }));

  await openMcpPanel(page);
  await page.getByLabel('名称').fill('calc');
  await page.getByRole('button', { name: '测试连接' }).click();
  await expect(page.getByText('连接成功，但没有发现工具；保存后工具注册表不会显示该服务器的工具。')).toBeVisible();
  await expect(page.getByRole('button', { name: '保存服务器' })).toBeEnabled();
});
