import React, { useCallback, useEffect, useState } from 'react';
import { Check, Copy, Download, ExternalLink, Smartphone, Trash2, Upload } from 'lucide-react';
import { getAdminToken } from '../api.ts';
import { auth } from '../firebase.ts';

interface ApkStatus {
  available: boolean;
  storage?: 'cloudflare-r2' | 'local-server';
  url: string;
  downloadPageUrl: string;
  fileName: string;
  versionLabel: string | null;
  versionCode?: number | null;
  sizeBytes: number;
  sha256: string | null;
  updatedAt: string | null;
}

const DIRECT_APK_URL = 'https://fruvella.xyz/download/client/fruvella-client.apk';
const R2_WORKER_BASE = String((import.meta as any)?.env?.VITE_R2_APK_WORKER_URL || '').replace(/\/+$/, '');

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(2)} MB` : `${Math.round(bytes / 1024)} KB`;
}

async function fetchJsonIfValid(url: string, init?: RequestInit): Promise<ApkStatus | null> {
  try {
    const res = await fetch(url, init);
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || !ct.includes('application/json')) return null;
    return (await res.json()) as ApkStatus;
  } catch {
    return null;
  }
}

export function FruvellaApkManager({ notify }: { notify: (msg: string) => void }) {
  const [status, setStatus] = useState<ApkStatus | null>(null);
  const [workerOnline, setWorkerOnline] = useState<boolean | null>(null);
  const [versionInput, setVersionInput] = useState('1.5');
  const [versionCodeInput, setVersionCodeInput] = useState('6');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [copied, setCopied] = useState(false);

  const loadStatus = useCallback(async () => {
    // Prefer Cloudflare R2 Worker status on live fruvella.xyz (or configured VITE_R2_APK_WORKER_URL)
    const r2Url = `${R2_WORKER_BASE}/api/apk/r2/status`;
    const r2Data = await fetchJsonIfValid(r2Url, { cache: 'no-store' });
    if (r2Data) {
      setWorkerOnline(true);
      setStatus(r2Data);
      if (r2Data.versionLabel) setVersionInput(r2Data.versionLabel);
      if (r2Data.versionCode) setVersionCodeInput(String(r2Data.versionCode));
      return;
    }
    const token = getAdminToken();
    const serverData = await fetchJsonIfValid('/api/admin/apk/status', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
    });
    if (serverData) {
      setWorkerOnline(serverData.storage === 'cloudflare-r2');
      setStatus(serverData);
      if (serverData.versionLabel) setVersionInput(serverData.versionLabel);
      if (serverData.versionCode) setVersionCodeInput(String(serverData.versionCode));
      return;
    }
    setWorkerOnline(false);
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

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.apk')) {
      notify('শুধু সাইন করা .apk ফাইল বেছে নিন।');
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      notify('APK ফাইল ১০০ MB-এর বেশি হতে পারবে না (Cloudflare Workers Free সীমা)।');
      return;
    }
    setSelectedFile(file);
  }

  async function handleFileUpload() {
    const file = selectedFile;
    if (!file) {
      notify('প্রথমে একটি সাইন করা .apk ফাইল বেছে নিন।');
      return;
    }
    if (!versionInput.trim()) {
      notify('ভার্সন নম্বর লিখুন (যেমন 1.0.0 বা 1.5)।');
      return;
    }

    setUploading(true);
    try {
      const safeVer = encodeURIComponent(versionInput.trim() || '1.0.0');
      const parsedCode = Math.max(1, Math.floor(Number(versionCodeInput) || 1));
      const uploadQuery = `version=${safeVer}&versionCode=${parsedCode}`;
      const token = getAdminToken();
      let r2BlockedReason = '';

      // 1) Try Cloudflare R2 Worker directly using logged-in Firebase Admin ID Token (works on static Spark Hosting!)
      const firebaseIdToken = await auth.currentUser?.getIdToken().catch(() => null);
      if (firebaseIdToken) {
        const r2Res = await fetch(`${R2_WORKER_BASE}/api/apk/r2/upload?${uploadQuery}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/vnd.android.package-archive',
            Authorization: `Bearer ${firebaseIdToken}`,
          },
          body: file,
        }).catch(() => null);
        if (r2Res) {
          const ct = (r2Res.headers.get('content-type') || '').toLowerCase();
          if (ct.includes('application/json')) {
            const r2Json = await r2Res.json().catch(() => ({}));
            if (r2Res.ok && r2Json?.ok) {
              setWorkerOnline(true);
              setStatus(r2Json.status || null);
              setSelectedFile(null);
              notify('fruvella-client.apk সফলভাবে Cloudflare R2-তে আপলোড হয়েছে!');
              return;
            }
            if (r2Res.status !== 404 && r2Res.status !== 405) {
              notify(r2Json.error || 'Cloudflare R2-তে APK আপলোড ব্যর্থ হয়েছে।');
              return;
            }
          } else {
            r2BlockedReason =
              'fruvella.xyz-এ Cloudflare Worker (/api/apk/*) এখনো রাউট করা হয়নি — Cloudflare-এ Orange Cloud ও Worker Deploy প্রয়োজন।';
          }
        }
      }

      // 2) Fallback to Express server /api/admin/apk/upload (strictly require JSON + ok:true, reject HTML SPA fallback!)
      const res = await fetch(`/api/admin/apk/upload?${uploadQuery}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/vnd.android.package-archive',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: file,
      });
      const resCt = (res.headers.get('content-type') || '').toLowerCase();
      if (!resCt.includes('application/json')) {
        setWorkerOnline(false);
        notify(
          r2BlockedReason ||
            'APK আপলোড রুট পাওয়া যায়নি (HTML এসেছে)। Cloudflare Worker ডিপ্লয় ও fruvella.xyz প্রক্সি চালু করুন।'
        );
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        notify(json.error || 'APK আপলোড ব্যর্থ হয়েছে। Cloudflare Worker চালু আছে কি না যাচাই করুন।');
        return;
      }
      setStatus(json.status || null);
      setSelectedFile(null);
      notify(
        json.status?.storage === 'cloudflare-r2'
          ? 'fruvella-client.apk সফলভাবে Cloudflare R2-তে আপলোড হয়েছে!'
          : 'fruvella-client.apk সফলভাবে সার্ভারে আপলোড হয়েছে!'
      );
    } catch {
      notify('APK আপলোড করার সময় নেটওয়ার্ক সমস্যা হয়েছে।');
    } finally {
      setUploading(false);
    }
  }

  async function handleRemove() {
    if (!status?.available) return;
    try {
      const firebaseIdToken = await auth.currentUser?.getIdToken().catch(() => null);
      if (status.storage === 'cloudflare-r2' && firebaseIdToken) {
        const r2Del = await fetch(`${R2_WORKER_BASE}/api/apk/r2`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${firebaseIdToken}` },
        }).catch(() => null);
        if (r2Del && (r2Del.headers.get('content-type') || '').toLowerCase().includes('application/json')) {
          const r2DelJson = await r2Del.json().catch(() => ({}));
          if (r2Del.ok && r2DelJson?.ok) {
            await loadStatus();
            notify('Cloudflare R2 থেকে APK সরানো হয়েছে।');
            return;
          }
          notify(r2DelJson.error || 'Cloudflare R2 থেকে APK সরানো যায়নি।');
          return;
        }
      }
      const token = getAdminToken();
      const res = await fetch('/api/admin/apk', {
        method: 'DELETE',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const resCt = (res.headers.get('content-type') || '').toLowerCase();
      const json = resCt.includes('application/json') ? await res.json().catch(() => ({})) : {};
      if (res.ok && resCt.includes('application/json') && json?.ok) {
        await loadStatus();
        notify('আপলোডকৃত APK সরানো হয়েছে।');
      } else {
        notify(json?.error || 'APK সরানো যায়নি (Cloudflare Worker/Server সংযোগ নেই)।');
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
              FRUVELLA Android APK ডাউনলোড সিস্টেম (Cloudflare R2)
            </h3>
            <p className="text-xs text-slate-600">
              Firebase Spark Free রেখে Cloudflare Worker + R2 দিয়ে সরাসরি ডাউনলোড ও Install/Update চালু হবে।
            </p>
          </div>
        </div>
        <span
          className={`px-2.5 py-1 rounded-full text-[11px] font-bold shrink-0 ${
            status?.available
              ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
              : workerOnline === false
              ? 'bg-rose-100 text-rose-800 border border-rose-200'
              : 'bg-amber-100 text-amber-800 border border-amber-200'
          }`}
        >
          {status?.available
            ? status.storage === 'cloudflare-r2'
              ? 'R2 চালু আছে'
              : 'সার্ভার চালু আছে'
            : workerOnline === false
            ? 'Worker সংযুক্ত নয়'
            : 'APK আপলোড বাকি'}
        </span>
      </div>

      {workerOnline === false && (
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed">
          <strong>সতর্কতা:</strong> এই মুহূর্তে <code className="font-mono">fruvella.xyz/api/apk/*</code> রুটটি Cloudflare Worker-এ যাচ্ছে না (সরাসরি Firebase Hosting-এ হিট হচ্ছে, তাই <code className="font-mono">.apk</code> HTTP 412 দেখাচ্ছে)। Cloudflare DNS-এ Orange Cloud চালু করে <code className="font-mono">cloudflare-worker/</code> ডিপ্লয় করলে সরাসরি R2 আপলোড ও ডাউনলোড চালু হবে।
        </div>
      )}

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
            <strong className="text-slate-900">
              {status.versionLabel || '—'}
              {status.versionCode ? ` (Build ${status.versionCode})` : ''}
            </strong>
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
        <div className="sm:w-32">
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            ভার্সন নম্বর
          </label>
          <input
            type="text"
            value={versionInput}
            onChange={(e) => setVersionInput(e.target.value)}
            placeholder="1.5"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-mono"
          />
        </div>
        <div className="sm:w-28">
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            Version Code
          </label>
          <input
            type="number"
            min={1}
            value={versionCodeInput}
            onChange={(e) => setVersionCodeInput(e.target.value)}
            placeholder="6"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-mono"
          />
        </div>
        <label
          className={`inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-bold cursor-pointer border transition-colors ${
            uploading
              ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
              : 'bg-white hover:bg-slate-50 border-slate-300 text-slate-800'
          }`}
        >
          <Smartphone className="w-4 h-4" />
          {selectedFile ? `${selectedFile.name} (${formatBytes(selectedFile.size)})` : 'APK বেছে নিন'}
          <input
            type="file"
            accept=".apk,application/vnd.android.package-archive"
            disabled={uploading}
            onChange={handleFileSelect}
            className="hidden"
          />
        </label>
        <button
          type="button"
          disabled={uploading || !selectedFile}
          onClick={handleFileUpload}
          className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-bold bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-200 disabled:text-slate-500 text-white transition-colors"
        >
          <Upload className="w-4 h-4" />
          {uploading ? 'আপলোড হচ্ছে…' : '১ চাপে যোগ করুন'}
        </button>
        {status?.available && (
          <>
            <a
              href={DIRECT_APK_URL}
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

