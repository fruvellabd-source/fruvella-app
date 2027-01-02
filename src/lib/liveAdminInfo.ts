import {
  normalizeTelegramUrl,
  resolveEffectiveTelegramUrl,
  stripTelegramFromAnnouncement,
  stripTelegramFromTextWhenClosed,
} from './agentHandoffShared.ts';

export interface LiveGlobalNotice {
  title?: string;
  message?: string;
  createdAt?: string;
}

export interface LiveAdminPublicInfo {
  // Bonuses & referral rules
  loginBonusEnabled?: boolean;
  loginBonusAmount?: string;
  referralBonusEnabled?: boolean;
  referralBonusAmount?: string;
  productBonusAmount?: string;
  referralTierBPercent?: string;
  referralTierCPercent?: string;
  referralTierDPercent?: string;
  referralTierBAmount?: string;
  referralTierCAmount?: string;
  referralTierDAmount?: string;
  referralMinProductPrice?: string;
  referralRequireReferrerProduct?: boolean;
  referralReferrerMinProductPrice?: string;
  referralBonusBasis?: string;
  targetDays?: string;
  targetRechargeAmount?: string;
  targetBonusAmount?: string;

  // Top-up, withdraw & cycle rules
  minTopupAmount?: string;
  minWithdrawAmount?: string;
  maxWithdrawAmount?: string;
  withdrawFeePercent?: string;
  withdrawTimeLabel?: string;
  firstWindowHours?: string;
  secondWindowHours?: string;
  missedWindowPolicy?: string;

  // Announcements & published global notices
  appAnnouncement?: string;
  globalNotices?: LiveGlobalNotice[];

  // Links, site & APK status
  appDownloadLink?: string;
  telegramEnabled?: boolean;
  telegramGroupLink?: string;
  siteBaseUrl?: string;
  apkVersion?: string;
  apkVersionCode?: string;
  apkDownloadEnabled?: boolean;
  apkDisableReason?: string;

  // Feature toggles
  topupEnabled?: boolean;
  withdrawEnabled?: boolean;
  ordersEnabled?: boolean;
  registrationEnabled?: boolean;
  weeklySalaryEnabled?: boolean;
  aiEnabled?: boolean;
  liveSupportEnabled?: boolean;
  aiReferralCodeShareEnabled?: boolean;
  agentReferralCodeShareEnabled?: boolean;

  // Maintenance
  maintenanceMode?: boolean;
  maintenanceMessage?: string;

  // Payment channel enabled status ONLY (never phone/merchant numbers)
  bkashEnabled?: boolean;
  nagadEnabled?: boolean;

  // Extra non-secret admin settings
  supportAgentWaitSeconds?: string;
  supportQuickTopics?: string[];
  productGroupNames?: string[];
}

export function parseLiveBool(raw: unknown, fallback = true): boolean {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const s = String(raw).trim().toLowerCase();
  if (s === 'false' || s === '0' || s === 'off' || s === 'no') return false;
  if (s === 'true' || s === '1' || s === 'on' || s === 'yes') return true;
  return fallback;
}

export function parseSafeStringArray(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 20);
  }
  const s = String(raw || '').trim();
  if (!s) return [];
  try {
    const parsed = JSON.parse(s);
    if (Array.isArray(parsed)) {
      return parsed.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 20);
    }
  } catch {
    // ignore invalid json
  }
  return [];
}

export function isValidLiveHttpUrl(raw: unknown): boolean {
  const s = String(raw ?? '').trim();
  if (!s) return false;
  try {
    const parsed = new URL(s);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function formatLiveMoney(raw?: string | number | null): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const n = Number(s);
  if (!Number.isFinite(n)) return s;
  return n.toLocaleString('en-US');
}

export function buildLiveAdminInfoFromSettings(
  settings: Record<string, string | undefined>,
  globalNotices?: LiveGlobalNotice[]
): LiveAdminPublicInfo {
  const rawAppLink = String(settings.app_download_link || '').trim();
  const rawTgLink = String(settings.telegram_group_link || '').trim();
  const telegramEnabled = parseLiveBool(settings.telegram_enabled, false);
  const effectiveTgLink = resolveEffectiveTelegramUrl(telegramEnabled, rawTgLink);
  const rawSiteUrl = String(settings.site_base_url || '').trim();
  const cleanNotices = Array.isArray(globalNotices)
    ? globalNotices
        .map((n) => ({
          title: stripTelegramFromAnnouncement(String(n?.title || '').trim(), effectiveTgLink).slice(0, 120),
          message: stripTelegramFromAnnouncement(String(n?.message || '').trim(), effectiveTgLink).slice(0, 400),
          createdAt: n?.createdAt ? String(n.createdAt).trim() : '',
        }))
        .filter((n) => n.title || n.message)
        .slice(0, 8)
    : undefined;

  return {
    loginBonusEnabled: parseLiveBool(settings.login_bonus_enabled, true),
    loginBonusAmount: String(settings.login_bonus_amount ?? '').trim(),
    referralBonusEnabled: parseLiveBool(settings.referral_bonus_enabled, true),
    referralBonusAmount: String(settings.referral_bonus_amount ?? '').trim(),
    productBonusAmount: String(settings.product_bonus_amount ?? '').trim(),
    referralTierBPercent: String(settings.referral_tier_b_percent ?? '').trim(),
    referralTierCPercent: String(settings.referral_tier_c_percent ?? '').trim(),
    referralTierDPercent: String(settings.referral_tier_d_percent ?? '').trim(),
    referralTierBAmount: String(settings.referral_tier_b_amount ?? '').trim(),
    referralTierCAmount: String(settings.referral_tier_c_amount ?? '').trim(),
    referralTierDAmount: String(settings.referral_tier_d_amount ?? '').trim(),
    referralMinProductPrice: String(settings.referral_min_product_price ?? '').trim(),
    referralRequireReferrerProduct: parseLiveBool(settings.referral_require_referrer_product, false),
    referralReferrerMinProductPrice: String(settings.referral_referrer_min_product_price ?? '').trim(),
    referralBonusBasis: String(settings.referral_bonus_basis ?? '').trim(),
    targetDays: String(settings.target_days ?? '').trim(),
    targetRechargeAmount: String(settings.target_recharge_amount ?? '').trim(),
    targetBonusAmount: String(settings.target_bonus_amount ?? '').trim(),

    minTopupAmount: String(settings.min_topup ?? '').trim(),
    minWithdrawAmount: String(settings.min_withdraw ?? '').trim(),
    maxWithdrawAmount: String(settings.max_withdraw ?? '').trim(),
    withdrawFeePercent: String(settings.withdraw_fee_percent ?? '').trim(),
    withdrawTimeLabel: String(settings.withdraw_time_label ?? '').trim(),
    firstWindowHours: String(settings.first_window_hours ?? '').trim(),
    secondWindowHours: String(settings.second_window_hours ?? '').trim(),
    missedWindowPolicy: String(settings.missed_window_policy ?? '').trim().slice(0, 600),

    appAnnouncement: stripTelegramFromAnnouncement(
      String(settings.app_announcement ?? '').trim().slice(0, 500),
      effectiveTgLink
    ),
    globalNotices: cleanNotices,

    appDownloadLink: isValidLiveHttpUrl(rawAppLink) ? rawAppLink : '',
    telegramEnabled,
    telegramGroupLink: effectiveTgLink,
    siteBaseUrl: isValidLiveHttpUrl(rawSiteUrl) ? rawSiteUrl : '',
    apkVersion: String(settings.apk_version ?? '').trim().slice(0, 32),
    apkVersionCode: String(settings.apk_version_code ?? '').trim().slice(0, 16),
    apkDownloadEnabled: parseLiveBool(settings.apk_download_enabled, true),
    apkDisableReason: String(settings.apk_disable_reason ?? '').trim().slice(0, 500),

    topupEnabled: parseLiveBool(settings.topup_enabled, true),
    withdrawEnabled: parseLiveBool(settings.withdraw_enabled, true),
    ordersEnabled: parseLiveBool(settings.orders_enabled, true),
    registrationEnabled: parseLiveBool(settings.registration_enabled, true),
    weeklySalaryEnabled: parseLiveBool(settings.weekly_salary_enabled, false),
    aiEnabled: parseLiveBool(settings.ai_enabled, true),
    liveSupportEnabled: parseLiveBool(settings.live_support_enabled, true),
    aiReferralCodeShareEnabled: parseLiveBool(settings.ai_referral_code_share_enabled, true),
    agentReferralCodeShareEnabled: parseLiveBool(settings.agent_referral_code_share_enabled, true),

    maintenanceMode: parseLiveBool(settings.maintenance_mode, false),
    maintenanceMessage: String(settings.maintenance_message ?? '').trim().slice(0, 500),

    // Strictly enabled/disabled ONLY — NEVER merchant numbers
    bkashEnabled: parseLiveBool(settings.bkash_enabled, true),
    nagadEnabled: parseLiveBool(settings.nagad_enabled, true),

    supportAgentWaitSeconds: String(settings.support_agent_wait_seconds ?? '').trim(),
    supportQuickTopics: parseSafeStringArray(settings.support_quick_topics),
    productGroupNames: parseSafeStringArray(settings.product_group_names),
  };
}

export function onOffBn(flag?: boolean): string {
  if (flag === undefined) return 'সেটিংস অনুযায়ী';
  return flag ? 'চালু' : 'বন্ধ';
}

export function buildFeatureStatusReplyBn(info?: LiveAdminPublicInfo): string {
  if (!info) {
    return 'বর্তমান ফিচার চালু/বন্ধের অবস্থা অ্যাপের হোম পেজে দেখে নিতে পারবেন।';
  }
  const lines = [
    'বর্তমান ফিচার ও চ্যানেলের অবস্থা:',
    `• টপ-আপ / রিচার্জ: ${onOffBn(info.topupEnabled)}`,
    `• উইথড্র / উত্তোলন: ${onOffBn(info.withdrawEnabled)}`,
    `• পণ্য ক্রয়: ${onOffBn(info.ordersEnabled)}`,
    `• নতুন নিবন্ধন: ${onOffBn(info.registrationEnabled)}`,
    `• রেফারেল বোনাস: ${onOffBn(info.referralBonusEnabled)}`,
    `• লগইন বোনাস: ${onOffBn(info.loginBonusEnabled)}`,
    `• AI সাপোর্ট: ${onOffBn(info.aiEnabled)}`,
    `• লাইভ এজেন্ট সাপোর্ট: ${onOffBn(info.liveSupportEnabled)}`,
    `• বিকাশ চ্যানেল: ${onOffBn(info.bkashEnabled)} (চলতি নম্বর টপ-আপ পেজে দেখুন)`,
    `• নগদ চ্যানেল: ${onOffBn(info.nagadEnabled)} (চলতি নম্বর টপ-আপ পেজে দেখুন)`,
    `• APK ডাউনলোড: ${onOffBn(info.apkDownloadEnabled)}${info.apkDownloadEnabled === false && info.apkDisableReason ? ` (কারণ: ${info.apkDisableReason})` : ''}`,
    `• রক্ষণাবেক্ষণ মোড: ${info.maintenanceMode ? 'চালু' : 'বন্ধ'}${info.maintenanceMode && info.maintenanceMessage ? ` (${info.maintenanceMessage})` : ''}`,
  ];
  return lines.join('\n');
}

export function buildReferralRulesReplyBn(info?: LiveAdminPublicInfo, fallbackRef?: string, fallbackProd?: string, fallbackLogin?: string): string {
  const refAmt = formatLiveMoney(info?.referralBonusAmount || fallbackRef);
  const prodAmt = formatLiveMoney(info?.productBonusAmount || fallbackProd);
  const loginAmt = formatLiveMoney(info?.loginBonusAmount || fallbackLogin);
  const bPct = String(info?.referralTierBPercent ?? '').trim();
  const cPct = String(info?.referralTierCPercent ?? '').trim();
  const dPct = String(info?.referralTierDPercent ?? '').trim();
  const bAmt = formatLiveMoney(info?.referralTierBAmount);
  const cAmt = formatLiveMoney(info?.referralTierCAmount);
  const dAmt = formatLiveMoney(info?.referralTierDAmount);
  const basisLabel =
    info?.referralBonusBasis === 'price'
      ? 'পণ্যের দামের উপর'
      : info?.referralBonusBasis === 'daily_return'
      ? 'দৈনিক লাভের উপর'
      : '';
  const minProdPrice = formatLiveMoney(info?.referralMinProductPrice);
  const reqReferrer = info?.referralRequireReferrerProduct;
  const referrerMinPrice = formatLiveMoney(info?.referralReferrerMinProductPrice);

  const tierText = (label: string, pct: string, fixed: string) => {
    if (fixed && Number(fixed.replace(/,/g, '')) > 0) return `${label}: ৳${fixed}`;
    if (pct) return `${label}: ${pct}%`;
    return '';
  };
  const tiers = [
    tierText('B লেভেল', bPct, bAmt),
    tierText('C লেভেল', cPct, cAmt),
    tierText('D লেভেল', dPct, dAmt),
  ].filter(Boolean);

  const lines = [
    'বর্তমান বোনাস ও রেফারেলের নিয়ম:',
    `• লগইন বোনাস: ${onOffBn(info?.loginBonusEnabled)}${loginAmt ? ` (৳${loginAmt})` : ''}`,
    `• রেফারেল বোনাস: ${onOffBn(info?.referralBonusEnabled)}${refAmt ? ` (আমন্ত্রণ বোনাস ৳${refAmt})` : ''}`,
    prodAmt ? `• পণ্য বোনাস: ৳${prodAmt}` : '',
    tiers.length > 0 ? `• রেফারেল স্তর (${basisLabel || 'নির্ধারিত ভিত্তি'}): ${tiers.join(', ')}` : '',
    minProdPrice && Number(minProdPrice.replace(/,/g, '')) > 0
      ? `• রেফারেল বোনাসের জন্য ন্যূনতম পণ্যের দাম: ৳${minProdPrice}`
      : '',
    reqReferrer
      ? `• রেফারকারীর নিজস্ব সক্রিয় পণ্য থাকতে হবে${referrerMinPrice && Number(referrerMinPrice.replace(/,/g, '')) > 0 ? ` (ন্যূনতম ৳${referrerMinPrice})` : ''}।`
      : '',
  ].filter(Boolean);

  if (info?.targetDays && info?.targetRechargeAmount && info?.targetBonusAmount) {
    lines.push(
      `• টার্গেট বোনাস: ${info.targetDays} দিনে মোট ৳${formatLiveMoney(info.targetRechargeAmount)} রিচার্জ করলে ৳${formatLiveMoney(info.targetBonusAmount)}।`
    );
  }
  return lines.join('\n');
}

export function buildAnnouncementAndNoticesReplyBn(
  appAnnouncement?: string,
  globalNotices?: LiveGlobalNotice[],
  telegramGroupLink?: string
): string {
  const ann = stripTelegramFromAnnouncement(String(appAnnouncement || '').trim(), telegramGroupLink);
  const notices = Array.isArray(globalNotices)
    ? globalNotices
        .map((n) => ({
          title: stripTelegramFromAnnouncement(String(n?.title || '').trim(), telegramGroupLink),
          message: stripTelegramFromAnnouncement(String(n?.message || '').trim(), telegramGroupLink),
        }))
        .filter((n) => n.title || n.message)
        .slice(0, 5)
    : [];
  const sections: string[] = [];
  if (ann) {
    sections.push(`বর্তমান ঘোষণা:\n${ann}`);
  }
  if (notices.length > 0) {
    const list = notices
      .map((n, i) => {
        const t = n.title;
        const m = n.message;
        return `${i + 1}. ${t && m ? `${t}: ${m}` : t || m}`;
      })
      .join('\n');
    sections.push(`প্রকাশিত বিজ্ঞপ্তিসমূহ:\n${list}`);
  }
  if (sections.length === 0) {
    return 'বর্তমানে কোনো নতুন ঘোষণা/বিজ্ঞপ্তি নেই।';
  }
  return sections.join('\n\n');
}

export function buildApkAndSiteReplyBn(
  info?: LiveAdminPublicInfo,
  linksBlock?: string
): string {
  const lines: string[] = ['অ্যাপ ও ওয়েবসাইটের বর্তমান তথ্য:'];
  if (info?.siteBaseUrl) lines.push(`• ওয়েবসাইট: ${info.siteBaseUrl}`);
  if (info?.apkVersion) {
    lines.push(`• APK ভার্সন: ${info.apkVersion}${info.apkVersionCode ? ` (কোড: ${info.apkVersionCode})` : ''}`);
  }
  if (info?.apkDownloadEnabled !== undefined) {
    lines.push(
      `• APK ডাউনলোড: ${info.apkDownloadEnabled ? 'চালু' : 'সাময়িকভাবে বন্ধ'}${info.apkDownloadEnabled === false && info.apkDisableReason ? ` (কারণ: ${info.apkDisableReason})` : ''}`
    );
  }
  if (linksBlock) lines.push(`\n${linksBlock}`);
  if (lines.length === 1) {
    return 'অ্যাপ ও ডাউনলোড লিংকের তথ্য এখনো দেওয়া হয়নি।';
  }
  return lines.join('\n');
}

export function buildLiveAdminPromptBlock(info?: LiveAdminPublicInfo): string {
  if (!info) return '';
  const effectiveTg = info.telegramEnabled === false ? '' : normalizeTelegramUrl(info.telegramGroupLink);
  const noticesList =
    Array.isArray(info.globalNotices) && info.globalNotices.length > 0
      ? info.globalNotices
          .slice(0, 5)
          .map((n) => {
            const titleClean = stripTelegramFromAnnouncement(String(n.title || '').trim(), effectiveTg);
            const msgClean = stripTelegramFromAnnouncement(String(n.message || '').trim(), effectiveTg);
            return `${titleClean ? `${titleClean}: ` : ''}${msgClean}`.trim();
          })
          .filter(Boolean)
      : [];
  const noticesText = noticesList.length > 0 ? noticesList.join(' | ') : 'কোনো প্রকাশিত বিজ্ঞপ্তি নেই';
  const basisLabel =
    info.referralBonusBasis === 'price'
      ? 'পণ্যের দামের উপর'
      : info.referralBonusBasis === 'daily_return'
      ? 'দৈনিক লাভের উপর'
      : info.referralBonusBasis || 'নির্ধারিত ভিত্তি';
  const tierLine = (label: string, pct?: string, amt?: string) => {
    const fixed = formatLiveMoney(amt);
    if (fixed && Number(fixed.replace(/,/g, '')) > 0) return `${label} ৳${fixed}`;
    if (String(pct || '').trim()) return `${label} ${pct}%`;
    return '';
  };
  const tiers = [
    tierLine('B:', info.referralTierBPercent, info.referralTierBAmount),
    tierLine('C:', info.referralTierCPercent, info.referralTierCAmount),
    tierLine('D:', info.referralTierDPercent, info.referralTierDAmount),
  ]
    .filter(Boolean)
    .join(', ');
  const visibleQuickTopics = (info.supportQuickTopics || []).filter(
    (topic) => isValidLiveHttpUrl(effectiveTg) || !/টেলিগ্রাম|telegram/i.test(topic)
  );

  return [
    `- প্রকাশিত বিজ্ঞপ্তিসমূহ: ${noticesText}`,
    `- ওয়েবসাইট লিংক: ${info.siteBaseUrl || 'এই তথ্য এখনো দেওয়া হয়নি'}`,
    `- APK ভার্সন ও অবস্থা: ভার্সন ${info.apkVersion || 'এই তথ্য এখনো দেওয়া হয়নি'}${info.apkVersionCode ? ` (কোড ${info.apkVersionCode})` : ''}, ডাউনলোড ${onOffBn(info.apkDownloadEnabled)}${info.apkDownloadEnabled === false && info.apkDisableReason ? ` — কারণ: ${info.apkDisableReason}` : ''}`,
    `- অর্ডার উইন্ডো ও নীতিমালা: প্রথম উইন্ডো ${info.firstWindowHours || 'এই তথ্য এখনো দেওয়া হয়নি'} ঘণ্টা, দ্বিতীয় উইন্ডো ${info.secondWindowHours || 'এই তথ্য এখনো দেওয়া হয়নি'} ঘণ্টা${info.missedWindowPolicy ? `। মিস করলে নীতি: ${info.missedWindowPolicy}` : ''}`,
    `- রেফারেল বিস্তারিত: চালু=${onOffBn(info.referralBonusEnabled)}, ভিত্তি=${basisLabel}${tiers ? `, স্তর=${tiers}` : ''}${info.referralMinProductPrice && Number(info.referralMinProductPrice) > 0 ? `, ন্যূনতম পণ্যের দাম ৳${formatLiveMoney(info.referralMinProductPrice)}` : ''}${info.referralRequireReferrerProduct ? `, রেফারকারীর নিজস্ব পণ্য আবশ্যক${info.referralReferrerMinProductPrice && Number(info.referralReferrerMinProductPrice) > 0 ? ` (ন্যূনতম ৳${formatLiveMoney(info.referralReferrerMinProductPrice)})` : ''}` : ''}`,
    `- লগইন বোনাস অবস্থা: ${onOffBn(info.loginBonusEnabled)}`,
    `- ফিচার চালু/বন্ধ: টপ-আপ=${onOffBn(info.topupEnabled)}, উইথড্র=${onOffBn(info.withdrawEnabled)}, পণ্য ক্রয়=${onOffBn(info.ordersEnabled)}, নিবন্ধন=${onOffBn(info.registrationEnabled)}, AI সাপোর্ট=${onOffBn(info.aiEnabled)}, লাইভ এজেন্ট=${onOffBn(info.liveSupportEnabled)}, সাপ্তাহিক বেতন বোনাস=${onOffBn(info.weeklySalaryEnabled)}`,
    `- বিকাশ/নগদ চ্যানেল অবস্থা (নম্বর কখনো বলবে না): বিকাশ=${onOffBn(info.bkashEnabled)}, নগদ=${onOffBn(info.nagadEnabled)}`,
    `- রক্ষণাবেক্ষণ মোড: ${info.maintenanceMode ? `চালু (বার্তা: ${info.maintenanceMessage || 'রক্ষণাবেক্ষণ চলছে'})` : 'বন্ধ'}`,
    info.supportAgentWaitSeconds ? `- লাইভ এজেন্ট অপেক্ষার সময়: ${info.supportAgentWaitSeconds} সেকেন্ড` : '',
    visibleQuickTopics.length > 0
      ? `- সাপোর্ট কুইক টপিক: ${visibleQuickTopics.join(', ')}`
      : '',
    info.productGroupNames && info.productGroupNames.length > 0
      ? `- পণ্যের গ্রুপসমূহ: ${info.productGroupNames.join(', ')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function formatRichProductSummaryLine(p: {
  name_bn?: unknown;
  price?: unknown;
  daily_return?: unknown;
  cycle_days?: unknown;
  total_return?: unknown;
  stock_qty?: unknown;
  availability_status?: unknown;
  max_per_user?: unknown;
  invite_bonus?: unknown;
  upload_bonus?: unknown;
  description_bn?: unknown;
}): string {
  const name = String(p.name_bn || '').trim();
  const price = Number(p.price || 0);
  const daily = Number(p.daily_return || 0);
  const days = Number(p.cycle_days || 1);
  const total = Number(p.total_return || 0);
  const parts = [
    `• ${name} — দাম: ৳${price}`,
    `দৈনিক লাভ: ৳${daily}`,
    `মেয়াদ: ${days} দিন`,
    `মোট রিটার্ন: ৳${total}`,
  ];
  const hasStockNum = p.stock_qty !== undefined && p.stock_qty !== null && String(p.stock_qty).trim() !== '';
  const stockNum = hasStockNum ? Number(p.stock_qty) : NaN;
  if (hasStockNum && Number.isFinite(stockNum)) {
    parts.push(`মজুত: ${stockNum}`);
  }
  const avail = String(p.availability_status || '').trim().toLowerCase();
  if (avail === 'out_of_stock' || avail === 'sold_out' || (Number.isFinite(stockNum) && stockNum <= 0)) {
    parts.push('অবস্থা: স্টক শেষ');
  } else if (avail && avail !== 'available' && avail !== 'in_stock') {
    parts.push(`অবস্থা: ${String(p.availability_status || '').trim()}`);
  } else {
    parts.push('অবস্থা: স্টক আছে');
  }
  if (p.max_per_user !== undefined && p.max_per_user !== null && Number(p.max_per_user) > 0) {
    parts.push(`সর্বোচ্চ ক্রয়: ${Number(p.max_per_user)}টি`);
  }
  const inv = Number(p.invite_bonus || 0);
  if (Number.isFinite(inv) && inv > 0) {
    parts.push(`আমন্ত্রণ বোনাস: ৳${inv}`);
  }
  const upl = Number(p.upload_bonus || 0);
  if (Number.isFinite(upl) && upl > 0) {
    parts.push(`আপলোড বোনাস: ৳${upl}`);
  }
  const desc = String(p.description_bn || '').replace(/\s+/g, ' ').trim();
  if (desc) {
    parts.push(`বিবরণ: ${desc.slice(0, 140)}${desc.length > 140 ? '…' : ''}`);
  }
  return parts.join(', ');
}
