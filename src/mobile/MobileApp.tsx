import { useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck, X } from 'lucide-react';
import { checkMobileUpdate, checkShellUpdate, isAndroidShell, shellVersion } from './mobile-update';
import { MobileHome } from './MobileHome';
import type { MobileDevice } from './types';

const DEVICE_KEY = 'lagent:mobile:device:v1';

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
    <button type="button" className="mob-update-close" aria-label="稍后提醒" onClick={() => setHidden(true)}><X size={16} /></button>
  </div>;
  if (!version) return null;
  return <div className="mob-update" role="status">
    <span>Lagent {version} 已发布</span>
    <button type="button" className="mob-update-action" onClick={() => window.location.reload()}>刷新使用</button>
    <button type="button" className="mob-update-close" aria-label="稍后提醒" onClick={() => setHidden(true)}><X size={16} /></button>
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
    <section className="mob-pair-card">
      <p className="mob-kicker">远程指挥</p>
      <h1>手机指挥尚未启用</h1>
      <p>请在电脑端启用 Work 指挥服务后再打开本页。云端账号版默认提供此能力。</p>
      <p className="mob-hint"><ShieldCheck size={14} />本地服务默认启用；若被显式关闭，请设置 <code>LAGENT_WORK_ENABLED=1</code> 后重启。</p>
    </section>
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
