import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../../src/config/db.js';
import { redis } from '../../src/config/redis.js';
import { recomputeDoctorAverages } from '../../src/jobs/nightlyAvg.worker.js';
import type { MessagingProvider } from '../../src/jobs/providers/provider.interface.js';
import { closeQueues, enqueueNotificationJob } from '../../src/jobs/queues.js';
import { startNotificationWorkers } from '../../src/jobs/reminder.worker.js';
import {
  createClinicFixture,
  createPatientUser,
  futureClinicDateStr,
  resetDatabaseAndRedis,
  toDbDate,
} from '../helpers/testDb.js';

describe('Failure drill: Worker restart without duplicate or lost reminders & nightly average job', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await closeQueues();
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('delivers deterministic reminder exactly once across worker shutdown and restart', async () => {
    const fixture = await createClinicFixture('wr1');
    const patient = await createPatientUser(501);
    const dateStr = futureClinicDateStr(2);
    const slotStart = new Date(Date.now() + 2 * 60 * 60_000);

    const appt = await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: patient.id,
        visitDate: toDbDate(dateStr),
        slotStart,
        slotEnd: new Date(slotStart.getTime() + 15 * 60_000),
        tokenNo: 2,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'wr-appt-1',
      },
    });

    const notif = await prisma.notification.create({
      data: {
        appointmentId: appt.id,
        type: 'reminder_2h',
        channel: 'whatsapp',
        status: 'pending',
        scheduledFor: new Date(Date.now() + 300),
      },
    });

    let sendCount = 0;
    const countingProvider: MessagingProvider = {
      name: 'mock',
      send: () => {
        sendCount += 1;
        return Promise.resolve({ providerMessageId: `mock_${sendCount}`, channel: 'whatsapp' });
      },
    };

    // Enqueue delayed job, then simulate restarting the worker before & after delivery
    await enqueueNotificationJob(
      { notificationId: notif.id, appointmentId: appt.id, type: 'reminder_2h' },
      350,
    );

    const worker1 = startNotificationWorkers({ primaryProvider: countingProvider });
    await worker1.close();

    // Re-enqueue duplicate with same deterministic jobId; BullMQ deduplicates and Worker #2 sends once
    await enqueueNotificationJob(
      { notificationId: notif.id, appointmentId: appt.id, type: 'reminder_2h' },
      50,
    );

    const worker2 = startNotificationWorkers({ primaryProvider: countingProvider });
    try {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const row = await prisma.notification.findUniqueOrThrow({ where: { id: notif.id } });
        if (row.status === 'sent') break;
        await new Promise((r) => setTimeout(r, 100));
      }

      const finalRow = await prisma.notification.findUniqueOrThrow({ where: { id: notif.id } });
      expect(finalRow.status).toBe('sent');
      expect(sendCount).toBe(1);
    } finally {
      await worker2.close();
    }
  });

  it('recomputes doctor avgConsultMinutes from recent completed consultations', async () => {
    const fixture = await createClinicFixture('nightly1');
    const patient = await createPatientUser(502);
    const end = new Date();
    const start = new Date(end.getTime() - 18 * 60_000);

    await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: patient.id,
        visitDate: toDbDate(futureClinicDateStr(0)),
        slotStart: start,
        slotEnd: end,
        tokenNo: 1,
        status: 'completed',
        source: 'online',
        consultStartedAt: start,
        consultEndedAt: end,
        idempotencyKey: 'nightly-comp-1',
      },
    });

    const updated = await recomputeDoctorAverages();
    expect(updated).toBe(1);

    const doc = await prisma.doctor.findUniqueOrThrow({ where: { id: fixture.doctor.id } });
    expect(doc.avgConsultMinutes).toBe(18);
  });
});
