import crypto from 'node:crypto';
import type { NotificationChannel, NotificationType, Prisma } from '@prisma/client';
import { prisma } from '../../config/db.js';
import { env } from '../../config/env.js';
import { enqueueNotificationJob, removeScheduledReminders } from '../../jobs/queues.js';
import { formatVisitDateInTimezone } from '../../utils/timezone.js';

function defaultPrimaryChannel(): NotificationChannel {
  return env.MESSAGING_PROVIDER === 'sms' ? 'sms' : 'whatsapp';
}

/**
 * Shifts non-urgent scheduled reminders forward past a patient's configured quiet hours.
 * Urgent confirmation, OTP, delay notices, and turn-near notifications are never delayed.
 */
export function adjustForQuietHours(
  scheduledFor: Date,
  quietStart: string | null | undefined,
  quietEnd: string | null | undefined,
  timezone: string,
): Date {
  if (!quietStart || !quietEnd) return scheduledFor;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(scheduledFor);
  const hh = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const mm = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  const currentMin = hh * 60 + mm;

  const [qsH, qsM] = quietStart.split(':').map(Number);
  const [qeH, qeM] = quietEnd.split(':').map(Number);
  const startMin = (qsH ?? 22) * 60 + (qsM ?? 0);
  const endMin = (qeH ?? 7) * 60 + (qeM ?? 0);

  const inQuiet =
    startMin <= endMin
      ? currentMin >= startMin && currentMin < endMin
      : currentMin >= startMin || currentMin < endMin;

  if (!inQuiet) return scheduledFor;

  const deltaMin = endMin >= currentMin ? endMin - currentMin : 24 * 60 - currentMin + endMin;
  return new Date(scheduledFor.getTime() + deltaMin * 60_000);
}

/**
 * Transactional Outbox writer: creates BOTH `notifications` AND `notification_outbox` rows
 * inside the active Prisma transaction so a notification never gets lost if Redis or Node fails
 * right after booking/queue commit.
 */
export async function createOutboxNotificationsTx(
  tx: Prisma.TransactionClient,
  input: {
    appointmentId: string;
    clinicId: string;
    patientId: string;
    slotStart: Date;
    timezone: string;
    locale?: string;
    quietHoursStart?: string | null;
    quietHoursEnd?: string | null;
    optedOut: boolean;
    deletedAt: Date | null;
    types?: Array<{ type: NotificationType; scheduledFor: Date }>;
  },
): Promise<
  Array<{ notificationId: string; outboxId: string; type: NotificationType; delayMs: number }>
> {
  if (input.optedOut || input.deletedAt) {
    return [];
  }

  const nowMs = Date.now();
  const slotMs = input.slotStart.getTime();
  const channel = defaultPrimaryChannel();
  const locale = input.locale ?? 'en';

  const items: Array<{ type: NotificationType; scheduledFor: Date }> = input.types ?? [
    { type: 'confirmation', scheduledFor: new Date(nowMs) },
  ];

  if (!input.types) {
    const rem24hMs = slotMs - 24 * 60 * 60 * 1000;
    if (rem24hMs > nowMs + 60_000) {
      const adjusted = adjustForQuietHours(
        new Date(rem24hMs),
        input.quietHoursStart,
        input.quietHoursEnd,
        input.timezone,
      );
      if (adjusted.getTime() < slotMs - 30 * 60_000) {
        items.push({ type: 'reminder_24h', scheduledFor: adjusted });
      }
    }

    const rem2hMs = slotMs - 2 * 60 * 60 * 1000;
    if (rem2hMs > nowMs + 60_000) {
      const adjusted = adjustForQuietHours(
        new Date(rem2hMs),
        input.quietHoursStart,
        input.quietHoursEnd,
        input.timezone,
      );
      if (adjusted.getTime() < slotMs - 15 * 60_000) {
        items.push({ type: 'reminder_2h', scheduledFor: adjusted });
      }
    }
  }

  const created: Array<{
    notificationId: string;
    outboxId: string;
    type: NotificationType;
    delayMs: number;
  }> = [];

  for (const item of items) {
    const outboxId = crypto.randomUUID();
    await tx.notificationOutbox.create({
      data: {
        id: outboxId,
        appointmentId: input.appointmentId,
        clinicId: input.clinicId,
        patientId: input.patientId,
        type: item.type,
        channel,
        locale,
        payload: {
          appointmentId: input.appointmentId,
          type: item.type,
          visitDate: formatVisitDateInTimezone(input.slotStart, input.timezone),
        },
        status: 'pending',
        scheduledFor: item.scheduledFor,
      },
    });

    const notif = await tx.notification.create({
      data: {
        appointmentId: input.appointmentId,
        outboxId,
        type: item.type,
        channel,
        locale,
        status: 'pending',
        scheduledFor: item.scheduledFor,
      },
    });

    created.push({
      notificationId: notif.id,
      outboxId,
      type: item.type,
      delayMs: Math.max(0, item.scheduledFor.getTime() - nowMs),
    });
  }

  return created;
}

export async function dispatchOutboxItems(
  items: ReadonlyArray<{
    notificationId: string;
    outboxId?: string;
    appointmentId: string;
    type: NotificationType;
    delayMs: number;
  }>,
): Promise<void> {
  for (const item of items) {
    const enqueued = await enqueueNotificationJob(
      {
        notificationId: item.notificationId,
        outboxId: item.outboxId,
        appointmentId: item.appointmentId,
        type: item.type,
      },
      item.delayMs,
    );

    if (enqueued && item.outboxId) {
      await prisma.notificationOutbox
        .updateMany({
          where: { id: item.outboxId, status: 'pending' },
          data: { status: 'enqueued' },
        })
        .catch(() => undefined);
    }
  }
}

export async function createAndEnqueueBookingNotifications(appointmentId: string): Promise<void> {
  const appt = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: {
      clinic: { select: { timezone: true } },
      patient: {
        select: {
          optedOut: true,
          deletedAt: true,
          preferredLocale: true,
          quietHoursStart: true,
          quietHoursEnd: true,
        },
      },
    },
  });
  if (
    !appt ||
    (appt.status !== 'booked' && appt.status !== 'checked_in') ||
    appt.patient.optedOut ||
    appt.patient.deletedAt
  ) {
    return;
  }

  // Idempotent guard: if confirmation outbox already exists from TX, dispatch pending ones instead
  const existing = await prisma.notification.findMany({
    where: { appointmentId: appt.id, status: 'pending' },
    select: { id: true, outboxId: true, type: true, scheduledFor: true },
  });

  if (existing.length > 0) {
    await dispatchOutboxItems(
      existing.map((e) => ({
        notificationId: e.id,
        outboxId: e.outboxId ?? undefined,
        appointmentId: appt.id,
        type: e.type,
        delayMs: Math.max(0, e.scheduledFor.getTime() - Date.now()),
      })),
    );
    return;
  }

  const created = await prisma.$transaction((tx) =>
    createOutboxNotificationsTx(tx, {
      appointmentId: appt.id,
      clinicId: appt.clinicId,
      patientId: appt.patientId,
      slotStart: appt.slotStart,
      timezone: appt.clinic.timezone,
      locale: appt.patient.preferredLocale,
      quietHoursStart: appt.patient.quietHoursStart,
      quietHoursEnd: appt.patient.quietHoursEnd,
      optedOut: appt.patient.optedOut,
      deletedAt: appt.patient.deletedAt,
    }),
  );

  await dispatchOutboxItems(created.map((c) => ({ ...c, appointmentId: appt.id })));
}

export async function cancelAppointmentReminderJobs(appointmentId: string): Promise<void> {
  await removeScheduledReminders(appointmentId);
}

export async function triggerTurnNearNotification(appointmentId: string): Promise<void> {
  const existing = await prisma.notification.findFirst({
    where: { appointmentId, type: 'turn_near' },
    select: { id: true },
  });
  if (existing) return;

  const appt = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    include: {
      clinic: { select: { timezone: true } },
      patient: { select: { optedOut: true, deletedAt: true, preferredLocale: true } },
    },
  });
  if (
    !appt ||
    (appt.status !== 'booked' && appt.status !== 'checked_in') ||
    appt.patient.optedOut ||
    appt.patient.deletedAt
  ) {
    return;
  }

  const created = await prisma.$transaction((tx) =>
    createOutboxNotificationsTx(tx, {
      appointmentId: appt.id,
      clinicId: appt.clinicId,
      patientId: appt.patientId,
      slotStart: appt.slotStart,
      timezone: appt.clinic.timezone,
      locale: appt.patient.preferredLocale,
      optedOut: appt.patient.optedOut,
      deletedAt: appt.patient.deletedAt,
      types: [{ type: 'turn_near', scheduledFor: new Date() }],
    }),
  );

  await dispatchOutboxItems(created.map((c) => ({ ...c, appointmentId: appt.id })));
}

export async function triggerDelayNotices(doctorId: string, visitDate: Date): Promise<number> {
  const waiting = await prisma.appointment.findMany({
    where: {
      doctorId,
      visitDate,
      status: { in: ['booked', 'checked_in'] },
      patient: {
        optedOut: false,
        OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
      },
    },
    include: {
      clinic: { select: { timezone: true } },
      patient: { select: { optedOut: true, deletedAt: true, preferredLocale: true } },
    },
  });

  const allDispatches: Array<{
    notificationId: string;
    outboxId: string;
    appointmentId: string;
    type: NotificationType;
    delayMs: number;
  }> = [];

  await prisma.$transaction(async (tx) => {
    for (const appt of waiting) {
      const items = await createOutboxNotificationsTx(tx, {
        appointmentId: appt.id,
        clinicId: appt.clinicId,
        patientId: appt.patientId,
        slotStart: appt.slotStart,
        timezone: appt.clinic.timezone,
        locale: appt.patient.preferredLocale,
        optedOut: appt.patient.optedOut,
        deletedAt: appt.patient.deletedAt,
        types: [{ type: 'delay_notice', scheduledFor: new Date() }],
      });
      for (const item of items) {
        allDispatches.push({ ...item, appointmentId: appt.id });
      }
    }
  });

  await dispatchOutboxItems(allDispatches);
  return waiting.length;
}
