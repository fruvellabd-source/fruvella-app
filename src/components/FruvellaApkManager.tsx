import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Image as ImageIcon,
  Power,
  Smartphone,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getAdminToken } from '../api.ts';
import { isSafeClientLogoUrl } from './FruitVisual.tsx';

interface ApkStatus {
  available: boolean;
  storage?: 'github-releases' | 'cloudflare-r2' | 'local-server';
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
const DEFAULT_APK_VERSION = '1.7';
const DEFAULT_APK_VERSION_CODE = '8';
const APP_ICON_PRIMARY = '/fruvella-app-icon.png';
const APP_ICON_FALLBACK = '/assets/aistudio/file_00000000ad108211a152b7272009ed8c_8f7fd492.png';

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

async function compressLogoFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('লোগো ফাইল পড়া সম্ভব হয়নি।'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('সঠিক ছবির ফাইল বেছে নিন (PNG/JPG/WEBP)।'));
      img.onload = () => {
        const attempts: Array<{ maxDim: number; type: 'image/png' | 'image/jpeg'; quality: number }> = [
          { maxDim: 220, type: 'image/png', quality: 0.9 },
          { maxDim: 220, type: 'image/jpeg', quality: 0.84 },
          { maxDim: 160, type: 'image/jpeg', quality: 0.72 },
        ];
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('ছবি প্রসেস করার ক্যানভাস তৈরি করা যায়নি।'));
          return;
        }
        for (const attempt of attempts) {
          const scale = Math.min(1, attempt.maxDim / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          canvas.width = w;
          canvas.height = h;
          ctx.clearRect(0, 0, w, h);
          if (attempt.type === 'image/jpeg') {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
          }
          ctx.drawImage(img, 0, 0, w, h);
          const out = canvas.toDataURL(attempt.type, attempt.quality);
          if (out.length <= 240_000) {
            resolve(out);
            return;
          }
        }
        reject(new Error('লোগোর ছবিটি খুব বড়। অনুগ্রহ করে ছোট ছবি বেছে নিন।'));
      };
      if (typeof reader.result === 'string') {
        img.src = reader.result;
      } else {
        reject(new Error('ছবি লোড করা যায়নি।'));
      }
    };
    reader.readAsDataURL(file);
  });
}

export function FruvellaApkManager({
  notify,
  settings,
  busy = false,
  onSaveApkSettings,
}: {
  notify: (msg: string) => void;
  settings?: Record<string, string>;
  busy?: boolean;
  onSaveApkSettings: (updates: Record<string, string>, successMsg: string) => Promise<boolean>;
}) {
  const [status, setStatus] = useState<ApkStatus | null>(null);
  const [workerOnline, setWorkerOnline] = useState<boolean | null>(null);

  const savedVersion = String(settings?.apk_version || '').trim() || DEFAULT_APK_VERSION;
  const savedVersionCode = String(settings?.apk_version_code || '').trim() || DEFAULT_APK_VERSION_CODE;
  const apkDownloadEnabled = settings?.apk_download_enabled !== 'false';
  const savedDisableReason = String(settings?.apk_disable_reason || '').trim();
  const savedDisableLogo = String(settings?.apk_disable_logo || '').trim();

  const [versionInput, setVersionInput] = useState(savedVersion);
  const [versionCodeInput, setVersionCodeInput] = useState(savedVersionCode);
  const [versionError, setVersionError] = useState('');
  const [savingVersion, setSavingVersion] = useState(false);

  const [showDisableEditor, setShowDisableEditor] = useState(false);
  const [disableReasonInput, setDisableReasonInput] = useState(savedDisableReason);
  const [disableReasonError, setDisableReasonError] = useState('');
  const [disableLogoInput, setDisableLogoInput] = useState(savedDisableLogo);
  const [disableLogoError, setDisableLogoError] = useState('');
  const [savingToggle, setSavingToggle] = useState(false);
  const [savingLogo, setSavingLogo] = useState(false);
  const [apkEnableDraft, setApkEnableDraft] = useState(false);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [confirmRemoveOpen, setConfirmRemoveOpen] = useState(false);
  const [r2ConfigError, setR2ConfigError] = useState('');
  const [copied, setCopied] = useState(false);

  const [appIconSrc, setAppIconSrc] = useState<string>(APP_ICON_PRIMARY);
  const [appIconFailed, setAppIconFailed] = useState(false);
  const [disableLogoFailed, setDisableLogoFailed] = useState(false);

  useEffect(() => {
    setVersionInput(savedVersion);
  }, [savedVersion]);

  useEffect(() => {
    setVersionCodeInput(savedVersionCode);
  }, [savedVersionCode]);

  useEffect(() => {
    setDisableReasonInput(savedDisableReason);
  }, [savedDisableReason]);

  useEffect(() => {
    setDisableLogoInput(savedDisableLogo);
    setDisableLogoFailed(false);
  }, [savedDisableLogo]);

  useEffect(() => {
    if (apkDownloadEnabled) {
      setApkEnableDraft(false);
    }
  }, [apkDownloadEnabled]);

  const loadStatus = useCallback(async () => {
    setR2ConfigError('');
    const pubData = await fetchJsonIfValid('/api/apk/status', { cache: 'no-store' });
    if (pubData && pubData.available) {
      setWorkerOnline(true);
      setStatus(pubData);
      return;
    }

    const token = getAdminToken();
    const serverData = await fetchJsonIfValid('/api/admin/apk/status', {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: 'no-store',
    });
    if (serverData && serverData.available) {
      setWorkerOnline(true);
      setStatus(serverData);
      return;
    }

    // Static hosting fallback: query GitHub Releases directly via fetchRemoteApkStatus
    try {
      const ghRes = await fetch('https://api.github.com/repos/fruvellabd-source/fruvella-app/releases/latest', {
        cache: 'no-store',
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (ghRes.ok) {
        const gh = await ghRes.json();
        const assets = Array.isArray(gh?.assets) ? gh.assets : [];
        const apkAsset =
          assets.find((a: any) => String(a?.name || '').toLowerCase() === 'fruvella-client.apk') ||
          assets.find((a: any) => String(a?.name || '').toLowerCase().endsWith('.apk'));
        if (apkAsset && Number(apkAsset.size || 0) >= 1024) {
          const rawTag = String(gh.tag_name || '').trim().replace(/^v/i, '');
          const codeMatch = /(?:versionCode|Code|Build)\s*[:#]?\s*(\d+)/i.exec(
            `${String(gh.name || '')} ${String(gh.body || '')}`
          );
          const parsedCode = codeMatch ? parseInt(codeMatch[1], 10) : null;
          setWorkerOnline(Boolean(pubData));
          setStatus({
            available: true,
            storage: 'github-releases',
            url: DIRECT_APK_URL,
            downloadPageUrl: '/download/client',
            fileName: String(apkAsset.name || 'fruvella-client.apk'),
            versionLabel: rawTag || null,
            versionCode: parsedCode && Number.isFinite(parsedCode) && parsedCode > 0 ? parsedCode : null,
            sizeBytes: Number(apkAsset.size || 0),
            sha256: null,
            updatedAt: String(apkAsset.updated_at || gh.published_at || '') || null,
          });
          return;
        }
      }
    } catch {
      // ignore GitHub fallback error
    }

    if (pubData || serverData) {
      setWorkerOnline(true);
      setStatus(pubData || serverData);
      return;
    }
    setWorkerOnline(false);
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  async function handleCopy() {
    if (!navigator.clipboard?.writeText) {
      notify('কপি করা যায়নি। অনুগ্রহ করে লিংকটি ম্যানুয়ালি কপি করুন।');
      return;
    }
    try {
      await navigator.clipboard.writeText(DIRECT_APK_URL);
      setCopied(true);
      notify('APK ডাউনলোড লিংক কপি হয়েছে!');
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
      notify('কপি করা যায়নি। অনুগ্রহ করে লিংকটি ম্যানুয়ালি কপি করুন।');
    }
  }

  function handleAppIconError() {
    if (appIconSrc === APP_ICON_PRIMARY) {
      setAppIconSrc(APP_ICON_FALLBACK);
    } else {
      setAppIconFailed(true);
    }
  }

  async function handleSaveVersionSet() {
    const cleanVer = versionInput.trim();
    const rawCode = versionCodeInput.trim();

    if (!cleanVer || cleanVer.length > 32) {
      const msg = 'সঠিক ভার্সন নম্বর লিখুন (যেমন: 1.7)।';
      setVersionError(msg);
      notify(msg);
      return;
    }
    if (!/^\d+$/.test(rawCode)) {
      const msg = 'Version Code অবশ্যই শুধুমাত্র পূর্ণ সংখ্যা (যেমন: 8) হতে হবে।';
      setVersionError(msg);
      notify(msg);
      return;
    }
    const parsedCode = Number(rawCode);
    if (!Number.isInteger(parsedCode) || parsedCode < 1 || parsedCode > 1000000) {
      const msg = 'Version Code অবশ্যই ১ বা তার বেশি একটি পূর্ণ সংখ্যা হতে হবে।';
      setVersionError(msg);
      notify(msg);
      return;
    }

    setVersionError('');
    setSavingVersion(true);
    try {
      const ok = await onSaveApkSettings(
        {
          apk_version: cleanVer,
          apk_version_code: String(parsedCode),
        },
        `APK ভার্সন সফলভাবে v${cleanVer} (Version Code ${parsedCode}) সেট হয়েছে!`
      );
      if (!ok) {
        setVersionError('ভার্সন সংরক্ষণ করা যায়নি। আবার চেষ্টা করুন।');
      }
    } finally {
      setSavingVersion(false);
    }
  }

  async function handleConfirmDisable() {
    const cleanReason = disableReasonInput.trim();
    if (!cleanReason) {
      const msg = 'বন্ধ করার কারণ লেখা বাধ্যতামূলক। শুধু ফাঁকা জায়গা দিলে ডাউনলোড বন্ধ করা যাবে না।';
      setDisableReasonError(msg);
      notify(msg);
      return;
    }

    const cleanLogo = disableLogoInput.trim();
    if (cleanLogo && !isSafeClientLogoUrl(cleanLogo)) {
      const msg = 'কারণের লোগোটি সঠিক ছবি (PNG/JPG/WEBP/GIF) বা https:// লিংক হতে হবে।';
      setDisableLogoError(msg);
      notify(msg);
      return;
    }
    if (cleanLogo.length > 700000) {
      const msg = 'কারণের লোগোর আকার ৭০০ KB-এর কম হতে হবে।';
      setDisableLogoError(msg);
      notify(msg);
      return;
    }

    setDisableReasonError('');
    setDisableLogoError('');
    setSavingToggle(true);
    try {
      const ok = await onSaveApkSettings(
        {
          apk_download_enabled: 'false',
          apk_disable_reason: cleanReason.slice(0, 1000),
          apk_disable_logo: cleanLogo,
        },
        'অ্যাপ ডাউনলোড ১ চাপে বন্ধ করা হয়েছে এবং কারণ সংরক্ষণ হয়েছে।'
      );
      if (ok) {
        setShowDisableEditor(false);
      } else {
        setDisableReasonError('সেভ সফল হয়নি, তাই ডাউনলোড আগের অবস্থাতেই আছে। আবার চেষ্টা করুন।');
      }
    } finally {
      setSavingToggle(false);
    }
  }

  async function handleReEnable() {
    setDisableReasonError('');
    setSavingToggle(true);
    try {
      const ok = await onSaveApkSettings(
        {
          apk_download_enabled: 'true',
        },
        'অ্যাপ ডাউনলোড পুনরায় চালু হয়েছে! সদস্যরা এখন স্বাভাবিকভাবে ডাউনলোড করতে পারবেন।'
      );
      if (ok) {
        setShowDisableEditor(false);
        setApkEnableDraft(false);
        setDisableReasonError('');
      } else {
        setDisableReasonError('চালু করা সেভ হয়নি, তাই ডাউনলোড আগের অবস্থাতেই আছে। আবার চেষ্টা করুন।');
      }
    } finally {
      setSavingToggle(false);
    }
  }

  async function handleSaveDisableLogoOnly(nextLogoValue?: string) {
    const targetLogo = (nextLogoValue !== undefined ? nextLogoValue : disableLogoInput).trim();
    if (targetLogo && !isSafeClientLogoUrl(targetLogo)) {
      const msg = 'কারণের লোগোটি সঠিক ছবি বা https:// লিংক হতে হবে।';
      setDisableLogoError(msg);
      notify(msg);
      return;
    }
    if (targetLogo.length > 700000) {
      const msg = 'কারণের লোগোর আকার ৭০০ KB-এর কম হতে হবে।';
      setDisableLogoError(msg);
      notify(msg);
      return;
    }
    setDisableLogoError('');
    setSavingLogo(true);
    try {
      const ok = await onSaveApkSettings(
        {
          apk_disable_logo: targetLogo,
        },
        targetLogo
          ? 'বন্ধ করার কারণের পপআপ লোগো সফলভাবে সংরক্ষণ হয়েছে!'
          : 'কারণের পপআপ লোগো মুছে ফেলা হয়েছে।'
      );
      if (ok) {
        setDisableLogoInput(targetLogo);
        setDisableLogoFailed(false);
      }
    } finally {
      setSavingLogo(false);
    }
  }

  async function handlePopupLogoFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setDisableLogoError('');
    try {
      const dataUrl = await compressLogoFileToDataUrl(file);
      setDisableLogoInput(dataUrl);
      setDisableLogoFailed(false);
      notify('লোগো নির্বাচিত হয়েছে! সংরক্ষণ করতে "লোগো সংরক্ষণ" বা "বন্ধ নিশ্চিত করুন" চাপুন।');
    } catch (err: any) {
      const msg = err?.message || 'লোগো প্রসেস করা যায়নি।';
      setDisableLogoError(msg);
      notify(msg);
    }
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
      notify('ভার্সন নম্বর লিখুন (যেমন 1.7)।');
      return;
    }

    setUploading(true);
    try {
      const safeVer = encodeURIComponent(versionInput.trim() || DEFAULT_APK_VERSION);
      const parsedCode = Math.max(1, Math.floor(Number(versionCodeInput) || Number(DEFAULT_APK_VERSION_CODE)));
      const uploadQuery = `version=${safeVer}&versionCode=${parsedCode}`;
      const token = getAdminToken();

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
        notify('সরাসরি রিলিজের জন্য GitHub Actions থেকে Build Fruvella APK চালান (স্ট্যাটিক হোস্টিংয়ে লোকাল আপলোড নেই)।');
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json?.ok) {
        notify(json.error || 'APK আপলোড ব্যর্থ হয়েছে।');
        return;
      }
      setStatus(json.status || null);
      setSelectedFile(null);
      notify('fruvella-client.apk সফলভাবে সার্ভারে আপলোড হয়েছে!');
    } catch {
      notify('APK আপলোড করার সময় নেটওয়ার্ক সমস্যা হয়েছে।');
    } finally {
      setUploading(false);
    }
  }

  async function handleRemove() {
    if (!status?.available) return;
    setRemoving(true);
    try {
      if (status.storage === 'github-releases') {
        setConfirmRemoveOpen(false);
        notify('GitHub Releases-এর ফাইল সরাতে GitHub Repository -> Releases থেকে মুছুন।');
        return;
      }
      const token = getAdminToken();
      const res = await fetch('/api/admin/apk', {
        method: 'DELETE',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const resCt = (res.headers.get('content-type') || '').toLowerCase();
      const json = resCt.includes('application/json') ? await res.json().catch(() => ({})) : {};
      if (res.ok && resCt.includes('application/json') && json?.ok) {
        setConfirmRemoveOpen(false);
        await loadStatus();
        notify('আপলোডকৃত APK সরানো হয়েছে।');
      } else {
        notify(json?.error || 'APK সরানো যায়নি।');
      }
    } catch {
      notify('APK সরানোর সময় সমস্যা হয়েছে।');
    } finally {
      setRemoving(false);
    }
  }

  const hasValidPreviewLogo = Boolean(disableLogoInput.trim()) && !disableLogoFailed && isSafeClientLogoUrl(disableLogoInput);

  return (
    <div className="p-4 sm:p-5 rounded-2xl bg-rose-50/70 border border-rose-200 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          {!appIconFailed ? (
            <div className="w-12 h-12 rounded-xl bg-white border border-rose-200 overflow-hidden shadow-xs shrink-0 flex items-center justify-center">
              <img
                src={appIconSrc}
                alt="FRUVELLA App Icon"
                onError={handleAppIconError}
                className="w-full h-full object-cover"
              />
            </div>
          ) : (
            <div className="w-12 h-12 rounded-xl bg-[#C8102E] text-white flex items-center justify-center shrink-0">
              <Smartphone className="w-6 h-6" />
            </div>
          )}
          <div>
            <h3 className="font-bold text-sm text-slate-900">
              FRUVELLA Android APK ডাউনলোড সিস্টেম (GitHub Releases)
            </h3>
            <p className="text-xs text-slate-600">
              GitHub Actions থেকে তৈরি APK সরাসরি GitHub Releases ও Cloudflare Worker প্রক্সির মাধ্যমে এই স্থায়ী লিংকে ডাউনলোড হবে।
            </p>
          </div>
        </div>
        <div className="flex flex-col items-end gap-1 shrink-0">
          <span
            className={`px-2.5 py-1 rounded-full text-[11px] font-bold ${
              status?.available
                ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                : workerOnline === false
                ? 'bg-rose-100 text-rose-800 border border-rose-200'
                : 'bg-amber-100 text-amber-800 border border-amber-200'
            }`}
          >
            {status?.available
              ? status.storage === 'github-releases'
                ? 'GitHub Release চালু'
                : 'সার্ভার চালু আছে'
              : workerOnline === false
              ? 'Worker সংযুক্ত নয়'
              : 'রিলিজ বাকি'}
          </span>
          <span
            className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold border ${
              apkDownloadEnabled
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-rose-100 text-rose-900 border-rose-300'
            }`}
          >
            {apkDownloadEnabled ? 'ডাউনলোড চালু' : 'ডাউনলোড বন্ধ'}
          </span>
        </div>
      </div>

      {!apkDownloadEnabled && (
        <div className="p-3.5 rounded-xl bg-rose-100/80 border border-rose-300 text-xs text-rose-950 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-extrabold flex items-center gap-1.5 text-[#C8102E]">
              <Ban className="w-4 h-4 shrink-0" />
              সদস্য অ্যাপে APK ডাউনলোড বর্তমানে বন্ধ রয়েছে
            </span>
            <button
              type="button"
              onClick={() => {
                setShowDisableEditor((prev) => !prev);
                setDisableReasonError('');
              }}
              className="text-[11px] font-bold underline text-[#C8102E]"
            >
              {showDisableEditor ? 'সম্পাদনা বন্ধ করুন' : 'কারণ / লোগো পরিবর্তন করুন'}
            </button>
          </div>
          <p className="leading-relaxed bg-white/80 rounded-lg p-2.5 border border-rose-200 text-slate-800">
            <strong className="text-slate-900">কারণ:</strong> {savedDisableReason || 'সাময়িকভাবে ডাউনলোড বন্ধ রাখা হয়েছে।'}
          </p>
        </div>
      )}

      {workerOnline === false && (
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 leading-relaxed">
          <strong>তথ্য:</strong> <code className="font-mono">fruvella.xyz/api/apk/*</code> ও <code className="font-mono">fruvella.xyz/download/client/fruvella-client.apk</code> রুট Cloudflare Dashboard-এ Worker হিসেবে ডিপ্লয় করলে সরাসরি GitHub Releases থেকে ফাইল নামবে।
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

      {/* Active Persisted APK Info */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs bg-white p-3 rounded-xl border border-slate-200">
        <div>
          <span className="text-slate-500 block">সক্রিয় ভার্সন</span>
          <strong className="text-slate-900">
            v{savedVersion} (Code {savedVersionCode})
          </strong>
        </div>
        <div>
          <span className="text-slate-500 block">ফাইল</span>
          <strong className="text-slate-900">fruvella-client.apk</strong>
        </div>
        <div>
          <span className="text-slate-500 block">সাইজ</span>
          <strong className="text-slate-900">{status?.available ? formatBytes(status.sizeBytes) : '—'}</strong>
        </div>
        <div>
          <span className="text-slate-500 block">অবস্থা</span>
          <strong className={apkDownloadEnabled ? 'text-emerald-700' : 'text-[#C8102E]'}>
            {apkDownloadEnabled ? 'ডাউনলোড সক্রিয়' : 'ডাউনলোড বন্ধ'}
          </strong>
        </div>
      </div>

      {/* Version + Version Code + "সেট করুন" Button */}
      <div className="p-3.5 rounded-xl bg-white border border-slate-200 space-y-2.5">
        <div className="flex flex-col sm:flex-row sm:items-end gap-2.5">
          <div className="flex-1 min-w-[110px]">
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
              ভার্সন নম্বর
            </label>
            <input
              type="text"
              value={versionInput}
              onChange={(e) => {
                setVersionInput(e.target.value);
                if (versionError) setVersionError('');
              }}
              placeholder={DEFAULT_APK_VERSION}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-mono"
            />
          </div>
          <div className="flex-1 min-w-[110px]">
            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
              Version Code
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={versionCodeInput}
              onChange={(e) => {
                setVersionCodeInput(e.target.value);
                if (versionError) setVersionError('');
              }}
              placeholder={DEFAULT_APK_VERSION_CODE}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-mono"
            />
          </div>
          <button
            type="button"
            disabled={savingVersion || busy}
            onClick={handleSaveVersionSet}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white transition-colors shrink-0 min-h-[36px]"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            {savingVersion ? 'সেট হচ্ছে…' : 'সেট করুন'}
          </button>
        </div>
        {versionError && (
          <p className="text-[11px] font-bold text-[#C8102E] flex items-center gap-1">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            {versionError}
          </p>
        )}
      </div>

      {/* APK Upload + "১ চাপে যোগ করুন" + directly below it "১ চাপে বন্ধ করুন" / "পুনরায় চালু করুন" */}
      <div className="space-y-2.5">
        <label
          className={`w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold cursor-pointer border transition-colors ${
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
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-200 disabled:text-slate-500 text-white transition-colors"
        >
          <Upload className="w-4 h-4" />
          {uploading ? 'আপলোড হচ্ছে…' : '১ চাপে যোগ করুন'}
        </button>

        {apkDownloadEnabled ? (
          <button
            type="button"
            disabled={savingToggle || busy}
            onClick={() => {
              setShowDisableEditor((prev) => !prev);
              setDisableReasonError('');
            }}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white transition-colors shadow-xs"
          >
            <Ban className="w-4 h-4" />
            ১ চাপে বন্ধ করুন
          </button>
        ) : apkEnableDraft ? (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 space-y-2">
            <p className="text-[11px] font-bold text-amber-900">
              ডাউনলোড পুনরায় চালু করার জন্য প্রস্তুত — এখনো সেভ হয়নি
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={savingToggle || busy}
                onClick={handleReEnable}
                className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white transition-colors shadow-xs"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                {savingToggle ? 'সেট হচ্ছে…' : 'সেট করুন'}
              </button>
              <button
                type="button"
                disabled={savingToggle || busy}
                onClick={() => {
                  setApkEnableDraft(false);
                  setDisableReasonError('');
                }}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-200 hover:bg-slate-300 text-slate-800 transition-colors"
              >
                বাতিল
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            disabled={savingToggle || busy}
            onClick={() => {
              setDisableReasonError('');
              setApkEnableDraft(true);
            }}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white transition-colors shadow-xs"
          >
            <Power className="w-4 h-4" />
            পুনরায় চালু করুন
          </button>
        )}
        {!showDisableEditor && disableReasonError && (
          <p className="text-[11px] font-bold text-[#C8102E] flex items-center gap-1">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            {disableReasonError}
          </p>
        )}

        {status?.available && (
          <div className="flex items-center gap-2 pt-1">
            <a
              href={DIRECT_APK_URL}
              download="fruvella-client.apk"
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-emerald-300 bg-emerald-50 text-emerald-800 text-xs font-bold"
            >
              <Download className="w-3.5 h-3.5" />
              টেস্ট ডাউনলোড
            </a>
            <button
              type="button"
              disabled={removing || busy}
              onClick={() => setConfirmRemoveOpen(true)}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-rose-300 bg-white hover:bg-rose-50 disabled:opacity-60 text-rose-700 text-xs font-bold"
            >
              <Trash2 className="w-3.5 h-3.5" />
              সরান
            </button>
          </div>
        )}
        {r2ConfigError && (
          <p className="text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 flex items-start gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{r2ConfigError}</span>
          </p>
        )}
      </div>

      {/* Disable Reason Box (Mandatory when clicking "১ চাপে বন্ধ করুন" or editing) */}
      {showDisableEditor && (
        <div className="p-4 rounded-2xl bg-white border-2 border-[#C8102E]/40 space-y-3 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-extrabold text-[#C8102E] flex items-center gap-1.5">
              <Ban className="w-4 h-4" />
              {apkDownloadEnabled ? 'অ্যাপ ডাউনলোড বন্ধ করার কারণ লিখুন' : 'বন্ধ করার কারণ ও লোগো পরিবর্তন করুন'}
            </h4>
            <button
              type="button"
              onClick={() => {
                setShowDisableEditor(false);
                setDisableReasonError('');
              }}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-700"
              aria-label="বন্ধ করুন"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] font-bold text-slate-700">
              বন্ধ করার কারণ (বাধ্যতামূলক) *
            </label>
            <textarea
              rows={3}
              value={disableReasonInput}
              onChange={(e) => {
                setDisableReasonInput(e.target.value);
                if (disableReasonError) setDisableReasonError('');
              }}
              placeholder="যেমন: নতুন ভার্সন আপডেটের কাজ চলছে, কিছুক্ষণ পর আবার ডাউনলোড করুন।"
              className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-[#C8102E]"
            />
            {disableReasonError && (
              <p className="text-[11px] font-bold text-[#C8102E] flex items-center gap-1 pt-0.5">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                {disableReasonError}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              disabled={savingToggle || busy}
              onClick={handleConfirmDisable}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white text-xs font-bold"
            >
              <Ban className="w-3.5 h-3.5" />
              {savingToggle
                ? 'সংরক্ষণ হচ্ছে…'
                : apkDownloadEnabled
                ? 'বন্ধ নিশ্চিত করুন'
                : 'কারণ আপডেট করুন'}
            </button>
            <button
              type="button"
              onClick={() => {
                setShowDisableEditor(false);
                setDisableReasonError('');
              }}
              className="px-4 py-2.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold"
            >
              বাতিল
            </button>
          </div>
        </div>
      )}

      {/* Separate Popup Logo Section for Disable-Reason Modal */}
      <div className="p-3.5 rounded-xl bg-white border border-slate-200 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <ImageIcon className="w-4 h-4 text-[#C8102E]" />
              বন্ধ করার কারণের পপআপ লোগো (আলাদা লোগো)
            </h4>
            <p className="text-[11px] text-slate-500 mt-0.5">
              ডাউনলোড বন্ধ থাকলে সদস্যকে দেখানো পপআপের উপরে এই আলাদা লোগো প্রদর্শিত হবে।
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 p-2.5 rounded-xl bg-slate-50 border border-slate-200">
          {hasValidPreviewLogo ? (
            <div className="w-14 h-14 rounded-xl bg-white border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center p-1">
              <img
                src={disableLogoInput.trim()}
                alt="কারণের পপআপ লোগো"
                referrerPolicy="no-referrer"
                onError={() => setDisableLogoFailed(true)}
                className="w-full h-full object-contain"
              />
            </div>
          ) : (
            <div className="w-14 h-14 rounded-xl bg-slate-200/70 text-slate-500 shrink-0 flex items-center justify-center">
              <ImageIcon className="w-6 h-6" />
            </div>
          )}
          <div className="flex-1 min-w-0 text-[11px] text-slate-600">
            {hasValidPreviewLogo ? (
              <span className="font-semibold text-emerald-700 block">
                পপআপের আলাদা লোগো প্রস্তুত আছে।
              </span>
            ) : (
              <span>কোনো আলাদা লোগো সেট করা নেই (পপআপে শুধু লেখা ও আইকন দেখাবে)।</span>
            )}
          </div>
        </div>

        <div className="space-y-2">
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={handlePopupLogoFileSelect}
            className="block w-full text-xs text-slate-700 file:mr-3 file:py-1.5 file:px-3 file:rounded-xl file:border-0 file:bg-slate-800 file:text-white file:font-bold hover:file:bg-slate-900"
          />
          <input
            type="text"
            value={disableLogoInput}
            onChange={(e) => {
              setDisableLogoInput(e.target.value);
              setDisableLogoFailed(false);
              if (disableLogoError) setDisableLogoError('');
            }}
            placeholder="অথবা ছবির সরাসরি লিংক দিন (https://...)"
            className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-mono"
          />
          {disableLogoError && (
            <p className="text-[11px] font-bold text-[#C8102E] flex items-center gap-1">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              {disableLogoError}
            </p>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={savingLogo || busy}
            onClick={() => handleSaveDisableLogoOnly()}
            className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-bold"
          >
            {savingLogo ? 'সংরক্ষণ হচ্ছে…' : 'কারণের লোগো সংরক্ষণ'}
          </button>
          {Boolean(disableLogoInput.trim() || savedDisableLogo) && (
            <button
              type="button"
              disabled={savingLogo || busy}
              onClick={() => handleSaveDisableLogoOnly('')}
              className="px-3.5 py-2 rounded-xl border border-rose-300 bg-white hover:bg-rose-50 disabled:opacity-60 text-rose-700 text-xs font-bold"
            >
              লোগো মুছুন
            </button>
          )}
        </div>
      </div>

      {confirmRemoveOpen && (
        <div className="fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-2xl shadow-2xl border border-rose-200 p-5 space-y-4">
            <div className="space-y-1.5">
              <h3 className="text-base font-extrabold text-rose-800">
                APK ফাইল সরানো নিশ্চিত করুন
              </h3>
              <p className="text-xs text-slate-700 leading-relaxed">
                আপনি কি নিশ্চিতভাবে আপলোডকৃত <strong>fruvella-client.apk</strong> ফাইলটি সরাতে চান? সরালে ডাউনলোড লিংক থেকে নতুন ফাইল পাওয়া যাবে না।
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={removing}
                onClick={() => setConfirmRemoveOpen(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={removing}
                onClick={() => void handleRemove()}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-bold"
              >
                {removing ? 'সরানো হচ্ছে…' : 'হ্যাঁ, সরিয়ে দিন'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
