import React, { useState } from 'react';
import { Download, CheckCircle2, Smartphone, Share, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

export function PWAInstallButton({
  variant = 'primary',
  label,
  appTitle = 'FRUVELLA',
  iconSrc = '/pwa-192x192.png',
  className = '',
  onOpenInstallGuide,
}: {
  variant?: 'primary' | 'compact' | 'light-pill' | 'admin-pill';
  label?: string;
  appTitle?: string;
  iconSrc?: string;
  className?: string;
  onOpenInstallGuide?: () => void;
}) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  if (isInstalled) {
    if (variant === 'compact' || variant === 'light-pill' || variant === 'admin-pill') return null;
    return (
      <div className="w-full py-3 px-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2">
        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
        <span>{appTitle} অ্যাপ ইতিমধ্যে ইনস্টল করা আছে (Standalone Mode)</span>
      </div>
    );
  }

  async function handleClick() {
    if (isInstallable) {
      const outcome = await install();
      if (outcome === 'accepted') return;
    }
    if (onOpenInstallGuide) {
      onOpenInstallGuide();
      return;
    }
    setShowGuideModal(true);
  }

  return (
    <>
      {variant === 'admin-pill' ? (
        <button
          type="button"
          onClick={handleClick}
          className={`py-2 px-3 rounded-xl bg-emerald-700 hover:bg-emerald-600 border border-emerald-500 text-xs font-bold text-white inline-flex items-center justify-center gap-1.5 transition-colors ${className}`}
        >
          <Download className="w-3.5 h-3.5 shrink-0" />
          <span>{label || `${appTitle} অ্যাপ ইনস্টল`}</span>
        </button>
      ) : variant === 'light-pill' ? (
        <button
          type="button"
          onClick={handleClick}
          className={`w-full py-3 px-4 rounded-2xl bg-white/95 hover:bg-rose-50 border border-white text-[#C8102E] font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2 shadow-md transition-colors ${className}`}
        >
          <Download className="w-4 h-4 shrink-0" />
          <span>{label || (isInstallable ? `${appTitle} অ্যাপ ইনস্টল করুন` : 'মোবাইল অ্যাপ হিসেবে ইনস্টল করুন')}</span>
        </button>
      ) : variant === 'compact' ? (
        <button
          type="button"
          onClick={handleClick}
          className={`w-full rounded-2xl bg-gradient-to-r from-[#0A0A0C] to-[#1F2937] text-white px-4 py-3 flex items-center justify-between gap-3 shadow-sm hover:opacity-95 transition-opacity ${className}`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={iconSrc}
              alt={appTitle}
              className="w-9 h-9 rounded-xl shrink-0 border border-white/20"
            />
            <div className="text-left min-w-0">
              <p className="text-xs font-extrabold truncate">{label || `${appTitle} অ্যাপ ইনস্টল করুন`}</p>
              <p className="text-[10px] text-slate-300 truncate">
                {isInstallable
                  ? 'Android Chrome থেকে ১-ক্লিকে হোম স্ক্রিনে যোগ করুন'
                  : 'Standalone অ্যাপ মোড ও অফলাইন সাপোর্ট'}
              </p>
            </div>
          </div>
          <span className="shrink-0 px-3 py-1.5 rounded-full bg-[#C8102E] text-white text-[11px] font-bold inline-flex items-center gap-1">
            <Download className="w-3.5 h-3.5" />
            ইনস্টল
          </span>
        </button>
      ) : (
        <button
          type="button"
          onClick={handleClick}
          className={`w-full py-3.5 px-5 rounded-full bg-[#C8102E] hover:bg-[#A50D26] text-white font-bold text-sm shadow-md transition-all inline-flex items-center justify-center gap-2 min-h-[46px] ${className}`}
        >
          <Download className="w-4 h-4 shrink-0" />
          <span>{label || (isInstallable ? 'এখনই অ্যাপ ইনস্টল করুন' : 'হোম স্ক্রিনে অ্যাপ ইনস্টল করুন')}</span>
        </button>
      )}

      {showGuideModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-3xl p-5 space-y-4 text-left shadow-2xl">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Smartphone className="w-5 h-5 text-[#C8102E]" />
                <h3 className="font-bold text-base text-slate-900">{appTitle} অ্যাপ ইনস্টল গাইড</h3>
              </div>
              <button type="button" onClick={() => setShowGuideModal(false)}>
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>

            {isIOS ? (
              <div className="space-y-2.5 text-xs text-slate-700 leading-relaxed bg-slate-50 border border-slate-200 rounded-2xl p-4">
                <p className="font-bold text-slate-900">iPhone / iPad Safari নির্দেশনা:</p>
                <ol className="list-decimal pl-4 space-y-1.5">
                  <li>
                    নিচের বার থেকে{' '}
                    <span className="inline-flex items-center gap-1 font-bold text-[#C8102E]">
                      <Share className="w-3.5 h-3.5" /> Share
                    </span>{' '}
                    আইকনে ট্যাপ করুন।
                  </li>
                  <li>
                    <strong>&quot;Add to Home Screen&quot;</strong> সিলেক্ট করুন।
                  </li>
                  <li>
                    ডান পাশের <strong>&quot;Add&quot;</strong> বাটনে চাপলেই হোম স্ক্রিনে FRUVELLA অ্যাপ যুক্ত হবে।
                  </li>
                </ol>
              </div>
            ) : (
              <div className="space-y-2.5 text-xs text-slate-700 leading-relaxed bg-slate-50 border border-slate-200 rounded-2xl p-4">
                <p className="font-bold text-slate-900">Android Chrome নির্দেশনা:</p>
                <ol className="list-decimal pl-4 space-y-1.5">
                  <li>
                    Chrome ব্রাউজারের ডান উপরের <strong>⋮ (Menu)</strong> আইকনে ট্যাপ করুন।
                  </li>
                  <li>
                    <strong>&quot;Install app&quot;</strong> অথবা{' '}
                    <strong>&quot;Add to Home screen&quot;</strong> অপশনে ট্যাপ করুন।
                  </li>
                  <li>
                    <strong>&quot;Install&quot;</strong> নিশ্চিত করলেই ফোনে FRUVELLA লোগো ও Splash Screen-সহ Standalone অ্যাপ চালু হবে।
                  </li>
                </ol>
              </div>
            )}

            <button
              type="button"
              onClick={() => setShowGuideModal(false)}
              className="w-full py-3 rounded-full bg-[#C8102E] text-white font-bold text-sm"
            >
              বুঝেছি
            </button>
          </div>
        </div>
      )}
    </>
  );
}
