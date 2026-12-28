export interface WaitEstimateInput {
  /** Number of checked-in/waiting patients ahead of this patient in today's queue */
  patientsAhead: number;
  /** Up to the last 20 completed consultation durations (ordered newest first or chronologically) */
  recentConsultDurationsMin: number[];
  /** Doctor's configured baseline average consultation duration when history is empty */
  fallbackAvgMinutes: number;
  /** Elapsed minutes in the currently active consultation, or null if doctor is idle */
  currentConsultElapsedMin: number | null;
  /** Remaining minutes of an active queue pause / doctor delay */
  activePauseRemainingMin?: number;
  /** Enable Exponential Moving Average & empirical quantiles when sufficient history exists */
  useEmaAndQuantiles?: boolean;
}

export interface WaitEstimateRange {
  minMinutes: number;
  maxMinutes: number;
  avgConsultMinutes: number;
}

export interface WaitCalibrationSample {
  predictedMin: number;
  predictedMax: number;
  actualMinutes: number;
}

export interface WaitCalibrationReport {
  sampleCount: number;
  maeMinutes: number;
  intervalCoveragePercent: number;
}

/**
 * Exponential Moving Average (EMA) giving higher weight to most recent consultations.
 */
export function computeEmaDuration(durationsMin: readonly number[], alpha = 0.3): number | null {
  const clean = durationsMin
    .filter((d) => Number.isFinite(d) && d > 0)
    .map((d) => Math.min(90, Math.max(2, d)));
  if (clean.length === 0) return null;
  let ema = clean[0]!;
  for (let i = 1; i < clean.length; i += 1) {
    ema = alpha * clean[i]! + (1 - alpha) * ema;
  }
  return Math.round(ema * 10) / 10;
}

function quantile(sortedAsc: readonly number[], q: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = (sortedAsc.length - 1) * q;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo]!;
  return sortedAsc[lo]! + (sortedAsc[hi]! - sortedAsc[lo]!) * (idx - lo);
}

/**
 * Wait-time range estimator supporting:
 * - Bounded history (up to last 20 completed consultations)
 * - Active consultation elapsed offset (zero double-counting)
 * - Active queue pause / delay minutes
 * - Optional EMA + quantile range calibration
 * Always returns calm clinical bounds [minMinutes, maxMinutes].
 */
export function estimateWaitTime(input: WaitEstimateInput): WaitEstimateRange {
  const validDurations = input.recentConsultDurationsMin
    .slice(0, 20)
    .filter((d) => Number.isFinite(d) && d > 0)
    .map((d) => Math.min(90, Math.max(2, d)));

  const meanAvg =
    validDurations.length > 0
      ? Math.round((validDurations.reduce((sum, d) => sum + d, 0) / validDurations.length) * 10) /
        10
      : input.fallbackAvgMinutes;

  const avgConsultMinutes =
    input.useEmaAndQuantiles && validDurations.length >= 5
      ? (computeEmaDuration([...validDurations].reverse()) ?? meanAvg)
      : meanAvg;

  const remainingCurrent =
    input.currentConsultElapsedMin !== null
      ? Math.max(2, avgConsultMinutes - Math.max(0, input.currentConsultElapsedMin))
      : 0;

  const pauseDelay = Math.max(0, input.activePauseRemainingMin ?? 0);
  const ahead = Math.max(0, input.patientsAhead);
  const pointMinutes = ahead * avgConsultMinutes + remainingCurrent + pauseDelay;

  if (pointMinutes <= 0) {
    return { minMinutes: 0, maxMinutes: 0, avgConsultMinutes };
  }

  let rawMin: number;
  let rawMax: number;
  if (input.useEmaAndQuantiles && validDurations.length >= 5) {
    const sorted = [...validDurations].sort((a, b) => a - b);
    const q25 = quantile(sorted, 0.25);
    const q80 = quantile(sorted, 0.8);
    rawMin = Math.max(
      2,
      Math.min(pointMinutes * 0.8, ahead * q25 + remainingCurrent * 0.7 + pauseDelay),
    );
    rawMax = Math.max(pointMinutes * 1.15, ahead * q80 + remainingCurrent * 1.2 + pauseDelay);
  } else {
    const halfSpread = Math.max(3, pointMinutes * 0.2);
    rawMin = Math.max(2, pointMinutes - halfSpread);
    rawMax = pointMinutes + halfSpread;
  }

  // Snap to clean 5-minute clinical bounds so UI displays calm ranges (e.g. "15 to 25 min")
  const minMinutes = Math.max(2, Math.floor(rawMin / 5) * 5 || 2);
  const maxMinutes = Math.max(minMinutes + 5, Math.ceil(rawMax / 5) * 5);

  return {
    minMinutes,
    maxMinutes,
    avgConsultMinutes,
  };
}

/**
 * Computes empirical Mean Absolute Error (MAE) against the predicted range midpoint
 * and Prediction Interval Coverage % (% of visits where actualWait fell in [min, max]).
 */
export function computeWaitCalibrationMetrics(
  samples: readonly WaitCalibrationSample[],
): WaitCalibrationReport {
  if (samples.length === 0) {
    return { sampleCount: 0, maeMinutes: 0, intervalCoveragePercent: 0 };
  }

  let totalAbsErr = 0;
  let coveredCount = 0;
  for (const s of samples) {
    const midpoint = (s.predictedMin + s.predictedMax) / 2;
    totalAbsErr += Math.abs(s.actualMinutes - midpoint);
    if (s.actualMinutes >= s.predictedMin && s.actualMinutes <= s.predictedMax) {
      coveredCount += 1;
    }
  }

  return {
    sampleCount: samples.length,
    maeMinutes: Math.round((totalAbsErr / samples.length) * 10) / 10,
    intervalCoveragePercent: Math.round((coveredCount / samples.length) * 1000) / 10,
  };
}
