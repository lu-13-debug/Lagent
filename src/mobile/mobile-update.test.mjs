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
