/* Lagent PWA Service Worker（P1-3）：只处理推送与通知点击，不拦截页面请求、不做离线缓存。 */
self.addEventListener('install', () => { self.skipWaiting(); });
self.addEventListener('activate', event => { event.waitUntil(self.clients.claim()); });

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
