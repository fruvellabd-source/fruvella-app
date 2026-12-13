import Database from 'better-sqlite3';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

export const DB_PATH = path.join(DATA_DIR, 'fruvella.db');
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
      max_attempts INTEGER NOT NULL DEFAULT 5,
      issued_by_admin_id INTEGER,
      revoked_at TEXT,
      admin_approval_status TEXT NOT NULL DEFAULT 'admin_issued',
      approved_by INTEGER,
      created_at TEXT NOT NULL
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
  `);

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

  ensureColumn('otps', 'failed_attempts', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('otps', 'max_attempts', 'INTEGER NOT NULL DEFAULT 5');
  ensureColumn('otps', 'issued_by_admin_id', 'INTEGER');
  ensureColumn('otps', 'revoked_at', 'TEXT');

  ensureColumn('payment_accounts', 'approval_status', "TEXT NOT NULL DEFAULT 'approved'");

  ensureColumn('support_tickets', 'guest_session_id', 'TEXT');
  ensureColumn('support_tickets', 'guest_phone', 'TEXT');
  ensureColumn('support_tickets', 'problem_summary', 'TEXT');
  ensureColumn('support_tickets', 'accepted_at', 'TEXT');
  ensureColumn('support_tickets', 'unread_for_agent', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('support_tickets', 'unread_for_member', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('support_tickets', 'agent_replied', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('support_tickets', 'agent_requested_at', 'TEXT');
  ensureColumn('support_tickets', 'wait_notice_sent', 'INTEGER NOT NULL DEFAULT 0');
  db.prepare(
    `UPDATE support_tickets SET agent_requested_at = updated_at WHERE status = 'agent_requested' AND agent_requested_at IS NULL`
  ).run();

  ensureColumn('support_messages', 'action_type', 'TEXT');

  ensureColumn('products', 'total_return', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('products', 'max_per_user', 'INTEGER NOT NULL DEFAULT 10');
  ensureColumn('products', 'invite_bonus', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('products', 'upload_bonus', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('products', 'logo_badge', 'TEXT');

  ensureColumn('orders', 'total_days', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('orders', 'days_claimed', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('orders', 'invite_bonus_amount', 'REAL NOT NULL DEFAULT 0');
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
    slug: 'japanese-miyazaki-mango',
    name_bn: 'জাপানি মিয়াজাকি আম',
    name_en: 'Miyazaki Mango',
    origin_country: 'জাপান (মিয়াজাকি)',
    category: 'জাপানি প্রিমিয়াম',
    description_bn:
      'বিশ্বখ্যাত তাইয়ো নো তামাগো জাতের লালচে-বেগুনি মিয়াজাকি আম। আঁশবিহীন, মধুর মতো মিষ্টি ও সুগন্ধিযুক্ত।',
    weight_label: '১ পিস (প্রায় ৪৫০-৫০০ গ্রাম)',
    price: 3800,
    daily_return: 4000,
    total_return: 4000,
    cycle_days: 1,
    max_per_user: 3,
    invite_bonus: 150,
    upload_bonus: 100,
    logo_badge: 'প্রিমিয়াম আম',
    stock_qty: 18,
    availability_status: 'available',
    image_key: 'miyazaki_mango',
    custom_image_url: '/src/assets/images/fruit_miyazaki_mango_1796899497250.jpg',
    sort_order: 1,
  },
  {
    slug: 'japanese-shine-muscat',
    name_bn: 'জাপানি শাইন মাসকাট আঙুর',
    name_en: 'Shine Muscat',
    origin_country: 'জাপান (ওকায়ামা)',
    category: 'জাপানি প্রিমিয়াম',
    description_bn:
      'বীজহীন, খসখসে খোসাসহ রসালো পান্না-সবুজ আঙুর। অনন্য ফ্লোরাল ঘ্রাণ ও প্রাকৃতিক মিষ্টতায় ভরপুর।',
    weight_label: '১ গুচ্ছ (প্রায় ৭০০ গ্রাম)',
    price: 2650,
    daily_return: 2800,
    total_return: 2800,
    cycle_days: 1,
    max_per_user: 5,
    invite_bonus: 120,
    upload_bonus: 80,
    logo_badge: 'পান্না আঙুর',
    stock_qty: 24,
    availability_status: 'available',
    image_key: 'shine_muscat',
    custom_image_url: '/src/assets/images/fruit_shine_muscat_1796899497916.jpg',
    sort_order: 2,
  },
  {
    slug: 'japanese-premium-strawberry',
    name_bn: 'জাপানি প্রিমিয়াম স্ট্রবেরি',
    name_en: 'Premium Strawberry',
    origin_country: 'জাপান (সাগা ও তোচিগি)',
    category: 'জাপানি প্রিমিয়াম',
    description_bn:
      'হাতে বাছাইকৃত বিরল জাপানি প্রিমিয়াম স্ট্রবেরি, যাতে থাকে সতেজ সুবাস ও নরম মখমলি রসালো স্বাদ।',
    weight_label: '১২ পিস প্রিমিয়াম ট্রে (৩৫০ গ্রাম)',
    price: 3200,
    daily_return: 3380,
    total_return: 3380,
    cycle_days: 1,
    max_per_user: 4,
    invite_bonus: 130,
    upload_bonus: 90,
    logo_badge: 'সাগা স্ট্রবেরি',
    stock_qty: 15,
    availability_status: 'available',
    image_key: 'white_strawberry',
    custom_image_url: '/src/assets/images/fruit_white_strawberry_1796899499116.jpg',
    sort_order: 3,
  },
  {
    slug: 'japanese-cherry',
    name_bn: 'জাপানি চেরি',
    name_en: 'Japanese Cherry',
    origin_country: 'জাপান (ইয়ামাগাতা)',
    category: 'জাপানি প্রিমিয়াম',
    description_bn:
      'ইয়ামাগাতা অঞ্চলের বিখ্যাত সাটো-নিশিকি জাপানি চেরি। উজ্জ্বল রত্নের মতো রঙ এবং মিষ্টি-টক ভারসাম্যপূর্ণ রসালো স্বাদ।',
    weight_label: '৫০০ গ্রাম গিফট বক্স',
    price: 2950,
    daily_return: 3120,
    total_return: 3120,
    cycle_days: 1,
    max_per_user: 4,
    invite_bonus: 120,
    upload_bonus: 85,
    logo_badge: 'রত্ন চেরি',
    stock_qty: 14,
    availability_status: 'limited',
    image_key: 'japanese_cherry',
    custom_image_url: null,
    sort_order: 4,
  },
  {
    slug: 'blueberry',
    name_bn: 'ব্লুবেরি',
    name_en: 'Blueberry',
    origin_country: 'চিলি / পেরু (আমদানিকৃত)',
    category: 'বেরি ও অর্কিড',
    description_bn:
      'অ্যান্টিঅক্সিডেন্টে ভরপুর সতেজ ও বড় দানার প্রিমিয়াম ব্লুবেরি। প্রাতঃরাশ ও স্বাস্থ্যকর পুষ্টির আদর্শ ফল।',
    weight_label: '২৫০ গ্রাম প্যাক (২ প্যাক)',
    price: 1250,
    daily_return: 1330,
    total_return: 1330,
    cycle_days: 1,
    max_per_user: 6,
    invite_bonus: 80,
    upload_bonus: 50,
    logo_badge: 'তাজা ব্লুবেরি',
    stock_qty: 36,
    availability_status: 'available',
    image_key: 'blueberry',
    custom_image_url: null,
    sort_order: 5,
  },
  {
    slug: 'mangosteen',
    name_bn: 'ম্যানগোস্টিন',
    name_en: 'Mangosteen',
    origin_country: 'থাইল্যান্ড',
    category: 'থাই ও ট্রপিক্যাল',
    description_bn:
      'ফলের রানি খ্যাত থাই ম্যানগোস্টিন। গাঢ় বেগুনি খোসার ভেতর তুষারশুভ্র রসালো কোয়া ও সতেজ স্বাদ।',
    weight_label: '১ কেজি প্যাক',
    price: 1350,
    daily_return: 1440,
    total_return: 1440,
    cycle_days: 1,
    max_per_user: 6,
    invite_bonus: 90,
    upload_bonus: 60,
    logo_badge: 'ফলের রানি',
    stock_qty: 28,
    availability_status: 'available',
    image_key: 'thai_mangosteen',
    custom_image_url: null,
    sort_order: 6,
  },
  {
    slug: 'durian',
    name_bn: 'ডুরিয়ান',
    name_en: 'Durian',
    origin_country: 'থাইল্যান্ড / মালয়েশিয়া (মুসাং কিং)',
    category: 'থাই ও ট্রপিক্যাল',
    description_bn:
      'দক্ষিণ-পূর্ব এশিয়ার ফলের রাজা খ্যাত প্রিমিয়াম মুসাং কিং ডুরিয়ান। ক্রিমি, ঘন ও সমৃদ্ধ স্বাদের জন্য বিখ্যাত।',
    weight_label: '১ কেজি (ভ্যাকুয়াম সিল্ড কোয়া)',
    price: 3400,
    daily_return: 3600,
    total_return: 3600,
    cycle_days: 1,
    max_per_user: 3,
    invite_bonus: 140,
    upload_bonus: 95,
    logo_badge: 'মুসাং কিং',
    stock_qty: 12,
    availability_status: 'limited',
    image_key: 'durian',
    custom_image_url: null,
    sort_order: 7,
  },
  {
    slug: 'rambutan',
    name_bn: 'রাম্বুটান',
    name_en: 'Rambutan',
    origin_country: 'থাইল্যান্ড / মালয়েশিয়া',
    category: 'থাই ও ট্রপিক্যাল',
    description_bn:
      'টাটকা লাল আঁশযুক্ত থাই রাম্বুটান, লিচুর মতো সাদা স্বচ্ছ শাঁস ও প্রাকৃতিক মধুর মতো মিষ্টতা।',
    weight_label: '১ কেজি ঝুড়ি',
    price: 1080,
    daily_return: 1160,
    total_return: 1160,
    cycle_days: 1,
    max_per_user: 8,
    invite_bonus: 60,
    upload_bonus: 40,
    logo_badge: 'থাই রাম্বুটান',
    stock_qty: 40,
    availability_status: 'available',
    image_key: 'rambutan',
    custom_image_url: null,
    sort_order: 8,
  },
  {
    slug: 'kiwi-fruit',
    name_bn: 'কিউই ফল',
    name_en: 'Kiwi Fruit',
    origin_country: 'নিউজিল্যান্ড',
    category: 'বেরি ও অর্কিড',
    description_bn:
      'ভিটামিন সি-সমৃদ্ধ আসল নিউজিল্যান্ড জেসপ্রি কিউই ফল। টক-মিষ্টি ভারসাম্যপূর্ণ সতেজ স্বাদ।',
    weight_label: '৬ পিস প্যাক (প্রায় ৬০০ গ্রাম)',
    price: 1150,
    daily_return: 1230,
    total_return: 1230,
    cycle_days: 1,
    max_per_user: 6,
    invite_bonus: 75,
    upload_bonus: 50,
    logo_badge: 'জেসপ্রি কিউই',
    stock_qty: 35,
    availability_status: 'available',
    image_key: 'zespri_kiwi',
    custom_image_url: null,
    sort_order: 9,
  },
  {
    slug: 'avocado',
    name_bn: 'অ্যাভোকাডো',
    name_en: 'Avocado',
    origin_country: 'মেক্সিকো / অস্ট্রেলিয়া (হাস জাত)',
    category: 'বেরি ও অর্কিড',
    description_bn:
      'স্বাস্থ্যকর ফ্যাট ও পুষ্টিতে ভরপুর আমদানিকৃত প্রিমিয়াম হাস অ্যাভোকাডো। মাখনের মতো কোমল শাঁস।',
    weight_label: '১ কেজি (৪-৫ পিস)',
    price: 1480,
    daily_return: 1580,
    total_return: 1580,
    cycle_days: 1,
    max_per_user: 5,
    invite_bonus: 95,
    upload_bonus: 65,
    logo_badge: 'হাস অ্যাভোকাডো',
    stock_qty: 30,
    availability_status: 'available',
    image_key: 'avocado',
    custom_image_url: null,
    sort_order: 10,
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
    ['weekly_salary_enabled', 'true'],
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
    ['custom_logo_url', ''],
    ['admin_phone', ''],
    ['referral_tier_b_percent', '15'],
    ['referral_tier_c_percent', '7'],
    ['referral_tier_d_percent', '4'],
    ['referral_min_product_price', '0'],
    ['referral_require_referrer_product', 'false'],
    ['referral_referrer_min_product_price', '0'],
    ['referral_bonus_basis', 'daily_return'],
    ['support_agent_wait_seconds', '30'],
    ['catalog_v2_seeded', 'true'],
    ['last_daily_backup_date', ''],
    ['last_backup_status', 'ok'],
    ['config_version', String(Date.now())],
  ];

  const insertSetting = db.prepare(
    `INSERT OR IGNORE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`
  );
  for (const [k, v] of defaults) {
    insertSetting.run(k, v, now);
  }

  // Ensure withdraw_fee_percent upgrades from legacy 5% to 9% once
  if (!getSetting('withdraw_fee_9_migrated', '')) {
    if (getSetting('withdraw_fee_percent', '9') === '5') {
      setSetting('withdraw_fee_percent', '9');
    }
    setSetting('withdraw_fee_9_migrated', 'true');
  }

  // Enforce 1080-145867 product price range on any legacy rambutan or out-of-range seeded rows
  db.prepare(
    `UPDATE products SET price = 1080, daily_return = MAX(daily_return, 1160), total_return = MAX(total_return, 1160), updated_at = ?
     WHERE price < 1080`
  ).run(now);
  db.prepare(
    `UPDATE products SET price = 145867, updated_at = ? WHERE price > 145867`
  ).run(now);

  // Ensure the 10 requested exotic fruits are active; preserve any older products referenced by existing orders!
  const v2Flag = db
    .prepare(`SELECT value FROM app_settings WHERE key = 'catalog_v2_migrated'`)
    .get() as { value: string } | undefined;

  const productCount = (db.prepare(`SELECT COUNT(*) as c FROM products`).get() as { c: number }).c;

  if (productCount === 0 || !v2Flag) {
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
        total_return = CASE WHEN products.total_return = 0 THEN excluded.total_return ELSE products.total_return END,
        max_per_user = CASE WHEN products.max_per_user = 10 THEN excluded.max_per_user ELSE products.max_per_user END,
        invite_bonus = CASE WHEN products.invite_bonus = 0 THEN excluded.invite_bonus ELSE products.invite_bonus END,
        upload_bonus = CASE WHEN products.upload_bonus = 0 THEN excluded.upload_bonus ELSE products.upload_bonus END,
        logo_badge = COALESCE(products.logo_badge, excluded.logo_badge),
        image_key = excluded.image_key,
        custom_image_url = COALESCE(excluded.custom_image_url, products.custom_image_url),
        is_active = 1,
        sort_order = excluded.sort_order,
        updated_at = excluded.updated_at
    `);

    const v2Slugs = TEN_EXOTIC_FRUITS.map((f) => f.slug);
    const allExisting = db.prepare(`SELECT id, slug FROM products`).all() as Array<{
      id: number;
      slug: string;
    }>;

    // Deactivate old seed items that are not in the new 10 list (NEVER delete rows with orders!)
    for (const ex of allExisting) {
      if (!v2Slugs.includes(ex.slug)) {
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
      upsertFruit.run({ ...f, now });
    }
    setSetting('catalog_v2_migrated', 'true');
  }

  // Backfill total_return for any existing products that had 0
  db.prepare(`UPDATE products SET total_return = daily_return * cycle_days WHERE total_return = 0`).run();

  const notifCount = (db.prepare(`SELECT COUNT(*) as c FROM notifications`).get() as { c: number }).c;
  if (notifCount === 0) {
    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, is_read, created_at)
       VALUES (NULL, ?, ?, 'notice', 0, ?)`
    ).run(
      'FRUVELLA-তে স্বাগতম',
      'নতুন ১০টি বিদেশি প্রিমিয়াম ফল এখন পণ্য পৃষ্ঠায় উপলব্ধ। পণ্য সংগ্রহের পর প্রথম ২৪ ঘণ্টা অপেক্ষমাণ এবং পরবর্তী ২৪ ঘণ্টায় দৈনিক অর্থ গ্রহণ করতে পারবেন।',
      now
    );
  }
}

export function generateMemberCode(): string {
  const row = db.prepare(`SELECT MAX(id) as maxId FROM users`).get() as { maxId: number | null };
  const nextNum = 200201 + (row?.maxId ?? 0);
  return `FRV-${nextNum}`;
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

  const whereClause = userId ? `AND user_id = ?` : ``;
  const params = userId ? [userId] : [];

  const waitingOrders = db
    .prepare(
      `SELECT * FROM orders WHERE status = 'waiting_24h' AND first_24h_ends_at <= ? ${whereClause}`
    )
    .all(nowIso, ...params) as Array<any>;

  for (const ord of waitingOrders) {
    if (nowIso < ord.second_24h_ends_at) {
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
        `পণ্য সংগ্রহ #${ord.order_number} (${ord.product_name_bn})-এর প্রথম ২৪ ঘণ্টা সম্পন্ন হয়েছে। পরবর্তী ২৪ ঘণ্টার মধ্যে ৳${ord.daily_payout_amount} গ্রহণ করুন।`,
        nowIso
      );
    }
  }

  const fourHoursAheadIso = new Date(now.getTime() + 4 * 3600 * 1000).toISOString();
  const expiringOrders = db
    .prepare(
      `SELECT * FROM orders
       WHERE status = 'claim_window_open' AND expiry_notified = 0
         AND second_24h_ends_at <= ? AND second_24h_ends_at > ? ${whereClause}`
    )
    .all(fourHoursAheadIso, nowIso, ...params) as Array<any>;

  for (const ord of expiringOrders) {
    db.prepare(`UPDATE orders SET expiry_notified = 1 WHERE id = ?`).run(ord.id);
    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at)
       VALUES (?, ?, ?, 'product', ?)`
    ).run(
      ord.user_id,
      'অর্থ গ্রহণের সময় শেষ হতে চলেছে',
      `পণ্য সংগ্রহ #${ord.order_number}-এর অর্থ গ্রহণের সময় ৪ ঘণ্টার কম বাকি। অনুগ্রহ করে সময় শেষ হওয়ার আগেই গ্রহণ করুন।`,
      nowIso
    );
  }

  const missedOrders = db
    .prepare(
      `SELECT * FROM orders
       WHERE status IN ('waiting_24h', 'claim_window_open') AND second_24h_ends_at <= ? ${whereClause}`
    )
    .all(nowIso, ...params) as Array<any>;

  for (const ord of missedOrders) {
    db.prepare(`UPDATE orders SET status = 'missed_window' WHERE id = ?`).run(ord.id);
    db.prepare(
      `UPDATE daily_ledgers
       SET payment_status = 'missed_review', notes = 'দ্বিতীয় ২৪ ঘণ্টার নির্ধারিত সময় অতিক্রান্ত — নীতিমালা অনুযায়ী পর্যালোচনা তালিকাভুক্ত'
       WHERE order_id = ? AND payment_status IN ('waiting', 'claimable')`
    ).run(ord.id);
    db.prepare(
      `INSERT INTO notifications (user_id, title_bn, body_bn, category, created_at)
       VALUES (?, ?, ?, 'product', ?)`
    ).run(
      ord.user_id,
      'নির্ধারিত গ্রহণের সময় অতিক্রান্ত',
      `পণ্য সংগ্রহ #${ord.order_number}-এর দ্বিতীয় ২৪ ঘণ্টার সময়সীমা শেষ হয়েছে। নীতিমালা অনুযায়ী আপনার হিসাব পর্যালোচনা রেকর্ডে সংরক্ষিত আছে।`,
      nowIso
    );
  }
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

export async function ensureDailyBackup(force = false): Promise<{ created: boolean; filePath?: string; error?: string }> {
  const today = new Date().toISOString().slice(0, 10);
  const lastDate = getSetting('last_daily_backup_date', '');
  if (!force && lastDate === today) {
    return { created: false };
  }

  const BACKUP_DIR = path.join(DATA_DIR, 'backups');
  if (!fs.existsSync(BACKUP_DIR)) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
  }

  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const sqliteBackupPath = path.join(BACKUP_DIR, `fruvella-daily-${today}-${stamp}.db`);
    await db.backup(sqliteBackupPath);
    const created = createDatabaseBackup(`daily-auto-${today}`, 'system_scheduler');
    setSetting('last_daily_backup_date', today);
    setSetting('last_backup_status', `ok (${today})`);

    // Prune backup files older than 30 days
    const cutoffMs = Date.now() - 30 * 24 * 3600 * 1000;
    for (const fname of fs.readdirSync(BACKUP_DIR)) {
      const fpath = path.join(BACKUP_DIR, fname);
      try {
        const stat = fs.statSync(fpath);
        if (stat.isFile() && stat.mtimeMs < cutoffMs) {
          fs.unlinkSync(fpath);
        }
      } catch {
        // ignore individual file cleanup errors
      }
    }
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
}

export function restoreDatabaseBackup(snapshotPayload: any) {
  if (!snapshotPayload || typeof snapshotPayload !== 'object' || !snapshotPayload.tables) {
    throw new Error('অবৈধ ব্যাকআপ ফরম্যাট');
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

  const trx = db.transaction(() => {
    db.pragma('foreign_keys = OFF');
    for (const t of [...restoreOrder].reverse()) {
      if (Array.isArray(tables[t])) {
        db.prepare(`DELETE FROM ${t}`).run();
      }
    }
    for (const t of restoreOrder) {
      const rows = tables[t];
      if (!Array.isArray(rows) || rows.length === 0) continue;
      const cols = Object.keys(rows[0]);
      const placeholders = cols.map((c) => `@${c}`).join(', ');
      const stmt = db.prepare(`INSERT INTO ${t} (${cols.join(', ')}) VALUES (${placeholders})`);
      for (const r of rows) {
        stmt.run(r);
      }
    }
    db.pragma('foreign_keys = ON');
  });

  trx();
  bumpConfigVersion();
}
