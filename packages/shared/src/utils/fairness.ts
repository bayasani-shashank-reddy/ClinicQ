import type { AppointmentSource, FairnessPolicy } from '../constants.js';

export interface FairnessCandidate {
  id: string;
  tokenNo: number;
  slotStart: Date;
  checkedInAt: Date | null;
  source: AppointmentSource;
  queuePriority: number;
  isLateArrival: boolean;
}

/**
 * Evaluates whether a patient arrived after the configured clinic grace period.
 * Non-clinical scheduling check only — never performs medical triage.
 */
export function isArrivalPastGracePeriod(
  slotStart: Date,
  arrivedAt: Date,
  gracePeriodMinutes: number,
): boolean {
  const graceMs = Math.max(0, gracePeriodMinutes) * 60_000;
  return arrivedAt.getTime() > slotStart.getTime() + graceMs;
}

/**
 * Deterministic queue fairness comparator & next-patient selector:
 * 1. Explicit authorized staff overrides (`queuePriority > 0`) take precedence in priority order.
 * 2. Under `scheduled_first` (default): on-time appointments precede late arrivals, ordered by `tokenNo`.
 * 3. Under `arrival_order`: checked-in patients ordered strictly by `checkedInAt`, then `tokenNo`.
 * 4. Under `interleave_walkins`: on-time appointments precede late arrivals while walk-ins stay interleaved by `tokenNo`.
 */
export function sortCheckedInForFairness<T extends FairnessCandidate>(
  candidates: readonly T[],
  policy: FairnessPolicy = 'scheduled_first',
): T[] {
  return [...candidates].sort((a, b) => {
    if (a.queuePriority !== b.queuePriority) {
      return b.queuePriority - a.queuePriority;
    }

    if (policy === 'arrival_order') {
      const aTime = a.checkedInAt?.getTime() ?? a.slotStart.getTime();
      const bTime = b.checkedInAt?.getTime() ?? b.slotStart.getTime();
      if (aTime !== bTime) return aTime - bTime;
      return a.tokenNo - b.tokenNo;
    }

    if (a.isLateArrival !== b.isLateArrival) {
      return a.isLateArrival ? 1 : -1;
    }

    if (policy === 'interleave_walkins' && a.source !== b.source) {
      return a.slotStart.getTime() - b.slotStart.getTime() || a.tokenNo - b.tokenNo;
    }

    return a.tokenNo - b.tokenNo || a.slotStart.getTime() - b.slotStart.getTime();
  });
}

export function selectNextPatient<T extends FairnessCandidate>(
  candidates: readonly T[],
  policy: FairnessPolicy = 'scheduled_first',
): T | null {
  return sortCheckedInForFairness(candidates, policy)[0] ?? null;
}
