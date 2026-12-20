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
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { auth, authPersistenceReady, db } from '../firebase.ts';
import type {
  OrderRecord,
  PaymentAccount,
  TopupRequest,
  TransactionRecord,
  UserProfile,
} from '../types.ts';

export function normalizeBdPhoneClient(raw: string): string | null {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.startsWith('8801') && digits.length === 13) return '0' + digits.slice(3);
  if (digits.startsWith('01') && digits.length === 11) return digits;
  if (digits.startsWith('1') && digits.length === 10) return '0' + digits;
  return null;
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

export async function isDeletedMemberInFirestore(
  uid?: string | null,
  phone?: string | null
): Promise<boolean> {
  try {
    const cleanUid = typeof uid === 'string' ? uid.trim() : '';
    if (cleanUid && VALID_ID_RE.test(cleanUid)) {
      const uidDelSnap = await getDoc(doc(db, 'deleted_members', `del_uid_${cleanUid}`)).catch(() => null);
      if (uidDelSnap?.exists()) return true;
    }

    const cleanPhone = phone ? normalizeBdPhoneClient(phone) : null;
    if (cleanPhone && VALID_PHONE_RE.test(cleanPhone)) {
      const phoneDelSnap = await getDoc(doc(db, 'deleted_members', `del_phone_${cleanPhone}`)).catch(() => null);
      if (phoneDelSnap?.exists()) {
        if (!cleanUid) return true;
        const delUid = String(phoneDelSnap.data()?.uid || '').trim();
        if (delUid && delUid === cleanUid) return true;
        const pIdxSnap = await getDoc(doc(db, 'phone_index', cleanPhone)).catch(() => null);
        if (!pIdxSnap?.exists() || String(pIdxSnap.data()?.uid || '') !== cleanUid) {
          return true;
        }
      }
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
const VALID_CODE_RE = /^[A-Z0-9_\-]+$/;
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
    base.referred_by_code = String(user.referred_by_code).trim().slice(0, 32);
  }
  if (user.legacy_member_id && String(user.legacy_member_id).trim()) {
    base.legacy_member_id = String(user.legacy_member_id).trim().slice(0, 64);
  }

  return base;
}

export async function registerFirebaseMember(
  phone: string,
  password: string
): Promise<{ user: FirebaseUser; uid: string; idToken: string; authEmail: string }> {
  await authPersistenceReady;
  const cleanPhone = normalizeBdPhoneClient(phone) || String(phone || '').replace(/\D/g, '');

  const [phoneIdxSnap, delPhoneSnap] = await Promise.all([
    VALID_PHONE_RE.test(cleanPhone) ? getDoc(doc(db, 'phone_index', cleanPhone)).catch(() => null) : null,
    VALID_PHONE_RE.test(cleanPhone)
      ? getDoc(doc(db, 'deleted_members', `del_phone_${cleanPhone}`)).catch(() => null)
      : null,
  ]);

  if (phoneIdxSnap?.exists()) {
    throw Object.assign(new Error('এই মোবাইল নম্বরে ইতিমধ্যে অ্যাকাউন্ট আছে।'), {
      code: 'fruvella/phone-in-use',
    });
  }

  // If this phone previously belonged to a deleted member, allocate a fresh auth email so a brand-new UID is created
  let chosenEmail = delPhoneSnap?.exists() ? toFreshMemberAuthEmail(cleanPhone) : toMemberAuthEmail(cleanPhone);
  try {
    const cred = await createUserWithEmailAndPassword(auth, chosenEmail, password);
    const idToken = await cred.user.getIdToken();
    return { user: cred.user, uid: cred.user.uid, idToken, authEmail: chosenEmail };
  } catch (err: any) {
    if (String(err?.code || '') === 'auth/email-already-in-use') {
      // phone_index does NOT exist for this phone, so retry once with a fresh auth email
      chosenEmail = toFreshMemberAuthEmail(cleanPhone);
      const cred = await createUserWithEmailAndPassword(auth, chosenEmail, password);
      const idToken = await cred.user.getIdToken();
      return { user: cred.user, uid: cred.user.uid, idToken, authEmail: chosenEmail };
    }
    throw err;
  }
}

export async function resolveMemberAuthEmail(phone: string, explicitEmail?: string | null): Promise<string> {
  if (explicitEmail && explicitEmail.includes('@')) {
    return explicitEmail.trim().toLowerCase();
  }
  const cleanPhone = normalizeBdPhoneClient(phone);
  if (cleanPhone && VALID_PHONE_RE.test(cleanPhone)) {
    const pIdxSnap = await getDoc(doc(db, 'phone_index', cleanPhone)).catch(() => null);
    const indexedEmail = pIdxSnap?.exists() ? String(pIdxSnap.data()?.auth_email || '').trim().toLowerCase() : '';
    if (indexedEmail && indexedEmail.includes('@')) {
      return indexedEmail;
    }
  }
  return toMemberAuthEmail(phone);
}

export async function signInFirebaseMember(
  phone: string,
  password: string,
  explicitEmail?: string | null
): Promise<{ uid: string | null; idToken: string | null; needsEnroll: boolean; deleted?: boolean }> {
  await authPersistenceReady;
  const cleanPhone = normalizeBdPhoneClient(phone) || String(phone || '').replace(/\D/g, '');
  const email = await resolveMemberAuthEmail(cleanPhone, explicitEmail);
  try {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    const isDeleted = await isDeletedMemberInFirestore(cred.user.uid, cleanPhone);
    if (isDeleted) {
      await signOut(auth).catch(() => {});
      return { uid: null, idToken: null, needsEnroll: false, deleted: true };
    }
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

export async function enrollLegacyFirebaseMember(
  phone: string,
  password: string
): Promise<{ uid: string; idToken: string; authEmail: string } | null> {
  await authPersistenceReady;
  const cleanPhone = normalizeBdPhoneClient(phone) || String(phone || '').replace(/\D/g, '');
  const delPhoneSnap = VALID_PHONE_RE.test(cleanPhone)
    ? await getDoc(doc(db, 'deleted_members', `del_phone_${cleanPhone}`)).catch(() => null)
    : null;
  let email = delPhoneSnap?.exists() ? toFreshMemberAuthEmail(cleanPhone) : toMemberAuthEmail(cleanPhone);
  try {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const idToken = await cred.user.getIdToken();
    return { uid: cred.user.uid, idToken, authEmail: email };
  } catch (err: any) {
    if (String(err?.code || '') === 'auth/email-already-in-use') {
      try {
        email = toFreshMemberAuthEmail(cleanPhone);
        const cred = await createUserWithEmailAndPassword(auth, email, password);
        const idToken = await cred.user.getIdToken();
        return { uid: cred.user.uid, idToken, authEmail: email };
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

export async function fetchMemberFromFirestore(uid: string): Promise<FirestoreMemberSnapshot | null> {
  if (!uid || !auth.currentUser) return null;
  const path = `members/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'members', uid));
    if (!snap.exists()) return null;
    const data = snap.data() as Record<string, any>;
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
  } catch (err: any) {
    console.warn(`Firestore member fetch skipped (${path}):`, err?.message || err);
    return null;
  }
}

export function subscribeMemberFromFirestore(
  uid: string,
  onUpdate: (member: FirestoreMemberSnapshot) => void,
  onDeleted?: () => void
): () => void {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return () => {};
  let sawExisting = false;
  let deletedNotified = false;
  try {
    return onSnapshot(
      doc(db, 'members', uid),
      (snap) => {
        if (!snap.exists()) {
          isDeletedMemberInFirestore(uid, null)
            .then((isDel) => {
              if ((isDel || sawExisting) && !deletedNotified) {
                deletedNotified = true;
                onDeleted?.();
              }
            })
            .catch(() => {});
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

export async function fetchOrdersFromFirestore(uid: string): Promise<OrderRecord[]> {
  if (!uid || !auth.currentUser) return [];
  const path = `members/${uid}/orders`;
  try {
    const q = query(collection(db, 'members', uid, 'orders'), limit(50));
    const snaps = await getDocs(q);
    return snaps.docs.map((d) => d.data() as unknown as OrderRecord);
  } catch (err: any) {
    console.warn(`Firestore orders fetch skipped (${path}):`, err?.message || err);
    return [];
  }
}

const lastMemberFingerprintMap = new Map<string, string>();
const lastOrderFingerprintMap = new Map<string, string>();

export async function syncMemberSnapshotToFirestore(
  uid: string,
  user: UserProfile,
  orders?: OrderRecord[]
): Promise<void> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return;
  if (user.role !== 'member') return;

  const payload = sanitizeMemberDocPayload(uid, user);
  if (!payload) return;

  // CRITICAL: Never restore or sync a deleted account (uid or deleted phone tombstone) back to Firestore!
  const deletedInList = await isDeletedMemberInFirestore(uid, payload.phone);
  if (deletedInList) {
    lastMemberFingerprintMap.delete(uid);
    for (const k of Array.from(lastOrderFingerprintMap.keys())) {
      if (k.startsWith(`${uid}:`)) lastOrderFingerprintMap.delete(k);
    }
    await signOutFirebaseMember();
    return;
  }

  const fingerprint = JSON.stringify([
    payload.member_code,
    payload.name,
    payload.status,
  ]);

  let memberDocReady = lastMemberFingerprintMap.get(uid) === fingerprint;
  const authEmail = String(auth.currentUser.email || '').trim().toLowerCase().slice(0, 160);

  if (lastMemberFingerprintMap.get(uid) !== fingerprint) {
    const memberRef = doc(db, 'members', uid);
    const phoneRef = doc(db, 'phone_index', payload.phone);
    let existingSnap;
    try {
      existingSnap = await getDoc(memberRef);
    } catch (err: any) {
      console.warn(`Firestore member get skipped (members/${uid}):`, err?.message || err);
      return;
    }

    if (!existingSnap.exists()) {
      const phoneSnap = await getDoc(phoneRef).catch(() => null);
      if (phoneSnap?.exists() && String(phoneSnap.data()?.uid || '') !== uid) {
        return;
      }
      try {
        const phoneDocData: Record<string, any> = {
          uid,
          phone: payload.phone,
          member_code: payload.member_code,
          status: 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (authEmail && authEmail.includes('@')) {
          phoneDocData.auth_email = authEmail;
        }
        const batch = writeBatch(db);
        batch.set(phoneRef, phoneDocData);
        batch.set(memberRef, {
          ...payload,
          status: 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
        lastMemberFingerprintMap.set(uid, fingerprint);
        memberDocReady = true;
      } catch (err: any) {
        console.warn(`Firestore member create mirror skipped (members/${uid}):`, err?.message || err);
        return;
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
      lastMemberFingerprintMap.set(uid, fingerprint);
      memberDocReady = true;
    }
  }

  if (!memberDocReady) return;

  // Ensure this member's unique referral code is indexed in member_referral_index so referral links always resolve
  try {
    const refIdxRef = doc(db, 'member_referral_index', payload.referral_code);
    const refIdxSnap = await getDoc(refIdxRef);
    if (!refIdxSnap.exists()) {
      await setDoc(refIdxRef, {
        uid,
        name: payload.name,
        member_code: payload.member_code,
        createdAt: serverTimestamp(),
      });
    }
  } catch (err: any) {
    console.warn(`Firestore referral index mirror skipped (${payload.referral_code}):`, err?.message || err);
  }

  if (Array.isArray(orders) && orders.length > 0) {
    for (const ord of orders.slice(0, 20)) {
      const orderNum = String(ord.order_number || '')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_\-]/g, '')
        .slice(0, 48);
      if (!orderNum || !VALID_CODE_RE.test(orderNum) || orderNum.length < 3) continue;

      const ordFp = `${ord.days_claimed}|${ord.status}`;
      const cacheKey = `${uid}:${orderNum}`;
      if (lastOrderFingerprintMap.get(cacheKey) === ordFp) continue;

      const ordRef = doc(db, 'members', uid, 'orders', orderNum);
      try {
        const ordSnap = await getDoc(ordRef);
        const rawIncomingStatus = String(ord.status || 'waiting_24h');
        const safeCreateStatus = ['pending', 'waiting_24h', 'claim_window_open', 'claim_pending_payout'].includes(rawIncomingStatus)
          ? rawIncomingStatus
          : 'pending';
        if (!ordSnap.exists()) {
          if (['cancelled', 'refunded', 'missed_window'].includes(rawIncomingStatus)) {
            continue;
          }
          await setDoc(ordRef, {
            uid,
            order_number: orderNum,
            product_id: Number(ord.product_id || 0),
            product_name_bn: String(ord.product_name_bn || 'FRUVELLA Product').slice(0, 160),
            product_price: Math.max(0, Number(ord.product_price || 0)),
            quantity: Math.max(1, Number(ord.quantity || 1)),
            total_amount: Math.max(0, Number(ord.total_amount || 0)),
            daily_payout_amount: Math.max(0, Number(ord.daily_payout_amount || 0)),
            total_days: Math.max(1, Number(ord.total_days || 1)),
            days_claimed: Math.max(0, Number(ord.days_claimed || 0)),
            status: safeCreateStatus,
            ordered_at: String(ord.ordered_at || new Date().toISOString()).slice(0, 64),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const prevData = ordSnap.data() || {};
          const prevStatus = String(prevData.status || 'waiting_24h');
          const prevDays = Math.max(0, Number(prevData.days_claimed || 0));
          const nextDays = Math.max(prevDays, Math.max(0, Number(ord.days_claimed || 0)));
          const statusRank: Record<string, number> = {
            pending: 1,
            waiting_24h: 2,
            claim_window_open: 3,
            claim_pending_payout: 4,
            completed: 5,
          };
          const canAdvanceStatus =
            !['completed', 'cancelled', 'refunded', 'paused', 'missed_window'].includes(prevStatus) &&
            !['cancelled', 'refunded', 'paused', 'missed_window'].includes(rawIncomingStatus) &&
            (statusRank[rawIncomingStatus] || 0) >= (statusRank[prevStatus] || 0);

          if (canAdvanceStatus && (rawIncomingStatus !== prevStatus || nextDays > prevDays)) {
            await updateDoc(ordRef, {
              days_claimed: nextDays,
              status: rawIncomingStatus,
              updatedAt: serverTimestamp(),
            });
          }
        }
        lastOrderFingerprintMap.set(cacheKey, ordFp);
      } catch (err: any) {
        console.warn(`Firestore order mirror skipped (members/${uid}/orders/${orderNum}):`, err?.message || err);
      }
    }
  }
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
    const batch = writeBatch(db);
    for (const d of existingSnap.docs) {
      if (d.id === docId) continue;
      const dData = d.data() as Record<string, any>;
      if (dData.method === method) {
        // Mirror SQLite behavior where saving a method replaces that method's saved number cleanly
        batch.delete(d.ref);
      } else if (dData.is_primary) {
        batch.update(d.ref, {
          is_primary: false,
          updated_at: nowIso,
          updatedAt: serverTimestamp(),
        });
      }
    }
    const targetRef = doc(db, 'payment_accounts', docId);
    batch.set(targetRef, {
      docId,
      uid,
      method,
      account_number: cleanNum,
      account_holder: cleanHolder,
      approval_status: 'approved',
      is_primary: account.is_primary === undefined ? true : Boolean(account.is_primary),
      updated_at: nowIso,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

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
    return snap.docs
      .map((d, i) => {
        const data = d.data() as Record<string, any>;
        return {
          id: i + 1,
          user_id: 1,
          method: (data.method === 'nagad' ? 'nagad' : 'bkash') as 'bkash' | 'nagad',
          account_holder: String(data.account_holder || ''),
          account_number: String(data.account_number || ''),
          approval_status: String(data.approval_status || 'approved'),
          is_primary: data.is_primary ? 1 : 0,
          updated_at:
            typeof data.updatedAt?.toDate === 'function'
              ? data.updatedAt.toDate().toISOString()
              : String(data.updated_at || new Date().toISOString()),
        } as PaymentAccount;
      })
      .sort((a, b) => {
        if (b.is_primary !== a.is_primary) return b.is_primary - a.is_primary;
        return a.updated_at < b.updated_at ? 1 : -1;
      });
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
  if (!cleanScreenshot) return;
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
          balance_after: Number(td.balance_after || 0),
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
