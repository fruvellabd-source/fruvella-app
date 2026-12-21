import React, { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Download, ExternalLink, Smartphone, Trash2, Upload } from 'lucide-react';
import { getAdminToken } from '../api.ts';

interface ApkStatus {
  available: boolean;
  url: string;
  downloadPageUrl: string;
  fileName: string;
  versionLabel: string | null;
  sizeBytes: number;
  sha256: string | null;
  updatedAt: string | null;
}

const DIRECT_APK_URL = 'https://fruvella.xyz/download/client/fruvella-client.apk';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(2)} MB` : `${Math.round(bytes / 1024)} KB`;
}

export function FruvellaApkManager({ notify }: { notify: (msg: string) => void }) {
  const [status, setStatus] = useState<ApkStatus | null>(null);
  const [versionInput, setVersionInput] = useState('1.0.0');
  const [uploading, setUploading] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const token = getAdminToken();
      const res = await fetch('/api/admin/apk/status', {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        cache: 'no-store',
      });
      if (res.ok) {
        const data = (await res.json()) as ApkStatus;
        setStatus(data);
        if (data.versionLabel) setVersionInput(data.versionLabel);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  function handleCopy() {
    navigator.clipboard?.writeText(DIRECT_APK_URL).catch(() => {});
    setCopied(true);
    notify('APK ডাউনলোড লিংক কপি হয়েছে!');
    setTimeout(() => setCopied(false), 2000);
  }

  async function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.apk')) {
      notify('শুধু সাইন করা .apk ফাইল আপলোড করুন।');
      return;
    }
    if (file.size > 150 * 1024 * 1024) {
      notify('APK ফাইল ১৫০ MB-এর বেশি হতে পারবে না।');
      return;
    }

    setUploading(true);
    try {
      const token = getAdminToken();
      const safeVer = encodeURIComponent(versionInput.trim() || '1.0.0');
      const res = await fetch(`/api/admin/apk/upload?version=${safeVer}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/vnd.android.package-archive',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: file,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        notify(json.error || 'APK আপলোড ব্যর্থ হয়েছে।');
        return;
      }
      setStatus(json.status || null);
      notify('fruvella-client.apk সফলভাবে আপলোড হয়েছে!');
    } catch {
      notify('APK আপলোড করার সময় নেটওয়ার্ক সমস্যা হয়েছে।');
    } finally {
      setUploading(false);
    }
  }

  async function handleRemove() {
    if (!status?.available) return;
    try {
      const token = getAdminToken();
      const res = await fetch('/api/admin/apk', {
        method: 'DELETE',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (res.ok) {
        await loadStatus();
        notify('আপলোডকৃত APK সরানো হয়েছে।');
      } else {
        notify('APK সরানো যায়নি।');
      }
    } catch {
      notify('APK সরানোর সময় সমস্যা হয়েছে।');
    }
  }

  return (
    <div className="p-4 sm:p-5 rounded-2xl bg-rose-50/70 border border-rose-200 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-11 h-11 rounded-xl bg-[#C8102E] text-white flex items-center justify-center shrink-0">
            <Smartphone className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-bold text-sm text-slate-900">
              FRUVELLA Android APK ডাউনলোড সিস্টেম
            </h3>
            <p className="text-xs text-slate-600">
              সদস্যদের দেওয়ার জন্য সরাসরি ডাউনলোড লিংক (ডাউনলোড শেষে Install/Update অপশন আসবে)।
            </p>
          </div>
        </div>
        <span
          className={`px-2.5 py-1 rounded-full text-[11px] font-bold shrink-0 ${
            status?.available
              ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
              : 'bg-amber-100 text-amber-800 border border-amber-200'
          }`}
        >
          {status?.available ? 'চালু আছে' : 'APK আপলোড বাকি'}
        </span>
      </div>

      <div className="p-3 rounded-xl bg-white border border-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <code className="text-xs font-mono text-[#C8102E] break-all">{DIRECT_APK_URL}</code>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#C8102E] hover:bg-[#A50D26] text-white text-xs font-bold transition-colors"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? 'কপি হয়েছে' : 'লিংক কপি'}
          </button>
          <a
            href="/download/client"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            পেজ দেখুন
          </a>
        </div>
      </div>

      {status?.available && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs bg-white p-3 rounded-xl border border-slate-200">
          <div>
            <span className="text-slate-500 block">ফাইল</span>
            <strong className="text-slate-900">fruvella-client.apk</strong>
          </div>
          <div>
            <span className="text-slate-500 block">ভার্সন</span>
            <strong className="text-slate-900">{status.versionLabel || '—'}</strong>
          </div>
          <div>
            <span className="text-slate-500 block">সাইজ</span>
            <strong className="text-slate-900">{formatBytes(status.sizeBytes)}</strong>
          </div>
          <div>
            <span className="text-slate-500 block">SHA-256</span>
            <strong className="text-slate-900 font-mono text-[10px] break-all">
              {status.sha256 ? `${status.sha256.slice(0, 14)}…` : '—'}
            </strong>
          </div>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-end gap-3">
        <div className="sm:w-40">
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            ভার্সন নম্বর
          </label>
          <input
            type="text"
            value={versionInput}
            onChange={(e) => setVersionInput(e.target.value)}
            placeholder="1.0.0"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-mono"
          />
        </div>
        <label
          className={`inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer transition-colors ${
            uploading
              ? 'bg-slate-200 text-slate-500 cursor-not-allowed'
              : 'bg-emerald-700 hover:bg-emerald-800 text-white'
          }`}
        >
          <Upload className="w-4 h-4" />
          {uploading ? 'আপলোড হচ্ছে…' : 'সাইন করা .apk আপলোড করুন'}
          <input
            type="file"
            accept=".apk,application/vnd.android.package-archive"
            disabled={uploading}
            onChange={handleFileUpload}
            className="hidden"
          />
        </label>
        {status?.available && (
          <>
            <a
              href="/download/client/fruvella-client.apk"
              download="fruvella-client.apk"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-emerald-300 bg-emerald-50 text-emerald-800 text-xs font-bold"
            >
              <Download className="w-3.5 h-3.5" />
              টেস্ট ডাউনলোড
            </a>
            <button
              type="button"
              onClick={handleRemove}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-rose-300 bg-white hover:bg-rose-50 text-rose-700 text-xs font-bold"
            >
              <Trash2 className="w-3.5 h-3.5" />
              সরান
            </button>
          </>
        )}
      </div>
    </div>
  );
}
