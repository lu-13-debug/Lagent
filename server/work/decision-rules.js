// 决策规则：默认随 LAGENT_DECISION_LOG 开关；只存储结构化匹配条件，不记录提示词原文、文件内容或密钥。
import { randomUUID } from 'node:crypto';
import { redactSecrets } from './risk.js';
import { taskSignature, sanitizeSignature, signatureSimilarity } from './task-signature.js';

const TYPES = new Set(['executor', 'template', 'plan_shape', 'tool']);
const STATUSES = new Set(['candidate', 'confirmed', 'retired']);
const DEFAULT_SIMILARITY = 0.6;
const nowOf = now => (typeof now === 'function' ? now() : new Date().toISOString());
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const projectOf = value => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 100) : null);
const clamp01 = value => Math.max(0, Math.min(1, Number.isFinite(Number(value)) ? Number(value) : 0.5));
const matchKey = match => JSON.stringify(sanitizeSignature(match || {}));

function describeMatch(match = {}) {
  const sig = sanitizeSignature(match);
  const parts = [];
  if (sig.verbs.length) parts.push(sig.verbs.join('/'));
  if (sig.scopes.length) parts.push(sig.scopes.join('、'));
  if (!parts.length) parts.push(sig.category);
  return parts.join(' · ');
}

function activeRule(rule, projectId) {
  if (!rule || rule.status !== 'confirmed') return false;
  if (rule.expiresAt && Date.parse(rule.expiresAt) < Date.now()) return false;
  return !rule.projectId || rule.projectId === projectId;
}

export function createDecisionRules({ store, env = process.env, ownerId = 'local', now, enabled } = {}) {
  if (!store) throw new TypeError('decision rules 需要 store');
  const on = enabled !== undefined ? enabled === true : env?.LAGENT_DECISION_LOG === '1';

  function rowsOfOwner() {
    return store.list('decision-rule').filter(row => row.ownerId === ownerId);
  }

  function get(id) {
    if (!on) return null;
    const row = store.list('decision-rule').find(item => item.id === id);
    return row && row.ownerId === ownerId ? row : null;
  }

  function list({ projectId = null, type = null, status = null, includeGlobal = true, limit = 100 } = {}) {
    if (!on) return [];
    const max = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 100;
    return rowsOfOwner()
      .filter(row => !projectId || (includeGlobal ? (!row.projectId || row.projectId === projectId) : row.projectId === projectId))
      .filter(row => !type || row.type === type)
      .filter(row => !status || row.status === status)
      .sort((left, right) => String(right.updatedAt || right.createdAt).localeCompare(String(left.updatedAt || left.createdAt)))
      .slice(0, max);
  }

  function create(input = {}) {
    if (!on) throw fail('决策记忆未开启，无法创建规则', 503);
    const type = typeof input.type === 'string' ? input.type.trim() : 'executor';
    if (!TYPES.has(type)) throw fail(`规则类型无效：${type || '空'}`);
    const projectId = projectOf(input.projectId);
    let match = null;
    if (input.match && typeof input.match === 'object' && !Array.isArray(input.match)) match = sanitizeSignature(input.match);
    else if (typeof input.goal === 'string' && input.goal.trim()) match = taskSignature(input.goal, { projectId: projectId || '' });
    if (!match) throw fail('规则缺少可匹配的任务条件');
    const action = typeof input.action === 'string' ? redactSecrets(input.action).trim().slice(0, 100) : '';
    if (!action) throw fail('规则缺少 action');
    if (type === 'executor' && !/^[A-Za-z0-9._:-]{1,80}$/.test(action)) throw fail('执行器 id 无效');
    const explicit = input.status === 'confirmed' || input.confirmed === true;
    const status = explicit ? 'confirmed' : 'candidate';
    const support = Math.max(1, Math.min(1000, Number.isFinite(Number(input.support)) ? Math.floor(Number(input.support)) : 1));
    const confidence = clamp01(input.confidence ?? (explicit ? 0.9 : 0.5));
    const provenance = Array.isArray(input.provenance) ? [...new Set(input.provenance.filter(item => typeof item === 'string' && item).map(item => item.slice(0, 100)))].slice(0, 20) : [];
    const key = matchKey(match);
    const existing = rowsOfOwner().find(row => row.type === type && (row.projectId || null) === projectId && row.action === action && matchKey(row.match) === key);
    const stamp = nowOf(now);
    if (existing) {
      const oldProv = Array.isArray(existing.provenance) ? existing.provenance : [];
      const fresh = provenance.filter(id => !oldProv.includes(id));
      const promote = explicit && existing.status !== 'retired';
      if (!fresh.length && !promote) return existing;
      const next = {
        ...existing,
        support: fresh.length ? Math.min(1000, (existing.support || 0) + support) : existing.support,
        confidence: Math.max(existing.confidence || 0, confidence),
        provenance: [...oldProv, ...fresh].slice(0, 20),
        status: promote ? 'confirmed' : existing.status,
        updatedAt: stamp
      };
      if (typeof input.source === 'string' && input.source) next.source = input.source.slice(0, 30);
      store.put('decision-rule', next);
      return next;
    }
    const row = {
      id: randomUUID(),
      ownerId,
      projectId,
      type,
      match,
      action,
      confidence,
      support,
      status,
      provenance,
      lastAppliedAt: null,
      createdAt: stamp,
      updatedAt: stamp,
      ...(typeof input.source === 'string' && input.source ? { source: input.source.slice(0, 30) } : {})
    };
    store.put('decision-rule', row);
    return row;
  }

  function transition(id, status) {
    if (!on) throw fail('决策记忆未开启，无法修改规则', 503);
    const raw = store.list('decision-rule').find(row => row.id === id);
    if (!raw) throw fail('规则不存在', 404);
    if (raw.ownerId !== ownerId) throw fail('无权修改其他账号的规则', 403);
    const next = { ...raw, status, updatedAt: nowOf(now) };
    store.put('decision-rule', next);
    return next;
  }

  function confirm(id) { return transition(id, 'confirmed'); }
  function retire(id) { return transition(id, 'retired'); }

  // 撤销自动应用时降低规则置信度：只改数值并保留 provenance/支持数，不删除历史。
  function adjustConfidence(id, { delta = -0.15, floor = 0.1 } = {}) {
    if (!on) throw fail('决策记忆未开启，无法调整规则', 503);
    const raw = store.list('decision-rule').find(row => row.id === id);
    if (!raw) throw fail('规则不存在', 404);
    if (raw.ownerId !== ownerId) throw fail('无权修改其他账号的规则', 403);
    const change = Number.isFinite(Number(delta)) ? Number(delta) : -0.15;
    const minimum = clamp01(floor);
    const next = {
      ...raw,
      confidence: Math.max(minimum, clamp01((Number.isFinite(raw.confidence) ? raw.confidence : 0.5) + change)),
      updatedAt: nowOf(now)
    };
    store.put('decision-rule', next);
    return next;
  }

  function matchedRules({ goal = '', signature = null, projectId = '', type = 'executor', limit = 50 } = {}) {
    if (!on) return [];
    const sig = signature || taskSignature(goal, { projectId: projectId || '' });
    return rowsOfOwner()
      .filter(row => row.type === type && activeRule(row, projectId))
      .map(row => ({ rule: row, similarity: signatureSimilarity(sig, row.match) }))
      .filter(item => item.similarity >= 0.55)
      .sort((left, right) => right.similarity - left.similarity || (right.rule.confidence || 0) - (left.rule.confidence || 0) || String(right.rule.updatedAt || '').localeCompare(String(left.rule.updatedAt || '')))
      .slice(0, limit);
  }

  function preferencesFor(input = {}) {
    return matchedRules(input).slice(0, 5).map(({ rule }) => `当 ${describeMatch(rule.match)} 时，优先 ${rule.action}（置信度 ${Math.round((rule.confidence || 0) * 100)}% / 依据 ${Math.max(1, (rule.provenance || []).length || rule.support || 1)} 条）`);
  }

  function preferredExecutors(input = {}) {
    const available = Array.isArray(input.available) ? input.available : [];
    const actions = matchedRules({ ...input, type: 'executor' }).map(item => item.rule.action);
    if (!available.length) return [...new Set(actions)];
    return [...new Set(actions)].filter(id => available.includes(id));
  }

  function correctionOf(event) {
    if (!event || event.ownerId !== ownerId) return null;
    if (event.kind === 'routing' && typeof event.overriddenTo === 'string' && event.overriddenTo) {
      return { type: 'executor', action: event.overriddenTo, from: event.chosenExecutor || null };
    }
    if (event.kind === 'plan' && event.diff && Array.isArray(event.diff.executorChanges)) {
      const change = event.diff.executorChanges.find(item => typeof item?.to === 'string' && item.to);
      if (change) return { type: 'executor', action: change.to, from: change.from || null };
    }
    return null;
  }

  // 从重复修正中归纳候选规则；只生成 candidate，不自动确认、不直接注入执行。
  function induce(events = [], { threshold = DEFAULT_SIMILARITY, minSupport = 3, limit = 2 } = {}) {
    if (!on) return [];
    const items = [];
    for (const event of Array.isArray(events) ? events : []) {
      const correction = correctionOf(event);
      if (!correction) continue;
      const signature = event.signature && typeof event.signature === 'object'
        ? sanitizeSignature(event.signature)
        : taskSignature(event.taskLabel || '', { projectId: event.projectId || '' });
      items.push({ event, ...correction, signature, projectId: event.projectId || null, key: `${event.projectId || ''}\u0000${correction.type}` });
    }
    const clusters = [];
    for (const item of items) {
      const cluster = clusters.find(group => group.key === item.key && signatureSimilarity(group.seed, item.signature) >= threshold);
      if (cluster) cluster.items.push(item);
      else clusters.push({ key: item.key, seed: item.signature, items: [item] });
    }
    const changed = [];
    for (const cluster of clusters) {
      if (changed.length >= limit) break;
      if (cluster.items.length < minSupport) continue;
      const counts = new Map();
      for (const item of cluster.items) counts.set(item.action, (counts.get(item.action) || 0) + 1);
      const ranked = [...counts.entries()].sort((left, right) => right[1] - left[1]);
      const dominant = ranked[0];
      if (!dominant || dominant[1] / cluster.items.length < 2 / 3) continue;
      if (ranked.length > 1 && ranked[1][1] >= dominant[1]) continue;
      const chosen = cluster.items.filter(item => item.action === dominant[0]);
      const provenance = chosen.map(item => item.event.id).filter(Boolean);
      const match = chosen[0].signature;
      const existing = rowsOfOwner().find(row => row.type === chosen[0].type && (row.projectId || null) === (chosen[0].projectId || null) && row.action === dominant[0] && matchKey(row.match) === matchKey(match));
      const oldProv = new Set(existing?.provenance || []);
      if (existing && provenance.every(id => oldProv.has(id))) continue;
      const freshSupport = Math.max(1, chosen.filter(item => !oldProv.has(item.event.id)).length);
      const rule = create({
        type: chosen[0].type,
        projectId: chosen[0].projectId || undefined,
        match,
        action: dominant[0],
        confidence: Math.round((dominant[1] / cluster.items.length) * 100) / 100,
        support: freshSupport,
        provenance,
        source: 'induced',
        status: 'candidate'
      });
      changed.push(rule);
    }
    return changed;
  }

  function decide({ type = 'executor', goal = '', signature = null, projectId = '', candidates = [], rules: provided = null } = {}) {
    const sig = signature || taskSignature(goal, { projectId: projectId || '' });
    const source = Array.isArray(provided)
      ? provided.filter(rule => rule.type === type && activeRule(rule, projectId))
      : matchedRules({ type, goal, signature: sig, projectId }).map(item => item.rule);
    return decideFromRules({ signature: sig, projectId, candidates, rules: source });
  }

  return { enabled: on, ownerId, create, get, list, confirm, retire, adjustConfidence, preferencesFor, preferredExecutors, matchedRules, induce, decide };
}

export function decideFromRules({ signature, projectId = '', candidates = [], rules = [] } = {}) {
  const scored = (Array.isArray(rules) ? rules : [])
    .filter(rule => rule && (rule.status || 'confirmed') === 'confirmed' && (!rule.projectId || rule.projectId === projectId))
    .map(rule => ({ rule, similarity: signatureSimilarity(signature, rule.match) }))
    .filter(item => item.similarity >= 0.55)
    .sort((left, right) => right.similarity - left.similarity || (right.rule.confidence || 0) - (left.rule.confidence || 0));
  if (!scored.length) return { action: null, confidence: 0, evidence: [], ask: true };
  const top = scored[0];
  const evidence = Array.isArray(top.rule.provenance) ? top.rule.provenance : [];
  if (top.similarity < DEFAULT_SIMILARITY || (top.rule.confidence || 0) < 0.6) return { action: null, confidence: 0, evidence, ask: true };
  if (Array.isArray(candidates) && candidates.length && !candidates.includes(top.rule.action)) return { action: null, confidence: 0, evidence, ask: true };
  return {
    action: top.rule.action,
    confidence: Math.round(top.similarity * (top.rule.confidence || 0) * 1000) / 1000,
    evidence,
    ruleId: top.rule.id,
    ask: false
  };
}

export function evaluateShadow(events = [], { rules = [], projectId = null } = {}) {
  const list = Array.isArray(events) ? events : [];
  const empty = () => ({ samples: 0, top1: 0, top1Rate: null, ask: 0, askRate: null, byType: {} });
  if (!list.length) return empty();
  const byType = {};
  let samples = 0;
  let top1 = 0;
  let ask = 0;
  for (const event of list) {
    let truth = null;
    const type = 'executor';
    let candidates = Array.isArray(event.candidates) ? event.candidates.filter(item => typeof item === 'string') : [];
    if (event.kind === 'plan') {
      const finalStep = Array.isArray(event.final) ? event.final[0] : null;
      truth = typeof finalStep?.executorId === 'string' && finalStep.executorId ? finalStep.executorId : null;
      const suggested = Array.isArray(event.suggested) ? event.suggested.map(step => step?.executorId).filter(Boolean) : [];
      candidates = [...new Set([...candidates, ...suggested, event.suggestedExecutor].filter(Boolean))];
    } else if (event.kind === 'routing') {
      truth = event.overriddenTo || event.chosenExecutor || event.suggestedExecutor || null;
      candidates = [...new Set([...candidates, event.chosenExecutor, event.overriddenTo].filter(Boolean))];
    }
    if (!truth) continue;
    if (!candidates.includes(truth)) candidates.push(truth);
    if (projectId && event.projectId !== projectId) continue;
    const signature = event.signature && typeof event.signature === 'object' ? event.signature : taskSignature(event.taskLabel || '', { projectId: event.projectId || '' });
    // 隐藏 final：只把任务签名、项目与候选集合交给 decideFromRules，不读取 final 参与预测。
    const predicted = decideFromRules({ signature, projectId: event.projectId || '', candidates, rules });
    const bucket = byType[type] || (byType[type] = { samples: 0, top1: 0, ask: 0 });
    samples += 1;
    bucket.samples += 1;
    if (predicted.ask) { ask += 1; bucket.ask += 1; }
    if (!predicted.ask && predicted.action === truth) { top1 += 1; bucket.top1 += 1; }
  }
  if (!samples) return empty();
  for (const bucket of Object.values(byType)) {
    bucket.top1Rate = Math.round((bucket.top1 / bucket.samples) * 1000) / 1000;
    bucket.askRate = Math.round((bucket.ask / bucket.samples) * 1000) / 1000;
  }
  return {
    samples,
    top1,
    top1Rate: Math.round((top1 / samples) * 1000) / 1000,
    ask,
    askRate: Math.round((ask / samples) * 1000) / 1000,
    byType
  };
}
