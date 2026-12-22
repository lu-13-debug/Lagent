// 手机 5 tab 路由与深链映射；URL 读写集中在这里，便于单测与 Android 返回栈复用。
export type MobileTab = 'home' | 'needs' | 'runs' | 'sessions' | 'me';
export type MePage = '' | 'account' | 'appearance' | 'notifications' | 'agents' | 'capabilities' | 'projects' | 'offline' | 'update' | 'signout';
export type RunsSection = 'tasks' | 'routines';

export type MobileRoute = {
  tab: MobileTab;
  mePage: MePage;
  projectId: string;
  runsSection: RunsSection;
  conversationId: string;
  ticketId: string;
  planId: string;
  historyOpen: boolean;
};

const ME_PAGES = new Set<MePage>(['account', 'appearance', 'notifications', 'agents', 'capabilities', 'projects', 'offline', 'update', 'signout']);

export function parseMobileRoute(params: URLSearchParams): MobileRoute {
  const rawTab = (params.get('tab') || '').toLowerCase();
  let tab: MobileTab = 'home';
  let mePage: MePage = '';
  if (rawTab === 'runs' || rawTab === 'tickets') tab = 'runs';
  else if (rawTab === 'sessions') tab = 'sessions';
  else if (rawTab === 'me' || rawTab === 'settings') tab = 'me';
  else if (rawTab === 'needs' || rawTab === 'inbox') tab = 'needs';
  else if (rawTab === 'agents') { tab = 'me'; mePage = 'agents'; }
  if (tab === 'me' && !mePage) {
    const page = (params.get('page') || '') as MePage;
    if (ME_PAGES.has(page)) mePage = page;
  }
  if (params.get('focus') === 'needs') tab = 'needs';
  const section = params.get('section') === 'routines' && tab === 'runs' ? 'routines' : 'tasks';
  const projectId = tab === 'me' && mePage === 'projects' ? (params.get('project') || '').slice(0, 120) : '';
  return {
    tab,
    mePage,
    projectId,
    runsSection: section,
    conversationId: params.get('conversation') || '',
    ticketId: params.get('ticket') || '',
    planId: (params.get('plan') || '').slice(0, 120),
    historyOpen: tab === 'home' && params.get('history') === '1'
  };
}

export function mobileRouteParams(route: MobileRoute): URLSearchParams {
  const params = new URLSearchParams();
  if (route.tab !== 'home') params.set('tab', route.tab);
  if (route.tab === 'me' && route.mePage) params.set('page', route.mePage);
  if (route.tab === 'me' && route.mePage === 'projects' && route.projectId) params.set('project', route.projectId);
  if (route.tab === 'runs' && route.runsSection === 'routines') params.set('section', 'routines');
  if (route.tab === 'home' && route.conversationId && !route.historyOpen) params.set('conversation', route.conversationId);
  if (route.tab === 'home' && route.historyOpen) params.set('history', '1');
  if (route.ticketId) params.set('ticket', route.ticketId);
  if (route.planId) params.set('plan', route.planId);
  return params;
}

const MANAGED_KEYS = ['tab', 'page', 'project', 'section', 'conversation', 'history', 'ticket', 'plan', 'focus'];

export function syncMobileUrl(href: string, route: MobileRoute): string {
  const url = new URL(href);
  for (const key of MANAGED_KEYS) url.searchParams.delete(key);
  for (const [key, value] of mobileRouteParams(route)) url.searchParams.set(key, value);
  url.searchParams.delete('mobile');
  return url.toString();
}

export function tabForActiveNav(route: MobileRoute): MobileTab {
  return route.tab;
}
