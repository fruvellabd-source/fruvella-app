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

export interface NativeUpdateProgressEvent {
  status: 'pending' | 'running' | 'paused' | 'completed' | 'failed';
  percent: number;
  downloaded: number;
  total: number;
  reason?: number;
}

declare global {
  interface Window {
    __fruvellaUpdateProgress?: (payload: NativeUpdateProgressEvent | string) => void;
    FruvellaAndroid?: {
      getAppVersionName?: () => string;
      getAppVersionCode?: () => number;
      hasProgressBridge?: () => boolean;
      downloadAndInstallApk?: (url: string, versionLabel?: string) => boolean | void;
      cancelApkUpdateDownload?: () => void;
    };
  }
}

const DIRECT_APK_URL =
  'https://fruvella.xyz/download/client/fruvella-client.apk';
const DOWNLOAD_PAGE_URL = 'https://fruvella.xyz/download/client';
const GITHUB_LATEST_RELEASE_API =
  'https://api.github.com/repos/fruvellabd-source/fruvella-app/releases/latest';
const R2_WORKER_BASE = String(
  (typeof import.meta !== 'undefined' && (import.meta as any)?.env?.VITE_R2_APK_WORKER_URL) || ''
).replace(/\/+$/, '');
const LOCAL_APK_META_KEY = 'fruvella_installed_apk_meta';
const ACK_RELEASE_KEY = 'fruvella_ack_apk_release';
const SESSION_DISMISS_KEY = 'fruvella_update_dismissed_session';

function isDirectNonRedirectUrl(rawUrl: string): boolean {
  const cleaned = String(rawUrl || '').trim();
  if (!/^https:\/\//i.test(cleaned)) return false;
  if (/tinyurl\.com/i.test(cleaned)) return false;
  return true;
}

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

  // 2) Custom User-Agent marker: FruvellaApp/1.0.6 (code:7)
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
  if (typeof status.versionCode === 'number' && status.versionCode > 0) {
    return `code:${status.versionCode}`;
  }
  return `ver:${String(status.versionLabel || '1.0.0').trim().replace(/^v/i, '')}`;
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

  // Case A: Exact versionCode comparison (strict integer increase only)
  if (
    typeof localInfo.versionCode === 'number' &&
    localInfo.versionCode > 0 &&
    typeof remote.versionCode === 'number' &&
    remote.versionCode > 0
  ) {
    if (remote.versionCode <= localInfo.versionCode) {
      return false;
    }
    return !isUpdateDismissedThisSession(remote);
  }

  // Case B: Semver label comparison when local version label is known
  if (localInfo.versionLabel && remote.versionLabel) {
    if (compareVersionLabels(remote.versionLabel, localInfo.versionLabel) <= 0) {
      return false;
    }
    return !isUpdateDismissedThisSession(remote);
  }

  // Case C: Legacy Fruvella Android WebView APK (v1.0–v1.4) without version metadata
  if (localInfo.insideAndroidApp && !localInfo.versionCode && !localInfo.versionLabel) {
    return !isUpdateDismissedThisSession(remote);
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
    if (data.url && !isDirectNonRedirectUrl(data.url)) {
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

async function fetchGithubLatestReleaseStatus(): Promise<RemoteApkStatus | null> {
  try {
    const res = await fetch(GITHUB_LATEST_RELEASE_API, {
      cache: 'no-store',
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, any>;
    if (!data || data.draft === true || data.prerelease === true) return null;
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const apkAsset =
      assets.find((a: any) => String(a?.name || '').toLowerCase() === 'fruvella-client.apk') ||
      assets.find((a: any) => String(a?.name || '').toLowerCase().endsWith('.apk'));
    if (!apkAsset || Number(apkAsset.size || 0) < 1024) return null;

    const rawAssetUrl = String(apkAsset.browser_download_url || '').trim();
    if (!isDirectNonRedirectUrl(rawAssetUrl)) return null;
    const directUrl = rawAssetUrl;

    const rawTag = String(data.tag_name || '').trim().replace(/^v/i, '');
    const codeMatch = /(?:versionCode|Code|Build)\s*[:#]?\s*(\d+)/i.exec(
      `${String(data.name || '')} ${String(data.body || '')}`
    );
    const parsedCode = codeMatch ? parseInt(codeMatch[1], 10) : null;

    const rawDigest = String(apkAsset.digest || '').trim();
    const shaMatch = /^sha256:([a-f0-9]{64})$/i.exec(rawDigest);

    return {
      available: true,
      storage: 'github-releases',
      url: directUrl,
      downloadPageUrl: DOWNLOAD_PAGE_URL,
      fileName: String(apkAsset.name || 'fruvella-client.apk'),
      versionLabel: rawTag || null,
      versionCode: parsedCode && Number.isFinite(parsedCode) && parsedCode > 0 ? parsedCode : null,
      sizeBytes: Number(apkAsset.size || 0),
      sha256: shaMatch ? shaMatch[1].toLowerCase() : null,
      updatedAt: String(apkAsset.updated_at || data.published_at || '') || null,
    };
  } catch {
    return null;
  }
}

const CORS_ALLOWED_REMOTE_APK_ORIGINS = new Set([
  'https://fruvella.xyz',
  'https://www.fruvella.xyz',
  'https://gen-lang-client-0446430662.web.app',
  'https://gen-lang-client-0446430662.firebaseapp.com',
]);

function canDirectFetchCrossOriginApkUrl(targetUrl: string): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const targetOrigin = new URL(targetUrl).origin;
    const currentOrigin = window.location.origin;
    if (targetOrigin === currentOrigin) return true;
    // Direct cross-origin fetch is only allowed on origins allowlisted in the Cloudflare Worker CORS config
    return CORS_ALLOWED_REMOTE_APK_ORIGINS.has(currentOrigin);
  } catch {
    return false;
  }
}

export async function fetchRemoteApkStatus(): Promise<RemoteApkStatus | null> {
  // Prefer first-party endpoints (never TinyURL). If unreachable/invalid, return null (never fake an update).
  const candidates: string[] = ['/api/apk/status'];
  if (canDirectFetchCrossOriginApkUrl('https://fruvella.xyz/api/apk/status')) {
    if (typeof window !== 'undefined' && window.location.origin !== 'https://fruvella.xyz') {
      candidates.push('https://fruvella.xyz/api/apk/status');
    }
  }
  if (R2_WORKER_BASE && canDirectFetchCrossOriginApkUrl(`${R2_WORKER_BASE}/api/apk/status`)) {
    candidates.push(`${R2_WORKER_BASE}/api/apk/status`);
  }

  let lastStatus: RemoteApkStatus | null = null;
  for (const url of Array.from(new Set(candidates))) {
    const data = await fetchStatusUrl(url);
    if (data && data.available) return data;
    if (data) lastStatus = data;
  }

  const ghStatus = await fetchGithubLatestReleaseStatus();
  if (ghStatus && ghStatus.available) return ghStatus;

  return lastStatus;
}

export function buildApkDownloadUrl(status?: RemoteApkStatus | null): string {
  const candidate = String(status?.url || '').trim();
  if (isDirectNonRedirectUrl(candidate)) {
    return candidate;
  }
  return DIRECT_APK_URL;
}

export function hasNativeProgressBridge(): boolean {
  try {
    return Boolean(
      typeof window !== 'undefined' &&
        window.FruvellaAndroid &&
        typeof window.FruvellaAndroid.hasProgressBridge === 'function' &&
        window.FruvellaAndroid.hasProgressBridge() === true
    );
  } catch {
    return false;
  }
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
