import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserSessionPersistence,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
  inMemoryPersistence,
  setPersistence,
  type Auth,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

const app = initializeApp(firebaseConfig);
let dbInstance: Firestore;
try {
  // Auto-detect long-polling so restrictive proxies, iframes, and mobile carriers
  // do not stall WebChannel streams for 10s and drop into offline mode.
  dbInstance = initializeFirestore(
    app,
    {
      experimentalAutoDetectLongPolling: true,
      experimentalLongPollingOptions: {
        timeoutSeconds: 20,
      },
    },
    firebaseConfig.firestoreDatabaseId
  );
} catch {
  dbInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}
export const db = dbInstance;

let authInstance: Auth;
try {
  // Prefer browserLocalPersistence over indexedDBLocalPersistence to avoid DB_TIMEOUT (auth/internal-error)
  // on locked/slow mobile & Incognito IndexedDB instances while still reading any prior session cleanly.
  authInstance = initializeAuth(app, {
    persistence: [
      browserLocalPersistence,
      indexedDBLocalPersistence,
      browserSessionPersistence,
      inMemoryPersistence,
    ],
  });
} catch {
  authInstance = getAuth(app);
}
export const auth = authInstance;

export function isAuthDbTimeoutError(err: unknown): boolean {
  const code = String((err as any)?.code || '');
  const msg = String((err as any)?.message || err || '');
  return (
    /DB_TIMEOUT/i.test(msg) ||
    (code === 'auth/internal-error' && /DB|TIMEOUT|IndexedDB|storage|database/i.test(msg)) ||
    /IndexedDB.*(timeout|timed out|abort|unavailable|blocked|error)/i.test(msg)
  );
}

/**
 * Automatically retries Firebase Auth operations after switching persistence backends
 * if the browser's IndexedDB/storage hits DB_TIMEOUT (auth/internal-error).
 */
export async function withAuthPersistenceRetry<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    if (!isAuthDbTimeoutError(err)) throw err;
    const fallbacks = [browserLocalPersistence, browserSessionPersistence, inMemoryPersistence];
    let lastErr: unknown = err;
    for (const persistence of fallbacks) {
      try {
        await setPersistence(auth, persistence);
        await new Promise((r) => setTimeout(r, 150));
        return await operation();
      } catch (retryErr) {
        lastErr = retryErr;
        if (!isAuthDbTimeoutError(retryErr)) throw retryErr;
      }
    }
    throw lastErr;
  }
}

// Wait safely for initial Firebase Auth state hydration on refresh/cold start
// before any Firestore read/write or login-screen redirect runs.
export const authPersistenceReady: Promise<void> = auth.currentUser
  ? Promise.resolve()
  : Promise.race([
      auth.authStateReady().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 6000)),
    ]);

export async function waitForFirebaseAuthUser(timeoutMs = 5000): Promise<import('firebase/auth').User | null> {
  if (auth.currentUser) return auth.currentUser;
  await authPersistenceReady;
  if (auth.currentUser) return auth.currentUser;
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        unsub();
        resolve(auth.currentUser);
      }
    }, Math.max(500, timeoutMs));
    const unsub = auth.onAuthStateChanged((user) => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        unsub();
        resolve(user);
      }
    });
  });
}

async function testConnection() {
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    await authPersistenceReady;
    if (!auth.currentUser) return;
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
