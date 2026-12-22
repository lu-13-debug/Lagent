export interface DeepLink { type: 'thread' | 'inbox'; id?: string }
export type TraySummaryStatus = 'running' | 'awaiting_approval' | 'completed' | 'failed';
export interface TraySummary { id: string; title: string; status: TraySummaryStatus; }
export interface TrayTicketInput { id: string; title?: string; status: string; updatedAt?: string }
export interface TrayExternalInput { id: string; title?: string; agentName?: string; agentId?: string; status: string; updatedAt?: string }
export interface DesktopBridge {
  setTheme?: (theme: 'light' | 'dark' | 'system') => unknown;
  onSystemThemeChanged?: (callback: (dark: boolean) => void) => unknown;
  setTaskSummaries?: (summaries: TraySummary[]) => unknown;
  onNewAnalysis?: (callback: () => void) => unknown;
  setTrayState?: (state: 'login' | 'ready') => unknown;
  showWindow?: () => unknown;
  pickFolder?: () => Promise<string | null>;
  openPath?: (target: string) => Promise<{ ok?: boolean; error?: string } | undefined>;
  openTerminal?: (target: string) => Promise<{ ok?: boolean; error?: string } | undefined>;
  checkForUpdates?: () => Promise<{ ok?: boolean; error?: string } | undefined>;
  notify?: (payload: { title: string; body: string; threadId?: string }) => unknown;
  setAttentionCount?: (count: number) => unknown;
  onOpenThread?: (callback: (link: DeepLink) => void) => unknown;
  onTrayOpenSession?: (callback: (id: string) => void) => unknown;
}
declare global { interface Window { lagentDesktop?: DesktopBridge } }
// Old clients may expose only some methods. Treat the bridge as optional UI assistance.
function settle(value: unknown) { void Promise.resolve(value).catch(() => {}); }
export function setDesktopState(bridge: DesktopBridge | undefined, state: 'login' | 'ready') {
  try { if (typeof bridge?.setTrayState === 'function') settle(bridge.setTrayState(state)); } catch {}
}
export function setDesktopSummaries(bridge: DesktopBridge | undefined, summaries: TraySummary[]) {
  try { if (typeof bridge?.setTaskSummaries === 'function') settle(bridge.setTaskSummaries(summaries)); } catch {}
}
const TRAY_ACTIVE = new Set(['queued', 'pending', 'waiting', 'running', 'working', 'verifying', 'repairing']);
const TRAY_WAITING = new Set(['awaiting_approval', 'awaiting_review', 'blocked']);
const TRAY_DONE = new Set(['completed', 'partial']);
const trayTitle = (value: unknown) => String(value || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 110) || '未命名任务';
/** 把 Lagent 工单与外部 Agent 运行态整理成托盘摘要：待确认 → 运行中 → 最近完成 → 最近失败，最多 20 条。 */
export function buildTraySummaries(tickets: TrayTicketInput[] = [], externalSessions: TrayExternalInput[] = []): TraySummary[] {
  const waiting: TraySummary[] = [];
  const running: TraySummary[] = [];
  const completed: { at: string; item: TraySummary }[] = [];
  const failed: { at: string; item: TraySummary }[] = [];
  for (const ticket of tickets) {
    if (!ticket?.id) continue;
    const id = `task:${ticket.id}`;
    const title = trayTitle(ticket.title);
    if (TRAY_WAITING.has(ticket.status)) waiting.push({ id, title, status: 'awaiting_approval' });
    else if (TRAY_ACTIVE.has(ticket.status)) running.push({ id, title, status: 'running' });
    else if (TRAY_DONE.has(ticket.status)) completed.push({ at: String(ticket.updatedAt || ''), item: { id, title, status: 'completed' } });
    else if (ticket.status === 'failed') failed.push({ at: String(ticket.updatedAt || ''), item: { id, title, status: 'failed' } });
  }
  for (const session of externalSessions) {
    if (!session?.id || session.status !== 'running') continue;
    const name = session.agentName || session.agentId || 'Agent';
    running.push({ id: `external:${session.id}`, title: trayTitle(`${name} · ${session.title || '会话'}`), status: 'running' });
  }
  const recent = (rows: { at: string; item: TraySummary }[]) => rows.sort((left, right) => right.at.localeCompare(left.at)).slice(0, 3).map(row => row.item);
  return [...waiting, ...running, ...recent(completed), ...recent(failed)].slice(0, 20);
}
export function subscribeDesktopTraySession(bridge: DesktopBridge | undefined, callback: (id: string) => void): () => void {
  try {
    if (typeof bridge?.onTrayOpenSession !== 'function') return () => {};
    const unsubscribe = bridge.onTrayOpenSession(callback);
    if (typeof unsubscribe === 'function') return () => { try { settle(unsubscribe()); } catch {} };
    settle(unsubscribe);
  } catch {}
  return () => {};
}
export function showDesktopWindow(bridge: DesktopBridge | undefined) {
  try { if (typeof bridge?.showWindow === 'function') settle(bridge.showWindow()); } catch {}
}
export function subscribeDesktopNew(bridge: DesktopBridge | undefined, callback: () => void): () => void {
  try {
    if (typeof bridge?.onNewAnalysis !== 'function') return () => {};
    const unsubscribe = bridge.onNewAnalysis(callback);
    if (typeof unsubscribe === 'function') return () => { try { settle(unsubscribe()); } catch {} };
    settle(unsubscribe);
  } catch {}
  return () => {};
}
export function notifyDesktop(bridge: DesktopBridge | undefined, payload: { title: string; body: string; threadId?: string }) {
  try { if (typeof bridge?.notify === 'function') settle(bridge.notify(payload)); } catch {}
}
export function setDesktopAttention(bridge: DesktopBridge | undefined, count: number) {
  try { if (typeof bridge?.setAttentionCount === 'function') settle(bridge.setAttentionCount(count)); } catch {}
}
export function subscribeDesktopOpenThread(bridge: DesktopBridge | undefined, callback: (link: DeepLink) => void): () => void {
  try {
    if (typeof bridge?.onOpenThread !== 'function') return () => {};
    const unsubscribe = bridge.onOpenThread(callback);
    if (typeof unsubscribe === 'function') return () => { try { settle(unsubscribe()); } catch {} };
    settle(unsubscribe);
  } catch {}
  return () => {};
}
