import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '../../src/config/db.js';
import { redis } from '../../src/config/redis.js';
import type { MessagingProvider } from '../../src/jobs/providers/provider.interface.js';
import { processNotificationJob } from '../../src/jobs/reminder.worker.js';
import {
  createClinicFixture,
  createPatientUser,
  futureClinicDateStr,
  resetDatabaseAndRedis,
  toDbDate,
} from '../helpers/testDb.js';

describe('Failure drill: WhatsApp failure triggers SMS fallback', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('falls back to SMS on final WhatsApp retry failure and records attempt + channel in DB', async () => {
    const fixture = await createClinicFixture('fb1');
    const patient = await createPatientUser(401);
    const dateStr = futureClinicDateStr(2);
    const slotStart = new Date(Date.now() + 24 * 60 * 60_000);

    const appt = await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: patient.id,
        visitDate: toDbDate(dateStr),
        slotStart,
        slotEnd: new Date(slotStart.getTime() + 15 * 60_000),
        tokenNo: 1,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'fb-appt-1',
      },
    });

    const notif = await prisma.notification.create({
      data: {
        appointmentId: appt.id,
        type: 'reminder_24h',
        channel: 'whatsapp',
        status: 'pending',
        scheduledFor: new Date(),
      },
    });

    const failingWhatsApp: MessagingProvider = {
      name: 'whatsapp',
      send: () => Promise.reject(new Error('Meta Graph API 503')),
    };

    const smsCalls: Array<{ to: string; template: string }> = [];
    const workingSms: MessagingProvider = {
      name: 'sms',
      send: (to, template) => {
        smsCalls.push({ to, template });
        return Promise.resolve({ providerMessageId: 'msg91_fallback_ok', channel: 'sms' });
      },
    };

    // Attempt 1 fails and stays pending
    await expect(
      processNotificationJob(
        {
          data: { notificationId: notif.id, appointmentId: appt.id, type: 'reminder_24h' },
          attemptsMade: 0,
          opts: { attempts: 5 },
        },
        { primaryProvider: failingWhatsApp, smsFallbackProvider: workingSms },
      ),
    ).rejects.toThrow(/Meta Graph API 503/);

    const afterAttempt1 = await prisma.notification.findUniqueOrThrow({ where: { id: notif.id } });
    expect(afterAttempt1.attempts).toBe(1);
    expect(afterAttempt1.status).toBe('retry_scheduled');

    // Final attempt (attempt 5) falls back to SMS automatically
    const outcome = await processNotificationJob(
      {
        data: { notificationId: notif.id, appointmentId: appt.id, type: 'reminder_24h' },
        attemptsMade: 4,
        opts: { attempts: 5 },
      },
      { primaryProvider: failingWhatsApp, smsFallbackProvider: workingSms },
    );

    expect(outcome.outcome).toBe('fallback_sms');
    expect(smsCalls).toHaveLength(1);
    expect(smsCalls[0]!.to).toBe(patient.phone);

    const finalRow = await prisma.notification.findUniqueOrThrow({ where: { id: notif.id } });
    expect(finalRow.channel).toBe('sms');
    expect(finalRow.status).toBe('sent');
    expect(finalRow.providerMsgId).toBe('msg91_fallback_ok');
    expect(finalRow.attempts).toBe(2);
  });
});
