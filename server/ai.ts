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
}

export interface SupportAiResult {
  replyBn: string;
  canAnswer: boolean;
  needsAgent: boolean;
  topicKey: string;
  suggestedAction?: 'forgot_password' | 'escalate_agent' | null;
  referralCodeIssued?: string | null;
}

const CONFIDENTIAL_PATTERN =
  /(otp|ওটিপি|password|পাসওয়ার্ড|পাসওয়ার্ড|পিন|pin|secret|গোপন|রিকভারি|recovery|trxid|ট্রানজ্যাকশন|অন্য কারো|অন্যের|number দাও|নাম্বার দাও|মার্চেন্ট নম্বর|বিকাশ নম্বর|নগদ নম্বর|অ্যাডমিন পাসওয়ার্ড|এডমিন পাসওয়ার্ড|রিফান্ড কর|টাকা দিয়ে দাও|ব্যালেন্স বাড়াও|bhule|vule|reset)/i;

const FORGOT_PASSWORD_PATTERN =
  /(পাসওয়ার্ড ভুলে|পাসওয়ার্ড ভুলে|ভুলে গেছি|ভুলে গেসি|forgot\s*password|password\s*(bhule|vule|reset|harai|nai|change)|pass\s*vule|pasword)/i;

const AGENT_HANDOFF_PATTERN =
  /(এজেন্ট|agent|মানুষ|সরাসরি কথা|লাইভ সাপোর্ট|agent er sathe|kotha bolbo|live support)/i;

const REFERRAL_REQUEST_PATTERN =
  /(রেফার|রেফারেল|আমন্ত্রণ\s*কোড|ইনভাইট|invite\s*code|refer(?:ral)?\s*code|অ্যাকাউন্ট\s*খুল|নিবন্ধন|সাইন\s*আপ|register|sign\s*up)/i;

function isConfidentialRequest(msg: string): boolean {
  return CONFIDENTIAL_PATTERN.test(msg);
}

export function sanitizeSecretContent(text: string): string {
  // Never store raw 6-digit OTPs or explicit password/secret strings inside support logs,
  // while preserving prefixed codes like ADM-123456 or FRV-200201
  return String(text || '')
    .replace(/(otp|ওটিপি|পাসওয়ার্ড|পাসওয়ার্ড|password|pin)\s*[:=\-]?\s*([A-Za-z0-9@#$_!]{4,24})/gi, '$1: [সুরক্ষিত]')
    .replace(/(?<![A-Za-z]-)\b\d{6}\b/g, '[******]');
}

function resolveFastPathSupportReply(ctx: SupportAiContext): SupportAiResult | null {
  const rawMsg = ctx.userMessage.trim();

  // 1. Direct Forgot Password flow recognition
  if (FORGOT_PASSWORD_PATTERN.test(rawMsg)) {
    return {
      replyBn:
        'পাসওয়ার্ড রিসেট করার জন্য নিচের "পাসওয়ার্ড রিসেট শুরু করুন" বাটনে চাপ দিয়ে আপনার নিবন্ধিত ফোন নম্বর দিন। একবারের অ্যাডমিন OTP পেতে নিচের "এজেন্টের সাথে কথা বলুন" বাটনেও যোগাযোগ করতে পারেন।',
      canAnswer: true,
      needsAgent: true,
      topicKey: 'forgot_password',
      suggestedAction: 'forgot_password',
    };
  }

  // 2. Confidentiality shield (<1ms): NEVER reveal or process secrets/private data via AI
  if (isConfidentialRequest(rawMsg)) {
    return {
      replyBn:
        'নিরাপত্তার কারণে কোনো গোপন তথ্য (OTP, পাসওয়ার্ড, ব্যক্তিগত অ্যাকাউন্ট তথ্য বা TrxID যাচাই) AI দিতে পারে না। সরাসরি সহায়তার জন্য নিচের "এজেন্টের সাথে কথা বলুন" বাটনে চাপ দিন।',
      canAnswer: false,
      needsAgent: true,
      topicKey: 'confidential',
      suggestedAction: 'escalate_agent',
    };
  }

  // 3. Direct live agent handoff request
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

  // 4. Verified Admin Referral Code Issuance Flow (Admin-controlled)
  const lastAiMsg = [...ctx.conversationHistory].reverse().find((m) => m.sender_type === 'ai')?.content || '';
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

  const systemInstruction = `তুমি FRUVELLA (ফ্রুভেলা)-এর তাৎক্ষণিক কাস্টমার সাপোর্ট AI।
কঠোর নিয়মাবলি:
1. সর্বোচ্চ ১–২টি সংক্ষিপ্ত, সহজ ও ভদ্র বাংলা বাক্যে উত্তর দাও (যেন ০ সেকেন্ডেই গ্রাহক উত্তর পায়)।
2. ব্যবহারকারী ইংরেজি, বাংলা, মিশ্র বাংলিশ বা বানান ভুলে লিখলেও সঠিকভাবে বুঝে বাংলায় উত্তর দাও।
3. কখনোই গোপন তথ্য (OTP, পাসওয়ার্ড, রিকভারি কোড, ব্যক্তিগত নম্বর, TrxID যাচাই, অন্যের তথ্য) বা অনুমান করে কোনো রেফার কোড দিবে না।
4. গ্রাহকের প্রশ্ন অস্পষ্ট বা অসম্পূর্ণ হলে অনুমান না করে একবারে মাত্র ১টি সংক্ষিপ্ত পাল্টা প্রশ্ন করে বিষয়টি স্পষ্ট করে তারপর সঠিক উত্তর দাও।
5. সাধারণ প্রশ্নে শুরুতে [OK] লিখবে।
6. কখনোই "অর্ডার", "কার্ট", "ডেলিভারি" বা "ব্যাংক অ্যাকাউন্ট" শব্দ ব্যবহার করবে না — পরিবর্তে "পণ্য সংগ্রহ", "বিকাশ ও নগদ" ব্যবহার করবে।
7. কখনোই কোনো সদস্যের অ্যাকাউন্ট তথ্য বা পাসওয়ার্ড/OTP পরিবর্তন/প্রকাশ করবে না।
তথ্য:
- পেমেন্ট মাধ্যম: শুধুমাত্র বিকাশ ও নগদ।
- পণ্যসমূহ (মূল্য ৳১,০৮০ থেকে ৳১,৪৫,৮৬৭): ${ctx.productsSummary}।
- প্রতিটি পণ্য সংগ্রহের প্রতি ২৪ ঘণ্টা পর পর একবার করে অর্থ গ্রহণ করা যায় (২৪ ঘণ্টার আগে নয়)।
- লগইন বোনাস: নতুন সদস্যদের জন্য ৳${ctx.loginBonusAmount || '200'} একবার প্রমোশনাল লগইন বোনাস।
- উইথড্র ফি ${ctx.withdrawFeePercent || '9'}%, প্রসেসিং সময় ${ctx.withdrawTimeLabel || '২৪ থেকে ৪৮ ঘণ্টা'}।
- নিবন্ধনের জন্য রেফার কোড বাধ্যতামূলক।
- পাসওয়ার্ড ভুলে গেলে বার্তার নিচের "পাসওয়ার্ড রিসেট শুরু করুন" বাটনে গিয়ে অনুমোদিত অ্যাডমিনের একবারের OTP দিয়ে রিসেট করা যায়।
নির্দেশনা: ${ctx.aiCustomInstructions || 'সহজ ও সঠিক উত্তর দিন।'}
${memberLine}`;

  const prompt = `${historyText ? `আগের কথা:\n${historyText}\n` : ''}গ্রাহকের বার্তা: ${rawMsg}`;
  return { systemInstruction, prompt };
}

export async function generateSupportReply(ctx: SupportAiContext): Promise<SupportAiResult> {
  const fast = resolveFastPathSupportReply(ctx);
  if (fast) return fast;

  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY কনফিগার করা হয়নি। অনুগ্রহ করে Settings > Secrets প্যানেলে API কী সেট করুন।');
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
        abortSignal: AbortSignal.timeout(3000),
      },
    });
  } catch (primaryErr: any) {
    const msg = String(primaryErr?.message || primaryErr?.name || '');
    if (
      msg.includes('503') ||
      msg.includes('UNAVAILABLE') ||
      msg.includes('429') ||
      msg.includes('high demand') ||
      msg.includes('TimeoutError') ||
      msg.includes('AbortError') ||
      msg.includes('aborted')
    ) {
      response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          abortSignal: AbortSignal.timeout(4000),
        },
      });
    } else {
      throw primaryErr;
    }
  }

  let rawText = (response?.text || '').trim();
  if (!rawText) {
    throw new Error('AI থেকে উত্তর পাওয়া যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন বা এজেন্টের সাথে কথা বলুন।');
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
    throw new Error('GEMINI_API_KEY কনফিগার করা হয়নি। অনুগ্রহ করে Settings > Secrets প্যানেলে API কী সেট করুন।');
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
    const msg = String(primaryErr?.message || primaryErr?.name || '');
    if (
      msg.includes('503') ||
      msg.includes('UNAVAILABLE') ||
      msg.includes('429') ||
      msg.includes('high demand') ||
      msg.includes('TimeoutError') ||
      msg.includes('AbortError') ||
      msg.includes('aborted')
    ) {
      rawText = (await runStream('gemini-4-hydrogen', ThinkingLevel.LOW)).trim();
    } else {
      throw primaryErr;
    }
  }

  if (!rawText) {
    throw new Error('AI থেকে উত্তর পাওয়া যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন বা এজেন্টের সাথে কথা বলুন।');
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
