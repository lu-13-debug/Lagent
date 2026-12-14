// 路由卡的纯展示逻辑：置信度分档、标题、候选解释与改选原因。UI 只负责渲染。
import type { WorkAgent, WorkRouting, WorkTaskAnalysis } from './superagent';

export type RoutingTier = 'auto' | 'card' | 'ask';

export const OVERRIDE_REASONS = ['太慢', '工具不对', '权限不够', '质量不行', '就是想用这个'] as const;

const DOMAIN_LABEL: Record<string, string> = { code: '代码', office: '办公', mixed: '混合', research: '调研' };
const DELIVERABLE_LABEL: Record<string, string> = { patch: '代码改动', docx: '文档', pptx: '演示文稿', xlsx: '表格', pdf: 'PDF', web: '网页', message: '消息草稿', plan: '方案' };
const RISK_LABEL: Record<string, string> = { 'read-only': '只读', 'write-local': '本地写入', 'external-send': '对外发送', destructive: '破坏性操作' };

export function routingTier(confidence: number): RoutingTier {
  if (!Number.isFinite(confidence)) return 'ask';
  if (confidence >= 0.75) return 'auto';
  if (confidence >= 0.55) return 'card';
  return 'ask';
}

export function routingHeadline(routing: WorkRouting | null | undefined, analysis: WorkTaskAnalysis | null | undefined, nameOf: (id: string) => string): string {
  if (!routing) return '正在判断该交给谁';
  if (routing.waitingNode) return '等这台电脑上线后继续';
  if (!routing.chosenExecutor) return routing.ask || '没有可用执行器';
  const who = nameOf(routing.chosenExecutor) || routing.chosenExecutor;
  const domain = DOMAIN_LABEL[String(analysis?.domain || '')] || '';
  return domain ? `${who} · ${domain}` : who;
}

export function routingMeta(analysis: WorkTaskAnalysis | null | undefined): string {
  const deliverable = DELIVERABLE_LABEL[String(analysis?.deliverable || '')] || '';
  const risk = RISK_LABEL[String(analysis?.risk || '')] || '';
  return [deliverable, risk].filter(Boolean).join(' · ') || '按当前任务推断';
}

export function candidateRows(routing: WorkRouting | null | undefined, agents: Array<Pick<WorkAgent, 'id' | 'name'> & { status?: string }>): Array<{ id: string; name: string; score: number; health: string }> {
  const rows = Array.isArray(routing?.candidates) ? routing!.candidates : [];
  return rows.map(row => {
    const agent = agents.find(item => item.id === row.executorId);
    return { id: row.executorId, name: agent?.name || row.executorId, score: Math.round(row.score * 100), health: agent?.status || 'unknown' };
  });
}

export function overrideReasons(): string[] {
  return [...OVERRIDE_REASONS];
}

export function requiresOverrideConfirm(routing: WorkRouting | null | undefined): boolean {
  return Boolean(routing && (routing.requiresApproval || routing.waitingNode));
}
