import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, Bell, Bot, Check, ChevronRight, Inbox, LayoutGrid, ListChecks, LogOut, Menu, MessageSquare, Moon, Palette, RefreshCw, Settings2, ShieldCheck, Smartphone, Sparkles, Sun, Unplug, UserRound, X } from 'lucide-react';
import { mobileApi, mobileRequest, MobileApiError } from './mobile-api';
import { checkMobileUpdate, checkShellUpdate, isAndroidShell, shellVersion } from './mobile-update';
import { MobileChat } from './MobileChat';
import { MobileAgents } from './MobileAgents';
import { MobileCapabilities } from './MobileCapabilities';
import { MobileNavDrawer } from './MobileNavDrawer';
import { MobilePushSettings } from './MobilePushSettings';
import { TicketDetail, MobileRuns } from './MobileTickets';
import { MobileRoutines } from './MobileRoutines';
import { groupConversationsByWorkspace } from './mobile-chat-model';
import { statusNames, time } from './display';
import type { MobileBootstrap, MobileDevice, MobileDetail, MobileEvent, MobileNotification, MobileTicket } from './types';

const DEVICE_KEY = 'lagent:mobile:device:v1';
const BOOT_APPEARANCE_KEY = 'lagent:appearance:boot:v1';

type MobileTab = 'home' | 'runs' | 'agents' | 'me';
type LegacyTab = 'chat' | 'inbox' | 'tickets' | 'settings';
type ShellTab = MobileTab | LegacyTab;

function readDevice(): MobileDevice | null {
  try {
    const raw = localStorage.getItem(DEVICE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<MobileDevice>;
    return typeof parsed.deviceToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(parsed.deviceToken) && typeof parsed.deviceId === 'string'
      ? { deviceId: parsed.deviceId, deviceToken: parsed.deviceToken, expiresAt: String(parsed.expiresAt || ''), name: parsed.name, pairedAt: typeof parsed.pairedAt === 'string' ? parsed.pairedAt : undefined }
      : null;
  } catch { return null; }
}

function saveDevice(device: MobileDevice) { try { localStorage.setItem(DEVICE_KEY, JSON.stringify(device)); } catch { /* 存储不可用时仅保留本次会话。 */ } }
function clearDevice() { try { localStorage.removeItem(DEVICE_KEY); } catch { /* 忽略清理失败。 */ } }

// 深链兼容旧入口：chat/inbox 并入工作台，tickets→运行，settings→我的。
function initialTab(legacy: boolean, params: URLSearchParams): ShellTab {
  const raw = params.get('tab') || '';
  if (legacy) return raw === 'inbox' || raw === 'tickets' || raw === 'settings' ? raw : 'chat';
  if (raw === 'runs' || raw === 'tickets') return 'runs';
  if (raw === 'me' || raw === 'settings') return 'me';
  if (raw === 'agents') return 'agents';
  return 'home';
}

function isMobileTab(tab: ShellTab): tab is MobileTab {
  return tab === 'home' || tab === 'runs' || tab === 'agents' || tab === 'me';
}

type MePage = '' | 'account' | 'appearance' | 'notifications' | 'capabilities' | 'update' | 'signout';
const ME_PAGES = new Set<MePage>(['account', 'appearance', 'notifications', 'capabilities', 'update', 'signout']);

function readMePage(params: URLSearchParams): MePage {
  const page = (params.get('page') || '') as MePage;
  return ME_PAGES.has(page) ? page : '';
}

type ThemeMode = 'light' | 'dark' | 'system';

function resolveTheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode !== 'system') return mode;
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(mode: ThemeMode) {
  const theme = resolveTheme(mode);
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.themeFix = '';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#000000' : '#ffffff');
  try { localStorage.setItem(BOOT_APPEARANCE_KEY, JSON.stringify({ theme: mode, view: 'concise' })); } catch { /* 忽略。 */ }
  return theme;
}

function useTheme() {
  const [mode, setModeState] = useState<ThemeMode>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(BOOT_APPEARANCE_KEY) || 'null') as { theme?: string } | null;
      if (stored?.theme === 'system' || stored?.theme === 'dark' || stored?.theme === 'light') return stored.theme;
    } catch { /* 读不到时跟随系统。 */ }
    return 'system';
  });
  const [theme, setTheme] = useState<'light' | 'dark'>(() => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  const setMode = (next: ThemeMode) => { setModeState(next); setTheme(applyTheme(next)); };
  useEffect(() => {
    if (mode !== 'system' || typeof matchMedia !== 'function') return;
    const media = matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setTheme(applyTheme('system'));
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [mode]);
  const toggle = () => setMode(theme === 'dark' ? 'light' : 'dark');
  return { theme, mode, setMode, toggle };
}

function useServerEvents(token: string, onEvent: (event: MobileEvent | null) => void, onUnauthorized: () => void) {
  const [online, setOnline] = useState(false);
  const handler = useRef(onEvent);
  const unauthorized = useRef(onUnauthorized);
  useEffect(() => { handler.current = onEvent; unauthorized.current = onUnauthorized; }, [onEvent, onUnauthorized]);
  useEffect(() => {
    let stopped = false;
    const controller = new AbortController();
    // 断线重连带 after_seq：服务端按 run-event 序号补发；游标过期会收到 reset。
    const lastSeq = { current: 0 };
    const run = async () => {
      let delay = 1000;
      while (!stopped) {
        try {
          const suffix = lastSeq.current > 0 ? `?after_seq=${lastSeq.current}` : '';
          const response = await fetch(`/api/mobile/events${suffix}`, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: 'no-store' });
          if (response.status === 401) { unauthorized.current(); return; }
          if (!response.ok || !response.body) throw new Error('events unavailable');
          setOnline(true); delay = 1000;
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          while (!stopped) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            let split = buffer.indexOf('\n\n');
            while (split >= 0) {
              const chunk = buffer.slice(0, split); buffer = buffer.slice(split + 2);
              const eventName = chunk.split('\n').find(line => line.startsWith('event:'))?.slice(6).trim();
              const data = chunk.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
              if (eventName === 'reset') {
                // 服务端已裁掉游标之前的日志；记下最新序号，重连时从 reset 之后继续补发。
                let latestSeq = 0;
                try { latestSeq = Number(JSON.parse(data)?.latestSeq) || 0; } catch { /* 保留 0，下次全量重拉。 */ }
                lastSeq.current = Number.isSafeInteger(latestSeq) && latestSeq > 0 ? latestSeq : 0;
                handler.current({ type: 'reset', ticketId: null, payload: {} });
              } else if (data) {
                let parsed: MobileEvent | null = null;
                try { parsed = JSON.parse(data) as MobileEvent; } catch { /* 通知与心跳不是 Work 事件。 */ }
                if (parsed && Number.isSafeInteger(parsed.seq)) lastSeq.current = parsed.seq as number;
                handler.current(parsed);
              }
              split = buffer.indexOf('\n\n');
            }
          }
        } catch { if (stopped || controller.signal.aborted) return; }
        if (stopped) return;
        setOnline(false);
        await new Promise(resolve => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, 10000);
      }
    };
    void run();
    return () => { stopped = true; controller.abort(); };
  }, [token]);
  return online;
}

// 前端有新版本时给一条可关闭的提示；刷新后页面和 __APP_VERSION__ 一起更新。
// Android 外壳是独立安装包，页面不会跟着升级，所以按外壳版本单独提示下载。
function UpdateNotice() {
  const [version, setVersion] = useState('');
  const [shell, setShell] = useState<{ version: string; apk: string } | null>(null);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let alive = true;
    const bridge = window.LagentShell;
    const androidShell = isAndroidShell(navigator.userAgent, bridge);
    const check = () => {
      if (androidShell) {
        const found = checkShellUpdate(shellVersion(bridge), __MOBILE_VERSION__, __MOBILE_APK_URL__);
        if (alive && found) setShell(found);
      }
      checkMobileUpdate(__APP_VERSION__)
        .then(found => { if (alive && found) setVersion(found); })
        .catch(() => {});
    };
    check();
    const timer = window.setInterval(check, 5 * 60 * 1000);
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { alive = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  if (hidden) return null;
  if (shell) return <div className="mob-update" role="status">
    <span>Lagent {shell.version} 安装包已发布</span>
    <a className="mob-update-action" href={shell.apk}>下载更新</a>
    <button type="button" className="mob-update-close" aria-label="稍后提醒" onClick={() => setHidden(true)}><X size={14} /></button>
  </div>;
  if (!version) return null;
  return <div className="mob-update" role="status">
    <span>Lagent {version} 已发布</span>
    <button type="button" className="mob-update-action" onClick={() => window.location.reload()}>刷新使用</button>
    <button type="button" className="mob-update-close" aria-label="稍后提醒" onClick={() => setHidden(true)}><X size={14} /></button>
  </div>;
}

export function MobileApp() {
  useEffect(() => {
    document.title = 'Lagent 指挥台';
    return () => { document.title = 'Lagent · 指挥台'; };
  }, []);
  const [capability, setCapability] = useState<'checking' | 'ready' | 'off'>('checking');
  useEffect(() => {
    let alive = true;
    fetch('/api/runtime', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(8000) })
      .then(response => response.json())
      .then(value => { if (alive) setCapability(value?.capabilities?.superagent ? 'ready' : 'off'); })
      .catch(() => { if (alive) setCapability('ready'); });
    return () => { alive = false; };
  }, []);
  const [device, setDevice] = useState<MobileDevice | null>(() => readDevice());
  const [pairNotice, setPairNotice] = useState('');
  const expire = (message = '设备已失效，请重新配对') => {
    setPairNotice(message);
    clearDevice();
    setDevice(null);
  };
  // 配对页、不可用页和主界面都要能提示前端更新，所以提示挂在外层。
  const notice = <UpdateNotice />;
  if (capability === 'checking') return <>{notice}<main className="mob-pair mob-ia"><p className="mob-loading"><RefreshCw size={16} className="mob-spin" />正在确认指挥服务…</p></main></>;
  if (capability === 'off') return <>{notice}<main className="mob-pair mob-ia">
    <header className="mob-brand"><span className="brand-dot" /><strong>Lagent</strong><small>个人 Agent</small></header>
    <section className="mob-pair-card"><p className="mob-kicker">远程指挥</p><h1>手机指挥尚未启用</h1><p>请在电脑端启用 Work 指挥服务后再打开本页。云端账号版默认提供此能力。</p><p className="mob-note"><ShieldCheck size={13} />本地服务默认启用；若被显式关闭，可设置 <code>LAGENT_WORK_ENABLED=1</code>。</p></section>
  </main></>;
  if (!device) return <>{notice}<PairScreen notice={pairNotice} onPaired={device => { saveDevice(device); setDevice(device); setPairNotice(''); }} /></>;
  return <>{notice}<MobileHome device={device} onSignOut={() => { clearDevice(); setDevice(null); }} onExpired={expire} /></>;
}

function PairScreen({ notice, onPaired }: { notice?: string; onPaired: (device: MobileDevice) => void }) {
  const [code, setCode] = useState('');
  const [name, setName] = useState('我的手机');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!/^\d{6}$/.test(code) || busy) return;
    setBusy(true); setError('');
    try {
      const response = await fetch('/api/mobile/pair/claim', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, deviceName: name.trim() || '我的手机' }) });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || '配对失败，请重新生成配对码。');
      onPaired({ deviceId: body.deviceId, deviceToken: body.deviceToken, expiresAt: body.expiresAt, name: name.trim() || '我的手机', pairedAt: new Date().toISOString() });
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  };
  return <main className="mob-pair mob-ia">
    <header className="mob-brand"><span className="brand-dot" /><strong>Lagent</strong><small>个人 Agent</small></header>
    <section className="mob-pair-card">
      <p className="mob-kicker">远程指挥</p>
      <h1>连接你的指挥台</h1>
      <p>在电脑端打开「设置 → 手机指挥」生成配对码，然后在这里输入。配对后即可对话、查看任务与审批。</p>
      {notice && <p className="mob-error" role="alert">{notice}</p>}
      <form onSubmit={submit}>
        <label>配对码<input value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" placeholder="6 位数字" aria-label="六位配对码" /></label>
        <label>设备名称<input value={name} onChange={event => setName(event.target.value.slice(0, 64))} maxLength={64} placeholder="我的手机" /></label>
        {error && <p className="mob-error" role="alert">{error}</p>}
        <button type="submit" className="mob-primary" disabled={busy || !/^\d{6}$/.test(code)}>{busy ? <RefreshCw size={16} className="mob-spin" /> : <ShieldCheck size={16} />}{busy ? '正在配对' : '连接'}</button>
      </form>
      <p className="mob-note">配对码 5 分钟内有效，只能使用一次。设备丢失时请在电脑端撤销。</p>
    </section>
  </main>;
}

function MobileHome({ device, onSignOut, onExpired }: { device: MobileDevice; onSignOut: () => void; onExpired: () => void }) {
  // ?mobile=0 保留 1.x 的四 tab 界面，其余进入 2.0 的四入口。
  const legacy = new URLSearchParams(window.location.search).get('mobile') === '0';
  const params = new URLSearchParams(window.location.search);
  const [tab, setTab] = useState<ShellTab>(() => initialTab(legacy, params));
  // 旧深链 tab=inbox 并入工作台，并直接聚焦「需要你」。
  const [focusNeeds, setFocusNeeds] = useState(() => !legacy && (params.get('focus') === 'needs' || params.get('tab') === 'inbox'));
  const [conversationId, setConversationId] = useState(() => params.get('conversation') || '');
  // 深链：电脑上复制的 ?ticket= 链接在手机上直接落到同一个工单。
  const [detailId, setDetailId] = useState(() => params.get('ticket') || '');
  const [detail, setDetail] = useState<MobileDetail | null>(null);
  const [bootstrap, setBootstrap] = useState<MobileBootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshKey, setRefreshKey] = useState(0);
  const [notice, setNotice] = useState('');
  const [notifications, setNotifications] = useState<MobileNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [lastEvent, setLastEvent] = useState<MobileEvent | null>(null);
  const [acting, setActing] = useState('');
  const [presetAgent, setPresetAgent] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [mePage, setMePage] = useState<MePage>(() => !legacy && initialTab(legacy, params) === 'me' ? readMePage(params) : '');
  const [historyOpen, setHistoryOpen] = useState(() => !legacy && initialTab(legacy, params) === 'home' && params.get('history') === '1');
  const [runsSection, setRunsSection] = useState<'tasks' | 'routines'>(() => !legacy && params.get('section') === 'routines' ? 'routines' : 'tasks');
  const [chatProjectId, setChatProjectId] = useState('');
  const [chatRequest, setChatRequest] = useState<{ id: number; projectId?: string } | null>(null);
  const drawerOpenRef = useRef(false);
  const pendingNav = useRef<(() => void) | null>(null);
  const { theme, mode, setMode, toggle } = useTheme();
  const reloadTimer = useRef<number | null>(null);
  const listScroll = useRef(0);

  const unauthorized = useCallback(() => onExpired(), [onExpired]);
  const reload = useCallback(() => setRefreshKey(value => value + 1), []);
  const onEvent = useCallback((event: MobileEvent | null) => {
    if (!event) return;
    setLastEvent(event);
    if (event.type === 'reset') { reload(); return; }
    if (event.type === 'ticket' || event.type === 'report' || event.type === 'approval') {
      if (reloadTimer.current !== null) return;
      reloadTimer.current = window.setTimeout(() => { reloadTimer.current = null; reload(); }, 1500);
    }
  }, [reload]);
  const online = useServerEvents(device.deviceToken, onEvent, unauthorized);
  const previousOnline = useRef<boolean | null>(null);
  const wasOnline = useRef(false);
  useEffect(() => {
    // 首次连上不提示；只有真的断过再连上才算重连。
    if (wasOnline.current && previousOnline.current === false && online) setNotice('已重新连接');
    previousOnline.current = online;
    if (online) wasOnline.current = true;
  }, [online]);

  useEffect(() => () => { if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current); }, []);

  // 手机端深链：2.0 写 tab=home/runs/agents/me，旧界面保持原来的 chat/inbox/tickets/settings。
  useEffect(() => {
    const url = new URL(window.location.href);
    if (legacy) {
      if (tab === 'chat') url.searchParams.delete('tab'); else url.searchParams.set('tab', tab);
      url.searchParams.delete('focus');
      url.searchParams.delete('conversation');
      url.searchParams.delete('page');
      url.searchParams.delete('history');
      url.searchParams.delete('section');
    } else {
      if (tab === 'home') url.searchParams.delete('tab'); else url.searchParams.set('tab', tab);
      if (tab === 'home' && focusNeeds) url.searchParams.set('focus', 'needs'); else url.searchParams.delete('focus');
      if (tab === 'home' && conversationId && !historyOpen) url.searchParams.set('conversation', conversationId); else url.searchParams.delete('conversation');
      if (tab === 'me' && mePage) url.searchParams.set('page', mePage); else url.searchParams.delete('page');
      if (tab === 'home' && historyOpen) url.searchParams.set('history', '1'); else url.searchParams.delete('history');
      if (tab === 'runs' && runsSection === 'routines') url.searchParams.set('section', 'routines'); else url.searchParams.delete('section');
    }
    if (detailId) url.searchParams.set('ticket', detailId); else url.searchParams.delete('ticket');
    // 保留 history.state：抽屉、「我的」子页和历史页用它标记返回栈。
    window.history.replaceState(window.history.state, '', url);
  }, [tab, detailId, conversationId, focusNeeds, legacy, mePage, historyOpen, runsSection]);

  useEffect(() => {
    let alive = true;
    setLoading(true); setError('');
    mobileApi.bootstrap(device.deviceToken)
      .then(value => { if (alive) setBootstrap(value); })
      .catch(cause => {
        if (!alive) return;
        if (cause instanceof MobileApiError && cause.status === 401) { onExpired(); return; }
        setError((cause as Error).message);
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [device.deviceToken, refreshKey, onExpired]);

  // 工作台对话靠 SSE 与发送后刷新；其它 tab 保留 15 秒兜底轮询。
  useEffect(() => {
    if (tab === 'home' || tab === 'chat') return;
    const timer = setInterval(() => setRefreshKey(value => value + 1), 15000);
    return () => clearInterval(timer);
  }, [tab]);

  useEffect(() => {
    if (typeof bootstrap?.notifications?.unread === 'number') setUnread(bootstrap.notifications.unread);
  }, [bootstrap]);

  useEffect(() => {
    if (tab !== 'inbox') return;
    let alive = true;
    mobileRequest<{ notifications: MobileNotification[]; unread: number }>('/notifications?limit=50', device.deviceToken)
      .then(value => { if (alive) { setNotifications(value.notifications); setUnread(value.unread); } })
      .catch(cause => {
        if (!alive) return;
        if (cause instanceof MobileApiError && cause.status === 401) onExpired();
      });
    return () => { alive = false; };
  }, [tab, refreshKey, device.deviceToken, onExpired]);

  const markNotificationRead = async (id: string) => {
    try {
      const result = await mobileRequest<{ unread: number }>(`/notifications/${encodeURIComponent(id)}/read`, device.deviceToken, { method: 'POST', body: '{}' });
      setNotifications(previous => previous.map(item => item.id === id ? { ...item, unread: false } : item));
      setUnread(result.unread);
    } catch { /* 打开详情优先于已读状态。 */ }
  };
  const markAllNotificationsRead = async () => {
    try {
      await mobileRequest('/notifications/read-all', device.deviceToken, { method: 'POST', body: '{}' });
      setNotifications(previous => previous.map(item => ({ ...item, unread: false })));
      setUnread(0);
    } catch (cause) { setNotice((cause as Error).message); }
  };

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 3200);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (!detailId) { setDetail(null); return; }
    let alive = true;
    mobileRequest<MobileDetail>(`/tickets/${encodeURIComponent(detailId)}`, device.deviceToken)
      .then(value => { if (alive) setDetail(value); })
      .catch(cause => { if (alive) setNotice((cause as Error).message); });
    return () => { alive = false; };
  }, [detailId, device.deviceToken, refreshKey]);

  const act = async (ticketId: string, action: string, input?: Record<string, unknown>) => {
    if (acting) return;
    setActing(ticketId);
    try {
      await mobileRequest(`/tickets/${encodeURIComponent(ticketId)}/actions`, device.deviceToken, { method: 'POST', body: JSON.stringify({ action, ...(input ? { input } : {}) }) });
      setNotice('操作已提交。'); reload();
    } catch (cause) { setNotice((cause as Error).message); }
    finally { setActing(''); }
  };
  const handoff = async (ticketId: string, executorId: string, text?: string) => {
    if (acting) return;
    setActing(ticketId);
    try {
      const source = tickets.find(ticket => ticket.id === ticketId);
      const executorInput = ['codex', 'claude-code'].includes(executorId) ? { prompt: text || source?.title || '继续处理上一棒任务' } : undefined;
      const result = await mobileRequest<{ ticket: MobileTicket }>(`/tickets/${encodeURIComponent(ticketId)}/actions`, device.deviceToken, {
        method: 'POST', body: JSON.stringify({ action: 'handoff', input: { executorId, ...(text ? { text } : {}), ...(executorInput ? { executorInput } : {}) } })
      });
      setNotice('已交给下一棒 Agent。'); setDetailId(result.ticket.id); reload();
    } catch (cause) { setNotice((cause as Error).message); }
    finally { setActing(''); }
  };

  const tickets = bootstrap?.tickets || [];
  const attention = bootstrap?.attention || [];
  const agents = bootstrap?.agents || [];
  const allowed = bootstrap?.policy?.allowedExecutors || [];
  const routineExecutors = [
    { id: 'model', name: agents.find(agent => agent.id === 'model')?.name || bootstrap?.lagent?.name || 'Lagent' },
    ...agents.filter(agent => agent.id !== 'model' && (agent.kind === 'cli' || agent.kind === 'model')
      && agent.status === 'available' && (!allowed.length || allowed.includes(agent.id)))
      .map(agent => ({ id: agent.id, name: agent.name || agent.id }))
  ];
  const conversations = bootstrap?.conversations || [];
  const activeConversationProject = conversations.find(item => item.id === conversationId)?.projectId || '';
  const activeProjectId = conversationId ? activeConversationProject : chatProjectId;
  const detailTicket = detail?.ticket || tickets.find(ticket => ticket.id === detailId);
  const openTicket = (id: string) => {
    listScroll.current = window.scrollY;
    setDetailId(id);
    // 详情总是从顶部开始；返回时再恢复列表位置。
    window.requestAnimationFrame(() => window.scrollTo(0, 0));
  };
  const leaveDetail = () => {
    setDetailId('');
    window.requestAnimationFrame(() => window.scrollTo(0, listScroll.current));
  };
  const v2 = !legacy;
  const v2Tab = v2 && isMobileTab(tab) ? tab : null;
  const needsCount = attention.length || unread;

  const openTab = (next: MobileTab) => {
    setTab(next);
    setDetailId('');
    setHistoryOpen(false);
    if (next !== 'home') setFocusNeeds(false);
    if (next !== 'me') setMePage('');
  };

  // 抽屉和「我的」子页各占一层历史；Android 返回键走 WebView 的 goBack → popstate。
  const openDrawer = () => {
    if (drawerOpenRef.current) return;
    drawerOpenRef.current = true;
    setDrawerOpen(true);
    window.history.pushState({ ...(window.history.state || {}), mobDrawer: true }, '');
  };
  const closeDrawer = (after?: () => void) => {
    if (!drawerOpenRef.current) { after?.(); return; }
    drawerOpenRef.current = false;
    setDrawerOpen(false);
    if (window.history.state?.mobDrawer) {
      pendingNav.current = after || null;
      window.history.back();
    } else after?.();
  };
  useEffect(() => {
    const onPop = () => {
      if (drawerOpenRef.current) { drawerOpenRef.current = false; setDrawerOpen(false); }
      const pending = pendingNav.current;
      pendingNav.current = null;
      if (pending) { pending(); return; }
      const search = new URLSearchParams(window.location.search);
      setMePage(search.get('tab') === 'me' ? readMePage(search) : '');
      setHistoryOpen(!legacy && search.get('tab') !== 'me' && search.get('history') === '1');
      setRunsSection(!legacy && search.get('tab') === 'runs' && search.get('section') === 'routines' ? 'routines' : 'tasks');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [legacy]);
  const openMePage = (page: MePage) => {
    if (!page) return;
    setMePage(page);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'me');
    url.searchParams.set('page', page);
    window.history.pushState({ ...(window.history.state || {}), mobMePage: page }, '', url);
  };
  const closeMePage = () => {
    setMePage('');
    if (window.history.state?.mobMePage) window.history.back();
  };
  const openHistory = () => {
    setHistoryOpen(true);
    const url = new URL(window.location.href);
    url.searchParams.set('history', '1');
    window.history.pushState({ ...(window.history.state || {}), mobHistory: true }, '', url);
  };
  const closeHistory = (after?: () => void) => {
    setHistoryOpen(false);
    if (window.history.state?.mobHistory) { pendingNav.current = after || null; window.history.back(); }
    else after?.();
  };
  // 1.x 旧界面保留 chat/tickets/settings；2.0 用四 tab。
  const enterChat = () => {
    if (legacy) { setTab('chat'); setDetailId(''); return; }
    openTab('home');
  };
  const drawerNavigate = (target: 'runs' | 'agents' | 'settings' | 'me') => closeDrawer(() => {
    if (legacy) { setTab(target === 'runs' ? 'tickets' : 'settings'); setDetailId(''); return; }
    openTab(target === 'settings' ? 'me' : target);
  });

  const chat = <MobileChat
    token={device.deviceToken} bootstrap={bootstrap} event={lastEvent} refreshKey={refreshKey} legacy={legacy}
    initialConversationId={conversationId} presetAgentId={presetAgent} onPresetConsumed={() => setPresetAgent('')}
    chatRequest={chatRequest} onProjectChange={setChatProjectId} onOpenDrawer={openDrawer}
    focusNeeds={focusNeeds} onFocusNeedsConsumed={() => setFocusNeeds(false)}
    onConversationChange={setConversationId}
    onOpenTicket={openTicket} onAttentionAct={(ticketId, action) => act(ticketId, action)} onToast={setNotice} onUnauthorized={onExpired} onReload={reload}
  />;

  const legacyContent = tab === 'chat' ? chat
    : tab === 'inbox' ? <InboxView attention={attention} tickets={tickets} notifications={notifications} unread={unread} onOpen={openTicket} onAct={act} onReadAll={markAllNotificationsRead} onOpenNotification={id => { void markNotificationRead(id); openTicket(id); }} />
      : tab === 'tickets' ? <TicketsView tickets={tickets} plans={bootstrap?.plans || []} loading={loading} onOpen={openTicket} />
        : <SettingsView device={device} theme={theme} onTheme={toggle} onSignOut={onSignOut} token={device.deviceToken} onToast={setNotice} />;

  const v2Content = v2Tab === 'home' ? chat
    : v2Tab === 'runs' ? <RunsPage
      token={device.deviceToken} section={runsSection} onSection={setRunsSection}
      tickets={tickets} plans={bootstrap?.plans || []} loading={loading}
      projects={bootstrap?.projects || []} executors={routineExecutors}
      onOpen={openTicket} onGoHome={() => openTab('home')} onToast={message => setNotice(message)}
    />
      : v2Tab === 'agents' ? <MobileAgents agents={agents} allowed={allowed} tickets={tickets} onOpenTicket={openTicket} onStart={id => { setPresetAgent(id); openTab('home'); }} />
        : <MeView device={device} mode={mode} onMode={setMode} onSignOut={onSignOut} token={device.deviceToken} onToast={setNotice} page={mePage} onOpenPage={openMePage} onBack={closeMePage} />;

  return <div className="mob-shell mob-ia">
    <header className="mob-topbar">
      <div className="mob-brand">{v2 && v2Tab === 'home' && <button type="button" className="mob-icon mob-nav-trigger" aria-label="打开导航" onClick={openDrawer}><Menu size={19} /></button>}<span className="brand-dot" /><strong>Lagent</strong></div>
      <div className="mob-topbar-actions">
        <span className={`mob-online ${online ? 'is-online' : ''}`} role="status"><span className="online-dot" />{online ? '在线' : '重连中'}</span>
        {!v2 && <button type="button" className="mob-icon" onClick={toggle} aria-label={theme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}>{theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}</button>}
        {!v2 && <button type="button" className="mob-icon" onClick={() => { setTab('settings'); setDetailId(''); }} aria-label="设置"><Settings2 size={17} /></button>}
        {v2 && <button type="button" className="mob-avatar" aria-label="我的" onClick={() => openTab('me')}><UserRound size={17} /></button>}
      </div>
    </header>

    <main className="mob-content">
      {detailId ? <TicketDetail detail={detail} ticket={detailTicket} token={device.deviceToken} busy={Boolean(acting)} agents={agents} allowed={allowed} onBack={leaveDetail} onOpen={setDetailId} onAct={act} onHandoff={handoff} />
        : historyOpen && !legacy ? <ConversationHistory conversations={bootstrap?.conversations || []} projects={bootstrap?.projects || []} loading={loading} onOpen={id => closeHistory(() => setConversationId(id))} onBack={() => closeHistory()} />
        : v2 && error && !bootstrap && !loading ? <section className="mob-state">
          <AlertTriangle size={22} />
          <h2>连接指挥台失败</h2>
          <p>{error}</p>
          <button type="button" className="mob-primary" onClick={reload}>重试</button>
        </section>
          : v2 && !bootstrap && loading && v2Tab !== 'home' ? <div className="mob-page mob-runs-skeleton"><div className="mob-skeleton is-card" /><div className="mob-skeleton is-card" /></div>
            : legacy ? legacyContent : v2Content}
      {legacy && tab === 'chat' && error && !bootstrap && <p className="mob-error" role="alert">{error}</p>}
    </main>

    {notice && <div className="mob-toast" role="status">{notice}</div>}
    {v2 && <MobileNavDrawer
      open={drawerOpen} device={device} online={online}
      conversations={conversations} projects={bootstrap?.projects || []}
      activeConversationId={conversationId} activeProjectId={activeProjectId}
      onClose={() => closeDrawer()}
      onNewConversation={() => closeDrawer(() => { enterChat(); setConversationId(''); setChatRequest(previous => ({ id: (previous?.id || 0) + 1 })); })}
      onOpenConversation={id => closeDrawer(() => { enterChat(); setConversationId(id); })}
      onChooseWorkspace={projectId => closeDrawer(() => { enterChat(); setConversationId(''); setChatRequest(previous => ({ id: (previous?.id || 0) + 1, projectId })); })}
      onViewAll={() => closeDrawer(() => { enterChat(); setConversationId(''); setChatRequest(previous => ({ id: (previous?.id || 0) + 1 })); openHistory(); })}
      onRuns={() => drawerNavigate('runs')}
      onAgents={() => drawerNavigate('agents')}
      onSettings={() => drawerNavigate('settings')}
      onMe={() => drawerNavigate('me')}
    />}
    {!detailId && v2 && <nav className="mob-nav" aria-label="主导航">
      <button type="button" className={v2Tab === 'home' ? 'active' : ''} onClick={() => openTab('home')}><LayoutGrid size={20} /><span>工作台</span>{needsCount > 0 && <em>{needsCount}</em>}</button>
      <button type="button" className={v2Tab === 'runs' ? 'active' : ''} onClick={() => openTab('runs')}><ListChecks size={20} /><span>运行</span></button>
      <button type="button" className={v2Tab === 'agents' ? 'active' : ''} onClick={() => openTab('agents')}><Bot size={20} /><span>Agents</span></button>
      <button type="button" className={v2Tab === 'me' ? 'active' : ''} onClick={() => openTab('me')}><UserRound size={20} /><span>我的</span></button>
    </nav>}
    {!detailId && !v2 && <nav className="mob-nav" aria-label="主导航">
      <button type="button" className={tab === 'chat' ? 'active' : ''} onClick={() => setTab('chat')}><MessageSquare size={19} /><span>对话</span></button>
      <button type="button" className={tab === 'inbox' ? 'active' : ''} onClick={() => setTab('inbox')}><Inbox size={19} /><span>收件箱</span>{(attention.length || unread) > 0 && <em>{attention.length || unread}</em>}</button>
      <button type="button" className={tab === 'tickets' ? 'active' : ''} onClick={() => setTab('tickets')}><ListChecks size={19} /><span>任务</span></button>
      <button type="button" className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}><Settings2 size={19} /><span>设置</span></button>
    </nav>}
  </div>;
}

function RunsPage({ token, section, onSection, tickets, plans, loading, projects, executors, onOpen, onGoHome, onToast }: {
  token: string; section: 'tasks' | 'routines'; onSection: (section: 'tasks' | 'routines') => void;
  tickets: MobileBootstrap['tickets']; plans: MobileBootstrap['plans']; loading: boolean;
  projects: NonNullable<MobileBootstrap['projects']>; executors: { id: string; name: string }[];
  onOpen: (id: string) => void; onGoHome: () => void; onToast: (message: string) => void;
}) {
  return <section className="mob-page mob-runs-page">
    <div className="mob-runs-head">
      <h1>运行</h1>
      <div className="mob-seg mob-runs-seg" role="tablist" aria-label="运行分类">
        <button type="button" role="tab" aria-selected={section === 'tasks'} className={section === 'tasks' ? 'active' : ''} onClick={() => onSection('tasks')}>任务</button>
        <button type="button" role="tab" aria-selected={section === 'routines'} className={section === 'routines' ? 'active' : ''} onClick={() => onSection('routines')}>定时</button>
      </div>
    </div>
    {section === 'tasks' ? <MobileRuns tickets={tickets} plans={plans || []} loading={loading} onOpen={onOpen} onGoHome={onGoHome} />
      : <MobileRoutines token={token} projects={projects} executors={executors} onToast={onToast} />}
  </section>;
}

function InboxView({ attention, tickets, notifications, unread, onOpen, onAct, onReadAll, onOpenNotification }: {
  attention: MobileBootstrap['attention']; tickets: MobileTicket[]; notifications: MobileNotification[]; unread: number;
  onOpen: (id: string) => void; onAct: (ticketId: string, action: string, input?: Record<string, unknown>) => Promise<void>;
  onReadAll: () => Promise<void>; onOpenNotification: (id: string) => void;
}) {
  return <section className="mob-page">
    <p className="mob-kicker">需要你</p><h1>收件箱</h1><p className="mob-lead">只有需要你决定的工单会出现在这里。</p>
    {attention.length ? <div className="mob-attention-list">{attention.map(item => {
      return <article className="mob-attention" key={item.ticketId}>
        <div className="mob-attention-head"><AlertTriangle size={16} /><div><strong>{item.title || '需要确认'}</strong><p>{item.question || '请确认后继续。'}</p></div><time>{time(item.createdAt)}</time></div>
        <div className="mob-attention-actions">
          {(item.options || []).map(option => <button type="button" key={option.id || option.action} className={option.action === 'approve' ? 'mob-primary' : 'mob-secondary'} onClick={() => void onAct(item.ticketId, option.action || 'approve')}>{option.label || option.action}</button>)}
          <button type="button" className="mob-link" onClick={() => onOpen(item.ticketId)}>查看详情<ChevronRight size={14} /></button>
        </div>
      </article>;
    })}</div> : <div className="mob-empty-inline"><Check size={18} /><span>没有需要你决定的事项。</span></div>}
    {notifications.length > 0 && <section className="mob-notice-section">
      <div className="mob-notice-head"><h2>最近提醒{unread > 0 ? ` · ${unread} 条未读` : ''}</h2>{unread > 0 && <button type="button" className="mob-link" onClick={() => void onReadAll()}>全部已读</button>}</div>
      <ul className="mob-notice-list">{notifications.map(item => <li key={item.id}>
        <button type="button" className={item.unread ? 'unread' : ''} onClick={() => onOpenNotification(item.ticketId || '')}>
          <span className="mob-notice-dot" aria-hidden="true" />
          <span className="mob-notice-main"><strong>{item.title || '任务提醒'}</strong><span>{item.summary || statusNames[item.status] || item.status}</span><small>{time(item.createdAt)}</small></span>
          <span className={`mob-status mob-status-${item.status}`}>{statusNames[item.status] || item.status}</span>
        </button>
      </li>)}</ul>
    </section>}
  </section>;
}

function TicketsView({ tickets, plans, loading, onOpen }: { tickets: MobileTicket[]; plans: NonNullable<MobileBootstrap['plans']>; loading: boolean; onOpen: (id: string) => void }) {
  if (loading && !tickets.length) return <p className="mob-loading"><RefreshCw size={16} className="mob-spin" />正在载入任务…</p>;
  if (!tickets.length) return <section className="mob-empty"><MessageSquare size={22} /><h2>还没有任务</h2><p>在「对话」里发出第一条消息开始。</p></section>;
  return <section className="mob-page">
    <p className="mob-kicker">队列</p><h1>任务</h1>
    {plans.length > 0 && <div className="mob-plan-list">{plans.slice(0, 4).map(plan => <div className="mob-plan-card" key={plan.id}><div><strong>{plan.goal}</strong><span>{plan.status === 'active' ? '进行中' : plan.status === 'completed' ? '已完成' : plan.status === 'cancelled' ? '已取消' : '已失败'} · 第 {Math.min(plan.currentStep + 1, plan.totalSteps)}/{plan.totalSteps} 步</span></div><span className="mob-plan-bar" aria-hidden="true"><i style={{ width: `${Math.round((Math.min(plan.currentStep + 1, plan.totalSteps) / Math.max(1, plan.totalSteps)) * 100)}%` }} /></span></div>)}</div>}
    <ul className="mob-ticket-list">{tickets.map(ticket => <li key={ticket.id}>
      <button type="button" onClick={() => onOpen(ticket.id)}>
        <span className="mob-ticket-main"><strong>{ticket.title || '未命名任务'}</strong><span>{ticket.summary || `${ticket.executor || 'Agent'} · ${ticket.source || 'manual'}`}</span><small>{ticket.planTotal ? `计划第 ${(ticket.planStep ?? 0) + 1}/${ticket.planTotal} 步 · ` : ''}{time(ticket.updatedAt || ticket.createdAt)}</small></span>
        <span className={`mob-status mob-status-${ticket.status}`}>{statusNames[ticket.status] || ticket.status}</span>
        <ChevronRight size={16} />
      </button>
    </li>)}</ul>
  </section>;
}

function MeView({ device, mode, onMode, onSignOut, token, onToast, page, onOpenPage, onBack }: {
  device: MobileDevice; mode: ThemeMode; onMode: (mode: ThemeMode) => void; onSignOut: () => void; token: string;
  onToast: (message: string, error?: boolean) => void; page: MePage; onOpenPage: (page: MePage) => void; onBack: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const bridge = window.LagentShell;
  const android = isAndroidShell(navigator.userAgent, bridge);
  const revoke = async () => {
    if (busy) return;
    setBusy(true);
    try { await mobileRequest(`/devices/${encodeURIComponent(device.deviceId)}`, device.deviceToken, { method: 'DELETE' }); } catch { /* 本地仍退出。 */ }
    finally { setBusy(false); onSignOut(); }
  };
  const titles: Record<Exclude<MePage, ''>, string> = {
    account: '账户与设备', appearance: '外观', notifications: '通知与推送',
    capabilities: '能力', update: '更新', signout: '退出登录'
  };
  if (page) {
    return <section className="mob-page mob-me">
      <button type="button" className="mob-back" onClick={onBack}><ArrowLeft size={16} />返回</button>
      <h1>{titles[page]}</h1>

      {page === 'account' && <div className="mob-settings-card">
        <h2>{device.name || '我的手机'}</h2>
        <dl className="mob-kv">
          <div><dt>配对时间</dt><dd>{device.pairedAt ? time(device.pairedAt) : '—'}</dd></div>
          <div><dt>凭证到期</dt><dd>{time(device.expiresAt)}</dd></div>
        </dl>
        <button type="button" className="mob-danger" disabled={busy} onClick={() => void revoke()}><Unplug size={15} />{busy ? '正在撤销…' : '撤销这台设备'}</button>
        <p className="mob-hint">撤销后本机立即失去访问权限，电脑端需重新生成配对码。</p>
      </div>}

      {page === 'appearance' && <div className="mob-settings-card">
        <h2>主题</h2>
        <div className="mob-seg" role="radiogroup" aria-label="外观">
          {([['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']] as const).map(([value, label]) => <button
            type="button" key={value} role="radio" aria-checked={mode === value}
            className={mode === value ? 'active' : ''} onClick={() => onMode(value)}
          >{label}</button>)}
        </div>
        <p className="mob-hint">与桌面共用同一份外观设置。</p>
      </div>}

      {page === 'notifications' && <MobilePushSettings token={token} onToast={onToast} />}
      {page === 'capabilities' && <MobileCapabilities token={token} onToast={onToast} />}

      {page === 'update' && <div className="mob-settings-card">
        <h2>版本</h2>
        <dl className="mob-kv">
          <div><dt>页面版本</dt><dd>v{__APP_VERSION__}</dd></div>
          <div><dt>Android 壳</dt><dd>{android ? `v${shellVersion(bridge) || '未知'}` : '浏览器 / PWA'}</dd></div>
        </dl>
        <button type="button" className="mob-secondary" onClick={() => window.location.reload()}><RefreshCw size={15} />刷新页面</button>
      </div>}

      {page === 'signout' && <div className="mob-settings-card">
        <h2>退出当前设备</h2>
        <p>只清除本机凭证，电脑端的设备仍然有效。</p>
        <button type="button" className="mob-secondary" onClick={onSignOut}><LogOut size={15} />退出登录</button>
      </div>}

      <p className="mob-note"><ShieldCheck size={13} />可为会话选择 Lagent 模型与各 Agent 思考强度；仍不能管理凭据、策略或项目。</p>
    </section>;
  }
  const entries: { page: MePage; label: string; hint: string; icon: React.ReactNode }[] = [
    { page: 'account', label: '账户与设备', hint: device.name || '我的手机', icon: <Smartphone size={18} /> },
    { page: 'appearance', label: '外观', hint: mode === 'dark' ? '深色' : mode === 'light' ? '浅色' : '跟随系统', icon: <Palette size={18} /> },
    { page: 'notifications', label: '通知与推送', hint: '后台提醒与订阅', icon: <Bell size={18} /> },
    { page: 'capabilities', label: '能力', hint: '工具与插件市场', icon: <Sparkles size={18} /> },
    { page: 'update', label: '更新', hint: `页面 v${__APP_VERSION__}`, icon: <RefreshCw size={18} /> },
    { page: 'signout', label: '退出登录', hint: '只清除本机凭证', icon: <LogOut size={18} /> }
  ];
  return <section className="mob-page mob-me">
    <h1>我的</h1>
    <div className="mob-me-list">{entries.map(entry => <button type="button" key={entry.page} className="mob-me-row" onClick={() => onOpenPage(entry.page)}>
      <span className="mob-me-icon" aria-hidden="true">{entry.icon}</span>
      <span className="mob-me-main"><strong>{entry.label}</strong><small>{entry.hint}</small></span>
      <ChevronRight size={16} />
    </button>)}</div>
    <p className="mob-note"><ShieldCheck size={13} />可为会话选择 Lagent 模型与各 Agent 思考强度；仍不能管理凭据、策略或项目。</p>
  </section>;
}

function ConversationHistory({ conversations, projects, loading, onOpen, onBack }: {
  conversations: NonNullable<MobileBootstrap['conversations']>; projects: NonNullable<MobileBootstrap['projects']>;
  loading: boolean; onOpen: (id: string) => void; onBack: () => void;
}) {
  const groups = groupConversationsByWorkspace(conversations, projects);
  return <section className="mob-page mob-history">
    <button type="button" className="mob-back" onClick={onBack}><ArrowLeft size={16} />返回</button>
    <h1>全部对话</h1>
    {loading && !conversations.length ? <p className="mob-loading"><RefreshCw size={16} className="mob-spin" />正在载入会话…</p>
      : groups.length ? groups.map(group => <section className="mob-history-group" key={group.label}>
        <p className="mob-drawer-group">{group.label}</p>
        <div className="mob-conv-list">{group.items.map(item => <button type="button" key={item.id} className="mob-conv-row" onClick={() => onOpen(item.id)}>
          <span className={`mob-dot mob-dot-${item.status}`} aria-hidden="true" />
          <span className="mob-conv-main">
            <strong className="mob-conv-title">{item.title || item.lastPrompt || '新对话'}</strong>
            <span className="mob-conv-meta"><time>{time(item.updatedAt)}</time></span>
          </span>
          <ChevronRight size={15} />
        </button>)}</div>
      </section>) : <p className="mob-hint">还没有会话。发出第一条消息就会创建。</p>}
  </section>;
}

function SettingsView({ device, theme, onTheme, onSignOut, token, onToast }: { device: MobileDevice; theme: string; onTheme: () => void; onSignOut: () => void; token: string; onToast: (message: string, error?: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const revoke = async () => {
    if (busy) return;
    setBusy(true);
    try { await mobileRequest(`/devices/${encodeURIComponent(device.deviceId)}`, device.deviceToken, { method: 'DELETE' }); } catch { /* 本地仍退出。 */ }
    finally { setBusy(false); onSignOut(); }
  };
  return <section className="mob-page">
    <p className="mob-kicker">偏好</p><h1>设置</h1>
    <div className="mob-settings-card">
      <h2>{device.name || '我的手机'}</h2>
      <p>已与电脑端指挥台配对。设备凭证只保存在本机浏览器。</p>
      <p className="mob-hint">凭证有效期至 {time(device.expiresAt)}</p>
      <button type="button" className="mob-secondary" onClick={onTheme}>{theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}{theme === 'dark' ? '切换到浅色' : '切换到深色'}</button>
    </div>
    <MobilePushSettings token={token} onToast={onToast} />
    <MobileCapabilities token={token} onToast={onToast} />
    <div className="mob-settings-card">
      <h2>撤销这台设备</h2>
      <p>撤销后手机立即失去访问权限，需在电脑端重新生成配对码。</p>
      <button type="button" className="mob-danger" disabled={busy} onClick={() => void revoke()}><Unplug size={15} />{busy ? '正在撤销…' : '撤销并退出'}</button>
    </div>
    <p className="mob-note"><ShieldCheck size={13} />可为会话选择 Lagent 模型与各 Agent 思考强度；仍不能管理凭据、策略或项目。</p>
  </section>;
}
