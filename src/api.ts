// Persistent Bearer token store paired with persistent HttpOnly cookies so reloads/restarts never log out members
const CUSTOMER_TOKEN_KEY = 'fruvella_customer_token';
const ADMIN_TOKEN_KEY = 'fruvella_admin_token';
const AGENT_TOKEN_KEY = 'fruvella_agent_token';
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

function getConfiguredRemoteApiBase(): string | null {
  try {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const paramBase = sanitizeBaseUrl(params.get('api') || params.get('apiBase'));
      if (paramBase) {
        writeStored(API_BASE_STORAGE_KEY, paramBase);
        return paramBase;
      }
      const winBase = sanitizeBaseUrl((window as any).__FRUVELLA_API_BASE__);
      if (winBase) return winBase;
      const storedBase = sanitizeBaseUrl(readStored(API_BASE_STORAGE_KEY));
      if (storedBase) return storedBase;
    }
  } catch {
    // ignore URL parse error
  }
  const envBase = sanitizeBaseUrl(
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

function isHtmlOrNonJsonContentType(contentType: string | null): boolean {
  const ct = String(contentType || '').toLowerCase();
  if (!ct) return false;
  return ct.includes('text/html') || ct.includes('text/plain');
}

let memoryAuthToken: string | null = readStored(CUSTOMER_TOKEN_KEY);
let memoryAdminToken: string | null = readStored(ADMIN_TOKEN_KEY);
let memoryAgentToken: string | null = readStored(AGENT_TOKEN_KEY);

const GUEST_SUPPORT_KEY = 'fruvella_guest_support_id';

export function getGuestSupportId(): string | null {
  return readStored(GUEST_SUPPORT_KEY);
}

export function setGuestSupportId(id: string | null) {
  writeStored(GUEST_SUPPORT_KEY, id);
}

export function setCustomerToken(token: string | null) {
  memoryAuthToken = token;
  writeStored(CUSTOMER_TOKEN_KEY, token);
}

export function getCustomerToken(): string | null {
  return memoryAuthToken;
}

export function setAdminToken(token: string | null) {
  memoryAdminToken = token;
  writeStored(ADMIN_TOKEN_KEY, token);
}

export function getAdminToken(): string | null {
  return memoryAdminToken;
}

export function setAgentToken(token: string | null) {
  memoryAgentToken = token;
  writeStored(AGENT_TOKEN_KEY, token);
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
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Requested-With': 'FRUVELLA',
    ...(guestId ? { 'X-Guest-Support-Id': guestId } : {}),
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
  expectEventStream = false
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

  let lastError: any = null;
  for (const base of Array.from(new Set(tryBases))) {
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
        lastError = Object.assign(
          new Error(
            'সার্ভার API সংযোগ সক্রিয় নয় (ডোমেইনে ব্যাকএন্ড পাওয়া যায়নি)। অনুগ্রহ করে কিছুক্ষণ পর পুনরায় চেষ্টা করুন।'
          ),
          { status: 503, isBackendUnavailable: true }
        );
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

  if (lastError && (lastError.isBackendUnavailable || lastError.status === 503)) {
    throw lastError;
  }
  const netErr = new Error(
    'সার্ভারের সাথে সংযোগ স্থাপন করা যায়নি। আপনার ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।'
  ) as Error & { status?: number; isNetworkError?: boolean; isBackendUnavailable?: boolean };
  netErr.isNetworkError = true;
  netErr.isBackendUnavailable = true;
  throw netErr;
}

let cachedFirebaseDirectMode = false;

export function isFirebaseDirectMode(): boolean {
  return cachedFirebaseDirectMode;
}

export function setFirebaseDirectMode(enabled: boolean) {
  cachedFirebaseDirectMode = enabled;
}

export async function apiStreamFetch(
  path: string,
  options: RequestInit = {},
  tokenOverride?: string | null
): Promise<Response> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const offlineErr = new Error(
      'ইন্টারনেট সংযোগ বিচ্ছিন্ন রয়েছে। অনুগ্রহ করে সংযোগ চালু করে আবার চেষ্টা করুন।'
    ) as Error & { status?: number; isNetworkError?: boolean };
    offlineErr.isNetworkError = true;
    throw offlineErr;
  }

  if (cachedFirebaseDirectMode) {
    return handleClientStreamingResponse(path, options, tokenOverride);
  }

  const headers = buildApiHeaders(options, tokenOverride);
  try {
    return await fetchWithBaseResolution(
      path,
      {
        ...options,
        headers,
      },
      true
    );
  } catch (err: any) {
    if (err?.isBackendUnavailable || err?.status === 503 || err?.isNetworkError) {
      cachedFirebaseDirectMode = true;
      return handleClientStreamingResponse(path, options, tokenOverride);
    }
    throw err;
  }
}

async function handleClientStreamingResponse(
  path: string,
  options: RequestInit,
  _tokenOverride?: string | null
): Promise<Response> {
  const { handleFirebaseApiRequest } = await import('./lib/firebaseBackend.ts');
  const fallbackEndpoint = path.replace('/stream', '');
  const result = await handleFirebaseApiRequest(fallbackEndpoint, options);

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      try {
        const fullText = result.replyMessage?.content || result.aiResult?.replyBn || '';
        const words = fullText.split(' ');
        let accumulated = '';
        for (let i = 0; i < words.length; i++) {
          accumulated += (i > 0 ? ' ' : '') + words[i];
          const payload = JSON.stringify({ text: accumulated });
          controller.enqueue(enc.encode(`event: delta\ndata: ${payload}\n\n`));
          await new Promise((r) => setTimeout(r, 20));
        }

        const messages = [
          ...(result.userMessage ? [result.userMessage] : []),
          ...(result.replyMessage ? [result.replyMessage] : []),
        ];
        const donePayload = JSON.stringify({
          ticket: result.ticket || { id: 1, status: 'ai_active' },
          messages,
          guestSessionId: result.guestSessionId,
        });
        controller.enqueue(enc.encode(`event: done\ndata: ${donePayload}\n\n`));
      } catch (err: any) {
        controller.enqueue(enc.encode(`event: error\ndata: ${JSON.stringify({ error: err?.message || 'ত্রুটি' })}\n\n`));
      } finally {
        controller.close();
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
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const offlineErr = new Error(
      'ইন্টারনেট সংযোগ বিচ্ছিন্ন রয়েছে। অনুগ্রহ করে সংযোগ চালু করে আবার চেষ্টা করুন।'
    ) as Error & { status?: number; isNetworkError?: boolean };
    offlineErr.isNetworkError = true;
    throw offlineErr;
  }

  if (cachedFirebaseDirectMode) {
    const { handleFirebaseApiRequest } = await import('./lib/firebaseBackend.ts');
    return handleFirebaseApiRequest(url, options) as Promise<T>;
  }

  const headers = buildApiHeaders(options, tokenOverride);
  let res: Response;
  try {
    res = await fetchWithBaseResolution(
      url,
      {
        ...options,
        headers,
      },
      false
    );
  } catch (err: any) {
    if (err?.isBackendUnavailable || err?.status === 503 || err?.isNetworkError) {
      cachedFirebaseDirectMode = true;
      const { handleFirebaseApiRequest } = await import('./lib/firebaseBackend.ts');
      return handleFirebaseApiRequest(url, options) as Promise<T>;
    }
    throw err;
  }

  const rawText = await res.text().catch(() => '');
  let data: any = {};
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      const trimmed = rawText.trim().toLowerCase();
      if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html')) {
        cachedFirebaseDirectMode = true;
        const { handleFirebaseApiRequest } = await import('./lib/firebaseBackend.ts');
        return handleFirebaseApiRequest(url, options) as Promise<T>;
      }
      data = {};
    }
  }

  if (data && typeof data.guestSessionId === 'string') {
    setGuestSupportId(data.guestSessionId);
  }
  if (!res.ok) {
    const err = new Error(
      data.error || 'সার্ভারের সাথে সংযোগে সমস্যা হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।'
    ) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export function formatBdt(amount: number | string | undefined | null): string {
  const num = Number(amount || 0);
  return `৳${num.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export function formatDateTimeBn(iso: string | undefined | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('bn-BD', {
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
  const diff = new Date(targetIso).getTime() - nowMs;
  if (diff <= 0) return '00:00:00';
  const totalSec = Math.floor(diff / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
