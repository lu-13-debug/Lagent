import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import sharp from 'sharp';
import { createApp } from './app.js';
import { createCloudApp } from './cloud-app.js';
import { tokenHash } from './accounts.js';
import { createProjectFiles } from './work/project-files.js';
import { createAttachmentService } from './work/attachments.js';
import {
  MOBILE_DEVICE_TTL_MS,
  MOBILE_NOTIFICATION_MAX,
  MOBILE_REQUEST_LIMIT,
  MobileGateway,
  mobileWorkEvent,
  registerMobileWorkRoutes,
  sanitizeMobileBootstrap,
  sanitizeMobileDetail,
  sanitizeMobilePolicy,
  sanitizeMobileTicket
} from './mobile-gateway.js';
import { createTempDir, removeTempDir } from './test-temp.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const tempDir = prefix => createTempDir(prefix);
const bearer = token => ({ headers: { authorization: `Bearer ${token}` } });
const legacy = token => ({ headers: { 'x-device-token': token } });
let actorSequence = 0;
const nextActor = () => `actor-${++actorSequence}`;

function issueDevice(gateway, ownerId = 'owner-a', deviceName = '手机') {
  const pair = gateway.createPair(ownerId);
  return gateway.claim(pair.code, deviceName, nextActor());
}

async function serve(app) {
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  return { server, base: `http://127.0.0.1:${server.address().port}` };
}

async function stop(server, app) {
  await new Promise(resolve => server.close(resolve));
  app.locals.close?.();
}

async function request(base, path, { method = 'GET', body, token, cookie } = {}) {
  return fetch(base + path, {
    method,
    headers: {
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { cookie } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
}

async function register(base, username) {
  const response = await request(base, '/api/auth/register', {
    method: 'POST',
    body: { username, password: 'Password123!', displayName: username }
  });
  assert.equal(response.status, 201);
  return response.headers.get('set-cookie').split(';')[0];
}

async function pairDevice(base, cookie) {
  const pair = await request(base, '/api/mobile/pair', { method: 'POST', body: {}, cookie });
  assert.equal(pair.status, 201);
  const code = await pair.json();
  const claim = await request(base, '/api/mobile/pair/claim', {
    method: 'POST',
    body: { code: code.code, deviceName: '<Phone & Test>' }
  });
  assert.equal(claim.status, 201);
  return claim.json();
}

test('移动配对码一次性、5 分钟过期并按来源限制 5 次失败', t => {
  let now = Date.UTC(2026, 10, 6, 8, 0, 0);
  const dir = tempDir('mobile-pair-');
  const gateway = new MobileGateway({
    dataDir: dir,
    now: () => now,
    pairTtlMs: 5 * 60 * 1000,
    deviceTtlMs: MOBILE_DEVICE_TTL_MS,
    maxClaimAttempts: 5
  });
  t.after(() => { gateway.close(); removeTempDir(dir); });

  const first = gateway.createPair('owner-a');
  assert.match(first.code, /^\d{6}$/);
  assert.equal(new Date(first.expiresAt).getTime(), now + 5 * 60 * 1000);
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.throws(() => gateway.claim('000000', '手机', 'same-source'), { status: 401 });
  }
  assert.throws(() => gateway.claim(first.code, '手机', 'same-source'), { status: 429 });

  const oneTime = gateway.createPair('owner-a');
  const device = gateway.claim(oneTime.code, '一次性手机', nextActor());
  assert.match(device.deviceToken, /^[A-Za-z0-9_-]{43}$/);
  assert.throws(() => gateway.claim(oneTime.code, '再次领取', nextActor()), { status: 401 });

  const expiring = gateway.createPair('owner-a');
  now += 5 * 60 * 1000 + 1;
  assert.throws(() => gateway.claim(expiring.code, '过期手机', nextActor()), { status: 401 });
});

test('设备 token 仅存 hash，支持双认证头、90 天 TTL、撤销、owner 隔离和每分钟限流', t => {
  let now = Date.UTC(2026, 10, 6, 9, 0, 0);
  const dir = tempDir('mobile-token-');
  const gateway = new MobileGateway({
    dataDir: dir,
    now: () => now,
    deviceTtlMs: MOBILE_DEVICE_TTL_MS,
    requestLimit: MOBILE_REQUEST_LIMIT
  });
  t.after(() => { gateway.close(); removeTempDir(dir); });

  const device = issueDevice(gateway, 'owner-a');
  assert.equal(new Date(device.expiresAt).getTime(), now + MOBILE_DEVICE_TTL_MS);
  const row = gateway.db.prepare('SELECT token_hash FROM mobile_devices WHERE id=?').get(device.deviceId);
  assert.equal(row.token_hash, tokenHash(device.deviceToken));
  assert.notEqual(row.token_hash, device.deviceToken);

  assert.equal(gateway.authenticateRequest(bearer(device.deviceToken)).ownerId, 'owner-a');
  assert.equal(gateway.authenticateRequest(legacy(device.deviceToken)).ownerId, 'owner-a');
  assert.throws(() => gateway.authenticateToken(device.deviceToken, { ownerId: 'owner-b' }), { status: 401 });
  for (let count = 2; count < MOBILE_REQUEST_LIMIT; count++) gateway.authenticateToken(device.deviceToken);
  assert.throws(() => gateway.authenticateToken(device.deviceToken), { status: 429 });

  const revokeDevice = issueDevice(gateway, 'owner-revoke');
  assert.equal(gateway.revokeDevice('owner-revoke', revokeDevice.deviceId), true);
  assert.throws(() => gateway.authenticateToken(revokeDevice.deviceToken), { status: 401 });

  now += MOBILE_DEVICE_TTL_MS + 1;
  const expired = issueDevice(gateway, 'owner-expired');
  now += MOBILE_DEVICE_TTL_MS + 1;
  assert.throws(() => gateway.authenticateToken(expired.deviceToken), { status: 401 });
});

test('移动投影和 Work 事件采用字段 allowlist，不泄露命令、prompt、原始记录或凭据', () => {
  const secret = 'MOBILE_SECRET_COMMAND_PROMPT_RECORD_TOKEN';
  const publicTitle = 'T'.repeat(120);
  const publicSummary = 'S'.repeat(450);
  const ticket = {
    id: 'ticket-1', status: 'awaiting_review', stage: 'executor', source: 'manual', executor: 'terminal',
    createdAt: '2026-11-06T00:00:00.000Z', updatedAt: '2026-11-06T00:00:01.000Z',
    title: publicTitle, summary: publicSummary, handoffSummary: 'H'.repeat(450), parentTicketId: 'ticket-parent', handoffDepth: 2,
    planId: 'plan-1', planStep: 1, planTotal: 3, planSecret: secret,
    chainRootId: secret, handoffChildId: secret, command: secret, executorInput: secret, approvalSnapshot: secret, prompt: secret,
    attention: { question: '确认执行？', createdAt: secret, options: [{ id: 'approve', label: '批准', action: 'approve', prompt: secret }] }
  };
  const bootstrap = {
    capabilities: { work: true, credentials: secret }, tickets: [ticket],
    agents: [{ id: 'agent-1', name: '受控终端', kind: 'terminal', status: 'ready', capabilities: ['work'], prompt: secret }],
    tools: [{ command: secret }], plans: [{ id: 'plan-1', goal: '计划目标', status: 'active', currentStep: 1, totalSteps: 3, updatedAt: ticket.updatedAt, command: secret, executorInput: secret }], policy: { mode: 'personal', acceptMode: 'explicit', requireApproval: true, allowedExecutors: ['terminal'], budgets: { maxConcurrent: 2 }, limits: { browserHosts: [], githubRepos: [] }, privateToken: secret }
  };
  const detail = {
    ticket,
    assignments: [{ id: 'assignment-1', ticketId: ticket.id, executor: 'terminal', status: 'queued', command: secret }],
    reports: [{ id: 'report-1', ticketId: ticket.id, assignmentId: 'assignment-1', kind: 'result', createdAt: ticket.createdAt, summary: `${'R'.repeat(450)}${secret}`, artifacts: [{ content: secret }], prompt: secret, rawRecords: [secret] }],
    team: { revision: 1, updatedAt: ticket.updatedAt, cancelled: false, limits: { maxNodes: 4 }, usage: { calls: 1 }, nodes: [{ id: 'node-1', status: 'done', prompt: secret, artifacts: [{ content: secret }], proposals: [{ id: 'proposal-1', kind: 'patch', status: 'pending', content: secret }] }], events: [{ type: 'node', nodeId: 'node-1', status: 'done', seq: 1, createdAt: ticket.updatedAt, prompt: secret }] }
  };
  const event = { type: 'report', ticketId: ticket.id, payload: { id: 'report-1', status: 'completed', command: secret, prompt: secret, records: [{ secret }] } };
  const projected = {
    ticket: sanitizeMobileTicket(ticket), bootstrap: sanitizeMobileBootstrap(bootstrap, { unread: 3 }), detail: sanitizeMobileDetail(detail),
    policy: sanitizeMobilePolicy(bootstrap.policy), event: mobileWorkEvent(event)
  };
  const serialized = JSON.stringify(projected);
  assert.doesNotMatch(serialized, new RegExp(secret));
  assert.doesNotMatch(serialized, /privateToken|rawRecords|records|prompt|command|executorInput|approvalSnapshot|artifacts|chainRootId|handoffChildId/);
  assert.deepEqual(Object.keys(projected.ticket).sort(), ['attention', 'createdAt', 'executor', 'handoffDepth', 'handoffSummary', 'id', 'parentTicketId', 'planId', 'planStep', 'planTotal', 'source', 'stage', 'status', 'summary', 'title', 'updatedAt']);
  assert.equal(projected.ticket.title.length, 100);
  assert.equal(projected.ticket.summary.length, 400);
  assert.equal(projected.ticket.handoffSummary.length, 400);
  assert.equal(projected.detail.reports[0].summary.length, 400);
  assert.deepEqual(Object.keys(projected.event.payload).sort(), ['reportId', 'status']);
  assert.deepEqual(projected.bootstrap.notifications, { unread: 3 });
  assert.deepEqual(projected.bootstrap.plans, [{ id: 'plan-1', goal: '计划目标', status: 'active', currentStep: 1, totalSteps: 3, updatedAt: ticket.updatedAt }]);
  assert.equal(projected.bootstrap.tools.length, 0);
});

test('SSE 推送 connected/heartbeat、owner 隔离、脱敏并在撤销后断开', async t => {
  const dir = tempDir('mobile-sse-');
  const gateway = new MobileGateway({ dataDir: dir, heartbeatMs: 15 });
  t.after(() => { gateway.close(); removeTempDir(dir); });
  const device = issueDevice(gateway, 'owner-a');
  const chunks = [];
  let ended = false;
  let connected = false;
  const response = new EventEmitter();
  response.set = () => response;
  response.flushHeaders = () => {};
  response.write = chunk => { chunks.push(String(chunk)); return true; };
  response.end = () => { ended = true; response.emit('close'); };
  gateway.connect(bearer(device.deviceToken), response, { ownerId: 'owner-a', onConnect: () => { connected = true; } });
  assert.equal(connected, true);
  assert.match(chunks.join(''), /: connected\n\n/);
  await sleep(30);
  assert.match(chunks.join(''), /: heartbeat\n\n/);

  const secret = 'SSE_SECRET_PROMPT';
  gateway.publish('owner-b', { type: 'report', ticketId: 'other', payload: { id: 'report-b', status: secret } });
  gateway.publish('owner-a', { type: 'report', ticketId: 'ticket-a', payload: { id: 'report-a', status: 'completed', prompt: secret } });
  const ticketEvent = {
    id: 'event-shared', type: 'ticket', ticketId: 'ticket-a', createdAt: '2026-11-06T00:00:00.000Z',
    payload: { status: 'completed', title: secret, summary: secret, command: secret, executorInput: secret, artifacts: [{ secret }] }
  };
  gateway.publish('owner-b', ticketEvent);
  gateway.publish('owner-a', ticketEvent);
  gateway.publish('owner-a', ticketEvent);
  const output = chunks.join('');
  assert.doesNotMatch(output, /report-b|SSE_SECRET_PROMPT/);
  assert.match(output, /"ticketId":"ticket-a"/);
  assert.match(output, /"reportId":"report-a"/);
  assert.match(output, /"status":"completed"/);
  const notificationFrames = output.split('\n\n').filter(frame => frame.startsWith('event: notification'));
  assert.equal(notificationFrames.length, 1);
  assert.doesNotMatch(notificationFrames[0], new RegExp(secret));
  const notificationData = JSON.parse(notificationFrames[0].split('\n').find(line => line.startsWith('data: ')).slice(6));
  assert.deepEqual(Object.keys(notificationData).sort(), ['createdAt', 'id', 'status', 'ticketId', 'unread']);
  assert.equal(notificationData.id, 'event-shared');
  assert.equal(notificationData.unread, true);
  assert.equal(gateway.unreadNotificationCount('owner-a'), 1);
  assert.equal(gateway.listNotifications('owner-b').length, 1);

  assert.equal(gateway.revokeDevice('owner-a', device.deviceId), true);
  assert.equal(ended, true);
});

test('通知收件箱按 owner 去重、过滤状态、裁剪 200 条、持久化已读并隔离', t => {
  let now = Date.UTC(2026, 10, 6, 10, 0, 0);
  const dir = tempDir('mobile-notifications-');
  let gateway = new MobileGateway({ dataDir: dir, now: () => now });
  t.after(() => { gateway.close(); removeTempDir(dir); });
  const workEvent = (id, status = 'completed', extra = {}) => ({
    id, type: 'ticket', ticketId: `ticket-${id}`, createdAt: new Date(now).toISOString(),
    payload: { id: `payload-${id}`, title: '任务标题', summary: '任务摘要', status, command: 'SECRET_COMMAND', executorInput: { prompt: 'SECRET_PROMPT' }, approvalSnapshot: { secret: true }, artifacts: [{ content: 'SECRET_ARTIFACT' }], ...extra }
  });

  assert.equal(gateway.recordNotification('owner-a', workEvent('working', 'working')), null);
  assert.equal(gateway.recordNotification('owner-a', { ...workEvent('report', 'completed'), type: 'report' }), null);
  const first = gateway.recordNotification('owner-a', workEvent('event-a', 'awaiting_review', { title: 'T'.repeat(120), summary: 'S'.repeat(450) }));
  assert.deepEqual(Object.keys(first).sort(), ['createdAt', 'id', 'status', 'summary', 'ticketId', 'title', 'unread']);
  assert.equal(first.title.length, 100);
  assert.equal(first.summary.length, 400);
  assert.equal(first.unread, true);
  assert.equal(gateway.recordNotification('owner-a', workEvent('event-a', 'failed', { title: '重复' })), null);
  assert.equal(gateway.listNotifications('owner-a')[0].status, 'awaiting_review');
  assert.equal(gateway.markNotificationRead('owner-b', 'event-a'), null);
  assert.equal(gateway.unreadNotificationCount('owner-a'), 1);

  const read = gateway.markNotificationRead('owner-a', 'event-a');
  assert.equal(read.notification.unread, false);
  assert.equal(read.unread, 0);
  assert.equal(gateway.markNotificationRead('owner-a', 'event-a').unread, 0);
  assert.equal(gateway.unreadNotificationCount('owner-b'), 0);
  assert.ok(gateway.recordNotification('owner-b', workEvent('event-a', 'failed')));
  assert.equal(gateway.unreadNotificationCount('owner-b'), 1);

  now += 1000;
  gateway.recordNotification('owner-a', workEvent('event-b', 'blocked'));
  assert.equal(gateway.markAllNotificationsRead('owner-a'), 1);
  assert.equal(gateway.unreadNotificationCount('owner-a'), 0);
  for (let index = 0; index < MOBILE_NOTIFICATION_MAX + 5; index++) {
    now += 1000;
    gateway.recordNotification('owner-trim', workEvent(`trim-${String(index).padStart(3, '0')}`));
  }
  const trimmed = gateway.listNotifications('owner-trim', { limit: MOBILE_NOTIFICATION_MAX });
  assert.equal(trimmed.length, MOBILE_NOTIFICATION_MAX);
  assert.equal(trimmed[0].id, `trim-${String(MOBILE_NOTIFICATION_MAX + 4).padStart(3, '0')}`);
  assert.equal(trimmed.some(item => item.id === 'trim-000'), false);

  gateway.close();
  gateway = new MobileGateway({ dataDir: dir, now: () => now });
  assert.equal(gateway.listNotifications('owner-a').find(item => item.id === 'event-a').unread, false);
  assert.equal(gateway.unreadNotificationCount('owner-b'), 1);
  assert.equal(gateway.listNotifications('owner-trim', { limit: MOBILE_NOTIFICATION_MAX }).length, MOBILE_NOTIFICATION_MAX);
});

test('本地应用完成配对、移动 Work API、只读 policy、脱敏与设备 token 路由边界', async t => {
  const dir = tempDir('mobile-app-');
  const app = createApp({ dataDir: dir, workEnabled: true, serveStatic: false });
  const { server, base } = await serve(app);
  t.after(async () => { await stop(server, app); removeTempDir(dir); });

  const device = await pairDevice(base, null);
  const token = device.deviceToken;
  // 这两条用例验证的是「先批准再执行」的审批链路，显式打开该策略（产品默认已改成直接执行）。
  assert.equal((await request(base, '/api/work/policy', { method: 'PUT', body: { requireApproval: true } })).status, 200);
  const bootstrapResponse = await request(base, '/api/mobile/bootstrap', { token });
  assert.equal(bootstrapResponse.status, 200);
  const bootstrap = await bootstrapResponse.json();
  assert.equal(bootstrap.capabilities.work, true);
  assert.deepEqual(bootstrap.notifications, { unread: 0 });

  const secret = 'LOCAL_MOBILE_SECRET_PROMPT';
  const commandResponse = await request(base, '/api/mobile/command', {
    method: 'POST', token,
    body: { text: '整理销售数据', executorId: 'terminal', executorInput: { program: 'git', args: ['status', '--short', secret] }, clientRequestId: 'mobile-command-once' }
  });
  assert.equal(commandResponse.status, 201);
  const commandText = await commandResponse.text();
  assert.doesNotMatch(commandText, new RegExp(secret));
  assert.doesNotMatch(commandText, /executorInput|approvalSnapshot|"command"\s*:/);
  const ticket = JSON.parse(commandText).ticket;
  assert.equal(ticket.status, 'awaiting_review');
  assert.equal(ticket.title, '整理销售数据');

  const inboxResponse = await request(base, '/api/mobile/notifications?limit=10', { token });
  assert.equal(inboxResponse.status, 200);
  const inboxText = await inboxResponse.text();
  assert.doesNotMatch(inboxText, new RegExp(secret));
  const inbox = JSON.parse(inboxText);
  assert.equal(inbox.unread, 1);
  assert.equal(inbox.notifications.length, 1);
  assert.equal(inbox.notifications[0].status, 'awaiting_review');
  assert.equal(inbox.notifications[0].title, '整理销售数据');
  assert.equal(inbox.notifications[0].unread, true);
  const notificationId = inbox.notifications[0].id;
  assert.equal((await request(base, '/api/mobile/notifications?limit=0', { token })).status, 400);
  assert.equal((await request(base, '/api/mobile/notifications?limit=201', { token })).status, 400);
  assert.equal((await request(base, '/api/mobile/notifications?limit=abc', { token })).status, 400);
  assert.equal((await request(base, '/api/mobile/notifications')).status, 401);

  const readOne = await request(base, `/api/mobile/notifications/${notificationId}/read`, { method: 'POST', token });
  assert.equal(readOne.status, 200);
  assert.equal((await readOne.json()).unread, 0);
  const readAgain = await request(base, `/api/mobile/notifications/${notificationId}/read`, { method: 'POST', token });
  assert.equal(readAgain.status, 200);
  assert.equal((await readAgain.json()).unread, 0);
  const readAll = await request(base, '/api/mobile/notifications/read-all', { method: 'POST', token });
  assert.equal(readAll.status, 200);
  assert.equal((await readAll.json()).unread, 0);
  const bootstrapAfterRead = await (await request(base, '/api/mobile/bootstrap', { token })).json();
  assert.deepEqual(bootstrapAfterRead.notifications, { unread: 0 });

  const detailResponse = await request(base, `/api/mobile/tickets/${ticket.id}`, { token });
  assert.equal(detailResponse.status, 200);
  const detailText = await detailResponse.text();
  assert.doesNotMatch(detailText, new RegExp(secret));
  assert.equal(JSON.parse(detailText).ticket.id, ticket.id);

  const actionResponse = await request(base, `/api/mobile/tickets/${ticket.id}/actions`, { method: 'POST', token, body: { action: 'reject' } });
  assert.equal(actionResponse.status, 200);
  assert.equal((await actionResponse.json()).ticket.status, 'waiting');

  const policyBefore = await (await request(base, '/api/mobile/policy', { token })).json();
  const policyWrite = await request(base, '/api/mobile/policy', { method: 'PUT', token, body: { allowedExecutors: ['terminal'] } });
  assert.equal(policyWrite.status, 404);
  const policyAfter = await (await request(base, '/api/mobile/policy', { token })).json();
  assert.deepEqual(policyAfter, policyBefore);

  assert.equal((await request(base, '/api/work/bootstrap', { token })).status, 401);
  assert.equal((await request(base, '/api/work/bootstrap')).status, 200);
  assert.equal((await request(base, '/api/mobile/not-a-route', { token })).status, 404);
  assert.equal((await request(base, '/api/mobile/bootstrap', { token: token.replace(/=+$/, '') })).status, 200);
  const legacyResponse = await fetch(base + '/api/mobile/bootstrap', { headers: { 'x-device-token': token } });
  assert.equal(legacyResponse.status, 200);
  const devices = await (await fetch(base + '/api/mobile/devices', { headers: { authorization: `Bearer ${token}` } })).json();
  assert.equal(devices.devices.length, 1);
  assert.doesNotMatch(JSON.stringify(devices), new RegExp(token));
});

test('云端设备 token 按账号 owner 选择工作区，跨账号工单不可见', async t => {
  const dir = tempDir('mobile-cloud-');
  const app = createCloudApp({ dataDir: dir, workEnabled: true, distDir: join(dir, 'dist'), maxKdfConcurrent: 2 });
  const { server, base } = await serve(app);
  t.after(async () => { await stop(server, app); removeTempDir(dir); });

  const cookieA = await register(base, 'mobile_owner_a');
  const cookieB = await register(base, 'mobile_owner_b');
  const deviceA = await pairDevice(base, cookieA);
  const deviceB = await pairDevice(base, cookieB);
  // 这条用例验证待审通知与跨账号隔离，显式打开审批策略。
  assert.equal((await request(base, '/api/work/policy', { method: 'PUT', cookie: cookieA, body: { requireApproval: true } })).status, 200);

  const command = await request(base, '/api/mobile/command', { method: 'POST', token: deviceA.deviceToken, body: { text: 'A 的私有工单', executorInput: { program: 'pwd', args: [] } } });
  assert.equal(command.status, 201);
  const ticketId = (await command.json()).ticket.id;

  const bootstrapA = await (await request(base, '/api/mobile/bootstrap', { token: deviceA.deviceToken })).json();
  const bootstrapB = await (await request(base, '/api/mobile/bootstrap', { token: deviceB.deviceToken })).json();
  assert.ok(bootstrapA.tickets.some(ticket => ticket.id === ticketId));
  assert.deepEqual(bootstrapB.tickets, []);
  assert.equal(bootstrapA.notifications.unread, 1);
  assert.equal(bootstrapB.notifications.unread, 0);
  const inboxA = await (await request(base, '/api/mobile/notifications', { token: deviceA.deviceToken })).json();
  const inboxB = await (await request(base, '/api/mobile/notifications', { token: deviceB.deviceToken })).json();
  assert.equal(inboxA.notifications.length, 1);
  assert.deepEqual(inboxB.notifications, []);
  assert.equal(inboxB.unread, 0);
  const notificationId = inboxA.notifications[0].id;
  assert.equal((await request(base, `/api/mobile/notifications/${notificationId}/read`, { method: 'POST', token: deviceB.deviceToken })).status, 404);
  assert.equal((await (await request(base, '/api/mobile/notifications', { token: deviceA.deviceToken })).json()).unread, 1);
  const readA = await request(base, `/api/mobile/notifications/${notificationId}/read`, { method: 'POST', token: deviceA.deviceToken });
  assert.equal(readA.status, 200);
  assert.equal((await readA.json()).unread, 0);
  assert.equal((await request(base, `/api/mobile/tickets/${ticketId}`, { token: deviceB.deviceToken })).status, 404);
  assert.equal((await request(base, '/api/work/policy', { token: deviceB.deviceToken })).status, 401);
  assert.equal((await request(base, '/api/mobile/unknown', { token: deviceB.deviceToken })).status, 404);

  const revoke = await request(base, `/api/mobile/devices/${deviceA.deviceId}`, { method: 'DELETE', cookie: cookieA });
  assert.equal(revoke.status, 200);
  assert.equal((await request(base, '/api/mobile/bootstrap', { token: deviceA.deviceToken })).status, 401);
});

test('移动端交接路由返回脱敏子工单且重复交接幂等', async t => {
  const dir = tempDir('mobile-handoff-');
  const app = createApp({ dataDir: dir, workEnabled: true, serveStatic: false });
  const { server, base } = await serve(app);
  t.after(async () => { await stop(server, app); removeTempDir(dir); });

  const device = await pairDevice(base, null);
  const token = device.deviceToken;
  // 这两条用例验证的是「先批准再执行」的审批链路，显式打开该策略（产品默认已改成直接执行）。
  assert.equal((await request(base, '/api/work/policy', { method: 'PUT', body: { requireApproval: true } })).status, 200);
  const sourceResponse = await request(base, '/api/mobile/command', {
    method: 'POST', token,
    body: { text: '移动交接源', executorId: 'terminal', executorInput: { program: 'pwd', args: [] } }
  });
  assert.equal(sourceResponse.status, 201);
  const source = (await sourceResponse.json()).ticket;
  assert.equal((await request(base, `/api/mobile/tickets/${source.id}/actions`, { method: 'POST', token, body: { action: 'approve' } })).status, 200);

  let detail;
  for (let attempt = 0; attempt < 50; attempt++) {
    detail = await (await request(base, `/api/mobile/tickets/${source.id}`, { token })).json();
    if (detail.ticket.status === 'completed') break;
    await sleep(100);
  }
  assert.equal(detail.ticket.status, 'completed');

  const handoff = body => request(base, `/api/mobile/tickets/${source.id}/actions`, { method: 'POST', token, body: { action: 'handoff', input: body } });
  const first = await handoff({ executorId: 'terminal', text: '移动子任务', executorInput: { program: 'pwd', args: [] } });
  assert.equal(first.status, 201);
  const child = (await first.json()).ticket;
  assert.equal(child.title, '移动子任务');
  assert.equal(child.parentTicketId, source.id);
  assert.equal(child.handoffDepth, 1);
  assert.equal(child.handoffSummary, detail.ticket.summary);
  assert.equal(child.chainRootId, undefined);
  assert.equal(child.handoffChildId, undefined);
  const duplicate = await handoff({ executorId: 'terminal', text: '重复不应新建', executorInput: { program: 'pwd', args: [] } });
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).ticket.id, child.id);
  assert.equal((await request(base, `/api/mobile/tickets/${child.id}`, { token })).status, 200);
});

test('移动端投影包含审批预览、验收与契约，不泄露原始输入', () => {
  const secret = 'super-secret-token';
  const ticket = {
    id: 't-mobile-1', status: 'awaiting_review', stage: 'approval', source: 'manual', executor: 'terminal',
    createdAt: '2026-11-12T00:00:00.000Z', updatedAt: '2026-11-12T00:01:00.000Z', title: '检查仓库', summary: '等待确认',
    command: secret,
    executorInput: { program: 'git', args: ['status'], prompt: secret },
    preview: { kind: 'command', action: 'git status', risk: 'low', tier: 'investigate', cwd: 'D:/project', paths: ['D:/project'], hosts: ['api.github.com'], command: secret },
    verify: { command: 'npm test', expect: 'exit=0', timeoutMs: 120000, cwd: 'D:/project', commandRaw: secret },
    acceptance: { status: 'passed', command: 'npm test', exitCode: 0, output: secret },
    contract: { objective: '检查仓库状态', acceptance: ['npm test'], constraints: ['不得修改文件'], inputs: [secret] }
  };
  const projected = sanitizeMobileTicket(ticket);
  assert.equal(projected.preview.kind, 'command');
  assert.equal(projected.preview.risk, 'low');
  assert.equal(projected.preview.action, undefined);
  assert.deepEqual(projected.preview.paths, ['D:/project']);
  assert.equal(projected.verify.command, 'npm test');
  assert.equal(projected.verify.timeoutMs, 120000);
  assert.equal(projected.acceptance.status, 'passed');
  assert.equal(projected.acceptance.exitCode, 0);
  assert.equal(projected.contract.objective, '检查仓库状态');
  assert.deepEqual(projected.contract.acceptance, ['npm test']);
  const serialized = JSON.stringify(projected);
  assert.doesNotMatch(serialized, new RegExp(secret));
  assert.doesNotMatch(serialized, /executorInput|commandRaw/);
});

test('一个账号生成配对码不会作废其他账号的未领取配对码', t => {
  const now = Date.UTC(2026, 10, 6, 10, 0, 0);
  const dir = tempDir('mobile-pair-owner-');
  const gateway = new MobileGateway({
    dataDir: dir,
    now: () => now,
    pairTtlMs: 5 * 60 * 1000,
    deviceTtlMs: MOBILE_DEVICE_TTL_MS,
    maxClaimAttempts: 5
  });
  t.after(() => { gateway.close(); removeTempDir(dir); });
  const alice = gateway.createPair('owner-a');
  gateway.createPair('owner-b');
  const device = gateway.claim(alice.code, 'Alice 手机', nextActor());
  assert.match(device.deviceToken, /^[A-Za-z0-9_-]{43}$/);
});

test('移动端工单产物只列本工单文件，预览与签名下载受设备鉴权和路径白名单约束', async t => {
  const dir = tempDir('mobile-files-');
  const root = join(dir, 'project');
  mkdirSync(join(root, 'out'), { recursive: true });
  writeFileSync(join(root, 'report.md'), '# 交付报告\n\n手机端可以看到这段内容。');
  writeFileSync(join(root, 'out', 'note.txt'), '产物说明');
  writeFileSync(join(root, 'private.pdf'), '%PDF-1.4\nsecret');
  writeFileSync(join(root, '.env'), 'TOKEN=should-not-leak');
  const service = createProjectFiles({ getProject: () => ({ id: 'p-1', path: root }) });
  const engine = {
    detail: id => id === 'no-project'
      ? { ticket: { id }, assignments: [], reports: [] }
      : { ticket: { id, projectChatId: 'chat-1' }, project: { id: 'p-1', name: '测试项目', path: root } },
    ticketProjectId: () => null,
    getProject: () => ({ id: 'p-1', name: '测试项目', path: root }),
    projectChanges: id => id === 'p-1' ? [{
      projectId: 'p-1', ticketId: 't-1',
      files: ['report.md', 'out/note.txt', '.env', 'missing.pdf', '../escape.txt', 'C:/outside.txt']
    }] : [],
    projectFiles: (id, path) => service.list(id, path),
    projectFilePreview: (id, path) => service.preview(id, path),
    projectFileSource: (id, path) => service.file(id, path)
  };
  const gateway = new MobileGateway({ dataDir: join(dir, 'gateway') });
  const app = express();
  app.use(express.json());
  registerMobileWorkRoutes(app, gateway, { engine, ownerId: 'owner-a' });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
  const { server, base } = await serve(app);
  t.after(async () => { await stop(server, app); gateway.close(); removeTempDir(dir); });

  const pair = gateway.createPair('owner-a');
  const device = gateway.claim(pair.code, '测试手机', nextActor());
  const token = device.deviceToken;
  assert.equal((await request(base, '/api/mobile/tickets/t-1/files')).status, 401);

  const listing = await (await request(base, '/api/mobile/tickets/t-1/files', { token })).json();
  assert.equal(listing.project.name, '测试项目');
  assert.deepEqual(listing.files.map(file => file.path).sort(), ['out/note.txt', 'report.md']);
  assert.equal(JSON.stringify(listing).includes('should-not-leak'), false);

  const preview = await (await request(base, `/api/mobile/tickets/t-1/file/preview?path=${encodeURIComponent('report.md')}`, { token })).json();
  assert.equal(preview.kind, 'markdown');
  assert.match(preview.text, /手机端可以看到/);
  assert.equal((await request(base, `/api/mobile/tickets/t-1/file/preview?path=${encodeURIComponent('.env')}`, { token })).status, 403);
  assert.equal((await request(base, `/api/mobile/tickets/t-1/file/preview?path=${encodeURIComponent('private.pdf')}`, { token })).status, 403);
  assert.equal((await request(base, `/api/mobile/tickets/t-1/file/preview?path=${encodeURIComponent('../escape.txt')}`, { token })).status, 400);

  const link = await (await request(base, '/api/mobile/tickets/t-1/file/link', { method: 'POST', token, body: { path: 'out/note.txt', download: true } })).json();
  assert.match(link.url, /^\/api\/mobile\/files\//);
  assert.equal(link.name, 'note.txt');
  const downloaded = await fetch(base + link.url);
  assert.equal(downloaded.status, 200);
  assert.match(downloaded.headers.get('content-disposition') || '', /^attachment;/);
  assert.equal(await downloaded.text(), '产物说明');
  const tampered = await fetch(base + link.url.slice(0, -2) + (link.url.endsWith('AA') ? 'BB' : 'AA'));
  assert.equal(tampered.status, 401);

  const inline = await (await request(base, '/api/mobile/tickets/t-1/file/link', { method: 'POST', token, body: { path: 'report.md' } })).json();
  const inlineResponse = await fetch(base + inline.url);
  assert.equal(inlineResponse.status, 200);
  assert.match(inlineResponse.headers.get('content-disposition') || '', /^inline;/);

  const noProject = await (await request(base, '/api/mobile/tickets/no-project/files', { token })).json();
  assert.equal(noProject.project, null);
  assert.deepEqual(noProject.files, []);
  assert.match(noProject.message, /没有关联项目/);
  assert.equal((await request(base, '/api/mobile/tickets/no-project/file/link', { method: 'POST', token, body: { path: 'report.md' } })).status, 404);
});

test('项目在本机节点时，移动端文件列表、预览与下载改走节点回传', async t => {
  const dir = tempDir('mobile-relay-');
  const remote = 'Z:\lagent-remote-project';
  const project = { id: 'p-remote', name: '本机项目', path: remote };
  const calls = [];
  const engine = {
    detail: () => ({ ticket: { id: 't-remote', projectChatId: 'chat-remote' }, project }),
    ticketProjectId: () => null,
    getProject: () => project,
    projectChanges: () => [{ ticketId: 't-remote', files: ['docs/报告.md', '../escape.md'] }],
    projectFiles: () => { throw Object.assign(new Error('项目文件夹已不在本机'), { status: 409 }); },
    projectFilePreview: () => { throw new Error('不应在服务器本地预览'); },
    projectFileSource: () => { throw new Error('不应在服务器本地读取'); }
  };
  const hub = {
    nodeForWorkspace: value => value === remote ? { nodeId: 'node-remote' } : null,
    requestFile: async (nodeId, input) => {
      calls.push({ nodeId, ...input });
      if (input.op === 'describe') return { entries: [{
        type: 'file', path: 'docs/报告.md', name: '报告.md', ext: 'md', kind: 'markdown',
        mime: 'text/markdown; charset=utf-8', size: 12, previewable: true
      }] };
      if (input.op === 'preview') return { path: 'docs/报告.md', name: '报告.md', kind: 'markdown', text: '# 节点报告' };
      const file = join(dir, 'relayed-download.md');
      writeFileSync(file, '# 节点报告');
      return { path: file, name: '报告.md', mime: 'text/markdown; charset=utf-8', size: 12, cleanup: () => rmSync(file, { force: true }) };
    }
  };
  const gateway = new MobileGateway({ dataDir: join(dir, 'gateway') });
  const app = express();
  app.use(express.json());
  app.locals.nodeHub = hub;
  registerMobileWorkRoutes(app, gateway, { engine, ownerId: 'owner-a' });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
  const { server, base } = await serve(app);
  t.after(async () => { await stop(server, app); gateway.close(); removeTempDir(dir); });

  const pair = gateway.createPair('owner-a');
  const token = gateway.claim(pair.code, '测试手机', nextActor()).deviceToken;
  const listing = await (await request(base, '/api/mobile/tickets/t-remote/files', { token })).json();
  assert.deepEqual(listing.files.map(file => file.path), ['docs/报告.md']);
  assert.equal(listing.files[0].mime, 'text/markdown; charset=utf-8');
  assert.equal(calls[0].nodeId, 'node-remote');
  assert.equal(calls[0].op, 'describe');

  const preview = await (await request(base, `/api/mobile/tickets/t-remote/file/preview?path=${encodeURIComponent('docs/报告.md')}`, { token })).json();
  assert.equal(preview.text, '# 节点报告');
  assert.equal(calls[1].op, 'preview');

  const link = await (await request(base, '/api/mobile/tickets/t-remote/file/link', { method: 'POST', token, body: { path: 'docs/报告.md', download: true } })).json();
  assert.equal(link.name, '报告.md');
  const downloaded = await fetch(base + link.url);
  assert.equal(downloaded.status, 200);
  assert.equal(await downloaded.text(), '# 节点报告');
  assert.equal(calls.at(-1).op, 'read');
  assert.equal(existsSync(join(dir, 'relayed-download.md')), false, '临时文件在下载后清理');
});


test('手机例行任务：列表不下发提示词，暂停、创建与立即运行走同一服务', async t => {
  const dir = tempDir('mobile-routines-');
  const seed = { id: 'r1', name: '每日日报', kind: 'task', projectId: 'p1', schedule: { kind: 'cron', expression: '0 9 * * 1-5' }, nextAt: '2026-12-14T01:00:00.000Z', lastRunAt: null, lastError: '', failures: 0 };
  const calls = [];
  const routines = {
    list: () => [{ ...seed, enabled: true, promptTemplate: '完整提示词 D:\\secret\\project', webhookHash: 'hash' }],
    history: () => [{ id: 'run-1', routineId: 'r1', scheduledFor: seed.nextAt, status: 'completed' }],
    save: input => {
      calls.push(['save', input]);
      if (!input.id && input.name === '不存在的项目') throw Object.assign(new Error('项目不存在'), { status: 404 });
      return { routine: { ...seed, ...input, id: input.id || 'r-new', enabled: input.enabled === undefined ? true : input.enabled } };
    },
    runNow: () => { calls.push(['run']); return { routine: { ...seed, enabled: true }, text: '已创建建议工单', tickets: [{ id: 't1', prompt: '完整提示词' }] }; }
  };
  const engine = {
    policy: () => ({ allowedExecutors: ['model', 'codex'] }),
    getProject: id => id === 'p1' ? { id: 'p1', name: '项目一' } : null
  };
  const executors = { list: () => [{ id: 'model', name: 'Lagent', available: true }, { id: 'codex', name: 'Codex', available: true }, { id: 'offline', name: '离线 Agent', available: false }] };
  const gateway = new MobileGateway({ dataDir: join(dir, 'gateway') });
  const app = express();
  app.use(express.json());
  registerMobileWorkRoutes(app, gateway, { engine, executors, ownerId: 'owner-a', routines });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message, code: error.code }));
  const { server, base } = await serve(app);
  t.after(async () => { await stop(server, app); gateway.close(); removeTempDir(dir); });
  const token = issueDevice(gateway).deviceToken;
  const listResponse = await fetch(`${base}/api/mobile/routines`, { headers: { authorization: `Bearer ${token}` } });
  const body = await listResponse.json();
  assert.equal(body.routines.length, 1);
  assert.doesNotMatch(JSON.stringify(body), /完整提示词|secret|webhookHash/);
  assert.equal(body.routines[0].schedule.expression, '0 9 * * 1-5');
  const paused = await (await request(base, '/api/mobile/routines/r1', { method: 'PATCH', token, body: { enabled: false } })).json();
  assert.equal(paused.routine.enabled, false);
  const run = await (await request(base, '/api/mobile/routines/r1/run', { method: 'POST', token, body: {} })).json();
  assert.equal(run.text, '已创建建议工单');
  assert.equal(run.tickets, undefined, '手机运行结果不下发工单正文');

  const createdResponse = await request(base, '/api/mobile/routines', {
    method: 'POST', token,
    body: { name: '手机巡检', projectId: 'p1', executorId: 'codex', promptTemplate: '  检查项目状态  ', schedule: { kind: 'date', at: '2026-12-17T09:30', tz: 'America/New_York' }, kind: 'task', mode: 'suggest', webhookToken: 'ignored' }
  });
  assert.equal(createdResponse.status, 201, await createdResponse.clone().text());
  const created = await createdResponse.json();
  assert.equal(created.routine.name, '手机巡检');
  assert.equal(created.routine.enabled, true);
  assert.doesNotMatch(JSON.stringify(created), /检查项目状态|webhookToken|secret/);
  const createCall = calls.find(item => item[0] === 'save' && item[1].name === '手机巡检')[1];
  assert.equal(createCall.kind, 'task');
  assert.equal(createCall.mode, 'suggest');
  assert.equal(createCall.enabled, true);
  assert.deepEqual(createCall.schedule, { kind: 'date', at: '2026-12-17T09:30', tz: 'Asia/Shanghai' });

  const missing = await request(base, '/api/mobile/routines', { method: 'POST', token, body: { name: '缺项目', projectId: 'p-none', promptTemplate: '检查', schedule: { kind: 'date', at: '2026-12-17T09:30' } } });
  assert.equal(missing.status, 404);
  const disabledExecutor = await request(base, '/api/mobile/routines', { method: 'POST', token, body: { name: '离线', projectId: 'p1', executorId: 'offline', promptTemplate: '检查', schedule: { kind: 'date', at: '2026-12-17T09:30' } } });
  assert.equal(disabledExecutor.status, 403);
  const auto = await request(base, '/api/mobile/routines', { method: 'POST', token, body: { name: '自动', projectId: 'p1', promptTemplate: '检查', schedule: { kind: 'date', at: '2026-12-17T09:30' }, mode: 'auto' } });
  assert.equal(auto.status, 400);
  const webhook = await request(base, '/api/mobile/routines', { method: 'POST', token, body: { name: '钩子', projectId: 'p1', promptTemplate: '检查', schedule: { kind: 'webhook' } } });
  assert.equal(webhook.status, 400);
  const legacyDaily = await request(base, '/api/mobile/routines', { method: 'POST', token, body: { name: '每日', projectId: 'p1', promptTemplate: '检查', schedule: { kind: 'daily', at: '09:00' } } });
  assert.equal(legacyDaily.status, 400);
  assert.deepEqual(calls.map(item => item[0]), ['save', 'run', 'save']);
});

test('手机附件：设备 token 上传、预览与消息注入，跨项目被拒绝', async t => {
  const dir = tempDir('mobile-attach-');
  const root = join(dir, 'project');
  mkdirSync(root, { recursive: true });
  const project = { id: 'p1', name: '手机项目', path: root, remote: false };
  const other = { id: 'p2', name: '另一个项目', path: join(dir, 'other'), remote: false };
  mkdirSync(other.path, { recursive: true });
  const attachments = createAttachmentService({
    dataDir: join(dir, 'data'),
    projectOf: id => [project, other].find(item => item.id === id) || null,
    now: () => '2026-12-04T00:00:00.000Z'
  });
  const inputs = [];
  const conversation = { id: 'c1', projectId: 'p1', turns: [], participants: ['model'] };
  const engine = {
    getConversation: id => id === 'c1' ? { conversation, tickets: [] } : null,
    conversationMessage: async (id, input) => {
      inputs.push({ id, input });
      return { conversation, turn: { id: 'turn-1' }, tickets: [] };
    },
    policy: () => ({ allowedExecutors: ['model'] })
  };
  const gateway = new MobileGateway({ dataDir: join(dir, 'gateway') });
  const app = express();
  app.use(express.json());
  registerMobileWorkRoutes(app, gateway, { engine, ownerId: 'owner-a', attachments });
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message, code: error.code }));
  const { server, base } = await serve(app);
  t.after(async () => { await stop(server, app); gateway.close(); removeTempDir(dir); });
  const token = issueDevice(gateway).deviceToken;
  const headers = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/octet-stream',
    'x-attachment-task': 'draft-mobile-1',
    'x-attachment-project': 'p1',
    'x-attachment-name': encodeURIComponent('手机记录.txt'),
    'x-attachment-mime': 'text/plain',
    'x-attachment-source': 'camera'
  };

  const anonymous = await fetch(`${base}/api/mobile/attachments`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-attachment-task': 'draft-anon', 'x-attachment-name': 'x.txt' }, body: '未授权' });
  assert.equal(anonymous.status, 401);

  const upload = await fetch(`${base}/api/mobile/attachments`, { method: 'POST', headers, body: '手机上传内容' });
  assert.equal(upload.status, 201, await upload.clone().text());
  const { attachment } = await upload.json();
  assert.equal(attachment.source, 'camera');
  assert.match(attachment.storedPath, /^\.lagent\/attachments\/draft-mobile-1\//);

  const png = await sharp({ create: { width: 16, height: 16, channels: 3, background: { r: 20, g: 40, b: 60 } } }).png().toBuffer();
  const image = await fetch(`${base}/api/mobile/attachments`, {
    method: 'POST',
    headers: { ...headers, 'x-attachment-task': 'draft-mobile-2', 'x-attachment-name': encodeURIComponent('拍照.png'), 'x-attachment-mime': 'image/png', 'x-attachment-source': 'album' },
    body: png
  });
  const imageRow = (await image.json()).attachment;
  const preview = await fetch(`${base}/api/mobile/attachments/${imageRow.id}/preview?thumb=1`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(preview.status, 200);
  assert.equal(preview.headers.get('content-type'), 'image/webp');
  assert.equal(preview.headers.get('x-content-type-options'), 'nosniff');

  const content = await fetch(`${base}/api/mobile/attachments/${attachment.id}/content`, { headers: { authorization: `Bearer ${token}` } });
  assert.equal(content.status, 200);
  assert.equal(await content.text(), '手机上传内容');

  const sent = await request(base, '/api/mobile/conversations/c1/messages', {
    method: 'POST', token, body: { text: '看看附件', mode: 'auto', attachments: [attachment.id] }
  });
  assert.equal(sent.status, 201);
  assert.deepEqual(inputs[0].input.attachments, [attachment.id]);
  assert.match(inputs[0].input.commandContext, /手机记录\.txt/);
  assert.match(inputs[0].input.commandContext, /手机上传内容/);
  assert.equal(inputs[0].input.text, '看看附件', '用户可见消息保持原文');

  const foreign = await attachments.add({ projectId: 'p2', taskId: 'draft-mobile-3', name: '别的.txt', mime: 'text/plain', buffer: Buffer.from('跨项目') });
  const rejected = await request(base, '/api/mobile/conversations/c1/messages', {
    method: 'POST', token, body: { text: '跨项目', mode: 'auto', attachments: [foreign.attachment.id] }
  });
  assert.equal(rejected.status, 400);
  assert.match((await rejected.json()).error, /不属于这个会话/);

  const removed = await fetch(`${base}/api/mobile/attachments/${attachment.id}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
  assert.equal(removed.status, 200);
  assert.equal((await fetch(`${base}/api/mobile/attachments/${attachment.id}/content`, { headers: { authorization: `Bearer ${token}` } })).status, 404);
});
