export type UserRole = 'member' | 'agent' | 'admin';

export interface UserProfile {
  id: number;
  firebase_uid?: string | null;
  member_code: string;
  name: string;
  phone: string;
  role: UserRole;
  status: 'active' | 'suspended';
  suspension_reason?: string | null;
  must_change_password?: number;
  referral_code: string;
  referred_by_admin?: number;
  referred_by_code?: string | null;
  wallet_balance: number;
  topup_wallet_balance: number;
  pending_amount: number;
  received_amount: number;
  referral_bonus_total: number;
  product_bonus_total: number;
  referral_bonus_awarded?: number;
  is_migrated: number;
  legacy_member_id?: string | null;
  migration_verified: number;
  login_bonus_awarded?: number;
  agent_duty?: string | null;
  agent_permissions?: string | null;
  admin_permissions?: string | null;
  daily_claim_slot_ms?: number | null;
  created_at: string;
}

export interface Product {
  id: number;
  slug: string;
  name_bn: string;
  name_en: string;
  origin_country: string;
  category: string;
  description_bn: string;
  weight_label: string;
  price: number;
  daily_return: number;
  total_return: number;
  cycle_days: number;
  max_per_user: number;
  invite_bonus: number;
  upload_bonus: number;
  tier_b_bonus?: number | null;
  tier_c_bonus?: number | null;
  tier_d_bonus?: number | null;
  logo_badge?: string | null;
  stock_qty: number;
  availability_status: 'available' | 'limited' | 'out_of_stock';
  image_key: string;
  custom_image_url?: string | null;
  is_active: number;
  sort_order: number;
  updated_at?: string;
}

export interface OrderRecord {
  id: number;
  order_number: string;
  user_id: number;
  product_id: number;
  product_slug?: string | null;
  product_name_bn: string;
  product_name_en: string;
  product_price: number;
  quantity: number;
  total_amount: number;
  daily_payout_amount: number;
  total_days: number;
  days_claimed: number;
  product_bonus_amount: number;
  invite_bonus_amount?: number;
  bonus_eligible: number;
  status:
    | 'waiting_24h'
    | 'claim_window_open'
    | 'claim_pending_payout'
    | 'paused'
    | 'completed'
    | 'missed_window'
    | 'cancelled'
    | 'refunded';
  ordered_at: string;
  first_24h_ends_at: string;
  second_24h_ends_at: string;
  claim_anchor_at?: string | null;
  claim_anchor_ms?: number | null;
  term_ends_at?: string;
  claimed_at?: string | null;
  last_claimed_at?: string | null;
  claimed_today?: number | boolean;
  payout_verified_at?: string | null;
  transaction_number?: string | null;
  notes?: string | null;
  member_name?: string;
  member_phone?: string;
  member_code?: string;
}

export interface DailyLedgerEntry {
  id: number;
  ledger_date: string;
  order_id?: number | null;
  scheduled_amount: number;
  payment_status: 'waiting' | 'claimable' | 'pending_payout' | 'received' | 'missed_review';
  claimed_at?: string | null;
  transaction_number: string;
  notes?: string | null;
  created_at: string;
}

export interface TransactionRecord {
  id: number;
  tx_number: string;
  user_id: number;
  type: string;
  amount: number;
  balance_after: number;
  status: string;
  reference_id?: string | null;
  description_bn: string;
  created_at: string;
}

export interface PaymentAccount {
  id: number;
  user_id: number;
  method: 'bkash' | 'nagad';
  account_holder: string;
  account_number: string;
  approval_status?: string;
  is_primary: number;
  updated_at: string;
}

export interface PaymentChangeRequest {
  id: number;
  request_number: string;
  user_id: number;
  method: 'bkash' | 'nagad';
  account_holder: string;
  account_number: string;
  status: 'pending_admin' | 'approved' | 'rejected';
  admin_note?: string | null;
  created_at: string;
  reviewed_at?: string | null;
  member_name?: string;
  member_phone?: string;
  member_code?: string;
}

export interface PasswordResetRequest {
  id: number;
  request_number: string;
  user_id?: number | null;
  claimed_name: string;
  claimed_phone: string;
  claimed_balance: number;
  has_recent_tx: number;
  recent_tx_type?: string | null;
  recent_tx_info?: string | null;
  recent_tx_amount?: number | null;
  server_match_score: string;
  server_match_passed: number;
  otp_verified: number;
  status: 'awaiting_otp' | 'pending_admin' | 'issued' | 'rejected' | 'verification_failed';
  issued_temp_code_hint?: string | null;
  admin_note?: string | null;
  created_at: string;
  resolved_at?: string | null;
  member_code?: string | null;
}

export interface TopupRequest {
  id: number;
  request_number: string;
  user_id?: number;
  uid?: string;
  amount: number;
  channel?: 'bkash' | 'nagad';
  method?: 'bkash' | 'nagad';
  wallet_number?: string;
  target_number?: string;
  sender_number?: string | null;
  trx_id: string;
  status: 'pending' | 'approved' | 'rejected';
  verified_by?: 'ADMIN' | 'AI' | string;
  admin_note?: string | null;
  screenshot_url?: string | null;
  tx_screenshot_hash?: string;
  home_screenshot_hash?: string;
  record_screenshot_hash?: string;
  created_at: string;
  verified_at?: string | null;
  member_name?: string;
  member_phone?: string;
  member_code?: string;
  firebase_uid?: string;
  _firestoreOnly?: boolean;
}

export interface WithdrawRequest {
  id: number;
  request_number: string;
  user_id: number;
  amount: number;
  fee_amount: number;
  net_amount: number;
  method: 'bkash' | 'nagad';
  account_number: string;
  account_holder: string;
  status: 'pending' | 'approved' | 'rejected';
  admin_note?: string | null;
  created_at: string;
  processed_at?: string | null;
  member_name?: string;
  member_phone?: string;
  member_code?: string;
}

export interface NotificationItem {
  id: number;
  doc_id?: string;
  user_id?: number | null;
  title_bn: string;
  body_bn: string;
  category: string;
  is_read: number;
  requires_ack?: boolean;
  acknowledged_at?: string | null;
  deduct_meta?: {
    walletType?: string;
    walletLabel?: string;
    amount?: number;
    beforeBalance?: number;
    afterBalance?: number;
    dateTimeBn?: string;
    txNumber?: string;
  } | null;
  created_at: string;
}

export interface SupportTicket {
  id: number;
  ticket_number: string;
  user_id?: number | null;
  guest_phone?: string | null;
  is_guest?: boolean | number;
  problem_summary?: string | null;
  status: 'ai_active' | 'agent_requested' | 'agent_active' | 'resolution_proposed' | 'resolved';
  ai_paused: number;
  unanswered_repeat_count: number;
  assigned_agent_id?: number | null;
  assigned_agent_name?: string | null;
  accepted_at?: string | null;
  resolution_confirmed_at?: string | null;
  unread_for_agent?: number;
  unread_for_member?: number;
  agent_replied?: number;
  agent_requested_at?: string | null;
  wait_notice_sent?: number;
  agent_handoff_stage?: 'idle' | 'awaiting_confirm_connect' | 'awaiting_details' | 'awaiting_confirm_complete' | 'transferred';
  agent_handoff_details?: string | null;
  ai_transfer_summary?: string | null;
  queue_position?: number | null;
  admin_typing?: boolean;
  admin_typing_at?: string | null;
  total_waiting?: number;
  created_at: string;
  updated_at: string;
  member_name?: string;
  member_phone?: string;
  member_code?: string;
  messages?: SupportMessage[];
}

export type SupportNavTarget =
  | 'topup'
  | 'withdraw'
  | 'products'
  | 'my_products'
  | 'target'
  | 'invite'
  | 'link_payment'
  | 'transactions';

export interface SupportMessage {
  id: number;
  ticket_id: number;
  sender_type: 'member' | 'ai' | 'agent' | 'system' | 'user';
  sender_id?: number | null;
  sender_name: string;
  content: string;
  media_url?: string | null;
  media_type?: 'image' | 'video' | null;
  media_name?: string | null;
  is_unanswered_by_ai: number;
  action_type?: 'forgot_password' | 'escalate_agent' | 'confirm_agent_handoff' | 'app_telegram_cta' | null;
  nav_target?: SupportNavTarget | null;
  is_archived?: number;
  is_hidden?: number;
  archived_at?: string | null;
  archived_by?: string | null;
  doc_id?: string | null;
  client_id?: string | null;
  delivery_status?: 'sent' | 'queued' | 'failed';
  created_at: string;
}

export interface ConfigSnapshot {
  id: number;
  version_id: string;
  config_version: string;
  created_by: string;
  summary_bn: string;
  created_at: string;
}

export interface SystemErrorLog {
  id: number | string;
  source: string;
  action: string;
  user_id?: number | null;
  uid?: string | null;
  severity: 'error' | 'warn' | 'critical';
  message: string;
  details_json?: string | null;
  created_at: string;
}

export interface AdminReferralCode {
  id: number;
  code: string;
  label: string;
  is_active: number;
  expires_at?: string | null;
  max_uses?: number | null;
  used_count: number;
  allow_ai_share: number;
  created_by: string;
  revoked_at?: string | null;
  created_at: string;
}

export interface ReferralHistoryItem {
  id: number;
  member_code: string;
  name: string;
  phone: string;
  referred_by_code?: string | null;
  referred_by_admin: number;
  referrer_name?: string | null;
  referrer_member_code?: string | null;
  referral_bonus_awarded: number;
  created_at: string;
}

export type MerchantAccountType = 'personal' | 'agent' | 'payment';

export interface MerchantEntry {
  id: string;
  number: string;
  label?: string;
  account_type?: MerchantAccountType;
  enabled: boolean;
  isPrimary?: boolean;
}
