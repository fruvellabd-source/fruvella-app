import React from 'react';
import { WifiOff, RefreshCw } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus.ts';

export function OfflineBanner({ syncing = false }: { syncing?: boolean }) {
  const isOnline = useOnlineStatus();

  if (isOnline && !syncing) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`px-3.5 py-2 text-xs font-bold flex items-center justify-center gap-2 ${
        !isOnline
          ? 'bg-amber-950 text-amber-100 border-b border-amber-700/60'
          : 'bg-emerald-900 text-emerald-50 border-b border-emerald-700/60'
      }`}
    >
      {!isOnline ? (
        <>
          <WifiOff className="w-3.5 h-3.5 shrink-0 text-amber-300" />
          <span>আপনি এখন অফলাইনে আছেন — সংযোগ ফিরলে ডেটা স্বয়ংক্রিয়ভাবে সিঙ্ক হবে।</span>
        </>
      ) : (
        <>
          <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin text-emerald-300" />
          <span>অনলাইন সংযোগ ফিরেছে — ডেটা সিঙ্ক হচ্ছে...</span>
        </>
      )}
    </div>
  );
}
