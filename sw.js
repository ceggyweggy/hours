// Uses the newest version when online and the saved copy when offline or slow.
const CACHE = 'hours-v1';
const FILES = ['./', 'index.html', 'style.css', 'logic.js', 'app.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  // Only this app's caches: other apps on the same github.io address share the list.
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('hours-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  const fresh = fetch(e.request.url, { cache: 'no-cache' }).then(async r => {
    if (r.ok) await (await caches.open(CACHE)).put(e.request.url, r.clone());
    return r;
  });
  e.waitUntil(fresh.catch(() => {}));
  e.respondWith((async () => {
    const saved = await (await caches.open(CACHE)).match(e.request.url, { ignoreSearch: true });
    if (!saved) return fresh;
    const slow = new Promise(res => setTimeout(() => res(saved), 2000));
    return Promise.race([fresh.then(r => r.ok ? r : saved).catch(() => saved), slow]);
  })());
});
