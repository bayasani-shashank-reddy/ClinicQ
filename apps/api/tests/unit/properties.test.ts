import { describe, expect, it } from 'vitest';
import {
  APPOINTMENT_STATUSES,
  canTransition,
  selectNextPatient,
  sortCheckedInForFairness,
  type FairnessCandidate,
} from '@clinicq/shared';
import { sliceRangesIntoSlots } from '../../src/modules/slots/service.js';
import { estimateWaitTime } from '../../src/utils/waitTime.js';

function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('Property-based invariants across WaitTime, Fairness, Slots & State Machine', () => {
  it('waitTime range invariants hold across 200 randomized clinical inputs', () => {
    const rng = mulberry32(42);
    for (let i = 0; i < 200; i += 1) {
      const patientsAhead = Math.floor(rng() * 25);
      const fallbackAvgMinutes = 5 + Math.floor(rng() * 25);
      const historyCount = Math.floor(rng() * 25);
      const history = Array.from({ length: historyCount }, () => 3 + rng() * 35);
      const elapsed = rng() > 0.4 ? Math.floor(rng() * 30) : null;
      const pause = rng() > 0.7 ? Math.floor(rng() * 25) : 0;

      const cur = estimateWaitTime({
        patientsAhead,
        recentConsultDurationsMin: history,
        fallbackAvgMinutes,
        currentConsultElapsedMin: elapsed,
        activePauseRemainingMin: pause,
        useEmaAndQuantiles: rng() > 0.5,
      });

      const moreAhead = estimateWaitTime({
        patientsAhead: patientsAhead + 1,
        recentConsultDurationsMin: history,
        fallbackAvgMinutes,
        currentConsultElapsedMin: elapsed,
        activePauseRemainingMin: pause,
        useEmaAndQuantiles: false,
      });

      expect(cur.minMinutes).toBeGreaterThanOrEqual(0);
      expect(cur.maxMinutes).toBeGreaterThanOrEqual(cur.minMinutes);
      expect(moreAhead.minMinutes + moreAhead.maxMinutes).toBeGreaterThanOrEqual(
        estimateWaitTime({
          patientsAhead,
          recentConsultDurationsMin: history,
          fallbackAvgMinutes,
          currentConsultElapsedMin: elapsed,
          activePauseRemainingMin: pause,
          useEmaAndQuantiles: false,
        }).minMinutes +
          estimateWaitTime({
            patientsAhead,
            recentConsultDurationsMin: history,
            fallbackAvgMinutes,
            currentConsultElapsedMin: elapsed,
            activePauseRemainingMin: pause,
            useEmaAndQuantiles: false,
          }).maxMinutes,
      );
    }
  });

  it('fairness sorting is permutation invariant and respects strict priority overrides', () => {
    const rng = mulberry32(99);
    const baseTime = Date.UTC(2026, 10, 26, 4, 0, 0);
    const baseCandidates: FairnessCandidate[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `c-${idx}`,
      tokenNo: idx + 1,
      slotStart: new Date(baseTime + idx * 15 * 60_000),
      checkedInAt: new Date(baseTime + Math.floor(rng() * 60) * 60_000),
      source: idx % 3 === 0 ? 'walk_in' : 'online',
      queuePriority: idx === 7 ? 10 : 0,
      isLateArrival: idx === 1 || idx === 4,
    }));

    const expectedOrder = sortCheckedInForFairness(baseCandidates, 'scheduled_first').map(
      (c) => c.id,
    );
    expect(expectedOrder[0]).toBe('c-7'); // highest priority wins first

    for (let trial = 0; trial < 50; trial += 1) {
      const shuffled = [...baseCandidates].sort(() => rng() - 0.5);
      const actualOrder = sortCheckedInForFairness(shuffled, 'scheduled_first').map((c) => c.id);
      expect(actualOrder).toEqual(expectedOrder);
      expect(selectNextPatient(shuffled, 'scheduled_first')?.id).toBe('c-7');
    }
  });

  it('sliceRangesIntoSlots produces strictly sorted non-overlapping slots and FSM terminal states have zero exits', () => {
    const slots = sliceRangesIntoSlots('2026-12-01', 'Asia/Kolkata', 15, [
      { startTime: '09:00', endTime: '13:00' },
      { startTime: '14:30', endTime: '18:00' },
    ]);
    for (let i = 1; i < slots.length; i += 1) {
      expect(slots[i]!.slotStart.getTime()).toBeGreaterThanOrEqual(slots[i - 1]!.slotEnd.getTime());
      expect(slots[i]!.tokenNo).toBe(slots[i - 1]!.tokenNo + 1);
    }

    for (const terminal of ['completed', 'cancelled', 'no_show'] as const) {
      for (const target of APPOINTMENT_STATUSES) {
        expect(canTransition(terminal, target)).toBe(false);
      }
    }
  });
});
