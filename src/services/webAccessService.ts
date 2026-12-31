export const isWebAccessEnabled = true;

export const logoutWebAccess = async (): Promise<void> => {
  if (typeof window === 'undefined') return;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    // Best-effort clear any legacy session cookie on the Worker before
    // redirecting to Cloudflare Access logout.
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
      signal: controller.signal,
    }).catch(() => undefined);

    // Best-effort clear cached static/API responses. This only touches
    // CacheStorage and intentionally leaves IndexedDB workout data untouched.
    if ('caches' in window) {
      try {
        const cacheNames = await window.caches.keys();
        await Promise.all(
          cacheNames.map((cacheName) => window.caches.delete(cacheName)),
        );
      } catch {
        // Ignore cache clearing failures.
      }
    }

    window.location.assign('/cdn-cgi/access/logout');
  } finally {
    clearTimeout(timer);
  }
};
