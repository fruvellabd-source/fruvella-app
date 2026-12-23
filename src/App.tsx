import React, { useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import { apiFetch, getCustomerToken, setCustomerToken } from './api.ts';
import { auth, authPersistenceReady } from './firebase.ts';
import {
  fetchMemberFromFirestore,
  fetchMemberPaymentAccountsFromFirestore,
  fetchMemberTopupsFromFirestore,
  fetchMemberTransactionsFromFirestore,
  fetchOrdersFromFirestore,
  isDeletedMemberInFirestore,
  signOutFirebaseMember,
  syncMemberSnapshotToFirestore,
} from './lib/firebaseMemberSync.ts';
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
  const [portalMode, setPortalMode] = useState<PortalMode>(getInitialPortalMode);
  const [customerUser, setCustomerUser] = useState<UserProfile | null>(null);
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
    }, 3500);

    const unsubscribe = subscribeAppVersionConfig(
      (cfg) => {
        if (!active) return;
        setAppVersionConfig(cfg);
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
    const minSplashTimer = setTimeout(() => {
      if (mounted) setSplashDone(true);
    }, 850);

    let settledInitial = false;
    let unsubscribeAuth = () => {};

    async function restoreSession(fbUser: import('firebase/auth').User | null) {
      try {
        if (fbUser) {
          const isDeleted = await isDeletedMemberInFirestore(fbUser.uid, null).catch(() => false);
          if (isDeleted) {
            setCustomerToken(null);
            await signOutFirebaseMember();
            return;
          }
        }

        const token = getCustomerToken();
        if (token) {
          try {
            const res = await apiFetch<{ user?: UserProfile; orders?: any[] }>('/api/me', {}, token);
            if (mounted && res.user && res.user.id > 0 && res.user.role === 'member') {
              let effectiveUser = res.user;
              if (fbUser) {
                const deletedByUidOrPhone = await isDeletedMemberInFirestore(
                  fbUser.uid,
                  res.user.phone,
                  res.user.created_at
                ).catch(() => false);
                if (deletedByUidOrPhone) {
                  setCustomerToken(null);
                  await signOutFirebaseMember();
                  return;
                }
                const [fsProfile, fsOrders, fsTopups, fsPaymentAccounts] = await Promise.all([
                  fetchMemberFromFirestore(fbUser.uid).catch(() => null),
                  fetchOrdersFromFirestore(fbUser.uid).catch(() => []),
                  fetchMemberTopupsFromFirestore(fbUser.uid).catch(() => []),
                  fetchMemberPaymentAccountsFromFirestore(fbUser.uid).catch(() => []),
                ]);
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
                } else {
                  syncMemberSnapshotToFirestore(fbUser.uid, effectiveUser).catch(() => {});
                }
              }
              setCustomerUser(effectiveUser);
              return;
            }
          } catch (err: any) {
            if (err && err.status === 401) {
              if (!fbUser) {
                setCustomerToken(null);
              } else {
                const fsStillExists = await fetchMemberFromFirestore(fbUser.uid).catch(() => null);
                if (!fsStillExists) {
                  setCustomerToken(null);
                  await signOutFirebaseMember();
                  return;
                }
              }
            }
          }
        }

        // If Firebase Auth holds a persisted member session, restore or rehydrate SQLite seamlessly (unless deleted)
        if (fbUser) {
          const firestoreProfile = await fetchMemberFromFirestore(fbUser.uid).catch(() => null);
          const deletedCheck = await isDeletedMemberInFirestore(
            fbUser.uid,
            firestoreProfile?.phone,
            firestoreProfile?.created_at
          ).catch(() => false);
          if (deletedCheck) {
            setCustomerToken(null);
            await signOutFirebaseMember();
            return;
          }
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
          try {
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
              setCustomerToken(restored.token);
              setCustomerUser(restored.user);
              if (!firestoreProfile) {
                syncMemberSnapshotToFirestore(fbUser.uid, restored.user).catch(() => {});
              }
              return;
            }
          } catch (sessErr: any) {
            if (sessErr && (sessErr.status === 401 || sessErr.status === 404)) {
              setCustomerToken(null);
              await signOutFirebaseMember();
              return;
            }
          }
        }

        // Fallback cookie check (e.g. HttpOnly cookie without local token)
        if (!token && !fbUser) {
          try {
            const cookieRes = await apiFetch<{ user?: UserProfile }>('/api/me', {}, undefined);
            if (mounted && cookieRes.user && cookieRes.user.id > 0 && cookieRes.user.role === 'member') {
              setCustomerUser(cookieRes.user);
            }
          } catch {
            // Not signed in yet
          }
        }
      } catch {
        // Keep any existing local state intact on transient network error
      } finally {
        if (mounted && !settledInitial) {
          settledInitial = true;
          setCheckingSession(false);
        }
      }
    }

    authPersistenceReady.finally(() => {
      if (!mounted) return;
      unsubscribeAuth = onAuthStateChanged(auth, (fbUser) => {
        if (!settledInitial) {
          restoreSession(fbUser);
        }
      });
    });

    return () => {
      mounted = false;
      clearTimeout(minSplashTimer);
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
              ফ্রুভেলা · নিরাপদ প্রিমিয়াম ফল প্ল্যাটফর্ম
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
          setCustomerToken(null);
          setSessionNotice(typeof reason === 'string' ? reason : '');
          setCustomerUser(null);
        }}
      />
    </>
  );
}
