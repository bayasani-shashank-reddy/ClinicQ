import type { Prisma } from '@prisma/client';
import { isPrismaUniqueViolation } from '../../utils/AppError.js';
import { RetryableTransactionError } from '../../utils/dbRetry.js';

/**
 * Atomically allocates the next monotonic daily token number per (doctorId, visitDate)
 * inside a MongoDB transaction by updating the `doctor_days` counter document.
 * Concurrent writers trigger WriteConflict (code 112 / P2034) and retry cleanly via
 * `withSerializableRetry`, preserving strict gap-free unique sequential tokens.
 */
export async function allocateNextToken(
  tx: Prisma.TransactionClient,
  doctorId: string,
  visitDate: Date,
): Promise<number> {
  const [existing, maxAgg] = await Promise.all([
    tx.doctorDay.findUnique({
      where: { doctorId_visitDate: { doctorId, visitDate } },
      select: { id: true, nextTokenNo: true },
    }),
    tx.appointment.aggregate({
      where: { doctorId, visitDate },
      _max: { tokenNo: true },
    }),
  ]);

  const nextToken = Math.max(existing?.nextTokenNo ?? 0, maxAgg._max.tokenNo ?? 0) + 1;

  try {
    if (existing) {
      await tx.doctorDay.update({
        where: { id: existing.id },
        data: { nextTokenNo: nextToken },
      });
    } else {
      await tx.doctorDay.create({
        data: {
          doctorId,
          visitDate,
          queueStatus: 'open',
          nextTokenNo: nextToken,
        },
      });
    }
  } catch (err) {
    if (isPrismaUniqueViolation(err, 'doctor_days')) {
      throw new RetryableTransactionError('Concurrent doctor_day initialization conflict', err);
    }
    throw err;
  }

  return nextToken;
}

/**
 * Atomically increments `doctor_days.event_seq` inside the active MongoDB transaction and appends
 * an immutable timeline entry to `queue_events` for WebSocket ordering & queue auditability.
 */
export async function recordQueueEvent(
  tx: Prisma.TransactionClient,
  input: {
    clinicId: string;
    doctorId: string;
    visitDate: Date;
    appointmentId?: string | null;
    actorUserId?: string | null;
    eventType: string;
    reasonCode?: string | null;
    metadata?: Record<string, unknown>;
  },
): Promise<number> {
  const existing = await tx.doctorDay.findUnique({
    where: { doctorId_visitDate: { doctorId: input.doctorId, visitDate: input.visitDate } },
    select: { id: true, eventSeq: true },
  });

  const nextSeq = existing ? existing.eventSeq + 1n : 1n;

  try {
    if (existing) {
      await tx.doctorDay.update({
        where: { id: existing.id },
        data: { eventSeq: nextSeq },
      });
    } else {
      await tx.doctorDay.create({
        data: {
          doctorId: input.doctorId,
          visitDate: input.visitDate,
          queueStatus: 'open',
          eventSeq: nextSeq,
        },
      });
    }
  } catch (err) {
    if (isPrismaUniqueViolation(err, 'doctor_days')) {
      throw new RetryableTransactionError('Concurrent doctor_day eventSeq conflict', err);
    }
    throw err;
  }

  await tx.queueEvent.create({
    data: {
      clinicId: input.clinicId,
      doctorId: input.doctorId,
      visitDate: input.visitDate,
      appointmentId: input.appointmentId ?? null,
      actorUserId: input.actorUserId ?? null,
      eventType: input.eventType,
      eventSeq: nextSeq,
      reasonCode: input.reasonCode ?? null,
      metadata: (input.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
    },
  });

  return Number(nextSeq);
}
