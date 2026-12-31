/**
 * Shared pure scheduling helpers for FRUVELLA's unified per-member daily claim time.
 *
 * Rules:
 * 1. Each member has ONE permanent unified daily claim time-of-day (Bangladesh UTC+6),
 *    stored on `/members/{uid}` as `daily_claim_slot_ms` (epoch ms within valid range).
 * 2. When unifying an existing member who does not yet have `daily_claim_slot_ms`:
 *    - Prefer established active orders (`days_claimed >= 1` or first 24h elapsed);
 *      if none exist, fall back to all active orders.
 *    - If ANY active candidate order is currently overdue & unclaimed today,
 *      pick the overdue slot closest to `nowMs` so NO overdue order gets pushed back.
 *    - Otherwise, pick the candidate whose NEXT upcoming occurrence from `nowMs`
 *      comes SOONEST (e.g. at 18:00 BD, 23:00 BD comes in 5h vs 01:00 BD in 7h => 23:00 BD).
 * 3. Newly purchased orders (`days_claimed === 0`) MUST wait full `firstHours` (24h)
 *    after purchase for their first claim; from Day 2 onward (`days_claimed >= 1`),
 *    they snap onto the member's unified daily claim time-of-day.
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

/**
 * Returns the soonest occurrence of `anchorMs`'s Bangladesh time-of-day at or after `refNowMs`.
 * Example: at 18:00 BD, 23:00 BD -> today 23:00 BD (+5h); 01:00 BD -> tomorrow 01:00 BD (+7h).
 */
export function nextOccurrenceAtOrAfterMs(anchorMs: number, refNowMs: number): number {
  const slotOfDay = bdTimeOfDayMs(anchorMs);
  const todayStartUtc = Math.floor((refNowMs + BD_OFFSET_MS) / DAY_MS) * DAY_MS - BD_OFFSET_MS;
  const candidateToday = todayStartUtc + slotOfDay;
  return candidateToday >= refNowMs ? candidateToday : candidateToday + DAY_MS;
}

/**
 * Given a unified time-of-day anchor and a reference timestamp (`afterMs`),
 * returns the next fixed-slot timestamp strictly after `afterMs` AND strictly on
 * a subsequent Bangladesh (`UTC+6`) calendar day (prevents 2 claims on 1 BD day).
 */
export function computeNextUnifiedSlotAfterClaimMs(
  anchorMs: number,
  afterMs: number,
  firstHours = 24
): number {
  const hrs = Math.max(1, Number(firstHours) || 24);
  const intervalMs = hrs * 3600 * 1000;
  if (!Number.isFinite(anchorMs) || !Number.isFinite(afterMs)) {
    return (Number.isFinite(afterMs) ? afterMs : Date.now()) + intervalMs;
  }
  if (hrs !== 24) {
    let slot = anchorMs;
    if (slot <= afterMs) {
      slot += Math.floor((afterMs - slot) / intervalMs) * intervalMs;
    }
    const baseDay = bdDayIndex(afterMs);
    let guard = 0;
    while ((slot <= afterMs || bdDayIndex(slot) <= baseDay) && guard < 10000) {
      slot += intervalMs;
      guard++;
    }
    return Math.round(slot);
  }
  const slotOfDay = bdTimeOfDayMs(anchorMs);
  const afterDay = bdDayIndex(afterMs);
  const nextDayStartUtc = (afterDay + 1) * DAY_MS - BD_OFFSET_MS;
  let candidate = nextDayStartUtc + slotOfDay;
  let guard = 0;
  while ((candidate <= afterMs || bdDayIndex(candidate) <= afterDay) && guard < 100) {
    candidate += DAY_MS;
    guard++;
  }
  return Math.round(candidate);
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

/**
 * Resolves a single member's unified daily claim anchor ms.
 * - If `savedMemberSlotMs` is already stored and valid, ALWAYS returns it verbatim.
 * - Otherwise picks from active orders using the "soonest upcoming occurrence" rule
 *   (with overdue protection so no already-claimable order gets delayed).
 */
export function resolveMemberUnifiedSlotMs(opts: {
  savedMemberSlotMs?: unknown;
  orders: UnifiedSlotOrderCandidate[];
  nowMs: number;
  firstHours?: number;
}): number | null {
  if (isValidEpochSlotMs(opts.savedMemberSlotMs)) {
    return Math.round(Number(opts.savedMemberSlotMs));
  }
  const hrs = Math.max(1, Number(opts.firstHours || 24) || 24);
  const intervalMs = hrs * 3600 * 1000;
  const nowMs = opts.nowMs;
  const todayBd = bdDateKey(nowMs);

  const active = opts.orders.filter((o) => {
    if (TERMINAL_STATUSES.has(String(o.status || ''))) return false;
    if (o.daysClaimed >= Math.max(1, o.totalDays)) return false;
    return isValidEpochSlotMs(o.anchorMs);
  });
  if (active.length === 0) return null;

  // Prefer established orders (already claimed at least once, or first 24h has passed)
  const established = active.filter((o) => {
    if (o.daysClaimed >= 1) return true;
    const baseMs = Number.isFinite(o.orderedAtMs) && (o.orderedAtMs as number) > 0
      ? (o.orderedAtMs as number)
      : Number.isFinite(o.createdTsMs) && (o.createdTsMs as number) > 0
        ? (o.createdTsMs as number)
        : NaN;
    if (Number.isFinite(baseMs)) {
      return nowMs >= baseMs + intervalMs;
    }
    return true;
  });
  const pool = established.length > 0 ? established : active;

  // Detect any unclaimed candidate that is already due/overdue right now
  const overdueCandidates: Array<{ slotMs: number; anchorMs: number }> = [];
  for (const o of pool) {
    const claimedToday =
      Boolean(o.claimedToday) ||
      (o.daysClaimed >= 1 &&
        Number.isFinite(o.latestClaimMs) &&
        (o.latestClaimMs as number) > 0 &&
        bdDateKey(o.latestClaimMs as number) === todayBd);
    if (claimedToday) continue;

    let dueMs: number;
    if (Number.isFinite(o.firstEndsMs) && (o.firstEndsMs as number) > 0) {
      dueMs = o.firstEndsMs as number;
    } else if (o.daysClaimed >= 1 && Number.isFinite(o.latestClaimMs) && (o.latestClaimMs as number) > 0) {
      dueMs = computeNextUnifiedSlotAfterClaimMs(o.anchorMs, o.latestClaimMs as number, hrs);
    } else {
      dueMs = o.anchorMs;
    }
    if (dueMs <= nowMs) {
      overdueCandidates.push({ slotMs: dueMs, anchorMs: o.anchorMs });
    }
  }

  if (overdueCandidates.length > 0) {
    // Keep overdue orders immediately claimable; pick the overdue slot closest to nowMs
    // (largest dueMs <= nowMs) so the unified time doesn't jump unnecessarily far back.
    overdueCandidates.sort((a, b) => b.slotMs - a.slotMs);
    return Math.round(overdueCandidates[0].slotMs);
  }

  // No order is overdue: pick the candidate whose NEXT upcoming occurrence from nowMs comes SOONEST!
  // Example at 18:00 BD: 23:00 BD -> today 23:00 (+5h) beats 01:00 BD -> tomorrow 01:00 (+7h).
  let bestSlotMs = Infinity;
  for (const o of pool) {
    const candidateMs = nextOccurrenceAtOrAfterMs(o.anchorMs, nowMs);
    if (candidateMs < bestSlotMs) {
      bestSlotMs = candidateMs;
    }
  }
  return Number.isFinite(bestSlotMs) ? Math.round(bestSlotMs) : null;
}

/**
 * Computes the effective due/next timestamp (`canonicalFirstMs`) for a single order
 * given the member's unified daily claim slot (`unifiedSlotMs`).
 */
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
  const intervalMs = hrs * 3600 * 1000;
  const anchorMs = isValidEpochSlotMs(opts.unifiedSlotMs) ? opts.unifiedSlotMs : opts.orderAnchorMs;

  const hasFreshPurchaseCreatedAt =
    Number.isFinite(opts.createdTsMs) &&
    Number.isFinite(opts.orderedAtMs) &&
    Math.abs(opts.createdTsMs - opts.orderedAtMs) <= 300_000;

  if (opts.claimedToday) {
    const refAfter = Math.max(
      Number.isFinite(opts.latestClaimMs) ? opts.latestClaimMs : opts.nowMs,
      opts.nowMs
    );
    return computeNextUnifiedSlotAfterClaimMs(anchorMs, refAfter, hrs);
  }

  // Requirement #3: A brand-new order (daysClaimed === 0) MUST wait full 24h after purchase
  // for its very first claim, even if the member's unified time is earlier.
  if (opts.daysClaimed <= 0) {
    const purchaseBaseMs = hasFreshPurchaseCreatedAt
      ? Math.max(opts.orderedAtMs, opts.createdTsMs)
      : Number.isFinite(opts.orderedAtMs) && opts.orderedAtMs > 0
        ? opts.orderedAtMs
        : Number.isFinite(opts.createdTsMs) && opts.createdTsMs > 0
          ? opts.createdTsMs
          : NaN;
    const mandatoryFirst24hMs = Number.isFinite(purchaseBaseMs) ? purchaseBaseMs + intervalMs : opts.orderAnchorMs;
    if (Number.isFinite(mandatoryFirst24hMs) && opts.nowMs < mandatoryFirst24hMs) {
      return Math.round(mandatoryFirst24hMs);
    }
    // First 24h already elapsed and never claimed yet:
    // keep it claimable at mandatoryFirst24hMs (never push it back).
    if (Number.isFinite(mandatoryFirst24hMs)) {
      return Math.round(mandatoryFirst24hMs);
    }
    return Number.isFinite(opts.storedFirstMs) ? Math.round(opts.storedFirstMs) : Math.round(anchorMs);
  }

  // Day 2+ (daysClaimed >= 1) and NOT claimed today: strictly follow the member's unified slot!
  if (hrs !== 24) {
    if (Number.isFinite(opts.latestClaimMs) && opts.latestClaimMs > 0) {
      const nextAfterPrev = computeNextUnifiedSlotAfterClaimMs(anchorMs, opts.latestClaimMs, hrs);
      return hasFreshPurchaseCreatedAt
        ? Math.max(nextAfterPrev, opts.createdTsMs + (opts.daysClaimed + 1) * intervalMs)
        : nextAfterPrev;
    }
    return Number.isFinite(opts.storedFirstMs) ? Math.round(opts.storedFirstMs) : Math.round(anchorMs);
  }

  if (Number.isFinite(opts.latestClaimMs) && opts.latestClaimMs > 0) {
    return computeNextUnifiedSlotAfterClaimMs(anchorMs, opts.latestClaimMs, hrs);
  }

  // Fallback if latestClaimMs is unavailable (rare legacy doc): project unified slot onto today
  return slotOnSameBdDayMs(anchorMs, opts.nowMs);
}
