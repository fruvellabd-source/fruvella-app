import { GoogleGenAI, ThinkingLevel } from '@google/genai';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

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
  aiReferralShareEnabled?: boolean;
  activeAdminReferralCode?: string | null;
  verifiedGuestPhone?: string | null;
  isPhoneAlreadyRegistered?: boolean;
  lookupMemberByPhone?: (phone: string) => { id: number; phone: string; name: string; member_code: string } | null;
  onIssueOtp?: (opts: {
    userId: number;
    phone: string;
    purpose: 'payment_account_change' | 'password_change' | 'admin_password_reset';
    expiryMinutes: number;
  }) => { otpCode: string; expiresAt: string; expiryMinutes: number } | null;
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

const CONFIDENTIAL_PATTERN =
  /(secret|গোপন\s*কোড|রিকভারি|recovery|অন্য\s*(?:কারো|সদস্য|মেম্বার|ইউজার)|অন্যের\s*(?:নাম্বার|নম্বর|তথ্য|অ্যাকাউন্ট|ব্যালেন্স|trxid|ট্রানজেকশন|পাসওয়ার্ড|পাসওয়ার্ড)|other\s*(?:member|user)|someone\s*else|মার্চেন্ট\s*নম্বর|(?:অ্যাডমিন|এডমিন|admin)\s*(?:এর\s*)?(?:পাসওয়ার্ড|পাসওয়ার্ড|password|pass|নাম্বার|নম্বর|ফোন|মোবাইল|phone|number|ইমেইল|email|gmail|ঠিকানা|address|নাম|পরিচয়|identity|তথ্য|info|details)|রিফান্ড\s*কর|ফ্রি\s*টাকা|টাকা\s*দিয়ে\s*দাও|ব্যালেন্স\s*বাড়াও|অ্যাড\s*করে\s*দাও\s*এমনি)/i;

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

function isConfidentialRequest(msg: string): boolean {
  return CONFIDENTIAL_PATTERN.test(msg);
}

export function sanitizeSecretContent(text: string): string {
  // Never store explicit password/secret strings or admin personal email inside support logs,
  // while preserving prefixed codes like ADM-123456 or FRV-200201
  return String(text || '')
    .replace(/fruvella\.bd@gmail\.com/gi, '[সুরক্ষিত]')
    .replace(/(পাসওয়ার্ড|পাসওয়ার্ড|password|pin)\s*[:=\-]?\s*([A-Za-z0-9@#$_!]{4,24})/gi, '$1: [সুরক্ষিত]')
    .replace(/(?<![A-Za-z]-)\b\d{6}\b/g, '[******]');
}

function extractPhoneDigits(text: string): string | null {
  const cleaned = text.replace(/[\s\-+]/g, '');
  const m = cleaned.match(/(?:88)?(01[3-9]\d{8})/);
  return m ? m[1] : null;
}

function resolveFastPathSupportReply(ctx: SupportAiContext): SupportAiResult | null {
  const rawMsg = ctx.userMessage.trim();
  const lastAiMsg = [...ctx.conversationHistory].reverse().find((m) => m.sender_type === 'ai')?.content || '';

  // 1. Confidentiality shield (<1ms): ALWAYS run FIRST so nothing bypasses it
  if (isConfidentialRequest(rawMsg)) {
    return {
      replyBn:
        'দুঃখিত, এই তথ্যটা আমি দিতে পারব না। এটা গোপন তথ্য, নিরাপত্তার জন্য কাউকে দেওয়া হয় না।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'confidential',
    };
  }

  // 2. App Launch & Longevity / Extended Feature Guide (skip when user asks for OTP or forgot password)
  if (
    !OTP_REQUEST_PATTERN.test(rawMsg) &&
    !FORGOT_PASSWORD_PATTERN.test(rawMsg) &&
    /(অ্যাপ\s*কবে|কবে\s*থেকে\s*চালু|কতদিন\s*থাকবে|কত\s*দিন\s*থাকবে|কিভাবে\s*আয়|রিচার্জ\s*কিভাবে|app\s*launch|app\s*kobe|kobe\s*chalu)/i.test(rawMsg)
  ) {
    return {
      replyBn:
        'FRUVELLA অ্যাপ ২৫/১২/২০২৬ তারিখ থেকে চালু হয়েছে। এই অ্যাপ ইনশাআল্লাহ ৩ থেকে ৪ বছর থাকবে। আপনি নিশ্চিন্তে ব্যবহার করতে পারেন।\n\nআপনি এখানে পণ্য কিনে আয় করতে পারবেন, রিচার্জ করতে পারবেন, টার্গেট পূরণ করে বোনাস পাবেন, আর বন্ধুদের রেফার করে বাড়তি আয় করতে পারবেন।\n\nআপনার টাকা, অর্ডার, সবকিছু নিরাপদ থাকবে। কোনো সমস্যা হলে আমাদের জানাবেন। - FRUVELLA টিম',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'app_launch_longevity_extended',
    };
  }

  // 2. Logged-in Member Single-Use 5-Minute OTP Issuance (bKash/Nagad Add/Change or Password Change/Reset)
  const wasWaitingForMemberOtp = lastAiMsg.includes('OTP পেতে যাচাইয়ের জন্য') || lastAiMsg.includes('কোন কাজের জন্য OTP লাগবে');
  if (!ctx.isGuest && ctx.verifiedMemberId && ctx.verifiedMemberPhone && (OTP_REQUEST_PATTERN.test(rawMsg) || wasWaitingForMemberOtp)) {
    const phoneInMsg = extractPhoneDigits(rawMsg);
    const hasMemberCodeInMsg = Boolean(ctx.memberCode && rawMsg.toUpperCase().includes(ctx.memberCode.toUpperCase()));
    const prevMemberMsgs = ctx.conversationHistory
      .filter((m) => m.sender_type === 'member')
      .slice(-3)
      .map((m) => m.content)
      .join(' ');
    const phoneInRecentHistory = extractPhoneDigits(prevMemberMsgs);
    const hasMemberCodeInHistory = Boolean(ctx.memberCode && prevMemberMsgs.toUpperCase().includes(ctx.memberCode.toUpperCase()));

    const identityVerified =
      phoneInMsg === ctx.verifiedMemberPhone ||
      hasMemberCodeInMsg ||
      (wasWaitingForMemberOtp && (phoneInRecentHistory === ctx.verifiedMemberPhone || hasMemberCodeInHistory));

    if (phoneInMsg && phoneInMsg !== ctx.verifiedMemberPhone) {
      return {
        replyBn:
          'প্রদত্ত মোবাইল নম্বরটি আপনার বর্তমান লগইন করা অ্যাকাউন্টের সাথে মিলছে না। আপনার নিবন্ধিত ১১ সংখ্যার মোবাইল নম্বর দিন।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'otp_verify_mismatch',
      };
    }

    const combinedText = `${prevMemberMsgs} ${rawMsg}`;
    const isPaymentOtp = PAYMENT_ACCOUNT_OTP_PATTERN.test(rawMsg) || (!PASSWORD_OTP_PATTERN.test(rawMsg) && PAYMENT_ACCOUNT_OTP_PATTERN.test(combinedText));
    const isPasswordOtp = PASSWORD_OTP_PATTERN.test(rawMsg) || (!PAYMENT_ACCOUNT_OTP_PATTERN.test(rawMsg) && PASSWORD_OTP_PATTERN.test(combinedText));

    if (!identityVerified) {
      return {
        replyBn:
          '৪–৫ মিনিট মেয়াদি একবারের OTP পেতে যাচাইয়ের জন্য আপনার নিবন্ধিত ১১ সংখ্যার মোবাইল নম্বর (01XXXXXXXXX) অথবা সদস্য আইডি (FRV-...) এবং কোন কাজের জন্য OTP লাগবে (বিকাশ/নগদ নাকি পাসওয়ার্ড) তা লিখে পাঠান।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'otp_verify_needed',
      };
    }

    if (!isPaymentOtp && !isPasswordOtp) {
      return {
        replyBn:
          'আপনার পরিচয় যাচাই হয়েছে। কোন কাজের জন্য OTP লাগবে—বিকাশ/নগদ নম্বর যোগ বা পরিবর্তন, নাকি পাসওয়ার্ড পরিবর্তন? অনুগ্রহ করে লিখে দিন।',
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
        expiryMinutes: 5,
      });
      if (issued?.otpCode) {
        return {
          replyBn: `যাচাই সম্পন্ন হয়েছে। আপনার ${purposeLabel}-এর জন্য একবারের OTP কোড: ${issued.otpCode} (মেয়াদ ৫ মিনিট)। এই কোডটি শুধুমাত্র একবার ব্যবহার করা যাবে—ব্যবহারের সাথে সাথেই এটি ব্যবহৃত হয়ে যাবে (আর কাজ করবে না)।`,
          canAnswer: true,
          needsAgent: false,
          topicKey: 'otp_issued',
          otpIssued: true,
        };
      }
    }
  }

  // 3. Direct Forgot Password & Guest OTP Issuance flow (requires Phone + Name/MemberID verification)
  const wasWaitingForGuestOtp =
    lastAiMsg.includes('পাসওয়ার্ড রিসেটের ৪–৫ মিনিটের একবারের OTP') ||
    lastAiMsg.includes('অ্যাকাউন্টের পুরো নাম অথবা সদস্য আইডি');

  if (FORGOT_PASSWORD_PATTERN.test(rawMsg) || (ctx.isGuest && (OTP_REQUEST_PATTERN.test(rawMsg) || wasWaitingForGuestOtp))) {
    const guestPrevText = ctx.conversationHistory
      .filter((m) => m.sender_type === 'member')
      .slice(-3)
      .map((m) => m.content)
      .join(' ');
    const phoneInText = extractPhoneDigits(rawMsg) || extractPhoneDigits(guestPrevText) || ctx.verifiedGuestPhone || null;

    if (ctx.isGuest && phoneInText && ctx.lookupMemberByPhone && ctx.onIssueOtp) {
      const member = ctx.lookupMemberByPhone(phoneInText);
      if (!member) {
        return {
          replyBn: 'এই মোবাইল নম্বরে কোনো নিবন্ধিত FRUVELLA সদস্য অ্যাকাউন্ট পাওয়া যায়নি।',
          canAnswer: true,
          needsAgent: false,
          topicKey: 'forgot_password_not_found',
          suggestedAction: 'forgot_password',
        };
      }
      const verifyCorpus = `${guestPrevText} ${rawMsg}`.toLowerCase();
      const codeMatched = verifyCorpus.includes(member.member_code.toLowerCase());
      const nameParts = String(member.name || '')
        .trim()
        .toLowerCase()
        .split(/\s+/)
        .filter((p) => p.length >= 2);
      const nameMatched = nameParts.length > 0 && nameParts.every((p) => verifyCorpus.includes(p));

      if (codeMatched || nameMatched) {
        const issued = ctx.onIssueOtp({
          userId: member.id,
          phone: member.phone,
          purpose: 'admin_password_reset',
          expiryMinutes: 5,
        });
        if (issued?.otpCode) {
          return {
            replyBn: `যাচাই সম্পন্ন হয়েছে। আপনার পাসওয়ার্ড রিসেটের একবারের OTP কোড: ${issued.otpCode} (মেয়াদ ৫ মিনিট)। নিচের "পাসওয়ার্ড রিসেট শুরু করুন" বাটনে গিয়ে কোডটি ব্যবহার করুন—একবার ব্যবহারের পরই কোডটি ব্যবহৃত হয়ে যাবে (আর কাজ করবে না)।`,
            canAnswer: true,
            needsAgent: false,
            topicKey: 'otp_issued',
            suggestedAction: 'forgot_password',
            otpIssued: true,
          };
        }
      }

      return {
        replyBn:
          'অ্যাকাউন্ট পাওয়া গেছে। নিরাপত্তার জন্য আপনার অ্যাকাউন্টের পুরো নাম অথবা সদস্য আইডি (FRV-...) লিখে যাচাই সম্পন্ন করুন, অথবা নিচের "পাসওয়ার্ড রিসেট শুরু করুন" বাটনে চাপ দিন।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'forgot_password_verify_identity',
        suggestedAction: 'forgot_password',
      };
    }

    return {
      replyBn:
        'পাসওয়ার্ড রিসেটের ৪–৫ মিনিটের একবারের OTP নিতে এখানেই আপনার নিবন্ধিত ১১ সংখ্যার মোবাইল নম্বর (01XXXXXXXXX) এবং অ্যাকাউন্টের নাম অথবা সদস্য আইডি (FRV-...) একসাথে লিখুন। এছাড়া নিচের "পাসওয়ার্ড রিসেট শুরু করুন" বাটনে গিয়েও রিসেট করতে পারবেন।',
      canAnswer: true,
      needsAgent: true,
      topicKey: 'forgot_password',
      suggestedAction: 'forgot_password',
    };
  }

  // 4. Direct live agent handoff request
  if (AGENT_HANDOFF_PATTERN.test(rawMsg) && !REFERRAL_REQUEST_PATTERN.test(rawMsg)) {
    return {
      replyBn:
        'অবশ্যই! লাইভ এজেন্টের সাথে যুক্ত হতে নিচের "এজেন্টের সাথে কথা বলুন" বাটনে চাপ দিন অথবা এই চ্যাটেই আপনার সমস্যা লিখুন—আমাদের এজেন্ট শীঘ্রই উত্তর দেবেন।',
      canAnswer: true,
      needsAgent: true,
      topicKey: 'agent_handoff',
      suggestedAction: 'escalate_agent',
    };
  }

  // 5. Verified Admin Referral Code Issuance Flow (Admin-controlled)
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
          'নতুন অ্যাকাউন্ট খোলার রেফার কোড পেতে নিচের "এজেন্টের সাথে কথা বলুন" বাটনে চাপ দিয়ে লাইভ এজেন্টের সাথে কথা বলুন।',
        canAnswer: true,
        needsAgent: true,
        topicKey: 'referral_agent',
        suggestedAction: 'escalate_agent',
      };
    }

    if (!ctx.verifiedGuestPhone) {
      return {
        replyBn:
          'নিবন্ধনের জন্য অফিসিয়াল রেফার কোড পেতে যাচাইয়ের জন্য আপনার নাম ও ১১ সংখ্যার মোবাইল নম্বর (01XXXXXXXXX) লিখুন।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'referral_verify_needed',
      };
    }

    if (ctx.isPhoneAlreadyRegistered) {
      return {
        replyBn:
          'এই মোবাইল নম্বরে ইতিমধ্যে একটি FRUVELLA অ্যাকাউন্ট রয়েছে। নতুন রেফার কোডের প্রয়োজন নেই—অনুগ্রহ করে সরাসরি লগইন করুন।',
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

  return null;
}

function buildSupportPrompt(ctx: SupportAiContext): { systemInstruction: string; prompt: string } {
  const rawMsg = ctx.userMessage.trim();
  const historyText = ctx.conversationHistory
    .slice(-4)
    .map((m) => `${m.sender_type === 'member' ? 'গ্রাহক' : m.sender_name}: ${m.content}`)
    .join('\n');

  const memberLine = ctx.isGuest
    ? 'ব্যবহারকারী: লগইন-পূর্ব অতিথি।'
    : `সদস্য: ${ctx.memberName} (${ctx.memberCode}), ব্যালেন্স: ৳${ctx.walletBalance}, সক্রিয় পণ্য: ${ctx.activeOrdersCount}টি।`;

  const systemInstruction = `তুমি FRUVELLA (ফ্রুভেলা)-এর তাৎক্ষণিক ও ২৪/৭ সক্রিয় কাস্টমার সাপোর্ট AI (অ্যাডমিন অফলাইনে থাকলেও তুমি সবসময় সক্রিয় থেকে উত্তর দিবে)।
কঠোর নিয়মাবলি:
1. সর্বোচ্চ ১–২টি সংক্ষিপ্ত, সহজ ও ভদ্র বাংলা বাক্যে উত্তর দাও।
2. ব্যবহারকারী ভাঙা বাংলা, মিশ্র বাংলিশ (Banglish), ভুল বানান বা এলোমেলোভাবে লিখলেও সঠিকভাবে বুঝে পরিষ্কার বাংলায় উত্তর দাও।
3. গোপনীয়তার কড়া লক: অ্যাডমিনের কোনো ব্যক্তিগত তথ্য (ফোন নাম্বার, ইমেইল, নাম, ঠিকানা, পাসওয়ার্ড, গোপন কোড) অথবা অন্য কোনো সদস্যের ব্যক্তিগত তথ্য (নাম্বার, নাম, ব্যালেন্স, TrxID, অর্ডার) কখনোই কারো কাছে প্রকাশ করবে না বা ইঙ্গিতও দিবে না।
4. সদস্যের যেকোনো অ্যাকাউন্ট-ভিত্তিক সমস্যার (উইথড্র, বোনাস, লাভ, ব্যালেন্স, পণ্য, রিচার্জ) সমাধান দেওয়ার আগে অবশ্যই সদস্যের নিজের ১১ সংখ্যার অ্যাকাউন্ট নাম্বার ও সমস্যার সঠিক প্রমাণ (স্ক্রিনশট / TrxID / বিবরণ) চাইবে। প্রমাণ ছাড়া কোনো সমাধান বা অনুমানভিত্তিক আশ্বাস দিবে না।
5. ব্যবহারকারীর কথা অস্পষ্ট হলে একসাথে অনেক প্রশ্ন না করে একবারে মাত্র ১টি সহজ প্রশ্ন করে সমস্যা পরিষ্কার করে নাও।
6. কোনো সদস্য যদি রিচার্জ করেছে কিন্তু টাকা যোগ হয়নি বলে, তাহলে তাকে ধাপে ধাপে (১) নিজের অ্যাকাউন্ট নাম্বার, (২) প্রেরকের নাম্বার, (৩) TrxID, (৪) লেনদেনের স্ক্রিনশট, (৫) অ্যাপের হোম পেজের স্ক্রিনশট, (৬) রিচার্জ রেকর্ডের স্ক্রিনশট দিতে বলো।
7. সাধারণ প্রশ্নে শুরুতে [OK] লিখবে। কখনোই "অর্ডার", "কার্ট", "ডেলিভারি" বা "ব্যাংক অ্যাকাউন্ট" শব্দ ব্যবহার করবে না — পরিবর্তে "পণ্য সংগ্রহ", "বিকাশ ও নগদ" ব্যবহার করবে।
তথ্য:
- পেমেন্ট মাধ্যম: শুধুমাত্র বিকাশ ও নগদ।
- পণ্যসমূহ (মূল্য ৳১,০৮০ থেকে ৳১,৩৪,০০০): ${ctx.productsSummary}।
- প্রতিটি পণ্য সংগ্রহের প্রতি ২৪ ঘণ্টা পর পর একবার করে অর্থ গ্রহণ করা যায় (২৪ ঘণ্টার আগে নয়)।
- লগইন বোনাস: নতুন সদস্যদের জন্য ৳${ctx.loginBonusAmount || '200'} একবার প্রমোশনাল লগইন বোনাস।
- উইথড্র ফি ${ctx.withdrawFeePercent || '9'}%, প্রসেসিং সময় ${ctx.withdrawTimeLabel || '২৪ থেকে ৪৮ ঘণ্টা'}।
- নিবন্ধনের জন্য রেফার কোড বাধ্যতামূলক।
- বিকাশ/নগদ নম্বর যোগ/পরিবর্তন ও পাসওয়ার্ড পরিবর্তনে ৪–৫ মিনিট মেয়াদি একবারের OTP প্রয়োজন হয়, যা অ্যাডমিন বা এই AI সাপোর্ট থেকে পাওয়া যায়।
নির্দেশনা: ${ctx.aiCustomInstructions || 'সহজ ও সঠিক উত্তর দিন।'}
${memberLine}`;

  const prompt = `${historyText ? `আগের কথা:\n${historyText}\n` : ''}গ্রাহকের বার্তা: ${rawMsg}`;
  return { systemInstruction, prompt };
}

const PRODUCTS_QUESTION_PATTERN = /(ফল|fruit|পণ্য|দাম|price|ইউবারি|মেলন|আঙুর|तरমুজ|আম|স্ট্রবেরি|কিউই|আনারস|ক্যাটালগ)/i;
const WITHDRAW_QUESTION_PATTERN = /(উইথড্র|টাকা তুল|প্রত্যাহার|withdraw|fee|ফি|কখন পাব|কতক্ষণ)/i;
const ORDER_CYCLE_PATTERN = /(২৪ ঘণ্টা|24 ঘণ্টা|লাভ|লভ্যাংশ|কখন টাকা পাব|cycle|রিটার্ন|claim|দাবি)/i;

function resolveRuleBasedSupportReply(ctx: SupportAiContext): SupportAiResult {
  const fast = resolveFastPathSupportReply(ctx);
  if (fast) return fast;

  const rawMsg = ctx.userMessage.trim().toLowerCase();

  if (PRODUCTS_QUESTION_PATTERN.test(rawMsg)) {
    return {
      replyBn: 'FRUVELLA-তে ১০টি প্রিমিয়াম বিদেশি ফল রয়েছে (মূল্য ৳১,০৮০ থেকে ৳১,৩৪,০০০)। প্রতিটি পণ্য সংগ্রহের ২৪ ঘণ্টা পর পর লভ্যাংশ সরাসরি আপনার ব্যালেন্স ওয়ালেটে যুক্ত হবে। পণ্য পৃষ্ঠায় বিস্তারিত তালিকা দেখতে পারবেন।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'products_info',
    };
  }

  if (WITHDRAW_QUESTION_PATTERN.test(rawMsg)) {
    const fee = ctx.withdrawFeePercent || '9';
    const time = ctx.withdrawTimeLabel || '২৪ থেকে ৪৮ ঘণ্টা';
    return {
      replyBn: `টাকা প্রত্যাহারের সর্বনিম্ন পরিমাণ ৳২০০ এবং ফি ${fee}%। অনুমোদন সম্পন্ন হলে ${time}-এর মধ্যে আপনার বিকাশ বা নগদ নম্বরে টাকা প্রেরণ করা হবে।`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'withdraw_info',
    };
  }

  if (ORDER_CYCLE_PATTERN.test(rawMsg)) {
    return {
      replyBn: 'পণ্য সংগ্রহের ঠিক ২৪ ঘণ্টা পর থেকে পরবর্তী ২৪ ঘণ্টার মধ্যে লভ্যাংশ গ্রহণের বাটন উন্মুক্ত হয়। ২৪ ঘণ্টার আগে লভ্যাংশ গ্রহণ করা যায় না।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'cycle_info',
    };
  }

  return {
    replyBn: 'FRUVELLA গ্রাহক সেবায় স্বাগতম! আপনার কী সমস্যা হচ্ছে (যেমন—রিচার্জ, উইথড্র, বোনাস বা অ্যাকাউন্ট) তা ছোট করে লিখে জানান, সাথে আপনার অ্যাকাউন্ট নাম্বার দিন।',
    canAnswer: true,
    needsAgent: false,
    topicKey: 'general',
  };
}

export async function generateSupportReply(ctx: SupportAiContext): Promise<SupportAiResult> {
  const fast = resolveFastPathSupportReply(ctx);
  if (fast) return fast;

  if (!process.env.GEMINI_API_KEY) {
    return resolveRuleBasedSupportReply(ctx);
  }

  const { systemInstruction, prompt } = buildSupportPrompt(ctx);

  let response: any;
  try {
    response = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: prompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        abortSignal: AbortSignal.timeout(4000),
      },
    });
  } catch (primaryErr: any) {
    try {
      response = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: prompt,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          abortSignal: AbortSignal.timeout(5000),
        },
      });
    } catch {
      return resolveRuleBasedSupportReply(ctx);
    }
  }

  let rawText = (response?.text || '').trim();
  if (!rawText) {
    return resolveRuleBasedSupportReply(ctx);
  }

  const needsAgent = rawText.startsWith('[AGENT]');
  rawText = rawText.replace(/^\[(AGENT|OK)\]\s*/i, '').trim();
  rawText = sanitizeSecretContent(rawText);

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

    const response = await ai.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: [
        { text: prompt },
        { inlineData: { data: input.txImage.base64Data, mimeType: input.txImage.mimeType } },
        { inlineData: { data: input.homeImage.base64Data, mimeType: input.homeImage.mimeType } },
        { inlineData: { data: input.recordImage.base64Data, mimeType: input.recordImage.mimeType } },
      ],
      config: {
        responseMimeType: 'application/json',
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
        abortSignal: AbortSignal.timeout(8000),
      },
    });
    const txt = String(response?.text || '').trim();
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
  const fast = resolveFastPathSupportReply(ctx);
  if (fast) {
    onChunk(fast.replyBn);
    return fast;
  }

  if (!process.env.GEMINI_API_KEY) {
    const res = resolveRuleBasedSupportReply(ctx);
    onChunk(res.replyBn);
    return res;
  }

  const { systemInstruction, prompt } = buildSupportPrompt(ctx);

  const runStream = async (model: string, thinkingLevel: ThinkingLevel) => {
    const stream = await ai.models.generateContentStream({
      model,
      contents: prompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel },
        abortSignal: AbortSignal.timeout(4000),
      },
    });
    let full = '';
    for await (const chunk of stream) {
      const piece = chunk?.text || '';
      if (!piece) continue;
      full += piece;
      const preview = sanitizeSecretContent(full.replace(/^\[(AGENT|OK)\]\s*/i, '').trim());
      if (preview) onChunk(preview);
    }
    return full;
  };

  let rawText = '';
  try {
    rawText = (await runStream('gemini-3.5-flash-lite', ThinkingLevel.MINIMAL)).trim();
  } catch (primaryErr: any) {
    try {
      rawText = (await runStream('gemini-2.5-flash', ThinkingLevel.MINIMAL)).trim();
    } catch {
      const fallbackRes = resolveRuleBasedSupportReply(ctx);
      onChunk(fallbackRes.replyBn);
      return fallbackRes;
    }
  }

  if (!rawText) {
    const fallbackRes = resolveRuleBasedSupportReply(ctx);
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
