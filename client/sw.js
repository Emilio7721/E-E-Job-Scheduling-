/* Service worker: offline shell cache + push notifications. */

const VERSION = '__VERSION__';
const ASSETS = ['__ASSETS__'];
const SHELL_CACHE = `ee-shell-${VERSION}`;
const ASSET_CACHE = 'ee-assets'; // file names change with their content, so this one is shared between versions
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/brand/logo.png'];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    await (await caches.open(SHELL_CACHE)).addAll(SHELL);
    const assets = await caches.open(ASSET_CACHE);
    const have = new Set((await assets.keys()).map((r) => new URL(r.url).pathname));
    await assets.addAll(ASSETS.filter((f) => !have.has(f))); // only what actually changed
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== SHELL_CACHE && key !== ASSET_CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin) return;

  // Never changes once published: straight from the phone, no request at all.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(caches.match(request).then((hit) => hit || fetch(request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(ASSET_CACHE).then((c) => c.put(request, copy)); }
      return res;
    })));
    return;
  }
  // The page itself: the network's copy when there is one, the saved one offline.
  if (request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith(fetch(request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(SHELL_CACHE).then((c) => c.put('/', copy)); }
      return res;
    }).catch(() => caches.match('/')));
    return;
  }
  if (SHELL.includes(url.pathname)) event.respondWith(caches.match(request).then((hit) => hit || fetch(request)));
});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data.json(); } catch { data = { title: 'E&E Scheduling', body: event.data?.text() || '' }; }
  event.waitUntil(
    self.registration.showNotification(data.title || 'E&E Scheduling', {
      body: data.body || '',
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      tag: data.tag,
      data: { url: data.url || '/' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url || '/';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      for (const win of wins) {
        if (new URL(win.url).origin === self.location.origin) {
          win.navigate(url);
          return win.focus();
        }
      }
      return clients.openWindow(url);
    })
  );
});
