const ADMIN_CACHE_PREFIX = 'fruvella-admin-static-';
const ADMIN_CACHE_NAME = `${ADMIN_CACHE_PREFIX}v1`;

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((key) => key.startsWith(ADMIN_CACHE_PREFIX) && key !== ADMIN_CACHE_NAME)
            .map((key) => caches.delete(key))
        );
      } catch {
        // ignore cache cleanup error
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (
    url.pathname.startsWith('/api/') ||
    url.pathname === '/version.json' ||
    url.pathname === '/admin-sw.js' ||
    url.pathname === '/admin-manifest.webmanifest'
  ) {
    return;
  }

  if (
    request.mode === 'navigate' ||
    url.pathname === '/admin' ||
    url.pathname === '/admin/' ||
    url.pathname === '/admin.html'
  ) {
    event.respondWith(
      fetch(new Request(request, { cache: 'no-store' })).catch(() => caches.match('/admin.html'))
    );
    return;
  }

  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/src/assets/')) {
    event.respondWith(
      caches.open(ADMIN_CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const networkRes = await fetch(request);
        if (networkRes && networkRes.ok) {
          cache.put(request, networkRes.clone()).catch(() => {});
        }
        return networkRes;
      })
    );
  }
});
