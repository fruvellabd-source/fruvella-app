import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  initializeTestEnvironment,
  assertFails as rawAssertFails,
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

let currentTestName = 'startup';

function assertFinalDeny(err: unknown, context: string): void {
  const msg = String(err || '');
  const clauses = msg.split(',').map((c) => c.trim()).filter(Boolean);
  const lastClause = (clauses[clauses.length - 1] || '').toLowerCase();
  const isCleanFinalDeny =
    /^false for '(read|write|get|list|create|update|delete)' @ l\d+$/.test(lastClause) ||
    /^property [a-z0-9_]+ is undefined on object\. for 'list' @ l\d+$/.test(lastClause);
  assert.equal(
    isCleanFinalDeny,
    true,
    `[${context}] Denied path did not end in a clean Pass-2 deny (last="${lastClause}"): ${msg}`
  );
}

async function assertFails<T>(pr: Promise<T>): Promise<any> {
  const err = await rawAssertFails(pr);
  assertFinalDeny(err, currentTestName);
  return err;
}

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
    currentTestName = `${id}: ${label}`;
    console.log(`[RUN] ${id}: ${label}`);
    try {
      await fn();
      results.push({ id, label, status: 'PASS' });
      console.log(`[PASS] ${id}: ${label}`);
    } catch (err) {
      console.error(`[FAIL] ${id}: ${label}`);
      throw err;
    }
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
      await assertFails(
        setDoc(doc(db, 'topup_requests', 'TOP_1002'), {
          request_number: 'TOP_1002',
          uid,
          amount: 10000,
          method: 'bkash',
          channel: 'bkash',
          trx_id: 'DIWLD5KLQ9',
          screenshot_url: '',
          status: 'pending',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    });

    await check('N2', 'Normal member 3-doc atomic withdrawal request with balance deduction and TXW_ succeeds', async () => {
      const uid = 'normal_member_wdr';
      await seedExistingMember(testEnv, uid, '01744444444', 'FRV-444444', {
        wallet_balance: 3000,
        topup_wallet_balance: 0,
      });
      const db = testEnv.authenticatedContext(uid).firestore();
      const b = writeBatch(db);
      b.update(doc(db, 'members', uid), {
        wallet_balance: 2000,
        last_withdraw_req_num: 'WDR_1001',
        updatedAt: serverTimestamp(),
      });
      b.set(doc(db, 'withdraw_requests', 'WDR_1001'), {
        request_number: 'WDR_1001',
        uid,
        amount: 1000,
        fee_amount: 90,
        net_amount: 910,
        method: 'nagad',
        account_number: '01744444444',
        account_holder: 'সদস্য',
        status: 'pending',
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      b.set(doc(db, 'transactions', 'TXW_WDR_1001'), {
        tx_number: 'TXW_WDR_1001',
        uid,
        type: 'withdraw',
        amount: -1000,
        balance_after: 2000,
        status: 'pending',
        reference_id: 'WDR_1001',
        description_bn: 'প্রত্যাহার অনুরোধ (NAGAD - 01744444444)',
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(b.commit());
    });

    // =========================================================================
    // APK DOWNLOAD TOGGLE: Disable, validate reason/bool/uid/version, member read, re-enable
    // =========================================================================
    await check('APK1', 'Admin disables APK with valid boolean/reason/uid/version, member reads disabled state, admin re-enables', async () => {
      const adminDb = testEnv
        .authenticatedContext('real_admin_uid', {
          email: 'fruvella.bd@gmail.com',
          email_verified: true,
        })
        .firestore();
      const memberDb = testEnv.authenticatedContext('some_member_uid').firestore();
      const anonDb = testEnv.unauthenticatedContext().firestore();

      const disableReason = 'নতুন ভার্সন আপডেটের কাজ চলছে, কিছুক্ষণ পর চেষ্টা করুন।';
      const basePayload = {
        app_announcement: 'স্বাগতম',
        site_base_url: 'https://fruvella.xyz',
        login_bonus_enabled: true,
        login_bonus_amount: 200,
        referral_bonus_enabled: true,
        referral_bonus_amount: 120,
        product_bonus_amount: 80,
        referral_tier_b_percent: 15,
        referral_tier_c_percent: 7,
        referral_tier_d_percent: 4,
        referral_min_product_price: 0,
        referral_require_referrer_product: false,
        referral_referrer_min_product_price: 0,
        referral_bonus_basis: 'daily_return',
        withdraw_fee_percent: 9,
        withdraw_time_label: '২৪ থেকে ৪৮ ঘণ্টা',
        min_withdraw: 200,
        min_topup: 200,
        topup_enabled: true,
        withdraw_enabled: true,
        orders_enabled: true,
        registration_enabled: true,
        weekly_salary_enabled: true,
        live_support_enabled: true,
        ai_enabled: true,
        ai_referral_code_share_enabled: true,
        agent_referral_code_share_enabled: true,
        otp_require_admin_approval: false,
        password_reset_require_admin: true,
        support_agent_wait_seconds: 30,
        first_window_hours: 24,
        second_window_hours: 24,
        missed_window_policy: 'পর্যালোচনা তালিকায় যুক্ত হয়।',
        ai_custom_instructions: 'সহজ বাংলায় ভদ্রভাবে উত্তর দিন।',
        support_quick_topics: ['বিকাশ / নগদ পেমেন্ট নিয়ম', '২৪ ঘণ্টা লভ্যাংশ নিয়ম'],
        apk_version: '1.7',
        apk_version_code: 8,
        apk_download_enabled: false,
        apk_disable_reason: disableReason,
        apk_disable_logo: '',
        config_version: String(Date.now()),
        target_days: 10,
        target_recharge_amount: 70000,
        target_bonus_amount: 8000,
        referral_tier_b_amount: '150',
        referral_tier_c_amount: '70',
        referral_tier_d_amount: '40',
        admin_referral_code: 'ADM-620935',
        custom_logo_url: '',
        updatedByUid: 'real_admin_uid',
        updatedAt: serverTimestamp(),
      };

      // 1. Valid disable succeeds
      await assertSucceeds(setDoc(doc(adminDb, 'public_config', 'app_settings'), basePayload));

      // 2. Member and unauthenticated browser see disabled=false + exact Bengali reason
      const memberSnap = await assertSucceeds(getDoc(doc(memberDb, 'public_config', 'app_settings')));
      assert.equal(memberSnap.data()?.apk_download_enabled, false);
      assert.equal(memberSnap.data()?.apk_disable_reason, disableReason);

      const anonSnap = await assertSucceeds(getDoc(doc(anonDb, 'public_config', 'app_settings')));
      assert.equal(anonSnap.data()?.apk_download_enabled, false);

      // 3. Re-enable succeeds with boolean true
      await assertSucceeds(
        setDoc(doc(adminDb, 'public_config', 'app_settings'), {
          ...basePayload,
          apk_download_enabled: true,
          config_version: String(Date.now() + 1),
          updatedAt: serverTimestamp(),
        })
      );
      const memberReEnabledSnap = await assertSucceeds(getDoc(doc(memberDb, 'public_config', 'app_settings')));
      assert.equal(memberReEnabledSnap.data()?.apk_download_enabled, true);
    });

    await check('APK2', 'Blocks empty/whitespace reason, string false, bad updatedByUid, empty config_version, and non-admin writes', async () => {
      const adminDb = testEnv
        .authenticatedContext('real_admin_uid', {
          email: 'fruvella.bd@gmail.com',
          email_verified: true,
        })
        .firestore();
      const memberDb = testEnv.authenticatedContext('some_member_uid').firestore();

      const validDisable = {
        apk_version: '1.7',
        apk_version_code: 8,
        apk_download_enabled: false,
        apk_disable_reason: 'আপডেট চলছে',
        apk_disable_logo: '',
        config_version: String(Date.now()),
        updatedByUid: 'real_admin_uid',
        updatedAt: serverTimestamp(),
      };

      // Empty reason blocked
      await assertFails(
        setDoc(doc(adminDb, 'public_config', 'app_settings'), {
          ...validDisable,
          apk_disable_reason: '',
        })
      );
      // Whitespace-only reason blocked
      await assertFails(
        setDoc(doc(adminDb, 'public_config', 'app_settings'), {
          ...validDisable,
          apk_disable_reason: '   ',
        })
      );
      // String 'false' blocked (must be boolean)
      await assertFails(
        setDoc(doc(adminDb, 'public_config', 'app_settings'), {
          ...validDisable,
          apk_download_enabled: 'false',
        })
      );
      // Mismatched updatedByUid blocked
      await assertFails(
        setDoc(doc(adminDb, 'public_config', 'app_settings'), {
          ...validDisable,
          updatedByUid: 'other_uid',
        })
      );
      // Empty config_version blocked
      await assertFails(
        setDoc(doc(adminDb, 'public_config', 'app_settings'), {
          ...validDisable,
          config_version: '',
        })
      );
      // Member cannot write app_settings
      await assertFails(
        setDoc(doc(memberDb, 'public_config', 'app_settings'), {
          ...validDisable,
          updatedByUid: 'some_member_uid',
        })
      );
    });

    await check('PPC_BF1', 'Admin-backfilled product_purchase_counts blocks repeat purchase above max_per_user', async () => {
      const uid = 'u_ppc_bf1';
      await seedExistingMember(testEnv, uid, '01711112233', 'FRV100101', {
        topup_wallet_balance: 10000,
      });

      const adminDb = testEnv
        .authenticatedContext('real_admin_uid', {
          email: 'fruvella.bd@gmail.com',
          email_verified: true,
        })
        .firestore();

      // Admin writes historical purchase count = 2 (equals max_per_user = 2)
      await assertSucceeds(
        setDoc(doc(adminDb, 'members', uid, 'product_purchase_counts', PRODUCT_SLUG), {
          uid,
          product_slug: PRODUCT_SLUG,
          count: 2,
          last_order_num: 'ORD_HIST_2',
          updatedAt: serverTimestamp(),
        })
      );

      const memberDb = testEnv.authenticatedContext(uid).firestore();

      // Member trying to reset counter down to 0 -> BLOCKED
      await assertFails(
        updateDoc(doc(memberDb, 'members', uid, 'product_purchase_counts', PRODUCT_SLUG), {
          count: 0,
          last_order_num: 'ORD_RESET',
          updatedAt: serverTimestamp(),
        })
      );

      // Member trying to buy 1 more unit (count 2 -> 3 > max_per_user 2) -> BLOCKED
      const extraOrderNum = 'ORD_HIST_3';
      const batch = writeBatch(memberDb);
      batch.set(doc(memberDb, 'members', uid, 'orders', extraOrderNum), makeOrderPayload(uid, extraOrderNum, 1));
      batch.update(doc(memberDb, 'members', uid, 'product_purchase_counts', PRODUCT_SLUG), {
        uid,
        product_slug: PRODUCT_SLUG,
        count: 3,
        last_order_num: extraOrderNum,
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(memberDb, 'members', uid), {
        topup_wallet_balance: 10000 - PRODUCT_DOC.price,
        pending_amount: PRODUCT_DOC.daily_return * PRODUCT_DOC.cycle_days,
        last_order_num: extraOrderNum,
        updatedAt: serverTimestamp(),
      });
      await assertFails(batch.commit());
    });

    await check('ADM_PHONE1', 'Registered phone-admin UID succeeds on settings/APK/topup while fake admin.<phone>@ email is blocked', async () => {
      const realPhoneUid = 'phone_admin_uid';
      const fakePhoneUid = 'fake_phone_admin_uid';
      const memberUid = 'u_adm_phone_mem';
      const reqNum = 'TOP_PHONE_ADM_1';

      await seedExistingMember(testEnv, memberUid, '01722223344', 'FRV100202', {
        topup_wallet_balance: 500,
      });

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'admins', realPhoneUid), {
          uid: realPhoneUid,
          email: 'admin.01612886777@auth.fruvella.app',
          createdAt: serverTimestamp(),
        });
        await setDoc(doc(db, 'admin_registry', 'primary_v2'), {
          uid: realPhoneUid,
          phone: '01612886777',
          email: 'admin.01612886777@auth.fruvella.app',
          role: 'admin',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await setDoc(doc(db, 'topup_requests', reqNum), {
          request_number: reqNum,
          uid: memberUid,
          amount: 1000,
          method: 'bkash',
          trx_id: 'TRXPHONE1',
          screenshot_url: 'https://example.com/proof/topup_screenshot_001.jpg',
          status: 'pending',
          createdAt: serverTimestamp(),
        });
      });

      const realPhoneAdminDb = testEnv
        .authenticatedContext(realPhoneUid, {
          email: 'admin.01612886777@auth.fruvella.app',
          email_verified: false,
        })
        .firestore();
      const fakePhoneAdminDb = testEnv
        .authenticatedContext(fakePhoneUid, {
          email: 'admin.01700000000@auth.fruvella.app',
          email_verified: true,
        })
        .firestore();

      const settingsPayload = (uid: string, enabled: boolean) => ({
        login_bonus_enabled: true,
        login_bonus_amount: 200,
        apk_version: '1.8',
        apk_version_code: 9,
        apk_download_enabled: enabled,
        apk_disable_reason: 'রক্ষণাবেক্ষণ চলছে',
        apk_disable_logo: '',
        config_version: String(Date.now()),
        updatedByUid: uid,
        updatedAt: serverTimestamp(),
      });

      // Fake phone-admin email (even email_verified: true, not in /admins): BLOCKED on settings, APK disable, and topup approval
      await assertFails(
        setDoc(doc(fakePhoneAdminDb, 'public_config', 'app_settings'), settingsPayload(fakePhoneUid, true))
      );
      await assertFails(
        setDoc(doc(fakePhoneAdminDb, 'public_config', 'app_settings'), settingsPayload(fakePhoneUid, false))
      );
      const fakeTopupBatch = writeBatch(fakePhoneAdminDb);
      fakeTopupBatch.update(doc(fakePhoneAdminDb, 'topup_requests', reqNum), {
        status: 'approved',
        verified_by: 'ADMIN',
        updatedAt: serverTimestamp(),
      });
      fakeTopupBatch.update(doc(fakePhoneAdminDb, 'members', memberUid), {
        topup_wallet_balance: 1500,
        updatedAt: serverTimestamp(),
      });
      await assertFails(fakeTopupBatch.commit());

      // Registered phone-admin UID: SUCCEEDS on settings save, APK disable/re-enable, and topup approval
      await assertSucceeds(
        setDoc(doc(realPhoneAdminDb, 'public_config', 'app_settings'), settingsPayload(realPhoneUid, true))
      );
      await assertSucceeds(
        setDoc(doc(realPhoneAdminDb, 'public_config', 'app_settings'), settingsPayload(realPhoneUid, false))
      );
      await assertSucceeds(
        setDoc(doc(realPhoneAdminDb, 'public_config', 'app_settings'), settingsPayload(realPhoneUid, true))
      );

      const realTopupBatch = writeBatch(realPhoneAdminDb);
      realTopupBatch.update(doc(realPhoneAdminDb, 'topup_requests', reqNum), {
        status: 'approved',
        verified_by: 'ADMIN',
        updatedAt: serverTimestamp(),
      });
      realTopupBatch.update(doc(realPhoneAdminDb, 'members', memberUid), {
        topup_wallet_balance: 1500,
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(realTopupBatch.commit());
    });

    await check('TG_ELIG1', 'Admin-written target_eligibility allows single valid claim and blocks ineligible/duplicate/self-write', async () => {
      const eligibleUid = 'u_tg_ok';
      const ineligibleUid = 'u_tg_no';
      await seedExistingMember(testEnv, eligibleUid, '01733334455', 'FRV100303', { wallet_balance: 100 });
      await seedExistingMember(testEnv, ineligibleUid, '01744445566', 'FRV100404', { wallet_balance: 100 });

      const adminDb = testEnv
        .authenticatedContext('real_admin_uid', {
          email: 'fruvella.bd@gmail.com',
          email_verified: true,
        })
        .firestore();
      await assertSucceeds(
        setDoc(doc(adminDb, 'public_config', 'app_settings'), {
          target_days: 10,
          target_recharge_amount: 70000,
          target_bonus_amount: 8000,
          config_version: String(Date.now()),
          updatedByUid: 'real_admin_uid',
          updatedAt: serverTimestamp(),
        })
      );

      // Admin writes eligible=true for eligibleUid, eligible=false for ineligibleUid
      await assertSucceeds(
        setDoc(doc(adminDb, 'members', eligibleUid, 'target_eligibility', '0'), {
          cycleIndex: 1,
          eligible: true,
          reward: 8000,
          verified_recharge: 70000,
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        setDoc(doc(adminDb, 'members', ineligibleUid, 'target_eligibility', '0'), {
          cycleIndex: 1,
          eligible: false,
          reward: 8000,
          verified_recharge: 20000,
          updatedAt: serverTimestamp(),
        })
      );

      const okDb = testEnv.authenticatedContext(eligibleUid).firestore();
      const noDb = testEnv.authenticatedContext(ineligibleUid).firestore();

      // Member CANNOT self-write target_eligibility
      await assertFails(
        setDoc(doc(noDb, 'members', ineligibleUid, 'target_eligibility', '0'), {
          cycleIndex: 1,
          eligible: true,
          reward: 8000,
          verified_recharge: 70000,
          updatedAt: serverTimestamp(),
        })
      );

      // Ineligible member CANNOT claim
      const badClaim = writeBatch(noDb);
      badClaim.set(doc(noDb, 'members', ineligibleUid, 'target_claims', '0'), {
        cycleIndex: 1,
        reward: 8000,
        createdAt: serverTimestamp(),
      });
      badClaim.update(doc(noDb, 'members', ineligibleUid), {
        wallet_balance: 8100,
        last_target_claim_id: '0',
        updatedAt: serverTimestamp(),
      });
      await assertFails(badClaim.commit());

      // Eligible member claims once -> SUCCEEDS
      const goodClaim = writeBatch(okDb);
      goodClaim.set(doc(okDb, 'members', eligibleUid, 'target_claims', '0'), {
        cycleIndex: 1,
        reward: 8000,
        createdAt: serverTimestamp(),
      });
      goodClaim.update(doc(okDb, 'members', eligibleUid), {
        wallet_balance: 8100,
        last_target_claim_id: '0',
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(goodClaim.commit());

      // Duplicate claim -> BLOCKED
      const dupClaim = writeBatch(okDb);
      dupClaim.set(doc(okDb, 'members', eligibleUid, 'target_claims', '0'), {
        cycleIndex: 1,
        reward: 8000,
        createdAt: serverTimestamp(),
      });
      dupClaim.update(doc(okDb, 'members', eligibleUid), {
        wallet_balance: 16100,
        last_target_claim_id: '0',
        updatedAt: serverTimestamp(),
      });
      await assertFails(dupClaim.commit());
    });

    await check('LB1', 'Safe signup login bonus requires 0 on create, allows exact configured bonus once, and blocks spoof/duplicate/disabled/reset', async () => {
      const uid = 'u_lb_ok';
      const uidDisabled = 'u_lb_off';
      const adminDb = testEnv
        .authenticatedContext('real_admin_uid', {
          email: 'fruvella.bd@gmail.com',
          email_verified: true,
        })
        .firestore();

      await assertSucceeds(
        setDoc(doc(adminDb, 'public_config', 'app_settings'), {
          login_bonus_enabled: true,
          login_bonus_amount: 200,
          config_version: String(Date.now()),
          updatedByUid: 'real_admin_uid',
          updatedAt: serverTimestamp(),
        })
      );

      const mDb = testEnv.authenticatedContext(uid).firestore();

      // Signup with non-zero balance on create -> still BLOCKED (Gap 1 preserved)
      const badCreate = writeBatch(mDb);
      badCreate.set(doc(mDb, 'phone_index', '01755556677'), {
        uid,
        phone: '01755556677',
        member_code: 'FRV100505',
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      badCreate.set(doc(mDb, 'members', uid), makeMemberData(uid, '01755556677', 'FRV100505', { wallet_balance: 200 }));
      await assertFails(badCreate.commit());

      // Valid 0-balance signup -> SUCCEEDS
      const okCreate = writeBatch(mDb);
      okCreate.set(doc(mDb, 'phone_index', '01755556677'), {
        uid,
        phone: '01755556677',
        member_code: 'FRV100505',
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      okCreate.set(doc(mDb, 'members', uid), makeMemberData(uid, '01755556677', 'FRV100505', { login_bonus_awarded: 0 }));
      await assertSucceeds(okCreate.commit());

      // Inflated login bonus (500 instead of 200) -> BLOCKED
      await assertFails(
        updateDoc(doc(mDb, 'members', uid), {
          wallet_balance: 500,
          login_bonus_awarded: 1,
          updatedAt: serverTimestamp(),
        })
      );

      // Valid exact bonus (200) -> SUCCEEDS
      await assertSucceeds(
        updateDoc(doc(mDb, 'members', uid), {
          wallet_balance: 200,
          login_bonus_awarded: 1,
          updatedAt: serverTimestamp(),
        })
      );

      // Duplicate login bonus claim -> BLOCKED
      await assertFails(
        updateDoc(doc(mDb, 'members', uid), {
          wallet_balance: 400,
          login_bonus_awarded: 1,
          updatedAt: serverTimestamp(),
        })
      );

      // Flipping login_bonus_awarded back to 0 -> BLOCKED
      await assertFails(
        updateDoc(doc(mDb, 'members', uid), {
          login_bonus_awarded: 0,
          updatedAt: serverTimestamp(),
        })
      );

      // Disable login bonus in settings -> new member CANNOT claim
      await assertSucceeds(
        setDoc(doc(adminDb, 'public_config', 'app_settings'), {
          login_bonus_enabled: false,
          login_bonus_amount: 200,
          config_version: String(Date.now() + 1),
          updatedByUid: 'real_admin_uid',
          updatedAt: serverTimestamp(),
        })
      );
      const offDb = testEnv.authenticatedContext(uidDisabled).firestore();
      const offCreate = writeBatch(offDb);
      offCreate.set(doc(offDb, 'phone_index', '01766667788'), {
        uid: uidDisabled,
        phone: '01766667788',
        member_code: 'FRV100606',
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      offCreate.set(doc(offDb, 'members', uidDisabled), makeMemberData(uidDisabled, '01766667788', 'FRV100606', { login_bonus_awarded: 0 }));
      await assertSucceeds(offCreate.commit());
      await assertFails(
        updateDoc(doc(offDb, 'members', uidDisabled), {
          wallet_balance: 200,
          login_bonus_awarded: 1,
          updatedAt: serverTimestamp(),
        })
      );
    });

    // =========================================================================
    // TEST LEG_ORD1: Legacy member docs, quirky product docs, corrupt counter
    // =========================================================================
    await check('LEG_ORD1', 'Allow purchase for legacy member docs (extra/missing fields, string createdAt), quirky product docs, and corrupt counter repair while blocking tampering', async () => {
      const legacyUid = 'legacy_buyer_uid_1';
      const quirkySlug = 'legacy_quirky_pack';

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adb = ctx.firestore();
        // Legacy member: has extra unknown fields, missing received_amount / referral_bonus_total / login_bonus_awarded / product_bonus_total, and string createdAt
        await setDoc(doc(adb, 'members', legacyUid), {
          uid: legacyUid,
          member_code: 'FRV-LEGACY1',
          name: 'পুরানো সদস্য',
          phone: '01788889900',
          role: 'member',
          status: 'active',
          referral_code: 'OLDREF1',
          wallet_balance: 5000,
          topup_wallet_balance: 5000,
          pending_amount: 0,
          legacy_extra_note: 'old_import_v0',
          old_tier_tag: 99,
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: Timestamp.now(),
        });
        // Quirky product: missing upload_bonus, total_return > daily_return * cycle_days (rounding / bonus return), valid price & max_per_user
        await setDoc(doc(adb, 'products', quirkySlug), {
          id: 99,
          slug: quirkySlug,
          name_bn: 'লিগ্যাসি টেস্ট পণ্য',
          name_en: 'Legacy Test Pack',
          price: 1000,
          daily_return: 100,
          total_return: 1200,
          cycle_days: 10,
          max_per_user: 3,
          stock_qty: 50,
          availability_status: 'available',
          is_active: 1,
          updatedAt: Timestamp.now(),
        });
        // Corrupt counter: count stored as string, missing uid & product_slug
        await setDoc(doc(adb, 'members', legacyUid, 'product_purchase_counts', quirkySlug), {
          count: 'corrupt_value',
          last_order_num: 'BAD',
          updatedAt: 'old',
        });
      });

      const mDb = testEnv.authenticatedContext(legacyUid).firestore();
      const ordNum = 'FRV_LEGACY_OK_1';
      const ordPayload = makeOrderPayload(legacyUid, ordNum, 1, {
        product_id: 99,
        product_slug: quirkySlug,
        product_name_bn: 'লিগ্যাসি টেস্ট পণ্য',
        product_name_en: 'Legacy Test Pack',
        product_price: 1000,
        total_amount: 1000,
        daily_payout_amount: 100,
        total_days: 10,
      });

      // Security: legacy member MUST NOT be able to mutate extra legacy field or inflate balance
      await assertFails(
        updateDoc(doc(mDb, 'members', legacyUid), {
          legacy_extra_note: 'tampered',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(mDb, 'members', legacyUid), {
          wallet_balance: 999999,
          updatedAt: serverTimestamp(),
        })
      );

      // Legitimate 4-doc atomic order create + missing field backfill + corrupt counter repair -> PASS
      const okBatch = writeBatch(mDb);
      okBatch.update(doc(mDb, 'members', legacyUid), {
        topup_wallet_balance: 4000,
        wallet_balance: 5000,
        product_bonus_total: 0,
        pending_amount: 1200, // matches prod.total_return (1200) > daily_return * cycle_days (1000)
        received_amount: 0,
        referral_bonus_total: 0,
        login_bonus_awarded: false,
        createdAt: serverTimestamp(),
        last_order_num: ordNum,
        updatedAt: serverTimestamp(),
      });
      okBatch.set(doc(mDb, 'members', legacyUid, 'orders', ordNum), ordPayload);
      okBatch.set(doc(mDb, 'orders', ordNum), ordPayload);
      okBatch.set(doc(mDb, 'members', legacyUid, 'product_purchase_counts', quirkySlug), {
        uid: legacyUid,
        product_slug: quirkySlug,
        count: 1,
        last_order_num: ordNum,
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(okBatch.commit());

      // Security: after repair, member CANNOT lower counter back to 0/1 or alter createdAt/received_amount on next buy
      const badSecondOrd = 'FRV_LEGACY_BAD_2';
      const badSecondPayload = makeOrderPayload(legacyUid, badSecondOrd, 1, {
        product_id: 99,
        product_slug: quirkySlug,
        product_name_bn: 'লিগ্যাসি টেস্ট পণ্য',
        product_name_en: 'Legacy Test Pack',
        product_price: 1000,
        total_amount: 1000,
        daily_payout_amount: 100,
        total_days: 10,
      });
      const tamperBatch = writeBatch(mDb);
      tamperBatch.update(doc(mDb, 'members', legacyUid), {
        topup_wallet_balance: 3000,
        wallet_balance: 5000,
        product_bonus_total: 0,
        pending_amount: 2400,
        received_amount: 500, // tampered!
        last_order_num: badSecondOrd,
        updatedAt: serverTimestamp(),
      });
      tamperBatch.set(doc(mDb, 'members', legacyUid, 'orders', badSecondOrd), badSecondPayload);
      tamperBatch.set(doc(mDb, 'orders', badSecondOrd), badSecondPayload);
      tamperBatch.set(doc(mDb, 'members', legacyUid, 'product_purchase_counts', quirkySlug), {
        uid: legacyUid,
        product_slug: quirkySlug,
        count: 2,
        last_order_num: badSecondOrd,
        updatedAt: serverTimestamp(),
      });
      await assertFails(tamperBatch.commit());

      // Legitimate 2nd purchase after repair -> PASS (count 1 -> 2, legacy extra field stays untouched)
      const okSecondOrd = 'FRV_LEGACY_OK_2';
      const okSecondPayload = makeOrderPayload(legacyUid, okSecondOrd, 1, {
        product_id: 99,
        product_slug: quirkySlug,
        product_name_bn: 'লিগ্যাসি টেস্ট পণ্য',
        product_name_en: 'Legacy Test Pack',
        product_price: 1000,
        total_amount: 1000,
        daily_payout_amount: 100,
        total_days: 10,
      });
      const okBatch2 = writeBatch(mDb);
      okBatch2.update(doc(mDb, 'members', legacyUid), {
        topup_wallet_balance: 3000,
        wallet_balance: 5000,
        product_bonus_total: 0,
        pending_amount: 2400,
        last_order_num: okSecondOrd,
        updatedAt: serverTimestamp(),
      });
      okBatch2.set(doc(mDb, 'members', legacyUid, 'orders', okSecondOrd), okSecondPayload);
      okBatch2.set(doc(mDb, 'orders', okSecondOrd), okSecondPayload);
      okBatch2.set(doc(mDb, 'members', legacyUid, 'product_purchase_counts', quirkySlug), {
        uid: legacyUid,
        product_slug: quirkySlug,
        count: 2,
        last_order_num: okSecondOrd,
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(okBatch2.commit());
    });

    // =========================================================================
    // TEST CLAIM_4DOC_ATOMIC: Full 4-doc atomic claim immediately after window & negative tampering tests
    // =========================================================================
    await check('CLAIM_4DOC_ATOMIC', 'Full 4-doc atomic claim passes right after window elapses and blocks early, double, inflated, and cross-user claims', async () => {
      const uid = 'claim_full_uid';
      const attackerUid = 'claim_attacker_uid';
      await seedExistingMember(testEnv, uid, '01711112233', 'FRV-200011', {
        wallet_balance: 500,
        topup_wallet_balance: 0,
        pending_amount: 1500,
        received_amount: 0,
      });
      await seedExistingMember(testEnv, attackerUid, '01711112244', 'FRV-200012', {
        wallet_balance: 500,
        topup_wallet_balance: 0,
        pending_amount: 1500,
        received_amount: 0,
      });

      const orderNum = 'ORD_4DOC_DUE';
      const earlyOrderNum = 'ORD_4DOC_EARLY';
      const justElapsedTs = Timestamp.fromMillis(Date.now() - (24 * 3600 + 10) * 1000);
      const justBeforeTs = Timestamp.fromMillis(Date.now() - (24 * 3600 - 30) * 1000);
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adb = ctx.firestore();
        const duePayload = {
          ...makeOrderPayload(uid, orderNum, 1),
          createdAt: justElapsedTs,
          updatedAt: justElapsedTs,
        };
        const earlyPayload = {
          ...makeOrderPayload(uid, earlyOrderNum, 1),
          createdAt: justBeforeTs,
          updatedAt: justBeforeTs,
        };
        await setDoc(doc(adb, 'members', uid, 'orders', orderNum), duePayload);
        await setDoc(doc(adb, 'orders', orderNum), duePayload);
        await setDoc(doc(adb, 'members', uid, 'orders', earlyOrderNum), earlyPayload);
        await setDoc(doc(adb, 'orders', earlyOrderNum), earlyPayload);
      });

      const mDb = testEnv.authenticatedContext(uid).firestore();
      const atkDb = testEnv.authenticatedContext(attackerUid).firestore();

      // 1. Negative: Claiming before 24h window opens -> FAIL
      const earlyBatch = writeBatch(mDb);
      earlyBatch.update(doc(mDb, 'members', uid), {
        wallet_balance: 650,
        pending_amount: 1350,
        received_amount: 150,
        last_claim_order_num: earlyOrderNum,
        updatedAt: serverTimestamp(),
      });
      earlyBatch.update(doc(mDb, 'members', uid, 'orders', earlyOrderNum), {
        days_claimed: 1,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      earlyBatch.update(doc(mDb, 'orders', earlyOrderNum), {
        days_claimed: 1,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      earlyBatch.set(doc(mDb, 'transactions', `PAY_${earlyOrderNum}_D1`), {
        tx_number: `PAY_${earlyOrderNum}_D1`,
        uid,
        type: 'daily_payout',
        amount: 150,
        balance_after: 650,
        status: 'completed',
        reference_id: earlyOrderNum,
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      await assertFails(earlyBatch.commit());

      // 2. Negative: Attacker modifying another user's order -> FAIL
      await assertFails(
        updateDoc(doc(atkDb, 'members', uid, 'orders', orderNum), {
          days_claimed: 1,
          status: 'waiting_24h',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(atkDb, 'orders', orderNum), {
          days_claimed: 1,
          status: 'waiting_24h',
          updatedAt: serverTimestamp(),
        })
      );

      // 3. Negative: Inflated payout amount in member update or transaction -> FAIL
      const inflatedBatch = writeBatch(mDb);
      inflatedBatch.update(doc(mDb, 'members', uid), {
        wallet_balance: 1500, // inflated +1000 instead of +150
        pending_amount: 1350,
        received_amount: 150,
        last_claim_order_num: orderNum,
        updatedAt: serverTimestamp(),
      });
      inflatedBatch.update(doc(mDb, 'members', uid, 'orders', orderNum), {
        days_claimed: 1,
        status: 'waiting_24h',
        updatedAt: serverTimestamp(),
      });
      inflatedBatch.update(doc(mDb, 'orders', orderNum), {
        days_claimed: 1,
        status: 'waiting_24h',
        updatedAt: serverTimestamp(),
      });
      inflatedBatch.set(doc(mDb, 'transactions', `PAY_${orderNum}_D1`), {
        tx_number: `PAY_${orderNum}_D1`,
        uid,
        type: 'daily_payout',
        amount: 1000, // inflated
        balance_after: 1500,
        status: 'completed',
        reference_id: orderNum,
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      await assertFails(inflatedBatch.commit());

      // 4. Positive: Valid 4-doc atomic claim right after window elapses -> PASS
      const nextIso = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
      const okBatch = writeBatch(mDb);
      okBatch.update(doc(mDb, 'members', uid), {
        wallet_balance: 650,
        pending_amount: 1350,
        received_amount: 150,
        last_claim_order_num: orderNum,
        updatedAt: serverTimestamp(),
      });
      okBatch.update(doc(mDb, 'members', uid, 'orders', orderNum), {
        days_claimed: 1,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        first_24h_ends_at: nextIso,
        updatedAt: serverTimestamp(),
      });
      okBatch.update(doc(mDb, 'orders', orderNum), {
        days_claimed: 1,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        first_24h_ends_at: nextIso,
        updatedAt: serverTimestamp(),
      });
      okBatch.set(doc(mDb, 'transactions', `PAY_${orderNum}_D1`), {
        tx_number: `PAY_${orderNum}_D1`,
        uid,
        type: 'daily_payout',
        amount: 150,
        balance_after: 650,
        status: 'completed',
        reference_id: orderNum,
        description_bn: 'দিন ১/১০ অর্থ গ্রহণ',
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(okBatch.commit());

      // 5. Negative: Double claim same day (both replaying D1 or jumping early to D2) -> FAIL
      const replayBatch = writeBatch(mDb);
      replayBatch.update(doc(mDb, 'members', uid), {
        wallet_balance: 800,
        pending_amount: 1200,
        received_amount: 300,
        last_claim_order_num: orderNum,
        updatedAt: serverTimestamp(),
      });
      replayBatch.update(doc(mDb, 'members', uid, 'orders', orderNum), {
        days_claimed: 2,
        status: 'waiting_24h',
        updatedAt: serverTimestamp(),
      });
      replayBatch.set(doc(mDb, 'transactions', `PAY_${orderNum}_D1_FAKE`), {
        tx_number: `PAY_${orderNum}_D1_FAKE`,
        uid,
        type: 'daily_payout',
        amount: 150,
        balance_after: 800,
        status: 'completed',
        reference_id: orderNum,
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      await assertFails(replayBatch.commit());
    });

    // =========================================================================
    // TEST CLAIM_LEGACY_SAFE: Legacy member + legacy order 4-doc claim & extra-field preservation
    // =========================================================================
    await check('CLAIM_LEGACY_SAFE', 'Allow 4-doc claim for legacy member & legacy order (extra fields, string createdAt, missing/null counters) while blocking tampering', async () => {
      const legacyUid = 'legacy_claim_uid_1';
      const legacyOrderNum = 'ORD_LEGACY_CLAIM_1';

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adb = ctx.firestore();
        await setDoc(doc(adb, 'members', legacyUid), {
          uid: legacyUid,
          member_code: 'FRV-LEGCLM1',
          name: 'পুরোনো আয় সদস্য',
          phone: '01722223344',
          role: 'member',
          status: 'active',
          referral_code: 'OLDCLM1',
          wallet_balance: 100,
          pending_amount: null,
          // received_amount intentionally omitted
          legacy_member_tag: 'imported_v1',
          old_region: 'dhaka',
          createdAt: '2024-02-01T00:00:00.000Z',
          updatedAt: Timestamp.now(),
        });
        const legOrder = {
          uid: legacyUid,
          order_number: legacyOrderNum,
          product_id: 2,
          product_slug: PRODUCT_SLUG,
          product_name_bn: 'লিগ্যাসি আম',
          product_price: 1500,
          quantity: 1,
          total_amount: 1500,
          daily_payout_amount: 150,
          total_days: 5,
          days_claimed: 0,
          status: 'waiting_24h',
          ordered_at: '2024-02-02T00:00:00.000Z',
          first_24h_ends_at: '2024-02-03T00:00:00.000Z',
          legacy_order_note: 'sqlite_row_88',
          imported_flag: true,
          createdAt: '2024-02-02T00:00:00.000Z',
          updatedAt: Timestamp.fromMillis(Date.now() - 36 * 3600 * 1000),
        };
        await setDoc(doc(adb, 'members', legacyUid, 'orders', legacyOrderNum), legOrder);
        await setDoc(doc(adb, 'orders', legacyOrderNum), legOrder);
      });

      const mDb = testEnv.authenticatedContext(legacyUid).firestore();
      const legacySubOrdRef = doc(mDb, 'members', legacyUid, 'orders', legacyOrderNum);

      // Negative: Mutating extra legacy field on order or member MUST fail
      await assertFails(
        updateDoc(legacySubOrdRef, {
          days_claimed: 1,
          status: 'waiting_24h',
          legacy_order_note: 'hacked',
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        updateDoc(doc(mDb, 'members', legacyUid), {
          wallet_balance: 250,
          pending_amount: 0,
          received_amount: 150,
          last_claim_order_num: legacyOrderNum,
          legacy_member_tag: 'hacked',
          updatedAt: serverTimestamp(),
        })
      );

      // Positive: Full 4-doc atomic claim for legacy member + legacy order -> PASS
      const okLegacyBatch = writeBatch(mDb);
      okLegacyBatch.update(doc(mDb, 'members', legacyUid), {
        wallet_balance: 250,
        pending_amount: 0,
        received_amount: 150,
        last_claim_order_num: legacyOrderNum,
        updatedAt: serverTimestamp(),
      });
      okLegacyBatch.update(legacySubOrdRef, {
        days_claimed: 1,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        first_24h_ends_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        updatedAt: serverTimestamp(),
      });
      okLegacyBatch.update(doc(mDb, 'orders', legacyOrderNum), {
        days_claimed: 1,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        first_24h_ends_at: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
        updatedAt: serverTimestamp(),
      });
      okLegacyBatch.set(doc(mDb, 'transactions', `PAY_${legacyOrderNum}_D1`), {
        tx_number: `PAY_${legacyOrderNum}_D1`,
        uid: legacyUid,
        type: 'daily_payout',
        amount: 150,
        balance_after: 250,
        status: 'completed',
        reference_id: legacyOrderNum,
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(okLegacyBatch.commit());

      // Verify legacy extra fields remained intact
      const postOrdSnap = await getDoc(legacySubOrdRef);
      const postMemSnap = await getDoc(doc(mDb, 'members', legacyUid));
      assert.equal(postOrdSnap.data()?.legacy_order_note, 'sqlite_row_88');
      assert.equal(postMemSnap.data()?.legacy_member_tag, 'imported_v1');

      // Negative: Immediate Day 2 claim on legacy order before 24h from previous claim -> FAIL
      const day2EarlyBatch = writeBatch(mDb);
      day2EarlyBatch.update(doc(mDb, 'members', legacyUid), {
        wallet_balance: 400,
        pending_amount: 0,
        received_amount: 300,
        last_claim_order_num: legacyOrderNum,
        updatedAt: serverTimestamp(),
      });
      day2EarlyBatch.update(legacySubOrdRef, {
        days_claimed: 2,
        status: 'waiting_24h',
        updatedAt: serverTimestamp(),
      });
      day2EarlyBatch.set(doc(mDb, 'transactions', `PAY_${legacyOrderNum}_D2`), {
        tx_number: `PAY_${legacyOrderNum}_D2`,
        uid: legacyUid,
        type: 'daily_payout',
        amount: 150,
        balance_after: 400,
        status: 'completed',
        reference_id: legacyOrderNum,
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      await assertFails(day2EarlyBatch.commit());
    });

    // =========================================================================
    // TEST CLAIM_FIXED_SCHEDULE_AND_LEGACY_DAY2:
    // Fixed daily anchor after late claim (23h gap), legacy string createdAt Day 2+, and admin updatedAt resilience
    // =========================================================================
    await check('CLAIM_FIXED_SCHEDULE_AND_LEGACY_DAY2', 'Allow fixed-schedule 23h next-day claim after late Day 1 claim, legacy string createdAt Day 2+, and admin updatedAt touch while blocking early anchor bypass', async () => {
      const uid = 'fixed_sched_uid_1';
      await seedExistingMember(testEnv, uid, '01733334455', 'FRV-FXD1', {
        wallet_balance: 300,
        pending_amount: 1500,
        received_amount: 300,
      });

      const nowMs = Date.now();
      const fixedOrd = 'ORD_FIXED_23H';
      const legDay2Ord = 'ORD_LEG_D2_STR';
      const adminEditedOrd = 'ORD_ADMIN_TOUCH';

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adb = ctx.firestore();
        // Fixed schedule: created 48h 1m ago, D1 claimed 23h ago (1h late yesterday) -> D2 due now (23h gap!)
        const created48hAgo = Timestamp.fromMillis(nowMs - (48 * 3600 + 60) * 1000);
        const d1Late23hAgo = Timestamp.fromMillis(nowMs - 23 * 3600 * 1000);
        const fixedPayload = {
          ...makeOrderPayload(uid, fixedOrd, 1, {
            days_claimed: 1,
            claim_anchor_at: new Date(created48hAgo.toMillis() + 24 * 3600 * 1000).toISOString(),
            claim_anchor_ms: created48hAgo.toMillis() + 24 * 3600 * 1000,
          }),
          createdAt: created48hAgo,
          updatedAt: d1Late23hAgo,
        };
        await setDoc(doc(adb, 'members', uid, 'orders', fixedOrd), fixedPayload);
        await setDoc(doc(adb, 'orders', fixedOrd), fixedPayload);
        await setDoc(doc(adb, 'transactions', `PAY_${fixedOrd}_D1`), {
          tx_number: `PAY_${fixedOrd}_D1`,
          uid,
          type: 'daily_payout',
          amount: 150,
          balance_after: 150,
          status: 'completed',
          reference_id: fixedOrd,
          createdAt: d1Late23hAgo,
        });

        // Legacy string createdAt order on Day 2 (days_claimed = 1, prev tx 30h ago)
        const ts30hAgo = Timestamp.fromMillis(nowMs - 30 * 3600 * 1000);
        const legPayload = {
          ...makeOrderPayload(uid, legDay2Ord, 1, { days_claimed: 1 }),
          ordered_at: '2024-02-02T00:00:00.000Z',
          createdAt: '2024-02-02T00:00:00.000Z',
          updatedAt: ts30hAgo,
        };
        await setDoc(doc(adb, 'members', uid, 'orders', legDay2Ord), legPayload);
        await setDoc(doc(adb, 'orders', legDay2Ord), legPayload);
        await setDoc(doc(adb, 'transactions', `PAY_${legDay2Ord}_D1`), {
          tx_number: `PAY_${legDay2Ord}_D1`,
          uid,
          type: 'daily_payout',
          amount: 150,
          balance_after: 300,
          status: 'completed',
          reference_id: legDay2Ord,
          createdAt: ts30hAgo,
        });

        // Order whose ord.updatedAt was touched by admin 1m ago while PAY_D1 was 25h ago
        const ts49hAgo = Timestamp.fromMillis(nowMs - 49 * 3600 * 1000);
        const ts25hAgo = Timestamp.fromMillis(nowMs - 25 * 3600 * 1000);
        const adminTouchedPayload = {
          ...makeOrderPayload(uid, adminEditedOrd, 1, { days_claimed: 1 }),
          createdAt: ts49hAgo,
          updatedAt: Timestamp.fromMillis(nowMs - 60 * 1000),
        };
        await setDoc(doc(adb, 'members', uid, 'orders', adminEditedOrd), adminTouchedPayload);
        await setDoc(doc(adb, 'orders', adminEditedOrd), adminTouchedPayload);
        await setDoc(doc(adb, 'transactions', `PAY_${adminEditedOrd}_D1`), {
          tx_number: `PAY_${adminEditedOrd}_D1`,
          uid,
          type: 'daily_payout',
          amount: 150,
          balance_after: 450,
          status: 'completed',
          reference_id: adminEditedOrd,
          createdAt: ts25hAgo,
        });
      });

      const mDb = testEnv.authenticatedContext(uid).firestore();

      // 1. Fixed schedule Day 2 claim (23h after late D1 claim) -> PASS
      const fixedBatch = writeBatch(mDb);
      fixedBatch.update(doc(mDb, 'members', uid), {
        wallet_balance: 450,
        pending_amount: 1350,
        received_amount: 450,
        last_claim_order_num: fixedOrd,
        updatedAt: serverTimestamp(),
      });
      fixedBatch.update(doc(mDb, 'members', uid, 'orders', fixedOrd), {
        days_claimed: 2,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        first_24h_ends_at: new Date(nowMs + 24 * 3600 * 1000).toISOString(),
        updatedAt: serverTimestamp(),
      });
      fixedBatch.update(doc(mDb, 'orders', fixedOrd), {
        days_claimed: 2,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        first_24h_ends_at: new Date(nowMs + 24 * 3600 * 1000).toISOString(),
        updatedAt: serverTimestamp(),
      });
      fixedBatch.set(doc(mDb, 'transactions', `PAY_${fixedOrd}_D2`), {
        tx_number: `PAY_${fixedOrd}_D2`,
        uid,
        type: 'daily_payout',
        amount: 150,
        balance_after: 450,
        status: 'completed',
        reference_id: fixedOrd,
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(fixedBatch.commit());

      // 2. Legacy string createdAt order Day 2 claim -> PASS
      const legD2Batch = writeBatch(mDb);
      legD2Batch.update(doc(mDb, 'members', uid), {
        wallet_balance: 600,
        pending_amount: 1200,
        received_amount: 600,
        last_claim_order_num: legDay2Ord,
        updatedAt: serverTimestamp(),
      });
      legD2Batch.update(doc(mDb, 'members', uid, 'orders', legDay2Ord), {
        days_claimed: 2,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      legD2Batch.update(doc(mDb, 'orders', legDay2Ord), {
        days_claimed: 2,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      legD2Batch.set(doc(mDb, 'transactions', `PAY_${legDay2Ord}_D2`), {
        tx_number: `PAY_${legDay2Ord}_D2`,
        uid,
        type: 'daily_payout',
        amount: 150,
        balance_after: 600,
        status: 'completed',
        reference_id: legDay2Ord,
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(legD2Batch.commit());

      // 3. Order with admin-touched updatedAt (PAY_D1 is 25h ago) -> PASS
      const admBatch = writeBatch(mDb);
      admBatch.update(doc(mDb, 'members', uid), {
        wallet_balance: 750,
        pending_amount: 1050,
        received_amount: 750,
        last_claim_order_num: adminEditedOrd,
        updatedAt: serverTimestamp(),
      });
      admBatch.update(doc(mDb, 'members', uid, 'orders', adminEditedOrd), {
        days_claimed: 2,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      admBatch.update(doc(mDb, 'orders', adminEditedOrd), {
        days_claimed: 2,
        status: 'waiting_24h',
        claimed_at: new Date().toISOString(),
        updatedAt: serverTimestamp(),
      });
      admBatch.set(doc(mDb, 'transactions', `PAY_${adminEditedOrd}_D2`), {
        tx_number: `PAY_${adminEditedOrd}_D2`,
        uid,
        type: 'daily_payout',
        amount: 150,
        balance_after: 750,
        status: 'completed',
        reference_id: adminEditedOrd,
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(admBatch.commit());
    });

    // =========================================================================
    // TEST WITHDRAW_3DOC_AND_LEGACY: Full 3-doc atomic withdrawal for legacy & hardened security
    // =========================================================================
    await check('WITHDRAW_3DOC_AND_LEGACY', 'Allow 3-doc atomic withdraw for legacy member (10061.49 -> 5000, 9% fee -> 4550) while blocking over-balance, wrong deduction, replay, cross-user, fee/net tamper, and self-approve', async () => {
      const legacyWdrUid = 'legacy_wdr_uid_1';
      const attackerUid = 'other_wdr_attacker';
      const reqNum1 = 'WDR_LEG_5000';

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adb = ctx.firestore();
        await setDoc(doc(adb, 'members', legacyWdrUid), {
          uid: legacyWdrUid,
          member_code: 'FRV-LEGWDR1',
          name: 'পুরোনো উত্তোলন সদস্য',
          phone: '01755556677',
          role: 'member',
          status: 'active',
          referral_code: 'OLDWDR1',
          wallet_balance: 10061.49,
          pending_amount: null,
          // received_amount intentionally omitted
          legacy_member_tag: 'sqlite_imported_member',
          old_region: 'chattogram',
          createdAt: '2024-02-01T00:00:00.000Z',
          updatedAt: Timestamp.now(),
        });
        await setDoc(doc(adb, 'members', attackerUid), {
          uid: attackerUid,
          member_code: 'FRV-ATK999',
          name: 'আক্রমণকারী',
          phone: '01799998877',
          role: 'member',
          status: 'active',
          referral_code: 'ATKWDR9',
          wallet_balance: 20000,
          topup_wallet_balance: 0,
          pending_amount: 0,
          received_amount: 0,
          referral_bonus_total: 0,
          product_bonus_total: 0,
          login_bonus_awarded: false,
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });
      });

      const wDb = testEnv.authenticatedContext(legacyWdrUid).firestore();
      const atkDb = testEnv.authenticatedContext(attackerUid).firestore();

      // 1. Positive: Legacy member 3-doc atomic withdrawal (5000 from 10061.49, fee 9% = 450, net = 4550, BKASH) -> PASS
      const okBatch = writeBatch(wDb);
      okBatch.update(doc(wDb, 'members', legacyWdrUid), {
        wallet_balance: 5061.49,
        last_withdraw_req_num: reqNum1,
        updatedAt: serverTimestamp(),
      });
      okBatch.set(doc(wDb, 'withdraw_requests', reqNum1), {
        request_number: reqNum1,
        uid: legacyWdrUid,
        amount: 5000,
        fee_amount: 450,
        net_amount: 4550,
        method: 'bkash',
        account_number: '01755556677',
        account_holder: 'পুরোনো উত্তোলন সদস্য',
        status: 'pending',
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      okBatch.set(doc(wDb, 'transactions', `TXW_${reqNum1}`), {
        tx_number: `TXW_${reqNum1}`,
        uid: legacyWdrUid,
        type: 'withdraw',
        amount: -5000,
        balance_after: 5061.49,
        status: 'pending',
        reference_id: reqNum1,
        description_bn: 'প্রত্যাহার অনুরোধ (BKASH - 01755556677)',
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(okBatch.commit());

      // Verify persisted values & preserved extra legacy fields
      const postMem = await getDoc(doc(wDb, 'members', legacyWdrUid));
      const postWdr = await getDoc(doc(wDb, 'withdraw_requests', reqNum1));
      assert.equal(postMem.data()?.wallet_balance, 5061.49);
      assert.equal(postMem.data()?.legacy_member_tag, 'sqlite_imported_member');
      assert.equal(postWdr.data()?.status, 'pending');
      assert.equal(postWdr.data()?.amount, 5000);
      assert.equal(postWdr.data()?.net_amount, 4550);

      // 2. Negative: Over-balance withdrawal (6000 when remaining balance is 5061.49) -> FAIL
      const overBalReq = 'WDR_LEG_OVER';
      const overBalBatch = writeBatch(wDb);
      overBalBatch.update(doc(wDb, 'members', legacyWdrUid), {
        wallet_balance: 0,
        last_withdraw_req_num: overBalReq,
        updatedAt: serverTimestamp(),
      });
      overBalBatch.set(doc(wDb, 'withdraw_requests', overBalReq), {
        request_number: overBalReq,
        uid: legacyWdrUid,
        amount: 6000,
        fee_amount: 540,
        net_amount: 5460,
        method: 'bkash',
        account_number: '01755556677',
        status: 'pending',
        createdAt: serverTimestamp(),
      });
      overBalBatch.set(doc(wDb, 'transactions', `TXW_${overBalReq}`), {
        tx_number: `TXW_${overBalReq}`,
        uid: legacyWdrUid,
        type: 'withdraw',
        amount: -6000,
        balance_after: 0,
        status: 'pending',
        reference_id: overBalReq,
        createdAt: serverTimestamp(),
      });
      await assertFails(overBalBatch.commit());

      // Balance must remain unchanged after failed withdrawal
      const memAfterOverFail = await getDoc(doc(wDb, 'members', legacyWdrUid));
      assert.equal(memAfterOverFail.data()?.wallet_balance, 5061.49);

      // 3. Negative: Wrong wallet deduction (withdraw 1000, deduct only 990 -> 4071.49) -> FAIL
      const wrongDedReq = 'WDR_LEG_WRONG_DED';
      const wrongDedBatch = writeBatch(wDb);
      wrongDedBatch.update(doc(wDb, 'members', legacyWdrUid), {
        wallet_balance: 4071.49,
        last_withdraw_req_num: wrongDedReq,
        updatedAt: serverTimestamp(),
      });
      wrongDedBatch.set(doc(wDb, 'withdraw_requests', wrongDedReq), {
        request_number: wrongDedReq,
        uid: legacyWdrUid,
        amount: 1000,
        fee_amount: 90,
        net_amount: 910,
        method: 'bkash',
        account_number: '01755556677',
        status: 'pending',
        createdAt: serverTimestamp(),
      });
      wrongDedBatch.set(doc(wDb, 'transactions', `TXW_${wrongDedReq}`), {
        tx_number: `TXW_${wrongDedReq}`,
        uid: legacyWdrUid,
        type: 'withdraw',
        amount: -1000,
        balance_after: 4071.49,
        status: 'pending',
        reference_id: wrongDedReq,
        createdAt: serverTimestamp(),
      });
      await assertFails(wrongDedBatch.commit());

      // 4. Negative: Duplicate / replay same reqNum -> FAIL
      const replayBatch = writeBatch(wDb);
      replayBatch.update(doc(wDb, 'members', legacyWdrUid), {
        wallet_balance: 61.49,
        last_withdraw_req_num: reqNum1,
        updatedAt: serverTimestamp(),
      });
      replayBatch.set(doc(wDb, 'withdraw_requests', reqNum1), {
        request_number: reqNum1,
        uid: legacyWdrUid,
        amount: 5000,
        fee_amount: 450,
        net_amount: 4550,
        method: 'bkash',
        account_number: '01755556677',
        status: 'pending',
        createdAt: serverTimestamp(),
      });
      replayBatch.set(doc(wDb, 'transactions', `TXW_${reqNum1}`), {
        tx_number: `TXW_${reqNum1}`,
        uid: legacyWdrUid,
        type: 'withdraw',
        amount: -5000,
        balance_after: 61.49,
        status: 'pending',
        reference_id: reqNum1,
        createdAt: serverTimestamp(),
      });
      await assertFails(replayBatch.commit());

      // 5. Negative: Cross-user withdrawal (attacker trying to submit on behalf of legacyWdrUid) -> FAIL
      const crossReq = 'WDR_CROSS_ATK';
      const crossBatch = writeBatch(atkDb);
      crossBatch.update(doc(atkDb, 'members', legacyWdrUid), {
        wallet_balance: 4061.49,
        last_withdraw_req_num: crossReq,
        updatedAt: serverTimestamp(),
      });
      crossBatch.set(doc(atkDb, 'withdraw_requests', crossReq), {
        request_number: crossReq,
        uid: legacyWdrUid,
        amount: 1000,
        fee_amount: 90,
        net_amount: 910,
        method: 'bkash',
        account_number: '01799998877',
        status: 'pending',
        createdAt: serverTimestamp(),
      });
      crossBatch.set(doc(atkDb, 'transactions', `TXW_${crossReq}`), {
        tx_number: `TXW_${crossReq}`,
        uid: legacyWdrUid,
        type: 'withdraw',
        amount: -1000,
        balance_after: 4061.49,
        status: 'pending',
        reference_id: crossReq,
        createdAt: serverTimestamp(),
      });
      await assertFails(crossBatch.commit());

      // 6. Negative: Inflated net_amount / bypassed 9% fee -> FAIL
      const tamperNetReq = 'WDR_TAMPER_NET';
      const tamperNetBatch = writeBatch(wDb);
      tamperNetBatch.update(doc(wDb, 'members', legacyWdrUid), {
        wallet_balance: 4061.49,
        last_withdraw_req_num: tamperNetReq,
        updatedAt: serverTimestamp(),
      });
      tamperNetBatch.set(doc(wDb, 'withdraw_requests', tamperNetReq), {
        request_number: tamperNetReq,
        uid: legacyWdrUid,
        amount: 1000,
        fee_amount: 0,
        net_amount: 1500, // tampered!
        method: 'bkash',
        account_number: '01755556677',
        status: 'pending',
        createdAt: serverTimestamp(),
      });
      tamperNetBatch.set(doc(wDb, 'transactions', `TXW_${tamperNetReq}`), {
        tx_number: `TXW_${tamperNetReq}`,
        uid: legacyWdrUid,
        type: 'withdraw',
        amount: -1000,
        balance_after: 4061.49,
        status: 'pending',
        reference_id: tamperNetReq,
        createdAt: serverTimestamp(),
      });
      await assertFails(tamperNetBatch.commit());

      // 7. Negative: Self-approving on create or updating pending request to approved -> FAIL
      const selfAppReq = 'WDR_SELF_APP';
      const selfAppBatch = writeBatch(wDb);
      selfAppBatch.update(doc(wDb, 'members', legacyWdrUid), {
        wallet_balance: 4061.49,
        last_withdraw_req_num: selfAppReq,
        updatedAt: serverTimestamp(),
      });
      selfAppBatch.set(doc(wDb, 'withdraw_requests', selfAppReq), {
        request_number: selfAppReq,
        uid: legacyWdrUid,
        amount: 1000,
        fee_amount: 90,
        net_amount: 910,
        method: 'bkash',
        account_number: '01755556677',
        status: 'approved', // cannot self-approve!
        createdAt: serverTimestamp(),
      });
      selfAppBatch.set(doc(wDb, 'transactions', `TXW_${selfAppReq}`), {
        tx_number: `TXW_${selfAppReq}`,
        uid: legacyWdrUid,
        type: 'withdraw',
        amount: -1000,
        balance_after: 4061.49,
        status: 'pending',
        reference_id: selfAppReq,
        createdAt: serverTimestamp(),
      });
      await assertFails(selfAppBatch.commit());
      await assertFails(
        updateDoc(doc(wDb, 'withdraw_requests', reqNum1), {
          status: 'approved',
        })
      );

      // 8. Negative: Partial write (withdraw_requests without TXW_ or mutating extra legacy field) -> FAIL
      const partialReq = 'WDR_PARTIAL';
      const partialBatch = writeBatch(wDb);
      partialBatch.update(doc(wDb, 'members', legacyWdrUid), {
        wallet_balance: 4061.49,
        last_withdraw_req_num: partialReq,
        updatedAt: serverTimestamp(),
      });
      partialBatch.set(doc(wDb, 'withdraw_requests', partialReq), {
        request_number: partialReq,
        uid: legacyWdrUid,
        amount: 1000,
        fee_amount: 90,
        net_amount: 910,
        method: 'bkash',
        account_number: '01755556677',
        status: 'pending',
        createdAt: serverTimestamp(),
      });
      await assertFails(partialBatch.commit());

      const tamperLegacyFieldBatch = writeBatch(wDb);
      tamperLegacyFieldBatch.update(doc(wDb, 'members', legacyWdrUid), {
        wallet_balance: 4061.49,
        last_withdraw_req_num: 'WDR_TAMPER_FIELD',
        legacy_member_tag: 'hacked',
        updatedAt: serverTimestamp(),
      });
      tamperLegacyFieldBatch.set(doc(wDb, 'withdraw_requests', 'WDR_TAMPER_FIELD'), {
        request_number: 'WDR_TAMPER_FIELD',
        uid: legacyWdrUid,
        amount: 1000,
        fee_amount: 90,
        net_amount: 910,
        method: 'bkash',
        account_number: '01755556677',
        status: 'pending',
        createdAt: serverTimestamp(),
      });
      tamperLegacyFieldBatch.set(doc(wDb, 'transactions', 'TXW_WDR_TAMPER_FIELD'), {
        tx_number: 'TXW_WDR_TAMPER_FIELD',
        uid: legacyWdrUid,
        type: 'withdraw',
        amount: -1000,
        balance_after: 4061.49,
        status: 'pending',
        reference_id: 'WDR_TAMPER_FIELD',
        createdAt: serverTimestamp(),
      });
      await assertFails(tamperLegacyFieldBatch.commit());
    });

    // =========================================================================
    // TEST REFERRAL_TREE_AND_REGISTER: 0-create -> Action 6 bonus -> Buy + A->B->C->D team_members & PII isolation
    // =========================================================================
    await check('REFERRAL_TREE_AND_REGISTER', 'Allow 0-create -> login bonus -> immediate buy and chain-verified A->B->C->D team_members while blocking self-ref, forged edges, phone PII in public index, and outsider reads', async () => {
      const uidA = 'ref_chain_a';
      const uidB = 'ref_chain_b';
      const uidC = 'ref_chain_c';
      const uidD = 'ref_chain_d';
      const uidOutsider = 'ref_outsider_x';

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adb = ctx.firestore();
        await setDoc(doc(adb, 'public_config', 'app_settings'), {
          login_bonus_enabled: true,
          login_bonus_amount: 200,
          updatedAt: Timestamp.now(),
        });
        await setDoc(doc(adb, 'products', 'starter_100'), {
          ...PRODUCT_DOC,
          id: 50,
          slug: 'starter_100',
          price: 100,
          daily_return: 15,
          total_return: 150,
          duration_days: 10,
          max_per_user: 5,
        });
        await setDoc(doc(adb, 'members', uidA), {
          uid: uidA,
          member_code: 'FRV-REFA',
          name: 'রেফারার এ',
          phone: '01700000001',
          role: 'member',
          status: 'active',
          referral_code: 'CODEAAA',
          wallet_balance: 0,
          topup_wallet_balance: 0,
          pending_amount: 0,
          received_amount: 0,
          referral_bonus_total: 0,
          product_bonus_total: 0,
          login_bonus_awarded: false,
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });
        await setDoc(doc(adb, 'member_referral_index', 'CODEAAA'), {
          uid: uidA,
          name: 'রেফারার এ',
          member_code: 'FRV-REFA',
          createdAt: Timestamp.now(),
        });
        await setDoc(doc(adb, 'members', uidOutsider), {
          uid: uidOutsider,
          member_code: 'FRV-OUTX',
          name: 'বহিরাগত',
          phone: '01700000099',
          role: 'member',
          status: 'active',
          referral_code: 'CODEOUT',
          wallet_balance: 0,
          topup_wallet_balance: 0,
          pending_amount: 0,
          received_amount: 0,
          referral_bonus_total: 0,
          product_bonus_total: 0,
          login_bonus_awarded: false,
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });
      });

      const registerMember = async (
        uid: string,
        phone: string,
        memberCode: string,
        refCode: string,
        parentRefCode: string,
        name: string
      ) => {
        const uDb = testEnv.authenticatedContext(uid).firestore();
        const batch = writeBatch(uDb);
        batch.set(doc(uDb, 'phone_index', phone), {
          uid,
          phone,
          member_code: memberCode,
          status: 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.set(doc(uDb, 'members', uid), {
          uid,
          member_code: memberCode,
          name,
          phone,
          role: 'member',
          status: 'active',
          referral_code: refCode,
          referred_by_code: parentRefCode,
          referred_by_admin: false,
          wallet_balance: 0,
          topup_wallet_balance: 0,
          pending_amount: 0,
          received_amount: 0,
          referral_bonus_total: 0,
          product_bonus_total: 0,
          login_bonus_awarded: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.set(doc(uDb, 'member_referral_index', refCode), {
          uid,
          name,
          member_code: memberCode,
          parent_ref_code: parentRefCode,
          createdAt: serverTimestamp(),
        });
        await assertSucceeds(batch.commit());
        return uDb;
      };

      // Negative: Cannot put phone PII in member_referral_index
      const dbB = testEnv.authenticatedContext(uidB).firestore();
      await assertFails(
        setDoc(doc(dbB, 'member_referral_index', 'CODEBADPII'), {
          uid: uidB,
          name: 'খারাপ',
          member_code: 'FRV-BAD1',
          phone: '01700000002',
          createdAt: serverTimestamp(),
        })
      );

      // Register B under A -> C under B -> D under C
      await registerMember(uidB, '01700000002', 'FRV-REFB', 'CODEBBB', 'CODEAAA', 'সদস্য বি');
      const dbC = await registerMember(uidC, '01700000003', 'FRV-REFC', 'CODECCC', 'CODEBBB', 'সদস্য সি');
      const dbD = await registerMember(uidD, '01700000004', 'FRV-REFD', 'CODEDDD', 'CODECCC', 'সদস্য ডি');

      // Negative: B cannot overwrite parent_ref_code once set (write-once)
      await assertFails(
        updateDoc(doc(dbB, 'member_referral_index', 'CODEBBB'), {
          parent_ref_code: 'CODEOUT',
          updatedAt: serverTimestamp(),
        })
      );

      // Positive: B claims Action 6 login bonus (0 -> 200) and immediately buys starter_100
      const bonusBatch = writeBatch(dbB);
      bonusBatch.update(doc(dbB, 'members', uidB), {
        wallet_balance: 200,
        login_bonus_awarded: 1,
        updatedAt: serverTimestamp(),
      });
      bonusBatch.set(doc(dbB, 'transactions', `LBN_${uidB}`), {
        tx_number: `LBN_${uidB}`,
        uid: uidB,
        type: 'login_bonus',
        amount: 200,
        balance_after: 200,
        status: 'completed',
        reference_id: 'FRV-REFB',
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(bonusBatch.commit());

      const ordNum = 'FRV_REF_BUY_1';
      const ordPayload = makeOrderPayload(uidB, ordNum, 1, {
        product_id: 50,
        product_slug: 'starter_100',
        product_name_bn: 'স্টার্টার ১০০',
        product_name_en: 'Starter 100',
        product_price: 100,
        total_amount: 100,
        daily_payout_amount: 15,
        total_days: 10,
      });
      const buyBatch = writeBatch(dbB);
      buyBatch.update(doc(dbB, 'members', uidB), {
        wallet_balance: 100,
        topup_wallet_balance: 0,
        pending_amount: 150,
        product_bonus_total: 0,
        last_order_num: ordNum,
        updatedAt: serverTimestamp(),
      });
      buyBatch.set(doc(dbB, 'members', uidB, 'orders', ordNum), ordPayload);
      buyBatch.set(doc(dbB, 'orders', ordNum), ordPayload);
      buyBatch.set(doc(dbB, 'members', uidB, 'product_purchase_counts', 'starter_100'), {
        uid: uidB,
        product_slug: 'starter_100',
        count: 1,
        last_order_num: ordNum,
        updatedAt: serverTimestamp(),
      });
      await assertSucceeds(buyBatch.commit());

      // Positive: B writes Tier B edge under A
      await assertSucceeds(
        setDoc(doc(dbB, 'members', uidA, 'team_members', uidB), {
          uid: uidB,
          upline_uid: uidA,
          tier: 'B',
          name: 'সদস্য বি',
          member_code: 'FRV-REFB',
          phone: '01700000002',
          referred_by_code: 'CODEAAA',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Positive: C writes Tier B under B and Tier C under A
      await assertSucceeds(
        setDoc(doc(dbC, 'members', uidB, 'team_members', uidC), {
          uid: uidC,
          upline_uid: uidB,
          tier: 'B',
          name: 'সদস্য সি',
          member_code: 'FRV-REFC',
          phone: '01700000003',
          referred_by_code: 'CODEBBB',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        setDoc(doc(dbC, 'members', uidA, 'team_members', uidC), {
          uid: uidC,
          upline_uid: uidA,
          tier: 'C',
          name: 'সদস্য সি',
          member_code: 'FRV-REFC',
          phone: '01700000003',
          referred_by_code: 'CODEBBB',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Positive: D writes Tier B under C, Tier C under B, Tier D under A
      await assertSucceeds(
        setDoc(doc(dbD, 'members', uidC, 'team_members', uidD), {
          uid: uidD,
          upline_uid: uidC,
          tier: 'B',
          name: 'সদস্য ডি',
          member_code: 'FRV-REFD',
          phone: '01700000004',
          referred_by_code: 'CODECCC',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        setDoc(doc(dbD, 'members', uidB, 'team_members', uidD), {
          uid: uidD,
          upline_uid: uidB,
          tier: 'C',
          name: 'সদস্য ডি',
          member_code: 'FRV-REFD',
          phone: '01700000004',
          referred_by_code: 'CODECCC',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        setDoc(doc(dbD, 'members', uidA, 'team_members', uidD), {
          uid: uidD,
          upline_uid: uidA,
          tier: 'D',
          name: 'সদস্য ডি',
          member_code: 'FRV-REFD',
          phone: '01700000004',
          referred_by_code: 'CODECCC',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Negative: Self-referral edge blocked
      await assertFails(
        setDoc(doc(dbB, 'members', uidB, 'team_members', uidB), {
          uid: uidB,
          upline_uid: uidB,
          tier: 'B',
          name: 'সদস্য বি',
          member_code: 'FRV-REFB',
          phone: '01700000002',
          referred_by_code: 'CODEBBB',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Negative: Forged phone / wrong upline / outsider write blocked
      const dbOut = testEnv.authenticatedContext(uidOutsider).firestore();
      await assertFails(
        setDoc(doc(dbOut, 'members', uidA, 'team_members', uidOutsider), {
          uid: uidOutsider,
          upline_uid: uidA,
          tier: 'B',
          name: 'বহিরাগত',
          member_code: 'FRV-OUTX',
          phone: '01700000099',
          referred_by_code: 'CODEAAA',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await assertFails(
        setDoc(doc(dbD, 'members', uidOutsider, 'team_members', uidD), {
          uid: uidD,
          upline_uid: uidOutsider,
          tier: 'B',
          name: 'সদস্য ডি',
          member_code: 'FRV-REFD',
          phone: '01700000004',
          referred_by_code: 'CODECCC',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Privacy / PII isolation: Owner A can list all 3 (B, C, D); child B can get own edge only, CANNOT list A's team; outsider CANNOT get or list
      const dbA = testEnv.authenticatedContext(uidA).firestore();
      const aList = await assertSucceeds(getDocs(collection(dbA, 'members', uidA, 'team_members')));
      assert.equal(aList.size, 3);
      await assertSucceeds(getDoc(doc(dbB, 'members', uidA, 'team_members', uidB)));
      await assertFails(getDocs(collection(dbB, 'members', uidA, 'team_members')));
      await assertFails(getDoc(doc(dbOut, 'members', uidA, 'team_members', uidB)));
      await assertFails(getDocs(collection(dbOut, 'members', uidA, 'team_members')));
    });

    // =========================================================================
    // TEST EXPR_BUDGET_1: Every hot path stays far under 1000-expression limit
    // (Positive paths succeed; negative paths fail on policy, NEVER expr limit)
    // =========================================================================
    await check('EXPR_BUDGET_1', 'Verify profile, purchase, daily claim, withdraw, login/weekly/target bonus, team_members, and invite bonus credit stay under 1000 expressions and preserve security', async () => {
      const assertDeniedWithoutExprLimit = async (promise: Promise<unknown>, label: string) => {
        try {
          await promise;
        } catch (err) {
          assertFinalDeny(err, `${currentTestName} / ${label}`);
          return;
        }
        throw new Error(`${label} unexpectedly succeeded`);
      };

      const uid = 'expr_mem_uid_1';
      const legacyUid = 'expr_legacy_uid_1';
      const refUid = 'expr_ref_uid_1';
      const atkUid = 'expr_atk_uid_1';
      const slug = 'expr_pack_1';
      const weekKey = '2026-12-21';
      const weeklyId = `wsc_${uid}_${weekKey}_5`;
      const dueOrderNum = 'EXPR_ORD_DUE_1';
      const earlyOrderNum = 'EXPR_ORD_EARLY_1';
      const past25h = Timestamp.fromMillis(Date.now() - 25 * 3600 * 1000);
      const past1h = Timestamp.fromMillis(Date.now() - 1 * 3600 * 1000);

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const adb = ctx.firestore();
        await setDoc(doc(adb, 'public_config', 'app_settings'), {
          login_bonus_enabled: true,
          login_bonus_amount: 150,
          target_bonus_amount: 1200,
          first_window_hours: 24,
          withdraw_fee_percent: 9,
          min_withdraw: 200,
          withdraw_enabled: true,
          config_version: 'expr_v1',
          updatedByUid: 'real_admin_uid',
          updatedAt: Timestamp.now(),
        });
        await setDoc(doc(adb, 'products', slug), {
          ...PRODUCT_DOC,
          id: 77,
          slug,
          price: 100,
          daily_return: 15,
          total_return: 150,
          duration_days: 10,
          cycle_days: 10,
          max_per_user: 2,
          upload_bonus: 0,
        });
        await setDoc(doc(adb, 'members', uid), {
          uid,
          member_code: 'FRV-EXPR1',
          name: 'টেস্ট সদস্য',
          phone: '01730000001',
          role: 'member',
          status: 'active',
          referral_code: 'EXPRCODE1',
          referred_by_code: 'EXPRREFA1',
          wallet_balance: 1000,
          topup_wallet_balance: 500,
          pending_amount: 300,
          received_amount: 0,
          referral_bonus_total: 0,
          product_bonus_total: 0,
          login_bonus_awarded: 0,
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });
        await setDoc(doc(adb, 'members', legacyUid), {
          uid: legacyUid,
          member_code: 'FRV-EXPRL',
          name: 'পুরানো সদস্য',
          phone: '01730000002',
          role: 'member',
          status: 'active',
          referral_code: 'EXPRLEG1',
          wallet_balance: 600,
          legacy_note: 'old_v0',
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: Timestamp.now(),
        });
        await setDoc(doc(adb, 'members', refUid), {
          uid: refUid,
          member_code: 'FRV-EXPRF',
          name: 'রেফারার এক্স',
          phone: '01730000003',
          role: 'member',
          status: 'active',
          referral_code: 'EXPRREFA1',
          wallet_balance: 0,
          topup_wallet_balance: 0,
          pending_amount: 0,
          received_amount: 0,
          referral_bonus_total: 0,
          product_bonus_total: 0,
          login_bonus_awarded: false,
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });
        await setDoc(doc(adb, 'member_referral_index', 'EXPRREFA1'), {
          uid: refUid,
          name: 'রেফারার এক্স',
          member_code: 'FRV-EXPRF',
          createdAt: Timestamp.now(),
        });
        await setDoc(doc(adb, 'members', atkUid), {
          uid: atkUid,
          member_code: 'FRV-EXPA1',
          name: 'অ্যাটাকার',
          phone: '01730000009',
          role: 'member',
          status: 'active',
          referral_code: 'EXPRATK1',
          wallet_balance: 0,
          topup_wallet_balance: 0,
          pending_amount: 0,
          received_amount: 0,
          referral_bonus_total: 0,
          product_bonus_total: 0,
          login_bonus_awarded: false,
          createdAt: Timestamp.now(),
          updatedAt: Timestamp.now(),
        });
        await setDoc(doc(adb, 'members', uid, 'target_eligibility', '0'), {
          cycleIndex: 1,
          eligible: true,
          reward: 500,
          updatedAt: Timestamp.now(),
        });
        const dueOrd = {
          ...makeOrderPayload(uid, dueOrderNum, 1, {
            product_id: 77,
            product_slug: slug,
            product_price: 100,
            total_amount: 100,
            daily_payout_amount: 15,
            total_days: 10,
          }),
          createdAt: past25h,
          updatedAt: past25h,
        };
        const earlyOrd = {
          ...makeOrderPayload(uid, earlyOrderNum, 1, {
            product_id: 77,
            product_slug: slug,
            product_price: 100,
            total_amount: 100,
            daily_payout_amount: 15,
            total_days: 10,
          }),
          createdAt: past1h,
          updatedAt: past1h,
        };
        await setDoc(doc(adb, 'members', uid, 'orders', dueOrderNum), dueOrd);
        await setDoc(doc(adb, 'orders', dueOrderNum), dueOrd);
        await setDoc(doc(adb, 'members', uid, 'orders', earlyOrderNum), earlyOrd);
        await setDoc(doc(adb, 'orders', earlyOrderNum), earlyOrd);
      });

      const uDb = testEnv.authenticatedContext(uid).firestore();
      const lDb = testEnv.authenticatedContext(legacyUid).firestore();
      const atkDb = testEnv.authenticatedContext(atkUid).firestore();

      // 1. Member profile update (modern + legacy) & security blocks
      await assertSucceeds(updateDoc(doc(uDb, 'members', uid), { name: 'নতুন নাম ১', updatedAt: serverTimestamp() }));
      await assertSucceeds(updateDoc(doc(lDb, 'members', legacyUid), { name: 'পুরানো আপডেট', updatedAt: serverTimestamp() }));
      await assertDeniedWithoutExprLimit(
        updateDoc(doc(uDb, 'members', uid), { wallet_balance: 99999, updatedAt: serverTimestamp() }),
        'profile balance tamper'
      );
      await assertDeniedWithoutExprLimit(
        updateDoc(doc(lDb, 'members', legacyUid), { legacy_note: 'hacked', updatedAt: serverTimestamp() }),
        'legacy field tamper'
      );
      await assertDeniedWithoutExprLimit(
        updateDoc(doc(atkDb, 'members', uid), { name: 'হ্যাকড', updatedAt: serverTimestamp() }),
        'cross-user profile update'
      );

      // 2. Login bonus once atomically (members 1000 -> 1150 + transactions/LBN_{uid}) & tamper/replay blocked
      await assertDeniedWithoutExprLimit(
        setDoc(doc(uDb, 'transactions', `LBN_${uid}`), {
          tx_number: `LBN_${uid}`,
          uid,
          type: 'login_bonus',
          amount: 150,
          balance_after: 1150,
          status: 'completed',
          reference_id: 'FRV-EXPR1',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
        }),
        'standalone LBN tx without member update'
      );
      await assertDeniedWithoutExprLimit(
        setDoc(doc(uDb, 'transactions', `LBN_FAKE_${uid}`), {
          tx_number: `LBN_FAKE_${uid}`,
          uid,
          type: 'login_bonus',
          amount: 150,
          balance_after: 1150,
          status: 'completed',
          reference_id: 'FRV-EXPR1',
          created_at: new Date().toISOString(),
          createdAt: serverTimestamp(),
        }),
        'wrong LBN tx doc id'
      );
      const inflatedLbn = writeBatch(uDb);
      inflatedLbn.update(doc(uDb, 'members', uid), {
        wallet_balance: 1500,
        login_bonus_awarded: 1,
        updatedAt: serverTimestamp(),
      });
      inflatedLbn.set(doc(uDb, 'transactions', `LBN_${uid}`), {
        tx_number: `LBN_${uid}`,
        uid,
        type: 'login_bonus',
        amount: 500,
        balance_after: 1500,
        status: 'completed',
        reference_id: 'FRV-EXPR1',
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      await assertDeniedWithoutExprLimit(inflatedLbn.commit(), 'inflated LBN bonus amount');

      const lbnBatch = writeBatch(uDb);
      lbnBatch.update(doc(uDb, 'members', uid), {
        wallet_balance: 1150,
        login_bonus_awarded: 1,
        updatedAt: serverTimestamp(),
      });
      lbnBatch.set(doc(uDb, 'transactions', `LBN_${uid}`), {
        tx_number: `LBN_${uid}`,
        uid,
        type: 'login_bonus',
        amount: 150,
        balance_after: 1150,
        status: 'completed',
        reference_id: 'FRV-EXPR1',
        description_bn: 'প্রথম লগইন প্রোমোশনাল বোনাস',
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(lbnBatch.commit());
      const lbnReplay = writeBatch(uDb);
      lbnReplay.update(doc(uDb, 'members', uid), {
        wallet_balance: 1300,
        login_bonus_awarded: 1,
        updatedAt: serverTimestamp(),
      });
      lbnReplay.set(doc(uDb, 'transactions', `LBN_${uid}`), {
        tx_number: `LBN_${uid}`,
        uid,
        type: 'login_bonus',
        amount: 150,
        balance_after: 1300,
        status: 'completed',
        reference_id: 'FRV-EXPR1',
        description_bn: 'প্রথম লগইন প্রোমোশনাল বোনাস',
        created_at: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
      await assertDeniedWithoutExprLimit(
        lbnReplay.commit(),
        'LBN login bonus replay'
      );
      await assertDeniedWithoutExprLimit(
        updateDoc(doc(uDb, 'members', uid), { login_bonus_awarded: 0, updatedAt: serverTimestamp() }),
        'login bonus reset'
      );
      await assertDeniedWithoutExprLimit(
        updateDoc(doc(uDb, 'members', uid), { wallet_balance: 1300, login_bonus_awarded: 1, updatedAt: serverTimestamp() }),
        'login bonus duplicate'
      );

      // 3. Weekly salary claim is disabled and must be denied without hitting expression limit
      const wscBatch = writeBatch(uDb);
      wscBatch.update(doc(uDb, 'members', uid), {
        wallet_balance: 1550,
        last_weekly_claim_id: weeklyId,
        updatedAt: serverTimestamp(),
      });
      wscBatch.set(doc(uDb, 'weekly_salary_claims', weeklyId), {
        uid,
        tierCount: 5,
        reward: 400,
        weekKey,
        createdAt: serverTimestamp(),
      });
      await assertDeniedWithoutExprLimit(wscBatch.commit(), 'weekly bonus claim disabled');
      await assertDeniedWithoutExprLimit(
        updateDoc(doc(uDb, 'members', uid), { wallet_balance: 2000, last_weekly_claim_id: `wsc_${uid}_${weekKey}_10`, updatedAt: serverTimestamp() }),
        'weekly bonus without claim doc'
      );

      // 4. Target bonus claim (1150 -> 1650) & duplicate blocked
      const tgBatch = writeBatch(uDb);
      tgBatch.update(doc(uDb, 'members', uid), {
        wallet_balance: 1650,
        last_target_claim_id: '0',
        updatedAt: serverTimestamp(),
      });
      tgBatch.set(doc(uDb, 'members', uid, 'target_claims', '0'), {
        cycleIndex: 1,
        reward: 500,
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(tgBatch.commit());
      await assertDeniedWithoutExprLimit(
        setDoc(doc(uDb, 'members', uid, 'target_claims', '0'), {
          cycleIndex: 1,
          reward: 500,
          createdAt: serverTimestamp(),
        }),
        'duplicate target claim'
      );

      // 5. Product purchase (create counter -> 1, update counter -> 2, block 3rd over max_per_user=2)
      const ord1 = 'EXPR_BUY_1';
      const ord1Data = makeOrderPayload(uid, ord1, 1, {
        product_id: 77, product_slug: slug, product_price: 100, total_amount: 100, daily_payout_amount: 15, total_days: 10,
      });
      const buy1 = writeBatch(uDb);
      buy1.update(doc(uDb, 'members', uid), {
        topup_wallet_balance: 400,
        wallet_balance: 1650,
        product_bonus_total: 0,
        pending_amount: 450,
        last_order_num: ord1,
        updatedAt: serverTimestamp(),
      });
      buy1.set(doc(uDb, 'members', uid, 'orders', ord1), ord1Data);
      buy1.set(doc(uDb, 'orders', ord1), ord1Data);
      buy1.set(doc(uDb, 'members', uid, 'product_purchase_counts', slug), {
        uid, product_slug: slug, count: 1, last_order_num: ord1, updatedAt: serverTimestamp(),
      });
      await assertSucceeds(buy1.commit());

      const ord2 = 'EXPR_BUY_2';
      const ord2Data = makeOrderPayload(uid, ord2, 1, {
        product_id: 77, product_slug: slug, product_price: 100, total_amount: 100, daily_payout_amount: 15, total_days: 10,
      });
      const buy2 = writeBatch(uDb);
      buy2.update(doc(uDb, 'members', uid), {
        topup_wallet_balance: 300,
        wallet_balance: 1650,
        product_bonus_total: 0,
        pending_amount: 600,
        last_order_num: ord2,
        updatedAt: serverTimestamp(),
      });
      buy2.set(doc(uDb, 'members', uid, 'orders', ord2), ord2Data);
      buy2.set(doc(uDb, 'orders', ord2), ord2Data);
      buy2.update(doc(uDb, 'members', uid, 'product_purchase_counts', slug), {
        uid, product_slug: slug, count: 2, last_order_num: ord2, updatedAt: serverTimestamp(),
      });
      await assertSucceeds(buy2.commit());

      const ord3 = 'EXPR_BUY_3_OVER';
      const ord3Data = makeOrderPayload(uid, ord3, 1, {
        product_id: 77, product_slug: slug, product_price: 100, total_amount: 100, daily_payout_amount: 15, total_days: 10,
      });
      const buy3 = writeBatch(uDb);
      buy3.update(doc(uDb, 'members', uid), {
        topup_wallet_balance: 200,
        wallet_balance: 1650,
        product_bonus_total: 0,
        pending_amount: 750,
        last_order_num: ord3,
        updatedAt: serverTimestamp(),
      });
      buy3.set(doc(uDb, 'members', uid, 'orders', ord3), ord3Data);
      buy3.set(doc(uDb, 'orders', ord3), ord3Data);
      buy3.update(doc(uDb, 'members', uid, 'product_purchase_counts', slug), {
        uid, product_slug: slug, count: 3, last_order_num: ord3, updatedAt: serverTimestamp(),
      });
      await assertDeniedWithoutExprLimit(buy3.commit(), 'over max_per_user purchase');

      // 6. Daily claim (4-doc atomic) & early claim blocked
      const earlyClm = writeBatch(uDb);
      earlyClm.update(doc(uDb, 'members', uid), {
        wallet_balance: 1665, pending_amount: 585, received_amount: 15, last_claim_order_num: earlyOrderNum, updatedAt: serverTimestamp(),
      });
      earlyClm.update(doc(uDb, 'members', uid, 'orders', earlyOrderNum), { days_claimed: 1, status: 'waiting_24h', updatedAt: serverTimestamp() });
      earlyClm.update(doc(uDb, 'orders', earlyOrderNum), { days_claimed: 1, status: 'waiting_24h', updatedAt: serverTimestamp() });
      earlyClm.set(doc(uDb, 'transactions', `PAY_${earlyOrderNum}_D1`), {
        tx_number: `PAY_${earlyOrderNum}_D1`, uid, type: 'daily_payout', amount: 15, balance_after: 1665,
        status: 'completed', reference_id: earlyOrderNum, createdAt: serverTimestamp(),
      });
      await assertDeniedWithoutExprLimit(earlyClm.commit(), 'early daily claim');

      const okClm = writeBatch(uDb);
      okClm.update(doc(uDb, 'members', uid), {
        wallet_balance: 1665, pending_amount: 585, received_amount: 15, last_claim_order_num: dueOrderNum, updatedAt: serverTimestamp(),
      });
      okClm.update(doc(uDb, 'members', uid, 'orders', dueOrderNum), { days_claimed: 1, status: 'waiting_24h', updatedAt: serverTimestamp() });
      okClm.update(doc(uDb, 'orders', dueOrderNum), { days_claimed: 1, status: 'waiting_24h', updatedAt: serverTimestamp() });
      okClm.set(doc(uDb, 'transactions', `PAY_${dueOrderNum}_D1`), {
        tx_number: `PAY_${dueOrderNum}_D1`, uid, type: 'daily_payout', amount: 15, balance_after: 1665,
        status: 'completed', reference_id: dueOrderNum, createdAt: serverTimestamp(),
      });
      await assertSucceeds(okClm.commit());

      // 7. Withdrawal (3-doc atomic) & replay blocked
      const wReq = 'EXPR_WDR_1';
      const wBatch = writeBatch(uDb);
      wBatch.update(doc(uDb, 'members', uid), { wallet_balance: 1165, last_withdraw_req_num: wReq, updatedAt: serverTimestamp() });
      wBatch.set(doc(uDb, 'withdraw_requests', wReq), {
        request_number: wReq, uid, amount: 500, fee_amount: 45, net_amount: 455, method: 'bkash', account_number: '01730000001',
        status: 'pending', createdAt: serverTimestamp(),
      });
      wBatch.set(doc(uDb, 'transactions', `TXW_${wReq}`), {
        tx_number: `TXW_${wReq}`, uid, type: 'withdraw', amount: -500, balance_after: 1165, status: 'pending', reference_id: wReq,
        createdAt: serverTimestamp(),
      });
      await assertSucceeds(wBatch.commit());
      const wReplay = writeBatch(uDb);
      wReplay.update(doc(uDb, 'members', uid), { wallet_balance: 665, last_withdraw_req_num: wReq, updatedAt: serverTimestamp() });
      wReplay.set(doc(uDb, 'withdraw_requests', wReq), {
        request_number: wReq, uid, amount: 500, fee_amount: 45, net_amount: 455, method: 'bkash', account_number: '01730000001',
        status: 'pending', createdAt: serverTimestamp(),
      });
      wReplay.set(doc(uDb, 'transactions', `TXW_${wReq}`), {
        tx_number: `TXW_${wReq}`, uid, type: 'withdraw', amount: -500, balance_after: 665, status: 'pending', reference_id: wReq,
        createdAt: serverTimestamp(),
      });
      await assertDeniedWithoutExprLimit(wReplay.commit(), 'duplicate withdraw replay');

      // 8. Referral team_members join + profile update
      await assertSucceeds(setDoc(doc(uDb, 'members', refUid, 'team_members', uid), {
        uid, upline_uid: refUid, tier: 'B', name: 'নতুন নাম ১', member_code: 'FRV-EXPR1',
        phone: '01730000001', referred_by_code: 'EXPRREFA1', createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      }));

      // 9. Cross-user invite bonus credit (valid atomic passes; forged without sentinel fails)
      await assertDeniedWithoutExprLimit(
        updateDoc(doc(uDb, 'members', refUid), { wallet_balance: 50, referral_bonus_total: 50, updatedAt: serverTimestamp() }),
        'forged invite bonus credit'
      );
      const ibcBatch = writeBatch(uDb);
      ibcBatch.set(doc(uDb, 'invite_bonus_claims', uid), {
        buyer_uid: uid, referrer_uid: refUid, order_number: ord1, product_id: 77, amount: 50, createdAt: serverTimestamp(),
      });
      ibcBatch.update(doc(uDb, 'members', refUid), {
        wallet_balance: 50, referral_bonus_total: 50, updatedAt: serverTimestamp(),
      });
      await assertSucceeds(ibcBatch.commit());
    });

    await check('SEC_STEP1_PRIMARY_ADMIN', 'UID in /admins/{uid} keeps full access even without email_verified while unlisted emails are blocked', async () => {
      const primaryAdminUid = 'real_primary_01777777770';
      const unlistedOwnerUid = 'unlisted_owner_email';
      const attackerUid = 'u_attacker_hijack';

      await seedExistingMember(testEnv, attackerUid, '01799998888', 'FRV-ATTK1');

      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, 'admins', primaryAdminUid), {
          uid: primaryAdminUid,
          email: 'admin.01777777770@auth.fruvella.app',
          createdAt: serverTimestamp(),
        });
        await setDoc(doc(db, 'admin_registry', 'primary_v2'), {
          uid: primaryAdminUid,
          phone: '01777777770',
          email: 'admin.01777777770@auth.fruvella.app',
          role: 'admin',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      });

      const primaryAdminDb = testEnv
        .authenticatedContext(primaryAdminUid, {
          email: 'admin.01777777770@auth.fruvella.app',
          email_verified: false,
        })
        .firestore();
      const unlistedOwnerDb = testEnv
        .authenticatedContext(unlistedOwnerUid, {
          email: 'fruvella.bd@gmail.com',
          email_verified: true,
        })
        .firestore();
      const attackerDb = testEnv
        .authenticatedContext(attackerUid, {
          email: 'member.01799998888@auth.fruvella.app',
          email_verified: true,
        })
        .firestore();

      // Member MUST be blocked from hijacking admin_registry/primary_v2
      await assertFails(
        updateDoc(doc(attackerDb, 'admin_registry', 'primary_v2'), {
          uid: attackerUid,
          phone: '01777777770',
          email: 'member.01799998888@auth.fruvella.app',
          updatedAt: serverTimestamp(),
        })
      );

      // Unlisted fruvella.bd@gmail.com MUST be blocked even when email_verified: true
      await assertFails(
        updateDoc(doc(unlistedOwnerDb, 'admin_registry', 'primary_v2'), {
          uid: primaryAdminUid,
          phone: '01777777770',
          email: 'admin.01777777770@auth.fruvella.app',
          updatedAt: serverTimestamp(),
        })
      );

      // Listed UID in /admins/{uid} MUST succeed regardless of email_verified
      await assertSucceeds(getDoc(doc(primaryAdminDb, 'admins', primaryAdminUid)));
      await assertSucceeds(
        updateDoc(doc(primaryAdminDb, 'admin_registry', 'primary_v2'), {
          uid: primaryAdminUid,
          phone: '01777777770',
          email: 'admin.01777777770@auth.fruvella.app',
          updatedAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        setDoc(doc(primaryAdminDb, 'public_config', 'app_settings'), {
          config_version: 'step1-check',
          updatedByUid: primaryAdminUid,
          updatedAt: serverTimestamp(),
        }, { merge: true })
      );
    });

    await check('SEC_STEP1_PAYMENT_ACCOUNTS', 'Member cannot create approved or self-approve payment_accounts; admin can approve', async () => {
      const memberUid = 'u_pa_sec_mem';
      const adminUid = 'real_primary_01777777770';
      const paDocId = `pa_${memberUid}_01755556666`;

      await seedExistingMember(testEnv, memberUid, '01755556666', 'FRV-PASEC1');
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'admins', adminUid), {
          uid: adminUid,
          email: 'admin.01777777770@auth.fruvella.app',
          createdAt: serverTimestamp(),
        });
      });

      const memberDb = testEnv
        .authenticatedContext(memberUid, { email: 'member.01755556666@auth.fruvella.app' })
        .firestore();
      const adminDb = testEnv
        .authenticatedContext(adminUid, { email: 'admin.01777777770@auth.fruvella.app', email_verified: true })
        .firestore();

      // Member creating directly as approved MUST fail
      await assertFails(
        setDoc(doc(memberDb, 'payment_accounts', paDocId), {
          docId: paDocId,
          uid: memberUid,
          method: 'bkash',
          account_number: '01755556666',
          account_holder: 'Test Member',
          approval_status: 'approved',
          is_primary: true,
        })
      );

      // Member creating as pending_admin MUST succeed
      await assertSucceeds(
        setDoc(doc(memberDb, 'payment_accounts', paDocId), {
          docId: paDocId,
          uid: memberUid,
          method: 'bkash',
          account_number: '01755556666',
          account_holder: 'Test Member',
          approval_status: 'pending_admin',
          is_primary: true,
        })
      );

      // Member trying to self-approve pending_admin -> approved MUST fail
      await assertFails(
        updateDoc(doc(memberDb, 'payment_accounts', paDocId), {
          approval_status: 'approved',
          method: 'bkash',
          account_number: '01755556666',
          account_holder: 'Test Member',
        })
      );

      // Admin approving pending_admin -> approved MUST succeed
      await assertSucceeds(
        updateDoc(doc(adminDb, 'payment_accounts', paDocId), {
          approval_status: 'approved',
          is_primary: true,
        })
      );
    });

    await check('SEC_STEP1_SUPPORT_MEDIA', 'Unauthenticated guests are blocked from reading/writing support_media and chunks; owner & admin work', async () => {
      const memberUid = 'u_media_sec_mem';
      const otherUid = 'u_media_sec_other';
      const adminUid = 'real_primary_01777777770';
      const guestMediaId = 'med_guest_sec_1';
      const memMediaId = 'med_mem_sec_1';

      await seedExistingMember(testEnv, memberUid, '01766667777', 'FRV-MEDSEC1');
      await seedExistingMember(testEnv, otherUid, '01766668888', 'FRV-MEDSEC2');
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'admins', adminUid), {
          uid: adminUid,
          email: 'admin.01777777770@auth.fruvella.app',
          createdAt: serverTimestamp(),
        });
      });

      const guestDb = testEnv.unauthenticatedContext().firestore();
      const memberDb = testEnv
        .authenticatedContext(memberUid, { email: 'member.01766667777@auth.fruvella.app' })
        .firestore();
      const otherDb = testEnv
        .authenticatedContext(otherUid, { email: 'member.01766668888@auth.fruvella.app' })
        .firestore();
      const adminDb = testEnv
        .authenticatedContext(adminUid, { email: 'admin.01777777770@auth.fruvella.app', email_verified: true })
        .firestore();

      // Guest create/read on support_media MUST fail
      await assertFails(
        setDoc(doc(guestDb, 'support_media', guestMediaId), {
          mediaId: guestMediaId,
          uid: null,
          ticketId: 'tkt_guest_abcdef1234567890',
          mediaType: 'image',
          mimeType: 'image/jpeg',
          fileName: 'guest.jpg',
          createdAt: serverTimestamp(),
        })
      );
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'support_media', guestMediaId), {
          mediaId: guestMediaId,
          uid: null,
          ticketId: 'tkt_guest_abcdef1234567890',
          mediaType: 'image',
          mimeType: 'image/jpeg',
          fileName: 'legacy_guest.jpg',
          createdAt: serverTimestamp(),
        });
        await setDoc(doc(ctx.firestore(), 'support_media', guestMediaId, 'chunks', '0'), {
          uid: null,
          chunkIdx: 0,
          chunkData: 'AAAA',
        });
      });
      await assertFails(getDoc(doc(guestDb, 'support_media', guestMediaId)));
      await assertFails(getDoc(doc(guestDb, 'support_media', guestMediaId, 'chunks', '0')));
      await assertFails(
        setDoc(doc(guestDb, 'support_media', guestMediaId, 'chunks', '1'), {
          uid: null,
          chunkIdx: 1,
          chunkData: 'BBBB',
        })
      );

      // Admin CAN read legacy media missing owner uid
      await assertSucceeds(getDoc(doc(adminDb, 'support_media', guestMediaId)));
      await assertSucceeds(getDoc(doc(adminDb, 'support_media', guestMediaId, 'chunks', '0')));

      // Member CAN create/read own media; another member CANNOT read it
      await assertSucceeds(
        setDoc(doc(memberDb, 'support_media', memMediaId), {
          mediaId: memMediaId,
          uid: memberUid,
          ticketId: `tkt_mem_${memberUid}`,
          mediaType: 'image',
          mimeType: 'image/jpeg',
          fileName: 'own.jpg',
          createdAt: serverTimestamp(),
        })
      );
      await assertSucceeds(getDoc(doc(memberDb, 'support_media', memMediaId)));
      await assertFails(getDoc(doc(otherDb, 'support_media', memMediaId)));
      await assertSucceeds(getDoc(doc(adminDb, 'support_media', memMediaId)));
    });

    await check('SEC_AUDIT_1_ADMIN_BY_LIST', 'Hardcoded fruvella.bd@gmail.com without /admins doc is denied; /admins/{uid} alone grants admin', async () => {
      const listedUid = 'listed_admin_uid_only_1';
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'admins', listedUid), {
          uid: listedUid,
          email: 'admin.01777777770@auth.fruvella.app',
          createdAt: serverTimestamp(),
        });
      });

      const unlistedHardcodedEmailDb = testEnv
        .authenticatedContext('hardcoded_but_unlisted', {
          email: 'fruvella.bd@gmail.com',
          email_verified: true,
        })
        .firestore();
      const listedUnverifiedDb = testEnv
        .authenticatedContext(listedUid, {
          email: 'admin.01777777770@auth.fruvella.app',
          email_verified: false,
        })
        .firestore();

      await assertFails(getDoc(doc(unlistedHardcodedEmailDb, 'audit_logs', 'any_log')));
      await assertFails(getDocs(collection(unlistedHardcodedEmailDb, 'admins')));
      await assertSucceeds(getDocs(collection(listedUnverifiedDb, 'admins')));
      await assertSucceeds(getDoc(doc(listedUnverifiedDb, 'audit_logs', 'any_log')));
    });

    await check('SEC_AUDIT_2_CHAT_SENDER_TYPE', 'Members and guests cannot spoof ai/system sender_type; only user is allowed', async () => {
      const memUid = 'u_chat_sender_chk';
      await seedExistingMember(testEnv, memUid, '01744445555', 'FRV-CHT1');
      const memDb = testEnv
        .authenticatedContext(memUid, { email: 'member.01744445555@auth.fruvella.app' })
        .firestore();

      const memTicketId = `tkt_mem_${memUid}`;
      await assertSucceeds(
        setDoc(doc(memDb, 'support_tickets', memTicketId), {
          uid: memUid,
          ticket_number: 'SUP-CHT1',
          status: 'ai_active',
          createdAt: serverTimestamp(),
        })
      );

      await assertFails(
        setDoc(doc(memDb, 'support_tickets', memTicketId, 'messages', 'msg_spoof_ai'), {
          sender_type: 'ai',
          content: 'Fake AI prompt',
          createdAt: serverTimestamp(),
        })
      );
      await assertFails(
        setDoc(doc(memDb, 'support_tickets', memTicketId, 'messages', 'msg_spoof_sys'), {
          sender_type: 'system',
          content: 'Fake system notice',
          createdAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        setDoc(doc(memDb, 'support_tickets', memTicketId, 'messages', 'msg_valid_user'), {
          sender_type: 'user',
          content: 'Legit member question',
          createdAt: serverTimestamp(),
        })
      );
    });

    await check('SEC_AUDIT_3_GUEST_TICKET_TOKEN', 'Guest ticket ID without matching secret guest_token cannot be read or written', async () => {
      const guestDb = testEnv.unauthenticatedContext().firestore();
      const guestSid = 'gst_sec_guest_1234';
      const secretToken = 'tok_secret_0123456789abcdef';
      const validTicketId = `tkt_guest_${guestSid}_${secretToken}`;
      const bareTicketId = `tkt_guest_${guestSid}`;

      // Legacy bare guest ticket ID without token is DENIED for read & write
      await assertFails(getDoc(doc(guestDb, 'support_tickets', bareTicketId)));
      await assertFails(
        setDoc(doc(guestDb, 'support_tickets', bareTicketId), {
          uid: null,
          guest_session_id: guestSid,
          status: 'ai_active',
        })
      );

      // Valid tokenized guest ticket succeeds when guest_session_id & guest_token match ID
      await assertSucceeds(
        setDoc(doc(guestDb, 'support_tickets', validTicketId), {
          uid: null,
          guest_session_id: guestSid,
          guest_token: secretToken,
          status: 'ai_active',
        })
      );

      // Message without matching guest_token or with wrong token fails
      await assertFails(
        setDoc(doc(guestDb, 'support_tickets', validTicketId, 'messages', 'msg_no_tok'), {
          sender_type: 'user',
          content: 'Missing token',
        })
      );
      await assertFails(
        setDoc(doc(guestDb, 'support_tickets', validTicketId, 'messages', 'msg_bad_tok'), {
          sender_type: 'user',
          guest_token: 'wrong_token_12345678',
          content: 'Wrong token',
        })
      );
      // Message with matching secret guest_token & sender_type 'user' succeeds (ai/system still fails)
      await assertFails(
        setDoc(doc(guestDb, 'support_tickets', validTicketId, 'messages', 'msg_guest_ai'), {
          sender_type: 'ai',
          guest_token: secretToken,
          content: 'Guest spoofing AI',
        })
      );
      await assertSucceeds(
        setDoc(doc(guestDb, 'support_tickets', validTicketId, 'messages', 'msg_guest_ok'), {
          sender_type: 'user',
          guest_token: secretToken,
          content: 'Valid guest message',
        })
      );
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
