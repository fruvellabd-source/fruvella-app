const VERSION_CHECK_INTERVAL_MS = 45000;
const RELOADED_VERSION_STORAGE_KEY = 'fruvella_reloaded_version';

let started = false;
let reloading = false;

async function clearBrowserCaches(): Promise<void> {
  try {
    if (typeof window !== 'undefined' && 'caches' in window) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((key) => window.caches.delete(key)));
    }
  } catch {
    // ignore cache deletion errors
  }
}

async function silentActivateAndReload(targetVersion: string): Promise<void> {
  if (reloading || typeof window === 'undefined') return;
  try {
    const alreadyReloaded = window.sessionStorage.getItem(RELOADED_VERSION_STORAGE_KEY);
    if (alreadyReloaded === targetVersion) {
      return;
    }
    reloading = true;
    window.sessionStorage.setItem(RELOADED_VERSION_STORAGE_KEY, targetVersion);
  } catch {
    reloading = true;
  }

  await clearBrowserCaches();

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg?.waiting) {
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
      await reg?.update().catch(() => {});
    }
  } catch {
    // ignore SW update errors
  }

  window.location.reload();
}

async function checkRemoteVersion(): Promise<void> {
  if (typeof window === 'undefined' || !import.meta.env.PROD || reloading) return;
  const currentVersion = typeof __APP_VERSION__ !== 'undefined' ? String(__APP_VERSION__) : '';
  if (!currentVersion) return;

  try {
    const res = await fetch(`/version.json?t=${Date.now()}`, {
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Pragma: 'no-cache',
      },
    });
    if (!res.ok) return;
    const data = (await res.json()) as { version?: string };
    const remoteVersion = typeof data?.version === 'string' ? data.version.trim() : '';
    if (remoteVersion && remoteVersion !== currentVersion) {
      await silentActivateAndReload(remoteVersion);
    }
  } catch {
    // silent network fallback; retry on next focus/interval
  }
}

export function initLiveVersionSync(options?: { swPath?: string; swScope?: string }): void {
  if (started || typeof window === 'undefined') return;
  started = true;

  const isAdminPath = window.location.pathname === '/admin' || window.location.pathname.startsWith('/admin');
  const swPath = options?.swPath || (isAdminPath ? '/admin-sw.js' : '/sw.js');
  const swScope = options?.swScope || (isAdminPath ? '/admin' : '/');

  if (!import.meta.env.PROD) {
    // In Vite dev preview, register the dev-sw module worker for Member App
    // and the static vanilla /admin-sw.js worker for standalone Admin App PWA installability.
    if ('serviceWorker' in navigator) {
      if (isAdminPath) {
        navigator.serviceWorker
          .register('/admin-sw.js', { scope: '/admin', updateViaCache: 'none' })
          .catch(() => {});
      } else {
        navigator.serviceWorker
          .register('/dev-sw.js?dev-sw', { scope: '/', type: 'module', updateViaCache: 'none' })
          .catch(() => {});
      }
    }
    return;
  }

  if ('serviceWorker' in navigator) {
    let hadController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController) {
        hadController = true;
        return;
      }
      if (!reloading) {
        void checkRemoteVersion();
      }
    });

    navigator.serviceWorker
      .register(swPath, { scope: swScope, updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
      })
      .catch(() => {});
  }

  const runCheck = () => {
    void checkRemoteVersion();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistration(swScope)
        .then((reg) => reg?.update().catch(() => {}))
        .catch(() => {});
    }
  };

  setTimeout(runCheck, 1500);
  setInterval(runCheck, VERSION_CHECK_INTERVAL_MS);
  window.addEventListener('focus', runCheck);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      runCheck();
    }
  });
}
