import React, { useEffect, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithCustomToken } from 'firebase/auth';
import {
  apiFetch,
  clearCachedMemberProfile,
  fetchServerSessionMe,
  getCachedMemberProfile,
  getCustomerToken,
  saveCachedMemberProfile,
  setCustomerToken,
  setGuestSupportId,
  setServerSessionActive,
} from './api.ts';
import { auth, authPersistenceReady } from './firebase.ts';
import {
  ensureMemberReferralTreeInFirestore,
  fetchMemberFromFirestoreDetailed,
  fetchMemberPaymentAccountsFromFirestore,
  fetchMemberTopupsFromFirestore,
  fetchMemberTransactionsFromFirestore,
  fetchOrdersFromFirestore,
  type FirestoreMemberSnapshot,
  isDeletedMemberInFirestore,
  isMemberAuthTransitionInProgress,
  isMemberRegistrationInProgress,
  signOutFirebaseMember,
} from './lib/firebaseMemberSync.ts';
import { invalidateFirebaseReadCaches, warmPublicAiCaches } from './lib/firebaseBackend.ts';
import { UserProfile } from './types.ts';
import { AuthViews } from './components/AuthViews.tsx';
import { CustomerApp } from './components/CustomerApp.tsx';
import { AgentPortal } from './components/AgentPortal.tsx';
import { AppUpdatePrompt } from './components/AppUpdatePrompt.tsx';
import { ForceUpdateScreen } from './components/ForceUpdateScreen.tsx';
import {
  AppVersionConfig,
  shouldForceUpdate,
  subscribeAppVersionConfig,
} from './lib/forceUpdate.ts';
import { FruvellaAppleLogo, setBrandLogoUrl } from './components/FruitVisual.tsx';
import { LangProvider, useLang } from './lib/i18n.tsx';

type PortalMode = 'customer' | 'agent';

function isLegacyAdminQuery(): boolean {
  if (typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get('portal') === 'admin';
}

function getInitialPortalMode(): PortalMode {
  const params = new URLSearchParams(window.location.search);
  const p = params.get('portal');
  if (p === 'agent') return 'agent';
  return 'customer';
}

const PENDING_REF_STORAGE_KEY = 'fruvella_pending_ref';

function getInitialInviteCode(): string {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search);
  const fromUrl = (params.get('ref') || params.get('invite') || '').trim();
  if (fromUrl) {
    try {
      window.sessionStorage.setItem(PENDING_REF_STORAGE_KEY, fromUrl);
    } catch {
      // ignore storage errors
    }
    return fromUrl;
  }
  try {
    return (window.sessionStorage.getItem(PENDING_REF_STORAGE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export default function App() {
  return (
    <LangProvider>
      <AppContent />
    </LangProvider>
  );
}

function AppContent() {
  const { isBn } = useLang();
  const [portalMode, setPortalMode] = useState<PortalMode>(getInitialPortalMode);
  const [customerUser, setCustomerUser] = useState<UserProfile | null>(null);
  const customerUserRef = useRef<UserProfile | null>(null);
  customerUserRef.current = customerUser;
  const [checkingSession, setCheckingSession] = useState<boolean>(
    getInitialPortalMode() === 'customer'
  );
  const [splashDone, setSplashDone] = useState<boolean>(getInitialPortalMode() !== 'customer');
  const [inviteCode] = useState<string>(getInitialInviteCode);
  const [sessionNotice, setSessionNotice] = useState<string>('');
  const [sessionLoadError, setSessionLoadError] = useState<{ message: string; code?: string } | null>(null);
  const [sessionRetryTick, setSessionRetryTick] = useState(0);
  const [appVersionConfig, setAppVersionConfig] = useState<AppVersionConfig | null>(null);
  const [versionCheckDone, setVersionCheckDone] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    const safetyTimer = setTimeout(() => {
      if (active) setVersionCheckDone(true);
    }, 1200);

    const unsubscribe = subscribeAppVersionConfig(
      (cfg) => {
        if (!active) return;
        setAppVersionConfig(cfg);
        clearTimeout(safetyTimer);
        setVersionCheckDone(true);
      },
      () => {
        if (!active) return;
        clearTimeout(safetyTimer);
        setVersionCheckDone(true);
      }
    );

    return () => {
      active = false;
      clearTimeout(safetyTimer);
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (isLegacyAdminQuery()) {
      window.location.replace('/admin');
    }
  }, []);

  useEffect(() => {
    let active = true;
    warmPublicAiCaches();
    apiFetch<{ settings?: Record<string, string> }>('/api/config/live', {}, null)
      .then((cfg) => {
        if (active && cfg.settings) {
          setBrandLogoUrl(cfg.settings.custom_logo_url || '');
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [portalMode]);

  useEffect(() => {
    if (portalMode !== 'customer') {
      setCheckingSession(false);
      setSplashDone(true);
      return;
    }
    let mounted = true;
    let settledInitial = false;
    let restoringNow = false;
    let nullAuthConfirmTimer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribeAuth = () => {};

    const minSplashTimer = setTimeout(() => {
      if (mounted) setSplashDone(true);
    }, 250);
    // Allow generous time for slow mobile Firestore hydration & retries before revealing UI
    const sessionSafetyTimer = setTimeout(() => {
      if (mounted && !settledInitial && !restoringNow) {
        settledInitial = true;
        setCheckingSession(false);
      }
    }, 10000);

    function snapshotToUserProfile(
      uid: string,
      fsProfile: FirestoreMemberSnapshot | null,
      cachedProfile: UserProfile | null
    ): UserProfile | null {
      if (fsProfile) {
        return {
          id: cachedProfile?.id && cachedProfile.phone === fsProfile.phone ? cachedProfile.id : 1,
          firebase_uid: uid,
          member_code: fsProfile.member_code || cachedProfile?.member_code || '',
          name: fsProfile.name || cachedProfile?.name || 'সদস্য',
          phone: fsProfile.phone || cachedProfile?.phone || '',
          role: 'member',
          status: fsProfile.status || 'active',
          suspension_reason: fsProfile.suspension_reason ?? null,
          referral_code: fsProfile.referral_code || cachedProfile?.referral_code || '',
          referred_by_admin: fsProfile.referred_by_admin ? 1 : 0,
          referred_by_code: fsProfile.referred_by_code ?? null,
          wallet_balance: Math.max(0, Number(fsProfile.wallet_balance || 0)),
          topup_wallet_balance: Math.max(0, Number(fsProfile.topup_wallet_balance || 0)),
          pending_amount: Math.max(0, Number(fsProfile.pending_amount || 0)),
          received_amount: Math.max(0, Number(fsProfile.received_amount || 0)),
          referral_bonus_total: Math.max(0, Number(fsProfile.referral_bonus_total || 0)),
          product_bonus_total: Math.max(0, Number(fsProfile.product_bonus_total || 0)),
          login_bonus_awarded: fsProfile.login_bonus_awarded ? 1 : 0,
          is_migrated: fsProfile.is_migrated ? 1 : 0,
          legacy_member_id: fsProfile.legacy_member_id ?? null,
          migration_verified: fsProfile.migration_verified ? 1 : 0,
          created_at: fsProfile.created_at || cachedProfile?.created_at || new Date().toISOString(),
        };
      }
      // Only reuse cached profile belonging to the EXACT same authenticated Firebase UID
      if (cachedProfile && cachedProfile.role === 'member' && cachedProfile.firebase_uid === uid) {
        return cachedProfile;
      }
      return null;
    }

    async function restoreSession(fbUser: import('firebase/auth').User | null) {
      if (restoringNow || isMemberRegistrationInProgress() || isMemberAuthTransitionInProgress()) return;
      restoringNow = true;
      try {
        const cachedProfile = getCachedMemberProfile<UserProfile>();
        if (!fbUser) {
          // Wait for browser persistence hydration before declaring logged out
          await authPersistenceReady;
          fbUser = auth.currentUser;
        }
        if (isMemberRegistrationInProgress() || isMemberAuthTransitionInProgress()) return;

        if (fbUser) {
          const firestoreProfileRes = await fetchMemberFromFirestoreDetailed(fbUser.uid);
          if (isMemberRegistrationInProgress() || isMemberAuthTransitionInProgress()) return;
          const firestoreProfile = firestoreProfileRes.snapshot;
          const deletedCheck = await isDeletedMemberInFirestore(
            fbUser.uid,
            firestoreProfile?.phone ?? (cachedProfile?.firebase_uid === fbUser.uid ? cachedProfile.phone : null),
            firestoreProfile?.created_at ?? (cachedProfile?.firebase_uid === fbUser.uid ? cachedProfile.created_at : undefined)
          ).catch(() => false);
          if (isMemberRegistrationInProgress() || isMemberAuthTransitionInProgress()) return;
          if (deletedCheck) {
            setCustomerToken(null);
            clearCachedMemberProfile();
            await signOutFirebaseMember();
            if (mounted) {
              setSessionLoadError(null);
              setSessionNotice('এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।');
              setCustomerUser(null);
            }
            return;
          }

          const resolvedUser = snapshotToUserProfile(fbUser.uid, firestoreProfile, cachedProfile);
          if (mounted && resolvedUser) {
            setSessionLoadError(null);
            setServerSessionActive(false);
            setCustomerToken(`fb_direct_${fbUser.uid}`);
            saveCachedMemberProfile(resolvedUser);
            setCustomerUser(resolvedUser);
            if (firestoreProfile) {
              void ensureMemberReferralTreeInFirestore(fbUser.uid, firestoreProfile).catch(() => {});
            }
            return;
          }

          // Server-confirmed missing doc with no Firestore error
          if (!firestoreProfileRes.errorCode && !firestoreProfileRes.exists) {
            setCustomerToken(null);
            clearCachedMemberProfile();
            await signOutFirebaseMember().catch(() => {});
            if (mounted) {
              setSessionLoadError(null);
              setSessionNotice('আপনার সদস্য প্রোফাইল Firestore-এ পাওয়া যায়নি। অনুগ্রহ করে আবার লগইন করুন।');
              setCustomerUser(null);
            }
            return;
          }

          // Firestore read failed after retries (slow network / unavailable / permission-denied):
          // Do NOT sign out or silently bounce to login — show the real error with Retry + Logout.
          if (mounted) {
            const code = firestoreProfileRes.errorCode || 'firestore/unavailable';
            const detail = firestoreProfileRes.errorMessage || '';
            setSessionLoadError({
              code,
              message:
                code === 'permission-denied'
                  ? `Firestore প্রোফাইল পড়ার অনুমতি পাওয়া যায়নি (${code})। অনুগ্রহ করে আবার চেষ্টা করুন বা সাপোর্টে যোগাযোগ করুন।`
                  : `সদস্য প্রোফাইল লোড করা যায়নি (${code})${detail ? `: ${detail}` : ''}। আপনার লগইন সেশন নিরাপদ আছে — আবার চেষ্টা করুন।`,
            });
          }
        } else {
          // Single source of truth: no Firebase Auth session after persistence hydration
          setServerSessionActive(false);
          setCustomerToken(null);
          clearCachedMemberProfile();
          if (mounted) {
            setSessionLoadError(null);
            setCustomerUser(null);
          }
        }
      } catch (err: any) {
        // Keep current authenticated state on transient errors when Firebase Auth still holds the user
        const cur = auth.currentUser;
        const cached = getCachedMemberProfile<UserProfile>();
        if (mounted && cur && cached && cached.role === 'member' && cached.firebase_uid === cur.uid) {
          setSessionLoadError(null);
          setCustomerUser(cached);
        } else if (mounted && cur) {
          setSessionLoadError({
            code: String(err?.code || 'firestore/error'),
            message: `প্রোফাইল লোডে সাময়িক সমস্যা হয়েছে: ${String(err?.message || 'আবার চেষ্টা করুন।')}`,
          });
        }
      } finally {
        restoringNow = false;
        if (mounted && !settledInitial) {
          settledInitial = true;
          setCheckingSession(false);
        }
      }
    }

    // Subscribe IMMEDIATELY on mount so Firebase Auth persistence hydration is never missed
    unsubscribeAuth = onAuthStateChanged(auth, (fbUser) => {
      if (nullAuthConfirmTimer) {
        clearTimeout(nullAuthConfirmTimer);
        nullAuthConfirmTimer = null;
      }
      if (isMemberRegistrationInProgress() || isMemberAuthTransitionInProgress()) return;
      if (fbUser && (!settledInitial || !customerUserRef.current || customerUserRef.current.firebase_uid !== fbUser.uid)) {
        void restoreSession(fbUser);
      } else if (!fbUser && !settledInitial) {
        void restoreSession(null);
      } else if (!fbUser && customerUserRef.current) {
        // Do NOT instantly bounce active users on a transient null auth event; confirm first.
        nullAuthConfirmTimer = setTimeout(async () => {
          if (!mounted || isMemberRegistrationInProgress() || isMemberAuthTransitionInProgress()) return;
          await authPersistenceReady;
          if (!auth.currentUser && mounted && customerUserRef.current) {
            setCustomerToken(null);
            clearCachedMemberProfile();
            setSessionLoadError(null);
            setCustomerUser(null);
          }
        }, 700);
      }
    });

    if (sessionRetryTick > 0 && auth.currentUser) {
      setSessionLoadError(null);
      setCheckingSession(true);
      void restoreSession(auth.currentUser);
    }

    return () => {
      mounted = false;
      clearTimeout(minSplashTimer);
      clearTimeout(sessionSafetyTimer);
      if (nullAuthConfirmTimer) clearTimeout(nullAuthConfirmTimer);
      unsubscribeAuth();
    };
  }, [portalMode, sessionRetryTick]);

  if (appVersionConfig && shouldForceUpdate(appVersionConfig)) {
    return <ForceUpdateScreen config={appVersionConfig} />;
  }

  if (portalMode === 'agent') {
    return <AgentPortal onBackToCustomer={() => setPortalMode('customer')} />;
  }

  if (checkingSession || !splashDone || !versionCheckDone) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-[#C8102E] via-[#9E0B22] to-[#0A0A0C] flex flex-col items-center justify-center p-6 text-white">
        <div className="flex flex-col items-center gap-4 animate-fade-in">
          <div className="p-2 rounded-[28px] bg-white/15 shadow-xl backdrop-blur-sm">
            <FruvellaAppleLogo size="xl" light />
          </div>
          <div className="text-center space-y-1">
            <h1 className="text-3xl font-display font-extrabold tracking-tight">FRUVELLA</h1>
            <p className="text-xs font-semibold text-amber-200 tracking-wide">
              {isBn ? 'ফ্রুভেলা · নিরাপদ প্রিমিয়াম ফল প্ল্যাটফর্ম' : 'FRUVELLA · Trusted Premium Fruit Platform'}
            </p>
          </div>
          <div className="w-7 h-7 border-3 border-amber-300 border-t-transparent rounded-full animate-spin mt-2" />
        </div>
      </div>
    );
  }

  if (!customerUser && sessionLoadError && auth.currentUser) {
    return (
      <div className="min-h-screen bg-gradient-to-b from-[#C8102E] via-[#9E0B22] to-[#0A0A0C] flex flex-col items-center justify-center p-6 text-white">
        <div className="w-full max-w-sm rounded-3xl bg-white text-slate-900 shadow-2xl p-6 space-y-4 text-center">
          <div className="mx-auto w-fit p-2 rounded-2xl bg-[#C8102E]/10">
            <FruvellaAppleLogo size="md" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-lg font-extrabold text-[#C8102E]">
              {isBn ? 'প্রোফাইল লোড করা যায়নি' : 'Could Not Load Profile'}
            </h2>
            <p className="text-xs text-slate-700 leading-relaxed break-words">
              {sessionLoadError.message}
            </p>
          </div>
          <div className="space-y-2 pt-1">
            <button
              type="button"
              onClick={() => setSessionRetryTick((n) => n + 1)}
              className="w-full py-3 rounded-full bg-[#C8102E] hover:bg-[#A50D26] text-white font-bold text-sm"
            >
              {isBn ? 'আবার চেষ্টা করুন' : 'Retry'}
            </button>
            <button
              type="button"
              onClick={() => {
                signOutFirebaseMember().catch(() => {});
                setCustomerToken(null);
                clearCachedMemberProfile();
                setSessionLoadError(null);
                setSessionNotice('');
                setCustomerUser(null);
              }}
              className="w-full py-2.5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs"
            >
              {isBn ? 'লগআউট' : 'Log Out'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!customerUser) {
    return (
      <>
        <AppUpdatePrompt />
        <AuthViews
          initialInviteCode={inviteCode}
          initialError={sessionNotice}
          onAuthenticated={(user, token) => {
            setSessionLoadError(null);
            setSessionNotice('');
            setCustomerToken(token);
            saveCachedMemberProfile(user);
            setCustomerUser(user);
          }}
        />
      </>
    );
  }

  return (
    <>
      <AppUpdatePrompt />
      <CustomerApp
        initialUser={customerUser}
        onLogout={(reason?: string) => {
          const currentToken = getCustomerToken();
          signOutFirebaseMember().catch(() => {});
          apiFetch('/api/auth/logout', { method: 'POST' }, currentToken).catch(() => {});
          setGuestSupportId(null);
          invalidateFirebaseReadCaches({ uid: 'all' });
          try {
            Object.keys(window.localStorage).forEach((k) => {
              if (
                k.startsWith('fruvella_support_cache_guest') ||
                k.startsWith('fruvella_support_outbox_guest') ||
                k === 'fruvella_support_cache_member_active' ||
                k === 'fruvella_support_outbox_member_active'
              ) {
                window.localStorage.removeItem(k);
              }
            });
          } catch {
            // ignore storage errors
          }
          setCustomerToken(null);
          clearCachedMemberProfile();
          setSessionNotice(typeof reason === 'string' ? reason : '');
          setCustomerUser(null);
        }}
      />
    </>
  );
}
