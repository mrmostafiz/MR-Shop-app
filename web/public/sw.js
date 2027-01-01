const CACHE_NAME = 'mr-shop-shell-v1.9.12-r3';
const BASE_PATH = new URL(self.registration.scope).pathname.replace(/\/?$/, '/');
const INDEX_URL = `${BASE_PATH}index.html`;
const MANIFEST_URL = `${BASE_PATH}manifest.webmanifest`;
const ICON_URL = `${BASE_PATH}icon.svg`;
const SW_URL = `${BASE_PATH}sw.js`;
const ASSETS_PREFIX = `${BASE_PATH}assets/`;
const SHELL_ASSETS = [BASE_PATH, INDEX_URL, ICON_URL, MANIFEST_URL];
const NETWORK_FIRST_PATHS = new Set([BASE_PATH, INDEX_URL, MANIFEST_URL]);

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => undefined)
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === SW_URL) return;

  if (req.mode === 'navigate' || NETWORK_FIRST_PATHS.has(url.pathname)) {
    const cacheKey = req.mode === 'navigate' ? INDEX_URL : req;
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.status === 200) {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, clone)).catch(() => undefined);
          }
          return res;
        })
        .catch(() => caches.match(cacheKey))
    );
    return;
  }

  if (url.pathname.startsWith(ASSETS_PREFIX)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res && res.status === 200) {
              cache.put(req, res.clone()).catch(() => undefined);
            }
            return res;
          });
        })
      )
    );
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => undefined);
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
