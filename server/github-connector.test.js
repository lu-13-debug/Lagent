import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from './store.js';
import { createGithubConnector } from './work/connectors/github.js';

const SECRET = 'whsec-test-secret';

function fixture(t, { env = {}, respond } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lagent-github-connector-'));
  const store = new Store(dir);
  const calls = [];
  let reply = respond || (() => ({ ok: true, status: 201 }));
  const connector = createGithubConnector(store, {
    env: { LAGENT_GITHUB_WEBHOOK_SECRET: SECRET, ...env },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return typeof reply === 'function' ? reply(url, init) : reply;
    },
    enqueue: async input => {
      calls.push({ enqueue: input });
      return { id: 'ticket-1' };
    },
    now: () => '2026-11-28T08:00:00.000Z'
  });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  return { store, connector, calls, setReply: value => { reply = value; } };
}

const sign = (raw, secret = SECRET) => `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;

const issuePayload = (overrides = {}) => ({
  action: 'opened',
  repository: { full_name: 'Acme/Repo' },
  sender: { login: 'alice' },
  issue: {
    number: 7,
    title: '登录页崩溃',
    body: '复现步骤：打开登录页',
    html_url: 'https://github.com/acme/repo/issues/7',
    labels: [{ name: 'lagent' }]
  },
  ...overrides
});

function webhook(connector, body, { event = 'issues', delivery = 'd-1', secret = SECRET, signature } = {}) {
  const raw = Buffer.from(JSON.stringify(body));
  return connector.handleWebhook({
    headers: {
      'x-github-event': event,
      'x-github-delivery': delivery,
      'x-hub-signature-256': signature ?? sign(raw, secret)
    },
    rawBody: raw,
    body
  });
}

test('连接器设置：默认关闭、启用需要密钥、字段校验与仓库小写归一', t => {
  const { connector } = fixture(t);
  assert.equal(connector.status().enabled, false);
  assert.equal(connector.status().secretConfigured, true);

  assert.throws(() => connector.update({ enabled: 'yes' }), error => error.status === 400);
  assert.throws(() => connector.update({ nope: 1 }), error => error.code === 'CONNECTOR_INVALID');
  assert.throws(() => connector.update({ repos: { 'not a repo': 'p1' } }), /仓库名无效/);
  assert.throws(() => connector.update({ mention: 'lagent' }), /@用户名/);

  const saved = connector.update({ enabled: true, repos: { 'Acme/Repo': 'project-1' }, labels: ['lagent', 'LagEnt', 'bug'], replyComments: false });
  assert.equal(saved.enabled, true);
  assert.deepEqual(saved.repos, { 'acme/repo': 'project-1' });
  assert.deepEqual(saved.labels, ['lagent', 'bug']);
  assert.equal(saved.replyComments, false);

  const noSecret = fixture(t, { env: { LAGENT_GITHUB_WEBHOOK_SECRET: '' } });
  assert.throws(() => noSecret.connector.update({ enabled: true, repos: { 'acme/repo': 'p1' } }), error => error.code === 'CONNECTOR_SECRET_MISSING');
});

test('webhook：验签、建单、delivery 幂等与忽略规则', async t => {
  const { connector, calls } = fixture(t);
  connector.update({ enabled: true, repos: { 'acme/repo': 'project-1' } });
  const body = issuePayload();

  await assert.rejects(webhook(connector, body, { signature: 'sha256=deadbeef' }), error => error.status === 401 && error.code === 'INVALID_SIGNATURE');
  await assert.rejects(webhook(connector, body, { secret: 'wrong-secret' }), error => error.status === 401);
  assert.equal(calls.filter(call => call.enqueue).length, 0);

  const accepted = await webhook(connector, body);
  assert.equal(accepted.status, 202);
  assert.equal(accepted.body.accepted, true);
  assert.equal(accepted.body.ticketId, 'ticket-1');
  const enqueued = calls.find(call => call.enqueue).enqueue;
  assert.equal(enqueued.projectId, 'project-1');
  assert.equal(enqueued.kind, 'issue');
  assert.equal(enqueued.number, 7);
  assert.match(enqueued.title, /登录页崩溃/);
  assert.match(enqueued.text, /复现步骤/);
  assert.equal(enqueued.deliveryId, 'd-1');

  const duplicate = await webhook(connector, body);
  assert.deepEqual(duplicate, { status: 202, body: { ok: true, duplicate: true } });
  assert.equal(calls.filter(call => call.enqueue).length, 1, '重复 delivery 不能再建单');

  const unlabeled = issuePayload({ issue: { ...body.issue, labels: [] } });
  const ignored = await webhook(connector, unlabeled, { delivery: 'd-2' });
  assert.equal(ignored.body.ignored, true);

  const bot = issuePayload({ sender: { login: 'dependabot[bot]' } });
  const fromBot = await webhook(connector, bot, { delivery: 'd-3' });
  assert.equal(fromBot.body.ignored, true);

  const unmapped = issuePayload({ repository: { full_name: 'other/repo' } });
  const external = await webhook(connector, unmapped, { delivery: 'd-4' });
  assert.equal(external.body.ignored, true);

  const comment = {
    action: 'created',
    repository: { full_name: 'acme/repo' },
    sender: { login: 'bob' },
    issue: body.issue,
    comment: { body: '@lagent 顺手加上错误提示', html_url: 'https://github.com/acme/repo/issues/7#issuecomment-1' }
  };
  const appended = await webhook(connector, comment, { event: 'issue_comment', delivery: 'd-5' });
  assert.equal(appended.body.accepted, true);
  const last = calls.filter(call => call.enqueue).at(-1).enqueue;
  assert.equal(last.kind, 'issue_comment');
  assert.match(last.text, /顺手加上错误提示/);

  const missingDelivery = await connector.handleWebhook({
    headers: { 'x-github-event': 'issues', 'x-hub-signature-256': sign(Buffer.from(JSON.stringify(body))) },
    rawBody: Buffer.from(JSON.stringify(body)),
    body
  }).catch(error => error);
  assert.equal(missingDelivery.status, 400);
  assert.equal(missingDelivery.code, 'DELIVERY_MISSING');
});

test('webhook：未启用与未配置密钥时明确返回 503', async t => {
  const { connector } = fixture(t);
  await assert.rejects(webhook(connector, issuePayload()), error => error.status === 503 && error.code === 'CONNECTOR_DISABLED');
  const bare = fixture(t, { env: { LAGENT_GITHUB_WEBHOOK_SECRET: '' } });
  await assert.rejects(webhook(bare.connector, issuePayload()), error => error.status === 503 && error.code === 'CONNECTOR_DISABLED');
});

test('回帖：终端状态只回摘要与线程链接，令牌不出现在 payload 之外', async t => {
  const { connector, calls, setReply } = fixture(t, { env: { LAGENT_GITHUB_TOKEN: 'ghp_connector_test_token_1234567890' } });
  connector.update({ enabled: true, repos: { 'acme/repo': 'project-1' } });
  await webhook(connector, issuePayload());
  assert.equal(connector.pendingReplies().length, 1);

  const sent = await connector.replyForTicket({ id: 'ticket-1', status: 'completed', summary: '已修复登录页', conversationId: 'th-1' }, { publicUrl: 'https://lagent.site' });
  assert.deepEqual(sent, { ok: true });
  const call = calls.find(item => item.url);
  assert.equal(call.url, 'https://api.github.com/repos/acme/repo/issues/7/comments');
  assert.equal(call.init.headers.Authorization, 'Bearer ghp_connector_test_token_1234567890');
  const payload = JSON.parse(call.init.body);
  assert.match(payload.body, /已修复登录页/);
  assert.match(payload.body, /https:\/\/lagent\.site\/\?conv=th-1/);
  assert.equal(connector.pendingReplies().length, 0);

  assert.equal(await connector.replyForTicket({ id: 'ticket-1', status: 'completed' }, { publicUrl: 'https://lagent.site' }), null);
  setReply(() => ({ ok: false, status: 403 }));
  await webhook(connector, issuePayload(), { delivery: 'd-403' });
  assert.equal(await connector.replyForTicket({ id: 'ticket-1', status: 'failed' }, { publicUrl: 'https://lagent.site' }), null);
});

test('回帖：无令牌、未启用回帖或缺少公开地址时跳过发送', async t => {
  const noToken = fixture(t);
  noToken.connector.update({ enabled: true, repos: { 'acme/repo': 'project-1' } });
  await webhook(noToken.connector, issuePayload());
  assert.equal(await noToken.connector.replyForTicket({ id: 'ticket-1', status: 'completed', summary: '完成' }, { publicUrl: 'https://lagent.site' }), null);
  assert.equal(noToken.calls.filter(call => call.url).length, 0);

  const withToken = fixture(t, { env: { LAGENT_GITHUB_TOKEN: 'ghp_connector_test_token_1234567890' } });
  withToken.connector.update({ enabled: true, repos: { 'acme/repo': 'project-1' }, replyComments: false });
  await webhook(withToken.connector, issuePayload());
  assert.equal(await withToken.connector.replyForTicket({ id: 'ticket-1', status: 'completed' }, { publicUrl: 'https://lagent.site' }), null);
  assert.equal(withToken.calls.filter(call => call.url).length, 0);
});

test('回帖：只有已发出的文本进 GitHub，不包含执行日志', async t => {
  const { connector, calls } = fixture(t, { env: { LAGENT_GITHUB_TOKEN: 'ghp_connector_test_token_1234567890' } });
  connector.update({ enabled: true, repos: { 'acme/repo': 'project-1' } });
  await webhook(connector, issuePayload());
  const long = 'x'.repeat(5000);
  await connector.replyForTicket({ id: 'ticket-1', status: 'failed', summary: long, logs: 'SECRET STDOUT' }, { publicUrl: 'https://lagent.site' });
  const payload = JSON.parse(calls.find(item => item.url).init.body);
  assert.ok(payload.body.length < 1200, '回帖应受长度限制');
  assert.doesNotMatch(payload.body, /SECRET STDOUT/);
});
