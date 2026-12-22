import { useState } from 'react';
import {
  ArrowLeft, Bell, Bot, ChevronRight, CloudOff, Download, FolderKanban, LogOut, RefreshCw, ShieldCheck,
  Smartphone, SunMoon, Wrench
} from 'lucide-react';
import { ConfirmSheet } from './components/MobileUi';
import { isAgentKind, time } from './display';
import { mobileRequest } from './mobile-api';
import { readOfflineQueue } from './mobile-offline';
import { useTheme, type ThemeMode } from './mobile-theme';
import { checkShellUpdate, isAndroidShell, shellVersion } from './mobile-update';
import { MobileAgents } from './MobileAgents';
import { MobileCapabilities } from './MobileCapabilities';
import { MobilePushSettings } from './MobilePushSettings';
import { MobileProjects } from './MobileProjects';
import { OfflineCapturesPage } from './OfflineCapturesPage';
import type { MePage as MePageId } from './mobile-navigation';
import type { MobileBootstrap, MobileDevice } from './types';

const THEME_LABELS: Record<ThemeMode, string> = { light: '浅色', dark: '深色', system: '跟随系统' };

function SubPage({ title, online, onBack, children }: { title: string; online: boolean; onBack: () => void; children: React.ReactNode }) {
  return <section className="mob-page mob-me mob-me-sub" aria-label={title}>
    <div className="mob-me-sub-head">
      <button type="button" className="mob-back mob-me-back-row" onClick={onBack}><ArrowLeft size={16} />返回</button>
      <span className={`mob-online${online ? ' is-online' : ''}`}><i className="online-dot" aria-hidden="true" />{online ? '在线' : '重连中'}</span>
    </div>
    <h1>{title}</h1>
    {children}
  </section>;
}

export function MePage({ token, device, bootstrap, online, mePage, projectId, onOpenPage, onOpenProject, onProjectBack, onBack, onSignOut, onOpenTicket, onStartAgent, onToast, refreshKey }: {
  token: string;
  device: MobileDevice;
  bootstrap: MobileBootstrap | null;
  online: boolean;
  mePage: MePageId;
  projectId: string;
  onOpenPage: (page: MePageId) => void;
  onOpenProject: (id: string) => void;
  onProjectBack: () => void;
  onBack: () => void;
  onSignOut: () => void;
  onOpenTicket: (id: string) => void;
  onStartAgent: (agentId: string) => void;
  onToast: (message: string, error?: boolean) => void;
  refreshKey: number;
}) {
  const { mode, setMode } = useTheme();
  const [offlineCount] = useState(() => readOfflineQueue().length);
  const agents = bootstrap?.agents || [];
  const allowed = bootstrap?.policy?.allowedExecutors || [];
  const agentList = agents.filter(agent => agent.id !== 'model' && isAgentKind(agent.kind) && (!allowed.length || allowed.includes(agent.id)));
  const availableAgents = agentList.filter(agent => agent.status === 'available').length;

  if (mePage === 'agents') {
    return <MobileAgents agents={agents} allowed={allowed} tickets={bootstrap?.tickets || []} online={online} onOpenTicket={onOpenTicket} onStart={onStartAgent} onBack={onBack} />;
  }
  if (mePage === 'projects') {
    return <MobileProjects
      token={token} projectId={projectId} projects={bootstrap?.projects || []} agents={agents} online={online}
      onOpenProject={onOpenProject} onProjectBack={onProjectBack} onBack={onBack}
    />;
  }
  if (mePage === 'capabilities') {
    return <SubPage online={online} title="能力与市场" onBack={onBack}>
      <p className="mob-page-sub">工具开关与配置档在手机和电脑之间共用。可为会话选择 Lagent 模型与各 Agent 思考强度；仍不能管理凭据、策略或项目。</p>
      <MobileCapabilities token={token} onToast={onToast} />
    </SubPage>;
  }
  if (mePage === 'notifications') {
    return <SubPage online={online} title="通知与推送" onBack={onBack}>
      <MobilePushSettings token={token} onToast={onToast} />
    </SubPage>;
  }
  if (mePage === 'offline') {
    return <SubPage online={online} title="离线速记" onBack={onBack}>
      <OfflineCapturesPage token={token} onToast={onToast} />
    </SubPage>;
  }
  if (mePage === 'appearance') {
    const options: ThemeMode[] = ['light', 'dark', 'system'];
    return <SubPage online={online} title="外观" onBack={onBack}>
      <div className="mob-settings-card">
        <h2><SunMoon size={16} />主题</h2>
        <p>选择浅色、深色或跟随系统。切换后立即生效，并在下次打开时保持。</p>
        <div className="mob-effort-row" role="radiogroup" aria-label="主题">
          {options.map(option => <button
            type="button" key={option} role="radio" aria-checked={mode === option}
            className={mode === option ? 'active' : ''} onClick={() => setMode(option)}
          >{THEME_LABELS[option]}</button>)}
        </div>
      </div>
    </SubPage>;
  }
  if (mePage === 'update') {
    const shell = shellVersion(window.LagentShell);
    const apk = checkShellUpdate(shell, __MOBILE_VERSION__, __MOBILE_APK_URL__);
    const android = isAndroidShell(navigator.userAgent, window.LagentShell);
    return <SubPage online={online} title="更新" onBack={onBack}>
      <div className="mob-settings-card">
        <h2><RefreshCw size={16} />版本</h2>
        <dl className="mob-kv">
          <div><dt>页面版本</dt><dd className="mob-num">v{__APP_VERSION__}</dd></div>
          <div><dt>Android 外壳</dt><dd className="mob-num">{shell ? `v${shell}` : '浏览器 / PWA'}</dd></div>
          <div><dt>运行方式</dt><dd>{android ? 'Android 外壳' : '浏览器 / 应用内网页'}</dd></div>
        </dl>
        <div className="mob-me-actions">
          <button type="button" className="mob-secondary" onClick={() => window.location.reload()}><RefreshCw size={15} />刷新页面</button>
          {apk && <a className="mob-primary" href={apk.apk}><Download size={15} />下载 Lagent {apk.version}</a>}
        </div>
        <p className="mob-hint">页面随云端发布，刷新即可得到最新版本；Android 外壳是独立安装包，需要单独安装。</p>
      </div>
    </SubPage>;
  }
  if (mePage === 'signout') {
    return <SubPage online={online} title="退出登录" onBack={onBack}>
      <div className="mob-settings-card">
        <h2><LogOut size={16} />退出这台手机</h2>
        <p>只清除本机保存的设备凭证，不会撤销设备。下次打开需要重新输入配对码。</p>
        <button type="button" className="mob-danger" onClick={onSignOut}>退出登录</button>
      </div>
    </SubPage>;
  }
  if (mePage === 'account') {
    return <AccountPage token={token} device={device} online={online} onSignOut={onSignOut} onToast={onToast} onBack={onBack} />;
  }

  return <section className="mob-page mob-me" aria-label="我的">
    <div className="mob-me-card">
      <div className="mob-me-device">
        <span className="mob-me-device-icon" aria-hidden="true"><Smartphone size={20} /></span>
        <div className="mob-me-device-main">
          <strong>{device.name || '我的手机'}</strong>
          <span>{online ? '在线' : '重连中'} · 到期 <span className="mob-num">{time(device.expiresAt)}</span></span>
        </div>
      </div>
      <div className="mob-me-actions">
        <button type="button" className="mob-secondary mob-btn-sm" onClick={() => onOpenPage('account')}>账户与设备</button>
      </div>
    </div>
    <div className="mob-me-group">
      <button type="button" className="mob-me-row" onClick={() => onOpenPage('appearance')}>
        <span className="mob-me-icon" aria-hidden="true"><SunMoon size={20} /></span>
        <span className="mob-me-main"><strong>外观</strong><small>浅色、深色或跟随系统</small></span>
        <span className="mob-me-value">{THEME_LABELS[mode]}</span>
        <ChevronRight size={18} />
      </button>
      <button type="button" className="mob-me-row" onClick={() => onOpenPage('notifications')}>
        <span className="mob-me-icon" aria-hidden="true"><Bell size={20} /></span>
        <span className="mob-me-main"><strong>通知与推送</strong><small>任务需要你时在后台提醒</small></span>
        <ChevronRight size={18} />
      </button>
      <button type="button" className="mob-me-row" onClick={() => onOpenPage('agents')}>
        <span className="mob-me-icon" aria-hidden="true"><Bot size={20} /></span>
        <span className="mob-me-main"><strong>Agents</strong><small>电脑端已启用的执行者</small></span>
        <span className="mob-me-value"><span className="mob-num">{availableAgents}/{agentList.length}</span> 可用</span>
        <ChevronRight size={18} />
      </button>
      <button type="button" className="mob-me-row" onClick={() => onOpenPage('projects')}>
        <span className="mob-me-icon" aria-hidden="true"><FolderKanban size={20} /></span>
        <span className="mob-me-main"><strong>项目与工作区</strong><small>Project Bible、项目记忆与会话设置（只读）</small></span>
        <span className="mob-me-value mob-num">{(bootstrap?.projects || []).length}</span>
        <ChevronRight size={18} />
      </button>
      <button type="button" className="mob-me-row" onClick={() => onOpenPage('capabilities')}>
        <span className="mob-me-icon" aria-hidden="true"><Wrench size={20} /></span>
        <span className="mob-me-main"><strong>能力与市场</strong><small>工具开关与配置档</small></span>
        <ChevronRight size={18} />
      </button>
      <button type="button" className="mob-me-row" onClick={() => onOpenPage('offline')}>
        <span className="mob-me-icon" aria-hidden="true"><CloudOff size={20} /></span>
        <span className="mob-me-main"><strong>离线速记</strong><small>本机队列与同步</small></span>
        <span className="mob-me-value mob-num">{offlineCount}</span>
        <ChevronRight size={18} />
      </button>
      <button type="button" className="mob-me-row" onClick={() => onOpenPage('update')}>
        <span className="mob-me-icon" aria-hidden="true"><RefreshCw size={20} /></span>
        <span className="mob-me-main"><strong>更新</strong><small>页面与外壳版本</small></span>
        <span className="mob-me-value mob-num">v{__APP_VERSION__}</span>
        <ChevronRight size={18} />
      </button>
    </div>
    <div className="mob-me-group">
      <button type="button" className="mob-me-row is-danger" onClick={() => onOpenPage('signout')}>
        <span className="mob-me-icon" aria-hidden="true"><LogOut size={20} /></span>
        <span className="mob-me-main"><strong>退出登录</strong><small>只清除本机凭证，不撤销设备</small></span>
        <ChevronRight size={18} />
      </button>
    </div>
    <p className="mob-note"><ShieldCheck size={14} />手机端只读查看项目；凭据、策略与项目编辑仍在电脑端管理。</p>
  </section>;
}

function AccountPage({ token, device, online, onSignOut, onToast, onBack }: {
  token: string;
  device: MobileDevice;
  online: boolean;
  onSignOut: () => void;
  onToast: (message: string, error?: boolean) => void;
  onBack: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const revoke = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await mobileRequest(`/devices/${encodeURIComponent(device.deviceId)}`, token, { method: 'DELETE' });
      setConfirming(false);
      onToast('设备已撤销');
      onSignOut();
    } catch (cause) {
      onToast((cause as Error).message || '撤销设备失败，请稍后再试', true);
    } finally { setBusy(false); }
  };
  return <SubPage online={online} title="账户与设备" onBack={onBack}>
    <div className="mob-settings-card">
      <h2><Smartphone size={16} />这台设备</h2>
      <dl className="mob-kv">
        <div><dt>设备名称</dt><dd>{device.name || '我的手机'}</dd></div>
        <div><dt>设备编号</dt><dd className="mob-num">{device.deviceId}</dd></div>
        <div><dt>配对时间</dt><dd className="mob-num">{time(device.pairedAt)}</dd></div>
        <div><dt>到期时间</dt><dd className="mob-num">{time(device.expiresAt)}</dd></div>
        <div><dt>连接状态</dt><dd>{online ? '在线' : '重连中'}</dd></div>
      </dl>
      <button type="button" className="mob-danger" onClick={() => setConfirming(true)}>撤销这台设备</button>
      <p className="mob-hint">撤销后这台手机立即失去访问权，需要回到电脑端重新生成配对码。</p>
    </div>
    {confirming && <ConfirmSheet
      title="撤销这台设备"
      message="撤销后这台手机将立即退出，需要重新配对才能继续使用。"
      confirmLabel="撤销设备" cancelLabel="取消" danger busy={busy}
      onConfirm={revoke} onClose={() => { if (!busy) setConfirming(false); }}
    />}
  </SubPage>;
}
