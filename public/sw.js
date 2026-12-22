/* Lagent PWA Service Worker（P1-3 推送 + WP24 离线壳）：只缓存移动页面壳与静态资源，不缓存 /api 数据。 */
const SHELL_CACHE = 'lagent-shell-v4';
const SHELL_URLS = ['/m', '/mobile-manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon-512-maskable.png'];
const OFFLINE_HTML = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="theme-color" content="#F5F7F9"><title>Lagent 离线</title><style>:root{--bg:#f5f7f9;--surface:#ffffff;--ink:#141c24;--ink-2:#3a4956;--muted:#5e6e7c;--line:#cfd9e1;--accent:#2c628a;--on-accent:#ffffff;--tint-1:#e7edf1}@media(prefers-color-scheme:dark){:root{--bg:#0a1117;--surface:#111a22;--ink:#eaf1f6;--ink-2:#bccbd6;--muted:#91a5b4;--line:#324250;--accent:#7db8e0;--on-accent:#0a2538;--tint-1:#18252f}}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;padding:calc(24px + env(safe-area-inset-top)) 16px 32px}main{max-width:460px;margin:0 auto;display:grid;gap:24px}header{display:flex;align-items:center;gap:8px;font-weight:600}.mark{position:relative;width:22px;height:22px;border-radius:8px;background:var(--accent)}.mark::after{content:"";position:absolute;inset:7px;border-radius:4px;background:var(--bg)}h1{margin:0;font-size:24px;line-height:1.25;letter-spacing:-.02em}.card{border:1px solid var(--line);border-radius:16px;background:var(--surface);padding:16px;display:grid;gap:12px}p{margin:0;color:var(--ink-2)}.meta{font-family:ui-monospace,"SFMono-Regular",Consolas,monospace;font-variant-numeric:tabular-nums;font-size:13px;color:var(--muted)}.bar{display:flex;flex-wrap:wrap;gap:12px}a{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 16px;border-radius:12px;background:var(--accent);color:var(--on-accent);text-decoration:none;font-weight:500}</style></head><body><main><header><span class="mark" aria-hidden="true"></span>Lagent</header><h1>当前处于离线状态</h1><section class="card"><p>页面壳已缓存，但网络暂时不可用。重新联网后可继续查看会话、批准与派活。</p><p>离线速记会先保存在本机，联网后自动同步。</p><p class="meta">恢复网络后自动重连</p></section><div class="bar"><a href="/m">重试打开 Lagent</a></div></main></body></html>';

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await Promise.allSettled(SHELL_URLS.map(url => cache.add(url)));
    self.skipWaiting();
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key !== SHELL_CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // 接口数据一律走网络，不进入离线缓存；离线写入由客户端本地队列负责。
  if (url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok && url.pathname === '/m') {
          const cache = await caches.open(SHELL_CACHE);
          cache.put('/m', response.clone());
        }
        return response;
      } catch {
        const cached = await caches.match('/m');
        if (cached) return cached;
        return new Response(OFFLINE_HTML, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
    })());
    return;
  }
  if (url.pathname.startsWith('/assets/') || SHELL_URLS.includes(url.pathname) || url.pathname.startsWith('/brands/')) {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL_CACHE);
      const cached = await cache.match(request);
      const network = fetch(request).then(response => {
        if (response.ok) cache.put(request, response.clone());
        return response;
      }).catch(() => null);
      return cached || (await network) || Response.error();
    })());
  }
});

self.addEventListener('push', event => {
  let data = {};
  try { data = event.data?.json() || {}; } catch { data = {}; }
  const title = typeof data.title === 'string' && data.title ? data.title : 'Lagent';
  const body = typeof data.body === 'string' && data.body ? data.body : '有新的进展';
  const url = typeof data.url === 'string' && data.url.startsWith('/') ? data.url : '/m';
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    // 同一线程复用 tag，避免「需要你 → 完成」连发时堆一屏；失败与待确认仍会重新提醒。
    tag: data.threadId ? `lagent-thread-${data.threadId}` : 'lagent',
    renotify: false,
    data: { url, threadId: data.threadId || '' }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = event.notification.data?.url || '/m';
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      try { if ('navigate' in client) await client.navigate(url); } catch { /* 导航失败时退回聚焦。 */ }
      try { client.postMessage({ type: 'lagent-open', url }); } catch { /* 旧客户端不支持消息。 */ }
      return client.focus();
    }
    return self.clients.openWindow(url);
  })());
});
