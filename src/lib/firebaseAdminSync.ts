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
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, authPersistenceReady, db, handleFirestoreError, OperationType, withAuthPersistenceRetry } from '../firebase.ts';
import type { ConfigSnapshot, MerchantEntry, Product, UserProfile } from '../types.ts';
import { normalizeBdPhoneClient } from './firebaseMemberSync.ts';
import { normalizeProductActiveFlag } from './firebaseCatalogSync.ts';
import { resolveProductGroupName } from './productGroups.ts';
import { normalizeTelegramUrl } from './agentHandoffShared.ts';

export interface FirestoreSyncResult {
  ok: boolean;
  error?: string;
}

export interface BackfillTeamTargetResult {
  ok: boolean;
  error?: string;
  scannedTopups: number;
  written: number;
  skipped: number;
  noUpline?: number;
  failed?: number;
  totalMembers?: number;
  totalTopupDocs?: number;
  topupStatuses?: string;
  totalTopupTxDocs?: number;
  txStatuses?: string;
  readErrors?: string;
}

export function toAdminAuthEmail(phone: string): string {
  const norm = normalizeBdPhoneClient(phone) || String(phone || '').replace(/\D/g, '');
  return `admin.${norm}@auth.fruvella.app`;
}

const _verifiedAdminUids = new Set<string>();

export function isFirebaseAdminSessionEmail(email?: string | null): boolean {
  if (!email) return false;
  const e = email.trim().toLowerCase();
  if (e.startsWith('member.') && e.endsWith('@auth.fruvella.app')) return false;
  if (/^admin\.01\d{9}@auth\.fruvella\.app$/.test(e)) return true;
  const cur = auth.currentUser;
  if (
    cur?.uid &&
    cur.email?.trim().toLowerCase() === e &&
    _verifiedAdminUids.has(cur.uid)
  ) {
    return true;
  }
  return false;
}

/**
 * Mirrors firestore.rules isAdmin(): strictly checks membership in /admins/{uid}.
 */
export async function verifyRegisteredAdminInFirestore(
  user?: { uid: string; email?: string | null; emailVerified?: boolean } | null
): Promise<boolean> {
  const target = user ?? auth.currentUser;
  if (!target?.uid) return false;
  try {
    const admSnap = await getDoc(doc(db, 'admins', target.uid)).catch(() => null);
    const isReg = Boolean(admSnap?.exists());
    if (isReg) {
      _verifiedAdminUids.add(target.uid);
    } else {
      _verifiedAdminUids.delete(target.uid);
    }
    return isReg;
  } catch {
    return false;
  }
}

export interface AdminRegistrationStatus {
  checked: boolean;
  hasUser: boolean;
  authMode: 'phone' | 'email' | 'other';
  maskedPhone: string;
  uidShort: string;
  fullUid?: string;
  email?: string;
  inAdminsCollection: boolean;
  primaryExists: boolean;
  primaryUid?: string;
  primaryPhone?: string;
  matchesPrimaryUid: boolean;
  lockExists: boolean;
  locked: boolean;
  isVerifiedOwnerEmail: boolean;
  isRegisteredForNewRules: boolean;
  canSelfRegisterCase: 'none' | 'add_admin_doc_same_uid' | 'bootstrap_unlocked' | 'blocked_other_admin';
  checkError?: string;
  lastFailedPath?: string;
  lastFailedError?: string;
  lastSuccessPath?: string;
}

export interface AdminDiagnosticDetails {
  lastFailedPath?: string;
  lastFailedError?: string;
  lastFailedTime?: string;
  lastSuccessPath?: string;
  lastSuccessTime?: string;
}

const diagnosticDetails: AdminDiagnosticDetails = {};

export function recordAdminDiagnosticError(path: string, err: any) {
  diagnosticDetails.lastFailedPath = path;
  diagnosticDetails.lastFailedError = String(err?.message || err?.code || err || 'Unknown error');
  diagnosticDetails.lastFailedTime = new Date().toLocaleTimeString('bn-BD');
}

export function recordAdminDiagnosticSuccess(path: string) {
  diagnosticDetails.lastSuccessPath = path;
  diagnosticDetails.lastSuccessTime = new Date().toLocaleTimeString('bn-BD');
  if (diagnosticDetails.lastFailedPath === path) {
    diagnosticDetails.lastFailedPath = undefined;
    diagnosticDetails.lastFailedError = undefined;
  }
}

export function getAdminDiagnosticDetails(): AdminDiagnosticDetails {
  return { ...diagnosticDetails };
}

function maskPhoneToLast3(raw?: string | null): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 3) return '';
  return `${'*'.repeat(Math.max(4, digits.length - 3))}${digits.slice(-3)}`;
}

function extractPhoneDigitsFromAdminEmail(email?: string | null): string {
  const e = String(email || '').trim().toLowerCase();
  const m = e.match(/^admin\.(\d{6,15})@auth\.fruvella\.app$/);
  return m ? m[1] : '';
}

function shortenUid(uid: string): string {
  if (!uid) return '';
  if (uid.length <= 12) return uid;
  return `${uid.slice(0, 6)}…${uid.slice(-4)}`;
}

/**
 * Checks whether the currently signed-in admin user passes the new firestore.rules isAdmin()
 * predicate (verified owner email OR /admins/{uid} OR /admin_registry/primary_v2.uid == uid).
 * Never exposes the full phone number to untrusted surfaces.
 */
export async function checkCurrentAdminRegistrationStatus(): Promise<AdminRegistrationStatus> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user?.uid) {
    return {
      checked: true,
      hasUser: false,
      authMode: 'other',
      maskedPhone: '',
      uidShort: '',
      fullUid: '',
      email: '',
      inAdminsCollection: false,
      primaryExists: false,
      matchesPrimaryUid: false,
      lockExists: false,
      locked: false,
      isVerifiedOwnerEmail: false,
      isRegisteredForNewRules: false,
      canSelfRegisterCase: 'none',
      ...diagnosticDetails,
    };
  }

  const emailLower = String(user.email || '').trim().toLowerCase();
  const isVerifiedOwnerEmail = user.emailVerified === true;
  const emailPhoneDigits = extractPhoneDigitsFromAdminEmail(user.email);
  const authMode: 'phone' | 'email' | 'other' = emailPhoneDigits
    ? 'phone'
    : emailLower.includes('@')
    ? 'email'
    : 'other';

  let inAdminsCollection = false;
  let primaryExists = false;
  let matchesPrimaryUid = false;
  let primaryPhoneDigits = '';
  let primaryUid = '';
  let lockExists = false;
  let locked = false;
  let checkError: string | undefined;

  try {
    const [admRes, primaryRes, lockRes] = await Promise.allSettled([
      getDoc(doc(db, 'admins', user.uid)),
      getDoc(doc(db, 'admin_registry', 'primary_v2')),
      getDoc(doc(db, 'admin_registry', 'lock_v2')),
    ]);

    if (admRes.status === 'fulfilled') {
      inAdminsCollection = admRes.value.exists();
    } else if ((admRes.reason as any)?.code !== 'permission-denied') {
      checkError = (admRes.reason as any)?.message || 'যাচাই করতে সমস্যা হয়েছে।';
    }

    if (primaryRes.status === 'fulfilled' && primaryRes.value.exists()) {
      primaryExists = true;
      const pData = primaryRes.value.data() as Record<string, any>;
      primaryUid = String(pData?.uid || '');
      matchesPrimaryUid = primaryUid === user.uid;
      primaryPhoneDigits = String(pData?.phone || '');
    } else if (primaryRes.status === 'rejected' && (primaryRes.reason as any)?.code !== 'permission-denied') {
      checkError = checkError || (primaryRes.reason as any)?.message || 'যাচাই করতে সমস্যা হয়েছে।';
    }

    if (lockRes.status === 'fulfilled' && lockRes.value.exists()) {
      lockExists = true;
      locked = Boolean(lockRes.value.data()?.locked);
    }
  } catch (err: any) {
    checkError = err?.message || 'যাচাই করতে সমস্যা হয়েছে।';
  }

  const isRegisteredForNewRules = inAdminsCollection;
  let canSelfRegisterCase: AdminRegistrationStatus['canSelfRegisterCase'] = 'none';

  if (!isRegisteredForNewRules) {
    if (primaryExists && !matchesPrimaryUid) {
      canSelfRegisterCase = 'blocked_other_admin';
    } else if (!primaryExists && locked) {
      canSelfRegisterCase = 'blocked_other_admin';
    } else if (!primaryExists && !lockExists) {
      canSelfRegisterCase = 'bootstrap_unlocked';
    } else if (matchesPrimaryUid) {
      canSelfRegisterCase = 'add_admin_doc_same_uid';
    }
  } else if (!matchesPrimaryUid) {
    canSelfRegisterCase = 'none';
  }

  const maskedPhone = maskPhoneToLast3(primaryPhoneDigits || emailPhoneDigits);

  return {
    checked: true,
    hasUser: true,
    authMode,
    maskedPhone,
    uidShort: shortenUid(user.uid),
    fullUid: user.uid,
    email: user.email || '',
    inAdminsCollection,
    primaryExists,
    primaryUid,
    primaryPhone: primaryPhoneDigits,
    matchesPrimaryUid,
    lockExists,
    locked,
    isVerifiedOwnerEmail,
    isRegisteredForNewRules,
    canSelfRegisterCase,
    checkError,
    lastFailedPath: diagnosticDetails.lastFailedPath,
    lastFailedError: diagnosticDetails.lastFailedError,
    lastSuccessPath: diagnosticDetails.lastSuccessPath,
  };
}

/**
 * Safely registers the currently signed-in legitimate admin account BEFORE new rules go live.
 * - Strictly refuses if primary_v2/lock_v2 already belongs to a DIFFERENT UID (no other number can become admin).
 * - If primary_v2 already matches this UID and only /admins/{uid} is missing, writes /admins/{uid} only.
 * - If neither lock_v2 nor primary_v2 exists yet, requires re-authentication with the account's phone + password,
 *   then atomically writes /admins/{uid}, /admin_registry/primary_v2, and /admin_registry/lock_v2 (locked: true).
 */
export async function safelyRegisterCurrentAdminBeforeRollout(params?: {
  phone?: string;
  password?: string;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user?.uid || !user.email) {
    return { ok: false, error: 'আগে Firebase অ্যাডমিন সেশনসহ লগইন করুন।' };
  }
  if (!isFirebaseAdminSessionEmail(user.email)) {
    return { ok: false, error: 'এই অ্যাকাউন্টটি অনুমোদিত অ্যাডমিন অ্যাকাউন্ট নয়।' };
  }

  const status = await checkCurrentAdminRegistrationStatus();
  if (status.canSelfRegisterCase === 'blocked_other_admin') {
    return {
      ok: false,
      error:
        'অন্য একটি অ্যাকাউন্ট ইতিমধ্যে প্রধান অ্যাডমিন হিসেবে লক করা আছে। নিরাপত্তার কারণে এই অ্যাকাউন্টটি অ্যাডমিন হতে পারবে না।',
    };
  }

  try {
    if (status.canSelfRegisterCase === 'add_admin_doc_same_uid') {
      await setDoc(doc(db, 'admins', user.uid), {
        uid: user.uid,
        email: user.email,
        createdAt: serverTimestamp(),
      });
      return { ok: true };
    }

    if (status.canSelfRegisterCase === 'bootstrap_unlocked') {
      const emailDigits = extractPhoneDigitsFromAdminEmail(user.email);
      const cleanPhone = normalizeBdPhoneClient(params?.phone || emailDigits || '');
      const password = String(params?.password || '');
      if (!cleanPhone) {
        return { ok: false, error: 'সঠিক ১১ সংখ্যার অ্যাডমিন মোবাইল নম্বর দিন।' };
      }
      if (emailDigits && cleanPhone !== emailDigits) {
        return {
          ok: false,
          error: 'দেওয়া মোবাইল নম্বরটি বর্তমানে লগইন করা অ্যাডমিন অ্যাকাউন্টের সাথে মিলছে না।',
        };
      }
      if (!password) {
        return { ok: false, error: 'নিশ্চিতকরণের জন্য বর্তমান অ্যাডমিন পাসওয়ার্ড দিন।' };
      }
      const cred = EmailAuthProvider.credential(user.email, password);
      await reauthenticateWithCredential(user, cred);
      await lockPrimaryAdminInFirestore(user.uid, cleanPhone, user.email);
      return { ok: true };
    }

    return { ok: true };
  } catch (err: any) {
    const code = String(err?.code || '');
    if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
      return { ok: false, error: 'পাসওয়ার্ড সঠিক নয়। আবার চেষ্টা করুন।' };
    }
    if (code === 'permission-denied' || String(err?.message || '').includes('insufficient permissions')) {
      return {
        ok: false,
        error:
          'বর্তমান Firestore Rules এই অ্যাকাউন্টকে নিবন্ধন করার অনুমতি দেয়নি। Firebase Console থেকে /admins/{uid} ডকুমেন্ট তৈরি করুন।',
      };
    }
    return { ok: false, error: err?.message || 'অ্যাডমিন নিবন্ধন সম্পন্ন হয়নি।' };
  }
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
    const cred = await withAuthPersistenceRetry(() => createUserWithEmailAndPassword(auth, email, password));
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
      const cred = await withAuthPersistenceRetry(() => signInWithEmailAndPassword(auth, email, password));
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
): Promise<{ uid: string; idToken: string; needsEnroll: boolean }> {
  await authPersistenceReady;
  const cleanPhone = normalizeBdPhoneClient(phone) || phone.trim();
  const email = toAdminAuthEmail(cleanPhone);
  const cred = await withAuthPersistenceRetry(() => signInWithEmailAndPassword(auth, email, password));
  const idToken = await cred.user.getIdToken();
  if (!idToken || !cred.user.uid) {
    throw new Error('Firebase অ্যাডমিন সাইন-ইন টোকেন পাওয়া যায়নি।');
  }
  return { uid: cred.user.uid, idToken, needsEnroll: false };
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
    const [existingLock, existingPrimary] = await Promise.all([
      getDoc(lockRef),
      getDoc(primaryRef),
    ]);

    if (existingLock.exists() && existingLock.data()?.locked === true) {
      if (existingPrimary.exists()) {
        const pData = existingPrimary.data();
        const matchesExisting =
          pData.uid === uid ||
          (Boolean(cleanPhone) && pData.phone === cleanPhone);

        if (!matchesExisting) {
          throw new Error('অন্য একটি অ্যাকাউন্ট ইতিমধ্যে প্রধান অ্যাডমিন হিসেবে নিবন্ধিত রয়েছে।');
        }

        const batch = writeBatch(db);
        batch.set(adminRef, {
          uid,
          email,
          createdAt: serverTimestamp(),
        }, { merge: true });

        if (pData.uid !== uid || pData.phone !== cleanPhone) {
          batch.set(primaryRef, {
            uid,
            phone: cleanPhone,
            email,
            role: 'admin',
            updatedAt: serverTimestamp(),
          }, { merge: true });
        }
        await batch.commit();
        _verifiedAdminUids.add(uid);
        recordAdminDiagnosticSuccess('admins/' + uid);
        return;
      }
    }

    if (existingPrimary.exists()) {
      const pData = existingPrimary.data();
      const matchesExisting =
        pData.uid === uid ||
        (Boolean(cleanPhone) && pData.phone === cleanPhone);

      if (!matchesExisting) {
        throw new Error('অন্য একটি অ্যাকাউন্ট ইতিমধ্যে প্রধান অ্যাডমিন হিসেবে নিবন্ধিত রয়েছে।');
      }
    }

    const batch = writeBatch(db);
    batch.set(adminRef, {
      uid,
      email,
      createdAt: serverTimestamp(),
    }, { merge: true });
    batch.set(primaryRef, {
      uid,
      phone: cleanPhone,
      email,
      role: 'admin',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    }, { merge: true });
    batch.set(lockRef, {
      locked: true,
      lockedAt: serverTimestamp(),
    }, { merge: true });
    await batch.commit();
    recordAdminDiagnosticSuccess('admin_registry/primary_v2');
  } catch (err: any) {
    recordAdminDiagnosticError('admin_registry/primary_v2', err);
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
        account_type: (
          e?.account_type === 'agent' || e?.account_type === 'payment'
            ? e.account_type
            : 'personal'
        ) as 'personal' | 'agent' | 'payment',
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

export async function syncPaymentChannelsToFirestore(settings: Record<string, string>): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return { ok: false, error: 'Firebase অ্যাডমিন সেশন প্রয়োজন।' };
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
  if (lastSyncedChannelsFingerprint === fingerprint) return { ok: true };

  try {
    await setDoc(doc(db, 'public_config', 'payment_channels'), payload);
    lastSyncedChannelsFingerprint = fingerprint;
    return { ok: true };
  } catch (err: any) {
    console.warn('Firestore payment_channels sync skipped:', err?.message || err);
    return { ok: false, error: err?.message || 'payment_channels sync failed' };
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
    category: resolveProductGroupName(product.category) || 'সব প্রিমিয়াম ফল',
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
    is_active: normalizeProductActiveFlag(product.is_active) === 1,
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

export async function syncProductToFirestore(product: Product): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return { ok: false, error: 'Firebase অ্যাডমিন সেশন প্রয়োজন।' };
  }
  const payload = sanitizeProductDocPayload(product, user.uid);
  if (!payload) return { ok: false, error: 'পণ্য তথ্য সঠিক নয়।' };
  try {
    await setDoc(doc(db, 'products', payload.slug), payload);
    return { ok: true };
  } catch (err: any) {
    console.warn(`Firestore product sync skipped (${payload.slug}):`, err?.message || err);
    return { ok: false, error: err?.message || 'পণ্য সিঙ্ক ব্যর্থ হয়েছে।' };
  }
}

export async function deleteProductFromFirestore(slug: string): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return { ok: false, error: 'Firebase অ্যাডমিন সেশন প্রয়োজন।' };
  }
  const cleanSlug = String(slug || '').trim();
  if (!VALID_PRODUCT_SLUG_RE.test(cleanSlug)) return { ok: false, error: 'অবৈধ পণ্য স্লাগ।' };
  try {
    await deleteDoc(doc(db, 'products', cleanSlug));
    return { ok: true };
  } catch (err: any) {
    console.warn(`Firestore product delete skipped (${cleanSlug}):`, err?.message || err);
    return { ok: false, error: err?.message || 'পণ্য ডিলিট ব্যর্থ হয়েছে।' };
  }
}

let lastSyncedProductsFingerprint = '';

export async function syncAllProductsToFirestore(
  products: Product[],
  force = false
): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email) || !Array.isArray(products) || products.length === 0) {
    return { ok: false, error: 'কোনো পণ্য নেই বা অ্যাডমিন সেশন নেই।' };
  }

  const activeSorted = [...products]
    .filter((p) => normalizeProductActiveFlag(p.is_active))
    .sort(
      (a, b) =>
        Number(a.price) - Number(b.price) ||
        Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999) ||
        Number(a.id ?? 0) - Number(b.id ?? 0)
    )
    .map((p, idx) => ({ ...p, sort_order: idx + 1 }));

  const inactiveSorted = [...products]
    .filter((p) => !normalizeProductActiveFlag(p.is_active))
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
    return { ok: false, error: err?.message || 'পণ্য ব্যাচ সিঙ্ক ব্যর্থ হয়েছে।' };
  }
}

let lastSyncedAppSettingsFingerprint = '';

export async function syncAppSettingsToFirestore(settings: Record<string, string>): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email) || !settings) {
    return { ok: false, error: 'অ্যাডমিন সেশন বা সেটিংস পাওয়া যায়নি।' };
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

  const parseBool = (val: unknown, fallback: boolean): boolean => {
    if (typeof val === 'boolean') return val;
    if (typeof val === 'number') return val !== 0;
    if (typeof val === 'string') {
      const clean = val.trim().toLowerCase();
      if (clean === 'false' || clean === '0' || clean === 'off' || clean === 'no') return false;
      if (clean === 'true' || clean === '1' || clean === 'on' || clean === 'yes') return true;
    }
    return fallback;
  };

  const apkDownloadEnabled = parseBool(settings.apk_download_enabled, true);
  const rawDisableReason = String(settings.apk_disable_reason || '').trim().slice(0, 1000);
  const apkDisableReason = apkDownloadEnabled
    ? rawDisableReason
    : rawDisableReason || 'সাময়িকভাবে অ্যাপ ডাউনলোড বন্ধ রাখা হয়েছে।';
  const rawDisableLogo = String(settings.apk_disable_logo || '').trim();
  const cleanConfigVersion = String(settings.config_version || '').trim().slice(0, 48) || String(Date.now());

  const sanitizeHttpLink = (raw: unknown): string => {
    const s = String(raw || '').trim().slice(0, 500);
    return /^https?:\/\/\S+$/i.test(s) ? s : '';
  };
  const customLogo = String(settings.custom_logo_url || '').trim();
  const payload: Record<string, any> = {
    app_announcement: String(settings.app_announcement || '').slice(0, 500),
    site_base_url: String(settings.site_base_url || 'https://fruvella.xyz').slice(0, 200),
    app_download_link: sanitizeHttpLink(settings.app_download_link),
    telegram_enabled: parseBool(settings.telegram_enabled, false),
    telegram_group_link: normalizeTelegramUrl(settings.telegram_group_link),
    login_bonus_enabled: parseBool(settings.login_bonus_enabled, false),
    login_bonus_amount: toNum(settings.login_bonus_amount, 0, 0, 1000000),
    referral_bonus_enabled: parseBool(settings.referral_bonus_enabled, true),
    referral_bonus_amount: toNum(settings.referral_bonus_amount, 120, 0, 1000000),
    product_bonus_amount: toNum(settings.product_bonus_amount, 80, 0, 1000000),
    referral_tier_b_percent: toNum(settings.referral_tier_b_percent, 9, 0, 100),
    referral_tier_c_percent: toNum(settings.referral_tier_c_percent, 6, 0, 100),
    referral_tier_d_percent: toNum(settings.referral_tier_d_percent, 3, 0, 100),
    referral_min_product_price: toNum(settings.referral_min_product_price, 0, 0, 10000000),
    referral_require_referrer_product: parseBool(settings.referral_require_referrer_product, false),
    referral_referrer_min_product_price: toNum(settings.referral_referrer_min_product_price, 0, 0, 10000000),
    referral_bonus_basis: referralBasis,
    withdraw_fee_percent: toNum(settings.withdraw_fee_percent, 9, 0, 100),
    withdraw_time_label: String(settings.withdraw_time_label || '২৪ থেকে ৪৮ ঘণ্টা').slice(0, 80),
    ...(settings.min_withdraw !== undefined && String(settings.min_withdraw).trim() !== '' && Number.isFinite(Number(settings.min_withdraw))
      ? { min_withdraw: Math.max(0, Math.min(1000000, Number(settings.min_withdraw))) }
      : {}),
    ...(settings.max_withdraw !== undefined && String(settings.max_withdraw).trim() !== '' && Number.isFinite(Number(settings.max_withdraw)) && Number(settings.max_withdraw) >= 1
      ? { max_withdraw: Math.min(100000000, Number(settings.max_withdraw)) }
      : {}),
    ...(settings.min_topup !== undefined && String(settings.min_topup).trim() !== '' && Number.isFinite(Number(settings.min_topup))
      ? { min_topup: Math.max(0, Math.min(1000000, Number(settings.min_topup))) }
      : {}),
    topup_enabled: parseBool(settings.topup_enabled, true),
    withdraw_enabled: parseBool(settings.withdraw_enabled, true),
    orders_enabled: parseBool(settings.orders_enabled, true),
    registration_enabled: parseBool(settings.registration_enabled, true),
    weekly_salary_enabled: false,
    live_support_enabled: parseBool(settings.live_support_enabled, true),
    ai_enabled: parseBool(settings.ai_enabled, true),
    ai_referral_code_share_enabled: parseBool(settings.ai_referral_code_share_enabled, true),
    agent_referral_code_share_enabled: parseBool(settings.agent_referral_code_share_enabled, true),
    otp_require_admin_approval: parseBool(settings.otp_require_admin_approval, false),
    password_reset_require_admin: parseBool(settings.password_reset_require_admin, true),
    support_agent_wait_seconds: toNum(settings.support_agent_wait_seconds, 30, 5, 600),
    first_window_hours: toNum(settings.first_window_hours, 24, 1, 720),
    second_window_hours: toNum(settings.second_window_hours, 24, 1, 720),
    missed_window_policy: String(settings.missed_window_policy || '').slice(0, 600),
    ai_custom_instructions: String(settings.ai_custom_instructions || '').slice(0, 600),
    support_quick_topics: quickTopics,
    product_group_names: String(settings.product_group_names || '[]').slice(0, 4000),
    apk_version: String(settings.apk_version || '1.7').trim().slice(0, 32) || '1.7',
    apk_version_code:
      /^\d+$/.test(String(settings.apk_version_code || '').trim()) &&
      Number(settings.apk_version_code) >= 1 &&
      Number(settings.apk_version_code) <= 1000000
        ? Math.floor(Number(settings.apk_version_code))
        : 8,
    apk_download_enabled: apkDownloadEnabled,
    apk_disable_reason: apkDisableReason,
    apk_disable_logo: rawDisableLogo.length <= 700000 ? rawDisableLogo : '',
    config_version: cleanConfigVersion,
    updatedByUid: user.uid,
    updatedAt: serverTimestamp(),
  };

  if (settings.target_days !== undefined && String(settings.target_days).trim() !== '') {
    const td = Number(settings.target_days);
    if (Number.isFinite(td) && td >= 1 && td <= 3650) payload.target_days = Math.round(td);
  }
  if (settings.target_recharge_amount !== undefined && String(settings.target_recharge_amount).trim() !== '') {
    const tr = Number(settings.target_recharge_amount);
    if (Number.isFinite(tr) && tr >= 0 && tr <= 100000000) payload.target_recharge_amount = tr;
  }
  if (settings.target_bonus_amount !== undefined && String(settings.target_bonus_amount).trim() !== '') {
    const tb = Number(settings.target_bonus_amount);
    if (Number.isFinite(tb) && tb >= 0 && tb <= 10000000) payload.target_bonus_amount = tb;
  }
  for (const tierKey of ['referral_tier_b_amount', 'referral_tier_c_amount', 'referral_tier_d_amount'] as const) {
    const rawTier = String(settings[tierKey] ?? '').trim();
    if (rawTier !== '') {
      const n = Number(rawTier);
      if (Number.isFinite(n) && n >= 0 && n <= 1000000) {
        payload[tierKey] = String(Math.round(n * 100) / 100);
      }
    }
  }

  if (settings.admin_referral_code && String(settings.admin_referral_code).trim()) {
    payload.admin_referral_code = String(settings.admin_referral_code).trim().slice(0, 64);
  }
  if (customLogo.length <= 700000) {
    payload.custom_logo_url = customLogo;
  }

  const fp = JSON.stringify({ ...payload, updatedAt: undefined });
  if (lastSyncedAppSettingsFingerprint === fp) return { ok: true };

  try {
    await setDoc(doc(db, 'public_config', 'app_settings'), payload);
    lastSyncedAppSettingsFingerprint = fp;
    recordAdminDiagnosticSuccess('public_config/app_settings');
    return { ok: true };
  } catch (err: any) {
    recordAdminDiagnosticError('public_config/app_settings', err);
    console.warn('Firestore app_settings sync failed:', {
      code: err?.code,
      message: err?.message || err,
      uid: user.uid,
      email: user.email,
      apk_download_enabled: payload.apk_download_enabled,
      apk_disable_reason_len: payload.apk_disable_reason?.length ?? 0,
      config_version: payload.config_version,
    });
    return { ok: false, error: err?.message || 'app_settings সিঙ্ক ব্যর্থ হয়েছে।' };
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
  allowZeroOverride?: boolean;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  const uid = String(member?.firebase_uid || '').trim();
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email) || !uid) {
    return { ok: false, error: 'Firebase অ্যাডমিন সেশন বা সদস্য UID অনুপস্থিত।' };
  }
  try {
    const ref = doc(db, 'members', uid);
    const snap = await getDoc(ref);
    if (!snap.exists()) return { ok: false, error: 'সদস্য পাওয়া যায়নি।' };
    const existing = snap.data() as Record<string, any>;
    const updates: Record<string, any> = {
      status: member.status === 'suspended' ? 'suspended' : 'active',
      updatedAt: serverTimestamp(),
    };
    const numericKeys: Array<
      | 'wallet_balance'
      | 'topup_wallet_balance'
      | 'pending_amount'
      | 'received_amount'
      | 'referral_bonus_total'
      | 'product_bonus_total'
    > = [
      'wallet_balance',
      'topup_wallet_balance',
      'pending_amount',
      'received_amount',
      'referral_bonus_total',
      'product_bonus_total',
    ];
    for (const key of numericKeys) {
      const rawVal = member[key];
      if (rawVal === undefined || rawVal === null) continue;
      const nextVal = Number(rawVal);
      if (!Number.isFinite(nextVal)) continue;
      const clamped = Math.max(0, nextVal);
      const curVal = Number(existing[key] || 0);
      // Guard: never overwrite an existing positive balance with 0 unless explicitly authorized
      if (clamped === 0 && curVal > 0 && !member.allowZeroOverride) {
        continue;
      }
      updates[key] = clamped;
    }
    if (member.name && String(member.name).trim().length >= 2) {
      updates.name = String(member.name).trim().slice(0, 120);
    }
    if (member.suspension_reason && String(member.suspension_reason).trim()) {
      updates.suspension_reason = String(member.suspension_reason).trim().slice(0, 300);
    }
    await updateDoc(ref, updates);
    return { ok: true };
  } catch (err: any) {
    console.warn(`Firestore admin member mirror skipped (members/${uid}):`, err?.message || err);
    return { ok: false, error: err?.message || 'সদস্য সিঙ্ক ব্যর্থ হয়েছে।' };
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

// ---------------------------------------------------------
// Member Cache & Management
// ---------------------------------------------------------

let cachedMembers: UserProfile[] | null = null;
let cachedMembersTime = 0;

export function invalidateAdminMembersCache(): void {
  cachedMembers = null;
  cachedMembersTime = 0;
}

export async function fetchAllMembersFromFirestoreByAdmin(forceRefresh = false): Promise<UserProfile[]> {
  await authPersistenceReady;
  const now = Date.now();
  if (!forceRefresh && cachedMembers && now - cachedMembersTime < 30000) {
    return cachedMembers;
  }
  const snap = await getDocs(query(collection(db, 'members'), limit(1500)));
  const list: UserProfile[] = [];
  let idx = 1;
  for (const d of snap.docs) {
    const data = d.data();
    list.push({
      id: idx++,
      firebase_uid: d.id,
      member_code: String(data.member_code || d.id.slice(0, 8).toUpperCase()),
      name: String(data.name || 'Member'),
      phone: String(data.phone || ''),
      role: (data.role as any) || 'member',
      status: data.status === 'suspended' ? 'suspended' : 'active',
      suspension_reason: data.suspension_reason || null,
      must_change_password: Number(data.must_change_password || 0),
      referral_code: String(data.referral_code || ''),
      referred_by_admin: data.referred_by_admin ? 1 : 0,
      referred_by_code: data.referred_by_code || null,
      wallet_balance: Number(data.wallet_balance || 0),
      topup_wallet_balance: Number(data.topup_wallet_balance || 0),
      pending_amount: Number(data.pending_amount || 0),
      received_amount: Number(data.received_amount || 0),
      referral_bonus_total: Number(data.referral_bonus_total || 0),
      product_bonus_total: Number(data.product_bonus_total || 0),
      referral_bonus_awarded: data.referral_bonus_awarded ? 1 : 0,
      is_migrated: data.is_migrated ? 1 : 0,
      legacy_member_id: data.legacy_member_id || null,
      migration_verified: data.migration_verified ? 1 : 0,
      login_bonus_awarded: data.login_bonus_awarded ? 1 : 0,
      created_at: data.createdAt?.toMillis
        ? new Date(data.createdAt.toMillis()).toISOString()
        : data.created_at || new Date().toISOString(),
    });
  }
  cachedMembers = list;
  cachedMembersTime = now;
  return list;
}

export async function fetchAllTopupsFromFirestoreByAdmin(): Promise<any[]> {
  await authPersistenceReady;
  try {
    const snap = await getDocs(query(collection(db, 'topup_requests'), limit(1000)));
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        request_number: String(data.request_number || d.id),
        uid: String(data.uid || ''),
        amount: Number(data.amount || 0),
        method: String(data.method || data.channel || 'bkash'),
        trx_id: String(data.trx_id || ''),
        screenshot_url: String(data.screenshot_url || ''),
        status: String(data.status || 'pending'),
        created_at: data.createdAt?.toMillis
          ? new Date(data.createdAt.toMillis()).toISOString()
          : data.created_at || new Date().toISOString(),
      };
    });
  } catch {
    return [];
  }
}

export async function deleteMemberFromFirestoreByAdmin(params: {
  phone?: string | null;
  firebaseUid?: string | null;
  referralCode?: string | null;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return { ok: false, error: 'অ্যাডমিন অনুমোদন প্রয়োজন।' };
  }
  const cleanPhone = params.phone ? normalizeBdPhoneClient(params.phone) || params.phone.trim() : '';
  const uid = params.firebaseUid?.trim();
  const refCode = params.referralCode?.trim();

  try {
    const batch = writeBatch(db);
    const deletedAtIso = new Date().toISOString();
    if (uid) {
      batch.delete(doc(db, 'members', uid));
      batch.set(doc(db, 'deleted_members', `del_uid_${uid}`), {
        uid,
        deleted_at: deletedAtIso,
        deleted_by: user.uid,
        createdAt: serverTimestamp(),
      });
    }
    if (cleanPhone) {
      batch.delete(doc(db, 'phone_index', cleanPhone));
      batch.delete(doc(db, 'legacy_accounts', cleanPhone));
      batch.set(doc(db, 'deleted_members', `del_phone_${cleanPhone}`), {
        phone: cleanPhone,
        deleted_at: deletedAtIso,
        deleted_by: user.uid,
        createdAt: serverTimestamp(),
      });
    }
    if (refCode) {
      batch.delete(doc(db, 'member_referral_index', refCode));
    }
    await batch.commit();
    invalidateAdminMembersCache();
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'সদস্য ডিলিট ব্যর্থ হয়েছে।' };
  }
}

export async function wipeAllMembersFromFirestoreByAdmin(): Promise<{
  ok: boolean;
  deletedMembersCount?: number;
  skippedAdminsCount?: number;
  error?: string;
}> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return { ok: false, error: 'অ্যাডমিন অনুমোদন প্রয়োজন।' };
  }

  try {
    const snap = await getDocs(query(collection(db, 'members'), limit(2000)));
    let deletedCount = 0;
    let skippedAdminsCount = 0;
    const deletedAtIso = new Date().toISOString();
    const MAX_BATCH_OPS = 450;
    let batch = writeBatch(db);
    let batchOps = 0;

    for (const d of snap.docs) {
      const data = d.data();
      if (data.role === 'admin') {
        skippedAdminsCount++;
        continue;
      }

      const uid = String(d.id || '').trim();
      const rawPhone = data.phone
        ? normalizeBdPhoneClient(String(data.phone)) || String(data.phone).trim()
        : '';
      const cleanRefCode = data.referral_code ? String(data.referral_code).trim() : '';

      const ops: Array<() => void> = [];
      ops.push(() => batch.delete(d.ref));
      if (/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
        ops.push(() =>
          batch.set(doc(db, 'deleted_members', `del_uid_${uid}`), {
            uid,
            deleted_at: deletedAtIso,
            deleted_by: user.uid,
            createdAt: serverTimestamp(),
          })
        );
      }
      if (rawPhone) {
        ops.push(() => batch.delete(doc(db, 'phone_index', rawPhone)));
        ops.push(() => batch.delete(doc(db, 'legacy_accounts', rawPhone)));
        if (/^01[0-9]{9}$/.test(rawPhone)) {
          ops.push(() =>
            batch.set(doc(db, 'deleted_members', `del_phone_${rawPhone}`), {
              phone: rawPhone,
              deleted_at: deletedAtIso,
              deleted_by: user.uid,
              createdAt: serverTimestamp(),
            })
          );
        }
      }
      if (cleanRefCode) {
        ops.push(() => batch.delete(doc(db, 'member_referral_index', cleanRefCode)));
      }

      if (batchOps + ops.length > MAX_BATCH_OPS && batchOps > 0) {
        await batch.commit();
        batch = writeBatch(db);
        batchOps = 0;
      }

      for (const applyOp of ops) {
        applyOp();
        batchOps++;
      }
      deletedCount++;
    }

    if (batchOps > 0) {
      await batch.commit();
    }
    invalidateAdminMembersCache();
    return { ok: true, deletedMembersCount: deletedCount, skippedAdminsCount };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'সদস্য ডিলিট ব্যর্থ হয়েছে।' };
  }
}

// ---------------------------------------------------------
// Member Mutations (Topup, Withdraw, Credit, Status, Order)
// ---------------------------------------------------------

export async function syncTopupVerificationToFirestoreByAdmin(params: {
  member?: any;
  topup?: any;
  transaction?: any;
  notification?: any;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return { ok: false, error: 'অ্যাডমিন সেশন প্রয়োজন।' };
  }
  const { member, topup, transaction, notification } = params;
  const reqNum = String(topup?.request_number || '').trim();
  const uid = String(member?.firebase_uid || topup?.uid || '').trim();

  try {
    const decision = topup.status === 'approved' ? 'approved' : 'rejected';
    const sha256HexLocal = async (input: string): Promise<string> => {
      const buf = new TextEncoder().encode(input);
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    };
    await runTransaction(db, async (tx) => {
      const topRef = reqNum ? doc(db, 'topup_requests', reqNum) : null;
      const topSnap = topRef ? await tx.get(topRef) : null;
      if (topSnap?.exists() && topSnap.data()?.status !== 'pending') {
        throw new Error('এই টপ-আপ অনুরোধটি ইতিমধ্যে নিষ্পন্ন হয়েছে।');
      }
      const existingTop = topSnap?.exists() ? (topSnap.data() as Record<string, any>) : null;
      const trxRaw = String(existingTop?.trx_id || topup?.trx_id || '').trim().toLowerCase();
      const shotRaw = String(existingTop?.screenshot_url || topup?.screenshot_url || '').trim();
      const trxProofRef = trxRaw ? doc(db, 'used_recharge_proofs', `trx_${await sha256HexLocal(trxRaw)}`) : null;
      const imgProofRef = shotRaw ? doc(db, 'used_recharge_proofs', `img_${await sha256HexLocal(shotRaw)}`) : null;
      const [trxProofSnap, imgProofSnap] = await Promise.all([
        trxProofRef ? tx.get(trxProofRef) : Promise.resolve(null),
        imgProofRef ? tx.get(imgProofRef) : Promise.resolve(null),
      ]);

      const mRef = uid ? doc(db, 'members', uid) : null;
      const mSnap = mRef && decision === 'approved' ? await tx.get(mRef) : null;
      const curTopupBal = mSnap?.exists() ? Number(mSnap.data()?.topup_wallet_balance || 0) : 0;
      const deltaAmt = Number(topup?.amount || 0);
      if (decision === 'approved' && (!Number.isFinite(deltaAmt) || deltaAmt < 0)) {
        throw new Error('অবৈধ টপ-আপ পরিমাণ।');
      }
      const nextTopupBal = Math.round((curTopupBal + deltaAmt) * 100) / 100;

      if (topRef && topSnap?.exists()) {
        tx.update(topRef, {
          status: decision,
          verified_by: 'ADMIN',
          verified_at: new Date().toISOString(),
          updatedAt: serverTimestamp(),
        });
      }
      if (decision === 'rejected') {
        if (trxProofRef && trxProofSnap?.exists()) tx.delete(trxProofRef);
        if (imgProofRef && imgProofSnap?.exists()) tx.delete(imgProofRef);
      } else {
        if (trxProofRef && trxProofSnap?.exists()) {
          tx.update(trxProofRef, { status: 'approved', verifiedAt: serverTimestamp() });
        }
        if (imgProofRef && imgProofSnap?.exists()) {
          tx.update(imgProofRef, { status: 'approved', verifiedAt: serverTimestamp() });
        }
      }
      if (mRef && mSnap?.exists() && decision === 'approved') {
        const updates: Record<string, any> = {
          topup_wallet_balance: nextTopupBal,
          updatedAt: serverTimestamp(),
        };
        if (member?.wallet_balance !== undefined) {
          const wb = Number(member.wallet_balance);
          if (!Number.isFinite(wb) || wb < 0) {
            throw new Error('সদস্যের ওয়ালেট ব্যালেন্স ঋণাত্মক হতে পারে না।');
          }
          updates.wallet_balance = wb;
        }
        tx.update(mRef, updates);
      }
      if (transaction?.tx_number || transaction?.trx_id || transaction?.id) {
        const txId = String(transaction.tx_number || transaction.trx_id || transaction.id);
        tx.set(
          doc(db, 'transactions', txId),
          {
            tx_number: txId,
            uid,
            type: 'topup',
            amount: Number(transaction.amount || deltaAmt || 0),
            balance_after: decision === 'approved' ? nextTopupBal : curTopupBal,
            status: decision === 'approved' ? 'approved' : 'rejected',
            reference_id: reqNum || txId,
            description_bn: String(transaction.description_bn || `টপ-আপ ${decision === 'approved' ? 'অনুমোদিত' : 'বাতিল'} (${reqNum})`),
            createdAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
      if (notification?.id && uid) {
        const nTitle = String(notification.title_bn || notification.title || 'টপ-আপ আপডেট');
        const nBody = String(notification.body_bn || notification.message || '');
        tx.set(
          doc(db, 'notifications', String(notification.id)),
          {
            uid,
            title_bn: nTitle,
            body_bn: nBody,
            category: 'payment',
            createdAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
    });

    // Propagate team target recharges to uplines (B/C/D) and refresh target_eligibility
    if (topup.status === 'approved' && uid && reqNum && Number(topup.amount || 0) > 0) {
      void propagateTeamTargetRechargeByAdmin({
        buyerUid: uid,
        reqNum,
        amount: Number(topup.amount),
        verifiedAtIso: new Date().toISOString(),
      }).then((uplineUids) => {
        void syncTargetEligibilityByAdmin({ targetUids: [uid, ...uplineUids] });
      });
    }

    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'টপ-আপ আপডেট ব্যর্থ হয়েছে।' };
  }
}

export async function syncWithdrawVerificationToFirestoreByAdmin(params: {
  firebaseUid?: string | null;
  withdrawal?: any;
  notification?: any;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return { ok: false, error: 'অ্যাডমিন সেশন প্রয়োজন।' };
  }
  const { firebaseUid, withdrawal, notification } = params;
  const reqNum = String(withdrawal?.request_number || '').trim();
  const uid = String(firebaseUid || withdrawal?.uid || '').trim();

  try {
    const decision = withdrawal.status === 'approved' ? 'approved' : 'rejected';
    const nowIso = new Date().toISOString();
    await runTransaction(db, async (tx) => {
      const wdRef = reqNum ? doc(db, 'withdraw_requests', reqNum) : null;
      const wdSnap = wdRef ? await tx.get(wdRef) : null;
      if (wdSnap?.exists() && wdSnap.data()?.status !== 'pending') {
        throw new Error('এই প্রত্যাহার অনুরোধটি ইতিমধ্যে প্রক্রিয়াকরণ করা হয়েছে।');
      }
      const mRef = uid && decision === 'rejected' ? doc(db, 'members', uid) : null;
      const refundTxId = reqNum ? `TXWR_${reqNum}` : '';
      const refundTxRef = decision === 'rejected' && refundTxId ? doc(db, 'transactions', refundTxId) : null;
      const [mSnap, existingRefundTxSnap] = await Promise.all([
        mRef ? tx.get(mRef) : Promise.resolve(null),
        refundTxRef ? tx.get(refundTxRef) : Promise.resolve(null),
      ]);

      if (wdRef && wdSnap?.exists()) {
        tx.update(wdRef, {
          status: decision,
          processed_at: nowIso,
          updatedAt: serverTimestamp(),
        });
      }
      if (mRef && mSnap?.exists() && decision === 'rejected' && !existingRefundTxSnap?.exists()) {
        const curBal = Number(mSnap.data()?.wallet_balance || 0);
        const refundAmt = Number(wdSnap?.exists() ? wdSnap.data()?.amount : withdrawal.amount || 0);
        if (!Number.isFinite(refundAmt) || refundAmt < 0) {
          throw new Error('অবৈধ রিফান্ড পরিমাণ।');
        }
        const nextBal = Math.round((curBal + refundAmt) * 100) / 100;
        tx.update(mRef, {
          wallet_balance: nextBal,
          updatedAt: serverTimestamp(),
        });
        if (refundTxRef) {
          tx.set(refundTxRef, {
            tx_number: refundTxId,
            uid,
            type: 'withdraw_refund',
            amount: refundAmt,
            balance_after: nextBal,
            status: 'completed',
            reference_id: reqNum,
            description_bn: `উত্তোলন বাতিল রিফান্ড (#${reqNum})`,
            created_at: nowIso,
            createdAt: serverTimestamp(),
          });
        }
      }
      if (notification?.id && uid) {
        const nTitle = String(notification.title_bn || notification.title || 'উত্তোলন আপডেট');
        const nBody = String(notification.body_bn || notification.message || '');
        tx.set(
          doc(db, 'notifications', String(notification.id)),
          {
            uid,
            title_bn: nTitle,
            body_bn: nBody,
            category: 'payment',
            createdAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
    });
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'উত্তোলন আপডেট ব্যর্থ হয়েছে।' };
  }
}

export async function creditMemberInFirestoreByAdmin(params: {
  firebaseUid?: string | null;
  walletType?: 'wallet_balance' | 'topup_wallet_balance';
  amount: number;
  transaction?: any;
  notification?: any;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return { ok: false, error: 'অ্যাডমিন সেশন প্রয়োজন।' };
  }
  const uid = String(params.firebaseUid || '').trim();
  if (!uid) return { ok: false, error: 'সদস্য UID অনুপস্থিত।' };

  try {
    const wType = params.walletType === 'topup_wallet_balance' ? 'topup_wallet_balance' : 'wallet_balance';
    await runTransaction(db, async (tx) => {
      const mRef = doc(db, 'members', uid);
      const snap = await tx.get(mRef);
      if (!snap.exists()) {
        throw new Error('সদস্য পাওয়া যায়নি।');
      }

      const data = snap.data();
      const curVal = Number(data[wType] || 0);
      const deltaAmt = Number(params.amount || 0);
      if (!Number.isFinite(deltaAmt)) {
        throw new Error('অবৈধ ব্যালেন্স পরিমাণ।');
      }
      const rawNextVal = Math.round((curVal + deltaAmt) * 100) / 100;
      if (rawNextVal < 0) {
        const wLabel = wType === 'topup_wallet_balance' ? 'টপআপ' : 'ওয়ালেট';
        throw new Error(`সদস্যের ${wLabel} ব্যালেন্সে পর্যাপ্ত টাকা নেই (বর্তমান ব্যালেন্স: ৳${curVal})।`);
      }
      const nextVal = rawNextVal;

      tx.update(mRef, {
        [wType]: nextVal,
        updatedAt: serverTimestamp(),
      });

      if (params.transaction) {
        const txId = String(params.transaction.tx_number || params.transaction.trx_id || params.transaction.id || `TX_${Date.now()}`);
        const txType = String(params.transaction.type || (Number(params.amount || 0) < 0 ? 'admin_debit' : 'admin_credit'));
        tx.set(
          doc(db, 'transactions', txId),
          {
            tx_number: txId,
            uid,
            type: txType,
            amount: Number(params.amount || 0),
            balance_after: nextVal,
            status: 'completed',
            reference_id: String(params.transaction.reference_id || txId),
            description_bn: String(params.transaction.description_bn || 'অ্যাডমিন ব্যালেন্স সমন্বয়'),
            created_at: String(params.transaction.created_at || new Date().toISOString()),
            createdAt: serverTimestamp(),
          },
          { merge: true }
        );
      }

      if (params.notification && (params.notification.id || params.notification.doc_id)) {
        const notifDocId = String(params.notification.doc_id || params.notification.id);
        const nTitle = String(params.notification.title_bn || params.notification.title || 'ব্যালেন্স সমন্বয়');
        const nBody = String(params.notification.body_bn || params.notification.message || '');
        const nCategory = String(params.notification.category || 'payment');
        tx.set(
          doc(db, 'notifications', notifDocId),
          {
            uid,
            title_bn: nTitle,
            body_bn: nBody,
            category: nCategory,
            is_read: Number(params.notification.is_read || 0),
            ...(params.notification.requires_ack || nCategory === 'debit_notice'
              ? { requires_ack: true }
              : {}),
            ...(params.notification.deduct_meta ? { deduct_meta: params.notification.deduct_meta } : {}),
            created_at: String(params.notification.created_at || new Date().toISOString()),
            createdAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
    });
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'ব্যালেন্স আপডেট ব্যর্থ হয়েছে।' };
  }
}

export async function updateMemberStatusInFirestoreByAdmin(params: {
  firebaseUid?: string | null;
  status?: 'active' | 'suspended';
  reason?: string | null;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return { ok: false, error: 'অ্যাডমিন সেশন প্রয়োজন।' };
  }
  const uid = String(params.firebaseUid || '').trim();
  if (!uid) return { ok: false, error: 'সদস্য UID অনুপস্থিত।' };

  try {
    const mRef = doc(db, 'members', uid);
    const snap = await getDoc(mRef);
    if (!snap.exists()) return { ok: false, error: 'সদস্য পাওয়া যায়নি।' };

    const updates: Record<string, any> = {
      status: params.status === 'suspended' ? 'suspended' : 'active',
      updatedAt: serverTimestamp(),
    };
    if (params.reason !== undefined) {
      updates.suspension_reason = params.reason ? String(params.reason).slice(0, 300) : null;
    }
    await updateDoc(mRef, updates);

    const phone = snap.data()?.phone;
    if (phone) {
      try {
        await updateDoc(doc(db, 'phone_index', String(phone)), {
          status: params.status === 'suspended' ? 'suspended' : 'active',
          updatedAt: serverTimestamp(),
        });
      } catch {
        // non-blocking phone_index mirror
      }
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'স্ট্যাটাস আপডেট ব্যর্থ হয়েছে।' };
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
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return { ok: false, error: 'অ্যাডমিন সেশন প্রয়োজন।' };
  }
  const uid = String(params.firebaseUid || '').trim();
  if (!uid) return { ok: false, error: 'সদস্য UID অনুপস্থিত।' };

  try {
    const mRef = doc(db, 'members', uid);
    const updates: Record<string, any> = { updatedAt: serverTimestamp() };
    if (params.name && params.name.trim().length >= 2) {
      updates.name = params.name.trim().slice(0, 120);
    }
    if (params.wallet_balance !== undefined) {
      const wb = Number(params.wallet_balance);
      if (!Number.isFinite(wb) || wb < 0) {
        return { ok: false, error: 'ওয়ালেট ব্যালেন্স ঋণাত্মক হতে পারে না।' };
      }
      updates.wallet_balance = wb;
    }
    if (params.topup_wallet_balance !== undefined) {
      const tb = Number(params.topup_wallet_balance);
      if (!Number.isFinite(tb) || tb < 0) {
        return { ok: false, error: 'টপআপ ব্যালেন্স ঋণাত্মক হতে পারে না।' };
      }
      updates.topup_wallet_balance = tb;
    }
    await updateDoc(mRef, updates);
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'সদস্য তথ্য আপডেট ব্যর্থ হয়েছে।' };
  }
}

export async function syncOrderMutationToFirestoreByAdmin(params: {
  firebaseUid?: string | null;
  orderNumber?: string;
  orderFields?: any;
  memberBalances?: any;
}): Promise<FirestoreSyncResult> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return { ok: false, error: 'অ্যাডমিন সেশন প্রয়োজন।' };
  }
  const uid = String(params.firebaseUid || '').trim();
  const orderNum = String(params.orderNumber || '').trim();
  if (!uid || !orderNum) return { ok: false, error: 'অর্ডার অথবা UID অনুপস্থিত।' };

  try {
    const batch = writeBatch(db);
    const oRef = doc(db, 'members', uid, 'orders', orderNum);
    const gRef = doc(db, 'orders', orderNum);
    if (params.orderFields) {
      const sanitized: Record<string, any> = { updatedAt: serverTimestamp() };
      if (params.orderFields.status) sanitized.status = params.orderFields.status;
      if (params.orderFields.days_claimed !== undefined) {
        sanitized.days_claimed = Number(params.orderFields.days_claimed);
      }
      if (params.orderFields.claimed_at !== undefined) sanitized.claimed_at = params.orderFields.claimed_at;
      if (params.orderFields.payout_verified_at !== undefined) {
        sanitized.payout_verified_at = params.orderFields.payout_verified_at;
      }
      if (params.orderFields.first_24h_ends_at !== undefined) {
        sanitized.first_24h_ends_at = params.orderFields.first_24h_ends_at;
      }
      if (params.orderFields.second_24h_ends_at !== undefined) {
        sanitized.second_24h_ends_at = params.orderFields.second_24h_ends_at;
      }
      const [oSnap, gSnap] = await Promise.all([getDoc(oRef), getDoc(gRef)]);
      if (oSnap.exists()) {
        batch.update(oRef, sanitized);
      }
      if (gSnap.exists()) {
        batch.update(gRef, sanitized);
      }
    }
    if (params.memberBalances) {
      const mRef = doc(db, 'members', uid);
      const mUpdates: Record<string, any> = { updatedAt: serverTimestamp() };
      if (params.memberBalances.wallet_balance !== undefined) {
        mUpdates.wallet_balance = Number(params.memberBalances.wallet_balance);
      }
      if (params.memberBalances.pending_amount !== undefined) {
        mUpdates.pending_amount = Number(params.memberBalances.pending_amount);
      }
      if (params.memberBalances.product_bonus_total !== undefined) {
        mUpdates.product_bonus_total = Number(params.memberBalances.product_bonus_total);
      }
      batch.update(mRef, mUpdates);
    }
    await batch.commit();
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'অর্ডার আপডেট ব্যর্থ হয়েছে।' };
  }
}

// ---------------------------------------------------------
// Target Bonus Downline Propagation & Historical Backfill
// ---------------------------------------------------------

export async function propagateTeamTargetRechargeByAdmin(params: {
  buyerUid: string;
  reqNum: string;
  amount: number;
  verifiedAtIso?: string;
}): Promise<string[]> {
  const { buyerUid, reqNum, amount } = params;
  const updatedUplines: string[] = [];
  if (!buyerUid || !reqNum || amount <= 0) return updatedUplines;
  const verifiedAtIso = params.verifiedAtIso || new Date().toISOString();

  try {
    const buyerDoc = await getDoc(doc(db, 'members', buyerUid));
    if (!buyerDoc.exists()) return updatedUplines;
    const buyerData = buyerDoc.data();
    const refCodeB = String(buyerData?.referred_by_code || '').trim();
    if (!refCodeB) return updatedUplines;

    // Lookup Tier B upline
    const bSnap = await getDocs(
      query(collection(db, 'members'), where('referral_code', '==', refCodeB), limit(1))
    );
    if (bSnap.empty) return updatedUplines;
    const tierBDoc = bSnap.docs[0];
    const tierBUid = tierBDoc.id;
    if (tierBUid === buyerUid) return updatedUplines;

    // Write Tier B target
    await setDoc(
      doc(db, 'members', tierBUid, 'team_target_recharges', reqNum),
      {
        req_num: reqNum,
        tier: 'B',
        amount,
        verified_at: verifiedAtIso,
        createdAt: serverTimestamp(),
      },
      { merge: true }
    );
    updatedUplines.push(tierBUid);

    const refCodeC = String(tierBDoc.data()?.referred_by_code || '').trim();
    if (!refCodeC) return updatedUplines;

    // Lookup Tier C upline
    const cSnap = await getDocs(
      query(collection(db, 'members'), where('referral_code', '==', refCodeC), limit(1))
    );
    if (cSnap.empty) return updatedUplines;
    const tierCDoc = cSnap.docs[0];
    const tierCUid = tierCDoc.id;
    if (tierCUid === buyerUid || tierCUid === tierBUid) return updatedUplines;

    // Write Tier C target
    await setDoc(
      doc(db, 'members', tierCUid, 'team_target_recharges', reqNum),
      {
        req_num: reqNum,
        tier: 'C',
        amount,
        verified_at: verifiedAtIso,
        createdAt: serverTimestamp(),
      },
      { merge: true }
    );
    updatedUplines.push(tierCUid);

    const refCodeD = String(tierCDoc.data()?.referred_by_code || '').trim();
    if (!refCodeD) return updatedUplines;

    // Lookup Tier D upline
    const dSnap = await getDocs(
      query(collection(db, 'members'), where('referral_code', '==', refCodeD), limit(1))
    );
    if (dSnap.empty) return updatedUplines;
    const tierDDoc = dSnap.docs[0];
    const tierDUid = tierDDoc.id;
    if (tierDUid === buyerUid || tierDUid === tierBUid || tierDUid === tierCUid) return updatedUplines;

    // Write Tier D target
    await setDoc(
      doc(db, 'members', tierDUid, 'team_target_recharges', reqNum),
      {
        req_num: reqNum,
        tier: 'D',
        amount,
        verified_at: verifiedAtIso,
        createdAt: serverTimestamp(),
      },
      { merge: true }
    );
    updatedUplines.push(tierDUid);
  } catch (err) {
    console.warn(`propagateTeamTargetRechargeByAdmin error (${reqNum}):`, err);
  }
  return updatedUplines;
}

export async function backfillTeamTargetRechargesByAdmin(): Promise<BackfillTeamTargetResult> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email)) {
    return {
      ok: false,
      error: 'অ্যাডমিন অনুমোদন প্রয়োজন। Firebase অ্যাডমিন সেশনসহ লগইন করুন।',
      scannedTopups: 0,
      written: 0,
      skipped: 0,
    };
  }

  let totalMembers = 0;
  let totalTopupDocs = 0;
  let topupStatuses = '';
  let totalTopupTxDocs = 0;
  let txStatuses = '';
  let readErrors = '';

  const memberByUid = new Map<string, { uid: string; referral_code: string; referred_by_code: string }>();
  const memberByRefCode = new Map<string, { uid: string; referral_code: string; referred_by_code: string }>();

  try {
    const memSnap = await getDocs(query(collection(db, 'members'), limit(2000)));
    totalMembers = memSnap.size;
    for (const md of memSnap.docs) {
      const data = md.data();
      const uid = md.id;
      const refCode = String(data.referral_code || '').trim();
      const referredBy = String(data.referred_by_code || '').trim();
      const item = { uid, referral_code: refCode, referred_by_code: referredBy };
      memberByUid.set(uid, item);
      if (refCode) {
        memberByRefCode.set(refCode, item);
        memberByRefCode.set(refCode.toUpperCase(), item);
      }
    }
  } catch (err: any) {
    readErrors = `Members read: ${err?.message || err}`;
  }

  // Scan topup_requests
  interface CandidateRecharge {
    reqNum: string;
    buyerUid: string;
    amount: number;
    verifiedAtIso: string;
    source: string;
  }
  const candidateRecharges = new Map<string, CandidateRecharge>();
  const statusCounts = new Map<string, number>();

  try {
    const topSnap = await getDocs(query(collection(db, 'topup_requests'), limit(2000)));
    totalTopupDocs = topSnap.size;
    for (const td of topSnap.docs) {
      const tData = td.data();
      const rawStatus = String(tData.status || '').trim();
      const st = rawStatus.toLowerCase();
      statusCounts.set(rawStatus || 'empty', (statusCounts.get(rawStatus || 'empty') || 0) + 1);

      if (['approved', 'completed', 'success'].includes(st)) {
        const reqNum = String(tData.request_number || td.id).trim();
        const buyerUid = String(tData.uid || '').trim();
        const amount = Number(tData.amount || 0);
        let verifiedAtIso = new Date().toISOString();
        const candTime = tData.verified_at || tData.updatedAt || tData.createdAt || tData.created_at;
        if (candTime?.toMillis) {
          verifiedAtIso = new Date(candTime.toMillis()).toISOString();
        } else if (typeof candTime === 'string' && candTime) {
          verifiedAtIso = candTime;
        }

        if (reqNum && buyerUid && amount > 0) {
          candidateRecharges.set(reqNum, {
            reqNum,
            buyerUid,
            amount,
            verifiedAtIso,
            source: 'topup_requests',
          });
        }
      }
    }
    topupStatuses = Array.from(statusCounts.entries())
      .map(([k, v]) => `${k}:${v}`)
      .join(', ');
  } catch (err: any) {
    readErrors = (readErrors ? `${readErrors}; ` : '') + `Topup read: ${err?.message || err}`;
  }

  // Also scan transactions collection for any topup transactions not in topup_requests
  const txStatusCounts = new Map<string, number>();
  try {
    const txSnap = await getDocs(query(collection(db, 'transactions'), limit(2000)));
    totalTopupTxDocs = txSnap.size;
    for (const txd of txSnap.docs) {
      const txData = txd.data();
      const txType = String(txData.type || txData.category || '').trim().toLowerCase();
      if (!['topup', 'recharge', 'deposit'].includes(txType)) continue;

      const rawStatus = String(txData.status || '').trim();
      const st = rawStatus.toLowerCase();
      txStatusCounts.set(rawStatus || 'empty', (txStatusCounts.get(rawStatus || 'empty') || 0) + 1);

      if (['approved', 'completed', 'success'].includes(st)) {
        const reqNum = String(
          txData.topup_request_number || txData.request_number || txData.trx_id || txData.tx_number || txd.id
        ).trim();
        const buyerUid = String(txData.uid || '').trim();
        const amount = Number(txData.amount || 0);
        let verifiedAtIso = new Date().toISOString();
        const candTime = txData.created_at || txData.createdAt || txData.updatedAt;
        if (candTime?.toMillis) {
          verifiedAtIso = new Date(candTime.toMillis()).toISOString();
        } else if (typeof candTime === 'string' && candTime) {
          verifiedAtIso = candTime;
        }

        if (reqNum && buyerUid && amount > 0 && !candidateRecharges.has(reqNum)) {
          candidateRecharges.set(reqNum, {
            reqNum,
            buyerUid,
            amount,
            verifiedAtIso,
            source: 'transactions',
          });
        }
      }
    }
    txStatuses = Array.from(txStatusCounts.entries())
      .map(([k, v]) => `${k}:${v}`)
      .join(', ');
  } catch (err: any) {
    if (!readErrors) {
      readErrors = `Tx read: ${err?.message || err}`;
    }
  }

  const scannedTopups = candidateRecharges.size;
  if (scannedTopups === 0) {
    return {
      ok: true,
      scannedTopups: 0,
      written: 0,
      skipped: 0,
      totalMembers,
      totalTopupDocs,
      topupStatuses,
      totalTopupTxDocs,
      txStatuses,
      readErrors: readErrors || undefined,
    };
  }

  let written = 0;
  let skipped = 0;
  let noUpline = 0;
  let failed = 0;

  for (const recharge of candidateRecharges.values()) {
    const buyer = memberByUid.get(recharge.buyerUid);
    if (!buyer || !buyer.referred_by_code) {
      noUpline++;
      continue;
    }

    const uplineTargets: Array<{ uid: string; tier: 'B' | 'C' | 'D' }> = [];
    const tierB = memberByRefCode.get(buyer.referred_by_code.trim());
    if (tierB && tierB.uid !== recharge.buyerUid) {
      uplineTargets.push({ uid: tierB.uid, tier: 'B' });
      if (tierB.referred_by_code) {
        const tierC = memberByRefCode.get(tierB.referred_by_code.trim());
        if (tierC && tierC.uid !== recharge.buyerUid && tierC.uid !== tierB.uid) {
          uplineTargets.push({ uid: tierC.uid, tier: 'C' });
          if (tierC.referred_by_code) {
            const tierD = memberByRefCode.get(tierC.referred_by_code.trim());
            if (tierD && tierD.uid !== recharge.buyerUid && tierD.uid !== tierB.uid && tierD.uid !== tierC.uid) {
              uplineTargets.push({ uid: tierD.uid, tier: 'D' });
            }
          }
        }
      }
    }

    if (uplineTargets.length === 0) {
      noUpline++;
      continue;
    }

    for (const target of uplineTargets) {
      try {
        const targetDocRef = doc(db, 'members', target.uid, 'team_target_recharges', recharge.reqNum);
        const existingSnap = await getDoc(targetDocRef);
        if (existingSnap.exists()) {
          skipped++;
          continue;
        }

        await setDoc(targetDocRef, {
          req_num: recharge.reqNum,
          tier: target.tier,
          amount: recharge.amount,
          verified_at: recharge.verifiedAtIso,
          createdAt: serverTimestamp(),
        });
        written++;
      } catch (err) {
        failed++;
        console.warn(`Target recharge backfill write failed (${target.uid}/${recharge.reqNum}):`, err);
      }
    }
  }

  // Also backfill member_referral_index.parent_ref_code and members/{uplineUid}/team_members/{childUid} (non-destructive)
  await backfillTeamMembersByAdmin().catch(() => {});

  return {
    ok: true,
    scannedTopups,
    written,
    skipped,
    noUpline: noUpline > 0 ? noUpline : undefined,
    failed: failed > 0 ? failed : undefined,
    totalMembers,
    totalTopupDocs,
    topupStatuses,
    totalTopupTxDocs,
    txStatuses,
    readErrors: readErrors || undefined,
  };
}

export interface BackfillTeamMembersResult {
  ok: boolean;
  error?: string;
  scannedMembers: number;
  indexedRefs: number;
  edgesWritten: number;
  edgesSkipped: number;
  failed: number;
}

/**
 * Idempotently backfills member_referral_index/{referral_code} (including write-once parent_ref_code)
 * and members/{uplineUid}/team_members/{childUid} for all existing members (Tier B, C, D).
 * Strictly non-destructive: NEVER modifies wallet balances or orders.
 */
export async function backfillTeamMembersByAdmin(): Promise<BackfillTeamMembersResult> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email)) {
    return {
      ok: false,
      error: 'অ্যাডমিন অনুমোদন প্রয়োজন।',
      scannedMembers: 0,
      indexedRefs: 0,
      edgesWritten: 0,
      edgesSkipped: 0,
      failed: 0,
    };
  }

  let scannedMembers = 0;
  let indexedRefs = 0;
  let edgesWritten = 0;
  let edgesSkipped = 0;
  let failed = 0;

  type MemRec = {
    uid: string;
    name: string;
    member_code: string;
    phone: string;
    referral_code: string;
    referred_by_code: string;
    referred_by_admin: boolean;
    created_at: string;
  };
  const byUid = new Map<string, MemRec>();
  const byRefCode = new Map<string, MemRec>();

  try {
    const memSnap = await getDocs(query(collection(db, 'members'), limit(2000)));
    scannedMembers = memSnap.size;
    for (const md of memSnap.docs) {
      const d = md.data() as Record<string, any>;
      const uid = md.id;
      const refCode = String(d.referral_code || '').trim().toUpperCase();
      const rawReferredBy = String(d.referred_by_code || '').trim().toUpperCase();
      const createdAtIso =
        typeof d.createdAt?.toDate === 'function'
          ? d.createdAt.toDate().toISOString()
          : String(d.created_at || new Date().toISOString()).slice(0, 64);
      const rec: MemRec = {
        uid,
        name: String(d.name || 'সদস্য').trim().slice(0, 120) || 'সদস্য',
        member_code: String(d.member_code || '').trim().toUpperCase().slice(0, 32),
        phone: String(d.phone || '').trim(),
        referral_code: refCode,
        referred_by_code: rawReferredBy && rawReferredBy !== refCode ? rawReferredBy : '',
        referred_by_admin: Boolean(d.referred_by_admin) || rawReferredBy.startsWith('ADM-'),
        created_at: createdAtIso,
      };
      byUid.set(uid, rec);
      if (refCode) {
        byRefCode.set(refCode, rec);
      }
    }
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Members read failed',
      scannedMembers,
      indexedRefs,
      edgesWritten,
      edgesSkipped,
      failed: 1,
    };
  }

  for (const m of byUid.values()) {
    const validParent =
      !m.referred_by_admin && m.referred_by_code && byRefCode.has(m.referred_by_code) && byRefCode.get(m.referred_by_code)!.uid !== m.uid
        ? m.referred_by_code
        : '';

    // 1. Ensure member_referral_index/{referral_code} exists with parent_ref_code (zero phone PII)
    if (m.referral_code && m.member_code && m.referral_code.length >= 3) {
      try {
        const refIdxRef = doc(db, 'member_referral_index', m.referral_code);
        const refIdxSnap = await getDoc(refIdxRef);
        if (!refIdxSnap.exists()) {
          const idxPayload: Record<string, any> = {
            uid: m.uid,
            name: m.name,
            member_code: m.member_code,
            createdAt: serverTimestamp(),
          };
          if (validParent && validParent !== m.referral_code) {
            idxPayload.parent_ref_code = validParent;
          }
          await setDoc(refIdxRef, idxPayload);
          indexedRefs++;
        } else {
          const ex = refIdxSnap.data() as Record<string, any>;
          const exParent = String(ex.parent_ref_code || '').trim().toUpperCase();
          if (!exParent && validParent && validParent !== m.referral_code) {
            await updateDoc(refIdxRef, {
              parent_ref_code: validParent,
              updatedAt: serverTimestamp(),
            });
            indexedRefs++;
          }
        }
      } catch {
        failed++;
      }
    }

    // 2. Link up to 3 upline tiers (B, C, D) in members/{uplineUid}/team_members/{childUid}
    if (!validParent || !/^01[0-9]{9}$/.test(m.phone) || !m.member_code) continue;
    const visited = new Set<string>([m.uid]);
    let curCode = validParent;
    const tiers: Array<'B' | 'C' | 'D'> = ['B', 'C', 'D'];

    for (const tier of tiers) {
      const upline = byRefCode.get(curCode);
      if (!upline || visited.has(upline.uid)) break;
      visited.add(upline.uid);

      try {
        const edgeRef = doc(db, 'members', upline.uid, 'team_members', m.uid);
        const edgeSnap = await getDoc(edgeRef);
        if (!edgeSnap.exists()) {
          await setDoc(edgeRef, {
            uid: m.uid,
            upline_uid: upline.uid,
            tier,
            name: m.name,
            member_code: m.member_code,
            phone: m.phone,
            referred_by_code: validParent,
            created_at: m.created_at,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          edgesWritten++;
        } else {
          edgesSkipped++;
        }
      } catch {
        failed++;
      }

      if (upline.referred_by_admin || !upline.referred_by_code || upline.referred_by_code.startsWith('ADM-')) {
        break;
      }
      curCode = upline.referred_by_code;
    }
  }

  return {
    ok: failed === 0,
    scannedMembers,
    indexedRefs,
    edgesWritten,
    edgesSkipped,
    failed,
  };
}

export interface MemberRecoveryDetail {
  uid: string;
  phone: string;
  name: string;
  missingSubOrders: number;
  restoredSubOrders: number;
  beforeWallet: number;
  beforeTopupWallet: number;
  computedWallet: number;
  computedTopupWallet: number;
  computedPending: number;
  computedReceived: number;
  restoredBalance: boolean;
}

export interface MemberRecoveryResult {
  ok: boolean;
  error?: string;
  scannedMembers: number;
  missingSubOrdersFound: number;
  missingSubOrdersRestored: number;
  zeroedMembersFound: number;
  zeroedMembersRestored: number;
  details: MemberRecoveryDetail[];
}

/**
 * Non-destructive Admin audit & recovery tool running inside the authenticated Firebase Admin session.
 * - Never deletes any document.
 * - Never lowers any existing balance.
 * - Never fabricates records: only copies real top-level /orders back to members/{uid}/orders
 *   and conservatively restores zeroed balances strictly when backed by real Firestore topups/orders/transactions.
 */
export async function auditAndRecoverMembersFromFirestoreByAdmin(options?: {
  apply?: boolean;
}): Promise<MemberRecoveryResult> {
  const apply = options?.apply === true;
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  if (!adminUser || !isFirebaseAdminSessionEmail(adminUser.email)) {
    return {
      ok: false,
      error: 'পুনরুদ্ধারের জন্য Firebase অ্যাডমিন সেশনসহ লগইন করুন।',
      scannedMembers: 0,
      missingSubOrdersFound: 0,
      missingSubOrdersRestored: 0,
      zeroedMembersFound: 0,
      zeroedMembersRestored: 0,
      details: [],
    };
  }

  const round2 = (n: number) => Math.round(n * 100) / 100;

  try {
    const [membersSnap, topOrdersSnap, topupsSnap, withdrawsSnap, txSnap] = await Promise.all([
      getDocs(query(collection(db, 'members'), limit(2000))),
      getDocs(query(collection(db, 'orders'), limit(5000))).catch(() => null),
      getDocs(query(collection(db, 'topup_requests'), limit(5000))).catch(() => null),
      getDocs(query(collection(db, 'withdraw_requests'), limit(5000))).catch(() => null),
      getDocs(query(collection(db, 'transactions'), limit(5000))).catch(() => null),
    ]);

    const topOrdersByUid = new Map<string, Array<{ orderNum: string; data: Record<string, any> }>>();
    if (topOrdersSnap) {
      for (const d of topOrdersSnap.docs) {
        const od = d.data() as Record<string, any>;
        const uid = String(od.uid || '').trim();
        const orderNum = String(od.order_number || d.id).trim();
        if (!uid || !orderNum) continue;
        const list = topOrdersByUid.get(uid) || [];
        list.push({ orderNum, data: { ...od, order_number: orderNum } });
        topOrdersByUid.set(uid, list);
      }
    }

    const approvedTopupsByUid = new Map<string, Map<string, number>>();
    if (topupsSnap) {
      for (const d of topupsSnap.docs) {
        const td = d.data() as Record<string, any>;
        const uid = String(td.uid || '').trim();
        const st = String(td.status || '').trim().toLowerCase();
        const amt = Number(td.amount || 0);
        const key = String(td.request_number || td.trx_id || d.id).trim();
        if (!uid || !key || amt <= 0 || !['approved', 'completed', 'success'].includes(st)) continue;
        const m = approvedTopupsByUid.get(uid) || new Map<string, number>();
        if (!m.has(key)) m.set(key, amt);
        approvedTopupsByUid.set(uid, m);
      }
    }

    const withdrawDeductionsByUid = new Map<string, Map<string, number>>();
    if (withdrawsSnap) {
      for (const d of withdrawsSnap.docs) {
        const wd = d.data() as Record<string, any>;
        const uid = String(wd.uid || '').trim();
        const st = String(wd.status || '').trim().toLowerCase();
        const amt = Number(wd.amount || 0);
        const key = String(wd.request_number || d.id).trim();
        if (!uid || !key || amt <= 0 || ['rejected', 'cancelled', 'failed'].includes(st)) continue;
        const m = withdrawDeductionsByUid.get(uid) || new Map<string, number>();
        if (!m.has(key)) m.set(key, amt);
        withdrawDeductionsByUid.set(uid, m);
      }
    }

    const txPayoutSumByUid = new Map<string, number>();
    const txBonusSumByUid = new Map<string, number>();
    if (txSnap) {
      for (const d of txSnap.docs) {
        const td = d.data() as Record<string, any>;
        const uid = String(td.uid || '').trim();
        const tType = String(td.type || td.category || '').trim().toLowerCase();
        const st = String(td.status || '').trim().toLowerCase();
        const amt = Number(td.amount || 0);
        if (!uid || amt <= 0) continue;
        if (['topup', 'recharge', 'deposit'].includes(tType) && ['approved', 'completed', 'success'].includes(st)) {
          const key = String(td.topup_request_number || td.request_number || td.trx_id || td.tx_number || d.id).trim();
          if (key) {
            const m = approvedTopupsByUid.get(uid) || new Map<string, number>();
            if (!m.has(key)) m.set(key, amt);
            approvedTopupsByUid.set(uid, m);
          }
        } else if (tType === 'daily_payout' && ['completed', 'approved', 'success'].includes(st)) {
          txPayoutSumByUid.set(uid, round2((txPayoutSumByUid.get(uid) || 0) + amt));
        } else if (
          ['referral_bonus', 'product_bonus', 'login_bonus', 'weekly_salary', 'team_target_bonus', 'admin_credit'].includes(tType) &&
          ['completed', 'approved', 'success'].includes(st)
        ) {
          txBonusSumByUid.set(uid, round2((txBonusSumByUid.get(uid) || 0) + amt));
        }
      }
    }

    let missingSubOrdersFound = 0;
    let missingSubOrdersRestored = 0;
    let zeroedMembersFound = 0;
    let zeroedMembersRestored = 0;
    const details: MemberRecoveryDetail[] = [];

    for (const mDoc of membersSnap.docs) {
      const uid = mDoc.id;
      const mData = mDoc.data() as Record<string, any>;
      const curWallet = Number(mData.wallet_balance || 0);
      const curTopupWallet = Number(mData.topup_wallet_balance || 0);
      const curPending = Number(mData.pending_amount || 0);
      const curReceived = Number(mData.received_amount || 0);

      const subOrdSnap = await getDocs(collection(db, 'members', uid, 'orders')).catch(() => null);
      const existingSubNums = new Set<string>();
      const allMemberOrders = new Map<string, Record<string, any>>();
      if (subOrdSnap) {
        for (const sd of subOrdSnap.docs) {
          const sData = sd.data() as Record<string, any>;
          const num = String(sData.order_number || sd.id).trim();
          if (!num) continue;
          existingSubNums.add(num);
          allMemberOrders.set(num, { ...sData, order_number: num });
        }
      }

      let missingForMember = 0;
      let restoredForMember = 0;
      const topList = topOrdersByUid.get(uid) || [];
      for (const item of topList) {
        if (!existingSubNums.has(item.orderNum)) {
          missingForMember++;
          missingSubOrdersFound++;
          allMemberOrders.set(item.orderNum, item.data);
          if (apply) {
            try {
              await setDoc(doc(db, 'members', uid, 'orders', item.orderNum), {
                ...item.data,
                uid,
                order_number: item.orderNum,
                updatedAt: serverTimestamp(),
                createdAt: item.data.createdAt || item.data.ordered_at || serverTimestamp(),
              });
              restoredForMember++;
              missingSubOrdersRestored++;
            } catch (err) {
              console.warn(`Order restore failed for members/${uid}/orders/${item.orderNum}:`, err);
            }
          }
        }
      }

      const approvedTopupsSum = Array.from((approvedTopupsByUid.get(uid) || new Map()).values()).reduce(
        (acc, v) => round2(acc + v),
        0
      );
      const withdrawsSum = Array.from((withdrawDeductionsByUid.get(uid) || new Map()).values()).reduce(
        (acc, v) => round2(acc + v),
        0
      );

      let orderCostSum = 0;
      let orderDaysPayoutSum = 0;
      let computedPending = 0;
      for (const od of allMemberOrders.values()) {
        const st = String(od.status || '');
        if (['cancelled', 'refunded'].includes(st)) continue;
        orderCostSum = round2(orderCostSum + Math.max(0, Number(od.total_amount || 0)));
        const daily = Math.max(0, Number(od.daily_payout_amount || 0));
        const totalDays = Math.max(1, Number(od.total_days || 1));
        const claimedDays = Math.max(0, Math.min(totalDays, Number(od.days_claimed || 0)));
        orderDaysPayoutSum = round2(orderDaysPayoutSum + daily * claimedDays);
        if (['waiting_24h', 'claim_window_open'].includes(st) && claimedDays < totalDays) {
          computedPending = round2(computedPending + daily * (totalDays - claimedDays));
        }
      }

      const txPayout = txPayoutSumByUid.get(uid) || 0;
      const computedReceived = Math.max(txPayout, orderDaysPayoutSum);
      const txBonus = txBonusSumByUid.get(uid) || 0;

      const computedTopupWallet = Math.max(0, round2(approvedTopupsSum - orderCostSum));
      const overflowCost = Math.max(0, round2(orderCostSum - approvedTopupsSum));
      const computedWallet = Math.max(0, round2(computedReceived + txBonus - overflowCost - withdrawsSum));

      const looksZeroed =
        curWallet === 0 &&
        curTopupWallet === 0 &&
        (computedWallet > 0 || computedTopupWallet > 0 || (curPending === 0 && computedPending > 0));
      let restoredBalance = false;

      if (looksZeroed) {
        zeroedMembersFound++;
        if (apply) {
          const patch: Record<string, any> = { updatedAt: serverTimestamp() };
          let changed = false;
          if (curWallet === 0 && computedWallet > 0) {
            patch.wallet_balance = computedWallet;
            changed = true;
          }
          if (curTopupWallet === 0 && computedTopupWallet > 0) {
            patch.topup_wallet_balance = computedTopupWallet;
            changed = true;
          }
          if (curPending === 0 && computedPending > 0) {
            patch.pending_amount = computedPending;
            changed = true;
          }
          if (curReceived === 0 && computedReceived > 0) {
            patch.received_amount = computedReceived;
            changed = true;
          }
          if (changed) {
            await updateDoc(doc(db, 'members', uid), patch);
            zeroedMembersRestored++;
            restoredBalance = true;
          }
        }
      }

      if (missingForMember > 0 || looksZeroed) {
        details.push({
          uid,
          phone: String(mData.phone || ''),
          name: String(mData.name || ''),
          missingSubOrders: missingForMember,
          restoredSubOrders: restoredForMember,
          beforeWallet: curWallet,
          beforeTopupWallet: curTopupWallet,
          computedWallet,
          computedTopupWallet,
          computedPending,
          computedReceived,
          restoredBalance,
        });
      }
    }

    if (zeroedMembersRestored > 0 || missingSubOrdersRestored > 0) {
      invalidateAdminMembersCache();
    }

    return {
      ok: true,
      scannedMembers: membersSnap.size,
      missingSubOrdersFound,
      missingSubOrdersRestored,
      zeroedMembersFound,
      zeroedMembersRestored,
      details,
    };
  } catch (err: any) {
    console.error('[FRUVELLA Recovery Error]', err);
    return {
      ok: false,
      error: err?.message || 'পুনরুদ্ধার যাচাই ব্যর্থ হয়েছে।',
      scannedMembers: 0,
      missingSubOrdersFound: 0,
      missingSubOrdersRestored: 0,
      zeroedMembersFound: 0,
      zeroedMembersRestored: 0,
      details: [],
    };
  }
}

export interface ProductPurchaseCountBackfillResult {
  ok: boolean;
  error?: string;
  scannedMembers: number;
  updatedMembers: number;
  countersWritten: number;
  countersSkipped: number;
  missingSlugOrders: number;
  failed: number;
}

/**
 * Counts all historical non-cancelled/non-refunded orders per member (merging top-level /orders
 * and /members/{uid}/orders by order_number) and non-destructively writes/raises
 * /members/{uid}/product_purchase_counts/{productSlug}. Never lowers an existing counter.
 */
export async function backfillProductPurchaseCountsByAdmin(options?: {
  apply?: boolean;
}): Promise<ProductPurchaseCountBackfillResult> {
  const apply = options?.apply !== false;
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  if (!adminUser || !(await verifyRegisteredAdminInFirestore(adminUser))) {
    return {
      ok: false,
      error: 'কাউন্টার বসানোর জন্য নিবন্ধিত Firebase অ্যাডমিন সেশন প্রয়োজন।',
      scannedMembers: 0,
      updatedMembers: 0,
      countersWritten: 0,
      countersSkipped: 0,
      missingSlugOrders: 0,
      failed: 0,
    };
  }

  const sanitizeDocId = (raw: string, fallback: string) => {
    const cleaned = String(raw || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
    return cleaned || fallback;
  };

  try {
    const [membersSnap, topOrdersSnap, productsSnap] = await Promise.all([
      getDocs(query(collection(db, 'members'), limit(2000))),
      getDocs(query(collection(db, 'orders'), limit(5000))).catch(() => null),
      getDocs(query(collection(db, 'products'), limit(500))).catch(() => null),
    ]);

    const slugByProductId = new Map<number, string>();
    if (productsSnap) {
      for (const pDoc of productsSnap.docs) {
        const pd = pDoc.data() as Record<string, any>;
        const pId = Number(pd.id);
        const slug = String(pd.slug || pDoc.id || '').trim();
        if (Number.isFinite(pId) && slug) {
          slugByProductId.set(pId, slug);
        }
      }
    }

    const topOrdersByUid = new Map<string, Array<{ orderNum: string; data: Record<string, any> }>>();
    if (topOrdersSnap) {
      for (const d of topOrdersSnap.docs) {
        const od = d.data() as Record<string, any>;
        const uid = String(od.uid || '').trim();
        const orderNum = String(od.order_number || d.id).trim();
        if (!uid || !orderNum) continue;
        const list = topOrdersByUid.get(uid) || [];
        list.push({ orderNum, data: od });
        topOrdersByUid.set(uid, list);
      }
    }

    let updatedMembers = 0;
    let countersWritten = 0;
    let countersSkipped = 0;
    let missingSlugOrders = 0;
    let failed = 0;

    for (const mDoc of membersSnap.docs) {
      const uid = mDoc.id;
      const mergedOrders = new Map<string, Record<string, any>>();

      const [subOrdersSnap, existingCountersSnap] = await Promise.all([
        getDocs(query(collection(db, 'members', uid, 'orders'), limit(1000))).catch(() => null),
        getDocs(query(collection(db, 'members', uid, 'product_purchase_counts'), limit(500))).catch(() => null),
      ]);

      if (subOrdersSnap) {
        for (const sd of subOrdersSnap.docs) {
          const sData = sd.data() as Record<string, any>;
          const orderNum = String(sData.order_number || sd.id).trim();
          if (orderNum) mergedOrders.set(orderNum, sData);
        }
      }
      for (const item of topOrdersByUid.get(uid) || []) {
        if (!mergedOrders.has(item.orderNum)) {
          mergedOrders.set(item.orderNum, item.data);
        }
      }

      if (mergedOrders.size === 0) continue;

      const existingCountBySlug = new Map<string, number>();
      if (existingCountersSnap) {
        for (const cd of existingCountersSnap.docs) {
          existingCountBySlug.set(cd.id, Math.max(0, Math.trunc(Number(cd.data()?.count || 0))));
        }
      }

      const totalsBySlug = new Map<string, { count: number; lastOrderNum: string; lastTs: number }>();
      for (const [orderNum, od] of mergedOrders.entries()) {
        const st = String(od.status || '').trim().toLowerCase();
        if (st === 'cancelled' || st === 'refunded') continue;

        let slug = String(od.product_slug || '').trim();
        if (!slug && od.product_id !== undefined) {
          slug = slugByProductId.get(Number(od.product_id)) || '';
        }
        if (!slug) {
          missingSlugOrders++;
          continue;
        }
        const safeSlug = sanitizeDocId(slug, '');
        if (!safeSlug) {
          missingSlugOrders++;
          continue;
        }

        const qty = Math.max(1, Math.trunc(Number(od.quantity || 1)));
        const ordTs =
          typeof od.createdAt?.toMillis === 'function'
            ? od.createdAt.toMillis()
            : od.ordered_at
            ? new Date(od.ordered_at).getTime() || 0
            : 0;
        const prev = totalsBySlug.get(safeSlug);
        if (!prev) {
          totalsBySlug.set(safeSlug, {
            count: qty,
            lastOrderNum: sanitizeDocId(orderNum, 'BACKFILL'),
            lastTs: ordTs,
          });
        } else {
          prev.count += qty;
          if (ordTs >= prev.lastTs) {
            prev.lastTs = ordTs;
            prev.lastOrderNum = sanitizeDocId(orderNum, prev.lastOrderNum);
          }
        }
      }

      let memberChanged = false;
      for (const [safeSlug, agg] of totalsBySlug.entries()) {
        const existingCount = existingCountBySlug.get(safeSlug) || 0;
        if (existingCount >= agg.count) {
          countersSkipped++;
          continue;
        }
        if (apply) {
          try {
            await setDoc(doc(db, 'members', uid, 'product_purchase_counts', safeSlug), {
              uid,
              product_slug: safeSlug,
              count: agg.count,
              last_order_num: agg.lastOrderNum,
              updatedAt: serverTimestamp(),
            });
            countersWritten++;
            memberChanged = true;
          } catch (err) {
            failed++;
            console.warn(`Counter backfill failed for ${uid}/${safeSlug}:`, err);
          }
        } else {
          countersWritten++;
          memberChanged = true;
        }
      }

      if (memberChanged) updatedMembers++;
    }

    return {
      ok: true,
      scannedMembers: membersSnap.size,
      updatedMembers,
      countersWritten,
      countersSkipped,
      missingSlugOrders,
      failed,
    };
  } catch (err: any) {
    console.error('[FRUVELLA Purchase Counter Backfill Error]', err);
    return {
      ok: false,
      error: err?.message || 'পণ্য ক্রয় সীমা কাউন্টার বসানো ব্যর্থ হয়েছে।',
      scannedMembers: 0,
      updatedMembers: 0,
      countersWritten: 0,
      countersSkipped: 0,
      missingSlugOrders: 0,
      failed: 0,
    };
  }
}

export interface TargetEligibilitySyncResult {
  ok: boolean;
  error?: string;
  scannedMembers: number;
  eligibleCount: number;
  writtenCount: number;
  failed: number;
}

/**
 * Admin-authoritative writer for /members/{uid}/target_eligibility/{cycleId}.
 * Firestore Security Rules cannot aggregate multiple topup_requests + team_target_recharges docs,
 * so this helper runs inside the verified Admin session (automatically on top-up approval or via
 * the Admin panel button) using the exact same deduplication logic as /api/target/status.
 */
export async function syncTargetEligibilityByAdmin(options?: {
  targetUid?: string;
  targetUids?: string[];
  apply?: boolean;
}): Promise<TargetEligibilitySyncResult> {
  const apply = options?.apply !== false;
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  if (!adminUser || !(await verifyRegisteredAdminInFirestore(adminUser))) {
    return {
      ok: false,
      error: 'টার্গেট যোগ্যতা আপডেটের জন্য নিবন্ধিত Firebase অ্যাডমিন সেশন প্রয়োজন।',
      scannedMembers: 0,
      eligibleCount: 0,
      writtenCount: 0,
      failed: 0,
    };
  }

  const parseTopupMs = (tData: Record<string, any>): number => {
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

  try {
    const settingsSnap = await getDoc(doc(db, 'public_config', 'app_settings')).catch(() => null);
    const sData = (settingsSnap?.exists() ? settingsSnap.data() : {}) as Record<string, any>;
    const targetDays = Number(sData.target_days);
    const targetRecharge = Number(sData.target_recharge_amount);
    const targetBonus = Number(sData.target_bonus_amount);
    if (
      !Number.isFinite(targetDays) ||
      targetDays < 1 ||
      !Number.isFinite(targetRecharge) ||
      targetRecharge <= 0 ||
      !Number.isFinite(targetBonus) ||
      targetBonus <= 0
    ) {
      return {
        ok: false,
        error: 'টার্গেট বোনাস সেটিংস (দিন, রিচার্জ, বোনাস) সঠিকভাবে সেট করা নেই।',
        scannedMembers: 0,
        eligibleCount: 0,
        writtenCount: 0,
        failed: 0,
      };
    }
    const cycleMs = Math.floor(targetDays) * 86400000;
    const nowMs = Date.now();

    const specificUids = Array.from(
      new Set(
        [
          ...(options?.targetUid ? [String(options.targetUid).trim()] : []),
          ...((options?.targetUids || []).map((u) => String(u || '').trim())),
        ].filter(Boolean)
      )
    );

    const memberEntries: Array<{ uid: string; data: Record<string, any> }> = [];
    if (specificUids.length > 0) {
      for (const uid of specificUids) {
        const mSnap = await getDoc(doc(db, 'members', uid)).catch(() => null);
        if (mSnap?.exists()) {
          memberEntries.push({ uid: mSnap.id, data: mSnap.data() as Record<string, any> });
        }
      }
    } else {
      const mAllSnap = await getDocs(query(collection(db, 'members'), limit(2000)));
      for (const d of mAllSnap.docs) {
        memberEntries.push({ uid: d.id, data: d.data() as Record<string, any> });
      }
    }

    let eligibleCount = 0;
    let writtenCount = 0;
    let failed = 0;

    // Preload all topup_requests once when scanning many members to minimize reads
    const topupsByUid = new Map<string, Array<{ id: string; data: Record<string, any> }>>();
    if (specificUids.length === 0) {
      const allTopupsSnap = await getDocs(query(collection(db, 'topup_requests'), limit(5000))).catch(() => null);
      if (allTopupsSnap) {
        for (const td of allTopupsSnap.docs) {
          const tData = td.data() as Record<string, any>;
          if (tData.status !== 'approved') continue;
          const uid = String(tData.uid || '').trim();
          if (!uid) continue;
          const list = topupsByUid.get(uid) || [];
          list.push({ id: td.id, data: tData });
          topupsByUid.set(uid, list);
        }
      }
    }

    for (const entry of memberEntries) {
      const { uid, data: mData } = entry;
      const createdMs =
        typeof mData.createdAt?.toMillis === 'function'
          ? mData.createdAt.toMillis()
          : mData.created_at
          ? new Date(mData.created_at).getTime()
          : nowMs;
      const cycleIndexZeroBased = Math.max(0, Math.floor((nowMs - createdMs) / cycleMs));
      const cycleStartMs = createdMs + cycleIndexZeroBased * cycleMs;
      const cycleEndMs = cycleStartMs + cycleMs;
      const cycleId = String(cycleIndexZeroBased);

      const [memberTopupsSnap, teamSnap] = await Promise.all([
        specificUids.length > 0
          ? getDocs(query(collection(db, 'topup_requests'), where('uid', '==', uid), limit(500))).catch(() => null)
          : Promise.resolve(null),
        getDocs(query(collection(db, 'members', uid, 'team_target_recharges'), limit(500))).catch(() => null),
      ]);

      const ownTopups =
        specificUids.length > 0
          ? (memberTopupsSnap?.docs || [])
              .filter((d) => d.data()?.status === 'approved')
              .map((d) => ({ id: d.id, data: d.data() as Record<string, any> }))
          : topupsByUid.get(uid) || [];

      let verifiedRecharge = 0;
      const counted = new Set<string>();
      for (const td of ownTopups) {
        const key = String(td.data.request_number || td.id);
        const tMs = parseTopupMs(td.data);
        if (tMs >= cycleStartMs && tMs < cycleEndMs && !counted.has(key)) {
          counted.add(key);
          verifiedRecharge += Number(td.data.amount || 0);
        }
      }
      if (teamSnap) {
        for (const bd of teamSnap.docs) {
          const bData = bd.data() as Record<string, any>;
          const key = String(bData.req_num || bd.id);
          const tMs = parseTopupMs(bData);
          if (tMs >= cycleStartMs && tMs < cycleEndMs && !counted.has(key)) {
            counted.add(key);
            verifiedRecharge += Number(bData.amount || 0);
          }
        }
      }
      verifiedRecharge = Math.round(verifiedRecharge * 100) / 100;
      const eligible = verifiedRecharge >= targetRecharge;
      if (eligible) eligibleCount++;

      if (apply) {
        try {
          await setDoc(doc(db, 'members', uid, 'target_eligibility', cycleId), {
            cycleIndex: cycleIndexZeroBased + 1,
            eligible,
            reward: targetBonus,
            verified_recharge: verifiedRecharge,
            updatedAt: serverTimestamp(),
          });
          writtenCount++;
        } catch (err) {
          failed++;
          console.warn(`target_eligibility write failed for ${uid}/${cycleId}:`, err);
        }
      } else {
        writtenCount++;
      }
    }

    return {
      ok: true,
      scannedMembers: memberEntries.length,
      eligibleCount,
      writtenCount,
      failed,
    };
  } catch (err: any) {
    console.error('[FRUVELLA Target Eligibility Sync Error]', err);
    return {
      ok: false,
      error: err?.message || 'টার্গেট যোগ্যতা আপডেট ব্যর্থ হয়েছে।',
      scannedMembers: 0,
      eligibleCount: 0,
      writtenCount: 0,
      failed: 0,
    };
  }
}

export interface OrderRuleIssue {
  scope: 'member' | 'product' | 'counter';
  label: string;
  issues: string[];
}

export interface OrderRuleAuditResult {
  ok: boolean;
  error?: string;
  scannedMembers: number;
  scannedProducts: number;
  scannedCounters: number;
  memberIssueCount: number;
  productIssueCount: number;
  counterIssueCount: number;
  issues: OrderRuleIssue[];
}

/**
 * Strictly READ-ONLY diagnostic helper mirroring firestore.rules order creation predicates:
 * - /members/{uid} against isValidMemberProfile + deleted_members
 * - /products/{slug} against orderMatchesCatalogProduct + isValidId(slug)
 * - /members/{uid}/product_purchase_counts/{slug} against counter create/update rules
 * Never writes, updates, or deletes any document. Masks phone numbers to last 3 digits.
 */
export async function auditOrderRuleReadinessByAdmin(): Promise<OrderRuleAuditResult> {
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  if (!adminUser || !(await verifyRegisteredAdminInFirestore(adminUser))) {
    return {
      ok: false,
      error: 'যাচাইয়ের জন্য নিবন্ধিত Firebase অ্যাডমিন সেশন প্রয়োজন।',
      scannedMembers: 0,
      scannedProducts: 0,
      scannedCounters: 0,
      memberIssueCount: 0,
      productIssueCount: 0,
      counterIssueCount: 0,
      issues: [],
    };
  }

  const validIdRe = /^[a-zA-Z0-9_-]+$/;
  const validPhoneRe = /^01[0-9]{9}$/;
  const isValidId = (v: any) => typeof v === 'string' && v.length >= 1 && v.length <= 128 && validIdRe.test(v);
  const isTs = (v: any) => Boolean(v && typeof v?.toDate === 'function');
  const isFinNum = (v: any) => typeof v === 'number' && Number.isFinite(v);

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
    'last_weekly_claim_id', 'last_target_claim_id',
  ]);
  const counterKeys = ['uid', 'product_slug', 'count', 'last_order_num', 'updatedAt'];
  const allowedCounterKeys = new Set(counterKeys);

  try {
    const [membersSnap, productsSnap, deletedSnap] = await Promise.all([
      getDocs(query(collection(db, 'members'), limit(2000))),
      getDocs(query(collection(db, 'products'), limit(500))),
      getDocs(query(collection(db, 'deleted_members'), limit(2000))).catch(() => null),
    ]);

    const deletedIds = new Set<string>();
    if (deletedSnap) {
      for (const d of deletedSnap.docs) deletedIds.add(d.id);
    }

    const issues: OrderRuleIssue[] = [];
    let memberIssueCount = 0;
    let productIssueCount = 0;
    let counterIssueCount = 0;
    let scannedCounters = 0;

    // 1. Inspect every /products/{slug}
    const productsBySlug = new Map<string, Record<string, any>>();
    for (const pDoc of productsSnap.docs) {
      const slug = pDoc.id;
      const p = pDoc.data() as Record<string, any>;
      productsBySlug.set(slug, p);
      const pIssues: string[] = [];

      if (!isValidId(slug)) pIssues.push(`slug অবৈধ অক্ষর/দৈর্ঘ্য: "${slug}"`);
      if (!isFinNum(p.price) || p.price < 0) pIssues.push(`price নাম্বার নয় বা ঋণাত্মক (type: ${typeof p.price}, val: ${String(p.price)})`);
      if (!isFinNum(p.max_per_user) || p.max_per_user < 1) {
        pIssues.push(`max_per_user নাম্বার >= 1 নয় (type: ${typeof p.max_per_user}, val: ${String(p.max_per_user)})`);
      } else if (!Number.isInteger(p.max_per_user)) {
        pIssues.push(`max_per_user পূর্ণসংখ্যা নয় (${String(p.max_per_user)})`);
      }
      if (!isFinNum(p.cycle_days) || p.cycle_days < 1) {
        pIssues.push(`cycle_days নাম্বার >= 1 নয় (type: ${typeof p.cycle_days}, val: ${String(p.cycle_days)})`);
      }
      if (!isFinNum(p.daily_return) || p.daily_return < 0) {
        pIssues.push(`daily_return নাম্বার নয় বা ঋণাত্মক (type: ${typeof p.daily_return}, val: ${String(p.daily_return)})`);
      }
      if (!isFinNum(p.total_return) || p.total_return < 0) {
        pIssues.push(`total_return নাম্বার নয় (type: ${typeof p.total_return}, val: ${String(p.total_return)})`);
      }
      if (isFinNum(p.total_return) && isFinNum(p.daily_return) && isFinNum(p.cycle_days) && p.daily_return > 0) {
        const cap = p.daily_return * p.cycle_days + 0.02;
        if (p.total_return > cap) {
          pIssues.push(
            `total_return (${p.total_return}) > daily_return × cycle_days (${Math.round(p.daily_return * p.cycle_days * 100) / 100}) — /members/{uid} আপডেট আটকাবে!`
          );
        }
      }
      if (!('upload_bonus' in p) || !isFinNum(p.upload_bonus) || p.upload_bonus < 0) {
        pIssues.push(`upload_bonus অনুপস্থিত বা নাম্বার নয় (type: ${typeof p.upload_bonus}, val: ${String(p.upload_bonus)})`);
      }
      if (typeof p.name_bn !== 'string' || p.name_bn.length < 1 || p.name_bn.length > 160) {
        pIssues.push(`name_bn স্ট্রিং ১–১৬০ অক্ষরের মধ্যে নয়`);
      }
      if ('name_en' in p && (typeof p.name_en !== 'string' || p.name_en.length > 160)) {
        pIssues.push(`name_en স্ট্রিং <=১৬০ অক্ষরের মধ্যে নয়`);
      }
      if ('id' in p && !isFinNum(p.id)) {
        pIssues.push(`id নাম্বার নয় (type: ${typeof p.id})`);
      }

      if (pIssues.length > 0) {
        productIssueCount++;
        issues.push({
          scope: 'product',
          label: `পণ্য: ${slug}`,
          issues: pIssues,
        });
      }
    }

    // 2. Inspect every /members/{uid} and its /product_purchase_counts/{slug}
    for (const mDoc of membersSnap.docs) {
      const uid = mDoc.id;
      const m = mDoc.data() as Record<string, any>;
      const masked = maskPhoneToLast3(m.phone);
      const label = `সদস্য ${shortenUid(uid)}${masked ? ` (ফোন ${masked})` : ''}`;
      const mIssues: string[] = [];

      if (!isValidId(uid)) mIssues.push(`doc uid অবৈধ`);
      if (deletedIds.has(`del_uid_${uid}`)) mIssues.push(`deleted_members-এ del_uid_${shortenUid(uid)} আছে (কেনা ব্লক থাকবে)`);

      const missing = reqMemberKeys.filter((k) => !(k in m));
      if (missing.length > 0) mIssues.push(`অনুপস্থিত ঘর (hasAll): [${missing.join(', ')}]`);

      const extra = Object.keys(m).filter((k) => !allowedMemberKeys.has(k));
      if (extra.length > 0) mIssues.push(`বাড়তি অননুমোদিত ঘর (hasOnly): [${extra.join(', ')}]`);

      if (m.uid !== uid) mIssues.push(`uid ফিল্ড ডক আইডির সাথে মিলছে না`);
      if (typeof m.phone !== 'string' || !validPhoneRe.test(m.phone)) mIssues.push(`phone ফরম্যাট সঠিক নয়`);
      if (typeof m.member_code !== 'string' || !validIdRe.test(m.member_code) || m.member_code.length < 3 || m.member_code.length > 32) {
        mIssues.push(`member_code অবৈধ`);
      }
      if (typeof m.referral_code !== 'string' || !validIdRe.test(m.referral_code) || m.referral_code.length < 3 || m.referral_code.length > 32) {
        mIssues.push(`referral_code অবৈধ`);
      }
      if (typeof m.name !== 'string' || m.name.length < 2 || m.name.length > 120) {
        mIssues.push(`name দৈর্ঘ্য ২–১২০ অক্ষরের মধ্যে নয়`);
      }
      if (m.role !== 'member') mIssues.push(`role 'member' নয় (${String(m.role)})`);
      if (!['active', 'suspended'].includes(String(m.status))) mIssues.push(`status অবৈধ (${String(m.status)})`);

      for (const bk of [
        'wallet_balance', 'topup_wallet_balance', 'pending_amount',
        'received_amount', 'referral_bonus_total', 'product_bonus_total',
      ]) {
        if (bk in m && (!isFinNum(m[bk]) || m[bk] < 0 || m[bk] > 100000000)) {
          mIssues.push(`${bk} অবৈধ মান/টাইপ (type: ${typeof m[bk]}, val: ${String(m[bk])})`);
        }
      }
      if ('login_bonus_awarded' in m && typeof m.login_bonus_awarded !== 'boolean' && typeof m.login_bonus_awarded !== 'number') {
        mIssues.push(`login_bonus_awarded টাইপ bool/number নয় (${typeof m.login_bonus_awarded})`);
      }
      if ('referral_bonus_awarded' in m && typeof m.referral_bonus_awarded !== 'boolean' && typeof m.referral_bonus_awarded !== 'number') {
        mIssues.push(`referral_bonus_awarded টাইপ bool/number নয় (${typeof m.referral_bonus_awarded})`);
      }
      if ('createdAt' in m && !isTs(m.createdAt)) mIssues.push(`createdAt Firestore Timestamp নয় (type: ${typeof m.createdAt})`);
      if ('updatedAt' in m && !isTs(m.updatedAt)) mIssues.push(`updatedAt Firestore Timestamp নয় (type: ${typeof m.updatedAt})`);

      for (const idk of ['last_order_num', 'last_claim_order_num', 'last_weekly_claim_id', 'last_target_claim_id']) {
        if (idk in m && !isValidId(m[idk])) mIssues.push(`${idk} অবৈধ ID (${String(m[idk])})`);
      }

      if (mIssues.length > 0) {
        memberIssueCount++;
        issues.push({ scope: 'member', label, issues: mIssues });
      }

      // 3. Inspect /members/{uid}/product_purchase_counts/{slug}
      const cSnap = await getDocs(collection(db, 'members', uid, 'product_purchase_counts')).catch(() => null);
      if (cSnap) {
        for (const cd of cSnap.docs) {
          scannedCounters++;
          const slug = cd.id;
          const c = cd.data() as Record<string, any>;
          const cIssues: string[] = [];

          if (!isValidId(slug)) cIssues.push(`কাউন্টার slug অবৈধ: "${slug}"`);
          const cMissing = counterKeys.filter((k) => !(k in c));
          if (cMissing.length > 0) cIssues.push(`অনুপস্থিত ঘর: [${cMissing.join(', ')}]`);
          const cExtra = Object.keys(c).filter((k) => !allowedCounterKeys.has(k));
          if (cExtra.length > 0) cIssues.push(`বাড়তি ঘর: [${cExtra.join(', ')}]`);
          if (c.uid !== uid) cIssues.push(`uid মিলছে না`);
          if (c.product_slug !== slug) cIssues.push(`product_slug ডক আইডির সাথে মিলছে না`);
          if (typeof c.count !== 'number' || !Number.isInteger(c.count) || c.count < 1) {
            cIssues.push(`count পূর্ণসংখ্যা >= 1 নয় (type: ${typeof c.count}, val: ${String(c.count)})`);
          }
          if (!isValidId(c.last_order_num)) cIssues.push(`last_order_num অবৈধ (${String(c.last_order_num)})`);
          if (!isTs(c.updatedAt)) cIssues.push(`updatedAt Firestore Timestamp নয়`);
          const pData = productsBySlug.get(slug);
          if (!pData) {
            cIssues.push(`/products/${slug} ডকুমেন্ট পাওয়া যায়নি`);
          } else if (isFinNum(pData.max_per_user) && typeof c.count === 'number' && c.count >= pData.max_per_user) {
            cIssues.push(`সীমা পূর্ণ: count (${c.count}) >= max_per_user (${pData.max_per_user})`);
          }

          if (cIssues.length > 0) {
            counterIssueCount++;
            issues.push({
              scope: 'counter',
              label: `কাউন্টার ${shortenUid(uid)} / ${slug}`,
              issues: cIssues,
            });
          }
        }
      }
    }

    return {
      ok: true,
      scannedMembers: membersSnap.size,
      scannedProducts: productsSnap.size,
      scannedCounters,
      memberIssueCount,
      productIssueCount,
      counterIssueCount,
      issues,
    };
  } catch (err: any) {
    console.error('[FRUVELLA Order Rule Audit Error]', err);
    return {
      ok: false,
      error: err?.message || 'যাচাই ব্যর্থ হয়েছে।',
      scannedMembers: 0,
      scannedProducts: 0,
      scannedCounters: 0,
      memberIssueCount: 0,
      productIssueCount: 0,
      counterIssueCount: 0,
      issues: [],
    };
  }
}

export interface DoubleClaimTxEntry {
  txNumber: string;
  amount: number;
  timestampIso: string;
  bdDate: string;
  bdDateDisplay: string;
  bdTimeDisplay: string;
  bdFullDisplay: string;
}

export interface DoubleClaimAnomaly {
  anomalyKey: string;
  uid: string;
  memberPhone: string;
  memberName: string;
  orderNumber: string;
  productNameBn: string;
  dailyPayoutAmount: number;
  currentDaysClaimed: number;
  totalDays: number;
  bdDate: string;
  bdDateDisplay: string;
  reasonBn: string;
  claimCount: number;
  keptAmount: number;
  excessAmount: number;
  excessDays: number;
  txDetails: DoubleClaimTxEntry[];
  alreadyAdjusted: boolean;
  adjustedNow?: boolean;
  adjustmentTxId?: string;
}

export interface DoubleClaimAuditResult {
  ok: boolean;
  error?: string;
  scannedMembers: number;
  scannedOrders: number;
  scannedPayoutTxs: number;
  anomalyCount: number;
  unadjustedCount: number;
  alreadyAdjustedCount: number;
  totalExcessAmount: number;
  appliedCount: number;
  appliedExcessAmount: number;
  anomalies: DoubleClaimAnomaly[];
}

export function toBdDateKeyAdmin(ms: number): string {
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + 6 * 3600 * 1000).toISOString().slice(0, 10);
}

export function formatBdDateTimeEvidence(ms: number): {
  bdDate: string;
  bdDateDisplay: string;
  bdTimeDisplay: string;
  bdFullDisplay: string;
} {
  if (!Number.isFinite(ms)) {
    return {
      bdDate: '',
      bdDateDisplay: 'তারিখ অজানা',
      bdTimeDisplay: 'সময় অজানা',
      bdFullDisplay: 'তারিখ ও সময় অজানা',
    };
  }
  const bd = new Date(ms + 6 * 3600 * 1000);
  const y = bd.getUTCFullYear();
  const m = bd.getUTCMonth() + 1;
  const d = bd.getUTCDate();
  const h24 = bd.getUTCHours();
  const min = bd.getUTCMinutes();
  const sec = bd.getUTCSeconds();

  const bnDigits = (s: string | number) =>
    String(s).replace(/\d/g, (ch) => '০১২৩৪৫৬৭৮৯'[Number(ch)] || ch);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const bdDate = `${y}-${pad2(m)}-${pad2(d)}`;
  const monthNamesBn = [
    'জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন',
    'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর',
  ];
  const bdDateDisplay = `${bnDigits(d)} ${monthNamesBn[m - 1] || ''} ${bnDigits(y)} (${pad2(d)}/${pad2(m)}/${y})`;

  const periodBn =
    h24 < 6 ? 'ভোর' : h24 < 12 ? 'সকাল' : h24 < 15 ? 'দুপুর' : h24 < 18 ? 'বিকাল' : h24 < 20 ? 'সন্ধ্যা' : 'রাত';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const ampm = h24 < 12 ? 'AM' : 'PM';
  const bdTimeDisplay = `${periodBn} ${bnDigits(pad2(h12))}:${bnDigits(pad2(min))}:${bnDigits(pad2(sec))} (${pad2(h12)}:${pad2(min)}:${pad2(sec)} ${ampm} BDT)`;

  return {
    bdDate,
    bdDateDisplay,
    bdTimeDisplay,
    bdFullDisplay: `${bdDateDisplay} · ${bdTimeDisplay}`,
  };
}

export function parseTsMsAdmin(val: unknown): number {
  if (!val) return NaN;
  if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
  if (typeof (val as any)?.toDate === 'function') {
    const d = (val as any).toDate();
    return d instanceof Date && Number.isFinite(d.getTime()) ? d.getTime() : NaN;
  }
  if (typeof (val as any)?.seconds === 'number') {
    return (val as any).seconds * 1000 + Math.floor(((val as any).nanoseconds || 0) / 1e6);
  }
  if (typeof (val as any)?._seconds === 'number') {
    return (val as any)._seconds * 1000 + Math.floor(((val as any)._nanoseconds || 0) / 1e6);
  }
  if (typeof val === 'string') {
    const t = Date.parse(val);
    return Number.isFinite(t) ? t : NaN;
  }
  return NaN;
}

function sanitizeFirestoreIdAdmin(raw: string): string {
  return String(raw || '')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 120);
}

export interface DoubleClaimParsedTxInput {
  txNumber: string;
  uid: string;
  orderNumber: string;
  amount: number;
  tsMs: number;
}

/**
 * Pure detector used by both the live Admin audit scan and automated verification tests.
 * Strictly flags ONLY claims occurring on the EXACT SAME Bangladesh calendar date (UTC+6).
 * Consecutive Bangladesh dates (e.g., 2026-12-28 and 2026-12-29) are NEVER flagged as double-receives.
 */
export function detectSameBangladeshDayDoubleClaims(params: {
  payouts: DoubleClaimParsedTxInput[];
  memberMap: Map<string, Record<string, any>>;
  orderByUidAndNum: Map<string, Record<string, any>>;
  adjustedTxIds: Set<string>;
}): DoubleClaimAnomaly[] {
  const { payouts, memberMap, orderByUidAndNum, adjustedTxIds } = params;

  type EnrichedTx = DoubleClaimParsedTxInput & {
    timestampIso: string;
    bdDate: string;
    bdDateDisplay: string;
    bdTimeDisplay: string;
    bdFullDisplay: string;
  };

  const payoutsByUidAndOrder = new Map<string, EnrichedTx[]>();
  for (const p of payouts) {
    if (!p.uid || !p.orderNumber || !Number.isFinite(p.amount) || p.amount <= 0 || !Number.isFinite(p.tsMs)) {
      continue;
    }
    const fmt = formatBdDateTimeEvidence(p.tsMs);
    if (!fmt.bdDate) continue;
    const key = `${p.uid}::${p.orderNumber}`;
    const list = payoutsByUidAndOrder.get(key) || [];
    list.push({
      ...p,
      amount: Math.round(p.amount * 100) / 100,
      timestampIso: new Date(p.tsMs).toISOString(),
      ...fmt,
    });
    payoutsByUidAndOrder.set(key, list);
  }

  const anomalies: DoubleClaimAnomaly[] = [];
  for (const [uidOrderKey, rawList] of payoutsByUidAndOrder.entries()) {
    const [uid, orderNumber] = uidOrderKey.split('::');
    const mem = memberMap.get(uid) || {};
    const ord = orderByUidAndNum.get(uidOrderKey) || {};
    const sorted = [...rawList].sort((a, b) =>
      a.tsMs !== b.tsMs ? a.tsMs - b.tsMs : a.txNumber.localeCompare(b.txNumber)
    );

    const byBdDate = new Map<string, EnrichedTx[]>();
    for (const item of sorted) {
      const grp = byBdDate.get(item.bdDate) || [];
      grp.push(item);
      byBdDate.set(item.bdDate, grp);
    }

    for (const [bdDate, grp] of byBdDate.entries()) {
      if (grp.length <= 1) continue;
      const kept = grp[0];
      const extras = grp.slice(1);
      const excessAmount = Math.round(extras.reduce((s, x) => s + x.amount, 0) * 100) / 100;
      const adjTxId = sanitizeFirestoreIdAdmin(`ADJ_DBL_${uid}_${orderNumber}_${bdDate}`);
      const anomalyKey = `${uid}_${orderNumber}_${bdDate}`;
      anomalies.push({
        anomalyKey,
        uid,
        memberPhone: String(mem.phone || uid),
        memberName: String(mem.name || 'সদস্য'),
        orderNumber,
        productNameBn: String(ord.product_name_bn || orderNumber),
        dailyPayoutAmount: Number(ord.daily_payout_amount || kept.amount || 0),
        currentDaysClaimed: Number(ord.days_claimed || 0),
        totalDays: Number(ord.total_days || 1),
        bdDate,
        bdDateDisplay: kept.bdDateDisplay,
        reasonBn: `একই বাংলাদেশ তারিখ ${kept.bdDateDisplay}-এ মোট ${grp.length} বার রিসিভ হয়েছে (প্রথম বারের ৳${kept.amount} বৈধ, বাকি ${extras.length} বার বাড়তি ৳${excessAmount})।`,
        claimCount: grp.length,
        keptAmount: kept.amount,
        excessAmount,
        excessDays: extras.length,
        txDetails: grp.map((g) => ({
          txNumber: g.txNumber,
          amount: g.amount,
          timestampIso: g.timestampIso,
          bdDate: g.bdDate,
          bdDateDisplay: g.bdDateDisplay,
          bdTimeDisplay: g.bdTimeDisplay,
          bdFullDisplay: g.bdFullDisplay,
        })),
        alreadyAdjusted: adjustedTxIds.has(adjTxId),
        adjustmentTxId: adjTxId,
      });
    }
  }

  anomalies.sort((a, b) => (a.bdDate < b.bdDate ? 1 : a.bdDate > b.bdDate ? -1 : a.orderNumber.localeCompare(b.orderNumber)));
  return anomalies;
}

/**
 * Audits live Firestore for duplicate daily_payout claims occurring on the EXACT SAME Bangladesh calendar date (UTC+6).
 * When apply is false (default), strictly READ-ONLY — modifies zero balances or documents.
 */
export async function auditAndFixDoubleDailyClaimsByAdmin(
  options: { apply?: boolean } = {}
): Promise<DoubleClaimAuditResult> {
  const apply = Boolean(options.apply);
  await authPersistenceReady;
  const adminUser = auth.currentUser;
  if (!adminUser || !(await verifyRegisteredAdminInFirestore(adminUser))) {
    return {
      ok: false,
      error: 'যাচাইয়ের জন্য নিবন্ধিত Firebase অ্যাডমিন সেশন প্রয়োজন।',
      scannedMembers: 0,
      scannedOrders: 0,
      scannedPayoutTxs: 0,
      anomalyCount: 0,
      unadjustedCount: 0,
      alreadyAdjustedCount: 0,
      totalExcessAmount: 0,
      appliedCount: 0,
      appliedExcessAmount: 0,
      anomalies: [],
    };
  }

  try {
    const [membersSnap, dailyPayoutSnap, adjSnap, globalOrdersSnap] = await Promise.all([
      getDocs(query(collection(db, 'members'), limit(2000))),
      getDocs(query(collection(db, 'transactions'), where('type', '==', 'daily_payout'), limit(5000))),
      getDocs(query(collection(db, 'transactions'), where('type', '==', 'double_claim_adjustment'), limit(2000))).catch(() => null),
      getDocs(query(collection(db, 'orders'), limit(5000))).catch(() => null),
    ]);

    const adjustedTxIds = new Set<string>();
    if (adjSnap) {
      for (const d of adjSnap.docs) adjustedTxIds.add(d.id);
    }

    const memberMap = new Map<string, Record<string, any>>();
    for (const md of membersSnap.docs) {
      memberMap.set(md.id, { uid: md.id, ...md.data() });
    }

    const orderByUidAndNum = new Map<string, Record<string, any>>();
    if (globalOrdersSnap) {
      for (const od of globalOrdersSnap.docs) {
        const d = od.data() as Record<string, any>;
        const uid = String(d.uid || '').trim();
        const orderNum = String(d.order_number || od.id).trim();
        if (uid && orderNum) {
          orderByUidAndNum.set(`${uid}::${orderNum}`, { ...d, docId: od.id });
        }
      }
    }

    const parsedPayouts: DoubleClaimParsedTxInput[] = [];
    const activeUids = new Set<string>();

    for (const td of dailyPayoutSnap.docs) {
      const d = td.data() as Record<string, any>;
      if (String(d.status || '') !== 'completed') continue;
      const uid = String(d.uid || '').trim();
      const orderNumber = String(d.reference_id || '').trim();
      const amount = Number(d.amount || 0);
      if (!uid || !orderNumber || !Number.isFinite(amount) || amount <= 0) continue;

      const ms1 = parseTsMsAdmin(d.createdAt);
      const ms2 = parseTsMsAdmin(d.created_at);
      const ms3 = parseTsMsAdmin(d.updatedAt);
      const tsMs = Number.isFinite(ms1) ? ms1 : Number.isFinite(ms2) ? ms2 : ms3;
      if (!Number.isFinite(tsMs)) continue;

      activeUids.add(uid);
      parsedPayouts.push({
        txNumber: String(d.tx_number || td.id),
        uid,
        orderNumber,
        amount,
        tsMs,
      });
    }

    // Fetch subcollection orders for all members with payouts or received/pending amounts
    const subOrderUids = Array.from(
      new Set([
        ...activeUids,
        ...membersSnap.docs
          .filter((d) => {
            const data = d.data();
            return Number(data.received_amount || 0) > 0 || Number(data.pending_amount || 0) > 0;
          })
          .map((d) => d.id),
      ])
    );
    let scannedOrders = orderByUidAndNum.size;
    for (let i = 0; i < subOrderUids.length; i += 20) {
      const chunk = subOrderUids.slice(i, i + 20);
      const snaps = await Promise.all(
        chunk.map((uid) => getDocs(collection(db, 'members', uid, 'orders')).catch(() => null))
      );
      for (let j = 0; j < chunk.length; j++) {
        const uid = chunk[j];
        const snap = snaps[j];
        if (!snap) continue;
        for (const od of snap.docs) {
          scannedOrders++;
          const d = od.data() as Record<string, any>;
          const orderNum = String(d.order_number || od.id).trim();
          const k = `${uid}::${orderNum}`;
          const prev = orderByUidAndNum.get(k);
          orderByUidAndNum.set(k, {
            ...(prev || {}),
            ...d,
            subDocId: od.id,
          });
        }
      }
    }

    const anomalies = detectSameBangladeshDayDoubleClaims({
      payouts: parsedPayouts,
      memberMap,
      orderByUidAndNum,
      adjustedTxIds,
    });

    let appliedCount = 0;
    let appliedExcessAmount = 0;

    if (apply) {
      for (const anom of anomalies) {
        if (anom.alreadyAdjusted || anom.excessAmount <= 0 || !anom.adjustmentTxId) continue;
        const adjTxRef = doc(db, 'transactions', anom.adjustmentTxId);
        const memRef = doc(db, 'members', anom.uid);
        const subOrdRef = doc(db, 'members', anom.uid, 'orders', anom.orderNumber);
        const topOrdRef = doc(db, 'orders', anom.orderNumber);
        const nowIso = new Date().toISOString();

        const txApplied = await runTransaction(db, async (tx) => {
          const [adjSnap, memSnap, subSnap, topSnap] = await Promise.all([
            tx.get(adjTxRef),
            tx.get(memRef),
            tx.get(subOrdRef),
            tx.get(topOrdRef),
          ]);
          if (adjSnap.exists() || !memSnap.exists()) return false;

          const mData = memSnap.data() as Record<string, any>;
          const curWallet = Number(mData.wallet_balance || 0);
          const curReceived = Number(mData.received_amount || 0);
          const curPending = Number(mData.pending_amount || 0);

          const ordData = (subSnap.exists() ? subSnap.data() : topSnap.exists() ? topSnap.data() : null) as Record<
            string,
            any
          > | null;
          const totalDays = Math.max(1, Number(ordData?.total_days || anom.totalDays || 1));
          const curDaysClaimed = Math.max(0, Math.floor(Number(ordData?.days_claimed || 0)));
          const nextDaysClaimed = Math.max(0, curDaysClaimed - anom.excessDays);
          const dailyAmt = Math.max(0, Number(ordData?.daily_payout_amount || anom.dailyPayoutAmount || 0));
          const maxRemainingPending = Math.max(0, Math.round((totalDays - nextDaysClaimed) * dailyAmt * 100) / 100);

          const nextWallet = Math.max(0, Math.round((curWallet - anom.excessAmount) * 100) / 100);
          const nextReceived = Math.max(0, Math.round((curReceived - anom.excessAmount) * 100) / 100);
          const nextPending = Math.min(
            maxRemainingPending,
            Math.max(0, Math.round((curPending + anom.excessAmount) * 100) / 100)
          );

          tx.update(memRef, {
            wallet_balance: nextWallet,
            received_amount: nextReceived,
            pending_amount: nextPending,
            updatedAt: serverTimestamp(),
          });

          if (ordData) {
            const firstKeptIso = anom.txDetails[0]?.timestampIso || nowIso;
            const firstKeptMs = Date.parse(firstKeptIso);
            const anchorCandidates = [
              Number(ordData.claim_anchor_ms || 0),
              ordData.claim_anchor_at ? Date.parse(String(ordData.claim_anchor_at)) : NaN,
              ordData.first_24h_ends_at ? Date.parse(String(ordData.first_24h_ends_at)) : NaN,
              ordData.ordered_at ? Date.parse(String(ordData.ordered_at)) + 24 * 3600 * 1000 : NaN,
            ].filter((v) => Number.isFinite(v) && v >= 1577836800000);
            const anchorMs = anchorCandidates.length > 0 ? anchorCandidates[0] : (Number.isFinite(firstKeptMs) ? firstKeptMs + 24 * 3600 * 1000 : Date.now() + 24 * 3600 * 1000);
            const refClaimMs = Number.isFinite(firstKeptMs) ? firstKeptMs : Date.now();
            const bdDayOf = (ms: number) => Math.floor((ms + 6 * 3600 * 1000) / 86_400_000);
            let slotMs = anchorMs;
            if (slotMs <= refClaimMs) {
              slotMs += Math.floor((refClaimMs - slotMs) / (24 * 3600 * 1000)) * 24 * 3600 * 1000;
            }
            while (slotMs <= refClaimMs || bdDayOf(slotMs) <= bdDayOf(refClaimMs)) {
              slotMs += 24 * 3600 * 1000;
            }
            const restoredNextWindowIso = new Date(slotMs).toISOString();
            const restoredSecondWindowIso = new Date(slotMs + 24 * 3600 * 1000).toISOString();

            const ordPatch: Record<string, any> = {
              days_claimed: nextDaysClaimed,
              claimed_at: firstKeptIso,
              updatedAt: serverTimestamp(),
            };
            if (nextDaysClaimed < totalDays && String(ordData.status) === 'completed') {
              ordPatch.status = 'waiting_24h';
              ordPatch.first_24h_ends_at = restoredNextWindowIso;
              ordPatch.second_24h_ends_at = restoredSecondWindowIso;
              ordPatch.payout_verified_at = null;
            }
            if (subSnap.exists()) tx.update(subOrdRef, ordPatch);
            if (topSnap.exists()) tx.update(topOrdRef, ordPatch);
          }

          tx.set(adjTxRef, {
            tx_number: anom.adjustmentTxId,
            uid: anom.uid,
            type: 'double_claim_adjustment',
            amount: -anom.excessAmount,
            balance_after: nextWallet,
            status: 'completed',
            reference_id: anom.orderNumber,
            description_bn: `ডবল রিসিভ সমন্বয় (ইতিহাস সংরক্ষিত): অর্ডার #${anom.orderNumber} (${anom.bdDate})-এ ${anom.claimCount} বার রিসিভ হওয়ায় ৳${anom.keptAmount} রেখে বাড়তি ৳${anom.excessAmount} সমন্বয় করা হয়েছে।`,
            created_at: nowIso,
            createdAt: serverTimestamp(),
          });

          const auditId = sanitizeFirestoreIdAdmin(`AUD_${anom.adjustmentTxId}`);
          tx.set(doc(db, 'audit_logs', auditId), {
            action: 'reconcile_double_daily_claim',
            actor_uid: adminUser.uid,
            target_uid: anom.uid,
            order_number: anom.orderNumber,
            bd_date: anom.bdDate,
            kept_amount: anom.keptAmount,
            excess_amount: anom.excessAmount,
            excess_days: anom.excessDays,
            wallet_before: curWallet,
            wallet_after: nextWallet,
            received_before: curReceived,
            received_after: nextReceived,
            tx_details: anom.txDetails,
            created_at: nowIso,
            createdAt: serverTimestamp(),
          });

          return true;
        });

        if (txApplied) {
          anom.adjustedNow = true;
          anom.alreadyAdjusted = true;
          appliedCount++;
          appliedExcessAmount = Math.round((appliedExcessAmount + anom.excessAmount) * 100) / 100;
        }
      }
    }

    const totalExcessAmount = Math.round(anomalies.reduce((s, a) => s + a.excessAmount, 0) * 100) / 100;
    const alreadyAdjustedCount = anomalies.filter((a) => a.alreadyAdjusted).length;
    const unadjustedCount = anomalies.length - alreadyAdjustedCount;

    return {
      ok: true,
      scannedMembers: membersSnap.size,
      scannedOrders,
      scannedPayoutTxs: dailyPayoutSnap.size,
      anomalyCount: anomalies.length,
      unadjustedCount,
      alreadyAdjustedCount,
      totalExcessAmount,
      appliedCount,
      appliedExcessAmount,
      anomalies,
    };
  } catch (err: any) {
    console.error('[FRUVELLA Double Claim Audit Error]', err);
    return {
      ok: false,
      error: err?.message || 'ডবল রিসিভ যাচাই ব্যর্থ হয়েছে।',
      scannedMembers: 0,
      scannedOrders: 0,
      scannedPayoutTxs: 0,
      anomalyCount: 0,
      unadjustedCount: 0,
      alreadyAdjustedCount: 0,
      totalExcessAmount: 0,
      appliedCount: 0,
      appliedExcessAmount: 0,
      anomalies: [],
    };
  }
}

export interface MissingPayoutCreditTxInput {
  txNumber: string;
  uid: string;
  orderNumber: string;
  amount: number;
  balanceAfter: number | null;
  tsMs: number;
}

export interface MissingPayoutCreditMemberInput {
  uid: string;
  memberName: string;
  memberPhone: string;
  walletBalance: number;
  receivedAmount: number;
}

export interface MissingPayoutCreditAdjustmentInput {
  txNumber: string;
  uid: string;
  amount: number;
}

export interface MissingPayoutCreditItem {
  uid: string;
  memberName: string;
  memberPhone: string;
  payoutTxCount: number;
  txPayoutTotal: number;
  doubleClaimAdjTotal: number;
  expectedReceived: number;
  currentReceived: number;
  currentWallet: number;
  missingAmount: number;
  flatBalanceTxNumbers: string[];
  fixTxId: string;
  alreadyCredited: boolean;
  creditedNow?: boolean;
}

export interface MissingPayoutCreditAuditResult {
  ok: boolean;
  error?: string;
  scannedMembers: number;
  scannedPayoutTxs: number;
  missingCount: number;
  pendingCreditCount: number;
  totalMissingAmount: number;
  appliedCount: number;
  appliedAmount: number;
  items: MissingPayoutCreditItem[];
}

export function detectMissingDailyPayoutCredits(params: {
  members: MissingPayoutCreditMemberInput[];
  payoutTxs: MissingPayoutCreditTxInput[];
  doubleClaimAdjustments: MissingPayoutCreditAdjustmentInput[];
  existingFixTxIds: Set<string>;
  flatBalanceTxNumbersByUid?: Map<string, string[]>;
}): MissingPayoutCreditItem[] {
  const round2Local = (n: number) => Math.round(n * 100) / 100;
  const payoutsByUid = new Map<string, { count: number; total: number }>();
  for (const tx of params.payoutTxs) {
    if (!tx.uid || !Number.isFinite(tx.amount) || tx.amount <= 0) continue;
    const prev = payoutsByUid.get(tx.uid) || { count: 0, total: 0 };
    payoutsByUid.set(tx.uid, {
      count: prev.count + 1,
      total: round2Local(prev.total + tx.amount),
    });
  }
  const adjByUid = new Map<string, number>();
  for (const adj of params.doubleClaimAdjustments) {
    if (!adj.uid || !Number.isFinite(adj.amount)) continue;
    const prev = adjByUid.get(adj.uid) || 0;
    adjByUid.set(adj.uid, round2Local(prev + Math.abs(adj.amount)));
  }

  const items: MissingPayoutCreditItem[] = [];
  for (const m of params.members) {
    const pInfo = payoutsByUid.get(m.uid);
    if (!pInfo || pInfo.count === 0 || pInfo.total <= 0) continue;
    const adjTotal = adjByUid.get(m.uid) || 0;
    const expectedReceived = Math.max(0, round2Local(pInfo.total - adjTotal));
    const curReceived = Math.max(0, round2Local(Number(m.receivedAmount || 0)));
    const curWallet = Math.max(0, round2Local(Number(m.walletBalance || 0)));
    const missingAmount = round2Local(expectedReceived - curReceived);
    if (missingAmount < 0.01) continue;

    const fixTxId = sanitizeFirestoreIdAdmin(`PAYFIX_${m.uid}_${Math.round(expectedReceived * 100)}`);
    items.push({
      uid: m.uid,
      memberName: m.memberName || 'অজানা সদস্য',
      memberPhone: m.memberPhone || '—',
      payoutTxCount: pInfo.count,
      txPayoutTotal: pInfo.total,
      doubleClaimAdjTotal: adjTotal,
      expectedReceived,
      currentReceived: curReceived,
      currentWallet: curWallet,
      missingAmount,
      flatBalanceTxNumbers: params.flatBalanceTxNumbersByUid?.get(m.uid) || [],
      fixTxId,
      alreadyCredited: params.existingFixTxIds.has(fixTxId),
    });
  }

  return items.sort((a, b) => b.missingAmount - a.missingAmount);
}

/**
 * Live Firestore audit & idempotent credit tool for daily_payout transactions
 * that were recorded without being added to member received_amount/wallet_balance.
 * Uses deterministic PAYFIX_{uid}_{expectedCents} transaction IDs inside runTransaction
 * so already-credited members can never be double-paid.
 */
export async function auditAndFixMissingDailyPayoutCreditsByAdmin(options?: {
  apply?: boolean;
}): Promise<MissingPayoutCreditAuditResult> {
  const apply = Boolean(options?.apply);
  const adminUser = auth.currentUser;
  if (!adminUser) {
    return {
      ok: false,
      error: 'অ্যাডমিন হিসেবে লগইন করুন।',
      scannedMembers: 0,
      scannedPayoutTxs: 0,
      missingCount: 0,
      pendingCreditCount: 0,
      totalMissingAmount: 0,
      appliedCount: 0,
      appliedAmount: 0,
      items: [],
    };
  }

  try {
    const [membersSnap, dailyPayoutSnap, adjSnap, fixSnap] = await Promise.all([
      getDocs(query(collection(db, 'members'), limit(2000))),
      getDocs(query(collection(db, 'transactions'), where('type', '==', 'daily_payout'), limit(5000))),
      getDocs(query(collection(db, 'transactions'), where('type', '==', 'double_claim_adjustment'), limit(2000))).catch(() => null),
      getDocs(query(collection(db, 'transactions'), where('type', '==', 'daily_payout_fix'), limit(2000))).catch(() => null),
    ]);

    const members: MissingPayoutCreditMemberInput[] = membersSnap.docs.map((d) => {
      const m = d.data() as Record<string, any>;
      return {
        uid: d.id,
        memberName: String(m.name || 'অজানা সদস্য'),
        memberPhone: String(m.phone || '—'),
        walletBalance: Number(m.wallet_balance || 0),
        receivedAmount: Number(m.received_amount || 0),
      };
    });

    const payoutTxs: MissingPayoutCreditTxInput[] = [];
    for (const td of dailyPayoutSnap.docs) {
      const d = td.data() as Record<string, any>;
      if (String(d.status || '') !== 'completed') continue;
      const uid = String(d.uid || '').trim();
      const amount = Number(d.amount || 0);
      if (!uid || !Number.isFinite(amount) || amount <= 0) continue;
      const ms1 = parseTsMsAdmin(d.createdAt);
      const ms2 = parseTsMsAdmin(d.created_at);
      const tsMs = Number.isFinite(ms1) ? ms1 : ms2;
      payoutTxs.push({
        txNumber: String(d.tx_number || td.id),
        uid,
        orderNumber: String(d.reference_id || ''),
        amount,
        balanceAfter:
          d.balance_after === null || d.balance_after === undefined || !Number.isFinite(Number(d.balance_after))
            ? null
            : Number(d.balance_after),
        tsMs: Number.isFinite(tsMs) ? tsMs : 0,
      });
    }

    const doubleClaimAdjustments: MissingPayoutCreditAdjustmentInput[] = [];
    if (adjSnap) {
      for (const ad of adjSnap.docs) {
        const d = ad.data() as Record<string, any>;
        const uid = String(d.uid || '').trim();
        const amount = Number(d.amount || 0);
        if (!uid || !Number.isFinite(amount)) continue;
        doubleClaimAdjustments.push({
          txNumber: String(d.tx_number || ad.id),
          uid,
          amount,
        });
      }
    }

    const existingFixTxIds = new Set<string>();
    if (fixSnap) {
      for (const fd of fixSnap.docs) {
        existingFixTxIds.add(fd.id);
      }
    }

    // Extra evidence: check sequential daily_payout transactions where balance_after did not increase
    const flatBalanceTxNumbersByUid = new Map<string, string[]>();
    const byUidSorted = new Map<string, MissingPayoutCreditTxInput[]>();
    for (const p of payoutTxs) {
      const list = byUidSorted.get(p.uid) || [];
      list.push(p);
      byUidSorted.set(p.uid, list);
    }
    for (const [uid, list] of byUidSorted.entries()) {
      list.sort((a, b) => a.tsMs - b.tsMs);
      const flats: string[] = [];
      for (let i = 1; i < list.length; i++) {
        const prev = list[i - 1];
        const cur = list[i];
        if (prev.balanceAfter !== null && cur.balanceAfter !== null && cur.balanceAfter <= prev.balanceAfter + 0.01) {
          flats.push(cur.txNumber);
        }
      }
      if (flats.length > 0) flatBalanceTxNumbersByUid.set(uid, flats);
    }

    const items = detectMissingDailyPayoutCredits({
      members,
      payoutTxs,
      doubleClaimAdjustments,
      existingFixTxIds,
      flatBalanceTxNumbersByUid,
    });

    let appliedCount = 0;
    let appliedAmount = 0;
    const round2Local = (n: number) => Math.round(n * 100) / 100;

    if (apply) {
      for (const item of items) {
        if (item.alreadyCredited || item.missingAmount < 0.01) continue;
        const memRef = doc(db, 'members', item.uid);
        const fixTxRef = doc(db, 'transactions', item.fixTxId);
        const nowIso = new Date().toISOString();

        const txApplied = await runTransaction(db, async (tx) => {
          const [fixDocSnap, memSnap] = await Promise.all([tx.get(fixTxRef), tx.get(memRef)]);
          if (fixDocSnap.exists() || !memSnap.exists()) return 0;

          const mData = memSnap.data() as Record<string, any>;
          const curWallet = Math.max(0, round2Local(Number(mData.wallet_balance || 0)));
          const curReceived = Math.max(0, round2Local(Number(mData.received_amount || 0)));
          const gap = round2Local(item.expectedReceived - curReceived);
          if (gap < 0.01) return 0;

          const nextWallet = round2Local(curWallet + gap);
          const nextReceived = round2Local(curReceived + gap);

          tx.update(memRef, {
            wallet_balance: nextWallet,
            received_amount: nextReceived,
            updatedAt: serverTimestamp(),
          });

          tx.set(fixTxRef, {
            tx_number: item.fixTxId,
            uid: item.uid,
            type: 'daily_payout_fix',
            amount: gap,
            balance_after: nextWallet,
            status: 'completed',
            reference_id: item.uid,
            description_bn: `বকেয়া দৈনিক আয় সমন্বয়: লেনদেন অনুযায়ী প্রাপ্য ৳${item.expectedReceived} হলেও প্রাপ্ত ৳${curReceived} থাকায় বাকি ৳${gap} ওয়ালেটে যুক্ত করা হয়েছে।`,
            created_at: nowIso,
            createdAt: serverTimestamp(),
          });

          const auditId = sanitizeFirestoreIdAdmin(`AUD_${item.fixTxId}`);
          tx.set(doc(db, 'audit_logs', auditId), {
            action: 'credit_missing_daily_payout',
            actor_uid: adminUser.uid,
            target_uid: item.uid,
            tx_payout_total: item.txPayoutTotal,
            double_claim_adj_total: item.doubleClaimAdjTotal,
            expected_received: item.expectedReceived,
            received_before: curReceived,
            received_after: nextReceived,
            wallet_before: curWallet,
            wallet_after: nextWallet,
            credited_amount: gap,
            flat_balance_txs: item.flatBalanceTxNumbers,
            created_at: nowIso,
            createdAt: serverTimestamp(),
          });

          return gap;
        });

        if (txApplied > 0) {
          item.creditedNow = true;
          item.alreadyCredited = true;
          appliedCount++;
          appliedAmount = round2Local(appliedAmount + txApplied);
        }
      }
    }

    const totalMissingAmount = round2Local(items.reduce((s, x) => s + x.missingAmount, 0));
    const pendingCreditCount = items.filter((x) => !x.alreadyCredited).length;

    return {
      ok: true,
      scannedMembers: membersSnap.size,
      scannedPayoutTxs: dailyPayoutSnap.size,
      missingCount: items.length,
      pendingCreditCount,
      totalMissingAmount,
      appliedCount,
      appliedAmount,
      items,
    };
  } catch (err: any) {
    console.error('[FRUVELLA Missing Payout Credit Audit Error]', err);
    return {
      ok: false,
      error: err?.message || 'বকেয়া আয় যাচাই ব্যর্থ হয়েছে।',
      scannedMembers: 0,
      scannedPayoutTxs: 0,
      missingCount: 0,
      pendingCreditCount: 0,
      totalMissingAmount: 0,
      appliedCount: 0,
      appliedAmount: 0,
      items: [],
    };
  }
}