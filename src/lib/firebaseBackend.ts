import {
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  reauthenticateWithCredential,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getAggregateFromServer,
  getCountFromServer,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  increment,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  startAfter,
  sum,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, authPersistenceReady, db, withAuthPersistenceRetry } from '../firebase.ts';
import firebaseConfig from '../../firebase-applet-config.json';
import type { MerchantAccountType, MerchantEntry, OrderRecord, Product, SupportMessage, SupportNavTarget, SupportTicket, TopupRequest, UserProfile, WithdrawRequest } from '../types.ts';
import {
  computeNextUnifiedSlotAfterClaimMs,
  computeOrderDayUnlockMs,
  computeOrderUnifiedTargetMs,
  evaluateFixedCycleSchedule,
  isValidEpochSlotMs,
  resolveMemberUnifiedSlotMs,
  resolveOrderPurchaseBaseMs,
  type UnifiedSlotOrderCandidate,
} from './unifiedClaimSchedule.ts';
import {
  clearPhoneAuthFailures,
  formatAuthCooldownBn,
  getPhoneAuthCooldownMs,
  recordPhoneAuthFailure,
  sha256Hex,
  verifyScryptPassword,
} from './scryptVerifier.ts';
import {
  AGENT_BUSY_AUTO_REPLY_BN,
  AGENT_HANDOFF_DONE_BN,
  AGENT_HANDOFF_QUESTION_BN,
  APP_DOWNLOAD_URL,
  APP_TELEGRAM_PROMO_BN,
  buildAppTelegramPromoBn,
  generateClientSupportReply,
  generateClientSupportReplyStream,
  IMAGE_ACK_1_BN,
  IMAGE_ACK_2_BN,
  isValidHttpLink,
  resolveSupportLinks,
  sanitizeSecretContent,
  withSupportFooter,
} from './clientSupportAi.ts';
import {
  buildLiveAdminInfoFromSettings,
  formatRichProductSummaryLine,
  type LiveGlobalNotice,
} from './liveAdminInfo.ts';
import {
  advanceAgentHandoffFlow,
  AGENT_JOINED_NOTICE_BN,
  AGENT_RESOLVED_NOTICE_BN,
  AGENT_WAIT_MS,
  buildStructuredTransferSummaryBn,
  isSupportTicketTransferred,
  normalizeTelegramUrl,
  resolveEffectiveHandoffStage,
  TRANSFERRED_TICKET_STATUSES,
} from './agentHandoffShared.ts';
import { buildAdminDebitNotice } from './debitNotice.ts';
import {
  getMediaHashFromUrl,
  resolveMediaUrl,
  uploadMediaDataUrlToFirestore,
  uploadMediaToFirestore,
} from './firebaseMedia';
import {
  callServerPersistAiReply,
  callServerPersistSystemMessage,
  callServerSupportAiChat,
  callServerSupportAiChatStream,
  callServerSupportVision,
  resolveApiUrl,
  setGuestSupportId,
} from '../api.ts';

function toSafeNonNeg(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function resolveConfiguredLoginBonusAmount(settings: Record<string, any> | null | undefined): number {
  if (!settings) return 0;
  const rawEnabled = settings.login_bonus_enabled;
  const enabled =
    rawEnabled === true ||
    ['true', '1', 'yes', 'on'].includes(String(rawEnabled ?? '').trim().toLowerCase());
  if (!enabled) return 0;
  const amt = Number(settings.login_bonus_amount);
  if (!Number.isFinite(amt) || amt <= 0) return 0;
  return Math.round(amt * 100) / 100;
}

async function callServerGuestSupportChatStream(
  payload: { content: string; clientId?: string; guestSessionId?: string | null },
  onDelta?: (partialText: string) => void
): Promise<{
  ok: boolean;
  replyBn: string;
  topicKey: string;
  canAnswer: boolean;
  needsAgent: boolean;
  suggestedAction?: string | null;
  navTarget?: string | null;
}> {
  const targetUrl = resolveApiUrl('/api/support/guest/message/stream');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
    'X-Requested-With': 'FRUVELLA',
  };
  if (payload.guestSessionId) {
    headers['X-Guest-Support-Id'] = payload.guestSessionId;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);
  let res: Response;
  try {
    res = await fetch(targetUrl, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({
        content: payload.content,
        ...(payload.clientId ? { clientId: payload.clientId } : {}),
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }

  if (!res.ok) {
    const rawErr = await res.text().catch(() => '');
    let errJson: any = {};
    try {
      errJson = rawErr ? JSON.parse(rawErr) : {};
    } catch {
      errJson = {};
    }
    const err = new Error(
      typeof errJson?.error === 'string' && errJson.error.trim()
        ? errJson.error.trim()
        : 'AI সহায়তা কেন্দ্র সাময়িকভাবে সাড়া দিচ্ছে না।'
    ) as Error & { status?: number };
    err.status = res.status || 502;
    throw err;
  }

  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!ct.includes('text/event-stream') || !res.body) {
    const json = await res.json().catch(() => null);
    if (json?.guestSessionId) {
      setGuestSupportId(String(json.guestSessionId));
    }
    const aiMsg = Array.isArray(json?.messages)
      ? [...json.messages].reverse().find((m: any) => m?.sender_type === 'ai' && m?.content)
      : null;
    const replyBn = String(json?.replyBn || aiMsg?.content || '').trim();
    if (!replyBn) {
      throw Object.assign(new Error('Invalid guest AI response'), { status: 502 });
    }
    onDelta?.(replyBn);
    return {
      ok: true,
      replyBn,
      topicKey: 'ai_guest_server',
      canAnswer: true,
      needsAgent: false,
      suggestedAction: json?.suggestedAction || null,
      navTarget: json?.navTarget || null,
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let lastText = '';
  let doneData: any = null;

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const frames = buffer.split('\n\n');
    buffer = frames.pop() || '';
    for (const frame of frames) {
      const lines = frame.split('\n');
      let eventName = 'message';
      let dataStr = '';
      for (const line of lines) {
        if (line.startsWith('event:')) eventName = line.slice(6).trim();
        else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
      }
      if (!dataStr) continue;
      let parsed: any = null;
      try {
        parsed = JSON.parse(dataStr);
      } catch {
        continue;
      }
      if (eventName === 'delta' && typeof parsed?.text === 'string' && parsed.text) {
        lastText = parsed.text;
        onDelta?.(parsed.text);
      } else if (eventName === 'done') {
        doneData = parsed;
      } else if (eventName === 'error') {
        throw Object.assign(
          new Error(String(parsed?.error || 'AI সহায়তা কেন্দ্র সাময়িকভাবে সাড়া দিচ্ছে না।')),
          { status: 502 }
        );
      }
    }
  }

  if (doneData?.guestSessionId) {
    setGuestSupportId(String(doneData.guestSessionId));
  }
  const doneAiMsg = Array.isArray(doneData?.messages)
    ? [...doneData.messages].reverse().find((m: any) => m?.sender_type === 'ai' && m?.content)
    : null;
  const replyBn = String(doneData?.replyBn || doneAiMsg?.content || lastText || '').trim();
  if (!replyBn) {
    throw Object.assign(new Error('Empty guest AI stream response'), { status: 502 });
  }
  return {
    ok: true,
    replyBn,
    topicKey: 'ai_guest_server',
    canAnswer: true,
    needsAgent: false,
    suggestedAction: doneData?.suggestedAction || null,
    navTarget: doneData?.navTarget || null,
  };
}
import {
  advanceRechargeFlow,
  type RechargeFlowState,
} from './rechargeFlowShared.ts';
import {
  beginMemberRegistration,
  cacheMemberAuthEmail,
  endMemberRegistration,
  ensureMemberReferralTreeInFirestore,
  fetchMemberTeamTiersFromFirestore,
  isDeletedMemberInFirestore,
  isMemberAuthTransitionInProgress,
  isMemberRegistrationInProgress,
  normalizeBdPhoneClient,
  normalizeFirebaseAuthErrorMessage,
  registerFirebaseMember,
  resolveMemberAuthEmail,
  signInFirebaseMember,
  toMemberAuthEmail,
} from './firebaseMemberSync.ts';
import {
  backfillProductPurchaseCountsByAdmin,
  backfillTeamTargetRechargesByAdmin,
  deleteMemberFromFirestoreByAdmin,
  deleteProductFromFirestore,
  fetchConfigSnapshotsFromFirestore,
  isFirebaseAdminSessionEmail,
  logErrorToFirestore,
  propagateTeamTargetRechargeByAdmin,
  wipeAllMembersFromFirestoreByAdmin,
  rollbackConfigSnapshotInFirestore,
  saveConfigSnapshotToFirestore,
  syncAllProductsToFirestore,
  syncAppSettingsToFirestore,
  syncPaymentChannelsToFirestore,
  syncProductToFirestore,
  syncTargetEligibilityByAdmin,
  toAdminAuthEmail,
  verifyRegisteredAdminInFirestore,
} from './firebaseAdminSync.ts';
import { normalizeProductActiveFlag } from './firebaseCatalogSync.ts';
import { syncMaintenanceModeToFirestore } from './firebaseMaintenance.ts';
import { nowPerfMs, recordMeHydrationTiming } from './loginTimings.ts';

// 10 Static Exotic Fruit Products
const STATIC_PRODUCTS: Product[] = [
  {
    id: 1,
    slug: 'tropical-ruby-dragon-kiwi',
    name_bn: 'রেড ড্রাগন ও জেসপ্রি গোল্ডেন কিউই',
    name_en: 'Red Dragon & Gold Kiwi',
    origin_country: 'ভিয়েতনাম ও নিউজিল্যান্ড',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'অ্যান্টিঅক্সিডেন্ট সমৃদ্ধ ভিয়েতনামি লাল ড্রাগন ফল ও নিউজিল্যান্ড জেসপ্রি গোল্ডেন কিউইয়ের স্বাস্থ্যকর কম্বো প্যাক।',
    weight_label: '১ কেজি কম্বো প্যাক',
    price: 1080,
    daily_return: 47.5,
    total_return: 2375,
    cycle_days: 50,
    max_per_user: 1,
    invite_bonus: 120,
    upload_bonus: 0,
    logo_badge: 'ড্রাগন ও কিউই',
    stock_qty: 1499,
    availability_status: 'available',
    image_key: 'dragon_kiwi',
    custom_image_url: '/src/assets/images/fruit_dragon_kiwi_1796899499502.jpg',
    is_active: 1,
    sort_order: 1,
  },
  {
    id: 2,
    slug: 'white-jewel-strawberry',
    name_bn: 'সাগা হোয়াইট জুয়েল স্ট্রবেরি',
    name_en: 'White Jewel Strawberry',
    origin_country: 'জাপান (সাগা)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'বিরল সাদা-গোলাপি রঙের সাগা হোয়াইট জুয়েল স্ট্রবেরি। কম অ্যাসিড ও ক্রিমি ফ্লোরাল সুবাসযুক্ত রসালো স্বাদ।',
    weight_label: '১২ পিস ট্রে (৪০০ গ্রাম)',
    price: 3950,
    daily_return: 161.5,
    total_return: 8236.5,
    cycle_days: 51,
    max_per_user: 1,
    invite_bonus: 150,
    upload_bonus: 90,
    logo_badge: 'হোয়াইট জুয়েল',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'white_strawberry',
    custom_image_url: '/src/assets/images/fruit_white_strawberry_1796899499116.jpg',
    is_active: 1,
    sort_order: 2,
  },
  {
    id: 3,
    slug: 'okayama-emerald-muscat',
    name_bn: 'ওকায়ামা এমারেল্ড মাসকাট আঙুর',
    name_en: 'Okayama Emerald Muscat',
    origin_country: 'জাপান (ওকায়ামা)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'বীজহীন পান্না-সবুজ ওকায়ামা শাইন মাসকাট আঙুর। মচমচে খোসা ও মধুসদৃশ ফ্লোরাল ঘ্রাণে ভরপুর।',
    weight_label: '১ গুচ্ছ (প্রায় ৭৫০ গ্রাম)',
    price: 5900,
    daily_return: 244,
    total_return: 12200,
    cycle_days: 50,
    max_per_user: 1,
    invite_bonus: 210,
    upload_bonus: 130,
    logo_badge: 'শাইন মাসকাট',
    stock_qty: 999,
    availability_status: 'available',
    image_key: 'shine_muscat',
    custom_image_url: '/src/assets/images/fruit_shine_muscat_1796899497916.jpg',
    is_active: 1,
    sort_order: 3,
  },
  {
    id: 4,
    slug: 'taiyo-tamago-red-mango',
    name_bn: 'তাইয়ো-নো-তামাগো মিয়াজাকি আম',
    name_en: 'Taiyo no Tamago Mango',
    origin_country: 'জাপান (মিয়াজাকি)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'সূর্যের ডিম খ্যাত লাল-সোনালি মিয়াজাকি আম। সম্পূর্ণ আঁশবিহীন, মখমলি নরম শাঁস ও চমৎকার প্রাকৃতিক সুবাস।',
    weight_label: '১ পিস (প্রায় ৫০০ গ্রাম)',
    price: 9880,
    daily_return: 404.2,
    total_return: 20210,
    cycle_days: 50,
    max_per_user: 1,
    invite_bonus: 290,
    upload_bonus: 180,
    logo_badge: 'মিয়াজাকি আম',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'miyazaki_mango',
    custom_image_url: '/src/assets/images/fruit_miyazaki_mango_1796899497250.jpg',
    is_active: 1,
    sort_order: 4,
  },
  {
    id: 5,
    slug: 'dekopon-sumo-citrus',
    name_bn: 'কুমামোতো সুমো ডেকোপন কমলা',
    name_en: 'Dekopon Sumo Citrus',
    origin_country: 'জাপান (কুমামোতো)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'বীজহীন বড় আকারের জাপানি সুমো ডেকোপন কমলা। সহজে খোসা ছাড়ানো যায় এবং প্রতিটি কোয়া অত্যন্ত রসালো ও মিষ্টি।',
    weight_label: '৪ পিস বক্স (প্রায় ১.২ কেজি)',
    price: 16800,
    daily_return: 681,
    total_return: 34731,
    cycle_days: 51,
    max_per_user: 1,
    invite_bonus: 360,
    upload_bonus: 240,
    logo_badge: 'সুমো কমলা',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'sumo_citrus',
    custom_image_url: '/src/assets/images/fruit_sumo_citrus_1797237942270.jpg',
    is_active: 1,
    sort_order: 5,
  },
  {
    id: 6,
    slug: 'heligan-saffron-pineapple',
    name_bn: 'হেলিগান গোল্ডেন কুইন আনারস',
    name_en: 'Heligan Golden Queen Pineapple',
    origin_country: 'যুক্তরাজ্য ও মরিশাস',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'বিশেষ গ্রিনহাউজে চাষকৃত সোনালি কুইন আনারস। কোমল আঁশবিহীন সোনালি শাঁস ও সুগন্ধি মিষ্টতার জন্য সমাদৃত।',
    weight_label: '১ পিস (প্রায় ১.৪ কেজি)',
    price: 24670,
    daily_return: 1015.69,
    total_return: 51800.19,
    cycle_days: 51,
    max_per_user: 1,
    invite_bonus: 650,
    upload_bonus: 480,
    logo_badge: 'গোল্ডেন কুইন',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'gold_pineapple',
    custom_image_url: '/src/assets/images/fruit_gold_pineapple_1797237943144.jpg',
    is_active: 1,
    sort_order: 6,
  },
  {
    id: 7,
    slug: 'sekai-ichi-royal-apple',
    name_bn: 'আওমোরি সেকাই ইচি রয়্যাল আপেল',
    name_en: 'Sekai Ichi Royal Apple',
    origin_country: 'জাপান (আওমোরি)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'পৃথিবীর সেরা হিসেবে খ্যাত বৃহৎ আকারের আওমোরি সেকাই ইচি আপেল। মচমচে ক্রিমি শাঁস ও পরিমিত মধুসদৃশ স্বাদ।',
    weight_label: '১ পিস (প্রায় ৯৫০ গ্রাম)',
    price: 42000,
    daily_return: 1780.86,
    total_return: 89043,
    cycle_days: 50,
    max_per_user: 1,
    invite_bonus: 980,
    upload_bonus: 720,
    logo_badge: 'সেকাই ইচি',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'sekai_apple',
    custom_image_url: '/src/assets/images/fruit_sekai_apple_1797237942553.jpg',
    is_active: 1,
    sort_order: 7,
  },
  {
    id: 8,
    slug: 'densuke-black-watermelon',
    name_bn: 'হোক্কাইডো ডেনসুকে ব্ল্যাক তরমুজ',
    name_en: 'Densuke Black Watermelon',
    origin_country: 'জাপান (তোহমা)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'বিরল চকচকে কালো খোলসের জাপানি ডেনসুকে তরমুজ। ভেতরে গাঢ় লাল খসখসে শাঁস ও সতেজ মিষ্টি রস।',
    weight_label: '১ পিস (প্রায় ৭ কেজি)',
    price: 68000,
    daily_return: 2750,
    total_return: 143000,
    cycle_days: 52,
    max_per_user: 1,
    invite_bonus: 1410,
    upload_bonus: 1000,
    logo_badge: 'ডেনসুকে ব্ল্যাক',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'densuke_melon',
    custom_image_url: '/src/assets/images/fruit_densuke_melon_1797237940857.jpg',
    is_active: 1,
    sort_order: 8,
  },
  {
    id: 9,
    slug: 'ruby-roman-grapes',
    name_bn: 'ইশিকাওয়া রুবি রোমান আঙুর',
    name_en: 'Ishikawa Ruby Roman Grapes',
    origin_country: 'জাপান (ইশিকাওয়া)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'বিশ্বের অন্যতম বিরল ও বড় দানার গভীর লাল রুবি রোমান আঙুর। মধুর মতো প্রাকৃতিক মিষ্টতা ও রসালো স্বাদে অতুলনীয়।',
    weight_label: '১ গুচ্ছ (প্রায় ৮৫০ গ্রাম)',
    price: 98500,
    daily_return: 4230,
    total_return: 211500,
    cycle_days: 50,
    max_per_user: 1,
    invite_bonus: 2800,
    upload_bonus: 1700,
    logo_badge: 'রুবি রোমান',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'ruby_roman',
    custom_image_url: '/src/assets/images/fruit_ruby_roman_1797237942414.jpg',
    is_active: 1,
    sort_order: 9,
  },
  {
    id: 10,
    slug: 'yubari-king-crown-melon',
    name_bn: 'হোক্কাইডো ইউবারি কিং মেলন',
    name_en: 'Hokkaido Yubari King Melon',
    origin_country: 'জাপান (হোক্কাইডো)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'জাপানের হোক্কাইডোর বিখ্যাত নিখুঁত জালিকাকার খোলসযুক্ত ইউবারি কিং মেলন। উজ্জ্বল কমলা রসালো শাঁস ও রাজকীয় সুঘ্রাণে অনন্য।',
    weight_label: '১ পিস (প্রায় ১.৮ কেজি)',
    price: 134000,
    daily_return: 5435.65,
    total_return: 288089.45,
    cycle_days: 53,
    max_per_user: 1,
    invite_bonus: 4500,
    upload_bonus: 2980,
    logo_badge: 'ইউবারি কিং',
    stock_qty: 500,
    availability_status: 'limited',
    image_key: 'yubari_melon',
    custom_image_url: '/src/assets/images/fruit_yubari_melon_1797237943008.jpg',
    is_active: 1,
    sort_order: 10,
  },
];

const DEFAULT_APP_SETTINGS: Record<string, string> = {
  app_announcement: 'FRUVELLA-তে স্বাগতম! নতুন ১০টি প্রিমিয়াম বিদেশি ফল এখন পণ্য পৃষ্ঠায় উপলব্ধ।',
  site_base_url: 'https://fruvella.xyz',
  app_download_link: '',
  telegram_enabled: 'false',
  telegram_group_link: '',
  login_bonus_enabled: 'false',
  login_bonus_amount: '0',
  referral_bonus_enabled: 'true',
  referral_bonus_amount: '120',
  product_bonus_amount: '80',
  referral_tier_b_percent: '9',
  referral_tier_c_percent: '6',
  referral_tier_d_percent: '3',
  referral_tier_b_amount: '',
  referral_tier_c_amount: '',
  referral_tier_d_amount: '',
  referral_min_product_price: '0',
  referral_require_referrer_product: 'false',
  referral_referrer_min_product_price: '0',
  referral_bonus_basis: 'daily_return',
  admin_referral_code: 'ADM-620935',
  withdraw_fee_percent: '9',
  withdraw_time_label: '২৪ থেকে ৪৮ ঘণ্টা',
  min_withdraw: '',
  max_withdraw: '',
  min_topup: '',
  topup_enabled: 'true',
  withdraw_enabled: 'true',
  orders_enabled: 'true',
  registration_enabled: 'true',
  weekly_salary_enabled: 'false',
  live_support_enabled: 'true',
  ai_enabled: 'true',
  ai_referral_code_share_enabled: 'true',
  agent_referral_code_share_enabled: 'true',
  otp_require_admin_approval: 'false',
  password_reset_require_admin: 'true',
  support_agent_wait_seconds: '30',
  first_window_hours: '24',
  second_window_hours: '24',
  missed_window_policy:
    'নির্ধারিত দ্বিতীয় ২৪ ঘণ্টার মধ্যে অর্থ গ্রহণ না করলে উক্ত দিনের প্রাপ্যতা স্বয়ংক্রিয়ভাবে বাতিল হয় না; বরং পূর্বঘোষিত নীতিমালা অনুযায়ী পর্যালোচনা তালিকায় যুক্ত হয়।',
  ai_custom_instructions: 'সহজ বাংলায় ভদ্রভাবে উত্তর দিন এবং কখনোই সদস্যের ব্যালেন্স পরিবর্তন করবেন না।',
  support_quick_topics: JSON.stringify(['বিকাশ / নগদ পেমেন্ট নিয়ম', '২৪ ঘণ্টা লভ্যাংশ নিয়ম']),
  product_group_names: '[]',
  config_version: '1',
  maintenance_mode: 'false',
  maintenance_message: 'সিস্টেম আপডেট ও রক্ষণাবেক্ষণ কাজ চলছে। অনুগ্রহ করে কিছুক্ষণ পর পুনরায় চেষ্টা করুন।',
  target_days: '',
  target_recharge_amount: '',
  target_bonus_amount: '',
  bkash_merchant: '01750060973',
  nagad_merchant: '01750060973',
  bkash_enabled: 'true',
  nagad_enabled: 'true',
  bkash_selection_mode: 'rotate',
  nagad_selection_mode: 'rotate',
  bkash_merchants_config: JSON.stringify([
    { id: 'bk1', number: '01750060973', label: 'মূল বিকাশ', account_type: 'personal', enabled: true, isPrimary: true },
  ]),
  nagad_merchants_config: JSON.stringify([
    { id: 'ng1', number: '01750060973', label: 'মূল নগদ', account_type: 'personal', enabled: true, isPrimary: true },
  ]),
  apk_version: '1.7',
  apk_version_code: '8',
  apk_download_enabled: 'true',
  apk_disable_reason: '',
  apk_disable_logo: '',
};

let _serverClockOffsetMs = 0;
let _serverClockSyncedAt = 0;
let _inFlightClockSync: Promise<number> | null = null;

async function syncServerClockOffset(force = false): Promise<number> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return 0;
  if (!force && _serverClockSyncedAt > 0 && Date.now() - _serverClockSyncedAt < 300_000) {
    return _serverClockOffsetMs;
  }
  if (_inFlightClockSync && !force) {
    return _inFlightClockSync;
  }
  _inFlightClockSync = (async () => {
    try {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 800) : null;
      const reqStarted = Date.now();
      const res = await fetch(`${window.location.origin}/?clock_sync=${reqStarted}`, {
        method: 'HEAD',
        cache: 'no-store',
        signal: controller?.signal,
      });
      const reqEnded = Date.now();
      if (timer) clearTimeout(timer);
      const dateHdr = res.headers.get('date');
      if (dateHdr) {
        const srvMs = Date.parse(dateHdr);
        if (Number.isFinite(srvMs)) {
          const midpointMs = Math.round((reqStarted + reqEnded) / 2);
          _serverClockOffsetMs = srvMs - midpointMs;
          _serverClockSyncedAt = reqEnded;
        }
      }
    } catch {
      // Keep last known offset (0 if never synced)
    } finally {
      _inFlightClockSync = null;
    }
    return _serverClockOffsetMs;
  })();
  return _inFlightClockSync;
}

function generateUniqueId(prefix = 'FRV'): string {
  const rand = Math.floor(100000 + Math.random() * 900000);
  return `${prefix}-${rand}`;
}

const issuedRequestNumberByClientKey = new Map<string, string>();

function randomSixDigitCode(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return String(100000 + (buf[0] % 900000));
    }
  } catch {
    // fallback below
  }
  return String(Math.floor(100000 + Math.random() * 900000));
}

async function isFruvellaRequestNumberTaken(reqNum: string): Promise<boolean> {
  const [topRes, wdrRes] = await Promise.allSettled([
    getDoc(doc(db, 'topup_requests', reqNum)),
    getDoc(doc(db, 'withdraw_requests', reqNum)),
  ]);
  const topTaken =
    topRes.status === 'fulfilled'
      ? topRes.value.exists()
      : (topRes.reason as any)?.code === 'permission-denied';
  const wdrTaken =
    wdrRes.status === 'fulfilled'
      ? wdrRes.value.exists()
      : (wdrRes.reason as any)?.code === 'permission-denied';
  if (topRes.status === 'rejected' && (topRes.reason as any)?.code !== 'permission-denied') {
    throw topRes.reason;
  }
  if (wdrRes.status === 'rejected' && (wdrRes.reason as any)?.code !== 'permission-denied') {
    throw wdrRes.reason;
  }
  return topTaken || wdrTaken;
}

async function generateUniqueFruvellaRequestNumber(): Promise<string> {
  for (let attempt = 0; attempt < 25; attempt++) {
    const candidate = `FRUVELLA-${randomSixDigitCode()}`;
    if (!(await isFruvellaRequestNumberTaken(candidate))) {
      return candidate;
    }
  }
  throw Object.assign(new Error('অনুরোধ নম্বর তৈরি করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।'), {
    status: 500,
  });
}

function parseRequestBody(options: RequestInit): any {
  if (!options.body) return {};
  if (typeof options.body === 'string') {
    try {
      return JSON.parse(options.body);
    } catch {
      return {};
    }
  }
  return options.body;
}

function toFirestoreMemberDoc(uid: string, user: UserProfile, isAdminRef = false): Record<string, any> {
  const payload: Record<string, any> = {
    uid,
    member_code: user.member_code,
    name: String(user.name || 'সদস্য').trim().slice(0, 120),
    phone: user.phone,
    role: 'member',
    status: user.status === 'suspended' ? 'suspended' : 'active',
    referral_code: user.referral_code,
    referred_by_admin: isAdminRef || Boolean(user.referred_by_admin),
    wallet_balance: Math.max(0, Number(user.wallet_balance || 0)),
    topup_wallet_balance: Math.max(0, Number(user.topup_wallet_balance || 0)),
    pending_amount: Math.max(0, Number(user.pending_amount || 0)),
    received_amount: Math.max(0, Number(user.received_amount || 0)),
    referral_bonus_total: Math.max(0, Number(user.referral_bonus_total || 0)),
    product_bonus_total: Math.max(0, Number(user.product_bonus_total || 0)),
    login_bonus_awarded: Boolean(user.login_bonus_awarded),
    is_migrated: Boolean(user.is_migrated),
    migration_verified: Boolean(user.migration_verified),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  if (user.referred_by_code && String(user.referred_by_code).trim()) {
    payload.referred_by_code = String(user.referred_by_code).trim().toUpperCase().slice(0, 32);
  }
  return payload;
}

function firestoreMemberToUserProfile(uid: string, d: Record<string, any>, fallbackId = 1): UserProfile {
  return {
    id: Number(d.id || fallbackId),
    firebase_uid: uid,
    member_code: String(d.member_code || 'FRV-200001'),
    name: String(d.name || 'সদস্য'),
    phone: String(d.phone || ''),
    role: 'member',
    status: d.status === 'suspended' ? 'suspended' : 'active',
    suspension_reason: d.suspension_reason ? String(d.suspension_reason) : null,
    referral_code: String(d.referral_code || '100001'),
    referred_by_admin: d.referred_by_admin ? 1 : 0,
    referred_by_code: d.referred_by_code ? String(d.referred_by_code) : null,
    wallet_balance: Number(d.wallet_balance || 0),
    topup_wallet_balance: Number(d.topup_wallet_balance || 0),
    pending_amount: Number(d.pending_amount || 0),
    received_amount: Number(d.received_amount || 0),
    referral_bonus_total: Number(d.referral_bonus_total || 0),
    product_bonus_total: Number(d.product_bonus_total || 0),
    referral_bonus_awarded: d.referral_bonus_awarded ? 1 : 0,
    is_migrated: d.is_migrated ? 1 : 0,
    legacy_member_id: d.legacy_member_id ? String(d.legacy_member_id) : null,
    migration_verified: d.migration_verified ? 1 : 0,
    login_bonus_awarded: d.login_bonus_awarded ? 1 : 0,
    daily_claim_slot_ms: isValidEpochSlotMs(d.daily_claim_slot_ms)
      ? Math.round(Number(d.daily_claim_slot_ms))
      : null,
    created_at:
      typeof d.createdAt?.toDate === 'function'
        ? d.createdAt.toDate().toISOString()
        : String(d.created_at || new Date().toISOString()),
  };
}

let _appSettingsCache: { ts: number; data: Record<string, string> } | null = null;
let _productsCache: { ts: number; data: Product[] } | null = null;
let _globalNoticesCache: { ts: number; data: LiveGlobalNotice[] } | null = null;
let _snapshotsCache: { ts: number; data: any[] } | null = null;
let _adminOverviewCache: { ts: number; data: any } | null = null;
const _meCache = new Map<string, { ts: number; data: any }>();
const _inFlightOrderClaims = new Map<string, Promise<any>>();

const BD_OFFSET_MS = 6 * 3600 * 1000;

export function bdDayIndex(ms: number): number {
  return Math.floor((ms + BD_OFFSET_MS) / 86_400_000);
}

export function toBangladeshDateKey(input: number | string | Date): string {
  const ms = input instanceof Date ? input.getTime() : typeof input === 'number' ? input : Date.parse(String(input || ''));
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + BD_OFFSET_MS).toISOString().slice(0, 10);
}

export function parseFirestoreTimestampMs(val: unknown): number {
  if (!val) return NaN;
  if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
  if (typeof (val as any)?.toDate === 'function') {
    const d = (val as any).toDate();
    return d instanceof Date && Number.isFinite(d.getTime()) ? d.getTime() : NaN;
  }
  if (typeof val === 'string') {
    const t = Date.parse(val);
    return Number.isFinite(t) ? t : NaN;
  }
  return NaN;
}

/**
 * Resolves the permanent daily claim anchor timestamp (in ms) for an order.
 * Option A for old orders without an explicit `claim_anchor_at`: preserves the
 * existing `first_24h_ends_at` time-of-day so no old order's countdown jumps.
 */
export function computeFixedClaimAnchorMs(opts: {
  claimAnchorMs?: unknown;
  claimAnchorAt?: unknown;
  storedFirstMs?: number;
  orderedAtMs?: number;
  createdTsMs?: number;
  firstHours?: number;
  fallbackNowMs?: number;
}): number {
  const firstIntervalMs = Math.max(1, Number(opts.firstHours || 24)) * 3600 * 1000;
  const rawMsNum = Number(opts.claimAnchorMs);
  if (Number.isFinite(rawMsNum) && rawMsNum >= 1577836800000) {
    return Math.round(rawMsNum);
  }
  const parsedAnchorAt = parseFirestoreTimestampMs(opts.claimAnchorAt);
  if (Number.isFinite(parsedAnchorAt) && parsedAnchorAt >= 1577836800000) {
    return Math.round(parsedAnchorAt);
  }
  if (Number.isFinite(opts.storedFirstMs) && (opts.storedFirstMs as number) > 0) {
    return Math.round(opts.storedFirstMs as number);
  }
  if (Number.isFinite(opts.orderedAtMs) && (opts.orderedAtMs as number) > 0) {
    return Math.round((opts.orderedAtMs as number) + firstIntervalMs);
  }
  if (Number.isFinite(opts.createdTsMs) && (opts.createdTsMs as number) > 0) {
    return Math.round((opts.createdTsMs as number) + firstIntervalMs);
  }
  return Math.round((Number.isFinite(opts.fallbackNowMs) ? (opts.fallbackNowMs as number) : Date.now()) + firstIntervalMs);
}

/**
 * Given a fixed anchor timestamp and the moment of a claim (`claimNowMs`),
 * returns the next fixed-time slot strictly after `claimNowMs` AND strictly on
 * a subsequent Bangladesh (`UTC+6`) calendar day — preventing 2 claims in 1 day.
 */
export function computeNextFixedClaimSlotMs(
  anchorMs: number,
  claimNowMs: number,
  firstHours = 24
): number {
  const intervalMs = Math.max(1, firstHours) * 3600 * 1000;
  if (!Number.isFinite(anchorMs) || !Number.isFinite(claimNowMs)) {
    return (Number.isFinite(claimNowMs) ? claimNowMs : Date.now()) + intervalMs;
  }
  let slot = anchorMs;
  if (slot <= claimNowMs) {
    const steps = Math.floor((claimNowMs - slot) / intervalMs);
    if (steps > 0) {
      slot += steps * intervalMs;
    }
  }
  const claimDay = bdDayIndex(claimNowMs);
  let guard = 0;
  while ((slot <= claimNowMs || bdDayIndex(slot) <= claimDay) && guard < 10000) {
    slot += intervalMs;
    guard++;
  }
  return Math.round(slot);
}

export interface ClaimGuardEvaluationInput {
  nowMs: number;
  firstHours: number;
  secondHours: number;
  curDays: number;
  totalDays: number;
  status: string;
  storedFirstMs: number;
  claimAnchorMs?: number;
  claimAnchorAt?: string | null;
  unifiedSlotMs?: number | null;
  createdTsMs: number;
  orderedAtMs: number;
  lastClaimTimestamps: number[];
  txExistsForNextDay: boolean;
}

export function evaluateOrderDailyClaimWindow(input: ClaimGuardEvaluationInput): {
  allowed: boolean;
  statusCode?: number;
  reason?: string;
  anchorMs: number;
  effectiveFirstEndsMs: number;
  latestClaimMs: number;
  nextFirstEndsMs: number;
  nextSecondEndsMs: number;
  todayBdKey: string;
} {
  const firstHours = Math.max(1, input.firstHours);
  const secondIntervalMs = Math.max(1, input.secondHours) * 3600 * 1000;
  const todayBdKey = toBangladeshDateKey(input.nowMs);
  const terminalStatuses = ['completed', 'cancelled', 'refunded', 'missed_window'];

  const validClaims = input.lastClaimTimestamps.filter(
    (ms) => Number.isFinite(ms) && ms > 0 && ms <= input.nowMs + 120_000
  );
  const latestClaimMs = validClaims.length > 0 ? Math.max(...validClaims) : NaN;

  const orderAnchorMs = computeFixedClaimAnchorMs({
    claimAnchorMs: input.claimAnchorMs,
    claimAnchorAt: input.claimAnchorAt,
    storedFirstMs: input.storedFirstMs,
    orderedAtMs: input.orderedAtMs,
    createdTsMs: input.createdTsMs,
    firstHours,
    fallbackNowMs: input.nowMs,
  });
  const unifiedSlotMs = isValidEpochSlotMs(input.unifiedSlotMs)
    ? Math.round(Number(input.unifiedSlotMs))
    : null;
  const anchorMs = unifiedSlotMs ?? orderAnchorMs;

  const nextDay = Math.max(1, input.curDays + 1);
  const purchaseBaseMs = resolveOrderPurchaseBaseMs({
    orderedAtMs: input.orderedAtMs,
    createdTsMs: input.createdTsMs,
    storedFirstMs: input.storedFirstMs,
    fallbackAnchorMs: orderAnchorMs,
    firstHours,
  });
  const cycleEval = evaluateFixedCycleSchedule({
    purchaseMs: purchaseBaseMs,
    latestClaimMs,
    nowMs: input.nowMs,
    daysClaimed: input.curDays,
    totalDays: input.totalDays,
    firstHours,
  });
  const effectiveFirstEndsMs =
    Number.isFinite(purchaseBaseMs) && purchaseBaseMs > 0
      ? Math.round(purchaseBaseMs + nextDay * firstHours * 3600 * 1000)
      : computeOrderDayUnlockMs({
          orderedAtMs: input.orderedAtMs,
          createdTsMs: input.createdTsMs,
          storedFirstMs: input.storedFirstMs,
          fallbackAnchorMs: orderAnchorMs,
          dayNumber: nextDay,
          firstHours,
        });
  const nextFirstEndsMs = Number.isFinite(cycleEval.nextCycleAfterClaimMs)
    ? cycleEval.nextCycleAfterClaimMs
    : computeNextUnifiedSlotAfterClaimMs(anchorMs, input.nowMs, firstHours);
  const nextSecondEndsMs = nextFirstEndsMs + secondIntervalMs;

  if (terminalStatuses.includes(input.status)) {
    return {
      allowed: false,
      statusCode: 400,
      reason: 'এই পণ্যটি ইতিমধ্যে সম্পন্ন বা বন্ধ রয়েছে।',
      anchorMs,
      effectiveFirstEndsMs,
      latestClaimMs,
      nextFirstEndsMs,
      nextSecondEndsMs,
      todayBdKey,
    };
  }
  if (input.curDays >= input.totalDays || cycleEval.blockReasonKind === 'completed') {
    return {
      allowed: false,
      statusCode: 400,
      reason: 'এই পণ্যের সব দিনের লভ্যাংশ ইতিমধ্যে গ্রহণ করা হয়েছে।',
      anchorMs,
      effectiveFirstEndsMs,
      latestClaimMs,
      nextFirstEndsMs,
      nextSecondEndsMs,
      todayBdKey,
    };
  }
  if (input.txExistsForNextDay) {
    return {
      allowed: false,
      statusCode: 409,
      reason: `এই দিনের (D${nextDay}) টাকা ইতিমধ্যেই গ্রহণ করা হয়েছে। একই দিনের টাকা দুইবার নেওয়া যাবে না।`,
      anchorMs,
      effectiveFirstEndsMs,
      latestClaimMs,
      nextFirstEndsMs,
      nextSecondEndsMs,
      todayBdKey,
    };
  }
  if (!cycleEval.canClaim) {
    const targetWaitMs = cycleEval.nextUnlockMs;
    const waitSec = Number.isFinite(targetWaitMs)
      ? Math.max(1, Math.ceil((targetWaitMs - input.nowMs) / 1000))
      : 0;
    const hh = String(Math.floor(waitSec / 3600)).padStart(2, '0');
    const mm = String(Math.floor((waitSec % 3600) / 60)).padStart(2, '0');
    const ss = String(waitSec % 60).padStart(2, '0');
    if (cycleEval.blockReasonKind === 'already_claimed_cycle') {
      return {
        allowed: false,
        statusCode: 409,
        reason: `প্রতি ২৪ ঘণ্টার চক্রে একবারই রিসিভ করা যাবে। পরবর্তী রিসিভের বাকি সময়: ${hh}:${mm}:${ss}`,
        anchorMs,
        effectiveFirstEndsMs: targetWaitMs,
        latestClaimMs,
        nextFirstEndsMs: targetWaitMs,
        nextSecondEndsMs: targetWaitMs + secondIntervalMs,
        todayBdKey,
      };
    }
    return {
      allowed: false,
      statusCode: 400,
      reason: `২৪ ঘণ্টার সময় এখনো পূর্ণ হয়নি — বাকি সময়: ${hh}:${mm}:${ss}`,
      anchorMs,
      effectiveFirstEndsMs: targetWaitMs,
      latestClaimMs,
      nextFirstEndsMs: targetWaitMs,
      nextSecondEndsMs: targetWaitMs + secondIntervalMs,
      todayBdKey,
    };
  }

  return {
    allowed: true,
    anchorMs,
    effectiveFirstEndsMs,
    latestClaimMs,
    nextFirstEndsMs,
    nextSecondEndsMs,
    todayBdKey,
  };
}

type SupportMemberStats = {
  activeOrdersCount: number;
  claimableOrdersCount: number;
  ownRechargesCount: number;
  ownRechargesTotal: number;
  ownTopupsPendingCount: number;
  ownTopupsRejectedCount: number;
  ownTopupsLatestSummary: string;
  ownWithdrawsCount: number;
  ownWithdrawsPendingCount: number;
  ownWithdrawsApprovedTotal: number;
  ownWithdrawsLatestSummary: string;
  ownRecentOrdersSummary: string;
  teamCountB: number;
  teamCountC: number;
  teamCountD: number;
  teamTotalCount: number;
};

const EMPTY_SUPPORT_MEMBER_STATS: SupportMemberStats = {
  activeOrdersCount: 0,
  claimableOrdersCount: 0,
  ownRechargesCount: 0,
  ownRechargesTotal: 0,
  ownTopupsPendingCount: 0,
  ownTopupsRejectedCount: 0,
  ownTopupsLatestSummary: '',
  ownWithdrawsCount: 0,
  ownWithdrawsPendingCount: 0,
  ownWithdrawsApprovedTotal: 0,
  ownWithdrawsLatestSummary: '',
  ownRecentOrdersSummary: '',
  teamCountB: 0,
  teamCountC: 0,
  teamCountD: 0,
  teamTotalCount: 0,
};

const _supportMemberProfileCache = new Map<string, { ts: number; data: UserProfile | null }>();
const _supportMemberStatsCache = new Map<string, { ts: number; data: SupportMemberStats }>();
const _supportTicketCache = new Map<string, { ts: number; exists: boolean; data: Record<string, any> }>();
const _supportMessagesCache = new Map<string, { ts: number; data: SupportMessage[] }>();
let _firebaseIdTokenCache: { uid: string; ts: number; token: string } | null = null;

const SETTINGS_CACHE_TTL_MS = 60_000;
const PRODUCTS_CACHE_TTL_MS = 60_000;
const GLOBAL_NOTICES_CACHE_TTL_MS = 60_000;
const SNAPSHOTS_CACHE_TTL_MS = 120_000;
const ADMIN_OVERVIEW_CACHE_TTL_MS = 20_000;
const ME_CACHE_TTL_MS = 60_000;
const SUPPORT_PROFILE_CACHE_TTL_MS = 60_000;
const SUPPORT_STATS_CACHE_TTL_MS = 30_000;
const SUPPORT_THREAD_CACHE_TTL_MS = 30_000;
const ID_TOKEN_CACHE_TTL_MS = 5 * 60_000;

export function invalidateFirebaseReadCaches(options?: {
  settings?: boolean;
  products?: boolean;
  snapshots?: boolean;
  overview?: boolean;
  uid?: string | 'all';
}) {
  if (!options) {
    _appSettingsCache = null;
    _productsCache = null;
    _globalNoticesCache = null;
    _snapshotsCache = null;
    _adminOverviewCache = null;
    _meCache.clear();
    _supportMemberProfileCache.clear();
    _supportMemberStatsCache.clear();
    _supportTicketCache.clear();
    _supportMessagesCache.clear();
    _firebaseIdTokenCache = null;
    return;
  }
  if (options.settings) {
    _appSettingsCache = null;
    _globalNoticesCache = null;
  }
  if (options.products) _productsCache = null;
  if (options.snapshots) _snapshotsCache = null;
  if (options.overview) _adminOverviewCache = null;
  if (options.uid === 'all') {
    _meCache.clear();
    _supportMemberProfileCache.clear();
    _supportMemberStatsCache.clear();
    _supportTicketCache.clear();
    _supportMessagesCache.clear();
    _firebaseIdTokenCache = null;
  } else if (options.uid) {
    _meCache.delete(options.uid);
    _supportMemberProfileCache.delete(options.uid);
    _supportMemberStatsCache.delete(options.uid);
  }
}

const _guestRateBuckets = new Map<string, number[]>();

function checkSupportActorRateLimit(actorKey: string): void {
  const now = Date.now();
  const storageKey = `fruvella_support_rate_${actorKey}`;
  let timestamps = _guestRateBuckets.get(actorKey) || [];
  try {
    if (timestamps.length === 0 && typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          timestamps = parsed.filter((n) => typeof n === 'number' && Number.isFinite(n));
        }
      }
    }
  } catch {
    // ignore storage read error
  }
  timestamps = timestamps.filter((ts) => now - ts < 60_000);
  const recent5sCount = timestamps.filter((ts) => now - ts < 5_000).length;
  if (recent5sCount >= 5 || timestamps.length >= 20) {
    throw Object.assign(
      new Error('অনেক দ্রুত মেসেজ পাঠানো হচ্ছে। অনুগ্রহ করে কয়েক সেকেন্ড অপেক্ষা করে আবার চেষ্টা করুন।'),
      { status: 429 }
    );
  }
  timestamps.push(now);
  _guestRateBuckets.set(actorKey, timestamps);
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(storageKey, JSON.stringify(timestamps));
    }
  } catch {
    // ignore storage write error
  }
}

const _guestCountedClientIds = new Map<string, number>();

function checkGuestChatRateLimit(guestId: string, clientId?: string): void {
  const now = Date.now();
  const HOUR_MS = 60 * 60 * 1000;
  const DAY_MS = 24 * 60 * 60 * 1000;
  const BURST_MS = 10_000;
  const actorKey = `guest_${String(guestId || 'anon').trim() || 'anon'}`;
  const cleanClientId = String(clientId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  const dedupKey = cleanClientId ? `${actorKey}:${cleanClientId}` : '';

  for (const [k, exp] of _guestCountedClientIds.entries()) {
    if (exp <= now) _guestCountedClientIds.delete(k);
  }
  if (dedupKey && _guestCountedClientIds.has(dedupKey)) {
    return;
  }

  const storageKey = `fruvella_support_rate_${actorKey}`;
  let timestamps = _guestRateBuckets.get(actorKey) || [];
  try {
    if (timestamps.length === 0 && typeof window !== 'undefined' && window.localStorage) {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          timestamps = parsed.filter((n) => typeof n === 'number' && Number.isFinite(n));
        }
      }
    }
  } catch {
    // ignore storage read error
  }
  timestamps = timestamps.filter((ts) => now - ts < DAY_MS);
  const burstCount = timestamps.filter((ts) => now - ts < BURST_MS).length;
  const hourCount = timestamps.filter((ts) => now - ts < HOUR_MS).length;

  if (burstCount >= 3) {
    throw Object.assign(
      new Error('খুব দ্রুত বার্তা পাঠানো হচ্ছে (১০ সেকেন্ডে সর্বোচ্চ ৩টি)। অনুগ্রহ করে কয়েক সেকেন্ড অপেক্ষা করুন।'),
      { status: 429 }
    );
  }
  if (hourCount >= 10 || timestamps.length >= 20) {
    throw Object.assign(
      new Error(
        'অতিথি হিসেবে আপনার বার্তার সীমা শেষ হয়েছে (একই ডিভাইসে ঘণ্টায় ১০টি, দিনে ২০টি)। আরও প্রশ্ন করতে বা ছবি পাঠাতে অনুগ্রহ করে লগইন করুন।'
      ),
      { status: 429 }
    );
  }

  timestamps.push(now);
  _guestRateBuckets.set(actorKey, timestamps);
  if (dedupKey) {
    _guestCountedClientIds.set(dedupKey, now + 10 * 60 * 1000);
  }
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(storageKey, JSON.stringify(timestamps));
    }
  } catch {
    // ignore storage write error
  }
}

export async function migrateGuestSupportTicketToMember(
  uid: string,
  memberProfile?: Partial<UserProfile> | null
): Promise<void> {
  if (!uid || typeof window === 'undefined' || !window.localStorage) return;
  let guestId = '';
  let guestToken = '';
  try {
    guestId = String(window.localStorage.getItem('fruvella_guest_support_id') || '').trim();
    guestToken = String(window.localStorage.getItem('fruvella_guest_token') || '').trim();
  } catch {
    return;
  }
  if (!guestId || !/^[a-zA-Z0-9_-]{8,64}$/.test(guestId)) return;

  const mergedFlagKey = `fruvella_guest_merged_${uid}_${guestId}`;
  try {
    if (window.localStorage.getItem(mergedFlagKey) === '1') {
      return;
    }
  } catch {
    // continue
  }

  const guestTicketId =
    guestToken && /^[a-zA-Z0-9_-]{16,64}$/.test(guestToken)
      ? `tkt_guest_${guestId}_${guestToken}`
      : `tkt_guest_${guestId}`;
  const memTicketId = `tkt_mem_${uid}`;
  const guestRef = doc(db, 'support_tickets', guestTicketId);
  const memRef = doc(db, 'support_tickets', memTicketId);

  const [guestSnap, guestMsgSnap] = await Promise.all([
    getDoc(guestRef).catch(() => null),
    getDocs(query(collection(db, 'support_tickets', guestTicketId, 'messages'), limit(40))).catch(() => null),
  ]);

  const guestMsgs = (guestMsgSnap?.docs || []).map((d, idx) => {
    const raw = d.data() as Record<string, any>;
    return {
      docId: d.id,
      ...raw,
      id: Number(raw.id || idx + 1),
      created_at:
        typeof raw.created_at === 'string' && raw.created_at
          ? raw.created_at
          : raw.createdAt && typeof raw.createdAt.toDate === 'function'
          ? raw.createdAt.toDate().toISOString()
          : new Date().toISOString(),
    };
  });

  const hasMeaningfulGuestMsgs = guestMsgs.some(
    (m: any) => m.sender_type === 'member' || m.sender_type === 'user' || m.sender_type === 'agent' || m.sender_type === 'guest'
  );
  if (!guestSnap?.exists() && !hasMeaningfulGuestMsgs) {
    return;
  }

  guestMsgs.sort((a: any, b: any) => {
    const ta = Date.parse(String(a.created_at || '')) || 0;
    const tb = Date.parse(String(b.created_at || '')) || 0;
    return ta !== tb ? ta - tb : Number(a.id || 0) - Number(b.id || 0);
  });

  const [memSnap, memMsgSnap] = await Promise.all([
    getDoc(memRef).catch(() => null),
    getDocs(query(collection(db, 'support_tickets', memTicketId, 'messages'), limit(40))).catch(() => null),
  ]);

  const existingMemDocIds = new Set((memMsgSnap?.docs || []).map((d) => d.id));
  const guestData = guestSnap?.exists() ? guestSnap.data() || {} : {};
  const memData = memSnap?.exists() ? memSnap.data() || {} : null;
  const nowIso = new Date().toISOString();

  const shouldCarryGuestHandoff =
    (!memData || memData.status === 'ai_active' || memData.status === 'resolved') &&
    (guestData.status === 'agent_requested' ||
      guestData.status === 'agent_active' ||
      (guestData.agent_handoff_stage && guestData.agent_handoff_stage !== 'idle'));

  if (!memData) {
    await setDoc(memRef, {
      ticket_number: `SUP-${memTicketId.slice(-8).toUpperCase()}`,
      uid,
      member_name: memberProfile?.name || 'সদস্য',
      member_code: memberProfile?.member_code || 'FRV-200001',
      problem_summary: String(guestData.problem_summary || 'সাধারণ সহায়তা').slice(0, 80),
      status: shouldCarryGuestHandoff ? guestData.status || 'ai_active' : 'ai_active',
      ai_paused: shouldCarryGuestHandoff ? Number(guestData.ai_paused || 0) : 0,
      agent_replied: shouldCarryGuestHandoff ? Number(guestData.agent_replied || 0) : 0,
      agent_handoff_stage: shouldCarryGuestHandoff ? guestData.agent_handoff_stage || 'idle' : 'idle',
      agent_handoff_details: shouldCarryGuestHandoff ? String(guestData.agent_handoff_details || '') : '',
      ...(shouldCarryGuestHandoff && guestData.agent_requested_at
        ? { agent_requested_at: guestData.agent_requested_at }
        : {}),
      wait_notice_sent: shouldCarryGuestHandoff ? Number(guestData.wait_notice_sent || 0) : 0,
      unanswered_repeat_count: Number(guestData.unanswered_repeat_count || 0),
      unread_for_agent: Number(guestData.unread_for_agent || 0),
      unread_for_member: 0,
      created_at: String(guestData.created_at || nowIso),
      updated_at: nowIso,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } else if (shouldCarryGuestHandoff) {
    await setDoc(
      memRef,
      {
        status: guestData.status || memData.status || 'ai_active',
        ai_paused: Number(guestData.ai_paused || 0),
        agent_replied: Number(guestData.agent_replied || 0),
        agent_handoff_stage: guestData.agent_handoff_stage || 'idle',
        agent_handoff_details: String(guestData.agent_handoff_details || ''),
        ...(guestData.agent_requested_at ? { agent_requested_at: guestData.agent_requested_at } : {}),
        wait_notice_sent: Number(guestData.wait_notice_sent || 0),
        updated_at: nowIso,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  }

  const nonUserGuestMsgs: Array<Record<string, any>> = [];
  for (const m of guestMsgs as Array<Record<string, any>>) {
    const migDocId = `mig_${guestId}_${String(m.doc_id || m.docId || m.id).replace(/[^a-zA-Z0-9_-]/g, '')}`.slice(0, 100);
    if (existingMemDocIds.has(migDocId)) continue;
    const origSender = String(m.sender_type || 'ai');
    const isClientUserMsg = origSender === 'user' || origSender === 'member' || origSender === 'guest';
    if (!isClientUserMsg) {
      nonUserGuestMsgs.push({ ...m, _migDocId: migDocId });
      continue;
    }
    const payload: Record<string, any> = {
      id: Number(m.id || Date.now()),
      doc_id: migDocId,
      ticket_id: 1,
      sender_type: 'user',
      sender_name: memberProfile?.name || String(m.sender_name || 'সদস্য'),
      content: String(m.content || '').slice(0, 4000),
      ...(m.media_url ? { media_url: m.media_url } : {}),
      ...(m.media_type ? { media_type: m.media_type } : {}),
      ...(m.media_name ? { media_name: m.media_name } : {}),
      ...(m.action_type ? { action_type: m.action_type } : {}),
      is_unanswered_by_ai: Number(m.is_unanswered_by_ai || 0),
      is_archived: 0,
      is_hidden: 0,
      created_at: String(m.created_at || nowIso),
      createdAt: serverTimestamp(),
    };
    await setDoc(doc(db, 'support_tickets', memTicketId, 'messages', migDocId), payload).catch(() => {});
  }
  if (nonUserGuestMsgs.length > 0) {
    const idToken = await auth.currentUser?.getIdToken().catch(() => null);
    const serverMigRes = await callServerPersistSystemMessage({
      ticketId: memTicketId,
      kind: 'migrate_from_guest',
      isGuest: false,
      guestSessionId: guestId,
      guestToken,
      firebaseIdToken: idToken,
    }).catch(() => null);
    if (!serverMigRes?.ok) {
      for (const m of nonUserGuestMsgs) {
        const origSender = String(m.sender_type || 'ai');
        const safeSender: 'ai' | 'system' = origSender === 'ai' ? 'ai' : 'system';
        await persistSupportMessageClientFallback({
          ticketId: memTicketId,
          msgId: String(m._migDocId),
          senderType: safeSender,
          senderName: String(m.sender_name || (safeSender === 'ai' ? 'FRUVELLA AI সহায়ক' : 'সিস্টেম')),
          content: String(m.content || ''),
          actionType: m.action_type || null,
          navTarget: m.nav_target || null,
          unanswered: Number(m.is_unanswered_by_ai || 0),
          createdAtIso: String(m.created_at || nowIso),
          idNum: Number(m.id || Date.now()),
        });
      }
    }
  }

  _supportTicketCache.delete(memTicketId);
  _supportMessagesCache.delete(memTicketId);

  try {
    window.localStorage.setItem(mergedFlagKey, '1');
    window.localStorage.removeItem('fruvella_guest_support_id');
  } catch {
    // ignore
  }
}

async function persistSupportMessageClientFallback(opts: {
  ticketId: string;
  msgId: string;
  senderType: 'ai' | 'system';
  senderName: string;
  content: string;
  actionType?: string | null;
  navTarget?: string | null;
  unanswered?: number;
  guestToken?: string | null;
  createdAtIso?: string;
  idNum?: number;
}): Promise<boolean> {
  const safeMsgId = String(opts.msgId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
  if (!opts.ticketId || !safeMsgId || !String(opts.content || '').trim()) return false;
  const msgRef = doc(db, 'support_tickets', opts.ticketId, 'messages', safeMsgId);
  const nowIso = opts.createdAtIso || new Date().toISOString();
  try {
    await setDoc(msgRef, {
      id: Number(opts.idNum || Date.now()),
      doc_id: safeMsgId,
      ticket_id: 1,
      sender_type: opts.senderType,
      sender_name: String(
        opts.senderName || (opts.senderType === 'system' ? 'সিস্টেম' : 'FRUVELLA AI সহায়ক')
      ).slice(0, 80),
      content: String(opts.content || '').slice(0, 4000),
      ...(opts.actionType ? { action_type: String(opts.actionType).slice(0, 64) } : {}),
      ...(opts.navTarget ? { nav_target: String(opts.navTarget).slice(0, 64) } : {}),
      ...(opts.guestToken ? { guest_token: String(opts.guestToken).slice(0, 128) } : {}),
      is_unanswered_by_ai: Number(opts.unanswered || 0),
      is_archived: 0,
      is_hidden: 0,
      created_at: nowIso,
      createdAt: serverTimestamp(),
    });
    return true;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      try {
        const existing = await getDoc(msgRef);
        if (existing.exists()) return true;
      } catch {
        // ignore verification read error
      }
    }
    console.warn('[support-persist] client fallback message write failed', {
      ticketId: opts.ticketId,
      msgId: safeMsgId,
      code: err?.code,
      message: String(err?.message || '').slice(0, 140),
    });
    return false;
  }
}

async function persistAiReplyWithFallback(opts: {
  ticketId: string;
  msgId: string;
  content: string;
  topicKey?: string;
  actionType?: string | null;
  navTarget?: string | null;
  unanswered?: number;
  createdAtIso?: string;
  isGuest?: boolean;
  guestSessionId?: string | null;
  guestToken?: string | null;
  firebaseIdToken?: string | null;
  idNum?: number;
}): Promise<boolean> {
  const srvRes = await callServerPersistAiReply({
    ticketId: opts.ticketId,
    msgId: opts.msgId,
    content: opts.content,
    topicKey: opts.topicKey,
    actionType: opts.actionType,
    navTarget: opts.navTarget,
    unanswered: opts.unanswered,
    createdAtIso: opts.createdAtIso,
    isGuest: opts.isGuest,
    guestSessionId: opts.guestSessionId,
    guestToken: opts.guestToken,
    firebaseIdToken: opts.firebaseIdToken,
  }).catch(() => null);
  if (srvRes?.ok && srvRes?.msgId) return true;
  return persistSupportMessageClientFallback({
    ticketId: opts.ticketId,
    msgId: opts.msgId,
    senderType: 'ai',
    senderName: 'FRUVELLA AI সহায়ক',
    content: sanitizeSecretContent(opts.content),
    actionType: opts.actionType,
    navTarget: opts.navTarget,
    unanswered: opts.unanswered,
    guestToken: opts.isGuest ? opts.guestToken : null,
    createdAtIso: opts.createdAtIso,
    idNum: opts.idNum,
  });
}

async function persistSystemMessageWithFallback(opts: {
  ticketId: string;
  msgId: string;
  kind: 'welcome' | 'handoff_done' | 'agent_busy' | 'resolved_system' | 'promo';
  fallbackContent: string;
  fallbackSenderType?: 'ai' | 'system';
  fallbackActionType?: string | null;
  isGuest?: boolean;
  guestSessionId?: string | null;
  guestToken?: string | null;
  firebaseIdToken?: string | null;
  createdAtIso?: string;
}): Promise<boolean> {
  const srvRes = await callServerPersistSystemMessage({
    ticketId: opts.ticketId,
    msgId: opts.msgId,
    kind: opts.kind,
    isGuest: opts.isGuest,
    guestSessionId: opts.guestSessionId,
    guestToken: opts.guestToken,
    firebaseIdToken: opts.firebaseIdToken,
  }).catch(() => null);
  if (srvRes?.ok) return true;
  if (!opts.fallbackContent.trim()) return false;
  const senderType = opts.fallbackSenderType || (opts.kind === 'resolved_system' ? 'system' : 'ai');
  return persistSupportMessageClientFallback({
    ticketId: opts.ticketId,
    msgId: opts.msgId,
    senderType,
    senderName: senderType === 'system' ? 'সিস্টেম' : 'FRUVELLA AI সহায়ক',
    content: opts.fallbackContent,
    actionType: opts.fallbackActionType ?? (opts.kind === 'promo' ? 'app_telegram_cta' : null),
    guestToken: opts.isGuest ? opts.guestToken : null,
    createdAtIso: opts.createdAtIso,
  });
}

async function getCachedFirebaseIdToken(cur: NonNullable<typeof auth.currentUser>): Promise<string | null> {
  if (
    _firebaseIdTokenCache &&
    _firebaseIdTokenCache.uid === cur.uid &&
    Date.now() - _firebaseIdTokenCache.ts < ID_TOKEN_CACHE_TTL_MS
  ) {
    return _firebaseIdTokenCache.token;
  }
  try {
    const token = await cur.getIdToken();
    if (token) {
      _firebaseIdTokenCache = { uid: cur.uid, ts: Date.now(), token };
    }
    return token || null;
  } catch {
    return null;
  }
}

async function loadSupportMemberProfileCached(uid: string, forceRefresh = false): Promise<UserProfile | null> {
  const cached = _supportMemberProfileCache.get(uid);
  if (!forceRefresh && cached && Date.now() - cached.ts < SUPPORT_PROFILE_CACHE_TTL_MS) {
    return cached.data;
  }
  try {
    const memSnap = await getDoc(doc(db, 'members', uid));
    const profile = memSnap.exists()
      ? firestoreMemberToUserProfile(uid, memSnap.data() as Record<string, any>)
      : null;
    _supportMemberProfileCache.set(uid, { ts: Date.now(), data: profile });
    return profile;
  } catch {
    return cached?.data ?? null;
  }
}

async function loadSupportMemberStatsCached(uid: string, forceRefresh = false): Promise<SupportMemberStats> {
  const cached = _supportMemberStatsCache.get(uid);
  if (!forceRefresh && cached && Date.now() - cached.ts < SUPPORT_STATS_CACHE_TTL_MS) {
    return cached.data;
  }
  const toStatusBn = (st: string) => {
    const s = st.toLowerCase();
    if (s === 'approved' || s === 'completed' || s === 'claimed') return 'অনুমোদিত/সম্পন্ন';
    if (s === 'pending') return 'অপেক্ষমাণ';
    if (s === 'rejected' || s === 'cancelled') return 'বাতিল';
    if (s === 'claim_window_open') return 'ক্লেইম খোলা';
    if (s === 'waiting_24h' || s === 'active') return 'চলমান';
    return s || 'অজানা';
  };
  try {
    const [ordSnap, topSnap, wdSnap, teamSnap] = await Promise.all([
      getDocs(query(collection(db, 'orders'), where('uid', '==', uid), limit(100))).catch(() => null),
      getDocs(query(collection(db, 'topup_requests'), where('uid', '==', uid), limit(200))).catch(() => null),
      getDocs(query(collection(db, 'withdraw_requests'), where('uid', '==', uid), limit(100))).catch(() => null),
      getDocs(query(collection(db, 'members', uid, 'team_members'), limit(500))).catch(() => null),
    ]);
    let activeOrdersCount = 0;
    let claimableOrdersCount = 0;
    const orderItems: Array<{ ts: number; text: string }> = [];
    if (ordSnap) {
      for (const d of ordSnap.docs) {
        const od = d.data() || {};
        const st = String(od.status || '');
        if (st === 'waiting_24h' || st === 'claim_window_open' || st === 'active') activeOrdersCount++;
        if (st === 'claim_window_open') claimableOrdersCount++;
        const prodLabel = String(od.product_name_bn || od.product_name || od.product_slug || 'পণ্য').slice(0, 40);
        const price = Number(od.price || od.amount || 0);
        const ts = Date.parse(String(od.created_at || od.purchased_at || '')) || 0;
        orderItems.push({ ts, text: `${prodLabel} (${price} টাকা, ${toStatusBn(st)})` });
      }
    }
    orderItems.sort((a, b) => b.ts - a.ts);
    const ownRecentOrdersSummary = orderItems.slice(0, 5).map((x) => x.text).join('; ');

    let ownRechargesCount = 0;
    let ownRechargesTotal = 0;
    let ownTopupsPendingCount = 0;
    let ownTopupsRejectedCount = 0;
    const topupItems: Array<{ ts: number; text: string }> = [];
    if (topSnap) {
      for (const td of topSnap.docs) {
        const tData = td.data() || {};
        const st = String(tData.status || '');
        const amt = Number(tData.amount || 0);
        if (st === 'approved') {
          ownRechargesCount++;
          ownRechargesTotal += amt;
        } else if (st === 'pending') {
          ownTopupsPendingCount++;
        } else if (st === 'rejected') {
          ownTopupsRejectedCount++;
        }
        const ts = Date.parse(String(tData.created_at || '')) || 0;
        topupItems.push({ ts, text: `${amt} টাকা (${toStatusBn(st)})` });
      }
    }
    topupItems.sort((a, b) => b.ts - a.ts);
    const ownTopupsLatestSummary = topupItems.slice(0, 3).map((x) => x.text).join(', ');
    ownRechargesTotal = Math.round(ownRechargesTotal * 100) / 100;

    let ownWithdrawsCount = 0;
    let ownWithdrawsPendingCount = 0;
    let ownWithdrawsApprovedTotal = 0;
    const withdrawItems: Array<{ ts: number; text: string }> = [];
    if (wdSnap) {
      for (const wd of wdSnap.docs) {
        const wData = wd.data() || {};
        const st = String(wData.status || '');
        const amt = Number(wData.amount || 0);
        ownWithdrawsCount++;
        if (st === 'pending') ownWithdrawsPendingCount++;
        if (st === 'approved') ownWithdrawsApprovedTotal += amt;
        const ts = Date.parse(String(wData.created_at || '')) || 0;
        withdrawItems.push({ ts, text: `${amt} টাকা (${toStatusBn(st)})` });
      }
    }
    withdrawItems.sort((a, b) => b.ts - a.ts);
    const ownWithdrawsLatestSummary = withdrawItems.slice(0, 3).map((x) => x.text).join(', ');
    ownWithdrawsApprovedTotal = Math.round(ownWithdrawsApprovedTotal * 100) / 100;

    let teamCountB = 0;
    let teamCountC = 0;
    let teamCountD = 0;
    if (teamSnap) {
      const seenB = new Set<string>();
      const seenC = new Set<string>();
      const seenD = new Set<string>();
      for (const td of teamSnap.docs) {
        const tData = td.data() || {};
        const childUid = String(tData.child_uid || td.id || '').trim();
        if (!childUid || childUid === uid) continue;
        const rawTier = String(tData.tier || 'B').trim().toUpperCase();
        if (rawTier === 'C') seenC.add(childUid);
        else if (rawTier === 'D') seenD.add(childUid);
        else seenB.add(childUid);
      }
      teamCountB = seenB.size;
      teamCountC = seenC.size;
      teamCountD = seenD.size;
    }

    const result: SupportMemberStats = {
      activeOrdersCount,
      claimableOrdersCount,
      ownRechargesCount,
      ownRechargesTotal,
      ownTopupsPendingCount,
      ownTopupsRejectedCount,
      ownTopupsLatestSummary,
      ownWithdrawsCount,
      ownWithdrawsPendingCount,
      ownWithdrawsApprovedTotal,
      ownWithdrawsLatestSummary,
      ownRecentOrdersSummary,
      teamCountB,
      teamCountC,
      teamCountD,
      teamTotalCount: teamCountB + teamCountC + teamCountD,
    };
    _supportMemberStatsCache.set(uid, { ts: Date.now(), data: result });
    return result;
  } catch {
    return cached?.data ?? { ...EMPTY_SUPPORT_MEMBER_STATS };
  }
}

export function warmPublicAiCaches(): void {
  void Promise.allSettled([
    loadMergedAppSettings(),
    loadSortedProducts(),
  ]);
}

export function warmSupportAiCaches(isGuest: boolean): void {
  const cur = auth.currentUser;
  const tasks: Array<Promise<unknown>> = [
    loadMergedAppSettings(),
    loadSortedProducts(),
  ];
  if (!isGuest && cur) {
    tasks.push(
      loadPublishedGlobalNoticesForAi(),
      loadSupportMemberProfileCached(cur.uid),
      loadSupportMemberStatsCached(cur.uid),
      getCachedFirebaseIdToken(cur)
    );
  }
  void Promise.allSettled(tasks);
}

async function loadPublishedGlobalNoticesForAi(forceRefresh = false): Promise<LiveGlobalNotice[]> {
  if (!auth.currentUser) return [];
  if (!forceRefresh && _globalNoticesCache && Date.now() - _globalNoticesCache.ts < GLOBAL_NOTICES_CACHE_TTL_MS) {
    return _globalNoticesCache.data;
  }
  try {
    const snap = await getDocs(query(collection(db, 'notifications'), where('uid', '==', null), limit(6)));
    const items = snap.docs
      .map((d) => {
        const nd = d.data() || {};
        const createdAt =
          typeof nd.createdAt?.toDate === 'function'
            ? nd.createdAt.toDate().toISOString()
            : String(nd.created_at || '');
        return {
          title: String(nd.title_bn || '').trim().slice(0, 120),
          message: String(nd.body_bn || '').trim().slice(0, 400),
          createdAt,
        };
      })
      .filter((n) => n.title || n.message)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, 6);
    _globalNoticesCache = { ts: Date.now(), data: items };
    return items;
  } catch {
    return [];
  }
}

async function loadMergedAppSettings(forceRefresh = false): Promise<Record<string, string>> {
  if (!forceRefresh && _appSettingsCache && Date.now() - _appSettingsCache.ts < SETTINGS_CACHE_TTL_MS) {
    return { ..._appSettingsCache.data };
  }
  const settings: Record<string, string> = { ...DEFAULT_APP_SETTINGS };
  try {
    const [appSnap, paySnap, maintSnap] = await Promise.all([
      getDoc(doc(db, 'public_config', 'app_settings')).catch(() => null),
      getDoc(doc(db, 'public_config', 'payment_channels')).catch(() => null),
      getDoc(doc(db, 'public_config', 'maintenance')).catch(() => null),
    ]);

    if (appSnap?.exists()) {
      const d = appSnap.data();
      for (const [k, v] of Object.entries(d)) {
        if (k === 'updatedAt' || k === 'updatedByUid' || v === undefined || v === null) continue;
        settings[k] = Array.isArray(v) ? JSON.stringify(v) : typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v);
      }
    }
    if (paySnap?.exists()) {
      const pd = paySnap.data();
      settings.bkash_enabled = pd.bkash_enabled !== false ? 'true' : 'false';
      settings.nagad_enabled = pd.nagad_enabled !== false ? 'true' : 'false';
      settings.bkash_selection_mode = pd.bkash_selection_mode === 'primary' ? 'primary' : 'rotate';
      settings.nagad_selection_mode = pd.nagad_selection_mode === 'primary' ? 'primary' : 'rotate';
      if (Array.isArray(pd.bkash_entries)) {
        settings.bkash_merchants_config = JSON.stringify(pd.bkash_entries);
        settings.bkash_merchants_list = JSON.stringify(pd.bkash_entries.map((e: any) => e.number));
        const primaryBk = pd.bkash_entries.find((e: any) => e.enabled && e.isPrimary) || pd.bkash_entries.find((e: any) => e.enabled) || pd.bkash_entries[0];
        if (primaryBk?.number) settings.bkash_merchant = primaryBk.number;
      }
      if (Array.isArray(pd.nagad_entries)) {
        settings.nagad_merchants_config = JSON.stringify(pd.nagad_entries);
        settings.nagad_merchants_list = JSON.stringify(pd.nagad_entries.map((e: any) => e.number));
        const primaryNg = pd.nagad_entries.find((e: any) => e.enabled && e.isPrimary) || pd.nagad_entries.find((e: any) => e.enabled) || pd.nagad_entries[0];
        if (primaryNg?.number) settings.nagad_merchant = primaryNg.number;
      }
      if (pd.config_version) {
        const payVer = Number(pd.config_version || 0);
        const appVer = Number(settings.config_version || 0);
        if (payVer > appVer) settings.config_version = String(pd.config_version);
      }
    }
    if (maintSnap?.exists()) {
      const md = maintSnap.data();
      settings.maintenance_mode = md.maintenance_mode === true ? 'true' : 'false';
      if (md.maintenance_message) settings.maintenance_message = String(md.maintenance_message);
    }
  } catch {
    // keep defaults
  }
  _appSettingsCache = { ts: Date.now(), data: { ...settings } };
  return settings;
}

function parseOptTierBonusAmt(val: unknown): number | null {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(Math.min(1000000, n) * 100) / 100;
}

async function syncReferralBalanceAfterViaServer(
  orderNumber: string,
  txNumbers: string[]
): Promise<void> {
  const cleanList = Array.from(new Set(txNumbers.map((s) => String(s || '').trim()).filter(Boolean)));
  if (!cleanList.length) return;
  try {
    const cur = auth.currentUser;
    if (!cur) return;
    const idToken = await cur.getIdToken();
    const bases = await resolveExpressSyncBaseUrls();
    for (const base of bases) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      try {
        const res = await fetch(`${base}/api/internal/referral-balance-after`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
          body: JSON.stringify({ orderNumber, txNumbers: cleanList }),
          signal: controller.signal,
        });
        if (res.ok) return;
      } catch {
        // try next base URL
      } finally {
        clearTimeout(timer);
      }
    }
  } catch {
    // non-fatal best-effort sync
  }
}

interface PendingMultiTierBonusItem {
  tier: 'B' | 'C' | 'D';
  uplineUid: string;
  txNum: string;
  claimId: string;
  bonus: number;
  baseAmount: number;
  basis: 'daily_return' | 'total_return' | 'product_price';
  dayNumber: number;
  productSlug: string;
  orderNumber: string;
  useFixed: boolean;
  pct: number;
  rateLabel: string;
  descriptionBn: string;
  notifTitleBn: string;
  notifBodyBn: string;
}

async function resolveMultiTierReferralBonusPlan(opts: {
  buyerUid: string;
  buyerName: string;
  buyerRefCode: string;
  buyerReferredByAdmin?: boolean | number;
  orderNumber: string;
  productSlug: string;
  productNameBn: string;
  productPrice: number;
  productData?: Record<string, any> | null;
  basis: 'daily_return' | 'total_return' | 'product_price';
  baseAmount: number;
  dayNumber: number;
  totalDays: number;
  liveSettings: Record<string, string>;
}): Promise<PendingMultiTierBonusItem[]> {
  if (opts.liveSettings.referral_bonus_enabled === 'false') return [];
  const minProdPrice = Math.max(0, Number(opts.liveSettings.referral_min_product_price || '0') || 0);
  if (opts.productPrice < minProdPrice || opts.baseAmount <= 0) return [];

  const cleanRefCode = String(opts.buyerRefCode || '').trim().toUpperCase();
  if (
    !cleanRefCode ||
    cleanRefCode.startsWith('ADM-') ||
    opts.buyerReferredByAdmin === true ||
    opts.buyerReferredByAdmin === 1 ||
    !opts.productSlug
  ) {
    return [];
  }

  let bPct = Number(opts.liveSettings.referral_tier_b_percent ?? '9') || 0;
  let cPct = Number(opts.liveSettings.referral_tier_c_percent ?? '6') || 0;
  let dPct = Number(opts.liveSettings.referral_tier_d_percent ?? '3') || 0;
  if (bPct === 15) bPct = 9;
  if (cPct === 7) cPct = 6;
  if (dPct === 4) dPct = 3;
  const tierPercents: [number, number, number] = [
    Math.max(0, Math.min(100, bPct)),
    Math.max(0, Math.min(100, cPct)),
    Math.max(0, Math.min(100, dPct)),
  ];
  const tierFixedSettings: [number | null, number | null, number | null] = [
    parseOptTierBonusAmt(opts.liveSettings.referral_tier_b_amount),
    parseOptTierBonusAmt(opts.liveSettings.referral_tier_c_amount),
    parseOptTierBonusAmt(opts.liveSettings.referral_tier_d_amount),
  ];
  const pd = opts.productData || {};
  const prodTierOverrides: [number | null, number | null, number | null] = [
    parseOptTierBonusAmt(pd.tier_b_bonus ?? pd.b_bonus),
    parseOptTierBonusAmt(pd.tier_c_bonus ?? pd.c_bonus),
    parseOptTierBonusAmt(pd.tier_d_bonus ?? pd.d_bonus),
  ];

  const tiers: Array<'B' | 'C' | 'D'> = ['B', 'C', 'D'];
  const visitedUids = new Set<string>([opts.buyerUid]);
  let currCode = cleanRefCode;
  const suffix = opts.dayNumber > 0 ? `D${opts.dayNumber}` : 'ORD';
  const daySuffixLabel = opts.dayNumber > 0 ? ` · দিন ${opts.dayNumber}/${opts.totalDays}` : '';
  const plan: PendingMultiTierBonusItem[] = [];

  for (let idx = 0; idx < tiers.length; idx++) {
    const tier = tiers[idx];
    if (!currCode || !/^[a-zA-Z0-9_\-]+$/.test(currCode)) break;

    const idxSnap = await getDoc(doc(db, 'member_referral_index', currCode)).catch(() => null);
    if (!idxSnap?.exists()) break;
    const idxData = idxSnap.data() as Record<string, any>;
    const uplineUid = String(idxData.uid || '').trim();
    if (!uplineUid || visitedUids.has(uplineUid)) break;
    visitedUids.add(uplineUid);
    currCode = String(idxData.parent_ref_code || '').trim().toUpperCase();

    const prodFixed = prodTierOverrides[idx];
    const fixedAmt = prodFixed !== null ? prodFixed : tierFixedSettings[idx];
    const useFixed = fixedAmt !== null;
    const pct = tierPercents[idx];
    if (useFixed && fixedAmt <= 0) continue;
    if (!useFixed && pct <= 0) continue;

    const bonus = useFixed
      ? Math.round(fixedAmt * 100) / 100
      : Math.round(opts.baseAmount * (pct / 100) * 100) / 100;
    if (!Number.isFinite(bonus) || bonus <= 0 || bonus > 100000) continue;

    const txNum = `RF${tier}_${opts.orderNumber}_${suffix}`;
    const claimId = `MTR_${txNum}`;
    const existingClaim = await getDoc(doc(db, 'multi_tier_referral_claims', claimId)).catch(() => null);
    if (existingClaim?.exists()) continue;

    const rateLabel = useFixed ? `নির্ধারিত ৳${bonus}` : `${pct}%`;
    plan.push({
      tier,
      uplineUid,
      txNum,
      claimId,
      bonus,
      baseAmount: Math.round(opts.baseAmount * 100) / 100,
      basis: opts.basis,
      dayNumber: opts.dayNumber,
      productSlug: opts.productSlug,
      orderNumber: opts.orderNumber,
      useFixed,
      pct,
      rateLabel,
      descriptionBn: `${tier} স্তর (${rateLabel}) বোনাস — ${opts.buyerName} (${opts.productNameBn})${daySuffixLabel}`,
      notifTitleBn: `${tier} স্তর রেফার বোনাস যুক্ত হয়েছে`,
      notifBodyBn: useFixed
        ? `আপনার ${tier} স্তরের সদস্য ${opts.buyerName}-এর "${opts.productNameBn}" থেকে নির্ধারিত ৳${bonus} আপনার ওয়ালেটে যুক্ত হয়েছে।`
        : `আপনার ${tier} স্তরের সদস্য ${opts.buyerName}-এর "${opts.productNameBn}" থেকে ${pct}% হিসেবে ৳${bonus} আপনার ওয়ালেটে যুক্ত হয়েছে।`,
    });
  }

  return plan;
}

async function distributeMultiTierReferralBonusFirestore(opts: {
  buyerUid: string;
  buyerName: string;
  buyerRefCode: string;
  buyerReferredByAdmin?: boolean | number;
  orderNumber: string;
  productSlug: string;
  productNameBn: string;
  productPrice: number;
  productData?: Record<string, any> | null;
  basis: 'daily_return' | 'total_return' | 'product_price';
  baseAmount: number;
  dayNumber: number;
  totalDays: number;
  nowIso: string;
  liveSettings: Record<string, string>;
}): Promise<string[]> {
  const plan = await resolveMultiTierReferralBonusPlan(opts);
  const createdTxNums: string[] = [];

  for (const item of plan) {
    try {
      const claimRef = doc(db, 'multi_tier_referral_claims', item.claimId);
      const batch = writeBatch(db);
      batch.set(claimRef, {
        claim_id: item.claimId,
        buyer_uid: opts.buyerUid,
        upline_uid: item.uplineUid,
        tier: item.tier,
        order_number: item.orderNumber,
        product_slug: item.productSlug,
        day_number: item.dayNumber,
        basis: item.basis,
        base_amount: item.baseAmount,
        amount: item.bonus,
        tx_number: item.txNum,
        createdAt: serverTimestamp(),
      });
      batch.update(doc(db, 'members', item.uplineUid), {
        wallet_balance: increment(item.bonus),
        referral_bonus_total: increment(item.bonus),
        last_multi_tier_claim_id: item.claimId,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'transactions', item.txNum), {
        tx_number: item.txNum,
        uid: item.uplineUid,
        type: 'referral_bonus',
        amount: item.bonus,
        balance_after: null,
        status: 'completed',
        reference_id: item.orderNumber,
        description_bn: item.descriptionBn,
        created_at: opts.nowIso,
        createdAt: serverTimestamp(),
      });
      batch.set(doc(db, 'notifications', `notif_${item.claimId}`), {
        uid: item.uplineUid,
        title_bn: item.notifTitleBn,
        body_bn: item.notifBodyBn,
        category: 'notice',
        created_at: opts.nowIso,
        createdAt: serverTimestamp(),
      });
      await batch.commit();
      createdTxNums.push(item.txNum);
    } catch (err: any) {
      // Rules intentionally reject suspended uplines or uplines missing required product eligibility
      console.warn(`Multi-tier ${item.tier} referral skipped (${item.claimId}):`, err?.code || err?.message || err);
    }
  }

  return createdTxNums;
}

export function resolveOrderProductMatch(
  catalog: Product[],
  rawProductId: unknown,
  rawProductSlug?: unknown,
  rawProductNameBn?: unknown
): Product | undefined {
  const cleanSlug = typeof rawProductSlug === 'string' ? rawProductSlug.trim() : '';
  if (cleanSlug) {
    const bySlug = catalog.find((p) => String(p.slug || '').trim() === cleanSlug);
    if (bySlug) return bySlug;
  }
  const rawIdStr = String(rawProductId ?? '').trim();
  if (rawIdStr) {
    const byIdAsSlug = catalog.find((p) => String(p.slug || '').trim() === rawIdStr);
    if (byIdAsSlug) return byIdAsSlug;
    const numericId = Number(rawProductId);
    if (Number.isFinite(numericId) && numericId > 0) {
      const byId = catalog.find((p) => Number(p.id) === numericId);
      if (byId) return byId;
    }
  }
  const cleanName = String(rawProductNameBn ?? '').trim();
  if (cleanName) {
    const byName = catalog.filter((p) => String(p.name_bn || '').trim() === cleanName);
    if (byName.length === 1) return byName[0];
  }
  return undefined;
}

function sortAndIndexProducts(list: Product[]): Product[] {
  const active = list
    .filter((p) => normalizeProductActiveFlag(p) === 1)
    .sort(
      (a, b) =>
        Number(a.price) - Number(b.price) ||
        Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999) ||
        Number(a.id ?? 0) - Number(b.id ?? 0) ||
        String(a.slug || '').localeCompare(String(b.slug || ''))
    )
    .map((p, idx) => ({ ...p, is_active: 1, sort_order: idx + 1 }));
  const inactive = list
    .filter((p) => normalizeProductActiveFlag(p) === 0)
    .map((p) => ({ ...p, is_active: 0, sort_order: 9999 }));
  return [...active, ...inactive];
}

async function loadSortedProducts(forceRefresh = false): Promise<Product[]> {
  if (!forceRefresh && _productsCache && Date.now() - _productsCache.ts < PRODUCTS_CACHE_TTL_MS) {
    return _productsCache.data;
  }
  let products: Product[] = [];
  try {
    const pSnap = await getDocs(collection(db, 'products'));
    if (!pSnap.empty) {
      products = pSnap.docs.map((d, i) => {
        const raw = d.data() as Record<string, any>;
        const resolvedSlug = String(raw.slug || d.id || `fruit_${i + 1}`).trim();
        return {
          ...raw,
          slug: resolvedSlug,
          id: Number(raw.id || i + 1),
          is_active: normalizeProductActiveFlag(raw),
          sort_order: Number(raw.sort_order ?? i + 1),
        } as Product;
      });
    }
  } catch {
    // fallback
  }
  if (products.length === 0) {
    products = [...STATIC_PRODUCTS];
  }
  const sorted = sortAndIndexProducts(products);
  _productsCache = { ts: Date.now(), data: sorted };
  return sorted;
}

function formatProductsSummaryForAi(products: Product[]): string {
  const active = products.filter((p) => normalizeProductActiveFlag(p) === 1);
  const list = active.length > 0 ? active : products;
  if (list.length === 0) return 'পণ্য তালিকা এই মুহূর্তে পাওয়া যাচ্ছে না';
  return list.map((p) => formatRichProductSummaryLine(p)).join('\n');
}

function normalizeNameClient(name: unknown): string {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

async function computePhoneNameHash(phone: string, name: string): Promise<string> {
  return sha256Hex(`${phone}:${normalizeNameClient(name)}`);
}

async function checkFirestoreOtpRateBlock(uid: string): Promise<{
  blocked: boolean;
  error?: string;
}> {
  if (!uid) return { blocked: false };
  try {
    const snap = await getDoc(doc(db, 'otp_rate_limits', uid));
    if (!snap.exists()) return { blocked: false };
    const data = snap.data() as Record<string, any>;
    const blockedUntilMs =
      typeof data.blocked_until_ms === 'number' && Number.isFinite(data.blocked_until_ms)
        ? data.blocked_until_ms
        : data.blocked_until
        ? new Date(String(data.blocked_until)).getTime()
        : 0;
    if (Number.isFinite(blockedUntilMs) && blockedUntilMs > Date.now()) {
      const remainingMinutes = Math.max(1, Math.ceil((blockedUntilMs - Date.now()) / 60000));
      return {
        blocked: true,
        error: `পরপর ৩ বার ভুল OTP দেওয়ায় ১০ মিনিটের জন্য OTP ব্লক করা হয়েছে। অনুগ্রহ করে প্রায় ${remainingMinutes} মিনিট পর আবার চেষ্টা করুন।`,
      };
    }
    if (blockedUntilMs > 0 && blockedUntilMs <= Date.now()) {
      await setDoc(doc(db, 'otp_rate_limits', uid), {
        uid,
        phone: data.phone || null,
        consecutive_failures: 0,
        blocked_until: null,
        blocked_until_ms: null,
        updated_at: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }
  } catch {
    // ignore read error cleanly
  }
  return { blocked: false };
}

async function recordFirestoreOtpFailure(uid: string, phone: string): Promise<{
  consecutiveFailures: number;
  remainingAttempts: number;
  blocked: boolean;
}> {
  const ref = doc(db, 'otp_rate_limits', uid);
  const nowIso = new Date().toISOString();
  try {
    const snap = await getDoc(ref);
    const prev = snap.exists() ? (snap.data() as Record<string, any>) : null;
    const prevBlockedMs =
      typeof prev?.blocked_until_ms === 'number' && Number.isFinite(prev.blocked_until_ms)
        ? prev.blocked_until_ms
        : prev?.blocked_until
        ? new Date(String(prev.blocked_until)).getTime()
        : 0;
    const expired = prevBlockedMs > 0 && prevBlockedMs <= Date.now();
    const nextFailures = Math.min(3, (expired ? 0 : Number(prev?.consecutive_failures || 0)) + 1);
    const blocked = nextFailures >= 3;
    const blockedUntilMs = blocked ? Date.now() + 10 * 60 * 1000 : null;
    const blockedUntil = blockedUntilMs ? new Date(blockedUntilMs).toISOString() : null;
    await setDoc(ref, {
      uid,
      phone,
      consecutive_failures: nextFailures,
      blocked_until: blockedUntil,
      blocked_until_ms: blockedUntilMs,
      updated_at: nowIso,
      updatedAt: serverTimestamp(),
    });
    return {
      consecutiveFailures: nextFailures,
      remainingAttempts: Math.max(0, 3 - nextFailures),
      blocked,
    };
  } catch {
    return { consecutiveFailures: 1, remainingAttempts: 2, blocked: false };
  }
}

async function clearFirestoreOtpRateBlock(uid: string, phone: string): Promise<void> {
  if (!uid) return;
  try {
    await setDoc(doc(db, 'otp_rate_limits', uid), {
      uid,
      phone,
      consecutive_failures: 0,
      blocked_until: null,
      blocked_until_ms: null,
      updated_at: new Date().toISOString(),
      updatedAt: serverTimestamp(),
    });
  } catch {
    // ignore cleanup error
  }
}

async function issueFirestoreSingleUseOtp(opts: {
  uid: string;
  phone: string;
  memberCode?: string;
  memberName?: string;
  purpose: 'payment_account_change' | 'password_change' | 'admin_password_reset';
  approvalStatus: 'admin_issued' | 'ai_issued';
  userId?: number;
}): Promise<
  | { otpId: string; otpCode: string; expiresAt: string; expiryMinutes: number; blockedError?: undefined }
  | { blockedError: string }
> {
  const rateStatus = await checkFirestoreOtpRateBlock(opts.uid);
  if (rateStatus.blocked && rateStatus.error) {
    return { blockedError: rateStatus.error };
  }

  if (opts.purpose === 'admin_password_reset') {
    try {
      const slotSnap = await getDoc(doc(db, 'forgot_otp_slots', opts.phone));
      if (slotSnap.exists()) {
        const blockedUntilMs = slotSnap.data().blocked_until
          ? new Date(String(slotSnap.data().blocked_until)).getTime()
          : 0;
        if (Number.isFinite(blockedUntilMs) && blockedUntilMs > Date.now()) {
          const remainingMinutes = Math.max(1, Math.ceil((blockedUntilMs - Date.now()) / 60000));
          return {
            blockedError: `পরপর ৩ বার ভুল OTP দেওয়ায় ১০ মিনিটের জন্য OTP ব্লক করা হয়েছে। অনুগ্রহ করে প্রায় ${remainingMinutes} মিনিট পর আবার চেষ্টা করুন।`,
          };
        }
      }
    } catch {
      // continue
    }
  }

  const expiryMinutes = opts.purpose === 'admin_password_reset' ? 3 : 2;
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + expiryMinutes * 60 * 1000).toISOString();
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  const otpCode = String(100000 + (arr[0] % 900000));
  const codeHash = await sha256Hex(otpCode);
  const otpId = `otp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  // Revoke prior active OTPs of the same purpose for this member
  try {
    const existingSnap = await getDocs(
      query(collection(db, 'otps'), where('uid', '==', opts.uid), limit(25))
    );
    for (const d of existingSnap.docs) {
      const dData = d.data();
      if (dData.purpose === opts.purpose && !dData.used_at && !dData.revoked_at) {
        await updateDoc(d.ref, { revoked_at: nowIso }).catch(() => {});
      }
    }
  } catch {
    // ignore prior revoke error
  }

  await setDoc(doc(db, 'otps', otpId), {
    otpId,
    uid: opts.uid,
    userId: opts.userId ?? 1,
    phone: opts.phone,
    ...(opts.memberCode ? { member_code: opts.memberCode } : {}),
    ...(opts.memberName ? { member_name: opts.memberName } : {}),
    purpose: opts.purpose,
    code_hash: codeHash,
    used_at: null,
    failed_attempts: 0,
    max_attempts: 3,
    revoked_at: null,
    expires_at: expiresAt,
    approval_status: opts.approvalStatus,
    created_at: nowIso,
    createdAt: serverTimestamp(),
  });

  if (opts.purpose === 'admin_password_reset') {
    const nameHash = await computePhoneNameHash(opts.phone, opts.memberName || '');
    await setDoc(doc(db, 'forgot_otp_slots', opts.phone), {
      otpId,
      uid: opts.uid,
      phone: opts.phone,
      name_hash: nameHash,
      code_hash: codeHash,
      purpose: 'admin_password_reset',
      expires_at: expiresAt,
      used_at: null,
      revoked_at: null,
      failed_attempts: 0,
      max_attempts: 3,
      blocked_until: null,
      updated_at: nowIso,
      updatedAt: serverTimestamp(),
    });
    // Ensure phone_index carries zero-PII name_hash for pre-login name verification
    await updateDoc(doc(db, 'phone_index', opts.phone), {
      name_hash: nameHash,
      updatedAt: serverTimestamp(),
    }).catch(() => {});
  }

  return { otpId, otpCode, expiresAt, expiryMinutes };
}

async function verifyAndConsumeFirestoreOtp(opts: {
  uid: string;
  phone: string;
  rawOtpCode: unknown;
  purpose: 'payment_account_change' | 'password_change';
  deferConsume?: boolean;
}): Promise<{ otpId: string; otpRef: import('firebase/firestore').DocumentReference }> {
  const rateStatus = await checkFirestoreOtpRateBlock(opts.uid);
  if (rateStatus.blocked) {
    throw Object.assign(new Error(rateStatus.error || '১০ মিনিটের জন্য OTP ব্লক করা হয়েছে।'), { status: 429 });
  }

  const otpCode = String(opts.rawOtpCode || '').trim();
  if (!/^\d{6}$/.test(otpCode)) {
    throw Object.assign(new Error('অ্যাডমিন বা AI থেকে প্রাপ্ত ৬ সংখ্যার সঠিক OTP কোড লিখুন।'), { status: 400 });
  }

  const snap = await getDocs(query(collection(db, 'otps'), where('uid', '==', opts.uid), limit(30)));
  const candidates = snap.docs
    .filter((d) => {
      const data = d.data();
      return data.phone === opts.phone && data.purpose === opts.purpose;
    })
    .sort((a, b) => {
      const aTs = String(a.data().created_at || '');
      const bTs = String(b.data().created_at || '');
      return bTs.localeCompare(aTs);
    });

  const otpDoc = candidates[0];
  if (!otpDoc) {
    throw Object.assign(
      new Error('আপনার এই অ্যাকাউন্টের জন্য কোনো সক্রিয় OTP পাওয়া যায়নি। আগে ২ মিনিটের একবারের OTP গ্রহণ করুন।'),
      { status: 400 }
    );
  }

  const otpData = otpDoc.data() as Record<string, any>;
  if (otpData.revoked_at) {
    throw Object.assign(new Error('এই OTP কোডটি বাতিল হয়ে গেছে। নতুন OTP গ্রহণ করুন।'), { status: 400 });
  }
  if (otpData.used_at) {
    throw Object.assign(
      new Error('এই OTP কোডটি ইতিমধ্যে একবার ব্যবহৃত হয়েছে—পুনরায় ব্যবহার করা যাবে না। নতুন OTP নিন।'),
      { status: 400 }
    );
  }
  const expiresAtMs = otpData.expires_at ? new Date(String(otpData.expires_at)).getTime() : 0;
  if (!expiresAtMs || expiresAtMs <= Date.now()) {
    throw Object.assign(new Error('OTP-এর ২ মিনিটের সময়সীমা শেষ হয়ে গেছে। নতুন OTP গ্রহণ করুন।'), { status: 400 });
  }
  const maxAttempts = Number(otpData.max_attempts || 3);
  if (Number(otpData.failed_attempts || 0) >= maxAttempts) {
    throw Object.assign(
      new Error('পরপর ৩ বার ভুল OTP দেওয়ায় এই কোডটি বাতিল হয়েছে। ১০ মিনিট পর আবার চেষ্টা করুন।'),
      { status: 429 }
    );
  }

  const codeHash = await sha256Hex(otpCode);
  if (codeHash !== otpData.code_hash) {
    const nextAttempts = Math.min(3, Number(otpData.failed_attempts || 0) + 1);
    const nowIso = new Date().toISOString();
    const rate = await recordFirestoreOtpFailure(opts.uid, opts.phone);
    if (nextAttempts >= maxAttempts || rate.blocked) {
      await updateDoc(otpDoc.ref, { failed_attempts: nextAttempts, revoked_at: nowIso }).catch(() => {});
      throw Object.assign(
        new Error('পরপর ৩ বার ভুল OTP দেওয়ায় ১০ মিনিটের জন্য OTP ব্লক করা হয়েছে। অনুগ্রহ করে ১০ মিনিট পর আবার চেষ্টা করুন।'),
        { status: 429 }
      );
    }
    await updateDoc(otpDoc.ref, { failed_attempts: nextAttempts }).catch(() => {});
    const remaining = Math.min(Math.max(0, maxAttempts - nextAttempts), rate.remainingAttempts);
    throw Object.assign(
      new Error(`ভুল OTP কোড দিয়েছেন। আর ${remaining} বার চেষ্টা করতে পারবেন (৩ বার ভুল হলে ১০ মিনিট ব্লক হবে)।`),
      { status: 400 }
    );
  }

  if (opts.deferConsume) {
    return { otpId: otpDoc.id, otpRef: otpDoc.ref };
  }

  const nowIso = new Date().toISOString();
  await runTransaction(db, async (tx) => {
    const freshSnap = await tx.get(otpDoc.ref);
    if (!freshSnap.exists()) throw Object.assign(new Error('OTP পাওয়া যায়নি।'), { status: 404 });
    const fresh = freshSnap.data() as Record<string, any>;
    if (fresh.used_at || fresh.revoked_at || fresh.used_for_payment_doc_id) {
      throw Object.assign(new Error('এই OTP কোডটি ইতিমধ্যে ব্যবহৃত হয়েছে। নতুন OTP গ্রহণ করুন।'), { status: 409 });
    }
    tx.update(otpDoc.ref, { used_at: nowIso });
  });

  await clearFirestoreOtpRateBlock(opts.uid, opts.phone);
  return { otpId: otpDoc.id, otpRef: otpDoc.ref };
}

async function resolveExpressSyncBaseUrls(): Promise<string[]> {
  const candidates: string[] = [];
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host !== 'fruvella.xyz' && !host.endsWith('.fruvella.xyz') && !host.endsWith('.web.app') && !host.endsWith('.firebaseapp.com')) {
      candidates.push(window.location.origin);
    }
    // Security: purge any untrusted saved API base URL and allow only trusted remote host.
    try {
      window.localStorage.removeItem('fruvella_api_base_url');
    } catch {
      // ignore storage errors
    }
    const winBase = String((window as any).__FRUVELLA_API_BASE__ || '').trim().replace(/\/+$/, '');
    if (winBase) {
      try {
        const u = new URL(winBase);
        if (u.protocol === 'https:' && u.hostname.toLowerCase() === 'fruvella-app.onrender.com') {
          candidates.push(winBase);
        } else if (u.origin === window.location.origin) {
          candidates.push(winBase);
        }
      } catch {
        // ignore invalid URL
      }
    }
  }
  const envBase = (import.meta as any)?.env?.VITE_API_BASE_URL;
  if (envBase && typeof envBase === 'string') {
    try {
      const cleaned = envBase.trim().replace(/\/+$/, '');
      const u = new URL(cleaned);
      if (u.protocol === 'https:' && u.hostname.toLowerCase() === 'fruvella-app.onrender.com') {
        candidates.push(cleaned);
      }
    } catch {
      // ignore invalid URL
    }
  }
  return Array.from(new Set(candidates.filter(Boolean)));
}

const LOCKED_PAYMENT_ACCOUNT_MESSAGE =
  'আপনার এই পেজটি লক আছে। আপনি যদি বিকাশ অথবা নগদ নম্বর পরিবর্তন করতে চান, তাহলে অ্যাডমিনের সাথে যোগাযোগ করুন। গ্রাহক সেবার জন্য অনলাইন গ্রাহক সেবায় যোগাযোগ করুন, তারা যাচাই করে আপনাকে সাহায্য করবেন। নিজে থেকে নম্বর পরিবর্তন করা যাবে না।';

async function resolveLockedPaymentAccountDocs(
  docs: Array<import('firebase/firestore').QueryDocumentSnapshot<any>>,
  autoPromoteFirstPending: boolean
): Promise<{
  selectedDoc: import('firebase/firestore').QueryDocumentSnapshot<any> | null;
  selectedData: Record<string, any> | null;
  promotedLegacyPending: boolean;
}> {
  if (!docs.length) {
    return { selectedDoc: null, selectedData: null, promotedLegacyPending: false };
  }
  const toIso = (val: any): string =>
    typeof val?.toDate === 'function' ? val.toDate().toISOString() : String(val || '');
  const approvedDocs = docs
    .filter((d) => {
      const st = String((d.data() as Record<string, any>).approval_status || 'pending_admin');
      return st === 'approved';
    })
    .sort((a, b) => {
      const ad = a.data() as Record<string, any>;
      const bd = b.data() as Record<string, any>;
      const ap = ad.is_primary ? 1 : 0;
      const bp = bd.is_primary ? 1 : 0;
      if (bp !== ap) return bp - ap;
      return toIso(bd.updatedAt || bd.updated_at).localeCompare(toIso(ad.updatedAt || ad.updated_at));
    });

  if (approvedDocs.length > 0) {
    const picked = approvedDocs[0];
    return {
      selectedDoc: picked,
      selectedData: { ...(picked.data() as Record<string, any>), approval_status: 'approved', is_primary: true },
      promotedLegacyPending: false,
    };
  }

  const pendingDocs = docs
    .filter((d) => {
      const st = String((d.data() as Record<string, any>).approval_status || '');
      return st === 'pending' || st === 'pending_admin';
    })
    .sort((a, b) => {
      const ad = a.data() as Record<string, any>;
      const bd = b.data() as Record<string, any>;
      return toIso(ad.createdAt || ad.created_at || ad.updated_at).localeCompare(
        toIso(bd.createdAt || bd.created_at || bd.updated_at)
      );
    });

  if (pendingDocs.length > 0) {
    const firstPending = pendingDocs[0];
    const pData = firstPending.data() as Record<string, any>;
    const realStatus = String(pData.approval_status || 'pending_admin');
    return {
      selectedDoc: firstPending,
      selectedData: {
        ...pData,
        approval_status: realStatus,
        is_primary: Boolean(pData.is_primary),
      },
      promotedLegacyPending: false,
    };
  }

  const rejectedDocs = docs
    .filter((d) => String((d.data() as Record<string, any>).approval_status || '') === 'rejected')
    .sort((a, b) => {
      const ad = a.data() as Record<string, any>;
      const bd = b.data() as Record<string, any>;
      return toIso(bd.updatedAt || bd.updated_at || bd.created_at).localeCompare(
        toIso(ad.updatedAt || ad.updated_at || ad.created_at)
      );
    });
  if (rejectedDocs.length > 0) {
    const latestRejected = rejectedDocs[0];
    return {
      selectedDoc: latestRejected,
      selectedData: {
        ...(latestRejected.data() as Record<string, any>),
        approval_status: 'rejected',
        is_primary: false,
      },
      promotedLegacyPending: false,
    };
  }

  return { selectedDoc: null, selectedData: null, promotedLegacyPending: false };
}

export async function handleFirebaseApiRequest(
  path: string,
  options: RequestInit = {},
  onAiDelta?: (partialText: string) => void
): Promise<any> {
  const method = (options.method || 'GET').toUpperCase();
  const cleanPath = path.split('?')[0].replace(/\/+$/, '');
  const queryString = path.includes('?') ? path.split('?')[1] : '';
  const queryParams = new URLSearchParams(queryString);
  const body = parseRequestBody(options);

  if (method !== 'GET') {
    const isSupportChatMutation =
      cleanPath === '/api/support/message' ||
      cleanPath === '/api/support/guest/message' ||
      cleanPath === '/api/support/read';
    if (cleanPath.startsWith('/api/admin/')) {
      invalidateFirebaseReadCaches({
        settings: cleanPath.includes('settings') || cleanPath.includes('payment-channels') || cleanPath.includes('logo') || cleanPath.includes('config-versions'),
        products: cleanPath.includes('products') || cleanPath.includes('config-versions'),
        snapshots: cleanPath.includes('settings') || cleanPath.includes('products') || cleanPath.includes('payment-channels') || cleanPath.includes('config-versions'),
        overview: true,
        uid: 'all',
      });
    } else if (!cleanPath.startsWith('/api/ai') && !cleanPath.startsWith('/api/support/ai') && !isSupportChatMutation) {
      invalidateFirebaseReadCaches({
        overview: true,
        uid: auth.currentUser?.uid || 'all',
      });
    }
  }

  await authPersistenceReady;

  // 1. Health
  if (cleanPath === '/api/health') {
    return { ok: true, mode: 'firebase_direct', status: 'healthy' };
  }

  // 2. Config Live
  if (cleanPath === '/api/config/live') {
    const [settings, products] = await Promise.all([
      loadMergedAppSettings(),
      loadSortedProducts(),
    ]);

    return {
      configVersion: settings.config_version || '1',
      settings,
      products,
    };
  }


  // 4. Referral Preview
  if (cleanPath.startsWith('/api/auth/referral-preview/')) {
    const rawCode = decodeURIComponent(cleanPath.replace('/api/auth/referral-preview/', '')).trim().toUpperCase();
    try {
      const admSnap = await getDoc(doc(db, 'admin_referral_codes', rawCode));
      if (admSnap.exists()) {
        const d = admSnap.data();
        const label = String(d.label || 'প্রধান অফিসিয়াল কোড');
        return {
          valid: Boolean(d.is_active),
          code: rawCode,
          label,
          referrerName: label,
          type: 'admin',
          isAdminCode: true,
        };
      }
      const memSnap = await getDoc(doc(db, 'member_referral_index', rawCode));
      if (memSnap.exists()) {
        const d = memSnap.data();
        const name = String(d.name || 'সদস্য');
        const label = `${name} (${d.member_code || ''})`;
        return {
          valid: true,
          code: rawCode,
          label,
          referrerName: name,
          type: 'member',
          isAdminCode: false,
        };
      }
    } catch {
      // fallback
    }
    if (rawCode === 'ADM-620935') {
      return {
        valid: true,
        code: 'ADM-620935',
        label: 'প্রধান অফিসিয়াল কোড',
        referrerName: 'প্রধান অফিসিয়াল কোড',
        type: 'admin',
        isAdminCode: true,
      };
    }
    return { valid: false, code: rawCode, isAdminCode: false };
  }

  // 5. Check Phone (no unauthenticated phone enumeration)
  if (cleanPath.startsWith('/api/auth/check-phone/')) {
    const phone = decodeURIComponent(cleanPath.replace('/api/auth/check-phone/', '')).trim();
    const cleanPhone = normalizeBdPhoneClient(phone);
    return { valid: Boolean(cleanPhone) };
  }

  async function allocateUniqueReferralCode(): Promise<string> {
    for (let attempt = 0; attempt < 25; attempt++) {
      const candidate = String(Math.floor(100000 + Math.random() * 900000));
      try {
        const [memIdx, admIdx] = await Promise.all([
          getDoc(doc(db, 'member_referral_index', candidate)),
          getDoc(doc(db, 'admin_referral_codes', candidate)),
        ]);
        if (!memIdx.exists() && !admIdx.exists()) return candidate;
      } catch {
        return `${Math.floor(100000 + Math.random() * 900000)}${String(Date.now()).slice(-2)}`;
      }
    }
    return `FR${String(Date.now()).slice(-6)}`;
  }

  // 6. Member Register (Referral code required; every member gets a guaranteed unique referral code)
  if (cleanPath === '/api/auth/register' && method === 'POST') {
    const { name, phone, password, inviteCode } = body;
    const cleanPhone = normalizeBdPhoneClient(phone);
    if (!name || !cleanPhone || !password || password.length < 6) {
      if (cleanPhone) {
        const rec = recordPhoneAuthFailure('register', cleanPhone);
        if (rec.blockedMs > 0) {
          throw Object.assign(
            new Error(`এই নম্বর দিয়ে বারবার নিবন্ধনের চেষ্টা করা হয়েছে। নিরাপত্তার জন্য ${formatAuthCooldownBn(rec.blockedMs)} পর আবার চেষ্টা করুন।`),
            { status: 429, remainingMs: rec.blockedMs, rateLimited: true }
          );
        }
      }
      throw Object.assign(new Error('নাম, সঠিক ১১ সংখ্যার মোবাইল নম্বর এবং কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।'), { status: 400 });
    }
    const regCooldownMs = getPhoneAuthCooldownMs('register', cleanPhone);
    if (regCooldownMs > 0) {
      throw Object.assign(
        new Error(`এই নম্বর দিয়ে বারবার নিবন্ধনের চেষ্টা করা হয়েছে। নিরাপত্তার জন্য ${formatAuthCooldownBn(regCooldownMs)} পর আবার চেষ্টা করুন।`),
        { status: 429, remainingMs: regCooldownMs, rateLimited: true }
      );
    }

    const liveSettings = await loadMergedAppSettings();
    if (liveSettings.registration_enabled === 'false') {
      throw Object.assign(new Error('নতুন সদস্য নিবন্ধন সাময়িকভাবে বন্ধ রয়েছে।'), { status: 403 });
    }

    const [pSnap, delPhoneSnap] = await Promise.all([
      auth.currentUser ? getDoc(doc(db, 'phone_index', cleanPhone)).catch(() => null) : Promise.resolve(null),
      getDoc(doc(db, 'deleted_members', `del_phone_${cleanPhone}`)).catch(() => null),
    ]);
    if (pSnap?.exists()) {
      const idxUid = String(pSnap.data()?.uid || '').trim();
      const idxStatus = String(pSnap.data()?.status || '').trim().toLowerCase();
      const delUid = delPhoneSnap?.exists() ? String(delPhoneSnap.data()?.uid || '').trim() : '';
      const isStaleDeletedIndex =
        idxStatus === 'deleted' ||
        (Boolean(delPhoneSnap?.exists()) && (!delUid || (idxUid && delUid === idxUid)));
      if (!isStaleDeletedIndex) {
        const rec = recordPhoneAuthFailure('register', cleanPhone);
        if (rec.blockedMs > 0) {
          throw Object.assign(
            new Error(`এই নম্বর দিয়ে বারবার নিবন্ধনের চেষ্টা করা হয়েছে। নিরাপত্তার জন্য ${formatAuthCooldownBn(rec.blockedMs)} পর আবার চেষ্টা করুন।`),
            { status: 429, remainingMs: rec.blockedMs, rateLimited: true }
          );
        }
        throw Object.assign(new Error('এই মোবাইল নম্বরে ইতিমধ্যে একটি অ্যাকাউন্ট রয়েছে।'), { status: 409 });
      }
    }

    const rawInviteInput = String(inviteCode || '').trim();
    let rawInvite = rawInviteInput.toUpperCase().slice(0, 32);
    if (rawInviteInput.includes('?') || /^https?:\/\//i.test(rawInviteInput)) {
      try {
        const parsedUrl = new URL(
          /^https?:\/\//i.test(rawInviteInput)
            ? rawInviteInput
            : `https://example.invalid/${rawInviteInput.replace(/^\//, '')}`
        );
        const refParam = (parsedUrl.searchParams.get('ref') || parsedUrl.searchParams.get('invite') || '').trim();
        if (refParam) rawInvite = refParam.toUpperCase().slice(0, 32);
      } catch {
        // keep trimmed code
      }
    }
    if (!rawInvite) {
      throw Object.assign(new Error('রেফার কোড দিতে হবে।'), { status: 400 });
    }
    if (!/^[A-Z0-9_-]{1,32}$/.test(rawInvite)) {
      throw Object.assign(new Error('রেফার কোডের ফরম্যাট সঠিক নয়। সঠিক রেফার কোড দিন।'), { status: 400 });
    }
    let resolvedRefCode = '';
    let isAdminRef = false;
    let referrerUid = '';
    try {
      const [admSnap, memRefSnap] = await Promise.all([
        getDoc(doc(db, 'admin_referral_codes', rawInvite)),
        getDoc(doc(db, 'member_referral_index', rawInvite)),
      ]);
      if (admSnap.exists() && admSnap.data().is_active) {
        resolvedRefCode = rawInvite;
        isAdminRef = true;
      } else if (memRefSnap.exists()) {
        resolvedRefCode = rawInvite;
        isAdminRef = false;
        referrerUid = String(memRefSnap.data().uid || '');
      } else {
        throw Object.assign(new Error('অস্তিত্বহীন বা ভুল রেফার কোড। সঠিক রেফার কোড দিন।'), { status: 400 });
      }
    } catch (err: any) {
      if (err.status === 400) throw err;
      const refErrCode = String(err?.code || 'unknown').trim();
      throw Object.assign(
        new Error(`রেফার কোড যাচাই করা যায়নি [${refErrCode}]। অনুগ্রহ করে আবার চেষ্টা করুন।`),
        { status: refErrCode === 'permission-denied' ? 403 : 500 }
      );
    }

    beginMemberRegistration();
    try {
      let userCred: { user: import('firebase/auth').User; uid: string; idToken: string; authEmail: string };
      let createdNewAuthUser = false;
      const preCreatedFbUser = auth.currentUser;
      const preCreatedEmail = String(preCreatedFbUser?.email || body?.firebaseAuthEmail || '').trim().toLowerCase();
      const preCreatedMatchesPhone =
        Boolean(preCreatedFbUser) &&
        (preCreatedEmail === `member.${cleanPhone}@auth.fruvella.app` ||
          preCreatedEmail.startsWith(`member.${cleanPhone}.r`));

      if (preCreatedFbUser && preCreatedMatchesPhone && body?.firebaseIdToken) {
        userCred = {
          user: preCreatedFbUser,
          uid: preCreatedFbUser.uid,
          idToken: await preCreatedFbUser.getIdToken(),
          authEmail: preCreatedEmail,
        };
      } else {
        try {
          userCred = await registerFirebaseMember(cleanPhone, password);
          createdNewAuthUser = true;
        } catch (err: any) {
          if (err?.code === 'fruvella/stale-deleted-phone') {
            throw Object.assign(new Error(err.message), { status: 409 });
          }
          if (err?.code === 'fruvella/phone-in-use' || err?.code === 'auth/email-already-in-use') {
            throw Object.assign(new Error('এই মোবাইল নম্বরে ইতিমধ্যে একটি অ্যাকাউন্ট রয়েছে।'), { status: 409 });
          }
          throw Object.assign(new Error(err?.message || 'রেজিস্ট্রেশন ব্যর্থ হয়েছে।'), { status: 400 });
        }
      }

    const uid = userCred.uid;

    // Now signed in as uid: verify phone_index does not belong to another live member & block self-referral
    const cleanupNewAuth = async () => {
      if (createdNewAuthUser) {
        await userCred.user.delete().catch(() => {});
        await signOut(auth).catch(() => {});
      }
    };

    try {
      const [postAuthPhoneSnap, postAuthDelSnap] = await Promise.all([
        getDoc(doc(db, 'phone_index', cleanPhone)).catch(() => null),
        getDoc(doc(db, 'deleted_members', `del_phone_${cleanPhone}`)).catch(() => null),
      ]);
      const effectiveDelSnap = postAuthDelSnap || delPhoneSnap;
      if (postAuthPhoneSnap?.exists()) {
        const idxUid = String(postAuthPhoneSnap.data()?.uid || '').trim();
        const idxStatus = String(postAuthPhoneSnap.data()?.status || '').trim().toLowerCase();
        const delUid = effectiveDelSnap?.exists() ? String(effectiveDelSnap.data()?.uid || '').trim() : '';
        const isStaleDeletedIndex =
          idxStatus === 'deleted' ||
          (Boolean(effectiveDelSnap?.exists()) && (!delUid || (idxUid && delUid === idxUid)));
        if (!isStaleDeletedIndex && idxUid && idxUid !== uid) {
          await cleanupNewAuth();
          throw Object.assign(new Error('এই মোবাইল নম্বরে ইতিমধ্যে একটি অ্যাকাউন্ট রয়েছে। অনুগ্রহ করে লগইন করুন।'), { status: 409 });
        }
      }
      if (referrerUid && referrerUid === uid) {
        await cleanupNewAuth();
        throw Object.assign(new Error('নিজের রেফার কোড ব্যবহার করা যাবে না।'), { status: 400 });
      }
    } catch (verifyErr: any) {
      if (verifyErr?.status === 409 || verifyErr?.status === 400) throw verifyErr;
    }

    const memberCode = `FRV-${Math.floor(200000 + Math.random() * 800000)}`;
    const refCode = await allocateUniqueReferralCode();
    const token = userCred.idToken;
    // Tightened security rule requires all new member balance/bonus totals to start strictly at 0 on create.
    // Self-credited login bonuses are blocked on create; Action 6 claims the configured amount immediately after.
    const loginBonusAmt = 0;

    const userProfile: UserProfile = {
      id: Math.floor(100 + Math.random() * 900),
      firebase_uid: uid,
      member_code: memberCode,
      name: String(name).trim().slice(0, 120),
      phone: cleanPhone,
      role: 'member',
      status: 'active',
      referral_code: refCode,
      referred_by_admin: isAdminRef ? 1 : 0,
      referred_by_code: resolvedRefCode || '',
      wallet_balance: 0,
      topup_wallet_balance: 0,
      pending_amount: 0,
      received_amount: 0,
      referral_bonus_total: 0,
      product_bonus_total: 0,
      is_migrated: 0,
      migration_verified: 0,
      login_bonus_awarded: 0,
      created_at: new Date().toISOString(),
    };

    // Atomic write conforming strictly to firestore.rules isValidMemberProfile (NO phone PII in public referral index!)
    const phoneNameHash = await computePhoneNameHash(cleanPhone, userProfile.name);
    const refIdxDoc: Record<string, any> = {
      uid,
      name: userProfile.name,
      member_code: memberCode,
      createdAt: serverTimestamp(),
    };
    if (!isAdminRef && resolvedRefCode && resolvedRefCode !== refCode) {
      refIdxDoc.parent_ref_code = resolvedRefCode;
    }

    const regBatch = writeBatch(db);
    regBatch.set(doc(db, 'phone_index', cleanPhone), {
      uid,
      phone: cleanPhone,
      member_code: memberCode,
      auth_email: userCred.authEmail,
      name_hash: phoneNameHash,
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    regBatch.set(doc(db, 'members', uid), toFirestoreMemberDoc(uid, userProfile, isAdminRef));
    regBatch.set(doc(db, 'member_referral_index', refCode), refIdxDoc);
    if (loginBonusAmt > 0) {
      const lbnNum = `LBN-${Date.now()}`;
      regBatch.set(doc(db, 'transactions', lbnNum), {
        tx_number: lbnNum,
        uid,
        type: 'login_bonus',
        amount: loginBonusAmt,
        balance_after: loginBonusAmt,
        status: 'completed',
        reference_id: memberCode,
        description_bn: 'প্রথম লগইন প্রোমোশনাল বোনাস',
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
    }
    const notifId = `notif_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    regBatch.set(doc(db, 'notifications', notifId), {
      uid,
      title_bn: 'FRUVELLA পরিবারে আপনাকে স্বাগতম',
      body_bn:
        'আসসালামু আলাইকুম, FRUVELLA পরিবারে আপনাকে স্বাগতম। ❤️\nআমাদের অ্যাপ ২৫/১২/২০২৬ তারিখ থেকে চালু হয়েছে। ইনশাআল্লাহ এই অ্যাপ ৩ থেকে ৪ বছর থাকবে।\n\nআপনি এখন থেকে -\n✅ পণ্য কিনে আয় করতে পারবেন\n✅ রিচার্জ করলে সাথে সাথে টার্গেটে যোগ হবে\n✅ বিকাশ / নগদ OTP দিয়ে যোগ করতে পারবেন\n✅ বন্ধুদের রেফার করে বাড়তি আয় করতে পারবেন\n\nআপনার টাকা আর তথ্য সব নিরাপদ থাকবে।\nকোনো সমস্যা হলে আমাদের জানাবেন। - FRUVELLA টিম',
      category: 'notice',
      created_at: new Date().toISOString(),
      createdAt: serverTimestamp(),
    });

    try {
      await regBatch.commit();
    } catch (commitErr: any) {
      await cleanupNewAuth();
      const cCode = String(commitErr?.code || 'unknown').trim();
      throw Object.assign(
        new Error(
          commitErr?.message
            ? `${commitErr.message} [${cCode}]`
            : `অ্যাকাউন্ট প্রোফাইল তৈরি করা যায়নি [${cCode}]। অনুগ্রহ করে আবার চেষ্টা করুন।`
        ),
        { status: cCode === 'permission-denied' ? 403 : 500 }
      );
    }

    // Safe one-time signup login bonus (Rule Action 6):
    // Member profile MUST be created with all 6 balances strictly 0 above; then if
    // public_config/app_settings has login_bonus_enabled == true and login_bonus_amount > 0,
    // claim the exact configured amount once atomically.
    try {
      const liveSettings = await loadMergedAppSettings(true);
      const configuredBonusAmt = resolveConfiguredLoginBonusAmount(liveSettings);
      if (configuredBonusAmt > 0) {
        const lbnNum = `LBN_${uid}`;
        const bonusBatch = writeBatch(db);
        bonusBatch.update(doc(db, 'members', uid), {
          wallet_balance: configuredBonusAmt,
          login_bonus_awarded: 1,
          updatedAt: serverTimestamp(),
        });
        bonusBatch.set(doc(db, 'transactions', lbnNum), {
          tx_number: lbnNum,
          uid,
          type: 'login_bonus',
          amount: configuredBonusAmt,
          balance_after: configuredBonusAmt,
          status: 'completed',
          reference_id: memberCode,
          description_bn: 'প্রথম লগইন প্রোমোশনাল বোনাস',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
        });
        await bonusBatch.commit();
        userProfile.wallet_balance = configuredBonusAmt;
        userProfile.login_bonus_awarded = 1;
      }
    } catch (bonusErr) {
      console.warn('[FRUVELLA Signup Login Bonus Skipped]', bonusErr);
    }

    // Read-back verification so registration never silently returns success without members/{uid}.
    // IMPORTANT: regBatch.commit() already succeeded above, so do NOT delete the Auth user on a
    // read-back failure (that would orphan members/{uid} + phone_index/{phone} and brick the number).
    let verifySnap: import('firebase/firestore').DocumentSnapshot | null = null;
    let verifyErrCode = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (!auth.currentUser || auth.currentUser.uid !== uid) {
          verifyErrCode = auth.currentUser ? 'auth/uid-mismatch' : 'auth/no-current-user';
          break;
        }
        verifySnap = await getDoc(doc(db, 'members', uid));
        if (verifySnap.exists()) break;
        verifyErrCode = 'firestore/not-found';
      } catch (vErr: any) {
        verifyErrCode = String(vErr?.code || 'firestore/unknown').trim();
        if (attempt === 0) {
          await userCred.user.getIdToken(true).catch(() => {});
          continue;
        }
      }
    }
    if (!verifySnap?.exists()) {
      throw Object.assign(
        new Error(
          `সদস্য প্রোফাইল যাচাই করা যায়নি [${verifyErrCode || 'unknown'}]` +
            '। অ্যাকাউন্ট তৈরি হয়ে থাকলে অনুগ্রহ করে লগইন করুন।'
        ),
        { status: verifyErrCode === 'permission-denied' ? 403 : 500 }
      );
    }

    // Link Level B / C / D team_members edges immediately (deduplicated by childUid)
    await ensureMemberReferralTreeInFirestore(uid, userProfile, { force: true }).catch(() => {});

    if (isAdminRef && resolvedRefCode) {
      await updateDoc(doc(db, 'admin_referral_codes', resolvedRefCode), {
        used_count: increment(1),
        updatedAt: serverTimestamp(),
      }).catch(() => {});
    }

    _meCache.delete(uid);
    clearPhoneAuthFailures('register', cleanPhone);
    await migrateGuestSupportTicketToMember(uid, userProfile).catch(() => {});
    return { ok: true, user: userProfile, token };
    } finally {
      endMemberRegistration();
    }
  }

  // 7. Member Login (protected by per-phone 5-attempt / 10-minute lockout)
  if (cleanPath === '/api/auth/login' && method === 'POST') {
    const { phone, password, skipFirebaseSignIn } = body;
    const cleanPhone = normalizeBdPhoneClient(phone);
    if (!cleanPhone || !password) {
      throw Object.assign(new Error('মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।'), { status: 400 });
    }
    const loginCooldownMs = getPhoneAuthCooldownMs('login', cleanPhone);
    if (loginCooldownMs > 0) {
      throw Object.assign(
        new Error(`পরপর ৫ বার ভুল পাসওয়ার্ড দেওয়ার কারণে এই নম্বরের লগইন বন্ধ আছে। ${formatAuthCooldownBn(loginCooldownMs)} পর আবার চেষ্টা করুন।`),
        { status: 429, remainingMs: loginCooldownMs, rateLimited: true }
      );
    }

    let uid: string | null = null;
    let token: string | null = null;

    if (!skipFirebaseSignIn) {
      try {
        const fbRes = await signInFirebaseMember(cleanPhone, password);
        if (fbRes.deleted) {
          throw Object.assign(
            new Error(fbRes.error || 'এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।'),
            { status: 401 }
          );
        }
        uid = fbRes.uid;
        token = fbRes.idToken;
      } catch (authErr: any) {
        const code = String(authErr?.code || '');
        if (
          code === 'auth/wrong-password' ||
          code === 'auth/invalid-credential' ||
          code === 'auth/user-not-found'
        ) {
          const rec = recordPhoneAuthFailure('login', cleanPhone);
          if (rec.blockedMs > 0) {
            throw Object.assign(
              new Error(`পরপর ৫ বার ভুল পাসওয়ার্ড দিয়েছেন। নিরাপত্তার জন্য এই নম্বরের লগইন ${formatAuthCooldownBn(rec.blockedMs)} পর্যন্ত বন্ধ রাখা হয়েছে।`),
              { status: 429, remainingMs: rec.blockedMs, rateLimited: true }
            );
          }
          throw Object.assign(
            new Error(`মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়। (আরও ${rec.remainingAttempts} বার চেষ্টা বাকি)`),
            { status: 401, remainingAttempts: rec.remainingAttempts, rateLimited: true }
          );
        }
        if (authErr?.status === 401 || code.startsWith('auth/')) {
          throw Object.assign(
            new Error(normalizeFirebaseAuthErrorMessage(authErr, 'মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।')),
            { status: authErr?.status || 401 }
          );
        }
        throw authErr;
      }
    }

    if (!uid || !token) {
      // Check legacy_accounts in Firestore ONLY if not permanently deleted
      const [legSnap, delPhoneSnap] = await Promise.all([
        getDoc(doc(db, 'legacy_accounts', cleanPhone)).catch(() => null),
        getDoc(doc(db, 'deleted_members', `del_phone_${cleanPhone}`)).catch(() => null),
      ]);
      if (legSnap?.exists() && !delPhoneSnap?.exists()) {
        const leg = legSnap.data();
        const matches = await verifyScryptPassword(password, leg.password_hash);
        if (matches) {
          const email = await resolveMemberAuthEmail(cleanPhone);
          let enrolledUser: import('firebase/auth').User | null = null;
          let enrolledEmail = email;
          try {
            const enrolledCred = await withAuthPersistenceRetry(() => createUserWithEmailAndPassword(auth, email, password));
            enrolledUser = enrolledCred.user;
          } catch (createErr: any) {
            if (String(createErr?.code || '') === 'auth/email-already-in-use') {
              const retryCred = await withAuthPersistenceRetry(() => signInWithEmailAndPassword(auth, email, password)).catch(() => null);
              if (retryCred?.user) {
                enrolledUser = retryCred.user;
              }
            }
          }
          if (!enrolledUser) {
            throw Object.assign(new Error('মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।'), { status: 401 });
          }

          uid = enrolledUser.uid;
          enrolledEmail = String(enrolledUser.email || email).trim().toLowerCase();
          cacheMemberAuthEmail(cleanPhone, enrolledEmail);

          if (await isDeletedMemberInFirestore(uid, cleanPhone)) {
            await signOut(auth).catch(() => {});
            throw Object.assign(
              new Error('এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।'),
              { status: 401 }
            );
          }
          token = await enrolledUser.getIdToken();

          const existingMemSnap = await getDoc(doc(db, 'members', uid)).catch(() => null);
          if (!existingMemSnap?.exists()) {
            const legRefCode =
              leg.referral_code && String(leg.referral_code).trim().length >= 3
                ? String(leg.referral_code).trim().toUpperCase()
                : await allocateUniqueReferralCode();

            const userProfile: UserProfile = {
              id: 2,
              firebase_uid: uid,
              member_code: leg.member_code || 'FRV-200201',
              name: leg.name || 'সদস্য',
              phone: cleanPhone,
              role: 'member',
              status: 'active',
              referral_code: legRefCode,
              referred_by_admin: String(leg.referred_by_code || 'ADM-620935').startsWith('ADM-') ? 1 : 0,
              referred_by_code: leg.referred_by_code || 'ADM-620935',
              wallet_balance: 0,
              topup_wallet_balance: 0,
              pending_amount: 0,
              received_amount: 0,
              referral_bonus_total: 0,
              product_bonus_total: 0,
              login_bonus_awarded: 0,
              is_migrated: 1,
              migration_verified: 1,
              created_at: new Date().toISOString(),
            };

            const legNameHash = await computePhoneNameHash(cleanPhone, userProfile.name);
            const [existingPhoneSnap, existingRefIdxSnap] = await Promise.all([
              getDoc(doc(db, 'phone_index', cleanPhone)).catch(() => null),
              getDoc(doc(db, 'member_referral_index', legRefCode)).catch(() => null),
            ]);

            const legBatch = writeBatch(db);
            if (existingPhoneSnap?.exists() && String(existingPhoneSnap.data()?.uid || '') === uid) {
              legBatch.update(doc(db, 'phone_index', cleanPhone), {
                member_code: userProfile.member_code,
                auth_email: enrolledEmail,
                name_hash: legNameHash,
                updatedAt: serverTimestamp(),
              });
            } else {
              legBatch.set(doc(db, 'phone_index', cleanPhone), {
                uid,
                phone: cleanPhone,
                member_code: userProfile.member_code,
                auth_email: enrolledEmail,
                name_hash: legNameHash,
                status: 'active',
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            }
            legBatch.set(doc(db, 'members', uid), toFirestoreMemberDoc(uid, userProfile, userProfile.referred_by_admin === 1));
            if (!existingRefIdxSnap?.exists()) {
              legBatch.set(doc(db, 'member_referral_index', legRefCode), {
                uid,
                name: userProfile.name,
                member_code: userProfile.member_code,
                createdAt: serverTimestamp(),
              });
            }
            if (leg.is_migrated !== true) {
              legBatch.update(doc(db, 'legacy_accounts', cleanPhone), {
                is_migrated: true,
                migrated_uid: uid,
                updatedAt: serverTimestamp(),
              });
            }
            await legBatch.commit();

            // Safe one-time login bonus after member creation (matches hardened rules requiring 0 balances on create)
            try {
              const liveSettings = await loadMergedAppSettings(true);
              const configuredBonusAmt = resolveConfiguredLoginBonusAmount(liveSettings);
              if (configuredBonusAmt > 0) {
                const lbnNum = `LBN_${uid}`;
                const bonusBatch = writeBatch(db);
                bonusBatch.update(doc(db, 'members', uid), {
                  wallet_balance: configuredBonusAmt,
                  login_bonus_awarded: 1,
                  updatedAt: serverTimestamp(),
                });
                bonusBatch.set(doc(db, 'transactions', lbnNum), {
                  tx_number: lbnNum,
                  uid,
                  type: 'login_bonus',
                  amount: configuredBonusAmt,
                  balance_after: configuredBonusAmt,
                  status: 'completed',
                  reference_id: userProfile.member_code,
                  description_bn: 'প্রথম লগইন প্রোমোশনাল বোনাস',
                  created_at: new Date().toISOString(),
                  createdAt: serverTimestamp(),
                });
                await bonusBatch.commit();
                userProfile.wallet_balance = configuredBonusAmt;
                userProfile.login_bonus_awarded = 1;
              }
            } catch (bonusErr) {
              console.warn('[FRUVELLA Legacy Migration Login Bonus Skipped]', bonusErr);
            }

            void migrateGuestSupportTicketToMember(uid, userProfile).catch(() => {});
            return { ok: true, user: userProfile, token };
          }
        } else {
          const rec = recordPhoneAuthFailure('login', cleanPhone);
          if (rec.blockedMs > 0) {
            throw Object.assign(
              new Error(`পরপর ৫ বার ভুল পাসওয়ার্ড দিয়েছেন। নিরাপত্তার জন্য এই নম্বরের লগইন ${formatAuthCooldownBn(rec.blockedMs)} পর্যন্ত বন্ধ রাখা হয়েছে।`),
              { status: 429, remainingMs: rec.blockedMs, rateLimited: true }
            );
          }
          throw Object.assign(
            new Error(`মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়। (আরও ${rec.remainingAttempts} বার চেষ্টা বাকি)`),
            { status: 401, remainingAttempts: rec.remainingAttempts, rateLimited: true }
          );
        }
      } else {
        const rec = recordPhoneAuthFailure('login', cleanPhone);
        if (rec.blockedMs > 0) {
          throw Object.assign(
            new Error(`পরপর ৫ বার ভুল পাসওয়ার্ড দিয়েছেন। নিরাপত্তার জন্য এই নম্বরের লগইন ${formatAuthCooldownBn(rec.blockedMs)} পর্যন্ত বন্ধ রাখা হয়েছে।`),
            { status: 429, remainingMs: rec.blockedMs, rateLimited: true }
          );
        }
        throw Object.assign(
          new Error(`মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়। (আরও ${rec.remainingAttempts} বার চেষ্টা বাকি)`),
          { status: 401, remainingAttempts: rec.remainingAttempts, rateLimited: true }
        );
      }
    }

    if (!uid || !token) {
      throw Object.assign(new Error('মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।'), { status: 401 });
    }

    // Load member profile — NEVER auto-recreate missing or deleted profiles!
    const [memSnap, isDel] = await Promise.all([
      getDoc(doc(db, 'members', uid)),
      isDeletedMemberInFirestore(uid, cleanPhone),
    ]);
    if (isDel || !memSnap.exists()) {
      await signOut(auth).catch(() => {});
      throw Object.assign(
        new Error('এই অ্যাকাউন্টটি ডিলিট করা হয়েছে বা পাওয়া যায়নি। নতুন করে নিবন্ধন করুন।'),
        { status: 401 }
      );
    }

    const loadedProfile = firestoreMemberToUserProfile(uid, memSnap.data() as Record<string, any>);
    computePhoneNameHash(cleanPhone, loadedProfile.name)
      .then((nh) =>
        updateDoc(doc(db, 'phone_index', cleanPhone), {
          name_hash: nh,
          updatedAt: serverTimestamp(),
        })
      )
      .catch(() => {});

    clearPhoneAuthFailures('login', cleanPhone);
    void ensureMemberReferralTreeInFirestore(uid, loadedProfile).catch(() => {});
    void migrateGuestSupportTicketToMember(uid, loadedProfile).catch(() => {});

    return {
      ok: true,
      user: loadedProfile,
      token,
    };
  }

  // 8. /api/auth/firebase-session
  if (cleanPath === '/api/auth/firebase-session' && method === 'POST') {
    const cur = auth.currentUser;
    if (cur) {
      if (isMemberRegistrationInProgress() || isMemberAuthTransitionInProgress()) {
        throw Object.assign(new Error('লগইন/রেজিস্ট্রেশন প্রক্রিয়াধীন আছে।'), { status: 409 });
      }
      const [memSnap, isDel] = await Promise.all([
        getDocFromServer(doc(db, 'members', cur.uid)).catch(() => null),
        isDeletedMemberInFirestore(cur.uid, null).catch(() => false),
      ]);
      if (!isDel && memSnap && memSnap.exists()) {
        const token = await cur.getIdToken();
        return { ok: true, user: memSnap.data(), token };
      }
      if (!memSnap && !isDel) {
        throw Object.assign(new Error('প্রোফাইল যাচাইয়ে সাময়িক সমস্যা হয়েছে, আবার চেষ্টা করুন।'), { status: 503 });
      }
      if (isMemberRegistrationInProgress() || isMemberAuthTransitionInProgress()) {
        throw Object.assign(new Error('লগইন/রেজিস্ট্রেশন প্রক্রিয়াধীন আছে।'), { status: 409 });
      }
      if (isDel) {
        await signOut(auth).catch(() => {});
        throw Object.assign(new Error('অ্যাকাউন্টটি ডিলিট করা হয়েছে বা পাওয়া যায়নি।'), { status: 401, accountDeleted: true });
      }
      throw Object.assign(new Error('সদস্য প্রোফাইল Firestore-এ পাওয়া যায়নি।'), { status: 401 });
    }
    return { ok: true };
  }

  // 9. /api/auth/logout
  if (cleanPath === '/api/auth/logout' && method === 'POST') {
    await signOut(auth).catch(() => {});
    invalidateFirebaseReadCaches({ uid: 'all' });
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.removeItem('fruvella_guest_support_id');
        window.localStorage.removeItem('fruvella_support_cache_member_active');
        window.localStorage.removeItem('fruvella_support_outbox_member_active');
      }
    } catch {
      // ignore
    }
    return { ok: true };
  }

  // 10. /api/auth/change-password (Strictly requires 2-min single-use account-bound OTP)
  if (cleanPath === '/api/auth/change-password' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অনুগ্রহ করে প্রথমে সদস্য অ্যাকাউন্টে লগইন করুন।'), { status: 401 });
    }
    const { currentPassword, newPassword, otpCode } = body || {};
    if (!currentPassword || !newPassword || String(newPassword).length < 6) {
      throw Object.assign(new Error('বর্তমান পাসওয়ার্ড ও কমপক্ষে ৬ অক্ষরের নতুন পাসওয়ার্ড দিন।'), { status: 400 });
    }
    if (!cur.email) {
      throw Object.assign(new Error('সদস্য ইমেইল পাওয়া যায়নি।'), { status: 400 });
    }

    // Verify current password first so wrong password never consumes OTP
    try {
      await reauthenticateWithCredential(cur, EmailAuthProvider.credential(cur.email, String(currentPassword)));
    } catch {
      throw Object.assign(new Error('বর্তমান পাসওয়ার্ড সঠিক নয়।'), { status: 400 });
    }

    const memSnap = await getDoc(doc(db, 'members', cur.uid));
    const memPhone = normalizeBdPhoneClient(memSnap.data()?.phone || '');
    if (!memPhone) {
      throw Object.assign(new Error('নিবন্ধিত মোবাইল নম্বর পাওয়া যায়নি।'), { status: 400 });
    }

    await verifyAndConsumeFirestoreOtp({
      uid: cur.uid,
      phone: memPhone,
      rawOtpCode: otpCode,
      purpose: 'password_change',
    });

    await updatePassword(cur, String(newPassword));
    await setDoc(doc(db, 'notifications', `notif_${Date.now()}_${Math.floor(Math.random() * 1000)}`), {
      uid: cur.uid,
      title_bn: 'পাসওয়ার্ড পরিবর্তন সম্পন্ন',
      body_bn: 'একবারের ২ মিনিটের OTP যাচাইয়ের মাধ্যমে আপনার অ্যাকাউন্টের পাসওয়ার্ড নিরাপদে পরিবর্তন করা হয়েছে।',
      category: 'notice',
      created_at: new Date().toISOString(),
      createdAt: serverTimestamp(),
    }).catch(() => {});

    return { ok: true, message: 'পাসওয়ার্ড নিরাপদে পরিবর্তন করা হয়েছে এবং ব্যবহৃত OTP সাথে সাথে বাতিল হয়েছে।' };
  }

  // 10b. /api/auth/otp/ai-issue (Post-login self-service verified AI OTP: 2 minutes ONLY, NEVER Forgot Password)
  if (cleanPath === '/api/auth/otp/ai-issue' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অনুগ্রহ করে প্রথমে সদস্য অ্যাকাউন্টে লগইন করুন।'), { status: 401 });
    }
    const { purpose: rawPurpose, proof } = body || {};
    const purpose: 'payment_account_change' | 'password_change' | null =
      rawPurpose === 'payment_account_change'
        ? 'payment_account_change'
        : rawPurpose === 'password_change'
        ? 'password_change'
        : null;
    if (!purpose) {
      throw Object.assign(
        new Error('AI শুধুমাত্র লগইনের পর পাসওয়ার্ড পরিবর্তন অথবা বিকাশ/নগদ পরিবর্তনের জন্য ২ মিনিটের OTP দিতে পারে।'),
        { status: 400 }
      );
    }

    const memSnap = await getDoc(doc(db, 'members', cur.uid));
    if (!memSnap.exists()) {
      throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
    }
    const mData = memSnap.data() as Record<string, any>;
    const memPhone = normalizeBdPhoneClient(mData.phone || '');
    const memCode = String(mData.member_code || '').trim().toUpperCase();
    const memName = String(mData.name || '').trim();
    if (!memPhone) {
      throw Object.assign(new Error('নিবন্ধিত মোবাইল নম্বর পাওয়া যায়নি।'), { status: 400 });
    }

    const cleanProof = String(proof || '').trim();
    if (!cleanProof) {
      throw Object.assign(new Error('পরিচয় যাচাইয়ের জন্য আপনার নিবন্ধিত নাম্বার, FRV আইডি অথবা পুরো নাম দিন।'), { status: 400 });
    }

    const phoneInProof = normalizeBdPhoneClient(cleanProof);
    const codeMatch = cleanProof.toUpperCase().match(/\bFRV-\d{3,10}\b/);
    if ((phoneInProof && phoneInProof !== memPhone) || (codeMatch && memCode && codeMatch[0] !== memCode)) {
      throw Object.assign(new Error('দুঃখিত, অন্য কোনো সদস্যের তথ্য দিয়ে আপনার অ্যাকাউন্টের OTP নেওয়া যাবে না।'), { status: 403 });
    }

    const verified =
      phoneInProof === memPhone ||
      (codeMatch && codeMatch[0] === memCode) ||
      normalizeNameClient(cleanProof) === normalizeNameClient(memName);
    if (!verified) {
      throw Object.assign(new Error('প্রদত্ত তথ্য (নাম্বার / FRV আইডি / পুরো নাম) আপনার অ্যাকাউন্টের সাথে মেলেনি।'), { status: 400 });
    }

    const issued = await issueFirestoreSingleUseOtp({
      uid: cur.uid,
      phone: memPhone,
      memberCode: memCode,
      memberName: memName,
      purpose,
      approvalStatus: 'ai_issued',
    });
    if ('blockedError' in issued) {
      throw Object.assign(new Error(issued.blockedError), { status: 429 });
    }

    return {
      ok: true,
      otpCode: issued.otpCode,
      expiresAt: issued.expiresAt,
      expiryMinutes: issued.expiryMinutes,
      purpose,
      message: `পরিচয় যাচাই হয়েছে। আপনার ৬ সংখ্যার একবারের OTP: ${issued.otpCode} (মেয়াদ ২ মিনিট)।`,
    };
  }

  // 11. Forgot Password Flow (Server-verified only — never read OTP hashes or mint reset tokens on the client)
  if (
    (cleanPath === '/api/auth/forgot-password/check-phone' ||
      cleanPath === '/api/auth/forgot-password/verify-otp') &&
    method === 'POST'
  ) {
    const bases = await resolveExpressSyncBaseUrls();
    for (const base of bases) {
      try {
        const resp = await fetch(`${base}${cleanPath}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FRUVELLA' },
          body: JSON.stringify(body || {}),
        });
        const data = await resp.json().catch(() => null);
        if (resp.ok && data) return data;
        if (data?.error) {
          throw Object.assign(new Error(data.error), { status: resp.status });
        }
      } catch (err: any) {
        if (err?.status && err.status < 500) throw err;
      }
    }
    throw Object.assign(
      new Error('পাসওয়ার্ড রিসেট যাচাইয়ের জন্য মূল সার্ভার সংযোগ প্রয়োজন। অনুগ্রহ করে একটু পরে আবার চেষ্টা করুন অথবা গ্রাহক সেবায় যোগাযোগ করুন।'),
      { status: 503 }
    );
  }

  if (cleanPath === '/api/auth/forgot-password/complete' && method === 'POST') {
    const { phone, resetToken, newPassword, confirmPassword } = body || {};
    const cleanPhone = normalizeBdPhoneClient(phone);
    if (!cleanPhone || !resetToken || !newPassword || String(newPassword).length < 6) {
      throw Object.assign(new Error('সঠিক তথ্য ও কমপক্ষে ৬ অক্ষরের নতুন পাসওয়ার্ড দিন।'), { status: 400 });
    }
    if (confirmPassword !== undefined && String(newPassword) !== String(confirmPassword)) {
      throw Object.assign(new Error('নতুন পাসওয়ার্ড এবং নিশ্চিত পাসওয়ার্ড মেলেনি।'), { status: 400 });
    }

    // Complete password reset strictly on the server (never read/write password_reset_tokens from client)
    const bases = await resolveExpressSyncBaseUrls();
    for (const base of bases) {
      try {
        const resp = await fetch(`${base}/api/auth/forgot-password/complete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'FRUVELLA' },
          body: JSON.stringify({ phone: cleanPhone, resetToken, newPassword, confirmPassword }),
        });
        const data = await resp.json().catch(() => null);
        if (resp.ok && data) return data;
        if (data?.error) {
          throw Object.assign(new Error(data.error), { status: resp.status });
        }
      } catch (err: any) {
        if (err?.status && err.status < 500) throw err;
      }
    }
    throw Object.assign(
      new Error('পাসওয়ার্ড পরিবর্তনের জন্য মূল সার্ভার সংযোগ প্রয়োজন। অনুগ্রহ করে একটু পরে আবার চেষ্টা করুন।'),
      { status: 503 }
    );
  }


  // 12. /api/me (Single parallel batch of all needed member queries — no sequential waterfall)
  if (cleanPath === '/api/me') {
    const tMeStart = nowPerfMs();
    await authPersistenceReady;
    const cur = auth.currentUser;
    if (!cur || isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(
        new Error('আপনার Firebase লগইন সেশন পাওয়া যায়নি। অনুগ্রহ করে আবার লগইন করুন।'),
        { status: 401, code: 'auth/no-current-user' }
      );
    }
    const forceMeRefresh = queryParams.get('fresh') === '1';
    const cachedMe = _meCache.get(cur.uid);
    if (!forceMeRefresh && cachedMe && Date.now() - cachedMe.ts < ME_CACHE_TTL_MS) {
      recordMeHydrationTiming(nowPerfMs() - tMeStart, { cache_hit: 0 });
      return cachedMe.data;
    }

    const meSubqueries: Record<string, number> = {};
    const timed = <T,>(key: string, promiseFn: () => Promise<T>): Promise<T> => {
      const t0 = nowPerfMs();
      return promiseFn().finally(() => {
        meSubqueries[key] = nowPerfMs() - t0;
      });
    };

    const readMemberDocWithRetry = async () => {
      let memSnap: import('firebase/firestore').DocumentSnapshot | null = null;
      let lastReadErr: any = null;
      const retryDelays = [250, 600];
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          memSnap =
            attempt === 0 && !forceMeRefresh
              ? await getDoc(doc(db, 'members', cur.uid))
              : await getDocFromServer(doc(db, 'members', cur.uid)).catch(() => getDoc(doc(db, 'members', cur.uid)));
          if (!memSnap.exists() && attempt === 0) {
            try {
              const srvSnap = await getDocFromServer(doc(db, 'members', cur.uid));
              memSnap = srvSnap;
            } catch (srvErr: any) {
              lastReadErr = srvErr;
              memSnap = null;
              await new Promise((r) => setTimeout(r, retryDelays[attempt]));
              continue;
            }
          }
          lastReadErr = null;
          break;
        } catch (readErr: any) {
          lastReadErr = readErr;
          const code = String(readErr?.code || '');
          if (attempt < 2) {
            if (code === 'permission-denied' || code === 'unauthenticated') {
              await cur.getIdToken(true).catch(() => {});
            }
            await new Promise((r) => setTimeout(r, retryDelays[attempt] || 400));
            continue;
          }
        }
      }
      return { memSnap, lastReadErr };
    };

    const [
      memReadRes,
      isDel,
      clockOffsetMs,
      liveSettings,
      txSnap,
      subRes,
      topRes,
      paSnap,
      topSnap,
      wSnap,
      notifSnaps,
      wcSnap,
      teamData,
    ] = await Promise.all([
      timed('member_doc', readMemberDocWithRetry),
      timed('deleted_check', () => isDeletedMemberInFirestore(cur.uid, null).catch(() => false)),
      timed('clock_sync', () => syncServerClockOffset().catch(() => 0)),
      timed('app_settings', () => loadMergedAppSettings().catch(() => ({ ...DEFAULT_APP_SETTINGS }))),
      timed('transactions', () => {
        const q = query(collection(db, 'transactions'), where('uid', '==', cur.uid), limit(250));
        return (forceMeRefresh ? getDocsFromServer(q).catch(() => getDocs(q)) : getDocs(q)).catch(() => null);
      }),
      timed('orders_sub', () => {
        const q = query(collection(db, 'members', cur.uid, 'orders'), limit(100));
        return (forceMeRefresh ? getDocsFromServer(q).catch(() => getDocs(q)) : getDocs(q))
          .then((snap) => ({ ok: true as const, snap }))
          .catch(() => ({ ok: false as const, snap: null }));
      }),
      timed('orders_top', () => {
        const q = query(collection(db, 'orders'), where('uid', '==', cur.uid), limit(100));
        return (forceMeRefresh ? getDocsFromServer(q).catch(() => getDocs(q)) : getDocs(q))
          .then((snap) => ({ ok: true as const, snap }))
          .catch(() => ({ ok: false as const, snap: null }));
      }),
      timed('payment_accounts', () =>
        getDocs(query(collection(db, 'payment_accounts'), where('uid', '==', cur.uid), limit(30))).catch(() => null)
      ),
      timed('topup_requests', () =>
        getDocs(query(collection(db, 'topup_requests'), where('uid', '==', cur.uid), limit(40))).catch(() => null)
      ),
      timed('withdraw_requests', () =>
        getDocs(query(collection(db, 'withdraw_requests'), where('uid', '==', cur.uid), limit(40))).catch(() => null)
      ),
      timed('notifications', () =>
        Promise.all([
          getDocs(query(collection(db, 'notifications'), where('uid', '==', null), limit(15))).catch(() => null),
          getDocs(query(collection(db, 'notifications'), where('uid', '==', cur.uid), limit(20))).catch(() => null),
        ])
      ),
      timed('weekly_salary_claims', () =>
        getDocs(query(collection(db, 'weekly_salary_claims'), where('uid', '==', cur.uid), limit(20))).catch(() => null)
      ),
      timed('team_members', () =>
        fetchMemberTeamTiersFromFirestore(cur.uid).catch(() => ({
          referrals: [],
          B: [],
          C: [],
          D: [],
          weeklyInviteCount: 0,
          weekKey: '',
        }))
      ),
    ]);

    const { memSnap, lastReadErr } = memReadRes;
    if (!memSnap) {
      const errCode = String(lastReadErr?.code || '').trim();
      const errMsg = String(lastReadErr?.message || 'প্রোফাইল লোড করতে সমস্যা হয়েছে, আবার চেষ্টা করুন।').trim();
      throw Object.assign(
        new Error(errCode ? `প্রোফাইল লোড করা যায়নি (${errCode}): ${errMsg}` : errMsg),
        { status: 503, code: errCode || 'firestore/unavailable' }
      );
    }

    if (isDel) {
      _meCache.delete(cur.uid);
      if (!isMemberAuthTransitionInProgress() && !isMemberRegistrationInProgress()) {
        await signOut(auth).catch(() => {});
      }
      throw Object.assign(new Error('আপনার অ্যাকাউন্টটি ডিলিট করা হয়েছে বা পাওয়া যায়নি।'), {
        status: 401,
        accountDeleted: true,
      });
    }
    if (!memSnap.exists()) {
      _meCache.delete(cur.uid);
      throw Object.assign(new Error('সদস্য প্রোফাইল Firestore-এ পাওয়া যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন বা সাপোর্টে যোগাযোগ করুন।'), {
        status: 401,
        code: 'member/not-found',
      });
    }
    const user: UserProfile = firestoreMemberToUserProfile(cur.uid, memSnap.data() as Record<string, any>);
    if (user.phone && user.name) {
      computePhoneNameHash(user.phone, user.name)
        .then((nh) =>
          updateDoc(doc(db, 'phone_index', user.phone), {
            name_hash: nh,
            updatedAt: serverTimestamp(),
          })
        )
        .catch(() => {});
    }
    // Non-destructive self-heal of referral index & upline B/C/D team edges (fingerprint-cached)
    void ensureMemberReferralTreeInFirestore(cur.uid, user).catch(() => {});

    // Transactions (read alongside orders so /api/me accurately marks claimed_today & cooldown)
    let transactions: any[] = [];
    let todayReceived = 0;
    let yesterdayReceived = 0;
    const dailyPayoutLatestMsByOrder = new Map<string, number>();
    const effectiveTxNowMs = Date.now() + clockOffsetMs;
    const todayBdDay = toBangladeshDateKey(effectiveTxNowMs);
    const yestBdDay = toBangladeshDateKey(effectiveTxNowMs - 86400 * 1000);
    if (txSnap) {
      transactions = txSnap.docs
        .map((d, i) => {
          const td = d.data();
          const createdTsMs = parseFirestoreTimestampMs(td.createdAt);
          const createdIsoMs = parseFirestoreTimestampMs(td.created_at);
          const bestTxMs = Number.isFinite(createdTsMs) ? createdTsMs : createdIsoMs;
          const createdAtStr = Number.isFinite(bestTxMs)
            ? new Date(bestTxMs).toISOString()
            : String(td.created_at || new Date().toISOString());
          if (td.type === 'daily_payout' && td.status === 'completed') {
            const txBdDay = Number.isFinite(bestTxMs) ? toBangladeshDateKey(bestTxMs) : '';
            if (txBdDay === todayBdDay) todayReceived += Number(td.amount || 0);
            else if (txBdDay === yestBdDay) yesterdayReceived += Number(td.amount || 0);
            if (Number.isFinite(bestTxMs)) {
              const refOrd = String(td.reference_id || '').trim();
              if (refOrd) {
                const prevMax = dailyPayoutLatestMsByOrder.get(refOrd) || 0;
                if (bestTxMs > prevMax) dailyPayoutLatestMsByOrder.set(refOrd, bestTxMs);
              }
              const txNumMatch = String(td.tx_number || d.id).trim().match(/^PAY_(.+)_D(\d+)$/);
              if (txNumMatch && txNumMatch[1]) {
                const parsedOrdKey = txNumMatch[1];
                const prevMax = dailyPayoutLatestMsByOrder.get(parsedOrdKey) || 0;
                if (bestTxMs > prevMax) dailyPayoutLatestMsByOrder.set(parsedOrdKey, bestTxMs);
              }
            }
          }
          return {
            id: i + 1,
            tx_number: String(td.tx_number || d.id),
            user_id: user.id,
            type: String(td.type || ''),
            amount: Number(td.amount || 0),
            balance_after:
              td.balance_after === null || td.balance_after === undefined
                ? null
                : Number(td.balance_after),
            status: String(td.status || 'completed'),
            reference_id: td.reference_id || null,
            description_bn: String(td.description_bn || ''),
            created_at: createdAtStr,
          };
        })
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    }

    // Orders (merge members/{uid}/orders + top-level /orders; never silently cache empty on read error)
    let orders: OrderRecord[] = [];
    let ordersFetchFailed = false;
    try {
      const terminalOrderStatuses = new Set(['completed', 'cancelled', 'refunded', 'missed_window']);
      const rawWinH = Number(liveSettings?.first_window_hours || '24');
      const liveFirstHours = Number.isFinite(rawWinH) && rawWinH >= 1 && rawWinH <= 168 ? Math.floor(rawWinH) : 24;
      const liveSecondHours = Number(liveSettings?.second_window_hours || '24') || 24;
      if (!subRes.ok) {
        ordersFetchFailed = true;
      }
      const orderByNum = new Map<string, Record<string, any>>();
      const ingestDocs = (snap: any, isSub: boolean) => {
        if (!snap) return;
        for (const d of snap.docs) {
          const od = d.data() as Record<string, any>;
          const docId = String(d.id || '').trim();
          const orderNum = String(od.order_number || docId).trim();
          if (!orderNum) continue;
          const prev = orderByNum.get(orderNum);
          if (!prev) {
            orderByNum.set(orderNum, {
              ...od,
              order_number: orderNum,
              ...(isSub && docId ? { __subDocId: docId } : { __topDocId: docId }),
            });
            continue;
          }
          const prevDays = Number(prev.days_claimed || 0);
          const nextDays = Number(od.days_claimed || 0);
          const prevTerminal = terminalOrderStatuses.has(String(prev.status || ''));
          const nextTerminal = terminalOrderStatuses.has(String(od.status || ''));
          const prevClaimMs = Math.max(
            Number.isFinite(parseFirestoreTimestampMs(prev.claimed_at)) ? parseFirestoreTimestampMs(prev.claimed_at) : 0,
            Number.isFinite(parseFirestoreTimestampMs(prev.payout_verified_at)) ? parseFirestoreTimestampMs(prev.payout_verified_at) : 0
          ) || NaN;
          const nextClaimMs = Math.max(
            Number.isFinite(parseFirestoreTimestampMs(od.claimed_at)) ? parseFirestoreTimestampMs(od.claimed_at) : 0,
            Number.isFinite(parseFirestoreTimestampMs(od.payout_verified_at)) ? parseFirestoreTimestampMs(od.payout_verified_at) : 0
          ) || NaN;
          const pickNext =
            nextDays > prevDays ||
            (nextTerminal && !prevTerminal) ||
            (nextDays === prevDays && Number.isFinite(nextClaimMs) && (!Number.isFinite(prevClaimMs) || nextClaimMs > prevClaimMs)) ||
            (nextDays === prevDays && !prev.ordered_at && od.ordered_at);
          const latestClaimMsForMerge = Math.max(
            Number.isFinite(prevClaimMs) ? prevClaimMs : 0,
            Number.isFinite(nextClaimMs) ? nextClaimMs : 0
          );
          const mergedAnchorMs = Number(od.claim_anchor_ms || prev.claim_anchor_ms || 0);
          const mergedAnchorAt = od.claim_anchor_at || prev.claim_anchor_at || null;
          orderByNum.set(orderNum, {
            ...(pickNext ? od : prev),
            order_number: orderNum,
            __subDocId: isSub && docId ? docId : prev.__subDocId || docId,
            __topDocId: !isSub && docId ? docId : prev.__topDocId || '',
            days_claimed: Math.max(prevDays, nextDays),
            ...(mergedAnchorMs > 0 ? { claim_anchor_ms: mergedAnchorMs } : {}),
            ...(mergedAnchorAt ? { claim_anchor_at: mergedAnchorAt } : {}),
            ...(latestClaimMsForMerge > 0
              ? {
                  claimed_at: new Date(latestClaimMsForMerge).toISOString(),
                  payout_verified_at: new Date(latestClaimMsForMerge).toISOString(),
                }
              : {}),
            status: nextTerminal ? od.status : prevTerminal ? prev.status : (pickNext ? od.status : prev.status),
          });
        }
      };
      ingestDocs(subRes.snap, true);
      ingestDocs(topRes.snap, false);

      const effectiveMeNowMs = Date.now() + clockOffsetMs;
      const effectiveTodayBdDay = toBangladeshDateKey(effectiveMeNowMs);
      const effectiveYestBdDay = toBangladeshDateKey(effectiveMeNowMs - 86400 * 1000);

      // Direct deterministic PAY_{id}_D{days} / D{days+1} lookup per active order so >250 transactions
      // or lagging days_claimed/claimed_at can NEVER cause a paid order to show a wrong Claim/Timer state.
      const orderPayProbeMeta = new Map<string, { txMs: number; paidNextDay: boolean; maxPaidDay: number; paidNextAmt: number; txBdDay: string }>();
      const readTxDoc = (txId: string) => {
        const ref = doc(db, 'transactions', txId);
        return (forceMeRefresh ? getDocFromServer(ref).catch(() => getDoc(ref)) : getDoc(ref)).catch(() => null);
      };
      const probeTasks: Array<Promise<void>> = [];
      for (const od of orderByNum.values()) {
        const orderNumStr = String(od.order_number || '').trim();
        const subDocId = String(od.__subDocId || orderNumStr).trim();
        const claimedDays = Math.max(0, Math.floor(Number(od.days_claimed || 0) || 0));
        const totalDays = Math.max(1, Math.floor(Number(od.total_days || 1) || 1));
        const isTerminal = terminalOrderStatuses.has(String(od.status || ''));
        if (isTerminal || claimedDays >= totalDays) continue;

        const candIds = Array.from(new Set([subDocId, orderNumStr, String(od.id || '')].filter(Boolean)));
        const dayNums = Array.from(
          new Set([claimedDays >= 1 ? claimedDays : 0, claimedDays + 1, claimedDays + 2].filter((n) => n >= 1 && n <= totalDays))
        );
        for (const cid of candIds) {
          for (const dn of dayNums) {
            const txId = `PAY_${cid}_D${dn}`;
            probeTasks.push(
              readTxDoc(txId).then((snap) => {
                if (!snap || !snap.exists()) return;
                const td = snap.data() as Record<string, any>;
                if (
                  String(td.uid || '') !== cur.uid ||
                  String(td.status || '') !== 'completed' ||
                  String(td.type || '') !== 'daily_payout'
                ) {
                  return;
                }
                const ts = parseFirestoreTimestampMs(td.createdAt);
                const isoTs = parseFirestoreTimestampMs(td.created_at);
                const bestMs = Number.isFinite(ts) ? ts : isoTs;
                if (!Number.isFinite(bestMs) || bestMs <= 0) return;
                const prevProbe = orderPayProbeMeta.get(orderNumStr) ||
                  orderPayProbeMeta.get(subDocId) ||
                  (od.id ? orderPayProbeMeta.get(String(od.id)) : null) || {
                    txMs: 0,
                    paidNextDay: false,
                    maxPaidDay: 0,
                    paidNextAmt: 0,
                    txBdDay: '',
                  };
                const isNextDayPaid = dn === claimedDays + 1;
                const txBd = toBangladeshDateKey(bestMs);
                const updatedProbe = {
                  txMs: Math.max(prevProbe.txMs, bestMs),
                  paidNextDay: prevProbe.paidNextDay || isNextDayPaid,
                  maxPaidDay: Math.max(prevProbe.maxPaidDay, dn),
                  paidNextAmt: isNextDayPaid ? Math.max(prevProbe.paidNextAmt, Number(td.amount || 0)) : prevProbe.paidNextAmt,
                  txBdDay: bestMs >= prevProbe.txMs ? txBd : prevProbe.txBdDay,
                };
                for (const k of [orderNumStr, subDocId, String(od.id || '')].filter(Boolean)) {
                  orderPayProbeMeta.set(k, updatedProbe);
                  const prevMapMax = dailyPayoutLatestMsByOrder.get(k) || 0;
                  if (bestMs > prevMapMax) {
                    dailyPayoutLatestMsByOrder.set(k, bestMs);
                  }
                }
                if (
                  txBd === effectiveTodayBdDay &&
                  !transactions.some((t) => String(t.tx_number || '') === txId)
                ) {
                  todayReceived = Math.round((todayReceived + Number(td.amount || 0)) * 100) / 100;
                } else if (
                  txBd === effectiveYestBdDay &&
                  !transactions.some((t) => String(t.tx_number || '') === txId)
                ) {
                  yesterdayReceived = Math.round((yesterdayReceived + Number(td.amount || 0)) * 100) / 100;
                }
              })
            );
          }
        }
      }
      if (probeTasks.length > 0) {
        await Promise.all(probeTasks);
      }

      const preparedOrders = Array.from(orderByNum.values()).map((od, i) => {
        const orderNumStr = String(od.order_number || '');
        const subDocId = String(od.__subDocId || orderNumStr);
        const orderedAtMs = new Date(od.ordered_at || Date.now()).getTime();
        const rawClaimedDays = Math.max(0, Math.floor(Number(od.days_claimed || 0) || 0));
        const probe = orderPayProbeMeta.get(orderNumStr) ||
          orderPayProbeMeta.get(subDocId) ||
          (od.id ? orderPayProbeMeta.get(String(od.id)) : undefined);
        const totalDays = Math.max(1, Math.floor(Number(od.total_days || 1) || 1));
        const claimedDays = Math.min(
          totalDays,
          Math.max(rawClaimedDays, probe?.maxPaidDay || 0, probe?.paidNextDay ? rawClaimedDays + 1 : 0)
        );
        const storedFirstMs = od.first_24h_ends_at ? new Date(od.first_24h_ends_at).getTime() : NaN;
        const createdTsMs = typeof od.createdAt?.toDate === 'function' ? od.createdAt.toDate().getTime() : NaN;
        // Strictly use real completed daily_payout transaction timestamps to determine claimedToday!
        const payoutTxMsCandidates = [
          dailyPayoutLatestMsByOrder.get(orderNumStr) || NaN,
          dailyPayoutLatestMsByOrder.get(subDocId) || NaN,
          probe?.txMs || NaN,
        ].filter((ms) => Number.isFinite(ms) && ms > 0);
        const latestDailyPayoutMs = payoutTxMsCandidates.length > 0 ? Math.max(...payoutTxMsCandidates) : NaN;
        const latestClaimMs = Number.isFinite(latestDailyPayoutMs) ? latestDailyPayoutMs : NaN;
        const claimedTodayFlag =
          (Boolean(probe?.txBdDay) && effectiveTodayBdDay !== '' && probe?.txBdDay === effectiveTodayBdDay) ||
          (Number.isFinite(latestDailyPayoutMs) &&
            effectiveTodayBdDay !== '' &&
            toBangladeshDateKey(latestDailyPayoutMs) === effectiveTodayBdDay);
        const orderAnchorMs = computeFixedClaimAnchorMs({
          claimAnchorMs: od.claim_anchor_ms,
          claimAnchorAt: od.claim_anchor_at,
          storedFirstMs,
          orderedAtMs,
          createdTsMs,
          firstHours: liveFirstHours,
          fallbackNowMs: effectiveMeNowMs,
        });
        return {
          od,
          i,
          orderNumStr,
          orderedAtMs,
          totalDays,
          rawClaimedDays,
          claimedDays,
          storedFirstMs,
          createdTsMs,
          latestClaimMs,
          claimedTodayFlag,
          orderAnchorMs,
        };
      });

      const unifiedCandidates: UnifiedSlotOrderCandidate[] = preparedOrders.map((p) => ({
        status: String(p.od.status || ''),
        daysClaimed: p.claimedDays,
        totalDays: p.totalDays,
        anchorMs: p.orderAnchorMs,
        firstEndsMs: p.storedFirstMs,
        orderedAtMs: p.orderedAtMs,
        createdTsMs: p.createdTsMs,
        latestClaimMs: p.latestClaimMs,
        claimedToday: p.claimedTodayFlag,
      }));
      const memberUnifiedSlotMs = resolveMemberUnifiedSlotMs({
        savedMemberSlotMs: user.daily_claim_slot_ms,
        orders: unifiedCandidates,
        nowMs: effectiveMeNowMs,
        firstHours: liveFirstHours,
      });
      if (isValidEpochSlotMs(memberUnifiedSlotMs)) {
        user.daily_claim_slot_ms = Math.round(memberUnifiedSlotMs);
      }

      orders = preparedOrders.map((p) => {
        const {
          od,
          i,
          orderNumStr,
          orderedAtMs,
          totalDays,
          claimedDays,
          storedFirstMs,
          createdTsMs,
          latestClaimMs,
          claimedTodayFlag,
          orderAnchorMs,
        } = p;
        const effectiveAnchorMs = isValidEpochSlotMs(memberUnifiedSlotMs)
          ? Math.round(memberUnifiedSlotMs)
          : orderAnchorMs;
        const purchaseBaseMs = resolveOrderPurchaseBaseMs({
          orderedAtMs,
          createdTsMs,
          storedFirstMs,
          fallbackAnchorMs: orderAnchorMs,
          firstHours: liveFirstHours,
        });
        const cycleSchedule = evaluateFixedCycleSchedule({
          purchaseMs: purchaseBaseMs,
          latestClaimMs,
          nowMs: effectiveMeNowMs,
          daysClaimed: claimedDays,
          totalDays,
          firstHours: liveFirstHours,
        });
        const canonicalFirstMs = cycleSchedule.nextUnlockMs;
        const displayFirstIso = new Date(canonicalFirstMs).toISOString();
        const storedSecondMs = od.second_24h_ends_at ? new Date(od.second_24h_ends_at).getTime() : NaN;
        const canonicalSecondMs = Number.isFinite(storedSecondMs)
          ? Math.max(storedSecondMs, canonicalFirstMs)
          : canonicalFirstMs + liveSecondHours * 3600 * 1000;
        const displaySecondIso = new Date(canonicalSecondMs).toISOString();
        const rawStartMs = Number.isFinite(purchaseBaseMs) ? purchaseBaseMs : orderedAtMs;
        const canonicalTermEndMs =
          claimedDays >= totalDays && Number.isFinite(rawStartMs)
            ? rawStartMs + (totalDays * liveFirstHours + liveSecondHours) * 3600 * 1000
            : NaN;
        const displayTermEndIso = Number.isFinite(canonicalTermEndMs)
          ? new Date(canonicalTermEndMs).toISOString()
          : undefined;
        const { __subDocId: _dropSub, __topDocId: _dropTop, ...cleanOd } = od;
        const finalStatus =
          claimedDays >= totalDays && !terminalOrderStatuses.has(String(od.status || ''))
            ? 'completed'
            : !terminalOrderStatuses.has(String(od.status || ''))
              ? cycleSchedule.canClaim
                ? 'claim_window_open'
                : 'waiting_24h'
              : od.status;
        const normalizedLastClaimIso = Number.isFinite(latestClaimMs)
          ? new Date(latestClaimMs).toISOString()
          : Number.isFinite(parseFirestoreTimestampMs(od.claimed_at))
            ? new Date(parseFirestoreTimestampMs(od.claimed_at)).toISOString()
            : null;
        return {
          id: i + 1,
          user_id: user.id,
          product_name_en: od.product_name_bn || '',
          product_bonus_amount: Number(od.product_bonus_amount || 0),
          bonus_eligible: 1,
          ...(cleanOd as any),
          days_claimed: claimedDays,
          status: finalStatus,
          first_24h_ends_at: displayFirstIso,
          second_24h_ends_at: displaySecondIso,
          claim_anchor_at: new Date(effectiveAnchorMs).toISOString(),
          claim_anchor_ms: Math.round(effectiveAnchorMs),
          ...(Number.isFinite(purchaseBaseMs) && purchaseBaseMs > 0
            ? { effective_purchase_ms: purchaseBaseMs }
            : {}),
          claimed_today: cycleSchedule.blockReasonKind === 'already_claimed_cycle' ? 1 : 0,
          claimed_at: normalizedLastClaimIso || (typeof od.claimed_at === 'string' ? od.claimed_at : null),
          last_claimed_at: normalizedLastClaimIso,
          ...(displayTermEndIso ? { term_ends_at: displayTermEndIso } : { term_ends_at: undefined }),
          order_number: orderNumStr,
        };
      });
    } catch {
      ordersFetchFailed = true;
    }

    // Product purchase counts for max_per_user UI & validation (by both numeric ID and canonical slug)
    const productPurchaseCounts: Record<number, number> = {};
    const productPurchaseCountsBySlug: Record<string, number> = {};
    for (const o of orders) {
      if (!['cancelled', 'refunded'].includes(String(o.status))) {
        const q = Number(o.quantity || 1);
        const pid = Number(o.product_id || 0);
        if (pid > 0) {
          productPurchaseCounts[pid] = (productPurchaseCounts[pid] || 0) + q;
        }
        const pslug = String((o as any).product_slug || '').trim();
        if (pslug) {
          productPurchaseCountsBySlug[pslug] = (productPurchaseCountsBySlug[pslug] || 0) + q;
        }
      }
    }

    // Payment Accounts (Rule 5: strictly return the single locked approved account, auto-promoting legacy first-time pending if no approved exists)
    let paymentAccounts: any[] = [];
    if (paSnap) {
      try {
        const resolved = await resolveLockedPaymentAccountDocs(paSnap.docs, true);
        if (resolved.selectedDoc && resolved.selectedData) {
          const pd = resolved.selectedData;
          const updatedIso =
            typeof pd.updatedAt?.toDate === 'function'
              ? pd.updatedAt.toDate().toISOString()
              : typeof pd.createdAt?.toDate === 'function'
                ? pd.createdAt.toDate().toISOString()
                : String(pd.updated_at || pd.created_at || new Date().toISOString());
          paymentAccounts = [
            {
              id: 1,
              docId: resolved.selectedDoc.id,
              user_id: user.id,
              method: pd.method === 'nagad' ? 'nagad' : 'bkash',
              account_holder: String(pd.account_holder || ''),
              account_number: String(pd.account_number || ''),
              approval_status: 'approved',
              is_primary: 1,
              updated_at: updatedIso,
            },
          ];
        }
      } catch {
        // ignore
      }
    }

    // Payment Change Requests are no longer active for members under locked-account policy
    const paymentChangeRequests: any[] = [];

    // Topups
    let topups: TopupRequest[] = [];
    if (topSnap) {
      topups = topSnap.docs
        .map((d, i) => {
          const td = d.data() as Record<string, any>;
          const createdIso =
            typeof td.createdAt?.toDate === 'function'
              ? td.createdAt.toDate().toISOString()
              : String(td.created_at || new Date().toISOString());
          return {
            id: i + 1,
            request_number: String(td.request_number || d.id),
            user_id: user.id,
            channel: td.channel === 'nagad' || td.method === 'nagad' ? 'nagad' : 'bkash',
            wallet_number: String(td.wallet_number || td.target_number || ''),
            trx_id: String(td.trx_id || ''),
            amount: Number(td.amount || 0),
            status: (td.status as TopupRequest['status']) || 'pending',
            screenshot_url: td.screenshot_url ? String(td.screenshot_url) : null,
            admin_note: td.admin_note ? String(td.admin_note) : null,
            created_at: createdIso,
          } as TopupRequest;
        })
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    }

    // Withdrawals
    let withdrawals: WithdrawRequest[] = [];
    if (wSnap) {
      withdrawals = wSnap.docs
        .map((d, i) => {
          const wd = d.data() as Record<string, any>;
          const createdIso =
            typeof wd.createdAt?.toDate === 'function'
              ? wd.createdAt.toDate().toISOString()
              : String(wd.created_at || new Date().toISOString());
          return { id: i + 1, request_number: d.id, ...wd, created_at: createdIso } as WithdrawRequest;
        })
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    }

    // Notifications (Split query: global uid == null + personal uid == cur.uid to satisfy hardened rules!)
    let notifications: any[] = [];
    if (notifSnaps) {
      const [globalNotifs, myNotifs] = notifSnaps;
      const seenIds = new Set<string>();
      const merged: any[] = [];
      for (const snap of [myNotifs, globalNotifs]) {
        if (!snap) continue;
        for (const d of snap.docs) {
          if (seenIds.has(d.id)) continue;
          seenIds.add(d.id);
          const nd = d.data();
          merged.push({
            id: merged.length + 1,
            doc_id: d.id,
            title_bn: nd.title_bn || '',
            body_bn: nd.body_bn || '',
            category: nd.category || 'notice',
            is_read: nd.is_read ? 1 : 0,
            requires_ack: Boolean(nd.requires_ack || nd.category === 'debit_notice'),
            deduct_meta: nd.deduct_meta || null,
            acknowledged_at: nd.acknowledged_at || null,
            created_at:
              typeof nd.createdAt?.toDate === 'function'
                ? nd.createdAt.toDate().toISOString()
                : String(nd.created_at || new Date().toISOString()),
          });
        }
      }
      notifications = merged.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    }

    // Weekly salary claims from weekly_salary_claims
    const claimedTiers: number[] = wcSnap
      ? wcSnap.docs.map((d) => Number(d.data().tierCount || d.data().tier_count || 0)).filter((n) => n > 0)
      : [];

    const mePayload = {
      user,
      orders,
      paymentAccounts,
      paymentChangeRequests,
      dailyLedgers: [],
      transactions,
      topups,
      withdrawals,
      referrals: teamData.referrals,
      teamTiers: {
        B: teamData.B,
        C: teamData.C,
        D: teamData.D,
        percents: {
          B: Number(liveSettings.referral_tier_b_percent ?? 9),
          C: Number(liveSettings.referral_tier_c_percent ?? 6),
          D: Number(liveSettings.referral_tier_d_percent ?? 3),
        },
        fixedAmounts: {
          B: (() => {
            const s = String(liveSettings.referral_tier_b_amount ?? '').trim();
            if (s === '') return null;
            const n = Number(s);
            return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
          })(),
          C: (() => {
            const s = String(liveSettings.referral_tier_c_amount ?? '').trim();
            if (s === '') return null;
            const n = Number(s);
            return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
          })(),
          D: (() => {
            const s = String(liveSettings.referral_tier_d_amount ?? '').trim();
            if (s === '') return null;
            const n = Number(s);
            return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
          })(),
        },
      },
      notifications,
      todayReceived,
      yesterdayReceived,
      weeklySalary: {
        weekKey: teamData.weekKey,
        weeklyInviteCount: teamData.weeklyInviteCount,
        claimedTiers,
      },
      productPurchaseCounts,
      productPurchaseCountsBySlug,
      ordersFetchFailed,
      supportUnreadCount: 0,
      serverNow: new Date(Date.now() + clockOffsetMs).toISOString(),
      serverClockOffsetMs: Math.round(clockOffsetMs),
    };
    if (!ordersFetchFailed) {
      _meCache.set(cur.uid, { ts: Date.now(), data: mePayload });
    }
    recordMeHydrationTiming(nowPerfMs() - tMeStart, meSubqueries);
    return mePayload;
  }

  // 13. Topup Active Numbers (Strictly Admin configured numbers only)
  if (cleanPath === '/api/topups/active-numbers') {
    const normType = (v: unknown): MerchantAccountType =>
      v === 'agent' || v === 'payment' ? v : 'personal';
    const advance = path.includes('rotate=1');
    const pickActiveEntry = (entries: any[], mode: string, ch: 'bkash' | 'nagad') => {
      const active = entries.filter((e: any) => e && e.enabled !== false && String(e.number || '').trim());
      if (active.length === 0) return null;
      if (mode === 'primary') {
        return active.find((e: any) => e.isPrimary) || active[0];
      }
      const rotKey = `fruvella_rot_idx_${ch}`;
      let idx = 0;
      try {
        idx = Number(sessionStorage.getItem(rotKey) || '0') || 0;
      } catch {
        idx = 0;
      }
      const primaryIdx = active.findIndex((e: any) => e.isPrimary);
      if (idx === 0 && !advance && primaryIdx >= 0) {
        return active[primaryIdx];
      }
      const chosen = active[idx % active.length] || active[0];
      if (advance && active.length > 1) {
        try {
          sessionStorage.setItem(rotKey, String((idx + 1) % active.length));
        } catch {
          // ignore
        }
      }
      return chosen;
    };

    let bkash = '';
    let nagad = '';
    let bkashType: MerchantAccountType = 'personal';
    let nagadType: MerchantAccountType = 'personal';
    let bkashEnabled = true;
    let nagadEnabled = true;
    try {
      const snap = await getDoc(doc(db, 'public_config', 'payment_channels'));
      if (snap.exists()) {
        const d = snap.data();
        bkashEnabled = d.bkash_enabled !== false;
        nagadEnabled = d.nagad_enabled !== false;
        const bkMode = d.bkash_selection_mode === 'primary' ? 'primary' : 'rotate';
        const ngMode = d.nagad_selection_mode === 'primary' ? 'primary' : 'rotate';
        const bk = pickActiveEntry(Array.isArray(d.bkash_entries) ? d.bkash_entries : [], bkMode, 'bkash');
        const ng = pickActiveEntry(Array.isArray(d.nagad_entries) ? d.nagad_entries : [], ngMode, 'nagad');
        if (bk) {
          bkash = String(bk.number || '').trim();
          bkashType = normType(bk.account_type);
        }
        if (ng) {
          nagad = String(ng.number || '').trim();
          nagadType = normType(ng.account_type);
        }
      }
    } catch {
      // fallback
    }
    if (!bkash || !nagad) {
      const s = await loadMergedAppSettings(true);
      if (!bkash) {
        try {
          const parsedBk = JSON.parse(s.bkash_merchants_config || '[]');
          const bk = Array.isArray(parsedBk)
            ? pickActiveEntry(parsedBk, s.bkash_selection_mode === 'primary' ? 'primary' : 'rotate', 'bkash')
            : null;
          if (bk?.number) {
            bkash = String(bk.number).trim();
            bkashType = normType(bk.account_type);
          }
        } catch {
          // ignore
        }
        if (!bkash && s.bkash_merchant) bkash = s.bkash_merchant;
      }
      if (!nagad) {
        try {
          const parsedNg = JSON.parse(s.nagad_merchants_config || '[]');
          const ng = Array.isArray(parsedNg)
            ? pickActiveEntry(parsedNg, s.nagad_selection_mode === 'primary' ? 'primary' : 'rotate', 'nagad')
            : null;
          if (ng?.number) {
            nagad = String(ng.number).trim();
            nagadType = normType(ng.account_type);
          }
        } catch {
          // ignore
        }
        if (!nagad && s.nagad_merchant) nagad = s.nagad_merchant;
      }
      if (s.bkash_enabled !== undefined) bkashEnabled = s.bkash_enabled !== 'false';
      if (s.nagad_enabled !== undefined) nagadEnabled = s.nagad_enabled !== 'false';
    }
    return {
      bkash,
      nagad,
      bkashType,
      nagadType,
      bkashEnabled,
      nagadEnabled,
      activeNumbers: { bkash, nagad },
      activeAccountTypes: { bkash: bkashType, nagad: nagadType },
    };
  }

  // 14. Topup Submit (Idempotent on clientRequestId)
  if (cleanPath === '/api/topups' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('অনুগ্রহ করে লগইন করুন।'), { status: 401 });
    let liveSettings = await loadMergedAppSettings();
    let rawMinTopup = String(liveSettings.min_topup ?? '').trim();
    let minTopup = Number(rawMinTopup);
    if (!rawMinTopup || !Number.isFinite(minTopup) || minTopup <= 0) {
      liveSettings = await loadMergedAppSettings(true);
      rawMinTopup = String(liveSettings.min_topup ?? '').trim();
      minTopup = Number(rawMinTopup);
    }
    if (!rawMinTopup || !Number.isFinite(minTopup) || minTopup <= 0) {
      throw Object.assign(new Error('সর্বনিম্ন টপ-আপ সীমা বর্তমানে লোড করা যাচ্ছে না। অনুগ্রহ করে একটু পর আবার চেষ্টা করুন।'), { status: 503 });
    }
    const { amount, method: payMethod, channel, targetNumber, submittedWalletNumber, trxId, senderNumber, clientRequestId, screenshotUrl } = body;
    const numAmt = Number(amount);
    if (!numAmt || numAmt < minTopup) {
      throw Object.assign(new Error(`সর্বনিম্ন টপ-আপ পরিমাণ ৳${minTopup}।`), { status: 400 });
    }
    const cleanTrx = String(trxId || '').trim();
    if (cleanTrx.length < 4 || cleanTrx.length > 80) {
      throw Object.assign(new Error('দয়া করে TrxID দিন'), { status: 400 });
    }
    const cleanScreenshot = typeof screenshotUrl === 'string' ? screenshotUrl.trim() : '';
    if (!cleanScreenshot) {
      throw Object.assign(new Error('দয়া করে পেমেন্ট স্ক্রিনশট দিন, স্ক্রিনশট ছাড়া জমা দেওয়া যাবে না।'), { status: 400 });
    }
    if (cleanScreenshot.length > 700000) {
      throw Object.assign(new Error('স্ক্রিনশট ফাইলটি অনেক বড়। অনুগ্রহ করে ছোট ছবি আপলোড করুন।'), { status: 400 });
    }
    if (
      cleanScreenshot.length < 30 ||
      !/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(cleanScreenshot)
    ) {
      throw Object.assign(new Error('সঠিক পেমেন্ট স্ক্রিনশট ফরম্যাট দিন।'), { status: 400 });
    }

    const payChannel: 'bkash' | 'nagad' = (channel || payMethod) === 'nagad' ? 'nagad' : 'bkash';
    let resolvedTargetNumber = String(submittedWalletNumber || targetNumber || '').trim();
    if (!resolvedTargetNumber) {
      try {
        const chSnap = await getDoc(doc(db, 'public_config', 'payment_channels'));
        if (chSnap.exists()) {
          const chData = chSnap.data();
          const enabledFlag = payChannel === 'bkash' ? chData.bkash_enabled !== false : chData.nagad_enabled !== false;
          if (!enabledFlag) {
            throw Object.assign(new Error(`এই ${payChannel.toUpperCase()} পেমেন্ট চ্যানেলটি বর্তমানে বন্ধ রয়েছে।`), { status: 400 });
          }
          const entries = (payChannel === 'bkash' ? chData.bkash_entries : chData.nagad_entries) || [];
          const active = entries.filter((e: any) => e && e.enabled !== false && e.number);
          const picked = active.find((e: any) => e.isPrimary) || active[0];
          if (picked?.number) {
            resolvedTargetNumber = String(picked.number).trim();
          }
        }
      } catch (err: any) {
        if (err?.status === 400) throw err;
      }
    }
    if (!resolvedTargetNumber) {
      const sNum = payChannel === 'bkash' ? liveSettings.bkash_merchant : liveSettings.nagad_merchant;
      if (sNum) resolvedTargetNumber = String(sNum).trim();
    }
    if (!resolvedTargetNumber) {
      throw Object.assign(new Error('বর্তমানে এই চ্যানেলের কোনো সক্রিয় পেমেন্ট নম্বর পাওয়া যায়নি।'), { status: 400 });
    }

    const cleanClientReqId = String(clientRequestId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36);
    const clientCacheKey = cleanClientReqId ? `top:${cur.uid}:${cleanClientReqId}` : '';
    const cachedReqNum = clientCacheKey ? issuedRequestNumberByClientKey.get(clientCacheKey) : undefined;
    const reqNum = cachedReqNum || (await generateUniqueFruvellaRequestNumber());
    if (clientCacheKey && !cachedReqNum) {
      issuedRequestNumberByClientKey.set(clientCacheKey, reqNum);
    }
    const topupRef = doc(db, 'topup_requests', reqNum);

    if (cachedReqNum) {
      try {
        const existingSnap = await getDoc(topupRef);
        if (existingSnap.exists()) {
          const ex = existingSnap.data();
          return {
            ok: true,
            topup: {
              id: 1,
              request_number: String(ex.request_number || existingSnap.id),
              channel: ex.channel || ex.method || payChannel,
              wallet_number: String(ex.wallet_number || ex.target_number || resolvedTargetNumber),
              trx_id: String(ex.trx_id || cleanTrx),
              screenshot_url: ex.screenshot_url ? String(ex.screenshot_url) : cleanScreenshot,
              amount: Number(ex.amount || numAmt),
              status: ex.status || 'pending',
              created_at: String(ex.created_at || new Date().toISOString()),
            },
          };
        }
      } catch (err: any) {
        if (err?.code && err.code !== 'permission-denied') {
          throw err;
        }
      }
    }

    const lowerTrx = cleanTrx.toLowerCase();
    const trxHash = await sha256Hex(lowerTrx);
    const imgHash = await sha256Hex(cleanScreenshot);
    const trxProofId = `trx_${trxHash}`;
    const imgProofId = `img_${imgHash}`;
    const trxProofRef = doc(db, 'used_recharge_proofs', trxProofId);
    const imgProofRef = doc(db, 'used_recharge_proofs', imgProofId);

    const createdIso = new Date().toISOString();
    const cleanSender = String(senderNumber || '').trim().slice(0, 20);
    const newTopup: Record<string, any> = {
      request_number: reqNum,
      uid: cur.uid,
      amount: numAmt,
      method: payChannel,
      channel: payChannel,
      target_number: resolvedTargetNumber,
      wallet_number: resolvedTargetNumber,
      sender_number: cleanSender,
      trx_id: cleanTrx,
      screenshot_url: cleanScreenshot,
      status: 'pending',
      created_at: createdIso,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      await runTransaction(db, async (tx) => {
        const [memSnap, trxSnap, imgSnap] = await Promise.all([
          tx.get(doc(db, 'members', cur.uid)),
          tx.get(trxProofRef),
          tx.get(imgProofRef),
        ]);
        if (!memSnap.exists() || String(memSnap.data()?.status || 'active') === 'suspended') {
          throw Object.assign(new Error('আপনার অ্যাকাউন্টটি স্থগিত রয়েছে। অ্যাডমিনের সাথে যোগাযোগ করুন।'), { status: 403 });
        }
        if (trxSnap.exists()) {
          throw Object.assign(
            new Error('এই ট্রানজ্যাকশন আইডি (TrxID) ইতিমধ্যে অন্য কোনো রিচার্জে ব্যবহৃত হয়েছে। একই TrxID পুনরায় ব্যবহার করা যাবে না।'),
            { status: 409 }
          );
        }
        if (imgSnap.exists()) {
          throw Object.assign(
            new Error('এই পেমেন্ট স্ক্রিনশটটি ইতিমধ্যে অন্য কোনো রিচার্জে ব্যবহৃত হয়েছে। একই স্ক্রিনশট পুনরায় ব্যবহার করা যাবে না।'),
            { status: 409 }
          );
        }
        tx.set(topupRef, newTopup);
        tx.set(trxProofRef, {
          proofType: 'trx',
          trx_id: lowerTrx,
          uid: cur.uid,
          topup_request_number: reqNum,
          status: 'pending',
          createdAt: serverTimestamp(),
        });
        tx.set(imgProofRef, {
          proofType: 'screenshot',
          image_hash: imgHash,
          uid: cur.uid,
          topup_request_number: reqNum,
          status: 'pending',
          createdAt: serverTimestamp(),
        });
      });
    } catch (topupTxErr: any) {
      if (topupTxErr?.code === 'permission-denied') {
        throw Object.assign(
          new Error('এই TrxID অথবা পেমেন্ট স্ক্রিনশট ইতিমধ্যে ব্যবহৃত হয়েছে অথবা আবেদনটি যাচাই করা যায়নি।'),
          { status: 409 }
        );
      }
      throw topupTxErr;
    }
    const verifiedTopupSnap = await getDoc(topupRef);
    if (!verifiedTopupSnap.exists()) {
      console.error('[FRUVELLA Firestore Error] Topup write read-back missing:', reqNum);
      throw Object.assign(new Error('ব্যর্থ হয়েছে, আবার চেষ্টা করুন।'), { status: 500 });
    }
    invalidateFirebaseReadCaches({ overview: true, uid: cur.uid });
    return {
      ok: true,
      topup: {
        id: 1,
        request_number: reqNum,
        user_id: 1,
        channel: payChannel,
        wallet_number: resolvedTargetNumber,
        trx_id: cleanTrx,
        screenshot_url: cleanScreenshot,
        amount: numAmt,
        status: 'pending',
        admin_note: null,
        created_at: createdIso,
      },
    };
  }

  // 15. Topup Trx Update
  if (cleanPath.startsWith('/api/topups/') && cleanPath.endsWith('/trx') && method === 'PATCH') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('অনুগ্রহ করে লগইন করুন।'), { status: 401 });
    const cleanTrx = String(body?.trxId || '').trim();
    if (cleanTrx.length < 4) {
      throw Object.assign(new Error('সঠিক ট্রানজ্যাকশন আইডি দিন।'), { status: 400 });
    }
    const idOrNum = cleanPath.split('/')[3];
    const myTops = await getDocs(query(collection(db, 'topup_requests'), where('uid', '==', cur.uid), limit(30)));
    const idxNum = Number(idOrNum);
    const targetDoc =
      myTops.docs.find((d) => d.id === idOrNum || d.data().request_number === idOrNum) ||
      (Number.isInteger(idxNum) && idxNum >= 1 ? myTops.docs[idxNum - 1] : undefined);
    if (!targetDoc) {
      throw Object.assign(new Error('টপ-আপ অনুরোধ পাওয়া যায়নি।'), { status: 404 });
    }
    if (targetDoc.data().status !== 'pending') {
      throw Object.assign(new Error('শুধুমাত্র যাচাইয়ের অপেক্ষায় থাকা অনুরোধের TrxID সংশোধন করা যায়।'), { status: 400 });
    }
    const lowerTrx = cleanTrx.toLowerCase();
    const oldLowerTrx = String(targetDoc.data().trx_id || '').trim().toLowerCase();
    const oldTrxProofRef =
      oldLowerTrx && oldLowerTrx !== lowerTrx
        ? doc(db, 'used_recharge_proofs', `trx_${await sha256Hex(oldLowerTrx)}`)
        : null;
    const lowerTrxHash = await sha256Hex(lowerTrx);
    const trxProofId = `trx_${lowerTrxHash}`;
    const trxProofRef = doc(db, 'used_recharge_proofs', trxProofId);
    const reqNum = targetDoc.data().request_number || targetDoc.id;

    try {
      await runTransaction(db, async (tx) => {
        const [memSnap, trxSnap, oldTrxSnap] = await Promise.all([
          tx.get(doc(db, 'members', cur.uid)),
          tx.get(trxProofRef),
          oldTrxProofRef ? tx.get(oldTrxProofRef) : Promise.resolve(null),
        ]);
        if (!memSnap.exists() || String(memSnap.data()?.status || 'active') === 'suspended') {
          throw Object.assign(new Error('আপনার অ্যাকাউন্টটি স্থগিত রয়েছে। অ্যাডমিনের সাথে যোগাযোগ করুন।'), { status: 403 });
        }
        if (trxSnap.exists()) {
          throw Object.assign(
            new Error('এই ট্রানজ্যাকশন আইডি (TrxID) ইতিমধ্যে অন্য কোনো রিচার্জে ব্যবহৃত হয়েছে।'),
            { status: 409 }
          );
        }
        tx.update(targetDoc.ref, { trx_id: cleanTrx, updatedAt: serverTimestamp() });
        if (
          oldTrxProofRef &&
          oldTrxSnap?.exists() &&
          oldTrxSnap.data()?.uid === cur.uid &&
          oldTrxSnap.data()?.status === 'pending' &&
          oldTrxSnap.data()?.topup_request_number === reqNum
        ) {
          tx.delete(oldTrxProofRef);
        }
        tx.set(trxProofRef, {
          proofType: 'trx',
          trx_id: lowerTrx,
          uid: cur.uid,
          topup_request_number: reqNum,
          status: 'pending',
          createdAt: serverTimestamp(),
        });
      });
    } catch (trxErr: any) {
      if (trxErr?.code === 'permission-denied') {
        throw Object.assign(
          new Error('এই ট্রানজ্যাকশন আইডি (TrxID) ইতিমধ্যে অন্য কোনো রিচার্জে ব্যবহৃত হয়েছে।'),
          { status: 409 }
        );
      }
      throw trxErr;
    }
    return { ok: true, message: 'TrxID আপডেট হয়েছে।', topup: { id: 1, ...targetDoc.data(), trx_id: cleanTrx } };
  }

  // 16. Withdraw Submit (Atomic balance deduction + real payment account + clientRequestId idempotency)
  if (cleanPath === '/api/withdrawals' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('অনুগ্রহ করে লগইন করুন।'), { status: 401 });

    let liveSettings = await loadMergedAppSettings();
    if (liveSettings.maintenance_mode === 'true') {
      throw Object.assign(
        new Error(liveSettings.maintenance_message || 'সিস্টেম রক্ষণাবেক্ষণ চলছে। কিছুক্ষণ পর চেষ্টা করুন।'),
        { status: 503 }
      );
    }
    if (liveSettings.withdraw_enabled === 'false') {
      throw Object.assign(new Error('বর্তমানে টাকা প্রত্যাহার সেবা সাময়িকভাবে বন্ধ রয়েছে।'), { status: 403 });
    }

    const { amount, paymentAccountId, clientRequestId } = body;
    const numAmt = Number(amount);
    let rawMinWdr = String(liveSettings.min_withdraw ?? '').trim();
    let rawMaxWdr = String(liveSettings.max_withdraw ?? '').trim();
    let minWithdraw = Number(rawMinWdr);
    let maxWithdraw = Number(rawMaxWdr);
    if (
      !rawMinWdr ||
      !Number.isFinite(minWithdraw) ||
      minWithdraw <= 0 ||
      !rawMaxWdr ||
      !Number.isFinite(maxWithdraw) ||
      maxWithdraw < minWithdraw
    ) {
      liveSettings = await loadMergedAppSettings(true);
      rawMinWdr = String(liveSettings.min_withdraw ?? '').trim();
      rawMaxWdr = String(liveSettings.max_withdraw ?? '').trim();
      minWithdraw = Number(rawMinWdr);
      maxWithdraw = Number(rawMaxWdr);
    }
    if (
      !rawMinWdr ||
      !Number.isFinite(minWithdraw) ||
      minWithdraw <= 0 ||
      !rawMaxWdr ||
      !Number.isFinite(maxWithdraw) ||
      maxWithdraw < minWithdraw
    ) {
      throw Object.assign(new Error('উত্তোলন সীমা (সর্বনিম্ন/সর্বোচ্চ) বর্তমানে লোড করা যাচ্ছে না। অনুগ্রহ করে একটু পর আবার চেষ্টা করুন।'), { status: 503 });
    }
    const feePercent = Math.max(0, Math.min(100, Number(liveSettings.withdraw_fee_percent ?? 9)));
    const withdrawTimeLabel = String(liveSettings.withdraw_time_label || '২৪ থেকে ৪৮ ঘণ্টা');
    if (!numAmt || numAmt < minWithdraw || numAmt > maxWithdraw) {
      throw Object.assign(new Error(`উত্তোলন সীমা ${minWithdraw} - ${maxWithdraw} টাকা হতে হবে।`), { status: 400 });
    }

    // Check if member has purchased at least 1 product (subcollection or top-level orders)
    const [memberOrdersSnap, globalOrdersSnap, payAccountsSnap] = await Promise.all([
      getDocs(query(collection(db, 'members', cur.uid, 'orders'), limit(1))),
      getDocs(query(collection(db, 'orders'), where('uid', '==', cur.uid), limit(1))),
      getDocs(query(collection(db, 'payment_accounts'), where('uid', '==', cur.uid), limit(10))),
    ]);
    if (memberOrdersSnap.empty && globalOrdersSnap.empty) {
      throw Object.assign(
        new Error(
          'এই টাকা উঠাতে হলে আপনাকে আগে পণ্য কিনতে হবে। তারপর থেকে আপনার জন্য উত্তোলন সবসময়ের জন্য চালু হয়ে যাবে। ধন্যবাদ'
        ),
        { status: 400 }
      );
    }

    const resolvedPay = await resolveLockedPaymentAccountDocs(payAccountsSnap.docs, true);
    const selectedPayAccount = resolvedPay.selectedData;
    if (!selectedPayAccount || !selectedPayAccount.account_number) {
      throw Object.assign(
        new Error('প্রত্যাহারের আগে অনুগ্রহ করে বিকাশ অথবা নগদ অ্যাকাউন্ট যুক্ত করুন।'),
        { status: 400 }
      );
    }

    const feeAmount = Math.round(numAmt * (feePercent / 100) * 100) / 100;
    const netAmount = Math.round((numAmt - feeAmount) * 100) / 100;
    const cleanClientReqId = String(clientRequestId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36);
    const clientCacheKey = cleanClientReqId ? `wdr:${cur.uid}:${cleanClientReqId}` : '';
    const cachedReqNum = clientCacheKey ? issuedRequestNumberByClientKey.get(clientCacheKey) : undefined;
    const reqNum = cachedReqNum || (await generateUniqueFruvellaRequestNumber());
    if (clientCacheKey && !cachedReqNum) {
      issuedRequestNumberByClientKey.set(clientCacheKey, reqNum);
    }
    const nowIso = new Date().toISOString();
    let updatedWalletBal: number | null = null;
    const withdrawMethod = selectedPayAccount.method === 'nagad' ? 'nagad' : 'bkash';

    await runTransaction(db, async (tx) => {
      const wRef = doc(db, 'withdraw_requests', reqNum);
      const memRef = doc(db, 'members', cur.uid);
      const [existingW, mSnap] = await Promise.all([tx.get(wRef), tx.get(memRef)]);
      if (existingW.exists()) {
        updatedWalletBal = mSnap.exists() ? Number(mSnap.data().wallet_balance || 0) : null;
        return; // Idempotent replay on reconnect retry
      }
      if (!mSnap.exists()) throw new Error('সদস্য অ্যাকাউন্ট পাওয়া যায়নি।');
      const mData = mSnap.data();
      const rawBal = Number(mData.wallet_balance ?? 0);
      const curBal = Number.isFinite(rawBal) && rawBal >= 0 ? rawBal : 0;
      if (curBal < numAmt) {
        throw new Error('আপনার ব্যালেন্স ওয়ালেটে পর্যাপ্ত অর্থ নেই।');
      }

      const nextBal = Math.round((curBal - numAmt) * 100) / 100;
      updatedWalletBal = nextBal;
      tx.update(memRef, {
        wallet_balance: nextBal,
        last_withdraw_req_num: reqNum,
        updatedAt: serverTimestamp(),
      });

      tx.set(wRef, {
        request_number: reqNum,
        uid: cur.uid,
        amount: numAmt,
        fee_amount: feeAmount,
        net_amount: netAmount,
        method: withdrawMethod,
        account_number: String(selectedPayAccount.account_number),
        account_holder: String(selectedPayAccount.account_holder || 'সদস্য'),
        status: 'pending',
        created_at: nowIso,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const txWNum = `TXW_${reqNum}`;
      tx.set(doc(db, 'transactions', txWNum), {
        tx_number: txWNum,
        uid: cur.uid,
        type: 'withdraw',
        amount: -numAmt,
        balance_after: nextBal,
        status: 'pending',
        reference_id: reqNum,
        description_bn: `প্রত্যাহার অনুরোধ (${withdrawMethod.toUpperCase()} - ${selectedPayAccount.account_number})`,
        created_at: nowIso,
        createdAt: serverTimestamp(),
      });
    });

    const checkWithdrawSnap = await getDoc(doc(db, 'withdraw_requests', reqNum));
    if (!checkWithdrawSnap.exists()) {
      console.error('[FRUVELLA Firestore Error] Withdraw write read-back missing:', reqNum);
      throw Object.assign(new Error('ব্যর্থ হয়েছে, আবার চেষ্টা করুন।'), { status: 500 });
    }

    invalidateFirebaseReadCaches({ overview: true, uid: cur.uid });

    return {
      ok: true,
      wallet_balance: updatedWalletBal,
      withdrawal: {
        request_number: reqNum,
        amount: numAmt,
        fee_amount: feeAmount,
        net_amount: netAmount,
        method: withdrawMethod,
        account_number: String(selectedPayAccount.account_number),
        account_holder: String(selectedPayAccount.account_holder || 'সদস্য'),
        status: 'pending',
        created_at: nowIso,
      },
      message: `প্রত্যাহার অনুরোধ সফলভাবে জমা হয়েছে (${feePercent}% ফি)। ${withdrawTimeLabel}-এর মধ্যে প্রেরণ করা হবে।`,
    };
  }

  // 17. Payment Accounts (bKash/Nagad — first-time OTP save approves & locks immediately; member can never change after)
  if (cleanPath === '/api/payment-accounts' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অনুগ্রহ করে লগইন করুন।'), { status: 401 });
    }
    const existingSnap = await getDocs(
      query(collection(db, 'payment_accounts'), where('uid', '==', cur.uid), limit(30))
    );
    const hasLockedAccount = existingSnap.docs.some((d) => {
      const st = String((d.data() as Record<string, any>).approval_status || 'pending_admin');
      return st !== 'rejected';
    });
    if (hasLockedAccount) {
      await resolveLockedPaymentAccountDocs(existingSnap.docs, true);
      invalidateFirebaseReadCaches({ uid: cur.uid });
      throw Object.assign(new Error(LOCKED_PAYMENT_ACCOUNT_MESSAGE), { status: 403 });
    }

    const { method: payMethod, accountNumber, accountHolder, otpCode } = body || {};
    const cleanMethod: 'bkash' | 'nagad' = payMethod === 'nagad' ? 'nagad' : 'bkash';
    const cleanNum = normalizeBdPhoneClient(accountNumber);
    const cleanHolder = String(accountHolder || '').trim().slice(0, 120);
    if (!cleanNum || !cleanHolder) {
      throw Object.assign(new Error('অ্যাকাউন্টধারীর নাম ও সঠিক ১১ সংখ্যার নম্বর দিন।'), { status: 400 });
    }

    const memSnap = await getDoc(doc(db, 'members', cur.uid));
    const memPhone = normalizeBdPhoneClient(memSnap.data()?.phone || '');
    if (!memPhone) {
      throw Object.assign(new Error('নিবন্ধিত মোবাইল নম্বর পাওয়া যায়নি।'), { status: 400 });
    }

    const verifiedOtp = await verifyAndConsumeFirestoreOtp({
      uid: cur.uid,
      phone: memPhone,
      rawOtpCode: otpCode,
      purpose: 'payment_account_change',
      deferConsume: true,
    });

    const nowIso = new Date().toISOString();
    const docId = `pa_${cur.uid}_${cleanNum}`;
    const targetRef = doc(db, 'payment_accounts', docId);
    const autoCode = generateUniqueId('ACC');
    const savedPayload = {
      docId,
      uid: cur.uid,
      method: cleanMethod,
      account_number: cleanNum,
      account_holder: cleanHolder,
      approval_status: 'approved',
      verified_via_otp_id: verifiedOtp.otpId,
      is_primary: true,
      auto_code: autoCode,
      created_at: nowIso,
      updated_at: nowIso,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await runTransaction(db, async (tx) => {
      const [otpFreshSnap, paExistingSnap] = await Promise.all([
        tx.get(verifiedOtp.otpRef),
        tx.get(targetRef),
      ]);
      if (!otpFreshSnap.exists()) {
        throw Object.assign(new Error('OTP পাওয়া যায়নি। নতুন OTP গ্রহণ করুন।'), { status: 404 });
      }
      const otpFresh = otpFreshSnap.data() as Record<string, any>;
      if (otpFresh.used_at || otpFresh.revoked_at || otpFresh.used_for_payment_doc_id) {
        throw Object.assign(
          new Error('এই OTP কোডটি ইতিমধ্যে একটি পেমেন্ট অ্যাকাউন্টে ব্যবহৃত হয়েছে। নতুন OTP গ্রহণ করুন।'),
          { status: 409 }
        );
      }
      if (paExistingSnap.exists()) {
        throw Object.assign(new Error(LOCKED_PAYMENT_ACCOUNT_MESSAGE), { status: 403 });
      }
      tx.update(verifiedOtp.otpRef, {
        used_at: nowIso,
        used_for_payment_doc_id: docId,
      });
      tx.set(targetRef, savedPayload);
    });
    await clearFirestoreOtpRateBlock(cur.uid, memPhone);
    const readBackSnap = await getDoc(targetRef);
    const persistedStatus = String(readBackSnap.data()?.approval_status || 'pending_admin');
    const isActuallyApproved = persistedStatus === 'approved';
    invalidateFirebaseReadCaches({ uid: cur.uid });

    return {
      ok: true,
      pendingAdmin: !isActuallyApproved,
      autoCode,
      paymentAccount: {
        docId,
        method: cleanMethod,
        account_number: cleanNum,
        account_holder: cleanHolder,
        approval_status: persistedStatus,
        is_primary: 1,
        auto_code: autoCode,
        updated_at: nowIso,
      },
      message: isActuallyApproved
        ? `বিকাশ/নগদ অ্যাকাউন্ট OTP যাচাইসহ সাথে সাথে সক্রিয় ও লক হয়েছে! অ্যাকাউন্ট কোড: ${autoCode}`
        : `বিকাশ/নগদ অ্যাকাউন্ট সংরক্ষিত হয়েছে এবং অ্যাডমিন অনুমোদনের অপেক্ষায় আছে। অ্যাকাউন্ট কোড: ${autoCode}`,
    };
  }

  // 18. Orders Create (Spend topup_wallet_balance first, then wallet_balance; idempotent on clientRequestId)
  if (cleanPath === '/api/orders' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('অনুগ্রহ করে লগইন করুন।'), { status: 401 });
    const { productId, productSlug, productNameBn, quantity, clientRequestId } = body;
    const qty = Math.max(1, Math.min(50, Math.floor(Number(quantity || 1))));
    const [liveSettings, initialCatalog] = await Promise.all([loadMergedAppSettings(), loadSortedProducts()]);
    if (liveSettings.maintenance_mode === 'true') {
      throw Object.assign(
        new Error(liveSettings.maintenance_message || 'সিস্টেম রক্ষণাবেক্ষণ চলছে। কিছুক্ষণ পর চেষ্টা করুন।'),
        { status: 503 }
      );
    }
    if (liveSettings.orders_enabled === 'false') {
      throw Object.assign(new Error('বর্তমানে নতুন পণ্য সংগ্রহ সাময়িকভাবে বন্ধ রয়েছে।'), { status: 403 });
    }
    let prod = resolveOrderProductMatch(initialCatalog, productId, productSlug, productNameBn);
    if (!prod) {
      const freshCatalog = await loadSortedProducts(true);
      prod = resolveOrderProductMatch(freshCatalog, productId, productSlug, productNameBn);
    }
    if (!prod) {
      throw Object.assign(
        new Error(
          `নির্বাচিত পণ্যটির ID/Slug (${String(productSlug || productId || 'অজানা')}) Firestore পণ্যের তালিকায় মেলেনি।`
        ),
        { status: 404 }
      );
    }
    if (normalizeProductActiveFlag(prod) !== 1) {
      throw Object.assign(
        new Error(`পণ্যের Status বন্ধ আছে (${prod.name_bn})। অ্যাডমিন প্যানেল থেকে পণ্যের Status চালু করুন।`),
        { status: 400 }
      );
    }
    if (prod.availability_status === 'out_of_stock' || Number(prod.stock_qty ?? 0) < qty) {
      throw Object.assign(
        new Error(`দুঃখিত, ${prod.name_bn} পণ্যটি বর্তমানে Sold Out / স্টক শেষ।`),
        { status: 400 }
      );
    }

    const maxPerUser = Math.max(1, Number(prod.max_per_user || 1));
    const [existingOrdersSnap, existingTopOrdersSnap] = await Promise.all([
      getDocs(collection(db, 'members', cur.uid, 'orders')),
      getDocs(query(collection(db, 'orders'), where('uid', '==', cur.uid))).catch(() => null),
    ]);
    const dedupedExistingOrders = new Map<string, Record<string, any>>();
    for (const d of existingOrdersSnap.docs) {
      const data = d.data() as Record<string, any>;
      dedupedExistingOrders.set(String(data.order_number || d.id), data);
    }
    if (existingTopOrdersSnap) {
      for (const d of existingTopOrdersSnap.docs) {
        const data = d.data() as Record<string, any>;
        const key = String(data.order_number || d.id);
        if (!dedupedExistingOrders.has(key)) {
          dedupedExistingOrders.set(key, data);
        }
      }
    }
    const validExistingOrders = Array.from(dedupedExistingOrders.values()).filter(
      (data) => !['cancelled', 'refunded'].includes(String(data.status || ''))
    );
    const priorValidUnits = validExistingOrders.reduce(
      (acc, data) => acc + Math.max(1, Number(data.quantity || 1)),
      0
    );
    const isFirstProductOrder = priorValidUnits === 0;
    const alreadyBoughtQty = validExistingOrders
      .filter((data) => {
        const odSlug = String(data.product_slug || '').trim();
        if (odSlug && prod!.slug) {
          return odSlug === prod!.slug;
        }
        return Number(data.product_id) === Number(prod!.id);
      })
      .reduce((acc, data) => acc + Number(data.quantity || 1), 0);
    if (alreadyBoughtQty >= maxPerUser) {
      throw Object.assign(
        new Error('আপনার এই পণ্য কেনার সীমা শেষ, তাই এটি আর কেনা যাবে না'),
        { status: 400 }
      );
    }
    if (alreadyBoughtQty + qty > maxPerUser) {
      const remainingAllowed = Math.max(0, maxPerUser - alreadyBoughtQty);
      throw Object.assign(
        new Error(`এই পণ্যটি সর্বোচ্চ ${maxPerUser}টি করে কেনা যাবে (আপনি আর ${remainingAllowed}টি কিনতে পারবেন)।`),
        { status: 400 }
      );
    }

    let finalTotalAmount = Math.round(prod.price * qty * 100) / 100;
    const cleanClientReqId = String(clientRequestId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36);
    const orderNum = cleanClientReqId ? `FRV_${cleanClientReqId}` : generateUniqueId('FRV');
    const clockOffsetMs = await syncServerClockOffset().catch(() => 0);
    const serverNowMs = Date.now() + clockOffsetMs;
    const orderedAtIso = new Date(serverNowMs).toISOString();
    const rawFirstHours = Number(liveSettings.first_window_hours || '24');
    const firstHours = Number.isFinite(rawFirstHours) && rawFirstHours >= 1 && rawFirstHours <= 168 ? Math.floor(rawFirstHours) : 24;
    const secondHours = Number(liveSettings.second_window_hours || '24') || 24;
    const firstEndsIso = new Date(serverNowMs + firstHours * 3600 * 1000).toISOString();
    const secondEndsIso = new Date(serverNowMs + (firstHours + secondHours) * 3600 * 1000).toISOString();
    // Permanent Upgrade Bonus rule: 1st product unit gives NO bonus; 2nd product unit onward gives upgrade bonus
    const eligibleUpgradeBonusQty = priorValidUnits >= 1 ? qty : Math.max(0, qty - 1);
    let finalUploadBonusAmt = Math.round(Number(prod.upload_bonus || 0) * eligibleUpgradeBonusQty * 100) / 100;
    let finalInviteAmt = Math.round(Number(prod.invite_bonus || 0) * 100) / 100;
    let finalProdPrice = Number(prod.price || 0);
    let finalProdNameBn = String(prod.name_bn || 'FRUVELLA Product').slice(0, 160);
    let finalProdNameEn = String(prod.name_en || prod.name_bn || 'Product').slice(0, 160);
    let finalProdId = Number(prod.id || 1);
    let buyerNameForRef = 'সদস্য';
    let buyerRefCode = '';
    let buyerAlreadyAwardedRef = false;
    let buyerReferredByAdmin = false;
    let orderProductDataSnapshot: Record<string, any> | null = null;
    let postTxExpectedTotalReturn = 0;
    let postTxCycleDays = Math.max(1, Number(prod.cycle_days || 1));
    let postTxWalletBalance = 0;
    let postTxAfterBonusWallet = 0;
    const diagRef: {
      current: {
        uid: string;
        mData: Record<string, any>;
        pData: Record<string, any>;
        memberUpdate: Record<string, any>;
        orderPayload: Record<string, any>;
      } | null;
    } = { current: null };

    // Pre-resolve referral bonus candidates (1st-product invite + instant B/C/D) BEFORE atomic order tx
    const refBonusEnabled = liveSettings.referral_bonus_enabled !== 'false';
    const minProdPrice = Math.max(0, Number(liveSettings.referral_min_product_price || '0') || 0);
    const bonusBasis = String(liveSettings.referral_bonus_basis || 'daily_return').trim();
    const preBuyerSnap = await getDoc(doc(db, 'members', cur.uid)).catch(() => null);
    const preBuyerData = (preBuyerSnap?.exists() ? preBuyerSnap.data() : {}) as Record<string, any>;
    const preBuyerName = String(preBuyerData.name || 'সদস্য').trim();
    const preBuyerRefCode = String(preBuyerData.referred_by_code || '').trim().toUpperCase();
    const preBuyerAlreadyAwardedRef = Boolean(preBuyerData.referral_bonus_awarded);
    const preBuyerReferredByAdmin = Boolean(preBuyerData.referred_by_admin);

    let firstInviteCandidate: { referrerUid: string; amount: number; productId: number; productNameBn: string } | null = null;
    if (
      refBonusEnabled &&
      isFirstProductOrder &&
      !preBuyerAlreadyAwardedRef &&
      !preBuyerReferredByAdmin &&
      preBuyerRefCode &&
      !preBuyerRefCode.startsWith('ADM-') &&
      finalInviteAmt > 0 &&
      finalInviteAmt <= 100000 &&
      Number(finalProdPrice) >= minProdPrice
    ) {
      const [claimSnap, refIdxSnap] = await Promise.all([
        getDoc(doc(db, 'invite_bonus_claims', cur.uid)).catch(() => null),
        getDoc(doc(db, 'member_referral_index', preBuyerRefCode)).catch(() => null),
      ]);
      if (!claimSnap?.exists() && refIdxSnap?.exists()) {
        const refUid = String(refIdxSnap.data()?.uid || '').trim();
        if (refUid && refUid !== cur.uid) {
          firstInviteCandidate = {
            referrerUid: refUid,
            amount: finalInviteAmt,
            productId: finalProdId,
            productNameBn: finalProdNameBn,
          };
        }
      }
    }

    const preDailyPayout =
      Math.round((Number(prod.daily_return || 0) > 0 ? Number(prod.daily_return) : finalProdPrice) * qty * 100) / 100;
    const preCycleDays = Math.max(1, Math.floor(Number(prod.cycle_days || 1)));
    const preExpectedTotalReturn =
      Number(prod.total_return || 0) > 0
        ? Math.round(Number(prod.total_return) * qty * 100) / 100
        : Math.round(preDailyPayout * preCycleDays * 100) / 100;

    let multiTierCandidates: PendingMultiTierBonusItem[] = [];
    if (
      refBonusEnabled &&
      preBuyerRefCode &&
      (bonusBasis === 'total_return' || bonusBasis === 'product_price')
    ) {
      multiTierCandidates = await resolveMultiTierReferralBonusPlan({
        buyerUid: cur.uid,
        buyerName: preBuyerName,
        buyerRefCode: preBuyerRefCode,
        buyerReferredByAdmin: preBuyerReferredByAdmin,
        orderNumber: orderNum,
        productSlug: String(prod!.slug || ''),
        productNameBn: finalProdNameBn,
        productPrice: finalProdPrice,
        productData: prod as unknown as Record<string, any>,
        basis: bonusBasis as 'total_return' | 'product_price',
        baseAmount: bonusBasis === 'product_price' ? finalTotalAmount : preExpectedTotalReturn,
        dayNumber: 0,
        totalDays: preCycleDays,
        liveSettings,
      });
    }

    const committedReferralTxNums: string[] = [];
    const executeAtomicOrderTx = async (
      includeInvite: typeof firstInviteCandidate,
      includeMultiTier: PendingMultiTierBonusItem[]
    ) => {
      committedReferralTxNums.length = 0;
      await runTransaction(db, async (tx) => {
        const ordRef = doc(db, 'members', cur.uid, 'orders', orderNum);
        const globalOrdRef = doc(db, 'orders', orderNum);
        const memRef = doc(db, 'members', cur.uid);
        const prodRef = doc(db, 'products', String(prod!.slug));
        const counterRef = doc(db, 'members', cur.uid, 'product_purchase_counts', String(prod!.slug));
        const [existingOrd, mSnap, pSnap, cSnap] = await Promise.all([
          tx.get(ordRef),
          tx.get(memRef),
          tx.get(prodRef),
          tx.get(counterRef),
        ]);
        if (existingOrd.exists()) {
          return; // Idempotent replay on reconnect retry
        }
        if (!mSnap.exists()) throw new Error('সদস্য অ্যাকাউন্ট পাওয়া যায়নি।');
        if (String(mSnap.data()?.status || 'active') === 'suspended') {
          throw Object.assign(new Error('আপনার অ্যাকাউন্টটি স্থগিত রয়েছে। অ্যাডমিনের সাথে যোগাযোগ করুন।'), { status: 403 });
        }
        if (!pSnap.exists()) {
          throw new Error(`Firestore /products/${String(prod!.slug)} পাওয়া যায়নি।`);
        }

        const pData = pSnap.data() as Record<string, any>;
        if (normalizeProductActiveFlag({ ...prod!, ...pData }) !== 1) {
          throw new Error(`পণ্যের Status বন্ধ আছে (${String(pData.name_bn || prod!.name_bn)})।`);
        }
        const toSafeNonNeg = (v: unknown, fallback = 0): number => {
          const n = Number(v);
          return Number.isFinite(n) && n >= 0 ? n : fallback;
        };
        const liveMaxPerUser =
          'max_per_user' in pData && Number.isFinite(Number(pData.max_per_user)) && Number(pData.max_per_user) >= 1
            ? Math.floor(Number(pData.max_per_user))
            : 1;
        const rawCounterCount = cSnap.exists() ? Number(cSnap.data()?.count) : NaN;
        const existingCounterCount =
          Number.isFinite(rawCounterCount) && rawCounterCount > 0 ? Math.floor(rawCounterCount) : 0;
        const effectiveBoughtQty =
          existingCounterCount > 0 ? Math.max(existingCounterCount, alreadyBoughtQty) : alreadyBoughtQty;
        if (effectiveBoughtQty >= liveMaxPerUser) {
          throw new Error('আপনার এই পণ্য কেনার সীমা শেষ, তাই এটি আর কেনা যাবে না');
        }
        if (effectiveBoughtQty + qty > liveMaxPerUser) {
          const remainingAllowed = Math.max(0, liveMaxPerUser - effectiveBoughtQty);
          throw new Error(`এই পণ্যটি সর্বোচ্চ ${liveMaxPerUser}টি করে কেনা যাবে (আপনি আর ${remainingAllowed}টি কিনতে পারবেন)।`);
        }
        const nextCounterCount =
          existingCounterCount > 0 ? existingCounterCount + qty : Math.max(qty, alreadyBoughtQty + qty);
        if (nextCounterCount > liveMaxPerUser) {
          throw new Error('আপনার এই পণ্য কেনার সীমা শেষ, তাই এটি আর কেনা যাবে না');
        }
        if (
          String(pData.availability_status || prod!.availability_status) === 'out_of_stock' ||
          Number(pData.stock_qty ?? prod!.stock_qty ?? 0) < qty
        ) {
          throw new Error(`দুঃখিত, ${String(pData.name_bn || prod!.name_bn)} পণ্যটি বর্তমানে স্টক শেষ।`);
        }

        finalProdPrice = 'price' in pData ? toSafeNonNeg(pData.price, 0) : toSafeNonNeg(prod!.price, 0);
        const pDailyReturn = 'daily_return' in pData ? toSafeNonNeg(pData.daily_return, 0) : 0;
        const pTotalReturn = 'total_return' in pData ? toSafeNonNeg(pData.total_return, 0) : 0;
        const rawCycleDays = Number(pData.cycle_days);
        const pCycleDays =
          'cycle_days' in pData && Number.isFinite(rawCycleDays) && rawCycleDays >= 1
            ? Math.max(1, Math.floor(rawCycleDays))
            : 1;
        const pUploadBonus = 'upload_bonus' in pData ? toSafeNonNeg(pData.upload_bonus, 0) : 0;
        finalInviteAmt = Math.max(0, Math.round(toSafeNonNeg(pData.invite_bonus ?? prod!.invite_bonus, 0) * 100) / 100);
        finalProdNameBn = String(pData.name_bn || prod!.name_bn || 'FRUVELLA Product').slice(0, 160);
        finalProdNameEn = String(pData.name_en || prod!.name_en || finalProdNameBn).slice(0, 160);
        const rawProdId = Number(pData.id ?? prod!.id ?? pData.sort_order ?? 1);
        finalProdId = Number.isFinite(rawProdId) && rawProdId >= 0 ? rawProdId : Number(prod!.id || 1);

        finalTotalAmount = Math.round(finalProdPrice * qty * 100) / 100;
        finalUploadBonusAmt = Math.round(pUploadBonus * eligibleUpgradeBonusQty * 100) / 100;
        const dailyPayout = Math.round((pDailyReturn > 0 ? pDailyReturn : finalProdPrice) * qty * 100) / 100;
        const totalReturnExpected =
          pTotalReturn > 0
            ? Math.round(pTotalReturn * qty * 100) / 100
            : Math.round(dailyPayout * pCycleDays * 100) / 100;

        const mData = mSnap.data();
        buyerNameForRef = String(mData.name || 'সদস্য').trim();
        buyerRefCode = String(mData.referred_by_code || '').trim().toUpperCase();
        buyerAlreadyAwardedRef = Boolean(mData.referral_bonus_awarded);
        buyerReferredByAdmin = Boolean(mData.referred_by_admin);
        orderProductDataSnapshot = pData;
        postTxExpectedTotalReturn = totalReturnExpected;
        postTxCycleDays = pCycleDays;
        let curTopup = toSafeNonNeg(mData.topup_wallet_balance, 0);
        let curWallet = toSafeNonNeg(mData.wallet_balance, 0);
        if (curTopup + curWallet < finalTotalAmount) {
          throw new Error('আপনার ওয়ালেটে পর্যাপ্ত ব্যালেন্স নেই। অনুগ্রহ করে প্রথমে টপ-আপ করুন।');
        }

        let remaining = finalTotalAmount;
        if (curTopup >= remaining) {
          curTopup = Math.round((curTopup - remaining) * 100) / 100;
          remaining = 0;
        } else {
          remaining = Math.round((remaining - curTopup) * 100) / 100;
          curTopup = 0;
          curWallet = Math.round((curWallet - remaining) * 100) / 100;
        }

        const finalWallet = Math.round((curWallet + finalUploadBonusAmt) * 100) / 100;
        const nextProdBonusTotal = Math.round((toSafeNonNeg(mData.product_bonus_total, 0) + finalUploadBonusAmt) * 100) / 100;
        postTxWalletBalance = Math.round((curTopup + curWallet) * 100) / 100;
        postTxAfterBonusWallet = finalWallet;

        const activeInviteBonus =
          includeInvite &&
          !buyerAlreadyAwardedRef &&
          !buyerReferredByAdmin &&
          finalInviteAmt > 0 &&
          finalInviteAmt <= 100000 &&
          Number(finalProdPrice) >= minProdPrice
            ? {
                ...includeInvite,
                amount: finalInviteAmt,
                productId: finalProdId,
                productNameBn: finalProdNameBn,
              }
            : null;

        const prevMaxProdPrice = toSafeNonNeg(mData.max_product_price, 0);
        const nextMaxProdPrice = Math.max(prevMaxProdPrice, finalProdPrice);
        const memberUpdate: Record<string, any> = {
          topup_wallet_balance: curTopup,
          wallet_balance: finalWallet,
          product_bonus_total: nextProdBonusTotal,
          pending_amount: Math.round((toSafeNonNeg(mData.pending_amount, 0) + totalReturnExpected) * 100) / 100,
          last_order_num: orderNum,
          max_product_price: nextMaxProdPrice,
          updatedAt: serverTimestamp(),
        };
        if (activeInviteBonus) {
          memberUpdate.referral_bonus_awarded = true;
        }
        if (!isValidEpochSlotMs(mData.daily_claim_slot_ms) && priorValidUnits === 0) {
          memberUpdate.daily_claim_slot_ms = Math.round(serverNowMs + firstHours * 3600 * 1000);
        }
        if (mData.received_amount === undefined || mData.received_amount === null) {
          memberUpdate.received_amount = 0;
        }
        if (mData.referral_bonus_total === undefined || mData.referral_bonus_total === null) {
          memberUpdate.referral_bonus_total = 0;
        }
        if (mData.login_bonus_awarded === undefined || mData.login_bonus_awarded === null) {
          memberUpdate.login_bonus_awarded = false;
        }
        if (!mData.createdAt || typeof mData.createdAt?.toDate !== 'function') {
          memberUpdate.createdAt = serverTimestamp();
        }

        const orderPayload: Record<string, any> = {
          uid: cur.uid,
          order_number: orderNum,
          product_id: finalProdId,
          product_slug: String(prod!.slug || ''),
          product_name_bn: finalProdNameBn,
          product_name_en: finalProdNameEn,
          product_price: finalProdPrice,
          quantity: qty,
          total_amount: finalTotalAmount,
          daily_payout_amount: dailyPayout,
          total_days: pCycleDays,
          days_claimed: 0,
          status: 'waiting_24h',
          ordered_at: orderedAtIso,
          first_24h_ends_at: firstEndsIso,
          second_24h_ends_at: secondEndsIso,
          claim_anchor_at: firstEndsIso,
          claim_anchor_ms: Math.round(serverNowMs + firstHours * 3600 * 1000),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (finalUploadBonusAmt > 0) {
          orderPayload.product_bonus_amount = finalUploadBonusAmt;
          orderPayload.bonus_eligible = 1;
        }

        diagRef.current = {
          uid: cur.uid,
          mData,
          pData,
          memberUpdate,
          orderPayload,
        };

        const currentStockQty = Number(pData.stock_qty ?? prod!.stock_qty ?? 0);
        const nextStockQty = Math.max(0, Math.floor(currentStockQty - qty));
        const nextAvailability =
          nextStockQty <= 0
            ? 'out_of_stock'
            : String(pData.availability_status || prod!.availability_status || 'available');

        tx.update(memRef, memberUpdate);
        tx.update(prodRef, {
          stock_qty: nextStockQty,
          availability_status: nextAvailability,
          updatedAt: serverTimestamp(),
        });
        tx.set(ordRef, orderPayload);
        tx.set(globalOrdRef, orderPayload);
        tx.set(counterRef, {
          uid: cur.uid,
          product_slug: String(prod!.slug),
          count: Math.floor(nextCounterCount),
          last_order_num: orderNum,
          updatedAt: serverTimestamp(),
        });

        // Atomic referral bonus writes in the EXACT SAME transaction as the product purchase
        const uplineAgg = new Map<string, { amount: number; lastMultiTierClaimId?: string }>();
        if (activeInviteBonus) {
          const refUid = activeInviteBonus.referrerUid;
          const prev = uplineAgg.get(refUid) || { amount: 0 };
          uplineAgg.set(refUid, { ...prev, amount: Math.round((prev.amount + activeInviteBonus.amount) * 100) / 100 });

          const txRefNum = `RFB_FIRST_${cur.uid}`;
          committedReferralTxNums.push(txRefNum);
          tx.set(doc(db, 'invite_bonus_claims', cur.uid), {
            buyer_uid: cur.uid,
            referrer_uid: refUid,
            order_number: orderNum,
            product_id: activeInviteBonus.productId,
            amount: activeInviteBonus.amount,
            createdAt: serverTimestamp(),
          });
          tx.set(doc(db, 'transactions', txRefNum), {
            tx_number: txRefNum,
            uid: refUid,
            type: 'referral_bonus',
            amount: activeInviteBonus.amount,
            balance_after: null,
            status: 'completed',
            reference_id: orderNum,
            description_bn: `${buyerNameForRef}-এর ১ম পণ্য সংগ্রহে এককালীন আমন্ত্রণ বোনাস`,
            created_at: orderedAtIso,
            createdAt: serverTimestamp(),
          });
          tx.set(doc(db, 'notifications', `notif_rfb_first_${cur.uid}`), {
            uid: refUid,
            title_bn: 'আমন্ত্রণ বোনাস যুক্ত হয়েছে',
            body_bn: `আপনার আমন্ত্রিত সদস্য ${buyerNameForRef} তার ১ম পণ্য "${activeInviteBonus.productNameBn}" সংগ্রহ করায় এককালীন ৳${activeInviteBonus.amount} আমন্ত্রণ বোনাস যুক্ত হয়েছে।`,
            category: 'notice',
            created_at: orderedAtIso,
            createdAt: serverTimestamp(),
          });
        }

        for (const item of includeMultiTier) {
          const prev = uplineAgg.get(item.uplineUid) || { amount: 0 };
          uplineAgg.set(item.uplineUid, {
            amount: Math.round((prev.amount + item.bonus) * 100) / 100,
            lastMultiTierClaimId: item.claimId,
          });
          committedReferralTxNums.push(item.txNum);
          tx.set(doc(db, 'multi_tier_referral_claims', item.claimId), {
            claim_id: item.claimId,
            buyer_uid: cur.uid,
            upline_uid: item.uplineUid,
            tier: item.tier,
            order_number: item.orderNumber,
            product_slug: item.productSlug,
            day_number: item.dayNumber,
            basis: item.basis,
            base_amount: item.baseAmount,
            amount: item.bonus,
            tx_number: item.txNum,
            createdAt: serverTimestamp(),
          });
          tx.set(doc(db, 'transactions', item.txNum), {
            tx_number: item.txNum,
            uid: item.uplineUid,
            type: 'referral_bonus',
            amount: item.bonus,
            balance_after: null,
            status: 'completed',
            reference_id: item.orderNumber,
            description_bn: item.descriptionBn,
            created_at: orderedAtIso,
            createdAt: serverTimestamp(),
          });
          tx.set(doc(db, 'notifications', `notif_${item.claimId}`), {
            uid: item.uplineUid,
            title_bn: item.notifTitleBn,
            body_bn: item.notifBodyBn,
            category: 'notice',
            created_at: orderedAtIso,
            createdAt: serverTimestamp(),
          });
        }

        for (const [uUid, agg] of uplineAgg.entries()) {
          const upd: Record<string, any> = {
            wallet_balance: increment(agg.amount),
            referral_bonus_total: increment(agg.amount),
            updatedAt: serverTimestamp(),
          };
          if (agg.lastMultiTierClaimId) {
            upd.last_multi_tier_claim_id = agg.lastMultiTierClaimId;
          }
          tx.update(doc(db, 'members', uUid), upd);
        }
      });
    };

    try {
      // Strictly atomic: order AND all eligible referral bonuses succeed together, or the entire transaction fails with zero deduction.
      await executeAtomicOrderTx(firstInviteCandidate, multiTierCandidates);
    } catch (err: any) {
      const errCode = err?.code ? String(err.code) : '';
      let diagDetail = '';
      if (errCode === 'permission-denied' && diagRef.current) {
        const { uid: dUid, mData: ex, pData: pd, memberUpdate: mu, orderPayload: ord } = diagRef.current;
        const inc = { ...ex, ...mu };
        const failures: string[] = [];
        const reqMemberKeys = [
          'uid', 'member_code', 'name', 'phone', 'role', 'status', 'referral_code',
          'wallet_balance', 'topup_wallet_balance', 'pending_amount', 'received_amount',
          'referral_bonus_total', 'product_bonus_total', 'login_bonus_awarded', 'createdAt', 'updatedAt',
        ];
        const allowedMemberKeys = new Set([
          ...reqMemberKeys,
          'suspension_reason', 'referred_by_code', 'referred_by_admin', 'referral_bonus_awarded',
          'is_migrated', 'legacy_member_id', 'migration_verified', 'must_change_password',
          'id', 'created_at', 'updated_at', 'auth_email', 'last_order_num', 'last_claim_order_num',
          'last_weekly_claim_id', 'last_target_claim_id', 'last_multi_tier_claim_id', 'max_product_price', 'daily_claim_slot_ms',
        ]);
        const missingMemKeys = reqMemberKeys.filter((k) => !(k in inc));
        const extraMemKeys = Object.keys(inc).filter((k) => !allowedMemberKeys.has(k));
        if (missingMemKeys.length) failures.push(`isValidMemberProfile: missing [${missingMemKeys.join(', ')}]`);
        if (extraMemKeys.length) failures.push(`isValidMemberProfile: unexpected [${extraMemKeys.join(', ')}]`);
        if (inc.uid !== dUid) failures.push(`isValidMemberProfile: uid (${String(inc.uid)}) != auth.uid (${dUid})`);
        if (!/^01[0-9]{9}$/.test(String(inc.phone || ''))) failures.push(`isValidMemberProfile: phone (${String(inc.phone)})`);
        if (inc.role !== 'member') failures.push(`isValidMemberProfile: role (${String(inc.role)})`);
        if (!ex.createdAt || typeof ex.createdAt?.toDate !== 'function') failures.push(`isValidMemberProfile: createdAt type (${typeof ex.createdAt})`);
        if (ex.last_claim_order_num !== undefined && !/^[a-zA-Z0-9_\-]+$/.test(String(ex.last_claim_order_num || ''))) {
          failures.push(`isValidMemberProfile: last_claim_order_num (${String(ex.last_claim_order_num)})`);
        }
        if (Number(ord.product_price) !== Number(pd.price)) {
          failures.push(`orderMatchesCatalogProduct: product_price (${ord.product_price}) != prod.price (${pd.price})`);
        }
        if (Number(ord.quantity) > Number(pd.max_per_user)) {
          failures.push(`orderMatchesCatalogProduct: quantity (${ord.quantity}) > prod.max_per_user (${pd.max_per_user})`);
        }
        if (Number(ord.total_days) > Number(pd.cycle_days)) {
          failures.push(`orderMatchesCatalogProduct: total_days (${ord.total_days}) > prod.cycle_days (${pd.cycle_days})`);
        }
        if (Number(pd.total_return) > 0 && Number(inc.pending_amount) > Number(ex.pending_amount || 0) + Number(pd.total_return) * Number(ord.quantity) + 0.02) {
          failures.push(`memberOrderPendingOk: pending_amount delta exceeds prod.total_return * qty`);
        }
        diagDetail = failures.length
          ? failures.join('; ')
          : 'All local firestore.rules predicates match (members/{uid} + members/{uid}/orders OK — deployed rules may differ)';
        console.error('[FRUVELLA Order Rule Diagnostic]', diagDetail);
      }

      console.error('[FRUVELLA Firestore Error] order_create:', err);
      logErrorToFirestore({
        source: 'firebaseBackend',
        action: 'order_create',
        severity: 'critical',
        message: err?.code ? `[${err.code}] ${err?.message || 'Order create failed'}` : err?.message || 'Order create failed',
        details: {
          productId,
          productSlug: prod.slug,
          qty,
          totalAmount: finalTotalAmount,
          code: err?.code || null,
          diagnostic: diagDetail || null,
        },
      }).catch(() => {});
      const rawMsg = String(err?.message || 'অর্ডার সংরক্ষণ ব্যর্থ হয়েছে।');
      const baseMsg = errCode && !rawMsg.includes(errCode) ? `[${errCode}] ${rawMsg}` : rawMsg;
      const fullMsg = diagDetail ? `${baseMsg} (${diagDetail})` : baseMsg;
      throw Object.assign(new Error(fullMsg), {
        status: err?.status || (errCode === 'permission-denied' ? 403 : 400),
        code: errCode || undefined,
      });
    }

    const checkOrderSnap = await getDoc(doc(db, 'members', cur.uid, 'orders', orderNum));
    if (!checkOrderSnap.exists()) {
      console.error('[FRUVELLA Firestore Error] Order write read-back missing:', orderNum);
      throw Object.assign(new Error('ব্যর্থ হয়েছে, আবার চেষ্টা করুন।'), { status: 500 });
    }

    // Backfill exact balance_after on newly created referral_bonus transactions via Admin SDK (never overwrites non-null history)
    if (committedReferralTxNums.length > 0) {
      await syncReferralBalanceAfterViaServer(orderNum, committedReferralTxNums);
    }

    invalidateFirebaseReadCaches({ overview: true, uid: cur.uid });
    return {
      ok: true,
      message:
        finalUploadBonusAmt > 0
          ? `${finalProdNameBn} সংগ্রহ সম্পন্ন এবং ৳${finalUploadBonusAmt} আপগ্রেড বোনাস যুক্ত হয়েছে!`
          : isFirstProductOrder
            ? `${finalProdNameBn} (১ম পণ্য) সফলভাবে সংগ্রহ করা হয়েছে! ২য় পণ্য কেনা থেকে আপগ্রেড বোনাস পাবেন।`
            : `${finalProdNameBn} সফলভাবে সংগ্রহ করা হয়েছে। ২৪ ঘণ্টা পর পরবর্তী লভ্যাংশ পাবেন।`,
    };
  }

  // 19. Orders Claim (Atomic 24h window verification + same-day BD date lock + in-flight mutex + idempotency)
  if (cleanPath.startsWith('/api/orders/') && cleanPath.endsWith('/claim') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('অনুগ্রহ করে লগইন করুন।'), { status: 401 });
    const idOrNum = decodeURIComponent(cleanPath.split('/')[3] || '').trim();
    if (!idOrNum) throw Object.assign(new Error('পণ্য সংগ্রহের আইডি সঠিক নয়।'), { status: 400 });
    const rawMutexKey = `${cur.uid}:${idOrNum}`;
    if (_inFlightOrderClaims.has(rawMutexKey)) {
      throw Object.assign(
        new Error('এই অর্ডারের টাকা ইতিমধ্যেই রিসিভ হচ্ছে। অনুগ্রহ করে কয়েক সেকেন্ড অপেক্ষা করুন।'),
        { status: 409 }
      );
    }

    let resolvedMutexKey = '';
    let claimWorkPromise!: Promise<any>;
    claimWorkPromise = (async () => {
      const isNumericId = /^\d+$/.test(idOrNum);

      // Search BOTH collections used by /api/me + member transactions (limit 1000)
      const subOrdersQuery = collection(db, 'members', cur.uid, 'orders');
      const topOrdersQuery = query(collection(db, 'orders'), where('uid', '==', cur.uid));
      const memberTxQuery = query(collection(db, 'transactions'), where('uid', '==', cur.uid), limit(1000));
      const [subSnapList, topSnapList, memberTxSnap] = await Promise.all([
        getDocsFromServer(subOrdersQuery).catch(() => getDocs(subOrdersQuery)).catch(() => null),
        getDocsFromServer(topOrdersQuery).catch(() => getDocs(topOrdersQuery)).catch(() => null),
        getDocsFromServer(memberTxQuery).catch(() => getDocs(memberTxQuery)).catch(() => null),
      ]);
      const matchesKey = (d: any) => {
        const data = d.data() || {};
        return (
          d.id === idOrNum ||
          String(data.order_number || '').trim() === idOrNum ||
          (isNumericId && String(data.id || '').trim() === idOrNum)
        );
      };
      const matchedSubDoc = subSnapList?.docs.find(matchesKey) || null;
      const matchedTopDoc =
        topSnapList?.docs.find((d) => String(d.data()?.uid || '') === cur.uid && matchesKey(d)) || null;
      if (!matchedSubDoc && !matchedTopDoc) {
        throw Object.assign(new Error('পণ্য সংগ্রহ খুঁজে পাওয়া যায়নি।'), { status: 404 });
      }

      const primaryDoc = matchedSubDoc || matchedTopDoc!;
      const primaryData = primaryDoc.data() || {};
      const orderNum = String(primaryData.order_number || primaryDoc.id).trim() || primaryDoc.id;
      resolvedMutexKey = `${cur.uid}:${orderNum}`;
      if (resolvedMutexKey !== rawMutexKey) {
        if (_inFlightOrderClaims.has(resolvedMutexKey)) {
          throw Object.assign(
            new Error('এই অর্ডারের টাকা ইতিমধ্যেই রিসিভ হচ্ছে। অনুগ্রহ করে কয়েক সেকেন্ড অপেক্ষা করুন।'),
            { status: 409 }
          );
        }
        _inFlightOrderClaims.set(resolvedMutexKey, claimWorkPromise);
      }

      const subOrderDocId = matchedSubDoc?.id || orderNum;
      const globalOrderDocId = matchedTopDoc?.id || orderNum;
      const siblingSubRef = matchedSubDoc
        ? matchedSubDoc.ref
        : subSnapList?.docs.find((d) => String(d.data()?.order_number || d.id).trim() === orderNum)?.ref ||
          doc(db, 'members', cur.uid, 'orders', subOrderDocId);
      const siblingTopRef = matchedTopDoc
        ? matchedTopDoc.ref
        : topSnapList?.docs.find(
            (d) =>
              String(d.data()?.uid || '') === cur.uid &&
              String(d.data()?.order_number || d.id).trim() === orderNum
          )?.ref || doc(db, 'orders', globalOrderDocId);

      const [liveSettings, clockOffsetMs] = await Promise.all([
        loadMergedAppSettings(),
        syncServerClockOffset(true).catch(() => 0),
      ]);
      const rawFirstHours = Number(liveSettings.first_window_hours || '24');
      const firstHours = Number.isFinite(rawFirstHours) && rawFirstHours >= 1 && rawFirstHours <= 168 ? Math.floor(rawFirstHours) : 24;
      const secondHours = Number(liveSettings.second_window_hours || '24') || 24;

      const extractStrictDailyPayoutD = (txIdOrNum: string): number | null => {
        const s = String(txIdOrNum || '').trim();
        const m = s.match(/_D(\d+)$/i);
        if (!m) return null;
        const n = Number(m[1]);
        return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null;
      };
      const primaryTotalDays = Math.max(1, Math.floor(Number(primaryData.total_days || 1) || 1));

      // Rule #1 & Rule #2: Strictly inspect ONLY completed daily_payout transactions for THIS order.
      const payoutLatestByOrderKey = new Map<string, number>();
      const claimedDNumbers = new Set<number>();
      const seenTxIds = new Set<string>();
      const historicalOrderTxs: Array<{
        id: string;
        type: string;
        reference_id: string;
        amount: number;
        ms: number;
        rawDate: unknown;
      }> = [];

      const recordOrderDailyPayoutTx = (txId: string, tData: Record<string, any>, isCanonicalProbe = false) => {
        if (seenTxIds.has(txId)) return;
        const typeStr = String(tData.type || '').trim();
        const statusStr = String(tData.status || '').trim();
        const refIdStr = String(tData.reference_id || '').trim();
        const txNumStr = String(tData.tx_number || txId).trim();
        const dNum = extractStrictDailyPayoutD(txNumStr) ?? extractStrictDailyPayoutD(txId);
        const matchesOrd =
          isCanonicalProbe ||
          refIdStr === orderNum ||
          refIdStr === subOrderDocId ||
          (isNumericId && refIdStr === idOrNum) ||
          txNumStr.startsWith(`PAY_${orderNum}_D`) ||
          txNumStr.startsWith(`PAY_${subOrderDocId}_D`);
        if (typeStr !== 'daily_payout' && !isCanonicalProbe) return;
        if (matchesOrd && dNum && dNum >= 1 && (statusStr === 'completed' || isCanonicalProbe)) {
          claimedDNumbers.add(dNum);
        }
        if (typeStr !== 'daily_payout' || statusStr !== 'completed') return;
        seenTxIds.add(txId);
        const ts = parseFirestoreTimestampMs(tData.createdAt);
        const isoTs = parseFirestoreTimestampMs(tData.created_at);
        const best = Number.isFinite(ts) ? ts : isoTs;
        if (Number.isFinite(best)) {
          if (refIdStr) {
            const prev = payoutLatestByOrderKey.get(refIdStr) || 0;
            if (best > prev) payoutLatestByOrderKey.set(refIdStr, best);
          }
          const txMatch = txNumStr.match(/^PAY_(.+)_D(\d+)$/i);
          if (txMatch && txMatch[1]) {
            const prev = payoutLatestByOrderKey.get(txMatch[1]) || 0;
            if (best > prev) payoutLatestByOrderKey.set(txMatch[1], best);
          }
          if (matchesOrd) {
            historicalOrderTxs.push({
              id: txId,
              type: typeStr,
              reference_id: refIdStr || orderNum,
              amount: Number(tData.amount || 0),
              ms: best,
              rawDate: tData.createdAt ?? tData.created_at ?? new Date(best).toISOString(),
            });
          }
        }
      };

      if (memberTxSnap) {
        for (const td of memberTxSnap.docs) {
          recordOrderDailyPayoutTx(td.id, td.data() as Record<string, any>, false);
        }
      }

      // Gapless deterministic probe of PAY_{subOrderDocId}_D{d} (and PAY_{orderNum}_D{d})
      // so missing docs beyond limit(1000) or stale days_claimed can NEVER hide existing D1..Dk payouts!
      const candidateOrderPrefixes = Array.from(new Set([subOrderDocId, orderNum].filter(Boolean)));
      for (let d = 1; d <= primaryTotalDays; d++) {
        if (claimedDNumbers.has(d)) continue;
        const snaps = await Promise.all(
          candidateOrderPrefixes.map((prefix) => {
            const txId = `PAY_${prefix}_D${d}`;
            return getDocFromServer(doc(db, 'transactions', txId))
              .catch(() => getDoc(doc(db, 'transactions', txId)))
              .catch(() => null);
          })
        );
        let foundAnyForDay = false;
        for (const s of snaps) {
          if (s && s.exists()) {
            foundAnyForDay = true;
            recordOrderDailyPayoutTx(s.id, s.data() as Record<string, any>, true);
          }
        }
        if (!foundAnyForDay) {
          const higherClaimedExists = Array.from(claimedDNumbers).some((existingD) => existingD > d);
          if (!higherClaimedExists) {
            break;
          }
        }
      }

      const historicalOrderTxMs = historicalOrderTxs.map((t) => t.ms);
      const preTxNowMs = Date.now() + clockOffsetMs;
      const preTxTodayBd = toBangladeshDateKey(preTxNowMs);
      const computePreTxUnifiedCandidates = (overrideNowMs: number): UnifiedSlotOrderCandidate[] => {
        const docsPool = subSnapList?.docs || [];
        return docsPool.map((d) => {
          const od = d.data() as Record<string, any>;
          const oNum = String(od.order_number || d.id).trim();
          const orderedAtMsVal = new Date(od.ordered_at || overrideNowMs).getTime();
          const storedFirstMsVal = parseFirestoreTimestampMs(od.first_24h_ends_at);
          const createdTsMsVal = parseFirestoreTimestampMs(od.createdAt);
          const payoutOnlyList = [
            payoutLatestByOrderKey.get(oNum) || NaN,
            payoutLatestByOrderKey.get(d.id) || NaN,
          ].filter((ms) => Number.isFinite(ms) && ms > 0);
          const latestPayoutMs = payoutOnlyList.length > 0 ? Math.max(...payoutOnlyList) : NaN;
          const anchorMsVal = computeFixedClaimAnchorMs({
            claimAnchorMs: od.claim_anchor_ms,
            claimAnchorAt: od.claim_anchor_at,
            storedFirstMs: storedFirstMsVal,
            orderedAtMs: orderedAtMsVal,
            createdTsMs: createdTsMsVal,
            firstHours,
            fallbackNowMs: overrideNowMs,
          });
          return {
            status: String(od.status || ''),
            daysClaimed: Math.max(0, Math.floor(Number(od.days_claimed || 0) || 0)),
            totalDays: Math.max(1, Math.floor(Number(od.total_days || 1) || 1)),
            anchorMs: anchorMsVal,
            firstEndsMs: storedFirstMsVal,
            orderedAtMs: orderedAtMsVal,
            createdTsMs: createdTsMsVal,
            latestClaimMs: latestPayoutMs,
            claimedToday:
              Number.isFinite(latestPayoutMs) && toBangladeshDateKey(latestPayoutMs) === toBangladeshDateKey(overrideNowMs),
          };
        });
      };
      const buildAlreadyClaimedMsg = (
        baseOrd: Record<string, any>,
        matchedTx: { id: string; type: string; reference_id: string; amount: number; rawDate: unknown },
        dayNum?: number
      ) => {
        const rawDateStr =
          matchedTx.rawDate && typeof (matchedTx.rawDate as any)?.toDate === 'function'
            ? (matchedTx.rawDate as any).toDate().toISOString()
            : typeof (matchedTx.rawDate as any)?.seconds === 'number'
              ? `Timestamp(seconds=${(matchedTx.rawDate as any).seconds})`
              : String(matchedTx.rawDate || '');
        const dayLabel = dayNum ? `দিন ${dayNum} (D${dayNum})` : 'এই দিন';
        return `${dayLabel}-এর টাকা ইতিমধ্যেই গ্রহণ করা হয়েছে। [মিলিত ট্রানজেকশন: id=${matchedTx.id}, type=${matchedTx.type}, ref=${matchedTx.reference_id || baseOrd.order_number || orderNum}, amt=${matchedTx.amount}, date=${rawDateStr}]`;
      };
      // Note: Do NOT block by calendar date — unlock strictly follows purchaseMs + day * 24h,
      // and duplicate payouts for the same day D{n} are blocked atomically inside runTransaction.

      let outcomeMsg = 'দৈনিক লভ্যাংশ সফলভাবে আপনার ব্যালেন্সে যোগ হয়েছে।';
      const claimDiagRef: {
        current: {
          uid: string;
          subOrderDocId: string;
          globalOrderId: string;
          nextDaysClaimed: number;
          payoutTx: string;
          shouldUpdateGlobal: boolean;
          mData: Record<string, any>;
          oData: Record<string, any>;
          subData: Record<string, any> | null;
          gData: Record<string, any> | null;
          memberUpdate: Record<string, any>;
          orderPatch: Record<string, any>;
          txPayload: Record<string, any>;
        } | null;
      } = { current: null };
      let claimedOrderRes: OrderRecord | null = null;
      let claimedPayoutAmt = 0;
      let claimedDayRes = 0;
      let claimedWalletAfter: number | null = null;
      let claimedReceivedAfter: number | null = null;
      let claimedPendingAfter: number | null = null;
      let claimedTxNumber: string | null = null;
      let claimBuyerSnapshot: Record<string, any> | null = null;
      let claimOrderSnapshot: Record<string, any> | null = null;
      let claimCompletedIso = '';

      try {
        await runTransaction(db, async (tx) => {
          const memRef = doc(db, 'members', cur.uid);
          const [mSnap, subSnap, gSnap] = await Promise.all([
            tx.get(memRef),
            tx.get(siblingSubRef),
            tx.get(siblingTopRef),
          ]);
          if (!mSnap.exists() || (!subSnap.exists() && !gSnap.exists())) {
            throw Object.assign(new Error('পণ্য সংগ্রহ খুঁজে পাওয়া যায়নি।'), { status: 404 });
          }
          if (!subSnap.exists()) {
            throw Object.assign(
              new Error('এই অর্ডারটি আপনার অ্যাকাউন্টের মূল তালিকায় সিঙ্ক করা নেই। দয়া করে অ্যাডমিন সাপোর্টে জানান।'),
              { status: 409 }
            );
          }
          const mData = mSnap.data();
          if (String(mData.status || 'active') === 'suspended') {
            throw Object.assign(new Error('আপনার অ্যাকাউন্টটি স্থগিত রয়েছে। অ্যাডমিনের সাথে যোগাযোগ করুন।'), { status: 403 });
          }
          const subData = subSnap.data() as Record<string, any>;
          const gData = gSnap.exists() ? (gSnap.data() as Record<string, any>) : null;
          if (subData.uid && String(subData.uid) !== cur.uid) {
            throw Object.assign(new Error('অন্য সদস্যের পণ্য গ্রহণ করা যাবে না।'), { status: 403 });
          }
          if (gData && String(gData.uid || '') !== cur.uid) {
            throw Object.assign(new Error('অন্য সদস্যের পণ্য গ্রহণ করা যাবে না।'), { status: 403 });
          }
          const oData: Record<string, any> = subData;
          const toSafeNonNeg = (v: unknown, fallback = 0): number => {
            const n = Number(v);
            return Number.isFinite(n) && n >= 0 ? n : fallback;
          };
          const terminalStatuses = ['completed', 'cancelled', 'refunded', 'missed_window'];
          const effectiveStatus = terminalStatuses.includes(String(subData.status || ''))
            ? String(subData.status)
            : String(oData.status || '');

          const totalDays = Math.max(1, Math.floor(toSafeNonNeg(oData.total_days, 1)));
          // Rule #2 & #3: Compute smallest missing D strictly from daily_payout transaction IDs (never days_claimed count or elapsed date).
          let nextDaysClaimed = -1;
          for (let d = 1; d <= totalDays; d++) {
            if (!claimedDNumbers.has(d)) {
              nextDaysClaimed = d;
              break;
            }
          }
          if (nextDaysClaimed === -1 || nextDaysClaimed > totalDays) {
            throw Object.assign(
              new Error(`এই অর্ডারের সব ${totalDays} দিনের লভ্যাংশ ইতিমধ্যেই গ্রহণ করা হয়েছে।`),
              { status: 400, code: 'all-days-claimed' }
            );
          }
          const curDays = Math.max(0, nextDaysClaimed - 1);
          const canonicalOrderRefId = subOrderDocId;
          const payoutTx = `PAY_${canonicalOrderRefId}_D${nextDaysClaimed}`;
          const payoutTxRef = doc(db, 'transactions', payoutTx);
          const prevTxRef = nextDaysClaimed > 1 ? doc(db, 'transactions', `PAY_${canonicalOrderRefId}_D${nextDaysClaimed - 1}`) : null;

          // Read deterministic payout lock AND alternate/previous day payout inside the atomic transaction
          const altPayoutTxRef =
            orderNum !== subOrderDocId ? doc(db, 'transactions', `PAY_${orderNum}_D${nextDaysClaimed}`) : null;
          const [existingTxSnap, altExistingTxSnap, prevTxSnap] = await Promise.all([
            tx.get(payoutTxRef),
            altPayoutTxRef ? tx.get(altPayoutTxRef) : Promise.resolve(null),
            prevTxRef ? tx.get(prevTxRef) : Promise.resolve(null),
          ]);

          const effectiveNowMs = Date.now() + clockOffsetMs;
          const nowIso = new Date(effectiveNowMs).toISOString();
          const orderedAtMs = new Date(oData.ordered_at || effectiveNowMs).getTime();
          const storedFirstMsCandidates = [
            parseFirestoreTimestampMs(subData.first_24h_ends_at),
            parseFirestoreTimestampMs(gData?.first_24h_ends_at),
          ].filter((ms) => Number.isFinite(ms));
          const storedFirstMs =
            storedFirstMsCandidates.length > 0
              ? Math.min(...storedFirstMsCandidates)
              : orderedAtMs + firstHours * 3600 * 1000;
          const createdTsMs = parseFirestoreTimestampMs(subData.createdAt);

          // Strictly include ONLY daily_payout transaction timestamps (never stale order claimed_at strings)
          const claimTimestamps: number[] = [...historicalOrderTxMs];
          if (prevTxSnap?.exists()) {
            const ptd = prevTxSnap.data() as Record<string, any>;
            claimTimestamps.push(parseFirestoreTimestampMs(ptd.createdAt));
            claimTimestamps.push(parseFirestoreTimestampMs(ptd.created_at));
          }
          const matchedExistingTx = existingTxSnap.exists()
            ? existingTxSnap
            : altExistingTxSnap?.exists()
              ? altExistingTxSnap
              : null;
          if (matchedExistingTx) {
            const etd = matchedExistingTx.data() as Record<string, any>;
            const ets = parseFirestoreTimestampMs(etd.createdAt);
            const eiso = parseFirestoreTimestampMs(etd.created_at);
            const bestEts = Number.isFinite(ets) ? ets : eiso;
            throw Object.assign(
              new Error(
                buildAlreadyClaimedMsg(subData, {
                  id: matchedExistingTx.id,
                  type: String(etd.type || 'daily_payout'),
                  reference_id: String(etd.reference_id || orderNum),
                  amount: Number(etd.amount || 0),
                  rawDate: etd.createdAt ?? etd.created_at ?? (Number.isFinite(bestEts) ? new Date(bestEts).toISOString() : ''),
                })
              ),
              { status: 409, code: 'already-claimed-tx-exists' }
            );
          }

          const txUnifiedCandidates = computePreTxUnifiedCandidates(effectiveNowMs);
          const resolvedUnifiedSlotMs = resolveMemberUnifiedSlotMs({
            savedMemberSlotMs: mData.daily_claim_slot_ms,
            orders: txUnifiedCandidates,
            nowMs: effectiveNowMs,
            firstHours,
          });
          const rawAnchorMs = Number(subData.claim_anchor_ms || gData?.claim_anchor_ms || 0);
          const rawAnchorAt = subData.claim_anchor_at || gData?.claim_anchor_at || null;
          const guard = evaluateOrderDailyClaimWindow({
            nowMs: effectiveNowMs,
            firstHours,
            secondHours,
            curDays,
            totalDays,
            status: effectiveStatus,
            storedFirstMs,
            claimAnchorMs: Number.isFinite(rawAnchorMs) && rawAnchorMs > 0 ? rawAnchorMs : undefined,
            claimAnchorAt: typeof rawAnchorAt === 'string' ? rawAnchorAt : null,
            unifiedSlotMs: resolvedUnifiedSlotMs,
            createdTsMs,
            orderedAtMs,
            lastClaimTimestamps: claimTimestamps,
            txExistsForNextDay: false,
          });
          if (!guard.allowed) {
            throw Object.assign(new Error(guard.reason || 'এই লভ্যাংশ ইতিমধ্যে গ্রহণ করা হয়েছে।'), {
              status: guard.statusCode || 400,
              code: guard.statusCode === 409 ? 'already-claimed-today' : 'claim-window-blocked',
            });
          }

          const isFinalDay = nextDaysClaimed >= totalDays;
          const payoutAmt = toSafeNonNeg(oData.daily_payout_amount, 0);
          if (payoutAmt <= 0) {
            throw Object.assign(new Error('এই পণ্যের দৈনিক আয়ের পরিমাণ সঠিক নয়।'), { status: 400 });
          }
          const newWallet = Math.round((toSafeNonNeg(mData.wallet_balance, 0) + payoutAmt) * 100) / 100;
          const newPending = Math.max(0, Math.round((toSafeNonNeg(mData.pending_amount, 0) - payoutAmt) * 100) / 100);
          const newReceived = Math.round((toSafeNonNeg(mData.received_amount, 0) + payoutAmt) * 100) / 100;

          const memberUpdate: Record<string, any> = {
            wallet_balance: newWallet,
            pending_amount: newPending,
            received_amount: newReceived,
            last_claim_order_num: canonicalOrderRefId,
            updatedAt: serverTimestamp(),
          };
          if (!isValidEpochSlotMs(mData.daily_claim_slot_ms) && isValidEpochSlotMs(resolvedUnifiedSlotMs)) {
            memberUpdate.daily_claim_slot_ms = Math.round(resolvedUnifiedSlotMs);
          }

          const resolvedAnchorIso = new Date(guard.anchorMs).toISOString();
          const resolvedAnchorMs = Math.round(guard.anchorMs);
          const buildOrderPatch = (existingDoc: Record<string, any>): Record<string, any> => {
            const patch: Record<string, any> = isFinalDay
              ? {
                  status: 'completed',
                  days_claimed: nextDaysClaimed,
                  claimed_at: nowIso,
                  payout_verified_at: nowIso,
                  updatedAt: serverTimestamp(),
                }
              : {
                  status: 'waiting_24h',
                  days_claimed: nextDaysClaimed,
                  claimed_at: nowIso,
                  payout_verified_at: nowIso,
                  first_24h_ends_at: new Date(guard.nextFirstEndsMs).toISOString(),
                  second_24h_ends_at: new Date(guard.nextSecondEndsMs).toISOString(),
                  updatedAt: serverTimestamp(),
                };
            if (!('claim_anchor_at' in existingDoc)) {
              patch.claim_anchor_at = resolvedAnchorIso;
            }
            if (!('claim_anchor_ms' in existingDoc)) {
              const docCreatedMs = parseFirestoreTimestampMs(existingDoc.createdAt);
              if (!Number.isFinite(docCreatedMs) || resolvedAnchorMs >= docCreatedMs) {
                patch.claim_anchor_ms = resolvedAnchorMs;
              }
            }
            return patch;
          };

          const subOrderPatch = buildOrderPatch(subData);
          const txPayload: Record<string, any> = {
            tx_number: payoutTx,
            uid: cur.uid,
            type: 'daily_payout',
            amount: payoutAmt,
            balance_after: newWallet,
            status: 'completed',
            reference_id: canonicalOrderRefId,
            description_bn: `পণ্য সংগ্রহ #${orderNum} — দিন ${nextDaysClaimed}/${totalDays} অর্থ গ্রহণ`,
            created_at: nowIso,
            createdAt: serverTimestamp(),
          };

          const claimableStatuses = ['pending', 'waiting_24h', 'claim_window_open', 'claim_pending_payout'];
          const gDaysRaw = gData ? Math.floor(toSafeNonNeg(gData.days_claimed, 0)) : -1;
          const gCreatedMs = gData ? parseFirestoreTimestampMs(gData.createdAt) : NaN;
          const gFreshOk =
            !gData ||
            !Number.isFinite(gCreatedMs) ||
            nextDaysClaimed >= 2 ||
            effectiveNowMs >= gCreatedMs + firstHours * 3600 * 1000;
          const shouldUpdateGlobal = Boolean(
            gData &&
              String(gData.uid || '') === cur.uid &&
              siblingTopRef.id === canonicalOrderRefId &&
              gDaysRaw < nextDaysClaimed &&
              claimableStatuses.includes(String(gData.status || '')) &&
              gFreshOk
          );

          claimDiagRef.current = {
            uid: cur.uid,
            subOrderDocId,
            globalOrderId: globalOrderDocId,
            nextDaysClaimed,
            payoutTx,
            shouldUpdateGlobal,
            mData,
            oData,
            subData,
            gData,
            memberUpdate,
            orderPatch: subOrderPatch,
            txPayload,
          };

          tx.update(memRef, memberUpdate);
          tx.update(siblingSubRef, subOrderPatch);

          if (shouldUpdateGlobal && gData) {
            tx.update(siblingTopRef, buildOrderPatch(gData));
          }
          tx.set(payoutTxRef, txPayload);

          outcomeMsg = isFinalDay
            ? `৳${payoutAmt} সফলভাবে ওয়ালেটে যোগ হয়েছে! নতুন ব্যালেন্স: ৳${newWallet} (সব দিন সম্পন্ন)`
            : `৳${payoutAmt} সফলভাবে ওয়ালেটে যোগ হয়েছে! নতুন ব্যালেন্স: ৳${newWallet}`;
          const orderPurchaseMs = resolveOrderPurchaseBaseMs({
            orderedAtMs,
            createdTsMs,
            storedFirstMs,
            fallbackAnchorMs: resolvedAnchorMs,
            firstHours,
          });
          claimedOrderRes = {
            ...oData,
            ...subOrderPatch,
            id: oData.id || orderNum,
            order_number: orderNum,
            first_24h_ends_at: isFinalDay ? oData.first_24h_ends_at : new Date(guard.nextFirstEndsMs).toISOString(),
            second_24h_ends_at: isFinalDay ? oData.second_24h_ends_at : new Date(guard.nextSecondEndsMs).toISOString(),
            claim_anchor_at: resolvedAnchorIso,
            claim_anchor_ms: resolvedAnchorMs,
            ...(Number.isFinite(orderPurchaseMs) && orderPurchaseMs > 0
              ? { effective_purchase_ms: orderPurchaseMs }
              : {}),
            claimed_today: 1,
            last_claimed_at: nowIso,
          } as OrderRecord;
          claimedPayoutAmt = payoutAmt;
          claimedDayRes = nextDaysClaimed;
          claimedWalletAfter = newWallet;
          claimedReceivedAfter = newReceived;
          claimedPendingAfter = newPending;
          claimedTxNumber = payoutTx;
          claimBuyerSnapshot = mData;
          claimOrderSnapshot = oData;
          claimCompletedIso = nowIso;
        });
      } catch (err: any) {
        const errCode = err?.code ? String(err.code) : '';
        let diagDetail = '';
        if (errCode === 'permission-denied' && claimDiagRef.current) {
          const {
            uid: dUid,
            subOrderDocId: dSubId,
            nextDaysClaimed: dNextD,
            payoutTx: dPayTx,
            shouldUpdateGlobal: dUpdGlobal,
            mData: exM,
            oData: exO,
            subData: dSub,
            gData: dTop,
          } = claimDiagRef.current;
          const fails: string[] = [];
          if (exO.uid !== dUid) fails.push(`order.uid (${String(exO.uid)}) != auth.uid (${dUid})`);
          if (!['pending', 'waiting_24h', 'claim_window_open', 'claim_pending_payout'].includes(String(exO.status))) {
            fails.push(`order.status (${String(exO.status)}) invalid`);
          }
          if (dSub && dTop && Number(dSub.days_claimed || 0) !== Number(dTop.days_claimed || 0)) {
            fails.push(`sub/top days (${Number(dSub.days_claimed || 0)} vs ${Number(dTop.days_claimed || 0)})`);
          }
          if (exM.uid !== dUid) fails.push(`member.uid (${String(exM.uid)}) != auth.uid`);
          fails.push(`sub=${dSubId}, preDays=${Number(exO.days_claimed || 0)}, nextD=${dNextD}, tx=${dPayTx}, topSync=${dUpdGlobal}`);
          diagDetail = fails.join('; ');
          console.error('[FRUVELLA Claim Rule Diagnostic]', diagDetail);
        }
        logErrorToFirestore({
          source: 'firebaseBackend',
          action: 'order_claim',
          severity: 'error',
          message: err?.code ? `[${err.code}] ${err?.message || 'Order claim failed'}` : err?.message || 'Order claim failed',
          details: { orderNum, subOrderDocId, code: err?.code || null, diagnostic: diagDetail || null },
        }).catch(() => {});
        const rawMsg = String(err?.message || 'অর্থ গ্রহণ ব্যর্থ হয়েছে।');
        const fullMsg =
          errCode === 'permission-denied' && diagDetail
            ? `[${errCode}] ${rawMsg} (${diagDetail})`
            : errCode && !rawMsg.includes(errCode)
              ? `[${errCode}] ${rawMsg}`
              : rawMsg;
        throw Object.assign(new Error(fullMsg), {
          status: err?.status || (errCode === 'permission-denied' ? 403 : 400),
          code: errCode || undefined,
        });
      }

      // Multi-tier B/C/D commission on daily return claim (default basis: 'daily_return')
      const claimBasis = String(liveSettings.referral_bonus_basis || 'daily_return').trim();
      if (
        liveSettings.referral_bonus_enabled !== 'false' &&
        claimBasis === 'daily_return' &&
        claimedPayoutAmt > 0 &&
        claimedDayRes >= 1 &&
        claimBuyerSnapshot &&
        claimOrderSnapshot
      ) {
        const bRefCode = String((claimBuyerSnapshot as Record<string, any>).referred_by_code || '').trim().toUpperCase();
        const oProdSlug = String((claimOrderSnapshot as Record<string, any>).product_slug || '').trim();
        if (bRefCode && oProdSlug) {
          const prodSnap = await getDoc(doc(db, 'products', oProdSlug)).catch(() => null);
          const pDataObj = prodSnap?.exists() ? (prodSnap.data() as Record<string, any>) : null;
          const createdDailyRefTxNums = await distributeMultiTierReferralBonusFirestore({
            buyerUid: cur.uid,
            buyerName: String((claimBuyerSnapshot as Record<string, any>).name || 'সদস্য').trim(),
            buyerRefCode: bRefCode,
            buyerReferredByAdmin: (claimBuyerSnapshot as Record<string, any>).referred_by_admin,
            orderNumber: subOrderDocId,
            productSlug: oProdSlug,
            productNameBn: String((claimOrderSnapshot as Record<string, any>).product_name_bn || 'পণ্য').trim(),
            productPrice: toSafeNonNeg((claimOrderSnapshot as Record<string, any>).product_price, 0),
            productData: pDataObj,
            basis: 'daily_return',
            baseAmount: claimedPayoutAmt,
            dayNumber: claimedDayRes,
            totalDays: Math.max(1, Math.floor(toSafeNonNeg((claimOrderSnapshot as Record<string, any>).total_days, 1))),
            nowIso: claimCompletedIso || new Date().toISOString(),
            liveSettings,
          });
          if (createdDailyRefTxNums.length > 0) {
            await syncReferralBalanceAfterViaServer(subOrderDocId, createdDailyRefTxNums);
          }
        }
      }

      invalidateFirebaseReadCaches({ overview: true, uid: cur.uid });
      return {
        ok: true,
        status: 200,
        message: outcomeMsg,
        order: claimedOrderRes || undefined,
        payoutAmt: claimedPayoutAmt || undefined,
        claimedDay: claimedDayRes || undefined,
        wallet_balance: claimedWalletAfter ?? undefined,
        received_amount: claimedReceivedAfter ?? undefined,
        pending_amount: claimedPendingAfter ?? undefined,
        tx_number: claimedTxNumber ?? undefined,
      };
    })();

    _inFlightOrderClaims.set(rawMutexKey, claimWorkPromise);
    try {
      return await claimWorkPromise;
    } finally {
      if (_inFlightOrderClaims.get(rawMutexKey) === claimWorkPromise) {
        _inFlightOrderClaims.delete(rawMutexKey);
      }
      if (resolvedMutexKey && _inFlightOrderClaims.get(resolvedMutexKey) === claimWorkPromise) {
        _inFlightOrderClaims.delete(resolvedMutexKey);
      }
    }
  }

  // Weekly Salary Claim (Wednesday rule & fixed tiers: 5=400, 10=900, 20=1900, 45=5500, 100=15000)
  if (cleanPath === '/api/weekly-salary/claim' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('অনুগ্রহ করে লগইন করুন।'), { status: 401 });

    throw Object.assign(
      new Error('সাপ্তাহিক বোনাস কার্যক্রম স্থায়ীভাবে বন্ধ করা হয়েছে।'),
      { status: 400 }
    );


  }

  // 20. Support Media Upload (Authenticated members/admins only)
  if (cleanPath === '/api/support/media' && method === 'POST') {
    if (!auth.currentUser) {
      throw Object.assign(new Error('মিডিয়া আপলোডের জন্য অনুগ্রহ করে লগইন করুন।'), { status: 401 });
    }
    const targetTicketId = typeof body?.ticketId === 'string' ? body.ticketId.trim() : undefined;
    if (body?.dataUrl) {
      const uploaded = await uploadMediaDataUrlToFirestore(body.dataUrl, body.fileName, body.mimeType, targetTicketId);
      return uploaded;
    }
    const file = body instanceof FormData ? (body.get('file') as File) : null;
    if (file) {
      const formTicketId = body instanceof FormData ? String(body.get('ticketId') || '').trim() || undefined : targetTicketId;
      const uploaded = await uploadMediaToFirestore(file, undefined, formTicketId);
      return uploaded;
    }
    return { mediaUrl: body?.mediaUrl || '', mediaType: body?.mediaType || 'image', mediaName: body?.mediaName || 'Media' };
  }

  // Helper: Resolve persistent Guest Support Session ID & secret token
  const resolveGuestSupportSessionAndToken = (): { guestId: string; guestToken: string } => {
    let guestId = '';
    let guestToken = '';
    try {
      guestId = String(window.localStorage.getItem('fruvella_guest_support_id') || '').trim();
      guestToken = String(window.localStorage.getItem('fruvella_guest_token') || '').trim();
    } catch {}
    if (!guestId || !/^[a-zA-Z0-9_-]{8,64}$/.test(guestId)) {
      const randBytes = new Uint8Array(16);
      crypto.getRandomValues(randBytes);
      guestId = `gst_${Array.from(randBytes).map((b) => b.toString(16).padStart(2, '0')).join('')}`;
      try { window.localStorage.setItem('fruvella_guest_support_id', guestId); } catch {}
    }
    if (!guestToken || !/^[a-zA-Z0-9_-]{16,64}$/.test(guestToken)) {
      const tokenBytes = new Uint8Array(24);
      crypto.getRandomValues(tokenBytes);
      guestToken = Array.from(tokenBytes).map((b) => b.toString(16).padStart(2, '0')).join('');
      try { window.localStorage.setItem('fruvella_guest_token', guestToken); } catch {}
    }
    return { guestId, guestToken };
  };

  const resolveGuestSupportSessionId = (): string => resolveGuestSupportSessionAndToken().guestId;

  const loadSortedSupportMessages = async (
    tktId: string,
    includeHidden = false,
    preferServer = false
  ): Promise<{ messages: SupportMessage[]; hiddenDocIds: string[]; ok: boolean }> => {
    const isMemberThread = tktId.startsWith('tkt_mem_');
    const msgLimit = isMemberThread ? 200 : 60;
    const colRef = collection(db, 'support_tickets', tktId, 'messages');
    const fetchSnap = async (qRef: any) =>
      preferServer ? getDocsFromServer(qRef).catch(() => getDocs(qRef)) : getDocs(qRef);
    let ok = false;
    let usedOrderedQuery = false;
    let docs: Array<any> = [];

    // Primary query uses created_at (ISO string), which every message write includes,
    // so legacy docs missing createdAt serverTimestamp are never silently excluded by Firestore orderBy.
    const primarySnap = await fetchSnap(
      query(colRef, orderBy('created_at', 'desc'), limit(msgLimit))
    ).catch((err) => {
      console.warn('[support-history] created_at query failed', {
        ticketId: tktId,
        code: err?.code,
        message: String(err?.message || '').slice(0, 140),
      });
      return null;
    });
    if (primarySnap) {
      ok = true;
      usedOrderedQuery = true;
      docs = primarySnap.docs;
    } else {
      const tsSnap = await fetchSnap(
        query(colRef, orderBy('createdAt', 'desc'), limit(msgLimit))
      ).catch((err) => {
        console.warn('[support-history] createdAt fallback query failed', {
          ticketId: tktId,
          code: err?.code,
          message: String(err?.message || '').slice(0, 140),
        });
        return null;
      });
      if (tsSnap) {
        ok = true;
        usedOrderedQuery = true;
        docs = tsSnap.docs;
      }
    }

    // If BOTH ordered queries failed (e.g. missing index) OR a member thread returned relatively few rows,
    // paginate through the subcollection so older/newer docs missing indexed fields are never dropped.
    if (!usedOrderedQuery || (isMemberThread && docs.length < 20)) {
      const pageSize = 200;
      const maxPages = isMemberThread ? 5 : 2;
      const byId = new Map<string, any>();
      for (const d of docs) byId.set(d.id, d);
      let cursor: any = null;
      let scanOk = false;
      for (let page = 0; page < maxPages; page++) {
        const q = cursor
          ? query(colRef, startAfter(cursor), limit(pageSize))
          : query(colRef, limit(pageSize));
        const pageSnap = await fetchSnap(q).catch((err) => {
          console.warn('[support-history] unordered fallback page failed', {
            ticketId: tktId,
            page,
            code: err?.code,
            message: String(err?.message || '').slice(0, 140),
          });
          return null;
        });
        if (!pageSnap) break;
        scanOk = true;
        for (const d of pageSnap.docs) {
          if (!byId.has(d.id)) byId.set(d.id, d);
        }
        if (pageSnap.docs.length < pageSize) break;
        cursor = pageSnap.docs[pageSnap.docs.length - 1];
      }
      if (scanOk) {
        ok = true;
        docs = Array.from(byId.values());
      }
    }

    const rows = docs.map((d, idx) => {
      const raw = d.data() as Record<string, any>;
      const iso =
        typeof raw.created_at === 'string' && raw.created_at
          ? raw.created_at
          : raw.createdAt && typeof raw.createdAt.toDate === 'function'
          ? raw.createdAt.toDate().toISOString()
          : new Date().toISOString();
      const rawSenderName = String(raw.sender_name || '').trim();
      const sanitizedSenderName =
        (tktId.startsWith('tkt_guest_') || rawSenderName.startsWith('অতিথি')) &&
        (raw.sender_type === 'member' || raw.sender_type === 'user')
          ? 'অতিথি (লগইন ছাড়া)'
          : rawSenderName;
      return {
        ...raw,
        sender_name: sanitizedSenderName,
        id: Number(raw.id || idx + 1),
        doc_id: raw.doc_id || d.id,
        created_at: iso,
      } as unknown as SupportMessage;
    });
    rows.sort((a, b) => {
      const ta = Date.parse(String(a.created_at || '')) || 0;
      const tb = Date.parse(String(b.created_at || '')) || 0;
      if (ta !== tb) return ta - tb;
      return Number(a.id || 0) - Number(b.id || 0);
    });
    const hiddenDocIds = rows
      .filter((m: any) => m.is_hidden === 1 || m.is_hidden === true)
      .map((m: any) => String(m.doc_id || '').trim())
      .filter(Boolean);
    const visible = includeHidden
      ? rows
      : rows.filter((m: any) => m.is_hidden !== 1 && m.is_hidden !== true);
    // Always keep the NEWEST msgLimit messages in chronological (oldest -> newest) order
    return { messages: visible.slice(-msgLimit), hiddenDocIds, ok };
  };

  const logAndVerifySupportWrites = async (
    tktId: string,
    writes: Array<Promise<unknown>>,
    retryUserMsg?: { ref: ReturnType<typeof doc>; payload: Record<string, any> }
  ): Promise<boolean> => {
    const results = await Promise.allSettled(writes);
    let userMsgPersisted = true;
    results.forEach((res, idx) => {
      if (res.status === 'rejected') {
        const err = res.reason as any;
        console.warn('[support-persist] write rejected', {
          ticketId: tktId,
          writeIndex: idx,
          code: err?.code,
          message: String(err?.message || err || '').slice(0, 140),
        });
      }
    });
    if (retryUserMsg) {
      const userWriteIdx = writes.findIndex((w: any) => w?.__isUserMsg === true);
      if (userWriteIdx !== -1 && results[userWriteIdx]?.status === 'rejected') {
        try {
          await setDoc(retryUserMsg.ref, retryUserMsg.payload);
          userMsgPersisted = true;
        } catch (retryErr: any) {
          userMsgPersisted = false;
          console.warn('[support-persist] user message retry failed', {
            ticketId: tktId,
            code: retryErr?.code,
            message: String(retryErr?.message || '').slice(0, 140),
          });
        }
      }
    }
    return userMsgPersisted;
  };

  if (cleanPath === '/api/support/read' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) return { ok: true };
    const ticketId = `tkt_mem_${cur.uid}`;
    await updateDoc(doc(db, 'support_tickets', ticketId), {
      unread_for_member: 0,
    }).catch(() => {});
    return { ok: true };
  }

  // 21. Support Tickets & Messages
  if (cleanPath === '/api/support/ticket' || cleanPath === '/api/support/guest/ticket') {
    const isGuest = cleanPath.includes('/guest');
    const cur = auth.currentUser;
    if (!isGuest && !cur) {
      throw Object.assign(new Error('সদস্য সহায়তা দেখতে লগইন প্রয়োজন।'), { status: 401 });
    }
    if (!isGuest && cur) {
      const memProf = await loadSupportMemberProfileCached(cur.uid).catch(() => null);
      await migrateGuestSupportTicketToMember(cur.uid, memProf).catch(() => {});
    }
    const guestObj = isGuest ? resolveGuestSupportSessionAndToken() : null;
    const ticketId = isGuest ? `tkt_guest_${guestObj!.guestId}_${guestObj!.guestToken}` : `tkt_mem_${cur!.uid}`;
    const guestId = guestObj?.guestId || null;

    let ticket: SupportTicket = {
      id: 1,
      ticket_number: `SUP-${(guestId || ticketId).slice(-8).toUpperCase()}`,
      status: 'ai_active',
      ai_paused: 0,
      unanswered_repeat_count: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    const [snap, msgLoadRes] = await Promise.all([
      getDoc(doc(db, 'support_tickets', ticketId)).catch((err) => {
        console.warn('[support-ticket] getDoc failed', {
          ticketId,
          code: err?.code,
          message: String(err?.message || '').slice(0, 140),
        });
        return null;
      }),
      loadSortedSupportMessages(ticketId, false),
    ]);
    if (snap && snap.exists()) {
      const tData = snap.data() as Record<string, any>;
      ticket = { ...ticket, ...tData } as SupportTicket;
      _supportTicketCache.set(ticketId, { ts: Date.now(), exists: true, data: tData });
    } else if (snap) {
      _supportTicketCache.set(ticketId, { ts: Date.now(), exists: false, data: {} });
    }
    if (!isGuest && Number(ticket.unread_for_member || 0) > 0 && snap?.exists()) {
      updateDoc(doc(db, 'support_tickets', ticketId), { unread_for_member: 0 }).catch(() => {});
      ticket.unread_for_member = 0;
    }

    let messages = msgLoadRes.messages;
    if (msgLoadRes.ok) {
      _supportMessagesCache.set(ticketId, { ts: Date.now(), data: msgLoadRes.messages });
    }
    if (messages.length === 0) {
      messages = [
        {
          id: 1,
          ticket_id: 1,
          sender_type: 'ai',
          sender_name: 'FRUVELLA AI সহায়ক',
          content: isGuest
            ? 'আসসালামু আলাইকুম! আমি FRUVELLA-এর এআই সহায়ক। লগইন, নিবন্ধন, রেফার লিংক, পণ্য বা যেকোনো সাধারণ প্রশ্ন করতে পারেন।'
            : 'আসসালামু আলাইকুম! আমি FRUVELLA-এর AI সহায়ক। পণ্য সংগ্রহ, ওয়ালেট, বিকাশ/নগদ পেমেন্ট, বোনাস বা পাসওয়ার্ড রিসেট সংক্রান্ত যেকোনো প্রশ্ন করতে পারেন।',
          is_unanswered_by_ai: 0,
          created_at: new Date().toISOString(),
        },
      ];
    }

    return {
      ticket,
      messages,
      hiddenDocIds: msgLoadRes.hiddenDocIds,
      ...(isGuest && guestId ? { guestSessionId: guestId } : {}),
    };
  }

  // Support Message (Persists reliably to Firestore & returns full chronological thread)
  if (cleanPath === '/api/support/message' || cleanPath === '/api/support/guest/message') {
    const isGuest = cleanPath.includes('/guest');
    const cur = auth.currentUser;
    if (!isGuest && !cur) {
      throw Object.assign(new Error('সদস্য সহায়তা ব্যবহার করতে লগইন প্রয়োজন।'), { status: 401 });
    }
    const { content, mediaUrl, mediaType, mediaName, mediaDataUrl, clientId } = body || {};
    if (isGuest) {
      if (
        (typeof mediaUrl === 'string' && mediaUrl.trim()) ||
        (typeof mediaDataUrl === 'string' && mediaDataUrl.trim()) ||
        (typeof mediaType === 'string' && mediaType.trim()) ||
        (typeof body?.pendingImageUrl === 'string' && body.pendingImageUrl.trim())
      ) {
        throw Object.assign(
          new Error('ছবি বা ভিডিও পাঠাতে এবং ছবি বিশ্লেষণ করতে অনুগ্রহ করে আগে লগইন করুন। লগইন ছাড়া শুধু লিখে প্রশ্ন করা যাবে।'),
          { status: 400 }
        );
      }
      const rawGuestText = String(content || '').trim();
      if (!rawGuestText) {
        throw Object.assign(new Error('অনুগ্রহ করে আপনার প্রশ্নটি লিখুন।'), { status: 400 });
      }
      if (rawGuestText.length > 500) {
        throw Object.assign(
          new Error('অতিথি বার্তা সর্বোচ্চ ৫০০ অক্ষরের হতে পারবে। অনুগ্রহ করে সংক্ষেপে লিখুন বা লগইন করুন।'),
          { status: 400 }
        );
      }
    }
    const guestObj = isGuest ? resolveGuestSupportSessionAndToken() : null;
    if (isGuest && guestObj) {
      checkGuestChatRateLimit(guestObj.guestId, typeof clientId === 'string' ? clientId : undefined);
    } else if (!isGuest && cur) {
      checkSupportActorRateLimit(`mem_${cur.uid}`);
    }
    const ticketId = isGuest ? `tkt_guest_${guestObj!.guestId}_${guestObj!.guestToken}` : `tkt_mem_${cur!.uid}`;
    const guestId = guestObj?.guestId || null;
    const guestToken = guestObj?.guestToken || null;

    const senderName = isGuest ? 'অতিথি (লগইন ছাড়া)' : 'সদস্য';

    const ticketRef = doc(db, 'support_tickets', ticketId);
    const cachedTicket = _supportTicketCache.get(ticketId);
    const cachedMsgs = _supportMessagesCache.get(ticketId);

    // ALWAYS fetch live ticket metadata & messages from server (never trust 30s cache for ticket status
    // so Admin accept/reply changes or transferred state can NEVER be overwritten by stale client writes!).
    let loadedHiddenDocIds: string[] = [];
    const [
      memberProfile,
      ticketLookup,
      loadedPriorMsgs,
      memberStats,
      sortedProdsForAi,
      liveSettingsForAi,
      globalNoticesForAi,
      prefetchedIdToken,
    ] = await Promise.all([
      cur && !isGuest ? loadSupportMemberProfileCached(cur.uid, true) : Promise.resolve(null),
      getDocFromServer(ticketRef)
        .catch(() => getDoc(ticketRef))
        .then((s) => {
          const entry = { exists: s.exists(), data: s.exists() ? s.data() || {} : {} };
          _supportTicketCache.set(ticketId, { ts: Date.now(), ...entry });
          return entry;
        })
        .catch(() => ({ exists: Boolean(cachedTicket?.exists), data: cachedTicket?.data || {} })),
      loadSortedSupportMessages(ticketId, false, true).then((res) => {
        loadedHiddenDocIds = res.hiddenDocIds;
        if (res.ok) {
          _supportMessagesCache.set(ticketId, { ts: Date.now(), data: res.messages });
          return res.messages;
        }
        return cachedMsgs?.data || [];
      }),
      cur && !isGuest
        ? loadSupportMemberStatsCached(cur.uid, true)
        : Promise.resolve({ ...EMPTY_SUPPORT_MEMBER_STATS }),
      loadSortedProducts(true).catch(() => STATIC_PRODUCTS),
      loadMergedAppSettings(true).catch(() => ({ ...DEFAULT_APP_SETTINGS })),
      !isGuest && cur ? loadPublishedGlobalNoticesForAi().catch(() => []) : Promise.resolve([]),
      !isGuest && cur ? getCachedFirebaseIdToken(cur) : Promise.resolve(null),
    ]);

    const nowIso = new Date().toISOString();
    const pendingWrites: Array<Promise<unknown>> = [];
    let ticketDocData: Record<string, any> = {};

    if (ticketLookup.exists) {
      ticketDocData = ticketLookup.data || {};
      const wasResolved = ticketDocData.status === 'resolved';
      const nextStatus = wasResolved ? 'ai_active' : (ticketDocData.status || 'ai_active');
      const nextAiPaused = wasResolved ? 0 : Number(ticketDocData.ai_paused || 0);
      ticketDocData = {
        ...ticketDocData,
        status: nextStatus,
        ai_paused: nextAiPaused,
        unread_for_member: 0,
        updated_at: nowIso,
      };
      // Only update status/ai_paused when reopening a resolved ticket; otherwise NEVER touch transferred status fields!
      pendingWrites.push(
        setDoc(
          ticketRef,
          {
            ...(wasResolved ? { status: 'ai_active', ai_paused: 0 } : {}),
            unread_for_member: 0,
            unread_for_agent: increment(1),
            updated_at: nowIso,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ).catch(() => {})
      );
    } else {
      const initialTicket = {
        ticket_number: `SUP-${(guestId || ticketId).slice(-8).toUpperCase()}`,
        uid: isGuest ? null : cur!.uid,
        is_guest: isGuest,
        guest_session_id: isGuest ? String(guestId) : null,
        guest_token: isGuest ? guestToken : null,
        member_name: isGuest ? 'অতিথি (লগইন ছাড়া)' : (memberProfile?.name || senderName),
        member_code: memberProfile?.member_code || (isGuest ? 'GUEST' : 'FRV-200001'),
        problem_summary: sanitizeSecretContent(String(content || 'সাধারণ সহায়তা')).slice(0, 80),
        status: 'ai_active',
        ai_paused: 0,
        unanswered_repeat_count: 0,
        unread_for_agent: 1,
        unread_for_member: 0,
        created_at: nowIso,
        updated_at: nowIso,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(ticketRef, initialTicket).catch((err) => {
        console.warn('[support-persist] initialTicket setDoc failed:', err?.code || err?.message);
      });
      ticketDocData = initialTicket;

      const welcomeTs = Date.now() - 1;
      const welcomeId = `msg_${welcomeTs}_welcome`;
      const welcomeFbToken = prefetchedIdToken || (cur ? await cur.getIdToken().catch(() => null) : null);
      const welcomeFallbackText = isGuest
        ? 'আসসালামু আলাইকুম! আমি FRUVELLA-এর এআই সহায়ক। লগইন, নিবন্ধন, রেফার লিংক, পণ্য বা যেকোনো সাধারণ প্রশ্ন করতে পারেন।'
        : 'আসসালামু আলাইকুম! আমি FRUVELLA-এর AI সহায়ক। পণ্য সংগ্রহ, ওয়ালেট, বিকাশ/নগদ পেমেন্ট, বোনাস বা পাসওয়ার্ড রিসেট সংক্রান্ত যেকোনো প্রশ্ন করতে পারেন।';
      pendingWrites.push(
        persistSystemMessageWithFallback({
          ticketId,
          msgId: welcomeId,
          kind: 'welcome',
          fallbackContent: welcomeFallbackText,
          fallbackSenderType: 'ai',
          isGuest,
          guestSessionId: guestId,
          guestToken,
          firebaseIdToken: welcomeFbToken,
          createdAtIso: new Date(welcomeTs).toISOString(),
        }).catch(() => false)
      );
    }
    _supportTicketCache.set(ticketId, { ts: Date.now(), exists: true, data: ticketDocData });

    const msgTs = Date.now();
    const userMsgId = clientId ? `msg_${String(clientId).replace(/[^a-zA-Z0-9_-]/g, '')}` : `msg_${msgTs}_u`;
    const userMsg: SupportMessage = {
      id: msgTs,
      doc_id: userMsgId,
      ...(clientId ? { client_id: String(clientId) } : {}),
      ticket_id: 1,
      sender_type: 'user',
      sender_name: memberProfile?.name || senderName,
      content: sanitizeSecretContent(content || ''),
      media_url: mediaUrl || null,
      media_type: mediaType || null,
      media_name: mediaName || null,
      is_unanswered_by_ai: 0,
      is_archived: 0,
      is_hidden: 0,
      delivery_status: 'sent',
      created_at: new Date(msgTs).toISOString(),
    };

    const userMsgRef = doc(db, 'support_tickets', ticketId, 'messages', userMsgId);
    const {
      is_archived: _omitArchived,
      is_hidden: _omitHidden,
      ...userMsgFirestoreFields
    } = userMsg;
    const userMsgWritePayload = {
      ...userMsgFirestoreFields,
      content: String(userMsg.content || '').slice(0, 4000),
      ...(isGuest && guestToken ? { guest_token: guestToken } : {}),
      createdAt: serverTimestamp(),
    };
    const userWritePromise = setDoc(userMsgRef, userMsgWritePayload) as Promise<unknown> & {
      __isUserMsg?: boolean;
    };
    userWritePromise.__isUserMsg = true;
    pendingWrites.push(userWritePromise);

    const priorMsgs = loadedPriorMsgs.filter(
      (m) => m.doc_id !== userMsgId && (!clientId || m.client_id !== String(clientId))
    );

    const lastAiPriorMsg = [...priorMsgs].reverse().find((m) => m.sender_type === 'ai')?.content || '';
    const effectiveHandoffStage = resolveEffectiveHandoffStage(ticketDocData, lastAiPriorMsg);
    const liveSupportEnabledNow = String(liveSettingsForAi?.live_support_enabled ?? 'true') !== 'false';
    const currentTicketNumber = String(
      ticketDocData.ticket_number || `SUP-${(guestId || ticketId).slice(-8).toUpperCase()}`
    );
    const handoffTransition = advanceAgentHandoffFlow({
      stage: effectiveHandoffStage,
      userText: String(content || ''),
      hasMedia: Boolean(mediaUrl),
      existingDetails: String(ticketDocData.agent_handoff_details || ''),
      liveSupportEnabled: liveSupportEnabledNow,
      ticketNumber: currentTicketNumber,
      isGuest: Boolean(isGuest || !cur),
    });

    if (handoffTransition.handled) {
      const stagePatch: Record<string, any> = {
        agent_handoff_stage: handoffTransition.nextStage,
        agent_handoff_details: handoffTransition.nextDetails,
        ...(handoffTransition.transferSummary !== undefined
          ? { ai_transfer_summary: handoffTransition.transferSummary }
          : {}),
        updated_at: nowIso,
        updatedAt: serverTimestamp(),
      };
      if (ticketDocData.recharge_flow?.stage && ticketDocData.recharge_flow.stage !== 'idle') {
        stagePatch.recharge_flow = { stage: 'idle', updated_at: nowIso };
      }
      if (handoffTransition.shouldTransfer) {
        stagePatch.status = 'agent_requested';
        stagePatch.ai_paused = 1;
        stagePatch.agent_replied = 0;
        stagePatch.agent_requested_at = nowIso;
        stagePatch.wait_notice_sent = 0;
        stagePatch.unread_for_agent = increment(1);
        if (handoffTransition.nextDetails) {
          stagePatch.problem_summary = sanitizeSecretContent(handoffTransition.nextDetails).slice(0, 140);
        }
      } else {
        if (handoffTransition.shouldIncrementAgentUnread) {
          stagePatch.unread_for_agent = increment(1);
        }
        if (handoffTransition.keepAiPaused) {
          stagePatch.ai_paused = 1;
        }
      }
      pendingWrites.push(setDoc(ticketRef, stagePatch, { merge: true }).catch(() => {}));
      ticketDocData = {
        ...ticketDocData,
        ...stagePatch,
        ...(handoffTransition.shouldTransfer || handoffTransition.shouldIncrementAgentUnread
          ? { unread_for_agent: Number(ticketDocData.unread_for_agent || 0) + 1 }
          : {}),
      };
      _supportTicketCache.set(ticketId, { ts: Date.now(), exists: true, data: ticketDocData });

      const aiTs = Math.max(Date.now(), msgTs + 2);
      const aiMsgId = `msg_${aiTs}_ai`;
      const aiIso = new Date(aiTs).toISOString();
      const aiReplyText = withSupportFooter(handoffTransition.replyBn);
      const aiMsgObj: SupportMessage = {
        id: aiTs,
        doc_id: aiMsgId,
        ticket_id: 1,
        sender_type: 'ai',
        sender_name: 'FRUVELLA AI সহায়ক',
        content: aiReplyText,
        is_unanswered_by_ai: 0,
        ...(handoffTransition.actionType ? { action_type: handoffTransition.actionType } : {}),
        is_archived: 0,
        is_hidden: 0,
        created_at: aiIso,
      };
      onAiDelta?.(aiReplyText);
      const handoffFbToken = prefetchedIdToken || (cur ? await cur.getIdToken().catch(() => null) : null);
      pendingWrites.push(
        persistAiReplyWithFallback({
          ticketId,
          msgId: aiMsgId,
          content: aiReplyText,
          topicKey: handoffTransition.topicKey,
          actionType: handoffTransition.actionType,
          navTarget: null,
          unanswered: 0,
          createdAtIso: aiIso,
          isGuest,
          guestSessionId: guestId,
          guestToken,
          firebaseIdToken: handoffFbToken,
          idNum: aiTs,
        }).catch(() => false)
      );
      const userMsgPersisted = await logAndVerifySupportWrites(ticketId, pendingWrites, {
        ref: userMsgRef,
        payload: userMsgWritePayload,
      });
      const fullMessages = [...priorMsgs, userMsg, aiMsgObj].slice(isGuest ? -40 : -150);
      if (userMsgPersisted) {
        _supportMessagesCache.set(ticketId, { ts: Date.now(), data: fullMessages });
      }
      return {
        ok: true,
        ...(userMsgPersisted ? {} : { persisted: false }),
        ticket: ticketDocData,
        messages: fullMessages,
        userMessage: userMsgPersisted ? userMsg : { ...userMsg, delivery_status: 'queued' as const },
        replyMessage: aiMsgObj,
        replyMessages: [aiMsgObj],
        aiResult: {
          replyBn: aiReplyText,
          canAnswer: true,
          needsAgent: handoffTransition.shouldTransfer,
          topicKey: handoffTransition.topicKey,
        },
        ...(isGuest && guestId ? { guestSessionId: guestId } : {}),
        hiddenDocIds: loadedHiddenDocIds,
      };
    }

    // If user sent a different question while awaiting_confirm_connect, reset stage to idle and proceed normally
    if (effectiveHandoffStage !== 'idle' && handoffTransition.nextStage === 'idle') {
      ticketDocData = { ...ticketDocData, agent_handoff_stage: 'idle', agent_handoff_details: '' };
      _supportTicketCache.set(ticketId, { ts: Date.now(), exists: true, data: ticketDocData });
      pendingWrites.push(
        setDoc(
          ticketRef,
          { agent_handoff_stage: 'idle', agent_handoff_details: '', updated_at: nowIso, updatedAt: serverTimestamp() },
          { merge: true }
        ).catch(() => {})
      );
    }

    // When live agent has joined/paused AI for this ticket, preserve message cleanly without AI auto-reply and notify Admin
    if (Number(ticketDocData.ai_paused || 0) === 1 || ticketDocData.status === 'agent_active') {
      if (isSupportTicketTransferred(ticketDocData)) {
        pendingWrites.push(
          setDoc(
            ticketRef,
            {
              unread_for_agent: increment(1),
              updated_at: nowIso,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ).catch(() => {})
        );
        ticketDocData = {
          ...ticketDocData,
          unread_for_agent: Number(ticketDocData.unread_for_agent || 0) + 1,
          updated_at: nowIso,
        };
      }
      const userMsgPersisted = await logAndVerifySupportWrites(ticketId, pendingWrites, {
        ref: userMsgRef,
        payload: userMsgWritePayload,
      });
      const fullMessages = [...priorMsgs, userMsg].slice(isGuest ? -40 : -150);
      if (userMsgPersisted) {
        _supportMessagesCache.set(ticketId, { ts: Date.now(), data: fullMessages });
      }
      return {
        ok: true,
        ...(userMsgPersisted ? {} : { persisted: false }),
        aiSilent: true,
        ticket: ticketDocData,
        messages: fullMessages,
        userMessage: userMsgPersisted ? userMsg : { ...userMsg, delivery_status: 'queued' as const },
        ...(isGuest && guestId ? { guestSessionId: guestId } : {}),
        hiddenDocIds: loadedHiddenDocIds,
      };
    }

    let imageHash = '';
    if (mediaUrl) {
      imageHash = await getMediaHashFromUrl(mediaUrl);
    }

    const activeRechargeStage = String((ticketDocData.recharge_flow as RechargeFlowState | undefined)?.stage || 'idle');
    const isImageMessage = Boolean(mediaUrl && mediaType === 'image');
    const shouldSkipRechargeForImage = isImageMessage && activeRechargeStage === 'idle';

    const rechargeFlowOut = shouldSkipRechargeForImage
      ? { handled: false, nextState: (ticketDocData.recharge_flow as RechargeFlowState) || { stage: 'idle' } }
      : advanceRechargeFlow({
          state: ticketDocData.recharge_flow as RechargeFlowState,
          isGuest: isGuest || !cur,
          memberRegisteredPhone: memberProfile?.phone,
          userMessage: content || '',
          media: {
            mediaUrl,
            mediaType,
            imageHash,
          },
        });

    let aiReplyText = '';
    let aiReplyTexts: string[] = [];
    let aiTopicKey = 'general';
    let aiSuggestedAction: 'forgot_password' | 'escalate_agent' | 'confirm_agent_handoff' | 'app_telegram_cta' | null = null;
    let aiNavTarget: SupportNavTarget | null = null;
    let aiUnanswered = 0;
    const plannedAiTs = Math.max(Date.now(), msgTs + 2);
    const plannedAiMsgId = `msg_${plannedAiTs}_ai`;
    const plannedAiIso = new Date(plannedAiTs).toISOString();
    let serverSavedAiMsgId: string | null = null;

    if (rechargeFlowOut.handled) {
      if (!rechargeFlowOut.readyToVerify) {
        await setDoc(
          ticketRef,
          {
            recharge_flow: rechargeFlowOut.nextState,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ).catch(() => {});

        aiReplyText = withSupportFooter(rechargeFlowOut.replyBn || '');
        aiTopicKey = rechargeFlowOut.topicKey || 'recharge_flow';
      } else {
        const nextState = rechargeFlowOut.nextState;
        const senderNum = nextState.sender_number || '';
        const trxId = nextState.trx_id || '';
        let queuedForAdmin = false;
        let requestedAmount = 0;
        let failureReason = '';

        if (!cur) {
          failureReason = 'লগইন সেশন পাওয়া যায়নি। অনুগ্রহ করে লগইন করুন।';
        } else {
          try {
            const topSnap = await getDocs(
              query(collection(db, 'topup_requests'), where('uid', '==', cur.uid), limit(50))
            );
            const matchingTopupDoc = topSnap.docs.find(
              (d) => String(d.data().trx_id || '').trim().toLowerCase() === trxId.toLowerCase()
            );
            if (!matchingTopupDoc) {
              failureReason =
                'আপনার অ্যাকাউন্টে এই ট্রানজ্যাকশন আইডি (TrxID)-এর কোনো রিচার্জ অনুরোধ পাওয়া যায়নি। রিচার্জ পেজে সঠিক TrxID ও স্ক্রিনশট জমা দিয়ে তারপর যাচাই করুন।';
            } else if (matchingTopupDoc.data().status === 'approved') {
              failureReason = 'এই রিচার্জ অনুরোধটি ইতিমধ্যে অনুমোদিত হয়েছে এবং ব্যালেন্সে টাকা যোগ করা হয়েছে।';
            } else if (matchingTopupDoc.data().status === 'rejected') {
              failureReason = 'এই রিচার্জ অনুরোধটি অ্যাডমিন কর্তৃক বাতিল করা হয়েছে।';
            } else {
              requestedAmount = Number(matchingTopupDoc.data().amount || 0);
              if (senderNum) {
                await updateDoc(matchingTopupDoc.ref, {
                  sender_number: senderNum,
                  updatedAt: serverTimestamp(),
                }).catch(() => {});
              }
              queuedForAdmin = true;
            }
          } catch {
            failureReason = 'তথ্য সংরক্ষণ করা যায়নি। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।';
          }
        }

        await setDoc(
          ticketRef,
          {
            recharge_flow: { stage: 'idle', updated_at: new Date().toISOString() },
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ).catch(() => {});

        if (queuedForAdmin) {
          aiReplyText = withSupportFooter(
            `ধন্যবাদ! আপনার প্রেরকের নাম্বার, TrxID (${trxId}) এবং প্রমাণ অ্যাডমিন প্যানেলে পাঠানো হয়েছে। রিচার্জ অনুমোদন শুধুমাত্র অ্যাডমিন করবেন—অনুমোদন হলেই ৳${requestedAmount} ব্যালেন্সে যোগ হবে।`
          );
          aiTopicKey = 'recharge_queued_for_admin';
        } else {
          aiReplyText = withSupportFooter(failureReason);
          aiTopicKey = 'recharge_verification_failed';
        }
      }
    } else {
      const { activeOrdersCount, claimableOrdersCount, ownRechargesCount, ownRechargesTotal } = memberStats;

      const trimmedContent = String(content || '').trim();
      const lastAiPrior = [...priorMsgs].reverse().find((m) => m.sender_type === 'ai');
      const isAwaitingImageDescription = Boolean(
        !isImageMessage &&
          trimmedContent &&
          !['হ্যাঁ', 'না'].includes(trimmedContent) &&
          (lastAiPrior?.content?.includes(IMAGE_ACK_2_BN) || lastAiPrior?.content?.includes(IMAGE_ACK_1_BN))
      );
      const pendingImageMsg = isAwaitingImageDescription
        ? [...priorMsgs].reverse().find((m) => (m.sender_type === 'member' || m.sender_type === 'user') && m.media_type === 'image' && m.media_url)
        : null;
      const followUpMediaUrl =
        isAwaitingImageDescription && (body?.pendingImageUrl || pendingImageMsg?.media_url || ticketDocData.pending_image_url)
          ? String(body?.pendingImageUrl || pendingImageMsg?.media_url || ticketDocData.pending_image_url)
          : '';

      if (!isGuest && (isImageMessage || followUpMediaUrl)) {
        const targetMediaUrl = isImageMessage ? String(mediaUrl || '') : followUpMediaUrl;
        let resolvedImageDataUrl =
          typeof mediaDataUrl === 'string' && mediaDataUrl.startsWith('data:image/')
            ? mediaDataUrl
            : '';
        if (!resolvedImageDataUrl && targetMediaUrl) {
          const resolvedUrl = await resolveMediaUrl(targetMediaUrl).catch(() => '');
          if (resolvedUrl.startsWith('data:image/')) {
            resolvedImageDataUrl = resolvedUrl;
          } else if (resolvedUrl) {
            try {
              const imgResp = await fetch(resolvedUrl);
              if (imgResp.ok) {
                const blob = await imgResp.blob();
                resolvedImageDataUrl = await new Promise<string>((resolve) => {
                  const reader = new FileReader();
                  reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
                  reader.onerror = () => resolve('');
                  reader.readAsDataURL(blob);
                });
              }
            } catch {
              // handled below
            }
          }
        }

        if (followUpMediaUrl) {
          await setDoc(
            ticketRef,
            {
              pending_image_url: null,
              updatedAt: serverTimestamp(),
            },
            { merge: true }
          ).catch(() => {});
        }

        if (!resolvedImageDataUrl.startsWith('data:image/')) {
          aiReplyText = withSupportFooter(
            'ছবিটি এই মুহূর্তে লোড করা যায়নি। অনুগ্রহ করে পরিষ্কার একটি ছবি আবার পাঠান অথবা আপনার সমস্যাটি লিখে জানান।'
          );
          aiTopicKey = 'vision_image_missing';
          aiSuggestedAction = null;
          aiUnanswered = 1;
        } else {
          try {
            const firebaseIdToken = cur ? await cur.getIdToken().catch(() => null) : null;
            const visionRes = await callServerSupportVision({
              imageDataUrl: resolvedImageDataUrl,
              userMessage: trimmedContent,
              isGuest,
              firebaseIdToken,
              memberPhone: isGuest ? null : memberProfile?.phone || null,
              memberName: isGuest ? 'লগইন-পূর্ব গ্রাহক' : memberProfile?.name || senderName,
              memberCode: isGuest ? 'GUEST' : memberProfile?.member_code || '',
              walletBalance: isGuest ? 0 : memberProfile?.wallet_balance ?? 0,
              pendingAmount: isGuest ? 0 : memberProfile?.pending_amount ?? 0,
              receivedAmount: isGuest ? 0 : memberProfile?.received_amount ?? 0,
              activeOrdersCount,
              claimableOrdersCount,
              ownRechargesCount,
              ownRechargesTotal,
              persistTicketId: ticketId,
              persistMsgId: plannedAiMsgId,
              conversationHistory: priorMsgs.slice(-6).map((m) => ({
                sender_type: m.sender_type,
                sender_name: m.sender_name,
                content: m.content,
              })),
            });
            if (visionRes.persistedMsgId) {
              serverSavedAiMsgId = visionRes.persistedMsgId;
            }
            aiReplyText = withSupportFooter(visionRes.replyBn);
            aiTopicKey = visionRes.topicKey || 'image_analyzed';
            aiSuggestedAction =
              visionRes.suggestedAction === 'forgot_password' ||
              visionRes.suggestedAction === 'escalate_agent' ||
              visionRes.suggestedAction === 'confirm_agent_handoff' ||
              visionRes.suggestedAction === 'app_telegram_cta'
                ? visionRes.suggestedAction
                : null;
            aiNavTarget = (visionRes.navTarget as SupportNavTarget | null) || null;
            aiUnanswered =
              !visionRes.canAnswer ||
              visionRes.topicKey === 'vision_failed' ||
              visionRes.topicKey === 'vision_error' ||
              visionRes.topicKey === 'vision_needs_agent'
                ? 1
                : 0;
            onAiDelta?.(aiReplyText);
          } catch (visErr: any) {
            const rawErr =
              typeof visErr?.message === 'string' && visErr.message.trim()
                ? visErr.message.trim()
                : 'ছবিটি এই মুহূর্তে বিশ্লেষণ করা যায়নি। অনুগ্রহ করে ছবির বদলে চ্যাটে টাকার পরিমাণ, লেনদেনের TrxID এবং সমস্যাটি লিখে দিন (কখনোই PIN বা OTP লিখবেন না)।';
            aiReplyText = withSupportFooter(rawErr.replace(AGENT_HANDOFF_QUESTION_BN, '').trim());
            aiTopicKey = 'vision_error';
            aiSuggestedAction = 'confirm_agent_handoff';
            aiUnanswered = 1;
            onAiDelta?.(aiReplyText);
          }
        }
      } else {
        const liveProductsSummary = formatProductsSummaryForAi(sortedProdsForAi);
        const activeProdsForAi = sortedProdsForAi.filter((p) => normalizeProductActiveFlag(p) === 1);
        const statsPoolForAi = activeProdsForAi.length > 0 ? activeProdsForAi : sortedProdsForAi;
        const prodPricesForAi = statsPoolForAi
          .map((p) => Number(p.price || 0))
          .filter((n) => Number.isFinite(n) && n > 0);
        const activeProductsCount = statsPoolForAi.length;
        const minProductPrice = prodPricesForAi.length > 0 ? Math.min(...prodPricesForAi) : undefined;
        const maxProductPrice = prodPricesForAi.length > 0 ? Math.max(...prodPricesForAi) : undefined;
        const liveLinksForAi = resolveSupportLinks(liveSettingsForAi);
        const liveAdminInfo = buildLiveAdminInfoFromSettings(liveSettingsForAi, globalNoticesForAi);
        const aiRes = await generateClientSupportReply({
          isGuest,
          verifiedMemberId: isGuest ? null : cur ? 1 : null,
          verifiedMemberPhone: isGuest ? null : memberProfile?.phone || null,
          memberName: isGuest ? 'লগইন-পূর্ব গ্রাহক' : memberProfile?.name || senderName,
          memberCode: isGuest ? 'GUEST' : memberProfile?.member_code || '',
          walletBalance: isGuest ? 0 : memberProfile?.wallet_balance ?? 0,
          pendingAmount: isGuest ? 0 : memberProfile?.pending_amount ?? 0,
          receivedAmount: isGuest ? 0 : memberProfile?.received_amount ?? 0,
          activeOrdersCount,
          claimableOrdersCount,
          ownRechargesCount,
          ownRechargesTotal,
          ownTopupsPendingCount: memberStats.ownTopupsPendingCount,
          ownTopupsRejectedCount: memberStats.ownTopupsRejectedCount,
          ownTopupsLatestSummary: memberStats.ownTopupsLatestSummary,
          ownWithdrawsCount: memberStats.ownWithdrawsCount,
          ownWithdrawsPendingCount: memberStats.ownWithdrawsPendingCount,
          ownWithdrawsApprovedTotal: memberStats.ownWithdrawsApprovedTotal,
          ownWithdrawsLatestSummary: memberStats.ownWithdrawsLatestSummary,
          ownRecentOrdersSummary: memberStats.ownRecentOrdersSummary,
          teamCountB: memberStats.teamCountB,
          teamCountC: memberStats.teamCountC,
          teamCountD: memberStats.teamCountD,
          teamTotalCount: memberStats.teamTotalCount,
          productsSummary: liveProductsSummary,
          activeProductsCount,
          minProductPrice,
          maxProductPrice,
          referralBonusAmount: String(liveSettingsForAi.referral_bonus_amount ?? '').trim(),
          productBonusAmount: String(liveSettingsForAi.product_bonus_amount ?? '').trim(),
          loginBonusAmount: String(liveSettingsForAi.login_bonus_amount ?? '').trim(),
          withdrawFeePercent: String(liveSettingsForAi.withdraw_fee_percent ?? '').trim(),
          withdrawTimeLabel: String(liveSettingsForAi.withdraw_time_label ?? '').trim(),
          minWithdrawAmount: String(liveSettingsForAi.min_withdraw ?? '').trim(),
          maxWithdrawAmount: String(liveSettingsForAi.max_withdraw ?? '').trim(),
          minTopupAmount: String(liveSettingsForAi.min_topup ?? '').trim(),
          targetDays: String(liveSettingsForAi.target_days ?? '').trim(),
          targetRechargeAmount: String(liveSettingsForAi.target_recharge_amount ?? '').trim(),
          targetBonusAmount: String(liveSettingsForAi.target_bonus_amount ?? '').trim(),
          appAnnouncement: liveAdminInfo.appAnnouncement || '',
          appDownloadLink: liveLinksForAi.appDownloadUrl,
          telegramEnabled: Boolean(liveAdminInfo.telegramEnabled),
          telegramGroupLink: liveLinksForAi.telegramUrl,
          liveAdminInfo,
          unansweredRepeatCount: Number(ticketDocData.unanswered_repeat_count || 0),
          conversationHistory: priorMsgs.slice(-10).map((m) => ({
            sender_type: m.sender_type,
            sender_name: m.sender_name,
            content: m.content,
          })),
          userMessage: content || '',
          aiReferralShareEnabled: false,
          activeAdminReferralCode: null,
          verifiedGuestPhone: null,
          checkRealAccountExistsByPhone:
            !isGuest && cur
              ? async (phone: string) => {
                  const clean = normalizeBdPhoneClient(phone);
                  if (!clean) return false;
                  const ownCleanPhone = normalizeBdPhoneClient(memberProfile?.phone || '');
                  if (ownCleanPhone && ownCleanPhone === clean) {
                    return true;
                  }
                  try {
                    const bases = await resolveExpressSyncBaseUrls();
                    for (const base of bases) {
                      const resp = await fetch(
                        `${base}/api/auth/check-phone/${encodeURIComponent(clean)}`
                      ).catch(() => null);
                      if (resp?.ok) {
                        const data = await resp.json().catch(() => null);
                        return Boolean(data?.exists);
                      }
                    }
                    return false;
                  } catch {
                    return false;
                  }
                }
              : undefined,
          // AI never issues or exposes OTPs inside chat
          onIssueOtp: undefined,
        });
        aiReplyText = withSupportFooter(aiRes.replyBn);
        aiTopicKey = aiRes.topicKey;
        aiSuggestedAction = aiRes.suggestedAction || null;
        aiNavTarget = (aiRes.navTarget as SupportNavTarget | null) || null;
        aiUnanswered = !aiRes.canAnswer ? 1 : 0;

        const deterministicTopicKeys = new Set([
          'admin_confidential',
          'restricted_topic_refusal',
          'other_member_denied',
          'guest_restricted',
          'member_phone_existence_check',
          'forgot_password',
          'otp_verify_mismatch',
          'otp_verify_needed',
          'otp_purpose_needed',
          'otp_blocked_rate_limit',
          'otp_issued',
          're_explained_simple',
          'decline_handoff',
          'referral_agent_only',
          'agent_handoff',
          'confirm_handoff_repeat',
          'member_proof_mismatch',
          'member_proof_required',
          'member_data_verified',
          'greeting_salam',
          'greeting_hello',
          'greeting_day',
          'greeting_thanks',
          'greeting_goodbye',
          'issue_resolved',
          'greeting_ack',
          'identity_ai',
          'adda_alhamdulillah_fine',
          'adda_what_doing',
          'adda_eaten',
          'greeting_how_are_you',
          'new_user_guide',
          'app_launch_longevity_download',
          'telegram_closed',
          'telegram_link',
          'products_info',
          'product_count_info',
          'min_topup_info',
          'announcement_info',
          'maintenance_info',
          'feature_status_info',
          'apk_site_info',
          'referral_rules_info',
          'payment_number_live_redirect',
          'products_how_to_buy',
          'daily_profit_info',
          'withdraw_info',
          'cycle_info',
          'target_bonus_info',
          'recharge_info',
        ]);
        if (!deterministicTopicKeys.has(String(aiRes.topicKey || ''))) {
          try {
            const liveAi = isGuest
              ? await callServerGuestSupportChatStream(
                  {
                    content: String(content || '').trim(),
                    clientId: typeof clientId === 'string' ? clientId : undefined,
                    guestSessionId: guestId,
                  },
                  onAiDelta
                    ? (partial) => {
                        onAiDelta(partial);
                      }
                    : undefined
                )
              : await (async () => {
                  const firebaseIdToken = prefetchedIdToken;
                  const liveAiPayload = {
                    userMessage: content || '',
                    isGuest: false,
                    firebaseIdToken,
                    memberPhone: memberProfile?.phone || null,
                    memberName: memberProfile?.name || senderName,
                    memberCode: memberProfile?.member_code || '',
                    walletBalance: memberProfile?.wallet_balance ?? 0,
                    pendingAmount: memberProfile?.pending_amount ?? 0,
                    receivedAmount: memberProfile?.received_amount ?? 0,
                    activeOrdersCount,
                    claimableOrdersCount,
                    ownRechargesCount,
                    ownRechargesTotal,
                    productsSummary: liveProductsSummary,
                    activeProductsCount,
                    minProductPrice,
                    maxProductPrice,
                    referralBonusAmount: String(liveSettingsForAi.referral_bonus_amount ?? '').trim(),
                    productBonusAmount: String(liveSettingsForAi.product_bonus_amount ?? '').trim(),
                    loginBonusAmount: String(liveSettingsForAi.login_bonus_amount ?? '').trim(),
                    withdrawFeePercent: String(liveSettingsForAi.withdraw_fee_percent ?? '').trim(),
                    withdrawTimeLabel: String(liveSettingsForAi.withdraw_time_label ?? '').trim(),
                    minWithdrawAmount: String(liveSettingsForAi.min_withdraw ?? '').trim(),
                    maxWithdrawAmount: String(liveSettingsForAi.max_withdraw ?? '').trim(),
                    minTopupAmount: String(liveSettingsForAi.min_topup ?? '').trim(),
                    targetDays: String(liveSettingsForAi.target_days ?? '').trim(),
                    targetRechargeAmount: String(liveSettingsForAi.target_recharge_amount ?? '').trim(),
                    targetBonusAmount: String(liveSettingsForAi.target_bonus_amount ?? '').trim(),
                    appAnnouncement: liveAdminInfo.appAnnouncement || '',
                    appDownloadLink: liveLinksForAi.appDownloadUrl,
                    telegramEnabled: Boolean(liveAdminInfo.telegramEnabled),
                    telegramGroupLink: liveLinksForAi.telegramUrl,
                    liveAdminInfo,
                    persistTicketId: ticketId,
                    persistMsgId: plannedAiMsgId,
                    createdAtIso: plannedAiIso,
                    conversationHistory: priorMsgs.slice(-10).map((m) => ({
                      sender_type: m.sender_type,
                      sender_name: m.sender_name,
                      content: m.content,
                    })),
                  };
                  return onAiDelta
                    ? callServerSupportAiChatStream(liveAiPayload, (partial) => {
                        onAiDelta(partial);
                      })
                    : callServerSupportAiChat(liveAiPayload);
                })();
            if (liveAi && 'persistedMsgId' in liveAi && typeof liveAi.persistedMsgId === 'string' && liveAi.persistedMsgId) {
              serverSavedAiMsgId = liveAi.persistedMsgId;
            }
            const shouldPreserveHandoffPrompt =
              aiRes.suggestedAction === 'confirm_agent_handoff' &&
              aiRes.replyBn.includes(AGENT_HANDOFF_QUESTION_BN);
            const liveTextClean = liveAi.replyBn.trim();
            aiReplyText = withSupportFooter(
              shouldPreserveHandoffPrompt && !liveTextClean.includes(AGENT_HANDOFF_QUESTION_BN)
                ? `${liveTextClean}\n\n${AGENT_HANDOFF_QUESTION_BN}`
                : liveTextClean
            );
            aiTopicKey = liveAi.topicKey || 'ai_contextual';
            aiSuggestedAction = shouldPreserveHandoffPrompt
              ? 'confirm_agent_handoff'
              : liveAi.suggestedAction === 'forgot_password' ||
                liveAi.suggestedAction === 'escalate_agent' ||
                liveAi.suggestedAction === 'confirm_agent_handoff' ||
                liveAi.suggestedAction === 'app_telegram_cta'
              ? liveAi.suggestedAction
              : null;
            aiNavTarget = (liveAi.navTarget as SupportNavTarget | null) || aiNavTarget || null;
            aiUnanswered =
              !liveAi.canAnswer || liveAi.topicKey === 'ai_timeout_fallback' ? 1 : 0;
            if (aiReplyText) onAiDelta?.(aiReplyText);
          } catch (err: any) {
            const errStatus = Number(err?.status || 0);
            const errName = typeof err?.name === 'string' ? err.name : 'Error';
            const errMsg =
              typeof err?.message === 'string' ? err.message.slice(0, 160) : 'unknown_error';
            console.warn(
              isGuest
                ? '[support-ai] guest stream fallback'
                : '[support-ai] member server AI fallback',
              {
                endpoint: isGuest ? '/api/support/guest/message/stream' : '/api/support/ai-chat',
                status: errStatus || undefined,
                name: errName,
                message: errMsg,
              }
            );
            // Keep server-side 429 / 400 validation errors visible for guests
            if (isGuest && (errStatus === 429 || errStatus === 400)) {
              throw err;
            }
            // Keep deterministic local fallback if server AI endpoint is unreachable (e.g. offline/static hosting)
            if (aiReplyText) onAiDelta?.(aiReplyText);
          }
        } else if (aiReplyText) {
          // Deterministic reply: push to UI immediately before Firestore writes finish!
          onAiDelta?.(aiReplyText);
        }
      }
    }

    const textsToSave = aiReplyTexts.length > 0 ? aiReplyTexts : [aiReplyText];
    // Push non-streamed replies (e.g. recharge flow multi-bubble) immediately without re-emitting text-branch replies
    if (onAiDelta && textsToSave.length > 1 && textsToSave[textsToSave.length - 1]) {
      onAiDelta(textsToSave[textsToSave.length - 1]);
    }
    const createdAiMsgs: SupportMessage[] = [];
    for (let i = 0; i < textsToSave.length; i++) {
      const aiTs = i === 0 ? plannedAiTs : Math.max(Date.now(), plannedAiTs + i * 5);
      const aiMsgId = i === 0 ? plannedAiMsgId : `msg_${aiTs}_ai_${i}`;
      const aiIso = i === 0 ? plannedAiIso : new Date(aiTs).toISOString();
      const actionForBubble = i === textsToSave.length - 1 ? aiSuggestedAction : null;
      const navForBubble = i === textsToSave.length - 1 ? aiNavTarget : null;
      const aiMsgObj: SupportMessage = {
        id: aiTs,
        doc_id: aiMsgId,
        ticket_id: 1,
        sender_type: 'ai',
        sender_name: 'FRUVELLA AI সহায়ক',
        content: textsToSave[i],
        is_unanswered_by_ai: aiUnanswered,
        ...(actionForBubble ? { action_type: actionForBubble } : {}),
        ...(navForBubble ? { nav_target: navForBubble } : {}),
        is_archived: 0,
        is_hidden: 0,
        created_at: aiIso,
      };
      // Ensure ALL AI replies (deterministic, recharge-flow, fallback, guest, or server AI if unconfirmed)
      // are durably saved in Firestore (via Express server OR client Firestore fallback if server lacks Admin SDK creds).
      if (!(i === 0 && serverSavedAiMsgId === aiMsgId) && textsToSave[i].trim()) {
        pendingWrites.push(
          persistAiReplyWithFallback({
            ticketId,
            msgId: aiMsgId,
            content: textsToSave[i],
            topicKey: aiTopicKey,
            actionType: actionForBubble,
            navTarget: navForBubble,
            unanswered: aiUnanswered,
            createdAtIso: aiIso,
            isGuest,
            guestSessionId: guestId,
            guestToken,
            firebaseIdToken: prefetchedIdToken,
            idNum: aiTs,
          }).catch(() => false)
        );
      }
      createdAiMsgs.push(aiMsgObj);
    }

    // Persist handoff confirmation stage so closing & reopening the app keeps the exact flow step
    if (aiSuggestedAction === 'confirm_agent_handoff') {
      const handoffStagePatch = {
        agent_handoff_stage: 'awaiting_confirm_connect',
        agent_handoff_details: '',
        updated_at: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      };
      ticketDocData = { ...ticketDocData, agent_handoff_stage: 'awaiting_confirm_connect', agent_handoff_details: '' };
      _supportTicketCache.set(ticketId, { ts: Date.now(), exists: true, data: ticketDocData });
      pendingWrites.push(setDoc(ticketRef, handoffStagePatch, { merge: true }).catch(() => {}));
    }

    // Wait for all queued Firestore writes (ticket, userMsg, aiMsg) in parallel and verify userMsg write
    const userMsgPersisted = await logAndVerifySupportWrites(ticketId, pendingWrites, {
      ref: userMsgRef,
      payload: userMsgWritePayload,
    });

    const lastAiMsg = createdAiMsgs[createdAiMsgs.length - 1];
    const fullMessages = [...priorMsgs, userMsg, ...createdAiMsgs].slice(isGuest ? -40 : -150);
    if (userMsgPersisted) {
      _supportMessagesCache.set(ticketId, { ts: Date.now(), data: fullMessages });
    }

    return {
      ok: true,
      ...(userMsgPersisted ? {} : { persisted: false }),
      ticket: ticketDocData,
      messages: fullMessages,
      userMessage: userMsgPersisted ? userMsg : { ...userMsg, delivery_status: 'queued' as const },
      replyMessage: lastAiMsg,
      replyMessages: createdAiMsgs,
      aiResult: {
        replyBn: aiReplyText,
        canAnswer: aiUnanswered === 0,
        needsAgent: aiSuggestedAction === 'escalate_agent' || aiSuggestedAction === 'confirm_agent_handoff',
        topicKey: aiTopicKey,
        navTarget: aiNavTarget,
      },
      ...(isGuest && guestId ? { guestSessionId: guestId } : {}),
      hiddenDocIds: loadedHiddenDocIds,
    };
  }

  // Request Live Agent (Member or Guest)
  if ((cleanPath === '/api/support/request-agent' || cleanPath === '/api/support/guest/request-agent') && method === 'POST') {
    const isGuest = cleanPath.includes('/guest');
    const cur = auth.currentUser;
    if (!isGuest && !cur) {
      throw Object.assign(new Error('লগইন প্রয়োজন।'), { status: 401 });
    }
    const guestObj = isGuest ? resolveGuestSupportSessionAndToken() : null;
    const guestId = guestObj?.guestId || null;
    const ticketId = isGuest ? `tkt_guest_${guestObj!.guestId}_${guestObj!.guestToken}` : `tkt_mem_${cur!.uid}`;
    const ticketRef = doc(db, 'support_tickets', ticketId);
    const nowIso = new Date().toISOString();
    const customSummary = body?.problemSummary ? String(body.problemSummary).trim().slice(0, 140) : null;
    const existingSnap = await getDoc(ticketRef).catch(() => null);
    const existingData = existingSnap?.exists() ? existingSnap.data() || {} : {};
    const existingDetails = String(existingData.agent_handoff_details || customSummary || '').trim();
    const structuredSummary = existingDetails ? buildStructuredTransferSummaryBn(existingDetails) : '';

    await setDoc(
      ticketRef,
      {
        ticket_number: `SUP-${(guestId || ticketId).slice(-8).toUpperCase()}`,
        uid: isGuest ? null : cur!.uid,
        guest_session_id: isGuest ? String(guestId) : null,
        ...(isGuest && guestObj?.guestToken ? { guest_token: guestObj.guestToken } : {}),
        ...(customSummary ? { problem_summary: customSummary } : {}),
        ...(structuredSummary ? { ai_transfer_summary: structuredSummary } : {}),
        status: 'agent_requested',
        ai_paused: 1,
        agent_replied: 0,
        agent_handoff_stage: 'transferred',
        agent_requested_at: nowIso,
        wait_notice_sent: 0,
        unread_for_agent: increment(1),
        updated_at: nowIso,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    const sysTs = Date.now();
    const sysId = `msg_${sysTs}_ai`;
    const reqAgentToken = cur ? await cur.getIdToken().catch(() => null) : null;
    await persistSystemMessageWithFallback({
      ticketId,
      msgId: sysId,
      kind: 'handoff_done',
      fallbackContent: withSupportFooter(AGENT_HANDOFF_DONE_BN),
      fallbackSenderType: 'ai',
      isGuest,
      guestSessionId: guestId,
      guestToken: guestObj?.guestToken || null,
      firebaseIdToken: reqAgentToken,
      createdAtIso: nowIso,
    }).catch(() => false);

    const tSnap = await getDoc(ticketRef);
    const msgRes = await loadSortedSupportMessages(ticketId, false, true);
    const messages = msgRes.messages;
    return {
      ok: true,
      ticket: tSnap.data(),
      messages,
      hiddenDocIds: msgRes.hiddenDocIds,
      ...(isGuest && guestId ? { guestSessionId: guestId } : {}),
    };
  }

  // Auto-reply once if no agent replies within 30 seconds after transfer
  if ((cleanPath === '/api/support/agent-busy' || cleanPath === '/api/support/guest/agent-busy') && method === 'POST') {
    const isGuest = cleanPath.includes('/guest');
    const cur = auth.currentUser;
    if (!isGuest && !cur) {
      throw Object.assign(new Error('লগইন প্রয়োজন।'), { status: 401 });
    }
    const guestObj = isGuest ? resolveGuestSupportSessionAndToken() : null;
    const guestId = guestObj?.guestId || null;
    const ticketId = isGuest ? `tkt_guest_${guestObj!.guestId}_${guestObj!.guestToken}` : `tkt_mem_${cur!.uid}`;
    const ticketRef = doc(db, 'support_tickets', ticketId);
    const tSnap = await getDoc(ticketRef);
    if (!tSnap.exists()) return { ok: true, skipped: true };
    const tData = tSnap.data() || {};
    if (
      tData.status !== 'agent_requested' ||
      Number(tData.agent_replied || 0) === 1 ||
      Number(tData.wait_notice_sent || 0) === 1
    ) {
      return { ok: true, skipped: true };
    }
    const reqAtMs = tData.agent_requested_at ? Date.parse(String(tData.agent_requested_at)) : NaN;
    if (!Number.isFinite(reqAtMs) || Date.now() - reqAtMs < AGENT_WAIT_MS - 1000) {
      return { ok: true, skipped: true };
    }
    const existingMsgs = (await loadSortedSupportMessages(ticketId, false).catch(() => ({ messages: [], ok: false }))).messages;
    const hasAgentAfterReq = existingMsgs.some(
      (m) => m.sender_type === 'agent' && Date.parse(String(m.created_at || '')) >= reqAtMs
    );
    if (hasAgentAfterReq) {
      return { ok: true, skipped: true };
    }
    const nowIso = new Date().toISOString();
    const busyTs = Date.now();
    const busyId = `msg_${busyTs}_ai_busy`;
    await setDoc(
      ticketRef,
      {
        wait_notice_sent: 1,
        updated_at: nowIso,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    const busyToken = cur ? await cur.getIdToken().catch(() => null) : null;
    await persistSystemMessageWithFallback({
      ticketId,
      msgId: busyId,
      kind: 'agent_busy',
      fallbackContent: withSupportFooter(AGENT_BUSY_AUTO_REPLY_BN),
      fallbackSenderType: 'ai',
      isGuest,
      guestSessionId: guestId,
      guestToken: guestObj?.guestToken || null,
      firebaseIdToken: busyToken,
      createdAtIso: nowIso,
    }).catch(() => false);
    const updatedSnap = await getDoc(ticketRef);
    const busyMsgRes = await loadSortedSupportMessages(ticketId, false, true);
    return {
      ok: true,
      ticket: updatedSnap.data(),
      messages: busyMsgRes.messages,
      hiddenDocIds: busyMsgRes.hiddenDocIds,
      ...(isGuest && guestId ? { guestSessionId: guestId } : {}),
    };
  }

  // Confirm Resolution (Member or Guest)
  if ((cleanPath === '/api/support/confirm-resolution' || cleanPath === '/api/support/guest/confirm-resolution') && method === 'POST') {
    const isGuest = cleanPath.includes('/guest');
    const cur = auth.currentUser;
    if (!isGuest && !cur) {
      throw Object.assign(new Error('লগইন প্রয়োজন।'), { status: 401 });
    }
    const guestObj = isGuest ? resolveGuestSupportSessionAndToken() : null;
    const guestId = guestObj?.guestId || null;
    const ticketId = isGuest ? `tkt_guest_${guestObj!.guestId}_${guestObj!.guestToken}` : `tkt_mem_${cur!.uid}`;
    const ticketRef = doc(db, 'support_tickets', ticketId);
    const nowIso = new Date().toISOString();

    await setDoc(
      ticketRef,
      {
        status: 'resolved',
        ai_paused: 0,
        unanswered_repeat_count: 0,
        resolution_confirmed_at: nowIso,
        updated_at: nowIso,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );

    const nowTs = Date.now();
    const sysId = `msg_${nowTs}_sys`;
    const resToken = cur ? await cur.getIdToken().catch(() => null) : null;
    await persistSystemMessageWithFallback({
      ticketId,
      msgId: sysId,
      kind: 'resolved_system',
      fallbackContent: 'সমস্যা সমাধান নিশ্চিত করা হয়েছে। এখন থেকে FRUVELLA AI সহায়ক পুনরায় স্বাভাবিকভাবে উত্তর দেবে।',
      fallbackSenderType: 'system',
      isGuest,
      guestSessionId: guestId,
      guestToken: guestObj?.guestToken || null,
      firebaseIdToken: resToken,
      createdAtIso: nowIso,
    }).catch(() => false);

    const promoTs = nowTs + 10;
    const promoId = `msg_${promoTs}_ai_promo`;
    const resLinks = resolveSupportLinks(await loadMergedAppSettings().catch(() => null));
    const resPromoText = buildAppTelegramPromoBn(resLinks.appDownloadUrl, resLinks.telegramUrl) || '';
    await persistSystemMessageWithFallback({
      ticketId,
      msgId: promoId,
      kind: 'promo',
      fallbackContent: resPromoText,
      fallbackSenderType: 'ai',
      fallbackActionType: 'app_telegram_cta',
      isGuest,
      guestSessionId: guestId,
      guestToken: guestObj?.guestToken || null,
      firebaseIdToken: resToken,
      createdAtIso: new Date(promoTs).toISOString(),
    }).catch(() => false);

    const tSnap = await getDoc(ticketRef);
    const resMsgRes = await loadSortedSupportMessages(ticketId, false, true);
    return {
      ok: true,
      ticket: tSnap.data(),
      messages: resMsgRes.messages,
      hiddenDocIds: resMsgRes.hiddenDocIds,
      ...(isGuest && guestId ? { guestSessionId: guestId } : {}),
    };
  }

  // Idle promo (Member or Guest): send App Download + Telegram CTA when member stops replying for a while
  if ((cleanPath === '/api/support/idle-promo' || cleanPath === '/api/support/guest/idle-promo') && method === 'POST') {
    const isGuest = cleanPath.includes('/guest');
    const cur = auth.currentUser;
    if (!isGuest && !cur) {
      throw Object.assign(new Error('লগইন প্রয়োজন।'), { status: 401 });
    }
    const guestObj = isGuest ? resolveGuestSupportSessionAndToken() : null;
    const guestId = guestObj?.guestId || null;
    const ticketId = isGuest ? `tkt_guest_${guestObj!.guestId}_${guestObj!.guestToken}` : `tkt_mem_${cur!.uid}`;
    const ticketRef = doc(db, 'support_tickets', ticketId);
    const tSnap = await getDoc(ticketRef);
    if (!tSnap.exists()) return { ok: true, skipped: true };
    const tData = tSnap.data() || {};
    if (Number(tData.ai_paused || 0) === 1 || tData.status === 'agent_requested') {
      return { ok: true, skipped: true };
    }
    const existingMsgs = (await loadSortedSupportMessages(ticketId, false).catch(() => ({ messages: [], ok: false }))).messages;
    const hasMemberMsg = existingMsgs.some((m) => m.sender_type === 'member' || m.sender_type === 'user');
    const lastNonSys = [...existingMsgs].reverse().find((m) => m.sender_type !== 'system');
    if (
      !hasMemberMsg ||
      !lastNonSys ||
      lastNonSys.sender_type !== 'ai' ||
      lastNonSys.action_type === 'app_telegram_cta' ||
      String(lastNonSys.content || '').includes(APP_TELEGRAM_PROMO_BN)
    ) {
      return { ok: true, skipped: true };
    }

    const promoTs = Date.now();
    const promoIso = new Date(promoTs).toISOString();
    const promoId = `msg_${promoTs}_ai_idle_promo`;
    const promoLinks = resolveSupportLinks(await loadMergedAppSettings().catch(() => null));
    const promoText = buildAppTelegramPromoBn(promoLinks.appDownloadUrl, promoLinks.telegramUrl);
    if (!promoText) {
      return { ok: true, skipped: true };
    }
    const idlePromoToken = cur ? await cur.getIdToken().catch(() => null) : null;
    await persistSystemMessageWithFallback({
      ticketId,
      msgId: promoId,
      kind: 'promo',
      fallbackContent: promoText,
      fallbackSenderType: 'ai',
      fallbackActionType: 'app_telegram_cta',
      isGuest,
      guestSessionId: guestId,
      guestToken: guestObj?.guestToken || null,
      firebaseIdToken: idlePromoToken,
      createdAtIso: promoIso,
    }).catch(() => false);
    await setDoc(
      ticketRef,
      {
        updated_at: promoIso,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
    const updatedSnap = await getDoc(ticketRef);
    const promoMsgRes = await loadSortedSupportMessages(ticketId, false, true);
    return {
      ok: true,
      ticket: updatedSnap.data(),
      messages: promoMsgRes.messages,
      hiddenDocIds: promoMsgRes.hiddenDocIds,
      ...(isGuest && guestId ? { guestSessionId: guestId } : {}),
    };
  }

  // 22. Admin Routes
  if (cleanPath === '/api/admin/bootstrap-status') {
    const lockSnap = await getDoc(doc(db, 'admin_registry', 'lock_v2'));
    return {
      needsClaim: !lockSnap.exists() || lockSnap.data()?.locked !== true,
      hasAdminPhone: lockSnap.exists(),
    };
  }

  // Admin Claim Passcode (One-Time Primary Registration)
  if (cleanPath === '/api/admin/claim-passcode' && method === 'POST') {
    const phone = body.phone;
    const passcode = body.passcode;
    const recoveryCode = String(body.recoverySecretCode || body.secretRecoveryCode || '').trim();
    const cleanPhone = normalizeBdPhoneClient(phone);
    if (!cleanPhone || !passcode || passcode.length < 6 || recoveryCode.length < 6) {
      throw Object.assign(new Error('সঠিক ১১ সংখ্যার মোবাইল নম্বর, পাসওয়ার্ড এবং গোপন কোড দিন।'), { status: 400 });
    }

    // Check lock in Firestore
    const lockSnap = await getDoc(doc(db, 'admin_registry', 'lock_v2'));
    if (lockSnap.exists() && lockSnap.data()?.locked === true) {
      throw Object.assign(new Error('প্রধান অ্যাডমিন রেজিস্ট্রেশন ইতিমধ্যে সম্পন্ন হয়েছে।'), { status: 403 });
    }

    const adminEmail = toAdminAuthEmail(cleanPhone);
    let adminCred;
    if (auth.currentUser && auth.currentUser.email === adminEmail) {
      adminCred = { user: auth.currentUser };
    } else {
      try {
        adminCred = await withAuthPersistenceRetry(() => createUserWithEmailAndPassword(auth, adminEmail, passcode));
      } catch (err: any) {
        if (err.code === 'auth/email-already-in-use') {
          adminCred = await withAuthPersistenceRetry(() => signInWithEmailAndPassword(auth, adminEmail, passcode));
        } else {
          throw Object.assign(new Error(err.message || 'অ্যাডমিন রেজিস্ট্রেশন ব্যর্থ হয়েছে।'), { status: 400 });
        }
      }
    }

    const adminUid = adminCred.user.uid;
    const token = await adminCred.user.getIdToken();

    // Write lock_v2, primary_v2, and admins/{uid} atomically
    await runTransaction(db, async (tx) => {
      const lSnap = await tx.get(doc(db, 'admin_registry', 'lock_v2'));
      if (lSnap.exists() && lSnap.data()?.locked === true) {
        throw Object.assign(new Error('প্রধান অ্যাডমিন রেজিস্ট্রেশন ইতিমধ্যে সম্পন্ন হয়েছে।'), { status: 403 });
      }
      tx.set(doc(db, 'admins', adminUid), {
        uid: adminUid,
        email: adminEmail,
        createdAt: serverTimestamp(),
      });
      tx.set(doc(db, 'admin_registry', 'primary_v2'), {
        uid: adminUid,
        phone: cleanPhone,
        email: adminEmail,
        role: 'admin',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(doc(db, 'admin_registry', 'lock_v2'), {
        locked: true,
        lockedAt: serverTimestamp(),
      });
    });

    return {
      ok: true,
      token,
      message: 'অভিনন্দন! প্রধান অ্যাডমিন সফলভাবে নিবন্ধিত ও লক হয়েছে।',
    };
  }

  // Admin Login
  if (cleanPath === '/api/admin/login' && method === 'POST') {
    const { phone, passcode } = body;
    const cleanPhone = normalizeBdPhoneClient(phone);
    if (!cleanPhone || !passcode) {
      throw Object.assign(new Error('মোবাইল নম্বর ও পাসওয়ার্ড দিন।'), { status: 400 });
    }

    const adminEmail = toAdminAuthEmail(cleanPhone);
    try {
      const cred = await withAuthPersistenceRetry(() => signInWithEmailAndPassword(auth, adminEmail, passcode));
      const isRegistered = await verifyRegisteredAdminInFirestore(cred.user);
      if (!isRegistered) {
        await signOut(auth).catch(() => {});
        throw Object.assign(new Error('এই অ্যাকাউন্টটি নিবন্ধিত প্রধান অ্যাডমিন নয়।'), { status: 403 });
      }
      const token = await cred.user.getIdToken();
      return { ok: true, token, message: 'অ্যাডমিন লগইন সফল হয়েছে।' };
    } catch (err: any) {
      if (err?.status === 403) throw err;
      throw Object.assign(
        new Error(normalizeFirebaseAuthErrorMessage(err, 'অ্যাডমিন মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।')),
        { status: 401 }
      );
    }
  }

  // Admin Session
  if (cleanPath === '/api/admin/session') {
    const cur = auth.currentUser;
    if (cur && (await verifyRegisteredAdminInFirestore(cur))) {
      return { ok: true, admin: { uid: cur.uid, email: cur.email } };
    }
    throw Object.assign(new Error('অ্যাডমিন সেশন পাওয়া যায়নি।'), { status: 401 });
  }

  // Admin Members Cursor Pagination (50 per page)
  if (cleanPath === '/api/admin/members/page' && method === 'GET') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const pageLimitRaw = Number(queryParams.get('limit') || 50);
    const pageLimit = Number.isFinite(pageLimitRaw) ? Math.min(Math.max(Math.trunc(pageLimitRaw), 1), 100) : 50;
    const cursorId = (queryParams.get('cursor') || '').trim();
    const statusFilter = (queryParams.get('status') || 'all').trim();
    const membersRef = collection(db, 'members');
    const constraints: any[] = [];
    if (statusFilter === 'active' || statusFilter === 'suspended') {
      constraints.push(where('status', '==', statusFilter));
    }
    if (cursorId) {
      const cursorSnap = await getDoc(doc(db, 'members', cursorId)).catch(() => null);
      if (cursorSnap?.exists()) {
        constraints.push(startAfter(cursorSnap));
      }
    }
    constraints.push(limit(pageLimit));
    const mSnap = await getDocs(query(membersRef, ...constraints));
    const pagedMembers = mSnap.docs.map((d, i) =>
      firestoreMemberToUserProfile(d.id, d.data() as Record<string, any>, i + 1)
    );
    const lastDocId = mSnap.docs.length === pageLimit ? mSnap.docs[mSnap.docs.length - 1].id : null;
    return {
      ok: true,
      members: pagedMembers,
      nextMemberCursor: lastDocId,
      hasMoreMembers: mSnap.docs.length === pageLimit,
    };
  }

  // Admin Instant Members Search + Status Filter (no full collection pull)
  if (cleanPath === '/api/admin/members/search' && method === 'GET') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const rawQ = (queryParams.get('q') || '').trim();
    const qLower = rawQ.toLowerCase();
    const statusFilter = (queryParams.get('status') || 'all').trim();
    const limitRaw = Number(queryParams.get('limit') || 50);
    const pageLimit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 100) : 50;

    // 1. O(1) direct index lookups for exact phone or referral code
    const cleanPhone = normalizeBdPhoneClient(rawQ);
    if (cleanPhone) {
      const pSnap = await getDoc(doc(db, 'phone_index', cleanPhone)).catch(() => null);
      const uid = pSnap?.exists() ? String(pSnap.data().uid || '') : '';
      if (uid) {
        const mSnap = await getDoc(doc(db, 'members', uid)).catch(() => null);
        if (mSnap?.exists()) {
          const prof = firestoreMemberToUserProfile(mSnap.id, mSnap.data() as Record<string, any>, 1);
          const matchStatus = statusFilter === 'all' || prof.status === statusFilter;
          return { ok: true, members: matchStatus ? [prof] : [] };
        }
      }
    }

    if (/^[A-Za-z0-9_-]{4,24}$/.test(rawQ)) {
      const refSnap = await getDoc(doc(db, 'member_referral_index', rawQ.toUpperCase())).catch(() => null);
      const uid = refSnap?.exists() ? String(refSnap.data().uid || '') : '';
      if (uid) {
        const mSnap = await getDoc(doc(db, 'members', uid)).catch(() => null);
        if (mSnap?.exists()) {
          const prof = firestoreMemberToUserProfile(mSnap.id, mSnap.data() as Record<string, any>, 1);
          const matchStatus = statusFilter === 'all' || prof.status === statusFilter;
          return { ok: true, members: matchStatus ? [prof] : [] };
        }
      }
    }

    // 2. Bounded query by status (limit 100 for partial name/code filter, or exact pageLimit if no text)
    const fetchCap = rawQ ? 100 : pageLimit;
    const constraints: any[] = [];
    if (statusFilter === 'active' || statusFilter === 'suspended') {
      constraints.push(where('status', '==', statusFilter));
    }
    constraints.push(limit(fetchCap));
    const snap = await getDocs(query(collection(db, 'members'), ...constraints));
    const list = snap.docs
      .map((d, i) => firestoreMemberToUserProfile(d.id, d.data() as Record<string, any>, i + 1))
      .filter((m) => {
        if (!qLower) return true;
        return (
          m.name.toLowerCase().includes(qLower) ||
          m.phone.toLowerCase().includes(qLower) ||
          m.member_code.toLowerCase().includes(qLower) ||
          m.referral_code.toLowerCase().includes(qLower)
        );
      })
      .slice(0, pageLimit);
    return { ok: true, members: list };
  }

  // Admin Overview (Strictly requires Admin Firebase Authentication)
  if (cleanPath === '/api/admin/overview') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন লগইন ছাড়া এই ড্যাশবোর্ড খোলা যাবে না।'), { status: 401 });
    }
    const forceOvRefresh = queryParams.get('fresh') === '1';
    if (!forceOvRefresh && _adminOverviewCache && Date.now() - _adminOverviewCache.ts < ADMIN_OVERVIEW_CACHE_TTL_MS) {
      return _adminOverviewCache.data;
    }

    let members: any[] = [];
    let topups: any[] = [];
    let withdrawals: any[] = [];
    let orders: any[] = [];
    let notifications: any[] = [];
    let adminReferralCodes: any[] = [];
    let supportTickets: any[] = [];
    let errorLogs: any[] = [];
    let configVersions: any[] = [];
    let totalMembersCount = 0;
    let nextMemberCursor: string | null = null;
    let hasMoreMembers = false;
    let firestoreError = '';

    const loadSnapshotsCached = async () => {
      if (!forceOvRefresh && _snapshotsCache && Date.now() - _snapshotsCache.ts < SNAPSHOTS_CACHE_TTL_MS) {
        return _snapshotsCache.data;
      }
      const list = await fetchConfigSnapshotsFromFirestore().catch(() => []);
      _snapshotsCache = { ts: Date.now(), data: list };
      return list;
    };

    const [liveSettings, products, snapshots] = await Promise.all([
      loadMergedAppSettings(forceOvRefresh),
      loadSortedProducts(forceOvRefresh),
      loadSnapshotsCached(),
    ]);
    configVersions = snapshots;

    const OVERVIEW_MEMBERS_LIMIT = 50;
    try {
      const [mSnap, countSnap] = await Promise.all([
        getDocs(query(collection(db, 'members'), limit(OVERVIEW_MEMBERS_LIMIT))),
        getCountFromServer(collection(db, 'members')).catch(() => null),
      ]);
      members = mSnap.docs.map((d, i) => firestoreMemberToUserProfile(d.id, d.data() as Record<string, any>, i + 1));
      hasMoreMembers = mSnap.docs.length === OVERVIEW_MEMBERS_LIMIT;
      nextMemberCursor = hasMoreMembers ? mSnap.docs[mSnap.docs.length - 1].id : null;
      totalMembersCount = countSnap ? Number(countSnap.data().count || members.length) : members.length;

      const memberMap = new Map<string, any>(
        members.map((m) => [m.firebase_uid || String(m.id), m])
      );

      const getItemSortMs = (row: Record<string, any>): number => {
        const candidates = [row.createdAt, row.created_at, row.ordered_at, row.verified_at, row.updatedAt, row.updated_at];
        for (const c of candidates) {
          if (!c) continue;
          if (typeof c?.toMillis === 'function') return c.toMillis();
          if (typeof c?.toDate === 'function') return c.toDate().getTime();
          if (typeof c?.seconds === 'number') return c.seconds * 1000;
          const parsed = Date.parse(String(c));
          if (Number.isFinite(parsed) && parsed > 0) return parsed;
        }
        return 0;
      };
      const sortNewestFirst = <T extends Record<string, any>>(arr: T[]): T[] =>
        [...arr].sort((a, b) => getItemSortMs(b) - getItemSortMs(a));
      const fetchNewestDocs = (colName: string, take = 200) =>
        getDocs(query(collection(db, colName), orderBy('createdAt', 'desc'), limit(take))).catch(() =>
          getDocs(query(collection(db, colName), limit(Math.max(take, 500)))).catch(() => null)
        );

      const [
        topSnap,
        wSnap,
        ordSnap,
        notifSnap,
        admCodeSnap,
        tktSnap,
        errSnap,
        otpSnap,
        pcrSnap,
        subAdminSnap,
        legSnap,
        bkgSnap,
        agentSnap,
        // Full-collection aggregations so stats ALWAYS reflect 100% of records, never just first 40/200
        activeMemCntSnap,
        suspendedMemCntSnap,
        memBonusAggSnap,
        allOrdersCntSnap,
        pendingOrdersCntSnap,
        completedOrdersCntSnap,
        allTopupsCntSnap,
        pendingTopupsCntSnap,
        approvedTopupsAggSnap,
        allWithdrawsCntSnap,
        pendingWithdrawsCntSnap,
        approvedWithdrawsAggSnap,
      ] = await Promise.all([
        fetchNewestDocs('topup_requests', 200),
        fetchNewestDocs('withdraw_requests', 200),
        fetchNewestDocs('orders', 200),
        fetchNewestDocs('notifications', 60),
        getDocs(query(collection(db, 'admin_referral_codes'), limit(50))).catch(() => null),
        getDocs(
          query(
            collection(db, 'support_tickets'),
            where('status', 'in', [...TRANSFERRED_TICKET_STATUSES]),
            limit(100)
          )
        ).catch(() => null),
        getDocs(query(collection(db, 'error_logs'), orderBy('createdAt', 'desc'), limit(25))).catch(() => null),
        getDocs(query(collection(db, 'otps'), orderBy('createdAt', 'desc'), limit(60))).catch(() => null),
        fetchNewestDocs('payment_change_requests', 100),
        getDocs(query(collection(db, 'sub_admins'), limit(50))).catch(() => null),
        getDocs(query(collection(db, 'legacy_migrations'), limit(50))).catch(() => null),
        getDocs(query(collection(db, 'backups'), limit(30))).catch(() => null),
        getDocs(query(collection(db, 'members'), where('role', '==', 'agent'), limit(50))).catch(() => null),
        getCountFromServer(query(collection(db, 'members'), where('status', '==', 'active'))).catch(() => null),
        getCountFromServer(query(collection(db, 'members'), where('status', '==', 'suspended'))).catch(() => null),
        getAggregateFromServer(collection(db, 'members'), {
          totalReferralBonus: sum('referral_bonus_total'),
          totalProductBonus: sum('product_bonus_total'),
        }).catch(() => null),
        getCountFromServer(collection(db, 'orders')).catch(() => null),
        getCountFromServer(
          query(collection(db, 'orders'), where('status', 'in', ['waiting_24h', 'claim_window_open']))
        ).catch(() => null),
        getCountFromServer(query(collection(db, 'orders'), where('status', '==', 'completed'))).catch(() => null),
        getCountFromServer(collection(db, 'topup_requests')).catch(() => null),
        getCountFromServer(query(collection(db, 'topup_requests'), where('status', '==', 'pending'))).catch(() => null),
        getAggregateFromServer(query(collection(db, 'topup_requests'), where('status', '==', 'approved')), {
          totalCount: sum('amount'),
        }).catch(() => null),
        getCountFromServer(collection(db, 'withdraw_requests')).catch(() => null),
        getCountFromServer(query(collection(db, 'withdraw_requests'), where('status', '==', 'pending'))).catch(() => null),
        getAggregateFromServer(query(collection(db, 'withdraw_requests'), where('status', '==', 'approved')), {
          totalCount: sum('amount'),
        }).catch(() => null),
      ]);
      const [approvedTopupsCntSnap, approvedWithdrawsCntSnap, loginBonusAggSnap] = await Promise.all([
        getCountFromServer(query(collection(db, 'topup_requests'), where('status', '==', 'approved'))).catch(() => null),
        getCountFromServer(query(collection(db, 'withdraw_requests'), where('status', '==', 'approved'))).catch(() => null),
        getAggregateFromServer(
          query(collection(db, 'transactions'), where('type', '==', 'login_bonus'), where('status', '==', 'completed')),
          { total: sum('amount') }
        ).catch(() => null),
      ]);

      let otps: any[] = [];
      if (otpSnap) {
        otps = otpSnap.docs.map((d) => {
          const od = d.data() as Record<string, any>;
          const mem = memberMap.get(od.uid) || {};
          return {
            id: od.otpId || d.id,
            user_id: od.userId || 0,
            uid: od.uid || '',
            phone: od.phone || '',
            purpose: od.purpose || 'admin_password_reset',
            expires_at: od.expires_at || '',
            used_at: od.used_at || null,
            revoked_at: od.revoked_at || null,
            failed_attempts: Number(od.failed_attempts || 0),
            max_attempts: Number(od.max_attempts || 3),
            admin_approval_status: od.approval_status || 'admin_issued',
            member_name: od.member_name || mem.name || 'সদস্য',
            member_code: od.member_code || mem.member_code || '',
            created_at:
              typeof od.createdAt?.toDate === 'function'
                ? od.createdAt.toDate().toISOString()
                : String(od.created_at || new Date().toISOString()),
          };
        });
      }

      let paymentChangeRequests: any[] = [];
      if (pcrSnap) {
        paymentChangeRequests = sortNewestFirst(
          pcrSnap.docs.map((d) => {
            const pd = d.data() as Record<string, any>;
            const mem = memberMap.get(pd.uid) || {};
            return {
              id: d.id,
              member_name: pd.member_name || mem.name || 'সদস্য',
              member_code: pd.member_code || mem.member_code || '',
              ...pd,
              status: String(pd.status || 'pending_admin'),
            };
          })
        );
      }

      let subAdmins: any[] = [];
      if (subAdminSnap) {
        subAdmins = subAdminSnap.docs.map((d) => ({
          id: d.id,
          ...d.data(),
        }));
      }

      let legacyMigrations: any[] = [];
      if (legSnap) {
        legacyMigrations = legSnap.docs.map((d) => ({
          id: d.id,
          ...d.data(),
        }));
      }

      let backups: any[] = [];
      if (bkgSnap) {
        backups = bkgSnap.docs.map((d) => ({
          id: d.id,
          ...d.data(),
        }));
      }

      let agents: UserProfile[] = [];
      if (agentSnap) {
        agents = agentSnap.docs.map((d, i) =>
          firestoreMemberToUserProfile(d.id, d.data() as Record<string, any>, i + 1)
        );
      }

      if (topSnap) {
        topups = sortNewestFirst(
          topSnap.docs.map((d, i) => {
            const data = d.data();
            const mem = memberMap.get(data.uid) || {};
            return {
              id: i + 1,
              request_number: d.id,
              member_name: mem.name || 'সদস্য',
              member_phone: mem.phone || '',
              member_code: mem.member_code || 'FRV-200001',
              ...data,
            };
          })
        );
      }

      if (wSnap) {
        withdrawals = sortNewestFirst(
          wSnap.docs.map((d, i) => {
            const data = d.data();
            const mem = memberMap.get(data.uid) || {};
            return {
              id: i + 1,
              request_number: d.id,
              member_name: mem.name || 'সদস্য',
              member_phone: mem.phone || '',
              member_code: mem.member_code || 'FRV-200001',
              ...data,
            };
          })
        );
      }

      if (ordSnap) {
        orders = sortNewestFirst(
          ordSnap.docs.map((d, i) => {
            const data = d.data();
            const mem = memberMap.get(data.uid) || {};
            return {
              id: i + 1,
              order_number: d.id,
              member_name: mem.name || 'সদস্য',
              member_phone: mem.phone || '',
              member_code: mem.member_code || 'FRV-200001',
              ...data,
            };
          })
        );
      }

      if (notifSnap) {
        notifications = sortNewestFirst(
          notifSnap.docs.map((d, i) => ({
            id: i + 1,
            ...d.data(),
          }))
        );
      }

      if (admCodeSnap) {
        adminReferralCodes = admCodeSnap.docs.map((d, i) => ({
          id: i + 1,
          code: d.id,
          ...d.data(),
        }));
      }

      if (tktSnap) {
        supportTickets = sortNewestFirst(tktSnap.docs.map((d) => d.data()));
      }

      if (errSnap) {
        errorLogs = errSnap.docs.map((d) => ({
          id: d.id,
          ...d.data(),
        }));
      }

      const sessionPhone = cur.email?.replace(/^admin\./, '').replace(/@auth\.fruvella\.app$/, '') || '';
      let adminPrimary: any = { phone: sessionPhone, email: cur.email || '' };
      try {
        const primSnap = await getDoc(doc(db, 'admin_registry', 'primary_v2'));
        if (primSnap.exists()) {
          adminPrimary = primSnap.data();
        }
      } catch {
        // keep authenticated session phone/email
      }

      const totalOrdersAll = allOrdersCntSnap ? Number(allOrdersCntSnap.data().count) : orders.length;
      const totalTopupsAll = allTopupsCntSnap ? Number(allTopupsCntSnap.data().count) : topups.length;
      const totalWithdrawsAll = allWithdrawsCntSnap ? Number(allWithdrawsCntSnap.data().count) : withdrawals.length;

      // For totalDailyClaims (days_claimed * daily_payout_amount), if more orders exist than loaded, fetch all orders so total is exact
      let ordersForDailySum = orders;
      if (totalOrdersAll > orders.length) {
        const fullOrdSnap = await getDocs(collection(db, 'orders')).catch(() => null);
        if (fullOrdSnap) {
          ordersForDailySum = fullOrdSnap.docs.map((d) => d.data());
        }
      }

      // If approvedTopupsAggSnap or approvedWithdrawsAggSnap is unavailable while more docs exist, fallback to full scan
      let computedTopupApproved = approvedTopupsAggSnap
        ? Number(approvedTopupsAggSnap.data().totalCount || 0)
        : topups.filter((t) => t.status === 'approved').reduce((a, b) => a + Number(b.amount || 0), 0);
      if (!approvedTopupsAggSnap && totalTopupsAll > topups.length) {
        const fullTopSnap = await getDocs(query(collection(db, 'topup_requests'), where('status', '==', 'approved'))).catch(() => null);
        if (fullTopSnap) {
          computedTopupApproved = fullTopSnap.docs.reduce((a, d) => a + Number(d.data()?.amount || 0), 0);
        }
      }
      let computedWithdrawApproved = approvedWithdrawsAggSnap
        ? Number(approvedWithdrawsAggSnap.data().totalCount || 0)
        : withdrawals.filter((w) => w.status === 'approved').reduce((a, b) => a + Number(b.amount || 0), 0);
      if (!approvedWithdrawsAggSnap && totalWithdrawsAll > withdrawals.length) {
        const fullWSnap = await getDocs(query(collection(db, 'withdraw_requests'), where('status', '==', 'approved'))).catch(() => null);
        if (fullWSnap) {
          computedWithdrawApproved = fullWSnap.docs.reduce((a, d) => a + Number(d.data()?.amount || 0), 0);
        }
      }

      let computedLoginBonusTotal = loginBonusAggSnap ? Number(loginBonusAggSnap.data().total || 0) : 0;
      if (!loginBonusAggSnap) {
        const lbSnap = await getDocs(
          query(collection(db, 'transactions'), where('type', '==', 'login_bonus'))
        ).catch(() => null);
        if (lbSnap) {
          computedLoginBonusTotal = lbSnap.docs.reduce((acc, d) => {
            const td = d.data();
            return td.status === 'completed' ? acc + Number(td.amount || 0) : acc;
          }, 0);
        }
      }

      const stats = {
        totalMembers: totalMembersCount || members.length,
        activeMembers: activeMemCntSnap
          ? Number(activeMemCntSnap.data().count)
          : members.filter((m) => m.status === 'active').length,
        suspendedMembers: suspendedMemCntSnap
          ? Number(suspendedMemCntSnap.data().count)
          : members.filter((m) => m.status === 'suspended').length,
        totalOrders: totalOrdersAll,
        pendingOrders: pendingOrdersCntSnap
          ? Number(pendingOrdersCntSnap.data().count)
          : ordersForDailySum.filter((o) => o.status === 'waiting_24h' || o.status === 'claim_window_open').length,
        completedOrders: completedOrdersCntSnap
          ? Number(completedOrdersCntSnap.data().count)
          : ordersForDailySum.filter((o) => o.status === 'completed').length,
        totalPayments: totalTopupsAll + totalWithdrawsAll,
        pendingPayments:
          (pendingTopupsCntSnap
            ? Number(pendingTopupsCntSnap.data().count)
            : topups.filter((t) => t.status === 'pending').length) +
          (pendingWithdrawsCntSnap
            ? Number(pendingWithdrawsCntSnap.data().count)
            : withdrawals.filter((w) => w.status === 'pending').length),
        verifiedPayments:
          (approvedTopupsCntSnap
            ? Number(approvedTopupsCntSnap.data().count)
            : topups.filter((t) => t.status === 'approved').length) +
          (approvedWithdrawsCntSnap
            ? Number(approvedWithdrawsCntSnap.data().count)
            : withdrawals.filter((w) => w.status === 'approved').length),
        totalTopupApproved: Math.round(computedTopupApproved * 100) / 100,
        totalWithdrawApproved: Math.round(computedWithdrawApproved * 100) / 100,
        totalLoginBonus: Math.round(computedLoginBonusTotal * 100) / 100,
        totalDailyClaims:
          Math.round(
            ordersForDailySum.reduce((a, o) => a + Number(o.days_claimed || 0) * Number(o.daily_payout_amount || 0), 0) * 100
          ) / 100,
        totalReferralBonus: memBonusAggSnap
          ? Math.round(Number(memBonusAggSnap.data().totalReferralBonus || 0) * 100) / 100
          : Math.round(members.reduce((a, m) => a + Number(m.referral_bonus_total || 0), 0) * 100) / 100,
        totalProductBonus: memBonusAggSnap
          ? Math.round(Number(memBonusAggSnap.data().totalProductBonus || 0) * 100) / 100
          : Math.round(members.reduce((a, m) => a + Number(m.product_bonus_total || 0), 0) * 100) / 100,
        newSupportRequests: supportTickets.filter((s) => s.status === 'agent_requested').length,
        pendingAgentChats: supportTickets.filter((s) => s.status === 'agent_active' || s.status === 'agent_requested').length,
        unreadSupportCount: supportTickets.reduce((a, s) => a + Number(s.unread_for_agent || 0), 0),
        lastDailyBackupDate: new Date().toISOString().slice(0, 10),
        lastBackupStatus: 'ok',
      };

      const referrerByCode = new Map<string, any>();
      for (const m of members) {
        const rc = String(m.referral_code || '').trim().toUpperCase();
        if (rc) referrerByCode.set(rc, m);
      }
      const referralHistory = members.map((m) => {
        const refCode = String(m.referred_by_code || '').trim();
        const refOwner = refCode ? referrerByCode.get(refCode.toUpperCase()) : null;
        return {
          id: m.id,
          member_code: m.member_code || '',
          name: m.name || 'সদস্য',
          phone: m.phone || '',
          referred_by_code: refCode || null,
          referred_by_admin: m.referred_by_admin ? 1 : 0,
          referral_bonus_awarded: m.referral_bonus_total > 0 ? 1 : 0,
          created_at: m.created_at || '',
          referrer_name: refOwner?.name || (m.referred_by_admin ? 'অ্যাডমিন' : null),
          referrer_member_code: refOwner?.member_code || null,
        };
      });

      const overviewPayload = {
        stats,
        settings: liveSettings,
        members,
        hasMoreMembers,
        nextMemberCursor,
        totalMembersCount: totalMembersCount || members.length,
        ...(firestoreError ? { firestoreError } : {}),
        agents,
        subAdmins,
        products,
        orders,
        topups,
        withdrawals,
        otps,
        paymentChangeRequests,
        passwordResetRequests: [],
        notifications,
        auditLogs: [],
        statusHistory: [],
        legacyMigrations,
        backups,
        adminReferralCodes,
        referralHistory,
        multiTierPayouts: [],
        configVersions,
        errorLogs,
        adminPrimary,
      };
      _adminOverviewCache = { ts: Date.now(), data: overviewPayload };
      return overviewPayload;
    } catch (err: any) {
      firestoreError = String(err?.message || '');
      return {
        stats: { totalMembers: 0, activeMembers: 0, suspendedMembers: 0, totalOrders: 0, pendingOrders: 0, completedOrders: 0, totalPayments: 0, pendingPayments: 0, verifiedPayments: 0, totalTopupApproved: 0, totalWithdrawApproved: 0, totalLoginBonus: 0, totalDailyClaims: 0, totalReferralBonus: 0, totalProductBonus: 0, newSupportRequests: 0, pendingAgentChats: 0, unreadSupportCount: 0, lastDailyBackupDate: '', lastBackupStatus: 'error' },
        settings: liveSettings,
        members: [],
        hasMoreMembers: false,
        nextMemberCursor: null,
        totalMembersCount: 0,
        firestoreError,
        agents: [],
        subAdmins: [],
        products,
        orders: [],
        topups: [],
        withdrawals: [],
        otps: [],
        paymentChangeRequests: [],
        passwordResetRequests: [],
        notifications: [],
        auditLogs: [],
        statusHistory: [],
        legacyMigrations: [],
        backups: [],
        adminReferralCodes: [],
        referralHistory: [],
        multiTierPayouts: [],
        configVersions,
        errorLogs: [],
      };
    }
  }

  // Admin Support Desk Routes (Strictly transfer-only data gating; NEVER permanently deletes — Archive/Hide only)
  if (cleanPath === '/api/support-desk/tickets') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const qByStatus = query(
      collection(db, 'support_tickets'),
      where('status', 'in', [...TRANSFERRED_TICKET_STATUSES]),
      limit(80)
    );
    const qByStage = query(
      collection(db, 'support_tickets'),
      where('agent_handoff_stage', '==', 'transferred'),
      limit(80)
    );
    const [byStatusSnap, byStageSnap] = await Promise.all([
      getDocsFromServer(qByStatus).catch(() => getDocs(qByStatus)).catch(() => null),
      getDocsFromServer(qByStage).catch(() => getDocs(qByStage)).catch(() => null),
    ]);
    const transferredDocsMap = new Map<string, any>();
    for (const snap of [byStatusSnap, byStageSnap]) {
      if (!snap) continue;
      for (const d of snap.docs) {
        const td = d.data() || {};
        if (isSupportTicketTransferred(td)) {
          transferredDocsMap.set(d.id, d);
        }
      }
    }
    const transferredDocs = Array.from(transferredDocsMap.values()).sort((a, b) => {
      const aData = a.data() || {};
      const bData = b.data() || {};
      const rank = (s: string) => (s === 'agent_requested' ? 0 : s === 'agent_active' ? 1 : 2);
      const rDiff = rank(String(aData.status || '')) - rank(String(bData.status || ''));
      if (rDiff !== 0) return rDiff;
      return String(bData.updated_at || bData.created_at || '').localeCompare(
        String(aData.updated_at || aData.created_at || '')
      );
    });
    const tickets = await Promise.all(
      transferredDocs.map(async (d, idx) => {
        const td = d.data();
        const messages = (await loadSortedSupportMessages(d.id, true, true).catch(() => ({ messages: [], ok: false }))).messages;
        const isGuestTicket = Boolean(td.is_guest || !td.uid || String(d.id).startsWith('tkt_guest_') || td.member_code === 'GUEST');
        const fallbackSummary =
          !td.ai_transfer_summary && td.agent_handoff_details
            ? buildStructuredTransferSummaryBn(String(td.agent_handoff_details))
            : null;
        return {
          id: d.id,
          ticket_number: String(td.ticket_number || d.id),
          is_guest: isGuestTicket,
          member_name: isGuestTicket
            ? 'অতিথি (লগইন ছাড়া)'
            : String(td.member_name || 'সদস্য'),
          member_code: isGuestTicket ? 'GUEST' : String(td.member_code || 'FRV'),
          guest_phone: null,
          problem_summary: td.problem_summary || null,
          agent_handoff_stage: td.agent_handoff_stage || 'idle',
          agent_handoff_details: td.agent_handoff_details || '',
          ai_transfer_summary: td.ai_transfer_summary || fallbackSummary || '',
          status: td.status || 'agent_requested',
          ai_paused: Number(td.ai_paused || 0),
          unread_for_agent: Number(td.unread_for_agent || 0),
          agent_replied: Number(td.agent_replied || 0),
          created_at: String(td.created_at || new Date().toISOString()),
          updated_at: String(td.updated_at || new Date().toISOString()),
          sortIndex: idx,
          messages,
        };
      })
    );
    return { tickets, agentReferralShareEnabled: true, agentReferralCodes: [] };
  }

  if (cleanPath.startsWith('/api/support-desk/tickets/') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const parts = cleanPath.split('/');
    const ticketDocId = parts[4];
    const subAction = parts[5];
    const tRef = doc(db, 'support_tickets', ticketDocId);

    const existingSnap = await getDoc(tRef);
    if (!existingSnap.exists()) {
      throw Object.assign(new Error('সাপোর্ট টিকিটটি পাওয়া যায়নি।'), { status: 404 });
    }
    const existingData = existingSnap.data() || {};
    if (!isSupportTicketTransferred(existingData)) {
      throw Object.assign(new Error('এই কথোপকথনটি এখনো অ্যাডমিনের কাছে ট্রান্সফার করা হয়নি।'), { status: 403 });
    }

    if (subAction === 'read') {
      await updateDoc(tRef, { unread_for_agent: 0, updatedAt: serverTimestamp() }).catch(() => {});
      return { ok: true };
    }
    if (subAction === 'accept') {
      const nowIso = new Date().toISOString();
      const needsJoinNotice = existingData.status !== 'agent_active';
      await updateDoc(tRef, {
        status: 'agent_active',
        ai_paused: 1,
        assigned_agent_name: 'FRUVELLA অ্যাডমিন',
        ...(needsJoinNotice ? { unread_for_member: increment(1) } : {}),
        updated_at: nowIso,
        updatedAt: serverTimestamp(),
      });
      if (needsJoinNotice) {
        const joinTs = Date.now();
        const joinId = `msg_${joinTs}_sys_join`;
        await setDoc(doc(db, 'support_tickets', ticketDocId, 'messages', joinId), {
          id: joinTs,
          doc_id: joinId,
          ticket_id: 1,
          sender_type: 'system',
          sender_name: 'সিস্টেম',
          content: AGENT_JOINED_NOTICE_BN,
          is_unanswered_by_ai: 0,
          is_archived: 0,
          is_hidden: 0,
          created_at: nowIso,
          createdAt: serverTimestamp(),
        });
      }
      _supportTicketCache.delete(ticketDocId);
      _supportMessagesCache.delete(ticketDocId);
      const [freshSnap, msgRes] = await Promise.all([
        getDocFromServer(tRef).catch(() => getDoc(tRef)),
        loadSortedSupportMessages(ticketDocId, true, true).catch(() => ({ messages: [], ok: false })),
      ]);
      return {
        ok: true,
        ticket: freshSnap.exists() ? { id: ticketDocId, ...freshSnap.data() } : undefined,
        messages: msgRes.messages,
      };
    }
    if (subAction === 'propose-resolution') {
      const nowIso = new Date().toISOString();
      const resTs = Date.now();
      const resId = `msg_${resTs}_sys_resolved`;
      // Write system resolved message BEFORE status becomes 'resolved' so Firestore transfer rule permits the write!
      await setDoc(doc(db, 'support_tickets', ticketDocId, 'messages', resId), {
        id: resTs,
        doc_id: resId,
        ticket_id: 1,
        sender_type: 'system',
        sender_name: 'সিস্টেম',
        content: AGENT_RESOLVED_NOTICE_BN,
        is_unanswered_by_ai: 0,
        is_archived: 0,
        is_hidden: 0,
        created_at: nowIso,
        createdAt: serverTimestamp(),
      });
      await updateDoc(tRef, {
        status: 'resolved',
        ai_paused: 0,
        agent_replied: 0,
        agent_handoff_stage: 'idle',
        agent_handoff_details: '',
        assigned_agent_id: null,
        assigned_agent_name: null,
        unanswered_repeat_count: 0,
        resolution_confirmed_at: nowIso,
        unread_for_member: increment(1),
        updated_at: nowIso,
        updatedAt: serverTimestamp(),
      });
      _supportTicketCache.delete(ticketDocId);
      _supportMessagesCache.delete(ticketDocId);
      return { ok: true, resolvedTicketId: ticketDocId };
    }
    if (subAction === 'typing') {
      const isTyping = Boolean(body?.typing);
      await updateDoc(tRef, {
        admin_typing: isTyping,
        admin_typing_at: isTyping ? new Date().toISOString() : null,
      }).catch(() => {});
      return { ok: true };
    }
    if (subAction === 'reply') {
      const msgTs = Date.now();
      const nowIso = new Date(msgTs).toISOString();
      const needsJoinNotice =
        existingData.status !== 'agent_active' && Number(existingData.agent_replied || 0) !== 1;
      if (needsJoinNotice) {
        const joinTs = msgTs - 2;
        const joinId = `msg_${joinTs}_sys_join`;
        await setDoc(doc(db, 'support_tickets', ticketDocId, 'messages', joinId), {
          doc_id: joinId,
          id: joinTs,
          ticket_id: 1,
          sender_type: 'system',
          sender_name: 'সিস্টেম',
          content: AGENT_JOINED_NOTICE_BN,
          is_unanswered_by_ai: 0,
          is_archived: 0,
          is_hidden: 0,
          created_at: new Date(joinTs).toISOString(),
          createdAt: serverTimestamp(),
        });
      }
      const msgId = `msg_${msgTs}_ag`;
      await setDoc(doc(db, 'support_tickets', ticketDocId, 'messages', msgId), {
        doc_id: msgId,
        id: msgTs,
        ticket_id: 1,
        sender_type: 'agent',
        sender_name: 'FRUVELLA অ্যাডমিন',
        content: sanitizeSecretContent(String(body?.content || ''), { preserveSixDigitOtp: true }),
        media_url: body?.mediaUrl || null,
        media_type: body?.mediaType || null,
        media_name: body?.mediaName || null,
        is_unanswered_by_ai: 0,
        is_archived: 0,
        is_hidden: 0,
        created_at: nowIso,
        createdAt: serverTimestamp(),
      });
      await updateDoc(tRef, {
        status: 'agent_active',
        ai_paused: 1,
        agent_replied: 1,
        assigned_agent_name: 'FRUVELLA অ্যাডমিন',
        admin_typing: false,
        admin_typing_at: null,
        unread_for_agent: 0,
        unread_for_member: increment(1),
        updated_at: nowIso,
        updatedAt: serverTimestamp(),
      }).catch(() => {});
      _supportTicketCache.delete(ticketDocId);
      _supportMessagesCache.delete(ticketDocId);
      const [freshSnap, msgRes] = await Promise.all([
        getDocFromServer(tRef).catch(() => getDoc(tRef)),
        loadSortedSupportMessages(ticketDocId, true, true).catch(() => ({ messages: [], ok: false })),
      ]);
      return {
        ok: true,
        ticket: freshSnap.exists() ? { id: ticketDocId, ...freshSnap.data() } : undefined,
        messages: msgRes.messages,
      };
    }
  }

  if (cleanPath.startsWith('/api/support-desk/messages/') && cleanPath.endsWith('/archive') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const { ticketId, docId, isArchived, isHidden } = body || {};
    if (!ticketId || !docId) {
      throw Object.assign(new Error('সঠিক ticketId এবং docId প্রয়োজন।'), { status: 400 });
    }
    const tSnap = await getDoc(doc(db, 'support_tickets', String(ticketId)));
    if (!tSnap.exists() || !isSupportTicketTransferred(tSnap.data())) {
      throw Object.assign(new Error('এই কথোপকথনটি এখনো অ্যাডমিনের কাছে ট্রান্সফার করা হয়নি।'), { status: 403 });
    }
    await updateDoc(doc(db, 'support_tickets', String(ticketId), 'messages', String(docId)), {
      is_archived: isArchived ? 1 : 0,
      is_hidden: isHidden ? 1 : 0,
      archived_at: isArchived || isHidden ? new Date().toISOString() : null,
      archived_by: isArchived || isHidden ? cur.email || 'Admin' : null,
    });
    return { ok: true };
  }

  if (cleanPath.startsWith('/api/support-desk/messages/') && (cleanPath.endsWith('/delete') || method === 'DELETE')) {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const { ticketId, docId } = body || {};
    if (!ticketId || !docId) {
      throw Object.assign(new Error('বার্তাটি আর্কাইভ করার জন্য সঠিক ticketId এবং docId প্রয়োজন।'), { status: 400 });
    }
    const tSnap = await getDoc(doc(db, 'support_tickets', String(ticketId)));
    if (!tSnap.exists() || !isSupportTicketTransferred(tSnap.data())) {
      throw Object.assign(new Error('এই কথোপকথনটি এখনো অ্যাডমিনের কাছে ট্রান্সফার করা হয়নি।'), { status: 403 });
    }
    await updateDoc(doc(db, 'support_tickets', String(ticketId), 'messages', String(docId)), {
      is_archived: 1,
      is_hidden: 1,
      archived_at: new Date().toISOString(),
      archived_by: cur.email || 'admin',
    });
    return { ok: true, is_archived: 1, is_hidden: 1, archived: true };
  }

  // Admin Withdraw Verify (Transactional tx.get lock: single-winner, refunds once on reject)
  if (cleanPath.startsWith('/api/admin/withdrawals/') && cleanPath.endsWith('/verify') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const { decision, adminNote } = body || {};
    if (!['approved', 'rejected'].includes(decision)) {
      throw Object.assign(new Error('সঠিক সিদ্ধান্ত দিন।'), { status: 400 });
    }
    const reqNum = decodeURIComponent(cleanPath.split('/')[4] || '').trim();
    let targetDocRef = doc(db, 'withdraw_requests', reqNum);
    const directCheck = await getDoc(targetDocRef);
    if (!directCheck.exists()) {
      const wQuery = await getDocs(query(collection(db, 'withdraw_requests'), limit(250)));
      const matched = wQuery.docs.find(
        (d) => d.data().request_number === reqNum || d.id === reqNum || String(d.data().id || '') === reqNum
      );
      if (!matched) {
        throw Object.assign(new Error('প্রত্যাহার অনুরোধ পাওয়া যায়নি অথবা ইতিমধ্যে প্রক্রিয়াকরণ করা হয়েছে।'), { status: 404 });
      }
      targetDocRef = matched.ref;
    }

    let processedWithdrawUid = '';
    try {
      await runTransaction(db, async (tx) => {
        const wSnap = await tx.get(targetDocRef);
        if (!wSnap.exists()) {
          throw new Error('প্রত্যাহার অনুরোধ পাওয়া যায়নি।');
        }
        const wData = wSnap.data();
        if (wData.status !== 'pending') {
          throw new Error('এই প্রত্যাহার অনুরোধটি ইতিমধ্যে প্রসেস করা হয়েছে।');
        }
        const realReqNum = String(wData.request_number || targetDocRef.id);
        processedWithdrawUid = String(wData.uid || '');

        const memRef = doc(db, 'members', wData.uid);
        const mSnap = decision === 'rejected' ? await tx.get(memRef) : null;
        if (decision === 'rejected' && (!mSnap || !mSnap.exists())) {
          throw new Error('সদস্যের মূল অ্যাকাউন্ট না পাওয়ায় অর্থ ফেরত প্রক্রিয়া সম্পন্ন করা যায়নি।');
        }
        const txwRef = doc(db, 'transactions', `TXW_${realReqNum}`);
        const txwSnap = await tx.get(txwRef);
        const rfdTxNum = `RFD_${realReqNum}`;
        const rfdTxRef = doc(db, 'transactions', rfdTxNum);
        const rfdTxSnap = decision === 'rejected' ? await tx.get(rfdTxRef) : null;
        if (decision === 'rejected' && rfdTxSnap?.exists()) {
          throw new Error('এই প্রত্যাহার ফেরতের লেনদেন ইতিমধ্যে সম্পন্ন হয়েছে।');
        }

        tx.update(targetDocRef, {
          status: decision,
          admin_note: adminNote || '',
          processed_at: serverTimestamp(),
        });
        if (txwSnap.exists()) {
          tx.update(txwRef, {
            status: decision === 'approved' ? 'completed' : 'rejected',
          });
        }

        // ONLY on rejection: refund deducted amount to wallet once
        if (decision === 'rejected' && mSnap && mSnap.exists()) {
          const curBal = Number(mSnap.data().wallet_balance || 0);
          const nextBal = Math.round((curBal + Number(wData.amount)) * 100) / 100;
          tx.update(memRef, {
            wallet_balance: nextBal,
            updatedAt: serverTimestamp(),
          });
          tx.set(rfdTxRef, {
            tx_number: rfdTxNum,
            uid: wData.uid,
            type: 'withdraw_refund',
            amount: Number(wData.amount),
            balance_after: nextBal,
            status: 'completed',
            reference_id: realReqNum,
            description_bn: `প্রত্যাহার ফেরত (${realReqNum})`,
            created_at: new Date().toISOString(),
            createdAt: serverTimestamp(),
          });
        }

        const notifId = `notif_w_${realReqNum}`;
        tx.set(doc(db, 'notifications', notifId), {
          notif_id: notifId,
          uid: wData.uid,
          title_bn: decision === 'approved' ? 'প্রত্যাহার অনুমোদিত' : 'প্রত্যাহার ফেরত হয়েছে',
          body_bn:
            decision === 'approved'
              ? `আপনার ৳${wData.net_amount} প্রত্যাহার অনুরোধটি অনুমোদিত ও প্রেরিত হয়েছে।`
              : `আপনার ৳${wData.amount} প্রত্যাহার অনুরোধ বাতিল হওয়ায় অর্থ ওয়ালেটে ফেরত এসেছে।`,
          category: 'payment',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
        });
      });
      const verifiedW = await getDoc(targetDocRef);
      if (!verifiedW.exists() || verifiedW.data()?.status !== decision) {
        throw new Error('প্রত্যাহার স্ট্যাটাস Firestore-এ সংরক্ষণ যাচাই ব্যর্থ হয়েছে।');
      }
      invalidateFirebaseReadCaches({ overview: true, uid: processedWithdrawUid || 'all' });
    } catch (err: any) {
      console.error('[FRUVELLA Firestore Error] admin_withdraw_verify:', err);
      await logErrorToFirestore({
        source: 'firebaseBackend',
        action: 'admin_withdraw_verify',
        severity: 'critical',
        message: err?.message || 'Withdraw verification failed',
        details: { reqNum, decision },
      });
      throw err;
    }

    return { ok: true, message: `প্রত্যাহার সফলভাবে ${decision === 'approved' ? 'অনুমোদিত' : 'বাতিল'} করা হয়েছে।` };
  }

  // Admin Topup Verify (Transactional tx.get lock: single-winner, credits once on approve + read-back verified)
  if (cleanPath.startsWith('/api/admin/topups/') && cleanPath.endsWith('/verify') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const { decision, adminNote } = body || {};
    if (!['approved', 'rejected'].includes(decision)) {
      throw Object.assign(new Error('সঠিক সিদ্ধান্ত দিন।'), { status: 400 });
    }
    const reqNum = decodeURIComponent(cleanPath.split('/')[4] || '').trim();
    let targetDocRef = doc(db, 'topup_requests', reqNum);
    const directCheck = await getDoc(targetDocRef);
    if (!directCheck.exists()) {
      const topQuery = await getDocs(query(collection(db, 'topup_requests'), where('status', '==', 'pending'), limit(200)));
      const matched = topQuery.docs.find((d) => d.data().request_number === reqNum || d.id === reqNum);
      if (!matched) {
        throw Object.assign(new Error('টপ-আপ অনুরোধ পাওয়া যায়নি অথবা ইতিমধ্যে নিষ্পন্ন হয়েছে।'), { status: 404 });
      }
      targetDocRef = matched.ref;
    }

    let verifiedTopupOut: Record<string, any> | null = null;
    let verifiedMemberOut: Record<string, any> | null = null;
    let verifiedTxOut: Record<string, any> | null = null;

    try {
      await runTransaction(db, async (tx) => {
        const topSnap = await tx.get(targetDocRef);
        if (!topSnap.exists()) {
          throw new Error('টপ-আপ অনুরোধ পাওয়া যায়নি।');
        }
        const topData = topSnap.data();
        if (topData.status !== 'pending') {
          throw new Error('টপ-আপ অনুরোধটি ইতিমধ্যে নিষ্পন্ন হয়েছে।');
        }
        const realReqNum = String(topData.request_number || targetDocRef.id);
        const memRef = doc(db, 'members', topData.uid);
        const mSnap = await tx.get(memRef);
        if (decision === 'approved' && !mSnap.exists()) {
          throw new Error('সদস্যের মূল অ্যাকাউন্ট খুঁজে পাওয়া যায়নি—ব্যালেন্স যোগ বাতিল করা হয়েছে।');
        }
        const topTxNum = `TOP_${realReqNum}`;
        const topTxRef = doc(db, 'transactions', topTxNum);
        const existingTxSnap = decision === 'approved' ? await tx.get(topTxRef) : null;
        if (decision === 'approved' && existingTxSnap?.exists()) {
          throw new Error('এই রিচার্জের টাকা ইতিমধ্যে লেনদেনে যুক্ত হয়েছে। দ্বিতীয়বার যোগ করা যাবে না।');
        }
        const lowerTrx = String(topData.trx_id || '').trim().toLowerCase();
        const trxProofRef = lowerTrx
          ? doc(db, 'used_recharge_proofs', `trx_${await sha256Hex(lowerTrx)}`)
          : null;
        const rawShot = String(topData.screenshot_url || '').trim();
        const imgProofRef = rawShot
          ? doc(db, 'used_recharge_proofs', `img_${await sha256Hex(rawShot)}`)
          : null;
        const [trxProofSnap, imgProofSnap] = await Promise.all([
          trxProofRef ? tx.get(trxProofRef) : Promise.resolve(null),
          imgProofRef ? tx.get(imgProofRef) : Promise.resolve(null),
        ]);

        const note = decision === 'approved' ? 'Success' : (adminNote || '');
        const nowIso = new Date().toISOString();

        tx.update(targetDocRef, {
          status: decision,
          verified_by: 'ADMIN',
          admin_note: note,
          processed_at: serverTimestamp(),
          verified_at: nowIso,
        });

        // Release both TrxID and screenshot locks on rejection so member can resubmit with same proof;
        // permanently lock with status 'approved' on approval so same proof can never be reused.
        if (trxProofRef) {
          if (decision === 'rejected') {
            if (trxProofSnap?.exists()) {
              tx.delete(trxProofRef);
            }
          } else if (trxProofSnap?.exists()) {
            tx.update(trxProofRef, {
              status: 'approved',
              topup_request_number: realReqNum,
              verifiedAt: serverTimestamp(),
            });
          } else {
            tx.set(trxProofRef, {
              proofType: 'trx',
              trx_id: lowerTrx,
              uid: topData.uid,
              topup_request_number: realReqNum,
              status: 'approved',
              createdAt: serverTimestamp(),
              verifiedAt: serverTimestamp(),
            });
          }
        }
        if (imgProofRef) {
          if (decision === 'rejected') {
            if (imgProofSnap?.exists()) {
              tx.delete(imgProofRef);
            }
          } else if (imgProofSnap?.exists()) {
            tx.update(imgProofRef, {
              status: 'approved',
              topup_request_number: realReqNum,
              verifiedAt: serverTimestamp(),
            });
          }
        }

        let newTopupBal = Number(mSnap.data()?.topup_wallet_balance || 0);
        if (decision === 'approved' && mSnap.exists()) {
          const curTopupBal = Number(mSnap.data().topup_wallet_balance || 0);
          newTopupBal = Math.round((curTopupBal + Number(topData.amount)) * 100) / 100;
          tx.update(memRef, {
            topup_wallet_balance: newTopupBal,
            updatedAt: serverTimestamp(),
          });
          const txPayload = {
            tx_number: topTxNum,
            uid: topData.uid,
            type: 'topup',
            amount: Number(topData.amount),
            balance_after: newTopupBal,
            status: 'approved',
            reference_id: realReqNum,
            description_bn: `অ্যাডমিন অনুমোদিত টপ-আপ (${String(topData.channel || topData.method || 'bkash').toUpperCase()} TrxID: ${topData.trx_id || ''})`,
            created_at: nowIso,
            createdAt: serverTimestamp(),
          };
          tx.set(topTxRef, txPayload);
          verifiedTxOut = { ...txPayload };
        }

        const notifId = `notif_t_${realReqNum}`;
        tx.set(doc(db, 'notifications', notifId), {
          notif_id: notifId,
          uid: topData.uid,
          title_bn: decision === 'approved' ? 'টপ-আপ অনুমোদিত হয়েছে' : 'টপ-আপ বাতিল হয়েছে',
          body_bn:
            decision === 'approved'
              ? `আপনার ৳${topData.amount} টপ-আপ সফলভাবে অনুমোদিত ও ব্যালেন্সে যুক্ত হয়েছে।`
              : `আপনার ৳${topData.amount} টপ-আপ অনুরোধটি বাতিল হয়েছে। কারণ: ${note || 'তথ্য অসামঞ্জস্যপূর্ণ'}`,
          category: 'payment',
          created_at: nowIso,
          createdAt: serverTimestamp(),
        });

        verifiedTopupOut = {
          request_number: realReqNum,
          uid: topData.uid,
          amount: Number(topData.amount),
          channel: topData.channel || topData.method || 'bkash',
          trx_id: topData.trx_id || '',
          status: decision,
          verified_by: 'ADMIN',
          admin_note: note,
          verified_at: nowIso,
        };
        if (mSnap.exists()) {
          verifiedMemberOut = {
            firebase_uid: topData.uid,
            phone: mSnap.data()?.phone || '',
            topup_wallet_balance: newTopupBal,
            wallet_balance: Number(mSnap.data()?.wallet_balance || 0),
          };
        }
      });

      // Read-back confirmation
      const uidForCheck = (verifiedMemberOut as any)?.firebase_uid;
      const [checkTopSnap, checkMemSnap] = await Promise.all([
        getDoc(targetDocRef),
        uidForCheck ? getDoc(doc(db, 'members', uidForCheck)) : Promise.resolve(null),
      ]);
      if (!checkTopSnap.exists() || checkTopSnap.data()?.status !== decision) {
        throw new Error('টপ-আপ স্ট্যাটাস Firestore-এ সংরক্ষণ যাচাই ব্যর্থ হয়েছে।');
      }
      if (decision === 'approved' && checkMemSnap && checkMemSnap.exists() && verifiedMemberOut) {
        verifiedMemberOut = {
          ...(verifiedMemberOut as any),
          topup_wallet_balance: Number(checkMemSnap.data()?.topup_wallet_balance || 0),
        };
      }
      if (decision === 'approved' && verifiedTopupOut && uidForCheck && Number((verifiedTopupOut as any).amount || 0) > 0) {
        const uplineUids = await propagateTeamTargetRechargeByAdmin({
          buyerUid: uidForCheck,
          reqNum: String((verifiedTopupOut as any).request_number || reqNum),
          amount: Number((verifiedTopupOut as any).amount || 0),
          verifiedAtIso: String((verifiedTopupOut as any).verified_at || new Date().toISOString()),
        });
        await syncTargetEligibilityByAdmin({
          targetUids: [uidForCheck, ...uplineUids],
        }).catch(() => {});
      }
      invalidateFirebaseReadCaches({ overview: true, uid: uidForCheck || 'all' });
    } catch (err: any) {
      await logErrorToFirestore({
        source: 'firebaseBackend',
        action: 'admin_topup_verify',
        severity: 'critical',
        message: err?.message || 'Topup verification failed',
        details: { reqNum, decision },
      });
      throw err;
    }

    return {
      ok: true,
      topup: verifiedTopupOut,
      transaction: verifiedTxOut,
      member: verifiedMemberOut,
      message: `টপ-আপ সফলভাবে ${decision === 'approved' ? 'অনুমোদিত' : 'বাতিল'} করা হয়েছে।`,
    };
  }

  // Admin Target Bonus Historical Backfill (idempotent, non-destructive)
  if (cleanPath === '/api/admin/target/backfill' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const res = await backfillTeamTargetRechargesByAdmin();
    if (!res.ok) {
      throw Object.assign(new Error(res.error || 'ব্যাকফিল ব্যর্থ হয়েছে।'), { status: 500 });
    }
    return res;
  }

  // Admin Historical Product Purchase Count Backfill
  if (cleanPath === '/api/admin/product-counts/backfill' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !(await verifyRegisteredAdminInFirestore(cur))) {
      throw Object.assign(new Error('নিবন্ধিত অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const res = await backfillProductPurchaseCountsByAdmin({ apply: true });
    if (!res.ok) {
      throw Object.assign(new Error(res.error || 'কাউন্টার ব্যাকফিল ব্যর্থ হয়েছে।'), { status: 500 });
    }
    return res;
  }

  // Admin Target Eligibility Sync
  if (cleanPath === '/api/admin/target/sync-eligibility' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !(await verifyRegisteredAdminInFirestore(cur))) {
      throw Object.assign(new Error('নিবন্ধিত অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const res = await syncTargetEligibilityByAdmin({ apply: true });
    if (!res.ok) {
      throw Object.assign(new Error(res.error || 'টার্গেট যোগ্যতা আপডেট ব্যর্থ হয়েছে।'), { status: 500 });
    }
    return res;
  }

  // Admin Clear System Error Logs (Firestore-authoritative delete + read-back check)
  if (cleanPath === '/api/admin/error-logs/clear' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    let deleted = 0;
    try {
      for (let round = 0; round < 10; round++) {
        const snap = await getDocs(query(collection(db, 'error_logs'), limit(200)));
        if (snap.empty) break;
        const batch = writeBatch(db);
        for (const d of snap.docs) {
          batch.delete(d.ref);
        }
        await batch.commit();
        deleted += snap.size;
        if (snap.size < 200) break;
      }
      const checkSnap = await getDocs(query(collection(db, 'error_logs'), limit(25)));
      invalidateFirebaseReadCaches({ overview: true });
      return {
        ok: true,
        deleted,
        remaining: checkSnap.size,
        message:
          checkSnap.size === 0
            ? `সব সিস্টেম ত্রুটি লগ (${deleted}টি) পরিষ্কার করা হয়েছে।`
            : `${deleted}টি লগ মুছে ফেলা হয়েছে, এখনো ${checkSnap.size}টি বাকি আছে।`,
      };
    } catch (err: any) {
      throw Object.assign(
        new Error(err?.message || 'Firestore থেকে সিস্টেম ত্রুটি লগ পরিষ্কার করা যায়নি।'),
        { status: err?.code === 'permission-denied' ? 403 : 500 }
      );
    }
  }

  // Admin Settings
  if (cleanPath === '/api/admin/settings' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const mergedSettings: Record<string, string> = { ...(await loadMergedAppSettings(true)) };
    for (const [k, v] of Object.entries(body || {})) {
      if (v === undefined || v === null) continue;
      mergedSettings[k] = typeof v === 'string' ? v : JSON.stringify(v);
    }
    if ('app_download_link' in (body || {})) {
      const cleanAppUrl = String(mergedSettings.app_download_link || '').trim();
      if (cleanAppUrl && !isValidHttpLink(cleanAppUrl)) {
        throw Object.assign(new Error('সঠিক অ্যাপ ডাউনলোড লিংক দিন (https:// বা http:// দিয়ে শুরু হতে হবে)।'), { status: 400 });
      }
      mergedSettings.app_download_link = cleanAppUrl.slice(0, 500);
    }
    if ('telegram_enabled' in (body || {})) {
      const rawEnabled = String(mergedSettings.telegram_enabled ?? 'false').trim().toLowerCase();
      mergedSettings.telegram_enabled =
        rawEnabled === 'true' || rawEnabled === '1' || rawEnabled === 'on' || rawEnabled === 'yes'
          ? 'true'
          : 'false';
    }
    if ('telegram_group_link' in (body || {})) {
      const rawTgUrl = String(mergedSettings.telegram_group_link || '').trim();
      const normalizedTgUrl = normalizeTelegramUrl(rawTgUrl);
      if (rawTgUrl && !normalizedTgUrl) {
        throw Object.assign(new Error('সঠিক টেলিগ্রাম গ্রুপ লিংক দিন (যেমন: https://t.me/... বা @username)।'), { status: 400 });
      }
      mergedSettings.telegram_group_link = normalizedTgUrl.slice(0, 500);
    }
    if ('apk_version' in (body || {})) {
      const cleanVer = String(mergedSettings.apk_version || '').trim();
      if (!cleanVer || cleanVer.length > 32) {
        throw Object.assign(new Error('সঠিক APK ভার্সন নম্বর লিখুন (যেমন 1.7)।'), { status: 400 });
      }
      mergedSettings.apk_version = cleanVer;
    }
    if ('apk_version_code' in (body || {})) {
      const rawCode = String(mergedSettings.apk_version_code || '').trim();
      const parsedCode = Number(rawCode);
      if (!/^\d+$/.test(rawCode) || !Number.isInteger(parsedCode) || parsedCode < 1 || parsedCode > 1000000) {
        throw Object.assign(new Error('Version Code অবশ্যই ১ বা তার বেশি একটি পূর্ণ সংখ্যা (integer) হতে হবে।'), { status: 400 });
      }
      mergedSettings.apk_version_code = String(parsedCode);
    }
    const rawApkEnabled = String(mergedSettings.apk_download_enabled ?? 'true').trim().toLowerCase();
    const isApkDisabled = rawApkEnabled === 'false' || rawApkEnabled === '0' || rawApkEnabled === 'off' || rawApkEnabled === 'no';
    if ('apk_download_enabled' in (body || {})) {
      mergedSettings.apk_download_enabled = isApkDisabled ? 'false' : 'true';
    }
    if (isApkDisabled) {
      const reason = String(mergedSettings.apk_disable_reason || '').trim();
      if (!reason) {
        throw Object.assign(
          new Error('ডাউনলোড বন্ধ করার জন্য কারণ লেখা বাধ্যতামূলক। শুধু ফাঁকা জায়গা গ্রহণযোগ্য নয়।'),
          { status: 400 }
        );
      }
      mergedSettings.apk_disable_reason = reason.slice(0, 1000);
    }
    if ('apk_disable_logo' in (body || {})) {
      const cleanDisableLogo = String(mergedSettings.apk_disable_logo || '').trim();
      if (
        cleanDisableLogo &&
        (cleanDisableLogo.length > 700000 ||
          (!/^https?:\/\/[^\s<>"']+$/i.test(cleanDisableLogo) &&
            !/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(cleanDisableLogo)))
      ) {
        throw Object.assign(
          new Error('কারণের লোগোটি সঠিক PNG/JPG/WEBP ছবি বা https:// লিংক হতে হবে (৭০০ KB এর কম)।'),
          { status: 400 }
        );
      }
      mergedSettings.apk_disable_logo = cleanDisableLogo;
    }
    for (const moneyKey of [
      'login_bonus_amount',
      'referral_bonus_amount',
      'product_bonus_amount',
      'referral_min_product_price',
      'referral_referrer_min_product_price',
    ]) {
      if (moneyKey in (body || {})) {
        const raw = String(mergedSettings[moneyKey] ?? '').trim();
        const n = Number(raw);
        if (raw === '' || !Number.isFinite(n) || n < 0 || n > 100000000) {
          throw Object.assign(new Error('টাকার ঘরে সঠিক অঋণাত্মক সংখ্যা লিখুন।'), { status: 400 });
        }
        mergedSettings[moneyKey] = String(Math.round(n * 100) / 100);
      }
    }
    for (const pctKey of ['withdraw_fee_percent', 'referral_tier_b_percent', 'referral_tier_c_percent', 'referral_tier_d_percent']) {
      if (pctKey in (body || {})) {
        const raw = String(mergedSettings[pctKey] ?? '').trim();
        const n = Number(raw);
        if (raw === '' || !Number.isFinite(n) || n < 0 || n > 100) {
          throw Object.assign(new Error('শতকরা হার অবশ্যই ০ থেকে ১০০-এর মধ্যে সঠিক সংখ্যা হতে হবে।'), { status: 400 });
        }
        mergedSettings[pctKey] = String(Math.round(n * 100) / 100);
      }
    }
    for (const limitKey of ['min_withdraw', 'max_withdraw', 'min_topup']) {
      if (limitKey in (body || {})) {
        const raw = String(mergedSettings[limitKey] ?? '').trim();
        if (raw === '') {
          mergedSettings[limitKey] = '';
        } else {
          const n = Number(raw);
          if (!Number.isFinite(n) || n <= 0 || n > 100000000) {
            throw Object.assign(new Error('সর্বনিম্ন/সর্বোচ্চ সীমায় অবশ্যই ০-এর বেশি সঠিক সংখ্যা লিখুন।'), { status: 400 });
          }
          mergedSettings[limitKey] = String(Math.round(n * 100) / 100);
        }
      }
    }
    if (String(mergedSettings.min_withdraw || '').trim() !== '' && String(mergedSettings.max_withdraw || '').trim() !== '') {
      const minWN = Number(mergedSettings.min_withdraw);
      const maxWN = Number(mergedSettings.max_withdraw);
      if (Number.isFinite(minWN) && Number.isFinite(maxWN) && maxWN < minWN) {
        throw Object.assign(
          new Error('সর্বোচ্চ উইথড্র সীমা অবশ্যই সর্বনিম্ন উইথড্র সীমার সমান বা বেশি হতে হবে।'),
          { status: 400 }
        );
      }
    }
    mergedSettings.config_version = String(Date.now());
    const products = await loadSortedProducts();
    const syncRes = await syncAppSettingsToFirestore(mergedSettings);
    if (!syncRes.ok) {
      console.error('[Firebase Settings Sync Failure]', {
        error: syncRes.error,
        actorUid: cur.uid,
        actorEmail: cur.email,
        keys: Object.keys(mergedSettings),
      });
      throw Object.assign(
        new Error(syncRes.error || 'Firebase Firestore-এ সেটিংস সংরক্ষণ ব্যর্থ হয়েছে।'),
        { status: 403 }
      );
    }
    await saveConfigSnapshotToFirestore({
      settings: mergedSettings,
      products,
      summaryBn: 'অ্যাডমিন সেটিংস আপডেট',
      createdBy: cur.email || 'Admin',
    });
    let maintenanceSynced = true;
    if ('maintenance_mode' in (body || {}) || 'maintenance_message' in (body || {})) {
      maintenanceSynced = await syncMaintenanceModeToFirestore(
        mergedSettings.maintenance_mode === 'true',
        mergedSettings.maintenance_message,
        true
      );
      if (!maintenanceSynced) {
        throw Object.assign(
          new Error('রক্ষণাবেক্ষণ মোড Firebase-এ সিঙ্ক করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।'),
          { status: 502 }
        );
      }
    }
    invalidateFirebaseReadCaches({ settings: true, overview: true, snapshots: true, uid: 'all' });
    return { ok: true, settings: mergedSettings, maintenanceSynced };
  }

  // Admin Brand Logo (Firestore-first parity with Express)
  if (cleanPath === '/api/admin/logo' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const raw = body?.custom_logo_url !== undefined ? body.custom_logo_url : body?.logoUrl;
    if (raw === undefined || raw === null || typeof raw !== 'string') {
      throw Object.assign(new Error('সঠিক লোগো URL বা ছবি প্রদান করুন।'), { status: 400 });
    }
    const logoUrl = raw.trim();
    const isSafeLogo =
      logoUrl === '' ||
      (logoUrl.length <= 700000 &&
        (/^https?:\/\/[^\s<>"']+$/i.test(logoUrl) ||
          /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(logoUrl)));
    if (!isSafeLogo) {
      throw Object.assign(
        new Error('অননুমোদিত লোগো ফরম্যাট বা অতিরিক্ত বড় ফাইল। শুধুমাত্র PNG/JPG/WEBP/GIF ছবি বা https:// লিংক দিন।'),
        { status: 400 }
      );
    }
    const mergedSettings: Record<string, string> = { ...(await loadMergedAppSettings(true)) };
    mergedSettings.custom_logo_url = logoUrl;
    mergedSettings.config_version = String(Date.now());
    const syncRes = await syncAppSettingsToFirestore(mergedSettings);
    if (!syncRes.ok) {
      throw Object.assign(
        new Error(syncRes.error || 'Firebase Firestore-এ লোগো সংরক্ষণ ব্যর্থ হয়েছে।'),
        { status: 403 }
      );
    }
    const products = await loadSortedProducts();
    await saveConfigSnapshotToFirestore({
      settings: mergedSettings,
      products,
      summaryBn: logoUrl ? 'লোগো আপডেট' : 'লোগো রিসেট',
      createdBy: cur.email || 'Admin',
    });
    invalidateFirebaseReadCaches({ settings: true, overview: true, snapshots: true, uid: 'all' });
    return { ok: true, logoUrl, custom_logo_url: logoUrl, settings: mergedSettings };
  }

  // Admin Config Versions & Rollback
  if (cleanPath === '/api/admin/config-versions' && method === 'GET') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const versions = await fetchConfigSnapshotsFromFirestore();
    return { versions };
  }

  if (cleanPath.startsWith('/api/admin/config-versions/') && cleanPath.endsWith('/rollback') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const versionId = decodeURIComponent(cleanPath.split('/')[4] || '').trim();
    const resRollback = await rollbackConfigSnapshotInFirestore(versionId);
    if (!resRollback) {
      throw Object.assign(new Error('নির্বাচিত ভার্সন স্ন্যাপশট পাওয়া যায়নি।'), { status: 404 });
    }
    invalidateFirebaseReadCaches({ settings: true, products: true, overview: true, snapshots: true, uid: 'all' });
    return {
      ok: true,
      settings: resRollback.settings,
      products: resRollback.products,
      message: `ভার্সন ${versionId}-এ সফলভাবে রোলব্যাক সম্পন্ন হয়েছে!`,
    };
  }

  // Admin Payment Channels (Full action Parity with Express: add/edit/toggle/primary/delete/bulk_save/set_mode/toggle_channel)
  if (cleanPath === '/api/admin/payment-channels' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }

    const { channel, action, id, number, label, account_type, enabled, isPrimary, mode, entries } = body || {};
    const mergedSettings: Record<string, string> = { ...(await loadMergedAppSettings(true)) };
    const normalizeAccountType = (v: unknown): MerchantAccountType =>
      v === 'agent' || v === 'payment' ? v : 'personal';

    const normalizeMerchantNum = (raw: unknown): string | null => {
      const cleaned = String(raw || '').trim();
      if (!cleaned) return null;
      const bd = normalizeBdPhoneClient(cleaned);
      if (bd) return bd;
      const digits = cleaned.replace(/[\s-]/g, '');
      return /^\d{5,16}$/.test(digits) ? digits : null;
    };

    const parseChannelEntries = (ch: 'bkash' | 'nagad'): MerchantEntry[] => {
      try {
        const parsed = JSON.parse(mergedSettings[`${ch}_merchants_config`] || '[]');
        if (Array.isArray(parsed)) {
          return parsed
            .map((e: any, idx: number) => ({
              id: String(e?.id || `${ch}-${idx + 1}`),
              number: String(e?.number || '').trim(),
              label: e?.label ? String(e.label).trim() : '',
              account_type: normalizeAccountType(e?.account_type),
              enabled: e?.enabled !== false,
              isPrimary: Boolean(e?.isPrimary),
            }))
            .filter((e) => e.number.length > 0);
        }
      } catch {
        // ignore
      }
      return [];
    };

    const writeChannelEntries = (ch: 'bkash' | 'nagad', list: MerchantEntry[]) => {
      const active = list.filter((e) => e.enabled);
      let normalized = list;
      if (active.length > 0 && !active.some((e) => e.isPrimary)) {
        const firstActiveId = active[0].id;
        normalized = list.map((e) => ({ ...e, isPrimary: e.id === firstActiveId }));
      }
      mergedSettings[`${ch}_merchants_config`] = JSON.stringify(normalized);
      mergedSettings[`${ch}_merchants_list`] = JSON.stringify(normalized.map((e) => e.number));
      const primary = normalized.find((e) => e.enabled && e.isPrimary) || normalized.find((e) => e.enabled) || normalized[0];
      mergedSettings[`${ch}_merchant`] = primary?.number || '';
      return normalized;
    };

    let resultEntries: MerchantEntry[] = [];
    let summaryLabel = 'পেমেন্ট চ্যানেল আপডেট';

    if (action && ['bkash', 'nagad'].includes(channel)) {
      const ch = channel as 'bkash' | 'nagad';
      const current = parseChannelEntries(ch);

      if (action === 'toggle_channel') {
        mergedSettings[`${ch}_enabled`] = enabled ? 'true' : 'false';
        resultEntries = current;
        summaryLabel = `${ch.toUpperCase()} চ্যানেল ${enabled ? 'চালু' : 'বন্ধ'}`;
      } else if (action === 'set_mode') {
        const nextMode = mode === 'primary' ? 'primary' : 'rotate';
        mergedSettings[`${ch}_selection_mode`] = nextMode;
        resultEntries = current;
        summaryLabel = `${ch.toUpperCase()} নম্বর নির্বাচন পদ্ধতি (${nextMode})`;
      } else if (action === 'add_number') {
        const cleanNum = normalizeMerchantNum(number);
        if (!cleanNum) {
          throw Object.assign(new Error('সঠিক ১১ সংখ্যার মোবাইল বা বৈধ মার্চেন্ট নম্বর দিন।'), { status: 400 });
        }
        if (current.some((e) => e.number === cleanNum)) {
          throw Object.assign(new Error('এই নম্বরটি ইতিমধ্যে তালিকায় রয়েছে।'), { status: 409 });
        }
        const nextEntry: MerchantEntry = {
          id: `${ch}-${Date.now().toString(36)}`,
          number: cleanNum,
          label: String(label || '').trim(),
          account_type: normalizeAccountType(account_type),
          enabled: enabled !== false,
          isPrimary: Boolean(isPrimary) || current.length === 0,
        };
        const updated = nextEntry.isPrimary
          ? [...current.map((e) => ({ ...e, isPrimary: false })), nextEntry]
          : [...current, nextEntry];
        resultEntries = writeChannelEntries(ch, updated);
        summaryLabel = `${ch.toUpperCase()} নম্বর যোগ (${cleanNum})`;
      } else if (action === 'edit_number') {
        const idx = current.findIndex((e) => e.id === String(id || ''));
        if (idx === -1) throw Object.assign(new Error('নম্বরটি খুঁজে পাওয়া যায়নি।'), { status: 404 });
        const nextNum = number !== undefined ? normalizeMerchantNum(number) : current[idx].number;
        if (!nextNum) {
          throw Object.assign(new Error('সঠিক ১১ সংখ্যার মোবাইল বা বৈধ মার্চেন্ট নম্বর দিন।'), { status: 400 });
        }
        if (current.some((e, i) => i !== idx && e.number === nextNum)) {
          throw Object.assign(new Error('এই নম্বরটি ইতিমধ্যে অন্য এন্ট্রিতে রয়েছে।'), { status: 409 });
        }
        const makePrimary = isPrimary !== undefined ? Boolean(isPrimary) : Boolean(current[idx].isPrimary);
        const updated = current.map((e, i) => {
          if (i === idx) {
            return {
              ...e,
              number: nextNum,
              label: label !== undefined ? String(label).trim() : e.label,
              account_type: account_type !== undefined ? normalizeAccountType(account_type) : normalizeAccountType(e.account_type),
              enabled: enabled !== undefined ? Boolean(enabled) : e.enabled,
              isPrimary: makePrimary,
            };
          }
          return makePrimary ? { ...e, isPrimary: false } : e;
        });
        resultEntries = writeChannelEntries(ch, updated);
        summaryLabel = `${ch.toUpperCase()} নম্বর পরিবর্তন (${nextNum})`;
      } else if (action === 'set_account_type') {
        const idx = current.findIndex((e) => e.id === String(id || ''));
        if (idx === -1) throw Object.assign(new Error('নম্বরটি খুঁজে পাওয়া যায়নি।'), { status: 404 });
        const nextType = normalizeAccountType(account_type);
        const updated = current.map((e, i) => (i === idx ? { ...e, account_type: nextType } : e));
        resultEntries = writeChannelEntries(ch, updated);
        summaryLabel = `${ch.toUpperCase()} নম্বর ধরন (${nextType})`;
      } else if (action === 'toggle_number') {
        const idx = current.findIndex((e) => e.id === String(id || ''));
        if (idx === -1) throw Object.assign(new Error('নম্বরটি খুঁজে পাওয়া যায়নি।'), { status: 404 });
        const updated = current.map((e, i) => (i === idx ? { ...e, enabled: Boolean(enabled) } : e));
        resultEntries = writeChannelEntries(ch, updated);
        summaryLabel = `${ch.toUpperCase()} নম্বর টগল (${current[idx].number})`;
      } else if (action === 'set_primary') {
        const target = current.find((e) => e.id === String(id || ''));
        if (!target) throw Object.assign(new Error('নম্বরটি খুঁজে পাওয়া যায়নি।'), { status: 404 });
        const updated = current.map((e) => ({
          ...e,
          enabled: e.id === target.id ? true : e.enabled,
          isPrimary: e.id === target.id,
        }));
        resultEntries = writeChannelEntries(ch, updated);
        summaryLabel = `${ch.toUpperCase()} প্রাইমারি নির্ধারণ (${target.number})`;
      } else if (action === 'delete_number') {
        const target = current.find((e) => e.id === String(id || ''));
        if (!target) throw Object.assign(new Error('নম্বরটি খুঁজে পাওয়া যায়নি।'), { status: 404 });
        resultEntries = writeChannelEntries(ch, current.filter((e) => e.id !== target.id));
        summaryLabel = `${ch.toUpperCase()} নম্বর অপসারণ (${target.number})`;
      } else if (action === 'bulk_save' && Array.isArray(entries)) {
        if (enabled !== undefined) mergedSettings[`${ch}_enabled`] = enabled ? 'true' : 'false';
        if (mode !== undefined) mergedSettings[`${ch}_selection_mode`] = mode === 'primary' ? 'primary' : 'rotate';
        const normalizedList: MerchantEntry[] = [];
        for (const item of entries) {
          const num = normalizeMerchantNum(item?.number);
          if (!num) continue;
          normalizedList.push({
            id: String(item?.id || `${ch}-${normalizedList.length + 1}`),
            number: num,
            label: String(item?.label || '').trim(),
            account_type: normalizeAccountType(item?.account_type),
            enabled: item?.enabled !== false,
            isPrimary: Boolean(item?.isPrimary),
          });
        }
        resultEntries = writeChannelEntries(ch, normalizedList);
        summaryLabel = `${ch.toUpperCase()} বাল্ক পেমেন্ট নম্বর আপডেট`;
      } else {
        throw Object.assign(new Error('অবৈধ পেমেন্ট চ্যানেল অ্যাকশন।'), { status: 400 });
      }
    } else {
      for (const [k, v] of Object.entries(body || {})) {
        if (v === undefined || v === null) continue;
        mergedSettings[k] = typeof v === 'string' ? v : JSON.stringify(v);
      }
    }

    mergedSettings.config_version = String(Date.now());
    const products = await loadSortedProducts();
    const [paySyncRes, appSyncRes] = await Promise.all([
      syncPaymentChannelsToFirestore(mergedSettings),
      syncAppSettingsToFirestore(mergedSettings),
    ]);
    if (!paySyncRes.ok) {
      throw Object.assign(
        new Error(paySyncRes.error || 'Firebase Firestore-এ পেমেন্ট চ্যানেল সংরক্ষণ ব্যর্থ হয়েছে।'),
        { status: 403 }
      );
    }
    if (!appSyncRes.ok) {
      throw Object.assign(
        new Error(appSyncRes.error || 'Firebase Firestore-এ সেটিংস ভার্সন সংরক্ষণ ব্যর্থ হয়েছে।'),
        { status: 403 }
      );
    }
    invalidateFirebaseReadCaches({ settings: true, overview: true, snapshots: true });
    await saveConfigSnapshotToFirestore({
      settings: mergedSettings,
      products,
      summaryBn: summaryLabel,
      createdBy: cur.email || 'Admin',
    });
    return { ok: true, entries: resultEntries, settings: mergedSettings };
  }

  // Admin Products (POST create, PATCH update, DELETE delete)
  const parseOptTierBonus = (val: unknown): number | null => {
    if (val === undefined || val === null || String(val).trim() === '') return null;
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(Math.min(1000000, n) * 100) / 100;
  };

  if (cleanPath === '/api/admin/products' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const existingList = await loadSortedProducts(true);
    const cleanNameBn = String(body.name_bn || '').trim();
    if (cleanNameBn.length < 2) {
      throw Object.assign(new Error('পণ্যের সঠিক বাংলা নাম দিন।'), { status: 400 });
    }
    const nextPrice = Number(body.price);
    if (!Number.isFinite(nextPrice) || nextPrice < 1080 || nextPrice > 134000) {
      throw Object.assign(new Error('পণ্যের মূল্য অবশ্যই ৳১,০৮০ থেকে ৳১,৩৪,০০০-এর মধ্যে হতে হবে।'), { status: 400 });
    }
    const nextDailyReturn = Number(body.daily_return ?? 0);
    const nextTotalReturn = Number(body.total_return ?? nextDailyReturn);
    const nextStock = Number(body.stock_qty ?? 20);
    if (!Number.isFinite(nextDailyReturn) || nextDailyReturn < 0 || !Number.isFinite(nextTotalReturn) || nextTotalReturn < 0 || !Number.isFinite(nextStock) || nextStock < 0) {
      throw Object.assign(new Error('রিটার্ন ও স্টকের পরিমাণ অবশ্যই সঠিক সংখ্যা (০ বা বেশি) হতে হবে।'), { status: 400 });
    }
    const baseSlug = String(body.name_en || body.slug || `fruit_${Date.now()}`)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    const slug = String(body.slug || `${baseSlug || 'fruit'}-${Date.now().toString().slice(-4)}`).replace(/[^a-zA-Z0-9_-]/g, '-');
    const maxId = existingList.reduce((mx, p) => Math.max(mx, Number(p.id || 0)), 0);
    const newProd: Product = {
      ...STATIC_PRODUCTS[0],
      ...body,
      name_bn: cleanNameBn,
      id: maxId + 1,
      slug,
      price: nextPrice,
      daily_return: nextDailyReturn,
      total_return: nextTotalReturn,
      cycle_days: Math.max(1, Number(body.cycle_days || 1)),
      max_per_user: Math.max(1, Number(body.max_per_user || 5)),
      invite_bonus: Math.max(0, Number(body.invite_bonus || 0)),
      upload_bonus: Math.max(0, Number(body.upload_bonus || 0)),
      tier_b_bonus: parseOptTierBonus(body.tier_b_bonus !== undefined ? body.tier_b_bonus : body.b_bonus),
      tier_c_bonus: parseOptTierBonus(body.tier_c_bonus !== undefined ? body.tier_c_bonus : body.c_bonus),
      tier_d_bonus: parseOptTierBonus(body.tier_d_bonus !== undefined ? body.tier_d_bonus : body.d_bonus),
      stock_qty: Math.floor(nextStock),
      is_active: normalizeProductActiveFlag(body.is_active !== undefined ? body.is_active : body.status !== undefined ? body.status : 1),
      sort_order: Number(body.sort_order ?? 99),
    };
    const resorted = sortAndIndexProducts([...existingList, newProd]);
    const finalProd = resorted.find((p) => p.slug === slug) || newProd;
    const settings = await loadMergedAppSettings(true);
    settings.config_version = String(Date.now());
    const prodSyncRes = await syncAllProductsToFirestore(resorted, true);
    if (!prodSyncRes.ok) {
      throw Object.assign(new Error(prodSyncRes.error || 'Firestore-এ নতুন পণ্য সংরক্ষণ ব্যর্থ হয়েছে।'), { status: 403 });
    }
    await syncAppSettingsToFirestore(settings);
    await saveConfigSnapshotToFirestore({
      settings,
      products: resorted,
      summaryBn: `নতুন পণ্য যোগ: ${finalProd.name_bn}`,
      createdBy: cur.email || 'Admin',
    });
    invalidateFirebaseReadCaches({ products: true, settings: true, overview: true, snapshots: true });
    return { ok: true, product: finalProd, products: resorted };
  }

  if (cleanPath.startsWith('/api/admin/products/') && method === 'PATCH') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const targetIdOrSlug = decodeURIComponent(cleanPath.replace('/api/admin/products/', '')).trim();
    const products = await loadSortedProducts(true);
    const existing = products.find((p) => p.slug === targetIdOrSlug || String(p.id) === targetIdOrSlug);
    if (!existing) {
      throw Object.assign(new Error(`পণ্যটি (${targetIdOrSlug}) Firestore তালিকায় পাওয়া যায়নি।`), { status: 404 });
    }
    if (body.name_bn !== undefined && String(body.name_bn).trim().length < 2) {
      throw Object.assign(new Error('পণ্যের সঠিক বাংলা নাম দিন।'), { status: 400 });
    }
    const nextPrice = body.price !== undefined ? Number(body.price) : existing.price;
    if (!Number.isFinite(nextPrice) || nextPrice < 1080 || nextPrice > 134000) {
      throw Object.assign(new Error('পণ্যের মূল্য অবশ্যই ৳১,০৮০ থেকে ৳১,৩৪,০০০-এর মধ্যে হতে হবে।'), { status: 400 });
    }
    const nextDailyReturn = body.daily_return !== undefined ? Number(body.daily_return) : Number(existing.daily_return);
    const nextTotalReturn = body.total_return !== undefined ? Number(body.total_return) : Number(existing.total_return);
    const nextStock = body.stock_qty !== undefined ? Number(body.stock_qty) : Number(existing.stock_qty);
    if (
      !Number.isFinite(nextDailyReturn) ||
      nextDailyReturn < 0 ||
      !Number.isFinite(nextTotalReturn) ||
      nextTotalReturn < 0 ||
      !Number.isFinite(nextStock) ||
      nextStock < 0
    ) {
      throw Object.assign(new Error('রিটার্ন ও স্টকের পরিমাণ অবশ্যই সঠিক সংখ্যা (০ বা বেশি) হতে হবে।'), { status: 400 });
    }
    const nextAvailabilityStatus =
      nextStock <= 0
        ? 'out_of_stock'
        : body.availability_status ||
          (existing.availability_status === 'out_of_stock' ? 'available' : existing.availability_status);
    const nextActiveFlag =
      body.is_active !== undefined
        ? normalizeProductActiveFlag(body.is_active)
        : body.status !== undefined
        ? normalizeProductActiveFlag(body.status)
        : normalizeProductActiveFlag(existing);
    const updated: Product = {
      ...existing,
      ...body,
      id: Number(existing.id),
      name_bn: body.name_bn !== undefined ? String(body.name_bn).trim() : existing.name_bn,
      slug: existing.slug,
      price: nextPrice,
      daily_return: nextDailyReturn,
      total_return: nextTotalReturn,
      cycle_days: body.cycle_days !== undefined ? Math.max(1, Number(body.cycle_days)) : existing.cycle_days,
      max_per_user: body.max_per_user !== undefined ? Math.max(1, Number(body.max_per_user)) : existing.max_per_user,
      invite_bonus: body.invite_bonus !== undefined ? Math.max(0, Number(body.invite_bonus)) : existing.invite_bonus,
      upload_bonus: body.upload_bonus !== undefined ? Math.max(0, Number(body.upload_bonus)) : existing.upload_bonus,
      tier_b_bonus:
        (body.tier_b_bonus !== undefined ? body.tier_b_bonus : body.b_bonus) !== undefined
          ? parseOptTierBonus(body.tier_b_bonus !== undefined ? body.tier_b_bonus : body.b_bonus)
          : (existing.tier_b_bonus ?? null),
      tier_c_bonus:
        (body.tier_c_bonus !== undefined ? body.tier_c_bonus : body.c_bonus) !== undefined
          ? parseOptTierBonus(body.tier_c_bonus !== undefined ? body.tier_c_bonus : body.c_bonus)
          : (existing.tier_c_bonus ?? null),
      tier_d_bonus:
        (body.tier_d_bonus !== undefined ? body.tier_d_bonus : body.d_bonus) !== undefined
          ? parseOptTierBonus(body.tier_d_bonus !== undefined ? body.tier_d_bonus : body.d_bonus)
          : (existing.tier_d_bonus ?? null),
      stock_qty: Math.floor(nextStock),
      availability_status: nextAvailabilityStatus,
      is_active: nextActiveFlag,
      sort_order: body.sort_order !== undefined ? Number(body.sort_order) : existing.sort_order,
    };
    const replaced = products.map((p) => (p.slug === existing.slug ? updated : p));
    const resorted = sortAndIndexProducts(replaced);
    const finalProd = resorted.find((p) => p.slug === existing.slug) || updated;
    const settings = await loadMergedAppSettings(true);
    settings.config_version = String(Date.now());
    const batchRes = await syncAllProductsToFirestore(resorted, true);
    if (!batchRes.ok) {
      throw Object.assign(new Error(batchRes.error || 'Firestore-এ পণ্য আপডেট ব্যর্থ হয়েছে।'), { status: 403 });
    }
    const singleRes = await syncProductToFirestore(finalProd);
    if (!singleRes.ok) {
      throw Object.assign(new Error(singleRes.error || 'Firestore-এ পণ্য আপডেট ব্যর্থ হয়েছে।'), { status: 403 });
    }
    await syncAppSettingsToFirestore(settings);
    await saveConfigSnapshotToFirestore({
      settings,
      products: resorted,
      summaryBn: `পণ্য আপডেট: ${finalProd.name_bn}`,
      createdBy: cur.email || 'Admin',
    });
    invalidateFirebaseReadCaches({ products: true, settings: true, overview: true, snapshots: true });
    return { ok: true, product: finalProd, products: resorted };
  }

  if (cleanPath.startsWith('/api/admin/products/') && method === 'DELETE') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const targetIdOrSlug = decodeURIComponent(cleanPath.replace('/api/admin/products/', '')).trim();
    if (!targetIdOrSlug) {
      throw Object.assign(new Error('সঠিক পণ্যের আইডি দিন।'), { status: 400 });
    }
    const products = await loadSortedProducts(true);
    const existing = products.find((p) => p.slug === targetIdOrSlug || String(p.id) === targetIdOrSlug);
    if (!existing) {
      throw Object.assign(new Error(`পণ্যটি (${targetIdOrSlug}) Firestore তালিকায় পাওয়া যায়নি।`), { status: 404 });
    }
    const settings = await loadMergedAppSettings(true);
    settings.config_version = String(Date.now());
    const delRes = await deleteProductFromFirestore(existing.slug);
    if (!delRes.ok) {
      throw Object.assign(new Error(delRes.error || 'Firestore থেকে পণ্য মুছে ফেলা ব্যর্থ হয়েছে।'), { status: 403 });
    }
    const remaining = sortAndIndexProducts(products.filter((p) => p.slug !== existing.slug));
    if (remaining.length > 0) {
      const remRes = await syncAllProductsToFirestore(remaining, true);
      if (!remRes.ok) {
        throw Object.assign(new Error(remRes.error || 'Firestore পণ্য তালিকা হালনাগাদ ব্যর্থ হয়েছে।'), { status: 403 });
      }
    }
    await syncAppSettingsToFirestore(settings);
    await saveConfigSnapshotToFirestore({
      settings,
      products: remaining,
      summaryBn: `পণ্য অপসারণ: ${existing.name_bn}`,
      createdBy: cur.email || 'Admin',
    });
    invalidateFirebaseReadCaches({ products: true, settings: true, overview: true, snapshots: true });
    return { ok: true, deleted: true, productSlug: existing.slug, products: remaining };
  }

  // Helper: Resolve Admin target member doc by Firebase UID, phone, member_code, or legacy numeric id
  const resolveAdminMemberDoc = async (rawMemberId: string) => {
    const cleanKey = decodeURIComponent(String(rawMemberId || '')).trim();
    if (!cleanKey) return null;
    const directSnap = await getDoc(doc(db, 'members', cleanKey));
    if (directSnap.exists()) return directSnap;
    const normalizedPhone = normalizeBdPhoneClient(cleanKey) || cleanKey;
    const phoneSnap = await getDoc(doc(db, 'phone_index', normalizedPhone)).catch(() => null);
    if (phoneSnap?.exists()) {
      const uid = String(phoneSnap.data().uid || '');
      if (uid) {
        const byPhoneSnap = await getDoc(doc(db, 'members', uid));
        if (byPhoneSnap.exists()) return byPhoneSnap;
      }
    }
    const byCodeSnap = await getDocs(
      query(collection(db, 'members'), where('member_code', '==', cleanKey), limit(1))
    ).catch(() => null);
    if (byCodeSnap && !byCodeSnap.empty) {
      return byCodeSnap.docs[0];
    }
    const allSnap = await getDocs(query(collection(db, 'members'), limit(500)));
    const idxNum = Number(cleanKey);
    const matched =
      allSnap.docs.find(
        (d) =>
          d.id === cleanKey ||
          String(d.data().id || '') === cleanKey ||
          String(d.data().phone || '') === normalizedPhone ||
          String(d.data().member_code || '') === cleanKey
      ) ||
      (Number.isInteger(idxNum) && idxNum >= 1 ? allSnap.docs[idxNum - 1] : undefined);
    return matched || null;
  };

  // Admin Member Details
  if (cleanPath.startsWith('/api/admin/members/') && cleanPath.endsWith('/details') && method === 'GET') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const rawId = decodeURIComponent(cleanPath.replace('/api/admin/members/', '').replace('/details', '').trim());
    const mSnap = await resolveAdminMemberDoc(rawId);
    if (!mSnap || !mSnap.exists()) {
      throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
    }
    const uid = mSnap.id;
    const member = firestoreMemberToUserProfile(uid, mSnap.data() as Record<string, any>, 1);

    const [paySnap, ordSnap, topOrdSnap, topSnap, wdrSnap, txSnap] = await Promise.all([
      getDocs(query(collection(db, 'payment_accounts'), where('uid', '==', uid), limit(20))).catch(() => null),
      getDocs(query(collection(db, 'members', uid, 'orders'), limit(100))).catch(() => null),
      getDocs(query(collection(db, 'orders'), where('uid', '==', uid), limit(100))).catch(() => null),
      getDocs(query(collection(db, 'topup_requests'), where('uid', '==', uid), limit(50))).catch(() => null),
      getDocs(query(collection(db, 'withdraw_requests'), where('uid', '==', uid), limit(50))).catch(() => null),
      getDocs(query(collection(db, 'transactions'), where('uid', '==', uid), limit(50))).catch(() => null),
    ]);

    const mergedOrdersMap = new Map<string, Record<string, any>>();
    const terminalStatuses = new Set(['completed', 'cancelled', 'refunded', 'missed_window']);
    for (const snap of [ordSnap, topOrdSnap]) {
      if (!snap) continue;
      for (const d of snap.docs) {
        const od = d.data() as Record<string, any>;
        const orderNum = String(od.order_number || d.id).trim();
        if (!orderNum) continue;
        const prev = mergedOrdersMap.get(orderNum);
        if (!prev) {
          mergedOrdersMap.set(orderNum, { ...od, order_number: orderNum });
          continue;
        }
        const prevDays = Number(prev.days_claimed || 0);
        const nextDays = Number(od.days_claimed || 0);
        const prevTerm = terminalStatuses.has(String(prev.status || ''));
        const nextTerm = terminalStatuses.has(String(od.status || ''));
        mergedOrdersMap.set(orderNum, {
          ...(nextDays > prevDays || (nextTerm && !prevTerm) ? od : prev),
          order_number: orderNum,
          days_claimed: Math.max(prevDays, nextDays),
          status: nextTerm ? od.status : prevTerm ? prev.status : (nextDays > prevDays ? od.status : prev.status),
        });
      }
    }

    let normalizedPaymentAccounts: any[] = [];
    if (paySnap && !paySnap.empty) {
      const resolvedPay = await resolveLockedPaymentAccountDocs(paySnap.docs, true);
      if (resolvedPay.selectedDoc && resolvedPay.selectedData) {
        normalizedPaymentAccounts = [
          {
            id: 1,
            docId: resolvedPay.selectedDoc.id,
            ...resolvedPay.selectedData,
            approval_status: 'approved',
            is_primary: 1,
          },
        ];
      }
    }

    return {
      member,
      paymentAccounts: normalizedPaymentAccounts,
      orders: Array.from(mergedOrdersMap.values()).map((od, i) => ({ id: i + 1, ...od })),
      topups: topSnap ? topSnap.docs.map((d, i) => ({ id: i + 1, request_number: d.id, ...d.data() })) : [],
      withdrawals: wdrSnap ? wdrSnap.docs.map((d, i) => ({ id: i + 1, request_number: d.id, ...d.data() })) : [],
      transactions: txSnap ? txSnap.docs.map((d, i) => ({ id: i + 1, tx_number: d.id, ...d.data() })) : [],
      referrals: [],
    };
  }

  // Admin Direct Update Member Payment Account (no approval step needed; immediately locked & active)
  if (cleanPath.startsWith('/api/admin/members/') && cleanPath.endsWith('/payment-account') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const rawId = decodeURIComponent(
      cleanPath.replace('/api/admin/members/', '').replace('/payment-account', '').trim()
    );
    const mSnap = await resolveAdminMemberDoc(rawId);
    if (!mSnap || !mSnap.exists()) {
      throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
    }
    const targetUid = mSnap.id;
    const { method: payMethod, accountHolder, accountNumber } = body || {};
    const cleanMethod: 'bkash' | 'nagad' = payMethod === 'nagad' ? 'nagad' : 'bkash';
    const cleanNum = normalizeBdPhoneClient(accountNumber);
    const cleanHolder = String(accountHolder || '').trim().slice(0, 120);
    if (!cleanNum || cleanHolder.length < 2) {
      throw Object.assign(new Error('সঠিক নাম ও ১১ সংখ্যার বিকাশ/নগদ নম্বর দিন।'), { status: 400 });
    }

    const nowIso = new Date().toISOString();
    const docId = `pa_${targetUid}_${cleanNum}`;
    const [existingPaySnap, oldPcrSnap] = await Promise.all([
      getDocs(query(collection(db, 'payment_accounts'), where('uid', '==', targetUid), limit(30))),
      getDocs(query(collection(db, 'payment_change_requests'), where('uid', '==', targetUid), limit(30))).catch(
        () => null
      ),
    ]);
    const batch = writeBatch(db);
    for (const d of existingPaySnap.docs) {
      if (d.id !== docId) {
        batch.delete(d.ref);
      }
    }
    const targetRef = doc(db, 'payment_accounts', docId);
    const autoCode = generateUniqueId('ACC');
    batch.set(targetRef, {
      docId,
      uid: targetUid,
      method: cleanMethod,
      account_number: cleanNum,
      account_holder: cleanHolder,
      approval_status: 'approved',
      is_primary: true,
      auto_code: autoCode,
      updated_by_admin: cur.uid,
      created_at: nowIso,
      updated_at: nowIso,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    if (oldPcrSnap) {
      for (const pdoc of oldPcrSnap.docs) {
        const pdata = pdoc.data() as Record<string, any>;
        if (pdata.status === 'pending' || pdata.status === 'pending_admin') {
          batch.update(pdoc.ref, {
            status: 'rejected',
            admin_note: 'অ্যাডমিন সরাসরি নতুন পেমেন্ট অ্যাকাউন্ট সেট করেছেন।',
            updated_at: nowIso,
            updatedAt: serverTimestamp(),
          });
        }
      }
    }
    await batch.commit();
    invalidateFirebaseReadCaches({ overview: true, uid: targetUid });
    return {
      ok: true,
      paymentAccount: {
        id: 1,
        docId,
        uid: targetUid,
        method: cleanMethod,
        account_number: cleanNum,
        account_holder: cleanHolder,
        approval_status: 'approved',
        is_primary: 1,
        auto_code: autoCode,
        updated_at: nowIso,
      },
      message: 'সদস্যের পেমেন্ট অ্যাকাউন্ট সরাসরি আপডেট ও লক হয়েছে!',
    };
  }

  // Admin Generate Single-Use Account-Bound OTP for a Member
  if (cleanPath.startsWith('/api/admin/members/') && cleanPath.endsWith('/reset-otp') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const rawId = decodeURIComponent(cleanPath.replace('/api/admin/members/', '').replace('/reset-otp', '').trim());
    const mSnap = await resolveAdminMemberDoc(rawId);
    if (!mSnap || !mSnap.exists()) {
      throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
    }
    const mData = mSnap.data() as Record<string, any>;
    const memPhone = normalizeBdPhoneClient(mData.phone || '');
    if (!memPhone) {
      throw Object.assign(new Error('সদস্যের সঠিক মোবাইল নম্বর পাওয়া যায়নি।'), { status: 400 });
    }
    const rawPurpose = String(body?.purpose || 'admin_password_reset').trim();
    const purpose: 'payment_account_change' | 'password_change' | 'admin_password_reset' =
      rawPurpose === 'payment_account_change'
        ? 'payment_account_change'
        : rawPurpose === 'password_change'
        ? 'password_change'
        : 'admin_password_reset';

    const issued = await issueFirestoreSingleUseOtp({
      uid: mSnap.id,
      phone: memPhone,
      memberCode: String(mData.member_code || ''),
      memberName: String(mData.name || 'সদস্য'),
      purpose,
      approvalStatus: 'admin_issued',
    });
    if ('blockedError' in issued) {
      throw Object.assign(new Error(issued.blockedError), { status: 429 });
    }

    invalidateFirebaseReadCaches({ overview: true, uid: mSnap.id });
    const purposeLabel =
      purpose === 'payment_account_change'
        ? 'বিকাশ/নগদ অ্যাকাউন্ট যোগ ও পরিবর্তন'
        : purpose === 'password_change'
        ? 'লগইনের পর পাসওয়ার্ড পরিবর্তন'
        : 'পাসওয়ার্ড ভুলে যাওয়ার রিসেট (Forgot Password)';

    return {
      ok: true,
      uid: mSnap.id,
      otpId: issued.otpId,
      otpCode: issued.otpCode,
      purpose,
      expiresAt: issued.expiresAt,
      expiryMinutes: issued.expiryMinutes,
      memberName: String(mData.name || 'সদস্য'),
      memberPhone: memPhone,
      memberCode: String(mData.member_code || ''),
      message: `${String(mData.name || 'সদস্য')} (${memPhone})-এর ${purposeLabel}-এর জন্য একবারের OTP তৈরি হয়েছে (মেয়াদ ${issued.expiryMinutes} মিনিট)। এটি একবারই ব্যবহারযোগ্য।`,
    };
  }

  // Admin Revoke Active OTP
  if (cleanPath.startsWith('/api/admin/otps/') && cleanPath.endsWith('/revoke') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const otpId = decodeURIComponent(cleanPath.replace('/api/admin/otps/', '').replace('/revoke', '').trim());
    if (!otpId) {
      throw Object.assign(new Error('OTP আইডি পাওয়া যায়নি।'), { status: 400 });
    }
    const otpRef = doc(db, 'otps', otpId);
    const otpSnap = await getDoc(otpRef);
    if (!otpSnap.exists()) {
      throw Object.assign(new Error('OTP পাওয়া যায়নি।'), { status: 404 });
    }
    const od = otpSnap.data() as Record<string, any>;
    if (od.used_at || od.revoked_at) {
      throw Object.assign(new Error('এই OTP ইতিমধ্যে ব্যবহৃত অথবা বাতিল হয়েছে।'), { status: 400 });
    }
    const nowIso = new Date().toISOString();
    await updateDoc(otpRef, { revoked_at: nowIso });
    if (od.purpose === 'admin_password_reset' && od.phone) {
      const slotRef = doc(db, 'forgot_otp_slots', String(od.phone));
      const slotSnap = await getDoc(slotRef).catch(() => null);
      if (slotSnap?.exists() && slotSnap.data().otpId === otpId) {
        await updateDoc(slotRef, {
          revoked_at: nowIso,
          updated_at: nowIso,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
    }
    invalidateFirebaseReadCaches({ overview: true });
    return { ok: true, phone: od.phone ? String(od.phone) : null };
  }

  // Admin Decide on Payment Account Change Request
  if (cleanPath.startsWith('/api/admin/payment-changes/') && cleanPath.endsWith('/decide') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const pcId = decodeURIComponent(cleanPath.replace('/api/admin/payment-changes/', '').replace('/decide', '').trim());
    if (!pcId) {
      throw Object.assign(new Error('পেমেন্ট পরিবর্তন আইডি পাওয়া যায়নি।'), { status: 400 });
    }
    const { decision, adminNote } = body || {};
    if (!['approved', 'rejected'].includes(decision)) {
      throw Object.assign(new Error('সঠিক সিদ্ধান্ত দিন (approved বা rejected)।'), { status: 400 });
    }
    const pcrRef = doc(db, 'payment_change_requests', pcId);
    const pcrSnap = await getDoc(pcrRef);
    if (!pcrSnap.exists()) {
      throw Object.assign(new Error('পেমেন্ট পরিবর্তনের আবেদন পাওয়া যায়নি।'), { status: 404 });
    }
    const pcrData = pcrSnap.data() as Record<string, any>;
    const targetUid = pcrData.uid;
    const cleanNum = pcrData.account_number;
    const nowIso = new Date().toISOString();

    if (decision === 'approved') {
      const paDocId = `pa_${targetUid}_${cleanNum}`;
      const paRef = doc(db, 'payment_accounts', paDocId);
      const batch = writeBatch(db);
      batch.update(pcrRef, {
        status: 'approved',
        admin_note: adminNote || 'অ্যাডমিন কর্তৃক অনুমোদিত',
        updated_at: nowIso,
        updatedAt: serverTimestamp(),
      });
      batch.set(
        paRef,
        {
          docId: paDocId,
          uid: targetUid,
          method: pcrData.method || 'bkash',
          account_number: cleanNum,
          account_holder: pcrData.account_holder || '',
          approval_status: 'approved',
          is_primary: true,
          auto_code: pcrData.auto_code || generateUniqueId('ACC'),
          created_at: pcrData.created_at || nowIso,
          updated_at: nowIso,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      await batch.commit();
      invalidateFirebaseReadCaches({ overview: true, uid: targetUid });
      return { ok: true, message: 'পেমেন্ট পরিবর্তনের আবেদন সফলভাবে অনুমোদিত হয়েছে।' };
    } else {
      await updateDoc(pcrRef, {
        status: 'rejected',
        admin_note: adminNote || 'অ্যাডমিন কর্তৃক বাতিল',
        updated_at: nowIso,
        updatedAt: serverTimestamp(),
      });
      invalidateFirebaseReadCaches({ overview: true, uid: targetUid });
      return { ok: true, message: 'পেমেন্ট পরিবর্তনের আবেদন বাতিল করা হয়েছে।' };
    }
  }

  // Admin Forgot-OTP Sync (forwards to Express server so pre-login forgot-password verification works)
  if (cleanPath === '/api/admin/forgot-otp/sync' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const bases = await resolveExpressSyncBaseUrls();
    const idToken = await cur.getIdToken().catch(() => '');
    for (const base of bases) {
      try {
        const resp = await fetch(`${base}/api/admin/forgot-otp/sync`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'FRUVELLA',
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
          },
          body: JSON.stringify(body || {}),
        });
        const data = await resp.json().catch(() => null);
        if (resp.ok && data) return data;
        if (data?.error) {
          throw Object.assign(new Error(data.error), { status: resp.status });
        }
      } catch (err: any) {
        if (err?.status && err.status < 500) throw err;
      }
    }
    throw Object.assign(
      new Error('পাসওয়ার্ড রিসেট OTP মূল সার্ভারে সিঙ্ক করা যায়নি। মূল সার্ভার সংযোগ পরীক্ষা করুন।'),
      { status: 503 }
    );
  }

  // Admin Member Direct Debit (Deduct balance + mandatory member popup notice)
  if (cleanPath.startsWith('/api/admin/members/') && cleanPath.endsWith('/debit') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const rawId = decodeURIComponent(cleanPath.replace('/api/admin/members/', '').replace('/debit', '').trim());
    const mSnap = await resolveAdminMemberDoc(rawId);
    if (!mSnap || !mSnap.exists()) {
      throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
    }
    const { amount, walletType = 'wallet_balance' } = body || {};
    const deductAmt = Math.round(Number(amount) * 100) / 100;
    if (!Number.isFinite(deductAmt) || deductAmt <= 0) {
      throw Object.assign(new Error('কাটার জন্য শূন্যের চেয়ে বড় সঠিক টাকার পরিমাণ লিখুন।'), { status: 400 });
    }
    if (!['wallet_balance', 'topup_wallet_balance'].includes(walletType)) {
      throw Object.assign(new Error('সঠিক ওয়ালেট নির্বাচন করুন।'), { status: 400 });
    }
    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const txNum = `DBT_${Date.now()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const notifId = `notif_debit_${txNum}`;
    let beforeBal = 0;
    let afterBal = 0;
    let noticeOutput = buildAdminDebitNotice({
      walletType: walletType as 'wallet_balance' | 'topup_wallet_balance',
      amount: deductAmt,
      beforeBalance: 0,
      afterBalance: 0,
      now: nowDate,
    });

    await runTransaction(db, async (tx) => {
      const freshSnap = await tx.get(mSnap.ref);
      if (!freshSnap.exists()) {
        throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
      }
      beforeBal = Math.round(Number(freshSnap.data()[walletType] || 0) * 100) / 100;
      if (deductAmt > beforeBal) {
        const wLabel = walletType === 'topup_wallet_balance' ? 'টপআপ' : 'ওয়ালেট';
        throw Object.assign(
          new Error(`সদস্যের ${wLabel} ব্যালেন্সে পর্যাপ্ত টাকা নেই (বর্তমান ব্যালেন্স: ৳${beforeBal})।`),
          { status: 400 }
        );
      }
      afterBal = Math.max(0, Math.round((beforeBal - deductAmt) * 100) / 100);
      noticeOutput = buildAdminDebitNotice({
        walletType: walletType as 'wallet_balance' | 'topup_wallet_balance',
        amount: deductAmt,
        beforeBalance: beforeBal,
        afterBalance: afterBal,
        now: nowDate,
      });

      tx.update(mSnap.ref, { [walletType]: afterBal, updatedAt: serverTimestamp() });
      tx.set(doc(db, 'transactions', txNum), {
        tx_number: txNum,
        uid: mSnap.id,
        type: 'admin_debit',
        amount: -deductAmt,
        balance_after: afterBal,
        status: 'completed',
        reference_id: txNum,
        wallet_type: walletType,
        description_bn: noticeOutput.bodyBn,
        created_at: nowIso,
        createdAt: serverTimestamp(),
      });
      tx.set(doc(db, 'notifications', notifId), {
        uid: mSnap.id,
        title_bn: noticeOutput.titleBn,
        body_bn: noticeOutput.bodyBn,
        category: 'debit_notice',
        requires_ack: true,
        is_read: 0,
        deduct_meta: {
          walletType,
          walletLabel: noticeOutput.walletLabel,
          amount: deductAmt,
          beforeBalance: beforeBal,
          afterBalance: afterBal,
          dateTimeBn: noticeOutput.dateTimeBn,
          txNumber: txNum,
        },
        created_at: nowIso,
        createdAt: serverTimestamp(),
      });
    });

    const verifiedSnap = await getDoc(mSnap.ref);
    invalidateFirebaseReadCaches({ overview: true, uid: mSnap.id });
    return {
      ok: true,
      balanceBefore: beforeBal,
      balanceAfter: verifiedSnap.exists() ? Number(verifiedSnap.data()[walletType] || afterBal) : afterBal,
      walletType,
      deductedAmount: deductAmt,
      transaction: {
        tx_number: txNum,
        type: 'admin_debit',
        amount: -deductAmt,
        balance_after: afterBal,
        status: 'completed',
        reference_id: txNum,
        description_bn: noticeOutput.bodyBn,
        created_at: nowIso,
      },
      notification: {
        id: notifId,
        doc_id: notifId,
        title_bn: noticeOutput.titleBn,
        body_bn: noticeOutput.bodyBn,
        category: 'debit_notice',
        requires_ack: true,
        is_read: 0,
        deduct_meta: {
          walletType,
          walletLabel: noticeOutput.walletLabel,
          amount: deductAmt,
          beforeBalance: beforeBal,
          afterBalance: afterBal,
          dateTimeBn: noticeOutput.dateTimeBn,
          txNumber: txNum,
        },
        created_at: nowIso,
      },
      member: verifiedSnap.exists()
        ? {
            firebase_uid: mSnap.id,
            wallet_balance: Number(verifiedSnap.data().wallet_balance || 0),
            topup_wallet_balance: Number(verifiedSnap.data().topup_wallet_balance || 0),
          }
        : null,
      message: `${noticeOutput.walletLabel} ব্যালেন্স থেকে ৳${noticeOutput.amountFormatted} সফলভাবে কাটা হয়েছে এবং সদস্যকে বাধ্যতামূলক নোটিশ পাঠানো হয়েছে।`,
    };
  }

  // Admin Member Credit / Adjust Balance
  if (cleanPath.startsWith('/api/admin/members/') && cleanPath.endsWith('/credit') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const rawId = decodeURIComponent(cleanPath.replace('/api/admin/members/', '').replace('/credit', '').trim());
    const mSnap = await resolveAdminMemberDoc(rawId);
    if (!mSnap || !mSnap.exists()) {
      throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
    }
    const { amount, walletType = 'wallet_balance', note } = body || {};
    const creditAmt = Number(amount);
    if (!Number.isFinite(creditAmt) || creditAmt === 0) {
      throw Object.assign(new Error('সঠিক টাকার পরিমাণ লিখুন।'), { status: 400 });
    }
    if (!['wallet_balance', 'topup_wallet_balance'].includes(walletType)) {
      throw Object.assign(new Error('সঠিক ওয়ালেট নির্বাচন করুন।'), { status: 400 });
    }
    const nowDate = new Date();
    const nowIso = nowDate.toISOString();
    const txNum = `ADM_${Date.now()}`;
    let nextVal = 0;
    let debitNotifObj: any = null;
    let debitDescBn = '';
    await runTransaction(db, async (tx) => {
      const freshSnap = await tx.get(mSnap.ref);
      if (!freshSnap.exists()) {
        throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
      }
      const curVal = Math.round(Number(freshSnap.data()[walletType] || 0) * 100) / 100;
      if (creditAmt < 0 && Math.abs(creditAmt) > curVal) {
        const wLabel = walletType === 'topup_wallet_balance' ? 'টপআপ' : 'ওয়ালেট';
        throw Object.assign(
          new Error(`সদস্যের ${wLabel} ব্যালেন্সে পর্যাপ্ত টাকা নেই (বর্তমান ব্যালেন্স: ৳${curVal})।`),
          { status: 400 }
        );
      }
      nextVal = Math.max(0, Math.round((curVal + creditAmt) * 100) / 100);
      tx.update(mSnap.ref, { [walletType]: nextVal, updatedAt: serverTimestamp() });
      if (creditAmt < 0) {
        const noticeOut = buildAdminDebitNotice({
          walletType: walletType as 'wallet_balance' | 'topup_wallet_balance',
          amount: Math.abs(creditAmt),
          beforeBalance: curVal,
          afterBalance: nextVal,
          now: nowDate,
        });
        debitDescBn = noticeOut.bodyBn;
        const notifId = `notif_debit_${txNum}`;
        debitNotifObj = {
          id: notifId,
          doc_id: notifId,
          title_bn: noticeOut.titleBn,
          body_bn: noticeOut.bodyBn,
          category: 'debit_notice',
          requires_ack: true,
          is_read: 0,
          deduct_meta: {
            walletType,
            walletLabel: noticeOut.walletLabel,
            amount: Math.abs(creditAmt),
            beforeBalance: curVal,
            afterBalance: nextVal,
            dateTimeBn: noticeOut.dateTimeBn,
            txNumber: txNum,
          },
          created_at: nowIso,
        };
        tx.set(doc(db, 'notifications', notifId), {
          uid: mSnap.id,
          ...debitNotifObj,
          createdAt: serverTimestamp(),
        });
      }
      tx.set(doc(db, 'transactions', txNum), {
        tx_number: txNum,
        uid: mSnap.id,
        type: creditAmt > 0 ? 'admin_credit' : 'admin_debit',
        amount: creditAmt,
        balance_after: nextVal,
        status: 'completed',
        reference_id: txNum,
        description_bn:
          creditAmt < 0
            ? debitDescBn
            : String(note || `অ্যাডমিন সমন্বয় (${walletType === 'topup_wallet_balance' ? 'টপআপ ওয়ালেট' : 'মূল ওয়ালেট'})`).slice(0, 200),
        created_at: nowIso,
        createdAt: serverTimestamp(),
      });
    });
    const verifiedSnap = await getDoc(mSnap.ref);
    if (!verifiedSnap.exists()) {
      throw Object.assign(new Error('ব্যর্থ হয়েছে, আবার চেষ্টা করুন।'), { status: 500 });
    }
    nextVal = Number(verifiedSnap.data()[walletType] || nextVal);
    invalidateFirebaseReadCaches({ overview: true, uid: mSnap.id });
    return {
      ok: true,
      balance: nextVal,
      ...(debitNotifObj ? { notification: debitNotifObj } : {}),
      member: {
        firebase_uid: mSnap.id,
        wallet_balance: Number(verifiedSnap.data().wallet_balance || 0),
        topup_wallet_balance: Number(verifiedSnap.data().topup_wallet_balance || 0),
      },
    };
  }

  // Admin Member Status Update
  if (cleanPath.startsWith('/api/admin/members/') && cleanPath.endsWith('/status') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const rawId = decodeURIComponent(cleanPath.replace('/api/admin/members/', '').replace('/status', '').trim());
    const mSnap = await resolveAdminMemberDoc(rawId);
    if (!mSnap || !mSnap.exists()) {
      throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
    }
    const nextStatus = body?.status === 'suspended' ? 'suspended' : 'active';
    const nextReason =
      nextStatus === 'suspended'
        ? String(body?.reason || 'অ্যাডমিন কর্তৃক স্থগিত').slice(0, 300)
        : '';
    const updates: Record<string, any> = {
      status: nextStatus,
      suspension_reason: nextReason,
      updatedAt: serverTimestamp(),
    };
    await updateDoc(mSnap.ref, updates);
    const verifiedStatusSnap = await getDoc(mSnap.ref);
    if (!verifiedStatusSnap.exists() || verifiedStatusSnap.data()?.status !== nextStatus) {
      console.error('[FRUVELLA Firestore Error] Member status read-back mismatch:', mSnap.id, nextStatus);
      throw Object.assign(new Error('ব্যর্থ হয়েছে, আবার চেষ্টা করুন।'), { status: 500 });
    }
    invalidateFirebaseReadCaches({ overview: true, uid: mSnap.id });
    return {
      ok: true,
      member: {
        firebase_uid: mSnap.id,
        status: nextStatus,
        suspension_reason: nextReason,
      },
    };
  }

  // Admin Member Unlock Login
  if (cleanPath.startsWith('/api/admin/members/') && cleanPath.endsWith('/unlock-login') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const rawId = decodeURIComponent(cleanPath.replace('/api/admin/members/', '').replace('/unlock-login', '').trim());
    const mSnap = await resolveAdminMemberDoc(rawId);
    if (!mSnap || !mSnap.exists()) {
      throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
    }
    await updateDoc(mSnap.ref, {
      status: 'active',
      suspension_reason: '',
      failed_login_attempts: 0,
      locked_until: null,
      updatedAt: serverTimestamp(),
    });
    invalidateFirebaseReadCaches({ overview: true, uid: mSnap.id });
    return {
      ok: true,
      member: {
        firebase_uid: mSnap.id,
        status: 'active',
      },
    };
  }

  // Admin Member Edit Fields (PATCH /api/admin/members/:id)
  if (/^\/api\/admin\/members\/[^/]+$/.test(cleanPath) && method === 'PATCH') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const rawId = decodeURIComponent(cleanPath.replace('/api/admin/members/', '').trim());
    const mSnap = await resolveAdminMemberDoc(rawId);
    if (!mSnap || !mSnap.exists()) {
      throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
    }
    const updates: Record<string, any> = { updatedAt: serverTimestamp() };
    if (body?.name !== undefined && String(body.name).trim()) {
      updates.name = String(body.name).trim().slice(0, 120);
    }
    if (body?.phone !== undefined && String(body.phone).trim()) {
      const normP = normalizeBdPhoneClient(body.phone) || String(body.phone).trim();
      updates.phone = normP;
    }
    const existingMemberData = mSnap.data() as Record<string, any>;
    if (body?.wallet_balance !== undefined && Number.isFinite(Number(body.wallet_balance))) {
      const nextWallet = Math.round(Number(body.wallet_balance) * 100) / 100;
      const curWallet = Math.round(Number(existingMemberData.wallet_balance || 0) * 100) / 100;
      if (Math.abs(nextWallet - curWallet) > 0.001) {
        throw Object.assign(
          new Error('হিস্ট্রি ছাড়া সরাসরি ব্যালেন্স পরিবর্তন বন্ধ। অনুগ্রহ করে ক্রেডিট বা ডেবিট বাটন ব্যবহার করুন।'),
          { status: 400 }
        );
      }
    }
    if (body?.topup_wallet_balance !== undefined && Number.isFinite(Number(body.topup_wallet_balance))) {
      const nextTopup = Math.round(Number(body.topup_wallet_balance) * 100) / 100;
      const curTopup = Math.round(Number(existingMemberData.topup_wallet_balance || 0) * 100) / 100;
      if (Math.abs(nextTopup - curTopup) > 0.001) {
        throw Object.assign(
          new Error('হিস্ট্রি ছাড়া সরাসরি ব্যালেন্স পরিবর্তন বন্ধ। অনুগ্রহ করে ক্রেডিট বা ডেবিট বাটন ব্যবহার করুন।'),
          { status: 400 }
        );
      }
    }
    await updateDoc(mSnap.ref, updates);
    const verifiedEditSnap = await getDoc(mSnap.ref);
    if (!verifiedEditSnap.exists()) {
      throw Object.assign(new Error('ব্যর্থ হয়েছে, আবার চেষ্টা করুন।'), { status: 500 });
    }
    invalidateFirebaseReadCaches({ overview: true, uid: mSnap.id });
    return {
      ok: true,
      member: firestoreMemberToUserProfile(mSnap.id, verifiedEditSnap.data() as Record<string, any>, 1),
    };
  }

  // Admin Wipe ALL Members Except Primary Admin (Requires "DELETE ALL MEMBERS")
  if (cleanPath === '/api/admin/members/wipe-all' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    if (String(body?.confirmText || '').trim() !== 'DELETE ALL MEMBERS') {
      throw Object.assign(new Error('নিশ্চিত করতে হুবহু "DELETE ALL MEMBERS" লিখুন।'), { status: 400 });
    }
    const wipeRes = await wipeAllMembersFromFirestoreByAdmin();
    if (!wipeRes.ok) {
      throw Object.assign(
        new Error(wipeRes.error || 'Firebase Firestore থেকে সব সদস্য ডিলিট করা যায়নি।'),
        { status: 403 }
      );
    }
    return {
      ok: true,
      deletedCount: wipeRes.deletedMembersCount || 0,
      skippedAdminsCount: wipeRes.skippedAdminsCount || 0,
      message: `অ্যাডমিন বাদে মোট ${wipeRes.deletedMembersCount || 0} জন সদস্য ও তাদের সমস্ত ডাটা চিরতরে ডিলিট করা হয়েছে।`,
    };
  }

  // Admin Member Account Complete Delete (Requires member phone confirmation)
  // Admin Deleted Members List
  if (cleanPath === '/api/admin/deleted-members' && method === 'GET') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const snap = await getDocs(query(collection(db, 'deleted_members'), limit(500)));
    const deletedMembers = snap.docs.map((d) => ({
      id: d.id,
      ...d.data(),
    }));
    return { ok: true, deletedMembers };
  }

  if (cleanPath.startsWith('/api/admin/members/') && cleanPath.endsWith('/delete') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const memberId = decodeURIComponent(cleanPath.replace('/api/admin/members/', '').replace('/delete', '').trim());
    const { confirmPhone } = body || {};
    const mSnap = await resolveAdminMemberDoc(memberId);
    const cleanConfirm = normalizeBdPhoneClient(confirmPhone) || String(confirmPhone || '').trim();

    if (!mSnap || !mSnap.exists()) {
      const targetPhoneOrphan = /^01[0-9]{9}$/.test(cleanConfirm)
        ? cleanConfirm
        : normalizeBdPhoneClient(memberId) || '';
      if (!targetPhoneOrphan) {
        throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
      }
      const [pOrphan, legOrphan, delOrphan] = await Promise.all([
        getDoc(doc(db, 'phone_index', targetPhoneOrphan)).catch(() => null),
        getDoc(doc(db, 'legacy_accounts', targetPhoneOrphan)).catch(() => null),
        getDoc(doc(db, 'deleted_members', `del_phone_${targetPhoneOrphan}`)).catch(() => null),
      ]);
      const orphanUid =
        (pOrphan?.exists() ? String(pOrphan.data()?.uid || '') : '') ||
        (delOrphan?.exists() ? String(delOrphan.data()?.uid || '') : '') ||
        null;
      if (!pOrphan?.exists() && !legOrphan?.exists() && !delOrphan?.exists() && !orphanUid) {
        throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
      }
      const orphanDelRes = await deleteMemberFromFirestoreByAdmin({
        firebaseUid: orphanUid,
        phone: targetPhoneOrphan,
      });
      if (!orphanDelRes.ok) {
        throw Object.assign(
          new Error(orphanDelRes.error || 'Firebase Firestore থেকে নম্বরটি পরিষ্কার করা যায়নি।'),
          { status: 403 }
        );
      }
      return {
        ok: true,
        deletedMember: {
          id: orphanUid || targetPhoneOrphan,
          firebase_uid: orphanUid,
          phone: targetPhoneOrphan,
          referral_code: null,
        },
        message: `নম্বর ${targetPhoneOrphan}-এর অবশিষ্ট সমস্ত ডাটা (phone_index/legacy_accounts/deleted_members) ডিলিট করা হয়েছে।`,
      };
    }

    const mData = mSnap.data();
    const mPhone = String(mData.phone || '').trim();
    const mRefCode = String(mData.referral_code || '').trim();
    const actualUid = mSnap.id;

    if (!cleanConfirm || cleanConfirm !== mPhone) {
      throw Object.assign(new Error('সদস্যের সঠিক মোবাইল নম্বর লিখে নিশ্চিত করতে হবে।'), { status: 400 });
    }

    const delRes = await deleteMemberFromFirestoreByAdmin({
      firebaseUid: actualUid,
      phone: mPhone,
      referralCode: mRefCode,
    });
    if (!delRes.ok) {
      throw Object.assign(
        new Error(delRes.error || 'Firebase Firestore থেকে সদস্য ডিলিট করা যায়নি।'),
        { status: 403 }
      );
    }

    return {
      ok: true,
      deletedMember: {
        id: actualUid,
        firebase_uid: actualUid,
        phone: mPhone,
        referral_code: mRefCode,
      },
      message: `সদস্য ${mPhone}-এর নাম, ব্যালেন্স, লেনদেন ও সমস্ত তথ্য চিরতরে ডিলিট করা হয়েছে।`,
    };
  }

  // Target Status (Configurable days cycle; scoped to own records under least-privilege rules)
  if (cleanPath === '/api/target/status' && method === 'GET') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('লগইন প্রয়োজন।'), { status: 401 });
    const liveSettings = await loadMergedAppSettings();
    const rawTargetDays = String(liveSettings.target_days ?? '').trim();
    const rawTargetRecharge = String(liveSettings.target_recharge_amount ?? '').trim();
    const rawTargetBonus = String(liveSettings.target_bonus_amount ?? '').trim();
    const targetDays = Number(rawTargetDays);
    const targetRecharge = Number(rawTargetRecharge);
    const targetBonus = Number(rawTargetBonus);
    if (
      !rawTargetDays ||
      !Number.isFinite(targetDays) ||
      targetDays < 1 ||
      !rawTargetRecharge ||
      !Number.isFinite(targetRecharge) ||
      targetRecharge <= 0 ||
      !rawTargetBonus ||
      !Number.isFinite(targetBonus) ||
      targetBonus <= 0
    ) {
      return {
        ok: true,
        configured: false,
        targetDays: Number.isFinite(targetDays) && targetDays > 0 ? Math.floor(targetDays) : 0,
        targetRecharge: Number.isFinite(targetRecharge) && targetRecharge > 0 ? targetRecharge : 0,
        targetBonus: Number.isFinite(targetBonus) && targetBonus > 0 ? targetBonus : 0,
        cycleIndex: 0,
        daysRemaining: 0,
        totalRecharge: 0,
        completed: false,
        claimed: false,
        message: 'টার্গেট বোনাস বর্তমানে সেট বা চালু করা নেই।',
      };
    }

    const mSnap = await getDoc(doc(db, 'members', cur.uid));
    if (!mSnap.exists()) throw Object.assign(new Error('সদস্য পাওয়া যায়নি।'), { status: 404 });
    const mData = mSnap.data();
    const createdAtMs = mData.createdAt?.toMillis
      ? mData.createdAt.toMillis()
      : mData.created_at
      ? new Date(mData.created_at).getTime()
      : Date.now();
    const nowMs = Date.now();
    const cycleMs = targetDays * 86400000;
    const elapsedMs = Math.max(0, nowMs - createdAtMs);
    const cycleIndex = Math.floor(elapsedMs / cycleMs);
    const cycleStartMs = createdAtMs + cycleIndex * cycleMs;
    const cycleEndMs = cycleStartMs + cycleMs;

    const parseTopupTimestampMs = (tData: Record<string, any>): number => {
      const candidates = [
        tData.verified_at,
        tData.processed_at,
        tData.createdAt,
        tData.created_at,
        tData.updatedAt,
      ];
      for (const c of candidates) {
        if (!c) continue;
        if (typeof c?.toMillis === 'function') {
          const ms = c.toMillis();
          if (Number.isFinite(ms) && ms > 0) return ms;
        }
        const parsed = new Date(c).getTime();
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
      return 0;
    };

    let totalRecharge = 0;
    const countedReqNums = new Set<string>();
    try {
      const [topupsSnap, teamSnap] = await Promise.all([
        getDocs(query(collection(db, 'topup_requests'), where('uid', '==', cur.uid), limit(500))),
        getDocs(query(collection(db, 'members', cur.uid, 'team_target_recharges'), limit(500))).catch(() => null),
      ]);
      for (const td of topupsSnap.docs) {
        const tData = td.data();
        if (tData.status !== 'approved') continue;
        const reqKey = String(tData.request_number || td.id);
        const tTime = parseTopupTimestampMs(tData);
        if (tTime >= cycleStartMs && tTime < cycleEndMs && !countedReqNums.has(reqKey)) {
          countedReqNums.add(reqKey);
          totalRecharge += Number(tData.amount || 0);
        }
      }
      if (teamSnap) {
        for (const bd of teamSnap.docs) {
          const bData = bd.data();
          const reqKey = String(bData.req_num || bd.id);
          const tTime = parseTopupTimestampMs(bData);
          if (tTime >= cycleStartMs && tTime < cycleEndMs && !countedReqNums.has(reqKey)) {
            countedReqNums.add(reqKey);
            totalRecharge += Number(bData.amount || 0);
          }
        }
      }
      totalRecharge = Math.round(totalRecharge * 100) / 100;
    } catch {
      // ignore if empty or transient
    }

    let claimed = false;
    try {
      const claimDoc = await getDoc(doc(db, 'members', cur.uid, 'target_claims', String(cycleIndex)));
      claimed = claimDoc.exists();
    } catch {
      claimed = false;
    }

    return {
      ok: true,
      targetDays,
      targetRecharge,
      targetBonus,
      cycleIndex: cycleIndex + 1,
      cycleStart: new Date(cycleStartMs).toISOString(),
      cycleEnd: new Date(cycleEndMs).toISOString(),
      daysRemaining: Math.max(0, Math.ceil((cycleEndMs - nowMs) / 86400000)),
      totalRecharge,
      completed: totalRecharge >= targetRecharge,
      claimed,
    };
  }

  // Target Claim
  if (cleanPath === '/api/target/claim' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('লগইন প্রয়োজন।'), { status: 401 });
    const rawCycleIndex = Number(body?.cycleIndex);
    if (!Number.isInteger(rawCycleIndex) || rawCycleIndex < 1) {
      throw Object.assign(new Error('সঠিক সাইকেল সূচক প্রদান করুন (কমপক্ষে ১ হতে হবে)।'), { status: 400 });
    }
    const cycleIndex = rawCycleIndex;

    const liveSettings = await loadMergedAppSettings(true);
    const targetBonus = Number(liveSettings.target_bonus_amount);
    const targetRecharge = Number(liveSettings.target_recharge_amount);
    const targetDays = Number(liveSettings.target_days);
    if (
      !Number.isFinite(targetDays) ||
      targetDays < 1 ||
      !Number.isFinite(targetRecharge) ||
      targetRecharge <= 0 ||
      !Number.isFinite(targetBonus) ||
      targetBonus <= 0
    ) {
      throw Object.assign(new Error('টার্গেট বোনাস বর্তমানে সক্রিয় নেই।'), { status: 400 });
    }

    const mRef = doc(db, 'members', cur.uid);
    const claimRef = doc(db, 'members', cur.uid, 'target_claims', String(cycleIndex - 1));
    const memPreview = await getDoc(mRef);
    if (!memPreview.exists()) throw Object.assign(new Error('সদস্য অ্যাকাউন্ট পাওয়া যায়নি।'), { status: 404 });
    const pm = memPreview.data();
    const createdMs = pm.createdAt?.toMillis
      ? pm.createdAt.toMillis()
      : pm.created_at
      ? new Date(pm.created_at).getTime()
      : NaN;
    if (!Number.isFinite(createdMs) || createdMs <= 0) {
      throw Object.assign(new Error('অ্যাকাউন্ট তৈরির তারিখ যাচাই করা যায়নি।'), { status: 400 });
    }
    const cycleMs = Math.max(1, targetDays) * 86400000;
    const currentCycleIndex = Math.floor(Math.max(0, Date.now() - createdMs) / cycleMs) + 1;
    if (cycleIndex > currentCycleIndex) {
      throw Object.assign(new Error('ভবিষ্যতের সাইকেলের টার্গেট বোনাস দাবি করা যাবে না।'), { status: 400 });
    }
    const cycleStartMs = createdMs + (cycleIndex - 1) * cycleMs;
    const cycleEndMs = cycleStartMs + cycleMs;
    const parseClaimTopupMs = (tData: Record<string, any>): number => {
      const candidates = [
        tData.verified_at,
        tData.processed_at,
        tData.createdAt,
        tData.created_at,
        tData.updatedAt,
      ];
      for (const c of candidates) {
        if (!c) continue;
        if (typeof c?.toMillis === 'function') {
          const ms = c.toMillis();
          if (Number.isFinite(ms) && ms > 0) return ms;
        }
        const parsed = new Date(c).getTime();
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
      return 0;
    };
    const [topupsSnap, teamClaimSnap] = await Promise.all([
      getDocs(query(collection(db, 'topup_requests'), where('uid', '==', cur.uid), limit(500))),
      getDocs(query(collection(db, 'members', cur.uid, 'team_target_recharges'), limit(500))).catch(() => null),
    ]);
    let verifiedRecharge = 0;
    const claimCountedReqNums = new Set<string>();
    for (const td of topupsSnap.docs) {
      const tData = td.data();
      if (tData.status !== 'approved') continue;
      const reqKey = String(tData.request_number || td.id);
      const tTime = parseClaimTopupMs(tData);
      if (tTime >= cycleStartMs && tTime < cycleEndMs && !claimCountedReqNums.has(reqKey)) {
        claimCountedReqNums.add(reqKey);
        verifiedRecharge += Number(tData.amount || 0);
      }
    }
    if (teamClaimSnap) {
      for (const bd of teamClaimSnap.docs) {
        const bData = bd.data();
        const reqKey = String(bData.req_num || bd.id);
        const tTime = parseClaimTopupMs(bData);
        if (tTime >= cycleStartMs && tTime < cycleEndMs && !claimCountedReqNums.has(reqKey)) {
          claimCountedReqNums.add(reqKey);
          verifiedRecharge += Number(bData.amount || 0);
        }
      }
    }
    verifiedRecharge = Math.round(verifiedRecharge * 100) / 100;
    if (verifiedRecharge < targetRecharge) {
      throw Object.assign(
        new Error(`টার্গেট এখনো পূরণ হয়নি (সম্পন্ন: ৳${verifiedRecharge} / লক্ষ্য: ৳${targetRecharge})।`),
        { status: 400 }
      );
    }

    await runTransaction(db, async (tx) => {
      const [mSnap, cSnap] = await Promise.all([tx.get(mRef), tx.get(claimRef)]);
      if (!mSnap.exists()) throw new Error('সদস্য অ্যাকাউন্ট পাওয়া যায়নি।');
      if (cSnap.exists()) throw new Error('এই সাইকেলের টার্গেট বোনাস ইতিমধ্যে গ্রহণ করা হয়েছে।');

      const mData = mSnap.data();
      const curBal = Number(mData.wallet_balance || 0);
      const newBal = Math.round((curBal + targetBonus) * 100) / 100;
      const txNum = `TBN_${cur.uid}_${cycleIndex - 1}`;

      tx.set(claimRef, {
        cycleIndex,
        reward: targetBonus,
        createdAt: serverTimestamp(),
      });
      tx.update(mRef, {
        wallet_balance: newBal,
        last_target_claim_id: String(cycleIndex - 1),
        updatedAt: serverTimestamp(),
      });
      tx.set(doc(db, 'transactions', txNum), {
        tx_number: txNum,
        uid: cur.uid,
        type: 'team_target_bonus',
        amount: targetBonus,
        balance_after: newBal,
        status: 'completed',
        reference_id: String(cycleIndex),
        description_bn: `সাইকেল ${cycleIndex} টার্গেট পূরণ বোনাস`,
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
    });

    const verifiedClaimSnap = await getDoc(claimRef);
    if (!verifiedClaimSnap.exists()) {
      console.error('[FRUVELLA Firestore Error] Target claim read-back missing:', cur.uid, cycleIndex);
      throw Object.assign(new Error('ব্যর্থ হয়েছে, আবার চেষ্টা করুন।'), { status: 500 });
    }

    invalidateFirebaseReadCaches({ overview: true, uid: cur.uid });
    return { ok: true, message: `অভিনন্দন! টার্গেট বোনাস ৳${targetBonus} আপনার ওয়ালেটে যুক্ত হয়েছে।` };
  }

  // Admin Logout
  if (cleanPath === '/api/admin/logout' && method === 'POST') {
    await signOut(auth).catch(() => {});
    return { ok: true };
  }

  // Timed Bonus Code Drop (10:00, 17:00, 21:00 BD Time) — Server-verified ONLY (never expose code formula or active code in client)
  if (cleanPath === '/api/bonus-codes/status' || cleanPath === '/api/bonus-codes/claim') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('লগইন প্রয়োজন।'), { status: 401 });
    const bases = await resolveExpressSyncBaseUrls();
    const idToken = await cur.getIdToken().catch(() => '');
    for (const base of bases) {
      try {
        const resp = await fetch(`${base}${cleanPath}`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'FRUVELLA',
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}),
          },
          ...(method === 'POST' ? { body: JSON.stringify(body || {}) } : {}),
        });
        const data = await resp.json().catch(() => null);
        if (resp.ok && data) {
          return {
            ...data,
            activeCode: null,
            hasActiveCode: Boolean(data.hasActiveCode),
          };
        }
        if (data?.error) {
          throw Object.assign(new Error(data.error), { status: resp.status });
        }
      } catch (err: any) {
        if (err?.status && err.status < 500) throw err;
      }
    }
    if (cleanPath === '/api/bonus-codes/status') {
      return {
        ok: false,
        hasActiveCode: false,
        serverUnavailable: true,
        activeCode: null,
        slotLabel: 'সার্ভার সংযোগ নেই',
        slotHourLabel: 'সার্ভার সংযোগ নেই',
        nextSlotLabel: 'সকাল ১০:০০ / বিকাল ৫:০০ / রাত ৯:০০',
        nextDropLabel: 'সকাল ১০:০০ / বিকাল ৫:০০ / রাত ৯:০০',
        maxClaims: 0,
        claimedCount: 0,
        remainingClaims: 0,
        claimedByMe: false,
        alreadyClaimed: false,
        claimedAmount: 0,
        claimedReward: 0,
        serverRequired: true,
        message: 'সার্ভার সংযোগ না থাকায় বোনাস কোডের অবস্থা যাচাই করা যাচ্ছে না।',
        scheduleLabels: ['সকাল ১০:০০', 'বিকাল ৫:০০', 'রাত ৯:০০'],
      };
    }
    throw Object.assign(
      new Error('বোনাস কোড যাচাইয়ের জন্য মূল সার্ভার সংযোগ প্রয়োজন। অনুগ্রহ করে একটু পরে আবার চেষ্টা করুন।'),
      { status: 503 }
    );
  }

  // Acknowledge a mandatory notification (e.g. admin balance deduction notice)
  if (cleanPath.startsWith('/api/notifications/') && cleanPath.endsWith('/ack') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('লগইন প্রয়োজন।'), { status: 401 });
    const rawNotifId = decodeURIComponent(
      cleanPath.replace('/api/notifications/', '').replace('/ack', '').trim()
    );
    const bodyDocId = typeof body?.docId === 'string' ? body.docId.trim() : '';
    const bodyTxNumber = typeof body?.txNumber === 'string' ? body.txNumber.trim() : '';
    const candidateDocId = bodyDocId || rawNotifId;
    if (!candidateDocId) {
      throw Object.assign(new Error('বিজ্ঞপ্তি আইডি পাওয়া যায়নি।'), { status: 400 });
    }
    try {
      const nowIso = new Date().toISOString();
      let acked = 0;
      const directRef = doc(db, 'notifications', candidateDocId);
      const directSnap = await getDoc(directRef).catch(() => null);
      if (directSnap && directSnap.exists() && directSnap.data()?.uid === cur.uid) {
        await updateDoc(directRef, {
          is_read: 1,
          acknowledged_at: nowIso,
          updatedAt: serverTimestamp(),
        });
        acked = 1;
      } else {
        // Fallback for any older/stuck debit_notice whose doc ID differs from the passed ID
        const snap = await getDocs(
          query(collection(db, 'notifications'), where('uid', '==', cur.uid), limit(100))
        );
        const matches = snap.docs.filter((d) => {
          const nd = d.data() || {};
          if (nd.is_read === 1 || nd.is_read === true) return false;
          if (d.id === rawNotifId || d.id === candidateDocId) return true;
          if (nd.doc_id && String(nd.doc_id) === rawNotifId) return true;
          if (bodyTxNumber && nd.deduct_meta?.txNumber === bodyTxNumber) return true;
          if (
            (nd.category === 'debit_notice' || nd.requires_ack === true) &&
            (rawNotifId.includes(d.id) || d.id.includes(rawNotifId))
          ) {
            return true;
          }
          if (
            (nd.category === 'debit_notice' || nd.requires_ack === true) &&
            typeof body?.bodyBn === 'string' &&
            body.bodyBn.trim() &&
            String(nd.body_bn || '').trim() === body.bodyBn.trim()
          ) {
            return true;
          }
          return false;
        });
        for (const mDoc of matches) {
          await updateDoc(mDoc.ref, {
            is_read: 1,
            acknowledged_at: nowIso,
            updatedAt: serverTimestamp(),
          });
          acked += 1;
        }
      }
      if (acked === 0) {
        throw Object.assign(new Error('বিজ্ঞপ্তিটি পাওয়া যায়নি অথবা আগেই নিশ্চিত করা হয়েছে।'), {
          status: 404,
        });
      }
      invalidateFirebaseReadCaches({ uid: cur.uid });
      return { ok: true, id: candidateDocId, updated: acked, acknowledged_at: nowIso };
    } catch (err: any) {
      if (err?.status) throw err;
      throw Object.assign(
        new Error(err?.message || 'নোটিশ নিশ্চিত করা যায়নি।'),
        { status: err?.code === 'permission-denied' ? 403 : 500 }
      );
    }
  }

  // Notifications Read-All (Mark member's own NON-mandatory notifications is_read: 1; never dismiss debit_notice)
  if (cleanPath === '/api/notifications/read-all' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('লগইন প্রয়োজন।'), { status: 401 });
    let updated = 0;
    try {
      const snap = await getDocs(
        query(collection(db, 'notifications'), where('uid', '==', cur.uid), limit(100))
      );
      const unreadDocs = snap.docs.filter((d) => {
        const nd = d.data() || {};
        if (nd.category === 'debit_notice' || nd.requires_ack === true) return false;
        const val = nd.is_read;
        return val !== 1 && val !== true;
      });
      for (let i = 0; i < unreadDocs.length; i += 400) {
        const chunk = unreadDocs.slice(i, i + 400);
        const batch = writeBatch(db);
        for (const d of chunk) {
          batch.update(d.ref, { is_read: 1 });
        }
        await batch.commit();
        updated += chunk.length;
      }
      invalidateFirebaseReadCaches({ uid: cur.uid });
      return { ok: true, updated };
    } catch (err: any) {
      throw Object.assign(
        new Error(err?.message || 'বিজ্ঞপ্তি পঠিত হিসেবে চিহ্নিত করা যায়নি।'),
        { status: err?.code === 'permission-denied' ? 403 : 500 }
      );
    }
  }

  // Never silently succeed for unsupported Admin mutations in client-only mode
  if (cleanPath.startsWith('/api/admin/')) {
    throw Object.assign(
      new Error(
        'মূল ব্যাকএন্ড সার্ভারের সাথে সংযোগ বিচ্ছিন্ন। ডাটা অসঙ্গতি এড়াতে অফলাইনে এই অ্যাডমিন কার্যক্রম স্থগিত রয়েছে — সংযোগ চালু হলে আবার চেষ্টা করুন।'
      ),
      { status: 503 }
    );
  }

  return { ok: true };
}
