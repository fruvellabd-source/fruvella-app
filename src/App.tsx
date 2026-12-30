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
    let unsubscribeAuth = () => {};

    const minSplashTimer = setTimeout(() => {
      if (mounted) setSplashDone(true);
    }, 250);
    const sessionSafetyTimer = setTimeout(() => {
      if (mounted && !settledInitial) {
        settledInitial = true;
        setCheckingSession(false);
      }
    }, 1800);

    // If a cached member session exists locally, show the app immediately while verifying in background
    const earlyCachedProfile = getCachedMemberProfile<UserProfile>();
    const earlyToken = getCustomerToken();
    if (earlyCachedProfile && earlyCachedProfile.role === 'member' && earlyToken) {
      setCustomerUser(earlyCachedProfile);
      setCheckingSession(false);
      setSplashDone(true);
    }

    function snapshotToFallbackUser(
      uid: string,
      fsProfile: FirestoreMemberSnapshot | null,
      cachedProfile: UserProfile | null
    ): UserProfile | null {
      if (cachedProfile && cachedProfile.role === 'member') {
        if (!fsProfile) return cachedProfile;
        return {
          ...cachedProfile,
          firebase_uid: uid,
          name: fsProfile.name || cachedProfile.name,
          phone: fsProfile.phone || cachedProfile.phone,
          member_code: fsProfile.member_code || cachedProfile.member_code,
          status: fsProfile.status || cachedProfile.status,
          suspension_reason: fsProfile.suspension_reason ?? cachedProfile.suspension_reason,
          wallet_balance: Math.max(0, Number(fsProfile.wallet_balance ?? cachedProfile.wallet_balance ?? 0)),
          topup_wallet_balance: Math.max(0, Number(fsProfile.topup_wallet_balance ?? cachedProfile.topup_wallet_balance ?? 0)),
          pending_amount: Math.max(0, Number(fsProfile.pending_amount ?? cachedProfile.pending_amount ?? 0)),
          received_amount: Math.max(0, Number(fsProfile.received_amount ?? cachedProfile.received_amount ?? 0)),
          referral_bonus_total: Math.max(0, Number(fsProfile.referral_bonus_total ?? cachedProfile.referral_bonus_total ?? 0)),
          product_bonus_total: Math.max(0, Number(fsProfile.product_bonus_total ?? cachedProfile.product_bonus_total ?? 0)),
        };
      }
      if (!fsProfile) return null;
      return {
        id: 1,
        firebase_uid: uid,
        member_code: fsProfile.member_code || '',
        name: fsProfile.name || 'সদস্য',
        phone: fsProfile.phone || '',
        role: 'member',
        status: fsProfile.status || 'active',
        suspension_reason: fsProfile.suspension_reason ?? null,
        referral_code: fsProfile.referral_code || '',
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
        created_at: fsProfile.created_at || new Date().toISOString(),
      };
    }

    async function restoreSession(fbUser: import('firebase/auth').User | null) {
      if (restoringNow || isMemberRegistrationInProgress()) return;
      restoringNow = true;
      try {
        const cachedProfile = getCachedMemberProfile<UserProfile>();
        if (fbUser) {
          const isDeleted = await isDeletedMemberInFirestore(fbUser.uid, cachedProfile?.phone || null, cachedProfile?.created_at).catch(() => false);
          if (isMemberRegistrationInProgress()) return;
          if (isDeleted) {
            setCustomerToken(null);
            clearCachedMemberProfile();
            await signOutFirebaseMember();
            return;
          }
        }

        const token = getCustomerToken();
        if (token) {
          if (fbUser) {
            try {
              const res = await apiFetch<{ user?: UserProfile; orders?: any[] }>('/api/me', {}, token);
              if (mounted && res.user && res.user.id > 0 && res.user.role === 'member') {
                let effectiveUser = res.user;
                const alreadyCheckedSamePhone =
                  Boolean(cachedProfile?.phone) &&
                  cachedProfile?.phone === res.user.phone &&
                  cachedProfile?.created_at === res.user.created_at;
                if (!alreadyCheckedSamePhone) {
                  const deletedByUidOrPhone = await isDeletedMemberInFirestore(
                    fbUser.uid,
                    res.user.phone,
                    res.user.created_at
                  ).catch(() => false);
                  if (isMemberRegistrationInProgress()) return;
                  if (deletedByUidOrPhone) {
                    setCustomerToken(null);
                    clearCachedMemberProfile();
                    await signOutFirebaseMember();
                    return;
                  }
                }
                const [fsProfileRes, fsOrders, fsTopups, fsPaymentAccounts] = await Promise.all([
                  fetchMemberFromFirestoreDetailed(fbUser.uid),
                  fetchOrdersFromFirestore(fbUser.uid).catch(() => []),
                  fetchMemberTopupsFromFirestore(fbUser.uid).catch(() => []),
                  fetchMemberPaymentAccountsFromFirestore(fbUser.uid).catch(() => []),
                ]);
                const fsProfile = fsProfileRes.snapshot;
                if (fsProfile) {
                  effectiveUser = {
                    ...res.user,
                    name: fsProfile.name || res.user.name,
                    status: fsProfile.status,
                    suspension_reason: fsProfile.suspension_reason ?? res.user.suspension_reason,
                    wallet_balance: Math.max(0, Number(fsProfile.wallet_balance || 0)),
                    topup_wallet_balance: Math.max(0, Number(fsProfile.topup_wallet_balance || 0)),
                    pending_amount: Math.max(0, Number(fsProfile.pending_amount || 0)),
                    received_amount: Math.max(0, Number(fsProfile.received_amount || 0)),
                    referral_bonus_total: Math.max(0, Number(fsProfile.referral_bonus_total || 0)),
                    product_bonus_total: Math.max(0, Number(fsProfile.product_bonus_total || 0)),
                  };
                  const needsReconcile =
                    Math.abs(Number(res.user.wallet_balance || 0) - Number(fsProfile.wallet_balance || 0)) > 0.01 ||
                    Math.abs(Number(res.user.topup_wallet_balance || 0) - Number(fsProfile.topup_wallet_balance || 0)) > 0.01 ||
                    Math.abs(Number(res.user.pending_amount || 0) - Number(fsProfile.pending_amount || 0)) > 0.01 ||
                    Math.abs(Number(res.user.received_amount || 0) - Number(fsProfile.received_amount || 0)) > 0.01 ||
                    Math.abs(Number(res.user.referral_bonus_total || 0) - Number(fsProfile.referral_bonus_total || 0)) > 0.01 ||
                    Math.abs(Number(res.user.product_bonus_total || 0) - Number(fsProfile.product_bonus_total || 0)) > 0.01 ||
                    String(res.user.status) !== String(fsProfile.status) ||
                    fsTopups.some((t) => t.status !== 'pending');
                  if (needsReconcile) {
                    fbUser
                      .getIdToken()
                      .then((firebaseIdToken) =>
                        apiFetch(
                          '/api/auth/firebase-session',
                          {
                            method: 'POST',
                            body: JSON.stringify({
                              firebaseIdToken,
                              firestoreProfile: fsProfile,
                              firestoreOrders: fsOrders,
                              firestoreTopups: fsTopups,
                              firestorePaymentAccounts: fsPaymentAccounts,
                            }),
                          },
                          null
                        )
                      )
                      .catch(() => {});
                  }
                  void ensureMemberReferralTreeInFirestore(fbUser.uid, fsProfile).catch(() => {});
                } else if (cachedProfile && cachedProfile.phone === res.user.phone) {
                  // Preserve last known authoritative Firestore balances on transient read error
                  effectiveUser = {
                    ...res.user,
                    wallet_balance: Math.max(0, Number(cachedProfile.wallet_balance || 0)),
                    topup_wallet_balance: Math.max(0, Number(cachedProfile.topup_wallet_balance || 0)),
                    pending_amount: Math.max(0, Number(cachedProfile.pending_amount || 0)),
                    received_amount: Math.max(0, Number(cachedProfile.received_amount || 0)),
                    referral_bonus_total: Math.max(0, Number(cachedProfile.referral_bonus_total || 0)),
                    product_bonus_total: Math.max(0, Number(cachedProfile.product_bonus_total || 0)),
                  };
                }
                // Never auto-create a missing Firestore member doc from session restore polling
                saveCachedMemberProfile(effectiveUser);
                setCustomerUser(effectiveUser);
                return;
              }
            } catch (err: any) {
              if (err && err.status === 401) {
                const fsState = await fetchMemberFromFirestoreDetailed(fbUser.uid);
                if (isMemberRegistrationInProgress()) return;
                if (!fsState.errorCode && !fsState.exists) {
                  setCustomerToken(null);
                  clearCachedMemberProfile();
                  await signOutFirebaseMember();
                  return;
                }
              }
            }
          } else {
            // Firebase Auth is null right now (e.g., WebView evicted IndexedDB or slow hydration):
            // Validate long-lived HMAC server token without overwriting cached Firestore balances with stale SQLite!
            if (!token.startsWith('fb_direct_')) {
              try {
                const srvRes = await fetchServerSessionMe<{
                  user?: UserProfile;
                  firebaseCustomToken?: string;
                }>(token, { withFirebaseToken: true });
                if (mounted && srvRes.user && srvRes.user.id > 0 && srvRes.user.role === 'member') {
                  const keepCachedBalances =
                    cachedProfile &&
                    cachedProfile.role === 'member' &&
                    ((cachedProfile.firebase_uid && cachedProfile.firebase_uid === srvRes.user.firebase_uid) ||
                      (cachedProfile.phone && cachedProfile.phone === srvRes.user.phone));
                  const nextUser = keepCachedBalances
                    ? {
                        ...srvRes.user,
                        wallet_balance: cachedProfile.wallet_balance,
                        topup_wallet_balance: cachedProfile.topup_wallet_balance,
                        pending_amount: cachedProfile.pending_amount,
                        received_amount: cachedProfile.received_amount,
                        referral_bonus_total: cachedProfile.referral_bonus_total,
                        product_bonus_total: cachedProfile.product_bonus_total,
                      }
                    : srvRes.user;
                  setServerSessionActive(true);
                  saveCachedMemberProfile(nextUser);
                  if (srvRes.firebaseCustomToken) {
                    await Promise.race([
                      signInWithCustomToken(auth, srvRes.firebaseCustomToken).catch(() => {}),
                      new Promise<void>((r) => setTimeout(r, 3000)),
                    ]);
                  }
                  if (!mounted) return;
                  setCustomerUser(nextUser);
                  return;
                }
              } catch (srvErr: any) {
                if (srvErr && srvErr.status === 401) {
                  setCustomerToken(null);
                  clearCachedMemberProfile();
                } else if (mounted && cachedProfile) {
                  setCustomerUser(cachedProfile);
                  return;
                }
              }
            } else if (mounted && cachedProfile && typeof navigator !== 'undefined' && navigator.onLine === false) {
              setCustomerUser(cachedProfile);
              return;
            }
          }
        }

        // If Firebase Auth holds a persisted member session, restore or rehydrate SQLite seamlessly (unless deleted)
        if (fbUser) {
          const firestoreProfileRes = await fetchMemberFromFirestoreDetailed(fbUser.uid);
          const firestoreProfile = firestoreProfileRes.snapshot;
          const deletedCheck = await isDeletedMemberInFirestore(
            fbUser.uid,
            firestoreProfile?.phone ?? cachedProfile?.phone,
            firestoreProfile?.created_at ?? cachedProfile?.created_at
          ).catch(() => false);
          if (isMemberRegistrationInProgress()) return;
          if (deletedCheck) {
            setCustomerToken(null);
            clearCachedMemberProfile();
            await signOutFirebaseMember();
            return;
          }
          try {
            const [
              firebaseIdToken,
              firestoreOrders,
              firestorePaymentAccounts,
              firestoreTopups,
              firestoreTransactions,
            ] = await Promise.all([
              fbUser.getIdToken(),
              fetchOrdersFromFirestore(fbUser.uid).catch(() => []),
              fetchMemberPaymentAccountsFromFirestore(fbUser.uid).catch(() => []),
              fetchMemberTopupsFromFirestore(fbUser.uid).catch(() => []),
              fetchMemberTransactionsFromFirestore(fbUser.uid).catch(() => []),
            ]);
            const restored = await apiFetch<{ ok: boolean; token: string; user: UserProfile }>(
              '/api/auth/firebase-session',
              {
                method: 'POST',
                body: JSON.stringify({
                  firebaseIdToken,
                  firestoreProfile,
                  firestoreOrders,
                  firestorePaymentAccounts,
                  firestoreTopups,
                  firestoreTransactions,
                }),
              },
              null
            );
            if (mounted && restored.user && restored.user.role === 'member') {
              const authoritativeRestored = firestoreProfile
                ? {
                    ...restored.user,
                    name: firestoreProfile.name || restored.user.name,
                    status: firestoreProfile.status,
                    suspension_reason: firestoreProfile.suspension_reason ?? restored.user.suspension_reason,
                    wallet_balance: Math.max(0, Number(firestoreProfile.wallet_balance || 0)),
                    topup_wallet_balance: Math.max(0, Number(firestoreProfile.topup_wallet_balance || 0)),
                    pending_amount: Math.max(0, Number(firestoreProfile.pending_amount || 0)),
                    received_amount: Math.max(0, Number(firestoreProfile.received_amount || 0)),
                    referral_bonus_total: Math.max(0, Number(firestoreProfile.referral_bonus_total || 0)),
                    product_bonus_total: Math.max(0, Number(firestoreProfile.product_bonus_total || 0)),
                  }
                : cachedProfile && cachedProfile.phone === restored.user.phone
                ? {
                    ...restored.user,
                    wallet_balance: cachedProfile.wallet_balance,
                    topup_wallet_balance: cachedProfile.topup_wallet_balance,
                    pending_amount: cachedProfile.pending_amount,
                    received_amount: cachedProfile.received_amount,
                    referral_bonus_total: cachedProfile.referral_bonus_total,
                    product_bonus_total: cachedProfile.product_bonus_total,
                  }
                : restored.user;
              setCustomerToken(restored.token);
              saveCachedMemberProfile(authoritativeRestored);
              setCustomerUser(authoritativeRestored);
              // Never auto-create a missing Firestore member doc from session restore polling
              return;
            }
          } catch (sessErr: any) {
            if (isMemberRegistrationInProgress()) return;
            if (sessErr && (sessErr.status === 401 || sessErr.status === 404)) {
              setCustomerToken(null);
              clearCachedMemberProfile();
              await signOutFirebaseMember();
              return;
            }
          }

          // Network/offline fallback while Firebase user IS signed in — keep member logged in!
          const fallbackUser = snapshotToFallbackUser(fbUser.uid, firestoreProfile, cachedProfile);
          if (mounted && fallbackUser) {
            saveCachedMemberProfile(fallbackUser);
            setCustomerUser(fallbackUser);
            return;
          }
        }

        // Fallback cookie check (e.g. HttpOnly cookie without local token or Firebase Auth)
        if (!token && !fbUser) {
          try {
            const cookieRes = await fetchServerSessionMe<{
              user?: UserProfile;
              firebaseCustomToken?: string;
            }>(null, { withFirebaseToken: true });
            if (mounted && cookieRes.user && cookieRes.user.id > 0 && cookieRes.user.role === 'member') {
              const keepCachedBalances =
                cachedProfile &&
                cachedProfile.role === 'member' &&
                ((cachedProfile.firebase_uid && cachedProfile.firebase_uid === cookieRes.user.firebase_uid) ||
                  (cachedProfile.phone && cachedProfile.phone === cookieRes.user.phone));
              const nextUser = keepCachedBalances
                ? {
                    ...cookieRes.user,
                    wallet_balance: cachedProfile.wallet_balance,
                    topup_wallet_balance: cachedProfile.topup_wallet_balance,
                    pending_amount: cachedProfile.pending_amount,
                    received_amount: cachedProfile.received_amount,
                    referral_bonus_total: cachedProfile.referral_bonus_total,
                    product_bonus_total: cachedProfile.product_bonus_total,
                  }
                : cookieRes.user;
              setServerSessionActive(true);
              saveCachedMemberProfile(nextUser);
              if (cookieRes.firebaseCustomToken) {
                await Promise.race([
                  signInWithCustomToken(auth, cookieRes.firebaseCustomToken).catch(() => {}),
                  new Promise<void>((r) => setTimeout(r, 3000)),
                ]);
              }
              if (!mounted) return;
              setCustomerUser(nextUser);
              return;
            }
          } catch {
            // Not signed in yet
          }
        }
      } catch {
        // Keep any existing local state intact on transient network error
      } finally {
        restoringNow = false;
        if (mounted && !settledInitial) {
          settledInitial = true;
          setCheckingSession(false);
        }
      }
    }

    authPersistenceReady.finally(() => {
      if (!mounted) return;
      unsubscribeAuth = onAuthStateChanged(auth, (fbUser) => {
        if (!isMemberRegistrationInProgress() && (!settledInitial || (fbUser && !customerUserRef.current))) {
          void restoreSession(fbUser);
        }
      });
    });

    return () => {
      mounted = false;
      clearTimeout(minSplashTimer);
      clearTimeout(sessionSafetyTimer);
      unsubscribeAuth();
    };
  }, [portalMode]);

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

  if (!customerUser) {
    return (
      <>
        <AppUpdatePrompt />
        <AuthViews
          initialInviteCode={inviteCode}
          initialError={sessionNotice}
          onAuthenticated={(user, token) => {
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
