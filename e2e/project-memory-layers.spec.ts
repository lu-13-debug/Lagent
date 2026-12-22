import { test, expect } from '@playwright/test';

const project = {
  id: 'p1', name: 'lagent', path: 'D:\\lagent', gitBranch: 'main', entryCount: 12, chatCount: 0, chats: [],
  createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-10T00:00:00.000Z'
};
const candidate = {
  id: 'n1', projectId: 'p1', scope: 'project', kind: 'trap', title: '先构建再跑测试',
  body: '规则：改完前端先构建。\n证据：run r1，event 12-18。\n陷阱：直接跑测试会用到旧 dist。',
  provenanceRunId: 'r1', provenanceThreadId: 't1', provenanceEventFrom: 12, provenanceEventTo: 18,
  artifactIds: [], confidence: 0.7, sourceTrust: 'mixed', status: 'candidate', validFrom: null, validTo: null,
  lastVerifiedAt: null, supersedesId: null, contentHash: 'h1', owner: 'local',
  createdAt: '2026-12-07T09:00:00.000Z', updatedAt: '2026-12-07T09:00:00.000Z'
};
const confirmed = {
  ...candidate,
  id: 'n0', kind: 'rule', title: '构建产物不进仓库', confidence: 0.9, status: 'confirmed',
  lastVerifiedAt: '2026-12-07T10:00:00.000Z', contentHash: 'h0'
};
const snapshot = {
  id: 's1', projectId: 'p1', compiledAt: '2026-12-07T09:30:00.000Z',
  noteIds: ['n0'], pageIds: [], bytes: 1200, hash: 'abcdef0123456789', previousSnapshotId: null
};
const latestSnapshot = {
  ...snapshot, id: 's2', compiledAt: '2026-12-07T10:30:00.000Z',
  noteIds: ['n0', 'n1'], bytes: 2048, hash: '1234567890abcdef', previousSnapshotId: 's1'
};

async function mockShell(page: any, options: { enabled?: boolean } = {}) {
  let enabled = options.enabled ?? true;
  let approved = false;
  let retired = false;
  const decisions: any[] = [];
  const rollbacks: string[] = [];
  const retires: string[] = [];
  let recompiles = 0;
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '1.2.0', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: {
    capabilities: { work: true }, tickets: [], attention: [], datasets: [],
    agents: [], tools: [], policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model'] }
  } }));
  await page.route('**/api/work/projects', route => route.fulfill({ json: { projects: [project] } }));
  await page.route('**/api/work/projects/p1/brief', route => route.fulfill({ json: { brief: null } }));
  await page.route('**/api/work/projects/p1/changes', route => route.fulfill({ json: { changes: [] } }));
  await page.route('**/api/work/projects/p1/memory', route => route.fulfill({ json: { projectId: 'p1', entries: [] } }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));

  await page.route('**/api/work/projects/p1/memory-settings', route => {
    if (route.request().method() === 'PUT') {
      enabled = route.request().postDataJSON().enabled === true;
      return route.fulfill({ json: { projectId: 'p1', enabled, updatedAt: '2026-12-07T11:00:00.000Z' } });
    }
    return route.fulfill({ json: { projectId: 'p1', enabled, updatedAt: enabled ? '2026-12-07T09:00:00.000Z' : null } });
  });
  await page.route('**/api/work/projects/p1/memory-notes**', route => {
    const rows = [confirmed, approved ? { ...candidate, status: 'confirmed', lastApprovedAt: '2026-12-07T11:00:00.000Z', lastVerifiedAt: null } : candidate]
      .filter(note => !(retired && note.id === 'n0'));
    const confirmedCount = rows.filter(note => note.status === 'confirmed').length;
    return route.fulfill({ json: {
      notes: rows,
      stats: {
        total: rows.length, candidate: approved ? 0 : 1, confirmed: confirmedCount,
        needsReview: 0, retired: retired ? 1 : 0, rejected: 0, superseded: 0, expired: 0
      }
    } });
  });
  await page.route('**/api/work/memory-notes/n1/decision', route => {
    decisions.push(route.request().postDataJSON());
    approved = true;
    return route.fulfill({ json: { note: { ...candidate, status: 'confirmed' }, snapshot: latestSnapshot } });
  });
  await page.route('**/api/work/memory-notes/n0/retire', route => {
    retires.push('n0');
    retired = true;
    return route.fulfill({ json: { note: { ...confirmed, status: 'retired' }, snapshot: null } });
  });
  await page.route('**/api/work/projects/p1/memory-dream', route => route.fulfill({
    json: { dream: { dreamRunId: 'd1', checked: 2, verified: 1, stale: 1, needsReview: 0, report: { verified: 1, stale: 1, needsReview: 0 } } }
  }));
  await page.route('**/api/work/projects/p1/memory-dreams**', route => route.fulfill({ json: { dreams: [] } }));
  await page.route('**/api/work/projects/p1/memory-pages**', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { pages: [], graph: { backlinks: {}, dangling: [], tags: [] } } });
    return route.fulfill({ json: { page: { id: 'pg1', projectId: 'p1', title: 'x', body: 'y', writer: 'desktop', version: 1, updatedAt: '2026-12-07T11:00:00.000Z' } } });
  });
  await page.route('**/api/work/projects/p1/memory-recompile', route => {
    recompiles += 1;
    return route.fulfill({ json: { snapshot: { ...latestSnapshot, id: 's4', pinned: false, previousSnapshotId: 's2' } } });
  });
  await page.route('**/api/work/projects/p1/injected-snapshots**', route => {
    const request = route.request();
    if (request.method() === 'POST') {
      const url = request.url();
      rollbacks.push(url.split('/').slice(-2)[0]);
      return route.fulfill({ json: { snapshot: { ...snapshot, id: 's3', previousSnapshotId: 's2' } } });
    }
    return route.fulfill({ json: { snapshots: [latestSnapshot, snapshot] } });
  });
  return { decisions, rollbacks, retires, recompiles: () => recompiles };
}

test('项目记忆页展示候选来源，可确认并回滚注入快照', async ({ page }) => {
  await page.request.post('/api/auth/register', { data: { username: `pmlayer${Date.now()}`, displayName: '记忆分层', password: 'test-password-123' } });
  const calls = await mockShell(page, { enabled: true });
  await page.goto('/');
  await page.getByRole('button', { name: '项目', exact: true }).click();
  await page.locator('.pj-card').filter({ hasText: 'lagent' }).getByRole('button', { name: '进入项目' }).click();
  await page.getByRole('tab', { name: /项目记忆/ }).click();

  await expect(page.getByText('经验记忆')).toBeVisible();
  const note = page.locator('.pj-layer-note').filter({ hasText: '先构建再跑测试' });
  await expect(note).toContainText('来源 r1 · 事件 12-18');
  await expect(note).toContainText('置信度 0.70');
  await expect(note).toContainText('最后核对 未核对');
  await expect(note).toContainText('来源含外部内容');

  await note.getByRole('button', { name: '确认' }).click();
  await expect.poll(() => calls.decisions.length).toBe(1);
  expect(calls.decisions[0]).toEqual({ decision: 'approve' });
  await expect(page.locator('.pj-layer-stats')).toContainText('候选 0');
  await expect(page.locator('.pj-layer-stats')).toContainText('已确认 2');

  await page.locator('.pj-layer-fold summary').filter({ hasText: '注入快照' }).click();
  await expect(page.locator('.pj-layer-snapshot')).toHaveCount(2);
  const older = page.locator('.pj-layer-snapshot').filter({ hasText: '1.2 KB' });
  await older.getByRole('button', { name: '回滚至此' }).click();
  await expect.poll(() => calls.rollbacks.length).toBe(1);
  expect(calls.rollbacks[0]).toBe('s1');

  await page.getByRole('button', { name: '重新编译' }).click();
  await expect.poll(() => calls.recompiles()).toBe(1);

  await page.locator('.pj-layer-fold summary').filter({ hasText: '已确认笔记' }).click();
  const confirmedNote = page.locator('.pj-layer-note').filter({ hasText: '构建产物不进仓库' });
  await confirmedNote.getByRole('button', { name: '退役' }).click();
  await expect.poll(() => calls.retires.length).toBe(1);
  await expect(page.locator('.pj-layer-stats')).toContainText('已退役 1');
  await page.screenshot({ path: 'artifacts/memory-layers.png', fullPage: true });
});

test('项目记忆默认关闭，开关打开后才请求候选笔记', async ({ page }) => {
  await page.request.post('/api/auth/register', { data: { username: `pmlayeroff${Date.now()}`, displayName: '记忆关闭', password: 'test-password-123' } });
  let notesRequested = 0;
  await mockShell(page, { enabled: false });
  page.on('request', request => { if (request.url().includes('/memory-notes')) notesRequested += 1; });
  await page.goto('/');
  await page.getByRole('button', { name: '项目', exact: true }).click();
  await page.locator('.pj-card').filter({ hasText: 'lagent' }).getByRole('button', { name: '进入项目' }).click();
  await page.getByRole('tab', { name: /项目记忆/ }).click();

  await expect(page.getByText('开启后，新会话开始时只读注入已确认的规则')).toBeVisible();
  expect(notesRequested).toBe(0);
  await page.getByLabel('启用').click();
  await expect(page.locator('.pj-layer-stats')).toContainText('候选 1');
  expect(notesRequested).toBeGreaterThan(0);
});
