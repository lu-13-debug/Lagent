import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createHash, createHmac, createPublicKey, randomBytes, verify as cryptoVerify } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createWebPush, parseSubscription } from './work/web-push.js';

const b64url = buffer => Buffer.from(buffer).toString('base64url');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

function fixture(t, { env = {}, response } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-web-push-'));
  const store = new Store(join(dir, 'data'));
  const calls = [];
  let tick = 0;
  let reply = response || (() => ({ ok: true, status: 201 }));
  const push = createWebPush(store, {
    dataDir: dir,
    env,
    now: () => Date.UTC(2026, 10, 28, 8, 0, 0) + (tick++) * 1000,
    fetchImpl: async (url, init) => { calls.push({ url, init }); return reply(url, init); }
  });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { dir, store, push, calls, setReply: value => { reply = value; } };
}

function browserKeys() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    ecdh,
    auth,
    subscription: (endpoint = 'https://push.example.com/send/abc') => ({
      endpoint,
      keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth) }
    })
  };
}

// 测试端按 RFC 8291 解密，确认服务端加密与密钥派生确实正确，而不是只发了一段字节。
function decrypt(body, ecdh, auth) {
  const salt = body.subarray(0, 16);
  assert.equal(body.readUInt32BE(16), 4096, 'record size');
  assert.equal(body.readUInt8(20), 65, 'key id length');
  const asPublic = body.subarray(21, 86);
  const ciphertext = body.subarray(86);
  const shared = ecdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), asPublic]);
  const ikm = hmac(hmac(auth, shared), Buffer.concat([keyInfo, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(ciphertext.subarray(-16));
  const plaintext = Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);
  assert.equal(plaintext.at(-1), 2, '记录分隔符');
  return JSON.parse(plaintext.subarray(0, -1).toString('utf8'));
}

test('订阅校验：只接受 HTTPS 与合法的 P-256 / 16 字节认证密钥', t => {
  const { push, store, dir } = fixture(t);
  const keys = browserKeys();
  assert.throws(() => parseSubscription({ endpoint: 'http://push.example.com/x', keys: keys.subscription().keys }), /HTTPS/);
  assert.throws(() => parseSubscription({ endpoint: 'https://push.example.com/x', keys: { p256dh: 'abc', auth: b64url(keys.auth) } }), /公钥无效/);
  assert.throws(() => parseSubscription({ endpoint: 'https://push.example.com/x', keys: { p256dh: b64url(keys.ecdh.getPublicKey()), auth: 'abc' } }), /认证密钥无效/);
  assert.throws(() => push.subscribe({ ownerId: 'local', subscription: { endpoint: 'https://push.example.com/x', keys: {} } }), /公钥无效/);

  const saved = push.subscribe({ ownerId: 'local', deviceId: 'd-1', subscription: keys.subscription() });
  assert.equal(saved.subscription.endpoint, 'https://push.example.com/send/abc');
  assert.equal(push.status('local').subscriptions, 1);
  assert.equal(push.status('other').subscriptions, 0);
  const publicKey = Buffer.from(push.status().publicKey, 'base64url');
  assert.equal(publicKey.length, 65);
  assert.equal(publicKey[0], 4);
  // VAPID 私钥持久化在 dataDir，重新实例化后公钥不变。
  const reopened = createWebPush(store, { dataDir: dir });
  assert.equal(reopened.status().publicKey, push.status().publicKey);
});

test('发送：负载按 RFC 8291 加密，VAPID JWT 可验证且 aud 正确', async t => {
  const { push, calls } = fixture(t);
  const keys = browserKeys();
  push.subscribe({ ownerId: 'local', subscription: keys.subscription() });

  const result = await push.send('local', { title: '任务完成', body: '修复结算页已结束', threadId: 'th-1', url: '/m?ticket=t-1' });
  assert.deepEqual(result, { sent: 1, removed: 0, failed: 0 });
  const call = calls[0];
  assert.equal(call.url, 'https://push.example.com/send/abc');
  assert.equal(call.init.headers.get('content-encoding'), 'aes128gcm');
  assert.equal(call.init.headers.get('ttl'), '86400');
  assert.equal(call.init.headers.get('urgency'), 'normal');

  const payload = decrypt(call.init.body, keys.ecdh, keys.auth);
  assert.deepEqual(payload, { title: '任务完成', body: '修复结算页已结束', url: '/m?ticket=t-1', threadId: 'th-1' });

  const authorization = call.init.headers.get('authorization');
  const match = /^vapid t=([^,]+), k=(.+)$/.exec(authorization);
  assert.ok(match, 'Authorization 必须是 vapid 头');
  const [jwtHeader, jwtClaims, signature] = match[1].split('.');
  const claims = JSON.parse(Buffer.from(jwtClaims, 'base64url').toString('utf8'));
  assert.equal(claims.aud, 'https://push.example.com');
  assert.equal(claims.sub, 'mailto:lagent@localhost');
  // 比较夹具时钟，而不是真实时间：固定日期写死后测试不会随时间过期。
  assert.ok(claims.exp > Math.floor(Date.UTC(2026, 10, 28, 8, 0, 0) / 1000));
  // 夹具时钟每次调用前进 1 秒，上限放宽 60 秒即可。
  assert.ok(claims.exp <= Math.floor(Date.UTC(2026, 10, 28, 8, 0, 0) / 1000) + 12 * 3600 + 60);
  const header = JSON.parse(Buffer.from(jwtHeader, 'base64url').toString('utf8'));
  assert.deepEqual(header, { typ: 'JWT', alg: 'ES256' });
  const raw = Buffer.from(match[2], 'base64url');
  const prefix = Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200', 'hex');
  const publicKey = createPublicKey({ key: Buffer.concat([prefix, raw]), format: 'der', type: 'spki' });
  assert.equal(cryptoVerify('sha256', Buffer.from(`${jwtHeader}.${jwtClaims}`), { key: publicKey, dsaEncoding: ['ieee','p1363'].join('-') }, Buffer.from(signature, 'base64url')), true);
});

test('发送：按归属隔离，410/404 清理，连续失败到上限后删除', async t => {
  const { push, calls, setReply } = fixture(t);
  const keys = browserKeys();
  push.subscribe({ ownerId: 'local', subscription: keys.subscription() });
  push.subscribe({ ownerId: 'other', subscription: keys.subscription('https://push.example.com/send/other') });

  await push.send('local', { title: 'A' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://push.example.com/send/abc');

  setReply(() => ({ ok: false, status: 410 }));
  assert.deepEqual(await push.send('local', { title: 'B' }), { sent: 0, removed: 1, failed: 0 });
  assert.equal(push.status('local').subscriptions, 0);
  assert.equal(push.status('other').subscriptions, 1, '其它归属的订阅不受影响');

  const third = browserKeys();
  push.subscribe({ ownerId: 'local', subscription: third.subscription('https://push.example.com/send/fail') });
  setReply(() => ({ ok: false, status: 500 }));
  for (let index = 0; index < 4; index++) {
    const result = await push.send('local', { title: 'C' });
    assert.equal(result.failed, 1);
    assert.equal(push.status('local').subscriptions, 1);
  }
  const removed = await push.send('local', { title: 'C' });
  assert.equal(removed.removed, 1);
  assert.equal(push.status('local').subscriptions, 0);
});

test('订阅上限与退订：每个归属最多 20 个，退订只删自己的', t => {
  const { push } = fixture(t);
  const keys = browserKeys();
  for (let index = 0; index < 22; index++) push.subscribe({ ownerId: 'local', subscription: keys.subscription(`https://push.example.com/send/${index}`) });
  const rows = push.list('local');
  assert.equal(rows.length, 20);
  assert.ok(!rows.some(row => row.endpoint.endsWith('/0')), '最久未更新的订阅应被清理');
  assert.ok(rows.some(row => row.endpoint.endsWith('/21')));

  const removed = push.unsubscribe('local', 'https://push.example.com/send/21');
  assert.equal(removed.removed, true);
  assert.equal(push.list('local').length, 19);
  assert.equal(push.unsubscribe('other', 'https://push.example.com/send/21').removed, false);
  assert.throws(() => push.unsubscribe('local', ''), /缺少订阅地址/);
});

test('LAGENT_WEB_PUSH=0：状态关闭、订阅 503、发送不产生请求', async t => {
  const { push, calls } = fixture(t, { env: { LAGENT_WEB_PUSH: '0' } });
  assert.equal(push.status().enabled, false);
  assert.equal(push.status().publicKey, '');
  assert.throws(() => push.subscribe({ ownerId: 'local', subscription: browserKeys().subscription() }), error => error.status === 503 && error.code === 'PUSH_DISABLED');
  assert.deepEqual(await push.send('local', { title: 'x' }), { sent: 0, removed: 0, failed: 0, skipped: 'disabled' });
  assert.equal(calls.length, 0);
});
