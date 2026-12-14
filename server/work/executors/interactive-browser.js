// 可交互浏览器：默认关闭，按项目开启，只允许脚本化步骤。
// 提交（submit/标记 submit 的 click）必须先经人批准；验证码、支付、二次验证出现即停。
import { createRequire } from 'node:module';
import { lookup } from 'node:dns/promises';
import { workError } from '../domain.js';
import { isPublicIp } from './browser.js';

const require = createRequire(import.meta.url);
const defaultPlaywright = (() => {
  try { return require('playwright'); } catch { return null; }
})();

const ACTIONS = new Set(['goto', 'fill', 'click', 'submit', 'wait', 'press']);
const MAX_STEPS = 24;
const DEFAULT_TIMEOUT = 30000;
export const INTERACTIVE_PROJECT_KIND = 'project-browser';

const STOP_RULES = [
  { reason: '验证码', pattern: /(验证码|captcha|recaptcha|人机验证|滑动验证)/i },
  { reason: '支付', pattern: /(支付|付款|银行卡|信用卡|pay now|checkout|billing)/i },
  { reason: '二次验证', pattern: /(二次验证|两步验证|二步验证|2fa|two-factor|one-time code|动态码|短信验证码|\botp\b)/i }
];

const statusError = (message, status = 400) => Object.assign(workError(message, status), { status });

export function stopReasonOf(text = '') {
  const hit = STOP_RULES.find(rule => rule.pattern.test(String(text || '')));
  return hit ? hit.reason : '';
}

export function validateInteractiveInput(input = {}) {
  let url;
  try { url = new URL(String(input.url || '')); } catch { throw statusError('浏览器任务需要合法的 url'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw statusError('只允许 http/https 地址');
  if (url.username || url.href.slice(url.protocol.length + 2).split('/')[0].includes('@')) throw statusError('url 不能内嵌账号或密码');
  const steps = Array.isArray(input.steps) ? input.steps : [];
  if (!steps.length || steps.length > MAX_STEPS) throw statusError(`steps 必须是 1-${MAX_STEPS} 步`);
  const normalized = steps.map((step, index) => {
    const action = String(step?.action || '').trim();
    if (!ACTIONS.has(action)) throw statusError(`第 ${index + 1} 步不支持动作：${action || '（空）'}`);
    const selector = typeof step.selector === 'string' ? step.selector.trim().slice(0, 500) : '';
    if (['fill', 'click', 'submit', 'press'].includes(action) && !selector) throw statusError(`第 ${index + 1} 步缺少 selector`);
    const value = typeof step.value === 'string' ? step.value.slice(0, 5000) : '';
    const waitMs = action === 'wait' ? Math.max(0, Math.min(Number(step.ms) || 0, 60000)) : 0;
    return { action, selector, value, waitMs, ...(step?.submit === true ? { submit: true } : {}), ...(action === 'press' && typeof step.key === 'string' ? { key: step.key.slice(0, 40) } : {}) };
  });
  return { url: url.href, steps: normalized, maxChars: Math.max(200, Math.min(Number(input.maxChars) || 4000, 20000)) };
}

async function assertReachable(url, allowPrivate, lookupHost) {
  const parsed = new URL(url);
  if (allowPrivate) return;
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!isPublicIp(host)) {
    const addresses = await lookupHost(host, { all: true }).catch(() => []);
    if (!addresses.length || addresses.some(row => !isPublicIp(row.address))) throw statusError('浏览器只允许访问公网地址', 403);
  }
}

export function interactiveBrowserExecutor({ store, environment = process.env, playwright: suppliedPlaywright, lookupHost = lookup, timeoutMs = DEFAULT_TIMEOUT, allowPrivate = false } = {}) {
  if (!store) throw new TypeError('interactiveBrowserExecutor 需要 store');
  const library = suppliedPlaywright ?? defaultPlaywright;
  const timeout = Math.max(1000, Number(timeoutMs) || DEFAULT_TIMEOUT);
  const controllers = new Map();
  const enabled = environment.LAGENT_INTERACTIVE_BROWSER === '1';

  const projectOf = ticket => {
    const chat = ticket?.projectChatId ? store.get('project-chat', ticket.projectChatId) : null;
    return chat?.projectId || ticket?.projectId || '';
  };
  const projectEnabled = ticket => {
    const projectId = projectOf(ticket);
    return Boolean(projectId && store.get(INTERACTIVE_PROJECT_KIND, projectId)?.enabled === true);
  };
  // 项目可额外配域名白名单；没配时仍只允许公网地址。
  const projectDomains = ticket => {
    const projectId = projectOf(ticket);
    const domains = projectId ? store.get(INTERACTIVE_PROJECT_KIND, projectId)?.domains : null;
    return Array.isArray(domains) ? domains.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim().toLowerCase()) : [];
  };
  const assertDomain = (value, domains) => {
    if (!domains.length) return;
    const host = new URL(value).hostname.toLowerCase();
    if (!domains.some(domain => host === domain || host.endsWith(`.${domain}`))) throw statusError('这个项目的可交互浏览器只允许访问白名单域名', 403);
  };

  async function pageText(page) {
    try { return await page.innerText?.('body') || await page.textContent?.('body') || ''; } catch { return ''; }
  }

  function finish(task, status, extra = {}) {
    task.status = status;
    task.endedAt = new Date().toISOString();
    task.updatedAt = task.endedAt;
    if (extra.error) task.error = String(extra.error).slice(0, 300);
    task.artifacts = { ...(task.artifacts || {}), interactive: { ...(task.artifacts?.interactive || {}), status, ...extra.artifacts } };
    store.put('task', task);
  }

  async function run(task) {
    const input = task.interactiveInput;
    const state = controllers.get(task.id) || { browser: null, context: null, done: false, cancelled: false };
    controllers.set(task.id, state);
    try {
      if (!library?.chromium) throw statusError('Playwright 当前不可用', 503);
      assertDomain(input.url, task.allowedDomains || []);
      await assertReachable(input.url, allowPrivate, lookupHost);
      state.browser = await library.chromium.launch({ headless: true, timeout });
      if (state.cancelled) { await state.browser.close?.().catch?.(() => {}); return; }
      state.context = await state.browser.newContext({ javaScriptEnabled: true, serviceWorkers: 'block', acceptDownloads: false });
      // 子资源与重定向也要拦：页面不能把请求带进内网，哪怕主文档地址是公网。
      const checkedHosts = new Map();
      const requestAllowed = async value => {
        let host;
        try { host = new URL(value).hostname.replace(/^\[|\]$/g, ''); } catch { return false; }
        if (allowPrivate || isPublicIp(host)) return true;
        if (checkedHosts.has(host)) return checkedHosts.get(host);
        const addresses = await lookupHost(host, { all: true }).catch(() => []);
        const ok = addresses.length > 0 && addresses.every(row => isPublicIp(row.address));
        checkedHosts.set(host, ok);
        return ok;
      };
      if (typeof state.context.route === 'function') {
        await state.context.route('**/*', async route => {
          try { if (await requestAllowed(route.request().url())) await route.continue(); else await route.abort(); }
          catch { try { await route.abort(); } catch { /* 页面已关闭 */ } }
        });
      }
      const page = await state.context.newPage();
      page.setDefaultTimeout?.(timeout);
      let index = Number.isInteger(task.interactiveIndex) ? task.interactiveIndex : 0;
      if (task.interactiveStarted !== true) {
        await page.goto(input.url, { waitUntil: 'domcontentloaded', timeout });
        task.interactiveStarted = true;
      }
      for (; index < input.steps.length; index++) {
        if (state.cancelled) return;
        const step = input.steps[index];
        const text = await pageText(page);
        const stop = stopReasonOf(text);
        if (stop) {
          finish(task, 'failed', { error: `页面出现${stop}，已立即停止，需要人接手`, artifacts: { stopReason: stop } });
          return;
        }
        // 提交类动作按步骤逐次审批：批准第 1 次提交不能让后面的提交自动放行。
        const needsApproval = step.action === 'submit' || (step.action === 'click' && step.submit === true) || (step.action === 'press' && /^enter$/i.test(step.key || ''));
        if (needsApproval && task.approvedStep !== index) {
          task.interactiveIndex = index;
          finish(task, 'awaiting_approval', { artifacts: { pending: { index, selector: step.selector, action: step.action } } });
          return;
        }
        if (step.action === 'goto') {
          const target = step.value || input.url;
          assertDomain(target, task.allowedDomains || []);
          await assertReachable(target, allowPrivate, lookupHost);
          await page.goto(target, { waitUntil: 'domcontentloaded', timeout });
        } else if (step.action === 'fill') await page.fill(step.selector, step.value, { timeout });
        else if (step.action === 'click' || step.action === 'submit') await page.click(step.selector, { timeout });
        else if (step.action === 'press') await page.press(step.selector, step.key || 'Enter', { timeout });
        else if (step.action === 'wait') await new Promise(resolve => setTimeout(resolve, step.waitMs));
        if (needsApproval) task.approvedStep = null;
        // 点击可能带跳转：落点也必须仍是公网，不能借重定向访问内网。
        await assertReachable(page.url?.() || input.url, allowPrivate, lookupHost);
        const after = stopReasonOf(`${await pageText(page)} ${page.url?.() || ''}`);
        if (after) {
          finish(task, 'failed', { error: `页面出现${after}，已立即停止，需要人接手`, artifacts: { stopReason: after } });
          return;
        }
      }
      const finalText = String(await pageText(page) || '').slice(0, input.maxChars);
      finish(task, 'completed', { artifacts: { url: page.url?.() || input.url, text: finalText } });
    } catch (error) {
      if (state.cancelled) return;
      finish(task, 'failed', { error: error?.message || '浏览器执行失败' });
    } finally {
      controllers.delete(task.id);
      await state.context?.close?.().catch?.(() => {});
      await state.browser?.close?.().catch?.(() => {});
    }
  }

  return {
    id: 'interactive-browser',
    name: '可交互浏览器',
    kind: 'tool',
    available: enabled && Boolean(library),
    requiresDataset: false,
    capabilities: ['browser', 'writes', 'reads', 'human-approval'],
    validateInput: validateInteractiveInput,
    start(ticket, assignment, input) {
      if (!enabled || !library) throw statusError('可交互浏览器未启用', 503);
      if (!projectEnabled(ticket)) throw statusError('这个项目没有开启可交互浏览器', 403);
      const prior = store.get('task', assignment.id);
      if (prior) {
        // 只有人批准工单后引擎才会再次调用 start；此时从待提交步骤继续。
        if (prior.status === 'awaiting_approval') {
          prior.status = 'running';
          // 只放行当前这一步；后续提交动作还要再问一次人。
          prior.approvedStep = Number.isInteger(prior.interactiveIndex) ? prior.interactiveIndex : 0;
          prior.allowedDomains = projectDomains(ticket);
          prior.error = undefined;
          store.put('task', prior);
          void run(prior);
        }
        return prior;
      }
      const normalized = validateInteractiveInput(input?.executorInput ?? input);
      const stamp = new Date().toISOString();
      const task = { id: assignment.id, workAssignmentId: assignment.id, executorId: 'interactive-browser', goal: ticket.command, status: 'running', createdAt: stamp, updatedAt: stamp, executionStarted: true, interactiveInput: normalized, interactiveIndex: 0, allowedDomains: projectDomains(ticket), artifacts: {} };
      store.put('task', task);
      void run(task);
      return task;
    },
    get: id => id && store.get('task', id),
    stop(task) {
      if (!task) return;
      const state = controllers.get(task.id);
      if (state) { state.cancelled = true; void state.browser?.close?.().catch?.(() => {}); }
      finish(task, 'cancelled');
    },
    close() {
      for (const [id, state] of controllers) {
        state.cancelled = true;
        void state.browser?.close?.().catch?.(() => {});
        controllers.delete(id);
      }
    }
  };
}
