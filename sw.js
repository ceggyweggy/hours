// Uses the newest version when online and the saved copy when offline or slow.
const CACHE = 'hours-v2';
const FILES = ['./', 'index.html', 'style.css', 'logic.js', 'alerts.js', 'app.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  // Only this app's caches: other apps on the same github.io address share the list.
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('hours-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  const url = e.request.url.split('?')[0]; // opening from an alert adds ?alert=
  const fresh = fetch(url, { cache: 'no-cache' }).then(async r => {
    if (r.ok) await (await caches.open(CACHE)).put(url, r.clone());
    return r;
  });
  e.waitUntil(fresh.catch(() => {}));
  e.respondWith((async () => {
    const saved = await (await caches.open(CACHE)).match(url);
    if (!saved) return fresh;
    const slow = new Promise(res => setTimeout(() => res(saved), 2000));
    return Promise.race([fresh.then(r => r.ok ? r : saved).catch(() => saved), slow]);
  })());
});

// ---------- alerts ----------
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data.json(); } catch { /* iPhone needs a notification for every push, so show a plain one */ }
  e.waitUntil(self.registration.showNotification(m.title || 'Hours', { body: m.body || '', icon: 'icon-192.png', tag: m.type || 'hours', data: { alert: m.type, at: m.at } }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const { alert, at } = e.notification.data || {};
  e.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (!open) return self.clients.openWindow(new URL(`./?alert=${alert}&at=${at}`, self.registration.scope));
    open.postMessage({ alert, at });
    return open.focus();
  })());
});
