import { createCipheriv, createECDH, createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// P1-3 Web Push：RFC 8291（aes128gcm）载荷加密 + RFC 8292（VAPID）鉴权。
// 不引入第三方依赖：只使用 node:crypto 的 P-256 ECDH / HKDF / AES-128-GCM。
const MAX_ENDPOINT = 2048;
const MAX_SUBSCRIPTIONS = 20;
const MAX_FAILURES = 5;
const MAX_PAYLOAD = 3800;
const RECORD_SIZE = 4096;
const TTL_SECONDS = 86400;
const VAPID_FILE = 'web-push-vapid.json';

function pushError(message, status = 400, code = 'PUSH_INVALID') {
  return Object.assign(new Error(message), { status, code });
}

const b64url = buffer => Buffer.from(buffer).toString('base64url');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

function subscriptionId(ownerId, endpoint) {
  return createHash('sha1').update(`${ownerId}\u0000${endpoint}`).digest('hex');
}

export function parseSubscription(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw pushError('订阅格式无效');
  const endpoint = typeof input.endpoint === 'string' ? input.endpoint.trim() : '';
  if (!endpoint || endpoint.length > MAX_ENDPOINT) throw pushError('订阅地址无效');
  let url;
  try { url = new URL(endpoint); } catch { throw pushError('订阅地址无效'); }
  if (url.protocol !== 'https:') throw pushError('订阅地址必须使用 HTTPS');
  const p256dh = typeof input.keys?.p256dh === 'string' ? input.keys.p256dh : '';
  const auth = typeof input.keys?.auth === 'string' ? input.keys.auth : '';
  let publicKey, authKey;
  try {
    publicKey = Buffer.from(p256dh, 'base64url');
    authKey = Buffer.from(auth, 'base64url');
  } catch { throw pushError('订阅密钥格式无效'); }
  if (publicKey.length !== 65 || publicKey[0] !== 4) throw pushError('订阅公钥无效');
  if (authKey.length !== 16) throw pushError('订阅认证密钥无效');
  return { endpoint, p256dh: publicKey, auth: authKey };
}

// RFC 8291：订阅公钥 + 一次性 ECDH，HKDF 派生 CEK/NONCE，AES-128-GCM 加密。
function encryptPayload(subscription, payload) {
  const uaPublic = subscription.p256dh;
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPublic);
  const salt = randomBytes(16);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = hmac(hmac(subscription.auth, shared), Buffer.concat([keyInfo, Buffer.from([1])]));
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0'), Buffer.from([1])])).subarray(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce\0'), Buffer.from([1])])).subarray(0, 12);
  // 0x02 是最后一条记录的分隔符；末尾不再额外补零（记录大小足够即可）。
  const plaintext = Buffer.concat([Buffer.from(JSON.stringify(payload), 'utf8'), Buffer.from([2])]);
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.alloc(16 + 4 + 1 + 65);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(65, 20);
  asPublic.copy(header, 21);
  return Buffer.concat([header, ciphertext]);
}

export function createWebPush(store, {
  dataDir,
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  log = () => {}
} = {}) {
  if (!store?.get || !store?.list) throw new TypeError('Web Push 需要 Store');
  const enabled = (env.LAGENT_WEB_PUSH || '1').trim() !== '0';
  const subject = (env.LAGENT_VAPID_SUBJECT || 'mailto:lagent@localhost').trim();
  const dir = dataDir || (typeof store.dbPath === 'string' ? path.dirname(store.dbPath) : '');
  let keys = null;

  function loadKeys() {
    if (keys) return keys;
    const envKey = (env.LAGENT_VAPID_PRIVATE_KEY || '').trim();
    if (envKey) {
      let privateKey;
      try { privateKey = createPrivateKey({ key: Buffer.from(envKey, 'base64url'), format: 'der', type: 'pkcs8' }); }
      catch { throw pushError('LAGENT_VAPID_PRIVATE_KEY 不是有效的 base64url PKCS8 私钥'); }
      const raw = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-65);
      keys = { privateKey, publicKey: raw };
      return keys;
    }
    const file = dir ? path.join(dir, VAPID_FILE) : '';
    if (file && existsSync(file)) {
      try {
        const saved = JSON.parse(readFileSync(file, 'utf8'));
        const privateKey = createPrivateKey({ key: Buffer.from(String(saved.privateKey || ''), 'base64url'), format: 'der', type: 'pkcs8' });
        const raw = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).subarray(-65);
        keys = { privateKey, publicKey: raw };
        return keys;
      } catch (error) { log(`vapid 读取失败，重新生成：${error?.message || error}`); }
    }
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const privateKey = pair.privateKey;
    const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-65);
    keys = { privateKey, publicKey };
    if (file) {
      try { writeFileSync(file, JSON.stringify({ privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64url'), createdAt: new Date(now()).toISOString() }), { mode: 0o600 }); }
      catch (error) { log(`vapid 保存失败，仅保留在内存：${error?.message || error}`); }
    }
    return keys;
  }

  const list = ownerId => store.list('push-subscription')
    .filter(row => row.ownerId === ownerId)
    .map(row => ({ id: row.id, endpoint: row.endpoint, deviceId: row.deviceId || '', createdAt: row.createdAt, updatedAt: row.updatedAt, failures: row.failures || 0 }));

  const status = ownerId => ({
    enabled,
    publicKey: enabled ? b64url(loadKeys().publicKey) : '',
    subscriptions: ownerId ? list(ownerId).length : 0
  });

  function subscribe({ ownerId, deviceId = '', subscription, userAgent = '' } = {}) {
    if (!enabled) throw pushError('Web Push 已关闭（LAGENT_WEB_PUSH=0）', 503, 'PUSH_DISABLED');
    if (typeof ownerId !== 'string' || !ownerId) throw pushError('缺少订阅归属');
    const parsed = parseSubscription(subscription);
    const id = subscriptionId(ownerId, parsed.endpoint);
    const existing = store.get('push-subscription', id);
    const stamp = new Date(now()).toISOString();
    store.put('push-subscription', {
      id,
      ownerId,
      endpoint: parsed.endpoint,
      p256dh: b64url(parsed.p256dh),
      auth: b64url(parsed.auth),
      ...(deviceId ? { deviceId: String(deviceId).slice(0, 100) } : {}),
      ...(userAgent ? { userAgent: String(userAgent).slice(0, 200) } : {}),
      failures: 0,
      createdAt: existing?.createdAt || stamp,
      updatedAt: stamp
    });
    // 每个归属最多 20 个订阅：超出时清掉最久没更新的，避免设备轮换后无限累积。
    const rows = store.list('push-subscription')
      .filter(row => row.ownerId === ownerId)
      .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
    for (const row of rows.slice(MAX_SUBSCRIPTIONS)) store.delete('push-subscription', row.id);
    return { subscription: { id, endpoint: parsed.endpoint, createdAt: existing?.createdAt || stamp, updatedAt: stamp } };
  }

  function unsubscribe(ownerId, endpoint) {
    const value = typeof endpoint === 'string' ? endpoint.trim() : '';
    if (!value) throw pushError('缺少订阅地址');
    const id = subscriptionId(ownerId, value);
    if (!store.get('push-subscription', id)) return { removed: false };
    store.delete('push-subscription', id);
    return { removed: true };
  }

  function vapidHeader(endpoint) {
    const { privateKey, publicKey } = loadKeys();
    const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
    const claims = b64url(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now() / 1000) + 12 * 3600, sub: subject }));
    const data = `${header}.${claims}`;
    const signature = cryptoSign('sha256', Buffer.from(data), { key: privateKey, dsaEncoding: ['ieee','p1363'].join('-') });
    return `vapid t=${data}.${signature.toString('base64url')}, k=${b64url(publicKey)}`;
  }

  function payloadOf(notification) {
    const title = typeof notification?.title === 'string' ? notification.title.trim().slice(0, 120) : '';
    const body = typeof notification?.body === 'string' ? notification.body.trim().slice(0, 300) : '';
    const threadId = typeof notification?.threadId === 'string' ? notification.threadId.slice(0, 120) : '';
    const url = typeof notification?.url === 'string' && notification.url.startsWith('/') ? notification.url.slice(0, 300) : '/m';
    let payload = { title: title || 'Lagent', body: body || '有新进展', url, ...(threadId ? { threadId } : {}) };
    if (Buffer.byteLength(JSON.stringify(payload)) > MAX_PAYLOAD) payload = { title: title || 'Lagent', body: (body || '有新进展').slice(0, 120), url, ...(threadId ? { threadId } : {}) };
    return payload;
  }

  async function deliver(row, payload) {
    const subscription = { p256dh: Buffer.from(row.p256dh, 'base64url'), auth: Buffer.from(row.auth, 'base64url') };
    const body = encryptPayload(subscription, payload);
    const headers = new Headers();
    headers.set('authorization', vapidHeader(row.endpoint));
    headers.set('content-encoding', 'aes128gcm');
    headers.set('content-type', 'application/octet-stream');
    headers.set('ttl', String(TTL_SECONDS));
    headers.set('urgency', 'normal');
    const response = await fetchImpl(row.endpoint, { method: 'POST', headers, body });
    return response;
  }

  async function send(ownerId, notification = {}) {
    if (!enabled) return { sent: 0, removed: 0, failed: 0, skipped: 'disabled' };
    const payload = payloadOf(notification);
    const rows = store.list('push-subscription').filter(row => row.ownerId === ownerId);
    let sent = 0; let removed = 0; let failed = 0;
    for (const row of rows) {
      try {
        const response = await deliver(row, payload);
        if (response.status === 404 || response.status === 410) {
          store.delete('push-subscription', row.id); removed++;
          continue;
        }
        if (!response.ok) {
          failed++;
          const failures = Number(row.failures || 0) + 1;
          if (failures >= MAX_FAILURES) { store.delete('push-subscription', row.id); removed++; }
          else store.put('push-subscription', { ...row, failures, updatedAt: new Date(now()).toISOString() });
          log(`push 失败 ${response.status}（${failures}/${MAX_FAILURES}）`);
          continue;
        }
        sent++;
      } catch (error) {
        failed++;
        log(`push 发送异常：${error?.message || error}`);
      }
    }
    return { sent, removed, failed };
  }

  return { enabled, status, subscribe, unsubscribe, send, list };
}
