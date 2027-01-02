import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { evaluateFixedCycleSchedule, resolveOrderPurchaseBaseMs } from '../src/lib/unifiedClaimSchedule.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export const DB_PATH = process.env.FRUVELLA_DB_PATH
  ? path.resolve(process.env.FRUVELLA_DB_PATH)
  : path.join(DATA_DIR, 'fruvella.db');
export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('foreign_keys = ON');

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      firebase_uid TEXT,
      member_code TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      phone TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      temp_password_hash TEXT,
      must_change_password INTEGER NOT NULL DEFAULT 0,
      role TEXT NOT NULL DEFAULT 'member',
      status TEXT NOT NULL DEFAULT 'active',
      suspension_reason TEXT,
      failed_login_attempts INTEGER NOT NULL DEFAULT 0,
      login_cooldown_until TEXT,
      referral_code TEXT UNIQUE NOT NULL,
      referred_by_user_id INTEGER,
      referred_by_admin INTEGER NOT NULL DEFAULT 0,
      referred_by_code TEXT,
      referral_bonus_awarded INTEGER NOT NULL DEFAULT 0,
      wallet_balance REAL NOT NULL DEFAULT 0,
      topup_wallet_balance REAL NOT NULL DEFAULT 0,
      pending_amount REAL NOT NULL DEFAULT 0,
      received_amount REAL NOT NULL DEFAULT 0,
      referral_bonus_total REAL NOT NULL DEFAULT 0,
      product_bonus_total REAL NOT NULL DEFAULT 0,
      is_migrated INTEGER NOT NULL DEFAULT 0,
      legacy_member_id TEXT,
      migration_verified INTEGER NOT NULL DEFAULT 0,
      login_bonus_awarded INTEGER NOT NULL DEFAULT 0,
      agent_duty TEXT,
      agent_permissions TEXT,
      admin_permissions TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (referred_by_user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS account_status_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      previous_status TEXT NOT NULL,
      new_status TEXT NOT NULL,
      reason TEXT NOT NULL,
      changed_by_user_id INTEGER,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS deleted_members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      firebase_uid TEXT,
      phone TEXT NOT NULL,
      member_code TEXT,
      deleted_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      method TEXT NOT NULL,
      account_holder TEXT NOT NULL,
      account_number TEXT NOT NULL,
      bank_name TEXT,
      branch_name TEXT,
      routing_number TEXT,
      is_primary INTEGER NOT NULL DEFAULT 1,
      verified_via_otp_id INTEGER,
      approval_status TEXT NOT NULL DEFAULT 'approved',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS payment_change_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_number TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL,
      method TEXT NOT NULL,
      account_holder TEXT NOT NULL,
      account_number TEXT NOT NULL,
      bank_name TEXT,
      branch_name TEXT,
      routing_number TEXT,
      otp_id INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending_admin',
      admin_note TEXT,
      reviewed_by INTEGER,
      reviewed_at TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS otps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      phone TEXT NOT NULL,
      purpose TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      failed_attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      issued_by_admin_id INTEGER,
      revoked_at TEXT,
      admin_approval_status TEXT NOT NULL DEFAULT 'admin_issued',
      approved_by INTEGER,
      reset_token_used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS otp_rate_limits (
      limit_key TEXT PRIMARY KEY,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      blocked_until TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT UNIQUE NOT NULL,
      name_bn TEXT NOT NULL,
      name_en TEXT NOT NULL,
      origin_country TEXT NOT NULL,
      category TEXT NOT NULL,
      description_bn TEXT NOT NULL,
      weight_label TEXT NOT NULL,
      price REAL NOT NULL,
      daily_return REAL NOT NULL DEFAULT 0,
      total_return REAL NOT NULL DEFAULT 0,
      cycle_days INTEGER NOT NULL DEFAULT 1,
      max_per_user INTEGER NOT NULL DEFAULT 10,
      invite_bonus REAL NOT NULL DEFAULT 0,
      upload_bonus REAL NOT NULL DEFAULT 0,
      logo_badge TEXT,
      stock_qty INTEGER NOT NULL DEFAULT 0,
      availability_status TEXT NOT NULL DEFAULT 'available',
      image_key TEXT NOT NULL,
      custom_image_url TEXT,
      is_active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_number TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL,
      product_id INTEGER NOT NULL,
      product_name_bn TEXT NOT NULL,
      product_name_en TEXT NOT NULL,
      product_price REAL NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 1,
      total_amount REAL NOT NULL,
      daily_payout_amount REAL NOT NULL,
      total_days INTEGER NOT NULL DEFAULT 1,
      days_claimed INTEGER NOT NULL DEFAULT 0,
      product_bonus_amount REAL NOT NULL DEFAULT 0,
      invite_bonus_amount REAL NOT NULL DEFAULT 0,
      bonus_eligible INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      ordered_at TEXT NOT NULL,
      first_24h_ends_at TEXT NOT NULL,
      second_24h_ends_at TEXT NOT NULL,
      claimed_at TEXT,
      payout_verified_at TEXT,
      transaction_number TEXT,
      expiry_notified INTEGER NOT NULL DEFAULT 0,
      notes TEXT,
      is_migrated INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (product_id) REFERENCES products(id)
    );

    CREATE TABLE IF NOT EXISTS daily_ledgers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ledger_date TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      order_id INTEGER,
      scheduled_amount REAL NOT NULL,
      payment_status TEXT NOT NULL,
      claimed_at TEXT,
      transaction_number TEXT UNIQUE NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tx_number TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      amount REAL NOT NULL,
      balance_after REAL NOT NULL,
      status TEXT NOT NULL,
      reference_id TEXT,
      description_bn TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS topup_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_number TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      channel TEXT NOT NULL,
      wallet_number TEXT NOT NULL,
      trx_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      admin_note TEXT,
      created_at TEXT NOT NULL,
      verified_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS withdraw_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_number TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      fee_amount REAL NOT NULL,
      net_amount REAL NOT NULL,
      method TEXT NOT NULL,
      account_number TEXT NOT NULL,
      account_holder TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      admin_note TEXT,
      created_at TEXT NOT NULL,
      processed_at TEXT,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      title_bn TEXT NOT NULL,
      body_bn TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'notice',
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_number TEXT UNIQUE NOT NULL,
      user_id INTEGER,
      guest_session_id TEXT,
      guest_phone TEXT,
      problem_summary TEXT,
      status TEXT NOT NULL DEFAULT 'ai_active',
      ai_paused INTEGER NOT NULL DEFAULT 0,
      unanswered_repeat_count INTEGER NOT NULL DEFAULT 0,
      last_topic_key TEXT,
      assigned_agent_id INTEGER,
      accepted_at TEXT,
      resolution_confirmed_at TEXT,
      unread_for_agent INTEGER NOT NULL DEFAULT 0,
      unread_for_member INTEGER NOT NULL DEFAULT 0,
      agent_replied INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id INTEGER NOT NULL,
      sender_type TEXT NOT NULL,
      sender_id INTEGER,
      sender_name TEXT NOT NULL,
      content TEXT NOT NULL,
      is_unanswered_by_ai INTEGER NOT NULL DEFAULT 0,
      action_type TEXT,
      created_at TEXT NOT NULL,
      FOREIGN KEY (ticket_id) REFERENCES support_tickets(id)
    );

    CREATE TABLE IF NOT EXISTS password_reset_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_number TEXT UNIQUE NOT NULL,
      user_id INTEGER,
      claimed_name TEXT NOT NULL,
      claimed_phone TEXT NOT NULL,
      claimed_balance REAL NOT NULL,
      has_recent_tx INTEGER NOT NULL DEFAULT 0,
      recent_tx_type TEXT,
      recent_tx_info TEXT,
      recent_tx_amount REAL,
      server_match_score TEXT NOT NULL,
      server_match_passed INTEGER NOT NULL DEFAULT 0,
      otp_verified INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'awaiting_otp',
      issued_temp_code_hint TEXT,
      reviewed_by INTEGER,
      admin_note TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS legacy_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      legacy_member_id TEXT UNIQUE NOT NULL,
      phone TEXT NOT NULL,
      name TEXT NOT NULL,
      legacy_balance REAL NOT NULL DEFAULT 0,
      legacy_orders_json TEXT NOT NULL DEFAULT '[]',
      legacy_referrals_json TEXT NOT NULL DEFAULT '[]',
      legacy_bonuses REAL NOT NULL DEFAULT 0,
      legacy_transactions_json TEXT NOT NULL DEFAULT '[]',
      legacy_due REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'staged',
      migrated_user_id INTEGER,
      verified_by_admin_id INTEGER,
      verified_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor_user_id INTEGER,
      actor_name TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT NOT NULL,
      target_id TEXT NOT NULL,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      backup_name TEXT NOT NULL,
      created_by TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS weekly_salary_claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      week_key TEXT NOT NULL,
      tier_count INTEGER NOT NULL,
      reward_amount REAL NOT NULL,
      claimed_at TEXT NOT NULL,
      UNIQUE(user_id, week_key, tier_count),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS target_claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      cycle_index INTEGER NOT NULL,
      reward_amount REAL NOT NULL,
      claimed_at TEXT NOT NULL,
      UNIQUE(user_id, cycle_index),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS admin_referral_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      label TEXT NOT NULL DEFAULT 'অফিসিয়াল অ্যাডমিন কোড',
      is_active INTEGER NOT NULL DEFAULT 1,
      expires_at TEXT,
      max_uses INTEGER,
      used_count INTEGER NOT NULL DEFAULT 0,
      allow_ai_share INTEGER NOT NULL DEFAULT 1,
      created_by TEXT NOT NULL DEFAULT 'FRUVELLA প্রধান অ্যাডমিন',
      revoked_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_media_hashes (
      media_url TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS used_screenshot_hashes (
      sha256 TEXT PRIMARY KEY,
      ticket_id INTEGER,
      trx_id TEXT,
      user_id INTEGER,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_recharge_sessions (
      ticket_id INTEGER PRIMARY KEY,
      user_id INTEGER,
      stage TEXT NOT NULL DEFAULT 'idle',
      state_json TEXT,
      account_phone TEXT,
      sender_number TEXT,
      trx_id TEXT,
      tx_screenshot_url TEXT,
      tx_screenshot_hash TEXT,
      home_screenshot_url TEXT,
      home_screenshot_hash TEXT,
      record_screenshot_url TEXT,
      record_screenshot_hash TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS idempotency_keys (
      idempotency_key TEXT PRIMARY KEY,
      route TEXT NOT NULL,
      actor_id INTEGER NOT NULL,
      status_code INTEGER NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS timed_bonus_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      slot_key TEXT UNIQUE NOT NULL,
      drop_date TEXT NOT NULL,
      slot_hour INTEGER NOT NULL,
      max_claims INTEGER NOT NULL DEFAULT 50000,
      claimed_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS timed_bonus_claims (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code_id INTEGER NOT NULL,
      code TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      amount REAL NOT NULL,
      claimed_at TEXT NOT NULL,
      UNIQUE(code_id, user_id),
      FOREIGN KEY (code_id) REFERENCES timed_bonus_codes(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    );

    CREATE TABLE IF NOT EXISTS config_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      version_id TEXT UNIQUE NOT NULL,
      config_version TEXT NOT NULL,
      created_by TEXT NOT NULL,
      summary_bn TEXT NOT NULL,
      settings_json TEXT NOT NULL,
      products_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS error_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      action TEXT NOT NULL,
      user_id INTEGER,
      uid TEXT,
      severity TEXT NOT NULL DEFAULT 'error',
      message TEXT NOT NULL,
      details_json TEXT,
      created_at TEXT NOT NULL
    );
  `);

  try {
    db.exec(`DROP TABLE IF EXISTS users_new;`);
  } catch {}

  // Preserve deleted_members tombstones across server restarts so deleted sessions remain blocked.

  ensureMigrations();
  seedInitialSettingsAndCatalog();
}

function ensureColumn(table: string, column: string, definition: string) {
  const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(
    (c) => c.name
  );
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function ensureMigrations() {
  ensureColumn('users', 'temp_password_hash', 'TEXT');
  ensureColumn('users', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('users', 'suspension_reason', 'TEXT');
  ensureColumn('users', 'agent_duty', 'TEXT');
  ensureColumn('users', 'agent_permissions', 'TEXT');
  ensureColumn('users', 'admin_permissions', 'TEXT');
  ensureColumn('users', 'login_bonus_awarded', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('users', 'firebase_uid', 'TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_firebase_uid ON users(firebase_uid) WHERE firebase_uid IS NOT NULL`);
  ensureColumn('users', 'referred_by_admin', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('users', 'referred_by_code', 'TEXT');
  ensureColumn('users', 'referred_by_user_id', 'INTEGER');
  ensureColumn('users', 'referred_by_id', 'INTEGER');
  try {
    db.exec(`
      UPDATE users SET referred_by_id = referred_by_user_id WHERE referred_by_id IS NULL AND referred_by_user_id IS NOT NULL;
      UPDATE users SET referred_by_user_id = referred_by_id WHERE referred_by_user_id IS NULL AND referred_by_id IS NOT NULL;
    `);
    db.prepare(
      `DELETE FROM error_logs WHERE message LIKE '%referred_by_id%' OR (action LIKE '%/target/status%' AND message LIKE '%no such column%')`
    ).run();
    db.prepare(`UPDATE app_settings SET value = '9' WHERE key = 'referral_tier_b_percent' AND value IS NULL`).run();
    db.prepare(`UPDATE app_settings SET value = '6' WHERE key = 'referral_tier_c_percent' AND value IS NULL`).run();
    db.prepare(`UPDATE app_settings SET value = '3' WHERE key = 'referral_tier_d_percent' AND value IS NULL`).run();
  } catch {}

  ensureColumn('otps', 'failed_attempts', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('otps', 'max_attempts', 'INTEGER NOT NULL DEFAULT 3');
  ensureColumn('otps', 'issued_by_admin_id', 'INTEGER');
  ensureColumn('otps', 'revoked_at', 'TEXT');
  ensureColumn('otps', 'reset_token_used_at', 'TEXT');

  ensureColumn('payment_accounts', 'approval_status', "TEXT NOT NULL DEFAULT 'approved'");

  ensureColumn('topup_requests', 'sender_number', 'TEXT');
  ensureColumn('topup_requests', 'verified_by', 'TEXT');
  ensureColumn('topup_requests', 'screenshot_url', 'TEXT');

  ensureColumn('support_tickets', 'guest_session_id', 'TEXT');
  ensureColumn('support_tickets', 'guest_phone', 'TEXT');
  ensureColumn('support_tickets', 'problem_summary', 'TEXT');
  ensureColumn('support_tickets', 'accepted_at', 'TEXT');
  ensureColumn('support_tickets', 'unread_for_agent', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('support_tickets', 'unread_for_member', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('support_tickets', 'agent_replied', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('support_tickets', 'agent_requested_at', 'TEXT');
  ensureColumn('support_tickets', 'wait_notice_sent', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('support_tickets', 'agent_handoff_stage', "TEXT NOT NULL DEFAULT 'idle'");
  ensureColumn('support_tickets', 'agent_handoff_details', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('support_tickets', 'ai_transfer_summary', "TEXT NOT NULL DEFAULT ''");
  db.prepare(
    `UPDATE support_tickets SET agent_requested_at = updated_at WHERE status = 'agent_requested' AND agent_requested_at IS NULL`
  ).run();

  ensureColumn('support_messages', 'action_type', 'TEXT');
  ensureColumn('support_messages', 'nav_target', 'TEXT');
  ensureColumn('support_messages', 'media_url', 'TEXT');
  ensureColumn('support_messages', 'media_type', 'TEXT');
  ensureColumn('support_messages', 'media_name', 'TEXT');
  ensureColumn('support_messages', 'is_archived', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('support_messages', 'is_hidden', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('support_messages', 'archived_at', 'TEXT');
  ensureColumn('support_messages', 'archived_by', 'TEXT');

  ensureColumn('products', 'total_return', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('products', 'max_per_user', 'INTEGER NOT NULL DEFAULT 10');
  ensureColumn('products', 'invite_bonus', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('products', 'upload_bonus', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('products', 'tier_b_bonus', 'REAL');
  ensureColumn('products', 'tier_c_bonus', 'REAL');
  ensureColumn('products', 'tier_d_bonus', 'REAL');
  ensureColumn('products', 'logo_badge', 'TEXT');

  ensureColumn('support_recharge_sessions', 'state_json', 'TEXT');
  ensureColumn('support_media_hashes', 'owner_user_id', 'INTEGER');
  ensureColumn('support_media_hashes', 'ticket_id', 'INTEGER');

  ensureColumn('users', 'firebase_auth_email', 'TEXT');
  ensureColumn('deleted_members', 'firebase_uid', 'TEXT');
  ensureColumn('deleted_members', 'member_code', 'TEXT');
  ensureColumn('deleted_members', 'deleted_at', 'TEXT');

  ensureColumn('orders', 'total_days', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('orders', 'days_claimed', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('orders', 'invite_bonus_amount', 'REAL NOT NULL DEFAULT 0');

  // Performance indexes for 300-500+ concurrent members (instant pagination, search, filters, claims)
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_users_role_id ON users(role, id DESC);
    CREATE INDEX IF NOT EXISTS idx_users_role_status_id ON users(role, status, id DESC);
    CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone);
    CREATE INDEX IF NOT EXISTS idx_users_member_code ON users(member_code);
    CREATE INDEX IF NOT EXISTS idx_users_referral_code ON users(referral_code);
    CREATE INDEX IF NOT EXISTS idx_users_referred_by_user ON users(referred_by_user_id);
    CREATE INDEX IF NOT EXISTS idx_users_referred_by_code ON users(referred_by_code);
    CREATE INDEX IF NOT EXISTS idx_deleted_members_uid ON deleted_members(firebase_uid);
    CREATE INDEX IF NOT EXISTS idx_deleted_members_phone ON deleted_members(phone);
    CREATE INDEX IF NOT EXISTS idx_orders_user_status ON orders(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_orders_status_first24 ON orders(status, first_24h_ends_at);
    CREATE INDEX IF NOT EXISTS idx_topups_user_status ON topup_requests(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_topups_status_id ON topup_requests(status, id DESC);
    CREATE INDEX IF NOT EXISTS idx_withdrawals_user_status ON withdraw_requests(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_withdrawals_status_id ON withdraw_requests(status, id DESC);
    CREATE INDEX IF NOT EXISTS idx_transactions_user_created ON transactions(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_transactions_type_status ON transactions(type, status);
  `);
}

export function logSystemError(
  source: string,
  action: string,
  details: {
    userId?: number | null;
    uid?: string | null;
    severity?: 'error' | 'warn' | 'critical';
    message: string;
    extra?: Record<string, any>;
  }
) {
  try {
    db.prepare(
      `INSERT INTO error_logs (source, action, user_id, uid, severity, message, details_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      String(source || 'server').slice(0, 80),
      String(action || 'unknown').slice(0, 100),
      details.userId ?? null,
      details.uid ?? null,
      details.severity || 'error',
      String(details.message || 'Unknown error').slice(0, 500),
      details.extra ? JSON.stringify(details.extra).slice(0, 4000) : null,
      new Date().toISOString()
    );
  } catch (err) {
    console.error('Failed to record system error log:', err);
  }
}

export function saveConfigSnapshot(createdBy: string, summaryBn: string): { versionId: string; configVersion: string } {
  const settings = getAllSettings();
  const products = db.prepare(`SELECT * FROM products ORDER BY price ASC, sort_order ASC, id ASC`).all();
  const configVersion = String(settings.config_version || Date.now());
  const versionId = `CFG-${Date.now()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO config_snapshots (version_id, config_version, created_by, summary_bn, settings_json, products_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(
    versionId,
    configVersion,
    String(createdBy || 'Admin').slice(0, 120),
    String(summaryBn || 'অ্যাডমিন কনফিগারেশন আপডেট').slice(0, 300),
    JSON.stringify(settings),
    JSON.stringify(products),
    now
  );
  return { versionId, configVersion };
}

export function bumpConfigVersion() {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES ('config_version', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(String(Date.now()), now);
}

export function getSetting(key: string, fallback = ''): string {
  const row = db.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : fallback;
}

export function setSetting(key: string, value: string) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, now);
}

export function getAllSettings(): Record<string, string> {
  const rows = db.prepare(`SELECT key, value FROM app_settings`).all() as Array<{
    key: string;
    value: string;
  }>;
  const out: Record<string, string> = {};
  for (const r of rows) {
    if (
      r.key === 'admin_password_hash' ||
      r.key === 'admin_recovery_code_hash' ||
      r.key === 'persisted_session_secret'
    ) {
      continue;
    }
    out[r.key] = r.value;
  }
  return out;
}

const TEN_EXOTIC_FRUITS = [
  {
    slug: 'yubari-king-crown-melon',
    name_bn: 'হোক্কাইডো ইউবারি কিং মেলন',
    name_en: 'Hokkaido Yubari King Melon',
    origin_country: 'জাপান (হোক্কাইডো)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'জাপানের হোক্কাইডোর বিখ্যাত নিখুঁত জালিকাকার খোলসযুক্ত ইউবারি কিং মেলন। উজ্জ্বল কমলা রসালো শাঁস ও রাজকীয় সুঘ্রাণে অনন্য।',
    weight_label: '১ পিস (প্রায় ১.৮ কেজি)',
    price: 134000,
    daily_return: 5435.65,
    total_return: 288089.45,
    cycle_days: 53,
    max_per_user: 1,
    invite_bonus: 4500,
    upload_bonus: 2980,
    logo_badge: 'ইউবারি কিং',
    stock_qty: 500,
    availability_status: 'limited',
    image_key: 'yubari_melon',
    custom_image_url: '/src/assets/images/fruit_yubari_melon_1797237943008.jpg',
    sort_order: 10,
  },
  {
    slug: 'ruby-roman-grapes',
    name_bn: 'ইশিকাওয়া রুবি রোমান আঙুর',
    name_en: 'Ishikawa Ruby Roman Grapes',
    origin_country: 'জাপান (ইশিকাওয়া)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'বিশ্বের অন্যতম বিরল ও বড় দানার গভীর লাল রুবি রোমান আঙুর। মধুর মতো প্রাকৃতিক মিষ্টতা ও রসালো স্বাদে অতুলনীয়।',
    weight_label: '১ গুচ্ছ (প্রায় ৮৫০ গ্রাম)',
    price: 98500,
    daily_return: 4230,
    total_return: 211500,
    cycle_days: 50,
    max_per_user: 1,
    invite_bonus: 2800,
    upload_bonus: 1700,
    logo_badge: 'রুবি রোমান',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'ruby_roman',
    custom_image_url: '/src/assets/images/fruit_ruby_roman_1797237942414.jpg',
    sort_order: 9,
  },
  {
    slug: 'densuke-black-watermelon',
    name_bn: 'হোক্কাইডো ডেনসুকে ব্ল্যাক তরমুজ',
    name_en: 'Densuke Black Watermelon',
    origin_country: 'জাপান (তোহমা)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'বিরল চকচকে কালো খোলসের জাপানি ডেনসুকে তরমুজ। ভেতরে গাঢ় লাল খসখসে শাঁস ও সতেজ মিষ্টি রস।',
    weight_label: '১ পিস (প্রায় ৭ কেজি)',
    price: 68000,
    daily_return: 2750,
    total_return: 143000,
    cycle_days: 52,
    max_per_user: 1,
    invite_bonus: 1410,
    upload_bonus: 1000,
    logo_badge: 'ডেনসুকে ব্ল্যাক',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'densuke_melon',
    custom_image_url: '/src/assets/images/fruit_densuke_melon_1797237940857.jpg',
    sort_order: 8,
  },
  {
    slug: 'sekai-ichi-royal-apple',
    name_bn: 'আওমোরি সেকাই ইচি রয়্যাল আপেল',
    name_en: 'Sekai Ichi Royal Apple',
    origin_country: 'জাপান (আওমোরি)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'পৃথিবীর সেরা হিসেবে খ্যাত বৃহৎ আকারের আওমোরি সেকাই ইচি আপেল। মচমচে ক্রিমি শাঁস ও পরিমিত মধুসদৃশ স্বাদ।',
    weight_label: '১ পিস (প্রায় ৯৫০ গ্রাম)',
    price: 42000,
    daily_return: 1780.86,
    total_return: 89043,
    cycle_days: 50,
    max_per_user: 1,
    invite_bonus: 980,
    upload_bonus: 720,
    logo_badge: 'সেকাই ইচি',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'sekai_apple',
    custom_image_url: '/src/assets/images/fruit_sekai_apple_1797237942553.jpg',
    sort_order: 7,
  },
  {
    slug: 'heligan-saffron-pineapple',
    name_bn: 'হেলিগান গোল্ডেন কুইন আনারস',
    name_en: 'Heligan Golden Queen Pineapple',
    origin_country: 'যুক্তরাজ্য ও মরিশাস',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'বিশেষ গ্রিনহাউজে চাষকৃত সোনালি কুইন আনারস। কোমল আঁশবিহীন সোনালি শাঁস ও সুগন্ধি মিষ্টতার জন্য সমাদৃত।',
    weight_label: '১ পিস (প্রায় ১.৪ কেজি)',
    price: 24670,
    daily_return: 1015.69,
    total_return: 51800.19,
    cycle_days: 51,
    max_per_user: 1,
    invite_bonus: 650,
    upload_bonus: 480,
    logo_badge: 'গোল্ডেন কুইন',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'gold_pineapple',
    custom_image_url: '/src/assets/images/fruit_gold_pineapple_1797237943144.jpg',
    sort_order: 6,
  },
  {
    slug: 'dekopon-sumo-citrus',
    name_bn: 'কুমামোতো সুমো ডেকোপন কমলা',
    name_en: 'Dekopon Sumo Citrus',
    origin_country: 'জাপান (কুমামোতো)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'বীজহীন বড় আকারের জাপানি সুমো ডেকোপন কমলা। সহজে খোসা ছাড়ানো যায় এবং প্রতিটি কোয়া অত্যন্ত রসালো ও মিষ্টি।',
    weight_label: '৪ পিস বক্স (প্রায় ১.২ কেজি)',
    price: 16800,
    daily_return: 681,
    total_return: 34731,
    cycle_days: 51,
    max_per_user: 1,
    invite_bonus: 360,
    upload_bonus: 240,
    logo_badge: 'সুমো কমলা',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'sumo_citrus',
    custom_image_url: '/src/assets/images/fruit_sumo_citrus_1797237942270.jpg',
    sort_order: 5,
  },
  {
    slug: 'taiyo-tamago-red-mango',
    name_bn: 'তাইয়ো-নো-তামাগো মিয়াজাকি আম',
    name_en: 'Taiyo no Tamago Mango',
    origin_country: 'জাপান (মিয়াজাকি)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'সূর্যের ডিম খ্যাত লাল-সোনালি মিয়াজাকি আম। সম্পূর্ণ আঁশবিহীন, মখমলি নরম শাঁস ও চমৎকার প্রাকৃতিক সুবাস।',
    weight_label: '১ পিস (প্রায় ৫০০ গ্রাম)',
    price: 9880,
    daily_return: 404.2,
    total_return: 20210,
    cycle_days: 50,
    max_per_user: 1,
    invite_bonus: 290,
    upload_bonus: 180,
    logo_badge: 'মিয়াজাকি আম',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'miyazaki_mango',
    custom_image_url: '/src/assets/images/fruit_miyazaki_mango_1796899497250.jpg',
    sort_order: 4,
  },
  {
    slug: 'white-jewel-strawberry',
    name_bn: 'সাগা হোয়াইট জুয়েল স্ট্রবেরি',
    name_en: 'White Jewel Strawberry',
    origin_country: 'জাপান (সাগা)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'বিরল সাদা-গোলাপি রঙের সাগা হোয়াইট জুয়েল স্ট্রবেরি। কম অ্যাসিড ও ক্রিমি ফ্লোরাল সুবাসযুক্ত রসালো স্বাদ।',
    weight_label: '১২ পিস ট্রে (৪০০ গ্রাম)',
    price: 3950,
    daily_return: 161.5,
    total_return: 8236.5,
    cycle_days: 51,
    max_per_user: 1,
    invite_bonus: 150,
    upload_bonus: 90,
    logo_badge: 'হোয়াইট জুয়েল',
    stock_qty: 1000,
    availability_status: 'available',
    image_key: 'white_strawberry',
    custom_image_url: '/src/assets/images/fruit_white_strawberry_1796899499116.jpg',
    sort_order: 2,
  },
  {
    slug: 'okayama-emerald-muscat',
    name_bn: 'ওকায়ামা এমারেল্ড মাসকাট আঙুর',
    name_en: 'Okayama Emerald Muscat',
    origin_country: 'জাপান (ওকায়ামা)',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'বীজহীন পান্না-সবুজ ওকায়ামা শাইন মাসকাট আঙুর। মচমচে খোসা ও মধুসদৃশ ফ্লোরাল ঘ্রাণে ভরপুর।',
    weight_label: '১ গুচ্ছ (প্রায় ৭৫০ গ্রাম)',
    price: 5900,
    daily_return: 244,
    total_return: 12200,
    cycle_days: 50,
    max_per_user: 1,
    invite_bonus: 210,
    upload_bonus: 130,
    logo_badge: 'শাইন মাসকাট',
    stock_qty: 999,
    availability_status: 'available',
    image_key: 'shine_muscat',
    custom_image_url: '/src/assets/images/fruit_shine_muscat_1796899497916.jpg',
    sort_order: 3,
  },
  {
    slug: 'tropical-ruby-dragon-kiwi',
    name_bn: 'রেড ড্রাগন ও জেসপ্রি গোল্ডেন কিউই',
    name_en: 'Red Dragon & Gold Kiwi',
    origin_country: 'ভিয়েতনাম ও নিউজিল্যান্ড',
    category: 'সব প্রিমিয়াম ফল',
    description_bn:
      'অ্যান্টিঅক্সিডেন্ট সমৃদ্ধ ভিয়েতনামি লাল ড্রাগন ফল ও নিউজিল্যান্ড জেসপ্রি গোল্ডেন কিউইয়ের স্বাস্থ্যকর কম্বো প্যাক।',
    weight_label: '১ কেজি কম্বো প্যাক',
    price: 1080,
    daily_return: 47.5,
    total_return: 2375,
    cycle_days: 50,
    max_per_user: 1,
    invite_bonus: 120,
    upload_bonus: 0,
    logo_badge: 'ড্রাগন ও কিউই',
    stock_qty: 1499,
    availability_status: 'available',
    image_key: 'dragon_kiwi',
    custom_image_url: '/src/assets/images/fruit_dragon_kiwi_1796899499502.jpg',
    sort_order: 1,
  },
];

function seedInitialSettingsAndCatalog() {
  const now = new Date().toISOString();

  // Persistent session signing secret stored safely in DB if env not set, so restarts don't log out users!
  if (!getSetting('persisted_session_secret', '')) {
    setSetting('persisted_session_secret', crypto.randomBytes(32).toString('hex'));
  }

  // Unique separate referral code for Admin
  if (!getSetting('admin_referral_code', '')) {
    let admCode = `ADM-${crypto.randomInt(100000, 999999)}`;
    while (db.prepare(`SELECT id FROM users WHERE referral_code = ?`).get(admCode)) {
      admCode = `ADM-${crypto.randomInt(100000, 999999)}`;
    }
    setSetting('admin_referral_code', admCode);
  }

  // Ensure primary admin_referral_code exists in admin_referral_codes table
  const primaryAdmCode = getSetting('admin_referral_code', '');
  const admCodesCount = (db.prepare(`SELECT COUNT(*) as c FROM admin_referral_codes`).get() as { c: number }).c;
  if (admCodesCount === 0 && primaryAdmCode) {
    db.prepare(
      `INSERT OR IGNORE INTO admin_referral_codes (code, label, is_active, allow_ai_share, created_by, created_at)
       VALUES (?, 'প্রধান অফিসিয়াল কোড', 1, 1, 'FRUVELLA প্রধান অ্যাডমিন', ?)`
    ).run(primaryAdmCode.toUpperCase(), now);
  }

  const defaults: Array<[string, string]> = [
    ['referral_bonus_amount', '120'],
    ['product_bonus_amount', '80'],
    ['login_bonus_enabled', 'true'],
    ['login_bonus_amount', '200'],
    ['ai_referral_code_share_enabled', 'true'],
    ['agent_referral_code_share_enabled', 'true'],
    ['withdraw_fee_percent', '9'],
    ['withdraw_time_label', '২৪ থেকে ৪৮ ঘণ্টা'],
    ['min_withdraw', '200'],
    ['max_withdraw', '50000'],
    ['min_topup', '200'],
    ['first_window_hours', '24'],
    ['second_window_hours', '24'],
    [
      'missed_window_policy',
      'নির্ধারিত দ্বিতীয় ২৪ ঘণ্টার মধ্যে অর্থ গ্রহণ না করলে উক্ত দিনের প্রাপ্যতা স্বয়ংক্রিয়ভাবে বাতিল হয় না; বরং পূর্বঘোষিত নীতিমালা অনুযায়ী পর্যালোচনা তালিকায় যুক্ত হয়।',
    ],
    ['bkash_merchant', '01750060973'],
    ['nagad_merchant', '01750060973'],
    ['bkash_merchants_list', JSON.stringify(['01750060973'])],
    ['nagad_merchants_list', JSON.stringify(['01750060973'])],
    [
      'bkash_merchants_config',
      JSON.stringify([{ id: 'bk1', number: '01750060973', label: 'মূল বিকাশ', enabled: true, isPrimary: true }]),
    ],
    [
      'nagad_merchants_config',
      JSON.stringify([{ id: 'ng1', number: '01750060973', label: 'মূল নগদ', enabled: true, isPrimary: true }]),
    ],
    ['bkash_enabled', 'true'],
    ['nagad_enabled', 'true'],
    ['bkash_selection_mode', 'rotate'],
    ['nagad_selection_mode', 'rotate'],
    ['bkash_rotate_idx', '0'],
    ['nagad_rotate_idx', '0'],
    ['topup_enabled', 'true'],
    ['withdraw_enabled', 'true'],
    ['orders_enabled', 'true'],
    ['registration_enabled', 'true'],
    ['referral_bonus_enabled', 'true'],
    ['weekly_salary_enabled', 'false'],
    ['live_support_enabled', 'true'],
    ['maintenance_mode', 'false'],
    ['maintenance_message', 'সিস্টেম আপডেট ও রক্ষণাবেক্ষণ কাজ চলছে। অনুগ্রহ করে কিছুক্ষণ পর পুনরায় চেষ্টা করুন।'],
    ['otp_require_admin_approval', 'true'],
    ['password_reset_require_admin', 'true'],
    ['ai_enabled', 'true'],
    ['ai_custom_instructions', 'সহজ বাংলায় ভদ্রভাবে উত্তর দিন এবং কখনোই সদস্যের ব্যালেন্স পরিবর্তন করবেন না।'],
    [
      'support_quick_topics',
      JSON.stringify(['বিকাশ / নগদ পেমেন্ট নিয়ম', '২৪ ঘণ্টা লভ্যাংশ নিয়ম']),
    ],
    ['app_announcement', 'FRUVELLA-তে স্বাগতম! নতুন ১০টি প্রিমিয়াম বিদেশি ফল এখন পণ্য পৃষ্ঠায় উপলব্ধ।'],
    ['site_base_url', 'https://fruvella.xyz'],
    ['telegram_enabled', 'false'],
    ['custom_logo_url', ''],
    ['admin_phone', ''],
    ['referral_tier_b_percent', '9'],
    ['referral_tier_c_percent', '6'],
    ['referral_tier_d_percent', '3'],
    ['referral_tier_b_amount', ''],
    ['referral_tier_c_amount', ''],
    ['referral_tier_d_amount', ''],
    ['referral_min_product_price', '0'],
    ['referral_require_referrer_product', 'false'],
    ['referral_referrer_min_product_price', '0'],
    ['referral_bonus_basis', 'daily_return'],
    ['support_agent_wait_seconds', '30'],
    ['catalog_v2_seeded', 'true'],
    ['last_daily_backup_date', ''],
    ['last_backup_status', 'ok'],
    ['config_version', '1'],
    ['target_days', '10'],
    ['target_recharge_amount', '70000'],
    ['target_bonus_amount', '8000'],
  ];

  const SEED_ISO = '2025-01-01T00:00:00.000Z';
  const insertSetting = db.prepare(
    `INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`
  );
  for (const [k, v] of defaults) {
    insertSetting.run(k, v, SEED_ISO);
  }

  // Permanently keep Weekly Salary Bonus disabled
  if (getSetting('weekly_salary_enabled', 'false') !== 'false') {
    setSetting('weekly_salary_enabled', 'false');
  }

  // Ensure withdraw_fee_percent upgrades from legacy 5% to 9% once
  if (!getSetting('withdraw_fee_9_migrated', '')) {
    if (getSetting('withdraw_fee_percent', '9') === '5') {
      setSetting('withdraw_fee_percent', '9');
    }
    setSetting('withdraw_fee_9_migrated', 'true');
  }

  // One-time Admin registration reset (v2): clears old Admin lock/credentials ONCE while keeping ALL member data untouched
  if (!getSetting('admin_registration_reset_v2_done', '')) {
    db.prepare(
      `DELETE FROM app_settings WHERE key IN ('admin_claimed', 'admin_phone', 'admin_password_hash', 'admin_recovery_code_hash', 'admin_firebase_uid')`
    ).run();
    setSetting('admin_claimed', 'false');
    setSetting('admin_phone', '');
    setSetting('admin_registration_reset_v2_done', 'true');
  }

  // Safe migration: decouple old primary Admin registration role from phone 01612886777 while keeping Member account, ৳200 balance & transactions intact!
  if (!getSetting('old_admin_01612886777_decoupled_v1', '')) {
    db.prepare(
      `UPDATE users SET role = 'member' WHERE phone = '01612886777' AND role = 'admin' AND member_code NOT LIKE 'SADM-%'`
    ).run();
    setSetting('old_admin_01612886777_decoupled_v1', 'true');
  }

  // Ensure verified 4-5 min single-use OTPs immediately save bKash/Nagad unless Admin turns extra approval queue ON
  if (!getSetting('otp_payment_direct_v3', '')) {
    setSetting('otp_require_admin_approval', 'false');
    setSetting('otp_payment_direct_v3', 'true');
  }

  // Preserve admin-configured product prices on server restart (no forced clamping).

  // Replace previous catalog cleanly with 10 new luxury foreign fruits (1,080 - 1,34,000 BDT); preserve older products ONLY if referenced by existing orders!
  const v3Flag = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'catalog_v3_migrated'`)
    .get() as { value: string } | undefined;

  const productCount = (db.prepare(`SELECT COUNT(*) as c FROM products`).get() as { c: number }).c;

  if (productCount === 0 || !v3Flag) {
    const upsertFruit = db.prepare(`
      INSERT INTO products (
        slug, name_bn, name_en, origin_country, category, description_bn,
        weight_label, price, daily_return, total_return, cycle_days, max_per_user,
        invite_bonus, upload_bonus, logo_badge, stock_qty,
        availability_status, image_key, custom_image_url, is_active, sort_order,
        created_at, updated_at
      ) VALUES (
        @slug, @name_bn, @name_en, @origin_country, @category, @description_bn,
        @weight_label, @price, @daily_return, @total_return, @cycle_days, @max_per_user,
        @invite_bonus, @upload_bonus, @logo_badge, @stock_qty,
        @availability_status, @image_key, @custom_image_url, 1, @sort_order,
        @now, @now
      )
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
        logo_badge = excluded.logo_badge,
        image_key = excluded.image_key,
        custom_image_url = excluded.custom_image_url,
        is_active = 1,
        sort_order = excluded.sort_order,
        updated_at = excluded.updated_at
    `);

    const v3Slugs = TEN_EXOTIC_FRUITS.map((f) => f.slug);
    const allExisting = db.prepare(`SELECT id, slug FROM products`).all() as Array<{
      id: number;
      slug: string;
    }>;

    // Remove unused older products cleanly (NEVER delete rows referenced by real orders!)
    for (const ex of allExisting) {
      if (!v3Slugs.includes(ex.slug)) {
        const orderRefs = (
          db.prepare(`SELECT COUNT(*) as c FROM orders WHERE product_id = ?`).get(ex.id) as {
            c: number;
          }
        ).c;
        if (orderRefs === 0) {
          db.prepare(`DELETE FROM products WHERE id = ?`).run(ex.id);
        } else {
          db.prepare(`UPDATE products SET is_active = 0 WHERE id = ?`).run(ex.id);
        }
      }
    }

    for (const f of TEN_EXOTIC_FRUITS) {
      upsertFruit.run({ ...f, now: SEED_ISO });
    }
    setSetting('catalog_v3_migrated', 'true');
  }

  // Backfill total_return for any existing products that had 0
  db.prepare(`UPDATE products SET total_return = daily_return * cycle_days WHERE total_return = 0`).run();

  // Replace legacy placeholder/region/split category strings with 'সব প্রিমিয়াম ফল'
  const updateProdCat = db.prepare(`UPDATE products SET category = ? WHERE id = ?`);
  const existingCatRows = db
    .prepare(`SELECT id, slug, category FROM products`)
    .all() as Array<{ id: number; slug: string; category: string }>;
  const legacySet = new Set([
    '',
    'পণ্যের নাম',
    'সব ফল',
    'অন্যান্য ফল',
    'বিদেশি ফল',
    'ড্রাগন ও কিউই',
    'স্ট্রবেরি',
    'আঙুর',
    'আম',
    'কমলা',
    'আনারস',
    'আপেল',
    'তরমুজ',
    'মেলন',
    'এক্সোটিক ট্রপিক্যাল',
    'জাপানি প্রিমিয়াম',
    'জাপানি প্রিমিয়াম',
    'ইউরোপ ও দ্বীপ ফল',
    'জাপানি রয়্যাল ফল',
    'জাপানি রয়্যাল ফল',
  ]);
  for (const row of existingCatRows) {
    const clean = String(row.category || '').trim();
    if (legacySet.has(clean)) {
      updateProdCat.run('সব প্রিমিয়াম ফল', row.id);
    }
  }

  const notifCount = (db.prepare(`SELECT COUNT(*) as c FROM notifications`).get() as { c: number }).c;
  if (notifCount === 0) {
    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, is_read, created_at)
       VALUES (NULL, ?, ?, 'notice', 0, ?)`
    ).run(
      'FRUVELLA-তে স্বাগতম',
      'নতুন ১০টি বিদেশি প্রিমিয়াম ফল এখন পণ্য পৃষ্ঠায় উপলব্ধ। পণ্য সংগ্রহের পর প্রথম ২৪ ঘণ্টা অপেক্ষমাণ এবং পরবর্তী ২৪ ঘণ্টায় দৈনিক অর্থ গ্রহণ করতে পারবেন।',
      SEED_ISO
    );
  }
}

export function generateMemberCode(): string {
  const row = db.prepare(`SELECT MAX(id) as maxId FROM users`).get() as { maxId: number | null };
  let seqMax = Number(row?.maxId ?? 0);
  try {
    const seqRow = db
      .prepare(`SELECT seq FROM sqlite_sequence WHERE name = 'users'`)
      .get() as { seq: number } | undefined;
    if (seqRow && Number(seqRow.seq) > seqMax) {
      seqMax = Number(seqRow.seq);
    }
  } catch {
    // ignore if sqlite_sequence not yet created
  }
  let candidateNum = 200201 + seqMax;
  let candidate = `FRV-${candidateNum}`;
  while (
    db.prepare(`SELECT id FROM users WHERE member_code = ?`).get(candidate) ||
    db.prepare(`SELECT id FROM deleted_members WHERE member_code = ?`).get(candidate)
  ) {
    candidateNum += 1;
    candidate = `FRV-${candidateNum}`;
  }
  return candidate;
}

export function generateReferralCode(): string {
  return String(crypto.randomInt(100000, 999999));
}

export function generateUniqueCode(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
}

export function evaluateOrderWindows(userId?: number) {
  const now = new Date();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const firstHours = Math.max(1, Number(getSetting('first_window_hours', '24')) || 24);

  const whereClause = userId ? `AND user_id = ?` : ``;
  const params = userId ? [userId] : [];

  const waitingOrders = db
    .prepare(
      `SELECT * FROM orders WHERE status = 'waiting_24h' AND first_24h_ends_at <= ? ${whereClause}`
    )
    .all(nowIso, ...params) as Array<any>;

  for (const ord of waitingOrders) {
    const purchaseMs = resolveOrderPurchaseBaseMs({
      orderedAtMs: ord.ordered_at ? Date.parse(String(ord.ordered_at)) : NaN,
      storedFirstMs: ord.first_24h_ends_at ? Date.parse(String(ord.first_24h_ends_at)) : NaN,
      fallbackAnchorMs: ord.claim_anchor_ms ? Number(ord.claim_anchor_ms) : undefined,
      firstHours,
    });
    const latestClaimMs = ord.claimed_at ? Date.parse(String(ord.claimed_at)) : NaN;
    const sched = evaluateFixedCycleSchedule({
      purchaseMs,
      latestClaimMs: Number.isFinite(latestClaimMs) ? latestClaimMs : undefined,
      nowMs,
      daysClaimed: Math.max(0, Number(ord.days_claimed || 0)),
      totalDays: Math.max(1, Number(ord.total_days || 1)),
      firstHours,
    });
    if (!sched.canClaim) {
      continue;
    }

    db.prepare(`UPDATE orders SET status = 'claim_window_open' WHERE id = ?`).run(ord.id);
    db.prepare(
      `UPDATE daily_ledgers SET payment_status = 'claimable' WHERE order_id = ? AND payment_status = 'waiting'`
    ).run(ord.id);
    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at)
       VALUES (?, ?, ?, 'product', ?)`
    ).run(
      ord.user_id,
      'অর্থ গ্রহণের সময় শুরু হয়েছে',
      `পণ্য সংগ্রহ #${ord.order_number} (${ord.product_name_bn})-এর ২৪ ঘণ্টা সম্পন্ন হয়েছে। এখনই ৳${ord.daily_payout_amount} গ্রহণ করতে পারবেন।`,
      nowIso
    );
  }

  // Zero auto-cancellation and zero expiry scares: orders stay active forever until claimed.
}

export function createDatabaseBackup(backupName: string, createdBy: string) {
  const tables = [
    'app_settings',
    'users',
    'account_status_history',
    'payment_accounts',
    'payment_change_requests',
    'products',
    'orders',
    'daily_ledgers',
    'transactions',
    'topup_requests',
    'withdraw_requests',
    'notifications',
    'support_tickets',
    'support_messages',
    'password_reset_requests',
    'legacy_migrations',
    'admin_audit_logs',
    'admin_referral_codes',
  ];

  const snapshot: Record<string, any[]> = {};
  for (const table of tables) {
    snapshot[table] = db.prepare(`SELECT * FROM ${table}`).all();
  }

  const now = new Date().toISOString();
  const snapshotJson = JSON.stringify({
    version: '2.0',
    exportedAt: now,
    tables: snapshot,
  });

  const BACKUP_DIR = path.join(DATA_DIR, 'backups');
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }
  const safeSlug = backupName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const jsonFilePath = path.join(BACKUP_DIR, `${safeSlug}_${Date.now()}.json`);
  try {
    fs.writeFileSync(jsonFilePath, snapshotJson, 'utf8');
  } catch (err) {
    console.error('Failed writing JSON backup file:', err);
  }

  const info = db
    .prepare(
      `INSERT INTO backups (backup_name, created_by, snapshot_json, created_at) VALUES (?, ?, ?, ?)`
    )
    .run(backupName, createdBy, snapshotJson, now);

  setSetting('last_backup_status', 'ok');
  return {
    id: info.lastInsertRowid,
    backup_name: backupName,
    created_at: now,
    snapshotJson,
    filePath: jsonFilePath,
  };
}

const AUTO_BACKUP_RETENTION_DAYS = 7;
let _dailyBackupInFlight: Promise<{ created: boolean; skipped?: boolean; filePath?: string; error?: string }> | null = null;

function isProtectedDatabaseFileName(fname: string): boolean {
  const lower = fname.toLowerCase();
  return (
    lower === 'fruvella.db' ||
    lower === 'fruvella.db-wal' ||
    lower === 'fruvella.db-shm' ||
    lower === 'fruvella.db-journal'
  );
}

function hasTodayAutoBackupOnDisk(backupDir: string, today: string): boolean {
  if (!fs.existsSync(backupDir)) return false;
  try {
    const entries = fs.readdirSync(backupDir);
    const dbPrefix = `fruvella-daily-${today}-`;
    const jsonPrefix = `daily-auto-${today}_`;
    return entries.some(
      (name) =>
        (name.startsWith(dbPrefix) && name.endsWith('.db')) ||
        (name.startsWith(jsonPrefix) && name.endsWith('.json'))
    );
  } catch {
    return false;
  }
}

function pruneOldBackupFiles(backupDir: string, retentionDays = AUTO_BACKUP_RETENTION_DAYS): string[] {
  const deleted: string[] = [];
  if (!fs.existsSync(backupDir)) return deleted;
  const resolvedBase = path.resolve(backupDir);
  const cutoffMs = Date.now() - retentionDays * 24 * 3600 * 1000;
  for (const fname of fs.readdirSync(resolvedBase)) {
    if (isProtectedDatabaseFileName(fname)) continue;
    const isAutoBackup =
      (fname.startsWith('fruvella-daily-') && fname.endsWith('.db')) ||
      (fname.startsWith('daily-auto-') && fname.endsWith('.json'));
    if (!isAutoBackup) continue;
    const fpath = path.resolve(resolvedBase, fname);
    if (!fpath.startsWith(resolvedBase + path.sep)) continue;
    try {
      const stat = fs.statSync(fpath);
      if (stat.isFile() && stat.mtimeMs < cutoffMs) {
        fs.unlinkSync(fpath);
        deleted.push(fname);
      }
    } catch {
      // ignore individual file cleanup errors
    }
  }
  return deleted;
}

export async function ensureDailyBackup(
  force = false
): Promise<{ created: boolean; skipped?: boolean; filePath?: string; error?: string }> {
  if (_dailyBackupInFlight) {
    return _dailyBackupInFlight;
  }

  _dailyBackupInFlight = (async () => {
    const today = new Date().toISOString().slice(0, 10);
    const BACKUP_DIR = path.join(DATA_DIR, 'backups');
    if (!fs.existsSync(BACKUP_DIR)) {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
    }

    const lastDate = getSetting('last_daily_backup_date', '');
    const alreadyExistsToday = lastDate === today || hasTodayAutoBackupOnDisk(BACKUP_DIR, today);
    if (!force && alreadyExistsToday) {
      if (lastDate !== today) {
        setSetting('last_daily_backup_date', today);
      }
      pruneOldBackupFiles(BACKUP_DIR, AUTO_BACKUP_RETENTION_DAYS);
      return { created: false, skipped: true };
    }

    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const sqliteBackupPath = path.join(BACKUP_DIR, `fruvella-daily-${today}-${stamp}.db`);
      await db.backup(sqliteBackupPath);
      const created = createDatabaseBackup(`daily-auto-${today}`, 'system_scheduler');
      setSetting('last_daily_backup_date', today);
      setSetting('last_backup_status', `ok (${today})`);

      // Keep last 7 days of auto backups and prune older files (never touches fruvella.db / WAL / SHM)
      pruneOldBackupFiles(BACKUP_DIR, AUTO_BACKUP_RETENTION_DAYS);
      return { created: true, filePath: created.filePath || sqliteBackupPath };
    } catch (err: any) {
      const message = err?.message || 'Daily backup failed';
      setSetting('last_backup_status', `error: ${message}`);
      try {
        db.prepare(
          `INSERT INTO notifications (user_id, title_bn, body_bn, category, is_read, created_at)
           VALUES (NULL, ?, ?, 'system_alert', 0, ?)`
        ).run(
          'দৈনিক ডেটাবেজ ব্যাকআপ সতর্কতা',
          `স্বয়ংক্রিয় ডেটাবেজ ব্যাকআপে ত্রুটি হয়েছে: ${message}`,
          new Date().toISOString()
        );
      } catch {
        // ignore notification write failure
      }
      return { created: false, error: message };
    }
  })().finally(() => {
    _dailyBackupInFlight = null;
  });

  return _dailyBackupInFlight;
}

export function restoreDatabaseBackup(snapshotPayload: any) {
  if (
    !snapshotPayload ||
    typeof snapshotPayload !== 'object' ||
    Array.isArray(snapshotPayload) ||
    !snapshotPayload.tables ||
    typeof snapshotPayload.tables !== 'object' ||
    Array.isArray(snapshotPayload.tables)
  ) {
    throw new Error('অবৈধ ব্যাকআপ ফরম্যাট: সঠিক tables অবজেক্ট পাওয়া যায়নি।');
  }

  const tables = snapshotPayload.tables as Record<string, any[]>;
  const restoreOrder = [
    'app_settings',
    'users',
    'account_status_history',
    'payment_accounts',
    'payment_change_requests',
    'products',
    'orders',
    'daily_ledgers',
    'transactions',
    'topup_requests',
    'withdraw_requests',
    'notifications',
    'support_tickets',
    'support_messages',
    'password_reset_requests',
    'legacy_migrations',
    'admin_audit_logs',
    'admin_referral_codes',
  ];

  // Validate backup contains at least one recognized table with array data
  const validPresentTables = restoreOrder.filter((t) => Array.isArray(tables[t]));
  if (validPresentTables.length === 0) {
    throw new Error('ব্যাকআপ ফাইলে পুনরুদ্ধারযোগ্য কোনো বৈধ টেবিল পাওয়া যায়নি।');
  }

  // Pre-build real column allowlist per table so corrupt/injected column names fail cleanly before deleting anything
  const tableColumns = new Map<string, Set<string>>();
  for (const t of validPresentTables) {
    const info = db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>;
    tableColumns.set(t, new Set(info.map((c) => c.name)));
  }

  // Validate every row structure before starting destructive DELETEs
  const preparedRows = new Map<string, { cols: string[]; rows: Record<string, any>[] }>();
  for (const t of validPresentTables) {
    const rows = tables[t];
    const allowedCols = tableColumns.get(t)!;
    if (rows.length === 0) {
      preparedRows.set(t, { cols: [], rows: [] });
      continue;
    }
    const cleanRows: Record<string, any>[] = [];
    const colSet = new Set<string>();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r || typeof r !== 'object' || Array.isArray(r)) {
        throw new Error(`ব্যাকআপ ফাইলের "${t}" টেবিলের ${i + 1} নম্বর সারি অবৈধ।`);
      }
      const filtered: Record<string, any> = {};
      for (const k of Object.keys(r)) {
        if (!allowedCols.has(k)) continue;
        colSet.add(k);
        const val = r[k];
        if (val === undefined) {
          filtered[k] = null;
        } else if (val !== null && typeof val === 'object') {
          filtered[k] = JSON.stringify(val);
        } else {
          filtered[k] = val;
        }
      }
      cleanRows.push(filtered);
    }
    const cols = Array.from(colSet);
    if (cols.length === 0) {
      throw new Error(`ব্যাকআপ ফাইলের "${t}" টেবিলে কোনো বৈধ কলাম পাওয়া যায়নি।`);
    }
    for (const r of cleanRows) {
      for (const c of cols) {
        if (!(c in r)) r[c] = null;
      }
    }
    preparedRows.set(t, { cols, rows: cleanRows });
  }

  const trx = db.transaction(() => {
    for (const t of [...validPresentTables].reverse()) {
      db.prepare(`DELETE FROM ${t}`).run();
    }
    for (const t of validPresentTables) {
      const entry = preparedRows.get(t);
      if (!entry || entry.rows.length === 0) continue;
      const placeholders = entry.cols.map((c) => `@${c}`).join(', ');
      const stmt = db.prepare(`INSERT INTO ${t} (${entry.cols.join(', ')}) VALUES (${placeholders})`);
      for (const r of entry.rows) {
        stmt.run(r);
      }
    }
  });

  db.pragma('foreign_keys = OFF');
  try {
    trx();
  } finally {
    db.pragma('foreign_keys = ON');
  }
  bumpConfigVersion();
}
