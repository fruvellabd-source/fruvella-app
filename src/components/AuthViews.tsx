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
import { apiFetch, getGuestSupportId, setCustomerToken } from '../api.ts';
import { migrateGuestSupportTicketToMember } from '../lib/firebaseBackend.ts';
import {
  abortLoginTimingSession,
  finishLoginAuthScreenTiming,
  nowPerfMs,
  recordLoginTimingStep,
  startLoginTimingSession,
} from '../lib/loginTimings.ts';
import {
  clearPhoneAuthFailures,
  formatAuthCooldownBn,
  generateDeviceCaptchaCode,
  getPhoneAuthCooldownMs,
  recordPhoneAuthFailure,
  verifyDeviceCaptcha,
} from '../lib/scryptVerifier.ts';
import {
  beginMemberAuthTransition,
  beginMemberRegistration,
  cacheMemberAuthEmail,
  clearCachedMemberAuthEmail,
  endMemberAuthTransition,
  endMemberRegistration,
  enrollLegacyFirebaseMember,
  ensureMemberReferralTreeInFirestore,
  fetchMemberFromFirestoreDetailed,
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
  fetchMaintenanceStateOnce,
  subscribeMaintenanceState,
  type MaintenanceState,
} from '../lib/firebaseMaintenance.ts';
import { OfflineBanner } from './OfflineBanner.tsx';
import { localizeMessage, useLang } from '../lib/i18n.tsx';
import { subscribeAppSettingsFromFirestore } from '../lib/firebaseCatalogSync.ts';
import { resolveEffectiveTelegramUrl } from '../lib/agentHandoffShared.ts';
import { CURRENT_APP_VERSION } from '../lib/forceUpdate.ts';

export const SAVED_MEMBER_CREDS_KEY = 'fruvella_saved_member_creds';

export function readSavedMemberCreds(): { phone: string; remember: boolean } | null {
  try {
    const raw = localStorage.getItem(SAVED_MEMBER_CREDS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.phone === 'string' && parsed.phone.trim()) {
      const cleanPhone = parsed.phone.trim();
      const shouldRemember = parsed.remember !== false;
      // Security: immediately strip & delete any legacy plaintext password stored in localStorage
      if (parsed.password !== undefined) {
        if (shouldRemember) {
          localStorage.setItem(
            SAVED_MEMBER_CREDS_KEY,
            JSON.stringify({ phone: cleanPhone, remember: true })
          );
        } else {
          localStorage.removeItem(SAVED_MEMBER_CREDS_KEY);
          return null;
        }
      }
      if (!shouldRemember) {
        localStorage.removeItem(SAVED_MEMBER_CREDS_KEY);
        return null;
      }
      return {
        phone: cleanPhone,
        remember: true,
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

export function saveMemberCreds(phone: string, remember = true) {
  try {
    if (!remember) {
      localStorage.removeItem(SAVED_MEMBER_CREDS_KEY);
      return;
    }
    const cleanPhone = String(phone || '').trim();
    if (!cleanPhone) {
      localStorage.removeItem(SAVED_MEMBER_CREDS_KEY);
      return;
    }
    // Security: persist phone number ONLY (never plaintext password).
    // The browser/phone password manager saves & autofills the password via autocomplete attributes.
    localStorage.setItem(
      SAVED_MEMBER_CREDS_KEY,
      JSON.stringify({ phone: cleanPhone, remember: true })
    );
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

function DeviceCaptchaGraphic({ code }: { code: string }) {
  const chars = Array.from(String(code || ''));
  const angles = [-8, 6, -5, 7];
  const yOffsets = [22, 24, 21, 23];
  const colors = ['#065F46', '#1E3A8A', '#9F1239', '#0F766E'];
  return (
    <svg
      width="104"
      height="32"
      viewBox="0 0 104 32"
      role="img"
      aria-label={`Captcha ${code}`}
      className="select-none pointer-events-none shrink-0 rounded-md"
    >
      <defs>
        <linearGradient id="fruvellaCapBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#F0FDF4" />
          <stop offset="50%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#EFF6FF" />
        </linearGradient>
      </defs>
      <rect x="0" y="0" width="104" height="32" rx="6" fill="url(#fruvellaCapBg)" />
      <path d="M4 9 Q 48 2, 100 12" stroke="#FCA5A5" strokeWidth="1.1" fill="none" opacity="0.65" />
      <path d="M6 25 Q 52 17, 98 24" stroke="#6EE7B7" strokeWidth="1.1" fill="none" opacity="0.7" />
      <circle cx="18" cy="7" r="1" fill="#94A3B8" opacity="0.55" />
      <circle cx="84" cy="26" r="1.1" fill="#94A3B8" opacity="0.55" />
      {chars.map((ch, idx) => {
        const x = 16 + idx * 22;
        const y = yOffsets[idx % yOffsets.length];
        const rot = angles[idx % angles.length];
        return (
          <text
            key={`${idx}-${ch}`}
            x={x}
            y={y}
            textAnchor="middle"
            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
            fontWeight="800"
            fontSize="18"
            fill={colors[idx % colors.length]}
            transform={`rotate(${rot} ${x} ${y})`}
          >
            {ch}
          </text>
        );
      })}
    </svg>
  );
}

export function AuthViews({
  initialInviteCode = '',
  initialError = '',
  onAuthenticated,
}: AuthViewsProps) {
  // First screen matches Login layout (or Register directly if referral link is used)
  const [screen, setScreen] = useState<AuthScreen>(initialInviteCode ? 'register' : 'login');
  const { isBn } = useLang();
  const [infoOpen, setInfoOpen] = useState(false);

  // Login state — auto-fill saved phone ONLY when "Remember password" was checked (never store plaintext password)
  const savedInit = readSavedMemberCreds();
  const [loginPhone, setLoginPhone] = useState(savedInit?.phone || '');
  const [loginPassword, setLoginPassword] = useState('');
  const [rememberPassword, setRememberPassword] = useState(Boolean(savedInit?.remember));
  const [hasSavedCreds, setHasSavedCreds] = useState(Boolean(savedInit?.phone));
  const [loginCaptchaCode, setLoginCaptchaCode] = useState(() => generateDeviceCaptchaCode());
  const [loginCaptchaInput, setLoginCaptchaInput] = useState('');
  const [regCaptchaCode, setRegCaptchaCode] = useState(() => generateDeviceCaptchaCode());
  const [regCaptchaInput, setRegCaptchaInput] = useState('');
  const loginSubmittingRef = useRef(false);
  const registerSubmittingRef = useRef(false);
  const isMountedRef = useRef(true);
  const loginPhoneInputRef = useRef<HTMLInputElement | null>(null);
  const loginPasswordInputRef = useRef<HTMLInputElement | null>(null);
  const loginCaptchaInputRef = useRef<HTMLInputElement | null>(null);
  const regCaptchaInputRef = useRef<HTMLInputElement | null>(null);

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
  const [maintChecking, setMaintChecking] = useState(false);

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
    };
  }, []);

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
      const saved = readSavedMemberCreds();
      if (saved && saved.remember && !loginPhone && !hasSavedCreds) {
        setLoginPhone(saved.phone);
        setRememberPassword(true);
        setHasSavedCreds(true);
      }
    }
  }, [screen]);

  function refreshLoginCaptcha() {
    setLoginCaptchaCode((prev) => generateDeviceCaptchaCode(prev));
    setLoginCaptchaInput('');
  }

  function refreshRegCaptcha() {
    setRegCaptchaCode((prev) => generateDeviceCaptchaCode(prev));
    setRegCaptchaInput('');
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    if (loginSubmittingRef.current) return;
    loginSubmittingRef.current = true;
    setError('');
    setSuccessMsg('');
    setLoading(true);
    const timingId = startLoginTimingSession();
    let finishedTiming = false;
    let authGuardActive = false;
    let attemptPhone = '';
    try {
      const tPre0 = nowPerfMs();
      const rawPhoneValue = loginPhoneInputRef.current?.value ?? loginPhone;
      const rawPasswordValue = loginPasswordInputRef.current?.value ?? loginPassword;
      const rawCaptchaValue = loginCaptchaInputRef.current?.value ?? loginCaptchaInput;
      if (rawPhoneValue !== loginPhone) setLoginPhone(rawPhoneValue);
      if (rawPasswordValue !== loginPassword) setLoginPassword(rawPasswordValue);
      if (rawCaptchaValue !== loginCaptchaInput) setLoginCaptchaInput(rawCaptchaValue);

      const normPhone = normalizeBdPhoneClient(rawPhoneValue);
      if (!normPhone || !rawPasswordValue) {
        throw new Error('মোবাইল নম্বর এবং পাসওয়ার্ড দিন।');
      }
      attemptPhone = normPhone;

      const capCheck = verifyDeviceCaptcha(rawCaptchaValue, loginCaptchaCode);
      if (!capCheck.valid) {
        if (!capCheck.isEmpty) {
          refreshLoginCaptcha();
        }
        throw new Error(capCheck.error || 'ক্যাপচা কোড সঠিক নয়। অনুগ্রহ করে নতুন কোডটি দেখে সঠিকভাবে লিখুন।');
      }

      const cooldownMs = getPhoneAuthCooldownMs('login', normPhone);
      if (cooldownMs > 0) {
        refreshLoginCaptcha();
        throw new Error(
          `পরপর ৫ বার ভুল পাসওয়ার্ড দেওয়ার কারণে এই নম্বরের লগইন বন্ধ আছে। ${formatAuthCooldownBn(cooldownMs)} পর আবার চেষ্টা করুন।`
        );
      }
      const serverLock = await apiFetch<{ blocked?: boolean; error?: string }>(
        '/api/auth/login-guard/status',
        { method: 'POST', body: JSON.stringify({ phone: normPhone }) },
        null
      ).catch((lockErr: any) => {
        if (Number(lockErr?.status || 0) === 429) {
          return { blocked: true, error: lockErr?.message };
        }
        return null;
      });
      if (serverLock?.blocked) {
        refreshLoginCaptcha();
        throw new Error(
          serverLock.error ||
            'পরপর ৫ বার ভুল পাসওয়ার্ড দেওয়ার কারণে এই নম্বরের লগইন সাময়িকভাবে বন্ধ আছে। অনুগ্রহ করে ১০ মিনিট পর আবার চেষ্টা করুন।'
        );
      }
      recordLoginTimingStep(timingId, 'precheck_validation', 'ফোন ও ক্যাপচা যাচাই', nowPerfMs() - tPre0);

      authGuardActive = true;
      beginMemberAuthTransition();

      // Step 1: Firebase Auth sign-in + parallel deleted check & token
      let fbRes: {
        uid: string | null;
        idToken: string | null;
        needsEnroll: boolean;
        deleted?: boolean;
        error?: string;
        authEmail?: string;
        timings?: {
          persistenceMs: number;
          signInMs: number;
          deletedAndTokenMs: number;
          attempts: number;
        };
      } = {
        uid: null,
        idToken: null,
        needsEnroll: false,
      };
      let fbPreLoginErr: any = null;
      let preFetchRes: Awaited<ReturnType<typeof fetchMemberFromFirestoreDetailed>> | null = null;
      try {
        fbRes = await signInFirebaseMember(normPhone, rawPasswordValue);
        if (fbRes.timings) {
          recordLoginTimingStep(
            timingId,
            'auth_persistence_ready',
            'Firebase সেশন প্রস্তুতি',
            fbRes.timings.persistenceMs
          );
          recordLoginTimingStep(
            timingId,
            'firebase_auth_signin',
            'Firebase পাসওয়ার্ড যাচাই',
            fbRes.timings.signInMs,
            { detail: `${fbRes.timings.attempts} attempt` }
          );
          recordLoginTimingStep(
            timingId,
            'deleted_check_and_token',
            'ডিলিট চেক ও টোকেন (প্যারালাল)',
            fbRes.timings.deletedAndTokenMs
          );
        }
        if (fbRes.deleted) {
          throw new Error(
            fbRes.error || 'এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।'
          );
        }
        if (fbRes.uid) {
          const tProf0 = nowPerfMs();
          preFetchRes = await fetchMemberFromFirestoreDetailed(fbRes.uid);
          recordLoginTimingStep(
            timingId,
            'firestore_member_profile',
            'সদস্য প্রোফাইল (members/{uid}) পড়া',
            nowPerfMs() - tProf0
          );
        }
      } catch (fbErr: any) {
        if (fbRes.deleted) {
          throw fbErr;
        }
        fbPreLoginErr = fbErr;
      }

      // Fast Path: Firebase Auth + authoritative Firestore member doc both succeeded -> enter immediately!
      if (fbRes.uid && preFetchRes?.snapshot && auth.currentUser?.uid === fbRes.uid) {
        const snap = preFetchRes.snapshot;
        if (auth.currentUser.email) {
          cacheMemberAuthEmail(snap.phone || normPhone, auth.currentUser.email);
        }
        const fastUser: UserProfile = {
          id: 1,
          firebase_uid: fbRes.uid,
          member_code: snap.member_code || 'FRV-200001',
          name: snap.name || 'সদস্য',
          phone: snap.phone || normPhone,
          role: 'member',
          status: snap.status,
          suspension_reason: snap.suspension_reason ?? null,
          referral_code: snap.referral_code || '100001',
          referred_by_admin: snap.referred_by_admin ? 1 : 0,
          referred_by_code: snap.referred_by_code ?? null,
          wallet_balance: Math.max(0, Number(snap.wallet_balance || 0)),
          topup_wallet_balance: Math.max(0, Number(snap.topup_wallet_balance || 0)),
          pending_amount: Math.max(0, Number(snap.pending_amount || 0)),
          received_amount: Math.max(0, Number(snap.received_amount || 0)),
          referral_bonus_total: Math.max(0, Number(snap.referral_bonus_total || 0)),
          product_bonus_total: Math.max(0, Number(snap.product_bonus_total || 0)),
          login_bonus_awarded: snap.login_bonus_awarded ? 1 : 0,
          is_migrated: snap.is_migrated ? 1 : 0,
          legacy_member_id: snap.legacy_member_id ?? null,
          migration_verified: snap.migration_verified ? 1 : 0,
          created_at: snap.created_at || new Date().toISOString(),
        };
        const fastToken = fbRes.idToken || `fb_direct_${fbRes.uid}`;

        recordLoginTimingStep(
          timingId,
          'legacy_server_fallback',
          'সার্ভার ফলের ব্যাকআপ (/api/auth/login)',
          0,
          { skipped: true, detail: 'fast_firestore' }
        );

        void ensureMemberReferralTreeInFirestore(fbRes.uid, snap).catch(() => {});
        if (getGuestSupportId()) {
          void migrateGuestSupportTicketToMember(fbRes.uid, fastUser).catch(() => {});
        }

        clearPhoneAuthFailures('login', normPhone);
        void apiFetch(
          '/api/auth/login-guard/clear',
          { method: 'POST', body: JSON.stringify({ phone: normPhone }) },
          null
        ).catch(() => {});
        if (rememberPassword) {
          saveMemberCreds(fastUser.phone || rawPhoneValue, true);
          setHasSavedCreds(true);
        } else {
          clearSavedMemberCreds();
          setHasSavedCreds(false);
        }
        setCustomerToken(fastToken);
        finishLoginAuthScreenTiming(timingId, 'fast_firestore');
        finishedTiming = true;
        onAuthenticated(fastUser, fastToken);
        return;
      }

      // If Firebase Auth signed in but Firestore read hit an explicit error (offline / permission-denied), surface immediately
      if (fbRes.uid && preFetchRes && !preFetchRes.snapshot && preFetchRes.errorCode) {
        const isDel = await isDeletedMemberInFirestore(fbRes.uid, normPhone).catch(() => false);
        if (isDel) {
          throw new Error('এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।');
        }
        if (preFetchRes.errorCode === 'permission-denied') {
          throw new Error(
            `সদস্য প্রোফাইল (members/${fbRes.uid}) পড়ার অনুমতি পাওয়া যায়নি (${preFetchRes.errorCode})। অনুগ্রহ করে আবার লগইন করুন অথবা সাপোর্টে যোগাযোগ করুন।`
          );
        }
        throw new Error(
          `সদস্য প্রোফাইল লোড করা যায়নি (${preFetchRes.errorCode})। অনুগ্রহ করে ইন্টারনেট সংযোগ যাচাই করে আবার চেষ্টা করুন।`
        );
      }

      // Fallback Path ONLY for legacy unmigrated / password-synced accounts or missing member profile recovery
      const tFallback0 = nowPerfMs();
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
            phone: normPhone,
            password: rawPasswordValue,
            firebaseIdToken: fbRes.idToken || undefined,
            firestoreProfile: preFetchRes?.snapshot || undefined,
            skipFirebaseSignIn: Boolean(fbRes.needsEnroll),
          }),
        },
        null
      );
      recordLoginTimingStep(
        timingId,
        'legacy_server_fallback',
        'সার্ভার ফলের ব্যাকআপ (/api/auth/login)',
        nowPerfMs() - tFallback0
      );

      if (res.user.role === 'member') {
        const targetPhone = res.user.phone || normPhone;
        let activeUid = fbRes.uid;
        let fbPostLoginErr: any = null;
        let enrolledCreatedUser: import('firebase/auth').User | null = null;

        const serverAuthEmail = String(res.firebaseAuthEmail || '').trim().toLowerCase();
        const uidMismatchesServer = Boolean(
          activeUid && res.user.firebase_uid && activeUid !== res.user.firebase_uid
        );
        const emailMismatchesMissingDoc = Boolean(
          activeUid &&
            !preFetchRes?.snapshot &&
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
            const retryFb = await signInFirebaseMember(targetPhone, rawPasswordValue, serverAuthEmail);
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
          const enrolled = await enrollLegacyFirebaseMember(targetPhone, rawPasswordValue);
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
          const authErr = fbPostLoginErr || fbPreLoginErr;
          throw new Error(
            authErr
              ? `${normalizeFirebaseAuthErrorMessage(authErr)}${authErr?.code ? ` (${authErr.code})` : ''}`
              : 'Firebase লগইন সেশন তৈরি করা যায়নি। পাসওয়ার্ড ভুল হতে পারে বা অ্যাকাউন্ট সিঙ্ক হয়নি — "পাসওয়ার্ড ভুলে গেছেন?" থেকে নতুন পাসওয়ার্ড সেট করুন অথবা সাপোর্টে যোগাযোগ করুন।'
          );
        } else {
          if (auth.currentUser.email) {
            cacheMemberAuthEmail(targetPhone, auth.currentUser.email);
          }

          let fetchRes =
            preFetchRes && activeUid === fbRes.uid
              ? preFetchRes
              : await fetchMemberFromFirestoreDetailed(activeUid);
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
          if (getGuestSupportId()) {
            void migrateGuestSupportTicketToMember(activeUid, res.user).catch(() => {});
          }
        }
      }

      clearPhoneAuthFailures('login', normPhone);
      if (rememberPassword) {
        saveMemberCreds(res.user.phone || rawPhoneValue, true);
        setHasSavedCreds(true);
      } else {
        clearSavedMemberCreds();
        setHasSavedCreds(false);
      }
      setCustomerToken(res.token);
      finishLoginAuthScreenTiming(timingId, 'server_fallback');
      finishedTiming = true;
      onAuthenticated(res.user, res.token);
    } catch (err: any) {
      if (!finishedTiming) {
        abortLoginTimingSession(timingId);
      }
      if (authGuardActive) {
        await signOutFirebaseMember().catch(() => {});
      }
      const errStatus = Number(err?.status || 0);
      const errCode = String(err?.code || '');
      const isWrongCredential =
        errStatus === 401 ||
        errCode === 'auth/wrong-password' ||
        errCode === 'auth/invalid-credential' ||
        errCode === 'auth/user-not-found';
      if (attemptPhone && errStatus !== 429 && !err?.rateLimited && isWrongCredential) {
        const rec = recordPhoneAuthFailure('login', attemptPhone);
        const srvFail = await apiFetch<{ blocked?: boolean; error?: string }>(
          '/api/auth/login-guard/failure',
          { method: 'POST', body: JSON.stringify({ phone: attemptPhone }) },
          null
        ).catch((failErr: any) => {
          if (Number(failErr?.status || 0) === 429) {
            return { blocked: true, error: failErr?.message };
          }
          return null;
        });
        if (srvFail?.blocked) {
          setError(
            srvFail.error ||
              'পরপর ৫ বার ভুল পাসওয়ার্ড দিয়েছেন। নিরাপত্তার জন্য এই নম্বরের লগইন ১০ মিনিট পর্যন্ত বন্ধ রাখা হয়েছে।'
          );
        } else if (rec.blockedMs > 0) {
          setError(
            `পরপর ৫ বার ভুল পাসওয়ার্ড দিয়েছেন। নিরাপত্তার জন্য এই নম্বরের লগইন ${formatAuthCooldownBn(rec.blockedMs)} পর্যন্ত বন্ধ রাখা হয়েছে।`
          );
        } else {
          setError(
            `${normalizeFirebaseAuthErrorMessage(err, 'মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।')} (আরও ${rec.remainingAttempts} বার চেষ্টা বাকি)`
          );
        }
      } else {
        setError(
          normalizeFirebaseAuthErrorMessage(
            err,
            'লগইন সম্পন্ন করা যায়নি। অনুগ্রহ করে মোবাইল নম্বর ও পাসওয়ার্ড যাচাই করে আবার চেষ্টা করুন।'
          )
        );
      }
    } finally {
      if (authGuardActive) {
        endMemberAuthTransition();
      }
      loginSubmittingRef.current = false;
      setLoading(false);
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    if (registerSubmittingRef.current) return;
    registerSubmittingRef.current = true;
    setError('');
    setSuccessMsg('');
    setLoading(true);
    let registrationGuardActive = false;
    let regAttemptPhone = '';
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
      regAttemptPhone = cleanPhone;
      const rawRegCaptcha = regCaptchaInputRef.current?.value ?? regCaptchaInput;
      if (rawRegCaptcha !== regCaptchaInput) setRegCaptchaInput(rawRegCaptcha);
      const capCheck = verifyDeviceCaptcha(rawRegCaptcha, regCaptchaCode);
      if (!capCheck.valid) {
        if (!capCheck.isEmpty) {
          refreshRegCaptcha();
        }
        throw new Error(capCheck.error || 'ক্যাপচা কোড সঠিক নয়। অনুগ্রহ করে নতুন কোডটি দেখে সঠিকভাবে লিখুন।');
      }
      const regCooldownMs = getPhoneAuthCooldownMs('register', cleanPhone);
      if (regCooldownMs > 0) {
        refreshRegCaptcha();
        throw new Error(
          `এই নম্বর দিয়ে বারবার নিবন্ধনের চেষ্টা করা হয়েছে। নিরাপত্তার জন্য ${formatAuthCooldownBn(regCooldownMs)} পর আবার চেষ্টা করুন।`
        );
      }
      if (!regPassword || regPassword.length < 6) {
        throw new Error('পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।');
      }
      if (!cleanInvite) {
        throw new Error('রেফার কোড দিতে হবে।');
      }

      // Duplicate mobile check is performed safely inside /api/auth/register (no unauthenticated phone enumeration)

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

      clearPhoneAuthFailures('register', cleanPhone);
      if (rememberPassword) {
        saveMemberCreds(res.user.phone || cleanPhone, true);
        setHasSavedCreds(true);
      } else {
        clearSavedMemberCreds();
        setHasSavedCreds(false);
      }
      setCustomerToken(res.token);
      onAuthenticated(res.user, res.token);
    } catch (err: any) {
      const errStatus = Number(err?.status || 0);
      if (regAttemptPhone && errStatus !== 429 && !err?.rateLimited && errStatus >= 400 && errStatus < 500) {
        const rec = recordPhoneAuthFailure('register', regAttemptPhone);
        if (rec.blockedMs > 0) {
          setError(
            `এই নম্বর দিয়ে বারবার নিবন্ধনের চেষ্টা করা হয়েছে। নিরাপত্তার জন্য ${formatAuthCooldownBn(rec.blockedMs)} পর আবার চেষ্টা করুন।`
          );
        } else {
          setError(normalizeFirebaseAuthErrorMessage(err, err?.message || 'রেজিস্ট্রেশন ব্যর্থ হয়েছে।'));
        }
      } else {
        setError(normalizeFirebaseAuthErrorMessage(err, err?.message || 'রেজিস্ট্রেশন ব্যর্থ হয়েছে।'));
      }
    } finally {
      if (registrationGuardActive) {
        endMemberRegistration();
      }
      registerSubmittingRef.current = false;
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
  const maintenanceCheckFailed = Boolean(
    fbMaint.readFailed &&
      !fbMaint.hasRemoteDoc &&
      liveSettings.maintenance_mode !== 'true' &&
      liveSettings.maintenance_mode !== 'false'
  );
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
            <form
              method="post"
              action="#"
              autoComplete="on"
              onSubmit={handleLogin}
              noValidate
              className="w-full space-y-3.5"
            >
              {maintenanceCheckFailed && (
                <div className="p-3 rounded-2xl bg-amber-50 border border-amber-300 text-xs text-amber-950 space-y-2">
                  <p className="font-bold">
                    {isBn
                      ? 'রক্ষণাবেক্ষণ অবস্থা যাচাই করা যায়নি। সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।'
                      : 'Unable to verify system maintenance status. Please check your connection and retry.'}
                  </p>
                  <button
                    type="button"
                    disabled={maintChecking}
                    onClick={async () => {
                      setMaintChecking(true);
                      try {
                        const st = await fetchMaintenanceStateOnce();
                        setFbMaint(st);
                        const cfg = await apiFetch<{ settings?: Record<string, string> }>('/api/config/live', {}, null).catch(() => null);
                        if (cfg?.settings) {
                          setLiveSettings((prev) => ({ ...prev, ...cfg.settings }));
                        }
                      } finally {
                        setMaintChecking(false);
                      }
                    }}
                    className="px-3 py-1.5 rounded-full bg-amber-700 hover:bg-amber-800 disabled:opacity-60 text-white font-bold text-[11px]"
                  >
                    {maintChecking
                      ? isBn
                        ? 'যাচাই হচ্ছে...'
                        : 'Checking...'
                      : isBn
                        ? 'পুনরায় যাচাই করুন'
                        : 'Retry Check'}
                  </button>
                </div>
              )}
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
                  ref={loginPhoneInputRef}
                  id="fruvella-login-phone"
                  name="username"
                  type="tel"
                  inputMode="tel"
                  autoComplete="username"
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
                  ref={loginPasswordInputRef}
                  id="fruvella-login-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder={isBn ? 'পাসওয়ার্ড দিন' : 'Password'}
                  className="w-full bg-[#EFF4FF] rounded-lg px-2.5 py-1 text-sm text-slate-900 focus:outline-none"
                />
              </div>

              {/* Device visual captcha row */}
              <div className="flex items-center gap-2 bg-white rounded-full pl-4 pr-2 py-2 shadow-sm border border-slate-200 focus-within:ring-2 focus-within:ring-rose-300">
                <ShieldCheck className="w-5 h-5 text-slate-800 shrink-0" />
                <input
                  ref={loginCaptchaInputRef}
                  id="fruvella-login-captcha"
                  name="captcha_code"
                  type="text"
                  inputMode="text"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  value={loginCaptchaInput}
                  onChange={(e) => setLoginCaptchaInput(e.target.value)}
                  onCompositionEnd={(e) => setLoginCaptchaInput(e.currentTarget.value)}
                  placeholder={isBn ? 'ছবির কোড লিখুন' : 'Verification code'}
                  className="w-full bg-transparent text-sm font-mono-num text-slate-900 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={refreshLoginCaptcha}
                  title={isBn ? 'নতুন কোড নিন' : 'Get new code'}
                  aria-label={isBn ? 'নতুন ক্যাপচা কোড নিন' : 'Refresh verification code'}
                  className="shrink-0 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-50 hover:bg-emerald-50 border border-slate-200 transition-colors"
                >
                  <DeviceCaptchaGraphic code={loginCaptchaCode} />
                  <RefreshCw className="w-3.5 h-3.5 text-[#C8102E]" />
                </button>
              </div>


              {/* Remember password checkbox (phone stored locally; password handled by browser password manager) */}
              <div className="space-y-1 px-2 pt-0.5">
                <label
                  htmlFor="fruvella-remember-password"
                  className="inline-flex items-center gap-2.5 cursor-pointer select-none"
                >
                  <input
                    id="fruvella-remember-password"
                    type="checkbox"
                    checked={rememberPassword}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setRememberPassword(next);
                      if (!next) {
                        clearSavedMemberCreds();
                        setHasSavedCreds(false);
                      }
                    }}
                    className="w-4 h-4 rounded border-white/60 accent-[#C8102E] cursor-pointer"
                  />
                  <span className="text-xs font-semibold text-white">
                    {isBn ? 'পাসওয়ার্ড মনে রাখুন' : 'Remember password'}
                  </span>
                </label>
                <p className="text-[11px] font-medium text-white/75 pl-6">
                  {isBn
                    ? 'টিক দিলে ফোন নম্বর মনে থাকবে ও ব্রাউজারের পাসওয়ার্ড ম্যানেজার পাসওয়ার্ড সংরক্ষণ করবে।'
                    : 'Remembers your phone number; password is saved securely by your browser password manager.'}
                </p>
              </div>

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

              {(maintenanceModeOn || maintenanceCheckFailed || liveSettings.registration_enabled === 'false') && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-bold space-y-2">
                  <p>
                    {maintenanceModeOn
                      ? localizeMessage(maintenanceMessage, isBn)
                      : maintenanceCheckFailed
                      ? isBn
                        ? 'রক্ষণাবেক্ষণ অবস্থা যাচাই করা যায়নি। সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।'
                        : 'Unable to verify system maintenance status. Please retry.'
                      : isBn
                      ? 'অ্যাডমিনের নির্দেশনায় নতুন সদস্য নিবন্ধন সাময়িকভাবে বন্ধ রয়েছে।'
                      : 'New member registration is temporarily paused by Admin.'}
                  </p>
                  {maintenanceCheckFailed && (
                    <button
                      type="button"
                      disabled={maintChecking}
                      onClick={async () => {
                        setMaintChecking(true);
                        try {
                          const st = await fetchMaintenanceStateOnce();
                          setFbMaint(st);
                          const cfg = await apiFetch<{ settings?: Record<string, string> }>('/api/config/live', {}, null).catch(() => null);
                          if (cfg?.settings) {
                            setLiveSettings((prev) => ({ ...prev, ...cfg.settings }));
                          }
                        } finally {
                          setMaintChecking(false);
                        }
                      }}
                      className="px-3 py-1 rounded-full bg-red-700 hover:bg-red-800 disabled:opacity-60 text-white font-bold text-[11px]"
                    >
                      {maintChecking
                        ? isBn
                          ? 'যাচাই হচ্ছে...'
                          : 'Checking...'
                        : isBn
                          ? 'পুনরায় যাচাই করুন'
                          : 'Retry Check'}
                    </button>
                  )}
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

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {isBn ? 'যাচাইকরণ কোড (ছবির কোড লিখুন)' : 'Verification Code'}
                </label>
                <div className="flex items-center gap-2 border border-slate-200 rounded-xl pl-3 pr-2 py-1.5 focus-within:border-emerald-600">
                  <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                  <input
                    ref={regCaptchaInputRef}
                    id="fruvella-register-captcha"
                    name="reg_captcha_code"
                    type="text"
                    inputMode="text"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    value={regCaptchaInput}
                    onChange={(e) => setRegCaptchaInput(e.target.value)}
                    onCompositionEnd={(e) => setRegCaptchaInput(e.currentTarget.value)}
                    placeholder={isBn ? 'ছবির কোড লিখুন' : 'Enter code shown'}
                    className="w-full text-sm font-mono-num focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={refreshRegCaptcha}
                    title={isBn ? 'নতুন কোড নিন' : 'Get new code'}
                    aria-label={isBn ? 'নতুন ক্যাপচা কোড নিন' : 'Refresh verification code'}
                    className="shrink-0 inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-slate-50 hover:bg-emerald-50 border border-slate-200 transition-colors"
                  >
                    <DeviceCaptchaGraphic code={regCaptchaCode} />
                    <RefreshCw className="w-3.5 h-3.5 text-[#C8102E]" />
                  </button>
                </div>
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
          <span className="text-[10px] text-emerald-200/60 font-mono">v{CURRENT_APP_VERSION}</span>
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
