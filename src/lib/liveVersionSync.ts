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

export function initLiveVersionSync(): void {
  if (started || typeof window === 'undefined') return;
  started = true;

  if (!import.meta.env.PROD) {
    // Ensure stale production service workers never interfere during Vite dev preview
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister())))
        .catch(() => {});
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
      .register('/sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
      })
      .catch(() => {});
  }

  const runCheck = () => {
    void checkRemoteVersion();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistration()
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
