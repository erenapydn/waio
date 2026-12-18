// WAIO service worker: çevrimdışı kabuk + anlık bildirimler
const C = 'waio-v10';
self.addEventListener('install', e => {
  e.waitUntil(caches.open(C).then(c => c.addAll(['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png']).catch(() => {})));
  self.skipWaiting();
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  if (new URL(r.url).origin !== location.origin) return;
  // ağ öncelikli: güncel dosya varsa onu al, yoksa önbellekten ver
  e.respondWith(fetch(r).then(res => {
    const cp = res.clone();
    caches.open(C).then(c => c.put(r, cp));
    return res;
  }).catch(() => caches.match(r).then(m => m || caches.match('index.html'))));
});
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data.json(); } catch (_) { d = { title: 'WAIO', body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    const cl = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // uygulama açık ve görünürse uygulama kendi bildirimini gösterir
    if (cl.some(c => c.visibilityState === 'visible') && d.tag !== 'weekly') return;
    await self.registration.showNotification(d.title || 'WAIO', {
      body: d.body || '', icon: 'icons/icon-192.png', badge: 'icons/badge-96.png',
      tag: d.tag || undefined, data: { url: d.url || './' }
    });
  })());
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const u = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cl => {
    for (const c of cl) { if ('focus' in c) { if (c.navigate) c.navigate(u).catch(() => {}); return c.focus(); } }
    return self.clients.openWindow(u);
  }));
});
