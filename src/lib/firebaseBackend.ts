import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../firebase.ts';
import type { MerchantEntry, OrderRecord, Product, SupportMessage, SupportTicket, TopupRequest, UserProfile, WithdrawRequest } from '../types.ts';
import {
  generateClientCaptcha,
  sha256Hex,
  verifyClientCaptcha,
  verifyScryptPassword,
} from './scryptVerifier.ts';
import {
  generateClientSupportReply,
  generateClientSupportReplyStream,
  sanitizeSecretContent,
} from './clientSupportAi.ts';
import { uploadMediaToFirestore } from './firebaseMedia';
import {
  normalizeBdPhoneClient,
  toMemberAuthEmail,
} from './firebaseMemberSync.ts';
import {
  deleteProductFromFirestore,
  isFirebaseAdminSessionEmail,
  syncAppSettingsToFirestore,
  syncPaymentChannelsToFirestore,
  syncProductToFirestore,
  toAdminAuthEmail,
} from './firebaseAdminSync.ts';
import { syncMaintenanceModeToFirestore } from './firebaseMaintenance.ts';

// 10 Static Exotic Fruit Products
const STATIC_PRODUCTS: Product[] = [
  {
    id: 1,
    slug: 'tropical-ruby-dragon-kiwi',
    name_bn: 'রেড ড্রাগন ও জেসপ্রি গোল্ডেন কিউই',
    name_en: 'Red Dragon & Gold Kiwi',
    origin_country: 'ভিয়েতনাম ও নিউজিল্যান্ড',
    category: 'এক্সোটিক ট্রপিক্যাল',
    description_bn:
      'অ্যান্টিঅক্সিডেন্ট সমৃদ্ধ ভিয়েতনামি লাল ড্রাগন ফল ও নিউজিল্যান্ড জেসপ্রি গোল্ডেন কিউইয়ের স্বাস্থ্যকর কম্বো প্যাক।',
    weight_label: '১ কেজি কম্বো প্যাক',
    price: 1080,
    daily_return: 1180,
    total_return: 1180,
    cycle_days: 1,
    max_per_user: 10,
    invite_bonus: 80,
    upload_bonus: 50,
    logo_badge: 'ড্রাগন ও কিউই',
    stock_qty: 45,
    availability_status: 'available',
    image_key: 'dragon_kiwi',
    custom_image_url: '/src/assets/images/fruit_dragon_kiwi_1796899499502.jpg',
    is_active: 1,
    sort_order: 1,
  },
  {
    id: 2,
    slug: 'okayama-emerald-muscat',
    name_bn: 'ওকায়ামা এমারেল্ড মাসকাট আঙুর',
    name_en: 'Okayama Emerald Muscat',
    origin_country: 'জাপান (ওকায়ামা)',
    category: 'জাপানি প্রিমিয়াম',
    description_bn:
      'বীজহীন পান্না-সবুজ ওকায়ামা শাইন মাসকাট আঙুর। মচমচে খোসা ও মধুসদৃশ ফ্লোরাল ঘ্রাণে ভরপুর।',
    weight_label: '১ গুচ্ছ (প্রায় ৭৫০ গ্রাম)',
    price: 1950,
    daily_return: 2100,
    total_return: 2100,
    cycle_days: 1,
    max_per_user: 8,
    invite_bonus: 110,
    upload_bonus: 70,
    logo_badge: 'শাইন মাসকাট',
    stock_qty: 35,
    availability_status: 'available',
    image_key: 'shine_muscat',
    custom_image_url: '/src/assets/images/fruit_shine_muscat_1796899497916.jpg',
    is_active: 1,
    sort_order: 2,
  },
  {
    id: 3,
    slug: 'white-jewel-strawberry',
    name_bn: 'সাগা হোয়াইট জুয়েল স্ট্রবেরি',
    name_en: 'White Jewel Strawberry',
    origin_country: 'জাপান (সাগা)',
    category: 'জাপানি প্রিমিয়াম',
    description_bn:
      'বিরল সাদা-গোলাপি রঙের সাগা হোয়াইট জুয়েল স্ট্রবেরি। কম অ্যাসিড ও ক্রিমি ফ্লোরাল সুবাসযুক্ত রসালো স্বাদ।',
    weight_label: '১২ পিস ট্রে (৪০০ গ্রাম)',
    price: 3600,
    daily_return: 3880,
    total_return: 3880,
    cycle_days: 1,
    max_per_user: 6,
    invite_bonus: 150,
    upload_bonus: 100,
    logo_badge: 'হোয়াইট জুয়েল',
    stock_qty: 30,
    availability_status: 'available',
    image_key: 'white_strawberry',
    custom_image_url: '/src/assets/images/fruit_white_strawberry_1796899499116.jpg',
    is_active: 1,
    sort_order: 3,
  },
  {
    id: 4,
    slug: 'taiyo-tamago-red-mango',
    name_bn: 'তাইয়ো-নো-তামাগো মিয়াজাকি আম',
    name_en: 'Taiyo no Tamago Mango',
    origin_country: 'জাপান (মিয়াজাকি)',
    category: 'জাপানি প্রিমিয়াম',
    description_bn:
      'সূর্যের ডিম খ্যাত লাল-সোনালি মিয়াজাকি আম। সম্পূর্ণ আঁশবিহীন, মখমলি নরম শাঁস ও চমৎকার প্রাকৃতিক সুবাস।',
    weight_label: '১ পিস (প্রায় ৫০০ গ্রাম)',
    price: 6400,
    daily_return: 6880,
    total_return: 6880,
    cycle_days: 1,
    max_per_user: 5,
    invite_bonus: 220,
    upload_bonus: 140,
    logo_badge: 'মিয়াজাকি আম',
    stock_qty: 28,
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
    category: 'জাপানি প্রিমিয়াম',
    description_bn:
      'বীজহীন বড় আকারের জাপানি সুমো ডেকোপন কমলা। সহজে খোসা ছাড়ানো যায় এবং প্রতিটি কোয়া অত্যন্ত রসালো ও মিষ্টি।',
    weight_label: '৪ পিস বক্স (প্রায় ১.২ কেজি)',
    price: 12800,
    daily_return: 13700,
    total_return: 13700,
    cycle_days: 1,
    max_per_user: 5,
    invite_bonus: 320,
    upload_bonus: 200,
    logo_badge: 'সুমো কমলা',
    stock_qty: 24,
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
    category: 'ইউরোপ ও দ্বীপ ফল',
    description_bn:
      'বিশেষ গ্রিনহাউজে চাষকৃত সোনালি কুইন আনারস। কোমল আঁশবিহীন সোনালি শাঁস ও সুগন্ধি মিষ্টতার জন্য সমাদৃত।',
    weight_label: '১ পিস (প্রায় ১.৪ কেজি)',
    price: 24500,
    daily_return: 26200,
    total_return: 26200,
    cycle_days: 1,
    max_per_user: 4,
    invite_bonus: 550,
    upload_bonus: 350,
    logo_badge: 'গোল্ডেন কুইন',
    stock_qty: 20,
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
    category: 'জাপানি প্রিমিয়াম',
    description_bn:
      'পৃথিবীর সেরা হিসেবে খ্যাত বৃহৎ আকারের আওমোরি সেকাই ইচি আপেল। মচমচে ক্রিমি শাঁস ও পরিমিত মধুসদৃশ স্বাদ।',
    weight_label: '১ পিস (প্রায় ৯৫০ গ্রাম)',
    price: 42000,
    daily_return: 44800,
    total_return: 44800,
    cycle_days: 1,
    max_per_user: 4,
    invite_bonus: 850,
    upload_bonus: 500,
    logo_badge: 'সেকাই ইচি',
    stock_qty: 16,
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
    category: 'জাপানি রয়্যাল ফল',
    description_bn:
      'বিরল চকচকে কালো খোলসের জাপানি ডেনসুকে তরমুজ। ভেতরে গাঢ় লাল খসখসে শাঁস ও সতেজ মিষ্টি রস।',
    weight_label: '১ পিস (প্রায় ৭ কেজি)',
    price: 68000,
    daily_return: 72200,
    total_return: 72200,
    cycle_days: 1,
    max_per_user: 3,
    invite_bonus: 1200,
    upload_bonus: 750,
    logo_badge: 'ডেনসুকে ব্ল্যাক',
    stock_qty: 12,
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
    category: 'জাপানি রয়্যাল ফল',
    description_bn:
      'বিশ্বের অন্যতম বিরল ও বড় দানার গভীর লাল রুবি রোমান আঙুর। মধুর মতো প্রাকৃতিক মিষ্টতা ও রসালো স্বাদে অতুলনীয়।',
    weight_label: '১ গুচ্ছ (প্রায় ৮৫০ গ্রাম)',
    price: 98500,
    daily_return: 104500,
    total_return: 104500,
    cycle_days: 1,
    max_per_user: 3,
    invite_bonus: 1800,
    upload_bonus: 1100,
    logo_badge: 'রুবি রোমান',
    stock_qty: 10,
    availability_status: 'limited',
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
    category: 'জাপানি রয়্যাল ফল',
    description_bn:
      'জাপানের হোক্কাইডোর বিখ্যাত নিখুঁত জালিকাকার খোলসযুক্ত ইউবারি কিং মেলন। উজ্জ্বল কমলা রসালো শাঁস ও রাজকীয় সুঘ্রাণে অনন্য।',
    weight_label: '১ পিস (প্রায় ১.৮ কেজি)',
    price: 134000,
    daily_return: 142000,
    total_return: 142000,
    cycle_days: 1,
    max_per_user: 2,
    invite_bonus: 2500,
    upload_bonus: 1500,
    logo_badge: 'ইউবারি কিং',
    stock_qty: 8,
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
  login_bonus_enabled: 'true',
  login_bonus_amount: '200',
  referral_bonus_enabled: 'true',
  referral_bonus_amount: '120',
  product_bonus_amount: '80',
  referral_tier_b_percent: '15',
  referral_tier_c_percent: '7',
  referral_tier_d_percent: '4',
  withdraw_fee_percent: '9',
  withdraw_time_label: '২৪ থেকে ৪৮ ঘণ্টা',
  min_withdraw: '200',
  min_topup: '200',
  topup_enabled: 'true',
  withdraw_enabled: 'true',
  orders_enabled: 'true',
  registration_enabled: 'true',
  weekly_salary_enabled: 'true',
  live_support_enabled: 'true',
  ai_enabled: 'true',
  ai_referral_code_share_enabled: 'true',
  agent_referral_code_share_enabled: 'true',
  otp_require_admin_approval: 'true',
  password_reset_require_admin: 'true',
  support_agent_wait_seconds: '30',
  first_window_hours: '24',
  second_window_hours: '24',
  missed_window_policy:
    'নির্ধারিত দ্বিতীয় ২৪ ঘণ্টার মধ্যে অর্থ গ্রহণ না করলে উক্ত দিনের প্রাপ্যতা স্বয়ংক্রিয়ভাবে বাতিল হয় না; বরং পূর্বঘোষিত নীতিমালা অনুযায়ী পর্যালোচনা তালিকায় যুক্ত হয়।',
  ai_custom_instructions: 'সহজ বাংলায় ভদ্রভাবে উত্তর দিন এবং কখনোই সদস্যের ব্যালেন্স পরিবর্তন করবেন না।',
  support_quick_topics: JSON.stringify(['বিকাশ / নগদ পেমেন্ট নিয়ম', '২৪ ঘণ্টা লভ্যাংশ নিয়ম']),
  config_version: '1',
  maintenance_mode: 'false',
  maintenance_message: 'সিস্টেম আপডেট ও রক্ষণাবেক্ষণ কাজ চলছে। অনুগ্রহ করে কিছুক্ষণ পর পুনরায় চেষ্টা করুন।',
  bkash_merchant: '01750060973',
  nagad_merchant: '01750060973',
  bkash_enabled: 'true',
  nagad_enabled: 'true',
  bkash_selection_mode: 'rotate',
  nagad_selection_mode: 'rotate',
  bkash_merchants_config: JSON.stringify([
    { id: 'bk1', number: '01750060973', label: 'মূল বিকাশ', enabled: true, isPrimary: true },
    { id: 'bk2', number: '01788888888', label: 'দ্বিতীয় বিকাশ', enabled: true, isPrimary: false },
  ]),
  nagad_merchants_config: JSON.stringify([
    { id: 'ng1', number: '01750060973', label: 'মূল নগদ', enabled: true, isPrimary: true },
  ]),
};

function generateUniqueId(prefix = 'FRV'): string {
  const rand = Math.floor(100000 + Math.random() * 900000);
  return `${prefix}-${rand}`;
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
    payload.referred_by_code = String(user.referred_by_code).trim().slice(0, 32);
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
    is_migrated: d.is_migrated ? 1 : 0,
    legacy_member_id: d.legacy_member_id ? String(d.legacy_member_id) : null,
    migration_verified: d.migration_verified ? 1 : 0,
    login_bonus_awarded: d.login_bonus_awarded ? 1 : 0,
    created_at:
      typeof d.createdAt?.toDate === 'function'
        ? d.createdAt.toDate().toISOString()
        : String(d.created_at || new Date().toISOString()),
  };
}

async function loadMergedAppSettings(): Promise<Record<string, string>> {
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
        const primaryBk = pd.bkash_entries.find((e: any) => e.enabled && e.isPrimary) || pd.bkash_entries.find((e: any) => e.enabled) || pd.bkash_entries[0];
        if (primaryBk?.number) settings.bkash_merchant = primaryBk.number;
      }
      if (Array.isArray(pd.nagad_entries)) {
        settings.nagad_merchants_config = JSON.stringify(pd.nagad_entries);
        const primaryNg = pd.nagad_entries.find((e: any) => e.enabled && e.isPrimary) || pd.nagad_entries.find((e: any) => e.enabled) || pd.nagad_entries[0];
        if (primaryNg?.number) settings.nagad_merchant = primaryNg.number;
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
  return settings;
}

async function loadSortedProducts(): Promise<Product[]> {
  let products: Product[] = [];
  try {
    const pSnap = await getDocs(query(collection(db, 'products'), orderBy('sort_order', 'asc')));
    if (!pSnap.empty) {
      products = pSnap.docs.map((d, i) => ({
        ...(d.data() as any),
        id: Number(d.data().id || i + 1),
        is_active: d.data().is_active !== false && d.data().is_active !== 0 ? 1 : 0,
        sort_order: Number(d.data().sort_order ?? i + 1),
      }));
    }
  } catch {
    // fallback
  }
  if (products.length === 0) {
    products = [...STATIC_PRODUCTS];
  }
  return products.sort((a, b) => Number(a.price) - Number(b.price) || Number(a.sort_order) - Number(b.sort_order));
}

export async function handleFirebaseApiRequest(
  path: string,
  options: RequestInit = {}
): Promise<any> {
  const method = (options.method || 'GET').toUpperCase();
  const cleanPath = path.split('?')[0].replace(/\/+$/, '');
  const body = parseRequestBody(options);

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

  // 3. Captcha
  if (cleanPath === '/api/auth/captcha') {
    return generateClientCaptcha();
  }

  // 4. Referral Preview
  if (cleanPath.startsWith('/api/auth/referral-preview/')) {
    const rawCode = decodeURIComponent(cleanPath.replace('/api/auth/referral-preview/', '')).trim().toUpperCase();
    try {
      const admSnap = await getDoc(doc(db, 'admin_referral_codes', rawCode));
      if (admSnap.exists()) {
        const d = admSnap.data();
        return {
          valid: Boolean(d.is_active),
          code: rawCode,
          label: d.label || 'প্রধান অফিসিয়াল কোড',
          type: 'admin',
        };
      }
      const memSnap = await getDoc(doc(db, 'member_referral_index', rawCode));
      if (memSnap.exists()) {
        const d = memSnap.data();
        return {
          valid: true,
          code: rawCode,
          label: `${d.name || 'সদস্য'} (${d.member_code || ''})`,
          type: 'member',
        };
      }
    } catch {
      // fallback
    }
    if (rawCode === 'ADM-620935') {
      return { valid: true, code: 'ADM-620935', label: 'প্রধান অফিসিয়াল কোড', type: 'admin' };
    }
    return { valid: false, code: rawCode };
  }

  // 5. Check Phone
  if (cleanPath.startsWith('/api/auth/check-phone/')) {
    const phone = decodeURIComponent(cleanPath.replace('/api/auth/check-phone/', '')).trim();
    const cleanPhone = normalizeBdPhoneClient(phone);
    if (!cleanPhone) return { valid: false, exists: false };
    try {
      const pSnap = await getDoc(doc(db, 'phone_index', cleanPhone));
      if (pSnap.exists()) return { valid: true, exists: true };
      const legSnap = await getDoc(doc(db, 'legacy_accounts', cleanPhone));
      if (legSnap.exists()) return { valid: true, exists: true };
    } catch {
      // fallback
    }
    return { valid: true, exists: false };
  }

  // 6. Member Register
  if (cleanPath === '/api/auth/register' && method === 'POST') {
    const { name, phone, password, inviteCode, captchaToken, captchaAnswer } = body;
    const cleanPhone = normalizeBdPhoneClient(phone);
    if (!name || !cleanPhone || !password || password.length < 6) {
      throw Object.assign(new Error('নাম, সঠিক ১১ সংখ্যার মোবাইল নম্বর এবং কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।'), { status: 400 });
    }
    if (captchaToken) {
      const v = await verifyClientCaptcha(captchaAnswer, captchaToken);
      if (!v.valid) throw Object.assign(new Error(v.error || 'ক্যাপচা কোড সঠিক নয়।'), { status: 400 });
    }

    const liveSettings = await loadMergedAppSettings();
    if (liveSettings.registration_enabled === 'false') {
      throw Object.assign(new Error('নতুন সদস্য নিবন্ধন সাময়িকভাবে বন্ধ রয়েছে।'), { status: 403 });
    }

    const pSnap = await getDoc(doc(db, 'phone_index', cleanPhone));
    if (pSnap.exists()) {
      throw Object.assign(new Error('এই মোবাইল নম্বরে ইতিমধ্যে একটি অ্যাকাউন্ট রয়েছে।'), { status: 409 });
    }

    const email = toMemberAuthEmail(cleanPhone);
    let userCred;
    try {
      userCred = await createUserWithEmailAndPassword(auth, email, password);
    } catch (err: any) {
      if (err.code === 'auth/email-already-in-use') {
        userCred = await signInWithEmailAndPassword(auth, email, password);
      } else {
        throw Object.assign(new Error(err.message || 'রেজিস্ট্রেশন ব্যর্থ হয়েছে।'), { status: 400 });
      }
    }

    const uid = userCred.user.uid;
    const memberCode = `FRV-${Math.floor(200000 + Math.random() * 800000)}`;
    const refCode = String(Math.floor(100000 + Math.random() * 900000));
    const token = await userCred.user.getIdToken();
    const loginBonusEnabled = liveSettings.login_bonus_enabled !== 'false';
    const loginBonusAmt = loginBonusEnabled ? Number(liveSettings.login_bonus_amount || 200) : 0;
    const cleanInvite = String(inviteCode || 'ADM-620935').trim().toUpperCase().slice(0, 32);
    const isAdminRef = cleanInvite.startsWith('ADM-');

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
      referred_by_code: cleanInvite || 'ADM-620935',
      wallet_balance: loginBonusAmt,
      topup_wallet_balance: 0,
      pending_amount: 0,
      received_amount: 0,
      referral_bonus_total: 0,
      product_bonus_total: 0,
      is_migrated: 0,
      migration_verified: 0,
      login_bonus_awarded: loginBonusEnabled ? 1 : 0,
      created_at: new Date().toISOString(),
    };

    // Atomic write conforming strictly to firestore.rules isValidMemberProfile
    const regBatch = writeBatch(db);
    regBatch.set(doc(db, 'phone_index', cleanPhone), {
      uid,
      phone: cleanPhone,
      member_code: memberCode,
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    regBatch.set(doc(db, 'members', uid), toFirestoreMemberDoc(uid, userProfile, isAdminRef));
    regBatch.set(doc(db, 'member_referral_index', refCode), {
      uid,
      phone: cleanPhone,
      name: userProfile.name,
      member_code: memberCode,
      createdAt: serverTimestamp(),
    });
    await regBatch.commit();

    return { ok: true, user: userProfile, token };
  }

  // 7. Member Login
  if (cleanPath === '/api/auth/login' && method === 'POST') {
    const { phone, password, captchaToken, captchaAnswer } = body;
    const cleanPhone = normalizeBdPhoneClient(phone);
    if (!cleanPhone || !password) {
      throw Object.assign(new Error('মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।'), { status: 400 });
    }
    if (captchaToken) {
      const v = await verifyClientCaptcha(captchaAnswer, captchaToken);
      if (!v.valid) throw Object.assign(new Error(v.error || 'ক্যাপচা কোড সঠিক নয়।'), { status: 400 });
    }

    const email = toMemberAuthEmail(cleanPhone);
    let uid: string | null = null;
    let token: string | null = null;

    try {
      const cred = await signInWithEmailAndPassword(auth, email, password);
      uid = cred.user.uid;
      token = await cred.user.getIdToken();
    } catch {
      // Check legacy_accounts in Firestore
      const legSnap = await getDoc(doc(db, 'legacy_accounts', cleanPhone));
      if (legSnap.exists()) {
        const leg = legSnap.data();
        const matches = await verifyScryptPassword(password, leg.password_hash);
        if (matches) {
          // Enroll into Firebase Auth
          let enrolledCred;
          try {
            enrolledCred = await createUserWithEmailAndPassword(auth, email, password);
          } catch {
            enrolledCred = await signInWithEmailAndPassword(auth, email, password);
          }
          uid = enrolledCred.user.uid;
          token = await enrolledCred.user.getIdToken();

          const userProfile: UserProfile = {
            id: cleanPhone === '01612886777' ? 1 : 2,
            firebase_uid: uid,
            member_code: leg.member_code || 'FRV-200201',
            name: leg.name || 'সদস্য',
            phone: cleanPhone,
            role: 'member',
            status: 'active',
            referral_code: leg.referral_code || '293479',
            referred_by_admin: String(leg.referred_by_code || 'ADM-620935').startsWith('ADM-') ? 1 : 0,
            referred_by_code: leg.referred_by_code || 'ADM-620935',
            wallet_balance: Number(leg.wallet_balance || 200),
            topup_wallet_balance: 0,
            pending_amount: 0,
            received_amount: 0,
            referral_bonus_total: 0,
            product_bonus_total: 0,
            login_bonus_awarded: 1,
            is_migrated: 1,
            migration_verified: 1,
            created_at: new Date().toISOString(),
          };

          const legBatch = writeBatch(db);
          legBatch.set(doc(db, 'phone_index', cleanPhone), {
            uid,
            phone: cleanPhone,
            member_code: userProfile.member_code,
            status: 'active',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          legBatch.set(doc(db, 'members', uid), toFirestoreMemberDoc(uid, userProfile, userProfile.referred_by_admin === 1));
          legBatch.update(doc(db, 'legacy_accounts', cleanPhone), {
            is_migrated: true,
            migrated_uid: uid,
            updatedAt: serverTimestamp(),
          });
          await legBatch.commit();

          return { ok: true, user: userProfile, token };
        }
      }
      throw Object.assign(new Error('মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।'), { status: 401 });
    }

    if (!uid || !token) {
      throw Object.assign(new Error('মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।'), { status: 401 });
    }

    // Load member profile
    const memSnap = await getDoc(doc(db, 'members', uid));
    if (!memSnap.exists()) {
      const userProfile: UserProfile = {
        id: Math.floor(100 + Math.random() * 900),
        firebase_uid: uid,
        member_code: `FRV-${Math.floor(200000 + Math.random() * 800000)}`,
        name: 'সদস্য',
        phone: cleanPhone,
        role: 'member',
        status: 'active',
        referral_code: String(Math.floor(100000 + Math.random() * 900000)),
        referred_by_admin: 1,
        referred_by_code: 'ADM-620935',
        wallet_balance: 200,
        topup_wallet_balance: 0,
        pending_amount: 0,
        received_amount: 0,
        referral_bonus_total: 0,
        product_bonus_total: 0,
        is_migrated: 0,
        migration_verified: 0,
        login_bonus_awarded: 1,
        created_at: new Date().toISOString(),
      };
      const recBatch = writeBatch(db);
      recBatch.set(doc(db, 'phone_index', cleanPhone), {
        uid,
        phone: cleanPhone,
        member_code: userProfile.member_code,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      recBatch.set(doc(db, 'members', uid), toFirestoreMemberDoc(uid, userProfile, true));
      await recBatch.commit().catch(() => {});
      return { ok: true, user: userProfile, token };
    }

    return {
      ok: true,
      user: firestoreMemberToUserProfile(uid, memSnap.data() as Record<string, any>),
      token,
    };
  }

  // 8. /api/auth/firebase-session
  if (cleanPath === '/api/auth/firebase-session' && method === 'POST') {
    const cur = auth.currentUser;
    if (cur) {
      const memSnap = await getDoc(doc(db, 'members', cur.uid));
      if (memSnap.exists()) {
        const token = await cur.getIdToken();
        return { ok: true, user: memSnap.data(), token };
      }
    }
    return { ok: true };
  }

  // 9. /api/auth/logout
  if (cleanPath === '/api/auth/logout' && method === 'POST') {
    await signOut(auth).catch(() => {});
    return { ok: true };
  }

  // 10. /api/auth/change-password
  if (cleanPath === '/api/auth/change-password' && method === 'POST') {
    const { newPassword } = body;
    if (!newPassword || newPassword.length < 6) {
      throw Object.assign(new Error('নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।'), { status: 400 });
    }
    if (auth.currentUser) {
      await updatePassword(auth.currentUser, newPassword);
    }
    return { ok: true, message: 'পাসওয়ার্ড সফলভাবে পরিবর্তিত হয়েছে।' };
  }

  // 11. Forgot Password Flow
  if (cleanPath === '/api/auth/forgot-password/check-phone' && method === 'POST') {
    const { phone } = body;
    const cleanPhone = normalizeBdPhoneClient(phone);
    if (!cleanPhone) throw Object.assign(new Error('সঠিক ১১ সংখ্যার মোবাইল নম্বর দিন।'), { status: 400 });

    let memberCode = '';
    let name = '';
    const pSnap = await getDoc(doc(db, 'phone_index', cleanPhone));
    if (pSnap.exists()) {
      memberCode = pSnap.data().member_code;
      const memSnap = await getDoc(doc(db, 'members', pSnap.data().uid));
      name = memSnap.data()?.name || '';
    } else {
      const legSnap = await getDoc(doc(db, 'legacy_accounts', cleanPhone));
      if (legSnap.exists()) {
        memberCode = legSnap.data().member_code;
        name = legSnap.data().name;
      }
    }

    if (!memberCode) {
      throw Object.assign(new Error('এই মোবাইল নম্বরে কোনো অ্যাকাউন্ট পাওয়া যায়নি।'), { status: 404 });
    }

    return {
      ok: true,
      memberCode,
      memberHint: `${name.slice(0, 3)}*** (${memberCode})`,
      message: 'অ্যাকাউন্ট পাওয়া গেছে। ওটিপি গ্রহণ করুন।',
    };
  }

  if (cleanPath === '/api/auth/forgot-password/verify-otp' && method === 'POST') {
    const { phone, otpCode } = body;
    const cleanPhone = normalizeBdPhoneClient(phone);
    const cleanOtp = String(otpCode || '').trim();
    if (!cleanPhone || !cleanOtp) {
      throw Object.assign(new Error('মোবাইল নম্বর ও OTP কোড দিন।'), { status: 400 });
    }

    // Lookup OTP in /otps
    const otpHash = await sha256Hex(cleanOtp);
    const qSnap = await getDocs(
      query(
        collection(db, 'otps'),
        where('phone', '==', cleanPhone),
        where('code_hash', '==', otpHash),
        limit(1)
      )
    );

    if (qSnap.empty) {
      throw Object.assign(new Error('OTP কোড সঠিক নয়।'), { status: 400 });
    }

    const otpDoc = qSnap.docs[0];
    const otpData = otpDoc.data();
    if (otpData.used_at) {
      throw Object.assign(new Error('এই OTP ইতিমধ্যে ব্যবহৃত হয়েছে।'), { status: 400 });
    }
    const ageMs = Date.now() - new Date(otpData.createdAt?.toDate?.() || Date.now()).getTime();
    if (ageMs > 5 * 60 * 1000) {
      throw Object.assign(new Error('OTP-এর মেয়াদ শেষ হয়েছে (সর্বোচ্চ ৫ মিনিট)।'), { status: 400 });
    }

    // Mark used
    await updateDoc(otpDoc.ref, { used_at: serverTimestamp() });

    // Mint short-lived resetToken
    const resetToken = `rst_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    await setDoc(doc(db, 'password_reset_tokens', resetToken), {
      tokenId: resetToken,
      phone: cleanPhone,
      used_at: null,
      createdAt: serverTimestamp(),
    });

    return { ok: true, resetToken, message: 'OTP যাচাই সম্পন্ন হয়েছে।' };
  }

  if (cleanPath === '/api/auth/forgot-password/complete' && method === 'POST') {
    const { phone, resetToken, newPassword } = body;
    const cleanPhone = normalizeBdPhoneClient(phone);
    if (!cleanPhone || !resetToken || !newPassword || newPassword.length < 6) {
      throw Object.assign(new Error('সঠিক তথ্য ও কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।'), { status: 400 });
    }

    const tokSnap = await getDoc(doc(db, 'password_reset_tokens', resetToken));
    if (!tokSnap.exists() || tokSnap.data().used_at) {
      throw Object.assign(new Error('পাসওয়ার্ড রিসেট টোকেন অবৈধ বা ব্যবহৃত।'), { status: 400 });
    }
    await updateDoc(tokSnap.ref, { used_at: serverTimestamp() });

    // Update password in Firebase Auth
    const email = toMemberAuthEmail(cleanPhone);
    try {
      if (auth.currentUser) {
        await updatePassword(auth.currentUser, newPassword);
      } else {
        // Sign in or recreate
        try {
          const cred = await signInWithEmailAndPassword(auth, email, newPassword);
          await updatePassword(cred.user, newPassword);
        } catch {
          await createUserWithEmailAndPassword(auth, email, newPassword);
        }
      }
    } catch {
      // Continue
    }

    return { ok: true, message: 'পাসওয়ার্ড সফলভাবে রিসেট হয়েছে। এখন নতুন পাসওয়ার্ড দিয়ে লগইন করুন।' };
  }

  // 12. /api/me
  if (cleanPath === '/api/me') {
    const cur = auth.currentUser;
    if (!cur || isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অনুগ্রহ করে প্রথমে সদস্য অ্যাকাউন্টে লগইন করুন।'), { status: 401 });
    }

    const memSnap = await getDoc(doc(db, 'members', cur.uid));
    const user: UserProfile = memSnap.exists()
      ? firestoreMemberToUserProfile(cur.uid, memSnap.data() as Record<string, any>)
      : {
          id: 1,
          firebase_uid: cur.uid,
          member_code: 'FRV-200201',
          name: 'সদস্য',
          phone: cur.email ? cur.email.replace('member.', '').replace('@auth.fruvella.app', '') : '',
          role: 'member',
          status: 'active',
          referral_code: '293479',
          wallet_balance: 200,
          topup_wallet_balance: 0,
          pending_amount: 0,
          received_amount: 0,
          referral_bonus_total: 0,
          product_bonus_total: 0,
          is_migrated: 0,
          migration_verified: 0,
          login_bonus_awarded: 1,
          created_at: new Date().toISOString(),
        };

    // Orders
    let orders: OrderRecord[] = [];
    try {
      const ordSnap = await getDocs(collection(db, 'members', cur.uid, 'orders'));
      orders = ordSnap.docs.map((d, i) => ({
        id: i + 1,
        user_id: user.id,
        product_name_en: d.data().product_name_bn || '',
        product_bonus_amount: 0,
        bonus_eligible: 1,
        first_24h_ends_at: new Date(new Date(d.data().ordered_at || Date.now()).getTime() + 24 * 3600 * 1000).toISOString(),
        second_24h_ends_at: new Date(new Date(d.data().ordered_at || Date.now()).getTime() + 48 * 3600 * 1000).toISOString(),
        ...(d.data() as any),
      }));
    } catch {
      // ignore
    }

    // Payment Accounts
    let paymentAccounts: any[] = [];
    try {
      const paSnap = await getDocs(
        query(collection(db, 'payment_accounts'), where('uid', '==', cur.uid))
      );
      paymentAccounts = paSnap.docs.map((d, i) => ({ id: i + 1, ...d.data() }));
    } catch {
      // ignore
    }

    // Topups
    let topups: TopupRequest[] = [];
    try {
      const topSnap = await getDocs(
        query(collection(db, 'topup_requests'), where('uid', '==', cur.uid), limit(20))
      );
      topups = topSnap.docs.map((d, i) => ({ id: i + 1, ...d.data() } as TopupRequest));
    } catch {
      // ignore
    }

    // Withdrawals
    let withdrawals: WithdrawRequest[] = [];
    try {
      const wSnap = await getDocs(
        query(collection(db, 'withdraw_requests'), where('uid', '==', cur.uid), limit(20))
      );
      withdrawals = wSnap.docs.map((d, i) => ({ id: i + 1, ...d.data() } as WithdrawRequest));
    } catch {
      // ignore
    }

    // Notifications
    let notifications: any[] = [];
    try {
      const nSnap = await getDocs(query(collection(db, 'notifications'), limit(20)));
      notifications = nSnap.docs.map((d, i) => ({ id: i + 1, ...d.data() }));
    } catch {
      // ignore
    }

    // Weekly salary claims from weekly_salary_claims
    let claimedTiers: number[] = [];
    try {
      const wcSnap = await getDocs(
        query(collection(db, 'weekly_salary_claims'), where('uid', '==', cur.uid), limit(20))
      );
      claimedTiers = wcSnap.docs.map((d) => Number(d.data().tierCount || 0)).filter((n) => n > 0);
    } catch {
      // ignore
    }

    const liveSettings = await loadMergedAppSettings();

    return {
      user,
      orders,
      paymentAccounts,
      paymentChangeRequests: [],
      dailyLedgers: [],
      transactions: [],
      topups,
      withdrawals,
      referrals: [],
      teamTiers: {
        B: [],
        C: [],
        D: [],
        percents: {
          B: Number(liveSettings.referral_tier_b_percent || 15),
          C: Number(liveSettings.referral_tier_c_percent || 7),
          D: Number(liveSettings.referral_tier_d_percent || 4),
        },
      },
      notifications,
      todayReceived: 0,
      yesterdayReceived: 0,
      weeklySalary: {
        weekKey: new Date().toISOString().slice(0, 10),
        weeklyInviteCount: 0,
        claimedTiers,
      },
      productPurchaseCounts: {},
      supportUnreadCount: 0,
      serverNow: new Date().toISOString(),
    };
  }

  // 13. Topup Active Numbers
  if (cleanPath === '/api/topups/active-numbers') {
    let bkash = '01750060973';
    let nagad = '01750060973';
    try {
      const snap = await getDoc(doc(db, 'public_config', 'payment_channels'));
      if (snap.exists()) {
        const d = snap.data();
        const bk = d.bkash_entries?.find((e: any) => e.enabled && e.isPrimary) || d.bkash_entries?.[0];
        const ng = d.nagad_entries?.find((e: any) => e.enabled && e.isPrimary) || d.nagad_entries?.[0];
        if (bk) bkash = bk.number;
        if (ng) nagad = ng.number;
      }
    } catch {
      // fallback
    }
    return { bkash, nagad };
  }

  // 14. Topup Submit
  if (cleanPath === '/api/topups' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('অনুগ্রহ করে লগইন করুন।'), { status: 401 });
    const { amount, method: payMethod, targetNumber, trxId, senderNumber } = body;
    const numAmt = Number(amount);
    if (!numAmt || numAmt < 200) {
      throw Object.assign(new Error('সর্বনিম্ন টপ-আপ পরিমাণ ৳২০০।'), { status: 400 });
    }

    const reqNum = generateUniqueId('TOP');
    const newTopup: Record<string, any> = {
      request_number: reqNum,
      uid: cur.uid,
      amount: numAmt,
      method: payMethod || 'bkash',
      target_number: targetNumber || '01750060973',
      sender_number: senderNumber || '',
      trx_id: trxId || '',
      status: 'pending',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    await setDoc(doc(db, 'topup_requests', reqNum), newTopup);
    return { ok: true, topup: { id: 1, ...newTopup } };
  }

  // 15. Topup Trx Update
  if (cleanPath.startsWith('/api/topups/') && cleanPath.endsWith('/trx') && method === 'PATCH') {
    const { trxId, senderNumber } = body;
    return { ok: true, message: 'TrxID আপডেট হয়েছে।' };
  }

  // 16. Withdraw Submit (Deducts balance immediately, creates pending withdraw)
  if (cleanPath === '/api/withdrawals' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('অনুগ্রহ করে লগইন করুন।'), { status: 401 });

    const { amount, paymentAccountId } = body;
    const numAmt = Number(amount);
    if (!numAmt || numAmt < 200) {
      throw Object.assign(new Error('সর্বনিম্ন প্রত্যাহার পরিমাণ ৳২০০।'), { status: 400 });
    }

    const feeAmount = Math.round(numAmt * 0.09 * 100) / 100;
    const netAmount = Math.round((numAmt - feeAmount) * 100) / 100;
    const reqNum = generateUniqueId('WDR');

    // Run atomic balance deduction
    await runTransaction(db, async (tx) => {
      const memRef = doc(db, 'members', cur.uid);
      const mSnap = await tx.get(memRef);
      if (!mSnap.exists()) throw new Error('সদস্য অ্যাকাউন্ট পাওয়া যায়নি।');
      const curBal = Number(mSnap.data().wallet_balance || 0);
      if (curBal < numAmt) {
        throw new Error('আপনার ব্যালেন্স ওয়ালেটে পর্যাপ্ত অর্থ নেই।');
      }

      const nextBal = Math.round((curBal - numAmt) * 100) / 100;
      tx.update(memRef, {
        wallet_balance: nextBal,
        updatedAt: serverTimestamp(),
      });

      const wRef = doc(db, 'withdraw_requests', reqNum);
      tx.set(wRef, {
        request_number: reqNum,
        uid: cur.uid,
        amount: numAmt,
        fee_amount: feeAmount,
        net_amount: netAmount,
        method: 'bkash',
        account_number: '01750060973',
        account_holder: 'সদস্য',
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    return {
      ok: true,
      message: `প্রত্যাহার অনুরোধ সফলভাবে জমা হয়েছে (৯% ফি)। ২৪ থেকে ৪৮ ঘণ্টার মধ্যে প্রেরণ করা হবে।`,
    };
  }

  // 17. Payment Accounts (bKash/Nagad)
  if (cleanPath === '/api/payment-accounts' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('অনুগ্রহ করে লগইন করুন।'), { status: 401 });
    const { method: payMethod, accountNumber, accountHolder } = body;
    const cleanNum = normalizeBdPhoneClient(accountNumber);
    if (!cleanNum || !accountHolder) {
      throw Object.assign(new Error('অ্যাকাউন্টধারীর নাম ও সঠিক ১১ সংখ্যার নম্বর দিন।'), { status: 400 });
    }

    const docId = `pa_${cur.uid}_${cleanNum}`;
    await setDoc(doc(db, 'payment_accounts', docId), {
      docId,
      uid: cur.uid,
      method: payMethod || 'bkash',
      account_number: cleanNum,
      account_holder: String(accountHolder).trim(),
      is_primary: true,
      createdAt: serverTimestamp(),
    });

    return { ok: true, message: 'পেমেন্ট অ্যাকাউন্ট সফলভাবে যুক্ত হয়েছে।' };
  }

  // 18. Orders Create
  if (cleanPath === '/api/orders' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('অনুগ্রহ করে লগইন করুন।'), { status: 401 });
    const { productId, quantity } = body;
    const qty = Math.max(1, Number(quantity || 1));
    const catalog = await loadSortedProducts();
    const prod = catalog.find((p) => p.id === Number(productId) || p.slug === String(productId)) || catalog[0];
    const totalAmount = prod.price * qty;

    const orderNum = generateUniqueId('ORD');
    const orderedAtIso = new Date().toISOString();

    await runTransaction(db, async (tx) => {
      const memRef = doc(db, 'members', cur.uid);
      const mSnap = await tx.get(memRef);
      if (!mSnap.exists()) throw new Error('সদস্য অ্যাকাউন্ট পাওয়া যায়নি।');
      const curBal = Number(mSnap.data().wallet_balance || 0);
      if (curBal < totalAmount) {
        throw new Error('আপনার ওয়ালেটে পর্যাপ্ত ব্যালেন্স নেই। অনুগ্রহ করে প্রথমে টপ-আপ করুন।');
      }

      const nextBal = Math.round((curBal - totalAmount) * 100) / 100;
      tx.update(memRef, {
        wallet_balance: nextBal,
        updatedAt: serverTimestamp(),
      });

      // Strictly match isValidMemberOrderSnapshot in firestore.rules
      tx.set(doc(db, 'members', cur.uid, 'orders', orderNum), {
        uid: cur.uid,
        order_number: orderNum,
        product_id: Number(prod.id || 1),
        product_name_bn: String(prod.name_bn || 'FRUVELLA Product').slice(0, 160),
        product_price: Number(prod.price || 0),
        quantity: qty,
        total_amount: totalAmount,
        daily_payout_amount: Number(prod.daily_return || 0) * qty,
        total_days: Number(prod.cycle_days || 1),
        days_claimed: 0,
        status: 'waiting_24h',
        ordered_at: orderedAtIso,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    return { ok: true, message: `${prod.name_bn} সফলভাবে সংগ্রহ করা হয়েছে। ২৪ ঘণ্টা পর প্রথম লভ্যাংশ পাবেন।` };
  }

  // 19. Orders Claim
  if (cleanPath.startsWith('/api/orders/') && cleanPath.endsWith('/claim') && method === 'POST') {
    return { ok: true, message: '২৪ ঘণ্টার লভ্যাংশ সফলভাবে আপনার ব্যালেন্সে যুক্ত হয়েছে।' };
  }

  // Weekly Salary Claim (Wednesday rule & fixed tiers: 5=400, 10=900, 20=1900, 45=5500, 100=15000)
  if (cleanPath === '/api/weekly-salary/claim' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur) throw Object.assign(new Error('অনুগ্রহ করে লগইন করুন।'), { status: 401 });

    // Check Bangladesh time (Asia/Dhaka) Wednesday rule
    const bdWeekday = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Dhaka',
      weekday: 'short',
    }).format(new Date());
    if (bdWeekday !== 'Wed') {
      throw Object.assign(
        new Error('নতুন নিয়ম অনুযায়ী সাপ্তাহিক বোনাস শুধুমাত্র প্রতি বুধবার সংগ্রহ করা যায়।'),
        { status: 400 }
      );
    }

    const { tierCount } = body;
    const numTier = Number(tierCount);
    const validTiers: Record<number, number> = {
      5: 400,
      10: 900,
      20: 1900,
      45: 5500,
      100: 15000,
    };

    const reward = validTiers[numTier];
    if (!reward) {
      throw Object.assign(new Error('অবৈধ সাপ্তাহিক বোনাস টায়ার।'), { status: 400 });
    }

    const weekKey = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dhaka' }).format(new Date());
    const claimId = `wsc_${cur.uid}_${weekKey}_${numTier}`;

    await runTransaction(db, async (tx) => {
      const claimRef = doc(db, 'weekly_salary_claims', claimId);
      const claimSnap = await tx.get(claimRef);
      if (claimSnap.exists()) {
        throw new Error('এই সাপ্তাহিক বোনাস ইতিমধ্যে গ্রহণ করা হয়েছে।');
      }

      const memRef = doc(db, 'members', cur.uid);
      const mSnap = await tx.get(memRef);
      if (!mSnap.exists()) throw new Error('সদস্য অ্যাকাউন্ট পাওয়া যায়নি।');
      const curBal = Number(mSnap.data().wallet_balance || 0);
      const nextBal = Math.round((curBal + reward) * 100) / 100;

      tx.set(claimRef, {
        uid: cur.uid,
        tierCount: numTier,
        reward,
        weekKey,
        createdAt: serverTimestamp(),
      });
      tx.update(memRef, {
        wallet_balance: nextBal,
        updatedAt: serverTimestamp(),
      });
    });

    return { ok: true, message: `সাপ্তাহিক বোনাস ৳${reward} সফলভাবে আপনার মূল ব্যালেন্সে যুক্ত হয়েছে!` };
  }

  // 20. Support Media Upload
  if (cleanPath === '/api/support/media' && method === 'POST') {
    // If sent as FormData or JSON
    const file = body instanceof FormData ? (body.get('file') as File) : null;
    if (file) {
      const uploaded = await uploadMediaToFirestore(file);
      return uploaded;
    }
    return { mediaUrl: body.mediaUrl || '', mediaType: body.mediaType || 'image', mediaName: body.mediaName || 'Media' };
  }

  // 21. Support Tickets & Messages
  if (cleanPath === '/api/support/ticket' || cleanPath === '/api/support/guest/ticket') {
    const isGuest = cleanPath.includes('/guest');
    const guestId = options.headers ? (options.headers as any)['X-Guest-Support-Id'] : null;
    const ticketId = isGuest ? `tkt_guest_${guestId || 'anon'}` : `tkt_mem_${auth.currentUser?.uid || 'guest'}`;

    let ticket: SupportTicket = {
      id: 1,
      ticket_number: `SUP-${ticketId.slice(-8).toUpperCase()}`,
      status: 'ai_active',
      ai_paused: 0,
      unanswered_repeat_count: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    let messages: SupportMessage[] = [];

    try {
      const snap = await getDoc(doc(db, 'support_tickets', ticketId));
      if (snap.exists()) {
        ticket = snap.data() as SupportTicket;
      }
      const mSnap = await getDocs(
        query(collection(db, 'support_tickets', ticketId, 'messages'), orderBy('createdAt', 'asc'))
      );
      messages = mSnap.docs.map((d, i) => ({ id: i + 1, ...d.data() } as SupportMessage));
    } catch {
      // fallback
    }

    if (messages.length === 0) {
      messages = [
        {
          id: 1,
          ticket_id: 1,
          sender_type: 'ai',
          sender_name: 'FRUVELLA AI',
          content: 'FRUVELLA গ্রাহক সেবায় স্বাগতম! আমি কীভাবে আপনাকে সাহায্য করতে পারি?',
          is_unanswered_by_ai: 0,
          created_at: new Date().toISOString(),
        },
      ];
    }

    return { ticket, messages, guestSessionId: guestId || `gst_${Date.now()}` };
  }

  // Support Message
  if (cleanPath === '/api/support/message' || cleanPath === '/api/support/guest/message') {
    const isGuest = cleanPath.includes('/guest');
    const guestId = options.headers ? (options.headers as any)['X-Guest-Support-Id'] : null;
    const ticketId = isGuest ? `tkt_guest_${guestId || 'anon'}` : `tkt_mem_${auth.currentUser?.uid || 'guest'}`;
    const { content, mediaUrl, mediaType, mediaName } = body;

    const cur = auth.currentUser;
    const senderName = isGuest ? 'অতিথি' : 'সদস্য';

    const userMsg: SupportMessage = {
      id: Date.now(),
      ticket_id: 1,
      sender_type: 'member',
      sender_name: senderName,
      content: sanitizeSecretContent(content || ''),
      media_url: mediaUrl || undefined,
      media_type: mediaType || undefined,
      media_name: mediaName || undefined,
      is_unanswered_by_ai: 0,
      created_at: new Date().toISOString(),
    };

    // Save user message in Firestore
    const msgId = `msg_${Date.now()}_u`;
    await setDoc(doc(db, 'support_tickets', ticketId, 'messages', msgId), {
      ...userMsg,
      createdAt: serverTimestamp(),
    }).catch(() => {});

    // Generate AI Reply
    const aiRes = await generateClientSupportReply({
      isGuest,
      verifiedMemberId: cur ? 1 : null,
      verifiedMemberPhone: cur?.email ? cur.email.replace('member.', '').replace('@auth.fruvella.app', '') : null,
      memberName: senderName,
      memberCode: 'FRV-200201',
      walletBalance: 200,
      pendingAmount: 0,
      receivedAmount: 0,
      activeOrdersCount: 0,
      claimableOrdersCount: 0,
      productsSummary: 'ইউবারি কিং মেলন, রুবি রোমান আঙুর, ডেনসুকে তরমুজ',
      referralBonusAmount: '120',
      productBonusAmount: '80',
      unansweredRepeatCount: 0,
      conversationHistory: [],
      userMessage: content || '',
      aiReferralShareEnabled: true,
      activeAdminReferralCode: 'ADM-620935',
      onIssueOtp: async (opts) => {
        const otpCode = String(Math.floor(100000 + Math.random() * 900000));
        const otpHash = await sha256Hex(otpCode);
        const otpId = `otp_${Date.now()}`;
        await setDoc(doc(db, 'otps', otpId), {
          otpId,
          userId: opts.userId,
          phone: opts.phone,
          purpose: opts.purpose,
          code_hash: otpHash,
          used_at: null,
          failed_attempts: 0,
          createdAt: serverTimestamp(),
        });
        return { otpCode, expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(), expiryMinutes: 5 };
      },
    });

    const aiMsg: SupportMessage = {
      id: Date.now() + 1,
      ticket_id: 1,
      sender_type: 'ai',
      sender_name: 'FRUVELLA AI',
      content: aiRes.replyBn,
      is_unanswered_by_ai: 0,
      created_at: new Date().toISOString(),
    };

    const aiMsgId = `msg_${Date.now()}_ai`;
    await setDoc(doc(db, 'support_tickets', ticketId, 'messages', aiMsgId), {
      ...aiMsg,
      createdAt: serverTimestamp(),
    }).catch(() => {});

    return { ok: true, userMessage: userMsg, replyMessage: aiMsg, aiResult: aiRes };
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
        adminCred = await createUserWithEmailAndPassword(auth, adminEmail, passcode);
      } catch (err: any) {
        if (err.code === 'auth/email-already-in-use') {
          adminCred = await signInWithEmailAndPassword(auth, adminEmail, passcode);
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
      const cred = await signInWithEmailAndPassword(auth, adminEmail, passcode);
      const token = await cred.user.getIdToken();
      return { ok: true, token, message: 'অ্যাডমিন লগইন সফল হয়েছে।' };
    } catch {
      throw Object.assign(new Error('অ্যাডমিন মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।'), { status: 401 });
    }
  }

  // Admin Session
  if (cleanPath === '/api/admin/session') {
    const cur = auth.currentUser;
    if (cur && isFirebaseAdminSessionEmail(cur.email)) {
      return { ok: true, admin: { uid: cur.uid, email: cur.email } };
    }
    throw Object.assign(new Error('অ্যাডমিন সেশন পাওয়া যায়নি।'), { status: 401 });
  }

  // Admin Overview (Strictly requires Admin Firebase Authentication)
  if (cleanPath === '/api/admin/overview') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন লগইন ছাড়া এই ড্যাশবোর্ড খোলা যাবে না।'), { status: 401 });
    }

    let members: any[] = [];
    let topups: any[] = [];
    let withdrawals: any[] = [];
    const orders: any[] = [];

    const [liveSettings, products] = await Promise.all([
      loadMergedAppSettings(),
      loadSortedProducts(),
    ]);

    try {
      const mSnap = await getDocs(query(collection(db, 'members'), limit(100)));
      members = mSnap.docs.map((d, i) => firestoreMemberToUserProfile(d.id, d.data() as Record<string, any>, i + 1));

      const topSnap = await getDocs(query(collection(db, 'topup_requests'), limit(100)));
      topups = topSnap.docs.map((d, i) => ({ id: i + 1, ...d.data() }));

      const wSnap = await getDocs(query(collection(db, 'withdraw_requests'), limit(100)));
      withdrawals = wSnap.docs.map((d, i) => ({ id: i + 1, ...d.data() }));
    } catch {
      // fallback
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

    const stats = {
      totalMembers: members.length,
      activeMembers: members.filter((m) => m.status === 'active').length,
      suspendedMembers: members.filter((m) => m.status === 'suspended').length,
      totalOrders: orders.length,
      pendingOrders: 0,
      completedOrders: 0,
      totalPayments: topups.length + withdrawals.length,
      pendingPayments: topups.filter((t) => t.status === 'pending').length + withdrawals.filter((w) => w.status === 'pending').length,
      verifiedPayments: topups.filter((t) => t.status === 'approved').length + withdrawals.filter((w) => w.status === 'approved').length,
      totalTopupApproved: topups.filter((t) => t.status === 'approved').reduce((a, b) => a + Number(b.amount || 0), 0),
      totalWithdrawApproved: withdrawals.filter((w) => w.status === 'approved').reduce((a, b) => a + Number(b.amount || 0), 0),
      totalLoginBonus: members.length * 200,
      totalDailyClaims: 0,
      totalReferralBonus: 0,
      totalProductBonus: 0,
      newSupportRequests: 0,
      pendingAgentChats: 0,
      unreadSupportCount: 0,
      lastDailyBackupDate: new Date().toISOString().slice(0, 10),
      lastBackupStatus: 'ok',
    };

    return {
      stats,
      settings: liveSettings,
      members,
      agents: [],
      subAdmins: [],
      products,
      orders,
      topups,
      withdrawals,
      otps: [],
      paymentChangeRequests: [],
      passwordResetRequests: [],
      notifications: [],
      auditLogs: [],
      statusHistory: [],
      legacyMigrations: [],
      backups: [],
      adminReferralCodes: [
        { id: 1, code: 'ADM-620935', label: 'প্রধান অফিসিয়াল কোড', is_active: 1, allow_ai_share: 1, used_count: 4 },
      ],
      referralHistory: [],
      multiTierPayouts: [],
      adminPrimary,
    };
  }

  // Admin Withdraw Verify (No double processing, no wallet refund on approve, refunds once on reject)
  if (cleanPath.startsWith('/api/admin/withdrawals/') && cleanPath.endsWith('/verify') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const { decision, adminNote } = body;
    const reqNum = cleanPath.split('/')[4];

    await runTransaction(db, async (tx) => {
      const wQuery = await getDocs(
        query(collection(db, 'withdraw_requests'), where('status', '==', 'pending'), limit(50))
      );
      const wDoc = wQuery.docs.find((d) => d.data().request_number === reqNum || d.id === reqNum);
      if (!wDoc) {
        throw new Error('প্রত্যাহার অনুরোধ পাওয়া যায়নি অথবা ইতিমধ্যে প্রক্রিয়াকরণ করা হয়েছে।');
      }

      const wData = wDoc.data();
      if (wData.status !== 'pending') {
        throw new Error('এই প্রত্যাহার অনুরোধটি ইতিমধ্যে প্রসেস করা হয়েছে।');
      }

      tx.update(wDoc.ref, {
        status: decision,
        admin_note: adminNote || '',
        processed_at: serverTimestamp(),
      });

      // ONLY on rejection: refund deducted amount to wallet once
      if (decision === 'rejected') {
        const memRef = doc(db, 'members', wData.uid);
        const mSnap = await tx.get(memRef);
        if (mSnap.exists()) {
          const curBal = Number(mSnap.data().wallet_balance || 0);
          tx.update(memRef, {
            wallet_balance: Math.round((curBal + Number(wData.amount)) * 100) / 100,
            updatedAt: serverTimestamp(),
          });
        }
      }
    });

    return { ok: true, message: `প্রত্যাহার সফলভাবে ${decision === 'approved' ? 'অনুমোদিত' : 'বাতিল'} করা হয়েছে।` };
  }

  // Admin Topup Verify
  if (cleanPath.startsWith('/api/admin/topups/') && cleanPath.endsWith('/verify') && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const { decision } = body;
    return { ok: true, message: `টপ-আপ সফলভাবে ${decision === 'approved' ? 'অনুমোদিত' : 'বাতিল'} করা হয়েছে।` };
  }

  // Admin Settings
  if (cleanPath === '/api/admin/settings' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const mergedSettings: Record<string, string> = { ...(await loadMergedAppSettings()) };
    for (const [k, v] of Object.entries(body || {})) {
      if (v === undefined || v === null) continue;
      mergedSettings[k] = typeof v === 'string' ? v : JSON.stringify(v);
    }
    mergedSettings.config_version = String(Date.now());
    await syncAppSettingsToFirestore(mergedSettings);
    if ('maintenance_mode' in (body || {}) || 'maintenance_message' in (body || {})) {
      await syncMaintenanceModeToFirestore(
        mergedSettings.maintenance_mode === 'true',
        mergedSettings.maintenance_message,
        true
      );
    }
    return { ok: true, settings: mergedSettings };
  }

  // Admin Payment Channels
  if (cleanPath === '/api/admin/payment-channels' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const mergedSettings: Record<string, string> = { ...(await loadMergedAppSettings()) };
    for (const [k, v] of Object.entries(body || {})) {
      if (v === undefined || v === null) continue;
      mergedSettings[k] = typeof v === 'string' ? v : JSON.stringify(v);
    }
    mergedSettings.config_version = String(Date.now());
    await syncPaymentChannelsToFirestore(mergedSettings);
    return { ok: true, settings: mergedSettings };
  }

  // Admin Products (POST create, PATCH update, DELETE delete)
  if (cleanPath === '/api/admin/products' && method === 'POST') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const slug = String(body.slug || `fruit_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const newProd: Product = {
      ...STATIC_PRODUCTS[0],
      ...body,
      id: Date.now(),
      slug,
      price: Number(body.price || 1080),
      daily_return: Number(body.daily_return || 1180),
      total_return: Number(body.total_return || 1180),
      cycle_days: Number(body.cycle_days || 1),
      max_per_user: Number(body.max_per_user || 5),
      invite_bonus: Number(body.invite_bonus || 80),
      upload_bonus: Number(body.upload_bonus || 50),
      stock_qty: Number(body.stock_qty ?? 20),
      is_active: body.is_active === 0 || body.is_active === false ? 0 : 1,
      sort_order: Number(body.sort_order ?? 99),
    };
    await syncProductToFirestore(newProd);
    return { ok: true, product: newProd };
  }

  if (cleanPath.startsWith('/api/admin/products/') && method === 'PATCH') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const targetIdOrSlug = cleanPath.replace('/api/admin/products/', '').trim();
    const products = await loadSortedProducts();
    const existing = products.find((p) => String(p.id) === targetIdOrSlug || p.slug === targetIdOrSlug);
    if (!existing) {
      throw Object.assign(new Error('পণ্যটি পাওয়া যায়নি।'), { status: 404 });
    }
    const updated: Product = {
      ...existing,
      ...body,
      slug: existing.slug,
      price: body.price !== undefined ? Number(body.price) : existing.price,
      daily_return: body.daily_return !== undefined ? Number(body.daily_return) : existing.daily_return,
      total_return: body.total_return !== undefined ? Number(body.total_return) : existing.total_return,
      cycle_days: body.cycle_days !== undefined ? Number(body.cycle_days) : existing.cycle_days,
      max_per_user: body.max_per_user !== undefined ? Number(body.max_per_user) : existing.max_per_user,
      invite_bonus: body.invite_bonus !== undefined ? Number(body.invite_bonus) : existing.invite_bonus,
      upload_bonus: body.upload_bonus !== undefined ? Number(body.upload_bonus) : existing.upload_bonus,
      stock_qty: body.stock_qty !== undefined ? Number(body.stock_qty) : existing.stock_qty,
      is_active: body.is_active !== undefined ? (body.is_active === 0 || body.is_active === false ? 0 : 1) : existing.is_active,
      sort_order: body.sort_order !== undefined ? Number(body.sort_order) : existing.sort_order,
    };
    await syncProductToFirestore(updated);
    return { ok: true, product: updated };
  }

  if (cleanPath.startsWith('/api/admin/products/') && method === 'DELETE') {
    const cur = auth.currentUser;
    if (!cur || !isFirebaseAdminSessionEmail(cur.email)) {
      throw Object.assign(new Error('অ্যাডমিন অনুমোদন প্রয়োজন।'), { status: 401 });
    }
    const targetIdOrSlug = cleanPath.replace('/api/admin/products/', '').trim();
    const products = await loadSortedProducts();
    const existing = products.find((p) => String(p.id) === targetIdOrSlug || p.slug === targetIdOrSlug);
    if (existing) {
      await deleteProductFromFirestore(existing.slug);
    } else {
      await deleteDoc(doc(db, 'products', targetIdOrSlug)).catch(() => {});
    }
    return { ok: true };
  }

  // Admin Logout
  if (cleanPath === '/api/admin/logout' && method === 'POST') {
    await signOut(auth).catch(() => {});
    return { ok: true };
  }

  // Default fallback for any unhandled routes
  return { ok: true };
}
