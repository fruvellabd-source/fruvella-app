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
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { auth, authPersistenceReady, db, handleFirestoreError, OperationType } from '../firebase.ts';
import type { MerchantEntry } from '../types.ts';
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
    const snap = await getDoc(doc(db, 'admin_registry', 'lock'));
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
  const lockRef = doc(db, 'admin_registry', 'lock');
  const primaryRef = doc(db, 'admin_registry', 'primary');
  const adminRef = doc(db, 'admins', uid);

  try {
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
      handleFirestoreError(err, OperationType.WRITE, 'admin_registry/lock');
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
    const snap = await getDoc(doc(db, 'admin_registry', 'primary'));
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
    const ref = doc(db, 'admin_registry', 'primary');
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
    if (err?.code === 'permission-denied' || String(err?.message || '').includes('insufficient permissions')) {
      handleFirestoreError(err, OperationType.WRITE, 'public_config/payment_channels');
    }
  }
}

export async function fetchPaymentChannelsFromFirestore(): Promise<FirestorePaymentChannelsPayload | null> {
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
