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

// Client-side Captcha Generator (challenge + single-use SHA-256 signed token)
const CAPTCHA_SECRET = 'FRUVELLA_CLIENT_CAPTCHA_SECRET_2026';
const usedClientCaptchas = new Map<string, number>();

function pruneUsedClientCaptchas() {
  const now = Date.now();
  for (const [k, exp] of usedClientCaptchas.entries()) {
    if (exp < now) usedClientCaptchas.delete(k);
  }
}

export function generateClientCaptchaSync(): { code: string; token: string } {
  let randNum = 0;
  let nonce = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const arr = new Uint32Array(2);
      crypto.getRandomValues(arr);
      randNum = 1000 + (arr[0] % 9000);
      nonce = arr[1].toString(36);
    }
  } catch {
    // fallback below
  }
  if (!randNum || !nonce) {
    randNum = Math.floor(1000 + Math.random() * 9000);
    nonce = Math.random().toString(36).slice(2, 8);
  }
  const code = String(randNum);
  const ts = Date.now();
  const rawPayload = `${code}:${ts}:${nonce}`;
  const sig = sha256HexSync(`${rawPayload}:${CAPTCHA_SECRET}`);
  const token = `cli_${btoa(`${rawPayload}:${sig}`)}`;
  return { code, token };
}

export async function generateClientCaptcha(): Promise<{ code: string; token: string }> {
  return generateClientCaptchaSync();
}

export async function verifyClientCaptcha(
  answer: string,
  token: string
): Promise<{ valid: boolean; error?: string }> {
  try {
    pruneUsedClientCaptchas();
    const rawToken = String(token || '').trim();
    if (!rawToken) {
      return { valid: false, error: 'ক্যাপচা টোকেন অবৈধ।' };
    }
    if (usedClientCaptchas.has(rawToken)) {
      return { valid: false, error: 'এই ক্যাপচা কোড ইতিমধ্যে ব্যবহার হয়েছে। অনুগ্রহ করে নতুন কোড নিন।' };
    }
    const cleanB64 = rawToken.startsWith('cli_') ? rawToken.slice(4) : rawToken;
    const decoded = atob(cleanB64);
    const parts = decoded.split(':');
    if (parts.length !== 3 && parts.length !== 4) {
      return { valid: false, error: 'ক্যাপচা টোকেন অবৈধ।' };
    }
    const storedCode = parts[0];
    const tsStr = parts[1];
    const nonce = parts.length === 4 ? parts[2] : '';
    const sig = parts[parts.length - 1];
    if (!storedCode || !tsStr || !sig) {
      return { valid: false, error: 'ক্যাপচা টোকেন অবৈধ।' };
    }
    const tsNum = Number(tsStr);
    const ageMs = Date.now() - tsNum;
    if (!Number.isFinite(ageMs) || ageMs < -30000 || ageMs > 5 * 60 * 1000) {
      return { valid: false, error: 'ক্যাপচার মেয়াদ শেষ হয়েছে। অনুগ্রহ করে রিফ্রেশ করুন।' };
    }
    const payloadToSign = parts.length === 4 ? `${storedCode}:${tsStr}:${nonce}` : `${storedCode}:${tsStr}`;
    const expectedSig = sha256HexSync(`${payloadToSign}:${CAPTCHA_SECRET}`);
    if (expectedSig !== sig) {
      return { valid: false, error: 'ক্যাপচা স্বাক্ষর অবৈধ।' };
    }
    usedClientCaptchas.set(rawToken, tsNum + 5 * 60 * 1000);
    if (String(answer || '').trim() !== storedCode) {
      return { valid: false, error: 'ক্যাপচা কোড সঠিক নয়।' };
    }
    return { valid: true };
  } catch {
    return { valid: false, error: 'ক্যাপচা যাচাই ব্যর্থ হয়েছে।' };
  }
}
