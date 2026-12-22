export interface RemoteApkStatus {
  available: boolean;
  storage?: 'cloudflare-r2' | 'local-server' | string;
  url: string;
  downloadPageUrl?: string;
  fileName?: string;
  versionLabel: string | null;
  versionCode?: number | null;
  sizeBytes: number;
  sha256?: string | null;
  updatedAt?: string | null;
}

export interface LocalInstalledApkInfo {
  insideAndroidApp: boolean;
  hasNativeInstaller: boolean;
  versionLabel: string | null;
  versionCode: number | null;
}

declare global {
  interface Window {
    FruvellaAndroid?: {
      getAppVersionName?: () => string;
      getAppVersionCode?: () => number;
      downloadAndInstallApk?: (url: string, versionLabel?: string) => boolean | void;
    };
  }
}

const DIRECT_APK_URL = 'https://fruvella.xyz/download/client/fruvella-client.apk';
const R2_WORKER_BASE = String(
  (typeof import.meta !== 'undefined' && (import.meta as any)?.env?.VITE_R2_APK_WORKER_URL) || ''
).replace(/\/+$/, '');
const LOCAL_APK_META_KEY = 'fruvella_installed_apk_meta';
const ACK_RELEASE_KEY = 'fruvella_ack_apk_release';
const SESSION_DISMISS_KEY = 'fruvella_update_dismissed_session';

export function compareVersionLabels(a: string, b: string): number {
  const pa = String(a || '')
    .replace(/^v/i, '')
    .split('.')
    .map((n) => parseInt(n.replace(/[^\d]/g, ''), 10) || 0);
  const pb = String(b || '')
    .replace(/^v/i, '')
    .split('.')
    .map((n) => parseInt(n.replace(/[^\d]/g, ''), 10) || 0);
  const maxLen = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < maxLen; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function getLocalInstalledApkInfo(): LocalInstalledApkInfo {
  if (typeof window === 'undefined') {
    return { insideAndroidApp: false, hasNativeInstaller: false, versionLabel: null, versionCode: null };
  }

  const bridge = window.FruvellaAndroid;
  const hasNativeInstaller = Boolean(bridge && typeof bridge.downloadAndInstallApk === 'function');

  // 1) Native JavascriptInterface injected by Fruvella MainActivity (v1.5+)
  if (bridge) {
    try {
      const vName = typeof bridge.getAppVersionName === 'function' ? String(bridge.getAppVersionName() || '').trim() : '';
      const vCodeRaw = typeof bridge.getAppVersionCode === 'function' ? Number(bridge.getAppVersionCode() || 0) : 0;
      const vCode = Number.isFinite(vCodeRaw) && vCodeRaw > 0 ? Math.floor(vCodeRaw) : null;
      if (vName || vCode) {
        try {
          window.localStorage.setItem(
            LOCAL_APK_META_KEY,
            JSON.stringify({ versionLabel: vName || null, versionCode: vCode })
          );
        } catch {
          // ignore storage errors
        }
        return {
          insideAndroidApp: true,
          hasNativeInstaller,
          versionLabel: vName || null,
          versionCode: vCode,
        };
      }
    } catch {
      // fall through to UA / query checks
    }
  }

  // 2) Custom User-Agent marker: FruvellaApp/1.5 (code:6)
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const uaMatch = /FruvellaApp\/([0-9A-Za-z._-]+)(?:\s*\(code:(\d+)\))?/i.exec(ua);
  if (uaMatch) {
    const vName = uaMatch[1] || null;
    const vCode = uaMatch[2] ? parseInt(uaMatch[2], 10) : null;
    return {
      insideAndroidApp: true,
      hasNativeInstaller,
      versionLabel: vName,
      versionCode: Number.isFinite(vCode || NaN) ? vCode : null,
    };
  }

  // 3) URL query parameters passed by wrapper (?apk_ver=...&apk_code=...)
  try {
    const params = new URLSearchParams(window.location.search);
    const qVer = (params.get('apk_ver') || '').trim();
    const qCode = parseInt(params.get('apk_code') || '', 10);
    if (qVer || (Number.isFinite(qCode) && qCode > 0)) {
      const parsed = {
        versionLabel: qVer || null,
        versionCode: Number.isFinite(qCode) && qCode > 0 ? qCode : null,
      };
      window.localStorage.setItem(LOCAL_APK_META_KEY, JSON.stringify(parsed));
      return { insideAndroidApp: true, hasNativeInstaller, ...parsed };
    }
  } catch {
    // ignore URL errors
  }

  // 4) Legacy Android WebView detection (; wv) without FruvellaAndroid JS bridge (e.g. v1.4 APK)
  const isAndroidWebView = /Android/i.test(ua) && /; wv\)/i.test(ua);
  if (isAndroidWebView) {
    return {
      insideAndroidApp: true,
      hasNativeInstaller: false,
      versionLabel: null,
      versionCode: null,
    };
  }

  return {
    insideAndroidApp: false,
    hasNativeInstaller: false,
    versionLabel: null,
    versionCode: null,
  };
}

export function buildReleaseSignature(status: RemoteApkStatus): string {
  return `${status.versionLabel || '1.0.0'}:${status.versionCode || 0}:${status.sha256 || status.sizeBytes || 0}`;
}

export function isUpdateDismissedThisSession(status: RemoteApkStatus): boolean {
  if (typeof window === 'undefined') return false;
  const sig = buildReleaseSignature(status);
  try {
    if (window.sessionStorage.getItem(SESSION_DISMISS_KEY) === sig) return true;
    const ack = window.localStorage.getItem(ACK_RELEASE_KEY);
    if (ack === sig) return true;
  } catch {
    // ignore
  }
  return false;
}

export function dismissUpdateForSession(status: RemoteApkStatus, markInstalled = false): void {
  if (typeof window === 'undefined') return;
  const sig = buildReleaseSignature(status);
  try {
    window.sessionStorage.setItem(SESSION_DISMISS_KEY, sig);
    if (markInstalled) {
      window.localStorage.setItem(ACK_RELEASE_KEY, sig);
    }
  } catch {
    // ignore
  }
}

export function isNewerApkAvailable(
  remote: RemoteApkStatus | null,
  localInfo: LocalInstalledApkInfo
): boolean {
  if (!remote || !remote.available || !remote.url || Number(remote.sizeBytes || 0) < 1024) {
    return false;
  }

  if (isUpdateDismissedThisSession(remote)) {
    return false;
  }

  // Case A: Exact versionCode comparison (reliable Android integer check)
  if (
    typeof localInfo.versionCode === 'number' &&
    localInfo.versionCode > 0 &&
    typeof remote.versionCode === 'number' &&
    remote.versionCode > 0
  ) {
    return remote.versionCode > localInfo.versionCode;
  }

  // Case B: Semver label comparison when local version label is known
  if (localInfo.versionLabel && remote.versionLabel) {
    return compareVersionLabels(remote.versionLabel, localInfo.versionLabel) > 0;
  }

  // Case C: Legacy Fruvella Android WebView APK (v1.0–v1.4) which has no JS bridge yet
  if (localInfo.insideAndroidApp && !localInfo.versionCode && !localInfo.versionLabel) {
    return true;
  }

  return false;
}

async function fetchStatusUrl(url: string): Promise<RemoteApkStatus | null> {
  try {
    const res = await fetch(url, { cache: 'no-store' });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || !ct.includes('application/json')) return null;
    const data = (await res.json()) as RemoteApkStatus;
    if (!data || typeof data.available !== 'boolean') return null;
    return data;
  } catch {
    return null;
  }
}

export async function fetchRemoteApkStatus(): Promise<RemoteApkStatus | null> {
  const candidates = ['/api/apk/status'];
  if (R2_WORKER_BASE) {
    candidates.push(`${R2_WORKER_BASE}/api/apk/status`);
  }
  if (typeof window !== 'undefined' && window.location.origin !== 'https://fruvella.xyz') {
    candidates.push('https://fruvella.xyz/api/apk/status');
  }

  for (const url of candidates) {
    const data = await fetchStatusUrl(url);
    if (data && data.available) return data;
    if (data && candidates.length === 1) return data;
  }
  return fetchStatusUrl('/api/apk/status');
}

export function buildApkDownloadUrl(status?: RemoteApkStatus | null): string {
  const base = (status?.url || DIRECT_APK_URL).trim() || DIRECT_APK_URL;
  const ver = encodeURIComponent(status?.versionLabel || 'latest');
  const code = status?.versionCode ? `&code=${encodeURIComponent(String(status.versionCode))}` : '';
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}v=${ver}${code}`;
}

export function triggerApkUpdateInstall(status: RemoteApkStatus): 'native-installer' | 'browser-download' {
  const downloadUrl = buildApkDownloadUrl(status);
  const versionLabel = status.versionLabel || 'latest';

  if (typeof window !== 'undefined' && window.FruvellaAndroid?.downloadAndInstallApk) {
    try {
      const handled = window.FruvellaAndroid.downloadAndInstallApk(downloadUrl, versionLabel);
      if (handled !== false) {
        return 'native-installer';
      }
    } catch {
      // fallback to browser anchor download
    }
  }

  if (typeof document !== 'undefined') {
    const a = document.createElement('a');
    a.href = downloadUrl;
    a.download = 'fruvella-client.apk';
    a.rel = 'noopener noreferrer';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  return 'browser-download';
}
