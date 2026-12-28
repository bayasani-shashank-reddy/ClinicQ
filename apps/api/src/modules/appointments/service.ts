import crypto from 'node:crypto';
import type { AuthUser } from '../../types/express.d.ts';
import {
  canTransition,
  type AppointmentStatus,
  type CreateAppointmentInput,
  type RescheduleAppointmentInput,
  type SlotHoldInput,
} from '@clinicq/shared';
import { prisma } from '../../config/db.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { isRedisAvailable, redis } from '../../config/redis.js';
import { AppError, isPrismaUniqueViolation } from '../../utils/AppError.js';
import { recordAuditLog } from '../../utils/audit.js';
import { withSerializableRetry } from '../../utils/dbRetry.js';
import { formatVisitDateInTimezone, fromDbDate, toDbDate } from '../../utils/timezone.js';
import {
  cancelAppointmentReminderJobs,
  createOutboxNotificationsTx,
  dispatchOutboxItems,
} from '../notifications/service.js';
import { broadcastDoctorDayUpdate } from '../queue/service.js';
import { allocateNextToken, recordQueueEvent } from '../queue/tokenAllocator.js';
import { buildDoctorDaySchedule } from '../slots/service.js';
import { offerReopenedSlotToNextWaiterTx } from '../waitlist/service.js';
import {
  buildQrPassUrl,
  extractQrToken,
  generateAppointmentRefCode,
  maskPatientName,
  maskPhone,
  signQrPassToken,
  verifyQrPassToken,
} from './qr.js';

const HOLD_TTL_SECONDS = 120;

function holdKey(doctorId: string, slotStart: Date): string {
  return `hold:${doctorId}:${slotStart.toISOString()}`;
}

export async function holdSlot(patientId: string, input: SlotHoldInput) {
  const slotStart = new Date(input.slotStart);
  const doctor = await prisma.doctor.findUnique({
    where: { id: input.doctorId },
    include: { clinic: { select: { timezone: true } } },
  });
  if (!doctor || !doctor.isActive) {
    throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found or inactive');
  }

  const visitDateStr = formatVisitDateInTimezone(slotStart, doctor.clinic.timezone);
  const schedule = await buildDoctorDaySchedule(prisma, doctor.id, visitDateStr);
  const matched = schedule.slots.find((s) => s.slotStart.getTime() === slotStart.getTime());
  if (!matched || matched.slotStart.getTime() <= Date.now()) {
    throw new AppError(400, 'INVALID_SLOT', 'Selected slot is invalid or in the past');
  }

  const existingBooking = await prisma.appointment.findFirst({
    where: {
      doctorId: doctor.id,
      slotStart: matched.slotStart,
      status: { not: 'cancelled' },
    },
    select: { id: true },
  });
  if (existingBooking) {
    throw new AppError(409, 'SLOT_TAKEN', 'That slot was just taken');
  }

  const activeOffer = await prisma.appointmentWaitlist.findFirst({
    where: {
      doctorId: doctor.id,
      offeredSlotStart: matched.slotStart,
      status: 'offered',
      offerExpiresAt: { gt: new Date() },
    },
    select: { id: true, patientId: true },
  });
  if (activeOffer && activeOffer.patientId !== patientId) {
    throw new AppError(409, 'SLOT_HELD', 'This slot is currently offered to a waitlisted patient');
  }

  if (!isRedisAvailable()) {
    return {
      held: false,
      degraded: true,
      expiresInSeconds: 0,
    };
  }

  const key = holdKey(doctor.id, matched.slotStart);
  try {
    const acquired = await redis.set(key, patientId, 'EX', HOLD_TTL_SECONDS, 'NX');
    if (acquired === 'OK') {
      return { held: true, degraded: false, expiresInSeconds: HOLD_TTL_SECONDS };
    }
    const holder = await redis.get(key);
    if (holder === patientId) {
      await redis.expire(key, HOLD_TTL_SECONDS);
      return { held: true, degraded: false, expiresInSeconds: HOLD_TTL_SECONDS };
    }
    throw new AppError(409, 'SLOT_HELD', 'Another patient is currently confirming this slot');
  } catch (err) {
    if (err instanceof AppError) throw err;
    logger.warn(
      { err: err instanceof Error ? err.message : String(err), doctorId: doctor.id },
      'Redis hold failed; continuing without soft hold',
    );
    return { held: false, degraded: true, expiresInSeconds: 0 };
  }
}

export async function releaseSlotHold(patientId: string, input: SlotHoldInput) {
  if (!isRedisAvailable()) return { released: false };
  const slotStart = new Date(input.slotStart);
  const key = holdKey(input.doctorId, slotStart);
  try {
    const holder = await redis.get(key);
    if (holder === patientId) {
      await redis.del(key);
      return { released: true };
    }
    return { released: false };
  } catch {
    return { released: false };
  }
}

/**
 * Books a slot atomically inside a PostgreSQL transaction:
 * - Idempotency key dedup on `(patientId, idempotencyKey)`
 * - Server-side schedule/slot validation
 * - Row-locked atomic daily token allocation (`doctor_days.next_token_no`) + `one_token_per_doctor_day`
 * - PostgreSQL `one_booking_per_slot` exclusion -> HTTP 409 SLOT_TAKEN
 * - Transactional Outbox (`notification_outbox`) + Queue Event (`queue_events`) inside same TX
 */
export async function bookAppointment(
  patientId: string,
  idempotencyKey: string,
  input: CreateAppointmentInput,
) {
  const requestedStart = new Date(input.slotStart);

  const preExisting = await prisma.appointment.findFirst({
    where: { patientId, idempotencyKey },
    include: {
      doctor: { include: { user: { select: { name: true } } } },
      clinic: { select: { id: true, name: true, timezone: true, slug: true } },
    },
  });
  if (preExisting) {
    return { appointment: preExisting, idempotentReplay: true };
  }

  let outcome: Awaited<ReturnType<typeof runBookingTx>>;
  try {
    outcome = await withSerializableRetry(() =>
      runBookingTx(patientId, idempotencyKey, input.doctorId, requestedStart, input.serviceId),
    );
  } catch (err) {
    if (isPrismaUniqueViolation(err)) {
      const replay = await prisma.appointment.findFirst({
        where: { patientId, idempotencyKey },
        include: {
          doctor: { include: { user: { select: { name: true } } } },
          clinic: { select: { id: true, name: true, timezone: true, slug: true } },
        },
      });
      if (replay) {
        return { appointment: replay, idempotentReplay: true };
      }
      throw new AppError(409, 'SLOT_TAKEN', 'That slot was just taken');
    }
    throw err;
  }

  const { appointment: result, outboxItems, idempotentReplay } = outcome;
  if (idempotentReplay) {
    return { appointment: result, idempotentReplay: true };
  }

  if (isRedisAvailable()) {
    const key = holdKey(input.doctorId, result.slotStart);
    redis
      .get(key)
      .then((holder) => (holder === patientId ? redis.del(key) : 0))
      .catch(() => undefined);
  }

  await dispatchOutboxItems(outboxItems.map((i) => ({ ...i, appointmentId: result.id }))).catch(
    (err) => {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err), appointmentId: result.id },
        'Post-commit notification outbox dispatch failed; pending rows retained for recovery worker',
      );
    },
  );
  await broadcastDoctorDayUpdate(result.doctorId, fromDbDate(result.visitDate)).catch(
    () => undefined,
  );

  return { appointment: result, idempotentReplay: false };
}

async function runBookingTx(
  patientId: string,
  idempotencyKey: string,
  doctorId: string,
  requestedStart: Date,
  serviceId?: string | null,
) {
  return prisma.$transaction(
    async (tx) => {
      const patient = await tx.user.findUnique({ where: { id: patientId } });
      if (!patient || patient.deletedAt) {
        throw new AppError(404, 'USER_NOT_FOUND', 'Patient account not found');
      }

      const doctor = await tx.doctor.findUnique({
        where: { id: doctorId },
        include: { clinic: { select: { id: true, timezone: true } } },
      });
      if (!doctor || !doctor.isActive) {
        throw new AppError(404, 'DOCTOR_NOT_FOUND', 'Doctor not found or inactive');
      }

      if (serviceId) {
        const svc = await tx.clinicService.findFirst({
          where: { id: serviceId, clinicId: doctor.clinicId, isActive: true },
          select: { id: true },
        });
        if (!svc) {
          throw new AppError(
            404,
            'SERVICE_NOT_FOUND',
            'Consultation service not found in this clinic',
          );
        }
      }

      const visitDateStr = formatVisitDateInTimezone(requestedStart, doctor.clinic.timezone);
      const schedule = await buildDoctorDaySchedule(tx, doctor.id, visitDateStr);

      const matched = schedule.slots.find(
        (s) => s.slotStart.getTime() === requestedStart.getTime(),
      );
      if (!matched || matched.slotStart.getTime() <= Date.now()) {
        throw new AppError(400, 'INVALID_SLOT', 'Selected slot is unavailable or in the past');
      }

      const existingByKey = await tx.appointment.findFirst({
        where: { patientId, idempotencyKey },
        include: {
          doctor: { include: { user: { select: { name: true } } } },
          clinic: { select: { id: true, name: true, timezone: true, slug: true } },
        },
      });
      if (existingByKey) {
        return { appointment: existingByKey, outboxItems: [], idempotentReplay: true as const };
      }

      const [alreadyBooked, activeOffer] = await Promise.all([
        tx.appointment.findFirst({
          where: {
            doctorId: doctor.id,
            slotStart: matched.slotStart,
            status: { not: 'cancelled' },
          },
          select: { id: true },
        }),
        tx.appointmentWaitlist.findFirst({
          where: {
            doctorId: doctor.id,
            offeredSlotStart: matched.slotStart,
            status: 'offered',
            offerExpiresAt: { gt: new Date() },
          },
          select: { id: true, patientId: true },
        }),
      ]);
      if (alreadyBooked) {
        throw new AppError(409, 'SLOT_TAKEN', 'That slot was just taken');
      }
      if (activeOffer && activeOffer.patientId !== patientId) {
        throw new AppError(
          409,
          'SLOT_TAKEN',
          'That slot is temporarily reserved for a waitlisted patient',
        );
      }

      const visitDate = toDbDate(visitDateStr);
      const tokenNo = await allocateNextToken(tx, doctor.id, visitDate);
      const appointmentId = crypto.randomUUID();
      const refCode = generateAppointmentRefCode(appointmentId);

      const appointment = await tx.appointment.create({
        data: {
          id: appointmentId,
          clinicId: doctor.clinicId,
          doctorId: doctor.id,
          patientId,
          serviceId: serviceId ?? null,
          visitDate,
          slotStart: matched.slotStart,
          slotEnd: matched.slotEnd,
          tokenNo,
          refCode,
          status: 'booked',
          source: 'online',
          idempotencyKey,
        },
        include: {
          doctor: { include: { user: { select: { name: true } } } },
          clinic: { select: { id: true, name: true, timezone: true, slug: true } },
        },
      });

      await recordQueueEvent(tx, {
        clinicId: doctor.clinicId,
        doctorId: doctor.id,
        visitDate,
        appointmentId: appointment.id,
        actorUserId: patientId,
        eventType: 'APPOINTMENT_BOOKED',
        metadata: { tokenNo, refCode, source: 'online' },
      });

      const outboxItems = await createOutboxNotificationsTx(tx, {
        appointmentId: appointment.id,
        clinicId: doctor.clinicId,
        patientId,
        slotStart: matched.slotStart,
        timezone: doctor.clinic.timezone,
        locale: patient.preferredLocale,
        quietHoursStart: patient.quietHoursStart,
        quietHoursEnd: patient.quietHoursEnd,
        optedOut: patient.optedOut,
        deletedAt: patient.deletedAt,
      });

      return { appointment, outboxItems, idempotentReplay: false as const };
    },
    { maxWait: 10000, timeout: 15000 },
  );
}

export async function listPatientAppointments(patientId: string) {
  const appointments = await prisma.appointment.findMany({
    where: { patientId },
    orderBy: [{ slotStart: 'desc' }],
    include: {
      doctor: {
        select: {
          id: true,
          specialization: true,
          slotMinutes: true,
          user: { select: { name: true } },
        },
      },
      clinic: {
        select: {
          id: true,
          name: true,
          address: true,
          timezone: true,
          slug: true,
        },
      },
      feedback: { select: { id: true, rating: true } },
    },
  });

  const nowMs = Date.now();
  const upcoming = appointments
    .filter(
      (a) =>
        (a.status === 'booked' || a.status === 'checked_in' || a.status === 'in_consultation') &&
        a.slotEnd.getTime() >= nowMs - 12 * 60 * 60 * 1000,
    )
    .reverse();

  const past = appointments.filter((a) => !upcoming.some((u) => u.id === a.id));

  return { upcoming, past };
}

export async function getAppointmentPass(actor: AuthUser, appointmentId: string) {
  const appt = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: {
      doctor: { select: { specialization: true, user: { select: { name: true } } } },
      clinic: { select: { name: true, timezone: true, address: true } },
      patient: { select: { name: true } },
    },
  });
  if (!appt) {
    throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
  }
  if (actor.role === 'patient' && appt.patientId !== actor.sub) {
    throw new AppError(403, 'FORBIDDEN', 'Cannot access another patient pass');
  }
  if (actor.role !== 'patient' && appt.clinicId !== actor.clinicId) {
    throw new AppError(403, 'FORBIDDEN', 'Cannot access pass from another clinic');
  }

  const refCode = appt.refCode ?? generateAppointmentRefCode(appt.id);
  if (!appt.refCode) {
    await prisma.appointment.updateMany({
      where: {
        id: appt.id,
        OR: [{ refCode: null }, { refCode: { isSet: false } }],
      },
      data: { refCode },
    });
  }
  const expiresAt = new Date(
    Math.max(appt.slotEnd.getTime() + 4 * 60 * 60_000, Date.now() + 30 * 60_000),
  );
  const qrToken = signQrPassToken(appt.id, refCode, expiresAt);
  const qrUrl = buildQrPassUrl(qrToken);
  return {
    appointmentId: appt.id,
    refCode,
    qrToken,
    qrUrl,
    expiresAt: expiresAt.toISOString(),
    tokenNo: appt.tokenNo,
    status: appt.status,
    slotStart: appt.slotStart.toISOString(),
    clinicName: appt.clinic.name,
    doctorName: appt.doctor.user.name,
    patientName: appt.patient.name,
  };
}

/**
 * Verifies a signed QR pass token for the public phone-camera receipt page (`/pass#<token>`).
 * Returns masked patient name & phone only, and zero medical data.
 */
export async function getPublicAppointmentReceipt(rawToken: string) {
  const token = extractQrToken(rawToken);
  const verified = verifyQrPassToken(token);
  if (!verified.valid) {
    if (verified.reason === 'expired') {
      throw new AppError(
        410,
        'QR_EXPIRED',
        'This QR receipt link has expired. Please check with reception using your reference code.',
      );
    }
    throw new AppError(
      401,
      'INVALID_QR_TOKEN',
      'This QR pass is invalid or has been tampered with.',
    );
  }

  const appt = await prisma.appointment.findUnique({
    where: { id: verified.appointmentId },
    include: {
      doctor: {
        select: {
          specialization: true,
          roomLabel: true,
          user: { select: { name: true } },
        },
      },
      clinic: {
        select: {
          name: true,
          address: true,
          phone: true,
          timezone: true,
        },
      },
      service: {
        select: {
          name: true,
          durationMinutes: true,
        },
      },
      patient: {
        select: {
          name: true,
          phone: true,
        },
      },
    },
  });

  if (!appt || (appt.refCode && appt.refCode !== verified.refCode)) {
    throw new AppError(
      401,
      'INVALID_QR_TOKEN',
      'This QR pass is invalid or does not match any active appointment.',
    );
  }

  return {
    refCode: appt.refCode ?? verified.refCode,
    tokenNo: appt.tokenNo,
    status: appt.status,
    visitDate: fromDbDate(appt.visitDate),
    slotStart: appt.slotStart.toISOString(),
    slotEnd: appt.slotEnd.toISOString(),
    expiresAt: verified.expiresAt.toISOString(),
    clinic: {
      name: appt.clinic.name,
      address: appt.clinic.address,
      phone: appt.clinic.phone,
      timezone: appt.clinic.timezone,
    },
    doctor: {
      name: appt.doctor.user.name,
      specialization: appt.doctor.specialization,
      roomLabel: appt.doctor.roomLabel,
    },
    service: appt.service
      ? {
          name: appt.service.name,
          durationMinutes: appt.service.durationMinutes,
        }
      : null,
    patient: {
      maskedName: maskPatientName(appt.patient.name),
      maskedPhone: maskPhone(appt.patient.phone),
    },
  };
}

export async function lookupAppointmentByRef(actor: AuthUser, refCode: string) {
  const appt = await prisma.appointment.findFirst({
    where: {
      refCode: refCode.trim().toUpperCase(),
      ...(actor.role === 'patient'
        ? { patientId: actor.sub }
        : actor.role === 'doctor'
          ? { clinicId: actor.clinicId!, doctor: { userId: actor.sub } }
          : { clinicId: actor.clinicId! }),
    },
    include: {
      doctor: { select: { id: true, specialization: true, roomLabel: true, user: { select: { name: true } } } },
      clinic: { select: { id: true, name: true, address: true, timezone: true } },
      service: { select: { name: true, durationMinutes: true } },
      patient: { select: { name: true, phone: true } },
    },
  });
  if (!appt) {
    throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment reference not found');
  }
  return appt;
}

function assertCancellationAccessAndCutoff(
  actor: AuthUser,
  appointment: { patientId: string; clinicId: string; slotStart: Date; status: AppointmentStatus },
) {
  if (actor.role === 'patient') {
    if (appointment.patientId !== actor.sub) {
      throw new AppError(403, 'FORBIDDEN', 'You can only modify your own appointment');
    }
    const minutesUntilSlot = (appointment.slotStart.getTime() - Date.now()) / 60_000;
    if (minutesUntilSlot < env.CUTOFF_MINUTES) {
      throw new AppError(
        409,
        'CUTOFF_EXCEEDED',
        `Changes are closed within ${env.CUTOFF_MINUTES} minutes of the slot`,
      );
    }
  } else {
    if (appointment.clinicId !== actor.clinicId) {
      throw new AppError(403, 'FORBIDDEN', 'Cannot modify appointment from another clinic');
    }
  }
}

export async function cancelAppointment(actor: AuthUser, appointmentId: string, reason?: string) {
  const outcome = await prisma.$transaction(async (tx) => {
    const existing = await tx.appointment.findUnique({
      where: { id: appointmentId },
      include: {
        clinic: { select: { timezone: true } },
        patient: {
          select: {
            preferredLocale: true,
            quietHoursStart: true,
            quietHoursEnd: true,
            optedOut: true,
            deletedAt: true,
          },
        },
      },
    });
    if (!existing) {
      throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
    }

    assertCancellationAccessAndCutoff(actor, existing);

    if (!canTransition(existing.status, 'cancelled')) {
      throw new AppError(
        409,
        'INVALID_STATE_TRANSITION',
        `Cannot cancel appointment from status ${existing.status}`,
      );
    }

    const res = await tx.appointment.update({
      where: { id: existing.id },
      data: {
        status: 'cancelled',
        statusReason: 'patient_request',
        cancelReason:
          reason ?? (actor.role === 'patient' ? 'Cancelled by patient' : 'Cancelled by staff'),
      },
    });

    await tx.notification.updateMany({
      where: { appointmentId: existing.id, status: 'pending' },
      data: { status: 'skipped', error: 'Appointment cancelled' },
    });
    await tx.notificationOutbox.updateMany({
      where: { appointmentId: existing.id, status: { in: ['pending', 'enqueued'] } },
      data: { status: 'skipped', lastError: 'Appointment cancelled' },
    });

    await recordQueueEvent(tx, {
      clinicId: existing.clinicId,
      doctorId: existing.doctorId,
      visitDate: existing.visitDate,
      appointmentId: existing.id,
      actorUserId: actor.sub,
      eventType: 'APPOINTMENT_CANCELLED',
      reasonCode: 'patient_request',
      metadata: { reason: res.cancelReason },
    });

    if (actor.role !== 'patient') {
      await recordAuditLog(tx, {
        clinicId: existing.clinicId,
        actorUserId: actor.sub,
        action: 'APPOINTMENT_CANCELLED',
        entityType: 'appointment',
        entityId: existing.id,
        metadata: { reason: res.cancelReason },
      });
    }

    const cancellationOutbox = await createOutboxNotificationsTx(tx, {
      appointmentId: existing.id,
      clinicId: existing.clinicId,
      patientId: existing.patientId,
      slotStart: existing.slotStart,
      timezone: existing.clinic.timezone,
      locale: existing.patient.preferredLocale,
      quietHoursStart: existing.patient.quietHoursStart,
      quietHoursEnd: existing.patient.quietHoursEnd,
      optedOut: existing.patient.optedOut,
      deletedAt: existing.patient.deletedAt,
      types: [{ type: 'cancellation', scheduledFor: new Date() }],
    });

    // Automatic waitlist offer when cancelled ahead of cut-off
    let waitlistOutbox: Array<{
      notificationId: string;
      outboxId: string;
      appointmentId: string;
      type:
        | 'confirmation'
        | 'reminder_24h'
        | 'reminder_2h'
        | 'turn_near'
        | 'delay_notice'
        | 'waitlist_offer'
        | 'cancellation'
        | 'reschedule';
      delayMs: number;
    }> = [];

    if (existing.slotStart.getTime() > Date.now() + 30 * 60_000) {
      const waitlistOffer = await offerReopenedSlotToNextWaiterTx(tx, {
        clinicId: existing.clinicId,
        doctorId: existing.doctorId,
        visitDate: existing.visitDate,
        slotStart: existing.slotStart,
        slotEnd: existing.slotEnd,
      });
      if (waitlistOffer) {
        waitlistOutbox = waitlistOffer.outboxItems;
      }
    }

    return {
      updated: res,
      outboxToDispatch: [
        ...cancellationOutbox.map((i) => ({ ...i, appointmentId: existing.id })),
        ...waitlistOutbox,
      ],
    };
  });

  await cancelAppointmentReminderJobs(outcome.updated.id).catch(() => undefined);
  if (outcome.outboxToDispatch.length > 0) {
    await dispatchOutboxItems(outcome.outboxToDispatch).catch(() => undefined);
  }
  await broadcastDoctorDayUpdate(
    outcome.updated.doctorId,
    fromDbDate(outcome.updated.visitDate),
  ).catch(() => undefined);
  return outcome.updated;
}

export async function rescheduleAppointment(
  actor: AuthUser,
  appointmentId: string,
  input: RescheduleAppointmentInput,
) {
  const newStart = new Date(input.slotStart);

  let outcome: {
    previousAppointmentId: string;
    previousVisitDate: Date;
    appointment: Awaited<ReturnType<typeof runBookingTx>>['appointment'];
    outboxItems: Array<{
      notificationId: string;
      outboxId: string;
      appointmentId: string;
      type:
        | 'confirmation'
        | 'reminder_24h'
        | 'reminder_2h'
        | 'turn_near'
        | 'delay_notice'
        | 'waitlist_offer'
        | 'cancellation'
        | 'reschedule';
      delayMs: number;
    }>;
  };

  try {
    outcome = await withSerializableRetry(() =>
      prisma.$transaction(
        async (tx) => {
          const existing = await tx.appointment.findUnique({
            where: { id: appointmentId },
            include: {
              clinic: { select: { timezone: true } },
              patient: {
                select: {
                  preferredLocale: true,
                  quietHoursStart: true,
                  quietHoursEnd: true,
                  optedOut: true,
                  deletedAt: true,
                },
              },
            },
          });
          if (!existing) {
            throw new AppError(404, 'APPOINTMENT_NOT_FOUND', 'Appointment not found');
          }

          assertCancellationAccessAndCutoff(actor, existing);

          if (!canTransition(existing.status, 'cancelled')) {
            throw new AppError(
              409,
              'INVALID_STATE_TRANSITION',
              `Cannot reschedule appointment from status ${existing.status}`,
            );
          }

          if (existing.slotStart.getTime() === newStart.getTime()) {
            throw new AppError(400, 'SAME_SLOT', 'Please select a different time slot');
          }

          const newVisitDateStr = formatVisitDateInTimezone(newStart, existing.clinic.timezone);
          const schedule = await buildDoctorDaySchedule(tx, existing.doctorId, newVisitDateStr);
          const matched = schedule.slots.find((s) => s.slotStart.getTime() === newStart.getTime());
          if (!matched || matched.slotStart.getTime() <= Date.now()) {
            throw new AppError(400, 'INVALID_SLOT', 'Target slot is unavailable or in the past');
          }

          const slotTaken = await tx.appointment.findFirst({
            where: {
              doctorId: existing.doctorId,
              slotStart: matched.slotStart,
              status: { not: 'cancelled' },
            },
            select: { id: true },
          });
          if (slotTaken) {
            throw new AppError(409, 'SLOT_TAKEN', 'That slot was just taken');
          }

          await tx.appointment.update({
            where: { id: existing.id },
            data: {
              status: 'cancelled',
              cancelReason: 'Rescheduled',
            },
          });
          await tx.notification.updateMany({
            where: { appointmentId: existing.id, status: 'pending' },
            data: { status: 'skipped', error: 'Appointment rescheduled' },
          });
          await tx.notificationOutbox.updateMany({
            where: { appointmentId: existing.id, status: { in: ['pending', 'enqueued'] } },
            data: { status: 'skipped', lastError: 'Appointment rescheduled' },
          });

          const newVisitDate = toDbDate(newVisitDateStr);
          const tokenNo = await allocateNextToken(tx, existing.doctorId, newVisitDate);
          const newId = crypto.randomUUID();
          const refCode = generateAppointmentRefCode(newId);

          const created = await tx.appointment.create({
            data: {
              id: newId,
              clinicId: existing.clinicId,
              doctorId: existing.doctorId,
              patientId: existing.patientId,
              serviceId: existing.serviceId,
              visitDate: newVisitDate,
              slotStart: matched.slotStart,
              slotEnd: matched.slotEnd,
              tokenNo,
              refCode,
              status: 'booked',
              source: existing.source,
              idempotencyKey: `reschedule-${existing.id}-${crypto.randomUUID()}`,
            },
            include: {
              doctor: { include: { user: { select: { name: true } } } },
              clinic: { select: { id: true, name: true, timezone: true, slug: true } },
            },
          });

          await recordQueueEvent(tx, {
            clinicId: existing.clinicId,
            doctorId: existing.doctorId,
            visitDate: newVisitDate,
            appointmentId: created.id,
            actorUserId: actor.sub,
            eventType: 'APPOINTMENT_RESCHEDULED',
            metadata: { previousAppointmentId: existing.id, tokenNo },
          });

          if (actor.role !== 'patient') {
            await recordAuditLog(tx, {
              clinicId: existing.clinicId,
              actorUserId: actor.sub,
              action: 'APPOINTMENT_RESCHEDULED',
              entityType: 'appointment',
              entityId: created.id,
              metadata: { previousAppointmentId: existing.id },
            });
          }

          const outboxItems = await createOutboxNotificationsTx(tx, {
            appointmentId: created.id,
            clinicId: existing.clinicId,
            patientId: existing.patientId,
            slotStart: matched.slotStart,
            timezone: existing.clinic.timezone,
            locale: existing.patient.preferredLocale,
            quietHoursStart: existing.patient.quietHoursStart,
            quietHoursEnd: existing.patient.quietHoursEnd,
            optedOut: existing.patient.optedOut,
            deletedAt: existing.patient.deletedAt,
          });
          const rescheduleNotice = await createOutboxNotificationsTx(tx, {
            appointmentId: created.id,
            clinicId: existing.clinicId,
            patientId: existing.patientId,
            slotStart: matched.slotStart,
            timezone: existing.clinic.timezone,
            locale: existing.patient.preferredLocale,
            quietHoursStart: existing.patient.quietHoursStart,
            quietHoursEnd: existing.patient.quietHoursEnd,
            optedOut: existing.patient.optedOut,
            deletedAt: existing.patient.deletedAt,
            types: [{ type: 'reschedule', scheduledFor: new Date() }],
          });

          let waitlistOutbox: Array<{
            notificationId: string;
            outboxId: string;
            appointmentId: string;
            type:
              | 'confirmation'
              | 'reminder_24h'
              | 'reminder_2h'
              | 'turn_near'
              | 'delay_notice'
              | 'waitlist_offer'
              | 'cancellation'
              | 'reschedule';
            delayMs: number;
          }> = [];
          if (existing.slotStart.getTime() > Date.now() + 30 * 60_000) {
            const offer = await offerReopenedSlotToNextWaiterTx(tx, {
              clinicId: existing.clinicId,
              doctorId: existing.doctorId,
              visitDate: existing.visitDate,
              slotStart: existing.slotStart,
              slotEnd: existing.slotEnd,
            });
            if (offer) {
              waitlistOutbox = offer.outboxItems;
            }
          }

          return {
            previousAppointmentId: existing.id,
            previousVisitDate: existing.visitDate,
            appointment: created,
            outboxItems: [
              ...outboxItems.map((i) => ({ ...i, appointmentId: created.id })),
              ...rescheduleNotice.map((i) => ({ ...i, appointmentId: created.id })),
              ...waitlistOutbox,
            ],
          };
        },
        { maxWait: 10000, timeout: 15000 },
      ),
    );
  } catch (err) {
    if (isPrismaUniqueViolation(err)) {
      throw new AppError(409, 'SLOT_TAKEN', 'That slot was just taken');
    }
    throw err;
  }

  await cancelAppointmentReminderJobs(outcome.previousAppointmentId).catch(() => undefined);
  await dispatchOutboxItems(outcome.outboxItems).catch(() => undefined);
  await broadcastDoctorDayUpdate(
    outcome.appointment.doctorId,
    fromDbDate(outcome.previousVisitDate),
  ).catch(() => undefined);
  if (fromDbDate(outcome.previousVisitDate) !== fromDbDate(outcome.appointment.visitDate)) {
    await broadcastDoctorDayUpdate(
      outcome.appointment.doctorId,
      fromDbDate(outcome.appointment.visitDate),
    ).catch(() => undefined);
  }

  return {
    previousAppointmentId: outcome.previousAppointmentId,
    appointment: outcome.appointment,
  };
}
