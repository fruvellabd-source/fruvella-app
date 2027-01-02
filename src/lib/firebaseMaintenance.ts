import { doc, getDoc, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import { auth, authPersistenceReady, db, handleFirestoreError, OperationType } from '../firebase.ts';
import { isFirebaseAdminSessionEmail } from './firebaseAdminSync.ts';

export const DEFAULT_MAINTENANCE_MESSAGE =
  'সিস্টেম আপডেট ও রক্ষণাবেক্ষণ কাজ চলছে। অনুগ্রহ করে কিছুক্ষণ পর পুনরায় চেষ্টা করুন।';

export interface MaintenanceState {
  maintenance_mode: boolean;
  maintenance_message: string;
  hasRemoteDoc: boolean;
  loaded: boolean;
  readFailed?: boolean;
  error?: string;
}

const MAINT_DOC_PATH = 'public_config/maintenance';

export function subscribeMaintenanceState(
  onUpdate: (state: MaintenanceState) => void
): () => void {
  const ref = doc(db, 'public_config', 'maintenance');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onUpdate({
          maintenance_mode: false,
          maintenance_message: DEFAULT_MAINTENANCE_MESSAGE,
          hasRemoteDoc: false,
          loaded: true,
          readFailed: false,
        });
        return;
      }
      const data = snap.data() as Record<string, any>;
      onUpdate({
        maintenance_mode: data?.maintenance_mode === true,
        maintenance_message:
          String(data?.maintenance_message || DEFAULT_MAINTENANCE_MESSAGE).slice(0, 500) ||
          DEFAULT_MAINTENANCE_MESSAGE,
        hasRemoteDoc: true,
        loaded: true,
        readFailed: false,
      });
    },
    (err) => {
      console.warn('Firestore maintenance listener warning:', err?.message || err);
      onUpdate({
        maintenance_mode: false,
        maintenance_message: DEFAULT_MAINTENANCE_MESSAGE,
        hasRemoteDoc: false,
        loaded: true,
        readFailed: true,
        error: String(err?.message || 'মেইনটেন্যান্স অবস্থা যাচাই করা যায়নি।'),
      });
    }
  );
}

export async function fetchMaintenanceStateOnce(): Promise<MaintenanceState> {
  try {
    const snap = await getDoc(doc(db, 'public_config', 'maintenance'));
    if (!snap.exists()) {
      return {
        maintenance_mode: false,
        maintenance_message: DEFAULT_MAINTENANCE_MESSAGE,
        hasRemoteDoc: false,
        loaded: true,
        readFailed: false,
      };
    }
    const data = snap.data() as Record<string, any>;
    return {
      maintenance_mode: data?.maintenance_mode === true,
      maintenance_message:
        String(data?.maintenance_message || DEFAULT_MAINTENANCE_MESSAGE).slice(0, 500) ||
        DEFAULT_MAINTENANCE_MESSAGE,
      hasRemoteDoc: true,
      loaded: true,
      readFailed: false,
    };
  } catch (err: any) {
    return {
      maintenance_mode: false,
      maintenance_message: DEFAULT_MAINTENANCE_MESSAGE,
      hasRemoteDoc: false,
      loaded: true,
      readFailed: true,
      error: String(err?.message || 'মেইনটেন্যান্স অবস্থা যাচাই করা যায়নি।'),
    };
  }
}

let lastSyncedMaintFingerprint = '';

export async function syncMaintenanceModeToFirestore(
  enabled: boolean,
  message?: string,
  force = false
): Promise<boolean> {
  await authPersistenceReady;
  const user = auth.currentUser;
  if (!user || !isFirebaseAdminSessionEmail(user.email)) {
    return false;
  }

  const cleanMsg = String(message || DEFAULT_MAINTENANCE_MESSAGE)
    .trim()
    .slice(0, 500) || DEFAULT_MAINTENANCE_MESSAGE;
  const modeBool = Boolean(enabled);
  const fingerprint = `${modeBool}|${cleanMsg}`;

  if (!force && lastSyncedMaintFingerprint === fingerprint) {
    return true;
  }

  try {
    await setDoc(doc(db, 'public_config', 'maintenance'), {
      maintenance_mode: modeBool,
      maintenance_message: cleanMsg,
      updatedByUid: user.uid,
      updatedAt: serverTimestamp(),
    });
    lastSyncedMaintFingerprint = fingerprint;
    return true;
  } catch (err: any) {
    if (
      err?.code === 'permission-denied' ||
      String(err?.message || '').includes('insufficient permissions')
    ) {
      handleFirestoreError(err, OperationType.WRITE, MAINT_DOC_PATH);
    }
    return false;
  }
}
