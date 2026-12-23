const CACHE_NAME = 'powerlog-v11';
const STATIC_ASSETS = ['/', '/manifest.json', '/sql-wasm.wasm', '/icon-192.png', '/icon-512.png'];

// Install: cache shell
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS))
  );
  self.skipWaiting();
});

// Activate: clean old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  const url = new URL(event.request.url);

  if (
    url.origin !== self.location.origin ||
    url.pathname === '/api' ||
    url.pathname.startsWith('/api/') ||
    url.pathname === '/auth' ||
    url.pathname.startsWith('/auth/') ||
    url.pathname === '/ai' ||
    url.pathname.startsWith('/ai/') ||
    event.request.headers.has('authorization') ||
    event.request.headers.has('range')
  ) {
    return;
  }

  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          const cacheControl = (response.headers.get('cache-control') || '').toLowerCase();

          if (
            response.ok &&
            response.type === 'basic' &&
            !/\b(no-store|private)\b/.test(cacheControl)
          ) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put('/', clone)).catch(() => {});
          }

          return response;
        })
        .catch(() =>
          caches.match('/').then(
            (cached) =>
              cached ||
              new Response('Offline', {
                status: 503,
                headers: { 'Content-Type': 'text/plain; charset=utf-8' },
              })
          )
        )
    );
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const cacheControl = (response.headers.get('cache-control') || '').toLowerCase();

        if (
          response.ok &&
          response.status === 200 &&
          response.type === 'basic' &&
          !/\b(no-store|private)\b/.test(cacheControl)
        ) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone)).catch(() => {});
        }

        return response;
      })
      .catch(() =>
        caches.match(event.request).then((cached) => cached || Response.error())
      )
  );
});
