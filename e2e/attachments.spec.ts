import { test, expect, type Page } from '@playwright/test';

const now = '2026-12-04T03:00:00.000Z';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z4z8AAAAASUVORK5CYII=', 'base64');
const bootstrap = {
  capabilities: { work: true },
  tickets: [],
  attention: [],
  datasets: [],
  agents: [{ id: 'model', name: 'Lagent', kind: 'model', status: 'available', capabilities: [] }],
  tools: [],
  policy: { mode: 'personal', acceptMode: 'explicit', allowedExecutors: ['model'] },
  lagent: { ready: true, configured: true, available: true }
};
const conversation = {
  id: 'conv-1', title: '看看附件', goal: '看看附件', host: 'lagent', projectId: null,
  participants: ['model'], ticketIds: [], turnCount: 1, lastPrompt: '看看附件', lastMode: 'auto',
  status: 'working', createdAt: now, updatedAt: now, turns: []
};

function attachmentOf(id: string, name: string, confirm: boolean) {
  const kind = /\.(png|jpe?g|gif|webp|avif|heic)$/i.test(name) ? 'image' : /\.(exe|sh|bat|cmd)$/i.test(name) ? 'binary' : 'text';
  return {
    id, taskId: 'draft-e2e', projectId: '', name, mime: kind === 'image' ? 'image/png' : 'text/plain', size: 12,
    sha256: 'a'.repeat(64), kind, storedPath: `.lagent/attachments/draft-e2e/${'a'.repeat(64)}.txt`,
    previewPath: kind === 'image' ? `.lagent/attachments/draft-e2e/${'a'.repeat(64)}.preview.webp` : undefined,
    thumbPath: kind === 'image' ? `.lagent/attachments/draft-e2e/${'a'.repeat(64)}.thumb.webp` : undefined,
    source: 'picker', state: 'ready', executable: kind === 'binary' && confirm, dangerous: false,
    createdAt: now
  };
}

async function stage(page: Page, { uploadDelayMs = 0 }: { uploadDelayMs?: number } = {}) {
  await page.request.post('/api/auth/register', { data: { username: `attach${Date.now()}`, displayName: '附件测试', password: '{{SECRET_5m2lqvua}}' } });
  await page.route('**/api/runtime', route => route.fulfill({ json: { mode: 'cloud', authRequired: true, serviceName: 'Lagent', version: '1.4.9', capabilities: { superagent: true, memory: true } } }));
  await page.route('**/api/work/events', route => route.abort());
  await page.route('**/api/work/bootstrap', route => route.fulfill({ json: bootstrap }));
  await page.route('**/api/work/windows**', route => route.fulfill({ json: { windows: [] } }));
  await page.route('**/api/work/providers**', route => route.fulfill({ json: { providers: [] } }));
  await page.route('**/api/work/checkpoints**', route => route.fulfill({ json: { checkpoints: [] } }));
  await page.route('**/api/work/command-palette**', route => route.fulfill({ json: { groups: [], recent: [], mcpPending: false } }));
  const state: {
    uploads: { name: string; confirm: boolean; task: string; source: string }[];
    messageBody: any;
    messageHits: number;
    failOnce: boolean;
  } = { uploads: [], messageBody: null, messageHits: 0, failOnce: true };
  let seq = 0;
  await page.route('**/api/work/attachments**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'POST' && url.pathname === '/api/work/attachments') {
      if (uploadDelayMs) await new Promise(resolve => setTimeout(resolve, uploadDelayMs));
      const name = decodeURIComponent(request.headers()['x-attachment-name'] || '');
      const confirm = request.headers()['x-attachment-confirm'] === '1';
      state.uploads.push({ name, confirm, task: request.headers()['x-attachment-task'] || '', source: request.headers()['x-attachment-source'] || '' });
      if (name === '失败.txt' && state.failOnce) {
        state.failOnce = false;
        return route.fulfill({ status: 500, json: { error: '网络不稳定，请重试。', code: 'ATTACHMENT_UPLOAD_FAILED' } });
      }
      if (name === 'install.exe' && !confirm) {
        return route.fulfill({ status: 409, json: { error: '可执行文件需要二次确认。', code: 'ATTACHMENT_EXECUTABLE_CONFIRM' } });
      }
      const id = `att-${++seq}`;
      return route.fulfill({ status: 201, json: { attachment: attachmentOf(id, name, confirm) } }).catch(() => undefined);
    }
    if (url.pathname.endsWith('/preview')) return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
    if (request.method() === 'DELETE') return route.fulfill({ json: { ok: true, id: url.pathname.split('/').pop() } });
    return route.fulfill({ json: { attachments: [] } });
  });
  await page.route('**/api/work/conversations', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: { conversations: [] } });
    return route.fulfill({ status: 201, json: { conversation } });
  });
  await page.route('**/api/work/conversations/conv-1/messages', route => {
    state.messageHits += 1;
    state.messageBody = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: { conversation, turn: { id: 'turn-1' }, tickets: [] } });
  });
  await page.route('**/api/work/conversations/conv-1', route => route.fulfill({ json: { conversation, tickets: [] } }));
  await page.route('**/api/work/conversations/conv-1/tickets', route => route.fulfill({ json: { tickets: [] } }));
  await page.route('**/api/work/threads/conv-1', route => route.fulfill({ json: { thread: { id: 'conv-1', timeline: [], inspector: { pendingApprovals: [] } } } }));
  await page.route('**/api/work/tickets**', route => route.fulfill({ json: { tickets: [] } }));
  return state;
}

const input = (page: Page) => page.locator('#sa-command');
const chips = (page: Page) => page.locator('.sa-attachment');

test('附件：选择与粘贴上传，发送时带 id，成功后清空', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const state = await stage(page);
  await page.goto('/?ui.attachments=1');
  await expect(input(page)).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles({ name: '会议记录.txt', mimeType: 'text/plain', buffer: Buffer.from('第一行') });
  await expect(chips(page)).toHaveCount(1);
  await expect(page.locator('.sa-attachment-name')).toHaveText('会议记录.txt');
  await expect(page.locator('.sa-attachment.is-ready')).toBeVisible();
  await expect(page.locator('.sa-attachment-meta')).toContainText('文本');

  // 粘贴截图：浏览器剪贴板里是 File，走同一套上传与 chip。
  await input(page).evaluate(element => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' }));
    element.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  });
  await expect(chips(page)).toHaveCount(2);
  await expect(page.locator('.sa-attachment img')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/attachments-chips.png' });

  await input(page).fill('看看这两份材料');
  await page.keyboard.press('Enter');
  await expect.poll(() => state.messageBody?.attachments).toEqual(['att-1', 'att-2']);
  await expect(chips(page)).toHaveCount(0);
  expect(state.uploads.map(item => item.source)).toEqual(['picker', 'paste']);
  expect(state.uploads.every(item => /^draft-/.test(item.task))).toBe(true);
});

test('附件：整页拖拽遮罩，放下后上传', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const state = await stage(page);
  await page.goto('/?ui.attachments=1');
  await expect(input(page)).toBeVisible();

  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(['# 说明'], '拖入.md', { type: 'text/markdown' }));
    document.querySelector('.sa-main')!.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  await expect(page.getByText('松开添加附件')).toBeVisible();
  await page.screenshot({ path: 'test-results/attachments-drag.png' });

  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(['# 说明'], '拖入.md', { type: 'text/markdown' }));
    document.querySelector('.sa-main')!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  await expect(page.getByText('松开添加附件')).toHaveCount(0);
  await expect(chips(page)).toHaveCount(1);
  await expect(page.locator('.sa-attachment-name')).toHaveText('拖入.md');
  expect(state.uploads[0]?.source).toBe('drag');
});

test('附件：失败可重试，可执行文件必须二次确认', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const state = await stage(page);
  await page.goto('/?ui.attachments=1');
  await expect(input(page)).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles({ name: '失败.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await expect(page.getByText('网络不稳定，请重试。')).toBeVisible();
  await expect(page.getByRole('button', { name: '重试上传 失败.txt' })).toBeVisible();
  await page.getByRole('button', { name: '重试上传 失败.txt' }).click();
  await expect(page.locator('.sa-attachment.is-ready')).toHaveCount(1);
  expect(state.uploads.filter(item => item.name === '失败.txt')).toHaveLength(2);

  await page.locator('input[type="file"]').setInputFiles({ name: 'install.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('MZ') });
  await expect(page.getByRole('button', { name: '确认上传' })).toBeVisible();
  await expect(page.locator('.sa-attachment.needs-confirm')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/attachments-executable.png' });
  await page.getByRole('button', { name: '确认上传' }).click();
  await expect(page.locator('.sa-attachment.is-ready')).toHaveCount(2);
  await expect(page.locator('.sa-attachment-meta').last()).toContainText('可执行文件（不会运行）');
  expect(state.uploads.find(item => item.name === 'install.exe')?.confirm).toBe(false);
  expect(state.uploads.filter(item => item.name === 'install.exe').at(-1)?.confirm).toBe(true);
});

test('附件：三个文件在 1 秒内出现 chip 并完成上传', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await stage(page);
  await page.goto('/?ui.attachments=1');
  await expect(input(page)).toBeVisible();

  const started = Date.now();
  await page.locator('input[type="file"]').setInputFiles([
    { name: '一.txt', mimeType: 'text/plain', buffer: Buffer.from('1') },
    { name: '二.txt', mimeType: 'text/plain', buffer: Buffer.from('2') },
    { name: '三.txt', mimeType: 'text/plain', buffer: Buffer.from('3') }
  ]);
  await expect(chips(page)).toHaveCount(3);
  await expect(page.locator('.sa-attachment.is-ready')).toHaveCount(3);
  expect(Date.now() - started).toBeLessThan(1000);
});

test('附件：上传中可取消，取消后 chip 消失', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await stage(page, { uploadDelayMs: 900 });
  await page.goto('/?ui.attachments=1');
  await expect(input(page)).toBeVisible();

  await page.locator('input[type="file"]').setInputFiles({ name: '大图.png', mimeType: 'image/png', buffer: Buffer.alloc(1024 * 1024, 1) });
  await expect(page.locator('.sa-attachment.is-uploading')).toHaveCount(1);
  await expect(page.getByRole('button', { name: '取消上传 大图.png' })).toBeVisible();
  await page.getByRole('button', { name: '取消上传 大图.png' }).click();
  await expect(chips(page)).toHaveCount(0);
  await page.waitForTimeout(1200);
  await expect(chips(page)).toHaveCount(0);
});

test('附件：开关关闭时不显示入口，拖拽不接管', async ({ page }) => {
  const state = await stage(page);
  await page.goto('/?ui.attachments=0');
  await expect(input(page)).toBeVisible();
  await expect(page.getByRole('button', { name: '添加附件' })).toHaveCount(0);

  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(['x'], 'no.txt', { type: 'text/plain' }));
    document.querySelector('.sa-main')!.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: data }));
    document.querySelector('.sa-main')!.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  await expect(chips(page)).toHaveCount(0);
  expect(state.uploads).toHaveLength(0);

  await input(page).fill('普通消息');
  await page.keyboard.press('Enter');
  await expect.poll(() => state.messageHits).toBe(1);
  expect(state.messageBody?.attachments).toBeUndefined();
});
