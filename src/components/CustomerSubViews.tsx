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
} from 'lucide-react';
import { formatBdt, formatCountdown, formatDateTimeBn } from '../api.ts';
import {
  fetchRemoteApkStatus,
  getLocalInstalledApkInfo,
  RemoteApkStatus,
  triggerApkUpdateInstall,
} from '../lib/appUpdateChecker.ts';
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
        ফেরত
      </button>
      <h1 className="font-bold text-base truncate">{title}</h1>
      <div className="min-w-[48px] flex justify-end">{rightAction}</div>
    </div>
  );
}

/* ============================================================================
 * 1. APP DOWNLOAD & IN-PLACE UPDATE VIEW
 * ========================================================================== */
export function AppDownloadView({ onBack }: { onBack: () => void }) {
  const [apkStatus, setApkStatus] = useState<RemoteApkStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [startedMsg, setStartedMsg] = useState('');
  const localInfo = getLocalInstalledApkInfo();

  useEffect(() => {
    let active = true;
    fetchRemoteApkStatus()
      .then((res) => {
        if (active) setApkStatus(res);
      })
      .finally(() => {
        if (active) setLoadingStatus(false);
      });
    return () => {
      active = false;
    };
  }, []);

  function handleDownloadOrUpdate() {
    if (!apkStatus) return;
    const mode = triggerApkUpdateInstall(apkStatus);
    if (mode === 'native-installer') {
      setStartedMsg(
        'আপডেট ফাইল ডাউনলোড শুরু হয়েছে। ডাউনলোড শেষ হলেই পুরনো অ্যাপ ডিলিট না করে সরাসরি Install স্ক্রিন আসবে।'
      );
    } else {
      setStartedMsg(
        'fruvella-client.apk ডাউনলোড শুরু হয়েছে। ডাউনলোড শেষ হলে ফাইলে ট্যাপ করে Install / Update করুন।'
      );
    }
  }

  return (
    <div className="min-h-[82vh] bg-white flex flex-col">
      <div className="px-4 pt-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 text-sm font-semibold text-slate-700 hover:text-[#C8102E] min-h-[36px]"
        >
          <ChevronLeft className="w-4 h-4" />
          ফেরত
        </button>
      </div>
      <div className="flex-1 flex items-center justify-center p-6 sm:p-10">
        {loadingStatus ? (
          <div className="w-full max-w-sm rounded-3xl bg-[#F7FAF7] border border-slate-200 p-8 text-center space-y-3 shadow-sm">
            <Loader2 className="w-8 h-8 text-[#C8102E] animate-spin mx-auto" />
            <p className="text-xs font-semibold text-slate-600">সর্বশেষ অ্যাপ ভার্সন যাচাই করা হচ্ছে…</p>
          </div>
        ) : apkStatus?.available ? (
          <div className="w-full max-w-sm rounded-3xl bg-[#F7FAF7] border border-rose-200 p-7 text-center space-y-5 shadow-sm">
            <div className="w-16 h-16 rounded-2xl bg-[#C8102E] text-white mx-auto flex items-center justify-center shadow-sm">
              <Smartphone className="w-8 h-8" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-xl font-extrabold text-slate-900">FRUVELLA Android অ্যাপ</h2>
              <p className="text-xs font-bold text-emerald-700">
                ভার্সন {apkStatus.versionLabel || 'Latest'}
                {apkStatus.versionCode ? ` (Build ${apkStatus.versionCode})` : ''} ·{' '}
                {apkStatus.sizeBytes >= 1024 * 1024
                  ? `${(apkStatus.sizeBytes / (1024 * 1024)).toFixed(2)} MB`
                  : `${Math.round(apkStatus.sizeBytes / 1024)} KB`}
              </p>
              <p className="text-xs text-slate-600 leading-relaxed">
                নতুন ভার্সন ডাউনলোড করলে পুরনো অ্যাপ ডিলিট করার প্রয়োজন নেই — সরাসরি আপডেট হয়ে ইনস্টল হবে।
              </p>
              {localInfo.versionLabel && (
                <p className="text-[11px] font-semibold text-slate-500">
                  বর্তমান ইনস্টলকৃত ভার্সন: v{localInfo.versionLabel}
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
              {startedMsg ? <RefreshCw className="w-4 h-4" /> : <Download className="w-4 h-4" />}
              {localInfo.insideAndroidApp ? 'অ্যাপ আপডেট ও ইনস্টল করুন' : 'অফিশিয়াল APK ডাউনলোড করুন'}
            </button>

            <button
              type="button"
              onClick={onBack}
              className="w-full py-2.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs transition-all"
            >
              ওয়েবসাইটে ফিরে যান
            </button>
          </div>
        ) : (
          <div className="w-full max-w-sm rounded-3xl bg-[#F7FAF7] border border-slate-200 p-7 text-center space-y-5 shadow-sm">
            <div className="w-16 h-16 rounded-2xl bg-amber-100 text-amber-700 mx-auto flex items-center justify-center shadow-sm">
              <Smartphone className="w-8 h-8" />
            </div>
            <div className="space-y-2">
              <h2 className="text-xl font-extrabold text-slate-900">দুঃখিত</h2>
              <p className="text-sm font-bold text-amber-900">
                মোবাইল অ্যাপ ফাইলটি এখনো আপলোড হয়নি
              </p>
              <p className="text-xs text-slate-600 leading-relaxed">
                আপনি সরাসরি <span className="font-bold text-[#C8102E]">fruvella.xyz</span> ওয়েবসাইটের মাধ্যমেই একাউন্ট, পণ্য ক্রয়, ব্যালেন্স, রিচার্জ, উত্তোলন ও লাইভ গ্রাহক সেবাসহ সমস্ত কার্যক্রম নিরবচ্ছিন্নভাবে ব্যবহার করতে পারবেন।
              </p>
            </div>

            <button
              type="button"
              onClick={onBack}
              className="w-full py-3 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] text-white font-bold text-sm transition-all shadow-sm"
            >
              ওয়েবসাইটে ফিরে যান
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
      {showBackHeader && <SubPageHeader title="বন্ধুদের আমন্ত্রণ জানান" onBack={onBack} />}

      <div className="max-w-lg mx-auto px-4 pt-2 space-y-5">
        <div className="rounded-3xl bg-white border border-slate-200 p-6 sm:p-8 text-center space-y-5 shadow-sm">
          {!showBackHeader && (
            <h1 className="text-xl font-bold text-slate-900">বন্ধুদের আমন্ত্রণ জানান</h1>
          )}

          {/* Crimson Framed QR Code matching screenshot */}
          <div className="inline-block p-4 rounded-2xl bg-[#C8102E] shadow-sm">
            <div className="bg-white p-2.5 rounded-xl">
              <QRCodeSVG value={inviteLink} size={185} />
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-semibold text-slate-500">আমন্ত্রণ কোড</p>
            <div className="flex items-center justify-between bg-[#0A0A0C] text-white rounded-full pl-5 pr-1.5 py-1.5">
              <span className="font-mono-num font-bold tracking-widest text-base">
                {user.referral_code}
              </span>
              <button
                type="button"
                onClick={() => onCopy(user.referral_code)}
                className="px-5 py-2 rounded-full bg-[#C8102E] hover:bg-[#A50D26] text-white text-xs font-bold min-h-[38px]"
              >
                {copiedText === user.referral_code ? 'কপি হয়েছে' : 'অনুলিপি'}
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
            আমন্ত্রণ লিংক কপি করুন
          </button>
        </div>

        {/* Multi-Tier B / C / D Bonus Summary */}
        <div className="grid grid-cols-3 gap-2.5">
          <div className="rounded-2xl bg-white border border-rose-200 p-3 text-center shadow-sm">
            <p className="text-[11px] font-bold text-slate-600">লেভেল B</p>
            <p className="text-lg font-extrabold font-mono-num text-[#C8102E]">
              {fixB !== null ? formatBdt(fixB) : `${pctB}%`}
            </p>
            <p className="text-[11px] text-slate-500 font-mono-num">{listB.length} জন</p>
          </div>
          <div className="rounded-2xl bg-white border border-amber-200 p-3 text-center shadow-sm">
            <p className="text-[11px] font-bold text-slate-600">লেভেল C</p>
            <p className="text-lg font-extrabold font-mono-num text-orange-600">
              {fixC !== null ? formatBdt(fixC) : `${pctC}%`}
            </p>
            <p className="text-[11px] text-slate-500 font-mono-num">{listC.length} জন</p>
          </div>
          <div className="rounded-2xl bg-white border border-emerald-200 p-3 text-center shadow-sm">
            <p className="text-[11px] font-bold text-slate-600">লেভেল D</p>
            <p className="text-lg font-extrabold font-mono-num text-emerald-700">
              {fixD !== null ? formatBdt(fixD) : `${pctD}%`}
            </p>
            <p className="text-[11px] text-slate-500 font-mono-num">{listD.length} জন</p>
          </div>
        </div>

        {/* Team stats & invited members list */}
        <div className="rounded-3xl bg-white border border-slate-200 p-5 space-y-4 shadow-sm">
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-2xl bg-[#C8102E] text-white p-4">
              <p className="text-xs text-rose-100">মোট দলীয় সদস্য</p>
              <p className="text-xl font-bold font-mono-num mt-1">{totalTeamMembers} জন</p>
            </div>
            <div className="rounded-2xl bg-[#0A0A0C] text-white p-4">
              <p className="text-xs text-slate-300">দলের আয় (আমন্ত্রণ বোনাস)</p>
              <p className="text-xl font-bold font-mono-num mt-1">
                {formatBdt(user.referral_bonus_total)}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ['B', `লেভেল B (${listB.length})`],
                ['C', `লেভেল C (${listC.length})`],
                ['D', `লেভেল D (${listD.length})`],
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
              লেভেল {tierTab} সদস্য তালিকা ({tierTab === 'B' ? pctB : tierTab === 'C' ? pctC : pctD}%)
            </h2>
            {activeTierList.length === 0 ? (
              <p className="text-xs text-slate-500 py-5 text-center">
                লেভেল {tierTab}-তে এখনো কোনো সদস্য নেই।
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {activeTierList.map((r: any) => (
                  <div key={r.id} className="py-2.5 flex items-center justify-between text-sm">
                    <div>
                      <p className="font-semibold text-slate-900">{r.name}</p>
                      <p className="text-xs text-slate-500 font-mono-num">
                        {r.member_code} · {formatDateTimeBn(r.created_at)}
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
  const [selectedArticle, setSelectedArticle] = useState<{
    title: string;
    date: string;
    body: string;
    img: string;
  } | null>(null);

  const staticNews = [
    {
      title: 'FRUVELLA প্রিমিয়াম ফল বাজার: বাংলাদেশে ডিজিটাল বাণিজ্যের নতুন দিগন্ত',
      date: '১০/১২/২০২৬ ০৭:১০',
      body:
        announcement ||
        'FRUVELLA (ফ্রুভেলা) বিশ্বমানের তাজা ও প্রিমিয়াম বিদেশি ফল সংগ্রহ ও সরাসরি সদস্যদের অংশীদারিত্বের মাধ্যমে একটি স্বচ্ছ ও দীর্ঘমেয়াদি প্ল্যাটফর্ম পরিচালনা করছে। প্রতিদিন ২৪ ঘণ্টার নির্ধারিত নিয়মে সদস্যরা নিরাপদে তাদের হিসাব ও আয় পরিচালনা করতে পারেন।',
      img: '/src/assets/images/fruit_miyazaki_mango_1796899497250.jpg',
    },
    {
      title: 'কেন FRUVELLA-কে বেছে নেবেন?',
      date: '০৮/১২/২০২৬ ১০:০০',
      body:
        'প্রতিটি সদস্যের স্থায়ী আইডি, ব্যালেন্স ও পণ্যের তথ্য নিরাপদ সার্ভারে সংরক্ষিত থাকে। ২৪ থেকে ৪৮ ঘণ্টার মধ্যে দ্রুত উইথড্র নিষ্পত্তি, স্বচ্ছ ৯% হ্যান্ডলিং ফি, সাপ্তাহিক বেতন বোনাস ও সরাসরি লাইভ চ্যাট সহায়তার মাধ্যমে FRUVELLA সর্বোচ্চ আস্থা নিশ্চিত করে।',
      img: '/src/assets/images/fruit_shine_muscat_1796899497916.jpg',
    },
    {
      title: 'FRUVELLA বাংলাদেশ ব্যবসায়িক পরিকল্পনা ও সাপ্তাহিক বেতন কার্যক্রম',
      date: '০৫/১২/২০২৬ ১৩:৩৫',
      body:
        'প্রতি সপ্তাহে সোমবার 00:00 থেকে রবিবার 23:59 পর্যন্ত ৩, ৫, ১০, ১৬ এবং ২৫ জন বৈধ সদস্য আমন্ত্রণ জানালে সদস্যরা সরাসরি ৳২৮০ থেকে ৳২,৫০০ পর্যন্ত সাপ্তাহিক বেতন বোনাস সংগ্রহ করতে পারবেন।',
      img: '/src/assets/images/fruit_yubari_melon_1797237943008.jpg',
    },
    {
      title: 'FRUVELLA সম্পর্কে — নিরাপদ সদস্য ও প্রিমিয়াম ফল প্ল্যাটফর্ম',
      date: '০১/১২/২০২৬ ০৭:২৫',
      body:
        'FRUVELLA-তে একজন সদস্যের কেবল একটিই স্থায়ী অ্যাকাউন্ট থাকে। প্রতিটি ফলের প্যাকেজের মেয়াদ, দৈনিক প্রাপ্তি, মোট প্রাপ্তি ও বোনাস অ্যাডমিন প্যানেল থেকে স্বচ্ছভাবে নির্ধারিত হয়।',
      img: '/src/assets/images/fruit_white_strawberry_1796899499116.jpg',
    },
  ];

  const liveNoticeCards = notifications.slice(0, 4).map((n) => ({
    title: n.title_bn,
    date: formatDateTimeBn(n.created_at),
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
          alt="FRUVELLA সংবাদ"
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent flex flex-col justify-end p-5">
          <span className="text-[11px] font-bold text-amber-300 inline-flex items-center gap-1">
            <Newspaper className="w-3.5 h-3.5" /> অফিসিয়াল সংবাদ ও বিজ্ঞপ্তি
          </span>
          <h2 className="text-white font-bold text-lg sm:text-xl mt-0.5">
            FRUVELLA (ফ্রুভেলা) বাংলাদেশ প্ল্যাটফর্ম আপডেট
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
                বন্ধ করুন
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
  busy: boolean;
  feedback?: { type: 'ok' | 'err'; text: string } | null;
  onClaimOrder: (orderId: number | string) => void;
  onGoToProducts: () => void;
  onBack: () => void;
}) {
  const [filter, setFilter] = useState<'active' | 'expired'>('active');

  const filtered = orders.filter((o) =>
    filter === 'active'
      ? ['pending', 'waiting_24h', 'claim_window_open', 'claim_pending_payout'].includes(o.status)
      : ['completed', 'missed_window', 'cancelled', 'refunded'].includes(o.status)
  );

  return (
    <div className="min-h-[82vh] bg-[#F4F5F7]">
      <SubPageHeader title="আমার পণ্য" onBack={onBack} crimson />

      {/* Crimson Stats Banner matching screenshot */}
      <div className="bg-[#C8102E] text-white px-5 pb-5 pt-2 space-y-2">
        <div className="flex justify-between items-center text-sm">
          <span className="text-rose-100">আজকের আয়</span>
          <span className="font-bold font-mono-num text-lg">{formatBdt(todayReceived)}</span>
        </div>
        <div className="flex justify-between items-center text-sm">
          <span className="text-rose-100">মোট রাজস্ব</span>
          <span className="font-bold font-mono-num text-lg">{formatBdt(receivedAmount)}</span>
        </div>
      </div>

      <div className="w-full px-4 py-4 space-y-4">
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
            <span>{feedback.text}</span>
          </div>
        )}
        {/* Two Pill Filter Tabs matching screenshot */}
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setFilter('active')}
            className={`py-2.5 px-3 rounded-full text-xs sm:text-sm font-bold transition-colors ${
              filter === 'active'
                ? 'bg-[#C8102E] text-white shadow-sm'
                : 'bg-slate-200 text-slate-600'
            }`}
          >
            মেয়াদোত্তীর্ণ নয় এমন পণ্য
          </button>
          <button
            type="button"
            onClick={() => setFilter('expired')}
            className={`py-2.5 px-3 rounded-full text-xs sm:text-sm font-bold transition-colors ${
              filter === 'expired'
                ? 'bg-[#C8102E] text-white shadow-sm'
                : 'bg-slate-200 text-slate-600'
            }`}
          >
            মেয়াদোত্তীর্ণ পণ্য
          </button>
        </div>

        {filtered.length === 0 ? (
          <div className="rounded-2xl bg-white border border-slate-200 p-8 text-center space-y-3">
            <p className="text-sm text-slate-600">এই বিভাগে এখনো কোনো পণ্য নেই।</p>
            <button
              type="button"
              onClick={onGoToProducts}
              className="px-6 py-2.5 rounded-full bg-[#C8102E] text-white text-sm font-bold"
            >
              পণ্য কিনুন
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            {filtered.map((ord) => {
              const prod = products.find((pr) => pr.id === ord.product_id);
              const firstLeft = formatCountdown(ord.first_24h_ends_at, nowMs);
              const totalDays = ord.total_days || 1;
              const claimedDays = ord.days_claimed || 0;
              const earnedSoFar = Math.round(claimedDays * ord.daily_payout_amount * 100) / 100;
              const totalExpected = Math.round(totalDays * ord.daily_payout_amount * 100) / 100;

              return (
                <div
                  key={ord.id}
                  className="bg-slate-200/70 rounded-2xl p-4 space-y-3 border border-slate-200"
                >
                  <div className="flex items-start gap-3.5">
                    <div className="relative shrink-0">
                      <FruitVisual
                        imageKey={prod?.image_key || 'miyazaki_mango'}
                        customImageUrl={prod?.custom_image_url}
                        nameBn={ord.product_name_bn}
                        className="w-24 h-24 rounded-2xl"
                      />
                      <span className="absolute bottom-1 left-1 right-1 text-center bg-black/70 text-white text-[10px] font-bold rounded-lg px-1 py-0.5 truncate">
                        {ord.product_name_bn}
                      </span>
                    </div>

                    <div className="flex-1 min-w-0 space-y-1.5 text-xs sm:text-sm">
                      <div className="flex justify-between">
                        <span className="text-slate-600">দাম</span>
                        <span className="font-bold font-mono-num text-slate-900">
                          {formatBdt(ord.total_amount)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">প্রতি ২৪ ঘণ্টা</span>
                        <span className="font-bold font-mono-num text-slate-900">
                          {formatBdt(ord.daily_payout_amount)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">মেয়াদ</span>
                        <span className="font-bold font-mono-num text-slate-900">
                          {claimedDays}/{totalDays} দিন
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">মোট রাজস্ব</span>
                        <span className="font-bold font-mono-num text-slate-900">
                          {formatBdt(totalExpected)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">প্রাপ্ত আয়</span>
                        <span className="font-bold font-mono-num text-[#C8102E]">
                          {formatBdt(earnedSoFar)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {(() => {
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
                          className="w-full py-3 rounded-full bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white font-bold text-sm transition-colors inline-flex items-center justify-center gap-1.5"
                        >
                          {busy ? (
                            <>
                              <Loader2 className="w-4 h-4 animate-spin" />
                              <span>অপেক্ষা করুন...</span>
                            </>
                          ) : (
                            <span>গ্রহণ করুন ({formatBdt(ord.daily_payout_amount)})</span>
                          )}
                        </button>
                      );
                    }
                    if (ord.status === 'waiting_24h') {
                      return (
                        <button
                          type="button"
                          disabled
                          className="w-full py-3 rounded-full bg-slate-500/70 text-white font-bold text-sm font-mono-num"
                        >
                          {firstLeft}
                        </button>
                      );
                    }
                    return null;
                  })()}

                  {ord.status === 'completed' && (
                    <div className="text-center text-xs font-bold text-emerald-700 py-1">
                      ✓ সম্পন্ন ({formatDateTimeBn(ord.claimed_at)})
                    </div>
                  )}

                  {ord.status === 'refunded' && (
                    <div className="text-center text-xs font-bold text-slate-600 py-1">
                      ফেরত / সমন্বিত
                    </div>
                  )}
                </div>
              );
            })}
            <p className="text-center text-xs text-slate-500 pt-2">এইটুকুই।</p>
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
          title="টপ-আপের বিবরণ"
          onBack={() => setSelectedTopupDetail(null)}
        />
        <div className="max-w-lg mx-auto p-4">
          <div className="rounded-2xl bg-[#F4F5F7] p-5 space-y-4 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-500">অনুরোধ নম্বর</span>
              <span className="font-mono-num font-bold text-slate-900">
                {selectedTopupDetail.request_number}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">টাকার পরিমাণ</span>
              <span className="font-mono-num font-bold text-slate-900">
                {formatBdt(selectedTopupDetail.amount)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">অর্থপ্রদানের পদ্ধতি</span>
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
              <span className="text-slate-500">জমা দেওয়ার সময়</span>
              <span className="text-xs text-slate-800">
                {formatDateTimeBn(selectedTopupDetail.created_at)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">অবস্থা</span>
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
                  ? 'অনুমোদিত'
                  : selectedTopupDetail.status === 'rejected'
                  ? 'বাতিল হয়েছে'
                  : 'বকেয়া পেমেন্ট / যাচাই চলছে'}
              </span>
            </div>
            {selectedTopupDetail.status === 'rejected' && selectedTopupDetail.admin_note && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-semibold">
                বাতিলের কারণ: {selectedTopupDetail.admin_note}
              </div>
            )}
            {selectedTopupDetail.screenshot_url && (
              <div className="pt-2 border-t border-slate-200 space-y-2">
                <p className="text-xs font-bold text-slate-600">জমা দেওয়া পেমেন্ট স্ক্রিনশট</p>
                <img
                  src={selectedTopupDetail.screenshot_url}
                  alt="পেমেন্ট স্ক্রিনশট"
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
        <SubPageHeader title="রিচার্জের ইতিহাস" onBack={() => setSubView('topup')} />
        <div className="max-w-lg mx-auto px-4 divide-y divide-slate-200">
          {topups.length === 0 ? (
            <p className="text-sm text-slate-500 py-10 text-center">কোনো রিচার্জ রেকর্ড নেই।</p>
          ) : (
            topups.map((t) => (
              <div key={t.id} className="py-3.5 flex items-center justify-between gap-3">
                <div>
                  <p className="font-mono-num text-sm font-semibold text-slate-900">
                    {t.request_number}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">{formatDateTimeBn(t.created_at)}</p>
                  {t.status === 'rejected' && t.admin_note && (
                    <p className="text-xs text-red-600 font-semibold mt-0.5">
                      কারণ: {t.admin_note}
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
                    চেক
                  </button>
                </div>
              </div>
            ))
          )}
          {topups.length > 0 && (
            <p className="text-center text-xs text-slate-400 py-5">এইটুকুই।</p>
          )}
        </div>
      </div>
    );
  }

  if (subView === 'pending' && activePendingTopup) {
    return (
      <div className="min-h-[82vh] bg-[#F7FAF7]">
        <SubPageHeader title="যাচাই করা হচ্ছে" onBack={onBackToAccount} />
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
              <span>{feedback.text}</span>
            </div>
          )}
          <div className="rounded-3xl bg-white border border-slate-200 p-6 space-y-5 text-center shadow-sm">
            <div className="w-12 h-12 rounded-full bg-amber-100 text-orange-600 mx-auto flex items-center justify-center">
              <Clock className="w-6 h-6" />
            </div>
            <div>
              <h2 className="text-xl font-bold text-slate-900">যাচাই করা হচ্ছে</h2>
              <p className="text-xs text-slate-600 mt-1">
                ট্রানজ্যাকশন আইডি সফলভাবে জমা হয়েছে। যাচাই সম্পন্ন হলেই ব্যালেন্স যুক্ত হবে।
              </p>
            </div>

            <div className="rounded-2xl bg-slate-50 border border-slate-200 p-4 space-y-2.5 text-sm">
              <div className="flex justify-between">
                <span className="text-slate-500">অনুরোধ আইডি</span>
                <span className="font-mono-num font-bold">{activePendingTopup.request_number}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">পরিমাণ</span>
                <span className="font-mono-num font-bold text-emerald-700">
                  BDT {activePendingTopup.amount}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">পেমেন্ট চ্যানেল</span>
                <span className="font-bold uppercase text-pink-600">
                  {activePendingTopup.channel}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">ওয়ালেট নম্বর</span>
                <span className="font-mono-num">{activePendingTopup.wallet_number}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">জমা দেওয়া TrxID</span>
                <span className="font-mono-num font-bold">{activePendingTopup.trx_id}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">স্থিতি</span>
                <span className="font-bold text-orange-600">যাচাই করা হচ্ছে</span>
              </div>
              {activePendingTopup.screenshot_url && (
                <div className="pt-2 border-t border-slate-200 text-left space-y-1.5">
                  <span className="text-xs font-bold text-slate-500 block">জমা দেওয়া পেমেন্ট স্ক্রিনশট</span>
                  <img
                    src={activePendingTopup.screenshot_url}
                    alt="পেমেন্ট স্ক্রিনশট"
                    className="w-full max-h-48 object-contain rounded-xl border border-slate-200 bg-white"
                  />
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs text-amber-950 text-left">
              অনুগ্রহ করে বারবার টাকা পাঠাবেন না বা বারবার জমা দেবেন না। অ্যাডমিন যাচাই করলে
              স্বয়ংক্রিয়ভাবে ব্যালেন্স আপডেট হবে।
            </div>

            <div className="space-y-2">
              <div className="flex gap-2">
                <input
                  type="text"
                  value={editTrxInput}
                  onChange={(e) => setEditTrxInput(e.target.value)}
                  placeholder="নতুন TrxID"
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
                      <span>অপেক্ষা করুন...</span>
                    </>
                  ) : (
                    <>
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>সংশোধন করুন</span>
                    </>
                  )}
                </button>
              </div>
              <button
                type="button"
                onClick={onBackToHome}
                className="w-full py-3.5 rounded-full bg-[#C8102E] text-white font-bold text-sm"
              >
                হোমে ফিরে যান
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
          <p className="mt-4 text-base font-bold text-slate-900">লোড হচ্ছে...</p>
        </div>
      );
    }

    const isBkash = topupChannel === 'bkash';
    return (
      <div className="min-h-[82vh] bg-white">
        <SubPageHeader title="পেমেন্ট কনফার্ম করুন" onBack={() => setSubView('topup')} />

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
              স্ট্যাটাস রিফ্রেশ করুন
            </button>
          </div>

          <div className="bg-[#0F764A] text-white rounded-2xl p-4 flex items-center justify-between">
            <div>
              <p className="text-xl font-extrabold font-mono-num">BDT {topupAmount}</p>
              <p className="text-xs text-emerald-100 mt-0.5">কম বা বেশি টাকা পাঠান করবেন না</p>
            </div>
            <span className="px-2.5 py-1 rounded bg-white text-[#0F764A] font-extrabold text-xs">
              PAY SERVICE
            </span>
          </div>

          <p className="text-xs font-bold text-[#C8102E]">
            আপনি যদি টাকার পরিমাণ পরিবর্তন করেন (BDT {topupAmount}), আপনি ক্রেডিট পেতে সক্ষম হবেন না।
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
              এই {topupChannel.toUpperCase()} নাম্বারে শুধুমাত্র{' '}
              <span className="text-[#C8102E] font-bold">সেন্ড মানি</span> গ্রহণ করা হয়
            </p>
            {revealingNumber ? (
              <div className="rounded-xl bg-[#F4F5F7] px-4 py-3.5 flex items-center justify-center gap-2.5 border border-slate-200 text-xs font-bold text-slate-700">
                <Loader2 className="w-4 h-4 animate-spin text-[#C8102E]" />
                <span>পেমেন্ট নম্বর লোড হচ্ছে, অনুগ্রহ করে অপেক্ষা করুন...</span>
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
                  কপি
                </button>
              </div>
            ) : (
              <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs font-bold text-red-700">
                এই {topupChannel.toUpperCase()} চ্যানেল বা নম্বরটি অ্যাডমিন কর্তৃক সাময়িকভাবে বন্ধ রয়েছে।
              </div>
            )}
          </div>

          <form onSubmit={handleCashierConfirmSubmit} noValidate className="space-y-3 pt-2">
            <div>
              <label className="block text-sm font-bold text-slate-900 mb-1.5">
                সেন্ড মানির TrxID নাম্বারটি লিখুন <span className="text-[#C8102E]">(প্রয়োজন)</span>
              </label>
              <input
                type="text"
                disabled={!topupEnabled || !currentMerchant || revealingNumber}
                value={topupTrxId}
                onChange={(e) => {
                  setTopupTrxId(e.target.value);
                  if (cashierValidationError) setCashierValidationError('');
                }}
                placeholder="TrxID অবশ্যই পূরণ করতে হবে!"
                className="w-full px-4 py-3 rounded-xl border-2 border-[#C8102E] font-mono-num text-sm focus:outline-none disabled:bg-slate-100"
              />
            </div>

            <div>
              <label className="block text-sm font-bold text-slate-900 mb-1.5">
                পেমেন্ট স্ক্রিনশট <span className="text-[#C8102E]">(বাধ্যতামূলক)</span>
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
                    alt="পেমেন্ট স্ক্রিনশট প্রিভিউ"
                    className="w-16 h-16 rounded-lg object-cover border border-slate-200 shrink-0 bg-white"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold text-emerald-800">স্ক্রিনশট নির্বাচিত হয়েছে</p>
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
                        পরিবর্তন করুন
                      </button>
                      <button
                        type="button"
                        disabled={busy || revealingNumber}
                        onClick={clearPaymentScreenshot}
                        className="text-[11px] font-bold text-[#C8102E] hover:underline inline-flex items-center gap-1"
                      >
                        <X className="w-3 h-3" />
                        মুছুন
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
                  <span>গ্যালারি থেকে বিকাশ/নগদ পেমেন্ট স্ক্রিনশট বেছে নিন</span>
                </button>
              )}
            </div>

            {cashierValidationError && (
              <div
                role="alert"
                className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-bold text-[#C8102E] flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{cashierValidationError}</span>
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
                <span>{feedback.text}</span>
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
                  <span>স্ক্রিনশট প্রস্তুত হচ্ছে...</span>
                </>
              ) : busy ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>অপেক্ষা করুন...</span>
                </>
              ) : (
                'কনফার্ম করুন'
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
        title="টপ আপ"
        onBack={onBackToAccount}
        rightAction={
          <button
            type="button"
            onClick={() => setSubView('history')}
            className="text-sm font-semibold text-slate-700 hover:text-[#C8102E]"
          >
            রেকর্ড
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
          <p className="text-xs text-slate-700">Fast, secure, and convenient mobile payments</p>
        </div>

        <div className="rounded-2xl bg-white p-5 space-y-4 shadow-sm border border-slate-200/80">
          <div>
            <label className="block text-sm font-bold text-slate-900 mb-2">ক্রেডিট সীমা</label>
            <div className="flex items-center border border-slate-300 rounded-xl px-4 py-2.5 bg-white">
              <input
                type="number"
                required
                min={Number(settings.min_topup || 200)}
                value={topupAmount}
                onChange={(e) => setTopupAmount(e.target.value)}
                placeholder="অনুগ্রহ করে টাকার পরিমাণ লিখুন।"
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
              অ্যাডমিনের নির্দেশনায় টপ-আপ সুবিধা সাময়িকভাবে বন্ধ রয়েছে।
            </div>
          )}

          <div className="space-y-2.5">
            <label className="block text-sm font-bold text-slate-900">অর্থপ্রদানের চ্যানেল (bKash / Nagad)</label>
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
                        সাময়িক বন্ধ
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
              সর্বনিম্ন রিচার্জের পরিমাণ ৳{Number(settings.min_topup || 200)}।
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
            জমা দিন
          </button>
        </div>

        {/* Important Recharge Reminder matching screenshot 09-07-09 (FRUVELLA branded) */}
        <div className="rounded-2xl bg-gradient-to-b from-[#FDF5E6] to-[#F9E4DF] border border-rose-200 p-5 space-y-3 text-center">
          <span className="inline-block px-4 py-1 rounded-full bg-[#C8102E] text-white font-bold text-xs">
            FRUVELLA
          </span>
          <h3 className="font-extrabold text-base text-[#991B1B]">
            রিচার্জ সংক্রান্ত গুরুত্বপূর্ণ স্মরণিকা
          </h3>
          <p className="text-xs text-slate-600">— প্রতিটি রিচার্জের আগে দয়া করে পড়ুন —</p>
          <div className="bg-white/95 rounded-2xl p-4 text-left text-xs text-slate-700 space-y-2 leading-relaxed border border-rose-100">
            <p className="font-bold text-[#991B1B]">
              পুরনো রিচার্জ অ্যাকাউন্ট সংরক্ষণ বা পুনঃব্যবহার করবেন না।
            </p>
            <p>
              প্রতিটি রিচার্জের জন্য সর্বদা নির্ধারিত রিচার্জ চ্যানেলের মাধ্যমে সর্বশেষ অ্যাকাউন্ট তথ্য সংগ্রহ
              করুন। সিস্টেম নিয়মিত সক্রিয় নম্বর স্বয়ংক্রিয়ভাবে পরিবর্তন করে।
            </p>
            <p>
              পুরনো অ্যাকাউন্ট ব্যবহার করলে রিচার্জ ব্যর্থ হতে পারে বা অর্থ ট্রেস করা কঠিন হতে পারে।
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
  const [selectedDetail, setSelectedDetail] = useState<WithdrawRequest | null>(null);
  const [purchaseBlockMsg, setPurchaseBlockMsg] = useState<string>('');

  if (selectedDetail) {
    return (
      <div className="min-h-[82vh] bg-white">
        <SubPageHeader title="প্রত্যাহারের বিবরণ" onBack={() => setSelectedDetail(null)} />
        <div className="max-w-lg mx-auto p-4">
          <div className="rounded-2xl bg-[#F4F5F7] p-5 space-y-3.5 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-500">অনুরোধ নম্বর</span>
              <span className="font-mono-num font-semibold text-slate-900">
                {selectedDetail.request_number}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">টাকার পরিমাণ</span>
              <span className="font-mono-num font-bold text-slate-900">
                {formatBdt(selectedDetail.amount)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">হ্যান্ডলিং ফি ({feePercent}%)</span>
              <span className="font-mono-num text-slate-900">
                {formatBdt(selectedDetail.fee_amount)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">প্রাপ্ত প্রকৃত পরিমাণ</span>
              <span className="font-mono-num font-bold text-slate-900">
                {formatBdt(selectedDetail.net_amount)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">উইথড্র সময়</span>
              <span className="text-xs font-semibold text-slate-800">{withdrawTimeLabel}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">সময়</span>
              <span className="text-xs text-slate-800">
                {formatDateTimeBn(selectedDetail.created_at)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">পেমেন্ট মাধ্যম</span>
              <span className="uppercase font-semibold text-slate-900">
                {selectedDetail.method}
              </span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-slate-500">অ্যাকাউন্ট</span>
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
              <span className="text-slate-500">নাম</span>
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
              <span className="text-slate-500">অবস্থা</span>
              <span className="font-bold text-slate-900">
                {selectedDetail.status === 'approved'
                  ? 'অনুমোদিত'
                  : selectedDetail.status === 'rejected'
                  ? 'অনুমোদিত নয়'
                  : 'যাচাই চলছে'}
              </span>
            </div>
            {selectedDetail.status === 'rejected' && selectedDetail.admin_note && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-semibold">
                বাতিলের কারণ: {selectedDetail.admin_note}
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
        <SubPageHeader title="প্রত্যাহার রেকর্ড" onBack={() => setSubView('withdraw')} />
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
                <span>{feedback.text}</span>
              </div>
            </div>
          )}
          {withdrawals.length === 0 ? (
            <p className="text-sm text-slate-500 py-10 text-center">কোনো প্রত্যাহার রেকর্ড নেই।</p>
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
                  <p className="text-xs text-slate-500 mt-0.5">{formatDateTimeBn(w.created_at)}</p>
                  {w.status === 'rejected' && w.admin_note && (
                    <p className="text-xs text-red-600 font-semibold mt-0.5">
                      কারণ: {w.admin_note}
                    </p>
                  )}
                </div>
                <div className="text-right space-y-1">
                  <p className="font-mono-num font-bold text-slate-900">{w.amount}</p>
                  <span className="inline-block px-3 py-1 rounded bg-[#C8102E] text-white text-xs font-bold">
                    {w.status === 'approved'
                      ? 'অনুমোদিত'
                      : w.status === 'rejected'
                      ? 'অনুমোদিত নয়'
                      : 'অপেক্ষমাণ'}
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
        title="প্রত্যাহার"
        onBack={onBackToAccount}
        rightAction={
          <button
            type="button"
            onClick={() => setSubView('history')}
            className="text-sm font-semibold text-slate-700 hover:text-[#C8102E]"
          >
            রেকর্ড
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
            সময়সীমা: {withdrawTimeLabel} · উইথড্র ফি: {feePercent}%
          </p>
        </div>

        {/* Linked Payment Account Box (bKash & Nagad Only) */}
        <div className="rounded-2xl bg-[#F4F5F7] p-4 space-y-2.5 text-sm">
          <div className="flex justify-between items-center">
            <span className="text-slate-500">পেমেন্ট অ্যাকাউন্ট</span>
            <button
              type="button"
              onClick={onGoToLinkPayment}
              className="font-bold text-slate-900 hover:text-[#C8102E] text-xs sm:text-sm"
            >
              পেমেন্ট অ্যাকাউন্ট পরিবর্তন করুন
            </button>
          </div>
          {primaryPayAccount ? (
            <>
              <div className="flex justify-between">
                <span className="text-slate-500">পেমেন্ট মাধ্যম</span>
                <span className="font-semibold uppercase">{primaryPayAccount.method}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">নাম</span>
                <span className="font-semibold">{primaryPayAccount.account_holder}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">অ্যাকাউন্ট</span>
                <span className="font-mono-num font-semibold">{primaryPayAccount.account_number}</span>
              </div>
            </>
          ) : (
            <p className="text-xs text-[#C8102E] font-semibold">
              প্রত্যাহারের জন্য প্রথমে আপনার বিকাশ বা নগদ অ্যাকাউন্ট যুক্ত করুন।
            </p>
          )}
          <div className="flex justify-between items-center pt-1">
            <span className="font-bold text-slate-900">ভারসাম্য</span>
            <div className="flex items-center gap-2">
              <span className="font-mono-num font-bold text-slate-900">
                {formatBdt(user.wallet_balance)}
              </span>
              <button
                type="button"
                onClick={() => setWithdrawAmount(String(user.wallet_balance))}
                className="px-2.5 py-0.5 rounded bg-[#C8102E] text-white text-xs font-bold"
              >
                সব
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
              <span>উইথড্র ফি: {feePercent}%</span>
              <span>সময়: {withdrawTimeLabel}</span>
            </div>
            <div className="mt-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800">
              যতবার খুশি ততবার উত্তোলন দিতে পারবেন
            </div>
            {Number(withdrawAmount) > 0 && (
              <p className="text-xs font-mono-num text-[#C8102E] font-bold mt-1">
                প্রাপ্ত প্রকৃত পরিমাণ:{' '}
                {formatBdt(Math.round(Number(withdrawAmount) * (1 - feePercent / 100) * 100) / 100)}
              </p>
            )}
          </div>

          {(purchaseBlockMsg || ordersCount === 0) && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-300 text-xs font-bold text-amber-900 leading-relaxed">
              এই টাকা উঠাতে হলে আপনাকে আগে পণ্য কিনতে হবে। তারপর থেকে আপনার জন্য উত্তোলন সবসময়ের জন্য চালু হয়ে যাবে। ধন্যবাদ
            </div>
          )}

          {!withdrawEnabled && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-bold text-red-700">
              অ্যাডমিনের নির্দেশনায় প্রত্যাহার (Withdraw) সুবিধা সাময়িকভাবে বন্ধ রয়েছে।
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
              <span>{feedback.text}</span>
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
                <span>অপেক্ষা করুন...</span>
              </>
            ) : (
              'জমা দিন'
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
        text: 'পরিচয় যাচাইয়ের জন্য আপনার নিবন্ধিত নাম্বার, FRV আইডি অথবা পুরো নাম লিখুন।',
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
      <SubPageHeader title="পেমেন্ট অ্যাকাউন্ট লিঙ্ক করুন" onBack={onBack} />
      <div className="max-w-lg mx-auto p-4">
        <div className="rounded-2xl bg-white p-5 space-y-4 shadow-sm border border-slate-200/80">
          {pendingRequests.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 font-semibold">
              অপেক্ষমাণ অনুরোধ: {pendingRequests.length}টি
            </div>
          )}

          <form onSubmit={onSubmit} noValidate className="space-y-4">
            <div>
              <label className="block text-sm font-semibold text-slate-800 mb-1.5">নাম</label>
              <input
                type="text"
                required
                value={payHolder}
                onChange={(e) => setPayHolder(e.target.value)}
                placeholder="আপনার পুরো নাম"
                className="w-full px-4 py-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:border-[#C8102E]"
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-slate-800 mb-1.5">
                পেমেন্ট মাধ্যম (শুধু bKash ও Nagad)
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
                মোবাইল ওয়ালেট নম্বর ({payMethod === 'bkash' ? 'bKash' : 'Nagad'})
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
                <label className="text-sm font-semibold text-slate-800">এককালীন OTP কোড *</label>
                <button
                  type="button"
                  onClick={() => setShowOtpHint((prev) => !prev)}
                  className="px-3.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 font-extrabold text-xs inline-flex items-center gap-1 shadow-xs"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  {showOtpHint ? 'OTP বক্স বন্ধ' : 'OTP নিন'}
                </button>
              </div>
              {showOtpHint && (
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-slate-900 space-y-2.5">
                  <p className="font-bold text-[#C8102E]">AI বা অ্যাডমিন থেকে একবারের ৬ সংখ্যার OTP নিন</p>
                  <p className="text-[11px] text-slate-700">
                    বিকাশ/নগদ প্রথমবার যোগ বা পরিবর্তন করতে OTP বাধ্যতামূলক। মেয়াদ ২ মিনিট · একবার ব্যবহারযোগ্য · ৩ বার ভুল দিলে ১০ মিনিট ব্লক।
                  </p>
                  {onRequestAiOtp && (
                    <div className="space-y-2 pt-1 border-t border-amber-200/80">
                      <input
                        type="text"
                        value={proofInput}
                        onChange={(e) => setProofInput(e.target.value)}
                        placeholder="আপনার নিবন্ধিত নাম্বার / FRV আইডি / পুরো নাম"
                        className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white text-xs focus:outline-none focus:border-[#C8102E]"
                      />
                      <button
                        type="button"
                        disabled={aiOtpBusy || busy}
                        onClick={handleAiIssueClick}
                        className="w-full py-2 px-3 rounded-lg bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-50 text-white text-xs font-bold"
                      >
                        {aiOtpBusy ? 'অপেক্ষা করুন...' : 'তথ্য যাচাই করে AI OTP নিন (২ মিনিট)'}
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
                      {aiOtpResult.text}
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
                      গ্রাহক সেবা (AI / অ্যাডমিন OTP)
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
                placeholder="৬ সংখ্যার OTP লিখুন (মেয়াদ ২ মিনিট)"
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
                {feedback.text}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-3.5 rounded-full bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white font-bold text-sm"
            >
              {busy ? 'অপেক্ষা করুন...' : 'জমা দিন'}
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
        text: 'পরিচয় যাচাইয়ের জন্য আপনার নিবন্ধিত নাম্বার, FRV আইডি অথবা পুরো নাম লিখুন।',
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
      <SubPageHeader title="পাসওয়ার্ড পরিবর্তন" onBack={onBack} />
      <div className="max-w-lg mx-auto p-4">
        <form
          onSubmit={onSubmit}
          noValidate
          className="rounded-2xl bg-white p-5 space-y-4 shadow-sm border border-slate-200/80"
        >
          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1.5">ফোন নম্বর</label>
            <input
              type="text"
              readOnly
              value={`+880 ${userPhone}`}
              className="w-full px-4 py-3 rounded-xl border border-slate-300 bg-slate-50 font-mono-num text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1.5">বর্তমান পাসওয়ার্ড</label>
            <input
              type="password"
              required
              value={curPass}
              onChange={(e) => setCurPass(e.target.value)}
              placeholder="বর্তমান পাসওয়ার্ড"
              className="w-full px-4 py-3 rounded-xl border border-slate-300 text-sm"
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-slate-800 mb-1.5">নতুন পাসওয়ার্ড</label>
            <input
              type="password"
              required
              minLength={6}
              value={newPass}
              onChange={(e) => setNewPass(e.target.value)}
              placeholder="নতুন পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)"
              className="w-full px-4 py-3 rounded-xl border border-slate-300 text-sm"
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-semibold text-slate-800">এককালীন OTP কোড *</label>
              <button
                type="button"
                onClick={() => setShowOtpHint((prev) => !prev)}
                className="px-3.5 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 font-extrabold text-xs inline-flex items-center gap-1 shadow-xs"
              >
                <KeyRound className="w-3.5 h-3.5" />
                {showOtpHint ? 'OTP বক্স বন্ধ' : 'OTP নিন'}
              </button>
            </div>
            {showOtpHint && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-slate-900 space-y-2.5">
                <p className="font-bold text-[#C8102E]">AI বা অ্যাডমিন থেকে একবারের ৬ সংখ্যার OTP নিন</p>
                <p className="text-[11px] text-slate-700">
                  নিরাপত্তার জন্য এই OTP একবারই ব্যবহারযোগ্য। মেয়াদ ২ মিনিট · ৩ বার ভুল দিলে ১০ মিনিট ব্লক।
                </p>
                {onRequestAiOtp && (
                  <div className="space-y-2 pt-1 border-t border-amber-200/80">
                    <input
                      type="text"
                      value={proofInput}
                      onChange={(e) => setProofInput(e.target.value)}
                      placeholder="আপনার নিবন্ধিত নাম্বার / FRV আইডি / পুরো নাম"
                      className="w-full px-3 py-2 rounded-lg border border-amber-300 bg-white text-xs focus:outline-none focus:border-[#C8102E]"
                    />
                    <button
                      type="button"
                      disabled={aiOtpBusy || busy}
                      onClick={handleAiIssueClick}
                      className="w-full py-2 px-3 rounded-lg bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-50 text-white text-xs font-bold"
                    >
                      {aiOtpBusy ? 'অপেক্ষা করুন...' : 'তথ্য যাচাই করে AI OTP নিন (২ মিনিট)'}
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
                    {aiOtpResult.text}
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
                    গ্রাহক সেবা (AI / অ্যাডমিন OTP)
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
              placeholder="৬ সংখ্যার OTP লিখুন (মেয়াদ ২ মিনিট)"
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
              {feedback.text}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-3.5 rounded-full bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white font-bold text-sm"
          >
            {busy ? 'অপেক্ষা করুন...' : 'জমা দিন'}
          </button>
        </form>
      </div>
    </div>
  );
}

export function FundLedgerView({
  transactions,
  onBack,
}: {
  transactions: TransactionRecord[];
  onBack: () => void;
}) {
  return (
    <div className="min-h-[82vh] bg-white">
      <SubPageHeader title="তহবিলের বিবরণ" onBack={onBack} />
      <div className="w-full px-4 divide-y divide-slate-200">
        {transactions.length === 0 ? (
          <p className="text-sm text-slate-500 py-10 text-center">এখনো কোনো লেনদেন হয়নি।</p>
        ) : (
          transactions.map((tx) => (
            <div key={tx.id} className="py-3.5 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold text-sm text-slate-900 truncate">{tx.description_bn}</p>
                <p className="text-xs text-slate-500 font-mono-num mt-0.5">
                  {formatDateTimeBn(tx.created_at)}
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
  const bdWeekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Dhaka',
    weekday: 'short',
  }).format(new Date());
  const isWednesday = bdWeekday === 'Wed';

  const TIERS = [
    { count: 5, reward: 400, label: '৫ জন সদস্য', color: 'from-amber-500 to-amber-600' },
    { count: 10, reward: 900, label: '১০ জন সদস্য', color: 'from-orange-500 to-orange-600' },
    { count: 20, reward: 1900, label: '২০ জন সদস্য', color: 'from-rose-500 to-red-600' },
    { count: 45, reward: 5500, label: '৪৫ জন সদস্য', color: 'from-purple-500 to-indigo-600' },
    { count: 100, reward: 15000, label: '১০০ জন সদস্য', color: 'from-emerald-500 to-teal-600' },
  ];

  const weekCount = weeklySalary?.weeklyInviteCount || 0;
  const claimedTiers = weeklySalary?.claimedTiers || [];

  const nextTier = TIERS.find((t) => t.count > weekCount) || TIERS[TIERS.length - 1];
  const maxTier = TIERS[TIERS.length - 1].count;
  const progressPct = Math.min(100, Math.round((weekCount / maxTier) * 100));

  return (
    <div className="min-h-[85vh] bg-[#F4F5F7] pb-24">
      <SubPageHeader title="সাপ্তাহিক বোনাস" onBack={onBack} crimson />

      <div className="max-w-lg mx-auto p-4 space-y-4">
        {/* Top Banner Card */}
        <div className="rounded-3xl bg-gradient-to-br from-[#800A1D] via-[#C8102E] to-[#600615] text-white p-5 shadow-lg relative overflow-hidden">
          <div className="absolute top-0 right-0 -mr-6 -mt-6 w-32 h-32 rounded-full bg-white/10 blur-xl pointer-events-none" />

          <div className="flex items-center justify-between gap-3">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-black/30 backdrop-blur border border-white/20 text-xs font-bold text-amber-300">
              <Sparkles className="w-3.5 h-3.5" />
              <span>বুধবার বিশেষ ফিক্সড অফার</span>
            </div>
            <span className="text-xs font-mono-num font-semibold text-white/80">
              {weeklySalary?.weekKey ? `সপ্তাহ: ${weeklySalary.weekKey}` : ''}
            </span>
          </div>

          <div className="mt-3.5 space-y-1">
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight">
              সাপ্তাহিক রেফারেল বোনাস
            </h1>
            <p className="text-xs text-rose-100/90 leading-relaxed">
              সদস্যদের আমন্ত্রণ জানান এবং প্রতি বুধবার নিশ্চিত ফিক্সড ক্যাশ বোনাস সংগ্রহ করুন।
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
                  আজ বুধবার — সাপ্তাহিক বোনাস দাবি কার্যক্রম সক্রিয় রয়েছে!
                </span>
              ) : (
                <span className="text-amber-200 font-medium">
                  সাপ্তাহিক বোনাস শুধুমাত্র প্রতি বুধবার (০০:০০ - ২৩:৫৯) ক্লেইম করা যায়।
                </span>
              )}
            </div>
          </div>

          {/* This Week Invite Stats & Progress */}
          <div className="mt-4 bg-white/10 rounded-2xl p-4 space-y-2 border border-white/15">
            <div className="flex justify-between items-center text-xs">
              <span className="text-white/80 font-medium">চলতি সপ্তাহের আমন্ত্রণ:</span>
              <span className="font-extrabold text-amber-300 font-mono-num text-sm">
                {weekCount} জন সদস্য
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
                পরবর্তী ধাপে পৌঁছাতে আরও {Math.max(0, nextTier.count - weekCount)} জন আমন্ত্রণ প্রয়োজন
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
            <span>{feedback.text}</span>
          </div>
        )}

        {/* 5 Fixed Tiers List */}
        <div className="space-y-3">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <Award className="w-4 h-4 text-[#C8102E]" />
              ফিক্সড বোনাস ধাপ ও সংগ্রহ
            </h2>
            <span className="text-xs text-slate-500">৫টি নিশ্চিত ধাপ</span>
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
                      <p className="font-bold text-slate-900 text-sm">
                        {tier.label}
                      </p>
                      <p className="text-xs font-mono-num font-extrabold text-[#C8102E]">
                        ফিক্সড বোনাস: ৳{tier.reward}
                      </p>
                    </div>
                  </div>

                  <div className="shrink-0">
                    {claimed ? (
                      <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-emerald-100 text-emerald-800 text-xs font-bold">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        গৃহীত
                      </span>
                    ) : !weeklySalaryEnabled ? (
                      <span className="inline-flex items-center px-3 py-1.5 rounded-full bg-slate-100 text-slate-500 text-xs font-medium">
                        বন্ধ
                      </span>
                    ) : !unlocked ? (
                      <span className="inline-flex items-center px-3 py-1.5 rounded-full bg-slate-100 text-slate-600 text-xs font-semibold">
                        আরও {tier.count - weekCount} জন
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
                            <span>অপেক্ষা করুন...</span>
                          </>
                        ) : (
                          'গ্রহণ করুন'
                        )}
                      </button>
                    ) : (
                      <span className="inline-flex items-center px-2.5 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-bold">
                        বুধবার ক্লেইম করুন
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
            সাপ্তাহিক বোনাসের নিয়ম ও শর্তাবলী
          </h3>
          <div className="space-y-2 text-xs text-slate-600 leading-relaxed">
            <div className="flex items-start gap-2">
              <span className="w-5 h-5 rounded-full bg-rose-50 text-[#C8102E] font-bold flex items-center justify-center shrink-0 text-[11px]">
                ১
              </span>
              <p>
                <strong className="text-slate-800">শুধুমাত্র বুধবার কার্যকর:</strong> নতুন নিয়মে সাপ্তাহিক বোনাস প্রতি বুধবার ০০:০০ টা থেকে রাত ২৩:৫৯ টা পর্যন্ত চালু থাকে। অন্য দিনগুলোতে সদস্য বাড়িয়ে ধাপ পূরণ করতে পারবেন।
              </p>
            </div>
            <div className="flex items-start gap-2">
              <span className="w-5 h-5 rounded-full bg-rose-50 text-[#C8102E] font-bold flex items-center justify-center shrink-0 text-[11px]">
                ২
              </span>
              <p>
                <strong className="text-slate-800">ফিক্সড টাকা বণ্টন:</strong> ৫ জন আমন্ত্রণ = ৳৪০০, ১০ জন = ৳৯০০, ২০ জন = ৳১,৯০০, ৪৫ জন = ৳৫,৫০০ এবং ১০০ জন = ৳১৫,০০০।
              </p>
            </div>
            <div className="flex items-start gap-2">
              <span className="w-5 h-5 rounded-full bg-rose-50 text-[#C8102E] font-bold flex items-center justify-center shrink-0 text-[11px]">
                ৩
              </span>
              <p>
                <strong className="text-slate-800">তাৎক্ষণিক ব্যালেন্সে যুক্ত:</strong> বুধবার বোনাস গ্রহণ করার সাথে সাথে টাকা সরাসরি আপনার মূল ওয়ালেট ব্যালেন্সে যুক্ত হয়ে যায়।
              </p>
            </div>
            <div className="flex items-start gap-2">
              <span className="w-5 h-5 rounded-full bg-rose-50 text-[#C8102E] font-bold flex items-center justify-center shrink-0 text-[11px]">
                ৪
              </span>
              <p>
                <strong className="text-slate-800">মেম্বারদের বৈধতা:</strong> প্রতিটি আমন্ত্রিত সদস্যকে সফলভাবে ফ্রুভেলা অ্যাপে নিবন্ধিত হতে হবে।
              </p>
            </div>
          </div>
        </div>

        {/* Member Referral List & Calculation */}
        <div className="bg-white rounded-3xl p-5 border border-slate-200 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-[#C8102E]" />
              আমন্ত্রিত মেম্বারদের তালিকা ও হিসাব
            </h3>
            <span className="text-xs font-mono-num font-bold text-[#C8102E]">
              মোট {referrals.length} জন
            </span>
          </div>

          {referrals.length === 0 ? (
            <div className="text-center py-6 px-4 bg-slate-50 rounded-2xl border border-dashed border-slate-200 space-y-2">
              <p className="text-xs text-slate-500 font-medium">
                এখনও কোনো সদস্য আমন্ত্রণ করেননি।
              </p>
              <p className="text-[11px] text-slate-400">
                নিচের রেফার লিংক বন্ধুদের সাথে শেয়ার করে সহজে মেম্বার যুক্ত করুন।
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
                        {m.name || `সদস্য #${m.member_code || idx + 1}`}
                      </p>
                      <p className="text-[11px] font-mono-num text-slate-400">
                        {maskedPhone} · কোড: {m.member_code || '---'}
                      </p>
                    </div>
                    <div className="text-right">
                      <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold">
                        সফল নিবন্ধন
                      </span>
                      {m.created_at && (
                        <p className="text-[10px] text-slate-400 font-mono-num mt-0.5">
                          {formatDateTimeBn(m.created_at).slice(0, 10)}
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
            <p className="text-xs font-semibold text-slate-700">আপনার রেফারেল লিংক:</p>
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
                {copiedText === inviteLink ? 'কপি হয়েছে' : 'কপি করুন'}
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
  const targetDays = Number(targetStatus?.targetDays || settings?.target_days || 10);
  const currentRecharge = targetStatus?.totalRecharge || 0;
  const targetAmount = Number(targetStatus?.targetRecharge || settings?.target_recharge_amount || 70000);
  const targetBonus = Number(targetStatus?.targetBonus || settings?.target_bonus_amount || 8000);
  const pct = targetAmount > 0 ? Math.min(100, Math.round((currentRecharge / targetAmount) * 100)) : 0;

  return (
    <div className="min-h-[85vh] bg-[#F4F5F7] pb-24">
      <SubPageHeader title="টার্গেট বোনাস" onBack={onBack} crimson />

      <div className="max-w-lg mx-auto p-4 space-y-4">
        {/* Banner Card */}
        <div className="rounded-3xl bg-gradient-to-br from-[#800A1D] via-[#C8102E] to-[#600615] text-white p-5 shadow-lg relative overflow-hidden">
          <div className="absolute top-0 right-0 -mr-6 -mt-6 w-32 h-32 rounded-full bg-white/10 blur-xl pointer-events-none" />

          <div className="flex items-center justify-between gap-3 relative z-10">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-black/30 backdrop-blur border border-white/20 text-xs font-bold text-amber-300">
              <Gift className="w-3.5 h-3.5 text-amber-300" />
              <span>চলমান {targetDays} দিনের টার্গেট</span>
            </div>
            <span className="text-xs font-mono-num font-semibold text-white/80">
              সাইকেল #{targetStatus?.cycleIndex || 1}
            </span>
          </div>

          <div className="mt-4 relative z-10 space-y-2">
            <h3 className="text-sm sm:text-base font-extrabold leading-relaxed">
              {targetDays} দিনের মধ্যে সদস্যের নিজের এবং তার B, C, D স্তরের সদস্যদের রিচার্জ মিলে {formatBdt(targetAmount)} টাকা হইলে সদস্য {formatBdt(targetBonus)} টাকা বোনাস পাবে।
            </h3>
            <p className="text-xs text-rose-100/90">
              অবশিষ্ট সময়: {targetStatus?.daysRemaining ?? targetDays} দিন বাকি রয়েছে। (সময় শেষ হলে নতুন {targetDays} দিনের সাইকেল স্বয়ংক্রিয়ভাবে শুরু হবে)।
            </p>
          </div>
        </div>

        {/* Progress & Claim Box */}
        <div className="bg-white rounded-3xl p-5 shadow-sm border border-slate-100 space-y-4">
          <div className="flex items-center justify-between text-xs font-bold text-slate-700">
            <span>আপনার দলের রিচার্জ প্রগ্রেস</span>
            <span className="font-mono-num text-[#C8102E]">{formatBdt(currentRecharge)} / {formatBdt(targetAmount)}</span>
          </div>

          <div className="h-4 rounded-full bg-slate-100 overflow-hidden p-0.5">
            <div
              className="h-full rounded-full bg-gradient-to-r from-amber-400 to-[#C8102E] transition-all duration-300"
              style={{ width: `${Math.max(4, pct)}%` }}
            />
          </div>

          <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-emerald-900">টার্গেট বোনাস পুরস্কার</p>
              <p className="text-sm font-extrabold font-mono-num text-emerald-700">{formatBdt(targetBonus)}</p>
              {!targetStatus?.completed && !targetStatus?.claimed && (
                <p className="text-[11px] font-semibold text-slate-600 mt-0.5">
                  টার্গেট পূরণে আরও {formatBdt(Math.max(0, targetAmount - currentRecharge))} রিচার্জ প্রয়োজন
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
                  <span>অপেক্ষা করুন...</span>
                </>
              ) : targetStatus?.claimed ? (
                'গৃহীত হয়েছে'
              ) : targetStatus?.completed ? (
                'গ্রহণ করুন'
              ) : (
                'চলমান (অসম্পূর্ণ)'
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
              <span>{feedback.text}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
