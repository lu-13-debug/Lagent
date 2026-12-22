import { test, expect, type Page } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

const deviceToken = 'D'.repeat(43);
const now = '2026-12-04T09:00:00.000Z';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z4z8AAAAASUVORK5CYII=', 'base64');
const bootstrap = {
  capabilities: { work: true }, tickets: [], attention: [],
  agents: [{ id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: ['chat'] }],
  policy: { allowedExecutors: ['model'] }, projects: [], conversations: [],
  lagent: { name: 'Lagent', executorId: 'model', ready: true, configured: true }
};
const conversation = {
  id: 'c2', title: '看看附件', goal: '看看附件', projectId: null, participants: ['model'],
  status: 'waiting', turnCount: 0, lastPrompt: '看看附件', lastMode: 'auto', createdAt: now, updatedAt: now
};

function attachmentOf(id: string, name: string) {
  return {
    id, taskId: 'draft-mobile', projectId: '', name, mime: name.endsWith('.png') ? 'image/png' : 'text/plain',
    size: 12, sha256: 'b'.repeat(64), kind: name.endsWith('.png') ? 'image' : 'text',
    storedPath: `.lagent/attachments/draft-mobile/${'b'.repeat(64)}.txt`,
    state: 'ready', executable: false, dangerous: false, createdAt: now
  };
}

async function stage(page: Page, { uploadDelayMs = 0 }: { uploadDelayMs?: number } = {}) {
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, capabilities: { superagent: true } } }));
  await page.route('**/api/mobile/pair/claim', route => route.fulfill({ status: 201, json: { deviceId: 'device-attach', deviceToken, expiresAt: new Date(Date.now() + 86400000).toISOString() } }));
  await page.route('**/api/mobile/events', route => route.abort());
  await page.route('**/api/mobile/notifications**', route => route.fulfill({ json: { notifications: [], unread: 0 } }));
  await page.route('**/api/mobile/approvals**', route => route.fulfill({ json: { approvals: [] } }));
  await page.route('**/api/mobile/plans', route => route.fulfill({ json: { plans: [] } }));
  await page.route('**/api/mobile/plans/*', route => route.fulfill({ status: 404, json: { error: '计划不存在', code: 'PLAN_NOT_FOUND' } }));
  await page.route('**/api/mobile/bootstrap', route => route.fulfill({ json: bootstrap }));
  const state: { uploads: { name: string; source: string; project: string; task: string }[]; sent: any; created: any } = { uploads: [], sent: null, created: null };
  let seq = 0;
  await page.route('**/api/mobile/attachments', async route => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fulfill({ json: { attachments: [] } });
    if (uploadDelayMs) await new Promise(resolve => setTimeout(resolve, uploadDelayMs));
    const name = decodeURIComponent(request.headers()['x-attachment-name'] || '');
    state.uploads.push({
      name, source: request.headers()['x-attachment-source'] || '',
      project: request.headers()['x-attachment-project'] || '', task: request.headers()['x-attachment-task'] || ''
    });
    return route.fulfill({ status: 201, json: { attachment: attachmentOf(`att-${++seq}`, name) } });
  });
  await page.route('**/api/mobile/attachments/**', route => route.fulfill({ json: { ok: true } }));
  await page.route('**/api/mobile/conversations', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { conversations: [] } });
    state.created = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: { conversation } });
  });
  await page.route('**/api/mobile/conversations/c2/messages', route => {
    state.sent = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: { conversation: { ...conversation, turnCount: 1, status: 'working' }, turn: { id: 'turn-1', index: 0, prompt: state.sent.text, mode: 'auto', agentIds: ['model'], runs: [] }, tickets: [] } });
  });
  await page.route('**/api/mobile/conversations/c2?**', route => route.fulfill({ json: { conversation: { ...conversation, turns: [], hasMore: false, nextBefore: null }, tickets: [] } }));
  await page.goto('/m?ui.attachments=1');
  await page.getByLabel('六位配对码').fill('123456');
  await page.getByRole('button', { name: '连接', exact: true }).click();
  await expect(page.getByRole('button', { name: '添加附件' })).toBeVisible();
  return state;
}

const sheet = (page: Page) => page.locator('.mob-attach-sheet');
const cells = (page: Page) => page.locator('.mob-attach-cell');

test('手机附件：拍照/相册选择、9 宫格预览排序删除，发送带 id 后清空', async ({ page }) => {
  const state = await stage(page);
  await page.getByRole('button', { name: '添加附件' }).click();
  await expect(sheet(page)).toBeVisible();

  const camera = sheet(page).locator('input[type="file"]').nth(0);
  const album = sheet(page).locator('input[type="file"]').nth(1);
  await expect(camera).toHaveAttribute('accept', 'image/*');
  await expect(camera).toHaveAttribute('capture', 'environment');
  await expect(album).toHaveAttribute('multiple', '');

  await camera.setInputFiles({ name: '现场一.png', mimeType: 'image/png', buffer: PNG });
  await expect(cells(page)).toHaveCount(1);
  // iOS 重新选择同一张照片：清空 input 后仍能再次触发。
  await camera.setInputFiles({ name: '现场二.png', mimeType: 'image/png', buffer: PNG });
  await expect(cells(page)).toHaveCount(2);
  await album.setInputFiles({ name: '相册.png', mimeType: 'image/png', buffer: PNG });
  await expect(cells(page)).toHaveCount(3);
  await expect(cells(page).locator('.mob-attach-open img')).toHaveCount(3);
  await expect(camera).toHaveValue('');
  await page.screenshot({ path: 'test-results/mobile-attachments-grid.png' });
  expect(state.uploads.map(item => item.source)).toEqual(['camera', 'camera', 'album']);
  expect(state.uploads.every(item => /^draft-/.test(item.task))).toBe(true);

  // 预览里前移/后移，调整发送顺序。
  await cells(page).first().locator('.mob-attach-open').click();
  await expect(page.getByRole('dialog', { name: '预览 现场一.png' })).toBeVisible();
  await page.getByRole('button', { name: '后移' }).click();
  await page.getByRole('button', { name: '关闭预览', exact: true }).click();
  await page.getByRole('button', { name: '移除 相册.png' }).click();
  await expect(cells(page)).toHaveCount(2);

  await sheet(page).getByRole('button', { name: '关闭', exact: true }).click();
  await page.getByLabel('消息').fill('看看这两张图');
  await page.getByRole('button', { name: '发送' }).click();
  await expect.poll(() => state.sent?.attachments).toEqual(['att-2', 'att-1']);
  expect(state.sent.text).toBe('看看这两张图');
  await expect(page.locator('.mob-attach-strip')).toHaveCount(0);
});

test('手机附件：离线先排队，恢复网络后自动续传', async ({ page }) => {
  const state = await stage(page);
  await page.getByRole('button', { name: '添加附件' }).click();
  await page.context().setOffline(true);
  await sheet(page).locator('input[type="file"]').nth(2).setInputFiles({ name: '离线.txt', mimeType: 'text/plain', buffer: Buffer.from('offline') });
  await expect(cells(page)).toHaveCount(1);
  await expect(cells(page).locator('.mob-attach-badge')).toHaveText('等待联网');
  expect(state.uploads).toHaveLength(0);
  await page.screenshot({ path: 'test-results/mobile-attachments-offline.png' });

  await page.context().setOffline(false);
  await expect(cells(page).first()).toHaveClass(/is-ready/);
  expect(state.uploads).toHaveLength(1);
  expect(state.uploads[0].name).toBe('离线.txt');
});

test('手机附件：最多 9 个，超出时提示且不丢已有附件', async ({ page }) => {
  await stage(page);
  await page.getByRole('button', { name: '添加附件' }).click();
  const files = Array.from({ length: 9 }, (_, index) => ({ name: `图-${index + 1}.png`, mimeType: 'image/png', buffer: PNG }));
  await sheet(page).locator('input[type="file"]').nth(1).setInputFiles(files);
  await expect(cells(page)).toHaveCount(9);
  await sheet(page).locator('input[type="file"]').nth(2).setInputFiles([
    { name: '超出.txt', mimeType: 'text/plain', buffer: Buffer.from('x') },
    { name: '也超出.txt', mimeType: 'text/plain', buffer: Buffer.from('y') }
  ]);
  await expect(page.getByText('一次最多 9 个附件')).toBeVisible();
  await expect(cells(page)).toHaveCount(9);
});

test('手机附件：上传中可取消，取消后 chip 消失', async ({ page }) => {
  await stage(page, { uploadDelayMs: 700 });
  await page.getByRole('button', { name: '添加附件' }).click();
  await sheet(page).locator('input[type="file"]').nth(2).setInputFiles({ name: '大文件.zip', mimeType: 'application/zip', buffer: Buffer.alloc(1024) });
  await expect(page.getByRole('button', { name: '取消上传 大文件.zip' })).toBeVisible();
  await expect(page.locator('.mob-attach-spin')).toBeVisible();
  await page.getByRole('button', { name: '取消上传 大文件.zip' }).click();
  await expect(cells(page)).toHaveCount(0);
  await page.waitForTimeout(900);
  await expect(cells(page)).toHaveCount(0);
});

test('手机附件：20MB 图片有进度可取消，Esc 关闭面板并回到触发按钮', async ({ page }) => {
  await stage(page, { uploadDelayMs: 1500 });
  const trigger = page.getByRole('button', { name: '添加附件' });
  await trigger.click();
  await expect(sheet(page)).toBeVisible();
  const big = Buffer.alloc(20 * 1024 * 1024, 1);
  await sheet(page).locator('input[type="file"]').nth(2).setInputFiles({ name: '二十兆.png', mimeType: 'image/png', buffer: big });
  await expect(page.getByRole('button', { name: '取消上传 二十兆.png' })).toBeVisible();
  await expect(cells(page).locator('.mob-attach-spin')).toBeVisible();
  await page.getByRole('button', { name: '取消上传 二十兆.png' }).click();
  await expect(cells(page)).toHaveCount(0);

  // 键盘：Esc 关闭面板，焦点回到「添加附件」。
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(trigger).toBeFocused();
});
