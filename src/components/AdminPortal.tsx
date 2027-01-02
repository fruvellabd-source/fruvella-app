import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  LayoutDashboard,
  Users,
  ShoppingBag,
  ClipboardList,
  CreditCard,
  Headphones,
  Settings,
  DatabaseBackup,
  History,
  ArrowLeft,
  Shield,
  ShieldCheck,
  Eye,
  EyeOff,
  LogOut,
  Plus,
  CheckCircle2,
  XCircle,
  Download,
  Upload,
  UserPlus,
  Send,
  UserCheck,
  Clock,
  LockOpen,
  Copy,
  Gift,
  KeyRound,
  Search,
  RefreshCw,
  Trash2,
  AlertTriangle,
  Image as ImageIcon,
  Paperclip,
  X,
  Loader2,
  AlertCircle,
  Wallet,
} from 'lucide-react';
import {
  DEFAULT_PRODUCT_GROUP_NAME,
  getOrderedProductGroupNames,
  isLegacyProductCategory,
  parseProductGroupNamesSetting,
  resolveProductGroupName,
} from '../lib/productGroups.ts';
import {
  apiFetch,
  formatBdt,
  formatDateTimeBn,
  getAdminToken,
  isFirebaseDirectMode,
  isFirestoreAuthoritativePath,
  resolveApiUrl,
  setAdminToken,
} from '../api.ts';
import { isSupportTicketTransferred, normalizeTelegramUrl, TRANSFERRED_TICKET_STATUSES } from '../lib/agentHandoffShared.ts';
import {
  AdminReferralCode,
  MerchantAccountType,
  MerchantEntry,
  NotificationItem,
  OrderRecord,
  PaymentChangeRequest,
  Product,
  ReferralHistoryItem,
  SupportMessage,
  SupportTicket,
  TopupRequest,
  UserProfile,
  WithdrawRequest,
} from '../types.ts';
import {
  FRUIT_LOGO_OPTIONS,
  FruitVisual,
  FruvellaAppleLogo,
  FruvellaLogo,
  setBrandLogoUrl,
} from './FruitVisual.tsx';
import { onAuthStateChanged } from 'firebase/auth';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { auth, authPersistenceReady, db } from '../firebase.ts';
import { handleFirebaseApiRequest } from '../lib/firebaseBackend.ts';
import { normalizeProductActiveFlag } from '../lib/firebaseCatalogSync.ts';
import {
  checkAdminLockInFirestore,
  creditMemberInFirestoreByAdmin,
  deleteMemberFromFirestoreByAdmin,
  deleteProductFromFirestore,
  fetchAdminPrimaryFromFirestore,
  fetchAllMembersFromFirestoreByAdmin,
  fetchAllTopupsFromFirestoreByAdmin,
  fetchPaymentChannelsFromFirestore,
  invalidateAdminMembersCache,
  isFirebaseAdminSessionEmail,
  toAdminAuthEmail,
  lockPrimaryAdminInFirestore,
  registerFirebaseAdmin,
  rollbackFirebaseAdminRegistration,
  signInFirebaseAdmin,
  wipeAllMembersFromFirestoreByAdmin,
  signOutFirebaseAdmin,
  syncAdminPrimaryPhoneInFirestore,
  syncAllProductsToFirestore,
  syncAppSettingsToFirestore,
  syncFirebaseAdminPassword,
  syncOrderMutationToFirestoreByAdmin,
  syncPaymentChannelsToFirestore,
  syncProductToFirestore,
  syncTopupVerificationToFirestoreByAdmin,
  syncWithdrawVerificationToFirestoreByAdmin,
  updateMemberFieldsInFirestoreByAdmin,
  updateMemberStatusInFirestoreByAdmin,
  backfillProductPurchaseCountsByAdmin,
  backfillTeamTargetRechargesByAdmin,
  auditAndRecoverMembersFromFirestoreByAdmin,
  auditOrderRuleReadinessByAdmin,
  auditAndFixDoubleDailyClaimsByAdmin,
  auditAndFixMissingDailyPayoutCreditsByAdmin,
  checkCurrentAdminRegistrationStatus,
  safelyRegisterCurrentAdminBeforeRollout,
  syncTargetEligibilityByAdmin,
  recordAdminDiagnosticError,
  recordAdminDiagnosticSuccess,
  getAdminDiagnosticDetails,
  type AdminRegistrationStatus,
  type DoubleClaimAuditResult,
  type MissingPayoutCreditAuditResult,
  type FirestoreSyncResult,
  type OrderRuleAuditResult,
} from '../lib/firebaseAdminSync.ts';
import { FruvellaApkManager } from './FruvellaApkManager.tsx';
import {
  fetchAppSettingsFromFirestore,
  fetchAppSettingsWithMetaFromFirestore,
  fetchProductsFromFirestore,
  fetchProductsWithMetaFromFirestore,
  getIsoTimeMs,
  subscribeAppSettingsFromFirestore,
} from '../lib/firebaseCatalogSync.ts';
import { syncMaintenanceModeToFirestore } from '../lib/firebaseMaintenance.ts';
import { normalizeBdPhoneClient, normalizeFirebaseAuthErrorMessage } from '../lib/firebaseMemberSync.ts';
import { ChatMediaItem } from '../lib/firebaseMedia';

type AdminTab =
  | 'dashboard'
  | 'members'
  | 'referrals'
  | 'migration'
  | 'products'
  | 'orders'
  | 'payments_otp'
  | 'support_agents'
  | 'settings_notices'
  | 'audit_backups';

function getSupportMsgIdentityKey(m: Partial<SupportMessage>, idx: number): string {
  const did = m.doc_id ? String(m.doc_id).trim() : '';
  if (did) return `doc:${did}`;
  const cid = m.client_id ? String(m.client_id).trim() : '';
  if (cid) return `cli:${cid}`;
  const num = Number(m.id || 0);
  if (num > 0) return `id:${num}`;
  return `ts:${String(m.created_at || '')}:${String(m.sender_type || '')}:${idx}`;
}

function mergeAdminSupportMessages(
  existing: SupportMessage[] = [],
  incoming: SupportMessage[] = []
): SupportMessage[] {
  const byKey = new Map<string, SupportMessage>();
  existing.forEach((m, idx) => {
    if (!m) return;
    byKey.set(getSupportMsgIdentityKey(m, idx), m);
  });
  incoming.forEach((m, idx) => {
    if (!m) return;
    const key = getSupportMsgIdentityKey(m, idx);
    const prev = byKey.get(key);
    byKey.set(key, prev ? { ...prev, ...m } : m);
  });
  const merged = Array.from(byKey.values());
  merged.sort((a, b) => {
    const ta = Date.parse(String(a.created_at || '')) || 0;
    const tb = Date.parse(String(b.created_at || '')) || 0;
    if (ta !== tb) return ta - tb;
    return Number(a.id || 0) - Number(b.id || 0);
  });
  return merged;
}

function mergeAdminSupportTickets(
  prevList: SupportTicket[] = [],
  nextList: SupportTicket[] = [],
  pruneMissing = false
): SupportTicket[] {
  const prevById = new Map<string, SupportTicket>();
  for (const t of prevList) {
    prevById.set(String(t.id), t);
  }
  const filteredIncoming = nextList.filter((tk) => isSupportTicketTransferred(tk));
  if (pruneMissing) {
    return filteredIncoming.map((tk) => {
      const prev = prevById.get(String(tk.id));
      return {
        ...prev,
        ...tk,
        messages: mergeAdminSupportMessages(prev?.messages || [], tk.messages || []),
      };
    });
  }
  const outMap = new Map<string, SupportTicket>(prevById);
  for (const tk of filteredIncoming) {
    const idKey = String(tk.id);
    const prev = outMap.get(idKey);
    outMap.set(idKey, {
      ...prev,
      ...tk,
      messages: mergeAdminSupportMessages(prev?.messages || [], tk.messages || []),
    });
  }
  return Array.from(outMap.values());
}

export function AdminPortal({
  initialTab = 'dashboard',
  standalone = false,
  onBackToCustomer,
}: {
  initialTab?: AdminTab;
  standalone?: boolean;
  onBackToCustomer?: () => void;
}) {
  const adminActionLockRef = useRef(false);
  const [authed, setAuthed] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [needsClaim, setNeedsClaim] = useState(false);
  const [hasAdminPhone, setHasAdminPhone] = useState(true);
  const [adminLoginPhone, setAdminLoginPhone] = useState('');
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [recoverySecretCode, setRecoverySecretCode] = useState('');
  const [showAdminReset, setShowAdminReset] = useState(false);
  const [adminResetMethod, setAdminResetMethod] = useState<'secret' | 'dual_admin'>('secret');
  const [adminResetPhone, setAdminResetPhone] = useState('');
  const [approverPhone, setApproverPhone] = useState('');
  const [approverPasscode, setApproverPasscode] = useState('');
  const [targetAdminPhone, setTargetAdminPhone] = useState('');
  const [resetNewPasscode, setResetNewPasscode] = useState('');
  const [confirmResetPasscode, setConfirmResetPasscode] = useState('');
  const [authError, setAuthError] = useState('');
  const [authSuccess, setAuthSuccess] = useState('');

  const [tab, setTab] = useState<AdminTab>(initialTab);
  const [overview, setOverview] = useState<any>(null);
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [selectedTicketId, setSelectedTicketId] = useState<number | null>(null);
  const [showArchivedMessages, setShowArchivedMessages] = useState(false);
  const [adminChatReply, setAdminChatReply] = useState('');
  const [adminChatMedia, setAdminChatMedia] = useState<{
    mediaUrl: string;
    mediaType: 'image' | 'video';
    mediaName: string;
  } | null>(null);
  const [adminUploadingMedia, setAdminUploadingMedia] = useState(false);
  const adminTypingTimerRef = useRef<number | null>(null);
  const adminTypingLastSentRef = useRef<number>(0);
  const adminTypingTicketRef = useRef<number | string | null>(null);

  const sendAdminTyping = useCallback((ticketId: number | string | null, typing: boolean) => {
    if (!ticketId) return;
    const token = getAdminToken();
    apiFetch(
      `/api/support-desk/tickets/${ticketId}/typing`,
      { method: 'POST', body: JSON.stringify({ typing }) },
      token || undefined
    ).catch(() => {});
  }, []);

  useEffect(() => {
    const prevId = adminTypingTicketRef.current;
    if (prevId && prevId !== selectedTicketId && adminTypingLastSentRef.current > 0) {
      if (adminTypingTimerRef.current) {
        window.clearTimeout(adminTypingTimerRef.current);
        adminTypingTimerRef.current = null;
      }
      adminTypingLastSentRef.current = 0;
      sendAdminTyping(prevId, false);
    }
    adminTypingTicketRef.current = selectedTicketId;
    return () => {
      if (adminTypingTimerRef.current) {
        window.clearTimeout(adminTypingTimerRef.current);
        adminTypingTimerRef.current = null;
      }
      if (adminTypingTicketRef.current && adminTypingLastSentRef.current > 0) {
        const tid = adminTypingTicketRef.current;
        adminTypingLastSentRef.current = 0;
        sendAdminTyping(tid, false);
      }
    };
  }, [selectedTicketId, sendAdminTyping]);

  // Member Search, Filter, Infinite Scroll (50 per batch), One-time Reset OTP & Sub-Admin RBAC state
  const MEMBERS_PAGE_SIZE = 50;
  const [memberSearch, setMemberSearch] = useState('');
  const [memberStatusFilter, setMemberStatusFilter] = useState<'all' | 'active' | 'suspended'>('all');
  const [serverSearchedMembers, setServerSearchedMembers] = useState<UserProfile[] | null>(null);
  const [searchingMembers, setSearchingMembers] = useState(false);
  const [memberPage, setMemberPage] = useState(1);
  const [loadingMoreMembers, setLoadingMoreMembers] = useState(false);
  const membersLoadMoreRef = useRef<HTMLDivElement | null>(null);
  const [otpExpiryMinutes, setOtpExpiryMinutes] = useState('3');
  const [otpPurpose, setOtpPurpose] = useState<
    'admin_password_reset' | 'payment_account_change' | 'password_change'
  >('admin_password_reset');
  const [generatedOtpOnce, setGeneratedOtpOnce] = useState<{
    otpId: number;
    otpCode: string;
    purpose?: string;
    expiresAt: string;
    memberName: string;
    memberPhone: string;
    memberCode: string;
  } | null>(null);
  const [newSubAdmin, setNewSubAdmin] = useState({
    name: '',
    phone: '',
    password: '',
    permissions: ['members', 'payments', 'support', 'otps'] as string[],
  });

  // Member Edit, Suspend, & Full Details + Direct Credit Modal state
  const [editingMember, setEditingMember] = useState<UserProfile | null>(null);
  const [suspendingMember, setSuspendingMember] = useState<UserProfile | null>(null);
  const [suspendReason, setSuspendReason] = useState('');
  const [memberDetails, setMemberDetails] = useState<any>(null);
  const [deleteMemberPhoneInput, setDeleteMemberPhoneInput] = useState('');
  const [confirmDeleteMemberStep, setConfirmDeleteMemberStep] = useState(false);
  const [wipeAllOpen, setWipeAllOpen] = useState(false);
  const [wipeAllConfirmText, setWipeAllConfirmText] = useState('');
  const [orphanPhoneInput, setOrphanPhoneInput] = useState('');
  const [fbAdminConnected, setFbAdminConnected] = useState(false);
  const [firestoreSyncError, setFirestoreSyncError] = useState('');
  const [creditForm, setCreditForm] = useState({
    walletType: 'wallet_balance' as 'wallet_balance' | 'topup_wallet_balance',
    amount: '',
    note: '',
  });
  const [debitForm, setDebitForm] = useState({
    walletType: 'topup_wallet_balance' as 'wallet_balance' | 'topup_wallet_balance',
    amount: '',
  });
  const [adminPayForm, setAdminPayForm] = useState({
    method: 'bkash' as 'bkash' | 'nagad',
    accountHolder: '',
    accountNumber: '',
  });

  // Optional Rejection Reason Modal for Topups & Withdrawals
  const [rejectionModal, setRejectionModal] = useState<{
    type: 'topup' | 'withdraw';
    id: number | string;
    requestNumber: string;
    memberName?: string;
    amount: number;
    firestoreOnly?: boolean;
  } | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [previewTopupModal, setPreviewTopupModal] = useState<TopupRequest | null>(null);

  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const [confirmClearErrorLogs, setConfirmClearErrorLogs] = useState(false);
  const [adminFeedback, setAdminFeedback] = useState<{
    scope: string;
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  // Add/Edit Product state
  const [newProd, setNewProd] = useState({
    name_bn: '',
    name_en: '',
    origin_country: '',
    category: DEFAULT_PRODUCT_GROUP_NAME,
    description_bn: '',
    weight_label: '১ কেজি',
    price: '',
    daily_return: '',
    total_return: '',
    cycle_days: '1',
    max_per_user: '5',
    invite_bonus: '120',
    upload_bonus: '80',
    tier_b_bonus: '',
    tier_c_bonus: '',
    tier_d_bonus: '',
    logo_badge: '',
    image_key: 'yubari_melon',
    stock_qty: '20',
    availability_status: 'available',
    custom_image_url: '',
  });
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [customProductGroups, setCustomProductGroups] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem('fruvella_admin_custom_product_groups');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.map((x) => String(x || '').trim()).filter((x) => x && x.length <= 80)
        : [];
    } catch {
      return [];
    }
  });
  const mergeProductGroupNamesFromSettings = useCallback((rawSetting?: string | null) => {
    const incoming = parseProductGroupNamesSetting(rawSetting);
    if (incoming.length === 0) return;
    setCustomProductGroups((prev) => {
      const merged = [...prev];
      for (const g of incoming) {
        if (!merged.includes(g)) merged.push(g);
      }
      try {
        window.localStorage.setItem('fruvella_admin_custom_product_groups', JSON.stringify(merged));
      } catch {
        // ignore storage errors
      }
      return merged;
    });
  }, []);
  const [newGroupNameInput, setNewGroupNameInput] = useState('');
  const [editGroupNameInput, setEditGroupNameInput] = useState('');
  const addCustomProductGroupName = (rawName: string): string | null => {
    const clean = String(rawName || '').trim();
    if (!clean) {
      notify('নতুন পণ্যের নাম লিখুন।', 'err');
      return null;
    }
    if (clean.length > 80) {
      notify('পণ্যের নাম সর্বোচ্চ ৮০ অক্ষরের হতে পারবে।', 'err');
      return null;
    }
    if (isLegacyProductCategory(clean)) {
      notify('অনুগ্রহ করে একটি আসল ও অর্থবহ নাম লিখুন।', 'err');
      return null;
    }
    if (!customProductGroups.includes(clean)) {
      const next = [...customProductGroups, clean];
      try {
        window.localStorage.setItem('fruvella_admin_custom_product_groups', JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      setCustomProductGroups(next);
      const token = getAdminToken();
      const serialized = JSON.stringify(next);
      void apiFetch<{ settings?: Record<string, string> }>(
        '/api/admin/settings',
        {
          method: 'POST',
          body: JSON.stringify({ product_group_names: serialized }),
        },
        token || undefined
      )
        .then((res) => {
          if (res?.settings) {
            void syncAppSettingsToFirestore(res.settings).catch(() => {});
          }
        })
        .catch(() => {});
    }
    notify(`"${clean}" পণ্যের নাম প্রস্তুত হয়েছে। এই নামের ভিতরে পণ্য যোগ করে সংরক্ষণ করুন।`, 'ok');
    return clean;
  };

  // Create Agent state
  const [newAgent, setNewAgent] = useState({
    name: '',
    phone: '',
    password: '',
    agent_duty: 'গ্রাহক সহায়তা ও হিসাব সমাধান',
  });

  // Legacy Migration stage state
  const [legacyForm, setLegacyForm] = useState({
    legacy_member_id: '',
    name: '',
    phone: '',
    legacy_balance: '0',
    legacy_due: '0',
    legacy_bonuses: '0',
  });
  const [migTempPassword, setMigTempPassword] = useState('');

  // Settings & Multi-number merchant inputs (bKash & Nagad Only) + Notice state
  const [settingsForm, setSettingsForm] = useState<Record<string, string>>({});
  const [backfillRunning, setBackfillRunning] = useState(false);
  const [backfillStatus, setBackfillStatus] = useState<string>('');
  const [eligibilitySyncRunning, setEligibilitySyncRunning] = useState(false);
  const [eligibilitySyncStatus, setEligibilitySyncStatus] = useState<string>('');
  const [adminRegStatus, setAdminRegStatus] = useState<AdminRegistrationStatus | null>(null);
  const [adminRegChecking, setAdminRegChecking] = useState(false);
  const [adminRegBusy, setAdminRegBusy] = useState(false);
  const [adminRegFormOpen, setAdminRegFormOpen] = useState(false);
  const [adminRegPhone, setAdminRegPhone] = useState('');
  const [adminRegPassword, setAdminRegPassword] = useState('');
  const [adminRegMsg, setAdminRegMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [orderAuditBusy, setOrderAuditBusy] = useState(false);
  const [orderAuditResult, setOrderAuditResult] = useState<OrderRuleAuditResult | null>(null);
  const [doubleClaimAuditBusy, setDoubleClaimAuditBusy] = useState(false);
  const [doubleClaimAuditResult, setDoubleClaimAuditResult] = useState<DoubleClaimAuditResult | null>(null);
  const [missingPayoutAuditBusy, setMissingPayoutAuditBusy] = useState(false);
  const [missingPayoutAuditResult, setMissingPayoutAuditResult] = useState<MissingPayoutCreditAuditResult | null>(null);
  const [newChannelNumber, setNewChannelNumber] = useState<{
    bkash: string;
    nagad: string;
  }>({ bkash: '', nagad: '' });
  const [newChannelLabel, setNewChannelLabel] = useState<{
    bkash: string;
    nagad: string;
  }>({ bkash: '', nagad: '' });
  const [newChannelAccountType, setNewChannelAccountType] = useState<{
    bkash: MerchantAccountType;
    nagad: MerchantAccountType;
  }>({ bkash: 'personal', nagad: 'personal' });
  const [editingMerchant, setEditingMerchant] = useState<{
    channel: 'bkash' | 'nagad';
    id: string;
    number: string;
    label: string;
    account_type: MerchantAccountType;
  } | null>(null);
  const [editingOrder, setEditingOrder] = useState<OrderRecord | null>(null);
  const [editingNotice, setEditingNotice] = useState<NotificationItem | null>(null);
  const [newQuickTopic, setNewQuickTopic] = useState('');
  const [channelEnabledDraft, setChannelEnabledDraft] = useState<
    Partial<Record<'bkash' | 'nagad', boolean>>
  >({});
  const [channelModeDraft, setChannelModeDraft] = useState<
    Partial<Record<'bkash' | 'nagad', 'rotate' | 'primary'>>
  >({});
  const [entryTypeDraft, setEntryTypeDraft] = useState<Record<string, MerchantAccountType>>({});
  const [entryEnabledDraft, setEntryEnabledDraft] = useState<Record<string, boolean>>({});
  const prevTabRef = useRef<AdminTab>(initialTab);
  const [noticeForm, setNoticeForm] = useState({ title_bn: '', body_bn: '' });
  const [adminSecurityForm, setAdminSecurityForm] = useState({
    currentSecretOrPassword: '',
    newPhone: '',
    newPasscode: '',
    newRecoverySecretCode: '',
  });

  // Backup restore upload JSON & explicit confirmation state
  const [restoreJsonInput, setRestoreJsonInput] = useState('');
  const [pendingRestoreConfirm, setPendingRestoreConfirm] = useState<
    | { mode: 'id'; backupId: number; backupName: string }
    | { mode: 'json'; snapshotJson: string }
    | null
  >(null);
  const [restoreConfirmError, setRestoreConfirmError] = useState('');
  const [pendingArchiveMessage, setPendingArchiveMessage] = useState<{
    id: number | string;
    ticketId: number | string;
    docId?: string;
    senderName?: string;
    content?: string;
  } | null>(null);

  // Admin Referral Code Management & Tracking state
  const [newRefCode, setNewRefCode] = useState({
    code: '',
    label: '',
    expiryDays: '',
    maxUses: '',
    allowAiShare: true,
  });
  const [editingRefCode, setEditingRefCode] = useState<AdminReferralCode | null>(null);
  const [referralSearch, setReferralSearch] = useState('');
  const [confirmDeleteSubId, setConfirmDeleteSubId] = useState<number | null>(null);
  const [logoUrlInput, setLogoUrlInput] = useState('');
  const logoInitializedRef = useRef(false);
  const firestoreReconciledRef = useRef(false);
  const initialFsMembersLoadedRef = useRef(false);
  const tabRef = useRef<AdminTab>(initialTab);
  tabRef.current = tab;
  const [simCalc, setSimCalc] = useState({ price: '2500', daily: '45', days: '36' });

  const withAdminTimeout = <T,>(promise: Promise<T>, ms = 22000): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        reject(new Error('সার্ভার/Firestore সাড়া দিতে বেশি সময় নিচ্ছে। দয়া করে আবার চেষ্টা করুন।'));
      }, ms);
      promise.then(
        (val) => {
          window.clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          window.clearTimeout(timer);
          reject(err);
        }
      );
    });

  const notify = (msg: string, explicitType?: 'ok' | 'err') => {
    const inferredErr =
      explicitType ||
      (/^(ব্যর্থ|সতর্কতা|দুঃখিত|অনুগ্রহ|সঠিক|সমর্থিত)/.test(msg.trim()) ||
      /(করা যায়নি|ব্যর্থ হয়েছে|পাওয়া যায়নি)/.test(msg)
        ? 'err'
        : 'ok');
    if (toastTimerRef.current) {
      window.clearTimeout(toastTimerRef.current);
    }
    setToast({ type: inferredErr, text: msg });
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 5500);
  };

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (prevTabRef.current === 'settings_notices' && tab !== 'settings_notices') {
      setChannelEnabledDraft({});
      setChannelModeDraft({});
      setEntryTypeDraft({});
      setEntryEnabledDraft({});
      setNewQuickTopic('');
      if (overview?.settings) {
        setSettingsForm(overview.settings);
      }
    }
    prevTabRef.current = tab;
  }, [tab, overview?.settings]);

  useEffect(() => {
    apiFetch<{ settings?: Record<string, string> }>('/api/config/live', {}, null)
      .then((cfg) => {
        if (cfg.settings) setBrandLogoUrl(cfg.settings.custom_logo_url || '');
      })
      .catch(() => {});

    (async () => {
      const [boot, fsLock] = await Promise.all([
        apiFetch<{ needsClaim: boolean; hasAdminPhone?: boolean; sessionActive?: boolean }>(
          '/api/admin/bootstrap-status',
          {},
          null
        ).catch(() => ({
          needsClaim: false,
          hasAdminPhone: true,
          sessionActive: false,
        })),
        checkAdminLockInFirestore().catch(() => ({ locked: false })),
      ]);

      await authPersistenceReady.catch(() => undefined);
      const shouldVerifySession = Boolean(
        boot.sessionActive || getAdminToken() || auth.currentUser
      );
      const sess = shouldVerifySession
        ? await apiFetch<{ ok: boolean }>('/api/admin/session', {}, getAdminToken() || undefined)
            .then(() => ({ ok: true, unauthorized: false }))
            .catch((err: any) => ({ ok: false, unauthorized: err?.status === 401 }))
        : { ok: false, unauthorized: true };

      const permanentlyLocked = !boot.needsClaim || Boolean(fsLock?.locked);
      setNeedsClaim(!permanentlyLocked);
      setHasAdminPhone(boot.hasAdminPhone !== false || Boolean(fsLock?.locked));
      if (sess.ok) {
        setAuthed(true);
      } else {
        setAdminToken(null);
        setAuthed(false);
      }
      setCheckingSession(false);
    })();
  }, []);

  const formatBackfillStatus = (res: Awaited<ReturnType<typeof backfillTeamTargetRechargesByAdmin>>): string => {
    if (!res.ok) return res.error || 'ব্যাকফিল ব্যর্থ হয়েছে।';
    const diag = ` [members: ${res.totalMembers ?? 0}, topup_requests: ${res.totalTopupDocs ?? 0} (${res.topupStatuses || 'none'}), transactions/topup: ${res.totalTopupTxDocs ?? 0} (${res.txStatuses || 'none'})${res.readErrors ? `, ত্রুটি: ${res.readErrors}` : ''}]`;
    if (res.scannedTopups === 0) {
      return `কোনো রিচার্জ পাওয়া যায় নাই, ফিল্টার চেক করুন।${diag}`;
    }
    const parts = [
      `${res.scannedTopups}টি স্ক্যান`,
      `${res.written}টি নতুন যোগ`,
      `${res.skipped}টি আগে থেকেই ছিল/বাদ`,
    ];
    if (res.noUpline) parts.push(`${res.noUpline}টি আপলাইনবিহীন`);
    if (res.failed) parts.push(`${res.failed}টি ব্যর্থ`);
    return `ব্যাকফিল সম্পন্ন: ${parts.join(', ')}।${diag}`;
  };

  const refreshAdminRegStatus = useCallback(async () => {
    setAdminRegChecking(true);
    try {
      const s = await checkCurrentAdminRegistrationStatus();
      setAdminRegStatus(s);
    } catch {
      setAdminRegStatus(null);
    } finally {
      setAdminRegChecking(false);
    }
  }, []);

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      const ok = Boolean(fbUser && isFirebaseAdminSessionEmail(fbUser.email));
      setFbAdminConnected(ok);
      if (ok) {
        setFirestoreSyncError('');
        void refreshAdminRegStatus();
        try {
          if (localStorage.getItem('fruvella_bcd_backfill_v2_done') !== '1') {
            setBackfillRunning(true);
            setBackfillStatus('পুরনো অনুমোদিত রিচার্জ অটো-ব্যাকফিল চলছে…');
            void backfillTeamTargetRechargesByAdmin()
              .then((res) => {
                if (res.ok && res.failed === 0 && res.scannedTopups > 0 && !res.readErrors) {
                  try {
                    localStorage.setItem('fruvella_bcd_backfill_v2_done', '1');
                  } catch {
                    // ignore storage error
                  }
                }
                setBackfillStatus(formatBackfillStatus(res));
              })
              .catch((err: any) => {
                setBackfillStatus(err?.message || 'অটো-ব্যাকফিল ব্যর্থ হয়েছে।');
              })
              .finally(() => {
                setBackfillRunning(false);
              });
          }
        } catch {
          // ignore localStorage error
        }
      }
    });
    return () => unsubAuth();
  }, []);

  const reconcileFirestoreOnce = useCallback(async (ov: any, token: string | null) => {
    if (firestoreReconciledRef.current || !ov) return;
    firestoreReconciledRef.current = true;
    try {
      const [{ products: fsProducts, maxUpdatedAtMs: fsMaxMs }, fsSettingsMeta, fsChannels] = await Promise.all([
        fetchProductsWithMetaFromFirestore().catch(() => ({ products: [], maxUpdatedAtMs: 0 })),
        fetchAppSettingsWithMetaFromFirestore().catch(() => null),
        fetchPaymentChannelsFromFirestore().catch(() => null),
      ]);

      const fsSettings = fsSettingsMeta?.settings || null;
      const sqlProducts: Product[] = Array.isArray(ov.products) ? ov.products : [];
      const sqlConfigVer = String(ov.settings?.config_version || '1');
      const sqlAppVerNum = Number(sqlConfigVer || 0);
      const fsAppVerNum = Number(fsSettings?.config_version || 0);
      const hasProductAuditMutation = Array.isArray(ov.auditLogs)
        ? ov.auditLogs.some((l: any) =>
            String(l?.action || '').startsWith('PRODUCT_') || l?.action === 'SETTINGS_UPDATE'
          )
        : false;
      const sqlMaxMs = sqlProducts.reduce((m, p) => Math.max(m, getIsoTimeMs(p.updated_at)), 0);

      // If Firestore has no products yet, seed Firestore from current SQLite once.
      if (fsProducts.length === 0 && sqlProducts.length > 0) {
        await syncAllProductsToFirestore(sqlProducts, true).catch(() => {});
        if (ov.settings) {
          await syncAppSettingsToFirestore(ov.settings).catch(() => {});
          await syncPaymentChannelsToFirestore(ov.settings).catch(() => {});
        }
        return;
      }

      // If SQLite booted fresh with seed defaults OR Firestore has strictly newer settings/products, hydrate SQLite from Firestore!
      const hasNewerFirestoreSettings =
        Boolean(fsSettings) && (fsAppVerNum > sqlAppVerNum || (sqlConfigVer === '1' && fsAppVerNum > 1));
      const shouldHydrateSqliteFromFirestore =
        hasNewerFirestoreSettings ||
        (fsProducts.length > 0 &&
          ((sqlConfigVer === '1' && !hasProductAuditMutation) || fsMaxMs > sqlMaxMs + 1000));

      if (shouldHydrateSqliteFromFirestore) {
        const hydrated = await apiFetch<{ ok: boolean; products?: Product[] }>(
          '/api/admin/hydrate-from-firestore',
          {
            method: 'POST',
            body: JSON.stringify({
              firestoreProducts: fsProducts,
              firestoreAppSettings: fsSettings,
              firestorePaymentChannels: fsChannels,
            }),
          },
          token || undefined
        ).catch(() => null);
        if (hydrated?.ok) {
          const freshOv = await apiFetch<any>('/api/admin/overview', {}, token || undefined).catch(() => null);
          if (freshOv) {
            setOverview(freshOv);
            if (freshOv.settings) {
              setSettingsForm(freshOv.settings);
              setBrandLogoUrl(freshOv.settings.custom_logo_url || '');
            }
          }
        }
      }
    } catch {
      // Non-blocking reconciliation
    }
  }, []);

  const loadData = useCallback(async (forceRefresh = false) => {
    const token = getAdminToken();
    try {
      await authPersistenceReady;
      const ovUrl = forceRefresh ? '/api/admin/overview?fresh=1' : '/api/admin/overview';
      const [ov, tks] = await Promise.all([
        apiFetch<any>(ovUrl, {}, token || undefined),
        apiFetch<{ tickets: SupportTicket[] }>('/api/support-desk/tickets', {}, token || undefined),
      ]);

      // In Express mode, merge Firestore authoritative members & topups so nothing created/approved in Firestore disappears
      if (
        !isFirebaseDirectMode() &&
        auth.currentUser &&
        isFirebaseAdminSessionEmail(auth.currentUser.email) &&
        (!initialFsMembersLoadedRef.current || forceRefresh || tabRef.current === 'payments_otp')
      ) {
        initialFsMembersLoadedRef.current = true;
        const [fsMembers, fsTopups] = await Promise.all([
          fetchAllMembersFromFirestoreByAdmin(forceRefresh).catch(() => []),
          fetchAllTopupsFromFirestoreByAdmin().catch(() => []),
        ]);

        if (fsMembers.length > 0) {
          const fsByUid = new Map<string, UserProfile>();
          const fsByPhone = new Map<string, UserProfile>();
          for (const fm of fsMembers) {
            if (fm.firebase_uid) fsByUid.set(fm.firebase_uid, fm);
            if (fm.phone) fsByPhone.set(fm.phone, fm);
          }

          const existingList: UserProfile[] = Array.isArray(ov.members) ? ov.members : [];
          const overlaid = existingList.map((m) => {
            const match = (m.firebase_uid && fsByUid.get(m.firebase_uid)) || (m.phone && fsByPhone.get(m.phone));
            if (!match) return m;
            return {
              ...m,
              firebase_uid: m.firebase_uid || match.firebase_uid,
              wallet_balance: Number(match.wallet_balance ?? m.wallet_balance),
              topup_wallet_balance: Number(match.topup_wallet_balance ?? m.topup_wallet_balance),
              pending_amount: Number(match.pending_amount ?? m.pending_amount),
              received_amount: Number(match.received_amount ?? m.received_amount),
              referral_bonus_total: Number(match.referral_bonus_total ?? m.referral_bonus_total),
              product_bonus_total: Number(match.product_bonus_total ?? m.product_bonus_total),
              status: match.status || m.status,
              suspension_reason: match.suspension_reason ?? m.suspension_reason,
            };
          });

          const seenUids = new Set(overlaid.map((m) => String(m.firebase_uid || '')).filter(Boolean));
          const seenPhones = new Set(overlaid.map((m) => String(m.phone || '')).filter(Boolean));
          const extra = fsMembers.filter(
            (fm) =>
              (!fm.firebase_uid || !seenUids.has(fm.firebase_uid)) &&
              (!fm.phone || !seenPhones.has(fm.phone))
          );
          ov.members = [...overlaid, ...extra];
        }

        if (fsTopups.length > 0) {
          const existingTopups: TopupRequest[] = Array.isArray(ov.topups) ? ov.topups : [];
          const fsByReq = new Map<string, TopupRequest>();
          for (const ft of fsTopups) {
            if (ft.request_number) fsByReq.set(ft.request_number, ft);
          }
          const seenReqs = new Set<string>();
          const mergedTopups: TopupRequest[] = existingTopups.map((t) => {
            const reqNo = String(t.request_number || '');
            seenReqs.add(reqNo);
            const ft = fsByReq.get(reqNo);
            if (!ft) return t;
            const preferFs = ft.status !== 'pending' && t.status === 'pending';
            return {
              ...t,
              firebase_uid: t.firebase_uid || ft.firebase_uid,
              screenshot_url: t.screenshot_url || ft.screenshot_url || null,
              trx_id: t.trx_id || ft.trx_id,
              status: preferFs ? ft.status : t.status,
              verified_by: preferFs ? ft.verified_by : t.verified_by,
              verified_at: preferFs ? ft.verified_at : t.verified_at,
              admin_note: preferFs ? ft.admin_note : t.admin_note,
            };
          });
          for (const ft of fsTopups) {
            if (ft.request_number && !seenReqs.has(ft.request_number)) {
              mergedTopups.push(ft);
            }
          }
          mergedTopups.sort((a, b) => getIsoTimeMs(b.created_at) - getIsoTimeMs(a.created_at));
          ov.topups = mergedTopups;
          if (ov.stats) {
            ov.stats.totalPayments = mergedTopups.length;
            ov.stats.pendingPayments = mergedTopups.filter((x) => x.status === 'pending').length;
            ov.stats.verifiedPayments = mergedTopups.filter((x) => x.status === 'approved').length;
            ov.stats.totalTopupApproved = mergedTopups
              .filter((x) => x.status === 'approved')
              .reduce((acc, x) => acc + Number(x.amount || 0), 0);
          }
        }
      }

      if (ov?.firestoreError) {
        setFirestoreSyncError(String(ov.firestoreError));
      } else if (auth.currentUser && isFirebaseAdminSessionEmail(auth.currentUser.email)) {
        setFirestoreSyncError('');
      }

      setOverview(ov);
      mergeProductGroupNamesFromSettings(ov?.settings?.product_group_names);
      if (!firestoreReconciledRef.current) {
        void reconcileFirestoreOnce(ov, token);
      }
      setSettingsForm((prev) =>
        Object.keys(prev).length === 0 ||
        (tabRef.current !== 'settings_notices' && tabRef.current !== 'referrals')
          ? ov.settings
          : prev
      );
      setBrandLogoUrl(ov.settings?.custom_logo_url || '');
      if (!logoInitializedRef.current && ov.settings) {
        logoInitializedRef.current = true;
        setLogoUrlInput(ov.settings.custom_logo_url || '');
      }
      setTickets((prev) => mergeAdminSupportTickets(prev, tks.tickets || [], true));
      setSelectedTicketId((prev) => prev ?? (tks.tickets?.[0]?.id || null));
      return ov;
    } catch {
      return null;
    }
  }, [reconcileFirestoreOnce, mergeProductGroupNamesFromSettings]);

  const handleLoadMoreMembers = useCallback(async () => {
    const cursor = overview?.nextMemberCursor;
    if (!cursor || loadingMoreMembers) return;
    setLoadingMoreMembers(true);
    try {
      const token = getAdminToken();
      const res = await apiFetch<{
        ok: boolean;
        members: UserProfile[];
        nextMemberCursor: string | null;
        hasMoreMembers: boolean;
      }>(
        `/api/admin/members/page?limit=${MEMBERS_PAGE_SIZE}&cursor=${encodeURIComponent(String(cursor))}`,
        {},
        token || undefined
      );
      if (res?.members?.length) {
        setOverview((prev: any) => {
          if (!prev) return prev;
          const existing: UserProfile[] = Array.isArray(prev.members) ? prev.members : [];
          const seen = new Set(existing.map((m) => m.firebase_uid || m.phone || String(m.id)));
          const appended = res.members.filter((m) => !seen.has(m.firebase_uid || m.phone || String(m.id)));
          return {
            ...prev,
            members: [...existing, ...appended],
            nextMemberCursor: res.nextMemberCursor,
            hasMoreMembers: res.hasMoreMembers,
          };
        });
      } else {
        setOverview((prev: any) => (prev ? { ...prev, hasMoreMembers: false, nextMemberCursor: null } : prev));
      }
    } catch (err: any) {
      notify(err?.message || 'আরও সদস্য লোড করা যায়নি।', 'err');
    } finally {
      setLoadingMoreMembers(false);
    }
  }, [overview?.nextMemberCursor, loadingMoreMembers]);

  // Debounced server-side search + status filter (no full table pull even with 500+ members)
  useEffect(() => {
    if (!authed) return;
    const q = memberSearch.trim();
    if (!q && memberStatusFilter === 'all') {
      setServerSearchedMembers(null);
      setSearchingMembers(false);
      return;
    }
    let cancelled = false;
    setSearchingMembers(true);
    const timer = setTimeout(async () => {
      try {
        const token = getAdminToken();
        const params = new URLSearchParams();
        if (q) params.set('q', q);
        if (memberStatusFilter !== 'all') params.set('status', memberStatusFilter);
        params.set('limit', String(MEMBERS_PAGE_SIZE));
        const res = await apiFetch<{ ok: boolean; members: UserProfile[] }>(
          `/api/admin/members/search?${params.toString()}`,
          {},
          token || undefined
        );
        if (!cancelled) {
          setServerSearchedMembers(Array.isArray(res?.members) ? res.members : []);
        }
      } catch {
        if (!cancelled) setServerSearchedMembers([]);
      } finally {
        if (!cancelled) setSearchingMembers(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [authed, memberSearch, memberStatusFilter]);

  // Infinite scroll: automatically loads next 50 members when sentinel enters viewport
  useEffect(() => {
    if (!authed || memberSearch.trim() || memberStatusFilter !== 'all') return;
    if (!overview?.hasMoreMembers || !overview?.nextMemberCursor) return;
    const el = membersLoadMoreRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !loadingMoreMembers) {
          void handleLoadMoreMembers();
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [
    authed,
    memberSearch,
    memberStatusFilter,
    overview?.hasMoreMembers,
    overview?.nextMemberCursor,
    loadingMoreMembers,
    handleLoadMoreMembers,
  ]);

  async function copyTextSafe(text: string, okMsg: string) {
    if (!navigator.clipboard?.writeText) {
      notify('কপি করা যায়নি। অনুগ্রহ করে ম্যানুয়ালি কপি করুন।', 'err');
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      notify(okMsg);
    } catch {
      notify('কপি করা যায়নি। অনুগ্রহ করে ম্যানুয়ালি কপি করুন।', 'err');
    }
  }

  async function handleExportMembersCsv() {
    const token = getAdminToken();
    const seen = new Set<string>();
    const list: any[] = [];
    const pushMember = (m: any) => {
      if (!m) return;
      const key = String(m.firebase_uid || m.phone || m.member_code || m.id || '');
      if (!key || seen.has(key)) return;
      seen.add(key);
      list.push(m);
    };

    (overview?.members || []).forEach(pushMember);

    let cursor: string | number | null = overview?.nextMemberCursor ?? null;
    let hasMore = Boolean(overview?.hasMoreMembers);
    let partialWarning = false;
    let pageCount = 0;

    if (hasMore && cursor !== null && cursor !== '') {
      notify('সকল সদস্যের তথ্য সংগ্রহ করা হচ্ছে, অনুগ্রহ করে অপেক্ষা করুন...');
      while (hasMore && cursor !== null && cursor !== '' && pageCount < 50) {
        pageCount += 1;
        try {
          const pageRes: any = await apiFetch(
            `/api/admin/members/page?limit=100&cursor=${encodeURIComponent(String(cursor))}`,
            {},
            token || undefined
          );
          const rows = Array.isArray(pageRes?.members) ? pageRes.members : [];
          if (rows.length === 0) break;
          rows.forEach(pushMember);
          cursor = pageRes?.nextMemberCursor ?? null;
          hasMore = Boolean(pageRes?.hasMoreMembers) && cursor !== null && cursor !== '';
        } catch {
          partialWarning = true;
          break;
        }
      }
    }

    if (list.length === 0) {
      notify('এক্সপোর্ট করার মতো কোনো সদস্য পাওয়া যায়নি।', 'err');
      return;
    }
    const headers = [
      'ID',
      'Member Code',
      'Name',
      'Phone',
      'Wallet Balance (BDT)',
      'Topup Balance (BDT)',
      'Pending Amount (BDT)',
      'Received Amount (BDT)',
      'Referral Bonus Total (BDT)',
      'Product Bonus Total (BDT)',
      'Status',
      'Referral Code',
      'Referred By',
      'Registration Date'
    ];
    const rows = list.map((m: any) => [
      m.id,
      `"${m.member_code}"`,
      `"${String(m.name || '').replace(/"/g, '""')}"`,
      `"${String(m.phone || '').replace(/"/g, '""')}"`,
      Number(m.wallet_balance || 0),
      Number(m.topup_wallet_balance || 0),
      Number(m.pending_amount || 0),
      Number(m.received_amount || 0),
      Number(m.referral_bonus_total || 0),
      Number(m.product_bonus_total || 0),
      m.status || 'active',
      `"${m.referral_code || ''}"`,
      `"${m.referred_by_code || (m.referred_by_admin ? 'Admin' : '')}"`,
      `"${String(m.created_at || '')}"`
    ]);
    const csvContent = [headers.join(','), ...rows.map((r: any[]) => r.join(','))].join('\n');
    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fruvella_members_export_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    if (partialWarning) {
      notify(`মোট ${list.length} জন সদস্য ডাউনলোড হয়েছে (নেটওয়ার্ক ত্রুটির কারণে বাকি পাতা লোড হয়নি)।`, 'err');
    } else {
      notify(`মোট ${list.length} জন সদস্যের বিস্তারিত তথ্য CSV ফাইলে সফলভাবে ডাউনলোড হয়েছে!`);
    }
  }

  useEffect(() => {
    if (!authed) return;
    loadData();
    const pollIntervalMs = 30000;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadData();
      }
    }, pollIntervalMs);
    const onFocus = () => {
      if (document.visibilityState === 'visible') {
        void loadData();
      }
    };
    window.addEventListener('focus', onFocus);

    const unsubSettings = subscribeAppSettingsFromFirestore((fsSettings) => {
      mergeProductGroupNamesFromSettings(fsSettings?.product_group_names);
      setOverview((prev: any) => {
        if (!prev) return prev;
        const prevVer = Number(prev.settings?.config_version || 0);
        const nextVer = Number(fsSettings?.config_version || 0);
        if (nextVer < prevVer) return prev;
        const merged = { ...(prev.settings || {}), ...fsSettings };
        if (tabRef.current !== 'settings_notices' && tabRef.current !== 'referrals') {
          setSettingsForm(merged);
        }
        return { ...prev, settings: merged };
      });
    });

    const unsubData: Array<() => void> = [];
    if (fbAdminConnected && auth.currentUser && isFirebaseAdminSessionEmail(auth.currentUser.email)) {
      let liveDebounce: ReturnType<typeof setTimeout> | null = null;
      const seenFirst: Record<string, boolean> = {};
      const scheduleAdminRefresh = () => {
        if (liveDebounce) clearTimeout(liveDebounce);
        liveDebounce = setTimeout(() => {
          void loadData(true);
        }, 350);
      };
      for (const colName of ['members', 'topup_requests', 'withdraw_requests', 'orders']) {
        try {
          unsubData.push(
            onSnapshot(
              query(collection(db, colName), limit(100)),
              () => {
                if (!seenFirst[colName]) {
                  seenFirst[colName] = true;
                  return;
                }
                scheduleAdminRefresh();
              },
              () => {}
            )
          );
        } catch {
          // ignore listener attach error
        }
      }
      try {
        unsubData.push(
          onSnapshot(
            query(
              collection(db, 'support_tickets'),
              where('status', 'in', [...TRANSFERRED_TICKET_STATUSES]),
              limit(80)
            ),
            () => {
              if (!seenFirst['support_tickets']) {
                seenFirst['support_tickets'] = true;
                return;
              }
              scheduleAdminRefresh();
            },
            () => {}
          )
        );
      } catch {
        // ignore support listener attach error
      }
      unsubData.push(() => {
        if (liveDebounce) clearTimeout(liveDebounce);
      });
    }

    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      unsubSettings();
      for (const u of unsubData) {
        try {
          u();
        } catch {
          // ignore unsubscribe error
        }
      }
    };
  }, [authed, fbAdminConnected, loadData]);

  useEffect(() => {
    if (
      !authed ||
      tab !== 'support_agents' ||
      !fbAdminConnected ||
      !selectedTicketId ||
      !auth.currentUser ||
      !isFirebaseAdminSessionEmail(auth.currentUser.email)
    ) {
      return;
    }
    const ticketIdStr = String(selectedTicketId);
    const msgsQuery = query(
      collection(db, 'support_tickets', ticketIdStr, 'messages'),
      orderBy('created_at', 'desc'),
      limit(150)
    );
    const unsubMsgs = onSnapshot(
      msgsQuery,
      (snap) => {
        if (snap.empty) return;
        const incoming: SupportMessage[] = snap.docs.map((d, idx) => {
          const raw = d.data() as Record<string, any>;
          const iso =
            typeof raw.created_at === 'string' && raw.created_at
              ? raw.created_at
              : raw.createdAt && typeof raw.createdAt.toDate === 'function'
              ? raw.createdAt.toDate().toISOString()
              : new Date().toISOString();
          return {
            ...raw,
            id: Number(raw.id || idx + 1),
            doc_id: raw.doc_id || d.id,
            created_at: iso,
          } as unknown as SupportMessage;
        });
        setTickets((prev) =>
          prev.map((tk) =>
            String(tk.id) === ticketIdStr
              ? { ...tk, messages: mergeAdminSupportMessages(tk.messages || [], incoming) }
              : tk
          )
        );
      },
      () => {
        // Ignore transient subcollection listener error; loadData refresh handles recovery
      }
    );
    return () => {
      unsubMsgs();
    };
  }, [authed, tab, fbAdminConnected, selectedTicketId]);

  async function handleAdminAuth(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    setAuthSuccess('');
    setBusy(true);
    try {
      if (showAdminReset) {
        if (resetNewPasscode.length < 6) {
          setAuthError('নতুন অ্যাডমিন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।');
          setBusy(false);
          return;
        }
        if (resetNewPasscode !== confirmResetPasscode) {
          setAuthError('নতুন পাসওয়ার্ড ও নিশ্চিত পাসওয়ার্ড মিলছে না।');
          setBusy(false);
          return;
        }
        const cleanResetPhone = normalizeBdPhoneClient(adminResetPhone);
        if (adminResetMethod === 'secret' && !cleanResetPhone) {
          setAuthError('সঠিক ১১ সংখ্যার নিবন্ধিত অ্যাডমিন মোবাইল নম্বর দিন (01XXXXXXXXX)।');
          setBusy(false);
          return;
        }
        const res = await apiFetch<{ message: string }>(
          '/api/admin/reset-password',
          {
            method: 'POST',
            body: JSON.stringify(
              adminResetMethod === 'dual_admin'
                ? {
                    approverPhone,
                    approverPasscode,
                    targetPhone: targetAdminPhone.trim() || undefined,
                    newPasscode: resetNewPasscode,
                  }
                : {
                    phone: cleanResetPhone,
                    recoverySecretCode,
                    newPasscode: resetNewPasscode,
                  }
            ),
          },
          null
        );
        setAuthSuccess(res.message);
        setShowAdminReset(false);
        setAdminResetPhone('');
        setRecoverySecretCode('');
        setApproverPhone('');
        setApproverPasscode('');
        setTargetAdminPhone('');
        setResetNewPasscode('');
        setConfirmResetPasscode('');
      } else if (needsClaim) {
        const cleanPhone = normalizeBdPhoneClient(adminLoginPhone);
        if (!cleanPhone) {
          setAuthError('সঠিক ১১ সংখ্যার অ্যাডমিন মোবাইল নম্বর দিন (01XXXXXXXXX)।');
          setBusy(false);
          return;
        }
        if (passcode.length < 6) {
          setAuthError('অ্যাডমিন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।');
          setBusy(false);
          return;
        }
        if (passcode !== confirmPasscode) {
          setAuthError('পাসওয়ার্ড ও নিশ্চিত পাসওয়ার্ড মিলছে না।');
          setBusy(false);
          return;
        }
        if (recoverySecretCode.trim().length < 6) {
          setAuthError('পাসওয়ার্ড রিসেটের জন্য কমপক্ষে ৬ অক্ষরের গোপন কোড দিন।');
          setBusy(false);
          return;
        }

        const fsLockCheck = await checkAdminLockInFirestore().catch(() => ({ locked: false }));
        if (fsLockCheck.locked) {
          setNeedsClaim(false);
          setAuthError('অ্যাডমিন নিবন্ধন ইতিমধ্যেই স্থায়ীভাবে লক করা রয়েছে। অনুগ্রহ করে লগইন করুন।');
          setBusy(false);
          return;
        }

        let fbReg: Awaited<ReturnType<typeof registerFirebaseAdmin>> | null = null;
        try {
          fbReg = await registerFirebaseAdmin(cleanPhone, passcode);
        } catch (fbErr: any) {
          const code = String(fbErr?.code || '');
          if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
            setAuthError('এই অ্যাডমিন নম্বরের নিবন্ধন ইতিমধ্যেই রয়েছে। অনুগ্রহ করে লগইন করুন।');
            setNeedsClaim(false);
            setBusy(false);
            return;
          }
          if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
            console.warn('Firebase Email/Password provider not yet enabled in Firebase Console; locking Admin on server.');
            fbReg = null;
          } else {
            throw fbErr;
          }
        }

        try {
          const res = await apiFetch<{ token: string }>(
            '/api/admin/claim-passcode',
            {
              method: 'POST',
              body: JSON.stringify({
                phone: cleanPhone,
                passcode,
                recoverySecretCode: recoverySecretCode.trim(),
                firebaseIdToken: fbReg?.idToken || undefined,
              }),
            },
            null
          );
          if (fbReg) {
            await lockPrimaryAdminInFirestore(fbReg.uid, cleanPhone, fbReg.email);
          }
          setAdminToken(res.token);
          setNeedsClaim(false);
          setHasAdminPhone(true);
          setAuthed(true);
        } catch (claimErr: any) {
          if (fbReg) {
            await rollbackFirebaseAdminRegistration(fbReg.user, fbReg.createdNew);
          }
          if (claimErr?.status === 403) {
            setNeedsClaim(false);
          }
          throw claimErr;
        }
      } else {
        const cleanPhone = normalizeBdPhoneClient(adminLoginPhone);
        if (!cleanPhone) {
          setAuthError('সঠিক ১১ সংখ্যার অ্যাডমিন মোবাইল নম্বর দিন (01XXXXXXXXX)।');
          setBusy(false);
          return;
        }

        let firebaseIdToken: string | undefined;
        let firestoreAdminPrimary: any = undefined;
        let firestorePaymentChannels: any = undefined;
        let firestoreAppSettings: any = undefined;
        let firestoreProducts: any = undefined;
        try {
          const fbSign = await signInFirebaseAdmin(cleanPhone, passcode);
          if (!fbSign?.idToken || !fbSign?.uid) {
            setAuthError('Firebase অ্যাডমিন সাইন-ইন সম্পন্ন হয়নি। অনুগ্রহ করে মোবাইল নম্বর ও পাসওয়ার্ড যাচাই করে আবার চেষ্টা করুন।');
            setBusy(false);
            return;
          }
          firebaseIdToken = fbSign.idToken;
          try {
            await lockPrimaryAdminInFirestore(fbSign.uid, cleanPhone, toAdminAuthEmail(cleanPhone));
          } catch (syncErr: any) {
            console.warn('[Admin Login Firestore Sync]', syncErr);
          }
          const [primaryDoc, channelsDoc, appSettingsDoc, productsDocs] = await Promise.all([
            fetchAdminPrimaryFromFirestore(fbSign.uid).catch(() => null),
            fetchPaymentChannelsFromFirestore().catch(() => null),
            fetchAppSettingsFromFirestore().catch(() => null),
            fetchProductsFromFirestore().catch(() => []),
          ]);
          if (primaryDoc) firestoreAdminPrimary = primaryDoc;
          if (channelsDoc) firestorePaymentChannels = channelsDoc;
          if (appSettingsDoc) firestoreAppSettings = appSettingsDoc;
          if (Array.isArray(productsDocs) && productsDocs.length > 0) {
            firestoreProducts = productsDocs;
          }
        } catch (signInErr: any) {
          setAuthError(normalizeFirebaseAuthErrorMessage(signInErr, 'অ্যাডমিন মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়।'));
          setBusy(false);
          return;
        }

        const res = await apiFetch<{ token: string; adminUser?: any }>(
          '/api/admin/login',
          {
            method: 'POST',
            body: JSON.stringify({
              phone: cleanPhone,
              passcode,
              firebaseIdToken,
              firestoreAdminPrimary,
              firestorePaymentChannels,
              firestoreAppSettings,
              firestoreProducts,
            }),
          },
          null
        );

        setAdminToken(res.token);
        setAuthed(true);
      }
    } catch (err: any) {
      setAuthError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function adminAction(
    url: string,
    method = 'POST',
    body?: any,
    successMsg = 'সম্পন্ন হয়েছে।',
    options?: { firestoreOnly?: boolean; actionKey?: string; feedbackScope?: string; savedKeys?: string[] }
  ) {
    if (adminActionLockRef.current) {
      notify('অপেক্ষা করুন, আগের কাজটি সম্পন্ন হচ্ছে...', 'err');
      return null;
    }
    adminActionLockRef.current = true;
    const token = getAdminToken();
    setBusy(true);
    setBusyActionKey(options?.actionKey || url);
    if (options?.feedbackScope) {
      setAdminFeedback(null);
    }
    const isSettingsMutationUrl =
      url === '/api/admin/settings' ||
      url === '/api/admin/payment-channels' ||
      url === '/api/admin/security-settings' ||
      url === '/api/admin/logo' ||
      url.startsWith('/api/admin/config-versions/');
    const prevSettingsFormSnapshot = isSettingsMutationUrl ? { ...settingsForm } : null;
    const prevOverviewSettingsSnapshot =
      isSettingsMutationUrl && overview?.settings ? { ...overview.settings } : null;
    try {
      let res: any;
      let ranViaFirebaseFallback = false;
      const shouldWriteSettingsFirestoreFirst =
        (url === '/api/admin/settings' || url === '/api/admin/logo') &&
        Boolean(auth.currentUser && isFirebaseAdminSessionEmail(auth.currentUser.email));

      if (shouldWriteSettingsFirestoreFirst) {
        res = await withAdminTimeout(
          handleFirebaseApiRequest(url, {
            method,
            body: body ? JSON.stringify(body) : undefined,
          })
        );
        ranViaFirebaseFallback = true;
        // Mirror confirmed Firestore settings to Express SQLite best-effort (never fail if Express is offline)
        if (!isFirebaseDirectMode() && res?.ok) {
          void apiFetch<any>(
            url,
            { method, body: JSON.stringify(body || {}) },
            token || undefined
          ).catch(() => {});
        }
      } else if (options?.firestoreOnly && auth.currentUser && isFirebaseAdminSessionEmail(auth.currentUser.email)) {
        res = await withAdminTimeout(
          handleFirebaseApiRequest(url, {
            method,
            body: body ? JSON.stringify(body) : undefined,
          })
        );
        ranViaFirebaseFallback = true;
      } else {
        try {
          res = await withAdminTimeout(
            apiFetch<any>(
              url,
              { method, body: body ? JSON.stringify(body) : undefined },
              token || undefined
            )
          );
        } catch (primaryErr: any) {
          if (
            !isFirebaseDirectMode() &&
            primaryErr?.status === 404 &&
            (url.startsWith('/api/admin/members/') ||
              url.startsWith('/api/admin/deleted-members') ||
              url.startsWith('/api/admin/topups/') ||
              url.startsWith('/api/admin/withdrawals/') ||
              url.startsWith('/api/admin/products') ||
              url.startsWith('/api/admin/orders/')) &&
            auth.currentUser &&
            isFirebaseAdminSessionEmail(auth.currentUser.email)
          ) {
            res = await withAdminTimeout(
              handleFirebaseApiRequest(url, {
                method,
                body: body ? JSON.stringify(body) : undefined,
              })
            );
            ranViaFirebaseFallback = true;
          } else {
            throw primaryErr;
          }
        }
      }

      const syncErrors: string[] = [];

      if (isSettingsMutationUrl && res?.settings) {
        const applySavedSettings = (nextSettings: Record<string, string>) => {
          setOverview((prev: any) => (prev ? { ...prev, settings: nextSettings } : prev));
          if (options?.savedKeys && options.savedKeys.length > 0) {
            setSettingsForm((prev) => {
              const next = { ...prev };
              for (const k of options.savedKeys!) {
                if (nextSettings[k] !== undefined) {
                  next[k] = nextSettings[k];
                }
              }
              return next;
            });
          } else {
            setSettingsForm(nextSettings);
          }
        };

        if (shouldWriteSettingsFirestoreFirst) {
          // Already validated and saved in Firestore successfully
          const hasPaymentKey = Object.keys(body || {}).some(
            (k) => k.startsWith('bkash_') || k.startsWith('nagad_')
          );
          if (hasPaymentKey) {
            const paySync = await syncPaymentChannelsToFirestore(res.settings);
            if (!paySync.ok && paySync.error) syncErrors.push(paySync.error);
          }
          applySavedSettings(res.settings);
        } else {
          const [appSyncRes, paySyncRes, maintSyncRes, prodSyncRes] = await Promise.all([
            syncAppSettingsToFirestore(res.settings),
            url === '/api/admin/payment-channels' ||
            url === '/api/admin/settings' ||
            url.startsWith('/api/admin/config-versions/')
              ? syncPaymentChannelsToFirestore(res.settings)
              : Promise.resolve<FirestoreSyncResult>({ ok: true }),
            url === '/api/admin/settings' || url.startsWith('/api/admin/config-versions/')
              ? syncMaintenanceModeToFirestore(
                  res.settings.maintenance_mode === 'true',
                  res.settings.maintenance_message || '',
                  true
                ).catch(() => false)
              : Promise.resolve(true),
            url.startsWith('/api/admin/config-versions/') && Array.isArray(res?.products) && res.products.length > 0
              ? syncAllProductsToFirestore(res.products, true)
              : Promise.resolve<FirestoreSyncResult>({ ok: true }),
          ]);
          if (!appSyncRes.ok && appSyncRes.error) syncErrors.push(appSyncRes.error);
          if (!paySyncRes.ok && paySyncRes.error) syncErrors.push(paySyncRes.error);
          if (maintSyncRes === false) {
            syncErrors.push('মেইনটেন্যান্স মোড Firebase-এ সিঙ্ক হয়নি।');
          }
          if (!prodSyncRes.ok && prodSyncRes.error) syncErrors.push(prodSyncRes.error);
          if (syncErrors.length === 0) {
            applySavedSettings(res.settings);
          } else {
            if (prevSettingsFormSnapshot) setSettingsForm(prevSettingsFormSnapshot);
            if (prevOverviewSettingsSnapshot) {
              setOverview((prev: any) => (prev ? { ...prev, settings: prevOverviewSettingsSnapshot } : prev));
            }
          }
        }
      }

      if (url.includes('/otps/') && url.endsWith('/revoke') && res?.phone) {
        await apiFetch(
          '/api/admin/forgot-otp/revoke',
          {
            method: 'POST',
            body: JSON.stringify({ phone: res.phone }),
          },
          token || undefined
        ).catch(() => {});
      }

      if (url.startsWith('/api/admin/products')) {
        if (Array.isArray(res?.products) && res.products.length > 0) {
          const pr = await syncAllProductsToFirestore(res.products, true);
          if (!pr.ok && pr.error) syncErrors.push(pr.error);
        } else if (res?.product) {
          const pr = await syncProductToFirestore(res.product);
          if (!pr.ok && pr.error) syncErrors.push(pr.error);
        }
        if (res?.deleted && res?.productSlug) {
          await deleteProductFromFirestore(res.productSlug).catch(() => {});
        }
      }

      // Targeted, non-wiping Firestore syncs when Express processed a non-Firestore-authoritative mutation
      if (!isFirebaseDirectMode() && !ranViaFirebaseFallback && !isFirestoreAuthoritativePath(url)) {
        if (url.startsWith('/api/admin/topups/') && url.endsWith('/verify') && res?.topup && res?.member) {
          const topupSync = await syncTopupVerificationToFirestoreByAdmin({
            member: res.member,
            topup: res.topup,
            transaction: res.transaction,
            notification: res.notification,
          });
          if (!topupSync.ok && topupSync.error) syncErrors.push(topupSync.error);
        } else if (url.startsWith('/api/admin/withdrawals/') && url.endsWith('/verify') && res?.withdrawal && res?.member) {
          const wdSync = await syncWithdrawVerificationToFirestoreByAdmin({
            firebaseUid: res.member.firebase_uid,
            withdrawal: res.withdrawal,
            notification: res.notification,
          });
          if (!wdSync.ok && wdSync.error) syncErrors.push(wdSync.error);
        } else if (url.startsWith('/api/admin/members/') && url.endsWith('/credit') && res?.member) {
          const crSync = await creditMemberInFirestoreByAdmin({
            firebaseUid: res.member.firebase_uid,
            walletType: body?.walletType === 'topup_wallet_balance' ? 'topup_wallet_balance' : 'wallet_balance',
            amount: Number(body?.amount || 0),
            transaction: res.transaction,
            notification: res.notification,
          });
          if (!crSync.ok && crSync.error) syncErrors.push(crSync.error);
        } else if (url.startsWith('/api/admin/members/') && url.endsWith('/debit') && res?.member) {
          const dbSync = await creditMemberInFirestoreByAdmin({
            firebaseUid: res.member.firebase_uid,
            walletType: body?.walletType === 'topup_wallet_balance' ? 'topup_wallet_balance' : 'wallet_balance',
            amount: -Math.abs(Number(body?.amount || 0)),
            transaction: res.transaction,
            notification: res.notification,
          });
          if (!dbSync.ok && dbSync.error) syncErrors.push(dbSync.error);
        } else if (
          url.startsWith('/api/admin/members/') &&
          (url.endsWith('/status') || url.endsWith('/unlock-login')) &&
          res?.member
        ) {
          const stSync = await updateMemberStatusInFirestoreByAdmin({
            firebaseUid: res.member.firebase_uid,
            status: res.member.status === 'suspended' ? 'suspended' : 'active',
            reason: res.member.suspension_reason,
          });
          if (!stSync.ok && stSync.error) syncErrors.push(stSync.error);
        } else if (url.startsWith('/api/admin/members/') && method === 'PATCH' && res?.member) {
          const pfSync = await updateMemberFieldsInFirestoreByAdmin({
            firebaseUid: res.member.firebase_uid,
            name: body?.name,
            phone: body?.phone,
            wallet_balance: body?.wallet_balance !== undefined ? Number(body.wallet_balance) : undefined,
            topup_wallet_balance:
              body?.topup_wallet_balance !== undefined ? Number(body.topup_wallet_balance) : undefined,
          });
          if (!pfSync.ok && pfSync.error) syncErrors.push(pfSync.error);
        } else if (url.startsWith('/api/admin/orders/') && res?.order) {
          const ordSync = await syncOrderMutationToFirestoreByAdmin({
            firebaseUid: res.member?.firebase_uid,
            orderNumber: res.order.order_number,
            orderFields: res.order,
            memberBalances:
              url.includes('/cancel-refund') && res.member
                ? {
                    wallet_balance: res.member.wallet_balance,
                    pending_amount: res.member.pending_amount,
                    product_bonus_total: res.member.product_bonus_total,
                  }
                : null,
          });
          if (!ordSync.ok && ordSync.error) syncErrors.push(ordSync.error);
        }
      }

      if (syncErrors.length > 0) {
        const msg = syncErrors[0];
        console.error('[FRUVELLA Admin Sync Error]', url, msg);
        recordAdminDiagnosticError(url, msg);
        void refreshAdminRegStatus();
        setFirestoreSyncError(msg);
        const errMsg = `ব্যর্থ হয়েছে, আবার চেষ্টা করুন: ${msg}`;
        notify(errMsg, 'err');
        if (options?.feedbackScope) {
          setAdminFeedback({ scope: options.feedbackScope, type: 'err', text: errMsg });
        }
        return null;
      }

      setFirestoreSyncError('');
      const targetDocPath = url === '/api/admin/settings' ? 'public_config/app_settings' : url;
      recordAdminDiagnosticSuccess(targetDocPath);
      void refreshAdminRegStatus();
      const okMsg = successMsg.startsWith('সফল') ? successMsg : `সফল হয়েছে — ${successMsg}`;
      notify(okMsg, 'ok');
      if (options?.feedbackScope) {
        setAdminFeedback({ scope: options.feedbackScope, type: 'ok', text: okMsg });
      }

      if (url.startsWith('/api/support-desk/tickets/') && res?.ok) {
        if (res.ticket || Array.isArray(res.messages)) {
          setTickets((prev) => {
            const targetId = String(res.ticket?.id ?? url.split('/')[4] ?? '');
            if (!targetId) return prev;
            const prevTicket = prev.find((t) => String(t.id) === targetId);
            if (!prevTicket && !res.ticket) return prev;
            const updatedTicket: SupportTicket = {
              ...(prevTicket || {}),
              ...(res.ticket || {}),
              id: (res.ticket?.id ?? prevTicket?.id ?? targetId) as any,
              messages: mergeAdminSupportMessages(
                prevTicket?.messages || [],
                Array.isArray(res.messages) ? res.messages : []
              ),
            } as SupportTicket;
            return mergeAdminSupportTickets(prev, [updatedTicket], false);
          });
        }
      }

      await loadData(true);
      return res;
    } catch (err: any) {
      console.error('[FRUVELLA Admin Action Error]', url, err);
      const msg = String(err?.message || '').trim();
      const targetDocPath = url === '/api/admin/settings' ? 'public_config/app_settings' : url;
      recordAdminDiagnosticError(targetDocPath, err);
      void refreshAdminRegStatus();
      const errMsg = msg ? `ব্যর্থ হয়েছে, আবার চেষ্টা করুন: ${msg}` : 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন।';
      notify(errMsg, 'err');
      if (options?.feedbackScope) {
        setAdminFeedback({ scope: options.feedbackScope, type: 'err', text: errMsg });
      }
      return null;
    } finally {
      adminActionLockRef.current = false;
      setBusy(false);
      setBusyActionKey(null);
    }
  }

  async function openMemberDetails(userIdOrUid: number | string) {
    const token = getAdminToken();
    const encodedId = encodeURIComponent(String(userIdOrUid));
    setDeleteMemberPhoneInput('');
    setConfirmDeleteMemberStep(false);
    setAdminFeedback(null);
    setBusy(true);
    try {
      let res: any;
      try {
        res = await withAdminTimeout(
          apiFetch<any>(`/api/admin/members/${encodedId}/details`, {}, token || undefined)
        );
      } catch (primaryErr: any) {
        if (
          !isFirebaseDirectMode() &&
          primaryErr?.status === 404 &&
          auth.currentUser &&
          isFirebaseAdminSessionEmail(auth.currentUser.email)
        ) {
          res = await withAdminTimeout(
            handleFirebaseApiRequest(`/api/admin/members/${encodedId}/details`)
          );
        } else {
          throw primaryErr;
        }
      }
      setMemberDetails(res);
      setCreditForm({ walletType: 'wallet_balance', amount: '', note: '' });
      const firstPa = Array.isArray(res?.paymentAccounts) && res.paymentAccounts[0] ? res.paymentAccounts[0] : null;
      setAdminPayForm({
        method: firstPa?.method === 'nagad' ? 'nagad' : 'bkash',
        accountHolder: String(firstPa?.account_holder || ''),
        accountNumber: String(firstPa?.account_number || ''),
      });
    } catch (err: any) {
      console.error('[FRUVELLA Open Member Details Error]', userIdOrUid, err);
      const rawMsg = String(err?.message || '').trim();
      notify(rawMsg ? `ব্যর্থ হয়েছে, আবার চেষ্টা করুন: ${rawMsg}` : 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন।', 'err');
    } finally {
      setBusy(false);
    }
  }

  function parseMerchantEntries(channel: 'bkash' | 'nagad'): MerchantEntry[] {
    const src = overview?.settings || settingsForm;
    const cfgRaw = src?.[`${channel}_merchants_config`];
    if (cfgRaw !== undefined) {
      try {
        const parsed = JSON.parse(cfgRaw);
        if (Array.isArray(parsed)) {
          return parsed.map((e: any, idx: number) => ({
            id: String(e?.id || `${channel}-${idx + 1}`),
            number: String(e?.number || ''),
            label: String(e?.label || ''),
            account_type:
              e?.account_type === 'agent' || e?.account_type === 'payment'
                ? e.account_type
                : 'personal',
            enabled: e?.enabled !== false,
            isPrimary: Boolean(e?.isPrimary),
          }));
        }
      } catch {
        // fallback below
      }
    }
    const listRaw = src?.[`${channel}_merchants_list`];
    if (listRaw) {
      try {
        const arr = JSON.parse(listRaw);
        if (Array.isArray(arr)) {
          return arr.map((n: any, idx: number) => ({
            id: `${channel}-${idx + 1}`,
            number: String(n),
            label: '',
            account_type: 'personal' as MerchantAccountType,
            enabled: true,
            isPrimary: idx === 0,
          }));
        }
      } catch {
        // ignore
      }
    }
    const single = src?.[`${channel}_merchant`];
    return single
      ? [{ id: `${channel}-1`, number: String(single), label: 'মূল নম্বর', account_type: 'personal', enabled: true, isPrimary: true }]
      : [];
  }

  async function handleGenerateMemberResetOtp(memberId: string | number) {
    const token = getAdminToken();
    const actionKey = `otp-${memberId}`;
    const strictExpiry = otpPurpose === 'admin_password_reset' ? 3 : 2;
    setBusy(true);
    setBusyActionKey(actionKey);
    try {
      const res = await apiFetch<any>(
        `/api/admin/members/${encodeURIComponent(String(memberId))}/reset-otp`,
        {
          method: 'POST',
          body: JSON.stringify({
            expiryMinutes: strictExpiry,
            purpose: otpPurpose,
          }),
        },
        token || undefined
      );
      let forgotSyncWarning = '';
      if ((res?.purpose || otpPurpose) === 'admin_password_reset' && res?.otpCode && res?.memberPhone) {
        try {
          await apiFetch(
            '/api/admin/forgot-otp/sync',
            {
              method: 'POST',
              body: JSON.stringify({
                uid: res.uid || undefined,
                phone: res.memberPhone,
                memberName: res.memberName,
                memberCode: res.memberCode,
                otpCode: res.otpCode,
                expiresAt: res.expiresAt,
                purpose: res.purpose || otpPurpose,
              }),
            },
            token || undefined
          );
        } catch (syncErr: any) {
          forgotSyncWarning =
            syncErr?.message ||
            'মূল পাসওয়ার্ড রিসেট সার্ভারে OTP সিঙ্ক করা যায়নি।';
        }
      }
      setGeneratedOtpOnce({
        otpId: res.otpId,
        otpCode: res.otpCode,
        purpose: res.purpose,
        expiresAt: res.expiresAt,
        memberName: res.memberName,
        memberPhone: res.memberPhone,
        memberCode: res.memberCode,
      });
      if (forgotSyncWarning) {
        notify(`OTP তৈরি হয়েছে, তবে সতর্কতা: ${forgotSyncWarning}`, 'err');
      } else {
        notify(res.message, 'ok');
      }
      await loadData();
    } catch (err: any) {
      notify(err.message || 'ব্যর্থ হয়েছে, আবার চেষ্টা করুন।', 'err');
    } finally {
      setBusy(false);
      setBusyActionKey(null);
    }
  }

  async function handleSelectAdminChatMedia(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const isImage = /^image\/(jpeg|jpg|png|webp|gif)$/i.test(file.type);
    const isVideo = /^video\/(mp4|webm|quicktime)$/i.test(file.type);
    if (!isImage && !isVideo) {
      notify('সমর্থিত ফরম্যাট: JPG, PNG, WEBP, GIF ছবি অথবা MP4, WEBM, MOV ভিডিও।', 'err');
      return;
    }
    const maxBytes = isImage ? 5 * 1024 * 1024 : 20 * 1024 * 1024;
    if (file.size > maxBytes) {
      notify(
        isImage
          ? 'ছবির আকার সর্বোচ্চ ৫ মেগাবাইট হতে পারবে।'
          : 'ভিডিওর আকার সর্বোচ্চ ২০ মেগাবাইট হতে পারবে।',
        'err'
      );
      return;
    }
    setAdminUploadingMedia(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
          typeof reader.result === 'string'
            ? resolve(reader.result)
            : reject(new Error('ফাইল পড়া যায়নি।'));
        reader.onerror = () => reject(new Error('ফাইল পড়া যায়নি।'));
        reader.readAsDataURL(file);
      });
      const res = await apiFetch<{
        mediaUrl: string;
        mediaType: 'image' | 'video';
        mediaName: string;
      }>(
        '/api/support/media',
        {
          method: 'POST',
          body: JSON.stringify({
            dataUrl,
            fileName: file.name,
            mimeType: file.type,
            ticketId: selectedTicket?.id ? String(selectedTicket.id) : undefined,
          }),
        },
        getAdminToken() || undefined
      );
      setAdminChatMedia({
        mediaUrl: res.mediaUrl,
        mediaType: res.mediaType,
        mediaName: res.mediaName,
      });
    } catch (err: any) {
      notify(err?.message || 'ফাইল আপলোড করা যায়নি।', 'err');
    } finally {
      setAdminUploadingMedia(false);
    }
  }

  async function markSupportTicketRead(ticketId: number) {
    try {
      await apiFetch(
        `/api/support-desk/tickets/${ticketId}/read`,
        { method: 'POST' },
        getAdminToken() || undefined
      );
    } catch {
      // ignore transient
    }
  }

  async function handleDownloadBackup(id: number, name: string) {
    const token = getAdminToken();
    setBusy(true);
    setBusyActionKey(`backup-dl-${id}`);
    try {
      const res = await withAdminTimeout(
        apiFetch<{ backup: { snapshot_json: string } }>(
          `/api/admin/backups/${id}/download`,
          {},
          token || undefined
        )
      );
      const blob = new Blob([res.backup.snapshot_json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${name.replace(/\s+/g, '_')}.json`;
      a.click();
      URL.revokeObjectURL(url);
      notify(`সফল হয়েছে — ${name} ব্যাকআপ ফাইল ডাউনলোড শুরু হয়েছে।`, 'ok');
    } catch (err: any) {
      notify(
        err?.message
          ? `ব্যর্থ হয়েছে, আবার চেষ্টা করুন: ${err.message}`
          : 'ব্যর্থ হয়েছে, ব্যাকআপ ডাউনলোড করা যায়নি।',
        'err'
      );
    } finally {
      setBusy(false);
      setBusyActionKey(null);
    }
  }

  if (checkingSession) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <div className="w-8 h-8 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="min-h-screen bg-slate-950 text-white flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-3xl p-6 sm:p-8 space-y-5">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={onBackToCustomer}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-300 hover:text-white"
            >
              <ArrowLeft className="w-4 h-4" />
              গ্রাহক অ্যাপে ফিরুন
            </button>
          </div>

          <div className="text-center space-y-2">
            <div className="inline-flex justify-center">
              <FruvellaLogo size="md" light />
            </div>
            <h1 className="text-xl font-bold pt-1">
              {showAdminReset
                ? 'গোপন কোড দিয়ে অ্যাডমিন পাসওয়ার্ড রিসেট'
                : needsClaim
                ? 'এককালীন অ্যাডমিন নিবন্ধন (আজীবনের জন্য)'
                : 'অ্যাডমিন নিয়ন্ত্রণ প্যানেল'}
            </h1>
            <p className="text-xs text-slate-400 leading-relaxed">
              {showAdminReset
                ? 'নিবন্ধনের সময় নির্ধারিত গোপন রিকভারি কোড দিয়ে নতুন অ্যাডমিন পাসওয়ার্ড সেট করুন।'
                : needsClaim
                ? 'অ্যাডমিন নিবন্ধন জীবনে মাত্র একবার করা যায়। নিবন্ধন সম্পন্ন হলে পুনরায় নিবন্ধন আজীবনের জন্য লক হয়ে যাবে।'
                : 'FRUVELLA কেন্দ্রীয় সার্ভার ও ব্যবস্থাপনায় প্রবেশ করতে আপনার অ্যাডমিন পাসওয়ার্ড দিন।'}
            </p>
          </div>

          {authError && (
            <div className="p-3 rounded-xl bg-red-950/70 border border-red-800 text-xs text-red-200">
              {authError}
            </div>
          )}
          {authSuccess && (
            <div className="p-3 rounded-xl bg-emerald-950/70 border border-emerald-700 text-xs text-emerald-200">
              {authSuccess}
            </div>
          )}

          <form onSubmit={handleAdminAuth} className="space-y-4">
            {showAdminReset ? (
              <>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setAdminResetMethod('secret')}
                    className={`py-2 rounded-xl font-bold border ${
                      adminResetMethod === 'secret'
                        ? 'bg-emerald-600 text-white border-emerald-500'
                        : 'bg-slate-950 text-slate-300 border-slate-700'
                    }`}
                  >
                    গোপন রিকভারি কোড
                  </button>
                  <button
                    type="button"
                    onClick={() => setAdminResetMethod('dual_admin')}
                    className={`py-2 rounded-xl font-bold border ${
                      adminResetMethod === 'dual_admin'
                        ? 'bg-emerald-600 text-white border-emerald-500'
                        : 'bg-slate-950 text-slate-300 border-slate-700'
                    }`}
                  >
                    দ্বিতীয় অ্যাডমিন অনুমোদন
                  </button>
                </div>
                {adminResetMethod === 'secret' ? (
                  <>
                    <input
                      type="tel"
                      required
                      value={adminResetPhone}
                      onChange={(e) => setAdminResetPhone(e.target.value)}
                      placeholder="নিবন্ধিত অ্যাডমিন মোবাইল নম্বর (01XXXXXXXXX)"
                      className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white font-mono-num focus:outline-none focus:border-emerald-500"
                    />
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={recoverySecretCode}
                      onChange={(e) => setRecoverySecretCode(e.target.value)}
                      placeholder="আপনার নির্ধারিত গোপন রিকভারি কোড"
                      className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                    />
                  </>
                ) : (
                  <>
                    <input
                      type="text"
                      required
                      value={approverPhone}
                      onChange={(e) => setApproverPhone(e.target.value)}
                      placeholder="অনুমোদনকারী অ্যাডমিনের মোবাইল বা ADMIN-ROOT"
                      className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                    />
                    <input
                      type="password"
                      required
                      value={approverPasscode}
                      onChange={(e) => setApproverPasscode(e.target.value)}
                      placeholder="অনুমোদনকারী অ্যাডমিনের বর্তমান পাসওয়ার্ড"
                      className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                    />
                    <input
                      type="text"
                      value={targetAdminPhone}
                      onChange={(e) => setTargetAdminPhone(e.target.value)}
                      placeholder="যে অ্যাডমিনের পাসওয়ার্ড রিসেট হবে (খালি থাকলে মূল অ্যাডমিন)"
                      className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                    />
                  </>
                )}
                <input
                  type="password"
                  required
                  minLength={6}
                  value={resetNewPasscode}
                  onChange={(e) => setResetNewPasscode(e.target.value)}
                  placeholder="নতুন অ্যাডমিন পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)"
                  className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmResetPasscode}
                  onChange={(e) => setConfirmResetPasscode(e.target.value)}
                  placeholder="নতুন অ্যাডমিন পাসওয়ার্ড নিশ্চিত করুন"
                  className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                />
              </>
            ) : (
              <>
                <input
                  type="tel"
                  required={needsClaim || hasAdminPhone}
                  value={adminLoginPhone}
                  onChange={(e) => setAdminLoginPhone(e.target.value)}
                  placeholder={
                    needsClaim
                      ? 'অ্যাডমিন মোবাইল নম্বর নির্ধারণ করুন (01XXXXXXXXX)'
                      : hasAdminPhone
                      ? 'অ্যাডমিন মোবাইল নম্বর (01XXXXXXXXX)'
                      : 'অ্যাডমিন মোবাইল নম্বর (01XXXXXXXXX)'
                  }
                  className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white font-mono-num focus:outline-none focus:border-emerald-500"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="অ্যাডমিন পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)"
                  className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                />
                {needsClaim && (
                  <>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={confirmPasscode}
                      onChange={(e) => setConfirmPasscode(e.target.value)}
                      placeholder="অ্যাডমিন পাসওয়ার্ড নিশ্চিত করুন"
                      className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-slate-700 text-sm text-white focus:outline-none focus:border-emerald-500"
                    />
                    <div className="space-y-1">
                      <label className="block text-[11px] font-bold text-amber-300">
                        গোপন রিকভারি কোড (পাসওয়ার্ড ভুলে গেলে রিসেট করার কোড):
                      </label>
                      <input
                        type="password"
                        required
                        minLength={6}
                        value={recoverySecretCode}
                        onChange={(e) => setRecoverySecretCode(e.target.value)}
                        placeholder="গোপন কোড নির্ধারণ করুন (কমপক্ষে ৬ অক্ষর)"
                        className="w-full px-4 py-3 rounded-xl bg-slate-950 border border-amber-500/50 text-sm text-white focus:outline-none focus:border-amber-400"
                      />
                    </div>
                  </>
                )}
              </>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-sm min-h-[44px]"
            >
              {busy
                ? 'যাচাই হচ্ছে...'
                : showAdminReset
                ? 'অ্যাডমিন পাসওয়ার্ড রিসেট করুন'
                : needsClaim
                ? 'অ্যাডমিন নিবন্ধন সম্পন্ন ও আজীবন লক করুন'
                : 'অ্যাডমিন লগইন'}
            </button>

            {!needsClaim && (
              <div className="text-center pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setAuthError('');
                    setAuthSuccess('');
                    setShowAdminReset((v) => !v);
                  }}
                  className="text-xs font-semibold text-amber-300 hover:underline"
                >
                  {showAdminReset
                    ? 'অ্যাডমিন লগইনে ফিরুন'
                    : 'অ্যাডমিন পাসওয়ার্ড ভুলে গেছেন? গোপন কোড দিয়ে রিসেট করুন'}
                </button>
              </div>
            )}
          </form>
        </div>
      </div>
    );
  }

  const navItems: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: 'ড্যাশবোর্ড', icon: <LayoutDashboard className="w-4 h-4" /> },
    { id: 'members', label: 'সদস্য ও নিরাপত্তা', icon: <Users className="w-4 h-4" /> },
    { id: 'referrals', label: 'রেফারেল নিয়ন্ত্রণ', icon: <Gift className="w-4 h-4" /> },
    { id: 'migration', label: 'পুরোনো তথ্য স্থানান্তর', icon: <UserCheck className="w-4 h-4" /> },
    { id: 'products', label: 'পণ্য ব্যবস্থাপনা', icon: <ShoppingBag className="w-4 h-4" /> },
    { id: 'orders', label: 'অর্ডার (২৪+২৪ ঘণ্টা)', icon: <ClipboardList className="w-4 h-4" /> },
    { id: 'payments_otp', label: 'পেমেন্ট যাচাই ও OTP', icon: <CreditCard className="w-4 h-4" /> },
    { id: 'support_agents', label: 'লাইভ সাপোর্ট ও এজেন্ট', icon: <Headphones className="w-4 h-4" /> },
    { id: 'settings_notices', label: 'বোনাস, সেটিংস ও বিজ্ঞপ্তি', icon: <Settings className="w-4 h-4" /> },
    { id: 'audit_backups', label: 'অডিট ও ব্যাকআপ', icon: <DatabaseBackup className="w-4 h-4" /> },
  ];

  const stats = overview?.stats || {};
  const members: UserProfile[] = overview?.members || [];
  const agents: UserProfile[] = overview?.agents || [];
  const subAdmins: any[] = overview?.subAdmins || [];
  const products: Product[] = [...(overview?.products || [])].sort(
    (a: Product, b: Product) =>
      Number(a.price) - Number(b.price) ||
      Number(a.sort_order ?? 9999) - Number(b.sort_order ?? 9999) ||
      Number(a.id ?? 0) - Number(b.id ?? 0)
  );
  const orders: OrderRecord[] = overview?.orders || [];
  const topups: TopupRequest[] = overview?.topups || [];
  const withdrawals: WithdrawRequest[] = overview?.withdrawals || [];
  const otps: any[] = overview?.otps || [];
  const paymentChangeRequests: PaymentChangeRequest[] = overview?.paymentChangeRequests || [];
  const auditLogs: any[] = overview?.auditLogs || [];
  const legacyMigrations: any[] = overview?.legacyMigrations || [];
  const backups: any[] = overview?.backups || [];
  const adminReferralCodes: AdminReferralCode[] = overview?.adminReferralCodes || [];
  const referralHistory: ReferralHistoryItem[] = overview?.referralHistory || [];
  const selectedTicket = tickets.find((t) => t.id === selectedTicketId) || null;
  const isServerFiltering = Boolean(memberSearch.trim() || memberStatusFilter !== 'all');
  const filteredMembers = isServerFiltering
    ? (serverSearchedMembers ?? [])
    : members;
  const totalMemberPages = Math.max(1, Math.ceil(filteredMembers.length / MEMBERS_PAGE_SIZE));
  const safeMemberPage = Math.min(memberPage, totalMemberPages);
  const paginatedMembers = isServerFiltering ? filteredMembers : filteredMembers;
  const totalKnownMembers = Number(overview?.totalMembersCount || stats.totalMembers || members.length);

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside className="w-full max-w-full shrink-0 lg:w-64 bg-slate-900 text-white lg:fixed lg:inset-y-0 flex flex-col z-30">
        <div className="p-5 border-b border-slate-800 flex items-center justify-between">
          <FruvellaLogo size="sm" light />
          <Shield className="w-5 h-5 text-amber-300" />
        </div>
        <nav className="flex-1 p-3 flex lg:flex-col gap-1 overflow-x-auto lg:overflow-y-auto">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 transition-colors ${
                tab === item.id
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="p-3 border-t border-slate-800 flex lg:flex-col gap-2">
          <button
            type="button"
            onClick={() => {
              if (onBackToCustomer) {
                onBackToCustomer();
              } else {
                window.location.assign('/');
              }
            }}
            className="flex-1 py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200"
          >
            {standalone ? 'সদস্য ওয়েবসাইট (/)' : 'গ্রাহক অ্যাপ দেখুন'}
          </button>
          <button
            type="button"
            onClick={() => {
              const curAdminTok = getAdminToken();
              signOutFirebaseAdmin().catch(() => {});
              apiFetch('/api/admin/logout', { method: 'POST' }, curAdminTok || undefined).catch(() => {});
              setAdminToken(null);
              setAuthed(false);
            }}
            className="py-2 px-3 rounded-xl bg-red-950/60 hover:bg-red-900 text-xs font-semibold text-red-200 inline-flex items-center justify-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            লগআউট
          </button>
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="flex-1 min-w-0 w-full lg:pl-64 flex flex-col overflow-x-hidden">
        <header className="bg-white border-b border-slate-200 px-3 sm:px-6 min-h-14 py-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs sm:text-sm font-bold text-slate-800 truncate min-w-0">
            FRUVELLA অ্যাডমিন নিয়ন্ত্রণ · {navItems.find((n) => n.id === tab)?.label}
          </p>
          <div className="flex items-center gap-2 shrink-0 max-w-full">
            {standalone && (
              <span className="hidden sm:inline-block px-2 py-0.5 rounded-md bg-slate-900 text-amber-300 text-[10px] font-bold">
                Standalone Admin
              </span>
            )}
            <span
              className={`text-[11px] sm:text-xs font-semibold ${
                fbAdminConnected ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {fbAdminConnected
                ? `Firebase সিঙ্ক সক্রিয় (Config v${overview?.settings?.config_version?.slice(-5) || '1'})`
                : `স্থানীয় সিঙ্ক (Config v${overview?.settings?.config_version?.slice(-5) || '1'})`}
            </span>
          </div>
        </header>

        {authed && fbAdminConnected && (
          <div
            className={`mx-3 sm:mx-6 mt-3 sm:mt-4 p-3 sm:p-3.5 rounded-xl border text-xs space-y-2 ${
              adminRegStatus?.isRegisteredForNewRules
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : adminRegStatus
                ? 'bg-red-50 border-red-300 text-red-950'
                : 'bg-slate-50 border-slate-200 text-slate-800'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {adminRegStatus?.isRegisteredForNewRules ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-red-700 shrink-0" />
                )}
                <span className="font-bold">
                  Rules অ্যাডমিন স্থিতি:{' '}
                  {adminRegChecking && !adminRegStatus
                    ? 'যাচাই চলছে…'
                    : adminRegStatus?.isRegisteredForNewRules
                    ? 'অনুমোদিত ও নিবন্ধিত (সক্রিয়)'
                    : adminRegStatus
                    ? 'নিবন্ধিত নয় — সিঙ্ক প্রয়োজন'
                    : 'যাচাই করা যায়নি'}
                </span>
                {adminRegStatus?.email && (
                  <span className="font-mono font-semibold opacity-90">
                    ইমেইল: {adminRegStatus.email}
                  </span>
                )}
              </div>
              <button
                type="button"
                disabled={adminRegChecking || adminRegBusy}
                onClick={() => {
                  setAdminRegMsg(null);
                  void refreshAdminRegStatus();
                }}
                className="px-2.5 py-1 rounded-lg bg-white/80 hover:bg-white border border-current/20 text-[11px] font-bold inline-flex items-center gap-1 disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${adminRegChecking ? 'animate-spin' : ''}`} />
                আবার যাচাই করুন
              </button>
            </div>

            {/* Diagnostic Details Grid */}
            {adminRegStatus && (
              <div className="mt-2 p-3 rounded-xl bg-white border border-slate-200 text-[12px] space-y-2.5 shadow-xs">
                <div className="font-bold text-slate-800 border-b border-slate-100 pb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-slate-900">
                    <Shield className="w-3.5 h-3.5 text-blue-600" />
                    লাইভ অ্যাডমিন ডায়াগনস্টিক ও অনুমতি পরীক্ষা (Diagnostic Info)
                  </span>
                  <span className="text-[11px] font-normal text-slate-500">
                    সেশন: {auth.currentUser ? 'সক্রিয় Firebase Auth' : 'Auth সেশন পাওয়া যায়নি'}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                  <div className="p-2 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">১. আপনার লগইন UID:</div>
                    <div className="font-mono font-bold text-blue-700 break-all select-all mt-0.5">
                      {adminRegStatus.fullUid || auth.currentUser?.uid || 'পাওয়া যায়নি'}
                    </div>
                  </div>

                  <div className="p-2 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">২. লগইন ইমেইল / নম্বর:</div>
                    <div className="font-mono font-bold text-slate-800 break-all mt-0.5">
                      {adminRegStatus.email || auth.currentUser?.email || 'পাওয়া যায়নি'}
                    </div>
                  </div>

                  <div className="p-2 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">৩. /admins/&#123;uid&#125; ডকুমেন্ট স্থিতি:</div>
                    <div className="mt-0.5">
                      {adminRegStatus.inAdminsCollection ? (
                        <span className="text-emerald-700 font-bold flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" /> বিদ্যমান (আছে ✓)
                        </span>
                      ) : (
                        <span className="text-red-600 font-bold flex items-center gap-1">
                          <XCircle className="w-3.5 h-3.5" /> নেই (Missing ✗)
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="p-2 rounded-lg bg-slate-50 border border-slate-200">
                    <div className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">৪. primary_v2 ডকুমেন্টের তথ্য:</div>
                    <div className="mt-0.5 font-mono text-[11px] space-y-0.5">
                      <div>ফোন: <strong className="text-slate-900">{adminRegStatus.primaryPhone || 'নেই'}</strong></div>
                      <div>UID: <strong className="text-blue-700 break-all select-all">{adminRegStatus.primaryUid || 'নেই'}</strong></div>
                      <div>
                        মিল: {adminRegStatus.matchesPrimaryUid ? (
                          <span className="text-emerald-700 font-bold">✓ বর্তমান লগইনের সাথে মিলছে</span>
                        ) : (
                          <span className="text-amber-700 font-bold">≠ বর্তমান UID-এর সাথে মিল নেই</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                <div className="p-2 rounded-lg bg-slate-50 border border-slate-200 text-[11px]">
                  <div className="text-[10px] text-slate-500 font-bold uppercase tracking-wider">৫. সর্বশেষ সেভ / রাইট চেষ্টা ও পাথ:</div>
                  {adminRegStatus.lastFailedPath ? (
                    <div className="text-red-700 font-semibold mt-1">
                      ✗ ব্যর্থ পাথ: <code className="bg-red-100 text-red-900 px-1 py-0.5 rounded font-mono font-bold">{adminRegStatus.lastFailedPath}</code>
                      <div className="text-[10px] text-red-800 mt-0.5 font-normal">
                        এরর: {adminRegStatus.lastFailedError}
                      </div>
                    </div>
                  ) : (
                    <div className="text-emerald-700 font-semibold mt-1 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      কোনো লেখার এরর নেই — সেটিংস ও সিঙ্ক সফল হচ্ছে {adminRegStatus.lastSuccessPath ? `(পাথ: ${adminRegStatus.lastSuccessPath})` : ''}
                    </div>
                  )}
                </div>

                {(!adminRegStatus.inAdminsCollection || !adminRegStatus.matchesPrimaryUid) && (
                  <div className="pt-1 flex flex-wrap items-center gap-2">
                    <span className="text-[11px] text-slate-700">
                      আপনার অ্যাকাউন্টের রেকর্ড ফায়ারস্টোরে সিঙ্ক করতে নিচের বাটনে ক্লিক করুন:
                    </span>
                    <button
                      type="button"
                      disabled={adminRegBusy}
                      onClick={async () => {
                        setAdminRegBusy(true);
                        setAdminRegMsg(null);
                        try {
                          const res = await safelyRegisterCurrentAdminBeforeRollout();
                          if (!res.ok) {
                            setAdminRegMsg({ kind: 'err', text: res.error || 'নিবন্ধন ব্যর্থ হয়েছে।' });
                          } else {
                            setAdminRegMsg({ kind: 'ok', text: 'সফলভাবে /admins/{uid} তৈরি ও primary_v2 সিঙ্ক সম্পন্ন হয়েছে।' });
                            await refreshAdminRegStatus();
                          }
                        } finally {
                          setAdminRegBusy(false);
                        }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold disabled:opacity-50 inline-flex items-center gap-1.5 shadow-xs"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      {adminRegBusy ? 'সিঙ্ক হচ্ছে…' : 'আমার UID দিয়ে /admins/{uid} তৈরি ও primary_v2 সিঙ্ক করুন'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {adminRegStatus?.checkError && (
              <p className="text-[11px] text-amber-900 font-medium">{adminRegStatus.checkError}</p>
            )}

            {adminRegStatus?.canSelfRegisterCase === 'blocked_other_admin' && (
              <p className="text-[11px] font-bold text-red-900">
                সতর্কতা: অন্য একটি অ্যাকাউন্ট ইতিমধ্যে প্রধান অ্যাডমিন হিসেবে লক করা আছে। নিরাপত্তার কারণে এই অ্যাকাউন্টটিকে এখান থেকে অ্যাডমিন বানানো যাবে না।
              </p>
            )}

            {adminRegMsg && (
              <p
                className={`text-[11px] font-bold ${
                  adminRegMsg.kind === 'ok' ? 'text-emerald-800' : 'text-red-800'
                }`}
              >
                {adminRegMsg.text}
              </p>
            )}
          </div>
        )}
        {authed && (!fbAdminConnected || firestoreSyncError) && (
          <div className="mx-3 sm:mx-6 mt-3 sm:mt-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 break-words">
              {firestoreSyncError ||
                'Firebase Firestore-এ স্থায়ী সিঙ্ক চালু রাখতে অ্যাডমিন পাসওয়ার্ড দিয়ে পুনরায় লগইন করুন।'}
            </span>
            {!fbAdminConnected && (
              <button
                type="button"
                onClick={() => {
                  setAdminToken(null);
                  setAuthed(false);
                }}
                className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shrink-0"
              >
                পুনরায় লগইন
              </button>
            )}
          </div>
        )}
        {authed && backfillStatus && (() => {
          const isWarn =
            backfillStatus.includes('পাওয়া যায় নাই') ||
            backfillStatus.includes('ব্যর্থ') ||
            backfillStatus.includes('ত্রুটি') ||
            backfillStatus.includes('সক্রিয় নয়');
          return (
            <div
              className={`mx-3 sm:mx-6 mt-3 p-3 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                isWarn
                  ? 'bg-amber-50 border-amber-300 text-amber-950'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-950'
              }`}
            >
              <span className="font-semibold break-words">{backfillStatus}</span>
              {!backfillRunning && (
                <button
                  type="button"
                  onClick={() => setBackfillStatus('')}
                  className={`px-2.5 py-1 rounded-lg text-white font-bold text-[11px] shrink-0 ${
                    isWarn ? 'bg-amber-700 hover:bg-amber-800' : 'bg-emerald-700 hover:bg-emerald-800'
                  }`}
                >
                  বন্ধ করুন
                </button>
              )}
            </div>
          );
        })()}

        {toast && (
          <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[120] w-[92%] max-w-lg">
            <div
              role="status"
              className={`px-4 py-3 rounded-2xl shadow-2xl border text-xs sm:text-sm font-bold flex items-center justify-between gap-2.5 ${
                toast.type === 'ok'
                  ? 'bg-emerald-700 border-emerald-500 text-white'
                  : 'bg-[#C8102E] border-rose-400 text-white'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {toast.type === 'ok' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 shrink-0" />
                )}
                <span className="break-words">{toast.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="p-1 rounded-lg hover:bg-black/15 shrink-0"
                aria-label="বন্ধ করুন"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        <main className="p-3 sm:p-6 space-y-4 sm:space-y-6 max-w-7xl w-full min-w-0 overflow-x-hidden">
          {/* 1. DASHBOARD */}
          {tab === 'dashboard' && (
            <div className="space-y-6">
              {/* Secure Admin Credentials Card (Only visible to authenticated admin) */}
              {authed && (
                <div className="bg-gradient-to-r from-slate-900 via-indigo-950 to-slate-900 text-white p-5 rounded-2xl shadow-sm border border-indigo-900/50 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                  <div className="space-y-2">
                    <p className="text-xs font-bold text-indigo-300 uppercase tracking-wider inline-flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-emerald-400" />
                      অ্যাডমিন রেজিস্ট্রেশন তথ্য (শুধুমাত্র আপনার জন্য সুরক্ষিত)
                    </p>
                    <div className="text-sm space-y-1.5 font-mono-num pt-1">
                      <p className="flex items-center gap-2">
                        <span className="text-slate-400 text-xs">রেজিস্ট্রেশন মোবাইল নম্বর:</span>{' '}
                        <strong className="text-amber-300 font-semibold tracking-wide">
                          {overview?.adminPrimary?.phone || adminLoginPhone || 'নিবন্ধিত প্রধান অ্যাডমিন'}
                        </strong>
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-slate-400 text-xs">ক্রেডেনশিয়াল ব্যবস্থাপনা:</span>
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-medium">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                          নিরাপদ ক্রিপ্টোগ্রাফিক হ্যাশে সংরক্ষিত (অপ্রকাশ্য)
                        </span>
                        <button
                          type="button"
                          onClick={() => setTab('settings_notices')}
                          className="px-2.5 py-1 rounded-md bg-indigo-600/60 hover:bg-indigo-600 text-xs font-medium text-white transition-colors"
                        >
                          পাসওয়ার্ড পরিবর্তন
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="text-xs text-slate-300 bg-white/5 border border-white/10 p-3 rounded-xl max-w-sm">
                    <p className="font-bold text-emerald-300">নিরাপত্তা নিশ্চয়তা:</p>
                    <p className="mt-0.5 leading-relaxed text-[11px] text-slate-300">
                      অ্যাডমিন লগইন ছাড়া Admin Dashboard-এর ব্যক্তিগত পেজ খোলা অসম্ভব। পাসওয়ার্ড কখনো ডেটাবেসে বা কারও কাছে সরাসরি প্রকাশ করা হয় না। কোনো সাধারণ সদস্য বা বাইরের ব্যক্তি অ্যাডমিনের ব্যক্তিগত তথ্যের নাগাল পাবে না।
                    </p>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                {[
                  ['মোট সদস্য', stats.totalMembers ?? 0],
                  ['সক্রিয় সদস্য', stats.activeMembers ?? 0],
                  ['স্থগিত সদস্য', stats.suspendedMembers ?? 0],
                  ['মোট পণ্য সংগ্রহ', stats.totalOrders ?? 0],
                  ['অপেক্ষমাণ সংগ্রহ', stats.pendingOrders ?? 0],
                  ['সম্পন্ন সংগ্রহ', stats.completedOrders ?? 0],
                  ['মোট পেমেন্ট (টপ-আপ + প্রত্যাহার)', stats.totalPayments ?? 0],
                  ['অপেক্ষমাণ পেমেন্ট', stats.pendingPayments ?? 0],
                  ['যাচাইকৃত পেমেন্ট', stats.verifiedPayments ?? 0],
                  ['অনুমোদিত টপ-আপ', formatBdt(stats.totalTopupApproved)],
                  ['অনুমোদিত প্রত্যাহার', formatBdt(stats.totalWithdrawApproved)],
                  ['মোট লগইন বোনাস', formatBdt(stats.totalLoginBonus)],
                  ['মোট দৈনিক দাবি (Claim)', formatBdt(stats.totalDailyClaims)],
                  [
                    'মোট আমন্ত্রণ ও পণ্য বোনাস',
                    formatBdt((stats.totalReferralBonus || 0) + (stats.totalProductBonus || 0)),
                  ],
                  ['নতুন সাপোর্ট অনুরোধ', stats.newSupportRequests ?? 0],
                  ['অপেক্ষমাণ এজেন্ট চ্যাট', stats.pendingAgentChats ?? 0],
                  ['অপঠিত সাপোর্ট বার্তা', stats.unreadSupportCount ?? 0],
                  [
                    'দৈনিক ব্যাকআপ',
                    stats.lastDailyBackupDate
                      ? `${stats.lastDailyBackupDate} (${stats.lastBackupStatus || 'ok'})`
                      : 'অপেক্ষমাণ',
                  ],
                ].map(([label, val]) => (
                  <div key={String(label)} className="bg-white rounded-2xl border border-slate-200 p-4">
                    <p className="text-xs text-slate-500">{label}</p>
                    <p className="text-lg font-bold font-mono-num text-slate-900 mt-1">{val}</p>
                  </div>
                ))}
              </div>

              {/* Separate Admin Referral Code & Direct Link Panel */}
              <div className="rounded-2xl bg-gradient-to-r from-emerald-900 to-slate-900 text-white p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-sm">
                <div className="space-y-1">
                  <p className="text-xs font-bold text-amber-300 inline-flex items-center gap-1.5">
                    <Gift className="w-4 h-4" />
                    অ্যাডমিনের আলাদা অফিসিয়াল রেফারেল কোড ও লিংক
                  </p>
                  <p className="text-lg font-extrabold font-mono-num tracking-wider">
                    {overview?.settings?.admin_referral_code || 'ADM-FRUVELLA'}
                  </p>
                  <p className="text-xs font-mono-num text-emerald-100 break-all">
                    {`${(overview?.settings?.site_base_url || 'https://fruvella.xyz').replace(/\/+$/, '')}/?ref=${
                      overview?.settings?.admin_referral_code || ''
                    }`}
                  </p>
                  <p className="text-[11px] text-emerald-200 pt-0.5">
                    অ্যাডমিন রেফারেল লিংকে নিবন্ধিত মোট সদস্য:{' '}
                    <strong className="font-mono-num text-amber-300">
                      {members.filter((m) => m.referred_by_admin === 1).length} জন
                    </strong>
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void copyTextSafe(
                        overview?.settings?.admin_referral_code || '',
                        'অ্যাডমিন রেফার কোড কপি করা হয়েছে!'
                      );
                    }}
                    className="px-4 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    কোড কপি
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const base = (overview?.settings?.site_base_url || 'https://fruvella.xyz').replace(/\/+$/, '');
                      void copyTextSafe(
                        `${base}/?ref=${overview?.settings?.admin_referral_code || ''}`,
                        'অ্যাডমিন রেফার লিংক কপি করা হয়েছে!'
                      );
                    }}
                    className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    লিংক কপি
                  </button>
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <h2 className="font-bold text-base text-slate-900">সাম্প্রতিক কার্যক্রম (অডিট লগ)</h2>
                {auditLogs.length === 0 ? (
                  <p className="text-sm text-slate-500">এখনো কোনো অ্যাডমিন কার্যক্রম রেকর্ড হয়নি।</p>
                ) : (
                  <div className="divide-y divide-slate-100 text-xs">
                    {auditLogs.slice(0, 12).map((log) => (
                      <div key={log.id} className="py-2.5 flex justify-between gap-3">
                        <div>
                          <span className="font-bold text-emerald-800">{log.action}</span> ·{' '}
                          <span className="text-slate-700">{log.target_type} ({log.target_id})</span>
                        </div>
                        <span className="text-slate-400 font-mono-num">
                          {formatDateTimeBn(log.created_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 2. MEMBERS, ADMIN-ISSUED RESET OTP & SUB-ADMIN RBAC */}
          {tab === 'members' && (
            <div className="space-y-5">
              {/* ONE-TIME ADMIN PASSWORD RESET OTP DISPLAY (SHOWN ONCE ONLY) */}
              {generatedOtpOnce && (
                <div className="rounded-2xl bg-emerald-950 text-white p-5 space-y-3 border-2 border-amber-400 shadow-lg">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-bold text-sm text-amber-300 flex items-center gap-2">
                      <KeyRound className="w-4 h-4" />
                      {generatedOtpOnce.purpose === 'payment_account_change'
                        ? 'সদস্য বিকাশ/নগদ অ্যাকাউন্ট OTP তৈরি হয়েছে (কেবল একবারই প্রদর্শিত)'
                        : 'সদস্য পাসওয়ার্ড রিসেট / পরিবর্তন OTP তৈরি হয়েছে (কেবল একবারই প্রদর্শিত)'}
                    </h3>
                    <button
                      type="button"
                      onClick={() => setGeneratedOtpOnce(null)}
                      className="px-3 py-1 rounded-lg bg-white/15 hover:bg-white/25 text-xs font-bold"
                    >
                      বন্ধ করুন
                    </button>
                  </div>
                  <p className="text-xs text-emerald-100">
                    সদস্য: <strong>{generatedOtpOnce.memberName}</strong> ({generatedOtpOnce.memberCode} ·{' '}
                    <span className="font-mono-num">{generatedOtpOnce.memberPhone}</span>) · উদ্দেশ্য:{' '}
                    <strong>
                      {generatedOtpOnce.purpose === 'payment_account_change'
                        ? 'বিকাশ/নগদ নম্বর যোগ/পরিবর্তন'
                        : 'পাসওয়ার্ড পরিবর্তন / রিসেট'}
                    </strong>{' '}
                    · মেয়াদ: {formatDateTimeBn(generatedOtpOnce.expiresAt)}
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-3 bg-white text-slate-900 rounded-xl px-4 py-3">
                    <span className="font-mono-num font-extrabold text-2xl tracking-widest text-emerald-800">
                      {generatedOtpOnce.otpCode}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        void copyTextSafe(generatedOtpOnce.otpCode, 'এককালীন OTP কপি হয়েছে!');
                      }}
                      className="px-4 py-2 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      কপি করুন
                    </button>
                  </div>
                  <p className="text-[11px] text-amber-200">
                    নিরাপত্তা নিয়ম: ৬ সংখ্যার এই OTP শুধুমাত্র নির্দিষ্ট অ্যাকাউন্ট ও নম্বরে একবার ব্যবহারযোগ্য (মেয়াদ{' '}
                    {generatedOtpOnce.purpose === 'admin_password_reset' ? '৩ মিনিট' : '২ মিনিট'}), পরপর ৩ বার ভুল দিলে ১০ মিনিটের জন্য ব্লক হবে।
                  </p>
                </div>
              )}

              {/* Member Search + Expiry Selector */}
              <div className="bg-white rounded-2xl border border-slate-200 p-3.5 sm:p-5 space-y-4 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 sm:gap-3 min-w-0 w-full">
                    <h2 className="font-bold text-sm sm:text-base w-full sm:w-auto">
                      সদস্য অনুসন্ধান ও পাসওয়ার্ড রিসেট OTP ({filteredMembers.length}/{totalKnownMembers})
                    </h2>
                    <button
                      type="button"
                      onClick={handleExportMembersCsv}
                      className="px-3 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
                      title="সকল সদস্যের তথ্য CSV ফাইলে ডাউনলোড করুন"
                    >
                      <Download className="w-3.5 h-3.5" />
                      CSV এক্সপোর্ট
                    </button>
                    {authed && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          if (!auth.currentUser || !isFirebaseAdminSessionEmail(auth.currentUser.email)) {
                            notify('পুনরুদ্ধারের জন্য Firebase অ্যাডমিন সেশনসহ পুনরায় লগইন করুন।', 'err');
                            return;
                          }
                          setBusy(true);
                          try {
                            const res = await auditAndRecoverMembersFromFirestoreByAdmin({ apply: true });
                            if (!res.ok) {
                              notify(res.error || 'অর্ডার ও ব্যালেন্স পুনরুদ্ধার ব্যর্থ হয়েছে।', 'err');
                              return;
                            }
                            notify(
                              `যাচাই সম্পন্ন (${res.scannedMembers} জন সদস্য): হারানো অর্ডার পাওয়া গেছে ${res.missingSubOrdersFound}টি (পুনরুদ্ধার ${res.missingSubOrdersRestored}টি), শূন্য হওয়া ব্যালেন্স পাওয়া গেছে ${res.zeroedMembersFound} জন (পুনরুদ্ধার ${res.zeroedMembersRestored} জন)।`,
                              'ok'
                            );
                            await loadData(true);
                          } catch (err: any) {
                            notify(err?.message || 'অর্ডার ও ব্যালেন্স পুনরুদ্ধার ব্যর্থ হয়েছে।', 'err');
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded-xl bg-indigo-700 hover:bg-indigo-800 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
                        title="Firestore এর আসল অর্ডার, টপ-আপ ও লেনদেন থেকে হারানো অর্ডার ও শূন্য হওয়া ব্যালেন্স নিরাপদে পুনরুদ্ধার করুন"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
                        অর্ডার ও ব্যালেন্স পুনরুদ্ধার
                      </button>
                    )}
                    {authed && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            const res = await backfillProductPurchaseCountsByAdmin({ apply: true });
                            if (!res.ok) {
                              notify(res.error || 'পণ্য ক্রয় সীমা কাউন্টার বসানো ব্যর্থ হয়েছে।', 'err');
                              return;
                            }
                            notify(
                              `কাউন্টার আপডেট সম্পন্ন (${res.scannedMembers} জন যাচাই): ${res.updatedMembers} জন সদস্যের ${res.countersWritten}টি কাউন্টার বসানো হয়েছে (ইতিমধ্যে সঠিক ছিল ${res.countersSkipped}টি${res.failed > 0 ? `, ব্যর্থ ${res.failed}টি` : ''})।`,
                              res.failed > 0 ? 'err' : 'ok'
                            );
                          } catch (err: any) {
                            notify(err?.message || 'পণ্য ক্রয় সীমা কাউন্টার বসানো ব্যর্থ হয়েছে।', 'err');
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
                        title="পুরানো সব অর্ডার গুনে প্রত্যেক সদস্যের product_purchase_counts বসিয়ে দিন যাতে সীমা শেষ হওয়া সদস্য আবার কিনতে না পারে"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        পণ্য ক্রয় সীমা কাউন্টার বসান
                      </button>
                    )}
                    {authed && (
                      <button
                        type="button"
                        disabled={orderAuditBusy || busy}
                        onClick={async () => {
                          setOrderAuditBusy(true);
                          try {
                            const res = await auditOrderRuleReadinessByAdmin();
                            setOrderAuditResult(res);
                            if (!res.ok) {
                              notify(res.error || 'অর্ডার রুলস যাচাই ব্যর্থ হয়েছে।', 'err');
                            } else if (res.issues.length === 0) {
                              notify(
                                `কোনো গরমিল পাওয়া যায়নি (${res.scannedMembers} সদস্য, ${res.scannedProducts} পণ্য, ${res.scannedCounters} কাউন্টার)।`,
                                'ok'
                              );
                            } else {
                              notify(
                                `গরমিল পাওয়া গেছে: সদস্য ${res.memberIssueCount}, পণ্য ${res.productIssueCount}, কাউন্টার ${res.counterIssueCount}।`,
                                'err'
                              );
                            }
                          } finally {
                            setOrderAuditBusy(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded-xl bg-amber-700 hover:bg-amber-800 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
                        title="কোনো ডাটা না বদলে প্রতিটি সদস্য, পণ্য ও কাউন্টারের সাথে firestore.rules মিলিয়ে দেখুন"
                      >
                        <Search className="w-3.5 h-3.5" />
                        {orderAuditBusy ? 'যাচাই চলছে…' : 'অর্ডার রুলস গরমিল যাচাই (শুধু পড়া)'}
                      </button>
                    )}
                    {authed && (
                      <button
                        type="button"
                        disabled={doubleClaimAuditBusy}
                        onClick={async () => {
                          setDoubleClaimAuditBusy(true);
                          try {
                            const res = await auditAndFixDoubleDailyClaimsByAdmin({ apply: false });
                            setDoubleClaimAuditResult(res);
                            if (!res.ok) {
                              notify(res.error || 'ডবল রিসিভ যাচাই ব্যর্থ হয়েছে।', 'err');
                            } else if (res.anomalyCount === 0) {
                              notify(
                                `কোনো ডবল রিসিভ পাওয়া যায়নি (${res.scannedMembers} সদস্য, ${res.scannedPayoutTxs} টি রিসিভ যাচাইকৃত)।`,
                                'ok'
                              );
                            } else {
                              notify(
                                `ডবল রিসিভ শনাক্ত: ${res.anomalyCount}টি ক্ষেত্রে মোট বাড়তি ৳${res.totalExcessAmount} (বাকি সমন্বয়: ${res.unadjustedCount}টি)।`,
                                'err'
                              );
                            }
                          } finally {
                            setDoubleClaimAuditBusy(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded-xl bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
                        title="কোনো ইতিহাস না মুছে একই দিনে ২ বার রিসিভ হওয়া অর্ডার খুঁজুন ও প্রয়োজনে বাড়তিটা সমন্বয় করুন"
                      >
                        <History className="w-3.5 h-3.5" />
                        {doubleClaimAuditBusy ? 'স্ক্যান চলছে…' : 'ডবল রিসিভ যাচাই (শুধু পড়া)'}
                      </button>
                    )}
                    {authed && (
                      <button
                        type="button"
                        disabled={missingPayoutAuditBusy}
                        onClick={async () => {
                          setMissingPayoutAuditBusy(true);
                          try {
                            const res = await auditAndFixMissingDailyPayoutCreditsByAdmin({ apply: false });
                            setMissingPayoutAuditResult(res);
                            if (!res.ok) {
                              notify(res.error || 'বকেয়া আয় যাচাই ব্যর্থ হয়েছে।', 'err');
                            } else if (res.missingCount === 0) {
                              notify(
                                `কোনো বকেয়া দৈনিক আয় পাওয়া যায়নি (${res.scannedMembers} সদস্য, ${res.scannedPayoutTxs} টি রিসিভ যাচাইকৃত)।`,
                                'ok'
                              );
                            } else {
                              notify(
                                `বকেয়া আয় শনাক্ত: ${res.missingCount} জন সদস্যের মোট ৳${res.totalMissingAmount} (বাকি যুক্ত: ${res.pendingCreditCount} জন)।`,
                                'err'
                              );
                            }
                          } finally {
                            setMissingPayoutAuditBusy(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
                        title="যেসব সদস্যের daily_payout লেনদেন হয়েছে কিন্তু ব্যালেন্স/প্রাপ্ত আয়ে যোগ হয়নি, তাদের নিরাপদে খুঁজুন ও এক ক্লিকে যোগ করুন (দ্বিগুণ হবে না)"
                      >
                        <Wallet className="w-3.5 h-3.5" />
                        {missingPayoutAuditBusy ? 'স্ক্যান চলছে…' : 'বকেয়া আয় যাচাই ও যোগ'}
                      </button>
                    )}
                    {authed && (
                      <button
                        type="button"
                        onClick={() => {
                          setWipeAllOpen((prev) => !prev);
                          setWipeAllConfirmText('');
                        }}
                        className="px-3 py-1.5 rounded-xl bg-red-700 hover:bg-red-800 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
                        title="প্রধান অ্যাডমিন বাদে সব সদস্য ও তাদের ডাটা চিরতরে ডিলিট করুন"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        সব সদস্য ডিলিট (অ্যাডমিন বাদে)
                      </button>
                    )}
                  </div>
                </div>
                {orderAuditResult && (
                  <div className="p-4 rounded-2xl bg-slate-50 border border-amber-300 space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-bold text-slate-900">
                        অর্ডার রুলস যাচাই ফলাফল (কোনো ডাটা বদলানো হয়নি): সদস্য {orderAuditResult.scannedMembers}, পণ্য {orderAuditResult.scannedProducts}, কাউন্টার {orderAuditResult.scannedCounters} — গরমিল: সদস্য {orderAuditResult.memberIssueCount}, পণ্য {orderAuditResult.productIssueCount}, কাউন্টার {orderAuditResult.counterIssueCount}
                      </p>
                      <button
                        type="button"
                        onClick={() => setOrderAuditResult(null)}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 text-white text-[11px] font-bold"
                      >
                        বন্ধ করুন
                      </button>
                    </div>
                    {!orderAuditResult.ok ? (
                      <p className="text-red-700 font-bold">{orderAuditResult.error}</p>
                    ) : orderAuditResult.issues.length === 0 ? (
                      <p className="text-emerald-800 font-bold">
                        সব সদস্য, পণ্য ও কাউন্টার ডকুমেন্ট firestore.rules-এর শর্তের সাথে হুবহু মিলছে।
                      </p>
                    ) : (
                      <div className="max-h-72 overflow-y-auto space-y-2 pr-1">
                        {orderAuditResult.issues.map((item, idx) => (
                          <div
                            key={`${item.scope}_${idx}`}
                            className="p-2.5 rounded-xl bg-white border border-amber-200 space-y-1"
                          >
                            <p className="font-bold text-slate-900">{item.label}</p>
                            <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-red-800">
                              {item.issues.map((msg, i) => (
                                <li key={i} className="break-words">{msg}</li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {doubleClaimAuditResult && (
                  <div className="p-3 sm:p-4 rounded-2xl bg-rose-50/70 border border-rose-300 space-y-3 text-xs min-w-0">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0 flex-1">
                        <p className="font-bold text-slate-900 break-words">
                          লাইভ Firestore ডবল রিসিভ প্রমাণ-স্ক্যান (শুধু পড়া — কোনো টাকা/ডাটা বদলানো হয়নি)
                        </p>
                        <p className="text-[11px] text-slate-700 break-words">
                          নিয়ম: কেবল <strong>একই বাংলাদেশ তারিখে (UTC+6)</strong> ২+ বার রিসিভ হলেই ডবল ধরা হয়েছে; পরপর দুই তারিখে হলে ডবল ধরা হয়নি।
                          যাচাই: {doubleClaimAuditResult.scannedMembers} সদস্য · {doubleClaimAuditResult.scannedOrders} অর্ডার · {doubleClaimAuditResult.scannedPayoutTxs} রিসিভ লেনদেন — শনাক্ত:{' '}
                          <strong className="text-rose-800">{doubleClaimAuditResult.anomalyCount}টি</strong> (মোট বাড়তি{' '}
                          <strong className="text-rose-800">৳{doubleClaimAuditResult.totalExcessAmount}</strong>)
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {doubleClaimAuditResult.ok && doubleClaimAuditResult.unadjustedCount > 0 && (
                          <button
                            type="button"
                            disabled={doubleClaimAuditBusy}
                            onClick={async () => {
                              setDoubleClaimAuditBusy(true);
                              try {
                                const res = await auditAndFixDoubleDailyClaimsByAdmin({ apply: true });
                                setDoubleClaimAuditResult(res);
                                if (!res.ok) {
                                  notify(res.error || 'সমন্বয় ব্যর্থ হয়েছে।', 'err');
                                } else {
                                  notify(
                                    `ইতিহাস সংরক্ষণ করে ${res.appliedCount}টি ডবল রিসিভ সমন্বয় সম্পন্ন (সমন্বিত ৳${res.appliedExcessAmount})।`,
                                    'ok'
                                  );
                                  await loadData(true);
                                }
                              } finally {
                                setDoubleClaimAuditBusy(false);
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white text-[11px] font-bold"
                          >
                            {doubleClaimAuditBusy
                              ? 'সমন্বয় হচ্ছে…'
                              : `বাড়তি ৳${doubleClaimAuditResult.totalExcessAmount} নিরাপদে সমন্বয় করুন (ইতিহাস থাকবে)`}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setDoubleClaimAuditResult(null)}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-white text-[11px] font-bold"
                        >
                          বন্ধ করুন
                        </button>
                      </div>
                    </div>
                    {!doubleClaimAuditResult.ok ? (
                      <p className="text-red-700 font-bold break-words">{doubleClaimAuditResult.error}</p>
                    ) : doubleClaimAuditResult.anomalies.length === 0 ? (
                      <p className="text-emerald-800 font-bold">
                        লাইভ Firestore-এ একই বাংলাদেশ তারিখে দুইবার রিসিভ হওয়ার কোনো ঘটনা পাওয়া যায়নি।
                      </p>
                    ) : (
                      <div className="max-h-[32rem] overflow-y-auto space-y-3 pr-1">
                        {doubleClaimAuditResult.anomalies.map((anom, caseIdx) => (
                          <div
                            key={anom.anomalyKey}
                            className="p-3 rounded-xl bg-white border border-rose-200 space-y-2.5 shadow-xs min-w-0"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-rose-100 pb-2">
                              <span className="font-extrabold text-slate-900 text-xs sm:text-sm">
                                কেস #{caseIdx + 1} · বাংলাদেশ তারিখ: {anom.bdDateDisplay || anom.bdDate}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-md font-bold text-[11px] ${
                                  anom.alreadyAdjusted
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-rose-100 text-rose-800'
                                }`}
                              >
                                {anom.alreadyAdjusted
                                  ? `✓ সমন্বয় সম্পন্ন (বাড়তি ছিল ৳${anom.excessAmount})`
                                  : `বাড়তি যোগ: ৳${anom.excessAmount} (রাখা হবে: ৳${anom.keptAmount})`}
                              </span>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] bg-slate-50 p-2.5 rounded-lg border border-slate-200">
                              <div className="min-w-0 break-words">
                                <span className="text-slate-500 font-semibold">সদস্য:</span>{' '}
                                <strong className="text-slate-900">{anom.memberName}</strong>{' '}
                                <span className="font-mono text-emerald-800 font-bold">({anom.memberPhone})</span>
                              </div>
                              <div className="min-w-0 break-all">
                                <span className="text-slate-500 font-semibold">অর্ডার নম্বর:</span>{' '}
                                <strong className="font-mono text-slate-900">#{anom.orderNumber}</strong>
                              </div>
                              <div className="min-w-0 break-words">
                                <span className="text-slate-500 font-semibold">পণ্য:</span>{' '}
                                <strong className="text-slate-900">{anom.productNameBn}</strong>{' '}
                                <span className="text-slate-600">(দৈনিক ৳{anom.dailyPayoutAmount})</span>
                              </div>
                              <div className="min-w-0 break-words">
                                <span className="text-slate-500 font-semibold">রিসিভ সংখ্যা:</span>{' '}
                                <strong className="text-rose-700">{anom.claimCount} বার</strong>{' '}
                                <span className="text-slate-600">
                                  (অর্ডার স্টেট: {anom.currentDaysClaimed}/{anom.totalDays} দিন)
                                </span>
                              </div>
                            </div>

                            <div className="space-y-1.5">
                              <p className="text-[11px] font-bold text-slate-700">
                                ওই তারিখে প্রতিবার রিসিভের বাংলাদেশ সময় ও টাকার প্রমাণ:
                              </p>
                              {anom.txDetails.map((tx, idx) => (
                                <div
                                  key={tx.txNumber}
                                  className={`p-2 rounded-lg border text-[11px] space-y-1 ${
                                    idx === 0
                                      ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                                      : 'bg-rose-50/80 border-rose-200 text-rose-950'
                                  }`}
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                                    <span className="font-bold">
                                      {idx === 0
                                        ? '১ম বার রিসিভ (বৈধ — রাখা হবে)'
                                        : `${idx + 1}য়/ম বার রিসিভ (একই দিনে বাড়তি)`}
                                    </span>
                                    <span className="font-extrabold font-mono text-xs">৳{tx.amount}</span>
                                  </div>
                                  <div className="text-slate-800 break-words">
                                    <strong>তারিখ ও সময় (বাংলাদেশ):</strong>{' '}
                                    {tx.bdFullDisplay || formatDateTimeBn(tx.timestampIso, true)}
                                  </div>
                                  <div className="text-[10px] text-slate-600 break-all font-mono">
                                    লেনদেন আইডি: {tx.txNumber}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {missingPayoutAuditResult && (
                  <div className="p-3 sm:p-4 rounded-2xl bg-emerald-50/70 border border-emerald-300 space-y-3 text-xs min-w-0">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="space-y-1 min-w-0 flex-1">
                        <p className="font-bold text-slate-900 break-words">
                          বকেয়া দৈনিক আয় যাচাই (যাদের রিসিভ লেনদেন হয়েছে কিন্তু ব্যালেন্সে যোগ হয়নি)
                        </p>
                        <p className="text-[11px] text-slate-700 break-words">
                          যাচাই: {missingPayoutAuditResult.scannedMembers} সদস্য · {missingPayoutAuditResult.scannedPayoutTxs} রিসিভ লেনদেন — বকেয়া:{' '}
                          <strong className="text-emerald-900">{missingPayoutAuditResult.missingCount} জন</strong> (মোট{' '}
                          <strong className="text-emerald-900">৳{missingPayoutAuditResult.totalMissingAmount}</strong>)
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {missingPayoutAuditResult.ok && missingPayoutAuditResult.pendingCreditCount > 0 && (
                          <button
                            type="button"
                            disabled={missingPayoutAuditBusy}
                            onClick={async () => {
                              setMissingPayoutAuditBusy(true);
                              try {
                                const res = await auditAndFixMissingDailyPayoutCreditsByAdmin({ apply: true });
                                setMissingPayoutAuditResult(res);
                                if (!res.ok) {
                                  notify(res.error || 'বকেয়া আয় যুক্ত করতে ব্যর্থ হয়েছে।', 'err');
                                } else {
                                  notify(
                                    `${res.appliedCount} জন সদস্যকে মোট ৳${res.appliedAmount} নিরাপদে যুক্ত করা হয়েছে (দ্বিগুণ ছাড়া)।`,
                                    'ok'
                                  );
                                  await loadData(true);
                                }
                              } finally {
                                setMissingPayoutAuditBusy(false);
                              }
                            }}
                            className="px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-[11px] font-bold"
                          >
                            {missingPayoutAuditBusy
                              ? 'যুক্ত হচ্ছে…'
                              : `বকেয়া ৳${missingPayoutAuditResult.totalMissingAmount} যোগ করুন (দ্বিগুণ হবে না)`}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setMissingPayoutAuditResult(null)}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-800 text-white text-[11px] font-bold"
                        >
                          বন্ধ করুন
                        </button>
                      </div>
                    </div>
                    {!missingPayoutAuditResult.ok ? (
                      <p className="text-red-700 font-bold break-words">{missingPayoutAuditResult.error}</p>
                    ) : missingPayoutAuditResult.items.length === 0 ? (
                      <p className="text-emerald-800 font-bold">
                        সব সদস্যের দৈনিক আয়ের লেনদেন প্রাপ্ত আয় ও ব্যালেন্সের সাথে মিলছে।
                      </p>
                    ) : (
                      <div className="max-h-[28rem] overflow-y-auto space-y-2 pr-1">
                        {missingPayoutAuditResult.items.map((item) => (
                          <div
                            key={item.uid}
                            className="p-2.5 rounded-xl bg-white border border-emerald-200 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                          >
                            <div className="space-y-0.5 min-w-0">
                              <p className="font-bold text-slate-900">
                                {item.memberName}{' '}
                                <span className="font-mono text-emerald-800">({item.memberPhone})</span>
                              </p>
                              <p className="text-slate-600">
                                লেনদেন: {item.payoutTxCount}টি (মোট ৳{item.txPayoutTotal}
                                {item.doubleClaimAdjTotal > 0 ? ` − সমন্বয় ৳${item.doubleClaimAdjTotal}` : ''}) · প্রাপ্ত: ৳
                                {item.currentReceived} · বর্তমান ব্যালেন্স: ৳{item.currentWallet}
                              </p>
                              {item.flatBalanceTxNumbers.length > 0 && (
                                <p className="text-[10px] text-amber-800 font-mono break-all">
                                  অপরিবর্তিত balance_after: {item.flatBalanceTxNumbers.join(', ')}
                                </p>
                              )}
                            </div>
                            <span
                              className={`px-2 py-1 rounded-md font-bold shrink-0 ${
                                item.alreadyCredited
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-amber-100 text-amber-900'
                              }`}
                            >
                              {item.alreadyCredited
                                ? `✓ যুক্ত হয়েছে (৳${item.missingAmount})`
                                : `বকেয়া: ৳${item.missingAmount}`}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {wipeAllOpen && authed && (
                  <div className="p-4 rounded-2xl bg-red-50 border border-red-200 space-y-3">
                    <p className="text-xs font-bold text-red-900">
                      সতর্কতা: প্রধান অ্যাডমিন বাদে সব সদস্যের অ্যাকাউন্ট, অর্ডার, টপ-আপ, উত্তোলন, লেনদেন, OTP ও চ্যাট হিস্ট্রি সার্ভার ও Firebase Firestore থেকে চিরতরে মুছে যাবে। এরপর একই নম্বরে রেজিস্ট্রেশন করলে একদম নতুন অ্যাকাউন্ট হবে।
                    </p>
                    <p className="text-[11px] text-red-700">
                      নিশ্চিত করতে নিচে হুবহু লিখুন: <code className="font-mono font-bold">DELETE ALL MEMBERS</code>
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={wipeAllConfirmText}
                        onChange={(e) => setWipeAllConfirmText(e.target.value)}
                        placeholder="DELETE ALL MEMBERS"
                        className="px-3 py-2 rounded-xl border border-red-300 bg-white text-xs font-mono w-full sm:w-56"
                      />
                      <button
                        type="button"
                        disabled={busy || wipeAllConfirmText.trim() !== 'DELETE ALL MEMBERS'}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            let fsDeleted = 0;
                            if (auth.currentUser && isFirebaseAdminSessionEmail(auth.currentUser.email)) {
                              const fsRes = await wipeAllMembersFromFirestoreByAdmin();
                              if (!fsRes.ok) {
                                notify(fsRes.error || 'Firebase Firestore থেকে সব সদস্য ডিলিট করা যায়নি।', 'err');
                                return;
                              }
                              fsDeleted = fsRes.deletedMembersCount || 0;
                            } else {
                              notify('Firestore থেকেও ডিলিট করতে Firebase অ্যাডমিন সেশনসহ পুনরায় লগইন করুন।', 'err');
                              return;
                            }
                            let sqlDeleted = 0;
                            try {
                              const srvRes = await apiFetch<{ ok: boolean; deletedCount?: number }>(
                                '/api/admin/members/wipe-all',
                                {
                                  method: 'POST',
                                  body: JSON.stringify({ confirmText: 'DELETE ALL MEMBERS' }),
                                },
                                getAdminToken() || undefined
                              );
                              sqlDeleted = srvRes?.deletedCount || 0;
                            } catch {
                              // On static Firebase Hosting, Firestore wipe already succeeded
                            }
                            invalidateAdminMembersCache();
                            setWipeAllOpen(false);
                            setWipeAllConfirmText('');
                            notify(
                              `অ্যাডমিন বাদে সব সদস্য ডিলিট সম্পন্ন (Firestore: ${fsDeleted}, Server: ${sqlDeleted})।`,
                              'ok'
                            );
                            await loadData(true);
                          } catch (err: any) {
                            notify(err?.message || 'সব সদস্য ডিলিট করা যায়নি।', 'err');
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="px-3.5 py-2 rounded-xl bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-xs font-bold"
                      >
                        {busy ? 'ডিলিট হচ্ছে…' : 'চিরতরে সব সদস্য ডিলিট নিশ্চিত করুন'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setWipeAllOpen(false);
                          setWipeAllConfirmText('');
                        }}
                        className="px-3 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold"
                      >
                        বাতিল
                      </button>
                    </div>
                  </div>
                )}
                {authed && (
                  <div className="p-3 rounded-2xl bg-amber-50/80 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div className="text-[11px] text-amber-950">
                      <span className="font-bold">ডিলিট করা নম্বর পুনরায় রেজিস্ট্রেশন না হলে:</span>{' '}
                      পুরনো অর্ফান লক (<code className="font-mono">phone_index</code> / <code className="font-mono">legacy_accounts</code> / <code className="font-mono">deleted_members</code>) এক ক্লিকে পরিষ্কার করুন।
                    </div>
                    <div className="flex flex-wrap items-center gap-2 min-w-0 w-full sm:w-auto">
                      <input
                        type="tel"
                        value={orphanPhoneInput}
                        onChange={(e) => setOrphanPhoneInput(e.target.value)}
                        placeholder="01XXXXXXXXX"
                        className="px-3 py-1.5 rounded-xl border border-amber-300 bg-white text-xs font-mono flex-1 min-w-0 sm:flex-none sm:w-36"
                      />
                      <button
                        type="button"
                        disabled={busy || !normalizeBdPhoneClient(orphanPhoneInput)}
                        onClick={async () => {
                          const cleanPhone = normalizeBdPhoneClient(orphanPhoneInput);
                          if (!cleanPhone) {
                            notify('সঠিক ১১ সংখ্যার মোবাইল নম্বর দিন।', 'err');
                            return;
                          }
                          setBusy(true);
                          try {
                            if (!auth.currentUser || !isFirebaseAdminSessionEmail(auth.currentUser.email)) {
                              notify('Firestore থেকে নম্বর চিরতরে ডিলিট করতে Firebase অ্যাডমিন সেশনসহ পুনরায় লগইন করুন।', 'err');
                              return;
                            }
                            const fsRes = await deleteMemberFromFirestoreByAdmin({ phone: cleanPhone });
                            if (!fsRes.ok) {
                              notify(fsRes.error || 'Firestore থেকে নম্বর পরিষ্কার করা যায়নি।', 'err');
                              return;
                            }
                            try {
                              await apiFetch(
                                `/api/admin/members/${encodeURIComponent(cleanPhone)}/delete`,
                                {
                                  method: 'POST',
                                  body: JSON.stringify({ confirmPhone: cleanPhone }),
                                },
                                getAdminToken() || undefined
                              );
                            } catch {
                              // Static Firebase Hosting fallback: Firestore cleanup above already cleared phone_index
                            }
                            invalidateAdminMembersCache();
                            setOrphanPhoneInput('');
                            notify(`${cleanPhone} নম্বরটি সব তালিকা থেকে পরিষ্কার করা হয়েছে। এখন নতুন রেজিস্ট্রেশন করা যাবে।`, 'ok');
                            await loadData(true);
                          } catch (err: any) {
                            notify(err?.message || 'নম্বর পরিষ্কার করা যায়নি।', 'err');
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="px-3 py-1.5 rounded-xl bg-amber-700 hover:bg-amber-800 disabled:opacity-50 text-white text-xs font-bold shrink-0"
                      >
                        নম্বর পরিষ্কার করুন
                      </button>
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-end gap-2 min-w-0">
                    <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 w-full sm:w-auto min-w-0">
                      <Search className="w-4 h-4 text-slate-400 shrink-0" />
                      <input
                        type="text"
                        value={memberSearch}
                        onChange={(e) => {
                          setMemberSearch(e.target.value);
                          setMemberPage(1);
                        }}
                        placeholder="নাম, মোবাইল, আইডি বা রেফার কোড..."
                        className="bg-transparent text-xs sm:text-sm focus:outline-none w-full sm:w-52 min-w-0"
                      />
                    </div>
                    <select
                      value={memberStatusFilter}
                      onChange={(e) => {
                        setMemberStatusFilter(e.target.value as 'all' | 'active' | 'suspended');
                        setMemberPage(1);
                      }}
                      className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold bg-white w-full sm:w-auto max-w-full"
                      title="অবস্থা অনুযায়ী ফিল্টার"
                    >
                      <option value="all">সব অবস্থা</option>
                      <option value="active">সক্রিয়</option>
                      <option value="suspended">সাময়িক স্থগিত</option>
                    </select>
                    <select
                      value={otpPurpose}
                      onChange={(e) => {
                        const nextPurpose = e.target.value as
                          | 'admin_password_reset'
                          | 'payment_account_change'
                          | 'password_change';
                        setOtpPurpose(nextPurpose);
                        setOtpExpiryMinutes(nextPurpose === 'admin_password_reset' ? '3' : '2');
                      }}
                      className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold bg-white w-full sm:w-auto max-w-full"
                      title="OTP উদ্দেশ্য"
                    >
                      <option value="admin_password_reset">উদ্দেশ্য: পাসওয়ার্ড ভুলে যাওয়া (৩ মিনিট · শুধু অ্যাডমিন)</option>
                      <option value="password_change">উদ্দেশ্য: লগইন-পরবর্তী পাসওয়ার্ড পরিবর্তন (২ মিনিট)</option>
                      <option value="payment_account_change">উদ্দেশ্য: বিকাশ/নগদ যোগ/পরিবর্তন (২ মিনিট)</option>
                    </select>
                    <span className="px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-900 text-xs font-bold w-full sm:w-auto">
                      OTP মেয়াদ: {otpExpiryMinutes} মিনিট ({otpPurpose === 'admin_password_reset' ? 'শুধু অ্যাডমিন' : 'লগইন-পরবর্তী'})
                    </span>
                </div>

                <div className="w-full max-w-full overflow-x-auto">
                  <table className="w-full text-xs sm:text-sm text-left">
                    <thead className="text-xs text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="py-2 pr-3">স্থায়ী আইডি</th>
                        <th className="py-2 pr-3">নাম ও মোবাইল</th>
                        <th className="py-2 pr-3">ব্যালেন্স</th>
                        <th className="py-2 pr-3">অবস্থা</th>
                        <th className="py-2">নিরাপত্তা নিয়ন্ত্রণ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {paginatedMembers.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-slate-500">
                            কোনো মিল পাওয়া যায়নি।
                          </td>
                        </tr>
                      ) : (
                        paginatedMembers.map((m) => (
                          <tr key={m.firebase_uid || `${m.phone}-${m.id}`}>
                            <td className="py-2.5 pr-3 font-mono-num font-bold text-emerald-800">
                              {m.member_code}
                            </td>
                            <td className="py-2.5 pr-3">
                              <p className="font-semibold">{m.name}</p>
                              <p className="text-xs text-slate-500 font-mono-num">{m.phone}</p>
                              <p className="text-[11px] text-emerald-700 font-mono-num">
                                রেফার: {m.referral_code}
                                {m.referred_by_admin === 1
                                  ? ' · অ্যাডমিন লিংকে যুক্ত'
                                  : m.referred_by_code
                                  ? ` · মাধ্যমে: ${m.referred_by_code}`
                                  : ''}
                              </p>
                            </td>
                            <td className="py-2.5 pr-3 font-mono-num">
                              <p>ওয়ালেট: {formatBdt(m.wallet_balance)}</p>
                              <p className="text-xs text-slate-500">টপ-আপ: {formatBdt(m.topup_wallet_balance)}</p>
                            </td>
                            <td className="py-2.5 pr-3">
                              <span
                                className={`font-bold text-xs ${
                                  m.status === 'active' ? 'text-emerald-700' : 'text-red-600'
                                }`}
                              >
                                {m.status === 'active' ? 'সক্রিয়' : `সাময়িক স্থগিত (${m.suspension_reason || ''})`}
                              </span>
                            </td>
                            <td className="py-2.5 flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleGenerateMemberResetOtp(m.firebase_uid || m.id)}
                                className="px-2.5 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center gap-1"
                              >
                                <KeyRound className="w-3 h-3" />
                                {busyActionKey === `otp-${m.firebase_uid || m.id}` ? 'অপেক্ষা করুন...' : 'OTP তৈরি'}
                              </button>
                              <button
                                type="button"
                                onClick={() => openMemberDetails(m.firebase_uid || m.id)}
                                className="px-2.5 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-bold"
                              >
                                বিস্তারিত ও টাকা দিন
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setAdminFeedback(null);
                                  setEditingMember({ ...m });
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-800 text-xs font-bold"
                              >
                                তথ্য সম্পাদনা
                              </button>
                              {m.status === 'active' ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAdminFeedback(null);
                                    setSuspendingMember(m);
                                    setSuspendReason('');
                                  }}
                                  className="px-2.5 py-1.5 rounded-lg bg-amber-100 text-amber-900 text-xs font-bold"
                                >
                                  সাময়িক স্থগিত
                                </button>
                              ) : (
                                (() => {
                                  const targetKey = m.firebase_uid || m.phone || m.id;
                                  const actionKey = `member-status-${targetKey}`;
                                  const isBusyThis = busyActionKey === actionKey;
                                  return (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        adminAction(
                                          `/api/admin/members/${encodeURIComponent(String(targetKey))}/status`,
                                          'POST',
                                          {
                                            status: 'active',
                                            reason: 'অ্যাডমিন কর্তৃক পুনরায় চালু',
                                          },
                                          'সদস্যের অ্যাকাউন্ট পুনরায় চালু করা হয়েছে।',
                                          { actionKey }
                                        )
                                      }
                                      className="px-2.5 py-1.5 rounded-lg bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1"
                                    >
                                      {isBusyThis ? (
                                        <>
                                          <Loader2 className="w-3 h-3 animate-spin" />
                                          <span>অপেক্ষা করুন...</span>
                                        </>
                                      ) : (
                                        'পুনরায় চালু করুন'
                                      )}
                                    </button>
                                  );
                                })()
                              )}
                              {(() => {
                                const targetKey = m.firebase_uid || m.phone || m.id;
                                const unlockKey = `member-unlock-${targetKey}`;
                                const isUnlocking = busyActionKey === unlockKey;
                                return (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      adminAction(
                                        `/api/admin/members/${encodeURIComponent(String(targetKey))}/unlock-login`,
                                        'POST',
                                        undefined,
                                        'সদস্যের লগইন লক আনলক করা হয়েছে।',
                                        { actionKey: unlockKey }
                                      )
                                    }
                                    className="px-2.5 py-1.5 rounded-lg bg-slate-100 disabled:opacity-50 text-slate-700 text-xs font-bold inline-flex items-center gap-1"
                                  >
                                    {isUnlocking ? (
                                      <>
                                        <Loader2 className="w-3 h-3 animate-spin" />
                                        <span>অপেক্ষা করুন...</span>
                                      </>
                                    ) : (
                                      <>
                                        <LockOpen className="w-3 h-3" />
                                        <span>আনলক</span>
                                      </>
                                    )}
                                  </button>
                                );
                              })()}
                              <button
                                type="button"
                                onClick={() => {
                                  openMemberDetails(m.firebase_uid || m.id).then(() => {
                                    setConfirmDeleteMemberStep(true);
                                    setDeleteMemberPhoneInput('');
                                  });
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-red-100 hover:bg-red-200 text-red-700 text-xs font-bold inline-flex items-center gap-1"
                                title="স্থায়ীভাবে ডিলিট করুন"
                              >
                                <Trash2 className="w-3 h-3" />
                                ডিলিট
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                <div
                  ref={membersLoadMoreRef}
                  className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100 text-xs"
                >
                  <span className="text-slate-600 font-semibold">
                    {searchingMembers
                      ? 'অনুসন্ধান করা হচ্ছে...'
                      : isServerFiltering
                      ? `খুঁজে পাওয়া গেছে ${filteredMembers.length} জন (সর্বোচ্চ ৫০টি ফলাফল)`
                      : `লোডকৃত ${members.length} / মোট ${totalKnownMembers} জন`}
                  </span>
                  {!isServerFiltering && overview?.hasMoreMembers && overview?.nextMemberCursor && (
                    <button
                      type="button"
                      disabled={loadingMoreMembers}
                      onClick={handleLoadMoreMembers}
                      className="px-3.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold"
                    >
                      {loadingMoreMembers ? 'পরের ৫০ জন লোড হচ্ছে...' : 'আরও ৫০ জন লোড করুন'}
                    </button>
                  )}
                </div>
              </div>

              {/* Sub-Admin RBAC Management */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <form
                  noValidate
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!newSubAdmin.name.trim() || !newSubAdmin.phone.trim() || newSubAdmin.password.length < 6) {
                      notify('সাব-অ্যাডমিনের নাম, মোবাইল নম্বর ও কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।', 'err');
                      return;
                    }
                    const created = await adminAction(
                      '/api/admin/sub-admins',
                      'POST',
                      newSubAdmin,
                      'নতুন অনুমোদিত সাব-অ্যাডমিন তৈরি হয়েছে!',
                      { actionKey: 'create-sub-admin' }
                    );
                    if (created) {
                      setNewSubAdmin({
                        name: '',
                        phone: '',
                        password: '',
                        permissions: ['members', 'payments', 'support', 'otps'],
                      });
                    }
                  }}
                  className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
                >
                  <h2 className="font-bold text-base flex items-center gap-2">
                    <Shield className="w-4 h-4 text-emerald-700" />
                    অনুমোদিত সাব-অ্যাডমিন তৈরি করুন (RBAC)
                  </h2>
                  <input
                    required
                    placeholder="সাব-অ্যাডমিনের নাম"
                    value={newSubAdmin.name}
                    onChange={(e) => setNewSubAdmin({ ...newSubAdmin, name: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                  <input
                    required
                    placeholder="মোবাইল নম্বর (01XXXXXXXXX)"
                    value={newSubAdmin.phone}
                    onChange={(e) => setNewSubAdmin({ ...newSubAdmin, phone: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                  />
                  <input
                    required
                    type="password"
                    minLength={6}
                    placeholder="পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)"
                    value={newSubAdmin.password}
                    onChange={(e) => setNewSubAdmin({ ...newSubAdmin, password: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                  <div className="space-y-1.5">
                    <p className="text-xs font-bold text-slate-600">অনুমতিসমূহ (Permissions):</p>
                    <div className="flex flex-wrap gap-2 text-xs">
                      {[
                        ['members', 'সদস্য'],
                        ['products', 'পণ্য'],
                        ['orders', 'দৈনিক নিয়ন্ত্রণ'],
                        ['payments', 'পেমেন্ট যাচাই'],
                        ['support', 'সাপোর্ট'],
                        ['otps', 'রিসেট OTP'],
                        ['settings', 'সেটিংস'],
                        ['backups', 'ব্যাকআপ'],
                        ['*', 'সকল অনুমতি'],
                      ].map(([permKey, permLabel]) => {
                        const checked = newSubAdmin.permissions.includes(permKey);
                        return (
                          <label
                            key={permKey}
                            className={`px-2.5 py-1 rounded-lg border cursor-pointer font-semibold ${
                              checked
                                ? 'bg-emerald-700 text-white border-emerald-700'
                                : 'bg-slate-50 text-slate-700 border-slate-200'
                            }`}
                          >
                            <input
                              type="checkbox"
                              className="hidden"
                              checked={checked}
                              onChange={() => {
                                setNewSubAdmin((prev) => ({
                                  ...prev,
                                  permissions: checked
                                    ? prev.permissions.filter((p) => p !== permKey)
                                    : [...prev.permissions, permKey],
                                }));
                              }}
                            />
                            {permLabel}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white font-bold text-sm"
                  >
                    {busyActionKey === 'create-sub-admin' ? 'অপেক্ষা করুন...' : 'সাব-অ্যাডমিন যুক্ত করুন'}
                  </button>
                </form>

                <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                  <h2 className="font-bold text-base">অনুমোদিত অ্যাডমিন তালিকা ({subAdmins.length})</h2>
                  {subAdmins.length === 0 ? (
                    <p className="text-xs text-slate-500">এখনো কোনো সাব-অ্যাডমিন তৈরি হয়নি (মূল অ্যাডমিন সক্রিয়)।</p>
                  ) : (
                    <div className="divide-y divide-slate-100 text-xs sm:text-sm">
                      {subAdmins.map((sa) => (
                        <div key={sa.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="font-bold">
                              {sa.name} <span className="font-mono-num text-xs text-slate-500">({sa.member_code})</span>
                            </p>
                            <p className="text-xs text-slate-500 font-mono-num">
                              {sa.phone} · অনুমতি: {sa.admin_permissions || '[]'}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                adminAction(
                                  `/api/admin/sub-admins/${sa.id}`,
                                  'PATCH',
                                  { status: sa.status === 'active' ? 'suspended' : 'active' },
                                  sa.status === 'active' ? 'সাব-অ্যাডমিন সাময়িক বন্ধ করা হয়েছে।' : 'সাব-অ্যাডমিন পুনরায় চালু হয়েছে।',
                                  { actionKey: `sub-toggle-${sa.id}` }
                                )
                              }
                              className={`px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-60 ${
                                sa.status === 'active'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-red-100 text-red-700'
                              }`}
                            >
                              {busyActionKey === `sub-toggle-${sa.id}`
                                ? 'অপেক্ষা করুন...'
                                : sa.status === 'active'
                                ? 'সক্রিয় (বন্ধ করুন)'
                                : 'বন্ধ (চালু করুন)'}
                            </button>
                            {confirmDeleteSubId === sa.id ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={async () => {
                                    await adminAction(
                                      `/api/admin/sub-admins/${sa.id}`,
                                      'DELETE',
                                      undefined,
                                      `${sa.name} সাব-অ্যাডমিন স্থায়ীভাবে বাতিল ও মুছে ফেলা হয়েছে।`
                                    );
                                    setConfirmDeleteSubId(null);
                                  }}
                                  className="px-2.5 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold"
                                >
                                  হ্যাঁ, মুছুন
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSubId(null)}
                                  className="px-2 py-1.5 rounded-lg bg-slate-200 text-slate-700 text-xs font-bold"
                                >
                                  না
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteSubId(sa.id)}
                                className="px-2.5 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold inline-flex items-center gap-1"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                স্থায়ীভাবে মুছুন
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {editingMember && (
                <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
                  <div className="bg-white rounded-3xl p-6 w-full max-w-md space-y-3">
                    <h3 className="font-bold text-base">সদস্যের তথ্য সম্পাদনা ({editingMember.member_code})</h3>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">নাম</label>
                      <input
                        value={editingMember.name}
                        onChange={(e) => setEditingMember({ ...editingMember, name: e.target.value })}
                        placeholder="নাম"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">মোবাইল নম্বর</label>
                      <input
                        value={editingMember.phone}
                        onChange={(e) => setEditingMember({ ...editingMember, phone: e.target.value })}
                        placeholder="মোবাইল নম্বর"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">মূল ওয়ালেট (৳)</label>
                        <input
                          type="number"
                          step="any"
                          value={editingMember.wallet_balance}
                          onChange={(e) =>
                            setEditingMember({ ...editingMember, wallet_balance: Number(e.target.value) })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">টপ-আপ ওয়ালেট (৳)</label>
                        <input
                          type="number"
                          step="any"
                          value={editingMember.topup_wallet_balance}
                          onChange={(e) =>
                            setEditingMember({
                              ...editingMember,
                              topup_wallet_balance: Number(e.target.value),
                            })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                        />
                      </div>
                    </div>
                    {adminFeedback?.scope === 'edit' && (
                      <div
                        role="status"
                        className={`p-2.5 rounded-xl border text-xs font-bold flex items-start gap-2 ${
                          adminFeedback.type === 'ok'
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                            : 'bg-red-50 border-red-300 text-[#C8102E]'
                        }`}
                      >
                        {adminFeedback.type === 'ok' ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        )}
                        <span>{adminFeedback.text}</span>
                      </div>
                    )}
                    <div className="flex justify-end gap-2 pt-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setAdminFeedback(null);
                          setEditingMember(null);
                        }}
                        className="px-4 py-2 rounded-xl bg-slate-100 disabled:opacity-50 text-sm font-semibold"
                      >
                        বাতিল
                      </button>
                      {(() => {
                        const targetKey =
                          editingMember.firebase_uid || editingMember.phone || editingMember.id;
                        const editKey = `member-edit-${targetKey}`;
                        const isSaving = busyActionKey === editKey;
                        return (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              const res = await adminAction(
                                `/api/admin/members/${encodeURIComponent(String(targetKey))}`,
                                'PATCH',
                                {
                                  name: editingMember.name,
                                  phone: editingMember.phone,
                                  wallet_balance: editingMember.wallet_balance,
                                  topup_wallet_balance: editingMember.topup_wallet_balance,
                                },
                                'সদস্যের তথ্য ও ব্যালেন্স সাথে সাথে হালনাগাদ হয়েছে।',
                                { actionKey: editKey, feedbackScope: 'edit' }
                              );
                              if (res) {
                                setEditingMember(null);
                              }
                            }}
                            className="px-4 py-2 rounded-xl bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold inline-flex items-center gap-1.5"
                          >
                            {isSaving ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>অপেক্ষা করুন...</span>
                              </>
                            ) : (
                              'সংরক্ষণ'
                            )}
                          </button>
                        );
                      })()}
                    </div>
                  </div>
                </div>
              )}

              {suspendingMember && (
                <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
                  <div className="bg-white rounded-3xl p-6 w-full max-w-md space-y-3">
                    <h3 className="font-bold text-base">
                      অ্যাকাউন্ট সাময়িক স্থগিত: {suspendingMember.name} ({suspendingMember.member_code})
                    </h3>
                    <p className="text-xs text-slate-600">
                      স্থগিত করার আগে সুনির্দিষ্ট কারণ উল্লেখ করা বাধ্যতামূলক:
                    </p>
                    <textarea
                      rows={3}
                      value={suspendReason}
                      onChange={(e) => setSuspendReason(e.target.value)}
                      placeholder="সুনির্দিষ্ট কারণ লিখুন..."
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                    {adminFeedback?.scope === 'status' && (
                      <div
                        role="status"
                        className={`p-2.5 rounded-xl border text-xs font-bold flex items-start gap-2 ${
                          adminFeedback.type === 'ok'
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                            : 'bg-red-50 border-red-300 text-[#C8102E]'
                        }`}
                      >
                        {adminFeedback.type === 'ok' ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        )}
                        <span>{adminFeedback.text}</span>
                      </div>
                    )}
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setAdminFeedback(null);
                          setSuspendingMember(null);
                        }}
                        className="px-4 py-2 rounded-xl bg-slate-100 disabled:opacity-50 text-sm font-semibold"
                      >
                        বাতিল
                      </button>
                      {(() => {
                        const targetKey =
                          suspendingMember.firebase_uid || suspendingMember.phone || suspendingMember.id;
                        const suspendKey = `member-suspend-${targetKey}`;
                        const isSuspending = busyActionKey === suspendKey;
                        return (
                          <button
                            type="button"
                            disabled={busy || suspendReason.trim().length < 3}
                            onClick={async () => {
                              const res = await adminAction(
                                `/api/admin/members/${encodeURIComponent(String(targetKey))}/status`,
                                'POST',
                                { status: 'suspended', reason: suspendReason.trim() },
                                'অ্যাকাউন্ট কারণসহ সাময়িক স্থগিত করা হয়েছে।',
                                { actionKey: suspendKey, feedbackScope: 'status' }
                              );
                              if (res) {
                                setSuspendingMember(null);
                              }
                            }}
                            className="px-4 py-2 rounded-xl bg-red-600 disabled:opacity-50 text-white text-sm font-bold inline-flex items-center gap-1.5"
                          >
                            {isSuspending ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>অপেক্ষা করুন...</span>
                              </>
                            ) : (
                              'স্থগিত নিশ্চিত করুন'
                            )}
                          </button>
                        );
                      })()}
                    </div>
                  </div>
                </div>
              )}

              {/* FULL MEMBER DETAILS & DIRECT CREDIT MODAL */}
              {memberDetails && (
                <div className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4">
                  <div className="bg-white rounded-3xl p-6 w-full max-w-3xl max-h-[90vh] overflow-y-auto space-y-5">
                    <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
                      <div>
                        <p className="text-xs font-mono-num text-emerald-700 font-bold">
                          স্থায়ী আইডি: {memberDetails.member.member_code} · রেফার কোড:{' '}
                          {memberDetails.member.referral_code}
                        </p>
                        <h3 className="font-bold text-lg text-slate-900">
                          {memberDetails.member.name} ({memberDetails.member.phone})
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setAdminFeedback(null);
                          setMemberDetails(null);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-slate-100 text-xs font-bold"
                      >
                        বন্ধ করুন
                      </button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                      <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200">
                        <p className="text-slate-600">মূল ওয়ালেট</p>
                        <p className="font-bold font-mono-num text-base text-emerald-900">
                          {formatBdt(memberDetails.member.wallet_balance)}
                        </p>
                      </div>
                      <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200">
                        <p className="text-slate-600">টপ-আপ ওয়ালেট</p>
                        <p className="font-bold font-mono-num text-base text-amber-900">
                          {formatBdt(memberDetails.member.topup_wallet_balance)}
                        </p>
                      </div>
                      <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                        <p className="text-slate-600">আমন্ত্রণ বোনাস মোট</p>
                        <p className="font-bold font-mono-num text-base">
                          {formatBdt(memberDetails.member.referral_bonus_total)}
                        </p>
                      </div>
                      <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                        <p className="text-slate-600">আপলোড বোনাস মোট</p>
                        <p className="font-bold font-mono-num text-base">
                          {formatBdt(memberDetails.member.product_bonus_total)}
                        </p>
                      </div>
                    </div>

                    {/* Direct Credit Form */}
                    {(() => {
                      const targetMemberKey =
                        memberDetails.member.firebase_uid ||
                        memberDetails.member.phone ||
                        memberDetails.member.id;
                      const creditActionKey = `member-credit-${targetMemberKey}`;
                      const isCrediting = busyActionKey === creditActionKey;
                      return (
                        <form
                          noValidate
                          onSubmit={async (e) => {
                            e.preventDefault();
                            const parsedAmt = Number(creditForm.amount);
                            if (!creditForm.amount.trim() || !Number.isFinite(parsedAmt) || parsedAmt === 0) {
                              const errMsg =
                                'ব্যর্থ হয়েছে, আবার চেষ্টা করুন: অনুগ্রহ করে সঠিক টাকার পরিমাণ লিখুন (শূন্য নয়)।';
                              setAdminFeedback({ scope: 'credit', type: 'err', text: errMsg });
                              notify(errMsg, 'err');
                              return;
                            }
                            const clientRequestId = `adm_cr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
                            const res = await adminAction(
                              `/api/admin/members/${encodeURIComponent(String(targetMemberKey))}/credit`,
                              'POST',
                              {
                                walletType: creditForm.walletType,
                                amount: parsedAmt,
                                note: creditForm.note,
                                clientRequestId,
                              },
                              'সদস্যের ওয়ালেটে সরাসরি টাকা সমন্বয়/যোগ করা হয়েছে!',
                              { actionKey: creditActionKey, feedbackScope: 'credit' }
                            );
                            if (res) {
                              setCreditForm((prev) => ({ ...prev, amount: '', note: '' }));
                              await openMemberDetails(targetMemberKey);
                              setAdminFeedback({
                                scope: 'credit',
                                type: 'ok',
                                text: 'সফল হয়েছে — সদস্যের ওয়ালেটে সরাসরি টাকা সমন্বয়/যোগ করা হয়েছে!',
                              });
                            }
                          }}
                          className="p-4 rounded-2xl bg-emerald-950 text-white space-y-3"
                        >
                          <p className="text-xs font-bold text-amber-300">
                            সরাসরি সদস্যের অ্যাকাউন্টে টাকা দিন / সমন্বয় করুন (সাথে সাথে কার্যকর হবে):
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-slate-900">
                            <select
                              value={creditForm.walletType}
                              onChange={(e) =>
                                setCreditForm({
                                  ...creditForm,
                                  walletType: e.target.value as 'wallet_balance' | 'topup_wallet_balance',
                                })
                              }
                              className="px-3 py-2 rounded-xl text-xs font-bold bg-white"
                            >
                              <option value="wallet_balance">মূল ওয়ালেট (উইথড্রযোগ্য)</option>
                              <option value="topup_wallet_balance">টপ-আপ ওয়ালেট</option>
                            </select>
                            <input
                              type="number"
                              step="any"
                              value={creditForm.amount}
                              onChange={(e) => setCreditForm({ ...creditForm, amount: e.target.value })}
                              placeholder="টাকার পরিমাণ (যেমন: 500 বা -100)"
                              className="px-3 py-2 rounded-xl text-xs font-mono-num bg-white"
                            />
                            <input
                              type="text"
                              value={creditForm.note}
                              onChange={(e) => setCreditForm({ ...creditForm, note: e.target.value })}
                              placeholder="মন্তব্য (ঐচ্ছিক)"
                              className="px-3 py-2 rounded-xl text-xs bg-white"
                            />
                          </div>
                          {adminFeedback?.scope === 'credit' && (
                            <div
                              role="status"
                              className={`p-2.5 rounded-xl border text-xs font-bold flex items-start gap-2 ${
                                adminFeedback.type === 'ok'
                                  ? 'bg-emerald-900/90 border-emerald-400 text-emerald-100'
                                  : 'bg-red-950 border-red-400 text-red-100'
                              }`}
                            >
                              {adminFeedback.type === 'ok' ? (
                                <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
                              ) : (
                                <AlertCircle className="w-4 h-4 text-red-300 shrink-0 mt-0.5" />
                              )}
                              <span>{adminFeedback.text}</span>
                            </div>
                          )}
                          <button
                            type="submit"
                            disabled={busy}
                            className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5"
                          >
                            {isCrediting ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>অপেক্ষা করুন...</span>
                              </>
                            ) : (
                              'এখনই টাকা পাঠান'
                            )}
                          </button>
                        </form>
                      );
                    })()}

                    {/* Dedicated Admin Balance Deduction Card (No manual reason required; auto-generates mandatory member notice) */}
                    {(() => {
                      const targetMemberKey =
                        memberDetails.member.firebase_uid ||
                        memberDetails.member.phone ||
                        memberDetails.member.id;
                      const debitActionKey = `member-debit-${targetMemberKey}`;
                      const isDebiting = busyActionKey === debitActionKey;
                      return (
                        <form
                          noValidate
                          onSubmit={async (e) => {
                            e.preventDefault();
                            const parsedAmt = Number(debitForm.amount);
                            if (!debitForm.amount.trim() || !Number.isFinite(parsedAmt) || parsedAmt <= 0) {
                              const errMsg =
                                'ব্যর্থ হয়েছে, আবার চেষ্টা করুন: কাটার জন্য শূন্যের চেয়ে বড় সঠিক টাকার পরিমাণ লিখুন।';
                              setAdminFeedback({ scope: 'debit', type: 'err', text: errMsg });
                              notify(errMsg, 'err');
                              return;
                            }
                            const clientRequestId = `adm_db_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
                            const res = await adminAction(
                              `/api/admin/members/${encodeURIComponent(String(targetMemberKey))}/debit`,
                              'POST',
                              {
                                walletType: debitForm.walletType,
                                amount: parsedAmt,
                                clientRequestId,
                              },
                              'ব্যালেন্স থেকে টাকা সফলভাবে কাটা হয়েছে এবং সদস্যকে বাধ্যতামূলক নোটিশ পাঠানো হয়েছে!',
                              { actionKey: debitActionKey, feedbackScope: 'debit' }
                            );
                            if (res) {
                              setDebitForm((prev) => ({ ...prev, amount: '' }));
                              await openMemberDetails(targetMemberKey);
                              setAdminFeedback({
                                scope: 'debit',
                                type: 'ok',
                                text:
                                  res.message ||
                                  'সফল হয়েছে — ব্যালেন্স থেকে টাকা কাটা হয়েছে এবং সদস্যের জন্য বাধ্যতামূলক নোটিশ সেট করা হয়েছে!',
                              });
                            }
                          }}
                          className="p-4 rounded-2xl bg-rose-950 text-white space-y-3 border border-rose-700"
                        >
                          <p className="text-xs font-bold text-rose-200">
                            ব্যালেন্স থেকে টাকা কাটা (কারণ লিখতে হবে না — সদস্যের অ্যাপে বাধ্যতামূলক নোটিশ দেখাবে):
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-slate-900">
                            <select
                              value={debitForm.walletType}
                              onChange={(e) =>
                                setDebitForm({
                                  ...debitForm,
                                  walletType: e.target.value as 'wallet_balance' | 'topup_wallet_balance',
                                })
                              }
                              className="px-3 py-2 rounded-xl text-xs font-bold bg-white"
                            >
                              <option value="topup_wallet_balance">টপআপ ব্যালেন্স থেকে কাটুন</option>
                              <option value="wallet_balance">মূল ওয়ালেট ব্যালেন্স থেকে কাটুন</option>
                            </select>
                            <input
                              type="number"
                              min="0.01"
                              step="any"
                              value={debitForm.amount}
                              onChange={(e) => setDebitForm({ ...debitForm, amount: e.target.value })}
                              placeholder="কাটার পরিমাণ (৳)"
                              className="px-3 py-2 rounded-xl text-xs font-mono-num bg-white"
                            />
                          </div>
                          {adminFeedback?.scope === 'debit' && (
                            <div
                              role="status"
                              className={`p-2.5 rounded-xl border text-xs font-bold flex items-start gap-2 ${
                                adminFeedback.type === 'ok'
                                  ? 'bg-emerald-900/90 border-emerald-400 text-emerald-100'
                                  : 'bg-red-950 border-red-400 text-red-100'
                              }`}
                            >
                              {adminFeedback.type === 'ok' ? (
                                <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
                              ) : (
                                <AlertCircle className="w-4 h-4 text-red-300 shrink-0 mt-0.5" />
                              )}
                              <span>{adminFeedback.text}</span>
                            </div>
                          )}
                          <button
                            type="submit"
                            disabled={busy}
                            className="px-4 py-2 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5"
                          >
                            {isDebiting ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>অপেক্ষা করুন...</span>
                              </>
                            ) : (
                              'ব্যালেন্স থেকে টাকা কাটুন'
                            )}
                          </button>
                        </form>
                      );
                    })()}

                    {/* Payment Accounts, Orders, Topups & Withdrawals */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                      <div className="p-3.5 rounded-2xl border border-slate-200 space-y-2.5">
                        <h4 className="font-bold text-slate-900">
                          যুক্ত পেমেন্ট অ্যাকাউন্ট ({memberDetails.paymentAccounts?.length || 0})
                        </h4>
                        {(memberDetails.paymentAccounts || []).length === 0 ? (
                          <p className="text-slate-500">কোনো পেমেন্ট অ্যাকাউন্ট যুক্ত নেই।</p>
                        ) : (
                          memberDetails.paymentAccounts.map((pa: any) => (
                            <p key={pa.id || pa.docId || pa.account_number} className="font-mono-num">
                              <strong className="uppercase">{pa.method}</strong>: {pa.account_number} ({pa.account_holder}){' '}
                              <span className="text-emerald-700 font-bold">· লকড ও সক্রিয়</span>
                            </p>
                          ))
                        )}
                        <form
                          onSubmit={async (e) => {
                            e.preventDefault();
                            if (busy) return;
                            const cleanHolder = adminPayForm.accountHolder.trim();
                            const cleanNum = adminPayForm.accountNumber.trim();
                            if (cleanHolder.length < 2 || cleanNum.replace(/\D/g, '').length < 10) {
                              notify('সঠিক নাম ও ১১ সংখ্যার বিকাশ/নগদ নম্বর লিখুন।', 'err');
                              setAdminFeedback({
                                scope: 'payment_account',
                                type: 'err',
                                text: 'সঠিক নাম ও ১১ সংখ্যার বিকাশ/নগদ নম্বর লিখুন।',
                              });
                              return;
                            }
                            const targetId =
                              memberDetails.member.firebase_uid ||
                              memberDetails.member.phone ||
                              memberDetails.member.id;
                            const payActionKey = `member-payment-${targetId}`;
                            const res = await adminAction(
                              `/api/admin/members/${encodeURIComponent(String(targetId))}/payment-account`,
                              'POST',
                              {
                                method: adminPayForm.method,
                                accountHolder: cleanHolder,
                                accountNumber: cleanNum,
                              },
                              'সদস্যের পেমেন্ট অ্যাকাউন্ট সরাসরি আপডেট ও লক হয়েছে!',
                              { actionKey: payActionKey, feedbackScope: 'payment_account' }
                            );
                            if (res && res.paymentAccount) {
                              setMemberDetails((prev: any) =>
                                prev
                                  ? {
                                      ...prev,
                                      paymentAccounts: [res.paymentAccount],
                                    }
                                  : prev
                              );
                              setAdminPayForm({
                                method: res.paymentAccount.method === 'nagad' ? 'nagad' : 'bkash',
                                accountHolder: String(res.paymentAccount.account_holder || cleanHolder),
                                accountNumber: String(res.paymentAccount.account_number || cleanNum),
                              });
                            }
                          }}
                          className="pt-2 border-t border-slate-100 space-y-2"
                        >
                          <p className="text-[11px] font-bold text-slate-700">
                            অ্যাডমিন সরাসরি পরিবর্তন (কোনো অনুমোদন ধাপ নেই):
                          </p>
                          <div className="grid grid-cols-1 gap-2">
                            <select
                              value={adminPayForm.method}
                              onChange={(e) =>
                                setAdminPayForm({
                                  ...adminPayForm,
                                  method: e.target.value === 'nagad' ? 'nagad' : 'bkash',
                                })
                              }
                              className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold"
                            >
                              <option value="bkash">bKash (বিকাশ)</option>
                              <option value="nagad">Nagad (নগদ)</option>
                            </select>
                            <input
                              type="text"
                              value={adminPayForm.accountHolder}
                              onChange={(e) =>
                                setAdminPayForm({ ...adminPayForm, accountHolder: e.target.value })
                              }
                              placeholder="অ্যাকাউন্টধারীর নাম"
                              className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                            />
                            <input
                              type="text"
                              value={adminPayForm.accountNumber}
                              onChange={(e) =>
                                setAdminPayForm({ ...adminPayForm, accountNumber: e.target.value })
                              }
                              placeholder="01XXXXXXXXX"
                              className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono-num"
                            />
                          </div>
                          {adminFeedback?.scope === 'payment_account' && (
                            <p
                              className={`text-[11px] font-bold ${
                                adminFeedback.type === 'ok' ? 'text-emerald-700' : 'text-red-600'
                              }`}
                            >
                              {adminFeedback.text}
                            </p>
                          )}
                          <button
                            type="submit"
                            disabled={busy}
                            className="w-full px-3 py-1.5 rounded-lg bg-[#C8102E] hover:bg-[#A50D26] disabled:opacity-50 text-white text-xs font-bold"
                          >
                            {busyActionKey?.includes('/payment-account')
                              ? 'আপডেট হচ্ছে...'
                              : 'সরাসরি আপডেট ও লক করুন'}
                          </button>
                        </form>
                      </div>
                      <div className="p-3.5 rounded-2xl border border-slate-200 space-y-1.5">
                        <h4 className="font-bold text-slate-900">
                          আমন্ত্রিত সদস্য ({memberDetails.referrals?.length || 0})
                        </h4>
                        {(memberDetails.referrals || []).length === 0 ? (
                          <p className="text-slate-500">কোনো রেফার করা সদস্য নেই।</p>
                        ) : (
                          memberDetails.referrals.map((rf: any) => (
                            <p key={rf.id} className="font-mono-num">
                              {rf.name} ({rf.member_code}) · {rf.phone}
                            </p>
                          ))
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                      <div className="p-3.5 rounded-2xl border border-slate-200 space-y-1.5 max-h-64 overflow-y-auto">
                        <h4 className="font-bold text-slate-900">
                          সদস্যের অর্ডার ({memberDetails.orders?.length || 0})
                        </h4>
                        {memberDetails.member?.daily_claim_slot_ms ? (
                          <div className="text-[11px] text-slate-600 bg-slate-50 rounded-lg px-2 py-1 border border-slate-200">
                            একক সময়:{' '}
                            <span className="font-mono-num font-bold text-slate-900">
                              {formatDateTimeBn(new Date(Number(memberDetails.member.daily_claim_slot_ms)).toISOString(), true)}
                            </span>
                          </div>
                        ) : (
                          <div className="text-[11px] text-amber-700 bg-amber-50 rounded-lg px-2 py-1 border border-amber-200">
                            একক সময় এখনো সেভ হয়নি
                          </div>
                        )}
                        {(memberDetails.orders || []).map((o: any) => (
                          <div key={o.order_number || o.id} className="py-1.5 border-b border-slate-100 space-y-0.5 text-[11px]">
                            <div>
                              <span className="font-bold text-slate-900">{o.product_name_bn}</span> × {o.quantity} ·{' '}
                              <span className="font-mono-num">{formatBdt(o.total_amount)}</span> ({o.status})
                            </div>
                            <div className="text-slate-600 font-mono-num">
                              #{o.order_number || o.id} · দিন: {Number(o.days_claimed || 0)}/{Number(o.total_days || 0)}
                            </div>
                            <div className="text-slate-600">
                              পরের রিসিভ (সার্ভার):{' '}
                              <span className="font-mono-num font-bold text-slate-900">
                                {o.first_24h_ends_at ? formatDateTimeBn(String(o.first_24h_ends_at), true) : 'নেই'}
                              </span>
                            </div>
                            <div className="text-slate-600">
                              শেষ গ্রহণ:{' '}
                              <span className="font-mono-num">
                                {o.claimed_at ? formatDateTimeBn(String(o.claimed_at), true) : 'নেই'}
                              </span>
                              {o.payout_verified_at ? (
                                <>
                                  {' '}· যাচাই:{' '}
                                  <span className="font-mono-num">
                                    {formatDateTimeBn(String(o.payout_verified_at), true)}
                                  </span>
                                </>
                              ) : null}
                            </div>
                          </div>
                        ))}
                      </div>
                      <div className="p-3.5 rounded-2xl border border-slate-200 space-y-1.5 max-h-48 overflow-y-auto">
                        <h4 className="font-bold text-slate-900">সাম্প্রতিক লেনদেন</h4>
                        {(memberDetails.transactions || []).slice(0, 15).map((tx: any) => (
                          <div key={tx.id} className="py-1 border-b border-slate-100 flex justify-between gap-2">
                            <span className="truncate">{tx.description_bn}</span>
                            <span className="font-mono-num font-bold shrink-0">{formatBdt(tx.amount)}</span>
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="p-3.5 rounded-2xl border border-slate-200 space-y-2 max-h-56 overflow-y-auto text-xs">
                      <h4 className="font-bold text-slate-900">
                        সদস্যের টপ-আপ ও পেমেন্ট স্ক্রিনশট ({memberDetails.topups?.length || 0})
                      </h4>
                      {(memberDetails.topups || []).length === 0 ? (
                        <p className="text-slate-500">কোনো টপ-আপ অনুরোধ নেই।</p>
                      ) : (
                        (memberDetails.topups || []).map((t: TopupRequest) => (
                          <div
                            key={t.request_number || t.id}
                            className="py-2 border-b border-slate-100 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              {t.screenshot_url ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPreviewTopupModal({
                                      ...t,
                                      member_name: memberDetails.member?.name || t.member_name,
                                      member_code: memberDetails.member?.member_code || t.member_code,
                                    })
                                  }
                                  className="shrink-0 rounded-lg overflow-hidden border border-slate-200 hover:border-[#0F764A] transition-colors"
                                  title="স্ক্রিনশট বড় করে দেখুন"
                                >
                                  <img
                                    src={t.screenshot_url}
                                    alt={`TrxID ${t.trx_id}`}
                                    className="w-11 h-11 object-cover bg-slate-50"
                                  />
                                </button>
                              ) : (
                                <div className="w-11 h-11 rounded-lg border border-dashed border-slate-300 bg-slate-50 flex items-center justify-center text-[9px] text-slate-400 shrink-0 text-center px-1">
                                  ছবি নেই
                                </div>
                              )}
                              <div className="min-w-0">
                                <p className="font-bold text-slate-900 font-mono-num">
                                  {formatBdt(t.amount)} · {(t.channel || t.method || 'bkash').toUpperCase()}
                                </p>
                                <p className="text-[11px] text-slate-600 font-mono-num truncate">
                                  TrxID: {t.trx_id} · {t.status}
                                </p>
                              </div>
                            </div>
                            {t.screenshot_url && (
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewTopupModal({
                                    ...t,
                                    member_name: memberDetails.member?.name || t.member_name,
                                    member_code: memberDetails.member?.member_code || t.member_code,
                                  })
                                }
                                className="px-2.5 py-1 rounded-lg border border-slate-300 hover:bg-slate-50 text-[11px] font-bold text-slate-700 shrink-0 inline-flex items-center gap-1"
                              >
                                <Eye className="w-3 h-3" /> স্ক্রিনশট
                              </button>
                            )}
                          </div>
                        ))
                      )}
                    </div>

                    {/* Permanent Member Deletion Section (Only for Admin, Click -> Inline Phone Confirmation) */}
                    <div className="p-4 rounded-2xl bg-red-50 border border-red-200 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 text-red-700">
                            <Trash2 className="w-4 h-4 shrink-0" />
                            <h4 className="font-bold text-xs sm:text-sm">
                              বিপজ্জনক এলাকা — অ্যাকাউন্ট স্থায়ীভাবে ডিলিট
                            </h4>
                          </div>
                          <p className="text-[11px] text-red-700/90 leading-relaxed">
                            ডিলিট করলে এই সদস্যের লগইন, ব্যালেন্স ও রেফারেল সম্পর্ক নিষ্পত্তি হবে (আর্থিক লেনদেনের অডিট রেকর্ড সংরক্ষিত থাকবে)। পরবর্তীতে এই নম্বর দিয়ে নতুন অ্যাকাউন্ট খোলা যাবে।
                          </p>
                        </div>
                      </div>

                      {!confirmDeleteMemberStep ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setDeleteMemberPhoneInput('');
                            setConfirmDeleteMemberStep(true);
                          }}
                          className="w-full sm:w-auto px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-2 transition-colors shadow-sm"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          সদস্যের অ্যাকাউন্ট স্থায়ীভাবে ডিলিট করুন
                        </button>
                      ) : (
                        <div className="p-3.5 rounded-xl bg-red-50 border border-red-300 space-y-2.5">
                          <p className="text-xs font-bold text-red-900 flex items-center gap-1.5">
                            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                            এই সদস্যের সব তথ্য চিরতরে মুছে যাবে, ফেরত আনা যাবে না। আপনি কি নিশ্চিত?
                          </p>
                          <p className="text-[11px] text-red-700">
                            চূড়ান্তভাবে স্থায়ী ডিলিট করতে নিচে সদস্যের সঠিক মোবাইল নম্বর (<strong className="font-mono-num">{memberDetails.member.phone}</strong>) লিখুন:
                          </p>
                          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                            <input
                              type="tel"
                              autoFocus
                              placeholder={`মোবাইল নম্বর লিখুন: ${memberDetails.member.phone}`}
                              value={deleteMemberPhoneInput}
                              onChange={(e) => setDeleteMemberPhoneInput(e.target.value)}
                              className="flex-1 px-3 py-2 rounded-xl text-xs border border-red-300 font-mono-num bg-white focus:outline-none focus:border-red-600"
                            />
                            <div className="flex items-center gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={
                                  busy ||
                                  (deleteMemberPhoneInput.trim() !== memberDetails.member.phone &&
                                    normalizeBdPhoneClient(deleteMemberPhoneInput) !== memberDetails.member.phone)
                                }
                                onClick={async () => {
                                  const rawTyped = deleteMemberPhoneInput.trim();
                                  const normalizedTyped = normalizeBdPhoneClient(rawTyped) || rawTyped;
                                  if (normalizedTyped !== memberDetails.member.phone) return;

                                  const deletedTargetId = memberDetails.member.id;
                                  const deletedTargetUid = memberDetails.member.firebase_uid || null;
                                  const deletedPhone = memberDetails.member.phone;
                                  const targetKey = deletedTargetUid || deletedTargetId;
                                  const deleteUrl = `/api/admin/members/${encodeURIComponent(
                                    String(targetKey)
                                  )}/delete`;

                                  const removeDeletedFromLocalList = () => {
                                    const isDeletedMatch = (m: UserProfile) =>
                                      m.phone !== deletedPhone &&
                                      String(m.id) !== String(deletedTargetId) &&
                                      (!deletedTargetUid || m.firebase_uid !== deletedTargetUid);
                                    setServerSearchedMembers((prev) =>
                                      Array.isArray(prev) ? prev.filter(isDeletedMatch) : prev
                                    );
                                    setOverview((prev: any) => {
                                      if (!prev || !Array.isArray(prev.members)) return prev;
                                      const nextMembers = prev.members.filter(isDeletedMatch);
                                      const nextTotal = Math.max(
                                        nextMembers.length,
                                        Number(prev.totalMembersCount || prev.stats?.totalMembers || nextMembers.length + 1) - 1
                                      );
                                      return {
                                        ...prev,
                                        members: nextMembers,
                                        totalMembersCount: nextTotal,
                                        stats: {
                                          ...(prev.stats || {}),
                                          totalMembers: nextTotal,
                                          activeMembers: Math.max(
                                            0,
                                            Number(prev.stats?.activeMembers || 0) -
                                              (memberDetails.member.status === 'active' ? 1 : 0)
                                          ),
                                          suspendedMembers: Math.max(
                                            0,
                                            Number(prev.stats?.suspendedMembers || 0) -
                                              (memberDetails.member.status === 'suspended' ? 1 : 0)
                                          ),
                                        },
                                      };
                                    });
                                  };

                                  if (isFirebaseDirectMode()) {
                                    const res = await adminAction(
                                      deleteUrl,
                                      'POST',
                                      { confirmPhone: normalizedTyped },
                                      'সদস্যের সমস্ত তথ্য পার্মানেন্টভাবে ডিলিট করা হয়েছে।'
                                    );
                                    if (res) {
                                      invalidateAdminMembersCache();
                                      removeDeletedFromLocalList();
                                      setDeleteMemberPhoneInput('');
                                      setConfirmDeleteMemberStep(false);
                                      setMemberDetails(null);
                                      await loadData(true);
                                    }
                                    return;
                                  }

                                  if (!auth.currentUser || !isFirebaseAdminSessionEmail(auth.currentUser.email)) {
                                    const errMsg =
                                      'সার্ভার ও Firebase Firestore উভয় জায়গায় স্থায়ীভাবে ডিলিট করতে অনুগ্রহ করে Firebase অ্যাডমিন সেশনসহ পুনরায় লগইন করুন।';
                                    setFirestoreSyncError(errMsg);
                                    notify(errMsg, 'err');
                                    return;
                                  }

                                  setBusy(true);
                                  try {
                                    const fsDel = await deleteMemberFromFirestoreByAdmin({
                                      firebaseUid: deletedTargetUid,
                                      phone: deletedPhone,
                                      referralCode: memberDetails.member.referral_code,
                                    });
                                    if (!fsDel.ok) {
                                      const fsErr =
                                        fsDel.error || 'Firebase Firestore থেকে সদস্য ডিলিট করা যায়নি।';
                                      setFirestoreSyncError(fsErr);
                                      notify(fsErr, 'err');
                                      return;
                                    }

                                    let sqlOk = false;
                                    try {
                                      await apiFetch(
                                        deleteUrl,
                                        {
                                          method: 'POST',
                                          body: JSON.stringify({ confirmPhone: normalizedTyped }),
                                        },
                                        getAdminToken() || undefined
                                      );
                                      sqlOk = true;
                                    } catch (srvErr: any) {
                                      if (srvErr?.status === 404) {
                                        // Firestore-only member already purged cleanly from Firestore
                                        sqlOk = true;
                                      } else {
                                        throw srvErr;
                                      }
                                    }

                                    if (sqlOk && fsDel.ok) {
                                      invalidateAdminMembersCache();
                                      setFirestoreSyncError('');
                                      removeDeletedFromLocalList();
                                      setDeleteMemberPhoneInput('');
                                      setConfirmDeleteMemberStep(false);
                                      setMemberDetails(null);
                                      notify('সদস্যের সমস্ত তথ্য সার্ভার ও Firebase থেকে চিরতরে ডিলিট করা হয়েছে।', 'ok');
                                      await loadData(true);
                                    }
                                  } catch (err: any) {
                                    notify(err.message || 'সদস্য ডিলিট করা যায়নি।', 'err');
                                  } finally {
                                    setBusy(false);
                                  }
                                }}
                                className="px-3.5 py-2 rounded-xl bg-red-700 hover:bg-red-800 disabled:opacity-50 text-white text-xs font-bold"
                              >
                                স্থায়ীভাবে ডিলিট নিশ্চিত করুন
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setConfirmDeleteMemberStep(false);
                                  setDeleteMemberPhoneInput('');
                                }}
                                className="px-3 py-2 rounded-xl bg-slate-200 hover:bg-slate-300 text-slate-800 text-xs font-bold"
                              >
                                বাতিল
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 3. LEGACY MEMBER MIGRATION (§21) */}
          {tab === 'migration' && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  adminAction(
                    '/api/admin/legacy-migrations/stage',
                    'POST',
                    {
                      ...legacyForm,
                      legacy_balance: Number(legacyForm.legacy_balance),
                      legacy_due: Number(legacyForm.legacy_due),
                      legacy_bonuses: Number(legacyForm.legacy_bonuses),
                    },
                    'পুরোনো সদস্যের তথ্য যাচাইয়ের জন্য সংরক্ষিত হয়েছে।'
                  );
                }}
                className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
              >
                <h2 className="font-bold text-base">পুরোনো সদস্য তথ্য যোগ (যাচাইপূর্বক স্থানান্তর)</h2>
                <p className="text-xs text-slate-500">
                  তথ্য স্থানান্তর সফল ও যাচাই নিশ্চিত না হওয়া পর্যন্ত পুরোনো রেকর্ড নিরাপদে সংরক্ষিত থাকে।
                </p>
                <input
                  type="text"
                  required
                  value={legacyForm.legacy_member_id}
                  onChange={(e) => setLegacyForm({ ...legacyForm, legacy_member_id: e.target.value })}
                  placeholder="পুরোনো সদস্য আইডি (যেমন: 200201)"
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm"
                />
                <input
                  type="text"
                  required
                  value={legacyForm.name}
                  onChange={(e) => setLegacyForm({ ...legacyForm, name: e.target.value })}
                  placeholder="সদস্যের নাম"
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm"
                />
                <input
                  type="tel"
                  required
                  value={legacyForm.phone}
                  onChange={(e) => setLegacyForm({ ...legacyForm, phone: e.target.value })}
                  placeholder="মোবাইল নম্বর (01XXXXXXXXX)"
                  className="w-full px-3.5 py-2 rounded-xl border border-slate-200 text-sm"
                />
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="text-[11px] text-slate-500">পুরোনো ব্যালেন্স</label>
                    <input
                      type="number"
                      value={legacyForm.legacy_balance}
                      onChange={(e) => setLegacyForm({ ...legacyForm, legacy_balance: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-slate-500">বৈধ পাওনা</label>
                    <input
                      type="number"
                      value={legacyForm.legacy_due}
                      onChange={(e) => setLegacyForm({ ...legacyForm, legacy_due: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] text-slate-500">পূর্ববর্তী বোনাস</label>
                    <input
                      type="number"
                      value={legacyForm.legacy_bonuses}
                      onChange={(e) => setLegacyForm({ ...legacyForm, legacy_bonuses: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm"
                >
                  তালিকায় সংরক্ষণ করুন
                </button>
              </form>

              <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-bold text-base">স্থানান্তর তালিকা ({legacyMigrations.length})</h2>
                  <input
                    type="text"
                    value={migTempPassword}
                    onChange={(e) => setMigTempPassword(e.target.value)}
                    placeholder="নতুন সদস্যের অস্থায়ী পাসওয়ার্ড (ঐচ্ছিক)"
                    className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs"
                  />
                </div>
                {legacyMigrations.length === 0 ? (
                  <p className="text-sm text-slate-500 py-8 text-center">
                    কোনো পুরোনো সদস্যের তথ্য এখনো যোগ করা হয়নি।
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 text-sm">
                    {legacyMigrations.map((lm) => (
                      <div key={lm.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p className="font-bold">
                            {lm.name} <span className="font-mono-num text-emerald-800">({lm.legacy_member_id})</span>
                          </p>
                          <p className="text-xs text-slate-500 font-mono-num">
                            {lm.phone} · ব্যালেন্স: {formatBdt(lm.legacy_balance)} + পাওনা: {formatBdt(lm.legacy_due)}
                          </p>
                        </div>
                        {lm.status === 'verified_migrated' ? (
                          <span className="text-xs font-bold text-emerald-700">যাচাইকৃত ও স্থানান্তরিত</span>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              adminAction(
                                `/api/admin/legacy-migrations/${lm.id}/verify-migrate`,
                                'POST',
                                { tempPassword: migTempPassword },
                                'সদস্যের তথ্য যাচাই ও নিরাপদে স্থানান্তর সম্পন্ন হয়েছে!'
                              )
                            }
                            className="px-3.5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold"
                          >
                            যাচাই ও স্থানান্তর করুন
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 4. PRODUCTS MANAGEMENT (Auto-updates Customer App) */}
          {tab === 'products' && (
            <div className="space-y-5">
              <form
                noValidate
                onSubmit={async (e) => {
                  e.preventDefault();
                  const cleanNameBn = newProd.name_bn.trim();
                  const cleanNameEn = newProd.name_en.trim();
                  const cleanOrigin = newProd.origin_country.trim();
                  const numPrice = Number(newProd.price);
                  if (!cleanNameBn || !cleanNameEn || !cleanOrigin) {
                    const errMsg = 'ব্যর্থ হয়েছে — বাংলা নাম, ইংরেজি নাম ও উৎপত্তির দেশ পূরণ করুন।';
                    setAdminFeedback({ scope: 'product-create', type: 'err', text: errMsg });
                    notify(errMsg, 'err');
                    return;
                  }
                  if (!Number.isFinite(numPrice) || numPrice < 1080 || numPrice > 134000) {
                    const errMsg = 'ব্যর্থ হয়েছে — পণ্যের মূল্য ৳১,০৮০ থেকে ৳১,৩৪,০০০-এর মধ্যে হতে হবে।';
                    setAdminFeedback({ scope: 'product-create', type: 'err', text: errMsg });
                    notify(errMsg, 'err');
                    return;
                  }
                  const selectedGroup = resolveProductGroupName(newProd.category);
                  const created = await adminAction(
                    '/api/admin/products',
                    'POST',
                    { ...newProd, category: selectedGroup },
                    'নতুন পণ্য যুক্ত হয়েছে এবং লোগোর উপরে সকল তথ্য স্বয়ংক্রিয়ভাবে প্রদর্শিত হচ্ছে।',
                    { actionKey: 'create-product', feedbackScope: 'product-create' }
                  );
                  if (!created) return;
                  setNewProd({
                    name_bn: '',
                    name_en: '',
                    origin_country: '',
                    category: selectedGroup,
                    description_bn: '',
                    weight_label: '১ কেজি',
                    price: '',
                    daily_return: '',
                    total_return: '',
                    cycle_days: '1',
                    max_per_user: '5',
                    invite_bonus: '120',
                    upload_bonus: '80',
                    tier_b_bonus: '',
                    tier_c_bonus: '',
                    tier_d_bonus: '',
                    logo_badge: '',
                    image_key: 'yubari_melon',
                    stock_qty: '20',
                    availability_status: 'available',
                    custom_image_url: '',
                  });
                }}
                className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
              >
                <h2 className="font-bold text-base flex items-center gap-2">
                  <Plus className="w-4 h-4 text-emerald-700" />
                  নতুন ফল / পণ্য যোগ করুন (লোগোর উপরে অটো-লেখা ও বোনাসসহ)
                </h2>
                <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="font-bold text-slate-800">পণ্যের নামের অপশন (গ্রুপ নির্বাচন বা নতুন নাম যোগ করুন) *</label>
                    <span className="text-[11px] text-slate-500">
                      মোট নাম: {getOrderedProductGroupNames(products, customProductGroups).length}টি
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <select
                        value={resolveProductGroupName(newProd.category)}
                        onChange={(e) => setNewProd({ ...newProd, category: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-900"
                      >
                        {getOrderedProductGroupNames(products, customProductGroups).map((groupName) => (
                          <option key={groupName} value={groupName}>
                            {groupName}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        maxLength={80}
                        placeholder="নতুন পণ্যের নাম লিখুন (যেমন: স্পেশাল অফার)"
                        value={newGroupNameInput}
                        onChange={(e) => setNewGroupNameInput(e.target.value)}
                        className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const added = addCustomProductGroupName(newGroupNameInput);
                          if (added) {
                            setNewProd((prev) => ({ ...prev, category: added }));
                            setNewGroupNameInput('');
                          }
                        }}
                        className="px-3.5 py-2 rounded-xl bg-[#0A0A0C] hover:bg-slate-800 text-white text-xs font-bold whitespace-nowrap shrink-0"
                      >
                        + নাম যোগ করুন
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {getOrderedProductGroupNames(products, customProductGroups).map((groupName) => {
                      const active = resolveProductGroupName(newProd.category) === groupName;
                      const count = products.filter((p) => resolveProductGroupName(p) === groupName).length;
                      return (
                        <button
                          key={groupName}
                          type="button"
                          onClick={() => setNewProd({ ...newProd, category: groupName })}
                          className={`px-3 py-1 rounded-full text-[11px] font-bold transition-colors ${
                            active
                              ? 'bg-[#C8102E] text-white'
                              : 'bg-white border border-slate-200 text-slate-700 hover:border-slate-300'
                          }`}
                        >
                          {groupName} ({count})
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">বাংলা নাম *</label>
                    <input
                      required
                      placeholder="যেমন: জাপানি রয়্যাল আপেল"
                      value={newProd.name_bn}
                      onChange={(e) => setNewProd({ ...newProd, name_bn: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">ইংরেজি নাম *</label>
                    <input
                      required
                      placeholder="Royal Apple"
                      value={newProd.name_en}
                      onChange={(e) => setNewProd({ ...newProd, name_en: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">উৎপত্তির দেশ *</label>
                    <input
                      required
                      placeholder="জাপান"
                      value={newProd.origin_country}
                      onChange={(e) => setNewProd({ ...newProd, origin_country: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">
                      পণ্যের দাম (৳১,০৮০ – ৳১,৩৪,০০০) *
                    </label>
                    <input
                      required
                      type="number"
                      min={1080}
                      max={134000}
                      placeholder="1080"
                      value={newProd.price}
                      onChange={(e) => setNewProd({ ...newProd, price: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">মেয়াদ (দিন)</label>
                    <input
                      type="number"
                      min={1}
                      value={newProd.cycle_days}
                      onChange={(e) => setNewProd({ ...newProd, cycle_days: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">কত টাকা পাবে (প্রতি ২৪ ঘণ্টা ৳)</label>
                    <input
                      type="number"
                      placeholder="1150"
                      value={newProd.daily_return}
                      onChange={(e) => setNewProd({ ...newProd, daily_return: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">মোট কত টাকা পাবে (৳)</label>
                    <input
                      type="number"
                      placeholder="স্বয়ংক্রিয় বা ম্যানুয়াল লিখুন"
                      value={newProd.total_return}
                      onChange={(e) => setNewProd({ ...newProd, total_return: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">একজন কয়টা কিনতে পারবে</label>
                    <input
                      type="number"
                      min={1}
                      value={newProd.max_per_user}
                      onChange={(e) => setNewProd({ ...newProd, max_per_user: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">পণ্যভিত্তিক আমন্ত্রণ বোনাস (৳)</label>
                    <input
                      type="number"
                      min={0}
                      value={newProd.invite_bonus}
                      onChange={(e) => setNewProd({ ...newProd, invite_bonus: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">পণ্যভিত্তিক আপলোড বোনাস (৳)</label>
                    <input
                      type="number"
                      min={0}
                      value={newProd.upload_bonus}
                      onChange={(e) => setNewProd({ ...newProd, upload_bonus: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">আলাদা লোগো নির্বাচন করুন</label>
                    <select
                      value={newProd.image_key}
                      onChange={(e) => setNewProd({ ...newProd, image_key: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                    >
                      {FRUIT_LOGO_OPTIONS.map((opt) => (
                        <option key={opt.key} value={opt.key}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">লোগোর উপরে লেখা ব্যাজ</label>
                    <input
                      placeholder="যেমন: হট অফার / নতুন ফল"
                      value={newProd.logo_badge}
                      onChange={(e) => setNewProd({ ...newProd, logo_badge: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">ওজন / প্যাক</label>
                    <input
                      placeholder="১ কেজি"
                      value={newProd.weight_label}
                      onChange={(e) => setNewProd({ ...newProd, weight_label: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">মজুত সংখ্যা</label>
                    <input
                      type="number"
                      value={newProd.stock_qty}
                      onChange={(e) => setNewProd({ ...newProd, stock_qty: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">নিজস্ব ছবির লিংক (ঐচ্ছিক)</label>
                    <input
                      placeholder="https://..."
                      value={newProd.custom_image_url}
                      onChange={(e) => setNewProd({ ...newProd, custom_image_url: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                </div>
                <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                    <span className="font-bold text-emerald-950">পণ্যভিত্তিক B, C, D বোনাস (৳)</span>
                    <span className="text-[11px] text-slate-600">ফাঁকা রাখলে আগের % নিয়ম চলবে</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">B বোনাস (৳)</label>
                      <input
                        type="number"
                        min={0}
                        max={1000000}
                        step="0.01"
                        placeholder="ফাঁকা রাখলে % নিয়ম"
                        value={newProd.tier_b_bonus}
                        onChange={(e) => setNewProd({ ...newProd, tier_b_bonus: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">C বোনাস (৳)</label>
                      <input
                        type="number"
                        min={0}
                        max={1000000}
                        step="0.01"
                        placeholder="ফাঁকা রাখলে % নিয়ম"
                        value={newProd.tier_c_bonus}
                        onChange={(e) => setNewProd({ ...newProd, tier_c_bonus: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-mono-num"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">D বোনাস (৳)</label>
                      <input
                        type="number"
                        min={0}
                        max={1000000}
                        step="0.01"
                        placeholder="ফাঁকা রাখলে % নিয়ম"
                        value={newProd.tier_d_bonus}
                        onChange={(e) => setNewProd({ ...newProd, tier_d_bonus: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-mono-num"
                      />
                    </div>
                  </div>
                </div>
                <textarea
                  placeholder="পণ্যের বিবরণ"
                  value={newProd.description_bn}
                  onChange={(e) => setNewProd({ ...newProd, description_bn: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  rows={2}
                />
                {(() => {
                  const d = Number(newProd.daily_return || 0);
                  const days = Math.max(1, Number(newProd.cycle_days || 1));
                  const tot = Number(newProd.total_return || 0) > 0 ? Number(newProd.total_return) : d * days;
                  const bPct = Number(overview?.settings?.referral_tier_b_percent ?? 9);
                  const cPct = Number(overview?.settings?.referral_tier_c_percent ?? 6);
                  const dPct = Number(overview?.settings?.referral_tier_d_percent ?? 3);
                  const parseFix = (v: unknown): number | null => {
                    const s = String(v ?? '').trim();
                    if (s === '') return null;
                    const n = Number(s);
                    return Number.isFinite(n) && n >= 0 ? n : null;
                  };
                  const bFix = parseFix(newProd.tier_b_bonus) ?? parseFix(overview?.settings?.referral_tier_b_amount);
                  const cFix = parseFix(newProd.tier_c_bonus) ?? parseFix(overview?.settings?.referral_tier_c_amount);
                  const dFix = parseFix(newProd.tier_d_bonus) ?? parseFix(overview?.settings?.referral_tier_d_amount);
                  const basis = overview?.settings?.referral_bonus_basis || 'daily_return';
                  const baseVal = basis === 'product_price' ? Number(newProd.price || 0) : tot;
                  return baseVal > 0 ? (
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-slate-800">
                        স্বয়ংক্রিয় হিসাব: মোট রিটার্ন {formatBdt(tot)} ({days} দিন × {formatBdt(d)})
                      </span>
                      <span className="font-mono-num font-bold text-emerald-800">
                        B {bFix !== null ? formatBdt(bFix) : `${bPct}% (${formatBdt((baseVal * bPct) / 100)})`} · C {cFix !== null ? formatBdt(cFix) : `${cPct}% (${formatBdt((baseVal * cPct) / 100)})`} · D {dFix !== null ? formatBdt(dFix) : `${dPct}% (${formatBdt((baseVal * dPct) / 100)})`}
                      </span>
                    </div>
                  ) : null;
                })()}
                {adminFeedback?.scope === 'product-create' && (
                  <div
                    role="alert"
                    className={`p-3 rounded-xl border text-xs font-bold ${
                      adminFeedback.type === 'ok'
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                        : 'bg-red-50 border-red-300 text-red-700'
                    }`}
                  >
                    {adminFeedback.text}
                  </div>
                )}
                <button
                  type="submit"
                  disabled={busy}
                  className="px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white font-bold text-sm"
                >
                  {busyActionKey === 'create-product' ? 'প্রকাশ হচ্ছে, অপেক্ষা করুন...' : 'নতুন পণ্য প্রকাশ করুন'}
                </button>
              </form>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <h2 className="font-bold text-base">পণ্য তালিকা ({products.length})</h2>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs sm:text-sm text-left">
                    <thead className="text-xs text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="py-2 pr-3">লোগো ও নাম</th>
                        <th className="py-2 pr-3">মেয়াদ ও সীমা</th>
                        <th className="py-2 pr-3">দাম / দৈনিক / মোট</th>
                        <th className="py-2 pr-3">আমন্ত্রণ ও আপগ্রেড বোনাস</th>
                        <th className="py-2">নিয়ন্ত্রণ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {products.map((p) => (
                        <tr key={p.id}>
                          <td className="py-2.5 pr-3">
                            <div className="flex items-center gap-2.5">
                              <FruitVisual
                                imageKey={p.image_key}
                                customImageUrl={p.custom_image_url}
                                nameBn={p.name_bn}
                                className="w-10 h-10 rounded-xl"
                              />
                              <div>
                                <p className="font-bold">{p.name_bn}</p>
                                <p className="text-xs text-slate-500">{p.logo_badge || p.name_en}</p>
                                <span className="inline-block mt-0.5 px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[10px] font-bold">
                                  {resolveProductGroupName(p.category)}
                                </span>
                              </div>
                            </div>
                          </td>
                          <td className="py-2.5 pr-3 text-xs font-mono-num">
                            <p>{p.cycle_days || 1} দিন মেয়াদ</p>
                            <p className="text-slate-500">সর্বোচ্চ {p.max_per_user || 5}টি · স্টক {p.stock_qty}</p>
                          </td>
                          <td className="py-2.5 pr-3 font-mono-num text-xs">
                            <p className="font-bold">দাম: {formatBdt(p.price)}</p>
                            <p className="text-emerald-700">দৈনিক: {formatBdt(p.daily_return)}</p>
                            <p className="text-emerald-900 font-semibold">
                              মোট: {formatBdt(p.total_return || p.daily_return * (p.cycle_days || 1))}
                            </p>
                          </td>
                          <td className="py-2.5 pr-3 font-mono-num text-xs">
                            <p className="text-orange-600">আমন্ত্রণ: {formatBdt(p.invite_bonus || 0)}</p>
                            <p className="text-emerald-700">আপগ্রেড: {formatBdt(p.upload_bonus || 0)}</p>
                            {(p.tier_b_bonus != null || p.tier_c_bonus != null || p.tier_d_bonus != null) ? (
                              <p className="text-indigo-700 font-semibold mt-0.5">
                                B: {p.tier_b_bonus != null ? formatBdt(p.tier_b_bonus) : '%'} · C: {p.tier_c_bonus != null ? formatBdt(p.tier_c_bonus) : '%'} · D: {p.tier_d_bonus != null ? formatBdt(p.tier_d_bonus) : '%'}
                              </p>
                            ) : (
                              <p className="text-slate-400 mt-0.5">B/C/D: % নিয়ম</p>
                            )}
                          </td>
                          <td className="py-2.5 flex flex-wrap gap-2">
                            {(() => {
                              const prodKey = encodeURIComponent(p.slug || String(p.id));
                              const isProdActive = normalizeProductActiveFlag(p) === 1;
                              return (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setAdminFeedback(null);
                                      setEditingProduct({ ...p });
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-slate-100 text-slate-800 text-xs font-bold"
                                  >
                                    সম্পাদনা
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      adminAction(
                                        `/api/admin/products/${prodKey}`,
                                        'PATCH',
                                        { is_active: isProdActive ? 0 : 1 },
                                        isProdActive
                                          ? `${p.name_bn} পণ্যটি বন্ধ করা হয়েছে।`
                                          : `${p.name_bn} পণ্যটি সচল করা হয়েছে।`,
                                        { actionKey: `prod-toggle-${p.slug || p.id}` }
                                      )
                                    }
                                    className={`px-2.5 py-1 rounded-lg text-xs font-bold disabled:opacity-60 ${
                                      isProdActive
                                        ? 'bg-emerald-100 text-emerald-800'
                                        : 'bg-red-100 text-red-700'
                                    }`}
                                  >
                                    {busyActionKey === `prod-toggle-${p.slug || p.id}`
                                      ? 'অপেক্ষা করুন...'
                                      : isProdActive
                                      ? 'চালু (বন্ধ করুন)'
                                      : 'বন্ধ (চালু করুন)'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={async () => {
                                      const delRes = await adminAction(
                                        `/api/admin/products/${prodKey}`,
                                        'DELETE',
                                        undefined,
                                        'পণ্য অপসারণ সম্পন্ন হয়েছে (গ্রাহক অ্যাপে স্বয়ংক্রিয়ভাবে আপডেট)।',
                                        { actionKey: `prod-del-${p.slug || p.id}` }
                                      );
                                      if (delRes?.deleted) {
                                        deleteProductFromFirestore(delRes.productSlug || p.slug).catch(() => {});
                                      }
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-red-600 disabled:opacity-50 text-white text-xs font-bold"
                                  >
                                    {busyActionKey === `prod-del-${p.slug || p.id}` ? 'অপেক্ষা করুন...' : 'মুছুন'}
                                  </button>
                                </>
                              );
                            })()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {editingProduct && (
                <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
                  <div className="bg-white rounded-3xl p-6 w-full max-w-2xl max-h-[90vh] overflow-y-auto space-y-3">
                    <h3 className="font-bold text-base">পণ্য সম্পাদনা: {editingProduct.name_bn}</h3>
                    <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
                      <label className="block font-bold text-slate-700">পণ্যের নামের অপশন (গ্রুপ)</label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <select
                          value={resolveProductGroupName(editingProduct)}
                          onChange={(e) =>
                            setEditingProduct({ ...editingProduct, category: e.target.value })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm font-semibold"
                        >
                          {getOrderedProductGroupNames(products, customProductGroups).map((groupName) => (
                            <option key={groupName} value={groupName}>
                              {groupName}
                            </option>
                          ))}
                        </select>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            maxLength={80}
                            placeholder="নতুন পণ্যের নাম লিখুন"
                            value={editGroupNameInput}
                            onChange={(e) => setEditGroupNameInput(e.target.value)}
                            className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 bg-white text-sm"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const added = addCustomProductGroupName(editGroupNameInput);
                              if (added) {
                                setEditingProduct({ ...editingProduct, category: added });
                                setEditGroupNameInput('');
                              }
                            }}
                            className="px-3 py-2 rounded-xl bg-[#0A0A0C] text-white text-xs font-bold whitespace-nowrap shrink-0"
                          >
                            + যোগ করুন
                          </button>
                        </div>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">বাংলা নাম</label>
                        <input
                          value={editingProduct.name_bn}
                          onChange={(e) => setEditingProduct({ ...editingProduct, name_bn: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">লোগোর উপরে লেখা</label>
                        <input
                          value={editingProduct.logo_badge || ''}
                          onChange={(e) => setEditingProduct({ ...editingProduct, logo_badge: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">
                          পণ্যের দাম (৳১,০৮০ – ৳১,৩৪,০০০)
                        </label>
                        <input
                          type="number"
                          min={1080}
                          max={134000}
                          value={editingProduct.price}
                          onChange={(e) =>
                            setEditingProduct({ ...editingProduct, price: Number(e.target.value) })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">মেয়াদ (দিন)</label>
                        <input
                          type="number"
                          min={1}
                          value={editingProduct.cycle_days || 1}
                          onChange={(e) =>
                            setEditingProduct({ ...editingProduct, cycle_days: Number(e.target.value) })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">কত টাকা পাবে (প্রতি ২৪ ঘণ্টা ৳)</label>
                        <input
                          type="number"
                          value={editingProduct.daily_return}
                          onChange={(e) =>
                            setEditingProduct({ ...editingProduct, daily_return: Number(e.target.value) })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">মোট কত টাকা পাবে (৳)</label>
                        <input
                          type="number"
                          value={editingProduct.total_return || 0}
                          onChange={(e) =>
                            setEditingProduct({ ...editingProduct, total_return: Number(e.target.value) })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">প্রতি সদস্য কয়টা কিনতে পারবে</label>
                        <input
                          type="number"
                          min={1}
                          value={editingProduct.max_per_user || 5}
                          onChange={(e) =>
                            setEditingProduct({ ...editingProduct, max_per_user: Number(e.target.value) })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">মজুত সংখ্যা</label>
                        <input
                          type="number"
                          value={editingProduct.stock_qty}
                          onChange={(e) =>
                            setEditingProduct({ ...editingProduct, stock_qty: Number(e.target.value) })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">আমন্ত্রণ বোনাস (৳)</label>
                        <input
                          type="number"
                          min={0}
                          value={editingProduct.invite_bonus || 0}
                          onChange={(e) =>
                            setEditingProduct({ ...editingProduct, invite_bonus: Number(e.target.value) })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">আপগ্রেড বোনাস (২য় পণ্য থেকে, ৳)</label>
                        <input
                          type="number"
                          min={0}
                          value={editingProduct.upload_bonus || 0}
                          onChange={(e) =>
                            setEditingProduct({ ...editingProduct, upload_bonus: Number(e.target.value) })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono-num"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">লোগো স্টাইল</label>
                        <select
                          value={editingProduct.image_key}
                          onChange={(e) => setEditingProduct({ ...editingProduct, image_key: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                        >
                          {FRUIT_LOGO_OPTIONS.map((opt) => (
                            <option key={opt.key} value={opt.key}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">নিজস্ব ছবির লিংক</label>
                        <input
                          value={editingProduct.custom_image_url || ''}
                          onChange={(e) =>
                            setEditingProduct({ ...editingProduct, custom_image_url: e.target.value })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                        />
                      </div>
                    </div>
                    <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                        <span className="font-bold text-emerald-950">পণ্যভিত্তিক B, C, D বোনাস (৳)</span>
                        <span className="text-[11px] text-slate-600">ফাঁকা রাখলে আগের % নিয়ম চলবে</span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                        <div>
                          <label className="block font-semibold text-slate-700 mb-1">B বোনাস (৳)</label>
                          <input
                            type="number"
                            min={0}
                            max={1000000}
                            step="0.01"
                            placeholder="ফাঁকা রাখলে % নিয়ম"
                            value={editingProduct.tier_b_bonus ?? ''}
                            onChange={(e) =>
                              setEditingProduct({
                                ...editingProduct,
                                tier_b_bonus: e.target.value === '' ? null : Number(e.target.value),
                              })
                            }
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-mono-num"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-slate-700 mb-1">C বোনাস (৳)</label>
                          <input
                            type="number"
                            min={0}
                            max={1000000}
                            step="0.01"
                            placeholder="ফাঁকা রাখলে % নিয়ম"
                            value={editingProduct.tier_c_bonus ?? ''}
                            onChange={(e) =>
                              setEditingProduct({
                                ...editingProduct,
                                tier_c_bonus: e.target.value === '' ? null : Number(e.target.value),
                              })
                            }
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-mono-num"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-slate-700 mb-1">D বোনাস (৳)</label>
                          <input
                            type="number"
                            min={0}
                            max={1000000}
                            step="0.01"
                            placeholder="ফাঁকা রাখলে % নিয়ম"
                            value={editingProduct.tier_d_bonus ?? ''}
                            onChange={(e) =>
                              setEditingProduct({
                                ...editingProduct,
                                tier_d_bonus: e.target.value === '' ? null : Number(e.target.value),
                              })
                            }
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-sm font-mono-num"
                          />
                        </div>
                      </div>
                    </div>
                    <textarea
                      value={editingProduct.description_bn}
                      onChange={(e) =>
                        setEditingProduct({ ...editingProduct, description_bn: e.target.value })
                      }
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      rows={3}
                    />
                    {adminFeedback?.scope === 'product-edit' && (
                      <div
                        role="alert"
                        className={`p-3 rounded-xl border text-xs font-bold ${
                          adminFeedback.type === 'ok'
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                            : 'bg-red-50 border-red-300 text-red-700'
                        }`}
                      >
                        {adminFeedback.text}
                      </div>
                    )}
                    <div className="flex gap-2 justify-end">
                      <button
                        type="button"
                        onClick={() => setEditingProduct(null)}
                        className="px-4 py-2 rounded-xl bg-slate-100 text-sm font-semibold"
                      >
                        বাতিল
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          const updated = await adminAction(
                            `/api/admin/products/${encodeURIComponent(editingProduct.slug || String(editingProduct.id))}`,
                            'PATCH',
                            {
                              ...editingProduct,
                              category: resolveProductGroupName(editingProduct),
                              tier_b_bonus: editingProduct.tier_b_bonus ?? null,
                              tier_c_bonus: editingProduct.tier_c_bonus ?? null,
                              tier_d_bonus: editingProduct.tier_d_bonus ?? null,
                            },
                            'পণ্য তথ্য আপডেট ও গ্রাহক অ্যাপে সাথে সাথে কার্যকর হয়েছে।',
                            { actionKey: 'prod-save', feedbackScope: 'product-edit' }
                          );
                          if (updated) {
                            setEditingProduct(null);
                          }
                        }}
                        className="px-4 py-2 rounded-xl bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold"
                      >
                        {busyActionKey === 'prod-save' ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 5. ORDERS & 24+24H CONTROL */}
          {tab === 'orders' && (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
              <h2 className="font-bold text-base">সকল অর্ডার ও ২৪+২৪ ঘণ্টার নিয়ন্ত্রণ ({orders.length})</h2>
              <div className="overflow-x-auto">
                <table className="w-full text-xs sm:text-sm text-left">
                  <thead className="text-xs text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="py-2 pr-3">অর্ডার নম্বর</th>
                      <th className="py-2 pr-3">সদস্য ও পণ্য</th>
                      <th className="py-2 pr-3">মূল্য ও বোনাস</th>
                      <th className="py-2 pr-3">অবস্থা</th>
                      <th className="py-2">কার্যক্রম</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {orders.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-6 text-center text-slate-500">
                          কোনো অর্ডার নেই।
                        </td>
                      </tr>
                    ) : (
                      orders.map((o) => (
                        <tr key={o.id}>
                          <td className="py-2.5 pr-3 font-mono-num text-xs">{o.order_number}</td>
                          <td className="py-2.5 pr-3">
                            <p className="font-semibold">
                              {o.member_name} ({o.member_code})
                            </p>
                            <p className="text-xs text-slate-500">
                              {o.product_name_bn} × {o.quantity}
                            </p>
                          </td>
                          <td className="py-2.5 pr-3 font-mono-num">
                            <p>{formatBdt(o.total_amount)}</p>
                            <p className="text-xs text-orange-600">
                              বোনাস: {formatBdt(o.product_bonus_amount)}
                            </p>
                          </td>
                          <td className="py-2.5 pr-3 text-xs font-bold">{o.status}</td>
                          <td className="py-2.5 flex flex-wrap gap-2">
                            {o.status === 'waiting_24h' && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  adminAction(
                                    `/api/admin/orders/${o.id}/advance-window`,
                                    'POST',
                                    undefined,
                                    'অর্ডারটি দ্বিতীয় ২৪ ঘণ্টার গ্রহণ পর্যায়ে উন্নীত হয়েছে।',
                                    { actionKey: `ord-adv-${o.id}` }
                                  )
                                }
                                className="px-2.5 py-1 rounded-lg bg-amber-100 disabled:opacity-60 text-amber-900 text-xs font-bold inline-flex items-center gap-1"
                              >
                                <Clock className="w-3 h-3" />
                                {busyActionKey === `ord-adv-${o.id}` ? 'অপেক্ষা করুন...' : '২৪ ঘণ্টা পূর্ণ করুন'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setEditingOrder({ ...o })}
                              className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold"
                            >
                              সম্পাদনা / অবস্থা
                            </button>
                            {['waiting_24h', 'claim_window_open', 'paused'].includes(o.status) && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  adminAction(
                                    `/api/admin/orders/${o.id}`,
                                    'PATCH',
                                    { status: o.status === 'paused' ? 'waiting_24h' : 'paused' },
                                    o.status === 'paused'
                                      ? 'অর্ডার পুনরায় চালু হয়েছে।'
                                      : 'অর্ডার সাময়িক বিরতিতে রাখা হয়েছে।',
                                    { actionKey: `ord-pause-${o.id}` }
                                  )
                                }
                                className="px-2.5 py-1 rounded-lg bg-blue-100 disabled:opacity-60 text-blue-900 text-xs font-bold"
                              >
                                {busyActionKey === `ord-pause-${o.id}`
                                  ? 'অপেক্ষা করুন...'
                                  : o.status === 'paused'
                                  ? 'চালু করুন'
                                  : 'বিরতি'}
                              </button>
                            )}
                            {!['cancelled', 'refunded'].includes(o.status) && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  adminAction(
                                    `/api/admin/orders/${o.id}/cancel-refund`,
                                    'POST',
                                    { reason: 'অ্যাডমিন কর্তৃক বাতিল ও সমন্বয়' },
                                    'অর্ডার ফেরত ও পণ্য বোনাস সমন্বয় করা হয়েছে।',
                                    { actionKey: `ord-refund-${o.id}` }
                                  )
                                }
                                className="px-2.5 py-1 rounded-lg bg-red-100 disabled:opacity-60 text-red-700 text-xs font-bold"
                              >
                                {busyActionKey === `ord-refund-${o.id}` ? 'অপেক্ষা করুন...' : 'ফেরত ও বোনাস সমন্বয়'}
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {editingOrder && (
                <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
                  <div className="bg-white rounded-3xl p-6 w-full max-w-md space-y-3">
                    <h3 className="font-bold text-base">অর্ডার সম্পাদনা ({editingOrder.order_number})</h3>
                    <div className="grid grid-cols-1 gap-3 text-xs">
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">অবস্থা (Status)</label>
                        <select
                          value={editingOrder.status}
                          onChange={(e) =>
                            setEditingOrder({ ...editingOrder, status: e.target.value as any })
                          }
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                        >
                          <option value="waiting_24h">waiting_24h (অপেক্ষমাণ)</option>
                          <option value="claim_window_open">claim_window_open (দাবি খোলা)</option>
                          <option value="paused">paused (বিরতি)</option>
                          <option value="completed">completed (সম্পন্ন)</option>
                          <option value="cancelled">cancelled (বাতিল)</option>
                        </select>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block font-semibold text-slate-600 mb-1">দৈনিক প্রদান (৳)</label>
                          <input
                            type="number"
                            value={editingOrder.daily_payout_amount}
                            onChange={(e) =>
                              setEditingOrder({
                                ...editingOrder,
                                daily_payout_amount: Number(e.target.value),
                              })
                            }
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-sm"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-slate-600 mb-1">মোট দিন (মেয়াদ)</label>
                          <input
                            type="number"
                            min={1}
                            value={editingOrder.total_days}
                            onChange={(e) =>
                              setEditingOrder({
                                ...editingOrder,
                                total_days: Number(e.target.value),
                              })
                            }
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-sm"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">মন্তব্য / নোট</label>
                        <input
                          value={editingOrder.notes || ''}
                          onChange={(e) => setEditingOrder({ ...editingOrder, notes: e.target.value })}
                          placeholder="অ্যাডমিন নোট..."
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                        />
                      </div>
                    </div>
                    <div className="flex justify-end gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => setEditingOrder(null)}
                        className="px-4 py-2 rounded-xl bg-slate-100 text-sm font-semibold"
                      >
                        বাতিল
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          const res = await adminAction(
                            `/api/admin/orders/${editingOrder.id}`,
                            'PATCH',
                            {
                              status: editingOrder.status,
                              daily_payout_amount: editingOrder.daily_payout_amount,
                              total_days: editingOrder.total_days,
                              notes: editingOrder.notes,
                            },
                            'অর্ডার তথ্য সফলভাবে আপডেট হয়েছে।',
                            { actionKey: 'ord-save' }
                          );
                          if (res) setEditingOrder(null);
                        }}
                        className="px-4 py-2 rounded-xl bg-emerald-700 disabled:opacity-60 text-white text-sm font-bold"
                      >
                        {busyActionKey === 'ord-save' ? 'সংরক্ষণ হচ্ছে...' : 'সংরক্ষণ'}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 6. PAYMENTS & OTP VERIFICATION */}
          {tab === 'payments_otp' && (
            <div className="space-y-6">
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-bold text-sm text-emerald-950">
                    বিকাশ (bKash) ও নগদ (Nagad) নম্বর ব্যবস্থাপনা
                  </p>
                  <p className="text-xs text-slate-600">
                    এখান থেকেই সরাসরি বিকাশ ও নগদ নম্বর যোগ, চালু, বন্ধ ও ডিলিট করুন।
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setTab('settings_notices');
                    setTimeout(() => {
                      document.getElementById('payment-channels-manager')?.scrollIntoView({
                        behavior: 'smooth',
                      });
                    }, 80);
                  }}
                  className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shrink-0"
                >
                  বিকাশ ও নগদ নম্বর নিয়ন্ত্রণ করুন →
                </button>
              </div>
              {/* Topups */}
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <h2 className="font-bold text-base">টপ-আপ যাচাই তালিকা ({topups.length})</h2>
                {adminFeedback?.scope === 'topups' && (
                  <div
                    role="status"
                    className={`p-3 rounded-xl border text-xs font-bold flex items-start gap-2 ${
                      adminFeedback.type === 'ok'
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                        : 'bg-red-50 border-red-300 text-[#C8102E]'
                    }`}
                  >
                    {adminFeedback.type === 'ok' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    )}
                    <span>{adminFeedback.text}</span>
                  </div>
                )}
                {topups.length === 0 ? (
                  <p className="text-xs text-slate-500">কোনো টপ-আপ অনুরোধ নেই।</p>
                ) : (
                  <div className="divide-y divide-slate-100 text-[11px] leading-snug">
                    {topups.map((t) => {
                      const useFirestoreTopup = isFirebaseDirectMode() || Boolean(t._firestoreOnly);
                      const verifyTargetId = t.request_number || t.id;
                      const approveActionKey = `topup-approve-${verifyTargetId}`;
                      const isApproving = busyActionKey === approveActionKey;
                      const rawChannel = String(t.channel || t.method || 'bkash').toLowerCase();
                      const channelBn = rawChannel === 'nagad' ? 'নগদ' : 'বিকাশ';
                      const topupNumber = t.wallet_number || t.target_number || 'সক্রিয় নম্বর';
                      return (
                        <div
                          key={t.request_number || t.id}
                          className="py-2.5 flex flex-wrap items-start justify-between gap-2.5"
                        >
                          <div className="flex items-start gap-2.5 min-w-0">
                            {t.screenshot_url ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setAdminFeedback(null);
                                  setPreviewTopupModal(t);
                                }}
                                className="shrink-0 rounded-xl overflow-hidden border border-slate-200 hover:border-emerald-600 transition-colors bg-slate-50"
                                title="পেমেন্ট স্ক্রিনশট বড় করে দেখুন"
                              >
                                <img
                                  src={t.screenshot_url}
                                  alt={`TrxID ${t.trx_id} স্ক্রিনশট`}
                                  className="w-14 h-14 object-cover"
                                />
                              </button>
                            ) : (
                              <div className="w-14 h-14 rounded-xl border border-dashed border-slate-300 bg-slate-50 flex flex-col items-center justify-center text-[10px] text-slate-400 shrink-0 px-1 text-center">
                                <ImageIcon className="w-4 h-4 mb-0.5 text-slate-300" />
                                <span>ছবি নেই</span>
                              </div>
                            )}
                            <div className="min-w-0 space-y-0.5">
                              <p className="text-[13px] font-bold text-slate-900 leading-tight">
                                {t.member_name || 'সদস্য'}{' '}
                                <span className="text-[11px] font-semibold font-mono-num text-slate-500">
                                  ({t.member_code || 'FRV-200001'})
                                </span>
                              </p>
                              <p className="text-[11px] text-slate-600 font-mono-num">
                                <span className="text-slate-500">অর্ডার নম্বর:</span> {t.request_number || t.id}
                              </p>
                              <p className="text-[11px] text-slate-700 font-mono-num">
                                <span className="text-slate-500">{channelBn} নম্বর:</span> {topupNumber}
                              </p>
                              <p className="text-[11px] text-slate-700 font-mono-num">
                                <span className="text-slate-500">TrxID:</span> {t.trx_id || '—'}
                              </p>
                              <p className="text-[11px] font-bold text-slate-900 font-mono-num">
                                <span className="font-normal text-slate-500">টাকার পরিমাণ:</span> {formatBdt(t.amount)}
                              </p>
                              <p className="text-[11px] text-slate-500 font-mono-num">
                                <span>তারিখ ও সময়:</span> {formatDateTimeBn(t.created_at)}
                              </p>
                              <p className="text-[11px] font-semibold">
                                <span className="text-slate-500 font-normal">অবস্থা:</span>{' '}
                                {t.status === 'pending' ? (
                                  <span className="text-amber-700 font-bold">অপেক্ষমাণ</span>
                                ) : t.status === 'approved' ? (
                                  <span className="text-emerald-700 font-bold">Success</span>
                                ) : (
                                  <span className="text-red-700 font-bold">বাতিল</span>
                                )}
                              </p>
                              {t.screenshot_url && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAdminFeedback(null);
                                    setPreviewTopupModal(t);
                                  }}
                                  className="pt-0.5 inline-flex items-center gap-1 text-[11px] font-bold text-[#0F764A] hover:underline"
                                >
                                  <Eye className="w-3.5 h-3.5" /> স্ক্রিনশট দেখুন
                                </button>
                              )}
                              {t.status === 'rejected' && t.admin_note && (
                                <p className="text-[11px] text-red-700 font-semibold">কারণ: {t.admin_note}</p>
                              )}
                            </div>
                          </div>
                          {t.status === 'pending' ? (
                            <div className="flex gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  adminAction(
                                    `/api/admin/topups/${encodeURIComponent(String(verifyTargetId))}/verify`,
                                    'POST',
                                    {
                                      decision: 'approved',
                                    },
                                    'টপ-আপ অনুমোদন ও ব্যালেন্স যোগ সম্পন্ন হয়েছে।',
                                    {
                                      firestoreOnly: useFirestoreTopup,
                                      actionKey: approveActionKey,
                                      feedbackScope: 'topups',
                                    }
                                  )
                                }
                                className="px-3 py-1.5 rounded-lg bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1"
                              >
                                {isApproving ? (
                                  <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    <span>অপেক্ষা করুন...</span>
                                  </>
                                ) : (
                                  <>
                                    <CheckCircle2 className="w-3.5 h-3.5" />
                                    <span>অনুমোদন</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setAdminFeedback(null);
                                  setRejectionModal({
                                    type: 'topup',
                                    id: verifyTargetId,
                                    requestNumber: t.request_number,
                                    memberName: t.member_name,
                                    amount: t.amount,
                                    firestoreOnly: useFirestoreTopup,
                                  });
                                  setRejectionReason('');
                                }}
                                className="px-3 py-1.5 rounded-lg bg-red-600 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1"
                              >
                                <XCircle className="w-3.5 h-3.5" /> বাতিল
                              </button>
                            </div>
                          ) : t.status === 'approved' ? (
                            <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-extrabold inline-flex items-center gap-1 shrink-0">
                              <CheckCircle2 className="w-3 h-3" /> Success
                            </span>
                          ) : (
                            <span className="px-2.5 py-1 rounded-full bg-red-100 text-red-800 text-[11px] font-extrabold inline-flex items-center gap-1 shrink-0">
                              <XCircle className="w-3 h-3" /> বাতিল
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Withdrawals */}
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <h2 className="font-bold text-base">প্রত্যাহার যাচাই তালিকা ({withdrawals.length})</h2>
                {adminFeedback?.scope === 'withdrawals' && (
                  <div
                    role="status"
                    className={`p-3 rounded-xl border text-xs font-bold flex items-start gap-2 ${
                      adminFeedback.type === 'ok'
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                        : 'bg-red-50 border-red-300 text-[#C8102E]'
                    }`}
                  >
                    {adminFeedback.type === 'ok' ? (
                      <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    )}
                    <span>{adminFeedback.text}</span>
                  </div>
                )}
                {withdrawals.length === 0 ? (
                  <p className="text-xs text-slate-500">কোনো প্রত্যাহার অনুরোধ নেই।</p>
                ) : (
                  <div className="divide-y divide-slate-100 text-[11px] leading-snug">
                    {withdrawals.map((w) => {
                      const useFirestoreWd = isFirebaseDirectMode() || Boolean((w as any)._firestoreOnly);
                      const wdTargetId = w.request_number || w.id;
                      const wdApproveKey = `wd-approve-${wdTargetId}`;
                      const isApprovingWd = busyActionKey === wdApproveKey;
                      const rawMethod = String(w.method || '').toLowerCase();
                      const methodBn =
                        rawMethod === 'nagad'
                          ? 'নগদ (Nagad)'
                          : rawMethod === 'bkash'
                          ? 'বিকাশ (bKash)'
                          : String(w.method || '—').toUpperCase();
                      const methodShortBn = rawMethod === 'nagad' ? 'নগদ' : 'বিকাশ';
                      return (
                        <div
                          key={w.request_number || w.id}
                          className="py-2.5 flex flex-wrap items-start justify-between gap-2.5"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <p className="text-[13px] font-bold text-slate-900 leading-tight">
                              {w.member_name || 'সদস্য'}{' '}
                              <span className="text-[11px] font-semibold font-mono-num text-slate-500">
                                ({w.member_code || '—'})
                              </span>
                            </p>
                            <p className="text-[11px] text-slate-600 font-mono-num">
                              <span className="text-slate-500">অর্ডার নম্বর:</span> {w.request_number || w.id}
                            </p>
                            <p className="text-[11px] text-slate-700">
                              <span className="text-slate-500">মাধ্যম:</span>{' '}
                              <span className="font-semibold">{methodBn}</span>
                            </p>
                            <p className="text-[11px] text-slate-700 font-mono-num">
                              <span className="text-slate-500">{methodShortBn} নম্বর:</span> {w.account_number || '—'}
                              {w.account_holder ? ` (${w.account_holder})` : ''}
                            </p>
                            <p className="text-[11px] font-bold text-slate-900 font-mono-num">
                              <span className="font-normal text-slate-500">টাকার পরিমাণ:</span> চেয়েছে{' '}
                              {formatBdt(w.amount)} · পাবে {formatBdt(w.net_amount)}
                            </p>
                            <p className="text-[11px] text-slate-500 font-mono-num">
                              <span>তারিখ ও সময়:</span> {w.created_at ? formatDateTimeBn(w.created_at) : '—'}
                            </p>
                            <p className="text-[11px] font-semibold">
                              <span className="text-slate-500 font-normal">অবস্থা:</span>{' '}
                              {w.status === 'pending' ? (
                                <span className="text-amber-700 font-bold">অপেক্ষমাণ</span>
                              ) : w.status === 'approved' ? (
                                <span className="text-emerald-700 font-bold">অনুমোদিত</span>
                              ) : (
                                <span className="text-red-700 font-bold">বাতিল</span>
                              )}
                            </p>
                            {w.admin_note && (
                              <p className="text-[11px] text-red-700 font-semibold">কারণ: {w.admin_note}</p>
                            )}
                          </div>
                          {w.status === 'pending' ? (
                            <div className="flex gap-2 shrink-0">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  adminAction(
                                    `/api/admin/withdrawals/${encodeURIComponent(String(wdTargetId))}/verify`,
                                    'POST',
                                    {
                                      decision: 'approved',
                                    },
                                    'পেমেন্ট অনুমোদন ও সম্পন্ন হয়েছে।',
                                    {
                                      firestoreOnly: useFirestoreWd,
                                      actionKey: wdApproveKey,
                                      feedbackScope: 'withdrawals',
                                    }
                                  )
                                }
                                className="px-3 py-1.5 rounded-lg bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1"
                              >
                                {isApprovingWd ? (
                                  <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    <span>অপেক্ষা করুন...</span>
                                  </>
                                ) : (
                                  'পেমেন্ট নিশ্চিত করুন'
                                )}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setAdminFeedback(null);
                                  setRejectionModal({
                                    type: 'withdraw',
                                    id: wdTargetId,
                                    requestNumber: w.request_number,
                                    memberName: w.member_name,
                                    amount: w.amount,
                                    firestoreOnly: useFirestoreWd,
                                  });
                                  setRejectionReason('');
                                }}
                                className="px-3 py-1.5 rounded-lg bg-red-600 disabled:opacity-50 text-white text-xs font-bold"
                              >
                                বাতিল ও ফেরত
                              </button>
                            </div>
                          ) : w.status === 'approved' ? (
                            <span className="px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-extrabold inline-flex items-center gap-1 shrink-0">
                              <CheckCircle2 className="w-3 h-3" /> অনুমোদিত
                            </span>
                          ) : (
                            <span className="px-2.5 py-1 rounded-full bg-red-100 text-red-800 text-[11px] font-extrabold inline-flex items-center gap-1 shrink-0">
                              <XCircle className="w-3 h-3" /> বাতিল
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Payment Screenshot Preview & Direct Verify Modal */}
              {previewTopupModal && (
                <div className="fixed inset-0 z-[60] bg-black/70 flex items-center justify-center p-4">
                  <div className="bg-white rounded-3xl p-5 w-full max-w-lg space-y-4 max-h-[92vh] overflow-y-auto">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h3 className="font-bold text-base text-slate-900">
                          পেমেন্ট স্ক্রিনশট যাচাই ({previewTopupModal.request_number})
                        </h3>
                        <p className="text-xs text-slate-600 mt-0.5">
                          {previewTopupModal.member_name || 'সদস্য'} ({previewTopupModal.member_code || 'FRV-200001'}) ·{' '}
                          <span className="font-bold text-slate-900">{formatBdt(previewTopupModal.amount)}</span>
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setAdminFeedback(null);
                          setPreviewTopupModal(null);
                        }}
                        className="p-1.5 rounded-full hover:bg-slate-100 text-slate-600 disabled:opacity-50"
                        aria-label="বন্ধ করুন"
                      >
                        <X className="w-5 h-5" />
                      </button>
                    </div>

                    <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3 text-xs space-y-1 font-mono-num">
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">চ্যানেল ও নম্বর</span>
                        <span className="font-bold text-slate-900">
                          {(previewTopupModal.channel || previewTopupModal.method || 'bkash').toUpperCase()} (
                          {previewTopupModal.wallet_number || previewTopupModal.target_number || 'সক্রিয় নম্বর'})
                        </span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">TrxID</span>
                        <span className="font-bold text-[#C8102E]">{previewTopupModal.trx_id}</span>
                      </div>
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500">সময়</span>
                        <span className="text-slate-700">{formatDateTimeBn(previewTopupModal.created_at)}</span>
                      </div>
                    </div>

                    {previewTopupModal.screenshot_url ? (
                      <div className="rounded-2xl border border-slate-200 bg-slate-950/5 p-2 flex items-center justify-center">
                        <img
                          src={previewTopupModal.screenshot_url}
                          alt={`TrxID ${previewTopupModal.trx_id} পেমেন্ট স্ক্রিনশট`}
                          className="max-h-[55vh] w-auto object-contain rounded-xl"
                        />
                      </div>
                    ) : (
                      <div className="rounded-2xl border border-dashed border-slate-300 p-6 text-center text-xs text-slate-500">
                        এই অনুরোধে কোনো স্ক্রিনশট পাওয়া যায়নি।
                      </div>
                    )}

                    {adminFeedback?.scope === 'preview-topup' && (
                      <div
                        role="status"
                        className={`p-2.5 rounded-xl border text-xs font-bold flex items-start gap-2 ${
                          adminFeedback.type === 'ok'
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                            : 'bg-red-50 border-red-300 text-[#C8102E]'
                        }`}
                      >
                        {adminFeedback.type === 'ok' ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        )}
                        <span>{adminFeedback.text}</span>
                      </div>
                    )}

                    <div className="flex flex-wrap justify-end gap-2 pt-1">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setAdminFeedback(null);
                          setPreviewTopupModal(null);
                        }}
                        className="px-4 py-2 rounded-xl bg-slate-100 disabled:opacity-50 text-sm font-semibold text-slate-700"
                      >
                        বন্ধ করুন
                      </button>
                      {previewTopupModal.status === 'pending' && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              const target = previewTopupModal;
                              const useFirestoreTopup = isFirebaseDirectMode() || Boolean(target._firestoreOnly);
                              const verifyTargetId = target.request_number || target.id;
                              setAdminFeedback(null);
                              setPreviewTopupModal(null);
                              setRejectionModal({
                                type: 'topup',
                                id: verifyTargetId,
                                requestNumber: target.request_number,
                                memberName: target.member_name,
                                amount: target.amount,
                                firestoreOnly: useFirestoreTopup,
                              });
                              setRejectionReason('');
                            }}
                            className="px-4 py-2 rounded-xl bg-red-600 disabled:opacity-50 text-white text-sm font-bold inline-flex items-center gap-1"
                          >
                            <XCircle className="w-4 h-4" /> বাতিল (Reject)
                          </button>
                          {(() => {
                            const target = previewTopupModal;
                            const useFirestoreTopup = isFirebaseDirectMode() || Boolean(target._firestoreOnly);
                            const verifyTargetId = target.request_number || target.id;
                            const previewKey = `preview-approve-${verifyTargetId}`;
                            const isPreviewApproving = busyActionKey === previewKey;
                            return (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={async () => {
                                  const res = await adminAction(
                                    `/api/admin/topups/${encodeURIComponent(String(verifyTargetId))}/verify`,
                                    'POST',
                                    { decision: 'approved' },
                                    'টপ-আপ অনুমোদন ও ব্যালেন্স যোগ সম্পন্ন হয়েছে।',
                                    {
                                      firestoreOnly: useFirestoreTopup,
                                      actionKey: previewKey,
                                      feedbackScope: 'preview-topup',
                                    }
                                  );
                                  if (res) {
                                    setPreviewTopupModal(null);
                                  }
                                }}
                                className="px-4 py-2 rounded-xl bg-emerald-700 disabled:opacity-50 text-white text-sm font-bold inline-flex items-center gap-1"
                              >
                                {isPreviewApproving ? (
                                  <>
                                    <Loader2 className="w-4 h-4 animate-spin" />
                                    <span>অপেক্ষা করুন...</span>
                                  </>
                                ) : (
                                  <>
                                    <CheckCircle2 className="w-4 h-4" />
                                    <span>অনুমোদন (Approve)</span>
                                  </>
                                )}
                              </button>
                            );
                          })()}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Optional Rejection Reason Modal (for Recharge/Topup & Withdraw) */}
              {rejectionModal && (
                <div className="fixed inset-0 z-[60] bg-black/50 flex items-center justify-center p-4">
                  <div className="bg-white rounded-3xl p-6 w-full max-w-md space-y-3">
                    <h3 className="font-bold text-base text-slate-900">
                      {rejectionModal.type === 'topup' ? 'রিচার্জ বাতিল করুন' : 'উইথড্র বাতিল ও ফেরত দিন'} (
                      {rejectionModal.requestNumber})
                    </h3>
                    <p className="text-xs text-slate-600">
                      সদস্য: {rejectionModal.memberName} · পরিমাণ: {formatBdt(rejectionModal.amount)}
                    </p>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        বাতিলের কারণ (মন চাইলে লিখে রাখুন — ঐচ্ছিক):
                      </label>
                      <textarea
                        rows={3}
                        value={rejectionReason}
                        onChange={(e) => setRejectionReason(e.target.value)}
                        placeholder="যেমন: TrxID সঠিক নয় / নম্বর অসম্পূর্ণ (না লিখলেও বাতিল করা যাবে)"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                    </div>
                    {adminFeedback?.scope === 'reject' && (
                      <div
                        role="status"
                        className={`p-2.5 rounded-xl border text-xs font-bold flex items-start gap-2 ${
                          adminFeedback.type === 'ok'
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                            : 'bg-red-50 border-red-300 text-[#C8102E]'
                        }`}
                      >
                        {adminFeedback.type === 'ok' ? (
                          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                        ) : (
                          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                        )}
                        <span>{adminFeedback.text}</span>
                      </div>
                    )}
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setAdminFeedback(null);
                          setRejectionModal(null);
                        }}
                        className="px-4 py-2 rounded-xl bg-slate-100 disabled:opacity-50 text-sm font-semibold"
                      >
                        ফিরে যান
                      </button>
                      {(() => {
                        const rejectKey = `reject-${rejectionModal.type}-${rejectionModal.id}`;
                        const isRejecting = busyActionKey === rejectKey;
                        return (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              const targetUrl =
                                rejectionModal.type === 'topup'
                                  ? `/api/admin/topups/${encodeURIComponent(String(rejectionModal.id))}/verify`
                                  : `/api/admin/withdrawals/${encodeURIComponent(String(rejectionModal.id))}/verify`;
                              const feedbackScope = rejectionModal.type === 'topup' ? 'topups' : 'withdrawals';
                              const res = await adminAction(
                                targetUrl,
                                'POST',
                                {
                                  decision: 'rejected',
                                  adminNote: rejectionReason.trim() || undefined,
                                },
                                rejectionModal.type === 'topup'
                                  ? 'রিচার্জ অনুরোধ বাতিল করা হয়েছে।'
                                  : 'উইথড্র বাতিল করে অর্থ ওয়ালেটে ফেরত দেওয়া হয়েছে।',
                                {
                                  firestoreOnly: Boolean(rejectionModal.firestoreOnly),
                                  actionKey: rejectKey,
                                  feedbackScope: 'reject',
                                }
                              );
                              if (res) {
                                setRejectionModal(null);
                                setAdminFeedback({
                                  scope: feedbackScope,
                                  type: 'ok',
                                  text:
                                    rejectionModal.type === 'topup'
                                      ? 'সফল হয়েছে — রিচার্জ অনুরোধ বাতিল করা হয়েছে।'
                                      : 'সফল হয়েছে — উইথড্র বাতিল করে অর্থ ওয়ালেটে ফেরত দেওয়া হয়েছে।',
                                });
                              }
                            }}
                            className="px-4 py-2 rounded-xl bg-red-600 disabled:opacity-50 text-white text-sm font-bold inline-flex items-center gap-1.5"
                          >
                            {isRejecting ? (
                              <>
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                <span>অপেক্ষা করুন...</span>
                              </>
                            ) : (
                              'বাতিল নিশ্চিত করুন'
                            )}
                          </button>
                        );
                      })()}
                    </div>
                  </div>
                </div>
              )}

              {/* Payment Account Change Requests Approval Queue (§7) */}
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <h2 className="font-bold text-base">
                  পেমেন্ট নম্বর যোগ/পরিবর্তন অনুমোদন ({paymentChangeRequests.length})
                </h2>
                {paymentChangeRequests.length === 0 ? (
                  <p className="text-xs text-slate-500">কোনো পেমেন্ট পরিবর্তনের আবেদন নেই।</p>
                ) : (
                  <div className="divide-y divide-slate-100 text-xs sm:text-sm">
                    {paymentChangeRequests.map((pc) => (
                      <div key={pc.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <p className="font-bold">
                            {pc.member_name} ({pc.member_code}) · {pc.method.toUpperCase()}
                          </p>
                          <p className="text-xs text-slate-600 font-mono-num">
                            {pc.account_holder} · {pc.account_number}
                          </p>
                        </div>
                        {(() => {
                          const pcStatus = String(pc.status || 'pending_admin');
                          return pcStatus === 'pending_admin' || pcStatus === 'pending' ? (
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                adminAction(
                                  `/api/admin/payment-changes/${pc.id}/decide`,
                                  'POST',
                                  { decision: 'approved' },
                                  'পেমেন্ট অ্যাকাউন্ট পরিবর্তন অনুমোদিত হয়েছে।',
                                  { actionKey: `paychg-ok-${pc.id}` }
                                )
                              }
                              className="px-3 py-1.5 rounded-lg bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold"
                            >
                              {busyActionKey === `paychg-ok-${pc.id}` ? 'অপেক্ষা করুন...' : 'অনুমোদন'}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                adminAction(
                                  `/api/admin/payment-changes/${pc.id}/decide`,
                                  'POST',
                                  { decision: 'rejected', adminNote: 'অ্যাডমিন কর্তৃক বাতিল' },
                                  'পেমেন্ট পরিবর্তন আবেদন বাতিল করা হয়েছে।',
                                  { actionKey: `paychg-no-${pc.id}` }
                                )
                              }
                              className="px-3 py-1.5 rounded-lg bg-red-600 disabled:opacity-60 text-white text-xs font-bold"
                            >
                              {busyActionKey === `paychg-no-${pc.id}` ? 'অপেক্ষা করুন...' : 'বাতিল'}
                            </button>
                          </div>
                        ) : (
                          <span
                            className={`text-xs font-bold ${
                              pcStatus === 'rejected' ? 'text-red-600' : 'text-emerald-700'
                            }`}
                          >
                            {pcStatus}
                          </span>
                        );
                        })()}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Admin-Issued Reset OTP Security Audit & Revocation */}
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <h2 className="font-bold text-base">
                  অ্যাডমিন-ইস্যুকৃত পাসওয়ার্ড রিসেট OTP লগ — গোপন কোড হ্যাশ ও লুকানো ({otps.length})
                </h2>
                {otps.length === 0 ? (
                  <p className="text-xs text-slate-500">এখনো কোনো রিসেট OTP তৈরি করা হয়নি।</p>
                ) : (
                  <div className="divide-y divide-slate-100 text-xs">
                    {otps.map((o) => {
                      const isExpired = new Date(o.expires_at).getTime() < Date.now();
                      const canRevoke = !o.used_at && !o.revoked_at && !isExpired;
                      return (
                        <div key={o.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="font-mono-num font-bold">{o.phone}</span> ·{' '}
                            <span className="text-emerald-800 font-semibold">{o.purpose}</span> ·{' '}
                            <span className="text-slate-500">
                              ভুল চেষ্টা: {o.failed_attempts || 0}/{o.max_attempts || 3}
                            </span>{' '}
                            · <span className="text-slate-500">মেয়াদ: {formatDateTimeBn(o.expires_at)}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span
                              className={`font-bold ${
                                o.revoked_at
                                  ? 'text-red-600'
                                  : o.used_at
                                  ? 'text-slate-500'
                                  : isExpired
                                  ? 'text-amber-700'
                                  : 'text-emerald-700'
                              }`}
                            >
                              {o.revoked_at
                                ? 'বাতিল (Revoked)'
                                : o.used_at
                                ? 'ব্যবহৃত'
                                : isExpired
                                ? 'মেয়াদোত্তীর্ণ'
                                : 'সক্রিয়'}
                            </span>
                            {canRevoke && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  adminAction(
                                    `/api/admin/otps/${o.id}/revoke`,
                                    'POST',
                                    undefined,
                                    'OTP বাতিল (Revoke) করা হয়েছে।',
                                    { actionKey: `revoke-otp-${o.id}` }
                                  )
                                }
                                className="px-2.5 py-1 rounded-lg bg-red-600 disabled:opacity-60 text-white text-[11px] font-bold"
                              >
                                {busyActionKey === `revoke-otp-${o.id}` ? 'অপেক্ষা করুন...' : 'বাতিল করুন'}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 7. LIVE SUPPORT & AGENT MANAGEMENT (§17) */}
          {tab === 'support_agents' && (
            <div className="space-y-6">
              <div className="bg-slate-900 text-white rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-bold text-amber-300">এজেন্ট পোর্টাল লগইন লিংক</p>
                  <p className="text-xs font-mono-num text-emerald-100 break-all">
                    {`${window.location.origin}/?portal=agent`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void copyTextSafe(
                      `${window.location.origin}/?portal=agent`,
                      'এজেন্ট লগইন লিংক কপি হয়েছে!'
                    );
                  }}
                  className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5" />
                  এজেন্ট লিংক কপি করুন
                </button>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <form
                  noValidate
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!newAgent.name.trim() || !newAgent.phone.trim() || newAgent.password.length < 6) {
                      notify('এজেন্টের নাম, মোবাইল নম্বর ও কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।', 'err');
                      return;
                    }
                    const created = await adminAction(
                      '/api/admin/agents',
                      'POST',
                      newAgent,
                      'নতুন এজেন্ট তৈরি করা হয়েছে।',
                      { actionKey: 'create-agent' }
                    );
                    if (created) {
                      setNewAgent({
                        name: '',
                        phone: '',
                        password: '',
                        agent_duty: 'গ্রাহক সহায়তা ও হিসাব সমাধান',
                      });
                    }
                  }}
                  className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
                >
                  <h2 className="font-bold text-base flex items-center gap-2">
                    <UserPlus className="w-4 h-4 text-emerald-700" />
                    নতুন এজেন্ট তৈরি করুন
                  </h2>
                  <input
                    required
                    placeholder="এজেন্টের নাম"
                    value={newAgent.name}
                    onChange={(e) => setNewAgent({ ...newAgent, name: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                  <input
                    required
                    placeholder="মোবাইল নম্বর (01XXXXXXXXX)"
                    value={newAgent.phone}
                    onChange={(e) => setNewAgent({ ...newAgent, phone: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                  <input
                    required
                    type="password"
                    minLength={6}
                    placeholder="পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)"
                    value={newAgent.password}
                    onChange={(e) => setNewAgent({ ...newAgent, password: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                  <input
                    placeholder="দায়িত্ব"
                    value={newAgent.agent_duty}
                    onChange={(e) => setNewAgent({ ...newAgent, agent_duty: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full py-2.5 rounded-xl bg-emerald-700 disabled:opacity-60 text-white font-bold text-sm"
                  >
                    {busyActionKey === 'create-agent' ? 'তৈরি হচ্ছে...' : 'এজেন্ট তৈরি করুন'}
                  </button>
                </form>

                <div className="lg:col-span-7 bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                  <h2 className="font-bold text-base">এজেন্ট তালিকা ও নিয়ন্ত্রণ ({agents.length})</h2>
                  {agents.length === 0 ? (
                    <p className="text-sm text-slate-500">এখনো কোনো এজেন্ট তৈরি করা হয়নি।</p>
                  ) : (
                    <div className="divide-y divide-slate-100 text-sm">
                      {agents.map((ag) => (
                        <div key={ag.id} className="py-3 flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="font-bold">
                              {ag.name} <span className="font-mono-num text-xs text-slate-500">({ag.member_code})</span>
                            </p>
                            <p className="text-xs text-slate-500">
                              {ag.phone} · দায়িত্ব: {ag.agent_duty}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              adminAction(
                                `/api/admin/agents/${ag.id}`,
                                'PATCH',
                                { status: ag.status === 'active' ? 'suspended' : 'active' },
                                ag.status === 'active' ? 'এজেন্ট সাময়িক বন্ধ করা হয়েছে।' : 'এজেন্ট পুনরায় চালু হয়েছে।',
                                { actionKey: `agent-toggle-${ag.id}` }
                              )
                            }
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold disabled:opacity-60 ${
                              ag.status === 'active'
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-red-100 text-red-700'
                            }`}
                          >
                            {busyActionKey === `agent-toggle-${ag.id}`
                              ? 'অপেক্ষা করুন...'
                              : ag.status === 'active'
                              ? 'সক্রিয় (বন্ধ করুন)'
                              : 'বন্ধ (চালু করুন)'}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Support Desk Transcripts & Live Chat */}
              <div className="bg-white rounded-2xl border border-slate-200 p-4">
                {selectedTicketId === null ? (
                  <div className="space-y-4">
                    {(() => {
                      const unansweredItems: Array<{
                        ticketId: number;
                        ticketNumber: string;
                        memberName: string;
                        memberCode: string;
                        isGuest: boolean;
                        question: string;
                        createdAt: string;
                      }> = [];
                      for (const t of tickets) {
                        const msgs = Array.isArray(t.messages) ? t.messages : [];
                        for (let idx = 0; idx < msgs.length; idx++) {
                          const msg = msgs[idx];
                          if (msg.sender_type === 'ai' && Number(msg.is_unanswered_by_ai || 0) === 1) {
                            let prevMemberText = '';
                            for (let j = idx - 1; j >= 0; j--) {
                              if (msgs[j].sender_type === 'member' || msgs[j].sender_type === 'user') {
                                prevMemberText = String(msgs[j].content || '').trim();
                                break;
                              }
                            }
                            if (prevMemberText) {
                              unansweredItems.push({
                                ticketId: t.id,
                                ticketNumber: String(t.ticket_number || ''),
                                memberName: String(t.member_name || 'সদস্য'),
                                memberCode: String(t.member_code || 'FRV'),
                                isGuest: Boolean(t.is_guest || t.member_code === 'GUEST'),
                                question: prevMemberText,
                                createdAt: String(msg.created_at || t.updated_at || ''),
                              });
                            }
                          }
                        }
                      }
                      unansweredItems.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
                      const topUnanswered = unansweredItems.slice(0, 12);
                      if (topUnanswered.length === 0) return null;
                      return (
                        <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5 space-y-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <h3 className="font-bold text-xs text-amber-900">
                              AI যেসব প্রশ্নের উত্তর দিতে পারেনি ({unansweredItems.length})
                            </h3>
                            <span className="text-[11px] font-medium text-amber-800">
                              সর্বশেষ {topUnanswered.length}টি প্রশ্ন
                            </span>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                            {topUnanswered.map((item, idx) => (
                              <div
                                key={`${item.ticketId}_${idx}`}
                                className="rounded-lg bg-white border border-amber-200/80 p-2.5 text-xs flex items-start justify-between gap-2"
                              >
                                <div className="min-w-0 space-y-1">
                                  <div className="flex items-center gap-1.5 flex-wrap font-bold text-slate-800">
                                    <span>{item.memberName}</span>
                                    {item.isGuest ? (
                                      <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[10px]">
                                        অতিথি
                                      </span>
                                    ) : (
                                      <span className="font-mono-num text-[10px] text-slate-500">
                                        ({item.memberCode})
                                      </span>
                                    )}
                                  </div>
                                  <p className="text-slate-700 break-words line-clamp-2">{item.question}</p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSelectedTicketId(item.ticketId);
                                    markSupportTicketRead(item.ticketId).then(() => {
                                      void loadData();
                                    });
                                  }}
                                  className="shrink-0 px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px]"
                                >
                                  দেখুন
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      );
                    })()}
                    <h3 className="font-bold text-sm">গ্রাহক সাপোর্ট কথোপকথন ({tickets.length})</h3>
                    {tickets.length === 0 ? (
                      <p className="text-sm text-slate-500 py-8 text-center">এখনো কোনো সাপোর্ট কথোপকথন নেই।</p>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                        {tickets.map((t) => (
                          <div
                            key={t.id}
                            onClick={() => {
                              setSelectedTicketId(t.id);
                              if ((t.unread_for_agent || 0) > 0) {
                                markSupportTicketRead(t.id).then(() => { void loadData(); });
                              }
                            }}
                            className={`p-4 rounded-xl border cursor-pointer text-xs space-y-2 hover:border-emerald-500 transition-all ${
                              selectedTicketId === t.id
                                ? 'bg-emerald-50 border-emerald-600 shadow-sm'
                                : 'bg-white border-slate-200'
                            }`}
                          >
                            <div className="flex justify-between font-bold gap-1">
                              <span className="inline-flex items-center gap-1.5 flex-wrap">
                                <span>{t.member_name}</span>
                                {(t.is_guest || t.member_code === 'GUEST') && (
                                  <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[10px] font-bold">
                                    অতিথি
                                  </span>
                                )}
                              </span>
                              <div className="flex items-center gap-1">
                                {(t.unread_for_agent || 0) > 0 && (
                                  <span className="px-1.5 py-0.5 rounded-full bg-red-600 text-white text-[10px]">
                                    {t.unread_for_agent} অপঠিত
                                  </span>
                                )}
                                <span className="text-orange-600 inline-flex items-center gap-1">
                                  {t.queue_position ? (
                                    <span className="px-1.5 py-0.5 rounded bg-orange-100 text-orange-800 font-mono-num text-[10px]">
                                      সিরিয়াল #{t.queue_position}
                                    </span>
                                  ) : null}
                                  {t.status === 'ai_active'
                                    ? 'AI সক্রিয়'
                                    : t.status === 'agent_requested'
                                    ? 'নতুন অনুরোধ / অপেক্ষমাণ'
                                    : t.status === 'agent_active'
                                    ? t.agent_replied === 1
                                      ? 'এজেন্ট উত্তর দিয়েছেন'
                                      : 'এজেন্ট সক্রিয়'
                                    : t.status === 'resolution_proposed'
                                    ? 'সমাধান প্রস্তাবিত'
                                    : 'সমাধান হয়েছে'}
                                </span>
                              </div>
                            </div>
                            <p className="text-slate-500 font-mono-num">
                              {t.ticket_number} {t.agent_replied === 1 ? '· উত্তর দেওয়া হয়েছে' : ''}
                            </p>
                            {(t.ai_transfer_summary || t.problem_summary) && (
                              <p className="text-[11px] text-slate-700 bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-1.5 whitespace-pre-wrap break-words">
                                {t.ai_transfer_summary || t.problem_summary}
                              </p>
                            )}
                            {agents.length > 0 && (
                              <select
                                value={t.assigned_agent_id || ''}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) =>
                                  adminAction('/api/admin/support/assign', 'POST', {
                                    ticketId: t.id,
                                    agentId: e.target.value,
                                  })
                                }
                                className="w-full mt-1 px-2 py-1 rounded border border-slate-200 text-xs"
                              >
                                <option value="">এজেন্ট নির্ধারণ করুন</option>
                                {agents.map((a) => (
                                  <option key={a.id} value={a.id}>
                                    {a.name}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  /* Fullscreen Chat View */
                  <div className="flex flex-col h-[75vh] min-h-[500px]">
                    <div className="flex flex-wrap justify-between items-center pb-3 border-b border-slate-200 gap-2 mb-3">
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          onClick={() => setSelectedTicketId(null)}
                          className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold inline-flex items-center gap-1.5"
                        >
                          <ArrowLeft className="w-4 h-4" /> তালিকায় ফিরুন
                        </button>
                        <p className="font-bold text-sm flex items-center gap-2 flex-wrap">
                          <span>
                            {selectedTicket?.member_name} ({selectedTicket?.member_code})
                          </span>
                          {selectedTicket?.queue_position ? (
                            <span className="px-2 py-0.5 rounded-lg bg-orange-100 text-orange-800 font-mono-num text-xs">
                              অপেক্ষা সিরিয়াল #{selectedTicket.queue_position}
                            </span>
                          ) : null}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setShowArchivedMessages((prev) => !prev)}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-bold inline-flex items-center gap-1 border ${
                            showArchivedMessages
                              ? 'bg-amber-100 border-amber-300 text-amber-900'
                              : 'bg-slate-100 border-slate-200 text-slate-700'
                          }`}
                        >
                          {showArchivedMessages ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                          {showArchivedMessages ? 'আর্কাইভ/লুকানোসহ সব' : 'আর্কাইভ/লুকানো দেখুন'}
                        </button>
                        {selectedTicket?.status === 'agent_requested' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              adminAction(
                                `/api/support-desk/tickets/${selectedTicket.id}/accept`,
                                'POST',
                                undefined,
                                'প্রতিনিধি যুক্ত হয়েছে এবং AI থামানো হয়েছে।',
                                { actionKey: `tkt-accept-${selectedTicket.id}` }
                              )
                            }
                            className="px-3 py-1.5 rounded-lg bg-emerald-700 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center gap-1"
                          >
                            <UserCheck className="w-3.5 h-3.5" />
                            {busyActionKey === `tkt-accept-${selectedTicket.id}` ? 'অপেক্ষা করুন...' : 'গ্রহণ করুন (AI থামান)'}
                          </button>
                        )}
                        {selectedTicket?.status !== 'resolved' &&
                          (selectedTicket?.status === 'agent_active' ||
                            selectedTicket?.status === 'agent_requested' ||
                            selectedTicket?.ai_paused === 1) && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              adminAction(
                                `/api/support-desk/tickets/${selectedTicket.id}/propose-resolution`,
                                'POST',
                                undefined,
                                'সমাধান হয়ে গেছে বলে জানানো হয়েছে এবং AI পুনরায় চালু হয়েছে।',
                                { actionKey: `tkt-resolve-${selectedTicket.id}` }
                              )
                            }
                            className="px-3 py-1.5 rounded-lg bg-orange-500 disabled:opacity-60 text-white text-xs font-bold"
                          >
                            {busyActionKey === `tkt-resolve-${selectedTicket.id}` ? 'অপেক্ষা করুন...' : 'সমাধান হয়ে গেছে'}
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex-1 overflow-y-auto py-3 space-y-2.5">
                      {selectedTicket &&
                        (selectedTicket.ai_transfer_summary ||
                          selectedTicket.agent_handoff_details ||
                          selectedTicket.problem_summary) && (
                          <div className="w-full rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 space-y-1.5">
                            <p className="text-xs font-extrabold text-indigo-900">
                              AI সংগৃহীত সমস্যার সারসংক্ষেপ
                            </p>
                            <p className="text-xs text-slate-800 whitespace-pre-wrap break-words leading-relaxed">
                              {selectedTicket.ai_transfer_summary ||
                                selectedTicket.agent_handoff_details ||
                                selectedTicket.problem_summary}
                            </p>
                          </div>
                        )}
                      {selectedTicket &&
                        (selectedTicket.messages || [])
                          .filter(
                            (m) =>
                              showArchivedMessages ||
                              (Number(m.is_archived || 0) !== 1 && Number(m.is_hidden || 0) !== 1)
                          )
                          .map((m) => {
                            const isArchived = Number(m.is_archived || 0) === 1;
                            const isHidden = Number(m.is_hidden || 0) === 1;
                            const isAgentMsg =
                              m.sender_type === 'agent' || (m as any).migrated_sender_type === 'agent';
                            const isAiMsg = m.sender_type === 'ai';
                            const isSystemMsg = m.sender_type === 'system';
                            const roleLabel = isAgentMsg
                              ? 'অ্যাডমিন / এজেন্ট'
                              : isAiMsg
                              ? 'AI সহায়ক'
                              : isSystemMsg
                              ? 'সিস্টেম'
                              : 'সদস্য';
                            const cardTone =
                              isHidden || isArchived
                                ? 'bg-amber-50/70 border-amber-200'
                                : isAgentMsg
                                ? 'bg-orange-50/90 border-orange-200'
                                : isAiMsg
                                ? 'bg-emerald-50/80 border-emerald-200'
                                : isSystemMsg
                                ? 'bg-slate-100 border-slate-200'
                                : 'bg-white border-slate-200';
                            const roleTone = isAgentMsg
                              ? 'text-orange-800'
                              : isAiMsg
                              ? 'text-emerald-800'
                              : isSystemMsg
                              ? 'text-slate-600'
                              : 'text-slate-900';
                            return (
                              <div
                                key={m.id}
                                className={`w-full max-w-full min-w-0 text-xs sm:text-sm p-3.5 rounded-xl border space-y-2 ${cardTone}`}
                              >
                                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                    <span className={`font-extrabold ${roleTone}`}>{roleLabel}</span>
                                    {m.sender_name && m.sender_name !== roleLabel && (
                                      <span className="text-[11px] font-medium text-slate-600 break-words">
                                        · {m.sender_name}
                                      </span>
                                    )}
                                    {(isArchived || isHidden) && (
                                      <span className="px-1.5 py-0.5 rounded bg-amber-200 text-amber-950 text-[10px] font-bold">
                                        আর্কাইভ / লুকানো
                                      </span>
                                    )}
                                  </div>
                                  {m.created_at && (
                                    <span className="text-[11px] text-slate-500 font-mono-num shrink-0">
                                      {formatDateTimeBn(m.created_at)}
                                    </span>
                                  )}
                                </div>
                                {m.content && (
                                  <p className="w-full text-slate-900 whitespace-pre-wrap break-words leading-relaxed">
                                    {m.content}
                                  </p>
                                )}
                                <ChatMediaItem
                                  mediaUrl={m.media_url || undefined}
                                  mediaType={m.media_type as any}
                                  mediaName={m.media_name || undefined}
                                />
                                {!(isArchived && isHidden) && (
                                  <div className="pt-1 border-t border-black/5 flex items-center justify-start">
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        setPendingArchiveMessage({
                                          id: m.id,
                                          ticketId: selectedTicket.id,
                                          docId: (m as any).doc_id,
                                          senderName: m.sender_name,
                                          content: String(m.content || '').slice(0, 200),
                                        })
                                      }
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 transition-colors"
                                    >
                                      <Trash2 className="w-3 h-3" /> ডিলিট
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                    </div>
                    {adminChatMedia && (
                      <div className="px-3 py-1.5 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center justify-between gap-2 text-xs mb-2">
                        <span className="truncate font-semibold text-emerald-900">
                          সংযুক্ত {adminChatMedia.mediaType === 'video' ? 'ভিডিও' : 'ছবি'}: {adminChatMedia.mediaName}
                        </span>
                        <button
                          type="button"
                          onClick={() => setAdminChatMedia(null)}
                          className="text-red-700 hover:text-red-900 p-0.5"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!selectedTicket) return;
                        if (!adminChatReply.trim() && !adminChatMedia) return;
                        if (adminTypingTimerRef.current) {
                          window.clearTimeout(adminTypingTimerRef.current);
                          adminTypingTimerRef.current = null;
                        }
                        adminTypingLastSentRef.current = 0;
                        adminAction(`/api/support-desk/tickets/${selectedTicket.id}/reply`, 'POST', {
                          content: adminChatReply.trim(),
                          ...(adminChatMedia ? adminChatMedia : {}),
                        });
                        setAdminChatReply('');
                        setAdminChatMedia(null);
                      }}
                      className="pt-2 border-t border-slate-200 flex gap-2 items-center mt-2"
                    >
                      <label className="px-2.5 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold inline-flex items-center gap-1 cursor-pointer shrink-0">
                        <Paperclip className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">
                          {adminUploadingMedia ? 'আপলোড...' : 'ছবি/ভিডিও'}
                        </span>
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime"
                          onChange={handleSelectAdminChatMedia}
                          disabled={adminUploadingMedia || busy}
                          className="hidden"
                        />
                      </label>
                      <input
                        value={adminChatReply}
                        onChange={(e) => {
                          const val = e.target.value;
                          setAdminChatReply(val);
                          if (!selectedTicket) return;
                          if (adminTypingTimerRef.current) {
                            window.clearTimeout(adminTypingTimerRef.current);
                            adminTypingTimerRef.current = null;
                          }
                          if (val.trim()) {
                            const nowMs = Date.now();
                            if (nowMs - adminTypingLastSentRef.current >= 3500) {
                              adminTypingLastSentRef.current = nowMs;
                              sendAdminTyping(selectedTicket.id, true);
                            }
                            adminTypingTimerRef.current = window.setTimeout(() => {
                              adminTypingLastSentRef.current = 0;
                              adminTypingTimerRef.current = null;
                              sendAdminTyping(selectedTicket.id, false);
                            }, 3500);
                          } else if (adminTypingLastSentRef.current > 0) {
                            adminTypingLastSentRef.current = 0;
                            sendAdminTyping(selectedTicket.id, false);
                          }
                        }}
                        placeholder="অ্যাডমিন / এজেন্ট হিসেবে উত্তর দিন..."
                        className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                      <button
                        type="submit"
                        disabled={busy || adminUploadingMedia}
                        className="px-4 py-2 rounded-xl bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1"
                      >
                        <Send className="w-3.5 h-3.5" /> পাঠান
                      </button>
                    </form>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 2B. REFERRAL CONTROL, AI/AGENT SHARE TOGGLES & FULL TRACKING */}
          {tab === 'referrals' && (() => {
            const aiShareOn =
              (settingsForm.ai_referral_code_share_enabled ??
                overview?.settings?.ai_referral_code_share_enabled ??
                'true') === 'true';
            const agentShareOn =
              (settingsForm.agent_referral_code_share_enabled ??
                overview?.settings?.agent_referral_code_share_enabled ??
                'true') === 'true';
            const q = referralSearch.trim().toLowerCase();
            const filteredHistory = referralHistory.filter((item) => {
              if (!q) return true;
              return (
                item.name.toLowerCase().includes(q) ||
                item.member_code.toLowerCase().includes(q) ||
                item.phone.toLowerCase().includes(q) ||
                (item.referred_by_code || '').toLowerCase().includes(q) ||
                (item.referrer_name || '').toLowerCase().includes(q) ||
                (item.referrer_member_code || '').toLowerCase().includes(q)
              );
            });
            const adminRefCount = referralHistory.filter((r) => r.referred_by_admin === 1).length;
            const memberRefCount = referralHistory.filter(
              (r) => r.referred_by_admin !== 1 && r.referred_by_code
            ).length;

            return (
              <div className="space-y-6">
                {/* AI & Live Agent Code Sharing Toggles */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-bold text-base text-slate-900">
                        বাধ্যতামূলক রেফার কোড ও AI / এজেন্ট শেয়ার নিয়ন্ত্রণ
                      </h2>
                      <p className="text-xs text-slate-500">
                        গ্রাহক সেবায় যাচাই শেষে AI অথবা লাইভ এজেন্ট অ্যাডমিনের সক্রিয় রেফার কোড দিতে পারবে কি না তা নিয়ন্ত্রণ করুন।
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs font-bold">
                      <span className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900">
                        অ্যাডমিন কোডে নিবন্ধন: {adminRefCount} জন
                      </span>
                      <span className="px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950">
                        সদস্য রেফারে নিবন্ধন: {memberRefCount} জন
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3">
                      <div>
                        <p className="font-bold text-sm text-slate-900">
                          AI যাচাই করে রেফার কোড প্রদান করবে
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          বন্ধ থাকলে AI কোনো কোড দেবে না এবং লাইভ এজেন্টে পাঠাবে।
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const nextVal = aiShareOn ? 'false' : 'true';
                          setSettingsForm({ ...settingsForm, ai_referral_code_share_enabled: nextVal });
                          adminAction(
                            '/api/admin/settings',
                            'POST',
                            { ai_referral_code_share_enabled: nextVal },
                            `AI রেফার কোড প্রদান ${nextVal === 'true' ? 'চালু' : 'বন্ধ'} করা হয়েছে!`
                          );
                        }}
                        className={`px-4 py-2 rounded-xl text-xs font-bold shrink-0 ${
                          aiShareOn
                            ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                            : 'bg-red-600 text-white hover:bg-red-700'
                        }`}
                      >
                        {aiShareOn ? 'চালু (বন্ধ করুন)' : 'বন্ধ (চালু করুন)'}
                      </button>
                    </div>

                    <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3">
                      <div>
                        <p className="font-bold text-sm text-slate-900">
                          লাইভ এজেন্ট রেফার কোড প্রদান করতে পারবে
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          এজেন্ট পোর্টালে সক্রিয় অ্যাডমিন রেফার কোড প্যানেল দৃশ্যমান থাকবে কি না।
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const nextVal = agentShareOn ? 'false' : 'true';
                          setSettingsForm({ ...settingsForm, agent_referral_code_share_enabled: nextVal });
                          adminAction(
                            '/api/admin/settings',
                            'POST',
                            { agent_referral_code_share_enabled: nextVal },
                            `এজেন্ট রেফার কোড শেয়ার ${nextVal === 'true' ? 'চালু' : 'বন্ধ'} করা হয়েছে!`
                          );
                        }}
                        className={`px-4 py-2 rounded-xl text-xs font-bold shrink-0 ${
                          agentShareOn
                            ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                            : 'bg-red-600 text-white hover:bg-red-700'
                        }`}
                      >
                        {agentShareOn ? 'চালু (বন্ধ করুন)' : 'বন্ধ (চালু করুন)'}
                      </button>
                    </div>
                  </div>
                </div>

                {/* Create & Manage Admin Referral Codes */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const res = await adminAction(
                        '/api/admin/referral-codes',
                        'POST',
                        {
                          code: newRefCode.code.trim() || undefined,
                          label: newRefCode.label.trim() || 'অ্যাডমিন রেফার কোড',
                          expiryDays: newRefCode.expiryDays ? Number(newRefCode.expiryDays) : undefined,
                          maxUses: newRefCode.maxUses ? Number(newRefCode.maxUses) : undefined,
                          allowAiShare: newRefCode.allowAiShare,
                        },
                        'নতুন অ্যাডমিন রেফার কোড তৈরি হয়েছে!'
                      );
                      if (res) {
                        setNewRefCode({
                          code: '',
                          label: '',
                          expiryDays: '',
                          maxUses: '',
                          allowAiShare: true,
                        });
                      }
                    }}
                    className="lg:col-span-4 bg-white rounded-2xl border border-slate-200 p-5 space-y-3 h-fit"
                  >
                    <h3 className="font-bold text-base text-slate-900">
                      নতুন অ্যাডমিন রেফার কোড তৈরি
                    </h3>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        রেফার কোড (খালি রাখলে অটো তৈরি হবে)
                      </label>
                      <input
                        value={newRefCode.code}
                        onChange={(e) => setNewRefCode({ ...newRefCode, code: e.target.value.toUpperCase() })}
                        placeholder="যেমন: ADM-VIP2026"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-sm uppercase"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        বিবরণ / লেবেল
                      </label>
                      <input
                        value={newRefCode.label}
                        onChange={(e) => setNewRefCode({ ...newRefCode, label: e.target.value })}
                        placeholder="যেমন: অফিসিয়াল কাস্টমার সাপোর্ট কোড"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          মেয়াদ (দিন — ঐচ্ছিক)
                        </label>
                        <input
                          type="number"
                          min={1}
                          value={newRefCode.expiryDays}
                          onChange={(e) => setNewRefCode({ ...newRefCode, expiryDays: e.target.value })}
                          placeholder="অসীম"
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          সর্বোচ্চ ব্যবহার (ঐচ্ছিক)
                        </label>
                        <input
                          type="number"
                          min={1}
                          value={newRefCode.maxUses}
                          onChange={(e) => setNewRefCode({ ...newRefCode, maxUses: e.target.value })}
                          placeholder="অসীম"
                          className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-sm"
                        />
                      </div>
                    </div>
                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 pt-1">
                      <input
                        type="checkbox"
                        checked={newRefCode.allowAiShare}
                        onChange={(e) => setNewRefCode({ ...newRefCode, allowAiShare: e.target.checked })}
                      />
                      AI এই কোড যাচাইকৃত অতিথিকে দিতে পারবে
                    </label>
                    <button
                      type="submit"
                      disabled={busy}
                      className="w-full py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm inline-flex items-center justify-center gap-1.5"
                    >
                      <Plus className="w-4 h-4" />
                      অ্যাডমিন রেফার কোড তৈরি করুন
                    </button>
                  </form>

                  <div className="lg:col-span-8 bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                    <h3 className="font-bold text-base text-slate-900">
                      অ্যাডমিন রেফারেল কোড তালিকা ({adminReferralCodes.length})
                    </h3>
                    {adminReferralCodes.length === 0 ? (
                      <p className="text-sm text-slate-500 py-6 text-center">
                        এখনো কোনো অ্যাডমিন রেফার কোড তৈরি হয়নি।
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {adminReferralCodes.map((c) => {
                          const isExpired = c.expires_at ? new Date(c.expires_at).getTime() <= Date.now() : false;
                          const isMaxed = c.max_uses != null && c.used_count >= c.max_uses;
                          const statusBadge = c.revoked_at
                            ? { label: 'বাতিল (Revoked)', cls: 'bg-red-100 text-red-700' }
                            : c.is_active !== 1
                            ? { label: 'বন্ধ (Paused)', cls: 'bg-slate-200 text-slate-700' }
                            : isExpired
                            ? { label: 'মেয়াদোত্তীর্ণ', cls: 'bg-orange-100 text-orange-800' }
                            : isMaxed
                            ? { label: 'সীমা পূর্ণ', cls: 'bg-amber-100 text-amber-800' }
                            : { label: 'সক্রিয়', cls: 'bg-emerald-100 text-emerald-800' };
                          const siteBase = (
                            settingsForm.site_base_url ||
                            overview?.settings?.site_base_url ||
                            'https://fruvella.xyz'
                          ).replace(/\/+$/, '');
                          const shareLink = `${siteBase}/?ref=${c.code}`;

                          return (
                            <div
                              key={c.id}
                              className="p-4 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-2.5"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="font-mono-num font-extrabold text-base text-emerald-900">
                                    {c.code}
                                  </span>
                                  <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${statusBadge.cls}`}>
                                    {statusBadge.label}
                                  </span>
                                  <span
                                    className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                                      c.allow_ai_share === 1
                                        ? 'bg-blue-100 text-blue-800'
                                        : 'bg-slate-200 text-slate-600'
                                    }`}
                                  >
                                    {c.allow_ai_share === 1 ? 'AI শেয়ার চালু' : 'AI শেয়ার বন্ধ'}
                                  </span>
                                </div>
                                <span className="text-xs font-mono-num font-bold text-slate-700">
                                  ব্যবহার: {c.used_count} / {c.max_uses ?? '∞'}
                                </span>
                              </div>

                              <div className="text-xs text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
                                <span>লেবেল: <strong>{c.label}</strong></span>
                                <span>
                                  মেয়াদ:{' '}
                                  <strong>{c.expires_at ? formatDateTimeBn(c.expires_at) : 'অসীম'}</strong>
                                </span>
                                <span className="font-mono-num text-slate-500 break-all">
                                  লিংক: {shareLink}
                                </span>
                              </div>

                              <div className="flex flex-wrap gap-2 pt-1">
                                <button
                                  type="button"
                                  onClick={() => {
                                    void copyTextSafe(c.code, `কোড ${c.code} কপি হয়েছে!`);
                                  }}
                                  className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-bold inline-flex items-center gap-1"
                                >
                                  <Copy className="w-3 h-3" /> কোড কপি
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    void copyTextSafe(shareLink, 'রেফার লিংক কপি হয়েছে!');
                                  }}
                                  className="px-2.5 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-bold inline-flex items-center gap-1"
                                >
                                  <Copy className="w-3 h-3" /> লিংক কপি
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    adminAction(
                                      `/api/admin/referral-codes/${c.id}`,
                                      'PATCH',
                                      { is_active: c.is_active !== 1 },
                                      `কোড ${c.code} ${c.is_active !== 1 ? 'চালু' : 'বন্ধ'} করা হয়েছে!`
                                    )
                                  }
                                  className="px-2.5 py-1.5 rounded-lg bg-amber-100 text-amber-900 text-xs font-bold"
                                >
                                  {c.is_active === 1 ? 'সাময়িক বন্ধ' : 'সক্রিয় করুন'}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() =>
                                    adminAction(
                                      `/api/admin/referral-codes/${c.id}`,
                                      'PATCH',
                                      { allow_ai_share: c.allow_ai_share !== 1 },
                                      `AI শেয়ার ${c.allow_ai_share !== 1 ? 'চালু' : 'বন্ধ'} করা হয়েছে!`
                                    )
                                  }
                                  className="px-2.5 py-1.5 rounded-lg bg-blue-100 text-blue-900 text-xs font-bold"
                                >
                                  {c.allow_ai_share === 1 ? 'AI বন্ধ করুন' : 'AI চালু করুন'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingRefCode(c)}
                                  className="px-2.5 py-1.5 rounded-lg bg-slate-200 text-slate-800 text-xs font-bold"
                                >
                                  সম্পাদনা
                                </button>
                                {!c.revoked_at && (
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      adminAction(
                                        `/api/admin/referral-codes/${c.id}/revoke`,
                                        'POST',
                                        {},
                                        `কোড ${c.code} বাতিল করা হয়েছে!`
                                      )
                                    }
                                    className="px-2.5 py-1.5 rounded-lg bg-red-600 text-white text-xs font-bold"
                                  >
                                    বাতিল করুন
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* Edit Referral Code Inline Panel */}
                {editingRefCode && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const res = await adminAction(
                        `/api/admin/referral-codes/${editingRefCode.id}`,
                        'PATCH',
                        {
                          label: editingRefCode.label,
                          max_uses: editingRefCode.max_uses,
                          expires_at: editingRefCode.expires_at,
                        },
                        `কোড ${editingRefCode.code} হালনাগাদ হয়েছে!`
                      );
                      if (res) setEditingRefCode(null);
                    }}
                    className="bg-amber-50 border border-amber-200 rounded-2xl p-5 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="font-bold text-sm text-amber-950">
                        রেফার কোড সম্পাদনা: <span className="font-mono-num">{editingRefCode.code}</span>
                      </h3>
                      <button
                        type="button"
                        onClick={() => setEditingRefCode(null)}
                        className="text-xs font-bold text-slate-600 underline"
                      >
                        বাতিল
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <input
                        value={editingRefCode.label}
                        onChange={(e) =>
                          setEditingRefCode({ ...editingRefCode, label: e.target.value })
                        }
                        placeholder="লেবেল"
                        className="px-3 py-2 rounded-xl border border-amber-200 bg-white text-sm"
                      />
                      <input
                        type="number"
                        min={1}
                        value={editingRefCode.max_uses ?? ''}
                        onChange={(e) =>
                          setEditingRefCode({
                            ...editingRefCode,
                            max_uses: e.target.value ? Number(e.target.value) : null,
                          })
                        }
                        placeholder="সর্বোচ্চ ব্যবহার (খালি = অসীম)"
                        className="px-3 py-2 rounded-xl border border-amber-200 bg-white font-mono-num text-sm"
                      />
                      <input
                        type="date"
                        value={editingRefCode.expires_at ? editingRefCode.expires_at.slice(0, 10) : ''}
                        onChange={(e) =>
                          setEditingRefCode({
                            ...editingRefCode,
                            expires_at: e.target.value ? new Date(e.target.value).toISOString() : null,
                          })
                        }
                        className="px-3 py-2 rounded-xl border border-amber-200 bg-white font-mono-num text-sm"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      className="px-5 py-2 rounded-xl bg-emerald-700 text-white text-xs font-bold"
                    >
                      পরিবর্তন সংরক্ষণ করুন
                    </button>
                  </form>
                )}

                {/* Full Referral Tracking Table */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="font-bold text-base text-slate-900">
                        রেফারেল ট্র্যাকিং ও নিবন্ধন ইতিহাস ({filteredHistory.length})
                      </h3>
                      <p className="text-xs text-slate-500">
                        কে কাকে রেফার করেছে, কোন রেফার কোড ব্যবহার হয়েছে এবং মোট নিবন্ধনের পূর্ণাঙ্গ তালিকা।
                      </p>
                    </div>
                    <div className="flex items-center gap-2 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 w-full sm:w-auto min-w-0">
                      <Search className="w-4 h-4 text-slate-400 shrink-0" />
                      <input
                        type="text"
                        value={referralSearch}
                        onChange={(e) => setReferralSearch(e.target.value)}
                        placeholder="সদস্য, কোড বা রেফারার খুঁজুন..."
                        className="bg-transparent text-xs sm:text-sm focus:outline-none w-full sm:w-52 min-w-0"
                      />
                    </div>
                  </div>

                  <div className="w-full max-w-full overflow-x-auto">
                    <table className="w-full text-xs sm:text-sm text-left">
                      <thead className="text-xs text-slate-500 border-b border-slate-200">
                        <tr>
                          <th className="py-2 pr-3">নতুন সদস্য</th>
                          <th className="py-2 pr-3">ব্যবহৃত রেফার কোড</th>
                          <th className="py-2 pr-3">রেফারার / উৎস</th>
                          <th className="py-2 pr-3">বোনাস অবস্থা</th>
                          <th className="py-2">তারিখ</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredHistory.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="py-6 text-center text-slate-500">
                              কোনো রেফারেল রেকর্ড পাওয়া যায়নি।
                            </td>
                          </tr>
                        ) : (
                          filteredHistory.map((item) => (
                            <tr key={item.id}>
                              <td className="py-2.5 pr-3">
                                <p className="font-bold text-slate-900">{item.name}</p>
                                <p className="text-[11px] font-mono-num text-slate-500">
                                  {item.member_code} · {item.phone}
                                </p>
                              </td>
                              <td className="py-2.5 pr-3 font-mono-num font-bold text-emerald-800">
                                {item.referred_by_code || '—'}
                              </td>
                              <td className="py-2.5 pr-3">
                                {item.referred_by_admin === 1 ? (
                                  <span className="px-2 py-0.5 rounded-full bg-purple-100 text-purple-800 text-[11px] font-bold">
                                    অ্যাডমিন রেফারেল কোড
                                  </span>
                                ) : item.referrer_name ? (
                                  <span className="text-xs font-semibold text-slate-800">
                                    {item.referrer_name}{' '}
                                    <span className="font-mono-num text-slate-500">
                                      ({item.referrer_member_code})
                                    </span>
                                  </span>
                                ) : (
                                  <span className="text-xs text-slate-400">—</span>
                                )}
                              </td>
                              <td className="py-2.5 pr-3 text-xs font-semibold">
                                {item.referred_by_admin === 1
                                  ? 'অ্যাডমিন উৎস'
                                  : item.referral_bonus_awarded === 1
                                  ? 'রেফার বোনাস প্রদত্ত'
                                  : 'অপেক্ষমাণ'}
                              </td>
                              <td className="py-2.5 text-xs text-slate-500 font-mono-num">
                                {formatDateTimeBn(item.created_at)}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Multi-Tier Referral Bonus Controls (B = 9%, C = 6%, D = 3%) + Payout Audit Ledger */}
                {(() => {
                  const tierB = settingsForm.referral_tier_b_percent ?? overview?.settings?.referral_tier_b_percent ?? '9';
                  const tierC = settingsForm.referral_tier_c_percent ?? overview?.settings?.referral_tier_c_percent ?? '6';
                  const tierD = settingsForm.referral_tier_d_percent ?? overview?.settings?.referral_tier_d_percent ?? '3';
                  const tierBAmt = settingsForm.referral_tier_b_amount ?? overview?.settings?.referral_tier_b_amount ?? '';
                  const tierCAmt = settingsForm.referral_tier_c_amount ?? overview?.settings?.referral_tier_c_amount ?? '';
                  const tierDAmt = settingsForm.referral_tier_d_amount ?? overview?.settings?.referral_tier_d_amount ?? '';
                  const parseFix = (v: unknown): number | null => {
                    const s = String(v ?? '').trim();
                    if (s === '') return null;
                    const n = Number(s);
                    return Number.isFinite(n) && n >= 0 ? n : null;
                  };
                  const tierBFix = parseFix(tierBAmt);
                  const tierCFix = parseFix(tierCAmt);
                  const tierDFix = parseFix(tierDAmt);
                  const minPrice = settingsForm.referral_min_product_price ?? overview?.settings?.referral_min_product_price ?? '0';
                  const reqRefProd =
                    settingsForm.referral_require_referrer_product ??
                    overview?.settings?.referral_require_referrer_product ??
                    'false';
                  const refMinPrice =
                    settingsForm.referral_referrer_min_product_price ??
                    overview?.settings?.referral_referrer_min_product_price ??
                    '0';
                  const bonusBasis =
                    settingsForm.referral_bonus_basis ?? overview?.settings?.referral_bonus_basis ?? 'daily_return';
                  const multiTierPayouts: any[] = overview?.multiTierPayouts || [];
                  const simPriceNum = Math.max(0, Number(simCalc.price || 0));
                  const simDailyNum = Math.max(0, Number(simCalc.daily || 0));
                  const simDaysNum = Math.max(1, Number(simCalc.days || 1));
                  const simTotalReturn = Math.round(simDailyNum * simDaysNum * 100) / 100;
                  const simBase = bonusBasis === 'product_price' ? simPriceNum : simTotalReturn;
                  const simB = tierBFix !== null ? tierBFix : Math.round(simBase * (Number(tierB || 0) / 100) * 100) / 100;
                  const simC = tierCFix !== null ? tierCFix : Math.round(simBase * (Number(tierC || 0) / 100) * 100) / 100;
                  const simD = tierDFix !== null ? tierDFix : Math.round(simBase * (Number(tierD || 0) / 100) * 100) / 100;

                  return (
                    <div className="space-y-6">
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          adminAction(
                            '/api/admin/settings',
                            'POST',
                            {
                              referral_tier_b_percent: tierB,
                              referral_tier_c_percent: tierC,
                              referral_tier_d_percent: tierD,
                              referral_tier_b_amount: String(tierBAmt).trim(),
                              referral_tier_c_amount: String(tierCAmt).trim(),
                              referral_tier_d_amount: String(tierDAmt).trim(),
                              referral_min_product_price: minPrice,
                              referral_require_referrer_product: reqRefProd,
                              referral_referrer_min_product_price: refMinPrice,
                              referral_bonus_basis: bonusBasis,
                            },
                            'B / C / D বোনাসের টাকার পরিমাণ ও নিয়ম সফলভাবে সংরক্ষিত হয়েছে!'
                          );
                        }}
                        className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4"
                      >
                        <div>
                          <h3 className="font-bold text-base text-slate-900">
                            মাল্টি-টিয়ার রেফার বোনাস নিয়ন্ত্রণ (B / C / D) ও যোগ্যতা শর্ত
                          </h3>
                          <p className="text-xs text-slate-500 mt-0.5">
                            B, C, D বোনাস বর্তমানে যেভাবে চালু আছে সেভাবেই থাকবে। নিচে টাকার পরিমাণ (৳) সেট করলে যেকোনো সময় কমানো বা বাড়ানো যাবে—অ্যাডমিন যে পরিমাণ সেট করবেন হুবহু ঐ টাকাই সদস্য পাবেন।
                          </p>
                          <div className="mt-2 p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[11px] text-emerald-900 space-y-0.5">
                            <p>• <strong>আপগ্রেড বোনাস:</strong> নতুন সদস্যের ১ম পণ্যে বোনাস নেই; ২য় পণ্য থেকে বোনাস যুক্ত হবে।</p>
                            <p>• <strong>আমন্ত্রণ বোনাস:</strong> নতুন সদস্য ১ম পণ্য কিনলেই রেফারকারী শুধু ১ বার পাবেন (স্থায়ী নিয়ম)।</p>
                          </div>
                        </div>

                        <div className="p-4 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-2.5">
                          <div>
                            <h4 className="text-xs font-bold text-amber-950">
                              B, C, D বোনাসের নির্দিষ্ট টাকার পরিমাণ (৳) — কমানো / বাড়ানো
                            </h4>
                            <p className="text-[11px] text-amber-900/80">
                              এখানে টাকা দিলে সদস্য হুবহু ওই টাকাই পাবেন। ফাঁকা রাখলে নিচের শতাংশ (%) নিয়ম অনুযায়ী হিসাব হবে।
                            </p>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                            <div>
                              <label className="block font-bold text-slate-800 mb-1">
                                B বোনাস (৳ নির্দিষ্ট টাকা)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min={0}
                                max={1000000}
                                placeholder="যেমন: 100 (ফাঁকা = % নিয়ম)"
                                value={tierBAmt}
                                onChange={(e) =>
                                  setSettingsForm({ ...settingsForm, referral_tier_b_amount: e.target.value })
                                }
                                className="w-full px-3 py-2 rounded-xl border border-amber-300 bg-white font-mono-num text-sm"
                              />
                            </div>
                            <div>
                              <label className="block font-bold text-slate-800 mb-1">
                                C বোনাস (৳ নির্দিষ্ট টাকা)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min={0}
                                max={1000000}
                                placeholder="যেমন: 50 (ফাঁকা = % নিয়ম)"
                                value={tierCAmt}
                                onChange={(e) =>
                                  setSettingsForm({ ...settingsForm, referral_tier_c_amount: e.target.value })
                                }
                                className="w-full px-3 py-2 rounded-xl border border-amber-300 bg-white font-mono-num text-sm"
                              />
                            </div>
                            <div>
                              <label className="block font-bold text-slate-800 mb-1">
                                D বোনাস (৳ নির্দিষ্ট টাকা)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min={0}
                                max={1000000}
                                placeholder="যেমন: 25 (ফাঁকা = % নিয়ম)"
                                value={tierDAmt}
                                onChange={(e) =>
                                  setSettingsForm({ ...settingsForm, referral_tier_d_amount: e.target.value })
                                }
                                className="w-full px-3 py-2 rounded-xl border border-amber-300 bg-white font-mono-num text-sm"
                              />
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                          <div>
                            <label className="block font-bold text-slate-700 mb-1">
                              লেভেল B (১ম ধাপ % — টাকা ফাঁকা থাকলে)
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min={0}
                              max={100}
                              value={tierB}
                              onChange={(e) =>
                                setSettingsForm({ ...settingsForm, referral_tier_b_percent: e.target.value })
                              }
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-sm"
                            />
                          </div>
                          <div>
                            <label className="block font-bold text-slate-700 mb-1">
                              লেভেল C (২য় ধাপ % — টাকা ফাঁকা থাকলে)
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min={0}
                              max={100}
                              value={tierC}
                              onChange={(e) =>
                                setSettingsForm({ ...settingsForm, referral_tier_c_percent: e.target.value })
                              }
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-sm"
                            />
                          </div>
                          <div>
                            <label className="block font-bold text-slate-700 mb-1">
                              লেভেল D (৩য় ধাপ % — টাকা ফাঁকা থাকলে)
                            </label>
                            <input
                              type="number"
                              step="0.01"
                              min={0}
                              max={100}
                              value={tierD}
                              onChange={(e) =>
                                setSettingsForm({ ...settingsForm, referral_tier_d_percent: e.target.value })
                              }
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-sm"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                          <div>
                            <label className="block font-semibold text-slate-600 mb-1">বোনাস ভিত্তি</label>
                            <select
                              value={bonusBasis}
                              onChange={(e) =>
                                setSettingsForm({ ...settingsForm, referral_bonus_basis: e.target.value })
                              }
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold"
                            >
                              <option value="daily_return">দৈনিক দাবি অনুসারে (পণ্য মেয়াদজুড়ে)</option>
                              <option value="total_return">ক্রয়ের সাথে সাথে (মোট রিটার্নের ওপর)</option>
                              <option value="product_price">ক্রয়ের সাথে সাথে (পণ্যের দামের ওপর)</option>
                            </select>
                          </div>
                          <div>
                            <label className="block font-semibold text-slate-600 mb-1">
                              ক্রেতার ন্যূনতম পণ্যের দাম (৳)
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={minPrice}
                              onChange={(e) =>
                                setSettingsForm({ ...settingsForm, referral_min_product_price: e.target.value })
                              }
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-sm"
                            />
                          </div>
                          <div>
                            <label className="block font-semibold text-slate-600 mb-1">
                              আপলাইনের সক্রিয় পণ্য বাধ্যতামূলক?
                            </label>
                            <select
                              value={reqRefProd}
                              onChange={(e) =>
                                setSettingsForm({
                                  ...settingsForm,
                                  referral_require_referrer_product: e.target.value,
                                })
                              }
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold"
                            >
                              <option value="false">না (সবার জন্য প্রযোজ্য)</option>
                              <option value="true">হ্যাঁ (সক্রিয় পণ্য থাকতে হবে)</option>
                            </select>
                          </div>
                          <div>
                            <label className="block font-semibold text-slate-600 mb-1">
                              আপলাইনের ন্যূনতম পণ্যের দাম (৳)
                            </label>
                            <input
                              type="number"
                              min={0}
                              value={refMinPrice}
                              onChange={(e) =>
                                setSettingsForm({
                                  ...settingsForm,
                                  referral_referrer_min_product_price: e.target.value,
                                })
                              }
                              className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-sm"
                            />
                          </div>
                        </div>

                        {/* Interactive Calculation Preview */}
                        <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
                          <p className="font-bold text-slate-800">
                            হিসাব পরীক্ষক (উদাহরণ: ৳২,৫০০ পণ্য · দৈনিক লাভ ৳৪৫ · ৩৬ দিন = মোট লাভ ৳১,৬২০)
                          </p>
                          <div className="grid grid-cols-3 gap-2">
                            <label className="space-y-1">
                              <span className="block text-[10px] font-bold text-slate-600">পণ্যের দাম (৳)</span>
                              <input
                                type="number"
                                value={simCalc.price}
                                onChange={(e) => setSimCalc({ ...simCalc, price: e.target.value })}
                                placeholder="দাম ৳"
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono-num"
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="block text-[10px] font-bold text-slate-600">দৈনিক লাভ (৳)</span>
                              <input
                                type="number"
                                value={simCalc.daily}
                                onChange={(e) => setSimCalc({ ...simCalc, daily: e.target.value })}
                                placeholder="দৈনিক লাভ ৳"
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono-num"
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="block text-[10px] font-bold text-slate-600">মেয়াদ (দিন)</span>
                              <input
                                type="number"
                                value={simCalc.days}
                                onChange={(e) => setSimCalc({ ...simCalc, days: e.target.value })}
                                placeholder="দিন"
                                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white font-mono-num"
                              />
                            </label>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 font-mono-num">
                            <span className="font-bold text-slate-700">
                              দৈনিক লাভ: {formatBdt(simDailyNum)} · মোট লাভ ({simDaysNum} দিন): {formatBdt(simTotalReturn)}
                            </span>
                            <span className="font-bold text-emerald-800">
                              B ({tierBFix !== null ? 'নির্ধারিত' : `${tierB}%`}): {formatBdt(simB)} · C ({tierCFix !== null ? 'নির্ধারিত' : `${tierC}%`}): {formatBdt(simC)} · D ({tierDFix !== null ? 'নির্ধারিত' : `${tierD}%`}):{' '}
                              {formatBdt(simD)}
                            </span>
                          </div>
                        </div>

                        <button
                          type="submit"
                          disabled={busy}
                          className="px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm"
                        >
                          বোনাস নিয়ম ও যোগ্যতা সংরক্ষণ করুন
                        </button>
                      </form>

                      {/* Multi-Tier Payout Audit Log */}
                      <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                        <h3 className="font-bold text-base text-slate-900">
                          মাল্টি-টিয়ার রেফার বোনাস বিতরণ লগ ({multiTierPayouts.length})
                        </h3>
                        {multiTierPayouts.length === 0 ? (
                          <p className="text-xs text-slate-500 py-4 text-center">
                            এখনো কোনো মাল্টি-টিয়ার রেফার বোনাস বিতরণ রেকর্ড হয়নি।
                          </p>
                        ) : (
                          <div className="overflow-x-auto max-h-80 overflow-y-auto">
                            <table className="w-full text-xs text-left">
                              <thead className="text-slate-500 border-b border-slate-200">
                                <tr>
                                  <th className="py-2 pr-3">প্রাপক সদস্য</th>
                                  <th className="py-2 pr-3">পরিমাণ</th>
                                  <th className="py-2 pr-3">বিবরণ</th>
                                  <th className="py-2">তারিখ</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {multiTierPayouts.map((tx: any) => (
                                  <tr key={tx.id}>
                                    <td className="py-2 pr-3 font-semibold">
                                      {tx.member_name} ({tx.member_code})
                                    </td>
                                    <td className="py-2 pr-3 font-mono-num font-bold text-emerald-700">
                                      +{formatBdt(tx.amount)}
                                    </td>
                                    <td className="py-2 pr-3 text-slate-600">{tx.description_bn}</td>
                                    <td className="py-2 font-mono-num text-slate-400">
                                      {formatDateTimeBn(tx.created_at)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}
              </div>
            );
          })()}

          {/* 8. SETTINGS, BONUS & NOTICES (Auto-updates Customer App!) */}
          {tab === 'settings_notices' && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="space-y-6">
                {/* Dynamic Brand Logo Control (Applies Across Customer, Splash, Auth, Agent & Admin) */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <h2 className="font-bold text-base flex items-center gap-2">
                        <ImageIcon className="w-4 h-4 text-[#C8102E]" />
                        FRUVELLA লোগো পরিবর্তন / আপলোড
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        এখানে লোগো পরিবর্তন করলে সদস্য অ্যাপ, লগইন, স্প্ল্যাশ ও অ্যাডমিন প্যানেল—সর্বত্র স্বয়ংক্রিয়ভাবে আপডেট হবে।
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-4 p-3.5 rounded-2xl bg-slate-50 border border-slate-200">
                    <FruvellaAppleLogo size="md" />
                    <FruvellaLogo size="sm" />
                  </div>

                  <div className="space-y-2.5 text-xs">
                    <label className="block font-semibold text-slate-700">
                      লোগো ছবি আপলোড করুন (PNG / JPG / WEBP):
                    </label>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp,image/gif"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        const reader = new FileReader();
                        reader.onload = () => {
                          const img = new Image();
                          img.onload = () => {
                            const maxDim = 256;
                            const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
                            const w = Math.max(1, Math.round(img.width * scale));
                            const h = Math.max(1, Math.round(img.height * scale));
                            const canvas = document.createElement('canvas');
                            canvas.width = w;
                            canvas.height = h;
                            const ctx = canvas.getContext('2d');
                            if (ctx) {
                              ctx.drawImage(img, 0, 0, w, h);
                              const dataUri = canvas.toDataURL('image/png');
                              setLogoUrlInput(dataUri);
                            }
                          };
                          if (typeof reader.result === 'string') {
                            img.src = reader.result;
                          }
                        };
                        reader.readAsDataURL(file);
                      }}
                      className="block w-full text-xs text-slate-700 file:mr-3 file:py-2 file:px-3 file:rounded-xl file:border-0 file:bg-emerald-700 file:text-white file:font-bold hover:file:bg-emerald-800"
                    />
                    <label className="block font-semibold text-slate-700 pt-1">
                      অথবা সরাসরি ছবির লিংক (URL) দিন:
                    </label>
                    <input
                      type="text"
                      value={logoUrlInput}
                      onChange={(e) => setLogoUrlInput(e.target.value)}
                      placeholder="https://fruvella.xyz/logo.png অথবা আপলোডকৃত ছবি"
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs font-mono-num"
                    />
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        const res = await adminAction(
                          '/api/admin/logo',
                          'POST',
                          { logoUrl: logoUrlInput.trim() },
                          'FRUVELLA ব্র্যান্ড লোগো সম্পূর্ণ অ্যাপে হালনাগাদ হয়েছে!',
                          { savedKeys: ['custom_logo_url'] }
                        );
                        if (res) {
                          setBrandLogoUrl(res.logoUrl || logoUrlInput.trim());
                          setSettingsForm((prev) => ({
                            ...prev,
                            custom_logo_url: res.logoUrl || logoUrlInput.trim(),
                          }));
                        }
                      }}
                      className="px-4 py-2 rounded-xl bg-[#C8102E] hover:bg-[#A50D26] text-white text-xs font-bold"
                    >
                      লোগো সংরক্ষণ ও প্রকাশ করুন
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={async () => {
                        setLogoUrlInput('');
                        const res = await adminAction(
                          '/api/admin/logo',
                          'POST',
                          { logoUrl: '' },
                          'ডিফল্ট FRUVELLA লোগো পুনরায় সক্রিয় করা হয়েছে।',
                          { savedKeys: ['custom_logo_url'] }
                        );
                        if (res) {
                          setBrandLogoUrl('');
                          setSettingsForm((prev) => ({ ...prev, custom_logo_url: '' }));
                        }
                      }}
                      className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold"
                    >
                      ডিফল্ট লোগোতে ফিরুন
                    </button>
                  </div>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const scopedKeys = [
                      'site_base_url',
                      'support_agent_wait_seconds',
                      'admin_referral_code',
                      'login_bonus_amount',
                      'login_bonus_enabled',
                      'referral_bonus_amount',
                      'product_bonus_amount',
                      'withdraw_fee_percent',
                      'withdraw_time_label',
                      'min_withdraw',
                      'max_withdraw',
                      'min_topup',
                      'target_days',
                      'target_recharge_amount',
                      'target_bonus_amount',
                      'app_announcement',
                      'ai_enabled',
                      'password_reset_require_admin',
                      'otp_require_admin_approval',
                      'ai_custom_instructions',
                      'support_quick_topics',
                      'app_download_link',
                      'telegram_enabled',
                      'telegram_group_link',
                    ];
                    const payload: Record<string, string> = {};
                    for (const k of scopedKeys) {
                      const val = settingsForm[k] ?? overview?.settings?.[k];
                      if (val !== undefined) {
                        payload[k] =
                          k === 'telegram_group_link'
                            ? normalizeTelegramUrl(val)
                            : k === 'telegram_enabled'
                            ? String(val).trim().toLowerCase() === 'true'
                              ? 'true'
                              : 'false'
                            : val;
                      }
                    }
                    adminAction(
                      '/api/admin/settings',
                      'POST',
                      payload,
                      'সেটিংস ও বোনাস নিয়ম সংরক্ষিত হয়েছে — গ্রাহক অ্যাপে স্বয়ংক্রিয়ভাবে কার্যকর হবে!'
                    );
                  }}
                  className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4"
                >
                  <h2 className="font-bold text-base">বোনাস, পেমেন্ট, এআই ও নিরাপত্তা সেটিংস</h2>

                  {/* Target Settings Section */}
                  <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 space-y-3">
                    <div>
                      <h3 className="font-bold text-sm text-emerald-950">টার্গেট বোনাস সেটিংস</h3>
                      <p className="text-[11px] text-emerald-800 mt-0.5">
                        এখানকার পরিবর্তন Firebase Firestore-এ স্থায়ীভাবে সংরক্ষিত হয়ে সদস্যদের টার্গেট পেজে সাথে সাথে কার্যকর হবে।
                      </p>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {(
                        [
                          ['target_days', 'টার্গেট সময়সীমা (দিন)', '10', 1],
                          ['target_recharge_amount', 'টার্গেট মোট রিচার্জ শর্ত (৳)', '70000', 0],
                          ['target_bonus_amount', 'টার্গেট পূরণ বোনাস (৳)', '8000', 0],
                        ] as const
                      ).map(([tKey, tLabel, tFallback, tMin]) => {
                        const savedVal = String(overview?.settings?.[tKey] ?? tFallback);
                        const draftVal = String(settingsForm[tKey] ?? overview?.settings?.[tKey] ?? tFallback);
                        const isDirty = draftVal !== savedVal;
                        return (
                          <div key={tKey} className="space-y-1">
                            <label className="block text-xs font-semibold text-slate-700">
                              {tLabel}
                            </label>
                            <div className="flex gap-1.5">
                              <input
                                type="number"
                                min={tMin}
                                required
                                value={draftVal}
                                onChange={(e) => setSettingsForm({ ...settingsForm, [tKey]: e.target.value })}
                                className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-emerald-300 bg-white text-sm font-mono-num"
                              />
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  const numVal = Number(draftVal);
                                  if (!Number.isFinite(numVal) || numVal < tMin) {
                                    notify(`${tLabel}-এর সঠিক মান লিখুন (সর্বনিম্ন ${tMin})।`, 'err');
                                    return;
                                  }
                                  adminAction(
                                    '/api/admin/settings',
                                    'POST',
                                    { [tKey]: String(Math.floor(numVal)) },
                                    'সফলভাবে সেট হয়েছে',
                                    { savedKeys: [tKey] }
                                  );
                                }}
                                className={`px-3 py-2 rounded-xl text-white text-xs font-bold shrink-0 shadow-sm disabled:opacity-50 ${
                                  isDirty
                                    ? 'bg-amber-600 hover:bg-amber-700'
                                    : 'bg-emerald-700 hover:bg-emerald-800'
                                }`}
                              >
                                সেট করুন
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="pt-2 border-t border-emerald-200/80 flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={backfillRunning}
                        onClick={async () => {
                          setBackfillRunning(true);
                          setBackfillStatus('পুরনো অনুমোদিত রিচার্জ যাচাই ও ব্যাকফিল চলছে…');
                          try {
                            const res = await backfillTeamTargetRechargesByAdmin();
                            if (res.ok && res.failed === 0 && res.scannedTopups > 0 && !res.readErrors) {
                              try {
                                localStorage.setItem('fruvella_bcd_backfill_v2_done', '1');
                              } catch {
                                // ignore storage error
                              }
                            }
                            setBackfillStatus(formatBackfillStatus(res));
                          } catch (err: any) {
                            setBackfillStatus(err?.message || 'ব্যাকফিল ব্যর্থ হয়েছে।');
                          } finally {
                            setBackfillRunning(false);
                          }
                        }}
                        className="px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-bold flex items-center gap-1.5"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${backfillRunning ? 'animate-spin' : ''}`} />
                        {backfillRunning ? 'ব্যাকফিল চলছে…' : 'পুরনো রিচার্জ ব্যাকফিল করুন (B/C/D)'}
                      </button>
                      {backfillStatus && (
                        <span className="text-[11px] font-semibold text-emerald-900">{backfillStatus}</span>
                      )}
                      <button
                        type="button"
                        disabled={eligibilitySyncRunning}
                        onClick={async () => {
                          setEligibilitySyncRunning(true);
                          setEligibilitySyncStatus('টার্গেট যোগ্যতা যাচাই ও আপডেট চলছে…');
                          try {
                            const res = await syncTargetEligibilityByAdmin({ apply: true });
                            if (!res.ok) {
                              setEligibilitySyncStatus(res.error || 'টার্গেট যোগ্যতা আপডেট ব্যর্থ হয়েছে।');
                              notify(res.error || 'টার্গেট যোগ্যতা আপডেট ব্যর্থ হয়েছে।', 'err');
                            } else {
                              const msg = `যাচাই সম্পন্ন (${res.scannedMembers} জন): যোগ্য ${res.eligibleCount} জন, আপডেট ${res.writtenCount}টি${res.failed > 0 ? `, ব্যর্থ ${res.failed}টি` : ''}।`;
                              setEligibilitySyncStatus(msg);
                              notify(msg, res.failed > 0 ? 'err' : 'ok');
                            }
                          } catch (err: any) {
                            setEligibilitySyncStatus(err?.message || 'টার্গেট যোগ্যতা আপডেট ব্যর্থ হয়েছে।');
                          } finally {
                            setEligibilitySyncRunning(false);
                          }
                        }}
                        className="px-3.5 py-2 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:opacity-60 text-white text-xs font-bold flex items-center gap-1.5"
                      >
                        <ShieldCheck className={`w-3.5 h-3.5 ${eligibilitySyncRunning ? 'animate-pulse' : ''}`} />
                        {eligibilitySyncRunning ? 'যাচাই চলছে…' : 'টার্গেট যোগ্যতা যাচাই ও আপডেট'}
                      </button>
                      {eligibilitySyncStatus && (
                        <span className="text-[11px] font-semibold text-teal-900">{eligibilitySyncStatus}</span>
                      )}
                    </div>
                  </div>

                  {[
                    ['site_base_url', 'মূল ওয়েবসাইট লিংক (যেমন: https://fruvella.xyz)'],
                    ['support_agent_wait_seconds', 'এজেন্ট অপেক্ষা বার্তার সময় (সেকেন্ড — ডিফল্ট ৩০)'],
                    ['admin_referral_code', 'অ্যাডমিনের আলাদা রেফারেল কোড'],
                    ['login_bonus_amount', 'প্রোমোশনাল লগইন বোনাস (৳) — ডিফল্ট ২০০'],
                    ['referral_bonus_amount', 'সাধারণ আমন্ত্রণ বোনাস (৳)'],
                    ['product_bonus_amount', 'সাধারণ আপলোড বোনাস (৳)'],
                    ['withdraw_fee_percent', 'উইথড্র ফি (%) — ডিফল্ট ৯%'],
                    ['withdraw_time_label', 'উইথড্র টাইম (যেমন: ২৪ থেকে ৪৮ ঘণ্টা)'],
                    ['min_withdraw', 'সর্বনিম্ন প্রত্যাহার (৳)'],
                    ['max_withdraw', 'সর্বোচ্চ প্রত্যাহার (৳)'],
                    ['min_topup', 'সর্বনিম্ন টপ-আপ (৳)'],
                    ['app_announcement', 'হোম পেজ ঘোষণা'],
                  ].map(([key, label]) => {
                    const isNumericSetting = [
                      'support_agent_wait_seconds',
                      'login_bonus_amount',
                      'referral_bonus_amount',
                      'product_bonus_amount',
                      'withdraw_fee_percent',
                      'min_withdraw',
                      'max_withdraw',
                      'min_topup',
                    ].includes(key);
                    return (
                    <div key={key} className="space-y-1">
                      <label className="block text-xs font-semibold text-slate-600">{label}</label>
                      <div className="flex gap-2">
                        <input
                          inputMode={isNumericSetting ? 'decimal' : undefined}
                          value={settingsForm[key] ?? overview?.settings?.[key] ?? ''}
                          onChange={(e) => setSettingsForm({ ...settingsForm, [key]: e.target.value })}
                          className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            const rawVal = String(settingsForm[key] ?? overview?.settings?.[key] ?? '').trim();
                            if (isNumericSetting) {
                              if (rawVal === '') {
                                if (['min_withdraw', 'max_withdraw', 'min_topup'].includes(key)) {
                                  // blank allowed to clear explicitly
                                } else {
                                  notify('অনুগ্রহ করে একটি বৈধ সংখ্যা লিখুন।', 'err');
                                  return;
                                }
                              } else {
                                const parsed = Number(rawVal);
                                if (!Number.isFinite(parsed)) {
                                  notify('শুধুমাত্র বৈধ সংখ্যা গ্রহণযোগ্য।', 'err');
                                  return;
                                }
                                if (key === 'withdraw_fee_percent' && (parsed < 0 || parsed > 100)) {
                                  notify('উইথড্র ফি ০ থেকে ১০০% এর মধ্যে হতে হবে।', 'err');
                                  return;
                                }
                                if (['min_withdraw', 'max_withdraw', 'min_topup'].includes(key) && parsed <= 0) {
                                  notify('টাকার সীমা ০-এর বেশি হতে হবে।', 'err');
                                  return;
                                }
                                if (
                                  ['login_bonus_amount', 'referral_bonus_amount', 'product_bonus_amount', 'support_agent_wait_seconds'].includes(key) &&
                                  parsed < 0
                                ) {
                                  notify('মান ০ বা তার বেশি হতে হবে।', 'err');
                                  return;
                                }
                              }
                            }
                            adminAction(
                              '/api/admin/settings',
                              'POST',
                              { [key]: rawVal },
                              'সফলভাবে সেট হয়েছে',
                              { savedKeys: [key] }
                            );
                          }}
                          className="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-bold shrink-0 shadow-sm"
                        >
                          সেট করুন
                        </button>
                      </div>
                    </div>
                  );
                  })}

                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-600">
                    প্রথম লগইন বোনাস চালু (Login Bonus)
                  </label>
                  <div className="flex gap-2">
                    <select
                      value={settingsForm.login_bonus_enabled ?? overview?.settings?.login_bonus_enabled ?? 'true'}
                      onChange={(e) =>
                        setSettingsForm({ ...settingsForm, login_bonus_enabled: e.target.value })
                      }
                      className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                    >
                      <option value="true">চালু (নতুন সদস্য প্রথমবার ৳২০০ পাবে)</option>
                      <option value="false">বন্ধ</option>
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        const val = settingsForm.login_bonus_enabled ?? overview?.settings?.login_bonus_enabled ?? 'true';
                        adminAction(
                          '/api/admin/settings',
                          'POST',
                          { login_bonus_enabled: val },
                          'সফলভাবে সেট হয়েছে',
                          { savedKeys: ['login_bonus_enabled'] }
                        );
                      }}
                      className={`px-4 py-2 rounded-xl disabled:opacity-50 text-white text-xs font-bold shrink-0 shadow-sm ${
                        (settingsForm.login_bonus_enabled ?? overview?.settings?.login_bonus_enabled ?? 'true') !==
                        (overview?.settings?.login_bonus_enabled ?? 'true')
                          ? 'bg-amber-600 hover:bg-amber-700'
                          : 'bg-emerald-700 hover:bg-emerald-800'
                      }`}
                    >
                      সেট করুন
                    </button>
                  </div>
                </div>

                <FruvellaApkManager
                  notify={notify}
                  settings={{ ...(overview?.settings || {}), ...settingsForm }}
                  busy={busy}
                  onSaveApkSettings={async (updates, successMsg) => {
                    const res = await adminAction(
                      '/api/admin/settings',
                      'POST',
                      updates,
                      successMsg,
                      { savedKeys: Object.keys(updates) }
                    );
                    return Boolean(res);
                  }}
                />

                {/* Full bKash & Nagad Multi-Number Control Manager */}
                <div
                  id="payment-channels-manager"
                  className="p-4 rounded-2xl bg-amber-50 border border-amber-200 space-y-5"
                >
                  <div>
                    <h3 className="font-bold text-sm text-emerald-950">
                      বিকাশ (bKash) ও নগদ (Nagad) নম্বর সম্পূর্ণ নিয়ন্ত্রণ
                    </h3>
                    <p className="text-[11px] text-slate-600 mt-0.5">
                      একসঙ্গে একাধিক নম্বর যোগ করুন, চালু/বন্ধ করুন, প্রাইমারি নির্ধারণ করুন, পরিবর্তন বা ডিলিট করুন—গ্রাহক অ্যাপে সাথে সাথে কার্যকর হবে।
                    </p>
                  </div>

                  {(
                    [
                      ['bkash', 'bKash চ্যানেল ও নম্বরসমূহ'],
                      ['nagad', 'Nagad চ্যানেল ও নম্বরসমূহ'],
                    ] as const
                  ).map(([ch, title]) => {
                    const entries = parseMerchantEntries(ch);
                    const savedChEnabled =
                      (overview?.settings?.[`${ch}_enabled`] ?? 'true') !== 'false';
                    const draftChEnabled = channelEnabledDraft[ch] ?? savedChEnabled;
                    const chEnabledDirty = draftChEnabled !== savedChEnabled;
                    const savedChMode: 'rotate' | 'primary' =
                      (overview?.settings?.[`${ch}_selection_mode`] ?? 'rotate') === 'primary'
                        ? 'primary'
                        : 'rotate';
                    const draftChMode: 'rotate' | 'primary' =
                      channelModeDraft[ch] ?? savedChMode;
                    const chModeDirty = draftChMode !== savedChMode;

                    return (
                      <div
                        key={ch}
                        className="p-3.5 rounded-2xl bg-white border border-amber-200 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="text-xs sm:text-sm font-extrabold text-slate-900">{title}</p>
                            <p className="text-[11px] text-slate-500">
                              সক্রিয় নম্বর: {entries.filter((e) => e.enabled).length} / মোট {entries.length}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  setChannelEnabledDraft((prev) => ({
                                    ...prev,
                                    [ch]: !draftChEnabled,
                                  }))
                                }
                                className={`px-3 py-1.5 rounded-xl text-xs font-bold ${
                                  draftChEnabled
                                    ? 'bg-emerald-700 text-white hover:bg-emerald-800'
                                    : 'bg-red-600 text-white hover:bg-red-700'
                                } ${chEnabledDirty ? 'ring-2 ring-amber-400' : ''}`}
                              >
                                {draftChEnabled ? 'চ্যানেল চালু' : 'চ্যানেল বন্ধ'}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={async () => {
                                  const res = await adminAction(
                                    '/api/admin/payment-channels',
                                    'POST',
                                    { channel: ch, action: 'toggle_channel', enabled: draftChEnabled },
                                    `${ch.toUpperCase()} চ্যানেল ${draftChEnabled ? 'চালু' : 'বন্ধ'} করা হয়েছে!`,
                                    { savedKeys: [`${ch}_enabled`] }
                                  );
                                  if (res) {
                                    setChannelEnabledDraft((prev) => {
                                      const next = { ...prev };
                                      delete next[ch];
                                      return next;
                                    });
                                  }
                                }}
                                className={`px-3 py-1.5 rounded-xl text-xs font-bold text-white disabled:opacity-50 ${
                                  chEnabledDirty
                                    ? 'bg-amber-600 hover:bg-amber-700'
                                    : 'bg-emerald-700 hover:bg-emerald-800'
                                }`}
                              >
                                সেট করুন
                              </button>
                            </div>
                            <div className="inline-flex items-center gap-1.5">
                              <select
                                value={draftChMode}
                                disabled={busy}
                                onChange={(e) =>
                                  setChannelModeDraft((prev) => ({
                                    ...prev,
                                    [ch]: e.target.value as 'rotate' | 'primary',
                                  }))
                                }
                                className={`px-2.5 py-1.5 rounded-xl border text-xs font-bold bg-slate-50 ${
                                  chModeDirty ? 'border-amber-500 ring-1 ring-amber-400' : 'border-slate-200'
                                }`}
                              >
                                <option value="rotate">স্বয়ংক্রিয় পরিবর্তনশীল (সক্রিয়গুলো)</option>
                                <option value="primary">শুধুমাত্র প্রাইমারি নম্বর</option>
                              </select>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={async () => {
                                  const res = await adminAction(
                                    '/api/admin/payment-channels',
                                    'POST',
                                    { channel: ch, action: 'set_mode', mode: draftChMode },
                                    `${ch.toUpperCase()} নম্বর ব্যবহার পদ্ধতি আপডেট হয়েছে।`,
                                    { savedKeys: [`${ch}_selection_mode`] }
                                  );
                                  if (res) {
                                    setChannelModeDraft((prev) => {
                                      const next = { ...prev };
                                      delete next[ch];
                                      return next;
                                    });
                                  }
                                }}
                                className={`px-3 py-1.5 rounded-xl text-xs font-bold text-white disabled:opacity-50 ${
                                  chModeDirty
                                    ? 'bg-amber-600 hover:bg-amber-700'
                                    : 'bg-emerald-700 hover:bg-emerald-800'
                                }`}
                              >
                                সেট করুন
                              </button>
                            </div>
                          </div>
                        </div>

                        {entries.length === 0 ? (
                          <p className="text-xs text-red-600 font-semibold py-2">
                            কোনো {ch.toUpperCase()} নম্বর যুক্ত নেই — সদস্যরা এই চ্যানেল দিয়ে টপ-আপ করতে পারবে না।
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {entries.map((entry) => {
                              const isEditingThis =
                                editingMerchant &&
                                editingMerchant.channel === ch &&
                                editingMerchant.id === entry.id;
                              const entryType: MerchantAccountType =
                                entry.account_type === 'agent' || entry.account_type === 'payment'
                                  ? entry.account_type
                                  : 'personal';
                              const typeLabelMap: Record<MerchantAccountType, string> = {
                                personal: 'পার্সোনাল',
                                agent: 'এজেন্ট',
                                payment: 'পেমেন্ট',
                              };

                              return (
                                <div
                                  key={entry.id}
                                  className={`p-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 ${
                                    entry.enabled
                                      ? 'bg-emerald-50/40 border-emerald-200'
                                      : 'bg-slate-100 border-slate-200 opacity-80'
                                  }`}
                                >
                                  {isEditingThis ? (
                                    <div className="flex flex-wrap items-center gap-2 w-full">
                                      <input
                                        type="text"
                                        value={editingMerchant.number}
                                        onChange={(e) =>
                                          setEditingMerchant({
                                            ...editingMerchant,
                                            number: e.target.value,
                                          })
                                        }
                                        placeholder="01XXXXXXXXX"
                                        className="px-2.5 py-1 rounded-lg border border-slate-300 font-mono-num text-xs w-36 bg-white"
                                      />
                                      <input
                                        type="text"
                                        value={editingMerchant.label}
                                        onChange={(e) =>
                                          setEditingMerchant({
                                            ...editingMerchant,
                                            label: e.target.value,
                                          })
                                        }
                                        placeholder="লেবেল (ঐচ্ছিক)"
                                        className="flex-1 min-w-[110px] px-2.5 py-1 rounded-lg border border-slate-300 text-xs bg-white"
                                      />
                                      <div className="inline-flex rounded-lg border border-slate-300 bg-white overflow-hidden">
                                        {(['personal', 'agent', 'payment'] as const).map((opt) => (
                                          <button
                                            key={opt}
                                            type="button"
                                            onClick={() =>
                                              setEditingMerchant({
                                                ...editingMerchant,
                                                account_type: opt,
                                              })
                                            }
                                            className={`px-2 py-1 text-[11px] font-bold transition-colors ${
                                              editingMerchant.account_type === opt
                                                ? 'bg-[#C8102E] text-white'
                                                : 'text-slate-700 hover:bg-slate-100'
                                            }`}
                                          >
                                            {typeLabelMap[opt]}
                                          </button>
                                        ))}
                                      </div>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={async () => {
                                          const res = await adminAction(
                                            '/api/admin/payment-channels',
                                            'POST',
                                            {
                                              channel: ch,
                                              action: 'edit_number',
                                              id: entry.id,
                                              number: editingMerchant.number,
                                              label: editingMerchant.label,
                                              account_type: editingMerchant.account_type,
                                            },
                                            'নম্বর সফলভাবে পরিবর্তন করা হয়েছে!'
                                          );
                                          if (res) setEditingMerchant(null);
                                        }}
                                        className="px-2.5 py-1 rounded-lg bg-emerald-700 text-white font-bold"
                                      >
                                        সংরক্ষণ
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingMerchant(null)}
                                        className="px-2.5 py-1 rounded-lg bg-slate-200 text-slate-700 font-bold"
                                      >
                                        বাতিল
                                      </button>
                                    </div>
                                  ) : (
                                    <>
                                      <div className="flex items-center gap-2 flex-wrap">
                                        <span className="font-mono-num font-extrabold text-sm text-slate-900">
                                          {entry.number}
                                        </span>
                                        <span className="px-2 py-0.5 rounded-full bg-rose-100 text-[#C8102E] border border-rose-200 text-[10px] font-extrabold">
                                          {typeLabelMap[entryType]}
                                        </span>
                                        {entry.label && (
                                          <span className="text-[11px] text-slate-600">({entry.label})</span>
                                        )}
                                        <span
                                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                            entry.enabled
                                              ? 'bg-emerald-100 text-emerald-800'
                                              : 'bg-red-100 text-red-700'
                                          }`}
                                        >
                                          {entry.enabled ? 'চালু' : 'বন্ধ'}
                                        </span>
                                        {entry.isPrimary && (
                                          <span className="px-2 py-0.5 rounded-full bg-amber-200 text-amber-950 text-[10px] font-extrabold">
                                            প্রাইমারি
                                          </span>
                                        )}
                                      </div>

                                      <div className="flex flex-wrap items-center gap-1.5">
                                        {(() => {
                                          const entryKey = `${ch}:${entry.id}`;
                                          const draftType = entryTypeDraft[entryKey] ?? entryType;
                                          const typeDirty = draftType !== entryType;
                                          const draftEntryEnabled = entryEnabledDraft[entryKey] ?? entry.enabled;
                                          const entryEnabledDirty = draftEntryEnabled !== entry.enabled;
                                          return (
                                            <>
                                              <div className="inline-flex items-center gap-1">
                                                <div
                                                  className={`inline-flex rounded-lg border bg-white overflow-hidden ${
                                                    typeDirty ? 'border-amber-500 ring-1 ring-amber-400' : 'border-slate-300'
                                                  }`}
                                                >
                                                  {(['personal', 'agent', 'payment'] as const).map((opt) => (
                                                    <button
                                                      key={opt}
                                                      type="button"
                                                      disabled={busy}
                                                      onClick={() =>
                                                        setEntryTypeDraft((prev) => ({
                                                          ...prev,
                                                          [entryKey]: opt,
                                                        }))
                                                      }
                                                      className={`px-2 py-1 text-[10px] font-bold transition-colors ${
                                                        draftType === opt
                                                          ? 'bg-[#C8102E] text-white'
                                                          : 'text-slate-700 hover:bg-slate-100'
                                                      }`}
                                                    >
                                                      {typeLabelMap[opt]}
                                                    </button>
                                                  ))}
                                                </div>
                                                <button
                                                  type="button"
                                                  disabled={busy}
                                                  onClick={async () => {
                                                    const res = await adminAction(
                                                      '/api/admin/payment-channels',
                                                      'POST',
                                                      {
                                                        channel: ch,
                                                        action: 'set_account_type',
                                                        id: entry.id,
                                                        account_type: draftType,
                                                      },
                                                      `নম্বর ${entry.number} এখন ${typeLabelMap[draftType]} হিসেবে সেট হয়েছে।`,
                                                      { savedKeys: [`${ch}_numbers`, `${ch}_number`] }
                                                    );
                                                    if (res) {
                                                      setEntryTypeDraft((prev) => {
                                                        const next = { ...prev };
                                                        delete next[entryKey];
                                                        return next;
                                                      });
                                                    }
                                                  }}
                                                  className={`px-2 py-1 rounded-lg text-[10px] font-bold text-white disabled:opacity-50 ${
                                                    typeDirty
                                                      ? 'bg-amber-600 hover:bg-amber-700'
                                                      : 'bg-emerald-700 hover:bg-emerald-800'
                                                  }`}
                                                >
                                                  সেট করুন
                                                </button>
                                              </div>
                                              <div className="inline-flex items-center gap-1">
                                                <button
                                                  type="button"
                                                  disabled={busy}
                                                  onClick={() =>
                                                    setEntryEnabledDraft((prev) => ({
                                                      ...prev,
                                                      [entryKey]: !draftEntryEnabled,
                                                    }))
                                                  }
                                                  className={`px-2 py-1 rounded-lg font-bold ${
                                                    draftEntryEnabled
                                                      ? 'bg-emerald-100 text-emerald-900'
                                                      : 'bg-red-100 text-red-900'
                                                  } ${entryEnabledDirty ? 'ring-2 ring-amber-400' : ''}`}
                                                >
                                                  {draftEntryEnabled ? 'চালু' : 'বন্ধ'}
                                                </button>
                                                <button
                                                  type="button"
                                                  disabled={busy}
                                                  onClick={async () => {
                                                    const res = await adminAction(
                                                      '/api/admin/payment-channels',
                                                      'POST',
                                                      {
                                                        channel: ch,
                                                        action: 'toggle_number',
                                                        id: entry.id,
                                                        enabled: draftEntryEnabled,
                                                      },
                                                      `নম্বর ${entry.number} ${draftEntryEnabled ? 'চালু' : 'বন্ধ'} হয়েছে।`,
                                                      { savedKeys: [`${ch}_numbers`, `${ch}_number`] }
                                                    );
                                                    if (res) {
                                                      setEntryEnabledDraft((prev) => {
                                                        const next = { ...prev };
                                                        delete next[entryKey];
                                                        return next;
                                                      });
                                                    }
                                                  }}
                                                  className={`px-2 py-1 rounded-lg text-[10px] font-bold text-white disabled:opacity-50 ${
                                                    entryEnabledDirty
                                                      ? 'bg-amber-600 hover:bg-amber-700'
                                                      : 'bg-emerald-700 hover:bg-emerald-800'
                                                  }`}
                                                >
                                                  সেট করুন
                                                </button>
                                              </div>
                                            </>
                                          );
                                        })()}
                                        {!entry.isPrimary && (
                                          <button
                                            type="button"
                                            disabled={busy}
                                            onClick={() =>
                                              adminAction(
                                                '/api/admin/payment-channels',
                                                'POST',
                                                { channel: ch, action: 'set_primary', id: entry.id },
                                                `${entry.number} প্রাইমারি হিসেবে নির্ধারিত হয়েছে।`
                                              )
                                            }
                                            className="px-2 py-1 rounded-lg bg-slate-200 text-slate-800 font-bold"
                                          >
                                            প্রাইমারি
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setEditingMerchant({
                                              channel: ch,
                                              id: entry.id,
                                              number: entry.number,
                                              label: entry.label || '',
                                              account_type: entryType,
                                            })
                                          }
                                          className="px-2 py-1 rounded-lg bg-blue-100 text-blue-900 font-bold"
                                        >
                                          এডিট
                                        </button>
                                        <button
                                          type="button"
                                          disabled={busy}
                                          onClick={() =>
                                            adminAction(
                                              '/api/admin/payment-channels',
                                              'POST',
                                              { channel: ch, action: 'delete_number', id: entry.id },
                                              `নম্বর ${entry.number} ডিলিট করা হয়েছে।`
                                            )
                                          }
                                          className="px-2 py-1 rounded-lg bg-red-600 text-white font-bold"
                                        >
                                          ডিলিট
                                        </button>
                                      </div>
                                    </>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        {/* Select account type (পার্সোনাল / এজেন্ট / পেমেন্ট) & Add single or multiple numbers */}
                        <div className="space-y-2 pt-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[11px] font-bold text-slate-700">
                              নম্বরের ধরন নির্বাচন করুন:
                            </span>
                            <div className="inline-flex rounded-xl border border-slate-300 bg-slate-50 p-0.5 gap-0.5">
                              {(
                                [
                                  ['personal', 'পার্সোনাল'],
                                  ['agent', 'এজেন্ট'],
                                  ['payment', 'পেমেন্ট'],
                                ] as const
                              ).map(([optKey, optLabel]) => (
                                <button
                                  key={optKey}
                                  type="button"
                                  onClick={() =>
                                    setNewChannelAccountType({
                                      ...newChannelAccountType,
                                      [ch]: optKey,
                                    })
                                  }
                                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                                    newChannelAccountType[ch] === optKey
                                      ? 'bg-[#C8102E] text-white shadow-sm'
                                      : 'text-slate-700 hover:bg-white'
                                  }`}
                                >
                                  {optLabel}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                            <input
                              type="text"
                              value={newChannelNumber[ch]}
                              onChange={(e) =>
                                setNewChannelNumber({ ...newChannelNumber, [ch]: e.target.value })
                              }
                              placeholder={`নতুন ${ch.toUpperCase()} নম্বর (একাধিক দিতে কমা দিন: 017..., 018...)`}
                              className="sm:col-span-6 px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-mono-num"
                            />
                            <input
                              type="text"
                              value={newChannelLabel[ch]}
                              onChange={(e) =>
                                setNewChannelLabel({ ...newChannelLabel, [ch]: e.target.value })
                              }
                              placeholder="লেবেল (ঐচ্ছিক)"
                              className="sm:col-span-4 px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs"
                            />
                            <button
                              type="button"
                              disabled={busy || !newChannelNumber[ch].trim()}
                              onClick={async () => {
                                const rawParts = newChannelNumber[ch]
                                  .split(/[\n,]+/)
                                  .map((s) => s.trim())
                                  .filter(Boolean);
                                if (rawParts.length === 0) return;
                                const chosenType = newChannelAccountType[ch] || 'personal';
                                if (rawParts.length === 1) {
                                  const res = await adminAction(
                                    '/api/admin/payment-channels',
                                    'POST',
                                    {
                                      channel: ch,
                                      action: 'add_number',
                                      number: rawParts[0],
                                      label: newChannelLabel[ch].trim(),
                                      account_type: chosenType,
                                      enabled: true,
                                    },
                                    `নতুন ${ch.toUpperCase()} নম্বর যুক্ত হয়েছে!`
                                  );
                                  if (res) {
                                    setNewChannelNumber({ ...newChannelNumber, [ch]: '' });
                                    setNewChannelLabel({ ...newChannelLabel, [ch]: '' });
                                  }
                                } else {
                                  const merged = [
                                    ...entries,
                                    ...rawParts
                                      .filter((p) => !entries.some((e) => e.number === p))
                                      .map((p, i) => ({
                                        id: `${ch}-${Date.now()}-${i}`,
                                        number: p,
                                        label: newChannelLabel[ch].trim(),
                                        account_type: chosenType,
                                        enabled: true,
                                        isPrimary: entries.length === 0 && i === 0,
                                      })),
                                  ];
                                  const res = await adminAction(
                                    '/api/admin/payment-channels',
                                    'POST',
                                    { channel: ch, action: 'bulk_save', entries: merged },
                                    `একাধিক ${ch.toUpperCase()} নম্বর যুক্ত ও সংরক্ষিত হয়েছে!`
                                  );
                                  if (res) {
                                    setNewChannelNumber({ ...newChannelNumber, [ch]: '' });
                                    setNewChannelLabel({ ...newChannelLabel, [ch]: '' });
                                  }
                                }
                              }}
                              className="sm:col-span-2 px-3 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-bold"
                            >
                              + যোগ
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* App Download Link & Telegram Group Link Settings */}
                <div className="p-4 rounded-2xl bg-white border border-amber-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-bold text-sm text-slate-900">
                        গ্রাহক সেবা ও সাপোর্ট লিংক নিয়ন্ত্রণ (অ্যাপ ডাউনলোড ও টেলিগ্রাম)
                      </h3>
                      <p className="text-[11px] text-slate-600 mt-0.5">
                        এখানে যে লিংকগুলো দেবেন, গ্রাহক সেবার চ্যাট মেসেজ এবং 'অ্যাপ ডাউনলোড' ও 'টেলিগ্রাম' দুইটা বাটনেই সেই নতুন লিংক কাজ করবে।
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    {(
                      [
                        ['app_download_link', 'অ্যাপ ডাউনলোড লিংক *', 'https://... (যেমন: APK বা tinyurl লিংক)'],
                        ['telegram_group_link', 'টেলিগ্রাম গ্রুপ লিংক *', 'https://t.me/... (টেলিগ্রাম গ্রুপ বা চ্যানেল)'],
                      ] as const
                    ).map(([linkKey, linkLabel, linkPlaceholder]) => {
                      const savedLink = String(overview?.settings?.[linkKey] ?? '');
                      const draftLink = String(settingsForm[linkKey] ?? overview?.settings?.[linkKey] ?? '');
                      const linkDirty = draftLink !== savedLink;
                      const isTgLink = linkKey === 'telegram_group_link';
                      const isTgEnabled =
                        String(settingsForm.telegram_enabled ?? overview?.settings?.telegram_enabled ?? 'false')
                          .trim()
                          .toLowerCase() === 'true';
                      return (
                        <div key={linkKey} className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <label className="block font-bold text-slate-700">{linkLabel}</label>
                            {isTgLink && (
                              <button
                                type="button"
                                role="switch"
                                aria-checked={isTgEnabled}
                                disabled={busy}
                                onClick={() => {
                                  const nextVal = isTgEnabled ? 'false' : 'true';
                                  setSettingsForm((prev) => ({ ...prev, telegram_enabled: nextVal }));
                                  adminAction(
                                    '/api/admin/settings',
                                    'POST',
                                    { telegram_enabled: nextVal },
                                    nextVal === 'true'
                                      ? 'টেলিগ্রাম চালু হয়েছে — গ্রাহক অ্যাপ ও AI-তে এখন থেকে লিংক দেখাবে'
                                      : 'টেলিগ্রাম বন্ধ হয়েছে — গ্রাহক অ্যাপ ও AI-তে বন্ধ দেখাবে',
                                    { savedKeys: ['telegram_enabled'] }
                                  );
                                }}
                                className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-full border text-[11px] font-bold transition-colors disabled:opacity-50 ${
                                  isTgEnabled
                                    ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                                    : 'bg-rose-50 border-rose-200 text-rose-800'
                                }`}
                              >
                                <span>টেলিগ্রাম চালু/বন্ধ:</span>
                                <span
                                  className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                                    isTgEnabled ? 'bg-emerald-600' : 'bg-slate-400'
                                  }`}
                                >
                                  <span
                                    className={`inline-block h-3 w-3 transform rounded-full bg-white transition-transform ${
                                      isTgEnabled ? 'translate-x-3.5' : 'translate-x-0.5'
                                    }`}
                                  />
                                </span>
                                <span>{isTgEnabled ? 'চালু' : 'বন্ধ'}</span>
                              </button>
                            )}
                          </div>
                          <div className="flex gap-1.5">
                            <input
                              type="url"
                              value={draftLink}
                              onChange={(e) => setSettingsForm({ ...settingsForm, [linkKey]: e.target.value })}
                              placeholder={linkPlaceholder}
                              className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-mono-num"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                const raw = draftLink.trim();
                                const clean =
                                  linkKey === 'telegram_group_link' ? normalizeTelegramUrl(raw) : raw;
                                if (
                                  raw &&
                                  (!clean ||
                                    (linkKey === 'app_download_link' &&
                                      !/^https?:\/\/\S+$/i.test(clean)))
                                ) {
                                  notify(
                                    linkKey === 'telegram_group_link'
                                      ? 'সঠিক টেলিগ্রাম লিংক দিন (https://t.me/... বা @username)।'
                                      : 'সঠিক লিংক দিন (অবশ্যই http:// বা https:// দিয়ে শুরু হতে হবে)।',
                                    'err'
                                  );
                                  return;
                                }
                                adminAction(
                                  '/api/admin/settings',
                                  'POST',
                                  { [linkKey]: clean },
                                  'সফলভাবে সেট হয়েছে',
                                  { savedKeys: [linkKey] }
                                );
                              }}
                              className={`px-3 py-2 rounded-xl text-white text-xs font-bold shrink-0 shadow-sm disabled:opacity-50 ${
                                linkDirty
                                  ? 'bg-amber-600 hover:bg-amber-700'
                                  : 'bg-emerald-700 hover:bg-emerald-800'
                              }`}
                            >
                              সেট করুন
                            </button>
                          </div>
                          {isTgLink && (
                            <p className="text-[11px] text-slate-500">
                              {isTgEnabled
                                ? 'অবস্থা: টেলিগ্রাম চালু আছে — সেভ করা লিংকটি অ্যাপ ও AI-তে কাজ করছে।'
                                : 'অবস্থা: টেলিগ্রাম বন্ধ (সুইচ OFF) — লিংক সেভ থাকলেও অ্যাপ, চ্যাট ও AI-তে বন্ধ দেখাবে।'}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
                  {(
                    [
                      {
                        key: 'ai_enabled',
                        label: 'AI সাপোর্ট চালু',
                        fallback: 'true',
                        options: [
                          ['true', 'চালু (Enabled)'],
                          ['false', 'বন্ধ (Disabled)'],
                        ] as const,
                      },
                      {
                        key: 'password_reset_require_admin',
                        label: 'পাসওয়ার্ড রিসেটে অ্যাডমিন অনুমোদন',
                        fallback: 'true',
                        options: [
                          ['true', 'হ্যাঁ (অনুমোদন লাগবে)'],
                          ['false', 'না (তাৎক্ষণিক)'],
                        ] as const,
                      },
                      {
                        key: 'otp_require_admin_approval',
                        label: 'পেমেন্ট পরিবর্তনে অ্যাডমিন অনুমোদন',
                        fallback: 'false',
                        options: [
                          ['false', 'তাৎক্ষণিক (OTP-তেই)'],
                          ['true', 'হ্যাঁ (অ্যাডমিন অনুমোদন)'],
                        ] as const,
                      },
                    ] as const
                  ).map(({ key, label, fallback, options }) => {
                    const savedVal = String(overview?.settings?.[key] ?? fallback);
                    const draftVal = String(settingsForm[key] ?? overview?.settings?.[key] ?? fallback);
                    const isDirty = draftVal !== savedVal;
                    return (
                      <div key={key} className="space-y-1">
                        <label className="block text-xs font-semibold text-slate-600">{label}</label>
                        <div className="flex gap-1.5">
                          <select
                            value={draftVal}
                            onChange={(e) => setSettingsForm({ ...settingsForm, [key]: e.target.value })}
                            className={`flex-1 min-w-0 px-3 py-2 rounded-xl border text-sm bg-white ${
                              isDirty ? 'border-amber-500 ring-1 ring-amber-400' : 'border-slate-200'
                            }`}
                          >
                            {options.map(([val, text]) => (
                              <option key={val} value={val}>
                                {text}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              adminAction(
                                '/api/admin/settings',
                                'POST',
                                { [key]: draftVal },
                                'সফলভাবে সেট হয়েছে',
                                { savedKeys: [key] }
                              )
                            }
                            className={`px-3 py-2 rounded-xl text-white text-xs font-bold shrink-0 shadow-sm disabled:opacity-50 ${
                              isDirty
                                ? 'bg-amber-600 hover:bg-amber-700'
                                : 'bg-emerald-700 hover:bg-emerald-800'
                            }`}
                          >
                            সেট করুন
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {(() => {
                  const savedInst = String(overview?.settings?.ai_custom_instructions ?? '');
                  const draftInst = String(
                    settingsForm.ai_custom_instructions ?? overview?.settings?.ai_custom_instructions ?? ''
                  );
                  const instDirty = draftInst !== savedInst;
                  return (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label className="block text-xs font-semibold text-slate-600">
                          AI সহায়কের বিশেষ নির্দেশনা (AI Instructions)
                        </label>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            adminAction(
                              '/api/admin/settings',
                              'POST',
                              { ai_custom_instructions: draftInst },
                              'সফলভাবে সেট হয়েছে',
                              { savedKeys: ['ai_custom_instructions'] }
                            )
                          }
                          className={`px-3.5 py-1.5 rounded-xl text-white text-xs font-bold shrink-0 shadow-sm disabled:opacity-50 ${
                            instDirty
                              ? 'bg-amber-600 hover:bg-amber-700'
                              : 'bg-emerald-700 hover:bg-emerald-800'
                          }`}
                        >
                          সেট করুন
                        </button>
                      </div>
                      <textarea
                        rows={2}
                        value={draftInst}
                        onChange={(e) =>
                          setSettingsForm({ ...settingsForm, ai_custom_instructions: e.target.value })
                        }
                        placeholder="যেমন: গ্রাহকদের সর্বদা বিনয়ীভাবে উত্তর দিন..."
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                    </div>
                  );
                })()}

                {/* Admin-managed Quick Topics shown inside Customer Support Chat */}
                {(() => {
                  const rawTopics =
                    settingsForm.support_quick_topics ?? overview?.settings?.support_quick_topics ?? '[]';
                  const savedRawTopics = overview?.settings?.support_quick_topics ?? '[]';
                  let topicList: string[] = ['বিকাশ / নগদ পেমেন্ট নিয়ম', '২৪ ঘণ্টা লভ্যাংশ নিয়ম'];
                  try {
                    const parsed = JSON.parse(rawTopics);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                      topicList = parsed.map(String);
                    }
                  } catch {
                    // keep default
                  }
                  const topicsDirty = String(rawTopics) !== String(savedRawTopics);
                  const updateTopics = (next: string[]) =>
                    setSettingsForm({
                      ...settingsForm,
                      support_quick_topics: JSON.stringify(next),
                    });

                  return (
                    <div className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200 space-y-2.5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h3 className="font-bold text-xs sm:text-sm text-emerald-950">
                            গ্রাহক সেবা কুইক সাহায্য বাটন (AI চ্যাটের উপরে প্রদর্শিত)
                          </h3>
                          <p className="text-[11px] text-slate-600">
                            + যোগ বা × দিলে তাৎক্ষণিক সেভ হবে না; চূড়ান্ত করতে "সেট করুন" বাটনে চাপ দিন।
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            adminAction(
                              '/api/admin/settings',
                              'POST',
                              { support_quick_topics: JSON.stringify(topicList) },
                              'সফলভাবে সেট হয়েছে',
                              { savedKeys: ['support_quick_topics'] }
                            )
                          }
                          className={`px-3.5 py-1.5 rounded-xl text-white text-xs font-bold shrink-0 shadow-sm disabled:opacity-50 ${
                            topicsDirty
                              ? 'bg-amber-600 hover:bg-amber-700'
                              : 'bg-emerald-700 hover:bg-emerald-800'
                          }`}
                        >
                          সেট করুন
                        </button>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {topicList.map((topic, idx) => (
                          <span
                            key={`qt-${idx}`}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white border border-emerald-200 text-xs font-semibold text-slate-800"
                          >
                            {topic}
                            <button
                              type="button"
                              onClick={() => updateTopics(topicList.filter((_, i) => i !== idx))}
                              className="text-red-600 font-bold hover:text-red-800"
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={newQuickTopic}
                          onChange={(e) => setNewQuickTopic(e.target.value)}
                          placeholder="নতুন কুইক প্রশ্ন বা নিয়ম লিখুন (যেমন: রেফার বোনাস নিয়ম)"
                          className="flex-1 px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const val = newQuickTopic.trim();
                            if (!val) return;
                            if (!topicList.includes(val)) {
                              updateTopics([...topicList, val]);
                            }
                            setNewQuickTopic('');
                          }}
                          className="px-3 py-1.5 rounded-xl bg-emerald-700 text-white text-xs font-bold"
                        >
                          + যোগ
                        </button>
                      </div>
                    </div>
                  );
                })()}

                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full py-2.5 rounded-xl bg-emerald-700 text-white font-bold text-sm"
                  >
                    সেটিংস সংরক্ষণ করুন
                  </button>
                </form>

                {/* Master Feature Controls & Maintenance Mode (Instant Auto-Sync to Customer App) */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                  <div>
                    <h2 className="font-bold text-base text-slate-900">
                      সব ফিচার ও সিস্টেম নিয়ন্ত্রণ (চালু / বন্ধ)
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      অ্যাডমিন এখান থেকে অ্যাপের যেকোনো ফিচার তাৎক্ষণিক চালু বা বন্ধ করতে পারবেন এবং গ্রাহক অ্যাপে সাথে সাথে আপডেট হবে।
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    {(
                      [
                        ['topup_enabled', 'টপ-আপ / রিচার্জ'],
                        ['withdraw_enabled', 'টাকা প্রত্যাহার (Withdraw)'],
                        ['orders_enabled', 'নতুন পণ্য ক্রয় (Orders)'],
                        ['registration_enabled', 'নতুন সদস্য নিবন্ধন'],
                        ['referral_bonus_enabled', 'রেফারেল বোনাস'],
                        ['login_bonus_enabled', 'প্রথম লগইন বোনাস'],
                        ['ai_enabled', 'AI গ্রাহক সহায়তা'],
                        ['live_support_enabled', 'লাইভ এজেন্ট সহায়তা'],
                      ] as const
                    ).map(([flagKey, flagLabel]) => {
                      const savedIsOn = (overview?.settings?.[flagKey] ?? 'true') !== 'false';
                      const draftIsOn = (settingsForm[flagKey] ?? overview?.settings?.[flagKey] ?? 'true') !== 'false';
                      const flagDirty = draftIsOn !== savedIsOn;
                      return (
                        <div
                          key={flagKey}
                          className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
                        >
                          <span className="font-bold text-slate-800">{flagLabel}</span>
                          <div className="inline-flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                const nextVal = draftIsOn ? 'false' : 'true';
                                setSettingsForm((prev) => ({ ...prev, [flagKey]: nextVal }));
                              }}
                              className={`px-3 py-1 rounded-lg font-bold ${
                                draftIsOn
                                  ? 'bg-emerald-100 text-emerald-900'
                                  : 'bg-red-100 text-red-900'
                              } ${flagDirty ? 'ring-2 ring-amber-400' : ''}`}
                            >
                              {draftIsOn ? 'চালু' : 'বন্ধ'}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                const nextVal = draftIsOn ? 'true' : 'false';
                                adminAction(
                                  '/api/admin/settings',
                                  'POST',
                                  { [flagKey]: nextVal },
                                  `${flagLabel} ${nextVal === 'true' ? 'চালু' : 'বন্ধ'} করা হয়েছে।`,
                                  { savedKeys: [flagKey] }
                                );
                              }}
                              className={`px-3 py-1 rounded-lg font-bold text-white disabled:opacity-50 ${
                                flagDirty
                                  ? 'bg-amber-600 hover:bg-amber-700'
                                  : 'bg-emerald-700 hover:bg-emerald-800'
                              }`}
                            >
                              সেট করুন
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Maintenance Mode */}
                  {(() => {
                    const savedMaintOn = (overview?.settings?.maintenance_mode ?? 'false') === 'true';
                    const draftMaintOn =
                      (settingsForm.maintenance_mode ?? overview?.settings?.maintenance_mode ?? 'false') === 'true';
                    const maintDirty = draftMaintOn !== savedMaintOn;
                    const draftMaintMsg =
                      settingsForm.maintenance_message ?? overview?.settings?.maintenance_message ?? '';
                    const savedMaintMsg = overview?.settings?.maintenance_message ?? '';
                    return (
                      <div className="p-3.5 rounded-xl bg-red-50/70 border border-red-200 space-y-2.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="font-bold text-red-900">সিস্টেম রক্ষণাবেক্ষণ মোড (Maintenance Mode)</p>
                            <p className="text-[11px] text-red-700">
                              চালু থাকলে গ্রাহক অ্যাপ সাময়িকভাবে রক্ষণাবেক্ষণ বার্তা দেখাবে, তবে অ্যাডমিন প্যানেল সচল থাকবে।
                            </p>
                          </div>
                          <div className="inline-flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() =>
                                setSettingsForm((prev) => ({
                                  ...prev,
                                  maintenance_mode: draftMaintOn ? 'false' : 'true',
                                }))
                              }
                              className={`px-3 py-1.5 rounded-lg font-bold ${
                                draftMaintOn ? 'bg-red-600 text-white' : 'bg-slate-800 text-white'
                              } ${maintDirty ? 'ring-2 ring-amber-400' : ''}`}
                            >
                              {draftMaintOn ? 'চালু আছে' : 'বন্ধ আছে'}
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={async () => {
                                const nextVal = draftMaintOn ? 'true' : 'false';
                                const syncOk = await syncMaintenanceModeToFirestore(
                                  draftMaintOn,
                                  draftMaintMsg,
                                  true
                                ).catch(() => false);
                                if (!syncOk) {
                                  notify(
                                    'রক্ষণাবেক্ষণ মোড Firebase-এ সিঙ্ক হয়নি। সংযোগ ও অ্যাডমিন সেশন যাচাই করে আবার চেষ্টা করুন।',
                                    'err'
                                  );
                                  return;
                                }
                                await adminAction(
                                  '/api/admin/settings',
                                  'POST',
                                  {
                                    maintenance_mode: nextVal,
                                    maintenance_message: draftMaintMsg,
                                  },
                                  `রক্ষণাবেক্ষণ মোড ${draftMaintOn ? 'চালু' : 'বন্ধ'} করা হয়েছে (Firebase ও সব ডিভাইসে সিঙ্ক হয়েছে)।`,
                                  { savedKeys: ['maintenance_mode', 'maintenance_message'] }
                                );
                              }}
                              className={`px-3.5 py-1.5 rounded-lg font-bold text-white disabled:opacity-50 ${
                                maintDirty
                                  ? 'bg-amber-600 hover:bg-amber-700'
                                  : 'bg-emerald-700 hover:bg-emerald-800'
                              }`}
                            >
                              সেট করুন
                            </button>
                          </div>
                        </div>
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={draftMaintMsg}
                            onChange={(e) =>
                              setSettingsForm({ ...settingsForm, maintenance_message: e.target.value })
                            }
                            placeholder="রক্ষণাবেক্ষণ বার্তা লিখুন..."
                            className="flex-1 px-3 py-1.5 rounded-xl border border-red-200 bg-white text-xs"
                          />
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              const syncOk = await syncMaintenanceModeToFirestore(
                                savedMaintOn,
                                draftMaintMsg,
                                true
                              ).catch(() => false);
                              if (!syncOk) {
                                notify(
                                  'রক্ষণাবেক্ষণ বার্তা Firebase-এ সিঙ্ক হয়নি। সংযোগ ও অ্যাডমিন সেশন যাচাই করে আবার চেষ্টা করুন।',
                                  'err'
                                );
                                return;
                              }
                              await adminAction(
                                '/api/admin/settings',
                                'POST',
                                { maintenance_message: draftMaintMsg },
                                'রক্ষণাবেক্ষণ বার্তা সংরক্ষিত ও Firebase-এ সিঙ্ক হয়েছে।',
                                { savedKeys: ['maintenance_message'] }
                              );
                            }}
                            className="px-3 py-1.5 rounded-xl bg-slate-900 text-white font-bold"
                          >
                            বার্তা সেভ
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* Version Control & Rollback Manager */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="font-bold text-base text-slate-900">
                        ভার্সন কন্ট্রোল ও রোলব্যাক (Version Control & Rollback)
                      </h2>
                      <p className="text-xs text-slate-500">
                        বর্তমান সক্রিয় ভার্সন: <strong className="font-mono-num">{overview?.settings?.config_version || '1'}</strong> · যেকোনো পূর্বের সেটিংস ও পণ্য ভার্সনে এক ক্লিকে ফিরে যান।
                      </p>
                    </div>
                  </div>
                  {(overview?.configVersions || []).length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">
                      সেটিংস বা পণ্য আপডেট করলে স্বয়ংক্রিয়ভাবে ভার্সন স্ন্যাপশট এখানে সংরক্ষিত হবে।
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto text-xs">
                      {(overview?.configVersions || []).map((v: any) => (
                        <div key={v.version_id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="font-bold text-slate-800">
                              {v.summary_bn} <span className="font-mono-num text-[11px] text-emerald-700">({v.version_id})</span>
                            </p>
                            <p className="text-[11px] text-slate-500">
                              Config #{v.config_version} · {v.created_by} · {formatDateTimeBn(v.created_at)}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              adminAction(
                                `/api/admin/config-versions/${encodeURIComponent(v.version_id)}/rollback`,
                                'POST',
                                {},
                                `ভার্সন ${v.version_id}-এ রোলব্যাক সম্পন্ন হয়েছে!`
                              )
                            }
                            className="px-3 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-950 font-bold"
                          >
                            রোলব্যাক করুন
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Secret-Password Protected Admin Security & Credential Settings */}
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const secPayload: Record<string, any> = {
                      currentSecretOrPassword: adminSecurityForm.currentSecretOrPassword,
                      newPhone: adminSecurityForm.newPhone.trim() || undefined,
                      newPasscode: adminSecurityForm.newPasscode.trim() || undefined,
                      newRecoverySecretCode:
                        adminSecurityForm.newRecoverySecretCode.trim() || undefined,
                    };
                    for (const k of [
                      'password_reset_require_admin',
                      'otp_require_admin_approval',
                      'ai_referral_code_share_enabled',
                      'agent_referral_code_share_enabled',
                    ] as const) {
                      const val = settingsForm[k] ?? overview?.settings?.[k];
                      if (val !== undefined) {
                        secPayload[k] = val === 'true';
                      }
                    }
                    const res = await adminAction(
                      '/api/admin/security-settings',
                      'POST',
                      secPayload,
                      'গোপন পাসওয়ার্ড যাচাইসহ অ্যাডমিন নিরাপত্তা সেটিংস আপডেট হয়েছে!'
                    );
                    if (res) {
                      if (adminSecurityForm.newPasscode.trim()) {
                        await syncFirebaseAdminPassword(
                          adminSecurityForm.currentSecretOrPassword,
                          adminSecurityForm.newPasscode.trim()
                        );
                      }
                      if (adminSecurityForm.newPhone.trim()) {
                        await syncAdminPrimaryPhoneInFirestore(adminSecurityForm.newPhone.trim());
                      }
                      setAdminSecurityForm({
                        currentSecretOrPassword: '',
                        newPhone: '',
                        newPasscode: '',
                        newRecoverySecretCode: '',
                      });
                    }
                  }}
                  className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3"
                >
                  <div>
                    <h2 className="font-bold text-base text-slate-900 flex items-center gap-2">
                      <KeyRound className="w-4 h-4 text-[#C8102E]" />
                      গোপন পাসওয়ার্ড ও অ্যাডমিন নিরাপত্তা সেটিংস
                    </h2>
                    <p className="text-xs text-slate-500 mt-0.5">
                      অ্যাডমিন মোবাইল নম্বর, অ্যাডমিন পাসওয়ার্ড, গোপন রিকভারি কোড অথবা নিরাপত্তা নীতিমালা পরিবর্তন করতে বর্তমান অ্যাডমিন পাসওয়ার্ড বা গোপন কোড দিয়ে যাচাই করুন।
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">
                        বর্তমান পাসওয়ার্ড বা গোপন রিকভারি কোড <span className="text-red-600">*</span>
                      </label>
                      <input
                        type="password"
                        required
                        value={adminSecurityForm.currentSecretOrPassword}
                        onChange={(e) =>
                          setAdminSecurityForm({
                            ...adminSecurityForm,
                            currentSecretOrPassword: e.target.value,
                          })
                        }
                        placeholder="বর্তমান অ্যাডমিন পাসওয়ার্ড / গোপন কোড"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-600 mb-1">
                        নতুন অ্যাডমিন মোবাইল নম্বর (ঐচ্ছিক)
                      </label>
                      <input
                        type="tel"
                        value={adminSecurityForm.newPhone}
                        onChange={(e) =>
                          setAdminSecurityForm({ ...adminSecurityForm, newPhone: e.target.value })
                        }
                        placeholder="01XXXXXXXXX"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-sm"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-600 mb-1">
                        নতুন অ্যাডমিন পাসওয়ার্ড (ঐচ্ছিক, ৬+ অক্ষর)
                      </label>
                      <input
                        type="password"
                        minLength={6}
                        value={adminSecurityForm.newPasscode}
                        onChange={(e) =>
                          setAdminSecurityForm({ ...adminSecurityForm, newPasscode: e.target.value })
                        }
                        placeholder="নতুন পাসওয়ার্ড"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-600 mb-1">
                        নতুন গোপন রিকভারি কোড (ঐচ্ছিক, ৬+ অক্ষর)
                      </label>
                      <input
                        type="password"
                        minLength={6}
                        value={adminSecurityForm.newRecoverySecretCode}
                        onChange={(e) =>
                          setAdminSecurityForm({
                            ...adminSecurityForm,
                            newRecoverySecretCode: e.target.value,
                          })
                        }
                        placeholder="নতুন গোপন রিকভারি কোড"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1 text-xs">
                    {(
                      [
                        ['password_reset_require_admin', 'পাসওয়ার্ড রিসেটে অ্যাডমিন অনুমোদন বাধ্যতামূলক'],
                        ['otp_require_admin_approval', 'সদস্য OTP/পেমেন্ট পরিবর্তনে অ্যাডমিন অনুমোদন'],
                        ['ai_referral_code_share_enabled', 'AI সাপোর্ট যাচাই করে রেফার কোড দিতে পারবে'],
                        ['agent_referral_code_share_enabled', 'লাইভ এজেন্ট যাচাই করে রেফার কোড দিতে পারবে'],
                      ] as const
                    ).map(([secKey, secLabel]) => {
                      const checked =
                        (settingsForm[secKey] ?? overview?.settings?.[secKey] ?? 'true') !== 'false';
                      return (
                        <label
                          key={secKey}
                          className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-50 border border-slate-200 cursor-pointer"
                        >
                          <span className="font-semibold text-slate-800">{secLabel}</span>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setSettingsForm((prev) => ({
                                ...prev,
                                [secKey]: e.target.checked ? 'true' : 'false',
                              }))
                            }
                            className="w-4 h-4 accent-[#C8102E] shrink-0"
                          />
                        </label>
                      );
                    })}
                  </div>
                  <button
                    type="submit"
                    disabled={busy || !adminSecurityForm.currentSecretOrPassword.trim()}
                    className="w-full py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-bold text-sm"
                  >
                    গোপন পাসওয়ার্ড যাচাই করে নিরাপত্তা পরিবর্তন সংরক্ষণ করুন
                  </button>
                </form>
              </div>

              <div className="space-y-6">
                <form
                  noValidate
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!noticeForm.title_bn.trim() || !noticeForm.body_bn.trim()) {
                      notify('বিজ্ঞপ্তির শিরোনাম ও বিস্তারিত বার্তা লিখুন।', 'err');
                      return;
                    }
                    const created = await adminAction(
                      '/api/admin/notifications',
                      'POST',
                      noticeForm,
                      'বিজ্ঞপ্তি প্রকাশ করা হয়েছে!',
                      { actionKey: 'create-notice' }
                    );
                    if (created) {
                      setNoticeForm({ title_bn: '', body_bn: '' });
                    }
                  }}
                  className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 h-fit"
                >
                  <h2 className="font-bold text-base">গ্রাহকদের জন্য নতুন বিজ্ঞপ্তি পাঠান</h2>
                  <input
                    required
                    placeholder="বিজ্ঞপ্তির শিরোনাম"
                    value={noticeForm.title_bn}
                    onChange={(e) => setNoticeForm({ ...noticeForm, title_bn: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                  <textarea
                    required
                    rows={4}
                    placeholder="বিজ্ঞপ্তির বিস্তারিত বার্তা লিখুন..."
                    value={noticeForm.body_bn}
                    onChange={(e) => setNoticeForm({ ...noticeForm, body_bn: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full py-2.5 rounded-xl bg-orange-500 disabled:opacity-60 text-white font-bold text-sm"
                  >
                    {busyActionKey === 'create-notice' ? 'প্রকাশ হচ্ছে...' : 'বিজ্ঞপ্তি প্রকাশ করুন'}
                  </button>
                </form>

                {/* Published Notices Management (Edit / Delete) */}
                <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                  <h3 className="font-bold text-base">
                    প্রকাশিত বিজ্ঞপ্তি তালিকা ({(overview?.notifications || []).length})
                  </h3>
                  {(overview?.notifications || []).length === 0 ? (
                    <p className="text-xs text-slate-500 py-4 text-center">কোনো বিজ্ঞপ্তি এখনো প্রকাশিত হয়নি।</p>
                  ) : (
                    <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                      {(overview?.notifications || []).map((n: NotificationItem) => {
                        const isEdit = editingNotice && editingNotice.id === n.id;
                        return (
                          <div key={n.id} className="p-3 rounded-xl border border-slate-200 bg-slate-50 space-y-2 text-xs">
                            {isEdit ? (
                              <div className="space-y-2">
                                <input
                                  value={editingNotice.title_bn}
                                  onChange={(e) =>
                                    setEditingNotice({ ...editingNotice, title_bn: e.target.value })
                                  }
                                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-bold"
                                />
                                <textarea
                                  rows={2}
                                  value={editingNotice.body_bn}
                                  onChange={(e) =>
                                    setEditingNotice({ ...editingNotice, body_bn: e.target.value })
                                  }
                                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                                />
                                <div className="flex gap-2">
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={async () => {
                                      const res = await adminAction(
                                        `/api/admin/notifications/${n.id}`,
                                        'PATCH',
                                        {
                                          title_bn: editingNotice.title_bn,
                                          body_bn: editingNotice.body_bn,
                                        },
                                        'বিজ্ঞপ্তি সম্পাদিত ও আপডেট হয়েছে।'
                                      );
                                      if (res) setEditingNotice(null);
                                    }}
                                    className="px-3 py-1 rounded-lg bg-emerald-700 text-white font-bold"
                                  >
                                    সংরক্ষণ
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingNotice(null)}
                                    className="px-3 py-1 rounded-lg bg-slate-200 text-slate-700 font-bold"
                                  >
                                    বাতিল
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <>
                                <div className="flex items-start justify-between gap-2">
                                  <p className="font-bold text-slate-900">{n.title_bn}</p>
                                  <span className="text-[10px] text-slate-400 font-mono-num shrink-0">
                                    {formatDateTimeBn(n.created_at)}
                                  </span>
                                </div>
                                <p className="text-slate-700 leading-relaxed">{n.body_bn}</p>
                                <div className="flex gap-2 pt-1">
                                  <button
                                    type="button"
                                    onClick={() => setEditingNotice({ ...n })}
                                    className="px-2.5 py-1 rounded-lg bg-blue-100 text-blue-900 font-bold"
                                  >
                                    এডিট
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                      adminAction(
                                        `/api/admin/notifications/${n.id}`,
                                        'DELETE',
                                        undefined,
                                        'বিজ্ঞপ্তি স্থায়ীভাবে মুছে ফেলা হয়েছে।'
                                      )
                                    }
                                    className="px-2.5 py-1 rounded-lg bg-red-600 text-white font-bold"
                                  >
                                    ডিলিট
                                  </button>
                                </div>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* 9. AUDIT LOGS & BACKUP / RESTORE (§22) */}
          {tab === 'audit_backups' && (
            <div className="space-y-6">
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="font-bold text-base">স্বয়ংক্রিয় দৈনিক ব্যাকআপ ও পুনরুদ্ধার</h2>
                    <p className="text-xs text-slate-500">
                      সর্বশেষ দৈনিক ব্যাকআপ: <strong>{stats.lastDailyBackupDate || 'এখনো হয়নি'}</strong> · অবস্থা:{' '}
                      <strong>{stats.lastBackupStatus || 'স্বাভাবিক'}</strong> (৩০ দিন সংরক্ষিত)
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        adminAction(
                          '/api/admin/backups/daily-run',
                          'POST',
                          {},
                          'আজকের দৈনিক SQLite + JSON ব্যাকআপ সম্পন্ন হয়েছে!'
                        )
                      }
                      className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <RefreshCw className="w-4 h-4" />
                      দৈনিক ব্যাকআপ চালান
                    </button>
                    <button
                      type="button"
                      onClick={handleExportMembersCsv}
                      className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm"
                      title="সকল সদস্যের তথ্য CSV / Excel ফাইলে ডাউনলোড করুন"
                    >
                      <Download className="w-4 h-4" />
                      সদস্য CSV এক্সপোর্ট
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        adminAction(
                          '/api/admin/backups',
                          'POST',
                          { backupName: `FRUVELLA_Backup_${Date.now()}` },
                          'সম্পূর্ণ তথ্যভান্ডারের ব্যাকআপ তৈরি হয়েছে!'
                        )
                      }
                      className="px-4 py-2 rounded-xl bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <DatabaseBackup className="w-4 h-4" />
                      নতুন ম্যানুয়াল ব্যাকআপ
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-slate-100 text-sm">
                  {backups.map((b) => (
                    <div key={b.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-semibold">{b.backup_name}</p>
                        <p className="text-xs text-slate-500">{formatDateTimeBn(b.created_at)}</p>
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleDownloadBackup(b.id, b.backup_name)}
                          className="px-3 py-1.5 rounded-lg bg-slate-100 disabled:opacity-60 text-slate-800 text-xs font-bold inline-flex items-center gap-1"
                        >
                          <Download className="w-3.5 h-3.5" />
                          {busyActionKey === `backup-dl-${b.id}` ? 'ডাউনলোড হচ্ছে...' : 'ডাউনলোড'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setRestoreConfirmError('');
                            setPendingRestoreConfirm({
                              mode: 'id',
                              backupId: b.id,
                              backupName: String(b.backup_name || `Backup #${b.id}`),
                            });
                          }}
                          className="px-3 py-1.5 rounded-lg bg-amber-100 disabled:opacity-60 text-amber-900 text-xs font-bold"
                        >
                          {busyActionKey === `backup-restore-${b.id}` ? 'পুনরুদ্ধার হচ্ছে...' : 'পুনরুদ্ধার করুন'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="pt-3 border-t border-slate-100 space-y-2">
                  <p className="text-xs font-bold text-slate-700">অথবা ব্যাকআপ JSON পেস্ট করে পুনরুদ্ধার করুন:</p>
                  <textarea
                    rows={3}
                    value={restoreJsonInput}
                    onChange={(e) => {
                      setRestoreJsonInput(e.target.value);
                      if (restoreConfirmError) setRestoreConfirmError('');
                    }}
                    placeholder='{"version":"1.0","tables":{...}}'
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono-num text-xs"
                  />
                  {restoreConfirmError && !pendingRestoreConfirm && (
                    <p className="text-xs font-semibold text-red-600">{restoreConfirmError}</p>
                  )}
                  <button
                    type="button"
                    disabled={!restoreJsonInput.trim() || busy}
                    onClick={() => {
                      const raw = restoreJsonInput.trim();
                      try {
                        const parsed = JSON.parse(raw);
                        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !parsed.tables || typeof parsed.tables !== 'object') {
                          setRestoreConfirmError('অবৈধ ব্যাকআপ ফরম্যাট: JSON ফাইলের ভেতরে সঠিক "tables" অংশ থাকতে হবে।');
                          return;
                        }
                        setRestoreConfirmError('');
                        setPendingRestoreConfirm({ mode: 'json', snapshotJson: raw });
                      } catch {
                        setRestoreConfirmError('JSON ফরম্যাটটি সঠিক নয় বা ক্ষতিগ্রস্ত। দয়া করে সঠিক ব্যাকআপ JSON পেস্ট করুন।');
                      }
                    }}
                    className="px-4 py-2 rounded-xl bg-orange-500 text-white text-xs font-bold inline-flex items-center gap-1.5"
                  >
                    <Upload className="w-3.5 h-3.5" /> JSON থেকে পুনরুদ্ধার
                  </button>
                </div>

                {pendingRestoreConfirm && (
                  <div className="fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
                    <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-amber-200 p-5 space-y-4">
                      <div className="space-y-1.5">
                        <h3 className="text-base font-extrabold text-red-700">
                          সতর্কবার্তা: ডাটাবেস রিস্টোর নিশ্চিত করুন
                        </h3>
                        <p className="text-xs text-slate-700 leading-relaxed">
                          {pendingRestoreConfirm.mode === 'id'
                            ? `"${pendingRestoreConfirm.backupName}" ব্যাকআপ থেকে রিস্টোর করলে বর্তমান SQLite ডাটাবেসের সংশ্লিষ্ট টেবিলগুলোর সব তথ্য প্রতিস্থাপিত হবে।`
                            : 'পেস্ট করা JSON ব্যাকআপ থেকে রিস্টোর করলে বর্তমান SQLite ডাটাবেসের সংশ্লিষ্ট টেবিলগুলোর সব তথ্য প্রতিস্থাপিত হবে।'}
                        </p>
                        <p className="text-xs font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                          আগে একটি নতুন ব্যাকআপ নিয়ে রাখুন। নিশ্চিত না হলে বাতিল করুন।
                        </p>
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setPendingRestoreConfirm(null)}
                          className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold"
                        >
                          বাতিল
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            const target = pendingRestoreConfirm;
                            setPendingRestoreConfirm(null);
                            if (target.mode === 'id') {
                              await adminAction(
                                '/api/admin/backups/restore',
                                'POST',
                                { backupId: target.backupId },
                                'তথ্যভান্ডার সফলভাবে পুনরুদ্ধার করা হয়েছে!',
                                { actionKey: `backup-restore-${target.backupId}` }
                              );
                            } else {
                              await adminAction(
                                '/api/admin/backups/restore',
                                'POST',
                                { snapshotJson: target.snapshotJson },
                                'JSON ব্যাকআপ থেকে তথ্য পুনরুদ্ধার সম্পন্ন!'
                              );
                            }
                          }}
                          className="px-4 py-2 rounded-xl bg-red-600 text-white text-xs font-bold"
                        >
                          হ্যাঁ, রিস্টোর করুন
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <h2 className="font-bold text-base flex items-center gap-2">
                  <History className="w-4 h-4 text-emerald-700" />
                  অ্যাডমিনের গুরুত্বপূর্ণ কাজের সম্পূর্ণ ইতিহাস ({auditLogs.length})
                </h2>
                <div className="divide-y divide-slate-100 text-xs max-h-96 overflow-y-auto">
                  {auditLogs.map((a) => (
                    <div key={a.id} className="py-2 flex justify-between gap-2">
                      <div>
                        <span className="font-bold text-emerald-800">{a.action}</span> ·{' '}
                        <span>{a.target_type} ({a.target_id})</span> ·{' '}
                        <span className="text-slate-500">{a.details_json}</span>
                      </div>
                      <span className="text-slate-400 shrink-0">{formatDateTimeBn(a.created_at)}</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-red-200 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-bold text-base text-red-900 flex items-center gap-2">
                    <Shield className="w-4 h-4 text-red-600" />
                    সিস্টেম ত্রুটি ও সুরক্ষা লগ ({(overview?.errorLogs || []).length})
                  </h2>
                  {(overview?.errorLogs || []).length > 0 && (
                    confirmClearErrorLogs ? (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            setBusyActionKey('clear-error-logs');
                            try {
                              const res = await apiFetch(
                                '/api/admin/error-logs/clear',
                                { method: 'POST' },
                                getAdminToken() || undefined
                              );
                              setConfirmClearErrorLogs(false);
                              if (Number(res?.remaining || 0) === 0) {
                                setOverview((prev: any) => (prev ? { ...prev, errorLogs: [] } : prev));
                                notify(res?.message || 'সব সিস্টেম ত্রুটি লগ পরিষ্কার করা হয়েছে।', 'ok');
                              } else {
                                notify(res?.message || 'কিছু লগ এখনো বাকি আছে।', 'err');
                              }
                              await loadData(true);
                            } catch (err: any) {
                              notify(err?.message || 'লগ পরিষ্কার করা যায়নি।', 'err');
                            } finally {
                              setBusy(false);
                              setBusyActionKey(null);
                            }
                          }}
                          className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-[11px] font-bold transition"
                        >
                          {busyActionKey === 'clear-error-logs' ? 'পরিষ্কার হচ্ছে...' : 'নিশ্চিত মুছুন'}
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setConfirmClearErrorLogs(false)}
                          className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold transition"
                        >
                          বাতিল
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmClearErrorLogs(true)}
                        className="px-2.5 py-1 rounded-lg bg-red-100 hover:bg-red-200 text-red-800 text-[11px] font-bold transition"
                      >
                        লগ পরিষ্কার করুন
                      </button>
                    )
                  )}
                </div>
                {(overview?.errorLogs || []).length === 0 ? (
                  <p className="text-xs text-slate-500">কোনো সিস্টেম ত্রুটি রেকর্ড নেই — সব কার্যক্রম স্বাভাবিক রয়েছে।</p>
                ) : (
                  <div className="divide-y divide-slate-100 text-xs max-h-80 overflow-y-auto">
                    {(overview?.errorLogs || []).map((errLog: any) => (
                      <div key={errLog.id} className="py-2 flex flex-wrap justify-between gap-2">
                        <div>
                          <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-800 font-bold text-[10px] mr-1.5">
                            {errLog.severity || 'error'}
                          </span>
                          <span className="font-bold text-slate-800">{errLog.source}:{errLog.action}</span> ·{' '}
                          <span className="text-red-700">{errLog.message}</span>
                        </div>
                        <span className="text-slate-400 shrink-0">{formatDateTimeBn(errLog.created_at)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {pendingArchiveMessage && (
        <div className="fixed inset-0 z-[100] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-red-200 p-5 space-y-4">
            <div className="space-y-1.5">
              <h3 className="text-base font-extrabold text-red-800">
                বার্তাটি ডিলিট নিশ্চিত করুন
              </h3>
              <p className="text-xs text-slate-700 leading-relaxed">
                ডিলিট করলে এই বার্তাটি আর্কাইভ ও লুকানো হবে — ডাটাবেস থেকে স্থায়ীভাবে মুছে যাবে না।
              </p>
              {pendingArchiveMessage.content && (
                <div className="text-xs bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-slate-800 break-words whitespace-pre-wrap">
                  {pendingArchiveMessage.senderName ? (
                    <span className="font-bold">{pendingArchiveMessage.senderName}: </span>
                  ) : null}
                  {pendingArchiveMessage.content}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => setPendingArchiveMessage(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-bold"
              >
                বাতিল
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  const target = pendingArchiveMessage;
                  setPendingArchiveMessage(null);
                  await adminAction(
                    `/api/support-desk/messages/${target.id}/delete`,
                    'POST',
                    {
                      ticketId: target.ticketId,
                      docId: target.docId,
                    },
                    'বার্তাটি আর্কাইভ ও লুকানো হয়েছে (ডাটাবেস থেকে স্থায়ীভাবে মুছে যায়নি)।'
                  );
                }}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold"
              >
                হ্যাঁ, ডিলিট করুন
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
