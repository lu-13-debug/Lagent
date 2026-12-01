import test from 'node:test';
import assert from 'node:assert/strict';

const update = await import('./mobile-update.ts');

test('版本比较只看数字段，较新才提示', () => {
  assert.equal(update.isNewerVersion('1.4.0', '1.3.0'), true);
  assert.equal(update.isNewerVersion('1.10.0', '1.9.0'), true);
  assert.equal(update.isNewerVersion('1.4.0', '1.4.0'), false);
  assert.equal(update.isNewerVersion('1.3.9', '1.4.0'), false);
  for (const value of ['1.4.0-rc.1', 'v1.4.0', '1.4', '']) assert.equal(update.isNewerVersion(value, '1.3.0'), false, value);
  assert.equal(update.isNewerVersion('1.4.0', 'dev'), false);
});

test('检查更新：仅服务端版本更新时返回新版本，异常一律静默', async () => {
  const reply = (body, status = 200) => async () => new Response(JSON.stringify(body), { status });
  assert.equal(await update.checkMobileUpdate('1.3.0', reply({ version: '1.4.0' })), '1.4.0');
  assert.equal(await update.checkMobileUpdate('1.4.0', reply({ version: '1.4.0' })), null);
  assert.equal(await update.checkMobileUpdate('1.3.0', reply({ version: '1.4.0' }, 503)), null);
  await assert.rejects(update.checkMobileUpdate('1.3.0', async () => { throw new Error('offline'); }));
});

test('外壳版本：桥接优先，旧 Android WebView 也能识别', () => {
  assert.equal(update.shellVersion({ version: () => '1.4.0' }), '1.4.0');
  assert.equal(update.shellVersion({ version: () => 'dev' }), null);
  assert.equal(update.shellVersion({ version: () => { throw new Error('bridge'); } }), null);
  assert.equal(update.shellVersion(null), null);
  const webview = 'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36';
  assert.equal(update.isAndroidShell(webview), true);
  assert.equal(update.isAndroidShell(webview.replace('; wv', '')), false);
  assert.equal(update.isAndroidShell('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), false);
  assert.equal(update.isAndroidShell('', { version: () => '1.4.0' }), true);
});

test('外壳更新：仅较新且安装包地址可信时提示，读不到版本按 0.0.0 处理', () => {
  const apk = 'https://github.com/lu-13-debug/Lagent/releases/download/v1.4.2/Lagent-android-1.4.2.apk';
  assert.deepEqual(update.checkShellUpdate(null, '1.4.2', apk), { version: '1.4.2', apk });
  assert.deepEqual(update.checkShellUpdate('1.4.0', '1.4.2', apk), { version: '1.4.2', apk });
  assert.equal(update.checkShellUpdate('1.4.2', '1.4.2', apk), null);
  assert.deepEqual(update.checkShellUpdate('1.4.1', '1.4.2', apk), { version: '1.4.2', apk });
  assert.equal(update.checkShellUpdate('1.4.0', '1.4.2', 'http://example.test/a.apk'), null);
  assert.equal(update.checkShellUpdate('1.4.0', '1.4.2', ''), null);
  assert.equal(update.checkShellUpdate('1.4.0', '', apk), null);
});
