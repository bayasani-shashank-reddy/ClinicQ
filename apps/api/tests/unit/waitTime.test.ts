import { describe, expect, it } from 'vitest';
import { estimateWaitTime } from '../../src/utils/waitTime.js';

describe('estimateWaitTime pure formula (V1)', () => {
  it('returns 0-0 when nobody is ahead and doctor is idle', () => {
    const res = estimateWaitTime({
      patientsAhead: 0,
      recentConsultDurationsMin: [10, 12, 14],
      fallbackAvgMinutes: 10,
      currentConsultElapsedMin: null,
    });
    expect(res).toEqual({ minMinutes: 0, maxMinutes: 0, avgConsultMinutes: 12 });
  });

  it('uses fallbackAvgMinutes when doctor has no completed consultation history', () => {
    const res = estimateWaitTime({
      patientsAhead: 2,
      recentConsultDurationsMin: [],
      fallbackAvgMinutes: 15,
      currentConsultElapsedMin: null,
    });
    // point = 30, spread = 6 -> 24..36 -> 20..40
    expect(res.avgConsultMinutes).toBe(15);
    expect(res.minMinutes).toBeLessThan(30);
    expect(res.maxMinutes).toBeGreaterThanOrEqual(30);
    expect(res.maxMinutes).toBeGreaterThan(res.minMinutes);
  });

  it('includes remaining time in current consultation and caps at last 20 durations', () => {
    const twentyTwelves = Array.from({ length: 20 }, () => 12);
    const ignoredOutliers = [60, 60, 60];
    const res = estimateWaitTime({
      patientsAhead: 3,
      recentConsultDurationsMin: [...twentyTwelves, ...ignoredOutliers],
      fallbackAvgMinutes: 10,
      currentConsultElapsedMin: 4,
    });
    // avg = 12, remainingCurrent = 8, point = 3*12 + 8 = 44
    expect(res.avgConsultMinutes).toBe(12);
    expect(res.minMinutes).toBe(35);
    expect(res.maxMinutes).toBe(55);
  });

  it('keeps at least 2 minutes remaining if current consultation exceeded average', () => {
    const res = estimateWaitTime({
      patientsAhead: 0,
      recentConsultDurationsMin: [10],
      fallbackAvgMinutes: 10,
      currentConsultElapsedMin: 18,
    });
    expect(res.minMinutes).toBeGreaterThanOrEqual(2);
    expect(res.maxMinutes).toBeGreaterThan(res.minMinutes);
  });
});
