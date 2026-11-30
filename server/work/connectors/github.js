import { createHash, timingSafeEqual, createHmac } from 'node:crypto';

// P1-2 GitHub 连接器：webhook 验签、仓库到项目的映射、建单与回帖。
// 密钥只从环境变量读取，不落库：LAGENT_GITHUB_WEBHOOK_SECRET / LAGENT_GITHUB_TOKEN。
export const GITHUB_CONFIG_ID = 'github';
const MAX_REPOS = 50;
const MAX_LABELS = 20;
const MAX_DELIVERIES = 500;
const MAX_BODY = 4000;

function connectorError(message, status = 400, code = 'CONNECTOR_INVALID') {
  return Object.assign(new Error(message), { status, code });
}

function text(value, max = 200) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function repoKey(value) {
  const name = text(value, 200).toLowerCase();
  return /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(name) ? name : '';
}

function normalizeConfig(input, base) {
  const next = {
    enabled: base?.enabled === true,
    repos: { ...(base?.repos || {}) },
    labels: [...(base?.labels || ['lagent'])],
    mention: base?.mention || '@lagent',
    replyComments: base?.replyComments !== false
  };
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw connectorError('连接器设置格式无效');
  const allowed = ['enabled', 'repos', 'labels', 'mention', 'replyComments'];
  const unknown = Object.keys(input).find(key => !allowed.includes(key));
  if (unknown) throw connectorError(`连接器设置含未知字段：${unknown}`);
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') throw connectorError('enabled 必须是布尔值');
    next.enabled = input.enabled;
  }
  if (input.replyComments !== undefined) {
    if (typeof input.replyComments !== 'boolean') throw connectorError('replyComments 必须是布尔值');
    next.replyComments = input.replyComments;
  }
  if (input.mention !== undefined) {
    const mention = text(input.mention, 50);
    if (!/^@[A-Za-z0-9_-]+$/.test(mention)) throw connectorError('mention 必须是 @用户名 形式');
    next.mention = mention;
  }
  if (input.labels !== undefined) {
    if (!Array.isArray(input.labels) || input.labels.length > MAX_LABELS) throw connectorError(`labels 最多 ${MAX_LABELS} 个`);
    // GitHub 标签匹配不区分大小写；配置里也按小写去重，只保留第一次出现的写法。
    const seen = new Set();
    next.labels = input.labels.filter(label => {
      if (typeof label !== 'string' || !label.trim() || label.length > 50) throw connectorError('标签格式无效');
      const key = label.trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map(label => label.trim());
  }
  if (input.repos !== undefined) {
    if (!input.repos || typeof input.repos !== 'object' || Array.isArray(input.repos)) throw connectorError('repos 必须是仓库到项目 id 的映射');
    const entries = Object.entries(input.repos);
    if (entries.length > MAX_REPOS) throw connectorError(`最多映射 ${MAX_REPOS} 个仓库`);
    const repos = {};
    for (const [rawRepo, projectId] of entries) {
      const repo = repoKey(rawRepo);
      if (!repo) throw connectorError(`仓库名无效：${rawRepo}`);
      if (typeof projectId !== 'string' || !projectId.trim() || projectId.length > 128) throw connectorError(`仓库 ${rawRepo} 的项目 id 无效`);
      repos[repo] = projectId.trim();
    }
    next.repos = repos;
  }
  return next;
}

function signatureOf(secret, raw) {
  return `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  return a.length === b.length && timingSafeEqual(a, b);
}

function mentionRegExp(mention) {
  return new RegExp(`${mention.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`, 'i');
}

function issueText(body, repo) {
  const issue = body.issue;
  return [
    `【GitHub Issue #${issue.number}】${text(issue.title, 200)}`,
    text(issue.body, 1500),
    `仓库：${repo}；链接：${text(issue.html_url, 300)}`
  ].filter(Boolean).join('\n\n');
}

function reviewText(body, repo) {
  const comment = body.comment || {};
  const pull = body.pull_request || {};
  return [
    `【GitHub PR #${pull.number ?? comment.pull_request_url?.split('/').pop() ?? '?'} 评审意见】${text(pull.title, 200)}`,
    `${text(comment.path, 200)}:${comment.line ?? comment.original_line ?? ''}`,
    text(comment.body, 1200),
    text(comment.diff_hunk, 1000) ? `相关改动：\n${text(comment.diff_hunk, 1000)}` : '',
    `仓库：${repo}；链接：${text(comment.html_url, 300)}`
  ].filter(Boolean).join('\n\n');
}

function checkText(body, repo) {
  const check = body.check_run || {};
  const pull = check.pull_requests?.[0];
  return [
    `【GitHub 检查失败】${text(check.name, 120)}`,
    text(check.output?.title, 200),
    text(check.output?.summary, 1500),
    ...(pull ? [`PR #${pull.number}`] : []),
    `仓库：${repo}；提交：${text(check.head_sha, 40)}；详情：${text(check.details_url, 300)}`
  ].filter(Boolean).join('\n\n');
}

// 把 GitHub 事件折成「要不要建单」；不认识的类型一律忽略，避免噪声。
export function normalizeGithubEvent(event, body, config) {
  const repo = text(body?.repository?.full_name, 200).toLowerCase();
  if (!repo) return null;
  const projectId = config.repos[repo];
  if (!projectId) return null;
  const mentions = mentionRegExp(config.mention || '@lagent');
  const actor = text(body?.sender?.login, 80);
  if (actor && actor.toLowerCase().endsWith('[bot]')) return null;
  const issue = body.issue;
  if (event === 'issues' && issue && ['opened', 'labeled', 'edited', 'reopened'].includes(body.action)) {
    const labels = (issue.labels || []).map(label => String(label.name || '').toLowerCase());
    const matched = labels.some(label => config.labels.map(value => value.toLowerCase()).includes(label));
    if (!matched && !mentions.test(`${issue.title || ''}\n${issue.body || ''}`)) return null;
    return { projectId, repo, kind: 'issue', number: issue.number, title: `[GitHub] ${text(issue.title, 120)}`, text: issueText(body, repo), url: issue.html_url };
  }
  if (event === 'issue_comment' && issue && body.action === 'created') {
    if (!mentions.test(body.comment?.body || '')) return null;
    return { projectId, repo, kind: 'issue_comment', number: issue.number, title: `[GitHub] 追加指令：${text(issue.title, 100)}`, text: `${issueText(body, repo)}\n\n追加指令：\n${text(body.comment?.body, 1500)}`, url: issue.html_url };
  }
  if (event === 'pull_request_review_comment' && body.action === 'created') {
    if (!mentions.test(body.comment?.body || '')) return null;
    return { projectId, repo, kind: 'pr_review', number: body.pull_request?.number || null, title: `[GitHub] 评审意见：${text(body.comment?.body, 80)}`, text: reviewText(body, repo), url: body.comment?.html_url };
  }
  if (event === 'check_run' && body.action === 'completed' && body.check_run?.conclusion === 'failure') {
    return { projectId, repo, kind: 'check_run', number: body.check_run?.pull_requests?.[0]?.number || null, title: `[GitHub] 修复失败检查：${text(body.check_run?.name, 80)}`, text: checkText(body, repo), url: body.check_run?.details_url };
  }
  return null;
}

export function createGithubConnector(store, {
  env = process.env,
  fetchImpl = globalThis.fetch,
  enqueue = async () => null,
  now = () => new Date().toISOString(),
  log = () => {}
} = {}) {
  if (!store?.put || !store?.list) throw new TypeError('GitHub 连接器需要 Store');

  const secret = () => text(env.LAGENT_GITHUB_WEBHOOK_SECRET, 200);
  const token = () => text(env.LAGENT_GITHUB_TOKEN, 500);
  const apiBase = () => (text(env.LAGENT_GITHUB_API_BASE, 300) || 'https://api.github.com').replace(/\/+$/, '');
  let lastEvent = null;
  let rateLimitedUntil = 0;

  const config = () => {
    const saved = store.get('work-connector', GITHUB_CONFIG_ID);
    return normalizeConfig({}, saved || {});
  };

  const status = () => {
    const value = config();
    return {
      enabled: value.enabled,
      repos: value.repos,
      labels: value.labels,
      mention: value.mention,
      replyComments: value.replyComments,
      secretConfigured: Boolean(secret()),
      tokenConfigured: Boolean(token()),
      deliveries: store.list('work-connector-delivery').length,
      pendingReplies: store.list('work-connector-reply').length,
      ...(lastEvent ? { lastEvent } : {})
    };
  };

  function update(input) {
    const next = normalizeConfig(input, config());
    if (next.enabled && !secret()) throw connectorError('启用前请设置 LAGENT_GITHUB_WEBHOOK_SECRET', 409, 'CONNECTOR_SECRET_MISSING');
    store.put('work-connector', { id: GITHUB_CONFIG_ID, ...next, updatedAt: now() });
    return status();
  }

  function delivered(deliveryId) {
    const id = createHash('sha1').update(String(deliveryId)).digest('hex');
    if (store.get('work-connector-delivery', id)) return true;
    store.put('work-connector-delivery', { id, createdAt: now() });
    const rows = store.list('work-connector-delivery');
    for (const row of rows.slice(MAX_DELIVERIES)) store.delete('work-connector-delivery', row.id);
    return false;
  }

  async function handleWebhook({ headers = {}, rawBody, body } = {}) {
    const value = config();
    if (!value.enabled) throw connectorError('GitHub 连接器未启用', 503, 'CONNECTOR_DISABLED');
    const key = secret();
    if (!key) throw connectorError('未配置 webhook 密钥', 503, 'CONNECTOR_NOT_CONFIGURED');
    const header = String(headers['x-hub-signature-256'] || headers['X-Hub-Signature-256'] || '');
    const raw = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody ?? (body ? JSON.stringify(body) : ''), 'utf8');
    if (!header || !safeEqual(header, signatureOf(key, raw))) throw connectorError('签名无效', 401, 'INVALID_SIGNATURE');
    const delivery = text(headers['x-github-delivery'] || headers['X-GitHub-Delivery'], 100);
    if (!delivery) throw connectorError('缺少 X-GitHub-Delivery', 400, 'DELIVERY_MISSING');
    if (delivered(delivery)) return { status: 202, body: { ok: true, duplicate: true } };
    const event = text(headers['x-github-event'] || headers['X-GitHub-Event'], 60);
    const normalized = normalizeGithubEvent(event, body, value);
    if (!normalized) { lastEvent = { event, at: now(), result: 'ignored' }; return { status: 202, body: { ok: true, ignored: true } }; }
    let ticket = null;
    try { ticket = await enqueue({ ...normalized, deliveryId: delivery }); }
    catch (error) { lastEvent = { event, at: now(), result: 'error', repo: normalized.repo }; throw error; }
    if (ticket?.id) {
      store.put('work-connector-reply', {
        id: ticket.id,
        repo: normalized.repo,
        number: normalized.number,
        kind: normalized.kind,
        url: normalized.url || '',
        delivery,
        createdAt: now()
      });
    }
    lastEvent = { event, at: now(), result: 'accepted', repo: normalized.repo, ...(ticket?.id ? { ticketId: ticket.id } : {}) };
    log(`github ${event} ${normalized.repo} -> ${ticket?.id || 'no ticket'}`);
    return { status: 202, body: { ok: true, accepted: true, ...(ticket?.id ? { ticketId: ticket.id } : {}) } };
  }

  function replyBody(ticket, reply, publicUrl) {
    const link = `${publicUrl.replace(/\/+$/, '')}/?${ticket.conversationId ? `conv=${encodeURIComponent(ticket.conversationId)}` : `ticket=${encodeURIComponent(ticket.id)}`}`;
    const summary = text(ticket.summary, 400);
    if (ticket.status === 'completed') return `Lagent 已完成这次任务。\n\n${summary || '（无摘要）'}\n\n线程：${link}`;
    return `Lagent 未能完成任务（${ticket.status}）。\n\n${summary || '请打开线程查看原因。'}\n\n线程：${link}`;
  }

  // 工单进入终态后回帖一次；失败也只回摘要与链接，不回日志或提示词。
  async function replyForTicket(ticket, { publicUrl = '' } = {}) {
    const reply = store.get('work-connector-reply', ticket?.id || '');
    if (!reply) return null;
    store.delete('work-connector-reply', reply.id);
    const value = config();
    if (!value.replyComments || !value.enabled) return null;
    if (!reply.number) return null;
    const key = token();
    if (!key) { log(`github reply skipped: no token (${reply.repo}#${reply.number})`); return null; }
    if (Date.now() < rateLimitedUntil) { log(`github reply skipped: rate limited (${reply.repo}#${reply.number})`); return null; }
    if (!publicUrl) { log(`github reply skipped: no public url (${reply.repo}#${reply.number})`); return null; }
    try {
      const response = await fetchImpl(`${apiBase()}/repos/${reply.repo}/issues/${reply.number}/comments`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'Lagent' },
        body: JSON.stringify({ body: replyBody(ticket, reply, publicUrl) })
      });
      if (response.status === 403 || response.status === 429) {
        rateLimitedUntil = Date.now() + 60_000;
        log(`github reply rate limited (${reply.repo}#${reply.number})`);
        return null;
      }
      if (!response.ok) { log(`github reply failed ${response.status} (${reply.repo}#${reply.number})`); return null; }
      log(`github reply sent (${reply.repo}#${reply.number})`);
      return { ok: true };
    } catch (error) {
      log(`github reply error: ${error?.message || 'unknown'}`);
      return null;
    }
  }

  function pendingReplies() {
    return store.list('work-connector-reply').map(row => ({ id: row.id, repo: row.repo, number: row.number, kind: row.kind, createdAt: row.createdAt }));
  }

  return { status, update, handleWebhook, replyForTicket, pendingReplies };
}
