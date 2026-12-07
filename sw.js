// Offline app shell. API calls and thumbnails always go to the network.
const CACHE = 'sift-v3';
const SHELL = [
  './', 'index.html', 'styles/app.css', 'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png',
  'src/app/main.js', 'src/app/store.js', 'src/app/sync.js', 'src/app/player.js', 'src/api/youtube.js', 'src/import/takeout.js', 'src/import/zip.js',
  'src/core/ai-detect.js', 'src/core/filter.js', 'src/core/profile.js', 'src/core/quality.js', 'src/core/rank.js', 'src/core/text.js', 'src/core/time.js', 'src/core/vetting.js',
];
self.addEventListener('install', (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== 'GET') return;
  // Network first so updates arrive at once; the cache is for offline use.
  e.respondWith(fetch(e.request).then((res) => {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
