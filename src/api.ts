import { handleFirebaseApiRequest } from './lib/firebaseBackend.ts';
import { auth } from './firebase.ts';
import { isFirebaseAdminSessionEmail } from './lib/firebaseAdminSync.ts';
import type { LiveAdminPublicInfo } from './lib/liveAdminInfo.ts';

// Express Bearer tokens are kept strictly in JS memory (Firebase Auth manages persistent login securely)
const CUSTOMER_PROFILE_CACHE_KEY = 'fruvella_cached_member_profile';
const LEGACY_TOKEN_KEYS = ['fruvella_customer_token', 'fruvella_admin_token', 'fruvella_agent_token'];
const API_BASE_STORAGE_KEY = 'fruvella_api_base_url';

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, val: string | null) {
  try {
    if (val) window.localStorage.setItem(key, val);
    else window.localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

function sanitizeBaseUrl(raw?: string | null): string | null {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1';
    if (u.protocol === 'https:' || (isLocal && u.protocol === 'http:')) {
      return `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname}`.replace(/\/+$/, '');
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

const TRUSTED_REMOTE_API_HOSTS = new Set(['fruvella-app.onrender.com']);

function isTrustedRemoteBaseUrl(raw?: string | null): string | null {
  const sanitized = sanitizeBaseUrl(raw);
  if (!sanitized) return null;
  try {
    const u = new URL(sanitized);
    const host = u.hostname.toLowerCase();
    if (typeof window !== 'undefined' && u.origin === window.location.origin) {
      return sanitized;
    }
    if (u.protocol === 'https:' && TRUSTED_REMOTE_API_HOSTS.has(host)) {
      return sanitized;
    }
    if (
      typeof window !== 'undefined' &&
      (host === 'localhost' || host === '127.0.0.1') &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    ) {
      return sanitized;
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

function getConfiguredRemoteApiBase(): string | null {
  try {
    if (typeof window !== 'undefined') {
      // Security: always purge any previously stored external API base URL so tokens are never leaked.
      writeStored(API_BASE_STORAGE_KEY, null);

      const winBase = isTrustedRemoteBaseUrl((window as any).__FRUVELLA_API_BASE__);
      if (winBase) return winBase;

      // fruvella.xyz -> Render backend, onrender.com -> relative path
      const host = window.location.hostname.toLowerCase();
      if (host === 'fruvella.xyz' || host === 'www.fruvella.xyz' || host.endsWith('.fruvella.xyz')) {
        return 'https://fruvella-app.onrender.com';
      }
      if (host.includes('onrender.com') || host === 'localhost' || host === '127.0.0.1') {
        return null;
      }
    }
  } catch {
    // ignore URL parse error
  }
  const envBase = isTrustedRemoteBaseUrl(
    (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_API_BASE_URL) || ''
  );
  return envBase;
}

let cachedActiveApiBase: string | null = null;

export function getApiBaseUrl(): string {
  if (cachedActiveApiBase !== null) return cachedActiveApiBase;
  return getConfiguredRemoteApiBase() || '';
}

export function resolveApiUrl(path: string, baseOverride?: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = (baseOverride !== undefined ? baseOverride : getApiBaseUrl()).replace(/\/+$/, '');
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export const SERVER_BUSY_BN = 'সার্ভার এখন ব্যস্ত আছে, একটু পরে আবার চেষ্টা করুন।';

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function isHtmlOrNonJsonContentType(contentType: string | null): boolean {
  const ct = String(contentType || '').toLowerCase();
  if (!ct) return false;
  return ct.includes('text/html') || ct.includes('text/plain');
}

let memoryAuthToken: string | null = null;
let memoryAdminToken: string | null = null;
let memoryAgentToken: string | null = null;

// Clean up any legacy Express bearer tokens and untrusted saved API base URL left in localStorage
for (const legacyKey of LEGACY_TOKEN_KEYS) {
  writeStored(legacyKey, null);
}
writeStored(API_BASE_STORAGE_KEY, null);

const GUEST_SUPPORT_KEY = 'fruvella_guest_support_id';
const GUEST_TOKEN_KEY = 'fruvella_guest_token';

export function getGuestSupportId(): string | null {
  return readStored(GUEST_SUPPORT_KEY);
}

export function setGuestSupportId(id: string | null) {
  writeStored(GUEST_SUPPORT_KEY, id);
}

export function getGuestSupportToken(): string | null {
  return readStored(GUEST_TOKEN_KEY);
}

export function setGuestSupportToken(token: string | null) {
  writeStored(GUEST_TOKEN_KEY, token);
}

let serverSessionActive = false;

export function setServerSessionActive(active: boolean) {
  serverSessionActive = Boolean(active);
}

export function setCustomerToken(token: string | null) {
  memoryAuthToken = token;
  if (!token || token.startsWith('fb_direct_')) {
    serverSessionActive = false;
  } else {
    serverSessionActive = true;
  }
}

export function getCustomerToken(): string | null {
  return memoryAuthToken;
}

export function saveCachedMemberProfile(profile: any) {
  if (!profile || typeof profile !== 'object' || Number(profile.id || 0) <= 0 || profile.role !== 'member') {
    return;
  }
  try {
    window.localStorage.setItem(CUSTOMER_PROFILE_CACHE_KEY, JSON.stringify(profile));
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedMemberProfile<T = any>(): T | null {
  try {
    const raw = window.localStorage.getItem(CUSTOMER_PROFILE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && Number(parsed.id || 0) > 0 && parsed.role === 'member') {
      return parsed as T;
    }
    return null;
  } catch {
    return null;
  }
}

export function clearCachedMemberProfile() {
  writeStored(CUSTOMER_PROFILE_CACHE_KEY, null);
}

export function setAdminToken(token: string | null) {
  memoryAdminToken = token;
}

export function getAdminToken(): string | null {
  return memoryAdminToken;
}

export function setAgentToken(token: string | null) {
  memoryAgentToken = token;
}

export function getAgentToken(): string | null {
  return memoryAgentToken;
}

function buildApiHeaders(
  options: RequestInit = {},
  tokenOverride?: string | null
): Record<string, string> {
  const token = tokenOverride !== undefined ? tokenOverride : memoryAuthToken;
  const guestId = getGuestSupportId();
  const guestToken = getGuestSupportToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'FRUVELLA',
    ...(guestId ? { 'X-Guest-Support-Id': guestId } : {}),
    ...(guestToken ? { 'X-Guest-Support-Token': guestToken } : {}),
    ...((options.headers as Record<string, string>) || {}),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  return headers;
}

async function fetchWithBaseResolution(
  path: string,
  options: RequestInit,
  expectEventStream = false,
  maxRetries = 2
): Promise<Response> {
  const configuredBase = getConfiguredRemoteApiBase();
  const currentOrigin =
    typeof window !== 'undefined' ? window.location.origin.replace(/\/+$/, '') : '';
  const primaryBase =
    cachedActiveApiBase ??
    (configuredBase && configuredBase !== currentOrigin ? configuredBase : '');

  const tryBases: string[] = [];
  if (primaryBase) {
    tryBases.push(primaryBase);
    tryBases.push('');
  } else {
    tryBases.push('');
    if (configuredBase && configuredBase !== currentOrigin) {
      tryBases.push(configuredBase);
    }
  }

  const uniqueBases = Array.from(new Set(tryBases));
  let lastError: any = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      await waitMs(700 * attempt);
    }
    for (const base of uniqueBases) {
      const targetUrl = resolveApiUrl(path, base);
      try {
        const res = await fetch(targetUrl, {
          ...options,
          credentials: 'include',
        });
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        const gotHtmlFallback =
          isHtmlOrNonJsonContentType(ct) && (!expectEventStream || !ct.includes('text/event-stream'));

        if (gotHtmlFallback) {
          lastError = Object.assign(new Error(SERVER_BUSY_BN), {
            status: res.status >= 400 ? res.status : 503,
            isBackendUnavailable: true,
            isBusy: true,
          });
          continue;
        }

        if (isRetryableStatus(res.status) && attempt < maxRetries) {
          lastError = Object.assign(new Error(SERVER_BUSY_BN), {
            status: res.status,
            isBusy: true,
          });
          continue;
        }

        if (base && cachedActiveApiBase !== base) {
          cachedActiveApiBase = base;
        }
        return res;
      } catch (err) {
        lastError = err;
      }
    }
  }

  if (lastError && (lastError.isBackendUnavailable || lastError.status === 503 || lastError.isBusy)) {
    throw lastError;
  }
  const netErr = new Error(SERVER_BUSY_BN) as Error & {
    status?: number;
    isNetworkError?: boolean;
    isBackendUnavailable?: boolean;
    isBusy?: boolean;
  };
  netErr.isNetworkError = true;
  netErr.isBackendUnavailable = true;
  netErr.isBusy = true;
  throw netErr;
}

let cachedFirebaseDirectMode = false;
let permanentStaticDirectMode = false;
let lastDirectFallbackAt = 0;
const DIRECT_REPROBE_INTERVAL_MS = 30000;

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (!permanentStaticDirectMode) {
      cachedFirebaseDirectMode = false;
    }
  });
}

function shouldUseFirebaseDirectNow(): boolean {
  if (permanentStaticDirectMode) return true;
  if (!cachedFirebaseDirectMode) return false;
  if (Date.now() - lastDirectFallbackAt >= DIRECT_REPROBE_INTERVAL_MS) {
    cachedFirebaseDirectMode = false;
    return false;
  }
  return true;
}

function isMemberSupportRoute(rawUrl: string): boolean {
  const cleanPath = String(rawUrl || '').split('?')[0].replace(/\/+$/, '');
  if (cleanPath !== '/api/support' && !cleanPath.startsWith('/api/support/')) return false;
  if (cleanPath === '/api/support/guest' || cleanPath.startsWith('/api/support/guest/')) return false;
  if (cleanPath === '/api/support/ai-vision' || cleanPath === '/api/support/ai-chat') return false;
  if (cleanPath === '/api/support/media' || cleanPath.startsWith('/api/support/media/')) return false;
  return true;
}

export function isMemberSupportUsingServer(): boolean {
  // Single source of truth: Cloud Firestore is authoritative for ALL member data & support chat
  // (never flip between Firestore and Express SQLite).
  return false;
}

export function isFirestoreAuthoritativePath(rawUrl: string): boolean {
  const cleanPath = String(rawUrl || '').split('?')[0].replace(/\/+$/, '');
  if (!cleanPath.startsWith('/api/')) return false;
  if (cleanPath === '/api/auth/register') return true;
  if (cleanPath.startsWith('/api/auth/referral-preview/')) return true;
  if (cleanPath === '/api/weekly-salary/claim') return true;
  if (cleanPath === '/api/support/ai-vision' || cleanPath === '/api/support/ai-chat') return false;
  if (cleanPath === '/api/support/guest' || cleanPath.startsWith('/api/support/guest/')) return true;
  if (isMemberSupportRoute(cleanPath)) {
    // Always Cloud Firestore for member support chat — never SQLite.
    return true;
  }
  // Single source of truth: ALL member account, wallet, orders, topups, withdrawals,
  // target bonus, payment accounts & notifications ALWAYS read/write Cloud Firestore,
  // regardless of whether memoryAuthToken exists or auth.currentUser is still hydrating.
  if (
    cleanPath === '/api/me' ||
    cleanPath === '/api/auth/change-password' ||
    cleanPath === '/api/auth/otp/ai-issue' ||
    cleanPath === '/api/topups' ||
    cleanPath.startsWith('/api/topups/') ||
    cleanPath === '/api/withdrawals' ||
    cleanPath.startsWith('/api/withdrawals/') ||
    cleanPath === '/api/payment-accounts' ||
    cleanPath.startsWith('/api/payment-accounts/') ||
    cleanPath === '/api/orders' ||
    cleanPath.startsWith('/api/orders/') ||
    cleanPath === '/api/target/status' ||
    cleanPath === '/api/target/claim' ||
    cleanPath === '/api/notifications/read-all' ||
    cleanPath.startsWith('/api/notifications/')
  ) {
    return true;
  }
  if (
    (cleanPath === '/api/support-desk' || cleanPath.startsWith('/api/support-desk/')) &&
    Boolean(auth.currentUser && isFirebaseAdminSessionEmail(auth.currentUser.email))
  ) {
    return true;
  }
  if (
    (cleanPath === '/api/admin/overview' ||
      cleanPath === '/api/admin/error-logs/clear' ||
      cleanPath === '/api/admin/products' ||
      cleanPath.startsWith('/api/admin/products/') ||
      cleanPath === '/api/admin/product-counts/backfill' ||
      cleanPath === '/api/admin/target/backfill' ||
      cleanPath === '/api/admin/target/sync-eligibility' ||
      cleanPath === '/api/admin/settings' ||
      cleanPath === '/api/admin/config-versions' ||
      cleanPath.startsWith('/api/admin/config-versions/') ||
      cleanPath === '/api/admin/payment-channels' ||
      cleanPath.startsWith('/api/admin/topups/') ||
      cleanPath.startsWith('/api/admin/withdrawals/') ||
      cleanPath.startsWith('/api/admin/otps/') ||
      cleanPath === '/api/admin/members/page' ||
      cleanPath === '/api/admin/members/search' ||
      cleanPath === '/api/admin/members/wipe-all' ||
      /^\/api\/admin\/members\/[^/]+$/.test(cleanPath) ||
      (cleanPath.startsWith('/api/admin/members/') &&
        (cleanPath.endsWith('/credit') ||
          cleanPath.endsWith('/debit') ||
          cleanPath.endsWith('/status') ||
          cleanPath.endsWith('/unlock-login') ||
          cleanPath.endsWith('/reset-otp') ||
          cleanPath.endsWith('/details') ||
          cleanPath.endsWith('/delete')))) &&
    Boolean(auth.currentUser && isFirebaseAdminSessionEmail(auth.currentUser.email))
  ) {
    return true;
  }
  return false;
}

export function isFirebaseDirectMode(): boolean {
  return shouldUseFirebaseDirectNow();
}

export function setFirebaseDirectMode(enabled: boolean) {
  cachedFirebaseDirectMode = enabled;
  if (enabled) {
    lastDirectFallbackAt = Date.now();
  } else {
    permanentStaticDirectMode = false;
  }
}

export async function apiStreamFetch(
  path: string,
  options: RequestInit = {},
  tokenOverride?: string | null
): Promise<Response> {
  const builtHeaders = buildApiHeaders(options, tokenOverride);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const offlineErr = new Error(
      'ইন্টারনেট সংযোগ বিচ্ছিন্ন রয়েছে। অনুগ্রহ করে সংযোগ চালু করে আবার চেষ্টা করুন।'
    ) as Error & { status?: number; isNetworkError?: boolean };
    offlineErr.isNetworkError = true;
    throw offlineErr;
  }

  const lockedToServerSupport = isMemberSupportRoute(path) && isMemberSupportUsingServer();
  if (!lockedToServerSupport && (shouldUseFirebaseDirectNow() || isFirestoreAuthoritativePath(path))) {
    return handleClientStreamingResponse(path, { ...options, headers: builtHeaders }, tokenOverride);
  }

  try {
    return await fetchWithBaseResolution(
      path,
      {
        ...options,
        headers: builtHeaders,
      },
      true,
      2
    );
  } catch (err: any) {
    if (
      !lockedToServerSupport &&
      (err?.isBackendUnavailable || err?.status === 503 || err?.isNetworkError)
    ) {
      cachedFirebaseDirectMode = true;
      lastDirectFallbackAt = Date.now();
      return handleClientStreamingResponse(path, { ...options, headers: builtHeaders }, tokenOverride);
    }
    throw err;
  }
}

async function handleClientStreamingResponse(
  path: string,
  options: RequestInit,
  _tokenOverride?: string | null
): Promise<Response> {
  const fallbackEndpoint = path.replace('/stream', '');
  const enc = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      let lastDelta = '';
      const emit = (event: string, data: Record<string, any>) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          closed = true;
        }
      };
      try {
        const result = await handleFirebaseApiRequest(fallbackEndpoint, options, (partialText) => {
          if (partialText && partialText !== lastDelta) {
            lastDelta = partialText;
            emit('delta', { text: partialText });
          }
        });
        if (result && typeof result.guestSessionId === 'string') {
          setGuestSupportId(result.guestSessionId);
        }
        if (result && typeof result.guestSupportToken === 'string') {
          setGuestSupportToken(result.guestSupportToken);
        }

        const fullText = result.replyMessage?.content || result.aiResult?.replyBn || '';
        if (fullText && fullText !== lastDelta) {
          lastDelta = fullText;
          emit('delta', { text: fullText });
        }

        const messages =
          Array.isArray(result.messages) && result.messages.length > 0
            ? result.messages
            : undefined;
        emit('done', {
          ticket: result.ticket || { id: 1, status: 'ai_active' },
          ...(result.persisted === false ? { persisted: false } : {}),
          ...(messages ? { messages } : {}),
          userMessage: result.userMessage,
          replyMessage: result.replyMessage,
          ...(result.aiSilent ? { aiSilent: true } : {}),
          ...(Array.isArray(result.replyMessages) ? { replyMessages: result.replyMessages } : {}),
          guestSessionId: result.guestSessionId,
        });
      } catch (err: any) {
        emit('error', {
          error: err?.message || SERVER_BUSY_BN,
          ...(err?.status ? { status: err.status } : {}),
        });
      } finally {
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // ignore already closed
          }
        }
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

export async function apiFetch<T = any>(
  url: string,
  options: RequestInit = {},
  tokenOverride?: string | null
): Promise<T> {
  const headers = buildApiHeaders(options, tokenOverride);
  const directOptions = { ...options, headers };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const offlineErr = new Error(
      'ইন্টারনেট সংযোগ বিচ্ছিন্ন রয়েছে। অনুগ্রহ করে সংযোগ চালু করে আবার চেষ্টা করুন।'
    ) as Error & { status?: number; isNetworkError?: boolean };
    offlineErr.isNetworkError = true;
    throw offlineErr;
  }

  const runDirect = async () => {
    const directRes = await handleFirebaseApiRequest(url, directOptions);
    if (directRes && typeof directRes.guestSessionId === 'string') {
      setGuestSupportId(directRes.guestSessionId);
    }
    if (directRes && typeof directRes.guestSupportToken === 'string') {
      setGuestSupportToken(directRes.guestSupportToken);
    }
    return directRes as T;
  };

  const lockedToServerSupport = isMemberSupportRoute(url) && isMemberSupportUsingServer();
  if (!lockedToServerSupport && (shouldUseFirebaseDirectNow() || isFirestoreAuthoritativePath(url))) {
    return runDirect();
  }

  let res: Response;
  const httpMethod = String(options.method || 'GET').toUpperCase();
  const isReadOnlyMethod = httpMethod === 'GET' || httpMethod === 'HEAD';
  try {
    res = await fetchWithBaseResolution(
      url,
      directOptions,
      false,
      isReadOnlyMethod ? 2 : 0
    );
    cachedFirebaseDirectMode = false;
  } catch (err: any) {
    if (
      !lockedToServerSupport &&
      (err?.isBackendUnavailable || err?.status === 503 || err?.isNetworkError)
    ) {
      cachedFirebaseDirectMode = true;
      lastDirectFallbackAt = Date.now();
      return runDirect();
    }
    throw err;
  }

  const rawText = await res.text().catch(() => '');
  let data: any = {};
  let jsonParseFailed = false;
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      jsonParseFailed = true;
      const trimmed = rawText.trim().toLowerCase();
      if (!lockedToServerSupport && (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html'))) {
        permanentStaticDirectMode = true;
        cachedFirebaseDirectMode = true;
        lastDirectFallbackAt = Date.now();
        return runDirect();
      }
      data = {};
    }
  }

  if (data && typeof data.guestSessionId === 'string') {
    setGuestSupportId(data.guestSessionId);
  }
  if (data && typeof data.guestSupportToken === 'string') {
    setGuestSupportToken(data.guestSupportToken);
  }
  if (!res.ok || jsonParseFailed) {
    const fallbackMessage =
      isRetryableStatus(res.status) || jsonParseFailed
        ? SERVER_BUSY_BN
        : data.error || SERVER_BUSY_BN;
    const err = new Error(
      typeof data.error === 'string' && data.error.trim() ? data.error : fallbackMessage
    ) as Error & { status?: number; isBusy?: boolean };
    err.status = res.status || 503;
    err.isBusy = isRetryableStatus(res.status) || jsonParseFailed;
    throw err;
  }
  return data as T;
}

export async function callServerSupportVision(payload: {
  imageDataUrl: string;
  userMessage: string;
  isGuest?: boolean;
  firebaseIdToken?: string | null;
  memberPhone?: string | null;
  memberName?: string;
  memberCode?: string;
  walletBalance?: number;
  pendingAmount?: number;
  receivedAmount?: number;
  activeOrdersCount?: number;
  claimableOrdersCount?: number;
  ownRechargesCount?: number;
  ownRechargesTotal?: number;
  persistTicketId?: string;
  persistMsgId?: string;
  conversationHistory?: Array<{ sender_type: string; sender_name: string; content: string }>;
}): Promise<{
  ok: boolean;
  replyBn: string;
  topicKey: string;
  canAnswer: boolean;
  needsAgent: boolean;
  suggestedAction?: string | null;
  navTarget?: string | null;
  persistedMsgId?: string | null;
}> {
  const headers = buildApiHeaders(
    { method: 'POST' },
    payload.isGuest ? null : undefined
  );
  const res = await fetchWithBaseResolution(
    '/api/support/ai-vision',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    false,
    1
  );
  const rawText = await res.text().catch(() => '');
  let data: any = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = {};
    }
  }
  if (!res.ok || !data?.replyBn) {
    const errMsg =
      typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : 'ছবিটি এই মুহূর্তে স্বয়ংক্রিয়ভাবে পড়া যায়নি। অনুগ্রহ করে ছবির বদলে চ্যাটে টাকার পরিমাণ, লেনদেনের TrxID এবং সমস্যাটি লিখে দিন (কখনোই PIN বা OTP লিখবেন না)।';
    const err = new Error(errMsg) as Error & { status?: number };
    err.status = res.status || 502;
    throw err;
  }
  return data;
}

export async function callServerSupportAiChat(payload: {
  userMessage: string;
  isGuest: boolean;
  firebaseIdToken?: string | null;
  memberPhone?: string | null;
  memberName?: string;
  memberCode?: string;
  walletBalance?: number;
  pendingAmount?: number;
  receivedAmount?: number;
  activeOrdersCount?: number;
  claimableOrdersCount?: number;
  ownRechargesCount?: number;
  ownRechargesTotal?: number;
  productsSummary?: string;
  activeProductsCount?: number;
  minProductPrice?: number;
  maxProductPrice?: number;
  referralBonusAmount?: string;
  productBonusAmount?: string;
  loginBonusAmount?: string;
  withdrawFeePercent?: string;
  withdrawTimeLabel?: string;
  minWithdrawAmount?: string;
  maxWithdrawAmount?: string;
  minTopupAmount?: string;
  targetDays?: string;
  targetRechargeAmount?: string;
  targetBonusAmount?: string;
  appAnnouncement?: string;
  appDownloadLink?: string;
  telegramEnabled?: boolean;
  telegramGroupLink?: string;
  liveAdminInfo?: LiveAdminPublicInfo;
  persistTicketId?: string;
  persistMsgId?: string;
  createdAtIso?: string;
  conversationHistory?: Array<{ sender_type: string; sender_name: string; content: string }>;
}): Promise<{
  ok: boolean;
  replyBn: string;
  topicKey: string;
  canAnswer: boolean;
  needsAgent: boolean;
  suggestedAction?: string | null;
  navTarget?: string | null;
  persistedMsgId?: string | null;
}> {
  const headers = buildApiHeaders(
    { method: 'POST' },
    payload.isGuest ? null : undefined
  );
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 1950);
  let res: Response;
  try {
    res = await fetchWithBaseResolution(
      '/api/support/ai-chat',
      {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      },
      false,
      0
    );
  } finally {
    clearTimeout(timeoutId);
  }
  const rawText = await res.text().catch(() => '');
  let data: any = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = {};
    }
  }
  if (!res.ok || !data?.replyBn) {
    const errMsg =
      typeof data?.error === 'string' && data.error.trim()
        ? data.error.trim()
        : SERVER_BUSY_BN;
    const err = new Error(errMsg) as Error & { status?: number };
    err.status = res.status || 502;
    throw err;
  }
  return data;
}

export async function callServerSupportAiChatStream(
  payload: Parameters<typeof callServerSupportAiChat>[0],
  onDelta: (partialText: string) => void
): Promise<{
  ok: boolean;
  replyBn: string;
  topicKey: string;
  canAnswer: boolean;
  needsAgent: boolean;
  suggestedAction?: string | null;
  navTarget?: string | null;
  persistedMsgId?: string | null;
}> {
  const headers = {
    ...buildApiHeaders({ method: 'POST' }, payload.isGuest ? null : undefined),
    Accept: 'text/event-stream',
  };
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 4500);
  let res: Response;
  try {
    res = await fetchWithBaseResolution(
      '/api/support/ai-chat?stream=1',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...payload, stream: true }),
        signal: controller.signal,
      },
      true,
      0
    );
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      const err = new Error(errJson?.error || SERVER_BUSY_BN) as Error & { status?: number };
      err.status = res.status;
      throw err;
    }
    if (!ct.includes('text/event-stream') || !res.body) {
      const json = await res.json().catch(() => null);
      if (!json?.replyBn) throw new Error(SERVER_BUSY_BN);
      onDelta(String(json.replyBn));
      return json;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalData: any = null;
    let lastText = '';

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
          if (eventName === 'delta' && typeof parsed.text === 'string' && parsed.text) {
            lastText = parsed.text;
            onDelta(parsed.text);
          } else if (eventName === 'done') {
            finalData = parsed;
          } else if (eventName === 'error') {
            throw new Error(parsed.error || SERVER_BUSY_BN);
          }
        } catch (err) {
          if (eventName === 'error') throw err;
        }
      }
    }

    if (finalData?.replyBn) {
      return finalData;
    }
    if (lastText) {
      return {
        ok: true,
        replyBn: lastText,
        topicKey: 'ai_contextual',
        canAnswer: true,
        needsAgent: false,
        suggestedAction: null,
        navTarget: null,
      };
    }
    throw new Error(SERVER_BUSY_BN);
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function callServerPersistSystemMessage(payload: {
  ticketId: string;
  msgId?: string;
  kind: 'welcome' | 'handoff_done' | 'agent_busy' | 'resolved_system' | 'promo' | 'migrate_from_guest';
  isGuest?: boolean;
  guestSessionId?: string | null;
  guestToken?: string | null;
  firebaseIdToken?: string | null;
}): Promise<{ ok: boolean; msgId?: string; content?: string; sender_type?: string }> {
  const headers = buildApiHeaders(
    { method: 'POST' },
    payload.isGuest ? null : undefined
  );
  const res = await fetchWithBaseResolution(
    '/api/support/persist-system-message',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    false,
    0
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data?.error || SERVER_BUSY_BN), { status: res.status || 502 });
  }
  return data;
}

export async function callServerPersistAiReply(payload: {
  ticketId: string;
  msgId: string;
  content: string;
  topicKey?: string;
  actionType?: string | null;
  navTarget?: string | null;
  unanswered?: number;
  createdAtIso?: string;
  isGuest?: boolean;
  guestSessionId?: string | null;
  guestToken?: string | null;
  firebaseIdToken?: string | null;
}): Promise<{ ok: boolean; msgId?: string }> {
  const headers = buildApiHeaders(
    { method: 'POST' },
    payload.isGuest ? null : undefined
  );
  const res = await fetchWithBaseResolution(
    '/api/support/persist-ai-reply',
    {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    },
    false,
    0
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(data?.error || SERVER_BUSY_BN), { status: res.status || 502 });
  }
  return data;
}

export async function fetchServerSessionMe<T = any>(
  token?: string | null,
  opts?: { withFirebaseToken?: boolean }
): Promise<T> {
  const headers = buildApiHeaders({}, token || null);
  const path = opts?.withFirebaseToken ? '/api/me?withFirebaseToken=1' : '/api/me';
  const res = await fetchWithBaseResolution(path, { method: 'GET', headers }, false, 1);
  const rawText = await res.text().catch(() => '');
  let data: any = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      data = {};
    }
  }
  if (!res.ok || !data?.user) {
    const err = new Error(
      typeof data?.error === 'string' && data.error.trim() ? data.error.trim() : SERVER_BUSY_BN
    ) as Error & { status?: number };
    err.status = res.status || 503;
    throw err;
  }
  return data as T;
}

export function formatBdt(amount: number | string | undefined | null): string {
  const num = Number(amount || 0);
  return `৳${num.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export function formatDateTimeBn(iso: string | undefined | null, isBn = true): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString(isBn ? 'bn-BD' : 'en-US', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function formatCountdown(targetIso: string, nowMs: number): string {
  const targetMs = new Date(targetIso).getTime();
  const diff = targetMs - nowMs;
  if (!Number.isFinite(diff) || diff <= 0) return '00:00:00';
  const totalSec = Math.floor(diff / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatOverdueElapsed(overdueMs: number): string {
  const safeMs = Number.isFinite(overdueMs) && overdueMs > 0 ? overdueMs : 0;
  const totalSec = Math.floor(safeMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `+${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatHoursMinutesParts(diffMs: number): { hours: number; minutes: number } {
  const safeMs = Number.isFinite(diffMs) && diffMs > 0 ? diffMs : 0;
  const totalMinutes = Math.floor(safeMs / 60_000);
  return {
    hours: Math.floor(totalMinutes / 60),
    minutes: totalMinutes % 60,
  };
}
