import assert from 'node:assert/strict';
import fs from 'node:fs';

// Phase 0 Structural & Invariant Verification against firebase-blueprint.json & firestore.rules
const blueprint = JSON.parse(fs.readFileSync('./firebase-blueprint.json', 'utf8'));
const rulesText = fs.readFileSync('./firestore.rules', 'utf8');

const requiredCollections = [
  '/members/{uid}',
  '/phone_index/{phoneId}',
  '/members/{uid}/orders/{orderNumber}',
  '/orders/{orderNumber}',
  '/admins/{uid}',
  '/admin_registry/lock',
  '/admin_registry/primary',
  '/admin_registry/lock_v2',
  '/admin_registry/primary_v2',
  '/public_config/payment_channels',
  '/public_config/maintenance',
  '/public_config/app_settings',
  '/products/{productSlug}',
  '/error_logs/{logId}',
  '/config_snapshots/{versionId}',
];
for (const col of requiredCollections) {
  assert.ok(blueprint.firestore[col], `Blueprint missing collection ${col}`);
}

assert.ok(rulesText.includes("rules_version = '2';"), 'Rules must specify rules_version = 2');
assert.ok(rulesText.includes('match /{document=**} {\n      allow read, write: if false;'), 'Missing global default-deny catch-all');
assert.ok(rulesText.includes('email_verified == true'), 'Admin email rule must enforce email_verified == true');
assert.ok(rulesText.includes('isValidMemberProfile(incoming(), uid)'), 'Member rule must enforce isValidMemberProfile');
assert.ok(rulesText.includes('!exists(/databases/$(database)/documents/phone_index/$(phoneId))'), 'Phone index must prevent duplicates');
assert.ok(rulesText.includes('existsAfter(/databases/$(database)/documents/phone_index/$(incoming().phone))'), 'Member create must require atomic phone_index write');
assert.ok(rulesText.includes('match /admin_registry/lock_v2'), 'Missing /admin_registry/lock_v2 match block');
assert.ok(rulesText.includes('allow update, delete: if false;'), 'Admin lock_v2 must permanently forbid update and delete');
assert.ok(rulesText.includes('!exists(/databases/$(database)/documents/admin_registry/lock_v2)'), 'Admin lock_v2 and primary_v2 must enforce one-time creation');
assert.ok(rulesText.includes('isValidPaymentChannelsConfig(incoming())'), 'Payment channels must validate schema & bounds');
assert.ok(rulesText.includes('isValidMaintenanceConfig(incoming())'), 'Maintenance config must validate schema & bounds');
assert.ok(rulesText.includes('isValidProductDoc(incoming(), productSlug)'), 'Products collection must validate ProductDoc bounds (1080..134000)');
assert.ok(rulesText.includes('isValidAppSettingsConfig(incoming())'), 'App settings must validate schema & bounds');
assert.ok(rulesText.includes('data.bkash_entries.size() <= 25'), 'bKash entries array must be bounded');
assert.ok(rulesText.includes('data.nagad_entries.size() <= 25'), 'Nagad entries array must be bounded');
assert.ok(rulesText.includes("!('phone' in incoming())"), 'Public member_referral_index must never expose phone PII');
assert.ok(rulesText.includes("match /messages/{msgId}"), 'Support messages rule block must exist');
assert.ok(rulesText.includes("hasOnly(['is_archived', 'is_hidden', 'archived_at', 'archived_by'])"), 'Support messages must restrict admin updates to archive/hide flags');
assert.ok(rulesText.includes('match /error_logs/{logId}'), 'Missing /error_logs/{logId} match block');
assert.ok(rulesText.includes('match /config_snapshots/{versionId}'), 'Missing /config_snapshots/{versionId} match block');

// Verify Dirty Dozen payload invariants match blueprint constraints
const memberSchema = blueprint.entities.MemberProfile;
assert.equal(memberSchema.properties.role.enum[0], 'member');
assert.equal(memberSchema.properties.phone.pattern, '^01[0-9]{9}$');
assert.equal(memberSchema.properties.name.maxLength, 120);
assert.equal(memberSchema.properties.uid.maxLength, 128);
assert.equal(blueprint.entities.AdminPrimaryDoc.properties.role.enum[0], 'admin');
assert.equal(blueprint.entities.AdminPrimaryDoc.properties.phone.pattern, '^01[0-9]{9}$');
assert.equal(blueprint.entities.MaintenanceConfig.properties.maintenance_message.maxLength, 500);

assert.ok(blueprint.firestore['/members/{uid}/target_claims/{cycleId}'], 'Blueprint missing /members/{uid}/target_claims/{cycleId}');
assert.ok(rulesText.includes('match /target_claims/{cycleId}'), 'Missing /members/{uid}/target_claims/{cycleId} match block');
assert.ok(rulesText.includes("'target_days'") && rulesText.includes("'target_recharge_amount'") && rulesText.includes("'target_bonus_amount'"), 'isValidAppSettingsConfig must allow Target settings fields');
assert.ok(
  rulesText.includes("'apk_version'") &&
    rulesText.includes("'apk_version_code'") &&
    rulesText.includes("'apk_download_enabled'") &&
    rulesText.includes("'apk_disable_reason'") &&
    rulesText.includes("'apk_disable_logo'"),
  'isValidAppSettingsConfig must allow APK download control & version fields'
);
assert.ok(rulesText.includes('(resource == null || resource.data.uid == request.auth.uid)'), 'Idempotent get rules must allow resource == null safely');
assert.ok(rulesText.includes('!exists(/databases/$(database)/documents/members/$(existing().uid))'), 'Orphaned phone_index reclaim must verify previous member profile was deleted');
assert.ok(blueprint.firestore['/otp_rate_limits/{limitId}'], 'Blueprint missing /otp_rate_limits/{limitId}');
assert.ok(blueprint.firestore['/forgot_otp_slots/{phoneId}'], 'Blueprint missing /forgot_otp_slots/{phoneId}');
assert.ok(rulesText.includes('match /otp_rate_limits/{limitId}'), 'Missing /otp_rate_limits/{limitId} match block');
assert.ok(rulesText.includes('match /forgot_otp_slots/{phoneId}'), 'Missing /forgot_otp_slots/{phoneId} match block');
assert.ok(rulesText.includes("incoming().purpose in ['payment_account_change', 'password_change']"), 'Non-admin OTP creation must forbid admin_password_reset');
assert.ok(rulesText.includes('incoming().max_attempts == 3'), 'OTP rules must enforce max_attempts == 3');

// Block-level invariant: isAdmin() email branch must strictly enforce email_verified == true with NO OR-bypass
const isAdminMatch = rulesText.match(/function isAdmin\(\)\s*\{[\s\S]*?\n    \}/);
assert.ok(isAdminMatch, 'Could not locate isAdmin() function block in firestore.rules');
const isAdminBlock = isAdminMatch[0];
assert.ok(
  isAdminBlock.includes("request.auth.token.email == 'fruvella.bd@gmail.com' && request.auth.token.email_verified == true"),
  'isAdmin() must strictly require email_verified == true for fruvella.bd@gmail.com'
);
assert.ok(
  !isAdminBlock.includes("email_verified == true ||"),
  'isAdmin() must NOT contain an OR-bypass after email_verified == true'
);

// Block-level invariant: topup_requests admin update must require existing().status == 'pending' (prevents double approval)
const topupMatch = rulesText.match(/match \/topup_requests\/\{reqNum\}\s*\{[\s\S]*?allow delete:/);
assert.ok(topupMatch, 'Could not locate /topup_requests/{reqNum} match block');
const topupUpdateIdx = topupMatch[0].indexOf('allow update:');
assert.ok(topupUpdateIdx >= 0, 'Missing allow update in /topup_requests/{reqNum}');
const topupUpdateBlock = topupMatch[0].slice(topupUpdateIdx);
assert.ok(
  /isAdmin\(\)\s*&&\s*existing\(\)\.status == 'pending'\s*&&/.test(topupUpdateBlock),
  "topup_requests admin update must enforce existing().status == 'pending' to prevent double approval"
);

// Block-level invariants: hardened /members/{uid} owner update must forbid unconstrained increases
const memberMatch = rulesText.match(/match \/members\/\{uid\}\s*\{[\s\S]*?allow delete:/);
assert.ok(memberMatch, 'Could not locate /members/{uid} match block');
const memberUpdateBlock = memberMatch[0].slice(memberMatch[0].indexOf('allow update:'));
for (const field of [
  'wallet_balance',
  'topup_wallet_balance',
  'pending_amount',
  'received_amount',
  'referral_bonus_total',
  'product_bonus_total',
]) {
  assert.ok(
    memberUpdateBlock.includes(`incoming().${field} <= existing().${field}`),
    `Default owner update branch must cap ${field} to <= existing().${field}`
  );
}
for (const fnName of [
  'memberOrderCreateActionOk(incoming(), existing(), uid)',
  'memberDailyClaimActionOk(incoming(), existing(), uid)',
  'memberWeeklyClaimActionOk(incoming(), existing(), uid)',
  'memberTargetClaimActionOk(incoming(), existing(), uid)',
]) {
  assert.ok(
    memberUpdateBlock.includes(fnName),
    `/members/{uid} owner update missing atomic action branch ${fnName}`
  );
}
assert.ok(
  rulesText.includes('incoming().days_claimed == existing().days_claimed + 1'),
  'Order update must require days_claimed to increment strictly by +1'
);
assert.ok(
  rulesText.includes('isValidCatalogOrderForMember(incoming())'),
  'Member order creation must validate prices and bonuses against /products/{slug}'
);
assert.ok(
  rulesText.includes('isValidWeeklySalaryClaimDoc(incoming(), claimId, request.auth.uid)'),
  'weekly_salary_claims create must enforce strict reward tables and daily bonus code bounds'
);
assert.ok(
  rulesText.includes('isValidTargetBonusReward(incoming().reward)'),
  'target_claims create must cap reward against live target_bonus_amount setting'
);
for (const proofField of [
  'last_order_num',
  'last_claim_order_num',
  'last_weekly_claim_id',
  'last_target_claim_id',
]) {
  assert.ok(
    memberSchema.properties[proofField],
    `Blueprint MemberProfile missing optional proof field ${proofField}`
  );
}

console.log('firestore.rules.test.ts passed all blueprint & security invariant checks!');
