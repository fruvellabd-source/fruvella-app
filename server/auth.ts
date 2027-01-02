import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request, Response, NextFunction } from 'express';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore, FieldValue } from 'firebase-admin/firestore';
import { db, getSetting } from './db.ts';

let firebaseProjectId = '';
let firebaseDatabaseId = '';
try {
  const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(cfgPath)) {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    if (
      parsed?.projectId &&
      parsed.projectId !== 'remixed-project-id' &&
      parsed.firestoreDatabaseId !== 'remixed-firestore-database-id'
    ) {
      firebaseProjectId = String(parsed.projectId);
      if (parsed.firestoreDatabaseId && parsed.firestoreDatabaseId !== '(default)') {
        firebaseDatabaseId = String(parsed.firestoreDatabaseId);
      }
    }
  }
} catch {
  firebaseProjectId = '';
  firebaseDatabaseId = '';
}

function getFirebaseAdminAuth() {
  if (!firebaseProjectId) return null;
  const app = getApps().length ? getApp() : initializeApp({ projectId: firebaseProjectId });
  return getAuth(app);
}

export async function verifyFirebaseIdToken(
  idToken: string
): Promise<{ uid: string; email?: string; email_verified?: boolean } | null> {
  if (!idToken || typeof idToken !== 'string') return null;
  const adminAuth = getFirebaseAdminAuth();
  if (!adminAuth) return null;
  try {
    const decoded = await adminAuth.verifyIdToken(idToken);
    if (!decoded?.uid) return null;
    return {
      uid: decoded.uid,
      email: decoded.email,
      email_verified: decoded.email_verified,
    };
  } catch {
    return null;
  }
}

export async function syncFirebaseMemberPasswordAdmin(opts: {
  uid?: string | null;
  phone?: string | null;
  email?: string | null;
  newPassword: string;
}): Promise<boolean> {
  const adminAuth = getFirebaseAdminAuth();
  if (!adminAuth || !opts.newPassword || opts.newPassword.length < 6) return false;
  try {
    let targetUid = typeof opts.uid === 'string' && opts.uid.trim() ? opts.uid.trim() : '';
    if (!targetUid && opts.email) {
      const rec = await adminAuth.getUserByEmail(String(opts.email).trim().toLowerCase()).catch(() => null);
      if (rec?.uid) targetUid = rec.uid;
    }
    if (!targetUid && opts.phone) {
      const norm = normalizeBdPhone(opts.phone);
      if (norm) {
        const rec = await adminAuth.getUserByEmail(`member.${norm}@auth.fruvella.app`).catch(() => null);
        if (rec?.uid) targetUid = rec.uid;
      }
    }
    if (!targetUid) return false;
    await adminAuth.updateUser(targetUid, { password: opts.newPassword });
    return true;
  } catch {
    return false;
  }
}

export async function createFirebaseMemberCustomToken(uid?: string | null): Promise<string | null> {
  const adminAuth = getFirebaseAdminAuth();
  if (!adminAuth || !uid || !uid.trim()) return null;
  try {
    return await adminAuth.createCustomToken(uid.trim());
  } catch {
    return null;
  }
}

export async function deleteFirebaseAuthUsers(opts: {
  uid?: string | null;
  phone?: string | null;
  extraEmail?: string | null;
}): Promise<{ attempted: boolean; deletedUids: string[]; errors: string[] }> {
  const adminAuth = getFirebaseAdminAuth();
  if (!adminAuth) {
    return { attempted: false, deletedUids: [], errors: ['firebase-admin not initialized'] };
  }
  const deletedUids: string[] = [];
  const errors: string[] = [];
  const tryDeleteUid = async (u: string) => {
    const clean = u.trim();
    if (!clean) return;
    try {
      await adminAuth.deleteUser(clean);
      if (!deletedUids.includes(clean)) deletedUids.push(clean);
    } catch (err: any) {
      if (err?.code !== 'auth/user-not-found') {
        errors.push(String(err?.message || err?.code || 'deleteUser failed'));
      }
    }
  };
  const tryDeleteEmail = async (email: string) => {
    const clean = email.trim().toLowerCase();
    if (!clean || !clean.includes('@')) return;
    try {
      const rec = await adminAuth.getUserByEmail(clean);
      if (rec?.uid) await tryDeleteUid(rec.uid);
    } catch (err: any) {
      if (err?.code !== 'auth/user-not-found') {
        errors.push(String(err?.message || err?.code || 'getUserByEmail failed'));
      }
    }
  };

  if (opts.uid) await tryDeleteUid(opts.uid);
  if (opts.extraEmail) await tryDeleteEmail(opts.extraEmail);
  const normPhone = opts.phone ? normalizeBdPhone(opts.phone) : null;
  if (normPhone) {
    await tryDeleteEmail(`member.${normPhone}@auth.fruvella.app`);
  }
  return { attempted: true, deletedUids, errors };
}

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  return (
    process.env.SESSION_SECRET ||
    getSetting('persisted_session_secret', '') ||
    EPHEMERAL_FALLBACK_SECRET
  );
}

function toAsciiDigits(raw: string): string {
  const bn = '০১২৩৪৫৬৭৮৯';
  return String(raw || '').replace(/[০-৯]/g, (ch) => String(bn.indexOf(ch)));
}

export function normalizeBdPhone(raw: string): string | null {
  const digits = toAsciiDigits(raw).replace(/\D/g, '');
  if (digits.startsWith('88001') && digits.length === 14) {
    return '0' + digits.slice(4);
  }
  if (digits.startsWith('8801') && digits.length === 13) {
    return '0' + digits.slice(3);
  }
  if (digits.startsWith('01') && digits.length === 11) {
    return digits;
  }
  if (digits.startsWith('1') && digits.length === 10) {
    return '0' + digits;
  }
  return null;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, originalHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

export function hashOtp(code: string): string {
  const cleanCode = String(code || '').trim();
  const salt = crypto.randomBytes(16).toString('hex');
  const digest = crypto
    .createHmac('sha256', getSessionSecret())
    .update(`${salt}:${cleanCode}`)
    .digest('hex');
  return `hmac:${salt}:${digest}`;
}

export function verifyOtpHash(code: string, storedHash: string): boolean {
  const cleanCode = String(code || '').trim();
  const stored = String(storedHash || '');
  if (!cleanCode || !stored) return false;
  if (stored.startsWith('hmac:')) {
    const parts = stored.split(':');
    if (parts.length !== 3) return false;
    const [, salt, originalHex] = parts;
    const expected = crypto
      .createHmac('sha256', getSessionSecret())
      .update(`${salt}:${cleanCode}`)
      .digest();
    const actual = Buffer.from(originalHex, 'hex');
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  }
  // Safe constant-time fallback for in-flight legacy SHA-256 OTPs issued before upgrade
  const legacyExpected = crypto.createHash('sha256').update(cleanCode).digest();
  const actual = Buffer.from(stored, 'hex');
  if (legacyExpected.length !== actual.length) return false;
  return crypto.timingSafeEqual(legacyExpected, actual);
}

export interface SessionPayload {
  userId: number;
  role: 'member' | 'agent' | 'admin';
  memberCode: string;
  exp: number;
}

export function signSessionToken(payload: Omit<SessionPayload, 'exp'>): string {
  const full: SessionPayload = {
    ...payload,
    exp: Date.now() + 1000 * 60 * 60 * 24 * 30, // 30 days persistent session
  };
  const data = Buffer.from(JSON.stringify(full)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  try {
    const [data, sig] = token.split('.');
    if (!data || !sig) return null;
    const expected = crypto
      .createHmac('sha256', getSessionSecret())
      .update(data)
      .digest('base64url');
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as SessionPayload;
    if (!parsed.exp || parsed.exp < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function signGuestSupportToken(guestSessionId: string): string {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(`guest_support:${guestSessionId}`)
    .digest('hex')
    .slice(0, 32);
}

export function verifyGuestSupportToken(guestSessionId: string, token: string): boolean {
  if (!guestSessionId || !token || typeof token !== 'string') return false;
  try {
    const expected = signGuestSupportToken(guestSessionId);
    const a = Buffer.from(token.trim());
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function parseCookie(req: Request, name: string): string {
  const cookieHeader = req.headers.cookie || '';
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return '';
}

function isRequestHttps(res: Response): boolean {
  const r = res.req;
  if (!r) return true;
  const xfProto = String(r.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  if (xfProto === 'https') return true;
  if (r.secure || String(r.protocol || '').toLowerCase() === 'https') return true;
  const host = String(r.headers?.host || '').toLowerCase();
  if (host.startsWith('localhost') || host.startsWith('127.0.0.1')) return false;
  return xfProto !== 'http';
}

export function setSessionCookie(res: Response, cookieName: string, token: string, maxAgeSec = 60 * 60 * 24 * 30) {
  const cookieValue = encodeURIComponent(token);
  const attrs = isRequestHttps(res)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.append('Set-Cookie', `${cookieName}=${cookieValue}; Path=/; Max-Age=${maxAgeSec}; ${attrs}`);
}

export function clearSessionCookie(res: Response, cookieName: string) {
  const attrs = isRequestHttps(res)
    ? 'HttpOnly; Secure; SameSite=None; Partitioned'
    : 'HttpOnly; SameSite=Lax';
  res.append('Set-Cookie', `${cookieName}=; Path=/; Max-Age=0; ${attrs}`);
}

export function isTrustedOriginUrl(origin: string): boolean {
  try {
    const u = new URL(origin);
    const host = u.hostname.toLowerCase();
    const isOwnHttpsDomain =
      host === 'fruvella.xyz' ||
      host === 'www.fruvella.xyz' ||
      host.endsWith('.fruvella.xyz') ||
      host === 'gen-lang-client-0446430662.web.app' ||
      host === 'gen-lang-client-0446430662.firebaseapp.com' ||
      host === 'ais-dev-vrsdhzpdn2vkx2xy4iqwez-199385100403.asia-northeast1.run.app' ||
      host === 'ais-pre-vrsdhzpdn2vkx2xy4iqwez-199385100403.asia-northeast1.run.app';
    if (isOwnHttpsDomain) {
      return u.protocol === 'https:';
    }
    const envOrigins = [
      process.env.APP_URL || '',
      ...String(process.env.ALLOWED_ORIGINS || '').split(','),
    ]
      .map((s) => s.trim())
      .filter(Boolean);
    for (const raw of envOrigins) {
      try {
        if (new URL(raw).origin === u.origin) return true;
      } catch {
        // ignore invalid env origin
      }
    }
    if (
      process.env.NODE_ENV !== 'production' &&
      (host === 'localhost' || host === '127.0.0.1')
    ) {
      return u.protocol === 'http:' || u.protocol === 'https:';
    }
    return false;
  } catch {
    return false;
  }
}

function verifyCsrfForCookieMutation(req: Request): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  if (req.headers['x-requested-with'] === 'FRUVELLA') return true;
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host || '';
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) return true;
    } catch {
      return false;
    }
  }
  if (origin && isTrustedOriginUrl(origin)) {
    return true;
  }
  return false;
}

export interface AuthenticatedRequest extends Request {
  authUser?: {
    id: number;
    firebase_uid?: string | null;
    member_code: string;
    name: string;
    phone: string;
    role: 'member' | 'agent' | 'admin';
    status: string;
    must_change_password?: number;
    admin_permissions?: string | null;
    created_at?: string;
    referral_code?: string;
  };
}

function parsePhoneFromMemberAuthEmail(email?: string): string | null {
  if (!email) return null;
  const m = String(email)
    .trim()
    .toLowerCase()
    .match(/^member\.(01\d{9})(?:\.r\d+)?@auth\.fruvella\.app$/);
  return m ? m[1] : null;
}

export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization || '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

    let token = bearerToken;
    let usedCookie = false;

    if (!token) {
      const isAdminRoute = req.path.startsWith('/api/admin');
      const isAgentRoute = req.path.startsWith('/api/agent');
      const isSupportDesk = req.path.startsWith('/api/support-desk');
      const isSupportMedia = req.path === '/api/support/media';
      if (isAdminRoute) {
        token = parseCookie(req, 'fruvella_admin_session');
      } else if (isAgentRoute) {
        token =
          parseCookie(req, 'fruvella_agent_session') ||
          parseCookie(req, 'fruvella_admin_session');
      } else if (isSupportDesk) {
        token =
          parseCookie(req, 'fruvella_admin_session') ||
          parseCookie(req, 'fruvella_agent_session');
      } else if (isSupportMedia) {
        token =
          parseCookie(req, 'fruvella_session') ||
          parseCookie(req, 'fruvella_agent_session') ||
          parseCookie(req, 'fruvella_admin_session');
      } else {
        token = parseCookie(req, 'fruvella_session');
      }
      if (token) usedCookie = true;
    }

    if (usedCookie && !verifyCsrfForCookieMutation(req)) {
      return res.status(403).json({ error: 'নিরাপত্তা যাচাই (CSRF) ব্যর্থ হয়েছে।' });
    }

    if (!token) {
      return res.status(401).json({ error: 'অনুগ্রহ করে প্রথমে লগইন করুন।' });
    }

    const decoded = verifySessionToken(token);
    if (!decoded) {
      // Allow verified Firebase Member ID tokens for non-admin routes (e.g. /api/bonus-codes/*)
      const isAdminRoute = req.path.startsWith('/api/admin');
      const isSupportDesk = req.path.startsWith('/api/support-desk');
      if (!isAdminRoute && !isSupportDesk && token.split('.').length === 3) {
        const fbDecoded = await verifyFirebaseIdToken(token);
        if (fbDecoded?.uid) {
          let fbUser = db
            .prepare(
              `SELECT id, firebase_uid, member_code, name, phone, role, status, must_change_password, admin_permissions, created_at, referral_code FROM users WHERE firebase_uid = ?`
            )
            .get(fbDecoded.uid) as AuthenticatedRequest['authUser'] | undefined;

          const parsedPhone = parsePhoneFromMemberAuthEmail(fbDecoded.email);
          if (!fbUser && parsedPhone) {
            const byPhone = db
              .prepare(
                `SELECT id, firebase_uid, member_code, name, phone, role, status, must_change_password, admin_permissions, created_at, referral_code FROM users WHERE phone = ? AND role = 'member'`
              )
              .get(parsedPhone) as AuthenticatedRequest['authUser'] | undefined;
            if (byPhone) {
              if (!byPhone.firebase_uid) {
                db.prepare(
                  `UPDATE users SET firebase_uid = ?, firebase_auth_email = COALESCE(firebase_auth_email, ?) WHERE id = ?`
                ).run(fbDecoded.uid, fbDecoded.email ? String(fbDecoded.email).trim().toLowerCase().slice(0, 160) : null, byPhone.id);
              }
              fbUser = { ...byPhone, firebase_uid: fbDecoded.uid };
            }
          }

          if (!fbUser && parsedPhone) {
            // Check deleted_members tombstone before provisioning an Express mirror row
            const delTombstone = db
              .prepare(`SELECT id FROM deleted_members WHERE phone = ? OR firebase_uid = ? LIMIT 1`)
              .get(parsedPhone, fbDecoded.uid);
            if (!delTombstone) {
              const memberCode = `FRV-${crypto.randomInt(200000, 999999)}`;
              const refCode = `FRV${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
              const nowIso = new Date().toISOString();
              try {
                db.prepare(
                  `INSERT INTO users (
                    firebase_uid, firebase_auth_email, member_code, name, phone, password_hash, role, status, referral_code, created_at
                  ) VALUES (?, ?, ?, ?, ?, ?, 'member', 'active', ?, ?)`
                ).run(
                  fbDecoded.uid,
                  fbDecoded.email ? String(fbDecoded.email).trim().toLowerCase().slice(0, 160) : null,
                  memberCode,
                  `সদস্য ${parsedPhone.slice(-4)}`,
                  parsedPhone,
                  hashPassword(crypto.randomBytes(24).toString('hex')),
                  refCode,
                  nowIso
                );
                fbUser = db
                  .prepare(
                    `SELECT id, firebase_uid, member_code, name, phone, role, status, must_change_password, admin_permissions, created_at, referral_code FROM users WHERE firebase_uid = ?`
                  )
                  .get(fbDecoded.uid) as AuthenticatedRequest['authUser'] | undefined;
              } catch {
                fbUser = db
                  .prepare(
                    `SELECT id, firebase_uid, member_code, name, phone, role, status, must_change_password, admin_permissions, created_at, referral_code FROM users WHERE firebase_uid = ? OR phone = ? LIMIT 1`
                  )
                  .get(fbDecoded.uid, parsedPhone) as AuthenticatedRequest['authUser'] | undefined;
              }
            }
          }

          if (fbUser && String(fbUser.role) !== 'deleted' && fbUser.status !== 'deleted') {
            req.authUser = fbUser;
            return next();
          }
        }
      }
      return res.status(401).json({ error: 'সেশনের মেয়াদ শেষ হয়েছে। অনুগ্রহ করে পুনরায় লগইন করুন।' });
    }

    if (decoded.userId === 0 && decoded.role === 'admin') {
      const adminPhone = getSetting('admin_phone', 'ADMIN') || 'ADMIN';
      const adminFbUid = getSetting('admin_firebase_uid', '') || null;
      req.authUser = {
        id: 0,
        firebase_uid: adminFbUid,
        member_code: 'ADMIN-ROOT',
        name: 'FRUVELLA প্রধান অ্যাডমিন',
        phone: adminPhone,
        role: 'admin',
        status: 'active',
        must_change_password: 0,
        admin_permissions: '*',
      };
      return next();
    }

    const user = db
      .prepare(
        `SELECT id, firebase_uid, member_code, name, phone, role, status, must_change_password, admin_permissions, created_at, referral_code FROM users WHERE id = ?`
      )
      .get(decoded.userId) as AuthenticatedRequest['authUser'] | undefined;

    if (!user || String(user.role) === 'deleted' || user.status === 'deleted') {
      return res.status(401).json({ error: 'সদস্য অ্যাকাউন্ট খুঁজে পাওয়া যায়নি বা স্থায়ীভাবে মুছে ফেলা হয়েছে।' });
    }

    if (decoded.role === 'admin' && user.role !== 'admin') {
      return res.status(403).json({ error: 'এই অ্যাডমিন অ্যাক্সেসটি বাতিল করা হয়েছে।' });
    }

    if (user.role === 'admin' && user.status === 'suspended') {
      return res.status(403).json({ error: 'এই অ্যাডমিন অ্যাকাউন্টটি স্থগিত করা হয়েছে।' });
    }

    req.authUser = user;
    return next();
  } catch (err) {
    return next(err);
  }
}

export function requirePasswordChanged(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (req.authUser && req.authUser.must_change_password === 1) {
    return res.status(423).json({
      error: 'পাসওয়ার্ড পরিবর্তন সম্পন্ন না করা পর্যন্ত এই অংশে প্রবেশ করা যাবে না।',
      mustChangePassword: true,
    });
  }
  return next();
}

export function requireActiveMember(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.authUser) {
    return res.status(401).json({ error: 'অনুগ্রহ করে প্রথমে লগইন করুন।' });
  }
  if (req.authUser.must_change_password === 1) {
    return res.status(423).json({
      error: 'আগে নতুন পাসওয়ার্ড সেট করুন।',
      mustChangePassword: true,
    });
  }
  if (req.authUser.status === 'suspended') {
    return res.status(403).json({
      error:
        'আপনার অ্যাকাউন্ট সাময়িকভাবে স্থগিত রয়েছে। সহায়তা কেন্দ্রে যোগাযোগ করুন।',
    });
  }
  return next();
}

export function requireAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.authUser || req.authUser.role !== 'admin') {
    console.warn('[Server Auth] requireAdmin DENIED:', {
      path: req.path,
      method: req.method,
      hasUser: Boolean(req.authUser),
      role: req.authUser?.role,
      phone: req.authUser?.phone,
      id: req.authUser?.id,
    });
    return res.status(403).json({ error: 'এই কাজের জন্য অ্যাডমিন অনুমতি প্রয়োজন।' });
  }
  return next();
}

export function hasAdminPermission(user: AuthenticatedRequest['authUser'], permission: string): boolean {
  if (!user || user.role !== 'admin') return false;
  if (user.id === 0 || user.admin_permissions === '*') return true;
  if (!user.admin_permissions) return false;
  const check = (arr: string[]) =>
    arr.includes('*') ||
    arr.includes(permission) ||
    (permission === 'otp_reset' && arr.includes('otps'));
  try {
    const parsed = JSON.parse(user.admin_permissions);
    if (Array.isArray(parsed)) {
      return check(parsed.map(String));
    }
  } catch {
    return check(
      user.admin_permissions
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    );
  }
  return false;
}

export function requireAdminPermission(permission: string) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!hasAdminPermission(req.authUser, permission)) {
      console.warn('[Server Auth] requireAdminPermission DENIED:', {
        permission,
        actor: req.authUser?.name,
        role: req.authUser?.role,
        perms: req.authUser?.admin_permissions,
      });
      return res.status(403).json({ error: `এই কাজের জন্য (${permission}) অ্যাডমিন অনুমতি প্রয়োজন।` });
    }
    return next();
  };
}

export function requireAgentOrAdmin(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  if (!req.authUser || (req.authUser.role !== 'admin' && req.authUser.role !== 'agent')) {
    return res.status(403).json({ error: 'এই কাজের জন্য এজেন্ট অথবা অ্যাডমিন অনুমতি প্রয়োজন।' });
  }
  return next();
}

export function isAdminConfigured(): {
  hasEnvPasscode: boolean;
  hasClaimedHash: boolean;
  hasRecoveryCode: boolean;
  hasAdminPhone: boolean;
  registrationLocked: boolean;
} {
  const envPasscode = (process.env.FRUVELLA_ADMIN_PASSCODE || '').trim();
  const claimedHash = getSetting('admin_password_hash', '');
  const recoveryHash = getSetting('admin_recovery_code_hash', '');
  const envSecret = (process.env.FRUVELLA_ADMIN_SECRET_CODE || '').trim();
  const adminPhone = getSetting('admin_phone', '').trim();
  const registrationLocked =
    getSetting('admin_claimed', '') === 'true' ||
    (claimedHash.length > 0 && adminPhone.length > 0);

  return {
    hasEnvPasscode: envPasscode.length > 0,
    hasClaimedHash: claimedHash.length > 0,
    hasRecoveryCode: recoveryHash.length > 0 || envSecret.length > 0,
    hasAdminPhone: adminPhone.length > 0,
    registrationLocked,
  };
}

export function verifyAdminPasscode(passcode: string): boolean {
  const claimedHash = getSetting('admin_password_hash', '');
  if (claimedHash) {
    return verifyPassword(passcode, claimedHash);
  }
  const envPasscode = (process.env.FRUVELLA_ADMIN_PASSCODE || '').trim();
  if (envPasscode.length > 0) {
    const a = Buffer.from(passcode);
    const b = Buffer.from(envPasscode);
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }
  return false;
}

export function verifyAdminRecoveryCode(secretCode: string): boolean {
  const recoveryHash = getSetting('admin_recovery_code_hash', '');
  if (recoveryHash) {
    return verifyPassword(secretCode, recoveryHash);
  }
  const envSecret = (process.env.FRUVELLA_ADMIN_SECRET_CODE || '').trim();
  if (envSecret.length > 0) {
    const a = Buffer.from(secretCode);
    const b = Buffer.from(envSecret);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  return false;
}

export function getFirebaseAdminFirestore() {
  if (!firebaseProjectId) return null;
  const app = getApps().length ? getApp() : initializeApp({ projectId: firebaseProjectId });
  return firebaseDatabaseId ? getAdminFirestore(app, firebaseDatabaseId) : getAdminFirestore(app);
}

export async function syncTimedBonusToFirestoreAdmin(opts: {
  uid?: string | null;
  code: string;
  amount: number;
  txNumber: string;
  claimedAtIso: string;
}): Promise<boolean> {
  const adminDb = getFirebaseAdminFirestore();
  const uid = String(opts.uid || '').trim();
  if (!adminDb || !uid) return false;
  try {
    const memberRef = adminDb.doc(`members/${uid}`);
    const txRef = adminDb.doc(`transactions/${opts.txNumber}`);
    const notifRef = adminDb.doc(`notifications/notif_${opts.txNumber}`);
    await adminDb.runTransaction(async (tx) => {
      const [mSnap, tSnap] = await Promise.all([tx.get(memberRef), tx.get(txRef)]);
      if (!mSnap.exists || tSnap.exists) return;
      const curBal = Number(mSnap.data()?.wallet_balance || 0);
      const curBonusTotal = Number(mSnap.data()?.product_bonus_total || 0);
      const nextBal = Math.round((curBal + Number(opts.amount || 0)) * 100) / 100;
      const nextBonusTotal = Math.round((curBonusTotal + Number(opts.amount || 0)) * 100) / 100;
      tx.update(memberRef, {
        wallet_balance: nextBal,
        product_bonus_total: nextBonusTotal,
        updatedAt: FieldValue.serverTimestamp(),
      });
      tx.set(txRef, {
        tx_number: opts.txNumber,
        uid,
        type: 'product_bonus',
        amount: Number(opts.amount),
        balance_after: nextBal,
        status: 'completed',
        reference_id: opts.code,
        description_bn: `দৈনিক বোনাস কোড (${opts.code})`,
        created_at: opts.claimedAtIso,
        createdAt: FieldValue.serverTimestamp(),
      });
      tx.set(notifRef, {
        uid,
        title_bn: 'বোনাস কোড পুরস্কার যুক্ত হয়েছে',
        body_bn: `অভিনন্দন! কোড ${opts.code} ব্যবহার করে ৳${Number(opts.amount).toFixed(2)} আপনার ওয়ালেটে যুক্ত হয়েছে।`,
        category: 'notice',
        created_at: opts.claimedAtIso,
        createdAt: FieldValue.serverTimestamp(),
      });
    });
    return true;
  } catch {
    return false;
  }
}

export async function syncSupportTypingToFirestoreAdmin(opts: {
  ticketDocIds: string[];
  typing: boolean;
}): Promise<boolean> {
  const adminDb = getFirebaseAdminFirestore();
  if (!adminDb || !Array.isArray(opts.ticketDocIds) || opts.ticketDocIds.length === 0) return false;
  const nowIso = new Date().toISOString();
  const payload = {
    admin_typing: Boolean(opts.typing),
    admin_typing_at: opts.typing ? nowIso : null,
    updatedAt: FieldValue.serverTimestamp(),
  };
  let updatedAny = false;
  for (const rawId of opts.ticketDocIds) {
    const docId = String(rawId || '').trim();
    if (!/^[a-zA-Z0-9_-]{3,128}$/.test(docId)) continue;
    try {
      const ref = adminDb.doc(`support_tickets/${docId}`);
      const snap = await ref.get();
      if (snap.exists) {
        await ref.update(payload);
        updatedAny = true;
      }
    } catch {
      // Non-blocking fallback when Admin SDK IAM is unavailable on Starter tier
    }
  }
  return updatedAny;
}

export async function syncOrderToFirestoreAdmin(userId: number, orderNum: string): Promise<void> {
  const adminDb = getFirebaseAdminFirestore();
  if (!adminDb) return;
  const userRow = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as any;
  const orderRow = db.prepare(`SELECT * FROM orders WHERE order_number = ?`).get(orderNum) as any;
  const prodRow = db.prepare(`SELECT * FROM products WHERE id = ?`).get(orderRow?.product_id) as any;
  if (!userRow || !orderRow || !userRow.firebase_uid) {
    throw new Error('অর্ডার বা সদস্যের ফায়ারবেস আইডি পাওয়া যায়নি।');
  }

  const uid = String(userRow.firebase_uid);
  const batch = adminDb.batch();

  // 1. Update member balance & stats in Firestore
  const memberRef = adminDb.doc(`members/${uid}`);
  batch.set(
    memberRef,
    {
      wallet_balance: Number(userRow.wallet_balance || 0),
      topup_wallet_balance: Number(userRow.topup_wallet_balance || 0),
      pending_amount: Number(userRow.pending_amount || 0),
      received_amount: Number(userRow.received_amount || 0),
      product_bonus_total: Number(userRow.product_bonus_total || 0),
      last_order_num: orderNum,
      updatedAt: FieldValue.serverTimestamp(),
    },
    { merge: true }
  );

  // 2. Ensure product exists in Firestore products collection
  if (prodRow) {
    const slug = String(prodRow.slug || `prod_${prodRow.id}`);
    const prodRef = adminDb.doc(`products/${slug}`);
    batch.set(
      prodRef,
      {
        id: Number(prodRow.id || 1),
        slug,
        name_bn: String(prodRow.name_bn || ''),
        name_en: String(prodRow.name_en || prodRow.name_bn || ''),
        origin_country: String(prodRow.origin_country || 'বাংলাদেশ'),
        category: String(prodRow.category || 'বিদেশি ফল'),
        description_bn: String(prodRow.description_bn || ''),
        weight_label: String(prodRow.weight_label || '১ প্যাক'),
        price: Number(prodRow.price || 0),
        daily_return: Number(prodRow.daily_return || 0),
        total_return: Number(prodRow.total_return || 0),
        cycle_days: Number(prodRow.cycle_days || 1),
        max_per_user: Number(prodRow.max_per_user || 10),
        invite_bonus: Number(prodRow.invite_bonus || 0),
        upload_bonus: Number(prodRow.upload_bonus || 0),
        stock_qty: Number(prodRow.stock_qty || 100),
        availability_status: prodRow.availability_status || 'available',
        image_key: String(prodRow.image_key || slug),
        is_active: Number(prodRow.is_active ?? 1),
        sort_order: Number(prodRow.sort_order || 1),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }

  // 3. Create order in member's subcollection and global orders collection (for admin view)
  const orderPayload = {
    uid,
    order_number: orderNum,
    product_id: Number(orderRow.product_id || 1),
    product_slug: String(prodRow?.slug || ''),
    product_name_bn: String(orderRow.product_name_bn || 'FRUVELLA Product'),
    product_name_en: String(orderRow.product_name_en || orderRow.product_name_bn || 'Product'),
    product_price: Number(orderRow.product_price || 0),
    quantity: Number(orderRow.quantity || 1),
    total_amount: Number(orderRow.total_amount || 0),
    daily_payout_amount: Number(orderRow.daily_payout_amount || 0),
    total_days: Number(orderRow.total_days || 1),
    days_claimed: Number(orderRow.days_claimed || 0),
    product_bonus_amount: Number(orderRow.product_bonus_amount || 0),
    bonus_eligible: Number(orderRow.product_bonus_amount || 0) > 0 ? 1 : 0,
    status: orderRow.status || 'waiting_24h',
    ordered_at: orderRow.ordered_at,
    first_24h_ends_at: orderRow.first_24h_ends_at,
    second_24h_ends_at: orderRow.second_24h_ends_at,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };

  const memberOrdRef = adminDb.doc(`members/${uid}/orders/${orderNum}`);
  const globalOrdRef = adminDb.doc(`orders/${orderNum}`);
  batch.set(memberOrdRef, orderPayload, { merge: true });
  batch.set(globalOrdRef, orderPayload, { merge: true });

  // 4. Create transaction doc(s) in Firestore
  const txRows = db.prepare(`SELECT * FROM transactions WHERE reference_id = ?`).all(orderNum) as any[];
  for (const tr of txRows) {
    const txNum = String(tr.tx_number || `TX_${Math.random()}`);
    const txRef = adminDb.doc(`transactions/${txNum}`);
    batch.set(
      txRef,
      {
        tx_number: txNum,
        uid,
        type: tr.type,
        amount: Number(tr.amount || 0),
        balance_after: Number(tr.balance_after || 0),
        status: tr.status || 'completed',
        reference_id: orderNum,
        description_bn: String(tr.description_bn || ''),
        created_at: tr.created_at,
        createdAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
  }

  await batch.commit();
}

export function decodeFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return val;
  if ('stringValue' in val) return val.stringValue;
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('timestampValue' in val) return val.timestampValue;
  if ('nullValue' in val) return null;
  if ('referenceValue' in val) return val.referenceValue;
  if ('mapValue' in val) {
    const res: Record<string, any> = {};
    const fields = val.mapValue?.fields || {};
    for (const [k, v] of Object.entries(fields)) {
      res[k] = decodeFirestoreValue(v);
    }
    return res;
  }
  if ('arrayValue' in val) {
    const vals = val.arrayValue?.values || [];
    return vals.map((item: any) => decodeFirestoreValue(item));
  }
  return val;
}

export function decodeFirestoreDoc(doc: any): Record<string, any> | null {
  if (!doc || !doc.fields || typeof doc.fields !== 'object') return null;
  const res: Record<string, any> = {};
  for (const [k, v] of Object.entries(doc.fields)) {
    res[k] = decodeFirestoreValue(v);
  }
  if (doc.name && typeof doc.name === 'string') {
    const docId = doc.name.split('/').pop();
    if (docId && !res.id) {
      res._docId = docId;
    }
  }
  return res;
}

export async function fetchFirestoreAuthoritativeMemberBundle(
  uid: string,
  idToken: string
): Promise<{
  profile: any | null;
  orders: any[];
  topups: any[];
  paymentAccounts: any[];
}> {
  const result = {
    profile: null as any,
    orders: [] as any[],
    topups: [] as any[],
    paymentAccounts: [] as any[],
  };
  const cleanUid = String(uid || '').trim();
  const cleanToken = String(idToken || '').trim();
  if (!firebaseProjectId || !cleanUid || !cleanToken) return result;

  const dbId = firebaseDatabaseId || '(default)';
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${firebaseProjectId}/databases/${dbId}/documents`;
  const headers = {
    Authorization: `Bearer ${cleanToken}`,
    'Content-Type': 'application/json',
  };

  try {
    const profileRes = await fetch(`${baseUrl}/members/${encodeURIComponent(cleanUid)}`, { headers });
    if (profileRes.ok) {
      const doc = await profileRes.json();
      result.profile = decodeFirestoreDoc(doc);
    }
  } catch (err) {
    console.warn('[Server Auth] fetchFirestoreAuthoritativeMemberBundle member error:', err);
  }

  try {
    const ordersRes = await fetch(`${baseUrl}/members/${encodeURIComponent(cleanUid)}/orders?pageSize=100`, { headers });
    if (ordersRes.ok) {
      const data = await ordersRes.json();
      if (Array.isArray(data?.documents)) {
        result.orders = data.documents.map((d: any) => decodeFirestoreDoc(d)).filter(Boolean);
      }
    }
  } catch (err) {
    console.warn('[Server Auth] fetchFirestoreAuthoritativeMemberBundle orders error:', err);
  }

  try {
    const topupsQuery = {
      structuredQuery: {
        from: [{ collectionId: 'topup_requests' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'uid' },
            op: 'EQUAL',
            value: { stringValue: cleanUid },
          },
        },
        limit: 100,
      },
    };
    const topupsRes = await fetch(`${baseUrl}:runQuery`, {
      method: 'POST',
      headers,
      body: JSON.stringify(topupsQuery),
    });
    if (topupsRes.ok) {
      const rows = await topupsRes.json();
      if (Array.isArray(rows)) {
        result.topups = rows.map((r: any) => decodeFirestoreDoc(r?.document)).filter(Boolean);
      }
    }
  } catch (err) {
    console.warn('[Server Auth] fetchFirestoreAuthoritativeMemberBundle topups error:', err);
  }

  try {
    const accQuery = {
      structuredQuery: {
        from: [{ collectionId: 'payment_accounts' }],
        where: {
          fieldFilter: {
            field: { fieldPath: 'uid' },
            op: 'EQUAL',
            value: { stringValue: cleanUid },
          },
        },
        limit: 50,
      },
    };
    const accRes = await fetch(`${baseUrl}:runQuery`, {
      method: 'POST',
      headers,
      body: JSON.stringify(accQuery),
    });
    if (accRes.ok) {
      const rows = await accRes.json();
      if (Array.isArray(rows)) {
        result.paymentAccounts = rows.map((r: any) => decodeFirestoreDoc(r?.document)).filter(Boolean);
      }
    }
  } catch (err) {
    console.warn('[Server Auth] fetchFirestoreAuthoritativeMemberBundle payment_accounts error:', err);
  }

  return result;
}

export async function fetchFirestoreAuthoritativeAdminBootstrap(
  idToken: string
): Promise<{
  adminPrimary: any | null;
  paymentChannels: any | null;
  appSettings: any | null;
  products: any[];
}> {
  const result = {
    adminPrimary: null as any,
    paymentChannels: null as any,
    appSettings: null as any,
    products: [] as any[],
  };
  const cleanToken = String(idToken || '').trim();
  if (!firebaseProjectId || !cleanToken) return result;

  const dbId = firebaseDatabaseId || '(default)';
  const baseUrl = `https://firestore.googleapis.com/v1/projects/${firebaseProjectId}/databases/${dbId}/documents`;
  const headers = {
    Authorization: `Bearer ${cleanToken}`,
    'Content-Type': 'application/json',
  };

  try {
    const [pAdmin, pChannels, pSettings, pProducts] = await Promise.all([
      fetch(`${baseUrl}/admin_registry/primary_v2`, { headers }).then((r) => (r.ok ? r.json() : null)),
      fetch(`${baseUrl}/public_config/payment_channels`, { headers }).then((r) => (r.ok ? r.json() : null)),
      fetch(`${baseUrl}/public_config/app_settings`, { headers }).then((r) => (r.ok ? r.json() : null)),
      fetch(`${baseUrl}/products?pageSize=100`, { headers }).then((r) => (r.ok ? r.json() : null)),
    ]);

    if (pAdmin) result.adminPrimary = decodeFirestoreDoc(pAdmin);
    if (pChannels) result.paymentChannels = decodeFirestoreDoc(pChannels);
    if (pSettings) result.appSettings = decodeFirestoreDoc(pSettings);
    if (pProducts && Array.isArray(pProducts.documents)) {
      result.products = pProducts.documents.map((d: any) => decodeFirestoreDoc(d)).filter(Boolean);
    }
  } catch (err) {
    console.warn('[Server Auth] fetchFirestoreAuthoritativeAdminBootstrap error:', err);
  }

  return result;
}


