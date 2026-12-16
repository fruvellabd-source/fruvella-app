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
  writeBatch,
} from 'firebase/firestore';
import { auth, authPersistenceReady, db } from '../firebase.ts';
import type { OrderRecord, UserProfile } from '../types.ts';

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
): Promise<{ user: FirebaseUser; uid: string; idToken: string }> {
  await authPersistenceReady;
  const email = toMemberAuthEmail(phone);
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  const idToken = await cred.user.getIdToken();
  return { user: cred.user, uid: cred.user.uid, idToken };
}

export async function signInFirebaseMember(
  phone: string,
  password: string
): Promise<{ uid: string | null; idToken: string | null; needsEnroll: boolean }> {
  await authPersistenceReady;
  const email = toMemberAuthEmail(phone);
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

export async function enrollLegacyFirebaseMember(
  phone: string,
  password: string
): Promise<{ uid: string; idToken: string } | null> {
  await authPersistenceReady;
  const email = toMemberAuthEmail(phone);
  try {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const idToken = await cred.user.getIdToken();
    return { uid: cred.user.uid, idToken };
  } catch {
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
  onUpdate: (member: FirestoreMemberSnapshot) => void
): () => void {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return () => {};
  try {
    return onSnapshot(
      doc(db, 'members', uid),
      (snap) => {
        if (!snap.exists()) return;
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

  const fingerprint = JSON.stringify([
    payload.member_code,
    payload.name,
    payload.status,
    payload.suspension_reason || '',
    payload.wallet_balance,
    payload.topup_wallet_balance,
    payload.pending_amount,
    payload.received_amount,
    payload.referral_bonus_total,
    payload.product_bonus_total,
    payload.login_bonus_awarded,
    payload.is_migrated,
    payload.migration_verified,
  ]);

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
      try {
        const batch = writeBatch(db);
        batch.set(phoneRef, {
          uid,
          phone: payload.phone,
          member_code: payload.member_code,
          status: 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.set(memberRef, {
          ...payload,
          status: 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
        lastMemberFingerprintMap.set(uid, fingerprint);
      } catch (err: any) {
        console.warn(`Firestore member create mirror skipped (members/${uid}):`, err?.message || err);
      }
    } else {
      const existingData = existingSnap.data();
      // Do not allow client write if Firestore doc is suspended and incoming tries active
      if (existingData?.status === 'suspended' && payload.status === 'active') {
        lastMemberFingerprintMap.set(uid, fingerprint);
      } else {
        const updateFields: Record<string, any> = {
          name: payload.name,
          status: payload.status,
          wallet_balance: payload.wallet_balance,
          topup_wallet_balance: payload.topup_wallet_balance,
          pending_amount: payload.pending_amount,
          received_amount: payload.received_amount,
          referral_bonus_total: payload.referral_bonus_total,
          product_bonus_total: payload.product_bonus_total,
          login_bonus_awarded: payload.login_bonus_awarded,
          is_migrated: payload.is_migrated,
          migration_verified: payload.migration_verified,
          updatedAt: serverTimestamp(),
        };
        if (payload.suspension_reason !== undefined) {
          updateFields.suspension_reason = payload.suspension_reason;
        }
        if (payload.legacy_member_id !== undefined) {
          updateFields.legacy_member_id = payload.legacy_member_id;
        }
        try {
          await updateDoc(memberRef, updateFields);
          lastMemberFingerprintMap.set(uid, fingerprint);
        } catch (err: any) {
          console.warn(`Firestore member update mirror skipped (members/${uid}):`, err?.message || err);
        }
      }
    }
  }

  // Ensure this member's unique referral code is indexed in member_referral_index so referral links always resolve
  try {
    const refIdxRef = doc(db, 'member_referral_index', payload.referral_code);
    const refIdxSnap = await getDoc(refIdxRef);
    if (!refIdxSnap.exists()) {
      await setDoc(refIdxRef, {
        uid,
        phone: payload.phone,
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
        if (!ordSnap.exists()) {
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
            status: ord.status || 'waiting_24h',
            ordered_at: String(ord.ordered_at || new Date().toISOString()).slice(0, 64),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else {
          const prevStatus = ordSnap.data()?.status;
          if (prevStatus !== 'completed' && prevStatus !== 'cancelled' && prevStatus !== 'refunded') {
            await updateDoc(ordRef, {
              days_claimed: Math.max(0, Number(ord.days_claimed || 0)),
              status: ord.status || 'waiting_24h',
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
