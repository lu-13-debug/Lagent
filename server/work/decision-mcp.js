// 决策记忆 MCP 服务：只读决策与结果反馈；不执行任何工单/工具动作，不接收提示词原文或密钥。
import { workError } from './domain.js';
import { redactSecrets } from './risk.js';

export const DECISION_MCP_ENV = 'LAGENT_MCP_DECISION';
export const DECISION_MCP_TYPES = Object.freeze(['executor', 'template', 'plan_shape', 'tool']);
export const FEEDBACK_OUTCOMES = Object.freeze(['success', 'completed', 'failed', 'partial', 'cancelled']);
const SUCCESS = new Set(['success', 'completed']);
const MAX_TASK = 2000;
const MAX_NOTE = 200;
const DEFAULT_FEEDBACK_LIMIT = 20;
const DEFAULT_FEEDBACK_WINDOW_MS = 60000;

export function decisionMcpEnabled(env = process.env) {
  return env?.[DECISION_MCP_ENV] === '1';
}

function rejectUnknown(input, allowed) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw workError('工具参数必须是对象', 400);
  const unknown = Object.keys(input).filter(key => !allowed.includes(key));
  if (unknown.length) throw workError(`不支持的参数：${unknown.slice(0, 5).join('、')}`, 400);
}

function feedbackLimitOf(env) {
  const raw = Number(env?.LAGENT_DECISION_FEEDBACK_LIMIT);
  return Number.isSafeInteger(raw) && raw > 0 ? Math.min(raw, 1000) : DEFAULT_FEEDBACK_LIMIT;
}

export function createDecisionMcp({ env = process.env, log = null, rules = null, ownerId = 'local', now = () => new Date().toISOString(), nowMs = () => Date.now() } = {}) {
  if (!rules) throw new TypeError('decision MCP 需要 decision rules');
  const hits = new Map(); // 内存限流：只用于反馈入口，不落库。
  const limit = feedbackLimitOf(env);

  function decide(input = {}) {
    rejectUnknown(input, ['type', 'task', 'projectId', 'candidates']);
    const type = input.type === undefined ? 'executor' : String(input.type).trim();
    if (!DECISION_MCP_TYPES.includes(type)) throw workError('type 必须是 executor、template、plan_shape 或 tool', 400);
    if (typeof input.task !== 'string' || !input.task.trim()) throw workError('task 必须是非空字符串', 400);
    const task = input.task.trim().slice(0, MAX_TASK);
    const projectId = typeof input.projectId === 'string' ? input.projectId.trim().slice(0, 100) : '';
    const candidates = Array.isArray(input.candidates)
      ? [...new Set(input.candidates.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim().slice(0, 80)))].slice(0, 20)
      : [];
    const result = rules.decide({ type, goal: task, projectId, candidates });
    return {
      action: result.ask || !result.action ? null : result.action,
      confidence: Number.isFinite(Number(result.confidence)) ? Number(result.confidence) : 0,
      evidence: Array.isArray(result.evidence) ? result.evidence.filter(item => typeof item === 'string').slice(0, 20) : [],
      ask: result.ask !== false
    };
  }

  function allowFeedback() {
    const stamp = nowMs();
    const windowStart = stamp - DEFAULT_FEEDBACK_WINDOW_MS;
    const recent = (hits.get(ownerId) || []).filter(item => item > windowStart);
    if (recent.length >= limit) {
      hits.set(ownerId, recent);
      throw Object.assign(workError(`决策反馈过于频繁，请稍后再试（每分钟最多 ${limit} 次）`, 429), { code: 'DECISION_FEEDBACK_RATE_LIMIT' });
    }
    recent.push(stamp);
    hits.set(ownerId, recent);
    return stamp;
  }

  function feedback(input = {}, context = {}) {
    rejectUnknown(input, ['decisionId', 'outcome', 'note']);
    if (!rules.enabled) throw Object.assign(workError('决策记忆未开启（LAGENT_DECISION_LOG=1）', 503), { code: 'DECISION_DISABLED' });
    const decisionId = typeof input.decisionId === 'string' ? input.decisionId.trim() : '';
    if (!decisionId) throw workError('decisionId 必须是非空字符串', 400);
    const outcome = typeof input.outcome === 'string' ? input.outcome.trim().toLowerCase() : '';
    if (!FEEDBACK_OUTCOMES.includes(outcome)) throw workError(`outcome 必须是 ${FEEDBACK_OUTCOMES.join('、')} 之一`, 400);
    if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') throw workError('note 必须是字符串', 400);
    const rawNote = typeof input.note === 'string' ? input.note.replace(/[\r\n]+/g, ' ').trim() : '';
    if (rawNote.length > MAX_NOTE * 4) throw workError(`note 最长 ${MAX_NOTE} 个字符`, 400);
    const note = redactSecrets(rawNote).slice(0, MAX_NOTE);
    const event = log?.get ? log.get(decisionId) : null;
    if (!event) throw Object.assign(workError('决策事件不存在', 404), { code: 'DECISION_NOT_FOUND' });
    if (event.ownerId !== ownerId) throw Object.assign(workError('无权反馈其他账号的决策', 403), { code: 'DECISION_FORBIDDEN' });
    if (context.projectId && event.projectId !== context.projectId) throw Object.assign(workError('该 MCP 令牌只能访问绑定的项目', 403), { code: 'DECISION_FORBIDDEN' });
    const stamp = allowFeedback();

    log.update(event.id, { outcome, feedbackAt: now(), feedbackNote: note });
    let confidence = null;
    let adjusted = false;
    let ruleId = typeof event.ruleId === 'string' && event.ruleId ? event.ruleId : null;
    if (ruleId) {
      const rule = rules.get ? rules.get(ruleId) : null;
      if (rule && rule.ownerId === ownerId) {
        const delta = SUCCESS.has(outcome) ? 0.05 : -0.1;
        const next = rules.adjustConfidence(ruleId, { delta, floor: 0.1 });
        confidence = typeof next?.confidence === 'number' ? next.confidence : null;
        adjusted = Boolean(next);
      } else {
        ruleId = null;
      }
    }
    return { decisionId: event.id, outcome, ruleId, adjusted, confidence, note, feedbackAt: stamp };
  }

  return { ownerId, decide, feedback, feedbackLimit: limit, rulesEnabled: Boolean(rules.enabled) };
}
