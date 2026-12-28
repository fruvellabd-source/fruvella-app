/**
 * Pure shared module for:
 * 1) Conditional Telegram-closed copy & detection
 * 2) Persistent 2-step Yes/No agent handoff state machine + 30s busy auto-reply
 * 3) Step-by-step new user guide (strictly from live admin settings)
 *
 * Zero Node/browser-only dependencies so both Client AI / UI and Express Server AI share identical rules.
 */

export const TELEGRAM_CLOSED_REPLY_BN =
  'আন্তরিকভাবে দুঃখিত, আমাদের টেলিগ্রাম চ্যানেলটি বর্তমানে বন্ধ রয়েছে। চ্যানেলটি আবার চালু হলে অ্যাপেই জানিয়ে দেওয়া হবে।';

export function normalizeTelegramUrl(raw: unknown): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';

  // Convert tg:resolve?domain=USERNAME or tg://resolve?domain=USERNAME into safe https://t.me/USERNAME
  const tgSchemeMatch = s.match(/^tg:(?:\/\/)?resolve\?(?:.*&)?domain=([A-Za-z0-9_]{3,64})/i);
  if (tgSchemeMatch?.[1]) {
    return `https://t.me/${tgSchemeMatch[1]}`;
  }
  if (/^tg:/i.test(s)) {
    return '';
  }

  // Convert @username handle to https://t.me/username
  if (/^@[A-Za-z0-9_]{3,64}$/.test(s)) {
    return `https://t.me/${s.slice(1)}`;
  }

  // Add https:// if protocol-less t.me / telegram.me / telegram.dog link
  const withProto = /^(?:t\.me|telegram\.me|telegram\.dog)\//i.test(s) ? `https://${s}` : s;

  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return '';
    }
    const host = parsed.hostname.toLowerCase();
    if (host === 't.me' || host === 'www.t.me' || host === 'telegram.me' || host === 'www.telegram.me' || host === 'telegram.dog') {
      const cleanPath = parsed.pathname.replace(/\/+$/, '');
      if (!cleanPath || cleanPath === '/') return '';
      return `https://t.me${cleanPath}${parsed.search || ''}`;
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

export function isTelegramFeatureEnabled(enabledRaw?: unknown, linkRaw?: unknown): boolean {
  const enabled = String(enabledRaw ?? '').trim().toLowerCase() === 'true';
  if (!enabled) return false;
  return Boolean(normalizeTelegramUrl(linkRaw));
}

export function resolveEffectiveTelegramUrl(settingsOrEnabled?: unknown, linkRaw?: unknown): string {
  if (
    linkRaw === undefined &&
    settingsOrEnabled &&
    typeof settingsOrEnabled === 'object' &&
    !Array.isArray(settingsOrEnabled)
  ) {
    const obj = settingsOrEnabled as Record<string, unknown>;
    const enabledVal = obj.telegram_enabled !== undefined ? obj.telegram_enabled : obj.telegramEnabled;
    const linkVal = obj.telegram_group_link !== undefined ? obj.telegram_group_link : obj.telegramGroupLink;
    return isTelegramFeatureEnabled(enabledVal, linkVal) ? normalizeTelegramUrl(linkVal) : '';
  }
  return isTelegramFeatureEnabled(settingsOrEnabled, linkRaw) ? normalizeTelegramUrl(linkRaw) : '';
}

export function stripTelegramFromTextWhenClosed(text: string, liveTelegramUrl?: string): string {
  const raw = String(text || '').trim();
  if (!raw) return '';
  const tg = normalizeTelegramUrl(liveTelegramUrl);
  if (tg) {
    return raw;
  }
  const out = raw
    .replace(/📢\s*টেলিগ্রাম\s*গ্রুপ\s*লিংক\s*:\s*\n?[^\n]*(?:\n|$)/gi, '\n')
    .replace(/(?:আমাদের\s*)?টেলিগ্রাম(?:ে|\s*(?:গ্রুপ|চ্যানেল)(?:ে|ের)?)\s*(?:লিংক|জয়েন|জয়েন|যুক্ত)[^.\n।]*(?:https?:\/\/(?:t\.me|telegram\.me|telegram\.dog)\/\S*|tg:(?:\/\/)?resolve\S*)[\s।.]*/gi, '')
    .replace(/https?:\/\/(?:t\.me|telegram\.me|telegram\.dog)\/[^\s)>\]"'`]+/gi, '')
    .replace(/tg:(?:\/\/)?resolve[^\s)>\]"'`]+/gi, '');
  const lines = out
    .split('\n')
    .map((line) => line.replace(/[ \t]{2,}/g, ' ').trimEnd())
    .filter((line) => {
      const t = line.trim();
      if (!t) return true;
      if (/^(?:[•\-*📢🔗👉📣]*\s*)?(?:আমাদের\s*)?(?:অফিশিয়াল\s*|অফিশিয়াল\s*|সরকারি\s*)?টেলিগ্রাম(?:\s*(?:গ্রুপ|চ্যানেল)(?:\s*(?:লিংক|লিঙ্ক))?|\s*(?:লিংক|লিঙ্ক)|\s*[:\-–—])\s*[:\-–—]?\s*$/i.test(t)) {
        return false;
      }
      if (/^(?:[•\-*📢🔗👉📣]*\s*)?telegram(?:\s*(?:group|channel)(?:\s*link)?|\s*link|\s*[:\-–—])\s*[:\-–—]?\s*$/i.test(t)) {
        return false;
      }
      return true;
    });
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function stripTelegramFromAnnouncement(text: string, liveTelegramUrl?: string): string {
  const raw = String(text || '').trim();
  if (!raw) return '';
  if (normalizeTelegramUrl(liveTelegramUrl)) {
    return raw;
  }
  const baseCleaned = stripTelegramFromTextWhenClosed(raw, '');
  const stripped = baseCleaned
    .replace(
      /(?:^|[\s।.,\n])[^.\n।]*?(?:টেলিগ্রাম|telegram)[^.\n।]*(?:জয়েন|জয়েন|যুক্ত|গ্রুপ|চ্যানেল|লিংক|লিঙ্ক|join|group|channel|link|@fruvellaofficers)[^.\n।]*[।.]?/gi,
      ' '
    )
    .replace(/(?:^|\s)@fruvellaofficers\b/gi, '');
  return stripped
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^[\s।.,\-–—]+(?=\S)/, '')
    .trim();
}

export interface GreetingParseResult {
  greetingType: 'salam' | 'hello' | null;
  greetingPrefix: string;
  isEnglish: boolean;
  remainder: string;
}

const SALAM_LEAD_RE =
  /^(?:আসসালামু\s*আলাইকুম(?:\s*ও(?:য়া|য়া)\s*রাহমাতুল্লাহি?(?:\s*ও(?:য়া|য়া)\s*বারাকাতুহ)?)?|আস্সালামু\s*আলাইকুম(?:\s*ও(?:য়া|য়া)\s*রাহমাতুল্লাহি?(?:\s*ও(?:য়া|য়া)\s*বারাকাতুহ)?)?|সালাম|as[-\s]?salamu?\s*alaikum(?:\s*wa\s*rahmatullahi?(?:\s*wa\s*barakatuh)?)?|assalamu?\s*alaikum(?:\s*wa\s*rahmatullahi?(?:\s*wa\s*barakatuh)?)?|salam(?:\s*alaikum)?|slm)(?:\s+(?:ভাইয়া|ভাইয়া|ভাই|আপু|স্যার|ম্যাম|বন্ধু|অ্যাডমিন|admin|friend|bro|brother|sister|sir|apu|vai|vaiya|bhai))?(?=$|[\s,।!?;:\-–—.]+)/i;

const HELLO_LEAD_RE =
  /^(?:হ্যালো|হেলো|হাই|hello+|hi+|hey+|hlw|yo)(?:\s+(?:ভাইয়া|ভাইয়া|ভাই|আপু|স্যার|ম্যাম|বন্ধু|অ্যাডমিন|admin|friend|bro|brother|sister|sir|apu|vai|vaiya|bhai))?(?=$|[\s,।!?;:\-–—.]+)/i;

export function extractGreetingPrefixAndRemainder(raw: string): GreetingParseResult {
  const clean = String(raw || '').trim();
  if (!clean) {
    return { greetingType: null, greetingPrefix: '', isEnglish: false, remainder: '' };
  }

  const salamMatch = clean.match(SALAM_LEAD_RE);
  if (salamMatch) {
    const rest = clean.slice(salamMatch[0].length).replace(/^[\s,।!?;:\-–—.]+/, '').trim();
    const isEnglish = !/[\u0980-\u09FF]/.test(clean) && /^[a-zA-Z]/.test(clean);
    return {
      greetingType: 'salam',
      greetingPrefix: 'ওয়ালাইকুমুস সালাম! ',
      isEnglish,
      remainder: rest,
    };
  }

  const helloMatch = clean.match(HELLO_LEAD_RE);
  if (helloMatch) {
    const matchedToken = helloMatch[0].trim();
    const afterToken = clean.slice(helloMatch[0].length);
    const hasDelim = /^[\s]*[,।!?;:\-–—]+/.test(afterToken) || afterToken.trim() === '';
    const hasHonorific = /(?:ভাইয়া|ভাইয়া|ভাই|আপু|স্যার|ম্যাম|বন্ধু|অ্যাডমিন|admin|friend|bro|brother|sister|sir|apu|vai|vaiya|bhai)$/i.test(matchedToken);
    const rest = afterToken.replace(/^[\s,।!?;:\-–—.]+/, '').trim();

    // Prevent false positive on Bengali compound phrases like "হাই রেট" or "হাই প্রাইস"
    const isBareBnHi = /^হাই$/i.test(matchedToken);
    const looksLikeHighRateBn = isBareBnHi && !hasDelim && !hasHonorific && /^(?:রেট|রিটার্ন|প্রাইস|দাম|বোনাস|আয়|আয়|ইনকাম|প্যাকেজ|অর্ডার)/i.test(rest);
    if (!looksLikeHighRateBn) {
      const isEnglish = !/[\u0980-\u09FF]/.test(clean);
      return {
        greetingType: 'hello',
        greetingPrefix: isEnglish ? 'Hello! ' : 'হ্যালো! ',
        isEnglish,
        remainder: rest,
      };
    }
  }

  return {
    greetingType: null,
    greetingPrefix: '',
    isEnglish: !/[\u0980-\u09FF]/.test(clean) && /[a-zA-Z]/.test(clean),
    remainder: clean,
  };
}

export function prependGreetingPrefixIfNeeded(replyText: string, prefix?: string): string {
  const cleanReply = String(replyText || '').trim();
  const cleanPrefix = String(prefix || '');
  if (!cleanPrefix || !cleanReply) return cleanReply;
  if (/^(?:ওয়ালাইকুমুস\s*সালাম|ওয়ালাইকুমুস\s*সালাম|আসসালামু\s*আলাইকুম|সালাম|হ্যালো|hello|hi\b|walaikum)/i.test(cleanReply)) {
    return cleanReply;
  }
  return `${cleanPrefix}${cleanReply}`;
}

export const TELEGRAM_CLOSED_MODAL_TITLE_BN = 'আন্তরিকভাবে দুঃখিত 🙏';
export const TELEGRAM_CLOSED_MODAL_BODY_BN =
  'আমাদের টেলিগ্রাম চ্যানেলটি বর্তমানে বন্ধ রয়েছে।\nচ্যানেলটি আবার চালু হলে এখানেই জানিয়ে দেওয়া হবে।\nকোনো প্রয়োজনে অ্যাপের গ্রাহক সেবায় যোগাযোগ করুন, আমরা সাহায্য করতে প্রস্তুত আছি।';
export const TELEGRAM_CLOSED_MODAL_BN = `${TELEGRAM_CLOSED_MODAL_TITLE_BN}\n${TELEGRAM_CLOSED_MODAL_BODY_BN}`;

export const AGENT_HANDOFF_QUESTION_BN =
  'আপনি কি আমাদের কাস্টমার প্রতিনিধির সাথে কথা বলতে চান? তাহলে নিচে হ্যাঁ বা না চাপ দিন।';

export const AGENT_HANDOFF_DECLINED_BN =
  'ঠিক আছে, আমি এখানেই আছি। বলুন, কোন তথ্যটা জানতে চান বা কোথায় সমস্যা হচ্ছে? আমি সাহায্য করার চেষ্টা করছি।';

export const AGENT_HANDOFF_ASK_DETAILS_BN =
  'অনুগ্রহ করে আপনার সমস্যাটি বিস্তারিত এখানে লিখুন। কী সমস্যা হয়েছে, কখন হয়েছে, টাকার অঙ্ক বা অর্ডারের তথ্য থাকলে সেটাও লিখুন। স্ক্রিনশট থাকলে পাঠাতে পারেন।\nমনে রাখবেন: OTP, পাসওয়ার্ড বা PIN কখনো কাউকে দেবেন না, আমাদের প্রতিনিধিও চাইবেন না।';

export const AGENT_HANDOFF_CONFIRM_COMPLETE_BN =
  'আপনার সব তথ্য কি এখানে দেওয়া হয়েছে? দেওয়া হয়ে থাকলে হ্যাঁ চাপ দিন, আরো কিছু যোগ করতে চাইলে না চাপ দিন।';

export const AGENT_HANDOFF_MORE_DETAILS_BN =
  'ঠিক আছে, বাকি তথ্যগুলো এখানে লিখে পাঠান। সব লেখা শেষ হলে আমি আবার জিজ্ঞেস করব।';

export const AGENT_HANDOFF_DONE_BN =
  'ধন্যবাদ। আপনার সমস্যাটি আমাদের কাস্টমার প্রতিনিধির কাছে পাঠানো হয়েছে। খুব শিগগিরই একজন এজেন্ট এখানেই আপনার সাথে যোগাযোগ করবেন। অনুগ্রহ করে অপেক্ষা করুন।';

export const AGENT_HANDOFF_ADDED_BN =
  'আপনার সমস্যাটি আমাদের কাস্টমার প্রতিনিধির কাছে পাঠানো হয়েছে, আপনার নতুন মেসেজটিও যোগ করা হয়েছে। অনুগ্রহ করে একটু অপেক্ষা করুন, প্রতিনিধি যুক্ত হলেই এখানে উত্তর দেবেন।';

export const AGENT_JOINED_NOTICE_BN =
  'আমাদের কাস্টমার প্রতিনিধি যুক্ত হয়েছেন, এখন থেকে তিনি আপনার সাথে কথা বলবেন।';

export const AGENT_RESOLVED_NOTICE_BN =
  'আপনার সমস্যাটির সমাধান হয়ে গেছে বলে জানানো হয়েছে। আর কোনো সাহায্য লাগলে এখানে লিখুন, আমি আছি। ধন্যবাদ।';

export const GUEST_LOGIN_REQUIRED_BN =
  'এই তথ্য দেখতে হলে আগে আপনার অ্যাকাউন্টে লগইন করুন। লগইন করতে সমস্যা হলে বলুন, সাহায্য করছি।';

export const AGENT_BUSY_AUTO_REPLY_BN =
  'আন্তরিকভাবে দুঃখিত, আমাদের প্রতিনিধিরা এই মুহূর্তে অন্য সদস্যদের সেবা দিচ্ছেন, তাই একটু সময় লাগছে। আপনার সমস্যাটি আমরা পেয়েছি এবং লাইনে রাখা হয়েছে। অনুগ্রহ করে এই চ্যাটেই অপেক্ষা করুন, প্রতিনিধি ফ্রি হলেই এখানে উত্তর দেবেন। একই সমস্যা বারবার পাঠানোর দরকার নেই।';

export const AGENT_WAIT_MS = 30_000;

export type AgentHandoffStage =
  | 'idle'
  | 'awaiting_confirm_connect'
  | 'awaiting_details'
  | 'awaiting_confirm_complete'
  | 'transferred';

export const HANDOFF_YES_PATTERN =
  /^(?:হ্যাঁ|হ্যা|হাঁ|জি|জী|জ্বি|হুম|হু|হ্যাঁ\s*চাই|হ্যাঁ\s*কথা\s*বলতে\s*চাই|হ্যাঁ\s*দেওয়া\s*হয়েছে|হ্যাঁ\s*হয়েছে|সব\s*দিয়েছি|হ্যাঁ\s*পাঠান|হ্যাঁ\s*দিন|রাজি|yes|yeah|yep|yup|ha|haa|han|ji|ok\s*yes)[\s!.,?।]*$/i;

export const HANDOFF_NO_PATTERN =
  /^(?:না|নাহ|না\s*ধন্যবাদ|না\s*এখন\s*না|দরকার\s*নেই|লাগবে\s*না|এখন\s*না|আরো\s*আছে|আরও\s*আছে|আরো\s*লিখব|বাকি\s*আছে|না\s*বাকি\s*আছে|no|nope|nah|no\s*thanks|not\s*now|not\s*yet)[\s!.,?।]*$/i;

export const TELEGRAM_QUESTION_PATTERN =
  /(?:টেলিগ্রাম|telegram|t\.me|tg\s*(?:link|group|channel)|টেলি\s*গ্রাম)/i;

export const NEW_USER_GUIDE_PATTERN =
  /(?:আমি\s*নতুন|নতুন\s*(?:ইউজার|সদস্য|মেম্বার|এসেছি|আসলাম|এখানে)|কীভাবে\s*শুরু|কিভাবে\s*শুরু|কেমনে\s*শুরু|শুরু\s*করতে\s*চাই|শুরু\s*করব|কীভাবে\s*কাজ\s*করে|কিভাবে\s*কাজ\s*করে|কীভাবে\s*আয়\s*করব|কীভাবে\s*আয়\s*করব|নিয়ম\s*কী|নিয়ম\s*কী|নিয়ম\s*বলুন|নিয়ম\s*বলুন|সব\s*নিয়ম|সব\s*নিয়ম|কী\s*করতে\s*হবে|কি\s*করতে\s*হবে|how\s*to\s*start|i\s*am\s*new|i'?m\s*new|new\s*user|beginner\s*guide|getting\s*started|how\s*it\s*works|how\s*does\s*it\s*work|kivabe\s*shuru|shuru\s*korbo|ami\s*notun|niyom\s*ki)/i;

export const LEGACY_HANDOFF_PROMPTS = [
  'আপনার সমস্যাটা কি এজেন্টের কাছে পাঠিয়ে দেব?',
  'কাস্টমার প্রতিনিধির কাছে পাঠিয়ে দেব?',
  'আপনার সমস্যাটা কি আমাদের কাস্টমার প্রতিনিধির কাছে পাঠিয়ে দেব?',
];

export function normalizeHandoffStage(raw?: unknown): AgentHandoffStage {
  const s = String(raw || '').trim();
  if (
    s === 'awaiting_confirm_connect' ||
    s === 'awaiting_details' ||
    s === 'awaiting_confirm_complete' ||
    s === 'transferred'
  ) {
    return s;
  }
  return 'idle';
}

export function isHandoffYes(text: string): boolean {
  return HANDOFF_YES_PATTERN.test(String(text || '').trim());
}

export function isHandoffNo(text: string): boolean {
  return HANDOFF_NO_PATTERN.test(String(text || '').trim());
}

export function isHandoffPromptMessage(content: string): boolean {
  const clean = String(content || '');
  return (
    clean.includes(AGENT_HANDOFF_QUESTION_BN) ||
    clean.includes(AGENT_HANDOFF_CONFIRM_COMPLETE_BN) ||
    LEGACY_HANDOFF_PROMPTS.some((p) => clean.includes(p))
  );
}

/**
 * Infers current handoff stage from ticket fields + recent message fallback (for older docs without agent_handoff_stage).
 */
export function resolveEffectiveHandoffStage(ticket: Record<string, any> | null | undefined, lastAiMessage?: string): AgentHandoffStage {
  const explicit = normalizeHandoffStage(ticket?.agent_handoff_stage);
  const status = String(ticket?.status || '').trim();
  if (status === 'agent_active' || status === 'resolved' || status === 'resolution_proposed') {
    return 'idle';
  }
  if (explicit === 'transferred' || (status === 'agent_requested' && Number(ticket?.agent_replied || 0) !== 1)) {
    return 'transferred';
  }
  if (explicit !== 'idle') {
    return explicit;
  }
  const aiText = String(lastAiMessage || '');
  if (aiText.includes(AGENT_HANDOFF_CONFIRM_COMPLETE_BN)) return 'awaiting_confirm_complete';
  if (aiText.includes(AGENT_HANDOFF_ASK_DETAILS_BN)) return 'awaiting_details';
  if (isHandoffPromptMessage(aiText)) return 'awaiting_confirm_connect';
  return 'idle';
}

export interface AdvanceHandoffInput {
  stage: AgentHandoffStage;
  userText: string;
  hasMedia?: boolean;
  existingDetails?: string;
  liveSupportEnabled?: boolean;
}

export interface AdvanceHandoffResult {
  handled: boolean;
  nextStage: AgentHandoffStage;
  replyBn: string;
  nextDetails: string;
  actionType: 'confirm_agent_handoff' | null;
  topicKey: string;
  shouldTransfer: boolean;
  keepAiPaused?: boolean;
}

/**
 * Handles all state transitions once the user is inside the persistent 2-step Yes/No handoff flow
 * (or after transfer while waiting for a live agent).
 */
export function advanceAgentHandoffFlow(input: AdvanceHandoffInput): AdvanceHandoffResult {
  const raw = String(input.userText || '').trim();
  const hasMedia = Boolean(input.hasMedia);
  const existingDetails = String(input.existingDetails || '').trim();
  const yes = isHandoffYes(raw);
  const no = isHandoffNo(raw);

  if (input.stage === 'awaiting_confirm_connect') {
    if (no) {
      return {
        handled: true,
        nextStage: 'idle',
        replyBn: AGENT_HANDOFF_DECLINED_BN,
        nextDetails: '',
        actionType: null,
        topicKey: 'decline_handoff',
        shouldTransfer: false,
      };
    }
    if (yes) {
      if (input.liveSupportEnabled === false) {
        return {
          handled: true,
          nextStage: 'idle',
          replyBn: 'বর্তমানে লাইভ এজেন্ট সহায়তা সাময়িকভাবে বন্ধ রয়েছে। অনুগ্রহ করে পরে আবার চেষ্টা করুন।',
          nextDetails: '',
          actionType: null,
          topicKey: 'live_support_disabled',
          shouldTransfer: false,
        };
      }
      return {
        handled: true,
        nextStage: 'awaiting_details',
        replyBn: AGENT_HANDOFF_ASK_DETAILS_BN,
        nextDetails: '',
        actionType: null,
        topicKey: 'agent_handoff_ask_details',
        shouldTransfer: false,
      };
    }
    // User typed a completely different question instead of Yes/No -> exit handoff prompt cleanly & answer normally
    return {
      handled: false,
      nextStage: 'idle',
      replyBn: '',
      nextDetails: '',
      actionType: null,
      topicKey: '',
      shouldTransfer: false,
    };
  }

  if (input.stage === 'awaiting_details') {
    if (!raw && !hasMedia) {
      return {
        handled: true,
        nextStage: 'awaiting_details',
        replyBn: AGENT_HANDOFF_ASK_DETAILS_BN,
        nextDetails: existingDetails,
        actionType: null,
        topicKey: 'agent_handoff_ask_details',
        shouldTransfer: false,
      };
    }
    const piece = raw || '[স্ক্রিনশট/মিডিয়া সংযুক্ত]';
    const nextDetails = existingDetails ? `${existingDetails}\n${piece}` : piece;
    return {
      handled: true,
      nextStage: 'awaiting_confirm_complete',
      replyBn: AGENT_HANDOFF_CONFIRM_COMPLETE_BN,
      nextDetails: nextDetails.slice(-2000),
      actionType: 'confirm_agent_handoff',
      topicKey: 'agent_handoff_confirm_complete',
      shouldTransfer: false,
    };
  }

  if (input.stage === 'awaiting_confirm_complete') {
    if (no) {
      return {
        handled: true,
        nextStage: 'awaiting_details',
        replyBn: AGENT_HANDOFF_MORE_DETAILS_BN,
        nextDetails: existingDetails,
        actionType: null,
        topicKey: 'agent_handoff_more_details',
        shouldTransfer: false,
      };
    }
    if (yes) {
      if (input.liveSupportEnabled === false) {
        return {
          handled: true,
          nextStage: 'idle',
          replyBn: 'বর্তমানে লাইভ এজেন্ট সহায়তা সাময়িকভাবে বন্ধ রয়েছে। অনুগ্রহ করে পরে আবার চেষ্টা করুন।',
          nextDetails: '',
          actionType: null,
          topicKey: 'live_support_disabled',
          shouldTransfer: false,
        };
      }
      return {
        handled: true,
        nextStage: 'transferred',
        replyBn: AGENT_HANDOFF_DONE_BN,
        nextDetails: existingDetails,
        actionType: null,
        topicKey: 'agent_handoff_transferred',
        shouldTransfer: true,
        keepAiPaused: true,
      };
    }
    // User typed additional info directly instead of clicking Yes/No -> append it & re-ask confirmation!
    const piece = raw || '[স্ক্রিনশট/মিডিয়া সংযুক্ত]';
    const nextDetails = existingDetails ? `${existingDetails}\n${piece}` : piece;
    return {
      handled: true,
      nextStage: 'awaiting_confirm_complete',
      replyBn: AGENT_HANDOFF_CONFIRM_COMPLETE_BN,
      nextDetails: nextDetails.slice(-2000),
      actionType: 'confirm_agent_handoff',
      topicKey: 'agent_handoff_confirm_complete',
      shouldTransfer: false,
    };
  }

  if (input.stage === 'transferred') {
    const piece = raw || (hasMedia ? '[স্ক্রিনশট/মিডিয়া সংযুক্ত]' : '');
    const nextDetails = piece
      ? existingDetails
        ? `${existingDetails}\n${piece}`
        : piece
      : existingDetails;
    return {
      handled: true,
      nextStage: 'transferred',
      replyBn: AGENT_HANDOFF_ADDED_BN,
      nextDetails: nextDetails.slice(-2000),
      actionType: null,
      topicKey: 'agent_handoff_added_info',
      shouldTransfer: false,
      keepAiPaused: true,
    };
  }

  return {
    handled: false,
    nextStage: 'idle',
    replyBn: '',
    nextDetails: '',
    actionType: null,
    topicKey: '',
    shouldTransfer: false,
  };
}

export interface NewUserGuideContext {
  registrationEnabled?: boolean;
  loginBonusEnabled?: boolean;
  loginBonusAmount?: string | number | null;
  minTopupAmount?: string | number | null;
  minWithdrawAmount?: string | number | null;
  withdrawFeePercent?: string | number | null;
  withdrawTimeLabel?: string | null;
  firstWindowHours?: string | number | null;
  secondWindowHours?: string | number | null;
  productsSummary?: string | null;
}

function toCleanMoneyNumber(raw?: string | number | null): number | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw)
    .trim()
    .replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)))
    .replace(/[৳,\s]/g, '');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function formatTk(n: number): string {
  return n.toLocaleString('en-US');
}

function extractCheapestActiveProduct(productsSummary?: string | null): {
  name: string;
  price: number;
  daily?: number | null;
  days?: number | null;
} | null {
  const clean = String(productsSummary || '').trim();
  if (!clean) return null;
  const entries = (clean.includes(';') ? clean.split(/\s*;\s*/) : clean.split(/\n+/))
    .map((l) => l.trim())
    .filter(Boolean);
  let best: { name: string; price: number; daily?: number | null; days?: number | null } | null = null;
  for (const line of entries) {
    const priceMatch = line.match(/দাম\s*:\s*৳?\s*([0-9০-৯,.]+)/);
    if (!priceMatch) continue;
    const price = toCleanMoneyNumber(priceMatch[1]);
    if (!price) continue;
    const nameRaw = line.split(/[(:]/)[0].trim().replace(/^[•\-*\s]+/, '');
    const dailyMatch = line.match(/(?:দৈনিক(?:\s*(?:লাভ|আয়|আয়|টাকা))?|প্রতিদিন)\s*:\s*৳?\s*([0-9০-৯,.]+)/);
    const daysMatch = line.match(/(?:মেয়াদ|মেয়াদ)\s*:\s*([0-9০-৯,.]+)\s*দিন/);
    const daily = dailyMatch ? toCleanMoneyNumber(dailyMatch[1]) : null;
    const days = daysMatch ? toCleanMoneyNumber(daysMatch[1]) : null;
    if (!best || price < best.price) {
      best = { name: nameRaw || 'পণ্য', price, daily, days };
    }
  }
  return best;
}

/**
 * Step-by-step Bengali onboarding guide strictly built from live admin settings (zero invented numbers, no agent prompt).
 */
export function buildNewUserGuideBn(ctx: NewUserGuideContext): string {
  const steps: string[] = [];

  // 1. Account registration
  if (ctx.registrationEnabled === false) {
    steps.push('অ্যাকাউন্ট খোলা: বর্তমানে নতুন নিবন্ধন সাময়িকভাবে বন্ধ আছে। চালু হলে নিবন্ধন করে লগইন করবেন।');
  } else {
    steps.push('অ্যাকাউন্ট খোলা: অ্যাপে আপনার মোবাইল নম্বর ও তথ্য দিয়ে নিবন্ধন করে লগইন করুন।');
  }

  // 2. Login bonus (only if live enabled & > 0)
  const loginBonusNum = toCleanMoneyNumber(ctx.loginBonusAmount);
  if (ctx.loginBonusEnabled !== false && loginBonusNum) {
    steps.push(`লগইন বোনাস: শর্ত অনুযায়ী ৳${formatTk(loginBonusNum)} লগইন বোনাস পেতে পারেন।`);
  }

  // 3. Top-up
  const minTopupNum = toCleanMoneyNumber(ctx.minTopupAmount);
  if (minTopupNum) {
    steps.push(`টপ-আপ / রিচার্জ: "রিচার্জ" পেজে গিয়ে বিকাশ বা নগদের মাধ্যমে সর্বনিম্ন ৳${formatTk(minTopupNum)} জমা দিন। অনুমোদনের পর ব্যালেন্সে যোগ হবে।`);
  } else {
    steps.push('টপ-আপ / রিচার্জ: "রিচার্জ" পেজে গিয়ে বিকাশ বা নগদের মাধ্যমে পেজে দেখানো সর্বনিম্ন সীমা অনুযায়ী টাকা জমা দিন।');
  }

  // 4. Product order + cheapest live example + windows
  const cheapest = extractCheapestActiveProduct(ctx.productsSummary);
  const w1 = toCleanMoneyNumber(ctx.firstWindowHours);
  const w2 = toCleanMoneyNumber(ctx.secondWindowHours);
  const windowText =
    w1 && w2
      ? `প্রথম ${formatTk(w1)} ঘণ্টা ও পরবর্তী ${formatTk(w2)} ঘণ্টার নিয়ম অনুযায়ী`
      : w1
      ? `প্রতি ${formatTk(w1)} ঘণ্টা পর পর`
      : 'নির্ধারিত সময় পর পর';
  if (cheapest) {
    const details = [
      `দাম ৳${formatTk(cheapest.price)}`,
      cheapest.daily ? `দৈনিক আয় ৳${formatTk(cheapest.daily)}` : '',
      cheapest.days ? `মেয়াদ ${formatTk(cheapest.days)} দিন` : '',
    ]
      .filter(Boolean)
      .join(', ');
    steps.push(`পণ্য অর্ডার: হোম পেজ থেকে পছন্দের পণ্য কিনুন (যেমন: ${cheapest.name} — ${details})।`);
  } else {
    steps.push('পণ্য অর্ডার: হোম পেজ থেকে আপনার বাজেট অনুযায়ী সক্রিয় পণ্য বেছে অর্ডার করুন।');
  }

  // 5. Daily income
  if (cheapest?.daily) {
    steps.push(`প্রতিদিনের আয়: ${windowText} "আমার পণ্য" পেজে গিয়ে লভ্যাংশ সংগ্রহ করুন (${cheapest.name}-এ দৈনিক ৳${formatTk(cheapest.daily)})।`);
  } else {
    steps.push(`প্রতিদিনের আয়: ${windowText} "আমার পণ্য" পেজে গিয়ে নির্ধারিত লভ্যাংশ সংগ্রহ করুন।`);
  }

  // 6. Withdraw
  const minWithdrawNum = toCleanMoneyNumber(ctx.minWithdrawAmount);
  const feeRaw = String(ctx.withdrawFeePercent ?? '').trim();
  const timeRaw = String(ctx.withdrawTimeLabel ?? '').trim();
  const withdrawParts: string[] = [];
  if (minWithdrawNum) withdrawParts.push(`সর্বনিম্ন ৳${formatTk(minWithdrawNum)}`);
  if (feeRaw) withdrawParts.push(`ফি ${feeRaw}%`);
  if (timeRaw) withdrawParts.push(`সময় ${timeRaw}`);
  const withdrawExtra = withdrawParts.length > 0 ? ` (${withdrawParts.join(', ')})` : '';
  steps.push(`উইথড্র: আপনার ব্যালেন্সে পর্যাপ্ত টাকা হলে বিকাশ বা নগদে উত্তোলন করুন${withdrawExtra}।`);

  const bnDigits = ['১', '২', '৩', '৪', '৫', '৬', '৭'];
  const numbered = steps.map((s, i) => `${bnDigits[i] || String(i + 1)}. ${s}`).join('\n');
  return `FRUVELLA-তে স্বাগতম! ধাপে ধাপে শুরু করার নিয়ম:\n\n${numbered}`;
}
