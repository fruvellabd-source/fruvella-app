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
  'অ্যাডমিনের কাছে পাঠানোর আগে অনুগ্রহ করে এই তথ্যগুলো সংক্ষেপে লিখুন:\n• কী সমস্যা হয়েছে\n• টাকার পরিমাণ (যদি থাকে)\n• TrxID / ট্রানজেকশন আইডি (যদি থাকে)\n• কোন অর্ডার বা উইথড্র নম্বর (যদি থাকে)\n• প্রয়োজন হলে স্ক্রিনশট দিন\n\nসতর্কতা: কখনোই পাসওয়ার্ড, OTP বা PIN দেবেন না — AI বা আমাদের প্রতিনিধি কখনোই এগুলো চাইবেন না।';

export const AGENT_HANDOFF_SECRET_WARNING_BN =
  'নিরাপত্তার জন্য আপনার পাসওয়ার্ড, OTP বা PIN আমি সংরক্ষণ করিনি এবং অ্যাডমিনের কাছেও পাঠাইনি। দয়া করে কখনো পাসওয়ার্ড, OTP বা PIN শেয়ার করবেন না।\n\nশুধু নিরাপদ তথ্যগুলো লিখুন: কী সমস্যা হয়েছে, টাকার পরিমাণ, TrxID, অর্ডার/উইথড্র নম্বর, বা প্রয়োজন হলে স্ক্রিনশট।';

export const AGENT_HANDOFF_CONFIRM_COMPLETE_BN =
  'আপনার সব তথ্য কি দেওয়া হয়েছে? দেওয়া হয়ে থাকলে হ্যাঁ চাপ দিন (আমি সব গুছিয়ে অ্যাডমিনের কাছে পাঠিয়ে দেব), আরো কিছু যোগ করতে চাইলে না চাপ দিন।';

export const AGENT_HANDOFF_MORE_DETAILS_BN =
  'ঠিক আছে, বাকি তথ্যগুলো এখানে লিখে পাঠান (কী সমস্যা, টাকার পরিমাণ, TrxID, অর্ডার/উইথড্র নম্বর বা স্ক্রিনশট)। এই ধাপটি বন্ধ করতে চাইলে "বাতিল" লিখুন।';

export const AGENT_HANDOFF_CANCELLED_BN =
  'ঠিক আছে, টিকিটের ধাপটি বাতিল করা হয়েছে। এখন সাধারণ চ্যাটে যেকোনো প্রশ্ন করতে পারেন।';

export const AGENT_HANDOFF_DONE_BN =
  'ধন্যবাদ। আপনার সমস্যাটি আমাদের কাস্টমার প্রতিনিধির কাছে পাঠানো হয়েছে। খুব শিগগিরই একজন এজেন্ট এখানেই আপনার সাথে যোগাযোগ করবেন। অনুগ্রহ করে অপেক্ষা করুন।';

export function buildHandoffDoneMessage(ticketNumber?: string | null): string {
  const num = String(ticketNumber || '').trim();
  if (!num) return AGENT_HANDOFF_DONE_BN;
  return `ধন্যবাদ। আপনার টিকিট তৈরি হয়েছে (টিকিট নম্বর: ${num})। সমস্যাটি আমাদের কাস্টমার প্রতিনিধির কাছে পাঠানো হয়েছে। খুব শিগগিরই একজন এজেন্ট এখানেই আপনার সাথে যোগাযোগ করবেন। অনুগ্রহ করে অপেক্ষা করুন।`;
}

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

export const HANDOFF_CANCEL_PATTERN =
  /^(?:বাতিল|বাতিল\s*করুন|বাতিল\s*করো|বাদ\s*দিন|বাদ\s*দাও|বন্ধ\s*করুন|বন্ধ\s*করো|থাক|থাক\s*লাগবে\s*না|লাগবে\s*না|দরকার\s*নেই|দরকার\s*নাই|চাই\s*না|কথা\s*বলতে\s*চাই\s*না|এজেন্ট\s*লাগবে\s*না|টিকিট\s*বাতিল|cancel|stop|exit|abort|quit|never\s*mind|nevermind|forget\s*it|no\s*need)[\s!.,?।]*$/i;

const COMPLAINT_OR_PROBLEM_PATTERN =
  /(?:টাকা\s*(?:কেটেছে|কেটে\s*নিয়েছে|কেটে\s*নিয়েছে|কাটা|আসেনি|আসে\s*নাই|পাইনি|পাই\s*নাই|ঢোকেনি|ঢোকে\s*নাই|যায়নি|যায়নি|যায়\s*নাই|আটকে)|আসেনি|আসে\s*নাই|পাইনি|পাই\s*নাই|হচ্ছে\s*না|হয়\s*না|হয়\s*না|হয়নি|হয়নি|হয়\s*নাই|হয়\s*নাই|কাজ\s*করছে\s*না|খুলছে\s*না|ঢুকছে\s*না|ব্যর্থ|ফেইল|failed|error|এরর|সমস্যা|অভিযোগ|ভুল\s*(?:হয়েছে|হয়েছে|করেছি)|দেরি|পেন্ডিং|pending|রিজেক্ট|reject|ব্লক|block|লক|lock|স্ক্যাম|প্রতারণা|ফেরত|trx|ট্রানজেকশন|অর্ডার\s*নম্বর|টাকা\s*কম|কম\s*পেয়েছি|কম\s*পেয়েছি|বেশি\s*কেটে|missing|not\s*received|not\s*working|didn'?t\s*(?:get|receive|work))/i;

const GENERAL_INFO_QUESTION_PATTERN =
  /(?:কীভাবে|কিভাবে|কেমনে|নিয়ম|নিয়ম|কী\s*করে|কি\s*করে|কত\s*(?:টাকা|দিন|ঘণ্টা|সময়|সময়|পারসেন্ট|%|ফি)|সর্বনিম্ন|সর্বোচ্চ|কয়টা|কয়টা|কখন\s*(?:খোলে|বন্ধ|পাওয়া|পাওয়া)|বিকাশে?\s*পেমেন্ট|নগদে?\s*পেমেন্ট|পেমেন্ট\s*কীভাবে|সদস্য\s*(?:হব|হবো|হওয়া|হওয়ার|হতে)|মেম্বার\s*(?:হব|হবো|হতে)|অ্যাকাউন্ট\s*খুল|একাউন্ট\s*খুল|how\s+(?:to|do\s+i|can\s+i)|what\s+is|rules?|minimum|maximum)/i;

export const RECHARGE_BALANCE_COMPLAINT_PATTERN =
  /(?:(?:রিচার্জ|রিচারজ|টপ[\s-]*আপ|টপআপ|ডিপোজিট|বিকাশ|নগদ|bkash|nagad|recharge|top[\s-]*up|deposit|payment|পেমেন্ট).{0,55}(?:কেটে(?:ছে|\s*নিয়েছে|\s*নিয়েছে|\s*গেছে|\s*ফেলেছে)|কাটা\s*(?:হয়েছে|হয়েছে|গেছে)|ব্যালেন্সে?\s*(?:আসে\s*(?:নি|নাই)|যোগ\s*(?:হয়\s*(?:নি|নাই)|হয়\s*(?:নি|নাই))|ঢোকে\s*(?:নি|নাই)|যায়\s*(?:নি|নাই)|যায়\s*(?:নি|নাই))|পাই\s*(?:নি|নাই)|আসে\s*(?:নি|নাই)|যোগ\s*(?:হয়\s*(?:নি|নাই)|হয়\s*(?:নি|নাই))|not\s+(?:added|received|credited|updated)|deducted|cut\s+but|missing|didn'?t\s+(?:get|receive|arrive))|(?:টাকা\s*কেটে(?:ছে|\s*নিয়েছে|\s*নিয়েছে)|কাটা\s*গেছে|balance\s*(?:not\s*updated|missing)).{0,40}(?:রিচার্জ|টপআপ|ব্যালেন্স|recharge|balance|আসে\s*(?:নি|নাই)|যোগ\s*(?:হয়\s*(?:নি|নাই)|হয়\s*(?:নি|নাই)))?)/i;

export const TRANSFERRED_TICKET_STATUSES = [
  'agent_requested',
  'agent_active',
  'resolution_proposed',
] as const;

export function isSupportTicketTransferred(ticket: Record<string, any> | null | undefined): boolean {
  if (!ticket || typeof ticket !== 'object') return false;
  const status = String(ticket.status || '').trim();
  const stage = String(ticket.agent_handoff_stage || '').trim();
  return (
    status === 'agent_requested' ||
    status === 'agent_active' ||
    status === 'resolution_proposed' ||
    stage === 'transferred'
  );
}

const MONEY_PAYMENT_ISSUE_PATTERN =
  /(?:(?:রিচার্জ|রিচারজ|টপ[\s-]*আপ|টপআপ|ডিপোজিট|উইথড্র|উত্তোলন|পেমেন্ট|বিকাশ|নগদ|রকেট|bkash|nagad|rocket|recharge|top[\s-]*up|deposit|withdraw|payment|trx|ট্রানজেকশন).{0,60}(?:সমস্যা|হয়\s*(?:নি|নাই)|হয়\s*(?:নি|নাই)|আসে\s*(?:নি|নাই)|পাই\s*(?:নি|নাই)|যায়\s*(?:নি|নাই)|যায়\s*(?:নি|নাই)|ঢোকে\s*(?:নি|নাই)|কেটে|কাটা|আটকে|পেন্ডিং|pending|ব্যর্থ|ফেইল|fail|reject|রিজেক্ট|বাতিল|ভুল|কম\s*পেয়ে|কম\s*পেয়ে|বেশি\s*কেটে|ফেরত|refund|দেরি|delay|not\s+(?:received|added|credited|arrived|coming)|stuck|deducted|missing|wrong))|(?:টাকা\s*(?:কেটে(?:ছে|\s*নিয়েছে|\s*নিয়েছে)|কাটা\s*(?:হয়েছে|গেছে)|পেন্ডিং|আটকে|কম\s*পেয়েছি|বেশি\s*কেটে|ফেরত\s*আসেনি))/i;

export function isMoneyPaymentIssueRequiringTransfer(text: string): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  if (isGeneralQuestionWithoutComplaint(clean, false)) return false;
  return RECHARGE_BALANCE_COMPLAINT_PATTERN.test(clean) || MONEY_PAYMENT_ISSUE_PATTERN.test(clean);
}

const SECRET_VALUE_PATTERN =
  /(?:(?:পাসওয়ার্ড|পাসওয়ার্ড|password|pass|pwd|otp|ওটিপি|pin|পিন|কোড|code)\s*(?:হলো|হল|হচ্ছে|is|=|:|-)?\s*[^\s,;।]{3,32})/i;

export function detectContainsSecretInput(text: string): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  // Ignore negated safety mentions like "পাসওয়ার্ড দেব না"
  if (/(?:পাসওয়ার্ড|পাসওয়ার্ড|password|otp|ওটিপি|pin|পিন)\s*(?:দেব\s*না|দিব\s*না|চাই\s*না|নেই|নাই|বলব\s*না|don'?t)/i.test(clean)) {
    return false;
  }
  return SECRET_VALUE_PATTERN.test(clean);
}

export function stripSecretsForSupportSummary(text: string): string {
  return String(text || '')
    .replace(
      /(?:(পাসওয়ার্ড|পাসওয়ার্ড|password|pass|pwd|otp|ওটিপি|pin|পিন)\s*(?:হলো|হল|হচ্ছে|is|=|:|-)?\s*)[^\s,;।]{3,32}/gi,
      '$1: [নিরাপত্তার জন্য বাদ দেওয়া হয়েছে]'
    )
    .replace(/\b(?:otp|ওটিপি|pin|পিন)\b[\s:=-]*\d{4,8}\b/gi, '[নিরাপত্তার জন্য বাদ দেওয়া হয়েছে]')
    .trim();
}

export interface StructuredTransferInfo {
  issue: string;
  amount: string;
  trxId: string;
  orderOrWithdrawRef: string;
  hasScreenshot: boolean;
  summaryText: string;
}

export function extractStructuredTransferInfo(
  rawDetails: string,
  options?: { hasMedia?: boolean }
): StructuredTransferInfo {
  const safeText = stripSecretsForSupportSummary(String(rawDetails || '').trim());
  const normalizedDigits = safeText.replace(/[০-৯]/g, (d) => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
  const hasScreenshot =
    Boolean(options?.hasMedia) || /\[স্ক্রিনশট\/মিডিয়া সংযুক্ত\]|স্ক্রিনশট|screenshot/i.test(safeText);

  // Extract TrxID
  let trxId = '';
  const trxLabelMatch = normalizedDigits.match(
    /(?:trx\s*id|trxid|tx\s*id|transaction\s*id|ট্রানজেকশন\s*(?:আইডি|নম্বর|id)|ট্রানজাকশন\s*(?:আইডি|নম্বর|id))\s*[:=\-#]?\s*([A-Za-z0-9]{6,20})/i
  );
  if (trxLabelMatch?.[1]) {
    trxId = trxLabelMatch[1].toUpperCase();
  } else {
    const trxCodeMatch = normalizedDigits.match(/\b((?=.*[A-Z])(?=.*\d)[A-Z0-9]{8,14})\b/);
    if (trxCodeMatch?.[1] && !/^(?:ORD|WD|SUP|FRV|TOP|TX)\d/i.test(trxCodeMatch[1])) {
      trxId = trxCodeMatch[1];
    }
  }

  // Extract Order / Withdraw / Request ref
  let orderOrWithdrawRef = '';
  const refMatch = normalizedDigits.match(
    /\b((?:ORD|WD|TOP|SUP|REQ)[-_]?[A-Z0-9]{4,18})\b/i
  );
  if (refMatch?.[1]) {
    orderOrWithdrawRef = refMatch[1].toUpperCase();
  } else {
    const labelRef = normalizedDigits.match(
      /(?:অর্ডার(?:\s*(?:নম্বর|আইডি|no|id))?|উইথড্র(?:\s*(?:নম্বর|আইডি|no|id))?|উত্তোলন(?:\s*(?:নম্বর|আইডি))?|order\s*(?:id|no|#)|withdraw(?:al)?\s*(?:id|no|#))\s*[:=\-#]?\s*([A-Za-z0-9_-]{3,20})/i
    );
    if (labelRef?.[1]) {
      orderOrWithdrawRef = labelRef[1];
    }
  }

  // Extract amount
  let amount = '';
  const tkMatch =
    normalizedDigits.match(/(?:৳|tk\.?|taka|bdt)\s*([0-9]+(?:[.,][0-9]{1,2})?)/i) ||
    normalizedDigits.match(/([0-9]+(?:[.,][0-9]{1,2})?)\s*(?:টাকা|৳|tk\.?|taka|bdt)/i);
  if (tkMatch?.[1]) {
    const amtNum = Number(tkMatch[1].replace(/,/g, ''));
    if (Number.isFinite(amtNum) && amtNum > 0) {
      amount = `৳${amtNum.toLocaleString('en-US')}`;
    }
  }

  const issueLines = safeText
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l && l !== '[স্ক্রিনশট/মিডিয়া সংযুক্ত]');
  const issue = issueLines.join(' | ').slice(0, 500) || (hasScreenshot ? 'স্ক্রিনশট সংযুক্ত করা হয়েছে' : 'বিস্তারিত উল্লেখ করা হয়নি');

  const lines = [
    `• সমস্যা: ${issue}`,
    `• টাকার পরিমাণ: ${amount || 'উল্লেখ করা হয়নি'}`,
    `• TrxID: ${trxId || 'উল্লেখ করা হয়নি'}`,
    `• অর্ডার/উইথড্র: ${orderOrWithdrawRef || 'উল্লেখ করা হয়নি'}`,
    `• স্ক্রিনশট: ${hasScreenshot ? 'সংযুক্ত আছে' : 'দেওয়া হয়নি'}`,
  ];

  return {
    issue,
    amount,
    trxId,
    orderOrWithdrawRef,
    hasScreenshot,
    summaryText: lines.join('\n'),
  };
}

export function buildStructuredTransferSummaryBn(
  rawDetails: string,
  options?: { hasMedia?: boolean }
): string {
  return extractStructuredTransferInfo(rawDetails, options).summaryText;
}

export function isRechargeBalanceComplaint(text: string): boolean {
  const clean = String(text || '').trim();
  if (!clean) return false;
  return RECHARGE_BALANCE_COMPLAINT_PATTERN.test(clean);
}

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

export function isHandoffCancel(text: string): boolean {
  return HANDOFF_CANCEL_PATTERN.test(String(text || '').trim());
}

export function isGeneralQuestionWithoutComplaint(text: string, hasMedia = false): boolean {
  if (hasMedia) return false;
  const clean = String(text || '').trim();
  if (!clean) return false;
  if (COMPLAINT_OR_PROBLEM_PATTERN.test(clean)) return false;
  return GENERAL_INFO_QUESTION_PATTERN.test(clean);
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
  ticketNumber?: string | null;
  isGuest?: boolean;
}

export interface AdvanceHandoffResult {
  handled: boolean;
  nextStage: AgentHandoffStage;
  replyBn: string;
  nextDetails: string;
  transferSummary?: string;
  actionType: 'confirm_agent_handoff' | null;
  topicKey: string;
  shouldTransfer: boolean;
  shouldIncrementAgentUnread?: boolean;
  secretDetected?: boolean;
  keepAiPaused?: boolean;
}

/**
 * Handles all state transitions once the user is inside the persistent intake -> summary -> transfer flow
 * (or after transfer while waiting for / talking with a live admin/agent).
 */
export function advanceAgentHandoffFlow(input: AdvanceHandoffInput): AdvanceHandoffResult {
  const raw = String(input.userText || '').trim();
  const hasMedia = Boolean(input.hasMedia);
  const existingDetails = stripSecretsForSupportSummary(String(input.existingDetails || '').trim());
  const yes = isHandoffYes(raw);
  const no = isHandoffNo(raw);
  const cancel = isHandoffCancel(raw);
  const containsSecret = detectContainsSecretInput(raw);
  const safeRaw = containsSecret ? stripSecretsForSupportSummary(raw) : raw;

  // Direct intake route for money/payment/recharge complaints (collect details first, never transfer blind!)
  if (
    input.stage === 'idle' &&
    !input.isGuest &&
    (isRechargeBalanceComplaint(raw) || isMoneyPaymentIssueRequiringTransfer(raw))
  ) {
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
    const seedDetails = safeRaw ? safeRaw.slice(-1500) : '';
    return {
      handled: true,
      nextStage: 'awaiting_details',
      replyBn: containsSecret
        ? AGENT_HANDOFF_SECRET_WARNING_BN
        : `আপনার পেমেন্ট/টাকার সমস্যাটি বুঝতে পেরেছি। অ্যাডমিনের কাছে পাঠানোর আগে নিচের তথ্যগুলো দিন:\n\n${AGENT_HANDOFF_ASK_DETAILS_BN}`,
      nextDetails: seedDetails,
      actionType: null,
      topicKey: 'agent_handoff_ask_details',
      shouldTransfer: false,
      secretDetected: containsSecret,
    };
  }

  if (input.stage === 'awaiting_confirm_connect') {
    if (cancel) {
      return {
        handled: true,
        nextStage: 'idle',
        replyBn: AGENT_HANDOFF_CANCELLED_BN,
        nextDetails: '',
        actionType: null,
        topicKey: 'cancel_handoff',
        shouldTransfer: false,
      };
    }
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
    if (cancel) {
      return {
        handled: true,
        nextStage: 'idle',
        replyBn: AGENT_HANDOFF_CANCELLED_BN,
        nextDetails: '',
        actionType: null,
        topicKey: 'cancel_handoff',
        shouldTransfer: false,
      };
    }
    if (containsSecret) {
      return {
        handled: true,
        nextStage: 'awaiting_details',
        replyBn: AGENT_HANDOFF_SECRET_WARNING_BN,
        nextDetails: existingDetails,
        actionType: null,
        topicKey: 'agent_handoff_secret_blocked',
        shouldTransfer: false,
        secretDetected: true,
      };
    }
    if (!safeRaw && !hasMedia) {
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
    const piece = hasMedia && safeRaw ? `${safeRaw}\n[স্ক্রিনশট/মিডিয়া সংযুক্ত]` : safeRaw || '[স্ক্রিনশট/মিডিয়া সংযুক্ত]';
    const nextDetails = (existingDetails ? `${existingDetails}\n${piece}` : piece).slice(-2000);
    const info = extractStructuredTransferInfo(nextDetails, { hasMedia });
    const saysNoMoreInfo = /(?:নেই|নাই|জানি\s*না|এটুকুই|আর\s*কিছু\s*নেই|পাঠিয়ে\s*দিন|পাঠিয়ে\s*দিন|send|transfer|no\s*more)/i.test(safeRaw);
    const isMoneyIssue = isMoneyPaymentIssueRequiringTransfer(nextDetails);

    // Ask once for missing key fields before transferring (never trap the user in an endless loop)
    if (
      !saysNoMoreInfo &&
      !existingDetails &&
      ((isMoneyIssue && !info.amount && !info.trxId && !info.hasScreenshot) ||
        (!hasMedia && safeRaw.length < 10 && !info.amount && !info.trxId && !info.orderOrWithdrawRef))
    ) {
      const missing: string[] = [];
      if (!info.amount) missing.push('টাকার পরিমাণ');
      if (!info.trxId) missing.push('TrxID');
      if (!info.orderOrWithdrawRef) missing.push('কোন অর্ডার বা উইথড্র নম্বর');
      if (!info.hasScreenshot) missing.push('প্রয়োজনে স্ক্রিনশট');
      return {
        handled: true,
        nextStage: 'awaiting_confirm_complete',
        replyBn: `ধন্যবাদ! দ্রুত সমাধানের জন্য সম্ভব হলে আরও এই তথ্যগুলো দিন: ${missing.join(', ')}।\n\n(কখনো পাসওয়ার্ড, OTP বা PIN দেবেন না।)\n\n${AGENT_HANDOFF_CONFIRM_COMPLETE_BN}`,
        nextDetails,
        transferSummary: info.summaryText,
        actionType: 'confirm_agent_handoff',
        topicKey: 'agent_handoff_confirm_complete',
        shouldTransfer: false,
      };
    }

    return {
      handled: true,
      nextStage: 'transferred',
      replyBn: `${buildHandoffDoneMessage(input.ticketNumber)}\n\nঅ্যাডমিনের কাছে পাঠানো সারসংক্ষেপ:\n${info.summaryText}`,
      nextDetails,
      transferSummary: info.summaryText,
      actionType: null,
      topicKey: 'agent_handoff_transferred',
      shouldTransfer: true,
      shouldIncrementAgentUnread: true,
      keepAiPaused: true,
    };
  }

  if (input.stage === 'awaiting_confirm_complete') {
    if (cancel) {
      return {
        handled: true,
        nextStage: 'idle',
        replyBn: AGENT_HANDOFF_CANCELLED_BN,
        nextDetails: '',
        actionType: null,
        topicKey: 'cancel_handoff',
        shouldTransfer: false,
      };
    }
    if (containsSecret) {
      return {
        handled: true,
        nextStage: 'awaiting_details',
        replyBn: AGENT_HANDOFF_SECRET_WARNING_BN,
        nextDetails: existingDetails,
        actionType: null,
        topicKey: 'agent_handoff_secret_blocked',
        shouldTransfer: false,
        secretDetected: true,
      };
    }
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
      const info = extractStructuredTransferInfo(existingDetails, { hasMedia });
      return {
        handled: true,
        nextStage: 'transferred',
        replyBn: `${buildHandoffDoneMessage(input.ticketNumber)}\n\nঅ্যাডমিনের কাছে পাঠানো সারসংক্ষেপ:\n${info.summaryText}`,
        nextDetails: existingDetails,
        transferSummary: info.summaryText,
        actionType: null,
        topicKey: 'agent_handoff_transferred',
        shouldTransfer: true,
        shouldIncrementAgentUnread: true,
        keepAiPaused: true,
      };
    }
    if (isGeneralQuestionWithoutComplaint(safeRaw, hasMedia)) {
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
    // User typed additional info directly instead of clicking Yes/No -> append it & show collected summary for confirmation!
    const piece = hasMedia && safeRaw ? `${safeRaw}\n[স্ক্রিনশট/মিডিয়া সংযুক্ত]` : safeRaw || '[স্ক্রিনশট/মিডিয়া সংযুক্ত]';
    const nextDetails = (existingDetails ? `${existingDetails}\n${piece}` : piece).slice(-2000);
    const info = extractStructuredTransferInfo(nextDetails, { hasMedia });
    return {
      handled: true,
      nextStage: 'awaiting_confirm_complete',
      replyBn: `তথ্য যোগ হয়েছে। এখন পর্যন্ত সংগৃহীত সারসংক্ষেপ:\n${info.summaryText}\n\n${AGENT_HANDOFF_CONFIRM_COMPLETE_BN}`,
      nextDetails,
      transferSummary: info.summaryText,
      actionType: 'confirm_agent_handoff',
      topicKey: 'agent_handoff_confirm_complete',
      shouldTransfer: false,
    };
  }

  if (input.stage === 'transferred') {
    if (containsSecret) {
      return {
        handled: true,
        nextStage: 'transferred',
        replyBn: AGENT_HANDOFF_SECRET_WARNING_BN,
        nextDetails: existingDetails,
        transferSummary: existingDetails ? buildStructuredTransferSummaryBn(existingDetails) : '',
        actionType: null,
        topicKey: 'agent_handoff_secret_blocked',
        shouldTransfer: false,
        shouldIncrementAgentUnread: false,
        secretDetected: true,
        keepAiPaused: true,
      };
    }
    const piece = hasMedia && safeRaw ? `${safeRaw}\n[স্ক্রিনশট/মিডিয়া সংযুক্ত]` : safeRaw || (hasMedia ? '[স্ক্রিনশট/মিডিয়া সংযুক্ত]' : '');
    const nextDetails = (piece
      ? existingDetails
        ? `${existingDetails}\n${piece}`
        : piece
      : existingDetails).slice(-2000);
    const summary = nextDetails ? buildStructuredTransferSummaryBn(nextDetails, { hasMedia }) : '';
    return {
      handled: true,
      nextStage: 'transferred',
      replyBn: AGENT_HANDOFF_ADDED_BN,
      nextDetails,
      transferSummary: summary,
      actionType: null,
      topicKey: 'agent_handoff_added_info',
      shouldTransfer: false,
      shouldIncrementAgentUnread: true,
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

export type SharedSupportNavTarget =
  | 'topup'
  | 'withdraw'
  | 'products'
  | 'my_products'
  | 'target'
  | 'invite'
  | 'link_payment'
  | 'transactions';

export const STANDARD_RESTRICTED_REFUSAL_BN =
  'এই বিষয়ে আমি সাহায্য করতে পারি না, তবে Fruvella বা অন্য সাধারণ বিষয়ে কিছু জানতে চাইলে বলুন।';

export const MISSING_DATA_NOTICE_BN = 'এই তথ্যটি এখন নিশ্চিতভাবে পাওয়া যায়নি — যাচাই করে জানানো হবে এবং Admin-কে জানানো হয়েছে';

export const AI_IDENTITY_REPLY_BN =
  'আমি Fruvella অ্যাপের গ্রাহক সেবা সহকারী। রিচার্জ, উত্তোলন, পণ্য, বোনাস কিংবা মোবাইল, হিসাব বা লেখালেখির মতো যেকোনো সাধারণ বিষয়ে সাহায্য করতে পারি — কী জানতে চান বলুন!';

export const AI_IDENTITY_EXT_PATTERN =
  /(?:আপনি\s*কে|তুমি\s*কে|তুই\s*কে|আপনার\s*(?:নাম|পরিচয়|পরিচয়)\s*(?:কি|কী)|তোমার\s*(?:নাম|পরিচয়|পরিচয়)\s*(?:কি|কী)|আপনি\s*(?:কি|কী)\s*কর(?:েন|তে\s*পারেন)|তুমি\s*(?:কি|কী)\s*কর|কে\s*বলছেন|apni\s*ke|tumi\s*ke|apn[ae]r\s*(?:nam|porichoy)\s*ki|tomar\s*(?:nam|porichoy)\s*ki|who\s*are\s*you|what\s*are\s*you|what(?:'s|\s+is)\s*your\s*name)/i;

const POLITICS_PATTERN =
  /(?:রাজনীতি|রাজনৈতিক|রাজনীতিবিদ|নির্বাচন|ভোট|সংসদ|জাতীয়\s*সংসদ|জাতীয়\s*সংসদ|প্রধানমন্ত্রী|রাষ্ট্রপতি|উপদেষ্টা|মন্ত্রী|এমপি|সরকার\s*(?:পতন|গঠন|বিরোধী|দলীয়|দলীয়)|বিরোধী\s*দল|হরতাল|অবরোধ|মিছিল|আন্দোলন|আওয়ামী\s*লীগ|আওয়ামী\s*লীগ|বিএনপি|জামায়াত|জামায়াত|এনসিপি|জাতীয়\s*পার্টি|জাতীয়\s*পার্টি|ছাত্রলীগ|ছাত্রদল|শিবির|শেখ\s*হাসিনা|খালেদা\s*জিয়া|তারেক\s*রহমান|ড\.?\s*ইউনূস|মুহাম্মদ\s*ইউনূস|politics|political|election|vote|voting|parliament|prime\s*minister|president|minister|awami\s*league|bnp|jamaat|trump|biden|modi|netanyahu|putin|zelensky|rajniti|nirbachon|nirvachon|vote\s*kobe|mp\s*nirbachon|pm\s*ke)/i;

const WORLD_NEWS_PATTERN =
  /(?:বিশ্ব\s*(?:খবর|সংবাদ|রাজনীতি)|আন্তর্জাতিক\s*(?:খবর|সংবাদ|নিউজ)|আজকের\s*(?:খবর|সংবাদ|তাজা\s*খবর|হেডলাইন|নিউজ)|তাজা\s*খবর|ব্রেকিং\s*নিউজ|দেশের\s*খবর|শেয়ার\s*বাজার(?:ের)?\s*খবর|ক্রিকেট\s*(?:খবর|ম্যাচ|স্কোর|খেলা)|ফুটবল\s*(?:খবর|ম্যাচ|স্কোর|খেলা)|বিশ্বকাপ|যুদ্ধ(?:ের)?\s*(?:খবর|আপডেট)|গাজা|ইসরায়েল|ইসরায়েল|ফিলিস্তিন|রাশিয়া|রাশিয়া|ইউক্রেন|ইরান\s*(?:যুদ্ধ|হামলা)|world\s*news|breaking\s*news|current\s*affairs|latest\s*news|today'?s?\s*news|headline|international\s*news|war\s*(?:news|update)|gaza|israel|palestine|russia\s*ukraine|ajker\s*khobor|bissho\s*khobor|bisswo\s*khobor|duni[ay]r\s*khobor)/i;

const APP_OR_GREETING_NEWS_EXEMPT_PATTERN =
  /(?:fruvella|ফ্রুভেলা|অ্যাপ(?:ের)?\s*(?:খবর|ঘোষণা|আপডেট|বিজ্ঞপ্তি|নোটিশ)|^(?:কি|কী)\s*খবর[?!।.\s]*$|ki\s*khobor)/i;

export function isPoliticsOrWorldNewsQuery(rawMsg: string): boolean {
  const clean = String(rawMsg || '').trim();
  if (!clean) return false;
  if (POLITICS_PATTERN.test(clean)) return true;
  if (WORLD_NEWS_PATTERN.test(clean) && !APP_OR_GREETING_NEWS_EXEMPT_PATTERN.test(clean)) {
    return true;
  }
  return false;
}

export function resolveCasualAddaReply(rawMsg: string): { replyBn: string; topicKey: string } | null {
  const clean = String(rawMsg || '').trim();
  if (!clean || clean.length > 70) return null;

  // Avoid catching real support questions mixed into longer sentences
  if (/(?:টাকা|রিচার্জ|উইথড্র|উত্তোলন|পণ্য|অর্ডার|বোনাস|অ্যাকাউন্ট|পাসওয়ার্ড|পাসওয়ার্ড|otp|ওটিপি|রেফার|সমস্যা|taka|tk|recharge|withdraw|order|bonus|pass)/i.test(clean)) {
    return null;
  }

  if (/^(?:আলহামদুলিল্লাহ(?:\s*,?\s*(?:আমি(?:ও)?|খুব)?\s*(?:ভালো|ভাল)\s*আছি)?|আমি(?:ও)?\s*(?:খুব|অনেক)?\s*(?:ভালো|ভাল)\s*আছি(?:\s*আলহামদুলিল্লাহ)?|ভালো\s*আছি(?:\s*ধন্যবাদ)?|alhamdulillah(?:\s*(?:vlo|valo|bhalo)\s*a(?:c|s)hi)?|(?:ami(?:o)?\s*)?(?:vlo|valo|bhalo)\s*a(?:c|s)[ih](?:\s*alhamdulillah)?|i'?m\s*(?:good|fine|well)(?:\s*alhamdulillah)?)[\s!.,?।]*$/i.test(clean)) {
    return {
      replyBn: 'মাশাআল্লাহ, শুনে খুব ভালো লাগল! সবসময় ভালো থাকুন এই দোয়া করি। Fruvella বা অন্য কোনো বিষয়ে কিছু জানতে চাইলে নির্দ্বিধায় বলুন।',
      topicKey: 'adda_alhamdulillah_fine',
    };
  }

  if (/^(?:আপনি\s*)?(?:কী\s*কর(?:েন|ছেন)|কি\s*কর(?:েন|ছেন)|কি\s*করছ|কী\s*করছ|কেমন\s*চলছে|সব\s*কেমন\s*চলছে|(?:apni\s*)?ki\s*kor(?:en|chen|cho)|kmn\s*cholche|what\s*are\s*you\s*doing)[\s!.,?।]*$/i.test(clean)) {
    return {
      replyBn: 'আমি ২৪ ঘণ্টাই এখানে আছি আপনার মতো সদস্যদের সাহায্য করার জন্য! আপনি কেমন আছেন? আজ কীভাবে সাহায্য করতে পারি?',
      topicKey: 'adda_what_doing',
    };
  }

  if (/^(?:(?:ভাত|খাবার|নাস্তা|চা|কফি)\s*)?(?:খাইছেন|খেয়েছেন|খেয়েছেন|খাইছ|খাইসো|খাওয়া\s*হয়েছে|খাওয়া\s*হয়েছে|নাস্তা\s*করছেন|নাস্তা\s*করেছেন|khaichen|khaicen|khabar\s*khaicen|vat\s*khaichen|nasta\s*korchen|have\s*you\s*eaten)[\s!.,?।]*$/i.test(clean)) {
    return {
      replyBn: 'জিজ্ঞেস করার জন্য অনেক ধন্যবাদ! আমি তো Fruvella-র গ্রাহক সেবা সহকারী, তাই আমার খাবার দরকার হয় না — তবে আশা করি আপনি সময়মতো খাবার খেয়েছেন। কিছু জানার থাকলে বলুন!',
      topicKey: 'adda_eaten',
    };
  }

  if (/^(?:কেমন\s*আছেন|কেমন\s*আছো|কেমন\s*আছ|কি\s*খবর|কী\s*খবর|কি\s*অবস্থা|কী\s*অবস্থা|kemon\s*(?:achen|acho|aso|asen)|kmn\s*(?:achen|acho|asen|aso)|ki\s*khobor|ki\s*obostha|how\s*are\s*you)[\s!.,?।]*$/i.test(clean)) {
    return {
      replyBn: 'আলহামদুলিল্লাহ, আমি ভালো আছি! আপনি কেমন আছেন? কীভাবে আপনাকে সাহায্য করতে পারি?',
      topicKey: 'greeting_how_are_you',
    };
  }

  return null;
}

export function resolveNavTargetFromTopicOrQuery(
  topicKey?: string | null,
  rawMsg?: string
): SharedSupportNavTarget | null {
  const t = String(topicKey || '').trim();
  if (t === 'recharge_info' || t === 'min_topup_info' || t === 'payment_number_live_redirect') {
    return 'topup';
  }
  if (t === 'withdraw_info') return 'withdraw';
  if (t === 'products_info' || t === 'product_count_info' || t === 'products_how_to_buy') {
    return 'products';
  }
  if (t === 'cycle_info' || t === 'daily_profit_info') return 'my_products';
  if (t === 'target_bonus_info') return 'target';
  if (t === 'referral_rules_info' || t === 'referral_agent_only') return 'invite';

  const msg = String(rawMsg || '').trim();
  if (!msg) return null;
  if (/(?:বিকাশ|নগদ|bkash|nagad).*(?:যোগ|যুক্ত|সেট|পরিবর্তন|add|link|change)/i.test(msg)) {
    return 'link_payment';
  }
  if (/(?:লেনদেন|হিস্ট্রি|history|transaction\s*list|statement)/i.test(msg)) {
    return 'transactions';
  }
  if (/(?:উইথড্র|উত্তোলন|টাকা\s*তুল|tk\s*tul|withdraw)/i.test(msg)) return 'withdraw';
  if (/(?:রিচার্জ|টপ[\s-]*আপ|recharge|top[\s-]*up|টাকা\s*পাঠাব)/i.test(msg)) return 'topup';
  if (/(?:আমার\s*পণ্য|লভ্যাংশ\s*সংগ্রহ|claim|২৪\s*ঘণ্টা)/i.test(msg)) return 'my_products';
  if (/(?:টার্গেট|target)/i.test(msg)) return 'target';
  if (/(?:ফল|পণ্য|প্রোডাক্ট|fruit|product|দাম|মূল্য)/i.test(msg)) return 'products';
  return null;
}

export const SUPPORT_NAV_LABELS_BN: Record<SharedSupportNavTarget, string> = {
  topup: 'রিচার্জ পেজে যান',
  withdraw: 'উত্তোলন পেজে যান',
  products: 'পণ্য তালিকা দেখুন',
  my_products: 'আমার পণ্য দেখুন',
  target: 'টার্গেট বোনাস দেখুন',
  invite: 'রেফার ও টিম দেখুন',
  link_payment: 'পেমেন্ট সেটিংস দেখুন',
  transactions: 'লেনদেন হিস্ট্রি দেখুন',
};

export type SupportMoneyIntent =
  | 'recharge'
  | 'withdraw'
  | 'balance_missing'
  | 'ambiguous_money'
  | 'both'
  | 'none';

export const CLARIFY_RECHARGE_OR_WITHDRAW_BN =
  'আপনি কি রিচার্জ করতে চান, নাকি টাকা উত্তোলন করতে চান?';

export const SHARED_RECHARGE_INTENT_PATTERN =
  /(?:রিচার্জ|রিচারজ|রিসার্জ|টপ[\s-]*আপ|টপআপ|ডিপোজিট|অ্যাড\s*মানি|ব্যালেন্স\s*(?:অ্যাড|লোড|ভর[বত]|ঢুকা[বত])|টাকা\s*(?:পাঠা[বত]|লোড|অ্যাড|ঢুকা[বত]|ভর[বত]|জমা\s*দিব)|(?:বিকাশ|নগদ|bkash|nagad)(?:ে|য়ে|তে|\s*এ|\s*দিয়ে|\s*দিয়ে)?\s*(?:পেমেন্ট|টাকা\s*পাঠা|সেন্ড\s*মানি|পাঠা[বত]|দিব|দেবো)|পেমেন্ট\s*(?:কীভাবে|কিভাবে|কেমনে|কর[বত]|করার\s*নিয়ম|করার\s*নিয়ম)|recharg\w*|rechrge|rchrg|richarg\w*|richarj\w*|top[\s-]*up|topap|topup|deposit|diposit|add\s*money|payment\s*(?:how|kivabe|kibabe|kemne|system|niyom|rule)|tk\s*(?:add|load|pathab\w*|dhuk\w*)|taka\s*(?:add|load|pathab\w*|dhuk\w*))/i;

export const SHARED_WITHDRAW_EXPLICIT_PATTERN =
  /(?:উইথড্র|উইথদ্র|উইড্র|উইড্রো|উত্তোলন|উত্তলন|প্রত্যাহার|ক্যাশ[\s-]*আউট|withdr[ao]w\w*|widraw\w*|widro\w*|wthdrw\w*|uttol[oa]n|utol[oa]n|cash[\s-]*out|(?:টাকা|ব্যালেন্স|taka|tk|balance)\s*(?:তুল[বতলম]?|তোল[াো]|উঠা[বতলম]?|বের\s*কর[বত]?|tul\w*|tol\w*|tula|uth\w*)|(?:তুল[বতলম]|tulbo)\s*(?:কেমনে|কিভাবে|কীভাবে|কত|kmne|kemne|kivabe|kibabe)|(?:taka|tk)\s*kobe\s*pab\w*|(?:max|min|limt|limit|সর্বোচ্চ|সর্বনিম্ন)\s*(?:.*?(?:উইথড্র|উত্তোলন|widro|widraw|withdraw|uttolon)))/i;

const SHARED_STANDALONE_FEE_TIMING_PATTERN =
  /(?:(?:^|[\s?!.,।])(?:ফি|fee|চার্জ|charge)(?=$|[\s?!.,।]|ের|টা|টি|কত)|(?:^|[\s?!.,।])(?:কখন\s*পাব|কতক্ষণ\s*লাগে|কতক্ষণ\s*সময়|কতক্ষণ\s*সময়))/i;

const SHARED_BALANCE_MISSING_PATTERN =
  /(?:ব্যালেন্সে?\s*(?:টাকা\s*)?(?:আসে\s*(?:নি|নাই)|যোগ\s*(?:হয়\s*(?:নি|নাই)|হয়\s*(?:নি|নাই))|ঢোকে\s*(?:নি|নাই)|আটকে|পাই\s*(?:নি|নাই))|টাকা\s*(?:ব্যালেন্সে\s*)?(?:আসে\s*(?:নি|নাই)|যোগ\s*(?:হয়\s*(?:নি|নাই)|হয়\s*(?:নি|নাই))|ঢোকে\s*(?:নি|নাই)|পাই\s*(?:নি|নাই))|(?:balance|tk|taka)\s*(?:aseni|ase\s*ni|ase\s*nai|paini|pai\s*ni|not\s+(?:added|received|credited|arrived)))/i;

const SHARED_AMBIGUOUS_MONEY_PATTERN =
  /^(?:আমার\s*)?(?:টাকা|টাকাটা|টাকা\s*পয়সা|টাকা\s*পয়সা|taka|tk|money|পেমেন্ট|payment)(?:\s*(?:করব|করবো|করতে\s*চাই|দরকার|লাগবে|নিয়ে|নিয়ে|ব্যাপারে|কীভাবে|কিভাবে|কেমনে|বলুন|জানান|সাহায্য|হেল্প|korbo|kivabe|kemne|lagbe|dorkar|help))?[\s?!.,।]*$/i;

export function classifySupportMoneyIntent(rawText: string): SupportMoneyIntent {
  const clean = String(rawText || '').trim();
  if (!clean) return 'none';
  const hasRecharge = SHARED_RECHARGE_INTENT_PATTERN.test(clean);
  const hasExplicitWithdraw = SHARED_WITHDRAW_EXPLICIT_PATTERN.test(clean);
  const hasStandaloneFee = !hasRecharge && SHARED_STANDALONE_FEE_TIMING_PATTERN.test(clean);
  const hasWithdraw = hasExplicitWithdraw || hasStandaloneFee;
  const hasBalanceMissing = SHARED_BALANCE_MISSING_PATTERN.test(clean);

  if (hasBalanceMissing && !hasExplicitWithdraw && !hasRecharge) {
    return 'balance_missing';
  }
  if (hasRecharge && hasWithdraw) {
    if (/(?:নাকি|বা\b|অথবা|\bor\b|\bvs\b|কোনটা|কীভাবে\s*কোনটা)/i.test(clean)) {
      return 'ambiguous_money';
    }
    return 'both';
  }
  if (hasExplicitWithdraw) return 'withdraw';
  if (hasRecharge) return 'recharge';
  if (hasWithdraw) return 'withdraw';
  if (hasBalanceMissing) return 'balance_missing';
  if (SHARED_AMBIGUOUS_MONEY_PATTERN.test(clean)) return 'ambiguous_money';
  return 'none';
}

export function buildBalanceMissingClarificationBn(opts?: { isGuest?: boolean; hasPendingTopup?: boolean }): string {
  if (opts?.isGuest) {
    return 'ব্যালেন্স সংক্রান্ত ব্যক্তিগত তথ্য দেখতে অনুগ্রহ করে আগে লগইন করুন। লগইন করার পর "রিচার্জ" পেজে আপনার রিচার্জের অবস্থা অথবা "আমার পণ্য" পেজে দৈনিক লাভ দেখতে পারবেন; প্রয়োজনে "সাপোর্ট" অপশনে TrxID সহ লিখুন।';
  }
  const pendingNote = opts?.hasPendingTopup
    ? '\n\n📌 আপনার অ্যাকাউন্টে পেন্ডিং রিচার্জ অনুরোধ রয়েছে — অ্যাডমিন যাচাই করে অনুমোদন করলেই টাকা ব্যালেন্সে যোগ হবে।'
    : '';
  return `আপনার কোন টাকা ব্যালেন্সে আসেনি তা একটু পরিষ্কার করে বলুন:\n১. রিচার্জ করে থাকলে "রিচার্জ" পেজে গিয়ে অনুরোধের অবস্থা দেখুন (অ্যাডমিন অনুমোদন করলে টাকা ব্যালেন্সে যোগ হয়)।\n২. পণ্যের দৈনিক লাভ হলে "আমার পণ্য" পেজে গিয়ে ২৪ ঘণ্টা পর সংগ্রহ করতে হবে।\n৩. রিচার্জের টাকা কেটে থাকলে টাকার পরিমাণ ও TrxID লিখে পাঠান — আমি যাচাই করে প্রয়োজনে "সাপোর্ট" প্রতিনিধির কাছে পাঠিয়ে দেব।${pendingNote}`;
}

