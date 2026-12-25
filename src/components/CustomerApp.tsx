import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Home,
  Layers,
  Heart,
  Newspaper,
  User,
  Headphones,
  Bell,
  ArrowUpCircle,
  ArrowDownCircle,
  FileText,
  Landmark,
  KeyRound,
  LogOut,
  AlertTriangle,
  X,
  Gift,
  Send,
  Download,
  UserPlus,
  Package,
  Ticket,
  Globe,
  CheckCircle2,
  Play,
  Users,
  MessageSquare,
  ChevronRight,
  Target,
  Loader2,
  Ban,
} from 'lucide-react';
import { onAuthStateChanged, signInWithCustomToken } from 'firebase/auth';
import {
  apiFetch,
  fetchServerSessionMe,
  formatBdt,
  getCustomerToken,
  isFirebaseDirectMode,
  isFirestoreAuthoritativePath,
  saveCachedMemberProfile,
} from '../api.ts';
import { auth, authPersistenceReady } from '../firebase.ts';
import {
  fetchMemberFromFirestoreDetailed,
  fetchMemberPaymentAccountsFromFirestore,
  fetchMemberTopupsFromFirestore,
  fetchMemberTransactionsFromFirestore,
  fetchMemberWithdrawalsFromFirestore,
  fetchOrdersFromFirestore,
  isDeletedMemberInFirestore,
  subscribeMemberFromFirestore,
  subscribeMemberLiveCollections,
  syncCustomerBonusCreditToFirestore,
  syncCustomerWithdrawToFirestore,
  syncFirebasePassword,
  syncMemberPaymentAccountToFirestore,
  syncMemberTopupToFirestore,
  updateMemberPendingTopupTrxInFirestore,
} from '../lib/firebaseMemberSync.ts';
import { fetchPaymentChannelsFromFirestore } from '../lib/firebaseAdminSync.ts';
import {
  fetchAppSettingsFromFirestore,
  fetchProductsFromFirestore,
  normalizeProductActiveFlag,
  sortProductsByPrice,
  subscribeAppSettingsFromFirestore,
  subscribePaymentChannelsFromFirestore,
  subscribeProductsFromFirestore,
} from '../lib/firebaseCatalogSync.ts';
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  fetchMaintenanceStateOnce,
  subscribeMaintenanceState,
  type MaintenanceState,
} from '../lib/firebaseMaintenance.ts';
import {
  DailyLedgerEntry,
  NotificationItem,
  OrderRecord,
  PaymentAccount,
  PaymentChangeRequest,
  Product,
  TopupRequest,
  TransactionRecord,
  UserProfile,
  WithdrawRequest,
} from '../types.ts';
import { FruitVisual, FruvellaAppleLogo, FruvellaLogo, isSafeClientLogoUrl, setBrandLogoUrl } from './FruitVisual.tsx';
import { readSavedMemberCreds, saveMemberCreds } from './AuthViews.tsx';
import { SupportCenter } from './SupportCenter.tsx';
import { OfflineBanner } from './OfflineBanner.tsx';
import { localizeMessage, translateCategory, useLang } from '../lib/i18n.tsx';
import {
  AppDownloadView,
  ChangePasswordView,
  formatShortTransactionTitle,
  FundLedgerView,
  LinkPaymentAccountView,
  MyProductsView,
  NewsFeedView,
  SubPageHeader,
  TargetBonusView,
  TeamAndInviteView,
  TopupFlowView,
  WeeklyBonusView,
  WithdrawFlowView,
} from './CustomerSubViews.tsx';

type CustomerTab = 'home' | 'products' | 'team' | 'news' | 'profile';
type SubPage =
  | null
  | 'app_download'
  | 'live_chat'
  | 'invite'
  | 'my_products'
  | 'weekly_salary'
  | 'target'
  | 'topup'
  | 'topup_cashier'
  | 'topup_pending'
  | 'topup_history'
  | 'withdraw'
  | 'withdraw_history'
  | 'transactions'
  | 'link_payment'
  | 'password';

interface CustomerAppProps {
  initialUser: UserProfile;
  onLogout: (reason?: string) => void;
}

const WEEKLY_MILESTONES = [
  { count: 5, reward: 400 },
  { count: 10, reward: 900 },
  { count: 20, reward: 1900 },
  { count: 45, reward: 5500 },
  { count: 100, reward: 15000 },
];

export function CustomerApp({ initialUser, onLogout }: CustomerAppProps) {
  const onLogoutRef = useRef(onLogout);
  onLogoutRef.current = onLogout;
  const loadTargetStatusRef = useRef<() => Promise<void>>(async () => {});
  const [tab, setTab] = useState<CustomerTab>('home');
  const [subPage, setSubPage] = useState<SubPage>(null);
  const { isBn, toggleLang } = useLang();

  const [user, setUser] = useState<UserProfile>(initialUser);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [fbMaint, setFbMaint] = useState<MaintenanceState>({
    maintenance_mode: false,
    maintenance_message: DEFAULT_MAINTENANCE_MESSAGE,
    hasRemoteDoc: false,
    loaded: false,
  });
  const [configVersion, setConfigVersion] = useState<string>('');
  const [products, setProducts] = useState<Product[]>([]);
  const [paymentAccounts, setPaymentAccounts] = useState<PaymentAccount[]>([]);
  const [paymentChangeRequests, setPaymentChangeRequests] = useState<PaymentChangeRequest[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [, setDailyLedgers] = useState<DailyLedgerEntry[]>([]);
  const [transactions, setTransactions] = useState<TransactionRecord[]>([]);
  const [topups, setTopups] = useState<TopupRequest[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawRequest[]>([]);
  const [referrals, setReferrals] = useState<any[]>([]);
  const [teamTiers, setTeamTiers] = useState<{
    B: any[];
    C: any[];
    D: any[];
    percents: { B: number; C: number; D: number };
    fixedAmounts?: { B: number | null; C: number | null; D: number | null };
  }>({ B: [], C: [], D: [], percents: { B: 15, C: 7, D: 4 } });
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [todayReceived, setTodayReceived] = useState(0);
  const [yesterdayReceived, setYesterdayReceived] = useState(0);
  const [weeklySalary, setWeeklySalary] = useState<{
    weekKey: string;
    weeklyInviteCount: number;
    claimedTiers: number[];
  }>({ weekKey: '', weeklyInviteCount: 0, claimedTiers: [] });
  const [productPurchaseCounts, setProductPurchaseCounts] = useState<Record<number, number>>({});
  const [productPurchaseCountsBySlug, setProductPurchaseCountsBySlug] = useState<Record<string, number>>({});
  const [maintChecking, setMaintChecking] = useState(false);
  const [maintCheckFeedback, setMaintCheckFeedback] = useState('');
  const [supportUnreadCount, setSupportUnreadCount] = useState(0);

  const [nowMs, setNowMs] = useState(Date.now());
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedText, setCopiedText] = useState('');

  // Modals
  const [rulesModalOpen, setRulesModalOpen] = useState(false);
  const [noticesModalOpen, setNoticesModalOpen] = useState(false);
  const [telegramModalOpen, setTelegramModalOpen] = useState(false);
  const [bonusModalOpen, setBonusModalOpen] = useState(false);
  const [timedBonusStatus, setTimedBonusStatus] = useState<{
    activeCode: string | null;
    slotHourLabel: string;
    remainingClaims: number;
    maxClaims: number;
    alreadyClaimed: boolean;
    claimedReward: number | null;
    nextDropLabel: string;
    scheduleLabels: string[];
  } | null>(null);
  const [timedBonusCodeInput, setTimedBonusCodeInput] = useState('');
  const [timedBonusLoading, setTimedBonusLoading] = useState(false);
  const [syncingOnReconnect, setSyncingOnReconnect] = useState(false);
  const [orderModalProduct, setOrderModalProduct] = useState<Product | null>(null);
  const [orderQty, setOrderQty] = useState(1);
  const [apkDisabledModalOpen, setApkDisabledModalOpen] = useState(false);
  const [apkDisableLogoFailed, setApkDisableLogoFailed] = useState(false);

  // Product Category & Search Filter
  const [productCategory, setProductCategory] = useState('সব ফল');
  const [productSearch, setProductSearch] = useState('');

  // Top-up form + auto-rotating single merchant number (bKash & Nagad Only)
  const [topupAmount, setTopupAmount] = useState('950');
  const [topupChannel, setTopupChannel] = useState<'bkash' | 'nagad'>('bkash');
  const [topupTrxId, setTopupTrxId] = useState('');
  const [activePendingTopup, setActivePendingTopup] = useState<TopupRequest | null>(null);
  const [editTrxInput, setEditTrxInput] = useState('');
  const [activeDepositNumbers, setActiveDepositNumbers] = useState<{
    bkash: string;
    nagad: string;
  }>({ bkash: '', nagad: '' });

  // Withdraw form
  const [withdrawAmount, setWithdrawAmount] = useState('');

  // Link Payment form (bKash & Nagad Only + Mandatory Single-Use OTP)
  const [payMethod, setPayMethod] = useState<'bkash' | 'nagad'>('bkash');
  const [payHolder, setPayHolder] = useState('');
  const [payNumber, setPayNumber] = useState('');
  const [payOtpCode, setPayOtpCode] = useState('');

  // Change Password form (+ Mandatory Single-Use OTP)
  const [curPass, setCurPass] = useState('');
  const [newPass, setNewPass] = useState('');
  const [passOtpCode, setPassOtpCode] = useState('');

  const [busy, setBusy] = useState(false);
  const [aiOtpBusy, setAiOtpBusy] = useState(false);
  const inFlightActionRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    scope: 'order' | 'topup' | 'withdraw' | 'target' | 'weekly' | 'claim' | 'payment_account' | 'password' | 'timed_bonus';
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const showToast = useCallback((type: 'ok' | 'err', text: string) => {
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ type, text });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 5000);
  }, []);

  const withActionTimeout = async <T,>(promise: Promise<T>, ms = 22000): Promise<T> => {
    let timerId: number | null = null;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((_, reject) => {
          timerId = window.setTimeout(() => {
            reject(new Error('সংযোগে বেশি সময় লাগছে, অনুগ্রহ করে আবার চেষ্টা করুন।'));
          }, ms);
        }),
      ]);
    } finally {
      if (timerId !== null) window.clearTimeout(timerId);
    }
  };

  const lastConfigVersionRef = useRef<string>('');
  const firestoreProductsMapRef = useRef<Record<string, Product>>({});
  const firestoreHasSettingsRef = useRef(false);
  const lastReconcileAtRef = useRef<number>(0);

  const loadActiveTopupNumbers = useCallback(async (rotate = false) => {
    try {
      const res = await apiFetch<{
        bkash?: string;
        nagad?: string;
        bkashEnabled?: boolean;
        nagadEnabled?: boolean;
        activeNumbers?: { bkash: string; nagad: string };
      }>(`/api/topups/active-numbers${rotate ? '?rotate=1' : ''}`);
      let next = res.activeNumbers || {
        bkash: res.bkash || '',
        nagad: res.nagad || '',
      };
      let bkashOk = res.bkashEnabled !== false && Boolean(next.bkash);
      let nagadOk = res.nagadEnabled !== false && Boolean(next.nagad);

      // Verify against Cloud Firestore mirror if server values were missing
      if (!next.bkash && !next.nagad) {
        const fsChannels = await fetchPaymentChannelsFromFirestore().catch(() => null);
        if (fsChannels) {
          const bkActive = fsChannels.bkash_enabled
            ? fsChannels.bkash_entries.filter((e) => e.enabled)
            : [];
          const ngActive = fsChannels.nagad_enabled
            ? fsChannels.nagad_entries.filter((e) => e.enabled)
            : [];
          const bkPick = bkActive.find((e) => e.isPrimary)?.number || bkActive[0]?.number || '';
          const ngPick = ngActive.find((e) => e.isPrimary)?.number || ngActive[0]?.number || '';
          if (bkPick || ngPick) {
            next = { bkash: next.bkash || bkPick, nagad: next.nagad || ngPick };
            bkashOk = fsChannels.bkash_enabled && Boolean(next.bkash);
            nagadOk = fsChannels.nagad_enabled && Boolean(next.nagad);
          }
        }
      }

      setActiveDepositNumbers(next);
      setTopupChannel((prev) => {
        if (prev === 'bkash' && !bkashOk && nagadOk) return 'nagad';
        if (prev === 'nagad' && !nagadOk && bkashOk) return 'bkash';
        return prev;
      });
    } catch {
      // ignore transient error
    }
  }, []);

  const loadLiveConfig = useCallback(async () => {
    try {
      const cfg = await apiFetch<{
        configVersion: string;
        settings: Record<string, string>;
        products: Product[];
      }>('/api/config/live', {}, null);
      const fsMap = firestoreProductsMapRef.current;
      const fsSlugs = Object.keys(fsMap);
      const isFreshDefaultSqlite = String(cfg.configVersion || '1') === '1';

      if (!isFreshDefaultSqlite || !firestoreHasSettingsRef.current) {
        setSettings((prev) => ({ ...cfg.settings, ...(firestoreHasSettingsRef.current ? prev : {}) }));
        if (cfg.settings?.custom_logo_url !== undefined) {
          setBrandLogoUrl(cfg.settings.custom_logo_url || '');
        }
      }

      const sqlProducts = cfg.products || [];
      if (fsSlugs.length > 0) {
        // Firestore `/products` is authoritative across all devices; never let stale SQLite IDs/status overwrite it
        const fsActive = sortProductsByPrice(
          Object.values(fsMap).filter((p) => normalizeProductActiveFlag(p) === 1)
        );
        setProducts(fsActive);
        setOrderModalProduct((prev) =>
          prev ? fsActive.find((x) => x.slug === prev.slug || x.id === prev.id) || prev : null
        );
      } else {
        setProducts(sortProductsByPrice(sqlProducts.filter((p) => normalizeProductActiveFlag(p) === 1)));
      }

      const nextVer = String(cfg.configVersion || '1');
      setConfigVersion((prev) => (prev !== nextVer ? nextVer : prev));
      if (lastConfigVersionRef.current !== nextVer) {
        const hadPrev = lastConfigVersionRef.current !== '';
        lastConfigVersionRef.current = nextVer;
        loadActiveTopupNumbers(false);
        if (hadPrev) {
          setOrders((cur) => cur);
        }
      }
    } catch {
      // preserve session gracefully
    }
  }, [loadActiveTopupNumbers]);

  const loadMe = useCallback(async (fresh = false) => {
    try {
      await authPersistenceReady;
      const data = await apiFetch<any>(fresh ? '/api/me?fresh=1' : '/api/me');
      let effectiveUser: UserProfile = data.user;
      let effectiveOrders: OrderRecord[] = data.orders || [];
      let effectiveTopups: TopupRequest[] = data.topups || [];
      let effectiveWithdrawals: WithdrawRequest[] = data.withdrawals || [];
      let effectiveTransactions: TransactionRecord[] = data.transactions || [];
      let effectivePayAccounts: PaymentAccount[] = data.paymentAccounts || [];

      if (data.user && data.user.role === 'member' && auth.currentUser) {
        const fbUser = auth.currentUser;
        const fbUid = fbUser.uid;
        const isDel = await isDeletedMemberInFirestore(fbUid, data.user.phone, data.user.created_at).catch(() => false);
        if (isDel) {
          onLogoutRef.current('এই অ্যাকাউন্টটি ডিলিট করা হয়েছে। অনুগ্রহ করে নতুন করে নিবন্ধন করুন।');
          return;
        }

        if (!isFirebaseDirectMode()) {
          const [fsProfileRes, fsTopups, fsOrders, fsTransactions, fsWithdrawals, fsPayAccounts] =
            await Promise.all([
              fetchMemberFromFirestoreDetailed(fbUid),
              fetchMemberTopupsFromFirestore(fbUid).catch(() => []),
              fetchOrdersFromFirestore(fbUid).catch(() => []),
              fetchMemberTransactionsFromFirestore(fbUid).catch(() => []),
              fetchMemberWithdrawalsFromFirestore(fbUid).catch(() => []),
              fetchMemberPaymentAccountsFromFirestore(fbUid).catch(() => []),
            ]);
          const fsProfile = fsProfileRes.snapshot;

          // Never auto-create/overwrite a missing or errored Firestore member doc from background loadMe()
          if (fsProfile) {
            effectiveUser = {
              ...data.user,
              name: fsProfile.name || data.user.name,
              status: fsProfile.status,
              suspension_reason: fsProfile.suspension_reason ?? data.user.suspension_reason,
              wallet_balance: fsProfile.wallet_balance,
              topup_wallet_balance: fsProfile.topup_wallet_balance,
              pending_amount: fsProfile.pending_amount,
              received_amount: fsProfile.received_amount,
              referral_bonus_total: fsProfile.referral_bonus_total,
              product_bonus_total: fsProfile.product_bonus_total,
              login_bonus_awarded: fsProfile.login_bonus_awarded ? 1 : 0,
            };

            if (fsTopups.length > 0) {
              const fsTopMap = new Map(fsTopups.map((t) => [t.request_number, t]));
              const seenTop = new Set<string>();
              const mergedTopups: TopupRequest[] = effectiveTopups.map((st) => {
                seenTop.add(st.request_number);
                const ft = fsTopMap.get(st.request_number);
                if (!ft) return st;
                const preferFsStatus = st.status === 'pending' && ft.status !== 'pending';
                return {
                  ...st,
                  status: preferFsStatus ? ft.status : st.status,
                  verified_by: preferFsStatus ? ft.verified_by ?? st.verified_by : st.verified_by,
                  admin_note: preferFsStatus ? ft.admin_note ?? st.admin_note : st.admin_note,
                  verified_at: preferFsStatus ? ft.verified_at ?? st.verified_at : st.verified_at,
                  screenshot_url: st.screenshot_url || ft.screenshot_url || null,
                };
              });
              for (const ft of fsTopups) {
                if (!seenTop.has(ft.request_number)) {
                  mergedTopups.push(ft);
                }
              }
              mergedTopups.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
              effectiveTopups = mergedTopups;
            }

            if (fsOrders.length > 0) {
              const fsOrdMap = new Map(fsOrders.map((o) => [o.order_number, o]));
              const seenOrd = new Set<string>();
              const mergedOrders: OrderRecord[] = effectiveOrders.map((so) => {
                seenOrd.add(so.order_number);
                const fo = fsOrdMap.get(so.order_number);
                if (!fo) return so;
                const useFsStatus =
                  (['completed', 'cancelled', 'refunded', 'paused'].includes(String(fo.status)) &&
                    !['completed', 'cancelled', 'refunded'].includes(String(so.status)) &&
                    fo.status !== so.status) ||
                  (String(so.status) === 'paused' && ['waiting_24h', 'claim_window_open', 'active'].includes(String(fo.status)));
                const maxDays = Math.max(Number(so.days_claimed || 0), Number(fo.days_claimed || 0));
                return {
                  ...so,
                  days_claimed: maxDays,
                  status: useFsStatus ? fo.status : so.status,
                };
              });
              for (const fo of fsOrders) {
                if (!seenOrd.has(fo.order_number)) {
                  mergedOrders.push(fo);
                }
              }
              mergedOrders.sort((a, b) => (a.ordered_at < b.ordered_at ? 1 : -1));
              effectiveOrders = mergedOrders;
            }

            if (fsWithdrawals.length > 0) {
              const fsWdMap = new Map(fsWithdrawals.map((w) => [w.request_number, w]));
              const seenWd = new Set<string>();
              const mergedWd: WithdrawRequest[] = effectiveWithdrawals.map((sw) => {
                seenWd.add(sw.request_number);
                const fw = fsWdMap.get(sw.request_number);
                if (!fw) return sw;
                const preferFsStatus = sw.status === 'pending' && fw.status !== 'pending';
                return {
                  ...sw,
                  status: preferFsStatus ? fw.status : sw.status,
                  admin_note: preferFsStatus ? fw.admin_note ?? sw.admin_note : sw.admin_note,
                  processed_at: preferFsStatus ? fw.processed_at ?? sw.processed_at : sw.processed_at,
                };
              });
              for (const fw of fsWithdrawals) {
                if (!seenWd.has(fw.request_number)) {
                  mergedWd.push(fw);
                }
              }
              mergedWd.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
              effectiveWithdrawals = mergedWd;
            }

            if (fsTransactions.length > 0) {
              const seenTx = new Set(effectiveTransactions.map((tx) => tx.tx_number));
              const extraTx = fsTransactions.filter((tx) => !seenTx.has(tx.tx_number));
              if (extraTx.length > 0) {
                effectiveTransactions = [...effectiveTransactions, ...extraTx].sort((a, b) =>
                  a.created_at < b.created_at ? 1 : -1
                );
              }
            }

            if (effectivePayAccounts.length === 0 && fsPayAccounts.length > 0) {
              effectivePayAccounts = fsPayAccounts;
            }

            // Reconcile local SQLite cache FROM authoritative Firestore when SQLite is behind
            const sqliteBehind =
              Math.abs(Number(data.user.topup_wallet_balance || 0) - Number(fsProfile.topup_wallet_balance || 0)) > 0.01 ||
              Math.abs(Number(data.user.wallet_balance || 0) - Number(fsProfile.wallet_balance || 0)) > 0.01 ||
              fsTopups.some((ft) => {
                const st = (data.topups || []).find((x: TopupRequest) => x.request_number === ft.request_number);
                return !st || (st.status === 'pending' && ft.status !== 'pending');
              });

            if (sqliteBehind && Date.now() - lastReconcileAtRef.current > 15000) {
              lastReconcileAtRef.current = Date.now();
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
                        firestorePaymentAccounts: fsPayAccounts,
                      }),
                    },
                    null
                  )
                )
                .catch(() => {});
            }
          }
        }
      }

      setUser(effectiveUser);
      saveCachedMemberProfile(effectiveUser);
      setPaymentAccounts(effectivePayAccounts);
      setPaymentChangeRequests(data.paymentChangeRequests || []);
      if (!data.ordersFetchFailed) {
        setOrders(effectiveOrders);
        setProductPurchaseCounts(data.productPurchaseCounts || {});
        setProductPurchaseCountsBySlug(data.productPurchaseCountsBySlug || {});
      }
      setDailyLedgers(data.dailyLedgers || []);
      setTransactions(effectiveTransactions);
      setTopups(effectiveTopups);
      setWithdrawals(effectiveWithdrawals);
      setReferrals(data.referrals || []);
      if (data.teamTiers) {
        setTeamTiers(data.teamTiers);
      }
      setNotifications(data.notifications || []);
      setTodayReceived(Number(data.todayReceived || 0));
      setYesterdayReceived(Number(data.yesterdayReceived || 0));
      if (data.weeklySalary) {
        setWeeklySalary(data.weeklySalary);
      }
      setSupportUnreadCount(Number((data as any).supportUnreadCount || 0));
    } catch (err: any) {
      if (err && err.status === 401) {
        await authPersistenceReady;
        const fbUser = auth.currentUser;
        if (fbUser) {
          const [isDel, fsSnap] = await Promise.all([
            isDeletedMemberInFirestore(fbUser.uid, null).catch(() => false),
            fetchMemberFromFirestoreDetailed(fbUser.uid),
          ]);
          if (!isDel && (fsSnap.errorCode || fsSnap.exists)) {
            return;
          }
        } else {
          const tok = getCustomerToken();
          if (tok && !tok.startsWith('fb_direct_')) {
            try {
              const serverRes = await fetchServerSessionMe<{
                user?: UserProfile;
                firebaseCustomToken?: string;
              }>(tok, { withFirebaseToken: true });
              if (serverRes?.user && serverRes.user.role === 'member') {
                // Do NOT overwrite UI balance state with stale Express SQLite data while Firebase hydrates
                if (serverRes.firebaseCustomToken) {
                  await signInWithCustomToken(auth, serverRes.firebaseCustomToken).catch(() => {});
                }
                return;
              }
            } catch (srvErr: any) {
              if (!srvErr || srvErr.status !== 401) {
                return;
              }
            }
          }
        }
        onLogoutRef.current(
          typeof err?.message === 'string' && err.message.trim()
            ? err.message.trim()
            : 'আপনার লগইন সেশন যাচাই করা যায়নি। অনুগ্রহ করে আবার লগইন করুন।'
        );
      }
    }
  }, []);

  useEffect(() => {
    const applyFirestoreProducts = (fsProducts: Product[]) => {
      const nextMap: Record<string, Product> = {};
      for (const fp of fsProducts) {
        nextMap[fp.slug] = fp;
      }
      firestoreProductsMapRef.current = nextMap;
      const activeList = sortProductsByPrice(fsProducts.filter((p) => normalizeProductActiveFlag(p) === 1));
      if (activeList.length > 0) {
        setProducts(activeList);
        setOrderModalProduct((prev) =>
          prev ? activeList.find((x) => x.slug === prev.slug || x.id === prev.id) || prev : null
        );
      }
    };

    fetchProductsFromFirestore()
      .then((fsProds) => {
        if (fsProds.length > 0) applyFirestoreProducts(fsProds);
      })
      .catch(() => {});
    fetchAppSettingsFromFirestore()
      .then((fsSettings) => {
        if (fsSettings) {
          firestoreHasSettingsRef.current = true;
          setSettings((prev) => ({ ...prev, ...fsSettings }));
          if (fsSettings.custom_logo_url !== undefined) {
            setBrandLogoUrl(fsSettings.custom_logo_url || '');
          }
        }
      })
      .catch(() => {});

    const unsubMaint = subscribeMaintenanceState((st) => {
      setFbMaint(st);
    });
    const unsubFbSettings = subscribeAppSettingsFromFirestore((fsSettings) => {
      firestoreHasSettingsRef.current = true;
      setSettings((prev) => ({ ...prev, ...fsSettings }));
      if (fsSettings.custom_logo_url !== undefined) {
        setBrandLogoUrl(fsSettings.custom_logo_url || '');
      }
      if (fsSettings.config_version) {
        setConfigVersion(fsSettings.config_version);
      }
    });
    const unsubFbChannels = subscribePaymentChannelsFromFirestore((chSettings) => {
      firestoreHasSettingsRef.current = true;
      setSettings((prev) => ({ ...prev, ...chSettings }));
      loadActiveTopupNumbers(false);
    });
    const unsubFbProducts = subscribeProductsFromFirestore((fsProducts) => {
      applyFirestoreProducts(fsProducts);
    });
    let unsubFbMember: () => void = () => {};
    let unsubFbCollections: () => void = () => {};
    let currentSubscribedUid = '';
    const unsubAuthState = onAuthStateChanged(auth, (fbUser) => {
      const nextUid = fbUser?.uid || '';
      if (nextUid === currentSubscribedUid) return;
      unsubFbMember();
      unsubFbCollections();
      currentSubscribedUid = nextUid;
      if (nextUid) {
        unsubFbMember = subscribeMemberFromFirestore(
          nextUid,
          (fbMember) => {
            setUser((prev) => {
              const nextUser = {
                ...prev,
                name: fbMember.name || prev.name,
                status: fbMember.status,
                suspension_reason: fbMember.suspension_reason ?? prev.suspension_reason,
                wallet_balance: fbMember.wallet_balance,
                topup_wallet_balance: fbMember.topup_wallet_balance,
                pending_amount: fbMember.pending_amount,
                received_amount: fbMember.received_amount,
                referral_bonus_total: fbMember.referral_bonus_total,
                product_bonus_total: fbMember.product_bonus_total,
                login_bonus_awarded: fbMember.login_bonus_awarded ? 1 : 0,
              };
              saveCachedMemberProfile(nextUser);
              return nextUser;
            });
          },
          () => {
            onLogoutRef.current('আপনার অ্যাকাউন্টটি ডিলিট করা হয়েছে বা পাওয়া যায়নি।');
          }
        );
        unsubFbCollections = subscribeMemberLiveCollections(nextUid, {
          onDataChanged: () => {
            void loadMe(true);
          },
          onTargetChanged: () => {
            void loadTargetStatusRef.current();
          },
        });
      } else {
        unsubFbMember = () => {};
        unsubFbCollections = () => {};
      }
    });
    loadLiveConfig();
    loadMe();
    const refreshAll = () => {
      loadLiveConfig();
      loadMe();
    };
    const handleOnlineSync = async () => {
      setSyncingOnReconnect(true);
      try {
        await Promise.all([
          loadLiveConfig(),
          loadMe(),
          loadActiveTopupNumbers(false),
        ]);
        showToast(
          'ok',
          isBn
            ? 'ইন্টারনেট সংযোগ ফিরেছে — ডেটা স্বয়ংক্রিয়ভাবে সিঙ্ক হয়েছে!'
            : 'Internet connection restored — data synced automatically!'
        );
      } finally {
        setTimeout(() => setSyncingOnReconnect(false), 1200);
      }
    };
    const pollIntervalMs = 30000;
    const poll = setInterval(() => {
      if (document.visibilityState === 'visible') refreshAll();
    }, pollIntervalMs);
    const onFocus = () => refreshAll();
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refreshAll();
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', handleOnlineSync);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      unsubMaint();
      unsubFbSettings();
      unsubFbChannels();
      unsubFbProducts();
      unsubAuthState();
      unsubFbMember();
      unsubFbCollections();
      clearInterval(poll);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', handleOnlineSync);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadLiveConfig, loadMe, loadActiveTopupNumbers, showToast]);

  const loadTimedBonusStatus = useCallback(async () => {
    setTimedBonusLoading(true);
    try {
      const data = await apiFetch<{
        activeCode: string | null;
        slotHourLabel: string;
        remainingClaims: number;
        maxClaims: number;
        alreadyClaimed: boolean;
        claimedReward: number | null;
        nextDropLabel: string;
        scheduleLabels: string[];
      }>('/api/bonus-codes/status');
      setTimedBonusStatus(data);
    } catch {
      // ignore transient status load errors
    } finally {
      setTimedBonusLoading(false);
    }
  }, []);

  const [targetStatus, setTargetStatus] = useState<any>(null);

  const loadTargetStatus = useCallback(async () => {
    try {
      const res = await apiFetch<any>('/api/target/status');
      if (res && res.ok) {
        setTargetStatus(res);
      }
    } catch {
      // ignore
    }
  }, []);
  loadTargetStatusRef.current = loadTargetStatus;

  useEffect(() => {
    if (bonusModalOpen) {
      loadTimedBonusStatus();
    }
  }, [bonusModalOpen, loadTimedBonusStatus]);

  const approvedTopupCount = topups.filter((t) => t.status === 'approved').length;

  useEffect(() => {
    if (subPage === 'topup' || subPage === 'topup_cashier') {
      loadActiveTopupNumbers(false);
    }
    if (subPage === 'target') {
      loadTargetStatus();
    }
  }, [subPage, user.topup_wallet_balance, approvedTopupCount, loadActiveTopupNumbers, loadTargetStatus]);

  useEffect(() => {
    if (subPage !== 'my_products') return;
    setNowMs(Date.now());
    const tick = setInterval(() => {
      if (document.visibilityState === 'visible') {
        setNowMs(Date.now());
      }
    }, 1000);
    return () => clearInterval(tick);
  }, [subPage]);

  function copyValue(val: string) {
    navigator.clipboard?.writeText(val).catch(() => {});
    setCopiedText(val);
    showToast('ok', isBn ? 'অনুলিপি (Copy) করা হয়েছে!' : 'Copied to clipboard!');
    setTimeout(() => setCopiedText(''), 2000);
  }

  async function handleConfirmOrder(qtyOverride?: number) {
    if (!orderModalProduct) return;
    if (busy || inFlightActionRef.current) {
      showToast('err', isBn ? 'অপেক্ষা করুন, আগের কাজটি সম্পন্ন হচ্ছে...' : 'Please wait, the previous request is processing...');
      return;
    }
    const isSoldOut =
      Number(orderModalProduct.stock_qty ?? 0) <= 0 ||
      orderModalProduct.availability_status === 'out_of_stock';
    if (isSoldOut) {
      const msg = isBn
        ? 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন — দুঃখিত, এই পণ্যটির স্টক শেষ (Sold Out)।'
        : 'Failed, please try again — Sorry, this product is sold out.';
      setActionFeedback({ scope: 'order', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    const effectiveQty = Math.max(1, Math.floor(Number(qtyOverride ?? orderQty) || 1));
    const alreadyBought = Number(
      (orderModalProduct.slug && productPurchaseCountsBySlug[orderModalProduct.slug]) ??
        productPurchaseCounts[orderModalProduct.id] ??
        0
    );
    const prodMaxPerUser = Math.max(1, Number(orderModalProduct.max_per_user || 1));
    if (alreadyBought >= prodMaxPerUser) {
      const msg = isBn
        ? 'আপনার এই পণ্য কেনার সীমা শেষ, তাই এটি আর কেনা যাবে না'
        : 'You have reached the purchase limit for this product, so it cannot be bought again.';
      setActionFeedback({ scope: 'order', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    if (alreadyBought + effectiveQty > prodMaxPerUser) {
      const rem = Math.max(0, prodMaxPerUser - alreadyBought);
      const msg = isBn
        ? `এই পণ্যটি আপনি আর ${rem}টি কিনতে পারবেন (সর্বোচ্চ সীমা ${prodMaxPerUser}টি)।`
        : `You can only buy ${rem} more of this product (max limit ${prodMaxPerUser}).`;
      setActionFeedback({ scope: 'order', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    setActionFeedback(null);
    inFlightActionRef.current = true;
    setBusy(true);
    try {
      const clientRequestId = `ord_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const res = await withActionTimeout(
        apiFetch<{
          message: string;
          order?: OrderRecord;
          productSlug?: string;
          totalCost?: number;
          totalPendingForOrder?: number;
          productBonusAmount?: number;
          isFirstProductOrder?: boolean;
          inviteBonusAmount?: number;
        }>('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            productId: orderModalProduct.id,
            productSlug: orderModalProduct.slug,
            productNameBn: orderModalProduct.name_bn,
            quantity: effectiveQty,
            clientRequestId,
          }),
        })
      );
      const okMsg = isBn
        ? `সফল হয়েছে — ${res.message || 'পণ্য অর্ডার সফলভাবে সম্পন্ন হয়েছে।'}`
        : `Success — ${localizeMessage(res.message || 'Product order completed successfully.', false)}`;
      setActionFeedback({ scope: 'order', type: 'ok', text: okMsg });
      showToast('ok', okMsg);
      setOrderModalProduct(null);
      setOrderQty(1);
      setSubPage('my_products');
      await Promise.allSettled([loadMe(true), loadLiveConfig()]);
    } catch (err: any) {
      console.error('[FRUVELLA Order Error]', err);
      const rawCode = err?.code ? String(err.code) : '';
      const rawMsg = String(err?.message || '').trim();
      const baseMsg = rawCode && rawMsg && !rawMsg.includes(rawCode) ? `[${rawCode}] ${rawMsg}` : rawMsg || (rawCode ? `[${rawCode}]` : '');
      const errMsg = baseMsg
        ? isBn
          ? `ব্যর্থ হয়েছে, আবার চেষ্টা করুন: ${baseMsg}`
          : `Failed, please try again: ${localizeMessage(baseMsg, false)}`
        : isBn
          ? 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন'
          : 'Failed, please try again';
      setActionFeedback({ scope: 'order', type: 'err', text: errMsg });
      showToast('err', errMsg);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  }

  async function handleClaimOrder(orderId: number | string) {
    if (busy || inFlightActionRef.current) {
      showToast('err', isBn ? 'অপেক্ষা করুন, আগের কাজটি সম্পন্ন হচ্ছে...' : 'Please wait, the previous request is processing...');
      return;
    }
    setActionFeedback(null);
    inFlightActionRef.current = true;
    setBusy(true);
    try {
      const clientRequestId = `clm_${String(orderId)}_${new Date().toISOString().slice(0, 10)}`;
      const res = await withActionTimeout(
        apiFetch<{
          message: string;
          order?: OrderRecord;
          payoutAmt?: number;
          claimedDay?: number;
        }>(`/api/orders/${encodeURIComponent(String(orderId))}/claim`, {
          method: 'POST',
          body: JSON.stringify({ clientRequestId }),
        })
      );
      const okMsg = isBn
        ? `সফল হয়েছে — ${res.message || 'দৈনিক আয় যুক্ত হয়েছে।'}`
        : `Success — ${localizeMessage(res.message || 'Daily income added to your wallet.', false)}`;
      setActionFeedback({ scope: 'claim', type: 'ok', text: okMsg });
      showToast('ok', okMsg);
      await loadMe(true).catch(() => {});
    } catch (err: any) {
      console.error('[FRUVELLA Claim Order Error]', err);
      const rawCode = err?.code ? String(err.code) : '';
      const rawMsg = String(err?.message || '').trim();
      const baseMsg = rawCode && rawMsg && !rawMsg.includes(rawCode) ? `[${rawCode}] ${rawMsg}` : rawMsg || (rawCode ? `[${rawCode}]` : '');
      const errMsg = baseMsg
        ? isBn
          ? `ব্যর্থ হয়েছে, আবার চেষ্টা করুন: ${baseMsg}`
          : `Failed, please try again: ${localizeMessage(baseMsg, false)}`
        : isBn
          ? 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন'
          : 'Failed, please try again';
      setActionFeedback({ scope: 'claim', type: 'err', text: errMsg });
      showToast('err', errMsg);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  }

  async function handleClaimWeeklySalary(tierCount: number) {
    if (busy || inFlightActionRef.current) {
      showToast('err', isBn ? 'অপেক্ষা করুন, আগের কাজটি সম্পন্ন হচ্ছে...' : 'Please wait, the previous request is processing...');
      return;
    }
    setActionFeedback(null);
    inFlightActionRef.current = true;
    setBusy(true);
    try {
      const clientRequestId = `wsl_${tierCount}_${Date.now()}`;
      const res = await withActionTimeout(
        apiFetch<{
          message: string;
          rewardAmount?: number;
          weekKey?: string;
          tierCount?: number;
        }>('/api/weekly-salary/claim', {
          method: 'POST',
          body: JSON.stringify({ tierCount, clientRequestId }),
        })
      );
      if (!isFirebaseDirectMode() && !isFirestoreAuthoritativePath('/api/weekly-salary/claim') && auth.currentUser && res.rewardAmount && res.weekKey) {
        const tCount = Number(res.tierCount || tierCount);
        await withActionTimeout(
          syncCustomerBonusCreditToFirestore(auth.currentUser.uid, {
            lockTxId: `WSL_${auth.currentUser.uid}_${res.weekKey}_T${tCount}`,
            type: 'referral_bonus',
            amount: Number(res.rewardAmount),
            referenceId: `${res.weekKey}-T${tCount}`,
            descriptionBn: `সাপ্তাহিক বেতন বোনাস (${tCount} জন আমন্ত্রণ পূর্ণ)`,
            weeklyClaim: { weekKey: res.weekKey, tierCount: tCount },
          })
        );
      }
      const okMsg = isBn ? `সফল হয়েছে — ${res.message}` : `Success — ${localizeMessage(res.message, false)}`;
      setActionFeedback({ scope: 'weekly', type: 'ok', text: okMsg });
      showToast('ok', okMsg);
      await loadMe(true).catch(() => {});
    } catch (err: any) {
      console.error('[FRUVELLA Weekly Claim Error]', err);
      const rawMsg = String(err?.message || '').trim();
      const errMsg = rawMsg
        ? isBn
          ? `ব্যর্থ হয়েছে, আবার চেষ্টা করুন: ${rawMsg}`
          : `Failed, please try again: ${localizeMessage(rawMsg, false)}`
        : isBn
          ? 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন'
          : 'Failed, please try again';
      setActionFeedback({ scope: 'weekly', type: 'err', text: errMsg });
      showToast('err', errMsg);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  }

  async function handleClaimTarget(cycleIndex: number) {
    if (busy || inFlightActionRef.current) {
      showToast('err', isBn ? 'অপেক্ষা করুন, আগের কাজটি সম্পন্ন হচ্ছে...' : 'Please wait, the previous request is processing...');
      return;
    }
    setActionFeedback(null);
    inFlightActionRef.current = true;
    setBusy(true);
    try {
      const res = await withActionTimeout(
        apiFetch<{
          message: string;
          rewardAmount?: number;
          cycleIndex?: number;
        }>('/api/target/claim', {
          method: 'POST',
          body: JSON.stringify({ cycleIndex }),
        })
      );
      if (!isFirebaseDirectMode() && !isFirestoreAuthoritativePath('/api/target/claim') && auth.currentUser && res.rewardAmount && res.cycleIndex) {
        const cIdx = Math.max(1, Number(res.cycleIndex));
        await withActionTimeout(
          syncCustomerBonusCreditToFirestore(auth.currentUser.uid, {
            lockTxId: `TRG_${auth.currentUser.uid}_C${cIdx}`,
            type: 'target_bonus',
            amount: Number(res.rewardAmount),
            referenceId: `target_cycle_${cIdx - 1}`,
            descriptionBn: `টার্গেট বোনাস (${cIdx}ম সাইকেল)`,
            targetClaimCycle: cIdx,
          })
        );
      }
      const okMsg = isBn
        ? `সফল হয়েছে — ${res.message || 'টার্গেট বোনাস যুক্ত হয়েছে।'}`
        : `Success — ${localizeMessage(res.message || 'Target bonus added to your wallet.', false)}`;
      setActionFeedback({ scope: 'target', type: 'ok', text: okMsg });
      showToast('ok', okMsg);
      await Promise.allSettled([loadTargetStatus(), loadMe(true)]);
    } catch (err: any) {
      console.error('[FRUVELLA Target Claim Error]', err);
      const rawMsg = String(err?.message || '').trim();
      const errMsg = rawMsg
        ? isBn
          ? `ব্যর্থ হয়েছে, আবার চেষ্টা করুন: ${rawMsg}`
          : `Failed, please try again: ${localizeMessage(rawMsg, false)}`
        : isBn
          ? 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন'
          : 'Failed, please try again';
      setActionFeedback({ scope: 'target', type: 'err', text: errMsg });
      showToast('err', errMsg);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  }

  async function handleClaimTimedBonus(e: React.FormEvent) {
    e.preventDefault();
    if (busy || inFlightActionRef.current) {
      showToast('err', isBn ? 'অপেক্ষা করুন, আগের কাজটি সম্পন্ন হচ্ছে...' : 'Please wait, the previous request is processing...');
      return;
    }
    const code = (timedBonusCodeInput || timedBonusStatus?.activeCode || '').trim().toUpperCase();
    if (!code) {
      const msg = isBn
        ? 'ব্যর্থ হয়েছে — অনুগ্রহ করে সক্রিয় বোনাস কোড লিখুন।'
        : 'Failed — Please enter an active bonus code.';
      setActionFeedback({ scope: 'timed_bonus', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    setActionFeedback(null);
    inFlightActionRef.current = true;
    setBusy(true);
    try {
      const clientRequestId = `tbc_${code}_${Date.now()}`;
      const res = await withActionTimeout(
        apiFetch<{ message: string; amount?: number; code?: string }>('/api/bonus-codes/claim', {
          method: 'POST',
          body: JSON.stringify({ code, clientRequestId }),
        })
      );
      if (!isFirebaseDirectMode() && !isFirestoreAuthoritativePath('/api/bonus-codes/claim') && auth.currentUser && res.amount) {
        const usedCode = String(res.code || code);
        await syncCustomerBonusCreditToFirestore(auth.currentUser.uid, {
          lockTxId: `BNC_${usedCode}_${auth.currentUser.uid}`,
          type: 'product_bonus',
          amount: Number(res.amount),
          referenceId: usedCode,
          descriptionBn: `দৈনিক বোনাস কোড (${usedCode})`,
        });
      }
      const okMsg = isBn ? `সফল হয়েছে — ${res.message}` : `Success — ${localizeMessage(res.message, false)}`;
      setActionFeedback({ scope: 'timed_bonus', type: 'ok', text: okMsg });
      showToast('ok', okMsg);
      setTimedBonusCodeInput('');
      await Promise.allSettled([loadMe(true), loadTimedBonusStatus()]);
    } catch (err: any) {
      console.error('[FRUVELLA Timed Bonus Error]', err);
      const errMsg = err?.message
        ? isBn
          ? `ব্যর্থ হয়েছে, আবার চেষ্টা করুন: ${err.message}`
          : `Failed, please try again: ${localizeMessage(err.message, false)}`
        : isBn
          ? 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন'
          : 'Failed, please try again';
      setActionFeedback({ scope: 'timed_bonus', type: 'err', text: errMsg });
      showToast('err', errMsg);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  }

  async function handleTopupSubmit(e: React.FormEvent, screenshotDataUrl?: string) {
    e.preventDefault();
    if (busy || inFlightActionRef.current) {
      showToast('err', isBn ? 'অপেক্ষা করুন, আগের কাজটি সম্পন্ন হচ্ছে...' : 'Please wait, the previous request is processing...');
      return;
    }
    if (!screenshotDataUrl) {
      const msg = isBn
        ? 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন — দয়া করে পেমেন্ট স্ক্রিনশট দিন।'
        : 'Failed, please try again — Please attach your payment screenshot.';
      setActionFeedback({ scope: 'topup', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    setActionFeedback(null);
    inFlightActionRef.current = true;
    setBusy(true);
    try {
      const submittedWalletNumber = activeDepositNumbers[topupChannel] || '';
      const clientRequestId = `top_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const res = await withActionTimeout(
        apiFetch<{ topup: TopupRequest }>('/api/topups', {
          method: 'POST',
          body: JSON.stringify({
            amount: Number(topupAmount),
            channel: topupChannel,
            trxId: topupTrxId,
            submittedWalletNumber,
            screenshotUrl: screenshotDataUrl,
            clientRequestId,
          }),
        })
      );
      const savedTopup: TopupRequest = {
        ...res.topup,
        screenshot_url: res.topup?.screenshot_url || screenshotDataUrl,
      };
      if (!isFirebaseDirectMode() && !isFirestoreAuthoritativePath('/api/topups') && auth.currentUser) {
        await withActionTimeout(syncMemberTopupToFirestore(auth.currentUser.uid, savedTopup));
      }
      const okMsg = isBn
        ? `সফল হয়েছে — রিচার্জ অনুরোধ (${savedTopup.request_number}) জমা হয়েছে।`
        : `Success — Top-up request (${savedTopup.request_number}) submitted.`;
      setActionFeedback({ scope: 'topup', type: 'ok', text: okMsg });
      showToast('ok', okMsg);
      setActivePendingTopup(savedTopup);
      setEditTrxInput(savedTopup.trx_id);
      setTopupTrxId('');
      setSubPage('topup_pending');
      await Promise.allSettled([loadMe(true), loadActiveTopupNumbers(false)]);
    } catch (err: any) {
      console.error('[FRUVELLA Topup Error]', err);
      const rawMsg = String(err?.message || '').trim();
      const errMsg = rawMsg
        ? isBn
          ? `ব্যর্থ হয়েছে, আবার চেষ্টা করুন: ${rawMsg}`
          : `Failed, please try again: ${localizeMessage(rawMsg, false)}`
        : isBn
          ? 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন'
          : 'Failed, please try again';
      setActionFeedback({ scope: 'topup', type: 'err', text: errMsg });
      showToast('err', errMsg);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  }

  async function handleUpdatePendingTrx() {
    if (!activePendingTopup || !editTrxInput.trim() || busy || inFlightActionRef.current) return;
    inFlightActionRef.current = true;
    setBusy(true);
    try {
      const res = await withActionTimeout(
        apiFetch<{ topup: TopupRequest }>(
          `/api/topups/${encodeURIComponent(String(activePendingTopup.request_number || activePendingTopup.id))}/trx`,
          {
            method: 'PATCH',
            body: JSON.stringify({ trxId: editTrxInput.trim() }),
          }
        )
      );
      if (!isFirebaseDirectMode() && !isFirestoreAuthoritativePath('/api/topups') && auth.currentUser && activePendingTopup.request_number) {
        await updateMemberPendingTopupTrxInFirestore(
          auth.currentUser.uid,
          activePendingTopup.request_number,
          editTrxInput.trim()
        );
      }
      setActivePendingTopup(res.topup);
      const okMsg = isBn
        ? 'সফল হয়েছে — ট্রানজ্যাকশন আইডি সংশোধন করা হয়েছে।'
        : 'Success — Transaction ID updated.';
      setActionFeedback({ scope: 'topup', type: 'ok', text: okMsg });
      showToast('ok', okMsg);
      await loadMe(true).catch(() => {});
    } catch (err: any) {
      console.error('[FRUVELLA Update Trx Error]', err);
      const errMsg = err?.message
        ? isBn
          ? `ব্যর্থ হয়েছে, আবার চেষ্টা করুন: ${err.message}`
          : `Failed, please try again: ${localizeMessage(err.message, false)}`
        : isBn
          ? 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন'
          : 'Failed, please try again';
      setActionFeedback({ scope: 'topup', type: 'err', text: errMsg });
      showToast('err', errMsg);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  }

  async function handleWithdrawSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || inFlightActionRef.current) {
      showToast('err', isBn ? 'অপেক্ষা করুন, আগের কাজটি সম্পন্ন হচ্ছে...' : 'Please wait, the previous request is processing...');
      return;
    }
    if (orders.length === 0) {
      const msg = isBn
        ? 'এই টাকা উঠাতে হলে আপনাকে আগে পণ্য কিনতে হবে। তারপর থেকে আপনার জন্য উত্তোলন সবসময়ের জন্য চালু হয়ে যাবে। ধন্যবাদ'
        : 'To withdraw funds, please purchase a product first. Withdrawals will remain enabled permanently afterward. Thank you.';
      setActionFeedback({ scope: 'withdraw', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    if (!primaryPayAccount) {
      const msg = isBn
        ? 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন — প্রথমে আপনার বিকাশ বা নগদ অ্যাকাউন্ট যুক্ত করুন।'
        : 'Failed, please try again — Please link your bKash or Nagad account first.';
      setActionFeedback({ scope: 'withdraw', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    const numAmt = Number(withdrawAmount);
    if (!Number.isFinite(numAmt) || numAmt < minWithdraw || numAmt > 50000) {
      const msg = isBn
        ? `ব্যর্থ হয়েছে, আবার চেষ্টা করুন — উত্তোলনের পরিমাণ ৳${minWithdraw} থেকে ৳50,000-এর মধ্যে হতে হবে।`
        : `Failed, please try again — Withdrawal amount must be between ৳${minWithdraw} and ৳50,000.`;
      setActionFeedback({ scope: 'withdraw', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    if (numAmt > Number(user.wallet_balance || 0)) {
      const msg = isBn
        ? 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন — আপনার মূল ওয়ালেটে পর্যাপ্ত ব্যালেন্স নেই।'
        : 'Failed, please try again — Insufficient balance in your main wallet.';
      setActionFeedback({ scope: 'withdraw', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }

    setActionFeedback(null);
    inFlightActionRef.current = true;
    setBusy(true);
    try {
      const clientRequestId = `wdr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const res = await withActionTimeout(
        apiFetch<{
          message: string;
          withdrawal?: WithdrawRequest;
          wallet_balance?: number | null;
        }>('/api/withdrawals', {
          method: 'POST',
          body: JSON.stringify({
            amount: numAmt,
            paymentAccountId: primaryPayAccount?.id,
            clientRequestId,
          }),
        })
      );
      if (!isFirebaseDirectMode() && !isFirestoreAuthoritativePath('/api/withdrawals') && auth.currentUser && res.withdrawal) {
        await withActionTimeout(syncCustomerWithdrawToFirestore(auth.currentUser.uid, res.withdrawal));
      }
      const okMsg = isBn
        ? `সফল হয়েছে — ${res.message || 'উইথড্র অনুরোধ জমা হয়েছে।'}`
        : `Success — ${localizeMessage(res.message || 'Withdrawal request submitted.', false)}`;
      setActionFeedback({ scope: 'withdraw', type: 'ok', text: okMsg });
      showToast('ok', okMsg);
      setWithdrawAmount('');
      setSubPage('withdraw_history');
      await loadMe(true).catch(() => {});
    } catch (err: any) {
      console.error('[FRUVELLA Withdraw Error]', err);
      const rawMsg = String(err?.message || '').trim();
      const errMsg = rawMsg
        ? isBn
          ? `ব্যর্থ হয়েছে, আবার চেষ্টা করুন: ${rawMsg}`
          : `Failed, please try again: ${localizeMessage(rawMsg, false)}`
        : isBn
          ? 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন'
          : 'Failed, please try again';
      setActionFeedback({ scope: 'withdraw', type: 'err', text: errMsg });
      showToast('err', errMsg);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  }

  async function handleRequestAiOtp(
    purpose: 'payment_account_change' | 'password_change',
    proof: string
  ): Promise<{ ok: boolean; otpCode?: string; message: string } | null> {
    if (aiOtpBusy || busy || inFlightActionRef.current) return null;
    const scope = purpose === 'payment_account_change' ? 'payment_account' : 'password';
    setAiOtpBusy(true);
    setActionFeedback(null);
    try {
      const res = await withActionTimeout(
        apiFetch<{ ok: boolean; otpCode: string; message: string }>('/api/auth/otp/ai-issue', {
          method: 'POST',
          body: JSON.stringify({ purpose, proof }),
        })
      );
      const localized = localizeMessage(res.message || '৬ সংখ্যার ২ মিনিটের OTP তৈরি হয়েছে।', isBn);
      showToast('ok', localized);
      return { ok: true, otpCode: res.otpCode, message: localized };
    } catch (err: any) {
      const msg = localizeMessage(String(err?.message || 'AI OTP তৈরি করা যায়নি।'), isBn);
      setActionFeedback({ scope, type: 'err', text: msg });
      showToast('err', msg);
      return { ok: false, message: msg };
    } finally {
      setAiOtpBusy(false);
    }
  }

  async function handleSavePaymentAccount(e: React.FormEvent) {
    e.preventDefault();
    if (busy || inFlightActionRef.current) return;
    setActionFeedback(null);
    const cleanHolder = payHolder.trim();
    const cleanNumber = payNumber.replace(/\D/g, '');
    const cleanOtp = payOtpCode.trim();
    if (cleanHolder.length < 2) {
      const msg = isBn ? 'সঠিক অ্যাকাউন্টধারীর নাম লিখুন।' : 'Please enter a valid account holder name.';
      setActionFeedback({ scope: 'payment_account', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    if (cleanNumber.length < 10) {
      const msg = isBn ? 'সঠিক ১১ সংখ্যার bKash বা Nagad নম্বর লিখুন।' : 'Please enter a valid 11-digit bKash or Nagad number.';
      setActionFeedback({ scope: 'payment_account', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    if (!/^\d{6}$/.test(cleanOtp)) {
      const msg = isBn ? '৬ সংখ্যার বৈধ OTP কোড লিখুন।' : 'Please enter a valid 6-digit OTP code.';
      setActionFeedback({ scope: 'payment_account', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    inFlightActionRef.current = true;
    setBusy(true);
    try {
      const res = await withActionTimeout(
        apiFetch<{
          message: string;
          paymentAccount?: {
            method: string;
            account_holder: string;
            account_number: string;
            is_primary?: number | boolean;
            updated_at?: string;
          };
        }>('/api/payment-accounts', {
          method: 'POST',
          body: JSON.stringify({
            method: payMethod,
            accountHolder: cleanHolder,
            accountNumber: payNumber.trim(),
            otpCode: cleanOtp,
          }),
        })
      );
      if (!isFirebaseDirectMode() && auth.currentUser && res.paymentAccount) {
        await withActionTimeout(syncMemberPaymentAccountToFirestore(auth.currentUser.uid, res.paymentAccount));
      }
      const localized = localizeMessage(res.message || 'সম্পন্ন হয়েছে।', isBn);
      setActionFeedback({ scope: 'payment_account', type: 'ok', text: localized });
      showToast('ok', localized);
      setPayOtpCode('');
      setSubPage(null);
      setTab('profile');
      await loadMe();
    } catch (err: any) {
      const msg = localizeMessage(String(err?.message || 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন।'), isBn);
      setActionFeedback({ scope: 'payment_account', type: 'err', text: msg });
      showToast('err', msg);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    if (busy || inFlightActionRef.current) return;
    setActionFeedback(null);
    const cleanOtp = passOtpCode.trim();
    if (!curPass) {
      const msg = isBn ? 'বর্তমান পাসওয়ার্ড লিখুন।' : 'Please enter your current password.';
      setActionFeedback({ scope: 'password', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    if (newPass.length < 6) {
      const msg = isBn ? 'নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।' : 'New password must be at least 6 characters.';
      setActionFeedback({ scope: 'password', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    if (!/^\d{6}$/.test(cleanOtp)) {
      const msg = isBn ? '৬ সংখ্যার বৈধ OTP কোড লিখুন।' : 'Please enter a valid 6-digit OTP code.';
      setActionFeedback({ scope: 'password', type: 'err', text: msg });
      showToast('err', msg);
      return;
    }
    inFlightActionRef.current = true;
    setBusy(true);
    try {
      const res = await withActionTimeout(
        apiFetch<{ message: string }>('/api/auth/change-password', {
          method: 'POST',
          body: JSON.stringify({
            currentPassword: curPass,
            newPassword: newPass,
            otpCode: cleanOtp,
          }),
        })
      );
      const saved = readSavedMemberCreds();
      if (saved && saved.phone === user.phone) {
        saveMemberCreds(user.phone, saved.remember ? newPass : undefined);
      }
      await syncFirebasePassword(newPass);
      const localized = localizeMessage(res.message || 'সম্পন্ন হয়েছে।', isBn);
      setActionFeedback({ scope: 'password', type: 'ok', text: localized });
      showToast('ok', localized);
      setCurPass('');
      setNewPass('');
      setPassOtpCode('');
      setSubPage(null);
      setTab('profile');
    } catch (err: any) {
      const msg = localizeMessage(String(err?.message || 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন।'), isBn);
      setActionFeedback({ scope: 'password', type: 'err', text: msg });
      showToast('err', msg);
    } finally {
      inFlightActionRef.current = false;
      setBusy(false);
    }
  }

  const primaryPayAccount = paymentAccounts[0] || null;
  const unreadCount = notifications.filter((n) => n.is_read === 0).length;
  const referralBonusAmt = Number(settings.referral_bonus_amount || 120);
  const feePercent = Number(settings.withdraw_fee_percent || 9);
  const withdrawTimeLabel = localizeMessage(settings.withdraw_time_label || '২৪ থেকে ৪৮ ঘণ্টা', isBn);
  const minWithdraw = Number(settings.min_withdraw || 200);
  const configuredBaseUrl = String(settings.site_base_url || '').trim().replace(/\/+$/, '');
  const isCleanProdBase = /^https:\/\/([a-z0-9-]+\.)?fruvella\.xyz$/i.test(configuredBaseUrl);
  const inviteBaseUrl = isCleanProdBase ? configuredBaseUrl : 'https://fruvella.xyz';
  const inviteLink = `${inviteBaseUrl}/?ref=${encodeURIComponent(user?.referral_code || '')}`;

  const tierBPct = Number(settings.referral_tier_b_percent ?? teamTiers.percents?.B ?? 15);
  const tierCPct = Number(settings.referral_tier_c_percent ?? teamTiers.percents?.C ?? 7);
  const tierDPct = Number(settings.referral_tier_d_percent ?? teamTiers.percents?.D ?? 4);
  const parseTierFixed = (val: unknown): number | null => {
    const s = String(val ?? '').trim();
    if (s === '') return null;
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
  };
  const tierBFixed = parseTierFixed(settings.referral_tier_b_amount);
  const tierCFixed = parseTierFixed(settings.referral_tier_c_amount);
  const tierDFixed = parseTierFixed(settings.referral_tier_d_amount);
  const bonusBasis = settings.referral_bonus_basis || 'daily_return';
  const getProductReferralTotals = (p: Product, qty = 1) => {
    const unitReturn =
      Number(p.total_return || 0) > 0
        ? Number(p.total_return)
        : Number(p.daily_return) * Math.max(1, Number(p.cycle_days || 1));
    const baseAmt = (bonusBasis === 'product_price' ? Number(p.price) : unitReturn) * qty;
    const prodB = parseTierFixed(p.tier_b_bonus);
    const prodC = parseTierFixed(p.tier_c_bonus);
    const prodD = parseTierFixed(p.tier_d_bonus);
    const effB = prodB !== null ? prodB : tierBFixed;
    const effC = prodC !== null ? prodC : tierCFixed;
    const effD = prodD !== null ? prodD : tierDFixed;
    return {
      b: effB !== null ? effB : Math.round(baseAmt * (tierBPct / 100) * 100) / 100,
      c: effC !== null ? effC : Math.round(baseAmt * (tierCPct / 100) * 100) / 100,
      d: effD !== null ? effD : Math.round(baseAmt * (tierDPct / 100) * 100) / 100,
      bIsFixed: effB !== null,
      cIsFixed: effC !== null,
      dIsFixed: effD !== null,
    };
  };
  const priorValidUnits = orders
    .filter((o) => !['cancelled', 'refunded'].includes(String(o.status || '')))
    .reduce((acc, o) => acc + Math.max(1, Number(o.quantity || 1)), 0);

  const categories = ['সব ফল', ...Array.from(new Set(products.map((p) => p.category)))];
  const effectiveCategory = categories.includes(productCategory) ? productCategory : 'সব ফল';
  const normalizedSearch = productSearch.trim().toLowerCase();
  const filteredProducts = products.filter((p) => {
    const matchesCat = effectiveCategory === 'সব ফল' || p.category === effectiveCategory;
    if (!matchesCat) return false;
    if (!normalizedSearch) return true;
    return (
      String(p.name_bn || '').toLowerCase().includes(normalizedSearch) ||
      String(p.name_en || '').toLowerCase().includes(normalizedSearch) ||
      String(p.origin_country || '').toLowerCase().includes(normalizedSearch) ||
      String(p.category || '').toLowerCase().includes(normalizedSearch)
    );
  });

  const navItems: Array<{ id: CustomerTab; label: string; icon: React.ReactNode }> = [
    {
      id: 'home',
      label: isBn ? 'প্রথম পাতা' : 'Home',
      icon: <Home className="w-5 h-5" />,
    },
    {
      id: 'products',
      label: isBn ? 'পণ্য' : 'Products',
      icon: <Layers className="w-5 h-5" />,
    },
    {
      id: 'team',
      label: isBn ? 'আমার দল' : 'My Team',
      icon: <Heart className="w-5 h-5" />,
    },
    {
      id: 'news',
      label: isBn ? 'সংবাদ' : 'News',
      icon: <Newspaper className="w-5 h-5" />,
    },
    {
      id: 'profile',
      label: isBn ? 'আমার' : 'Mine',
      icon: <User className="w-5 h-5" />,
    },
  ];

  // Progress bar percentage for Weekly Salary
  const weekCount = weeklySalary.weeklyInviteCount || 0;
  const salaryProgressPct = Math.min(100, Math.round((weekCount / 100) * 100));

  const isMaintenanceActive = fbMaint.hasRemoteDoc
    ? fbMaint.maintenance_mode
    : settings.maintenance_mode === 'true';
  const activeMaintenanceMessage = fbMaint.hasRemoteDoc
    ? fbMaint.maintenance_message
    : settings.maintenance_message || fbMaint.maintenance_message;

  if (isMaintenanceActive) {
    return (
      <div className="min-h-screen bg-slate-200/80 flex justify-center">
        <div className="w-full max-w-[460px] min-h-screen bg-white text-slate-900 shadow-2xl flex flex-col items-center justify-center p-6 text-center space-y-5">
          <FruvellaLogo size="md" />
          <div className="w-14 h-14 rounded-2xl bg-amber-100 text-amber-800 flex items-center justify-center">
            <AlertTriangle className="w-7 h-7" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-extrabold text-[#C8102E]">
              {isBn ? 'সিস্টেম রক্ষণাবেক্ষণ চলছে' : 'System Maintenance'}
            </h1>
            <p className="text-sm text-slate-700 leading-relaxed">
              {activeMaintenanceMessage
                ? localizeMessage(activeMaintenanceMessage, isBn)
                : isBn
                  ? 'FRUVELLA অ্যাপের মানোন্নয়ন কাজ চলছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।'
                  : 'FRUVELLA system upgrades are underway. Please try again shortly.'}
            </p>
          </div>
          <div className="w-full space-y-2.5 pt-2">
            {maintCheckFeedback && (
              <p className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                {maintCheckFeedback}
              </p>
            )}
            <button
              type="button"
              disabled={maintChecking}
              onClick={async () => {
                setMaintChecking(true);
                setMaintCheckFeedback('');
                try {
                  const st = await fetchMaintenanceStateOnce();
                  setFbMaint(st);
                  await loadLiveConfig();
                  if (st.maintenance_mode) {
                    setMaintCheckFeedback(
                      isBn
                        ? 'রক্ষণাবেক্ষণ এখনো চলমান রয়েছে। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।'
                        : 'Maintenance is still active. Please check back in a moment.'
                    );
                  }
                } catch {
                  setMaintCheckFeedback(
                    isBn
                      ? 'ব্যর্থ হয়েছে, সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।'
                      : 'Check failed. Please verify your connection and retry.'
                  );
                } finally {
                  setMaintChecking(false);
                }
              }}
              className="w-full py-3 rounded-full bg-[#C8102E] disabled:opacity-60 text-white font-bold text-sm"
            >
              {maintChecking
                ? isBn
                  ? 'অপেক্ষা করুন, যাচাই হচ্ছে...'
                  : 'Checking status...'
                : isBn
                  ? 'পুনরায় যাচাই করুন'
                  : 'Check Again'}
            </button>
            <button
              type="button"
              onClick={() => {
                onLogout();
              }}
              className="w-full py-2.5 rounded-full bg-slate-100 text-slate-700 font-bold text-xs"
            >
              {isBn ? 'লগআউট' : 'Log Out'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const ordersEnabled = settings.orders_enabled !== 'false';
  const withdrawEnabled = settings.withdraw_enabled !== 'false';
  const weeklySalaryEnabled = settings.weekly_salary_enabled !== 'false';

  return (
    <div className="min-h-screen bg-slate-200/80 flex justify-center" data-cfg={configVersion}>
      <div className="w-full max-w-[460px] min-h-screen bg-[#F4F5F7] text-slate-900 shadow-2xl relative flex flex-col pb-20">
        <OfflineBanner syncing={syncingOnReconnect} />
        {/* Top Crimson App Bar on Primary Tabs (hidden when inside SubPage that renders its own < ফেরত header) */}
        {!subPage && tab !== 'profile' && (
          <header className="sticky top-0 z-20 bg-[#C8102E] text-white min-h-14 app-header-safe pb-3 px-4 flex items-center justify-between gap-3 shadow-sm">
            <FruvellaLogo size="sm" light />

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  setNoticesModalOpen(true);
                  await apiFetch('/api/notifications/read-all', { method: 'POST' }).catch(() => {});
                  loadMe();
                }}
                aria-label={isBn ? 'বিজ্ঞপ্তি' : 'Notifications'}
                className="relative p-2 rounded-full bg-white/15 hover:bg-white/25 text-white min-h-[36px] min-w-[36px] flex items-center justify-center"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 w-4 h-4 rounded-full bg-amber-400 text-slate-950 text-[10px] font-extrabold flex items-center justify-center">
                    {unreadCount}
                  </span>
                )}
              </button>

              {tab === 'home' && (
                <button
                  type="button"
                  onClick={toggleLang}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white text-slate-900 text-xs font-bold shadow-sm"
                >
                  <Globe className="w-3.5 h-3.5 text-[#C8102E]" />
                  {isBn ? 'বাংলা ▾' : 'English ▾'}
                </button>
              )}
            </div>
          </header>
        )}

        {/* Suspension banner if suspended */}
        {user.status === 'suspended' && (
          <div className="px-4 pt-3">
            <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 flex items-start gap-2.5 text-xs text-red-800">
              <AlertTriangle className="w-4 h-4 text-[#C8102E] shrink-0 mt-0.5" />
              <span>
                {isBn
                  ? `আপনার অ্যাকাউন্ট সাময়িকভাবে স্থগিত (${user.suspension_reason || 'যাচাইকরণ পর্যালোচনা'})। আইডি: ${user.member_code}।`
                  : `Your account is temporarily suspended (${user.suspension_reason || 'Verification review'}). ID: ${user.member_code}.`}
              </span>
            </div>
          </div>
        )}

        {/* Toast Notification (High z-index above all modals) */}
        {toast && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[120] w-[92%] max-w-[400px]">
            <div
              role="status"
              className={`px-4 py-3 rounded-2xl shadow-2xl border text-xs sm:text-sm font-bold flex items-center justify-between gap-2 ${
                toast.type === 'ok'
                  ? 'bg-emerald-700 border-emerald-500 text-white'
                  : 'bg-[#C8102E] border-rose-400 text-white'
              }`}
            >
              <span>{localizeMessage(toast.text, isBn)}</span>
              <button type="button" onClick={() => setToast(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* ================================================================ */}
        {/* SUB-PAGES (App Download, Direct Live Chat, Topup, Withdraw, etc.) */}
        {/* ================================================================ */}
        {subPage === 'app_download' && (
          <AppDownloadView onBack={() => setSubPage(null)} settings={settings} />
        )}

        {subPage === 'live_chat' && (() => {
          let quickTopics: string[] | undefined;
          try {
            const parsed = JSON.parse(settings.support_quick_topics || '[]');
            if (Array.isArray(parsed) && parsed.length > 0) {
              quickTopics = parsed.map(String);
            }
          } catch {
            // use SupportCenter defaults
          }
          return (
            <div className="min-h-[82vh] bg-[#F4F5F7]">
              <SubPageHeader title={isBn ? 'গ্রাহক সেবা' : 'Customer Support'} onBack={() => setSubPage(null)} />
              <div className="p-3">
                <SupportCenter mode="customer" hidePasswordResetTab={true} quickTopics={quickTopics} />
              </div>
            </div>
          );
        })()}

        {subPage === 'invite' && (
          <TeamAndInviteView
            user={user}
            referrals={referrals}
            teamTiers={{
              ...teamTiers,
              fixedAmounts: {
                B: tierBFixed ?? teamTiers.fixedAmounts?.B ?? null,
                C: tierCFixed ?? teamTiers.fixedAmounts?.C ?? null,
                D: tierDFixed ?? teamTiers.fixedAmounts?.D ?? null,
              },
            }}
            referralBonusAmt={referralBonusAmt}
            inviteLink={inviteLink}
            copiedText={copiedText}
            onCopy={copyValue}
            onBack={() => setSubPage(null)}
            showBackHeader
          />
        )}

        {subPage === 'weekly_salary' && (
          <WeeklyBonusView
            weeklySalary={weeklySalary}
            referrals={referrals}
            weeklySalaryEnabled={weeklySalaryEnabled}
            onClaim={handleClaimWeeklySalary}
            busy={busy}
            feedback={actionFeedback?.scope === 'weekly' ? actionFeedback : null}
            inviteLink={inviteLink}
            copiedText={copiedText}
            onCopy={copyValue}
            onBack={() => setSubPage(null)}
          />
        )}

        {subPage === 'target' && (
          <TargetBonusView
            targetStatus={targetStatus}
            settings={settings}
            onClaim={handleClaimTarget}
            busy={busy}
            feedback={actionFeedback?.scope === 'target' ? actionFeedback : null}
            onBack={() => setSubPage(null)}
          />
        )}

        {subPage === 'my_products' && (
          <MyProductsView
            orders={orders}
            products={products}
            todayReceived={todayReceived}
            receivedAmount={user.received_amount}
            nowMs={nowMs}
            firstWindowHours={Number(settings.first_window_hours || '24') || 24}
            secondWindowHours={Number(settings.second_window_hours || '24') || 24}
            busy={busy}
            feedback={
              actionFeedback && (actionFeedback.scope === 'order' || actionFeedback.scope === 'claim')
                ? actionFeedback
                : null
            }
            onClaimOrder={handleClaimOrder}
            onGoToProducts={() => {
              setSubPage(null);
              setTab('products');
            }}
            onBack={() => {
              setSubPage(null);
              setTab('profile');
            }}
          />
        )}

        {(subPage === 'topup' ||
          subPage === 'topup_cashier' ||
          subPage === 'topup_pending' ||
          subPage === 'topup_history') && (
          <TopupFlowView
            subView={
              subPage === 'topup_cashier'
                ? 'cashier'
                : subPage === 'topup_pending'
                ? 'pending'
                : subPage === 'topup_history'
                ? 'history'
                : 'topup'
            }
            setSubView={(v) => {
              setActionFeedback(null);
              setSubPage(
                v === 'cashier'
                  ? 'topup_cashier'
                  : v === 'pending'
                  ? 'topup_pending'
                  : v === 'history'
                  ? 'topup_history'
                  : 'topup'
              );
            }}
            topupAmount={topupAmount}
            setTopupAmount={setTopupAmount}
            topupChannel={topupChannel}
            setTopupChannel={setTopupChannel}
            topupTrxId={topupTrxId}
            setTopupTrxId={setTopupTrxId}
            activeDepositNumbers={activeDepositNumbers}
            settings={settings}
            activePendingTopup={activePendingTopup}
            setActivePendingTopup={setActivePendingTopup}
            editTrxInput={editTrxInput}
            setEditTrxInput={setEditTrxInput}
            topups={topups}
            busy={busy}
            feedback={actionFeedback?.scope === 'topup' ? actionFeedback : null}
            onCopy={copyValue}
            onSubmitTopup={handleTopupSubmit}
            onUpdateTrx={handleUpdatePendingTrx}
            onRotateNumbers={() => loadActiveTopupNumbers(true)}
            onBackToAccount={() => {
              setSubPage(null);
              setTab('profile');
            }}
            onBackToHome={() => {
              setSubPage(null);
              setTab('home');
            }}
          />
        )}

        {(subPage === 'withdraw' || subPage === 'withdraw_history') && (
          <WithdrawFlowView
            subView={subPage === 'withdraw_history' ? 'history' : 'withdraw'}
            setSubView={(v) => {
              setActionFeedback(null);
              setSubPage(v === 'history' ? 'withdraw_history' : 'withdraw');
            }}
            user={user}
            primaryPayAccount={primaryPayAccount}
            withdrawAmount={withdrawAmount}
            setWithdrawAmount={setWithdrawAmount}
            feePercent={feePercent}
            withdrawTimeLabel={withdrawTimeLabel}
            minWithdraw={minWithdraw}
            withdrawals={withdrawals}
            busy={busy}
            feedback={actionFeedback?.scope === 'withdraw' ? actionFeedback : null}
            withdrawEnabled={withdrawEnabled}
            ordersCount={orders.length}
            onCopy={copyValue}
            onSubmitWithdraw={handleWithdrawSubmit}
            onGoToLinkPayment={() => setSubPage('link_payment')}
            onBackToAccount={() => {
              setSubPage(null);
              setTab('profile');
            }}
          />
        )}

        {subPage === 'transactions' && (
          <FundLedgerView
            transactions={transactions}
            onBack={() => {
              setSubPage(null);
              setTab('profile');
            }}
          />
        )}

        {subPage === 'link_payment' && (
          <LinkPaymentAccountView
            payMethod={payMethod}
            setPayMethod={setPayMethod}
            payHolder={payHolder}
            setPayHolder={setPayHolder}
            payNumber={payNumber}
            setPayNumber={setPayNumber}
            payOtpCode={payOtpCode}
            setPayOtpCode={setPayOtpCode}
            onNavigateSupport={() => setSubPage('live_chat')}
            onRequestAiOtp={(proof) => handleRequestAiOtp('payment_account_change', proof)}
            aiOtpBusy={aiOtpBusy}
            feedback={actionFeedback?.scope === 'payment_account' ? actionFeedback : null}
            pendingRequests={paymentChangeRequests}
            busy={busy}
            onSubmit={handleSavePaymentAccount}
            onBack={() => {
              setActionFeedback(null);
              setSubPage(null);
              setTab('profile');
            }}
          />
        )}

        {subPage === 'password' && (
          <ChangePasswordView
            userPhone={user.phone}
            curPass={curPass}
            setCurPass={setCurPass}
            newPass={newPass}
            setNewPass={setNewPass}
            passOtpCode={passOtpCode}
            setPassOtpCode={setPassOtpCode}
            onNavigateSupport={() => setSubPage('live_chat')}
            onRequestAiOtp={(proof) => handleRequestAiOtp('password_change', proof)}
            aiOtpBusy={aiOtpBusy}
            feedback={actionFeedback?.scope === 'password' ? actionFeedback : null}
            busy={busy}
            onSubmit={handleChangePassword}
            onBack={() => {
              setActionFeedback(null);
              setSubPage(null);
              setTab('profile');
            }}
          />
        )}

        {/* ================================================================ */}
        {/* MAIN 5 TABS (Matching Screenshots 09-04-41 .. 09-07-00)          */}
        {/* ================================================================ */}
        {!subPage && (
          <main className="w-full">
            {/* 1. HOME TAB ("প্রথম পাতা") */}
            {tab === 'home' && (
              <div className="px-4 py-4 space-y-4">
                {/* Hero FRUVELLA Collection Banner (Pure FRUVELLA Branding) */}
                <div className="rounded-2xl overflow-hidden shadow-sm border border-amber-200/80 bg-gradient-to-b from-[#FFF7E6] to-[#FDE8D7] relative">
                  <div className="relative h-48 sm:h-56">
                    <img
                      src="/src/assets/images/fruvella_hero_banner_1796899496597.jpg"
                      alt={isBn ? 'FRUVELLA প্রিমিয়াম ফল সংগ্রহ' : 'FRUVELLA Premium Fruit Collection'}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/30 to-black/15 p-4 flex flex-col justify-between">
                      <div className="text-center">
                        <span className="inline-block px-4 py-0.5 rounded-full bg-[#C8102E] text-white text-xs font-extrabold tracking-wide shadow">
                          FRUVELLA
                        </span>
                        <h2 className="text-white font-extrabold text-lg sm:text-xl mt-1 drop-shadow">
                          {isBn ? 'FRUVELLA প্রিমিয়াম ফল সংগ্রহ' : 'FRUVELLA Premium Fruit Collection'}
                        </h2>
                      </div>
                      <div className="flex items-center justify-center gap-1.5 flex-wrap">
                        {products.slice(0, 4).map((fp) => (
                          <button
                            key={fp.id}
                            type="button"
                            onClick={() => {
                              setOrderModalProduct(fp);
                              setOrderQty(1);
                            }}
                            className="px-2.5 py-1 rounded-full bg-gradient-to-r from-amber-300 to-amber-500 text-slate-950 font-extrabold text-[10px] sm:text-xs shadow"
                          >
                            {(isBn ? fp.logo_badge || (fp.name_bn || '').split(' ')[0] : (fp.name_en || fp.logo_badge || '').split(' ')[0])}-{fp.price}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Dark Charcoal Quick Action Bar */}
                <div className="rounded-2xl bg-[#0A0A0C] text-white px-2 py-4 grid grid-cols-5 gap-1 sm:gap-2 shadow-sm">
                  <button
                    type="button"
                    onClick={() => setSubPage('weekly_salary')}
                    className="flex flex-col items-center gap-2 py-1 rounded-xl hover:bg-white/10 transition-colors"
                  >
                    <div className="w-11 h-11 rounded-full bg-gradient-to-br from-amber-500 to-[#C8102E] flex items-center justify-center shadow">
                      <Gift className="w-5 h-5 text-white" />
                    </div>
                    <span className="text-[11px] sm:text-xs font-bold text-center leading-tight truncate max-w-full px-0.5 text-amber-300">
                      {isBn ? 'সাপ্তাহিক বোনাস' : 'Weekly Bonus'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setTelegramModalOpen(true)}
                    className="flex flex-col items-center gap-2 py-1 rounded-xl hover:bg-white/10 transition-colors"
                  >
                    <div className="w-11 h-11 rounded-full bg-[#C8102E] flex items-center justify-center">
                      <Send className="w-5 h-5 text-white" />
                    </div>
                    <span className="text-[11px] sm:text-xs font-medium text-center leading-tight truncate max-w-full px-1">
                      {isBn ? 'টেলিগ্রাম' : 'Telegram'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSubPage('invite')}
                    className="flex flex-col items-center gap-2 py-1 rounded-xl hover:bg-white/10 transition-colors"
                  >
                    <div className="w-11 h-11 rounded-full bg-[#C8102E] flex items-center justify-center">
                      <UserPlus className="w-5 h-5 text-white" />
                    </div>
                    <span className="text-[11px] sm:text-xs font-medium text-center leading-tight truncate max-w-full px-1">
                      {isBn ? 'বন্ধুদের আমন্ত্রণ' : 'Invite Friends'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      const rawEnabled = String(settings.apk_download_enabled ?? 'true').trim().toLowerCase();
                      if (rawEnabled === 'false' || rawEnabled === '0' || rawEnabled === 'off' || rawEnabled === 'no') {
                        setApkDisableLogoFailed(false);
                        setApkDisabledModalOpen(true);
                      } else {
                        setSubPage('app_download');
                      }
                    }}
                    className="flex flex-col items-center gap-2 py-1 rounded-xl hover:bg-white/10 transition-colors"
                  >
                    <div className="w-11 h-11 rounded-full bg-[#C8102E] flex items-center justify-center">
                      <Download className="w-5 h-5 text-white" />
                    </div>
                    <span className="text-[11px] sm:text-xs font-medium text-center leading-tight truncate max-w-full px-1">
                      {isBn ? 'অ্যাপ ডাউনলোড' : 'Get App'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSubPage('live_chat')}
                    className="relative flex flex-col items-center gap-2 py-1 rounded-xl hover:bg-white/10 transition-colors"
                  >
                    <div className="relative w-11 h-11 rounded-full bg-[#C8102E] flex items-center justify-center">
                      <Headphones className="w-5 h-5 text-white" />
                      {supportUnreadCount > 0 && (
                        <span className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-amber-400 text-slate-950 text-[10px] font-extrabold flex items-center justify-center">
                          {supportUnreadCount}
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] sm:text-xs font-medium text-center leading-tight truncate max-w-full px-1">
                      {isBn ? 'গ্রাহক পরিষেবা' : 'Support'}
                    </span>
                  </button>
                </div>

                {/* Dedicated Weekly Bonus Card on Member App First Page */}
                <div
                  onClick={() => setSubPage('weekly_salary')}
                  className="cursor-pointer rounded-2xl bg-gradient-to-r from-[#800A1D] via-[#C8102E] to-[#990D23] text-white p-4 shadow-md hover:shadow-lg transition-all border border-rose-900/40 relative overflow-hidden group"
                >
                  <div className="absolute top-0 right-0 -mr-4 -mt-4 w-28 h-28 rounded-full bg-white/10 blur-xl pointer-events-none group-hover:scale-125 transition-transform" />
                  <div className="flex items-center justify-between gap-3 relative z-10">
                    <div className="space-y-1">
                      <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-black/40 text-[11px] font-bold text-amber-300">
                        <Gift className="w-3.5 h-3.5 text-amber-300" />
                        <span>{isBn ? 'সাপ্তাহিক বোনাস (শুধু বুধবার)' : 'Weekly Bonus (Wednesdays Only)'}</span>
                      </div>
                      <h3 className="text-sm sm:text-base font-extrabold tracking-tight">
                        {isBn
                          ? 'ফিক্সড বোনাস: ৫ জনে ৪০০ | ১০ জনে ৯০০ | ১০০ জনে ১৫,০০০ ৳'
                          : 'Fixed Bonus: 5 → ৳400 | 10 → ৳900 | 100 → ৳15,000'}
                      </h3>
                      <p className="text-[11px] text-rose-100/90 flex items-center gap-1">
                        <span>
                          {isBn
                            ? 'সম্পূর্ণ নিয়ম, শর্তাবলী ও মেম্বারদের হিসাব দেখতে ক্লিক করুন'
                            : 'Tap to see full rules, terms & referral tracker'}
                        </span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </p>
                    </div>
                    <div className="shrink-0 w-10 h-10 rounded-2xl bg-white/20 backdrop-blur flex items-center justify-center text-amber-300 group-hover:bg-white/30 transition-colors">
                      <ChevronRight className="w-5 h-5" />
                    </div>
                  </div>
                </div>

                {/* Target Bonus Card */}
                {(() => {
                  const targetDaysVal = Number(targetStatus?.targetDays || settings.target_days || 10);
                  const targetRechargeVal = Number(
                    targetStatus?.targetRecharge || settings.target_recharge_amount || 70000
                  );
                  const targetBonusVal = Number(
                    targetStatus?.targetBonus || settings.target_bonus_amount || 8000
                  );
                  return (
                    <div
                      onClick={() => {
                        loadTargetStatus();
                        setSubPage('target');
                      }}
                      className="cursor-pointer rounded-2xl bg-gradient-to-r from-emerald-800 via-teal-700 to-emerald-950 text-white p-4 shadow-md hover:shadow-lg transition-all border border-emerald-600/40 relative overflow-hidden group"
                    >
                      <div className="absolute right-0 top-0 translate-x-4 -translate-y-4 w-28 h-28 bg-white/10 rounded-full blur-2xl group-hover:bg-white/20 transition-all pointer-events-none" />
                      <div className="flex items-center justify-between gap-3 relative z-10">
                        <div className="space-y-1">
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-black/40 text-[11px] font-bold text-amber-300">
                            <Target className="w-3.5 h-3.5 text-amber-300" />
                            <span>
                              {isBn
                                ? `টার্গেট বোনাস (${targetDaysVal} দিনের সাইকেল)`
                                : `Target Bonus (${targetDaysVal}-Day Cycle)`}
                            </span>
                          </div>
                          <h3 className="text-sm sm:text-base font-extrabold tracking-tight">
                            {isBn
                              ? `টার্গেট অর্জন করুন — ${formatBdt(targetBonusVal)} বোনাস গ্রহণ করুন`
                              : `Hit Target — Claim ${formatBdt(targetBonusVal)} Bonus`}
                          </h3>
                          <p className="text-[11px] text-emerald-100/90 flex items-center gap-1">
                            <span>
                              {isBn
                                ? `${targetDaysVal} দিনে নিজের ও দলের (B, C, D) ${formatBdt(targetRechargeVal)} রিচার্জ লক্ষ্য`
                                : `${formatBdt(targetRechargeVal)} combined self & team (B, C, D) top-up goal in ${targetDaysVal} days`}
                            </span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </p>
                        </div>
                        <div className="shrink-0 w-10 h-10 rounded-2xl bg-white/20 backdrop-blur flex items-center justify-center text-amber-300 group-hover:bg-white/30 transition-colors">
                          <ChevronRight className="w-5 h-5" />
                        </div>
                      </div>
                    </div>
                  );
                })()}
                <div className="rounded-3xl overflow-hidden bg-gradient-to-br from-slate-900 via-zinc-900 to-black text-white relative shadow-md border border-slate-800">
                  <div className="absolute inset-0 z-0">
                    <img
                      src="/src/assets/images/fruit_yubari_melon_1797237943008.jpg"
                      alt={isBn ? 'FRUVELLA তাজা সংগ্রহ' : 'FRUVELLA Fresh Harvest'}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover opacity-50 filter brightness-90 scale-105"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/40 to-black/30" />
                  </div>

                  <div className="relative z-10 p-6 sm:p-8 flex flex-col items-center justify-center text-center space-y-4 min-h-[240px]">
                    {/* Top Header Text */}
                    <p className="text-xs sm:text-sm font-bold tracking-wider text-amber-300 drop-shadow uppercase bg-black/40 backdrop-blur px-4 py-1.5 rounded-full border border-amber-500/30">
                      {isBn ? 'সবসময় তাজা ও নিরাপদ • Always Fresh FRUVELLA' : 'Always Fresh & Authentic • FRUVELLA'}
                    </p>

                    {/* Centered Large Play Button */}
                    <button
                      type="button"
                      onClick={() => setTab('products')}
                      className="group relative w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-[#C8102E] hover:bg-[#A50D26] text-white flex items-center justify-center shadow-2xl hover:scale-110 transition-all duration-300 border-2 border-white/40 my-1"
                      aria-label={isBn ? 'ভিডিও দেখুন ও পণ্য ব্রাউজ করুন' : 'Watch video & browse products'}
                    >
                      <div className="absolute inset-0 rounded-full bg-white/20 animate-ping opacity-75 pointer-events-none" />
                      <Play className="w-7 h-7 sm:w-8 sm:h-8 fill-current ml-1 text-white drop-shadow" />
                    </button>

                    {/* Bottom Garden Description */}
                    <div className="space-y-1 pt-1">
                      <h3 className="text-base sm:text-lg font-extrabold text-white tracking-tight drop-shadow-md">
                        {isBn ? 'তাজা ফল, সরাসরি বাগান থেকে' : 'Fresh Fruits, Straight From the Orchard'}
                      </h3>
                      <p className="text-[11px] sm:text-xs text-rose-100/90 font-medium max-w-xs mx-auto">
                        {isBn
                          ? 'সরাসরি বিশ্বখ্যাত বাগান থেকে সংগৃহীত সেরা প্রিমিয়াম ফলের সত্যতা ও গুণগত মান যাচাই করুন।'
                          : 'Discover authentic, premium harvests sourced directly from world-renowned orchards.'}
                      </p>
                    </div>
                  </div>
                </div>

                <footer className="py-4 text-center text-xs text-slate-500">
                  {isBn ? '© ২০২৬ FRUVELLA (ফ্রুভেলা)' : '© 2026 FRUVELLA'}
                </footer>
              </div>
            )}

            {/* 2. PRODUCTS TAB */}
            {tab === 'products' && (
              <div className="space-y-4 px-4 py-4">
                {/* Search Box */}
                <div className="relative">
                  <input
                    type="search"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                    placeholder={isBn ? 'ফল বা দেশ দিয়ে খুঁজুন…' : 'Search by fruit or country…'}
                    className="w-full px-4 py-2.5 pr-16 rounded-2xl bg-white border border-slate-200 text-xs sm:text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#C8102E]"
                  />
                  {productSearch.trim() && (
                    <button
                      type="button"
                      onClick={() => setProductSearch('')}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-bold text-[#C8102E]"
                    >
                      {isBn ? 'মুছুন' : 'Clear'}
                    </button>
                  )}
                </div>

                {/* Horizontal Category Pills */}
                <div className="flex items-center gap-2 overflow-x-auto pb-1">
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setProductCategory(cat)}
                      className={`px-4 py-2 rounded-full text-xs sm:text-sm font-bold whitespace-nowrap shrink-0 transition-colors ${
                        effectiveCategory === cat
                          ? 'bg-[#0A0A0C] text-white shadow-sm'
                          : 'bg-white border border-slate-200 text-slate-800'
                      }`}
                    >
                      {translateCategory(cat, isBn)}
                    </button>
                  ))}
                </div>

                {filteredProducts.length === 0 && (
                  <div className="p-6 rounded-2xl bg-white border border-slate-200 text-center space-y-2.5">
                    <p className="text-sm font-bold text-slate-700">
                      {isBn ? 'কোনো পণ্য পাওয়া যায়নি।' : 'No products found.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setProductCategory('সব ফল');
                        setProductSearch('');
                      }}
                      className="px-4 py-2 rounded-full bg-[#C8102E] text-white text-xs font-bold"
                    >
                      {isBn ? 'সব ফল দেখুন' : 'View All Fruits'}
                    </button>
                  </div>
                )}

                {/* Product Cards */}
                <div className="grid grid-cols-1 gap-2.5">
                  {filteredProducts.map((p) => {
                    const bought = Number((p.slug && productPurchaseCountsBySlug[p.slug]) ?? productPurchaseCounts[p.id] ?? 0);
                    const maxPerUser = Math.max(1, Number(p.max_per_user || 1));
                    const totalReturn = Number(
                      p.total_return || p.daily_return * (p.cycle_days || 1)
                    );
                    const displayName = isBn ? p.name_bn : (p.name_en || p.name_bn);

                    return (
                      <div
                        key={p.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          setActionFeedback(null);
                          setOrderModalProduct(p);
                          setOrderQty(1);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setActionFeedback(null);
                            setOrderModalProduct(p);
                            setOrderQty(1);
                          }
                        }}
                        className="rounded-2xl bg-white border border-slate-200 shadow-sm hover:border-[#C8102E]/50 transition-all overflow-hidden cursor-pointer flex flex-col justify-between"
                      >
                        <div className="p-2.5 sm:p-3 space-y-2">
                          <div className="flex items-start gap-2.5 sm:gap-3">
                            <div className="relative shrink-0">
                              <FruitVisual
                                imageKey={p.image_key}
                                customImageUrl={p.custom_image_url}
                                nameBn={displayName}
                                className="w-20 h-20 sm:w-24 sm:h-24 rounded-xl"
                              />
                              <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-black/75 text-white text-[9px] font-bold">
                                {p.logo_badge || 'FRUVELLA'}
                              </span>
                            </div>

                            <div className="flex-1 min-w-0 space-y-0.5 text-[11px] sm:text-xs leading-tight">
                              <div className="flex items-center justify-between gap-2 pb-0.5">
                                <h2 className="font-bold text-slate-900 text-[13px] sm:text-sm leading-tight truncate">
                                  {displayName}
                                </h2>
                                <span className="px-2 py-0.5 rounded-full bg-[#C8102E] text-white text-[10px] sm:text-[11px] font-bold font-mono-num shrink-0">
                                  {isBn ? 'দাম:' : 'Price:'} {formatBdt(p.price)}
                                </span>
                              </div>

                              <div className="flex justify-between text-slate-600">
                                <span>{isBn ? 'মেয়াদ' : 'Cycle'}</span>
                                <span className="font-mono-num font-bold text-slate-900">
                                  {isBn ? `${p.cycle_days || 1} দিন` : `${p.cycle_days || 1} Days`}
                                </span>
                              </div>
                              <div className="flex justify-between text-slate-600">
                                <span>{isBn ? 'প্রত্যেক ২৪ ঘণ্টায়' : 'Every 24 Hours'}</span>
                                <span className="font-mono-num font-bold text-slate-900">
                                  {formatBdt(p.daily_return)}
                                </span>
                              </div>
                              <div className="flex justify-between text-slate-600">
                                <span>{isBn ? 'মোট রাজস্ব' : 'Total Return'}</span>
                                <span className="font-mono-num font-bold text-[#C8102E]">
                                  {formatBdt(totalReturn)}
                                </span>
                              </div>
                              <div className="flex justify-between text-slate-600">
                                <span>{isBn ? 'ক্রয় সীমা' : 'Purchase Limit'}</span>
                                <span className="font-mono-num font-bold text-slate-900">
                                  {bought}/{maxPerUser}
                                </span>
                              </div>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setActionFeedback(null);
                              setOrderModalProduct(p);
                              setOrderQty(1);
                            }}
                            className="w-full py-2 rounded-full bg-[#C8102E] hover:bg-[#A50D26] text-white font-bold text-xs sm:text-sm transition-colors"
                          >
                            {isBn ? 'এখনই কিনুন' : 'Buy Now'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 3. MY TEAM TAB ("আমার দল") */}
            {tab === 'team' && (
              <TeamAndInviteView
                user={user}
                referrals={referrals}
                teamTiers={{
                  ...teamTiers,
                  fixedAmounts: {
                    B: tierBFixed ?? teamTiers.fixedAmounts?.B ?? null,
                    C: tierCFixed ?? teamTiers.fixedAmounts?.C ?? null,
                    D: tierDFixed ?? teamTiers.fixedAmounts?.D ?? null,
                  },
                }}
                referralBonusAmt={referralBonusAmt}
                inviteLink={inviteLink}
                copiedText={copiedText}
                onCopy={copyValue}
                onBack={() => setTab('home')}
              />
            )}

            {/* 4. NEWS TAB ("সংবাদ") */}
            {tab === 'news' && (
              <NewsFeedView
                notifications={notifications}
                announcement={settings.app_announcement}
              />
            )}

            {/* 5. PROFILE / MY ACCOUNT TAB ("আমার") */}
            {tab === 'profile' && (
              <div className="px-4 py-5 space-y-4">
                {/* Profile Top Identity Row */}
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3.5">
                    <div className="w-16 h-16 rounded-full bg-[#C8102E] text-white flex items-center justify-center shadow-sm shrink-0">
                      <FruvellaAppleLogo size="md" light />
                    </div>
                    <div>
                      <p className="font-bold text-lg text-slate-900 font-mono-num">
                        880{String(user?.phone || '').replace(/^0/, '')}
                      </p>
                      <p className="text-xs sm:text-sm text-slate-600 font-mono-num">
                        ID: {user.member_code} · {user.name}
                      </p>
                    </div>
                  </div>
                </div>

                {/* 3 Quick Action Bar: Top Up | Withdraw | Transactions */}
                <div className="rounded-2xl bg-slate-200/75 py-4 px-2 grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      loadActiveTopupNumbers(true);
                      setSubPage('topup');
                    }}
                    className="flex flex-col items-center gap-2 py-1 rounded-xl hover:bg-white/60 transition-colors"
                  >
                    <div className="w-11 h-11 rounded-full bg-[#C8102E] text-white flex items-center justify-center shadow-sm">
                      <ArrowUpCircle className="w-6 h-6" />
                    </div>
                    <span className="text-xs font-semibold text-slate-800">
                      {isBn ? 'টপ আপ' : 'Top Up'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSubPage('withdraw')}
                    className="flex flex-col items-center gap-2 py-1 rounded-xl hover:bg-white/60 transition-colors"
                  >
                    <div className="w-11 h-11 rounded-full bg-[#C8102E] text-white flex items-center justify-center shadow-sm">
                      <ArrowDownCircle className="w-6 h-6" />
                    </div>
                    <span className="text-xs font-semibold text-slate-800">
                      {isBn ? 'প্রত্যাহার' : 'Withdraw'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setSubPage('transactions')}
                    className="flex flex-col items-center gap-2 py-1 rounded-xl hover:bg-white/60 transition-colors"
                  >
                    <div className="w-11 h-11 rounded-full bg-[#C8102E] text-white flex items-center justify-center shadow-sm">
                      <FileText className="w-6 h-6" />
                    </div>
                    <span className="text-xs font-semibold text-slate-800">
                      {isBn ? 'তহবিলের বিবরণ' : 'Fund Ledger'}
                    </span>
                  </button>
                </div>

                {/* 2x3 Crimson Stat Grid (Wallet Cards Open Top-Up & Withdraw Directly) */}
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      loadActiveTopupNumbers(true);
                      setSubPage('topup');
                    }}
                    className="w-full rounded-xl bg-[#C8102E] hover:bg-[#A50D26] active:scale-[0.98] transition-all text-white p-4 text-center space-y-1.5 shadow-sm cursor-pointer"
                  >
                    <p className="text-xs text-rose-100">{isBn ? 'টপ-আপ ওয়ালেট' : 'Top-up Wallet'}</p>
                    <p className="text-xl font-bold font-mono-num">
                      {formatBdt(user.topup_wallet_balance)}
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSubPage('withdraw')}
                    className="w-full rounded-xl bg-[#C8102E] hover:bg-[#A50D26] active:scale-[0.98] transition-all text-white p-4 text-center space-y-1.5 shadow-sm cursor-pointer"
                  >
                    <p className="text-xs text-rose-100">{isBn ? 'ব্যালেন্স ওয়ালেট' : 'Balance Wallet'}</p>
                    <p className="text-xl font-bold font-mono-num">
                      {formatBdt(user.wallet_balance)}
                    </p>
                  </button>
                  <div className="rounded-xl bg-[#C8102E] text-white p-4 text-center space-y-1.5 shadow-sm">
                    <p className="text-xs text-rose-100">{isBn ? 'মোট রাজস্ব' : 'Total Revenue'}</p>
                    <p className="text-xl font-bold font-mono-num">
                      {formatBdt(user.received_amount)}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#C8102E] text-white p-4 text-center space-y-1.5 shadow-sm">
                    <p className="text-xs text-rose-100">{isBn ? 'দলের আয়' : 'Team Income'}</p>
                    <p className="text-xl font-bold font-mono-num">
                      {formatBdt(user.referral_bonus_total)}
                    </p>
                  </div>
                  <div className="rounded-xl bg-[#C8102E] text-white p-4 text-center space-y-1.5 shadow-sm">
                    <p className="text-xs text-rose-100">{isBn ? 'আজকের আয়' : "Today's Income"}</p>
                    <p className="text-xl font-bold font-mono-num">{formatBdt(todayReceived)}</p>
                  </div>
                  <div className="rounded-xl bg-[#C8102E] text-white p-4 text-center space-y-1.5 shadow-sm">
                    <p className="text-xs text-rose-100">{isBn ? 'গতকালের লাভ' : "Yesterday's Profit"}</p>
                    <p className="text-xl font-bold font-mono-num">{formatBdt(yesterdayReceived)}</p>
                  </div>
                </div>

                {/* Crimson Menu Card */}
                <div className="rounded-2xl bg-[#C8102E] text-white divide-y divide-dotted divide-white/30 overflow-hidden shadow-sm">
                  <button
                    type="button"
                    onClick={() => setSubPage('my_products')}
                    className="w-full px-5 py-4 flex items-center gap-3.5 hover:bg-white/10 text-sm sm:text-base font-medium text-left"
                  >
                    <Package className="w-5 h-5 shrink-0" />
                    <span>{isBn ? 'আমার পণ্য' : 'My Products'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setBonusModalOpen(true)}
                    className="w-full px-5 py-4 flex items-center gap-3.5 hover:bg-white/10 text-sm sm:text-base font-medium text-left"
                  >
                    <Gift className="w-5 h-5 shrink-0" />
                    <span>{isBn ? 'বোনাস ও পুরস্কার' : 'Bonuses & Rewards'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSubPage('link_payment')}
                    className="w-full px-5 py-4 flex items-center gap-3.5 hover:bg-white/10 text-sm sm:text-base font-medium text-left"
                  >
                    <Landmark className="w-5 h-5 shrink-0" />
                    <span>
                      {isBn ? 'পেমেন্ট অ্যাকাউন্ট (bKash / Nagad)' : 'Payment Account (bKash / Nagad)'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSubPage('password')}
                    className="w-full px-5 py-4 flex items-center gap-3.5 hover:bg-white/10 text-sm sm:text-base font-medium text-left"
                  >
                    <KeyRound className="w-5 h-5 shrink-0" />
                    <span>{isBn ? 'পাসওয়ার্ড' : 'Password'}</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    onLogout();
                  }}
                  className="w-full py-3 rounded-2xl bg-white border border-slate-200 text-[#C8102E] font-bold text-sm inline-flex items-center justify-center gap-2 hover:bg-rose-50"
                >
                  <LogOut className="w-4 h-4" />
                  {isBn ? 'লগআউট' : 'Log Out'}
                </button>
              </div>
            )}
          </main>
        )}

        {/* Fixed 5-Tab Bottom Navigation Bar constrained to Member App width */}
        <nav className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[460px] z-30 bg-white/95 backdrop-blur border-t border-slate-200 grid grid-cols-5 h-16">
          {navItems.map((item) => {
            const active = tab === item.id && !subPage;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSubPage(null);
                  setTab(item.id);
                }}
                className={`flex flex-col items-center justify-center gap-0.5 min-h-[48px] transition-colors ${
                  active ? 'text-[#C8102E]' : 'text-slate-500'
                }`}
              >
                {item.icon}
                <span className="text-[11px] font-bold whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* ================================================================== */}
      {/* MODALS                                                             */}
      {/* ================================================================== */}

      {/* Product Detail & Direct Order Modal */}
      {orderModalProduct && (() => {
        const p = orderModalProduct;
        const bought = Number((p.slug && productPurchaseCountsBySlug[p.slug]) ?? productPurchaseCounts[p.id] ?? 0);
        const maxPerUser = Math.max(1, Number(p.max_per_user || 1));
        const remainingAllowance = Math.max(0, maxPerUser - bought);
        const outOfStock =
          Number(p.stock_qty ?? 0) <= 0 || p.availability_status === 'out_of_stock';
        const maxAllowedQty = outOfStock ? 0 : Math.min(Number(p.stock_qty ?? 0), remainingAllowance);
        const safeQty = Math.min(Math.max(1, orderQty), Math.max(1, maxAllowedQty));
        const totalReturnUnit = Number(p.total_return || p.daily_return * (p.cycle_days || 1));
        const modalName = isBn ? p.name_bn : (p.name_en || p.name_bn);

        return (
          <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4">
            <div className="w-full max-w-lg bg-white rounded-t-3xl sm:rounded-3xl overflow-hidden shadow-2xl">
              <div className="bg-[#C8102E] text-white px-5 py-3.5 flex items-center justify-between text-xs font-bold">
                <span>
                  {isBn
                    ? `মেয়াদ: ${p.cycle_days || 1} দিন · দাম: ${formatBdt(p.price)} · মোট: ${formatBdt(totalReturnUnit)}`
                    : `Cycle: ${p.cycle_days || 1}d · Price: ${formatBdt(p.price)} · Return: ${formatBdt(totalReturnUnit)}`}
                </span>
                <button type="button" onClick={() => setOrderModalProduct(null)}>
                  <X className="w-5 h-5 text-white" />
                </button>
              </div>

              <div className="p-6 space-y-4 max-h-[85vh] overflow-y-auto">
                <div className="flex items-center gap-4 p-3.5 rounded-2xl bg-[#F4F5F7] border border-slate-200">
                  <FruitVisual
                    imageKey={p.image_key}
                    customImageUrl={p.custom_image_url}
                    nameBn={modalName}
                    className="w-20 h-20 rounded-2xl"
                  />
                  <div>
                    <h3 className="font-bold text-lg text-slate-900">{modalName}</h3>
                    <p className="text-xs text-slate-500">
                      {p.origin_country} · {p.weight_label}
                    </p>
                    <p className="text-sm font-bold text-[#C8102E] font-mono-num mt-0.5">
                      {isBn ? 'দাম:' : 'Price:'} {formatBdt(p.price)}
                    </p>
                  </div>
                </div>

                {p.description_bn && isBn && (
                  <p className="text-xs text-slate-600 leading-relaxed">{p.description_bn}</p>
                )}

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs bg-slate-50 border border-slate-200 rounded-2xl p-3.5">
                  <div>
                    <span className="text-slate-500">{isBn ? 'মেয়াদ' : 'Cycle'}</span>
                    <p className="font-bold font-mono-num text-slate-900">
                      {isBn ? `${p.cycle_days || 1} দিন` : `${p.cycle_days || 1} Days`}
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500">{isBn ? 'প্রতি ২৪ ঘণ্টায়' : 'Every 24 Hours'}</span>
                    <p className="font-bold font-mono-num text-emerald-700">{formatBdt(p.daily_return)}</p>
                  </div>
                  <div>
                    <span className="text-slate-500">{isBn ? 'মোট প্রাপ্তি' : 'Total Return'}</span>
                    <p className="font-bold font-mono-num text-[#C8102E]">{formatBdt(totalReturnUnit)}</p>
                  </div>
                  <div>
                    <span className="text-slate-500">{isBn ? 'ক্রয় সীমা' : 'Purchase Limit'}</span>
                    <p className="font-bold font-mono-num text-slate-900">
                      {bought}/{maxPerUser} ({isBn ? `বাকি ${remainingAllowance}টি` : `${remainingAllowance} left`})
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500">{isBn ? 'আমন্ত্রণ বোনাস' : 'Invite Bonus'}</span>
                    <p className="font-bold font-mono-num text-orange-600">
                      {formatBdt(p.invite_bonus || 0)}
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500">{isBn ? 'আপলোড বোনাস' : 'Upgrade Bonus'}</span>
                    <p className="font-bold font-mono-num text-emerald-700">
                      {formatBdt(p.upload_bonus || 0)}
                    </p>
                  </div>
                </div>

                {!outOfStock && remainingAllowance > 0 && (
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-semibold text-slate-700">{isBn ? 'পরিমাণ' : 'Quantity'}</span>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setOrderQty((q) => Math.max(1, q - 1))}
                        className="w-9 h-9 rounded-xl bg-slate-100 font-bold"
                      >
                        -
                      </button>
                      <span className="font-mono-num font-bold w-6 text-center">{safeQty}</span>
                      <button
                        type="button"
                        onClick={() => setOrderQty((q) => Math.min(Math.max(1, maxAllowedQty), q + 1))}
                        className="w-9 h-9 rounded-xl bg-slate-100 font-bold"
                      >
                        +
                      </button>
                    </div>
                  </div>
                )}

                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs space-y-1.5">
                  <div className="flex justify-between">
                    <span>{isBn ? 'মোট মূল্য:' : 'Total Cost:'}</span>
                    <strong className="font-mono-num text-slate-900">{formatBdt(p.price * safeQty)}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span>{isBn ? 'আপনার উপলব্ধ ব্যালেন্স:' : 'Available Balance:'}</span>
                    <strong className="font-mono-num text-emerald-800">
                      {formatBdt(user.topup_wallet_balance + user.wallet_balance)}
                    </strong>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>{isBn ? 'আপগ্রেড বোনাস:' : 'Upgrade Bonus:'}</span>
                    {(() => {
                      const eligibleBonusQty = priorValidUnits >= 1 ? safeQty : Math.max(0, safeQty - 1);
                      return eligibleBonusQty > 0 ? (
                        <strong className="text-[#C8102E] font-mono-num">
                          +{formatBdt((p.upload_bonus || 0) * eligibleBonusQty)}
                        </strong>
                      ) : (
                        <strong className="text-slate-600 text-right">
                          {isBn ? '১ম পণ্যে নেই (২য় পণ্য থেকে পাবেন)' : 'Not on 1st product (starts from 2nd)'}
                        </strong>
                      );
                    })()}
                  </div>
                  {(() => {
                    const tierModalBonus = getProductReferralTotals(p, safeQty);
                    return (
                      <div className="flex justify-between items-center gap-2 pt-1 border-t border-amber-200/80">
                        <span>{isBn ? 'রেফার বোনাস (মোট পাবেন):' : 'Referral Bonus (Total):'}</span>
                        <strong className="font-mono-num text-[#C8102E] text-right">
                          B {tierModalBonus.bIsFixed ? formatBdt(tierModalBonus.b) : `${tierBPct}% (${formatBdt(tierModalBonus.b)})`} · C {tierModalBonus.cIsFixed ? formatBdt(tierModalBonus.c) : `${tierCPct}% (${formatBdt(tierModalBonus.c)})`} · D {tierModalBonus.dIsFixed ? formatBdt(tierModalBonus.d) : `${tierDPct}% (${formatBdt(tierModalBonus.d)})`}
                        </strong>
                      </div>
                    );
                  })()}
                </div>

                {actionFeedback?.scope === 'order' && (
                  <div
                    role="alert"
                    className={`p-3 rounded-2xl border text-xs font-bold text-center ${
                      actionFeedback.type === 'ok'
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                        : 'bg-red-50 border-red-300 text-[#C8102E]'
                    }`}
                  >
                    {localizeMessage(actionFeedback.text, isBn)}
                  </div>
                )}

                {!ordersEnabled ? (
                  <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-700 font-bold text-center">
                    {isBn
                      ? 'অ্যাডমিনের নির্দেশনায় নতুন পণ্য ক্রয় সাময়িকভাবে বন্ধ রয়েছে।'
                      : 'Product purchases are temporarily paused by admin.'}
                  </div>
                ) : outOfStock ? (
                  <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-700 font-bold text-center">
                    {isBn ? 'দুঃখিত, এই পণ্যটির স্টক শেষ (Sold Out)।' : 'Sorry, this product is sold out.'}
                  </div>
                ) : remainingAllowance <= 0 ? (
                  <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-700 font-bold text-center">
                    {isBn
                      ? 'আপনার এই পণ্য কেনার সীমা শেষ, তাই এটি আর কেনা যাবে না'
                      : 'You have reached the purchase limit for this product, so it cannot be bought again.'}
                  </div>
                ) : user.topup_wallet_balance + user.wallet_balance < p.price * safeQty ? (
                  <button
                    type="button"
                    onClick={() => {
                      setActionFeedback(null);
                      setOrderModalProduct(null);
                      loadActiveTopupNumbers(true);
                      setSubPage('topup');
                    }}
                    className="w-full py-3.5 rounded-full bg-[#C8102E] hover:bg-[#A50D26] text-white font-bold text-sm"
                  >
                    {isBn ? 'ব্যালেন্স কম — টপ আপ করুন' : 'Low Balance — Top Up Now'}
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleConfirmOrder(safeQty)}
                    className="w-full py-3.5 rounded-full bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white font-bold text-sm min-h-[46px] inline-flex items-center justify-center gap-2"
                  >
                    {busy ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>{isBn ? 'অপেক্ষা করুন...' : 'Please wait...'}</span>
                      </>
                    ) : (
                      isBn ? 'ক্রয় নিশ্চিত করুন' : 'Confirm Purchase'
                    )}
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Weekly Salary Rules Modal */}
      {rulesModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-3xl p-5 space-y-4 max-h-[90vh] overflow-y-auto">
            <h3 className="text-center font-bold text-lg text-slate-900">
              {isBn ? 'নিয়ম' : 'Rules'}
            </h3>

            <div className="rounded-2xl bg-gradient-to-b from-[#DC2626] via-[#B91C1C] to-[#991B1B] text-white p-5 space-y-4 text-center">
              <div className="inline-block px-3.5 py-1 rounded-full bg-white text-[#C8102E] font-extrabold text-xs">
                FRUVELLA
              </div>
              <div>
                <h4 className="text-2xl font-extrabold text-amber-300">
                  {isBn ? 'সাপ্তাহিক বেতন' : 'Weekly Salary'}
                </h4>
                <p className="text-xs font-bold text-white/95 mt-1">
                  {isBn ? 'পুরস্কার একসঙ্গে যোগ হবে!' : 'Tier rewards stack together!'}
                </p>
              </div>

              <div className="space-y-1.5 text-xs sm:text-sm font-bold">
                {WEEKLY_MILESTONES.map((m) => (
                  <div
                    key={m.count}
                    className="rounded-full bg-[#FFF7E6] text-[#7F1D1D] px-4 py-2 flex items-center justify-between"
                  >
                    <span>{isBn ? `${m.count} জন` : `${m.count} Invites`}</span>
                    <span>→</span>
                    <span className="font-mono-num">{formatBdt(m.reward)}</span>
                  </div>
                ))}
              </div>

              <div className="rounded-xl bg-black/25 p-3 text-xs space-y-1">
                <p className="font-bold text-amber-300">
                  {isBn ? 'প্রতি সপ্তাহে (শুধুমাত্র বুধবার)' : 'Every Week (Wednesdays Only)'}
                </p>
                <p>
                  {isBn
                    ? 'প্রতি বুধবার ০০:০০ থেকে ২৩:৫৯ পর্যন্ত ফিক্সড সাপ্তাহিক বোনাস সংগ্রহ করা যাবে'
                    : 'Claim fixed weekly bonuses every Wednesday from 00:00 to 23:59'}
                </p>
              </div>

              <div className="rounded-xl bg-[#FFF7E6] text-slate-900 p-3 text-[11px] text-left leading-relaxed">
                {isBn
                  ? `দ্রষ্টব্য: FRUVELLA-তে একজন ব্যক্তি কেবল একটিই অ্যাকাউন্ট রাখতে পারবেন। ২৪ ঘণ্টা পূর্ণ হলে পণ্যের অর্থ ও সাপ্তাহিক বোনাস সংগ্রহ করুন। উইথড্র ফি ${feePercent}% এবং সময় ${withdrawTimeLabel}।`
                  : `Note: Each person may hold only one FRUVELLA account. Claim product payouts every 24h and weekly bonuses on Wednesdays. Withdrawal fee is ${feePercent}% and processing takes ${withdrawTimeLabel}.`}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setRulesModalOpen(false)}
              className="w-full py-3 rounded-full bg-[#C8102E] text-white font-bold text-sm"
            >
              {isBn ? 'বন্ধ' : 'Close'}
            </button>
          </div>
        </div>
      )}

      {/* Telegram / Official Channel Info Modal */}
      {telegramModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-sm bg-white rounded-3xl p-6 space-y-4 text-center">
            <div className="w-12 h-12 rounded-full bg-[#C8102E] text-white mx-auto flex items-center justify-center">
              <Send className="w-6 h-6" />
            </div>
            <h3 className="font-bold text-lg text-slate-900">
              {isBn ? 'FRUVELLA অফিসিয়াল তথ্য ও টেলিগ্রাম' : 'FRUVELLA Official Info & Telegram'}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              {isBn
                ? 'সর্বশেষ আপডেট ও অফিসিয়াল নোটিশের জন্য অ্যাপের সংবাদ বিভাগে নজর রাখুন।'
                : 'Check the News tab regularly for official announcements and updates.'}
            </p>
            <button
              type="button"
              onClick={() => setTelegramModalOpen(false)}
              className="w-full py-2.5 rounded-full bg-[#C8102E] text-white font-bold text-xs"
            >
              {isBn ? 'বন্ধ' : 'Close'}
            </button>
          </div>
        </div>
      )}

      {/* Bonus, Timed Bonus Code & Bonus History Modal */}
      {bonusModalOpen && (() => {
        const bonusHistory = transactions.filter((tx) =>
          ['login_bonus', 'referral_bonus', 'product_bonus', 'weekly_salary', 'timed_bonus'].includes(tx.type)
        );
        return (
          <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-md bg-white rounded-3xl p-6 space-y-4 max-h-[85vh] flex flex-col">
              <div className="flex items-center justify-between">
                <h3 className="font-bold text-base text-slate-900">
                  {isBn ? 'বোনাস ও পুরস্কার' : 'Bonuses & Rewards'}
                </h3>
                <button type="button" onClick={() => setBonusModalOpen(false)}>
                  <X className="w-5 h-5 text-slate-500" />
                </button>
              </div>
              <div className="space-y-3 text-sm overflow-y-auto pr-1">
                {/* Daily Timed Bonus Code Card */}
                <div className="p-4 rounded-2xl bg-gradient-to-br from-[#FFF7E6] to-[#FEF2F2] border border-amber-200 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-extrabold text-slate-900 text-xs sm:text-sm">
                      {isBn ? 'দৈনিক বোনাস কোড' : 'Daily Bonus Code'}
                    </span>
                    <span className="text-[11px] font-bold text-[#C8102E]">
                      {isBn ? 'সকাল ১০:০০ · বিকাল ৫:০০ · রাত ৯:০০' : '10:00 AM · 5:00 PM · 9:00 PM'}
                    </span>
                  </div>

                  {timedBonusLoading && !timedBonusStatus ? (
                    <p className="text-xs text-slate-500">{isBn ? 'লোড হচ্ছে...' : 'Loading...'}</p>
                  ) : timedBonusStatus?.activeCode ? (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2 bg-white rounded-xl border border-amber-300 px-3 py-2">
                        <span className="font-mono-num font-extrabold text-sm tracking-wider text-[#C8102E]">
                          {timedBonusStatus.activeCode}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            copyValue(timedBonusStatus.activeCode || '');
                            setTimedBonusCodeInput(timedBonusStatus.activeCode || '');
                          }}
                          className="px-3 py-1 rounded-lg bg-[#0A0A0C] text-white text-[11px] font-bold"
                        >
                          {copiedText === timedBonusStatus.activeCode
                            ? isBn
                              ? 'কপি হয়েছে'
                              : 'Copied'
                            : isBn
                            ? 'কপি'
                            : 'Copy'}
                        </button>
                      </div>

                      {actionFeedback?.scope === 'timed_bonus' && (
                        <div
                          role="alert"
                          className={`px-3 py-2 rounded-xl border text-xs font-bold text-center ${
                            actionFeedback.type === 'ok'
                              ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                              : 'bg-red-50 border-red-300 text-[#C8102E]'
                          }`}
                        >
                          {localizeMessage(actionFeedback.text, isBn)}
                        </div>
                      )}
                      {timedBonusStatus.alreadyClaimed ? (
                        <div className="px-3 py-2 rounded-xl bg-emerald-100 text-emerald-900 text-xs font-bold text-center">
                          {isBn
                            ? `এই সময়ের বোনাস (৳${Number(timedBonusStatus.claimedReward || 0).toFixed(2)}) গৃহীত হয়েছে। পরবর্তী কোড: ${timedBonusStatus.nextDropLabel}`
                            : `Claimed (৳${Number(timedBonusStatus.claimedReward || 0).toFixed(2)}) for this window. Next drop: ${timedBonusStatus.nextDropLabel}`}
                        </div>
                      ) : (
                        <form onSubmit={handleClaimTimedBonus} noValidate className="flex gap-2">
                          <input
                            type="text"
                            value={timedBonusCodeInput}
                            onChange={(e) => setTimedBonusCodeInput(e.target.value.toUpperCase())}
                            placeholder={timedBonusStatus.activeCode}
                            className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-mono-num uppercase focus:outline-none focus:border-[#C8102E]"
                          />
                          <button
                            type="submit"
                            disabled={busy}
                            className="shrink-0 px-4 py-2 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-60 text-white text-xs font-bold"
                          >
                            {busy ? (isBn ? 'অপেক্ষা করুন...' : 'Wait...') : isBn ? 'গ্রহণ' : 'Claim'}
                          </button>
                        </form>
                      )}
                    </div>
                  ) : (
                    <p className="text-xs font-semibold text-slate-700">
                      {isBn
                        ? `পরবর্তী কোড: ${timedBonusStatus?.nextDropLabel || 'সকাল ১০:০০'}`
                        : `Next code drop: ${timedBonusStatus?.nextDropLabel || '10:00 AM'}`}
                    </p>
                  )}
                </div>

                <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 flex justify-between items-center">
                  <span className="text-slate-800 font-semibold">
                    {isBn ? 'প্রোমোশনাল লগইন বোনাস' : 'Promotional Login Bonus'}
                  </span>
                  <strong className="font-mono-num text-emerald-700">
                    {user.login_bonus_awarded === 1
                      ? `${formatBdt(Number(settings.login_bonus_amount || 200))} (${isBn ? 'গৃহীত' : 'Claimed'})`
                      : settings.login_bonus_enabled === 'false'
                      ? isBn
                        ? 'বন্ধ রয়েছে'
                        : 'Disabled'
                      : formatBdt(Number(settings.login_bonus_amount || 200))}
                  </strong>
                </div>
                <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 flex justify-between">
                  <span className="text-slate-700">
                    {isBn ? 'মোট আমন্ত্রণ বোনাস' : 'Total Invite Bonus'}
                  </span>
                  <strong className="font-mono-num text-[#C8102E]">
                    {formatBdt(user.referral_bonus_total)}
                  </strong>
                </div>
                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 flex justify-between">
                  <span className="text-slate-700">
                    {isBn ? 'মোট আপলোড / পণ্য বোনাস' : 'Total Upgrade / Product Bonus'}
                  </span>
                  <strong className="font-mono-num text-emerald-700">
                    {formatBdt(user.product_bonus_total)}
                  </strong>
                </div>
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 flex justify-between">
                  <span className="text-slate-700">
                    {isBn ? 'এই সপ্তাহের আমন্ত্রণ' : "This Week's Invites"}
                  </span>
                  <strong className="font-mono-num text-slate-900">
                    {isBn ? `${weekCount} জন` : `${weekCount} members`}
                  </strong>
                </div>

                <div className="pt-2">
                  <h4 className="font-bold text-xs text-slate-700 mb-2">
                    {isBn ? 'বোনাস ইতিহাস' : 'Bonus History'}
                  </h4>
                  {bonusHistory.length === 0 ? (
                    <p className="text-xs text-slate-500 text-center py-3 bg-slate-50 rounded-xl">
                      {isBn ? 'এখনো কোনো বোনাস লেনদেন নেই।' : 'No bonus transactions yet.'}
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 px-3">
                      {bonusHistory.slice(0, 15).map((tx) => (
                        <div key={tx.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                          <span className="text-slate-700 truncate whitespace-nowrap">
                            {formatShortTransactionTitle(tx, isBn)}
                          </span>
                          <span className="font-mono-num font-bold text-emerald-700 shrink-0">
                            +{formatBdt(tx.amount)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setBonusModalOpen(false)}
                className="w-full py-3 rounded-full bg-[#C8102E] text-white font-bold text-sm shrink-0"
              >
                {isBn ? 'বন্ধ করুন' : 'Close'}
              </button>
            </div>
          </div>
        );
      })()}

      {/* Notices Modal */}
      {noticesModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg bg-white rounded-3xl p-6 space-y-4 max-h-[80vh] flex flex-col">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-lg text-slate-900">
                {isBn ? 'অফিসিয়াল বিজ্ঞপ্তি' : 'Official Notices'}
              </h3>
              <button type="button" onClick={() => setNoticesModalOpen(false)}>
                <X className="w-5 h-5 text-slate-500" />
              </button>
            </div>
            <div className="overflow-y-auto space-y-3 pr-1">
              {notifications.length === 0 ? (
                <p className="text-xs text-slate-500 py-6 text-center">
                  {isBn ? 'কোনো নতুন বিজ্ঞপ্তি নেই।' : 'No new notices.'}
                </p>
              ) : (
                notifications.map((n) => (
                  <div key={n.id} className="p-4 rounded-2xl bg-[#F4F5F7] border border-slate-200 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-bold text-sm text-[#C8102E]">{n.title_bn}</p>
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    </div>
                    <p className="text-xs text-slate-700 leading-relaxed">{n.body_bn}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      {/* Standalone Disabled APK Download Popup Modal (no download page behind it) */}
      {apkDisabledModalOpen && (() => {
        const disableReason = String(settings.apk_disable_reason || '').trim();
        const disableLogoRaw = String(settings.apk_disable_logo || '').trim();
        const hasDisableLogo =
          Boolean(disableLogoRaw) && !apkDisableLogoFailed && isSafeClientLogoUrl(disableLogoRaw);
        return (
          <div
            className="fixed inset-0 z-[95] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="apk-disabled-home-modal-title"
          >
            <div className="w-full max-w-sm rounded-3xl bg-white border border-rose-200 shadow-2xl overflow-hidden animate-fade-in">
              <div className="flex justify-end px-4 pt-3">
                <button
                  type="button"
                  onClick={() => setApkDisabledModalOpen(false)}
                  className="w-8 h-8 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center transition-colors"
                  aria-label={isBn ? 'বন্ধ করুন' : 'Close'}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="px-6 pb-6 pt-1 text-center space-y-4">
                {hasDisableLogo ? (
                  <div className="w-24 h-24 rounded-2xl bg-slate-50 border border-slate-200 mx-auto overflow-hidden flex items-center justify-center p-2 shadow-xs">
                    <img
                      src={disableLogoRaw}
                      alt={isBn ? 'অ্যাপ নোটিশ লোগো' : 'Notice Logo'}
                      referrerPolicy="no-referrer"
                      onError={() => setApkDisableLogoFailed(true)}
                      className="w-full h-full object-contain"
                    />
                  </div>
                ) : (
                  <div className="w-16 h-16 rounded-2xl bg-rose-100 text-[#C8102E] mx-auto flex items-center justify-center">
                    <Ban className="w-8 h-8" />
                  </div>
                )}

                <div className="space-y-2">
                  <h3
                    id="apk-disabled-home-modal-title"
                    className="text-lg font-extrabold text-slate-900"
                  >
                    {isBn ? 'অ্যাপ ডাউনলোড বন্ধ রয়েছে' : 'App Download Disabled'}
                  </h3>
                  <div className="p-3.5 rounded-2xl bg-rose-50/90 border border-rose-200 text-sm text-slate-800 leading-relaxed whitespace-pre-wrap break-words">
                    {disableReason ||
                      (isBn
                        ? 'এই মুহূর্তে অ্যাপ ডাউনলোড সাময়িকভাবে বন্ধ রাখা হয়েছে। অনুগ্রহ করে পরে আবার চেষ্টা করুন।'
                        : 'App download is temporarily disabled. Please try again later.')}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setApkDisabledModalOpen(false)}
                  className="w-full py-3 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] text-white font-bold text-sm transition-colors shadow-sm"
                >
                  {isBn ? 'বন্ধ করুন' : 'Close'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
