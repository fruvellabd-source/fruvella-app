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
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { auth, authPersistenceReady, db, handleFirestoreError, OperationType } from '../firebase.ts';
import type { ConfigSnapshot, MerchantEntry, Product } from '../types.ts';
import { normalizeBdPhoneClient } from './firebaseMemberSync.ts';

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

let lastSyncedChannelsFingerprint = '';

export async function syncPaymentChannelsToFirestore(settings: Record<string, string>): Promise<void> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) return;

  const bkashEntries = parseEntriesForFirestore(settings.bkash_merchants_config, 'bkash');
  const nagadEntries = parseEntriesForFirestore(settings.nagad_merchants_config, 'nagad');
  const payload = {
    bkash_enabled: settings.bkash_enabled !== 'false',
    nagad_enabled: settings.nagad_enabled !== 'false',
    bkash_selection_mode: settings.bkash_selection_mode === 'primary' ? 'primary' : 'rotate',
    nagad_selection_mode: settings.nagad_selection_mode === 'primary' ? 'primary' : 'rotate',
    bkash_entries: bkashEntries,
    nagad_entries: nagadEntries,
    config_version: String(settings.config_version || '1').slice(0, 48),
    updatedByUid: user.uid,
    updatedAt: serverTimestamp(),
  };

  const fingerprint = JSON.stringify([
    payload.bkash_enabled,
    payload.nagad_enabled,
    payload.bkash_selection_mode,
    payload.nagad_selection_mode,
    bkashEntries,
    nagadEntries,
  ]);
  if (lastSyncedChannelsFingerprint === fingerprint) return;

  try {
    await setDoc(doc(db, 'public_config', 'payment_channels'), payload);
    lastSyncedChannelsFingerprint = fingerprint;
  } catch (err: any) {
    console.warn('Firestore payment_channels sync skipped:', err?.message || err);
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

export async function syncProductToFirestore(product: Product): Promise<void> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) return;
  const payload = sanitizeProductDocPayload(product, user.uid);
  if (!payload) return;
  try {
    await setDoc(doc(db, 'products', payload.slug), payload);
  } catch (err: any) {
    console.warn(`Firestore product sync skipped (${payload.slug}):`, err?.message || err);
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
): Promise<void> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email) || !Array.isArray(products) || products.length === 0) {
    return;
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
      p.stock_qty,
      p.is_active,
      p.sort_order,
      p.image_key,
      p.custom_image_url || '',
      p.logo_badge || '',
    ])
  );
  if (!force && lastSyncedProductsFingerprint === fp) return;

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
  } catch (err: any) {
    console.warn('Firestore products batch sync skipped:', err?.message || err);
  }
}

let lastSyncedAppSettingsFingerprint = '';

export async function syncAppSettingsToFirestore(settings: Record<string, string>): Promise<void> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email) || !settings) return;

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
    referral_min_product_price: toNum(settings.referral_min_product_price, 0, 0, 10000000),
    referral_require_referrer_product: settings.referral_require_referrer_product === 'true',
    referral_referrer_min_product_price: toNum(settings.referral_referrer_min_product_price, 0, 0, 10000000),
    referral_bonus_basis: referralBasis,
    withdraw_fee_percent: toNum(settings.withdraw_fee_percent, 9, 0, 100),
    withdraw_time_label: String(settings.withdraw_time_label || '২৪ থেকে ৪৮ ঘণ্টা').slice(0, 80),
    min_withdraw: toNum(settings.min_withdraw, 200, 0, 1000000),
    min_topup: toNum(settings.min_topup, 200, 0, 1000000),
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

  const fp = JSON.stringify({ ...payload, updatedAt: undefined });
  if (lastSyncedAppSettingsFingerprint === fp) return;

  try {
    await setDoc(doc(db, 'public_config', 'app_settings'), payload);
    lastSyncedAppSettingsFingerprint = fp;
  } catch (err: any) {
    console.warn('Firestore app_settings sync skipped:', err?.message || err);
  }
}

export async function syncMemberToFirestoreByAdmin(member: {
  firebase_uid?: string | null;
  name?: string;
  status?: 'active' | 'suspended';
  suspension_reason?: string | null;
  wallet_balance?: number;
  topup_wallet_balance?: number;
  pending_amount?: number;
  received_amount?: number;
  referral_bonus_total?: number;
  product_bonus_total?: number;
}): Promise<void> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  const uid = String(member?.firebase_uid || '').trim();
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email) || !uid) return;
  try {
    const ref = doc(db, 'members', uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    const updates: Record<string, any> = {
      status: member.status === 'suspended' ? 'suspended' : 'active',
      wallet_balance: Math.max(0, Number(member.wallet_balance || 0)),
      topup_wallet_balance: Math.max(0, Number(member.topup_wallet_balance || 0)),
      pending_amount: Math.max(0, Number(member.pending_amount || 0)),
      received_amount: Math.max(0, Number(member.received_amount || 0)),
      referral_bonus_total: Math.max(0, Number(member.referral_bonus_total || 0)),
      product_bonus_total: Math.max(0, Number(member.product_bonus_total || 0)),
      updatedAt: serverTimestamp(),
    };
    if (member.name && String(member.name).trim().length >= 2) {
      updates.name = String(member.name).trim().slice(0, 120);
    }
    if (member.suspension_reason && String(member.suspension_reason).trim()) {
      updates.suspension_reason = String(member.suspension_reason).trim().slice(0, 300);
    }
    await updateDoc(ref, updates);
  } catch (err: any) {
    console.warn(`Firestore admin member mirror skipped (members/${uid}):`, err?.message || err);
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


