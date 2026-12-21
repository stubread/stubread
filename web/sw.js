// Stubread service worker: shows a notification when a watched token's control changes, opens its receipt on tap.
// No caching, no fetch handling: pages always come from the network.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch {}
  const msg = { type: 'stubread:push', title: String(d.title || 'Stubread: control changed'), body: String(d.body || 'A token you watch changed. Tap for the receipt.'), url: String(d.url || '/') };
  e.waitUntil(Promise.all([
    self.registration.showNotification(msg.title, { body: msg.body, icon: '/img/logo-glass-192.png', tag: String(d.tag || 'stubread'), renotify: true, data: { url: msg.url } }),
    // an open Stubread tab hears it too, so it can refresh its lists
    self.clients.matchAll({ type: 'window' }).then((wins) => wins.forEach((w) => w.postMessage(msg))),
  ]));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', self.location.origin);
  if (url.origin !== self.location.origin) return; // only our own pages
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
    for (const w of wins) if (w.url === url.href && 'focus' in w) return w.focus();
    return self.clients.openWindow(url.href);
  }));
});
