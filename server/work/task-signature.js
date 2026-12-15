// 任务指纹：纯本地计算，把任务描述归一成可比较的结构化签名，不调用模型也不依赖项目路径。
import { analyzeTask } from './task-analyzer.js';
import { tokenizeToolText } from './tool-ranking.js';
import { redactSecrets } from './risk.js';

const VERB_RULES = [
  ['fix', /(修复|修 bug|修bug|改 bug|改bug|排错|排查|报错|崩溃|异常|测试不过|fix)/i],
  ['build', /(实现|开发|新增|添加|创建|搭建|做一|写一|build|implement)/i],
  ['write', /(撰写|起草|写文档|写说明|文档|说明|readme|报告|总结|write)/i],
  ['verify', /(测试|单测|验证|验收|检查|回归|test|verify)/i],
  ['analyze', /(分析|调研|对比|选型|评估|研究|analy)/i],
  ['refactor', /(重构|优化|整理|调整|refactor)/i],
  ['release', /(发布|上线|部署|打包|release|deploy)/i],
  ['operate', /(抓取|爬取|批量|自动化|定时|运行|执行|脚本)/i]
];

const listOf = (value, max = 12) => (Array.isArray(value) ? [...new Set(value.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim().slice(0, 80)))].sort().slice(0, max) : []);

function verbsOf(text) {
  const verbs = VERB_RULES.filter(([, pattern]) => pattern.test(text)).map(([id]) => id);
  if (!verbs.length) verbs.push(...tokenizeToolText(text).slice(0, 4));
  return [...new Set(verbs)].slice(0, 8);
}

function sizeOf(text) {
  const length = String(text || '').trim().length;
  if (length < 60) return 'small';
  if (length < 180) return 'medium';
  return 'large';
}

export function sanitizeSignature(value = {}) {
  const signature = {
    category: typeof value?.category === 'string' ? value.category.slice(0, 40) : 'general',
    verbs: listOf(value?.verbs, 8),
    scopes: listOf(value?.scopes, 8),
    needs: listOf(value?.needs, 12),
    projectId: typeof value?.projectId === 'string' ? value.projectId.slice(0, 100) : '',
    risk: typeof value?.risk === 'string' ? value.risk.slice(0, 20) : 'read-only',
    size: ['small', 'medium', 'large'].includes(value?.size) ? value.size : 'small',
    templateId: typeof value?.templateId === 'string' && value.templateId ? value.templateId.slice(0, 60) : null
  };
  return signature;
}

export function taskSignature(task, { projectId = '', templateId = null, executors = ['claude-code'] } = {}) {
  const raw = typeof task === 'string' ? task : (task?.goal || task?.text || '');
  const effectiveProject = typeof task === 'object' && task?.projectId ? task.projectId : projectId;
  const safeGoal = redactSecrets(String(raw || '')).replace(/\s+/g, ' ').trim().slice(0, 1200);
  const analysis = analyzeTask({ goal: safeGoal.slice(0, 400), executors: Array.isArray(executors) && executors.length ? executors : ['claude-code'] });
  const scopes = analysis.steps.flatMap(step => Array.isArray(step.scope) ? step.scope : []);
  return sanitizeSignature({
    category: analysis.category,
    verbs: verbsOf(safeGoal.toLowerCase()),
    scopes,
    needs: [...(analysis.requiredCapabilities || []), ...(analysis.needs || []).map(item => item.id)],
    projectId: effectiveProject || '',
    risk: analysis.risk,
    size: sizeOf(safeGoal),
    templateId: typeof templateId === 'string' && templateId ? templateId : (typeof task === 'object' ? task?.templateId || null : null)
  });
}

function jaccard(left = [], right = []) {
  const a = new Set(left);
  const b = new Set(right);
  if (!a.size && !b.size) return 1;
  const union = new Set([...a, ...b]);
  let common = 0;
  for (const item of a) if (b.has(item)) common += 1;
  return union.size ? common / union.size : 0;
}

// 0..1：类别与动词权重最高，范围/能力/风险/规模辅助；项目不属于语义相似度，由规则作用域单独约束。
export function signatureSimilarity(left, right) {
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return 0;
  const a = sanitizeSignature(left);
  const b = sanitizeSignature(right);
  let score = 0;
  if (a.category === b.category) score += 0.35;
  score += jaccard(a.verbs, b.verbs) * 0.25;
  score += jaccard(a.scopes, b.scopes) * 0.15;
  score += jaccard(a.needs, b.needs) * 0.15;
  if (a.risk === b.risk) score += 0.05;
  if (a.size === b.size) score += 0.05;
  if (a.templateId && a.templateId === b.templateId) score += 0.05;
  return Math.max(0, Math.min(1, Math.round(score * 1000) / 1000));
}
