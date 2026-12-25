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
  Upload,
  ImagePlus,
  Download,
  RefreshCw,
  AlertCircle,
  Ban,
} from 'lucide-react';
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

/* ============================================================================
 * 5. TOP-UP & CASHIER & HISTORY & DETAIL (Matches 09-07-06..40 + 11-24-44)
 * ========================================================================== */
const SCREENSHOT_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

async function compressPaymentScreenshotToDataUrl(file: File): Promise<string> {
  const readAsDataUrl = () =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') resolve(reader.result);
        else reject(new Error('Invalid file read result'));
      };
      reader.onerror = () => reject(reader.error || new Error('File read failed'));
      reader.readAsDataURL(file);
    });

  const rawDataUrl = await readAsDataUrl();

  const loadImage = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Image decode failed'));
      img.src = src;
    });

  try {
    const img = await loadImage(rawDataUrl);
    const attempts = [
      { maxDim: 960, quality: 0.76 },
      { maxDim: 800, quality: 0.62 },
      { maxDim: 640, quality: 0.5 },
    ];
    for (const attempt of attempts) {
      const scale = Math.min(1, attempt.maxDim / Math.max(img.width || 1, img.height || 1));
      const targetW = Math.max(1, Math.round((img.width || 1) * scale));
      const targetH = Math.max(1, Math.round((img.height || 1) * scale));
      const canvas = document.createElement('canvas');
      canvas.width = targetW;
      canvas.height = targetH;
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(img, 0, 0, targetW, targetH);
      const jpegUrl = canvas.toDataURL('image/jpeg', attempt.quality);
      if (jpegUrl.length >= 30 && jpegUrl.length <= 650000 && SCREENSHOT_DATA_URL_RE.test(jpegUrl)) {
        return jpegUrl;
      }
    }
  } catch {
    // Fallback to raw data URL below if within Firestore size & format rules
  }

  if (rawDataUrl.length >= 30 && rawDataUrl.length <= 650000 && SCREENSHOT_DATA_URL_RE.test(rawDataUrl)) {
    return rawDataUrl;
  }
  throw new Error('স্ক্রিনশট প্রসেস করা যায়নি অথবা ফাইলটি অনেক বড়।');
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
  const [cashierPageLoading, setCashierPageLoading] = useState(subView === 'cashier');
  const [paymentScreenshotPreview, setPaymentScreenshotPreview] = useState<string | null>(null);
  const [paymentScreenshotDataUrl, setPaymentScreenshotDataUrl] = useState<string | null>(null);
  const [compressingScreenshot, setCompressingScreenshot] = useState(false);
  const [paymentScreenshotName, setPaymentScreenshotName] = useState<string>('');
  const [cashierValidationError, setCashierValidationError] = useState<string>('');
  const revealTimerRef = useRef<number | null>(null);
  const cashierLoadTimerRef = useRef<number | null>(null);
  const screenshotInputRef = useRef<HTMLInputElement | null>(null);
  const screenshotObjectUrlRef = useRef<string | null>(null);

  const clearPaymentScreenshot = () => {
    if (screenshotObjectUrlRef.current) {
      URL.revokeObjectURL(screenshotObjectUrlRef.current);
      screenshotObjectUrlRef.current = null;
    }
    setPaymentScreenshotPreview(null);
    setPaymentScreenshotDataUrl(null);
    setCompressingScreenshot(false);
    setPaymentScreenshotName('');
    if (screenshotInputRef.current) {
      screenshotInputRef.current.value = '';
    }
  };

  const triggerNumberRevealDelay = () => {
    if (revealTimerRef.current) {
      window.clearTimeout(revealTimerRef.current);
    }
    setRevealingNumber(true);
    revealTimerRef.current = window.setTimeout(() => {
      setRevealingNumber(false);
      revealTimerRef.current = null;
    }, 1500);
  };

  useEffect(() => {
    if (subView === 'cashier') {
      if (cashierLoadTimerRef.current) {
        window.clearTimeout(cashierLoadTimerRef.current);
      }
      setCashierValidationError('');
      clearPaymentScreenshot();
      setRevealingNumber(false);
      setCashierPageLoading(true);
      cashierLoadTimerRef.current = window.setTimeout(() => {
        setCashierPageLoading(false);
        cashierLoadTimerRef.current = null;
      }, 5000);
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
      clearPaymentScreenshot();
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
  }, [subView]);

  useEffect(() => {
    return () => {
      if (screenshotObjectUrlRef.current) {
        URL.revokeObjectURL(screenshotObjectUrlRef.current);
        screenshotObjectUrlRef.current = null;
      }
    };
  }, []);

  const handlePaymentScreenshotChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setCashierValidationError('দয়া করে পেমেন্ট স্ক্রিনশট দিন, স্ক্রিনশট ছাড়া টাকা যোগ হবে না');
      clearPaymentScreenshot();
      return;
    }
    if (screenshotObjectUrlRef.current) {
      URL.revokeObjectURL(screenshotObjectUrlRef.current);
    }
    const nextUrl = URL.createObjectURL(file);
    screenshotObjectUrlRef.current = nextUrl;
    setPaymentScreenshotPreview(nextUrl);
    setPaymentScreenshotDataUrl(null);
    setPaymentScreenshotName(file.name);
    setCashierValidationError('');
    setCompressingScreenshot(true);
    try {
      const compressedDataUrl = await compressPaymentScreenshotToDataUrl(file);
      setPaymentScreenshotDataUrl(compressedDataUrl);
      setPaymentScreenshotPreview(compressedDataUrl);
      if (screenshotObjectUrlRef.current === nextUrl) {
        URL.revokeObjectURL(nextUrl);
        screenshotObjectUrlRef.current = null;
      }
    } catch {
      clearPaymentScreenshot();
      setCashierValidationError('দয়া করে পেমেন্ট স্ক্রিনশট দিন, স্ক্রিনশট ছাড়া টাকা যোগ হবে না');
    } finally {
      setCompressingScreenshot(false);
    }
  };

  const handleCashierConfirmSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (cashierPageLoading || busy || revealingNumber || compressingScreenshot) return;
    const cleanTrx = topupTrxId.trim();
    if (!cleanTrx) {
      setCashierValidationError('দয়া করে TrxID দিন');
      return;
    }
    if (!paymentScreenshotDataUrl || !SCREENSHOT_DATA_URL_RE.test(paymentScreenshotDataUrl)) {
      setCashierValidationError('দয়া করে পেমেন্ট স্ক্রিনশট দিন, স্ক্রিনশট ছাড়া টাকা যোগ হবে না');
      return;
    }
    setCashierValidationError('');
    onSubmitTopup(e, paymentScreenshotDataUrl);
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
    return (
      <div className="min-h-[82vh] bg-white">
        <SubPageHeader
          title={isBn ? 'পেমেন্ট কনফার্ম করুন' : 'Confirm Payment'}
          onBack={() => setSubView('topup')}
        />

        <div className="max-w-lg mx-auto p-4 space-y-4">
          <div className="flex justify-between items-center">
            <button
              type="button"
              onClick={() => {
                triggerNumberRevealDelay();
                onRotateNumbers();
              }}
              className="px-4 py-1.5 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700"
            >
              {isBn ? 'স্ট্যাটাস রিফ্রেশ করুন' : 'Refresh Number'}
            </button>
          </div>

          <div className="bg-[#0F764A] text-white rounded-2xl p-4 flex items-center justify-between">
            <div>
              <p className="text-xl font-extrabold font-mono-num">BDT {topupAmount}</p>
              <p className="text-xs text-emerald-100 mt-0.5">
                {isBn ? 'কম বা বেশি টাকা পাঠান করবেন না' : 'Do not send less or more than exact amount'}
              </p>
            </div>
            <span className="px-2.5 py-1 rounded bg-white text-[#0F764A] font-extrabold text-xs">
              PAY SERVICE
            </span>
          </div>

          <p className="text-xs font-bold text-[#C8102E]">
            {isBn
              ? `আপনি যদি টাকার পরিমাণ পরিবর্তন করেন (BDT ${topupAmount}), আপনি ক্রেডিট পেতে সক্ষম হবেন না।`
              : `If you change the payment amount (BDT ${topupAmount}), credit cannot be approved.`}
          </p>

          <div
            className={`rounded-2xl p-4 text-white flex items-center gap-3 font-bold text-base ${
              isBkash ? 'bg-[#E2136E]' : 'bg-[#F36F21]'
            }`}
          >
            <span className="w-9 h-9 rounded-full bg-white text-slate-900 flex items-center justify-center font-extrabold text-xs uppercase">
              {topupChannel}
            </span>
            <span>{isBkash ? 'BKASH Deposit' : 'NAGAD Deposit'}</span>
          </div>

          <div className="space-y-2">
            <p className="text-sm font-bold text-slate-900">
              Wallet No <span className="text-[#C8102E]">*</span>
            </p>
            <p className="text-xs text-slate-700">
              {isBn ? (
                <>
                  এই {topupChannel.toUpperCase()} নাম্বারে শুধুমাত্র{' '}
                  <span className="text-[#C8102E] font-bold">সেন্ড মানি</span> গ্রহণ করা হয়
                </>
              ) : (
                <>
                  Only <span className="text-[#C8102E] font-bold">Send Money</span> is accepted on this{' '}
                  {topupChannel.toUpperCase()} number
                </>
              )}
            </p>
            {revealingNumber ? (
              <div className="rounded-xl bg-[#F4F5F7] px-4 py-3.5 flex items-center justify-center gap-2.5 border border-slate-200 text-xs font-bold text-slate-700">
                <Loader2 className="w-4 h-4 animate-spin text-[#C8102E]" />
                <span>
                  {isBn
                    ? 'পেমেন্ট নম্বর লোড হচ্ছে, অনুগ্রহ করে অপেক্ষা করুন...'
                    : 'Loading payment number, please wait...'}
                </span>
              </div>
            ) : currentMerchant ? (
              <div className="rounded-xl bg-[#F4F5F7] px-4 py-3 flex items-center justify-between border border-slate-200">
                <span className="font-mono-num font-bold text-base text-slate-900">
                  {currentMerchant}
                </span>
                <button
                  type="button"
                  onClick={() => onCopy(currentMerchant)}
                  className="text-emerald-700 hover:text-emerald-900 inline-flex items-center gap-1 text-xs font-bold"
                >
                  <Copy className="w-4 h-4" />
                  {isBn ? 'কপি' : 'Copy'}
                </button>
              </div>
            ) : (
              <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-bold text-red-700">
                {isBn
                  ? `এই ${topupChannel.toUpperCase()} চ্যানেল বা নম্বরটি অ্যাডমিন কর্তৃক সাময়িকভাবে বন্ধ রয়েছে।`
                  : `This ${topupChannel.toUpperCase()} channel or number is temporarily unavailable.`}
              </div>
            )}
          </div>

          <form onSubmit={handleCashierConfirmSubmit} noValidate className="space-y-3 pt-2">
            <div>
              <label className="block text-sm font-bold text-slate-900 mb-1.5">
                {isBn ? 'সেন্ড মানির TrxID নাম্বারটি লিখুন' : 'Enter Send Money TrxID'}{' '}
                <span className="text-[#C8102E]">{isBn ? '(প্রয়োজন)' : '(Required)'}</span>
              </label>
              <input
                type="text"
                disabled={!topupEnabled || !currentMerchant || revealingNumber}
                value={topupTrxId}
                onChange={(e) => {
                  setTopupTrxId(e.target.value);
                  if (cashierValidationError) setCashierValidationError('');
                }}
                placeholder={isBn ? 'TrxID অবশ্যই পূরণ করতে হবে!' : 'TrxID is required!'}
                className="w-full px-4 py-3 rounded-xl border-2 border-[#C8102E] font-mono-num text-sm focus:outline-none disabled:bg-slate-100"
              />
            </div>

            <div>
              <label className="block text-sm font-bold text-slate-900 mb-1.5">
                {isBn ? 'পেমেন্ট স্ক্রিনশট' : 'Payment Screenshot'}{' '}
                <span className="text-[#C8102E]">{isBn ? '(বাধ্যতামূলক)' : '(Required)'}</span>
              </label>
              <input
                ref={screenshotInputRef}
                type="file"
                accept="image/*"
                disabled={!topupEnabled || !currentMerchant || revealingNumber}
                onChange={handlePaymentScreenshotChange}
                className="hidden"
              />

              {paymentScreenshotPreview ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 flex items-center gap-3">
                  <img
                    src={paymentScreenshotPreview}
                    alt={isBn ? 'পেমেন্ট স্ক্রিনশট প্রিভিউ' : 'Payment Screenshot Preview'}
                    className="w-16 h-16 rounded-lg object-cover border border-slate-200 shrink-0 bg-white"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-emerald-800">
                      {isBn ? 'স্ক্রিনশট নির্বাচিত হয়েছে' : 'Screenshot Selected'}
                    </p>
                    <p className="text-[11px] text-slate-600 truncate mt-0.5">
                      {paymentScreenshotName || 'payment_screenshot.jpg'}
                    </p>
                    <div className="flex items-center gap-3 mt-1.5">
                      <button
                        type="button"
                        disabled={busy || revealingNumber}
                        onClick={() => screenshotInputRef.current?.click()}
                        className="text-[11px] font-bold text-[#0F764A] hover:underline inline-flex items-center gap-1"
                      >
                        <Upload className="w-3 h-3" />
                        {isBn ? 'পরিবর্তন করুন' : 'Change'}
                      </button>
                      <button
                        type="button"
                        disabled={busy || revealingNumber}
                        onClick={clearPaymentScreenshot}
                        className="text-[11px] font-bold text-[#C8102E] hover:underline inline-flex items-center gap-1"
                      >
                        <X className="w-3 h-3" />
                        {isBn ? 'মুছুন' : 'Remove'}
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={!topupEnabled || !currentMerchant || revealingNumber}
                  onClick={() => screenshotInputRef.current?.click()}
                  className="w-full px-4 py-3.5 rounded-xl border-2 border-dashed border-slate-300 hover:border-[#C8102E] bg-[#F4F5F7] text-slate-700 flex items-center justify-center gap-2 text-xs font-bold transition-colors disabled:opacity-50"
                >
                  <ImagePlus className="w-4 h-4 text-[#C8102E]" />
                  <span>
                    {isBn
                      ? 'গ্যালারি থেকে বিকাশ/নগদ পেমেন্ট স্ক্রিনশট বেছে নিন'
                      : 'Choose bKash/Nagad Payment Screenshot from Gallery'}
                  </span>
                </button>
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

            <button
              type="submit"
              disabled={busy || revealingNumber || compressingScreenshot || !topupEnabled || !currentMerchant}
              className="w-full py-3.5 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-50 text-white font-bold text-sm inline-flex items-center justify-center gap-2"
            >
              {compressingScreenshot ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{isBn ? 'স্ক্রিনশট প্রস্তুত হচ্ছে...' : 'Preparing screenshot...'}</span>
                </>
              ) : busy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{isBn ? 'অপেক্ষা করুন...' : 'Please wait...'}</span>
                </>
              ) : isBn ? (
                'কনফার্ম করুন'
              ) : (
                'Confirm Payment'
              )}
            </button>
          </form>
        </div>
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
