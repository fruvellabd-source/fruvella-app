import React, { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  Clock,
  CheckCircle2,
  Edit3,
  Gift,
  ShieldCheck,
  Smartphone,
  Wallet,
  Building2,
  Newspaper,
  X,
  Headphones,
  KeyRound,
  Award,
  Sparkles,
  Users,
  Loader2,
  ZoomIn,
  Check,
  Download,
  RefreshCw,
  AlertCircle,
  Ban,
  Upload,
} from 'lucide-react';
import { compressImageToDataUrl } from '../lib/firebaseMedia.tsx';
import { formatBdt, formatCountdown, formatDateTimeBn } from '../api.ts';
import {
  fetchRemoteApkStatus,
  getLocalInstalledApkInfo,
  RemoteApkStatus,
  triggerApkUpdateInstall,
} from '../lib/appUpdateChecker.ts';
import {
  fetchAppSettingsFromFirestore,
  subscribeAppSettingsFromFirestore,
} from '../lib/firebaseCatalogSync.ts';
import { isSafeClientLogoUrl } from './FruitVisual.tsx';
import {
  DailyLedgerEntry,
  MerchantAccountType,
  NotificationItem,
  OrderRecord,
  PaymentAccount,
  PaymentChangeRequest,
  Product,
  TopupRequest,
  TransactionRecord,
  UserProfile,
  WithdrawRequest,
} from '../types.ts';
import { FruitVisual, FruvellaLogo } from './FruitVisual.tsx';
import { localizeMessage, useLang } from '../lib/i18n.tsx';

export function SubPageHeader({
  title,
  onBack,
  rightAction,
  crimson = false,
}: {
  title: string;
  onBack: () => void;
  rightAction?: React.ReactNode;
  crimson?: boolean;
}) {
  const { isBn } = useLang();
  return (
    <div
      className={`sticky top-0 z-20 min-h-14 app-header-safe pb-2 px-4 flex items-center justify-between border-b ${
        crimson
          ? 'bg-[#C8102E] text-white border-[#A50D26]'
          : 'bg-white text-slate-900 border-slate-200'
      }`}
    >
      <button
        type="button"
        onClick={onBack}
        className={`inline-flex items-center gap-1 text-sm font-semibold min-h-[40px] ${
          crimson ? 'text-white hover:text-rose-100' : 'text-slate-700 hover:text-[#C8102E]'
        }`}
      >
        <ChevronLeft className="w-4 h-4" />
        {isBn ? 'ফেরত' : 'Back'}
      </button>
      <h1 className="font-bold text-base truncate">{title}</h1>
      <div className="min-w-[48px] flex justify-end">{rightAction}</div>
    </div>
  );
}

/* ============================================================================
 * 1. APP DOWNLOAD & IN-PLACE UPDATE VIEW
 * ========================================================================== */
const APP_DOWNLOAD_ICON_PRIMARY = '/fruvella-app-icon.png';
const APP_DOWNLOAD_ICON_FALLBACK = '/assets/aistudio/file_00000000ad108211a152b7272009ed8c_8f7fd492.png';

export function AppDownloadView({
  onBack,
  settings,
}: {
  onBack: () => void;
  settings?: Record<string, string>;
}) {
  const { isBn } = useLang();
  const [apkStatus, setApkStatus] = useState<RemoteApkStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [startedType, setStartedType] = useState<'native-installer' | 'browser' | null>(null);
  const [fsSettings, setFsSettings] = useState<Record<string, string>>({});
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [appIconSrc, setAppIconSrc] = useState(APP_DOWNLOAD_ICON_PRIMARY);
  const [appIconFailed, setAppIconFailed] = useState(false);
  const [disableLogoFailed, setDisableLogoFailed] = useState(false);
  const [disabledModalOpen, setDisabledModalOpen] = useState(false);
  const autoShownDisabledRef = useRef(false);
  const localInfo = getLocalInstalledApkInfo();

  const mergedSettings = { ...(settings || {}), ...fsSettings };
  const rawApkEnabled = String(mergedSettings.apk_download_enabled ?? 'true').trim().toLowerCase();
  const apkDownloadEnabled = !(rawApkEnabled === 'false' || rawApkEnabled === '0' || rawApkEnabled === 'off' || rawApkEnabled === 'no');
  const disableReason = String(mergedSettings.apk_disable_reason || '').trim();
  const disableLogoRaw = String(mergedSettings.apk_disable_logo || '').trim();
  const hasDisableLogo = Boolean(disableLogoRaw) && !disableLogoFailed && isSafeClientLogoUrl(disableLogoRaw);

  const displayVersion = String(mergedSettings.apk_version || '').trim() || '1.7';
  const rawCode = String(mergedSettings.apk_version_code || '').trim();
  const displayVersionCode =
    /^\d+$/.test(rawCode) && Number(rawCode) >= 1 ? Number(rawCode) : 8;

  useEffect(() => {
    setDisableLogoFailed(false);
  }, [disableLogoRaw]);

  useEffect(() => {
    let active = true;
    fetchRemoteApkStatus()
      .then((res) => {
        if (active) setApkStatus(res);
      })
      .finally(() => {
        if (active) setLoadingStatus(false);
      });

    fetchAppSettingsFromFirestore()
      .then((res) => {
        if (active && res) setFsSettings(res);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setSettingsLoaded(true);
      });

    const unsub = subscribeAppSettingsFromFirestore((live) => {
      if (active) {
        setFsSettings(live);
        setSettingsLoaded(true);
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!apkDownloadEnabled) {
      if (!autoShownDisabledRef.current) {
        autoShownDisabledRef.current = true;
        setDisabledModalOpen(true);
      }
      setStartedType(null);
    } else {
      autoShownDisabledRef.current = false;
      setDisabledModalOpen(false);
    }
  }, [apkDownloadEnabled]);

  function handleAppIconError() {
    if (appIconSrc === APP_DOWNLOAD_ICON_PRIMARY) {
      setAppIconSrc(APP_DOWNLOAD_ICON_FALLBACK);
    } else {
      setAppIconFailed(true);
    }
  }

  function handleDownloadOrUpdate() {
    if (!apkDownloadEnabled) {
      setDisabledModalOpen(true);
      return;
    }
    const targetStatus: RemoteApkStatus = apkStatus?.available
      ? {
          ...apkStatus,
          versionLabel: displayVersion,
          versionCode: displayVersionCode,
        }
      : {
          available: true,
          url: 'https://github.com/fruvellabd-source/fruvella-app/releases/latest/download/fruvella-client.apk',
          versionLabel: displayVersion,
          versionCode: displayVersionCode,
          sizeBytes: 0,
        };
    const mode = triggerApkUpdateInstall(targetStatus);
    setStartedType(mode === 'native-installer' ? 'native-installer' : 'browser');
  }

  const startedMsg =
    startedType === 'native-installer'
      ? isBn
        ? 'আপডেট ফাইল ডাউনলোড শুরু হয়েছে। ডাউনলোড শেষ হলেই পুরনো অ্যাপ ডিলিট না করে সরাসরি Install স্ক্রিন আসবে।'
        : 'Update download started. Once finished, the Android installer will open directly without deleting the old app.'
      : startedType === 'browser'
      ? isBn
        ? 'fruvella-client.apk ডাউনলোড শুরু হয়েছে। ডাউনলোড শেষ হলে ফাইলে ট্যাপ করে Install / Update করুন।'
        : 'fruvella-client.apk download started. Tap the file once complete to Install or Update.'
      : '';

  const showBusyLoader = loadingStatus && !settingsLoaded && apkDownloadEnabled;

  // When APK download is disabled, show ONLY the popup modal (never render the download page underneath)
  if (!apkDownloadEnabled) {
    return (
      <div
        className="fixed inset-0 z-[95] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-labelledby="apk-disabled-modal-title"
      >
        <div className="w-full max-w-sm rounded-3xl bg-white border border-rose-200 shadow-2xl overflow-hidden animate-fade-in">
          <div className="flex justify-end px-4 pt-3">
            <button
              type="button"
              onClick={onBack}
              className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center transition-colors"
              aria-label={isBn ? 'বন্ধ করুন' : 'Close'}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="px-6 pb-6 pt-1 text-center space-y-4">
            {hasDisableLogo ? (
              <div className="w-24 h-24 rounded-2xl bg-slate-50 border border-slate-200 mx-auto overflow-hidden flex items-center justify-center p-2 shadow-xs">
                <img
                  src={disableLogoRaw}
                  alt={isBn ? 'অ্যাপ নোটিশ লোগো' : 'Notice Logo'}
                  referrerPolicy="no-referrer"
                  onError={() => setDisableLogoFailed(true)}
                  className="w-full h-full object-contain"
                />
              </div>
            ) : (
              <div className="w-16 h-16 rounded-2xl bg-rose-100 text-[#C8102E] mx-auto flex items-center justify-center">
                <Ban className="w-8 h-8" />
              </div>
            )}

            <div className="space-y-2">
              <h3
                id="apk-disabled-modal-title"
                className="text-lg font-extrabold text-slate-900"
              >
                {isBn ? 'অ্যাপ ডাউনলোড বন্ধ রয়েছে' : 'App Download Disabled'}
              </h3>
              <div className="p-3.5 rounded-2xl bg-rose-50/90 border border-rose-200 text-sm text-slate-800 leading-relaxed whitespace-pre-wrap break-words">
                {disableReason ||
                  (isBn
                    ? 'এই মুহূর্তে অ্যাপ ডাউনলোড সাময়িকভাবে বন্ধ রাখা হয়েছে। অনুগ্রহ করে পরে আবার চেষ্টা করুন।'
                    : 'App download is temporarily disabled. Please try again later.')}
              </div>
            </div>

            <button
              type="button"
              onClick={onBack}
              className="w-full py-3 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] text-white font-bold text-sm transition-colors shadow-sm"
            >
              {isBn ? 'বন্ধ করুন' : 'Close'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Silence unused lint for legacy modal state when enabled
  void disabledModalOpen;

  return (
    <div className="min-h-[82vh] bg-white flex flex-col">
      <div className="px-4 pt-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 text-sm font-semibold text-slate-700 hover:text-[#C8102E] min-h-[36px]"
        >
          <ChevronLeft className="w-4 h-4" />
          {isBn ? 'ফেরত' : 'Back'}
        </button>
      </div>
      <div className="flex-1 flex items-center justify-center p-6 sm:p-10">
        {showBusyLoader ? (
          <div className="w-full max-w-sm rounded-3xl bg-[#F7FAF7] border border-slate-200 p-8 text-center space-y-3 shadow-sm">
            <Loader2 className="w-8 h-8 text-[#C8102E] animate-spin mx-auto" />
            <p className="text-xs font-semibold text-slate-600">
              {isBn ? 'সর্বশেষ অ্যাপ ভার্সন যাচাই করা হচ্ছে…' : 'Checking latest app version…'}
            </p>
          </div>
        ) : (
          <div className="w-full max-w-sm rounded-3xl bg-[#F7FAF7] border border-rose-200 p-7 text-center space-y-5 shadow-sm">
            {!appIconFailed ? (
              <div className="w-20 h-20 rounded-2xl bg-white border border-rose-200 mx-auto overflow-hidden shadow-sm flex items-center justify-center">
                <img
                  src={appIconSrc}
                  alt="FRUVELLA App Icon"
                  onError={handleAppIconError}
                  className="w-full h-full object-cover"
                />
              </div>
            ) : (
              <div className="w-20 h-20 rounded-2xl bg-[#C8102E] text-white mx-auto flex items-center justify-center shadow-sm">
                <Smartphone className="w-9 h-9" />
              </div>
            )}

            <div className="space-y-1.5">
              <h2 className="text-xl font-extrabold text-slate-900">
                {isBn ? 'FRUVELLA Android অ্যাপ' : 'FRUVELLA Android App'}
              </h2>
              <p className="text-xs font-bold text-emerald-700">
                {isBn ? 'ভার্সন' : 'Version'} {displayVersion} (Build {displayVersionCode})
                {apkStatus?.sizeBytes && apkStatus.sizeBytes > 0
                  ? ` · ${
                      apkStatus.sizeBytes >= 1024 * 1024
                        ? `${(apkStatus.sizeBytes / (1024 * 1024)).toFixed(2)} MB`
                        : `${Math.round(apkStatus.sizeBytes / 1024)} KB`
                    }`
                  : ''}
              </p>
              <p className="text-xs text-slate-600 leading-relaxed">
                {isBn
                  ? 'নতুন ভার্সন ডাউনলোড করলে পুরনো অ্যাপ ডিলিট করার প্রয়োজন নেই — সরাসরি আপডেট হয়ে ইনস্টল হবে।'
                  : 'No need to uninstall the old app — the new version will update directly in place.'}
              </p>
              {localInfo.versionLabel && (
                <p className="text-[11px] font-semibold text-slate-500">
                  {isBn ? 'বর্তমান ইনস্টলকৃত ভার্সন:' : 'Installed Version:'} v{localInfo.versionLabel}
                  {localInfo.versionCode ? ` (Build ${localInfo.versionCode})` : ''}
                </p>
              )}
            </div>

            {startedMsg && (
              <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 text-left leading-relaxed">
                {startedMsg}
              </div>
            )}

            <button
              type="button"
              onClick={handleDownloadOrUpdate}
              className="w-full py-3 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] text-white font-bold text-sm transition-all shadow-sm flex items-center justify-center gap-2"
            >
              {startedMsg ? (
                <RefreshCw className="w-4 h-4" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              {localInfo.insideAndroidApp
                ? isBn
                  ? 'অ্যাপ আপডেট ও ইনস্টল করুন'
                  : 'Update & Install App'
                : isBn
                ? 'অফিশিয়াল APK ডাউনলোড করুন'
                : 'Download Official APK'}
            </button>

            <button
              type="button"
              onClick={onBack}
              className="w-full py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs transition-all"
            >
              {isBn ? 'ওয়েবসাইটে ফিরে যান' : 'Back to Website'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
 * 2. MY TEAM & INVITE QR VIEW (Matches "বন্ধুদের আমন্ত্রণ জানান" screenshot)
 * ========================================================================== */
export function TeamAndInviteView({
  user,
  referrals,
  teamTiers,
  referralBonusAmt,
  inviteLink,
  copiedText,
  onCopy,
  onBack,
  showBackHeader = false,
}: {
  user: UserProfile;
  referrals: any[];
  teamTiers?: {
    B: any[];
    C: any[];
    D: any[];
    percents: { B: number; C: number; D: number };
    fixedAmounts?: { B: number | null; C: number | null; D: number | null };
  };
  referralBonusAmt: number;
  inviteLink: string;
  copiedText: string;
  onCopy: (val: string) => void;
  onBack: () => void;
  showBackHeader?: boolean;
}) {
  const { isBn } = useLang();
  const [tierTab, setTierTab] = useState<'B' | 'C' | 'D'>('B');
  const pctB = teamTiers?.percents?.B ?? 15;
  const pctC = teamTiers?.percents?.C ?? 7;
  const pctD = teamTiers?.percents?.D ?? 4;
  const fixB = teamTiers?.fixedAmounts?.B ?? null;
  const fixC = teamTiers?.fixedAmounts?.C ?? null;
  const fixD = teamTiers?.fixedAmounts?.D ?? null;
  const listB = teamTiers?.B || referrals;
  const listC = teamTiers?.C || [];
  const listD = teamTiers?.D || [];
  const activeTierList = tierTab === 'B' ? listB : tierTab === 'C' ? listC : listD;
  const totalTeamMembers = listB.length + listC.length + listD.length;

  return (
    <div className="space-y-5">
      {showBackHeader && (
        <SubPageHeader title={isBn ? 'বন্ধুদের আমন্ত্রণ জানান' : 'Invite Friends'} onBack={onBack} />
      )}

      <div className="max-w-lg mx-auto px-4 pt-2 space-y-5">
        <div className="rounded-3xl bg-white border border-slate-200 p-6 sm:p-8 text-center space-y-5 shadow-sm">
          {!showBackHeader && (
            <h1 className="text-xl font-bold text-slate-900">
              {isBn ? 'বন্ধুদের আমন্ত্রণ জানান' : 'Invite Friends'}
            </h1>
          )}

          {/* Crimson Framed QR Code matching screenshot */}
          <div className="inline-block p-4 rounded-2xl bg-[#C8102E] shadow-sm">
            <div className="bg-white p-2.5 rounded-xl">
              <QRCodeSVG value={inviteLink} size={185} />
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold text-slate-500">
              {isBn ? 'আমন্ত্রণ কোড' : 'Invitation Code'}
            </p>
            <div className="flex items-center justify-between bg-[#0A0A0C] text-white rounded-full pl-5 pr-1.5 py-1.5">
              <span className="font-mono-num font-bold tracking-widest text-base">
                {user.referral_code}
              </span>
              <button
                type="button"
                onClick={() => onCopy(user.referral_code)}
                className="px-5 py-2 rounded-full bg-[#C8102E] hover:bg-[#A50D26] text-white text-xs font-bold min-h-[38px]"
              >
                {copiedText === user.referral_code
                  ? isBn
                    ? 'কপি হয়েছে'
                    : 'Copied'
                  : isBn
                  ? 'অনুলিপি'
                  : 'Copy'}
              </button>
            </div>
          </div>

          <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 text-xs font-mono-num text-slate-700 break-all">
            {inviteLink}
          </div>

          <button
            type="button"
            onClick={() => onCopy(inviteLink)}
            className="w-full py-3.5 rounded-full bg-[#C8102E] hover:bg-[#A50D26] text-white font-bold text-sm min-h-[46px]"
          >
            {isBn ? 'আমন্ত্রণ লিংক কপি করুন' : 'Copy Invite Link'}
          </button>
        </div>

        {/* Multi-Tier B / C / D Bonus Summary */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="rounded-2xl bg-white border border-rose-200 p-3 text-center shadow-sm">
            <p className="text-[11px] font-bold text-slate-600">{isBn ? 'লেভেল B' : 'Level B'}</p>
            <p className="text-lg font-extrabold font-mono-num text-[#C8102E]">
              {fixB !== null ? formatBdt(fixB) : `${pctB}%`}
            </p>
            <p className="text-[11px] text-slate-500 font-mono-num">
              {listB.length} {isBn ? 'জন' : 'members'}
            </p>
          </div>
          <div className="rounded-2xl bg-white border border-amber-200 p-3 text-center shadow-sm">
            <p className="text-[11px] font-bold text-slate-600">{isBn ? 'লেভেল C' : 'Level C'}</p>
            <p className="text-lg font-extrabold font-mono-num text-orange-600">
              {fixC !== null ? formatBdt(fixC) : `${pctC}%`}
            </p>
            <p className="text-[11px] text-slate-500 font-mono-num">
              {listC.length} {isBn ? 'জন' : 'members'}
            </p>
          </div>
          <div className="rounded-2xl bg-white border border-emerald-200 p-3 text-center shadow-sm">
            <p className="text-[11px] font-bold text-slate-600">{isBn ? 'লেভেল D' : 'Level D'}</p>
            <p className="text-lg font-extrabold font-mono-num text-emerald-700">
              {fixD !== null ? formatBdt(fixD) : `${pctD}%`}
            </p>
            <p className="text-[11px] text-slate-500 font-mono-num">
              {listD.length} {isBn ? 'জন' : 'members'}
            </p>
          </div>
        </div>

        {/* Team stats & invited members list */}
        <div className="rounded-3xl bg-white border border-slate-200 p-5 space-y-4 shadow-sm">
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-[#C8102E] text-white p-4">
              <p className="text-xs text-rose-100">{isBn ? 'মোট দলীয় সদস্য' : 'Total Team Members'}</p>
              <p className="text-xl font-bold font-mono-num mt-1">
                {totalTeamMembers} {isBn ? 'জন' : 'members'}
              </p>
            </div>
            <div className="rounded-2xl bg-[#0A0A0C] text-white p-4">
              <p className="text-xs text-slate-300">{isBn ? 'দলের আয় (আমন্ত্রণ বোনাস)' : 'Team Earnings'}</p>
              <p className="text-xl font-bold font-mono-num mt-1">
                {formatBdt(user.referral_bonus_total)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ['B', `${isBn ? 'লেভেল B' : 'Level B'} (${listB.length})`],
                ['C', `${isBn ? 'লেভেল C' : 'Level C'} (${listC.length})`],
                ['D', `${isBn ? 'লেভেল D' : 'Level D'} (${listD.length})`],
              ] as const
            ).map(([tier, label]) => (
              <button
                key={tier}
                type="button"
                onClick={() => setTierTab(tier)}
                className={`py-2 px-2 rounded-xl text-xs font-bold transition-colors ${
                  tierTab === tier
                    ? 'bg-[#C8102E] text-white shadow-sm'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div>
            <h2 className="font-bold text-sm text-slate-900 mb-2">
              {isBn
                ? `লেভেল ${tierTab} সদস্য তালিকা (${tierTab === 'B' ? pctB : tierTab === 'C' ? pctC : pctD}%)`
                : `Level ${tierTab} Members (${tierTab === 'B' ? pctB : tierTab === 'C' ? pctC : pctD}%)`}
            </h2>
            {activeTierList.length === 0 ? (
              <p className="text-xs text-slate-500 py-5 text-center">
                {isBn
                  ? `লেভেল ${tierTab}-তে এখনো কোনো সদস্য নেই।`
                  : `No members in Level ${tierTab} yet.`}
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {activeTierList.map((r: any) => (
                  <div key={r.id} className="py-2.5 flex items-center justify-between text-sm">
                    <div>
                      <p className="font-semibold text-slate-900">{r.name}</p>
                      <p className="text-xs text-slate-500 font-mono-num">
                        {r.phone ? `${r.phone} · ` : ''}
                        {r.member_code} · {formatDateTimeBn(r.created_at, isBn)}
                      </p>
                    </div>
                    <span className="text-xs font-bold text-[#C8102E]">
                      {tierTab === 'B'
                        ? `+${formatBdt(referralBonusAmt)} / ${pctB}%`
                        : `${tierTab === 'C' ? pctC : pctD}%`}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 3. NEWS VIEW (Matches "সংবাদ" screenshot with 100% FRUVELLA branding)
 * ========================================================================== */
export function NewsFeedView({
  notifications,
  announcement,
}: {
  notifications: NotificationItem[];
  announcement?: string;
}) {
  const { isBn } = useLang();
  const [selectedArticle, setSelectedArticle] = useState<{
    title: string;
    date: string;
    body: string;
    img: string;
  } | null>(null);

  const staticNews = [
    {
      title: isBn
        ? 'FRUVELLA প্রিমিয়াম ফল বাজার: বাংলাদেশে ডিজিটাল বাণিজ্যের নতুন দিগন্ত'
        : 'FRUVELLA Premium Fruit Market: A New Era of Digital Commerce in Bangladesh',
      date: isBn ? '১০/১২/২০২৬ ০৭:১০' : '12/10/2026 07:10',
      body: isBn
        ? announcement ||
          'FRUVELLA (ফ্রুভেলা) বিশ্বমানের তাজা ও প্রিমিয়াম বিদেশি ফল সংগ্রহ ও সরাসরি সদস্যদের অংশীদারিত্বের মাধ্যমে একটি স্বচ্ছ ও দীর্ঘমেয়াদি প্ল্যাটফর্ম পরিচালনা করছে। প্রতিদিন ২৪ ঘণ্টার নির্ধারিত নিয়মে সদস্যরা নিরাপদে তাদের হিসাব ও আয় পরিচালনা করতে পারেন।'
        : announcement
        ? localizeMessage(announcement, false)
        : 'FRUVELLA operates a transparent long-term platform focused on world-class fresh imported fruit harvests with direct member participation. Members safely manage their accounts and daily returns on a fixed 24-hour schedule.',
      img: '/src/assets/images/fruit_miyazaki_mango_1796899497250.jpg',
    },
    {
      title: isBn ? 'কেন FRUVELLA-কে বেছে নেবেন?' : 'Why Choose FRUVELLA?',
      date: isBn ? '০৮/১২/২০২৬ ১০:০০' : '12/08/2026 10:00',
      body: isBn
        ? 'প্রতিটি সদস্যের স্থায়ী আইডি, ব্যালেন্স ও পণ্যের তথ্য নিরাপদ সার্ভারে সংরক্ষিত থাকে। ২৪ থেকে ৪৮ ঘণ্টার মধ্যে দ্রুত উইথড্র নিষ্পত্তি, স্বচ্ছ ৯% হ্যান্ডলিং ফি, সাপ্তাহিক বেতন বোনাস ও সরাসরি লাইভ চ্যাট সহায়তার মাধ্যমে FRUVELLA সর্বোচ্চ আস্থা নিশ্চিত করে।'
        : 'Every member ID, balance, and product portfolio is secured on cloud servers. With 24–48 hour withdrawal processing, transparent 9% handling fee, Wednesday weekly bonuses, and live chat support, FRUVELLA ensures complete reliability.',
      img: '/src/assets/images/fruit_shine_muscat_1796899497916.jpg',
    },
    {
      title: isBn
        ? 'FRUVELLA বাংলাদেশ ব্যবসায়িক পরিকল্পনা ও সাপ্তাহিক বেতন কার্যক্রম'
        : 'FRUVELLA Bangladesh Business Plan & Weekly Bonus Program',
      date: isBn ? '০৫/১২/২০২৬ ১৩:৩৫' : '12/05/2026 13:35',
      body: isBn
        ? 'প্রতি সপ্তাহে সোমবার 00:00 থেকে রবিবার 23:59 পর্যন্ত ৫, ১০, ২০, ৪৫ এবং ১০০ জন বৈধ সদস্য আমন্ত্রণ জানালে সদস্যরা সরাসরি ৳৪০০ থেকে ৳১৫,০০০ পর্যন্ত সাপ্তাহিক বেতন বোনাস সংগ্রহ করতে পারবেন।'
        : 'Each week, inviting 5, 10, 20, 45, or 100 eligible members unlocks fixed Wednesday salary bonuses ranging from ৳400 up to ৳15,000.',
      img: '/src/assets/images/fruit_yubari_melon_1797237943008.jpg',
    },
    {
      title: isBn
        ? 'FRUVELLA সম্পর্কে — নিরাপদ সদস্য ও প্রিমিয়াম ফল প্ল্যাটফর্ম'
        : 'About FRUVELLA — Trusted Member & Premium Fruit Platform',
      date: isBn ? '০১/১২/২০২৬ ০৭:২৫' : '12/01/2026 07:25',
      body: isBn
        ? 'FRUVELLA-তে একজন সদস্যের কেবল একটিই স্থায়ী অ্যাকাউন্ট থাকে। প্রতিটি ফলের প্যাকেজের মেয়াদ, দৈনিক প্রাপ্তি, মোট প্রাপ্তি ও বোনাস অ্যাডমিন প্যানেল থেকে স্বচ্ছভাবে নির্ধারিত হয়।'
        : 'Each member holds one permanent account on FRUVELLA. Every product cycle, daily return, total yield, and bonus rule is transparently configured.',
      img: '/src/assets/images/fruit_white_strawberry_1796899499116.jpg',
    },
  ];

  const liveNoticeCards = notifications.slice(0, 4).map((n) => ({
    title: n.title_bn,
    date: formatDateTimeBn(n.created_at, isBn),
    body: n.body_bn,
    img: '/src/assets/images/fruit_dragon_kiwi_1796899499502.jpg',
  }));

  const articles = [...liveNoticeCards, ...staticNews];

  return (
    <div className="space-y-4 w-full px-4 pt-3">
      {/* Top Featured FRUVELLA Banner matching screenshot */}
      <div className="rounded-2xl overflow-hidden shadow-sm border border-slate-200 relative h-44 sm:h-56 bg-slate-900">
        <img
          src="/src/assets/images/fruvella_hero_banner_1796899496597.jpg"
          alt={isBn ? 'FRUVELLA সংবাদ' : 'FRUVELLA News'}
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent flex flex-col justify-end p-5">
          <span className="text-[11px] font-bold text-amber-300 inline-flex items-center gap-1">
            <Newspaper className="w-3.5 h-3.5" />{' '}
            {isBn ? 'অফিসিয়াল সংবাদ ও বিজ্ঞপ্তি' : 'Official News & Announcements'}
          </span>
          <h2 className="text-white font-bold text-lg sm:text-xl mt-0.5">
            {isBn ? 'FRUVELLA (ফ্রুভেলা) বাংলাদেশ প্ল্যাটফর্ম আপডেট' : 'FRUVELLA Bangladesh Platform Updates'}
          </h2>
        </div>
      </div>

      {/* Article Rows matching screenshot layout (text left, photo right) */}
      <div className="space-y-3">
        {articles.map((art, idx) => (
          <button
            key={idx}
            type="button"
            onClick={() => setSelectedArticle(art)}
            className="w-full text-left bg-white rounded-2xl border border-slate-200/80 p-3.5 flex items-center justify-between gap-3 shadow-sm hover:border-[#C8102E]/40 transition-colors"
          >
            <div className="flex-1 min-w-0 space-y-2">
              <h3 className="font-bold text-sm text-slate-900 leading-snug line-clamp-2">
                {art.title}
              </h3>
              <p className="text-xs text-slate-500 font-mono-num">{art.date}</p>
            </div>
            <img
              src={art.img}
              alt={art.title}
              referrerPolicy="no-referrer"
              className="w-28 h-20 rounded-xl object-cover shrink-0 border border-slate-100"
            />
          </button>
        ))}
      </div>

      {selectedArticle && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white rounded-3xl overflow-hidden shadow-2xl">
            <img
              src={selectedArticle.img}
              alt={selectedArticle.title}
              referrerPolicy="no-referrer"
              className="w-full h-48 object-cover"
            />
            <div className="p-6 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <h3 className="font-bold text-base text-slate-900 leading-snug">
                  {selectedArticle.title}
                </h3>
                <button type="button" onClick={() => setSelectedArticle(null)}>
                  <X className="w-5 h-5 text-slate-500" />
                </button>
              </div>
              <p className="text-xs text-slate-500 font-mono-num">{selectedArticle.date}</p>
              <p className="text-sm text-slate-700 leading-relaxed">{selectedArticle.body}</p>
              <button
                type="button"
                onClick={() => setSelectedArticle(null)}
                className="w-full py-3 rounded-full bg-[#C8102E] text-white font-bold text-sm"
              >
                {isBn ? 'বন্ধ করুন' : 'Close'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * 4. MY PRODUCTS VIEW (Matches "আমার পণ্য" screenshot 09-08-33)
 * ========================================================================== */
export function MyProductsView({
  orders,
  products,
  todayReceived,
  receivedAmount,
  nowMs,
  firstWindowHours = 24,
  secondWindowHours = 24,
  busy,
  feedback,
  onClaimOrder,
  onGoToProducts,
  onBack,
}: {
  orders: OrderRecord[];
  products: Product[];
  todayReceived: number;
  receivedAmount: number;
  nowMs: number;
  firstWindowHours?: number;
  secondWindowHours?: number;
  busy: boolean;
  feedback?: { type: 'ok' | 'err'; text: string } | null;
  onClaimOrder: (orderId: number | string) => void;
  onGoToProducts: () => void;
  onBack: () => void;
}) {
  const { isBn } = useLang();
  const [filter, setFilter] = useState<'active' | 'expired'>('active');

  const isOrderExpired = (o: OrderRecord): boolean => {
    if (['completed', 'missed_window', 'cancelled', 'refunded'].includes(String(o.status || ''))) {
      return true;
    }
    const tDays = Math.max(1, Math.floor(Number(o.total_days || 1) || 1));
    const cDays = Math.max(0, Math.floor(Number(o.days_claimed || 0) || 0));
    if (cDays >= tDays) return true;
    const explicitEndMs = o.term_ends_at ? new Date(o.term_ends_at).getTime() : NaN;
    const orderedMs = o.ordered_at ? new Date(o.ordered_at).getTime() : NaN;
    const fallbackEndMs = Number.isFinite(orderedMs)
      ? orderedMs + (tDays * firstWindowHours + secondWindowHours) * 3600 * 1000
      : NaN;
    const effectiveEndMs = Number.isFinite(explicitEndMs) ? explicitEndMs : fallbackEndMs;
    return Number.isFinite(effectiveEndMs) && nowMs >= effectiveEndMs;
  };

  const filtered = orders.filter((o) =>
    filter === 'active'
      ? !isOrderExpired(o) &&
        ['pending', 'waiting_24h', 'claim_window_open', 'claim_pending_payout'].includes(o.status)
      : isOrderExpired(o)
  );

  return (
    <div className="min-h-[82vh] bg-[#F4F5F7]">
      <SubPageHeader title={isBn ? 'আমার পণ্য' : 'My Products'} onBack={onBack} crimson />

      {/* Crimson Stats Banner matching screenshot */}
      <div className="bg-[#C8102E] text-white px-5 pb-4 pt-1.5 space-y-1.5">
        <div className="flex justify-between items-center text-sm">
          <span className="text-rose-100">{isBn ? 'আজকের আয়' : "Today's Income"}</span>
          <span className="font-bold font-mono-num text-lg">{formatBdt(todayReceived)}</span>
        </div>
        <div className="flex justify-between items-center text-sm">
          <span className="text-rose-100">{isBn ? 'মোট রাজস্ব' : 'Total Revenue'}</span>
          <span className="font-bold font-mono-num text-lg">{formatBdt(receivedAmount)}</span>
        </div>
      </div>

      <div className="w-full px-4 py-3.5 space-y-3">
        {feedback && (
          <div
            role="status"
            className={`p-3 rounded-2xl border text-xs sm:text-sm font-bold flex items-start gap-2 ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                : 'bg-red-50 border-red-300 text-[#C8102E]'
            }`}
          >
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 text-[#C8102E] shrink-0 mt-0.5" />
            )}
            <span>{localizeMessage(feedback.text, isBn)}</span>
          </div>
        )}
        {/* Two Pill Filter Tabs matching screenshot */}
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={() => setFilter('active')}
            className={`py-2 px-3 rounded-full text-xs sm:text-sm font-bold transition-colors ${
              filter === 'active'
                ? 'bg-[#C8102E] text-white shadow-sm'
                : 'bg-slate-200 text-slate-600'
            }`}
          >
            {isBn ? 'মেয়াদোত্তীর্ণ নয় এমন পণ্য' : 'Active Products'}
          </button>
          <button
            type="button"
            onClick={() => setFilter('expired')}
            className={`py-2 px-3 rounded-full text-xs sm:text-sm font-bold transition-colors ${
              filter === 'expired'
                ? 'bg-[#C8102E] text-white shadow-sm'
                : 'bg-slate-200 text-slate-600'
            }`}
          >
            {isBn ? 'মেয়াদোত্তীর্ণ পণ্য' : 'Expired / Completed'}
          </button>
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-2xl bg-white border border-slate-200 p-8 text-center space-y-3">
            <p className="text-sm text-slate-600">
              {isBn ? 'এই বিভাগে এখনো কোনো পণ্য নেই।' : 'No products in this tab yet.'}
            </p>
            <button
              type="button"
              onClick={onGoToProducts}
              className="px-6 py-2.5 rounded-full bg-[#C8102E] text-white text-sm font-bold"
            >
              {isBn ? 'পণ্য কিনুন' : 'Buy Products'}
            </button>
          </div>
        ) : (
          <div className="space-y-2.5">
            {filtered.map((ord) => {
              const prod = products.find((pr) => pr.id === ord.product_id);
              const displayTitle = isBn
                ? ord.product_name_bn
                : ord.product_name_en || prod?.name_en || ord.product_name_bn;
              const firstLeft = formatCountdown(ord.first_24h_ends_at, nowMs);
              const totalDays = Math.max(1, Number(ord.total_days || 1));
              const claimedDays = Math.max(0, Number(ord.days_claimed || 0));
              const earnedSoFar = Math.round(claimedDays * ord.daily_payout_amount * 100) / 100;
              const totalExpected = Math.round(totalDays * ord.daily_payout_amount * 100) / 100;
              const expired = isOrderExpired(ord);

              return (
                <div
                  key={ord.id}
                  className="bg-slate-200/70 rounded-2xl p-2.5 sm:p-3 space-y-2 border border-slate-200"
                >
                  <div className="flex items-start gap-2.5 sm:gap-3">
                    <div className="relative shrink-0">
                      <FruitVisual
                        imageKey={prod?.image_key || 'miyazaki_mango'}
                        customImageUrl={prod?.custom_image_url}
                        nameBn={displayTitle}
                        className="w-20 h-20 sm:w-22 sm:h-22 rounded-xl"
                      />
                      {!expired && (
                        <span className="absolute bottom-1 left-1 right-1 text-center bg-black/70 text-white text-[9px] sm:text-[10px] font-bold rounded-md px-1 py-0.5 truncate">
                          {displayTitle}
                        </span>
                      )}
                    </div>

                    {expired ? (
                      <div className="flex-1 min-w-0 space-y-1 text-[11px] sm:text-xs leading-tight">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="font-bold text-slate-900 text-[13px] sm:text-sm truncate">
                            {displayTitle}
                          </h3>
                          <span className="px-2 py-0.5 rounded-full bg-slate-700 text-white text-[10px] font-bold shrink-0">
                            {isBn ? 'মেয়াদোত্তীর্ণ' : 'Expired'}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-600">{isBn ? 'দাম' : 'Price'}</span>
                          <span className="font-bold font-mono-num text-slate-900">
                            {formatBdt(ord.total_amount)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-600">{isBn ? 'মেয়াদ কতদিন ছিল' : 'Cycle Duration'}</span>
                          <span className="font-bold font-mono-num text-slate-900">
                            {totalDays} {isBn ? 'দিন' : 'days'}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-600">{isBn ? 'মোট আয় পেয়েছেন' : 'Total Earned'}</span>
                          <span className="font-bold font-mono-num text-[#C8102E]">
                            {formatBdt(earnedSoFar)}
                          </span>
                        </div>
                      </div>
                    ) : (
                      <div className="flex-1 min-w-0 space-y-0.5 text-[11px] sm:text-xs leading-tight">
                        <div className="flex justify-between">
                          <span className="text-slate-600">{isBn ? 'দাম' : 'Price'}</span>
                          <span className="font-bold font-mono-num text-slate-900">
                            {formatBdt(ord.total_amount)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-600">{isBn ? 'প্রতি ২৪ ঘণ্টা' : 'Every 24 Hours'}</span>
                          <span className="font-bold font-mono-num text-slate-900">
                            {formatBdt(ord.daily_payout_amount)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-600">{isBn ? 'মেয়াদ' : 'Cycle'}</span>
                          <span className="font-bold font-mono-num text-slate-900">
                            {claimedDays}/{totalDays} {isBn ? 'দিন' : 'days'}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-600">{isBn ? 'মোট রাজস্ব' : 'Total Return'}</span>
                          <span className="font-bold font-mono-num text-slate-900">
                            {formatBdt(totalExpected)}
                          </span>
                        </div>
                        <div className="flex justify-between">
                          <span className="text-slate-600">{isBn ? 'প্রাপ্ত আয়' : 'Earned'}</span>
                          <span className="font-bold font-mono-num text-[#C8102E]">
                            {formatBdt(earnedSoFar)}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  {!expired &&
                    claimedDays < totalDays &&
                    (() => {
                      const firstEndsMs = new Date(ord.first_24h_ends_at).getTime();
                      const isReadyToClaim =
                        ord.status === 'claim_window_open' ||
                        (ord.status === 'waiting_24h' && Number.isFinite(firstEndsMs) && nowMs >= firstEndsMs);
                      if (isReadyToClaim) {
                        return (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => onClaimOrder(ord.order_number || ord.id)}
                            className="w-full py-2 rounded-full bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white font-bold text-xs sm:text-sm transition-colors inline-flex items-center justify-center gap-1.5"
                          >
                            {busy ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>{isBn ? 'অপেক্ষা করুন...' : 'Please wait...'}</span>
                              </>
                            ) : (
                              <span>
                                {isBn ? 'গ্রহণ করুন' : 'Claim'} ({formatBdt(ord.daily_payout_amount)})
                              </span>
                            )}
                          </button>
                        );
                      }
                      if (ord.status === 'waiting_24h') {
                        return (
                          <button
                            type="button"
                            disabled
                            className="w-full py-2 rounded-full bg-slate-500/70 text-white font-bold text-xs sm:text-sm font-mono-num"
                          >
                            {firstLeft}
                          </button>
                        );
                      }
                      return null;
                    })()}

                  {expired && (
                    <div className="text-center text-[11px] font-bold py-0.5 text-slate-600">
                      {ord.status === 'refunded' ? (
                        <span>{isBn ? 'ফেরত / সমন্বিত' : 'Refunded / Adjusted'}</span>
                      ) : ord.status === 'cancelled' ? (
                        <span>{isBn ? 'বাতিলকৃত' : 'Cancelled'}</span>
                      ) : (
                        <span className="text-emerald-700">
                          {isBn
                            ? `✓ মেয়াদ শেষ${ord.claimed_at ? ` (${formatDateTimeBn(ord.claimed_at, true)})` : ''} · আর আয় আসবে না`
                            : `✓ Expired${ord.claimed_at ? ` (${formatDateTimeBn(ord.claimed_at, false)})` : ''} · No further income`}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            <p className="text-center text-xs text-slate-500 pt-1">
              {isBn ? 'এইটুকুই।' : 'That is all.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function WalletChannelBadgeIcon({ channel }: { channel: 'bkash' | 'nagad' }) {
  if (channel === 'nagad') {
    return (
      <div className="w-14 h-14 rounded-full bg-white flex flex-col items-center justify-center shrink-0 shadow-sm">
        <svg viewBox="0 0 40 30" className="w-8 h-6" aria-hidden="true">
          <path d="M20 3C13 3 8 8 8 15c0 4 2.2 7.5 5.4 9.5L17 16l4 7.5 4.2-6.5 2.5 5.8C30.4 20.8 32 18 32 15c0-7-5-12-12-12z" fill="#F15A22" />
          <path d="M14 14.5l4-6.5 4 7 4-5.5" fill="none" stroke="#FFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="text-[10px] font-extrabold text-[#E94E1B] leading-none -mt-0.5">Nagad</span>
      </div>
    );
  }
  return (
    <div className="w-14 h-14 rounded-full bg-white flex items-center justify-center shrink-0 shadow-sm px-1">
      <div className="flex items-center gap-0.5">
        <span className="text-[11px] font-bold text-[#9C0A4B] tracking-tight">bKash</span>
        <svg viewBox="0 0 36 32" className="w-6 h-6 shrink-0" aria-hidden="true">
          <polygon points="4,4 21,9 14,17" fill="#E2136E" />
          <polygon points="21,9 33,13 24,20" fill="#D1005E" />
          <polygon points="14,17 24,20 15,30" fill="#B80054" />
          <polygon points="24,20 30,22 26,28" fill="#8D003E" />
          <polygon points="14,17 21,9 24,20" fill="#F03D8C" />
        </svg>
      </div>
    </div>
  );
}

function WalletGuideGridCard({
  accountType,
  isZoomModal = false,
}: {
  accountType: MerchantAccountType;
  isZoomModal?: boolean;
}) {
  const tiles: Array<{
    id: string;
    label: string;
    highlightMatch?: MerchantAccountType;
    renderIcon: () => React.ReactNode;
  }> = [
    {
      id: 'send_money',
      label: 'সেন্ড মানি',
      highlightMatch: 'personal',
      renderIcon: () => (
        <svg viewBox="0 0 56 40" className={isZoomModal ? 'w-14 h-10' : 'w-11 h-8'} aria-hidden="true">
          <line x1="4" y1="12" x2="18" y2="12" stroke="#E91E63" strokeWidth="2.2" strokeLinecap="round" />
          <line x1="8" y1="20" x2="20" y2="20" stroke="#E91E63" strokeWidth="2.2" strokeLinecap="round" />
          <line x1="4" y1="28" x2="17" y2="28" stroke="#E91E63" strokeWidth="2.2" strokeLinecap="round" />
          <circle cx="34" cy="20" r="14" fill="#FCE4EC" stroke="#E91E63" strokeWidth="2" />
          <text x="34" y="25" textAnchor="middle" fontSize="15" fontWeight="700" fill="#E91E63">
            ৳
          </text>
        </svg>
      ),
    },
    {
      id: 'mobile_recharge',
      label: 'মোবাইল রিচার্জ',
      renderIcon: () => (
        <svg viewBox="0 0 48 40" className={isZoomModal ? 'w-12 h-10' : 'w-10 h-8'} aria-hidden="true">
          <rect x="13" y="4" width="22" height="32" rx="3.5" fill="#D1F2E1" stroke="#2E9E6B" strokeWidth="2" />
          <rect x="16" y="8" width="16" height="22" rx="1.5" fill="#E8FAF0" />
          <circle cx="24" cy="19" r="7" fill="none" stroke="#2E9E6B" strokeWidth="1.6" />
          <text x="24" y="23" textAnchor="middle" fontSize="11" fontWeight="700" fill="#2E9E6B">
            ৳
          </text>
          <circle cx="24" cy="33" r="1.4" fill="#2E9E6B" />
        </svg>
      ),
    },
    {
      id: 'cash_out',
      label: 'ক্যাশ আউট',
      highlightMatch: 'agent',
      renderIcon: () => (
        <svg viewBox="0 0 56 40" className={isZoomModal ? 'w-14 h-10' : 'w-11 h-8'} aria-hidden="true">
          <rect x="24" y="6" width="24" height="16" rx="2.5" transform="rotate(14 24 6)" fill="#B2EBF2" stroke="#00838F" strokeWidth="1.8" />
          <circle cx="35" cy="16" r="3.5" fill="#4DD0E1" stroke="#00838F" strokeWidth="1.2" />
          <path d="M8 14h10v16H8z" fill="#80DEEA" stroke="#00838F" strokeWidth="1.8" />
          <path d="M18 16c6-2 11 1 15 4l8 4c2 1 2 4-1 5l-13 2c-4 0-6-1-9-2v-13z" fill="#80DEEA" stroke="#00838F" strokeWidth="1.8" />
        </svg>
      ),
    },
    {
      id: 'payment',
      label: 'পেমেন্ট',
      highlightMatch: 'payment',
      renderIcon: () => (
        <svg viewBox="0 0 48 40" className={isZoomModal ? 'w-12 h-10' : 'w-10 h-8'} aria-hidden="true">
          <path d="M18 13v-2a6 6 0 0112 0v2" fill="none" stroke="#EA9A56" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M12 13h24l2 22H10l2-22z" fill="#FDE6D2" stroke="#EA9A56" strokeWidth="2" strokeLinejoin="round" />
          <circle cx="19" cy="18" r="1.4" fill="#EA9A56" />
          <circle cx="29" cy="18" r="1.4" fill="#EA9A56" />
        </svg>
      ),
    },
    {
      id: 'add_money',
      label: 'অ্যাড মানি',
      renderIcon: () => (
        <svg viewBox="0 0 52 40" className={isZoomModal ? 'w-13 h-10' : 'w-11 h-8'} aria-hidden="true">
          <rect x="14" y="10" width="28" height="22" rx="3.5" fill="#F3E5F5" stroke="#8E44AD" strokeWidth="2" />
          <rect x="28" y="17" width="14" height="8" rx="2" fill="#E1BEE7" stroke="#8E44AD" strokeWidth="1.5" />
          <circle cx="33" cy="21" r="1.5" fill="#8E44AD" />
          <circle cx="13" cy="23" r="8" fill="#FFF" stroke="#8E44AD" strokeWidth="2" />
          <path d="M13 19v8M9 23h8" stroke="#8E44AD" strokeWidth="2.2" strokeLinecap="round" />
          <circle cx="42" cy="8" r="3" fill="#E91E63" />
        </svg>
      ),
    },
    {
      id: 'pay_bill',
      label: 'পে বিল',
      renderIcon: () => (
        <svg viewBox="0 0 48 40" className={isZoomModal ? 'w-12 h-10' : 'w-10 h-8'} aria-hidden="true">
          <path d="M24 5a11 11 0 00-6.5 19.9c1.2.9 2 2.2 2.2 3.6h8.6c.2-1.4 1-2.7 2.2-3.6A11 11 0 0024 5z" fill="#E2E8F0" stroke="#64748B" strokeWidth="2" />
          <path d="M25 11l-5 7h4l-1 6 5-7h-4l1-6z" fill="#22C55E" stroke="#15803D" strokeWidth="1" strokeLinejoin="round" />
          <rect x="19" y="29" width="10" height="3" rx="1.2" fill="#94A3B8" />
          <rect x="20.5" y="33" width="7" height="2.5" rx="1.2" fill="#64748B" />
        </svg>
      ),
    },
    {
      id: 'savings',
      label: 'সেভিংস',
      renderIcon: () => (
        <svg viewBox="0 0 52 40" className={isZoomModal ? 'w-13 h-10' : 'w-11 h-8'} aria-hidden="true">
          <ellipse cx="28" cy="23" rx="13" ry="10" fill="#FCE7F3" stroke="#A62682" strokeWidth="2" />
          <circle cx="37" cy="20" r="1.4" fill="#A62682" />
          <path d="M41 21h3v4h-3M21 31v4M34 31v4" stroke="#A62682" strokeWidth="2" strokeLinecap="round" />
          <circle cx="17" cy="11" r="6" fill="#A62682" />
          <text x="17" y="14" textAnchor="middle" fontSize="8" fontWeight="700" fill="#FFF">
            ৳
          </text>
        </svg>
      ),
    },
    {
      id: 'donation',
      label: 'ডোনেশন',
      renderIcon: () => (
        <svg viewBox="0 0 54 40" className={isZoomModal ? 'w-13 h-10' : 'w-11 h-8'} aria-hidden="true">
          <circle cx="37" cy="19" r="9.5" fill="#FDE8EC" stroke="#D9536F" strokeWidth="1.8" />
          <path d="M37 23.5s-4.5-2.8-4.5-5.6a2.5 2.5 0 014.5-1.5 2.5 2.5 0 014.5 1.5c0 2.8-4.5 5.6-4.5 5.6z" fill="#E11D48" />
          <rect x="6" y="15" width="7" height="12" rx="1" fill="#F8D7DF" stroke="#D9536F" strokeWidth="1.8" />
          <path d="M13 17h11c2 0 4 2 5 3.5l5 2.5c1.5.8 1 3-1 3.5l-12 1.5c-3 0-6-1-8-2v-9z" fill="#F8D7DF" stroke="#D9536F" strokeWidth="1.8" />
        </svg>
      ),
    },
  ];

  return (
    <div className={`grid grid-cols-4 ${isZoomModal ? 'gap-2.5' : 'gap-1.5'}`}>
      {tiles.map((tile) => {
        const isHighlighted = tile.highlightMatch === accountType;
        return (
          <div
            key={tile.id}
            className={`flex flex-col items-center justify-center rounded-xl transition-all ${
              isZoomModal ? 'py-3 px-2' : 'py-2 px-1'
            } ${
              isHighlighted
                ? 'border-[2.5px] border-[#DC2626] bg-red-50/15 shadow-sm'
                : 'border border-transparent'
            }`}
          >
            <div className="flex items-center justify-center">{tile.renderIcon()}</div>
            <span
              className={`mt-1 text-center font-medium leading-tight text-slate-700 ${
                isZoomModal ? 'text-xs' : 'text-[10.5px]'
              }`}
            >
              {tile.label}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function TopupFlowView({
  subView,
  setSubView,
  topupAmount,
  setTopupAmount,
  topupChannel,
  setTopupChannel,
  topupTrxId,
  setTopupTrxId,
  activeDepositNumbers,
  activeDepositTypes,
  settings,
  activePendingTopup,
  setActivePendingTopup,
  editTrxInput,
  setEditTrxInput,
  topups,
  busy,
  feedback,
  onCopy,
  onSubmitTopup,
  onUpdateTrx,
  onRotateNumbers,
  onBackToAccount,
  onBackToHome,
}: {
  subView: 'topup' | 'cashier' | 'pending' | 'history';
  setSubView: (v: 'topup' | 'cashier' | 'pending' | 'history') => void;
  topupAmount: string;
  setTopupAmount: (v: string) => void;
  topupChannel: 'bkash' | 'nagad';
  setTopupChannel: (v: 'bkash' | 'nagad') => void;
  topupTrxId: string;
  setTopupTrxId: (v: string) => void;
  activeDepositNumbers: { bkash: string; nagad: string };
  activeDepositTypes?: { bkash: MerchantAccountType; nagad: MerchantAccountType };
  settings: Record<string, string>;
  activePendingTopup: TopupRequest | null;
  setActivePendingTopup: (t: TopupRequest | null) => void;
  editTrxInput: string;
  setEditTrxInput: (v: string) => void;
  topups: TopupRequest[];
  busy: boolean;
  feedback?: { type: 'ok' | 'err'; text: string } | null;
  onCopy: (v: string) => void;
  onSubmitTopup: (e: React.FormEvent, screenshotDataUrl?: string) => void;
  onUpdateTrx: () => void;
  onRotateNumbers: () => void;
  onBackToAccount: () => void;
  onBackToHome: () => void;
}) {
  const { isBn } = useLang();
  const [selectedTopupDetail, setSelectedTopupDetail] = useState<TopupRequest | null>(null);
  const [revealingNumber, setRevealingNumber] = useState(false);
  const [cashierPageLoading, setCashierPageLoading] = useState(false);
  const [cashierValidationError, setCashierValidationError] = useState<string>('');
  const [cashierScreenshotDataUrl, setCashierScreenshotDataUrl] = useState<string>('');
  const [cashierScreenshotError, setCashierScreenshotError] = useState<string>('');
  const [cashierScreenshotProcessing, setCashierScreenshotProcessing] = useState(false);
  const [zoomGuideOpen, setZoomGuideOpen] = useState(false);
  const [justCopied, setJustCopied] = useState(false);
  const cashierScreenshotInputRef = useRef<HTMLInputElement | null>(null);
  const revealTimerRef = useRef<number | null>(null);
  const cashierLoadTimerRef = useRef<number | null>(null);
  const copyFeedbackTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (subView === 'cashier') {
      if (cashierLoadTimerRef.current) {
        window.clearTimeout(cashierLoadTimerRef.current);
      }
      if (revealTimerRef.current) {
        window.clearTimeout(revealTimerRef.current);
      }
      setCashierValidationError('');
      setCashierScreenshotDataUrl('');
      setCashierScreenshotError('');
      setZoomGuideOpen(false);
      setJustCopied(false);
      setCashierPageLoading(true);
      setRevealingNumber(true);
      cashierLoadTimerRef.current = window.setTimeout(() => {
        setCashierPageLoading(false);
        setRevealingNumber(false);
        cashierLoadTimerRef.current = null;
      }, 2500);
    } else {
      if (cashierLoadTimerRef.current) {
        window.clearTimeout(cashierLoadTimerRef.current);
        cashierLoadTimerRef.current = null;
      }
      if (revealTimerRef.current) {
        window.clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
      setCashierPageLoading(false);
      setRevealingNumber(false);
      setCashierValidationError('');
      setCashierScreenshotDataUrl('');
      setCashierScreenshotError('');
      setZoomGuideOpen(false);
    }
    return () => {
      if (cashierLoadTimerRef.current) {
        window.clearTimeout(cashierLoadTimerRef.current);
        cashierLoadTimerRef.current = null;
      }
      if (revealTimerRef.current) {
        window.clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
    };
  }, [subView, topupChannel]);

  useEffect(() => {
    return () => {
      if (copyFeedbackTimerRef.current) {
        window.clearTimeout(copyFeedbackTimerRef.current);
      }
    };
  }, []);

  const handleCashierScreenshotChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCashierScreenshotError('');
    setCashierValidationError('');
    if (!file.type.startsWith('image/')) {
      setCashierScreenshotError('শুধু ছবি ফাইল (PNG/JPG/WEBP) আপলোড করুন।');
      if (cashierScreenshotInputRef.current) cashierScreenshotInputRef.current.value = '';
      return;
    }
    setCashierScreenshotProcessing(true);
    try {
      let { dataUrl } = await compressImageToDataUrl(file, 960, 0.72);
      if (dataUrl.length > 650000) {
        const smaller = await compressImageToDataUrl(file, 640, 0.52);
        dataUrl = smaller.dataUrl;
      }
      if (dataUrl.length > 690000) {
        const tiny = await compressImageToDataUrl(file, 480, 0.42);
        dataUrl = tiny.dataUrl;
      }
      if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(dataUrl) || dataUrl.length > 700000) {
        setCashierScreenshotError('স্ক্রিনশট প্রসেস করা যায়নি অথবা ফাইলটি অনেক বড়।');
        return;
      }
      setCashierScreenshotDataUrl(dataUrl);
    } catch {
      setCashierScreenshotError('স্ক্রিনশট প্রসেস করা যায়নি অথবা ফাইলটি অনেক বড়।');
    } finally {
      setCashierScreenshotProcessing(false);
      if (cashierScreenshotInputRef.current) cashierScreenshotInputRef.current.value = '';
    }
  };

  const handleCashierConfirmSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (cashierPageLoading || busy || revealingNumber || cashierScreenshotProcessing) return;
    const cleanTrx = topupTrxId.trim();
    if (!cleanTrx || cleanTrx.length < 4) {
      setCashierValidationError('দয়া করে সঠিক TrxID নাম্বারটি লিখুন (কমপক্ষে ৪ অক্ষর)');
      return;
    }
    if (!cashierScreenshotDataUrl) {
      setCashierValidationError('দয়া করে পেমেন্ট স্ক্রিনশট দিন, স্ক্রিনশট ছাড়া জমা দেওয়া যাবে না।');
      return;
    }
    setCashierValidationError('');
    onSubmitTopup(e, cashierScreenshotDataUrl);
  };

  const topupEnabled = settings.topup_enabled !== 'false';
  const bkashEnabled =
    settings.bkash_enabled !== 'false' && Boolean(activeDepositNumbers.bkash);
  const nagadEnabled =
    settings.nagad_enabled !== 'false' && Boolean(activeDepositNumbers.nagad);
  const isChannelAvailable = (ch: 'bkash' | 'nagad') =>
    ch === 'bkash' ? bkashEnabled : nagadEnabled;
  const currentMerchant = isChannelAvailable(topupChannel)
    ? activeDepositNumbers[topupChannel] || ''
    : '';

  const resolveAccountType = (): MerchantAccountType => {
    try {
      const rawCfg = settings[`${topupChannel}_merchants_config`];
      if (rawCfg) {
        const parsed = JSON.parse(rawCfg);
        if (Array.isArray(parsed)) {
          const matched =
            parsed.find((e: any) => e && String(e.number || '').trim() === currentMerchant && e.enabled !== false) ||
            parsed.find((e: any) => e && e.enabled !== false && e.isPrimary) ||
            parsed.find((e: any) => e && e.enabled !== false);
          if (matched?.account_type === 'agent' || matched?.account_type === 'payment' || matched?.account_type === 'personal') {
            return matched.account_type;
          }
        }
      }
    } catch {
      // ignore parse fallback
    }
    const propType = activeDepositTypes?.[topupChannel];
    if (propType === 'agent' || propType === 'payment') return propType;
    return 'personal';
  };
  const currentAccountType = resolveAccountType();

  if (selectedTopupDetail) {
    return (
      <div className="min-h-[82vh] bg-white">
        <SubPageHeader
          title={isBn ? 'টপ-আপের বিবরণ' : 'Top-Up Details'}
          onBack={() => setSelectedTopupDetail(null)}
        />
        <div className="max-w-lg mx-auto p-4">
          <div className="rounded-2xl bg-[#F4F5F7] p-5 space-y-4 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-500">{isBn ? 'অনুরোধ নম্বর' : 'Request ID'}</span>
              <span className="font-mono-num font-bold text-slate-900">
                {selectedTopupDetail.request_number}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">{isBn ? 'টাকার পরিমাণ' : 'Amount'}</span>
              <span className="font-mono-num font-bold text-slate-900">
                {formatBdt(selectedTopupDetail.amount)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">{isBn ? 'অর্থপ্রদানের পদ্ধতি' : 'Payment Channel'}</span>
              <span className="font-semibold uppercase text-slate-900">
                {selectedTopupDetail.channel}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">TrxID</span>
              <span className="font-mono-num font-bold text-slate-900">
                {selectedTopupDetail.trx_id}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">{isBn ? 'জমা দেওয়ার সময়' : 'Submitted At'}</span>
              <span className="text-xs text-slate-800">
                {formatDateTimeBn(selectedTopupDetail.created_at, isBn)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">{isBn ? 'অবস্থা' : 'Status'}</span>
              <span
                className={`font-bold ${
                  selectedTopupDetail.status === 'approved'
                    ? 'text-emerald-700'
                    : selectedTopupDetail.status === 'rejected'
                    ? 'text-[#C8102E]'
                    : 'text-orange-600'
                }`}
              >
                {selectedTopupDetail.status === 'approved'
                  ? isBn
                    ? 'অনুমোদিত'
                    : 'Approved'
                  : selectedTopupDetail.status === 'rejected'
                  ? isBn
                    ? 'বাতিল হয়েছে'
                    : 'Rejected'
                  : isBn
                  ? 'বকেয়া পেমেন্ট / যাচাই চলছে'
                  : 'Pending Verification'}
              </span>
            </div>
            {selectedTopupDetail.status === 'rejected' && selectedTopupDetail.admin_note && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-semibold">
                {isBn ? 'বাতিলের কারণ:' : 'Reason:'} {localizeMessage(selectedTopupDetail.admin_note, isBn)}
              </div>
            )}
            {selectedTopupDetail.screenshot_url && (
              <div className="pt-2 border-t border-slate-200 space-y-2">
                <p className="text-xs font-bold text-slate-600">
                  {isBn ? 'জমা দেওয়া পেমেন্ট স্ক্রিনশট' : 'Submitted Payment Screenshot'}
                </p>
                <img
                  src={selectedTopupDetail.screenshot_url}
                  alt={isBn ? 'পেমেন্ট স্ক্রিনশট' : 'Payment Screenshot'}
                  className="w-full max-h-64 object-contain rounded-xl border border-slate-200 bg-white"
                />
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (subView === 'history') {
    return (
      <div className="min-h-[82vh] bg-white">
        <SubPageHeader
          title={isBn ? 'রিচার্জের ইতিহাস' : 'Top-Up History'}
          onBack={() => setSubView('topup')}
        />
        <div className="max-w-lg mx-auto px-4 divide-y divide-slate-200">
          {topups.length === 0 ? (
            <p className="text-sm text-slate-500 py-10 text-center">
              {isBn ? 'কোনো রিচার্জ রেকর্ড নেই।' : 'No top-up records yet.'}
            </p>
          ) : (
            topups.map((t) => (
              <div key={t.id} className="py-3.5 flex items-center justify-between gap-3">
                <div>
                  <p className="font-mono-num text-sm font-semibold text-slate-900">
                    {t.request_number}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {formatDateTimeBn(t.created_at, isBn)}
                  </p>
                  {t.status === 'rejected' && t.admin_note && (
                    <p className="text-xs text-red-600 font-semibold mt-0.5">
                      {isBn ? 'কারণ:' : 'Reason:'} {localizeMessage(t.admin_note, isBn)}
                    </p>
                  )}
                </div>
                <div className="text-right space-y-1">
                  <p className="font-mono-num font-bold text-slate-900">{t.amount}</p>
                  <button
                    type="button"
                    onClick={() => setSelectedTopupDetail(t)}
                    className="px-4 py-1 rounded bg-[#C8102E] text-white text-xs font-bold"
                  >
                    {isBn ? 'চেক' : 'Details'}
                  </button>
                </div>
              </div>
            ))
          )}
          {topups.length > 0 && (
            <p className="text-center text-xs text-slate-400 py-5">
              {isBn ? 'এইটুকুই।' : 'That is all.'}
            </p>
          )}
        </div>
      </div>
    );
  }

  if (subView === 'pending' && activePendingTopup) {
    return (
      <div className="min-h-[82vh] bg-[#F7FAF7]">
        <SubPageHeader title={isBn ? 'যাচাই করা হচ্ছে' : 'Verifying'} onBack={onBackToAccount} />
        <div className="max-w-lg mx-auto p-4 space-y-3">
          {feedback && (
            <div
              role="status"
              className={`p-3.5 rounded-2xl border text-xs sm:text-sm font-bold flex items-start gap-2 ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : 'bg-red-50 border-red-300 text-[#C8102E]'
              }`}
            >
              {feedback.type === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-[#C8102E] shrink-0 mt-0.5" />
              )}
              <span>{localizeMessage(feedback.text, isBn)}</span>
            </div>
          )}
          <div className="rounded-3xl bg-white border border-slate-200 p-6 space-y-5 text-center shadow-sm">
            <div className="w-12 h-12 rounded-full bg-amber-100 text-orange-600 mx-auto flex items-center justify-center">
              <Clock className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">
                {isBn ? 'যাচাই করা হচ্ছে' : 'Verifying Payment'}
              </h2>
              <p className="text-xs text-slate-600 mt-1">
                {isBn
                  ? 'ট্রানজ্যাকশন আইডি সফলভাবে জমা হয়েছে। যাচাই সম্পন্ন হলেই ব্যালেন্স যুক্ত হবে।'
                  : 'Transaction ID submitted successfully. Balance will be added once verified.'}
              </p>
            </div>

            <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 space-y-2.5 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-500">{isBn ? 'অনুরোধ আইডি' : 'Request ID'}</span>
                <span className="font-mono-num font-bold">{activePendingTopup.request_number}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">{isBn ? 'পরিমাণ' : 'Amount'}</span>
                <span className="font-mono-num font-bold text-emerald-700">
                  BDT {activePendingTopup.amount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">{isBn ? 'পেমেন্ট চ্যানেল' : 'Channel'}</span>
                <span className="font-bold uppercase text-pink-600">
                  {activePendingTopup.channel}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">{isBn ? 'ওয়ালেট নম্বর' : 'Wallet Number'}</span>
                <span className="font-mono-num">{activePendingTopup.wallet_number}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">{isBn ? 'জমা দেওয়া TrxID' : 'Submitted TrxID'}</span>
                <span className="font-mono-num font-bold">{activePendingTopup.trx_id}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">{isBn ? 'স্থিতি' : 'Status'}</span>
                <span className="font-bold text-orange-600">
                  {isBn ? 'যাচাই করা হচ্ছে' : 'Verifying'}
                </span>
              </div>
              {activePendingTopup.screenshot_url && (
                <div className="pt-2 border-t border-slate-200 text-left space-y-1.5">
                  <span className="text-xs font-bold text-slate-500 block">
                    {isBn ? 'জমা দেওয়া পেমেন্ট স্ক্রিনশট' : 'Submitted Payment Screenshot'}
                  </span>
                  <img
                    src={activePendingTopup.screenshot_url}
                    alt={isBn ? 'পেমেন্ট স্ক্রিনশট' : 'Payment Screenshot'}
                    className="w-full max-h-48 object-contain rounded-xl border border-slate-200 bg-white"
                  />
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 text-left">
              {isBn
                ? 'অনুগ্রহ করে বারবার টাকা পাঠাবেন না বা বারবার জমা দেবেন না। অ্যাডমিন যাচাই করলে স্বয়ংক্রিয়ভাবে ব্যালেন্স আপডেট হবে।'
                : 'Please do not send money or submit repeatedly. Your balance will update automatically once verified by Admin.'}
            </div>

            <div className="space-y-2">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={editTrxInput}
                  onChange={(e) => setEditTrxInput(e.target.value)}
                  placeholder={isBn ? 'নতুন TrxID' : 'New TrxID'}
                  className="flex-1 px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-sm"
                />
                <button
                  type="button"
                  onClick={onUpdateTrx}
                  disabled={busy}
                  className="px-4 py-2 rounded-xl border border-slate-300 text-xs font-bold inline-flex items-center gap-1 disabled:opacity-50"
                >
                  {busy ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>{isBn ? 'অপেক্ষা করুন...' : 'Please wait...'}</span>
                    </>
                  ) : (
                    <>
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>{isBn ? 'সংশোধন করুন' : 'Update'}</span>
                    </>
                  )}
                </button>
              </div>
              <button
                type="button"
                onClick={onBackToHome}
                className="w-full py-3.5 rounded-full bg-[#C8102E] text-white font-bold text-sm"
              >
                {isBn ? 'হোমে ফিরে যান' : 'Back to Home'}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (subView === 'cashier') {
    if (cashierPageLoading) {
      return (
        <div
          className="fixed inset-0 z-50 bg-white flex flex-col items-center justify-center px-6 select-none"
          aria-busy="true"
          aria-live="polite"
        >
          <Loader2 className="w-12 h-12 animate-spin text-[#C8102E]" />
          <p className="mt-4 text-base font-bold text-slate-900">
            {isBn ? 'লোড হচ্ছে...' : 'Loading...'}
          </p>
        </div>
      );
    }

    const isBkash = topupChannel === 'bkash';
    const channelBn = isBkash ? 'বিকাশ' : 'নগদ';
    const typeInfoMap: Record<
      MerchantAccountType,
      { typeLabel: string; actionLabel: string; possessiveLabel: string; doNotLine: string }
    > = {
      personal: {
        typeLabel: 'পার্সোনাল',
        actionLabel: 'সেন্ড মানি',
        possessiveLabel: 'সেন্ড মানির',
        doNotLine: 'কম বা বেশি সেন্ড মানি করবেন না',
      },
      agent: {
        typeLabel: 'এজেন্ট',
        actionLabel: 'ক্যাশ আউট',
        possessiveLabel: 'ক্যাশ আউটের',
        doNotLine: 'কম বা বেশি ক্যাশ আউট করবেন না',
      },
      payment: {
        typeLabel: 'পেমেন্ট',
        actionLabel: 'পেমেন্ট',
        possessiveLabel: 'পেমেন্টের',
        doNotLine: 'কম বা বেশি পেমেন্ট করবেন না',
      },
    };
    const typeInfo = typeInfoMap[currentAccountType];

    return (
      <div className="min-h-[82vh] bg-white pt-6">
        {/* Top Dark Green Header matching screenshot */}
        <div className="bg-[#006937] text-white px-3.5 py-2.5 flex items-center justify-between gap-2">
          <div className="flex items-start gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => setSubView('topup')}
              aria-label={isBn ? 'ফিরে যান' : 'Back'}
              className="mt-0.5 p-1 -ml-1 rounded-full hover:bg-white/10 text-white/95 shrink-0"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <p className="text-[18px] font-bold tracking-tight leading-tight font-mono-num">
                BDT {topupAmount}
              </p>
              <p className="text-[11.5px] font-medium text-white/95 leading-snug">
                {typeInfo.doNotLine}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <span className="bg-white text-[#006937] font-black text-[10.5px] px-1.5 py-0.5 rounded-[4px] leading-none">
              PAY
            </span>
            <span className="text-white font-semibold text-[11px] tracking-[0.22em] leading-none">
              SERVICE
            </span>
          </div>
        </div>

        <div className="max-w-lg mx-auto px-4 pt-3 pb-6 space-y-2.5">
          {/* Red Warning Line */}
          <p className="text-[12px] font-bold text-[#C61D23] leading-snug">
            আপনি যদি টাকার পরিমাণ পরিবর্তন করেন (BDT {topupAmount}), আপনি ক্রেডিট পেতে সক্ষম হবেন না।
          </p>

          {/* bKash / Nagad Deposit Banner */}
          <div
            className={`rounded-xl px-3.5 py-2 text-white flex items-center gap-3 shadow-sm ${
              isBkash ? 'bg-[#BC008B]' : 'bg-[#F15A22]'
            }`}
          >
            <WalletChannelBadgeIcon channel={topupChannel} />
            <span className="text-[15px] font-semibold tracking-wide">
              {isBkash ? 'BKASH Deposit' : 'NAGAD Deposit'}
            </span>
          </div>

          {/* Wallet No * + Dynamic Type Instruction */}
          <div className="space-y-1.5">
            <p className="text-[12.5px] font-medium text-slate-900">
              Wallet No <span className="text-[#9333EA] font-bold">*</span>
            </p>
            <p className="text-[12.5px] text-slate-900 leading-snug">
              এই {channelBn} {typeInfo.typeLabel} অ্যাকাউন্টে অর্থ প্রদান করতে{' '}
              <span className="text-[#E11D48] font-bold">{typeInfo.actionLabel}</span> ব্যবহার করুন
            </p>

            {revealingNumber ? (
              <div className="rounded-xl bg-[#F4F5F7] px-4 py-3.5 flex items-center justify-center gap-2.5 text-xs font-bold text-slate-700">
                <Loader2 className="w-4 h-4 animate-spin text-[#C8102E]" />
                <span>
                  {isBn
                    ? 'পেমেন্ট নম্বর লোড হচ্ছে, অনুগ্রহ করে অপেক্ষা করুন...'
                    : 'Loading payment number, please wait...'}
                </span>
              </div>
            ) : currentMerchant ? (
              <div className="rounded-xl bg-[#F4F5F7] px-4 py-3 flex items-center justify-between gap-2">
                <span className="w-5 shrink-0" aria-hidden="true" />
                <span className="font-mono-num font-semibold text-[14.5px] tracking-wide text-slate-900 text-center">
                  {currentMerchant}
                </span>
                <button
                  type="button"
                  aria-label={isBn ? 'নম্বর কপি করুন' : 'Copy wallet number'}
                  onClick={() => {
                    onCopy(currentMerchant);
                    setJustCopied(true);
                    if (copyFeedbackTimerRef.current) {
                      window.clearTimeout(copyFeedbackTimerRef.current);
                    }
                    copyFeedbackTimerRef.current = window.setTimeout(() => {
                      setJustCopied(false);
                      copyFeedbackTimerRef.current = null;
                    }, 1800);
                  }}
                  className="text-slate-600 hover:text-slate-900 p-1 rounded-lg active:scale-95 transition-all shrink-0"
                >
                  {justCopied ? (
                    <Check className="w-5 h-5 text-emerald-600" />
                  ) : (
                    <Copy className="w-5 h-5" />
                  )}
                </button>
              </div>
            ) : (
              <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-bold text-red-700 flex items-center justify-between gap-2">
                <span>
                  {isBn
                    ? `এই ${topupChannel.toUpperCase()} চ্যানেল বা নম্বরটি অ্যাডমিন কর্তৃক সাময়িকভাবে বন্ধ রয়েছে।`
                    : `This ${topupChannel.toUpperCase()} channel or number is temporarily unavailable.`}
                </span>
                <button
                  type="button"
                  onClick={() => onRotateNumbers()}
                  className="px-2.5 py-1 rounded-lg bg-white border border-red-300 text-[11px] font-bold text-[#C8102E] shrink-0"
                >
                  রিফ্রেশ
                </button>
              </div>
            )}
          </div>

          {/* 4x2 Mobile Wallet Menu Guide Card with Dynamic Red Highlight Box */}
          <div>
            <button
              type="button"
              onClick={() => setZoomGuideOpen(true)}
              className="w-full text-left relative rounded-2xl bg-white border border-slate-100 shadow-[0_2px_12px_rgba(0,0,0,0.06)] p-3 hover:border-slate-200 active:scale-[0.995] transition-all"
            >
              <WalletGuideGridCard accountType={currentAccountType} />
              <span
                className="w-6 h-6 rounded-full bg-slate-600/85 text-white flex items-center justify-center absolute bottom-1.5 right-1.5 shadow"
                aria-hidden="true"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </span>
            </button>
            <button
              type="button"
              onClick={() => setZoomGuideOpen(true)}
              className="block ml-auto mt-1 text-[11px] text-slate-500 hover:text-slate-700 font-medium"
            >
              ছবিতে ট্যাপ করে বড় করুন
            </button>
          </div>

          {/* TrxID Input & Outlined "নিশ্চিত" Confirm Button */}
          <form onSubmit={handleCashierConfirmSubmit} noValidate className="space-y-3 pt-1">
            <div>
              <label className="block text-[12px] font-bold text-slate-900 mb-1">
                {typeInfo.possessiveLabel} TrxID নাম্বারটি লিখুন
                <span className="text-[#DC2626] font-bold">(প্রয়োজন)</span>
              </label>
              <input
                type="text"
                disabled={!topupEnabled || !currentMerchant || revealingNumber}
                value={topupTrxId}
                onChange={(e) => {
                  setTopupTrxId(e.target.value);
                  if (cashierValidationError) setCashierValidationError('');
                }}
                placeholder="DIWLD5KLQ9"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#B91C1C] font-mono-num text-[13px] text-slate-900 placeholder:text-slate-400 bg-white focus:outline-none focus:ring-2 focus:ring-[#B91C1C]/25 disabled:bg-slate-100"
              />
            </div>

            {/* Mandatory Payment Screenshot Upload */}
            <div>
              <label className="block text-[12px] font-bold text-slate-900 mb-1">
                পেমেন্টের স্ক্রিনশট আপলোড করুন{' '}
                <span className="text-[#DC2626] font-bold">(বাধ্যতামূলক)</span>
              </label>
              <input
                ref={cashierScreenshotInputRef}
                type="file"
                accept="image/*"
                disabled={!topupEnabled || !currentMerchant || revealingNumber || cashierScreenshotProcessing}
                onChange={handleCashierScreenshotChange}
                className="hidden"
              />
              {cashierScreenshotDataUrl ? (
                <div className="rounded-xl border border-emerald-300 bg-emerald-50/50 px-2.5 py-1.5 flex items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2 min-w-0">
                    <img
                      src={cashierScreenshotDataUrl}
                      alt="পেমেন্ট স্ক্রিনশট প্রিভিউ"
                      className="w-11 h-11 object-cover rounded-lg bg-white border border-slate-200 shrink-0"
                    />
                    <span className="text-xs font-semibold text-emerald-700 truncate">স্ক্রিনশট যুক্ত হয়েছে</span>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => cashierScreenshotInputRef.current?.click()}
                      className="px-2 py-1 rounded-lg border border-slate-300 bg-white text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      বদলান
                    </button>
                    <button
                      type="button"
                      onClick={() => setCashierScreenshotDataUrl('')}
                      className="px-2 py-1 rounded-lg border border-red-200 bg-white text-[11px] font-semibold text-[#C8102E] hover:bg-red-50"
                    >
                      সরান
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={!topupEnabled || !currentMerchant || revealingNumber || cashierScreenshotProcessing}
                  onClick={() => cashierScreenshotInputRef.current?.click()}
                  className="w-full px-3.5 py-3 rounded-xl border border-dashed border-[#B91C1C] bg-red-50/30 hover:bg-red-50/60 disabled:opacity-50 text-slate-800 text-[12px] font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  {cashierScreenshotProcessing ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin text-[#B91C1C]" />
                      <span>স্ক্রিনশট প্রস্তুত হচ্ছে...</span>
                    </>
                  ) : (
                    <>
                      <Upload className="w-4 h-4 text-[#B91C1C]" />
                      <span>স্ক্রিনশট বাছাই করুন</span>
                    </>
                  )}
                </button>
              )}
              {cashierScreenshotError && (
                <p className="mt-1 text-xs font-bold text-[#C8102E]">{cashierScreenshotError}</p>
              )}
            </div>

            {cashierValidationError && (
              <div
                role="alert"
                className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-bold text-[#C8102E] flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{localizeMessage(cashierValidationError, isBn)}</span>
              </div>
            )}

            {feedback && (
              <div
                role="status"
                className={`rounded-xl border px-3.5 py-2.5 text-xs font-bold flex items-start gap-2 ${
                  feedback.type === 'ok'
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                    : 'bg-red-50 border-red-300 text-[#C8102E]'
                }`}
              >
                {feedback.type === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                )}
                <span>{localizeMessage(feedback.text, isBn)}</span>
              </div>
            )}

            <div className="flex justify-center pt-1">
              <button
                type="submit"
                disabled={busy || revealingNumber || !topupEnabled || !currentMerchant}
                className="min-w-[168px] py-2.5 px-8 rounded-lg border border-slate-700 bg-white hover:bg-slate-50 active:bg-slate-100 disabled:opacity-50 text-slate-900 font-semibold text-[13.5px] inline-flex items-center justify-center gap-2 transition-colors"
              >
                {busy ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>{isBn ? 'অপেক্ষা করুন...' : 'Please wait...'}</span>
                  </>
                ) : (
                  'নিশ্চিত'
                )}
              </button>
            </div>
          </form>
        </div>

        {/* Enlarged Diagram Modal */}
        {zoomGuideOpen && (
          <div
            className="fixed inset-0 z-[110] bg-black/70 backdrop-blur-[2px] flex items-center justify-center p-4"
            onClick={() => setZoomGuideOpen(false)}
          >
            <div
              className="w-full max-w-md rounded-2xl bg-white p-4 space-y-3 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between">
                <p className="text-sm font-bold text-slate-900">
                  {channelBn} {typeInfo.typeLabel} — <span className="text-[#DC2626]">{typeInfo.actionLabel}</span> নির্বাচন করুন
                </p>
                <button
                  type="button"
                  onClick={() => setZoomGuideOpen(false)}
                  aria-label="বন্ধ করুন"
                  className="p-1.5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="rounded-xl border border-slate-200 p-2 bg-white">
                <WalletGuideGridCard accountType={currentAccountType} isZoomModal />
              </div>
              <button
                type="button"
                onClick={() => setZoomGuideOpen(false)}
                className="w-full py-2.5 rounded-xl bg-[#006937] text-white font-bold text-sm"
              >
                বুঝেছি
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Default Top-Up Amount & Channel Screen (Matches 09-07-06 & 09-07-09)
  return (
    <div className="min-h-[82vh] bg-[#F4F5F7]">
      <SubPageHeader
        title={isBn ? 'টপ আপ' : 'Top Up'}
        onBack={onBackToAccount}
        rightAction={
          <button
            type="button"
            onClick={() => setSubView('history')}
            className="text-sm font-semibold text-slate-700 hover:text-[#C8102E]"
          >
            {isBn ? 'রেকর্ড' : 'History'}
          </button>
        }
      />

      <div className="max-w-lg mx-auto p-4 space-y-4">
        {/* FRUVELLA Pay With bKash/Nagad Hero Card (100% FRUVELLA branded) */}
        <div className="rounded-2xl bg-gradient-to-br from-[#FBF4E9] to-[#F3E5D0] border border-amber-200 p-5 text-center space-y-2 shadow-sm">
          <div className="inline-block px-4 py-1 rounded-full bg-[#C8102E] text-white text-xs font-extrabold tracking-wide">
            FRUVELLA
          </div>
          <h2 className="text-lg sm:text-xl font-extrabold text-[#7F1D1D]">
            PAY WITH BKASH OR NAGAD
          </h2>
          <p className="text-xs text-slate-700">
            {isBn ? 'দ্রুত, নিরাপদ ও সহজ মোবাইল পেমেন্ট' : 'Fast, secure, and convenient mobile payments'}
          </p>
        </div>

        <div className="rounded-2xl bg-white p-5 space-y-4 shadow-sm border border-slate-200/80">
          <div>
            <label className="block text-sm font-bold text-slate-900 mb-2">
              {isBn ? 'ক্রেডিট সীমা' : 'Top-Up Amount'}
            </label>
            <div className="flex items-center border border-slate-300 rounded-xl px-4 py-2.5 bg-white">
              <input
                type="number"
                required
                min={Number(settings.min_topup || 200)}
                value={topupAmount}
                onChange={(e) => setTopupAmount(e.target.value)}
                placeholder={isBn ? 'অনুগ্রহ করে টাকার পরিমাণ লিখুন।' : 'Enter amount'}
                className="w-full font-mono-num text-sm focus:outline-none"
              />
              <span className="text-slate-600 font-bold ml-2">৳</span>
            </div>

            <div className="grid grid-cols-3 gap-2.5 mt-3">
              {['950', '4500', '12700', '26500', '47000', '85000'].map((amt) => (
                <button
                  key={amt}
                  type="button"
                  onClick={() => setTopupAmount(amt)}
                  className={`py-2.5 rounded-xl text-sm font-mono-num font-bold border transition-colors ${
                    topupAmount === amt
                      ? 'bg-[#C8102E] text-white border-[#C8102E]'
                      : 'bg-white text-slate-800 border-slate-200'
                  }`}
                >
                  {Number(amt).toLocaleString('en-US')}
                </button>
              ))}
            </div>
          </div>

          {!topupEnabled && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-bold text-red-700">
              {isBn
                ? 'অ্যাডমিনের নির্দেশনায় টপ-আপ সুবিধা সাময়িকভাবে বন্ধ রয়েছে।'
                : 'Top-up is temporarily paused by Admin.'}
            </div>
          )}

          <div className="space-y-2.5">
            <label className="block text-sm font-bold text-slate-900">
              {isBn ? 'অর্থপ্রদানের চ্যানেল (bKash / Nagad)' : 'Payment Channel (bKash / Nagad)'}
            </label>
            {(
              [
                ['bkash', 'bKash Payment'],
                ['nagad', 'Nagad Payment'],
              ] as const
            ).map(([ch, lbl]) => {
              const available = isChannelAvailable(ch);
              const selected = topupChannel === ch && available;
              return (
                <button
                  key={ch}
                  type="button"
                  disabled={!available}
                  onClick={() => {
                    if (!available) return;
                    setTopupChannel(ch);
                    onRotateNumbers();
                  }}
                  className={`w-full px-4 py-3 rounded-xl flex items-center justify-between border transition-colors ${
                    !available
                      ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed'
                      : selected
                      ? 'bg-[#0A0A0C] text-white border-[#0A0A0C]'
                      : 'bg-white text-slate-800 border-slate-200'
                  }`}
                >
                  <span className="text-sm font-semibold flex items-center gap-2">
                    <span>{lbl}</span>
                    {!available && (
                      <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 text-[10px] font-bold">
                        {isBn ? 'সাময়িক বন্ধ' : 'Paused'}
                      </span>
                    )}
                  </span>
                  <span
                    className={`w-5 h-5 rounded-full flex items-center justify-center ${
                      selected ? 'bg-[#C8102E] text-white' : 'bg-slate-200'
                    }`}
                  >
                    {selected && <CheckCircle2 className="w-3.5 h-3.5" />}
                  </span>
                </button>
              );
            })}
          </div>

          {topupAmount && Number(topupAmount) < Number(settings.min_topup || 200) && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs font-bold text-[#C8102E]">
              {isBn
                ? `সর্বনিম্ন রিচার্জের পরিমাণ ৳${Number(settings.min_topup || 200)}।`
                : `Minimum top-up amount is ৳${Number(settings.min_topup || 200)}.`}
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              onRotateNumbers();
              setSubView('cashier');
            }}
            disabled={
              !topupEnabled ||
              !isChannelAvailable(topupChannel) ||
              !topupAmount ||
              Number(topupAmount) < Number(settings.min_topup || 200)
            }
            className="w-full py-3.5 rounded-full bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-50 text-white font-bold text-sm"
          >
            {isBn ? 'জমা দিন' : 'Proceed to Pay'}
          </button>
        </div>

        {/* Important Recharge Reminder matching screenshot 09-07-09 (FRUVELLA branded) */}
        <div className="rounded-2xl bg-gradient-to-b from-[#FDF5E6] to-[#F9E4DF] border border-rose-200 p-5 space-y-3 text-center">
          <span className="inline-block px-4 py-1 rounded-full bg-[#C8102E] text-white font-bold text-xs">
            FRUVELLA
          </span>
          <h3 className="font-extrabold text-base text-[#991B1B]">
            {isBn ? 'রিচার্জ সংক্রান্ত গুরুত্বপূর্ণ স্মরণিকা' : 'Important Top-Up Notice'}
          </h3>
          <p className="text-xs text-slate-600">
            {isBn ? '— প্রতিটি রিচার্জের আগে দয়া করে পড়ুন —' : '— Please read before every top-up —'}
          </p>
          <div className="bg-white/95 rounded-2xl p-4 text-left text-xs text-slate-700 space-y-2 leading-relaxed border border-rose-100">
            <p className="font-bold text-[#991B1B]">
              {isBn
                ? 'পুরনো রিচার্জ অ্যাকাউন্ট সংরক্ষণ বা পুনঃব্যবহার করবেন না।'
                : 'Do not save or reuse old deposit numbers.'}
            </p>
            <p>
              {isBn
                ? 'প্রতিটি রিচার্জের জন্য সর্বদা নির্ধারিত রিচার্জ চ্যানেলের মাধ্যমে সর্বশেষ অ্যাকাউন্ট তথ্য সংগ্রহ করুন। সিস্টেম নিয়মিত সক্রিয় নম্বর স্বয়ংক্রিয়ভাবে পরিবর্তন করে।'
                : 'Always copy the latest active deposit number on the payment page before sending funds, as active numbers rotate regularly.'}
            </p>
            <p>
              {isBn
                ? 'পুরনো অ্যাকাউন্ট ব্যবহার করলে রিচার্জ ব্যর্থ হতে পারে বা অর্থ ট্রেস করা কঠিন হতে পারে।'
                : 'Sending money to an expired number may cause delays or failed verification.'}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 6. WITHDRAW & WITHDRAW RECORD & DETAIL (Matches 09-08-19, 21, 24)
 * ========================================================================== */
export function WithdrawFlowView({
  subView,
  setSubView,
  user,
  primaryPayAccount,
  withdrawAmount,
  setWithdrawAmount,
  feePercent,
  withdrawTimeLabel,
  minWithdraw,
  withdrawals,
  busy,
  feedback,
  withdrawEnabled = true,
  ordersCount = 0,
  onCopy,
  onSubmitWithdraw,
  onGoToLinkPayment,
  onBackToAccount,
}: {
  subView: 'withdraw' | 'history';
  setSubView: (v: 'withdraw' | 'history') => void;
  user: UserProfile;
  primaryPayAccount: PaymentAccount | null;
  withdrawAmount: string;
  setWithdrawAmount: (v: string) => void;
  feePercent: number;
  withdrawTimeLabel: string;
  minWithdraw: number;
  withdrawals: WithdrawRequest[];
  busy: boolean;
  feedback?: { type: 'ok' | 'err'; text: string } | null;
  withdrawEnabled?: boolean;
  ordersCount?: number;
  onCopy: (v: string) => void;
  onSubmitWithdraw: (e: React.FormEvent) => void;
  onGoToLinkPayment: () => void;
  onBackToAccount: () => void;
}) {
  const { isBn } = useLang();
  const [selectedDetail, setSelectedDetail] = useState<WithdrawRequest | null>(null);
  const [purchaseBlockMsg, setPurchaseBlockMsg] = useState<string>('');

  if (selectedDetail) {
    return (
      <div className="min-h-[82vh] bg-white">
        <SubPageHeader
          title={isBn ? 'প্রত্যাহারের বিবরণ' : 'Withdrawal Details'}
          onBack={() => setSelectedDetail(null)}
        />
        <div className="max-w-lg mx-auto p-4">
          <div className="rounded-2xl bg-[#F4F5F7] p-5 space-y-3.5 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-500">{isBn ? 'অনুরোধ নম্বর' : 'Request ID'}</span>
              <span className="font-mono-num font-semibold text-slate-900">
                {selectedDetail.request_number}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">{isBn ? 'টাকার পরিমাণ' : 'Amount'}</span>
              <span className="font-mono-num font-bold text-slate-900">
                {formatBdt(selectedDetail.amount)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">
                {isBn ? `হ্যান্ডলিং ফি (${feePercent}%)` : `Handling Fee (${feePercent}%)`}
              </span>
              <span className="font-mono-num text-slate-900">
                {formatBdt(selectedDetail.fee_amount)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">{isBn ? 'প্রাপ্ত প্রকৃত পরিমাণ' : 'Net Receivable'}</span>
              <span className="font-mono-num font-bold text-slate-900">
                {formatBdt(selectedDetail.net_amount)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">{isBn ? 'উইথড্র সময়' : 'Processing Time'}</span>
              <span className="text-xs font-semibold text-slate-800">{withdrawTimeLabel}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">{isBn ? 'সময়' : 'Submitted At'}</span>
              <span className="text-xs text-slate-800">
                {formatDateTimeBn(selectedDetail.created_at, isBn)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">{isBn ? 'পেমেন্ট মাধ্যম' : 'Payment Method'}</span>
              <span className="uppercase font-semibold text-slate-900">
                {selectedDetail.method}
              </span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-slate-500">{isBn ? 'অ্যাকাউন্ট' : 'Account'}</span>
              <button
                type="button"
                onClick={() => onCopy(selectedDetail.account_number)}
                className="inline-flex items-center gap-1.5 font-mono-num font-semibold text-slate-900"
              >
                {selectedDetail.account_number}
                <Copy className="w-4 h-4 text-[#C8102E]" />
              </button>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-slate-500">{isBn ? 'নাম' : 'Account Holder'}</span>
              <button
                type="button"
                onClick={() => onCopy(selectedDetail.account_holder)}
                className="inline-flex items-center gap-1.5 font-semibold text-slate-900"
              >
                {selectedDetail.account_holder}
                <Copy className="w-4 h-4 text-[#C8102E]" />
              </button>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">{isBn ? 'অবস্থা' : 'Status'}</span>
              <span className="font-bold text-slate-900">
                {selectedDetail.status === 'approved'
                  ? isBn
                    ? 'অনুমোদিত'
                    : 'Approved'
                  : selectedDetail.status === 'rejected'
                  ? isBn
                    ? 'অনুমোদিত নয়'
                    : 'Rejected'
                  : isBn
                  ? 'যাচাই চলছে'
                  : 'Pending'}
              </span>
            </div>
            {selectedDetail.status === 'rejected' && selectedDetail.admin_note && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-semibold">
                {isBn ? 'বাতিলের কারণ:' : 'Reason:'} {localizeMessage(selectedDetail.admin_note, isBn)}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (subView === 'history') {
    return (
      <div className="min-h-[82vh] bg-white">
        <SubPageHeader
          title={isBn ? 'প্রত্যাহার রেকর্ড' : 'Withdrawal History'}
          onBack={() => setSubView('withdraw')}
        />
        <div className="max-w-lg mx-auto px-4 divide-y divide-slate-200">
          {feedback && (
            <div className="py-3">
              <div
                role="status"
                className={`p-3 rounded-2xl border text-xs sm:text-sm font-bold flex items-start gap-2 ${
                  feedback.type === 'ok'
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                    : 'bg-red-50 border-red-300 text-[#C8102E]'
                }`}
              >
                {feedback.type === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-[#C8102E] shrink-0 mt-0.5" />
                )}
                <span>{localizeMessage(feedback.text, isBn)}</span>
              </div>
            </div>
          )}
          {withdrawals.length === 0 ? (
            <p className="text-sm text-slate-500 py-10 text-center">
              {isBn ? 'কোনো প্রত্যাহার রেকর্ড নেই।' : 'No withdrawal records yet.'}
            </p>
          ) : (
            withdrawals.map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => setSelectedDetail(w)}
                className="w-full py-3.5 flex items-center justify-between gap-3 text-left hover:bg-slate-50"
              >
                <div>
                  <p className="font-mono-num text-sm font-semibold text-slate-900">
                    {w.request_number}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {formatDateTimeBn(w.created_at, isBn)}
                  </p>
                  {w.status === 'rejected' && w.admin_note && (
                    <p className="text-xs text-red-600 font-semibold mt-0.5">
                      {isBn ? 'কারণ:' : 'Reason:'} {localizeMessage(w.admin_note, isBn)}
                    </p>
                  )}
                </div>
                <div className="text-right space-y-1">
                  <p className="font-mono-num font-bold text-slate-900">{w.amount}</p>
                  <span className="inline-block px-3 py-1 rounded bg-[#C8102E] text-white text-xs font-bold">
                    {w.status === 'approved'
                      ? isBn
                        ? 'অনুমোদিত'
                        : 'Approved'
                      : w.status === 'rejected'
                      ? isBn
                        ? 'অনুমোদিত নয়'
                        : 'Rejected'
                      : isBn
                      ? 'অপেক্ষমাণ'
                      : 'Pending'}
                  </span>
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-[82vh] bg-white">
      <SubPageHeader
        title={isBn ? 'প্রত্যাহার' : 'Withdraw'}
        onBack={onBackToAccount}
        rightAction={
          <button
            type="button"
            onClick={() => setSubView('history')}
            className="text-sm font-semibold text-slate-700 hover:text-[#C8102E]"
          >
            {isBn ? 'রেকর্ড' : 'History'}
          </button>
        }
      />

      <div className="max-w-lg mx-auto p-4 space-y-4">
        {/* FRUVELLA Withdraw Banner (100% FRUVELLA branded) */}
        <div className="rounded-2xl bg-gradient-to-br from-[#FDEBD3] to-[#F7D3A8] border border-amber-200 p-5 text-center space-y-1.5 shadow-sm">
          <span className="inline-block px-4 py-1 rounded-full bg-[#C8102E] text-white text-xs font-extrabold">
            FRUVELLA
          </span>
          <h2 className="text-lg sm:text-xl font-extrabold text-[#78350F]">
            WITHDRAW WITH BKASH OR NAGAD
          </h2>
          <p className="text-xs font-semibold text-slate-700">
            {isBn
              ? `সময়সীমা: ${withdrawTimeLabel} · উইথড্র ফি: ${feePercent}%`
              : `Processing: ${withdrawTimeLabel} · Fee: ${feePercent}%`}
          </p>
        </div>

        {/* Linked Payment Account Box (bKash & Nagad Only) */}
        <div className="rounded-2xl bg-[#F4F5F7] p-4 space-y-2.5 text-sm">
          <div className="flex justify-between items-center">
            <span className="text-slate-500">{isBn ? 'পেমেন্ট অ্যাকাউন্ট' : 'Payment Account'}</span>
            <button
              type="button"
              onClick={onGoToLinkPayment}
              className="font-bold text-slate-900 hover:text-[#C8102E] text-xs sm:text-sm"
            >
              {isBn ? 'পেমেন্ট অ্যাকাউন্ট পরিবর্তন করুন' : 'Change Payment Account'}
            </button>
          </div>
          {primaryPayAccount ? (
            <>
              <div className="flex justify-between">
                <span className="text-slate-500">{isBn ? 'পেমেন্ট মাধ্যম' : 'Method'}</span>
                <span className="font-semibold uppercase">{primaryPayAccount.method}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">{isBn ? 'নাম' : 'Name'}</span>
                <span className="font-semibold">{primaryPayAccount.account_holder}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">{isBn ? 'অ্যাকাউন্ট' : 'Account'}</span>
                <span className="font-mono-num font-semibold">{primaryPayAccount.account_number}</span>
              </div>
            </>
          ) : (
            <p className="text-xs text-[#C8102E] font-semibold">
              {isBn
                ? 'প্রত্যাহারের জন্য প্রথমে আপনার বিকাশ বা নগদ অ্যাকাউন্ট যুক্ত করুন।'
                : 'Please link your bKash or Nagad account first to withdraw.'}
            </p>
          )}
          <div className="flex justify-between items-center pt-1">
            <span className="font-bold text-slate-900">{isBn ? 'ভারসাম্য' : 'Balance'}</span>
            <div className="flex items-center gap-2">
              <span className="font-mono-num font-bold text-slate-900">
                {formatBdt(user.wallet_balance)}
              </span>
              <button
                type="button"
                onClick={() => setWithdrawAmount(String(user.wallet_balance))}
                className="px-2.5 py-0.5 rounded bg-[#C8102E] text-white text-xs font-bold"
              >
                {isBn ? 'সব' : 'All'}
              </button>
            </div>
          </div>
        </div>

        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (ordersCount === 0) {
              setPurchaseBlockMsg(
                'এই টাকা উঠাতে হলে আপনাকে আগে পণ্য কিনতে হবে। তারপর থেকে আপনার জন্য উত্তোলন সবসময়ের জন্য চালু হয়ে যাবে। ধন্যবাদ'
              );
              return;
            }
            onSubmitWithdraw(e);
          }}
          className="space-y-4"
        >
          <div>
            <label className="block text-sm font-bold text-slate-900 mb-2">
              {minWithdraw} - 50000
            </label>
            <div className="flex items-center border border-slate-300 rounded-xl px-4 py-2.5 bg-white">
              <input
                type="number"
                value={withdrawAmount}
                onChange={(e) => {
                  setWithdrawAmount(e.target.value);
                  if (purchaseBlockMsg) setPurchaseBlockMsg('');
                }}
                placeholder={`${minWithdraw} - 50000`}
                className="w-full font-mono-num text-sm focus:outline-none"
              />
              <span className="text-slate-600 font-bold ml-2">৳</span>
            </div>
            <div className="mt-2 text-xs text-slate-600 flex justify-between">
              <span>{isBn ? `উইথড্র ফি: ${feePercent}%` : `Fee: ${feePercent}%`}</span>
              <span>{isBn ? `সময়: ${withdrawTimeLabel}` : `Time: ${withdrawTimeLabel}`}</span>
            </div>
            <div className="mt-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800">
              {isBn ? 'যতবার খুশি ততবার উত্তোলন দিতে পারবেন' : 'You can withdraw as many times as you like'}
            </div>
            {Number(withdrawAmount) > 0 && (
              <p className="text-xs font-mono-num text-[#C8102E] font-bold mt-1">
                {isBn ? 'প্রাপ্ত প্রকৃত পরিমাণ:' : 'Net Receivable:'}{' '}
                {formatBdt(Math.round(Number(withdrawAmount) * (1 - feePercent / 100) * 100) / 100)}
              </p>
            )}
          </div>

          {(purchaseBlockMsg || ordersCount === 0) && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-xs font-bold text-amber-900 leading-relaxed">
              {isBn
                ? 'এই টাকা উঠাতে হলে আপনাকে আগে পণ্য কিনতে হবে। তারপর থেকে আপনার জন্য উত্তোলন সবসময়ের জন্য চালু হয়ে যাবে। ধন্যবাদ'
                : 'To withdraw funds, please purchase a product first. Withdrawals will remain enabled permanently afterward. Thank you.'}
            </div>
          )}

          {!withdrawEnabled && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-bold text-red-700">
              {isBn
                ? 'অ্যাডমিনের নির্দেশনায় প্রত্যাহার (Withdraw) সুবিধা সাময়িকভাবে বন্ধ রয়েছে।'
                : 'Withdrawals are temporarily paused by Admin.'}
            </div>
          )}

          {feedback && (
            <div
              role="status"
              className={`p-3 rounded-xl border text-xs font-bold flex items-start gap-2 ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : 'bg-red-50 border-red-300 text-[#C8102E]'
              }`}
            >
              {feedback.type === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-[#C8102E] shrink-0 mt-0.5" />
              )}
              <span>{localizeMessage(feedback.text, isBn)}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={busy || !withdrawEnabled}
            className="w-full py-3.5 rounded-full bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-50 text-white font-bold text-sm inline-flex items-center justify-center gap-2"
          >
            {busy ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{isBn ? 'অপেক্ষা করুন...' : 'Please wait...'}</span>
              </>
            ) : isBn ? (
              'জমা দিন'
            ) : (
              'Submit Withdrawal'
            )}
          </button>
        </form>
      </div>
    </div>
  );
}

/* ============================================================================
 * 7. LINK PAYMENT ACCOUNT (bKash & Nagad ONLY + Mandatory Single-Use OTP),
 *    CHANGE PASSWORD (+ Mandatory Single-Use OTP) & LEDGER
 * ========================================================================== */
export function LinkPaymentAccountView({
  payMethod,
  setPayMethod,
  payHolder,
  setPayHolder,
  payNumber,
  setPayNumber,
  payOtpCode,
  setPayOtpCode,
  onNavigateSupport,
  onRequestAiOtp,
  aiOtpBusy = false,
  feedback,
  pendingRequests,
  busy,
  onSubmit,
  onBack,
}: {
  payMethod: 'bkash' | 'nagad';
  setPayMethod: (m: 'bkash' | 'nagad') => void;
  payHolder: string;
  setPayHolder: (v: string) => void;
  payNumber: string;
  setPayNumber: (v: string) => void;
  payOtpCode: string;
  setPayOtpCode: (v: string) => void;
  onNavigateSupport?: () => void;
  onRequestAiOtp?: (proof: string) => Promise<{ ok: boolean; otpCode?: string; message: string } | null>;
  aiOtpBusy?: boolean;
  feedback?: { type: 'ok' | 'err'; text: string } | null;
  pendingRequests: PaymentChangeRequest[];
  busy: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onBack: () => void;
}) {
  const { isBn } = useLang();
  const [showOtpHint, setShowOtpHint] = useState(false);
  const [proofInput, setProofInput] = useState('');
  const [aiOtpResult, setAiOtpResult] = useState<{
    type: 'ok' | 'err';
    otpCode?: string;
    text: string;
  } | null>(null);

  async function handleAiIssueClick() {
    if (!onRequestAiOtp || aiOtpBusy || busy) return;
    if (!proofInput.trim()) {
      setAiOtpResult({
        type: 'err',
        text: isBn
          ? 'পরিচয় যাচাইয়ের জন্য আপনার নিবন্ধিত নাম্বার, FRV আইডি অথবা পুরো নাম লিখুন।'
          : 'Enter your registered phone number, FRV ID, or full name to verify.',
      });
      return;
    }
    setAiOtpResult(null);
    const res = await onRequestAiOtp(proofInput.trim());
    if (!res) return;
    if (res.ok && res.otpCode) {
      setPayOtpCode(res.otpCode);
      setAiOtpResult({ type: 'ok', otpCode: res.otpCode, text: res.message });
    } else {
      setAiOtpResult({ type: 'err', text: res.message });
    }
  }

  return (
    <div className="min-h-[82vh] bg-[#F4F5F7]">
      <SubPageHeader
        title={isBn ? 'পেমেন্ট অ্যাকাউন্ট লিঙ্ক করুন' : 'Link Payment Account'}
        onBack={onBack}
      />
      <div className="max-w-lg mx-auto p-4">
        <div className="rounded-2xl bg-white p-5 space-y-4 shadow-sm border border-slate-200/80">
          {pendingRequests.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 font-semibold">
              {isBn
                ? `অপেক্ষমাণ অনুরোধ: ${pendingRequests.length}টি`
                : `Pending Requests: ${pendingRequests.length}`}
            </div>
          )}

          <form onSubmit={onSubmit} noValidate className="space-y-4">
            <div>
              <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                {isBn ? 'নাম' : 'Account Holder Name'}
              </label>
              <input
                type="text"
                required
                value={payHolder}
                onChange={(e) => setPayHolder(e.target.value)}
                placeholder={isBn ? 'আপনার পুরো নাম' : 'Your full name'}
                className="w-full px-4 py-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:border-[#C8102E]"
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                {isBn ? 'পেমেন্ট মাধ্যম (শুধু bKash ও Nagad)' : 'Payment Method (bKash & Nagad only)'}
              </label>
              <div className="grid grid-cols-2 gap-3">
                {(
                  [
                    ['bkash', 'bKash'],
                    ['nagad', 'Nagad'],
                  ] as const
                ).map(([m, lbl]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPayMethod(m)}
                    className={`py-2.5 rounded-xl text-xs font-bold border uppercase ${
                      payMethod === m
                        ? 'bg-[#C8102E] text-white border-[#C8102E]'
                        : 'bg-white text-slate-700 border-slate-300'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                {isBn
                  ? `মোবাইল ওয়ালেট নম্বর (${payMethod === 'bkash' ? 'bKash' : 'Nagad'})`
                  : `Mobile Wallet Number (${payMethod === 'bkash' ? 'bKash' : 'Nagad'})`}
              </label>
              <input
                type="text"
                required
                value={payNumber}
                onChange={(e) => setPayNumber(e.target.value)}
                placeholder="01XXXXXXXXX"
                className="w-full px-4 py-3 rounded-xl border border-slate-300 font-mono-num text-sm focus:outline-none focus:border-[#C8102E]"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-sm font-semibold text-slate-800">
                  {isBn ? 'এককালীন OTP কোড *' : 'One-Time OTP Code *'}
                </label>
                <button
                  type="button"
                  onClick={() => setShowOtpHint((prev) => !prev)}
                  className="px-3.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 font-extrabold text-xs inline-flex items-center gap-1 shadow-xs"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  {showOtpHint ? (isBn ? 'OTP বক্স বন্ধ' : 'Hide OTP Box') : isBn ? 'OTP নিন' : 'Get OTP'}
                </button>
              </div>
              {showOtpHint && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-slate-900 space-y-2.5">
                  <p className="font-bold text-[#C8102E]">
                    {isBn
                      ? 'AI বা অ্যাডমিন থেকে একবারের ৬ সংখ্যার OTP নিন'
                      : 'Get a single-use 6-digit OTP from AI or Admin'}
                  </p>
                  <p className="text-[11px] text-slate-700">
                    {isBn
                      ? 'বিকাশ/নগদ প্রথমবার যোগ বা পরিবর্তন করতে OTP বাধ্যতামূলক। মেয়াদ ২ মিনিট · একবার ব্যবহারযোগ্য · ৩ বার ভুল দিলে ১০ মিনিট ব্লক।'
                      : 'OTP is required to link or change bKash/Nagad. Valid for 2 min · Single-use · 3 wrong attempts block 10 min.'}
                  </p>
                  {onRequestAiOtp && (
                    <div className="space-y-2 pt-1 border-t border-amber-200/80">
                      <input
                        type="text"
                        value={proofInput}
                        onChange={(e) => setProofInput(e.target.value)}
                        placeholder={
                          isBn
                            ? 'আপনার নিবন্ধিত নাম্বার / FRV আইডি / পুরো নাম'
                            : 'Registered phone / FRV ID / Full Name'
                        }
                        className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white text-xs focus:outline-none focus:border-[#C8102E]"
                      />
                      <button
                        type="button"
                        disabled={aiOtpBusy || busy}
                        onClick={handleAiIssueClick}
                        className="w-full py-2 px-3 rounded-lg bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-50 text-white text-xs font-bold"
                      >
                        {aiOtpBusy
                          ? isBn
                            ? 'অপেক্ষা করুন...'
                            : 'Please wait...'
                          : isBn
                          ? 'তথ্য যাচাই করে AI OTP নিন (২ মিনিট)'
                          : 'Verify & Get AI OTP (2 min)'}
                      </button>
                    </div>
                  )}
                  {aiOtpResult && (
                    <div
                      className={`p-2.5 rounded-lg text-[11px] font-semibold ${
                        aiOtpResult.type === 'ok'
                          ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                          : 'bg-red-50 border border-red-200 text-red-700'
                      }`}
                    >
                      {localizeMessage(aiOtpResult.text, isBn)}
                      {aiOtpResult.otpCode && (
                        <div className="mt-1 font-mono-num text-base font-extrabold text-emerald-800 tracking-widest">
                          {aiOtpResult.otpCode}
                        </div>
                      )}
                    </div>
                  )}
                  {onNavigateSupport && (
                    <button
                      type="button"
                      onClick={onNavigateSupport}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold"
                    >
                      <Headphones className="w-3.5 h-3.5" />
                      {isBn ? 'গ্রাহক সেবা (AI / অ্যাডমিন OTP)' : 'Customer Support (AI / Admin OTP)'}
                    </button>
                  )}
                </div>
              )}
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                required
                value={payOtpCode}
                onChange={(e) => setPayOtpCode(e.target.value)}
                placeholder={isBn ? '৬ সংখ্যার OTP লিখুন (মেয়াদ ২ মিনিট)' : 'Enter 6-digit OTP (valid 2 min)'}
                className="w-full px-4 py-3 rounded-xl border border-slate-300 font-mono-num text-sm focus:outline-none focus:border-[#C8102E]"
              />
            </div>

            {feedback && (
              <div
                className={`p-3 rounded-xl text-xs font-semibold ${
                  feedback.type === 'ok'
                    ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                    : 'bg-red-50 border border-red-200 text-red-700'
                }`}
              >
                {localizeMessage(feedback.text, isBn)}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-3.5 rounded-full bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white font-bold text-sm"
            >
              {busy ? (isBn ? 'অপেক্ষা করুন...' : 'Please wait...') : isBn ? 'জমা দিন' : 'Submit'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

export function ChangePasswordView({
  userPhone,
  curPass,
  setCurPass,
  newPass,
  setNewPass,
  passOtpCode,
  setPassOtpCode,
  onNavigateSupport,
  onRequestAiOtp,
  aiOtpBusy = false,
  feedback,
  busy,
  onSubmit,
  onBack,
}: {
  userPhone: string;
  curPass: string;
  setCurPass: (v: string) => void;
  newPass: string;
  setNewPass: (v: string) => void;
  passOtpCode: string;
  setPassOtpCode: (v: string) => void;
  onNavigateSupport?: () => void;
  onRequestAiOtp?: (proof: string) => Promise<{ ok: boolean; otpCode?: string; message: string } | null>;
  aiOtpBusy?: boolean;
  feedback?: { type: 'ok' | 'err'; text: string } | null;
  busy: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onBack: () => void;
}) {
  const { isBn } = useLang();
  const [showOtpHint, setShowOtpHint] = useState(false);
  const [proofInput, setProofInput] = useState('');
  const [aiOtpResult, setAiOtpResult] = useState<{
    type: 'ok' | 'err';
    otpCode?: string;
    text: string;
  } | null>(null);

  async function handleAiIssueClick() {
    if (!onRequestAiOtp || aiOtpBusy || busy) return;
    if (!proofInput.trim()) {
      setAiOtpResult({
        type: 'err',
        text: isBn
          ? 'পরিচয় যাচাইয়ের জন্য আপনার নিবন্ধিত নাম্বার, FRV আইডি অথবা পুরো নাম লিখুন।'
          : 'Enter your registered phone number, FRV ID, or full name to verify.',
      });
      return;
    }
    setAiOtpResult(null);
    const res = await onRequestAiOtp(proofInput.trim());
    if (!res) return;
    if (res.ok && res.otpCode) {
      setPassOtpCode(res.otpCode);
      setAiOtpResult({ type: 'ok', otpCode: res.otpCode, text: res.message });
    } else {
      setAiOtpResult({ type: 'err', text: res.message });
    }
  }

  return (
    <div className="min-h-[82vh] bg-[#F4F5F7]">
      <SubPageHeader title={isBn ? 'পাসওয়ার্ড পরিবর্তন' : 'Change Password'} onBack={onBack} />
      <div className="max-w-lg mx-auto p-4">
        <form
          onSubmit={onSubmit}
          noValidate
          className="rounded-2xl bg-white p-5 space-y-4 shadow-sm border border-slate-200/80"
        >
          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1.5">
              {isBn ? 'ফোন নম্বর' : 'Phone Number'}
            </label>
            <input
              type="text"
              readOnly
              value={`+880 ${userPhone}`}
              className="w-full px-4 py-3 rounded-xl border border-slate-300 bg-slate-50 font-mono-num text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1.5">
              {isBn ? 'বর্তমান পাসওয়ার্ড' : 'Current Password'}
            </label>
            <input
              type="password"
              required
              value={curPass}
              onChange={(e) => setCurPass(e.target.value)}
              placeholder={isBn ? 'বর্তমান পাসওয়ার্ড' : 'Enter current password'}
              className="w-full px-4 py-3 rounded-xl border border-slate-300 text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1.5">
              {isBn ? 'নতুন পাসওয়ার্ড' : 'New Password'}
            </label>
            <input
              type="password"
              required
              minLength={6}
              value={newPass}
              onChange={(e) => setNewPass(e.target.value)}
              placeholder={isBn ? 'নতুন পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)' : 'New password (min 6 characters)'}
              className="w-full px-4 py-3 rounded-xl border border-slate-300 text-sm"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-semibold text-slate-800">
                {isBn ? 'এককালীন OTP কোড *' : 'One-Time OTP Code *'}
              </label>
              <button
                type="button"
                onClick={() => setShowOtpHint((prev) => !prev)}
                className="px-3.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 font-extrabold text-xs inline-flex items-center gap-1 shadow-xs"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {showOtpHint ? (isBn ? 'OTP বক্স বন্ধ' : 'Hide OTP Box') : isBn ? 'OTP নিন' : 'Get OTP'}
              </button>
            </div>
            {showOtpHint && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-slate-900 space-y-2.5">
                <p className="font-bold text-[#C8102E]">
                  {isBn
                    ? 'AI বা অ্যাডমিন থেকে একবারের ৬ সংখ্যার OTP নিন'
                    : 'Get a single-use 6-digit OTP from AI or Admin'}
                </p>
                <p className="text-[11px] text-slate-700">
                  {isBn
                    ? 'নিরাপত্তার জন্য এই OTP একবারই ব্যবহারযোগ্য। মেয়াদ ২ মিনিট · ৩ বার ভুল দিলে ১০ মিনিট ব্লক।'
                    : 'For security this OTP is single-use. Valid for 2 min · 3 wrong attempts block 10 min.'}
                </p>
                {onRequestAiOtp && (
                  <div className="space-y-2 pt-1 border-t border-amber-200/80">
                    <input
                      type="text"
                      value={proofInput}
                      onChange={(e) => setProofInput(e.target.value)}
                      placeholder={
                        isBn
                          ? 'আপনার নিবন্ধিত নাম্বার / FRV আইডি / পুরো নাম'
                          : 'Registered phone / FRV ID / Full Name'
                      }
                      className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white text-xs focus:outline-none focus:border-[#C8102E]"
                    />
                    <button
                      type="button"
                      disabled={aiOtpBusy || busy}
                      onClick={handleAiIssueClick}
                      className="w-full py-2 px-3 rounded-lg bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-50 text-white text-xs font-bold"
                    >
                      {aiOtpBusy
                        ? isBn
                          ? 'অপেক্ষা করুন...'
                          : 'Please wait...'
                        : isBn
                        ? 'তথ্য যাচাই করে AI OTP নিন (২ মিনিট)'
                        : 'Verify & Get AI OTP (2 min)'}
                    </button>
                  </div>
                )}
                {aiOtpResult && (
                  <div
                    className={`p-2.5 rounded-lg text-[11px] font-semibold ${
                      aiOtpResult.type === 'ok'
                        ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border border-red-200 text-red-700'
                    }`}
                  >
                    {localizeMessage(aiOtpResult.text, isBn)}
                    {aiOtpResult.otpCode && (
                      <div className="mt-1 font-mono-num text-base font-extrabold text-emerald-800 tracking-widest">
                        {aiOtpResult.otpCode}
                      </div>
                    )}
                  </div>
                )}
                {onNavigateSupport && (
                  <button
                    type="button"
                    onClick={onNavigateSupport}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold"
                  >
                    <Headphones className="w-3.5 h-3.5" />
                    {isBn ? 'গ্রাহক সেবা (AI / অ্যাডমিন OTP)' : 'Customer Support (AI / Admin OTP)'}
                  </button>
                )}
              </div>
            )}
            <input
              type="text"
              inputMode="numeric"
              maxLength={6}
              required
              value={passOtpCode}
              onChange={(e) => setPassOtpCode(e.target.value)}
              placeholder={isBn ? '৬ সংখ্যার OTP লিখুন (মেয়াদ ২ মিনিট)' : 'Enter 6-digit OTP (valid 2 min)'}
              className="w-full px-4 py-3 rounded-xl border border-slate-300 font-mono-num text-sm focus:outline-none focus:border-[#C8102E]"
            />
          </div>

          {feedback && (
            <div
              className={`p-3 rounded-xl text-xs font-semibold ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                  : 'bg-red-50 border border-red-200 text-red-700'
              }`}
            >
              {localizeMessage(feedback.text, isBn)}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-3.5 rounded-full bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white font-bold text-sm"
          >
            {busy ? (isBn ? 'অপেক্ষা করুন...' : 'Please wait...') : isBn ? 'জমা দিন' : 'Submit'}
          </button>
        </form>
      </div>
    </div>
  );
}

export type ShortTransactionLabel =
  | 'টপআপ'
  | 'উত্তোলন'
  | 'বোনাস'
  | 'অর্ডার'
  | 'টার্গেট বোনাস'
  | 'Top-up'
  | 'Withdraw'
  | 'Bonus'
  | 'Order'
  | 'Target Bonus';

export function formatShortTransactionTitle(
  tx: Pick<TransactionRecord, 'type' | 'description_bn'>,
  isBn = true
): ShortTransactionLabel {
  const type = String(tx.type || '').trim().toLowerCase();
  const desc = String(tx.description_bn || '').trim().toLowerCase();

  if (
    type === 'target_bonus' ||
    desc.includes('টার্গেট') ||
    desc.includes('target_bonus') ||
    desc.includes('target bonus')
  ) {
    return isBn ? 'টার্গেট বোনাস' : 'Target Bonus';
  }
  if (type === 'withdraw' || type === 'withdraw_refund') {
    return isBn ? 'উত্তোলন' : 'Withdraw';
  }
  if (type === 'order_purchase' || type === 'daily_payout' || type === 'order' || type === 'purchase') {
    return isBn ? 'অর্ডার' : 'Order';
  }
  if (type === 'topup') {
    return isBn ? 'টপআপ' : 'Top-up';
  }
  if (
    type === 'login_bonus' ||
    type === 'referral_bonus' ||
    type === 'product_bonus' ||
    type === 'weekly_salary' ||
    type === 'timed_bonus' ||
    type === 'bonus_code'
  ) {
    return isBn ? 'বোনাস' : 'Bonus';
  }

  // Fallback keyword classification (never leaks English parenthetical codes)
  if (desc.includes('উত্তোলন') || desc.includes('প্রত্যাহার') || desc.includes('withdraw')) {
    return isBn ? 'উত্তোলন' : 'Withdraw';
  }
  if (desc.includes('অর্ডার') || desc.includes('পণ্য সংগ্রহ') || desc.includes('order')) {
    return isBn ? 'অর্ডার' : 'Order';
  }
  if (desc.includes('বোনাস') || desc.includes('bonus') || desc.includes('referral') || desc.includes('আমন্ত্রণ')) {
    return isBn ? 'বোনাস' : 'Bonus';
  }
  return isBn ? 'টপআপ' : 'Top-up';
}

export function FundLedgerView({
  transactions,
  onBack,
}: {
  transactions: TransactionRecord[];
  onBack: () => void;
}) {
  const { isBn } = useLang();
  return (
    <div className="min-h-[82vh] bg-white">
      <SubPageHeader title={isBn ? 'তহবিলের বিবরণ' : 'Fund Details'} onBack={onBack} />
      <div className="w-full px-4 divide-y divide-slate-200">
        {transactions.length === 0 ? (
          <p className="text-sm text-slate-500 py-10 text-center">
            {isBn ? 'এখনো কোনো লেনদেন হয়নি।' : 'No transactions yet.'}
          </p>
        ) : (
          transactions.map((tx) => (
            <div key={tx.id} className="py-3.5 flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="font-semibold text-sm text-slate-900 truncate whitespace-nowrap">
                  {formatShortTransactionTitle(tx, isBn)}
                </p>
                <p className="text-xs text-slate-500 font-mono-num mt-0.5">
                  {formatDateTimeBn(tx.created_at, isBn)}
                </p>
              </div>
              <div className="text-right shrink-0">
                <p
                  className={`font-bold font-mono-num text-sm ${
                    tx.amount >= 0 ? 'text-slate-900' : 'text-[#C8102E]'
                  }`}
                >
                  {tx.amount >= 0 ? `+${formatBdt(tx.amount)}` : formatBdt(tx.amount)}
                </p>
                <p className="text-xs text-slate-500 font-mono-num">
                  {Number(tx.balance_after).toFixed(2)}
                </p>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

/* ============================================================================
 * WEEKLY BONUS VIEW (বুধবার ফিক্সড টাকা ও মেম্বার হিসাব)
 * ========================================================================== */
export function WeeklyBonusView({
  weeklySalary,
  referrals,
  weeklySalaryEnabled,
  onClaim,
  busy,
  feedback,
  inviteLink,
  copiedText,
  onCopy,
  onBack,
}: {
  weeklySalary: {
    weekKey: string;
    weeklyInviteCount: number;
    claimedTiers: number[];
  };
  referrals: any[];
  weeklySalaryEnabled: boolean;
  onClaim: (tierCount: number) => Promise<void>;
  busy: boolean;
  feedback?: { type: 'ok' | 'err'; text: string } | null;
  inviteLink: string;
  copiedText: string;
  onCopy: (val: string) => void;
  onBack: () => void;
}) {
  const { isBn } = useLang();
  const bdWeekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Dhaka',
    weekday: 'short',
  }).format(new Date());
  const isWednesday = bdWeekday === 'Wed';

  const TIERS = [
    {
      count: 5,
      reward: 400,
      label: isBn ? '৫ জন সদস্য' : '5 Invites',
      color: 'from-amber-500 to-amber-600',
    },
    {
      count: 10,
      reward: 900,
      label: isBn ? '১০ জন সদস্য' : '10 Invites',
      color: 'from-orange-500 to-orange-600',
    },
    {
      count: 20,
      reward: 1900,
      label: isBn ? '২০ জন সদস্য' : '20 Invites',
      color: 'from-rose-500 to-red-600',
    },
    {
      count: 45,
      reward: 5500,
      label: isBn ? '৪৫ জন সদস্য' : '45 Invites',
      color: 'from-purple-500 to-indigo-600',
    },
    {
      count: 100,
      reward: 15000,
      label: isBn ? '১০০ জন সদস্য' : '100 Invites',
      color: 'from-emerald-500 to-teal-600',
    },
  ];

  const weekCount = weeklySalary?.weeklyInviteCount || 0;
  const claimedTiers = weeklySalary?.claimedTiers || [];

  const nextTier = TIERS.find((t) => t.count > weekCount) || TIERS[TIERS.length - 1];
  const maxTier = TIERS[TIERS.length - 1].count;
  const progressPct = Math.min(100, Math.round((weekCount / maxTier) * 100));

  return (
    <div className="min-h-[85vh] bg-[#F4F5F7] pb-24">
      <SubPageHeader title={isBn ? 'সাপ্তাহিক বোনাস' : 'Weekly Bonus'} onBack={onBack} crimson />

      <div className="max-w-lg mx-auto p-4 space-y-4">
        {/* Top Banner Card */}
        <div className="rounded-3xl bg-gradient-to-br from-[#800A1D] via-[#C8102E] to-[#600615] text-white p-5 shadow-lg relative overflow-hidden">
          <div className="absolute top-0 right-0 -mr-6 -mt-6 w-32 h-32 rounded-full bg-white/10 blur-xl pointer-events-none" />

          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-black/30 backdrop-blur border border-white/20 text-xs font-bold text-amber-300">
              <Sparkles className="w-3.5 h-3.5" />
              <span>{isBn ? 'বুধবার বিশেষ ফিক্সড অফার' : 'Wednesday Fixed Salary Offer'}</span>
            </div>
            <span className="text-xs font-mono-num font-semibold text-white/80">
              {weeklySalary?.weekKey
                ? isBn
                  ? `সপ্তাহ: ${weeklySalary.weekKey}`
                  : `Week: ${weeklySalary.weekKey}`
                : ''}
            </span>
          </div>

          <div className="mt-3.5 space-y-1">
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight">
              {isBn ? 'সাপ্তাহিক রেফারেল বোনাস' : 'Weekly Referral Bonus'}
            </h1>
            <p className="text-xs text-rose-100/90 leading-relaxed">
              {isBn
                ? 'সদস্যদের আমন্ত্রণ জানান এবং প্রতি বুধবার নিশ্চিত ফিক্সড ক্যাশ বোনাস সংগ্রহ করুন।'
                : 'Invite members throughout the week and claim guaranteed fixed cash bonuses every Wednesday.'}
            </p>
          </div>

          {/* Wednesday Status Pill */}
          <div className="mt-4 p-3 rounded-2xl bg-black/40 backdrop-blur border border-white/10 flex items-center gap-3">
            <div
              className={`w-3.5 h-3.5 rounded-full shrink-0 ${
                isWednesday ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
              }`}
            />
            <div className="text-xs">
              {isWednesday ? (
                <span className="text-emerald-300 font-bold">
                  {isBn
                    ? 'আজ বুধবার — সাপ্তাহিক বোনাস দাবি কার্যক্রম সক্রিয় রয়েছে!'
                    : 'Today is Wednesday — Weekly Bonus claiming is active!'}
                </span>
              ) : (
                <span className="text-amber-200 font-medium">
                  {isBn
                    ? 'সাপ্তাহিক বোনাস শুধুমাত্র প্রতি বুধবার (০০:০০ - ২৩:৫৯) ক্লেইম করা যায়।'
                    : 'Weekly Bonus can be claimed exclusively every Wednesday (00:00 – 23:59).'}
                </span>
              )}
            </div>
          </div>

          {/* This Week Invite Stats & Progress */}
          <div className="mt-4 bg-white/10 rounded-2xl p-4 space-y-2 border border-white/15">
            <div className="flex justify-between items-center text-xs">
              <span className="text-white/80 font-medium">
                {isBn ? 'চলতি সপ্তাহের আমন্ত্রণ:' : "This Week's Invites:"}
              </span>
              <span className="font-extrabold text-amber-300 font-mono-num text-sm">
                {weekCount} {isBn ? 'জন সদস্য' : 'members'}
              </span>
            </div>
            <div className="w-full h-3 rounded-full bg-black/40 overflow-hidden p-0.5">
              <div
                className="h-full rounded-full bg-gradient-to-r from-amber-400 to-yellow-300 transition-all duration-500"
                style={{ width: `${Math.max(6, progressPct)}%` }}
              />
            </div>
            {weekCount < maxTier && (
              <p className="text-[11px] text-amber-200/90 text-right">
                {isBn
                  ? `পরবর্তী ধাপে পৌঁছাতে আরও ${Math.max(0, nextTier.count - weekCount)} জন আমন্ত্রণ প্রয়োজন`
                  : `${Math.max(0, nextTier.count - weekCount)} more invite(s) needed for next tier`}
              </p>
            )}
          </div>
        </div>

        {feedback && (
          <div
            role="status"
            className={`p-3 rounded-2xl border text-xs sm:text-sm font-bold flex items-start gap-2 ${
              feedback.type === 'ok'
                ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                : 'bg-red-50 border-red-300 text-[#C8102E]'
            }`}
          >
            {feedback.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 text-[#C8102E] shrink-0 mt-0.5" />
            )}
            <span>{localizeMessage(feedback.text, isBn)}</span>
          </div>
        )}

        {/* 5 Fixed Tiers List */}
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <Award className="w-4 h-4 text-[#C8102E]" />
              {isBn ? 'ফিক্সড বোনাস ধাপ ও সংগ্রহ' : 'Fixed Bonus Tiers & Claims'}
            </h2>
            <span className="text-xs text-slate-500">{isBn ? '৫টি নিশ্চিত ধাপ' : '5 Fixed Tiers'}</span>
          </div>

          <div className="space-y-2.5">
            {TIERS.map((tier) => {
              const unlocked = weekCount >= tier.count;
              const claimed = claimedTiers.includes(tier.count);

              return (
                <div
                  key={tier.count}
                  className={`bg-white rounded-2xl p-4 border transition-all shadow-sm flex items-center justify-between gap-3 ${
                    claimed
                      ? 'border-emerald-200 bg-emerald-50/30'
                      : unlocked
                      ? 'border-amber-300 ring-1 ring-amber-200'
                      : 'border-slate-200 opacity-90'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-11 h-11 rounded-2xl flex items-center justify-center font-extrabold text-sm text-white shadow-sm bg-gradient-to-br ${tier.color}`}
                    >
                      {tier.count}
                    </div>
                    <div>
                      <p className="font-bold text-slate-900 text-sm">{tier.label}</p>
                      <p className="text-xs font-mono-num font-extrabold text-[#C8102E]">
                        {isBn ? `ফিক্সড বোনাস: ৳${tier.reward}` : `Fixed Bonus: ৳${tier.reward}`}
                      </p>
                    </div>
                  </div>

                  <div className="shrink-0">
                    {claimed ? (
                      <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {isBn ? 'গৃহীত' : 'Claimed'}
                      </span>
                    ) : !weeklySalaryEnabled ? (
                      <span className="inline-flex items-center px-3 py-1.5 rounded-full bg-slate-100 text-slate-500 text-xs font-medium">
                        {isBn ? 'বন্ধ' : 'Paused'}
                      </span>
                    ) : !unlocked ? (
                      <span className="inline-flex items-center px-3 py-1.5 rounded-full bg-slate-100 text-slate-600 text-xs font-semibold">
                        {isBn ? `আরও ${tier.count - weekCount} জন` : `${tier.count - weekCount} left`}
                      </span>
                    ) : isWednesday ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onClaim(tier.count)}
                        className="px-4 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-yellow-400 hover:from-amber-600 hover:to-yellow-500 text-slate-950 text-xs font-extrabold shadow transition-all active:scale-95 disabled:opacity-50 inline-flex items-center gap-1.5"
                      >
                        {busy ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>{isBn ? 'অপেক্ষা করুন...' : 'Please wait...'}</span>
                          </>
                        ) : isBn ? (
                          'গ্রহণ করুন'
                        ) : (
                          'Claim'
                        )}
                      </button>
                    ) : (
                      <span className="inline-flex items-center px-2.5 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
                        {isBn ? 'বুধবার ক্লেইম করুন' : 'Claim on Wednesday'}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Rules & Conditions Card */}
        <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-sm space-y-3">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#C8102E]" />
            {isBn ? 'সাপ্তাহিক বোনাসের নিয়ম ও শর্তাবলী' : 'Weekly Bonus Rules & Conditions'}
          </h3>
          <div className="space-y-2 text-xs text-slate-600 leading-relaxed">
            <div className="flex items-start gap-2">
              <span className="w-5 h-5 rounded-full bg-rose-50 text-[#C8102E] font-bold flex items-center justify-center shrink-0 text-[11px]">
                {isBn ? '১' : '1'}
              </span>
              <p>
                {isBn ? (
                  <>
                    <strong className="text-slate-800">শুধুমাত্র বুধবার কার্যকর:</strong> নতুন নিয়মে সাপ্তাহিক বোনাস প্রতি বুধবার ০০:০০ টা থেকে রাত ২৩:৫৯ টা পর্যন্ত চালু থাকে। অন্য দিনগুলোতে সদস্য বাড়িয়ে ধাপ পূরণ করতে পারবেন।
                  </>
                ) : (
                  <>
                    <strong className="text-slate-800">Wednesdays Only:</strong> Weekly bonus claims open every Wednesday from 00:00 to 23:59. Invite members on any day to unlock tiers.
                  </>
                )}
              </p>
            </div>
            <div className="flex items-start gap-2">
              <span className="w-5 h-5 rounded-full bg-rose-50 text-[#C8102E] font-bold flex items-center justify-center shrink-0 text-[11px]">
                {isBn ? '২' : '2'}
              </span>
              <p>
                {isBn ? (
                  <>
                    <strong className="text-slate-800">ফিক্সড টাকা বণ্টন:</strong> ৫ জন আমন্ত্রণ = ৳৪০০, ১০ জন = ৳৯০০, ২০ জন = ৳১,৯০০, ৪৫ জন = ৳৫,৫০০ এবং ১০০ জন = ৳১৫,০০০।
                  </>
                ) : (
                  <>
                    <strong className="text-slate-800">Fixed Payout Tiers:</strong> 5 invites = ৳400, 10 = ৳900, 20 = ৳1,900, 45 = ৳5,500, and 100 = ৳15,000.
                  </>
                )}
              </p>
            </div>
            <div className="flex items-start gap-2">
              <span className="w-5 h-5 rounded-full bg-rose-50 text-[#C8102E] font-bold flex items-center justify-center shrink-0 text-[11px]">
                {isBn ? '৩' : '3'}
              </span>
              <p>
                {isBn ? (
                  <>
                    <strong className="text-slate-800">তাৎক্ষণিক ব্যালেন্সে যুক্ত:</strong> বুধবার বোনাস গ্রহণ করার সাথে সাথে টাকা সরাসরি আপনার মূল ওয়ালেট ব্যালেন্সে যুক্ত হয়ে যায়।
                  </>
                ) : (
                  <>
                    <strong className="text-slate-800">Instant Wallet Credit:</strong> Claimed bonuses credit directly to your main wallet balance immediately.
                  </>
                )}
              </p>
            </div>
            <div className="flex items-start gap-2">
              <span className="w-5 h-5 rounded-full bg-rose-50 text-[#C8102E] font-bold flex items-center justify-center shrink-0 text-[11px]">
                {isBn ? '৪' : '4'}
              </span>
              <p>
                {isBn ? (
                  <>
                    <strong className="text-slate-800">মেম্বারদের বৈধতা:</strong> প্রতিটি আমন্ত্রিত সদস্যকে সফলভাবে ফ্রুভেলা অ্যাপে নিবন্ধিত হতে হবে।
                  </>
                ) : (
                  <>
                    <strong className="text-slate-800">Valid Registrations:</strong> Each invited member must register an active FRUVELLA account.
                  </>
                )}
              </p>
            </div>
          </div>
        </div>

        {/* Member Referral List & Calculation */}
        <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-[#C8102E]" />
              {isBn ? 'আমন্ত্রিত মেম্বারদের তালিকা ও হিসাব' : 'Invited Members List'}
            </h3>
            <span className="text-xs font-mono-num font-bold text-[#C8102E]">
              {isBn ? `মোট ${referrals.length} জন` : `Total ${referrals.length}`}
            </span>
          </div>

          {referrals.length === 0 ? (
            <div className="text-center py-6 px-4 bg-slate-50 rounded-2xl border border-dashed border-slate-200 space-y-2">
              <p className="text-xs text-slate-500 font-medium">
                {isBn ? 'এখনও কোনো সদস্য আমন্ত্রণ করেননি।' : 'You have not invited any members yet.'}
              </p>
              <p className="text-[11px] text-slate-400">
                {isBn
                  ? 'নিচের রেফার লিংক বন্ধুদের সাথে শেয়ার করে সহজে মেম্বার যুক্ত করুন।'
                  : 'Share your referral link below with friends to grow your team.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-60 overflow-y-auto pr-1">
              {referrals.map((m: any, idx: number) => {
                const phoneStr = String(m.phone || '');
                const maskedPhone =
                  phoneStr.length > 7
                    ? `${phoneStr.slice(0, 3)}****${phoneStr.slice(-4)}`
                    : phoneStr;
                return (
                  <div key={m.id || idx} className="py-2.5 flex items-center justify-between text-xs">
                    <div className="space-y-0.5">
                      <p className="font-semibold text-slate-800">
                        {m.name || (isBn ? `সদস্য #${m.member_code || idx + 1}` : `Member #${m.member_code || idx + 1}`)}
                      </p>
                      <p className="text-[11px] font-mono-num text-slate-400">
                        {maskedPhone} · {isBn ? 'কোড:' : 'Code:'} {m.member_code || '---'}
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold">
                        {isBn ? 'সফল নিবন্ধন' : 'Registered'}
                      </span>
                      {m.created_at && (
                        <p className="text-[10px] text-slate-400 font-mono-num mt-0.5">
                          {formatDateTimeBn(m.created_at, isBn).slice(0, 10)}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Quick Copy Link Box */}
          <div className="pt-2 border-t border-slate-100 space-y-2">
            <p className="text-xs font-semibold text-slate-700">
              {isBn ? 'আপনার রেফারেল লিংক:' : 'Your Referral Link:'}
            </p>
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={inviteLink}
                className="flex-1 bg-slate-50 border border-slate-200 text-xs font-mono-num px-3 py-2 rounded-xl text-slate-700 focus:outline-none select-all"
              />
              <button
                type="button"
                onClick={() => onCopy(inviteLink)}
                className="px-3.5 py-2 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] text-white text-xs font-bold shrink-0 transition-colors"
              >
                {copiedText === inviteLink ? (isBn ? 'কপি হয়েছে' : 'Copied') : isBn ? 'কপি করুন' : 'Copy'}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * TARGET BONUS VIEW (টার্গেট বোনাস - ১০ দিনে ৭০,০০০ রিচার্জে ৮,০০০ টাকা)
 * ========================================================================== */
export function TargetBonusView({
  targetStatus,
  settings,
  onClaim,
  busy,
  feedback,
  onBack,
}: {
  targetStatus: {
    targetDays: number;
    targetRecharge: number;
    targetBonus: number;
    cycleIndex: number;
    cycleStart: string;
    cycleEnd: string;
    daysRemaining: number;
    totalRecharge: number;
    completed: boolean;
    claimed: boolean;
  } | null;
  settings?: Record<string, string>;
  onClaim: (cycleIndex: number) => Promise<void>;
  busy: boolean;
  feedback?: { type: 'ok' | 'err'; text: string } | null;
  onBack: () => void;
}) {
  const { isBn } = useLang();
  const targetDays = Number(targetStatus?.targetDays || settings?.target_days || 10);
  const currentRecharge = targetStatus?.totalRecharge || 0;
  const targetAmount = Number(targetStatus?.targetRecharge || settings?.target_recharge_amount || 70000);
  const targetBonus = Number(targetStatus?.targetBonus || settings?.target_bonus_amount || 8000);
  const pct = targetAmount > 0 ? Math.min(100, Math.round((currentRecharge / targetAmount) * 100)) : 0;

  return (
    <div className="min-h-[85vh] bg-[#F4F5F7] pb-24">
      <SubPageHeader title={isBn ? 'টার্গেট বোনাস' : 'Target Bonus'} onBack={onBack} crimson />

      <div className="max-w-lg mx-auto p-4 space-y-4">
        {/* Banner Card */}
        <div className="rounded-3xl bg-gradient-to-br from-[#800A1D] via-[#C8102E] to-[#600615] text-white p-5 shadow-lg relative overflow-hidden">
          <div className="absolute top-0 right-0 -mr-6 -mt-6 w-32 h-32 rounded-full bg-white/10 blur-xl pointer-events-none" />

          <div className="flex items-center justify-between gap-3 relative z-10">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-black/30 backdrop-blur border border-white/20 text-xs font-bold text-amber-300">
              <Gift className="w-3.5 h-3.5 text-amber-300" />
              <span>
                {isBn ? `চলমান ${targetDays} দিনের টার্গেট` : `${targetDays}-Day Active Target`}
              </span>
            </div>
            <span className="text-xs font-mono-num font-semibold text-white/80">
              {isBn ? `সাইকেল #${targetStatus?.cycleIndex || 1}` : `Cycle #${targetStatus?.cycleIndex || 1}`}
            </span>
          </div>

          <div className="mt-4 relative z-10 space-y-2">
            <h3 className="text-sm sm:text-base font-extrabold leading-relaxed">
              {isBn
                ? `${targetDays} দিনের মধ্যে সদস্যের নিজের এবং তার B, C, D স্তরের সদস্যদের রিচার্জ মিলে ${formatBdt(targetAmount)} টাকা হইলে সদস্য ${formatBdt(targetBonus)} টাকা বোনাস পাবে।`
                : `Reach ${formatBdt(targetAmount)} combined recharge from yourself and your Level B, C, and D team within ${targetDays} days to earn a ${formatBdt(targetBonus)} bonus.`}
            </h3>
            <p className="text-xs text-rose-100/90">
              {isBn
                ? `অবশিষ্ট সময়: ${targetStatus?.daysRemaining ?? targetDays} দিন বাকি রয়েছে। (সময় শেষ হলে নতুন ${targetDays} দিনের সাইকেল স্বয়ংক্রিয়ভাবে শুরু হবে)।`
                : `Time remaining: ${targetStatus?.daysRemaining ?? targetDays} day(s) left. A new ${targetDays}-day cycle starts automatically when this ends.`}
            </p>
          </div>
        </div>

        {/* Progress & Claim Box */}
        <div className="bg-white rounded-3xl p-5 shadow-sm border border-slate-100 space-y-4">
          <div className="flex items-center justify-between text-xs font-bold text-slate-700">
            <span>{isBn ? 'আপনার দলের রিচার্জ প্রগ্রেস' : 'Team Recharge Progress'}</span>
            <span className="font-mono-num text-[#C8102E]">
              {formatBdt(currentRecharge)} / {formatBdt(targetAmount)}
            </span>
          </div>

          <div className="h-4 rounded-full bg-slate-100 overflow-hidden p-0.5">
            <div
              className="h-full rounded-full bg-gradient-to-r from-amber-400 to-[#C8102E] transition-all duration-300"
              style={{ width: `${Math.max(4, pct)}%` }}
            />
          </div>

          <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-emerald-900">
                {isBn ? 'টার্গেট বোনাস পুরস্কার' : 'Target Bonus Reward'}
              </p>
              <p className="text-sm font-extrabold font-mono-num text-emerald-700">
                {formatBdt(targetBonus)}
              </p>
              {!targetStatus?.completed && !targetStatus?.claimed && (
                <p className="text-[11px] font-semibold text-slate-600 mt-0.5">
                  {isBn
                    ? `টার্গেট পূরণে আরও ${formatBdt(Math.max(0, targetAmount - currentRecharge))} রিচার্জ প্রয়োজন`
                    : `${formatBdt(Math.max(0, targetAmount - currentRecharge))} more recharge needed`}
                </p>
              )}
            </div>
            <button
              type="button"
              disabled={busy || targetStatus?.claimed || !targetStatus?.completed}
              onClick={() => targetStatus && onClaim(targetStatus.cycleIndex)}
              className={`px-5 py-2.5 rounded-xl text-xs font-bold transition-colors shadow-sm inline-flex items-center gap-1.5 ${
                targetStatus?.claimed
                  ? 'bg-emerald-700 text-white cursor-default'
                  : targetStatus?.completed
                  ? 'bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold disabled:opacity-60'
                  : 'bg-slate-200 text-slate-500 cursor-not-allowed'
              }`}
            >
              {busy ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{isBn ? 'অপেক্ষা করুন...' : 'Please wait...'}</span>
                </>
              ) : targetStatus?.claimed ? (
                isBn ? 'গৃহীত হয়েছে' : 'Claimed'
              ) : targetStatus?.completed ? (
                isBn ? 'গ্রহণ করুন' : 'Claim'
              ) : isBn ? (
                'চলমান (অসম্পূর্ণ)'
              ) : (
                'In Progress'
              )}
            </button>
          </div>

          {feedback && (
            <div
              role="status"
              className={`p-3 rounded-2xl border text-xs sm:text-sm font-bold flex items-start gap-2 ${
                feedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : 'bg-red-50 border-red-300 text-[#C8102E]'
              }`}
            >
              {feedback.type === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-[#C8102E] shrink-0 mt-0.5" />
              )}
              <span>{localizeMessage(feedback.text, isBn)}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
