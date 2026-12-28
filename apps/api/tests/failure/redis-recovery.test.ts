import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../../src/config/db.js';
import { redis } from '../../src/config/redis.js';
import type { MessagingProvider } from '../../src/jobs/providers/provider.interface.js';
import { closeQueues } from '../../src/jobs/queues.js';
import {
  recoverPendingNotifications,
  startRecoveryWorker,
} from '../../src/jobs/recovery.worker.js';
import { startNotificationWorkers } from '../../src/jobs/reminder.worker.js';
import { createAndEnqueueBookingNotifications } from '../../src/modules/notifications/service.js';
import {
  createClinicFixture,
  createPatientUser,
  futureClinicDateStr,
  resetDatabaseAndRedis,
  toDbDate,
} from '../helpers/testDb.js';

describe('Failure drill: Redis-outage pending notification recovery', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await closeQueues();
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('recovers valid pending notifications created during Redis outage and skips stale/terminal rows', async () => {
    const fixture = await createClinicFixture('recov1');
    const activePatient = await createPatientUser(601);
    const optedOutPatient = await prisma.user.create({
      data: {
        role: 'patient',
        name: 'Opted Out Patient',
        phone: '+919980000602',
        optedOut: true,
        consentAcceptedAt: new Date(),
      },
    });

    const futureDateStr = futureClinicDateStr(3);
    const futureSlot = new Date(Date.now() + 72 * 60 * 60_000);
    const pastSlot = new Date(Date.now() - 30 * 60_000);

    // 1. Future booked appointment whose confirmation + reminders are created while Redis is down
    const futureAppt = await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: activePatient.id,
        visitDate: toDbDate(futureDateStr),
        slotStart: futureSlot,
        slotEnd: new Date(futureSlot.getTime() + 15 * 60_000),
        tokenNo: 1,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'recov-future-1',
      },
    });

    // Simulate Redis outage during booking notification creation
    redis.disconnect();
    try {
      await createAndEnqueueBookingNotifications(futureAppt.id);
    } finally {
      await redis.connect();
    }

    // 2. Active checked-in appointment slightly past slotStart with pending turn_near (MUST still send)
    const lateAppt = await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: activePatient.id,
        visitDate: toDbDate(futureClinicDateStr(0)),
        slotStart: pastSlot,
        slotEnd: new Date(pastSlot.getTime() + 15 * 60_000),
        tokenNo: 2,
        status: 'checked_in',
        source: 'online',
        idempotencyKey: 'recov-late-active',
      },
    });
    const turnNearNotif = await prisma.notification.create({
      data: {
        appointmentId: lateAppt.id,
        type: 'turn_near',
        channel: 'whatsapp',
        status: 'pending',
        scheduledFor: new Date(Date.now() - 60_000),
      },
    });
    // Past pre-visit reminder on the past slot must be skipped
    const staleReminderNotif = await prisma.notification.create({
      data: {
        appointmentId: lateAppt.id,
        type: 'reminder_2h',
        channel: 'whatsapp',
        status: 'pending',
        scheduledFor: new Date(Date.now() - 150 * 60_000),
      },
    });

    // 3. Cancelled appointment pending notification must be skipped
    const cancelledAppt = await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: activePatient.id,
        visitDate: toDbDate(futureDateStr),
        slotStart: new Date(futureSlot.getTime() + 15 * 60_000),
        slotEnd: new Date(futureSlot.getTime() + 30 * 60_000),
        tokenNo: 3,
        status: 'cancelled',
        source: 'online',
        idempotencyKey: 'recov-cancelled-1',
      },
    });
    const cancelledNotif = await prisma.notification.create({
      data: {
        appointmentId: cancelledAppt.id,
        type: 'confirmation',
        channel: 'whatsapp',
        status: 'pending',
        scheduledFor: new Date(),
      },
    });

    // 4. Opted-out patient pending notification must be skipped
    const optedOutAppt = await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: optedOutPatient.id,
        visitDate: toDbDate(futureDateStr),
        slotStart: new Date(futureSlot.getTime() + 30 * 60_000),
        slotEnd: new Date(futureSlot.getTime() + 45 * 60_000),
        tokenNo: 4,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'recov-optout-1',
      },
    });
    const optedOutNotif = await prisma.notification.create({
      data: {
        appointmentId: optedOutAppt.id,
        type: 'confirmation',
        channel: 'whatsapp',
        status: 'pending',
        scheduledFor: new Date(),
      },
    });

    const sentTemplates: string[] = [];
    const trackingProvider: MessagingProvider = {
      name: 'mock',
      send: (_to, template) => {
        sentTemplates.push(template);
        return Promise.resolve({
          providerMessageId: `mock_recov_${sentTemplates.length}`,
          channel: 'whatsapp',
        });
      },
    };

    // Run startup recovery worker (scans & registers 60s repeatable scheduler) and re-run idempotently
    const recoveryWorker = await startRecoveryWorker();
    await recoveryWorker.waitUntilReady();
    const secondPass = await recoverPendingNotifications();
    expect(secondPass.enqueued).toBe(0);

    const notificationWorkers = startNotificationWorkers({ primaryProvider: trackingProvider });
    await notificationWorkers.waitUntilReady();

    try {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const rows = await prisma.notification.findMany({
          where: {
            appointmentId: { in: [futureAppt.id, lateAppt.id] },
            type: { in: ['confirmation', 'turn_near'] },
          },
        });
        if (rows.length === 2 && rows.every((r) => r.status === 'sent')) {
          break;
        }
        await new Promise((r) => setTimeout(r, 100));
      }

      const futureConfirmation = await prisma.notification.findFirstOrThrow({
        where: { appointmentId: futureAppt.id, type: 'confirmation' },
      });
      const futureRem24h = await prisma.notification.findFirstOrThrow({
        where: { appointmentId: futureAppt.id, type: 'reminder_24h' },
      });
      const turnNearRow = await prisma.notification.findUniqueOrThrow({
        where: { id: turnNearNotif.id },
      });
      const staleRemRow = await prisma.notification.findUniqueOrThrow({
        where: { id: staleReminderNotif.id },
      });
      const cancelledRow = await prisma.notification.findUniqueOrThrow({
        where: { id: cancelledNotif.id },
      });
      const optedOutRow = await prisma.notification.findUniqueOrThrow({
        where: { id: optedOutNotif.id },
      });

      expect(futureConfirmation.status).toBe('sent');
      expect(turnNearRow.status).toBe('sent');
      expect(futureRem24h.status).toBe('pending'); // still scheduled for future
      expect(staleRemRow.status).toBe('skipped');
      expect(cancelledRow.status).toBe('skipped');
      expect(optedOutRow.status).toBe('skipped');
      expect(sentTemplates.sort()).toEqual(['confirmation', 'turn_near']);
    } finally {
      await notificationWorkers.close();
      await recoveryWorker.close();
    }
  });
});
