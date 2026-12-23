import { test, expect } from '@playwright/test';

test('模型接入：检测到的 Agent 可选模型，供应商与网关端点排版整齐', async ({ page }) => {
  await page.request.post('/api/auth/register', {
    data: { username: `modelaccess${Date.now()}`, displayName: '模型接入测试', password: 'test-password-123' }
  });
  const bootstrap = {
    capabilities: { work: true },
    tickets: [], attention: [], datasets: [], projects: [], tools: [],
    agents: [
      { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['reads', 'writes'] },
      { id: 'claude-code', name: 'Claude Code', kind: 'cli', status: 'available', capabilities: ['reads', 'writes'] },
      { id: 'codex', name: 'Codex CLI', kind: 'cli', status: 'unavailable', capabilities: [] },
      { id: 'terminal', name: '受控终端', kind: 'tool', status: 'available', capabilities: [] }
    ],
    policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model', 'claude-code'], budgets: { maxConcurrent: 2, maxCallsPerTicket: 12, maxRuntimeMs: 3600000, maxTokensPerTicket: 200000 }, limits: { confirmDanger: true, extraRoots: [], browserHosts: [], githubRepos: [] } },
    lagent: { ready: true, configured: true, available: true },
    externalExecutors: true
  };
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '2.8.5', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  const policyState = { ...bootstrap.policy };
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: { ...bootstrap, policy: policyState } }));
  await page.route('**/api/work/conversations', route => route.fulfill({ json: { conversations: [] } }));
  await page.route('**/api/work/projects', route => route.fulfill({ json: { projects: [] } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/team-templates**', route => route.fulfill({ json: { templates: [] } }));
  await page.route('**/api/work/agents/roster', route => route.fulfill({ json: { agents: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [
    { id: 'claude-code', name: 'Claude Code', executorId: 'claude-code', kind: 'cli', command: 'claude', installed: true, version: '2.1.0', status: 'available', message: '' },
    { id: 'codex', name: 'Codex CLI', executorId: 'codex', kind: 'cli', command: 'codex', installed: false, version: null, status: 'unavailable', message: '未找到命令 codex；请先安装。' }
  ] } }));
  await page.route('**/api/model-hub', route => route.fulfill({ json: {
    credentials: [
      { id: 'c1', name: '工作账号', provider: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', protocol: 'chat-completions', hasKey: true, keyHint: 'sk-***1234', version: 1 },
      { id: 'c2', name: 'Claude 订阅', provider: 'Anthropic', baseUrl: 'https://api.anthropic.com', protocol: 'anthropic', hasKey: true, keyHint: 'sk-ant***9876', version: 1 }
    ],
    profiles: [
      { id: 'p1', name: 'DeepSeek 对话', model: 'deepseek-chat', credentialId: 'c1', capabilities: { efforts: ['default'], tools: true } },
      { id: 'p2', name: 'Claude Sonnet', model: 'claude-sonnet-4', credentialId: 'c2', capabilities: { efforts: ['default'], tools: true } }
    ],
    pools: [],
    workflow: { defaultProfileId: 'p1' },
    vault: { enabled: true, available: true }
  } }));
  await page.route('**/api/work/model-gateway', route => route.fulfill({ json: {
    enabled: true,
    token: 'lgw_demo_token_1234567890',
    tokenCreatedAt: '2026-12-20T03:00:00.000Z',
    endpoint: '/api/model-gateway/v1',
    anthropicBase: '/api/model-gateway',
    note: '复用模型中心凭据，不保存对话正文。',
    profiles: [
      { id: 'p1', name: 'DeepSeek 对话', model: 'deepseek-chat', provider: 'DeepSeek', host: 'api.deepseek.com', protocol: 'chat-completions', unavailable: false, isDefault: true },
      { id: 'p2', name: 'Claude Sonnet', model: 'claude-sonnet-4', provider: 'Anthropic', host: 'api.anthropic.com', protocol: 'anthropic', unavailable: false, isDefault: false }
    ],
    stats: { requests: 2, failures: 0, inputTokens: 100, outputTokens: 50, totalTokens: 150, updatedAt: '2026-12-20T04:00:00.000Z', byProfile: {}, recent: [] }
  } }));
  await page.route('**/api/work/ledger-git', route => route.fulfill({ json: { enabled: false } }));
  let policyBody: any = null;
  await page.route('**/api/work/policy', route => {
    if (route.request().method() !== 'PUT') return route.fulfill({ json: { policy: bootstrap.policy } });
    policyBody = route.request().postDataJSON();
    policyState.allowedExecutors = policyBody.allowedExecutors;
    return route.fulfill({ json: { policy: policyBody } });
  });

  await page.goto('/?view=model-access');
  await expect(page.getByRole('heading', { name: '模型接入', exact: true, level: 1 })).toBeVisible();

  const agentSection = page.getByRole('region', { name: '本机 Agent' });
  await expect(agentSection).toContainText('Lagent');
  await expect(agentSection).toContainText('Claude Code');
  await expect(agentSection).not.toContainText('受控终端');
  await expect(agentSection).toContainText('待配置');

  const claudeSelect = page.getByLabel('Claude Code 使用的模型');
  await claudeSelect.selectOption('claude-sonnet-4');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('lagent.climodels.v1') || '{}')['claude-code'])).toBe('claude-sonnet-4');

  const lagentSelect = page.getByLabel('Lagent 使用的模型');
  await lagentSelect.selectOption('p2');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('lagent.chatmodel.v1.composer') || '{}').profileId)).toBe('p2');

  const providerSection = page.getByRole('region', { name: '模型供应商' });
  await expect(providerSection).toContainText('DeepSeek');
  await expect(providerSection).toContainText('https://api.deepseek.com/v1');
  await expect(providerSection).toContainText('1 个模型');
  await expect(providerSection).toContainText('使用中');

  const endpointSection = page.getByRole('region', { name: '接口地址' });
  await expect(endpointSection).toContainText('/api/model-gateway/v1');

  const toggle = page.getByRole('switch', { name: 'Claude Code 开关' });
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect.poll(() => policyBody?.allowedExecutors).toEqual(['model']);
  await expect(toggle).toHaveAttribute('aria-checked', 'false');

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByLabel('Claude Code 使用的模型')).toBeVisible();
});
