import React, { useEffect, useRef, useState } from 'react';
import {
  Smartphone,
  Lock,
  ShieldCheck,
  ArrowLeft,
  Info,
  Gift,
  RefreshCw,
  Headphones,
  Trash2,
} from 'lucide-react';
import { signInWithCustomToken } from 'firebase/auth';
import { auth } from '../firebase.ts';
import { apiFetch, resolveApiUrl, setCustomerToken } from '../api.ts';
import { generateClientCaptchaSync } from '../lib/scryptVerifier.ts';
import {
  beginMemberRegistration,
  cacheMemberAuthEmail,
  clearCachedMemberAuthEmail,
  endMemberRegistration,
  enrollLegacyFirebaseMember,
  ensureMemberReferralTreeInFirestore,
  fetchMemberFromFirestore,
  fetchMemberFromFirestoreDetailed,
  fetchOrdersFromFirestore,
  isDeletedMemberInFirestore,
  normalizeBdPhoneClient,
  normalizeFirebaseAuthErrorMessage,
  signInFirebaseMember,
  signOutFirebaseMember,
  syncMemberSnapshotToFirestoreDetailed,
} from '../lib/firebaseMemberSync.ts';
import { UserProfile } from '../types.ts';
import { FruvellaLogo, setBrandLogoUrl } from './FruitVisual.tsx';
import { SupportCenter } from './SupportCenter.tsx';
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  subscribeMaintenanceState,
  type MaintenanceState,
} from '../lib/firebaseMaintenance.ts';
import { OfflineBanner } from './OfflineBanner.tsx';
import { localizeMessage, useLang } from '../lib/i18n.tsx';
import { subscribeAppSettingsFromFirestore } from '../lib/firebaseCatalogSync.ts';
import { resolveEffectiveTelegramUrl } from '../lib/agentHandoffShared.ts';

export const SAVED_MEMBER_CREDS_KEY = 'fruvella_saved_member_creds';

export function readSavedMemberCreds(): { phone: string; password?: string; remember?: boolean } | null {
  try {
    const raw = localStorage.getItem(SAVED_MEMBER_CREDS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.phone === 'string' && parsed.phone.trim()) {
      const hasPassword = typeof parsed.password === 'string' && parsed.password.length > 0;
      const remember = parsed.remember === true || hasPassword;
      return {
        phone: parsed.phone,
        ...(hasPassword ? { password: parsed.password } : {}),
        remember,
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function saveMemberCreds(phone: string, password?: string) {
  try {
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone) return;
    if (typeof password === 'string' && password.length > 0) {
      localStorage.setItem(
        SAVED_MEMBER_CREDS_KEY,
        JSON.stringify({ phone: cleanPhone, password, remember: true })
      );
    } else {
      localStorage.setItem(SAVED_MEMBER_CREDS_KEY, JSON.stringify({ phone: cleanPhone, remember: false }));
    }
  } catch {
    // ignore storage errors
  }
}

export function clearSavedMemberCreds() {
  try {
    localStorage.removeItem(SAVED_MEMBER_CREDS_KEY);
  } catch {
    // ignore storage errors
  }
}

interface AuthViewsProps {
  initialInviteCode?: string;
  initialError?: string;
  onAuthenticated: (user: UserProfile, token: string) => void;
}

type AuthScreen = 'login' | 'register' | 'support_reset';

export function AuthViews({
  initialInviteCode = '',
  initialError = '',
  onAuthenticated,
}: AuthViewsProps) {
  // First screen matches Login layout (or Register directly if referral link is used)
  const [screen, setScreen] = useState<AuthScreen>(initialInviteCode ? 'register' : 'login');
  const { isBn } = useLang();
  const [infoOpen, setInfoOpen] = useState(false);

  // Login state — auto-fill saved phone & password only when user checked "Remember password"
  const savedInit = readSavedMemberCreds();
  const [loginPhone, setLoginPhone] = useState(savedInit?.phone || '');
  const [loginPassword, setLoginPassword] = useState(savedInit?.remember ? (savedInit?.password || '') : '');
  const [rememberPassword, setRememberPassword] = useState(Boolean(savedInit?.remember && savedInit?.password));
  const [hasSavedCreds, setHasSavedCreds] = useState(Boolean(savedInit?.phone || savedInit?.password));
  const [initialCaptcha] = useState(() => generateClientCaptchaSync());
  const [captchaToken, setCaptchaToken] = useState(initialCaptcha.token);
  const [captchaCode, setCaptchaCode] = useState(initialCaptcha.code);
  const [captchaInput, setCaptchaInput] = useState('');
  const [captchaLoading, setCaptchaLoading] = useState(false);
  const [captchaError, setCaptchaError] = useState('');
  const prefetchedServerCaptchaRef = useRef<{ token: string; code: string; fetchedAt: number } | null>(null);
  const captchaSyncAbortRef = useRef<AbortController | null>(null);
  const isMountedRef = useRef(true);

  // Register state (ZERO SMS OTP — Instant Active Login + ৳200 Login Bonus)
  const [regName, setRegName] = useState('');
  const [regPhone, setRegPhone] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [regInvite, setRegInvite] = useState(initialInviteCode);
  const [referralPreview, setReferralPreview] = useState<{
    checkedCode: string;
    valid: boolean;
    referrerName?: string;
    isAdminCode?: boolean;
  } | null>(null);
  const [supportInitialTab, setSupportInitialTab] = useState<'ai' | 'agent' | 'password'>('ai');
  const [supportReturnScreen, setSupportReturnScreen] = useState<'login' | 'register'>('login');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(initialError || '');
  const [successMsg, setSuccessMsg] = useState('');
  const [liveSettings, setLiveSettings] = useState<Record<string, string>>({});
  const [fbMaint, setFbMaint] = useState<MaintenanceState>({
    maintenance_mode: false,
    maintenance_message: DEFAULT_MAINTENANCE_MESSAGE,
    hasRemoteDoc: false,
    loaded: false,
  });

  useEffect(() => {
    if (initialError) {
      setError(initialError);
    }
  }, [initialError]);

  useEffect(() => {
    if (initialInviteCode) {
      setRegInvite(initialInviteCode);
      setScreen('register');
    }
  }, [initialInviteCode]);

  useEffect(() => {
    const clean = regInvite.trim().toUpperCase();
    if (clean.length < 3) {
      setReferralPreview(null);
      return;
    }
    const timer = setTimeout(() => {
      apiFetch<{ valid: boolean; referrerName?: string; label?: string; isAdminCode?: boolean }>(
        `/api/auth/referral-preview/${encodeURIComponent(clean)}`,
        {},
        null
      )
        .then((res) =>
          setReferralPreview({
            checkedCode: clean,
            valid: res.valid,
            referrerName: res.referrerName || res.label,
            isAdminCode: res.isAdminCode,
          })
        )
        .catch(() => setReferralPreview(null));
    }, 250);
    return () => clearTimeout(timer);
  }, [regInvite]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      captchaSyncAbortRef.current?.abort();
    };
  }, []);

  async function syncServerCaptchaInBackground() {
    captchaSyncAbortRef.current?.abort();
    const controller = new AbortController();
    captchaSyncAbortRef.current = controller;

    for (let attempt = 0; attempt < 3; attempt++) {
      if (!isMountedRef.current || controller.signal.aborted) return;
      if (attempt > 0) {
        await new Promise((r) => setTimeout(r, 1200 * attempt));
        if (!isMountedRef.current || controller.signal.aborted) return;
      }
      let attemptTimeout: ReturnType<typeof setTimeout> | null = null;
      try {
        const timeoutCtrl = new AbortController();
        const onOuterAbort = () => timeoutCtrl.abort();
        controller.signal.addEventListener('abort', onOuterAbort, { once: true });
        attemptTimeout = setTimeout(() => timeoutCtrl.abort(), 5000);
        const res = await fetch(resolveApiUrl('/api/auth/captcha'), {
          method: 'GET',
          credentials: 'include',
          signal: timeoutCtrl.signal,
          headers: { 'X-Requested-With': 'FRUVELLA' },
        });
        if (attemptTimeout) clearTimeout(attemptTimeout);
        controller.signal.removeEventListener('abort', onOuterAbort);
        if (!res.ok) continue;
        const data = (await res.json().catch(() => null)) as { token?: string; code?: string } | null;
        if (data?.token && data?.code && isMountedRef.current && !controller.signal.aborted) {
          prefetchedServerCaptchaRef.current = {
            token: data.token,
            code: data.code,
            fetchedAt: Date.now(),
          };
          setCaptchaToken((prev) => {
            if (!prev || prev.startsWith('loc_')) {
              setCaptchaCode(data.code!);
              return data.token!;
            }
            return prev;
          });
          return;
        }
      } catch {
        if (attemptTimeout) clearTimeout(attemptTimeout);
      }
    }
  }

  async function loadCaptcha() {
    const prefetched = prefetchedServerCaptchaRef.current;
    const isPrefetchedFresh = Boolean(prefetched && Date.now() - prefetched.fetchedAt < 3 * 60 * 1000);
    prefetchedServerCaptchaRef.current = null;
    if (isPrefetchedFresh && prefetched) {
      setCaptchaToken(prefetched.token);
      setCaptchaCode(prefetched.code);
      setCaptchaInput('');
      setCaptchaError('');
      setCaptchaLoading(false);
      void syncServerCaptchaInBackground();
      return;
    }

    setCaptchaLoading(true);
    setCaptchaError('');
    try {
      const timeoutCtrl = new AbortController();
      const timer = setTimeout(() => timeoutCtrl.abort(), 3500);
      const res = await fetch(resolveApiUrl('/api/auth/captcha'), {
        method: 'GET',
        credentials: 'include',
        signal: timeoutCtrl.signal,
        headers: { 'X-Requested-With': 'FRUVELLA' },
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as { token?: string; code?: string } | null;
        if (data?.token && data?.code && isMountedRef.current) {
          setCaptchaToken(data.token);
          setCaptchaCode(data.code);
          setCaptchaInput('');
          setCaptchaLoading(false);
          return;
        }
      }
    } catch {
      // Express server offline or sleeping — fall back to secret-free local visual captcha
    }

    const fallback = generateClientCaptchaSync();
    if (isMountedRef.current) {
      setCaptchaToken(fallback.token);
      setCaptchaCode(fallback.code);
      setCaptchaInput('');
      setCaptchaLoading(false);
    }
    void syncServerCaptchaInBackground();
  }

  useEffect(() => {
    const unsubMaint = subscribeMaintenanceState((st) => {
      setFbMaint(st);
    });
    const unsubSettings = subscribeAppSettingsFromFirestore((s) => {
      if (!s) return;
      setLiveSettings((prev) => ({ ...prev, ...s }));
      if (s.custom_logo_url !== undefined) {
        setBrandLogoUrl(s.custom_logo_url || '');
      }
    });
    apiFetch<{ settings?: Record<string, string> }>('/api/config/live', {}, null)
      .then((cfg) => {
        if (cfg.settings) {
          setLiveSettings(cfg.settings);
          setBrandLogoUrl(cfg.settings.custom_logo_url || '');
        }
      })
      .catch(() => {});
    return () => {
      unsubMaint();
      unsubSettings();
    };
  }, []);

  useEffect(() => {
    if (screen === 'support_reset') {
      apiFetch<{ settings?: Record<string, string> }>('/api/config/live', {}, null)
        .then((cfg) => {
          if (cfg.settings) {
            setLiveSettings(cfg.settings);
          }
        })
        .catch(() => {});
    }
    if (screen === 'login') {
      if (!captchaCode || !captchaToken) {
        loadCaptcha();
      } else {
        void syncServerCaptchaInBackground();
      }
      const saved = readSavedMemberCreds();
      if (saved && !loginPhone && !hasSavedCreds) {
        setLoginPhone(saved.phone);
        if (saved.remember && saved.password) {
          setLoginPassword(saved.password);
          setRememberPassword(true);
        }
        setHasSavedCreds(true);
      }
    }
  }, [screen]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    setLoading(true);
    try {
      const normPhone = normalizeBdPhoneClient(loginPhone);
      if (!normPhone || !loginPassword) {
        throw new Error('মোবাইল নম্বর এবং পাসওয়ার্ড দিন।');
      }
      if (!captchaToken || !captchaCode) {
        await loadCaptcha();
        throw new Error('ক্যাপচা কোড লোড হয়নি। অনুগ্রহ করে ক্যাপচা রিফ্রেশ করে আবার চেষ্টা করুন।');
      }
      if (!captchaInput.trim()) {
        throw new Error('ক্যাপচা কোডটি সঠিকভাবে লিখুন।');
      }

      // Attempt Firebase Auth sign-in first so UID + Cloud Firestore recovery are ready
      let fbRes: {
        uid: string | null;
        idToken: string | null;
        needsEnroll: boolean;
        deleted?: boolean;
        error?: string;
        authEmail?: string;
      } = {
        uid: null,
        idToken: null,
        needsEnroll: false,
      };
      let fbPreLoginErr: any = null;
      let firestoreProfile = null;
      let firestoreOrders: any[] = [];
      try {
        fbRes = await signInFirebaseMember(normPhone, loginPassword);
        if (fbRes.deleted) {
          throw new Error(
            fbRes.error || 'এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।'
          );
        }
        if (fbRes.uid) {
          [firestoreProfile, firestoreOrders] = await Promise.all([
            fetchMemberFromFirestore(fbRes.uid).catch(() => null),
            fetchOrdersFromFirestore(fbRes.uid).catch(() => []),
          ]);
        }
      } catch (fbErr: any) {
        if (fbRes.deleted) {
          throw fbErr;
        }
        fbPreLoginErr = fbErr;
        // Proceed cleanly to server verification; preserve fbPreLoginErr if Firebase session cannot establish
      }

      const res = await apiFetch<{
        token: string;
        user: UserProfile;
        firebaseAuthEmail?: string | null;
        firebaseCustomToken?: string | null;
      }>(
        '/api/auth/login',
        {
          method: 'POST',
          body: JSON.stringify({
            phone: loginPhone,
            password: loginPassword,
            captchaToken,
            captchaAnswer: captchaInput,
            firebaseIdToken: fbRes.idToken || undefined,
            firestoreProfile: firestoreProfile || undefined,
            firestoreOrders: firestoreOrders.length > 0 ? firestoreOrders : undefined,
          }),
        },
        null
      );

      if (res.user.role === 'member') {
        const targetPhone = res.user.phone || normPhone;
        let activeUid = fbRes.uid;
        let fbPostLoginErr: any = null;
        let enrolledCreatedUser: import('firebase/auth').User | null = null;

        // If pre-login sign-in matched a stale/legacy Auth account whose UID or email differs
        // from the authoritative server account, sign it out and re-authenticate with the authoritative account.
        const serverAuthEmail = String(res.firebaseAuthEmail || '').trim().toLowerCase();
        const uidMismatchesServer = Boolean(
          activeUid && res.user.firebase_uid && activeUid !== res.user.firebase_uid
        );
        const emailMismatchesMissingDoc = Boolean(
          activeUid &&
            !firestoreProfile &&
            serverAuthEmail &&
            String(fbRes.authEmail || '').trim().toLowerCase() !== serverAuthEmail
        );
        if (uidMismatchesServer || emailMismatchesMissingDoc) {
          await signOutFirebaseMember().catch(() => {});
          activeUid = null;
        }

        if (!activeUid && res.firebaseCustomToken) {
          try {
            const customCred = await signInWithCustomToken(auth, res.firebaseCustomToken);
            if (customCred?.user?.uid) {
              await customCred.user.getIdToken(true).catch(() => {});
              activeUid = customCred.user.uid;
              if (customCred.user.email) {
                cacheMemberAuthEmail(targetPhone, customCred.user.email);
              }
            }
          } catch (err: any) {
            fbPostLoginErr = err;
          }
        }

        if (!activeUid && serverAuthEmail) {
          try {
            const retryFb = await signInFirebaseMember(targetPhone, loginPassword, serverAuthEmail);
            if (retryFb.deleted) {
              throw new Error(
                retryFb.error || 'এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।'
              );
            }
            if (retryFb.uid) {
              activeUid = retryFb.uid;
            }
          } catch (err: any) {
            if (err?.message?.includes('ডিলিট করা হয়েছে')) {
              throw err;
            }
            fbPostLoginErr = err;
          }
        }

        if (!activeUid && !fbPreLoginErr && !res.user.firebase_uid) {
          const enrolled = await enrollLegacyFirebaseMember(targetPhone, loginPassword);
          if (enrolled) {
            activeUid = enrolled.uid;
            enrolledCreatedUser = enrolled.user;
            await apiFetch(
              '/api/auth/firebase-session',
              {
                method: 'POST',
                body: JSON.stringify({ firebaseIdToken: enrolled.idToken }),
              },
              null
            ).catch(() => {});
          }
        }

        if (!activeUid || !auth.currentUser) {
          if (!res.token || !res.user || fbRes.deleted) {
            throw new Error(
              fbPostLoginErr || fbPreLoginErr
                ? normalizeFirebaseAuthErrorMessage(fbPostLoginErr || fbPreLoginErr)
                : 'আপনার অ্যাকাউন্ট সেশন যাচাই করা যায়নি। পাসওয়ার্ড ভুলে গেলে "পাসওয়ার্ড ভুলে গেছেন?" থেকে নতুন পাসওয়ার্ড সেট করুন অথবা সাপোর্টে যোগাযোগ করুন।'
            );
          }
          // Express /api/auth/login succeeded (e.g. immediately after OTP password reset on Starter Tier without Admin SDK IAM).
          // Fall through using Express bearer + HttpOnly session cookie without blocking member access.
        } else {
          if (auth.currentUser.email) {
            cacheMemberAuthEmail(targetPhone, auth.currentUser.email);
          }

          // First read Firestore authoritatively — NEVER overwrite or recreate an existing/errored member doc with stale SQLite balances!
          let fetchRes = await fetchMemberFromFirestoreDetailed(activeUid);
          let syncRes: {
            ok: boolean;
            reason?: string;
            errorCode?: string;
            errorMessage?: string;
          } = { ok: true, reason: 'ok' };

          if (!fetchRes.snapshot && !fetchRes.errorCode && !fetchRes.exists) {
            const isDelBeforeCreate = await isDeletedMemberInFirestore(activeUid, targetPhone, res.user.created_at).catch(() => false);
            if (isDelBeforeCreate) {
              throw new Error('এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।');
            }
            // Safe recovery for stuck accounts created under older flows: syncMemberSnapshotToFirestoreDetailed
            // strictly sets all 6 balances to 0 on create and never overwrites existing docs.
            syncRes = await syncMemberSnapshotToFirestoreDetailed(activeUid, res.user, undefined, {
              signOutIfDeleted: false,
              forceVerifyDoc: true,
              allowCreate: true,
            });
            if (syncRes.reason === 'deleted') {
              throw new Error('এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।');
            }
            if (syncRes.ok) {
              fetchRes = await fetchMemberFromFirestoreDetailed(activeUid);
            }
          }

          if (!fetchRes.snapshot) {
            const isDel = await isDeletedMemberInFirestore(activeUid, targetPhone, res.user.created_at).catch(() => false);
            if (enrolledCreatedUser) {
              await enrolledCreatedUser.delete().catch(() => {});
            }
            if (isDel) {
              throw new Error('এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।');
            }
            if (enrolledCreatedUser) {
              throw new Error(
                'আপনার মোবাইল নম্বরটি ইতিমধ্যে মূল অ্যাকাউন্টের সাথে যুক্ত আছে, কিন্তু পাসওয়ার্ড মিলছে না। অনুগ্রহ করে "পাসওয়ার্ড ভুলে গেছেন?" থেকে পাসওয়ার্ড রিসেট করুন অথবা সাপোর্টে যোগাযোগ করুন।'
              );
            }
            const diagCode = fetchRes.errorCode || syncRes.errorCode || syncRes.reason || '';
            if (fetchRes.errorCode === 'permission-denied') {
              throw new Error(
                `সদস্য প্রোফাইল (members/${activeUid}) পড়ার অনুমতি পাওয়া যায়নি (${fetchRes.errorCode})। অনুগ্রহ করে আবার লগইন করুন অথবা সাপোর্টে যোগাযোগ করুন।`
              );
            }
            if (syncRes.reason === 'phone-index-conflict') {
              throw new Error(
                `এই মোবাইল নম্বরের প্রোফাইল অন্য একটি Firebase অ্যাকাউন্টের সাথে যুক্ত আছে (${diagCode})। অনুগ্রহ করে পাসওয়ার্ড রিসেট করুন অথবা সাপোর্টে যোগাযোগ করুন।`
              );
            }
            if (syncRes.errorCode === 'permission-denied') {
              throw new Error(
                `Firestore-এ সদস্য প্রোফাইল সংরক্ষণ/যাচাইয়ে অনুমতি মেলেনি (${syncRes.errorCode})। অনুগ্রহ করে সাপোর্টে যোগাযোগ করুন।`
              );
            }
            throw new Error(
              diagCode
                ? `সদস্য প্রোফাইল লোড করা যায়নি (${diagCode})। অনুগ্রহ করে ইন্টারনেট সংযোগ যাচাই করে আবার চেষ্টা করুন।`
                : 'সদস্য প্রোফাইল লোড করা যায়নি। অনুগ্রহ করে ইন্টারনেট সংযোগ যাচাই করে আবার চেষ্টা করুন।'
            );
          }

          // Always adopt authoritative Firestore financial fields over potentially stale Express SQLite values
          res.user = {
            ...res.user,
            firebase_uid: activeUid,
            name: fetchRes.snapshot.name || res.user.name,
            status: fetchRes.snapshot.status,
            suspension_reason: fetchRes.snapshot.suspension_reason ?? res.user.suspension_reason,
            wallet_balance: Math.max(0, Number(fetchRes.snapshot.wallet_balance || 0)),
            topup_wallet_balance: Math.max(0, Number(fetchRes.snapshot.topup_wallet_balance || 0)),
            pending_amount: Math.max(0, Number(fetchRes.snapshot.pending_amount || 0)),
            received_amount: Math.max(0, Number(fetchRes.snapshot.received_amount || 0)),
            referral_bonus_total: Math.max(0, Number(fetchRes.snapshot.referral_bonus_total || 0)),
            product_bonus_total: Math.max(0, Number(fetchRes.snapshot.product_bonus_total || 0)),
            login_bonus_awarded: fetchRes.snapshot.login_bonus_awarded ? 1 : 0,
          };
          void ensureMemberReferralTreeInFirestore(activeUid, fetchRes.snapshot).catch(() => {});
        }
      }

      if (rememberPassword) {
        saveMemberCreds(res.user.phone || loginPhone, loginPassword);
        setHasSavedCreds(true);
      } else {
        clearSavedMemberCreds();
        setHasSavedCreds(false);
      }
      setCustomerToken(res.token);
      onAuthenticated(res.user, res.token);
    } catch (err: any) {
      await signOutFirebaseMember().catch(() => {});
      setError(
        normalizeFirebaseAuthErrorMessage(
          err,
          'লগইন সম্পন্ন করা যায়নি। অনুগ্রহ করে মোবাইল নম্বর, পাসওয়ার্ড ও ক্যাপচা যাচাই করে আবার চেষ্টা করুন।'
        )
      );
      loadCaptcha();
    } finally {
      setLoading(false);
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    setLoading(true);
    let registrationGuardActive = false;
    try {
      const cleanName = regName.trim();
      const cleanPhone = normalizeBdPhoneClient(regPhone);
      const rawInviteInput = regInvite.trim();
      let cleanInvite = rawInviteInput.toUpperCase();
      if (rawInviteInput.includes('?') || /^https?:\/\//i.test(rawInviteInput)) {
        try {
          const parsedUrl = new URL(
            /^https?:\/\//i.test(rawInviteInput)
              ? rawInviteInput
              : `https://example.invalid/${rawInviteInput.replace(/^\//, '')}`
          );
          const refParam = (parsedUrl.searchParams.get('ref') || parsedUrl.searchParams.get('invite') || '').trim();
          if (refParam) cleanInvite = refParam.toUpperCase();
        } catch {
          // keep trimmed invite string
        }
      }

      if (cleanName.length < 2) {
        throw new Error('অনুগ্রহ করে আপনার সঠিক নাম লিখুন।');
      }
      if (!cleanPhone) {
        throw new Error('সঠিক ১১ সংখ্যার মোবাইল নম্বর দিন।');
      }
      if (!regPassword || regPassword.length < 6) {
        throw new Error('পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।');
      }
      if (!cleanInvite) {
        throw new Error('রেফার কোড দিতে হবে।');
      }

      // Check duplicate mobile number BEFORE registering
      const phoneCheck = await apiFetch<{ valid: boolean; exists: boolean; available?: boolean }>(
        `/api/auth/check-phone/${encodeURIComponent(cleanPhone)}`,
        {},
        null
      );
      if (phoneCheck.exists || phoneCheck.available === false) {
        throw new Error('এই মোবাইল নম্বরে ইতিমধ্যে অ্যাকাউন্ট আছে। একাধিক অ্যাকাউন্ট অনুমোদিত নয়।');
      }

      // Authoritative Firestore registration: creates Auth user, validates phone_index & referrer,
      // writes members/{uid} (strictly 0 on create), claims Action 6 login bonus, verifies read-back,
      // and links Level B/C/D team_members edges immediately.
      beginMemberRegistration();
      registrationGuardActive = true;
      const res = await apiFetch<{ token: string; user: UserProfile }>(
        '/api/auth/register',
        {
          method: 'POST',
          body: JSON.stringify({
            name: cleanName,
            phone: cleanPhone,
            password: regPassword,
            inviteCode: cleanInvite,
          }),
        },
        null
      );

      // Strictly confirm active Firebase session + persisted members/{uid} before entering the app
      const activeFbUser = auth.currentUser;
      const registeredUid = String(res.user?.firebase_uid || activeFbUser?.uid || '').trim();
      if (!activeFbUser || !registeredUid || activeFbUser.uid !== registeredUid) {
        throw new Error('রেজিস্ট্রেশনের পর লগইন সেশন নিশ্চিত করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।');
      }
      const verifyProfile = await fetchMemberFromFirestoreDetailed(activeFbUser.uid);
      if (!verifyProfile.snapshot) {
        const codeTag = verifyProfile.errorCode ? ` [${verifyProfile.errorCode}]` : '';
        throw new Error(`সদস্য প্রোফাইল Firestore-এ যাচাই করা যায়নি${codeTag}। অনুগ্রহ করে আবার চেষ্টা করুন।`);
      }
      if (activeFbUser.email) {
        cacheMemberAuthEmail(cleanPhone, activeFbUser.email);
      }

      // Adopt verified Firestore snapshot fields
      res.user = {
        ...res.user,
        firebase_uid: activeFbUser.uid,
        name: verifyProfile.snapshot.name || res.user.name,
        phone: verifyProfile.snapshot.phone || cleanPhone,
        member_code: verifyProfile.snapshot.member_code || res.user.member_code,
        referral_code: verifyProfile.snapshot.referral_code || res.user.referral_code,
        referred_by_code: verifyProfile.snapshot.referred_by_code ?? res.user.referred_by_code,
        wallet_balance: Math.max(0, Number(verifyProfile.snapshot.wallet_balance || 0)),
        topup_wallet_balance: Math.max(0, Number(verifyProfile.snapshot.topup_wallet_balance || 0)),
        pending_amount: Math.max(0, Number(verifyProfile.snapshot.pending_amount || 0)),
        received_amount: Math.max(0, Number(verifyProfile.snapshot.received_amount || 0)),
        referral_bonus_total: Math.max(0, Number(verifyProfile.snapshot.referral_bonus_total || 0)),
        product_bonus_total: Math.max(0, Number(verifyProfile.snapshot.product_bonus_total || 0)),
        login_bonus_awarded: verifyProfile.snapshot.login_bonus_awarded ? 1 : 0,
      };

      // Best-effort non-blocking referral tree ensure
      void ensureMemberReferralTreeInFirestore(activeFbUser.uid, verifyProfile.snapshot).catch(() => {});

      try {
        window.sessionStorage.removeItem('fruvella_pending_ref');
      } catch {
        // ignore storage errors
      }

      saveMemberCreds(res.user.phone || cleanPhone);
      setHasSavedCreds(true);
      setCustomerToken(res.token);
      onAuthenticated(res.user, res.token);
    } catch (err: any) {
      setError(normalizeFirebaseAuthErrorMessage(err, err?.message || 'রেজিস্ট্রেশন ব্যর্থ হয়েছে।'));
    } finally {
      if (registrationGuardActive) {
        endMemberRegistration();
      }
      setLoading(false);
    }
  }

  function handleClearSavedCreds() {
    clearCachedMemberAuthEmail(loginPhone);
    clearSavedMemberCreds();
    setLoginPhone('');
    setLoginPassword('');
    setRememberPassword(false);
    setHasSavedCreds(false);
    setSuccessMsg(
      isBn
        ? 'সংরক্ষিত তথ্য মুছে ফেলা হয়েছে। এখন অন্য আইডি দিয়ে লগইন করতে পারেন।'
        : 'Saved login info cleared. You can now log in with another ID.'
    );
  }

  if (screen === 'support_reset') {
    return (
      <div className="min-h-screen bg-slate-200/80 flex justify-center">
        <div className="w-full max-w-[460px] min-h-screen bg-gradient-to-br from-[#F0FDF4] via-[#FFFBEB] to-[#FEF3C7] p-3 flex flex-col justify-center shadow-2xl">
          <SupportCenter
            mode="guest"
            initialSubMode={supportInitialTab}
            appDownloadLink={liveSettings.app_download_link}
            telegramEnabled={
              String(liveSettings.telegram_enabled ?? 'false').trim().toLowerCase() === 'true'
            }
            telegramGroupLink={resolveEffectiveTelegramUrl(liveSettings)}
            defaultPhone=""
            onBackToLogin={(prefillPhone) => {
              if (prefillPhone) setLoginPhone(prefillPhone);
              setScreen(supportReturnScreen);
            }}
          />
        </div>
      </div>
    );
  }

  const maintenanceModeOn = fbMaint.hasRemoteDoc
    ? fbMaint.maintenance_mode
    : liveSettings.maintenance_mode === 'true';
  const maintenanceMessage = fbMaint.hasRemoteDoc
    ? fbMaint.maintenance_message
    : liveSettings.maintenance_message || fbMaint.maintenance_message;

  return (
    <div className="min-h-screen bg-slate-200/80 flex justify-center">
      <div className="w-full max-w-[460px] min-h-screen relative overflow-x-hidden flex flex-col justify-between bg-[#1F2421] shadow-2xl">
        {/* Atmospheric FRUVELLA backdrop matching reference layout */}
        <img
          src="/src/assets/images/fruvella_hero_banner_1796899496597.jpg"
          alt=""
          aria-hidden="true"
          className="absolute inset-0 w-full h-full object-cover opacity-45"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-black/55 via-black/45 to-black/75" />

        <div className="relative z-20 w-full">
          <OfflineBanner />
        </div>

        {/* Top info & language pill */}
        <header className="relative z-10 w-full px-4 pt-4 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setInfoOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white/95 text-slate-900 text-xs font-bold shadow-sm hover:bg-rose-50 transition-colors"
          >
            <Info className="w-3.5 h-3.5 text-[#C8102E]" />
            {isBn ? 'প্রয়োজনীয় তথ্য' : 'Guidelines'}
          </button>
        </header>

        {/* Main Centered Auth Card */}
        <main className="relative z-10 flex-1 w-full px-5 py-6 flex flex-col items-center justify-center">
          {infoOpen && (
            <div className="w-full mb-4 rounded-2xl bg-white border border-rose-200 p-4 space-y-2 text-xs text-slate-800 shadow-lg">
              <div className="flex items-center justify-between">
                <h2 className="font-bold text-[#C8102E]">
                  {isBn ? 'FRUVELLA ব্যবহারের নিয়ম ও নিরাপত্তা' : 'FRUVELLA Rules & Security'}
                </h2>
                <button
                  type="button"
                  onClick={() => setInfoOpen(false)}
                  className="font-bold text-[#C8102E] underline"
                >
                  {isBn ? 'বন্ধ করুন' : 'Close'}
                </button>
              </div>
              <ul className="space-y-1 list-disc pl-4 leading-relaxed">
                <li>
                  {isBn
                    ? 'একটি মোবাইল নম্বর দিয়ে কেবল একটিই FRUVELLA অ্যাকাউন্ট খোলা যায়।'
                    : 'Only one FRUVELLA account can be opened per mobile number.'}
                </li>
                <li>
                  {isBn
                    ? 'নতুন অ্যাকাউন্ট খোলার জন্য একটি বৈধ রেফার কোড বা রেফার লিংক আবশ্যক।'
                    : 'A valid referral code or referral link is required to create a new account.'}
                </li>
                <li>
                  {isBn
                    ? 'প্রথমবার নিবন্ধনে ২০০ টাকা প্রোমোশনাল বোনাস পাওয়া যায়।'
                    : 'New members receive a ৳200 promotional bonus upon first registration.'}
                </li>
                <li>
                  {isBn
                    ? 'ভুল পাসওয়ার্ডে অ্যাকাউন্ট কখনো বাতিল বা লক হয় না; পাসওয়ার্ড ভুলে গেলে লগইন পাতার গ্রাহক সেবা থেকে সহায়তা নিন।'
                    : 'Your account is never deleted or locked for wrong passwords. Use Customer Support on the login screen if you forget your password.'}
                </li>
              </ul>
            </div>
          )}

          {/* Centered FRUVELLA Brand Logo */}
          <div className="mb-6 text-center">
            <div className="inline-flex flex-col items-center">
              <FruvellaLogo size="lg" light />
            </div>
          </div>

          {/* LOGIN SCREEN */}
          {screen === 'login' && (
            <form onSubmit={handleLogin} noValidate className="w-full space-y-3.5">
              {error && (
                <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                  {localizeMessage(error, isBn)}
                </div>
              )}
              {successMsg && (
                <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-medium">
                  {localizeMessage(successMsg, isBn)}
                </div>
              )}

              {/* +880 Phone input */}
              <div className="flex items-center gap-2.5 bg-white rounded-full px-4 py-3 shadow-sm border border-slate-200 focus-within:ring-2 focus-within:ring-rose-300">
                <Smartphone className="w-5 h-5 text-slate-800 shrink-0" />
                <span className="text-sm font-bold text-slate-800 shrink-0">+ 880</span>
                <input
                  type="tel"
                  required
                  value={loginPhone}
                  onChange={(e) => setLoginPhone(e.target.value)}
                  placeholder={isBn ? '01XXXXXXXXX' : '1XXXXXXXXX'}
                  className="w-full bg-[#EFF4FF] rounded-lg px-2.5 py-1 text-sm font-mono-num text-slate-900 focus:outline-none"
                />
              </div>

              {/* Password input */}
              <div className="flex items-center gap-2.5 bg-white rounded-full px-4 py-3 shadow-sm border border-slate-200 focus-within:ring-2 focus-within:ring-rose-300">
                <Lock className="w-5 h-5 text-slate-800 shrink-0" />
                <input
                  type="password"
                  required
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder={isBn ? 'পাসওয়ার্ড দিন' : 'Password'}
                  className="w-full bg-[#EFF4FF] rounded-lg px-2.5 py-1 text-sm text-slate-900 focus:outline-none"
                />
              </div>

              {/* Captcha row */}
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 bg-white rounded-full pl-4 pr-2 py-2 shadow-sm border border-slate-200 focus-within:ring-2 focus-within:ring-rose-300">
                  <ShieldCheck className="w-5 h-5 text-slate-800 shrink-0" />
                  <input
                    type="text"
                    required
                    value={captchaInput}
                    onChange={(e) => setCaptchaInput(e.target.value)}
                    placeholder={isBn ? 'ক্যাপচা কোড' : 'Verification code'}
                    className="w-full bg-transparent text-sm font-mono-num text-slate-900 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={loadCaptcha}
                    title={isBn ? 'নতুন কোড নিন' : 'Get new code'}
                    className="relative shrink-0 inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-gradient-to-r from-slate-50 via-white to-emerald-50 border border-slate-200 text-emerald-700 font-mono-num font-extrabold tracking-widest text-base select-none overflow-hidden"
                  >
                    {captchaCode ? (
                      <span className="italic -skew-x-12 line-through decoration-rose-400/50">{captchaCode}</span>
                    ) : captchaLoading ? (
                      <span className="text-xs font-sans font-bold tracking-normal text-slate-500">
                        {isBn ? 'লোড...' : 'Loading'}
                      </span>
                    ) : (
                      <span className="text-xs font-sans font-bold tracking-normal text-[#C8102E]">
                        {isBn ? 'রিফ্রেশ' : 'Retry'}
                      </span>
                    )}
                    <RefreshCw
                      className={`w-3.5 h-3.5 text-[#C8102E] ${captchaLoading ? 'animate-spin' : ''}`}
                    />
                  </button>
                </div>
                {captchaError && !captchaCode && (
                  <p className="text-[11px] font-semibold text-amber-200 bg-black/50 rounded-xl px-3 py-1.5">
                    {localizeMessage(captchaError, isBn)}
                  </p>
                )}
              </div>

              {/* Remember Password Option */}
              <label className="flex items-center gap-2.5 px-2 pt-0.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={rememberPassword}
                  onChange={(e) => setRememberPassword(e.target.checked)}
                  className="w-4 h-4 rounded accent-emerald-600 cursor-pointer shrink-0"
                />
                <span className="text-xs sm:text-sm font-semibold text-white">
                  {isBn ? 'পাসওয়ার্ড মনে রাখুন' : 'Remember password'}
                </span>
              </label>

              {/* Primary Login CTA button */}
              <button
                type="submit"
                disabled={loading}
                className="w-full py-3.5 rounded-full bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white font-bold text-base shadow-md transition-all min-h-[48px]"
              >
                {loading
                  ? isBn
                    ? 'যাচাই হচ্ছে...'
                    : 'Signing in...'
                  : isBn
                  ? 'লগইন করুন'
                  : 'Sign in'}
              </button>

              {/* Forgot password & Sign up links */}
              <div className="flex items-center justify-between text-xs sm:text-sm font-semibold text-white px-1 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setSupportInitialTab('password');
                    setSupportReturnScreen('login');
                    setScreen('support_reset');
                  }}
                  className="hover:text-rose-200 underline-offset-4 hover:underline"
                >
                  {isBn ? 'পাসওয়ার্ড ভুলে গেছেন?' : 'Forgot password'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setScreen('register');
                  }}
                  className="text-white hover:text-rose-200 underline-offset-4 hover:underline"
                >
                  {isBn ? 'নিবন্ধন করুন' : 'Sign up'}
                </button>
              </div>

              {(hasSavedCreds || loginPhone || loginPassword) && (
                <div className="pt-1 flex justify-center">
                  <button
                    type="button"
                    onClick={handleClearSavedCreds}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-white/15 hover:bg-white/25 border border-white/25 text-[11px] font-semibold text-amber-100 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {isBn
                      ? 'সংরক্ষিত তথ্য মুছুন'
                      : 'Clear saved info'}
                  </button>
                </div>
              )}
            </form>
          )}

          {/* REGISTER SCREEN — Mandatory Referral Code Required (No SMS OTP) */}
          {screen === 'register' && (
            <form
              onSubmit={handleRegister}
              noValidate
              className="w-full rounded-3xl bg-white shadow-xl border border-emerald-100 p-5 space-y-3.5"
            >
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setScreen('login')}
                  className="inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-emerald-800"
                >
                  <ArrowLeft className="w-4 h-4" />
                  {isBn ? 'লগইনে ফিরুন' : 'Back to Sign In'}
                </button>
                <span className="text-sm font-bold text-emerald-800">
                  {isBn ? 'নতুন সদস্য নিবন্ধন' : 'New Member Sign Up'}
                </span>
              </div>

              <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-950 font-medium">
                {isBn
                  ? 'নতুন অ্যাকাউন্ট খুলতে সঠিক রেফার কোড দিন।'
                  : 'Enter a valid referral code to create your new account.'}
              </div>

              {(maintenanceModeOn || liveSettings.registration_enabled === 'false') && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-bold">
                  {maintenanceModeOn
                    ? localizeMessage(maintenanceMessage, isBn)
                    : isBn
                    ? 'অ্যাডমিনের নির্দেশনায় নতুন সদস্য নিবন্ধন সাময়িকভাবে বন্ধ রয়েছে।'
                    : 'New member registration is temporarily paused by Admin.'}
                </div>
              )}

              {error && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
                  {localizeMessage(error, isBn)}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {isBn ? 'আপনার পূর্ণ নাম' : 'Your Full Name'}
                </label>
                <input
                  type="text"
                  required
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder={isBn ? 'উদাহরণ: মোঃ তানভীর আহমেদ' : 'e.g. Tanvir Ahmed'}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {isBn
                    ? 'মোবাইল নম্বর (প্রতি নম্বরে ১টি অ্যাকাউন্ট)'
                    : 'Mobile Number (1 account per number)'}
                </label>
                <input
                  type="tel"
                  required
                  value={regPhone}
                  onChange={(e) => setRegPhone(e.target.value)}
                  placeholder="01XXXXXXXXX"
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 text-sm font-mono-num focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {isBn ? 'পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)' : 'Password (minimum 6 characters)'}
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={regPassword}
                  onChange={(e) => setRegPassword(e.target.value)}
                  placeholder={isBn ? 'নিরাপদ পাসওয়ার্ড' : 'Create a strong password'}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {isBn ? 'রেফার কোড' : 'Referral Code'}
                </label>
                <div className="flex items-center gap-2 border border-slate-200 rounded-xl px-3 py-2 focus-within:border-[#C8102E]">
                  <Gift className="w-4 h-4 text-[#C8102E] shrink-0" />
                  <input
                    type="text"
                    required
                    value={regInvite}
                    onChange={(e) => setRegInvite(e.target.value)}
                    placeholder={isBn ? 'সঠিক রেফার কোড দিন' : 'Enter referral code'}
                    className="w-full text-sm font-mono-num focus:outline-none"
                  />
                </div>
                {referralPreview && (
                  <p
                    className={`mt-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-lg ${
                      referralPreview.valid
                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                        : 'bg-amber-50 text-amber-800 border border-amber-200'
                    }`}
                  >
                    {referralPreview.valid
                      ? isBn
                        ? `যাচাইকৃত রেফারেল কোড (${referralPreview.referrerName || 'সক্রিয়'})`
                        : `Verified referral code (${referralPreview.referrerName || 'Active'})`
                      : isBn
                      ? 'অস্তিত্বহীন বা ভুল রেফার কোড। সঠিক রেফার কোড দিন।'
                      : 'Invalid referral code. Please enter a valid code.'}
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={
                  loading ||
                  maintenanceModeOn ||
                  liveSettings.registration_enabled === 'false'
                }
                className="w-full py-3.5 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white font-bold text-sm transition-colors"
              >
                {loading
                  ? isBn
                    ? 'নিবন্ধন হচ্ছে...'
                    : 'Creating account...'
                  : isBn
                  ? 'অ্যাকাউন্ট তৈরি করুন'
                  : 'Create Account'}
              </button>
            </form>
          )}

          {/* Customer Support CTA on both Login and Register pages */}
          {(screen === 'login' || screen === 'register') && (
            <div className="w-full mt-6 pt-5 border-t border-white/20 space-y-2.5">
              <button
                type="button"
                onClick={() => {
                  setSupportReturnScreen(screen === 'register' ? 'register' : 'login');
                  setSupportInitialTab('ai');
                  setScreen('support_reset');
                }}
                className="w-full py-3.5 px-4 rounded-2xl bg-emerald-950/75 hover:bg-emerald-950 border border-emerald-400/40 text-white font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2 shadow-sm transition-colors"
              >
                <Headphones className="w-4 h-4 text-amber-300" />
                {isBn ? 'গ্রাহক সেবা' : 'Customer Support'}
              </button>
            </div>
          )}
        </main>

        <footer className="relative z-10 w-full max-w-md px-4 py-4 flex items-center justify-between text-xs text-emerald-100/80">
          <span>{isBn ? '© ২০২৬ FRUVELLA' : '© 2026 FRUVELLA'}</span>
          <span className="text-[10px] text-emerald-200/60 font-mono">Version Test 14</span>
          <button
            type="button"
            dir="rtl"
            aria-label="المسؤول"
            onClick={() => window.location.assign('/admin')}
            className="text-[9px] font-normal text-white/25 hover:text-white/50 transition-colors leading-none"
          >
            المسؤول
          </button>
        </footer>
      </div>
    </div>
  );
}
