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
  lookupMemberByPhone?: (phone: string) => Promise<{ id: number; phone: string; name: string; member_code: string } | null>;
  onIssueOtp?: (opts: {
    userId: number;
    phone: string;
    purpose: 'payment_account_change' | 'password_change' | 'admin_password_reset';
    expiryMinutes: number;
  }) => Promise<{ otpCode: string; expiresAt: string; expiryMinutes: number } | null>;
}

export interface ClientSupportAiResult {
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

const PRODUCTS_QUESTION_PATTERN =
  /(ফল|fruit|পণ্য|দাম|price|ইউবারি|মেলন|আঙুর|তরমুজ|আম|স্ট্রবেরি|কিউই|আনারস|ক্যাটালগ)/i;

const WITHDRAW_QUESTION_PATTERN =
  /(উইথড্র|টাকা তুল|প্রত্যাহার|withdraw|fee|ফি|কখন পাব|কতক্ষণ)/i;

const ORDER_CYCLE_PATTERN =
  /(২৪ ঘণ্টা|24 ঘণ্টা|লাভ|লভ্যাংশ|কখন টাকা পাব|cycle|রিটার্ন|claim|দাবি)/i;

const PROBLEM_PROOF_PATTERN =
  /(সমস্যা|problem|prob|somossa|somosha|টাকা\s*(?:আস|পাই|যোগ|কাট|কম)|ব্যালেন্স|balance|বোনাস|bonus|কমিশন|commission|পেন্ডিং|pending|ভুল|হয়\s*নাই|hoy\s*nai|paini|aseni|পাই\s*নি|অ্যাকাউন্ট|account|acount|লগইন|login|trx)/i;

export function sanitizeSecretContent(text: string): string {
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

export async function generateClientSupportReply(
  ctx: ClientSupportAiContext
): Promise<ClientSupportAiResult> {
  const rawMsg = ctx.userMessage.trim();
  const lastAiMsg = [...ctx.conversationHistory].reverse().find((m) => m.sender_type === 'ai')?.content || '';

  // 1. Confidentiality shield: ALWAYS run FIRST so nothing bypasses it
  if (CONFIDENTIAL_PATTERN.test(rawMsg)) {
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

  // 2. Member Single-Use OTP (bKash/Nagad or Password Change)
  const wasWaitingForMemberOtp =
    lastAiMsg.includes('OTP পেতে যাচাইয়ের জন্য') || lastAiMsg.includes('কোন কাজের জন্য OTP লাগবে');
  if (
    !ctx.isGuest &&
    ctx.verifiedMemberId &&
    ctx.verifiedMemberPhone &&
    (OTP_REQUEST_PATTERN.test(rawMsg) || wasWaitingForMemberOtp)
  ) {
    const phoneInMsg = extractPhoneDigits(rawMsg);
    const hasMemberCodeInMsg = Boolean(
      ctx.memberCode && rawMsg.toUpperCase().includes(ctx.memberCode.toUpperCase())
    );
    const prevMemberMsgs = ctx.conversationHistory
      .filter((m) => m.sender_type === 'member')
      .slice(-3)
      .map((m) => m.content)
      .join(' ');
    const phoneInRecentHistory = extractPhoneDigits(prevMemberMsgs);
    const hasMemberCodeInHistory = Boolean(
      ctx.memberCode && prevMemberMsgs.toUpperCase().includes(ctx.memberCode.toUpperCase())
    );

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
    const isPaymentOtp =
      PAYMENT_ACCOUNT_OTP_PATTERN.test(rawMsg) ||
      (!PASSWORD_OTP_PATTERN.test(rawMsg) && PAYMENT_ACCOUNT_OTP_PATTERN.test(combinedText));
    const isPasswordOtp =
      PASSWORD_OTP_PATTERN.test(rawMsg) ||
      (!PAYMENT_ACCOUNT_OTP_PATTERN.test(rawMsg) && PASSWORD_OTP_PATTERN.test(combinedText));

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
      const issued = await ctx.onIssueOtp({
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

  // 3. Guest Forgot Password & OTP
  const wasWaitingForGuestOtp =
    lastAiMsg.includes('পাসওয়ার্ড রিসেটের ৪–৫ মিনিটের একবারের OTP') ||
    lastAiMsg.includes('অ্যাকাউন্টের পুরো নাম অথবা সদস্য আইডি');

  if (
    FORGOT_PASSWORD_PATTERN.test(rawMsg) ||
    (ctx.isGuest && (OTP_REQUEST_PATTERN.test(rawMsg) || wasWaitingForGuestOtp))
  ) {
    const guestPrevText = ctx.conversationHistory
      .filter((m) => m.sender_type === 'member')
      .slice(-3)
      .map((m) => m.content)
      .join(' ');
    const phoneInText =
      extractPhoneDigits(rawMsg) || extractPhoneDigits(guestPrevText) || ctx.verifiedGuestPhone || null;

    if (ctx.isGuest && phoneInText && ctx.lookupMemberByPhone && ctx.onIssueOtp) {
      const member = await ctx.lookupMemberByPhone(phoneInText);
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
        const issued = await ctx.onIssueOtp({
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

  // 4. Live Agent Request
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

  // 5. Official Referral Code Sharing
  const wasWaitingForReferral =
    lastAiMsg.includes('যাচাইয়ের জন্য আপনার নাম ও ১১ সংখ্যার মোবাইল নম্বর') ||
    lastAiMsg.includes('যাচাইয়ের জন্য আপনার ১১ সংখ্যার মোবাইল নম্বর');
  const hasPhoneInMsg = /\b01[3-9]\d{8}\b/.test(rawMsg.replace(/[\s\-+]/g, '').replace(/^88/, ''));

  if (REFERRAL_REQUEST_PATTERN.test(rawMsg) || (ctx.isGuest && wasWaitingForReferral && hasPhoneInMsg)) {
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

  // 6. Products & Catalog Q&A
  if (PRODUCTS_QUESTION_PATTERN.test(rawMsg)) {
    return {
      replyBn:
        'FRUVELLA-তে ১০টি প্রিমিয়াম বিদেশি ফল রয়েছে (মূল্য ৳১,০৮০ থেকে ৳১,৩৪,০০০)। প্রতিটি পণ্য সংগ্রহের ২৪ ঘণ্টা পর পর লভ্যাংশ সরাসরি আপনার ব্যালেন্স ওয়ালেটে যুক্ত হবে। পণ্য পৃষ্ঠায় বিস্তারিত তালিকা দেখতে পারবেন।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'products_info',
    };
  }

  // 7. Withdraw Rules & Time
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

  // 8. Order 24h Cycle
  if (ORDER_CYCLE_PATTERN.test(rawMsg)) {
    return {
      replyBn:
        'পণ্য সংগ্রহের ঠিক ২৪ ঘণ্টা পর থেকে পরবর্তী ২৪ ঘণ্টার মধ্যে লভ্যাংশ গ্রহণের বাটন উন্মুক্ত হয়। ২৪ ঘণ্টার আগে লভ্যাংশ গ্রহণ করা যায় না।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'cycle_info',
    };
  }

  // 9. Problem verification / proof gate (one question at a time)
  const phoneInMsg = extractPhoneDigits(rawMsg);
  const wasWaitingForProblemPhone =
    lastAiMsg.includes('আপনার নিজের ১১ সংখ্যার অ্যাকাউন্ট নাম্বারটি লিখুন') ||
    lastAiMsg.includes('নিজের অ্যাকাউন্ট নাম্বার ও সমস্যার');
  const wasWaitingForProblemProof =
    lastAiMsg.includes('সমস্যার সঠিক প্রমাণ') ||
    lastAiMsg.includes('স্ক্রিনশট বা বিস্তারিত প্রমাণ পাঠান');

  if (!ctx.isGuest && ctx.verifiedMemberPhone && phoneInMsg && phoneInMsg !== ctx.verifiedMemberPhone) {
    return {
      replyBn:
        'প্রদত্ত মোবাইল নাম্বারটি আপনার নিজের অ্যাকাউন্টের সাথে মিলছে না। যাচাইয়ের জন্য অনুগ্রহ করে আপনার নিজের নিবন্ধিত ১১ সংখ্যার অ্যাকাউন্ট নাম্বারটি দিন।',
      canAnswer: true,
      needsAgent: false,
      topicKey: 'problem_phone_mismatch',
    };
  }

  if (PROBLEM_PROOF_PATTERN.test(rawMsg) || wasWaitingForProblemPhone || wasWaitingForProblemProof) {
    const recentMemberCorpus = ctx.conversationHistory
      .filter((m) => m.sender_type === 'member')
      .slice(-4)
      .map((m) => m.content)
      .join(' ');
    const matchedOwnPhone =
      (!ctx.isGuest &&
        ctx.verifiedMemberPhone &&
        (phoneInMsg === ctx.verifiedMemberPhone || extractPhoneDigits(recentMemberCorpus) === ctx.verifiedMemberPhone)) ||
      Boolean(ctx.isGuest && phoneInMsg);

    if (!matchedOwnPhone) {
      return {
        replyBn:
          'আপনার সমস্যাটি যাচাই ও সমাধানের জন্য প্রথমে আপনার নিজের ১১ সংখ্যার অ্যাকাউন্ট নাম্বারটি লিখুন।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'problem_ask_phone',
      };
    }

    const hasImageAttachedInMsg = rawMsg.includes('[ছবি') || rawMsg.includes('[ভিডিও') || rawMsg.includes('http');
    const hasTrxOrDetails = /\b[A-Za-z0-9]{6,}\b/.test(rawMsg.replace(/01[3-9]\d{8}/g, '')) && rawMsg.length > 15;
    if (!hasImageAttachedInMsg && !hasTrxOrDetails) {
      return {
        replyBn:
          'আপনার অ্যাকাউন্ট নাম্বার পাওয়া গেছে। এখন সমস্যার সঠিক প্রমাণ হিসেবে স্ক্রিনশট অথবা লেনদেনের বিস্তারিত তথ্য (TrxID/তারিখ/পরিমাণ) পাঠান। প্রমাণ ছাড়া সমাধান দেওয়া সম্ভব নয়।',
        canAnswer: true,
        needsAgent: false,
        topicKey: 'problem_ask_proof',
      };
    }

    return {
      replyBn: `ধন্যবাদ, আপনার অ্যাকাউন্ট নাম্বার ও প্রমাণ গ্রহণ করা হয়েছে। আপনার বর্তমান ব্যালেন্স ৳${ctx.walletBalance} (পেন্ডিং: ৳${ctx.pendingAmount}, প্রাপ্ত: ৳${ctx.receivedAmount})। আপনার তথ্য যাচাই করে পরবর্তী পদক্ষেপ নেওয়া হচ্ছে।`,
      canAnswer: true,
      needsAgent: false,
      topicKey: 'problem_proof_received',
    };
  }

  // 10. Default polite one-question clarification (handles messy/unclear Bangla or Banglish)
  return {
    replyBn:
      'FRUVELLA গ্রাহক সেবায় স্বাগতম! আপনার কী সমস্যা হচ্ছে (যেমন—রিচার্জ, উইথড্র, বোনাস বা অ্যাকাউন্ট) তা ছোট করে লিখে জানান, সাথে আপনার অ্যাকাউন্ট নাম্বার দিন।',
    canAnswer: true,
    needsAgent: false,
    topicKey: 'general',
  };
}

export async function generateClientSupportReplyStream(
  ctx: ClientSupportAiContext,
  onChunk: (accumulated: string) => void
): Promise<ClientSupportAiResult> {
  const result = await generateClientSupportReply(ctx);
  const words = result.replyBn.split(' ');
  let accumulated = '';
  for (let i = 0; i < words.length; i++) {
    accumulated += (i > 0 ? ' ' : '') + words[i];
    onChunk(accumulated);
    await new Promise((r) => setTimeout(r, 20));
  }
  return result;
}
