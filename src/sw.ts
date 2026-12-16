interface ManifestEntry {
  url: string;
  revision: string | null;
}

interface SWExtendableEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}

interface SWFetchEvent extends SWExtendableEvent {
  request: Request;
  respondWith(response: Response | Promise<Response>): void;
}

interface SWGlobal {
  __WB_MANIFEST: Array<ManifestEntry | string>;
  location: Location;
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
  addEventListener(type: 'install' | 'activate', listener: (event: SWExtendableEvent) => void): void;
  addEventListener(type: 'fetch', listener: (event: SWFetchEvent) => void): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
}

const sw = self as unknown as SWGlobal;

const CACHE_PREFIX = 'fruvella-pwa-';
const PRECACHE_NAME = `${CACHE_PREFIX}precache-v2`;
const RUNTIME_NAME = `${CACHE_PREFIX}runtime-v2`;

const RAW_MANIFEST = (self as unknown as SWGlobal).__WB_MANIFEST;
const SAFE_MANIFEST = Array.isArray(RAW_MANIFEST) ? RAW_MANIFEST : [];

function normalizeManifestUrl(entry: ManifestEntry | string): string {
  const raw = typeof entry === 'string' ? entry : entry.url;
  return raw.startsWith('/') ? raw : `/${raw}`;
}

const CORE_ASSETS = [
  '/offline.html',
  '/pwa-192x192.png',
  '/pwa-512x512.png',
  '/pwa-maskable-512x512.png',
  '/apple-touch-icon.png',
  '/icon.svg',
];

const PRECACHE_URLS = Array.from(
  new Set([
    ...CORE_ASSETS,
    ...SAFE_MANIFEST.map(normalizeManifestUrl).filter(
      (u) => !u.startsWith('/admin') && u !== '/version.json'
    ),
  ])
);

function isBypassPath(pathname: string): boolean {
  return (
    pathname.startsWith('/api/') ||
    pathname === '/admin' ||
    pathname.startsWith('/admin/') ||
    pathname === '/admin.html' ||
    pathname === '/admin-sw.js' ||
    pathname === '/admin-manifest.webmanifest' ||
    pathname === '/version.json' ||
    pathname === '/sw.js' ||
    pathname === '/dev-sw.js' ||
    pathname === '/manifest.webmanifest'
  );
}

sw.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(PRECACHE_NAME);
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          try {
            const req = new Request(url, { cache: 'reload' });
            const res = await fetch(req);
            if (res && res.ok) {
              await cache.put(url, res);
            }
          } catch {
            // Skip unreachable optional entries in dev mode
          }
        })
      );
      await sw.skipWaiting();
    })()
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter(
              (key) =>
                (key.startsWith('fruvella-') || key.startsWith('workbox-')) &&
                key !== PRECACHE_NAME &&
                key !== RUNTIME_NAME
            )
            .map((key) => caches.delete(key))
        );
      } catch {
        // Ignore cleanup errors
      }
      await sw.clients.claim();
    })()
  );
});

sw.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    sw.skipWaiting();
  }
});

sw.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== sw.location.origin) return;
  if (isBypassPath(url.pathname)) return;

  // Navigation requests: Network-first (no-store) -> cached /index.html -> /offline.html
  if (request.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
    event.respondWith(
      (async () => {
        try {
          const networkRes = await fetch(new Request(request, { cache: 'no-store' }));
          if (networkRes && networkRes.ok) {
            const cache = await caches.open(RUNTIME_NAME);
            cache.put('/index.html', networkRes.clone()).catch(() => {});
          }
          return networkRes;
        } catch {
          const cachedShell =
            (await caches.match('/index.html')) || (await caches.match(request));
          if (cachedShell) return cachedShell;
          const offlineFallback = await caches.match('/offline.html');
          if (offlineFallback) return offlineFallback;
          return new Response('Offline', {
            status: 503,
            statusText: 'Service Unavailable',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          });
        }
      })()
    );
    return;
  }

  // Static precached/fingerprinted assets & icons: Cache-first
  if (
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/src/assets/') ||
    CORE_ASSETS.includes(url.pathname)
  ) {
    event.respondWith(
      caches.open(RUNTIME_NAME).then(async (cache) => {
        const cached = (await caches.match(request)) || (await cache.match(request));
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

export {};
