import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Download, RefreshCw, ShieldCheck, Smartphone, X } from 'lucide-react';
import {
  dismissUpdateForSession,
  fetchRemoteApkStatus,
  getLocalInstalledApkInfo,
  hasNativeProgressBridge,
  isNewerApkAvailable,
  LocalInstalledApkInfo,
  NativeUpdateProgressEvent,
  RemoteApkStatus,
  triggerApkUpdateInstall,
} from '../lib/appUpdateChecker.ts';
import { subscribeAppSettingsFromFirestore } from '../lib/firebaseCatalogSync.ts';

function formatApkSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(2)} MB` : `${Math.round(bytes / 1024)} KB`;
}

export function AppUpdatePrompt() {
  const [remoteStatus, setRemoteStatus] = useState<RemoteApkStatus | null>(null);
  const [localInfo, setLocalInfo] = useState<LocalInstalledApkInfo | null>(null);
  const [visible, setVisible] = useState(false);
  const [installPhase, setInstallPhase] = useState<'idle' | 'downloading' | 'failed'>('idle');
  const [progressPercent, setProgressPercent] = useState<number>(0);
  const [downloadedBytes, setDownloadedBytes] = useState<number>(0);
  const [totalBytes, setTotalBytes] = useState<number>(0);
  const [installHint, setInstallHint] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [downloadEnabled, setDownloadEnabled] = useState(true);
  const fallbackTimerRef = useRef<number | null>(null);
  const receivedProgressRef = useRef<boolean>(false);

  const clearFallbackTimer = () => {
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
  };

  useEffect(() => {
    const unsubSettings = subscribeAppSettingsFromFirestore((fs) => {
      const enabled = fs.apk_download_enabled !== 'false';
      setDownloadEnabled(enabled);
      if (!enabled) setVisible(false);
    });

    let active = true;
    const local = getLocalInstalledApkInfo();
    setLocalInfo(local);

    const checkForUpdate = () => {
      const currentLocal = getLocalInstalledApkInfo();
      if (active) setLocalInfo(currentLocal);
      if (!currentLocal.insideAndroidApp) return;
      fetchRemoteApkStatus()
        .then((status) => {
          if (!active || !status) return;
          if (isNewerApkAvailable(status, currentLocal)) {
            setRemoteStatus(status);
            setTotalBytes(status.sizeBytes || 0);
            setVisible(true);
          }
        })
        .catch(() => {});
    };

    checkForUpdate();

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkForUpdate();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    window.__fruvellaUpdateProgress = (rawPayload) => {
      if (!active) return;
      let event: NativeUpdateProgressEvent | null = null;
      if (typeof rawPayload === 'string') {
        try {
          event = JSON.parse(rawPayload) as NativeUpdateProgressEvent;
        } catch {
          return;
        }
      } else if (rawPayload && typeof rawPayload === 'object') {
        event = rawPayload;
      }
      if (!event || !event.status) return;

      receivedProgressRef.current = true;
      clearFallbackTimer();

      const safeTotal = Number(event.total || 0);
      const safeDownloaded = Number(event.downloaded || 0);
      const safePct = Number.isFinite(Number(event.percent))
        ? Math.max(0, Math.min(100, Math.round(Number(event.percent))))
        : 0;

      if (safeTotal > 0) setTotalBytes(safeTotal);
      if (safeDownloaded >= 0) setDownloadedBytes(safeDownloaded);

      if (event.status === 'pending' || event.status === 'running' || event.status === 'paused') {
        setInstallPhase('downloading');
        setErrorMsg('');
        setProgressPercent(safePct);
        setInstallHint(
          event.status === 'paused'
            ? 'ইন্টারনেট সংযোগের অপেক্ষায় আছে...'
            : 'ডাউনলোড শেষ হলেই ডায়ালগ বন্ধ হয়ে Install পপ-আপ আসবে।'
        );
      } else if (event.status === 'completed') {
        setProgressPercent(100);
        setErrorMsg('');
        setVisible(false);
      } else if (event.status === 'failed') {
        setInstallPhase('failed');
        setInstallHint('');
        setErrorMsg('ডাউনলোড সম্পন্ন হয়নি। ইন্টারনেট সংযোগ চেক করে আবার চেষ্টা করুন।');
      }
    };

    return () => {
      active = false;
      clearFallbackTimer();
      unsubSettings();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (window.__fruvellaUpdateProgress) {
        delete window.__fruvellaUpdateProgress;
      }
    };
  }, []);

  if (!visible || !remoteStatus || !downloadEnabled) return null;

  function handleUpdateClick() {
    if (!remoteStatus) return;
    clearFallbackTimer();
    receivedProgressRef.current = false;
    setErrorMsg('');
    setDownloadedBytes(0);
    setProgressPercent(0);
    setTotalBytes(remoteStatus.sizeBytes || 0);
    setInstallPhase('downloading');

    const mode = triggerApkUpdateInstall(remoteStatus);
    if (mode === 'native-installer') {
      setInstallHint(
        'আপডেট ফাইল ডাউনলোড শুরু হচ্ছে... শেষ হলেই ডায়ালগ বন্ধ হয়ে Install পপ-আপ আসবে।'
      );
      if (!hasNativeProgressBridge()) {
        // Older APK wrapper without live % callback: avoid endless spinner
        fallbackTimerRef.current = window.setTimeout(() => {
          if (!receivedProgressRef.current) {
            setInstallPhase('failed');
            setInstallHint('');
            setErrorMsg(
              'নোটিফিকেশন বারে ডাউনলোড স্ট্যাটাস দেখুন। ডাউনলোড শুরু না হলে আবার চেষ্টা করুন।'
            );
          }
        }, 20000);
      }
    } else {
      setInstallHint(
        'নতুন APK ডাউনলোড শুরু হয়েছে। ডাউনলোড শেষ হলে নোটিফিকেশনে ট্যাপ করে Install চাপুন।'
      );
      fallbackTimerRef.current = window.setTimeout(() => {
        setVisible(false);
      }, 1500);
    }
  }

  function handleLater() {
    clearFallbackTimer();
    if (remoteStatus) {
      dismissUpdateForSession(remoteStatus, false);
    }
    setVisible(false);
  }

  function handleAlreadyInstalled() {
    clearFallbackTimer();
    if (remoteStatus) {
      dismissUpdateForSession(remoteStatus, true);
    }
    setVisible(false);
  }

  const displayTotal = totalBytes || remoteStatus.sizeBytes || 0;
  const showProgressBar = installPhase === 'downloading';

  return (
    <div
      className="fixed inset-0 z-[90] bg-slate-950/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="fruvella-update-title"
    >
      <div className="w-full max-w-sm rounded-3xl bg-white border border-rose-200 shadow-2xl overflow-hidden animate-fade-in">
        <div className="bg-gradient-to-r from-[#C8102E] to-[#9E0B22] px-5 py-4 text-white flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h2 id="fruvella-update-title" className="text-base font-extrabold leading-tight">
                নতুন আপডেট আসছে
              </h2>
              <p className="text-[11px] text-amber-200 font-semibold">
                FRUVELLA ভার্সন {remoteStatus.versionLabel || 'নতুন'}
                {remoteStatus.versionCode ? ` (Build ${remoteStatus.versionCode})` : ''}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLater}
            className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center text-white transition-colors"
            aria-label="বন্ধ করুন"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 border border-slate-200 rounded-2xl p-3">
            <div>
              <span className="text-slate-500 block">আপনার ভার্সন</span>
              <strong className="text-slate-900">
                {localInfo?.versionLabel ? `v${localInfo.versionLabel}` : 'পুরনো ভার্সন'}
              </strong>
            </div>
            <div>
              <span className="text-slate-500 block">নতুন ভার্সন</span>
              <strong className="text-emerald-700">
                v{remoteStatus.versionLabel || '—'}
                {remoteStatus.sizeBytes ? ` · ${formatApkSize(remoteStatus.sizeBytes)}` : ''}
              </strong>
            </div>
          </div>

          <div className="flex items-start gap-2.5 p-3 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 leading-relaxed">
            <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            <p>
              <strong>পুরনো অ্যাপ ডিলিট করতে হবে না:</strong> আপডেট বাটনে চাপ দিলে নতুন APK ডাউনলোড হয়ে সরাসরি আগের অ্যাপের ওপর ইনস্টল হবে এবং আপনার লগইন ও ব্যালেন্স ঠিক থাকবে।
            </p>
          </div>

          {showProgressBar && (
            <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                <span>ডাউনলোড হচ্ছে...</span>
                <span className="text-[#C8102E]">{progressPercent}%</span>
              </div>
              <div className="w-full h-2.5 bg-slate-200 rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#C8102E] rounded-full transition-all duration-300"
                  style={{ width: `${Math.max(progressPercent, 3)}%` }}
                />
              </div>
              {displayTotal > 0 && (
                <div className="text-[11px] text-slate-500 text-right">
                  {downloadedBytes > 0 ? `${formatApkSize(downloadedBytes)} / ` : ''}
                  {formatApkSize(displayTotal)}
                </div>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="flex items-start gap-2 p-3 rounded-2xl bg-rose-50 border border-rose-200 text-xs text-rose-900 leading-relaxed">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <p>{errorMsg}</p>
            </div>
          )}

          {installHint && !errorMsg && (
            <div className="flex items-start gap-2 p-3 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 leading-relaxed">
              <CheckCircle2 className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <p>{installHint}</p>
            </div>
          )}

          <div className="space-y-2">
            <button
              type="button"
              disabled={installPhase === 'downloading'}
              onClick={handleUpdateClick}
              className="w-full py-3 px-4 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-80 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-sm transition-colors"
            >
              {installPhase === 'downloading' ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  ডাউনলোড হচ্ছে... {progressPercent}%
                </>
              ) : installPhase === 'failed' ? (
                <>
                  <RefreshCw className="w-4 h-4" />
                  আবার চেষ্টা করুন
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  আপডেট করুন
                </>
              )}
            </button>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleLater}
                className="flex-1 py-2.5 px-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold"
              >
                পরে করবো
              </button>
              {localInfo && !localInfo.hasNativeInstaller && (
                <button
                  type="button"
                  onClick={handleAlreadyInstalled}
                  className="flex-1 py-2.5 px-3 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold"
                >
                  ইতিমধ্যে আপডেট করেছি
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
