import {
  createUserWithEmailAndPassword,
  deleteUser,
  EmailAuthProvider,
  reauthenticateWithCredential,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  deleteField,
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
import { auth, authPersistenceReady, db, handleFirestoreError, OperationType } from '../firebase.ts';
import type { ConfigSnapshot, MerchantEntry, Product, TopupRequest, UserProfile } from '../types.ts';
import { normalizeBdPhoneClient } from './firebaseMemberSync.ts';

export interface FirestoreSyncResult {
  ok: boolean;
  error?: string;
}

export function toAdminAuthEmail(phone: string): string {
  const norm = normalizeBdPhoneClient(phone) || String(phone || '').replace(/\D/g, '');
  return `admin.${norm}@auth.fruvella.app`;
}

export function isFirebaseAdminSessionEmail(email?: string | null): boolean {
  if (!email) return false;
  const e = email.trim().toLowerCase();
  return e === 'fruvella.bd@gmail.com' || /^admin\.01\d{9}@auth\.fruvella\.app$/.test(e);
}

export async function checkAdminLockInFirestore(): Promise<{ locked: boolean }> {
  try {
    const snap = await getDoc(doc(db, 'admin_registry', 'lock_v2'));
    if (!snap.exists()) return { locked: false };
    const data = snap.data();
    return { locked: Boolean(data?.locked) };
  } catch {
    return { locked: false };
  }
}

export async function registerFirebaseAdmin(
  phone: string,
  password: string
): Promise<{ user: FirebaseUser; uid: string; email: string; idToken: string; createdNew: boolean }> {
  await authPersistenceReady;
  const cleanPhone = normalizeBdPhoneClient(phone) || phone.trim();
  const email = toAdminAuthEmail(cleanPhone);
  try {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const idToken = await cred.user.getIdToken();
    return {
      user: cred.user,
      uid: cred.user.uid,
      email,
      idToken,
      createdNew: true,
    };
  } catch (err: any) {
    if (err?.code === 'auth/email-already-in-use') {
      const cred = await signInWithEmailAndPassword(auth, email, password);
      const idToken = await cred.user.getIdToken();
      return {
        user: cred.user,
        uid: cred.user.uid,
        email,
        idToken,
        createdNew: false,
      };
    }
    throw err;
  }
}

export async function rollbackFirebaseAdminRegistration(
  user: FirebaseUser,
  createdNew: boolean
): Promise<void> {
  try {
    if (createdNew) {
      await deleteUser(user);
    } else {
      await signOut(auth);
    }
  } catch {
    await signOut(auth).catch(() => {});
  }
}

export async function signInFirebaseAdmin(
  phone: string,
  password: string
): Promise<{ uid: string | null; idToken: string | null; needsEnroll: boolean }> {
  await authPersistenceReady;
  const cleanPhone = normalizeBdPhoneClient(phone) || phone.trim();
  const email = toAdminAuthEmail(cleanPhone);
  try {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    const idToken = await cred.user.getIdToken();
    return { uid: cred.user.uid, idToken, needsEnroll: false };
  } catch (err: any) {
    const code = String(err?.code || '');
    if (
      code === 'auth/user-not-found' ||
      code === 'auth/invalid-credential' ||
      code === 'auth/wrong-password'
    ) {
      return { uid: null, idToken: null, needsEnroll: true };
    }
    throw err;
  }
}

export async function lockPrimaryAdminInFirestore(
  uid: string,
  phone: string,
  email: string
): Promise<void> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) {
    throw new Error('Firebase অ্যাডমিন সেশন পাওয়া যায়নি।');
  }
  const cleanPhone = normalizeBdPhoneClient(phone) || phone.trim();
  const lockRef = doc(db, 'admin_registry', 'lock_v2');
  const primaryRef = doc(db, 'admin_registry', 'primary_v2');
  const adminRef = doc(db, 'admins', uid);

  try {
    const existingLock = await getDoc(lockRef);
    if (existingLock.exists() && existingLock.data()?.locked === true) {
      return;
    }
    const batch = writeBatch(db);
    batch.set(adminRef, {
      uid,
      email,
      createdAt: serverTimestamp(),
    });
    batch.set(primaryRef, {
      uid,
      phone: cleanPhone,
      email,
      role: 'admin',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(lockRef, {
      locked: true,
      lockedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err: any) {
    if (err?.code === 'permission-denied' || String(err?.message || '').includes('insufficient permissions')) {
      handleFirestoreError(err, OperationType.WRITE, 'admin_registry/lock_v2');
    }
    throw err;
  }
}

export async function fetchAdminPrimaryFromFirestore(uid: string): Promise<{
  uid: string;
  phone: string;
  email: string;
  role: 'admin';
} | null> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return null;
  try {
    const snap = await getDoc(doc(db, 'admin_registry', 'primary_v2'));
    if (!snap.exists()) return null;
    const d = snap.data() as Record<string, any>;
    return {
      uid: String(d.uid || uid),
      phone: String(d.phone || ''),
      email: String(d.email || ''),
      role: 'admin',
    };
  } catch {
    return null;
  }
}

export async function syncAdminPrimaryPhoneInFirestore(phone: string): Promise<void> {
  if (!auth.currentUser || !isFirebaseAdminSessionEmail(auth.currentUser.email)) return;
  const cleanPhone = normalizeBdPhoneClient(phone);
  if (!cleanPhone) return;
  try {
    const ref = doc(db, 'admin_registry', 'primary_v2');
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    await updateDoc(ref, {
      phone: cleanPhone,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking mirror update
  }
}

export async function syncFirebaseAdminPassword(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) return;
  try {
    await updatePassword(user, newPassword);
  } catch (err: any) {
    if (err?.code === 'auth/requires-recent-login' && user.email && currentPassword) {
      try {
        const cred = EmailAuthProvider.credential(user.email, currentPassword);
        await reauthenticateWithCredential(user, cred);
        await updatePassword(user, newPassword);
      } catch {
        // Server scrypt hash remains authoritative
      }
    }
  }
}

export async function signOutFirebaseAdmin(): Promise<void> {
  try {
    await signOut(auth);
  } catch {
    // ignore signout errors
  }
}

function parseEntriesForFirestore(rawCfg?: string, channel: 'bkash' | 'nagad' = 'bkash'): MerchantEntry[] {
  if (!rawCfg) return [];
  try {
    const parsed = JSON.parse(rawCfg);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .slice(0, 25)
      .map((e: any, idx: number) => ({
        id: String(e?.id || `${channel}-${idx + 1}`).slice(0, 48),
        number: String(e?.number || '').trim().slice(0, 20),
        label: String(e?.label || '').trim().slice(0, 80),
        enabled: e?.enabled !== false,
        isPrimary: Boolean(e?.isPrimary),
      }))
      .filter((e) => e.number.length > 0);
  } catch {
    return [];
  }
}

export interface FirestorePaymentChannelsPayload {
  bkash_enabled: boolean;
  nagad_enabled: boolean;
  bkash_selection_mode: 'rotate' | 'primary';
  nagad_selection_mode: 'rotate' | 'primary';
  bkash_entries: MerchantEntry[];
  nagad_entries: MerchantEntry[];
  config_version: string;
}

export async function syncPaymentChannelsToFirestore(
  settings: Record<string, string>
): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return {
      ok: false,
      error: 'Firebase অ্যাডমিন সেশন সক্রিয় নয়—পেমেন্ট চ্যানেল Firestore-এ সেভ করতে পুনরায় লগইন করুন।',
    };
  }

  const bkashEntries = parseEntriesForFirestore(settings.bkash_merchants_config, 'bkash');
  const nagadEntries = parseEntriesForFirestore(settings.nagad_merchants_config, 'nagad');
  const payload = {
    bkash_enabled: settings.bkash_enabled !== 'false',
    nagad_enabled: settings.nagad_enabled !== 'false',
    bkash_selection_mode: settings.bkash_selection_mode === 'primary' ? 'primary' : 'rotate',
    nagad_selection_mode: settings.nagad_selection_mode === 'primary' ? 'primary' : 'rotate',
    bkash_entries: bkashEntries,
    nagad_entries: nagadEntries,
    config_version: String(settings.config_version || Date.now()).slice(0, 48),
    updatedByUid: user.uid,
    updatedAt: serverTimestamp(),
  };

  try {
    const channelRef = doc(db, 'public_config', 'payment_channels');
    await setDoc(channelRef, payload);
    // Read-back confirmation
    const snap = await getDoc(channelRef);
    if (!snap.exists()) {
      return { ok: false, error: 'Firestore-এ পেমেন্ট চ্যানেল যাচাই করা যায়নি।' };
    }
    return { ok: true };
  } catch (err: any) {
    console.warn('Firestore payment_channels sync skipped:', err?.message || err);
    return { ok: false, error: err?.message || 'Firebase পেমেন্ট চ্যানেল সংরক্ষণ ব্যর্থ হয়েছে।' };
  }
}

export async function fetchPaymentChannelsFromFirestore(): Promise<FirestorePaymentChannelsPayload | null> {
  await authPersistenceReady;
  if (!auth.currentUser) return null;
  try {
    const snap = await getDoc(doc(db, 'public_config', 'payment_channels'));
    if (!snap.exists()) return null;
    const d = snap.data() as Record<string, any>;
    return {
      bkash_enabled: d.bkash_enabled !== false,
      nagad_enabled: d.nagad_enabled !== false,
      bkash_selection_mode: d.bkash_selection_mode === 'primary' ? 'primary' : 'rotate',
      nagad_selection_mode: d.nagad_selection_mode === 'primary' ? 'primary' : 'rotate',
      bkash_entries: Array.isArray(d.bkash_entries) ? d.bkash_entries : [],
      nagad_entries: Array.isArray(d.nagad_entries) ? d.nagad_entries : [],
      config_version: String(d.config_version || '1'),
    };
  } catch {
    return null;
  }
}

const VALID_PRODUCT_SLUG_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function sanitizeProductDocPayload(product: Product, uid: string): Record<string, any> | null {
  const slug = String(product.slug || '').trim();
  if (!VALID_PRODUCT_SLUG_RE.test(slug)) return null;
  const price = Math.round(Number(product.price || 0) * 100) / 100;
  if (!Number.isFinite(price) || price < 1080 || price > 134000) return null;

  const avail =
    product.availability_status === 'out_of_stock' || product.availability_status === 'limited'
      ? product.availability_status
      : 'available';

  const docData: Record<string, any> = {
    slug,
    name_bn: String(product.name_bn || '').trim().slice(0, 160) || 'FRUVELLA Fruit',
    name_en: String(product.name_en || '').trim().slice(0, 160) || slug,
    origin_country: String(product.origin_country || '').trim().slice(0, 120) || 'Japan',
    category: String(product.category || '').trim().slice(0, 80) || 'বিদেশি ফল',
    weight_label: String(product.weight_label || '').trim().slice(0, 120) || '১ প্যাক',
    price,
    daily_return: Math.max(0, Math.min(10000000, Number(product.daily_return || 0))),
    total_return: Math.max(0, Math.min(100000000, Number(product.total_return || 0))),
    cycle_days: Math.max(1, Math.min(3650, Math.round(Number(product.cycle_days || 1)))),
    max_per_user: Math.max(1, Math.min(1000, Math.round(Number(product.max_per_user || 5)))),
    invite_bonus: Math.max(0, Math.min(1000000, Number(product.invite_bonus || 0))),
    upload_bonus: Math.max(0, Math.min(1000000, Number(product.upload_bonus || 0))),
    stock_qty: Math.max(0, Math.min(1000000, Number(product.stock_qty || 0))),
    availability_status: avail,
    image_key: String(product.image_key || 'yubari_melon').trim().slice(0, 80) || 'yubari_melon',
    is_active: product.is_active === 1 || (product.is_active as any) === true,
    sort_order: Math.max(0, Math.min(10000, Math.round(Number(product.sort_order ?? 99)))),
    updatedByUid: uid,
    updatedAt: serverTimestamp(),
  };

  const parseOptBonus = (val: unknown): number | null => {
    if (val === undefined || val === null || String(val).trim() === '') return null;
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(Math.min(1000000, n) * 100) / 100;
  };
  docData.tier_b_bonus = parseOptBonus(product.tier_b_bonus ?? (product as any).b_bonus);
  docData.tier_c_bonus = parseOptBonus(product.tier_c_bonus ?? (product as any).c_bonus);
  docData.tier_d_bonus = parseOptBonus(product.tier_d_bonus ?? (product as any).d_bonus);
  docData.b_bonus = docData.tier_b_bonus;
  docData.c_bonus = docData.tier_c_bonus;
  docData.d_bonus = docData.tier_d_bonus;

  if (product.description_bn !== undefined && product.description_bn !== null) {
    docData.description_bn = String(product.description_bn).slice(0, 600);
  }
  if (product.logo_badge !== undefined && product.logo_badge !== null && String(product.logo_badge).trim()) {
    docData.logo_badge = String(product.logo_badge).trim().slice(0, 80);
  }
  if (
    product.custom_image_url !== undefined &&
    product.custom_image_url !== null &&
    String(product.custom_image_url).trim().length > 0 &&
    String(product.custom_image_url).trim().length <= 700000
  ) {
    docData.custom_image_url = String(product.custom_image_url).trim();
  }

  return docData;
}

export async function syncProductToFirestore(product: Product): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return {
      ok: false,
      error: 'Firebase অ্যাডমিন সেশন সক্রিয় নয়—পণ্য Firestore-এ সেভ করতে পুনরায় লগইন করুন।',
    };
  }
  const payload = sanitizeProductDocPayload(product, user.uid);
  if (!payload) {
    return { ok: false, error: 'পণ্যের তথ্য সঠিক নয়।' };
  }
  try {
    await setDoc(doc(db, 'products', payload.slug), payload);
    return { ok: true };
  } catch (err: any) {
    console.warn(`Firestore product sync skipped (${payload.slug}):`, err?.message || err);
    return { ok: false, error: err?.message || 'Firebase পণ্য সংরক্ষণ ব্যর্থ হয়েছে।' };
  }
}

export async function deleteProductFromFirestore(slug: string): Promise<void> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) return;
  const cleanSlug = String(slug || '').trim();
  if (!VALID_PRODUCT_SLUG_RE.test(cleanSlug)) return;
  try {
    await deleteDoc(doc(db, 'products', cleanSlug));
  } catch (err: any) {
    console.warn(`Firestore product delete skipped (${cleanSlug}):`, err?.message || err);
  }
}

let lastSyncedProductsFingerprint = '';

export async function syncAllProductsToFirestore(
  products: Product[],
  force = false
): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return {
      ok: false,
      error: 'Firebase অ্যাডমিন সেশন সক্রিয় নয়—পণ্য Firestore-এ সেভ করতে পুনরায় লগইন করুন।',
    };
  }
  if (!Array.isArray(products) || products.length === 0) {
    return { ok: true };
  }

  const activeSorted = [...products]
    .filter((p) => p.is_active !== 0 && (p.is_active as any) !== false)
    .sort(
      (a, b) =>
        Number(a.price) - Number(b.price) ||
        Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999) ||
        Number(a.id ?? 0) - Number(b.id ?? 0)
    )
    .map((p, idx) => ({ ...p, sort_order: idx + 1 }));

  const inactiveSorted = [...products]
    .filter((p) => p.is_active === 0 || (p.is_active as any) === false)
    .map((p) => ({ ...p, sort_order: 9999 }));

  const normalizedProducts = [...activeSorted, ...inactiveSorted];

  const fp = JSON.stringify(
    normalizedProducts.map((p) => [
      p.slug,
      p.name_bn,
      p.price,
      p.daily_return,
      p.total_return,
      p.cycle_days,
      p.max_per_user,
      p.invite_bonus,
      p.upload_bonus,
      p.tier_b_bonus ?? null,
      p.tier_c_bonus ?? null,
      p.tier_d_bonus ?? null,
      p.stock_qty,
      p.is_active,
      p.sort_order,
      p.image_key,
      p.custom_image_url || '',
      p.logo_badge || '',
    ])
  );
  if (!force && lastSyncedProductsFingerprint === fp) return { ok: true };

  try {
    const batch = writeBatch(db);
    let count = 0;
    for (const p of normalizedProducts) {
      const payload = sanitizeProductDocPayload(p, user.uid);
      if (!payload) continue;
      batch.set(doc(db, 'products', payload.slug), payload);
      count++;
    }
    if (count > 0) {
      await batch.commit();
      lastSyncedProductsFingerprint = fp;
    }
    return { ok: true };
  } catch (err: any) {
    console.warn('Firestore products batch sync skipped:', err?.message || err);
    return { ok: false, error: err?.message || 'Firebase পণ্য সংরক্ষণ ব্যর্থ হয়েছে।' };
  }
}

export async function syncAppSettingsToFirestore(
  settings: Record<string, string>
): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return {
      ok: false,
      error: 'Firebase অ্যাডমিন সেশন সক্রিয় নয়—স্থায়ীভাবে Firestore-এ সেভ করতে অনুগ্রহ করে পুনরায় অ্যাডমিন লগইন করুন।',
    };
  }
  if (!settings) {
    return { ok: false, error: 'সেটিংস তথ্য পাওয়া যায়নি।' };
  }

  const toNum = (val: string | undefined, fallback: number, min: number, max: number) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  };

  let quickTopics: string[] = ['বিকাশ / নগদ পেমেন্ট নিয়ম', '২৪ ঘণ্টা লভ্যাংশ নিয়ম'];
  if (settings.support_quick_topics) {
    try {
      const parsed = JSON.parse(settings.support_quick_topics);
      if (Array.isArray(parsed)) {
        quickTopics = parsed
          .map((x) => String(x || '').trim())
          .filter(Boolean)
          .slice(0, 20);
      }
    } catch {
      // keep default
    }
  }

  const rawBasis = String(settings.referral_bonus_basis || 'daily_return');
  const referralBasis = ['daily_return', 'total_return', 'product_price'].includes(rawBasis)
    ? rawBasis
    : 'daily_return';

  const customLogo = String(settings.custom_logo_url || '').trim();
  const payload: Record<string, any> = {
    app_announcement: String(settings.app_announcement || '').slice(0, 500),
    site_base_url: String(settings.site_base_url || 'https://fruvella.xyz').slice(0, 200),
    login_bonus_enabled: settings.login_bonus_enabled !== 'false',
    login_bonus_amount: toNum(settings.login_bonus_amount, 200, 0, 1000000),
    referral_bonus_enabled: settings.referral_bonus_enabled !== 'false',
    referral_bonus_amount: toNum(settings.referral_bonus_amount, 120, 0, 1000000),
    product_bonus_amount: toNum(settings.product_bonus_amount, 80, 0, 1000000),
    referral_tier_b_percent: toNum(settings.referral_tier_b_percent, 15, 0, 100),
    referral_tier_c_percent: toNum(settings.referral_tier_c_percent, 7, 0, 100),
    referral_tier_d_percent: toNum(settings.referral_tier_d_percent, 4, 0, 100),
    referral_tier_b_amount: (() => {
      const s = String(settings.referral_tier_b_amount ?? '').trim();
      if (s === '') return '';
      const n = Number(s);
      return Number.isFinite(n) && n >= 0 ? String(Math.round(Math.min(1000000, n) * 100) / 100) : '';
    })(),
    referral_tier_c_amount: (() => {
      const s = String(settings.referral_tier_c_amount ?? '').trim();
      if (s === '') return '';
      const n = Number(s);
      return Number.isFinite(n) && n >= 0 ? String(Math.round(Math.min(1000000, n) * 100) / 100) : '';
    })(),
    referral_tier_d_amount: (() => {
      const s = String(settings.referral_tier_d_amount ?? '').trim();
      if (s === '') return '';
      const n = Number(s);
      return Number.isFinite(n) && n >= 0 ? String(Math.round(Math.min(1000000, n) * 100) / 100) : '';
    })(),
    referral_min_product_price: toNum(settings.referral_min_product_price, 0, 0, 10000000),
    referral_require_referrer_product: settings.referral_require_referrer_product === 'true',
    referral_referrer_min_product_price: toNum(settings.referral_referrer_min_product_price, 0, 0, 10000000),
    referral_bonus_basis: referralBasis,
    withdraw_fee_percent: toNum(settings.withdraw_fee_percent, 9, 0, 100),
    withdraw_time_label: String(settings.withdraw_time_label || '২৪ থেকে ৪৮ ঘণ্টা').slice(0, 80),
    min_withdraw: toNum(settings.min_withdraw, 200, 0, 1000000),
    min_topup: toNum(settings.min_topup, 200, 0, 1000000),
    target_days: toNum(settings.target_days, 10, 1, 3650),
    target_recharge_amount: toNum(settings.target_recharge_amount, 70000, 0, 100000000),
    target_bonus_amount: toNum(settings.target_bonus_amount, 8000, 0, 10000000),
    topup_enabled: settings.topup_enabled !== 'false',
    withdraw_enabled: settings.withdraw_enabled !== 'false',
    orders_enabled: settings.orders_enabled !== 'false',
    registration_enabled: settings.registration_enabled !== 'false',
    weekly_salary_enabled: settings.weekly_salary_enabled !== 'false',
    live_support_enabled: settings.live_support_enabled !== 'false',
    ai_enabled: settings.ai_enabled !== 'false',
    ai_referral_code_share_enabled: settings.ai_referral_code_share_enabled !== 'false',
    agent_referral_code_share_enabled: settings.agent_referral_code_share_enabled !== 'false',
    otp_require_admin_approval: settings.otp_require_admin_approval === 'true',
    password_reset_require_admin: settings.password_reset_require_admin !== 'false',
    support_agent_wait_seconds: toNum(settings.support_agent_wait_seconds, 30, 5, 600),
    first_window_hours: toNum(settings.first_window_hours, 24, 1, 720),
    second_window_hours: toNum(settings.second_window_hours, 24, 1, 720),
    missed_window_policy: String(settings.missed_window_policy || '').slice(0, 600),
    ai_custom_instructions: String(settings.ai_custom_instructions || '').slice(0, 600),
    support_quick_topics: quickTopics,
    config_version: String(settings.config_version || '1').slice(0, 48) || '1',
    updatedByUid: user.uid,
    updatedAt: serverTimestamp(),
  };

  if (settings.admin_referral_code && String(settings.admin_referral_code).trim()) {
    payload.admin_referral_code = String(settings.admin_referral_code).trim().slice(0, 64);
  }
  if (customLogo.length <= 700000) {
    payload.custom_logo_url = customLogo;
  }

  try {
    const appSettingsRef = doc(db, 'public_config', 'app_settings');
    await setDoc(appSettingsRef, payload, { merge: true });
    const snap = await getDoc(appSettingsRef);
    if (!snap.exists()) {
      return { ok: false, error: 'Firebase Firestore-এ সেটিংস যাচাই ব্যর্থ হয়েছে।' };
    }
    return { ok: true };
  } catch (err: any) {
    console.warn('Firestore app_settings sync skipped:', err?.message || err);
    return { ok: false, error: err?.message || 'Firebase Firestore-এ সেটিংস সেভ করা যায়নি।' };
  }
}

export async function syncMemberToFirestoreByAdmin(member: {
  firebase_uid?: string | null;
  name?: string;
  status?: 'active' | 'suspended';
  suspension_reason?: string | null;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  const uid = String(member?.firebase_uid || '').trim();
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email) || !uid) {
    return { ok: false, error: 'Firebase অ্যাডমিন সেশন বা সদস্য UID পাওয়া যায়নি।' };
  }
  try {
    const ref = doc(db, 'members', uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) return { ok: true };
    const updates: Record<string, any> = {
      status: member.status === 'suspended' ? 'suspended' : 'active',
      suspension_reason:
        member.status === 'suspended' && member.suspension_reason && String(member.suspension_reason).trim()
          ? String(member.suspension_reason).trim().slice(0, 300)
          : deleteField(),
      updatedAt: serverTimestamp(),
    };
    if (member.name && String(member.name).trim().length >= 2) {
      updates.name = String(member.name).trim().slice(0, 120);
    }
    await updateDoc(ref, updates);
    return { ok: true };
  } catch (err: any) {
    console.warn(`Firestore admin member mirror skipped (members/${uid}):`, err?.message || err);
    return { ok: false, error: err?.message || 'Firebase সদস্য তথ্য আপডেট ব্যর্থ হয়েছে।' };
  }
}

export async function updateMemberFieldsInFirestoreByAdmin(params: {
  firebaseUid?: string | null;
  name?: string;
  phone?: string;
  wallet_balance?: number;
  topup_wallet_balance?: number;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  const uid = String(params.firebaseUid || '').trim();
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email) || !uid) {
    return { ok: true };
  }
  try {
    const ref = doc(db, 'members', uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) return { ok: true };
    const updates: Record<string, any> = { updatedAt: serverTimestamp() };
    if (params.name !== undefined && String(params.name).trim().length >= 2) {
      updates.name = String(params.name).trim().slice(0, 120);
    }
    if (params.phone !== undefined) {
      const cleanPhone = normalizeBdPhoneClient(params.phone);
      if (cleanPhone) updates.phone = cleanPhone;
    }
    if (params.wallet_balance !== undefined && Number.isFinite(Number(params.wallet_balance)) && Number(params.wallet_balance) >= 0) {
      updates.wallet_balance = Math.round(Number(params.wallet_balance) * 100) / 100;
    }
    if (
      params.topup_wallet_balance !== undefined &&
      Number.isFinite(Number(params.topup_wallet_balance)) &&
      Number(params.topup_wallet_balance) >= 0
    ) {
      updates.topup_wallet_balance = Math.round(Number(params.topup_wallet_balance) * 100) / 100;
    }
    await updateDoc(ref, updates);
    invalidateAdminMembersCache();
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Firebase সদস্য তথ্য আপডেট ব্যর্থ হয়েছে।' };
  }
}

export async function updateMemberStatusInFirestoreByAdmin(params: {
  firebaseUid?: string | null;
  status: 'active' | 'suspended';
  reason?: string | null;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  const uid = String(params.firebaseUid || '').trim();
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email) || !uid) {
    return { ok: true };
  }
  try {
    const ref = doc(db, 'members', uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) return { ok: true };
    await updateDoc(ref, {
      status: params.status === 'suspended' ? 'suspended' : 'active',
      suspension_reason:
        params.status === 'suspended' && params.reason && String(params.reason).trim()
          ? String(params.reason).trim().slice(0, 300)
          : deleteField(),
      updatedAt: serverTimestamp(),
    });
    invalidateAdminMembersCache();
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Firebase স্ট্যাটাস আপডেট ব্যর্থ হয়েছে।' };
  }
}

export async function creditMemberInFirestoreByAdmin(params: {
  firebaseUid?: string | null;
  walletType: 'wallet_balance' | 'topup_wallet_balance';
  amount: number;
  transaction?: {
    tx_number: string;
    reference_id?: string | null;
    description_bn: string;
    created_at?: string;
  } | null;
  notification?: {
    title_bn: string;
    body_bn: string;
  } | null;
}): Promise<FirestoreSyncResult & { balanceAfter?: number }> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  const uid = String(params.firebaseUid || '').trim();
  const creditAmt = Number(params.amount);
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email) || !uid || !Number.isFinite(creditAmt) || creditAmt === 0) {
    return { ok: true };
  }
  try {
    const memRef = doc(db, 'members', uid);
    const txNum = String(params.transaction?.tx_number || `ADM_${Date.now()}`).trim();
    const txRef = doc(db, 'transactions', txNum);
    const notifRef = doc(db, 'notifications', `notif_${txNum}`);
    let computedAfter = 0;

    await runTransaction(db, async (tx) => {
      const mSnap = await tx.get(memRef);
      const txSnap = await tx.get(txRef);
      if (!mSnap.exists() || txSnap.exists()) {
        if (mSnap.exists()) {
          computedAfter = Number(mSnap.data()?.[params.walletType] || 0);
        }
        return;
      }
      const curBal = Number(mSnap.data()?.[params.walletType] || 0);
      computedAfter = Math.max(0, Math.round((curBal + creditAmt) * 100) / 100);
      tx.update(memRef, {
        [params.walletType]: computedAfter,
        updatedAt: serverTimestamp(),
      });
      tx.set(txRef, {
        tx_number: txNum,
        uid,
        type: 'admin_adjustment',
        amount: creditAmt,
        balance_after: computedAfter,
        status: 'completed',
        reference_id: params.transaction?.reference_id || 'ADMIN',
        description_bn: params.transaction?.description_bn || 'অ্যাডমিন কর্তৃক ব্যালেন্স সমন্বয়',
        created_at: params.transaction?.created_at || new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      if (params.notification) {
        tx.set(notifRef, {
          notif_id: `notif_${txNum}`,
          uid,
          title_bn: params.notification.title_bn,
          body_bn: params.notification.body_bn,
          category: 'payment',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
        });
      }
    });
    invalidateAdminMembersCache();
    return { ok: true, balanceAfter: computedAfter };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Firebase ব্যালেন্স সমন্বয় ব্যর্থ হয়েছে।' };
  }
}

export async function syncTopupVerificationToFirestoreByAdmin(params: {
  member: {
    firebase_uid?: string | null;
    wallet_balance?: number;
    topup_wallet_balance?: number;
  };
  topup: {
    request_number: string;
    amount: number;
    trx_id?: string;
    channel?: string;
    status: 'approved' | 'rejected';
    admin_note?: string | null;
    verified_at?: string | null;
  };
  transaction?: {
    tx_number: string;
    amount: number;
    balance_after: number;
    reference_id?: string | null;
    description_bn: string;
    created_at?: string;
  } | null;
  notification?: {
    title_bn: string;
    body_bn: string;
  } | null;
}): Promise<FirestoreSyncResult & { alreadyProcessed?: boolean; newTopupBalance?: number }> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  const uid = String(params.member?.firebase_uid || '').trim();
  const reqNum = String(params.topup?.request_number || '').trim();
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email)) {
    return {
      ok: false,
      error: 'Firebase অ্যাডমিন সেশন সক্রিয় নয়—টপ-আপ অনুমোদন Firestore-এ স্থায়ী করতে পুনরায় লগইন করুন।',
    };
  }
  if (!uid || !reqNum) {
    return { ok: true };
  }

  try {
    const memRef = doc(db, 'members', uid);
    const topRef = doc(db, 'topup_requests', reqNum);
    const deterministicTxId = `TOP_${reqNum}`;
    const detTxRef = doc(db, 'transactions', deterministicTxId);
    const extraTxNum = params.transaction?.tx_number ? String(params.transaction.tx_number).trim() : '';
    const extraTxRef = extraTxNum && extraTxNum !== deterministicTxId ? doc(db, 'transactions', extraTxNum) : null;
    const notifId = `notif_t_${reqNum}`;
    const notifRef = doc(db, 'notifications', notifId);
    let alreadyProcessed = false;
    let newTopupBalanceAfter = 0;
    let processedCreditAmount = 0;

    await runTransaction(db, async (tx) => {
      const mSnap = await tx.get(memRef);
      const topSnap = await tx.get(topRef);
      const detTxSnap = await tx.get(detTxRef);
      const extraTxSnap = extraTxRef ? await tx.get(extraTxRef) : null;

      // Strict double-credit / stale-replay guard:
      // 1) If topup_requests doc already left 'pending', never process again.
      // 2) If approved transaction doc already exists, never credit again.
      if (topSnap.exists() && topSnap.data()?.status !== 'pending') {
        alreadyProcessed = true;
        if (mSnap.exists()) {
          newTopupBalanceAfter = Number(mSnap.data()?.topup_wallet_balance || 0);
        }
        return;
      }
      if (params.topup.status === 'approved' && (detTxSnap.exists() || (extraTxSnap && extraTxSnap.exists()))) {
        alreadyProcessed = true;
        if (mSnap.exists()) {
          newTopupBalanceAfter = Number(mSnap.data()?.topup_wallet_balance || 0);
        }
        return;
      }

      const creditAmount = topSnap.exists()
        ? Number(topSnap.data()?.amount || params.topup.amount || 0)
        : Number(params.topup.amount || 0);
      processedCreditAmount = creditAmount;

      if (params.topup.status === 'approved' && mSnap.exists() && creditAmount > 0) {
        // Atomic increment on Firestore's authoritative balance — NEVER overwrite with stale SQLite!
        const currentFirestoreBal = Number(mSnap.data()?.topup_wallet_balance || 0);
        newTopupBalanceAfter = Math.max(0, Math.round((currentFirestoreBal + creditAmount) * 100) / 100);
        tx.update(memRef, {
          topup_wallet_balance: newTopupBalanceAfter,
          updatedAt: serverTimestamp(),
        });
      } else if (mSnap.exists()) {
        newTopupBalanceAfter = Number(mSnap.data()?.topup_wallet_balance || 0);
      }

      if (topSnap.exists()) {
        tx.update(topRef, {
          status: params.topup.status,
          verified_by: 'ADMIN',
          admin_note: params.topup.admin_note || (params.topup.status === 'approved' ? 'Success' : ''),
          verified_at: params.topup.verified_at || new Date().toISOString(),
          processed_at: serverTimestamp(),
        });
      }

      if (params.topup.status === 'approved' && !detTxSnap.exists()) {
        tx.set(detTxRef, {
          tx_number: extraTxNum || deterministicTxId,
          uid,
          type: 'topup',
          amount: creditAmount,
          balance_after: newTopupBalanceAfter,
          status: 'approved',
          reference_id: params.transaction?.reference_id || reqNum,
          description_bn:
            params.transaction?.description_bn ||
            `টপ-আপ অনুমোদিত (${String(params.topup.channel || 'bkash').toUpperCase()} TrxID: ${params.topup.trx_id || ''})`,
          created_at: params.transaction?.created_at || new Date().toISOString(),
          createdAt: serverTimestamp(),
        });
      }

      if (params.notification) {
        tx.set(notifRef, {
          notif_id: notifId,
          uid,
          title_bn: params.notification.title_bn,
          body_bn: params.notification.body_bn,
          category: 'payment',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
        });
      }
    });

    if (alreadyProcessed) {
      invalidateAdminMembersCache();
      return { ok: true, alreadyProcessed: true, newTopupBalance: newTopupBalanceAfter };
    }

    // Read-back confirmation that topup_requests (if present) or deterministic tx persisted
    const [topAfter, detTxAfter] = await Promise.all([getDoc(topRef), getDoc(detTxRef)]);
    if (topAfter.exists() && topAfter.data()?.status !== params.topup.status) {
      return { ok: false, error: 'Firestore-এ টপ-আপ স্ট্যাটাস যাচাই ব্যর্থ হয়েছে।' };
    }
    if (params.topup.status === 'approved' && !detTxAfter.exists()) {
      return { ok: false, error: 'Firestore-এ টপ-আপ লেনদেন সংরক্ষণ যাচাই ব্যর্থ হয়েছে।' };
    }

    if (params.topup.status === 'approved' && processedCreditAmount > 0) {
      await propagateTeamTargetRechargeByAdmin({
        buyerUid: uid,
        reqNum,
        amount: processedCreditAmount,
        verifiedAtIso: params.topup.verified_at || new Date().toISOString(),
      });
    }

    invalidateAdminMembersCache();
    return { ok: true, newTopupBalance: newTopupBalanceAfter };
  } catch (err: any) {
    console.warn(`Firestore admin topup sync failed (${reqNum}):`, err?.message || err);
    return {
      ok: false,
      error: err?.message || 'Firebase Firestore-এ টপ-আপ অনুমোদন সংরক্ষণ করা যায়নি।',
    };
  }
}

export async function propagateTeamTargetRechargeByAdmin(params: {
  buyerUid: string;
  reqNum: string;
  amount: number;
  verifiedAtIso: string;
}): Promise<void> {
  const adminUser = auth.currentUser;
  const cleanBuyerUid = String(params.buyerUid || '').trim();
  const cleanReqNum = String(params.reqNum || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128);
  const amount = Math.round(Number(params.amount || 0) * 100) / 100;
  if (
    !adminUser ||
    !isFirebaseAdminSessionEmail(adminUser.email) ||
    !cleanBuyerUid ||
    !cleanReqNum ||
    !Number.isFinite(amount) ||
    amount <= 0
  ) {
    return;
  }

  const tiers: Array<'B' | 'C' | 'D'> = ['B', 'C', 'D'];
  const visited = new Set<string>([cleanBuyerUid]);
  let currentUid = cleanBuyerUid;
  const verifiedAt = String(params.verifiedAtIso || new Date().toISOString()).slice(0, 64);

  try {
    for (const tier of tiers) {
      const mSnap = await getDoc(doc(db, 'members', currentUid)).catch(() => null);
      if (!mSnap?.exists()) break;
      const refCode = String(mSnap.data()?.referred_by_code || '').trim().toUpperCase();
      if (!refCode) break;
      const refIdxSnap = await getDoc(doc(db, 'member_referral_index', refCode)).catch(() => null);
      if (!refIdxSnap?.exists()) break;
      const uplineUid = String(refIdxSnap.data()?.uid || '').trim();
      if (!uplineUid || visited.has(uplineUid)) break;
      visited.add(uplineUid);

      const uplineSnap = await getDoc(doc(db, 'members', uplineUid)).catch(() => null);
      if (!uplineSnap?.exists()) {
        currentUid = uplineUid;
        continue;
      }

      await setDoc(doc(db, 'members', uplineUid, 'team_target_recharges', cleanReqNum), {
        req_num: cleanReqNum,
        tier,
        amount,
        verified_at: verifiedAt,
        createdAt: serverTimestamp(),
      });
      currentUid = uplineUid;
    }
  } catch (err: any) {
    console.warn(`Team target recharge propagation skipped (${cleanReqNum}):`, err?.message || err);
  }
}

export interface TargetBackfillResult {
  ok: boolean;
  scannedTopups: number;
  written: number;
  skipped: number;
  noUpline?: number;
  failed: number;
  totalMembers?: number;
  totalTopupDocs?: number;
  totalTopupTxDocs?: number;
  topupStatuses?: string;
  txStatuses?: string;
  readErrors?: string;
  error?: string;
}

const APPROVED_RECHARGE_STATUSES = new Set([
  'approved',
  'completed',
  'verified',
  'success',
  'paid',
  'succeeded',
  'accepted',
]);

function formatStatusCounts(map: Map<string, number>): string {
  if (map.size === 0) return 'none';
  return Array.from(map.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
}

function normalizeReqNum(raw: unknown): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^TOP_/i, '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 128);
  return cleaned;
}

export async function backfillTeamTargetRechargesByAdmin(): Promise<TargetBackfillResult> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email)) {
    return {
      ok: false,
      scannedTopups: 0,
      written: 0,
      skipped: 0,
      noUpline: 0,
      failed: 0,
      error: 'অ্যাডমিন Firebase সেশন সক্রিয় নয়—অনুগ্রহ করে অ্যাডমিন প্যানেলে লগইন করুন।',
    };
  }

  let scannedTopups = 0;
  let written = 0;
  let skipped = 0;
  let noUpline = 0;
  let failed = 0;

  const readErrorList: string[] = [];
  const [membersRes, topupsRes, txRes] = await Promise.allSettled([
    getDocs(query(collection(db, 'members'), limit(5000))),
    getDocs(query(collection(db, 'topup_requests'), limit(5000))),
    getDocs(query(collection(db, 'transactions'), limit(5000))),
  ]);

  if (membersRes.status === 'rejected') {
    readErrorList.push(`members: ${membersRes.reason?.code || membersRes.reason?.message || 'read_failed'}`);
  }
  if (topupsRes.status === 'rejected') {
    readErrorList.push(`topup_requests: ${topupsRes.reason?.code || topupsRes.reason?.message || 'read_failed'}`);
  }
  if (txRes.status === 'rejected') {
    readErrorList.push(`transactions: ${txRes.reason?.code || txRes.reason?.message || 'read_failed'}`);
  }

  const membersDocs = membersRes.status === 'fulfilled' ? membersRes.value.docs : [];
  const topupDocs = topupsRes.status === 'fulfilled' ? topupsRes.value.docs : [];
  const txDocs = txRes.status === 'fulfilled' ? txRes.value.docs : [];

  const memberByUid = new Map<string, Record<string, any>>();
  const uidByRefCode = new Map<string, string>();
  for (const md of membersDocs) {
    const mData = md.data() as Record<string, any>;
    memberByUid.set(md.id, mData);
    const refCode = String(mData.referral_code || '').trim().toUpperCase();
    const memCode = String(mData.member_code || '').trim().toUpperCase();
    if (refCode) uidByRefCode.set(refCode, md.id);
    if (memCode) uidByRefCode.set(memCode, md.id);
  }

  const topupStatusMap = new Map<string, number>();
  const txStatusMap = new Map<string, number>();
  let totalTopupTxDocs = 0;

  interface BackfillCandidate {
    buyerUid: string;
    reqNum: string;
    amount: number;
    verifiedAtIso: string;
  }

  const candidateByReqNum = new Map<string, BackfillCandidate>();

  const extractIso = (data: Record<string, any>): string => {
    for (const candidate of [data.verified_at, data.processed_at, data.createdAt, data.created_at, data.updatedAt]) {
      if (!candidate) continue;
      if (typeof candidate?.toMillis === 'function') {
        const ms = candidate.toMillis();
        if (Number.isFinite(ms) && ms > 0) return new Date(ms).toISOString().slice(0, 64);
      }
      const parsed = new Date(candidate).getTime();
      if (Number.isFinite(parsed) && parsed > 0) return new Date(parsed).toISOString().slice(0, 64);
    }
    return new Date().toISOString().slice(0, 64);
  };

  // Source 1: topup_requests (ALL statuses read without brittle where-filter)
  for (const td of topupDocs) {
    const tData = td.data() as Record<string, any>;
    const rawStatus = String(tData.status ?? '(missing)').trim();
    const normStatus = rawStatus.toLowerCase();
    topupStatusMap.set(rawStatus || '(empty)', (topupStatusMap.get(rawStatus || '(empty)') || 0) + 1);
    if (!APPROVED_RECHARGE_STATUSES.has(normStatus)) continue;

    const buyerUid = String(tData.uid || '').trim();
    const reqNum = normalizeReqNum(tData.request_number || td.id);
    const amount = Math.round(Number(tData.amount || 0) * 100) / 100;
    if (!buyerUid || !reqNum || !Number.isFinite(amount) || amount <= 0) {
      skipped++;
      continue;
    }
    if (!candidateByReqNum.has(reqNum)) {
      candidateByReqNum.set(reqNum, {
        buyerUid,
        reqNum,
        amount,
        verifiedAtIso: extractIso(tData),
      });
    }
  }

  // Source 2: transactions where type == 'topup' (catches older/migrated approved recharges)
  for (const xd of txDocs) {
    const xData = xd.data() as Record<string, any>;
    const txType = String(xData.type || '').trim().toLowerCase();
    if (txType !== 'topup' && txType !== 'recharge') continue;
    totalTopupTxDocs++;

    const rawStatus = String(xData.status ?? '(missing)').trim();
    const normStatus = rawStatus.toLowerCase();
    txStatusMap.set(rawStatus || '(empty)', (txStatusMap.get(rawStatus || '(empty)') || 0) + 1);
    if (!APPROVED_RECHARGE_STATUSES.has(normStatus)) continue;

    const buyerUid = String(xData.uid || '').trim();
    const reqNum = normalizeReqNum(xData.reference_id || xData.tx_number || xd.id);
    const amount = Math.round(Number(xData.amount || 0) * 100) / 100;
    if (!buyerUid || !reqNum || !Number.isFinite(amount) || amount <= 0) {
      skipped++;
      continue;
    }
    // Deduplicate against topup_requests so the same recharge is NEVER counted twice
    if (!candidateByReqNum.has(reqNum)) {
      candidateByReqNum.set(reqNum, {
        buyerUid,
        reqNum,
        amount,
        verifiedAtIso: extractIso(xData),
      });
    }
  }

  const tiers: Array<'B' | 'C' | 'D'> = ['B', 'C', 'D'];
  for (const item of candidateByReqNum.values()) {
    scannedTopups++;
    const visited = new Set<string>([item.buyerUid]);
    let currentUid = item.buyerUid;
    let foundAnyUpline = false;

    for (const tier of tiers) {
      const curMem = memberByUid.get(currentUid);
      if (!curMem) break;
      const refCode = String(curMem.referred_by_code || curMem.referrer_code || '').trim().toUpperCase();
      if (!refCode) break;
      const uplineUid = uidByRefCode.get(refCode) || '';
      if (!uplineUid || visited.has(uplineUid)) break;
      visited.add(uplineUid);
      if (!memberByUid.has(uplineUid)) {
        currentUid = uplineUid;
        continue;
      }

      foundAnyUpline = true;
      const targetRef = doc(db, 'members', uplineUid, 'team_target_recharges', item.reqNum);
      try {
        // Non-destructive & idempotent: never overwrite or delete an existing doc
        const existing = await getDoc(targetRef);
        if (existing.exists()) {
          skipped++;
        } else {
          await setDoc(targetRef, {
            req_num: item.reqNum,
            tier,
            amount: item.amount,
            verified_at: item.verifiedAtIso,
            createdAt: serverTimestamp(),
          });
          written++;
        }
      } catch {
        failed++;
      }
      currentUid = uplineUid;
    }

    if (!foundAnyUpline) {
      noUpline++;
    }
  }

  if (membersRes.status === 'rejected' && topupsRes.status === 'rejected' && txRes.status === 'rejected') {
    return {
      ok: false,
      scannedTopups: 0,
      written: 0,
      skipped: 0,
      noUpline: 0,
      failed: 0,
      totalMembers: 0,
      totalTopupDocs: 0,
      totalTopupTxDocs: 0,
      topupStatuses: 'none',
      txStatuses: 'none',
      readErrors: readErrorList.join(' | '),
      error: `Firestore পড়ার permission বা নেটওয়ার্ক ত্রুটি: ${readErrorList.join(' | ')}`,
    };
  }

  invalidateAdminMembersCache();
  return {
    ok: true,
    scannedTopups,
    written,
    skipped,
    noUpline,
    failed,
    totalMembers: membersDocs.length,
    totalTopupDocs: topupDocs.length,
    totalTopupTxDocs,
    topupStatuses: formatStatusCounts(topupStatusMap),
    txStatuses: formatStatusCounts(txStatusMap),
    readErrors: readErrorList.length > 0 ? readErrorList.join(' | ') : undefined,
  };
}

export async function syncWithdrawVerificationToFirestoreByAdmin(params: {
  firebaseUid?: string | null;
  withdrawal: {
    request_number: string;
    amount: number;
    net_amount?: number;
    status: 'approved' | 'rejected';
    admin_note?: string | null;
    processed_at?: string | null;
  };
  notification?: {
    title_bn: string;
    body_bn: string;
  } | null;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  const uid = String(params.firebaseUid || '').trim();
  const reqNum = String(params.withdrawal?.request_number || '').trim();
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email) || !uid || !reqNum) {
    return { ok: true };
  }
  try {
    const wRef = doc(db, 'withdraw_requests', reqNum);
    const memRef = doc(db, 'members', uid);
    const txwRef = doc(db, 'transactions', `TXW_${reqNum}`);
    const wdTxRef = doc(db, 'transactions', `WD_${reqNum}`);
    const rfdTxRef = doc(db, 'transactions', `RFD_${reqNum}`);
    const notifId = `notif_w_${reqNum}`;
    const notifRef = doc(db, 'notifications', notifId);

    await runTransaction(db, async (tx) => {
      const [wSnap, mSnap, txwSnap, wdTxSnap, rfdTxSnap] = await Promise.all([
        tx.get(wRef),
        tx.get(memRef),
        tx.get(txwRef),
        tx.get(wdTxRef),
        tx.get(rfdTxRef),
      ]);
      if (wSnap.exists() && wSnap.data()?.status !== 'pending') {
        return;
      }
      if (wSnap.exists()) {
        tx.update(wRef, {
          status: params.withdrawal.status,
          admin_note: params.withdrawal.admin_note || '',
          processed_at: params.withdrawal.processed_at || new Date().toISOString(),
        });
      }
      const nextTxStatus = params.withdrawal.status === 'approved' ? 'completed' : 'rejected';
      if (txwSnap.exists()) {
        tx.update(txwRef, { status: nextTxStatus });
      }
      if (wdTxSnap.exists()) {
        tx.update(wdTxRef, { status: nextTxStatus });
      }
      if (params.withdrawal.status === 'rejected' && mSnap.exists() && !rfdTxSnap.exists()) {
        const refundAmt = wSnap.exists() ? Number(wSnap.data()?.amount || params.withdrawal.amount) : Number(params.withdrawal.amount);
        const curWallet = Number(mSnap.data()?.wallet_balance || 0);
        const nextWallet = Math.round((curWallet + refundAmt) * 100) / 100;
        tx.update(memRef, {
          wallet_balance: nextWallet,
          updatedAt: serverTimestamp(),
        });
        tx.set(rfdTxRef, {
          tx_number: `RFD_${reqNum}`,
          uid,
          type: 'withdraw_refund',
          amount: refundAmt,
          balance_after: nextWallet,
          status: 'completed',
          reference_id: reqNum,
          description_bn: `প্রত্যাহার ফেরত (${reqNum})`,
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
        });
      }
      if (params.notification) {
        tx.set(notifRef, {
          notif_id: notifId,
          uid,
          title_bn: params.notification.title_bn,
          body_bn: params.notification.body_bn,
          category: 'payment',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
        });
      }
    });
    invalidateAdminMembersCache();
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Firebase প্রত্যাহার সিঙ্ক ব্যর্থ হয়েছে।' };
  }
}

export async function syncOrderMutationToFirestoreByAdmin(params: {
  firebaseUid?: string | null;
  orderNumber: string;
  orderFields: Record<string, any>;
  memberBalances?: {
    wallet_balance?: number;
    pending_amount?: number;
    product_bonus_total?: number;
  } | null;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  const uid = String(params.firebaseUid || '').trim();
  const orderNum = String(params.orderNumber || '').trim();
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email) || !uid || !orderNum) {
    return { ok: true };
  }
  try {
    const globalOrdRef = doc(db, 'orders', orderNum);
    const subOrdRef = doc(db, 'members', uid, 'orders', orderNum);
    const memRef = doc(db, 'members', uid);
    const [gSnap, sSnap, mSnap] = await Promise.all([
      getDoc(globalOrdRef),
      getDoc(subOrdRef),
      params.memberBalances ? getDoc(memRef) : Promise.resolve(null),
    ]);
    const batch = writeBatch(db);
    let wrote = false;
    const cleanUpdates: Record<string, any> = { updatedAt: serverTimestamp() };
    const allowedOrderKeys = ['status', 'daily_payout_amount', 'total_days', 'first_24h_ends_at', 'second_24h_ends_at'];
    for (const k of allowedOrderKeys) {
      if (params.orderFields[k] !== undefined) {
        cleanUpdates[k] = params.orderFields[k];
      }
    }
    if (gSnap.exists()) {
      batch.update(globalOrdRef, cleanUpdates);
      wrote = true;
    }
    if (sSnap.exists()) {
      batch.update(subOrdRef, cleanUpdates);
      wrote = true;
    }
    if (params.memberBalances && mSnap?.exists()) {
      const mUpd: Record<string, any> = { updatedAt: serverTimestamp() };
      if (params.memberBalances.wallet_balance !== undefined) mUpd.wallet_balance = Math.max(0, Number(params.memberBalances.wallet_balance));
      if (params.memberBalances.pending_amount !== undefined) mUpd.pending_amount = Math.max(0, Number(params.memberBalances.pending_amount));
      if (params.memberBalances.product_bonus_total !== undefined) mUpd.product_bonus_total = Math.max(0, Number(params.memberBalances.product_bonus_total));
      batch.update(memRef, mUpd);
      wrote = true;
    }
    if (wrote) await batch.commit();
    invalidateAdminMembersCache();
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Firebase অর্ডার সিঙ্ক ব্যর্থ হয়েছে।' };
  }
}

export async function fetchAllTopupsFromFirestoreByAdmin(): Promise<TopupRequest[]> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email)) return [];
  try {
    const [topSnap, membersList] = await Promise.all([
      getDocs(query(collection(db, 'topup_requests'), orderBy('createdAt', 'desc'), limit(100))),
      fetchAllMembersFromFirestoreByAdmin().catch(() => [] as UserProfile[]),
    ]);
    const memberByUid = new Map<string, UserProfile>();
    for (const m of membersList) {
      if (m.firebase_uid) memberByUid.set(m.firebase_uid, m);
    }
    return topSnap.docs.map((d, idx) => {
      const data = d.data() as Record<string, any>;
      const uid = String(data.uid || '');
      const mem = memberByUid.get(uid);
      return {
        id: idx + 1,
        request_number: String(data.request_number || d.id),
        user_id: mem?.id || 0,
        firebase_uid: uid,
        member_name: mem?.name || String(data.member_code || 'সদস্য'),
        member_phone: mem?.phone || String(data.sender_number || ''),
        member_code: mem?.member_code || String(data.member_code || ''),
        channel: (data.channel === 'nagad' ? 'nagad' : 'bkash') as 'bkash' | 'nagad',
        amount: Number(data.amount || 0),
        trx_id: String(data.trx_id || ''),
        sender_number: data.sender_number ? String(data.sender_number) : undefined,
        receiver_number: data.receiver_number ? String(data.receiver_number) : (data.target_number ? String(data.target_number) : undefined),
        screenshot_url: data.screenshot_url ? String(data.screenshot_url) : undefined,
        status: (data.status === 'approved' || data.status === 'rejected' ? data.status : 'pending') as TopupRequest['status'],
        admin_note: data.admin_note ? String(data.admin_note) : undefined,
        verified_by: data.verified_by ? String(data.verified_by) : undefined,
        verified_at: data.verified_at ? String(data.verified_at) : undefined,
        created_at:
          typeof data.createdAt?.toDate === 'function'
            ? data.createdAt.toDate().toISOString()
            : String(data.created_at || new Date().toISOString()),
        _firestoreOnly: true,
      };
    });
  } catch {
    return [];
  }
}

export async function logErrorToFirestore(params: {
  source: string;
  action: string;
  severity?: 'error' | 'warn' | 'critical';
  message: string;
  details?: Record<string, any>;
}): Promise<void> {
  try {
    await authPersistenceReady;
    const user = auth.currentUser;
    if (!user) return;
    const logId = `ERR_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    await setDoc(doc(db, 'error_logs', logId), {
      log_id: logId,
      uid: user.uid,
      source: String(params.source || 'client').slice(0, 80),
      action: String(params.action || 'unknown').slice(0, 100),
      severity: params.severity || 'error',
      message: String(params.message || 'Unknown error').slice(0, 500),
      details_json: params.details ? JSON.stringify(params.details).slice(0, 2000) : '',
      created_at: new Date().toISOString(),
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking error telemetry
  }
}

export async function saveConfigSnapshotToFirestore(params: {
  settings: Record<string, string>;
  products: Product[];
  summaryBn: string;
  createdBy?: string;
}): Promise<void> {
  try {
    await authPersistenceReady;
    const user = auth.currentUser;
    if (!user || !isFirebaseAdminSessionEmail(user.email)) return;
    const versionId = `CFG_${Date.now()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const configVersion = String(params.settings?.config_version || Date.now());
    await setDoc(doc(db, 'config_snapshots', versionId), {
      version_id: versionId,
      config_version: configVersion,
      created_by: String(params.createdBy || user.email || 'Admin').slice(0, 120),
      summary_bn: String(params.summaryBn || 'অ্যাডমিন কনফিগারেশন আপডেট').slice(0, 300),
      settings_json: JSON.stringify(params.settings || {}),
      products_json: JSON.stringify(params.products || []),
      created_at: new Date().toISOString(),
      createdAt: serverTimestamp(),
    });
  } catch (err: any) {
    console.warn('Firestore config_snapshots write skipped:', err?.message || err);
  }
}

export async function fetchConfigSnapshotsFromFirestore(): Promise<ConfigSnapshot[]> {
  try {
    await authPersistenceReady;
    const user = auth.currentUser;
    if (!user || !isFirebaseAdminSessionEmail(user.email)) return [];
    const snap = await getDocs(
      query(collection(db, 'config_snapshots'), orderBy('createdAt', 'desc'), limit(25))
    );
    return snap.docs.map((d, idx) => {
      const data = d.data();
      return {
        id: idx + 1,
        version_id: String(data.version_id || d.id),
        config_version: String(data.config_version || '1'),
        created_by: String(data.created_by || 'Admin'),
        summary_bn: String(data.summary_bn || 'অ্যাডমিন আপডেট'),
        created_at: String(data.created_at || new Date().toISOString()),
      };
    });
  } catch {
    return [];
  }
}

export async function rollbackConfigSnapshotInFirestore(versionId: string): Promise<{
  settings: Record<string, string>;
  products: Product[];
} | null> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) return null;
  const snap = await getDoc(doc(db, 'config_snapshots', versionId));
  if (!snap.exists()) return null;
  const data = snap.data();
  const parsedSettings: Record<string, string> = JSON.parse(String(data.settings_json || '{}'));
  const parsedProducts: Product[] = JSON.parse(String(data.products_json || '[]'));
  const nextVersion = String(Date.now());
  parsedSettings.config_version = nextVersion;

  await syncAppSettingsToFirestore(parsedSettings);
  await syncPaymentChannelsToFirestore(parsedSettings);
  if (Array.isArray(parsedProducts) && parsedProducts.length > 0) {
    await syncAllProductsToFirestore(parsedProducts, true);
  }
  await saveConfigSnapshotToFirestore({
    settings: parsedSettings,
    products: parsedProducts,
    summaryBn: `রোলব্যাক সম্পন্ন (${versionId})`,
    createdBy: user.email || 'Admin',
  });
  return { settings: parsedSettings, products: parsedProducts };
}

let _cachedAdminMembers: { ts: number; list: UserProfile[] } | null = null;
const ADMIN_MEMBERS_CACHE_MS = 60_000;

export function invalidateAdminMembersCache() {
  _cachedAdminMembers = null;
}

export async function fetchAllMembersFromFirestoreByAdmin(forceRefresh = false): Promise<UserProfile[]> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email)) return [];
  if (!forceRefresh && _cachedAdminMembers && Date.now() - _cachedAdminMembers.ts < ADMIN_MEMBERS_CACHE_MS) {
    return _cachedAdminMembers.list;
  }
  try {
    const snap = await getDocs(query(collection(db, 'members'), limit(50)));
    const list = snap.docs.map((d, i) => {
      const data = d.data() as Record<string, any>;
      return {
        id: Number(data.id || i + 1),
        firebase_uid: d.id,
        member_code: String(data.member_code || 'FRV-200001'),
        name: String(data.name || 'সদস্য'),
        phone: String(data.phone || ''),
        role: 'member' as const,
        status: (data.status === 'suspended' ? 'suspended' : 'active') as 'active' | 'suspended',
        suspension_reason: data.suspension_reason ? String(data.suspension_reason) : null,
        referral_code: String(data.referral_code || ''),
        referred_by_admin: data.referred_by_admin ? 1 : 0,
        referred_by_code: data.referred_by_code ? String(data.referred_by_code) : null,
        wallet_balance: Number(data.wallet_balance || 0),
        topup_wallet_balance: Number(data.topup_wallet_balance || 0),
        pending_amount: Number(data.pending_amount || 0),
        received_amount: Number(data.received_amount || 0),
        referral_bonus_total: Number(data.referral_bonus_total || 0),
        product_bonus_total: Number(data.product_bonus_total || 0),
        is_migrated: data.is_migrated ? 1 : 0,
        legacy_member_id: data.legacy_member_id ? String(data.legacy_member_id) : null,
        migration_verified: data.migration_verified ? 1 : 0,
        login_bonus_awarded: data.login_bonus_awarded ? 1 : 0,
        created_at:
          typeof data.createdAt?.toDate === 'function'
            ? data.createdAt.toDate().toISOString()
            : String(data.created_at || new Date().toISOString()),
      };
    });
    _cachedAdminMembers = { ts: Date.now(), list };
    return list;
  } catch {
    return _cachedAdminMembers?.list || [];
  }
}

export async function deleteMemberFromFirestoreByAdmin(params: {
  firebaseUid?: string | null;
  phone?: string | null;
  referralCode?: string | null;
}): Promise<FirestoreSyncResult & { deletedUid?: string }> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email)) {
    return {
      ok: false,
      error: 'Firebase অ্যাডমিন সেশন সক্রিয় নয়—Firebase থেকে সদস্য ডিলিট করতে পুনরায় অ্যাডমিন লগইন করুন।',
    };
  }

  try {
    const cleanPhone = params.phone ? normalizeBdPhoneClient(params.phone) || String(params.phone).trim() : '';
    let targetUid = String(params.firebaseUid || '').trim();
    let targetPhone = cleanPhone;
    let targetRefCode = String(params.referralCode || '').trim();
    let targetMemberCode = '';
    let settledSnapshot: Record<string, any> = {};

    if (!targetUid && cleanPhone) {
      const pSnap = await getDoc(doc(db, 'phone_index', cleanPhone)).catch(() => null);
      if (pSnap?.exists()) {
        targetUid = String(pSnap.data().uid || '').trim();
      }
    }

    if (!targetUid && cleanPhone) {
      const mQuery = await getDocs(
        query(collection(db, 'members'), where('phone', '==', cleanPhone), limit(1))
      ).catch(() => null);
      if (mQuery && !mQuery.empty) {
        targetUid = mQuery.docs[0].id;
      }
    }

    if (targetUid) {
      const mSnap = await getDoc(doc(db, 'members', targetUid)).catch(() => null);
      if (mSnap?.exists()) {
        const md = mSnap.data() as Record<string, any>;
        if (!targetPhone && md.phone) targetPhone = String(md.phone).trim();
        if (!targetRefCode && md.referral_code) targetRefCode = String(md.referral_code).trim();
        if (md.member_code) targetMemberCode = String(md.member_code).trim();
        settledSnapshot = {
          member_code: targetMemberCode || null,
          settled_wallet_balance: Number(md.wallet_balance || 0),
          settled_topup_wallet_balance: Number(md.topup_wallet_balance || 0),
          settled_pending_amount: Number(md.pending_amount || 0),
          settled_referral_bonus_total: Number(md.referral_bonus_total || 0),
          settled_product_bonus_total: Number(md.product_bonus_total || 0),
        };
      }
    }

    if (!targetUid && !targetPhone) {
      return { ok: false, error: 'সদস্যের তথ্য পাওয়া যায়নি।' };
    }

    const normalizedTargetPhone = targetPhone ? normalizeBdPhoneClient(targetPhone) || targetPhone : '';
    const deletedAtIso = new Date().toISOString();

    // 1. Delete phone_index, legacy_accounts, deleted_members/del_phone_*, and member profile FIRST
    // so secondary subcollection cleanup can never leave the phone number locked or blocked!
    if (normalizedTargetPhone && /^01[0-9]{9}$/.test(normalizedTargetPhone)) {
      await Promise.all([
        deleteDoc(doc(db, 'phone_index', normalizedTargetPhone)).catch((err) => {
          console.warn('phone_index delete failed:', normalizedTargetPhone, err?.message || err);
        }),
        deleteDoc(doc(db, 'legacy_accounts', normalizedTargetPhone)).catch(() => {}),
        deleteDoc(doc(db, 'deleted_members', `del_phone_${normalizedTargetPhone}`)).catch(() => {}),
        deleteDoc(doc(db, 'deleted_members', `del_${normalizedTargetPhone}`)).catch(() => {}),
      ]);
    }
    if (targetUid) {
      await Promise.all([
        deleteDoc(doc(db, 'members', targetUid)).catch(() => {}),
        deleteDoc(doc(db, 'invite_bonus_claims', targetUid)).catch(() => {}),
        setDoc(doc(db, 'deleted_members', `del_uid_${targetUid}`), {
          uid: targetUid,
          phone: null,
          member_code: targetMemberCode || null,
          referral_code: targetRefCode || null,
          deleted_at: deletedAtIso,
          deleted_by: adminUser.uid,
          createdAt: serverTimestamp(),
        }).catch(() => {}),
        deleteDoc(doc(db, 'deleted_members', `del_${targetUid}`)).catch(() => {}),
      ]);
    }
    if (targetRefCode) {
      await deleteDoc(doc(db, 'member_referral_index', targetRefCode)).catch(() => {});
    }

    // 2. Permanently purge all member subcollections, orders, transactions,
    //    topups, withdrawals, claims, payment accounts, otps, phone_index, and tickets from Firestore:
    const purgeQuery = async (buildQuery: () => ReturnType<typeof query>) => {
      try {
        for (let iter = 0; iter < 25; iter++) {
          const snap = await getDocs(buildQuery()).catch(() => null);
          if (!snap || snap.empty) break;
          for (let i = 0; i < snap.docs.length; i += 400) {
            const batch = writeBatch(db);
            for (const d of snap.docs.slice(i, i + 400)) {
              batch.delete(d.ref);
            }
            await batch.commit().catch(() => {});
          }
          if (snap.docs.length < 300) break;
        }
      } catch {
        // non-blocking secondary collection purge
      }
    };

    const purgeTicketThread = async (buildQuery: () => ReturnType<typeof query>) => {
      try {
        for (let iter = 0; iter < 10; iter++) {
          const tSnap = await getDocs(buildQuery()).catch(() => null);
          if (!tSnap || tSnap.empty) break;
          for (const tDoc of tSnap.docs) {
            await purgeQuery(() => query(collection(db, `support_tickets/${tDoc.id}/messages`), limit(300)));
          }
          for (let i = 0; i < tSnap.docs.length; i += 400) {
            const batch = writeBatch(db);
            for (const d of tSnap.docs.slice(i, i + 400)) {
              batch.delete(d.ref);
            }
            await batch.commit().catch(() => {});
          }
          if (tSnap.docs.length < 50) break;
        }
      } catch {
        // non-blocking ticket cleanup
      }
    };

    // Collect any order numbers from subcollection so global /orders/{orderNumber} is also wiped
    const extraGlobalOrderRefs: Array<ReturnType<typeof doc>> = [];
    if (targetUid) {
      const mOrdSnap = await getDocs(query(collection(db, `members/${targetUid}/orders`), limit(300))).catch(() => null);
      if (mOrdSnap) {
        for (const d of mOrdSnap.docs) {
          extraGlobalOrderRefs.push(doc(db, 'orders', d.id));
        }
      }
      await purgeTicketThread(() => query(collection(db, 'support_tickets'), where('uid', '==', targetUid), limit(50)));
      await Promise.all([
        purgeQuery(() => query(collection(db, `members/${targetUid}/orders`), limit(300))),
        purgeQuery(() => query(collection(db, `members/${targetUid}/target_claims`), limit(300))),
        purgeQuery(() => query(collection(db, 'orders'), where('uid', '==', targetUid), limit(300))),
        purgeQuery(() => query(collection(db, 'transactions'), where('uid', '==', targetUid), limit(300))),
        purgeQuery(() => query(collection(db, 'topup_requests'), where('uid', '==', targetUid), limit(300))),
        purgeQuery(() => query(collection(db, 'withdraw_requests'), where('uid', '==', targetUid), limit(300))),
        purgeQuery(() => query(collection(db, 'payment_accounts'), where('uid', '==', targetUid), limit(300))),
        purgeQuery(() => query(collection(db, 'payment_change_requests'), where('uid', '==', targetUid), limit(300))),
        purgeQuery(() => query(collection(db, 'weekly_salary_claims'), where('uid', '==', targetUid), limit(300))),
        purgeQuery(() => query(collection(db, 'notifications'), where('uid', '==', targetUid), limit(300))),
        purgeQuery(() => query(collection(db, 'otps'), where('uid', '==', targetUid), limit(300))),
        purgeQuery(() => query(collection(db, 'password_reset_tokens'), where('uid', '==', targetUid), limit(300))),
        purgeQuery(() => query(collection(db, 'support_media'), where('uid', '==', targetUid), limit(100))),
        purgeQuery(() => query(collection(db, 'phone_index'), where('uid', '==', targetUid), limit(50))),
        purgeQuery(() => query(collection(db, 'member_referral_index'), where('uid', '==', targetUid), limit(50))),
      ]);
    }

    if (normalizedTargetPhone && /^01[0-9]{9}$/.test(normalizedTargetPhone)) {
      await purgeTicketThread(() =>
        query(collection(db, 'support_tickets'), where('guest_phone', '==', normalizedTargetPhone), limit(50))
      );
      await Promise.all([
        purgeQuery(() => query(collection(db, 'otps'), where('phone', '==', normalizedTargetPhone), limit(300))),
        purgeQuery(() =>
          query(collection(db, 'password_reset_tokens'), where('phone', '==', normalizedTargetPhone), limit(300))
        ),
        purgeQuery(() =>
          query(collection(db, 'topup_requests'), where('sender_number', '==', normalizedTargetPhone), limit(300))
        ),
        purgeQuery(() =>
          query(collection(db, 'withdraw_requests'), where('account_number', '==', normalizedTargetPhone), limit(300))
        ),
        purgeQuery(() => query(collection(db, 'members'), where('phone', '==', normalizedTargetPhone), limit(50))),
      ]);
    }

    for (let i = 0; i < extraGlobalOrderRefs.length; i += 400) {
      const batch = writeBatch(db);
      for (const r of extraGlobalOrderRefs.slice(i, i + 400)) {
        batch.delete(r);
      }
      await batch.commit().catch(() => {});
    }

    // Final read-back verification so phone_index, legacy_accounts & deleted_members phone lock are guaranteed gone
    if (normalizedTargetPhone && /^01[0-9]{9}$/.test(normalizedTargetPhone)) {
      await Promise.all([
        deleteDoc(doc(db, 'phone_index', normalizedTargetPhone)).catch(() => {}),
        deleteDoc(doc(db, 'legacy_accounts', normalizedTargetPhone)).catch(() => {}),
        deleteDoc(doc(db, 'deleted_members', `del_phone_${normalizedTargetPhone}`)).catch(() => {}),
      ]);
      const [remainIdx, remainLegacy] = await Promise.all([
        getDoc(doc(db, 'phone_index', normalizedTargetPhone)).catch(() => null),
        getDoc(doc(db, 'legacy_accounts', normalizedTargetPhone)).catch(() => null),
      ]);
      if (remainIdx?.exists() || remainLegacy?.exists()) {
        const stuck = [
          remainIdx?.exists() ? `phone_index/${normalizedTargetPhone}` : '',
          remainLegacy?.exists() ? `legacy_accounts/${normalizedTargetPhone}` : '',
        ].filter(Boolean).join(', ');
        return {
          ok: false,
          error: `Firestore থেকে নম্বরটি এখনো মুছে যায়নি (${stuck})। অনুগ্রহ করে অ্যাডমিন প্যানেলে Firebase অ্যাডমিন সেশনসহ পুনরায় লগইন করে আবার চেষ্টা করুন।`,
        };
      }
    }
    invalidateAdminMembersCache();

    // 3. Safely settle downline referral links pointing to this deleted member's referral code
    if (targetRefCode) {
      const downlineSnap = await getDocs(
        query(collection(db, 'members'), where('referred_by_code', '==', targetRefCode), limit(300))
      ).catch(() => null);
      if (downlineSnap && !downlineSnap.empty) {
        const downlineDocs = downlineSnap.docs.filter((d) => d.id !== targetUid);
        for (let i = 0; i < downlineDocs.length; i += 400) {
          const updBatch = writeBatch(db);
          for (const d of downlineDocs.slice(i, i + 400)) {
            updBatch.update(d.ref, {
              referred_by_code: deleteField(),
              updatedAt: serverTimestamp(),
            });
          }
          await updBatch.commit();
        }
      }
    }

    // 4. Record permanent deletion in audit log
    await setDoc(doc(db, 'audit_logs', `del_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`), {
      action: 'PERMANENT_DELETE_MEMBER_ACCOUNT',
      actor_uid: adminUser.uid,
      actor_name: adminUser.email || 'FRUVELLA Admin',
      target_type: 'user',
      target_id: targetMemberCode || targetUid || normalizedTargetPhone,
      details_json: JSON.stringify({
        uid: targetUid || null,
        phone: normalizedTargetPhone || null,
        referral_code: targetRefCode || null,
      }),
      created_at: deletedAtIso,
      createdAt: serverTimestamp(),
    }).catch(() => {});

    return { ok: true, deletedUid: targetUid || undefined };
  } catch (err: any) {
    console.warn('Firestore member delete error:', err?.message || err);
    return {
      ok: false,
      error: err?.message || 'Firebase Firestore থেকে সদস্য ডিলিট করা যায়নি।',
    };
  }
}

export async function wipeAllMembersFromFirestoreByAdmin(): Promise<
  FirestoreSyncResult & { deletedMembersCount?: number; skippedAdminsCount?: number }
> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email)) {
    return {
      ok: false,
      error: 'Firebase অ্যাডমিন সেশন সক্রিয় নয়—সব সদস্য ডিলিট করতে পুনরায় অ্যাডমিন লগইন করুন।',
    };
  }

  try {
    // 1. Protect Primary Admin strictly (auth UID + admin_registry/lock_v2 UID & phone)
    const protectedUids = new Set<string>([adminUser.uid]);
    const protectedPhones = new Set<string>();
    const lockSnap = await getDoc(doc(db, 'admin_registry', 'lock_v2')).catch(() => null);
    if (lockSnap?.exists()) {
      const ld = lockSnap.data() as Record<string, any>;
      for (const k of ['uid', 'admin_uid', 'adminUid', 'primary_admin_uid']) {
        if (typeof ld[k] === 'string' && ld[k].trim()) protectedUids.add(ld[k].trim());
      }
      for (const k of ['phone', 'admin_phone', 'adminPhone']) {
        const p = normalizeBdPhoneClient(String(ld[k] || '')) || String(ld[k] || '').trim();
        if (p) protectedPhones.add(p);
      }
    }

    const deleteDocsInBatches = async (refs: Array<ReturnType<typeof doc>>) => {
      for (let i = 0; i < refs.length; i += 400) {
        const batch = writeBatch(db);
        for (const r of refs.slice(i, i + 400)) batch.delete(r);
        await batch.commit().catch(() => {});
      }
    };

    const purgeCollection = async (
      colPath: string,
      shouldSkip?: (docId: string, data: Record<string, any>) => boolean
    ) => {
      for (let iter = 0; iter < 40; iter++) {
        const snap = await getDocs(query(collection(db, colPath), limit(300))).catch(() => null);
        if (!snap || snap.empty) break;
        const toDel = snap.docs
          .filter((d) => !(shouldSkip && shouldSkip(d.id, d.data() as Record<string, any>)))
          .map((d) => d.ref);
        if (toDel.length === 0) break;
        await deleteDocsInBatches(toDel);
        if (snap.docs.length < 300) break;
      }
    };

    const deletedAtIso = new Date().toISOString();
    let deletedMembersCount = 0;
    let skippedAdminsCount = 0;

    // 2. Delete all non-admin members + their subcollections + record UID-only tombstones (never lock phone numbers)
    for (let iter = 0; iter < 40; iter++) {
      const mSnap = await getDocs(query(collection(db, 'members'), limit(200))).catch(() => null);
      if (!mSnap || mSnap.empty) break;

      let deletedThisRound = 0;
      const tombstones: Array<{ id: string; data: Record<string, any> }> = [];
      const memberRefs: Array<ReturnType<typeof doc>> = [];

      for (const mDoc of mSnap.docs) {
        const md = mDoc.data() as Record<string, any>;
        const uid = mDoc.id;
        const phone = normalizeBdPhoneClient(String(md.phone || '')) || String(md.phone || '').trim();
        const isProtected =
          protectedUids.has(uid) ||
          (phone && protectedPhones.has(phone)) ||
          String(md.role || '').toLowerCase() === 'admin';

        if (isProtected) {
          skippedAdminsCount += 1;
          continue;
        }

        // Delete subcollections first
        await Promise.all([
          purgeCollection(`members/${uid}/orders`),
          purgeCollection(`members/${uid}/target_claims`),
        ]);

        tombstones.push({
          id: `del_uid_${uid}`,
          data: {
            uid,
            phone: null,
            member_code: md.member_code || null,
            referral_code: md.referral_code || null,
            deleted_at: deletedAtIso,
            deleted_by: adminUser.uid,
            createdAt: serverTimestamp(),
          },
        });
        memberRefs.push(mDoc.ref);
        deletedThisRound += 1;
      }

      if (deletedThisRound === 0) break;

      await deleteDocsInBatches(memberRefs);
      for (let i = 0; i < tombstones.length; i += 400) {
        const tb = writeBatch(db);
        for (const t of tombstones.slice(i, i + 400)) {
          tb.set(doc(db, 'deleted_members', t.id), t.data);
        }
        await tb.commit().catch(() => {});
      }
      deletedMembersCount += deletedThisRound;
      if (mSnap.docs.length < 200) break;
    }

    // 3. Remove any del_phone_* entries from deleted_members so wiped phones can register freely right away
    await purgeCollection('deleted_members', (id) => id.startsWith('del_uid_'));

    // 4. Sweep all member-scoped collections (preserving any protected admin entries)
    await Promise.all([
      purgeCollection('orders', (_id, d) => protectedUids.has(String(d.uid || ''))),
      purgeCollection('topup_requests', (_id, d) => protectedUids.has(String(d.uid || ''))),
      purgeCollection('withdraw_requests', (_id, d) => protectedUids.has(String(d.uid || ''))),
      purgeCollection('transactions', (_id, d) => protectedUids.has(String(d.uid || ''))),
      purgeCollection('payment_accounts', (_id, d) => protectedUids.has(String(d.uid || ''))),
      purgeCollection('payment_change_requests', (_id, d) => protectedUids.has(String(d.uid || ''))),
      purgeCollection('weekly_salary_claims', (_id, d) => protectedUids.has(String(d.uid || ''))),
      purgeCollection('notifications', (_id, d) => (!d.uid && !d.user_id) || protectedUids.has(String(d.uid || ''))),
      purgeCollection('otps', (_id, d) => protectedUids.has(String(d.uid || ''))),
      purgeCollection('password_reset_tokens', (_id, d) => protectedUids.has(String(d.uid || ''))),
      purgeCollection('member_referral_index', (_id, d) => protectedUids.has(String(d.uid || ''))),
      purgeCollection('invite_bonus_claims', (id) => protectedUids.has(id)),
      purgeCollection('phone_index', (id, d) => protectedPhones.has(id) || protectedUids.has(String(d.uid || ''))),
      purgeCollection('legacy_accounts', (id) => protectedPhones.has(id)),
    ]);

    // 4. Purge member support tickets (and their messages) + member support media (and chunks)
    for (let iter = 0; iter < 15; iter++) {
      const tSnap = await getDocs(query(collection(db, 'support_tickets'), limit(80))).catch(() => null);
      if (!tSnap || tSnap.empty) break;
      const toDel = tSnap.docs.filter((d) => {
        const td = d.data() as Record<string, any>;
        return !protectedUids.has(String(td.uid || ''));
      });
      if (toDel.length === 0) break;
      for (const tDoc of toDel) {
        await purgeCollection(`support_tickets/${tDoc.id}/messages`);
      }
      await deleteDocsInBatches(toDel.map((d) => d.ref));
      if (tSnap.docs.length < 80) break;
    }

    for (let iter = 0; iter < 15; iter++) {
      const medSnap = await getDocs(query(collection(db, 'support_media'), limit(80))).catch(() => null);
      if (!medSnap || medSnap.empty) break;
      const toDel = medSnap.docs.filter((d) => {
        const md = d.data() as Record<string, any>;
        const tid = String(md.ticket_id || '');
        if (tid.startsWith('tkt_mem_')) {
          return !protectedUids.has(tid.slice('tkt_mem_'.length));
        }
        return !protectedUids.has(String(md.uid || ''));
      });
      if (toDel.length === 0) break;
      for (const mDoc of toDel) {
        await purgeCollection(`support_media/${mDoc.id}/chunks`);
      }
      await deleteDocsInBatches(toDel.map((d) => d.ref));
      if (medSnap.docs.length < 80) break;
    }

    invalidateAdminMembersCache();

    // 5. Log irreversible reset in audit_logs
    await setDoc(doc(db, 'audit_logs', `wipe_${Date.now()}`), {
      action: 'WIPE_ALL_MEMBERS_EXCEPT_ADMIN',
      actor_uid: adminUser.uid,
      actor_name: adminUser.email || 'FRUVELLA Admin',
      target_type: 'all_members',
      target_id: 'bulk_reset',
      details_json: JSON.stringify({
        deletedMembersCount,
        skippedAdminsCount,
        deleted_at: deletedAtIso,
      }),
      created_at: deletedAtIso,
      createdAt: serverTimestamp(),
    }).catch(() => {});

    return { ok: true, deletedMembersCount, skippedAdminsCount };
  } catch (err: any) {
    console.warn('Firestore wipe-all members error:', err?.message || err);
    return {
      ok: false,
      error: err?.message || 'Firebase Firestore থেকে সব সদস্য ডিলিট করা যায়নি।',
    };
  }
}




