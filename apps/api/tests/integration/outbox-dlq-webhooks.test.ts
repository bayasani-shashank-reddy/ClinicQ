import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { redis } from '../../src/config/redis.js';
import { closeQueues, getQueues } from '../../src/jobs/queues.js';
import { processNotificationJob } from '../../src/jobs/reminder.worker.js';
import type { MessagingProvider } from '../../src/jobs/providers/provider.interface.js';
import {
  createClinicFixture,
  createPatientUser,
  futureClinicDateStr,
  resetDatabaseAndRedis,
  toDbDate,
} from '../helpers/testDb.js';

const app = createApp();

describe('Transactional Outbox, DLQ Replay & Duplicate Webhook Deduplication', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await closeQueues();
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('deduplicates repeated WhatsApp & SMS webhook deliveries via webhook_events inbox', async () => {
    const fixture = await createClinicFixture('whdup');
    const patient = await createPatientUser(601);
    const slotStart = new Date(Date.now() + 2 * 60 * 60_000);

    const appt = await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: patient.id,
        visitDate: toDbDate(futureClinicDateStr(1)),
        slotStart,
        slotEnd: new Date(slotStart.getTime() + 15 * 60_000),
        tokenNo: 1,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'whdup-1',
      },
    });

    await prisma.notification.create({
      data: {
        appointmentId: appt.id,
        type: 'confirmation',
        channel: 'whatsapp',
        status: 'sent',
        providerMsgId: 'wa_msg_dup_1',
        scheduledFor: new Date(),
      },
    });

    const payload = {
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [{ id: 'wa_msg_dup_1', status: 'delivered' }],
              },
            },
          ],
        },
      ],
    };
    const prevSecret = env.WHATSAPP_APP_SECRET;
    env.WHATSAPP_APP_SECRET = 'test_whatsapp_webhook_secret';
    try {
      const raw = JSON.stringify(payload);
      const sig = `sha256=${crypto.createHmac('sha256', env.WHATSAPP_APP_SECRET).update(raw).digest('hex')}`;

      const first = await request(app)
        .post('/webhooks/whatsapp')
        .set('X-Hub-Signature-256', sig)
        .set('Content-Type', 'application/json')
        .send(raw)
        .expect(200);
      expect(first.body.updatedStatuses).toBe(1);
      expect(first.body.deduplicated).toBeUndefined();

      const second = await request(app)
        .post('/webhooks/whatsapp')
        .set('X-Hub-Signature-256', sig)
        .set('Content-Type', 'application/json')
        .send(raw)
        .expect(200);
      expect(second.body.updatedStatuses).toBe(0);
      expect(second.body.deduplicated).toBe(true);
    } finally {
      env.WHATSAPP_APP_SECRET = prevSecret;
    }
  });

  it('moves exhausted jobs to clinicq-dlq and supports admin DLQ inspection & retry', async () => {
    const fixture = await createClinicFixture('dlq1');
    const patient = await createPatientUser(602);
    const adminToken = jwt.sign(
      { sub: fixture.admin.id, role: 'admin', clinicId: fixture.clinic.id, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' },
    );

    const slotStart = new Date(Date.now() + 3 * 60 * 60_000);
    const appt = await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: patient.id,
        visitDate: toDbDate(futureClinicDateStr(1)),
        slotStart,
        slotEnd: new Date(slotStart.getTime() + 15 * 60_000),
        tokenNo: 1,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'dlq-appt-1',
      },
    });

    const outbox = await prisma.notificationOutbox.create({
      data: {
        appointmentId: appt.id,
        clinicId: fixture.clinic.id,
        patientId: patient.id,
        type: 'confirmation',
        channel: 'whatsapp',
        payload: {},
        status: 'enqueued',
        scheduledFor: new Date(),
      },
    });

    const notif = await prisma.notification.create({
      data: {
        appointmentId: appt.id,
        outboxId: outbox.id,
        type: 'confirmation',
        channel: 'whatsapp',
        status: 'pending',
        scheduledFor: new Date(),
      },
    });

    const failingProvider: MessagingProvider = {
      name: 'whatsapp',
      send: () => Promise.reject(new Error('Provider offline')),
    };
    const failingSms: MessagingProvider = {
      name: 'sms',
      send: () => Promise.reject(new Error('SMS gateway 503')),
    };

    await expect(
      processNotificationJob(
        {
          data: {
            notificationId: notif.id,
            outboxId: outbox.id,
            appointmentId: appt.id,
            type: 'confirmation',
          },
          attemptsMade: 4,
          opts: { attempts: 5 },
        },
        { primaryProvider: failingProvider, smsFallbackProvider: failingSms },
      ),
    ).rejects.toThrow('SMS gateway 503');

    const { dlqQueue } = getQueues();
    const dlqJob = await dlqQueue.getJob(`dlq__${notif.id}`);
    expect(dlqJob).toBeTruthy();

    const dlqList = await request(app)
      .get('/notifications/dlq')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(dlqList.body.dlq).toHaveLength(1);
    expect(dlqList.body.dlq[0].id).toBe(outbox.id);

    const retryRes = await request(app)
      .post(`/notifications/dlq/${outbox.id}/retry`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(retryRes.body.retried).toBe(true);
  });
});
