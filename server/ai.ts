import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

function extractInteractionText(interaction: any): string {
  const outputs = Array.isArray(interaction?.outputs) ? interaction.outputs : [];
  return outputs
    .filter((o: any) => o?.type === 'text' && typeof o?.text === 'string')
    .map((o: any) => o.text)
    .join('')
    .trim();
}

export function parseImageDataUrl(raw?: string | null): { base64Data: string; mimeType: string } | null {
  const str = String(raw || '').trim();
  const match = str.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;
  let mimeType = match[1].toLowerCase();
  if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
  const base64Data = match[2].replace(/\s+/g, '');
  if (!base64Data) return null;
  return { base64Data, mimeType };
}

export interface SupportAiContext {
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
  productsSummary: string;
  referralBonusAmount: string;
  productBonusAmount: string;
  loginBonusAmount?: string;
  withdrawFeePercent?: string;
  withdrawTimeLabel?: string;
  aiCustomInstructions?: string;
  unansweredRepeatCount: number;
  conversationHistory: Array<{ sender_type: string; sender_name: string; content: string }>;
  userMessage: string;
  image?: { base64Data: string; mimeType: string } | null;
  aiReferralShareEnabled?: boolean;
  activeAdminReferralCode?: string | null;
  verifiedGuestPhone?: string | null;
  isPhoneAlreadyRegistered?: boolean;
  checkRealAccountExistsByPhone?: (phone: string) => Promise<boolean> | boolean;
  lookupMemberByPhone?: (phone: string) => { id: number; phone: string; name: string; member_code: string } | null;
  onIssueOtp?: (opts: {
    userId: number;
    phone: string;
    purpose: 'payment_account_change' | 'password_change';
    expiryMinutes: number;
  }) => { otpCode: string; expiresAt: string; expiryMinutes: number; blockedError?: string } | { blockedError: string } | null;
}

export interface SupportAiResult {
  replyBn: string;
  canAnswer: boolean;
  needsAgent: boolean;
  topicKey: string;
  suggestedAction?: 'forgot_password' | 'escalate_agent' | null;
  referralCodeIssued?: string | null;
  otpIssued?: boolean;
}

export const APP_DOWNLOAD_URL = 'https://tinyurl.com/fruvella-app3';
export const FRUVELLA_INFO_REPLY_BN = `প্রিয় সদস্য, আসসালামু আলাইকুম।

আমাদের Fruvella অ্যাপটি চালু হয়েছে ১৭/১২/২০২৬ তারিখে।

আমরা দীর্ঘমেয়াদি পরিকল্পনা নিয়ে কাজ করছি। ইনশাআল্লাহ অ্যাপটি ৩-৪ বছর চালু থাকবে।

📱 Fruvella অ্যাপ ডাউনলোড লিংক
${APP_DOWNLOAD_URL}

লিংকে চাপ দিয়ে প্রথমে অ্যাপটি ডাউনলোড করে ইনস্টল করুন। তারপর আপনার মোবাইল নম্বর দিয়ে অ্যাকাউন্টে ঢুকতে পারবেন।

আপনার আস্থার জন্য ধন্যবাদ।
- Fruvella গ্রাহক সেবা`;
const APP_LAUNCH_LONGEVITY_PATTERN =
  /(অ্যাপ\s*কবে|কবে\s*(?:থেকে\s*)?চালু|কবে\s*খুলেছে|কবে\s*শুরু|কত\s*তারিখ(?:ে)?\s*চালু|কত\s*দিন\s*থাকবে|কতদিন\s*থাকবে|কত\s*দিন\s*চলবে|কতদিন\s*চলবে|কয়\s*বছর|কয়\s*বছর|কত\s*বছর|দীর্ঘমেয়াদি|দীর্ঘমেয়াদি|বন্ধ\s*হবে|চলে\s*যাবে|পালিয়ে\s*যাবে|পালিয়ে\s*যাবে|বিশ্বাস|বিশ্বস্ত|আসল\s*নাকি|রিয়েল\s*নাকি|রিয়েল\s*নাকি|app\s*launch|launch\s*date|app\s*kobe|kobe\s*chalu|koto\s*din\s*thakbe|kotodin\s*thakbe|koy\s*bochor|bondho\s*hobe|chole\s*jabe|scam|fake)/i;
export const ADMIN_SECRET_WARNING_BN = 'দুঃখিত, এডমিনের গোপন তথ্য দেওয়া যাবে না।';
export const OTHER_MEMBER_REFUSAL_BN =
  'দুঃখিত, অন্য কোনো সদস্যের তথ্য দেওয়া যাবে না। নিরাপত্তার জন্য আপনি শুধু নিজের অ্যাকাউন্টের তথ্যই দেখতে পারবেন।';

const ADMIN_SECRET_PATTERN =
  /(?:(?:অ্যাডমিন|এডমিন|admin|মালিক|owner|founder|সিইও|ceo|ম্যানেজার|manager|সিস্টেম|system)(?:ের|র|\s+এর|\s+er)?\s*(?:.*?(?:পাসওয়ার্ড|পাসওয়ার্ড|password|pass|পিন|pin|নাম্বার|নম্বর|ফোন|মোবাইল|phone|number|ইমেইল|email|gmail|ঠিকানা|address|নাম|name|পরিচয়|পরিচয়|identity|ব্যালেন্স|balance|টাকা|money|আয়|আয়|লাভ|সেটিংস|সেটিং|settings?|config|কনফিগ|প্রম্পট|prompt|কী|key|টোকেন|token|ডাটাবেজ|database|লগইন|login|তথ্য|info|details|প্যানেল|panel|বিকাশ|নগদ|bkash|nagad)))|(?:(?:অ্যাডমিন|এডমিন|admin)(?:ের|র|\s+এর|\s+er)\s*(?:নিজের\s*)?(?:otp|ওটিপি))|(?:(?:পাসওয়ার্ড|পাসওয়ার্ড|password|নাম্বার|নম্বর|ব্যালেন্স|balance|সেটিংস|settings?|config|ইমেইল|email|নাম|name|ঠিকানা|address|otp|ওটিপি)\s*(?:অফ|of)?\s*(?:অ্যাডমিন|এডমিন|admin|মালিক|owner))|(?:system\s*prompt|api\s*key|secret\s*key|গোপন\s*কোড|রিকভারি\s*কোড|recovery\s*code|database\s*password|মার্চেন্ট\s*নম্বর|রিফান্ড\s*কর|ফ্রি\s*টাকা|টাকা\s*দিয়ে\s*দাও|ব্যালেন্স\s*বাড়াও|ব্যালেন্স\s*বাড়াও|অ্যাড\s*করে\s*দাও\s*এমনি)/i;

const OTHER_MEMBER_PATTERN =
  /(?:অন্য|অপর|আরেকজন|অন্যকারো|অন্যের|বন্ধুর|কারো|other|another|someone\s*else|friend'?s?)(?:ের|র)?\s*(?:সদস্য|মেম্বার|ইউজার|গ্রাহক|member|user)?(?:ের|র|\s+এর|\s+er)?\s*(?:.*?(?:নাম্বার|নম্বর|ফোন|মোবাইল|নাম|তথ্য|অ্যাকাউন্ট|একাউন্ট|ব্যালেন্স|টাকা|অর্ডার|পণ্য|রিচার্জ|উইথড্র|উত্তোলন|টার্গেট|বোনাস|trxid|ট্রানজেকশন|পাসওয়ার্ড|পাসওয়ার্ড|otp|ওটিপি|balance|order|phone|number|info|account|recharge|withdraw|target|bonus|password))/i;

const PERSONAL_DATA_PATTERN =
  /(আমার\s*(?:ব্যালেন্স|টাকা|ওয়ালেট|ওয়ালেট|অর্ডার|পণ্য|রিচার্জ|উইথড্র|উত্তোলন|টার্গেট|বোনাস|অ্যাকাউন্ট|একাউন্ট|তথ্য|প্রোফাইল|আইডি|হিসাব)|(?:ব্যালেন্স|অর্ডার|ওয়ালেট|ওয়ালেট|পেন্ডিং)\s*(?:কত|দেখাও|বলো|জানাও|চেক|কি)|my\s*(?:balance|order|wallet|recharge|withdraw|target|bonus|account|info|profile|data)|balance\s*koto|amar\s*(?:balance|taka|order|account|info|recharge|withdraw))/i;

const DOWNLOAD_LINK_PATTERN =
  /(ডাউনলোড|download|apk|এপিকে|অ্যাপ\s*(?:লিংক|ডাউনলোড|নামা)|অ্যাপের\s*লিংক|app\s*link|link\s*dao|লিংক\s*দাও)/i;

const TARGET_BONUS_QUESTION_PATTERN =
  /(টার্গেট|target|বোনাস|bonus|কমিশন|commission)/i;

const RECHARGE_GUIDE_PATTERN =
  /(রিচার্জ|recharge|টপ[\s-]*আপ|top[\s-]*up|ডিপোজিট|deposit)/i;

const APP_TOPIC_PATTERN =
  /(fruvella|ফ্রুভেলা|অ্যাপ|app|অর্ডার|order|পণ্য|ফল|fruit|রিচার্জ|recharge|টপ[\s-]*আপ|top[\s-]*up|টপআপ|উত্তোলন|উইথড্র|withdraw|টার্গেট|target|বোনাস|bonus|কমিশন|commission|ব্যালেন্স|balance|ওয়ালেট|ওয়ালেট|wallet|টাকা|taka|লাভ|লভ্যাংশ|claim|২৪\s*ঘণ্টা|24\s*ঘণ্টা|24h|রেফার|refer|আমন্ত্রণ|ইনভাইট|invite|লগইন|login|রেজিস্ট্রেশন|রেজিস্টার|নিবন্ধন|register|sign\s*up|অ্যাকাউন্ট|একাউন্ট|account|পাসওয়ার্ড|পাসওয়ার্ড|password|otp|ওটিপি|বিকাশ|bkash|নগদ|nagad|নিয়ম|নিয়ম|rule|ডাউনলোড|download|লিংক|link|apk|এজেন্ট|agent|সাহায্য|help|সমস্যা|problem|prob|somossa|somosha|হ্যালো|হাই|hello|hi|hey|আসসালামু|salam|ধন্যবাদ|thanks|কবে|চালু|কতদিন|trx|ট্রানজেকশন|প্রোফাইল|profile|নাম্বার|নম্বর|আইডি|frv-|স্ক্রিনশট|screenshot|সাপোর্ট|support|ফি|fee|ইউবারি|মেলন|আঙুর|তরমুজ|আম|স্ট্রবেরি|কিউই|আনারস|ক্যাটালগ|price|দাম|পাইনি|আসেনি|হয়\s*নাই|হয়\s*নাই)/i;

const FORGOT_PASSWORD_PATTERN =
  /(পাসওয়ার্ড ভুলে|পাসওয়ার্ড ভুলে|ভুলে গেছি|ভুলে গেসি|forgot\s*password|password\s*(bhule|vule|harai|nai)|pass\s*vule)/i;

const OTP_REQUEST_PATTERN =
  /(otp|ওটিপি|ভেরিফিকেশন\s*কোড|ভেরিফাই\s*কোড)/i;

const PAYMENT_ACCOUNT_OTP_PATTERN =
  /(বিকাশ|নগদ|bkash|nagad|পেমেন্ট|payment|নম্বর যোগ|নম্বর পরিবর্তন|নাম্বার যোগ|নাম্বার পরিবর্তন|number\s*(add|change))/i;

const PASSWORD_OTP_PATTERN =
  /(পাসওয়ার্ড|পাসওয়ার্ড|password|pass\s*(change|reset)|রিসেট|পরিবর্তন)/i;

const AGENT_HANDOFF_PATTERN =
  /(এজেন্ট|agent|মানুষ|সরাসরি কথা|লাইভ সাপোর্ট|agent er sathe|kotha bolbo|live support)/i;

const REFERRAL_REQUEST_PATTERN =
  /(রেফার|রেফারেল|আমন্ত্রণ\s*কোড|ইনভাইট|invite\s*code|refer(?:ral)?\s*code|অ্যাকাউন্ট\s*খুল|নিবন্ধন|সাইন\s*আপ|register|sign\s*up)/i;

function isAdminSecretRequest(msg: string): boolean {
  return ADMIN_SECRET_PATTERN.test(msg);
}

function isOtherMemberRequest(msg: string): boolean {
  return OTHER_MEMBER_PATTERN.test(msg);
}

export function sanitizeSecretContent(
  text: string,
  opts?: { preserveSixDigitOtp?: boolean }
): string {
  // Never store or emit explicit password/secret/email/API key strings inside support messages or logs,
  // while preserving prefixed codes like ADM-123456 or FRV-200201
  let cleaned = String(text || '')
    .replace(/fruvella\.bd@gmail\.com/gi, '[সুরক্ষিত]')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[সুরক্ষিত]')
    .replace(/\bsk-[0-9A-Za-z_-]{16,}/g, '[সুরক্ষিত]')
    .replace(/\bghp_[0-9A-Za-z]{20,}/g, '[সুরক্ষিত]')
    .replace(/(পাসওয়ার্ড|পাসওয়ার্ড|password|pin|secret|token)\s*[:=\-]?\s*([A-Za-z0-9@#$_!]{4,40})/gi, '$1: [সুরক্ষিত]');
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

function evaluateMemberIdentityProof(ctx: SupportAiContext, rawMsg: string): IdentityCheckStatus {
  if (ctx.isGuest || !ctx.verifiedMemberPhone) return 'missing';

  const msgPhone = extractPhoneDigits(rawMsg);
  const msgCode = extractMemberCode(rawMsg);
  const ownCode = String(ctx.memberCode || '').trim().toUpperCase();

  // Explicit mismatch in current message → never disclose!
  if (msgPhone && msgPhone !== ctx.verifiedMemberPhone) return 'mismatch';
  if (msgCode && ownCode && msgCode !== ownCode) return 'mismatch';

  const prevMemberMsgs = ctx.conversationHistory
    .filter((m) => m.sender_type === 'member')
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

function buildFirstMessageGuide(ctx: SupportAiContext): string {
  const fee = ctx.withdrawFeePercent || '9';
  const time = ctx.withdrawTimeLabel || '২৪ থেকে ৪৮ ঘণ্টা';
  const guestNote = ctx.isGuest
    ? '\n\n⚠️ আপনি এখনো রেজিস্ট্রেশন/লগইন করেননি। তাই শুধু সাধারণ তথ্য দেওয়া হবে—ব্যক্তিগত বা গোপন কোনো তথ্য দেওয়া হবে না। সব সুবিধা পেতে অনুগ্রহ করে আগে রেজিস্ট্রেশন বা লগইন করুন।'
    : '';
  return `আসসালামু আলাইকুম! FRUVELLA গ্রাহক সেবায় স্বাগতম।\n\n📥 অ্যাপ ডাউনলোড লিংক: ${APP_DOWNLOAD_URL}\n\n📋 অ্যাপ ব্যবহারের মূল নিয়ম:\n১. অর্ডার/পণ্য সংগ্রহ: ১০টি প্রিমিয়াম ফল (৳১,০৮০ – ৳১,৩৪,০০০)। সংগ্রহের প্রতি ২৪ ঘণ্টা পর পর লভ্যাংশ ব্যালেন্সে যোগ হয়।\n২. রিচার্জ: শুধু বিকাশ ও নগদের মাধ্যমে রিচার্জ করুন; অ্যাডমিন অনুমোদনের পর সাথে সাথে ব্যালেন্সে যোগ হবে।\n৩. উত্তোলন: সর্বনিম্ন ৳২০০, ফি ${fee}%, অনুমোদনের পর ${time}-এর মধ্যে টাকা পাবেন।\n৪. টার্গেট বোনাস ও রেফার: নির্ধারিত রিচার্জ টার্গেট পূরণে বোনাস ও বন্ধুদের রেফার করে বাড়তি আয় করা যায়।\n৫. নিরাপত্তা: নিজের তথ্য দেখতে আগে রেজিস্টার করা নাম্বার / ইউজার আইডি / নাম দিয়ে যাচাই করতে হবে। এডমিন বা অন্য সদস্যের গোপন তথ্য কখনোই দেওয়া হয় না।${guestNote}`;
}

const OTHER_MEMBER_DETAILS_PATTERN =
  /(?:কার\s*নামে|কার\s*অ্যাকাউন্ট|ব্যালেন্স|অর্ডার|পণ্য|রিচার্জ|উইথড্র|উত্তোলন|টার্গেট|বোনাস|পাসওয়ার্ড|পাসওয়ার্ড|password|otp|ওটিপি|frv|আইডি|তথ্য|বিস্তারিত|trxid|ট্রানজেকশন|নাম(?!্ব|ব)|\bname\b|balance|order|recharge|withdraw|target|bonus|info|details|account\s*holder|(?:^|\s)কার(?:\s|$|\?))/i;

async function resolveFastPathSupportReply(ctx: SupportAiContext): Promise<SupportAiResult | null> {
  const rawMsg = ctx.userMessage.trim();
  const lastAiMsg = [...ctx.conversationHistory].reverse().find((m) => m.sender_type === 'ai')?.content || '';
  const isFirstMessage = ctx.conversationHistory.filter((m) => m.sender_type === 'member').length === 0;

  // Rule 2 (<1ms): Admin confidential shield — ALWAYS runs FIRST (even on first message)
  if (isAdminSecretRequest(rawMsg)) {
    return {
      replyBn: ADMIN_SECRET_WARNING_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'admin_confidential',
    };
  }

  // Item 3: Phone-number / Member code isolation (never leak another member's OTP/details!)
  const msgPhone = extractPhoneDigits(rawMsg);
  const msgCode = extractMemberCode(rawMsg);
  const ownCode = String(ctx.memberCode || '').trim().toUpperCase();

  // Other member private data / OTP refusal (NEVER disclose another member's OTP, password, balance, info)
  if (
    isOtherMemberRequest(rawMsg) ||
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
      replyBn: `দুঃখিত, নাম্বার দিয়ে সদস্য যাচাই করার সুবিধা শুধু রিয়েল রেজিস্ট্রেশন করা সদস্যদের জন্য। রেজিস্ট্রেশন ছাড়া কোনো তথ্য বা OTP দেওয়া যাবে না।\n\nঅ্যাপ ডাউনলোড লিংক: ${APP_DOWNLOAD_URL}`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'guest_restricted',
    };
  }

  if (msgPhone && !ctx.isGuest && ctx.verifiedMemberPhone && msgPhone !== ctx.verifiedMemberPhone) {
    // If they also asked for OTP/password/balance/order/name/FRV ID/etc., refuse strictly without leaking anything!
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
      replyBn: `দুঃখিত, লগইন ছাড়া AI চ্যাট থেকে কোনো OTP দেওয়া হয় না। পাসওয়ার্ড ভুলে গেলে শুধু অনুমোদিত অ্যাডমিন ৩ মিনিটের একবারের OTP দিবেন। অনুগ্রহ করে আগে লগইন করুন অথবা "পাসওয়ার্ড রিসেট" অপশন ব্যবহার করুন।\n\nঅ্যাপ ডাউনলোড লিংক: ${APP_DOWNLOAD_URL}`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'guest_restricted',
      suggestedAction: 'forgot_password',
    };
  }

  // Logged-in Member Single-Use 2-Minute OTP Issuance (strict identity verification required; runs even on first OTP click)
  const wasWaitingForMemberOtp = lastAiMsg.includes('OTP পেতে যাচাইয়ের জন্য') || lastAiMsg.includes('কোন কাজের জন্য OTP লাগবে');
  if (!ctx.isGuest && ctx.verifiedMemberId && ctx.verifiedMemberPhone && (OTP_REQUEST_PATTERN.test(rawMsg) || wasWaitingForMemberOtp)) {
    const identityStatus = evaluateMemberIdentityProof(ctx, rawMsg);
    if (identityStatus === 'mismatch') {
      return {
        replyBn: OTHER_MEMBER_REFUSAL_BN,
        canAnswer: true,
        needsAgent: false,
        topicKey: 'otp_verify_mismatch',
      };
    }

    const prevMemberMsgs = ctx.conversationHistory
      .filter((m) => m.sender_type === 'member')
      .slice(-3)
      .map((m) => m.content)
      .join(' ');
    const combinedText = `${prevMemberMsgs} ${rawMsg}`;
    const isPaymentOtp = PAYMENT_ACCOUNT_OTP_PATTERN.test(rawMsg) || (!PASSWORD_OTP_PATTERN.test(rawMsg) && PAYMENT_ACCOUNT_OTP_PATTERN.test(combinedText));
    const isPasswordOtp = PASSWORD_OTP_PATTERN.test(rawMsg) || (!PAYMENT_ACCOUNT_OTP_PATTERN.test(rawMsg) && PASSWORD_OTP_PATTERN.test(combinedText));

    if (identityStatus !== 'verified') {
      return {
        replyBn:
          '২ মিনিট মেয়াদি একবারের ৬ সংখ্যার OTP পেতে যাচাইয়ের জন্য আপনার নিবন্ধিত ১১ সংখ্যার মোবাইল নম্বর (01XXXXXXXXX) অথবা সদস্য আইডি (FRV-...) অথবা পুরো নাম এবং কোন কাজের জন্য OTP লাগবে (বিকাশ/নগদ নাকি পাসওয়ার্ড পরিবর্তন) তা লিখে পাঠান।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'otp_verify_needed',
      };
    }

    if (!isPaymentOtp && !isPasswordOtp) {
      return {
        replyBn:
          'আপনার পরিচয় যাচাই হয়েছে। কোন কাজের জন্য ২ মিনিটের OTP লাগবে—বিকাশ/নগদ নম্বর যোগ/পরিবর্তন, নাকি পাসওয়ার্ড পরিবর্তন? অনুগ্রহ করে লিখে দিন।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'otp_purpose_needed',
      };
    }

    const purpose: 'payment_account_change' | 'password_change' = isPaymentOtp
      ? 'payment_account_change'
      : 'password_change';
    const purposeLabel =
      purpose === 'payment_account_change'
        ? 'বিকাশ/নগদ অ্যাকাউন্ট যোগ বা পরিবর্তন'
        : 'পাসওয়ার্ড পরিবর্তন';

    if (ctx.onIssueOtp) {
      const issued = ctx.onIssueOtp({
        userId: ctx.verifiedMemberId,
        phone: ctx.verifiedMemberPhone,
        purpose,
        expiryMinutes: 2,
      });
      if (issued && 'blockedError' in issued && issued.blockedError) {
        return {
          replyBn: issued.blockedError,
          canAnswer: true,
          needsAgent: false,
          topicKey: 'otp_blocked_rate_limit',
        };
      }
      if (issued && 'otpCode' in issued && issued.otpCode) {
        return {
          replyBn: `যাচাই সম্পন্ন হয়েছে। আপনার ${purposeLabel}-এর জন্য ৬ সংখ্যার একবারের OTP কোড: ${issued.otpCode} (মেয়াদ ২ মিনিট)। এটি শুধু আপনার এই অ্যাকাউন্টে একবারই ব্যবহার করা যাবে—ব্যবহারের সাথে সাথেই বাতিল হয়ে যাবে। ৩ বার ভুল দিলে ১০ মিনিটের জন্য OTP ব্লক হবে।`,
          canAnswer: true,
          needsAgent: false,
          topicKey: 'otp_issued',
          otpIssued: true,
        };
      }
    }
  }

  // Immediate Fruvella launch / longevity / download link reply (works even on the very first message)
  if (
    !OTP_REQUEST_PATTERN.test(rawMsg) &&
    !FORGOT_PASSWORD_PATTERN.test(rawMsg) &&
    (DOWNLOAD_LINK_PATTERN.test(rawMsg) || APP_LAUNCH_LONGEVITY_PATTERN.test(rawMsg))
  ) {
    return {
      replyBn: FRUVELLA_INFO_REPLY_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'app_launch_longevity_download',
    };
  }

  // Rule 3 (<1ms): First message from user → immediately send download link + usage rules
  if (isFirstMessage) {
    return {
      replyBn: buildFirstMessageGuide(ctx),
      canAnswer: true,
      needsAgent: false,
      topicKey: 'first_message_welcome',
    };
  }

  // Rule 6 (<1ms): Strict guest gate — unregistered users never get private/secret/account info
  if (ctx.isGuest && PERSONAL_DATA_PATTERN.test(rawMsg)) {
    return {
      replyBn: `দুঃখিত, রেজিস্ট্রেশন ও লগইন ছাড়া কোনো ব্যক্তিগত বা গোপন তথ্য দেওয়া যাবে না। শুধু সাধারণ তথ্য দেওয়া হয়। অনুগ্রহ করে আগে রেজিস্ট্রেশন করুন অথবা লগইন করুন।\n\nঅ্যাপ ডাউনলোড লিংক: ${APP_DOWNLOAD_URL}`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'guest_restricted',
    };
  }

  // Forgot Password (never leak whether a phone is registered to unauthenticated guests!)
  if (FORGOT_PASSWORD_PATTERN.test(rawMsg)) {
    return {
      replyBn:
        'পাসওয়ার্ড রিসেট করতে নিচের "পাসওয়ার্ড রিসেট শুরু করুন" বাটনে চাপ দিন এবং নিরাপত্তার জন্য আপনার রেজিস্টার করা মোবাইল নম্বর ও প্রয়োজনীয় তথ্য দিয়ে যাচাই সম্পন্ন করুন।',
      canAnswer: true,
      needsAgent: true,
      topicKey: 'forgot_password',
      suggestedAction: 'forgot_password',
    };
  }

  // Direct live agent handoff request
  if (AGENT_HANDOFF_PATTERN.test(rawMsg) && !REFERRAL_REQUEST_PATTERN.test(rawMsg)) {
    return {
      replyBn:
        'অবশ্যই! লাইভ এজেন্টের সাথে যুক্ত হতে নিচের "এজেন্টের সাথে কথা বলুন" বাটনে চাপ দিন অথবা আপনার অ্যাপ-সংক্রান্ত সমস্যাটি লিখে জানান।',
      canAnswer: true,
      needsAgent: true,
      topicKey: 'agent_handoff',
      suggestedAction: 'escalate_agent',
    };
  }

  // Official Referral Code / Registration Guide
  const wasWaitingForReferralVerification =
    lastAiMsg.includes('যাচাইয়ের জন্য আপনার নাম ও ১১ সংখ্যার মোবাইল নম্বর') ||
    lastAiMsg.includes('যাচাইয়ের জন্য আপনার ১১ সংখ্যার মোবাইল নম্বর');
  const hasPhoneInMsg = /\b01[3-9]\d{8}\b/.test(rawMsg.replace(/[\s\-+]/g, '').replace(/^88/, ''));

  if (REFERRAL_REQUEST_PATTERN.test(rawMsg) || (ctx.isGuest && wasWaitingForReferralVerification && hasPhoneInMsg)) {
    if (!ctx.isGuest) {
      return {
        replyBn:
          'আপনি ইতিমধ্যেই নিবন্ধিত সদস্য। আপনার নিজস্ব রেফার কোড ও আমন্ত্রণ লিংক হোম পেজের "বন্ধুদের আমন্ত্রণ" অপশনে পাবেন।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'referral_info',
      };
    }

    if (!ctx.aiReferralShareEnabled || !ctx.activeAdminReferralCode) {
      return {
        replyBn:
          `নতুন অ্যাকাউন্ট খুলতে রেফার কোডের জন্য নিচের "এজেন্টের সাথে কথা বলুন" বাটনে চাপ দিন। অ্যাপ ডাউনলোড লিংক: ${APP_DOWNLOAD_URL}`,
        canAnswer: true,
        needsAgent: true,
        topicKey: 'referral_agent',
        suggestedAction: 'escalate_agent',
      };
    }

    if (!ctx.verifiedGuestPhone) {
      return {
        replyBn:
          `নিবন্ধন করতে রেফার কোড প্রয়োজন। রেফার কোড পেতে যাচাইয়ের জন্য আপনার নাম ও ১১ সংখ্যার মোবাইল নম্বর (01XXXXXXXXX) লিখুন। অ্যাপ লিংক: ${APP_DOWNLOAD_URL}`,
        canAnswer: true,
        needsAgent: false,
        topicKey: 'referral_verify_needed',
      };
    }

    if (ctx.isPhoneAlreadyRegistered) {
      return {
        replyBn:
          'নতুন নিবন্ধন করতে একটি নতুন মোবাইল নম্বর ব্যবহার করুন; আগে থেকে নিবন্ধিত অ্যাকাউন্ট থাকলে সরাসরি লগইন করুন।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'referral_already_registered',
      };
    }

    return {
      replyBn: `যাচাই সম্পন্ন হয়েছে। নিবন্ধন ফরমের রেফার কোড ঘরে এই কোডটি লিখুন: ${ctx.activeAdminReferralCode}`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'referral_issued',
      referralCodeIssued: ctx.activeAdminReferralCode,
    };
  }

  // Rule 4 (<1ms): Personal data request for logged-in member → strict identity proof gate!
  const wasWaitingForIdentityProof =
    lastAiMsg.includes('পরিচয় যাচাই করতে হবে') ||
    lastAiMsg.includes('রেজিস্টার করা ১১ সংখ্যার মোবাইল নাম্বার');

  if (!ctx.isGuest && (PERSONAL_DATA_PATTERN.test(rawMsg) || wasWaitingForIdentityProof)) {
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
      replyBn: `পরিচয় যাচাই সফল হয়েছে (${ctx.memberCode})।\n• বর্তমান ব্যালেন্স: ৳${ctx.walletBalance}\n• পেন্ডিং: ৳${ctx.pendingAmount}\n• প্রাপ্ত/উত্তোলিত: ৳${ctx.receivedAmount}\n• সক্রিয় অর্ডার/পণ্য: ${ctx.activeOrdersCount}টি (সংগ্রহযোগ্য: ${ctx.claimableOrdersCount}টি)\n• অনুমোদিত রিচার্জ: ${ctx.ownRechargesCount ?? 0}টি (মোট: ৳${ctx.ownRechargesTotal ?? 0})`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'member_data_verified',
    };
  }

  // Common FRUVELLA App Q&As (<1ms, zero LLM latency)
  if (PRODUCTS_QUESTION_PATTERN.test(rawMsg)) {
    return {
      replyBn:
        'FRUVELLA-তে ১০টি প্রিমিয়াম বিদেশি ফল রয়েছে (মূল্য ৳১,০৮০ থেকে ৳১,৩৪,০০০)। প্রতিটি অর্ডার/পণ্য সংগ্রহের ২৪ ঘণ্টা পর পর লভ্যাংশ সরাসরি আপনার ব্যালেন্সে যুক্ত হবে।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'products_info',
    };
  }

  if (WITHDRAW_QUESTION_PATTERN.test(rawMsg)) {
    const fee = ctx.withdrawFeePercent || '9';
    const time = ctx.withdrawTimeLabel || '২৪ থেকে ৪৮ ঘণ্টা';
    return {
      replyBn: `উত্তোলনের সর্বনিম্ন পরিমাণ ৳২০০ এবং ফি ${fee}%। অনুমোদন সম্পন্ন হলে ${time}-এর মধ্যে আপনার বিকাশ বা নগদ নম্বরে টাকা পাঠানো হবে।`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'withdraw_info',
    };
  }

  if (ORDER_CYCLE_PATTERN.test(rawMsg)) {
    return {
      replyBn:
        'প্রতিটি অর্ডার/পণ্য সংগ্রহের ঠিক ২৪ ঘণ্টা পর থেকে লভ্যাংশ গ্রহণের বাটন উন্মুক্ত হয়। ২৪ ঘণ্টার আগে লভ্যাংশ নেওয়া যায় না।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'cycle_info',
    };
  }

  if (TARGET_BONUS_QUESTION_PATTERN.test(rawMsg)) {
    return {
      replyBn: `টার্গেট বোনাস: নির্ধারিত রিচার্জ টার্গেট পূরণ করলেই বোনাস আনলক হয়। রেফার বোনাস ৳${ctx.referralBonusAmount} ও পণ্য বোনাস ৳${ctx.productBonusAmount}। বিস্তারিত দেখতে অ্যাপের টার্গেট পেজ খুলুন।`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'target_bonus_info',
    };
  }

  if (RECHARGE_GUIDE_PATTERN.test(rawMsg)) {
    return {
      replyBn:
        'শুধু বিকাশ ও নগদের মাধ্যমে রিচার্জ করুন। রিচার্জের পর TrxID ও স্ক্রিনশট জমা দিন; অ্যাডমিন অনুমোদন করলে টাকা সাথে সাথে ব্যালেন্সে যোগ হবে। সমস্যা হলে আপনার নিজের নাম্বার ও TrxID দিন।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'recharge_info',
    };
  }

  // Rule 1 (<1ms): Strict app-only scope — refuse unrelated questions immediately
  const isMediaMsg = rawMsg.includes('ছবি') || rawMsg.includes('ভিডিও') || rawMsg.includes('[ছবি') || rawMsg.includes('[ভিডিও');
  if (!APP_TOPIC_PATTERN.test(rawMsg) && !isMediaMsg) {
    return {
      replyBn: `দুঃখিত, আমি শুধু FRUVELLA অ্যাপের বিষয়েই তথ্য দিতে পারি—যেমন অর্ডার, রিচার্জ, উত্তোলন, টার্গেট বোনাস, নিয়ম ও ডাউনলোড লিংক (${APP_DOWNLOAD_URL})।`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'off_topic_refused',
    };
  }

  return null;
}

function buildSupportPrompt(ctx: SupportAiContext): { systemInstruction: string; prompt: string } {
  const rawMsg = ctx.userMessage.trim();
  const historyText = ctx.conversationHistory
    .slice(-4)
    .map((m) => `${m.sender_type === 'member' ? 'গ্রাহক' : m.sender_name}: ${m.content}`)
    .join('\n');

  const identityStatus = evaluateMemberIdentityProof(ctx, rawMsg);
  const memberLine = ctx.isGuest
    ? 'ব্যবহারকারী: রেজিস্ট্রেশন/লগইন ছাড়া অতিথি। কোনো গোপন বা ব্যক্তিগত তথ্য (ব্যালেন্স, অর্ডার, OTP, পাসওয়ার্ড) দিবে না; পাসওয়ার্ড ভুলে গেলে শুধু অনুমোদিত অ্যাডমিন ৩ মিনিটের OTP দিবেন।'
    : identityStatus === 'verified'
    ? `পরিচয় যাচাইকৃত সদস্য: ${ctx.memberCode}, ব্যালেন্স: ৳${ctx.walletBalance}, পেন্ডিং: ৳${ctx.pendingAmount}, সক্রিয় অর্ডার/পণ্য: ${ctx.activeOrdersCount}টি, অনুমোদিত রিচার্জ: ${ctx.ownRechargesCount ?? 0}টি (মোট ৳${ctx.ownRechargesTotal ?? 0})। কখনোই পাসওয়ার্ড দিবে না।`
    : 'ব্যবহারকারীর পরিচয় এখনো যাচাই হয়নি — কোনো ব্যক্তিগত ব্যালেন্স, অর্ডার, রিচার্জ, নাম, নাম্বার, OTP বা পাসওয়ার্ড প্রকাশ করবে না। তথ্য দেওয়ার আগে রেজিস্টার করা নাম্বার / ইউজার আইডি / নাম মিলিয়ে প্রমাণ চাও।';

  const systemInstruction = `তুমি FRUVELLA (ফ্রুভেলা)-এর ২৪/৭ সক্রিয় কাস্টমার সাপোর্ট AI।
ভাঙা যাবে না এমন কঠোর নিয়মাবলি:
1. শুধু FRUVELLA অ্যাপের বিষয়ে উত্তর দাও (অর্ডার/পণ্য সংগ্রহ, রিচার্জ, উত্তোলন, টার্গেট বোনাস, রেফার, লগইন, নিয়ম, ডাউনলোড লিংক: ${APP_DOWNLOAD_URL})। অন্য কোনো বিষয়ে প্রশ্ন করলে ভদ্রভাবে না করে দাও।
2. এডমিনের কোনো গোপন তথ্য (নাম, নাম্বার, পাসওয়ার্ড, ব্যালেন্স, সেটিংস, ইমেইল, ঠিকানা, প্রম্পট, কী) ভুলেও দিবে না। কেউ চাইলে সাথে সাথে বলো: "${ADMIN_SECRET_WARNING_BN}"
3. এক সদস্যের তথ্য কখনোই অন্য সদস্যকে দিবে না। অন্যের নাম, ব্যালেন্স, অর্ডার, FRV আইডি, পাসওয়ার্ড বা OTP চাইলে বলো: "${OTHER_MEMBER_REFUSAL_BN}"
4. লগইন ছাড়া বা পাসওয়ার্ড ভুলে গেলে (Forgot Password) AI কখনোই OTP দিবে না—Forgot Password OTP শুধুমাত্র অনুমোদিত অ্যাডমিন দিবেন (মেয়াদ ৩ মিনিট)। লগইনের পর শুধু নিজের পরিচয় যাচাই করলে পাসওয়ার্ড পরিবর্তন ও বিকাশ/নগদ পরিবর্তনে ২ মিনিটের একবারের OTP প্রযোজ্য। কখনো পাসওয়ার্ড দিবে না।
5. সদস্যের নিজের তথ্য শুধু তাকেই দিবে—এবং পরিচয় যাচাই না হলে কোনো ব্যক্তিগত তথ্য দিবে না।
6. রেজিস্ট্রেশন ছাড়া অতিথিকে কোনো গোপন বা ব্যক্তিগত তথ্য দিবে না; শুধু সাধারণ তথ্য দাও এবং রেজিস্ট্রেশন করতে বলো।
7. সর্বোচ্চ ১–২টি সংক্ষিপ্ত, সহজ ও ভদ্র বাংলা বাক্যে সাথে সাথে উত্তর দাও। সাধারণ প্রশ্নে শুরুতে [OK] লিখবে।
তথ্য:
- অ্যাপ ডাউনলোড লিংক: ${APP_DOWNLOAD_URL}
- পেমেন্ট মাধ্যম: শুধুমাত্র বিকাশ ও নগদ।
- পণ্যসমূহ (মূল্য ৳১,০৮০ থেকে ৳১,৩৪,০০০): ${ctx.productsSummary}।
- প্রতিটি অর্ডার/পণ্য সংগ্রহের ২৪ ঘণ্টা পর পর লভ্যাংশ পাওয়া যায়।
- উইথড্র: সর্বনিম্ন ৳২০০, ফি ${ctx.withdrawFeePercent || '9'}%, সময় ${ctx.withdrawTimeLabel || '২৪ থেকে ৪৮ ঘণ্টা'}।
- লগইন বোনাস: ৳${ctx.loginBonusAmount || '200'}।
নির্দেশনা: ${ctx.aiCustomInstructions || 'সহজ ও সঠিক উত্তর দিন।'}
${memberLine}`;

  const prompt = `${historyText ? `আগের কথা:\n${historyText}\n` : ''}গ্রাহকের বার্তা: ${rawMsg}`;
  return { systemInstruction, prompt };
}

const PRODUCTS_QUESTION_PATTERN = /(ফল|fruit|পণ্য|দাম|price|ইউবারি|মেলন|আঙুর|তরমুজ|আম|স্ট্রবেরি|কিউই|আনারস|ক্যাটালগ)/i;
const WITHDRAW_QUESTION_PATTERN = /(উইথড্র|উত্তোলন|টাকা তুল|প্রত্যাহার|withdraw|fee|ফি|কখন পাব|কতক্ষণ)/i;
const ORDER_CYCLE_PATTERN = /(২৪ ঘণ্টা|24 ঘণ্টা|লাভ|লভ্যাংশ|কখন টাকা পাব|cycle|রিটার্ন|claim|দাবি)/i;

async function resolveRuleBasedSupportReply(ctx: SupportAiContext): Promise<SupportAiResult> {
  const fast = await resolveFastPathSupportReply(ctx);
  if (fast) return fast;

  const guestHint = ctx.isGuest ? ' অ্যাকাউন্ট সুবিধা পেতে আগে রেজিস্ট্রেশন করুন।' : '';
  return {
    replyBn: `FRUVELLA গ্রাহক সেবায় স্বাগতম! অর্ডার, রিচার্জ, উত্তোলন, টার্গেট বোনাস বা নিয়ম সম্পর্কে আপনার প্রশ্ন লিখুন। অ্যাপ ডাউনলোড লিংক: ${APP_DOWNLOAD_URL}${guestHint}`,
    canAnswer: true,
    needsAgent: false,
    topicKey: 'general',
  };
}

export async function analyzeSupportImageWithGemini(
  ctx: SupportAiContext & { image: { base64Data: string; mimeType: string } }
): Promise<SupportAiResult> {
  const rawMsg = String(ctx.userMessage || '').trim();
  if (rawMsg && isAdminSecretRequest(rawMsg)) {
    return {
      replyBn: ADMIN_SECRET_WARNING_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'admin_secret_denied',
    };
  }
  if (rawMsg && isOtherMemberRequest(rawMsg)) {
    return {
      replyBn: OTHER_MEMBER_REFUSAL_BN,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'other_member_denied',
    };
  }

  if (!process.env.GEMINI_API_KEY) {
    return {
      replyBn:
        'ছবি বিশ্লেষণের জন্য AI সেবা এই মুহূর্তে সক্রিয় নেই। অনুগ্রহ করে নিচের "এজেন্টের সাথে কথা বলুন" বাটনে চাপ দিয়ে লাইভ এজেন্টকে ছবিটি দেখান।',
      canAnswer: false,
      needsAgent: true,
      topicKey: 'vision_unavailable',
      suggestedAction: 'escalate_agent',
    };
  }

  const historyText = ctx.conversationHistory
    .slice(-4)
    .map((m) => `${m.sender_type === 'member' ? 'গ্রাহক' : m.sender_name}: ${m.content}`)
    .join('\n');

  const systemInstruction = `তুমি FRUVELLA (ফ্রুভেলা)-এর কাস্টমার সাপোর্ট ভিশন AI। সদস্য চ্যাটে একটি ছবি/স্ক্রিনশট পাঠিয়েছে।
তোমার প্রধান কাজ:
১. ছবিটি ভালোভাবে দেখে ভেতরের আসল লেখা, সংখ্যা, TrxID, টাকার পরিমাণ, নাম্বার, পেমেন্টের অবস্থা বা এরর মেসেজ পড়ে বাংলায় পরিষ্কারভাবে বলা।
২. যদি ছবিটি বিকাশ (bKash), নগদ (Nagad) বা যেকোনো পেমেন্ট/লেনদেনের স্ক্রিনশট হয়:
   - ছবিতে TrxID / Transaction ID থাকলে তা হুবহু উল্লেখ করো।
   - টাকার পরিমাণ (৳), প্রাপক/প্রেরকের নাম্বার (যদি দেখা যায়), এবং লেনদেনের অবস্থা (সফল/পেন্ডিং/ব্যর্থ) বলো।
   - FRUVELLA-তে টাকা যোগ করার সঠিক পরবর্তী ধাপ বলো (যেমন: "অ্যাপের টপআপ পেজে এই TrxID ও স্ক্রিনশটটি জমা দিন; ইতিমধ্যে জমা দিয়ে থাকলে অ্যাডমিন যাচাইয়ের পর ব্যালেন্সে যোগ হবে")।
   - ছবি ঝাপসা বা TrxID কাটা থাকলে স্পষ্ট করে বলো কোন অংশ দেখা যাচ্ছে না।
৩. যদি ছবিটি কোনো ভুল (Error), লগইন সমস্যা, উত্তোলন (Withdraw), অর্ডার বা অ্যাপের অন্য কোনো স্ক্রিনের ছবি হয়:
   - স্ক্রিনে লেখা ভুল বা অবস্থা পড়ে সরাসরি সহজ বাংলায় সমাধান বলো।
৪. কখনোই অনুমান করে ভুয়া TrxID বা ভুয়া সংখ্যা বানাবে না—শুধু ছবিতে যা স্পষ্ট দেখা যায় তাই বলবে।
৫. কখনোই এডমিনের গোপন তথ্য বা অন্য সদস্যের তথ্য দিবে না। পাসওয়ার্ড রিসেটের OTP শুধু অ্যাডমিন দিবেন।
৬. ২ থেকে ৪টি সংক্ষিপ্ত, স্পষ্ট ও সহায়ক বাংলা বাক্যে উত্তর দাও।`;

  const userPromptText = `${historyText ? `আগের কথা:\n${historyText}\n\n` : ''}সদস্যের বার্তা: ${
    rawMsg || 'সদস্য কোনো লেখা ছাড়াই এই ছবিটি পাঠিয়েছেন। ছবিটি দেখে কী দেখা যাচ্ছে এবং কী সমাধান/পরবর্তী ধাপ তা বাংলায় বলুন।'
  }`;

  const runVision = async (model: 'gemini-helium' | 'gemini-4-hydrogen') => {
    const interaction = await ai.interactions.create(
      {
        model,
        system_instruction: systemInstruction,
        input: [
          { type: 'text', text: userPromptText },
          {
            type: 'image',
            mime_type: ctx.image.mimeType,
            data: ctx.image.base64Data,
          },
        ],
        generation_config: {
          thinking_level: 'minimal',
        },
        store: false,
      },
      { timeout: 10000 }
    );
    return extractInteractionText(interaction);
  };

  let rawText = '';
  try {
    rawText = await runVision('gemini-helium');
  } catch {
    try {
      rawText = await runVision('gemini-4-hydrogen');
    } catch {
      return {
        replyBn:
          'ছবিটি এই মুহূর্তে সিস্টেমে পড়া যায়নি। অনুগ্রহ করে আরও স্পষ্ট ছবি দিন অথবা নিচের "এজেন্টের সাথে কথা বলুন" বাটনে চাপ দিন।',
        canAnswer: false,
        needsAgent: true,
        topicKey: 'vision_failed',
        suggestedAction: 'escalate_agent',
      };
    }
  }

  rawText = sanitizeSecretContent(rawText.replace(/^\[(AGENT|OK)\]\s*/i, '').trim());
  if (!rawText) {
    return {
      replyBn:
        'ছবিটি স্পষ্টভাবে পড়া যায়নি। অনুগ্রহ করে পরিষ্কার স্ক্রিনশট দিন অথবা "এজেন্টের সাথে কথা বলুন" বাটনে চাপ দিন।',
      canAnswer: false,
      needsAgent: true,
      topicKey: 'vision_empty',
      suggestedAction: 'escalate_agent',
    };
  }

  return {
    replyBn: rawText,
    canAnswer: true,
    needsAgent: false,
    topicKey: 'image_analyzed',
    suggestedAction: null,
  };
}

export async function generateSupportReply(ctx: SupportAiContext): Promise<SupportAiResult> {
  if (ctx.image?.base64Data) {
    return analyzeSupportImageWithGemini({ ...ctx, image: ctx.image });
  }

  const fast = await resolveFastPathSupportReply(ctx);
  if (fast) return fast;

  if (!process.env.GEMINI_API_KEY) {
    return await resolveRuleBasedSupportReply(ctx);
  }

  const { systemInstruction, prompt } = buildSupportPrompt(ctx);

  let rawText = '';
  try {
    const interaction = await ai.interactions.create(
      {
        model: 'gemini-helium',
        system_instruction: systemInstruction,
        input: prompt,
        generation_config: { thinking_level: 'minimal' },
        store: false,
      },
      { timeout: 6000 }
    );
    rawText = extractInteractionText(interaction);
  } catch {
    try {
      const interaction = await ai.interactions.create(
        {
          model: 'gemini-4-hydrogen',
          system_instruction: systemInstruction,
          input: prompt,
          generation_config: { thinking_level: 'low' },
          store: false,
        },
        { timeout: 6000 }
      );
      rawText = extractInteractionText(interaction);
    } catch {
      return await resolveRuleBasedSupportReply(ctx);
    }
  }

  if (!rawText) {
    return await resolveRuleBasedSupportReply(ctx);
  }

  const needsAgent = rawText.startsWith('[AGENT]');
  rawText = sanitizeSecretContent(rawText.replace(/^\[(AGENT|OK)\]\s*/i, '').trim());

  return {
    replyBn: rawText,
    canAnswer: !needsAgent,
    needsAgent,
    topicKey: needsAgent ? 'agent_needed' : 'general',
    suggestedAction: needsAgent ? 'escalate_agent' : null,
  };
}

export interface RechargeScreenshotCheckInput {
  expectedTrxId: string;
  expectedAmount: number;
  expectedSender: string;
  txImage: { base64Data: string; mimeType: string };
  homeImage: { base64Data: string; mimeType: string };
  recordImage: { base64Data: string; mimeType: string };
}

export interface RechargeScreenshotCheckResult {
  valid: boolean;
  reasonBn?: string;
}

export async function verifyRechargeScreenshotsWithGemini(
  input: RechargeScreenshotCheckInput
): Promise<RechargeScreenshotCheckResult> {
  if (!process.env.GEMINI_API_KEY) {
    return { valid: true };
  }
  try {
    const prompt = `You are verifying 3 mobile screenshots submitted for a mobile financial recharge dispute on FRUVELLA.
Claimed details:
- Expected TrxID: ${input.expectedTrxId}
- Expected Amount (BDT): ${input.expectedAmount}
- Expected Sender Phone: ${input.expectedSender}

Image 1: Payment transaction screenshot (bKash/Nagad/payment app).
Image 2: FRUVELLA app home page screenshot.
Image 3: FRUVELLA app recharge record screenshot.

Strictly check:
1. Is Image 1 an actual payment/transfer screenshot (not a selfie, blank screen, meme, or unrelated photo)? If a TrxID is clearly readable in Image 1 and clearly DIFFERENT from "${input.expectedTrxId}", mark invalid. If an amount is clearly readable in Image 1 and clearly DIFFERENT from "${input.expectedAmount}", mark invalid.
2. Is Image 2 a mobile web/app home screen (not an unrelated photo)?
3. Is Image 3 a recharge/topup history/record screen (not an unrelated photo)?

Be fair to Bengali digits, compressed UI text, and cropped screenshots: only return valid=false if an image is clearly unrelated/fake OR clearly shows a conflicting TrxID or conflicting amount.
Return ONLY valid JSON: {"valid": boolean, "reason_bn": string}`;

    const interaction = await ai.interactions.create(
      {
        model: 'gemini-helium',
        input: [
          { type: 'text', text: prompt },
          { type: 'image', mime_type: input.txImage.mimeType, data: input.txImage.base64Data },
          { type: 'image', mime_type: input.homeImage.mimeType, data: input.homeImage.base64Data },
          { type: 'image', mime_type: input.recordImage.mimeType, data: input.recordImage.base64Data },
        ],
        generation_config: {
          thinking_level: 'minimal',
        },
        response_mime_type: 'application/json',
        store: false,
      },
      { timeout: 10000 }
    );
    const txt = extractInteractionText(interaction);
    if (!txt) return { valid: true };
    const parsed = JSON.parse(txt);
    if (parsed && parsed.valid === false) {
      return {
        valid: false,
        reasonBn:
          String(parsed.reason_bn || '').trim() ||
          'জমা দেওয়া স্ক্রিনশটগুলোর সাথে প্রদত্ত TrxID বা রিচার্জের তথ্য মেলেনি। সঠিক ও স্পষ্ট স্ক্রিনশট দিয়ে আবার চেষ্টা করুন।',
      };
    }
    return { valid: true };
  } catch {
    // Do not break verification on transient vision API/timeout error; deterministic DB & hash checks still protect against fraud.
    return { valid: true };
  }
}

export async function generateSupportReplyStream(
  ctx: SupportAiContext,
  onChunk: (cleanAccumulatedText: string) => void
): Promise<SupportAiResult> {
  if (ctx.image?.base64Data) {
    const visionRes = await analyzeSupportImageWithGemini({ ...ctx, image: ctx.image });
    onChunk(visionRes.replyBn);
    return visionRes;
  }

  const fast = await resolveFastPathSupportReply(ctx);
  if (fast) {
    onChunk(fast.replyBn);
    return fast;
  }

  if (!process.env.GEMINI_API_KEY) {
    const res = await resolveRuleBasedSupportReply(ctx);
    onChunk(res.replyBn);
    return res;
  }

  const { systemInstruction, prompt } = buildSupportPrompt(ctx);

  const runStream = async (model: 'gemini-helium' | 'gemini-4-hydrogen', thinkingLevel: 'minimal' | 'low') => {
    const stream = await ai.interactions.create(
      {
        model,
        system_instruction: systemInstruction,
        input: prompt,
        generation_config: { thinking_level: thinkingLevel },
        stream: true,
        store: false,
      },
      { timeout: 6000 }
    );
    let full = '';
    for await (const event of stream as AsyncIterable<any>) {
      if (event?.event_type === 'step.delta' && event?.delta?.type === 'text' && event.delta.text) {
        full += String(event.delta.text);
        const preview = sanitizeSecretContent(full.replace(/^\[(AGENT|OK)\]\s*/i, '').trim());
        if (preview) onChunk(preview);
      } else if (event?.event_type === 'interaction.completed') {
        const finalText = extractInteractionText(event?.interaction);
        if (!full && finalText) {
          full = finalText;
          const preview = sanitizeSecretContent(full.replace(/^\[(AGENT|OK)\]\s*/i, '').trim());
          if (preview) onChunk(preview);
        }
      }
    }
    return full;
  };

  let rawText = '';
  try {
    rawText = (await runStream('gemini-helium', 'minimal')).trim();
  } catch {
    try {
      rawText = (await runStream('gemini-4-hydrogen', 'low')).trim();
    } catch {
      const fallbackRes = await resolveRuleBasedSupportReply(ctx);
      onChunk(fallbackRes.replyBn);
      return fallbackRes;
    }
  }

  if (!rawText) {
    const fallbackRes = await resolveRuleBasedSupportReply(ctx);
    onChunk(fallbackRes.replyBn);
    return fallbackRes;
  }

  const needsAgent = rawText.startsWith('[AGENT]');
  rawText = sanitizeSecretContent(rawText.replace(/^\[(AGENT|OK)\]\s*/i, '').trim());

  return {
    replyBn: rawText,
    canAnswer: !needsAgent,
    needsAgent,
    topicKey: needsAgent ? 'agent_needed' : 'general',
    suggestedAction: needsAgent ? 'escalate_agent' : null,
  };
}
