import crypto from 'node:crypto';
import type { NotificationType, Prisma } from '@prisma/client';
import type { JoinWaitlistInput } from '@clinicq/shared';
import { prisma } from '../../config/db.js';
import { AppError, isPrismaUniqueViolation } from '../../utils/AppError.js';
import { withSerializableRetry } from '../../utils/dbRetry.js';
import { formatVisitDateInTimezone, fromDbDate, toDbDate } from '../../utils/timezone.js';
import { createOutboxNotificationsTx, dispatchOutboxItems } from '../notifications/service.js';
import { generateAppointmentRefCode } from '../appointments/qr.js';
import { allocateNextToken, recordQueueEvent } from '../queue/tokenAllocator.js';
import { buildDoctorDaySchedule } from '../slots/service.js';

const OFFER_TTL_MINUTES = 15;

export async function joinWaitlist(patientId: string, input: JoinWaitlistInput) {
  const doctor = await prisma.doctor.findUnique({
    where: { id: input.doctorId },
    include: { clinic: { select: { id: true, timezone: true } } },
  });
  if (!doctor || !doctor.isActive) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found or inactive');
  }

  const todayInClinic = formatVisitDateInTimezone(new Date(), doctor.clinic.timezone);
  if (input.visitDate < todayInClinic) {
    throw new AppError(400, 'PAST_DATE_WAITLIST', 'Cannot join waitlist for a past date');
  }

  if (input.serviceId) {
    const svc = await prisma.clinicService.findFirst({
      where: { id: input.serviceId, clinicId: doctor.clinicId, isActive: true },
      select: { id: true },
    });
    if (!svc) {
      throw new AppError(404, 'SERVICE_NOT_FOUND', 'Selected consultation service is unavailable');
    }
  }

  const daySchedule = await buildDoctorDaySchedule(prisma, doctor.id, input.visitDate);
  if (daySchedule.slots.length === 0) {
    throw new AppError(400, 'NO_SCHEDULE', 'Doctor has no working schedule on this date');
  }

  const visitDate = toDbDate(input.visitDate);
  const existing = await prisma.appointmentWaitlist.findFirst({
    where: {
      doctorId: doctor.id,
      patientId,
      visitDate,
      status: { in: ['waiting', 'offered'] },
    },
  });
  if (existing) {
    throw new AppError(409, 'ALREADY_WAITLISTED', 'You are already on the waitlist for this day');
  }

  const entry = await prisma.appointmentWaitlist.create({
    data: {
      clinicId: doctor.clinicId,
      doctorId: doctor.id,
      patientId,
      serviceId: input.serviceId ?? null,
      visitDate,
      status: 'waiting',
    },
    include: {
      doctor: { include: { user: { select: { name: true } } } },
      clinic: { select: { name: true, timezone: true } },
    },
  });

  return {
    ...entry,
    visitDate: fromDbDate(entry.visitDate),
  };
}

export async function listMyWaitlist(patientId: string) {
  const rows = await prisma.appointmentWaitlist.findMany({
    where: { patientId },
    orderBy: [{ createdAt: 'desc' }],
    include: {
      doctor: { select: { specialization: true, user: { select: { name: true } } } },
      clinic: { select: { name: true, timezone: true } },
    },
  });

  return rows.map((r) => ({
    ...r,
    visitDate: fromDbDate(r.visitDate),
  }));
}

async function cancelAndMaybeCascadeWaitlist(
  patientId: string,
  waitlistId: string,
  requireOffered: boolean,
) {
  let cascadeOutbox: Array<{
    notificationId: string;
    outboxId: string;
    appointmentId: string;
    type: NotificationType;
    delayMs: number;
  }> = [];

  const updated = await withSerializableRetry(() =>
    prisma.$transaction(async (tx) => {
      const entry = await tx.appointmentWaitlist.findFirst({
        where: { id: waitlistId, patientId },
      });
      if (!entry) {
        throw new AppError(404, 'WAITLIST_NOT_FOUND', 'Waitlist entry not found');
      }
      if (requireOffered && entry.status !== 'offered') {
        throw new AppError(
          409,
          'OFFER_NOT_AVAILABLE',
          'Waitlist entry does not have an active offer',
        );
      }
      if (!requireOffered && (entry.status === 'accepted' || entry.status === 'expired')) {
        throw new AppError(
          409,
          'INVALID_WAITLIST_STATE',
          `Cannot cancel waitlist entry in ${entry.status} state`,
        );
      }

      const cancelled = await tx.appointmentWaitlist.update({
        where: { id: entry.id },
        data: { status: 'cancelled' },
      });

      if (
        entry.status === 'offered' &&
        entry.offeredSlotStart &&
        entry.offeredSlotEnd &&
        entry.offeredSlotStart.getTime() > Date.now() + 30 * 60_000
      ) {
        const stillTaken = await tx.appointment.findFirst({
          where: {
            doctorId: entry.doctorId,
            slotStart: entry.offeredSlotStart,
            status: { not: 'cancelled' },
          },
          select: { id: true },
        });
        if (!stillTaken) {
          const offerRes = await offerReopenedSlotToNextWaiterTx(tx, {
            clinicId: entry.clinicId,
            doctorId: entry.doctorId,
            visitDate: entry.visitDate,
            slotStart: entry.offeredSlotStart,
            slotEnd: entry.offeredSlotEnd,
          });
          cascadeOutbox = offerRes?.outboxItems ?? [];
        }
      }

      return cancelled;
    }),
  );

  if (cascadeOutbox.length > 0) {
    await dispatchOutboxItems(cascadeOutbox).catch(() => undefined);
  }

  return updated;
}

export async function cancelWaitlistEntry(patientId: string, waitlistId: string) {
  return cancelAndMaybeCascadeWaitlist(patientId, waitlistId, false);
}

export async function declineWaitlistOffer(patientId: string, waitlistId: string) {
  return cancelAndMaybeCascadeWaitlist(patientId, waitlistId, true);
}

/**
 * Inside a cancellation/reschedule/expiry TX, claims and offers a reopened slot to the
 * earliest FIFO `waiting` patient using conditional `updateMany` (`status: 'waiting'`).
 * Safe against concurrent cancellations in MongoDB transactions (WriteConflict retries).
 */
export async function offerReopenedSlotToNextWaiterTx(
  tx: Prisma.TransactionClient,
  input: {
    clinicId: string;
    doctorId: string;
    visitDate: Date;
    slotStart: Date;
    slotEnd: Date;
  },
) {
  const candidates = await tx.appointmentWaitlist.findMany({
    where: {
      doctorId: input.doctorId,
      visitDate: input.visitDate,
      status: 'waiting',
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 5,
    select: { id: true },
  });

  const expiresAt = new Date(Date.now() + OFFER_TTL_MINUTES * 60_000);
  let claimedId: string | null = null;
  for (const candidate of candidates) {
    const claimed = await tx.appointmentWaitlist.updateMany({
      where: { id: candidate.id, status: 'waiting' },
      data: {
        status: 'offered',
        offeredSlotStart: input.slotStart,
        offeredSlotEnd: input.slotEnd,
        offerExpiresAt: expiresAt,
      },
    });
    if (claimed.count === 1) {
      claimedId = candidate.id;
      break;
    }
  }

  if (!claimedId) return null;

  const entry = await tx.appointmentWaitlist.findUniqueOrThrow({
    where: { id: claimedId },
    include: {
      clinic: { select: { timezone: true } },
      patient: {
        select: {
          id: true,
          optedOut: true,
          deletedAt: true,
          preferredLocale: true,
          quietHoursStart: true,
          quietHoursEnd: true,
        },
      },
    },
  });

  // Notify waitlisted patient using most recent appointment context if present or waitlist event
  let outboxItems: Array<{
    notificationId: string;
    outboxId: string;
    appointmentId: string;
    type: NotificationType;
    delayMs: number;
  }> = [];

  if (!entry.patient.optedOut && !entry.patient.deletedAt) {
    // Link notification to a reference appointment in this clinic for FK integrity when available
    const refAppt = await tx.appointment.findFirst({
      where: { clinicId: input.clinicId, doctorId: input.doctorId, visitDate: input.visitDate },
      orderBy: [{ createdAt: 'desc' }],
      select: { id: true },
    });
    if (refAppt) {
      const items = await createOutboxNotificationsTx(tx, {
        appointmentId: refAppt.id,
        clinicId: input.clinicId,
        patientId: entry.patient.id,
        slotStart: input.slotStart,
        timezone: entry.clinic.timezone,
        locale: entry.patient.preferredLocale,
        optedOut: entry.patient.optedOut,
        deletedAt: entry.patient.deletedAt,
        types: [{ type: 'waitlist_offer', scheduledFor: new Date() }],
      });
      outboxItems = items.map((i) => ({ ...i, appointmentId: refAppt.id }));
    }
  }

  return { entry, outboxItems };
}

/**
 * Timed waitlist offer acceptance (`FR-37`):
 * Validates offer has not expired (`410 OFFER_EXPIRED`), claims the slot atomically via
 * serializable retry + `one_booking_per_slot`, allocates an atomic token, and enqueues outbox confirmation.
 */
export async function acceptWaitlistOffer(patientId: string, waitlistId: string) {
  try {
    const result = await withSerializableRetry(() =>
      prisma.$transaction(async (tx) => {
        const entry = await tx.appointmentWaitlist.findFirst({
          where: { id: waitlistId, patientId },
          include: {
            clinic: { select: { id: true, timezone: true } },
            patient: {
              select: {
                id: true,
                optedOut: true,
                deletedAt: true,
                preferredLocale: true,
                quietHoursStart: true,
                quietHoursEnd: true,
              },
            },
          },
        });
        if (!entry) {
          throw new AppError(404, 'WAITLIST_NOT_FOUND', 'Waitlist entry not found');
        }
        if (entry.status !== 'offered' || !entry.offeredSlotStart || !entry.offeredSlotEnd) {
          throw new AppError(
            409,
            'OFFER_NOT_AVAILABLE',
            'Waitlist entry does not have an active offer',
          );
        }
        if (entry.offerExpiresAt && entry.offerExpiresAt.getTime() <= Date.now()) {
          await tx.appointmentWaitlist.update({
            where: { id: entry.id },
            data: { status: 'expired' },
          });
          throw new AppError(410, 'OFFER_EXPIRED', 'This waitlist offer has expired');
        }

        const visitDateStr = fromDbDate(entry.visitDate);
        await buildDoctorDaySchedule(tx, entry.doctorId, visitDateStr);

        const slotTaken = await tx.appointment.findFirst({
          where: {
            doctorId: entry.doctorId,
            slotStart: entry.offeredSlotStart,
            status: { not: 'cancelled' },
          },
          select: { id: true },
        });
        if (slotTaken) {
          await tx.appointmentWaitlist.update({
            where: { id: entry.id },
            data: { status: 'expired' },
          });
          throw new AppError(409, 'SLOT_TAKEN', 'Offered slot was already claimed');
        }

        const tokenNo = await allocateNextToken(tx, entry.doctorId, entry.visitDate);
        const appointmentId = crypto.randomUUID();
        const refCode = generateAppointmentRefCode(appointmentId);

        const appt = await tx.appointment.create({
          data: {
            id: appointmentId,
            clinicId: entry.clinicId,
            doctorId: entry.doctorId,
            patientId,
            serviceId: entry.serviceId,
            visitDate: entry.visitDate,
            slotStart: entry.offeredSlotStart,
            slotEnd: entry.offeredSlotEnd,
            tokenNo,
            refCode,
            status: 'booked',
            source: 'online',
            idempotencyKey: `waitlist-${entry.id}`,
          },
          include: {
            doctor: { include: { user: { select: { name: true } } } },
            clinic: { select: { id: true, name: true, timezone: true, slug: true } },
          },
        });

        await tx.appointmentWaitlist.update({
          where: { id: entry.id },
          data: { status: 'accepted' },
        });

        await recordQueueEvent(tx, {
          clinicId: entry.clinicId,
          doctorId: entry.doctorId,
          visitDate: entry.visitDate,
          appointmentId: appt.id,
          actorUserId: patientId,
          eventType: 'WAITLIST_ACCEPTED',
          metadata: { waitlistId: entry.id, tokenNo },
        });

        const outboxItems = await createOutboxNotificationsTx(tx, {
          appointmentId: appt.id,
          clinicId: appt.clinicId,
          patientId,
          slotStart: appt.slotStart,
          timezone: entry.clinic.timezone,
          locale: entry.patient.preferredLocale,
          quietHoursStart: entry.patient.quietHoursStart,
          quietHoursEnd: entry.patient.quietHoursEnd,
          optedOut: entry.patient.optedOut,
          deletedAt: entry.patient.deletedAt,
        });

        return { appt, outboxItems };
      }),
    );

    await dispatchOutboxItems(
      result.outboxItems.map((i) => ({ ...i, appointmentId: result.appt.id })),
    ).catch(() => undefined);

    return { appointment: result.appt };
  } catch (err) {
    if (isPrismaUniqueViolation(err)) {
      throw new AppError(409, 'SLOT_TAKEN', 'Offered slot was already claimed');
    }
    throw err;
  }
}

/**
 * Expires lapsed waitlist offers (`status = 'offered'` where `offer_expires_at <= now`)
 * and cascades the reopened slot to the next `waiting` patient if slot is still free & >30m out.
 */
export async function expireWaitlistOffers(now: Date = new Date()): Promise<{
  expiredCount: number;
  cascadedCount: number;
}> {
  const lapsed = await prisma.appointmentWaitlist.findMany({
    where: {
      status: 'offered',
      offerExpiresAt: { lte: now },
    },
  });

  let expiredCount = 0;
  let cascadedCount = 0;

  for (const offer of lapsed) {
    let cascadedOutbox: Array<{
      notificationId: string;
      outboxId: string;
      appointmentId: string;
      type: NotificationType;
      delayMs: number;
    }> = [];

    await prisma.$transaction(async (tx) => {
      const updated = await tx.appointmentWaitlist.updateMany({
        where: { id: offer.id, status: 'offered' },
        data: { status: 'expired' },
      });
      if (updated.count === 0) return;
      expiredCount += 1;

      if (
        offer.offeredSlotStart &&
        offer.offeredSlotEnd &&
        offer.offeredSlotStart.getTime() > now.getTime() + 30 * 60_000
      ) {
        const stillTaken = await tx.appointment.findFirst({
          where: {
            doctorId: offer.doctorId,
            slotStart: offer.offeredSlotStart,
            status: { not: 'cancelled' },
          },
          select: { id: true },
        });
        if (!stillTaken) {
          const next = await offerReopenedSlotToNextWaiterTx(tx, {
            clinicId: offer.clinicId,
            doctorId: offer.doctorId,
            visitDate: offer.visitDate,
            slotStart: offer.offeredSlotStart,
            slotEnd: offer.offeredSlotEnd,
          });
          if (next) {
            cascadedCount += 1;
            cascadedOutbox = next.outboxItems;
          }
        }
      }
    });

    if (cascadedOutbox.length > 0) {
      await dispatchOutboxItems(cascadedOutbox).catch(() => undefined);
    }
  }

  return { expiredCount, cascadedCount };
}
