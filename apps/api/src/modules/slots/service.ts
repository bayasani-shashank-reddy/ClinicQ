import type { Prisma, PrismaClient } from '@prisma/client';
import { timeToMinutes } from '@clinicq/shared';
import { isRedisAvailable, redis } from '../../config/redis.js';
import { prisma } from '../../config/db.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { getWeekdayForDateStr, toDbDate, zonedWallTimeToUtc } from '../../utils/timezone.js';

type DbClient = PrismaClient | Prisma.TransactionClient;

export interface ScheduleSlot {
  slotStart: Date;
  slotEnd: Date;
  tokenNo: number;
  visitDateStr: string;
}

export interface DoctorScheduleContext {
  doctorId: string;
  clinicId: string;
  clinicTimezone: string;
  slotMinutes: number;
  slots: ScheduleSlot[];
}

const SCHEDULE_CACHE_TTL_MS = env.NODE_ENV === 'test' ? 0 : 5000;
const scheduleContextCache = new Map<string, { expiresAtMs: number; ctx: DoctorScheduleContext }>();

export function invalidateDoctorScheduleCache(doctorId?: string): void {
  if (!doctorId) {
    scheduleContextCache.clear();
    return;
  }
  const prefix = `${doctorId}:`;
  for (const key of scheduleContextCache.keys()) {
    if (key.startsWith(prefix)) {
      scheduleContextCache.delete(key);
    }
  }
}

function minutesToHhmm(totalMinutes: number): string {
  const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mm = String(totalMinutes % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Pure helper that slices a day's working ranges into sequential slots with 1-based token numbers.
 * Evaluating slots in the clinic's timezone before converting to UTC guarantees lunch breaks,
 * DST/timezone boundaries, and token positions match local clinic hours.
 */
export function sliceRangesIntoSlots(
  visitDateStr: string,
  clinicTimezone: string,
  slotMinutes: number,
  ranges: Array<{ startTime: string; endTime: string }>,
): ScheduleSlot[] {
  const sorted = [...ranges].sort(
    (a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime),
  );

  const slots: ScheduleSlot[] = [];
  let tokenCounter = 0;

  for (const range of sorted) {
    const startMin = timeToMinutes(range.startTime);
    const endMin = timeToMinutes(range.endTime);

    for (let cursor = startMin; cursor + slotMinutes <= endMin; cursor += slotMinutes) {
      const startHhmm = minutesToHhmm(cursor);
      const slotStart = zonedWallTimeToUtc(visitDateStr, startHhmm, clinicTimezone);
      const slotEnd = new Date(slotStart.getTime() + slotMinutes * 60_000);
      tokenCounter += 1;
      slots.push({
        slotStart,
        slotEnd,
        tokenNo: tokenCounter,
        visitDateStr,
      });
    }
  }

  return slots;
}

/**
 * Loads a doctor's active schedule for `visitDateStr` (including leave & custom_hours overrides)
 * and builds the full ordered list of scheduled slots for that clinic date.
 */
export async function buildDoctorDaySchedule(
  db: DbClient,
  doctorId: string,
  visitDateStr: string,
): Promise<DoctorScheduleContext> {
  const doctor = await db.doctor.findUnique({
    where: { id: doctorId },
    include: {
      clinic: { select: { id: true, timezone: true } },
    },
  });

  if (!doctor || !doctor.isActive) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found or inactive');
  }

  const dbDate = toDbDate(visitDateStr);
  const exception = await db.scheduleException.findUnique({
    where: { doctorId_date: { doctorId, date: dbDate } },
  });

  let ranges: Array<{ startTime: string; endTime: string }> = [];
  if (exception && exception.approvalStatus === 'approved') {
    if (exception.kind === 'off') {
      ranges = [];
    } else if (exception.kind === 'custom_hours' && exception.startTime && exception.endTime) {
      ranges = [{ startTime: exception.startTime, endTime: exception.endTime }];
    }
  } else {
    const weekday = getWeekdayForDateStr(visitDateStr);
    const weekly = await db.doctorSchedule.findMany({
      where: { doctorId, weekday },
      orderBy: { startTime: 'asc' },
      select: { startTime: true, endTime: true },
    });
    ranges = weekly;
  }

  const slots = sliceRangesIntoSlots(
    visitDateStr,
    doctor.clinic.timezone,
    doctor.slotMinutes,
    ranges,
  );

  return {
    doctorId: doctor.id,
    clinicId: doctor.clinic.id,
    clinicTimezone: doctor.clinic.timezone,
    slotMinutes: doctor.slotMinutes,
    slots,
  };
}

async function getCachedDoctorDaySchedule(
  doctorId: string,
  visitDateStr: string,
): Promise<DoctorScheduleContext> {
  const key = `${doctorId}:${visitDateStr}`;
  const cached = SCHEDULE_CACHE_TTL_MS > 0 ? scheduleContextCache.get(key) : undefined;
  if (cached && cached.expiresAtMs > Date.now()) {
    return cached.ctx;
  }

  const dbDate = toDbDate(visitDateStr);
  const weekday = getWeekdayForDateStr(visitDateStr);

  const [doctor, exception, weekly] = await Promise.all([
    prisma.doctor.findUnique({
      where: { id: doctorId },
      include: { clinic: { select: { id: true, timezone: true } } },
    }),
    prisma.scheduleException.findUnique({
      where: { doctorId_date: { doctorId, date: dbDate } },
    }),
    prisma.doctorSchedule.findMany({
      where: { doctorId, weekday },
      orderBy: { startTime: 'asc' },
      select: { startTime: true, endTime: true },
    }),
  ]);

  if (!doctor || !doctor.isActive) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found or inactive');
  }

  let ranges: Array<{ startTime: string; endTime: string }> = [];
  if (exception && exception.approvalStatus === 'approved') {
    if (exception.kind === 'custom_hours' && exception.startTime && exception.endTime) {
      ranges = [{ startTime: exception.startTime, endTime: exception.endTime }];
    }
  } else {
    ranges = weekly;
  }

  const slots = sliceRangesIntoSlots(
    visitDateStr,
    doctor.clinic.timezone,
    doctor.slotMinutes,
    ranges,
  );

  const ctx: DoctorScheduleContext = {
    doctorId: doctor.id,
    clinicId: doctor.clinic.id,
    clinicTimezone: doctor.clinic.timezone,
    slotMinutes: doctor.slotMinutes,
    slots,
  };

  if (SCHEDULE_CACHE_TTL_MS > 0) {
    if (scheduleContextCache.size > 500) {
      scheduleContextCache.clear();
    }
    scheduleContextCache.set(key, {
      expiresAtMs: Date.now() + SCHEDULE_CACHE_TTL_MS,
      ctx,
    });
  }

  return ctx;
}

/**
 * Generates currently bookable (future + unbooked) slots for a doctor on `visitDateStr`.
 * Used inside transactions and unit tests.
 */
export async function generateSlots(
  db: DbClient,
  doctorId: string,
  visitDateStr: string,
  now: Date = new Date(),
): Promise<ScheduleSlot[]> {
  const ctx = await buildDoctorDaySchedule(db, doctorId, visitDateStr);
  if (ctx.slots.length === 0) return [];

  const dbDate = toDbDate(visitDateStr);
  const [booked, activeOffers] = await Promise.all([
    db.appointment.findMany({
      where: {
        doctorId,
        visitDate: dbDate,
        status: { not: 'cancelled' },
      },
      select: { slotStart: true },
    }),
    db.appointmentWaitlist.findMany({
      where: {
        doctorId,
        visitDate: dbDate,
        status: 'offered',
        offerExpiresAt: { gt: now },
        offeredSlotStart: { not: null },
      },
      select: { offeredSlotStart: true },
    }),
  ]);

  const unavailableTimes = new Set<number>([
    ...booked.map((b) => b.slotStart.getTime()),
    ...activeOffers
      .map((o) => o.offeredSlotStart?.getTime())
      .filter((t): t is number => typeof t === 'number'),
  ]);
  const nowMs = now.getTime();

  return ctx.slots.filter(
    (s) => s.slotStart.getTime() > nowMs && !unavailableTimes.has(s.slotStart.getTime()),
  );
}

export async function getPublicDoctorSlots(
  doctorId: string,
  visitDateStr: string,
  viewerUserId?: string,
  now: Date = new Date(),
) {
  const dbDate = toDbDate(visitDateStr);

  const [ctx, booked, activeOffers] = await Promise.all([
    getCachedDoctorDaySchedule(doctorId, visitDateStr),
    prisma.appointment.findMany({
      where: {
        doctorId,
        visitDate: dbDate,
        status: { not: 'cancelled' },
      },
      select: { slotStart: true },
    }),
    prisma.appointmentWaitlist.findMany({
      where: {
        doctorId,
        visitDate: dbDate,
        status: 'offered',
        offerExpiresAt: { gt: now },
        offeredSlotStart: { not: null },
      },
      select: { offeredSlotStart: true, patientId: true },
    }),
  ]);

  const bookedTimes = new Set(booked.map((b) => b.slotStart.getTime()));
  const heldForWaitlist = new Set(
    activeOffers
      .filter((o) => o.offeredSlotStart && o.patientId !== viewerUserId)
      .map((o) => o.offeredSlotStart!.getTime()),
  );
  const nowMs = now.getTime();

  // Check optional Redis soft holds; fail open if Redis is down
  const heldByOther = new Set<number>(heldForWaitlist);
  if (ctx.slots.length > 0 && isRedisAvailable()) {
    try {
      const candidateSlots = ctx.slots.filter(
        (s) => s.slotStart.getTime() > nowMs && !bookedTimes.has(s.slotStart.getTime()),
      );
      if (candidateSlots.length > 0) {
        const keys = candidateSlots.map((s) => `hold:${doctorId}:${s.slotStart.toISOString()}`);
        const holders = await redis.mget(...keys);
        holders.forEach((holder, i) => {
          if (holder && holder !== viewerUserId) {
            heldByOther.add(candidateSlots[i]!.slotStart.getTime());
          }
        });
      }
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err), doctorId },
        'Failed to read Redis slot holds; returning DB availability only',
      );
    }
  }

  const rawSlots = ctx.slots.map((s) => {
    const ms = s.slotStart.getTime();
    let status: 'available' | 'booked' | 'held' | 'past' = 'available';
    if (bookedTimes.has(ms)) {
      status = 'booked';
    } else if (ms <= nowMs) {
      status = 'past';
    } else if (heldByOther.has(ms)) {
      status = 'held';
    }

    return {
      slotStart: s.slotStart.toISOString(),
      slotEnd: s.slotEnd.toISOString(),
      tokenNo: s.tokenNo,
      status,
    };
  });

  // FR-33: Smart slot recommendation (earliest open + quietest isolated open slot)
  const availableIndices = rawSlots
    .map((s, idx) => (s.status === 'available' ? idx : -1))
    .filter((idx) => idx >= 0);
  const recommendedReasons = new Map<number, string>();
  if (availableIndices.length > 0) {
    const earliestIdx = availableIndices[0]!;
    recommendedReasons.set(earliestIdx, 'Next earliest opening');

    let bestCalmIdx: number | null = null;
    let bestScore = -1;
    for (const idx of availableIndices) {
      if (idx === earliestIdx) continue;
      const prevFree = idx > 0 && rawSlots[idx - 1]?.status === 'available' ? 1 : 0;
      const nextFree =
        idx + 1 < rawSlots.length && rawSlots[idx + 1]?.status === 'available' ? 1 : 0;
      const score = prevFree + nextFree;
      if (score > bestScore) {
        bestScore = score;
        bestCalmIdx = idx;
      }
    }
    if (bestCalmIdx !== null && bestScore > 0) {
      recommendedReasons.set(bestCalmIdx, 'Lower queue congestion');
    }
  }

  const slots = rawSlots.map((s, idx) => ({
    ...s,
    recommended: recommendedReasons.has(idx),
    recommendationReason: recommendedReasons.get(idx) ?? null,
  }));

  return {
    doctorId,
    date: visitDateStr,
    timezone: ctx.clinicTimezone,
    slotMinutes: ctx.slotMinutes,
    slots,
  };
}
