import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Headphones,
  Send,
  CheckCircle2,
  UserCheck,
  Clock,
  KeyRound,
  ArrowLeft,
  ShieldCheck,
  Lock,
  Paperclip,
  ImagePlus,
  Loader2,
  X,
  Download,
  ArrowUpRight,
} from 'lucide-react';
import {
  apiFetch,
  apiStreamFetch,
  formatDateTimeBn,
  getGuestSupportId,
  getGuestSupportToken,
  isFirebaseDirectMode,
  isFirestoreAuthoritativePath,
  isMemberSupportUsingServer,
  resolveApiUrl,
  SERVER_BUSY_BN,
  setGuestSupportId,
} from '../api.ts';
import { SupportMessage, SupportNavTarget, SupportTicket } from '../types.ts';
import { onAuthStateChanged } from 'firebase/auth';
import { collection, doc, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { auth, authPersistenceReady, db } from '../firebase.ts';
import { invalidateFirebaseReadCaches, warmSupportAiCaches } from '../lib/firebaseBackend.ts';
import {
  ChatMediaItem,
  compressImageToDataUrl,
  PendingMediaThumb,
  uploadMediaDataUrlToFirestore,
} from '../lib/firebaseMedia';
import { localizeMessage, translateTicketStatus, useLang } from '../lib/i18n.tsx';
import {
  AGENT_HANDOFF_QUESTION_BN,
  APP_DOWNLOAD_URL,
  APP_TELEGRAM_PROMO_BN,
  IMAGE_ACK_1_BN,
  IMAGE_ACK_2_BN,
  replaceSupportLinksInText,
  resolveSupportLinks,
  withSupportFooter,
} from '../lib/clientSupportAi.ts';
import {
  AGENT_HANDOFF_CANCELLED_BN,
  AGENT_HANDOFF_DECLINED_BN,
  AGENT_HANDOFF_DONE_BN,
  AGENT_WAIT_MS,
  isHandoffCancel,
  isHandoffPromptMessage,
  normalizeTelegramUrl,
  resolveEffectiveTelegramUrl,
  SUPPORT_NAV_LABELS_BN,
  TELEGRAM_CLOSED_REPLY_BN,
} from '../lib/agentHandoffShared.ts';
import { subscribeAppSettingsFromFirestore } from '../lib/firebaseCatalogSync.ts';

interface SupportCenterProps {
  mode?: 'customer' | 'guest' | 'guest_reset';
  initialSubMode?: 'ai' | 'agent' | 'password';
  hidePasswordResetTab?: boolean;
  quickTopics?: string[];
  appDownloadLink?: string;
  telegramEnabled?: boolean;
  telegramGroupLink?: string;
  defaultPhone?: string;
  memberKey?: string;
  onBackToLogin?: (prefillPhone?: string) => void;
  onNavigateSection?: (target: SupportNavTarget) => void;
}

type SupportViewMode = 'chat' | 'password';

const DEFAULT_QUICK_TOPICS_BN = ['বিকাশ / নগদ পেমেন্ট নিয়ম', '২৪ ঘণ্টা লভ্যাংশ নিয়ম'];
const DEFAULT_QUICK_TOPICS_EN = ['bKash / Nagad Payment Rules', '24h Profit Schedule Rules'];

function parseQuickTopicsSetting(raw: unknown, isBn: boolean): string[] {
  const defaults = isBn ? DEFAULT_QUICK_TOPICS_BN : DEFAULT_QUICK_TOPICS_EN;
  if (Array.isArray(raw)) {
    const clean = raw.map((x) => String(x || '').trim()).filter(Boolean);
    return clean.length > 0 ? clean : defaults;
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const clean = parsed.map((x) => String(x || '').trim()).filter(Boolean);
        return clean.length > 0 ? clean : defaults;
      }
    } catch {
      const split = raw
        .split(/[\n,]+/)
        .map((x) => x.trim())
        .filter(Boolean);
      if (split.length > 0) return split;
    }
  }
  return defaults;
}

export function SupportCenter({
  mode = 'customer',
  initialSubMode,
  hidePasswordResetTab = false,
  quickTopics: quickTopicsProp,
  appDownloadLink,
  telegramEnabled,
  telegramGroupLink,
  defaultPhone = '',
  memberKey = '',
  onBackToLogin,
  onNavigateSection,
}: SupportCenterProps) {
  const { isBn } = useLang();
  const isGuest = mode !== 'customer';
  const [authUid, setAuthUid] = useState<string | null>(() => auth.currentUser?.uid || null);
  const [viewMode, setViewMode] = useState<SupportViewMode>(
    !hidePasswordResetTab && (initialSubMode === 'password' || mode === 'guest_reset')
      ? 'password'
      : 'chat'
  );

  // Never share a single localStorage bucket across different member accounts.
  const rawMemberScope = !isGuest
    ? String(memberKey || authUid || defaultPhone || '').trim()
    : '';
  const safeMemberScope = rawMemberScope.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  const threadKey = isGuest
    ? `guest_${getGuestSupportId() || 'default'}`
    : safeMemberScope
    ? `member_${safeMemberScope}`
    : '';
  const cacheStorageKey = threadKey ? `fruvella_support_cache_${threadKey}` : null;
  const outboxStorageKey = threadKey ? `fruvella_support_outbox_${threadKey}` : null;

  function readLocalMessages(key: string | null): SupportMessage[] {
    if (!key) return [];
    try {
      const raw = window.localStorage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function writeLocalMessages(key: string | null, list: SupportMessage[]) {
    if (!key) return;
    try {
      window.localStorage.setItem(key, JSON.stringify(list.slice(-200)));
    } catch {
      // ignore storage errors
    }
  }

  function dedupeSupportMessages(list: SupportMessage[]): SupportMessage[] {
    const seenDocIds = new Set<string>();
    const seenClientIds = new Set<string>();
    const seenPositiveIds = new Set<number>();
    const seenRecentContent: {
      sender: string;
      content: string;
      ts: number;
      docId: string;
      clientId: string;
    }[] = [];
    const out: SupportMessage[] = [];

    for (const item of list) {
      const docId = item.doc_id ? String(item.doc_id).trim() : '';
      const clientId = item.client_id ? String(item.client_id).trim() : '';
      const numId = Number(item.id || 0);
      if (docId && seenDocIds.has(docId)) continue;
      if (clientId && seenClientIds.has(clientId)) continue;
      if (numId > 0 && seenPositiveIds.has(numId)) continue;

      const cleanContent = String(item.content || '').trim();
      const ts = Date.parse(String(item.created_at || '')) || 0;
      if (
        cleanContent &&
        !item.media_url &&
        item.id !== -999999 &&
        item.id !== -999998 &&
        seenRecentContent.some((prev) => {
          if (docId && prev.docId && docId !== prev.docId) return false;
          if (clientId && prev.clientId && clientId !== prev.clientId) return false;
          return (
            prev.sender === item.sender_type &&
            prev.content === cleanContent &&
            Math.abs(ts - prev.ts) < 15000
          );
        })
      ) {
        continue;
      }

      if (docId) seenDocIds.add(docId);
      if (clientId) seenClientIds.add(clientId);
      if (numId > 0) seenPositiveIds.add(numId);
      if (cleanContent && !item.media_url && item.id !== -999999 && item.id !== -999998) {
        seenRecentContent.push({
          sender: item.sender_type,
          content: cleanContent,
          ts,
          docId,
          clientId,
        });
      }
      out.push(item);
    }
    return out;
  }

  function mergeWithQueued(remoteList: SupportMessage[], currentQueued?: SupportMessage[]): SupportMessage[] {
    const queued = (currentQueued ?? readLocalMessages(outboxStorageKey)).filter(
      (q) =>
        !remoteList.some(
          (r) =>
            (q.client_id && r.client_id === q.client_id) ||
            ((r.sender_type === 'member' || r.sender_type === 'user') &&
              r.content === q.content &&
              Math.abs(Date.parse(r.created_at) - Date.parse(q.created_at)) < 120000)
        )
    );
    writeLocalMessages(outboxStorageKey, queued);
    const merged = [...remoteList.map((m) => ({ ...m, delivery_status: 'sent' as const })), ...queued];
    merged.sort((a, b) => {
      const ta = Date.parse(a.created_at) || 0;
      const tb = Date.parse(b.created_at) || 0;
      if (ta !== tb) return ta - tb;
      return Number(a.id || 0) - Number(b.id || 0);
    });
    return dedupeSupportMessages(merged);
  }

  function mergeConfirmedAndRemoteMessages(
    existingList: SupportMessage[],
    remoteList: SupportMessage[],
    hiddenDocIds?: string[]
  ): SupportMessage[] {
    const hiddenSet = new Set((hiddenDocIds || []).map((id) => String(id || '').trim()).filter(Boolean));
    const cleanFilter = (m: SupportMessage) => {
      if (!m || m.id === -999999 || m.id === -999998) return false;
      if (m.delivery_status === 'queued') return false;
      if (Number(m.is_hidden) === 1 || (m.is_hidden as unknown) === true) return false;
      const did = m.doc_id ? String(m.doc_id).trim() : '';
      if (did && hiddenSet.has(did)) return false;
      return true;
    };
    const isSyntheticWelcomeMsg = (m: SupportMessage) => !m.doc_id && m.sender_type === 'ai';
    const cleanRemote = remoteList.filter(cleanFilter);
    const cleanExisting = existingList.filter(cleanFilter);
    const realRemote = cleanRemote.filter((m) => !isSyntheticWelcomeMsg(m));
    const realExisting = cleanExisting.filter((m) => !isSyntheticWelcomeMsg(m));
    const hasAnyReal = realRemote.length > 0 || realExisting.length > 0;

    const combinedRaw: SupportMessage[] = hasAnyReal
      ? [...realRemote, ...realExisting]
      : [...cleanRemote, ...cleanExisting];
    const deduped = dedupeSupportMessages(combinedRaw);
    deduped.sort((a, b) => {
      const ta = Date.parse(a.created_at) || 0;
      const tb = Date.parse(b.created_at) || 0;
      if (ta !== tb) return ta - tb;
      return Number(a.id || 0) - Number(b.id || 0);
    });
    return deduped.slice(-200);
  }

  // Unified Live Chat state (Single private thread per member/guest across AI & Agent)
  const [ticket, setTicket] = useState<SupportTicket | null>(null);
  const [messages, setMessages] = useState<SupportMessage[]>(() =>
    mergeWithQueued(readLocalMessages(cacheStorageKey))
  );
  const [liveQuickTopics, setLiveQuickTopics] = useState<string[] | null>(null);
  const [liveSupportEnabled, setLiveSupportEnabled] = useState(true);
  const [liveAppDownloadUrl, setLiveAppDownloadUrl] = useState<string>('');
  const [liveTelegramEnabled, setLiveTelegramEnabled] = useState<boolean>(false);
  const [liveTelegramUrl, setLiveTelegramUrl] = useState<string>('');
  const resolvedTelegramEnabled =
    telegramEnabled !== undefined ? telegramEnabled : liveTelegramEnabled;
  const { appDownloadUrl: activeAppDownloadUrl, telegramUrl: rawActiveTelegramUrl } = resolveSupportLinks({
    app_download_link: appDownloadLink !== undefined ? appDownloadLink : liveAppDownloadUrl,
    telegram_group_link: telegramGroupLink !== undefined ? telegramGroupLink : liveTelegramUrl,
    telegram_enabled: resolvedTelegramEnabled ? 'true' : 'false',
  });
  const activeTelegramUrl = resolveEffectiveTelegramUrl(resolvedTelegramEnabled, rawActiveTelegramUrl);
  const [input, setInput] = useState('');
  const [pendingMedia, setPendingMedia] = useState<{
    mediaUrl: string;
    mediaType: 'image' | 'video';
    mediaName: string;
  } | null>(null);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [lightboxImageUrl, setLightboxImageUrl] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [adminTyping, setAdminTyping] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const mediaDataUrlCacheRef = useRef<Map<string, string>>(new Map());
  const lastUploadedImageRef = useRef<{ mediaUrl: string; dataUrl: string } | null>(null);
  const streamingRef = useRef(false);
  const flushingOutboxRef = useRef(false);
  const adminTypingExpiryRef = useRef<number | null>(null);
  const lastTicketUpdatedAtRef = useRef<string>('');
  const pendingRemoteSyncRef = useRef<boolean>(false);
  const supportSnapshotActiveRef = useRef<boolean>(false);
  const loadSeqRef = useRef<number>(0);
  const prevThreadKeyRef = useRef<string>(threadKey);
  const prevAuthUidRef = useRef<string | null>(auth.currentUser?.uid || null);
  const activeThreadKeyRef = useRef<string>(threadKey);
  activeThreadKeyRef.current = threadKey;
  const latestCacheKeyRef = useRef<string>(cacheStorageKey);
  latestCacheKeyRef.current = cacheStorageKey;
  const latestMessagesRef = useRef<SupportMessage[]>(messages);
  latestMessagesRef.current = messages;

  // Admin-Issued OTP Password Reset Wizard State (ZERO SMS OTP — Admin-only 3 min, never AI)
  const [resetStep, setResetStep] = useState<number>(2);
  const [resetPhone, setResetPhone] = useState(defaultPhone);
  const [resetAccountName, setResetAccountName] = useState('');
  const [memberCheckInfo, setMemberCheckInfo] = useState<{
    memberCode: string;
    memberHint: string;
    hasActiveOtp: boolean;
    message: string;
  } | null>(null);
  const [otpRequestedToAgent, setOtpRequestedToAgent] = useState(false);
  const [adminOtpInput, setAdminOtpInput] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [resetBusy, setResetBusy] = useState(false);
  const [resetError, setResetError] = useState('');
  const [resetDoneMsg, setResetDoneMsg] = useState('');

  async function loadTicket() {
    if (streamingRef.current || flushingOutboxRef.current) return;
    const reqThreadKey = threadKey;
    const reqCacheKey = cacheStorageKey;
    const reqSeq = ++loadSeqRef.current;
    if (!isGuest) {
      await authPersistenceReady;
      if (reqSeq !== loadSeqRef.current || activeThreadKeyRef.current !== reqThreadKey) return;
      if (!auth.currentUser) {
        return;
      }
    }
    try {
      const endpoint = isGuest ? '/api/support/guest/ticket' : '/api/support/ticket';
      const data = await apiFetch<{
        ticket: SupportTicket;
        messages: SupportMessage[];
        hiddenDocIds?: string[];
      }>(endpoint, {}, isGuest ? null : undefined);
      if (
        streamingRef.current ||
        flushingOutboxRef.current ||
        reqSeq !== loadSeqRef.current ||
        activeThreadKeyRef.current !== reqThreadKey
      ) {
        return;
      }
      if (data.ticket) {
        setTicket(data.ticket);
        if (isGuest || !auth.currentUser) {
          const td = data.ticket as Record<string, any>;
          const typingFlag = Boolean(td.admin_typing);
          const typingAtMs = td.admin_typing_at ? Date.parse(String(td.admin_typing_at)) : 0;
          const ageMs = typingAtMs ? Date.now() - typingAtMs : Infinity;
          const isFresh = typingFlag && Number.isFinite(ageMs) && ageMs >= -5000 && ageMs < 8000;
          setAdminTyping(isFresh);
        }
      }
      if (Array.isArray(data.messages) && data.messages.length > 0) {
        const isSyntheticWelcomeOnly =
          data.messages.length === 1 &&
          !data.messages[0].doc_id &&
          data.messages[0].sender_type === 'ai';
        const merged = mergeWithQueued(data.messages);
        const sameThread = prevThreadKeyRef.current === reqThreadKey;
        const cachedReal = sameThread
          ? readLocalMessages(reqCacheKey).filter((m) => m.id !== -999999)
          : [];
        const latestCachedTs = cachedReal.reduce(
          (max, m) => Math.max(max, Date.parse(String(m.created_at || '')) || 0),
          0
        );
        const latestRemoteTs = data.messages.reduce(
          (max, m) => Math.max(max, Date.parse(String(m.created_at || '')) || 0),
          0
        );
        const isStaleUnhydratedFallback =
          !isGuest &&
          !auth.currentUser &&
          sameThread &&
          latestCachedTs > 0 &&
          latestRemoteTs < latestCachedTs;
        const existingConfirmed = sameThread
          ? mergeConfirmedAndRemoteMessages(latestMessagesRef.current, cachedReal, data.hiddenDocIds)
          : [];
        prevThreadKeyRef.current = reqThreadKey;
        if (isStaleUnhydratedFallback) {
          setMessages(mergeWithQueued(existingConfirmed));
        } else {
          const nextConfirmed = mergeConfirmedAndRemoteMessages(
            existingConfirmed,
            data.messages,
            data.hiddenDocIds
          );
          if (!(sameThread && isSyntheticWelcomeOnly && cachedReal.length > 1)) {
            writeLocalMessages(reqCacheKey, nextConfirmed);
          }
          setMessages(mergeWithQueued(nextConfirmed));
        }
      }

      if (!isGuest && (data.ticket?.unread_for_member || 0) > 0 && viewMode !== 'password') {
        apiFetch('/api/support/read', { method: 'POST' }, undefined).catch(() => {});
      }
    } catch (err: any) {
      if (reqSeq !== loadSeqRef.current || activeThreadKeyRef.current !== reqThreadKey) return;
      // Preserve existing/cached messages silently when offline or transient failure; only show non-network errors
      if (typeof navigator !== 'undefined' && navigator.onLine !== false) {
        const msg = String(err?.message || '');
        if (msg && !/ব্যস্ত|সংযোগ|network|fetch/i.test(msg)) {
          setError(msg);
        }
      }
    }
  }

  async function loadQuickTopics() {
    try {
      const cfg = await apiFetch<{ settings: Record<string, string> }>('/api/config/live', {}, null);
      setLiveSupportEnabled(cfg.settings?.live_support_enabled !== 'false');
      setLiveAppDownloadUrl(String(cfg.settings?.app_download_link || '').trim());
      setLiveTelegramEnabled(
        String(cfg.settings?.telegram_enabled ?? 'false').trim().toLowerCase() === 'true'
      );
      setLiveTelegramUrl(normalizeTelegramUrl(cfg.settings?.telegram_group_link));
      if (quickTopicsProp && quickTopicsProp.length > 0) {
        setLiveQuickTopics(quickTopicsProp);
      } else {
        const raw = cfg.settings?.support_quick_topics;
        if (raw && String(raw).trim()) {
          setLiveQuickTopics(parseQuickTopicsSetting(raw, isBn));
        } else {
          setLiveQuickTopics(null);
        }
      }
    } catch {
      if (quickTopicsProp && quickTopicsProp.length > 0) {
        setLiveQuickTopics(quickTopicsProp);
      }
    }
  }

  async function flushQueuedMessages() {
    if (flushingOutboxRef.current || streamingRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const queued = readLocalMessages(outboxStorageKey);
    if (queued.length === 0) return;

    flushingOutboxRef.current = true;
    try {
      const fallbackEndpoint = isGuest ? '/api/support/guest/message' : '/api/support/message';
      for (const item of queued) {
        try {
          const payload: Record<string, any> = {
            content: item.content,
            clientId: item.client_id || String(Math.abs(item.id)),
            ...(item.media_url
              ? {
                  mediaUrl: item.media_url,
                  mediaType: item.media_type,
                  mediaName: item.media_name,
                  ...(mediaDataUrlCacheRef.current.get(item.media_url)
                    ? { mediaDataUrl: mediaDataUrlCacheRef.current.get(item.media_url) }
                    : {}),
                }
              : {}),
          };
          const data = await apiFetch<{
            ticket?: SupportTicket;
            messages?: SupportMessage[];
            hiddenDocIds?: string[];
          }>(
            fallbackEndpoint,
            { method: 'POST', body: JSON.stringify(payload) },
            isGuest ? null : undefined
          );
          const remaining = readLocalMessages(outboxStorageKey).filter(
            (q) => q.client_id !== item.client_id && q.id !== item.id
          );
          writeLocalMessages(outboxStorageKey, remaining);
          if (data.ticket) setTicket(data.ticket);
          if (Array.isArray(data.messages) && data.messages.length > 0) {
            const nextConfirmed = mergeConfirmedAndRemoteMessages(
              latestMessagesRef.current,
              data.messages,
              data.hiddenDocIds
            );
            writeLocalMessages(cacheStorageKey, nextConfirmed);
            setMessages(mergeWithQueued(nextConfirmed, remaining));
          }
        } catch {
          break;
        }
      }
    } finally {
      flushingOutboxRef.current = false;
      if (pendingRemoteSyncRef.current && !streamingRef.current) {
        pendingRemoteSyncRef.current = false;
        void loadTicket();
      }
    }
  }

  useEffect(() => {
    try {
      window.localStorage.removeItem('fruvella_support_cache_member_active');
      window.localStorage.removeItem('fruvella_support_outbox_member_active');
    } catch {
      // ignore storage errors
    }
    const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
      const nextUid = fbUser?.uid || null;
      const hadRealUid = Boolean(prevAuthUidRef.current);
      prevAuthUidRef.current = nextUid;
      setAuthUid((prev) => (prev === nextUid ? prev : nextUid));
      if (!isGuest && hadRealUid && !nextUid && !isMemberSupportUsingServer() && isFirebaseDirectMode()) {
        setTicket(null);
        setMessages([]);
        lastTicketUpdatedAtRef.current = '';
      }
    });
    return () => {
      unsubAuth();
    };
  }, [isGuest]);

  useEffect(() => {
    if (prevThreadKeyRef.current !== threadKey) {
      const wasPendingMember = prevThreadKeyRef.current === 'member_pending';
      loadSeqRef.current += 1;
      prevThreadKeyRef.current = threadKey;
      lastTicketUpdatedAtRef.current = '';
      setTicket(null);
      setAdminTyping(false);
      setError('');
      const cached = cacheStorageKey ? readLocalMessages(cacheStorageKey) : [];
      if (wasPendingMember && cached.length === 0) {
        // Retain current view momentarily until loadTicket() resolves the authoritative member thread
        setMessages((prev) => (prev.length > 0 ? prev : []));
      } else {
        setMessages(cacheStorageKey ? mergeWithQueued(cached) : []);
      }
    }
    warmSupportAiCaches(isGuest);
    loadTicket();
    loadQuickTopics();
    flushQueuedMessages();
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      if (!supportSnapshotActiveRef.current) {
        loadTicket();
      }
      flushQueuedMessages();
    }, 10000);
    const onOnline = () => {
      setError('');
      warmSupportAiCaches(isGuest);
      flushQueuedMessages().then(() => loadTicket());
    };
    window.addEventListener('online', onOnline);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', onOnline);
    };
  }, [isGuest, threadKey, cacheStorageKey, authUid]);

  // Live settings sync for Telegram/App link visibility when parent didn't pass props (e.g., Guest mode)
  useEffect(() => {
    if (
      telegramGroupLink !== undefined &&
      telegramEnabled !== undefined &&
      appDownloadLink !== undefined
    ) {
      return;
    }
    if (!isFirebaseDirectMode()) return;
    const unsub = subscribeAppSettingsFromFirestore((s) => {
      if (!s) return;
      invalidateFirebaseReadCaches({ settings: true });
      setLiveSupportEnabled(s.live_support_enabled !== 'false');
      if (appDownloadLink === undefined) {
        setLiveAppDownloadUrl(String(s.app_download_link || '').trim());
      }
      if (telegramEnabled === undefined) {
        setLiveTelegramEnabled(
          String(s.telegram_enabled ?? 'false').trim().toLowerCase() === 'true'
        );
      }
      if (telegramGroupLink === undefined) {
        setLiveTelegramUrl(normalizeTelegramUrl(s.telegram_group_link));
      }
    });
    return () => {
      unsub();
    };
  }, [telegramGroupLink, telegramEnabled, appDownloadLink]);

  useEffect(() => {
    if (viewMode !== 'chat' || (!isGuest && isMemberSupportUsingServer())) {
      supportSnapshotActiveRef.current = false;
      if (viewMode !== 'chat') setAdminTyping(false);
      return;
    }
    const curUid = authUid || auth.currentUser?.uid || null;
    const guestId = isGuest ? getGuestSupportId() : null;
    const guestToken = isGuest ? getGuestSupportToken() : null;
    const liveTicketDocId = isGuest
      ? guestId && guestToken
        ? `tkt_guest_${guestId}_${guestToken}`
        : null
      : curUid
      ? `tkt_mem_${curUid}`
      : null;
    if (!liveTicketDocId) {
      supportSnapshotActiveRef.current = false;
      return;
    }

    const unsubscribe = onSnapshot(
      doc(db, 'support_tickets', liveTicketDocId),
      (snap) => {
        supportSnapshotActiveRef.current = true;
        if (!snap.exists()) {
          setAdminTyping(false);
          return;
        }
        const td = snap.data() as Record<string, any>;
        if (adminTypingExpiryRef.current) {
          window.clearTimeout(adminTypingExpiryRef.current);
          adminTypingExpiryRef.current = null;
        }
        const typingFlag = Boolean(td.admin_typing);
        const typingAtMs = td.admin_typing_at ? Date.parse(String(td.admin_typing_at)) : 0;
        const ageMs = typingAtMs ? Date.now() - typingAtMs : Infinity;
        const isFresh = typingFlag && Number.isFinite(ageMs) && ageMs >= -5000 && ageMs < 8000;
        setAdminTyping(isFresh);
        if (isFresh) {
          const remainMs = Math.max(500, 8000 - Math.max(0, ageMs));
          adminTypingExpiryRef.current = window.setTimeout(() => {
            setAdminTyping(false);
            adminTypingExpiryRef.current = null;
          }, remainMs);
        }

        const nextUpdatedAt = String(td.updated_at || '');
        if (nextUpdatedAt && nextUpdatedAt !== lastTicketUpdatedAtRef.current) {
          if (streamingRef.current || flushingOutboxRef.current) {
            pendingRemoteSyncRef.current = true;
          } else {
            lastTicketUpdatedAtRef.current = nextUpdatedAt;
            void loadTicket();
          }
        }
      },
      () => {
        // Ignore transient listener errors; polling fallback resumes cleanly
        supportSnapshotActiveRef.current = false;
      }
    );

    const unsubscribeMsgs = onSnapshot(
      query(
        collection(db, 'support_tickets', liveTicketDocId, 'messages'),
        orderBy('created_at', 'desc'),
        limit(isGuest ? 60 : 150)
      ),
      (snap) => {
        supportSnapshotActiveRef.current = true;
        if (snap.empty) return;
        const rows: SupportMessage[] = snap.docs.map((d, idx) => {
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
        const hiddenIds = rows
          .filter((m: any) => m.is_hidden === 1 || m.is_hidden === true)
          .map((m: any) => String(m.doc_id || '').trim())
          .filter(Boolean);
        const visibleRemote = rows.filter((m: any) => m.is_hidden !== 1 && m.is_hidden !== true);
        if (streamingRef.current) {
          pendingRemoteSyncRef.current = true;
          return;
        }
        const nextConfirmed = mergeConfirmedAndRemoteMessages(
          latestMessagesRef.current,
          visibleRemote,
          hiddenIds
        );
        if (nextConfirmed.length > 0) {
          writeLocalMessages(latestCacheKeyRef.current, nextConfirmed);
          setMessages(mergeWithQueued(nextConfirmed));
        }
      },
      () => {
        // Ignore transient subcollection listener errors; ticket listener + poll handle fallback
      }
    );

    return () => {
      supportSnapshotActiveRef.current = false;
      if (adminTypingExpiryRef.current) {
        window.clearTimeout(adminTypingExpiryRef.current);
        adminTypingExpiryRef.current = null;
      }
      unsubscribe();
      unsubscribeMsgs();
    };
  }, [isGuest, viewMode, ticket?.ticket_number, authUid, threadKey]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, messages[messages.length - 1]?.content, viewMode, sending, adminTyping]);

  async function handleSelectMediaFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (isGuest) {
      setError(
        isBn
          ? 'ছবি বা ভিডিও পাঠাতে এবং ছবি বিশ্লেষণ করতে অনুগ্রহ করে আগে লগইন করুন। লগইন ছাড়া শুধু লিখে প্রশ্ন করা যাবে।'
          : 'Please log in to attach photos or videos. Guests can send text messages only.'
      );
      return;
    }
    setError('');
    const mime = String(file.type || '').toLowerCase();
    const lowerName = String(file.name || '').toLowerCase();
    const isImage =
      mime.startsWith('image/') ||
      /\.(jpe?g|png|webp|gif|heic|heif|bmp)$/i.test(lowerName);
    const isVideo =
      mime.startsWith('video/') ||
      /\.(mp4|webm|mov|m4v|3gp)$/i.test(lowerName);
    if (!isImage && !isVideo) {
      setError(
        isBn
          ? 'সমর্থিত ফরম্যাট: JPG, PNG, WEBP, GIF, HEIC ছবি অথবা MP4, WEBM, MOV ভিডিও।'
          : 'Supported formats: JPG, PNG, WEBP, GIF, HEIC images or MP4, WEBM, MOV videos.'
      );
      return;
    }
    const maxBytes = isImage ? 15 * 1024 * 1024 : 20 * 1024 * 1024;
    if (file.size > maxBytes) {
      setError(
        isImage
          ? isBn
            ? 'ছবির আকার সর্বোচ্চ ১৫ মেগাবাইট হতে পারবে।'
            : 'Image size cannot exceed 15 MB.'
          : isBn
          ? 'ভিডিওর আকার সর্বোচ্চ ২০ মেগাবাইট হতে পারবে।'
          : 'Video size cannot exceed 20 MB.'
      );
      return;
    }

    setUploadingMedia(true);
    try {
      let dataUrl = '';
      let finalMime = mime || (isVideo ? 'video/mp4' : 'image/jpeg');
      if (isImage && !/gif$/i.test(finalMime)) {
        try {
          const compressed = await compressImageToDataUrl(file, 1280, 0.80);
          dataUrl = compressed.dataUrl;
          finalMime = compressed.mimeType;
        } catch {
          dataUrl = '';
        }
      }

      if (!dataUrl) {
        dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () =>
            typeof reader.result === 'string'
              ? resolve(reader.result)
              : reject(new Error('ফাইল পড়া যায়নি।'));
          reader.onerror = () => reject(new Error('ফাইল পড়া যায়নি।'));
          reader.readAsDataURL(file);
        });
      }

      if (isImage && dataUrl.length > 740 * 1024) {
        try {
          const recompressed = await compressImageToDataUrl(file, 880, 0.60);
          dataUrl = recompressed.dataUrl;
          finalMime = recompressed.mimeType;
        } catch {
          throw new Error('ছবির আকার অনেক বড়। অনুগ্রহ করে তুলনামূলক ছোট ছবি দিন।');
        }
      }
      if (isImage && dataUrl.length > 740 * 1024) {
        throw new Error('ছবির আকার অনেক বড়। অনুগ্রহ করে তুলনামূলক ছোট ছবি দিন।');
      }

      let uploaded: {
        mediaUrl: string;
        mediaType: 'image' | 'video';
        mediaName: string;
      } | null = null;
      let lastUploadErr: any = null;

      const activeGuestId = isGuest ? getGuestSupportId() : null;
      const activeTicketId =
        isGuest && activeGuestId && /^[a-zA-Z0-9_-]{8,64}$/.test(activeGuestId)
          ? `tkt_guest_${activeGuestId}`
          : undefined;

      if (isFirebaseDirectMode()) {
        uploaded = await uploadMediaDataUrlToFirestore(
          dataUrl,
          file.name || (isVideo ? 'video.mp4' : 'photo.jpg'),
          finalMime,
          activeTicketId
        );
      } else {
        try {
          uploaded = await apiFetch<{
            ok: boolean;
            mediaUrl: string;
            mediaType: 'image' | 'video';
            mediaName: string;
          }>(
            '/api/support/media',
            {
              method: 'POST',
              body: JSON.stringify({
                dataUrl,
                fileName: file.name || (isVideo ? 'video.mp4' : 'photo.jpg'),
                mimeType: finalMime,
                ...(activeTicketId ? { ticketId: activeTicketId } : {}),
              }),
            },
            isGuest ? null : undefined
          );
        } catch (attemptErr: any) {
          lastUploadErr = attemptErr;
        }

        if (!uploaded?.mediaUrl) {
          try {
            uploaded = await uploadMediaDataUrlToFirestore(
              dataUrl,
              file.name || (isVideo ? 'video.mp4' : 'photo.jpg'),
              finalMime,
              activeTicketId
            );
          } catch {
            throw lastUploadErr || new Error(SERVER_BUSY_BN);
          }
        }
      }

      if (uploaded.mediaUrl && isImage && dataUrl.startsWith('data:image/')) {
        mediaDataUrlCacheRef.current.set(uploaded.mediaUrl, dataUrl);
        lastUploadedImageRef.current = { mediaUrl: uploaded.mediaUrl, dataUrl };
      }

      setPendingMedia({
        mediaUrl: uploaded.mediaUrl,
        mediaType: uploaded.mediaType,
        mediaName: uploaded.mediaName,
      });
    } catch (err: any) {
      const rawMsg = String(err?.message || '');
      const looksTechnical =
        /json|unexpected token|syntaxerror|failed to fetch|network|timeout|503|502|429/i.test(
          rawMsg
        );
      setError(looksTechnical || !rawMsg ? SERVER_BUSY_BN : rawMsg);
    } finally {
      setUploadingMedia(false);
    }
  }

  async function sendChatMessage(
    text: string,
    mediaOverride?: { mediaUrl: string; mediaType: 'image' | 'video'; mediaName: string } | null
  ) {
    const clean = text.trim();
    const activeMedia = mediaOverride !== undefined ? mediaOverride : pendingMedia;
    if ((!clean && !activeMedia) || sending) return;
    setError('');
    const clientMsgId = `cli_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const optimisticMsg: SupportMessage = {
      id: -Date.now(),
      client_id: clientMsgId,
      ticket_id: ticket?.id || 0,
      sender_type: 'user',
      sender_name: isGuest
        ? isBn
          ? 'অতিথি (লগইন ছাড়া)'
          : 'Guest (Logged out)'
        : isBn
        ? 'Member (সদস্য)'
        : 'Member',
      content: clean,
      media_url: activeMedia?.mediaUrl || null,
      media_type: activeMedia?.mediaType || null,
      media_name: activeMedia?.mediaName || null,
      is_unanswered_by_ai: 0,
      delivery_status: 'sent',
      created_at: new Date().toISOString(),
    };
    const lastAiBeforeSend = [...messages].reverse().find((m) => m.sender_type === 'ai');
    const isFollowUpAfterImage = Boolean(
      !activeMedia &&
        clean &&
        !['হ্যাঁ', 'না'].includes(clean) &&
        lastUploadedImageRef.current &&
        (lastAiBeforeSend?.content?.includes(IMAGE_ACK_2_BN) ||
          lastAiBeforeSend?.content?.includes(IMAGE_ACK_1_BN))
    );
    const isActiveHandoffCancel =
      !isGuest &&
      Boolean(
        ticket?.agent_handoff_stage &&
          ticket.agent_handoff_stage !== 'idle' &&
          ticket.agent_handoff_stage !== 'transferred'
      ) &&
      isHandoffCancel(clean);
    setMessages((prev) => [...prev, optimisticMsg]);
    if (isActiveHandoffCancel) {
      setTicket((prev) =>
        prev ? { ...prev, agent_handoff_stage: 'idle', agent_handoff_details: '' } : prev
      );
    }
    if (!mediaOverride) setPendingMedia(null);
    setSending(true);
    streamingRef.current = true;
    try {
      const streamEndpoint = isGuest
        ? '/api/support/guest/message/stream'
        : '/api/support/message/stream';
      const fallbackEndpoint = isGuest ? '/api/support/guest/message' : '/api/support/message';
      const cachedMediaDataUrl =
        activeMedia?.mediaType === 'image' && activeMedia.mediaUrl
          ? mediaDataUrlCacheRef.current.get(activeMedia.mediaUrl)
          : isFollowUpAfterImage
          ? lastUploadedImageRef.current?.dataUrl
          : undefined;
      const basePayload: Record<string, any> = {
        content: clean,
        clientId: clientMsgId,
        ...(activeMedia
          ? {
              mediaUrl: activeMedia.mediaUrl,
              mediaType: activeMedia.mediaType,
              mediaName: activeMedia.mediaName,
              ...(cachedMediaDataUrl ? { mediaDataUrl: cachedMediaDataUrl } : {}),
            }
          : isFollowUpAfterImage && lastUploadedImageRef.current
          ? {
              pendingImageUrl: lastUploadedImageRef.current.mediaUrl,
              mediaDataUrl: lastUploadedImageRef.current.dataUrl,
            }
          : {}),
      };
      const payload = basePayload;

      let res: Response | null = null;
      let streamBusyErr: Error | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) {
          await new Promise((r) => setTimeout(r, 1100));
        }
        try {
          res = await apiStreamFetch(
            streamEndpoint,
            {
              method: 'POST',
              body: JSON.stringify(payload),
            },
            isGuest ? null : undefined
          );
          if (res.ok || res.status < 500) {
            break;
          }
          streamBusyErr = new Error(SERVER_BUSY_BN);
        } catch (err: any) {
          streamBusyErr = err;
        }
      }

      if (!res) {
        throw streamBusyErr || new Error(SERVER_BUSY_BN);
      }

      const contentType = res.headers.get('content-type') || '';
      if (!res.ok) {
        const rawErrText = await res.text().catch(() => '');
        let parsedErr: any = {};
        try {
          parsedErr = rawErrText ? JSON.parse(rawErrText) : {};
        } catch {
          parsedErr = {};
        }
        const errObj = new Error(
          typeof parsedErr.error === 'string' && parsedErr.error.trim()
            ? parsedErr.error
            : SERVER_BUSY_BN
        ) as Error & { status?: number; noOutbox?: boolean };
        errObj.status = res.status;
        if (res.status === 429 || res.status === 400) {
          errObj.noOutbox = true;
        }
        throw errObj;
      }

      if (contentType.includes('text/event-stream') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let completed = false;

        const upsertStreamingAi = (textSoFar: string) => {
          setMessages((prev) => {
            const idx = prev.findIndex((m) => m.id === -999999);
            const nextMsg: SupportMessage = {
              id: -999999,
              ticket_id: ticket?.id || 0,
              sender_type: 'ai',
              sender_name: 'FRUVELLA AI সহায়ক',
              content: textSoFar,
              is_unanswered_by_ai: 0,
              created_at: new Date().toISOString(),
            };
            if (idx === -1) return [...prev, nextMsg];
            const copy = [...prev];
            copy[idx] = nextMsg;
            return copy;
          });
        };

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() || '';
          for (const frame of frames) {
            const lines = frame.split('\n');
            let eventName = 'message';
            let dataStr = '';
            for (const line of lines) {
              if (line.startsWith('event:')) eventName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataStr += line.slice(5).trim();
            }
            if (!dataStr) continue;
            try {
              const parsed = JSON.parse(dataStr);
              if (eventName === 'delta' && typeof parsed.text === 'string') {
                upsertStreamingAi(parsed.text);
              } else if (eventName === 'done') {
                completed = true;
                if (isFollowUpAfterImage) {
                  lastUploadedImageRef.current = null;
                }
                if (typeof parsed.guestSessionId === 'string') {
                  setGuestSupportId(parsed.guestSessionId);
                }
                if (parsed.ticket) {
                  setTicket(
                    isActiveHandoffCancel
                      ? { ...parsed.ticket, agent_handoff_stage: 'idle', agent_handoff_details: '' }
                      : parsed.ticket
                  );
                }
                if (parsed.persisted === false && parsed.userMessage) {
                  const queuedUserMsg: SupportMessage = {
                    ...parsed.userMessage,
                    delivery_status: 'queued',
                  };
                  const existingOutbox = readLocalMessages(outboxStorageKey).filter(
                    (m) => m.client_id !== queuedUserMsg.client_id
                  );
                  writeLocalMessages(outboxStorageKey, [...existingOutbox, queuedUserMsg]);
                }
                if (Array.isArray(parsed.messages) && parsed.messages.length > 0) {
                  const nextConfirmed = mergeConfirmedAndRemoteMessages(
                    latestMessagesRef.current,
                    parsed.messages,
                    parsed.hiddenDocIds
                  );
                  writeLocalMessages(cacheStorageKey, nextConfirmed);
                  setMessages(mergeWithQueued(nextConfirmed));
                } else {
                  setMessages((prev) => {
                    const extraAi =
                      Array.isArray(parsed.replyMessages) && parsed.replyMessages.length > 0
                        ? parsed.replyMessages
                        : parsed.replyMessage
                        ? [parsed.replyMessage]
                        : [];
                    const base = prev
                      .filter((m) => m.id !== -999999 && m.id !== -999998 && m.id !== optimisticMsg.id)
                      .concat(
                        parsed.userMessage ? [parsed.userMessage] : [{ ...optimisticMsg, delivery_status: 'sent' as const }],
                        extraAi
                      );
                    writeLocalMessages(cacheStorageKey, base);
                    return mergeWithQueued(base);
                  });
                }
              } else if (eventName === 'error') {
                const errObj = new Error(parsed.error || SERVER_BUSY_BN) as Error & {
                  status?: number;
                  noOutbox?: boolean;
                };
                if (typeof parsed.status === 'number') {
                  errObj.status = parsed.status;
                  if (parsed.status === 429 || parsed.status === 400) {
                    errObj.noOutbox = true;
                  }
                }
                throw errObj;
              }
            } catch (parseErr: any) {
              if (eventName === 'error') throw parseErr;
            }
          }
        }
        if (!completed) {
          streamingRef.current = false;
          await loadTicket();
        }
      } else {
        const data = await apiFetch<{
          ticket: SupportTicket;
          messages: SupportMessage[];
          hiddenDocIds?: string[];
          persisted?: boolean;
          userMessage?: SupportMessage;
        }>(
          fallbackEndpoint,
          {
            method: 'POST',
            body: JSON.stringify(payload),
          },
          isGuest ? null : undefined
        );
        if (data.ticket) {
          setTicket(
            isActiveHandoffCancel
              ? { ...data.ticket, agent_handoff_stage: 'idle', agent_handoff_details: '' }
              : data.ticket
          );
        }
        if (data.persisted === false && data.userMessage) {
          const queuedUserMsg: SupportMessage = {
            ...data.userMessage,
            delivery_status: 'queued',
          };
          const existingOutbox = readLocalMessages(outboxStorageKey).filter(
            (m) => m.client_id !== queuedUserMsg.client_id
          );
          writeLocalMessages(outboxStorageKey, [...existingOutbox, queuedUserMsg]);
        }
        if (Array.isArray(data.messages) && data.messages.length > 0) {
          const nextConfirmed = mergeConfirmedAndRemoteMessages(
            latestMessagesRef.current,
            data.messages,
            data.hiddenDocIds
          );
          writeLocalMessages(cacheStorageKey, nextConfirmed);
          setMessages(mergeWithQueued(nextConfirmed));
        }
      }
    } catch (err: any) {
      const rawMsg = String(err?.message || '');
      if (err?.noOutbox || err?.status === 429 || err?.status === 400) {
        setMessages((prev) =>
          prev.filter((m) => m.id !== -999999 && m.id !== -999998 && m.id !== optimisticMsg.id)
        );
        setError(rawMsg || SERVER_BUSY_BN);
        return;
      }
      // NEVER delete the member's sent message — save it into persistent offline outbox & mark as queued!
      const queuedMsg: SupportMessage = {
        ...optimisticMsg,
        delivery_status: 'queued',
      };
      const existingOutbox = readLocalMessages(outboxStorageKey).filter(
        (m) => m.client_id !== clientMsgId
      );
      writeLocalMessages(outboxStorageKey, [...existingOutbox, queuedMsg]);
      setMessages((prev) =>
        prev
          .filter((m) => m.id !== -999999 && m.id !== -999998)
          .map((m) => (m.id === optimisticMsg.id ? queuedMsg : m))
      );
      const looksTechnical =
        /json|unexpected token|syntaxerror|failed to fetch|network|timeout|503|502|429/i.test(
          rawMsg
        );
      setError(
        looksTechnical || !rawMsg
          ? 'বার্তাটি আপনার ডিভাইসে সংরক্ষিত আছে — সংযোগ পাওয়া মাত্র স্বয়ংক্রিয়ভাবে পাঠানো হবে।'
          : rawMsg
      );
    } finally {
      streamingRef.current = false;
      setSending(false);
      if (pendingRemoteSyncRef.current && !flushingOutboxRef.current) {
        pendingRemoteSyncRef.current = false;
        void loadTicket();
      }
    }
  }

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    if ((!input.trim() && !pendingMedia) || sending || uploadingMedia) return;
    const text = input.trim();
    const mediaToSend = pendingMedia;
    setInput('');
    setPendingMedia(null);
    await sendChatMessage(text, mediaToSend);
  }

  const agentBusyTimerRef = useRef<number | null>(null);
  const agentBusyFiredForRef = useRef<string>('');

  useEffect(() => {
    const clearBusyTimer = () => {
      if (agentBusyTimerRef.current) {
        window.clearTimeout(agentBusyTimerRef.current);
        agentBusyTimerRef.current = null;
      }
    };

    const reqAt = String(ticket?.agent_requested_at || '').trim();
    const isWaitingForAgent =
      ticket?.status === 'agent_requested' &&
      Number(ticket?.agent_replied || 0) !== 1 &&
      Number(ticket?.wait_notice_sent || 0) !== 1;

    if (!isWaitingForAgent || !reqAt) {
      clearBusyTimer();
      return clearBusyTimer;
    }

    const reqMs = Date.parse(reqAt);
    const hasAgentMsgAfterReq =
      Number.isFinite(reqMs) &&
      messages.some((m) => m.sender_type === 'agent' && Date.parse(String(m.created_at || '')) >= reqMs);
    if (hasAgentMsgAfterReq || agentBusyFiredForRef.current === reqAt) {
      clearBusyTimer();
      return clearBusyTimer;
    }

    const elapsedMs = Number.isFinite(reqMs) ? Math.max(0, Date.now() - reqMs) : 0;
    const delayMs = Math.max(0, AGENT_WAIT_MS - elapsedMs);
    clearBusyTimer();
    agentBusyTimerRef.current = window.setTimeout(async () => {
      agentBusyTimerRef.current = null;
      if (agentBusyFiredForRef.current === reqAt) return;
      agentBusyFiredForRef.current = reqAt;
      try {
        const busyEndpoint = isGuest ? '/api/support/guest/agent-busy' : '/api/support/agent-busy';
        const busyRes = await apiFetch<{
          ok?: boolean;
          skipped?: boolean;
          ticket?: SupportTicket;
          messages?: SupportMessage[];
          hiddenDocIds?: string[];
        }>(busyEndpoint, { method: 'POST' }, isGuest ? null : undefined);
        if (!busyRes?.skipped) {
          if (busyRes?.ticket) setTicket(busyRes.ticket);
          if (Array.isArray(busyRes?.messages) && busyRes.messages.length > 0) {
            const nextConfirmed = mergeConfirmedAndRemoteMessages(
              latestMessagesRef.current,
              busyRes.messages,
              busyRes.hiddenDocIds
            );
            writeLocalMessages(cacheStorageKey, nextConfirmed);
            setMessages(mergeWithQueued(nextConfirmed));
          }
        }
      } catch {
        // retry silently on next refresh
      }
    }, delayMs);

    return clearBusyTimer;
  }, [ticket?.status, ticket?.agent_replied, ticket?.wait_notice_sent, ticket?.agent_requested_at, messages, isGuest]);

  const idlePromoTimerRef = useRef<number | null>(null);
  const idlePromoFiredForRef = useRef<string>('');

  useEffect(() => {
    const clearIdleTimer = () => {
      if (idlePromoTimerRef.current) {
        window.clearTimeout(idlePromoTimerRef.current);
        idlePromoTimerRef.current = null;
      }
    };

    if (
      viewMode !== 'chat' ||
      sending ||
      uploadingMedia ||
      ticket?.ai_paused === 1 ||
      ticket?.status === 'agent_requested'
    ) {
      clearIdleTimer();
      return clearIdleTimer;
    }

    const hasMemberMsg = messages.some((m) => m.sender_type === 'member' || m.sender_type === 'user');
    const lastNonSys = [...messages].reverse().find((m) => m.sender_type !== 'system');
    if (
      !hasMemberMsg ||
      !lastNonSys ||
      lastNonSys.sender_type !== 'ai' ||
      lastNonSys.id < 0 ||
      lastNonSys.action_type === 'app_telegram_cta' ||
      (!activeAppDownloadUrl && !activeTelegramUrl) ||
      String(lastNonSys.content || '').includes(APP_TELEGRAM_PROMO_BN)
    ) {
      clearIdleTimer();
      return clearIdleTimer;
    }

    const lastMsgKey = String(lastNonSys.doc_id || lastNonSys.id);
    if (idlePromoFiredForRef.current === lastMsgKey) {
      clearIdleTimer();
      return clearIdleTimer;
    }

    clearIdleTimer();
    idlePromoTimerRef.current = window.setTimeout(async () => {
      idlePromoTimerRef.current = null;
      if (idlePromoFiredForRef.current === lastMsgKey) return;
      idlePromoFiredForRef.current = lastMsgKey;
      try {
        const promoEndpoint = isGuest ? '/api/support/guest/idle-promo' : '/api/support/idle-promo';
        const promoRes = await apiFetch<{
          ok?: boolean;
          skipped?: boolean;
          ticket?: SupportTicket;
          messages?: SupportMessage[];
          hiddenDocIds?: string[];
        }>(promoEndpoint, { method: 'POST' }, isGuest ? null : undefined);
        if (!promoRes?.skipped) {
          if (promoRes?.ticket) setTicket(promoRes.ticket);
          if (Array.isArray(promoRes?.messages) && promoRes.messages.length > 0) {
            const nextConfirmed = mergeConfirmedAndRemoteMessages(
              latestMessagesRef.current,
              promoRes.messages,
              promoRes.hiddenDocIds
            );
            writeLocalMessages(cacheStorageKey, nextConfirmed);
            setMessages(mergeWithQueued(nextConfirmed));
          }
        }
      } catch {
        // ignore transient error
      }
    }, 60000);

    return clearIdleTimer;
  }, [viewMode, sending, uploadingMedia, ticket?.ai_paused, ticket?.status, messages, input, isGuest]);

  async function handleRequestAgent(customNote?: string) {
    setError('');
    setSending(true);
    try {
      const endpoint = isGuest ? '/api/support/guest/request-agent' : '/api/support/request-agent';
      const payload = { problemSummary: customNote };
      const data = await apiFetch<{
        ticket?: SupportTicket;
        messages?: SupportMessage[];
        hiddenDocIds?: string[];
      }>(
        endpoint,
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
        isGuest ? null : undefined
      );
      if (data.ticket) setTicket(data.ticket);
      if (Array.isArray(data.messages) && data.messages.length > 0) {
        const nextConfirmed = mergeConfirmedAndRemoteMessages(
          latestMessagesRef.current,
          data.messages,
          data.hiddenDocIds
        );
        writeLocalMessages(cacheStorageKey, nextConfirmed);
        setMessages(mergeWithQueued(nextConfirmed));
      } else {
        await loadTicket();
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  async function handleConfirmResolution() {
    setError('');
    setSending(true);
    try {
      const endpoint = isGuest
        ? '/api/support/guest/confirm-resolution'
        : '/api/support/confirm-resolution';
      const data = await apiFetch<{
        ticket?: SupportTicket;
        messages?: SupportMessage[];
        hiddenDocIds?: string[];
      }>(
        endpoint,
        { method: 'POST' },
        isGuest ? null : undefined
      );
      if (data.ticket) setTicket(data.ticket);
      if (Array.isArray(data.messages) && data.messages.length > 0) {
        const nextConfirmed = mergeConfirmedAndRemoteMessages(
          latestMessagesRef.current,
          data.messages,
          data.hiddenDocIds
        );
        writeLocalMessages(cacheStorageKey, nextConfirmed);
        setMessages(mergeWithQueued(nextConfirmed));
      } else {
        await loadTicket();
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSending(false);
    }
  }

  // Step 2: Verify registered phone + account name match, then open OTP box directly
  async function handleCheckPhone(e: React.FormEvent) {
    e.preventDefault();
    setResetError('');
    const cleanPhone = resetPhone.trim();
    const cleanName = resetAccountName.trim();
    if (cleanPhone.replace(/\D/g, '').length < 10) {
      setResetError('সঠিক ১১ সংখ্যার মোবাইল নম্বর লিখুন।');
      return;
    }
    if (cleanName.length < 2) {
      setResetError('যাচাইয়ের জন্য আপনার অ্যাকাউন্টের পুরো নাম লিখুন।');
      return;
    }
    setResetBusy(true);
    try {
      const res = await apiFetch<{
        ok: boolean;
        phone: string;
        memberCode: string;
        memberHint: string;
        hasActiveOtp: boolean;
        message: string;
      }>(
        '/api/auth/forgot-password/check-phone',
        {
          method: 'POST',
          body: JSON.stringify({ phone: cleanPhone, accountName: cleanName }),
        },
        null
      );
      setResetPhone(res.phone);
      setMemberCheckInfo(res);
      setResetStep(5);
    } catch (err: any) {
      setResetError(err.message || 'মোবাইল নম্বর ও অ্যাকাউন্টের নাম যাচাই করা যায়নি।');
    } finally {
      setResetBusy(false);
    }
  }

  // Request Admin-only 3-minute OTP via Agent thread without leaving OTP entry step
  async function handleRequestResetFromAgent() {
    setResetError('');
    setResetBusy(true);
    try {
      await handleRequestAgent(
        `পাসওয়ার্ড রিসেট OTP (${resetPhone} · ${resetAccountName.trim()})`
      );
      setOtpRequestedToAgent(true);
      setViewMode('password');
      setResetStep(5);
    } catch (err: any) {
      setResetError(err.message);
    } finally {
      setResetBusy(false);
    }
  }

  // Step 5: Verify Admin-provided 6-digit single-use 3-minute OTP
  async function handleVerifyAdminOtp(e: React.FormEvent) {
    e.preventDefault();
    setResetError('');
    const cleanOtp = adminOtpInput.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setResetError('অ্যাডমিন থেকে প্রাপ্ত ৬ সংখ্যার সঠিক OTP কোড লিখুন।');
      return;
    }
    setResetBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; resetToken: string; message: string }>(
        '/api/auth/forgot-password/verify-otp',
        {
          method: 'POST',
          body: JSON.stringify({
            phone: resetPhone,
            accountName: resetAccountName.trim(),
            otpCode: cleanOtp,
          }),
        },
        null
      );
      setResetToken(res.resetToken);
      setResetStep(6);
    } catch (err: any) {
      setResetError(err.message);
    } finally {
      setResetBusy(false);
    }
  }

  // Step 6-7: Set new password directly
  async function handleCompleteReset(e: React.FormEvent) {
    e.preventDefault();
    setResetError('');
    if (newPassword.length < 6) {
      setResetError('নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।');
      return;
    }
    if (newPassword !== confirmPassword) {
      setResetError('নতুন পাসওয়ার্ড ও নিশ্চিত পাসওয়ার্ড মিলছে না।');
      return;
    }
    setResetBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>(
        '/api/auth/forgot-password/complete',
        {
          method: 'POST',
          body: JSON.stringify({
            phone: resetPhone,
            resetToken,
            newPassword,
            confirmPassword,
          }),
        },
        null
      );
      setResetDoneMsg(res.message);
      setResetStep(8);
    } catch (err: any) {
      setResetError(err.message);
    } finally {
      setResetBusy(false);
    }
  }

  const isAgentAccepted =
    ticket?.status === 'agent_active' ||
    (ticket?.ai_paused === 1 && ticket?.status !== 'agent_requested' && ticket?.status !== 'resolved');
  const isAgentRequested = ticket?.status === 'agent_requested';
  const isResolutionProposed = ticket?.status === 'resolution_proposed';
  const statusText = translateTicketStatus(ticket?.status || 'ai_active', isBn);
  const rawQuickTopics =
    quickTopicsProp && quickTopicsProp.length > 0
      ? quickTopicsProp
      : liveQuickTopics && liveQuickTopics.length > 0
      ? liveQuickTopics
      : isBn
      ? DEFAULT_QUICK_TOPICS_BN
      : DEFAULT_QUICK_TOPICS_EN;
  const quickTopics = activeTelegramUrl
    ? rawQuickTopics
    : rawQuickTopics.filter((topic) => !/টেলিগ্রাম|telegram/i.test(String(topic || '')));

  return (
    <div className="bg-white rounded-3xl border border-emerald-100 shadow-sm overflow-hidden flex flex-col min-h-[540px] max-h-[820px]">
      {/* Clean Header — No manual mode-switching tabs */}
      <div
        className={`px-4 py-3.5 text-white flex items-center justify-between gap-2 ${
          hidePasswordResetTab ? 'bg-[#C8102E]' : 'bg-emerald-800'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          {onBackToLogin && (
            <button
              type="button"
              onClick={() => onBackToLogin(resetPhone || undefined)}
              className="p-2 rounded-xl bg-white/15 hover:bg-white/25 text-white shrink-0"
              title={isBn ? 'ফিরে যান' : 'Go back'}
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
          )}
          <div className="w-9 h-9 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
            {viewMode === 'password' ? (
              <KeyRound className="w-4 h-4 text-amber-300" />
            ) : isAgentAccepted ? (
              <Headphones className="w-4 h-4 text-amber-300" />
            ) : (
              <Bot className="w-4 h-4 text-amber-300" />
            )}
          </div>
          <div className="min-w-0">
            <h2 className="font-bold text-sm truncate">
              {isBn ? 'FRUVELLA গ্রাহক সেবা' : 'FRUVELLA Customer Support'}
            </h2>
            <p className="text-[11px] text-white/90 truncate">
              {viewMode === 'password'
                ? isBn
                  ? 'নিরাপদ পাসওয়ার্ড রিসেট সহায়তা'
                  : 'Secure Password Reset Support'
                : isAgentAccepted
                ? isBn
                  ? `লাইভ এজেন্ট যুক্ত (${ticket?.assigned_agent_name || 'Agent Support'}) · ${statusText}`
                  : `Live Agent Connected (${ticket?.assigned_agent_name || 'Agent Support'}) · ${statusText}`
                : isAgentRequested
                ? isBn
                  ? `এজেন্টের অনুরোধ অপেক্ষমাণ${ticket?.queue_position ? ` · সিরিয়াল #${ticket.queue_position}` : ''}`
                  : `Waiting for Agent${ticket?.queue_position ? ` · Queue #${ticket.queue_position}` : ''}`
                : isBn
                ? 'তাৎক্ষণিক সহায়তা কেন্দ্র'
                : 'Instant Help Desk'}
            </p>
          </div>
        </div>

        {ticket?.ticket_number && (
          <span className="text-[10px] font-mono-num text-white/80 shrink-0">
            {ticket.ticket_number}
          </span>
        )}
      </div>

      {/* ================================================================ */}
      {/* UNIFIED CONVERSATION THREAD (AI & AGENT CHAT WITH INLINE ACTIONS) */}
      {/* ================================================================ */}
      {viewMode === 'chat' && (
        <>
          {isGuest && (
            <div className="px-4 py-2.5 bg-emerald-50 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-950">
              <div className="flex items-center gap-2 min-w-0">
                <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                <span className="leading-snug">
                  {isBn
                    ? 'অতিথি মোড: শুধু লিখে সাধারণ প্রশ্ন করতে পারবেন। ছবি/ভিডিও পাঠানো ও ব্যক্তিগত তথ্য দেখতে লগইন করুন।'
                    : 'Guest mode: You can ask general text questions only. Log in for photo/video uploads or account info.'}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {!hidePasswordResetTab && (
                  <button
                    type="button"
                    onClick={() => setViewMode('password')}
                    className="px-2.5 py-1 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-950 font-bold text-[11px]"
                  >
                    {isBn ? 'পাসওয়ার্ড রিসেট' : 'Reset Password'}
                  </button>
                )}
                {onBackToLogin && (
                  <button
                    type="button"
                    onClick={() => onBackToLogin(resetPhone || undefined)}
                    className="px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-[11px]"
                  >
                    {isBn ? 'লগইন' : 'Log in'}
                  </button>
                )}
              </div>
            </div>
          )}

          {(isAgentAccepted || isAgentRequested) && (
            <div className="px-4 py-2 bg-orange-50/90 border-b border-orange-200 flex items-center gap-2 text-xs text-orange-950 font-medium">
              <Headphones className="w-4 h-4 text-orange-600 shrink-0" />
              <span>
                {isAgentAccepted
                  ? isBn
                    ? `লাইভ এজেন্ট (${ticket?.assigned_agent_name || 'Agent Support'}) এই চ্যাটে যুক্ত আছেন`
                    : `Live agent (${ticket?.assigned_agent_name || 'Agent Support'}) is active in this chat`
                  : isBn
                  ? `এজেন্টের জন্য অনুরোধ পাঠানো হয়েছে${
                      ticket?.queue_position ? ` (সিরিয়াল #${ticket.queue_position})` : ''
                    } — অনুগ্রহ করে অপেক্ষা করুন, প্রতিনিধি ফ্রি হলেই এখানে উত্তর দেবেন`
                  : `Agent request queued${
                      ticket?.queue_position ? ` (Queue #${ticket.queue_position})` : ''
                    } — please wait, a representative will reply here shortly`}
              </span>
            </div>
          )}

          {isResolutionProposed && (
            <div className="px-5 py-3 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs sm:text-sm font-medium text-amber-950">
                {isBn
                  ? 'এজেন্ট সমস্যার সমাধান প্রস্তাব করেছেন। সমাধান হলে নিশ্চিত করুন:'
                  : 'Agent proposed a resolution. Confirm if your issue is resolved:'}
              </p>
              <button
                type="button"
                onClick={handleConfirmResolution}
                disabled={sending}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-bold min-h-[40px]"
              >
                <CheckCircle2 className="w-4 h-4" />
                {isBn ? 'সমস্যা সমাধান হয়েছে (নিশ্চিত করুন)' : 'Issue Resolved (Confirm)'}
              </button>
            </div>
          )}

          {/* Quick Help Chips (Payment, Dividend Rules, AI OTP & Admin-Managed Topics) */}
          <div className="px-4 py-2 bg-white border-b border-slate-100 flex items-center gap-2 overflow-x-auto text-xs">
            {!isGuest && (
              <button
                type="button"
                onClick={() =>
                  sendChatMessage(
                    isBn
                      ? 'আমার অ্যাকাউন্টের জন্য এককালীন OTP দিন'
                      : 'Please issue a one-time OTP for my account'
                  )
                }
                disabled={sending}
                className="px-3 py-1 rounded-full bg-amber-100 border border-amber-300 text-slate-900 font-bold whitespace-nowrap hover:bg-amber-200"
              >
                OTP
              </button>
            )}
            {quickTopics.map((topic, idx) => (
              <button
                key={`${topic}-${idx}`}
                type="button"
                onClick={() => sendChatMessage(topic)}
                disabled={sending}
                className="px-3 py-1 rounded-full bg-slate-50 border border-slate-200 text-slate-700 font-semibold whitespace-nowrap hover:bg-emerald-50 hover:border-emerald-200"
              >
                {topic}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 bg-[#F7FAF7]">
            {messages.map((m, idx) => {
              if (m.sender_type === 'system' && (m as any).migrated_sender_type !== 'agent') {
                return (
                  <div key={m.id} className="text-center">
                    <span className="inline-block px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-slate-700">
                      {localizeMessage(m.content, isBn)}
                    </span>
                  </div>
                );
              }
              const isMember = m.sender_type === 'member' || m.sender_type === 'user';
              const isAgent = m.sender_type === 'agent' || (m as any).migrated_sender_type === 'agent';
              const badgeText = isMember ? 'Member' : isAgent ? 'Agent Support' : 'AI Support';
              const msgContent = String(m.content || '');
              const displayedContent =
                !isMember && !isAgent
                  ? replaceSupportLinksInText(
                      msgContent,
                      activeAppDownloadUrl,
                      activeTelegramUrl
                    )
                  : msgContent;
              const isTelegramClosedMessage =
                !activeTelegramUrl &&
                (displayedContent.includes(TELEGRAM_CLOSED_REPLY_BN) ||
                  msgContent.includes('টেলিগ্রাম চ্যানেলটি বর্তমানে বন্ধ'));
              const hasAppOrTgLink =
                !isTelegramClosedMessage &&
                (Boolean(activeAppDownloadUrl && displayedContent.includes(activeAppDownloadUrl)) ||
                  Boolean(activeTelegramUrl && displayedContent.includes(activeTelegramUrl)));
              const rawActionType =
                m.action_type ||
                (!isMember && !isAgent
                  ? isHandoffPromptMessage(msgContent)
                    ? 'confirm_agent_handoff'
                    : hasAppOrTgLink
                    ? 'app_telegram_cta'
                    : msgContent.includes('পাসওয়ার্ড রিসেট')
                    ? 'forgot_password'
                    : msgContent.includes('এজেন্টের সাথে কথা বলুন') ||
                      msgContent.includes('এজেন্টের সঙ্গে কথা বলুন')
                    ? 'escalate_agent'
                    : null
                  : null);
              const actionType =
                isTelegramClosedMessage && rawActionType === 'app_telegram_cta'
                  ? null
                  : rawActionType;
              const isLatestAiPrompt =
                idx === messages.length - 1 ||
                messages.slice(idx + 1).every((later) => later.sender_type === 'system');

              return (
                <div key={m.id} className={`flex flex-col ${isMember ? 'items-end' : 'items-start'}`}>
                  <div className="flex items-center gap-1.5 text-[11px] text-slate-500 mb-1 px-1">
                    {!isMember &&
                      (isAgent ? (
                        <Headphones className="w-3.5 h-3.5 text-orange-600" />
                      ) : (
                        <Bot className="w-3.5 h-3.5 text-emerald-700" />
                      ))}
                    <span
                      className={`px-1.5 py-0.5 rounded font-bold text-[10px] ${
                        isAgent
                          ? 'bg-orange-100 text-orange-800'
                          : isMember
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-slate-100 text-emerald-900'
                      }`}
                    >
                      {badgeText}
                    </span>
                    <span className="font-semibold text-slate-600">
                      {isGuest && isMember
                        ? isBn
                          ? 'অতিথি (লগইন ছাড়া)'
                          : 'Guest (Logged out)'
                        : /^অতিথি\s*\(/i.test(String(m.sender_name || ''))
                        ? 'অতিথি (লগইন ছাড়া)'
                        : m.sender_name}
                    </span>
                    <span>·</span>
                    <span>{formatDateTimeBn(m.created_at, isBn)}</span>
                  </div>
                  <div
                    className={`max-w-[85%] sm:max-w-[75%] rounded-2xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap space-y-2 ${
                      isMember
                        ? 'bg-emerald-700 text-white rounded-br-sm'
                        : isAgent
                        ? 'bg-orange-50 border border-orange-200 text-slate-900 rounded-bl-sm'
                        : 'bg-white border border-emerald-100 text-slate-900 rounded-bl-sm'
                    }`}
                  >
                    <ChatMediaItem
                      mediaUrl={m.media_url || undefined}
                      mediaType={m.media_type as any}
                      mediaName={m.media_name || undefined}
                      onImageClick={(url) => setLightboxImageUrl(url)}
                    />
                    {m.content && (
                      <p className="break-words">
                        {displayedContent.split(/(https?:\/\/[^\s]+)/g).map((part, pIdx) =>
                          /^https?:\/\/[^\s]+$/i.test(part) ? (
                            <a
                              key={pIdx}
                              href={part}
                              target="_blank"
                              rel="noopener noreferrer"
                              {...(activeAppDownloadUrl && part === activeAppDownloadUrl
                                ? { download: 'Fruvella-App.apk' }
                                : {})}
                              className={`underline font-semibold break-all ${
                                isMember ? 'text-white hover:text-emerald-100' : 'text-emerald-700 hover:text-emerald-900'
                              }`}
                            >
                              {part}
                            </a>
                          ) : (
                            <React.Fragment key={pIdx}>{part}</React.Fragment>
                          )
                        )}
                      </p>
                    )}

                    {isMember && (m.delivery_status === 'queued' || m.delivery_status === 'failed') && (
                      <div className="pt-1.5 mt-1 border-t border-white/25 flex items-center justify-between gap-2 text-[10px] text-amber-100">
                        <span>
                          {isBn
                            ? 'অফলাইনে সংরক্ষিত · সংযোগ হলে পাঠানো হবে'
                            : 'Saved offline · Will send when reconnected'}
                        </span>
                        <button
                          type="button"
                          onClick={() => flushQueuedMessages()}
                          className="underline font-bold text-white hover:text-amber-200 shrink-0"
                        >
                          {isBn ? 'এখনই পাঠান' : 'Send Now'}
                        </button>
                      </div>
                    )}

                    {!isMember && actionType === 'confirm_agent_handoff' && isLatestAiPrompt && !isAgentAccepted && !isAgentRequested && liveSupportEnabled && (
                      <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => sendChatMessage('হ্যাঁ')}
                          disabled={sending}
                          className="inline-flex items-center justify-center min-w-[76px] px-4 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs font-bold shadow-xs"
                        >
                          হ্যাঁ
                        </button>
                        <button
                          type="button"
                          onClick={() => sendChatMessage('না')}
                          disabled={sending}
                          className="inline-flex items-center justify-center min-w-[76px] px-4 py-1.5 rounded-xl bg-slate-200 hover:bg-slate-300 disabled:opacity-60 text-slate-900 text-xs font-bold shadow-xs"
                        >
                          না
                        </button>
                        <button
                          type="button"
                          onClick={() => sendChatMessage('বাতিল')}
                          disabled={sending}
                          className="inline-flex items-center justify-center min-w-[76px] px-4 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 disabled:opacity-60 text-rose-700 text-xs font-bold shadow-xs"
                        >
                          বাতিল
                        </button>
                      </div>
                    )}

                    {!isMember && actionType === 'app_telegram_cta' && (activeAppDownloadUrl || activeTelegramUrl) && (
                      <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap items-center gap-2">
                        {activeAppDownloadUrl && (
                          <a
                            href={activeAppDownloadUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            download="Fruvella-App.apk"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xs"
                          >
                            <Download className="w-3.5 h-3.5" />
                            অ্যাপ ডাউনলোড করুন
                          </a>
                        )}
                        {activeTelegramUrl && (
                          <a
                            href={activeTelegramUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold shadow-xs"
                          >
                            <Send className="w-3.5 h-3.5" />
                            টেলিগ্রাম গ্রুপে জয়েন করুন
                          </a>
                        )}
                      </div>
                    )}

                    {!isMember && !isGuest && onNavigateSection && m.nav_target && SUPPORT_NAV_LABELS_BN[m.nav_target] && (
                      <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => onNavigateSection(m.nav_target!)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xs"
                        >
                          <ArrowUpRight className="w-3.5 h-3.5" />
                          {SUPPORT_NAV_LABELS_BN[m.nav_target]}
                        </button>
                      </div>
                    )}

                    {!isMember && actionType && actionType !== 'confirm_agent_handoff' && actionType !== 'app_telegram_cta' && (
                      <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap gap-2">
                        {actionType === 'forgot_password' && !hidePasswordResetTab && (
                          <button
                            type="button"
                            onClick={() => setViewMode('password')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-500 text-slate-950 text-xs font-bold shadow-xs"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            {isBn ? 'পাসওয়ার্ড রিসেট শুরু করুন' : 'Start Password Reset'}
                          </button>
                        )}

                        {!isAgentAccepted &&
                          !isAgentRequested &&
                          liveSupportEnabled &&
                          (actionType === 'escalate_agent' || actionType === 'forgot_password') && (
                            <button
                              type="button"
                              onClick={() =>
                                handleRequestAgent(
                                  actionType === 'forgot_password'
                                    ? isBn
                                      ? 'পাসওয়ার্ড রিসেট OTP সহায়তা'
                                      : 'Password Reset OTP Support'
                                    : undefined
                                )
                              }
                              disabled={sending}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-white text-xs font-bold shadow-xs"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              {isBn ? 'এজেন্টের সাথে কথা বলুন' : 'Talk to Live Agent'}
                            </button>
                          )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {adminTyping && (
              <div className="flex items-start px-1" aria-live="polite">
                <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl rounded-bl-sm bg-orange-50 border border-orange-200 text-xs font-semibold text-orange-800 shadow-xs">
                  <Headphones className="w-3.5 h-3.5 text-orange-600 shrink-0" />
                  <span>{isBn ? 'অ্যাডমিন লিখছেন...' : 'Admin is typing...'}</span>
                  <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                    <span className="w-1.5 h-1.5 rounded-full bg-orange-500 animate-bounce [animation-delay:-0.2s]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-orange-500 animate-bounce [animation-delay:-0.1s]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-orange-500 animate-bounce" />
                  </span>
                </div>
              </div>
            )}
            {!adminTyping && !isAgentAccepted && sending && !messages.some((m) => m.id === -999999) && (
              <div className="flex items-start px-1" aria-live="polite">
                <div className="inline-flex items-center gap-2 px-3.5 py-2 rounded-2xl rounded-bl-sm bg-white border border-emerald-200 text-xs font-semibold text-emerald-800 shadow-xs">
                  <Bot className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span>{isBn ? 'AI লিখছেন...' : 'AI is typing...'}</span>
                  <span className="inline-flex items-center gap-0.5" aria-hidden="true">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce [animation-delay:-0.2s]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce [animation-delay:-0.1s]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-bounce" />
                  </span>
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {error && (
            <div className="px-4 py-2 bg-red-50 border-t border-red-200 text-xs text-red-700">
              {localizeMessage(error, isBn)}
            </div>
          )}

          {pendingMedia && (
            <div className="px-4 py-2 bg-emerald-50 border-t border-emerald-100 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                {pendingMedia.mediaType === 'image' ? (
                  <PendingMediaThumb
                    mediaUrl={pendingMedia.mediaUrl}
                    mediaName={pendingMedia.mediaName}
                  />
                ) : (
                  <span className="px-2 py-1 rounded bg-emerald-700 text-white font-bold text-[10px] shrink-0">
                    VIDEO
                  </span>
                )}
                <span className="truncate font-semibold text-emerald-950">{pendingMedia.mediaName}</span>
              </div>
              <button
                type="button"
                onClick={() => setPendingMedia(null)}
                className="p-1 rounded-lg hover:bg-red-100 text-red-700"
                title={isBn ? 'সরান' : 'Remove'}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {(() => {
            const lastAiMsgContent =
              [...messages].reverse().find((m) => m.sender_type === 'ai')?.content || '';
            const showAwaitingDetailsBar =
              !isGuest &&
              ticket?.agent_handoff_stage === 'awaiting_details' &&
              !isAgentAccepted &&
              !isAgentRequested &&
              !lastAiMsgContent.includes(AGENT_HANDOFF_CANCELLED_BN) &&
              !lastAiMsgContent.includes(AGENT_HANDOFF_DECLINED_BN) &&
              !lastAiMsgContent.includes(AGENT_HANDOFF_DONE_BN) &&
              !lastAiMsgContent.includes('টিকিট তৈরি হয়েছে');
            if (!showAwaitingDetailsBar) return null;
            return (
              <div className="px-4 py-2 bg-amber-50 border-t border-amber-200 flex items-center justify-between gap-2 text-xs text-amber-950">
                <span className="font-medium">
                  {isBn
                    ? 'টিকিটের তথ্য লেখার ধাপ চালু আছে। সাধারণ চ্যাটে ফিরতে বাতিল চাপুন।'
                    : 'Ticket details step is active. Press Cancel to return to normal chat.'}
                </span>
                <button
                  type="button"
                  onClick={() => sendChatMessage('বাতিল')}
                  disabled={sending}
                  className="px-3 py-1 rounded-lg bg-rose-100 hover:bg-rose-200 text-rose-800 font-bold text-xs shrink-0 disabled:opacity-60"
                >
                  {isBn ? 'বাতিল' : 'Cancel'}
                </button>
              </div>
            );
          })()}

          <div className="p-3 sm:p-4 bg-white border-t border-slate-100">
            <form onSubmit={handleSend} className="flex items-center gap-2">
              {!isGuest && (
                <label
                  title={isBn ? 'ছবি বা ভিডিও যুক্ত করুন' : 'Attach image or video'}
                  aria-label={isBn ? 'ছবি বা ভিডিও যুক্ত করুন' : 'Attach image or video'}
                  className={`relative px-3 py-3 rounded-2xl bg-slate-100 hover:bg-emerald-50 active:bg-emerald-100 border border-slate-200 text-slate-700 text-xs font-bold inline-flex items-center justify-center gap-1.5 min-h-[46px] min-w-[46px] shrink-0 cursor-pointer select-none transition-colors ${
                    uploadingMedia || sending ? 'opacity-60 pointer-events-none' : ''
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*,video/*"
                    onChange={handleSelectMediaFile}
                    disabled={uploadingMedia || sending}
                    className="sr-only"
                  />
                  {uploadingMedia ? (
                    <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
                  ) : (
                    <ImagePlus className="w-4 h-4 text-emerald-700" />
                  )}
                  <span className="text-[11px] font-bold">
                    {uploadingMedia ? (isBn ? 'আপলোড...' : 'Uploading...') : isBn ? 'ছবি' : 'Photo'}
                  </span>
                </label>
              )}
              <input
                type="text"
                value={input}
                maxLength={isGuest ? 500 : undefined}
                onChange={(e) => setInput(e.target.value)}
                placeholder={
                  isGuest
                    ? isBn
                      ? 'সাধারণ প্রশ্ন লিখুন (সর্বোচ্চ ৫০০ অক্ষর; ছবি পাঠাতে লগইন করুন)...'
                      : 'Ask a general question (max 500 chars; log in for photos)...'
                    : pendingMedia?.mediaType === 'image'
                    ? isBn
                      ? 'ছবির সাথে কিছু লিখুন অথবা সরাসরি পাঠান...'
                      : 'Add a caption or send photo...'
                    : isAgentAccepted
                    ? isBn
                      ? 'এজেন্টকে আপনার বার্তা লিখুন (বাংলা বা বাংলিশ)...'
                      : 'Write a message to live agent...'
                    : isBn
                    ? 'সহজ বাংলা বা বাংলিশে প্রশ্ন লিখুন বা ছবি পাঠান...'
                    : 'Ask your question or attach a photo...'
                }
                className="flex-1 px-4 py-3 rounded-2xl bg-slate-50 border border-slate-200 text-sm focus:outline-none focus:border-emerald-600"
              />
              <button
                type="submit"
                disabled={sending || uploadingMedia || (!input.trim() && !pendingMedia)}
                className="px-4 sm:px-5 py-3 rounded-2xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold text-sm inline-flex items-center gap-1.5 min-h-[46px] shrink-0"
              >
                <Send className="w-4 h-4" />
                {isBn ? 'পাঠান' : 'Send'}
              </button>
            </form>
          </div>
          {lightboxImageUrl && (
            <div
              onClick={() => setLightboxImageUrl(null)}
              className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4"
            >
              <img
                src={lightboxImageUrl}
                alt={isBn ? 'ছবি প্রিভিউ' : 'Image Preview'}
                className="max-h-[85vh] max-w-[95vw] rounded-2xl object-contain shadow-2xl"
              />
            </div>
          )}
        </>
      )}

      {/* ================================================================ */}
      {/* ADMIN-ONLY OTP PASSWORD RESET (PHONE + ACCOUNT NAME -> OTP BOX)  */}
      {/* ================================================================ */}
      {viewMode === 'password' && !hidePasswordResetTab && (
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 bg-[#F7FAF7] space-y-5">
          <div className="bg-white rounded-2xl border border-emerald-100 p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-bold text-emerald-800">
                {isBn
                  ? 'পাসওয়ার্ড ভুলে গেলে নিরাপদ রিসেট (শুধুমাত্র অ্যাডমিন OTP)'
                  : 'Secure Password Reset (Admin OTP Only)'}
              </p>
              <p className="text-xs text-slate-600 mt-0.5">
                {isBn
                  ? 'পাসওয়ার্ড ভুলে যাওয়ার OTP শুধুমাত্র অ্যাডমিন দিবেন (AI কখনো এই OTP দিবে না) · মেয়াদ ৩ মিনিট · একবার ব্যবহারযোগ্য · ৩ বার ভুল দিলে ১০ মিনিট ব্লক।'
                  : 'Forgot-password OTP is issued exclusively by Admin (never AI) · Valid 3 min · Single-use · 3 wrong attempts block for 10 min.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setViewMode('chat')}
              className="px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold hover:bg-emerald-100"
            >
              {isBn ? '← চ্যাটে ফিরে যান' : '← Back to Chat'}
            </button>
          </div>

          {resetError && (
            <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-xs sm:text-sm text-red-800 font-medium">
              {localizeMessage(resetError, isBn)}
            </div>
          )}

          {/* Step 2: Check Registered Phone + Account Name */}
          {resetStep === 2 && (
            <form
              onSubmit={handleCheckPhone}
              noValidate
              className="bg-white rounded-3xl border border-emerald-100 p-6 space-y-4 shadow-sm max-w-xl mx-auto"
            >
              <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-emerald-50 border border-emerald-100">
                <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                <p className="text-xs sm:text-sm text-emerald-950 leading-relaxed">
                  {isBn
                    ? 'আপনার নিবন্ধিত মোবাইল নম্বর এবং অ্যাকাউন্টের পুরো নাম দিন। যাচাই সফল হলে সরাসরি OTP দেওয়ার বক্স চালু হবে।'
                    : 'Enter your registered mobile number and full account name. Once verified, the OTP entry box will open.'}
                </p>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {isBn ? 'নিবন্ধিত মোবাইল নম্বর *' : 'Registered Mobile Number *'}
                </label>
                <input
                  type="tel"
                  required
                  value={resetPhone}
                  onChange={(e) => setResetPhone(e.target.value)}
                  placeholder="01XXXXXXXXX"
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-mono-num focus:outline-none focus:border-emerald-600"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {isBn ? 'অ্যাকাউন্টের পুরো নাম *' : 'Full Account Name *'}
                </label>
                <input
                  type="text"
                  required
                  value={resetAccountName}
                  onChange={(e) => setResetAccountName(e.target.value)}
                  placeholder={isBn ? 'অ্যাকাউন্টে নিবন্ধিত আপনার পুরো নাম' : 'Your registered full name'}
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-emerald-600"
                />
              </div>
              <button
                type="submit"
                disabled={resetBusy}
                className="w-full py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold text-sm"
              >
                {resetBusy
                  ? isBn
                    ? 'অপেক্ষা করুন...'
                    : 'Please wait...'
                  : isBn
                  ? 'নম্বর ও নাম যাচাই করে এগিয়ে যান'
                  : 'Verify & Continue'}
              </button>
            </form>
          )}

          {/* Step 3 & 4 (Fallback if navigated manually) */}
          {(resetStep === 3 || resetStep === 4) && (
            <div className="bg-white rounded-3xl border border-emerald-100 p-6 space-y-4 shadow-sm max-w-xl mx-auto">
              <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-100 text-xs sm:text-sm text-emerald-950 space-y-1">
                <p className="font-bold">
                  {isBn ? 'যাচাইকৃত নম্বর:' : 'Verified number:'}{' '}
                  <span className="font-mono-num">{resetPhone}</span> ({memberCheckInfo?.memberHint} ·{' '}
                  {memberCheckInfo?.memberCode})
                </p>
                <p>
                  {isBn
                    ? 'অ্যাডমিনের কাছ থেকে ৩ মিনিটের একবারের OTP নিয়ে নিচের বাটনে চাপ দিয়ে OTP বক্স খুলুন (AI এই OTP দিবে না)।'
                    : 'Obtain a 3-minute one-time OTP from Admin and tap below to enter it (AI cannot issue this OTP).'}
                </p>
              </div>

              {!otpRequestedToAgent && (
                <button
                  type="button"
                  disabled={resetBusy}
                  onClick={handleRequestResetFromAgent}
                  className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white font-bold text-sm inline-flex items-center justify-center gap-2"
                >
                  <Headphones className="w-4 h-4" />
                  {resetBusy
                    ? isBn
                      ? 'অপেক্ষা করুন...'
                      : 'Please wait...'
                    : isBn
                    ? 'অ্যাডমিন / এজেন্টের কাছে OTP অনুরোধ পাঠান'
                    : 'Request OTP from Admin / Agent'}
                </button>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setResetStep(5)}
                  className="flex-1 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm"
                >
                  {isBn ? 'অ্যাডমিন OTP লিখুন →' : 'Enter Admin OTP →'}
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('chat')}
                  className="px-4 py-3 rounded-xl bg-amber-100 hover:bg-amber-200 text-emerald-950 font-bold text-xs"
                >
                  {isBn ? 'এজেন্ট চ্যাট দেখুন' : 'View Agent Chat'}
                </button>
              </div>
              <button
                type="button"
                onClick={() => setResetStep(2)}
                className="text-xs font-bold text-slate-500 hover:text-slate-700"
              >
                {isBn ? '← নম্বর ও নাম পরিবর্তন করুন' : '← Change Number & Name'}
              </button>
            </div>
          )}

          {/* Step 5: Direct OTP Input Box (Opened immediately after Phone + Name check) */}
          {resetStep === 5 && (
            <form
              onSubmit={handleVerifyAdminOtp}
              noValidate
              className="bg-white rounded-3xl border border-emerald-100 p-6 space-y-4 shadow-sm max-w-xl mx-auto"
            >
              <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-amber-50 border border-amber-200">
                <ShieldCheck className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                <div className="text-xs sm:text-sm text-emerald-950 leading-relaxed space-y-1">
                  <p className="font-bold">
                    {isBn ? 'যাচাইকৃত অ্যাকাউন্ট:' : 'Verified Account:'}{' '}
                    <span className="font-mono-num">{resetPhone}</span> ({memberCheckInfo?.memberHint || resetAccountName})
                  </p>
                  <p>
                    {isBn
                      ? 'শুধুমাত্র অ্যাডমিন প্রদত্ত ৬ সংখ্যার এককালীন OTP লিখুন (মেয়াদ ৩ মিনিট · AI দিবে না · ৩ বার ভুল হলে ১০ মিনিট ব্লক)।'
                      : 'Enter the 6-digit single-use OTP provided by Admin (valid 3 min · never AI · 3 wrong tries block 10 min).'}
                  </p>
                </div>
              </div>

              {!memberCheckInfo?.hasActiveOtp && (
                <div className="p-3 rounded-2xl bg-orange-50 border border-orange-200 space-y-2 text-xs text-orange-950">
                  <p className="font-semibold">
                    {otpRequestedToAgent
                      ? isBn
                        ? 'অ্যাডমিন/এজেন্টের কাছে অনুরোধ পাঠানো হয়েছে। অ্যাডমিন ৩ মিনিটের OTP দিলে সেটি নিচে লিখুন।'
                        : 'Request sent to Admin/Agent. Once Admin provides your 3-minute OTP, enter it below.'
                      : isBn
                      ? 'আপনার কাছে এখনো অ্যাডমিন OTP না থাকলে নিচের বাটনে ক্লিক করে এজেন্ট চ্যাটে অনুরোধ পাঠাতে পারেন।'
                      : 'If you do not have an Admin OTP yet, click below to send a request in Agent Chat.'}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {!otpRequestedToAgent && (
                      <button
                        type="button"
                        disabled={resetBusy}
                        onClick={handleRequestResetFromAgent}
                        className="px-3 py-1.5 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5"
                      >
                        <Headphones className="w-3.5 h-3.5" />
                        {resetBusy
                          ? isBn
                            ? 'অপেক্ষা করুন...'
                            : 'Please wait...'
                          : isBn
                          ? 'অ্যাডমিন OTP অনুরোধ পাঠান'
                          : 'Request Admin OTP'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setViewMode('chat')}
                      className="px-3 py-1.5 rounded-xl bg-white border border-orange-300 text-orange-900 text-xs font-bold hover:bg-orange-100"
                    >
                      {isBn ? 'এজেন্ট চ্যাট খুলুন' : 'Open Agent Chat'}
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {isBn ? 'অ্যাডমিন প্রদত্ত ৬ সংখ্যার OTP কোড *' : 'Admin-Issued 6-Digit OTP Code *'}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={adminOtpInput}
                  onChange={(e) => setAdminOtpInput(e.target.value)}
                  placeholder={isBn ? '৬ সংখ্যার OTP কোড লিখুন (মেয়াদ ৩ মিনিট)' : 'Enter 6-digit OTP (valid 3 min)'}
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm font-mono-num focus:outline-none focus:border-emerald-600"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setResetStep(2)}
                  className="px-4 py-3 rounded-xl bg-slate-100 text-slate-700 font-bold text-sm"
                >
                  {isBn ? 'পিছনে' : 'Back'}
                </button>
                <button
                  type="submit"
                  disabled={resetBusy}
                  className="flex-1 py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold text-sm"
                >
                  {resetBusy
                    ? isBn
                      ? 'অপেক্ষা করুন...'
                      : 'Please wait...'
                    : isBn
                    ? 'OTP যাচাই করুন'
                    : 'Verify OTP'}
                </button>
              </div>
            </form>
          )}

          {/* Step 6 & 7: Enter New Password & Save */}
          {resetStep === 6 && (
            <form
              onSubmit={handleCompleteReset}
              noValidate
              className="bg-white rounded-3xl border border-emerald-100 p-6 space-y-4 shadow-sm max-w-xl mx-auto"
            >
              <div className="flex items-start gap-3 p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200">
                <Lock className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                <p className="text-xs sm:text-sm text-emerald-950 leading-relaxed">
                  {isBn
                    ? 'OTP যাচাই সফল হয়েছে! এখন আপনার নতুন পাসওয়ার্ড লিখে সংরক্ষণ করুন।'
                    : 'OTP verified! Now enter and save your new password.'}
                </p>
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {isBn ? 'নতুন পাসওয়ার্ড (কমপক্ষে ৬ অক্ষর)' : 'New Password (min 6 characters)'}
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder={isBn ? 'নতুন পাসওয়ার্ড লিখুন' : 'Enter new password'}
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-emerald-600"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  {isBn ? 'নতুন পাসওয়ার্ড নিশ্চিত করুন' : 'Confirm New Password'}
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={isBn ? 'আবার নতুন পাসওয়ার্ড লিখুন' : 'Re-enter new password'}
                  className="w-full px-4 py-3 rounded-xl border border-slate-200 text-sm focus:outline-none focus:border-emerald-600"
                />
              </div>
              <button
                type="submit"
                disabled={resetBusy}
                className="w-full py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-bold text-sm"
              >
                {resetBusy
                  ? isBn
                    ? 'অপেক্ষা করুন...'
                    : 'Please wait...'
                  : isBn
                  ? 'নতুন পাসওয়ার্ড সংরক্ষণ করুন'
                  : 'Save New Password'}
              </button>
            </form>
          )}

          {/* Step 8: Success */}
          {resetStep === 8 && (
            <div className="bg-white rounded-3xl border border-emerald-200 p-6 space-y-4 shadow-sm max-w-xl mx-auto text-center">
              <div className="w-12 h-12 rounded-2xl bg-emerald-50 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-7 h-7 text-emerald-700" />
              </div>
              <h3 className="font-bold text-base text-slate-900">
                {isBn ? 'পাসওয়ার্ড সফলভাবে পরিবর্তন হয়েছে!' : 'Password Changed Successfully!'}
              </h3>
              <p className="text-sm text-slate-700">{localizeMessage(resetDoneMsg, isBn)}</p>
              {onBackToLogin && (
                <button
                  type="button"
                  onClick={() => onBackToLogin(resetPhone)}
                  className="w-full py-3 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm"
                >
                  {isBn ? 'নতুন পাসওয়ার্ড দিয়ে লগইন করুন' : 'Sign In with New Password'}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
