import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Home, Inbox, ListChecks, MessageSquare, UserRound } from 'lucide-react';
import { mobileApi, MobileApiError } from './mobile-api';
import { useServerEvents } from './mobile-events';
import {
  parseMobileRoute, syncMobileUrl, type MePage as MePageId, type MobileRoute, type MobileTab, type RunsSection
} from './mobile-navigation';
import { isApprovalsUnavailable, mergeNeeds, type NeedItem, type NeedOption } from './needs-model';
import { MobileChat } from './MobileChat';
import { MobileNavDrawer } from './MobileNavDrawer';
import { NeedsPage } from './NeedsPage';
import { RunsPage } from './RunsPage';
import { ConversationHistoryPage } from './ConversationHistoryPage';
import { MePage } from './MePage';
import { MobileAgentSessions } from './MobileAgentSessions';
import { PlanDetailPage } from './MobilePlans';
import { TicketDetail } from './MobileTickets';
import { ErrorState, Loading } from './components/MobileUi';
import type {
  MobileApproval, MobileBootstrap, MobileDetail, MobileDevice, MobileEvent, MobilePlanSummary
} from './types';

const TAB_TITLES: Record<Exclude<MobileTab, 'home'>, string> = {
  needs: '需要你', runs: '运行', sessions: '会话', me: '我的'
};

const NAV_ITEMS: { tab: MobileTab; label: string; icon: React.ReactNode }[] = [
  { tab: 'home', label: '工作台', icon: <Home size={22} /> },
  { tab: 'needs', label: '需要你', icon: <Inbox size={22} /> },
  { tab: 'runs', label: '运行', icon: <ListChecks size={22} /> },
  { tab: 'sessions', label: '会话', icon: <MessageSquare size={22} /> },
  { tab: 'me', label: '我的', icon: <UserRound size={22} /> }
];

type HistoryState = { mobNav?: boolean; overlay?: string } | null;

export function MobileHome({ device, onSignOut, onExpired }: {
  device: MobileDevice;
  onSignOut: () => void;
  onExpired: (message?: string) => void;
}) {
  const token = device.deviceToken;
  const [route, setRoute] = useState<MobileRoute>(() => parseMobileRoute(new URLSearchParams(window.location.search)));
  const routeRef = useRef(route);
  routeRef.current = route;
  const expiredRef = useRef(onExpired);
  expiredRef.current = onExpired;
  const scrollRestore = useRef(0);

  const [bootstrap, setBootstrap] = useState<MobileBootstrap | null>(null);
  const bootstrapRef = useRef<MobileBootstrap | null>(null);
  const [plans, setPlans] = useState<MobilePlanSummary[] | null>(null);
  const [plansError, setPlansError] = useState('');
  const [plansAttempt, setPlansAttempt] = useState(0);
  const seenEventKeys = useRef<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [approvals, setApprovals] = useState<MobileApproval[] | null | undefined>(undefined);
  const [lastEvent, setLastEvent] = useState<MobileEvent | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawerOpenRef = useRef(false);
  drawerOpenRef.current = drawerOpen;
  const [toast, setToast] = useState<{ id: number; message: string; error: boolean } | null>(null);
  const toastTimer = useRef<number | null>(null);
  const refreshTimer = useRef<number | null>(null);
  const [acting, setActing] = useState('');
  const [detail, setDetail] = useState<MobileDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [presetAgentId, setPresetAgentId] = useState('');
  const [chatRequest, setChatRequest] = useState<{ id: number; projectId?: string } | null>(null);
  const [activeProjectId, setActiveProjectId] = useState('');
  const [chatActive, setChatActive] = useState(false);
  const [sessionDetail, setSessionDetail] = useState(false);

  const bump = useCallback(() => setRefreshKey(key => key + 1), []);
  const retryPlans = useCallback(() => { setPlansError(''); setPlansAttempt(key => key + 1); }, []);
  const showToast = useCallback((message: string, error = false) => {
    const id = Date.now();
    setToast({ id, message, error });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast(current => current && current.id === id ? null : current);
    }, 2800);
  }, []);

  const scheduleRefresh = useCallback(() => {
    if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
    refreshTimer.current = window.setTimeout(() => {
      refreshTimer.current = null;
      setRefreshKey(key => key + 1);
    }, 300);
  }, []);

  const onEvent = useCallback((event: MobileEvent | null) => {
    if (!event) return;
    setLastEvent(event);
    const payload = event.payload || {};
    const status = typeof payload.status === 'string' ? payload.status : '';
    // 跨端状态变化沿用页面 toast 提示；同一条 SSE 事件重放时不重复提醒。
    const eventKey = Number.isSafeInteger(event.seq) ? `${event.seq}:${event.type}:${event.ticketId || ''}:${status}` : '';
    if (!eventKey || !seenEventKeys.current.has(eventKey)) {
      if (eventKey) {
        seenEventKeys.current.add(eventKey);
        if (seenEventKeys.current.size > 80) {
          const oldest = seenEventKeys.current.values().next().value;
          if (oldest) seenEventKeys.current.delete(oldest);
        }
      }
      if (event.type === 'ticket' && status) {
        const ticket = bootstrapRef.current?.tickets.find(item => item.id === event.ticketId);
        const label = ticket?.title ? `「${ticket.title}」` : '工单';
        if (status === 'completed') showToast(`${label}已完成`);
        else if (status === 'failed' || status === 'blocked') showToast(`${label}执行失败`, true);
        else if (status === 'awaiting_review') showToast(`${label}等待你审批`);
      } else if (event.type === 'approval' && status === 'pending') {
        showToast('有新的待审批事项');
      }
    }
    if (event.type === 'reset' || payload.status || payload.reportId || payload.approvalId || payload.activity) scheduleRefresh();
  }, [scheduleRefresh, showToast]);

  const online = useServerEvents(token, onEvent, () => expiredRef.current());

  useEffect(() => () => {
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
  }, []);

  // 首次进入时把旧参数（?tab=agents / inbox / tickets / mobile=0）归一化成 5 tab 地址，不产生历史记录。
  useEffect(() => {
    const initial = parseMobileRoute(new URLSearchParams(window.location.search));
    routeRef.current = initial;
    setRoute(initial);
    const url = syncMobileUrl(window.location.href, initial);
    if (url !== window.location.href) window.history.replaceState(window.history.state, '', url);
  }, []);

  useEffect(() => {
    const onPop = () => {
      const next = parseMobileRoute(new URLSearchParams(window.location.search));
      routeRef.current = next;
      setRoute(next);
      setDrawerOpen(false);
      if (!next.ticketId && scrollRestore.current > 0) {
        const y = scrollRestore.current;
        scrollRestore.current = 0;
        window.requestAnimationFrame(() => window.scrollTo(0, y));
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  useEffect(() => {
    let alive = true;
    if (!bootstrapRef.current) setLoading(true);
    mobileApi.bootstrap(token)
      .then(result => {
        if (!alive) return;
        bootstrapRef.current = result;
        setBootstrap(result);
        setError('');
      })
      .catch(cause => {
        if (!alive) return;
        if (cause instanceof MobileApiError && cause.status === 401) { expiredRef.current(); return; }
        if (!bootstrapRef.current) setError((cause as Error).message || '无法连接指挥台，请检查网络后重试');
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [token, refreshKey]);

  useEffect(() => {
    let alive = true;
    mobileApi.plans(token)
      .then(result => {
        if (!alive) return;
        setPlans(Array.isArray(result.plans) ? result.plans : []);
        setPlansError('');
      })
      .catch(cause => {
        if (!alive) return;
        // 设备失效沿用既有逻辑；网络错误/5xx 只保留旧数据并给出可重试提示，不触发登出。
        if (cause instanceof MobileApiError && cause.status === 401) { expiredRef.current(); return; }
        setPlansError((cause as Error).message || '计划列表读取失败，请稍后重试');
      });
    return () => { alive = false; };
  }, [token, refreshKey, plansAttempt]);

  useEffect(() => {
    let alive = true;
    mobileApi.approvals(token, 'all')
      .then(result => { if (alive) setApprovals(result.approvals); })
      .catch(cause => {
        if (!alive) return;
        if (cause instanceof MobileApiError && cause.status === 401) { expiredRef.current(); return; }
        if (isApprovalsUnavailable(cause)) setApprovals(null);
      });
    return () => { alive = false; };
  }, [token, refreshKey]);

  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') bump(); };
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') bump(); }, 15000);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [bump]);

  useEffect(() => {
    if (route.tab !== 'sessions') setSessionDetail(false);
  }, [route.tab]);

  useEffect(() => {
    const ticketId = route.ticketId;
    if (!ticketId) {
      setDetail(null); setDetailError(''); setDetailLoading(false);
      return;
    }
    let alive = true;
    setDetail(previous => previous && previous.ticket.id === ticketId ? previous : null);
    setDetailLoading(true); setDetailError('');
    mobileApi.ticket(token, ticketId)
      .then(result => { if (alive) { setDetail(result); setDetailError(''); } })
      .catch(cause => {
        if (!alive) return;
        if (cause instanceof MobileApiError && cause.status === 401) { expiredRef.current(); return; }
        if (cause instanceof MobileApiError && cause.status === 404) setDetailError('任务不存在或已删除');
        else setDetailError((cause as Error).message || '读取任务详情失败，请重试');
      })
      .finally(() => { if (alive) setDetailLoading(false); });
    return () => { alive = false; };
  }, [route.ticketId, token, refreshKey]);

  const approvalList = approvals === undefined ? (bootstrap?.approvals ?? null) : approvals;
  const merged = useMemo(() => mergeNeeds(approvalList, bootstrap?.attention || []), [approvalList, bootstrap?.attention]);

  const navigate = useCallback((next: MobileRoute, mode: 'push' | 'replace' = 'push') => {
    routeRef.current = next;
    const url = syncMobileUrl(window.location.href, next);
    const overlay = Boolean((window.history.state as HistoryState)?.overlay);
    if (mode === 'replace' || overlay) window.history.replaceState({ mobNav: true }, '', url);
    else window.history.pushState({ mobNav: true }, '', url);
    setDrawerOpen(false);
    setSessionDetail(false);
    setRoute(next);
    window.requestAnimationFrame(() => window.scrollTo(0, 0));
  }, []);

  const openDrawer = useCallback(() => {
    if (drawerOpenRef.current) return;
    window.history.pushState({ ...(window.history.state || {}), overlay: 'drawer' }, '', window.location.href);
    setDrawerOpen(true);
  }, []);

  const closeDrawer = useCallback(() => {
    if ((window.history.state as HistoryState)?.overlay === 'drawer') { window.history.back(); return; }
    setDrawerOpen(false);
  }, []);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      closeDrawer();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen, closeDrawer]);

  const openTicket = useCallback((id: string) => {
    if (!id) return;
    scrollRestore.current = window.scrollY;
    navigate({ ...routeRef.current, ticketId: id, planId: '' }, 'push');
  }, [navigate]);

  const openPlan = useCallback((id: string) => {
    if (!id) return;
    scrollRestore.current = window.scrollY;
    navigate({ ...routeRef.current, ticketId: '', planId: id }, 'push');
  }, [navigate]);

  const leaveDetail = useCallback(() => {
    const prev = routeRef.current;
    if ((window.history.state as HistoryState)?.mobNav) { window.history.back(); return; }
    navigate({ ...prev, ticketId: '' }, 'replace');
  }, [navigate]);

  const leavePlan = useCallback(() => {
    const prev = routeRef.current;
    if ((window.history.state as HistoryState)?.mobNav) { window.history.back(); return; }
    navigate({ ...prev, planId: '' }, 'replace');
  }, [navigate]);

  const refreshDetail = useCallback(async (ticketId: string) => {
    try {
      const fresh = await mobileApi.ticket(token, ticketId);
      if (routeRef.current.ticketId === ticketId) setDetail(fresh);
    } catch { /* 详情由后续刷新补齐。 */ }
  }, [token]);

  const submitTicketAction = useCallback(async (
    ticketId: string, action: string, input: Record<string, unknown> | undefined, actingKey: string, message: string
  ) => {
    setActing(actingKey);
    try {
      await mobileApi.action(token, ticketId, { action, ...(input ? { input } : {}) });
      showToast(message);
      bump();
      await refreshDetail(ticketId);
    } catch (cause) {
      if (cause instanceof MobileApiError && cause.status === 401) { expiredRef.current(); return; }
      showToast((cause as Error).message || '操作未提交，请稍后重试', true);
    } finally {
      setActing('');
    }
  }, [token, bump, showToast, refreshDetail]);

  const act = useCallback((ticketId: string, action: string, input?: Record<string, unknown>) =>
    submitTicketAction(ticketId, action, input, `ticket:${ticketId}:${action}`, '操作已提交'), [submitTicketAction]);

  const handoff = useCallback(async (ticketId: string, executorId: string, text?: string) => {
    setActing(`handoff:${ticketId}`);
    try {
      const result = await mobileApi.action(token, ticketId, {
        action: 'handoff', input: { executorId, ...(text ? { text } : {}) }
      });
      showToast('已交给下一个 Agent');
      bump();
      const nextId = result.ticket?.id;
      if (nextId && nextId !== ticketId) {
        scrollRestore.current = window.scrollY;
        navigate({ ...routeRef.current, ticketId: nextId, planId: '' }, 'push');
      } else {
        await refreshDetail(ticketId);
      }
    } catch (cause) {
      if (cause instanceof MobileApiError && cause.status === 401) { expiredRef.current(); return; }
      showToast((cause as Error).message || '交接未提交，请稍后重试', true);
    } finally {
      setActing('');
    }
  }, [token, bump, showToast, refreshDetail, navigate]);

  const resolveNeed = useCallback(async (need: NeedItem, option: NeedOption) => {
    const key = `need:${need.key}:${option.action}`;
    setActing(key);
    try {
      if (need.source === 'approval' && need.approvalId) {
        const result = await mobileApi.approvalDecision(token, need.approvalId, option.action);
        setApprovals(previous => Array.isArray(previous)
          ? previous.map(item => item.id === need.approvalId
            ? {
              ...item,
              ...(result.approval || {}),
              status: result.approval?.status || 'resolved',
              decision: result.approval?.decision || (option.action as MobileApproval['decision'])
            }
            : item)
          : previous);
        showToast(`已提交：${option.label}`);
        bump();
      } else if (need.ticketId) {
        await mobileApi.action(token, need.ticketId, { action: option.action || 'approve' });
        showToast(`已提交：${option.label}`);
        bump();
        await refreshDetail(need.ticketId);
      }
    } catch (cause) {
      if (cause instanceof MobileApiError && cause.status === 401) { expiredRef.current(); return; }
      showToast((cause as Error).message || '提交失败，请稍后重试', true);
      bump();
    } finally {
      setActing('');
    }
  }, [token, bump, showToast, refreshDetail]);

  const handleConversationChange = useCallback((id: string) => {
    const prev = routeRef.current;
    if (prev.tab !== 'home' || prev.historyOpen || prev.ticketId || prev.conversationId === id) return;
    const next = { ...prev, conversationId: id };
    routeRef.current = next;
    window.history.replaceState(window.history.state, '', syncMobileUrl(window.location.href, next));
    setRoute(next);
  }, []);

  const backToHome = useCallback(() => {
    const prev = routeRef.current;
    if ((window.history.state as HistoryState)?.mobNav) { window.history.back(); return; }
    navigate({ ...prev, historyOpen: false, conversationId: '', ticketId: '', planId: '' }, 'replace');
  }, [navigate]);

  const backFromMeSub = useCallback(() => {
    const prev = routeRef.current;
    if ((window.history.state as HistoryState)?.mobNav) { window.history.back(); return; }
    navigate({ ...prev, mePage: '', projectId: '' }, 'replace');
  }, [navigate]);

  const openProject = useCallback((projectId: string) => {
    navigate({ ...routeRef.current, tab: 'me', mePage: 'projects', projectId }, 'push');
  }, [navigate]);

  const backFromProject = useCallback(() => {
    const prev = routeRef.current;
    if ((window.history.state as HistoryState)?.mobNav) { window.history.back(); return; }
    navigate({ ...prev, mePage: 'projects', projectId: '' }, 'replace');
  }, [navigate]);

  const goTab = (tab: MobileTab) => {
    const prev = routeRef.current;
    if (prev.tab === tab && !prev.ticketId && !prev.planId && !prev.historyOpen && !(tab === 'me' && prev.mePage)) {
      if (tab === 'runs' && prev.runsSection !== 'tasks') {
        navigate({ ...prev, runsSection: 'tasks' }, 'replace');
        return;
      }
      window.scrollTo(0, 0);
      return;
    }
    navigate({
      ...prev, tab, mePage: '', historyOpen: false, ticketId: '', planId: '', conversationId: '',
      runsSection: tab === 'runs' ? 'tasks' : prev.runsSection
    }, 'push');
  };

  const openMe = () => navigate({ ...routeRef.current, tab: 'me', mePage: '', conversationId: '', historyOpen: false, ticketId: '', planId: '' }, 'push');
  const openNeeds = () => navigate({ ...routeRef.current, tab: 'needs', conversationId: '', historyOpen: false, ticketId: '', planId: '' }, 'push');
  const openHistory = () => navigate({ ...routeRef.current, tab: 'home', historyOpen: true, conversationId: '', ticketId: '', planId: '' }, 'push');

  if (!bootstrap && loading) return <div className="mob-shell mob-ia">
    <main className="mob-content"><Loading label="正在连接指挥台…" /></main>
  </div>;
  if (!bootstrap && error) return <div className="mob-shell mob-ia">
    <main className="mob-content"><ErrorState message={error} onRetry={bump} retrying={loading} /></main>
  </div>;

  const ticketId = route.ticketId;
  const ticket = detail?.ticket || bootstrap?.tickets.find(item => item.id === ticketId);
  const planDetailOpen = Boolean(route.planId);
  const ticketDetailOpen = Boolean(ticketId) && !planDetailOpen;
  const runningCount = (bootstrap?.tickets || []).filter(item => ['working', 'queued', 'waiting'].includes(item.status)).length;
  const topbarVisible = planDetailOpen || ticketDetailOpen
    || route.tab === 'needs' || route.tab === 'runs'
    || (route.tab === 'sessions' && !sessionDetail)
    || (route.tab === 'me' && !route.mePage);
  const topbarTitle = planDetailOpen ? '计划详情' : ticketDetailOpen ? '任务详情' : route.tab === 'home' ? '' : TAB_TITLES[route.tab];
  const showNav = !planDetailOpen && !ticketDetailOpen && !sessionDetail && !chatActive
    && !(route.tab === 'home' && (route.historyOpen || Boolean(route.conversationId)))
    && !(route.tab === 'me' && Boolean(route.mePage));
  const drawerVisible = drawerOpen && route.tab === 'home' && !route.historyOpen && !ticketId && !route.planId;

  let content: React.ReactNode;
  if (planDetailOpen) {
    content = <PlanDetailPage token={token} planId={route.planId} refreshKey={refreshKey} onOpenTicket={openTicket} onUnauthorized={() => expiredRef.current()} />;
  } else if (ticketDetailOpen) {
    content = detailError && !ticket
      ? <section className="mob-page"><ErrorState title="无法打开任务" message={detailError} onRetry={bump} retrying={detailLoading} /></section>
      : <TicketDetail
        detail={detail} ticket={ticket} token={token} busy={Boolean(acting)}
        agents={bootstrap?.agents || []} allowed={bootstrap?.policy?.allowedExecutors || []}
        onBack={leaveDetail} onOpen={openTicket} onOpenPlan={openPlan} onAct={act} onHandoff={handoff} onToast={showToast}
      />;
  } else if (route.tab === 'home') {
    content = route.historyOpen
      ? <ConversationHistoryPage
        conversations={bootstrap?.conversations || []} projects={bootstrap?.projects || []}
        activeConversationId={route.conversationId} onBack={backToHome}
        onOpenConversation={id => navigate({ ...routeRef.current, tab: 'home', historyOpen: false, conversationId: id, ticketId: '', planId: '' }, 'push')}
      />
      : <MobileChat
        token={token} bootstrap={bootstrap} event={lastEvent} refreshKey={refreshKey}
        initialConversationId={route.conversationId}
        presetAgentId={presetAgentId}
        onPresetConsumed={() => setPresetAgentId('')}
        onConversationChange={handleConversationChange}
        chatRequest={chatRequest}
        onProjectChange={setActiveProjectId}
        online={online} pendingNeeds={merged.pending} onResolveNeed={resolveNeed}
        onOpenNeeds={openNeeds} onOpenMe={openMe} onOpenDrawer={openDrawer} onOpenHistory={openHistory}
        onOpenTicket={openTicket} onToast={showToast} onUnauthorized={() => expiredRef.current()}
        onReload={bump} onActiveChange={setChatActive}
      />;
  } else if (route.tab === 'needs') {
    content = <NeedsPage
      needs={{ pending: merged.pending, processed: merged.processed, count: merged.count, approvalEnabled: merged.approvalEnabled }}
      acting={acting} onResolve={resolveNeed} onOpenTicket={openTicket} onRefresh={bump}
    />;
  } else if (route.tab === 'runs') {
    content = <RunsPage
      token={token} bootstrap={bootstrap} loading={loading} section={route.runsSection} plans={plans} plansError={plansError} onRetryPlans={retryPlans}
      onSectionChange={(section: RunsSection) => navigate({ ...routeRef.current, runsSection: section }, 'replace')}
      onOpenTicket={openTicket}
      onOpenPlan={openPlan}
      onGoHome={() => navigate({ ...routeRef.current, tab: 'home', ticketId: '', planId: '', conversationId: '', historyOpen: false }, 'push')}
      onToast={showToast}
    />;
  } else if (route.tab === 'sessions') {
    content = <MobileAgentSessions
      token={token} refreshKey={refreshKey} onToast={showToast}
      onDetailChange={setSessionDetail}
    />;
  } else {
    content = <MePage
      token={token} device={device} bootstrap={bootstrap} online={online} mePage={route.mePage} projectId={route.projectId}
      onOpenPage={(page: MePageId) => navigate({ ...routeRef.current, tab: 'me', mePage: page, projectId: '', planId: '', ticketId: '' }, 'push')}
      onOpenProject={openProject} onProjectBack={backFromProject}
      onBack={backFromMeSub} onSignOut={onSignOut} onOpenTicket={openTicket}
      onStartAgent={agentId => {
        setPresetAgentId(agentId);
        navigate({ ...routeRef.current, tab: 'home', mePage: '', conversationId: '', historyOpen: false, ticketId: '', planId: '' }, 'push');
      }}
      onToast={showToast} refreshKey={refreshKey}
    />;
  }

  return <div className={`mob-shell mob-ia${showNav ? ' has-nav' : ''}`}>
    {topbarVisible && <header className="mob-topbar">
      <div className="mob-topbar-left">
        {(planDetailOpen || ticketDetailOpen) && <button type="button" className="mob-icon" aria-label="返回" onClick={planDetailOpen ? leavePlan : leaveDetail}><ArrowLeft size={18} /></button>}
        <h1 className="mob-topbar-title">{topbarTitle}</h1>
      </div>
      <div className="mob-topbar-actions">
        {runningCount > 0 && <button type="button" className="mob-running-pill" onClick={() => goTab('runs')}><span className="mob-num">{runningCount}</span> 个运行中</button>}
        <span className={`mob-online${online ? ' is-online' : ''}`}><i className="online-dot" aria-hidden="true" />{online ? '在线' : '重连中'}</span>
        {!ticketDetailOpen && !planDetailOpen && route.tab !== 'me' && <button type="button" className="mob-avatar" aria-label="我的" onClick={openMe}><UserRound size={18} /></button>}
      </div>
    </header>}
    <main className="mob-content">{content}</main>
    {showNav && <nav className="mob-nav" aria-label="主导航">
      {NAV_ITEMS.map(item => <button
        type="button" key={item.tab}
        className={route.tab === item.tab ? 'active' : ''}
        aria-current={route.tab === item.tab ? 'page' : undefined}
        onClick={() => goTab(item.tab)}
      >
        {item.icon}
        <span>{item.label}</span>
        {item.tab === 'needs' && merged.count > 0 && <em aria-hidden="true">{merged.count > 99 ? '99+' : merged.count}</em>}
      </button>)}
    </nav>}
    {drawerVisible && <MobileNavDrawer
      open={drawerOpen} device={device} online={online}
      conversations={bootstrap?.conversations || []} projects={bootstrap?.projects || []}
      activeConversationId={route.conversationId} activeProjectId={activeProjectId}
      onClose={closeDrawer}
      onNewConversation={() => {
        setChatRequest({ id: Date.now() });
        navigate({ ...routeRef.current, tab: 'home', mePage: '', conversationId: '', historyOpen: false, ticketId: '', planId: '' }, 'push');
      }}
      onOpenConversation={id => navigate({ ...routeRef.current, tab: 'home', mePage: '', conversationId: id, historyOpen: false, ticketId: '', planId: '' }, 'push')}
      onChooseWorkspace={projectId => {
        setActiveProjectId(projectId);
        setChatRequest({ id: Date.now(), projectId });
        navigate({ ...routeRef.current, tab: 'home', mePage: '', conversationId: '', historyOpen: false, ticketId: '', planId: '' }, 'push');
      }}
      onViewAll={() => navigate({ ...routeRef.current, tab: 'home', mePage: '', historyOpen: true, conversationId: '', ticketId: '', planId: '' }, 'push')}
      onMe={() => navigate({ ...routeRef.current, tab: 'me', mePage: '', conversationId: '', historyOpen: false, ticketId: '', planId: '' }, 'push')}
    />}
    {toast && <div className={`mob-toast${toast.error ? ' is-error' : ''}`} role="status" key={toast.id}>{toast.message}</div>}
  </div>;
}
