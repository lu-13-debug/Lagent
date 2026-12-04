import { test, expect, type Page } from '@playwright/test';

const created = '2026-11-05T03:00:00.000Z';
const ticket = {
  id: 't-1', title: '检查 GitHub 仓库状态', status: 'completed' as const, stage: 'completed',
  source: 'manual', executor: 'analysis', summary: '已完成。', datasetId: 'd1',
  createdAt: created, updatedAt: '2026-11-05T03:01:00.000Z',
};
const bootstrap = {
  capabilities: { work: true },
  tickets: [ticket],
  attention: [],
  datasets: [],
  agents: [
    { id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: [] },
    { id: 'analysis', name: '分析执行器', kind: 'analysis', status: 'available', capabilities: [] },
  ],
  tools: [],
  policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model', 'analysis'] },
  lagent: { ready: true, configured: true, available: true },
};

const entry = (name: string, path: string, type: 'dir' | 'file', kind: string, extra: Record<string, unknown> = {}) => ({
  name, path, type, ext: type === 'dir' ? '' : name.split('.').pop()?.toLowerCase() || '', kind,
  previewable: type === 'file' && kind !== 'unsupported', locked: false, size: 128, modifiedAt: created, ...extra
});

const rootEntries = [
  entry('docs', 'docs', 'dir', 'dir'),
  entry('README.md', 'README.md', 'file', 'markdown'),
  entry('logo.png', 'logo.png', 'file', 'image'),
  entry('manual.pdf', 'manual.pdf', 'file', 'pdf'),
  entry('data.bin', 'data.bin', 'file', 'unsupported'),
  entry('remote.md', 'remote.md', 'file', 'markdown'),
  entry('.env', '.env', 'file', 'text', { previewable: false, locked: true })
];
const docsEntries = [entry('guide.md', 'docs/guide.md', 'file', 'markdown')];

const previewOf = (path: string) => {
  const common = { path, name: path.split('/').pop() || path, ext: path.split('.').pop() || '', mime: 'text/markdown', size: 128, modifiedAt: created };
  if (path === 'README.md') return { ...common, kind: 'markdown', text: '# 项目说明\n\n这是坞内预览。' };
  if (path === 'docs/guide.md') return { ...common, kind: 'markdown', text: '# 使用指南\n\n目录展开后仍然保留。' };
  if (path === 'logo.png') return { ...common, kind: 'image', mime: 'image/png' };
  if (path === 'manual.pdf') return { ...common, kind: 'pdf', mime: 'application/pdf' };
  return { ...common, kind: 'unsupported', mime: 'application/octet-stream', message: '这个格式暂不支持在线预览。' };
};

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAKAAAABkCAIAAACO1KzYAAAAsUlEQVR42u3RAQkAAAgEse9jEpsa0xoig0twy3TpcbEAsAALsAALsAALMGABFmABFmABFmDAAizAAizAAizAAgxYgAVYgAVYgAUYsAALsAALsAALMGABFmABFmABFmABBizAAizAAizAAgxYgAVYgAVYgAUYsAuABViABViABViAAQuwAAuwAAuwAAMWYAEWYAEWYAEWYMACLMACLMACLMCABViABViABViAAQuwAOteC09eWgx7B4nsAAAAAElFTkSuQmCC', 'base64');

async function stageProject(page: Page) {
  await page.request.post('/api/auth/register', { data: { username: `preview${Date.now()}`, displayName: '预览测试', password: 'Lagent-e2e-2026' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '1.4.9', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: bootstrap }));
  await page.route('**/api/work/conversations', route => route.fulfill({ json: { conversations: [] } }));
  await page.route('**/api/work/tickets/t-1', route => route.fulfill({ json: { ticket, assignments: [], reports: [], activity: [], artifacts: [], project: { id: 'p-1', name: '示例项目', path: 'D:/demo', gitBranch: 'main' } } }));
  await page.route('**/api/work/threads/t-1', route => route.fulfill({ json: { thread: { id: 't-1', timeline: [], inspector: { pendingApprovals: [] } } } }));
  await page.route('**/api/work/projects/p-1/changes', route => route.fulfill({ json: { changes: [{
    id: 'c-1', projectId: 'p-1', projectChatId: '', ticketId: 't-1', executorId: 'analysis',
    title: '整理文档', summary: '', files: ['README.md', 'docs/guide.md'], sessionId: '', status: 'completed',
    source: 'auto', createdAt: created, updatedAt: created
  }] } }));
  await page.route('**/api/work/projects/p-1/file**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/file/preview')) {
      const path = url.searchParams.get('path') || '';
      if (path === 'remote.md') return route.fulfill({ status: 503, json: { error: '那台电脑上的节点不在线，请先在那台电脑上打开 Lagent', code: 'NODE_OFFLINE' } });
      return route.fulfill({ json: previewOf(path) });
    }
    if (url.pathname.endsWith('/files')) {
      const dir = url.searchParams.get('path') || '';
      const entries = dir === 'docs' ? docsEntries : rootEntries;
      return route.fulfill({ json: { root: 'D:/demo', path: dir, parent: dir ? '' : null, entries, truncated: false } });
    }
    const filePath = url.searchParams.get('path') || '';
    if (filePath.endsWith('.pdf')) return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body style="font:16px sans-serif;padding:24px">PDF 预览占位</body></html>' });
    return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
  });
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
}

const widthOf = async (page: Page) => (await page.locator('.sa-workbench').boundingBox())?.width || 0;

test('文件树与坞内预览：类型矩阵、宽度联动、远程离线与按任务记忆', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 960 });
  await stageProject(page);
  const pageErrors: string[] = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/?ticket=t-1');

  const rail = page.locator('.sa-workbench');
  await expect(rail).toBeVisible();
  await rail.getByRole('tab', { name: /^文件/ }).click();
  await expect(rail.getByText('本轮产物')).toBeVisible();
  await expect(rail.getByText('项目文件')).toBeVisible();
  await expect(rail.getByRole('treeitem', { name: /README\.md/ })).toBeVisible();

  // 目录懒加载；折叠与展开不丢状态。
  await rail.getByRole('treeitem', { name: /docs/ }).click();
  await expect(rail.getByRole('treeitem', { name: /guide\.md/ })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('rail-preview-tree.png') });

  // Markdown：坞内预览，右坞 480，对话 ≥ 520；返回恢复 300，目录仍展开。
  const previewStarted = Date.now();
  await rail.getByRole('treeitem', { name: /README\.md/ }).click();
  await expect(rail.getByRole('heading', { name: '项目说明' })).toBeVisible();
  expect(Date.now() - previewStarted).toBeLessThan(300);
  await page.screenshot({ path: testInfo.outputPath('rail-preview-markdown.png') });
  await expect.poll(() => widthOf(page)).toBe(480);
  const mainWidth = (await page.locator('.sa-main').boundingBox())?.width || 0;
  expect(mainWidth).toBeGreaterThanOrEqual(520);
  await rail.getByRole('button', { name: '返回文件列表' }).click();
  await expect.poll(() => widthOf(page)).toBe(300);
  await expect(rail.getByRole('treeitem', { name: /guide\.md/ })).toBeVisible();

  // 切走再切回文件 tab，目录展开状态不丢。
  await rail.getByRole('tab', { name: /^任务/ }).click();
  await rail.getByRole('tab', { name: /^文件/ }).click();
  await expect(rail.getByRole('treeitem', { name: /guide\.md/ })).toBeVisible();

  // 图片、PDF、不支持类型。
  await rail.getByRole('treeitem', { name: /logo\.png/ }).click();
  await expect(rail.locator('.sa-rail-preview-body img')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('rail-preview-image.png') });
  await rail.getByRole('button', { name: '返回文件列表' }).click();

  await rail.getByRole('treeitem', { name: /manual\.pdf/ }).click();
  await expect(rail.locator('.sa-rail-preview-body iframe')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('rail-preview-pdf.png') });
  await rail.getByRole('button', { name: '返回文件列表' }).click();

  await rail.getByRole('treeitem', { name: /data\.bin/ }).click();
  await expect(rail.getByText('文件暂不支持在线预览')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('rail-preview-unsupported.png') });
  await expect(rail.getByRole('link', { name: '下载文件' }).last()).toBeVisible();
  await rail.getByRole('button', { name: '返回文件列表' }).click();

  // 远程离线：明确文案，不自动重试。
  await rail.getByRole('treeitem', { name: /remote\.md/ }).click();
  await expect(rail.getByText('那台电脑不在线')).toBeVisible();
  await expect(rail.locator('.sa-rail-preview-hint')).toContainText('在那台电脑上打开 Lagent');
  await page.screenshot({ path: testInfo.outputPath('rail-preview-offline.png') });
  await expect(rail.getByRole('button', { name: '重试' })).toHaveCount(0);
  await rail.getByRole('button', { name: '返回文件列表' }).click();

  // 敏感文件只提示，不进预览。
  await rail.getByRole('treeitem', { name: /\.env/ }).click();
  await expect(rail.getByText(/敏感文件，不提供预览/)).toBeVisible();
  await expect.poll(() => widthOf(page)).toBe(300);

  // 预览文件按任务记忆：刷新后仍停在 guide.md 的预览。
  await rail.getByRole('treeitem', { name: /guide\.md/ }).click();
  await expect(rail.getByRole('heading', { name: '使用指南' })).toBeVisible();
  await page.reload();
  await expect(rail.getByRole('heading', { name: '使用指南' })).toBeVisible();
  await expect.poll(() => widthOf(page)).toBe(480);

  // 2.0 左栏收窄到 224 后，1280 仍放得下；1200 放不下 480 + 520 时改浮层，仍不挤压对话。
  await page.setViewportSize({ width: 1200, height: 960 });
  await expect(rail).toHaveCSS('position', 'fixed');
  await expect.poll(() => widthOf(page)).toBe(480);
  const narrowMain = (await page.locator('.sa-main').boundingBox())?.width || 0;
  expect(narrowMain).toBeGreaterThanOrEqual(520);
  await rail.getByRole('button', { name: '返回文件列表' }).click();
  await expect(rail).toHaveCSS('position', 'relative');
  await expect.poll(() => widthOf(page)).toBe(300);

  expect(pageErrors).toEqual([]);
});
