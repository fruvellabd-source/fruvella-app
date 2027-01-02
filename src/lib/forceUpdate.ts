import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db, OperationType } from '../firebase.ts';
import { compareVersionLabels, getLocalInstalledApkInfo } from './appUpdateChecker.ts';

export const CURRENT_APP_VERSION = '1.0.1';
export const DEFAULT_FORCE_UPDATE_URL = 'https://fruvella.xyz/download/client';

export function getEffectiveCurrentAppVersion(): string {
  const local = getLocalInstalledApkInfo();
  if (local.insideAndroidApp && local.versionLabel) {
    const cleaned = local.versionLabel.trim().replace(/^v/i, '');
    if (cleaned) return cleaned;
  }
  return CURRENT_APP_VERSION;
}

export interface AppVersionConfig {
  latestVersion: string;
  updateUrl: string;
  forceUpdate: boolean;
}

export function sanitizeForceUpdateUrl(raw?: unknown): string {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (value && /^https?:\/\/[^\s<>"']+$/i.test(value) && value.length <= 500) {
    return value;
  }
  return DEFAULT_FORCE_UPDATE_URL;
}

export function shouldForceUpdate(
  config: AppVersionConfig | null,
  currentVersion: string = getEffectiveCurrentAppVersion()
): boolean {
  if (!config || config.forceUpdate !== true) return false;
  const latest = String(config.latestVersion || '').trim();
  if (!latest) return false;
  return compareVersionLabels(latest, currentVersion) > 0;
}

function parseAppVersionSnapshot(data: Record<string, unknown>): AppVersionConfig | null {
  const latestVersion = typeof data.latestVersion === 'string' ? data.latestVersion.trim() : '';
  if (!latestVersion) return null;
  const forceUpdate = data.forceUpdate === true;
  const updateUrl = sanitizeForceUpdateUrl(data.updateUrl);
  return {
    latestVersion,
    updateUrl,
    forceUpdate,
  };
}

export function subscribeAppVersionConfig(
  onUpdate: (config: AppVersionConfig | null) => void,
  onSettled?: () => void
): () => void {
  const ref = doc(db, 'app_config', 'version');
  let settled = false;

  const markSettled = () => {
    if (!settled) {
      settled = true;
      onSettled?.();
    }
  };

  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
      } else {
        onUpdate(parseAppVersionSnapshot(snap.data() as Record<string, unknown>));
      }
      markSettled();
    },
    (error) => {
      console.error(
        'Firestore Error:',
        JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
          operationType: OperationType.GET,
          path: 'app_config/version',
          authInfo: {
            userId: auth.currentUser?.uid ?? null,
          },
        })
      );
      onUpdate(null);
      markSettled();
    }
  );
}
