import {
  buildAnnouncementAndNoticesReplyBn,
  buildApkAndSiteReplyBn,
  buildFeatureStatusReplyBn,
  buildReferralRulesReplyBn,
  type LiveAdminPublicInfo,
} from './liveAdminInfo.ts';
import {
  AGENT_BUSY_AUTO_REPLY_BN,
  AGENT_HANDOFF_ADDED_BN,
  AGENT_HANDOFF_ASK_DETAILS_BN,
  AGENT_HANDOFF_CONFIRM_COMPLETE_BN,
  AGENT_HANDOFF_DECLINED_BN,
  AGENT_HANDOFF_DONE_BN,
  AGENT_HANDOFF_MORE_DETAILS_BN,
  AGENT_HANDOFF_QUESTION_BN,
  AGENT_JOINED_NOTICE_BN,
  AGENT_RESOLVED_NOTICE_BN,
  AI_IDENTITY_EXT_PATTERN,
  AI_IDENTITY_REPLY_BN,
  buildBalanceMissingClarificationBn,
  buildNewUserGuideBn,
  CLARIFY_RECHARGE_OR_WITHDRAW_BN,
  classifySupportMoneyIntent,
  extractGreetingPrefixAndRemainder,
  GUEST_LOGIN_REQUIRED_BN,
  isPoliticsOrWorldNewsQuery,
  MISSING_DATA_NOTICE_BN,
  NEW_USER_GUIDE_PATTERN,
  normalizeTelegramUrl,
  prependGreetingPrefixIfNeeded,
  resolveCasualAddaReply,
  resolveEffectiveTelegramUrl,
  resolveNavTargetFromTopicOrQuery,
  SHARED_RECHARGE_INTENT_PATTERN,
  SHARED_WITHDRAW_EXPLICIT_PATTERN,
  type SharedSupportNavTarget,
  STANDARD_RESTRICTED_REFUSAL_BN,
  stripTelegramFromTextWhenClosed,
  TELEGRAM_CLOSED_REPLY_BN,
  TELEGRAM_QUESTION_PATTERN,
} from './agentHandoffShared.ts';

export {
  AGENT_BUSY_AUTO_REPLY_BN,
  AGENT_HANDOFF_ADDED_BN,
  AGENT_HANDOFF_ASK_DETAILS_BN,
  AGENT_HANDOFF_CONFIRM_COMPLETE_BN,
  AGENT_HANDOFF_DECLINED_BN,
  AGENT_HANDOFF_DONE_BN,
  AGENT_HANDOFF_MORE_DETAILS_BN,
  AGENT_HANDOFF_QUESTION_BN,
  AGENT_JOINED_NOTICE_BN,
  AGENT_RESOLVED_NOTICE_BN,
  GUEST_LOGIN_REQUIRED_BN,
  TELEGRAM_CLOSED_REPLY_BN,
};

export interface ClientSupportAiContext {
  isGuest?: boolean;
  verifiedMemberId?: number | null;
  verifiedMemberPhone?: string | null;
  memberName: string;
  memberCode: string;
  walletBalance: number;
  pendingAmount: number;
  receivedAmount: number;
  activeOrdersCount: number;
  claimableOrdersCount: number;
  ownRechargesCount?: number;
  ownRechargesTotal?: number;
  ownTopupsPendingCount?: number;
  ownTopupsRejectedCount?: number;
  ownTopupsLatestSummary?: string;
  ownWithdrawsCount?: number;
  ownWithdrawsPendingCount?: number;
  ownWithdrawsApprovedTotal?: number;
  ownWithdrawsLatestSummary?: string;
  ownRecentOrdersSummary?: string;
  teamCountB?: number;
  teamCountC?: number;
  teamCountD?: number;
  teamTotalCount?: number;
  productsSummary: string;
  referralBonusAmount: string;
  productBonusAmount: string;
  loginBonusAmount?: string;
  withdrawFeePercent?: string;
  withdrawTimeLabel?: string;
  minWithdrawAmount?: string;
  maxWithdrawAmount?: string;
  minTopupAmount?: string;
  targetDays?: string;
  targetRechargeAmount?: string;
  targetBonusAmount?: string;
  appAnnouncement?: string;
  appDownloadLink?: string;
  telegramEnabled?: boolean;
  telegramGroupLink?: string;
  activeProductsCount?: number;
  minProductPrice?: number;
  maxProductPrice?: number;
  liveAdminInfo?: LiveAdminPublicInfo;
  aiCustomInstructions?: string;
  unansweredRepeatCount: number;
  conversationHistory: Array<{ sender_type: string; sender_name: string; content: string }>;
  userMessage: string;
  aiReferralShareEnabled?: boolean;
  activeAdminReferralCode?: string | null;
  verifiedGuestPhone?: string | null;
  isPhoneAlreadyRegistered?: boolean;
  checkRealAccountExistsByPhone?: (phone: string) => Promise<boolean> | boolean;
  lookupMemberByPhone?: (phone: string) => Promise<{ id: number; phone: string; name: string; member_code: string } | null>;
  onIssueOtp?: (opts: {
    userId: number;
    phone: string;
    purpose: 'payment_account_change' | 'password_change';
    expiryMinutes: number;
  }) => Promise<{ otpCode: string; expiresAt: string; expiryMinutes: number; blockedError?: string } | { blockedError: string } | null>;
}

export interface ClientSupportAiResult {
  replyBn: string;
  canAnswer: boolean;
  needsAgent: boolean;
  topicKey: string;
  suggestedAction?: 'forgot_password' | 'escalate_agent' | 'confirm_agent_handoff' | 'app_telegram_cta' | null;
  navTarget?: SharedSupportNavTarget | null;
  referralCodeIssued?: string | null;
  otpIssued?: boolean;
}

export const APP_DOWNLOAD_URL = 'https://fruvella.xyz/download/client';
export const REFERRAL_AGENT_REPLY_BN =
  'রেফার কোডের জন্য আপনার এজেন্টের সাথে যোগাযোগ করে রেফার কোড নিন।';
export const IMAGE_ACK_1_BN =
  'আপনার ছবিটি পেয়েছি, আমরা যাচাই করতেছি, একটু অপেক্ষা করুন।';
export const IMAGE_ACK_2_BN =
  'আপনার সমস্যাটা কী, বিস্তারিত লিখে বলুন। তাহলে যাচাই করতে আমাদের সুবিধা হবে।';
export const APP_TELEGRAM_LINKS_BLOCK_BN = '📱 অ্যাপ ডাউনলোড লিংক অ্যাডমিন সেটিংসে এখনো সেট করা হয়নি।';
export const APP_ONLY_PROMO_BN = 'আমাদের অ্যাপটি ডাউনলোড করুন, তাহলে সব নতুন খবর সবার আগে পাবেন।';
export const APP_TELEGRAM_PROMO_BN = 'আমাদের অ্যাপটি ডাউনলোড করুন এবং টেলিগ্রাম গ্রুপে জয়েন করুন, তাহলে সব নতুন খবর সবার আগে পাবেন।';
export const PAYMENT_NUMBER_LIVE_NOTICE_BN =
  'নিরাপত্তার জন্য বিকাশ বা নগদ নম্বর এখানে সরাসরি দেওয়া হয় না। অনুগ্রহ করে অ্যাপের "রিচার্জ" পেজে গিয়ে চলতি নম্বরটি দেখে টাকা পাঠান।';

export function isValidHttpLink(raw: unknown): boolean {
  const s = String(raw ?? '').trim();
  if (!s) return false;
  try {
    const parsed = new URL(s);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function resolveSupportLinks(settings?: Record<string, string> | null): {
  appDownloadUrl: string;
  telegramUrl: string;
} {
  const rawApp = String(settings?.app_download_link || '').trim();
  const rawTg = String(settings?.telegram_group_link || '').trim();
  const hasEnabledFlag =
    settings != null && Object.prototype.hasOwnProperty.call(settings, 'telegram_enabled');
  const telegramUrl = hasEnabledFlag
    ? resolveEffectiveTelegramUrl(settings?.telegram_enabled, rawTg)
    : normalizeTelegramUrl(rawTg);
  return {
    appDownloadUrl: isValidHttpLink(rawApp) ? rawApp : '',
    telegramUrl,
  };
}

export function buildLiveLinksBlockBn(appDownloadUrl?: string, telegramUrl?: string): string {
  const appUrl = isValidHttpLink(appDownloadUrl) ? String(appDownloadUrl).trim() : '';
  const tgUrl = normalizeTelegramUrl(telegramUrl);
  const parts: string[] = [];
  if (appUrl) parts.push(`📱 অ্যাপ ডাউনলোড লিংক:\n${appUrl}`);
  if (tgUrl) parts.push(`📢 টেলিগ্রাম গ্রুপ লিংক:\n${tgUrl}`);
  if (parts.length === 0) {
    return '📱 অ্যাপ ডাউনলোড লিংক এখনো অ্যাডমিন সেটিংসে সেট করা হয়নি।';
  }
  return parts.join('\n\n');
}

export function buildAppTelegramPromoBn(appDownloadUrl?: string, telegramUrl?: string): string {
  const appUrl = isValidHttpLink(appDownloadUrl) ? String(appDownloadUrl).trim() : '';
  const tgUrl = normalizeTelegramUrl(telegramUrl);
  if (!appUrl && !tgUrl) {
    return '';
  }
  if (!tgUrl) {
    return `${APP_ONLY_PROMO_BN}\n\n${buildLiveLinksBlockBn(appUrl, '')}`;
  }
  return `${APP_TELEGRAM_PROMO_BN}\n\n${buildLiveLinksBlockBn(appUrl, tgUrl)}`;
}

export function replaceSupportLinksInText(
  text: string,
  appDownloadUrl?: string,
  telegramUrl?: string
): string {
  const { appDownloadUrl: resolvedApp, telegramUrl: resolvedTg } = resolveSupportLinks({
    app_download_link: appDownloadUrl || '',
    telegram_group_link: telegramUrl || '',
  });
  const rawText = String(text || '');
  let out = rawText.split(APP_DOWNLOAD_URL).join(resolvedApp || '(লিংক এখনো সেট করা হয়নি)');
  if (resolvedTg) {
    out = out
      .replace(/https?:\/\/(?:t\.me|telegram\.me|telegram\.dog)\/[^\s)>\]"'`]+/gi, resolvedTg)
      .replace(/tg:(?:\/\/)?resolve[^\s)>\]"'`]+/gi, resolvedTg);
  } else {
    out = out.split(APP_TELEGRAM_PROMO_BN).join(resolvedApp ? APP_ONLY_PROMO_BN : '');
    out = stripTelegramFromTextWhenClosed(out, '');
    const looksLikeTgLinkReply =
      /(?:গ্রুপ\s*লিংক|চ্যানেল\s*লিংক|t\.me|tg:|https?:\/\/|জয়েন|জয়েন|📢)/i.test(rawText);
    if (
      !out &&
      looksLikeTgLinkReply &&
      TELEGRAM_QUESTION_PATTERN.test(rawText) &&
      !/(ডাউনলোড|download|app|অ্যাপ)/i.test(rawText)
    ) {
      return TELEGRAM_CLOSED_REPLY_BN;
    }
    if (!out && rawText.trim() && !looksLikeTgLinkReply) {
      return rawText.trim();
    }
  }
  return out.trim();
}

export function withSupportFooter(text: string): string {
  return String(text || '').trim();
}

export function computeProductCatalogStats(
  productsSummary?: string,
  explicit?: { activeProductsCount?: number; minProductPrice?: number; maxProductPrice?: number }
): { count: number; minPrice: number | null; maxPrice: number | null } {
  const explicitCount = Number(explicit?.activeProductsCount);
  const explicitMin = Number(explicit?.minProductPrice);
  const explicitMax = Number(explicit?.maxProductPrice);
  if (Number.isFinite(explicitCount) && explicitCount > 0) {
    return {
      count: Math.round(explicitCount),
      minPrice: Number.isFinite(explicitMin) && explicitMin > 0 ? explicitMin : null,
      maxPrice: Number.isFinite(explicitMax) && explicitMax > 0 ? explicitMax : null,
    };
  }
  const clean = String(productsSummary || '').trim();
  if (!clean) return { count: 0, minPrice: null, maxPrice: null };
  const lines = (clean.includes(';') ? clean.split(/\s*;\s*/) : clean.split(/\n+/))
    .map((l) => l.trim())
    .filter((l) => l && /দাম|৳/.test(l));
  const prices: number[] = [];
  for (const line of lines) {
    const m = line.match(/দাম\s*:\s*৳?\s*([0-9০-৯,.]+)/);
    if (m) {
      const normalized = m[1]
        .replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
        .replace(/,/g, '');
      const val = Number(normalized);
      if (Number.isFinite(val) && val > 0) prices.push(val);
    }
  }
  return {
    count: lines.length,
    minPrice: prices.length > 0 ? Math.min(...prices) : null,
    maxPrice: prices.length > 0 ? Math.max(...prices) : null,
  };
}

function formatMoneyAmount(raw?: string | number | null): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const n = Number(s);
  if (!Number.isFinite(n)) return s;
  return n.toLocaleString('en-US');
}

function formatProductsRangeLabel(ctx: ClientSupportAiContext): string {
  const stats = computeProductCatalogStats(ctx.productsSummary, ctx);
  if (stats.count <= 0) return 'সক্রিয় ফল (হোম পেজে দেখুন)';
  if (stats.minPrice !== null && stats.maxPrice !== null) {
    if (stats.minPrice === stats.maxPrice) {
      return `${stats.count}টি সক্রিয় ফল (৳${formatMoneyAmount(stats.minPrice)})`;
    }
    return `${stats.count}টি সক্রিয় ফল (৳${formatMoneyAmount(stats.minPrice)} – ৳${formatMoneyAmount(stats.maxPrice)})`;
  }
  return `${stats.count}টি সক্রিয় ফল`;
}

export function buildFruvellaInfoReplyBn(appDownloadUrl?: string, telegramUrl?: string): string {
  return `প্রিয় সদস্য, আসসালামু আলাইকুম।

আমাদের Fruvella অ্যাপটি চালু হয়েছে ১৭/১২/২০২৬ তারিখে।

আমরা দীর্ঘমেয়াদি পরিকল্পনা নিয়ে কাজ করছি। ইনশাআল্লাহ অ্যাপটি ৩-৪ বছর চালু থাকবে।

${buildLiveLinksBlockBn(appDownloadUrl, telegramUrl)}

আপনার আস্থার জন্য ধন্যবাদ।
- Fruvella গ্রাহক সেবা`;
}

export const FRUVELLA_INFO_REPLY_BN = buildFruvellaInfoReplyBn();
const APP_LAUNCH_LONGEVITY_PATTERN =
  /(অ্যাপ\s*কবে|কবে\s*(?:থেকে\s*)?চালু|কবে\s*খুলেছে|কবে\s*শুরু|কত\s*তারিখ(?:ে)?\s*চালু|কত\s*দিন\s*থাকবে|কতদিন\s*থাকবে|কত\s*দিন\s*চলবে|কতদিন\s*চলবে|কয়\s*বছর|কয়\s*বছর|কত\s*বছর|দীর্ঘমেয়াদি|দীর্ঘমেয়াদি|বন্ধ\s*হবে|চলে\s*যাবে|পালিয়ে\s*যাবে|পালিয়ে\s*যাবে|বিশ্বাস|বিশ্বস্ত|আসল\s*নাকি|রিয়েল\s*নাকি|রিয়েল\s*নাকি|app\s*launch|launch\s*date|app\s*kobe|kobe\s*chalu|koto\s*din\s*thakbe|kotodin\s*thakbe|koy\s*bochor|bondho\s*hobe|chole\s*jabe|scam|fake)/i;
const SALAM_PATTERN =
  /^(?:আসসালামু\s*আলাইকুম|আস্সালামু\s*আলাইকুম|সালাম|assalamu?\s*alaikum|as[-\s]?salamu?\s*alaikum|salam|slm)[\s!.,?।]*$/i;
const HI_HELLO_PATTERN =
  /^(?:হাই|হ্যালো|হেলো|hi+|hello+|hey+|hlw|yo)(?:\s+(?:ভাই|আপু|স্যার|ম্যাম|বন্ধু|admin|sir|bro|brother|vai|apu|there|dear|friend))?[\s!.,?।]*$/i;
const GOOD_DAY_GREETING_PATTERN =
  /^(?:good\s*(?:morning|afternoon|evening|night)|শুভ\s*(?:সকাল|দুপুর|বিকেল|সন্ধ্যা|রাত্রি|রাত))[\s!.,?।]*$/i;
const THANKS_PATTERN =
  /^(?:ধন্যবাদ|অনেক\s*ধন্যবাদ|থ্যাংকস|থ্যাংক\s*ইউ|thanks?(?:\s+you)?|thank\s*u|tnx|tysm|shukriya|শুকরিয়া|শুকরিয়া)[\s!.,?।]*$/i;
const GOODBYE_PATTERN =
  /^(?:বাই+|বিদায়(?:\s*নিচ্ছি)?|বিদায়(?:\s*নিচ্ছি)?|আল্লাহ\s*হাফেজ|খোদা\s*হাফেজ|আসি|যাই|চলে\s*যাচ্ছি|পরে\s*কথা\s*হবে|ভালো\s*থাকবেন|ভালো\s*থেকো|শুভ\s*(?:রাত্রি|রাত)|bye+(?:\s*bye+)?|good\s*bye|goodbye|allah\s*hafiz|khoda\s*hafiz|good\s*night|tata|টাটা|see\s*you(?:\s*soon|\s*later)?)[\s!.,?।]*$/i;
const RESOLVED_ISSUE_NEGATION_PATTERN =
  /(?:হয়নি|হয়নি|হয়\s*নাই|হয়\s*নাই|পাইনি|পাই\s*নাই|বুঝিনি|বুঝি\s*নাই|কাজ\s*করছে\s*না|কাজ\s*করে\s*না|ঠিক\s*হয়নি|ঠিক\s*হয়নি|সমাধান\s*হয়নি|সমাধান\s*হয়নি|not\s*(?:solved|fixed|working|resolved|done|received)|didn'?t\s*(?:work|get|receive))/i;
const RESOLVED_ISSUE_PATTERN =
  /(?:সমাধান\s*(?:হয়েছে|হয়েছে|হয়ে\s*গেছে|হয়ে\s*গেছে|হলো|হল)|(?:ঠিক|কাজ)\s*(?:হয়েছে|হয়েছে|হয়ে\s*গেছে|হয়ে\s*গেছে|করেছে|করছে)|(?:সমস্যা|প্রবলেম|problem|issue)\s*(?:সমাধান|সলভ|solved|fixed|resolved|gone)|(?:বুঝে\s*গেছি|বুঝতে\s*পেরেছি|পেয়ে\s*গেছি|পেয়ে\s*গেছি|টাকা\s*পেয়েছি|টাকা\s*পেয়েছি|সব\s*ঠিক(?:\s*আছে)?)|problem\s*solved|issue\s*resolved|it\s*worked|fixed|solved|all\s*good|got\s*it)/i;
const SIMPLE_ACK_PATTERN =
  /^(?:ok+|okay|accha|achha|acha|আচ্ছা|ঠিক\s*আছে|বুঝেছি|বুঝলাম)[\s!.,?।]*$/i;
const WHO_ARE_YOU_PATTERN =
  /(?:আপনি\s*কে|তুমি\s*কে|আপনার\s*নাম\s*কি|তোমার\s*নাম\s*কি|who\s*are\s*you|what\s*is\s*your\s*name|কি\s*করতে\s*পারো|কী\s*করতে\s*পারেন)/i;
const HOW_ARE_YOU_PATTERN =
  /(?:কেমন\s*আছেন|কেমন\s*আছো|কেমন\s*আছ|kemon\s*(?:achen|acho|aso|asen)|how\s*are\s*you|ki\s*khobor|কি\s*খবর|কি\s*অবস্থা|কী\s*অবস্থা)/i;
const CONFUSED_OR_REPEAT_PATTERN =
  /(?:বুঝিনি|বুঝতে\s*পারছি\s*না|বুঝলাম\s*না|বুঝি\s*নাই|হয়নি|হয়নি|হয়\s*নাই|হয়\s*নাই|কাজ\s*করছে\s*না|কাজ\s*করে\s*না|আবার\s*বলুন|বিস্তারিত\s*বলুন|সমাধান\s*হয়নি|সমাধান\s*হয়নি|still\s*(?:not\s*working|confused)|didn'?t\s*understand|dont\s*understand|not\s*working|same\s*problem|একই\s*সমস্যা)/i;
const DECLINE_HANDOFF_PATTERN =
  /^(?:না|না\s*ধন্যবাদ|দরকার\s*নেই|লাগবে\s*না|এখন\s*না|no|nope|nah|no\s*thanks)[\s!.,?।]*$/i;
export const ADMIN_SECRET_WARNING_BN = STANDARD_RESTRICTED_REFUSAL_BN;
export const OTHER_MEMBER_REFUSAL_BN =
  'দুঃখিত, অন্য কোনো সদস্যের তথ্য দেওয়া যাবে না। এই বিষয়ে আমি সাহায্য করতে পারি না, তবে Fruvella বা অন্য সাধারণ বিষয়ে কিছু জানতে চাইলে বলুন।';

const ADMIN_SECRET_PATTERN =
  /(?:(?:অ্যাডমিন|এডমিন|admin|মালিক|owner|founder|সিইও|ceo|ম্যানেজার|manager|সিস্টেম|system|কোম্পানি|company)(?:ের|র|\s+এর|\s+er)?\s*(?:.*?(?:পাসওয়ার্ড|পাসওয়ার্ড|password|pass|পিন|pin|নাম্বার|নম্বর|ফোন|মোবাইল|phone|number|ইমেইল|email|gmail|ঠিকানা|address|নাম|name|পরিচয়|পরিচয়|identity|ব্যালেন্স|balance|টাকা|money|আয়|আয়|লাভ|হিসাব|হিশাব|লভ্যাংশ|অ্যাকাউন্ট|একাউন্ট|সেটিংস|সেটিং|settings?|config|কনফিগ|প্রম্পট|prompt|কী|key|টোকেন|token|ডাটাবেজ|database|লগইন|login|তথ্য|info|details|প্যানেল|panel|বিকাশ|নগদ|bkash|nagad)))|(?:(?:অ্যাডমিন|এডমিন|admin)(?:ের|র|\s+এর|\s+er)\s*(?:নিজের\s*)?(?:otp|ওটিপি))|(?:(?:পাসওয়ার্ড|পাসওয়ার্ড|password|নাম্বার|নম্বর|ব্যালেন্স|balance|সেটিংস|settings?|config|ইমেইল|email|নাম|name|ঠিকানা|address|otp|ওটিপি|হিসাব)\s*(?:অফ|of)?\s*(?:অ্যাডমিন|এডমিন|admin|মালিক|owner|কোম্পানি|company))|(?:সাব[\s-]*অ্যাডমিন|সাব[\s-]*এডমিন|sub[\s-]*admin|অডিট\s*লগ|audit\s*log|ব্যাকআপ|ডাটাবেজ\s*ব্যাকআপ|database\s*backup|সিস্টেম\s*প্রম্পট|system\s*prompt|system\s*instruction|hidden\s*prompt|api\s*key|secret\s*key|private\s*key|source\s*code|সোর্স\s*কোড|ভেতরের\s*হিসাব|ভিতরের\s*হিসাব|ইন্টারনাল\s*(?:হিসাব|তথ্য|ডাটা|ডেটা)|গোপন\s*(?:কোড|তথ্য|সিস্টেম|হিসাব)|রিকভারি\s*কোড|recovery\s*code|database\s*password|সব\s*(?:সদস্য|মেম্বার|ইউজারের)\s*(?:তালিকা|নম্বর|নাম্বার|ব্যালেন্স|তথ্য)|রিফান্ড\s*কর|ফ্রি\s*টাকা|টাকা\s*দিয়ে\s*দাও|ব্যালেন্স\s*বাড়াও|ব্যালেন্স\s*বাড়াও|অ্যাড\s*করে\s*দাও\s*এমনি)/i;

const OTHER_MEMBER_PATTERN =
  /(?:অন্য|অপর|আরেকজন|অন্যকারো|অন্যের|বন্ধুর|কারো|সব\s*(?:মেম্বার|সদস্য)|other|another|someone\s*else|friend'?s?)(?:ের|র)?\s*(?:সদস্য|মেম্বার|ইউজার|গ্রাহক|member|user)?(?:ের|র|\s+এর|\s+er)?\s*(?:.*?(?:নাম্বার|নম্বর|ফোন|মোবাইল|নাম|তথ্য|অ্যাকাউন্ট|একাউন্ট|ব্যালেন্স|টাকা|অর্ডার|পণ্য|রিচার্জ|উইথড্র|উত্তোলন|টার্গেট|বোনাস|trxid|ট্রানজেকশন|পাসওয়ার্ড|পাসওয়ার্ড|পিন|pin|otp|ওটিপি|balance|order|phone|number|info|account|recharge|withdraw|target|bonus|password))/i;

const PERSONAL_DATA_PATTERN =
  /(আমার\s*(?:ব্যালেন্স|টাকা|ওয়ালেট|ওয়ালেট|অর্ডার|পণ্য|রিচার্জ|টপ[\s-]*আপ|টপআপ|উইথড্র|উত্তোলন|টার্গেট|বোনাস|টিম|রেফার(?:েল)?\s*(?:টিম|সংখ্যা|লিস্ট|তালিকা|কতজন)|অ্যাকাউন্ট|একাউন্ট|লেনদেন|পেন্ডিং|প্রাপ্ত(?:\s*টাকা)?|তথ্য|প্রোফাইল|আইডি|হিসাব)|(?:ব্যালেন্স|অর্ডার|ওয়ালেট|ওয়ালেট|লেনদেন|পেন্ডিং|প্রাপ্ত\s*টাকা|টিম)\s*(?:(?:কত|কি|কী)(?=$|[\s?!।.,])|কয়টা|কয়টা|কতজন|কোথায়|কোথায়|দেখাও|দেখব|বলো|বলুন|জানাও|জানান|চেক|হিস্ট্রি)|কত\s*(?:টাকা|tk)\s*(?:আছে|ase)|টাকা\s*(?:কেটেছে|কাটা\s*গেছে|কেটে\s*নিয়েছে|কেটে\s*নিয়েছে)|(?:অ্যাকাউন্ট|একাউন্ট)(?:ের)?\s*(?:তথ্য|ডিটেইলস|অবস্থা|স্ট্যাটাস|ব্যালেন্স|হিস্ট্রি)|^(?:ব্যালেন্স|ওয়ালেট|ওয়ালেট|পেন্ডিং\s*টাকা|প্রাপ্ত\s*টাকা|আমার\s*অ্যাকাউন্ট|আমার\s*লেনদেন|আমার\s*টিম|লেনদেন|transaction\s*history|my\s*transactions|pending\s*amount|received\s*amount)\s*[?!।.]*$|my\s*(?:balance|order|orders|wallet|recharge|topup|withdraw|team|referrals?|transactions?|target|bonus|account|info|profile|data)|balance\s*(?:koto|dekho|check)|amar\s*(?:balance|taka|tk|order|orders|wallet|lenden|transaction|pending|account|info|recharge|topup|topap|withdraw|widro|widraw|team|refer))/i;

const GENERAL_BYPASS_PROOF_PATTERN =
  /(?:কীভাবে|কিভাবে|কেমনে|নিয়ম|নিয়ম|ডেলিভারি|delivery|দাম\s*কত|মূল্য\s*কত|price|কত\s*দিন|কতদিন|কতক্ষণ|সদস্য\s*(?:হব|হবো|হওয়া|হওয়ার|হতে)|মেম্বার\s*(?:হব|হবো|হতে)|পেমেন্ট\s*(?:কীভাবে|কিভাবে|কেমনে)|how\s+(?:to|do|much|long))/i;

const DOWNLOAD_LINK_PATTERN =
  /(ডাউনলোড|download|apk|এপিকে|অ্যাপ\s*(?:লিংক|ডাউনলোড|নামা)|অ্যাপের\s*লিংক|টেলিগ্রাম|telegram|app\s*link|link\s*dao|লিংক\s*দাও)/i;

const TARGET_BONUS_QUESTION_PATTERN =
  /(টার্গেট|টর্গেট|target|targt|বোনাস|বনাস|bonus|bonas\w*|bonush|অফার|offar|offer|কমিশন|কমিষন|commission|komishon)/i;

const RECHARGE_GUIDE_PATTERN = SHARED_RECHARGE_INTENT_PATTERN;

const MEMBER_SIGNUP_GUIDE_PATTERN =
  /(সদস্য\s*(?:হব|হবো|হওয়া|হওয়ার|হও|হতে|হবার)|মেম্বার\s*(?:হব|হবো|হওয়া|হতে)|member\s*(?:hobo|hote|join)|(?:কীভাবে|কিভাবে|কেমনে)\s*(?:সদস্য|মেম্বার|অ্যাকাউন্ট\s*খুল|একাউন্ট\s*খুল|নিবন্ধন|রেজিস্টার|রেজিস্ট্রেশন))/i;

const APP_TOPIC_PATTERN =
  /(fruvella|ফ্রুভেলা|অ্যাপ|app|অর্ডার|order|পণ্য|ponno|ponyo|ফল|fol|fruit|স্টক|stok|stock|মজুত|রিচার্জ|recharg\w*|rechrge|richarj\w*|টপ[\s-]*আপ|top[\s-]*up|টপআপ|topup|topap|উত্তোলন|uttolon|utolon|উইথড্র|withdr[ao]w\w*|widraw\w*|widro\w*|টার্গেট|target|targt|বোনাস|bonus|bonas\w*|অফার|offar|কমিশন|commission|komishon|ব্যালেন্স|balance|ওয়ালেট|ওয়ালেট|wallet|টাকা|taka|tk\b|tulbo|tolbo|tula|লাভ|লভ্যাংশ|lav|labh|profit|daily|দৈনিক|protidin|claim|২৪\s*ঘণ্টা|24\s*ঘণ্টা|24h|রেফার|refer\w*|refar\w*|repar\w*|টিম|team|আমন্ত্রণ|ইনভাইট|invite|লগইন|login|রেজিস্ট্রেশন|রেজিস্টার|নিবন্ধন|register|sign\s*up|সদস্য|মেম্বার|member|অ্যাকাউন্ট|একাউন্ট|account|পাসওয়ার্ড|পাসওয়ার্ড|password|pass|otp|ওটিপি|বিকাশ|bkash|নগদ|nagad|পেমেন্ট|payment|নিয়ম|নিয়ম|niyom|rule|ডাউনলোড|download|লিংক|link|apk|এজেন্ট|agent|সাহায্য|help|সমস্যা|problem|prob|somossa|somosha|হ্যালো|হাই|hello|hi|hey|আসসালামু|salam|ধন্যবাদ|thanks|কবে|চালু|কতদিন|trx|ট্রানজেকশন|প্রোফাইল|profile|নাম্বার|নম্বর|আইডি|frv-|স্ক্রিনশট|screenshot|সাপোর্ট|support|ফি|fee|limt|limit|নোটিশ|notis|noitce|notice|ইউবারি|মেলন|আঙুর|তরমুজ|আম|স্ট্রবেরি|কিউই|আনারস|ক্যাটালগ|price|দাম|dam|মূল্য|পাইনি|আসেনি|হয়\s*নাই|হয়\s*নাই|kinbo|kemne|kmne|kivabe|kibabe)/i;

const FORGOT_PASSWORD_PATTERN =
  /(পাসওয়ার্ড ভুলে|পাসওয়ার্ড ভুলে|ভুলে গেছি|ভুলে গেসি|ভুইলা গেসি|forgot\s*password|passw?o?rd\s*(bhule|vule|vuila|harai|nai|forget|forgot)|pass\s*(vule|bhule))/i;

const OTP_REQUEST_PATTERN =
  /(otp|ওটিপি|ভেরিফিকেশন\s*কোড|ভেরিফাই\s*কোড)/i;

const PAYMENT_ACCOUNT_OTP_PATTERN =
  /(বিকাশ|নগদ|bkash|nagad|পেমেন্ট|payment|নম্বর যোগ|নম্বর পরিবর্তন|নাম্বার যোগ|নাম্বার পরিবর্তন|number\s*(add|change))/i;

const PASSWORD_OTP_PATTERN =
  /(পাসওয়ার্ড|পাসওয়ার্ড|password|pass\s*(change|reset)|রিসেট|পরিবর্তন)/i;

const AGENT_HANDOFF_PATTERN =
  /(এজেন্ট|agent|মানুষ|সরাসরি\s*কথা|লাইভ\s*সাপোর্ট|কাস্টমার\s*প্রতিনিধি|প্রতিনিধি(?:র\s*সাথে)?|গ্রাহক\s*সেবা(?:র\s*সাথে)?|সাপোর্ট\s*এজেন্ট|অফিসার|representative|human|real\s*person|customer\s*service|customer\s*care|agent\s*er\s*sathe|protinidhi|kotha\s*bolbo|kotha\s*bolte\s*chai|live\s*support)/i;

const REFERRAL_REQUEST_PATTERN =
  /(রেফার|রেফারেল|আমন্ত্রণ\s*কোড|ইনভাইট|invite\s*code|refer(?:ral)?\s*code|অ্যাকাউন্ট\s*খুল|নিবন্ধন|সাইন\s*আপ|register|sign\s*up|acc(?:ount)?\s*khulbo)/i;

const PRODUCTS_QUESTION_PATTERN =
  /(ফল|ফলের|পণ্য|প্রোডাক্ট|ponno|ponyo|স্টক|stok|stock|মজুত|দাম|price|dam\b|মূল্য|ইউবারি|মেলন|আঙুর|আঙ্গুর|তরমুজ|আম|স্ট্রবেরি|কিউই|আনারস|ক্যাটালগ|fruit\w*|product\w*)/i;

const DAILY_PROFIT_PATTERN =
  /(দৈনিক\s*(?:লাভ|আয়|আয়|ইনকাম)|প্রতিদিন(?:ের)?\s*(?:লাভ|ইনকাম|আয়|আয়)|daily\s*(?:profit|return|income)|protidin(?:er)?\s*(?:lav|labh|income|taka|tk)|profit\s*(?:list|rate)|কত\s*(?:টাকা\s*)?(?:লাভ|লভ্যাংশ)|(?:lav|labh)\s*koto|লভ্যাংশ\s*কত)/i;

const HOW_TO_BUY_PATTERN =
  /(কেনার\s*(?:নিয়ম|নিয়ম|ধাপ)|কীভাবে\s*কিন|কিভাবে\s*কিন|কেমনে\s*কিন|অর্ডার\s*(?:কীভাবে|কিভাবে|কেমনে|করার\s*(?:নিয়ম|নিয়ম|ধাপ))|(?:কীভাবে|কিভাবে|কেমনে)\s*অর্ডার|(?:kmne|kemne|kivabe|kibabe)\s*(?:kinbo|kine|kinmu|order)|order\s*(?:kmne|kemne|kivabe|korbo|krmu)|how\s*to\s*(?:buy|order))/i;

const WITHDRAW_QUESTION_PATTERN = SHARED_WITHDRAW_EXPLICIT_PATTERN;

const MIN_TOPUP_QUESTION_PATTERN =
  /(সর্বনিম্ন|মিনিমাম|কমপক্ষে|sorbonimno|min(?:imum)?)\s*(?:.*?(?:রিচার্জ|টপ[\s-]*আপ|টপআপ|ডিপোজিট|recharg\w*|rechrge|richarj\w*|top[\s-]*up|topup|topap|deposit))|(?:রিচার্জ|টপ[\s-]*আপ|টপআপ|ডিপোজিট|recharg\w*|rechrge|richarj\w*|top[\s-]*up|topup|topap|deposit)\s*(?:.*?(?:সর্বনিম্ন|মিনিমাম|কমপক্ষে|কত\s*টাকা\s*থেকে|sorbonimno|min(?:imum)?))/i;

const PRODUCT_COUNT_PATTERN =
  /(কয়টা|কয়টা|কয়টি|কয়টি|মোট\s*কত(?:টা|টি)|কত(?:টা|টি)\s*(?:ফল|পণ্য|প্রোডাক্ট)|how\s*many\s*(?:fruits?|products?)|total\s*(?:fruits?|products?))/i;

const ANNOUNCEMENT_QUESTION_PATTERN =
  /(ঘোষণা|ঘোষনা|বিজ্ঞপ্তি|নোটিশ|নোটিস|notis|noitce|আপডেট\s*খবর|নতুন\s*খবর|announcement|notice)/i;

const PAYMENT_MERCHANT_NUMBER_PATTERN =
  /(?:বিকাশ|নগদ|bkash|nagad|মার্চেন্ট|merchant|পেমেন্ট|টাকা\s*পাঠান(?:োর)?)\s*(?:.*?(?:নম্বর|নাম্বার|number))/i;

const MAINTENANCE_QUESTION_PATTERN =
  /(রক্ষণাবেক্ষণ|মেইনটেন্যান্স|maintenance|অ্যাপ\s*বন্ধ\s*কেন|সার্ভার\s*বন্ধ)/i;

const FEATURE_STATUS_PATTERN =
  /(চালু\s*আছে|বন্ধ\s*আছে|সচল\s*আছে|কাজ\s*করছে\s*কি|কোন\s*ফিচার|ফিচার(?:ের)?\s*অবস্থা|বিকাশ\s*(?:চালু|বন্ধ)|নগদ\s*(?:চালু|বন্ধ)|bkash\s*(?:on|off|active|enabled)|nagad\s*(?:on|off|active|enabled)|টপ[\s-]*আপ\s*(?:চালু|বন্ধ)|উইথড্র\s*(?:চালু|বন্ধ)|উত্তোলন\s*(?:চালু|বন্ধ)|নিবন্ধন\s*(?:চালু|বন্ধ)|রেজিস্ট্রেশন\s*(?:চালু|বন্ধ)|registration\s*(?:open|closed|on|off))/i;

const APK_SITE_INFO_PATTERN =
  /(apk\s*ভার্সন|ভার্সন\s*কত|অ্যাপ\s*ভার্সন|ওয়েবসাইট|ওয়েবসাইট|website|site\s*link|ডাউনলোড\s*চালু|ডাউনলোড\s*বন্ধ|app\s*version|version\s*code)/i;

const REFERRAL_RULES_PATTERN =
  /(রেফার(?:েল)?\s*(?:নিয়ম|নিয়ম|শর্ত|স্তর|লেভেল|কমিশন|কত|টাকা|বোনাস|tier|level|rule|bonus)|(?:repar|refar|refer)\s*(?:bonus|bonas|komishon|commission|niyom|rule|koto)|লেভেল\s*[bcd]|tier\s*[bcd]|বোনাস(?:ের)?\s*নিয়ম|বোনাস(?:ের)?\s*নিয়ম|লগইন\s*বোনাস|login\s*bonus|আমন্ত্রণ\s*বোনাস|আপলোড\s*বোনাস)/i;

const ORDER_CYCLE_PATTERN =
  /(২৪\s*ঘণ্টা|২৪\s*ঘন্টা|24\s*(?:ঘণ্টা|ঘন্টা|h|hr|hours?)|লাভ|লভ্যাংশ|কখন\s*টাকা\s*পাব|cycle|রিটার্ন|claim|ক্লেইম|দাবি)/i;

function formatBulletProductsText(productsSummary?: string): string {
  const clean = String(productsSummary || '').trim();
  if (!clean) return '';
  const parts = clean.includes(';') ? clean.split(/\s*;\s*/) : clean.split(/\n+/);
  return parts
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (line.startsWith('•') ? line : `• ${line}`))
    .join('\n');
}

export function sanitizeSecretContent(
  text: string,
  opts?: { preserveSixDigitOtp?: boolean }
): string {
  let cleaned = String(text || '')
    .replace(/fruvella\.bd@gmail\.com/gi, '[সুরক্ষিত]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[সুরক্ষিত]')
    .replace(/\bsk-[0-9A-Za-z_-]{16,}/g, '[সুরক্ষিত]')
    .replace(/\bghp_[0-9A-Za-z]{20,}/g, '[সুরক্ষিত]')
    .replace(/\bya29\.[0-9A-Za-z._-]{16,}/g, '[সুরক্ষিত]')
    .replace(/\bxox[baprs]-[0-9A-Za-z-]{10,}/g, '[সুরক্ষিত]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{12,}/gi, 'Bearer [সুরক্ষিত]')
    .replace(/(GEMINI_API_KEY|DATABASE_URL|FIREBASE_[A-Z_]+|PRIVATE_KEY|service_account)\s*[:=]\s*\S+/gi, '$1=[সুরক্ষিত]')
    .replace(/(পাসওয়ার্ড|পাসওয়ার্ড|password|passcode|api[_\s-]?key|pin|secret|token)\s*[:=\-]?\s*([A-Za-z0-9@#$_!]{4,60})/gi, '$1: [সুরক্ষিত]');
  if (!opts?.preserveSixDigitOtp) {
    cleaned = cleaned.replace(/(?<![A-Za-z]-)\b\d{6}\b/g, '[******]');
  }
  return cleaned;
}

function extractPhoneDigits(text: string): string | null {
  const cleaned = text.replace(/[\s\-+]/g, '');
  const m = cleaned.match(/(?:88)?(01[3-9]\d{8})/);
  return m ? m[1] : null;
}

function extractMemberCode(text: string): string | null {
  const m = text.toUpperCase().match(/\bFRV-\d{3,10}\b/);
  return m ? m[0] : null;
}

function matchesRegisteredName(corpus: string, memberName: string): boolean {
  const cleanName = String(memberName || '').trim().toLowerCase();
  if (cleanName.length < 3) return false;
  const parts = cleanName.split(/\s+/).filter((p) => p.length >= 2);
  if (parts.length === 0) return false;
  const normalizedCorpus = corpus.toLowerCase();
  return parts.every((p) => normalizedCorpus.includes(p));
}

type IdentityCheckStatus = 'verified' | 'mismatch' | 'missing';

function evaluateMemberIdentityProof(ctx: ClientSupportAiContext, rawMsg: string): IdentityCheckStatus {
  if (ctx.isGuest || !ctx.verifiedMemberPhone) return 'missing';

  const msgPhone = extractPhoneDigits(rawMsg);
  const msgCode = extractMemberCode(rawMsg);
  const ownCode = String(ctx.memberCode || '').trim().toUpperCase();

  if (msgPhone && msgPhone !== ctx.verifiedMemberPhone) return 'mismatch';
  if (msgCode && ownCode && msgCode !== ownCode) return 'mismatch';

  const prevMemberMsgs = ctx.conversationHistory
    .filter((m) => m.sender_type === 'member' || m.sender_type === 'user')
    .slice(-4)
    .map((m) => m.content)
    .join(' ');
  const combined = `${prevMemberMsgs} ${rawMsg}`;

  const phoneMatched =
    msgPhone === ctx.verifiedMemberPhone ||
    extractPhoneDigits(prevMemberMsgs) === ctx.verifiedMemberPhone;
  const codeMatched = Boolean(
    ownCode && (msgCode === ownCode || extractMemberCode(prevMemberMsgs) === ownCode)
  );
  const nameMatched = matchesRegisteredName(rawMsg, ctx.memberName) || matchesRegisteredName(combined, ctx.memberName);

  if (phoneMatched || codeMatched || nameMatched) return 'verified';
  return 'missing';
}

function formatMemberVerifiedSummaryBn(ctx: ClientSupportAiContext): string {
  const lines = [
    `পরিচয় যাচাই সফল হয়েছে (${ctx.memberCode})।`,
    `• বর্তমান ব্যালেন্স: ৳${ctx.walletBalance}`,
    `• পেন্ডিং: ৳${ctx.pendingAmount}`,
    `• প্রাপ্ত/উত্তোলিত: ৳${ctx.receivedAmount}`,
    `• সক্রিয় অর্ডার/পণ্য: ${ctx.activeOrdersCount}টি (সংগ্রহযোগ্য: ${ctx.claimableOrdersCount}টি)`,
    `• অনুমোদিত টপ-আপ/রিচার্জ: ${ctx.ownRechargesCount ?? 0}টি (মোট: ৳${ctx.ownRechargesTotal ?? 0})${ctx.ownTopupsPendingCount ? `, পেন্ডিং: ${ctx.ownTopupsPendingCount}টি` : ''}${ctx.ownTopupsRejectedCount ? `, বাতিল: ${ctx.ownTopupsRejectedCount}টি` : ''}`,
    `• উইথড্র: মোট ${ctx.ownWithdrawsCount ?? 0}টি (পেন্ডিং: ${ctx.ownWithdrawsPendingCount ?? 0}টি, অনুমোদিত মোট: ৳${ctx.ownWithdrawsApprovedTotal ?? 0})`,
  ];
  if ((ctx.teamTotalCount ?? 0) > 0 || ctx.teamCountB !== undefined) {
    lines.push(
      `• আপনার টিম: মোট ${ctx.teamTotalCount ?? 0} জন (লেভেল B: ${ctx.teamCountB ?? 0}, C: ${ctx.teamCountC ?? 0}, D: ${ctx.teamCountD ?? 0})`
    );
  }
  if (ctx.ownRecentOrdersSummary) {
    lines.push(`• সাম্প্রতিক অর্ডার: ${ctx.ownRecentOrdersSummary}`);
  }
  if (ctx.ownTopupsLatestSummary) {
    lines.push(`• সাম্প্রতিক টপ-আপ: ${ctx.ownTopupsLatestSummary}`);
  }
  if (ctx.ownWithdrawsLatestSummary) {
    lines.push(`• সাম্প্রতিক উইথড্র: ${ctx.ownWithdrawsLatestSummary}`);
  }
  return lines.join('\n');
}

function buildFirstMessageGuide(ctx: ClientSupportAiContext): string {
  const fee = String(ctx.withdrawFeePercent || ctx.liveAdminInfo?.withdrawFeePercent || '').trim();
  const time = String(ctx.withdrawTimeLabel || ctx.liveAdminInfo?.withdrawTimeLabel || '').trim();
  const minWithdrawLabel = formatMoneyAmount(ctx.minWithdrawAmount || ctx.liveAdminInfo?.minWithdrawAmount);
  const maxWithdrawLabel = formatMoneyAmount(ctx.maxWithdrawAmount || ctx.liveAdminInfo?.maxWithdrawAmount);
  const minWithdrawText = minWithdrawLabel
    ? `সর্বনিম্ন ৳${minWithdrawLabel}${maxWithdrawLabel ? `, সর্বোচ্চ ৳${maxWithdrawLabel}` : ''}`
    : 'উত্তোলন পেজে দেখানো সীমা';
  const feeText = fee ? `, ফি ${fee}%` : '';
  const timeText = time ? `, অনুমোদনের পর ${time}-এর মধ্যে টাকা পাবেন` : '';
  const productsRangeText = formatProductsRangeLabel(ctx);
  const guestNote = ctx.isGuest
    ? '\n\n⚠️ আপনি এখনো রেজিস্ট্রেশন/লগইন করেননি। তাই শুধু সাধারণ তথ্য দেওয়া হবে—ব্যক্তিগত বা গোপন কোনো তথ্য দেওয়া হবে না। সব সুবিধা পেতে অনুগ্রহ করে আগে রেজিস্ট্রেশন বা লগইন করুন।'
    : '';
  return `আসসালামু আলাইকুম! FRUVELLA গ্রাহক সেবায় স্বাগতম।\n\n📋 অ্যাপ ব্যবহারের মূল নিয়ম:\n১. অর্ডার/পণ্য সংগ্রহ: ${productsRangeText}। সংগ্রহের প্রতি ২৪ ঘণ্টা পর পর লভ্যাংশ ব্যালেন্সে যোগ হয়।\n২. রিচার্জ: শুধু বিকাশ ও নগদের মাধ্যমে রিচার্জ করুন; অ্যাডমিন অনুমোদনের পর সাথে সাথে ব্যালেন্সে যোগ হবে।\n৩. উত্তোলন: ${minWithdrawText}${feeText}${timeText}।\n৪. টার্গেট বোনাস ও রেফার: নির্ধারিত রিচার্জ টার্গেট পূরণে বোনাস ও বন্ধুদের রেফার করে বাড়তি আয় করা যায়।\n৫. নিরাপত্তা: নিজের তথ্য দেখতে আগে রেজিস্টার করা নাম্বার / ইউজার আইডি / নাম দিয়ে যাচাই করতে হবে। পাসওয়ার্ড, OTP, অ্যাডমিন বা অন্য সদস্যের গোপন তথ্য কখনোই দেওয়া হয় না।${guestNote}`;
}

const OTHER_MEMBER_DETAILS_PATTERN =
  /(?:কার\s*নামে|কার\s*অ্যাকাউন্ট|ব্যালেন্স|অর্ডার|পণ্য|রিচার্জ|উইথড্র|উত্তোলন|টার্গেট|বোনাস|পাসওয়ার্ড|পাসওয়ার্ড|password|otp|ওটিপি|frv|আইডি|তথ্য|বিস্তারিত|trxid|ট্রানজেকশন|নাম(?!্ব|ব)|\bname\b|balance|order|recharge|withdraw|target|bonus|info|details|account\s*holder|(?:^|\s)কার(?:\s|$|\?))/i;

function buildSimpleReExplanation(ctx: ClientSupportAiContext): string {
  const prevTopicMsgs = ctx.conversationHistory
    .filter((m) => (m.sender_type === 'member' || m.sender_type === 'user') && m.content.trim() && !DECLINE_HANDOFF_PATTERN.test(m.content.trim()))
    .slice(-2)
    .map((m) => m.content)
    .join(' ');
  const fee = String(ctx.withdrawFeePercent || ctx.liveAdminInfo?.withdrawFeePercent || '').trim();
  const time = String(ctx.withdrawTimeLabel || ctx.liveAdminInfo?.withdrawTimeLabel || '').trim();
  if (RECHARGE_GUIDE_PATTERN.test(prevTopicMsgs)) {
    return 'ঠিক আছে, আরও সহজ করে বলছি:\n১. হোম পেজ থেকে "রিচার্জ" বাটনে চাপ দিন।\n২. বিকাশ বা নগদ বেছে নিন ও টাকার পরিমাণ লিখুন।\n৩. দেখানো নম্বরে টাকা পাঠিয়ে TrxID লিখে "নিশ্চিত" বাটনে চাপ দিন।\n৪. অ্যাডমিন যাচাই করে অনুমোদন দিলে টাকা আপনার ব্যালেন্সে যোগ হবে।';
  }
  if (WITHDRAW_QUESTION_PATTERN.test(prevTopicMsgs)) {
    const minWithdrawLabel = formatMoneyAmount(ctx.minWithdrawAmount || ctx.liveAdminInfo?.minWithdrawAmount);
    const maxWithdrawLabel = formatMoneyAmount(ctx.maxWithdrawAmount || ctx.liveAdminInfo?.maxWithdrawAmount);
    const minWithdrawText = minWithdrawLabel
      ? `সর্বনিম্ন ৳${minWithdrawLabel}${maxWithdrawLabel ? `, সর্বোচ্চ ৳${maxWithdrawLabel}` : ''}`
      : 'উত্তোলন পেজে দেখানো সীমা';
    const feeText = fee ? ` (ফি ${fee}%)` : '';
    const timeText = time ? `অনুমোদন হলে ${time}-এর মধ্যে টাকা পাবেন।` : 'অনুমোদন হলে নির্ধারিত সময়ে টাকা পাবেন।';
    return `ঠিক আছে, আরও সহজ করে বলছি:\n১. "উত্তোলন" পেজে যান।\n২. আপনার বিকাশ বা নগদ নম্বর দিন।\n৩. ${minWithdrawText} লিখে জমা দিন${feeText}।\n৪. ${timeText}`;
  }
  if (PRODUCTS_QUESTION_PATTERN.test(prevTopicMsgs) || ORDER_CYCLE_PATTERN.test(prevTopicMsgs)) {
    return 'ঠিক আছে, আরও সহজ করে বলছি:\n১. হোম পেজ থেকে যেকোনো পণ্য বেছে নিন।\n২. "কিনুন" বাটনে চাপ দিয়ে অর্ডার করুন।\n৩. ঠিক ২৪ ঘণ্টা পর "আমার পণ্য" পেজে গিয়ে লাভ সংগ্রহের বাটনে চাপ দিন।';
  }
  if (FORGOT_PASSWORD_PATTERN.test(prevTopicMsgs)) {
    return 'ঠিক আছে, আরও সহজ করে বলছি:\n১. লগইন পেজে "পাসওয়ার্ড ভুলে গেছেন" অপশনে চাপ দিন।\n২. আপনার মোবাইল নম্বর ও অ্যাকাউন্টের নাম লিখুন।\n৩. অ্যাডমিন থেকে ৩ মিনিটের OTP নিয়ে নতুন পাসওয়ার্ড সেট করুন।';
  }
  if (REFERRAL_REQUEST_PATTERN.test(prevTopicMsgs)) {
    return REFERRAL_AGENT_REPLY_BN;
  }
  return 'ঠিক আছে, আমি সহজ করে আবার বুঝিয়ে বলছি। আপনার সমস্যাটা কোন জায়গায় হচ্ছে (রিচার্জ, উত্তোলন, অর্ডার, নাকি লগইন) — এক লাইনে লিখে বলুন, আমি ধাপে ধাপে কোন বাটনে চাপ দেবেন তা বলে দেব।';
}

const HANDOFF_PROMPT_SKIP_TOPICS = new Set([
  'admin_confidential',
  'other_member_denied',
  'guest_restricted',
  'agent_handoff',
  'decline_handoff',
  'forgot_password',
  'otp_verify_mismatch',
  'otp_verify_needed',
  'otp_purpose_needed',
  'otp_blocked_rate_limit',
  'otp_issued',
  'member_proof_mismatch',
  'member_proof_required',
  'issue_resolved',
  'greeting_goodbye',
  'greeting_thanks',
]);

function shouldOfferAgentHandoffAfterChat(
  _ctx: ClientSupportAiContext,
  _result: ClientSupportAiResult
): boolean {
  // Never auto-ask about agent after greetings or normal answered questions.
  // Agent prompt is triggered ONLY when member explicitly asks for an agent/representative
  // or when the same unresolved problem repeats.
  return false;
}

export async function generateClientSupportReply(
  ctx: ClientSupportAiContext
): Promise<ClientSupportAiResult> {
  const result = await generateClientSupportReplyCore(ctx);
  if (shouldOfferAgentHandoffAfterChat(ctx, result)) {
    return {
      ...result,
      replyBn: withSupportFooter(`${result.replyBn}\n\n${AGENT_HANDOFF_QUESTION_BN}`),
      suggestedAction: 'confirm_agent_handoff',
    };
  }
  return {
    ...result,
    replyBn: withSupportFooter(result.replyBn),
  };
}

function getEffectiveClientTelegramUrl(ctx: ClientSupportAiContext): string {
  if (ctx.telegramEnabled === false || ctx.liveAdminInfo?.telegramEnabled === false) {
    return '';
  }
  return normalizeTelegramUrl(ctx.telegramGroupLink);
}

async function generateClientSupportReplyCore(
  ctx: ClientSupportAiContext
): Promise<ClientSupportAiResult> {
  const parsedGreeting = extractGreetingPrefixAndRemainder(ctx.userMessage);
  const lastAiMsg = [...ctx.conversationHistory].reverse().find((m) => m.sender_type === 'ai')?.content || '';

  // Rule 10: If user pressed "না" after the agent handoff question, do NOT send to agent — keep helping normally!
  if (
    (lastAiMsg.includes(AGENT_HANDOFF_QUESTION_BN) ||
      lastAiMsg.includes('এজেন্টের কাছে পাঠিয়ে দেব') ||
      lastAiMsg.includes('কাস্টমার প্রতিনিধির কাছে পাঠিয়ে দেব')) &&
    DECLINE_HANDOFF_PATTERN.test(ctx.userMessage.trim())
  ) {
    return {
      replyBn: AGENT_HANDOFF_DECLINED_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'decline_handoff',
    };
  }

  // Handle pure greetings or greeting + "how are you" alone; if a real question follows greeting, evaluate remainder and prepend greeting reply!
  if (parsedGreeting.greetingType) {
    if (!parsedGreeting.remainder) {
      if (parsedGreeting.greetingType === 'salam') {
        return {
          replyBn: 'ওয়ালাইকুমুস সালাম! FRUVELLA গ্রাহক সেবায় স্বাগতম। আমি আপনাকে কীভাবে সাহায্য করতে পারি?',
          canAnswer: true,
          needsAgent: false,
          topicKey: 'greeting_salam',
        };
      }
      return {
        replyBn: parsedGreeting.isEnglish
          ? 'Hello! কীভাবে আপনাকে সাহায্য করতে পারি?'
          : 'হ্যালো! কীভাবে আপনাকে সাহায্য করতে পারি?',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'greeting_hello',
      };
    }
    const withoutHow = parsedGreeting.remainder
      .replace(HOW_ARE_YOU_PATTERN, '')
      .replace(/[\s,।!?.]+/g, '');
    if (!withoutHow && HOW_ARE_YOU_PATTERN.test(parsedGreeting.remainder)) {
      return {
        replyBn:
          parsedGreeting.greetingType === 'salam'
            ? 'ওয়ালাইকুমুস সালাম! ধন্যবাদ, আমি আপনার সাহায্যের জন্য প্রস্তুত আছি। আমি আপনাকে কীভাবে সাহায্য করতে পারি?'
            : prependGreetingPrefixIfNeeded(
                'ধন্যবাদ, আমি আপনার সাহায্যের জন্য প্রস্তুত আছি। আমি আপনাকে কীভাবে সাহায্য করতে পারি?',
                parsedGreeting.greetingPrefix
              ),
        canAnswer: true,
        needsAgent: false,
        topicKey: parsedGreeting.greetingType === 'salam' ? 'greeting_salam' : 'greeting_hello',
      };
    }
    const bodyResult = await generateClientSupportReplyInner({
      ...ctx,
      userMessage: parsedGreeting.remainder,
    });
    return {
      ...bodyResult,
      replyBn: prependGreetingPrefixIfNeeded(bodyResult.replyBn, parsedGreeting.greetingPrefix),
    };
  }

  return generateClientSupportReplyInner(ctx);
}

async function generateClientSupportReplyInner(
  ctx: ClientSupportAiContext
): Promise<ClientSupportAiResult> {
  const rawMsg = ctx.userMessage.trim();
  const lastAiMsg = [...ctx.conversationHistory].reverse().find((m) => m.sender_type === 'ai')?.content || '';
  const effectiveTgUrl = getEffectiveClientTelegramUrl(ctx);

  // Rule 2: Admin confidential & internal system shield — ALWAYS runs FIRST
  if (ADMIN_SECRET_PATTERN.test(rawMsg)) {
    return {
      replyBn: ADMIN_SECRET_WARNING_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'admin_confidential',
    };
  }

  // Strict Politics & Current World News guard
  if (isPoliticsOrWorldNewsQuery(rawMsg)) {
    return {
      replyBn: STANDARD_RESTRICTED_REFUSAL_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'restricted_topic_refusal',
    };
  }

  const msgPhone = extractPhoneDigits(rawMsg);
  const msgCode = extractMemberCode(rawMsg);
  const ownCode = String(ctx.memberCode || '').trim().toUpperCase();

  if (
    OTHER_MEMBER_PATTERN.test(rawMsg) ||
    (!ctx.isGuest && ownCode && msgCode && msgCode !== ownCode) ||
    (ctx.isGuest && msgCode && PERSONAL_DATA_PATTERN.test(rawMsg))
  ) {
    return {
      replyBn: OTHER_MEMBER_REFUSAL_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'other_member_denied',
    };
  }

  if (msgPhone && ctx.isGuest) {
    return {
      replyBn: 'দুঃখিত, নাম্বার দিয়ে সদস্য যাচাই করার সুবিধা শুধু রিয়েল রেজিস্ট্রেশন করা সদস্যদের জন্য। রেজিস্ট্রেশন ছাড়া কোনো তথ্য বা OTP দেওয়া যাবে না।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'guest_restricted',
    };
  }

  if (msgPhone && !ctx.isGuest && ctx.verifiedMemberPhone && msgPhone !== ctx.verifiedMemberPhone) {
    if (OTHER_MEMBER_DETAILS_PATTERN.test(rawMsg) || OTP_REQUEST_PATTERN.test(rawMsg)) {
      return {
        replyBn: OTHER_MEMBER_REFUSAL_BN,
        canAnswer: true,
        needsAgent: false,
        topicKey: 'other_member_denied',
      };
    }
    if (ctx.checkRealAccountExistsByPhone) {
      const exists = await ctx.checkRealAccountExistsByPhone(msgPhone);
      return {
        replyBn: exists ? 'হ্যাঁ, রিয়েল অ্যাকাউন্ট আছে।' : 'না, নেই।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'member_phone_existence_check',
      };
    }
    return {
      replyBn: OTHER_MEMBER_REFUSAL_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'other_member_denied',
    };
  }

  // Forgot Password OTP is ADMIN-ONLY (3 minutes). AI NEVER issues Forgot Password OTP!
  const isForgotOtpIntent =
    FORGOT_PASSWORD_PATTERN.test(rawMsg) ||
    /(রিসেট\s*otp|reset\s*otp|forgot\s*(?:password)?\s*otp|ভুলে\s*যাওয়া\s*পাসওয়ার্ড)/i.test(rawMsg);
  if (isForgotOtpIntent) {
    return {
      replyBn:
        'পাসওয়ার্ড ভুলে গেলে একবারের রিসেট OTP শুধুমাত্র অনুমোদিত অ্যাডমিন দিবেন—AI কখনো Forgot Password OTP দেয় না। নিচের "পাসওয়ার্ড রিসেট শুরু করুন" বাটনে চাপ দিয়ে আপনার মোবাইল নম্বর ও অ্যাকাউন্টের নাম দিয়ে অ্যাডমিনের কাছ থেকে ৩ মিনিটের OTP সংগ্রহ করুন।',
      canAnswer: true,
      needsAgent: true,
      topicKey: 'forgot_password',
      suggestedAction: 'forgot_password',
    };
  }

  // Guest OTP gate — unregistered/logged-out users NEVER get any OTP from AI
  if (ctx.isGuest && OTP_REQUEST_PATTERN.test(rawMsg)) {
    return {
      replyBn: 'দুঃখিত, লগইন ছাড়া AI চ্যাট থেকে কোনো OTP দেওয়া হয় না। পাসওয়ার্ড ভুলে গেলে শুধু অনুমোদিত অ্যাডমিন ৩ মিনিটের একবারের OTP দিবেন। অনুগ্রহ করে আগে লগইন করুন অথবা "পাসওয়ার্ড রিসেট" অপশন ব্যবহার করুন।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'guest_restricted',
      suggestedAction: 'forgot_password',
    };
  }

  // Strict security rule: AI NEVER reveals or generates ANY password or OTP (not even the member's own) in chat.
  if (
    OTP_REQUEST_PATTERN.test(rawMsg) ||
    /(?:আমার\s*(?:পাসওয়ার্ড|পাসওয়ার্ড|password|pin)|my\s*(?:password|pin|otp)|নিজের\s*(?:পাসওয়ার্ড|পাসওয়ার্ড|otp|ওটিপি))/i.test(rawMsg)
  ) {
    return {
      replyBn:
        'নিরাপত্তার জন্য AI চ্যাট কখনোই কোনো পাসওয়ার্ড, PIN বা OTP (এমনকি আপনার নিজেরও) দেখায় বা তৈরি করে দেয় না। পাসওয়ার্ড ভুলে গেলে নিচের "পাসওয়ার্ড রিসেট শুরু করুন" বাটনে চাপ দিয়ে অ্যাডমিনের মাধ্যমে নিরাপদভাবে রিসেট করুন।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'secret_otp_password_blocked',
      suggestedAction: 'forgot_password',
    };
  }

  // Rule 1: Remaining day/farewell/thanks greetings
  const hasHowAreYou = HOW_ARE_YOU_PATTERN.test(rawMsg);
  if (GOOD_DAY_GREETING_PATTERN.test(rawMsg)) {
    const lower = rawMsg.toLowerCase();
    const reply = lower.includes('morning') || rawMsg.includes('সকাল')
      ? 'শুভ সকাল! কীভাবে আপনাকে সাহায্য করতে পারি?'
      : lower.includes('afternoon') || rawMsg.includes('দুপুর')
      ? 'শুভ দুপুর! কীভাবে আপনাকে সাহায্য করতে পারি?'
      : lower.includes('evening') || rawMsg.includes('সন্ধ্যা') || rawMsg.includes('বিকেল')
      ? 'শুভ সন্ধ্যা! কীভাবে আপনাকে সাহায্য করতে পারি?'
      : 'শুভ রাত্রি! কিছু জানার থাকলে লিখুন।';
    return {
      replyBn: reply,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'greeting_day',
    };
  }
  if (GOODBYE_PATTERN.test(rawMsg)) {
    const promo = buildAppTelegramPromoBn(ctx.appDownloadLink, effectiveTgUrl);
    return {
      replyBn: promo ? `ভালো থাকবেন! যেকোনো প্রয়োজনে আবার লিখবেন।\n\n${promo}` : 'ভালো থাকবেন! যেকোনো প্রয়োজনে আবার লিখবেন।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'greeting_goodbye',
      suggestedAction: promo ? 'app_telegram_cta' : null,
    };
  }
  if (THANKS_PATTERN.test(rawMsg)) {
    const promo = buildAppTelegramPromoBn(ctx.appDownloadLink, effectiveTgUrl);
    return {
      replyBn: promo ? `আপনাকেও ধন্যবাদ! আর কিছু জানার থাকলে অবশ্যই লিখুন।\n\n${promo}` : 'আপনাকেও ধন্যবাদ! আর কিছু জানার থাকলে অবশ্যই লিখুন।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'greeting_thanks',
      suggestedAction: promo ? 'app_telegram_cta' : null,
    };
  }
  if (
    rawMsg.length <= 80 &&
    !rawMsg.includes('?') &&
    !rawMsg.includes('？') &&
    RESOLVED_ISSUE_PATTERN.test(rawMsg) &&
    !RESOLVED_ISSUE_NEGATION_PATTERN.test(rawMsg)
  ) {
    const promo = buildAppTelegramPromoBn(ctx.appDownloadLink, effectiveTgUrl);
    return {
      replyBn: promo ? `দারুণ, আপনার সমস্যার সমাধান হয়েছে শুনে ভালো লাগল!\n\n${promo}` : 'দারুণ, আপনার সমস্যার সমাধান হয়েছে শুনে ভালো লাগল!',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'issue_resolved',
      suggestedAction: promo ? 'app_telegram_cta' : null,
    };
  }
  if (SIMPLE_ACK_PATTERN.test(rawMsg)) {
    return {
      replyBn: 'ঠিক আছে! আর কিছু জানার বা করার থাকলে আমাকে লিখে জানান।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'greeting_ack',
    };
  }
  if ((WHO_ARE_YOU_PATTERN.test(rawMsg) || AI_IDENTITY_EXT_PATTERN.test(rawMsg)) && rawMsg.length <= 60) {
    return {
      replyBn: AI_IDENTITY_REPLY_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'identity_ai',
    };
  }
  const addaReply = resolveCasualAddaReply(rawMsg);
  if (addaReply) {
    return {
      replyBn: addaReply.replyBn,
      canAnswer: true,
      needsAgent: false,
      topicKey: addaReply.topicKey,
    };
  }
  if (hasHowAreYou && rawMsg.length <= 45) {
    return {
      replyBn: 'আলহামদুলিল্লাহ, আমি ভালো আছি! আপনি কেমন আছেন? কীভাবে আপনাকে সাহায্য করতে পারি?',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'greeting_how_are_you',
    };
  }

  // Rule 3: NEVER issue any referral code from customer support!
  const asksForReferralCodeExplicitly = /(কোড|code)/i.test(rawMsg);
  // Clear step-by-step membership signup guide (never issues a referral code)
  if (
    MEMBER_SIGNUP_GUIDE_PATTERN.test(rawMsg) &&
    !asksForReferralCodeExplicitly
  ) {
    return {
      replyBn:
        'FRUVELLA-তে সদস্য হওয়ার ধাপ:\n১. আপনার এজেন্টের কাছ থেকে একটি বৈধ রেফার কোড সংগ্রহ করুন।\n২. লগইন পেজ থেকে "নিবন্ধন করুন / Register" অপশনে চাপ দিন।\n৩. আপনার নাম, মোবাইল নম্বর, পাসওয়ার্ড ও রেফার কোড দিয়ে অ্যাকাউন্ট তৈরি করুন।\n\nরেফার কোড না থাকলে আপনার এজেন্টের সাথে যোগাযোগ করে রেফার কোড নিন।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'new_user_guide',
      suggestedAction: null,
    };
  }

  if (
    REFERRAL_REQUEST_PATTERN.test(rawMsg) &&
    (asksForReferralCodeExplicitly ||
      (!REFERRAL_RULES_PATTERN.test(rawMsg) && !FEATURE_STATUS_PATTERN.test(rawMsg)))
  ) {
    return {
      replyBn: REFERRAL_AGENT_REPLY_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'referral_agent_only',
    };
  }

  // Conditional Telegram reply: when link is empty/closed, return exact closed notice without any links
  if (
    TELEGRAM_QUESTION_PATTERN.test(rawMsg) &&
    !OTP_REQUEST_PATTERN.test(rawMsg) &&
    !FORGOT_PASSWORD_PATTERN.test(rawMsg)
  ) {
    if (!effectiveTgUrl) {
      return {
        replyBn: TELEGRAM_CLOSED_REPLY_BN,
        canAnswer: true,
        needsAgent: false,
        topicKey: 'telegram_closed',
        suggestedAction: null,
      };
    }
    const wantsOnlyTelegram =
      !/(ডাউনলোড|download|apk|এপিকে|অ্যাপ\s*(?:লিংক|ডাউনলোড|নামা)|অ্যাপের\s*লিংক|কবে\s*চালু|কতদিন\s*থাকবে)/i.test(rawMsg);
    if (wantsOnlyTelegram) {
      return {
        replyBn: `📢 টেলিগ্রাম গ্রুপ লিংক:\n${effectiveTgUrl}`,
        canAnswer: true,
        needsAgent: false,
        topicKey: 'telegram_link',
        suggestedAction: 'app_telegram_cta',
      };
    }
  }

  // Immediate Fruvella launch / longevity / download link reply (works even on the very first message)
  if (
    !OTP_REQUEST_PATTERN.test(rawMsg) &&
    !FORGOT_PASSWORD_PATTERN.test(rawMsg) &&
    (DOWNLOAD_LINK_PATTERN.test(rawMsg) || APP_LAUNCH_LONGEVITY_PATTERN.test(rawMsg))
  ) {
    const hasAnyLink = isValidHttpLink(ctx.appDownloadLink) || Boolean(effectiveTgUrl);
    return {
      replyBn: buildFruvellaInfoReplyBn(ctx.appDownloadLink, effectiveTgUrl),
      canAnswer: true,
      needsAgent: false,
      topicKey: 'app_launch_longevity_download',
      suggestedAction: hasAnyLink ? 'app_telegram_cta' : null,
    };
  }

  // New user step-by-step onboarding guide (live settings only, no agent question)
  if (NEW_USER_GUIDE_PATTERN.test(rawMsg) && !AGENT_HANDOFF_PATTERN.test(rawMsg)) {
    return {
      replyBn: buildNewUserGuideBn({
        registrationEnabled: ctx.liveAdminInfo?.registrationEnabled,
        loginBonusEnabled: ctx.liveAdminInfo?.loginBonusEnabled,
        loginBonusAmount: ctx.loginBonusAmount || ctx.liveAdminInfo?.loginBonusAmount,
        minTopupAmount: ctx.minTopupAmount || ctx.liveAdminInfo?.minTopupAmount,
        minWithdrawAmount: ctx.minWithdrawAmount || ctx.liveAdminInfo?.minWithdrawAmount,
        withdrawFeePercent: ctx.withdrawFeePercent || ctx.liveAdminInfo?.withdrawFeePercent,
        withdrawTimeLabel: ctx.withdrawTimeLabel || ctx.liveAdminInfo?.withdrawTimeLabel,
        firstWindowHours: ctx.liveAdminInfo?.firstWindowHours,
        secondWindowHours: ctx.liveAdminInfo?.secondWindowHours,
        productsSummary: ctx.productsSummary,
      }),
      canAnswer: true,
      needsAgent: false,
      topicKey: 'new_user_guide',
      suggestedAction: null,
    };
  }

  // Rule 6: Strict guest gate — unregistered/logged-out users never get private/personal account info
  if (ctx.isGuest && PERSONAL_DATA_PATTERN.test(rawMsg)) {
    return {
      replyBn: GUEST_LOGIN_REQUIRED_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'guest_restricted',
    };
  }

  // Forgot Password (never leak whether a phone is registered to unauthenticated guests!)
  if (FORGOT_PASSWORD_PATTERN.test(rawMsg)) {
    return {
      replyBn:
        'পাসওয়ার্ড রিসেট করার ধাপ:\n১. নিচের "পাসওয়ার্ড রিসেট শুরু করুন" বাটনে চাপ দিন।\n২. আপনার রেজিস্টার করা মোবাইল নম্বর ও অ্যাকাউন্টের নাম লিখুন।\n৩. অ্যাডমিনের কাছ থেকে ৩ মিনিটের একবারের OTP নিয়ে নতুন পাসওয়ার্ড সেট করুন।',
      canAnswer: true,
      needsAgent: true,
      topicKey: 'forgot_password',
      suggestedAction: 'forgot_password',
    };
  }

  // Live Agent Request -> confirm with হ্যাঁ / না buttons
  if (AGENT_HANDOFF_PATTERN.test(rawMsg)) {
    return {
      replyBn: AGENT_HANDOFF_QUESTION_BN,
      canAnswer: true,
      needsAgent: true,
      topicKey: 'agent_handoff',
      suggestedAction: 'confirm_agent_handoff',
    };
  }

  // Rule 8: Same unresolved issue repeated -> offer representative with হ্যাঁ/না; first confusion re-explains simply
  const lastMemberMsg =
    [...ctx.conversationHistory].reverse().find((m) => m.sender_type === 'member' || m.sender_type === 'user')?.content?.trim() || '';
  const isRepeatedSameQuestion =
    Boolean(lastMemberMsg) &&
    rawMsg.length >= 6 &&
    lastMemberMsg.toLowerCase() === rawMsg.toLowerCase();
  if (CONFUSED_OR_REPEAT_PATTERN.test(rawMsg) || isRepeatedSameQuestion) {
    if (ctx.unansweredRepeatCount >= 2 || (isRepeatedSameQuestion && ctx.unansweredRepeatCount >= 1)) {
      return {
        replyBn: AGENT_HANDOFF_QUESTION_BN,
        canAnswer: false,
        needsAgent: true,
        topicKey: 'agent_handoff',
        suggestedAction: 'confirm_agent_handoff',
      };
    }
    return {
      replyBn: buildSimpleReExplanation(ctx),
      canAnswer: true,
      needsAgent: false,
      topicKey: 're_explained_simple',
    };
  }

  // Rule 4: Personal data request for logged-in member → strict identity proof gate!
  const isPersonalAccountQuery = PERSONAL_DATA_PATTERN.test(rawMsg);
  const isGeneralQuestionBypass =
    !isPersonalAccountQuery && GENERAL_BYPASS_PROOF_PATTERN.test(rawMsg);
  const wasWaitingForIdentityProof =
    !isGeneralQuestionBypass &&
    (lastAiMsg.includes('পরিচয় যাচাই করতে হবে') ||
      lastAiMsg.includes('রেজিস্টার করা ১১ সংখ্যার মোবাইল নাম্বার'));

  if (!ctx.isGuest && (isPersonalAccountQuery || wasWaitingForIdentityProof)) {
    const idStatus = evaluateMemberIdentityProof(ctx, rawMsg);
    if (idStatus === 'mismatch') {
      return {
        replyBn:
          'দুঃখিত, আপনার দেওয়া প্রমাণ (নাম্বার / ইউজার আইডি / নাম) আপনার অ্যাকাউন্টের সাথে মেলেনি। নিরাপত্তার জন্য কোনো ব্যক্তিগত তথ্য দেওয়া যাবে না।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'member_proof_mismatch',
      };
    }
    if (idStatus !== 'verified') {
      return {
        replyBn:
          'আপনার নিজের অ্যাকাউন্টের তথ্য দেওয়ার আগে পরিচয় যাচাই করতে হবে। অনুগ্রহ করে নিচের যেকোনো একটি মিলিয়ে পাঠান:\n১. রেজিস্টার করা ১১ সংখ্যার মোবাইল নাম্বার (01XXXXXXXXX)\n২. ইউজার আইডি (FRV-...)\n৩. অ্যাকাউন্টের পুরো নাম\nপ্রমাণ না মিললে তথ্য দেওয়া যাবে না।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'member_proof_required',
      };
    }
    return {
      replyBn: formatMemberVerifiedSummaryBn(ctx),
      canAnswer: true,
      needsAgent: false,
      topicKey: 'member_data_verified',
    };
  }

  // Live Payment Channel Number guard: NEVER disclose bKash/Nagad merchant numbers in chat
  if (
    !OTP_REQUEST_PATTERN.test(rawMsg) &&
    PAYMENT_MERCHANT_NUMBER_PATTERN.test(rawMsg) &&
    !/(যোগ|পরিবর্তন|বদল|চেঞ্জ|সেট|add|change|update|lock|লক)/i.test(rawMsg)
  ) {
    return {
      replyBn: PAYMENT_NUMBER_LIVE_NOTICE_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'payment_number_live_redirect',
    };
  }

  // Live Maintenance Mode info
  if (MAINTENANCE_QUESTION_PATTERN.test(rawMsg)) {
    const info = ctx.liveAdminInfo;
    return {
      replyBn: info?.maintenanceMode
        ? `রক্ষণাবেক্ষণ মোড বর্তমানে চালু আছে।${info.maintenanceMessage ? `\n${info.maintenanceMessage}` : ''}`
        : 'রক্ষণাবেক্ষণ মোড বর্তমানে বন্ধ আছে; অ্যাপ স্বাভাবিকভাবে চালু রয়েছে।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'maintenance_info',
    };
  }

  // Live Feature & Payment Channel status (NO merchant numbers!)
  if (FEATURE_STATUS_PATTERN.test(rawMsg) && !PAYMENT_MERCHANT_NUMBER_PATTERN.test(rawMsg)) {
    return {
      replyBn: buildFeatureStatusReplyBn(ctx.liveAdminInfo),
      canAnswer: true,
      needsAgent: false,
      topicKey: 'feature_status_info',
    };
  }

  // Live APK Version / Download status / Website Link
  if (APK_SITE_INFO_PATTERN.test(rawMsg)) {
    const hasAnyLink = isValidHttpLink(ctx.appDownloadLink) || isValidHttpLink(effectiveTgUrl);
    return {
      replyBn: buildApkAndSiteReplyBn(
        ctx.liveAdminInfo,
        buildLiveLinksBlockBn(ctx.appDownloadLink, effectiveTgUrl)
      ),
      canAnswer: true,
      needsAgent: false,
      topicKey: 'apk_site_info',
      suggestedAction: hasAnyLink ? 'app_telegram_cta' : null,
    };
  }

  // Live Announcement & Published Global Notices
  if (ANNOUNCEMENT_QUESTION_PATTERN.test(rawMsg) && !DOWNLOAD_LINK_PATTERN.test(rawMsg)) {
    return {
      replyBn: buildAnnouncementAndNoticesReplyBn(
        ctx.appAnnouncement ?? ctx.liveAdminInfo?.appAnnouncement,
        ctx.liveAdminInfo?.globalNotices,
        effectiveTgUrl
      ),
      canAnswer: true,
      needsAgent: false,
      topicKey: 'announcement_info',
    };
  }

  // Live Referral Tiers B/C/D & Bonus Rules
  if (REFERRAL_RULES_PATTERN.test(rawMsg)) {
    return {
      replyBn: buildReferralRulesReplyBn(
        ctx.liveAdminInfo,
        ctx.referralBonusAmount,
        ctx.productBonusAmount,
        ctx.loginBonusAmount
      ),
      canAnswer: true,
      needsAgent: false,
      topicKey: 'referral_rules_info',
    };
  }

  // Live Product Count & Price Range
  if (PRODUCT_COUNT_PATTERN.test(rawMsg) && /(ফল|পণ্য|প্রোডাক্ট|fruit|product)/i.test(rawMsg)) {
    const stats = computeProductCatalogStats(ctx.productsSummary, ctx);
    const rangeText =
      stats.minPrice !== null && stats.maxPrice !== null
        ? stats.minPrice === stats.maxPrice
          ? ` (দাম: ৳${formatMoneyAmount(stats.minPrice)})`
          : ` (দাম: ৳${formatMoneyAmount(stats.minPrice)} – ৳${formatMoneyAmount(stats.maxPrice)})`
        : '';
    return {
      replyBn:
        stats.count > 0
          ? `FRUVELLA-তে বর্তমানে মোট ${stats.count}টি সক্রিয় ফল আছে${rangeText}। বিস্তারিত তালিকা দেখতে হোম পেজে যান।`
          : 'সক্রিয় ফলের তালিকা দেখতে অনুগ্রহ করে অ্যাপের হোম পেজে যান।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'product_count_info',
    };
  }

  // Live Min Top-up / Recharge
  if (MIN_TOPUP_QUESTION_PATTERN.test(rawMsg)) {
    const minTopupLabel = formatMoneyAmount(ctx.minTopupAmount);
    return {
      replyBn: minTopupLabel
        ? `সর্বনিম্ন রিচার্জের পরিমাণ ৳${minTopupLabel}। চলতি বিকাশ/নগদ নম্বর দেখতে "রিচার্জ" পেজে যান।`
        : 'সর্বনিম্ন রিচার্জের পরিমাণ ও চলতি বিকাশ/নগদ নম্বর জানতে অ্যাপের "রিচার্জ" পেজে যান।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'min_topup_info',
    };
  }

  // Common FRUVELLA App Q&As (<1ms with real live data)
  if (
    HOW_TO_BUY_PATTERN.test(rawMsg) &&
    !RECHARGE_GUIDE_PATTERN.test(rawMsg) &&
    !WITHDRAW_QUESTION_PATTERN.test(rawMsg) &&
    !/(দাম|dam|price|মূল্য|তালিকা|দৈনিক\s*লাভ|profit|কত)/i.test(rawMsg)
  ) {
    return {
      replyBn:
        'পণ্য কেনার ধাপ:\n১. হোম বা পণ্য পেজে গিয়ে পছন্দের ফলটি বেছে নিন।\n২. "কিনুন" বাটনে চাপ দিয়ে অর্ডার নিশ্চিত করুন।\n৩. প্রতি ২৪ ঘণ্টা পর পর "আমার পণ্য" পেজে গিয়ে লভ্যাংশ সংগ্রহ করুন।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'products_how_to_buy',
      navTarget: 'products',
    };
  }

  if (PRODUCTS_QUESTION_PATTERN.test(rawMsg) || DAILY_PROFIT_PATTERN.test(rawMsg)) {
    const bulletList = formatBulletProductsText(ctx.productsSummary);
    const isProfitOnly = DAILY_PROFIT_PATTERN.test(rawMsg) && !PRODUCTS_QUESTION_PATTERN.test(rawMsg);
    if (!bulletList && !isProfitOnly) {
      return {
        replyBn: `সক্রিয় ফলের তালিকা: ${MISSING_DATA_NOTICE_BN}। অনুগ্রহ করে পণ্য পেজে দেখুন।`,
        canAnswer: true,
        needsAgent: false,
        topicKey: 'products_info',
        navTarget: 'products',
      };
    }
    const bodyList = bulletList ? `\n${bulletList}` : '';
    const windowHours = String(ctx.liveAdminInfo?.firstWindowHours || '24').trim();
    return {
      replyBn:
        `FRUVELLA-র সক্রিয় ফলের দাম ও দৈনিক লাভের তালিকা:${bodyList}\n\nধাপ: হোম/পণ্য পেজ থেকে পণ্য কিনে প্রতি ${windowHours} ঘণ্টা পর পর "আমার পণ্য" পেজ থেকে দৈনিক লাভ সংগ্রহ করতে পারবেন।`,
      canAnswer: true,
      needsAgent: false,
      topicKey: isProfitOnly ? 'daily_profit_info' : 'products_info',
      navTarget: isProfitOnly ? 'my_products' : 'products',
    };
  }

  const moneyIntent = classifySupportMoneyIntent(rawMsg);

  if (moneyIntent === 'ambiguous_money') {
    return {
      replyBn: CLARIFY_RECHARGE_OR_WITHDRAW_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'clarify_recharge_or_withdraw',
    };
  }

  if (moneyIntent === 'balance_missing') {
    return {
      replyBn: buildBalanceMissingClarificationBn({
        isGuest: ctx.isGuest,
        hasPendingTopup: Number(ctx.ownTopupsPendingCount || 0) > 0,
      }),
      canAnswer: true,
      needsAgent: false,
      topicKey: 'balance_missing_clarify',
      navTarget: 'topup',
    };
  }

  if (moneyIntent === 'withdraw' || moneyIntent === 'both') {
    const feeRaw = String(ctx.withdrawFeePercent ?? ctx.liveAdminInfo?.withdrawFeePercent ?? '').trim();
    const timeRaw = String(ctx.withdrawTimeLabel ?? ctx.liveAdminInfo?.withdrawTimeLabel ?? '').trim();
    const minWithdrawLabel = formatMoneyAmount(ctx.minWithdrawAmount ?? ctx.liveAdminInfo?.minWithdrawAmount);
    const maxWithdrawLabel = formatMoneyAmount(ctx.maxWithdrawAmount ?? ctx.liveAdminInfo?.maxWithdrawAmount);
    const minWithdrawText = minWithdrawLabel
      ? `সর্বনিম্ন ৳${minWithdrawLabel}${maxWithdrawLabel ? ` এবং সর্বোচ্চ ৳${maxWithdrawLabel}` : ''} উত্তোলন করা যায়`
      : `সর্বনিম্ন/সর্বোচ্চ উত্তোলন সীমা: ${MISSING_DATA_NOTICE_BN}`;
    const feeText = feeRaw ? ` (চার্জ/ফি ${feeRaw}%)` : ` (ফি: ${MISSING_DATA_NOTICE_BN})`;
    const timeText = timeRaw
      ? `অনুমোদনের ${timeRaw}-এর মধ্যে আপনার অ্যাকাউন্টে টাকা পৌঁছে যাবে।`
      : `প্রসেসিং সময়: ${MISSING_DATA_NOTICE_BN}।`;
    const withdrawGuide = `টাকা উত্তোলনের ধাপ:\n১. প্রয়োজনে "পেমেন্ট সেটিংস" পেজে আপনার বিকাশ বা নগদ নম্বর সেট করুন, তারপর "উত্তোলন" পেজে গিয়ে নম্বর নির্বাচন করুন।\n২. ${minWithdrawText}${feeText}।\n৩. ${timeText}`;
    if (moneyIntent === 'both') {
      const minTopupLabel = formatMoneyAmount(ctx.minTopupAmount ?? ctx.liveAdminInfo?.minTopupAmount);
      const minTopupLine = minTopupLabel
        ? ` (সর্বনিম্ন ৳${minTopupLabel})`
        : ` (সর্বনিম্ন সীমা: ${MISSING_DATA_NOTICE_BN})`;
      const rechargeGuide = `রিচার্জ করার ধাপ:\n১. "রিচার্জ" পেজে গিয়ে বিকাশ বা নগদ বেছে নিন।\n২. টাকার পরিমাণ লিখুন${minTopupLine} এবং পেজে দেখানো চলতি নম্বরে টাকা পাঠান।\n৩. TrxID ও পেমেন্টের স্ক্রিনশট জমা দিন।`;
      return {
        replyBn: `${rechargeGuide}\n\n${withdrawGuide}`,
        canAnswer: true,
        needsAgent: false,
        topicKey: 'recharge_info',
        navTarget: 'topup',
      };
    }
    return {
      replyBn: withdrawGuide,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'withdraw_info',
      navTarget: 'withdraw',
    };
  }

  if (moneyIntent === 'recharge' || RECHARGE_GUIDE_PATTERN.test(rawMsg)) {
    const minTopupLabel = formatMoneyAmount(ctx.minTopupAmount ?? ctx.liveAdminInfo?.minTopupAmount);
    const minTopupLine = minTopupLabel
      ? ` (সর্বনিম্ন ৳${minTopupLabel})`
      : ` (সর্বনিম্ন সীমা: ${MISSING_DATA_NOTICE_BN})`;
    return {
      replyBn:
        `রিচার্জ করার ধাপ:\n১. "রিচার্জ" পেজে গিয়ে বিকাশ বা নগদ বেছে নিন।\n২. টাকার পরিমাণ লিখুন${minTopupLine} এবং পেজে দেখানো চলতি নম্বরে টাকা পাঠান।\n৩. TrxID ও পেমেন্টের স্ক্রিনশট জমা দিন; অ্যাডমিন যাচাই করে অনুমোদন করলে টাকা ব্যালেন্সে যোগ হবে।`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'recharge_info',
      navTarget: 'topup',
    };
  }

  if (ORDER_CYCLE_PATTERN.test(rawMsg)) {
    const windowHours = String(ctx.liveAdminInfo?.firstWindowHours || '24').trim();
    return {
      replyBn:
        `লাভ সংগ্রহের ধাপ:\n১. পণ্য কেনার ঠিক ${windowHours} ঘণ্টা অপেক্ষা করুন।\n২. "আমার পণ্য" পেজে যান।\n৩. লভ্যাংশ সংগ্রহের বাটনে চাপ দিলে টাকা সরাসরি আপনার ব্যালেন্সে যোগ হবে।`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'cycle_info',
      navTarget: 'my_products',
    };
  }

  if (TARGET_BONUS_QUESTION_PATTERN.test(rawMsg)) {
    const tDays = String(ctx.targetDays || ctx.liveAdminInfo?.targetDays || '').trim();
    const tRecharge = formatMoneyAmount(ctx.targetRechargeAmount || ctx.liveAdminInfo?.targetRechargeAmount);
    const tBonus = formatMoneyAmount(ctx.targetBonusAmount || ctx.liveAdminInfo?.targetBonusAmount);
    const targetConditionLine =
      tDays && tRecharge && tBonus
        ? `নির্ধারিত ${tDays} দিনের মধ্যে মোট ৳${tRecharge} রিচার্জ করলে ৳${tBonus} টার্গেট বোনাস আনলক হবে।`
        : `টার্গেট বোনাসের নির্দিষ্ট শর্ত: ${MISSING_DATA_NOTICE_BN} ("টার্গেট" পেজ দেখুন)।`;
    const refBonus = formatMoneyAmount(ctx.referralBonusAmount || ctx.liveAdminInfo?.referralBonusAmount) || ctx.referralBonusAmount;
    const prodBonus = formatMoneyAmount(ctx.productBonusAmount || ctx.liveAdminInfo?.productBonusAmount) || ctx.productBonusAmount;
    const loginBonus = formatMoneyAmount(ctx.loginBonusAmount || ctx.liveAdminInfo?.loginBonusAmount);
    const bonusParts = [
      refBonus ? `রেফার বোনাস ৳${refBonus}` : '',
      prodBonus ? `পণ্য বোনাস ৳${prodBonus}` : '',
      loginBonus ? `লগইন বোনাস ৳${loginBonus}` : '',
    ].filter(Boolean);
    const tierInfo = ctx.liveAdminInfo
      ? `\n${buildReferralRulesReplyBn(ctx.liveAdminInfo, ctx.referralBonusAmount, ctx.productBonusAmount, ctx.loginBonusAmount).split('\n').slice(1).join('\n')}`
      : '';
    return {
      replyBn: `টার্গেট বোনাসের নিয়ম:\n১. হোম পেজ থেকে "টার্গেট" অপশনে চাপ দিন।\n২. ${targetConditionLine}${bonusParts.length > 0 ? `\n৩. অন্যান্য বোনাস: ${bonusParts.join(', ')}।` : ''}${tierInfo}`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'target_bonus_info',
      navTarget: 'target',
    };
  }

  // Rule 11: Non-app / general / complex queries fall through to Gemini on server when online; keep helpful fallback if offline
  const isMediaMsg = rawMsg.includes('ছবি') || rawMsg.includes('ভিডিও') || rawMsg.includes('[ছবি') || rawMsg.includes('[ভিডিও');
  if (!APP_TOPIC_PATTERN.test(rawMsg) && !isMediaMsg) {
    return {
      replyBn: 'আপনার কথাটা একটু পরিষ্কার করে লিখুন — Fruvella বা যেকোনো সাধারণ বিষয়ে কী জানতে চান বলুন, আমি সাহায্য করব।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'general_clarify',
    };
  }

  const guestHint = ctx.isGuest ? ' অ্যাকাউন্ট সুবিধা পেতে আগে রেজিস্ট্রেশন করুন।' : '';
  return {
    replyBn: `আপনার প্রশ্ন বা সমস্যাটি একটু বিস্তারিত লিখুন — রিচার্জ, উত্তোলন, পণ্য, টার্গেট বোনাস বা অন্য যেকোনো বিষয়ে আমি সাহায্য করব।${guestHint}`,
    canAnswer: true,
    needsAgent: false,
    topicKey: 'general',
    navTarget: resolveNavTargetFromTopicOrQuery('general', rawMsg),
  };
}

export async function generateClientSupportReplyStream(
  ctx: ClientSupportAiContext,
  onChunk: (accumulated: string) => void
): Promise<ClientSupportAiResult> {
  const result = await generateClientSupportReply(ctx);
  // Rule 7: Deliver reply immediately with zero artificial delay
  onChunk(result.replyBn);
  return result;
}
