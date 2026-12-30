import * as scryptPkg from 'scrypt-js';

const scryptInternal = ((scryptPkg as any).default?.scrypt || (scryptPkg as any).scrypt) as (
  password: Uint8Array,
  salt: Uint8Array,
  N: number,
  r: number,
  p: number,
  dkLen: number
) => Promise<Uint8Array>;

// Matches Node.js crypto.scryptSync(password, saltString, 64) byte-for-byte
export async function scrypt(
  password: string,
  saltStr: string,
  keyLen = 64,
  n = 16384,
  r = 8,
  p = 1
): Promise<string> {
  const enc = new TextEncoder();
  const passBytes = enc.encode(password);
  const saltBytes = enc.encode(saltStr);

  const derived = await scryptInternal(passBytes, saltBytes, n, r, p, keyLen);
  return Array.from(derived)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyScryptPassword(
  password: string,
  storedHash: string
): Promise<boolean> {
  try {
    const parts = storedHash.split(':');
    if (parts.length !== 2) return false;
    const [salt, originalHex] = parts;
    const computed = await scrypt(password, salt, 64);
    return computed.toLowerCase() === originalHex.toLowerCase();
  } catch {
    return false;
  }
}

// Pure-JS FIPS 180-4 SHA-256 (synchronous, works in 0ms without async microtask or HTTPS requirement)
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256HexSync(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const withOne = bytes.length + 1;
  const padLen = withOne % 64 <= 56 ? 56 - (withOne % 64) : 120 - (withOne % 64);
  const padded = new Uint8Array(withOne + padLen + 8);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
  dv.setUint32(padded.length - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

export async function sha256Hex(text: string): Promise<string> {
  return sha256HexSync(text);
}

// Per-phone login & registration rate-limit / lockout (persisted in localStorage so page refresh
// cannot bypass lockout even on static Firebase Hosting without Express).
export const AUTH_LOCK_MAX_ATTEMPTS = 5;
export const AUTH_LOCK_DURATION_MS = 10 * 60 * 1000;
const AUTH_RATE_STORAGE_KEY = 'fruvella_auth_rate_v1';

type AuthRateScope = 'login' | 'register';
type AuthRateEntry = { count: number; blockedUntil: number; updatedAt: number };

const memoryAuthRateStore = new Map<string, AuthRateEntry>();

function toBnDigitsLocal(num: number): string {
  const bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return String(Math.max(0, Math.floor(num))).replace(/\d/g, (d) => bn[Number(d)]);
}

export function formatAuthCooldownBn(remainingMs: number): string {
  const totalSec = Math.max(1, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins > 0 && secs > 0) {
    return `${toBnDigitsLocal(mins)} মিনিট ${toBnDigitsLocal(secs)} সেকেন্ড`;
  }
  if (mins > 0) {
    return `${toBnDigitsLocal(mins)} মিনিট`;
  }
  return `${toBnDigitsLocal(secs)} সেকেন্ড`;
}

function getAuthRateKey(scope: AuthRateScope, phone: string): string {
  const digits = String(phone || '').replace(/\D/g, '');
  // Store only a SHA-256 hash of scope + normalized phone (never plaintext phone/password).
  return sha256HexSync(`${scope}:${digits}`);
}

function readAuthRateMap(): Record<string, AuthRateEntry> {
  const now = Date.now();
  const out: Record<string, AuthRateEntry> = {};
  for (const [k, v] of memoryAuthRateStore.entries()) {
    if (now - v.updatedAt < AUTH_LOCK_DURATION_MS || v.blockedUntil > now) {
      out[k] = v;
    } else {
      memoryAuthRateStore.delete(k);
    }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(AUTH_RATE_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, AuthRateEntry>;
        if (parsed && typeof parsed === 'object') {
          for (const [k, v] of Object.entries(parsed)) {
            if (!v || typeof v.count !== 'number' || typeof v.blockedUntil !== 'number') continue;
            const updatedAt = typeof v.updatedAt === 'number' ? v.updatedAt : now;
            if (now - updatedAt < AUTH_LOCK_DURATION_MS || v.blockedUntil > now) {
              const mem = out[k];
              if (!mem || v.blockedUntil > mem.blockedUntil || v.count > mem.count) {
                out[k] = { count: v.count, blockedUntil: v.blockedUntil, updatedAt };
              }
            }
          }
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  return out;
}

function writeAuthRateMap(map: Record<string, AuthRateEntry>): void {
  memoryAuthRateStore.clear();
  for (const [k, v] of Object.entries(map)) {
    memoryAuthRateStore.set(k, v);
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(AUTH_RATE_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // ignore storage errors
  }
}

export function getPhoneAuthCooldownMs(scope: AuthRateScope, phone: string): number {
  if (!phone) return 0;
  const key = getAuthRateKey(scope, phone);
  const map = readAuthRateMap();
  const entry = map[key];
  if (!entry) return 0;
  const remaining = entry.blockedUntil - Date.now();
  if (remaining > 0) return remaining;
  if (entry.blockedUntil > 0) {
    delete map[key];
    writeAuthRateMap(map);
  }
  return 0;
}

export function recordPhoneAuthFailure(
  scope: AuthRateScope,
  phone: string
): { count: number; remainingAttempts: number; blockedMs: number } {
  if (!phone) {
    return { count: 0, remainingAttempts: AUTH_LOCK_MAX_ATTEMPTS, blockedMs: 0 };
  }
  const now = Date.now();
  const key = getAuthRateKey(scope, phone);
  const map = readAuthRateMap();
  const prev = map[key];
  const baseCount =
    prev && prev.blockedUntil <= now && now - prev.updatedAt < AUTH_LOCK_DURATION_MS
      ? prev.count
      : 0;
  const nextCount = baseCount + 1;
  if (nextCount >= AUTH_LOCK_MAX_ATTEMPTS) {
    const blockedUntil = now + AUTH_LOCK_DURATION_MS;
    map[key] = { count: nextCount, blockedUntil, updatedAt: now };
    writeAuthRateMap(map);
    return { count: nextCount, remainingAttempts: 0, blockedMs: AUTH_LOCK_DURATION_MS };
  }
  map[key] = { count: nextCount, blockedUntil: 0, updatedAt: now };
  writeAuthRateMap(map);
  return {
    count: nextCount,
    remainingAttempts: AUTH_LOCK_MAX_ATTEMPTS - nextCount,
    blockedMs: 0,
  };
}

export function clearPhoneAuthFailures(scope: AuthRateScope, phone: string): void {
  if (!phone) return;
  const key = getAuthRateKey(scope, phone);
  const map = readAuthRateMap();
  if (key in map) {
    delete map[key];
    writeAuthRateMap(map);
  }
}

// Device-only visual captcha (100% client-generated: zero server dependency, zero expiry,
// Bangla digit support, and case-insensitive matching).
const CAPTCHA_DIGIT_CHARS = '23456789';
const CAPTCHA_LETTER_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

function randomIntBelow(max: number): number {
  if (max <= 1) return 0;
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const arr = new Uint32Array(1);
      crypto.getRandomValues(arr);
      return arr[0] % max;
    }
  } catch {
    // fallback below
  }
  return Math.floor(Math.random() * max);
}

export function generateDeviceCaptchaCode(previousCode?: string): string {
  for (let attempt = 0; attempt < 8; attempt++) {
    const chars = [
      CAPTCHA_DIGIT_CHARS[randomIntBelow(CAPTCHA_DIGIT_CHARS.length)],
      CAPTCHA_DIGIT_CHARS[randomIntBelow(CAPTCHA_DIGIT_CHARS.length)],
      CAPTCHA_LETTER_CHARS[randomIntBelow(CAPTCHA_LETTER_CHARS.length)],
      CAPTCHA_LETTER_CHARS[randomIntBelow(CAPTCHA_LETTER_CHARS.length)],
    ];
    for (let i = chars.length - 1; i > 0; i--) {
      const j = randomIntBelow(i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    const candidate = chars.join('');
    if (!previousCode || candidate !== previousCode) {
      return candidate;
    }
  }
  return '4K7M';
}

export function normalizeDeviceCaptchaInput(raw: string): string {
  const bnDigits = '০১২৩৪৫৬৭৮৯';
  const normalizedUnicode = String(raw || '').normalize('NFKC');
  return normalizedUnicode
    .replace(/[\s\u00A0\u1680\u2000-\u200F\u2028-\u202F\u205F-\u206F\u3000\uFEFF]+/g, '')
    .replace(/[০-৯]/g, (ch) => String(bnDigits.indexOf(ch)))
    .toUpperCase();
}

export function verifyDeviceCaptcha(
  input: string,
  displayedCode: string
): { valid: boolean; isEmpty?: boolean; error?: string } {
  const normalizedInput = normalizeDeviceCaptchaInput(input);
  const normalizedExpected = normalizeDeviceCaptchaInput(displayedCode);
  if (!normalizedInput) {
    return { valid: false, isEmpty: true, error: 'ছবির ক্যাপচা কোডটি লিখুন।' };
  }
  if (!normalizedExpected || normalizedInput !== normalizedExpected) {
    return {
      valid: false,
      isEmpty: false,
      error: 'ক্যাপচা কোড সঠিক নয়। অনুগ্রহ করে নতুন কোডটি দেখে সঠিকভাবে লিখুন।',
    };
  }
  return { valid: true };
}


