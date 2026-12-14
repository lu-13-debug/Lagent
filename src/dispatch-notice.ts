// 派活提示：只有在真的分给协作方时才说「分发给 N 个 Agent」，降级或自动组队不能报假数。
export interface DispatchNoticeInput {
  mode: 'auto' | 'multi' | string;
  autoTeam?: boolean;
  collaborators: string[];
  notice?: string;
}

export function dispatchNotice({ mode, autoTeam = true, collaborators, notice = '' }: DispatchNoticeInput): string {
  if (notice) return notice;
  if (mode !== 'multi') return 'Lagent 正在处理。';
  if (!collaborators.length) return autoTeam ? 'Lagent 正在自动组队并分派。' : 'Lagent 正在处理。';
  return `Lagent 已把任务拆成多路并分发给 ${collaborators.length} 个 Agent。`;
}
