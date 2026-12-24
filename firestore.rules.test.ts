import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  doc,
  getDoc,
  getDocs,
  collection,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  serverTimestamp,
  Timestamp,
} from 'firebase/firestore';

const PROJECT_ID = 'fruvella-rules-test';

const PRODUCT_SLUG = 'test_mango_pack';
const PRODUCT_DOC = {
  id: 1,
  slug: PRODUCT_SLUG,
  name_bn: 'টেস্ট আম প্যাকেজ',
  name_en: 'Test Mango Pack',
  origin_country: 'Bangladesh',
  category: 'seasonal',
  weight_label: '5kg',
  price: 1500,
  daily_return: 150,
  total_return: 1500,
  cycle_days: 10,
  max_per_user: 2,
  invite_bonus: 100,
  upload_bonus: 0,
  stock_qty: 100,
  availability_status: 'available',
  image_key: 'mango',
  is_active: 1,
  sort_order: 1,
  updatedByUid: 'real_admin_uid',
};

function makeMemberData(uid: string, phone: string, code: string, overrides: Record<string, any> = {}) {
  return {
    uid,
    member_code: code,
    name: 'টেস্ট সদস্য',
    phone,
    role: 'member',
    status: 'active',
    referral_code: `REF${code.slice(-4)}`,
    wallet_balance: 0,
    topup_wallet_balance: 0,
    pending_amount: 0,
    received_amount: 0,
    referral_bonus_total: 0,
    product_bonus_total: 0,
    login_bonus_awarded: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function makeOrderPayload(
  uid: string,
  orderNumber: string,
  qty = 1,
  overrides: Record<string, any> = {}
) {
  const nowIso = new Date().toISOString();
  const next24Iso = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  const next48Iso = new Date(Date.now() + 48 * 3600 * 1000).toISOString();
  return {
    uid,
    order_number: orderNumber,
    product_id: 1,
    product_slug: PRODUCT_SLUG,
    product_name_bn: PRODUCT_DOC.name_bn,
    product_name_en: PRODUCT_DOC.name_en,
    product_price: PRODUCT_DOC.price,
    quantity: qty,
    total_amount: PRODUCT_DOC.price * qty,
    daily_payout_amount: PRODUCT_DOC.daily_return * qty,
    total_days: PRODUCT_DOC.cycle_days,
    days_claimed: 0,
    status: 'waiting_24h',
    ordered_at: nowIso,
    first_24h_ends_at: next24Iso,
    second_24h_ends_at: next48Iso,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

async function seedExistingMember(
  testEnv: RulesTestEnvironment,
  uid: string,
  phone: string,
  code: string,
  balances: {
    wallet_balance?: number;
    topup_wallet_balance?: number;
    pending_amount?: number;
    received_amount?: number;
  } = {}
) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const pastTs = Timestamp.fromMillis(Date.now() - 10 * 86400 * 1000);
    await setDoc(doc(db, 'members', uid), {
      uid,
      member_code: code,
      name: 'পুরানো সদস্য',
      phone,
      role: 'member',
      status: 'active',
      referral_code: `OLD${code.slice(-4)}`,
      wallet_balance: balances.wallet_balance ?? 5000,
      topup_wallet_balance: balances.topup_wallet_balance ?? 5000,
      pending_amount: balances.pending_amount ?? 0,
      received_amount: balances.received_amount ?? 0,
      referral_bonus_total: 0,
      product_bonus_total: 0,
      login_bonus_awarded: false,
      createdAt: pastTs,
      updatedAt: pastTs,
    });
    await setDoc(doc(db, 'phone_index', phone), {
      uid,
      phone,
      member_code: code,
      status: 'active',
      createdAt: pastTs,
      updatedAt: pastTs,
    });
  });
}

async function run() {
  const rules = fs.readFileSync('./firestore.rules', 'utf8');
  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: '127.0.0.1',
      port: 8080,
    },
  });

  const results: Array<{ id: string; label: string; status: 'PASS' }> = [];
  const check = async (id: string, label: string, fn: () => Promise<void>) => {
    await testEnv.clearFirestore();
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const db = ctx.firestore();
      await setDoc(doc(db, 'products', PRODUCT_SLUG), {
        ...PRODUCT_DOC,
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'public_config', 'app_settings'), {
        config_version: 'v1',
        target_bonus_amount: 8000,
        target_recharge_amount: 70000,
        target_days: 10,
        updatedByUid: 'real_admin_uid',
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'admins', 'real_admin_uid'), {
        uid: 'real_admin_uid',
        email: 'fruvella.bd@gmail.com',
        createdAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'admin_registry', 'primary_v2'), {
        uid: 'real_admin_uid',
        phone: '01612886777',
        email: 'fruvella.bd@gmail.com',
        role: 'admin',
        createdAt: Timestamp.now(),
        updatedAt: Timestamp.now(),
      });
      await setDoc(doc(db, 'admin_registry', 'lock_v2'), {
        locked: true,
        lockedAt: Timestamp.now(),
      });
    });
    await fn();
    results.push({ id, label, status: 'PASS' });
    console.log(`[PASS] ${id}: ${label}`);
  };

  try {
    // =========================================================================
    // TEST 1: New account creation must have all 6 balances/totals == 0
    // =========================================================================
    await check('1A', 'Block new member creating account with non-zero balances', async () => {
      const uid = 'attacker_signup';
      const phone = '01700000001';
      const db = testEnv.authenticatedContext(uid).firestore();

      const nonzeroFields: Array<[string, number]> = [
        ['wallet_balance', 200],
        ['topup_wallet_balance', 5000],
        ['pending_amount', 1000],
        ['received_amount', 500],
        ['referral_bonus_total', 300],
        ['product_bonus_total', 400],
      ];

      for (const [field, val] of nonzeroFields) {
        const batch = writeBatch(db);
        batch.set(doc(db, 'phone_index', phone), {
          uid,
          phone,
          member_code: 'FRV-100001',
          status: 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.set(doc(db, 'members', uid), makeMemberData(uid, phone, 'FRV-100001', { [field]: val }));
        await assertFails(batch.commit());
      }
    });

    await check('1B', 'Allow new member creating account with all 6 balances == 0', async () => {
      const uid = 'good_signup';
      const phone = '01700000002';
      const db = testEnv.authenticatedContext(uid).firestore();
      const batch = writeBatch(db);
      batch.set(doc(db, 'phone_index', phone), {
        uid,
        phone,
        member_code: 'FRV-100002',
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'members', uid), makeMemberData(uid, phone, 'FRV-100002'));
      await assertSucceeds(batch.commit());
    });

    // =========================================================================
    // TEST 2: Daily dividend claim strictly blocked before 24 hours (server time)
    // =========================================================================
    await check('2A', 'Block daily claim before 24 hours (Day 1 and Day 2)', async () => {
      const uid = 'member_early_claim';
      await seedExistingMember(testEnv, uid, '01700000003', 'FRV-100003', {
        wallet_balance: 0,
        topup_wallet_balance: 0,
        pending_amount: 1500,
        received_amount: 0,
      });

      const oneHourAgo = Timestamp.fromMillis(Date.now() - 1 * 3600 * 1000);
      const thirtyHoursAgo = Timestamp.fromMillis(Date.now() - 30 * 3600 * 1000);
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adb = ctx.firestore();
        await setDoc(doc(adb, 'members', uid, 'orders', 'ORD_FRESH'), {
          ...makeOrderPayload(uid, 'ORD_FRESH', 1),
          createdAt: oneHourAgo,
          updatedAt: oneHourAgo,
        });
        await setDoc(doc(adb, 'members', uid, 'orders', 'ORD_DAY1_DONE'), {
          ...makeOrderPayload(uid, 'ORD_DAY1_DONE', 1, { days_claimed: 1 }),
          createdAt: thirtyHoursAgo,
          updatedAt: thirtyHoursAgo,
        });
        await setDoc(doc(adb, 'orders', 'ORD_FRESH'), {
          ...makeOrderPayload(uid, 'ORD_FRESH', 1),
          createdAt: oneHourAgo,
          updatedAt: oneHourAgo,
        });
      });

      const db = testEnv.authenticatedContext(uid).firestore();

      // Direct order update before 24h -> FAIL
      await assertFails(
        updateDoc(doc(db, 'members', uid, 'orders', 'ORD_FRESH'), {
          days_claimed: 1,
          status: 'waiting_24h',
          claimed_at: new Date().toISOString(),
          updatedAt: serverTimestamp(),
        })
      );

      // Global /orders update before 24h -> FAIL
      await assertFails(
        updateDoc(doc(db, 'orders', 'ORD_FRESH'), {
          days_claimed: 1,
          status: 'waiting_24h',
          claimed_at: new Date().toISOString(),
          updatedAt: serverTimestamp(),
        })
      );

      // Atomic member + order claim before 24h -> FAIL
      const earlyBatch = writeBatch(db);
      earlyBatch.update(doc(db, 'members', uid, 'orders', 'ORD_FRESH'), {
        days_claimed: 1,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      earlyBatch.update(doc(db, 'members', uid), {
        wallet_balance: 150,
        pending_amount: 1350,
        received_amount: 150,
        last_claim_order_num: 'ORD_FRESH',
        updatedAt: serverTimestamp(),
      });
      await assertFails(earlyBatch.commit());

      // Day 2 claim at 30h (before 48h mark) -> FAIL
      await assertFails(
        updateDoc(doc(db, 'members', uid, 'orders', 'ORD_DAY1_DONE'), {
          days_claimed: 2,
          status: 'waiting_24h',
          claimed_at: new Date().toISOString(),
          updatedAt: serverTimestamp(),
        })
      );
    });

    await check('2B', 'Allow daily claim after 24 hours (Day 1) and after 48 hours (Day 2)', async () => {
      const uid = 'member_valid_claim';
      await seedExistingMember(testEnv, uid, '01700000004', 'FRV-100004', {
        wallet_balance: 0,
        topup_wallet_balance: 0,
        pending_amount: 3000,
        received_amount: 150,
      });

      const twentyFiveHoursAgo = Timestamp.fromMillis(Date.now() - 25 * 3600 * 1000);
      const fortyNineHoursAgo = Timestamp.fromMillis(Date.now() - 49 * 3600 * 1000);
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adb = ctx.firestore();
        await setDoc(doc(adb, 'members', uid, 'orders', 'ORD_DUE_D1'), {
          ...makeOrderPayload(uid, 'ORD_DUE_D1', 1),
          createdAt: twentyFiveHoursAgo,
          updatedAt: twentyFiveHoursAgo,
        });
        await setDoc(doc(adb, 'members', uid, 'orders', 'ORD_DUE_D2'), {
          ...makeOrderPayload(uid, 'ORD_DUE_D2', 1, { days_claimed: 1 }),
          createdAt: fortyNineHoursAgo,
          updatedAt: fortyNineHoursAgo,
        });
      });

      const db = testEnv.authenticatedContext(uid).firestore();

      // Day 1 claim after 25h -> PASS
      const b1 = writeBatch(db);
      b1.update(doc(db, 'members', uid, 'orders', 'ORD_DUE_D1'), {
        days_claimed: 1,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      b1.update(doc(db, 'members', uid), {
        wallet_balance: 150,
        pending_amount: 2850,
        received_amount: 300,
        last_claim_order_num: 'ORD_DUE_D1',
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(b1.commit());

      // Day 2 claim after 49h -> PASS
      const b2 = writeBatch(db);
      b2.update(doc(db, 'members', uid, 'orders', 'ORD_DUE_D2'), {
        days_claimed: 2,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      b2.update(doc(db, 'members', uid), {
        wallet_balance: 300,
        pending_amount: 2700,
        received_amount: 450,
        last_claim_order_num: 'ORD_DUE_D2',
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(b2.commit());
    });

    // =========================================================================
    // TEST 3: Cumulative max_per_user limit blocks buying 1-by-1 past limit (2)
    // =========================================================================
    await check('3A', 'Enforce cumulative max_per_user (2): 1st OK, 2nd OK, 3rd & bypasses BLOCKED', async () => {
      const uid = 'member_limit_test';
      await seedExistingMember(testEnv, uid, '01700000005', 'FRV-100005', {
        wallet_balance: 10000,
        topup_wallet_balance: 10000,
        pending_amount: 0,
        received_amount: 0,
      });

      const db = testEnv.authenticatedContext(uid).firestore();
      const counterRef = doc(db, 'members', uid, 'product_purchase_counts', PRODUCT_SLUG);

      // Trying to buy 1st order WITHOUT updating counter -> FAIL
      await assertFails(
        (async () => {
          const b = writeBatch(db);
          b.set(doc(db, 'members', uid, 'orders', 'ORD_NOCOUNTER'), makeOrderPayload(uid, 'ORD_NOCOUNTER', 1));
          b.update(doc(db, 'members', uid), {
            topup_wallet_balance: 8500,
            wallet_balance: 10000,
            pending_amount: 1500,
            last_order_num: 'ORD_NOCOUNTER',
            updatedAt: serverTimestamp(),
          });
          await b.commit();
        })()
      );

      // Buy 1st unit (count: 1) -> PASS
      const b1 = writeBatch(db);
      b1.set(doc(db, 'members', uid, 'orders', 'ORD_BUY_1'), makeOrderPayload(uid, 'ORD_BUY_1', 1));
      b1.set(counterRef, {
        uid,
        product_slug: PRODUCT_SLUG,
        count: 1,
        last_order_num: 'ORD_BUY_1',
        updatedAt: serverTimestamp(),
      });
      b1.update(doc(db, 'members', uid), {
        topup_wallet_balance: 8500,
        wallet_balance: 10000,
        pending_amount: 1500,
        last_order_num: 'ORD_BUY_1',
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(b1.commit());

      // Buy 2nd unit (count: 2 == max_per_user) -> PASS
      const b2 = writeBatch(db);
      b2.set(doc(db, 'members', uid, 'orders', 'ORD_BUY_2'), makeOrderPayload(uid, 'ORD_BUY_2', 1));
      b2.update(counterRef, {
        uid,
        product_slug: PRODUCT_SLUG,
        count: 2,
        last_order_num: 'ORD_BUY_2',
        updatedAt: serverTimestamp(),
      });
      b2.update(doc(db, 'members', uid), {
        topup_wallet_balance: 7000,
        wallet_balance: 10000,
        pending_amount: 3000,
        last_order_num: 'ORD_BUY_2',
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(b2.commit());

      // Buy 3rd unit (count: 3 > max_per_user 2) -> FAIL
      const b3 = writeBatch(db);
      b3.set(doc(db, 'members', uid, 'orders', 'ORD_BUY_3'), makeOrderPayload(uid, 'ORD_BUY_3', 1));
      b3.update(counterRef, {
        uid,
        product_slug: PRODUCT_SLUG,
        count: 3,
        last_order_num: 'ORD_BUY_3',
        updatedAt: serverTimestamp(),
      });
      b3.update(doc(db, 'members', uid), {
        topup_wallet_balance: 5500,
        wallet_balance: 10000,
        pending_amount: 4500,
        last_order_num: 'ORD_BUY_3',
        updatedAt: serverTimestamp(),
      });
      await assertFails(b3.commit());

      // Resetting counter back to 1 -> FAIL
      await assertFails(
        updateDoc(counterRef, {
          uid,
          product_slug: PRODUCT_SLUG,
          count: 1,
          last_order_num: 'ORD_BUY_3',
          updatedAt: serverTimestamp(),
        })
      );

      // Deleting counter -> FAIL
      await assertFails(deleteDoc(counterRef));

      // Bypassing directly to global /orders without /members/{uid}/orders -> FAIL
      await assertFails(setDoc(doc(db, 'orders', 'ORD_GLOBAL_BYPASS'), makeOrderPayload(uid, 'ORD_GLOBAL_BYPASS', 1)));
    });

    // =========================================================================
    // TEST 4: Target bonus requires admin-verified eligibility & blocks duplicates
    // =========================================================================
    await check('4A', 'Block unqualified, forged, inflated, and duplicate target bonus claims', async () => {
      const uid = 'member_target_test';
      await seedExistingMember(testEnv, uid, '01700000006', 'FRV-100006', {
        wallet_balance: 0,
        topup_wallet_balance: 0,
      });

      const db = testEnv.authenticatedContext(uid).firestore();

      // Member tries to forge target_eligibility -> FAIL
      await assertFails(
        setDoc(doc(db, 'members', uid, 'target_eligibility', '0'), {
          cycleIndex: 1,
          eligible: true,
          reward: 8000,
          updatedAt: serverTimestamp(),
        })
      );

      // Member tries to claim without eligibility -> FAIL
      const bNoElig = writeBatch(db);
      bNoElig.set(doc(db, 'members', uid, 'target_claims', '0'), {
        cycleIndex: 1,
        reward: 8000,
        createdAt: serverTimestamp(),
      });
      bNoElig.update(doc(db, 'members', uid), {
        wallet_balance: 8000,
        last_target_claim_id: '0',
        updatedAt: serverTimestamp(),
      });
      await assertFails(bNoElig.commit());

      // Admin writes eligible: false -> still FAIL
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'members', uid, 'target_eligibility', '0'), {
          cycleIndex: 1,
          eligible: false,
          reward: 8000,
          updatedAt: Timestamp.now(),
        });
      });
      await assertFails(
        setDoc(doc(db, 'members', uid, 'target_claims', '0'), {
          cycleIndex: 1,
          reward: 8000,
          createdAt: serverTimestamp(),
        })
      );

      // Admin marks cycle 1 (doc ID '0') eligible for 5000
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'members', uid, 'target_eligibility', '0'), {
          cycleIndex: 1,
          eligible: true,
          reward: 5000,
          verified_recharge: 70000,
          updatedAt: Timestamp.now(),
        });
      });

      // Inflated reward (8000 > 5000) -> FAIL
      await assertFails(
        setDoc(doc(db, 'members', uid, 'target_claims', '0'), {
          cycleIndex: 1,
          reward: 8000,
          createdAt: serverTimestamp(),
        })
      );

      // Spoofed doc ID ('cycle_1') for same cycle -> FAIL
      await assertFails(
        setDoc(doc(db, 'members', uid, 'target_claims', 'cycle_1'), {
          cycleIndex: 1,
          reward: 5000,
          createdAt: serverTimestamp(),
        })
      );

      // Valid claim once -> PASS
      const bOk = writeBatch(db);
      bOk.set(doc(db, 'members', uid, 'target_claims', '0'), {
        cycleIndex: 1,
        reward: 5000,
        createdAt: serverTimestamp(),
      });
      bOk.update(doc(db, 'members', uid), {
        wallet_balance: 5000,
        last_target_claim_id: '0',
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(bOk.commit());

      // Repeat claim same cycle -> FAIL
      await assertFails(
        setDoc(doc(db, 'members', uid, 'target_claims', '0'), {
          cycleIndex: 1,
          reward: 5000,
          createdAt: serverTimestamp(),
        })
      );
    });

    // =========================================================================
    // TEST 5: Wildcard admin.<phone>@auth.fruvella.app email is NOT admin
    // =========================================================================
    await check('5A', 'Block fake admin.01700000000@auth.fruvella.app email; allow real admin only', async () => {
      await seedExistingMember(testEnv, 'victim_uid', '01799999999', 'FRV-999999', {
        wallet_balance: 7777,
        topup_wallet_balance: 1000,
      });

      const fakeAdminDb = testEnv
        .authenticatedContext('fake_admin_uid', {
          email: 'admin.01700000000@auth.fruvella.app',
          email_verified: true,
        })
        .firestore();

      await assertFails(getDoc(doc(fakeAdminDb, 'members', 'victim_uid')));
      await assertFails(getDocs(collection(fakeAdminDb, 'members')));
      await assertFails(
        updateDoc(doc(fakeAdminDb, 'members', 'victim_uid'), {
          wallet_balance: 999999,
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(fakeAdminDb, 'products', PRODUCT_SLUG), {
          price: 1080,
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        setDoc(doc(fakeAdminDb, 'members', 'victim_uid', 'target_eligibility', '0'), {
          cycleIndex: 1,
          eligible: true,
          reward: 8000,
          updatedAt: serverTimestamp(),
        })
      );

      // Even unverified fruvella.bd@gmail.com -> DENIED
      const unverifiedOwnerDb = testEnv
        .authenticatedContext('unverified_owner_uid', {
          email: 'fruvella.bd@gmail.com',
          email_verified: false,
        })
        .firestore();
      await assertFails(getDoc(doc(unverifiedOwnerDb, 'members', 'victim_uid')));

      // Real verified owner admin -> ALLOWED
      const realAdminDb = testEnv
        .authenticatedContext('real_admin_uid', {
          email: 'fruvella.bd@gmail.com',
          email_verified: true,
        })
        .firestore();
      await assertSucceeds(getDoc(doc(realAdminDb, 'members', 'victim_uid')));
    });

    // =========================================================================
    // TEST 6: legacy_accounts cannot be read without login or by other members
    // =========================================================================
    await check('6A', 'Block unauthenticated & cross-member legacy_accounts reads; allow owner & admin', async () => {
      await seedExistingMember(testEnv, 'leg_owner', '01711111111', 'FRV-111111');
      await seedExistingMember(testEnv, 'other_user', '01722222222', 'FRV-222222');
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'legacy_accounts', '01711111111'), {
          phone: '01711111111',
          name: 'Legacy Owner',
          password_hash: 'scrypt:secret_hash',
          migrated_uid: 'leg_owner',
          is_migrated: true,
        });
      });

      const unauthDb = testEnv.unauthenticatedContext().firestore();
      await assertFails(getDoc(doc(unauthDb, 'legacy_accounts', '01711111111')));

      const otherDb = testEnv.authenticatedContext('other_user').firestore();
      await assertFails(getDoc(doc(otherDb, 'legacy_accounts', '01711111111')));

      const ownerDb = testEnv.authenticatedContext('leg_owner').firestore();
      await assertSucceeds(getDoc(doc(ownerDb, 'legacy_accounts', '01711111111')));

      const realAdminDb = testEnv
        .authenticatedContext('real_admin_uid', {
          email: 'fruvella.bd@gmail.com',
          email_verified: true,
        })
        .firestore();
      await assertSucceeds(getDoc(doc(realAdminDb, 'legacy_accounts', '01711111111')));
    });

    // =========================================================================
    // NORMAL MEMBER FLOWS: Top-up, Purchase, Daily Claim (>24h), Withdraw
    // =========================================================================
    await check('N1', 'Normal member top-up request creation succeeds', async () => {
      const uid = 'normal_member';
      await seedExistingMember(testEnv, uid, '01733333333', 'FRV-333333');
      const db = testEnv.authenticatedContext(uid).firestore();
      await assertSucceeds(
        setDoc(doc(db, 'topup_requests', 'TOP_1001'), {
          request_number: 'TOP_1001',
          uid,
          amount: 2000,
          method: 'bkash',
          channel: 'bkash',
          trx_id: 'TXN987654321',
          screenshot_url: 'data:image/png;base64,' + 'A'.repeat(60),
          status: 'pending',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    });

    await check('N2', 'Normal member withdrawal request with atomic balance deduction succeeds', async () => {
      const uid = 'normal_member_wdr';
      await seedExistingMember(testEnv, uid, '01744444444', 'FRV-444444', {
        wallet_balance: 3000,
        topup_wallet_balance: 0,
      });
      const db = testEnv.authenticatedContext(uid).firestore();
      const b = writeBatch(db);
      b.update(doc(db, 'members', uid), {
        wallet_balance: 2000,
        updatedAt: serverTimestamp(),
      });
      b.set(doc(db, 'withdraw_requests', 'WDR_1001'), {
        request_number: 'WDR_1001',
        uid,
        amount: 1000,
        method: 'nagad',
        account_number: '01744444444',
        status: 'pending',
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(b.commit());
    });

    console.log(`\nALL ${results.length} REAL FIRESTORE EMULATOR TESTS PASSED!`);
  } finally {
    await testEnv.cleanup();
  }
}

run().catch((err) => {
  console.error('FIRESTORE RULES TEST FAILED:', err);
  process.exit(1);
});
