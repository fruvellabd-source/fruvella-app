export interface LoginTimingStep {
  step: string;
  labelBn: string;
  ms: number;
  skipped?: boolean;
  detail?: string;
}

export interface LoginTimingReport {
  sessionId: number;
  startedAtIso: string;
  mode?: 'fast_firestore' | 'server_fallback';
  steps: LoginTimingStep[];
  authScreenTotalMs?: number;
  meHydrationMs?: number;
  meSubqueries?: Record<string, number>;
  endToEndTotalMs?: number;
}

let _seq = 0;
let _activeStartedPerf: number | null = null;
let _activeReport: LoginTimingReport | null = null;

export function nowPerfMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function roundMs(ms: number): number {
  return Math.max(0, Math.round(ms * 100) / 100);
}

function publishTimings(report: LoginTimingReport): void {
  try {
    if (typeof window !== 'undefined') {
      (window as any).__FRUVELLA_LOGIN_TIMINGS__ = report;
    }
  } catch {
    // ignore global publish failure
  }
}

export function startLoginTimingSession(): number {
  _seq += 1;
  _activeStartedPerf = nowPerfMs();
  _activeReport = {
    sessionId: _seq,
    startedAtIso: new Date().toISOString(),
    steps: [],
  };
  publishTimings(_activeReport);
  return _seq;
}

export function recordLoginTimingStep(
  sessionId: number,
  step: string,
  labelBn: string,
  ms: number,
  opts?: { skipped?: boolean; detail?: string }
): void {
  if (!_activeReport || _activeReport.sessionId !== sessionId) return;
  _activeReport.steps.push({
    step,
    labelBn,
    ms: roundMs(ms),
    ...(opts?.skipped ? { skipped: true } : {}),
    ...(opts?.detail ? { detail: opts.detail } : {}),
  });
  publishTimings(_activeReport);
}

export function finishLoginAuthScreenTiming(
  sessionId: number,
  mode: 'fast_firestore' | 'server_fallback'
): void {
  if (!_activeReport || _activeReport.sessionId !== sessionId || _activeStartedPerf === null) return;
  _activeReport.mode = mode;
  _activeReport.authScreenTotalMs = roundMs(nowPerfMs() - _activeStartedPerf);
  publishTimings(_activeReport);
}

export function recordMeHydrationTiming(
  meTotalMs: number,
  subqueries: Record<string, number>
): void {
  const roundedSub: Record<string, number> = {};
  for (const [k, v] of Object.entries(subqueries)) {
    roundedSub[k] = roundMs(v);
  }
  try {
    if (typeof window !== 'undefined') {
      (window as any).__FRUVELLA_ME_TIMINGS__ = {
        atIso: new Date().toISOString(),
        meTotalMs: roundMs(meTotalMs),
        subqueries: roundedSub,
      };
    }
  } catch {
    // ignore
  }

  if (_activeReport && _activeStartedPerf !== null && _activeReport.endToEndTotalMs === undefined) {
    _activeReport.meHydrationMs = roundMs(meTotalMs);
    _activeReport.meSubqueries = roundedSub;
    _activeReport.endToEndTotalMs = roundMs(nowPerfMs() - _activeStartedPerf);
    _activeReport.steps.push({
      step: 'me_hydration_parallel',
      labelBn: 'ড্যাশবোর্ড ডেটা (/api/me প্যারালাল লোড)',
      ms: roundMs(meTotalMs),
    });
    publishTimings(_activeReport);
    try {
      console.info('[FRUVELLA Login Timings]', {
        mode: _activeReport.mode,
        authScreenTotalMs: _activeReport.authScreenTotalMs,
        meHydrationMs: _activeReport.meHydrationMs,
        endToEndTotalMs: _activeReport.endToEndTotalMs,
        steps: _activeReport.steps,
        meSubqueries: _activeReport.meSubqueries,
      });
    } catch {
      // ignore console errors
    }
  }
}

export function abortLoginTimingSession(sessionId: number): void {
  if (_activeReport && _activeReport.sessionId === sessionId) {
    _activeReport = null;
    _activeStartedPerf = null;
  }
}
