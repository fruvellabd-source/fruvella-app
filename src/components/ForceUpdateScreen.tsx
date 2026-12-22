import React, { useEffect } from 'react';
import { ArrowRight, Download, ShieldAlert } from 'lucide-react';
import {
  AppVersionConfig,
  getEffectiveCurrentAppVersion,
  sanitizeForceUpdateUrl,
} from '../lib/forceUpdate.ts';
import { FruvellaAppleLogo } from './FruitVisual.tsx';

interface ForceUpdateScreenProps {
  config: AppVersionConfig;
}

export function ForceUpdateScreen({ config }: ForceUpdateScreenProps) {
  const targetUrl = sanitizeForceUpdateUrl(config.updateUrl);
  const currentVersion = getEffectiveCurrentAppVersion();
  const displayLatest = String(config.latestVersion || '').replace(/^v/i, '');

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const prevOverflow = document.body.style.overflow;
    const prevOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.body.style.overscrollBehavior = 'none';

    const lockHistory = () => {
      try {
        window.history.pushState({ fruvellaForceUpdate: true }, '', window.location.href);
      } catch {
        // ignore history API restriction
      }
    };

    lockHistory();

    const handlePopState = () => {
      lockHistory();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' ||
        e.key === 'Esc' ||
        e.key === 'BrowserBack' ||
        e.key === 'GoBack'
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    window.addEventListener('popstate', handlePopState);
    window.addEventListener('keydown', handleKeyDown, true);

    return () => {
      document.body.style.overflow = prevOverflow;
      document.body.style.overscrollBehavior = prevOverscroll;
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-[9999] min-h-screen w-full overflow-y-auto bg-gradient-to-b from-[#C8102E] via-[#9E0B22] to-[#0A0A0C] flex items-center justify-center p-5 select-none"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="fruvella-force-update-title"
      aria-describedby="fruvella-force-update-desc"
    >
      <div className="pointer-events-none absolute -top-24 -right-24 w-72 h-72 rounded-full bg-amber-300/15 blur-3xl" />
      <div className="pointer-events-none absolute -bottom-24 -left-24 w-72 h-72 rounded-full bg-rose-400/20 blur-3xl" />

      <div className="relative w-full max-w-sm rounded-[28px] bg-white shadow-[0_24px_70px_rgba(0,0,0,0.45)] border border-white/60 overflow-hidden">
        <div className="bg-gradient-to-br from-[#C8102E] via-[#B10E28] to-[#8A0A1E] px-6 pt-7 pb-6 text-center text-white relative">
          <div className="inline-flex items-center justify-center p-2.5 rounded-[22px] bg-white/15 ring-1 ring-white/30 shadow-lg backdrop-blur-sm mb-3">
            <FruvellaAppleLogo size="lg" light />
          </div>
          <p className="text-[11px] font-display font-bold tracking-[0.2em] text-amber-200 uppercase">
            FRUVELLA
          </p>
        </div>

        <div className="px-6 pt-6 pb-7 text-center space-y-5 bg-[#F7FAF7]/60">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-rose-50 border border-rose-200/80 flex items-center justify-center shadow-xs">
            <ShieldAlert className="w-7 h-7 text-[#C8102E]" />
          </div>

          <div className="space-y-2">
            <h1
              id="fruvella-force-update-title"
              className="text-2xl font-extrabold text-slate-900 tracking-tight leading-snug"
            >
              নতুন আপডেট এসেছে
            </h1>
            <p
              id="fruvella-force-update-desc"
              className="text-sm font-medium text-slate-600 leading-relaxed"
            >
              অ্যাপ ব্যবহার করতে হলে আপডেট করতে হবে।
            </p>
          </div>

          <div className="flex items-center justify-center gap-2.5 text-xs font-mono-num bg-white border border-slate-200/90 rounded-2xl py-2.5 px-4 shadow-2xs">
            <span className="text-slate-500 font-semibold">v{currentVersion}</span>
            <ArrowRight className="w-3.5 h-3.5 text-[#C8102E]" />
            <span className="text-emerald-700 font-extrabold">
              v{displayLatest || currentVersion}
            </span>
          </div>

          <a
            href={targetUrl}
            target="_top"
            rel="noopener noreferrer"
            className="w-full py-3.5 px-5 rounded-2xl bg-gradient-to-r from-[#C8102E] to-[#9E0B22] hover:from-[#B10E28] hover:to-[#8A0A1E] active:scale-[0.99] text-white font-extrabold text-base shadow-[0_10px_24px_rgba(200,16,46,0.32)] flex items-center justify-center gap-2.5 transition-all"
          >
            <Download className="w-5 h-5" />
            আপডেট করুন
          </a>
        </div>
      </div>
    </div>
  );
}
