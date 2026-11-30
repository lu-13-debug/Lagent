// P1-3：浏览器端 Web Push 订阅。只负责拿订阅与注册 Service Worker；
// VAPID 公钥与订阅记录由服务端管理，通知内容不含提示词或命令原文。
export function pushSupported() {
  return typeof window !== 'undefined'
    && typeof navigator !== 'undefined'
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && 'Notification' in window;
}

export function notificationPermission() {
  return typeof Notification === 'undefined' ? 'denied' : Notification.permission;
}

// applicationServerKey 必须是 Uint8Array；base64url 补齐到 4 的倍数再解码。
export function urlBase64ToUint8Array(value: string) {
  const padding = '='.repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++) output[index] = raw.charCodeAt(index);
  return output;
}

async function registration() {
  const existing = await navigator.serviceWorker.getRegistration('/');
  if (existing) return existing;
  return navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
}

export async function currentSubscription() {
  if (!pushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    return (await reg?.pushManager.getSubscription()) || null;
  } catch { return null; }
}

export async function enablePush(publicKey: string) {
  if (!pushSupported()) throw new Error('当前浏览器不支持后台通知；iPhone 需要先「添加到主屏幕」再打开。');
  if (!publicKey) throw new Error('服务端尚未生成推送密钥');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('通知权限未开启，请在浏览器设置里允许');
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const existing = await reg.pushManager.getSubscription();
  if (existing) return existing;
  return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) });
}

export async function disablePush() {
  const subscription = await currentSubscription();
  if (!subscription) return null;
  try { await subscription.unsubscribe(); } catch { /* 取消失败时仍返回端点，让服务端清理。 */ }
  return subscription.endpoint;
}
