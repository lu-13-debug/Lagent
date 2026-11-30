import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { Store } from './store.js';
import { registerMobilePushRoutes } from './mobile-gateway.js';
import { createWebPush } from './work/web-push.js';

const b64url = buffer => Buffer.from(buffer).toString('base64url');
const TOKEN = 'device-token';

async function fixture(t, { env = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-push-routes-'));
  const store = new Store(join(dir, 'data'));
  const push = createWebPush(store, { dataDir: dir, env, fetchImpl: async () => ({ ok: true, status: 201 }) });
  const app = express();
  app.use(express.json());
  const gateway = {
    authenticateRequest(req) {
      if (req.get('authorization') !== `Bearer ${TOKEN}`) throw Object.assign(new Error('设备认证失败，请重新配对'), { status: 401 });
      return { id: 'device-1', ownerId: 'local', name: '我的手机' };
    }
  };
  registerMobilePushRoutes(app, gateway, { ownerId: 'local', push });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message, ...(error.code ? { code: error.code } : {}) }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const base = `http://127.0.0.1:${server.address().port}/api/mobile/push`;
  const call = async (path, options = {}) => {
    const response = await fetch(`${base}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}`, ...(options.headers || {}) }
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  return { dir, store, push, call, base };
}

function browserSubscription(endpoint = 'https://push.example.com/send/abc') {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    endpoint,
    keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(randomBytes(16)) }
  };
}

test('推送路由：配置、订阅、退订与设备认证', async t => {
  const { call, push, base } = await fixture(t);

  const denied = await fetch(`${base}/config`);
  assert.equal(denied.status, 401);

  const config = await call('/config');
  assert.equal(config.status, 200);
  assert.equal(config.body.enabled, true);
  assert.equal(config.body.subscriptions, 0);
  assert.equal(Buffer.from(config.body.publicKey, 'base64url').length, 65);

  const invalid = await call('/subscribe', { method: 'POST', body: JSON.stringify({ subscription: { endpoint: 'http://push.example.com/x', keys: {} } }) });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.code, 'PUSH_INVALID');

  const subscription = browserSubscription();
  const saved = await call('/subscribe', { method: 'POST', body: JSON.stringify({ subscription }) });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.subscription.endpoint, subscription.endpoint);
  assert.equal((await call('/config')).body.subscriptions, 1);

  const duplicate = await call('/subscribe', { method: 'POST', body: JSON.stringify({ subscription }) });
  assert.equal(duplicate.status, 201);
  assert.equal(duplicate.body.subscription.id, saved.body.subscription.id);
  assert.equal(push.list('local').length, 1);

  const removed = await call('/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: subscription.endpoint }) });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, true);
  assert.equal((await call('/config')).body.subscriptions, 0);
});

test('推送路由：LAGENT_WEB_PUSH=0 时配置关闭、订阅 503、退订仍可用', async t => {
  const { call, base } = await fixture(t, { env: { LAGENT_WEB_PUSH: '0' } });
  const denied = await fetch(`${base}/config`);
  assert.equal(denied.status, 401);

  const config = await call('/config');
  assert.equal(config.status, 200);
  assert.equal(config.body.enabled, false);
  assert.equal(config.body.publicKey, '');

  const subscribed = await call('/subscribe', { method: 'POST', body: JSON.stringify({ subscription: browserSubscription() }) });
  assert.equal(subscribed.status, 503);
  assert.equal(subscribed.body.code, 'PUSH_DISABLED');

  const removed = await call('/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: 'https://push.example.com/send/abc' }) });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removed, false);
});
