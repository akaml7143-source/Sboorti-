const CACHE_NAME = 'sboorti-beautiful-v3';
const APP_FILES = [
  './',
  './index.html',
  './styles.css',
  './fonts.css',
  './fonts/naskh.woff2',
  './fonts/ruqaa.woff2',
  './fonts/thuluth.woff2',
  './fonts/diwani.woff2',
  './fonts/nastaliq.woff2',
  './fonts/kufi.woff2',
  './fonts/maghribi.woff2',
  './app.js',
  './pdf-tools.js',
  './pdf.worker.min.mjs',
  './manifest.webmanifest'
];
self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request).then((response) => {
    if (response && response.ok) {
      const copy = response.clone();
      caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
    }
    return response;
  }).catch(() => caches.match('./index.html'))));
});
