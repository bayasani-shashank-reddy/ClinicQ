/**
 * Timezone helpers for ClinicQ.
 * All DB timestamps are stored as UTC timestamptz; clinic wall-clock dates and
 * schedules are evaluated strictly in the clinic's IANA timezone (e.g. Asia/Kolkata),
 * never relying on the host server's local timezone.
 */

interface DateParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

const wallFormatterCache = new Map<string, Intl.DateTimeFormat>();
const fixedDayOffsetCache = new Map<string, number>();

function computeExactOffsetMs(utcGuessMs: number, timeZone: string): number {
  const p = getWallParts(new Date(utcGuessMs), timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
  return asUtc - utcGuessMs;
}

function getWallFormatter(timeZone: string): Intl.DateTimeFormat {
  let cached = wallFormatterCache.get(timeZone);
  if (!cached) {
    cached = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    wallFormatterCache.set(timeZone, cached);
  }
  return cached;
}

function getWallParts(date: Date, timeZone: string): DateParts {
  const parts = getWallFormatter(timeZone).formatToParts(date);
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== 'literal') {
      map[p.type] = Number(p.value);
    }
  }
  return {
    year: map.year ?? 0,
    month: map.month ?? 1,
    day: map.day ?? 1,
    hour: (map.hour ?? 0) % 24,
    minute: map.minute ?? 0,
    second: map.second ?? 0,
  };
}

/**
 * Converts a clinic wall-clock date ("YYYY-MM-DD") and time ("HH:mm") in `timeZone`
 * into an exact UTC Date instance.
 */
export function zonedWallTimeToUtc(dateStr: string, hhmm: string, timeZone: string): Date {
  const [y = 1970, m = 1, d = 1] = dateStr.split('-').map(Number);
  const [hh = 0, mm = 0] = hhmm.split(':').map(Number);
  const guessMs = Date.UTC(y, m - 1, d, hh, mm, 0, 0);

  const cacheKey = `${timeZone}:${dateStr}`;
  const cachedOffset = fixedDayOffsetCache.get(cacheKey);
  if (cachedOffset !== undefined) {
    return new Date(guessMs - cachedOffset);
  }

  // Check whether day start and end share a constant UTC offset (true on all non-DST days / Asia/Kolkata)
  const dayStartGuess = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
  const dayEndGuess = Date.UTC(y, m - 1, d, 23, 59, 0, 0);
  const offStart = computeExactOffsetMs(
    dayStartGuess - computeExactOffsetMs(dayStartGuess, timeZone),
    timeZone,
  );
  const offEnd = computeExactOffsetMs(
    dayEndGuess - computeExactOffsetMs(dayEndGuess, timeZone),
    timeZone,
  );
  if (offStart === offEnd) {
    if (fixedDayOffsetCache.size > 512) {
      fixedDayOffsetCache.clear();
    }
    fixedDayOffsetCache.set(cacheKey, offStart);
    return new Date(guessMs - offStart);
  }

  // Two-pass offset refinement handles any IANA offset & DST transition boundary cleanly.
  const offset1 = computeExactOffsetMs(guessMs, timeZone);
  const candidate = guessMs - offset1;
  const offset2 = computeExactOffsetMs(candidate, timeZone);

  return new Date(guessMs - offset2);
}

/**
 * Formats a UTC Date into "YYYY-MM-DD" in the given clinic timezone.
 */
export function formatVisitDateInTimezone(date: Date, timeZone: string): string {
  const p = getWallParts(date, timeZone);
  const mm = String(p.month).padStart(2, '0');
  const dd = String(p.day).padStart(2, '0');
  return `${p.year}-${mm}-${dd}`;
}

/**
 * Returns a Date representing midnight UTC for a "YYYY-MM-DD" calendar date,
 * suitable for Prisma `@db.Date` columns.
 */
export function toDbDate(visitDateStr: string): Date {
  return new Date(`${visitDateStr}T00:00:00.000Z`);
}

/**
 * Formats a Prisma `@db.Date` back to "YYYY-MM-DD".
 */
export function fromDbDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Returns 0 (Sunday) .. 6 (Saturday) for a "YYYY-MM-DD" calendar date.
 */
export function getWeekdayForDateStr(visitDateStr: string): number {
  return toDbDate(visitDateStr).getUTCDay();
}
