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

export async function sha256Hex(text: string): Promise<string> {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// Client-side Captcha Generator (challenge + HMAC token)
const CAPTCHA_SECRET = 'FRUVELLA_CLIENT_CAPTCHA_SECRET_2026';

export async function generateClientCaptcha(): Promise<{ code: string; token: string }> {
  const codeNum = Math.floor(1000 + Math.random() * 9000);
  const code = String(codeNum);
  const ts = Date.now();
  const rawPayload = `${code}:${ts}`;
  const sig = await sha256Hex(`${rawPayload}:${CAPTCHA_SECRET}`);
  const token = btoa(`${rawPayload}:${sig}`);
  return { code, token };
}

export async function verifyClientCaptcha(
  answer: string,
  token: string
): Promise<{ valid: boolean; error?: string }> {
  try {
    const decoded = atob(token);
    const [storedCode, tsStr, sig] = decoded.split(':');
    if (!storedCode || !tsStr || !sig) {
      return { valid: false, error: 'ক্যাপচা টোকেন অবৈধ।' };
    }
    const ageMs = Date.now() - Number(tsStr);
    if (ageMs > 5 * 60 * 1000) {
      return { valid: false, error: 'ক্যাপচার মেয়াদ শেষ হয়েছে। অনুগ্রহ করে রিফ্রেশ করুন।' };
    }
    const expectedSig = await sha256Hex(`${storedCode}:${tsStr}:${CAPTCHA_SECRET}`);
    if (expectedSig !== sig) {
      return { valid: false, error: 'ক্যাপচা স্বাক্ষর অবৈধ।' };
    }
    if (String(answer || '').trim() !== storedCode) {
      return { valid: false, error: 'ক্যাপচা কোড সঠিক নয়।' };
    }
    return { valid: true };
  } catch {
    return { valid: false, error: 'ক্যাপচা যাচাই ব্যর্থ হয়েছে।' };
  }
}
