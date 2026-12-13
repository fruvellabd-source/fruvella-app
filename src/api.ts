// Persistent Bearer token store paired with persistent HttpOnly cookies so reloads/restarts never log out members
const CUSTOMER_TOKEN_KEY = 'fruvella_customer_token';
const ADMIN_TOKEN_KEY = 'fruvella_admin_token';
const AGENT_TOKEN_KEY = 'fruvella_agent_token';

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

export async function apiFetch<T = any>(
  url: string,
  options: RequestInit = {},
  tokenOverride?: string | null
): Promise<T> {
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

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    const offlineErr = new Error(
      'ইন্টারনেট সংযোগ বিচ্ছিন্ন রয়েছে। অনুগ্রহ করে সংযোগ চালু করে আবার চেষ্টা করুন।'
    ) as Error & { status?: number; isNetworkError?: boolean };
    offlineErr.isNetworkError = true;
    throw offlineErr;
  }

  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      credentials: 'include',
      headers,
    });
  } catch {
    const netErr = new Error(
      'সার্ভারের সাথে সংযোগ স্থাপন করা যায়নি। আপনার ইন্টারনেট সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।'
    ) as Error & { status?: number; isNetworkError?: boolean };
    netErr.isNetworkError = true;
    throw netErr;
  }

  const data = await res.json().catch(() => ({}));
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
