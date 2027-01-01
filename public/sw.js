const CACHE_NAME = 'powerlog-v22';
const MEDIAPIPE_CACHE = 'powerlog-mediapipe-v1';
const STATIC_ASSETS = [
  '/',
  '/pwa/manifest.json?v=2',
  '/sql-wasm.wasm',
  '/pwa/apple-touch-icon.png?v=2',
  '/pwa/icon-192.png?v=2',
  '/pwa/icon-512.png?v=2',
  '/pwa/icon-maskable-512.png?v=2',
  '/pwa/favicon.svg?v=2',
  '/pwa/favicon-48.png?v=2',
];

// Helper: only allow safe, same-origin, relative paths for notification navigation.
const safeRelativeUrl = (raw) => {
  if (typeof raw !== 'string') return '/';
  if (raw.length === 0 || raw.length > 256) return '/';
  if (raw.charAt(0) !== '/') return '/';
  if (raw.charAt(1) === '/') return '/';
  if (/[\\\s\u0000-\u001f\u007f]/.test(raw)) return '/';
  return raw;
};

// Helper: convert a base64url VAPID public key to Uint8Array for pushManager.subscribe.
const urlBase64ToUint8Array = (base64String) => {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
};

// Install: cache shell. Avoid unconditional skipWaiting so an active tab does not
// swap asset caches mid-session; waiting worker activates when user triggers SKIP_WAITING.
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => Promise.allSettled(STATIC_ASSETS.map((asset) => cache.add(asset))))
  );
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (data.type === 'CLEAR_MEDIAPIPE_CACHE') {
    event.waitUntil(caches.delete(MEDIAPIPE_CACHE).catch(() => false));
  }
});

// Activate: clean old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME && k !== MEDIAPIPE_CACHE).map((k) => caches.delete(k)))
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
    url.pathname === '/cdn-cgi' ||
    url.pathname.startsWith('/cdn-cgi/') ||
    event.request.headers.has('authorization') ||
    event.request.headers.has('range')
  ) {
    return;
  }

  if (url.pathname.startsWith('/mediapipe/')) {
    event.respondWith(
      caches
        .open(MEDIAPIPE_CACHE)
        .then((cache) => cache.match(event.request))
        .then((cached) => {
          if (cached) return cached;

          return fetch(event.request).then((response) => {
            if (response.ok && response.type === 'basic') {
              const clone = response.clone();
              caches
                .open(MEDIAPIPE_CACHE)
                .then((cache) => cache.put(event.request, clone))
                .catch(() => {});
            }
            return response;
          });
        })
    );
    return;
  }

  if (url.pathname.startsWith('/_expo/static/')) {
    event.respondWith(
      caches
        .open(CACHE_NAME)
        .then((cache) => cache.match(event.request))
        .then((cached) => {
          if (cached) return cached;

          return fetch(event.request).then((response) => {
            if (response.ok && response.status === 200 && response.type === 'basic') {
              const clone = response.clone();
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put(event.request, clone))
                .catch(() => {});
            }
            return response;
          });
        })
    );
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

// Web Push: always show a notification (required on iOS Safari Web Push).
self.addEventListener('push', (event) => {
  let payload = {};

  try {
    if (event.data) {
      try {
        const parsed = event.data.json();
        payload = parsed && typeof parsed === 'object' ? parsed : {};
      } catch (jsonErr) {
        payload = { body: event.data.text() };
      }
    }
  } catch (err) {
    payload = {};
  }

  if (!payload || typeof payload !== 'object') payload = {};

  const title = typeof payload.title === 'string' && payload.title ? payload.title : 'IronBase';
  const body = typeof payload.body === 'string' ? payload.body : '';
  const url = safeRelativeUrl(payload.url || (payload.data && payload.data.url));

  const tag = typeof payload.tag === 'string' && payload.tag ? payload.tag : undefined;
  const options = {
    body,
    icon: payload.icon || '/pwa/icon-192.png?v=2',
    badge: payload.badge || '/pwa/icon-192.png?v=2',
    tag,
    renotify: Boolean(payload.renotify && tag),
    silent: Boolean(payload.silent),
    data: Object.assign(
      {},
      payload.data && typeof payload.data === 'object' ? payload.data : {},
      { url }
    ),
  };

  let notificationPromise;
  try {
    notificationPromise = self.registration.showNotification(title, options);
  } catch (err) {
    notificationPromise = Promise.resolve();
  }
  notificationPromise = Promise.resolve(notificationPromise).catch(() => {});

  const broadcastPromise = self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((clients) => {
      const list = clients || [];
      for (let i = 0; i < list.length; i += 1) {
        const client = list[i];
        if (!client || typeof client.postMessage !== 'function') continue;
        try {
          client.postMessage({
            type: 'powerlog:push-received',
            payload: {
              title,
              body,
              url,
              tag: options.tag,
              data: options.data,
            },
          });
        } catch (err) {
          // best effort only
        }
      }
    })
    .catch(() => {});

  event.waitUntil(Promise.allSettled([notificationPromise, broadcastPromise]));
});

// Web Push subscription rotation: re-subscribe and sync the new subscription to the backend.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    Promise.resolve()
      .then(() => {
        if (event.newSubscription) return event.newSubscription;

        const oldOptions = event.oldSubscription && event.oldSubscription.options;
        let applicationServerKey = oldOptions ? oldOptions.applicationServerKey : null;

        if (applicationServerKey) {
          return self.registration.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey,
          });
        }

        return fetch('/api/push/config', {
          credentials: 'include',
          headers: { Accept: 'application/json' },
        })
          .then((response) => {
            if (!response || !response.ok) throw new Error('push config unavailable');
            return response.json();
          })
          .then((body) => {
            const payload = body && body.data ? body.data : body;
            const vapidPublicKey = payload && payload.vapidPublicKey;
            if (typeof vapidPublicKey !== 'string' || !vapidPublicKey) {
              throw new Error('missing vapidPublicKey');
            }

            return self.registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
            });
          });
      })
      .then((newSubscription) => {
        if (!newSubscription) return undefined;

        let subscriptionJson = {};
        try {
          subscriptionJson =
            typeof newSubscription.toJSON === 'function'
              ? newSubscription.toJSON()
              : newSubscription;
        } catch (err) {
          subscriptionJson = newSubscription;
        }

        if (!subscriptionJson || typeof subscriptionJson !== 'object') subscriptionJson = {};

        const endpoint = newSubscription.endpoint || subscriptionJson.endpoint || '';
        const keys = subscriptionJson.keys || newSubscription.keys || {};
        const p256dh = keys && keys.p256dh ? keys.p256dh : '';
        const auth = keys && keys.auth ? keys.auth : '';

        if (!endpoint || !p256dh || !auth) return undefined;

        const userAgent =
          self.navigator && typeof self.navigator.userAgent === 'string'
            ? self.navigator.userAgent
            : '';

        return fetch('/api/push/subscriptions', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            endpoint,
            keys: { p256dh, auth },
            platform: 'web-sw',
            userAgent,
          }),
        });
      })
      .catch(() => {})
  );
});

// Notification click: focus an existing window (navigating it if needed) or open a new one.
self.addEventListener('notificationclick', (event) => {
  try {
    event.notification.close();
  } catch (err) {
    // ignore
  }

  const notificationData =
    event.notification &&
    event.notification.data &&
    typeof event.notification.data === 'object'
      ? event.notification.data
      : {};

  const relativeUrl = safeRelativeUrl(notificationData.url);
  const targetUrl = new URL(relativeUrl, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        const clients = Array.isArray(clientList) ? clientList : [];
        let exactActiveClient = null;
        let sameOriginActiveClient = null;
        let exactClient = null;
        let sameOriginClient = null;

        for (let i = 0; i < clients.length; i += 1) {
          const client = clients[i];
          if (!client || typeof client.url !== 'string' || !client.url) continue;

          let resolved;
          try {
            resolved = new URL(client.url, self.location.origin);
          } catch (err) {
            continue;
          }

          if (resolved.origin !== self.location.origin) continue;

          const isExact = resolved.href === targetUrl;
          const isActive = client.visibilityState === 'visible' || client.focused === true;

          if (isExact) {
            if (!exactClient) exactClient = client;
            if (isActive && !exactActiveClient) exactActiveClient = client;
          } else {
            if (!sameOriginClient) sameOriginClient = client;
            if (isActive && !sameOriginActiveClient) sameOriginActiveClient = client;
          }
        }

        const selectedClient =
          exactActiveClient || sameOriginActiveClient || exactClient || sameOriginClient;

        if (!selectedClient) {
          try {
            return Promise.resolve(self.clients.openWindow(targetUrl)).catch(() => {});
          } catch (err) {
            return Promise.resolve();
          }
        }

        let focusPromise;
        try {
          focusPromise = Promise.resolve(selectedClient.focus()).catch(() => {});
        } catch (err) {
          focusPromise = Promise.resolve();
        }

        let isSameUrl = false;
        try {
          const selectedUrl =
            typeof selectedClient.url === 'string' && selectedClient.url
              ? selectedClient.url
              : '';
          isSameUrl = selectedUrl
            ? new URL(selectedUrl, self.location.origin).href === targetUrl
            : false;
        } catch (err) {
          isSameUrl = false;
        }

        if (isSameUrl) return focusPromise;

        return focusPromise.then(() => {
          if (typeof selectedClient.postMessage === 'function') {
            try {
              selectedClient.postMessage({
                type: 'powerlog:navigate',
                url: relativeUrl,
              });
            } catch (err) {
              // ignore postMessage failure
            }
            return undefined;
          }

          if (typeof selectedClient.navigate !== 'function') return undefined;
          try {
            return Promise.resolve(selectedClient.navigate(targetUrl)).catch(() => {});
          } catch (err) {
            return undefined;
          }
        });
      })
      .catch(() => {})
  );
});
