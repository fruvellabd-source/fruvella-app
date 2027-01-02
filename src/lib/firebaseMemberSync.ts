import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, authPersistenceReady, db, isAuthDbTimeoutError, withAuthPersistenceRetry } from '../firebase.ts';
import type {
  OrderRecord,
  PaymentAccount,
  TopupRequest,
  TransactionRecord,
  UserProfile,
  WithdrawRequest,
} from '../types.ts';

function toAsciiDigitsClient(raw: string): string {
  const bn = '০১২৩৪৫৬৭৮৯';
  return String(raw || '').replace(/[০-৯]/g, (ch) => String(bn.indexOf(ch)));
}

export function normalizeBdPhoneClient(raw: string): string | null {
  const digits = toAsciiDigitsClient(raw).replace(/\D/g, '');
  if (digits.startsWith('88001') && digits.length === 14) return '0' + digits.slice(4);
  if (digits.startsWith('8801') && digits.length === 13) return '0' + digits.slice(3);
  if (digits.startsWith('01') && digits.length === 11) return digits;
  if (digits.startsWith('1') && digits.length === 10) return '0' + digits;
  return null;
}

let _memberRegistrationInProgressCount = 0;

export function beginMemberRegistration(): void {
  _memberRegistrationInProgressCount += 1;
}

export function endMemberRegistration(): void {
  _memberRegistrationInProgressCount = Math.max(0, _memberRegistrationInProgressCount - 1);
}

export function isMemberRegistrationInProgress(): boolean {
  return _memberRegistrationInProgressCount > 0;
}

let _memberAuthTransitionCount = 0;

export function beginMemberAuthTransition(): void {
  _memberAuthTransitionCount += 1;
}

export function endMemberAuthTransition(): void {
  _memberAuthTransitionCount = Math.max(0, _memberAuthTransitionCount - 1);
}

export function isMemberAuthTransitionInProgress(): boolean {
  return _memberAuthTransitionCount > 0;
}

const MEMBER_AUTH_EMAILS_STORAGE_KEY = 'fruvella_member_auth_emails_v1';

export function cacheMemberAuthEmail(phone: string, authEmail?: string | null): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const cleanPhone = normalizeBdPhoneClient(phone);
    const cleanEmail = String(authEmail || '').trim().toLowerCase();
    if (!cleanPhone || !cleanEmail.includes('@')) return;
    const raw = window.localStorage.getItem(MEMBER_AUTH_EMAILS_STORAGE_KEY);
    const map: Record<string, string> = raw ? JSON.parse(raw) || {} : {};
    if (map[cleanPhone] === cleanEmail) return;
    map[cleanPhone] = cleanEmail.slice(0, 160);
    window.localStorage.setItem(MEMBER_AUTH_EMAILS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export function getCachedMemberAuthEmail(phone: string): string | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const cleanPhone = normalizeBdPhoneClient(phone);
    if (!cleanPhone) return null;
    const raw = window.localStorage.getItem(MEMBER_AUTH_EMAILS_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw);
    const email = map && typeof map[cleanPhone] === 'string' ? map[cleanPhone].trim().toLowerCase() : '';
    return email && email.includes('@') ? email : null;
  } catch {
    return null;
  }
}

export function clearCachedMemberAuthEmail(phone?: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (!phone) {
      window.localStorage.removeItem(MEMBER_AUTH_EMAILS_STORAGE_KEY);
      return;
    }
    const cleanPhone = normalizeBdPhoneClient(phone);
    if (!cleanPhone) return;
    const raw = window.localStorage.getItem(MEMBER_AUTH_EMAILS_STORAGE_KEY);
    if (!raw) return;
    const map = JSON.parse(raw);
    if (map && cleanPhone in map) {
      delete map[cleanPhone];
      window.localStorage.setItem(MEMBER_AUTH_EMAILS_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage errors
  }
}

export function normalizeFirebaseAuthErrorMessage(
  err: any,
  fallbackBn = 'লগইন সম্পন্ন করা যায়নি। অনুগ্রহ করে মোবাইল নম্বর ও পাসওয়ার্ড যাচাই করে আবার চেষ্টা করুন।'
): string {
  const code = String(err?.code || '').trim();
  if (
    code === 'auth/user-not-found' ||
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password'
  ) {
    return 'মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।';
  }
  if (code === 'auth/too-many-requests') {
    return 'অতিরিক্ত ভুল চেষ্টার কারণে সাময়িকভাবে লগইন ব্লক করা হয়েছে। কিছুক্ষণ পর আবার চেষ্টা করুন।';
  }
  if (code === 'auth/network-request-failed') {
    return 'ইন্টারনেট সংযোগে সমস্যা হয়েছে। অনুগ্রহ করে সংযোগ যাচাই করে আবার চেষ্টা করুন।';
  }
  if (code === 'auth/user-disabled') {
    return 'এই অ্যাকাউন্টটি সাময়িকভাবে নিষ্ক্রিয় করা হয়েছে। অনুগ্রহ করে সাপোর্টে যোগাযোগ করুন।';
  }
  if (code === 'permission-denied') {
    return 'অ্যাকাউন্টের তথ্য যাচাইয়ে অনুমতি পাওয়া যায়নি। অনুগ্রহ করে পাসওয়ার্ড রিসেট করুন অথবা সাপোর্টে যোগাযোগ করুন।';
  }
  if (isAuthDbTimeoutError(err)) {
    return 'ব্রাউজার স্টোরেজ সাড়া দেয়নি। দয়া করে আবার লগইন বাটনে চাপুন বা পেজটি রিলোড করুন।';
  }
  const msg = typeof err === 'string' ? err.trim() : String(err?.message || '').trim();
  return msg || fallbackBn;
}

export function toMemberAuthEmail(phone: string): string {
  const norm = normalizeBdPhoneClient(phone) || String(phone || '').replace(/\D/g, '');
  return `member.${norm}@auth.fruvella.app`;
}

export function toFreshMemberAuthEmail(phone: string): string {
  const norm = normalizeBdPhoneClient(phone) || String(phone || '').replace(/\D/g, '');
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return `member.${norm}.r${suffix}@auth.fruvella.app`;
}

async function computePhoneNameHashSync(phone: string, name: string): Promise<string> {
  const cleanPhone = normalizeBdPhoneClient(phone) || String(phone || '').trim();
  const cleanName = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  const raw = `${cleanPhone}:${cleanName}`;
  const data = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function isDeletedMemberInFirestore(
  uid?: string | null,
  phone?: string | null,
  createdAtIso?: string | null
): Promise<boolean> {
  try {
    const cleanUid = typeof uid === 'string' ? uid.trim() : '';
    const cleanPhone = phone ? normalizeBdPhoneClient(phone) : null;
    const hasUid = Boolean(cleanUid && VALID_ID_RE.test(cleanUid));
    const hasPhone = Boolean(cleanPhone && VALID_PHONE_RE.test(cleanPhone));

    const [uidDelSnap, phoneDelSnap] = await Promise.all([
      hasUid ? getDoc(doc(db, 'deleted_members', `del_uid_${cleanUid}`)).catch(() => null) : Promise.resolve(null),
      hasPhone ? getDoc(doc(db, 'deleted_members', `del_phone_${cleanPhone}`)).catch(() => null) : Promise.resolve(null),
    ]);

    if (uidDelSnap?.exists()) return true;

    if (cleanPhone && phoneDelSnap?.exists()) {
      if (!cleanUid) return true;
      const delData = phoneDelSnap.data() || {};
      const delUid = String(delData.uid || '').trim();
      if (delUid && delUid === cleanUid) return true;

      // Block any pre-deletion snapshot timestamp even if uid wasn't previously recorded
      const delMs = delData.deleted_at ? Date.parse(String(delData.deleted_at)) : NaN;
      const createdMs = createdAtIso ? Date.parse(String(createdAtIso)) : NaN;
      if (Number.isFinite(delMs) && Number.isFinite(createdMs) && createdMs < delMs) {
        return true;
      }

      // If a brand-new UID re-registered this phone AFTER deletion (delUid !== cleanUid), allow it cleanly!
      if (delUid && delUid !== cleanUid) {
        return false;
      }
      // Fallback when legacy tombstone had no uid: allow if createdAtIso is strictly after deletion or phone_index matches cleanUid
      if (!delUid && Number.isFinite(delMs) && Number.isFinite(createdMs) && createdMs >= delMs) {
        return false;
      }
      const pIdxSnap = await getDoc(doc(db, 'phone_index', cleanPhone)).catch(() => null);
      if (pIdxSnap?.exists() && String(pIdxSnap.data()?.uid || '') === cleanUid) {
        return false;
      }
      return !createdAtIso;
    }
  } catch {
    // ignore transient lookup failures
  }
  return false;
}

export interface FirestoreMemberSnapshot {
  uid: string;
  member_code: string;
  name: string;
  phone: string;
  role: 'member';
  status: 'active' | 'suspended';
  suspension_reason?: string;
  referral_code: string;
  referred_by_code?: string;
  referred_by_admin?: boolean;
  wallet_balance: number;
  topup_wallet_balance: number;
  pending_amount: number;
  received_amount: number;
  referral_bonus_total: number;
  product_bonus_total: number;
  login_bonus_awarded: boolean;
  is_migrated?: boolean;
  legacy_member_id?: string;
  migration_verified?: boolean;
  created_at?: string;
}

const VALID_ID_RE = /^[a-zA-Z0-9_\-]+$/;
const VALID_CODE_RE = /^[a-zA-Z0-9_\-]+$/;
const VALID_PHONE_RE = /^01[0-9]{9}$/;

function sanitizeMemberDocPayload(uid: string, user: UserProfile) {
  const cleanPhone = normalizeBdPhoneClient(user.phone) || '';
  const cleanMemberCode = String(user.member_code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_\-]/g, '')
    .slice(0, 32);
  const cleanReferralCode = String(user.referral_code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_\-]/g, '')
    .slice(0, 32);
  const cleanName = String(user.name || '').trim().slice(0, 120);

  if (!VALID_ID_RE.test(uid) || uid.length > 128) return null;
  if (!VALID_PHONE_RE.test(cleanPhone)) return null;
  if (!VALID_CODE_RE.test(cleanMemberCode) || cleanMemberCode.length < 3) return null;
  if (!VALID_CODE_RE.test(cleanReferralCode) || cleanReferralCode.length < 3) return null;
  if (cleanName.length < 2) return null;

  const base: Record<string, any> = {
    uid,
    member_code: cleanMemberCode,
    name: cleanName,
    phone: cleanPhone,
    role: 'member',
    status: user.status === 'suspended' ? 'suspended' : 'active',
    referral_code: cleanReferralCode,
    referred_by_admin: Boolean(user.referred_by_admin),
    wallet_balance: Math.max(0, Math.min(100000000, Number(user.wallet_balance || 0))),
    topup_wallet_balance: Math.max(0, Math.min(100000000, Number(user.topup_wallet_balance || 0))),
    pending_amount: Math.max(0, Math.min(100000000, Number(user.pending_amount || 0))),
    received_amount: Math.max(0, Math.min(100000000, Number(user.received_amount || 0))),
    referral_bonus_total: Math.max(0, Math.min(100000000, Number(user.referral_bonus_total || 0))),
    product_bonus_total: Math.max(0, Math.min(100000000, Number(user.product_bonus_total || 0))),
    login_bonus_awarded: Boolean(user.login_bonus_awarded),
    is_migrated: Boolean(user.is_migrated),
    migration_verified: Boolean(user.migration_verified),
  };

  if (user.suspension_reason && String(user.suspension_reason).trim()) {
    base.suspension_reason = String(user.suspension_reason).trim().slice(0, 300);
  }
  if (user.referred_by_code && String(user.referred_by_code).trim()) {
    base.referred_by_code = String(user.referred_by_code).trim().toUpperCase().slice(0, 32);
  }
  if (user.legacy_member_id && String(user.legacy_member_id).trim()) {
    base.legacy_member_id = String(user.legacy_member_id).trim().slice(0, 64);
  }

  return base;
}

export async function registerFirebaseMember(
  phone: string,
  password: string,
  opts?: { trustedApiCheck?: boolean }
): Promise<{ user: FirebaseUser; uid: string; idToken: string; authEmail: string }> {
  await authPersistenceReady;
  const cleanPhone = normalizeBdPhoneClient(phone) || String(phone || '').replace(/\D/g, '');
  let hasStaleIndexOrDeleted = false;

  if (!opts?.trustedApiCheck) {
    const [phoneIdxSnap, delPhoneSnap] = await Promise.all([
      VALID_PHONE_RE.test(cleanPhone) ? getDoc(doc(db, 'phone_index', cleanPhone)).catch(() => null) : null,
      VALID_PHONE_RE.test(cleanPhone)
        ? getDoc(doc(db, 'deleted_members', `del_phone_${cleanPhone}`)).catch(() => null)
        : null,
    ]);

    if (phoneIdxSnap?.exists()) {
      const idxData = phoneIdxSnap.data() || {};
      const idxUid = String(idxData.uid || '').trim();
      const idxStatus = String(idxData.status || '').trim().toLowerCase();
      const delUid = delPhoneSnap?.exists() ? String(delPhoneSnap.data()?.uid || '').trim() : '';
      const isStaleDeletedIndex =
        idxStatus === 'deleted' ||
        (Boolean(delPhoneSnap?.exists()) && (!delUid || (idxUid && delUid === idxUid)));
      if (!isStaleDeletedIndex) {
        throw Object.assign(new Error('এই মোবাইল নম্বরে ইতিমধ্যে অ্যাকাউন্ট আছে।'), {
          code: 'fruvella/phone-in-use',
        });
      }
      hasStaleIndexOrDeleted = true;
    } else if (delPhoneSnap?.exists()) {
      hasStaleIndexOrDeleted = true;
    }
  } else if (VALID_PHONE_RE.test(cleanPhone)) {
    const delPhoneSnap = await getDoc(doc(db, 'deleted_members', `del_phone_${cleanPhone}`)).catch(() => null);
    hasStaleIndexOrDeleted = Boolean(delPhoneSnap?.exists());
  }

  // Only allocate a fresh auth email when the phone previously belonged to a deleted member (or confirmed stale deleted index)
  let chosenEmail = hasStaleIndexOrDeleted
    ? toFreshMemberAuthEmail(cleanPhone)
    : toMemberAuthEmail(cleanPhone);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const cred = await createUserWithEmailAndPassword(auth, chosenEmail, password);
      const idToken = await cred.user.getIdToken();
      return { user: cred.user, uid: cred.user.uid, idToken, authEmail: chosenEmail };
    } catch (err: any) {
      if (String(err?.code || '') === 'auth/email-already-in-use') {
        if (hasStaleIndexOrDeleted && attempt < 2) {
          chosenEmail = toFreshMemberAuthEmail(cleanPhone);
          continue;
        }
        throw Object.assign(new Error('এই মোবাইল নম্বরে ইতিমধ্যে অ্যাকাউন্ট আছে। অনুগ্রহ করে লগইন করুন।'), {
          code: 'fruvella/phone-in-use',
        });
      }
      throw err;
    }
  }
  throw Object.assign(new Error('এই মোবাইল নম্বরে নতুন অ্যাকাউন্ট তৈরি করা যায়নি। আবার চেষ্টা করুন।'), {
    code: 'auth/email-already-in-use',
  });
}

export async function resolveMemberAuthEmail(phone: string, explicitEmail?: string | null): Promise<string> {
  if (explicitEmail && explicitEmail.includes('@')) {
    return explicitEmail.trim().toLowerCase();
  }
  const cleanPhone = normalizeBdPhoneClient(phone);
  if (cleanPhone && VALID_PHONE_RE.test(cleanPhone)) {
    // Under hardened rules, phone_index is readable only when signed in
    if (auth.currentUser) {
      const pIdxSnap = await getDoc(doc(db, 'phone_index', cleanPhone)).catch(() => null);
      const indexedEmail = pIdxSnap?.exists() ? String(pIdxSnap.data()?.auth_email || '').trim().toLowerCase() : '';
      if (indexedEmail && indexedEmail.includes('@')) {
        cacheMemberAuthEmail(cleanPhone, indexedEmail);
        return indexedEmail;
      }
    }
    const cachedEmail = getCachedMemberAuthEmail(cleanPhone);
    if (cachedEmail) {
      return cachedEmail;
    }
  }
  return toMemberAuthEmail(phone);
}

export async function signInFirebaseMember(
  phone: string,
  password: string,
  explicitEmail?: string | null
): Promise<{
  uid: string | null;
  idToken: string | null;
  needsEnroll: boolean;
  deleted?: boolean;
  error?: string;
  authEmail?: string;
  timings?: {
    persistenceMs: number;
    signInMs: number;
    deletedAndTokenMs: number;
    attempts: number;
  };
}> {
  const perfNow = () =>
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  const tPersist0 = perfNow();
  await authPersistenceReady;
  const persistenceMs = Math.max(0, Math.round((perfNow() - tPersist0) * 100) / 100);
  const cleanPhone = normalizeBdPhoneClient(phone) || String(phone || '').replace(/\D/g, '');

  const candidates: string[] = [];
  const pushCandidate = (e?: string | null) => {
    const clean = String(e || '').trim().toLowerCase();
    if (clean && clean.includes('@') && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };

  pushCandidate(explicitEmail);
  if (auth.currentUser && VALID_PHONE_RE.test(cleanPhone)) {
    const pIdxSnap = await getDoc(doc(db, 'phone_index', cleanPhone)).catch(() => null);
    if (pIdxSnap?.exists()) {
      pushCandidate(String(pIdxSnap.data()?.auth_email || ''));
    }
  }
  pushCandidate(getCachedMemberAuthEmail(cleanPhone));
  pushCandidate(toMemberAuthEmail(cleanPhone));

  let totalSignInMs = 0;
  let attempts = 0;
  for (const email of candidates) {
    attempts += 1;
    const tSign0 = perfNow();
    try {
      const cred = await withAuthPersistenceRetry(() => signInWithEmailAndPassword(auth, email, password));
      totalSignInMs += perfNow() - tSign0;

      const tPost0 = perfNow();
      const [isDeleted, idToken] = await Promise.all([
        isDeletedMemberInFirestore(cred.user.uid, cleanPhone),
        cred.user.getIdToken(),
      ]);
      const deletedAndTokenMs = Math.max(0, Math.round((perfNow() - tPost0) * 100) / 100);

      if (isDeleted) {
        await signOut(auth).catch(() => {});
        return {
          uid: null,
          idToken: null,
          needsEnroll: false,
          deleted: true,
          error: 'এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।',
          timings: {
            persistenceMs,
            signInMs: Math.max(0, Math.round(totalSignInMs * 100) / 100),
            deletedAndTokenMs,
            attempts,
          },
        };
      }
      cacheMemberAuthEmail(cleanPhone, email);
      return {
        uid: cred.user.uid,
        idToken,
        needsEnroll: false,
        authEmail: email,
        timings: {
          persistenceMs,
          signInMs: Math.max(0, Math.round(totalSignInMs * 100) / 100),
          deletedAndTokenMs,
          attempts,
        },
      };
    } catch (err: any) {
      totalSignInMs += perfNow() - tSign0;
      const code = String(err?.code || '');
      if (
        code === 'auth/user-not-found' ||
        code === 'auth/invalid-credential' ||
        code === 'auth/wrong-password'
      ) {
        continue;
      }
      throw Object.assign(new Error(normalizeFirebaseAuthErrorMessage(err)), {
        code: code || undefined,
      });
    }
  }

  return {
    uid: null,
    idToken: null,
    needsEnroll: true,
    timings: {
      persistenceMs,
      signInMs: Math.max(0, Math.round(totalSignInMs * 100) / 100),
      deletedAndTokenMs: 0,
      attempts,
    },
  };
}

export async function enrollLegacyFirebaseMember(
  phone: string,
  password: string
): Promise<{ uid: string; idToken: string; authEmail: string; user: FirebaseUser } | null> {
  await authPersistenceReady;
  const cleanPhone = normalizeBdPhoneClient(phone) || String(phone || '').replace(/\D/g, '');
  const delPhoneSnap = VALID_PHONE_RE.test(cleanPhone)
    ? await getDoc(doc(db, 'deleted_members', `del_phone_${cleanPhone}`)).catch(() => null)
    : null;
  let email = delPhoneSnap?.exists() ? toFreshMemberAuthEmail(cleanPhone) : toMemberAuthEmail(cleanPhone);
  try {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    cacheMemberAuthEmail(cleanPhone, email);
    const idToken = await cred.user.getIdToken();
    return { uid: cred.user.uid, idToken, authEmail: email, user: cred.user };
  } catch (err: any) {
    if (String(err?.code || '') === 'auth/email-already-in-use') {
      try {
        email = toFreshMemberAuthEmail(cleanPhone);
        const cred = await createUserWithEmailAndPassword(auth, email, password);
        cacheMemberAuthEmail(cleanPhone, email);
        const idToken = await cred.user.getIdToken();
        return { uid: cred.user.uid, idToken, authEmail: email, user: cred.user };
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function syncFirebasePassword(newPassword: string): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await updatePassword(auth.currentUser, newPassword);
  } catch {
    // requires-recent-login is handled silently because server scrypt hash is authoritative
  }
}

export async function signOutFirebaseMember(): Promise<void> {
  try {
    await signOut(auth);
  } catch {
    // ignore signout errors
  }
}

export interface FetchMemberDetailedResult {
  snapshot: FirestoreMemberSnapshot | null;
  exists: boolean;
  errorCode?: string;
  errorMessage?: string;
}

function mapMemberSnapToSnapshot(uid: string, data: Record<string, any>): FirestoreMemberSnapshot {
  let createdAtIso: string | undefined;
  if (data.createdAt && typeof data.createdAt.toDate === 'function') {
    createdAtIso = data.createdAt.toDate().toISOString();
  }
  return {
    uid: String(data.uid || uid),
    member_code: String(data.member_code || ''),
    name: String(data.name || ''),
    phone: String(data.phone || ''),
    role: 'member',
    status: data.status === 'suspended' ? 'suspended' : 'active',
    suspension_reason: data.suspension_reason ? String(data.suspension_reason) : undefined,
    referral_code: String(data.referral_code || ''),
    referred_by_code: data.referred_by_code ? String(data.referred_by_code) : undefined,
    referred_by_admin: Boolean(data.referred_by_admin),
    wallet_balance: Number(data.wallet_balance || 0),
    topup_wallet_balance: Number(data.topup_wallet_balance || 0),
    pending_amount: Number(data.pending_amount || 0),
    received_amount: Number(data.received_amount || 0),
    referral_bonus_total: Number(data.referral_bonus_total || 0),
    product_bonus_total: Number(data.product_bonus_total || 0),
    login_bonus_awarded: Boolean(data.login_bonus_awarded),
    is_migrated: Boolean(data.is_migrated),
    legacy_member_id: data.legacy_member_id ? String(data.legacy_member_id) : undefined,
    migration_verified: Boolean(data.migration_verified),
    created_at: createdAtIso,
  };
}

export async function fetchMemberFromFirestoreDetailed(uid: string): Promise<FetchMemberDetailedResult> {
  await authPersistenceReady;
  if (!uid || !auth.currentUser) {
    return {
      snapshot: null,
      exists: false,
      errorCode: 'auth/no-current-user',
      errorMessage: 'Firebase সেশন সক্রিয় নয়।',
    };
  }
  if (auth.currentUser.uid !== uid) {
    return {
      snapshot: null,
      exists: false,
      errorCode: 'auth/uid-mismatch',
      errorMessage: `Auth UID (${auth.currentUser.uid}) এবং প্রোফাইল UID (${uid}) মেলেনি।`,
    };
  }
  const path = `members/${uid}`;
  const retryDelays = [250, 650];
  let lastErrorCode = '';
  let lastErrorMessage = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const snap =
        attempt === 0
          ? await getDoc(doc(db, 'members', uid))
          : await getDocFromServer(doc(db, 'members', uid));
      if (!snap.exists()) {
        // Never trust a single potentially-cached empty read: confirm directly from Firestore server.
        if (attempt === 0) {
          try {
            const serverSnap = await getDocFromServer(doc(db, 'members', uid));
            if (serverSnap.exists()) {
              return {
                snapshot: mapMemberSnapToSnapshot(uid, serverSnap.data() as Record<string, any>),
                exists: true,
              };
            }
            return { snapshot: null, exists: false };
          } catch (srvErr: any) {
            lastErrorCode = String(srvErr?.code || 'unavailable').trim();
            lastErrorMessage = String(srvErr?.message || srvErr || '').trim();
            if (attempt < retryDelays.length) {
              await new Promise((r) => setTimeout(r, retryDelays[attempt]));
            }
            continue;
          }
        }
        return { snapshot: null, exists: false };
      }
      return {
        snapshot: mapMemberSnapToSnapshot(uid, snap.data() as Record<string, any>),
        exists: true,
      };
    } catch (err: any) {
      const code = String(err?.code || '').trim();
      const message = String(err?.message || err || '').trim();
      lastErrorCode = code || 'firestore/unknown';
      lastErrorMessage = message;
      const isRetryable =
        code === 'permission-denied' ||
        code === 'unauthenticated' ||
        code === 'unavailable' ||
        code === 'deadline-exceeded' ||
        code === 'aborted' ||
        code === 'internal' ||
        /offline|network|timeout|unavailable/i.test(message);
      if (attempt < 2 && isRetryable) {
        if (code === 'permission-denied' || code === 'unauthenticated') {
          await auth.currentUser?.getIdToken(true).catch(() => {});
        }
        await new Promise((r) => setTimeout(r, retryDelays[attempt] || 500));
        continue;
      }
      console.warn(`Firestore member fetch failed (${path}):`, code || message);
      return {
        snapshot: null,
        exists: false,
        errorCode: lastErrorCode,
        errorMessage: lastErrorMessage,
      };
    }
  }
  return {
    snapshot: null,
    exists: false,
    errorCode: lastErrorCode || undefined,
    errorMessage: lastErrorMessage || undefined,
  };
}

export async function fetchMemberFromFirestore(uid: string): Promise<FirestoreMemberSnapshot | null> {
  const res = await fetchMemberFromFirestoreDetailed(uid);
  return res.snapshot;
}

export function subscribeMemberFromFirestore(
  uid: string,
  onUpdate: (member: FirestoreMemberSnapshot) => void,
  onDeleted?: () => void
): () => void {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return () => {};
  let sawExisting = false;
  let deletedNotified = false;
  let verifyingMissing = false;
  try {
    return onSnapshot(
      doc(db, 'members', uid),
      (snap) => {
        if (!snap.exists()) {
          // Ignore empty cache-only snapshots and confirm deletion against Firestore server first
          if (snap.metadata?.fromCache || verifyingMissing || deletedNotified) return;
          verifyingMissing = true;
          Promise.all([
            isDeletedMemberInFirestore(uid, null).catch(() => false),
            getDocFromServer(doc(db, 'members', uid))
              .then((s) => ({ ok: true as const, exists: s.exists() }))
              .catch(() => ({ ok: false as const, exists: true })),
          ])
            .then(([isDel, srvCheck]) => {
              if (deletedNotified) return;
              if (isDel || (srvCheck.ok && !srvCheck.exists && sawExisting)) {
                deletedNotified = true;
                onDeleted?.();
              }
            })
            .finally(() => {
              verifyingMissing = false;
            });
          return;
        }
        sawExisting = true;
        const data = snap.data() as Record<string, any>;
        let createdAtIso: string | undefined;
        if (data.createdAt && typeof data.createdAt.toDate === 'function') {
          createdAtIso = data.createdAt.toDate().toISOString();
        }
        onUpdate({
          uid: String(data.uid || uid),
          member_code: String(data.member_code || ''),
          name: String(data.name || ''),
          phone: String(data.phone || ''),
          role: 'member',
          status: data.status === 'suspended' ? 'suspended' : 'active',
          suspension_reason: data.suspension_reason ? String(data.suspension_reason) : undefined,
          referral_code: String(data.referral_code || ''),
          referred_by_code: data.referred_by_code ? String(data.referred_by_code) : undefined,
          referred_by_admin: Boolean(data.referred_by_admin),
          wallet_balance: Number(data.wallet_balance || 0),
          topup_wallet_balance: Number(data.topup_wallet_balance || 0),
          pending_amount: Number(data.pending_amount || 0),
          received_amount: Number(data.received_amount || 0),
          referral_bonus_total: Number(data.referral_bonus_total || 0),
          product_bonus_total: Number(data.product_bonus_total || 0),
          login_bonus_awarded: Boolean(data.login_bonus_awarded),
          is_migrated: Boolean(data.is_migrated),
          legacy_member_id: data.legacy_member_id ? String(data.legacy_member_id) : undefined,
          migration_verified: Boolean(data.migration_verified),
          created_at: createdAtIso,
        });
      },
      () => {
        // Non-blocking fallback
      }
    );
  } catch {
    return () => {};
  }
}

export function subscribeMemberLiveCollections(
  uid: string,
  callbacks: {
    onDataChanged: () => void;
    onTargetChanged?: () => void;
  }
): () => void {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return () => {};
  const unsubs: Array<() => void> = [];
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let targetDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  const startedAt = Date.now();
  const makeInitialGuard = () => {
    let sawInitialLocal = false;
    let sawInitialServer = false;
    return (snap: any): boolean => {
      if (snap?.metadata?.fromCache) {
        if (!sawInitialLocal) {
          sawInitialLocal = true;
          return false;
        }
      } else {
        if (!sawInitialServer) {
          sawInitialServer = true;
          if (!sawInitialLocal) {
            sawInitialLocal = true;
            return false;
          }
        }
      }
      if (typeof snap?.docChanges === 'function' && snap.docChanges().length === 0) {
        return false;
      }
      return true;
    };
  };
  const shouldEmitOrders = makeInitialGuard();
  const shouldEmitTopups = makeInitialGuard();
  const shouldEmitWithdraws = makeInitialGuard();
  const shouldEmitTarget = makeInitialGuard();
  const shouldEmitNotifs = makeInitialGuard();
  const shouldEmitTeam = makeInitialGuard();
  const shouldEmitPayAccounts = makeInitialGuard();

  const scheduleData = () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      callbacks.onDataChanged();
    }, 250);
  };
  const scheduleTarget = () => {
    if (!callbacks.onTargetChanged) return;
    if (targetDebounceTimer) clearTimeout(targetDebounceTimer);
    targetDebounceTimer = setTimeout(() => {
      callbacks.onTargetChanged?.();
    }, 300);
  };

  try {
    unsubs.push(
      onSnapshot(
        query(collection(db, 'members', uid, 'orders'), limit(50)),
        (snap) => {
          if (!shouldEmitOrders(snap)) return;
          scheduleData();
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'topup_requests'), where('uid', '==', uid), limit(50)),
        (snap) => {
          if (!shouldEmitTopups(snap)) return;
          scheduleData();
          scheduleTarget();
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'withdraw_requests'), where('uid', '==', uid), limit(50)),
        (snap) => {
          if (!shouldEmitWithdraws(snap)) return;
          scheduleData();
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'members', uid, 'team_target_recharges'), limit(200)),
        (snap) => {
          if (!shouldEmitTarget(snap)) return;
          scheduleTarget();
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'notifications'), where('uid', '==', uid), limit(30)),
        (snap) => {
          if (!shouldEmitNotifs(snap)) return;
          scheduleData();
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'members', uid, 'team_members'), limit(100)),
        (snap) => {
          if (!shouldEmitTeam(snap)) return;
          scheduleData();
        },
        () => {}
      )
    );
    unsubs.push(
      onSnapshot(
        query(collection(db, 'payment_accounts'), where('uid', '==', uid), limit(10)),
        (snap) => {
          if (!shouldEmitPayAccounts(snap)) return;
          scheduleData();
        },
        () => {}
      )
    );
  } catch {
    // Non-blocking fallback
  }

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
    if (targetDebounceTimer) clearTimeout(targetDebounceTimer);
    for (const u of unsubs) {
      try {
        u();
      } catch {
        // ignore unsubscribe error
      }
    }
  };
}

export interface FetchOrdersDetailedResult {
  orders: OrderRecord[];
  ok: boolean;
  errorCode?: string;
  errorMessage?: string;
}

export async function fetchOrdersFromFirestoreDetailed(uid: string): Promise<FetchOrdersDetailedResult> {
  if (!uid || !auth.currentUser) {
    return {
      orders: [],
      ok: false,
      errorCode: 'auth/no-current-user',
      errorMessage: 'Firebase সেশন সক্রিয় নয়।',
    };
  }
  const path = `members/${uid}/orders`;
  try {
    const [subSnap, globalSnap] = await Promise.all([
      getDocs(query(collection(db, 'members', uid, 'orders'), limit(100))),
      getDocs(query(collection(db, 'orders'), where('uid', '==', uid), limit(100))).catch(() => null),
    ]);
    const byNum = new Map<string, OrderRecord>();
    for (const d of subSnap.docs) {
      const data = d.data() as Record<string, any>;
      const key = String(data.order_number || d.id);
      byNum.set(key, { ...(data as unknown as OrderRecord), order_number: key });
    }
    if (globalSnap) {
      for (const d of globalSnap.docs) {
        const data = d.data() as Record<string, any>;
        const key = String(data.order_number || d.id);
        const existing = byNum.get(key);
        if (!existing) {
          byNum.set(key, { ...(data as unknown as OrderRecord), order_number: key });
        } else {
          const gDays = Number(data.days_claimed || 0);
          const sDays = Number(existing.days_claimed || 0);
          const mergedDays = Math.max(sDays, gDays);
          const preferGlobalStatus =
            ['completed', 'cancelled', 'refunded'].includes(String(data.status)) &&
            !['completed', 'cancelled', 'refunded'].includes(String(existing.status));
          byNum.set(key, {
            ...existing,
            days_claimed: mergedDays,
            status: preferGlobalStatus ? data.status : existing.status,
          });
        }
      }
    }
    const orders = Array.from(byNum.values()).sort((a, b) =>
      String(a.ordered_at || '') < String(b.ordered_at || '') ? 1 : -1
    );
    return { orders, ok: true };
  } catch (err: any) {
    const errorCode = String(err?.code || 'firestore/orders-read-failed');
    const errorMessage = String(err?.message || err || '');
    console.warn(`Firestore orders fetch failed (${path}):`, errorCode, errorMessage);
    return { orders: [], ok: false, errorCode, errorMessage };
  }
}

export async function fetchOrdersFromFirestore(uid: string): Promise<OrderRecord[]> {
  const res = await fetchOrdersFromFirestoreDetailed(uid);
  return res.orders;
}

const lastMemberFingerprintMap = new Map<string, string>();
const lastOrderFingerprintMap = new Map<string, string>();

export interface SyncMemberDetailedResult {
  ok: boolean;
  reason?:
    | 'ok'
    | 'not-signed-in'
    | 'not-member'
    | 'invalid-payload'
    | 'deleted'
    | 'member-get-error'
    | 'member-missing-no-create'
    | 'phone-index-conflict'
    | 'phone-index-read-error'
    | 'create-error';
  errorCode?: string;
  errorMessage?: string;
  phoneIndexUid?: string;
}

export async function syncMemberSnapshotToFirestoreDetailed(
  uid: string,
  user: UserProfile,
  orders?: OrderRecord[],
  opts?: { signOutIfDeleted?: boolean; forceVerifyDoc?: boolean; allowCreate?: boolean }
): Promise<SyncMemberDetailedResult> {
  await authPersistenceReady;
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) {
    return {
      ok: false,
      reason: 'not-signed-in',
      errorCode: 'auth/no-current-user',
    };
  }
  if (user.role !== 'member') {
    return { ok: false, reason: 'not-member' };
  }

  const payload = sanitizeMemberDocPayload(uid, user);
  if (!payload) {
    return {
      ok: false,
      reason: 'invalid-payload',
      errorCode: 'invalid-member-payload',
      errorMessage: 'সদস্যের তথ্য (নম্বর/কোড/নাম) ফরম্যাট সঠিক নয়।',
    };
  }

  // CRITICAL: Never restore or sync a deleted account (uid or deleted phone tombstone) back to Firestore!
  const deletedInList = await isDeletedMemberInFirestore(uid, payload.phone, user.created_at);
  if (deletedInList) {
    lastMemberFingerprintMap.delete(uid);
    for (const k of Array.from(lastOrderFingerprintMap.keys())) {
      if (k.startsWith(`${uid}:`)) lastOrderFingerprintMap.delete(k);
    }
    if (opts?.signOutIfDeleted !== false) {
      await signOutFirebaseMember();
    }
    return { ok: false, reason: 'deleted' };
  }

  const fingerprint = JSON.stringify([
    payload.member_code,
    payload.name,
    payload.status,
  ]);

  let memberDocReady = !opts?.forceVerifyDoc && lastMemberFingerprintMap.get(uid) === fingerprint;
  const authEmail = String(auth.currentUser.email || '').trim().toLowerCase().slice(0, 160);
  if (authEmail && authEmail.includes('@')) {
    cacheMemberAuthEmail(payload.phone, authEmail);
  }

  if (!memberDocReady) {
    const memberRef = doc(db, 'members', uid);
    const phoneRef = doc(db, 'phone_index', payload.phone);
    let existingSnap;
    try {
      existingSnap = await getDoc(memberRef);
    } catch (err: any) {
      const code = String(err?.code || '').trim();
      if (code === 'permission-denied' || code === 'unauthenticated') {
        await auth.currentUser.getIdToken(true).catch(() => {});
        try {
          existingSnap = await getDoc(memberRef);
        } catch (retryErr: any) {
          console.warn(`Firestore member get skipped (members/${uid}):`, retryErr?.message || retryErr);
          return {
            ok: false,
            reason: 'member-get-error',
            errorCode: String(retryErr?.code || code || 'permission-denied'),
            errorMessage: String(retryErr?.message || err?.message || ''),
          };
        }
      } else {
        console.warn(`Firestore member get skipped (members/${uid}):`, err?.message || err);
        return {
          ok: false,
          reason: 'member-get-error',
          errorCode: code || 'firestore/unavailable',
          errorMessage: String(err?.message || err || ''),
        };
      }
    }

    if (!existingSnap.exists()) {
      if (opts?.allowCreate === false) {
        return {
          ok: false,
          reason: 'member-missing-no-create',
          errorCode: 'member-missing-no-create',
        };
      }
      let phoneSnap: import('firebase/firestore').DocumentSnapshot | null = null;
      let phoneGetErrCode = '';
      try {
        phoneSnap = await getDoc(phoneRef);
      } catch (pErr: any) {
        phoneGetErrCode = String(pErr?.code || '');
      }

      if (phoneSnap?.exists() && String(phoneSnap.data()?.uid || '') !== uid) {
        return {
          ok: false,
          reason: 'phone-index-conflict',
          errorCode: 'phone-index-conflict',
          phoneIndexUid: String(phoneSnap.data()?.uid || ''),
        };
      }

      if (phoneGetErrCode === 'permission-denied') {
        return {
          ok: false,
          reason: 'phone-index-conflict',
          errorCode: 'permission-denied',
          errorMessage: 'এই মোবাইল নম্বরের সূচক (phone_index) অন্য অ্যাকাউন্টের সাথে যুক্ত অথবা পড়ার অনুমতি মেলেনি।',
        };
      }
      if (phoneGetErrCode && phoneGetErrCode !== 'not-found') {
        return {
          ok: false,
          reason: 'phone-index-read-error',
          errorCode: phoneGetErrCode,
          errorMessage: 'মোবাইল নম্বর সূচক যাচাই করা যায়নি; সুরক্ষার জন্য নতুন ফাঁকা প্রোফাইল তৈরি করা হয়নি।',
        };
      }

      const nameHash = await computePhoneNameHashSync(payload.phone, payload.name).catch(() => '');
      const phoneAlreadyOwnedByUid = Boolean(phoneSnap?.exists() && String(phoneSnap.data()?.uid || '') === uid);

      try {
        const batch = writeBatch(db);
        if (!phoneAlreadyOwnedByUid) {
          const phoneDocData: Record<string, any> = {
            uid,
            phone: payload.phone,
            member_code: payload.member_code,
            status: 'active',
            ...(nameHash ? { name_hash: nameHash } : {}),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          if (authEmail && authEmail.includes('@')) {
            phoneDocData.auth_email = authEmail;
          }
          batch.set(phoneRef, phoneDocData);
        }
        // Hardened firestore.rules requires ALL 6 balance fields strictly 0 on member create.
        // Never attempt to seed wallet_balance: 200 on create; bonuses/topups come from atomic transactions or Admin.
        batch.set(memberRef, {
          ...payload,
          status: 'active',
          wallet_balance: 0,
          topup_wallet_balance: 0,
          pending_amount: 0,
          received_amount: 0,
          referral_bonus_total: 0,
          product_bonus_total: 0,
          login_bonus_awarded: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await batch.commit();

        if (phoneAlreadyOwnedByUid) {
          const phonePatch: Record<string, any> = {
            member_code: payload.member_code,
            updatedAt: serverTimestamp(),
          };
          if (nameHash) phonePatch.name_hash = nameHash;
          if (authEmail && authEmail.includes('@')) phonePatch.auth_email = authEmail;
          await updateDoc(phoneRef, phonePatch).catch(() => {});
        }

        lastMemberFingerprintMap.set(uid, fingerprint);
        memberDocReady = true;
      } catch (err: any) {
        const errCode = String(err?.code || '').trim();
        console.warn(`Firestore member create mirror skipped (members/${uid}):`, err?.message || err);
        if (errCode === 'permission-denied' && phoneGetErrCode === 'permission-denied') {
          return {
            ok: false,
            reason: 'phone-index-conflict',
            errorCode: 'permission-denied',
            errorMessage: String(err?.message || err || ''),
          };
        }
        return {
          ok: false,
          reason: 'create-error',
          errorCode: errCode || 'firestore/create-failed',
          errorMessage: String(err?.message || err || ''),
        };
      }
    } else {
      // CRITICAL: Never overwrite financial balances (wallet_balance, topup_wallet_balance, etc.)
      // from client polling! Financial updates must come ONLY from atomic transactions / admin actions.
      const existingData = existingSnap.data();
      if (
        payload.name &&
        String(existingData?.name || '') !== payload.name &&
        existingData?.status !== 'suspended'
      ) {
        await updateDoc(memberRef, {
          name: payload.name,
          updatedAt: serverTimestamp(),
        }).catch(() => {});
      }
      if (payload.name && VALID_PHONE_RE.test(payload.phone)) {
        const expectedHash = await computePhoneNameHashSync(payload.phone, payload.name).catch(() => '');
        if (expectedHash) {
          const pIdxSnap = await getDoc(phoneRef).catch(() => null);
          if (pIdxSnap?.exists()) {
            const pData = pIdxSnap.data() as Record<string, any>;
            if (String(pData.uid || '') === uid && (pData.name_hash !== expectedHash || (authEmail && pData.auth_email !== authEmail))) {
              const patch: Record<string, any> = {
                name_hash: expectedHash,
                updatedAt: serverTimestamp(),
              };
              if (authEmail && authEmail.includes('@')) {
                patch.auth_email = authEmail;
              }
              await updateDoc(phoneRef, patch).catch(() => {});
            }
          } else if (pIdxSnap && !pIdxSnap.exists()) {
            await setDoc(phoneRef, {
              uid,
              phone: payload.phone,
              member_code: payload.member_code,
              status: existingData?.status || 'active',
              name_hash: expectedHash,
              ...(authEmail && authEmail.includes('@') ? { auth_email: authEmail } : {}),
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            }).catch(() => {});
          }
        }
      }
      lastMemberFingerprintMap.set(uid, fingerprint);
      memberDocReady = true;
    }
  }

  if (!memberDocReady) {
    return { ok: false, reason: 'create-error' };
  }

  // Ensure this member's unique referral code is indexed in member_referral_index (with parent_ref_code for Level C/D)
  await ensureMemberReferralTreeInFirestore(uid, {
    name: payload.name,
    member_code: payload.member_code,
    phone: payload.phone,
    referral_code: payload.referral_code,
    referred_by_code: payload.referred_by_code || null,
    referred_by_admin: Boolean(payload.referred_by_admin),
    created_at: user.created_at,
  }).catch(() => {});

  // Orders are synchronized strictly atomically via syncCustomerOrderToFirestore / syncCustomerOrderClaimToFirestore.
  // Never push stale local order arrays inside syncMemberSnapshotToFirestore.
  void orders;
  return { ok: true, reason: 'ok' };
}

export function getCurrentWeekStartUtc(nowMs = Date.now()): Date {
  const d = new Date(nowMs);
  const utcDay = d.getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const diffToMon = (utcDay + 6) % 7;
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diffToMon, 0, 0, 0, 0));
}

export function getCurrentWeekKeyUtc(nowMs = Date.now()): string {
  return getCurrentWeekStartUtc(nowMs).toISOString().slice(0, 10);
}

const lastReferralTreeFingerprintMap = new Map<string, string>();
const REF_TREE_STORAGE_PREFIX = 'fruvella_reftree_ok_v1_';

function normalizeRefCodeClient(raw?: string | null): string {
  const clean = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_\-]/g, '')
    .slice(0, 32);
  return clean.length >= 3 ? clean : '';
}

export interface EnsureReferralTreeResult {
  ok: boolean;
  indexedSelf: boolean;
  linkedParentRef: boolean;
  linkedTiers: Array<'B' | 'C' | 'D'>;
  errors: string[];
}

/**
 * Idempotently guarantees:
 * 1. member_referral_index/{referral_code} exists with zero phone PII and write-once parent_ref_code (when referred by a member).
 * 2. Up to 3 upline levels (B -> C -> D) receive a deduplicated members/{uplineUid}/team_members/{uid} edge.
 * Strictly non-destructive: never touches wallet balances or orders.
 */
export async function ensureMemberReferralTreeInFirestore(
  uid: string,
  member: {
    name?: string | null;
    member_code?: string | null;
    phone?: string | null;
    referral_code?: string | null;
    referred_by_code?: string | null;
    referred_by_admin?: boolean | number | null;
    created_at?: string | null;
  },
  opts?: { force?: boolean }
): Promise<EnsureReferralTreeResult> {
  const result: EnsureReferralTreeResult = {
    ok: false,
    indexedSelf: false,
    linkedParentRef: false,
    linkedTiers: [],
    errors: [],
  };
  if (!uid || !VALID_ID_RE.test(uid) || !auth.currentUser || auth.currentUser.uid !== uid) {
    return result;
  }

  const myRefCode = normalizeRefCodeClient(member.referral_code);
  const myMemberCode = normalizeRefCodeClient(member.member_code);
  const myName = String(member.name || 'সদস্য').trim().slice(0, 120) || 'সদস্য';
  const myPhone = normalizeBdPhoneClient(String(member.phone || '')) || '';
  const rawReferredBy = normalizeRefCodeClient(member.referred_by_code);
  const referredByCode =
    rawReferredBy && rawReferredBy !== myRefCode ? rawReferredBy : '';
  const isAdminRef = Boolean(member.referred_by_admin) || referredByCode.startsWith('ADM-');

  const fingerprint = JSON.stringify([myRefCode, myMemberCode, myName, myPhone, referredByCode, isAdminRef ? 1 : 0]);
  if (!opts?.force) {
    if (lastReferralTreeFingerprintMap.get(uid) === fingerprint) {
      return { ...result, ok: true };
    }
    try {
      if (typeof window !== 'undefined' && window.localStorage.getItem(REF_TREE_STORAGE_PREFIX + uid) === fingerprint) {
        lastReferralTreeFingerprintMap.set(uid, fingerprint);
        return { ...result, ok: true };
      }
    } catch {
      // ignore storage errors
    }
  }

  let verifiedParentIdxData: Record<string, any> | null = null;
  let validMemberParentCode = '';

  if (referredByCode && !isAdminRef) {
    try {
      const parentIdxSnap = await getDoc(doc(db, 'member_referral_index', referredByCode));
      if (parentIdxSnap.exists()) {
        const pd = parentIdxSnap.data() as Record<string, any>;
        const parentUid = String(pd.uid || '').trim();
        if (parentUid && parentUid !== uid) {
          verifiedParentIdxData = pd;
          validMemberParentCode = referredByCode;
        }
      }
    } catch (err: any) {
      result.errors.push(`parent_ref_read:${err?.code || err?.message || err}`);
    }
  }

  // 1. Ensure self member_referral_index doc exists (with parent_ref_code if valid member referrer)
  if (myRefCode && myMemberCode) {
    try {
      const selfIdxRef = doc(db, 'member_referral_index', myRefCode);
      const selfIdxSnap = await getDoc(selfIdxRef);
      if (!selfIdxSnap.exists()) {
        const selfPayload: Record<string, any> = {
          uid,
          name: myName,
          member_code: myMemberCode,
          createdAt: serverTimestamp(),
        };
        if (validMemberParentCode && validMemberParentCode !== myRefCode) {
          selfPayload.parent_ref_code = validMemberParentCode;
          result.linkedParentRef = true;
        }
        await setDoc(selfIdxRef, selfPayload);
        result.indexedSelf = true;
      } else {
        const existingIdx = selfIdxSnap.data() as Record<string, any>;
        if (String(existingIdx.uid || '') === uid) {
          result.indexedSelf = true;
          const patch: Record<string, any> = {};
          const existingParent = normalizeRefCodeClient(existingIdx.parent_ref_code);
          if (!existingParent && validMemberParentCode && validMemberParentCode !== myRefCode) {
            patch.parent_ref_code = validMemberParentCode;
            result.linkedParentRef = true;
          }
          if (myName && String(existingIdx.name || '') !== myName) {
            patch.name = myName;
          }
          if (myMemberCode && String(existingIdx.member_code || '') !== myMemberCode) {
            patch.member_code = myMemberCode;
          }
          if (Object.keys(patch).length > 0) {
            patch.updatedAt = serverTimestamp();
            await updateDoc(selfIdxRef, patch);
          }
        }
      }
    } catch (err: any) {
      result.errors.push(`self_ref_idx:${err?.code || err?.message || err}`);
    }
  }

  // 2. Link up to 3 uplines (Tier B, C, D) in members/{uplineUid}/team_members/{uid}
  if (validMemberParentCode && verifiedParentIdxData && VALID_PHONE_RE.test(myPhone) && myMemberCode) {
    const visitedUids = new Set<string>([uid]);
    const tiers: Array<'B' | 'C' | 'D'> = ['B', 'C', 'D'];
    let curIdxData: Record<string, any> | null = verifiedParentIdxData;
    const createdAtIso = String(member.created_at || new Date().toISOString()).slice(0, 64);

    for (const tier of tiers) {
      if (!curIdxData) break;
      const uplineUid = String(curIdxData.uid || '').trim();
      if (!uplineUid || !VALID_ID_RE.test(uplineUid) || visitedUids.has(uplineUid)) {
        break;
      }
      visitedUids.add(uplineUid);

      try {
        const edgeRef = doc(db, 'members', uplineUid, 'team_members', uid);
        const edgeSnap = await getDoc(edgeRef);
        if (!edgeSnap.exists()) {
          await setDoc(edgeRef, {
            uid,
            upline_uid: uplineUid,
            tier,
            name: myName,
            member_code: myMemberCode,
            phone: myPhone,
            referred_by_code: validMemberParentCode,
            created_at: createdAtIso,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          result.linkedTiers.push(tier);
        } else {
          const ex = edgeSnap.data() as Record<string, any>;
          if (
            String(ex.name || '') !== myName ||
            String(ex.member_code || '') !== myMemberCode ||
            String(ex.phone || '') !== myPhone
          ) {
            await updateDoc(edgeRef, {
              name: myName,
              member_code: myMemberCode,
              phone: myPhone,
              updatedAt: serverTimestamp(),
            });
          }
          result.linkedTiers.push(tier);
        }
      } catch (err: any) {
        result.errors.push(`tier_${tier}:${err?.code || err?.message || err}`);
      }

      if (tier === 'D') break;
      const nextParentCode = normalizeRefCodeClient(curIdxData.parent_ref_code);
      if (!nextParentCode || nextParentCode.startsWith('ADM-')) break;
      try {
        const nextSnap = await getDoc(doc(db, 'member_referral_index', nextParentCode));
        curIdxData = nextSnap.exists() ? (nextSnap.data() as Record<string, any>) : null;
      } catch {
        curIdxData = null;
      }
    }
  }

  result.ok = result.errors.length === 0;
  // Cache ONLY when fully succeeded (or standalone member with no referrer) so transient failures retry next load
  if (result.ok && (!validMemberParentCode || result.linkedTiers.includes('B'))) {
    lastReferralTreeFingerprintMap.set(uid, fingerprint);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(REF_TREE_STORAGE_PREFIX + uid, fingerprint);
      }
    } catch {
      // ignore storage errors
    }
  }
  return result;
}

export interface TeamMemberDirectoryEntry {
  id: number;
  uid: string;
  member_code: string;
  name: string;
  phone: string;
  tier: 'B' | 'C' | 'D';
  referred_by_code: string;
  referral_bonus_awarded: number;
  created_at: string;
}

export async function fetchMemberTeamTiersFromFirestore(uid: string): Promise<{
  referrals: TeamMemberDirectoryEntry[];
  B: TeamMemberDirectoryEntry[];
  C: TeamMemberDirectoryEntry[];
  D: TeamMemberDirectoryEntry[];
  weeklyInviteCount: number;
  weekKey: string;
}> {
  const weekStart = getCurrentWeekStartUtc();
  const weekStartMs = weekStart.getTime();
  const weekKey = weekStart.toISOString().slice(0, 10);
  const empty = {
    referrals: [] as TeamMemberDirectoryEntry[],
    B: [] as TeamMemberDirectoryEntry[],
    C: [] as TeamMemberDirectoryEntry[],
    D: [] as TeamMemberDirectoryEntry[],
    weeklyInviteCount: 0,
    weekKey,
  };
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return empty;

  try {
    const snap = await getDocs(query(collection(db, 'members', uid, 'team_members'), limit(500)));
    const seenByTier: Record<'B' | 'C' | 'D', Set<string>> = {
      B: new Set<string>(),
      C: new Set<string>(),
      D: new Set<string>(),
    };
    const tiers: Record<'B' | 'C' | 'D', TeamMemberDirectoryEntry[]> = { B: [], C: [], D: [] };
    let seq = 1;

    for (const d of snap.docs) {
      const td = d.data() as Record<string, any>;
      const childUid = String(td.uid || d.id).trim();
      const rawTier = String(td.tier || 'B').trim().toUpperCase();
      const tier: 'B' | 'C' | 'D' = rawTier === 'C' ? 'C' : rawTier === 'D' ? 'D' : 'B';
      if (!childUid || childUid === uid || seenByTier[tier].has(childUid)) continue;
      seenByTier[tier].add(childUid);

      const createdIso =
        typeof td.createdAt?.toDate === 'function'
          ? td.createdAt.toDate().toISOString()
          : String(td.created_at || new Date().toISOString());

      tiers[tier].push({
        id: seq++,
        uid: childUid,
        member_code: String(td.member_code || ''),
        name: String(td.name || 'সদস্য'),
        phone: String(td.phone || ''),
        tier,
        referred_by_code: String(td.referred_by_code || ''),
        referral_bonus_awarded: td.referral_bonus_awarded ? 1 : 0,
        created_at: createdIso,
      });
    }

    const sortNewest = (arr: TeamMemberDirectoryEntry[]) =>
      arr.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    sortNewest(tiers.B);
    sortNewest(tiers.C);
    sortNewest(tiers.D);

    const weeklyInviteCount = tiers.B.filter((m) => {
      const ms = Date.parse(m.created_at);
      return Number.isFinite(ms) && ms >= weekStartMs;
    }).length;

    return {
      referrals: tiers.B,
      B: tiers.B,
      C: tiers.C,
      D: tiers.D,
      weeklyInviteCount,
      weekKey,
    };
  } catch (err: any) {
    console.warn(`Firestore team_members fetch failed (members/${uid}/team_members):`, err?.code || err?.message || err);
    return empty;
  }
}

export async function syncMemberSnapshotToFirestore(
  uid: string,
  user: UserProfile,
  orders?: OrderRecord[]
): Promise<void> {
  await syncMemberSnapshotToFirestoreDetailed(uid, user, orders);
}

export async function syncMemberPaymentAccountToFirestore(
  uid: string,
  account: {
    method: 'bkash' | 'nagad' | string;
    account_number: string;
    account_holder: string;
    is_primary?: number | boolean;
    updated_at?: string;
  }
): Promise<{ ok: boolean; error?: string }> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) {
    return { ok: false, error: 'Firebase সদস্য সেশন সক্রিয় নয়।' };
  }
  const cleanNum = normalizeBdPhoneClient(account.account_number);
  const method = account.method === 'nagad' ? 'nagad' : 'bkash';
  const cleanHolder = String(account.account_holder || '').trim().slice(0, 120);
  if (!cleanNum || !cleanHolder) {
    return { ok: false, error: 'অ্যাকাউন্টধারীর নাম ও সঠিক ১১ সংখ্যার নম্বর দিন।' };
  }

  const docId = `pa_${uid}_${cleanNum}`;
  const nowIso = String(account.updated_at || new Date().toISOString());

  try {
    const existingSnap = await getDocs(
      query(collection(db, 'payment_accounts'), where('uid', '==', uid), limit(30))
    );
    // Once a member has any payment account set, members cannot overwrite or delete it.
    if (!existingSnap.empty) {
      return {
        ok: false,
        error:
          'আপনার এই পেজটি লক আছে। আপনি যদি বিকাশ অথবা নগদ নম্বর পরিবর্তন করতে চান, তাহলে অ্যাডমিনের সাথে যোগাযোগ করুন। গ্রাহক সেবার জন্য অনলাইন গ্রাহক সেবায় যোগাযোগ করুন, তারা যাচাই করে আপনাকে সাহায্য করবেন। নিজে থেকে নম্বর পরিবর্তন করা যাবে না।',
      };
    }

    const targetRef = doc(db, 'payment_accounts', docId);
    await setDoc(targetRef, {
      docId,
      uid,
      method,
      account_number: cleanNum,
      account_holder: cleanHolder,
      approval_status: 'pending_admin',
      is_primary: true,
      updated_at: nowIso,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    // Read-back confirmation
    const confirmSnap = await getDoc(targetRef);
    if (!confirmSnap.exists() || String(confirmSnap.data()?.account_number || '') !== cleanNum) {
      return { ok: false, error: 'পেমেন্ট নম্বর সংরক্ষণ যাচাই ব্যর্থ হয়েছে।' };
    }
    return { ok: true };
  } catch (err: any) {
    console.warn('Firestore payment_account mirror failed:', err?.message || err);
    return { ok: false, error: err?.message || 'Firebase-এ পেমেন্ট নম্বর সংরক্ষণ করা যায়নি।' };
  }
}

export async function fetchMemberPaymentAccountsFromFirestore(uid: string): Promise<PaymentAccount[]> {
  if (!uid || !auth.currentUser) return [];
  try {
    const snap = await getDocs(
      query(collection(db, 'payment_accounts'), where('uid', '==', uid), limit(30))
    );
    if (snap.empty) return [];
    const mapped = snap.docs.map((d, i) => {
      const data = d.data() as Record<string, any>;
      const rawStatus = String(data.approval_status || 'pending_admin');
      const createdIso =
        typeof data.createdAt?.toDate === 'function'
          ? data.createdAt.toDate().toISOString()
          : String(data.created_at || data.updated_at || '');
      const updatedIso =
        typeof data.updatedAt?.toDate === 'function'
          ? data.updatedAt.toDate().toISOString()
          : String(data.updated_at || data.created_at || new Date().toISOString());
      return {
        id: i + 1,
        user_id: 1,
        method: (data.method === 'nagad' ? 'nagad' : 'bkash') as 'bkash' | 'nagad',
        account_holder: String(data.account_holder || ''),
        account_number: String(data.account_number || ''),
        approval_status: rawStatus,
        is_primary: data.is_primary ? 1 : 0,
        updated_at: updatedIso,
        _createdIso: createdIso,
      };
    });
    const approved = mapped
      .filter((a) => a.approval_status === 'approved')
      .sort((a, b) => {
        if (b.is_primary !== a.is_primary) return b.is_primary - a.is_primary;
        return a.updated_at < b.updated_at ? 1 : -1;
      });
    const pending = mapped
      .filter((a) => a.approval_status === 'pending' || a.approval_status === 'pending_admin')
      .sort((a, b) => a._createdIso.localeCompare(b._createdIso));
    const rejected = mapped
      .filter((a) => a.approval_status === 'rejected')
      .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
    const chosen = approved[0] || pending[0] || rejected[0];
    if (!chosen) return [];
    const { _createdIso: _ignore, ...clean } = chosen;
    return [clean];
  } catch {
    return [];
  }
}

export async function syncMemberTopupToFirestore(
  uid: string,
  topup: TopupRequest
): Promise<void> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return;
  const reqNum = String(topup?.request_number || '').trim();
  if (!reqNum || !VALID_ID_RE.test(reqNum)) return;
  const rawScreenshot = typeof topup.screenshot_url === 'string' ? topup.screenshot_url.trim() : '';
  const cleanScreenshot =
    rawScreenshot.length >= 30 &&
    rawScreenshot.length <= 700000 &&
    /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(rawScreenshot)
      ? rawScreenshot
      : '';
  try {
    const ref = doc(db, 'topup_requests', reqNum);
    const snap = await getDoc(ref);
    if (snap.exists()) return;
    const payChannel = topup.channel === 'nagad' || topup.method === 'nagad' ? 'nagad' : 'bkash';
    const targetNum = String(topup.wallet_number || topup.target_number || '').trim();
    const payload: Record<string, any> = {
      request_number: reqNum,
      uid,
      amount: Math.max(200, Number(topup.amount || 0)),
      method: payChannel,
      channel: payChannel,
      trx_id: String(topup.trx_id || '').trim().slice(0, 80),
      screenshot_url: cleanScreenshot,
      status: 'pending',
      created_at: String(topup.created_at || new Date().toISOString()).slice(0, 64),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    if (targetNum.length >= 11 && targetNum.length <= 20) {
      payload.target_number = targetNum;
      payload.wallet_number = targetNum;
    }
    if (topup.sender_number && String(topup.sender_number).trim()) {
      payload.sender_number = String(topup.sender_number).trim().slice(0, 20);
    }
    await setDoc(ref, payload);
  } catch (err: any) {
    console.warn(`Firestore topup create mirror skipped (${reqNum}):`, err?.message || err);
  }
}

export async function fetchMemberTopupsFromFirestore(uid: string): Promise<TopupRequest[]> {
  if (!uid || !auth.currentUser) return [];
  try {
    const snap = await getDocs(
      query(collection(db, 'topup_requests'), where('uid', '==', uid), limit(200))
    );
    return snap.docs
      .map((d, i) => {
        const td = d.data() as Record<string, any>;
        const createdIso =
          typeof td.createdAt?.toDate === 'function'
            ? td.createdAt.toDate().toISOString()
            : String(td.created_at || new Date().toISOString());
        return {
          id: i + 1,
          request_number: String(td.request_number || d.id),
          user_id: 1,
          uid,
          channel: td.channel === 'nagad' || td.method === 'nagad' ? 'nagad' : 'bkash',
          method: td.channel === 'nagad' || td.method === 'nagad' ? 'nagad' : 'bkash',
          wallet_number: String(td.wallet_number || td.target_number || ''),
          trx_id: String(td.trx_id || ''),
          screenshot_url: td.screenshot_url ? String(td.screenshot_url) : null,
          amount: Number(td.amount || 0),
          status: (td.status as TopupRequest['status']) || 'pending',
          verified_by: td.verified_by ? String(td.verified_by) : undefined,
          admin_note: td.admin_note ? String(td.admin_note) : null,
          verified_at: td.verified_at ? String(td.verified_at) : null,
          created_at: createdIso,
        } as TopupRequest;
      })
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  } catch {
    return [];
  }
}

export async function fetchMemberTransactionsFromFirestore(uid: string): Promise<TransactionRecord[]> {
  if (!uid || !auth.currentUser) return [];
  try {
    const snap = await getDocs(
      query(collection(db, 'transactions'), where('uid', '==', uid), limit(250))
    );
    return snap.docs
      .map((d, i) => {
        const td = d.data() as Record<string, any>;
        const createdIso =
          typeof td.createdAt?.toDate === 'function'
            ? td.createdAt.toDate().toISOString()
            : String(td.created_at || new Date().toISOString());
        return {
          id: i + 1,
          tx_number: String(td.tx_number || d.id),
          user_id: 1,
          type: String(td.type || ''),
          amount: Number(td.amount || 0),
          balance_after:
            td.balance_after === null || td.balance_after === undefined
              ? null
              : Number(td.balance_after),
          status: String(td.status || 'completed'),
          reference_id: td.reference_id || null,
          description_bn: String(td.description_bn || ''),
          created_at: createdIso,
        } as TransactionRecord;
      })
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  } catch {
    return [];
  }
}

export async function fetchMemberWithdrawalsFromFirestore(uid: string): Promise<WithdrawRequest[]> {
  if (!uid || !auth.currentUser) return [];
  try {
    const snap = await getDocs(
      query(collection(db, 'withdraw_requests'), where('uid', '==', uid), limit(150))
    );
    return snap.docs
      .map((d, i) => {
        const wd = d.data() as Record<string, any>;
        const createdIso =
          typeof wd.createdAt?.toDate === 'function'
            ? wd.createdAt.toDate().toISOString()
            : String(wd.created_at || new Date().toISOString());
        return {
          id: i + 1,
          request_number: String(wd.request_number || d.id),
          user_id: 1,
          amount: Number(wd.amount || 0),
          fee_amount: Number(wd.fee_amount || 0),
          net_amount: Number(wd.net_amount || 0),
          method: String(wd.method || 'bkash'),
          account_number: String(wd.account_number || ''),
          account_holder: String(wd.account_holder || ''),
          status: (wd.status as WithdrawRequest['status']) || 'pending',
          admin_note: wd.admin_note ? String(wd.admin_note) : null,
          processed_at: wd.processed_at ? String(wd.processed_at) : (wd.verified_at ? String(wd.verified_at) : null),
          created_at: createdIso,
        } as WithdrawRequest;
      })
      .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  } catch {
    return [];
  }
}

export async function updateMemberPendingTopupTrxInFirestore(
  uid: string,
  requestNumber: string,
  trxId: string
): Promise<void> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return;
  const reqNum = String(requestNumber || '').trim();
  const cleanTrx = String(trxId || '').trim().slice(0, 80);
  if (!reqNum || !VALID_ID_RE.test(reqNum) || cleanTrx.length < 4) return;
  try {
    const ref = doc(db, 'topup_requests', reqNum);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    const data = snap.data() as Record<string, any>;
    if (String(data.uid || '') !== uid || data.status !== 'pending') return;
    await updateDoc(ref, {
      trx_id: cleanTrx,
      updatedAt: serverTimestamp(),
    });
  } catch (err: any) {
    console.warn(`Firestore pending topup TrxID update skipped (${reqNum}):`, err?.message || err);
  }
}

export async function syncCustomerOrderToFirestore(
  uid: string,
  opts: {
    order: OrderRecord;
    productSlug?: string;
    totalCost: number;
    totalPendingForOrder: number;
    productBonusAmount: number;
    isFirstProductOrder?: boolean;
    inviteBonusAmount?: number;
  }
): Promise<void> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return;
  const ord = opts.order;
  const orderNum = String(ord?.order_number || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_\-]/g, '')
    .slice(0, 48);
  if (!orderNum || !VALID_CODE_RE.test(orderNum) || orderNum.length < 3) return;
  if (await isDeletedMemberInFirestore(uid, null).catch(() => false)) return;

  const totalCost = Math.max(0, Number(opts.totalCost || ord.total_amount || 0));
  const totalPendingForOrder = Math.max(0, Number(opts.totalPendingForOrder || 0));
  const uploadBonusAmt = Math.max(0, Number(opts.productBonusAmount || ord.product_bonus_amount || 0));
  const orderedAtIso = String(ord.ordered_at || new Date().toISOString()).slice(0, 64);

  let buyerNameForRef = 'সদস্য';
  let buyerRefCode = '';
  let buyerAlreadyAwardedRef = false;

  try {
    await runTransaction(db, async (tx) => {
      const ordRef = doc(db, 'members', uid, 'orders', orderNum);
      const globalOrdRef = doc(db, 'orders', orderNum);
      const memRef = doc(db, 'members', uid);
      const [existingOrd, mSnap] = await Promise.all([tx.get(ordRef), tx.get(memRef)]);
      if (existingOrd.exists() || !mSnap.exists()) return;

      const mData = mSnap.data() as Record<string, any>;
      buyerNameForRef = String(mData.name || 'সদস্য').trim();
      buyerRefCode = String(mData.referred_by_code || '').trim().toUpperCase();
      buyerAlreadyAwardedRef = Boolean(mData.referral_bonus_awarded);

      let curTopup = Math.max(0, Number(mData.topup_wallet_balance || 0));
      let curWallet = Math.max(0, Number(mData.wallet_balance || 0));
      let remaining = totalCost;

      if (curTopup >= remaining) {
        curTopup = Math.round((curTopup - remaining) * 100) / 100;
        remaining = 0;
      } else {
        remaining = Math.round((remaining - curTopup) * 100) / 100;
        curTopup = 0;
        curWallet = Math.max(0, Math.round((curWallet - remaining) * 100) / 100);
      }

      const finalWallet = Math.round((curWallet + uploadBonusAmt) * 100) / 100;
      const nextProdBonusTotal = Math.round((Number(mData.product_bonus_total || 0) + uploadBonusAmt) * 100) / 100;
      const nextPending = Math.round((Number(mData.pending_amount || 0) + totalPendingForOrder) * 100) / 100;

      const prevMaxProdPrice = Math.max(0, Number(mData.max_product_price || 0));
      const ordUnitPrice = Math.max(0, Number(ord.product_price || 0));
      const nextMaxProdPrice = Math.max(prevMaxProdPrice, ordUnitPrice);

      tx.update(memRef, {
        topup_wallet_balance: curTopup,
        wallet_balance: finalWallet,
        product_bonus_total: nextProdBonusTotal,
        pending_amount: nextPending,
        last_order_num: orderNum,
        max_product_price: nextMaxProdPrice,
        updatedAt: serverTimestamp(),
      });

      const orderPayload: Record<string, any> = {
        uid,
        order_number: orderNum,
        product_id: Number(ord.product_id || 1),
        product_name_bn: String(ord.product_name_bn || 'FRUVELLA Product').slice(0, 160),
        product_name_en: String(ord.product_name_en || ord.product_name_bn || 'Product').slice(0, 160),
        product_price: Math.max(0, Number(ord.product_price || 0)),
        quantity: Math.max(1, Number(ord.quantity || 1)),
        total_amount: Math.max(0, Number(ord.total_amount || totalCost)),
        daily_payout_amount: Math.max(0, Number(ord.daily_payout_amount || 0)),
        total_days: Math.max(1, Number(ord.total_days || 1)),
        days_claimed: Math.max(0, Number(ord.days_claimed || 0)),
        product_bonus_amount: uploadBonusAmt,
        bonus_eligible: uploadBonusAmt > 0 ? 1 : 0,
        status: ['pending', 'waiting_24h', 'claim_window_open', 'claim_pending_payout'].includes(String(ord.status))
          ? String(ord.status)
          : 'waiting_24h',
        ordered_at: orderedAtIso,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (opts.productSlug) {
        orderPayload.product_slug = String(opts.productSlug).slice(0, 128);
      }
      if (ord.first_24h_ends_at) {
        orderPayload.first_24h_ends_at = String(ord.first_24h_ends_at).slice(0, 64);
      }
      if (ord.second_24h_ends_at) {
        orderPayload.second_24h_ends_at = String(ord.second_24h_ends_at).slice(0, 64);
      }
      if (ord.claim_anchor_at || ord.first_24h_ends_at) {
        const anchorStr = String(ord.claim_anchor_at || ord.first_24h_ends_at).slice(0, 64);
        orderPayload.claim_anchor_at = anchorStr;
        const parsedMs = Number(ord.claim_anchor_ms || Date.parse(anchorStr));
        if (Number.isFinite(parsedMs) && parsedMs >= 1577836800000) {
          orderPayload.claim_anchor_ms = Math.round(parsedMs);
        }
      }

      tx.set(ordRef, orderPayload);
      tx.set(globalOrdRef, orderPayload);

      const txPurchaseNum = `TXP_${orderNum}`;
      tx.set(doc(db, 'transactions', txPurchaseNum), {
        tx_number: txPurchaseNum,
        uid,
        type: 'order_purchase',
        amount: -totalCost,
        balance_after: Math.round((curTopup + curWallet) * 100) / 100,
        status: 'completed',
        reference_id: orderNum,
        description_bn: `${orderPayload.product_name_bn} (${orderPayload.quantity}টি) পণ্য সংগ্রহ`,
        created_at: orderedAtIso,
        createdAt: serverTimestamp(),
      });

      if (uploadBonusAmt > 0) {
        const txBonusNum = `PBN_${orderNum}`;
        tx.set(doc(db, 'transactions', txBonusNum), {
          tx_number: txBonusNum,
          uid,
          type: 'product_bonus',
          amount: uploadBonusAmt,
          balance_after: finalWallet,
          status: 'completed',
          reference_id: orderNum,
          description_bn: `${orderPayload.product_name_bn} আপগ্রেড/আপলোড বোনাস যুক্ত (#${orderNum})`,
          created_at: orderedAtIso,
          createdAt: serverTimestamp(),
        });
      }
    });

    const oneTimeInviteAmt = Math.max(0, Number(opts.inviteBonusAmount || 0));
    if (
      opts.isFirstProductOrder &&
      !buyerAlreadyAwardedRef &&
      buyerRefCode &&
      oneTimeInviteAmt > 0 &&
      oneTimeInviteAmt <= 100000
    ) {
      const claimRef = doc(db, 'invite_bonus_claims', uid);
      const [claimSnap, refIdxSnap, cfgSnap] = await Promise.all([
        getDoc(claimRef).catch(() => null),
        getDoc(doc(db, 'member_referral_index', buyerRefCode)).catch(() => null),
        getDoc(doc(db, 'public_config', 'app_settings')).catch(() => null),
      ]);
      const cfg = cfgSnap?.exists() ? (cfgSnap.data() as Record<string, any>) : {};
      const refEnabled = cfg.referral_bonus_enabled !== false && cfg.referral_bonus_enabled !== 'false';
      const minProdPrice = Math.max(0, Number(cfg.referral_min_product_price || 0) || 0);
      const ordUnitPrice = Math.max(0, Number(ord.product_price || 0));
      if (refEnabled && ordUnitPrice >= minProdPrice && claimSnap && !claimSnap.exists() && refIdxSnap?.exists()) {
        const refUid = String(refIdxSnap.data()?.uid || '').trim();
        if (refUid && refUid !== uid) {
          const refBatch = writeBatch(db);
          refBatch.set(claimRef, {
            buyer_uid: uid,
            referrer_uid: refUid,
            order_number: orderNum,
            product_id: Number(ord.product_id || 1),
            amount: oneTimeInviteAmt,
            createdAt: serverTimestamp(),
          });
          refBatch.update(doc(db, 'members', uid), {
            referral_bonus_awarded: true,
            updatedAt: serverTimestamp(),
          });
          refBatch.update(doc(db, 'members', refUid), {
            wallet_balance: increment(oneTimeInviteAmt),
            referral_bonus_total: increment(oneTimeInviteAmt),
            updatedAt: serverTimestamp(),
          });
          const txRefNum = `RFB_FIRST_${uid}`;
          refBatch.set(doc(db, 'transactions', txRefNum), {
            tx_number: txRefNum,
            uid: refUid,
            type: 'referral_bonus',
            amount: oneTimeInviteAmt,
            balance_after: null,
            status: 'completed',
            reference_id: orderNum,
            description_bn: `${buyerNameForRef}-এর ১ম পণ্য সংগ্রহে এককালীন আমন্ত্রণ বোনাস`,
            created_at: orderedAtIso,
            createdAt: serverTimestamp(),
          });
          const notifRefId = `notif_rfb_first_${uid}`;
          refBatch.set(doc(db, 'notifications', notifRefId), {
            uid: refUid,
            title_bn: 'আমন্ত্রণ বোনাস যুক্ত হয়েছে',
            body_bn: `আপনার আমন্ত্রিত সদস্য ${buyerNameForRef} তার ১ম পণ্য সংগ্রহ করায় এককালীন ৳${oneTimeInviteAmt} আমন্ত্রণ বোনাস যুক্ত হয়েছে।`,
            category: 'notice',
            created_at: orderedAtIso,
            createdAt: serverTimestamp(),
          });
          await refBatch.commit().catch(() => {});
        }
      }
    }
  } catch (err: any) {
    console.warn(`Firestore customer order mirror skipped (${orderNum}):`, err?.message || err);
  }
}

export async function syncCustomerOrderClaimToFirestore(
  uid: string,
  opts: {
    order: OrderRecord;
    payoutAmt: number;
    claimedDay: number;
  }
): Promise<void> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return;
  const ord = opts.order;
  const orderNum = String(ord?.order_number || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_\-]/g, '')
    .slice(0, 48);
  if (!orderNum || !VALID_CODE_RE.test(orderNum)) return;

  const payoutAmt = Math.max(0, Number(opts.payoutAmt || ord.daily_payout_amount || 0));
  const claimedDay = Math.max(1, Number(opts.claimedDay || ord.days_claimed || 1));
  const payoutTxId = `PAY_${orderNum}_D${claimedDay}`;
  const prevTxId = claimedDay > 1 ? `PAY_${orderNum}_D${claimedDay - 1}` : null;
  const nowIso = new Date().toISOString();
  const bdKey = (msOrIso: number | string) => {
    const ms = typeof msOrIso === 'number' ? msOrIso : Date.parse(String(msOrIso || ''));
    return Number.isFinite(ms) ? new Date(ms + 6 * 3600 * 1000).toISOString().slice(0, 10) : '';
  };
  const todayBd = bdKey(Date.now());

  try {
    await runTransaction(db, async (tx) => {
      const memRef = doc(db, 'members', uid);
      const ordRef = doc(db, 'members', uid, 'orders', orderNum);
      const globalOrdRef = doc(db, 'orders', orderNum);
      const txLockRef = doc(db, 'transactions', payoutTxId);
      const prevTxRef = prevTxId ? doc(db, 'transactions', prevTxId) : null;

      const [mSnap, oSnap, gSnap, txLockSnap, prevTxSnap] = await Promise.all([
        tx.get(memRef),
        tx.get(ordRef),
        tx.get(globalOrdRef),
        tx.get(txLockRef),
        prevTxRef ? tx.get(prevTxRef) : Promise.resolve(null),
      ]);
      if (txLockSnap.exists() || !mSnap.exists()) return;
      if (oSnap.exists() && Number(oSnap.data()?.days_claimed || 0) >= claimedDay) return;
      if (gSnap.exists() && Number(gSnap.data()?.days_claimed || 0) >= claimedDay) return;
      const existingClaimAt = oSnap.data()?.claimed_at || gSnap.data()?.claimed_at;
      if (existingClaimAt && bdKey(existingClaimAt) === todayBd) return;
      if (prevTxSnap?.exists()) {
        const pd = prevTxSnap.data() as Record<string, any>;
        const prevMs =
          typeof pd.createdAt?.toDate === 'function' ? pd.createdAt.toDate().getTime() : Date.parse(String(pd.created_at || ''));
        if (Number.isFinite(prevMs) && bdKey(prevMs) === todayBd) return;
      }

      const mData = mSnap.data() as Record<string, any>;
      const newWallet = Math.round((Number(mData.wallet_balance || 0) + payoutAmt) * 100) / 100;
      const newPending = Math.max(0, Math.round((Number(mData.pending_amount || 0) - payoutAmt) * 100) / 100);
      const newReceived = Math.round((Number(mData.received_amount || 0) + payoutAmt) * 100) / 100;

      tx.update(memRef, {
        wallet_balance: newWallet,
        pending_amount: newPending,
        received_amount: newReceived,
        last_claim_order_num: orderNum,
        updatedAt: serverTimestamp(),
      });

      const isFinalDay = String(ord.status) === 'completed' || claimedDay >= Number(ord.total_days || 1);
      const orderPatch: Record<string, any> = isFinalDay
        ? {
            days_claimed: claimedDay,
            status: 'completed',
            claimed_at: String(ord.claimed_at || nowIso).slice(0, 64),
            payout_verified_at: String(ord.payout_verified_at || nowIso).slice(0, 64),
            updatedAt: serverTimestamp(),
          }
        : {
            days_claimed: claimedDay,
            status: 'waiting_24h',
            claimed_at: String(ord.claimed_at || nowIso).slice(0, 64),
            ...(ord.first_24h_ends_at ? { first_24h_ends_at: String(ord.first_24h_ends_at).slice(0, 64) } : {}),
            ...(ord.second_24h_ends_at ? { second_24h_ends_at: String(ord.second_24h_ends_at).slice(0, 64) } : {}),
            ...(ord.claim_anchor_at ? { claim_anchor_at: String(ord.claim_anchor_at).slice(0, 64) } : {}),
            ...(Number.isFinite(Number(ord.claim_anchor_ms)) && Number(ord.claim_anchor_ms) >= 1577836800000
              ? { claim_anchor_ms: Math.round(Number(ord.claim_anchor_ms)) }
              : {}),
            updatedAt: serverTimestamp(),
          };

      if (oSnap.exists() && !['completed', 'cancelled', 'refunded'].includes(String(oSnap.data()?.status || ''))) {
        tx.update(ordRef, orderPatch);
      }
      if (gSnap.exists() && !['completed', 'cancelled', 'refunded'].includes(String(gSnap.data()?.status || ''))) {
        tx.update(globalOrdRef, orderPatch);
      }

      tx.set(txLockRef, {
        tx_number: payoutTxId,
        uid,
        type: 'daily_payout',
        amount: payoutAmt,
        balance_after: newWallet,
        status: 'completed',
        reference_id: orderNum,
        description_bn: `পণ্য সংগ্রহ #${orderNum} — দিন ${claimedDay}/${Number(ord.total_days || 1)} অর্থ গ্রহণ`,
        created_at: nowIso,
        createdAt: serverTimestamp(),
      });
    });
  } catch (err: any) {
    console.warn(`Firestore customer order claim mirror skipped (${orderNum}):`, err?.message || err);
  }
}

export async function syncCustomerWithdrawToFirestore(
  uid: string,
  withdrawal: WithdrawRequest
): Promise<void> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return;
  const reqNum = String(withdrawal?.request_number || '').trim();
  const cleanPhone = normalizeBdPhoneClient(withdrawal?.account_number || '');
  const numAmt = Number(withdrawal?.amount || 0);
  if (!reqNum || !VALID_ID_RE.test(reqNum) || !cleanPhone || numAmt < 200) return;

  try {
    await runTransaction(db, async (tx) => {
      const wRef = doc(db, 'withdraw_requests', reqNum);
      const memRef = doc(db, 'members', uid);
      const txRef = doc(db, 'transactions', `TXW_${reqNum}`);
      const [wSnap, mSnap] = await Promise.all([tx.get(wRef), tx.get(memRef)]);
      if (wSnap.exists() || !mSnap.exists()) return;

      const curBal = Math.max(0, Number(mSnap.data()?.wallet_balance || 0));
      const nextBal = Math.max(0, Math.round((curBal - numAmt) * 100) / 100);
      const method = withdrawal.method === 'nagad' ? 'nagad' : 'bkash';
      const nowIso = String(withdrawal.created_at || new Date().toISOString()).slice(0, 64);

      tx.update(memRef, {
        wallet_balance: nextBal,
        last_withdraw_req_num: reqNum,
        updatedAt: serverTimestamp(),
      });
      tx.set(wRef, {
        request_number: reqNum,
        uid,
        amount: numAmt,
        fee_amount: Number(withdrawal.fee_amount || 0),
        net_amount: Number(withdrawal.net_amount || numAmt),
        method,
        account_number: cleanPhone,
        account_holder: String(withdrawal.account_holder || 'সদস্য').slice(0, 120),
        status: 'pending',
        created_at: nowIso,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(txRef, {
        tx_number: `TXW_${reqNum}`,
        uid,
        type: 'withdraw',
        amount: -numAmt,
        balance_after: nextBal,
        status: 'pending',
        reference_id: reqNum,
        description_bn: `প্রত্যাহার অনুরোধ (${method.toUpperCase()} - ${cleanPhone})`,
        created_at: nowIso,
        createdAt: serverTimestamp(),
      });
    });
  } catch (err: any) {
    console.warn(`Firestore customer withdraw mirror skipped (${reqNum}):`, err?.message || err);
  }
}

export async function syncCustomerBonusCreditToFirestore(
  uid: string,
  opts: {
    lockTxId: string;
    type: 'referral_bonus' | 'target_bonus' | 'product_bonus';
    amount: number;
    referenceId: string;
    descriptionBn: string;
    weeklyClaim?: { weekKey: string; tierCount: number };
    targetClaimCycle?: number;
  }
): Promise<void> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return;
  const lockId = String(opts.lockTxId || '').replace(/[^a-zA-Z0-9_\-]/g, '').slice(0, 80);
  const amount = Math.max(0, Number(opts.amount || 0));
  if (!lockId || amount <= 0) return;

  try {
    await runTransaction(db, async (tx) => {
      const txRef = doc(db, 'transactions', lockId);
      const memRef = doc(db, 'members', uid);
      const wscRef = opts.weeklyClaim
        ? doc(db, 'weekly_salary_claims', `wsc_${uid}_${opts.weeklyClaim.weekKey}_${opts.weeklyClaim.tierCount}`)
        : null;
      const trgRef =
        opts.targetClaimCycle && opts.targetClaimCycle >= 1
          ? doc(db, 'members', uid, 'target_claims', String(Math.floor(opts.targetClaimCycle) - 1))
          : null;

      const [txSnap, mSnap, wscSnap, trgSnap] = await Promise.all([
        tx.get(txRef),
        tx.get(memRef),
        wscRef ? tx.get(wscRef) : Promise.resolve(null),
        trgRef ? tx.get(trgRef) : Promise.resolve(null),
      ]);
      if (txSnap.exists() || !mSnap.exists()) return;
      if (wscSnap?.exists() || trgSnap?.exists()) return;

      const curBal = Math.max(0, Number(mSnap.data()?.wallet_balance || 0));
      const nextBal = Math.round((curBal + amount) * 100) / 100;
      const nowIso = new Date().toISOString();

      tx.update(memRef, {
        wallet_balance: nextBal,
        updatedAt: serverTimestamp(),
      });
      if (wscRef && opts.weeklyClaim) {
        tx.set(wscRef, {
          uid,
          tierCount: Number(opts.weeklyClaim.tierCount),
          reward: amount,
          weekKey: String(opts.weeklyClaim.weekKey),
          createdAt: serverTimestamp(),
        });
      }
      if (trgRef && opts.targetClaimCycle && opts.targetClaimCycle >= 1) {
        tx.set(trgRef, {
          cycleIndex: Number(opts.targetClaimCycle),
          reward: amount,
          createdAt: serverTimestamp(),
        });
      }
      tx.set(txRef, {
        tx_number: lockId,
        uid,
        type: opts.type,
        amount,
        balance_after: nextBal,
        status: 'completed',
        reference_id: String(opts.referenceId || lockId).slice(0, 64),
        description_bn: String(opts.descriptionBn || 'বোনাস যুক্ত হয়েছে').slice(0, 200),
        created_at: nowIso,
        createdAt: serverTimestamp(),
      });
    });
  } catch (err: any) {
    console.warn(`Firestore bonus credit mirror skipped (${lockId}):`, err?.message || err);
  }
}

