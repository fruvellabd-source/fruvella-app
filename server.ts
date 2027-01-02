import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore as getAdminFirestore, FieldValue } from 'firebase-admin/firestore';
import {
  db,
  initDatabase,
  getSetting,
  setSetting,
  getAllSettings,
  bumpConfigVersion,
  generateMemberCode,
  generateReferralCode,
  generateUniqueCode,
  evaluateOrderWindows,
  createDatabaseBackup,
  ensureDailyBackup,
  restoreDatabaseBackup,
  logSystemError,
  saveConfigSnapshot,
} from './server/db.ts';
import { buildAdminDebitNotice } from './src/lib/debitNotice.ts';
import {
  normalizeBdPhone,
  hashPassword,
  verifyPassword,
  hashOtp,
  verifyOtpHash,
  signSessionToken,
  parseCookie,
  setSessionCookie,
  clearSessionCookie,
  requireAuth,
  requirePasswordChanged,
  requireActiveMember,
  requireAdmin,
  requireAdminPermission,
  requireAgentOrAdmin,
  isAdminConfigured,
  verifyAdminPasscode,
  verifyAdminRecoveryCode,
  verifyFirebaseIdToken,
  deleteFirebaseAuthUsers,
  isTrustedOriginUrl,
  verifySessionToken,
  signGuestSupportToken,
  verifyGuestSupportToken,
  syncFirebaseMemberPasswordAdmin,
  createFirebaseMemberCustomToken,
  syncOrderToFirestoreAdmin,
  syncSupportTypingToFirestoreAdmin,
  syncTimedBonusToFirestoreAdmin,
  fetchFirestoreAuthoritativeMemberBundle,
  fetchFirestoreAuthoritativeAdminBootstrap,
  getFirebaseAdminFirestore,
  type AuthenticatedRequest,
} from './server/auth.ts';
import {
  evaluateFixedCycleSchedule,
  resolveOrderPurchaseBaseMs,
} from './src/lib/unifiedClaimSchedule.ts';

import {
  AGENT_BUSY_AUTO_REPLY_BN,
  AGENT_HANDOFF_DONE_BN,
  APP_TELEGRAM_PROMO_BN,
  buildAppTelegramPromoBn,
  analyzeSupportImageWithGemini,
  generateContextualSupportChatStreamWithGemini,
  generateContextualSupportChatWithGemini,
  generateSupportReply,
  generateSupportReplyStream,
  IMAGE_ACK_1_BN,
  IMAGE_ACK_2_BN,
  parseImageDataUrl,
  sanitizeSecretContent,
  verifyRechargeScreenshotsWithGemini,
  withSupportFooter,
} from './server/ai.ts';
import {
  advanceRechargeFlow,
  type RechargeFlowState,
} from './src/lib/rechargeFlowShared.ts';
import {
  advanceAgentHandoffFlow,
  AGENT_JOINED_NOTICE_BN,
  AGENT_RESOLVED_NOTICE_BN,
  AGENT_WAIT_MS,
  buildStructuredTransferSummaryBn,
  isSupportTicketTransferred,
  normalizeTelegramUrl,
  resolveEffectiveHandoffStage,
  resolveEffectiveTelegramUrl,
} from './src/lib/agentHandoffShared.ts';
import {
  buildLiveAdminInfoFromSettings,
  formatRichProductSummaryLine,
  type LiveGlobalNotice,
} from './src/lib/liveAdminInfo.ts';

initDatabase();

const SUPPORT_MEDIA_DIR = path.resolve(process.cwd(), 'data', 'support_media');
if (!fs.existsSync(SUPPORT_MEDIA_DIR)) {
  fs.mkdirSync(SUPPORT_MEDIA_DIR, { recursive: true });
}

const app = express();
app.set('trust proxy', 1);

function isAllowedCorsOrigin(origin?: string): boolean {
  if (!origin) return false;
  if (isTrustedOriginUrl(origin)) return true;
  const extraUrls = [process.env.APP_URL || '', getSetting('site_base_url', '')];
  for (const raw of extraUrls) {
    if (!raw) continue;
    try {
      if (new URL(raw).origin === origin) return true;
    } catch {
      // ignore invalid URL
    }
  }
  return false;
}

app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && isAllowedCorsOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Content-Type, Authorization, X-Requested-With, X-Guest-Support-Id'
    );
    res.setHeader('Access-Control-Expose-Headers', 'X-Guest-Support-Id');
  }
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  return next();
});

app.use('/api/support/media', express.json({ limit: '32mb' }));
app.use(express.json({ limit: '10mb' }));

const AUTH_LOCK_MAX_ATTEMPTS = 5;
const AUTH_LOCK_DURATION_MS = 10 * 60 * 1000;
type AuthRateEntry = { count: number; blockedUntil: number; updatedAt: number };
const loginPhoneFailRate = new Map<string, AuthRateEntry>();
const registerPhoneRate = new Map<string, AuthRateEntry>();

function toBnDigitsServer(num: number): string {
  const bn = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];
  return String(Math.max(0, Math.floor(num))).replace(/\d/g, (d) => bn[Number(d)]);
}

function formatServerCooldownBn(remainingMs: number): string {
  const totalSec = Math.max(1, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins > 0 && secs > 0) {
    return `${toBnDigitsServer(mins)} মিনিট ${toBnDigitsServer(secs)} সেকেন্ড`;
  }
  if (mins > 0) {
    return `${toBnDigitsServer(mins)} মিনিট`;
  }
  return `${toBnDigitsServer(secs)} সেকেন্ড`;
}

function pruneAuthRates() {
  const now = Date.now();
  for (const map of [loginPhoneFailRate, registerPhoneRate]) {
    for (const [k, v] of map.entries()) {
      if (v.blockedUntil <= now && now - v.updatedAt >= AUTH_LOCK_DURATION_MS) {
        map.delete(k);
      }
    }
  }
}

function getServerAuthCooldownMs(map: Map<string, AuthRateEntry>, phone: string): number {
  pruneAuthRates();
  const entry = map.get(phone);
  if (!entry) return 0;
  const remaining = entry.blockedUntil - Date.now();
  if (remaining > 0) return remaining;
  if (entry.blockedUntil > 0) {
    map.delete(phone);
  }
  return 0;
}

function recordServerAuthFailure(
  map: Map<string, AuthRateEntry>,
  phone: string
): { count: number; remainingAttempts: number; blockedMs: number } {
  const now = Date.now();
  pruneAuthRates();
  const prev = map.get(phone);
  const baseCount =
    prev && prev.blockedUntil <= now && now - prev.updatedAt < AUTH_LOCK_DURATION_MS
      ? prev.count
      : 0;
  const nextCount = baseCount + 1;
  if (nextCount >= AUTH_LOCK_MAX_ATTEMPTS) {
    const blockedUntil = now + AUTH_LOCK_DURATION_MS;
    map.set(phone, { count: nextCount, blockedUntil, updatedAt: now });
    return { count: nextCount, remainingAttempts: 0, blockedMs: AUTH_LOCK_DURATION_MS };
  }
  map.set(phone, { count: nextCount, blockedUntil: 0, updatedAt: now });
  return { count: nextCount, remainingAttempts: AUTH_LOCK_MAX_ATTEMPTS - nextCount, blockedMs: 0 };
}

function logAdminAudit(
  actorId: number | null,
  actorName: string,
  action: string,
  targetType: string,
  targetId: string,
  details: Record<string, any>
) {
  db.prepare(
    `INSERT INTO admin_audit_logs (actor_user_id, actor_name, action, target_type, target_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    actorId,
    actorName,
    action,
    targetType,
    targetId,
    JSON.stringify(details),
    new Date().toISOString()
  );
}

function sanitizeUser(u: any) {
  if (!u) return null;
  const { password_hash, temp_password_hash, ...rest } = u;
  return rest;
}

function extractIdempotencyKey(req: AuthenticatedRequest): string | null {
  const raw =
    (typeof req.headers['x-idempotency-key'] === 'string' && req.headers['x-idempotency-key']) ||
    (req.body && typeof req.body.clientRequestId === 'string' ? req.body.clientRequestId : '');
  const clean = raw.trim().replace(/[^a-zA-Z0-9_.:-]/g, '').slice(0, 80);
  return clean.length >= 6 ? clean : null;
}

function getIdempotentReplay(route: string, actorId: number, rawKey: string | null): { statusCode: number; payload: any } | null {
  if (!rawKey) return null;
  const scopedKey = `${route}:${actorId}:${rawKey}`;
  const row = db
    .prepare(`SELECT status_code, response_json FROM idempotency_keys WHERE idempotency_key = ?`)
    .get(scopedKey) as { status_code: number; response_json: string } | undefined;
  if (!row) return null;
  try {
    return { statusCode: row.status_code, payload: JSON.parse(row.response_json) };
  } catch {
    return null;
  }
}

function saveIdempotencyResponse(
  route: string,
  actorId: number,
  rawKey: string | null,
  statusCode: number,
  payload: any
) {
  if (!rawKey) return;
  const scopedKey = `${route}:${actorId}:${rawKey}`;
  try {
    db.prepare(
      `INSERT OR IGNORE INTO idempotency_keys (idempotency_key, route, actor_id, status_code, response_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(scopedKey, route, actorId, statusCode, JSON.stringify(payload), new Date().toISOString());
  } catch {
    // Non-blocking fallback
  }
}

function isSafeLogoUrl(raw: string): boolean {
  const val = String(raw || '').trim();
  if (!val) return true;
  if (val.length > 1_500_000) return false;
  if (val.startsWith('/src/assets/') || val.startsWith('https://') || val.startsWith('http://')) {
    return !/[\s<>"'`]/.test(val);
  }
  return /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(val);
}

function sanitizePublicSettings(settings: Record<string, string>): Record<string, string> {
  const copy = { ...settings };
  delete copy.admin_phone;
  delete copy.admin_firebase_uid;
  delete copy.admin_password_hash;
  delete copy.admin_recovery_code_hash;
  delete copy.persisted_session_secret;
  copy.weekly_salary_enabled = 'false';
  return copy;
}

function sanitizeAdminSettings(settings: Record<string, string>): Record<string, string> {
  const copy = { ...settings };
  delete copy.admin_password_hash;
  delete copy.admin_recovery_code_hash;
  delete copy.persisted_session_secret;
  copy.weekly_salary_enabled = 'false';
  return copy;
}

function getTierPercents(): [number, number, number] {
  let b = Number(getSetting('referral_tier_b_percent', '9')) || 0;
  let c = Number(getSetting('referral_tier_c_percent', '6')) || 0;
  let d = Number(getSetting('referral_tier_d_percent', '3')) || 0;
  if (b === 15) b = 9;
  if (c === 7) c = 6;
  if (d === 4) d = 3;
  return [Math.max(0, Math.min(100, b)), Math.max(0, Math.min(100, c)), Math.max(0, Math.min(100, d))];
}

function getTierFixedAmounts(): [number | null, number | null, number | null] {
  const parseOpt = (key: string): number | null => {
    const raw = String(getSetting(key, '') ?? '').trim();
    if (raw === '') return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.round(Math.min(1000000, n) * 100) / 100;
  };
  return [
    parseOpt('referral_tier_b_amount'),
    parseOpt('referral_tier_c_amount'),
    parseOpt('referral_tier_d_amount'),
  ];
}

function parseOptionalProductBonus(val: unknown): number | null {
  if (val === undefined || val === null || String(val).trim() === '') return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(Math.min(1000000, n) * 100) / 100;
}

function getProductTierOverrides(product: any): [number | null, number | null, number | null] {
  return [
    parseOptionalProductBonus(product?.tier_b_bonus),
    parseOptionalProductBonus(product?.tier_c_bonus),
    parseOptionalProductBonus(product?.tier_d_bonus),
  ];
}

function isUserEligibleForReferralBonus(user: any, requireProduct: boolean, minRefProdPrice: number): boolean {
  if (!user || user.role !== 'member' || user.status !== 'active') return false;
  if (!requireProduct) return true;
  const row = db
    .prepare(
      `SELECT id FROM orders
       WHERE user_id = ?
         AND status IN ('waiting_24h', 'claim_window_open', 'completed')
         AND product_price >= ?
       LIMIT 1`
    )
    .get(user.id, Math.max(0, minRefProdPrice));
  return Boolean(row);
}

function distributeMultiTierReferralBonus(opts: {
  buyerUser: any;
  product: any;
  order: any;
  baseAmount: number;
  dayNumber?: number;
  nowIso: string;
}): Array<{ tier: string; userId: number; amount: number }> {
  if (getSetting('referral_bonus_enabled', 'true') !== 'true') {
    return [];
  }
  const minProdPrice = Math.max(0, Number(getSetting('referral_min_product_price', '0')) || 0);
  const productPrice = Number(opts.product?.price ?? opts.order.product_price ?? 0);
  if (productPrice < minProdPrice || opts.baseAmount <= 0) {
    return [];
  }

  const requireRefProd = getSetting('referral_require_referrer_product', 'false') === 'true';
  const minRefProdPrice = Math.max(
    0,
    Number(getSetting('referral_referrer_min_product_price', '0')) || 0
  );
  const tierPercents = getTierPercents();
  const tierFixedAmounts = getTierFixedAmounts();
  const productTierOverrides = getProductTierOverrides(opts.product);
  const tierLabels = ['B', 'C', 'D'];
  const awarded: Array<{ tier: string; userId: number; amount: number }> = [];

  const visited = new Set<number>([opts.buyerUser.id]);
  let currUserId: number | null = opts.buyerUser.referred_by_user_id || null;

  for (let idx = 0; idx < 3 && currUserId; idx++) {
    if (visited.has(currUserId)) break;
    visited.add(currUserId);

    const upline = db
      .prepare(`SELECT * FROM users WHERE id = ? AND role = 'member'`)
      .get(currUserId) as any;
    if (!upline) break;

    currUserId = upline.referred_by_user_id || null;

    const prodFixed = productTierOverrides[idx];
    const fixedAmt = prodFixed !== null ? prodFixed : tierFixedAmounts[idx];
    const useFixed = fixedAmt !== null;
    const pct = tierPercents[idx];
    if (!useFixed && pct <= 0) continue;
    if (useFixed && fixedAmt <= 0) continue;
    if (!isUserEligibleForReferralBonus(upline, requireRefProd, minRefProdPrice)) continue;

    const bonus = useFixed
      ? Math.round(fixedAmt * 100) / 100
      : Math.round(opts.baseAmount * (pct / 100) * 100) / 100;
    if (bonus <= 0) continue;

    const newBal = Math.round((Number(upline.wallet_balance) + bonus) * 100) / 100;
    const newRefTotal = Math.round((Number(upline.referral_bonus_total) + bonus) * 100) / 100;

    db.prepare(`UPDATE users SET wallet_balance = ?, referral_bonus_total = ? WHERE id = ?`).run(
      newBal,
      newRefTotal,
      upline.id
    );

    const daySuffix =
      opts.dayNumber && opts.order.total_days
        ? ` · দিন ${opts.dayNumber}/${opts.order.total_days}`
        : '';

    const rateLabel = useFixed ? `নির্ধারিত ৳${bonus}` : `${pct}%`;

    db.prepare(
      `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
       VALUES (?, ?, 'referral_bonus', ?, ?, 'completed', ?, ?, ?)`
    ).run(
      generateUniqueCode(`RF${tierLabels[idx]}`),
      upline.id,
      bonus,
      newBal,
      opts.order.order_number,
      `${tierLabels[idx]} স্তর (${rateLabel}) বোনাস — ${opts.buyerUser.name} (${opts.order.product_name_bn})${daySuffix}`,
      opts.nowIso
    );

    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at)
       VALUES (?, ?, ?, 'notice', ?)`
    ).run(
      upline.id,
      `${tierLabels[idx]} স্তর রেফার বোনাস যুক্ত হয়েছে`,
      useFixed
        ? `আপনার ${tierLabels[idx]} স্তরের সদস্য ${opts.buyerUser.name}-এর "${opts.order.product_name_bn}" থেকে নির্ধারিত ৳${bonus} আপনার ওয়ালেটে যুক্ত হয়েছে।`
        : `আপনার ${tierLabels[idx]} স্তরের সদস্য ${opts.buyerUser.name}-এর "${opts.order.product_name_bn}" থেকে ${pct}% হিসেবে ৳${bonus} আপনার ওয়ালেটে যুক্ত হয়েছে।`,
      opts.nowIso
    );

    awarded.push({ tier: tierLabels[idx], userId: upline.id, amount: bonus });
  }

  return awarded;
}

function tryHandleServerHandoffTransition(opts: {
  ticket: any;
  rawText: string;
  hasMedia: boolean;
  nowIso: string;
}) {
  const { ticket, rawText, hasMedia, nowIso } = opts;
  const lastAiRow = db
    .prepare(`SELECT content FROM support_messages WHERE ticket_id = ? AND sender_type = 'ai' ORDER BY id DESC LIMIT 1`)
    .get(ticket.id) as { content?: string } | undefined;
  const effectiveStage = resolveEffectiveHandoffStage(ticket, lastAiRow?.content || '');
  const liveSupportEnabled = getSetting('live_support_enabled', 'true') !== 'false';
  const transition = advanceAgentHandoffFlow({
    stage: effectiveStage,
    userText: rawText,
    hasMedia,
    existingDetails: String(ticket.agent_handoff_details || ''),
    liveSupportEnabled,
    ticketNumber: String(ticket.ticket_number || ''),
    isGuest: !ticket.user_id,
  });

  if (transition.handled) {
    if (transition.shouldTransfer) {
      const structuredSummary =
        transition.transferSummary ||
        (transition.nextDetails ? buildStructuredTransferSummaryBn(transition.nextDetails, { hasMedia }) : '');
      db.prepare(
        `UPDATE support_tickets
         SET status = 'agent_requested',
             ai_paused = 1,
             agent_replied = 0,
             agent_handoff_stage = ?,
             agent_handoff_details = ?,
             ai_transfer_summary = ?,
             agent_requested_at = ?,
             wait_notice_sent = 0,
             unread_for_agent = unread_for_agent + 1,
             problem_summary = COALESCE(NULLIF(?, ''), problem_summary),
             updated_at = ?
         WHERE id = ?`
      ).run(
        transition.nextStage,
        transition.nextDetails,
        structuredSummary,
        nowIso,
        transition.nextDetails ? sanitizeSecretContent(transition.nextDetails).slice(0, 140) : '',
        nowIso,
        ticket.id
      );
    } else {
      const summaryClause = transition.transferSummary !== undefined ? 'ai_transfer_summary = ?,' : '';
      const unreadClause = transition.shouldIncrementAgentUnread ? 'unread_for_agent = unread_for_agent + 1,' : '';
      const params: any[] = [transition.nextStage, transition.nextDetails];
      if (transition.transferSummary !== undefined) params.push(transition.transferSummary);
      params.push(nowIso, ticket.id);
      db.prepare(
        `UPDATE support_tickets
         SET agent_handoff_stage = ?,
             agent_handoff_details = ?,
             ${summaryClause}
             ${unreadClause}
             ${transition.keepAiPaused ? 'ai_paused = 1,' : ''}
             updated_at = ?
         WHERE id = ?`
      ).run(...params);
    }

    const aiReplyText = withSupportFooter(transition.replyBn);
    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, is_unanswered_by_ai, action_type, created_at)
       VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, 0, ?, ?)`
    ).run(ticket.id, aiReplyText, transition.actionType, new Date(Date.now() + 2).toISOString());

    return {
      handled: true,
      transition,
      aiReplyText,
      updatedTicket: db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id) as any,
      messages: db
        .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
        .all(ticket.id),
    };
  }

  if (effectiveStage !== 'idle' && transition.nextStage === 'idle') {
    db.prepare(
      `UPDATE support_tickets SET agent_handoff_stage = 'idle', agent_handoff_details = '', updated_at = ? WHERE id = ?`
    ).run(nowIso, ticket.id);
    ticket.agent_handoff_stage = 'idle';
    ticket.agent_handoff_details = '';
  }

  return { handled: false as const };
}

const expressSupportRateMap = new Map<string, number[]>();

function checkExpressSupportRateLimit(actorKey: string): { allowed: true } | { allowed: false; error: string } {
  const key = String(actorKey || '').trim() || 'anon';
  const now = Date.now();
  const prev = (expressSupportRateMap.get(key) || []).filter((ts) => now - ts < 60_000);
  const recent5s = prev.filter((ts) => now - ts < 5_000);
  if (recent5s.length >= 5) {
    expressSupportRateMap.set(key, prev);
    return {
      allowed: false,
      error: 'অতিরিক্ত দ্রুত মেসেজ পাঠানো হচ্ছে। অনুগ্রহ করে কয়েক সেকেন্ড অপেক্ষা করে আবার চেষ্টা করুন।',
    };
  }
  if (prev.length >= 20) {
    expressSupportRateMap.set(key, prev);
    return {
      allowed: false,
      error: 'খুব বেশি মেসেজ পাঠানো হয়েছে। কিছুক্ষণ অপেক্ষা করে আবার চেষ্টা করুন।',
    };
  }
  prev.push(now);
  expressSupportRateMap.set(key, prev);
  return { allowed: true };
}

const guestSessionRateMap = new Map<string, number[]>();
const guestIpRateMap = new Map<string, number[]>();
const guestCountedClientIds = new Map<string, number>();

const GUEST_MSG_MAX_LEN = 500;
const GUEST_BURST_WINDOW_MS = 10_000;
const GUEST_BURST_MAX = 3;
const GUEST_HOUR_WINDOW_MS = 60 * 60 * 1000;
const GUEST_DAY_WINDOW_MS = 24 * 60 * 60 * 1000;
const GUEST_SESSION_HOUR_MAX = 10;
const GUEST_SESSION_DAY_MAX = 20;
const GUEST_IP_HOUR_MAX = 30;
const GUEST_IP_DAY_MAX = 60;
const GUEST_CLIENT_ID_TTL_MS = 10 * 60 * 1000;

function getExpressRequestIp(req?: express.Request): string {
  if (!req) return 'unknown';
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return (fwd || String(req.ip || req.socket?.remoteAddress || 'unknown')).slice(0, 80);
}

function pruneGuestRateBuckets(now: number) {
  for (const [k, exp] of guestCountedClientIds.entries()) {
    if (exp <= now) guestCountedClientIds.delete(k);
  }
  if (guestSessionRateMap.size > 2000) {
    for (const [k, arr] of guestSessionRateMap.entries()) {
      const kept = arr.filter((ts) => now - ts < GUEST_DAY_WINDOW_MS);
      if (!kept.length) guestSessionRateMap.delete(k);
      else guestSessionRateMap.set(k, kept);
    }
  }
  if (guestIpRateMap.size > 2000) {
    for (const [k, arr] of guestIpRateMap.entries()) {
      const kept = arr.filter((ts) => now - ts < GUEST_DAY_WINDOW_MS);
      if (!kept.length) guestIpRateMap.delete(k);
      else guestIpRateMap.set(k, kept);
    }
  }
}

function checkExpressGuestChatRateLimit(
  guestSessionId: string,
  clientIp = 'unknown',
  clientId?: string
): { allowed: true; deduplicated?: boolean } | { allowed: false; error: string } {
  const now = Date.now();
  pruneGuestRateBuckets(now);

  const cleanSid = String(guestSessionId || '').trim() || 'anon';
  const cleanIp = String(clientIp || '').trim() || 'unknown';
  const cleanClientId = String(clientId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);
  const dedupKey = cleanClientId ? `${cleanSid}:${cleanClientId}` : '';

  // Prevent double-counting the same message on stream retry or fallback
  if (dedupKey && guestCountedClientIds.has(dedupKey)) {
    return { allowed: true, deduplicated: true };
  }

  const sessPrev = (guestSessionRateMap.get(cleanSid) || []).filter((ts) => now - ts < GUEST_DAY_WINDOW_MS);
  const sessHour = sessPrev.filter((ts) => now - ts < GUEST_HOUR_WINDOW_MS);
  const sessBurst = sessPrev.filter((ts) => now - ts < GUEST_BURST_WINDOW_MS);

  const ipPrev = (guestIpRateMap.get(cleanIp) || []).filter((ts) => now - ts < GUEST_DAY_WINDOW_MS);
  const ipHour = ipPrev.filter((ts) => now - ts < GUEST_HOUR_WINDOW_MS);
  const ipBurst = ipPrev.filter((ts) => now - ts < GUEST_BURST_WINDOW_MS);

  if (sessBurst.length >= GUEST_BURST_MAX || ipBurst.length >= GUEST_BURST_MAX) {
    return {
      allowed: false,
      error: 'খুব দ্রুত বার্তা পাঠানো হচ্ছে (১০ সেকেন্ডে সর্বোচ্চ ৩টি)। অনুগ্রহ করে কয়েক সেকেন্ড অপেক্ষা করুন।',
    };
  }
  if (sessHour.length >= GUEST_SESSION_HOUR_MAX || sessPrev.length >= GUEST_SESSION_DAY_MAX) {
    return {
      allowed: false,
      error:
        'অতিথি হিসেবে আপনার বার্তার সীমা শেষ হয়েছে (একই ডিভাইসে ঘণ্টায় ১০টি, দিনে ২০টি)। আরও প্রশ্ন করতে বা ছবি পাঠাতে অনুগ্রহ করে লগইন করুন।',
    };
  }
  if (ipHour.length >= GUEST_IP_HOUR_MAX || ipPrev.length >= GUEST_IP_DAY_MAX) {
    return {
      allowed: false,
      error:
        'এই নেটওয়ার্ক থেকে অতিথি বার্তার সীমা শেষ হয়েছে (ঘণ্টায় ৩০টি, দিনে ৬০টি)। আরও প্রশ্ন করতে অনুগ্রহ করে আপনার অ্যাকাউন্টে লগইন করুন।',
    };
  }

  sessPrev.push(now);
  ipPrev.push(now);
  guestSessionRateMap.set(cleanSid, sessPrev);
  guestIpRateMap.set(cleanIp, ipPrev);
  if (dedupKey) {
    guestCountedClientIds.set(dedupKey, now + GUEST_CLIENT_ID_TTL_MS);
  }
  return { allowed: true };
}

function hasGuestMediaPayload(body: any): boolean {
  if (!body || typeof body !== 'object') return false;
  return Boolean(
    (typeof body.mediaUrl === 'string' && body.mediaUrl.trim()) ||
      (typeof body.mediaDataUrl === 'string' && body.mediaDataUrl.trim()) ||
      (typeof body.mediaType === 'string' && body.mediaType.trim()) ||
      (typeof body.pendingImageUrl === 'string' && body.pendingImageUrl.trim())
  );
}

function migrateExpressGuestSupportToMember(
  req: express.Request,
  res: express.Response,
  userId: number,
  userName: string
) {
  const fromCookie = parseCookie(req, 'fruvella_guest_support');
  const fromHeader = String(req.headers['x-guest-support-id'] || '').trim();
  const sid = fromCookie || fromHeader;
  clearSessionCookie(res, 'fruvella_guest_support');
  if (!sid || !/^[a-zA-Z0-9_-]{12,64}$/.test(sid)) return;

  const guestTicket = db
    .prepare(`SELECT * FROM support_tickets WHERE guest_session_id = ? AND user_id IS NULL ORDER BY id DESC LIMIT 1`)
    .get(sid) as any;
  if (!guestTicket) return;

  const realMsgCount = db
    .prepare(`SELECT COUNT(*) AS cnt FROM support_messages WHERE ticket_id = ? AND sender_type IN ('member', 'agent')`)
    .get(guestTicket.id) as { cnt?: number } | undefined;
  const nowIso = new Date().toISOString();

  if (!realMsgCount?.cnt) {
    db.prepare(`DELETE FROM support_messages WHERE ticket_id = ?`).run(guestTicket.id);
    db.prepare(`DELETE FROM support_tickets WHERE id = ?`).run(guestTicket.id);
    return;
  }

  const memberTicket = db
    .prepare(`SELECT * FROM support_tickets WHERE user_id = ? ORDER BY id DESC LIMIT 1`)
    .get(userId) as any;

  db.transaction(() => {
    if (!memberTicket) {
      db.prepare(
        `UPDATE support_tickets SET user_id = ?, guest_session_id = NULL, updated_at = ? WHERE id = ?`
      ).run(userId, nowIso, guestTicket.id);
      db.prepare(
        `UPDATE support_messages SET sender_id = ?, sender_name = CASE WHEN sender_name LIKE 'অতিথি%' OR sender_name LIKE 'লগইন-পূর্ব%' THEN ? ELSE sender_name END WHERE ticket_id = ? AND sender_type = 'member'`
      ).run(userId, userName, guestTicket.id);
      return;
    }

    const guestMsgs = db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? ORDER BY id ASC`)
      .all(guestTicket.id) as any[];
    for (let i = 0; i < guestMsgs.length; i++) {
      const m = guestMsgs[i];
      if (i === 0 && m.sender_type === 'ai' && String(m.content || '').startsWith('আসসালামু আলাইকুম! আমি FRUVELLA')) {
        continue;
      }
      db.prepare(
        `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, content, media_url, media_type, media_name, is_unanswered_by_ai, action_type, is_archived, is_hidden, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        memberTicket.id,
        m.sender_type,
        m.sender_type === 'member' ? userId : m.sender_id ?? null,
        m.sender_type === 'member' && (String(m.sender_name || '').startsWith('অতিথি') || String(m.sender_name || '').startsWith('লগইন-পূর্ব'))
          ? userName
          : m.sender_name,
        m.content,
        m.media_url ?? null,
        m.media_type ?? null,
        m.media_name ?? null,
        m.is_unanswered_by_ai ?? 0,
        m.action_type ?? null,
        m.is_archived ?? 0,
        m.is_hidden ?? 0,
        m.created_at
      );
    }

    const shouldCarry =
      guestTicket.status === 'agent_requested' ||
      guestTicket.status === 'agent_active' ||
      Number(guestTicket.ai_paused || 0) === 1 ||
      (guestTicket.agent_handoff_stage && guestTicket.agent_handoff_stage !== 'idle');
    if (shouldCarry) {
      db.prepare(
        `UPDATE support_tickets
         SET status = ?,
             ai_paused = ?,
             agent_replied = ?,
             agent_handoff_stage = ?,
             agent_handoff_details = ?,
             assigned_agent_id = COALESCE(?, assigned_agent_id),
             agent_requested_at = COALESCE(?, agent_requested_at),
             wait_notice_sent = COALESCE(?, wait_notice_sent),
             problem_summary = COALESCE(NULLIF(?, ''), problem_summary),
             updated_at = ?
         WHERE id = ?`
      ).run(
        guestTicket.status,
        Number(guestTicket.ai_paused || 0),
        Number(guestTicket.agent_replied || 0),
        guestTicket.agent_handoff_stage || 'idle',
        guestTicket.agent_handoff_details || '',
        guestTicket.assigned_agent_id ?? null,
        guestTicket.agent_requested_at ?? null,
        guestTicket.wait_notice_sent ?? 0,
        guestTicket.problem_summary || '',
        nowIso,
        memberTicket.id
      );
    } else {
      db.prepare(`UPDATE support_tickets SET updated_at = ? WHERE id = ?`).run(nowIso, memberTicket.id);
    }

    db.prepare(`DELETE FROM support_messages WHERE ticket_id = ?`).run(guestTicket.id);
    db.prepare(`DELETE FROM support_tickets WHERE id = ?`).run(guestTicket.id);
  })();
}

function evaluateSupportWaitNotices() {
  const rows = db
    .prepare(
      `SELECT id, agent_requested_at FROM support_tickets
       WHERE status = 'agent_requested'
         AND COALESCE(agent_replied, 0) = 0
         AND wait_notice_sent = 0
         AND agent_requested_at IS NOT NULL`
    )
    .all() as Array<{ id: number; agent_requested_at: string }>;

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  for (const t of rows) {
    const reqMs = Date.parse(t.agent_requested_at);
    if (!Number.isFinite(reqMs) || nowMs - reqMs < AGENT_WAIT_MS) continue;

    const agentMsgAfter = db
      .prepare(
        `SELECT 1 AS found FROM support_messages WHERE ticket_id = ? AND sender_type = 'agent' AND created_at >= ? LIMIT 1`
      )
      .get(t.id, t.agent_requested_at);
    if (agentMsgAfter) continue;

    const upd = db
      .prepare(
        `UPDATE support_tickets
         SET wait_notice_sent = 1, unread_for_member = unread_for_member + 1, updated_at = ?
         WHERE id = ? AND status = 'agent_requested' AND COALESCE(agent_replied, 0) = 0 AND wait_notice_sent = 0`
      )
      .run(nowIso, t.id);

    if (upd.changes > 0) {
      db.prepare(
        `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, is_unanswered_by_ai, created_at)
         VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, 0, ?)`
      ).run(t.id, withSupportFooter(AGENT_BUSY_AUTO_REPLY_BN), nowIso);
    }
  }
}

function getSupportQueueMeta(ticketId: number): { queuePosition: number | null; totalWaiting: number } {
  const waiting = db
    .prepare(
      `SELECT id FROM support_tickets
       WHERE status = 'agent_requested' AND ai_paused = 0
       ORDER BY COALESCE(agent_requested_at, created_at) ASC, id ASC`
    )
    .all() as Array<{ id: number }>;
  const idx = waiting.findIndex((w) => w.id === ticketId);
  return {
    queuePosition: idx >= 0 ? idx + 1 : null,
    totalWaiting: waiting.length,
  };
}

// ============================================================================
// PUBLIC & AUTH ROUTES
// ============================================================================

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'FRUVELLA', timestamp: new Date().toISOString() });
});

function recomputeProductSortOrders() {
  const active = db
    .prepare(`SELECT id FROM products WHERE is_active = 1 ORDER BY price ASC, id ASC`)
    .all() as Array<{ id: number }>;
  const upd = db.prepare(`UPDATE products SET sort_order = ? WHERE id = ?`);
  active.forEach((row, idx) => {
    upd.run(idx + 1, row.id);
  });
  db.prepare(`UPDATE products SET sort_order = 9999 WHERE is_active != 1`).run();
}

let _configLiveCache: { ts: number; payload: any } | null = null;
const CONFIG_LIVE_CACHE_TTL_MS = 30_000;
let _serverProductCatalogCache: {
  ts: number;
  data: { summary: string; count: number; minPrice?: number; maxPrice?: number };
} | null = null;
let _serverGlobalNoticesCache: { ts: number; data: LiveGlobalNotice[] } | null = null;
let _serverAiSettingsCache: { ts: number; data: ReturnType<typeof computeLiveAiSettingsPayload> } | null = null;
const SERVER_AI_CACHE_TTL_MS = 0;

function invalidateConfigLiveCache() {
  _configLiveCache = null;
  _serverProductCatalogCache = null;
  _serverGlobalNoticesCache = null;
  _serverAiSettingsCache = null;
}

app.use((req, _res, next) => {
  if (
    req.method !== 'GET' &&
    req.path.startsWith('/api/admin/') &&
    !req.path.includes('/support') &&
    !req.path.includes('/backup')
  ) {
    invalidateConfigLiveCache();
  }
  next();
});

app.get('/api/config/live', (_req, res) => {
  if (_configLiveCache && Date.now() - _configLiveCache.ts < CONFIG_LIVE_CACHE_TTL_MS) {
    res.setHeader('Cache-Control', 'public, max-age=15');
    return res.json(_configLiveCache.payload);
  }
  const settings = sanitizePublicSettings(getAllSettings());
  const products = db
    .prepare(`SELECT * FROM products WHERE is_active = 1 ORDER BY price ASC, sort_order ASC, id ASC`)
    .all();
  const globalNotices = db
    .prepare(`SELECT * FROM notifications WHERE user_id IS NULL ORDER BY id DESC LIMIT 10`)
    .all();

  const payload = {
    configVersion: settings.config_version || '1',
    settings,
    products,
    globalNotices,
  };
  _configLiveCache = { ts: Date.now(), payload };
  res.setHeader('Cache-Control', 'public, max-age=15');
  res.json(payload);
});


function resolveValidReferralCode(rawCode: string): {
  valid: boolean;
  isAdminCode?: boolean;
  code?: string;
  adminCodeRow?: any;
  referrer?: any;
  reason?: string;
} {
  const clean = String(rawCode || '').trim();
  if (!clean) {
    return { valid: false, reason: 'রেফার কোড দেওয়া বাধ্যতামূলক।' };
  }

  const nowIso = new Date().toISOString();
  const admRow = db
    .prepare(`SELECT * FROM admin_referral_codes WHERE UPPER(code) = UPPER(?)`)
    .get(clean) as any;

  if (admRow) {
    if (admRow.revoked_at || admRow.is_active !== 1) {
      return { valid: false, reason: 'এই রেফার কোডটি বাতিল বা বন্ধ করা হয়েছে।' };
    }
    if (admRow.expires_at && admRow.expires_at <= nowIso) {
      return { valid: false, reason: 'এই রেফার কোডটির মেয়াদ শেষ হয়ে গেছে।' };
    }
    if (admRow.max_uses !== null && admRow.max_uses !== undefined && Number(admRow.used_count) >= Number(admRow.max_uses)) {
      return { valid: false, reason: 'এই রেফার কোডটির ব্যবহারের সর্বোচ্চ সীমা পূর্ণ হয়েছে।' };
    }
    return { valid: true, isAdminCode: true, code: admRow.code, adminCodeRow: admRow };
  }

  // Fallback check legacy primary admin_referral_code setting if not yet in table
  const legacyAdminRef = getSetting('admin_referral_code', '');
  if (legacyAdminRef && clean.toUpperCase() === legacyAdminRef.toUpperCase()) {
    // Only allow if no table row blocked it (already checked above!)
    return { valid: true, isAdminCode: true, code: legacyAdminRef.toUpperCase() };
  }

  const refUser = db
    .prepare(
      `SELECT id, name, phone, member_code, status, referral_code, wallet_balance, referral_bonus_total
       FROM users WHERE (UPPER(referral_code) = UPPER(?) OR UPPER(member_code) = UPPER(?))`
    )
    .get(clean, clean) as any;

  if (refUser) {
    if (refUser.status && refUser.status !== 'active') {
      return { valid: false, reason: 'এই রেফার কোডটি বর্তমানে স্থগিত রয়েছে।' };
    }
    return {
      valid: true,
      isAdminCode: false,
      code: refUser.referral_code || refUser.member_code,
      referrer: refUser,
    };
  }

  return { valid: false, reason: 'প্রদত্ত রেফার কোডটি সঠিক নয়।' };
}

function getActiveAdminReferralCodes(aiOnly = false): Array<any> {
  const nowIso = new Date().toISOString();
  const rows = db
    .prepare(
      `SELECT * FROM admin_referral_codes
       WHERE is_active = 1
         AND revoked_at IS NULL
         AND (expires_at IS NULL OR expires_at > ?)
         AND (max_uses IS NULL OR used_count < max_uses)
         ${aiOnly ? 'AND allow_ai_share = 1' : ''}
       ORDER BY id DESC`
    )
    .all(nowIso) as Array<any>;
  return rows;
}

app.get('/api/auth/referral-preview/:code', (req, res) => {
  const code = String(req.params.code || '').trim();
  if (!code) return res.json({ valid: false });
  const resolved = resolveValidReferralCode(code);
  if (!resolved.valid) {
    return res.json({ valid: false, reason: resolved.reason || 'সঠিক রেফার কোড নয়।' });
  }
  return res.json({
    valid: true,
    referrerName: resolved.isAdminCode ? 'অফিসিয়াল রেফারেল' : resolved.referrer?.name || 'সদস্য',
  });
});

// SMS OTP is permanently disabled per security rules.
app.post('/api/otp/request', (_req, res) => {
  return res.status(403).json({
    error: 'SMS OTP সম্পূর্ণ বন্ধ রয়েছে। পাসওয়ার্ড রিসেটের জন্য অনুমোদিত অ্যাডমিনের দেওয়া একবারের OTP ব্যবহার করুন।',
  });
});

function normalizeNameForCompare(name: unknown): string {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function getOtpBlockStatus(limitKey: string): {
  blocked: boolean;
  blockedUntil: string | null;
  remainingMinutes: number;
  error?: string;
} {
  const key = String(limitKey || '').trim();
  if (!key) return { blocked: false, blockedUntil: null, remainingMinutes: 0 };
  const row = db
    .prepare(`SELECT consecutive_failures, blocked_until FROM otp_rate_limits WHERE limit_key = ?`)
    .get(key) as { consecutive_failures: number; blocked_until: string | null } | undefined;
  if (!row || !row.blocked_until) {
    return { blocked: false, blockedUntil: null, remainingMinutes: 0 };
  }
  const blockedUntilMs = new Date(row.blocked_until).getTime();
  if (Number.isFinite(blockedUntilMs) && blockedUntilMs > Date.now()) {
    const remainingMinutes = Math.max(1, Math.ceil((blockedUntilMs - Date.now()) / 60000));
    return {
      blocked: true,
      blockedUntil: row.blocked_until,
      remainingMinutes,
      error: `পরপর ৩ বার ভুল OTP দেওয়ায় ১০ মিনিটের জন্য OTP ব্লক করা হয়েছে। অনুগ্রহ করে প্রায় ${remainingMinutes} মিনিট পর আবার চেষ্টা করুন।`,
    };
  }
  db.prepare(
    `UPDATE otp_rate_limits SET consecutive_failures = 0, blocked_until = NULL, updated_at = ? WHERE limit_key = ?`
  ).run(new Date().toISOString(), key);
  return { blocked: false, blockedUntil: null, remainingMinutes: 0 };
}

function recordOtpFailureAttempt(limitKey: string): {
  consecutiveFailures: number;
  remainingAttempts: number;
  blocked: boolean;
  blockedUntil: string | null;
} {
  const key = String(limitKey || '').trim();
  const nowIso = new Date().toISOString();
  const existing = db
    .prepare(`SELECT consecutive_failures, blocked_until FROM otp_rate_limits WHERE limit_key = ?`)
    .get(key) as { consecutive_failures: number; blocked_until: string | null } | undefined;
  const expiredBlock =
    existing?.blocked_until && new Date(existing.blocked_until).getTime() <= Date.now();
  const nextFailures = (expiredBlock ? 0 : Number(existing?.consecutive_failures || 0)) + 1;
  const blocked = nextFailures >= 3;
  const blockedUntil = blocked ? new Date(Date.now() + 10 * 60 * 1000).toISOString() : null;
  db.prepare(
    `INSERT INTO otp_rate_limits (limit_key, consecutive_failures, blocked_until, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(limit_key) DO UPDATE SET
       consecutive_failures = excluded.consecutive_failures,
       blocked_until = excluded.blocked_until,
       updated_at = excluded.updated_at`
  ).run(key, nextFailures, blockedUntil, nowIso);
  return {
    consecutiveFailures: nextFailures,
    remainingAttempts: Math.max(0, 3 - nextFailures),
    blocked,
    blockedUntil,
  };
}

function clearOtpRateLimit(limitKey: string) {
  const key = String(limitKey || '').trim();
  if (!key) return;
  db.prepare(`DELETE FROM otp_rate_limits WHERE limit_key = ?`).run(key);
}

const AUTH_LOGIN_MAX_ATTEMPTS = 5;
const AUTH_LOGIN_LOCK_MS = 10 * 60 * 1000;

function checkAuthRateLimit(limitKey: string): {
  blocked: boolean;
  blockedUntil: string | null;
  remainingMinutes: number;
  error?: string;
} {
  const key = String(limitKey || '').trim();
  if (!key) return { blocked: false, blockedUntil: null, remainingMinutes: 0 };
  const row = db
    .prepare(`SELECT consecutive_failures, blocked_until FROM otp_rate_limits WHERE limit_key = ?`)
    .get(key) as { consecutive_failures: number; blocked_until: string | null } | undefined;
  if (!row || !row.blocked_until) {
    return { blocked: false, blockedUntil: null, remainingMinutes: 0 };
  }
  const blockedUntilMs = new Date(row.blocked_until).getTime();
  if (Number.isFinite(blockedUntilMs) && blockedUntilMs > Date.now()) {
    const remainingMinutes = Math.max(1, Math.ceil((blockedUntilMs - Date.now()) / 60000));
    return {
      blocked: true,
      blockedUntil: row.blocked_until,
      remainingMinutes,
      error: `পরপর ৫ বার ভুল তথ্য দেওয়ায় ১০ মিনিটের জন্য লগইন সাময়িকভাবে লক করা হয়েছে। অনুগ্রহ করে প্রায় ${remainingMinutes} মিনিট পর আবার চেষ্টা করুন।`,
    };
  }
  db.prepare(
    `UPDATE otp_rate_limits SET consecutive_failures = 0, blocked_until = NULL, updated_at = ? WHERE limit_key = ?`
  ).run(new Date().toISOString(), key);
  return { blocked: false, blockedUntil: null, remainingMinutes: 0 };
}

function recordAuthFailureAttempt(limitKey: string): {
  consecutiveFailures: number;
  remainingAttempts: number;
  blocked: boolean;
  blockedUntil: string | null;
} {
  const key = String(limitKey || '').trim();
  const nowIso = new Date().toISOString();
  const existing = db
    .prepare(`SELECT consecutive_failures, blocked_until FROM otp_rate_limits WHERE limit_key = ?`)
    .get(key) as { consecutive_failures: number; blocked_until: string | null } | undefined;
  const expiredBlock =
    existing?.blocked_until && new Date(existing.blocked_until).getTime() <= Date.now();
  const nextFailures = (expiredBlock ? 0 : Number(existing?.consecutive_failures || 0)) + 1;
  const blocked = nextFailures >= AUTH_LOGIN_MAX_ATTEMPTS;
  const blockedUntil = blocked ? new Date(Date.now() + AUTH_LOGIN_LOCK_MS).toISOString() : null;
  db.prepare(
    `INSERT INTO otp_rate_limits (limit_key, consecutive_failures, blocked_until, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(limit_key) DO UPDATE SET
       consecutive_failures = excluded.consecutive_failures,
       blocked_until = excluded.blocked_until,
       updated_at = excluded.updated_at`
  ).run(key, nextFailures, blockedUntil, nowIso);
  return {
    consecutiveFailures: nextFailures,
    remainingAttempts: Math.max(0, AUTH_LOGIN_MAX_ATTEMPTS - nextFailures),
    blocked,
    blockedUntil,
  };
}

function resolveConfiguredLoginBonusAmountServer(): number {
  const rawEnabled = getSetting('login_bonus_enabled', 'false');
  const enabled = ['true', '1', 'yes', 'on'].includes(String(rawEnabled ?? '').trim().toLowerCase());
  if (!enabled) return 0;
  const rawAmt = getSetting('login_bonus_amount', '0');
  const amt = Number(rawAmt);
  if (!Number.isFinite(amt) || amt <= 0) return 0;
  return Math.round(amt * 100) / 100;
}

function getConfiguredAdminFirestoreDb() {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const projectId = String(parsed?.projectId || '').trim();
    const databaseId = String(parsed?.firestoreDatabaseId || '').trim();
    if (!projectId || projectId === 'remixed-project-id') return null;
    const fbApp = getApps().length ? getApp() : initializeApp({ projectId });
    return databaseId && databaseId !== '(default)'
      ? getAdminFirestore(fbApp, databaseId)
      : getAdminFirestore(fbApp);
  } catch {
    return null;
  }
}

function toFirestoreRestFieldValue(val: unknown): Record<string, any> | null {
  if (val === undefined) return null;
  if (val === null) return { nullValue: null };
  if (typeof val === 'string') return { stringValue: val };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return null;
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  return null;
}

async function saveSupportMessageViaFirestoreRest(opts: {
  ticketId: string;
  msgId: string;
  senderType: 'ai' | 'system';
  senderName: string;
  content: string;
  actionType?: string | null;
  navTarget?: string | null;
  unanswered?: number;
  createdAtIso: string;
  firebaseIdToken: string;
}): Promise<string | null> {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return null;
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const projectId = String(parsed?.projectId || '').trim();
    const databaseId = String(parsed?.firestoreDatabaseId || '(default)').trim() || '(default)';
    if (!projectId || projectId === 'remixed-project-id') return null;

    const createUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
      projectId
    )}/databases/${encodeURIComponent(
      databaseId
    )}/documents/support_tickets/${encodeURIComponent(
      opts.ticketId
    )}/messages?documentId=${encodeURIComponent(opts.msgId)}`;

    const rawFields: Record<string, unknown> = {
      id: Date.now(),
      doc_id: opts.msgId,
      ticket_id: 1,
      sender_type: opts.senderType,
      sender_name: String(
        opts.senderName || (opts.senderType === 'system' ? 'সিস্টেম' : 'FRUVELLA AI সহায়ক')
      ).slice(0, 80),
      content: String(opts.content || '').slice(0, 4000),
      ...(opts.actionType ? { action_type: String(opts.actionType).slice(0, 64) } : {}),
      ...(opts.navTarget ? { nav_target: String(opts.navTarget).slice(0, 64) } : {}),
      is_unanswered_by_ai: Number(opts.unanswered || 0),
      is_archived: 0,
      is_hidden: 0,
      created_at: opts.createdAtIso,
      createdAt: opts.createdAtIso,
    };

    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(rawFields)) {
      if (k === 'createdAt') {
        fields[k] = { timestampValue: opts.createdAtIso };
        continue;
      }
      const encoded = toFirestoreRestFieldValue(v);
      if (encoded) fields[k] = encoded;
    }

    const resp = await fetch(createUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${opts.firebaseIdToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ fields }),
      signal: AbortSignal.timeout(4000),
    });

    if (resp.ok || resp.status === 409) {
      return opts.msgId;
    }
    const errText = await resp.text().catch(() => '');
    console.warn('[support-rest-persist] failed:', resp.status, errText.slice(0, 140));
    return null;
  } catch (err) {
    console.warn('[support-rest-persist] error:', (err as any)?.message || err);
    return null;
  }
}

async function saveTrustedSupportMessageToFirestore(opts: {
  ticketId: string;
  msgId: string;
  senderType: 'ai' | 'system';
  senderName: string;
  content: string;
  actionType?: string | null;
  navTarget?: string | null;
  unanswered?: number;
  guestToken?: string | null;
  createdAtIso?: string;
  firebaseIdToken?: string | null;
}): Promise<string | null> {
  const safeTicketId = String(opts.ticketId || '').trim();
  const safeMsgId = String(opts.msgId || `msg_${Date.now()}_${opts.senderType}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 120);
  if (!safeTicketId || !safeMsgId) return null;
  const nowIso = opts.createdAtIso || new Date().toISOString();

  const admDb = getConfiguredAdminFirestoreDb();
  if (admDb) {
    const msgRef = admDb
      .collection('support_tickets')
      .doc(safeTicketId)
      .collection('messages')
      .doc(safeMsgId);
    try {
      const existingSnap = await msgRef.get().catch(() => null);
      const preserveExistingModeration = Boolean(existingSnap && existingSnap.exists);
      await msgRef.set(
        {
          id: preserveExistingModeration ? Number(existingSnap?.data()?.id || Date.now()) : Date.now(),
          doc_id: safeMsgId,
          ticket_id: 1,
          sender_type: opts.senderType,
          sender_name: String(opts.senderName || (opts.senderType === 'system' ? 'সিস্টেম' : 'FRUVELLA AI সহায়ক')).slice(0, 80),
          content: String(opts.content || '').slice(0, 4000),
          ...(opts.actionType ? { action_type: String(opts.actionType).slice(0, 64) } : {}),
          ...(opts.navTarget ? { nav_target: String(opts.navTarget).slice(0, 64) } : {}),
          ...(opts.guestToken ? { guest_token: String(opts.guestToken).slice(0, 128) } : {}),
          is_unanswered_by_ai: Number(opts.unanswered || 0),
          ...(preserveExistingModeration ? {} : { is_archived: 0, is_hidden: 0 }),
          created_at: preserveExistingModeration
            ? String(existingSnap?.data()?.created_at || nowIso)
            : nowIso,
          ...(preserveExistingModeration ? {} : { createdAt: FieldValue.serverTimestamp() }),
        },
        { merge: true }
      );
      await admDb
        .collection('support_tickets')
        .doc(safeTicketId)
        .update({
          updated_at: nowIso,
          updatedAt: FieldValue.serverTimestamp(),
        })
        .catch(() => {});
      return safeMsgId;
    } catch (err) {
      console.warn('[support-admin-persist] failed:', (err as any)?.message || err);
    }
  }

  if (opts.firebaseIdToken && !opts.guestToken && safeTicketId.startsWith('tkt_mem_')) {
    return saveSupportMessageViaFirestoreRest({
      ticketId: safeTicketId,
      msgId: safeMsgId,
      senderType: opts.senderType,
      senderName: opts.senderName,
      content: opts.content,
      actionType: opts.actionType,
      navTarget: opts.navTarget,
      unanswered: opts.unanswered,
      createdAtIso: nowIso,
      firebaseIdToken: opts.firebaseIdToken,
    });
  }
  return null;
}

function issueSingleUseOtp(opts: {
  userId: number;
  phone: string;
  purpose: 'payment_account_change' | 'password_change' | 'admin_password_reset';
  expiryMinutes?: number;
  issuedByAdminId?: number | null;
  approvalStatus?: 'admin_issued' | 'ai_issued';
}):
  | { otpId: number; otpCode: string; expiresAt: string; expiryMinutes: number; blockedError?: undefined }
  | { blockedError: string } {
  const blockStatus = getOtpBlockStatus(opts.phone);
  if (blockStatus.blocked && blockStatus.error) {
    return { blockedError: blockStatus.error };
  }

  // Strict mandatory expiry rules:
  // Post-login password change & bKash/Nagad change => 2 minutes
  // Pre-login Forgot Password (Admin-only) => 3 minutes
  const ttlMin = opts.purpose === 'admin_password_reset' ? 3 : 2;
  const now = new Date();
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + ttlMin * 60 * 1000).toISOString();
  const otpCode = String(crypto.randomInt(100000, 1000000));

  const revokePurposes =
    opts.purpose === 'payment_account_change'
      ? ['payment_account_change']
      : opts.purpose === 'password_change'
      ? ['password_change']
      : ['admin_password_reset'];

  db.prepare(
    `UPDATE otps SET revoked_at = ?
     WHERE user_id = ? AND purpose IN (${revokePurposes.map(() => '?').join(',')})
       AND used_at IS NULL AND revoked_at IS NULL`
  ).run(nowIso, opts.userId, ...revokePurposes);

  const info = db
    .prepare(
      `INSERT INTO otps (user_id, phone, purpose, code_hash, expires_at, failed_attempts, max_attempts, issued_by_admin_id, admin_approval_status, approved_by, created_at)
       VALUES (?, ?, ?, ?, ?, 0, 3, ?, ?, ?, ?)`
    )
    .run(
      opts.userId,
      opts.phone,
      opts.purpose,
      hashOtp(otpCode),
      expiresAt,
      opts.issuedByAdminId ?? 0,
      opts.approvalStatus || 'admin_issued',
      opts.issuedByAdminId ?? 0,
      nowIso
    );

  return {
    otpId: Number(info.lastInsertRowid),
    otpCode,
    expiresAt,
    expiryMinutes: ttlMin,
  };
}

function verifyAndConsumeSingleUseOtp(
  userId: number,
  rawOtpCode: string,
  allowedPurposes: Array<'payment_account_change' | 'password_change' | 'admin_password_reset'>
): { ok: true; otpId: number } | { ok: false; status: number; error: string } {
  const userRow = db.prepare(`SELECT id, phone FROM users WHERE id = ?`).get(userId) as
    | { id: number; phone: string }
    | undefined;
  if (!userRow || !userRow.phone) {
    return { ok: false, status: 404, error: 'সদস্য অ্যাকাউন্ট পাওয়া যায়নি।' };
  }

  const blockStatus = getOtpBlockStatus(userRow.phone);
  if (blockStatus.blocked) {
    return {
      ok: false,
      status: 429,
      error: blockStatus.error || '১০ মিনিটের জন্য OTP ব্লক করা হয়েছে।',
    };
  }

  const otpCode = String(rawOtpCode || '').trim();
  if (!/^\d{6}$/.test(otpCode)) {
    return {
      ok: false,
      status: 400,
      error: 'অ্যাডমিন বা AI থেকে প্রাপ্ত ৬ সংখ্যার সঠিক OTP কোড লিখুন।',
    };
  }

  const placeholders = allowedPurposes.map(() => '?').join(',');
  const otpRow = db
    .prepare(
      `SELECT * FROM otps
       WHERE user_id = ? AND phone = ? AND purpose IN (${placeholders})
       ORDER BY id DESC LIMIT 1`
    )
    .get(userId, userRow.phone, ...allowedPurposes) as any;

  const expectedMin = allowedPurposes.includes('admin_password_reset') && allowedPurposes.length === 1 ? 3 : 2;
  if (!otpRow) {
    return {
      ok: false,
      status: 400,
      error: `আপনার এই অ্যাকাউন্টের জন্য কোনো সক্রিয় OTP পাওয়া যায়নি। ${expectedMin} মিনিটের একবারের OTP গ্রহণ করুন।`,
    };
  }
  if (otpRow.revoked_at) {
    return {
      ok: false,
      status: 400,
      error: 'এই OTP কোডটি বাতিল হয়ে গেছে। নতুন OTP গ্রহণ করুন।',
    };
  }
  if (otpRow.used_at) {
    return {
      ok: false,
      status: 400,
      error: 'এই OTP কোডটি ইতিমধ্যে একবার ব্যবহৃত হয়েছে—পুনরায় ব্যবহার করা যাবে না। নতুন OTP গ্রহণ করুন।',
    };
  }
  if (new Date(otpRow.expires_at).getTime() <= Date.now()) {
    return {
      ok: false,
      status: 400,
      error: `OTP-এর ${expectedMin} মিনিটের সময়সীমা শেষ হয়ে গেছে। অনুগ্রহ করে নতুন OTP গ্রহণ করুন।`,
    };
  }
  const maxAttempts = Number(otpRow.max_attempts || 3);
  if (Number(otpRow.failed_attempts || 0) >= maxAttempts) {
    return {
      ok: false,
      status: 429,
      error: 'পরপর ৩ বার ভুল OTP দেওয়ায় এই কোডটি বাতিল হয়েছে। ১০ মিনিট পর নতুন OTP নিন।',
    };
  }

  if (!verifyOtpHash(otpCode, otpRow.code_hash)) {
    const nextAttempts = Number(otpRow.failed_attempts || 0) + 1;
    const nowIso = new Date().toISOString();
    const rate = recordOtpFailureAttempt(userRow.phone);
    if (nextAttempts >= maxAttempts || rate.blocked) {
      db.prepare(`UPDATE otps SET failed_attempts = ?, revoked_at = ? WHERE id = ?`).run(
        nextAttempts,
        nowIso,
        otpRow.id
      );
      return {
        ok: false,
        status: 429,
        error: 'পরপর ৩ বার ভুল OTP দেওয়ায় ১০ মিনিটের জন্য OTP ব্লক করা হয়েছে। অনুগ্রহ করে ১০ মিনিট পর আবার চেষ্টা করুন।',
      };
    }
    db.prepare(`UPDATE otps SET failed_attempts = ? WHERE id = ?`).run(nextAttempts, otpRow.id);
    const remaining = Math.min(Math.max(0, maxAttempts - nextAttempts), rate.remainingAttempts);
    return {
      ok: false,
      status: 400,
      error: `ভুল OTP কোড দিয়েছেন। আর ${remaining} বার চেষ্টা করতে পারবেন (৩ বার ভুল হলে ১০ মিনিট ব্লক হবে)।`,
    };
  }

  const nowIso = new Date().toISOString();
  const consume = db
    .prepare(`UPDATE otps SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL`)
    .run(nowIso, otpRow.id);

  if (consume.changes === 0) {
    return {
      ok: false,
      status: 409,
      error: 'এই OTP কোডটি ইতিমধ্যে ব্যবহৃত হয়েছে। নতুন OTP গ্রহণ করুন।',
    };
  }

  clearOtpRateLimit(userRow.phone);
  return { ok: true, otpId: Number(otpRow.id) };
}

function getResetSecret(): string {
  return process.env.SESSION_SECRET || getSetting('persisted_session_secret', '') || 'fruvella-reset-key';
}

function signResetToken(userId: number, otpId: number): string {
  const payload = { userId, otpId, exp: Date.now() + 10 * 60 * 1000 };
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getResetSecret()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifyResetToken(token: string): { userId: number; otpId: number } | null {
  try {
    const [data, sig] = String(token || '').split('.');
    if (!data || !sig) return null;
    const expected = crypto.createHmac('sha256', getResetSecret()).update(data).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!parsed?.exp || parsed.exp < Date.now()) return null;
    return { userId: Number(parsed.userId), otpId: Number(parsed.otpId) };
  } catch {
    return null;
  }
}

function parsePhoneFromFirebaseEmail(email?: string): string | null {
  if (!email) return null;
  const m = String(email).trim().toLowerCase().match(/^member\.(01\d{9})(?:\.[a-z0-9]+)?@auth\.fruvella\.app$/);
  return m ? m[1] : null;
}

function isMemberMarkedDeleted(
  uid?: string | null,
  phone?: string | null,
  profileCreatedAt?: string | null
): boolean {
  try {
    const cleanUid = typeof uid === 'string' ? uid.trim() : '';
    if (cleanUid) {
      const byUid = db
        .prepare(`SELECT id FROM deleted_members WHERE firebase_uid = ? LIMIT 1`)
        .get(cleanUid);
      if (byUid) return true;
    }

    const cleanPhone = phone ? normalizeBdPhone(phone) || String(phone).trim() : '';
    if (cleanPhone) {
      const byPhone = db
        .prepare(`SELECT firebase_uid, deleted_at FROM deleted_members WHERE phone = ? ORDER BY id DESC LIMIT 1`)
        .get(cleanPhone) as { firebase_uid?: string | null; deleted_at?: string | null } | undefined;
      if (byPhone) {
        if (cleanUid && byPhone.firebase_uid && String(byPhone.firebase_uid) === cleanUid) {
          return true;
        }
        // If a brand-new UID is registering/logging in cleanly, allow when timestamp is strictly after deletion or UID differs & profile isn't stale
        if (cleanUid && byPhone.firebase_uid && String(byPhone.firebase_uid) !== cleanUid && !profileCreatedAt) {
          return false;
        }
        if (!profileCreatedAt) {
          return true;
        }
        if (!byPhone.deleted_at) {
          return true;
        }
        const createdMs = Date.parse(String(profileCreatedAt));
        const deletedMs = Date.parse(String(byPhone.deleted_at));
        if (!Number.isFinite(createdMs) || !Number.isFinite(deletedMs)) {
          if (String(profileCreatedAt) <= String(byPhone.deleted_at)) return true;
        } else if (createdMs < deletedMs) {
          return true;
        }
      }
    }
  } catch {
    // ignore read errors on startup
  }
  return false;
}

function rehydrateMemberFromFirestore(opts: {
  uid: string;
  phone: string;
  passwordForHash?: string;
  firestoreProfile?: any;
  firestoreOrders?: any[];
}): any | null {
  const { uid, phone, passwordForHash, firestoreProfile, firestoreOrders } = opts;
  if (!uid || !phone) return null;
  const fp = firestoreProfile && typeof firestoreProfile === 'object' ? firestoreProfile : null;
  if (fp && fp.uid && String(fp.uid) !== uid) return null;

  // NEVER restore a deleted member account (uid or pre-deletion phone snapshot)
  if (isMemberMarkedDeleted(uid, phone, typeof fp?.created_at === 'string' ? fp.created_at : null)) {
    return null;
  }

  const existingByUid = db.prepare(`SELECT * FROM users WHERE firebase_uid = ?`).get(uid) as any;
  if (existingByUid) return existingByUid;
  const existingByPhone = db.prepare(`SELECT * FROM users WHERE phone = ?`).get(phone) as any;
  if (existingByPhone) {
    if (existingByPhone.firebase_uid && String(existingByPhone.firebase_uid) !== uid) {
      return null;
    }
    if (!existingByPhone.firebase_uid) {
      db.prepare(`UPDATE users SET firebase_uid = ? WHERE id = ?`).run(uid, existingByPhone.id);
    }
    return db.prepare(`SELECT * FROM users WHERE id = ?`).get(existingByPhone.id);
  }

  if (!fp) return null;

  const now = new Date().toISOString();
  let safeMemberCode =
    typeof fp.member_code === 'string' && fp.member_code.trim().length >= 3
      ? fp.member_code.trim().slice(0, 32)
      : generateMemberCode();
  while (db.prepare(`SELECT id FROM users WHERE member_code = ?`).get(safeMemberCode)) {
    safeMemberCode = generateMemberCode();
  }
  const safeName =
    typeof fp.name === 'string' && fp.name.trim().length >= 2
      ? fp.name.trim().slice(0, 120)
      : `সদস্য ${phone.slice(-4)}`;
  let safeReferralCode =
    typeof fp.referral_code === 'string' && fp.referral_code.trim().length >= 3
      ? fp.referral_code.trim().slice(0, 32)
      : generateReferralCode();
  while (db.prepare(`SELECT id FROM users WHERE referral_code = ?`).get(safeReferralCode)) {
    safeReferralCode = generateReferralCode();
  }

  const safeStatus = fp.status === 'suspended' ? 'suspended' : 'active';
  const safeReason = typeof fp.suspension_reason === 'string' ? fp.suspension_reason.slice(0, 300) : null;
  const safeRefByCode = typeof fp.referred_by_code === 'string' ? fp.referred_by_code.slice(0, 32) : null;
  const safeLegacyId = typeof fp.legacy_member_id === 'string' ? fp.legacy_member_id.slice(0, 64) : null;
  const passwordHash = hashPassword(passwordForHash || crypto.randomBytes(24).toString('hex'));

  const trx = db.transaction(() => {
    const info = db
      .prepare(
        `INSERT INTO users (
          firebase_uid, member_code, name, phone, password_hash, role, status, suspension_reason,
          referral_code, referred_by_admin, referred_by_code,
          wallet_balance, topup_wallet_balance, pending_amount, received_amount,
          referral_bonus_total, product_bonus_total, is_migrated, legacy_member_id, migration_verified,
          login_bonus_awarded, created_at
        ) VALUES (?, ?, ?, ?, ?, 'member', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        uid,
        safeMemberCode,
        safeName,
        phone,
        passwordHash,
        safeStatus,
        safeReason,
        safeReferralCode,
        fp.referred_by_admin ? 1 : 0,
        safeRefByCode,
        Math.max(0, Number(fp.wallet_balance || 0)),
        Math.max(0, Number(fp.topup_wallet_balance || 0)),
        Math.max(0, Number(fp.pending_amount || 0)),
        Math.max(0, Number(fp.received_amount || 0)),
        Math.max(0, Number(fp.referral_bonus_total || 0)),
        Math.max(0, Number(fp.product_bonus_total || 0)),
        fp.is_migrated ? 1 : 0,
        safeLegacyId,
        fp.migration_verified ? 1 : 0,
        fp.login_bonus_awarded ? 1 : 0,
        typeof fp.created_at === 'string' && fp.created_at ? fp.created_at : now
      );
    const newUserId = Number(info.lastInsertRowid);

    if (Array.isArray(firestoreOrders)) {
      for (const ord of firestoreOrders.slice(0, 50)) {
        if (!ord || !ord.order_number || !ord.product_name_bn) continue;
        const prodRow = db
          .prepare(`SELECT id FROM products WHERE id = ?`)
          .get(Number(ord.product_id || 0)) as { id: number } | undefined;
        if (!prodRow) continue;
        const orderedAt = typeof ord.ordered_at === 'string' ? ord.ordered_at : now;
        const first24 = new Date(Date.parse(orderedAt) + 24 * 3600 * 1000).toISOString();
        const second24 = new Date(Date.parse(orderedAt) + 48 * 3600 * 1000).toISOString();
        db.prepare(
          `INSERT OR IGNORE INTO orders (
            order_number, user_id, product_id, product_name_bn, product_name_en,
            product_price, quantity, total_amount, daily_payout_amount, total_days, days_claimed,
            status, ordered_at, first_24h_ends_at, second_24h_ends_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          String(ord.order_number).slice(0, 48),
          newUserId,
          prodRow.id,
          String(ord.product_name_bn).slice(0, 160),
          String(ord.product_name_bn).slice(0, 160),
          Math.max(0, Number(ord.product_price || 0)),
          Math.max(1, Number(ord.quantity || 1)),
          Math.max(0, Number(ord.total_amount || 0)),
          Math.max(0, Number(ord.daily_payout_amount || 0)),
          Math.max(1, Number(ord.total_days || 1)),
          Math.max(0, Number(ord.days_claimed || 0)),
          String(ord.status || 'waiting_24h'),
          orderedAt,
          first24,
          second24
        );
      }
    }

    return newUserId;
  });

  const newId = trx();
  return db.prepare(`SELECT * FROM users WHERE id = ?`).get(newId);
}

function buildServerProductCatalogStats(): {
  summary: string;
  count: number;
  minPrice?: number;
  maxPrice?: number;
} {
  if (_serverProductCatalogCache && Date.now() - _serverProductCatalogCache.ts < SERVER_AI_CACHE_TTL_MS) {
    return _serverProductCatalogCache.data;
  }
  try {
    const rows = db
      .prepare(
        `SELECT name_bn, price, daily_return, cycle_days, total_return,
                stock_qty, availability_status, max_per_user, invite_bonus, upload_bonus, description_bn
         FROM products
         WHERE is_active = 1
         ORDER BY price ASC, sort_order ASC, id ASC`
      )
      .all() as Array<{
      name_bn: string;
      price: number;
      daily_return: number;
      cycle_days: number;
      total_return: number;
      stock_qty: number;
      availability_status: string;
      max_per_user: number;
      invite_bonus: number;
      upload_bonus: number;
      description_bn: string;
    }>;
    if (!rows.length) return { summary: 'সক্রিয় পণ্য তালিকা লোড হচ্ছে', count: 0 };
    const prices = rows.map((p) => Number(p.price || 0)).filter((n) => Number.isFinite(n) && n > 0);
    const result = {
      summary: rows.map((p) => formatRichProductSummaryLine(p)).join('\n'),
      count: rows.length,
      minPrice: prices.length > 0 ? Math.min(...prices) : undefined,
      maxPrice: prices.length > 0 ? Math.max(...prices) : undefined,
    };
    _serverProductCatalogCache = { ts: Date.now(), data: result };
    return result;
  } catch {
    return { summary: 'সক্রিয় পণ্য তালিকা লোড হচ্ছে', count: 0 };
  }
}

function buildServerProductsSummary(): string {
  return buildServerProductCatalogStats().summary;
}

const FIRESTORE_SETTINGS_SYNC_ALLOWED_KEYS = [
  'app_announcement',
  'app_download_link',
  'telegram_enabled',
  'telegram_group_link',
  'site_base_url',
  'apk_version',
  'apk_version_code',
  'apk_download_enabled',
  'apk_disable_reason',
  'login_bonus_enabled',
  'login_bonus_amount',
  'referral_bonus_enabled',
  'referral_bonus_amount',
  'product_bonus_amount',
  'referral_tier_b_percent',
  'referral_tier_c_percent',
  'referral_tier_d_percent',
  'referral_tier_b_amount',
  'referral_tier_c_amount',
  'referral_tier_d_amount',
  'referral_min_product_price',
  'referral_require_referrer_product',
  'referral_referrer_min_product_price',
  'referral_bonus_basis',
  'withdraw_fee_percent',
  'withdraw_time_label',
  'min_withdraw',
  'max_withdraw',
  'min_topup',
  'target_days',
  'target_recharge_amount',
  'target_bonus_amount',
  'first_window_hours',
  'second_window_hours',
  'missed_window_policy',
  'topup_enabled',
  'withdraw_enabled',
  'orders_enabled',
  'registration_enabled',
  'weekly_salary_enabled',
  'ai_referral_code_share_enabled',
  'agent_referral_code_share_enabled',
  'support_agent_wait_seconds',
  'support_quick_topics',
  'product_group_names',
  'ai_custom_instructions',
  'live_support_enabled',
  'ai_enabled',
  'config_version',
];

let _lastFirestoreSettingsPullTs = 0;
let _firestoreSettingsPullInFlight: Promise<void> | null = null;
const FIRESTORE_SETTINGS_PULL_COOLDOWN_MS = 30_000;

function readFirestoreRestField(fieldVal: any): string | undefined {
  if (!fieldVal || typeof fieldVal !== 'object') return undefined;
  if ('stringValue' in fieldVal) return String(fieldVal.stringValue ?? '');
  if ('integerValue' in fieldVal) return String(fieldVal.integerValue ?? '');
  if ('doubleValue' in fieldVal) return String(fieldVal.doubleValue ?? '');
  if ('booleanValue' in fieldVal) return fieldVal.booleanValue ? 'true' : 'false';
  if ('arrayValue' in fieldVal && Array.isArray(fieldVal.arrayValue?.values)) {
    const items = fieldVal.arrayValue.values
      .map((item: any) => readFirestoreRestField(item))
      .filter((v: string | undefined): v is string => v !== undefined && v.trim() !== '');
    return JSON.stringify(items);
  }
  return undefined;
}

async function syncSettingsFromFirestoreIfNeeded(force = false): Promise<void> {
  const now = Date.now();
  if (!force && now - _lastFirestoreSettingsPullTs < FIRESTORE_SETTINGS_PULL_COOLDOWN_MS) {
    return;
  }
  const hasWarmPull = _lastFirestoreSettingsPullTs > 0 && !force;
  if (_firestoreSettingsPullInFlight) {
    if (!hasWarmPull) {
      await _firestoreSettingsPullInFlight;
    }
    return;
  }
  _lastFirestoreSettingsPullTs = now;
  const pullPromise = (async () => {
    try {
      const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
      if (!fs.existsSync(cfgPath)) return;
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      if (!cfg?.projectId || !cfg?.firestoreDatabaseId) return;
      const baseDocsUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        String(cfg.projectId)
      )}/databases/${encodeURIComponent(
        String(cfg.firestoreDatabaseId)
      )}/documents/public_config`;

      const fetchDoc = async (docName: string): Promise<Record<string, any> | null> => {
        try {
          const resp = await fetch(`${baseDocsUrl}/${docName}`, {
            method: 'GET',
            signal: AbortSignal.timeout(hasWarmPull ? 2500 : 1200),
          });
          if (!resp.ok) return null;
          const data = (await resp.json().catch(() => null)) as { fields?: Record<string, any> } | null;
          return data?.fields && typeof data.fields === 'object' ? data.fields : null;
        } catch {
          return null;
        }
      };

      const [appFields, payFields, maintFields] = await Promise.all([
        fetchDoc('app_settings'),
        fetchDoc('payment_channels'),
        fetchDoc('maintenance'),
      ]);

      let changed = false;

      if (appFields) {
        const remoteVerStr = readFirestoreRestField(appFields.config_version) || '';
        const localVerStr = getSetting('config_version', '0');
        const remoteVer = Number(remoteVerStr);
        const localVer = Number(localVerStr);
        const shouldApplyAppSettings =
          !(Number.isFinite(remoteVer) && Number.isFinite(localVer) && remoteVer > 0 && remoteVer <= localVer);

        if (shouldApplyAppSettings) {
          for (const key of FIRESTORE_SETTINGS_SYNC_ALLOWED_KEYS) {
            if (!(key in appFields)) continue;
            const parsed = readFirestoreRestField(appFields[key]);
            if (parsed === undefined) continue;
            if (key === 'app_download_link' || key === 'telegram_group_link' || key === 'site_base_url') {
              const cleanUrl = key === 'telegram_group_link' ? normalizeTelegramUrl(parsed) : parsed.trim();
              if (cleanUrl && !/^https?:\/\/\S+$/i.test(cleanUrl)) continue;
              if (getSetting(key, '') !== cleanUrl) {
                setSetting(key, cleanUrl.slice(0, 500));
                changed = true;
              }
              continue;
            }
            if (getSetting(key, '') !== parsed) {
              setSetting(key, parsed);
              changed = true;
            }
          }
        }
      }

      // Strictly sync ONLY enabled/disabled channel flags — NEVER merchant phone numbers
      if (payFields) {
        for (const key of ['bkash_enabled', 'nagad_enabled'] as const) {
          if (!(key in payFields)) continue;
          const parsed = readFirestoreRestField(payFields[key]);
          if (parsed === undefined) continue;
          const norm = parsed === 'false' ? 'false' : 'true';
          if (getSetting(key, 'true') !== norm) {
            setSetting(key, norm);
            changed = true;
          }
        }
      }

      // Always sync maintenance flags even if app_settings.config_version did not bump
      if (maintFields) {
        if ('maintenance_mode' in maintFields) {
          const parsed = readFirestoreRestField(maintFields.maintenance_mode);
          if (parsed !== undefined) {
            const norm = parsed === 'true' ? 'true' : 'false';
            if (getSetting('maintenance_mode', 'false') !== norm) {
              setSetting('maintenance_mode', norm);
              changed = true;
            }
          }
        }
        if ('maintenance_message' in maintFields) {
          const parsed = readFirestoreRestField(maintFields.maintenance_message);
          if (parsed !== undefined && getSetting('maintenance_message', '') !== parsed) {
            setSetting('maintenance_message', parsed.slice(0, 500));
            changed = true;
          }
        }
      }

      if (changed) {
        invalidateConfigLiveCache();
      }
    } catch {
      // Best-effort sync; keep existing SQLite settings if Firestore is unreachable
    }
  })().finally(() => {
    _firestoreSettingsPullInFlight = null;
  });
  _firestoreSettingsPullInFlight = pullPromise;
  // Stale-while-revalidate: never block AI reply after the first sync; keep refreshing in background every 30s
  if (!hasWarmPull) {
    await pullPromise;
  } else {
    void pullPromise;
  }
}

function getPublishedGlobalNoticesForAi(): LiveGlobalNotice[] {
  if (_serverGlobalNoticesCache && Date.now() - _serverGlobalNoticesCache.ts < SERVER_AI_CACHE_TTL_MS) {
    return _serverGlobalNoticesCache.data;
  }
  try {
    const rows = db
      .prepare(
        `SELECT title_bn, body_bn, created_at
         FROM notifications
         WHERE user_id IS NULL
         ORDER BY id DESC
         LIMIT 6`
      )
      .all() as Array<{ title_bn: string; body_bn: string; created_at: string }>;
    const items = rows
      .map((r) => ({
        title: String(r.title_bn || '').trim().slice(0, 120),
        message: String(r.body_bn || '').trim().slice(0, 400),
        createdAt: String(r.created_at || ''),
      }))
      .filter((n) => n.title || n.message);
    _serverGlobalNoticesCache = { ts: Date.now(), data: items };
    return items;
  } catch {
    return [];
  }
}

function sanitizeIncomingGlobalNotices(raw: unknown): LiveGlobalNotice[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 6)
    .map((item: any) => ({
      title: String(item?.title || '').trim().slice(0, 120),
      message: String(item?.message || '').trim().slice(0, 400),
      createdAt: String(item?.createdAt || '').trim().slice(0, 64),
    }))
    .filter((n) => n.title || n.message);
}

function computeLiveAiSettingsPayload(overrideNotices?: LiveGlobalNotice[]) {
  const safeSettings: Record<string, string> = {
    login_bonus_enabled: getSetting('login_bonus_enabled', 'false'),
    login_bonus_amount: getSetting('login_bonus_amount', '0'),
    referral_bonus_enabled: getSetting('referral_bonus_enabled', 'true'),
    referral_bonus_amount: getSetting('referral_bonus_amount', ''),
    product_bonus_amount: getSetting('product_bonus_amount', ''),
    referral_tier_b_percent: getSetting('referral_tier_b_percent', ''),
    referral_tier_c_percent: getSetting('referral_tier_c_percent', ''),
    referral_tier_d_percent: getSetting('referral_tier_d_percent', ''),
    referral_tier_b_amount: getSetting('referral_tier_b_amount', ''),
    referral_tier_c_amount: getSetting('referral_tier_c_amount', ''),
    referral_tier_d_amount: getSetting('referral_tier_d_amount', ''),
    referral_min_product_price: getSetting('referral_min_product_price', ''),
    referral_require_referrer_product: getSetting('referral_require_referrer_product', 'false'),
    referral_referrer_min_product_price: getSetting('referral_referrer_min_product_price', ''),
    referral_bonus_basis: getSetting('referral_bonus_basis', ''),
    target_days: getSetting('target_days', ''),
    target_recharge_amount: getSetting('target_recharge_amount', ''),
    target_bonus_amount: getSetting('target_bonus_amount', ''),
    min_topup: getSetting('min_topup', ''),
    min_withdraw: getSetting('min_withdraw', ''),
    max_withdraw: getSetting('max_withdraw', ''),
    withdraw_fee_percent: getSetting('withdraw_fee_percent', ''),
    withdraw_time_label: getSetting('withdraw_time_label', ''),
    first_window_hours: getSetting('first_window_hours', '24'),
    second_window_hours: getSetting('second_window_hours', '24'),
    missed_window_policy: getSetting('missed_window_policy', ''),
    app_announcement: getSetting('app_announcement', ''),
    app_download_link: getSetting('app_download_link', ''),
    telegram_enabled: getSetting('telegram_enabled', 'false'),
    telegram_group_link: getSetting('telegram_group_link', ''),
    site_base_url: getSetting('site_base_url', ''),
    apk_version: getSetting('apk_version', ''),
    apk_version_code: getSetting('apk_version_code', ''),
    apk_download_enabled: getSetting('apk_download_enabled', 'true'),
    apk_disable_reason: getSetting('apk_disable_reason', ''),
    topup_enabled: getSetting('topup_enabled', 'true'),
    withdraw_enabled: getSetting('withdraw_enabled', 'true'),
    orders_enabled: getSetting('orders_enabled', 'true'),
    registration_enabled: getSetting('registration_enabled', 'true'),
    weekly_salary_enabled: getSetting('weekly_salary_enabled', 'false'),
    ai_enabled: getSetting('ai_enabled', 'true'),
    live_support_enabled: getSetting('live_support_enabled', 'true'),
    ai_referral_code_share_enabled: getSetting('ai_referral_code_share_enabled', 'true'),
    agent_referral_code_share_enabled: getSetting('agent_referral_code_share_enabled', 'true'),
    maintenance_mode: getSetting('maintenance_mode', 'false'),
    maintenance_message: getSetting('maintenance_message', ''),
    bkash_enabled: getSetting('bkash_enabled', 'true'),
    nagad_enabled: getSetting('nagad_enabled', 'true'),
    support_agent_wait_seconds: getSetting('support_agent_wait_seconds', ''),
    support_quick_topics: getSetting('support_quick_topics', ''),
    product_group_names: getSetting('product_group_names', ''),
  };
  const notices =
    Array.isArray(overrideNotices) && overrideNotices.length > 0
      ? overrideNotices
      : getPublishedGlobalNoticesForAi();
  const liveAdminInfo = buildLiveAdminInfoFromSettings(safeSettings, notices);
  return {
    referralBonusAmount: safeSettings.referral_bonus_amount,
    productBonusAmount: safeSettings.product_bonus_amount,
    loginBonusAmount: safeSettings.login_bonus_amount,
    withdrawFeePercent: safeSettings.withdraw_fee_percent,
    withdrawTimeLabel: safeSettings.withdraw_time_label,
    minWithdrawAmount: safeSettings.min_withdraw,
    maxWithdrawAmount: safeSettings.max_withdraw,
    minTopupAmount: safeSettings.min_topup,
    targetDays: safeSettings.target_days,
    targetRechargeAmount: safeSettings.target_recharge_amount,
    targetBonusAmount: safeSettings.target_bonus_amount,
    appAnnouncement: liveAdminInfo.appAnnouncement || '',
    appDownloadLink: safeSettings.app_download_link,
    telegramEnabled: Boolean(liveAdminInfo.telegramEnabled),
    telegramGroupLink: liveAdminInfo.telegramGroupLink || '',
    aiCustomInstructions: getSetting('ai_custom_instructions', ''),
    liveAdminInfo,
  };
}

function buildLiveAiSettingsPayload(overrideNotices?: LiveGlobalNotice[]) {
  if (overrideNotices && overrideNotices.length > 0) {
    return computeLiveAiSettingsPayload(overrideNotices);
  }
  if (_serverAiSettingsCache && Date.now() - _serverAiSettingsCache.ts < SERVER_AI_CACHE_TTL_MS) {
    return _serverAiSettingsCache.data;
  }
  const computed = computeLiveAiSettingsPayload();
  _serverAiSettingsCache = { ts: Date.now(), data: computed };
  return computed;
}

app.get('/api/auth/check-phone/:phone', (req, res) => {
  const phone = normalizeBdPhone(req.params.phone);
  // Security: do not expose whether a phone number is registered to unauthenticated callers
  return res.json({ valid: Boolean(phone) });
});

app.post('/api/auth/register', async (req, res) => {
  if (getSetting('maintenance_mode', 'false') === 'true') {
    return res.status(503).json({
      error: getSetting('maintenance_message', 'সিস্টেম রক্ষণাবেক্ষণ চলছে। কিছুক্ষণ পর চেষ্টা করুন।'),
    });
  }
  if (getSetting('registration_enabled', 'true') !== 'true') {
    return res.status(403).json({
      error: 'বর্তমানে নতুন সদস্য নিবন্ধন সাময়িকভাবে বন্ধ রয়েছে।',
    });
  }
  const { name, phone: rawPhone, password, inviteCode, firebaseIdToken, firebaseAuthEmail } = req.body || {};
  const phone = normalizeBdPhone(rawPhone);
  if (!name || String(name).trim().length < 2) {
    return res.status(400).json({ error: 'অনুগ্রহ করে আপনার সঠিক নাম লিখুন।' });
  }
  if (!phone) {
    return res.status(400).json({ error: 'সঠিক ১১ সংখ্যার মোবাইল নম্বর দিন।' });
  }
  const regCooldownMs = getServerAuthCooldownMs(registerPhoneRate, phone);
  if (regCooldownMs > 0) {
    return res.status(429).json({
      error: `এই নম্বর দিয়ে বারবার নিবন্ধনের চেষ্টা করা হয়েছে। নিরাপত্তার জন্য ${formatServerCooldownBn(regCooldownMs)} পর আবার চেষ্টা করুন।`,
      remainingMs: regCooldownMs,
      retryAfterSec: Math.ceil(regCooldownMs / 1000),
    });
  }
  if (!password || String(password).length < 6) {
    const rec = recordServerAuthFailure(registerPhoneRate, phone);
    if (rec.blockedMs > 0) {
      return res.status(429).json({
        error: `এই নম্বর দিয়ে বারবার নিবন্ধনের চেষ্টা করা হয়েছে। নিরাপত্তার জন্য ${formatServerCooldownBn(rec.blockedMs)} পর আবার চেষ্টা করুন।`,
        remainingMs: rec.blockedMs,
        retryAfterSec: Math.ceil(rec.blockedMs / 1000),
      });
    }
    return res.status(400).json({ error: 'পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।' });
  }

  const existing = db.prepare(`SELECT id FROM users WHERE phone = ? AND phone IS NOT NULL`).get(phone);
  if (existing) {
    const rec = recordServerAuthFailure(registerPhoneRate, phone);
    if (rec.blockedMs > 0) {
      return res.status(429).json({
        error: `এই নম্বর দিয়ে বারবার নিবন্ধনের চেষ্টা করা হয়েছে। নিরাপত্তার জন্য ${formatServerCooldownBn(rec.blockedMs)} পর আবার চেষ্টা করুন।`,
        remainingMs: rec.blockedMs,
        retryAfterSec: Math.ceil(rec.blockedMs / 1000),
      });
    }
    return res
      .status(409)
      .json({ error: 'এই মোবাইল নম্বরে ইতিমধ্যে অ্যাকাউন্ট আছে। একাধিক অ্যাকাউন্ট অনুমোদিত নয়।' });
  }

  let verifiedFirebaseUid: string | null = null;
  let verifiedFirebaseEmail: string | null =
    typeof firebaseAuthEmail === 'string' && firebaseAuthEmail.trim()
      ? firebaseAuthEmail.trim().toLowerCase().slice(0, 160)
      : null;
  if (firebaseIdToken) {
    const decoded = await verifyFirebaseIdToken(String(firebaseIdToken));
    if (!decoded) {
      return res.status(401).json({ error: 'Firebase যাচাইকরণ ব্যর্থ হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।' });
    }
    const tokenPhone = parsePhoneFromFirebaseEmail(decoded.email);
    if (tokenPhone && tokenPhone !== phone) {
      return res.status(400).json({ error: 'মোবাইল নম্বর ও Firebase অ্যাকাউন্ট মিলছে না।' });
    }
    if (isMemberMarkedDeleted(decoded.uid, null)) {
      return res.status(409).json({
        error: 'এই পুরনো ডিলিট হওয়া Firebase সেশন দিয়ে নিবন্ধন করা যাবে না। অনুগ্রহ করে আবার নিবন্ধন করুন।',
      });
    }
    const dupUid = db.prepare(`SELECT id FROM users WHERE firebase_uid = ?`).get(decoded.uid);
    if (dupUid) {
      return res
        .status(409)
        .json({ error: 'এই Firebase অ্যাকাউন্টে ইতিমধ্যে নিবন্ধন সম্পন্ন হয়েছে।' });
    }
    verifiedFirebaseUid = decoded.uid;
    if (decoded.email) {
      verifiedFirebaseEmail = String(decoded.email).trim().toLowerCase().slice(0, 160);
    }
  }

  const rawInviteInput = String(inviteCode || '').trim();
  let cleanInvite = rawInviteInput.toUpperCase();
  if (rawInviteInput.includes('?') || /^https?:\/\//i.test(rawInviteInput)) {
    try {
      const parsedUrl = new URL(
        /^https?:\/\//i.test(rawInviteInput)
          ? rawInviteInput
          : `https://example.invalid/${rawInviteInput.replace(/^\//, '')}`
      );
      const refParam = (parsedUrl.searchParams.get('ref') || parsedUrl.searchParams.get('invite') || '').trim();
      if (refParam) cleanInvite = refParam.toUpperCase();
    } catch {
      // keep trimmed invite string
    }
  }
  if (!cleanInvite) {
    return res.status(400).json({ error: 'নতুন অ্যাকাউন্ট খুলতে সঠিক রেফার কোড দিন।' });
  }
  const resolvedRef = resolveValidReferralCode(cleanInvite);
  if (!resolvedRef.valid) {
    return res.status(400).json({
      error: resolvedRef.reason || 'অস্তিত্বহীন বা ভুল রেফার কোড। সঠিক রেফার কোড দিন।',
    });
  }

  const referrer: any = resolvedRef.isAdminCode ? null : resolvedRef.referrer || null;
  if (referrer && referrer.phone === phone) {
    return res.status(400).json({ error: 'নিজের মোবাইল নম্বরের রেফার কোড ব্যবহার করা যাবে না।' });
  }
  const referredByAdmin = resolvedRef.isAdminCode ? 1 : 0;
  const referredByCode: string | null =
    (resolvedRef.referrer || resolvedRef.isAdminCode) && resolvedRef.code ? resolvedRef.code : null;
  const adminRefCode = getSetting('admin_referral_code', '');

  const now = new Date().toISOString();
  const memberCode = generateMemberCode();
  let myReferralCode = generateReferralCode();
  while (
    (adminRefCode && myReferralCode.toUpperCase() === adminRefCode.toUpperCase()) ||
    db.prepare(`SELECT id FROM admin_referral_codes WHERE UPPER(code) = UPPER(?)`).get(myReferralCode) ||
    db.prepare(`SELECT id FROM users WHERE referral_code = ?`).get(myReferralCode)
  ) {
    myReferralCode = generateReferralCode();
  }

  const passwordHash = hashPassword(String(password));
  const loginBonusAmount = resolveConfiguredLoginBonusAmountServer();

  const trx = db.transaction(() => {
    if (resolvedRef.isAdminCode && resolvedRef.adminCodeRow?.id) {
      const incRes = db
        .prepare(
          `UPDATE admin_referral_codes
           SET used_count = used_count + 1
           WHERE id = ?
             AND is_active = 1
             AND revoked_at IS NULL
             AND (expires_at IS NULL OR expires_at > ?)
             AND (max_uses IS NULL OR used_count < max_uses)`
        )
        .run(resolvedRef.adminCodeRow.id, now);
      if (incRes.changes === 0) {
        throw new Error('এই রেফার কোডটি মেয়াদোত্তীর্ণ বা ব্যবহারের সীমা শেষ হয়েছে।');
      }
    }

    const info = db
      .prepare(
        `INSERT INTO users (
          firebase_uid, firebase_auth_email, member_code, name, phone, password_hash, role, status,
          referral_code, referred_by_user_id, referred_by_admin, referred_by_code,
          referral_bonus_awarded, wallet_balance, login_bonus_awarded, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'member', 'active', ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        verifiedFirebaseUid,
        verifiedFirebaseEmail,
        memberCode,
        String(name).trim(),
        phone,
        passwordHash,
        myReferralCode,
        referrer ? referrer.id : null,
        referredByAdmin,
        referredByCode,
        0,
        loginBonusAmount,
        loginBonusAmount > 0 ? 1 : 0,
        now
      );

    const newUserId = Number(info.lastInsertRowid);

    if (loginBonusAmount > 0) {
      db.prepare(
        `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
         VALUES (?, ?, 'login_bonus', ?, ?, 'completed', ?, ?, ?)`
      ).run(
        generateUniqueCode('LBN'),
        newUserId,
        loginBonusAmount,
        loginBonusAmount,
        memberCode,
        `প্রমোশনাল লগইন বোনাস (নতুন অ্যাকাউন্ট — একবার প্রদেয়)`,
        now
      );

      db.prepare(
        `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at)
         VALUES (?, ?, ?, 'notice', ?)`
      ).run(
        newUserId,
        `৳${loginBonusAmount} লগইন বোনাস যুক্ত হয়েছে`,
        `স্বাগতম ${String(name).trim()}! নতুন সদস্য হিসেবে আপনার ওয়ালেটে একবারের প্রমোশনাল লগইন বোনাস ৳${loginBonusAmount} যুক্ত হয়েছে।`,
        now
      );
    }

    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at)
       VALUES (?, ?, ?, 'notice', ?)`
    ).run(
      newUserId,
      'FRUVELLA পরিবারে আপনাকে স্বাগতম',
      'আসসালামু আলাইকুম, FRUVELLA পরিবারে আপনাকে স্বাগতম। ❤️\nআমাদের অ্যাপ ২৫/১২/২০২৬ তারিখ থেকে চালু হয়েছে। ইনশাআল্লাহ এই অ্যাপ ৩ থেকে ৪ বছর থাকবে।\n\nআপনি এখন থেকে -\n✅ পণ্য কিনে আয় করতে পারবেন\n✅ রিচার্জ করলে সাথে সাথে টার্গেটে যোগ হবে\n✅ বিকাশ / নগদ OTP দিয়ে যোগ করতে পারবেন\n✅ বন্ধুদের রেফার করে বাড়তি আয় করতে পারবেন\n\nআপনার টাকা, অর্ডার, সবকিছু নিরাপদ থাকবে।\nকোনো সমস্যা হলে আমাদের জানাবেন। - FRUVELLA টিম',
      now
    );

    // Permanent rule: Invite bonus is NOT awarded at signup — it is awarded strictly ONCE
    // when the referred member purchases their 1st product.

    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at)
       VALUES (?, ?, ?, 'notice', ?)`
    ).run(
      newUserId,
      'সদস্যপদ সম্পন্ন হয়েছে',
      `স্বাগতম ${String(name).trim()}! আপনার স্থায়ী FRUVELLA সদস্য আইডি: ${memberCode}।`,
      now
    );

    // Clear phone-level deleted_members blocks so this freshly registered account is never treated as deleted,
    // while keeping any old firebase_uid tombstones strictly tied to the old deleted UID.
    try {
      db.prepare(`DELETE FROM deleted_members WHERE phone = ? AND (firebase_uid IS NULL OR firebase_uid = '')`).run(phone);
      db.prepare(`UPDATE deleted_members SET phone = '' WHERE phone = ?`).run(phone);
    } catch {}

    return newUserId;
  });

  let newUserId: number;
  try {
    newUserId = trx();
  } catch (err: any) {
    return res.status(400).json({ error: err?.message || 'নিবন্ধন সম্পন্ন করা যায়নি।' });
  }
  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(newUserId) as any;
  registerPhoneRate.delete(phone);
  migrateExpressGuestSupportToMember(req, res, newUserId, String(user?.name || name).trim());
  const token = signSessionToken({ userId: newUserId, role: 'member', memberCode });
  setSessionCookie(res, 'fruvella_session', token);

  res.json({ ok: true, token, user: sanitizeUser(user) });
});

app.post('/api/auth/login-guard/status', (req, res) => {
  const phone = normalizeBdPhone(req.body?.phone);
  if (!phone) return res.status(400).json({ error: 'সঠিক মোবাইল নম্বর দিন।' });
  const lock = checkAuthRateLimit(`member_login:${phone}`);
  if (lock.blocked) {
    return res.status(429).json({
      blocked: true,
      blockedUntil: lock.blockedUntil,
      remainingMinutes: lock.remainingMinutes,
      error: lock.error,
    });
  }
  return res.json({ blocked: false, remainingMinutes: 0 });
});

app.post('/api/auth/login-guard/failure', (req, res) => {
  const phone = normalizeBdPhone(req.body?.phone);
  if (!phone) return res.status(400).json({ error: 'সঠিক মোবাইল নম্বর দিন।' });
  const rec = recordAuthFailureAttempt(`member_login:${phone}`);
  if (rec.blocked) {
    return res.status(429).json({
      blocked: true,
      blockedUntil: rec.blockedUntil,
      remainingAttempts: 0,
      error: 'পরপর ৫ বার ভুল তথ্য দেওয়ায় ১০ মিনিটের জন্য লগইন সাময়িকভাবে লক করা হয়েছে। অনুগ্রহ করে প্রায় ১০ মিনিট পর আবার চেষ্টা করুন।',
    });
  }
  return res.json({
    blocked: false,
    consecutiveFailures: rec.consecutiveFailures,
    remainingAttempts: rec.remainingAttempts,
  });
});

app.post('/api/auth/login-guard/clear', (req, res) => {
  const phone = normalizeBdPhone(req.body?.phone);
  if (!phone) return res.status(400).json({ error: 'সঠিক মোবাইল নম্বর দিন।' });
  db.prepare(`DELETE FROM otp_rate_limits WHERE limit_key = ?`).run(`member_login:${phone}`);
  return res.json({ ok: true });
});

app.post('/api/auth/login', async (req, res) => {
  const {
    phone: rawPhone,
    password,
    firebaseIdToken,
  } = req.body || {};

  const phone = normalizeBdPhone(rawPhone);
  if (!phone || !password) {
    return res.status(400).json({ error: 'মোবাইল নম্বর এবং পাসওয়ার্ড দিন।' });
  }

  const loginCooldownMs = getServerAuthCooldownMs(loginPhoneFailRate, phone);
  if (loginCooldownMs > 0) {
    return res.status(429).json({
      error: `পরপর ৫ বার ভুল পাসওয়ার্ড দেওয়ার কারণে এই নম্বরের লগইন বন্ধ আছে। ${formatServerCooldownBn(loginCooldownMs)} পর আবার চেষ্টা করুন।`,
      remainingMs: loginCooldownMs,
      retryAfterSec: Math.ceil(loginCooldownMs / 1000),
    });
  }

  let decodedFirebase: { uid: string; email?: string; email_verified?: boolean } | null = null;
  if (firebaseIdToken) {
    decodedFirebase = await verifyFirebaseIdToken(String(firebaseIdToken));
  }

  let user = db.prepare(`SELECT * FROM users WHERE phone = ?`).get(phone) as any;

  // Recover member from Cloud Firestore if SQLite was reset across server restarts/redeploys
  if (!user && decodedFirebase) {
    const tokenPhone = parsePhoneFromFirebaseEmail(decodedFirebase.email);
    if (!tokenPhone || tokenPhone === phone) {
      const authBundle = await fetchFirestoreAuthoritativeMemberBundle(
        decodedFirebase.uid,
        String(firebaseIdToken)
      );
      user = rehydrateMemberFromFirestore({
        uid: decodedFirebase.uid,
        phone,
        passwordForHash: String(password),
        firestoreProfile: authBundle.profile,
        firestoreOrders: authBundle.orders,
      });
    }
  }

  if (!user) {
    const rec = recordServerAuthFailure(loginPhoneFailRate, phone);
    if (rec.blockedMs > 0) {
      return res.status(429).json({
        error: `পরপর ৫ বার ভুল পাসওয়ার্ড দিয়েছেন। নিরাপত্তার জন্য এই নম্বরের লগইন ${formatServerCooldownBn(rec.blockedMs)} পর্যন্ত বন্ধ রাখা হয়েছে।`,
        remainingMs: rec.blockedMs,
        retryAfterSec: Math.ceil(rec.blockedMs / 1000),
      });
    }
    return res.status(401).json({
      error: `মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়। (আরও ${toBnDigitsServer(rec.remainingAttempts)} বার চেষ্টা বাকি)`,
      remainingAttempts: rec.remainingAttempts,
    });
  }

  const okPermanent = verifyPassword(String(password), user.password_hash);
  if (!okPermanent) {
    const rec = recordServerAuthFailure(loginPhoneFailRate, phone);
    if (rec.blockedMs > 0) {
      return res.status(429).json({
        error: `পরপর ৫ বার ভুল পাসওয়ার্ড দিয়েছেন। নিরাপত্তার জন্য এই নম্বরের লগইন ${formatServerCooldownBn(rec.blockedMs)} পর্যন্ত বন্ধ রাখা হয়েছে।`,
        remainingMs: rec.blockedMs,
        retryAfterSec: Math.ceil(rec.blockedMs / 1000),
      });
    }
    return res.status(401).json({
      error: `ভুল পাসওয়ার্ড দিয়েছেন। আপনার অ্যাকাউন্ট নিরাপদ আছে—আরও ${toBnDigitsServer(rec.remainingAttempts)} বার চেষ্টা বাকি।`,
      remainingAttempts: rec.remainingAttempts,
    });
  }

  // Successful password verification resets consecutive failure counter for this phone
  loginPhoneFailRate.delete(phone);

  if (decodedFirebase && !user.firebase_uid && !isMemberMarkedDeleted(decodedFirebase.uid, null)) {
    const tokenPhone = parsePhoneFromFirebaseEmail(decodedFirebase.email);
    const uidInUse = db
      .prepare(`SELECT id FROM users WHERE firebase_uid = ? AND id != ?`)
      .get(decodedFirebase.uid, user.id);
    if ((!tokenPhone || tokenPhone === phone) && !uidInUse) {
      db.prepare(`UPDATE users SET firebase_uid = ?, firebase_auth_email = COALESCE(firebase_auth_email, ?) WHERE id = ?`).run(
        decodedFirebase.uid,
        decodedFirebase.email ? String(decodedFirebase.email).trim().toLowerCase().slice(0, 160) : null,
        user.id
      );
    }
  } else if (decodedFirebase?.email && user.firebase_uid === decodedFirebase.uid && !user.firebase_auth_email) {
    db.prepare(`UPDATE users SET firebase_auth_email = ? WHERE id = ?`).run(
      String(decodedFirebase.email).trim().toLowerCase().slice(0, 160),
      user.id
    );
  }

  // Auto-award Login Bonus strictly once per member based on live admin settings (never hardcoded)
  const loginBonusAmount = resolveConfiguredLoginBonusAmountServer();
  let awardedNow = false;
  if (user.role === 'member' && Number(user.login_bonus_awarded || 0) === 0 && loginBonusAmount > 0) {
    const now = new Date().toISOString();
    const awardTrx = db.transaction(() => {
      const resUpd = db
        .prepare(
          `UPDATE users SET wallet_balance = wallet_balance + ?, login_bonus_awarded = 1 WHERE id = ? AND login_bonus_awarded = 0`
        )
        .run(loginBonusAmount, user.id);
      if (resUpd.changes > 0) {
        awardedNow = true;
        const freshAfter = db.prepare(`SELECT wallet_balance FROM users WHERE id = ?`).get(user.id) as { wallet_balance: number };
        const freshBal = Math.round(Number(freshAfter?.wallet_balance || 0) * 100) / 100;
        db.prepare(
          `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
           VALUES (?, ?, 'login_bonus', ?, ?, 'completed', ?, ?, ?)`
        ).run(
          generateUniqueCode('LBN'),
          user.id,
          loginBonusAmount,
          freshBal,
          user.member_code,
          'প্রমোশনাল লগইন বোনাস (একবার প্রদেয়)',
          now
        );
        db.prepare(
          `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at)
           VALUES (?, ?, ?, 'notice', ?)`
        ).run(
          user.id,
          `৳${loginBonusAmount} লগইন বোনাস যুক্ত হয়েছে`,
          `আপনার ওয়ালেটে প্রমোশনাল লগইন বোনাস ৳${loginBonusAmount} যুক্ত করা হয়েছে।`,
          now
        );
      }
    });
    awardTrx.immediate();
  }

  const freshUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(user.id) as any;
  if (freshUser?.role === 'member') {
    migrateExpressGuestSupportToMember(req, res, freshUser.id, String(freshUser.name || 'সদস্য'));
  }
  const token = signSessionToken({
    userId: freshUser.id,
    role: freshUser.role,
    memberCode: freshUser.member_code,
  });
  setSessionCookie(res, 'fruvella_session', token);

  let firebaseCustomToken: string | null = null;
  const firebaseUidMatches = Boolean(decodedFirebase && (!freshUser.firebase_uid || decodedFirebase.uid === freshUser.firebase_uid));
  if (freshUser.role === 'member' && !firebaseUidMatches) {
    if (freshUser.firebase_uid) {
      firebaseCustomToken = await createFirebaseMemberCustomToken(String(freshUser.firebase_uid));
    }
    if (freshUser.firebase_uid || freshUser.firebase_auth_email) {
      syncFirebaseMemberPasswordAdmin({
        uid: freshUser.firebase_uid || null,
        phone,
        email: freshUser.firebase_auth_email || null,
        newPassword: String(password),
      }).catch(() => {});
    }
  }

  res.json({
    ok: true,
    token,
    user: sanitizeUser(freshUser),
    firebaseAuthEmail: freshUser.firebase_auth_email || null,
    firebaseCustomToken,
    loginBonusAwardedNow: awardedNow ? loginBonusAmount : 0,
  });
});

// Reconcile an existing SQLite member record FROM authoritative Firestore state (never overwrites Firestore)
function reconcileSqliteMemberFromFirestore(opts: {
  user: any;
  firestoreProfile?: any;
  firestoreOrders?: any[];
  firestoreTopups?: any[];
  firestorePaymentAccounts?: any[];
}): any {
  const { user, firestoreProfile, firestoreOrders, firestoreTopups, firestorePaymentAccounts } = opts;
  if (!user || user.role !== 'member') return user;
  const uid = Number(user.id);
  const fp = firestoreProfile && typeof firestoreProfile === 'object' ? firestoreProfile : null;
  const now = new Date().toISOString();

  db.transaction(() => {
    if (fp && (!fp.uid || String(fp.uid) === String(user.firebase_uid || fp.uid))) {
      const safeName =
        typeof fp.name === 'string' && fp.name.trim().length >= 2 ? fp.name.trim().slice(0, 120) : user.name;
      const safeStatus = fp.status === 'suspended' ? 'suspended' : 'active';
      const safeReason =
        safeStatus === 'suspended'
          ? typeof fp.suspension_reason === 'string' && fp.suspension_reason.trim()
            ? fp.suspension_reason.trim().slice(0, 300)
            : user.suspension_reason
          : null;

      const finiteNum = (val: any, fallback: any) => {
        if (typeof val === 'number' && Number.isFinite(val)) return Math.max(0, val);
        return Math.max(0, Number(fallback || 0));
      };
      db.prepare(
        `UPDATE users SET
          name = ?,
          status = ?,
          suspension_reason = ?,
          wallet_balance = ?,
          topup_wallet_balance = ?,
          pending_amount = ?,
          received_amount = ?,
          referral_bonus_total = ?,
          product_bonus_total = ?,
          login_bonus_awarded = ?
         WHERE id = ?`
      ).run(
        safeName,
        safeStatus,
        safeReason,
        finiteNum(fp.wallet_balance, user.wallet_balance),
        finiteNum(fp.topup_wallet_balance, user.topup_wallet_balance),
        finiteNum(fp.pending_amount, user.pending_amount),
        finiteNum(fp.received_amount, user.received_amount),
        finiteNum(fp.referral_bonus_total, user.referral_bonus_total),
        finiteNum(fp.product_bonus_total, user.product_bonus_total),
        fp.login_bonus_awarded !== undefined ? (fp.login_bonus_awarded ? 1 : 0) : Number(user.login_bonus_awarded || 0),
        uid
      );
    }

    if (Array.isArray(firestoreTopups)) {
      for (const ft of firestoreTopups.slice(0, 100)) {
        const reqNum = String(ft?.request_number || '').trim().slice(0, 48);
        if (!reqNum || !ft.trx_id) continue;
        const fsStatus = ['approved', 'rejected', 'pending'].includes(String(ft.status))
          ? String(ft.status)
          : 'pending';
        const existingTop = db
          .prepare(`SELECT id, status, screenshot_url FROM topup_requests WHERE request_number = ?`)
          .get(reqNum) as any;
        if (existingTop) {
          if (existingTop.status === 'pending' && (fsStatus === 'approved' || fsStatus === 'rejected')) {
            const verifyTs = ft.verified_at ? String(ft.verified_at).slice(0, 64) : now;
            db.prepare(
              `UPDATE topup_requests
               SET status = ?, verified_by = COALESCE(?, verified_by, 'ADMIN'), admin_note = COALESCE(?, admin_note), verified_at = COALESCE(?, verified_at)
               WHERE id = ? AND status = 'pending'`
            ).run(
              fsStatus,
              ft.verified_by ? String(ft.verified_by).slice(0, 40) : 'ADMIN',
              ft.admin_note ? String(ft.admin_note).slice(0, 200) : fsStatus === 'approved' ? 'Success' : null,
              verifyTs,
              existingTop.id
            );
            if (fsStatus === 'approved') {
              const hasTopupTx = db
                .prepare(`SELECT id FROM transactions WHERE reference_id = ? AND type = 'topup' AND status = 'approved'`)
                .get(reqNum);
              if (!hasTopupTx) {
                const topBal = Math.max(0, Number(fp?.topup_wallet_balance ?? user.topup_wallet_balance ?? 0));
                db.prepare(
                  `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
                   VALUES (?, ?, 'topup', ?, ?, 'approved', ?, ?, ?)`
                ).run(
                  generateUniqueCode('TXR'),
                  uid,
                  Math.max(0, Number(ft.amount || 0)),
                  topBal,
                  reqNum,
                  `টপ-আপ অনুমোদন (Firestore সিঙ্ক: TrxID ${String(ft.trx_id || '')})`,
                  verifyTs
                );
              }
            }
          }
        } else {
          const verifyTs = ft.verified_at ? String(ft.verified_at).slice(0, 64) : null;
          db.prepare(
            `INSERT OR IGNORE INTO topup_requests (
              request_number, user_id, amount, channel, wallet_number, sender_number, trx_id,
              screenshot_url, status, verified_by, admin_note, verified_at, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            reqNum,
            uid,
            Math.max(0, Number(ft.amount || 0)),
            ft.channel === 'nagad' || ft.method === 'nagad' ? 'nagad' : 'bkash',
            String(ft.wallet_number || ft.target_number || '').slice(0, 24),
            ft.sender_number ? String(ft.sender_number).slice(0, 24) : null,
            String(ft.trx_id).slice(0, 80),
            typeof ft.screenshot_url === 'string' && ft.screenshot_url ? ft.screenshot_url : null,
            fsStatus,
            ft.verified_by ? String(ft.verified_by).slice(0, 40) : fsStatus !== 'pending' ? 'ADMIN' : null,
            ft.admin_note ? String(ft.admin_note).slice(0, 200) : null,
            verifyTs,
            typeof ft.created_at === 'string' && ft.created_at ? ft.created_at.slice(0, 64) : now
          );
          if (fsStatus === 'approved') {
            const hasTopupTx = db
              .prepare(`SELECT id FROM transactions WHERE reference_id = ? AND type = 'topup' AND status = 'approved'`)
              .get(reqNum);
            if (!hasTopupTx) {
              const topBal = Math.max(0, Number(fp?.topup_wallet_balance ?? user.topup_wallet_balance ?? 0));
              db.prepare(
                `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
                 VALUES (?, ?, 'topup', ?, ?, 'approved', ?, ?, ?)`
              ).run(
                generateUniqueCode('TXR'),
                uid,
                Math.max(0, Number(ft.amount || 0)),
                topBal,
                reqNum,
                `টপ-আপ অনুমোদন (Firestore সিঙ্ক: TrxID ${String(ft.trx_id || '')})`,
                verifyTs || now
              );
            }
          }
        }
      }
    }

    if (Array.isArray(firestoreOrders)) {
      for (const ord of firestoreOrders.slice(0, 100)) {
        const orderNum = String(ord?.order_number || '').trim().slice(0, 48);
        if (!orderNum || !ord?.product_name_bn) continue;
        const existingOrd = db.prepare(`SELECT id, status, days_claimed FROM orders WHERE order_number = ?`).get(orderNum) as any;
        if (existingOrd) {
          const fsDays = Math.max(0, Number(ord.days_claimed || 0));
          const sqlDays = Math.max(0, Number(existingOrd.days_claimed || 0));
          const fsStatus = String(ord.status || existingOrd.status);
          const nextDays = Math.max(sqlDays, fsDays);
          // Only advance forward / adopt terminal status set by admin or Firestore
          if (
            nextDays > sqlDays ||
            (['completed', 'cancelled', 'refunded'].includes(fsStatus) && existingOrd.status !== fsStatus)
          ) {
            db.prepare(`UPDATE orders SET days_claimed = ?, status = ? WHERE id = ?`).run(
              nextDays,
              ['completed', 'cancelled', 'refunded'].includes(fsStatus) ? fsStatus : existingOrd.status,
              existingOrd.id
            );
          }
        } else {
          const prodRow = db
            .prepare(`SELECT id FROM products WHERE id = ? OR slug = ?`)
            .get(Number(ord.product_id || 0), String(ord.product_slug || '')) as { id: number } | undefined;
          if (!prodRow) continue;
          const orderedAt = typeof ord.ordered_at === 'string' ? ord.ordered_at : now;
          const orderedMs = Number.isFinite(Date.parse(orderedAt)) ? Date.parse(orderedAt) : Date.now();
          const first24 =
            typeof ord.first_24h_ends_at === 'string' && ord.first_24h_ends_at
              ? ord.first_24h_ends_at
              : new Date(orderedMs + 24 * 3600 * 1000).toISOString();
          const second24 =
            typeof ord.second_24h_ends_at === 'string' && ord.second_24h_ends_at
              ? ord.second_24h_ends_at
              : new Date(orderedMs + 48 * 3600 * 1000).toISOString();
          db.prepare(
            `INSERT OR IGNORE INTO orders (
              order_number, user_id, product_id, product_name_bn, product_name_en,
              product_price, quantity, total_amount, daily_payout_amount, total_days, days_claimed,
              product_bonus_amount, status, ordered_at, first_24h_ends_at, second_24h_ends_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            orderNum,
            uid,
            prodRow.id,
            String(ord.product_name_bn).slice(0, 160),
            String(ord.product_name_en || ord.product_name_bn).slice(0, 160),
            Math.max(0, Number(ord.product_price || 0)),
            Math.max(1, Number(ord.quantity || 1)),
            Math.max(0, Number(ord.total_amount || 0)),
            Math.max(0, Number(ord.daily_payout_amount || 0)),
            Math.max(1, Number(ord.total_days || 1)),
            Math.max(0, Number(ord.days_claimed || 0)),
            Math.max(0, Number(ord.product_bonus_amount || 0)),
            String(ord.status || 'waiting_24h'),
            orderedAt,
            first24,
            second24
          );
        }
      }
    }

    if (Array.isArray(firestorePaymentAccounts)) {
      for (const pa of firestorePaymentAccounts.slice(0, 20)) {
        const cleanNum = normalizeBdPhone(pa?.account_number);
        const method = pa?.method === 'nagad' ? 'nagad' : 'bkash';
        if (!cleanNum) continue;
        const exPa = db.prepare(`SELECT id FROM payment_accounts WHERE user_id = ? AND method = ?`).get(uid, method) as
          | { id: number }
          | undefined;
        if (!exPa) {
          db.prepare(
            `INSERT INTO payment_accounts (
              user_id, method, account_holder, account_number, is_primary, approval_status, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 'approved', ?, ?)`
          ).run(
            uid,
            method,
            String(pa.account_holder || user.name || 'সদস্য').slice(0, 120),
            cleanNum,
            pa.is_primary ? 1 : 0,
            now,
            String(pa.updated_at || now)
          );
        }
      }
    }
  })();

  return db.prepare(`SELECT * FROM users WHERE id = ?`).get(uid);
}

// Restore or link persistent member session using verified Firebase Auth ID token
app.post('/api/auth/firebase-session', async (req, res) => {
  const { firebaseIdToken } = req.body || {};
  const decoded = await verifyFirebaseIdToken(String(firebaseIdToken || ''));
  if (!decoded) {
    return res.status(401).json({ error: 'Firebase সেশন যাচাই করা যায়নি।' });
  }

  const uid = decoded.uid;
  const authBundle = await fetchFirestoreAuthoritativeMemberBundle(uid, String(firebaseIdToken));
  const firestoreProfile = authBundle.profile;
  const firestoreOrders = authBundle.orders;
  const firestoreTopups = authBundle.topups;
  const firestorePaymentAccounts = authBundle.paymentAccounts;

  const emailPhone = parsePhoneFromFirebaseEmail(decoded.email);
  const profilePhone =
    firestoreProfile && typeof firestoreProfile.phone === 'string'
      ? normalizeBdPhone(firestoreProfile.phone)
      : null;
  const phone = emailPhone || profilePhone;

  if (isMemberMarkedDeleted(uid, phone, typeof firestoreProfile?.created_at === 'string' ? firestoreProfile.created_at : null)) {
    return res.status(404).json({ error: 'এই অ্যাকাউন্টটি অ্যাডমিন কর্তৃক স্থায়ীভাবে ডিলিট করা হয়েছে।' });
  }

  let user = db.prepare(`SELECT * FROM users WHERE firebase_uid = ?`).get(uid) as any;
  let rehydratedFromFirebase = false;

  if (!user && phone) {
    const byPhone = db.prepare(`SELECT * FROM users WHERE phone = ?`).get(phone) as any;
    if (byPhone) {
      if (!byPhone.firebase_uid || byPhone.firebase_uid === uid) {
        if (!byPhone.firebase_uid) {
          db.prepare(`UPDATE users SET firebase_uid = ?, firebase_auth_email = COALESCE(firebase_auth_email, ?) WHERE id = ?`).run(
            uid,
            decoded.email ? String(decoded.email).trim().toLowerCase().slice(0, 160) : null,
            byPhone.id
          );
        }
        user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(byPhone.id);
      }
    } else if (firestoreProfile) {
      user = rehydrateMemberFromFirestore({
        uid,
        phone,
        firestoreProfile,
        firestoreOrders,
      });
      rehydratedFromFirebase = Boolean(user);
    }
  }

  if (!user || user.role !== 'member') {
    return res.status(404).json({ error: 'Firebase-এর সাথে যুক্ত সদস্য পাওয়া যায়নি।' });
  }

  if (firestoreProfile || Array.isArray(firestoreTopups) || Array.isArray(firestoreOrders) || Array.isArray(firestorePaymentAccounts)) {
    user = reconcileSqliteMemberFromFirestore({
      user,
      firestoreProfile,
      firestoreOrders,
      firestoreTopups,
      firestorePaymentAccounts,
    });
  }

  migrateExpressGuestSupportToMember(req, res, user.id, String(user.name || 'সদস্য'));
  const token = signSessionToken({
    userId: user.id,
    role: user.role,
    memberCode: user.member_code,
  });
  setSessionCookie(res, 'fruvella_session', token);

  return res.json({
    ok: true,
    token,
    user: sanitizeUser(user),
    rehydratedFromFirebase,
  });
});

app.post('/api/auth/logout', (_req, res) => {
  clearSessionCookie(res, 'fruvella_session');
  clearSessionCookie(res, 'fruvella_guest_support');
  res.json({ ok: true });
});

app.post('/api/auth/change-password', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { currentPassword, newPassword, otpCode } = req.body || {};
  if (!currentPassword || !newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'বর্তমান পাসওয়ার্ড ও কমপক্ষে ৬ অক্ষরের নতুন পাসওয়ার্ড দিন।' });
  }
  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.authUser!.id) as any;
  if (!user || !verifyPassword(String(currentPassword), user.password_hash)) {
    return res.status(400).json({ error: 'বর্তমান পাসওয়ার্ড সঠিক নয়।' });
  }

  let otpResult: { ok: true; otpId: number } | { ok: false; status: number; error: string } = {
    ok: false,
    status: 400,
    error: 'OTP যাচাই ব্যর্থ হয়েছে।',
  };
  const trx = db.transaction(() => {
    otpResult = verifyAndConsumeSingleUseOtp(user.id, String(otpCode || ''), ['password_change']);
    if (!otpResult.ok) return;
    db.prepare(
      `UPDATE users SET password_hash = ?, temp_password_hash = NULL, must_change_password = 0 WHERE id = ?`
    ).run(hashPassword(String(newPassword)), user.id);
    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at) VALUES (?, ?, ?, 'notice', ?)`
    ).run(
      user.id,
      'পাসওয়ার্ড পরিবর্তন সম্পন্ন',
      'একবারের ২ মিনিটের OTP যাচাইয়ের মাধ্যমে আপনার অ্যাকাউন্টের পাসওয়ার্ড নিরাপদে পরিবর্তন করা হয়েছে।',
      new Date().toISOString()
    );
  });
  trx();

  if (!otpResult.ok) {
    return res.status(otpResult.status).json({ error: otpResult.error });
  }
  if (user.role === 'member') {
    await syncFirebaseMemberPasswordAdmin({
      uid: user.firebase_uid,
      phone: user.phone,
      email: user.firebase_auth_email,
      newPassword: String(newPassword),
    }).catch(() => {});
  }
  res.json({ ok: true, message: 'পাসওয়ার্ড নিরাপদে পরিবর্তন করা হয়েছে এবং ব্যবহৃত OTP সাথে সাথে বাতিল হয়েছে।' });
});

app.post('/api/auth/otp/ai-issue', requireAuth, requireActiveMember, (req: AuthenticatedRequest, res) => {
  const { purpose: rawPurpose, proof } = req.body || {};
  const purpose: 'payment_account_change' | 'password_change' | null =
    rawPurpose === 'payment_account_change'
      ? 'payment_account_change'
      : rawPurpose === 'password_change'
      ? 'password_change'
      : null;
  if (!purpose) {
    return res.status(400).json({
      error: 'AI শুধুমাত্র লগইনের পর পাসওয়ার্ড পরিবর্তন অথবা বিকাশ/নগদ নাম্বার পরিবর্তনের জন্য ২ মিনিটের OTP দিতে পারে।',
    });
  }

  const user = db.prepare(`SELECT id, name, phone, member_code FROM users WHERE id = ?`).get(req.authUser!.id) as any;
  if (!user || !user.phone) {
    return res.status(404).json({ error: 'সদস্য পাওয়া যায়নি।' });
  }

  const cleanProof = String(proof || '').trim();
  if (!cleanProof) {
    return res.status(400).json({ error: 'পরিচয় যাচাইয়ের জন্য আপনার নিবন্ধিত নাম্বার, FRV আইডি অথবা পুরো নাম দিন।' });
  }

  const phoneInProof = normalizeBdPhone(cleanProof);
  const codeMatch = cleanProof.toUpperCase().match(/\bFRV-\d{3,10}\b/);
  const ownCode = String(user.member_code || '').trim().toUpperCase();
  if ((phoneInProof && phoneInProof !== user.phone) || (codeMatch && ownCode && codeMatch[0] !== ownCode)) {
    return res.status(403).json({
      error: 'দুঃখিত, অন্য কোনো সদস্যের তথ্য দিয়ে আপনার অ্যাকাউন্টের OTP নেওয়া যাবে না।',
    });
  }

  const verified =
    phoneInProof === user.phone ||
    (codeMatch && codeMatch[0] === ownCode) ||
    normalizeNameForCompare(cleanProof) === normalizeNameForCompare(user.name);
  if (!verified) {
    return res.status(400).json({
      error: 'প্রদত্ত তথ্য (নাম্বার / FRV আইডি / পুরো নাম) আপনার অ্যাকাউন্টের সাথে মেলেনি।',
    });
  }

  const issued = issueSingleUseOtp({
    userId: user.id,
    phone: user.phone,
    purpose,
    expiryMinutes: 2,
    issuedByAdminId: 0,
    approvalStatus: 'ai_issued',
  });
  if ('blockedError' in issued) {
    return res.status(429).json({ error: issued.blockedError });
  }

  logAdminAudit(0, 'FRUVELLA AI সহায়ক', 'AI_OTP_ISSUED', 'otp', String(issued.otpId), {
    userId: user.id,
    purpose,
    expiryMinutes: issued.expiryMinutes,
  });

  return res.json({
    ok: true,
    otpCode: issued.otpCode,
    expiresAt: issued.expiresAt,
    expiryMinutes: issued.expiryMinutes,
    purpose,
    message: `পরিচয় যাচাই হয়েছে। আপনার ৬ সংখ্যার একবারের OTP: ${issued.otpCode} (মেয়াদ ২ মিনিট)।`,
  });
});

// ============================================================================
// ADMIN-ONLY 3-MIN SINGLE-USE OTP FORGOT PASSWORD (AI NEVER ISSUES THIS OTP)
// ============================================================================

app.post('/api/auth/forgot-password/check-phone', (req, res) => {
  const phone = normalizeBdPhone(req.body?.phone);
  const accountName = String(req.body?.accountName || '').trim();
  if (!phone) {
    return res.status(400).json({ error: 'সঠিক ১১ সংখ্যার বাংলাদেশি মোবাইল নম্বর দিন।' });
  }
  if (!accountName || accountName.length < 2) {
    return res.status(400).json({ error: 'যাচাইয়ের জন্য আপনার অ্যাকাউন্টের পুরো নাম দিন।' });
  }

  const blockStatus = getOtpBlockStatus(phone);
  if (blockStatus.blocked) {
    return res.status(429).json({ error: blockStatus.error });
  }

  const user = db
    .prepare(`SELECT id, name, member_code, status FROM users WHERE phone = ? AND role = 'member'`)
    .get(phone) as any;
  if (!user) {
    return res.status(404).json({ error: 'এই মোবাইল নম্বরে কোনো নিবন্ধিত সদস্য পাওয়া যায়নি।' });
  }

  if (normalizeNameForCompare(accountName) !== normalizeNameForCompare(user.name)) {
    return res.status(400).json({
      error: 'মোবাইল নম্বর এবং অ্যাকাউন্টের নাম মেলেনি। অনুগ্রহ করে সঠিক নাম লিখুন।',
    });
  }

  const activeOtp = db
    .prepare(
      `SELECT id, expires_at, failed_attempts, max_attempts FROM otps
       WHERE user_id = ? AND phone = ? AND purpose = 'admin_password_reset' AND used_at IS NULL AND revoked_at IS NULL
       ORDER BY id DESC LIMIT 1`
    )
    .get(user.id, phone) as any;

  const hasValidAdminOtp = Boolean(
    activeOtp &&
      new Date(activeOtp.expires_at).getTime() > Date.now() &&
      Number(activeOtp.failed_attempts || 0) < Number(activeOtp.max_attempts || 3)
  );

  return res.json({
    ok: true,
    phone,
    memberCode: user.member_code,
    memberHint: `${String(user.name).slice(0, 2)}***`,
    hasActiveOtp: hasValidAdminOtp,
    message: hasValidAdminOtp
      ? 'নাম্বার ও নাম মিলেছে এবং অ্যাডমিন প্রদত্ত ৩ মিনিটের একবারের OTP সক্রিয় আছে। নিচে OTP দিন।'
      : 'নাম্বার ও নাম যাচাই হয়েছে। পাসওয়ার্ড ভুলে যাওয়ার OTP শুধুমাত্র অ্যাডমিন দিবেন (AI দিবে না), মেয়াদ ৩ মিনিট। অ্যাডমিনের কাছ থেকে OTP নিয়ে নিচে লিখুন।',
  });
});

app.post('/api/auth/forgot-password/verify-otp', (req, res) => {
  const phone = normalizeBdPhone(req.body?.phone);
  const accountName = String(req.body?.accountName || '').trim();
  const otpCode = String(req.body?.otpCode || '').trim();
  if (!phone || !otpCode) {
    return res.status(400).json({ error: 'মোবাইল নম্বর এবং অ্যাডমিন থেকে প্রাপ্ত ৬ সংখ্যার OTP লিখুন।' });
  }

  const blockStatus = getOtpBlockStatus(phone);
  if (blockStatus.blocked) {
    return res.status(429).json({ error: blockStatus.error });
  }

  if (!/^\d{6}$/.test(otpCode)) {
    return res.status(400).json({ error: 'অ্যাডমিন থেকে প্রাপ্ত ৬ সংখ্যার সঠিক OTP কোড লিখুন।' });
  }

  const user = db
    .prepare(`SELECT id, name, member_code FROM users WHERE phone = ? AND role = 'member'`)
    .get(phone) as any;
  if (!user) {
    return res.status(404).json({ error: 'সদস্য অ্যাকাউন্ট পাওয়া যায়নি।' });
  }

  if (accountName && normalizeNameForCompare(accountName) !== normalizeNameForCompare(user.name)) {
    return res.status(400).json({ error: 'মোবাইল নম্বর ও অ্যাকাউন্টের নাম মেলেনি।' });
  }

  const otpRow = db
    .prepare(
      `SELECT * FROM otps
       WHERE user_id = ? AND phone = ? AND purpose = 'admin_password_reset'
       ORDER BY id DESC LIMIT 1`
    )
    .get(user.id, phone) as any;

  if (!otpRow) {
    return res.status(400).json({
      error: 'আপনার জন্য অ্যাডমিনের তৈরি কোনো সক্রিয় ৩ মিনিটের OTP পাওয়া যায়নি। পাসওয়ার্ড ভুলে যাওয়ার OTP শুধু অ্যাডমিনই দেন।',
    });
  }
  if (otpRow.revoked_at) {
    return res.status(400).json({ error: 'এই OTP কোডটি বাতিল করা হয়েছে। অ্যাডমিনের কাছ থেকে নতুন OTP নিন।' });
  }
  if (otpRow.used_at) {
    return res.status(400).json({ error: 'এই OTP কোডটি ইতিমধ্যে একবার ব্যবহৃত হয়েছে। নতুন OTP প্রয়োজন।' });
  }
  if (new Date(otpRow.expires_at).getTime() <= Date.now()) {
    return res.status(400).json({ error: 'OTP-এর ৩ মিনিটের সময়সীমা শেষ হয়েছে। অ্যাডমিনের কাছ থেকে নতুন OTP নিন।' });
  }
  const maxAttempts = Number(otpRow.max_attempts || 3);
  if (Number(otpRow.failed_attempts || 0) >= maxAttempts) {
    return res.status(429).json({
      error: 'পরপর ৩ বার ভুল OTP দেওয়ায় এই কোডটি বাতিল হয়েছে। ১০ মিনিট পর আবার চেষ্টা করুন।',
    });
  }

  if (!verifyOtpHash(otpCode, otpRow.code_hash)) {
    const nextAttempts = Number(otpRow.failed_attempts || 0) + 1;
    const nowIso = new Date().toISOString();
    const rate = recordOtpFailureAttempt(phone);
    if (nextAttempts >= maxAttempts || rate.blocked) {
      db.prepare(`UPDATE otps SET failed_attempts = ?, revoked_at = ? WHERE id = ?`).run(
        nextAttempts,
        nowIso,
        otpRow.id
      );
      return res.status(429).json({
        error: 'পরপর ৩ বার ভুল OTP দেওয়ায় ১০ মিনিটের জন্য OTP ব্লক করা হয়েছে। অনুগ্রহ করে ১০ মিনিট পর আবার চেষ্টা করুন।',
      });
    }
    db.prepare(`UPDATE otps SET failed_attempts = ? WHERE id = ?`).run(nextAttempts, otpRow.id);
    const remaining = Math.min(Math.max(0, maxAttempts - nextAttempts), rate.remainingAttempts);
    return res.status(400).json({
      error: `ভুল OTP কোড দিয়েছেন। আর ${remaining} বার চেষ্টা করতে পারবেন (৩ বার ভুল হলে ১০ মিনিট ব্লক হবে)।`,
    });
  }

  // Immediately consume OTP on successful verification so plaintext code can never be replayed
  const nowIso = new Date().toISOString();
  const consume = db
    .prepare(`UPDATE otps SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL`)
    .run(nowIso, otpRow.id);
  if (consume.changes === 0) {
    return res.status(409).json({ error: 'এই OTP কোডটি ইতিমধ্যে ব্যবহৃত হয়েছে। নতুন OTP প্রয়োজন।' });
  }
  clearOtpRateLimit(phone);

  const resetToken = signResetToken(user.id, otpRow.id);
  return res.json({
    ok: true,
    resetToken,
    message: 'OTP যাচাই সফল হয়েছে ও কোডটি বাতিল হয়েছে! এখন আপনার নতুন পাসওয়ার্ড দিন।',
  });
});

app.post('/api/auth/forgot-password/complete', async (req, res) => {
  const { phone: rawPhone, resetToken, newPassword, confirmPassword } = req.body || {};
  const phone = normalizeBdPhone(rawPhone);
  if (!phone) {
    return res.status(400).json({ error: 'সঠিক মোবাইল নম্বর দিন।' });
  }
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: 'নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।' });
  }
  if (String(newPassword) !== String(confirmPassword)) {
    return res.status(400).json({ error: 'নতুন পাসওয়ার্ড এবং নিশ্চিত পাসওয়ার্ড মেলেনি।' });
  }

  const verified = verifyResetToken(String(resetToken || ''));
  if (!verified) {
    return res.status(401).json({ error: 'OTP যাচাই সেশনের মেয়াদ শেষ হয়েছে। আবার OTP যাচাই করুন।' });
  }

  const user = db.prepare(`SELECT id, phone, firebase_uid, firebase_auth_email FROM users WHERE id = ? AND phone = ?`).get(verified.userId, phone) as any;
  if (!user) {
    return res.status(404).json({ error: 'সদস্য পাওয়া যায়নি।' });
  }

  const otpRow = db
    .prepare(`SELECT * FROM otps WHERE id = ? AND user_id = ? AND phone = ? AND purpose = 'admin_password_reset'`)
    .get(verified.otpId, user.id, phone) as any;
  if (
    !otpRow ||
    !otpRow.used_at ||
    otpRow.revoked_at ||
    otpRow.reset_token_used_at ||
    new Date(otpRow.expires_at).getTime() + 10 * 60 * 1000 < Date.now()
  ) {
    return res.status(400).json({ error: 'এই OTP/রিসেট সেশনটি আর বৈধ নয়। নতুন অ্যাডমিন OTP নিন।' });
  }

  const now = new Date().toISOString();
  const trx = db.transaction(() => {
    const consumeRes = db
      .prepare(`UPDATE otps SET reset_token_used_at = ? WHERE id = ? AND reset_token_used_at IS NULL AND revoked_at IS NULL`)
      .run(now, otpRow.id);
    if (consumeRes.changes === 0) {
      throw new Error('এই রিসেট সেশনটি ইতিমধ্যে ব্যবহৃত হয়েছে।');
    }
    db.prepare(
      `UPDATE users SET password_hash = ?, temp_password_hash = NULL, must_change_password = 0 WHERE id = ?`
    ).run(hashPassword(String(newPassword)), user.id);

    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at)
       VALUES (?, ?, ?, 'notice', ?)`
    ).run(
      user.id,
      'পাসওয়ার্ড রিসেট সম্পন্ন হয়েছে',
      'অ্যাডমিনের একবারের OTP যাচাইয়ের মাধ্যমে আপনার পাসওয়ার্ড সফলভাবে আপডেট করা হয়েছে।',
      now
    );
  });

  try {
    trx();
  } catch (err: any) {
    return res.status(400).json({ error: err?.message || 'পাসওয়ার্ড পরিবর্তন সম্পন্ন হয়নি।' });
  }

  await syncFirebaseMemberPasswordAdmin({
    uid: user.firebase_uid,
    phone: user.phone,
    email: user.firebase_auth_email,
    newPassword: String(newPassword),
  }).catch(() => {});

  return res.json({
    ok: true,
    message: 'নতুন পাসওয়ার্ড সফলভাবে সেট হয়েছে এবং একবারের OTP বাতিল করা হয়েছে। এখন নতুন পাসওয়ার্ড দিয়ে লগইন করুন।',
  });
});

app.post('/api/auth/forgot-password/sync-firebase', (_req, res) => {
  return res.status(410).json({
    error: 'সরাসরি /api/auth/forgot-password/complete ব্যবহার করুন।',
  });
});

// ============================================================================
// CUSTOMER PROTECTED ROUTES
// ============================================================================

app.get('/api/me', requireAuth, async (req: AuthenticatedRequest, res) => {
  if (req.authUser!.role === 'admin' && req.authUser!.id === 0) {
    return res.json({ user: req.authUser });
  }

  evaluateOrderWindows(req.authUser!.id);

  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.authUser!.id) as any;
  const paymentAccounts = db
    .prepare(`SELECT * FROM payment_accounts WHERE user_id = ? ORDER BY is_primary DESC, id DESC`)
    .all(user.id);
  const paymentChangeRequests = db
    .prepare(`SELECT * FROM payment_change_requests WHERE user_id = ? ORDER BY id DESC LIMIT 10`)
    .all(user.id);
  const orders = db.prepare(`SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC`).all(user.id);
  const dailyLedgers = db
    .prepare(`SELECT * FROM daily_ledgers WHERE user_id = ? ORDER BY id DESC LIMIT 100`)
    .all(user.id);
  const transactions = db
    .prepare(`SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 100`)
    .all(user.id);
  const topups = db
    .prepare(`SELECT * FROM topup_requests WHERE user_id = ? ORDER BY id DESC LIMIT 50`)
    .all(user.id);
  const withdrawals = db
    .prepare(`SELECT * FROM withdraw_requests WHERE user_id = ? ORDER BY id DESC LIMIT 50`)
    .all(user.id);
  const referrals = db
    .prepare(
      `SELECT id, member_code, name, phone, referral_bonus_awarded, created_at FROM users WHERE referred_by_user_id = ? AND role = 'member' ORDER BY id DESC`
    )
    .all(user.id) as Array<any>;

  // Multi-Tier Team Breakdown: B (direct), C (2nd level), D (3rd level)
  const bIds = referrals.map((r) => r.id);
  const tierCMembers =
    bIds.length > 0
      ? (db
          .prepare(
            `SELECT id, member_code, name, phone, created_at FROM users
             WHERE referred_by_user_id IN (${bIds.map(() => '?').join(',')}) AND role = 'member'
             ORDER BY id DESC LIMIT 100`
          )
          .all(...bIds) as Array<any>)
      : [];
  const cIds = tierCMembers.map((r) => r.id);
  const tierDMembers =
    cIds.length > 0
      ? (db
          .prepare(
            `SELECT id, member_code, name, phone, created_at FROM users
             WHERE referred_by_user_id IN (${cIds.map(() => '?').join(',')}) AND role = 'member'
             ORDER BY id DESC LIMIT 100`
          )
          .all(...cIds) as Array<any>)
      : [];

  const [tierBPct, tierCPct, tierDPct] = getTierPercents();
  const [tierBFixed, tierCFixed, tierDFixed] = getTierFixedAmounts();

  const notifications = db
    .prepare(`SELECT * FROM notifications WHERE user_id = ? OR user_id IS NULL ORDER BY id DESC LIMIT 30`)
    .all(user.id);

  const todayPrefix = new Date().toISOString().slice(0, 10);
  const yesterdayDate = new Date(Date.now() - 86400 * 1000).toISOString().slice(0, 10);
  const todayReceived = (
    db
      .prepare(
        `SELECT COALESCE(SUM(scheduled_amount), 0) as total FROM daily_ledgers WHERE user_id = ? AND ledger_date = ? AND payment_status = 'received'`
      )
      .get(user.id, todayPrefix) as { total: number }
  ).total;
  const yesterdayReceived = (
    db
      .prepare(
        `SELECT COALESCE(SUM(scheduled_amount), 0) as total FROM daily_ledgers WHERE user_id = ? AND ledger_date = ? AND payment_status = 'received'`
      )
      .get(user.id, yesterdayDate) as { total: number }
  ).total;

  // Weekly Salary calculation (Monday 00:00 to Sunday 23:59 UTC/BD)
  const nowDate = new Date();
  const dayOfWeek = nowDate.getUTCDay(); // 0 = Sun, 1 = Mon
  const diffToMon = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  const monday = new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), nowDate.getUTCDate() + diffToMon));
  const weekStartIso = monday.toISOString();
  const weekKey = monday.toISOString().slice(0, 10);

  const weeklyInviteCount = (
    db
      .prepare(
        `SELECT COUNT(*) as cnt FROM users WHERE referred_by_user_id = ? AND created_at >= ?`
      )
      .get(user.id, weekStartIso) as { cnt: number }
  ).cnt;

  const claimedWeeklyRows = db
    .prepare(
      `SELECT tier_count, reward_amount, claimed_at FROM weekly_salary_claims WHERE user_id = ? AND week_key = ?`
    )
    .all(user.id, weekKey) as Array<{ tier_count: number; reward_amount: number; claimed_at: string }>;

  const purchaseRows = db
    .prepare(
      `SELECT product_id, COALESCE(SUM(quantity), 0) as qty
       FROM orders
       WHERE user_id = ? AND status NOT IN ('cancelled', 'refunded')
       GROUP BY product_id`
    )
    .all(user.id) as Array<{ product_id: number; qty: number }>;
  const productPurchaseCounts: Record<number, number> = {};
  for (const pr of purchaseRows) {
    productPurchaseCounts[pr.product_id] = Number(pr.qty || 0);
  }

  const supportRow = db
    .prepare(`SELECT COALESCE(SUM(unread_for_member), 0) as cnt FROM support_tickets WHERE user_id = ?`)
    .get(user.id) as { cnt: number } | undefined;

  let firebaseCustomToken: string | undefined;
  if (req.query.withFirebaseToken === '1' && user.firebase_uid) {
    const customTok = await createFirebaseMemberCustomToken(String(user.firebase_uid)).catch(() => null);
    if (customTok) firebaseCustomToken = customTok;
  }

  res.json({
    user: sanitizeUser(user),
    ...(firebaseCustomToken ? { firebaseCustomToken } : {}),
    paymentAccounts,
    paymentChangeRequests,
    orders,
    dailyLedgers,
    transactions,
    topups,
    withdrawals,
    referrals,
    teamTiers: {
      B: referrals,
      C: tierCMembers,
      D: tierDMembers,
      percents: { B: tierBPct, C: tierCPct, D: tierDPct },
      fixedAmounts: { B: tierBFixed, C: tierCFixed, D: tierDFixed },
    },
    notifications,
    todayReceived,
    yesterdayReceived,
    weeklySalary: {
      weekKey,
      weeklyInviteCount,
      claimedTiers: claimedWeeklyRows.map((c) => c.tier_count),
    },
    productPurchaseCounts,
    supportUnreadCount: Number(supportRow?.cnt || 0),
    serverNow: new Date().toISOString(),
  });
});

app.post('/api/weekly-salary/claim', requireAuth, requireActiveMember, (req: AuthenticatedRequest, res) => {
  const idemKey = extractIdempotencyKey(req);
  const replay = getIdempotentReplay('/api/weekly-salary/claim', req.authUser!.id, idemKey);
  if (replay) {
    return res.status(replay.statusCode).json(replay.payload);
  }

  return res.status(403).json({ error: 'সাপ্তাহিক বোনাস কার্যক্রম স্থায়ীভাবে বন্ধ করা হয়েছে।' });
});

// ============================================================================
// Target Bonus Feature (১০ দিনে ৭০,০০০ টাকা রিচার্জে ৮,০০০ টাকা বোনাস)
// ============================================================================
app.get('/api/target/status', requireAuth, (req: AuthenticatedRequest, res) => {
  const user = req.authUser!;
  const targetDays = Number(getSetting('target_days', ''));
  const targetRecharge = Number(getSetting('target_recharge_amount', ''));
  const targetBonus = Number(getSetting('target_bonus_amount', ''));
  if (
    !Number.isFinite(targetDays) ||
    targetDays < 1 ||
    !Number.isFinite(targetRecharge) ||
    targetRecharge <= 0 ||
    !Number.isFinite(targetBonus) ||
    targetBonus <= 0
  ) {
    return res.json({
      ok: true,
      configured: false,
      error: 'টার্গেট বোনাস সেটিংস (দিন, রিচার্জ, বোনাস) অ্যাডমিন প্যানেল থেকে এখনো সেট করা হয়নি।',
      targetDays: 0,
      targetRecharge: 0,
      targetBonus: 0,
      cycleIndex: 0,
      cycleStart: null,
      cycleEnd: null,
      daysRemaining: 0,
      totalRecharge: 0,
      completed: false,
      claimed: false,
    });
  }

  const createdAtMs = new Date(user.created_at || Date.now()).getTime();
  const nowMs = Date.now();
  const cycleMs = Math.floor(targetDays) * 86400000;
  const elapsedMs = Math.max(0, nowMs - createdAtMs);
  const cycleIndex = Math.floor(elapsedMs / cycleMs);
  const cycleStartMs = createdAtMs + cycleIndex * cycleMs;
  const cycleEndMs = cycleStartMs + cycleMs;
  const daysRemaining = Math.max(0, Math.ceil((cycleEndMs - nowMs) / 86400000));

  const myId = user.id;
  const myRefCode = user.referral_code || '';

  const tierB = db.prepare(
    myRefCode
      ? `SELECT id, referral_code FROM users WHERE referred_by_user_id = ? OR referred_by_code = ?`
      : `SELECT id, referral_code FROM users WHERE referred_by_user_id = ?`
  ).all(...(myRefCode ? [myId, myRefCode] : [myId])) as { id: number; referral_code: string }[];
  const tierBIds = tierB.map((u) => u.id);
  const tierBCodes = tierB.map((u) => u.referral_code).filter(Boolean);

  let tierC: { id: number; referral_code: string }[] = [];
  if (tierBIds.length > 0) {
    const phId = tierBIds.map(() => '?').join(',');
    if (tierBCodes.length > 0) {
      const phCode = tierBCodes.map(() => '?').join(',');
      tierC = db.prepare(
        `SELECT id, referral_code FROM users WHERE referred_by_user_id IN (${phId}) OR referred_by_code IN (${phCode})`
      ).all(...tierBIds, ...tierBCodes) as { id: number; referral_code: string }[];
    } else {
      tierC = db.prepare(
        `SELECT id, referral_code FROM users WHERE referred_by_user_id IN (${phId})`
      ).all(...tierBIds) as { id: number; referral_code: string }[];
    }
  }
  const tierCIds = tierC.map((u) => u.id);
  const tierCCodes = tierC.map((u) => u.referral_code).filter(Boolean);

  let tierD: { id: number; referral_code: string }[] = [];
  if (tierCIds.length > 0) {
    const phId = tierCIds.map(() => '?').join(',');
    if (tierCCodes.length > 0) {
      const phCode = tierCCodes.map(() => '?').join(',');
      tierD = db.prepare(
        `SELECT id, referral_code FROM users WHERE referred_by_user_id IN (${phId}) OR referred_by_code IN (${phCode})`
      ).all(...tierCIds, ...tierCCodes) as { id: number; referral_code: string }[];
    } else {
      tierD = db.prepare(
        `SELECT id, referral_code FROM users WHERE referred_by_user_id IN (${phId})`
      ).all(...tierCIds) as { id: number; referral_code: string }[];
    }
  }
  const tierDIds = tierD.map((u) => u.id);

  const allTeamIds = Array.from(new Set([myId, ...tierBIds, ...tierCIds, ...tierDIds]));
  const teamPlaceholders = allTeamIds.map(() => '?').join(',');

  const cycleStartIso = new Date(cycleStartMs).toISOString();
  const cycleEndIso = new Date(cycleEndMs).toISOString();

  const topupRow = db.prepare(
    `SELECT COALESCE(SUM(amount), 0) as total FROM topup_requests
     WHERE user_id IN (${teamPlaceholders}) AND status = 'approved' AND (
       (verified_at IS NOT NULL AND verified_at >= ? AND verified_at < ?)
       OR (verified_at IS NULL AND created_at >= ? AND created_at < ?)
     )`
  ).get(...allTeamIds, cycleStartIso, cycleEndIso, cycleStartIso, cycleEndIso) as { total: number };

  const totalRecharge = Math.round(Number(topupRow?.total || 0));

  const claimRow = db.prepare(
    `SELECT id FROM target_claims WHERE user_id = ? AND cycle_index = ?`
  ).get(myId, cycleIndex);

  res.json({
    ok: true,
    configured: true,
    targetDays: Math.floor(targetDays),
    targetRecharge,
    targetBonus,
    cycleIndex: cycleIndex + 1,
    cycleStart: cycleStartIso,
    cycleEnd: cycleEndIso,
    daysRemaining,
    totalRecharge,
    completed: totalRecharge >= targetRecharge,
    claimed: Boolean(claimRow),
  });
});

app.post('/api/target/claim', requireAuth, requireActiveMember, (req: AuthenticatedRequest, res) => {
  const user = req.authUser!;
  const targetDays = Number(getSetting('target_days', ''));
  const targetRecharge = Number(getSetting('target_recharge_amount', ''));
  const targetBonus = Number(getSetting('target_bonus_amount', ''));
  if (
    !Number.isFinite(targetDays) ||
    targetDays < 1 ||
    !Number.isFinite(targetRecharge) ||
    targetRecharge <= 0 ||
    !Number.isFinite(targetBonus) ||
    targetBonus <= 0
  ) {
    return res.status(400).json({ error: 'টার্গেট বোনাস সেটিংস (দিন, রিচার্জ, বোনাস) অ্যাডমিন প্যানেল থেকে সঠিকভাবে সেট করা নেই।' });
  }

  const createdAtMs = new Date(user.created_at || Date.now()).getTime();
  const nowMs = Date.now();
  const cycleMs = Math.floor(targetDays) * 86400000;
  const elapsedMs = Math.max(0, nowMs - createdAtMs);
  const cycleIndex = Math.floor(elapsedMs / cycleMs);
  const cycleStartMs = createdAtMs + cycleIndex * cycleMs;
  const cycleEndMs = cycleStartMs + cycleMs;

  const existingClaim = db.prepare(
    `SELECT id FROM target_claims WHERE user_id = ? AND cycle_index = ?`
  ).get(user.id, cycleIndex);
  if (existingClaim) {
    return res.status(400).json({ error: 'এই সাইকেলের টার্গেট বোনাস ইতিমধ্যে গ্রহণ করা হয়েছে।' });
  }

  const myId = user.id;
  const myRefCode = user.referral_code || '';

  const tierB = db.prepare(
    myRefCode
      ? `SELECT id, referral_code FROM users WHERE referred_by_user_id = ? OR referred_by_code = ?`
      : `SELECT id, referral_code FROM users WHERE referred_by_user_id = ?`
  ).all(...(myRefCode ? [myId, myRefCode] : [myId])) as { id: number; referral_code: string }[];
  const tierBIds = tierB.map((u) => u.id);
  const tierBCodes = tierB.map((u) => u.referral_code).filter(Boolean);

  let tierC: { id: number; referral_code: string }[] = [];
  if (tierBIds.length > 0) {
    const phId = tierBIds.map(() => '?').join(',');
    if (tierBCodes.length > 0) {
      const phCode = tierBCodes.map(() => '?').join(',');
      tierC = db.prepare(
        `SELECT id, referral_code FROM users WHERE referred_by_user_id IN (${phId}) OR referred_by_code IN (${phCode})`
      ).all(...tierBIds, ...tierBCodes) as { id: number; referral_code: string }[];
    } else {
      tierC = db.prepare(
        `SELECT id, referral_code FROM users WHERE referred_by_user_id IN (${phId})`
      ).all(...tierBIds) as { id: number; referral_code: string }[];
    }
  }
  const tierCIds = tierC.map((u) => u.id);
  const tierCCodes = tierC.map((u) => u.referral_code).filter(Boolean);

  let tierD: { id: number; referral_code: string }[] = [];
  if (tierCIds.length > 0) {
    const phId = tierCIds.map(() => '?').join(',');
    if (tierCCodes.length > 0) {
      const phCode = tierCCodes.map(() => '?').join(',');
      tierD = db.prepare(
        `SELECT id, referral_code FROM users WHERE referred_by_user_id IN (${phId}) OR referred_by_code IN (${phCode})`
      ).all(...tierCIds, ...tierCCodes) as { id: number; referral_code: string }[];
    } else {
      tierD = db.prepare(
        `SELECT id, referral_code FROM users WHERE referred_by_user_id IN (${phId})`
      ).all(...tierCIds) as { id: number; referral_code: string }[];
    }
  }
  const tierDIds = tierD.map((u) => u.id);

  const allTeamIds = Array.from(new Set([myId, ...tierBIds, ...tierCIds, ...tierDIds]));
  const teamPlaceholders = allTeamIds.map(() => '?').join(',');

  const cycleStartIso = new Date(cycleStartMs).toISOString();
  const cycleEndIso = new Date(cycleEndMs).toISOString();

  const topupRow = db.prepare(
    `SELECT COALESCE(SUM(amount), 0) as total FROM topup_requests
     WHERE user_id IN (${teamPlaceholders}) AND status = 'approved' AND (
       (verified_at IS NOT NULL AND verified_at >= ? AND verified_at < ?)
       OR (verified_at IS NULL AND created_at >= ? AND created_at < ?)
     )`
  ).get(...allTeamIds, cycleStartIso, cycleEndIso, cycleStartIso, cycleEndIso) as { total: number };

  const totalRecharge = Math.round(Number(topupRow?.total || 0));
  if (totalRecharge < targetRecharge) {
    return res.status(400).json({
      error: `টার্গেট এখনও অপূর্ণ। লক্ষ্য: ৳${targetRecharge.toLocaleString()}, বর্তমান রিচার্জ: ৳${totalRecharge.toLocaleString()}।`,
    });
  }

  const now = new Date().toISOString();
  const txNumber = `TRG-${cycleIndex + 1}-${Date.now()}`;

  const claimTrx = db.transaction(() => {
    db.prepare(
      `INSERT INTO target_claims (user_id, cycle_index, reward_amount, claimed_at) VALUES (?, ?, ?, ?)`
    ).run(user.id, cycleIndex, targetBonus, now);

    const freshUser = db.prepare(`SELECT wallet_balance FROM users WHERE id = ?`).get(user.id) as {
      wallet_balance: number;
    };
    const newBal = Math.round(((freshUser?.wallet_balance || 0) + targetBonus) * 100) / 100;

    db.prepare(`UPDATE users SET wallet_balance = ? WHERE id = ?`).run(newBal, user.id);

    db.prepare(
      `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
       VALUES (?, ?, 'target_bonus', ?, ?, 'completed', ?, ?, ?)`
    ).run(
      txNumber,
      user.id,
      targetBonus,
      newBal,
      `target_cycle_${cycleIndex}`,
      `টার্গেট বোনাস (${cycleIndex + 1}ম সাইকেল - ${Math.floor(targetDays)} দিনে ৳${targetRecharge.toLocaleString()} রিচার্জ)`,
      now
    );

    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at) VALUES (?, ?, ?, 'bonus', ?)`
    ).run(
      user.id,
      'অভিনন্দন! টার্গেট বোনাস সফল',
      `আপনার ${cycleIndex + 1}ম সাইকেলের টার্গেট সফলভাবে সম্পন্ন হওয়ায় ৳${targetBonus.toLocaleString()} বোনাস আপনার ব্যালেন্সে যুক্ত হয়েছে।`,
      now
    );
  });
  claimTrx();
  const updatedTargetUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(user.id);

  return res.json({
    ok: true,
    rewardAmount: targetBonus,
    cycleIndex: cycleIndex + 1,
    user: sanitizeUser(updatedTargetUser),
    message: `অভিনন্দন! ৳${targetBonus.toLocaleString()} টার্গেট বোনাস সফলভাবে গ্রহণ করা হয়েছে।`,
  });
});

const TIMED_BONUS_HOURS = [10, 17, 21] as const;

function getDhakaParts(date = new Date()): { dateStr: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const hourNum = Number(map.hour === '24' ? '0' : map.hour || 0);
  return {
    dateStr: `${map.year}-${map.month}-${map.day}`,
    hour: hourNum,
    minute: Number(map.minute || 0),
  };
}

function getCurrentAndNextTimedSlot(): {
  slotKey: string;
  dropDate: string;
  slotHour: number;
  slotLabel: string;
  nextSlotLabel: string;
} {
  const now = new Date();
  const dhaka = getDhakaParts(now);

  let dropDate = dhaka.dateStr;
  let slotHour = 21;
  let nextSlotLabel = 'সকাল ১০:০০';

  if (dhaka.hour >= 21) {
    slotHour = 21;
    nextSlotLabel = 'আগামীকাল সকাল ১০:০০';
  } else if (dhaka.hour >= 17) {
    slotHour = 17;
    nextSlotLabel = 'রাত ৯:০০';
  } else if (dhaka.hour >= 10) {
    slotHour = 10;
    nextSlotLabel = 'বিকাল ৫:০০';
  } else {
    // Before 10:00 AM Dhaka time -> previous day's 21:00 drop remains active until 10:00 AM
    const yest = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    dropDate = getDhakaParts(yest).dateStr;
    slotHour = 21;
    nextSlotLabel = 'আজ সকাল ১০:০০';
  }

  const slotLabel =
    slotHour === 10 ? 'সকাল ১০:০০' : slotHour === 17 ? 'বিকাল ৫:০০' : 'রাত ৯:০০';

  return {
    slotKey: `${dropDate}_${slotHour}`,
    dropDate,
    slotHour,
    slotLabel,
    nextSlotLabel,
  };
}

function ensureActiveTimedBonusCode() {
  const info = getCurrentAndNextTimedSlot();
  let row = db.prepare(`SELECT * FROM timed_bonus_codes WHERE slot_key = ?`).get(info.slotKey) as any;
  if (!row) {
    let candidate = '';
    for (let attempt = 0; attempt < 50; attempt++) {
      const digits = crypto.randomInt(10000, 100000);
      const code = `FRUVELLA${digits}`;
      const exists = db.prepare(`SELECT id FROM timed_bonus_codes WHERE UPPER(code) = UPPER(?)`).get(code);
      if (!exists) {
        candidate = code;
        break;
      }
    }
    if (!candidate) {
      candidate = `FRUVELLA${String(Date.now()).slice(-5)}`;
    }
    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT OR IGNORE INTO timed_bonus_codes (code, slot_key, drop_date, slot_hour, max_claims, claimed_count, created_at)
       VALUES (?, ?, ?, ?, 50000, 0, ?)`
    ).run(candidate, info.slotKey, info.dropDate, info.slotHour, nowIso);
    row = db.prepare(`SELECT * FROM timed_bonus_codes WHERE slot_key = ?`).get(info.slotKey) as any;
  }
  return { ...info, row };
}

app.get('/api/bonus-codes/status', requireAuth, requirePasswordChanged, (req: AuthenticatedRequest, res) => {
  const { slotLabel, nextSlotLabel, row } = ensureActiveTimedBonusCode();
  const claim = db
    .prepare(`SELECT amount, claimed_at FROM timed_bonus_claims WHERE code_id = ? AND user_id = ?`)
    .get(row.id, req.authUser!.id) as { amount: number; claimed_at: string } | undefined;

  res.json({
    ok: true,
    hasActiveCode: true,
    activeCode: null,
    slotLabel,
    slotHourLabel: slotLabel,
    nextSlotLabel,
    nextDropLabel: nextSlotLabel,
    maxClaims: Number(row.max_claims || 50000),
    claimedCount: Number(row.claimed_count || 0),
    remainingClaims: Math.max(0, Number(row.max_claims || 50000) - Number(row.claimed_count || 0)),
    claimedByMe: Boolean(claim),
    alreadyClaimed: Boolean(claim),
    claimedAmount: claim ? Number(claim.amount) : 0,
    claimedReward: claim ? Number(claim.amount) : 0,
    scheduleLabels: ['সকাল ১০:০০', 'বিকাল ৫:০০', 'রাত ৯:০০'],
  });
});

app.post('/api/bonus-codes/claim', requireAuth, requireActiveMember, async (req: AuthenticatedRequest, res) => {
  const idemKey = extractIdempotencyKey(req);
  const replay = getIdempotentReplay('/api/bonus-codes/claim', req.authUser!.id, idemKey);
  if (replay) {
    return res.status(replay.statusCode).json(replay.payload);
  }

  const entered = String(req.body?.code || '').trim().toUpperCase();
  if (!entered) {
    return res.status(400).json({ error: 'অনুগ্রহ করে বোনাস কোডটি লিখুন।' });
  }

  const active = ensureActiveTimedBonusCode();
  const targetRow =
    (db.prepare(`SELECT * FROM timed_bonus_codes WHERE UPPER(code) = UPPER(?)`).get(entered) as any) ||
    null;

  if (!targetRow || targetRow.slot_key !== active.row.slot_key) {
    return res.status(400).json({
      error: 'এই কোডটি বর্তমানে সক্রিয় নয় অথবা সময়সীমা শেষ হয়েছে।',
    });
  }

  const already = db
    .prepare(`SELECT id, amount FROM timed_bonus_claims WHERE code_id = ? AND user_id = ?`)
    .get(targetRow.id, req.authUser!.id) as { id: number; amount: number } | undefined;
  if (already) {
    return res.status(400).json({
      error: `এই কোড থেকে আপনি ইতিমধ্যে ৳${Number(already.amount).toFixed(2)} গ্রহণ করেছেন।`,
    });
  }

  // Strictly 1.00 to 5.00 BDT (never > 5)
  const rewardPaisa = crypto.randomInt(100, 501);
  const rewardAmount = Math.round(rewardPaisa) / 100;
  const now = new Date().toISOString();
  const txNumber = generateUniqueCode('BNC');

  let claimedBalance = 0;
  let limitReached = false;

  const trx = db.transaction(() => {
    const upd = db
      .prepare(
        `UPDATE timed_bonus_codes
         SET claimed_count = claimed_count + 1
         WHERE id = ? AND claimed_count < max_claims`
      )
      .run(targetRow.id);

    if (upd.changes === 0) {
      limitReached = true;
      return;
    }

    db.prepare(
      `INSERT INTO timed_bonus_claims (code_id, code, user_id, amount, claimed_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(targetRow.id, targetRow.code, req.authUser!.id, rewardAmount, now);

    const user = db
      .prepare(`SELECT wallet_balance, product_bonus_total FROM users WHERE id = ?`)
      .get(req.authUser!.id) as {
      wallet_balance: number;
      product_bonus_total?: number;
    };
    claimedBalance = Math.round((Number(user.wallet_balance) + rewardAmount) * 100) / 100;
    const nextBonusTotal = Math.round((Number(user.product_bonus_total || 0) + rewardAmount) * 100) / 100;
    db.prepare(`UPDATE users SET wallet_balance = ?, product_bonus_total = ? WHERE id = ?`).run(
      claimedBalance,
      nextBonusTotal,
      req.authUser!.id
    );

    db.prepare(
      `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
       VALUES (?, ?, 'product_bonus', ?, ?, 'completed', ?, ?, ?)`
    ).run(
      txNumber,
      req.authUser!.id,
      rewardAmount,
      claimedBalance,
      targetRow.code,
      `দৈনিক বোনাস কোড (${targetRow.code})`,
      now
    );

    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at)
       VALUES (?, ?, ?, 'notice', ?)`
    ).run(
      req.authUser!.id,
      'বোনাস কোড পুরস্কার যুক্ত হয়েছে',
      `অভিনন্দন! কোড ${targetRow.code} ব্যবহার করে ৳${rewardAmount.toFixed(2)} আপনার ওয়ালেটে যুক্ত হয়েছে।`,
      now
    );
  });

  trx();
  if (limitReached) {
    return res.status(400).json({ error: 'এই কোডের ৫০,০০০ সীমা ইতিমধ্যে পূর্ণ হয়েছে। পরবর্তী কোডের জন্য অপেক্ষা করুন।' });
  }

  const syncedToFirestore = await syncTimedBonusToFirestoreAdmin({
    uid: req.authUser?.firebase_uid,
    code: targetRow.code,
    amount: rewardAmount,
    txNumber,
    claimedAtIso: now,
  }).catch(() => false);

  const updatedBonusUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.authUser!.id);
  const respPayload = {
    ok: true,
    code: targetRow.code,
    amount: rewardAmount,
    txNumber,
    syncedToFirestore,
    walletBalance: claimedBalance,
    user: sanitizeUser(updatedBonusUser),
    tx: {
      id: Date.now(),
      tx_number: txNumber,
      type: 'product_bonus',
      amount: rewardAmount,
      balance_after: claimedBalance,
      status: 'completed',
      reference_id: targetRow.code,
      description_bn: `দৈনিক বোনাস কোড (${targetRow.code})`,
      created_at: now,
    },
    message: `অভিনন্দন! ৳${rewardAmount.toFixed(2)} আপনার ওয়ালেটে যুক্ত হয়েছে।`,
  };
  saveIdempotencyResponse('/api/bonus-codes/claim', req.authUser!.id, idemKey, 200, respPayload);
  res.json(respPayload);
});

app.post(
  '/api/notifications/:id/ack',
  requireAuth,
  requirePasswordChanged,
  async (req: AuthenticatedRequest, res) => {
    const rawParam = decodeURIComponent(String(req.params.id || '')).trim();
    const numericId = Number(rawParam);
    const bodyDocId = typeof req.body?.docId === 'string' ? req.body.docId.trim() : '';
    const bodyTxNumber = typeof req.body?.txNumber === 'string' ? req.body.txNumber.trim() : '';
    const nowIso = new Date().toISOString();

    if (/^\d+$/.test(rawParam) && Number.isFinite(numericId) && numericId > 0) {
      const upd = db
        .prepare(`UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?`)
        .run(numericId, req.authUser!.id);
      if (upd.changes > 0) {
        return res.json({ ok: true, id: numericId, acknowledged_at: nowIso });
      }
    }

    const fsDocId = bodyDocId || rawParam;
    if (/^[a-zA-Z0-9_-]{3,128}$/.test(fsDocId)) {
      const memberUid = String(req.authUser!.firebase_uid || '').trim();
      if (memberUid) {
        try {
          const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
          if (fs.existsSync(cfgPath)) {
            const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
            const projectId = String(parsed?.projectId || '').trim();
            const databaseId = String(parsed?.firestoreDatabaseId || '').trim();
            if (projectId && projectId !== 'remixed-project-id') {
              const fbApp = getApps().length ? getApp() : initializeApp({ projectId });
              const admDb =
                databaseId && databaseId !== '(default)'
                  ? getAdminFirestore(fbApp, databaseId)
                  : getAdminFirestore(fbApp);
              const ref = admDb.collection('notifications').doc(fsDocId);
              const snap = await ref.get();
              if (snap.exists && snap.data()?.uid === memberUid) {
                await ref.update({
                  is_read: 1,
                  acknowledged_at: nowIso,
                  updatedAt: FieldValue.serverTimestamp(),
                });
                return res.json({ ok: true, id: fsDocId, acknowledged_at: nowIso });
              }
              if (bodyTxNumber || typeof req.body?.bodyBn === 'string') {
                const qSnap = await admDb
                  .collection('notifications')
                  .where('uid', '==', memberUid)
                  .limit(50)
                  .get();
                let updated = 0;
                for (const d of qSnap.docs) {
                  const nd = d.data() || {};
                  if (nd.is_read === 1 || nd.is_read === true) continue;
                  if (
                    d.id === fsDocId ||
                    (bodyTxNumber && nd.deduct_meta?.txNumber === bodyTxNumber) ||
                    (typeof req.body?.bodyBn === 'string' &&
                      req.body.bodyBn.trim() &&
                      String(nd.body_bn || '').trim() === req.body.bodyBn.trim())
                  ) {
                    await d.ref.update({
                      is_read: 1,
                      acknowledged_at: nowIso,
                      updatedAt: FieldValue.serverTimestamp(),
                    });
                    updated += 1;
                  }
                }
                if (updated > 0) {
                  return res.json({ ok: true, id: fsDocId, updated, acknowledged_at: nowIso });
                }
              }
            }
          }
        } catch (err) {
          console.error('[notification-ack] Firestore admin update failed:', err);
        }
      }

      if (typeof req.body?.bodyBn === 'string' && req.body.bodyBn.trim()) {
        const sqlUpd = db
          .prepare(`UPDATE notifications SET is_read = 1 WHERE user_id = ? AND category = 'debit_notice' AND body_bn = ?`)
          .run(req.authUser!.id, req.body.bodyBn.trim());
        if (sqlUpd.changes > 0) {
          return res.json({ ok: true, id: fsDocId, acknowledged_at: nowIso });
        }
      }

      return res.status(404).json({ error: 'বিজ্ঞপ্তি পাওয়া যায়নি।' });
    }

    return res.status(400).json({ error: 'বিজ্ঞপ্তি আইডি সঠিক নয়।' });
  }
);

app.post('/api/internal/referral-balance-after', requireAuth, requireActiveMember, async (req: AuthenticatedRequest, res) => {
  try {
    const memberUid = String(req.authUser?.firebase_uid || '').trim();
    const orderNumber = String(req.body?.orderNumber || '').trim();
    const rawTxNumbers: unknown[] = Array.isArray(req.body?.txNumbers) ? req.body.txNumbers : [];
    const txNumbers = Array.from(
      new Set(
        rawTxNumbers
          .map((t) => String(t || '').trim())
          .filter((t) => /^(RFB_FIRST_|RF[BCD]_)[a-zA-Z0-9_\-]+$/.test(t))
      )
    ).slice(0, 10);
    if (!memberUid || !orderNumber || txNumbers.length === 0) {
      return res.json({ ok: true, updated: 0 });
    }

    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return res.json({ ok: true, updated: 0 });
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const projectId = String(parsed?.projectId || '').trim();
    const databaseId = String(parsed?.firestoreDatabaseId || '').trim();
    if (!projectId || projectId === 'remixed-project-id') {
      return res.json({ ok: true, updated: 0 });
    }

    const fbApp = getApps().length ? getApp() : initializeApp({ projectId });
    const admDb =
      databaseId && databaseId !== '(default)'
        ? getAdminFirestore(fbApp, databaseId)
        : getAdminFirestore(fbApp);

    // Verify caller owns the order referenced by these referral bonus transactions
    const orderSnap = await admDb.collection('members').doc(memberUid).collection('orders').doc(orderNumber).get();
    if (!orderSnap.exists) {
      return res.status(403).json({ error: 'Order ownership verification failed.' });
    }

    let updated = 0;
    await admDb.runTransaction(async (tx) => {
      const txRefs = txNumbers.map((txNum) => admDb.collection('transactions').doc(txNum));
      const txSnaps = await Promise.all(txRefs.map((r) => tx.get(r)));
      const pendingByUpline = new Map<string, Array<{ ref: any; amount: number }>>();
      for (const s of txSnaps) {
        if (!s.exists) continue;
        const d = s.data() || {};
        if (d.type !== 'referral_bonus') continue;
        if (String(d.reference_id || '') !== orderNumber) continue;
        // Never alter existing non-null historical balances
        if (d.balance_after !== null && d.balance_after !== undefined) continue;
        const uplineUid = String(d.uid || '').trim();
        const amt = Number(d.amount || 0);
        if (!uplineUid || !Number.isFinite(amt) || amt <= 0) continue;
        const list = pendingByUpline.get(uplineUid) || [];
        list.push({ ref: s.ref, amount: amt });
        pendingByUpline.set(uplineUid, list);
      }
      if (pendingByUpline.size === 0) return;

      const uplineIds = Array.from(pendingByUpline.keys());
      const uplineSnaps = await Promise.all(uplineIds.map((id) => tx.get(admDb.collection('members').doc(id))));
      for (let i = 0; i < uplineIds.length; i++) {
        const uSnap = uplineSnaps[i];
        if (!uSnap.exists) continue;
        let runningBal = Math.round(Number(uSnap.data()?.wallet_balance || 0) * 100) / 100;
        const items = pendingByUpline.get(uplineIds[i]) || [];
        // Assign exact post-bonus balances backwards from the upline's live wallet balance
        for (let j = items.length - 1; j >= 0; j--) {
          const item = items[j];
          tx.update(item.ref, { balance_after: runningBal });
          runningBal = Math.max(0, Math.round((runningBal - item.amount) * 100) / 100);
          updated++;
        }
      }
    });

    return res.json({ ok: true, updated });
  } catch (err: any) {
    console.warn('[referral-balance-after] sync skipped:', err?.message || err);
    return res.json({ ok: false, updated: 0 });
  }
});

app.post(
  '/api/notifications/read-all',
  requireAuth,
  requirePasswordChanged,
  (req: AuthenticatedRequest, res) => {
    db.prepare(`UPDATE notifications SET is_read = 1 WHERE user_id = ? AND category != 'debit_notice'`).run(
      req.authUser!.id
    );
    res.json({ ok: true });
  }
);

async function syncApprovedPaymentAccountToFirestoreAdmin(opts: {
  firebaseUid?: string | null;
  method: string;
  accountHolder: string;
  accountNumber: string;
  autoCode: string;
  nowIso: string;
}): Promise<boolean> {
  const uid = String(opts.firebaseUid || '').trim();
  if (!uid) return false;
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (!fs.existsSync(cfgPath)) return false;
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    const projectId = String(parsed?.projectId || '').trim();
    const databaseId = String(parsed?.firestoreDatabaseId || '').trim();
    if (!projectId || projectId === 'remixed-project-id' || databaseId === 'remixed-firestore-database-id') {
      return false;
    }
    const fbApp = getApps().length ? getApp() : initializeApp({ projectId });
    const admDb =
      databaseId && databaseId !== '(default)'
        ? getAdminFirestore(fbApp, databaseId)
        : getAdminFirestore(fbApp);

    const existingSnap = await admDb
      .collection('payment_accounts')
      .where('uid', '==', uid)
      .limit(1)
      .get();
    if (!existingSnap.empty) {
      return false;
    }

    const docId = `pa_${uid}_${opts.accountNumber}`;
    await admDb.collection('payment_accounts').doc(docId).set({
      docId,
      uid,
      method: opts.method === 'nagad' ? 'nagad' : 'bkash',
      account_number: opts.accountNumber,
      account_holder: opts.accountHolder,
      approval_status: 'approved',
      is_primary: true,
      auto_code: opts.autoCode,
      created_at: opts.nowIso,
      updated_at: opts.nowIso,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return true;
  } catch (err: any) {
    console.warn('[payment-accounts] Admin Firestore sync failed:', err?.message || err);
    return false;
  }
}

app.post('/api/payment-accounts', requireAuth, requireActiveMember, async (req: AuthenticatedRequest, res) => {
  const { method, accountHolder, accountNumber, otpCode } = req.body || {};
  if (!['bkash', 'nagad'].includes(method)) {
    return res.status(400).json({ error: 'শুধুমাত্র বিকাশ অথবা নগদ মাধ্যম নির্বাচন করুন।' });
  }
  const cleanHolder = String(accountHolder || '').trim();
  const normalizedNum = normalizeBdPhone(String(accountNumber || ''));
  if (!cleanHolder || !normalizedNum) {
    return res.status(400).json({ error: 'অ্যাকাউন্টধারীর নাম ও সঠিক ১১ সংখ্যার বিকাশ/নগদ নম্বর দিন।' });
  }

  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.authUser!.id) as any;
  const now = new Date().toISOString();

  let otpResult: { ok: true; otpId: number } | { ok: false; status: number; error: string } = {
    ok: false,
    status: 400,
    error: 'OTP যাচাই ব্যর্থ হয়েছে।',
  };
  const trx = db.transaction(() => {
    otpResult = verifyAndConsumeSingleUseOtp(user.id, String(otpCode || ''), ['payment_account_change']);
    if (!otpResult.ok) return;

    const existingAny = db
      .prepare(`SELECT id, approval_status FROM payment_accounts WHERE user_id = ? AND approval_status != 'rejected' ORDER BY id ASC LIMIT 1`)
      .get(user.id) as { id: number; approval_status?: string } | undefined;

    if (existingAny) {
      otpResult = {
        ok: false,
        status: 403,
        error: resolveEffectiveTelegramUrl(
          getSetting('telegram_enabled', 'false'),
          getSetting('telegram_group_link', '')
        )
          ? 'আপনার এই পেজটি লক আছে। আপনি যদি বিকাশ অথবা নগদ নম্বর পরিবর্তন করতে চান, তাহলে অ্যাডমিনের সাথে যোগাযোগ করুন। গ্রাহক সেবার জন্য টেলিগ্রামে অথবা অনলাইন গ্রাহক সেবায় যোগাযোগ করুন, তারা যাচাই করে আপনাকে সাহায্য করবেন। নিজে থেকে নম্বর পরিবর্তন করা যাবে না।'
          : 'আপনার এই পেজটি লক আছে। আপনি যদি বিকাশ অথবা নগদ নম্বর পরিবর্তন করতে চান, তাহলে অ্যাডমিনের সাথে যোগাযোগ করুন। গ্রাহক সেবার জন্য অনলাইন গ্রাহক সেবায় যোগাযোগ করুন, তারা যাচাই করে আপনাকে সাহায্য করবেন। নিজে থেকে নম্বর পরিবর্তন করা যাবে না।',
      };
      return;
    }

    db.prepare(
      `INSERT INTO payment_accounts (
        user_id, method, account_holder, account_number, bank_name, branch_name, routing_number,
        is_primary, verified_via_otp_id, approval_status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, NULL, NULL, NULL, 1, ?, 'approved', ?, ?)`
    ).run(user.id, method, cleanHolder, normalizedNum, otpResult.otpId, now, now);
  });
  trx();

  if (!otpResult.ok) {
    return res.status(otpResult.status).json({ error: otpResult.error });
  }

  const autoCode = generateUniqueCode('ACC');
  const firestoreSynced = await syncApprovedPaymentAccountToFirestoreAdmin({
    firebaseUid: user?.firebase_uid || null,
    method,
    accountHolder: cleanHolder,
    accountNumber: normalizedNum,
    autoCode,
    nowIso: now,
  });

  res.json({
    ok: true,
    autoCode,
    firestoreSynced,
    paymentAccount: {
      method,
      account_holder: cleanHolder,
      account_number: normalizedNum,
      approval_status: 'approved',
      is_primary: 1,
      updated_at: now,
    },
    message: `বিকাশ/নগদ নম্বর OTP যাচাইসহ সাথে সাথে সক্রিয় হয়েছে! অ্যাকাউন্ট কোড: ${autoCode}`,
  });
});

export type MerchantAccountType = 'personal' | 'agent' | 'payment';

export interface MerchantEntry {
  id: string;
  number: string;
  label?: string;
  account_type?: MerchantAccountType;
  enabled: boolean;
  isPrimary?: boolean;
}

function normalizeMerchantAccountType(v: unknown): MerchantAccountType {
  return v === 'agent' || v === 'payment' ? v : 'personal';
}

function normalizeMerchantWalletNumber(raw: unknown): string | null {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return null;
  const bd = normalizeBdPhone(cleaned);
  if (bd) return bd;
  const digits = cleaned.replace(/[\s-]/g, '');
  if (/^\d{5,16}$/.test(digits)) return digits;
  return null;
}

function getChannelMerchantConfig(channel: 'bkash' | 'nagad'): MerchantEntry[] {
  const cfgKey = `${channel}_merchants_config`;
  const rawCfg = getSetting(cfgKey, '');
  if (rawCfg !== '') {
    try {
      const parsed = JSON.parse(rawCfg);
      if (Array.isArray(parsed)) {
        return parsed
          .map((item: any, idx: number) => ({
            id: String(item?.id || `${channel}-${idx + 1}`),
            number: String(item?.number || '').trim(),
            label: item?.label ? String(item.label).trim() : '',
            account_type: normalizeMerchantAccountType(item?.account_type),
            enabled: item?.enabled !== false,
            isPrimary: Boolean(item?.isPrimary),
          }))
          .filter((x) => x.number.length > 0);
      }
    } catch {
      // fall through to legacy list
    }
  }

  const listKey = `${channel}_merchants_list`;
  const rawList = getSetting(listKey, '');
  if (rawList !== '') {
    try {
      const parsed = JSON.parse(rawList);
      if (Array.isArray(parsed)) {
        return parsed
          .map((x, idx) => ({
            id: `${channel}-${idx + 1}`,
            number: String(x || '').trim(),
            label: idx === 0 ? 'প্রধান নম্বর' : `নম্বর ${idx + 1}`,
            account_type: 'personal' as MerchantAccountType,
            enabled: true,
            isPrimary: idx === 0,
          }))
          .filter((x) => x.number.length > 0);
      }
    } catch {
      // ignore
    }
  }

  const fallbackVal = getSetting(`${channel}_merchant`, '').trim();
  return fallbackVal
    ? [{ id: `${channel}-1`, number: fallbackVal, label: 'প্রধান নম্বর', account_type: 'personal', enabled: true, isPrimary: true }]
    : [];
}

function saveChannelMerchantConfig(channel: 'bkash' | 'nagad', entries: MerchantEntry[]) {
  const cleaned: MerchantEntry[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    const num = String(e.number || '').trim();
    if (!num || seen.has(num)) continue;
    seen.add(num);
    cleaned.push({
      id: String(e.id || `${channel}-${crypto.randomBytes(3).toString('hex')}`),
      number: num,
      label: String(e.label || '').trim(),
      account_type: normalizeMerchantAccountType(e.account_type),
      enabled: e.enabled !== false,
      isPrimary: Boolean(e.isPrimary),
    });
  }

  const enabledOnes = cleaned.filter((e) => e.enabled);
  if (enabledOnes.length > 0 && !enabledOnes.some((e) => e.isPrimary)) {
    enabledOnes[0].isPrimary = true;
  }
  const primaryNumber =
    enabledOnes.find((e) => e.isPrimary)?.number || enabledOnes[0]?.number || '';

  setSetting(`${channel}_merchants_config`, JSON.stringify(cleaned));
  setSetting(`${channel}_merchants_list`, JSON.stringify(enabledOnes.map((e) => e.number)));
  setSetting(`${channel}_merchant`, primaryNumber);
}

function getChannelMerchantList(channel: 'bkash' | 'nagad'): string[] {
  if (getSetting(`${channel}_enabled`, 'true') !== 'true') {
    return [];
  }
  return getChannelMerchantConfig(channel)
    .filter((e) => e.enabled)
    .map((e) => e.number);
}

function getActiveRotatedMerchantEntry(channel: 'bkash' | 'nagad', advance = false): MerchantEntry | null {
  if (getSetting(`${channel}_enabled`, 'true') !== 'true') {
    return null;
  }
  const enabledEntries = getChannelMerchantConfig(channel).filter((e) => e.enabled);
  if (enabledEntries.length === 0) return null;

  const mode = getSetting(`${channel}_selection_mode`, 'rotate');
  if (mode === 'primary') {
    return enabledEntries.find((e) => e.isPrimary) || enabledEntries[0] || null;
  }

  const idxKey = `${channel}_rotate_idx`;
  const currentIdx = Number(getSetting(idxKey, '0')) || 0;
  const chosen = enabledEntries[currentIdx % enabledEntries.length] || enabledEntries[0];
  if (advance && enabledEntries.length > 1) {
    setSetting(idxKey, String((currentIdx + 1) % enabledEntries.length));
  }
  return chosen || null;
}

function getActiveRotatedMerchant(channel: 'bkash' | 'nagad', advance = false): string {
  return getActiveRotatedMerchantEntry(channel, advance)?.number || '';
}

app.get('/api/topups/active-numbers', requireAuth, (_req, res) => {
  const advance = _req.query.rotate === '1';
  const bkashEnabled = getSetting('bkash_enabled', 'true') === 'true';
  const nagadEnabled = getSetting('nagad_enabled', 'true') === 'true';
  const bkEntry = getActiveRotatedMerchantEntry('bkash', advance);
  const ngEntry = getActiveRotatedMerchantEntry('nagad', advance);
  const bkash = bkEntry?.number || '';
  const nagad = ngEntry?.number || '';
  const bkashType = normalizeMerchantAccountType(bkEntry?.account_type);
  const nagadType = normalizeMerchantAccountType(ngEntry?.account_type);
  res.json({
    bkash,
    nagad,
    bkashType,
    nagadType,
    bkashEnabled,
    nagadEnabled,
    bkashSelectionMode: getSetting('bkash_selection_mode', 'rotate'),
    nagadSelectionMode: getSetting('nagad_selection_mode', 'rotate'),
    activeNumbers: { bkash, nagad },
    activeAccountTypes: { bkash: bkashType, nagad: nagadType },
  });
});

function generateUniqueFruvellaRequestNumber(): string {
  const existsTopup = db.prepare(`SELECT 1 FROM topup_requests WHERE request_number = ?`);
  const existsWithdraw = db.prepare(`SELECT 1 FROM withdraw_requests WHERE request_number = ?`);
  for (let attempt = 0; attempt < 50; attempt++) {
    const code = crypto.randomInt(100000, 1000000);
    const candidate = `FRUVELLA-${code}`;
    if (!existsTopup.get(candidate) && !existsWithdraw.get(candidate)) {
      return candidate;
    }
  }
  throw new Error('অনুরোধ নম্বর তৈরি করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।');
}

app.post('/api/topups', requireAuth, requireActiveMember, (req: AuthenticatedRequest, res) => {
  const idemKey = extractIdempotencyKey(req);
  const replay = getIdempotentReplay('topup_create', req.authUser!.id, idemKey);
  if (replay) return res.status(replay.statusCode).json(replay.payload);

  if (getSetting('maintenance_mode', 'false') === 'true') {
    return res.status(503).json({
      error: getSetting('maintenance_message', 'সিস্টেম রক্ষণাবেক্ষণ চলছে। কিছুক্ষণ পর চেষ্টা করুন।'),
    });
  }
  if (getSetting('topup_enabled', 'true') !== 'true') {
    return res.status(403).json({ error: 'বর্তমানে টপ-আপ সেবা সাময়িকভাবে বন্ধ রয়েছে।' });
  }
  const { amount, channel, trxId, submittedWalletNumber, senderNumber, screenshotUrl } = req.body || {};
  const numericAmount = Number(amount);
  const minTopup = Number(getSetting('min_topup', ''));
  if (!Number.isFinite(minTopup) || minTopup <= 0) {
    return res.status(400).json({ error: 'ন্যূনতম টপ-আপ সীমা অ্যাডমিন প্যানেল থেকে সঠিকভাবে সেট করা নেই।' });
  }
  if (!Number.isFinite(numericAmount) || numericAmount < minTopup) {
    return res.status(400).json({ error: `সর্বনিম্ন টপ-আপ পরিমাণ ৳${minTopup}।` });
  }
  if (!['bkash', 'nagad'].includes(channel)) {
    return res.status(400).json({ error: 'শুধুমাত্র বিকাশ অথবা নগদ পেমেন্ট চ্যানেল নির্বাচন করুন।' });
  }
  const cleanTrx = String(trxId || '').trim();
  if (cleanTrx.length < 4) {
    return res.status(400).json({ error: 'দয়া করে TrxID দিন' });
  }
  const cleanScreenshot = typeof screenshotUrl === 'string' ? screenshotUrl.trim() : '';
  if (!cleanScreenshot) {
    return res.status(400).json({ error: 'দয়া করে পেমেন্ট স্ক্রিনশট দিন, স্ক্রিনশট ছাড়া জমা দেওয়া যাবে না।' });
  }
  if (cleanScreenshot.length > 700000) {
    return res.status(400).json({ error: 'স্ক্রিনশট ফাইলটি অনেক বড়। অনুগ্রহ করে ছোট ছবি আপলোড করুন।' });
  }
  if (
    cleanScreenshot.length < 30 ||
    !/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(cleanScreenshot)
  ) {
    return res.status(400).json({ error: 'সঠিক পেমেন্ট স্ক্রিনশট ফরম্যাট দিন।' });
  }
  const cleanSender = senderNumber ? normalizeBdPhone(String(senderNumber)) || String(senderNumber).trim() : null;

  // Prevent Duplicate / Reused TrxID across pending & approved requests
  const duplicateTrx = db
    .prepare(`SELECT id FROM topup_requests WHERE LOWER(trx_id) = LOWER(?) AND status != 'rejected'`)
    .get(cleanTrx);
  if (duplicateTrx) {
    return res.status(409).json({
      error: 'এই ট্রানজ্যাকশন আইডি (TrxID) ইতিমধ্যে ব্যবহৃত হয়েছে। একই TrxID পুনরায় জমা দেওয়া যাবে না।',
    });
  }

  // Prevent Duplicate / Reused payment screenshot across all previous topup submissions
  const screenshotSha256 = crypto.createHash('sha256').update(cleanScreenshot).digest('hex');
  const reusedScreenshot = db
    .prepare(`SELECT sha256 FROM used_screenshot_hashes WHERE sha256 = ? LIMIT 1`)
    .get(screenshotSha256);
  if (reusedScreenshot) {
    return res.status(409).json({
      error: 'এই পেমেন্ট স্ক্রিনশটটি ইতিমধ্যে ব্যবহৃত হয়েছে। একই স্ক্রিনশট দিয়ে পুনরায় টপ-আপ জমা দেওয়া যাবে না।',
    });
  }

  const ch = channel as 'bkash' | 'nagad';
  if (getSetting(`${ch}_enabled`, 'true') !== 'true') {
    return res.status(400).json({
      error: `${ch === 'bkash' ? 'বিকাশ' : 'নগদ'} পেমেন্ট চ্যানেল বর্তমানে অ্যাডমিন কর্তৃক বন্ধ রাখা হয়েছে।`,
    });
  }
  const allowedList = getChannelMerchantList(ch);
  if (allowedList.length === 0) {
    return res.status(400).json({
      error: `${ch === 'bkash' ? 'বিকাশ' : 'নগদ'}-এ কোনো সক্রিয় পেমেন্ট নম্বর চালু নেই। অনুগ্রহ করে পরে চেষ্টা করুন।`,
    });
  }

  const cleanedSubmitted = String(submittedWalletNumber || '').trim();
  if (cleanedSubmitted && !allowedList.includes(cleanedSubmitted)) {
    return res.status(409).json({
      error: 'প্রদর্শিত পেমেন্ট নম্বরটি অ্যাডমিন কর্তৃক পরিবর্তিত বা বন্ধ হয়েছে। পেজ রিফ্রেশ করে বর্তমান সক্রিয় নম্বরে পাঠান।',
    });
  }

  const walletNumber =
    cleanedSubmitted && allowedList.includes(cleanedSubmitted)
      ? cleanedSubmitted
      : getActiveRotatedMerchant(ch, true);

  if (allowedList.length > 1 && cleanedSubmitted && allowedList.includes(cleanedSubmitted)) {
    getActiveRotatedMerchant(ch, true);
  }

  const now = new Date().toISOString();
  const reqNumber = generateUniqueFruvellaRequestNumber();

  let insertedId = 0;
  try {
    const createTopupTrx = db.transaction(() => {
      const dupTrxInside = db
        .prepare(`SELECT id FROM topup_requests WHERE LOWER(trx_id) = LOWER(?) AND status != 'rejected'`)
        .get(cleanTrx);
      if (dupTrxInside) {
        throw new Error('DUP_TRX');
      }
      const dupHashInside = db
        .prepare(`SELECT sha256 FROM used_screenshot_hashes WHERE sha256 = ? LIMIT 1`)
        .get(screenshotSha256);
      if (dupHashInside) {
        throw new Error('DUP_SCREENSHOT');
      }
      const info = db
        .prepare(
          `INSERT INTO topup_requests (request_number, user_id, amount, channel, wallet_number, sender_number, trx_id, screenshot_url, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
        )
        .run(reqNumber, req.authUser!.id, numericAmount, channel, walletNumber, cleanSender, cleanTrx, cleanScreenshot, now);
      db.prepare(
        `INSERT INTO used_screenshot_hashes (sha256, user_id, trx_id, created_at)
         VALUES (?, ?, ?, ?)`
      ).run(screenshotSha256, req.authUser!.id, cleanTrx, now);
      insertedId = Number(info.lastInsertRowid);
    });
    createTopupTrx();
  } catch (err: any) {
    if (err?.message === 'DUP_TRX') {
      return res.status(409).json({
        error: 'এই ট্রানজ্যাকশন আইডি (TrxID) ইতিমধ্যে ব্যবহৃত হয়েছে। একই TrxID পুনরায় জমা দেওয়া যাবে না।',
      });
    }
    if (err?.message === 'DUP_SCREENSHOT' || String(err?.code || '').includes('CONSTRAINT')) {
      return res.status(409).json({
        error: 'এই পেমেন্ট স্ক্রিনশটটি ইতিমধ্যে ব্যবহৃত হয়েছে। একই স্ক্রিনশট দিয়ে পুনরায় টপ-আপ জমা দেওয়া যাবে না।',
      });
    }
    throw err;
  }

  const payload = {
    ok: true,
    topup: db.prepare(`SELECT * FROM topup_requests WHERE id = ?`).get(insertedId),
  };
  saveIdempotencyResponse('topup_create', req.authUser!.id, idemKey, 200, payload);
  res.json(payload);
});

app.patch('/api/topups/:id/trx', requireAuth, requireActiveMember, (req: AuthenticatedRequest, res) => {
  const cleanTrx = String(req.body?.trxId || '').trim();
  if (cleanTrx.length < 4) {
    return res.status(400).json({ error: 'সঠিক ট্রানজ্যাকশন আইডি দিন।' });
  }
  const topup = db
    .prepare(`SELECT * FROM topup_requests WHERE id = ? AND user_id = ?`)
    .get(Number(req.params.id), req.authUser!.id) as any;

  if (!topup) {
    return res.status(404).json({ error: 'টপ-আপ অনুরোধ পাওয়া যায়নি।' });
  }
  if (topup.status !== 'pending') {
    return res.status(400).json({ error: 'শুধুমাত্র যাচাইয়ের অপেক্ষায় থাকা অনুরোধের TrxID সংশোধন করা যায়।' });
  }

  const duplicateTrx = db
    .prepare(`SELECT id FROM topup_requests WHERE LOWER(trx_id) = LOWER(?) AND status != 'rejected' AND id != ?`)
    .get(cleanTrx, topup.id);
  if (duplicateTrx) {
    return res.status(409).json({
      error: 'এই ট্রানজ্যাকশন আইডি (TrxID) ইতিমধ্যে অন্য লেনদেনে ব্যবহৃত হয়েছে।',
    });
  }

  const oldTrx = String(topup.trx_id || '').trim();
  const screenshotSha =
    typeof topup.screenshot_url === 'string' && topup.screenshot_url.trim()
      ? crypto.createHash('sha256').update(topup.screenshot_url.trim()).digest('hex')
      : '';
  const updateTrx = db.transaction(() => {
    db.prepare(`UPDATE topup_requests SET trx_id = ? WHERE id = ?`).run(cleanTrx, topup.id);
    if (oldTrx) {
      db.prepare(`UPDATE used_screenshot_hashes SET trx_id = ? WHERE user_id = ? AND LOWER(trx_id) = LOWER(?)`).run(
        cleanTrx,
        topup.user_id,
        oldTrx
      );
    }
    if (screenshotSha) {
      db.prepare(`UPDATE used_screenshot_hashes SET trx_id = ? WHERE sha256 = ?`).run(cleanTrx, screenshotSha);
    }
  });
  updateTrx();
  res.json({ ok: true, topup: db.prepare(`SELECT * FROM topup_requests WHERE id = ?`).get(topup.id) });
});

app.post('/api/withdrawals', requireAuth, requireActiveMember, (req: AuthenticatedRequest, res) => {
  const idemKey = extractIdempotencyKey(req);
  const replay = getIdempotentReplay('withdraw_create', req.authUser!.id, idemKey);
  if (replay) return res.status(replay.statusCode).json(replay.payload);

  if (getSetting('maintenance_mode', 'false') === 'true') {
    return res.status(503).json({
      error: getSetting('maintenance_message', 'সিস্টেম রক্ষণাবেক্ষণ চলছে। কিছুক্ষণ পর চেষ্টা করুন।'),
    });
  }
  if (getSetting('withdraw_enabled', 'true') !== 'true') {
    return res.status(403).json({ error: 'বর্তমানে টাকা প্রত্যাহার সেবা সাময়িকভাবে বন্ধ রয়েছে।' });
  }
  const { amount, paymentAccountId } = req.body || {};
  const numericAmount = Number(amount);
  const minWithdraw = Number(getSetting('min_withdraw', ''));
  const maxWithdraw = Number(getSetting('max_withdraw', ''));
  if (
    !Number.isFinite(minWithdraw) ||
    minWithdraw <= 0 ||
    !Number.isFinite(maxWithdraw) ||
    maxWithdraw <= 0 ||
    maxWithdraw < minWithdraw
  ) {
    return res.status(400).json({ error: 'উত্তোলনের সর্বনিম্ন/সর্বোচ্চ সীমা অ্যাডমিন প্যানেল থেকে সঠিকভাবে সেট করা নেই।' });
  }
  const feePercent = Number(getSetting('withdraw_fee_percent', '9'));

  if (!Number.isFinite(numericAmount) || numericAmount < minWithdraw || numericAmount > maxWithdraw) {
    return res.status(400).json({ error: `উত্তোলন সীমা ${minWithdraw} - ${maxWithdraw} টাকা হতে হবে।` });
  }

  const userOrderCount = (
    db.prepare(`SELECT COUNT(*) as cnt FROM orders WHERE user_id = ?`).get(req.authUser!.id) as { cnt: number }
  )?.cnt || 0;
  if (userOrderCount === 0) {
    return res.status(400).json({
      error: 'এই টাকা উঠাতে হলে আপনাকে আগে পণ্য কিনতে হবে। তারপর থেকে আপনার জন্য উত্তোলন সবসময়ের জন্য চালু হয়ে যাবে। ধন্যবাদ',
    });
  }

  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.authUser!.id) as any;
  if (Number(user.wallet_balance) < numericAmount) {
    return res.status(400).json({ error: 'আপনার ব্যালেন্স ওয়ালেটে পর্যাপ্ত অর্থ নেই।' });
  }

  const payAccount = paymentAccountId
    ? (db
        .prepare(`SELECT * FROM payment_accounts WHERE id = ? AND user_id = ? AND method IN ('bkash', 'nagad')`)
        .get(Number(paymentAccountId), user.id) as any)
    : (db
        .prepare(
          `SELECT * FROM payment_accounts WHERE user_id = ? AND method IN ('bkash', 'nagad') ORDER BY is_primary DESC, id DESC LIMIT 1`
        )
        .get(user.id) as any);

  if (!payAccount) {
    return res
      .status(400)
      .json({ error: 'প্রত্যাহারের আগে অনুগ্রহ করে বিকাশ অথবা নগদ অ্যাকাউন্ট যুক্ত করুন।' });
  }

  const feeAmount = Math.round(numericAmount * (feePercent / 100) * 100) / 100;
  const netAmount = Math.round((numericAmount - feeAmount) * 100) / 100;
  const now = new Date().toISOString();
  const reqNum = generateUniqueFruvellaRequestNumber();

  const trx = db.transaction(() => {
    const deductRes = db
      .prepare(
        `UPDATE users SET wallet_balance = ROUND(wallet_balance - ?, 2) WHERE id = ? AND wallet_balance >= ?`
      )
      .run(numericAmount, user.id, numericAmount);
    if (deductRes.changes === 0) {
      throw new Error('INSUFFICIENT_BALANCE');
    }
    const freshUserRow = db.prepare(`SELECT wallet_balance FROM users WHERE id = ?`).get(user.id) as { wallet_balance: number };
    const newBal = Number(freshUserRow.wallet_balance);

    db.prepare(
      `INSERT INTO withdraw_requests (
        request_number, user_id, amount, fee_amount, net_amount, method, account_number, account_holder, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    ).run(
      reqNum,
      user.id,
      numericAmount,
      feeAmount,
      netAmount,
      payAccount.method,
      payAccount.account_number,
      payAccount.account_holder,
      now
    );

    db.prepare(
      `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
       VALUES (?, ?, 'withdraw', ?, ?, 'pending', ?, ?, ?)`
    ).run(
      generateUniqueCode('TXW'),
      user.id,
      -numericAmount,
      newBal,
      reqNum,
      `প্রত্যাহার অনুরোধ (${payAccount.method.toUpperCase()} - ${payAccount.account_number})`,
      now
    );
  });

  try {
    trx();
  } catch (err: any) {
    if (err?.message === 'INSUFFICIENT_BALANCE') {
      return res.status(400).json({ error: 'আপনার ব্যালেন্স ওয়ালেটে পর্যাপ্ত অর্থ নেই।' });
    }
    logSystemError('server', 'withdraw_create', {
      userId: req.authUser?.id,
      message: err?.message || 'Withdraw transaction error',
      severity: 'critical',
      extra: { amount: numericAmount },
    });
    throw err;
  }
  const withdrawTimeLabel = getSetting('withdraw_time_label', '২৪ থেকে ৪৮ ঘণ্টা');
  const createdWithdraw = db.prepare(`SELECT * FROM withdraw_requests WHERE request_number = ?`).get(reqNum);
  const updatedWithdrawUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(user.id);
  const payload = {
    ok: true,
    withdrawal: createdWithdraw,
    user: sanitizeUser(updatedWithdrawUser),
    message: `প্রত্যাহার অনুরোধ সফলভাবে জমা হয়েছে (${feePercent}% ফি)। ${withdrawTimeLabel}-এর মধ্যে প্রেরণ করা হবে।`,
  };
  saveIdempotencyResponse('withdraw_create', req.authUser!.id, idemKey, 200, payload);
  res.json(payload);
});

app.post('/api/orders', requireAuth, requireActiveMember, async (req: AuthenticatedRequest, res) => {
  const idemKey = extractIdempotencyKey(req);
  const replay = getIdempotentReplay('order_create', req.authUser!.id, idemKey);
  if (replay) return res.status(replay.statusCode).json(replay.payload);
  if (getSetting('maintenance_mode', 'false') === 'true') {
    return res.status(503).json({
      error: getSetting('maintenance_message', 'সিস্টেম রক্ষণাবেক্ষণ চলছে। কিছুক্ষণ পর চেষ্টা করুন।'),
    });
  }
  if (getSetting('orders_enabled', 'true') !== 'true') {
    return res.status(403).json({ error: 'বর্তমানে নতুন পণ্য সংগ্রহ সাময়িকভাবে বন্ধ রয়েছে।' });
  }
  const { productId, productSlug, quantity = 1 } = req.body || {};
  const qty = Math.max(1, Math.min(50, Math.floor(Number(quantity) || 1)));

  const cleanSlugParam = typeof productSlug === 'string' ? productSlug.trim() : '';
  const product = (
    (cleanSlugParam
      ? (db.prepare(`SELECT * FROM products WHERE slug = ?`).get(cleanSlugParam) as any)
      : null) ||
    (db.prepare(`SELECT * FROM products WHERE id = ? OR slug = ?`).get(Number(productId || 0), String(productId || '').trim()) as any)
  );
  if (!product) {
    return res.status(404).json({
      error: `নির্বাচিত পণ্যটির ID/Slug (${String(cleanSlugParam || productId || 'অজানা')}) ডাটাবেজে মেলেনি।`,
    });
  }
  const prodActiveRaw = product.is_active;
  const isProdActive =
    prodActiveRaw === 1 ||
    prodActiveRaw === true ||
    ['1', 'true', 'active', 'enabled'].includes(String(prodActiveRaw ?? '').trim().toLowerCase());
  if (!isProdActive) {
    return res.status(400).json({
      error: `পণ্যের Status বন্ধ আছে (${product.name_bn})। অ্যাডমিন প্যানেল থেকে পণ্যের Status চালু করুন।`,
    });
  }
  if (product.availability_status === 'out_of_stock' || product.stock_qty < qty) {
    return res.status(400).json({ error: `দুঃখিত, ${product.name_bn} পণ্যটি বর্তমানে Sold Out / স্টক শেষ।` });
  }

  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.authUser!.id) as any;

  // Enforce per-product purchase limit (max_per_user) set by Admin
  const maxPerUser = Math.max(1, Number(product.max_per_user || 1));
  const alreadyBoughtQty = (
    db
      .prepare(
        `SELECT COALESCE(SUM(quantity), 0) as c
         FROM orders
         WHERE user_id = ? AND product_id = ? AND status NOT IN ('cancelled', 'refunded')`
      )
      .get(user.id, product.id) as { c: number }
  ).c;

  if (alreadyBoughtQty + qty > maxPerUser) {
    const remainingAllowed = Math.max(0, maxPerUser - alreadyBoughtQty);
    return res.status(400).json({
      error:
        remainingAllowed > 0
          ? `এই পণ্যটি সর্বোচ্চ ${maxPerUser}টি করে কেনা যাবে (আপনি আর ${remainingAllowed}টি কিনতে পারবেন)।`
          : 'আপনার এই পণ্য কেনার সীমা শেষ, তাই এটি আর কেনা যাবে না',
    });
  }

  const totalCost = Math.round(Number(product.price) * qty * 100) / 100;
  const combinedSpendable = Number(user.topup_wallet_balance) + Number(user.wallet_balance);

  if (combinedSpendable < totalCost) {
    return res.status(400).json({
      error: `পণ্য সংগ্রহের জন্য ৳${totalCost} প্রয়োজন। আপনার মোট উপলব্ধ ব্যালেন্স ৳${combinedSpendable.toFixed(2)}। অনুগ্রহ করে টপ-আপ করুন।`,
    });
  }

  const firstHours = Number(getSetting('first_window_hours', '24')) || 24;
  const secondHours = Number(getSetting('second_window_hours', '24')) || 24;
  const totalDays = Math.max(1, Math.floor(Number(product.cycle_days || 1)));
  const dailyPayout = Math.round(Number(product.daily_return || product.price) * qty * 100) / 100;
  const totalPendingForOrder =
    Number(product.total_return || 0) > 0
      ? Math.round(Number(product.total_return) * qty * 100) / 100
      : Math.round(dailyPayout * totalDays * 100) / 100;

  // Permanent bonus rules:
  // 1) Upgrade bonus (upload_bonus): 1st product gets 0; 2nd product onward gets upgrade bonus.
  // 2) Invite bonus (invite_bonus): Referrer receives it strictly ONCE on buyer's 1st product purchase.
  const uploadBonusPerUnit = Number(product.upload_bonus || 0);
  const inviteBonusPerUnit = Number(product.invite_bonus || 0);
  let productBonusAmount = 0;
  let inviteBonusAmount = 0;
  let isFirstProductOrder = false;

  const now = new Date();
  const orderedAt = now.toISOString();
  const firstEndsAt = new Date(now.getTime() + firstHours * 3600 * 1000).toISOString();
  const secondEndsAt = new Date(now.getTime() + (firstHours + secondHours) * 3600 * 1000).toISOString();

  const orderNumber = generateUniqueCode('FRV');
  const txOrder = generateUniqueCode('TXP');

  const trx = db.transaction(() => {
    // Re-read fresh buyer, product stock, and per-user purchase limit INSIDE the transaction to prevent race conditions
    const freshProduct = db.prepare(`SELECT * FROM products WHERE id = ?`).get(product.id) as any;
    if (!freshProduct || freshProduct.availability_status === 'out_of_stock' || Number(freshProduct.stock_qty) < qty) {
      throw new Error(`OUT_OF_STOCK:${product.name_bn}`);
    }

    const freshMaxPerUser = Math.max(1, Number(freshProduct.max_per_user || 1));
    const freshAlreadyBoughtQty = (
      db
        .prepare(
          `SELECT COALESCE(SUM(quantity), 0) as c
           FROM orders
           WHERE user_id = ? AND product_id = ? AND status NOT IN ('cancelled', 'refunded')`
        )
        .get(user.id, product.id) as { c: number }
    ).c;
    if (freshAlreadyBoughtQty + qty > freshMaxPerUser) {
      const remainingAllowed = Math.max(0, freshMaxPerUser - freshAlreadyBoughtQty);
      throw new Error(
        remainingAllowed > 0
          ? `MAX_LIMIT:এই পণ্যটি সর্বোচ্চ ${freshMaxPerUser}টি করে কেনা যাবে (আপনি আর ${remainingAllowed}টি কিনতে পারবেন)।`
          : 'MAX_LIMIT:আপনার এই পণ্য কেনার সীমা শেষ, তাই এটি আর কেনা যাবে না'
      );
    }

    const freshBuyer = db
      .prepare(`SELECT id, name, referred_by_user_id, referral_bonus_awarded, topup_wallet_balance, wallet_balance, pending_amount, product_bonus_total FROM users WHERE id = ?`)
      .get(user.id) as any;
    const freshCombinedSpendable =
      Math.round((Number(freshBuyer.topup_wallet_balance) + Number(freshBuyer.wallet_balance)) * 100) / 100;
    if (freshCombinedSpendable < totalCost) {
      throw new Error(
        `INSUFFICIENT_BALANCE:পণ্য সংগ্রহের জন্য ৳${totalCost} প্রয়োজন। আপনার মোট উপলব্ধ ব্যালেন্স ৳${freshCombinedSpendable.toFixed(2)}। অনুগ্রহ করে টপ-আপ করুন।`
      );
    }

    const priorUnitsRow = db
      .prepare(
        `SELECT COALESCE(SUM(quantity), 0) AS qty
         FROM orders
         WHERE user_id = ? AND status IN ('waiting_24h', 'claim_window_open', 'completed')`
      )
      .get(user.id) as { qty: number };
    const priorUnits = Number(priorUnitsRow?.qty || 0);
    isFirstProductOrder = priorUnits === 0;

    // Upgrade bonus: 1st product unit gives NO bonus; 2nd product unit onward gives upgrade bonus
    const eligibleUpgradeBonusQty = priorUnits >= 1 ? qty : Math.max(0, qty - 1);
    productBonusAmount = Math.round(uploadBonusPerUnit * eligibleUpgradeBonusQty * 100) / 100;

    let remaining = totalCost;
    let newTopup = Number(freshBuyer.topup_wallet_balance);
    let newWallet = Number(freshBuyer.wallet_balance);

    if (newTopup >= remaining) {
      newTopup = Math.round((newTopup - remaining) * 100) / 100;
      remaining = 0;
    } else {
      remaining = Math.round((remaining - newTopup) * 100) / 100;
      newTopup = 0;
      newWallet = Math.round((newWallet - remaining) * 100) / 100;
    }

    const newPending = Math.round((Number(freshBuyer.pending_amount) + totalPendingForOrder) * 100) / 100;
    let finalWallet = newWallet;
    let newProductBonusTotal = Number(freshBuyer.product_bonus_total);

    if (productBonusAmount > 0) {
      finalWallet = Math.round((finalWallet + productBonusAmount) * 100) / 100;
      newProductBonusTotal = Math.round((newProductBonusTotal + productBonusAmount) * 100) / 100;
    }

    const stockUpd = db
      .prepare(
        `UPDATE products
         SET stock_qty = stock_qty - ?,
             availability_status = CASE WHEN stock_qty - ? <= 0 THEN 'out_of_stock' ELSE availability_status END
         WHERE id = ? AND stock_qty >= ?`
      )
      .run(qty, qty, product.id, qty);
    if (stockUpd.changes === 0) {
      throw new Error(`OUT_OF_STOCK:${product.name_bn}`);
    }

    const balUpd = db
      .prepare(
        `UPDATE users
         SET topup_wallet_balance = ?, wallet_balance = ?, pending_amount = ?, product_bonus_total = ?
         WHERE id = ? AND ROUND(topup_wallet_balance + wallet_balance, 2) >= ?`
      )
      .run(newTopup, finalWallet, newPending, newProductBonusTotal, user.id, totalCost);
    if (balUpd.changes === 0) {
      throw new Error(
        `INSUFFICIENT_BALANCE:পণ্য সংগ্রহের জন্য ৳${totalCost} প্রয়োজন। অনুগ্রহ করে টপ-আপ করুন।`
      );
    }

    const ordInfo = db
      .prepare(
        `INSERT INTO orders (
          order_number, user_id, product_id, product_name_bn, product_name_en,
          product_price, quantity, total_amount, daily_payout_amount, total_days, days_claimed,
          product_bonus_amount, invite_bonus_amount, bonus_eligible, status, ordered_at,
          first_24h_ends_at, second_24h_ends_at, transaction_number
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 'waiting_24h', ?, ?, ?, ?)`
      )
      .run(
        orderNumber,
        user.id,
        product.id,
        product.name_bn,
        product.name_en,
        product.price,
        qty,
        totalCost,
        dailyPayout,
        totalDays,
        productBonusAmount,
        inviteBonusAmount,
        productBonusAmount > 0 ? 1 : 0,
        orderedAt,
        firstEndsAt,
        secondEndsAt,
        txOrder
      );

    db.prepare(
      `INSERT INTO daily_ledgers (
        ledger_date, user_id, order_id, scheduled_amount, payment_status, transaction_number, notes, created_at
      ) VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?)`
    ).run(
      orderedAt.slice(0, 10),
      user.id,
      ordInfo.lastInsertRowid,
      dailyPayout,
      generateUniqueCode('DLG'),
      `পণ্য সংগ্রহ #${orderNumber} (দিন ১/${totalDays}) — প্রথম ২৪ ঘণ্টা অপেক্ষমাণ`,
      orderedAt
    );

    db.prepare(
      `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
       VALUES (?, ?, 'order_purchase', ?, ?, 'completed', ?, ?, ?)`
    ).run(
      txOrder,
      user.id,
      -totalCost,
      newWallet,
      orderNumber,
      `${product.name_bn} (${qty}টি) পণ্য সংগ্রহ`,
      orderedAt
    );

    if (productBonusAmount > 0) {
      db.prepare(
        `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
         VALUES (?, ?, 'product_bonus', ?, ?, 'completed', ?, ?, ?)`
      ).run(
        generateUniqueCode('PBN'),
        user.id,
        productBonusAmount,
        finalWallet,
        orderNumber,
        `${product.name_bn} আপগ্রেড/আপলোড বোনাস অটো যুক্ত (#${orderNumber})`,
        orderedAt
      );
    }

    // Permanent Invite Bonus Rule (ALWAYS active):
    // When a referred member buys their 1st product, their referrer receives invite bonus STRICTLY ONCE.
    // Never award a 2nd time for the same referred member.
    const minProdPrice = Math.max(0, Number(getSetting('referral_min_product_price', '0')) || 0);
    const requireRefProd = getSetting('referral_require_referrer_product', 'false') === 'true';
    const minRefProdPrice = Math.max(0, Number(getSetting('referral_referrer_min_product_price', '0')) || 0);
    const oneTimeInviteAmount = Math.round(inviteBonusPerUnit * 100) / 100;

    if (
      getSetting('referral_bonus_enabled', 'true') === 'true' &&
      isFirstProductOrder &&
      freshBuyer.referred_by_user_id &&
      Number(freshBuyer.referral_bonus_awarded || 0) === 0 &&
      oneTimeInviteAmount > 0 &&
      Number(product.price) >= minProdPrice
    ) {
      const refUser = db
        .prepare(`SELECT * FROM users WHERE id = ?`)
        .get(freshBuyer.referred_by_user_id) as any;
      if (refUser && isUserEligibleForReferralBonus(refUser, requireRefProd, minRefProdPrice)) {
        // Atomic once-only guard so concurrent orders can NEVER pay twice
        const claimFlip = db
          .prepare(`UPDATE users SET referral_bonus_awarded = 1 WHERE id = ? AND referral_bonus_awarded = 0`)
          .run(user.id);
        if (claimFlip.changes === 1) {
          inviteBonusAmount = oneTimeInviteAmount;
          db.prepare(`UPDATE orders SET invite_bonus_amount = ? WHERE id = ?`).run(
            inviteBonusAmount,
            ordInfo.lastInsertRowid
          );
          const refNewBal = Math.round((Number(refUser.wallet_balance) + inviteBonusAmount) * 100) / 100;
          const refNewTotal =
            Math.round((Number(refUser.referral_bonus_total) + inviteBonusAmount) * 100) / 100;
          db.prepare(`UPDATE users SET wallet_balance = ?, referral_bonus_total = ? WHERE id = ?`).run(
            refNewBal,
            refNewTotal,
            refUser.id
          );
          db.prepare(
            `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
             VALUES (?, ?, 'referral_bonus', ?, ?, 'completed', ?, ?, ?)`
          ).run(
            generateUniqueCode('RFB'),
            refUser.id,
            inviteBonusAmount,
            refNewBal,
            orderNumber,
            `${freshBuyer.name}-এর ১ম পণ্য সংগ্রহে এককালীন আমন্ত্রণ বোনাস`,
            orderedAt
          );
          db.prepare(
            `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at)
             VALUES (?, ?, ?, 'notice', ?)`
          ).run(
            refUser.id,
            'আমন্ত্রণ বোনাস যুক্ত হয়েছে',
            `আপনার আমন্ত্রিত সদস্য ${freshBuyer.name} তার ১ম পণ্য "${product.name_bn}" সংগ্রহ করায় এককালীন ৳${inviteBonusAmount} আমন্ত্রণ বোনাস যুক্ত হয়েছে।`,
            orderedAt
          );
        }
      }
    }

    // Multi-tier (B, C, D) instant distribution if basis is 'total_return' or 'product_price'
    const bonusBasis = getSetting('referral_bonus_basis', 'daily_return');
    if (user.referred_by_user_id && (bonusBasis === 'total_return' || bonusBasis === 'product_price')) {
      const createdOrderObj = {
        order_number: orderNumber,
        product_name_bn: product.name_bn,
        product_price: product.price,
        total_days: totalDays,
      };
      const baseAmount = bonusBasis === 'product_price' ? totalCost : totalPendingForOrder;
      distributeMultiTierReferralBonus({
        buyerUser: user,
        product,
        order: createdOrderObj,
        baseAmount,
        nowIso: orderedAt,
      });
    }

    return ordInfo.lastInsertRowid;
  });

  let orderId: number | bigint;
  try {
    orderId = trx();
  } catch (err: any) {
    const rawMsg = String(err?.message || '');
    if (rawMsg.startsWith('OUT_OF_STOCK:')) {
      const pName = rawMsg.slice('OUT_OF_STOCK:'.length);
      return res.status(400).json({ error: `দুঃখিত, ${pName} পণ্যটি বর্তমানে Sold Out / স্টক শেষ।` });
    }
    if (rawMsg.startsWith('MAX_LIMIT:')) {
      return res.status(400).json({ error: rawMsg.slice('MAX_LIMIT:'.length) });
    }
    if (rawMsg.startsWith('INSUFFICIENT_BALANCE:')) {
      return res.status(400).json({ error: rawMsg.slice('INSUFFICIENT_BALANCE:'.length) });
    }
    logSystemError('server', 'order_create', {
      userId: req.authUser?.id,
      message: rawMsg || 'Order transaction failed',
      severity: 'critical',
      extra: { productId: product.id, qty, totalCost },
    });
    return res.status(500).json({ error: rawMsg || 'অর্ডার প্রক্রিয়া সম্পন্ন করা যায়নি।' });
  }

  const createdOrder = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId) as any;
  if (createdOrder && createdOrder.order_number) {
    await syncOrderToFirestoreAdmin(user.id, createdOrder.order_number).catch((syncErr: any) => {
      logSystemError('server', 'order_firestore_sync', {
        userId: req.authUser?.id,
        message: syncErr?.message || 'Firestore order sync skipped',
        severity: 'warn',
      });
    });
  }

  const updatedOrderUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(user.id);
  const payload = {
    ok: true,
    order: db.prepare(`SELECT * FROM orders WHERE id = ?`).get(orderId),
    user: sanitizeUser(updatedOrderUser),
    productSlug: String(product.slug || ''),
    totalCost,
    totalPendingForOrder,
    productBonusAmount,
    isFirstProductOrder,
    inviteBonusAmount,
    message:
      productBonusAmount > 0
        ? `পণ্য সংগ্রহ সম্পন্ন হয়েছে এবং ৳${productBonusAmount} আপগ্রেড বোনাস অটো যুক্ত হয়েছে! প্রতি ২৪ ঘণ্টা পর পর অর্থ গ্রহণ করতে পারবেন।`
        : isFirstProductOrder
          ? '১ম পণ্য সংগ্রহ সফলভাবে সম্পন্ন হয়েছে! ২য় পণ্য কেনা থেকে আপগ্রেড বোনাস পাবেন। প্রতি ২৪ ঘণ্টা পর পর অর্থ গ্রহণ করতে পারবেন।'
          : 'পণ্য সংগ্রহ সফলভাবে সম্পন্ন হয়েছে! প্রতি ২৪ ঘণ্টা পর পর অর্থ গ্রহণ করতে পারবেন।',
  };
  saveIdempotencyResponse('order_create', req.authUser!.id, idemKey, 200, payload);
  res.json(payload);
});

app.post('/api/orders/:id/claim', requireAuth, requireActiveMember, (req: AuthenticatedRequest, res) => {
  const rawOrderKey = decodeURIComponent(String(req.params.id || '')).trim();
  if (!rawOrderKey) {
    return res.status(400).json({ error: 'পণ্য সংগ্রহের আইডি সঠিক নয়।' });
  }
  const numericOrderId = /^\d+$/.test(rawOrderKey) ? Number(rawOrderKey) : null;
  const idemKey = extractIdempotencyKey(req);
  const replay = getIdempotentReplay(`order_claim_${rawOrderKey}`, req.authUser!.id, idemKey);
  if (replay) return res.status(replay.statusCode).json(replay.payload);

  evaluateOrderWindows(req.authUser!.id);
  const findOwnedOrder = () =>
    (numericOrderId !== null
      ? db
          .prepare(`SELECT * FROM orders WHERE (id = ? OR order_number = ?) AND user_id = ? LIMIT 1`)
          .get(numericOrderId, rawOrderKey, req.authUser!.id)
      : db
          .prepare(`SELECT * FROM orders WHERE order_number = ? AND user_id = ? LIMIT 1`)
          .get(rawOrderKey, req.authUser!.id)) as any;

  const initialOrd = findOwnedOrder();
  if (!initialOrd) {
    return res.status(404).json({ error: 'পণ্য সংগ্রহ খুঁজে পাওয়া যায়নি।' });
  }

  let ord: any = initialOrd;
  let payoutTx = '';
  let totalDays = 1;
  let nextDaysClaimed = 1;
  let isFinalDay = false;
  let payoutAmt = 0;

  const trx = db.transaction(() => {
    const lockedOrd = db
      .prepare(`SELECT * FROM orders WHERE id = ? AND user_id = ?`)
      .get(initialOrd.id, req.authUser!.id) as any;
    if (!lockedOrd) {
      throw Object.assign(new Error('পণ্য সংগ্রহ খুঁজে পাওয়া যায়নি।'), { status: 404 });
    }
    const bdDateKey = (ms: number) => new Date(ms + 6 * 3600 * 1000).toISOString().slice(0, 10);
    const now = new Date();
    const nowIso = now.toISOString();
    const nowMs = now.getTime();
    const todayBdKey = bdDateKey(nowMs);
    const firstHours = Math.max(1, Number(getSetting('first_window_hours', '24')) || 24);
    const secondHours = Math.max(1, Number(getSetting('second_window_hours', '24')) || 24);
    const firstIntervalMs = firstHours * 3600 * 1000;

    // Same-day Bangladesh calendar date lock across orders, daily_ledgers, and transactions
    const candidateClaimMs: Array<{ id: string; type: string; reference_id: string; amount: number; date: string; ms: number }> = [];
    if (lockedOrd.claimed_at) {
      const ms = Date.parse(String(lockedOrd.claimed_at));
      if (Number.isFinite(ms)) {
        candidateClaimMs.push({
          id: lockedOrd.transaction_number || String(lockedOrd.id),
          type: 'daily_payout',
          reference_id: lockedOrd.order_number,
          amount: Number(lockedOrd.daily_payout_amount || 0),
          date: String(lockedOrd.claimed_at),
          ms,
        });
      }
    }
    const recentTxRows = db
      .prepare(
        `SELECT id, tx_number, type, reference_id, amount, created_at FROM transactions
         WHERE user_id = ? AND type = 'daily_payout' AND status = 'completed' AND reference_id = ?`
      )
      .all(req.authUser!.id, lockedOrd.order_number) as Array<any>;
    for (const r of recentTxRows) {
      const ms = r.created_at ? Date.parse(String(r.created_at)) : NaN;
      if (Number.isFinite(ms)) {
        candidateClaimMs.push({
          id: r.tx_number || `TX_${r.id}`,
          type: r.type || 'daily_payout',
          reference_id: r.reference_id || lockedOrd.order_number,
          amount: Number(r.amount || 0),
          date: String(r.created_at),
          ms,
        });
      }
    }
    const receivedLedgerRows = db
      .prepare(
        `SELECT id, transaction_number, scheduled_amount, claimed_at FROM daily_ledgers
         WHERE order_id = ? AND payment_status = 'received' AND claimed_at IS NOT NULL`
      )
      .all(lockedOrd.id) as Array<any>;
    for (const r of receivedLedgerRows) {
      const ms = r.claimed_at ? Date.parse(String(r.claimed_at)) : NaN;
      if (Number.isFinite(ms)) {
        candidateClaimMs.push({
          id: r.transaction_number || `LEDGER_${r.id}`,
          type: 'daily_payout',
          reference_id: lockedOrd.order_number,
          amount: Number(r.scheduled_amount || lockedOrd.daily_payout_amount || 0),
          date: String(r.claimed_at),
          ms,
        });
      }
    }
    const purchaseMs = resolveOrderPurchaseBaseMs({
      orderedAtMs: lockedOrd.ordered_at ? Date.parse(String(lockedOrd.ordered_at)) : NaN,
      storedFirstMs: lockedOrd.first_24h_ends_at ? Date.parse(String(lockedOrd.first_24h_ends_at)) : NaN,
      fallbackAnchorMs: lockedOrd.claim_anchor_ms ? Number(lockedOrd.claim_anchor_ms) : undefined,
      firstHours,
    });
    let latestClaimMs: number | undefined = undefined;
    for (const c of candidateClaimMs) {
      if (Number.isFinite(c.ms) && (!latestClaimMs || c.ms > latestClaimMs)) {
        latestClaimMs = c.ms;
      }
    }
    if (lockedOrd.claimed_at) {
      const cMs = Date.parse(String(lockedOrd.claimed_at));
      if (Number.isFinite(cMs) && (!latestClaimMs || cMs > latestClaimMs)) {
        latestClaimMs = cMs;
      }
    }

    const sched = evaluateFixedCycleSchedule({
      purchaseMs,
      latestClaimMs,
      nowMs,
      daysClaimed: Math.max(0, Number(lockedOrd.days_claimed || 0)),
      totalDays: Math.max(1, Number(lockedOrd.total_days || 1)),
      firstHours,
    });

    if (!sched.canClaim) {
      if (sched.blockReasonKind === 'already_claimed_cycle') {
        const remainMs = Math.max(0, sched.nextUnlockMs - nowMs);
        const h = Math.floor(remainMs / 3600000);
        const m = Math.floor((remainMs % 3600000) / 60000);
        const s = Math.floor((remainMs % 60000) / 1000);
        const timeStr = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        throw Object.assign(
          new Error(`বর্তমান ২৪ ঘণ্টার চক্রের লভ্যাংশ ইতিমধ্যেই গ্রহণ করা হয়েছে। পরবর্তী চক্র আনলক হতে বাকি: ${timeStr}`),
          { status: 409 }
        );
      } else if (sched.blockReasonKind === 'initial_wait' || sched.blockReasonKind === 'early_for_day') {
        const remainMs = Math.max(0, sched.nextUnlockMs - nowMs);
        const h = Math.floor(remainMs / 3600000);
        const m = Math.floor((remainMs % 3600000) / 60000);
        const s = Math.floor((remainMs % 60000) / 1000);
        const timeStr = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
        throw Object.assign(
          new Error(`২৪ ঘণ্টা পূর্ণ হওয়ার আগে কখনোই টাকা গ্রহণ করা যাবে না। সময় শেষ হওয়া পর্যন্ত অপেক্ষা করুন। (বাকি: ${timeStr})`),
          { status: 400 }
        );
      } else if (sched.blockReasonKind === 'completed') {
        throw Object.assign(new Error('এই পণ্যের সকল কিস্তির টাকা ইতিমধ্যে গ্রহণ সম্পন্ন হয়েছে।'), { status: 400 });
      }
    }

    if (lockedOrd.status === 'completed') {
      throw Object.assign(new Error('এই লভ্যাংশ ইতিমধ্যে গ্রহণ করা হয়েছে।'), { status: 400 });
    }
    if (lockedOrd.status !== 'claim_window_open') {
      db.prepare(`UPDATE orders SET status = 'claim_window_open' WHERE id = ?`).run(lockedOrd.id);
      db.prepare(
        `UPDATE daily_ledgers SET payment_status = 'claimable' WHERE order_id = ? AND payment_status = 'waiting'`
      ).run(lockedOrd.id);
      lockedOrd.status = 'claim_window_open';
    }

    payoutAmt = Number(lockedOrd.daily_payout_amount || 0);
    if (!Number.isFinite(payoutAmt) || payoutAmt <= 0) {
      throw Object.assign(new Error('এই পণ্যের দৈনিক আয়ের পরিমাণ সঠিক নয়।'), { status: 400 });
    }

    totalDays = Math.max(1, Number(lockedOrd.total_days || 1));
    const claimedDNumbers = new Set<number>();
    const extractDNumber = (str: string) => {
      if (!str) return null;
      const m = String(str).match(/_D(\d+)|\bD(\d+)/i);
      if (m) {
        const n = Number(m[1] || m[2]);
        if (Number.isFinite(n) && n > 0) return n;
      }
      return null;
    };
    if (lockedOrd.transaction_number) {
      const dn = extractDNumber(lockedOrd.transaction_number);
      if (dn) claimedDNumbers.add(dn);
    }
    for (const r of recentTxRows) {
      const dn = extractDNumber(r.tx_number || r.id || r.reference_id || '');
      if (dn) claimedDNumbers.add(dn);
    }
    for (const r of receivedLedgerRows) {
      const dn = extractDNumber(r.transaction_number || '');
      if (dn) claimedDNumbers.add(dn);
    }
    const allOrderTxs = db.prepare(
      `SELECT tx_number, reference_id FROM transactions WHERE user_id = ? AND type = 'daily_payout' AND (reference_id = ? OR reference_id = ?)`
    ).all(req.authUser!.id, lockedOrd.order_number, String(lockedOrd.id)) as Array<any>;
    for (const t of allOrderTxs) {
      const dn = extractDNumber(t.tx_number || t.reference_id || '');
      if (dn) claimedDNumbers.add(dn);
    }

    nextDaysClaimed = 1;
    for (let d = 1; d <= totalDays + 1; d++) {
      if (!claimedDNumbers.has(d)) {
        nextDaysClaimed = d;
        break;
      }
    }
    if (nextDaysClaimed > totalDays) {
      nextDaysClaimed = totalDays;
    }
    isFinalDay = nextDaysClaimed >= totalDays;
    payoutTx = `PAY_${lockedOrd.order_number}_D${nextDaysClaimed}`;

    // Atomic state transition prevents double-claim even under concurrent requests
    let orderUpdateRes: { changes: number };
    if (isFinalDay) {
      orderUpdateRes = db
        .prepare(
          `UPDATE orders
           SET status = 'completed', days_claimed = ?, claimed_at = ?, payout_verified_at = ?, transaction_number = ?
           WHERE id = ? AND user_id = ? AND status = 'claim_window_open'`
        )
        .run(nextDaysClaimed, nowIso, nowIso, payoutTx, lockedOrd.id, req.authUser!.id);
    } else {
      const nextEndsMs = sched.nextCycleAfterClaimMs;
      const nextFirstEnds = new Date(nextEndsMs).toISOString();
      const nextSecondEnds = new Date(nextEndsMs + secondHours * 3600 * 1000).toISOString();
      orderUpdateRes = db
        .prepare(
          `UPDATE orders
           SET status = 'waiting_24h', days_claimed = ?, claimed_at = ?, transaction_number = ?,
               first_24h_ends_at = ?, second_24h_ends_at = ?, expiry_notified = 0
           WHERE id = ? AND user_id = ? AND status = 'claim_window_open'`
        )
        .run(nextDaysClaimed, nowIso, payoutTx, nextFirstEnds, nextSecondEnds, lockedOrd.id, req.authUser!.id);
    }
    if (orderUpdateRes.changes !== 1) {
      throw Object.assign(new Error('এই লভ্যাংশ ইতিমধ্যে গ্রহণ করা হয়েছে।'), { status: 409 });
    }

    const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.authUser!.id) as any;
    const newWallet = Math.round((Number(user.wallet_balance || 0) + payoutAmt) * 100) / 100;
    const newPending = Math.max(0, Math.round((Number(user.pending_amount || 0) - payoutAmt) * 100) / 100);
    const newReceived = Math.round((Number(user.received_amount || 0) + payoutAmt) * 100) / 100;

    db.prepare(
      `UPDATE users SET wallet_balance = ?, pending_amount = ?, received_amount = ? WHERE id = ?`
    ).run(newWallet, newPending, newReceived, user.id);

    db.prepare(
      `UPDATE daily_ledgers
       SET payment_status = 'received', claimed_at = ?, transaction_number = ?, notes = '২৪ ঘণ্টা পর সফলভাবে ওয়ালেটে গৃহীত ও নিষ্পত্তিকৃত'
       WHERE order_id = ? AND payment_status IN ('claimable', 'waiting')`
    ).run(nowIso, payoutTx, lockedOrd.id);

    if (!isFinalDay) {
      db.prepare(
        `INSERT INTO daily_ledgers (
          ledger_date, user_id, order_id, scheduled_amount, payment_status, transaction_number, notes, created_at
        ) VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?)`
      ).run(
        nowIso.slice(0, 10),
        user.id,
        lockedOrd.id,
        payoutAmt,
        generateUniqueCode('DLG'),
        `পণ্য সংগ্রহ #${lockedOrd.order_number} (দিন ${nextDaysClaimed + 1}/${totalDays}) — পরবর্তী ২৪ ঘণ্টা অপেক্ষমাণ`,
        nowIso
      );
    }

    db.prepare(
      `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
       VALUES (?, ?, 'daily_payout', ?, ?, 'completed', ?, ?, ?)`
    ).run(
      payoutTx,
      user.id,
      payoutAmt,
      newWallet,
      lockedOrd.order_number,
      `পণ্য সংগ্রহ #${lockedOrd.order_number} (${lockedOrd.product_name_bn}) — দিন ${nextDaysClaimed}/${totalDays} অর্থ গ্রহণ`,
      nowIso
    );

    // Multi-tier (B, C, D) bonus distribution on each daily payout when basis = 'daily_return'
    const bonusBasis = getSetting('referral_bonus_basis', 'daily_return');
    if (user.referred_by_user_id && bonusBasis === 'daily_return') {
      const prodRow = db.prepare(`SELECT * FROM products WHERE id = ?`).get(lockedOrd.product_id) as any;
      distributeMultiTierReferralBonus({
        buyerUser: user,
        product: prodRow,
        order: lockedOrd,
        baseAmount: payoutAmt,
        dayNumber: nextDaysClaimed,
        nowIso,
      });
    }
    ord = lockedOrd;
  });

  try {
    trx();
  } catch (err: any) {
    if (err?.status && err.status >= 400 && err.status < 500) {
      return res.status(err.status).json({ error: err.message });
    }
    logSystemError('server', 'order_claim', {
      userId: req.authUser?.id,
      message: err?.message || 'Order claim failed',
      severity: 'critical',
      extra: { orderId: ord.id, orderNumber: ord.order_number },
    });
    throw err;
  }
  const updatedClaimUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.authUser!.id);
  const payload = {
    ok: true,
    order: db.prepare(`SELECT * FROM orders WHERE id = ?`).get(ord.id),
    user: sanitizeUser(updatedClaimUser),
    payoutAmt,
    claimedDay: nextDaysClaimed,
    payoutTx,
    message: isFinalDay
      ? `৳${payoutAmt} সফলভাবে আপনার ওয়ালেটে গ্রহণ করা হয়েছে! পণ্যের সব দিন সম্পন্ন হয়েছে।`
      : `৳${payoutAmt} গৃহীত হয়েছে (${nextDaysClaimed}/${totalDays} দিন)। পরবর্তী অর্থ ২৪ ঘণ্টা পর গ্রহণ করতে পারবেন।`,
  };
  saveIdempotencyResponse(`order_claim_${rawOrderKey}`, req.authUser!.id, idemKey, 200, payload);
  res.json(payload);
});

// ============================================================================
// AI & LIVE AGENT SUPPORT ROUTES (WITH PHOTO/VIDEO & AI OTP SUPPORT)
// ============================================================================

const SUPPORT_MEDIA_MIME_EXT: Record<string, { ext: string; type: 'image' | 'video'; maxBytes: number }> = {
  'image/jpeg': { ext: 'jpg', type: 'image', maxBytes: 5 * 1024 * 1024 },
  'image/jpg': { ext: 'jpg', type: 'image', maxBytes: 5 * 1024 * 1024 },
  'image/png': { ext: 'png', type: 'image', maxBytes: 5 * 1024 * 1024 },
  'image/webp': { ext: 'webp', type: 'image', maxBytes: 5 * 1024 * 1024 },
  'image/gif': { ext: 'gif', type: 'image', maxBytes: 5 * 1024 * 1024 },
  'video/mp4': { ext: 'mp4', type: 'video', maxBytes: 20 * 1024 * 1024 },
  'video/webm': { ext: 'webm', type: 'video', maxBytes: 20 * 1024 * 1024 },
  'video/quicktime': { ext: 'mov', type: 'video', maxBytes: 20 * 1024 * 1024 },
};

const SUPPORT_MEDIA_CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};

function normalizeSupportMediaInput(body: any): {
  mediaUrl: string | null;
  mediaType: 'image' | 'video' | null;
  mediaName: string | null;
} {
  const rawUrl = String(body?.mediaUrl || '').trim();
  if (!rawUrl) {
    return { mediaUrl: null, mediaType: null, mediaName: null };
  }
  const match = rawUrl.match(/^\/api\/support\/media\/([a-f0-9]{24}\.(jpg|jpeg|png|webp|gif|mp4|webm|mov))$/);
  if (!match) {
    return { mediaUrl: null, mediaType: null, mediaName: null };
  }
  const ext = match[2];
  const inferredType: 'image' | 'video' = ['mp4', 'webm', 'mov'].includes(ext) ? 'video' : 'image';
  const rawName = String(body?.mediaName || '').replace(/[^\w.\-\u0980-\u09FF ]/g, '').trim().slice(0, 80);
  return {
    mediaUrl: rawUrl,
    mediaType: inferredType,
    mediaName: rawName || (inferredType === 'video' ? 'video' : 'photo'),
  };
}

type SupportMediaCaller = {
  id: number | null;
  role: 'admin' | 'agent' | 'member';
  firebaseUid?: string | null;
};

async function resolveSupportMediaCaller(req: express.Request): Promise<SupportMediaCaller | null> {
  const authHeader = String(req.headers.authorization || '');
  const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const adminCookie = parseCookie(req, 'fruvella_admin_session');
  const agentCookie = parseCookie(req, 'fruvella_agent_session');
  const sessionCookie = parseCookie(req, 'fruvella_session');

  for (const tok of [bearer, adminCookie, agentCookie, sessionCookie]) {
    if (!tok) continue;
    const payload = verifySessionToken(tok);
    if (!payload || !payload.userId) continue;
    const uRow = db
      .prepare(`SELECT id, role, status, firebase_uid FROM users WHERE id = ?`)
      .get(payload.userId) as { id: number; role: string; status?: string; firebase_uid?: string | null } | undefined;
    if (!uRow || uRow.status === 'deleted') continue;
    const role: 'admin' | 'agent' | 'member' =
      uRow.role === 'admin' ? 'admin' : uRow.role === 'agent' ? 'agent' : 'member';
    return { id: uRow.id, role, firebaseUid: uRow.firebase_uid || null };
  }

  if (bearer && bearer.includes('.') && !bearer.startsWith('fb_direct_')) {
    const fbDecoded = await verifyFirebaseIdToken(bearer);
    if (fbDecoded?.uid) {
      const fbEmail = String(fbDecoded.email || '').trim().toLowerCase();
      const configuredAdminUid = getSetting('admin_firebase_uid', '').trim();
      const isConfiguredRootAdmin =
        Boolean(configuredAdminUid) && fbDecoded.uid === configuredAdminUid;
      if (isConfiguredRootAdmin) {
        const admRow = db
          .prepare(`SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1`)
          .get() as { id: number } | undefined;
        return { id: admRow?.id ?? null, role: 'admin', firebaseUid: fbDecoded.uid };
      }
      const uByUid = db
        .prepare(`SELECT id, role, status FROM users WHERE firebase_uid = ? LIMIT 1`)
        .get(fbDecoded.uid) as { id: number; role: string; status?: string } | undefined;
      if (uByUid && uByUid.status !== 'deleted') {
        const role: 'admin' | 'agent' | 'member' =
          uByUid.role === 'admin'
            ? 'admin'
            : uByUid.role === 'agent'
            ? 'agent'
            : 'member';
        return { id: uByUid.id, role, firebaseUid: fbDecoded.uid };
      }
      const emailPhoneMatch = fbEmail.match(/^member\.(01[3-9]\d{8})@auth\.fruvella\.app$/);
      if (emailPhoneMatch) {
        const uByPhone = db
          .prepare(`SELECT id, role, status FROM users WHERE phone = ? LIMIT 1`)
          .get(emailPhoneMatch[1]) as { id: number; role: string; status?: string } | undefined;
        if (uByPhone && uByPhone.status !== 'deleted') {
          const role: 'admin' | 'agent' | 'member' =
            uByPhone.role === 'admin'
              ? 'admin'
              : uByPhone.role === 'agent'
              ? 'agent'
              : 'member';
          return { id: uByPhone.id, role, firebaseUid: fbDecoded.uid };
        }
      }
      return { id: null, role: 'member', firebaseUid: fbDecoded.uid };
    }
  }

  return null;
}

async function resolveAuthoritativeSupportMemberContext(params: {
  sessionPayload: ReturnType<typeof verifySessionToken>;
  fbDecoded: Awaited<ReturnType<typeof verifyFirebaseIdToken>>;
}): Promise<{
  verifiedMemberId: number;
  verifiedMemberPhone: string | null;
  memberName: string;
  memberCode: string;
  walletBalance: number;
  pendingAmount: number;
  receivedAmount: number;
  activeOrdersCount: number;
  claimableOrdersCount: number;
  ownRechargesCount: number;
  ownRechargesTotal: number;
  ownTopupsPendingCount: number;
  ownTopupsRejectedCount: number;
  ownTopupsLatestSummary: string;
  ownWithdrawsCount: number;
  ownWithdrawsPendingCount: number;
  ownWithdrawsApprovedTotal: number;
  ownWithdrawsLatestSummary: string;
  ownRecentOrdersSummary: string;
  teamCountB: number;
  teamCountC: number;
  teamCountD: number;
  teamTotalCount: number;
}> {
  const empty = {
    verifiedMemberId: 0,
    verifiedMemberPhone: null,
    memberName: 'সদস্য',
    memberCode: 'MEMBER',
    walletBalance: 0,
    pendingAmount: 0,
    receivedAmount: 0,
    activeOrdersCount: 0,
    claimableOrdersCount: 0,
    ownRechargesCount: 0,
    ownRechargesTotal: 0,
    ownTopupsPendingCount: 0,
    ownTopupsRejectedCount: 0,
    ownTopupsLatestSummary: '',
    ownWithdrawsCount: 0,
    ownWithdrawsPendingCount: 0,
    ownWithdrawsApprovedTotal: 0,
    ownWithdrawsLatestSummary: '',
    ownRecentOrdersSummary: '',
    teamCountB: 0,
    teamCountC: 0,
    teamCountD: 0,
    teamTotalCount: 0,
  };

  const toStatusBn = (st: string) => {
    const s = st.toLowerCase();
    if (s === 'approved' || s === 'completed' || s === 'claimed') return 'অনুমোদিত/সম্পন্ন';
    if (s === 'pending') return 'অপেক্ষমাণ';
    if (s === 'rejected' || s === 'cancelled') return 'বাতিল';
    if (s === 'claim_window_open') return 'ক্লেইম খোলা';
    if (s === 'waiting_24h' || s === 'active') return 'চলমান';
    return s || 'অজানা';
  };

  const uid = String(params.fbDecoded?.uid || '').trim();
  const admDb = uid ? getFirebaseAdminFirestore() : null;
  if (uid && admDb) {
    try {
      const mSnap = await admDb.collection('members').doc(uid).get();
      if (mSnap.exists) {
        const m = mSnap.data() || {};
        const [ordersSnap, topupsSnap, withdrawsSnap, teamSnap] = await Promise.all([
          admDb.collection('orders').where('uid', '==', uid).get().catch(() => null),
          admDb.collection('topup_requests').where('uid', '==', uid).get().catch(() => null),
          admDb.collection('withdraw_requests').where('uid', '==', uid).get().catch(() => null),
          admDb.collection('members').doc(uid).collection('team_members').limit(500).get().catch(() => null),
        ]);
        let activeOrdersCount = 0;
        let claimableOrdersCount = 0;
        const orderItems: Array<{ ts: number; text: string }> = [];
        if (ordersSnap) {
          for (const d of ordersSnap.docs) {
            const od = d.data() || {};
            const st = String(od.status || '');
            if (st === 'waiting_24h' || st === 'claim_window_open' || st === 'active') activeOrdersCount++;
            if (st === 'claim_window_open') claimableOrdersCount++;
            const prodLabel = String(od.product_name_bn || od.product_name || od.product_slug || 'পণ্য').slice(0, 40);
            const price = Number(od.price || od.amount || 0);
            const ts = Date.parse(String(od.created_at || od.purchased_at || '')) || 0;
            orderItems.push({ ts, text: `${prodLabel} (${price} টাকা, ${toStatusBn(st)})` });
          }
        }
        orderItems.sort((a, b) => b.ts - a.ts);
        const ownRecentOrdersSummary = orderItems.slice(0, 5).map((x) => x.text).join('; ');

        let ownRechargesCount = 0;
        let ownRechargesTotal = 0;
        let ownTopupsPendingCount = 0;
        let ownTopupsRejectedCount = 0;
        const topupItems: Array<{ ts: number; text: string }> = [];
        if (topupsSnap) {
          for (const d of topupsSnap.docs) {
            const t = d.data() || {};
            const st = String(t.status || '');
            const amt = Number(t.amount || 0);
            if (st === 'approved') {
              ownRechargesCount++;
              ownRechargesTotal += amt;
            } else if (st === 'pending') {
              ownTopupsPendingCount++;
            } else if (st === 'rejected') {
              ownTopupsRejectedCount++;
            }
            const ts = Date.parse(String(t.created_at || '')) || 0;
            topupItems.push({ ts, text: `${amt} টাকা (${toStatusBn(st)})` });
          }
        }
        topupItems.sort((a, b) => b.ts - a.ts);
        const ownTopupsLatestSummary = topupItems.slice(0, 3).map((x) => x.text).join(', ');

        let ownWithdrawsCount = 0;
        let ownWithdrawsPendingCount = 0;
        let ownWithdrawsApprovedTotal = 0;
        const withdrawItems: Array<{ ts: number; text: string }> = [];
        if (withdrawsSnap) {
          for (const d of withdrawsSnap.docs) {
            const w = d.data() || {};
            const st = String(w.status || '');
            const amt = Number(w.amount || 0);
            ownWithdrawsCount++;
            if (st === 'pending') ownWithdrawsPendingCount++;
            if (st === 'approved') ownWithdrawsApprovedTotal += amt;
            const ts = Date.parse(String(w.created_at || '')) || 0;
            withdrawItems.push({ ts, text: `${amt} টাকা (${toStatusBn(st)})` });
          }
        }
        withdrawItems.sort((a, b) => b.ts - a.ts);
        const ownWithdrawsLatestSummary = withdrawItems.slice(0, 3).map((x) => x.text).join(', ');

        let teamCountB = 0;
        let teamCountC = 0;
        let teamCountD = 0;
        if (teamSnap) {
          const seenB = new Set<string>();
          const seenC = new Set<string>();
          const seenD = new Set<string>();
          for (const d of teamSnap.docs) {
            const td = d.data() || {};
            const childUid = String(td.child_uid || d.id || '').trim();
            if (!childUid || childUid === uid) continue;
            const rawTier = String(td.tier || 'B').trim().toUpperCase();
            if (rawTier === 'C') seenC.add(childUid);
            else if (rawTier === 'D') seenD.add(childUid);
            else seenB.add(childUid);
          }
          teamCountB = seenB.size;
          teamCountC = seenC.size;
          teamCountD = seenD.size;
        }

        const sqlUser = db
          .prepare(`SELECT id FROM users WHERE firebase_uid = ? LIMIT 1`)
          .get(uid) as { id: number } | undefined;
        return {
          verifiedMemberId: sqlUser?.id || 0,
          verifiedMemberPhone: m.phone ? String(m.phone) : null,
          memberName: String(m.name || 'সদস্য'),
          memberCode: String(m.member_code || 'MEMBER'),
          walletBalance: Number(m.wallet_balance || 0),
          pendingAmount: Number(m.pending_amount || 0),
          receivedAmount: Number(m.received_amount || 0),
          activeOrdersCount,
          claimableOrdersCount,
          ownRechargesCount,
          ownRechargesTotal: Math.round(ownRechargesTotal * 100) / 100,
          ownTopupsPendingCount,
          ownTopupsRejectedCount,
          ownTopupsLatestSummary,
          ownWithdrawsCount,
          ownWithdrawsPendingCount,
          ownWithdrawsApprovedTotal: Math.round(ownWithdrawsApprovedTotal * 100) / 100,
          ownWithdrawsLatestSummary,
          ownRecentOrdersSummary,
          teamCountB,
          teamCountC,
          teamCountD,
          teamTotalCount: teamCountB + teamCountC + teamCountD,
        };
      }
    } catch (err: any) {
      console.warn('[support-ai] Firestore authoritative member lookup failed:', err?.message || err);
    }
  }

  let sqlUser: any = null;
  if (params.sessionPayload?.userId) {
    sqlUser = db.prepare(`SELECT * FROM users WHERE id = ? LIMIT 1`).get(params.sessionPayload.userId);
  }
  if (!sqlUser && uid) {
    sqlUser = db.prepare(`SELECT * FROM users WHERE firebase_uid = ? LIMIT 1`).get(uid);
  }
  if (!sqlUser && params.fbDecoded?.email) {
    const m = String(params.fbDecoded.email).trim().toLowerCase().match(/^member\.(01[3-9]\d{8})@auth\.fruvella\.app$/);
    if (m) {
      sqlUser = db.prepare(`SELECT * FROM users WHERE phone = ? LIMIT 1`).get(m[1]);
    }
  }
  if (!sqlUser || sqlUser.status === 'deleted') {
    return empty;
  }
  const orderStats = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status IN ('waiting_24h', 'claim_window_open', 'active') THEN 1 ELSE 0 END) as activeCnt,
         SUM(CASE WHEN status = 'claim_window_open' THEN 1 ELSE 0 END) as claimCnt
       FROM orders WHERE user_id = ?`
    )
    .get(sqlUser.id) as { activeCnt?: number; claimCnt?: number } | undefined;
  const recentOrderRows = db
    .prepare(`SELECT o.price, o.status, p.name_bn FROM orders o LEFT JOIN products p ON p.id = o.product_id WHERE o.user_id = ? ORDER BY o.id DESC LIMIT 5`)
    .all(sqlUser.id) as Array<{ price?: number; status?: string; name_bn?: string }>;
  const topupStats = db
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approvedCnt,
         SUM(CASE WHEN status = 'approved' THEN amount ELSE 0 END) as approvedTotal,
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pendingCnt,
         SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) as rejectedCnt
       FROM topup_requests WHERE user_id = ?`
    )
    .get(sqlUser.id) as { approvedCnt?: number; approvedTotal?: number; pendingCnt?: number; rejectedCnt?: number } | undefined;
  const latestTopupRows = db
    .prepare(`SELECT amount, status FROM topup_requests WHERE user_id = ? ORDER BY id DESC LIMIT 3`)
    .all(sqlUser.id) as Array<{ amount?: number; status?: string }>;
  const withdrawStats = db
    .prepare(
      `SELECT
         COUNT(*) as totalCnt,
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pendingCnt,
         SUM(CASE WHEN status = 'approved' THEN amount ELSE 0 END) as approvedTotal
       FROM withdraw_requests WHERE user_id = ?`
    )
    .get(sqlUser.id) as { totalCnt?: number; pendingCnt?: number; approvedTotal?: number } | undefined;
  const latestWithdrawRows = db
    .prepare(`SELECT amount, status FROM withdraw_requests WHERE user_id = ? ORDER BY id DESC LIMIT 3`)
    .all(sqlUser.id) as Array<{ amount?: number; status?: string }>;
  const tierBRows = db
    .prepare(`SELECT id FROM users WHERE (referred_by_user_id = ? OR referred_by_id = ?) AND status != 'deleted'`)
    .all(sqlUser.id, sqlUser.id) as Array<{ id: number }>;
  const tierBIds = tierBRows.map((r) => r.id);
  let teamCountC = 0;
  let teamCountD = 0;
  if (tierBIds.length > 0) {
    const placeholdersB = tierBIds.map(() => '?').join(',');
    const tierCRows = db
      .prepare(`SELECT id FROM users WHERE (referred_by_user_id IN (${placeholdersB}) OR referred_by_id IN (${placeholdersB})) AND status != 'deleted'`)
      .all(...tierBIds, ...tierBIds) as Array<{ id: number }>;
    teamCountC = tierCRows.length;
    const tierCIds = tierCRows.map((r) => r.id);
    if (tierCIds.length > 0) {
      const placeholdersC = tierCIds.map(() => '?').join(',');
      const cntDRow = db
        .prepare(`SELECT COUNT(*) as cnt FROM users WHERE (referred_by_user_id IN (${placeholdersC}) OR referred_by_id IN (${placeholdersC})) AND status != 'deleted'`)
        .get(...tierCIds, ...tierCIds) as { cnt?: number } | undefined;
      teamCountD = Number(cntDRow?.cnt || 0);
    }
  }
  return {
    verifiedMemberId: Number(sqlUser.id || 0),
    verifiedMemberPhone: sqlUser.phone ? String(sqlUser.phone) : null,
    memberName: String(sqlUser.name || 'সদস্য'),
    memberCode: String(sqlUser.member_code || 'MEMBER'),
    walletBalance: Number(sqlUser.wallet_balance || 0),
    pendingAmount: Number(sqlUser.pending_amount || 0),
    receivedAmount: Number(sqlUser.received_amount || 0),
    activeOrdersCount: Number(orderStats?.activeCnt || 0),
    claimableOrdersCount: Number(orderStats?.claimCnt || 0),
    ownRechargesCount: Number(topupStats?.approvedCnt || 0),
    ownRechargesTotal: Math.round(Number(topupStats?.approvedTotal || 0) * 100) / 100,
    ownTopupsPendingCount: Number(topupStats?.pendingCnt || 0),
    ownTopupsRejectedCount: Number(topupStats?.rejectedCnt || 0),
    ownTopupsLatestSummary: latestTopupRows.map((t) => `${Number(t.amount || 0)} টাকা (${toStatusBn(String(t.status || ''))})`).join(', '),
    ownWithdrawsCount: Number(withdrawStats?.totalCnt || 0),
    ownWithdrawsPendingCount: Number(withdrawStats?.pendingCnt || 0),
    ownWithdrawsApprovedTotal: Math.round(Number(withdrawStats?.approvedTotal || 0) * 100) / 100,
    ownWithdrawsLatestSummary: latestWithdrawRows.map((w) => `${Number(w.amount || 0)} টাকা (${toStatusBn(String(w.status || ''))})`).join(', '),
    ownRecentOrdersSummary: recentOrderRows.map((o) => `${String(o.name_bn || 'পণ্য').slice(0, 40)} (${Number(o.price || 0)} টাকা, ${toStatusBn(String(o.status || ''))})`).join('; '),
    teamCountB: tierBIds.length,
    teamCountC,
    teamCountD,
    teamTotalCount: tierBIds.length + teamCountC + teamCountD,
  };
}

app.post('/api/support/ai-vision', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const sessionPayload = bearer ? verifySessionToken(bearer) : null;
    const sessionOk = Boolean(sessionPayload);
    const bodyFbToken = typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken.trim() : '';
    const fbToken = bodyFbToken || (!sessionOk && bearer && bearer.includes('.') && !bearer.startsWith('fb_direct_') ? bearer : '');
    const fbDecoded = fbToken ? await verifyFirebaseIdToken(fbToken) : null;

    if (!sessionOk && !fbDecoded) {
      return res.status(401).json({ error: 'ছবি বিশ্লেষণের জন্য অনুগ্রহ করে লগইন করুন।' });
    }
    const visionActorKey = fbDecoded?.uid
      ? `mem_${fbDecoded.uid}`
      : `mem_tok_${bearer.slice(0, 16)}`;
    const visionRate = checkExpressSupportRateLimit(visionActorKey);
    if (!visionRate.allowed) {
      return res.status(429).json({ error: visionRate.error });
    }

    const parsedImg = parseImageDataUrl(req.body?.imageDataUrl);
    if (!parsedImg) {
      return res.status(400).json({ error: 'সঠিক ছবি (JPG, PNG বা WEBP) প্রদান করুন।' });
    }

    const rawHistory = Array.isArray(req.body?.conversationHistory) ? req.body.conversationHistory : [];
    const cleanHistory = rawHistory.slice(-6).map((m: any) => ({
      sender_type: String(m?.sender_type || 'member'),
      sender_name: String(m?.sender_name || 'সদস্য'),
      content: String(m?.content || '').slice(0, 400),
    }));

    await syncSettingsFromFirestoreIfNeeded();
    const visionProdStats = buildServerProductCatalogStats();
    const visionLiveSettings = buildLiveAiSettingsPayload();
    const authMemberCtx = await resolveAuthoritativeSupportMemberContext({ sessionPayload, fbDecoded });
    const aiRes = await analyzeSupportImageWithGemini({
      isGuest: false,
      verifiedMemberId: authMemberCtx.verifiedMemberId,
      verifiedMemberPhone: authMemberCtx.verifiedMemberPhone,
      memberName: authMemberCtx.memberName,
      memberCode: authMemberCtx.memberCode,
      walletBalance: authMemberCtx.walletBalance,
      pendingAmount: authMemberCtx.pendingAmount,
      receivedAmount: authMemberCtx.receivedAmount,
      activeOrdersCount: authMemberCtx.activeOrdersCount,
      claimableOrdersCount: authMemberCtx.claimableOrdersCount,
      ownRechargesCount: authMemberCtx.ownRechargesCount,
      ownRechargesTotal: authMemberCtx.ownRechargesTotal,
      productsSummary: visionProdStats.summary,
      activeProductsCount: visionProdStats.count,
      minProductPrice: visionProdStats.minPrice,
      maxProductPrice: visionProdStats.maxPrice,
      ...visionLiveSettings,
      unansweredRepeatCount: 0,
      conversationHistory: cleanHistory,
      userMessage: String(req.body?.userMessage || ''),
      image: parsedImg,
    });

    if (!aiRes.canAnswer) {
      console.error('[POST /api/support/ai-vision] non-answer response', {
        topicKey: aiRes.topicKey,
        hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
        mimeType: parsedImg.mimeType,
        base64Length: parsedImg.base64Data.length,
      });
      return res.status(502).json({
        ok: false,
        error: aiRes.replyBn,
        needsAgent: true,
        suggestedAction: aiRes.suggestedAction || 'escalate_agent',
        navTarget: aiRes.navTarget || null,
      });
    }

    const rawPersistTicketId = typeof req.body?.persistTicketId === 'string' ? req.body.persistTicketId.trim() : '';
    let persistedMsgId: string | null = null;
    if (fbDecoded?.uid && rawPersistTicketId === `tkt_mem_${fbDecoded.uid}`) {
      persistedMsgId = await saveTrustedSupportMessageToFirestore({
        ticketId: rawPersistTicketId,
        msgId: typeof req.body?.persistMsgId === 'string' ? req.body.persistMsgId : `msg_${Date.now()}_ai_vision`,
        senderType: 'ai',
        senderName: 'FRUVELLA AI সহায়ক',
        content: aiRes.replyBn,
        actionType: aiRes.suggestedAction || null,
        navTarget: aiRes.navTarget || null,
        unanswered: aiRes.canAnswer ? 0 : 1,
        firebaseIdToken: fbToken || null,
      });
    }

    return res.json({
      ok: true,
      replyBn: aiRes.replyBn,
      topicKey: aiRes.topicKey,
      canAnswer: aiRes.canAnswer,
      needsAgent: aiRes.needsAgent,
      suggestedAction: aiRes.suggestedAction || null,
      navTarget: aiRes.navTarget || null,
      ...(persistedMsgId ? { persistedMsgId } : {}),
    });
  } catch (err: any) {
    return res.status(502).json({
      error: err?.message || 'ছবিটি বিশ্লেষণ করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন বা এজেন্টের সাথে কথা বলুন।',
    });
  }
});

app.post('/api/support/persist-system-message', async (req, res) => {
  try {
    const kind = String(req.body?.kind || '').trim();
    const ticketId = String(req.body?.ticketId || '').trim();
    const requestedMsgId = typeof req.body?.msgId === 'string' ? req.body.msgId.trim() : '';
    const isGuest = Boolean(req.body?.isGuest);
    const guestSessionId = typeof req.body?.guestSessionId === 'string' ? req.body.guestSessionId.trim() : '';
    const guestToken = typeof req.body?.guestToken === 'string' ? req.body.guestToken.trim() : '';

    if (!ticketId || !['welcome', 'handoff_done', 'agent_busy', 'resolved_system', 'promo', 'migrate_from_guest'].includes(kind)) {
      return res.status(400).json({ error: 'সঠিক মেসেজ ধরন প্রদান করুন।' });
    }

    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const bodyFbToken = typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken.trim() : '';
    const fbToken = bodyFbToken || (bearer && bearer.includes('.') && !bearer.startsWith('fb_direct_') ? bearer : '');
    const fbDecoded = fbToken ? await verifyFirebaseIdToken(fbToken) : null;

    if (!isGuest) {
      if (!fbDecoded?.uid || ticketId !== `tkt_mem_${fbDecoded.uid}`) {
        return res.status(401).json({ error: 'অননুমোদিত অনুরোধ।' });
      }
    } else {
      if (
        !guestSessionId ||
        !guestToken ||
        guestToken.length < 16 ||
        ticketId !== `tkt_guest_${guestSessionId}_${guestToken}`
      ) {
        return res.status(401).json({ error: 'সঠিক গেস্ট সেশন পাওয়া যায়নি।' });
      }
    }

    if (kind === 'migrate_from_guest') {
      if (!fbDecoded?.uid || !guestSessionId || !guestToken || guestToken.length < 16) {
        return res.status(400).json({ error: 'মাইগ্রেশন তথ্য অসম্পূর্ণ।' });
      }
      const admDb = getConfiguredAdminFirestoreDb();
      if (!admDb) return res.json({ ok: false, skipped: true });
      const guestTicketId = `tkt_guest_${guestSessionId}_${guestToken}`;
      try {
        const guestMsgsSnap = await admDb
          .collection('support_tickets')
          .doc(guestTicketId)
          .collection('messages')
          .limit(40)
          .get();
        let copied = 0;
        for (const d of guestMsgsSnap.docs) {
          const m = d.data() || {};
          const origSender = String(m.sender_type || '');
          if (origSender === 'user' || origSender === 'member' || origSender === 'guest') continue;
          const safeSender: 'ai' | 'system' = origSender === 'ai' ? 'ai' : 'system';
          const migDocId = `mig_${guestSessionId}_${String(m.doc_id || d.id).replace(/[^a-zA-Z0-9_-]/g, '')}`.slice(0, 100);
          const saved = await saveTrustedSupportMessageToFirestore({
            ticketId,
            msgId: migDocId,
            senderType: safeSender,
            senderName: String(m.sender_name || (safeSender === 'ai' ? 'FRUVELLA AI সহায়ক' : 'সিস্টেম')),
            content: String(m.content || '').slice(0, 4000),
            actionType: m.action_type || null,
            unanswered: Number(m.is_unanswered_by_ai || 0),
            createdAtIso: String(m.created_at || new Date().toISOString()),
            firebaseIdToken: fbToken || null,
          });
          if (saved) copied++;
        }
        return res.json({ ok: copied > 0 || guestMsgsSnap.docs.length === 0, copied });
      } catch {
        return res.json({ ok: false, skipped: true });
      }
    }

    await syncSettingsFromFirestoreIfNeeded();
    let senderType: 'ai' | 'system' = 'ai';
    let senderName = 'FRUVELLA AI সহায়ক';
    let content = '';
    let actionType: string | null = null;

    if (kind === 'welcome') {
      content = isGuest
        ? 'আসসালামু আলাইকুম! আমি FRUVELLA-এর এআই সহায়ক। লগইন, নিবন্ধন, রেফার লিংক, পণ্য বা যেকোনো সাধারণ প্রশ্ন করতে পারেন।'
        : 'আসসালামু আলাইকুম! আমি FRUVELLA-এর AI সহায়ক। পণ্য সংগ্রহ, ওয়ালেট, বিকাশ/নগদ পেমেন্ট, বোনাস বা পাসওয়ার্ড রিসেট সংক্রান্ত যেকোনো প্রশ্ন করতে পারেন।';
    } else if (kind === 'handoff_done') {
      content = withSupportFooter(AGENT_HANDOFF_DONE_BN);
    } else if (kind === 'agent_busy') {
      content = withSupportFooter(AGENT_BUSY_AUTO_REPLY_BN);
    } else if (kind === 'resolved_system') {
      senderType = 'system';
      senderName = 'সিস্টেম';
      content = 'সমস্যা সমাধান নিশ্চিত করা হয়েছে। এখন থেকে FRUVELLA AI সহায়ক পুনরায় স্বাভাবিকভাবে উত্তর দেবে।';
    } else if (kind === 'promo') {
      const live = buildLiveAiSettingsPayload();
      content = buildAppTelegramPromoBn(live.appDownloadLink, live.telegramGroupLink) || '';
      actionType = 'app_telegram_cta';
      if (!content) return res.json({ ok: true, skipped: true });
    }

    const savedId = await saveTrustedSupportMessageToFirestore({
      ticketId,
      msgId: requestedMsgId || `msg_${Date.now()}_${senderType}`,
      senderType,
      senderName,
      content,
      actionType,
      guestToken: isGuest ? guestToken : null,
      firebaseIdToken: fbToken || null,
    });
    return res.json({ ok: Boolean(savedId), msgId: savedId || undefined, sender_type: senderType, content });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'মেসেজ সংরক্ষণ করা যায়নি।' });
  }
});

app.post('/api/support/persist-ai-reply', async (req, res) => {
  try {
    const ticketId = String(req.body?.ticketId || '').trim();
    const requestedMsgId = typeof req.body?.msgId === 'string' ? req.body.msgId.trim() : '';
    const rawContent = String(req.body?.content || '').trim();
    const isGuest = Boolean(req.body?.isGuest);
    const guestSessionId = typeof req.body?.guestSessionId === 'string' ? req.body.guestSessionId.trim() : '';
    const guestToken = typeof req.body?.guestToken === 'string' ? req.body.guestToken.trim() : '';

    if (!ticketId || !rawContent) {
      return res.status(400).json({ error: 'সঠিক টিকেট আইডি ও বার্তা প্রদান করুন।' });
    }

    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const bodyFbToken = typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken.trim() : '';
    const fbToken = bodyFbToken || (bearer && bearer.includes('.') && !bearer.startsWith('fb_direct_') ? bearer : '');
    const fbDecoded = fbToken ? await verifyFirebaseIdToken(fbToken) : null;

    if (!isGuest) {
      if (!fbDecoded?.uid || ticketId !== `tkt_mem_${fbDecoded.uid}`) {
        return res.status(401).json({ error: 'অননুমোদিত অনুরোধ।' });
      }
    } else {
      if (
        !guestSessionId ||
        !guestToken ||
        guestToken.length < 16 ||
        ticketId !== `tkt_guest_${guestSessionId}_${guestToken}`
      ) {
        return res.status(401).json({ error: 'সঠিক গেস্ট সেশন পাওয়া যায়নি।' });
      }
    }

    const actorKey = isGuest ? `guest_${guestSessionId}` : `mem_${fbDecoded!.uid}`;
    const rate = checkExpressSupportRateLimit(actorKey);
    if (!rate.allowed) {
      return res.status(429).json({ error: rate.error });
    }

    // Never allow AI replies persisted through this route to leak secrets, keys, passwords, or 6-digit OTPs
    const safeContent = sanitizeSecretContent(rawContent.slice(0, 4000));
    const savedId = await saveTrustedSupportMessageToFirestore({
      ticketId,
      msgId: requestedMsgId || `msg_${Date.now()}_ai`,
      senderType: 'ai',
      senderName: 'FRUVELLA AI সহায়ক',
      content: safeContent,
      actionType: typeof req.body?.actionType === 'string' ? req.body.actionType.slice(0, 64) : null,
      navTarget: typeof req.body?.navTarget === 'string' ? req.body.navTarget.slice(0, 64) : null,
      unanswered: Number(req.body?.unanswered ? 1 : 0),
      guestToken: isGuest ? guestToken : null,
      createdAtIso: typeof req.body?.createdAtIso === 'string' ? req.body.createdAtIso : undefined,
      firebaseIdToken: fbToken || null,
    });
    return res.json({ ok: Boolean(savedId), msgId: savedId || undefined });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'AI উত্তর সংরক্ষণ করা যায়নি।' });
  }
});

app.post('/api/support/ai-chat', async (req, res) => {
  try {
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const sessionPayload = bearer ? verifySessionToken(bearer) : null;
    const sessionOk = Boolean(sessionPayload);
    const bodyFbToken = typeof req.body?.firebaseIdToken === 'string' ? req.body.firebaseIdToken.trim() : '';
    const fbToken = bodyFbToken || (!sessionOk && bearer && bearer.includes('.') && !bearer.startsWith('fb_direct_') ? bearer : '');
    const fbDecoded = fbToken ? await verifyFirebaseIdToken(fbToken) : null;

    if (!sessionOk && !fbDecoded) {
      return res.status(401).json({ error: 'চ্যাট সহায়তার জন্য অনুগ্রহ করে লগইন করুন।' });
    }
    const chatActorKey = fbDecoded?.uid
      ? `mem_${fbDecoded.uid}`
      : `mem_tok_${bearer.slice(0, 16)}`;
    const chatRate = checkExpressSupportRateLimit(chatActorKey);
    if (!chatRate.allowed) {
      return res.status(429).json({ error: chatRate.error });
    }

    const userMessage = String(req.body?.userMessage || '').trim();
    if (!userMessage) {
      return res.status(400).json({ error: 'অনুগ্রহ করে আপনার বার্তাটি লিখুন।' });
    }

    const rawHistory = Array.isArray(req.body?.conversationHistory) ? req.body.conversationHistory : [];
    const cleanHistory = rawHistory.slice(-10).map((m: any) => ({
      sender_type: String(m?.sender_type || 'member'),
      sender_name: String(m?.sender_name || 'সদস্য'),
      content: String(m?.content || '').slice(0, 400),
    }));

    await syncSettingsFromFirestoreIfNeeded();
    const chatProdStats = buildServerProductCatalogStats();
    const incomingNotices =
      fbDecoded || sessionOk
        ? sanitizeIncomingGlobalNotices(req.body?.liveAdminInfo?.globalNotices)
        : [];
    const chatLiveSettings = buildLiveAiSettingsPayload(incomingNotices);
    const authMemberCtx = await resolveAuthoritativeSupportMemberContext({ sessionPayload, fbDecoded });
    const pickLive = (incoming: unknown, fallback: string) =>
      incoming !== undefined && incoming !== null && String(incoming).trim() !== ''
        ? String(incoming).trim()
        : fallback;
    const aiCtx = {
      isGuest: false,
      verifiedMemberId: authMemberCtx.verifiedMemberId,
      verifiedMemberPhone: authMemberCtx.verifiedMemberPhone,
      memberName: authMemberCtx.memberName,
      memberCode: authMemberCtx.memberCode,
      walletBalance: authMemberCtx.walletBalance,
      pendingAmount: authMemberCtx.pendingAmount,
      receivedAmount: authMemberCtx.receivedAmount,
      activeOrdersCount: authMemberCtx.activeOrdersCount,
      claimableOrdersCount: authMemberCtx.claimableOrdersCount,
      ownRechargesCount: authMemberCtx.ownRechargesCount,
      ownRechargesTotal: authMemberCtx.ownRechargesTotal,
      ownTopupsPendingCount: authMemberCtx.ownTopupsPendingCount,
      ownTopupsRejectedCount: authMemberCtx.ownTopupsRejectedCount,
      ownTopupsLatestSummary: authMemberCtx.ownTopupsLatestSummary,
      ownWithdrawsCount: authMemberCtx.ownWithdrawsCount,
      ownWithdrawsPendingCount: authMemberCtx.ownWithdrawsPendingCount,
      ownWithdrawsApprovedTotal: authMemberCtx.ownWithdrawsApprovedTotal,
      ownWithdrawsLatestSummary: authMemberCtx.ownWithdrawsLatestSummary,
      ownRecentOrdersSummary: authMemberCtx.ownRecentOrdersSummary,
      teamCountB: authMemberCtx.teamCountB,
      teamCountC: authMemberCtx.teamCountC,
      teamCountD: authMemberCtx.teamCountD,
      teamTotalCount: authMemberCtx.teamTotalCount,
      productsSummary: chatProdStats.summary,
      activeProductsCount: chatProdStats.count,
      minProductPrice: chatProdStats.minPrice,
      maxProductPrice: chatProdStats.maxPrice,
      referralBonusAmount: pickLive(req.body?.referralBonusAmount, chatLiveSettings.referralBonusAmount),
      productBonusAmount: pickLive(req.body?.productBonusAmount, chatLiveSettings.productBonusAmount),
      loginBonusAmount: pickLive(req.body?.loginBonusAmount, chatLiveSettings.loginBonusAmount),
      withdrawFeePercent: pickLive(req.body?.withdrawFeePercent, chatLiveSettings.withdrawFeePercent),
      withdrawTimeLabel: pickLive(req.body?.withdrawTimeLabel, chatLiveSettings.withdrawTimeLabel),
      minWithdrawAmount: pickLive(req.body?.minWithdrawAmount, chatLiveSettings.minWithdrawAmount),
      maxWithdrawAmount: pickLive(req.body?.maxWithdrawAmount, chatLiveSettings.maxWithdrawAmount),
      minTopupAmount: pickLive(req.body?.minTopupAmount, chatLiveSettings.minTopupAmount),
      targetDays: pickLive(req.body?.targetDays, chatLiveSettings.targetDays),
      targetRechargeAmount: pickLive(req.body?.targetRechargeAmount, chatLiveSettings.targetRechargeAmount),
      targetBonusAmount: pickLive(req.body?.targetBonusAmount, chatLiveSettings.targetBonusAmount),
      appAnnouncement: req.body?.appAnnouncement !== undefined ? String(req.body.appAnnouncement).trim() : chatLiveSettings.appAnnouncement,
      appDownloadLink: req.body?.appDownloadLink !== undefined ? String(req.body.appDownloadLink).trim() : chatLiveSettings.appDownloadLink,
      telegramEnabled:
        req.body?.telegramEnabled !== undefined
          ? Boolean(req.body.telegramEnabled)
          : chatLiveSettings.telegramEnabled,
      telegramGroupLink:
        req.body?.telegramGroupLink !== undefined
          ? resolveEffectiveTelegramUrl(
              req.body?.telegramEnabled !== undefined
                ? String(Boolean(req.body.telegramEnabled))
                : getSetting('telegram_enabled', 'false'),
              String(req.body.telegramGroupLink).trim()
            )
          : chatLiveSettings.telegramGroupLink,
      aiCustomInstructions: chatLiveSettings.aiCustomInstructions,
      liveAdminInfo: chatLiveSettings.liveAdminInfo,
      unansweredRepeatCount: 0,
      conversationHistory: cleanHistory,
      userMessage,
    };

    const wantsStream =
      String(req.headers.accept || '').includes('text/event-stream') ||
      String(req.query?.stream || '') === '1' ||
      req.body?.stream === true;

    if (wantsStream) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();
      let clientClosed = false;
      req.on('close', () => {
        clientClosed = true;
      });
      const sendEvent = (event: string, data: Record<string, any>) => {
        if (clientClosed || res.writableEnded) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      let lastStreamText = '';
      const aiRes = await generateContextualSupportChatStreamWithGemini(aiCtx, (partialText) => {
        if (partialText && partialText !== lastStreamText) {
          lastStreamText = partialText;
          sendEvent('delta', { text: partialText });
        }
      });
      const rawPersistTicketId = typeof req.body?.persistTicketId === 'string' ? req.body.persistTicketId.trim() : '';
      let persistedMsgId: string | null = null;
      if (fbDecoded?.uid && rawPersistTicketId === `tkt_mem_${fbDecoded.uid}` && aiRes.topicKey !== 'ai_unavailable') {
        persistedMsgId = await saveTrustedSupportMessageToFirestore({
          ticketId: rawPersistTicketId,
          msgId: typeof req.body?.persistMsgId === 'string' ? req.body.persistMsgId : `msg_${Date.now()}_ai`,
          senderType: 'ai',
          senderName: 'FRUVELLA AI সহায়ক',
          content: aiRes.replyBn,
          actionType: aiRes.suggestedAction || null,
          navTarget: aiRes.navTarget || null,
          unanswered: aiRes.canAnswer ? 0 : 1,
          createdAtIso: typeof req.body?.createdAtIso === 'string' ? req.body.createdAtIso : undefined,
          firebaseIdToken: fbToken || null,
        });
      }
      sendEvent('done', {
        ok: aiRes.topicKey !== 'ai_unavailable',
        replyBn: aiRes.replyBn,
        topicKey: aiRes.topicKey,
        canAnswer: aiRes.canAnswer,
        needsAgent: aiRes.needsAgent,
        suggestedAction: aiRes.suggestedAction || null,
        navTarget: aiRes.navTarget || null,
        ...(persistedMsgId ? { persistedMsgId } : {}),
      });
      if (!res.writableEnded) res.end();
      return;
    }

    const aiRes = await generateContextualSupportChatWithGemini(aiCtx);

    if (aiRes.topicKey === 'ai_unavailable') {
      return res.status(502).json({
        ok: false,
        error: aiRes.replyBn,
        needsAgent: true,
        suggestedAction: aiRes.suggestedAction || 'confirm_agent_handoff',
        navTarget: aiRes.navTarget || null,
      });
    }

    const rawPersistTicketId = typeof req.body?.persistTicketId === 'string' ? req.body.persistTicketId.trim() : '';
    let persistedMsgId: string | null = null;
    if (fbDecoded?.uid && rawPersistTicketId === `tkt_mem_${fbDecoded.uid}`) {
      persistedMsgId = await saveTrustedSupportMessageToFirestore({
        ticketId: rawPersistTicketId,
        msgId: typeof req.body?.persistMsgId === 'string' ? req.body.persistMsgId : `msg_${Date.now()}_ai`,
        senderType: 'ai',
        senderName: 'FRUVELLA AI সহায়ক',
        content: aiRes.replyBn,
        actionType: aiRes.suggestedAction || null,
        navTarget: aiRes.navTarget || null,
        unanswered: aiRes.canAnswer ? 0 : 1,
        createdAtIso: typeof req.body?.createdAtIso === 'string' ? req.body.createdAtIso : undefined,
        firebaseIdToken: fbToken || null,
      });
    }

    return res.json({
      ok: true,
      replyBn: aiRes.replyBn,
      topicKey: aiRes.topicKey,
      canAnswer: aiRes.canAnswer,
      needsAgent: aiRes.needsAgent,
      suggestedAction: aiRes.suggestedAction || null,
      navTarget: aiRes.navTarget || null,
      ...(persistedMsgId ? { persistedMsgId } : {}),
    });
  } catch {
    if (res.headersSent) {
      if (!res.writableEnded) {
        res.write(
          `event: done\ndata: ${JSON.stringify({
            ok: true,
            replyBn: withSupportFooter(
              'এই মুহূর্তে আপনার প্রশ্নটির সম্পূর্ণ উত্তর নিশ্চিত করা যাচ্ছে না। আপনি চাইলে লাইভ এজেন্টের সাথে কথা বলতে পারেন।'
            ),
            topicKey: 'ai_timeout_fallback',
            canAnswer: false,
            needsAgent: true,
            suggestedAction: 'confirm_agent_handoff',
            navTarget: null,
          })}\n\n`
        );
        res.end();
      }
      return;
    }
    return res.json({
      ok: true,
      replyBn: withSupportFooter(
        'এই মুহূর্তে আপনার প্রশ্নটির সম্পূর্ণ উত্তর নিশ্চিত করা যাচ্ছে না। আপনি চাইলে লাইভ এজেন্টের সাথে কথা বলতে পারেন।'
      ),
      topicKey: 'ai_timeout_fallback',
      canAnswer: false,
      needsAgent: true,
      suggestedAction: 'confirm_agent_handoff',
      navTarget: null,
    });
  }
});

app.post('/api/support/media', async (req, res) => {
  const caller = await resolveSupportMediaCaller(req);
  if (!caller) {
    return res.status(401).json({ error: 'মিডিয়া আপলোডের জন্য অনুগ্রহ করে লগইন করুন।' });
  }
  const { dataUrl, fileName, mimeType, ticketId } = req.body || {};
  const rawDataUrl = String(dataUrl || '').trim();
  const match = rawDataUrl.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) {
    return res.status(400).json({ error: 'সঠিক ছবি বা ভিডিও ফাইল নির্বাচন করুন (JPG, PNG, WEBP, GIF, MP4, WEBM, MOV)।' });
  }
  const detectedMime = String(mimeType || match[1] || '').toLowerCase();
  const spec = SUPPORT_MEDIA_MIME_EXT[detectedMime] || SUPPORT_MEDIA_MIME_EXT[match[1].toLowerCase()];
  if (!spec) {
    return res.status(400).json({ error: 'সমর্থিত ফরম্যাট: JPG, PNG, WEBP, GIF, MP4, WEBM বা MOV।' });
  }
  const buffer = Buffer.from(match[2], 'base64');
  if (!buffer.length || buffer.length > spec.maxBytes) {
    return res.status(400).json({
      error:
        spec.type === 'image'
          ? 'ছবির আকার সর্বোচ্চ ৫ মেগাবাইট হতে পারবে।'
          : 'ভিডিওর আকার সর্বোচ্চ ২০ মেগাবাইট হতে পারবে।',
    });
  }

  let validatedTicketId: number | null = null;
  if (ticketId !== undefined && ticketId !== null && ticketId !== '') {
    const numTkt = Number(ticketId);
    if (Number.isInteger(numTkt) && numTkt > 0) {
      const tRow = db
        .prepare(`SELECT id, user_id, assigned_agent_id FROM support_tickets WHERE id = ?`)
        .get(numTkt) as { id: number; user_id: number | null; assigned_agent_id: number | null } | undefined;
      if (tRow) {
        if (caller.role === 'admin') {
          validatedTicketId = tRow.id;
        } else if (caller.role === 'agent' && caller.id !== null && tRow.assigned_agent_id === caller.id) {
          validatedTicketId = tRow.id;
        } else if (caller.role === 'member' && caller.id !== null && tRow.user_id === caller.id) {
          validatedTicketId = tRow.id;
        }
      }
    }
  }

  const SUPPORT_MEDIA_MAX_TOTAL_BYTES = 200 * 1024 * 1024;
  const SUPPORT_MEDIA_MAX_FILES = 1500;
  try {
    const dirEntries = fs.readdirSync(SUPPORT_MEDIA_DIR, { withFileTypes: true });
    let totalBytes = 0;
    let totalFiles = 0;
    for (const ent of dirEntries) {
      if (!ent.isFile()) continue;
      totalFiles++;
      try {
        totalBytes += fs.statSync(path.join(SUPPORT_MEDIA_DIR, ent.name)).size;
      } catch {
        // ignore transient file race
      }
    }
    if (totalFiles >= SUPPORT_MEDIA_MAX_FILES || totalBytes + buffer.length > SUPPORT_MEDIA_MAX_TOTAL_BYTES) {
      return res.status(507).json({
        error: 'সার্ভারের সাপোর্ট ফাইল স্টোরেজ সীমা পূর্ণ হয়েছে। অনুগ্রহ করে অ্যাডমিনের সাথে যোগাযোগ করুন।',
      });
    }
  } catch {
    // directory may be freshly created
  }

  const randomName = `${crypto.randomBytes(12).toString('hex')}.${spec.ext}`;
  const fullPath = path.join(SUPPORT_MEDIA_DIR, randomName);
  fs.writeFileSync(fullPath, buffer);

  const mediaUrl = `/api/support/media/${randomName}`;
  const fileSha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  db.prepare(
    `INSERT OR REPLACE INTO support_media_hashes (media_url, sha256, created_at, owner_user_id, ticket_id) VALUES (?, ?, ?, ?, ?)`
  ).run(mediaUrl, fileSha256, new Date().toISOString(), caller.id, validatedTicketId);

  const safeDisplayName = String(fileName || randomName)
    .replace(/[^\w.\-\u0980-\u09FF ]/g, '')
    .trim()
    .slice(0, 80);

  return res.json({
    ok: true,
    mediaUrl,
    mediaType: spec.type,
    mediaName: safeDisplayName || randomName,
  });
});

function resolveSupportMediaFileAndHash(mediaUrl?: string | null): {
  sha256: string | null;
  readBase64AndMime: () => { base64Data: string; mimeType: string } | null;
} {
  const cleanUrl = String(mediaUrl || '').trim();
  const m = cleanUrl.match(/^\/api\/support\/media\/([a-f0-9]{24}\.(jpg|jpeg|png|webp|gif|mp4|webm|mov))$/);
  if (!m) {
    return { sha256: null, readBase64AndMime: () => null };
  }
  const filename = m[1];
  const ext = m[2].toLowerCase();
  const fullPath = path.resolve(SUPPORT_MEDIA_DIR, filename);
  if (!fullPath.startsWith(SUPPORT_MEDIA_DIR + path.sep) || !fs.existsSync(fullPath)) {
    return { sha256: null, readBase64AndMime: () => null };
  }
  const existing = db
    .prepare(`SELECT sha256 FROM support_media_hashes WHERE media_url = ?`)
    .get(cleanUrl) as any;
  let sha256: string | null = existing?.sha256 || null;
  if (!sha256) {
    try {
      const buf = fs.readFileSync(fullPath);
      sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      db.prepare(
        `INSERT OR IGNORE INTO support_media_hashes (media_url, sha256, created_at) VALUES (?, ?, ?)`
      ).run(cleanUrl, sha256, new Date().toISOString());
    } catch {
      sha256 = null;
    }
  }
  return {
    sha256,
    readBase64AndMime: () => {
      try {
        const buf = fs.readFileSync(fullPath);
        const mimeType = SUPPORT_MEDIA_CONTENT_TYPES[ext] || 'image/jpeg';
        return { base64Data: buf.toString('base64'), mimeType };
      } catch {
        return null;
      }
    },
  };
}

async function handleMemberSupportRechargeStep(params: {
  user: any;
  ticket: any;
  rawText: string;
  media: { mediaUrl: string | null; mediaType: 'image' | 'video' | null };
}): Promise<{ handled: boolean; replyBn?: string; topicKey?: string; canAnswer?: boolean; needsAgent?: boolean }> {
  const { user, ticket, rawText, media } = params;
  const sessionRow = db
    .prepare(`SELECT state_json FROM support_recharge_sessions WHERE ticket_id = ?`)
    .get(ticket.id) as any;
  let curState: RechargeFlowState = { stage: 'idle' };
  if (sessionRow?.state_json) {
    try {
      curState = JSON.parse(sessionRow.state_json);
    } catch {
      curState = { stage: 'idle' };
    }
  }

  // Any screenshot uploaded outside the active 3-screenshot dispute wizard goes straight to AI Vision
  if (curState.stage === 'idle' && media.mediaType === 'image') {
    return { handled: false };
  }

  // Do not hijack explicit live-agent or privacy/OTP queries if not waiting for a recharge image
  if (
    curState.stage !== 'idle' &&
    /(এজেন্ট|agent|সরাসরি কথা|লাইভ সাপোর্ট)/i.test(rawText) &&
    !media.mediaUrl
  ) {
    db.prepare(`DELETE FROM support_recharge_sessions WHERE ticket_id = ?`).run(ticket.id);
    return { handled: false };
  }

  const imageHash =
    media.mediaUrl && media.mediaType === 'image'
      ? resolveSupportMediaFileAndHash(media.mediaUrl).sha256
      : null;

  const flowOut = advanceRechargeFlow({
    state: curState,
    isGuest: false,
    memberRegisteredPhone: user.phone,
    userMessage: rawText,
    media: {
      mediaUrl: media.mediaUrl,
      mediaType: media.mediaType,
      imageHash,
    },
  });

  if (!flowOut.handled) {
    return { handled: false };
  }

  const nowIso = new Date().toISOString();
  const resetSession = () => {
    db.prepare(
      `INSERT INTO support_recharge_sessions (ticket_id, user_id, stage, state_json, updated_at)
       VALUES (?, ?, 'idle', ?, ?)
       ON CONFLICT(ticket_id) DO UPDATE SET stage = 'idle', state_json = excluded.state_json, updated_at = excluded.updated_at`
    ).run(ticket.id, user.id, JSON.stringify({ stage: 'idle', updated_at: nowIso }), nowIso);
  };

  if (!flowOut.readyToVerify) {
    db.prepare(
      `INSERT INTO support_recharge_sessions (ticket_id, user_id, stage, state_json, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(ticket_id) DO UPDATE SET stage = excluded.stage, state_json = excluded.state_json, updated_at = excluded.updated_at`
    ).run(ticket.id, user.id, flowOut.nextState.stage, JSON.stringify(flowOut.nextState), nowIso);

    return {
      handled: true,
      replyBn: flowOut.replyBn,
      topicKey: flowOut.topicKey || 'recharge_flow',
      canAnswer: true,
      needsAgent: false,
    };
  }

  // All 6 steps collected -> run strict verification checks!
  const senderNumber = normalizeBdPhone(flowOut.nextState.sender_number || '') || '';
  const trxId = String(flowOut.nextState.trx_id || '').trim();
  const txHash = String(flowOut.nextState.tx_screenshot_hash || '').trim();
  const homeHash = String(flowOut.nextState.home_screenshot_hash || '').trim();
  const recordHash = String(flowOut.nextState.record_screenshot_hash || '').trim();

  if (!senderNumber || !trxId || !txHash || !homeHash || !recordHash) {
    resetSession();
    return {
      handled: true,
      replyBn: 'জমা দেওয়া তথ্য অসম্পূর্ণ রয়েছে। সঠিক প্রমাণসহ পুনরায় চেষ্টা করুন।',
      topicKey: 'recharge_incomplete',
      canAnswer: true,
      needsAgent: false,
    };
  }

  // 1. Check TrxID was never previously credited
  const alreadyCredited = db
    .prepare(`SELECT id FROM topup_requests WHERE LOWER(trx_id) = LOWER(?) AND status = 'approved'`)
    .get(trxId);
  if (alreadyCredited) {
    resetSession();
    return {
      handled: true,
      replyBn:
        'এই ট্রানজ্যাকশন আইডি (TrxID) দিয়ে আগেই টাকা যোগ করা হয়েছে। একই TrxID দিয়ে দ্বিতীয়বার টাকা যোগ করা যাবে না।',
      topicKey: 'recharge_already_credited',
      canAnswer: true,
      needsAgent: false,
    };
  }

  // 2. Check none of the 3 screenshots were previously used
  const reusedHash = db
    .prepare(`SELECT sha256 FROM used_screenshot_hashes WHERE sha256 IN (?, ?, ?) LIMIT 1`)
    .get(txHash, homeHash, recordHash) as any;
  if (reusedHash) {
    resetSession();
    return {
      handled: true,
      replyBn:
        'জমা দেওয়া স্ক্রিনশটগুলোর মধ্যে অন্তত একটি আগেও ব্যবহৃত হয়েছে। পুরোনো বা একই স্ক্রিনশট দিয়ে পুনরায় টাকা যোগ করা যাবে না।',
      topicKey: 'recharge_screenshot_reused',
      canAnswer: true,
      needsAgent: false,
    };
  }

  // 3. Find matching topup_requests belonging to THIS member
  const topup = db
    .prepare(
      `SELECT * FROM topup_requests WHERE user_id = ? AND LOWER(trx_id) = LOWER(?) ORDER BY id DESC LIMIT 1`
    )
    .get(user.id, trxId) as any;

  if (!topup) {
    resetSession();
    return {
      handled: true,
      replyBn:
        'আপনার অ্যাকাউন্টে এই ট্রানজ্যাকশন আইডি (TrxID)-এর কোনো অমীমাংসিত (Pending) রিচার্জ অনুরোধ পাওয়া যায়নি। রিচার্জ পেজে সঠিক TrxID জমা দিয়ে তারপর যাচাই করুন।',
      topicKey: 'recharge_not_found',
      canAnswer: true,
      needsAgent: false,
    };
  }

  if (topup.status === 'rejected') {
    resetSession();
    return {
      handled: true,
      replyBn: 'এই ট্রানজ্যাকশন আইডি (TrxID)-এর রিচার্জ অনুরোধটি যাচাইয়ে বাতিল রয়েছে।',
      topicKey: 'recharge_rejected',
      canAnswer: true,
      needsAgent: false,
    };
  }

  if (topup.sender_number) {
    const storedSender = normalizeBdPhone(String(topup.sender_number)) || String(topup.sender_number).trim();
    if (storedSender !== senderNumber) {
      resetSession();
      return {
        handled: true,
        replyBn:
          'প্রেরকের নাম্বারটি আপনার রিচার্জ অনুরোধের প্রেরকের নাম্বারের সাথে মিলছে না। সঠিক প্রমাণ ছাড়া টাকা যোগ করা সম্ভব নয়।',
        topicKey: 'recharge_sender_mismatch',
        canAnswer: true,
        needsAgent: false,
      };
    }
  }

  // 4. Optional AI Vision inspection of the 3 screenshots
  const txImg = resolveSupportMediaFileAndHash(flowOut.nextState.tx_screenshot_url).readBase64AndMime();
  const homeImg = resolveSupportMediaFileAndHash(flowOut.nextState.home_screenshot_url).readBase64AndMime();
  const recImg = resolveSupportMediaFileAndHash(flowOut.nextState.record_screenshot_url).readBase64AndMime();
  if (txImg && homeImg && recImg) {
    const vision = await verifyRechargeScreenshotsWithGemini({
      expectedTrxId: trxId,
      expectedAmount: Number(topup.amount),
      expectedSender: senderNumber,
      txImage: txImg,
      homeImage: homeImg,
      recordImage: recImg,
    });
    if (!vision.valid) {
      resetSession();
      return {
        handled: true,
        replyBn:
          vision.reasonBn ||
          'জমা দেওয়া স্ক্রিনশটগুলোর সাথে প্রদত্ত TrxID বা রিচার্জের তথ্য মেলেনি। সঠিক স্ক্রিনশট দিন।',
        topicKey: 'recharge_vision_mismatch',
        canAnswer: true,
        needsAgent: false,
      };
    }
  }

  // 5. Proof validated without AI self-approval — ONLY Admin can approve or reject topups!
  if (topup.status === 'approved') {
    resetSession();
    return {
      handled: true,
      replyBn: 'এই রিচার্জ অনুরোধটি ইতিমধ্যে অনুমোদিত হয়েছে এবং টাকা যোগ করা হয়েছে।',
      topicKey: 'recharge_already_credited',
      canAnswer: true,
      needsAgent: false,
    };
  }

  try {
    db.prepare(
      `UPDATE topup_requests
       SET sender_number = COALESCE(NULLIF(?, ''), sender_number),
           admin_note = COALESCE(admin_note, 'সদস্য প্রমাণ জমা দিয়েছেন (অ্যাডমিন অনুমোদনের অপেক্ষায়)')
       WHERE id = ? AND status = 'pending'`
    ).run(senderNumber, topup.id);

    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at) VALUES (?, ?, ?, 'payment', ?)`
    ).run(
      user.id,
      'রিচার্জ প্রমাণ জমা হয়েছে',
      `আপনার ৳${Number(topup.amount || 0)} রিচার্জের তথ্য (TrxID: ${trxId}) অ্যাডমিনের যাচাইয়ের জন্য পাঠানো হয়েছে। অ্যাডমিন অনুমোদন করলে টাকা যোগ হবে।`,
      nowIso
    );
    resetSession();
  } catch {
    resetSession();
  }

  logAdminAudit(0, 'FRUVELLA সাপোর্ট', 'TOPUP_PROOF_QUEUED_FOR_ADMIN', 'topup', topup.request_number, {
    userId: user.id,
    amount: Number(topup.amount || 0),
    trxId,
    senderNumber,
  });

  return {
    handled: true,
    replyBn: `ধন্যবাদ! আপনার প্রেরকের নাম্বার, TrxID (${trxId}) এবং স্ক্রিনশট প্রমাণ অ্যাডমিন প্যানেলে পাঠানো হয়েছে। রিচার্জ অনুমোদন শুধুমাত্র অ্যাডমিন করবেন—অনুমোদন হলেই ৳${Number(topup.amount || 0)} আপনার ব্যালেন্সে যোগ হবে।`,
    topicKey: 'recharge_queued_for_admin',
    canAnswer: true,
    needsAgent: false,
  };
}

app.get('/api/support/media/:filename', async (req, res) => {
  const caller = await resolveSupportMediaCaller(req);
  if (!caller) {
    return res.status(401).json({ error: 'মিডিয়া ফাইল দেখতে অনুগ্রহ করে লগইন করুন।' });
  }
  const filename = String(req.params.filename || '').trim();
  if (!/^[a-f0-9]{24}\.(jpg|jpeg|png|webp|gif|mp4|webm|mov)$/.test(filename)) {
    return res.status(400).json({ error: 'অবৈধ মিডিয়া ফাইল নাম।' });
  }
  const fullPath = path.resolve(SUPPORT_MEDIA_DIR, filename);
  if (!fullPath.startsWith(SUPPORT_MEDIA_DIR + path.sep) || !fs.existsSync(fullPath)) {
    return res.status(404).json({ error: 'মিডিয়া ফাইল পাওয়া যায়নি।' });
  }

  const mediaUrl = `/api/support/media/${filename}`;
  let authorized = caller.role === 'admin';

  if (!authorized) {
    const hashMeta = db
      .prepare(`SELECT owner_user_id, ticket_id FROM support_media_hashes WHERE media_url = ?`)
      .get(mediaUrl) as { owner_user_id?: number | null; ticket_id?: number | null } | undefined;

    if (caller.role === 'agent' && caller.id !== null) {
      if (hashMeta?.ticket_id) {
        const directTkt = db
          .prepare(`SELECT id FROM support_tickets WHERE id = ? AND assigned_agent_id = ? LIMIT 1`)
          .get(hashMeta.ticket_id, caller.id);
        if (directTkt) authorized = true;
      }
      if (!authorized) {
        const linkedAgentTkt = db
          .prepare(
            `SELECT t.id FROM support_messages m
             JOIN support_tickets t ON m.ticket_id = t.id
             WHERE m.media_url = ? AND t.assigned_agent_id = ?
             LIMIT 1`
          )
          .get(mediaUrl, caller.id);
        if (linkedAgentTkt) authorized = true;
      }
    } else if (caller.role === 'member' && caller.id !== null) {
      if (hashMeta?.owner_user_id && Number(hashMeta.owner_user_id) === Number(caller.id)) {
        authorized = true;
      }
      if (!authorized) {
        const linkedMemberTkt = db
          .prepare(
            `SELECT t.id FROM support_messages m
             JOIN support_tickets t ON m.ticket_id = t.id
             WHERE m.media_url = ? AND t.user_id = ?
             LIMIT 1`
          )
          .get(mediaUrl, caller.id);
        if (linkedMemberTkt) authorized = true;
      }
    }
  }

  if (!authorized) {
    return res.status(403).json({ error: 'এই মিডিয়া ফাইলটি দেখার অনুমতি আপনার নেই।' });
  }

  const ext = filename.split('.').pop()?.toLowerCase() || '';
  const contentType = SUPPORT_MEDIA_CONTENT_TYPES[ext] || 'application/octet-stream';
  res.setHeader('Content-Type', contentType);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  return res.sendFile(fullPath);
});

app.get('/api/support/ticket', requireAuth, (req: AuthenticatedRequest, res) => {
  evaluateSupportWaitNotices();
  const userId = req.authUser!.id;
  let ticket = db
    .prepare(
      `SELECT t.*, u.name as assigned_agent_name
       FROM support_tickets t
       LEFT JOIN users u ON t.assigned_agent_id = u.id
       WHERE t.user_id = ? ORDER BY t.id DESC LIMIT 1`
    )
    .get(userId) as any;

  if (!ticket) {
    const now = new Date().toISOString();
    const ticketNum = generateUniqueCode('SUP');
    const info = db
      .prepare(
        `INSERT INTO support_tickets (ticket_number, user_id, problem_summary, status, ai_paused, created_at, updated_at)
         VALUES (?, ?, 'সাধারণ সহায়তা', 'ai_active', 0, ?, ?)`
      )
      .run(ticketNum, userId, now, now);

    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, created_at)
       VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, ?)`
    ).run(
      info.lastInsertRowid,
      'আসসালামু আলাইকুম! আমি FRUVELLA-এর AI সহায়ক। পণ্য সংগ্রহ, ওয়ালেট, বিকাশ/নগদ পেমেন্ট, বোনাস বা পাসওয়ার্ড রিসেট সংক্রান্ত যেকোনো প্রশ্ন করতে পারেন।',
      now
    );

    ticket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(info.lastInsertRowid);
  }

  if (Number(ticket.unread_for_member || 0) > 0) {
    db.prepare(`UPDATE support_tickets SET unread_for_member = 0 WHERE id = ?`).run(ticket.id);
    ticket.unread_for_member = 0;
  }

  const queueMeta = getSupportQueueMeta(ticket.id);
  const messages = db
    .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
    .all(ticket.id);
  const typingMeta = getExpressTicketTypingState(ticket.id);

  res.json({
    ticket: {
      ...ticket,
      queue_position: queueMeta.queuePosition,
      total_waiting: queueMeta.totalWaiting,
      admin_typing: typingMeta.admin_typing,
      admin_typing_at: typingMeta.admin_typing_at,
    },
    messages,
    showAgentRequestButton:
      ticket.status === 'ai_active' &&
      ticket.ai_paused === 0,
  });
});

app.post('/api/support/read', requireAuth, (req: AuthenticatedRequest, res) => {
  db.prepare(`UPDATE support_tickets SET unread_for_member = 0 WHERE user_id = ?`).run(req.authUser!.id);
  res.json({ ok: true });
});

app.post('/api/support/message', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { content } = req.body || {};
  const media = normalizeSupportMediaInput(req.body);
  const rawText = String(content || '').trim();
  if (!rawText && !media.mediaUrl) {
    return res.status(400).json({ error: 'অনুগ্রহ করে বার্তা লিখুন অথবা ছবি/ভিডিও যুক্ত করুন।' });
  }
  const memRate = checkExpressSupportRateLimit(`mem_${req.authUser!.id}`);
  if (!memRate.allowed) {
    return res.status(429).json({ error: memRate.error });
  }
  const displayOrDefaultText = rawText
    ? sanitizeSecretContent(rawText)
    : media.mediaType === 'video'
    ? '[ভিডিও সংযুক্ত]'
    : '[ছবি সংযুক্ত]';

  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.authUser!.id) as any;
  let ticket = db
    .prepare(`SELECT * FROM support_tickets WHERE user_id = ? ORDER BY id DESC LIMIT 1`)
    .get(user.id) as any;

  const now = new Date().toISOString();
  if (!ticket) {
    const info = db
      .prepare(
        `INSERT INTO support_tickets (ticket_number, user_id, problem_summary, status, ai_paused, unread_for_agent, created_at, updated_at)
         VALUES (?, ?, ?, 'ai_active', 0, 1, ?, ?)`
      )
      .run(generateUniqueCode('SUP'), user.id, displayOrDefaultText.slice(0, 80), now, now);
    ticket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(info.lastInsertRowid);
  } else {
    if (ticket.status === 'resolved') {
      db.prepare(
        `UPDATE support_tickets SET status = 'ai_active', ai_paused = 0, unanswered_repeat_count = 0, agent_replied = 0, unread_for_member = 0, unread_for_agent = unread_for_agent + 1, problem_summary = ?, updated_at = ? WHERE id = ?`
      ).run(displayOrDefaultText.slice(0, 80), now, ticket.id);
      ticket.status = 'ai_active';
      ticket.ai_paused = 0;
      ticket.unanswered_repeat_count = 0;
    } else {
      db.prepare(
        `UPDATE support_tickets SET unread_for_member = 0, unread_for_agent = unread_for_agent + 1, problem_summary = CASE WHEN problem_summary IS NULL OR problem_summary = 'সাধারণ সহায়তা' THEN ? ELSE problem_summary END, updated_at = ? WHERE id = ?`
      ).run(displayOrDefaultText.slice(0, 80), now, ticket.id);
    }
  }

  db.prepare(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, content, media_url, media_type, media_name, created_at)
     VALUES (?, 'member', ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    ticket.id,
    user.id,
    user.name,
    rawText ? displayOrDefaultText : '',
    media.mediaUrl,
    media.mediaType,
    media.mediaName,
    now
  );

  const handoffResult = tryHandleServerHandoffTransition({
    ticket,
    rawText,
    hasMedia: Boolean(media.mediaUrl),
    nowIso: now,
  });
  if (handoffResult.handled) {
    return res.json({
      ticket: handoffResult.updatedTicket,
      messages: handoffResult.messages,
      suggestedAction: handoffResult.transition.actionType,
      showAgentRequestButton: false,
    });
  }

  // If Agent joined or AI paused for this ticket, preserve message cleanly with complete AI silence and notify Admin
  if (ticket.ai_paused === 1 || ticket.status === 'agent_active') {
    if (isSupportTicketTransferred(ticket)) {
      db.prepare(`UPDATE support_tickets SET unread_for_agent = unread_for_agent + 1, updated_at = ? WHERE id = ?`).run(now, ticket.id);
    } else {
      db.prepare(`UPDATE support_tickets SET updated_at = ? WHERE id = ?`).run(now, ticket.id);
    }
    const messages = db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id);
    const updatedTicket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id);
    return res.json({ ticket: updatedTicket, messages, aiSilent: true, showAgentRequestButton: false });
  }

  const aiEnabled = getSetting('ai_enabled', 'true') === 'true';
  if (!aiEnabled) {
    const messages = db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id);
    return res.json({ ticket, messages, showAgentRequestButton: true });
  }

  try {
    const rechargeStep = await handleMemberSupportRechargeStep({
      user,
      ticket,
      rawText,
      media,
    });

    const history = db
      .prepare(`SELECT sender_type, sender_name, content FROM support_messages WHERE ticket_id = ? ORDER BY id ASC`)
      .all(ticket.id) as Array<any>;
    const products = db
      .prepare(`SELECT name_bn, price FROM products WHERE is_active = 1 ORDER BY sort_order ASC`)
      .all() as Array<any>;
    const orders = db
      .prepare(`SELECT status FROM orders WHERE user_id = ?`)
      .all(user.id) as Array<any>;
    const ownTopupStats = db
      .prepare(`SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total FROM topup_requests WHERE user_id = ? AND status = 'approved'`)
      .get(user.id) as { cnt?: number; total?: number } | undefined;

    const lastAiRow = [...history].reverse().find((m) => m.sender_type === 'ai');
    const isFollowUpImg =
      !media.mediaUrl &&
      Boolean(rawText) &&
      !['হ্যাঁ', 'না'].includes(rawText) &&
      Boolean(lastAiRow?.content?.includes(IMAGE_ACK_2_BN) || lastAiRow?.content?.includes(IMAGE_ACK_1_BN));
    const pendingImgRow = isFollowUpImg
      ? (db
          .prepare(
            `SELECT media_url FROM support_messages WHERE ticket_id = ? AND sender_type = 'member' AND media_type = 'image' AND media_url IS NOT NULL ORDER BY id DESC LIMIT 1`
          )
          .get(ticket.id) as { media_url?: string } | undefined)
      : undefined;

    const supportImage =
      parseImageDataUrl(req.body?.mediaDataUrl) ||
      (media.mediaType === 'image' && media.mediaUrl
        ? resolveSupportMediaFileAndHash(media.mediaUrl).readBase64AndMime()
        : pendingImgRow?.media_url
        ? resolveSupportMediaFileAndHash(pendingImgRow.media_url).readBase64AndMime()
        : null);

    const aiUserPrompt = rawText
      ? media.mediaUrl && !supportImage
        ? `${rawText} (সদস্য একটি ${media.mediaType === 'video' ? 'ভিডিও' : 'ছবি'} পাঠিয়েছেন)`
        : rawText
      : supportImage
      ? ''
      : `সদস্য একটি ${media.mediaType === 'video' ? 'ভিডিও' : 'ছবি'} পাঠিয়েছেন। প্রয়োজনে সংক্ষিপ্ত সহায়তা দিন অথবা লাইভ এজেন্টের সাথে কথা বলার পরামর্শ দিন।`;

    if (!rechargeStep.handled) {
      await syncSettingsFromFirestoreIfNeeded();
    }
    const memProdStats = buildServerProductCatalogStats();
    const memLiveSettings = buildLiveAiSettingsPayload();
    const aiRes = rechargeStep.handled
      ? {
          replyBn: rechargeStep.replyBn || '',
          canAnswer: rechargeStep.canAnswer ?? true,
          needsAgent: rechargeStep.needsAgent ?? false,
          topicKey: rechargeStep.topicKey || 'recharge_flow',
          suggestedAction: null as 'forgot_password' | 'escalate_agent' | 'confirm_agent_handoff' | 'app_telegram_cta' | null,
          navTarget: null as string | null,
        }
      : await generateSupportReply({
          verifiedMemberId: user.id,
          verifiedMemberPhone: user.phone,
          memberName: user.name,
          memberCode: user.member_code,
          walletBalance: user.wallet_balance,
          pendingAmount: user.pending_amount,
          receivedAmount: user.received_amount,
          activeOrdersCount: orders.filter(
            (o) => o.status === 'waiting_24h' || o.status === 'claim_window_open'
          ).length,
          claimableOrdersCount: orders.filter((o) => o.status === 'claim_window_open').length,
          ownRechargesCount: Number(ownTopupStats?.cnt || 0),
          ownRechargesTotal: Math.round(Number(ownTopupStats?.total || 0) * 100) / 100,
          productsSummary: memProdStats.summary,
          activeProductsCount: memProdStats.count,
          minProductPrice: memProdStats.minPrice,
          maxProductPrice: memProdStats.maxPrice,
          ...memLiveSettings,
          unansweredRepeatCount: ticket.unanswered_repeat_count,
          conversationHistory: history.slice(0, -1),
          userMessage: aiUserPrompt,
          image: supportImage,
          checkRealAccountExistsByPhone: async (phone) => {
            const clean = normalizeBdPhone(phone);
            if (!clean) return false;
            const row = db.prepare(`SELECT id FROM users WHERE phone = ? AND role = 'member' LIMIT 1`).get(clean);
            if (row) return true;
            try {
              const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
              if (!fs.existsSync(cfgPath)) return false;
              const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
              if (!cfg?.projectId || !cfg?.firestoreDatabaseId) return false;
              const fsUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
                String(cfg.projectId)
              )}/databases/${encodeURIComponent(
                String(cfg.firestoreDatabaseId)
              )}/documents/phone_index/${encodeURIComponent(clean)}`;
              const fsResp = await fetch(fsUrl, {
                method: 'GET',
                signal: AbortSignal.timeout(3000),
              });
              if (fsResp.status !== 200) return false;
              const fsDoc: any = await fsResp.json().catch(() => null);
              return String(fsDoc?.fields?.status?.stringValue || 'active') !== 'deleted';
            } catch {
              return false;
            }
          },
          onIssueOtp: (opts) => {
            const issued = issueSingleUseOtp({
              userId: opts.userId,
              phone: opts.phone,
              purpose: opts.purpose,
              expiryMinutes: opts.expiryMinutes,
              issuedByAdminId: 0,
              approvalStatus: 'ai_issued',
            });
            if ('blockedError' in issued && issued.blockedError) {
              return { blockedError: String(issued.blockedError) };
            }
            if (!('otpCode' in issued)) {
              return null;
            }
            logAdminAudit(0, 'FRUVELLA AI সহায়ক', 'AI_OTP_ISSUED', 'otp', String(issued.otpId), {
              userId: opts.userId,
              purpose: opts.purpose,
              expiryMinutes: issued.expiryMinutes,
              ticketNumber: ticket.ticket_number,
            });
            return {
              otpCode: issued.otpCode,
              expiresAt: issued.expiresAt,
              expiryMinutes: issued.expiryMinutes,
            };
          },
        });

    const isRepeatTopic =
      !aiRes.canAnswer ||
      (ticket.last_topic_key &&
        ticket.last_topic_key === aiRes.topicKey &&
        aiRes.topicKey !== 'general');

    const newRepeatCount = !aiRes.canAnswer
      ? ticket.unanswered_repeat_count + 1
      : isRepeatTopic
      ? ticket.unanswered_repeat_count + 1
      : Math.max(0, ticket.unanswered_repeat_count);

    const replyNow = new Date().toISOString();
    const isUnansweredFlag =
      !aiRes.canAnswer ||
      aiRes.topicKey === 'ai_timeout_fallback' ||
      aiRes.topicKey === 'vision_error' ||
      aiRes.topicKey === 'vision_failed' ||
      aiRes.topicKey === 'vision_needs_agent'
        ? 1
        : 0;
    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, is_unanswered_by_ai, action_type, nav_target, created_at)
       VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, ?, ?, ?, ?)`
    ).run(ticket.id, aiRes.replyBn, isUnansweredFlag, aiRes.suggestedAction || null, aiRes.navTarget || null, replyNow);

    db.prepare(
      `UPDATE support_tickets SET unanswered_repeat_count = ?, last_topic_key = ?, agent_handoff_stage = ?, agent_handoff_details = CASE WHEN ? = 'awaiting_confirm_connect' THEN '' ELSE agent_handoff_details END, updated_at = ? WHERE id = ?`
    ).run(
      newRepeatCount,
      aiRes.topicKey,
      aiRes.suggestedAction === 'confirm_agent_handoff' ? 'awaiting_confirm_connect' : 'idle',
      aiRes.suggestedAction === 'confirm_agent_handoff' ? 'awaiting_confirm_connect' : 'idle',
      replyNow,
      ticket.id
    );

    const updatedTicket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id) as any;
    const messages = db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id);

    return res.json({
      ticket: updatedTicket,
      messages,
      suggestedAction: aiRes.suggestedAction || null,
      showAgentRequestButton:
        updatedTicket.status === 'ai_active' &&
        updatedTicket.ai_paused === 0,
    });
  } catch (err: any) {
    console.error('[support/message] AI error after saving member message:', err?.message || err);
    const fallbackNow = new Date().toISOString();
    const fallbackReply =
      'দুঃখিত, AI সহায়ক সাময়িকভাবে সাড়া দিচ্ছে না। আপনার বার্তাটি সংরক্ষিত হয়েছে — অনুগ্রহ করে একটু পরে আবার চেষ্টা করুন অথবা এজেন্টের সাথে কথা বলুন।';
    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, is_unanswered_by_ai, created_at)
       VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, 1, ?)`
    ).run(ticket.id, fallbackReply, fallbackNow);
    db.prepare(
      `UPDATE support_tickets SET unanswered_repeat_count = unanswered_repeat_count + 1, updated_at = ? WHERE id = ?`
    ).run(fallbackNow, ticket.id);
    const updatedTicket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id) as any;
    const messages = db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id);
    return res.json({
      ticket: updatedTicket,
      messages,
      suggestedAction: null,
      showAgentRequestButton: updatedTicket.status === 'ai_active' && updatedTicket.ai_paused === 0,
    });
  }
});

app.post('/api/support/message/stream', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { content } = req.body || {};
  const media = normalizeSupportMediaInput(req.body);
  const rawText = String(content || '').trim();
  if (!rawText && !media.mediaUrl) {
    return res.status(400).json({ error: 'অনুগ্রহ করে বার্তা লিখুন অথবা ছবি/ভিডিও যুক্ত করুন।' });
  }
  const memStreamRate = checkExpressSupportRateLimit(`mem_${req.authUser!.id}`);
  if (!memStreamRate.allowed) {
    return res.status(429).json({ error: memStreamRate.error });
  }
  const displayOrDefaultText = rawText
    ? sanitizeSecretContent(rawText)
    : media.mediaType === 'video'
    ? '[ভিডিও সংযুক্ত]'
    : '[ছবি সংযুক্ত]';

  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.authUser!.id) as any;
  let ticket = db
    .prepare(`SELECT * FROM support_tickets WHERE user_id = ? ORDER BY id DESC LIMIT 1`)
    .get(user.id) as any;

  const now = new Date().toISOString();
  if (!ticket) {
    const info = db
      .prepare(
        `INSERT INTO support_tickets (ticket_number, user_id, problem_summary, status, ai_paused, unread_for_agent, created_at, updated_at)
         VALUES (?, ?, ?, 'ai_active', 0, 1, ?, ?)`
      )
      .run(generateUniqueCode('SUP'), user.id, displayOrDefaultText.slice(0, 80), now, now);
    ticket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(info.lastInsertRowid);
  } else {
    if (ticket.status === 'resolved') {
      db.prepare(
        `UPDATE support_tickets SET status = 'ai_active', ai_paused = 0, unanswered_repeat_count = 0, agent_replied = 0, unread_for_member = 0, unread_for_agent = unread_for_agent + 1, problem_summary = ?, updated_at = ? WHERE id = ?`
      ).run(displayOrDefaultText.slice(0, 80), now, ticket.id);
      ticket.status = 'ai_active';
      ticket.ai_paused = 0;
      ticket.unanswered_repeat_count = 0;
    } else {
      db.prepare(
        `UPDATE support_tickets SET unread_for_member = 0, unread_for_agent = unread_for_agent + 1, problem_summary = CASE WHEN problem_summary IS NULL OR problem_summary = 'সাধারণ সহায়তা' THEN ? ELSE problem_summary END, updated_at = ? WHERE id = ?`
      ).run(displayOrDefaultText.slice(0, 80), now, ticket.id);
    }
  }

  db.prepare(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, content, media_url, media_type, media_name, created_at)
     VALUES (?, 'member', ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    ticket.id,
    user.id,
    user.name,
    rawText ? displayOrDefaultText : '',
    media.mediaUrl,
    media.mediaType,
    media.mediaName,
    now
  );

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: any) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const handoffResult = tryHandleServerHandoffTransition({
    ticket,
    rawText,
    hasMedia: Boolean(media.mediaUrl),
    nowIso: now,
  });
  if (handoffResult.handled) {
    sendEvent('delta', { text: handoffResult.aiReplyText });
    sendEvent('done', {
      ticket: handoffResult.updatedTicket,
      messages: handoffResult.messages,
      suggestedAction: handoffResult.transition.actionType,
      showAgentRequestButton: false,
    });
    return res.end();
  }

  if (ticket.ai_paused === 1 || ticket.status === 'agent_active' || getSetting('ai_enabled', 'true') !== 'true') {
    const isAgentSilent = ticket.ai_paused === 1 || ticket.status === 'agent_active';
    if (isAgentSilent && isSupportTicketTransferred(ticket)) {
      db.prepare(`UPDATE support_tickets SET unread_for_agent = unread_for_agent + 1, updated_at = ? WHERE id = ?`).run(now, ticket.id);
    } else {
      db.prepare(`UPDATE support_tickets SET updated_at = ? WHERE id = ?`).run(now, ticket.id);
    }
    const messages = db.prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`).all(ticket.id);
    const updatedTicket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id);
    sendEvent('done', {
      ticket: updatedTicket,
      messages,
      aiSilent: isAgentSilent,
      showAgentRequestButton: !isAgentSilent,
    });
    return res.end();
  }

  try {
    const rechargeStep = await handleMemberSupportRechargeStep({
      user,
      ticket,
      rawText,
      media,
    });

    const history = db
      .prepare(`SELECT sender_type, sender_name, content FROM support_messages WHERE ticket_id = ? ORDER BY id ASC`)
      .all(ticket.id) as Array<any>;
    const products = db
      .prepare(`SELECT name_bn, price FROM products WHERE is_active = 1 ORDER BY sort_order ASC`)
      .all() as Array<any>;
    const orders = db.prepare(`SELECT status FROM orders WHERE user_id = ?`).all(user.id) as Array<any>;
    const ownTopupStats = db
      .prepare(`SELECT COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS total FROM topup_requests WHERE user_id = ? AND status = 'approved'`)
      .get(user.id) as { cnt?: number; total?: number } | undefined;

    const lastAiRow = [...history].reverse().find((m) => m.sender_type === 'ai');
    const isFollowUpImg =
      !media.mediaUrl &&
      Boolean(rawText) &&
      !['হ্যাঁ', 'না'].includes(rawText) &&
      Boolean(lastAiRow?.content?.includes(IMAGE_ACK_2_BN) || lastAiRow?.content?.includes(IMAGE_ACK_1_BN));
    const pendingImgRow = isFollowUpImg
      ? (db
          .prepare(
            `SELECT media_url FROM support_messages WHERE ticket_id = ? AND sender_type = 'member' AND media_type = 'image' AND media_url IS NOT NULL ORDER BY id DESC LIMIT 1`
          )
          .get(ticket.id) as { media_url?: string } | undefined)
      : undefined;

    const supportImage =
      parseImageDataUrl(req.body?.mediaDataUrl) ||
      (media.mediaType === 'image' && media.mediaUrl
        ? resolveSupportMediaFileAndHash(media.mediaUrl).readBase64AndMime()
        : pendingImgRow?.media_url
        ? resolveSupportMediaFileAndHash(pendingImgRow.media_url).readBase64AndMime()
        : null);

    const aiUserPrompt = rawText
      ? media.mediaUrl && !supportImage
        ? `${rawText} (সদস্য একটি ${media.mediaType === 'video' ? 'ভিডিও' : 'ছবি'} পাঠিয়েছেন)`
        : rawText
      : supportImage
      ? ''
      : `সদস্য একটি ${media.mediaType === 'video' ? 'ভিডিও' : 'ছবি'} পাঠিয়েছেন। প্রয়োজনে সংক্ষিপ্ত সহায়তা দিন অথবা লাইভ এজেন্টের সাথে কথা বলার পরামর্শ দিন।`;

    let aiRes: {
      replyBn: string;
      canAnswer: boolean;
      needsAgent: boolean;
      topicKey: string;
      suggestedAction?: 'forgot_password' | 'escalate_agent' | 'confirm_agent_handoff' | 'app_telegram_cta' | null;
      navTarget?: string | null;
    };
    if (rechargeStep.handled) {
      const replyText = rechargeStep.replyBn || '';
      sendEvent('delta', { text: replyText });
      aiRes = {
        replyBn: replyText,
        canAnswer: rechargeStep.canAnswer ?? true,
        needsAgent: rechargeStep.needsAgent ?? false,
        topicKey: rechargeStep.topicKey || 'recharge_flow',
        suggestedAction: null,
        navTarget: null,
      };
    } else {
      await syncSettingsFromFirestoreIfNeeded();
      const memStreamProdStats = buildServerProductCatalogStats();
      const memStreamLiveSettings = buildLiveAiSettingsPayload();
      aiRes = await generateSupportReplyStream(
        {
          verifiedMemberId: user.id,
          verifiedMemberPhone: user.phone,
          memberName: user.name,
          memberCode: user.member_code,
          walletBalance: user.wallet_balance,
          pendingAmount: user.pending_amount,
          receivedAmount: user.received_amount,
          activeOrdersCount: orders.filter(
            (o) => o.status === 'waiting_24h' || o.status === 'claim_window_open'
          ).length,
          claimableOrdersCount: orders.filter((o) => o.status === 'claim_window_open').length,
          ownRechargesCount: Number(ownTopupStats?.cnt || 0),
          ownRechargesTotal: Math.round(Number(ownTopupStats?.total || 0) * 100) / 100,
          productsSummary: memStreamProdStats.summary,
          activeProductsCount: memStreamProdStats.count,
          minProductPrice: memStreamProdStats.minPrice,
          maxProductPrice: memStreamProdStats.maxPrice,
          ...memStreamLiveSettings,
          unansweredRepeatCount: ticket.unanswered_repeat_count,
          conversationHistory: history.slice(0, -1),
          userMessage: aiUserPrompt,
          image: supportImage,
          checkRealAccountExistsByPhone: async (phone) => {
            const clean = normalizeBdPhone(phone);
            if (!clean) return false;
            const row = db.prepare(`SELECT id FROM users WHERE phone = ? AND role = 'member' LIMIT 1`).get(clean);
            if (row) return true;
            try {
              const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
              if (!fs.existsSync(cfgPath)) return false;
              const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
              if (!cfg?.projectId || !cfg?.firestoreDatabaseId) return false;
              const fsUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
                String(cfg.projectId)
              )}/databases/${encodeURIComponent(
                String(cfg.firestoreDatabaseId)
              )}/documents/phone_index/${encodeURIComponent(clean)}`;
              const fsResp = await fetch(fsUrl, {
                method: 'GET',
                signal: AbortSignal.timeout(3000),
              });
              if (fsResp.status !== 200) return false;
              const fsDoc: any = await fsResp.json().catch(() => null);
              return String(fsDoc?.fields?.status?.stringValue || 'active') !== 'deleted';
            } catch {
              return false;
            }
          },
          onIssueOtp: (opts) => {
            const issued = issueSingleUseOtp({
              userId: opts.userId,
              phone: opts.phone,
              purpose: opts.purpose,
              expiryMinutes: opts.expiryMinutes,
              issuedByAdminId: 0,
              approvalStatus: 'ai_issued',
            });
            if ('blockedError' in issued && issued.blockedError) {
              return { blockedError: String(issued.blockedError) };
            }
            if (!('otpCode' in issued)) {
              return null;
            }
            logAdminAudit(0, 'FRUVELLA AI সহায়ক', 'AI_OTP_ISSUED', 'otp', String(issued.otpId), {
              userId: opts.userId,
              purpose: opts.purpose,
              expiryMinutes: issued.expiryMinutes,
              ticketNumber: ticket.ticket_number,
            });
            return {
              otpCode: issued.otpCode,
              expiresAt: issued.expiresAt,
              expiryMinutes: issued.expiryMinutes,
            };
          },
        },
        (accumulated) => sendEvent('delta', { text: accumulated })
      );
    }

    const isRepeatTopic =
      !aiRes.canAnswer ||
      (ticket.last_topic_key &&
        ticket.last_topic_key === aiRes.topicKey &&
        aiRes.topicKey !== 'general');

    const newRepeatCount = !aiRes.canAnswer || isRepeatTopic
      ? ticket.unanswered_repeat_count + 1
      : Math.max(0, ticket.unanswered_repeat_count);

    const replyNow = new Date().toISOString();
    const isUnansweredFlag =
      !aiRes.canAnswer ||
      aiRes.topicKey === 'ai_timeout_fallback' ||
      aiRes.topicKey === 'vision_error' ||
      aiRes.topicKey === 'vision_failed' ||
      aiRes.topicKey === 'vision_needs_agent'
        ? 1
        : 0;
    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, is_unanswered_by_ai, action_type, nav_target, created_at)
       VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, ?, ?, ?, ?)`
    ).run(ticket.id, aiRes.replyBn, isUnansweredFlag, aiRes.suggestedAction || null, aiRes.navTarget || null, replyNow);

    db.prepare(
      `UPDATE support_tickets SET unanswered_repeat_count = ?, last_topic_key = ?, agent_handoff_stage = ?, agent_handoff_details = CASE WHEN ? = 'awaiting_confirm_connect' THEN '' ELSE agent_handoff_details END, updated_at = ? WHERE id = ?`
    ).run(
      newRepeatCount,
      aiRes.topicKey,
      aiRes.suggestedAction === 'confirm_agent_handoff' ? 'awaiting_confirm_connect' : 'idle',
      aiRes.suggestedAction === 'confirm_agent_handoff' ? 'awaiting_confirm_connect' : 'idle',
      replyNow,
      ticket.id
    );

    const updatedTicket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id) as any;
    const messages = db.prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`).all(ticket.id);
    sendEvent('done', {
      ticket: updatedTicket,
      messages,
      suggestedAction: aiRes.suggestedAction || null,
      showAgentRequestButton: updatedTicket.status === 'ai_active' && updatedTicket.ai_paused === 0,
    });
    return res.end();
  } catch (err: any) {
    console.error('[support/message/stream] AI error after saving member message:', err?.message || err);
    const fallbackNow = new Date().toISOString();
    const fallbackReply =
      'দুঃখিত, AI সহায়ক সাময়িকভাবে সাড়া দিচ্ছে না। আপনার বার্তাটি সংরক্ষিত হয়েছে — অনুগ্রহ করে একটু পরে আবার চেষ্টা করুন অথবা এজেন্টের সাথে কথা বলুন।';
    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, is_unanswered_by_ai, created_at)
       VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, 1, ?)`
    ).run(ticket.id, fallbackReply, fallbackNow);
    db.prepare(
      `UPDATE support_tickets SET unanswered_repeat_count = unanswered_repeat_count + 1, updated_at = ? WHERE id = ?`
    ).run(fallbackNow, ticket.id);
    const updatedTicket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id) as any;
    const messages = db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id);
    sendEvent('delta', { text: fallbackReply });
    sendEvent('done', {
      ticket: updatedTicket,
      messages,
      suggestedAction: null,
      showAgentRequestButton: updatedTicket.status === 'ai_active' && updatedTicket.ai_paused === 0,
    });
    return res.end();
  }
});

app.post('/api/support/request-agent', requireAuth, (req: AuthenticatedRequest, res) => {
  if (getSetting('live_support_enabled', 'true') !== 'true') {
    return res.status(403).json({ error: 'বর্তমানে লাইভ এজেন্ট সহায়তা সাময়িকভাবে বন্ধ রয়েছে।' });
  }
  const userId = req.authUser!.id;
  let ticket = db
    .prepare(`SELECT * FROM support_tickets WHERE user_id = ? ORDER BY id DESC LIMIT 1`)
    .get(userId) as any;

  const now = new Date().toISOString();
  if (!ticket) {
    const info = db
      .prepare(
        `INSERT INTO support_tickets (ticket_number, user_id, problem_summary, status, ai_paused, unread_for_agent, agent_requested_at, wait_notice_sent, created_at, updated_at)
         VALUES (?, ?, 'লাইভ এজেন্ট সহায়তা', 'agent_requested', 0, 1, ?, 0, ?, ?)`
      )
      .run(generateUniqueCode('SUP'), userId, now, now, now);
    ticket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(info.lastInsertRowid);
  }
  const customSummary = req.body?.problemSummary ? String(req.body.problemSummary).trim().slice(0, 140) : null;
  const seedDetails = String(ticket.agent_handoff_details || customSummary || '').trim();
  const structuredSummary = seedDetails ? buildStructuredTransferSummaryBn(seedDetails) : '';
  db.prepare(
    `UPDATE support_tickets
     SET status = 'agent_requested',
         ai_paused = 1,
         agent_replied = 0,
         agent_handoff_stage = 'transferred',
         ai_transfer_summary = COALESCE(NULLIF(?, ''), ai_transfer_summary),
         unread_for_agent = unread_for_agent + 1,
         problem_summary = COALESCE(?, problem_summary),
         agent_requested_at = CASE WHEN status = 'agent_requested' THEN COALESCE(agent_requested_at, ?) ELSE ? END,
         wait_notice_sent = CASE WHEN status = 'agent_requested' THEN wait_notice_sent ELSE 0 END,
         updated_at = ?
     WHERE id = ?`
  ).run(structuredSummary, customSummary, now, now, now, ticket.id);

  db.prepare(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, created_at)
     VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, ?)`
  ).run(
    ticket.id,
    withSupportFooter(AGENT_HANDOFF_DONE_BN),
    now
  );

  const updatedTicket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id) as any;
  const queueMeta = getSupportQueueMeta(ticket.id);
  const messages = db
    .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
    .all(ticket.id);
  res.json({
    ok: true,
    ticket: { ...updatedTicket, queue_position: queueMeta.queuePosition, total_waiting: queueMeta.totalWaiting },
    messages,
  });
});

app.post('/api/support/confirm-resolution', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.authUser!.id;
  const ticket = db
    .prepare(`SELECT * FROM support_tickets WHERE user_id = ? ORDER BY id DESC LIMIT 1`)
    .get(userId) as any;

  if (!ticket) {
    return res.status(404).json({ error: 'টিকিট পাওয়া যায়নি।' });
  }

  const now = new Date().toISOString();
  db.prepare(
    `UPDATE support_tickets
     SET status = 'resolved', ai_paused = 0, agent_handoff_stage = 'idle', agent_handoff_details = '', unanswered_repeat_count = 0, resolution_confirmed_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(now, now, ticket.id);

  db.prepare(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, created_at)
     VALUES (?, 'system', 'সিস্টেম', ?, ?)`
  ).run(
    ticket.id,
    'সমস্যা সমাধান নিশ্চিত করা হয়েছে। এখন থেকে FRUVELLA AI সহায়ক পুনরায় স্বাভাবিকভাবে উত্তর দেবে।',
    now
  );

  const memberPromo = buildAppTelegramPromoBn(
    getSetting('app_download_link', ''),
    resolveEffectiveTelegramUrl(getSetting('telegram_enabled', 'false'), getSetting('telegram_group_link', ''))
  );
  if (memberPromo) {
    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, is_unanswered_by_ai, action_type, created_at)
       VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, 0, 'app_telegram_cta', ?)`
    ).run(ticket.id, memberPromo, new Date(Date.now() + 10).toISOString());
  }

  res.json({
    ok: true,
    ticket: db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id),
    messages: db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id),
  });
});

app.post('/api/support/agent-busy', requireAuth, (req: AuthenticatedRequest, res) => {
  const ticket = db
    .prepare(`SELECT * FROM support_tickets WHERE user_id = ? ORDER BY id DESC LIMIT 1`)
    .get(req.authUser!.id) as any;
  if (!ticket || ticket.status !== 'agent_requested' || Number(ticket.agent_replied || 0) === 1 || Number(ticket.wait_notice_sent || 0) === 1) {
    return res.json({ ok: true, skipped: true });
  }
  const reqAtMs = ticket.agent_requested_at ? Date.parse(String(ticket.agent_requested_at)) : NaN;
  if (!Number.isFinite(reqAtMs) || Date.now() - reqAtMs < AGENT_WAIT_MS - 1000) {
    return res.json({ ok: true, skipped: true });
  }
  const hasAgentAfterReq = db
    .prepare(`SELECT 1 AS found FROM support_messages WHERE ticket_id = ? AND sender_type = 'agent' AND created_at >= ? LIMIT 1`)
    .get(ticket.id, String(ticket.agent_requested_at));
  if (hasAgentAfterReq) {
    return res.json({ ok: true, skipped: true });
  }
  const now = new Date().toISOString();
  db.prepare(`UPDATE support_tickets SET wait_notice_sent = 1, updated_at = ? WHERE id = ?`).run(now, ticket.id);
  db.prepare(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, is_unanswered_by_ai, created_at)
     VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, 0, ?)`
  ).run(ticket.id, AGENT_BUSY_AUTO_REPLY_BN, now);
  res.json({
    ok: true,
    ticket: db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id),
    messages: db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id),
  });
});

app.post('/api/support/idle-promo', requireAuth, (req: AuthenticatedRequest, res) => {
  const userId = req.authUser!.id;
  const ticket = db
    .prepare(`SELECT * FROM support_tickets WHERE user_id = ? ORDER BY id DESC LIMIT 1`)
    .get(userId) as any;
  if (!ticket || Number(ticket.ai_paused || 0) === 1 || ticket.status === 'agent_requested') {
    return res.json({ ok: true, skipped: true });
  }
  const rows = db
    .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
    .all(ticket.id) as any[];
  const hasMemberMsg = rows.some((m) => m.sender_type === 'member');
  const lastNonSys = [...rows].reverse().find((m) => m.sender_type !== 'system');
  if (
    !hasMemberMsg ||
    !lastNonSys ||
    lastNonSys.sender_type !== 'ai' ||
    lastNonSys.action_type === 'app_telegram_cta' ||
    String(lastNonSys.content || '').includes(APP_TELEGRAM_PROMO_BN)
  ) {
    return res.json({ ok: true, skipped: true });
  }
  const idlePromo = buildAppTelegramPromoBn(
    getSetting('app_download_link', ''),
    resolveEffectiveTelegramUrl(getSetting('telegram_enabled', 'false'), getSetting('telegram_group_link', ''))
  );
  if (!idlePromo) {
    return res.json({ ok: true, skipped: true });
  }
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, is_unanswered_by_ai, action_type, created_at)
     VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, 0, 'app_telegram_cta', ?)`
  ).run(ticket.id, idlePromo, now);
  db.prepare(`UPDATE support_tickets SET updated_at = ? WHERE id = ?`).run(now, ticket.id);
  res.json({
    ok: true,
    ticket: db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id),
    messages: db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id),
  });
});

// Pre-login Guest Customer Support (AI + Live Agent) right below Login
function getOrCreateGuestSupportSessionId(req: express.Request, res: express.Response): string {
  const fromCookie = parseCookie(req, 'fruvella_guest_support');
  const fromCookieToken = parseCookie(req, 'fruvella_guest_token');
  const fromHeader = String(req.headers['x-guest-support-id'] || '').trim();
  const fromHeaderToken = String(req.headers['x-guest-support-token'] || '').trim();
  const candidate = fromCookie || fromHeader;
  const candidateToken = fromCookie ? fromCookieToken : fromHeaderToken;
  if (
    candidate &&
    /^[a-zA-Z0-9_-]{12,64}$/.test(candidate) &&
    verifyGuestSupportToken(candidate, candidateToken)
  ) {
    if (!fromCookie) {
      setSessionCookie(res, 'fruvella_guest_support', candidate, 60 * 60 * 24 * 7);
      setSessionCookie(res, 'fruvella_guest_token', candidateToken, 60 * 60 * 24 * 7);
    }
    return candidate;
  }
  const fresh = `gst_${crypto.randomBytes(12).toString('hex')}`;
  const freshToken = signGuestSupportToken(fresh);
  setSessionCookie(res, 'fruvella_guest_support', fresh, 60 * 60 * 24 * 7);
  setSessionCookie(res, 'fruvella_guest_token', freshToken, 60 * 60 * 24 * 7);
  return fresh;
}

app.get('/api/support/guest/ticket', (req, res) => {
  evaluateSupportWaitNotices();
  const sid = getOrCreateGuestSupportSessionId(req, res);
  let ticket = db
    .prepare(
      `SELECT t.*, u.name as assigned_agent_name
       FROM support_tickets t
       LEFT JOIN users u ON t.assigned_agent_id = u.id
       WHERE t.guest_session_id = ? AND t.user_id IS NULL ORDER BY t.id DESC LIMIT 1`
    )
    .get(sid) as any;

  if (!ticket) {
    const now = new Date().toISOString();
    const ticketNum = generateUniqueCode('SUP');
    const info = db
      .prepare(
        `INSERT INTO support_tickets (ticket_number, user_id, guest_session_id, problem_summary, status, ai_paused, created_at, updated_at)
         VALUES (?, NULL, ?, 'লগইন-পূর্ব সাধারণ সহায়তা', 'ai_active', 0, ?, ?)`
      )
      .run(ticketNum, sid, now, now);

    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, created_at)
       VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, ?)`
    ).run(
      info.lastInsertRowid,
      'আসসালামু আলাইকুম! আমি FRUVELLA-এর এআই সহায়ক। লগইন, নিবন্ধন, রেফার লিংক, পণ্য বা যেকোনো সাধারণ প্রশ্ন করতে পারেন। গোপন তথ্যের জন্য লাইভ এজেন্টের সাথে যোগাযোগ করুন।',
      now
    );

    ticket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(info.lastInsertRowid);
  }

  const queueMeta = getSupportQueueMeta(ticket.id);
  const messages = db
    .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
    .all(ticket.id);
  const typingMeta = getExpressTicketTypingState(ticket.id);

  res.json({
    guestSessionId: sid,
    guestSupportToken: signGuestSupportToken(sid),
    ticket: {
      ...ticket,
      queue_position: queueMeta.queuePosition,
      total_waiting: queueMeta.totalWaiting,
      admin_typing: typingMeta.admin_typing,
      admin_typing_at: typingMeta.admin_typing_at,
    },
    messages,
    showAgentRequestButton:
      ticket.status === 'ai_active' &&
      ticket.ai_paused === 0 &&
      ticket.unanswered_repeat_count >= 1,
  });
});

function ensureGuestTextTicket(sid: string, summaryText: string, now: string): any {
  let ticket = db
    .prepare(
      `SELECT * FROM support_tickets WHERE guest_session_id = ? AND user_id IS NULL ORDER BY id DESC LIMIT 1`
    )
    .get(sid) as any;

  if (!ticket) {
    const info = db
      .prepare(
        `INSERT INTO support_tickets (ticket_number, user_id, guest_session_id, guest_phone, problem_summary, status, ai_paused, unread_for_agent, created_at, updated_at)
         VALUES (?, NULL, ?, NULL, ?, 'ai_active', 0, 1, ?, ?)`
      )
      .run(generateUniqueCode('SUP'), sid, summaryText.slice(0, 80), now, now);
    ticket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(info.lastInsertRowid);
  } else if (ticket.status === 'resolved') {
    db.prepare(
      `UPDATE support_tickets SET status = 'ai_active', ai_paused = 0, unanswered_repeat_count = 0, agent_replied = 0, unread_for_member = 0, unread_for_agent = unread_for_agent + 1, problem_summary = ?, updated_at = ? WHERE id = ?`
    ).run(summaryText.slice(0, 80), now, ticket.id);
    ticket.status = 'ai_active';
    ticket.ai_paused = 0;
    ticket.unanswered_repeat_count = 0;
  } else {
    db.prepare(
      `UPDATE support_tickets SET unread_for_agent = unread_for_agent + 1, updated_at = ? WHERE id = ?`
    ).run(now, ticket.id);
  }
  return ticket;
}

function validateGuestTextOnlyRequest(req: express.Request, res: express.Response): {
  sid: string;
  rawText: string;
  safeText: string;
  clientId?: string;
} | null {
  const body = req.body || {};
  if (hasGuestMediaPayload(body)) {
    res.status(400).json({
      error: 'ছবি বা ভিডিও পাঠাতে এবং ছবি বিশ্লেষণ করতে অনুগ্রহ করে আগে লগইন করুন। লগইন ছাড়া শুধু লিখে প্রশ্ন করা যাবে।',
    });
    return null;
  }
  const rawText = String(body.content || '').trim();
  if (!rawText) {
    res.status(400).json({ error: 'অনুগ্রহ করে আপনার প্রশ্নটি লিখুন।' });
    return null;
  }
  if (rawText.length > GUEST_MSG_MAX_LEN) {
    res.status(400).json({
      error: `অতিথি বার্তা সর্বোচ্চ ${GUEST_MSG_MAX_LEN} অক্ষরের হতে পারবে। অনুগ্রহ করে সংক্ষেপে লিখুন বা লগইন করুন।`,
    });
    return null;
  }
  const sid = getOrCreateGuestSupportSessionId(req, res);
  const clientIp = getExpressRequestIp(req);
  const clientId = typeof body.clientId === 'string' ? body.clientId.trim() : undefined;
  const rateCheck = checkExpressGuestChatRateLimit(sid, clientIp, clientId);
  if (!rateCheck.allowed) {
    res.status(429).json({ error: rateCheck.error });
    return null;
  }
  return {
    sid,
    rawText,
    safeText: sanitizeSecretContent(rawText),
    clientId,
  };
}

function buildStrictGuestAiContext(params: {
  history: Array<any>;
  rawText: string;
  unansweredRepeatCount: number;
}) {
  const guestProdStats = buildServerProductCatalogStats();
  const guestLiveSettings = buildLiveAiSettingsPayload();
  return {
    isGuest: true,
    verifiedMemberId: null,
    verifiedMemberPhone: null,
    memberName: 'অতিথি (লগইন ছাড়া)',
    memberCode: 'GUEST',
    walletBalance: 0,
    pendingAmount: 0,
    receivedAmount: 0,
    activeOrdersCount: 0,
    claimableOrdersCount: 0,
    ownRechargesCount: 0,
    ownRechargesTotal: 0,
    productsSummary: guestProdStats.summary,
    activeProductsCount: guestProdStats.count,
    minProductPrice: guestProdStats.minPrice,
    maxProductPrice: guestProdStats.maxPrice,
    ...guestLiveSettings,
    unansweredRepeatCount: params.unansweredRepeatCount,
    conversationHistory: params.history,
    userMessage: params.rawText,
    image: null,
    aiReferralShareEnabled: false,
    activeAdminReferralCode: null,
    verifiedGuestPhone: null,
    isPhoneAlreadyRegistered: false,
    lookupMemberByPhone: undefined,
  };
}

app.post('/api/support/guest/message', async (req, res) => {
  const validated = validateGuestTextOnlyRequest(req, res);
  if (!validated) return;
  const { sid, rawText, safeText } = validated;
  const now = new Date().toISOString();
  const ticket = ensureGuestTextTicket(sid, safeText, now);

  db.prepare(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, content, created_at)
     VALUES (?, 'member', NULL, 'অতিথি (লগইন ছাড়া)', ?, ?)`
  ).run(ticket.id, safeText, now);

  const aiEnabled = getSetting('ai_enabled', 'true') === 'true';
  if (!aiEnabled) {
    const messages = db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id);
    return res.json({ guestSessionId: sid, ticket, messages, showAgentRequestButton: false });
  }

  try {
    const history = db
      .prepare(`SELECT sender_type, sender_name, content FROM support_messages WHERE ticket_id = ? ORDER BY id ASC LIMIT 20`)
      .all(ticket.id) as Array<any>;

    await syncSettingsFromFirestoreIfNeeded();
    const aiRes = await generateSupportReply(
      buildStrictGuestAiContext({
        history: history.slice(0, -1),
        rawText,
        unansweredRepeatCount: Number(ticket.unanswered_repeat_count || 0),
      })
    );

    const finalReply = withSupportFooter(aiRes.replyBn || 'সাধারণ তথ্য পেতে প্রশ্ন লিখুন। ব্যক্তিগত তথ্যের জন্য অনুগ্রহ করে লগইন করুন।');
    const aiNow = new Date().toISOString();
    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, content, action_type, nav_target, created_at)
       VALUES (?, 'ai', NULL, 'FRUVELLA AI সহায়ক', ?, ?, ?, ?)`
    ).run(ticket.id, finalReply, aiRes.suggestedAction || null, aiRes.navTarget || null, aiNow);

    const nextRepeat = !aiRes.canAnswer ? Number(ticket.unanswered_repeat_count || 0) + 1 : 0;
    db.prepare(`UPDATE support_tickets SET unanswered_repeat_count = ?, updated_at = ? WHERE id = ?`).run(
      nextRepeat,
      aiNow,
      ticket.id
    );
    const updatedTicket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id) as any;
    const messages = db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id);

    return res.json({
      guestSessionId: sid,
      ticket: updatedTicket,
      messages,
      suggestedAction: aiRes.suggestedAction || null,
      navTarget: aiRes.navTarget || null,
      showAgentRequestButton: false,
    });
  } catch (err: any) {
    return res.status(502).json({
      error: err?.message || 'AI সহায়তা কেন্দ্র সাময়িকভাবে সাড়া দিচ্ছে না। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।',
    });
  }
});

app.post('/api/support/guest/message/stream', async (req, res) => {
  const validated = validateGuestTextOnlyRequest(req, res);
  if (!validated) return;
  const { sid, rawText, safeText } = validated;
  const now = new Date().toISOString();
  const ticket = ensureGuestTextTicket(sid, safeText, now);

  db.prepare(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, content, created_at)
     VALUES (?, 'member', NULL, 'অতিথি (লগইন ছাড়া)', ?, ?)`
  ).run(ticket.id, safeText, now);

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (event: string, data: any) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  try {
    const history = db
      .prepare(`SELECT sender_type, sender_name, content FROM support_messages WHERE ticket_id = ? ORDER BY id ASC LIMIT 20`)
      .all(ticket.id) as Array<any>;

    await syncSettingsFromFirestoreIfNeeded();
    const aiRes = await generateSupportReplyStream(
      buildStrictGuestAiContext({
        history: history.slice(0, -1),
        rawText,
        unansweredRepeatCount: Number(ticket.unanswered_repeat_count || 0),
      }),
      (deltaText: string) => {
        if (deltaText) sendEvent('delta', { text: deltaText });
      }
    );

    const finalReply = withSupportFooter(aiRes.replyBn || 'সাধারণ তথ্য পেতে প্রশ্ন লিখুন। ব্যক্তিগত তথ্যের জন্য অনুগ্রহ করে লগইন করুন।');
    const aiNow = new Date().toISOString();
    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, content, action_type, nav_target, created_at)
       VALUES (?, 'ai', NULL, 'FRUVELLA AI সহায়ক', ?, ?, ?, ?)`
    ).run(ticket.id, finalReply, aiRes.suggestedAction || null, aiRes.navTarget || null, aiNow);

    const nextRepeat = !aiRes.canAnswer ? Number(ticket.unanswered_repeat_count || 0) + 1 : 0;
    db.prepare(`UPDATE support_tickets SET unanswered_repeat_count = ?, updated_at = ? WHERE id = ?`).run(
      nextRepeat,
      aiNow,
      ticket.id
    );
    const updatedTicket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id) as any;
    const messages = db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id);

    sendEvent('done', {
      guestSessionId: sid,
      ticket: updatedTicket,
      messages,
      suggestedAction: aiRes.suggestedAction || null,
      navTarget: aiRes.navTarget || null,
      showAgentRequestButton: false,
    });
    return res.end();
  } catch (err: any) {
    sendEvent('error', {
      error: err?.message || 'AI সহায়তা কেন্দ্র সাময়িকভাবে সাড়া দিচ্ছে না। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।',
    });
    return res.end();
  }
});


app.post('/api/support/guest/request-agent', (req, res) => {
  if (getSetting('live_support_enabled', 'true') !== 'true') {
    return res.status(403).json({ error: 'বর্তমানে লাইভ এজেন্ট সহায়তা সাময়িকভাবে বন্ধ রয়েছে।' });
  }
  const sid = getOrCreateGuestSupportSessionId(req, res);
  const { problemSummary } = req.body || {};

  const ticket = db
    .prepare(
      `SELECT * FROM support_tickets WHERE guest_session_id = ? AND user_id IS NULL ORDER BY id DESC LIMIT 1`
    )
    .get(sid) as any;
  if (!ticket) {
    return res.status(404).json({ error: 'কোনো সাপোর্ট কথোপকথন পাওয়া যায়নি।' });
  }

  const now = new Date().toISOString();
  const customSummary = problemSummary ? String(problemSummary).trim().slice(0, 140) : null;
  const seedDetails = String(ticket.agent_handoff_details || customSummary || '').trim();
  const structuredSummary = seedDetails ? buildStructuredTransferSummaryBn(seedDetails) : '';
  db.prepare(
    `UPDATE support_tickets
     SET status = 'agent_requested',
         ai_paused = 1,
         agent_replied = 0,
         agent_handoff_stage = 'transferred',
         ai_transfer_summary = COALESCE(NULLIF(?, ''), ai_transfer_summary),
         problem_summary = COALESCE(?, problem_summary),
         unread_for_agent = unread_for_agent + 1,
         agent_requested_at = CASE WHEN status = 'agent_requested' THEN COALESCE(agent_requested_at, ?) ELSE ? END,
         wait_notice_sent = CASE WHEN status = 'agent_requested' THEN wait_notice_sent ELSE 0 END,
         updated_at = ?
     WHERE id = ?`
  ).run(structuredSummary, customSummary, now, now, now, ticket.id);

  db.prepare(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, created_at)
     VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, ?)`
  ).run(
    ticket.id,
    withSupportFooter(AGENT_HANDOFF_DONE_BN),
    now
  );

  const updatedTicket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id) as any;
  const queueMeta = getSupportQueueMeta(ticket.id);
  const messages = db
    .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
    .all(ticket.id);

  res.json({
    ok: true,
    guestSessionId: sid,
    ticket: { ...updatedTicket, queue_position: queueMeta.queuePosition, total_waiting: queueMeta.totalWaiting },
    messages,
  });
});

app.post('/api/support/guest/confirm-resolution', (req, res) => {
  const sid = getOrCreateGuestSupportSessionId(req, res);
  const ticket = db
    .prepare(
      `SELECT * FROM support_tickets WHERE guest_session_id = ? AND user_id IS NULL ORDER BY id DESC LIMIT 1`
    )
    .get(sid) as any;
  if (!ticket) {
    return res.status(404).json({ error: 'টিকিট পাওয়া যায়নি।' });
  }
  const now = new Date().toISOString();
  db.prepare(
    `UPDATE support_tickets
     SET status = 'resolved', ai_paused = 0, agent_handoff_stage = 'idle', agent_handoff_details = '', unanswered_repeat_count = 0, resolution_confirmed_at = ?, updated_at = ?
     WHERE id = ?`
  ).run(now, now, ticket.id);

  db.prepare(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, created_at)
     VALUES (?, 'system', 'সিস্টেম', ?, ?)`
  ).run(
    ticket.id,
    'সমস্যা সমাধান নিশ্চিত করা হয়েছে। এখন থেকে FRUVELLA AI সহায়ক পুনরায় স্বাভাবিকভাবে উত্তর দেবে।',
    now
  );

  const guestResPromo = buildAppTelegramPromoBn(
    getSetting('app_download_link', ''),
    resolveEffectiveTelegramUrl(getSetting('telegram_enabled', 'false'), getSetting('telegram_group_link', ''))
  );
  if (guestResPromo) {
    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, is_unanswered_by_ai, action_type, created_at)
       VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, 0, 'app_telegram_cta', ?)`
    ).run(ticket.id, guestResPromo, new Date(Date.now() + 10).toISOString());
  }

  res.json({
    ok: true,
    guestSessionId: sid,
    ticket: db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id),
    messages: db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id),
  });
});

app.post('/api/support/guest/agent-busy', (req, res) => {
  const sid = getOrCreateGuestSupportSessionId(req, res);
  const ticket = db
    .prepare(`SELECT * FROM support_tickets WHERE guest_session_id = ? AND user_id IS NULL ORDER BY id DESC LIMIT 1`)
    .get(sid) as any;
  if (!ticket || ticket.status !== 'agent_requested' || Number(ticket.agent_replied || 0) === 1 || Number(ticket.wait_notice_sent || 0) === 1) {
    return res.json({ ok: true, skipped: true });
  }
  const reqAtMs = ticket.agent_requested_at ? Date.parse(String(ticket.agent_requested_at)) : NaN;
  if (!Number.isFinite(reqAtMs) || Date.now() - reqAtMs < AGENT_WAIT_MS - 1000) {
    return res.json({ ok: true, skipped: true });
  }
  const hasAgentAfterReq = db
    .prepare(`SELECT 1 AS found FROM support_messages WHERE ticket_id = ? AND sender_type = 'agent' AND created_at >= ? LIMIT 1`)
    .get(ticket.id, String(ticket.agent_requested_at));
  if (hasAgentAfterReq) {
    return res.json({ ok: true, skipped: true });
  }
  const now = new Date().toISOString();
  db.prepare(`UPDATE support_tickets SET wait_notice_sent = 1, updated_at = ? WHERE id = ?`).run(now, ticket.id);
  db.prepare(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, is_unanswered_by_ai, created_at)
     VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, 0, ?)`
  ).run(ticket.id, AGENT_BUSY_AUTO_REPLY_BN, now);
  res.json({
    ok: true,
    guestSessionId: sid,
    ticket: db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id),
    messages: db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id),
  });
});

app.post('/api/support/guest/idle-promo', (req, res) => {
  const sid = getOrCreateGuestSupportSessionId(req, res);
  const ticket = db
    .prepare(
      `SELECT * FROM support_tickets WHERE guest_session_id = ? AND user_id IS NULL ORDER BY id DESC LIMIT 1`
    )
    .get(sid) as any;
  if (!ticket || Number(ticket.ai_paused || 0) === 1 || ticket.status === 'agent_requested') {
    return res.json({ ok: true, skipped: true });
  }
  const rows = db
    .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
    .all(ticket.id) as any[];
  const hasMemberMsg = rows.some((m) => m.sender_type === 'member');
  const lastNonSys = [...rows].reverse().find((m) => m.sender_type !== 'system');
  if (
    !hasMemberMsg ||
    !lastNonSys ||
    lastNonSys.sender_type !== 'ai' ||
    lastNonSys.action_type === 'app_telegram_cta' ||
    String(lastNonSys.content || '').includes(APP_TELEGRAM_PROMO_BN)
  ) {
    return res.json({ ok: true, skipped: true });
  }
  const guestIdlePromo = buildAppTelegramPromoBn(
    getSetting('app_download_link', ''),
    resolveEffectiveTelegramUrl(getSetting('telegram_enabled', 'false'), getSetting('telegram_group_link', ''))
  );
  if (!guestIdlePromo) {
    return res.json({ ok: true, skipped: true });
  }
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO support_messages (ticket_id, sender_type, sender_name, content, is_unanswered_by_ai, action_type, created_at)
     VALUES (?, 'ai', 'FRUVELLA AI সহায়ক', ?, 0, 'app_telegram_cta', ?)`
  ).run(ticket.id, guestIdlePromo, now);
  db.prepare(`UPDATE support_tickets SET updated_at = ? WHERE id = ?`).run(now, ticket.id);
  res.json({
    ok: true,
    guestSessionId: sid,
    ticket: db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticket.id),
    messages: db
      .prepare(`SELECT * FROM support_messages WHERE ticket_id = ? AND COALESCE(is_hidden, 0) = 0 ORDER BY id ASC`)
      .all(ticket.id),
  });
});

// ============================================================================
// ADMIN & AGENT AUTH + LIFETIME ADMIN REGISTRATION LOCK + SECRET RECOVERY
// ============================================================================

function parseAdminPhoneFromFirebaseEmail(email?: string): string | null {
  if (!email) return null;
  const m = String(email).trim().toLowerCase().match(/^admin\.(01\d{9})@auth\.fruvella\.app$/);
  return m ? m[1] : null;
}

app.get('/api/admin/bootstrap-status', (req, res) => {
  const status = isAdminConfigured();
  const adminCookie = parseCookie(req, 'fruvella_admin_session');
  const cookiePayload = adminCookie ? verifySessionToken(adminCookie) : null;
  const sessionActive = Boolean(cookiePayload?.userId && cookiePayload?.role === 'admin');
  res.json({
    needsClaim: !status.registrationLocked,
    registrationLocked: status.registrationLocked,
    hasRecoveryCode: status.hasRecoveryCode,
    hasEnvPasscode: status.hasEnvPasscode,
    hasAdminPhone: status.hasAdminPhone,
    sessionActive,
  });
});

app.get('/api/admin/session', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
  res.json({ ok: true, adminUser: req.authUser });
});

app.post('/api/admin/claim-passcode', async (req, res) => {
  const status = isAdminConfigured();
  if (status.registrationLocked) {
    return res.status(403).json({
      error: 'অ্যাডমিন নিবন্ধন আজীবনের জন্য লক রয়েছে। প্রথমবার নিবন্ধনের পর পুনরায় নিবন্ধন করা যায় না।',
    });
  }
  const { phone: rawPhone, passcode, recoverySecretCode, firebaseIdToken } = req.body || {};
  const phone = normalizeBdPhone(String(rawPhone || ''));
  if (!phone) {
    return res.status(400).json({ error: 'সঠিক ১১ সংখ্যার অ্যাডমিন মোবাইল নম্বর দিন (01XXXXXXXXX)।' });
  }
  if (!passcode || String(passcode).length < 6) {
    return res.status(400).json({ error: 'অ্যাডমিন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।' });
  }
  if (!recoverySecretCode || String(recoverySecretCode).length < 6) {
    return res.status(400).json({
      error: 'পাসওয়ার্ড রিসেটের জন্য কমপক্ষে ৬ অক্ষরের গোপন রিকভারি কোড নির্ধারণ করা বাধ্যতামূলক।',
    });
  }

  let verifiedFirebaseUid = '';
  if (firebaseIdToken) {
    const decoded = await verifyFirebaseIdToken(String(firebaseIdToken));
    if (!decoded) {
      return res.status(401).json({ error: 'Firebase অ্যাডমিন যাচাইকরণ ব্যর্থ হয়েছে। আবার চেষ্টা করুন।' });
    }
    const tokenPhone = parseAdminPhoneFromFirebaseEmail(decoded.email);
    if (tokenPhone && tokenPhone !== phone) {
      return res.status(400).json({ error: 'অ্যাডমিন মোবাইল নম্বর ও Firebase অ্যাকাউন্ট মিলছে না।' });
    }
    verifiedFirebaseUid = decoded.uid;
  }

  const claimTx = db.transaction(() => {
    const freshStatus = isAdminConfigured();
    if (freshStatus.registrationLocked) {
      return false;
    }
    setSetting('admin_phone', phone);
    setSetting('admin_password_hash', hashPassword(String(passcode)));
    setSetting('admin_recovery_code_hash', hashPassword(String(recoverySecretCode)));
    if (verifiedFirebaseUid) {
      setSetting('admin_firebase_uid', verifiedFirebaseUid);
    }
    setSetting('admin_claimed', 'true');
    logAdminAudit(0, 'FRUVELLA প্রধান অ্যাডমিন', 'ADMIN_LIFETIME_REGISTERED', 'system', 'admin', {
      phone,
      firebaseLinked: Boolean(verifiedFirebaseUid),
      note: 'One-time admin registration completed and locked forever',
    });
    return true;
  });

  if (!claimTx()) {
    return res.status(403).json({
      error: 'অ্যাডমিন নিবন্ধন আজীবনের জন্য লক রয়েছে। প্রথমবার নিবন্ধনের পর পুনরায় নিবন্ধন করা যায় না।',
    });
  }

  const token = signSessionToken({ userId: 0, role: 'admin', memberCode: 'ADMIN-ROOT' });
  setSessionCookie(res, 'fruvella_admin_session', token);
  res.json({
    ok: true,
    token,
    adminUser: {
      id: 0,
      firebase_uid: verifiedFirebaseUid || null,
      member_code: 'ADMIN-ROOT',
      name: 'FRUVELLA প্রধান অ্যাডমিন',
      phone,
      role: 'admin',
      admin_permissions: '*',
    },
  });
});

app.post('/api/admin/login', async (req, res) => {
  const {
    phone: rawPhone,
    passcode,
    firebaseIdToken,
  } = req.body || {};

  const phone = normalizeBdPhone(String(rawPhone || ''));
  if (!phone) {
    return res.status(400).json({ error: 'সঠিক ১১ সংখ্যার অ্যাডমিন মোবাইল নম্বর দিন (01XXXXXXXXX)।' });
  }
  if (!passcode) {
    return res.status(400).json({ error: 'অ্যাডমিন পাসওয়ার্ড দিন।' });
  }

  let decodedFirebase: { uid: string; email?: string; email_verified?: boolean } | null = null;
  if (firebaseIdToken) {
    decodedFirebase = await verifyFirebaseIdToken(String(firebaseIdToken));
  }

  let status = isAdminConfigured();

  // Rehydrate permanent Root Admin state from Cloud Firestore + Firebase Auth if SQLite was reset
  if (!status.registrationLocked && decodedFirebase) {
    const authAdminBundle = await fetchFirestoreAuthoritativeAdminBootstrap(String(firebaseIdToken));
    const firestoreAdminPrimary = authAdminBundle.adminPrimary;
    const firestorePaymentChannels = authAdminBundle.paymentChannels;
    const firestoreAppSettings = authAdminBundle.appSettings;
    const firestoreProducts = authAdminBundle.products;

    if (firestoreAdminPrimary?.uid === decodedFirebase.uid) {
      const emailPhone = parseAdminPhoneFromFirebaseEmail(decodedFirebase.email);
      const fsPhone = normalizeBdPhone(String(firestoreAdminPrimary?.phone || ''));
      if (
        firestoreAdminPrimary?.role === 'admin' &&
        (emailPhone === phone || fsPhone === phone)
      ) {
        db.transaction(() => {
          setSetting('admin_phone', phone);
          setSetting('admin_password_hash', hashPassword(String(passcode)));
        setSetting('admin_firebase_uid', decodedFirebase!.uid);
        setSetting('admin_claimed', 'true');
        if (firestorePaymentChannels && typeof firestorePaymentChannels === 'object') {
          if (typeof firestorePaymentChannels.bkash_enabled === 'boolean') {
            setSetting('bkash_enabled', firestorePaymentChannels.bkash_enabled ? 'true' : 'false');
          }
          if (typeof firestorePaymentChannels.nagad_enabled === 'boolean') {
            setSetting('nagad_enabled', firestorePaymentChannels.nagad_enabled ? 'true' : 'false');
          }
          if (
            firestorePaymentChannels.bkash_selection_mode === 'primary' ||
            firestorePaymentChannels.bkash_selection_mode === 'rotate'
          ) {
            setSetting('bkash_selection_mode', firestorePaymentChannels.bkash_selection_mode);
          }
          if (
            firestorePaymentChannels.nagad_selection_mode === 'primary' ||
            firestorePaymentChannels.nagad_selection_mode === 'rotate'
          ) {
            setSetting('nagad_selection_mode', firestorePaymentChannels.nagad_selection_mode);
          }
          if (Array.isArray(firestorePaymentChannels.bkash_entries)) {
            saveChannelMerchantConfig('bkash', firestorePaymentChannels.bkash_entries);
          }
          if (Array.isArray(firestorePaymentChannels.nagad_entries)) {
            saveChannelMerchantConfig('nagad', firestorePaymentChannels.nagad_entries);
          }
        }
        if (firestoreAppSettings && typeof firestoreAppSettings === 'object') {
          const rehydrateKeys = [
            'referral_bonus_amount',
            'product_bonus_amount',
            'login_bonus_enabled',
            'login_bonus_amount',
            'withdraw_fee_percent',
            'withdraw_time_label',
            'min_withdraw',
            'max_withdraw',
            'min_topup',
            'first_window_hours',
            'second_window_hours',
            'missed_window_policy',
            'topup_enabled',
            'withdraw_enabled',
            'orders_enabled',
            'registration_enabled',
            'referral_bonus_enabled',
            'weekly_salary_enabled',
            'live_support_enabled',
            'maintenance_mode',
            'maintenance_message',
            'otp_require_admin_approval',
            'password_reset_require_admin',
            'ai_enabled',
            'ai_custom_instructions',
            'support_quick_topics',
            'product_group_names',
            'ai_referral_code_share_enabled',
            'agent_referral_code_share_enabled',
            'app_announcement',
            'admin_referral_code',
            'site_base_url',
            'app_download_link',
            'telegram_enabled',
            'telegram_group_link',
            'custom_logo_url',
            'referral_tier_b_percent',
            'referral_tier_c_percent',
            'referral_tier_d_percent',
            'referral_tier_b_amount',
            'referral_tier_c_amount',
            'referral_tier_d_amount',
            'referral_min_product_price',
            'referral_require_referrer_product',
            'referral_referrer_min_product_price',
            'referral_bonus_basis',
            'support_agent_wait_seconds',
            'target_days',
            'target_recharge_amount',
            'target_bonus_amount',
            'apk_version',
            'apk_version_code',
            'apk_download_enabled',
            'apk_disable_reason',
            'apk_disable_logo',
          ];
          for (const rk of rehydrateKeys) {
            if (firestoreAppSettings[rk] !== undefined && firestoreAppSettings[rk] !== null) {
              setSetting(rk, String(firestoreAppSettings[rk]));
            }
          }
        }
        if (Array.isArray(firestoreProducts) && firestoreProducts.length > 0) {
          const nowIso = new Date().toISOString();
          const upsertFsProd = db.prepare(`
            INSERT INTO products (
              slug, name_bn, name_en, origin_country, category, description_bn,
              weight_label, price, daily_return, total_return, cycle_days, max_per_user,
              invite_bonus, upload_bonus, tier_b_bonus, tier_c_bonus, tier_d_bonus,
              logo_badge, stock_qty, availability_status, image_key, custom_image_url,
              is_active, sort_order, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(slug) DO UPDATE SET
              name_bn = excluded.name_bn,
              name_en = excluded.name_en,
              origin_country = excluded.origin_country,
              category = excluded.category,
              description_bn = excluded.description_bn,
              weight_label = excluded.weight_label,
              price = excluded.price,
              daily_return = excluded.daily_return,
              total_return = excluded.total_return,
              cycle_days = excluded.cycle_days,
              max_per_user = excluded.max_per_user,
              invite_bonus = excluded.invite_bonus,
              upload_bonus = excluded.upload_bonus,
              tier_b_bonus = excluded.tier_b_bonus,
              tier_c_bonus = excluded.tier_c_bonus,
              tier_d_bonus = excluded.tier_d_bonus,
              logo_badge = excluded.logo_badge,
              stock_qty = excluded.stock_qty,
              availability_status = excluded.availability_status,
              image_key = excluded.image_key,
              custom_image_url = excluded.custom_image_url,
              is_active = excluded.is_active,
              sort_order = excluded.sort_order,
              updated_at = excluded.updated_at
          `);
          const fsProductSlugs = new Set<string>();
          for (const fp of firestoreProducts) {
            const pSlug = String(fp?.slug || '').trim();
            const pPrice = Number(fp?.price);
            if (!pSlug || !Number.isFinite(pPrice) || pPrice <= 0) continue;
            fsProductSlugs.add(pSlug);
            upsertFsProd.run(
              pSlug,
              String(fp.name_bn || ''),
              String(fp.name_en || pSlug),
              String(fp.origin_country || ''),
              String(fp.category || 'বিদেশি ফল'),
              String(fp.description_bn || ''),
              String(fp.weight_label || '১ প্যাক'),
              pPrice,
              Number(fp.daily_return || pPrice),
              Number(fp.total_return || fp.daily_return || pPrice),
              Math.max(1, Number(fp.cycle_days || 1)),
              Math.max(1, Number(fp.max_per_user || 5)),
              Math.max(0, Number(fp.invite_bonus || 0)),
              Math.max(0, Number(fp.upload_bonus || 0)),
              parseOptionalProductBonus(fp.tier_b_bonus ?? fp.b_bonus),
              parseOptionalProductBonus(fp.tier_c_bonus ?? fp.c_bonus),
              parseOptionalProductBonus(fp.tier_d_bonus ?? fp.d_bonus),
              String(fp.logo_badge || fp.name_bn || ''),
              Math.max(0, Number(fp.stock_qty ?? 10)),
              String(fp.availability_status || 'available'),
              String(fp.image_key || 'custom_fruit'),
              fp.custom_image_url ? String(fp.custom_image_url) : null,
              fp.is_active === 0 || fp.is_active === false ? 0 : 1,
              Number(fp.sort_order ?? 99),
              String(fp.created_at || nowIso),
              String(fp.updated_at || nowIso)
            );
          }
          if (fsProductSlugs.size > 0) {
            const localProds = db.prepare(`SELECT id, slug FROM products`).all() as Array<{ id: number; slug: string }>;
            for (const lp of localProds) {
              if (fsProductSlugs.has(String(lp.slug || '').trim())) continue;
              const ordRef = db.prepare(`SELECT id FROM orders WHERE product_id = ? LIMIT 1`).get(lp.id);
              if (ordRef) {
                db.prepare(`UPDATE products SET is_active = 0, availability_status = 'out_of_stock', updated_at = ? WHERE id = ?`).run(nowIso, lp.id);
              } else {
                db.prepare(`DELETE FROM products WHERE id = ?`).run(lp.id);
              }
            }
          }
        }
        if (firestoreAppSettings?.config_version !== undefined && firestoreAppSettings?.config_version !== null) {
          setSetting('config_version', String(firestoreAppSettings.config_version));
        } else {
          bumpConfigVersion();
        }
      })();
      status = isAdminConfigured();
    }
  }
}

  if (!status.registrationLocked) {
    return res.status(400).json({ error: 'প্রথমে একবার প্রধান অ্যাডমিন নিবন্ধন সম্পন্ন করুন।' });
  }

  const adminRateKey = `admin_login:${phone}`;
  const adminLock = checkAuthRateLimit(adminRateKey);
  if (adminLock.blocked) {
    return res.status(429).json({ error: adminLock.error });
  }

  // 1. Check authorized Sub-Admin account
  const subAdmin = db
    .prepare(`SELECT * FROM users WHERE phone = ? AND role = 'admin'`)
    .get(phone) as any;
  if (subAdmin) {
    if (!verifyPassword(String(passcode), subAdmin.password_hash)) {
      const fail = recordAuthFailureAttempt(adminRateKey);
      return res.status(fail.blocked ? 429 : 401).json({
        error: fail.blocked
          ? 'পরপর ৫ বার ভুল পাসওয়ার্ড দেওয়ায় ১০ মিনিটের জন্য অ্যাডমিন লগইন লক করা হয়েছে।'
          : `অ্যাডমিনের মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়। (আর ${fail.remainingAttempts} বার চেষ্টা করতে পারবেন)`,
      });
    }
    if (subAdmin.status === 'suspended') {
      return res.status(403).json({ error: 'এই সাব-অ্যাডমিন অ্যাকাউন্টটি স্থগিত রয়েছে।' });
    }
    clearOtpRateLimit(adminRateKey);
    if (decodedFirebase?.uid && !subAdmin.firebase_uid) {
      db.prepare(`UPDATE users SET firebase_uid = ? WHERE id = ? AND firebase_uid IS NULL`).run(
        decodedFirebase.uid,
        subAdmin.id
      );
      subAdmin.firebase_uid = decodedFirebase.uid;
    }
    const token = signSessionToken({
      userId: subAdmin.id,
      role: 'admin',
      memberCode: subAdmin.member_code,
    });
    setSessionCookie(res, 'fruvella_admin_session', token);
    return res.json({ ok: true, token, adminUser: sanitizeUser(subAdmin) });
  }

  // 2. Check Root Admin account (strict Phone + Password)
  const configuredAdminPhone = getSetting('admin_phone', '').trim();
  if (configuredAdminPhone) {
    if (phone !== configuredAdminPhone || !verifyAdminPasscode(String(passcode))) {
      const fail = recordAuthFailureAttempt(adminRateKey);
      return res.status(fail.blocked ? 429 : 401).json({
        error: fail.blocked
          ? 'পরপর ৫ বার ভুল পাসওয়ার্ড দেওয়ায় ১০ মিনিটের জন্য অ্যাডমিন লগইন লক করা হয়েছে।'
          : `অ্যাডমিনের মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়। (আর ${fail.remainingAttempts} বার চেষ্টা করতে পারবেন)`,
      });
    }
  } else {
    if (!verifyAdminPasscode(String(passcode))) {
      const fail = recordAuthFailureAttempt(adminRateKey);
      return res.status(fail.blocked ? 429 : 401).json({
        error: fail.blocked
          ? 'পরপর ৫ বার ভুল পাসওয়ার্ড দেওয়ায় ১০ মিনিটের জন্য অ্যাডমিন লগইন লক করা হয়েছে।'
          : `অ্যাডমিনের মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়। (আর ${fail.remainingAttempts} বার চেষ্টা করতে পারবেন)`,
      });
    }
    setSetting('admin_phone', phone);
  }
  clearOtpRateLimit(adminRateKey);

  if (decodedFirebase?.uid) {
    const existingFbUid = getSetting('admin_firebase_uid', '').trim();
    if (!existingFbUid) {
      setSetting('admin_firebase_uid', decodedFirebase.uid);
    }
  }

  const token = signSessionToken({ userId: 0, role: 'admin', memberCode: 'ADMIN-ROOT' });
  setSessionCookie(res, 'fruvella_admin_session', token);
  res.json({
    ok: true,
    token,
    adminUser: {
      id: 0,
      firebase_uid: getSetting('admin_firebase_uid', '') || null,
      member_code: 'ADMIN-ROOT',
      name: 'FRUVELLA প্রধান অ্যাডমিন',
      phone: getSetting('admin_phone', phone),
      role: 'admin',
      admin_permissions: '*',
    },
  });
});

// Admin password reset WITHOUT SMS OTP: via Verified Phone + Secret Recovery Code OR Authorized Second Admin approval
app.post('/api/admin/reset-password', (req, res) => {
  const { phone: rawPhone, recoverySecretCode, approverPhone, approverPasscode, targetPhone, newPasscode } = req.body || {};
  if (!newPasscode || String(newPasscode).length < 6) {
    return res.status(400).json({ error: 'কমপক্ষে ৬ অক্ষরের নতুন পাসওয়ার্ড দিন।' });
  }

  const status = isAdminConfigured();
  if (!status.registrationLocked) {
    return res.status(400).json({ error: 'প্রথমে একবার প্রধান অ্যাডমিন নিবন্ধন সম্পন্ন করুন।' });
  }

  const resetPhoneNorm = normalizeBdPhone(String(rawPhone || approverPhone || ''));
  const resetRateKey = `admin_reset:${resetPhoneNorm || req.ip || 'global'}`;
  const resetLock = checkAuthRateLimit(resetRateKey);
  if (resetLock.blocked) {
    return res.status(429).json({ error: resetLock.error });
  }

  let authorized = false;
  let actorName = 'FRUVELLA প্রধান অ্যাডমিন';
  let actorId = 0;

  if (recoverySecretCode) {
    const configuredAdminPhone = getSetting('admin_phone', '').trim();
    const cleanPhone = rawPhone ? normalizeBdPhone(String(rawPhone)) : null;
    if (configuredAdminPhone && (!cleanPhone || cleanPhone !== configuredAdminPhone)) {
      const fail = recordAuthFailureAttempt(resetRateKey);
      return res.status(fail.blocked ? 429 : 403).json({
        error: fail.blocked
          ? 'পরপর ৫ বার ভুল তথ্য দেওয়ায় ১০ মিনিটের জন্য রিসেট সাময়িকভাবে লক করা হয়েছে।'
          : 'অ্যাডমিন মোবাইল নম্বর সঠিক নয়। অনুগ্রহ করে নিবন্ধিত মোবাইল নম্বর দিন।',
      });
    }
    if (verifyAdminRecoveryCode(String(recoverySecretCode))) {
      authorized = true;
    }
  } else if (approverPhone && approverPasscode) {
    const cleanApproverPhone = normalizeBdPhone(String(approverPhone));
    if (cleanApproverPhone) {
      const approver = db
        .prepare(`SELECT * FROM users WHERE phone = ? AND role = 'admin' AND status = 'active'`)
        .get(cleanApproverPhone) as any;
      if (approver && verifyPassword(String(approverPasscode), approver.password_hash)) {
        authorized = true;
        actorName = approver.name;
        actorId = approver.id;
      }
    }
  } else if (approverPasscode && !approverPhone && verifyAdminPasscode(String(approverPasscode))) {
    authorized = true;
  }

  if (!authorized) {
    const fail = recordAuthFailureAttempt(resetRateKey);
    return res.status(fail.blocked ? 429 : 403).json({
      error: fail.blocked
        ? 'পরপর ৫ বার ভুল তথ্য দেওয়ায় ১০ মিনিটের জন্য রিসেট সাময়িকভাবে লক করা হয়েছে।'
        : `গোপন রিকভারি কোড অথবা অনুমোদিত দ্বিতীয় অ্যাডমিনের যাচাই সঠিক নয়। (আর ${fail.remainingAttempts} বার চেষ্টা করতে পারবেন)`,
    });
  }
  clearOtpRateLimit(resetRateKey);

  if (targetPhone && String(targetPhone).trim()) {
    const cleanTarget = normalizeBdPhone(String(targetPhone));
    const sub = cleanTarget
      ? (db.prepare(`SELECT id, member_code FROM users WHERE phone = ? AND role = 'admin'`).get(cleanTarget) as any)
      : null;
    if (!sub) {
      return res.status(404).json({ error: 'উক্ত নম্বরে কোনো সাব-অ্যাডমিন পাওয়া যায়নি।' });
    }
    db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(hashPassword(String(newPasscode)), sub.id);
    logAdminAudit(actorId, actorName, 'SUB_ADMIN_PASSWORD_RESET', 'admin', sub.member_code, {});
    return res.json({ ok: true, message: 'সাব-অ্যাডমিনের পাসওয়ার্ড সফলভাবে রিসেট করা হয়েছে।' });
  }

  setSetting('admin_password_hash', hashPassword(String(newPasscode)));
  logAdminAudit(actorId, actorName, 'ADMIN_PASSWORD_RESET_VERIFIED', 'system', 'admin', {});
  res.json({ ok: true, message: 'প্রধান অ্যাডমিন পাসওয়ার্ড সফলভাবে রিসেট করা হয়েছে। এখন নতুন পাসওয়ার্ড দিয়ে লগইন করুন।' });
});

app.post(
  '/api/admin/security-settings',
  requireAuth,
  requireAdmin,
  requireAdminPermission('*'),
  (req: AuthenticatedRequest, res) => {
    const {
      currentSecretOrPassword,
      newPhone,
      newPasscode,
      newRecoverySecretCode,
      password_reset_require_admin,
      otp_require_admin_approval,
      ai_referral_code_share_enabled,
      agent_referral_code_share_enabled,
    } = req.body || {};

    const secretInput = String(currentSecretOrPassword || '').trim();
    if (!secretInput) {
      return res.status(400).json({
        error: 'নিরাপত্তা সেটিংস পরিবর্তনের জন্য বর্তমান অ্যাডমিন পাসওয়ার্ড অথবা গোপন রিকভারি কোড দিন।',
      });
    }

    const validAuth =
      verifyAdminPasscode(secretInput) || verifyAdminRecoveryCode(secretInput);
    if (!validAuth) {
      return res.status(403).json({
        error: 'বর্তমান গোপন পাসওয়ার্ড বা রিকভারি কোড সঠিক নয়।',
      });
    }

    const updatedFields: string[] = [];

    if (newPhone !== undefined && String(newPhone).trim()) {
      const cleanPhone = normalizeBdPhone(String(newPhone));
      if (!cleanPhone) {
        return res.status(400).json({ error: 'সঠিক ১১ সংখ্যার মোবাইল নম্বর দিন (01XXXXXXXXX)।' });
      }
      const subCollision = db
        .prepare(`SELECT id FROM users WHERE phone = ? AND role = 'admin'`)
        .get(cleanPhone);
      if (subCollision) {
        return res.status(409).json({
          error: 'এই নম্বরটি একটি সাব-অ্যাডমিন অ্যাকাউন্টে ব্যবহৃত হচ্ছে। অন্য নম্বর দিন।',
        });
      }
      setSetting('admin_phone', cleanPhone);
      updatedFields.push('admin_phone');
    }

    if (newPasscode !== undefined && String(newPasscode).trim()) {
      if (String(newPasscode).trim().length < 6) {
        return res.status(400).json({ error: 'নতুন অ্যাডমিন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।' });
      }
      setSetting('admin_password_hash', hashPassword(String(newPasscode).trim()));
      updatedFields.push('admin_password');
    }

    if (newRecoverySecretCode !== undefined && String(newRecoverySecretCode).trim()) {
      if (String(newRecoverySecretCode).trim().length < 6) {
        return res.status(400).json({ error: 'নতুন গোপন রিকভারি কোড কমপক্ষে ৬ অক্ষরের হতে হবে।' });
      }
      setSetting('admin_recovery_code_hash', hashPassword(String(newRecoverySecretCode).trim()));
      updatedFields.push('admin_recovery_code');
    }

    const securityToggles: Array<[string, unknown]> = [
      ['password_reset_require_admin', password_reset_require_admin],
      ['otp_require_admin_approval', otp_require_admin_approval],
      ['ai_referral_code_share_enabled', ai_referral_code_share_enabled],
      ['agent_referral_code_share_enabled', agent_referral_code_share_enabled],
    ];
    for (const [k, v] of securityToggles) {
      if (v !== undefined) {
        setSetting(k, v === true || v === 'true' ? 'true' : 'false');
        updatedFields.push(k);
      }
    }

    if (updatedFields.length === 0) {
      return res.status(400).json({ error: 'পরিবর্তন করার জন্য অন্তত একটি তথ্য বা সেটিংস নির্বাচন করুন।' });
    }

    bumpConfigVersion();
    logAdminAudit(
      req.authUser!.id,
      req.authUser!.name,
      'ADMIN_SECURITY_SETTINGS_UPDATE',
      'security',
      'admin',
      { updatedFields }
    );
    res.json({
      ok: true,
      message: 'গোপন পাসওয়ার্ড যাচাইসহ অ্যাডমিন নিরাপত্তা সেটিংস সফলভাবে আপডেট হয়েছে।',
      updatedFields,
      settings: sanitizeAdminSettings(getAllSettings()),
    });
  }
);

app.post('/api/admin/logout', (_req, res) => {
  clearSessionCookie(res, 'fruvella_admin_session');
  res.json({ ok: true });
});

app.post('/api/agent/login', (req, res) => {
  const { phone: rawPhone, password } = req.body || {};
  const phone = normalizeBdPhone(rawPhone);
  if (!phone || !password) {
    return res.status(400).json({ error: 'এজেন্টের মোবাইল নম্বর ও পাসওয়ার্ড দিন।' });
  }
  const agentRateKey = `agent_login:${phone}`;
  const agentLock = checkAuthRateLimit(agentRateKey);
  if (agentLock.blocked) {
    return res.status(429).json({ error: agentLock.error });
  }
  const user = db.prepare(`SELECT * FROM users WHERE phone = ? AND role = 'agent'`).get(phone) as any;
  if (!user || !verifyPassword(String(password), user.password_hash)) {
    const fail = recordAuthFailureAttempt(agentRateKey);
    return res.status(fail.blocked ? 429 : 401).json({
      error: fail.blocked
        ? 'পরপর ৫ বার ভুল পাসওয়ার্ড দেওয়ায় ১০ মিনিটের জন্য এজেন্ট লগইন লক করা হয়েছে।'
        : `মোবাইল নম্বর অথবা পাসওয়ার্ড সঠিক নয়। (আর ${fail.remainingAttempts} বার চেষ্টা করতে পারবেন)`,
    });
  }
  if (user.status !== 'active') {
    return res.status(403).json({ error: 'এই এজেন্ট অ্যাকাউন্টটি বর্তমানে নিষ্ক্রিয় রয়েছে।' });
  }
  clearOtpRateLimit(agentRateKey);
  const token = signSessionToken({ userId: user.id, role: 'agent', memberCode: user.member_code });
  setSessionCookie(res, 'fruvella_agent_session', token);
  res.json({ ok: true, token, user: sanitizeUser(user) });
});

app.get('/api/agent/session-status', (req, res) => {
  const agentCookie = parseCookie(req, 'fruvella_agent_session');
  const payload = agentCookie ? verifySessionToken(agentCookie) : null;
  const authenticated = Boolean(
    payload?.userId && (payload.role === 'agent' || payload.role === 'admin')
  );
  res.json({ authenticated });
});

app.get('/api/agent/session', requireAuth, requireAgentOrAdmin, (req: AuthenticatedRequest, res) => {
  if (req.authUser!.role === 'agent') {
    const u = db.prepare(`SELECT * FROM users WHERE id = ?`).get(req.authUser!.id);
    return res.json({ user: sanitizeUser(u) });
  }
  res.json({ user: req.authUser });
});

app.post('/api/agent/logout', (_req, res) => {
  clearSessionCookie(res, 'fruvella_agent_session');
  res.json({ ok: true });
});

// ============================================================================
// LIVE SUPPORT DESK (ADMIN & AGENT WITH ATOMIC SINGLE-AGENT ACCEPT LOCK)
// ============================================================================

const expressTicketTypingMap = new Map<number, { typing: boolean; at: string | null }>();

function getExpressTicketTypingState(ticketId: number): { admin_typing: boolean; admin_typing_at: string | null } {
  const entry = expressTicketTypingMap.get(ticketId);
  if (!entry || !entry.typing || !entry.at) {
    return { admin_typing: false, admin_typing_at: null };
  }
  const ageMs = Date.now() - Date.parse(entry.at);
  if (!Number.isFinite(ageMs) || ageMs > 8000 || ageMs < -5000) {
    expressTicketTypingMap.delete(ticketId);
    return { admin_typing: false, admin_typing_at: null };
  }
  return { admin_typing: true, admin_typing_at: entry.at };
}

function resolveSupportTicketDocIds(ticket: any, extraDocId?: unknown): string[] {
  const ids = new Set<string>();
  const rawExtra = typeof extraDocId === 'string' ? extraDocId.trim() : '';
  if (rawExtra && (rawExtra.startsWith('tkt_mem_') || rawExtra.startsWith('tkt_guest_'))) {
    ids.add(rawExtra);
  }
  const rawNum = typeof ticket?.ticket_number === 'string' ? ticket.ticket_number.trim() : '';
  if (rawNum && (rawNum.startsWith('tkt_mem_') || rawNum.startsWith('tkt_guest_'))) {
    ids.add(rawNum);
  }
  if (ticket?.user_id) {
    const u = db.prepare(`SELECT firebase_uid FROM users WHERE id = ?`).get(ticket.user_id) as { firebase_uid?: string } | undefined;
    if (u?.firebase_uid) ids.add(`tkt_mem_${String(u.firebase_uid).trim()}`);
  }
  if (ticket?.guest_session_id) {
    ids.add(`tkt_guest_${String(ticket.guest_session_id).trim()}`);
  }
  return Array.from(ids);
}

app.get('/api/support-desk/tickets', requireAuth, requireAgentOrAdmin, (req: AuthenticatedRequest, res) => {
  evaluateSupportWaitNotices();
  const isAgent = req.authUser!.role === 'agent';
  const rows = db
    .prepare(
      `SELECT t.*,
              COALESCE(u.name, 'অতিথি (লগইন ছাড়া)') as member_name,
              COALESCE(u.phone, 'অতিথি (লগইন ছাড়া)') as member_phone,
              COALESCE(u.member_code, 'GUEST') as member_code,
              (CASE WHEN t.user_id IS NULL THEN 1 ELSE 0 END) as is_guest,
              ag.name as assigned_agent_name
       FROM support_tickets t
       LEFT JOIN users u ON t.user_id = u.id
       LEFT JOIN users ag ON t.assigned_agent_id = ag.id
       WHERE (t.status IN ('agent_requested', 'agent_active', 'resolution_proposed') OR t.agent_handoff_stage = 'transferred')
       ${
         isAgent
           ? `AND ((t.status = 'agent_requested' AND t.assigned_agent_id IS NULL) OR t.assigned_agent_id = ?)`
           : ''
       }
       ORDER BY
         CASE WHEN t.status = 'agent_requested' THEN 0 WHEN t.status = 'agent_active' THEN 1 ELSE 2 END ASC,
         CASE WHEN t.status = 'agent_requested' THEN COALESCE(t.agent_requested_at, t.created_at) END ASC,
         t.updated_at DESC`
    )
    .all(...(isAgent ? [req.authUser!.id] : [])) as Array<any>;

  const waitingOrderedIds = (
    db
      .prepare(
        `SELECT id FROM support_tickets
         WHERE status = 'agent_requested' AND ai_paused = 0
         ORDER BY COALESCE(agent_requested_at, created_at) ASC, id ASC`
      )
      .all() as Array<{ id: number }>
  ).map((x) => x.id);

  const msgStmt = db.prepare(`SELECT * FROM support_messages WHERE ticket_id = ? ORDER BY id ASC`);
  const tickets = rows.map((r) => {
    const posIdx = waitingOrderedIds.indexOf(r.id);
    const msgs = (msgStmt.all(r.id) as Array<any>).map((m) =>
      (Number(r.is_guest || 0) === 1 || String(m.sender_name || '').startsWith('অতিথি')) &&
      m.sender_type === 'member'
        ? { ...m, sender_name: 'অতিথি (লগইন ছাড়া)' }
        : m
    );
    return {
      ...r,
      ai_transfer_summary:
        r.ai_transfer_summary ||
        (r.agent_handoff_details ? buildStructuredTransferSummaryBn(String(r.agent_handoff_details)) : ''),
      guest_phone: null,
      queue_position: posIdx >= 0 ? posIdx + 1 : null,
      messages: msgs,
    };
  });
  const agentShareEnabled = getSetting('agent_referral_code_share_enabled', 'true') === 'true';
  const agentReferralCodes = agentShareEnabled
    ? getActiveAdminReferralCodes(false).map((c) => ({
        id: c.id,
        code: c.code,
        label: c.label,
        used_count: c.used_count,
        max_uses: c.max_uses,
        expires_at: c.expires_at,
      }))
    : [];
  res.json({ tickets, agentReferralShareEnabled: agentShareEnabled, agentReferralCodes });
});

app.post(
  '/api/support-desk/tickets/:id/accept',
  requireAuth,
  requireAgentOrAdmin,
  (req: AuthenticatedRequest, res) => {
    const ticketId = Number(req.params.id);
    const now = new Date().toISOString();
    const actorId = req.authUser!.role === 'agent' ? req.authUser!.id : null;

    // Atomic check-and-set so two agents CANNOT accept the same request, and untransferred tickets cannot be hijacked!
    const result = db
      .prepare(
        `UPDATE support_tickets
         SET status = 'agent_active', ai_paused = 1,
             unread_for_member = unread_for_member + 1,
             assigned_agent_id = COALESCE(assigned_agent_id, ?),
             accepted_at = COALESCE(accepted_at, ?),
             updated_at = ?
         WHERE id = ?
           AND (status = 'agent_requested' OR agent_handoff_stage = 'transferred')
           AND (assigned_agent_id IS NULL OR assigned_agent_id = ?)`
      )
      .run(actorId, now, now, ticketId, actorId ?? -1);

    if (result.changes === 0) {
      const existing = db.prepare(`SELECT assigned_agent_id, status, agent_handoff_stage FROM support_tickets WHERE id = ?`).get(ticketId) as any;
      if (!existing) return res.status(404).json({ error: 'টিকিট পাওয়া যায়নি।' });
      if (!isSupportTicketTransferred(existing)) {
        return res.status(403).json({ error: 'এই কথোপকথনটি এখনো অ্যাডমিনের কাছে ট্রান্সফার করা হয়নি।' });
      }
      return res.status(409).json({
        error: 'এই অনুরোধটি ইতিমধ্যে অন্য একজন এজেন্ট গ্রহণ করেছেন। একই রিকোয়েস্ট একাধিক এজেন্ট গ্রহণ করতে পারবেন না।',
      });
    }

    const ticket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticketId) as any;
    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, content, created_at)
       VALUES (?, 'system', ?, 'সিস্টেম', ?, ?)`
    ).run(
      ticketId,
      req.authUser!.id,
      AGENT_JOINED_NOTICE_BN,
      now
    );

    logAdminAudit(req.authUser!.id, req.authUser!.name, 'SUPPORT_ACCEPT', 'support_ticket', ticket.ticket_number, {
      agentId: actorId,
    });

    res.json({ ok: true });
  }
);

app.post(
  '/api/support-desk/tickets/:id/reply',
  requireAuth,
  requireAgentOrAdmin,
  (req: AuthenticatedRequest, res) => {
    const ticketId = Number(req.params.id);
    const { content } = req.body || {};
    const media = normalizeSupportMediaInput(req.body);
    const rawText = String(content || '').trim();
    if (!rawText && !media.mediaUrl) {
      return res.status(400).json({ error: 'বার্তা লিখুন অথবা ছবি/ভিডিও সংযুক্ত করুন।' });
    }
    const ticket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticketId) as any;
    if (!ticket) return res.status(404).json({ error: 'টিকিট পাওয়া যায়নি।' });
    if (!isSupportTicketTransferred(ticket)) {
      return res.status(403).json({ error: 'এই কথোপকথনটি এখনো অ্যাডমিনের কাছে ট্রান্সফার করা হয়নি।' });
    }

    if (
      req.authUser!.role === 'agent' &&
      ticket.assigned_agent_id &&
      ticket.assigned_agent_id !== req.authUser!.id
    ) {
      return res.status(403).json({ error: 'এই কথোপকথনটি অন্য এজেন্টের অধীনে রয়েছে।' });
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const needsJoinNotice = ticket.status !== 'agent_active' && Number(ticket.agent_replied || 0) !== 1;
    db.prepare(
      `UPDATE support_tickets
       SET status = 'agent_active',
           ai_paused = 1,
           agent_replied = 1,
           accepted_at = COALESCE(accepted_at, ?),
           unread_for_agent = 0,
           unread_for_member = unread_for_member + ?,
           assigned_agent_id = COALESCE(assigned_agent_id, ?),
           updated_at = ?
       WHERE id = ?`
    ).run(
      now,
      needsJoinNotice ? 2 : 1,
      req.authUser!.role === 'agent' ? req.authUser!.id : null,
      now,
      ticketId
    );

    if (needsJoinNotice) {
      db.prepare(
        `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, content, created_at)
         VALUES (?, 'system', ?, 'সিস্টেম', ?, ?)`
      ).run(ticketId, req.authUser!.id, AGENT_JOINED_NOTICE_BN, new Date(nowMs - 2).toISOString());
    }

    const safeContent = rawText ? sanitizeSecretContent(rawText, { preserveSixDigitOtp: true }) : '';
    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, content, media_url, media_type, media_name, created_at)
       VALUES (?, 'agent', ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      ticketId,
      req.authUser!.id,
      req.authUser!.name,
      safeContent,
      media.mediaUrl,
      media.mediaType,
      media.mediaName,
      now
    );

    expressTicketTypingMap.delete(ticketId);
    const replyTicketDocIds = resolveSupportTicketDocIds(ticket, req.body?.ticketDocId);
    if (replyTicketDocIds.length > 0) {
      void syncSupportTypingToFirestoreAdmin({ ticketDocIds: replyTicketDocIds, typing: false });
    }

    logAdminAudit(req.authUser!.id, req.authUser!.name, 'AGENT_REPLY', 'support_ticket', ticket.ticket_number, {
      preview: (safeContent || media.mediaName || 'media').slice(0, 60),
    });

    res.json({ ok: true });
  }
);

app.post(
  '/api/support-desk/tickets/:id/typing',
  requireAuth,
  requireAgentOrAdmin,
  async (req: AuthenticatedRequest, res) => {
    const rawId = String(req.params.id || '').trim();
    const numericId = Number(rawId);
    const typing = Boolean(req.body?.typing);
    const ticket = Number.isFinite(numericId) && numericId > 0
      ? (db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(numericId) as any)
      : (db.prepare(`SELECT * FROM support_tickets WHERE ticket_number = ?`).get(rawId) as any);
    if (!ticket || !isSupportTicketTransferred(ticket)) {
      return res.status(403).json({ error: 'এই কথোপকথনটি এখনো অ্যাডমিনের কাছে ট্রান্সফার করা হয়নি।' });
    }

    if (ticket?.id) {
      if (typing) {
        expressTicketTypingMap.set(Number(ticket.id), { typing: true, at: new Date().toISOString() });
      } else {
        expressTicketTypingMap.delete(Number(ticket.id));
      }
    }

    const ticketDocIds = resolveSupportTicketDocIds(ticket, req.body?.ticketDocId ?? rawId);
    if (ticketDocIds.length > 0) {
      await Promise.race([
        syncSupportTypingToFirestoreAdmin({ ticketDocIds, typing }),
        new Promise((resolve) => setTimeout(resolve, 1200)),
      ]).catch(() => {});
    }
    res.json({ ok: true });
  }
);

app.post(
  '/api/support-desk/tickets/:id/read',
  requireAuth,
  requireAgentOrAdmin,
  (req: AuthenticatedRequest, res) => {
    const ticketId = Number(req.params.id);
    const ticket = db.prepare(`SELECT status, agent_handoff_stage FROM support_tickets WHERE id = ?`).get(ticketId) as any;
    if (!ticket) return res.status(404).json({ error: 'টিকিট পাওয়া যায়নি।' });
    if (!isSupportTicketTransferred(ticket)) {
      return res.status(403).json({ error: 'এই কথোপকথনটি এখনো অ্যাডমিনের কাছে ট্রান্সফার করা হয়নি।' });
    }
    db.prepare(`UPDATE support_tickets SET unread_for_agent = 0 WHERE id = ?`).run(ticketId);
    res.json({ ok: true });
  }
);

// Agent confirms/completes resolution -> AI immediately resumes! (§6 Step 8 & 9)
app.post(
  '/api/support-desk/tickets/:id/propose-resolution',
  requireAuth,
  requireAgentOrAdmin,
  (req: AuthenticatedRequest, res) => {
    const ticketId = Number(req.params.id);
    const ticket = db.prepare(`SELECT * FROM support_tickets WHERE id = ?`).get(ticketId) as any;
    if (!ticket) return res.status(404).json({ error: 'টিকিট পাওয়া যায়নি।' });
    if (!isSupportTicketTransferred(ticket)) {
      return res.status(403).json({ error: 'এই কথোপকথনটি এখনো অ্যাডমিনের কাছে ট্রান্সফার করা হয়নি।' });
    }

    const now = new Date().toISOString();
    db.prepare(
      `UPDATE support_tickets
       SET status = 'resolved',
           ai_paused = 0,
           agent_replied = 0,
           agent_handoff_stage = 'idle',
           agent_handoff_details = '',
           assigned_agent_id = NULL,
           unanswered_repeat_count = 0,
           unread_for_member = unread_for_member + 1,
           resolution_confirmed_at = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(now, now, ticketId);

    db.prepare(
      `INSERT INTO support_messages (ticket_id, sender_type, sender_id, sender_name, content, created_at)
       VALUES (?, 'system', ?, 'সিস্টেম', ?, ?)`
    ).run(
      ticketId,
      req.authUser!.id,
      AGENT_RESOLVED_NOTICE_BN,
      now
    );

    logAdminAudit(req.authUser!.id, req.authUser!.name, 'AGENT_COMPLETE_RESOLUTION', 'support_ticket', ticket.ticket_number, {});
    res.json({ ok: true });
  }
);

// Archive / Hide support messages safely (NEVER permanently deletes any message!)
app.post(
  '/api/support-desk/messages/:id/archive',
  requireAuth,
  requireAgentOrAdmin,
  (req: AuthenticatedRequest, res) => {
    const msgId = Number(req.params.id);
    const { isArchived, isHidden } = req.body || {};
    const existing = db.prepare(`SELECT * FROM support_messages WHERE id = ?`).get(msgId) as any;
    if (!existing) {
      return res.status(404).json({ error: 'বার্তাটি খুঁজে পাওয়া যায়নি।' });
    }
    const parentTkt = db.prepare(`SELECT status, agent_handoff_stage FROM support_tickets WHERE id = ?`).get(existing.ticket_id) as any;
    if (!parentTkt || !isSupportTicketTransferred(parentTkt)) {
      return res.status(403).json({ error: 'এই কথোপকথনটি এখনো অ্যাডমিনের কাছে ট্রান্সফার করা হয়নি।' });
    }
    const nextArchived = isArchived !== undefined ? (isArchived ? 1 : 0) : existing.is_archived ? 0 : 1;
    const nextHidden = isHidden !== undefined ? (isHidden ? 1 : 0) : existing.is_hidden ?? 0;
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE support_messages
       SET is_archived = ?, is_hidden = ?, archived_at = ?, archived_by = ?
       WHERE id = ?`
    ).run(
      nextArchived,
      nextHidden,
      nextArchived || nextHidden ? now : null,
      nextArchived || nextHidden ? req.authUser!.name : null,
      msgId
    );
    logAdminAudit(req.authUser!.id, req.authUser!.name, 'SUPPORT_MESSAGE_ARCHIVE', 'support_message', String(msgId), {
      is_archived: nextArchived,
      is_hidden: nextHidden,
    });
    res.json({ ok: true, id: msgId, is_archived: nextArchived, is_hidden: nextHidden });
  }
);

app.post(
  '/api/support-desk/messages/:id/delete',
  requireAuth,
  requireAgentOrAdmin,
  (req: AuthenticatedRequest, res) => {
    const msgId = Number(req.params.id);
    const existing = db.prepare(`SELECT * FROM support_messages WHERE id = ?`).get(msgId) as any;
    if (!existing) {
      return res.status(404).json({ error: 'বার্তাটি খুঁজে পাওয়া যায়নি।' });
    }
    const parentTkt = db.prepare(`SELECT status, agent_handoff_stage FROM support_tickets WHERE id = ?`).get(existing.ticket_id) as any;
    if (!parentTkt || !isSupportTicketTransferred(parentTkt)) {
      return res.status(403).json({ error: 'এই কথোপকথনটি এখনো অ্যাডমিনের কাছে ট্রান্সফার করা হয়নি।' });
    }
    db.prepare(`UPDATE support_messages SET is_archived = 1, is_hidden = 1 WHERE id = ?`).run(msgId);
    logAdminAudit(req.authUser!.id, req.authUser!.name, 'SUPPORT_MESSAGE_ARCHIVE', 'support_message', String(msgId), {
      ticket_id: existing.ticket_id,
      content: String(existing.content || '').slice(0, 100),
    });
    res.json({ ok: true, id: msgId, is_archived: 1, is_hidden: 1, archived: true });
  }
);

// ============================================================================
// ADMIN FULL CONTROL ROUTES
// ============================================================================

app.get('/api/admin/overview', requireAuth, requireAdmin, (_req, res) => {
  evaluateOrderWindows();

  const OVERVIEW_MEMBERS_LIMIT = 50;
  const members = db
    .prepare(`SELECT * FROM users WHERE role = 'member' ORDER BY id DESC LIMIT ?`)
    .all(OVERVIEW_MEMBERS_LIMIT)
    .map(sanitizeUser);
  const memberTotals = db
    .prepare(
      `SELECT
         COUNT(*) as totalMembers,
         SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) as activeMembers,
         SUM(CASE WHEN status = 'suspended' THEN 1 ELSE 0 END) as suspendedMembers,
         COALESCE(SUM(referral_bonus_total), 0) as totalReferralBonus,
         COALESCE(SUM(product_bonus_total), 0) as totalProductBonus
       FROM users WHERE role = 'member'`
    )
    .get() as any;
  const totalMembersCount = Number(memberTotals?.totalMembers || members.length);
  const hasMoreMembers = totalMembersCount > members.length && members.length === OVERVIEW_MEMBERS_LIMIT;
  const nextMemberCursor = hasMoreMembers ? String(members[members.length - 1].id) : null;
  const agents = db
    .prepare(`SELECT * FROM users WHERE role = 'agent' ORDER BY id DESC`)
    .all()
    .map(sanitizeUser);
  const subAdmins = db
    .prepare(`SELECT * FROM users WHERE role = 'admin' ORDER BY id DESC`)
    .all()
    .map(sanitizeUser);
  const products = db.prepare(`SELECT * FROM products ORDER BY price ASC, sort_order ASC, id ASC`).all();
  const orders = db
    .prepare(
      `SELECT o.*, u.name as member_name, u.phone as member_phone, u.member_code
       FROM orders o JOIN users u ON o.user_id = u.id ORDER BY o.id DESC LIMIT 200`
    )
    .all();
  const topups = db
    .prepare(
      `SELECT t.*, u.name as member_name, u.phone as member_phone, u.member_code
       FROM topup_requests t JOIN users u ON t.user_id = u.id ORDER BY t.id DESC LIMIT 200`
    )
    .all();
  const withdrawals = db
    .prepare(
      `SELECT w.*, u.name as member_name, u.phone as member_phone, u.member_code
       FROM withdraw_requests w JOIN users u ON w.user_id = u.id ORDER BY w.id DESC LIMIT 200`
    )
    .all();

  // OTP logs keep code_hash/plaintext hidden; expose metadata + status
  const otps = db
    .prepare(
      `SELECT o.id, o.user_id, o.phone, o.purpose, o.expires_at, o.used_at, o.failed_attempts, o.max_attempts,
              o.issued_by_admin_id, o.revoked_at, o.admin_approval_status, o.created_at,
              u.name as member_name, u.member_code
       FROM otps o LEFT JOIN users u ON o.user_id = u.id
       ORDER BY o.id DESC LIMIT 100`
    )
    .all();

  const paymentChangeRequests = db
    .prepare(
      `SELECT p.*, u.name as member_name, u.phone as member_phone, u.member_code
       FROM payment_change_requests p JOIN users u ON p.user_id = u.id ORDER BY p.id DESC LIMIT 100`
    )
    .all();

  const passwordResetRequests = db
    .prepare(
      `SELECT r.*, u.member_code
       FROM password_reset_requests r LEFT JOIN users u ON r.user_id = u.id ORDER BY r.id DESC LIMIT 100`
    )
    .all();

  const supportTickets = db
    .prepare(
      `SELECT id, status, unread_for_agent, agent_replied FROM support_tickets
       WHERE status IN ('agent_requested', 'agent_active', 'resolution_proposed') OR agent_handoff_stage = 'transferred'`
    )
    .all() as Array<any>;

  const loginBonusRow = db
    .prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM transactions WHERE type = 'login_bonus' AND status = 'completed'`)
    .get() as { total: number };
  const dailyClaimsRow = db
    .prepare(`SELECT COALESCE(SUM(amount), 0) as total FROM transactions WHERE type = 'daily_payout' AND status = 'completed'`)
    .get() as { total: number };

  const notifications = db.prepare(`SELECT * FROM notifications ORDER BY id DESC LIMIT 50`).all();
  const auditLogs = db.prepare(`SELECT * FROM admin_audit_logs ORDER BY id DESC LIMIT 150`).all();
  const statusHistory = db
    .prepare(
      `SELECT h.*, u.name as member_name, u.member_code FROM account_status_history h JOIN users u ON h.user_id = u.id ORDER BY h.id DESC LIMIT 100`
    )
    .all();
  const legacyMigrations = db.prepare(`SELECT * FROM legacy_migrations ORDER BY id DESC`).all();
  const backups = db
    .prepare(`SELECT id, backup_name, created_by, created_at FROM backups ORDER BY id DESC LIMIT 30`)
    .all();

  const orderTotals = db
    .prepare(
      `SELECT
         COUNT(*) as totalOrders,
         SUM(CASE WHEN status IN ('waiting_24h', 'claim_window_open') THEN 1 ELSE 0 END) as pendingOrders,
         SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completedOrders
       FROM orders`
    )
    .get() as any;
  const topupTotals = db
    .prepare(
      `SELECT
         COUNT(*) as totalTopups,
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pendingTopups,
         SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approvedTopups,
         COALESCE(SUM(CASE WHEN status = 'approved' THEN amount ELSE 0 END), 0) as totalTopupApproved
       FROM topup_requests`
    )
    .get() as any;
  const withdrawTotals = db
    .prepare(
      `SELECT
         COUNT(*) as totalWithdraws,
         SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) as pendingWithdraws,
         SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) as approvedWithdraws,
         COALESCE(SUM(CASE WHEN status = 'approved' THEN amount ELSE 0 END), 0) as totalWithdrawApproved
       FROM withdraw_requests`
    )
    .get() as any;

  const allSettings = sanitizeAdminSettings(getAllSettings());
  const totalTopups = Number(topupTotals?.totalTopups || 0);
  const totalWithdraws = Number(withdrawTotals?.totalWithdraws || 0);
  const pendingTopups = Number(topupTotals?.pendingTopups || 0);
  const pendingWithdraws = Number(withdrawTotals?.pendingWithdraws || 0);
  const approvedTopups = Number(topupTotals?.approvedTopups || 0);
  const approvedWithdraws = Number(withdrawTotals?.approvedWithdraws || 0);
  const stats = {
    totalMembers: totalMembersCount,
    activeMembers: Number(memberTotals?.activeMembers || 0),
    suspendedMembers: Number(memberTotals?.suspendedMembers || 0),
    totalOrders: Number(orderTotals?.totalOrders || 0),
    pendingOrders: Number(orderTotals?.pendingOrders || 0),
    completedOrders: Number(orderTotals?.completedOrders || 0),
    totalPayments: totalTopups + totalWithdraws,
    pendingPayments: pendingTopups + pendingWithdraws,
    verifiedPayments: approvedTopups + approvedWithdraws,
    totalTopupApproved: Number(topupTotals?.totalTopupApproved || 0),
    totalWithdrawApproved: Number(withdrawTotals?.totalWithdrawApproved || 0),
    totalReferralBonus: Number(memberTotals?.totalReferralBonus || 0),
    totalProductBonus: Number(memberTotals?.totalProductBonus || 0),
    totalLoginBonus: Number(loginBonusRow?.total || 0),
    totalDailyClaims: Number(dailyClaimsRow?.total || 0),
    newSupportRequests: supportTickets.filter((s) => s.status === 'agent_requested').length,
    pendingAgentChats: supportTickets.filter((s) => s.status === 'agent_active' || s.status === 'agent_requested').length,
    unreadSupportCount: supportTickets.reduce((acc, s) => acc + Number(s.unread_for_agent || 0), 0),
    lastDailyBackupDate: allSettings.last_daily_backup_date || '',
    lastBackupStatus: allSettings.last_backup_status || 'ok',
  };

  const adminReferralCodes = db
    .prepare(`SELECT * FROM admin_referral_codes ORDER BY id DESC`)
    .all();

  const referralHistory = db
    .prepare(
      `SELECT u.id, u.member_code, u.name, u.phone, u.referred_by_code, u.referred_by_admin,
              u.referral_bonus_awarded, u.created_at,
              ref.name as referrer_name, ref.member_code as referrer_member_code
       FROM users u
       LEFT JOIN users ref ON u.referred_by_user_id = ref.id
       WHERE u.role = 'member'
       ORDER BY u.id DESC LIMIT 300`
    )
    .all();

  const multiTierPayouts = db
    .prepare(
      `SELECT t.id, t.tx_number, t.user_id, t.amount, t.reference_id, t.description_bn, t.created_at,
              u.name as member_name, u.member_code, u.phone as member_phone
       FROM transactions t
       JOIN users u ON t.user_id = u.id
       WHERE t.type = 'referral_bonus'
       ORDER BY t.id DESC LIMIT 100`
    )
    .all();

  const configVersions = db
    .prepare(
      `SELECT id, version_id, config_version, created_by, summary_bn, created_at
       FROM config_snapshots ORDER BY id DESC LIMIT 30`
    )
    .all();

  const errorLogs = db
    .prepare(`SELECT * FROM error_logs ORDER BY id DESC LIMIT 60`)
    .all();

  res.json({
    stats,
    settings: allSettings,
    members,
    hasMoreMembers,
    nextMemberCursor,
    totalMembersCount,
    agents,
    subAdmins,
    products,
    orders,
    topups,
    withdrawals,
    otps,
    paymentChangeRequests,
    passwordResetRequests,
    notifications,
    auditLogs,
    statusHistory,
    legacyMigrations,
    backups,
    adminReferralCodes,
    referralHistory,
    multiTierPayouts,
    configVersions,
    errorLogs,
  });
});

app.post('/api/admin/error-logs/clear', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
  try {
    const info = db.prepare(`DELETE FROM error_logs`).run();
    logAdminAudit(
      req.authUser?.id || null,
      req.authUser?.name || 'Admin',
      'clear_error_logs',
      'system',
      'error_logs',
      { clearedAt: new Date().toISOString(), deleted: Number(info.changes || 0) }
    );
    res.json({
      ok: true,
      deleted: Number(info.changes || 0),
      remaining: 0,
      message: 'সব সিস্টেম ত্রুটি লগ পরিষ্কার করা হয়েছে।',
    });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err?.message || 'লগ পরিষ্কার করা যায়নি।' });
  }
});

// Fast keyset pagination (50 members per page) for 300-500+ members infinite scroll
app.get('/api/admin/members/page', requireAuth, requireAdmin, (req, res) => {
  const limitRaw = Number(req.query.limit || 50);
  const pageLimit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 100) : 50;
  const cursorRaw = String(req.query.cursor || '').trim();
  const cursorId = /^\d+$/.test(cursorRaw) ? Number(cursorRaw) : 0;
  const statusFilter = String(req.query.status || 'all').trim();
  const whereParts = [`role = 'member'`];
  const params: any[] = [];
  if (statusFilter === 'active' || statusFilter === 'suspended') {
    whereParts.push(`status = ?`);
    params.push(statusFilter);
  }
  if (cursorId > 0) {
    whereParts.push(`id < ?`);
    params.push(cursorId);
  }
  params.push(pageLimit + 1);
  const rows = db
    .prepare(`SELECT * FROM users WHERE ${whereParts.join(' AND ')} ORDER BY id DESC LIMIT ?`)
    .all(...params) as any[];
  const hasMoreMembers = rows.length > pageLimit;
  const pageRows = (hasMoreMembers ? rows.slice(0, pageLimit) : rows).map(sanitizeUser);
  const nextMemberCursor = hasMoreMembers && pageRows.length > 0 ? String(pageRows[pageRows.length - 1].id) : null;
  return res.json({
    ok: true,
    members: pageRows,
    hasMoreMembers,
    nextMemberCursor,
  });
});

// Member search + filter (indexed lookup, max 50 rows, never pulls full table)
app.get('/api/admin/members/search', requireAuth, requireAdmin, (req, res) => {
  const q = String(req.query.q || '').trim();
  const statusFilter = String(req.query.status || 'all').trim();
  const limitRaw = Number(req.query.limit || 50);
  const pageLimit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 100) : 50;

  const whereParts = [`role = 'member'`];
  const params: any[] = [];
  if (statusFilter === 'active' || statusFilter === 'suspended') {
    whereParts.push(`status = ?`);
    params.push(statusFilter);
  }
  if (q) {
    const like = `%${q}%`;
    whereParts.push(`((phone IS NOT NULL AND phone LIKE ?) OR member_code LIKE ? OR referral_code LIKE ? OR name LIKE ?)`);
    params.push(like, like, like, like);
  }
  params.push(pageLimit);
  const list = db
    .prepare(`SELECT * FROM users WHERE ${whereParts.join(' AND ')} ORDER BY id DESC LIMIT ?`)
    .all(...params)
    .map(sanitizeUser);
  return res.json({ ok: true, members: list });
});

app.post(
  '/api/admin/members/:id/reset-otp',
  requireAuth,
  requireAdmin,
  requireAdminPermission('otp_reset'),
  (req: AuthenticatedRequest, res) => {
    const rawId = String(req.params.id || '').trim();
    const numericId = /^\d+$/.test(rawId) ? Number(rawId) : -1;
    const rawPurpose = String(req.body?.purpose || 'admin_password_reset').trim();
    const purpose: 'payment_account_change' | 'password_change' | 'admin_password_reset' =
      rawPurpose === 'payment_account_change'
        ? 'payment_account_change'
        : rawPurpose === 'password_change'
        ? 'password_change'
        : 'admin_password_reset';
    // Enforce exact TTL: 3 minutes for Forgot Password, 2 minutes for post-login password/bKash/Nagad
    const expiryMinutes = purpose === 'admin_password_reset' ? 3 : 2;

    const member = db
      .prepare(
        `SELECT id, member_code, name, phone FROM users
         WHERE (id = ? OR firebase_uid = ? OR phone = ?) AND role = 'member'`
      )
      .get(numericId, rawId, rawId) as any;
    if (!member) {
      return res.status(404).json({ error: 'সদস্য পাওয়া যায়নি।' });
    }

    const issued = issueSingleUseOtp({
      userId: member.id,
      phone: member.phone,
      purpose,
      expiryMinutes,
      issuedByAdminId: req.authUser!.id,
      approvalStatus: 'admin_issued',
    });
    if ('blockedError' in issued) {
      return res.status(429).json({ error: issued.blockedError });
    }

    // NEVER write the plaintext OTP into audit logs or notifications
    logAdminAudit(req.authUser!.id, req.authUser!.name, 'ADMIN_RESET_OTP_ISSUED', 'user', member.member_code, {
      otpId: issued.otpId,
      purpose,
      expiryMinutes: issued.expiryMinutes,
    });
    bumpConfigVersion();

    const purposeLabel =
      purpose === 'payment_account_change'
        ? 'বিকাশ/নগদ অ্যাকাউন্ট যোগ ও পরিবর্তন'
        : purpose === 'password_change'
        ? 'লগইনের পর পাসওয়ার্ড পরিবর্তন'
        : 'পাসওয়ার্ড ভুলে যাওয়ার রিসেট (Forgot Password)';

    return res.json({
      ok: true,
      otpId: issued.otpId,
      otpCode: issued.otpCode,
      purpose,
      expiresAt: issued.expiresAt,
      expiryMinutes: issued.expiryMinutes,
      memberName: member.name,
      memberPhone: member.phone,
      memberCode: member.member_code,
      message: `${member.name} (${member.phone})-এর ${purposeLabel}-এর জন্য একবারের OTP তৈরি হয়েছে (মেয়াদ ${issued.expiryMinutes} মিনিট)। এটি একবারই ব্যবহারযোগ্য।`,
    });
  }
);

app.post(
  '/api/admin/otps/:id/revoke',
  requireAuth,
  requireAdmin,
  requireAdminPermission('otp_reset'),
  (req: AuthenticatedRequest, res) => {
    const otpId = Number(req.params.id);
    const otpRow = db.prepare(`SELECT id, phone, used_at, revoked_at FROM otps WHERE id = ?`).get(otpId) as any;
    if (!otpRow) return res.status(404).json({ error: 'OTP পাওয়া যায়নি।' });
    if (otpRow.used_at || otpRow.revoked_at) {
      return res.status(400).json({ error: 'এই OTP ইতিমধ্যে ব্যবহৃত অথবা বাতিল হয়েছে।' });
    }
    db.prepare(`UPDATE otps SET revoked_at = ? WHERE id = ?`).run(new Date().toISOString(), otpId);
    logAdminAudit(req.authUser!.id, req.authUser!.name, 'ADMIN_RESET_OTP_REVOKED', 'otp', String(otpId), {
      phone: otpRow.phone,
    });
    bumpConfigVersion();
    res.json({ ok: true });
  }
);

app.post(
  '/api/admin/forgot-otp/sync',
  requireAuth,
  requireAdmin,
  requireAdminPermission('otp_reset'),
  (req: AuthenticatedRequest, res) => {
    const { uid, phone: rawPhone, memberName, memberCode, otpCode, expiresAt, purpose } = req.body || {};
    const phone = normalizeBdPhone(rawPhone);
    const cleanOtp = String(otpCode || '').trim();
    if (!phone || !/^\d{6}$/.test(cleanOtp)) {
      return res.status(400).json({ error: 'সঠিক ফোন নম্বর এবং ৬ সংখ্যার OTP দিন।' });
    }
    if (purpose && purpose !== 'admin_password_reset') {
      return res.json({ ok: true, skipped: true });
    }
    const cleanUid = typeof uid === 'string' && uid.trim() ? uid.trim().slice(0, 128) : null;
    let member = db
      .prepare(
        `SELECT id, member_code, name, phone, firebase_uid FROM users
         WHERE (phone = ? OR (? IS NOT NULL AND firebase_uid = ?)) AND role = 'member' LIMIT 1`
      )
      .get(phone, cleanUid, cleanUid) as any;

    const nowIso = new Date().toISOString();
    if (!member) {
      const mCode = String(memberCode || `FRV-${crypto.randomInt(200000, 999999)}`).trim().slice(0, 32);
      const mName = String(memberName || `সদস্য ${phone.slice(-4)}`).trim().slice(0, 120);
      const refCode = generateReferralCode();
      const info = db
        .prepare(
          `INSERT INTO users (
            firebase_uid, firebase_auth_email, member_code, name, phone, password_hash, role, status, referral_code, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'member', 'active', ?, ?)`
        )
        .run(
          cleanUid,
          `member.${phone}@auth.fruvella.app`,
          mCode,
          mName,
          phone,
          hashPassword(crypto.randomBytes(24).toString('hex')),
          refCode,
          nowIso
        );
      member = db.prepare(`SELECT id, member_code, name, phone FROM users WHERE id = ?`).get(info.lastInsertRowid) as any;
    } else if (cleanUid && !member.firebase_uid) {
      db.prepare(`UPDATE users SET firebase_uid = ? WHERE id = ?`).run(cleanUid, member.id);
    }

    const expMs = expiresAt ? new Date(String(expiresAt)).getTime() : Date.now() + 3 * 60 * 1000;
    const validExpIso = new Date(
      Number.isFinite(expMs) && expMs > Date.now() ? expMs : Date.now() + 3 * 60 * 1000
    ).toISOString();

    db.prepare(
      `UPDATE otps SET revoked_at = ? WHERE user_id = ? AND purpose = 'admin_password_reset' AND used_at IS NULL AND revoked_at IS NULL`
    ).run(nowIso, member.id);

    const ins = db
      .prepare(
        `INSERT INTO otps (
          user_id, phone, code_hash, purpose, issued_by_admin_id, admin_approval_status,
          failed_attempts, max_attempts, expires_at, created_at
        ) VALUES (?, ?, ?, 'admin_password_reset', ?, 'admin_issued', 0, 3, ?, ?)`
      )
      .run(member.id, phone, hashOtp(cleanOtp), req.authUser!.id, validExpIso, nowIso);

    clearOtpRateLimit(phone);
    return res.json({ ok: true, otpId: ins.lastInsertRowid });
  }
);

app.post(
  '/api/admin/forgot-otp/revoke',
  requireAuth,
  requireAdmin,
  requireAdminPermission('otp_reset'),
  (req: AuthenticatedRequest, res) => {
    const phone = normalizeBdPhone(req.body?.phone);
    if (!phone) return res.json({ ok: true, revoked: 0 });
    const upd = db
      .prepare(
        `UPDATE otps SET revoked_at = ? WHERE phone = ? AND purpose = 'admin_password_reset' AND used_at IS NULL AND revoked_at IS NULL`
      )
      .run(new Date().toISOString(), phone);
    return res.json({ ok: true, revoked: upd.changes });
  }
);

// Sub-Admin creation & RBAC management (Root Admin only)
app.post(
  '/api/admin/sub-admins',
  requireAuth,
  requireAdmin,
  requireAdminPermission('*'),
  (req: AuthenticatedRequest, res) => {
    const { name, phone: rawPhone, password, permissions } = req.body || {};
    const phone = normalizeBdPhone(rawPhone);
    if (!name || !phone || !password || String(password).length < 6) {
      return res.status(400).json({ error: 'নাম, সঠিক ১১ সংখ্যার মোবাইল নম্বর এবং কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।' });
    }
    const existing = db.prepare(`SELECT id FROM users WHERE phone = ?`).get(phone);
    if (existing) {
      return res.status(409).json({ error: 'এই মোবাইল নম্বরে ইতিমধ্যে একটি অ্যাকাউন্ট রয়েছে।' });
    }
    const permArr = Array.isArray(permissions) && permissions.length > 0
      ? permissions
      : ['overview', 'otp_reset', 'members', 'topups', 'withdrawals', 'support'];
    const now = new Date().toISOString();
    const memberCode = `SADM-${crypto.randomInt(1000, 9999)}`;
    const info = db
      .prepare(
        `INSERT INTO users (
          member_code, name, phone, password_hash, role, status, referral_code, admin_permissions, created_at
        ) VALUES (?, ?, ?, ?, 'admin', 'active', ?, ?, ?)`
      )
      .run(
        memberCode,
        String(name).trim(),
        phone,
        hashPassword(String(password)),
        generateReferralCode(),
        JSON.stringify(permArr),
        now
      );
    logAdminAudit(req.authUser!.id, req.authUser!.name, 'SUB_ADMIN_CREATE', 'admin', memberCode, {
      name,
      phone,
      permissions: permArr,
    });
    bumpConfigVersion();
    res.json({ ok: true, id: info.lastInsertRowid, memberCode });
  }
);

app.patch(
  '/api/admin/sub-admins/:id',
  requireAuth,
  requireAdmin,
  requireAdminPermission('*'),
  (req: AuthenticatedRequest, res) => {
    const subId = Number(req.params.id);
    const sub = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'admin'`).get(subId) as any;
    if (!sub) return res.status(404).json({ error: 'সাব-অ্যাডমিন পাওয়া যায়নি।' });
    const { status, permissions, newPassword } = req.body || {};
    const nextStatus = status && ['active', 'suspended'].includes(status) ? status : sub.status;
    const nextPerms = Array.isArray(permissions) ? JSON.stringify(permissions) : sub.admin_permissions;
    db.prepare(`UPDATE users SET status = ?, admin_permissions = ? WHERE id = ?`).run(nextStatus, nextPerms, subId);
    if (newPassword && String(newPassword).length >= 6) {
      db.prepare(`UPDATE users SET password_hash = ? WHERE id = ?`).run(hashPassword(String(newPassword)), subId);
    }
    logAdminAudit(req.authUser!.id, req.authUser!.name, 'SUB_ADMIN_UPDATE', 'admin', sub.member_code, {
      status: nextStatus,
    });
    bumpConfigVersion();
    res.json({ ok: true });
  }
);

app.delete(
  '/api/admin/sub-admins/:id',
  requireAuth,
  requireAdmin,
  requireAdminPermission('*'),
  (req: AuthenticatedRequest, res) => {
    const subId = Number(req.params.id);
    if (!Number.isFinite(subId) || subId <= 0) {
      return res.status(400).json({ error: 'প্রধান অ্যাডমিন অ্যাকাউন্ট মুছে ফেলা যাবে না।' });
    }
    const sub = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'admin'`).get(subId) as any;
    if (!sub) return res.status(404).json({ error: 'সাব-অ্যাডমিন পাওয়া যায়নি।' });

    try {
      db.prepare(`UPDATE support_tickets SET assigned_agent_id = NULL WHERE assigned_agent_id = ?`).run(subId);
      db.prepare(`DELETE FROM users WHERE id = ? AND role = 'admin'`).run(subId);
    } catch {
      db.prepare(
        `UPDATE users SET role = 'member', status = 'suspended', admin_permissions = NULL, suspension_reason = 'অননুমোদিত অ্যাডমিন অ্যাক্সেস বাতিল' WHERE id = ?`
      ).run(subId);
    }

    logAdminAudit(req.authUser!.id, req.authUser!.name, 'SUB_ADMIN_REVOKED_DELETED', 'admin', sub.member_code, {
      phone: sub.phone,
      name: sub.name,
    });
    bumpConfigVersion();
    res.json({ ok: true });
  }
);

app.patch('/api/admin/members/:id', requireAuth, requireAdmin, requireAdminPermission('members'), (req: AuthenticatedRequest, res) => {
  const userId = Number(req.params.id);
  const { name, phone: rawPhone, wallet_balance, topup_wallet_balance } = req.body || {};
  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as any;
  if (!user) return res.status(404).json({ error: 'সদস্য পাওয়া যায়নি।' });

  const phone = rawPhone ? normalizeBdPhone(rawPhone) : user.phone;
  if (!phone) return res.status(400).json({ error: 'সঠিক ১১ সংখ্যার মোবাইল নম্বর দিন।' });

  if (wallet_balance !== undefined && Number.isFinite(Number(wallet_balance))) {
    const requestedWallet = Math.round(Number(wallet_balance) * 100) / 100;
    const currentWallet = Math.round(Number(user.wallet_balance || 0) * 100) / 100;
    if (Math.abs(requestedWallet - currentWallet) > 0.001) {
      return res.status(400).json({
        error: 'হিস্ট্রি ছাড়া সরাসরি ব্যালেন্স পরিবর্তন বন্ধ। অনুগ্রহ করে ক্রেডিট বা ডেবিট বাটন ব্যবহার করুন।',
      });
    }
  }
  if (topup_wallet_balance !== undefined && Number.isFinite(Number(topup_wallet_balance))) {
    const requestedTopup = Math.round(Number(topup_wallet_balance) * 100) / 100;
    const currentTopup = Math.round(Number(user.topup_wallet_balance || 0) * 100) / 100;
    if (Math.abs(requestedTopup - currentTopup) > 0.001) {
      return res.status(400).json({
        error: 'হিস্ট্রি ছাড়া সরাসরি ব্যালেন্স পরিবর্তন বন্ধ। অনুগ্রহ করে ক্রেডিট বা ডেবিট বাটন ব্যবহার করুন।',
      });
    }
  }

  db.prepare(`UPDATE users SET name = ?, phone = ? WHERE id = ?`).run(
    name ? String(name).trim() : user.name,
    phone,
    userId
  );

  logAdminAudit(req.authUser!.id, req.authUser!.name, 'MEMBER_INFO_EDIT', 'user', user.member_code, {
    name,
    phone,
  });
  const updatedUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  res.json({ ok: true, member: updatedUser ? sanitizeUser(updatedUser) : null });
});

app.get('/api/admin/deleted-members', requireAuth, requireAdmin, (_req, res) => {
  try {
    const rows = db
      .prepare(`SELECT id, firebase_uid, phone, member_code, deleted_at FROM deleted_members ORDER BY id DESC LIMIT 500`)
      .all();
    res.json({ ok: true, deletedMembers: rows });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'ডিলিট করা সদস্যদের তালিকা লোড করা যায়নি।' });
  }
});

app.get('/api/admin/members/:id/details', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
  const rawParam = decodeURIComponent(String(req.params.id || '')).trim();
  let member: any = null;
  if (/^\d+$/.test(rawParam)) {
    member = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'member'`).get(Number(rawParam));
  }
  if (!member) {
    member = db
      .prepare(`SELECT * FROM users WHERE (firebase_uid = ? OR phone = ?) AND role = 'member'`)
      .get(rawParam, rawParam);
  }
  if (!member) return res.status(404).json({ error: 'সদস্য পাওয়া যায়নি।' });

  const userId = Number(member.id);
  const paymentAccounts = db.prepare(`SELECT * FROM payment_accounts WHERE user_id = ? ORDER BY id DESC`).all(userId);
  const orders = db.prepare(`SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT 100`).all(userId);
  const topups = db.prepare(`SELECT * FROM topup_requests WHERE user_id = ? ORDER BY id DESC LIMIT 100`).all(userId);
  const withdrawals = db.prepare(`SELECT * FROM withdraw_requests WHERE user_id = ? ORDER BY id DESC LIMIT 100`).all(userId);
  const transactions = db.prepare(`SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 100`).all(userId);
  const referrals = db
    .prepare(`SELECT id, member_code, name, phone, status, created_at FROM users WHERE referred_by_user_id = ? ORDER BY id DESC`)
    .all(userId);

  res.json({
    member: sanitizeUser(member),
    paymentAccounts,
    orders,
    topups,
    withdrawals,
    transactions,
    referrals,
  });
});

app.post('/api/admin/members/:id/debit', requireAuth, requireAdmin, requireAdminPermission('members'), (req: AuthenticatedRequest, res) => {
  const idemKey = extractIdempotencyKey(req);
  const replay = getIdempotentReplay(`admin_debit_${req.params.id}`, req.authUser!.id, idemKey);
  if (replay) return res.status(replay.statusCode).json(replay.payload);

  const rawParam = decodeURIComponent(String(req.params.id || '')).trim();
  const { amount, walletType = 'wallet_balance' } = req.body || {};
  const deductAmt = Math.round(Number(amount) * 100) / 100;
  if (!Number.isFinite(deductAmt) || deductAmt <= 0) {
    return res.status(400).json({ error: 'কাটার জন্য শূন্যের চেয়ে বড় সঠিক টাকার পরিমাণ লিখুন।' });
  }
  if (!['wallet_balance', 'topup_wallet_balance'].includes(walletType)) {
    return res.status(400).json({ error: 'সঠিক ওয়ালেট নির্বাচন করুন।' });
  }

  let user: any = null;
  if (/^\d+$/.test(rawParam)) {
    user = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'member'`).get(Number(rawParam));
  }
  if (!user) {
    user = db
      .prepare(`SELECT * FROM users WHERE (firebase_uid = ? OR phone = ?) AND role = 'member'`)
      .get(rawParam, rawParam);
  }
  if (!user) return res.status(404).json({ error: 'সদস্য পাওয়া যায়নি।' });
  const userId = Number(user.id);

  let beforeBal = 0;
  let afterBal = 0;
  const txState: { notice: ReturnType<typeof buildAdminDebitNotice> | null } = { notice: null };
  let txNumber = generateUniqueCode('DBT');
  const nowDate = new Date();
  const now = nowDate.toISOString();
  let notifId = `notif_debit_${txNumber}`;
  let insufficientError: string | null = null;

  const trx = db.transaction(() => {
    const freshUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as any;
    if (!freshUser) {
      insufficientError = 'সদস্য পাওয়া যায়নি।';
      return;
    }
    beforeBal = Math.round(Number(freshUser[walletType] || 0) * 100) / 100;
    if (deductAmt > beforeBal) {
      const wLabel = walletType === 'topup_wallet_balance' ? 'টপআপ' : 'ওয়ালেট';
      insufficientError = `সদস্যের ${wLabel} ব্যালেন্সে পর্যাপ্ত টাকা নেই (বর্তমান ব্যালেন্স: ৳${beforeBal})।`;
      return;
    }
    afterBal = Math.max(0, Math.round((beforeBal - deductAmt) * 100) / 100);
    const updRes = db
      .prepare(`UPDATE users SET ${walletType} = ? WHERE id = ? AND ${walletType} >= ?`)
      .run(afterBal, userId, deductAmt - 0.0001);
    if (updRes.changes === 0) {
      const wLabel = walletType === 'topup_wallet_balance' ? 'টপআপ' : 'ওয়ালেট';
      insufficientError = `সদস্যের ${wLabel} ব্যালেন্সে পর্যাপ্ত টাকা নেই।`;
      return;
    }

    const builtNotice = buildAdminDebitNotice({
      walletType: walletType as 'wallet_balance' | 'topup_wallet_balance',
      amount: deductAmt,
      beforeBalance: beforeBal,
      afterBalance: afterBal,
      now: nowDate,
    });
    txState.notice = builtNotice;

    db.prepare(
      `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
       VALUES (?, ?, 'admin_debit', ?, ?, 'completed', ?, ?, ?)`
    ).run(
      txNumber,
      userId,
      -deductAmt,
      afterBal,
      req.authUser!.member_code || 'ADMIN',
      builtNotice.bodyBn,
      now
    );

    const insNotif = db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, is_read, created_at) VALUES (?, ?, ?, 'debit_notice', 0, ?)`
    ).run(userId, builtNotice.titleBn, builtNotice.bodyBn, now);
    notifId = String(insNotif.lastInsertRowid || notifId);
  });

  trx.immediate();
  const noticeOut = txState.notice;
  if (insufficientError || !noticeOut) {
    return res.status(400).json({ error: insufficientError || 'ব্যালেন্স কাটা সম্ভব হয়নি।' });
  }
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'MEMBER_DIRECT_DEBIT', 'user', user.member_code, {
    walletType,
    amount: deductAmt,
    balanceBefore: beforeBal,
    balanceAfter: afterBal,
    txNumber,
  });

  const updatedUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  const payload = {
    ok: true,
    balanceBefore: beforeBal,
    balanceAfter: afterBal,
    walletType,
    deductedAmount: deductAmt,
    member: updatedUser ? sanitizeUser(updatedUser) : null,
    transaction: {
      tx_number: txNumber,
      type: 'admin_debit',
      amount: -deductAmt,
      balance_after: afterBal,
      status: 'completed',
      reference_id: req.authUser!.member_code || 'ADMIN',
      description_bn: noticeOut.bodyBn,
      created_at: now,
    },
    notification: {
      id: notifId,
      doc_id: `notif_debit_${txNumber}`,
      title_bn: noticeOut.titleBn,
      body_bn: noticeOut.bodyBn,
      category: 'debit_notice',
      requires_ack: true,
      is_read: 0,
      deduct_meta: {
        walletType,
        walletLabel: noticeOut.walletLabel,
        amount: deductAmt,
        beforeBalance: beforeBal,
        afterBalance: afterBal,
        dateTimeBn: noticeOut.dateTimeBn,
        txNumber,
      },
      created_at: now,
    },
    message: `${noticeOut.walletLabel} ব্যালেন্স থেকে ৳${noticeOut.amountFormatted} সফলভাবে কাটা হয়েছে এবং সদস্যকে বাধ্যতামূলক নোটিশ পাঠানো হয়েছে।`,
  };
  saveIdempotencyResponse(`admin_debit_${req.params.id}`, req.authUser!.id, idemKey, 200, payload);
  res.json(payload);
});

app.post('/api/admin/members/:id/credit', requireAuth, requireAdmin, requireAdminPermission('members'), (req: AuthenticatedRequest, res) => {
  const idemKey = extractIdempotencyKey(req);
  const replay = getIdempotentReplay(`admin_credit_${req.params.id}`, req.authUser!.id, idemKey);
  if (replay) return res.status(replay.statusCode).json(replay.payload);

  const rawParam = decodeURIComponent(String(req.params.id || '')).trim();
  const { amount, walletType = 'wallet_balance', note } = req.body || {};
  const creditAmt = Number(amount);
  if (!Number.isFinite(creditAmt) || creditAmt === 0) {
    return res.status(400).json({ error: 'সঠিক টাকার পরিমাণ লিখুন।' });
  }
  if (!['wallet_balance', 'topup_wallet_balance'].includes(walletType)) {
    return res.status(400).json({ error: 'সঠিক ওয়ালেট নির্বাচন করুন।' });
  }

  let user: any = null;
  if (/^\d+$/.test(rawParam)) {
    user = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'member'`).get(Number(rawParam));
  }
  if (!user) {
    user = db
      .prepare(`SELECT * FROM users WHERE (firebase_uid = ? OR phone = ?) AND role = 'member'`)
      .get(rawParam, rawParam);
  }
  if (!user) return res.status(404).json({ error: 'সদস্য পাওয়া যায়নি।' });
  const userId = Number(user.id);

  const nowDate = new Date();
  const now = nowDate.toISOString();
  const isDebit = creditAmt < 0;
  const cleanNote = String(note || '').trim() || (creditAmt > 0 ? 'অ্যাডমিন কর্তৃক সরাসরি টাকা যোগ' : 'অ্যাডমিন কর্তৃক ব্যালেন্স কর্তন');
  const txNumber = generateUniqueCode(isDebit ? 'DBT' : 'ADM');
  const notifCat = isDebit ? 'debit_notice' : 'payment';
  let currentVal = 0;
  let nextVal = 0;
  const txState: { notice: ReturnType<typeof buildAdminDebitNotice> | null } = { notice: null };
  let descBn = '';
  let notifTitle = '';
  let notifBody = '';
  let notifId = `notif_${txNumber}`;
  let creditTxError: string | null = null;

  const trx = db.transaction(() => {
    const freshUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as any;
    if (!freshUser) {
      creditTxError = 'সদস্য পাওয়া যায়নি।';
      return;
    }
    currentVal = Math.round(Number(freshUser[walletType] || 0) * 100) / 100;
    if (isDebit && Math.abs(creditAmt) > currentVal) {
      const wLabel = walletType === 'topup_wallet_balance' ? 'টপআপ' : 'ওয়ালেট';
      creditTxError = `সদস্যের ${wLabel} ব্যালেন্সে পর্যাপ্ত টাকা নেই (বর্তমান ব্যালেন্স: ৳${currentVal})।`;
      return;
    }
    nextVal = Math.max(0, Math.round((currentVal + creditAmt) * 100) / 100);
    if (isDebit) {
      const updRes = db
        .prepare(`UPDATE users SET ${walletType} = ? WHERE id = ? AND ${walletType} >= ?`)
        .run(nextVal, userId, Math.abs(creditAmt) - 0.0001);
      if (updRes.changes === 0) {
        const wLabel = walletType === 'topup_wallet_balance' ? 'টপআপ' : 'ওয়ালেট';
        creditTxError = `সদস্যের ${wLabel} ব্যালেন্সে পর্যাপ্ত টাকা নেই।`;
        return;
      }
    } else {
      db.prepare(`UPDATE users SET ${walletType} = ? WHERE id = ?`).run(nextVal, userId);
    }

    const builtNotice = isDebit
      ? buildAdminDebitNotice({
          walletType: walletType as 'wallet_balance' | 'topup_wallet_balance',
          amount: Math.abs(creditAmt),
          beforeBalance: currentVal,
          afterBalance: nextVal,
          now: nowDate,
        })
      : null;
    txState.notice = builtNotice;
    descBn = builtNotice
      ? builtNotice.bodyBn
      : `${cleanNote} (${walletType === 'topup_wallet_balance' ? 'টপ-আপ ওয়ালেট' : 'মূল ওয়ালেট'})`;
    notifTitle = builtNotice ? builtNotice.titleBn : 'অ্যাকাউন্টে টাকা যুক্ত হয়েছে';
    notifBody = builtNotice
      ? builtNotice.bodyBn
      : `অ্যাডমিন আপনার ${walletType === 'topup_wallet_balance' ? 'টপ-আপ ওয়ালেটে' : 'মূল ওয়ালেটে'} ৳${Math.abs(creditAmt)} যোগ করেছেন। (${cleanNote})`;

    db.prepare(
      `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
       VALUES (?, ?, ?, ?, ?, 'completed', ?, ?, ?)`
    ).run(
      txNumber,
      userId,
      isDebit ? 'admin_debit' : 'admin_credit',
      creditAmt,
      nextVal,
      req.authUser!.member_code || 'ADMIN',
      descBn,
      now
    );

    const insNotif = db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, is_read, created_at) VALUES (?, ?, ?, ?, 0, ?)`
    ).run(userId, notifTitle, notifBody, notifCat, now);
    notifId = String(insNotif.lastInsertRowid || notifId);
  });

  trx.immediate();
  const noticeOut = txState.notice;
  if (creditTxError) {
    return res.status(400).json({ error: creditTxError });
  }
  logAdminAudit(req.authUser!.id, req.authUser!.name, isDebit ? 'MEMBER_DIRECT_DEBIT' : 'MEMBER_DIRECT_CREDIT', 'user', user.member_code, {
    walletType,
    amount: creditAmt,
    balanceAfter: nextVal,
    note: cleanNote,
  });

  const updatedUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  const payload = {
    ok: true,
    balanceAfter: nextVal,
    member: updatedUser ? sanitizeUser(updatedUser) : null,
    transaction: {
      tx_number: txNumber,
      type: isDebit ? 'admin_debit' : 'admin_credit',
      amount: creditAmt,
      balance_after: nextVal,
      reference_id: req.authUser!.member_code || 'ADMIN',
      description_bn: descBn,
      created_at: now,
    },
    notification: {
      id: notifId,
      doc_id: `notif_${txNumber}`,
      title_bn: notifTitle,
      body_bn: notifBody,
      category: notifCat,
      requires_ack: isDebit,
      is_read: 0,
      ...(noticeOut
        ? {
            deduct_meta: {
              walletType,
              walletLabel: noticeOut.walletLabel,
              amount: Math.abs(creditAmt),
              beforeBalance: currentVal,
              afterBalance: nextVal,
              dateTimeBn: noticeOut.dateTimeBn,
              txNumber,
            },
          }
        : {}),
      created_at: now,
    },
  };
  saveIdempotencyResponse(`admin_credit_${req.params.id}`, req.authUser!.id, idemKey, 200, payload);
  res.json(payload);
});

app.post('/api/admin/members/:id/status', requireAuth, requireAdmin, requireAdminPermission('members'), (req: AuthenticatedRequest, res) => {
  const userId = Number(req.params.id);
  const { status, reason } = req.body || {};
  if (!['active', 'suspended'].includes(status)) {
    return res.status(400).json({ error: 'সঠিক স্ট্যাটাস নির্বাচন করুন।' });
  }
  if (!reason || String(reason).trim().length < 3) {
    return res.status(400).json({ error: 'স্ট্যাটাস পরিবর্তনের সুনির্দিষ্ট কারণ উল্লেখ করা বাধ্যতামূলক।' });
  }
  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId) as any;
  if (!user) return res.status(404).json({ error: 'সদস্য পাওয়া যায়নি।' });

  const now = new Date().toISOString();
  db.prepare(`UPDATE users SET status = ?, suspension_reason = ? WHERE id = ?`).run(
    status,
    status === 'suspended' ? String(reason).trim() : null,
    userId
  );
  db.prepare(
    `INSERT INTO account_status_history (user_id, previous_status, new_status, reason, changed_by_user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(userId, user.status, status, String(reason).trim(), req.authUser!.id, now);

  logAdminAudit(req.authUser!.id, req.authUser!.name, 'MEMBER_STATUS_CHANGE', 'user', user.member_code, {
    from: user.status,
    to: status,
    reason: String(reason).trim(),
  });

  const updatedUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  res.json({ ok: true, member: updatedUser ? sanitizeUser(updatedUser) : null });
});

app.post('/api/admin/members/:id/unlock-login', requireAuth, requireAdmin, requireAdminPermission('members'), (req: AuthenticatedRequest, res) => {
  const userId = Number(req.params.id);
  const user = db.prepare(`SELECT member_code FROM users WHERE id = ?`).get(userId) as any;
  if (!user) return res.status(404).json({ error: 'সদস্য পাওয়া যায়নি।' });

  db.prepare(
    `UPDATE users SET status = 'active', suspension_reason = NULL, failed_login_attempts = 0, login_cooldown_until = NULL WHERE id = ?`
  ).run(userId);
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'UNLOCK_RECOVER_ACCOUNT', 'user', user.member_code, {});
  const updatedUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  res.json({ ok: true, member: updatedUser ? sanitizeUser(updatedUser) : null });
});

// Admin Permanent Member Deletion with Phone Confirmation (Hard delete: user, balances, orders, transactions completely removed)
app.post('/api/admin/members/:id/delete', requireAuth, requireAdmin, requireAdminPermission('members'), async (req: AuthenticatedRequest, res) => {
  const memberId = decodeURIComponent(String(req.params.id || '')).trim();
  const { confirmPhone } = req.body || {};
  const cleanConfirm = normalizeBdPhone(confirmPhone) || String(confirmPhone || '').trim();
  let targetUser: any = null;
  if (/^\d+$/.test(memberId)) {
    targetUser = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'member'`).get(Number(memberId));
  }
  if (!targetUser) {
    targetUser = db
      .prepare(`SELECT * FROM users WHERE (firebase_uid = ? OR phone = ?) AND role = 'member'`)
      .get(memberId, memberId);
  }
  if (!targetUser) {
    const cleanTargetPhone = normalizeBdPhone(cleanConfirm) || normalizeBdPhone(memberId);
    if (!cleanTargetPhone) {
      return res.status(404).json({ error: 'সদস্য পাওয়া যায়নি।' });
    }
    const deletedRows = db.prepare(`SELECT firebase_uid FROM deleted_members WHERE phone = ?`).all(cleanTargetPhone) as Array<{ firebase_uid?: string | null }>;
    db.prepare(`DELETE FROM deleted_members WHERE phone = ? AND (firebase_uid IS NULL OR firebase_uid = '')`).run(cleanTargetPhone);
    db.prepare(`UPDATE deleted_members SET phone = '' WHERE phone = ?`).run(cleanTargetPhone);
    try { db.prepare(`DELETE FROM otps WHERE phone = ?`).run(cleanTargetPhone); } catch {}
    let fbDeleted: string[] = [];
    for (const r of deletedRows) {
      const fbRes = await deleteFirebaseAuthUsers({ uid: r.firebase_uid || null, phone: cleanTargetPhone }).catch(() => null);
      if (fbRes?.deletedUids?.length) fbDeleted.push(...fbRes.deletedUids);
    }
    if (deletedRows.length === 0) {
      const fbRes = await deleteFirebaseAuthUsers({ phone: cleanTargetPhone }).catch(() => null);
      if (fbRes?.deletedUids?.length) fbDeleted.push(...fbRes.deletedUids);
    }
    return res.json({
      ok: true,
      orphanCleaned: true,
      firebaseAuthDeleted: fbDeleted,
      deletedMember: {
        id: cleanTargetPhone,
        firebase_uid: null,
        phone: cleanTargetPhone,
        referral_code: null,
      },
      message: `নম্বর ${cleanTargetPhone}-এর অবশিষ্ট ডাটা পরিষ্কার করা হয়েছে।`,
    });
  }

  const mPhone = String(targetUser.phone || '').trim();
  if (!cleanConfirm || cleanConfirm !== mPhone) {
    return res.status(400).json({ error: 'সদস্যের সঠিক মোবাইল নম্বর লিখে নিশ্চিত করতে হবে।' });
  }

  const uid = Number(targetUser.id);
  const oldRefCode = String(targetUser.referral_code || '').trim();
  const memberCode = String(targetUser.member_code || '').trim();
  const targetFbUid = targetUser.firebase_uid ? String(targetUser.firebase_uid).trim() : null;
  const targetFbEmail = targetUser.firebase_auth_email ? String(targetUser.firebase_auth_email).trim() : null;

  const deleteTrx = db.transaction(() => {
    // 1. Settle downline referral relationships pointing to this member
    try {
      db.prepare(
        `UPDATE users SET referred_by_user_id = NULL, referred_by_code = NULL
         WHERE referred_by_user_id = ? OR (referred_by_code IS NOT NULL AND UPPER(referred_by_code) = UPPER(?))`
      ).run(uid, oldRefCode);
    } catch {}

    // 2. Clear legacy migration staging
    try {
      db.prepare(`DELETE FROM legacy_migrations WHERE migrated_user_id = ?`).run(uid);
    } catch {}

    // 3. Delete support messages & tickets
    try {
      const tickets = db.prepare(`SELECT id FROM support_tickets WHERE user_id = ? OR guest_phone = ?`).all(uid, mPhone) as any[];
      for (const t of tickets) {
        db.prepare(`DELETE FROM support_messages WHERE ticket_id = ?`).run(t.id);
      }
      db.prepare(`DELETE FROM support_tickets WHERE user_id = ? OR guest_phone = ?`).run(uid, mPhone);
      db.prepare(`DELETE FROM support_recharge_sessions WHERE user_id = ?`).run(uid);
    } catch {}

    // 4. Delete orders and daily ledgers
    try { db.prepare(`DELETE FROM daily_ledgers WHERE user_id = ?`).run(uid); } catch {}
    try { db.prepare(`DELETE FROM orders WHERE user_id = ?`).run(uid); } catch {}

    // 5. Delete financial records and channels: transactions, topup_requests, withdraw_requests, payment_accounts, payment_change_requests
    try { db.prepare(`DELETE FROM transactions WHERE user_id = ?`).run(uid); } catch {}
    try { db.prepare(`DELETE FROM topup_requests WHERE user_id = ?`).run(uid); } catch {}
    try { db.prepare(`DELETE FROM withdraw_requests WHERE user_id = ?`).run(uid); } catch {}
    try { db.prepare(`DELETE FROM payment_accounts WHERE user_id = ?`).run(uid); } catch {}
    try { db.prepare(`DELETE FROM payment_change_requests WHERE user_id = ?`).run(uid); } catch {}

    // 6. Delete claims & bonus records
    try { db.prepare(`DELETE FROM weekly_salary_claims WHERE user_id = ?`).run(uid); } catch {}
    try { db.prepare(`DELETE FROM target_claims WHERE user_id = ?`).run(uid); } catch {}
    try { db.prepare(`DELETE FROM timed_bonus_claims WHERE user_id = ?`).run(uid); } catch {}

    // 7. Delete idempotency keys, OTPs, password reset requests, notifications, status history
    try { db.prepare(`DELETE FROM idempotency_keys WHERE actor_id = ?`).run(uid); } catch {}
    try { db.prepare(`DELETE FROM otps WHERE user_id = ? OR phone = ?`).run(uid, mPhone); } catch {}
    try { db.prepare(`DELETE FROM password_reset_requests WHERE user_id = ?`).run(uid); } catch {}
    try { db.prepare(`DELETE FROM notifications WHERE user_id = ?`).run(uid); } catch {}
    try { db.prepare(`DELETE FROM account_status_history WHERE user_id = ?`).run(uid); } catch {}

    // 8. Clear old phone tombstones so same phone can re-register cleanly, while storing UID-only tombstone if UID exists
    try { db.prepare(`DELETE FROM deleted_members WHERE phone = ?`).run(mPhone); } catch {}
    if (targetFbUid) {
      const deletedAtIso = new Date().toISOString();
      db.prepare(
        `INSERT INTO deleted_members (firebase_uid, phone, member_code, deleted_at)
         VALUES (?, '', ?, ?)`
      ).run(targetFbUid, memberCode || null, deletedAtIso);
    }

    // 9. Permanently DELETE the user row itself from users table (never leave soft-null rows behind)
    db.prepare(`DELETE FROM users WHERE id = ?`).run(uid);
  });
  deleteTrx();

  const fbAuthDel = await deleteFirebaseAuthUsers({
    uid: targetFbUid,
    phone: mPhone,
    extraEmail: targetFbEmail,
  }).catch(() => ({ attempted: false, deletedUids: [] as string[], errors: [] as string[] }));

  logAdminAudit(
    req.authUser!.id,
    req.authUser!.name,
    'PERMANENT_DELETE_MEMBER_ACCOUNT',
    'user',
    memberCode,
    { phone: mPhone, id: uid, firebaseAuthDeleted: fbAuthDel.deletedUids }
  );

  return res.json({
    ok: true,
    firebaseAuthDeleted: fbAuthDel.deletedUids,
    deletedMember: {
      id: targetUser.id,
      firebase_uid: targetFbUid,
      phone: mPhone,
      referral_code: oldRefCode || null,
    },
    message: `সদস্য ${mPhone}-এর নাম, ব্যালেন্স, লেনদেন ও সমস্ত তথ্য চিরতরে ডিলিট করা হয়েছে।`,
  });
});

// Primary Admin Only: Permanently wipe ALL member accounts & member data EXCEPT Admin
app.post('/api/admin/members/wipe-all', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
  if (req.authUser?.role !== 'admin') {
    return res.status(403).json({ error: 'শুধুমাত্র প্রধান অ্যাডমিন সব সদস্য ডিলিট করতে পারবেন।' });
  }
  const { confirmText } = req.body || {};
  if (String(confirmText || '').trim() !== 'DELETE ALL MEMBERS') {
    return res.status(400).json({ error: 'নিশ্চিত করতে হুবহু "DELETE ALL MEMBERS" লিখুন।' });
  }

  const protectedPhone = getSetting('admin_phone', '').trim();
  const protectedUid = getSetting('admin_firebase_uid', '').trim();
  const allMembers = db
    .prepare(`SELECT id, phone, member_code, firebase_uid, firebase_auth_email FROM users WHERE role = 'member'`)
    .all() as any[];

  const toDelete = allMembers.filter((u) => {
    const p = String(u.phone || '').trim();
    const f = String(u.firebase_uid || '').trim();
    if (protectedPhone && p === protectedPhone) return false;
    if (protectedUid && f === protectedUid) return false;
    return true;
  });

  const deletedAtIso = new Date().toISOString();
  const wipeTrx = db.transaction(() => {
    for (const u of toDelete) {
      const uid = Number(u.id);
      const mPhone = String(u.phone || '').trim();
      const fbUid = u.firebase_uid ? String(u.firebase_uid).trim() : null;
      const memberCode = u.member_code ? String(u.member_code).trim() : null;

      try {
        db.prepare(`UPDATE users SET referred_by_user_id = NULL, referred_by_code = NULL WHERE referred_by_user_id = ?`).run(uid);
      } catch {}
      try { db.prepare(`DELETE FROM legacy_migrations WHERE migrated_user_id = ?`).run(uid); } catch {}
      try {
        const tickets = db.prepare(`SELECT id FROM support_tickets WHERE user_id = ? OR guest_phone = ?`).all(uid, mPhone) as any[];
        for (const t of tickets) {
          db.prepare(`DELETE FROM support_messages WHERE ticket_id = ?`).run(t.id);
        }
        db.prepare(`DELETE FROM support_tickets WHERE user_id = ? OR guest_phone = ?`).run(uid, mPhone);
        db.prepare(`DELETE FROM support_recharge_sessions WHERE user_id = ?`).run(uid);
      } catch {}
      for (const tbl of [
        'daily_ledgers', 'orders', 'transactions', 'topup_requests', 'withdraw_requests',
        'payment_accounts', 'payment_change_requests', 'weekly_salary_claims', 'target_claims',
        'timed_bonus_claims', 'password_reset_requests', 'notifications', 'account_status_history',
      ]) {
        try { db.prepare(`DELETE FROM ${tbl} WHERE user_id = ?`).run(uid); } catch {}
      }
      try { db.prepare(`DELETE FROM otps WHERE user_id = ? OR phone = ?`).run(uid, mPhone); } catch {}
      try { db.prepare(`DELETE FROM idempotency_keys WHERE actor_id = ?`).run(uid); } catch {}

      try { db.prepare(`DELETE FROM deleted_members WHERE phone = ?`).run(mPhone); } catch {}
      if (fbUid) {
        db.prepare(
          `INSERT INTO deleted_members (firebase_uid, phone, member_code, deleted_at)
           VALUES (?, '', ?, ?)`
        ).run(fbUid, memberCode, deletedAtIso);
      }

      db.prepare(`DELETE FROM users WHERE id = ?`).run(uid);
    }
    try { db.prepare(`DELETE FROM deleted_members WHERE firebase_uid IS NULL OR firebase_uid = ''`).run(); } catch {}
    try { db.prepare(`UPDATE deleted_members SET phone = ''`).run(); } catch {}
    try { db.prepare(`DELETE FROM used_screenshot_hashes`).run(); } catch {}
  });
  wipeTrx();

  const AUTH_DELETE_CHUNK = 10;
  for (let i = 0; i < toDelete.length; i += AUTH_DELETE_CHUNK) {
    const chunk = toDelete.slice(i, i + AUTH_DELETE_CHUNK);
    await Promise.allSettled(
      chunk.map((u) =>
        deleteFirebaseAuthUsers({
          uid: u.firebase_uid || null,
          phone: u.phone || null,
          extraEmail: u.firebase_auth_email || null,
        })
      )
    );
  }

  logAdminAudit(
    req.authUser!.id,
    req.authUser!.name,
    'WIPE_ALL_MEMBERS_EXCEPT_ADMIN',
    'all_members',
    'bulk_reset',
    { deletedCount: toDelete.length, skippedProtected: allMembers.length - toDelete.length }
  );

  return res.json({
    ok: true,
    deletedCount: toDelete.length,
    message: `অ্যাডমিন বাদে মোট ${toDelete.length} জন সদস্য ও তাদের সমস্ত ডাটা চিরতরে ডিলিট করা হয়েছে।`,
  });
});

// Legacy temporary-password reset requests disabled; Admin issues one-time OTPs directly instead.
app.post('/api/admin/password-resets/:id/decide', requireAuth, requireAdmin, (_req, res) => {
  return res.status(410).json({
    error: 'অস্থায়ী পাসওয়ার্ড পদ্ধতি বন্ধ রয়েছে। অনুগ্রহ করে সদস্যের জন্য একবারের OTP তৈরি করুন।',
  });
});

// Admin Approve/Reject Payment Account Change Requests (§7)
app.post('/api/admin/payment-changes/:id/decide', requireAuth, requireAdmin, requireAdminPermission('payments'), (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const { decision, adminNote } = req.body || {};
  if (!['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ error: 'সঠিক সিদ্ধান্ত দিন।' });
  }
  const row = db.prepare(`SELECT * FROM payment_change_requests WHERE id = ?`).get(id) as any;
  if (!row || row.status !== 'pending_admin') {
    return res.status(400).json({ error: 'আবেদন পাওয়া যায়নি বা ইতিমধ্যে নিষ্পন্ন।' });
  }
  const now = new Date().toISOString();
  if (decision === 'approved') {
    const existing = db
      .prepare(`SELECT id FROM payment_accounts WHERE user_id = ? AND method = ?`)
      .get(row.user_id, row.method) as { id: number } | undefined;

    if (existing) {
      db.prepare(
        `UPDATE payment_accounts
         SET account_holder = ?, account_number = ?, bank_name = ?, branch_name = ?, routing_number = ?, is_primary = 1, verified_via_otp_id = ?, approval_status = 'approved', updated_at = ?
         WHERE id = ?`
      ).run(
        row.account_holder,
        row.account_number,
        row.bank_name,
        row.branch_name,
        row.routing_number,
        row.otp_id,
        now,
        existing.id
      );
    } else {
      db.prepare(`UPDATE payment_accounts SET is_primary = 0 WHERE user_id = ?`).run(row.user_id);
      db.prepare(
        `INSERT INTO payment_accounts (
          user_id, method, account_holder, account_number, bank_name, branch_name, routing_number,
          is_primary, verified_via_otp_id, approval_status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'approved', ?, ?)`
      ).run(
        row.user_id,
        row.method,
        row.account_holder,
        row.account_number,
        row.bank_name,
        row.branch_name,
        row.routing_number,
        row.otp_id,
        now,
        now
      );
    }
  }

  db.prepare(
    `UPDATE payment_change_requests SET status = ?, admin_note = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ?`
  ).run(decision, adminNote || null, req.authUser!.id, now, id);

  logAdminAudit(req.authUser!.id, req.authUser!.name, 'PAYMENT_CHANGE_DECIDE', 'payment_change', row.request_number, {
    decision,
  });
  res.json({ ok: true });
});

// Products CRUD + Delete
app.post('/api/admin/products', requireAuth, requireAdmin, requireAdminPermission('products'), (req: AuthenticatedRequest, res) => {
  const {
    name_bn,
    name_en,
    origin_country,
    category,
    description_bn,
    weight_label,
    price,
    daily_return,
    total_return,
    cycle_days,
    max_per_user,
    invite_bonus,
    upload_bonus,
    tier_b_bonus,
    tier_c_bonus,
    tier_d_bonus,
    b_bonus,
    c_bonus,
    d_bonus,
    logo_badge,
    image_key,
    stock_qty,
    availability_status,
    custom_image_url,
  } = req.body || {};

  if (!name_bn || !name_en || !origin_country || price === undefined) {
    return res.status(400).json({ error: 'বাংলা নাম, ইংরেজি নাম, উৎপত্তির দেশ ও মূল্য আবশ্যক।' });
  }
  const numericPrice = Number(price);
  if (!Number.isFinite(numericPrice) || numericPrice < 1080 || numericPrice > 134000) {
    return res.status(400).json({
      error: 'পণ্যের মূল্য অবশ্যই ৳১,০৮০ থেকে ৳১,৩৪,০০০-এর মধ্যে হতে হবে।',
    });
  }
  if (custom_image_url !== undefined && custom_image_url !== null && !isSafeLogoUrl(String(custom_image_url))) {
    return res.status(400).json({
      error: 'অননুমোদিত ছবির লিংক বা অতিরিক্ত বড় ফাইল।',
    });
  }

  const now = new Date().toISOString();
  const slug =
    String(name_en)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') +
    '-' +
    Date.now().toString().slice(-4);

  const qtyNum = Number(stock_qty ?? 20);
  const avail = qtyNum <= 0 ? 'out_of_stock' : availability_status || 'available';
  const daysNum = Math.max(1, Number(cycle_days || 1));
  const dailyNum = Number(daily_return ?? numericPrice);
  const totalNum =
    total_return !== undefined && total_return !== ''
      ? Number(total_return)
      : Math.round(dailyNum * daysNum * 100) / 100;
  if (
    !Number.isFinite(qtyNum) ||
    qtyNum < 0 ||
    !Number.isFinite(dailyNum) ||
    dailyNum < 0 ||
    !Number.isFinite(totalNum) ||
    totalNum < 0
  ) {
    return res.status(400).json({ error: 'রিটার্ন ও স্টকের পরিমাণ অবশ্যই সঠিক সংখ্যা (০ বা বেশি) হতে হবে।' });
  }
  const maxUserNum = Math.max(1, Number(max_per_user || 5));
  const invBonusNum = Math.max(0, Number(invite_bonus ?? getSetting('referral_bonus_amount', '120')));
  const upBonusNum = Math.max(0, Number(upload_bonus ?? getSetting('product_bonus_amount', '80')));
  const tierBBonusNum = parseOptionalProductBonus(tier_b_bonus !== undefined ? tier_b_bonus : b_bonus);
  const tierCBonusNum = parseOptionalProductBonus(tier_c_bonus !== undefined ? tier_c_bonus : c_bonus);
  const tierDBonusNum = parseOptionalProductBonus(tier_d_bonus !== undefined ? tier_d_bonus : d_bonus);

  const info = db
    .prepare(
      `INSERT INTO products (
        slug, name_bn, name_en, origin_country, category, description_bn, weight_label,
        price, daily_return, total_return, cycle_days, max_per_user, invite_bonus, upload_bonus,
        tier_b_bonus, tier_c_bonus, tier_d_bonus,
        logo_badge, stock_qty, availability_status, image_key,
        custom_image_url, is_active, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 99, ?, ?)`
    )
    .run(
      slug,
      String(name_bn).trim(),
      String(name_en).trim(),
      String(origin_country).trim(),
      String(category || String(name_bn).trim() || 'ফল').trim(),
      String(description_bn || '').trim(),
      String(weight_label || '১ প্যাক').trim(),
      numericPrice,
      dailyNum,
      totalNum,
      daysNum,
      maxUserNum,
      invBonusNum,
      upBonusNum,
      tierBBonusNum,
      tierCBonusNum,
      tierDBonusNum,
      logo_badge ? String(logo_badge).trim() : String(name_bn).trim(),
      qtyNum,
      avail,
      image_key ? String(image_key).trim() : 'custom_fruit',
      custom_image_url ? String(custom_image_url).trim() : null,
      now,
      now
    );

  recomputeProductSortOrders();
  const createdProduct = db.prepare(`SELECT * FROM products WHERE id = ?`).get(info.lastInsertRowid);
  const allProducts = db.prepare(`SELECT * FROM products ORDER BY price ASC, sort_order ASC, id ASC`).all();
  bumpConfigVersion();
  saveConfigSnapshot(req.authUser!.name, `নতুন পণ্য যোগ: ${String(name_bn).trim()}`);
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'PRODUCT_CREATE', 'product', String(info.lastInsertRowid), {
    name_bn,
    price: numericPrice,
    cycle_days: daysNum,
    total_return: totalNum,
    max_per_user: maxUserNum,
    invite_bonus: invBonusNum,
    upload_bonus: upBonusNum,
    tier_b_bonus: tierBBonusNum,
    tier_c_bonus: tierCBonusNum,
    tier_d_bonus: tierDBonusNum,
  });

  res.json({ ok: true, id: info.lastInsertRowid, product: createdProduct, products: allProducts });
});

app.patch('/api/admin/products/:id', requireAuth, requireAdmin, requireAdminPermission('products'), (req: AuthenticatedRequest, res) => {
  const rawParam = decodeURIComponent(String(req.params.id || '')).trim();
  const prod = (
    /^\d+$/.test(rawParam)
      ? db.prepare(`SELECT * FROM products WHERE id = ? OR slug = ?`).get(Number(rawParam), rawParam)
      : db.prepare(`SELECT * FROM products WHERE slug = ?`).get(rawParam)
  ) as any;
  if (!prod) return res.status(404).json({ error: 'পণ্য পাওয়া যায়নি।' });
  const id = Number(prod.id);

  const b = req.body || {};
  if (b.price !== undefined) {
    const nextPrice = Number(b.price);
    if (!Number.isFinite(nextPrice) || nextPrice < 1080 || nextPrice > 134000) {
      return res.status(400).json({
        error: 'পণ্যের মূল্য অবশ্যই ৳১,০৮০ থেকে ৳১,৩৪,০০০-এর মধ্যে হতে হবে।',
      });
    }
  }
  if (b.custom_image_url !== undefined && b.custom_image_url !== null && !isSafeLogoUrl(String(b.custom_image_url))) {
    return res.status(400).json({ error: 'অননুমোদিত ছবির লিংক বা অতিরিক্ত বড় ফাইল।' });
  }
  const now = new Date().toISOString();
  const nextStock = b.stock_qty !== undefined ? Number(b.stock_qty) : prod.stock_qty;
  const nextAvail =
    nextStock <= 0
      ? 'out_of_stock'
      : b.availability_status || (prod.availability_status === 'out_of_stock' ? 'available' : prod.availability_status);

  const nextDays = b.cycle_days !== undefined ? Math.max(1, Number(b.cycle_days)) : Number(prod.cycle_days || 1);
  const nextDaily = b.daily_return !== undefined ? Number(b.daily_return) : Number(prod.daily_return);
  const nextTotal =
    b.total_return !== undefined && b.total_return !== ''
      ? Number(b.total_return)
      : b.daily_return !== undefined || b.cycle_days !== undefined
      ? Math.round(nextDaily * nextDays * 100) / 100
      : Number(prod.total_return || nextDaily * nextDays);
  if (
    !Number.isFinite(nextStock) ||
    nextStock < 0 ||
    !Number.isFinite(nextDaily) ||
    nextDaily < 0 ||
    !Number.isFinite(nextTotal) ||
    nextTotal < 0
  ) {
    return res.status(400).json({ error: 'রিটার্ন ও স্টকের পরিমাণ অবশ্যই সঠিক সংখ্যা (০ বা বেশি) হতে হবে।' });
  }

  const rawTierB = b.tier_b_bonus !== undefined ? b.tier_b_bonus : b.b_bonus;
  const rawTierC = b.tier_c_bonus !== undefined ? b.tier_c_bonus : b.c_bonus;
  const rawTierD = b.tier_d_bonus !== undefined ? b.tier_d_bonus : b.d_bonus;
  const nextTierB = rawTierB !== undefined ? parseOptionalProductBonus(rawTierB) : parseOptionalProductBonus(prod.tier_b_bonus);
  const nextTierC = rawTierC !== undefined ? parseOptionalProductBonus(rawTierC) : parseOptionalProductBonus(prod.tier_c_bonus);
  const nextTierD = rawTierD !== undefined ? parseOptionalProductBonus(rawTierD) : parseOptionalProductBonus(prod.tier_d_bonus);

  const normalizeActive = (raw: unknown): number => {
    if (raw === false || raw === 0) return 0;
    if (raw === true || raw === 1) return 1;
    const s = String(raw ?? '').trim().toLowerCase();
    if (['false', '0', 'inactive', 'disabled', 'off', 'no'].includes(s)) return 0;
    if (['true', '1', 'active', 'enabled', 'on', 'yes'].includes(s)) return 1;
    return raw ? 1 : 0;
  };
  const nextActive =
    b.is_active !== undefined
      ? normalizeActive(b.is_active)
      : b.status !== undefined
      ? normalizeActive(b.status)
      : prod.is_active;

  db.prepare(
    `UPDATE products SET
      name_bn = ?, name_en = ?, origin_country = ?, category = ?, description_bn = ?,
      weight_label = ?, price = ?, daily_return = ?, total_return = ?, cycle_days = ?,
      max_per_user = ?, invite_bonus = ?, upload_bonus = ?,
      tier_b_bonus = ?, tier_c_bonus = ?, tier_d_bonus = ?,
      logo_badge = ?, image_key = ?,
      stock_qty = ?, availability_status = ?, custom_image_url = ?, is_active = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    b.name_bn ?? prod.name_bn,
    b.name_en ?? prod.name_en,
    b.origin_country ?? prod.origin_country,
    b.category ?? prod.category,
    b.description_bn ?? prod.description_bn,
    b.weight_label ?? prod.weight_label,
    b.price !== undefined ? Number(b.price) : prod.price,
    nextDaily,
    nextTotal,
    nextDays,
    b.max_per_user !== undefined ? Math.max(1, Number(b.max_per_user)) : Number(prod.max_per_user || 5),
    b.invite_bonus !== undefined ? Math.max(0, Number(b.invite_bonus)) : Number(prod.invite_bonus || 0),
    b.upload_bonus !== undefined ? Math.max(0, Number(b.upload_bonus)) : Number(prod.upload_bonus || 0),
    nextTierB,
    nextTierC,
    nextTierD,
    b.logo_badge !== undefined ? String(b.logo_badge) : prod.logo_badge,
    b.image_key !== undefined ? String(b.image_key) : prod.image_key,
    nextStock,
    nextAvail,
    b.custom_image_url !== undefined ? b.custom_image_url : prod.custom_image_url,
    nextActive,
    now,
    id
  );

  recomputeProductSortOrders();
  const updatedProduct = db.prepare(`SELECT * FROM products WHERE id = ?`).get(id);
  const allProducts = db.prepare(`SELECT * FROM products ORDER BY price ASC, sort_order ASC, id ASC`).all();
  bumpConfigVersion();
  saveConfigSnapshot(req.authUser!.name, `পণ্য আপডেট: ${(updatedProduct as any)?.name_bn || id}`);
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'PRODUCT_UPDATE', 'product', String(id), b);
  res.json({ ok: true, product: updatedProduct, products: allProducts });
});

app.delete('/api/admin/products/:id', requireAuth, requireAdmin, requireAdminPermission('products'), (req: AuthenticatedRequest, res) => {
  const rawParam = decodeURIComponent(String(req.params.id || '')).trim();
  const prod = (
    /^\d+$/.test(rawParam)
      ? db.prepare(`SELECT * FROM products WHERE id = ? OR slug = ?`).get(Number(rawParam), rawParam)
      : db.prepare(`SELECT * FROM products WHERE slug = ?`).get(rawParam)
  ) as any;
  if (!prod) return res.status(404).json({ error: 'পণ্য পাওয়া যায়নি।' });
  const id = Number(prod.id);

  const orderCount = (
    db.prepare(`SELECT COUNT(*) as c FROM orders WHERE product_id = ?`).get(id) as { c: number }
  ).c;

  if (orderCount > 0) {
    // Preserve historical orders safely by disabling instead of hard deleting!
    db.prepare(`UPDATE products SET is_active = 0, updated_at = ? WHERE id = ?`).run(
      new Date().toISOString(),
      id
    );
  } else {
    db.prepare(`DELETE FROM products WHERE id = ?`).run(id);
  }

  recomputeProductSortOrders();
  const allProducts = db.prepare(`SELECT * FROM products ORDER BY price ASC, sort_order ASC, id ASC`).all();
  bumpConfigVersion();
  saveConfigSnapshot(req.authUser!.name, `পণ্য বন্ধ/অপসারণ: ${prod.name_bn}`);
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'PRODUCT_REMOVE', 'product', String(id), {
    preservedHistoricalOrders: orderCount > 0,
  });
  res.json({ ok: true, deleted: orderCount === 0, productSlug: prod.slug, products: allProducts });
});

// Top-up & Withdraw Verification
app.post('/api/admin/topups/:id/verify', requireAuth, requireAdmin, requireAdminPermission('payments'), (req: AuthenticatedRequest, res) => {
  const rawParam = decodeURIComponent(String(req.params.id || '')).trim();
  const { decision, adminNote } = req.body || {};
  if (!['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ error: 'সঠিক সিদ্ধান্ত দিন।' });
  }
  const topup = (
    /^\d+$/.test(rawParam)
      ? db.prepare(`SELECT * FROM topup_requests WHERE id = ?`).get(Number(rawParam))
      : db.prepare(`SELECT * FROM topup_requests WHERE request_number = ?`).get(rawParam)
  ) as any;
  if (!topup || topup.status !== 'pending') {
    return res.status(400).json({ error: 'টপ-আপ অনুরোধটি ইতিমধ্যে নিষ্পন্ন হয়েছে বা পাওয়া যায়নি।' });
  }
  const id = Number(topup.id);

  const now = new Date().toISOString();
  let alreadyProcessed = false;
  let createdTx: any = null;
  let createdNotif: any = null;
  let updatedMember: any = null;
  const trx = db.transaction(() => {
    const existingTx =
      decision === 'approved'
        ? db
            .prepare(`SELECT id FROM transactions WHERE reference_id = ? AND type = 'topup' AND status = 'approved'`)
            .get(topup.request_number)
        : null;
    if (existingTx) {
      alreadyProcessed = true;
      return;
    }

    const upd = db
      .prepare(
        `UPDATE topup_requests SET status = ?, verified_by = 'ADMIN', admin_note = ?, verified_at = ? WHERE id = ? AND status = 'pending'`
      )
      .run(decision, decision === 'approved' ? 'Success' : adminNote || null, now, id);

    if (upd.changes === 0) {
      alreadyProcessed = true;
      return;
    }

    if (decision === 'approved') {
      const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(topup.user_id) as any;
      const newTopupBal =
        Math.round((Number(user.topup_wallet_balance) + Number(topup.amount)) * 100) / 100;
      db.prepare(`UPDATE users SET topup_wallet_balance = ? WHERE id = ?`).run(newTopupBal, user.id);

      const txNum = generateUniqueCode('TOP');
      const descBn = `টপ-আপ অনুমোদিত (${String(topup.channel || 'bkash').toUpperCase()} TrxID: ${topup.trx_id})`;
      db.prepare(
        `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
         VALUES (?, ?, 'topup', ?, ?, 'approved', ?, ?, ?)`
      ).run(
        txNum,
        user.id,
        topup.amount,
        newTopupBal,
        topup.request_number,
        descBn,
        now
      );

      createdTx = {
        tx_number: txNum,
        type: 'topup',
        amount: Number(topup.amount),
        balance_after: newTopupBal,
        status: 'approved',
        reference_id: topup.request_number,
        description_bn: descBn,
        created_at: now,
      };

      const notifTitle = 'টপ-আপ অনুমোদিত হয়েছে';
      const notifBody = `আপনার ৳${topup.amount} টপ-আপ (TrxID: ${topup.trx_id}) সফলভাবে অনুমোদিত ও ব্যালেন্সে যুক্ত হয়েছে।`;
      db.prepare(
        `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at) VALUES (?, ?, ?, 'payment', ?)`
      ).run(user.id, notifTitle, notifBody, now);
      createdNotif = { title_bn: notifTitle, body_bn: notifBody };
      updatedMember = db.prepare(`SELECT * FROM users WHERE id = ?`).get(user.id);
    } else {
      const screenshotSha =
        typeof topup.screenshot_url === 'string' && topup.screenshot_url.trim()
          ? crypto.createHash('sha256').update(topup.screenshot_url.trim()).digest('hex')
          : '';
      if (screenshotSha) {
        db.prepare(`DELETE FROM used_screenshot_hashes WHERE sha256 = ?`).run(screenshotSha);
      }
      if (topup.trx_id) {
        db.prepare(`DELETE FROM used_screenshot_hashes WHERE user_id = ? AND LOWER(trx_id) = LOWER(?)`).run(
          topup.user_id,
          String(topup.trx_id).trim()
        );
      }
      const notifTitle = 'টপ-আপ বাতিল হয়েছে';
      const notifBody = `আপনার ৳${topup.amount} টপ-আপ অনুরোধটি বাতিল হয়েছে। কারণ: ${adminNote || 'তথ্য অসামঞ্জস্যপূর্ণ'}`;
      db.prepare(
        `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at) VALUES (?, ?, ?, 'payment', ?)`
      ).run(topup.user_id, notifTitle, notifBody, now);
      createdNotif = { title_bn: notifTitle, body_bn: notifBody };
      updatedMember = db.prepare(`SELECT * FROM users WHERE id = ?`).get(topup.user_id);
    }
  });

  try {
    trx();
  } catch (err: any) {
    logSystemError('server', 'admin_topup_verify', {
      userId: req.authUser?.id,
      message: err?.message || 'Topup verification failed',
      severity: 'critical',
      extra: { topupId: id, decision },
    });
    throw err;
  }
  if (alreadyProcessed) {
    return res.status(400).json({ error: 'টপ-আপ অনুরোধটি ইতিমধ্যে নিষ্পন্ন হয়েছে।' });
  }
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'TOPUP_VERIFY', 'topup', topup.request_number, {
    decision,
    adminNote,
  });
  const updatedTopup = db.prepare(`SELECT * FROM topup_requests WHERE id = ?`).get(id);
  res.json({
    ok: true,
    topup: updatedTopup,
    member: updatedMember ? sanitizeUser(updatedMember) : null,
    transaction: createdTx,
    notification: createdNotif,
  });
});

app.post('/api/admin/withdrawals/:id/verify', requireAuth, requireAdmin, requireAdminPermission('payments'), (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const { decision, adminNote } = req.body || {};
  if (!['approved', 'rejected'].includes(decision)) {
    return res.status(400).json({ error: 'সঠিক সিদ্ধান্ত দিন।' });
  }

  const now = new Date().toISOString();
  let processedRow: any = null;
  let alreadyProcessed = false;
  let refundTx: any = null;
  let createdNotif: any = null;

  const trx = db.transaction(() => {
    const w = db.prepare(`SELECT * FROM withdraw_requests WHERE id = ?`).get(id) as any;
    if (!w) {
      return;
    }

    // Atomic single-winner lock: ONLY a row still in 'pending' state can transition once!
    const upd = db
      .prepare(
        `UPDATE withdraw_requests
         SET status = ?, admin_note = ?, processed_at = ?
         WHERE id = ? AND status = 'pending'`
      )
      .run(decision, adminNote || null, now, id);

    if (upd.changes === 0) {
      alreadyProcessed = true;
      return;
    }

    processedRow = w;

    db.prepare(`UPDATE transactions SET status = ? WHERE reference_id = ? AND type = 'withdraw'`).run(
      decision === 'approved' ? 'completed' : 'rejected',
      w.request_number
    );

    // IMPORTANT: When Admin APPROVES a withdrawal, wallet was already deducted on submit — NEVER add back!
    // Only when Admin REJECTS a pending withdrawal once, refund the deducted amount to wallet_balance.
    if (decision === 'rejected') {
      const existingRefundTx = db
        .prepare(`SELECT id FROM transactions WHERE reference_id = ? AND type = 'withdraw_refund'`)
        .get(w.request_number);
      if (!existingRefundTx) {
        db.prepare(`UPDATE users SET wallet_balance = ROUND(wallet_balance + ?, 2) WHERE id = ?`).run(
          Number(w.amount),
          w.user_id
        );
        const userAfter = db.prepare(`SELECT wallet_balance FROM users WHERE id = ?`).get(w.user_id) as { wallet_balance: number };
        const rfdTxNum = generateUniqueCode('RFD');
        const rfdDesc = `প্রত্যাহার ফেরত (${w.request_number})`;
        db.prepare(
          `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
           VALUES (?, ?, 'withdraw_refund', ?, ?, 'completed', ?, ?, ?)`
        ).run(
          rfdTxNum,
          w.user_id,
          w.amount,
          userAfter.wallet_balance,
          w.request_number,
          rfdDesc,
          now
        );
        refundTx = {
          tx_number: rfdTxNum,
          amount: Number(w.amount),
          balance_after: userAfter.wallet_balance,
          reference_id: w.request_number,
          description_bn: rfdDesc,
          created_at: now,
        };
      }
    }

    const notifTitle = decision === 'approved' ? 'প্রত্যাহার অনুমোদিত' : 'প্রত্যাহার ফেরত হয়েছে';
    const notifBody =
      decision === 'approved'
        ? `আপনার ৳${w.net_amount} প্রত্যাহার অনুরোধটি অনুমোদিত ও প্রেরিত হয়েছে।`
        : `আপনার ৳${w.amount} প্রত্যাহার অনুরোধ বাতিল হওয়ায় অর্থ ওয়ালেটে ফেরত এসেছে।`;
    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at) VALUES (?, ?, ?, 'payment', ?)`
    ).run(w.user_id, notifTitle, notifBody, now);
    createdNotif = { title_bn: notifTitle, body_bn: notifBody };
  });

  try {
    trx();
  } catch (err: any) {
    logSystemError('server', 'admin_withdraw_verify', {
      userId: req.authUser?.id,
      message: err?.message || 'Withdraw verification failed',
      severity: 'critical',
      extra: { withdrawId: id, decision },
    });
    throw err;
  }

  if (alreadyProcessed) {
    return res.status(409).json({
      error: 'এই প্রত্যাহার অনুরোধটি ইতিমধ্যে প্রক্রিয়াকরণ করা হয়েছে। একই অনুরোধ একাধিকবার প্রসেস করা যাবে না।',
    });
  }
  if (!processedRow) {
    return res.status(404).json({ error: 'প্রত্যাহার অনুরোধটি পাওয়া যায়নি।' });
  }

  logAdminAudit(req.authUser!.id, req.authUser!.name, 'WITHDRAW_VERIFY', 'withdraw', processedRow.request_number, {
    decision,
    adminNote,
  });
  const updatedWithdraw = db.prepare(`SELECT * FROM withdraw_requests WHERE id = ?`).get(id);
  const updatedMember = db.prepare(`SELECT * FROM users WHERE id = ?`).get(processedRow.user_id);
  res.json({
    ok: true,
    withdrawal: updatedWithdraw,
    member: updatedMember ? sanitizeUser(updatedMember) : null,
    refundTransaction: refundTx,
    notification: createdNotif,
  });
});

app.post('/api/admin/orders/:id/cancel-refund', requireAuth, requireAdmin, requireAdminPermission('orders'), (req: AuthenticatedRequest, res) => {
  const ordId = Number(req.params.id);
  const { reason } = req.body || {};
  const ord = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(ordId) as any;
  if (!ord || ['cancelled', 'refunded'].includes(ord.status)) {
    return res.status(400).json({ error: 'অর্ডারটি বাতিল/ফেরতযোগ্য নয়।' });
  }

  const now = new Date().toISOString();
  let alreadyRefunded = false;
  const trx = db.transaction(() => {
    // Atomic single-winner lock: prevents double-refund on concurrent admin clicks
    const updOrd = db
      .prepare(
        `UPDATE orders
         SET status = 'refunded', notes = ?
         WHERE id = ? AND status NOT IN ('cancelled', 'refunded')`
      )
      .run(reason || 'অ্যাডমিন কর্তৃক বাতিল ও সমন্বয়', ordId);
    if (updOrd.changes === 0) {
      alreadyRefunded = true;
      return;
    }

    const freshOrd = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(ordId) as any;
    const existingAdj = db
      .prepare(`SELECT id FROM transactions WHERE reference_id = ? AND type = 'bonus_adjustment' LIMIT 1`)
      .get(freshOrd.order_number);
    if (existingAdj) {
      alreadyRefunded = true;
      return;
    }

    const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(freshOrd.user_id) as any;
    const bonusToAdjust = Number(freshOrd.product_bonus_amount || 0);
    const refundAmount = Number(freshOrd.total_amount);
    const remainingDays = Math.max(0, Number(freshOrd.total_days || 1) - Number(freshOrd.days_claimed || 0));
    const remainingPending = Math.round(Number(freshOrd.daily_payout_amount || 0) * remainingDays * 100) / 100;
    const netRefundToTopupWallet = Math.max(0, Math.round((refundAmount - bonusToAdjust) * 100) / 100);

    // Refund order principal to topup_wallet_balance (purchase wallet) so bonus/principal cannot bypass withdrawal rules
    const newTopupWallet = Math.round((Number(user.topup_wallet_balance) + netRefundToTopupWallet) * 100) / 100;
    const newPending = Math.max(0, Math.round((Number(user.pending_amount) - remainingPending) * 100) / 100);
    const newProdBonusTotal = Math.max(
      0,
      Math.round((Number(user.product_bonus_total) - bonusToAdjust) * 100) / 100
    );

    db.prepare(
      `UPDATE users SET topup_wallet_balance = ?, pending_amount = ?, product_bonus_total = ? WHERE id = ?`
    ).run(newTopupWallet, newPending, newProdBonusTotal, user.id);

    // Restore product stock atomically on order cancel/refund
    const restoreQty = Math.max(0, Math.floor(Number(freshOrd.quantity || 1)));
    if (restoreQty > 0 && freshOrd.product_id) {
      db.prepare(
        `UPDATE products
         SET stock_qty = stock_qty + ?,
             availability_status = CASE WHEN availability_status = 'out_of_stock' AND (stock_qty + ?) > 0 THEN 'available' ELSE availability_status END,
             updated_at = ?
         WHERE id = ?`
      ).run(restoreQty, restoreQty, now, freshOrd.product_id);
    }

    db.prepare(
      `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
       VALUES (?, ?, 'bonus_adjustment', ?, ?, 'adjusted', ?, ?, ?)`
    ).run(
      generateUniqueCode('ADJ'),
      user.id,
      netRefundToTopupWallet,
      newTopupWallet,
      freshOrd.order_number,
      `অর্ডার #${freshOrd.order_number} ফেরত (টপ-আপ ওয়ালেটে ৳${netRefundToTopupWallet}, বাকি ${remainingDays} দিনের pending ৳${remainingPending} বাদ, বোনাস সমন্বয় ৳${bonusToAdjust}, স্টক ফেরত ${restoreQty})`,
      now
    );
  });

  trx.immediate();
  if (alreadyRefunded) {
    return res.status(409).json({ error: 'এই অর্ডারটি ইতিমধ্যে বাতিল/ফেরত দেওয়া হয়েছে।' });
  }
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'ORDER_REFUND_ADJUST', 'order', ord.order_number, {
    reason,
  });
  const updatedOrder = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(ordId);
  const updatedMember = db.prepare(`SELECT * FROM users WHERE id = ?`).get(ord.user_id);
  res.json({
    ok: true,
    order: updatedOrder,
    member: updatedMember ? sanitizeUser(updatedMember) : null,
  });
});

app.post('/api/admin/orders/:id/advance-window', requireAuth, requireAdmin, requireAdminPermission('orders'), (req: AuthenticatedRequest, res) => {
  const ordId = Number(req.params.id);
  const ord = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(ordId) as any;
  if (!ord || ord.status !== 'waiting_24h') {
    return res.status(400).json({ error: 'শুধুমাত্র প্রথম ২৪ ঘণ্টার অপেক্ষমাণ অর্ডার এগিয়ে নেওয়া যায়।' });
  }
  const pastIso = new Date(Date.now() - 1000).toISOString();
  const secondEndsIso = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  db.prepare(`UPDATE orders SET first_24h_ends_at = ?, second_24h_ends_at = ? WHERE id = ?`).run(
    pastIso,
    secondEndsIso,
    ordId
  );
  evaluateOrderWindows(ord.user_id);

  logAdminAudit(req.authUser!.id, req.authUser!.name, 'ORDER_WINDOW_ADVANCE', 'order', ord.order_number, {});
  const updatedOrder = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(ordId);
  res.json({ ok: true, order: updatedOrder });
});

app.patch('/api/admin/orders/:id', requireAuth, requireAdmin, requireAdminPermission('orders'), (req: AuthenticatedRequest, res) => {
  const ordId = Number(req.params.id);
  const { status, daily_payout_amount, total_days, notes } = req.body || {};
  const allowedStatuses = ['waiting_24h', 'claim_window_open', 'paused', 'completed'];
  if (status !== undefined) {
    if (String(status) === 'cancelled' || String(status) === 'refunded') {
      return res.status(400).json({
        error: 'অর্ডার বাতিল বা রিফান্ড করতে "বাতিল ও রিফান্ড" বাটন ব্যবহার করুন, যাতে স্টক ও pending_amount সঠিকভাবে সমন্বয় হয়।',
      });
    }
    if (!allowedStatuses.includes(String(status))) {
      return res.status(400).json({ error: 'সঠিক অর্ডার অবস্থা নির্বাচন করুন।' });
    }
  }

  let errCode = 0;
  let errMsg = '';
  let orderNumber = '';
  let appliedMeta: Record<string, any> = {};
  let userId = 0;

  const editTrx = db.transaction(() => {
    const ord = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(ordId) as any;
    if (!ord) {
      errCode = 404;
      errMsg = 'অর্ডারটি পাওয়া যায়নি।';
      return;
    }
    if (ord.status === 'refunded' || ord.status === 'cancelled') {
      errCode = 409;
      errMsg = 'বাতিল বা রিফান্ড হওয়া অর্ডার আর পরিবর্তন বা পুনরায় চালু করা যাবে না।';
      return;
    }

    const claimedDays = Math.max(0, Number(ord.days_claimed || 0));
    const oldTotalDays = Math.max(0, Number(ord.total_days || 1));
    const oldDaily = Number(ord.daily_payout_amount || 0);
    const oldRemainingPending = Math.round(oldDaily * Math.max(0, oldTotalDays - claimedDays) * 100) / 100;

    const nextStatus = status !== undefined ? String(status) : ord.status;
    const nextDaily =
      daily_payout_amount !== undefined && Number.isFinite(Number(daily_payout_amount)) && Number(daily_payout_amount) >= 0
        ? Math.round(Number(daily_payout_amount) * 100) / 100
        : oldDaily;
    const nextDays =
      total_days !== undefined && Number.isFinite(Number(total_days)) && Number(total_days) >= 1
        ? Math.max(Math.max(1, claimedDays), Math.floor(Number(total_days)))
        : oldTotalDays;
    const nextNotes = notes !== undefined ? String(notes).trim() : ord.notes;

    const newRemainingPending =
      nextStatus === 'completed'
        ? 0
        : Math.round(nextDaily * Math.max(0, nextDays - claimedDays) * 100) / 100;
    const pendingDelta = Math.round((newRemainingPending - oldRemainingPending) * 100) / 100;

    db.prepare(
      `UPDATE orders SET status = ?, daily_payout_amount = ?, total_days = ?, notes = ? WHERE id = ?`
    ).run(nextStatus, nextDaily, nextDays, nextNotes, ordId);

    if (Math.abs(pendingDelta) > 0.001) {
      const mem = db.prepare(`SELECT pending_amount FROM users WHERE id = ?`).get(ord.user_id) as { pending_amount: number } | undefined;
      const nextUserPending = Math.max(0, Math.round((Number(mem?.pending_amount || 0) + pendingDelta) * 100) / 100);
      db.prepare(`UPDATE users SET pending_amount = ? WHERE id = ?`).run(nextUserPending, ord.user_id);
    }

    orderNumber = ord.order_number;
    userId = ord.user_id;
    appliedMeta = {
      status: nextStatus,
      daily_payout_amount: nextDaily,
      total_days: nextDays,
      pending_delta: pendingDelta,
      notes: nextNotes,
    };
  });

  editTrx.immediate();
  if (errCode) {
    return res.status(errCode).json({ error: errMsg });
  }

  logAdminAudit(req.authUser!.id, req.authUser!.name, 'ORDER_ADMIN_EDIT', 'order', orderNumber, appliedMeta);
  const updatedOrder = db.prepare(`SELECT * FROM orders WHERE id = ?`).get(ordId);
  const updatedMember = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  res.json({
    ok: true,
    order: updatedOrder,
    member: updatedMember ? sanitizeUser(updatedMember) : null,
  });
});

app.post(
  '/api/admin/payment-channels',
  requireAuth,
  requireAdmin,
  requireAdminPermission('settings'),
  (req: AuthenticatedRequest, res) => {
    const { channel, action, id, number, label, account_type, enabled, isPrimary, mode, entries } = req.body || {};
    if (!['bkash', 'nagad'].includes(channel)) {
      return res.status(400).json({ error: 'শুধুমাত্র bKash অথবা Nagad চ্যানেল নির্বাচন করুন।' });
    }
    const ch = channel as 'bkash' | 'nagad';
    const current = getChannelMerchantConfig(ch);

    if (action === 'toggle_channel') {
      const nextVal = enabled ? 'true' : 'false';
      setSetting(`${ch}_enabled`, nextVal);
      bumpConfigVersion();
      saveConfigSnapshot(req.authUser!.name, `${ch.toUpperCase()} চ্যানেল ${enabled ? 'চালু' : 'বন্ধ'}`);
      logAdminAudit(req.authUser!.id, req.authUser!.name, 'PAYMENT_CHANNEL_TOGGLE', 'payment_channel', ch, {
        enabled: Boolean(enabled),
      });
      return res.json({
        ok: true,
        entries: getChannelMerchantConfig(ch),
        settings: sanitizeAdminSettings(getAllSettings()),
      });
    }

    if (action === 'set_mode') {
      const nextMode = mode === 'primary' ? 'primary' : 'rotate';
      setSetting(`${ch}_selection_mode`, nextMode);
      bumpConfigVersion();
      saveConfigSnapshot(req.authUser!.name, `${ch.toUpperCase()} নম্বর নির্বাচন পদ্ধতি (${nextMode})`);
      logAdminAudit(req.authUser!.id, req.authUser!.name, 'PAYMENT_CHANNEL_MODE', 'payment_channel', ch, {
        mode: nextMode,
      });
      return res.json({
        ok: true,
        entries: getChannelMerchantConfig(ch),
        settings: sanitizeAdminSettings(getAllSettings()),
      });
    }

    if (action === 'add_number') {
      const cleanNum = normalizeMerchantWalletNumber(number);
      if (!cleanNum) {
        return res.status(400).json({ error: 'সঠিক ১১ সংখ্যার মোবাইল বা বৈধ মার্চেন্ট নম্বর দিন।' });
      }
      if (current.some((e) => e.number === cleanNum)) {
        return res.status(409).json({ error: 'এই নম্বরটি ইতিমধ্যে তালিকায় রয়েছে।' });
      }
      const nextEntry: MerchantEntry = {
        id: `${ch}-${crypto.randomBytes(4).toString('hex')}`,
        number: cleanNum,
        label: String(label || '').trim(),
        account_type: normalizeMerchantAccountType(account_type),
        enabled: enabled !== false,
        isPrimary: Boolean(isPrimary) || current.length === 0,
      };
      const updated: MerchantEntry[] = nextEntry.isPrimary
        ? [...current.map((e) => ({ ...e, isPrimary: false })), nextEntry]
        : [...current, nextEntry];
      saveChannelMerchantConfig(ch, updated);
      bumpConfigVersion();
      saveConfigSnapshot(req.authUser!.name, `${ch.toUpperCase()} নম্বর যোগ (${cleanNum})`);
      logAdminAudit(req.authUser!.id, req.authUser!.name, 'PAYMENT_NUMBER_ADD', 'payment_channel', ch, {
        number: cleanNum,
        label: nextEntry.label,
        account_type: nextEntry.account_type,
        enabled: nextEntry.enabled,
      });
      return res.json({
        ok: true,
        entries: getChannelMerchantConfig(ch),
        settings: sanitizeAdminSettings(getAllSettings()),
      });
    }

    if (action === 'edit_number') {
      const idx = current.findIndex((e) => e.id === String(id || ''));
      if (idx === -1) {
        return res.status(404).json({ error: 'নম্বরটি খুঁজে পাওয়া যায়নি।' });
      }
      const nextNum = number !== undefined ? normalizeMerchantWalletNumber(number) : current[idx].number;
      if (!nextNum) {
        return res.status(400).json({ error: 'সঠিক ১১ সংখ্যার মোবাইল বা বৈধ মার্চেন্ট নম্বর দিন।' });
      }
      if (current.some((e, i) => i !== idx && e.number === nextNum)) {
        return res.status(409).json({ error: 'এই নম্বরটি ইতিমধ্যে অন্য এন্ট্রিতে রয়েছে।' });
      }
      const makePrimary = isPrimary !== undefined ? Boolean(isPrimary) : Boolean(current[idx].isPrimary);
      const updated = current.map((e, i) => {
        if (i === idx) {
          return {
            ...e,
            number: nextNum,
            label: label !== undefined ? String(label).trim() : e.label,
            account_type:
              account_type !== undefined
                ? normalizeMerchantAccountType(account_type)
                : normalizeMerchantAccountType(e.account_type),
            enabled: enabled !== undefined ? Boolean(enabled) : e.enabled,
            isPrimary: makePrimary,
          };
        }
        return makePrimary ? { ...e, isPrimary: false } : e;
      });
      saveChannelMerchantConfig(ch, updated);
      bumpConfigVersion();
      saveConfigSnapshot(req.authUser!.name, `${ch.toUpperCase()} নম্বর পরিবর্তন (${nextNum})`);
      logAdminAudit(req.authUser!.id, req.authUser!.name, 'PAYMENT_NUMBER_EDIT', 'payment_channel', ch, {
        id,
        from: current[idx].number,
        to: nextNum,
      });
      return res.json({
        ok: true,
        entries: getChannelMerchantConfig(ch),
        settings: sanitizeAdminSettings(getAllSettings()),
      });
    }

    if (action === 'set_account_type') {
      const idx = current.findIndex((e) => e.id === String(id || ''));
      if (idx === -1) {
        return res.status(404).json({ error: 'নম্বরটি খুঁজে পাওয়া যায়নি।' });
      }
      const nextType = normalizeMerchantAccountType(account_type);
      const updated = current.map((e, i) => (i === idx ? { ...e, account_type: nextType } : e));
      saveChannelMerchantConfig(ch, updated);
      bumpConfigVersion();
      saveConfigSnapshot(req.authUser!.name, `${ch.toUpperCase()} নম্বর ধরন (${nextType})`);
      logAdminAudit(req.authUser!.id, req.authUser!.name, 'PAYMENT_NUMBER_TYPE', 'payment_channel', ch, {
        number: current[idx].number,
        account_type: nextType,
      });
      return res.json({
        ok: true,
        entries: getChannelMerchantConfig(ch),
        settings: sanitizeAdminSettings(getAllSettings()),
      });
    }

    if (action === 'toggle_number') {
      const idx = current.findIndex((e) => e.id === String(id || ''));
      if (idx === -1) {
        return res.status(404).json({ error: 'নম্বরটি খুঁজে পাওয়া যায়নি।' });
      }
      const nextEnabled = Boolean(enabled);
      const updated = current.map((e, i) => (i === idx ? { ...e, enabled: nextEnabled } : e));
      saveChannelMerchantConfig(ch, updated);
      bumpConfigVersion();
      saveConfigSnapshot(req.authUser!.name, `${ch.toUpperCase()} নম্বর টগল (${current[idx].number})`);
      logAdminAudit(req.authUser!.id, req.authUser!.name, 'PAYMENT_NUMBER_TOGGLE', 'payment_channel', ch, {
        number: current[idx].number,
        enabled: nextEnabled,
      });
      return res.json({
        ok: true,
        entries: getChannelMerchantConfig(ch),
        settings: sanitizeAdminSettings(getAllSettings()),
      });
    }

    if (action === 'set_primary') {
      const target = current.find((e) => e.id === String(id || ''));
      if (!target) {
        return res.status(404).json({ error: 'নম্বরটি খুঁজে পাওয়া যায়নি।' });
      }
      const updated = current.map((e) => ({
        ...e,
        enabled: e.id === target.id ? true : e.enabled,
        isPrimary: e.id === target.id,
      }));
      saveChannelMerchantConfig(ch, updated);
      bumpConfigVersion();
      saveConfigSnapshot(req.authUser!.name, `${ch.toUpperCase()} প্রাইমারি নির্ধারণ (${target.number})`);
      logAdminAudit(req.authUser!.id, req.authUser!.name, 'PAYMENT_NUMBER_SET_PRIMARY', 'payment_channel', ch, {
        number: target.number,
      });
      return res.json({
        ok: true,
        entries: getChannelMerchantConfig(ch),
        settings: sanitizeAdminSettings(getAllSettings()),
      });
    }

    if (action === 'delete_number') {
      const target = current.find((e) => e.id === String(id || ''));
      if (!target) {
        return res.status(404).json({ error: 'নম্বরটি খুঁজে পাওয়া যায়নি।' });
      }
      const updated = current.filter((e) => e.id !== target.id);
      saveChannelMerchantConfig(ch, updated);
      bumpConfigVersion();
      saveConfigSnapshot(req.authUser!.name, `${ch.toUpperCase()} নম্বর অপসারণ (${target.number})`);
      logAdminAudit(req.authUser!.id, req.authUser!.name, 'PAYMENT_NUMBER_DELETE', 'payment_channel', ch, {
        deletedNumber: target.number,
      });
      return res.json({
        ok: true,
        entries: getChannelMerchantConfig(ch),
        settings: sanitizeAdminSettings(getAllSettings()),
      });
    }

    if (action === 'bulk_save' && Array.isArray(entries)) {
      if (enabled !== undefined) setSetting(`${ch}_enabled`, enabled ? 'true' : 'false');
      if (mode !== undefined) setSetting(`${ch}_selection_mode`, mode === 'primary' ? 'primary' : 'rotate');
      const normalized: MerchantEntry[] = [];
      for (const item of entries) {
        const num = normalizeMerchantWalletNumber(item?.number);
        if (!num) continue;
        normalized.push({
          id: String(item?.id || `${ch}-${crypto.randomBytes(4).toString('hex')}`),
          number: num,
          label: String(item?.label || '').trim(),
          account_type: normalizeMerchantAccountType(item?.account_type),
          enabled: item?.enabled !== false,
          isPrimary: Boolean(item?.isPrimary),
        });
      }
      saveChannelMerchantConfig(ch, normalized);
      bumpConfigVersion();
      saveConfigSnapshot(req.authUser!.name, `${ch.toUpperCase()} বাল্ক পেমেন্ট নম্বর আপডেট`);
      logAdminAudit(req.authUser!.id, req.authUser!.name, 'PAYMENT_CHANNEL_BULK_SAVE', 'payment_channel', ch, {
        count: normalized.length,
        activeCount: normalized.filter((e) => e.enabled).length,
      });
      return res.json({
        ok: true,
        entries: getChannelMerchantConfig(ch),
        settings: sanitizeAdminSettings(getAllSettings()),
      });
    }

    return res.status(400).json({ error: 'অবৈধ পেমেন্ট চ্যানেল অ্যাকশন।' });
  }
);

app.post('/api/admin/settings', requireAuth, requireAdmin, requireAdminPermission('settings'), (req: AuthenticatedRequest, res) => {
  console.log(`[Express /api/admin/settings] Processing update by ${req.authUser?.name || 'unknown'} (phone: ${req.authUser?.phone})`);
  const allowedKeys = [
    'referral_bonus_amount',
    'product_bonus_amount',
    'login_bonus_enabled',
    'login_bonus_amount',
    'withdraw_fee_percent',
    'withdraw_time_label',
    'min_withdraw',
    'max_withdraw',
    'min_topup',
    'first_window_hours',
    'second_window_hours',
    'missed_window_policy',
    'bkash_merchant',
    'nagad_merchant',
    'bkash_merchants_list',
    'nagad_merchants_list',
    'bkash_merchants_config',
    'nagad_merchants_config',
    'bkash_enabled',
    'nagad_enabled',
    'bkash_selection_mode',
    'nagad_selection_mode',
    'topup_enabled',
    'withdraw_enabled',
    'orders_enabled',
    'registration_enabled',
    'referral_bonus_enabled',
    'weekly_salary_enabled',
    'live_support_enabled',
    'maintenance_mode',
    'maintenance_message',
    'otp_require_admin_approval',
    'password_reset_require_admin',
    'ai_enabled',
    'ai_custom_instructions',
    'support_quick_topics',
    'product_group_names',
    'ai_referral_code_share_enabled',
    'agent_referral_code_share_enabled',
    'app_announcement',
    'admin_referral_code',
    'site_base_url',
    'app_download_link',
    'telegram_enabled',
    'telegram_group_link',
    'custom_logo_url',
    'referral_tier_b_percent',
    'referral_tier_c_percent',
    'referral_tier_d_percent',
    'referral_tier_b_amount',
    'referral_tier_c_amount',
    'referral_tier_d_amount',
    'referral_min_product_price',
    'referral_require_referrer_product',
    'referral_referrer_min_product_price',
    'referral_bonus_basis',
    'support_agent_wait_seconds',
    'target_days',
    'target_recharge_amount',
    'target_bonus_amount',
    'apk_version',
    'apk_version_code',
    'apk_download_enabled',
    'apk_disable_reason',
    'apk_disable_logo',
  ];

  if (req.body.app_download_link !== undefined) {
    const cleanUrl = String(req.body.app_download_link || '').trim();
    if (cleanUrl && !/^https?:\/\/\S+$/i.test(cleanUrl)) {
      return res.status(400).json({ error: 'সঠিক অ্যাপ ডাউনলোড লিংক দিন (https:// বা http:// দিয়ে শুরু হতে হবে)।' });
    }
    req.body.app_download_link = cleanUrl.slice(0, 500);
  }
  if (req.body.telegram_enabled !== undefined) {
    const rawEnabled = String(req.body.telegram_enabled ?? 'false').trim().toLowerCase();
    req.body.telegram_enabled =
      rawEnabled === 'true' || rawEnabled === '1' || rawEnabled === 'on' || rawEnabled === 'yes'
        ? 'true'
        : 'false';
  }
  if (req.body.telegram_group_link !== undefined) {
    const rawUrl = String(req.body.telegram_group_link || '').trim();
    const cleanUrl = normalizeTelegramUrl(rawUrl);
    if (rawUrl && !cleanUrl) {
      return res.status(400).json({ error: 'সঠিক টেলিগ্রাম গ্রুপ লিংক দিন (https://t.me/... বা @username)।' });
    }
    req.body.telegram_group_link = cleanUrl.slice(0, 500);
  }
  if (req.body.apk_version !== undefined) {
    const cleanVer = String(req.body.apk_version || '').trim();
    if (!cleanVer || cleanVer.length > 32) {
      return res.status(400).json({ error: 'সঠিক APK ভার্সন নম্বর লিখুন (যেমন 1.7)।' });
    }
    req.body.apk_version = cleanVer;
  }
  if (req.body.apk_version_code !== undefined) {
    const rawCode = String(req.body.apk_version_code || '').trim();
    const parsedCode = Number(rawCode);
    if (!/^\d+$/.test(rawCode) || !Number.isInteger(parsedCode) || parsedCode < 1 || parsedCode > 1000000) {
      return res.status(400).json({ error: 'Version Code অবশ্যই ১ বা তার বেশি একটি পূর্ণ সংখ্যা (integer) হতে হবে।' });
    }
    req.body.apk_version_code = String(parsedCode);
  }
  if (req.body.apk_download_enabled === 'false' || req.body.apk_download_enabled === false) {
    const reason = String(req.body.apk_disable_reason ?? getSetting('apk_disable_reason') ?? '').trim();
    if (!reason) {
      return res.status(400).json({ error: 'ডাউনলোড বন্ধ করার জন্য কারণ লেখা বাধ্যতামূলক। শুধু ফাঁকা জায়গা গ্রহণযোগ্য নয়।' });
    }
    req.body.apk_download_enabled = 'false';
    req.body.apk_disable_reason = reason.slice(0, 1000);
  } else if (req.body.apk_download_enabled !== undefined) {
    req.body.apk_download_enabled = 'true';
  }
  if (req.body.apk_disable_logo !== undefined) {
    const rawLogo = String(req.body.apk_disable_logo || '').trim();
    if (rawLogo && !isSafeLogoUrl(rawLogo)) {
      return res.status(400).json({ error: 'অননুমোদিত লোগো ফরম্যাট বা অতিরিক্ত বড় ফাইল।' });
    }
    req.body.apk_disable_logo = rawLogo;
  }

  if (req.body.target_days !== undefined) {
    const td = Math.round(Number(req.body.target_days));
    if (!Number.isFinite(td) || td < 1 || td > 3650) {
      return res.status(400).json({ error: 'টার্গেট সময়সীমা অবশ্যই ১ থেকে ৩৬৫০ দিনের মধ্যে হতে হবে।' });
    }
    req.body.target_days = String(td);
  }
  if (req.body.target_recharge_amount !== undefined) {
    const tra = Number(req.body.target_recharge_amount);
    if (!Number.isFinite(tra) || tra < 0 || tra > 100000000) {
      return res.status(400).json({ error: 'টার্গেট মোট রিচার্জ শর্ত সঠিক সংখ্যা দিন (০ বা তার বেশি)।' });
    }
    req.body.target_recharge_amount = String(tra);
  }
  if (req.body.target_bonus_amount !== undefined) {
    const tba = Number(req.body.target_bonus_amount);
    if (!Number.isFinite(tba) || tba < 0 || tba > 10000000) {
      return res.status(400).json({ error: 'টার্গেট পূরণ বোনাস সঠিক সংখ্যা দিন (০ বা তার বেশি)।' });
    }
    req.body.target_bonus_amount = String(tba);
  }

  if (req.body.custom_logo_url !== undefined) {
    if (!isSafeLogoUrl(String(req.body.custom_logo_url))) {
      return res.status(400).json({
        error: 'অননুমোদিত লোগো ফরম্যাট বা অতিরিক্ত বড় ফাইল। শুধুমাত্র PNG/JPG/WEBP/GIF ছবি বা https:// লিংক দিন।',
      });
    }
    req.body.custom_logo_url = String(req.body.custom_logo_url).trim();
  }

  if (req.body.site_base_url !== undefined) {
    const cleanUrl = String(req.body.site_base_url || '').trim().replace(/\/+$/, '');
    if (!cleanUrl || (!cleanUrl.startsWith('https://') && !cleanUrl.startsWith('http://'))) {
      return res.status(400).json({ error: 'সাইট লিংক অবশ্যই https:// বা http:// দিয়ে শুরু হতে হবে।' });
    }
    req.body.site_base_url = cleanUrl;
  }

  for (const pctKey of ['referral_tier_b_percent', 'referral_tier_c_percent', 'referral_tier_d_percent']) {
    if (req.body[pctKey] !== undefined) {
      const n = Number(req.body[pctKey]);
      if (!Number.isFinite(n) || n < 0 || n > 100) {
        return res.status(400).json({ error: 'রেফার বোনাস শতকরা হার অবশ্যই ০ থেকে ১০০-এর মধ্যে হতে হবে।' });
      }
      req.body[pctKey] = String(n);
    }
  }

  for (const amtKey of ['referral_tier_b_amount', 'referral_tier_c_amount', 'referral_tier_d_amount']) {
    if (req.body[amtKey] !== undefined) {
      const raw = String(req.body[amtKey] ?? '').trim();
      if (raw === '') {
        req.body[amtKey] = '';
      } else {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0 || n > 1000000) {
          return res.status(400).json({ error: 'B/C/D বোনাসের টাকার পরিমাণ অবশ্যই ০ থেকে ১০,০০,০০০-এর মধ্যে হতে হবে।' });
        }
        req.body[amtKey] = String(Math.round(n * 100) / 100);
      }
    }
  }

  if (req.body.referral_bonus_basis !== undefined) {
    if (!['daily_return', 'total_return', 'product_price'].includes(String(req.body.referral_bonus_basis))) {
      return res.status(400).json({ error: 'সঠিক বোনাস হিসাব ভিত্তি নির্বাচন করুন।' });
    }
  }

  if (req.body.support_agent_wait_seconds !== undefined) {
    const ws = Math.floor(Number(req.body.support_agent_wait_seconds));
    if (!Number.isFinite(ws) || ws < 5 || ws > 600) {
      return res.status(400).json({ error: 'এজেন্ট অপেক্ষার বার্তা সময় ৫ থেকে ৬০০ সেকেন্ডের মধ্যে দিন।' });
    }
    req.body.support_agent_wait_seconds = String(ws);
  }

  for (const moneyKey of [
    'login_bonus_amount',
    'referral_bonus_amount',
    'product_bonus_amount',
    'referral_min_product_price',
    'referral_referrer_min_product_price',
  ]) {
    if (req.body[moneyKey] !== undefined) {
      const raw = String(req.body[moneyKey] ?? '').trim();
      const n = Number(raw);
      if (raw === '' || !Number.isFinite(n) || n < 0 || n > 100000000) {
        return res.status(400).json({ error: 'টাকার ঘরে সঠিক অঋণাত্মক সংখ্যা লিখুন।' });
      }
      req.body[moneyKey] = String(Math.round(n * 100) / 100);
    }
  }
  if (req.body.withdraw_fee_percent !== undefined) {
    const raw = String(req.body.withdraw_fee_percent ?? '').trim();
    const n = Number(raw);
    if (raw === '' || !Number.isFinite(n) || n < 0 || n > 100) {
      return res.status(400).json({ error: 'উইথড্র ফি অবশ্যই ০ থেকে ১০০-এর মধ্যে সঠিক সংখ্যা হতে হবে।' });
    }
    req.body.withdraw_fee_percent = String(Math.round(n * 100) / 100);
  }
  for (const limitKey of ['min_withdraw', 'max_withdraw', 'min_topup']) {
    if (req.body[limitKey] !== undefined) {
      const raw = String(req.body[limitKey] ?? '').trim();
      if (raw === '') {
        req.body[limitKey] = '';
      } else {
        const n = Number(raw);
        if (!Number.isFinite(n) || n <= 0 || n > 100000000) {
          return res.status(400).json({ error: 'সর্বনিম্ন/সর্বোচ্চ সীমায় অবশ্যই ০-এর বেশি সঠিক সংখ্যা লিখুন।' });
        }
        req.body[limitKey] = String(Math.round(n * 100) / 100);
      }
    }
  }
  {
    const effMinW = req.body.min_withdraw !== undefined ? req.body.min_withdraw : getSetting('min_withdraw', '');
    const effMaxW = req.body.max_withdraw !== undefined ? req.body.max_withdraw : getSetting('max_withdraw', '');
    if (String(effMinW).trim() !== '' && String(effMaxW).trim() !== '') {
      const minWN = Number(effMinW);
      const maxWN = Number(effMaxW);
      if (Number.isFinite(minWN) && Number.isFinite(maxWN) && maxWN < minWN) {
        return res.status(400).json({ error: 'সর্বোচ্চ উইথড্র সীমা অবশ্যই সর্বনিম্ন উইথড্র সীমার সমান বা বেশি হতে হবে।' });
      }
    }
  }

  if (req.body.admin_referral_code !== undefined) {
    const cleanCode = String(req.body.admin_referral_code).trim().toUpperCase();
    if (cleanCode.length < 4) {
      return res.status(400).json({ error: 'অ্যাডমিন রেফারেল কোড কমপক্ষে ৪ অক্ষরের হতে হবে।' });
    }
    const collision = db
      .prepare(`SELECT id FROM users WHERE UPPER(referral_code) = UPPER(?)`)
      .get(cleanCode);
    if (collision) {
      return res.status(409).json({ error: 'এই রেফার কোডটি একজন সদস্যের কোডের সাথে মিলে গেছে। অন্য কোড দিন।' });
    }
    req.body.admin_referral_code = cleanCode;
    const nowIso = new Date().toISOString();
    const existingAdm = db
      .prepare(`SELECT id FROM admin_referral_codes WHERE UPPER(code) = UPPER(?)`)
      .get(cleanCode);
    if (!existingAdm) {
      db.prepare(
        `INSERT INTO admin_referral_codes (code, label, is_active, allow_ai_share, created_by, created_at)
         VALUES (?, 'প্রধান অফিসিয়াল কোড', 1, 1, ?, ?)`
      ).run(cleanCode, req.authUser!.name, nowIso);
    }
  }

  const listChannelMap: Array<[string, string, string]> = [
    ['bkash_merchants_list', 'bkash_merchant', 'bkash_merchants_config'],
    ['nagad_merchants_list', 'nagad_merchant', 'nagad_merchants_config'],
  ];

  for (const [listKey, primaryKey, configKey] of listChannelMap) {
    if (req.body[configKey] !== undefined) {
      try {
        const parsedCfg =
          typeof req.body[configKey] === 'string'
            ? JSON.parse(req.body[configKey])
            : req.body[configKey];
        if (Array.isArray(parsedCfg)) {
          const ch = listKey.startsWith('bkash') ? 'bkash' : 'nagad';
          const normalizedCfg: MerchantEntry[] = parsedCfg
            .map((x: any, idx: number) => ({
              id: String(x?.id || `${ch}-${idx + 1}`),
              number: normalizeMerchantWalletNumber(x?.number) || '',
              label: String(x?.label || '').trim(),
              enabled: x?.enabled !== false,
              isPrimary: Boolean(x?.isPrimary),
            }))
            .filter((x) => x.number.length > 0);
          const enabledOnes = normalizedCfg.filter((e) => e.enabled);
          req.body[configKey] = JSON.stringify(normalizedCfg);
          req.body[listKey] = JSON.stringify(enabledOnes.map((e) => e.number));
          req.body[primaryKey] =
            enabledOnes.find((e) => e.isPrimary)?.number || enabledOnes[0]?.number || '';
          continue;
        }
      } catch {
        // fall through to list parsing
      }
    }

    if (req.body[listKey] !== undefined) {
      let arr: string[] = [];
      if (Array.isArray(req.body[listKey])) {
        arr = req.body[listKey].map((x: any) => String(x || '').trim()).filter(Boolean);
      } else {
        const raw = String(req.body[listKey] || '').trim();
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) arr = parsed.map((x) => String(x || '').trim()).filter(Boolean);
        } catch {
          arr = raw
            .split(/[\n,]+/)
            .map((x) => x.trim())
            .filter(Boolean);
        }
      }
      req.body[listKey] = JSON.stringify(arr);
      req.body[primaryKey] = arr[0] || '';
    }
  }

  if (req.body.support_quick_topics !== undefined) {
    let topics: string[] = [];
    if (Array.isArray(req.body.support_quick_topics)) {
      topics = req.body.support_quick_topics.map((x: any) => String(x || '').trim()).filter(Boolean);
    } else {
      const raw = String(req.body.support_quick_topics || '').trim();
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) topics = parsed.map((x) => String(x || '').trim()).filter(Boolean);
      } catch {
        topics = raw
          .split(/[\n,]+/)
          .map((x) => x.trim())
          .filter(Boolean);
      }
    }
    req.body.support_quick_topics = JSON.stringify(topics.slice(0, 12));
  }

  if (req.body.product_group_names !== undefined) {
    let groups: string[] = [];
    if (Array.isArray(req.body.product_group_names)) {
      groups = req.body.product_group_names.map((x: any) => String(x || '').trim()).filter((x: string) => x && x.length <= 80);
    } else {
      const raw = String(req.body.product_group_names || '').trim();
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          groups = parsed.map((x) => String(x || '').trim()).filter((x) => x && x.length <= 80);
        }
      } catch {
        groups = [];
      }
    }
    let uniqueGroups = Array.from(new Set(groups));
    while (JSON.stringify(uniqueGroups).length > 3950 && uniqueGroups.length > 0) {
      uniqueGroups = uniqueGroups.slice(0, -1);
    }
    req.body.product_group_names = JSON.stringify(uniqueGroups);
  }

  // Weekly bonus is permanently disabled
  if (req.body.weekly_salary_enabled !== undefined) {
    req.body.weekly_salary_enabled = 'false';
  }

  const updates: Record<string, string> = {};
  for (const key of allowedKeys) {
    if (req.body[key] !== undefined) {
      setSetting(key, String(req.body[key]));
      updates[key] = key === 'custom_logo_url' ? '[logo_updated]' : String(req.body[key]);
    }
  }
  bumpConfigVersion();
  saveConfigSnapshot(req.authUser!.name, `অ্যাডমিন সেটিংস আপডেট (${Object.keys(updates).slice(0, 4).join(', ')})`);
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'SETTINGS_UPDATE', 'app_settings', 'global', updates);
  res.json({ ok: true, settings: sanitizeAdminSettings(getAllSettings()) });
});

app.get('/api/admin/config-versions', requireAuth, requireAdmin, (_req, res) => {
  const versions = db
    .prepare(
      `SELECT id, version_id, config_version, created_by, summary_bn, created_at
       FROM config_snapshots ORDER BY id DESC LIMIT 30`
    )
    .all();
  res.json({ versions });
});

app.post(
  '/api/admin/config-versions/:version/rollback',
  requireAuth,
  requireAdmin,
  requireAdminPermission('settings'),
  (req: AuthenticatedRequest, res) => {
    const versionId = String(req.params.version || '').trim();
    const snap = db
      .prepare(`SELECT * FROM config_snapshots WHERE version_id = ?`)
      .get(versionId) as any;
    if (!snap) {
      return res.status(404).json({ error: 'নির্বাচিত ভার্সন স্ন্যাপশট পাওয়া যায়নি।' });
    }

    const parsedSettings = JSON.parse(String(snap.settings_json || '{}')) as Record<string, string>;
    const parsedProducts = JSON.parse(String(snap.products_json || '[]')) as Array<any>;
    const nowIso = new Date().toISOString();

    db.transaction(() => {
      const protectedKeys = new Set([
        'admin_claimed',
        'admin_phone',
        'admin_password_hash',
        'admin_recovery_code_hash',
        'admin_firebase_uid',
        'persisted_session_secret',
        'config_version',
      ]);
      for (const [k, v] of Object.entries(parsedSettings)) {
        if (protectedKeys.has(k) || v === undefined || v === null) continue;
        setSetting(k, String(v));
      }

      if (Array.isArray(parsedProducts) && parsedProducts.length > 0) {
        const upsertRollbackProd = db.prepare(`
          INSERT INTO products (
            slug, name_bn, name_en, origin_country, category, description_bn,
            weight_label, price, daily_return, total_return, cycle_days, max_per_user,
            invite_bonus, upload_bonus, tier_b_bonus, tier_c_bonus, tier_d_bonus,
            logo_badge, stock_qty, availability_status, image_key, custom_image_url,
            is_active, sort_order, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(slug) DO UPDATE SET
            name_bn = excluded.name_bn,
            name_en = excluded.name_en,
            origin_country = excluded.origin_country,
            category = excluded.category,
            description_bn = excluded.description_bn,
            weight_label = excluded.weight_label,
            price = excluded.price,
            daily_return = excluded.daily_return,
            total_return = excluded.total_return,
            cycle_days = excluded.cycle_days,
            max_per_user = excluded.max_per_user,
            invite_bonus = excluded.invite_bonus,
            upload_bonus = excluded.upload_bonus,
            tier_b_bonus = excluded.tier_b_bonus,
            tier_c_bonus = excluded.tier_c_bonus,
            tier_d_bonus = excluded.tier_d_bonus,
            logo_badge = excluded.logo_badge,
            stock_qty = excluded.stock_qty,
            availability_status = excluded.availability_status,
            image_key = excluded.image_key,
            custom_image_url = excluded.custom_image_url,
            is_active = excluded.is_active,
            sort_order = excluded.sort_order,
            updated_at = excluded.updated_at
        `);
        for (const p of parsedProducts) {
          if (!p?.slug) continue;
          upsertRollbackProd.run(
            String(p.slug),
            String(p.name_bn || ''),
            String(p.name_en || p.slug),
            String(p.origin_country || ''),
            String(p.category || 'বিদেশি ফল'),
            String(p.description_bn || ''),
            String(p.weight_label || '১ প্যাক'),
            Number(p.price || 1080),
            Number(p.daily_return || p.price || 1080),
            Number(p.total_return || p.daily_return || p.price || 1080),
            Math.max(1, Number(p.cycle_days || 1)),
            Math.max(1, Number(p.max_per_user || 5)),
            Math.max(0, Number(p.invite_bonus || 0)),
            Math.max(0, Number(p.upload_bonus || 0)),
            parseOptionalProductBonus(p.tier_b_bonus),
            parseOptionalProductBonus(p.tier_c_bonus),
            parseOptionalProductBonus(p.tier_d_bonus),
            p.logo_badge ? String(p.logo_badge) : null,
            Math.max(0, Number(p.stock_qty ?? 10)),
            String(p.availability_status || 'available'),
            String(p.image_key || 'custom_fruit'),
            p.custom_image_url ? String(p.custom_image_url) : null,
            p.is_active === 0 ? 0 : 1,
            Number(p.sort_order ?? 99),
            String(p.created_at || nowIso),
            nowIso
          );
        }
        recomputeProductSortOrders();
      }
      bumpConfigVersion();
    })();

    saveConfigSnapshot(req.authUser!.name, `রোলব্যাক (${versionId})`);
    logAdminAudit(req.authUser!.id, req.authUser!.name, 'CONFIG_ROLLBACK', 'config_snapshot', versionId, {
      targetVersion: snap.config_version,
    });
    const products = db.prepare(`SELECT * FROM products ORDER BY price ASC, sort_order ASC, id ASC`).all();
    res.json({
      ok: true,
      settings: sanitizeAdminSettings(getAllSettings()),
      products,
      message: `ভার্সন ${versionId}-এ সফলভাবে রোলব্যাক সম্পন্ন হয়েছে!`,
    });
  }
);

app.post('/api/admin/logo', requireAuth, requireAdmin, requireAdminPermission('settings'), (req: AuthenticatedRequest, res) => {
  const raw = req.body?.custom_logo_url !== undefined ? req.body.custom_logo_url : req.body?.logoUrl;
  if (raw === undefined || raw === null || typeof raw !== 'string') {
    return res.status(400).json({ error: 'সঠিক লোগো URL বা ছবি প্রদান করুন।' });
  }
  const logoUrl = raw.trim();
  if (!isSafeLogoUrl(logoUrl)) {
    return res.status(400).json({
      error: 'অননুমোদিত লোগো ফরম্যাট বা অতিরিক্ত বড় ফাইল। শুধুমাত্র PNG/JPG/WEBP/GIF ছবি বা https:// লিংক দিন।',
    });
  }
  setSetting('custom_logo_url', logoUrl);
  bumpConfigVersion();
  saveConfigSnapshot(req.authUser!.name, logoUrl ? 'লোগো আপডেট' : 'লোগো রিসেট');
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'BRAND_LOGO_UPDATE', 'app_settings', 'custom_logo_url', {
    cleared: !logoUrl,
  });
  res.json({ ok: true, logoUrl, custom_logo_url: logoUrl, settings: sanitizeAdminSettings(getAllSettings()) });
});

// Admin Referral Code Management (Create, Edit, Pause/Close, Revoke, Usage Tracking)
app.post('/api/admin/referral-codes', requireAuth, requireAdmin, requireAdminPermission('settings'), (req: AuthenticatedRequest, res) => {
  const { code: rawCode, label, expiryDays, expiresAt, maxUses, allowAiShare = true } = req.body || {};
  let cleanCode = String(rawCode || '').trim().toUpperCase();
  if (!cleanCode) {
    cleanCode = `ADM-${crypto.randomInt(100000, 999999)}`;
  }
  if (cleanCode.length < 4 || !/^[A-Z0-9_-]+$/.test(cleanCode)) {
    return res.status(400).json({ error: 'রেফার কোডে কমপক্ষে ৪ অক্ষর (ইংরেজি অক্ষর/সংখ্যা/হাইফেন) দিন।' });
  }
  const userCollision = db.prepare(`SELECT id FROM users WHERE UPPER(referral_code) = UPPER(?)`).get(cleanCode);
  const admCollision = db.prepare(`SELECT id FROM admin_referral_codes WHERE UPPER(code) = UPPER(?)`).get(cleanCode);
  if (userCollision || admCollision) {
    return res.status(409).json({ error: 'এই রেফার কোডটি ইতিমধ্যে ব্যবহৃত হয়েছে। নতুন কোড দিন।' });
  }

  let computedExpires: string | null = null;
  if (expiresAt && String(expiresAt).trim()) {
    const dt = new Date(String(expiresAt));
    if (!Number.isNaN(dt.getTime())) computedExpires = dt.toISOString();
  } else if (expiryDays !== undefined && expiryDays !== '' && Number(expiryDays) > 0) {
    computedExpires = new Date(Date.now() + Number(expiryDays) * 24 * 3600 * 1000).toISOString();
  }

  const parsedMaxUses =
    maxUses !== undefined && maxUses !== '' && Number(maxUses) > 0 ? Math.floor(Number(maxUses)) : null;

  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO admin_referral_codes (code, label, is_active, expires_at, max_uses, allow_ai_share, created_by, created_at)
       VALUES (?, ?, 1, ?, ?, ?, ?, ?)`
    )
    .run(
      cleanCode,
      String(label || 'অ্যাডমিন রেফার কোড').trim(),
      computedExpires,
      parsedMaxUses,
      allowAiShare ? 1 : 0,
      req.authUser!.name,
      now
    );

  // Only initialize global admin_referral_code if none is currently configured
  if (!getSetting('admin_referral_code', '').trim()) {
    setSetting('admin_referral_code', cleanCode);
  }
  bumpConfigVersion();
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'ADMIN_REFERRAL_CREATE', 'referral_code', cleanCode, {
    expiresAt: computedExpires,
    maxUses: parsedMaxUses,
  });
  res.json({ ok: true, id: info.lastInsertRowid, code: cleanCode });
});

app.patch('/api/admin/referral-codes/:id', requireAuth, requireAdmin, requireAdminPermission('settings'), (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const row = db.prepare(`SELECT * FROM admin_referral_codes WHERE id = ?`).get(id) as any;
  if (!row) return res.status(404).json({ error: 'রেফার কোড পাওয়া যায়নি।' });

  const { label, is_active, allow_ai_share, expires_at, expiryDays, max_uses } = req.body || {};
  const nextLabel = label !== undefined ? String(label).trim() || row.label : row.label;
  const nextActive = is_active !== undefined ? (is_active ? 1 : 0) : row.is_active;
  const nextAiShare = allow_ai_share !== undefined ? (allow_ai_share ? 1 : 0) : row.allow_ai_share;
  let nextExpires = row.expires_at;
  if (expires_at === null || expires_at === '') {
    nextExpires = null;
  } else if (expires_at !== undefined) {
    const dt = new Date(String(expires_at));
    if (!Number.isNaN(dt.getTime())) nextExpires = dt.toISOString();
  } else if (expiryDays !== undefined && Number(expiryDays) > 0) {
    nextExpires = new Date(Date.now() + Number(expiryDays) * 24 * 3600 * 1000).toISOString();
  }
  const nextMaxUses =
    max_uses === null || max_uses === ''
      ? null
      : max_uses !== undefined && Number(max_uses) > 0
      ? Math.floor(Number(max_uses))
      : row.max_uses;

  db.prepare(
    `UPDATE admin_referral_codes
     SET label = ?, is_active = ?, allow_ai_share = ?, expires_at = ?, max_uses = ?,
         revoked_at = CASE WHEN ? = 1 THEN NULL ELSE revoked_at END
     WHERE id = ?`
  ).run(nextLabel, nextActive, nextAiShare, nextExpires, nextMaxUses, nextActive, id);

  bumpConfigVersion();
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'ADMIN_REFERRAL_UPDATE', 'referral_code', row.code, {
    is_active: nextActive,
    allow_ai_share: nextAiShare,
  });
  res.json({ ok: true });
});

app.post('/api/admin/referral-codes/:id/revoke', requireAuth, requireAdmin, requireAdminPermission('settings'), (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const row = db.prepare(`SELECT * FROM admin_referral_codes WHERE id = ?`).get(id) as any;
  if (!row) return res.status(404).json({ error: 'রেফার কোড পাওয়া যায়নি।' });

  const now = new Date().toISOString();
  db.prepare(`UPDATE admin_referral_codes SET is_active = 0, revoked_at = ? WHERE id = ?`).run(now, id);

  const currentGlobalCode = getSetting('admin_referral_code', '').trim().toUpperCase();
  if (currentGlobalCode && currentGlobalCode === String(row.code || '').trim().toUpperCase()) {
    const fallbackActive = getActiveAdminReferralCodes(false)[0];
    setSetting('admin_referral_code', fallbackActive ? fallbackActive.code : '');
  }
  bumpConfigVersion();
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'ADMIN_REFERRAL_REVOKE', 'referral_code', row.code, {});
  res.json({ ok: true });
});

app.post('/api/admin/notifications', requireAuth, requireAdmin, requireAdminPermission('settings'), (req: AuthenticatedRequest, res) => {
  const { title_bn, body_bn, user_id } = req.body || {};
  if (!title_bn || !body_bn) {
    return res.status(400).json({ error: 'বিজ্ঞপ্তির শিরোনাম ও বিবরণ লিখুন।' });
  }
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at) VALUES (?, ?, ?, 'notice', ?)`
  ).run(user_id ? Number(user_id) : null, String(title_bn).trim(), String(body_bn).trim(), now);
  bumpConfigVersion();
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'NOTICE_PUBLISH', 'notification', 'broadcast', {
    title_bn,
  });
  res.json({ ok: true });
});

app.patch('/api/admin/notifications/:id', requireAuth, requireAdmin, requireAdminPermission('settings'), (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const row = db.prepare(`SELECT * FROM notifications WHERE id = ?`).get(id) as any;
  if (!row) return res.status(404).json({ error: 'বিজ্ঞপ্তি পাওয়া যায়নি।' });
  const title_bn = req.body?.title_bn !== undefined ? String(req.body.title_bn).trim() : row.title_bn;
  const body_bn = req.body?.body_bn !== undefined ? String(req.body.body_bn).trim() : row.body_bn;
  if (!title_bn || !body_bn) {
    return res.status(400).json({ error: 'বিজ্ঞপ্তির শিরোনাম ও বিবরণ আবশ্যক।' });
  }
  db.prepare(`UPDATE notifications SET title_bn = ?, body_bn = ? WHERE id = ?`).run(title_bn, body_bn, id);
  bumpConfigVersion();
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'NOTICE_EDIT', 'notification', String(id), { title_bn });
  res.json({ ok: true });
});

app.delete('/api/admin/notifications/:id', requireAuth, requireAdmin, requireAdminPermission('settings'), (req: AuthenticatedRequest, res) => {
  const id = Number(req.params.id);
  const row = db.prepare(`SELECT * FROM notifications WHERE id = ?`).get(id) as any;
  if (!row) return res.status(404).json({ error: 'বিজ্ঞপ্তি পাওয়া যায়নি।' });
  db.prepare(`DELETE FROM notifications WHERE id = ?`).run(id);
  bumpConfigVersion();
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'NOTICE_DELETE', 'notification', String(id), {
    title_bn: row.title_bn,
  });
  res.json({ ok: true });
});

app.post('/api/admin/agents', requireAuth, requireAdmin, requireAdminPermission('*'), (req: AuthenticatedRequest, res) => {
  const { name, phone: rawPhone, password, agent_duty, canSupport = true, canViewOrders = true } =
    req.body || {};
  const phone = normalizeBdPhone(rawPhone);
  if (!name || !phone || !password || String(password).length < 6) {
    return res.status(400).json({ error: 'এজেন্টের নাম, সঠিক মোবাইল নম্বর ও কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড দিন।' });
  }
  const existing = db.prepare(`SELECT id FROM users WHERE phone = ?`).get(phone);
  if (existing) {
    return res.status(409).json({ error: 'এই মোবাইল নম্বরে ইতিমধ্যে অ্যাকাউন্ট রয়েছে।' });
  }

  const now = new Date().toISOString();
  const memberCode = `AGT-${crypto.randomInt(1000, 9999)}`;
  const refCode = generateReferralCode();
  const perms = JSON.stringify({ canSupport: Boolean(canSupport), canViewOrders: Boolean(canViewOrders) });

  const info = db
    .prepare(
      `INSERT INTO users (
        member_code, name, phone, password_hash, role, status, referral_code,
        agent_duty, agent_permissions, created_at
      ) VALUES (?, ?, ?, ?, 'agent', 'active', ?, ?, ?, ?)`
    )
    .run(
      memberCode,
      String(name).trim(),
      phone,
      hashPassword(String(password)),
      refCode,
      String(agent_duty || 'গ্রাহক সহায়তা ও অর্ডার সমাধান').trim(),
      perms,
      now
    );

  bumpConfigVersion();
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'AGENT_CREATE', 'agent', memberCode, { name, phone });
  res.json({ ok: true, id: info.lastInsertRowid });
});

app.patch('/api/admin/agents/:id', requireAuth, requireAdmin, requireAdminPermission('*'), (req: AuthenticatedRequest, res) => {
  const agentId = Number(req.params.id);
  const agent = db.prepare(`SELECT * FROM users WHERE id = ? AND role = 'agent'`).get(agentId) as any;
  if (!agent) return res.status(404).json({ error: 'এজেন্ট পাওয়া যায়নি।' });

  const { status, agent_duty, agent_permissions } = req.body || {};
  db.prepare(`UPDATE users SET status = ?, agent_duty = ?, agent_permissions = ? WHERE id = ?`).run(
    status || agent.status,
    agent_duty ?? agent.agent_duty,
    agent_permissions ? JSON.stringify(agent_permissions) : agent.agent_permissions,
    agentId
  );

  bumpConfigVersion();
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'AGENT_UPDATE', 'agent', agent.member_code, req.body);
  res.json({ ok: true });
});

app.post('/api/admin/support/assign', requireAuth, requireAdmin, requireAdminPermission('support'), (req: AuthenticatedRequest, res) => {
  const ticketId = Number(req.body?.ticketId);
  const agentId = Number(req.body?.agentId);
  if (!Number.isInteger(ticketId) || ticketId <= 0 || !Number.isInteger(agentId) || agentId <= 0) {
    return res.status(400).json({ error: 'সঠিক ticketId এবং agentId প্রদান করুন।' });
  }
  const ticket = db.prepare(`SELECT id, status, agent_handoff_stage FROM support_tickets WHERE id = ? LIMIT 1`).get(ticketId) as any;
  if (!ticket) {
    return res.status(404).json({ error: 'সাপোর্ট টিকিটটি পাওয়া যায়নি।' });
  }
  if (!isSupportTicketTransferred(ticket)) {
    return res.status(403).json({ error: 'এই কথোপকথনটি এখনো অ্যাডমিনের কাছে ট্রান্সফার করা হয়নি।' });
  }
  const agent = db
    .prepare(`SELECT id FROM users WHERE id = ? AND role IN ('agent', 'admin') AND status = 'active' LIMIT 1`)
    .get(agentId);
  if (!agent) {
    return res.status(404).json({ error: 'সক্রিয় এজেন্ট বা অ্যাডমিন পাওয়া যায়নি।' });
  }
  db.prepare(`UPDATE support_tickets SET assigned_agent_id = ?, updated_at = ? WHERE id = ?`).run(
    agentId,
    new Date().toISOString(),
    ticketId
  );
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'TICKET_ASSIGN', 'support_ticket', String(ticketId), {
    agentId,
  });
  res.json({ ok: true });
});

app.post('/api/admin/legacy-migrations/stage', requireAuth, requireAdmin, requireAdminPermission('*'), (req: AuthenticatedRequest, res) => {
  const {
    legacy_member_id,
    phone: rawPhone,
    name,
    legacy_balance = 0,
    legacy_orders = [],
    legacy_referrals = [],
    legacy_bonuses = 0,
    legacy_transactions = [],
    legacy_due = 0,
  } = req.body || {};

  const phone = normalizeBdPhone(rawPhone);
  if (!legacy_member_id || !phone || !name) {
    return res.status(400).json({ error: 'পুরোনো সদস্য আইডি, নাম ও সঠিক মোবাইল নম্বর আবশ্যক।' });
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO legacy_migrations (
      legacy_member_id, phone, name, legacy_balance, legacy_orders_json,
      legacy_referrals_json, legacy_bonuses, legacy_transactions_json,
      legacy_due, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'staged', ?)
    ON CONFLICT(legacy_member_id) DO UPDATE SET
      phone = excluded.phone, name = excluded.name, legacy_balance = excluded.legacy_balance,
      legacy_orders_json = excluded.legacy_orders_json, legacy_referrals_json = excluded.legacy_referrals_json,
      legacy_bonuses = excluded.legacy_bonuses, legacy_transactions_json = excluded.legacy_transactions_json,
      legacy_due = excluded.legacy_due`
  ).run(
    String(legacy_member_id).trim(),
    phone,
    String(name).trim(),
    Number(legacy_balance),
    JSON.stringify(legacy_orders),
    JSON.stringify(legacy_referrals),
    Number(legacy_bonuses),
    JSON.stringify(legacy_transactions),
    Number(legacy_due),
    now
  );

  logAdminAudit(
    req.authUser!.id,
    req.authUser!.name,
    'LEGACY_STAGE',
    'legacy_migration',
    String(legacy_member_id).trim(),
    { name, phone, legacy_balance, legacy_due }
  );

  res.json({ ok: true });
});

app.post(
  '/api/admin/legacy-migrations/:id/verify-migrate',
  requireAuth,
  requireAdmin,
  requireAdminPermission('*'),
  (req: AuthenticatedRequest, res) => {
    const migId = Number(req.params.id);
    const { tempPassword } = req.body || {};
    const mig = db.prepare(`SELECT * FROM legacy_migrations WHERE id = ?`).get(migId) as any;
    if (!mig) return res.status(404).json({ error: 'পুরোনো সদস্য রেকর্ড পাওয়া যায়নি।' });
    if (mig.status === 'verified_migrated') {
      return res.status(400).json({ error: 'এই সদস্যের তথ্য ইতিমধ্যে যাচাই ও স্থানান্তরিত হয়েছে।' });
    }

    let generatedTempPassword: string | null = null;
    const now = new Date().toISOString();
    const trx = db.transaction(() => {
      let targetUser = db.prepare(`SELECT * FROM users WHERE phone = ?`).get(mig.phone) as any;
      const totalCredit = Number(mig.legacy_balance) + Number(mig.legacy_due);

      if (!targetUser) {
        const providedPass = String(tempPassword || '').trim();
        const pass =
          providedPass.length >= 8
            ? providedPass
            : (generatedTempPassword = crypto.randomBytes(9).toString('base64url'));
        const refCode = generateReferralCode();
        const info = db
          .prepare(
            `INSERT INTO users (
              member_code, name, phone, password_hash, role, status, referral_code,
              wallet_balance, referral_bonus_total, is_migrated, legacy_member_id,
              migration_verified, must_change_password, created_at
            ) VALUES (?, ?, ?, ?, 'member', 'active', ?, ?, ?, 1, ?, 1, 1, ?)`
          )
          .run(
            mig.legacy_member_id,
            mig.name,
            mig.phone,
            hashPassword(pass),
            refCode,
            totalCredit,
            Number(mig.legacy_bonuses || 0),
            mig.legacy_member_id,
            now
          );
        targetUser = db.prepare(`SELECT * FROM users WHERE id = ?`).get(info.lastInsertRowid);
      } else {
        const updatedBal = Math.round((Number(targetUser.wallet_balance) + totalCredit) * 100) / 100;
        db.prepare(
          `UPDATE users SET wallet_balance = ?, is_migrated = 1, legacy_member_id = ?, migration_verified = 1 WHERE id = ?`
        ).run(updatedBal, mig.legacy_member_id, targetUser.id);
        targetUser.wallet_balance = updatedBal;
      }

      if (totalCredit > 0) {
        db.prepare(
          `INSERT INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
           VALUES (?, ?, 'migration_credit', ?, ?, 'completed', ?, ?, ?)`
        ).run(
          generateUniqueCode('MIG'),
          targetUser.id,
          totalCredit,
          targetUser.wallet_balance,
          mig.legacy_member_id,
          `পুরোনো অ্যাকাউন্ট (${mig.legacy_member_id}) যাচাইকৃত ব্যালেন্স ও পাওনা স্থানান্তর`,
          now
        );
      }

      const legacyTxs = JSON.parse(mig.legacy_transactions_json || '[]') as Array<any>;
      for (const ltx of legacyTxs) {
        db.prepare(
          `INSERT OR IGNORE INTO transactions (tx_number, user_id, type, amount, balance_after, status, reference_id, description_bn, created_at)
           VALUES (?, ?, 'migration_credit', ?, ?, 'completed', ?, ?, ?)`
        ).run(
          ltx.tx_number || generateUniqueCode('LTX'),
          targetUser.id,
          Number(ltx.amount || 0),
          targetUser.wallet_balance,
          mig.legacy_member_id,
          ltx.description || `পূর্ববর্তী লেনদেন (${mig.legacy_member_id})`,
          ltx.date || now
        );
      }

      db.prepare(
        `UPDATE legacy_migrations SET status = 'verified_migrated', migrated_user_id = ?, verified_by_admin_id = ?, verified_at = ? WHERE id = ?`
      ).run(targetUser.id, req.authUser!.id, now, mig.id);

      db.prepare(
        `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at)
         VALUES (?, ?, ?, 'notice', ?)`
      ).run(
        targetUser.id,
        'পুরোনো অ্যাকাউন্ট নিরাপদে স্থানান্তরিত',
        `আপনার পূর্ববর্তী সদস্য আইডি ${mig.legacy_member_id}, ব্যালেন্স ও পাওনা ৳${totalCredit} নিরাপদে নতুন FRUVELLA সিস্টেমে স্থানান্তর করা হয়েছে।`,
        now
      );

      return targetUser.id;
    });

    const userId = trx();
    bumpConfigVersion();
    logAdminAudit(
      req.authUser!.id,
      req.authUser!.name,
      'LEGACY_VERIFY_MIGRATE',
      'legacy_migration',
      mig.legacy_member_id,
      { migratedUserId: userId }
    );
    res.json({
      ok: true,
      migratedUserId: userId,
      ...(generatedTempPassword ? { generatedTempPassword } : {}),
    });
  }
);

app.post('/api/admin/backups', requireAuth, requireAdmin, requireAdminPermission('backups'), (req: AuthenticatedRequest, res) => {
  const { backupName } = req.body || {};
  const label = backupName || `FRUVELLA ব্যাকআপ ${new Date().toLocaleDateString('bn-BD')}`;
  const backup = createDatabaseBackup(label, req.authUser!.name);
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'BACKUP_CREATE', 'backup', String(backup.id), {
    backupName: label,
  });
  res.json({
    ok: true,
    backup: { id: backup.id, backup_name: backup.backup_name, created_at: backup.created_at },
    snapshotJson: backup.snapshotJson,
  });
});

app.get('/api/admin/backups/:id/download', requireAuth, requireAdmin, requireAdminPermission('backups'), (req, res) => {
  const row = db.prepare(`SELECT * FROM backups WHERE id = ?`).get(Number(req.params.id)) as any;
  if (!row) return res.status(404).json({ error: 'ব্যাকআপ পাওয়া যায়নি।' });
  res.json({ backup: row });
});

app.post('/api/admin/backups/restore', requireAuth, requireAdmin, requireAdminPermission('backups'), (req: AuthenticatedRequest, res) => {
  const { backupId, snapshotJson } = req.body || {};
  let payload: any = null;
  try {
    if (backupId) {
      const row = db.prepare(`SELECT snapshot_json FROM backups WHERE id = ?`).get(Number(backupId)) as any;
      if (!row) return res.status(404).json({ error: 'ব্যাকআপ পাওয়া যায়নি।' });
      payload = JSON.parse(row.snapshot_json);
    } else if (snapshotJson) {
      payload = typeof snapshotJson === 'string' ? JSON.parse(snapshotJson) : snapshotJson;
    }
  } catch {
    return res.status(400).json({ error: 'ব্যাকআপ JSON ফাইলটি সঠিক নয় বা ক্ষতিগ্রস্ত হয়েছে।' });
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return res.status(400).json({ error: 'পুনরুদ্ধারের জন্য বৈধ ব্যাকআপ ফাইল বা আইডি দিন।' });
  }

  try {
    restoreDatabaseBackup(payload);
  } catch (err: any) {
    return res.status(400).json({
      error: err?.message || 'ব্যাকআপ পুনরুদ্ধার ব্যর্থ হয়েছে। ফাইলটির গঠন যাচাই করুন।',
    });
  }
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'BACKUP_RESTORE', 'backup', String(backupId || 'upload'), {});
  res.json({ ok: true, message: 'তথ্যভান্ডার সফলভাবে পুনরুদ্ধার করা হয়েছে।' });
});

app.post('/api/admin/backups/daily-run', requireAuth, requireAdmin, requireAdminPermission('backups'), async (req: AuthenticatedRequest, res) => {
  const result = await ensureDailyBackup(true);
  if (result.error) {
    return res.status(500).json({ error: result.error });
  }
  logAdminAudit(req.authUser!.id, req.authUser!.name, 'DAILY_BACKUP_TRIGGER', 'backup', 'daily', {
    filePath: result.filePath,
  });
  res.json({ ok: true, filePath: result.filePath });
});

async function startServer() {
  const PORT = Number(process.env.PORT || 3000);
  // Ensure daily SQLite + JSON backup on boot and every 6 hours
  await ensureDailyBackup(false);
  setInterval(() => {
    void ensureDailyBackup(false);
  }, 12 * 3600 * 1000);

  // Check support waiting queue every 10 seconds for the 30-second busy auto-notice
  setInterval(() => {
    try {
      evaluateSupportWaitNotices();
    } catch (err) {
      console.error('Support wait notice scheduler error:', err);
    }
  }, 10000);

  app.post('/api/admin/hydrate-from-firestore', requireAuth, requireAdmin, (req: AuthenticatedRequest, res) => {
    const { firestoreProducts, firestoreAppSettings, firestorePaymentChannels } = req.body || {};
    let updatedProductsCount = 0;
    let updatedSettingsCount = 0;

    db.transaction(() => {
      if (firestorePaymentChannels && typeof firestorePaymentChannels === 'object') {
        if (typeof firestorePaymentChannels.bkash_enabled === 'boolean') {
          setSetting('bkash_enabled', firestorePaymentChannels.bkash_enabled ? 'true' : 'false');
          updatedSettingsCount++;
        }
        if (typeof firestorePaymentChannels.nagad_enabled === 'boolean') {
          setSetting('nagad_enabled', firestorePaymentChannels.nagad_enabled ? 'true' : 'false');
          updatedSettingsCount++;
        }
        if (
          firestorePaymentChannels.bkash_selection_mode === 'primary' ||
          firestorePaymentChannels.bkash_selection_mode === 'rotate'
        ) {
          setSetting('bkash_selection_mode', firestorePaymentChannels.bkash_selection_mode);
        }
        if (
          firestorePaymentChannels.nagad_selection_mode === 'primary' ||
          firestorePaymentChannels.nagad_selection_mode === 'rotate'
        ) {
          setSetting('nagad_selection_mode', firestorePaymentChannels.nagad_selection_mode);
        }
        if (Array.isArray(firestorePaymentChannels.bkash_entries)) {
          saveChannelMerchantConfig('bkash', firestorePaymentChannels.bkash_entries);
        }
        if (Array.isArray(firestorePaymentChannels.nagad_entries)) {
          saveChannelMerchantConfig('nagad', firestorePaymentChannels.nagad_entries);
        }
      }

      if (firestoreAppSettings && typeof firestoreAppSettings === 'object') {
        const rehydrateKeys = [
          'referral_bonus_amount',
          'product_bonus_amount',
          'login_bonus_enabled',
          'login_bonus_amount',
          'withdraw_fee_percent',
          'withdraw_time_label',
          'min_withdraw',
          'max_withdraw',
          'min_topup',
          'first_window_hours',
          'second_window_hours',
          'missed_window_policy',
          'topup_enabled',
          'withdraw_enabled',
          'orders_enabled',
          'registration_enabled',
          'referral_bonus_enabled',
          'weekly_salary_enabled',
          'live_support_enabled',
          'maintenance_mode',
          'maintenance_message',
          'otp_require_admin_approval',
          'password_reset_require_admin',
          'ai_enabled',
          'ai_custom_instructions',
          'support_quick_topics',
          'product_group_names',
          'ai_referral_code_share_enabled',
          'agent_referral_code_share_enabled',
          'app_announcement',
          'admin_referral_code',
          'site_base_url',
          'app_download_link',
          'telegram_enabled',
          'telegram_group_link',
          'custom_logo_url',
          'referral_tier_b_percent',
          'referral_tier_c_percent',
          'referral_tier_d_percent',
          'referral_tier_b_amount',
          'referral_tier_c_amount',
          'referral_tier_d_amount',
          'referral_min_product_price',
          'referral_require_referrer_product',
          'referral_referrer_min_product_price',
          'referral_bonus_basis',
          'support_agent_wait_seconds',
          'target_days',
          'target_recharge_amount',
          'target_bonus_amount',
        ];
        for (const rk of rehydrateKeys) {
          if (firestoreAppSettings[rk] !== undefined && firestoreAppSettings[rk] !== null) {
            setSetting(rk, String(firestoreAppSettings[rk]));
            updatedSettingsCount++;
          }
        }
      }

      if (Array.isArray(firestoreProducts) && firestoreProducts.length > 0) {
        const nowIso = new Date().toISOString();
        const upsertFsProd = db.prepare(`
          INSERT INTO products (
            slug, name_bn, name_en, origin_country, category, description_bn,
            weight_label, price, daily_return, total_return, cycle_days, max_per_user,
            invite_bonus, upload_bonus, tier_b_bonus, tier_c_bonus, tier_d_bonus,
            logo_badge, stock_qty, availability_status, image_key, custom_image_url,
            is_active, sort_order, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(slug) DO UPDATE SET
            name_bn = excluded.name_bn,
            name_en = excluded.name_en,
            origin_country = excluded.origin_country,
            category = excluded.category,
            description_bn = excluded.description_bn,
            weight_label = excluded.weight_label,
            price = excluded.price,
            daily_return = excluded.daily_return,
            total_return = excluded.total_return,
            cycle_days = excluded.cycle_days,
            max_per_user = excluded.max_per_user,
            invite_bonus = excluded.invite_bonus,
            upload_bonus = excluded.upload_bonus,
            tier_b_bonus = excluded.tier_b_bonus,
            tier_c_bonus = excluded.tier_c_bonus,
            tier_d_bonus = excluded.tier_d_bonus,
            logo_badge = excluded.logo_badge,
            stock_qty = excluded.stock_qty,
            availability_status = excluded.availability_status,
            image_key = excluded.image_key,
            custom_image_url = excluded.custom_image_url,
            is_active = excluded.is_active,
            sort_order = excluded.sort_order,
            updated_at = excluded.updated_at
        `);
        const fsProductSlugs = new Set<string>();
        for (const fp of firestoreProducts) {
          const pSlug = String(fp?.slug || '').trim();
          const pPrice = Number(fp?.price);
          if (!pSlug || !Number.isFinite(pPrice) || pPrice <= 0) continue;
          fsProductSlugs.add(pSlug);
          upsertFsProd.run(
            pSlug,
            String(fp.name_bn || ''),
            String(fp.name_en || pSlug),
            String(fp.origin_country || ''),
            String(fp.category || 'বিদেশি ফল'),
            String(fp.description_bn || ''),
            String(fp.weight_label || '১ প্যাক'),
            pPrice,
            Number(fp.daily_return || pPrice),
            Number(fp.total_return || fp.daily_return || pPrice),
            Math.max(1, Number(fp.cycle_days || 1)),
            Math.max(1, Number(fp.max_per_user || 5)),
            Math.max(0, Number(fp.invite_bonus || 0)),
            Math.max(0, Number(fp.upload_bonus || 0)),
            parseOptionalProductBonus(fp.tier_b_bonus ?? fp.b_bonus),
            parseOptionalProductBonus(fp.tier_c_bonus ?? fp.c_bonus),
            parseOptionalProductBonus(fp.tier_d_bonus ?? fp.d_bonus),
            String(fp.logo_badge || fp.name_bn || ''),
            Math.max(0, Number(fp.stock_qty ?? 10)),
            String(fp.availability_status || 'available'),
            String(fp.image_key || 'custom_fruit'),
            fp.custom_image_url ? String(fp.custom_image_url) : null,
            fp.is_active === 0 || fp.is_active === false ? 0 : 1,
            Number(fp.sort_order ?? 99),
            String(fp.created_at || nowIso),
            String(fp.updated_at || nowIso)
          );
          updatedProductsCount++;
        }
        if (fsProductSlugs.size > 0) {
          const localProds = db.prepare(`SELECT id, slug FROM products`).all() as Array<{ id: number; slug: string }>;
          for (const lp of localProds) {
            if (fsProductSlugs.has(String(lp.slug || '').trim())) continue;
            const ordRef = db.prepare(`SELECT id FROM orders WHERE product_id = ? LIMIT 1`).get(lp.id);
            if (ordRef) {
              db.prepare(`UPDATE products SET is_active = 0, availability_status = 'out_of_stock', updated_at = ? WHERE id = ?`).run(nowIso, lp.id);
            } else {
              db.prepare(`DELETE FROM products WHERE id = ?`).run(lp.id);
            }
          }
        }
        recomputeProductSortOrders();
      }
      if (firestoreAppSettings?.config_version !== undefined && firestoreAppSettings?.config_version !== null) {
        setSetting('config_version', String(firestoreAppSettings.config_version));
      } else {
        bumpConfigVersion();
      }
    })();

    logAdminAudit(req.authUser!.id, req.authUser!.name, 'HYDRATE_FROM_FIRESTORE', 'system', 'catalog', {
      updatedProductsCount,
      updatedSettingsCount,
    });
    const products = db.prepare(`SELECT * FROM products ORDER BY price ASC, sort_order ASC, id ASC`).all();
    res.json({ ok: true, updatedProductsCount, updatedSettingsCount, products });
  });

  // Never serve HTML for API body/server errors
  app.use('/api', (err: any, req: any, res: any, _next: any) => {
    if (res.headersSent) return;
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      return res.status(413).json({ error: 'ফাইলের আকার অনেক বড়। অনুগ্রহ করে ছোট ছবি বা ভিডিও দিন।' });
    }
    if (err instanceof SyntaxError || err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'সার্ভার এখন ব্যস্ত আছে, একটু পরে আবার চেষ্টা করুন।' });
    }
    logSystemError('express', String(req?.originalUrl || '/api'), {
      severity: 'critical',
      message: err?.message || 'Unhandled Express API error',
    });
    return res.status(err?.status || 503).json({
      error: 'সার্ভার এখন ব্যস্ত আছে, একটু পরে আবার চেষ্টা করুন।',
    });
  });

  const serverBootVersion = process.env.VITE_APP_VERSION || String(Date.now());
  const serverBootIso = new Date().toISOString();

  // --- FRUVELLA Android APK Direct Download System (https://fruvella.xyz/download/client/fruvella-client.apk) ---
  const APK_STORAGE_DIR = path.resolve(process.cwd(), 'data', 'apk');
  const APK_UPLOADED_FILE = path.join(APK_STORAGE_DIR, 'fruvella-client.apk');
  const APK_STATIC_FILE = path.resolve(process.cwd(), 'public', 'download', 'client', 'fruvella-client.apk');
  const APK_META_FILE = path.join(APK_STORAGE_DIR, 'metadata.json');
  const APK_DOWNLOAD_URL = 'https://fruvella.xyz/download/client/fruvella-client.apk';
  const APK_PAGE_URL = 'https://fruvella.xyz/download/client';

  function resolveActiveApkFile(): string | null {
    if (fs.existsSync(APK_UPLOADED_FILE)) return APK_UPLOADED_FILE;
    if (fs.existsSync(APK_STATIC_FILE)) return APK_STATIC_FILE;
    return null;
  }

  function getApkStatusPayload() {
    const activePath = resolveActiveApkFile();
    if (!activePath) {
      return {
        available: false,
        url: APK_DOWNLOAD_URL,
        downloadPageUrl: APK_PAGE_URL,
        fileName: 'fruvella-client.apk',
        versionLabel: null,
        versionCode: null,
        sizeBytes: 0,
        sha256: null,
        updatedAt: null,
      };
    }
    const stat = fs.statSync(activePath);
    let meta: { versionLabel?: string; versionCode?: number | null; sha256?: string; updatedAt?: string } = {};
    if (fs.existsSync(APK_META_FILE)) {
      try {
        meta = JSON.parse(fs.readFileSync(APK_META_FILE, 'utf8'));
      } catch {
        meta = {};
      }
    }
    return {
      available: true,
      url: APK_DOWNLOAD_URL,
      downloadPageUrl: APK_PAGE_URL,
      fileName: 'fruvella-client.apk',
      versionLabel: meta.versionLabel || '1.0.0',
      versionCode: Number.isFinite(Number(meta.versionCode)) ? Number(meta.versionCode) : null,
      sizeBytes: stat.size,
      sha256: meta.sha256 || null,
      updatedAt: meta.updatedAt || stat.mtime.toISOString(),
    };
  }

  const R2_APK_WORKER_BASE = String(process.env.R2_APK_WORKER_URL || 'https://fruvella.xyz').replace(/\/+$/, '');
  const R2_APK_UPLOAD_SECRET = String(process.env.APK_UPLOAD_SECRET || '').trim();
  const isR2Configured = Boolean(R2_APK_UPLOAD_SECRET);
  const GITHUB_APK_REPO = String(process.env.GITHUB_APK_REPO || 'fruvellabd-source/fruvella-app')
    .trim()
    .replace(/^\/+|\/+$/g, '') || 'fruvellabd-source/fruvella-app';

  let cachedGithubApk: { expiresAt: number; payload: any; assetUrl: string | null } | null = null;

  async function fetchGithubApkStatusServer(): Promise<{ payload: any; assetUrl: string | null } | null> {
    const now = Date.now();
    if (cachedGithubApk && now < cachedGithubApk.expiresAt) {
      return { payload: cachedGithubApk.payload, assetUrl: cachedGithubApk.assetUrl };
    }
    try {
      const resp = await fetch(`https://api.github.com/repos/${GITHUB_APK_REPO}/releases/latest`, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Fruvella-Server/1.0',
        },
        signal: AbortSignal.timeout(4500),
      });
      if (!resp.ok) return null;
      const data: any = await resp.json().catch(() => null);
      if (!data || data.draft === true || data.prerelease === true) return null;
      const assets = Array.isArray(data.assets) ? data.assets : [];
      const apkAsset =
        assets.find((a: any) => String(a?.name || '').toLowerCase() === 'fruvella-client.apk') ||
        assets.find((a: any) => String(a?.name || '').toLowerCase().endsWith('.apk'));
      if (!apkAsset || Number(apkAsset.size || 0) < 1024) return null;

      const rawTag = String(data.tag_name || '').trim().replace(/^v/i, '');
      const codeMatch = /(?:versionCode|Code|Build)\s*[:#]?\s*(\d+)/i.exec(
        `${String(data.name || '')} ${String(data.body || '')}`
      );
      const parsedCode = codeMatch ? parseInt(codeMatch[1], 10) : null;
      const rawDigest = String(apkAsset.digest || '').trim();
      const shaMatch = /^sha256:([a-f0-9]{64})$/i.exec(rawDigest);
      const assetUrl =
        String(apkAsset.browser_download_url || '').trim() ||
        `https://github.com/${GITHUB_APK_REPO}/releases/latest/download/fruvella-client.apk`;

      const payload = {
        available: true,
        storage: 'github-releases',
        url: APK_DOWNLOAD_URL,
        downloadPageUrl: APK_PAGE_URL,
        fileName: String(apkAsset.name || 'fruvella-client.apk'),
        versionLabel: rawTag || null,
        versionCode: parsedCode && Number.isFinite(parsedCode) && parsedCode > 0 ? parsedCode : null,
        sizeBytes: Number(apkAsset.size || 0),
        sha256: shaMatch ? shaMatch[1].toLowerCase() : null,
        updatedAt: String(apkAsset.updated_at || data.published_at || data.created_at || '') || null,
      };
      cachedGithubApk = { expiresAt: now + 60_000, payload, assetUrl };
      return { payload, assetUrl };
    } catch {
      return null;
    }
  }

  async function fetchR2ApkStatus(): Promise<any | null> {
    if (!isR2Configured) return null;
    try {
      const resp = await fetch(`${R2_APK_WORKER_BASE}/api/apk/r2/status`, {
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${R2_APK_UPLOAD_SECRET}`,
        },
      });
      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (!resp.ok || !ct.includes('application/json')) return null;
      return await resp.json();
    } catch {
      return null;
    }
  }

  app.get('/api/apk/status', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const localPayload = getApkStatusPayload();
    if (localPayload.available) {
      return res.json({ ...localPayload, storage: 'local-server' });
    }
    const gh = await fetchGithubApkStatusServer();
    if (gh?.payload?.available) return res.json(gh.payload);
    const r2Status = await fetchR2ApkStatus();
    if (r2Status) return res.json(r2Status);
    return res.json({ ...localPayload, storage: 'github-releases' });
  });

  app.get('/api/admin/apk/status', requireAuth, requireAdmin, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const localPayload = getApkStatusPayload();
    if (localPayload.available) {
      return res.json({ ...localPayload, storage: 'local-server' });
    }
    const gh = await fetchGithubApkStatusServer();
    if (gh?.payload?.available) return res.json(gh.payload);
    const r2Status = await fetchR2ApkStatus();
    if (r2Status) return res.json(r2Status);
    return res.json({ ...localPayload, storage: 'github-releases' });
  });

  app.post(
    '/api/admin/apk/upload',
    requireAuth,
    requireAdmin,
    express.raw({ type: '*/*', limit: '100mb' }),
    async (req: AuthenticatedRequest, res) => {
      try {
        const rawBuf = req.body;
        if (!Buffer.isBuffer(rawBuf) || rawBuf.length < 1024) {
          return res.status(400).json({ error: 'সঠিক ও পূর্ণাঙ্গ সাইন করা .apk ফাইল নির্বাচন করুন।' });
        }
        // Validate real ZIP/APK magic header (PK\x03\x04) so broken/fake files are rejected
        const isZipMagic =
          rawBuf[0] === 0x50 && rawBuf[1] === 0x4b && rawBuf[2] === 0x03 && rawBuf[3] === 0x04;
        if (!isZipMagic) {
          return res.status(400).json({ error: 'অবৈধ APK ফাইল। শুধু আসল সাইন করা Android .apk ফাইল আপলোড করুন।' });
        }
        const sha256 = crypto.createHash('sha256').update(rawBuf).digest('hex');
        const versionLabel = String(req.query.version || '1.0.0').trim().slice(0, 32) || '1.0.0';
        const rawCode = Number(req.query.versionCode || 0);
        const versionCode = Number.isInteger(rawCode) && rawCode > 0 ? rawCode : null;

        // Prefer Cloudflare R2 via Worker when configured
        if (isR2Configured) {
          const codeQuery = versionCode ? `&versionCode=${versionCode}` : '';
          const uploadRes = await fetch(
            `${R2_APK_WORKER_BASE}/api/apk/r2/upload?version=${encodeURIComponent(versionLabel)}${codeQuery}`,
            {
              method: 'PUT',
              headers: {
                Authorization: `Bearer ${R2_APK_UPLOAD_SECRET}`,
                'Content-Type': 'application/vnd.android.package-archive',
              },
              body: new Uint8Array(rawBuf),
            }
          );
          const uploadJson: any = await uploadRes.json().catch(() => ({}));
          if (!uploadRes.ok) {
            return res.status(uploadRes.status >= 400 ? uploadRes.status : 502).json({
              error: uploadJson?.error || 'Cloudflare R2-তে APK আপলোড ব্যর্থ হয়েছে।',
            });
          }
          logAdminAudit(req.authUser!.id, req.authUser!.name, 'APK_UPLOAD_R2', 'apk', 'fruvella-client.apk', {
            versionLabel,
            versionCode,
            sizeBytes: rawBuf.length,
            sha256: sha256.slice(0, 16),
          });
          return res.json({ ok: true, status: uploadJson.status });
        }

        fs.mkdirSync(APK_STORAGE_DIR, { recursive: true });
        const tmpPath = path.join(APK_STORAGE_DIR, `fruvella-client.${Date.now()}.tmp`);
        fs.writeFileSync(tmpPath, rawBuf);
        fs.renameSync(tmpPath, APK_UPLOADED_FILE);

        const updatedAt = new Date().toISOString();
        fs.writeFileSync(
          APK_META_FILE,
          JSON.stringify({ versionLabel, versionCode, sha256, sizeBytes: rawBuf.length, updatedAt }, null, 2),
          'utf8'
        );
        logAdminAudit(req.authUser!.id, req.authUser!.name, 'APK_UPLOAD', 'apk', 'fruvella-client.apk', {
          versionLabel,
          versionCode,
          sizeBytes: rawBuf.length,
          sha256: sha256.slice(0, 16),
        });
        return res.json({ ok: true, status: { ...getApkStatusPayload(), storage: 'local-server' } });
      } catch (err: any) {
        return res.status(500).json({ error: err?.message || 'APK আপলোড ব্যর্থ হয়েছে।' });
      }
    }
  );

  app.delete('/api/admin/apk', requireAuth, requireAdmin, async (req: AuthenticatedRequest, res) => {
    try {
      if (isR2Configured) {
        const delRes = await fetch(`${R2_APK_WORKER_BASE}/api/apk/r2`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${R2_APK_UPLOAD_SECRET}` },
        });
        const delJson: any = await delRes.json().catch(() => ({}));
        if (!delRes.ok) {
          return res.status(delRes.status >= 400 ? delRes.status : 502).json({
            error: delJson?.error || 'Cloudflare R2 থেকে APK মুছতে সমস্যা হয়েছে।',
          });
        }
        logAdminAudit(req.authUser!.id, req.authUser!.name, 'APK_DELETE_R2', 'apk', 'fruvella-client.apk', {});
        return res.json({ ok: true, status: delJson.status });
      }
      if (fs.existsSync(APK_UPLOADED_FILE)) fs.unlinkSync(APK_UPLOADED_FILE);
      if (fs.existsSync(APK_META_FILE)) fs.unlinkSync(APK_META_FILE);
      logAdminAudit(req.authUser!.id, req.authUser!.name, 'APK_DELETE', 'apk', 'fruvella-client.apk', {});
      return res.json({ ok: true, status: { ...getApkStatusPayload(), storage: 'local-server' } });
    } catch (err: any) {
      return res.status(500).json({ error: err?.message || 'APK মুছতে সমস্যা হয়েছে।' });
    }
  });

  app.get(['/download/client', '/download/client/'], (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    const landingCandidates = [
      path.resolve(process.cwd(), 'public', 'download', 'client', 'index.html'),
      path.resolve(process.cwd(), 'dist', 'download', 'client', 'index.html'),
    ];
    for (const candidate of landingCandidates) {
      if (fs.existsSync(candidate)) {
        return res.sendFile(candidate);
      }
    }
    return res.status(404).send('FRUVELLA download page not found.');
  });

  const handleApkDownload = async (req: express.Request, res: express.Response) => {
    const activePath = resolveActiveApkFile();
    if (!activePath) {
      try {
        const gh = await fetchGithubApkStatusServer();
        const targetUrl =
          gh?.assetUrl ||
          `https://github.com/${GITHUB_APK_REPO}/releases/latest/download/fruvella-client.apk`;
        const upstreamHeaders: Record<string, string> = {
          'User-Agent': 'Fruvella-Server/1.0',
        };
        if (req.headers.range && req.method === 'GET') {
          upstreamHeaders.Range = String(req.headers.range);
        }
        const upstream = await fetch(targetUrl, {
          method: req.method === 'HEAD' ? 'HEAD' : 'GET',
          headers: upstreamHeaders,
          redirect: 'follow',
        });
        if (upstream.ok || upstream.status === 206) {
          res.status(upstream.status);
          for (const h of [
            'content-length',
            'content-range',
            'accept-ranges',
            'etag',
          ]) {
            const val = upstream.headers.get(h);
            if (val) res.setHeader(h, val);
          }
          res.setHeader('Content-Type', 'application/vnd.android.package-archive');
          res.setHeader('Content-Disposition', 'attachment; filename="fruvella-client.apk"');
          res.setHeader('Cache-Control', 'no-cache, must-revalidate');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          if (req.method === 'HEAD' || !upstream.body) {
            res.end();
            return;
          }
          const { Readable } = await import('stream');
          Readable.fromWeb(upstream.body as any).pipe(res);
          return;
        }
      } catch {
        // fall through to 404 page
      }
    }
    if (!activePath) {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res
        .status(404)
        .type('html')
        .send(
          '<!doctype html><html lang="bn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>FRUVELLA APK — fruvella.xyz</title><style>body{font-family:system-ui,sans-serif;background:#f7faf7;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}.box{max-width:400px;background:#fff;border:1px solid #e2e8f0;border-radius:24px;padding:28px;text-align:center}.btn{display:inline-block;margin-top:16px;padding:12px 22px;border-radius:12px;background:#C8102E;color:#fff;text-decoration:none;font-weight:700}</style></head><body><div class="box"><img src="/icon.svg" alt="FRUVELLA" width="68" height="68" style="border-radius:16px"/><h2 style="color:#C8102E;margin:12px 0 6px">FRUVELLA APK</h2><p style="font-size:14px;color:#475569;line-height:1.6">সাইন করা <b>fruvella-client.apk</b> ফাইলটি এখনো আপলোড করা হয়নি। অ্যাডমিন প্যানেল থেকে আপলোড করলেই এই লিংকে সরাসরি ডাউনলোড ও Install শুরু হবে।</p><a class="btn" href="/download/client">ডাউনলোড পেজে যান</a></div></body></html>'
        );
      return;
    }

    const stat = fs.statSync(activePath);
    const totalSize = stat.size;
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
    res.setHeader('Content-Disposition', 'attachment; filename="fruvella-client.apk"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');

    if (req.method === 'HEAD') {
      res.setHeader('Content-Length', String(totalSize));
      res.status(200).end();
      return;
    }

    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(String(range));
      if (!m) {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.status(416).end();
        return;
      }
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), totalSize - 1) : totalSize - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= totalSize) {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.status(416).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Content-Length', String(end - start + 1));
      fs.createReadStream(activePath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(totalSize));
    fs.createReadStream(activePath).pipe(res);
  };

  app.get('/download/client/fruvella-client.apk', handleApkDownload);
  app.head('/download/client/fruvella-client.apk', handleApkDownload);

  // Never serve SPA index.html for unknown /api/* paths
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'অনুরোধকৃত API পাওয়া যায়নি।' });
  });

  app.get('/version.json', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    const distVersionPath = path.resolve(process.cwd(), 'dist', 'version.json');
    if (fs.existsSync(distVersionPath)) {
      try {
        const raw = fs.readFileSync(distVersionPath, 'utf8');
        res.type('application/json').send(raw);
        return;
      } catch {
        // fallback to boot version
      }
    }
    res.json({ version: serverBootVersion, builtAt: serverBootIso });
  });

  // Redirect legacy ?portal=admin bookmark to standalone Admin App
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api/') && req.query.portal === 'admin') {
      return res.redirect('/admin');
    }
    return next();
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });

    app.get('/@vite/client', async (_req, res, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) return next();
        const patchedCode = result.code
          .replace('let isConnected = !invokeableTransport.connect;', 'let isConnected = true;')
          .replace(
            /let\s+wsTransport\s*=\s*createWebSocketModuleRunnerTransport\(\{[\s\S]*?\}\);/,
            'let wsTransport = { async connect() {}, async disconnect() {}, send() {} };'
          );
        return res
          .status(200)
          .set({
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'no-store',
          })
          .send(patchedCode);
      } catch {
        return next();
      }
    });

    app.get(['/admin', '/admin/*', '/admin.html'], async (req, res, next) => {
      try {
        const adminHtmlPath = path.resolve(process.cwd(), 'admin.html');
        if (!fs.existsSync(adminHtmlPath)) {
          return next();
        }
        const rawHtml = fs.readFileSync(adminHtmlPath, 'utf8');
        const html = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        res.status(200).set({
          'Content-Type': 'text/html',
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          Pragma: 'no-cache',
          Expires: '0',
        }).end(html);
      } catch (e) {
        next(e);
      }
    });

    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          const normalized = filePath.replace(/\\/g, '/');
          if (
            normalized.endsWith('/index.html') ||
            normalized.endsWith('/admin.html') ||
            normalized.endsWith('/version.json')
          ) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
            res.setHeader('Pragma', 'no-cache');
            res.setHeader('Expires', '0');
          } else if (normalized.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      })
    );
    app.get(['/admin', '/admin/*', '/admin.html'], (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      const adminDistPath = path.join(distDir, 'admin.html');
      if (fs.existsSync(adminDistPath)) {
        return res.sendFile(adminDistPath);
      }
      return res.status(404).send('Standalone Admin App bundle not found.');
    });
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FRUVELLA server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
