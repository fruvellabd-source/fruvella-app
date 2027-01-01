/**
 * Shared pure scheduling helpers for FRUVELLA's strict 24h-cycle daily claim model.
 *
 * Rules:
 * 1. Each order unlocks strictly 24h (intervalMs) after purchase (`purchaseMs + intervalMs`).
 *    Never claimable immediately after purchase.
 * 2. Before unlock / during locked cycle: button is disabled & displays remaining time (`nextUnlockMs - nowMs`).
 * 3. Once a 24h cycle opens: button is active ("গ্রহণ করুন") with NO timer shown to the member
 *    while the next 24h boundary ticks silently in the background.
 * 4. Claiming late (e.g. +1h into Cycle 1) deducts late time automatically, so next unlock is
 *    `purchaseMs + (currentCycle + 1) * intervalMs` (23:00:00 remaining, not 24:00:00).
 * 5. Strictly ONE claim allowed per 24h cycle (`[purchaseMs + k*24h, purchaseMs + (k+1)*24h)`),
 *    enforced on UI, client backend, and Firestore Security Rules.
 */

export const BD_OFFSET_MS = 6 * 3600 * 1000;
export const DAY_MS = 86_400_000;
export const MIN_VALID_EPOCH_MS = 1577836800000; // 2020-01-01T00:00:00Z
export const MAX_VALID_EPOCH_MS = 4102444800000; // 2100-01-01T00:00:00Z

export function bdDayIndex(ms: number): number {
  return Math.floor((ms + BD_OFFSET_MS) / DAY_MS);
}

export function bdDateKey(ms: number): string {
  return new Date(ms + BD_OFFSET_MS).toISOString().slice(0, 10);
}

export function bdTimeOfDayMs(ms: number): number {
  return (((Math.round(ms) + BD_OFFSET_MS) % DAY_MS) + DAY_MS) % DAY_MS;
}

export function isValidEpochSlotMs(v: unknown): v is number {
  const n = Number(v);
  return Number.isFinite(n) && n >= MIN_VALID_EPOCH_MS && n <= MAX_VALID_EPOCH_MS;
}

export function getNextBdMidnightMs(nowMs: number): number {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const nextDayIdx = bdDayIndex(safeNow) + 1;
  return Math.round(nextDayIdx * DAY_MS - BD_OFFSET_MS);
}

/**
 * Resolves an order's immutable purchase base timestamp in epoch ms.
 * Uses `max(orderedAtMs, createdTsMs)` when both are within 5 minutes so client
 * unlock timing aligns with Firestore `ord.createdAt` serverTimestamp precision.
 */
export function resolveOrderPurchaseBaseMs(opts: {
  effectivePurchaseMs?: number;
  orderedAtMs?: number;
  createdTsMs?: number;
  storedFirstMs?: number;
  fallbackAnchorMs?: number;
  firstHours?: number;
}): number {
  const effMs = Number(opts.effectivePurchaseMs);
  if (Number.isFinite(effMs) && effMs > 0) {
    return Math.round(effMs);
  }
  const intervalMs = Math.max(1, Number(opts.firstHours || 24) || 24) * 3600 * 1000;
  const ordMs = Number(opts.orderedAtMs);
  const crMs = Number(opts.createdTsMs);
  const hasFreshPurchaseCreatedAt =
    Number.isFinite(crMs) &&
    crMs > 0 &&
    Number.isFinite(ordMs) &&
    ordMs > 0 &&
    Math.abs(crMs - ordMs) <= 300_000;

  if (hasFreshPurchaseCreatedAt) {
    return Math.round(Math.max(ordMs, crMs));
  }
  if (Number.isFinite(ordMs) && ordMs > 0) {
    return Math.round(ordMs);
  }
  if (Number.isFinite(crMs) && crMs > 0) {
    return Math.round(crMs);
  }
  if (Number.isFinite(opts.fallbackAnchorMs) && (opts.fallbackAnchorMs as number) > 0) {
    return Math.round((opts.fallbackAnchorMs as number) - intervalMs);
  }
  if (Number.isFinite(opts.storedFirstMs) && (opts.storedFirstMs as number) > 0) {
    return Math.round((opts.storedFirstMs as number) - intervalMs);
  }
  return NaN;
}

/**
 * Computes exact unlock timestamp for `dayNumber` (1-indexed: D1, D2, D3, ...):
 * `purchaseMs + dayNumber * intervalMs`.
 */
export function computeOrderDayUnlockMs(opts: {
  effectivePurchaseMs?: number;
  orderedAtMs?: number;
  createdTsMs?: number;
  storedFirstMs?: number;
  fallbackAnchorMs?: number;
  dayNumber: number;
  firstHours?: number;
}): number {
  const intervalMs = Math.max(1, Number(opts.firstHours || 24) || 24) * 3600 * 1000;
  const dayNum = Math.max(1, Math.floor(Number(opts.dayNumber || 1) || 1));
  const purchaseMs = resolveOrderPurchaseBaseMs(opts);
  if (Number.isFinite(purchaseMs) && purchaseMs > 0) {
    return Math.round(purchaseMs + dayNum * intervalMs);
  }
  if (Number.isFinite(opts.storedFirstMs) && (opts.storedFirstMs as number) > 0) {
    return Math.round(opts.storedFirstMs as number);
  }
  return NaN;
}

export interface FixedCycleScheduleResult {
  canClaim: boolean;
  blockReasonKind: 'completed' | 'initial_wait' | 'already_claimed_cycle' | 'early_for_day' | null;
  purchaseMs: number;
  currentCycle: number;
  lastClaimCycle: number;
  nextUnlockMs: number;
  nextCycleAfterClaimMs: number;
}

/**
 * Evaluates the strict 24h-cycle claim state from `purchaseMs`:
 * - Cycle 0 (`[purchaseMs, purchaseMs + intervalMs)`): initial wait, never claimable.
 * - Cycle k >= 1 (`[purchaseMs + k*intervalMs, purchaseMs + (k+1)*intervalMs)`):
 *   claimable AT MOST ONCE per cycle, and only if `nowMs >= purchaseMs + (daysClaimed + 1)*intervalMs`.
 */
export function evaluateFixedCycleSchedule(opts: {
  purchaseMs: number;
  latestClaimMs?: number;
  nowMs: number;
  daysClaimed: number;
  totalDays: number;
  firstHours?: number;
}): FixedCycleScheduleResult {
  const intervalMs = Math.max(1, Number(opts.firstHours || 24) || 24) * 3600 * 1000;
  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now();
  const daysClaimed = Math.max(0, Math.floor(Number(opts.daysClaimed || 0) || 0));
  const totalDays = Math.max(1, Math.floor(Number(opts.totalDays || 1) || 1));
  const purchaseMs = Number(opts.purchaseMs);

  if (!Number.isFinite(purchaseMs) || purchaseMs <= 0) {
    return {
      canClaim: false,
      blockReasonKind: 'initial_wait',
      purchaseMs: NaN,
      currentCycle: 0,
      lastClaimCycle: -1,
      nextUnlockMs: Math.round(nowMs + intervalMs),
      nextCycleAfterClaimMs: Math.round(nowMs + intervalMs),
    };
  }

  if (daysClaimed >= totalDays) {
    return {
      canClaim: false,
      blockReasonKind: 'completed',
      purchaseMs,
      currentCycle: Math.max(0, Math.floor((nowMs - purchaseMs) / intervalMs)),
      lastClaimCycle: -1,
      nextUnlockMs: Math.round(purchaseMs + totalDays * intervalMs),
      nextCycleAfterClaimMs: Math.round(purchaseMs + totalDays * intervalMs),
    };
  }

  const firstUnlockMs = Math.round(purchaseMs + intervalMs);
  if (nowMs < firstUnlockMs) {
    return {
      canClaim: false,
      blockReasonKind: 'initial_wait',
      purchaseMs,
      currentCycle: 0,
      lastClaimCycle: -1,
      nextUnlockMs: firstUnlockMs,
      nextCycleAfterClaimMs: firstUnlockMs,
    };
  }

  const currentCycle = Math.max(1, Math.floor((nowMs - purchaseMs) / intervalMs));
  const nextCycleStartMs = Math.round(purchaseMs + (currentCycle + 1) * intervalMs);
  const latestClaimMs = Number(opts.latestClaimMs);
  const lastClaimCycle =
    Number.isFinite(latestClaimMs) && latestClaimMs >= purchaseMs
      ? Math.floor((latestClaimMs - purchaseMs) / intervalMs)
      : -1;

  if (Number.isFinite(latestClaimMs) && latestClaimMs > 0 && lastClaimCycle >= currentCycle) {
    const unlockAfterClaim = Math.round(purchaseMs + (lastClaimCycle + 1) * intervalMs);
    return {
      canClaim: false,
      blockReasonKind: 'already_claimed_cycle',
      purchaseMs,
      currentCycle,
      lastClaimCycle,
      nextUnlockMs: Math.max(nextCycleStartMs, unlockAfterClaim),
      nextCycleAfterClaimMs: Math.max(nextCycleStartMs, unlockAfterClaim),
    };
  }

  const nextDayUnlockMs = Math.round(purchaseMs + (daysClaimed + 1) * intervalMs);
  if (nowMs < nextDayUnlockMs) {
    return {
      canClaim: false,
      blockReasonKind: 'early_for_day',
      purchaseMs,
      currentCycle,
      lastClaimCycle,
      nextUnlockMs: nextDayUnlockMs,
      nextCycleAfterClaimMs: nextDayUnlockMs,
    };
  }

  return {
    canClaim: true,
    blockReasonKind: null,
    purchaseMs,
    currentCycle,
    lastClaimCycle,
    nextUnlockMs: nextCycleStartMs,
    nextCycleAfterClaimMs: nextCycleStartMs,
  };
}

/**
 * Returns the soonest occurrence of `anchorMs`'s Bangladesh time-of-day at or after `refNowMs`.
 */
export function nextOccurrenceAtOrAfterMs(anchorMs: number, refNowMs: number): number {
  const slotOfDay = bdTimeOfDayMs(anchorMs);
  const todayStartUtc = Math.floor((refNowMs + BD_OFFSET_MS) / DAY_MS) * DAY_MS - BD_OFFSET_MS;
  const candidateToday = todayStartUtc + slotOfDay;
  return candidateToday >= refNowMs ? candidateToday : candidateToday + DAY_MS;
}

/**
 * Advances fixed anchor by `intervalMs` steps until strictly after `afterMs`.
 */
export function computeNextUnifiedSlotAfterClaimMs(
  anchorMs: number,
  afterMs: number,
  firstHours = 24
): number {
  const hrs = Math.max(1, Number(firstHours) || 24);
  const intervalMs = hrs * 3600 * 1000;
  if (!Number.isFinite(afterMs)) {
    return Date.now() + intervalMs;
  }
  let slot = Number.isFinite(anchorMs) && anchorMs > 0 ? anchorMs : afterMs + intervalMs;
  if (slot <= afterMs) {
    slot += Math.floor((afterMs - slot) / intervalMs) * intervalMs;
  }
  let guard = 0;
  while (slot <= afterMs && guard < 10000) {
    slot += intervalMs;
    guard++;
  }
  return Math.round(slot);
}

/**
 * Projects `anchorMs`'s BD time-of-day onto the BD calendar day of `refMs`.
 */
export function slotOnSameBdDayMs(anchorMs: number, refMs: number): number {
  const slotOfDay = bdTimeOfDayMs(anchorMs);
  const dayStartUtc = Math.floor((refMs + BD_OFFSET_MS) / DAY_MS) * DAY_MS - BD_OFFSET_MS;
  return Math.round(dayStartUtc + slotOfDay);
}

export interface UnifiedSlotOrderCandidate {
  status?: string;
  daysClaimed: number;
  totalDays: number;
  anchorMs: number;
  firstEndsMs?: number;
  orderedAtMs?: number;
  createdTsMs?: number;
  latestClaimMs?: number;
  claimedToday?: boolean;
}

const TERMINAL_STATUSES = new Set(['completed', 'cancelled', 'refunded', 'missed_window']);

export function resolveMemberUnifiedSlotMs(opts: {
  savedMemberSlotMs?: unknown;
  orders: UnifiedSlotOrderCandidate[];
  nowMs: number;
  firstHours?: number;
}): number | null {
  if (isValidEpochSlotMs(opts.savedMemberSlotMs)) {
    return Math.round(Number(opts.savedMemberSlotMs));
  }
  const active = opts.orders.filter((o) => {
    if (TERMINAL_STATUSES.has(String(o.status || ''))) return false;
    if (o.daysClaimed >= Math.max(1, o.totalDays)) return false;
    return isValidEpochSlotMs(o.anchorMs);
  });
  if (active.length === 0) return null;
  return Math.round(active[0].anchorMs);
}

export function computeOrderUnifiedTargetMs(opts: {
  unifiedSlotMs: number | null;
  orderAnchorMs: number;
  storedFirstMs: number;
  orderedAtMs: number;
  createdTsMs: number;
  daysClaimed: number;
  latestClaimMs: number;
  claimedToday: boolean;
  nowMs: number;
  firstHours?: number;
}): number {
  const hrs = Math.max(1, Number(opts.firstHours || 24) || 24);
  const purchaseMs = resolveOrderPurchaseBaseMs({
    orderedAtMs: opts.orderedAtMs,
    createdTsMs: opts.createdTsMs,
    storedFirstMs: opts.storedFirstMs,
    fallbackAnchorMs: opts.orderAnchorMs,
    firstHours: hrs,
  });
  const evalRes = evaluateFixedCycleSchedule({
    purchaseMs,
    latestClaimMs: opts.latestClaimMs,
    nowMs: opts.nowMs,
    daysClaimed: opts.daysClaimed,
    totalDays: Math.max(opts.daysClaimed + 1, 1),
    firstHours: hrs,
  });
  return evalRes.canClaim ? Math.round(purchaseMs + (opts.daysClaimed + 1) * hrs * 3600 * 1000) : evalRes.nextUnlockMs;
}
