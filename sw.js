const CACHE_NAME = 'dividend-temp-v1.4.1';
const STATIC_ASSETS = [
  './',
  './index.html',
  './styles.css?v=1.4.1',
  './manifest.webmanifest',
  './js/engine.js?v=1.4.1',
  './js/motion.js?v=1.4.1',
  './js/charts.js?v=1.4.1',
  './js/constituents.js?v=1.4.1',
  './js/soe.js?v=1.4.1',
  './js/app.js?v=1.4.1',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        STATIC_ASSETS.map((url) =>
          fetch(new Request(url, { cache: 'reload' }))
            .then((resp) => (resp && resp.ok ? cache.put(url, resp) : null))
            .catch(() => null)
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;

  // 1. 行情、成分股与国央企 JSON：始终走网络优先（no-store），离线再兜底缓存
  if (
    url.pathname.includes('dashboard_data.json') ||
    url.pathname.includes('soe_constituents.json') ||
    url.pathname.includes('constituents.json')
  ) {
    const cacheKey = url.pathname.includes('soe_constituents.json')
      ? './data/soe_constituents.json'
      : url.pathname.includes('constituents.json')
        ? './data/constituents.json'
        : './data/dashboard_data.json';
    event.respondWith(
      fetch(event.request, { cache: 'no-store' })
        .then((resp) => {
          if (resp && resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, clone));
          }
          return resp;
        })
        .catch(() => caches.match(cacheKey))
    );
    return;
  }

  // 2. 图标资源：缓存优先（极少变化）
  if (url.pathname.includes('/icons/')) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((resp) => {
          if (resp && resp.ok) {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return resp;
        });
      })
    );
    return;
  }

  // 3. HTML / CSS / JS：网络优先（no-cache 走轻量 ETag 304 校验），确保每次发版立刻生效、离线无缝兜底
  event.respondWith(
    fetch(event.request, { cache: 'no-cache' })
      .then((resp) => {
        if (resp && resp.ok) {
          const clone = resp.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return resp;
      })
      .catch(() => caches.match(event.request))
  );
});
