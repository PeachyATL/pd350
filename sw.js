// Offline-first app shell. Bump VERSION (and APP_BUILD in app.js to the same number) when files change.
const VERSION = 'pfd-v27';
const SHELL = ['./', 'index.html', 'styles.css', 'core.js', 'app.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];

// Install: fetch every file fresh from the server (never from the browser's HTTP cache), then take over at once.
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION)
    .then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))));
  // Take control of open pages, but don't make activation wait for it: in WebKit (Safari's engine) the
  // clients.claim() promise can fail to settle, leaving the worker stuck "activating" and blocking every later update.
  self.clients.claim().catch(() => {});
});

// Network first, revalidating with the server every time (cache: 'no-cache'), so a host's caching headers
// can't serve stale files. The offline copy is only used when the network fails.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // A navigation Request can't be cloned with new options, so refetch by URL.
  const fresh = new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' });
  e.respondWith(fetch(fresh).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(VERSION).then(c => c.put(req.url, copy)); }
    return r;
  }).catch(() => caches.match(req.url, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
