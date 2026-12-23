import React, { useEffect, useState } from 'react';
import { CheckCircle2, Download, RefreshCw, ShieldCheck, Smartphone, X } from 'lucide-react';
import {
  dismissUpdateForSession,
  fetchRemoteApkStatus,
  getLocalInstalledApkInfo,
  isNewerApkAvailable,
  LocalInstalledApkInfo,
  RemoteApkStatus,
  triggerApkUpdateInstall,
} from '../lib/appUpdateChecker.ts';

function formatApkSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(2)} MB` : `${Math.round(bytes / 1024)} KB`;
}

export function AppUpdatePrompt() {
  const [remoteStatus, setRemoteStatus] = useState<RemoteApkStatus | null>(null);
  const [localInfo, setLocalInfo] = useState<LocalInstalledApkInfo | null>(null);
  const [visible, setVisible] = useState(false);
  const [installPhase, setInstallPhase] = useState<'idle' | 'downloading'>('idle');
  const [installHint, setInstallHint] = useState('');

  useEffect(() => {
    let active = true;
    const local = getLocalInstalledApkInfo();
    setLocalInfo(local);

    const checkForUpdate = () => {
      const currentLocal = getLocalInstalledApkInfo();
      if (active) setLocalInfo(currentLocal);
      fetchRemoteApkStatus()
        .then((status) => {
          if (!active || !status) return;
          if (isNewerApkAvailable(status, currentLocal)) {
            setRemoteStatus(status);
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

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  if (!visible || !remoteStatus) return null;

  function handleUpdateClick() {
    if (!remoteStatus) return;
    setInstallPhase('downloading');
    const mode = triggerApkUpdateInstall(remoteStatus);
    if (mode === 'native-installer') {
      setInstallHint(
        'আপডেট ফাইল ডাউনলোড শুরু হয়েছে! ডাউনলোড শেষ হলেই স্বয়ংক্রিয়ভাবে Install পপ-আপ আসবে (পুরনো অ্যাপ ডিলিট হবে না)।'
      );
    } else {
      setInstallHint(
        'নতুন APK ডাউনলোড শুরু হয়েছে। ডাউনলোড শেষ হলে নোটিফিকেশনে ট্যাপ করে Install চাপুন — পুরনো অ্যাপ ডিলিট করার প্রয়োজন নেই।'
      );
      dismissUpdateForSession(remoteStatus, true);
    }
  }

  function handleLater() {
    if (remoteStatus) {
      dismissUpdateForSession(remoteStatus, false);
    }
    setVisible(false);
  }

  function handleAlreadyInstalled() {
    if (remoteStatus) {
      dismissUpdateForSession(remoteStatus, true);
    }
    setVisible(false);
  }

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

          {installHint && (
            <div className="flex items-start gap-2 p-3 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 leading-relaxed">
              <CheckCircle2 className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <p>{installHint}</p>
            </div>
          )}

          <div className="space-y-2">
            <button
              type="button"
              onClick={handleUpdateClick}
              className="w-full py-3 px-4 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] text-white font-bold text-sm flex items-center justify-center gap-2 shadow-sm transition-colors"
            >
              {installPhase === 'downloading' ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  পুনরায় ডাউনলোড ও ইনস্টল করুন
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  আপডেট ডাউনলোড ও ইনস্টল করুন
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
