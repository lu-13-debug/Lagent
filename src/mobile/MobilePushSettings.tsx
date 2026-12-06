import { useEffect, useState } from 'react';
import { Bell, BellOff } from 'lucide-react';
import { mobileApi } from './mobile-api';
import { currentSubscription, disablePush, enablePush, notificationPermission, pushSupported } from './push';

// P1-3：手机端后台通知开关。订阅成功后，注意力通知会同时走 Web Push。
export function MobilePushSettings({ token, onToast }: { token: string; onToast: (message: string, error?: boolean) => void }) {
  const [supported] = useState(() => pushSupported());
  const [enabled, setEnabled] = useState(false);
  const [permission, setPermission] = useState(() => notificationPermission());
  const [busy, setBusy] = useState(false);
  const [serverEnabled, setServerEnabled] = useState(true);
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = (navigator as unknown as { standalone?: boolean }).standalone === true || (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches);
  const iosNeedsInstall = ios && !standalone;

  useEffect(() => {
    let cancelled = false;
    void currentSubscription().then(subscription => { if (!cancelled) setEnabled(Boolean(subscription)); });
    void mobileApi.pushConfig(token)
      .then(config => { if (!cancelled) setServerEnabled(config.enabled); })
      .catch(() => { /* 旧服务没有推送接口时保持隐藏说明。 */ });
    return () => { cancelled = true; };
  }, [token]);

  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (enabled) {
        const endpoint = await disablePush();
        if (endpoint) await mobileApi.pushUnsubscribe(token, endpoint).catch(() => { /* 服务端清理失败不影响本地退订。 */ });
        setEnabled(false);
        onToast('已关闭后台通知');
      } else {
        const config = await mobileApi.pushConfig(token);
        if (!config.enabled) throw new Error('服务端已关闭 Web Push（LAGENT_WEB_PUSH=0）');
        const subscription = await enablePush(config.publicKey);
        await mobileApi.pushSubscribe(token, subscription.toJSON());
        setEnabled(true);
        setPermission(notificationPermission());
        onToast('已开启后台通知');
      }
    } catch (error) {
      setPermission(notificationPermission());
      onToast(error instanceof Error ? error.message : '设置后台通知失败', true);
    } finally { setBusy(false); }
  };

  return <div className="mob-settings-card">
    <h2>{enabled ? <Bell size={16} /> : <BellOff size={16} />}后台通知</h2>
    <p>任务需要你确认、完成或失败时，即使浏览器在后台也会提醒。通知只包含标题、摘要与线程链接，不含提示词、命令原文或文件内容；可在电脑端「通知设置」里改用通用文案。</p>
    {!supported
      ? <p className="mob-hint">{iosNeedsInstall ? 'iPhone 需要先在 Safari 分享菜单选择「添加到主屏幕」，再从主屏幕图标打开 Lagent 才能开启通知。' : '当前浏览器不支持后台通知；可改用 Chrome / Edge，或把本站添加到主屏幕。'}</p>
      : permission === 'denied'
        ? <p className="mob-hint">通知权限已被浏览器拒绝。请在浏览器设置里允许本站通知后再试。</p>
        : !serverEnabled
          ? <p className="mob-hint">服务端已用 <code>LAGENT_WEB_PUSH=0</code> 关闭后台通知。</p>
          : <button type="button" className="mob-secondary" disabled={busy} onClick={() => void toggle()}>{enabled ? <BellOff size={15} /> : <Bell size={15} />}{busy ? '处理中…' : enabled ? '关闭后台通知' : '开启后台通知'}</button>}
    <p className="mob-hint">只影响这台设备与这个浏览器；撤销设备或关闭权限后，服务端会在推送失败时自动清理订阅。</p>
  </div>;
}
