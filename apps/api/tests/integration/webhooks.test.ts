import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { redis } from '../../src/config/redis.js';
import { processNotificationJob } from '../../src/jobs/reminder.worker.js';
import {
  createClinicFixture,
  createPatientUser,
  futureClinicDateStr,
  resetDatabaseAndRedis,
  toDbDate,
} from '../helpers/testDb.js';

const app = createApp();

describe('Messaging webhooks, X-Hub-Signature-256 / SMS guard & STOP opt-out', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
    env.WHATSAPP_APP_SECRET = 'test_meta_app_secret_123456';
    env.WHATSAPP_VERIFY_TOKEN = 'test_verify_token';
    env.SMS_WEBHOOK_SECRET = undefined;
  });

  afterAll(async () => {
    env.SMS_WEBHOOK_SECRET = undefined;
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('rejects bad HMAC signatures, updates delivery status, and stops messaging opted-out users', async () => {
    const fixture = await createClinicFixture('wh1');
    const patient = await createPatientUser(301);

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
        tokenNo: 3,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'wh-appt-1',
      },
    });

    const notif = await prisma.notification.create({
      data: {
        appointmentId: appt.id,
        type: 'confirmation',
        channel: 'whatsapp',
        status: 'sent',
        providerMsgId: 'wamid.test123',
        scheduledFor: new Date(),
      },
    });

    // Verification GET challenge
    const challengeRes = await request(app)
      .get(
        '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=test_verify_token&hub.challenge=9999',
      )
      .expect(200);
    expect(challengeRes.text).toBe('9999');

    const payload = {
      entry: [
        {
          changes: [
            {
              value: {
                statuses: [{ id: 'wamid.test123', status: 'delivered' }],
                messages: [{ from: patient.phone.replace('+', ''), text: { body: 'STOP' } }],
              },
            },
          ],
        },
      ],
    };
    const rawStr = JSON.stringify(payload);
    const validSig =
      'sha256=' +
      crypto.createHmac('sha256', env.WHATSAPP_APP_SECRET!).update(rawStr).digest('hex');

    // Invalid signature must be rejected
    await request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', 'sha256=deadbeef')
      .send(rawStr)
      .expect(401);

    // Valid signature updates status to delivered and marks user opted_out
    const okRes = await request(app)
      .post('/webhooks/whatsapp')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', validSig)
      .send(rawStr)
      .expect(200);
    expect(okRes.body.updatedStatuses).toBe(1);
    expect(okRes.body.optedOutCount).toBe(1);

    const updatedNotif = await prisma.notification.findUniqueOrThrow({ where: { id: notif.id } });
    expect(updatedNotif.status).toBe('delivered');

    // Subsequent reminder job for opted-out user must be skipped
    const pendingReminder = await prisma.notification.create({
      data: {
        appointmentId: appt.id,
        type: 'reminder_2h',
        channel: 'whatsapp',
        status: 'pending',
        scheduledFor: new Date(),
      },
    });
    const workerOutcome = await processNotificationJob({
      data: { notificationId: pendingReminder.id, appointmentId: appt.id, type: 'reminder_2h' },
      attemptsMade: 0,
      opts: { attempts: 5 },
    });
    expect(workerOutcome.outcome).toBe('skipped');
  });

  it('guards POST /webhooks/sms when SMS_WEBHOOK_SECRET is configured and handles delivery + STOP', async () => {
    const fixture = await createClinicFixture('whsms');
    const patient = await createPatientUser(302);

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
        tokenNo: 4,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'wh-sms-appt-1',
      },
    });

    const smsNotif = await prisma.notification.create({
      data: {
        appointmentId: appt.id,
        type: 'confirmation',
        channel: 'sms',
        status: 'sent',
        providerMsgId: 'msg91_req_001',
        scheduledFor: new Date(),
      },
    });

    env.SMS_WEBHOOK_SECRET = 'sms_secret_guard_123';

    const body = {
      requestId: 'msg91_req_001',
      status: 'delivered',
      mobile: patient.phone,
      body: 'STOP',
    };
    const rawBody = JSON.stringify(body);
    const validHmac =
      'sha256=' + crypto.createHmac('sha256', env.SMS_WEBHOOK_SECRET).update(rawBody).digest('hex');

    // Missing or wrong secret/signature rejected with 401
    await request(app)
      .post('/webhooks/sms')
      .set('Content-Type', 'application/json')
      .send(rawBody)
      .expect(401);

    await request(app)
      .post('/webhooks/sms')
      .set('Content-Type', 'application/json')
      .set('x-webhook-secret', 'wrong_secret')
      .send(rawBody)
      .expect(401);

    await request(app)
      .post('/webhooks/sms')
      .set('Content-Type', 'application/json')
      .set('x-clinicq-signature', 'sha256=deadbeef')
      .send(rawBody)
      .expect(401);

    // Valid x-webhook-secret succeeds
    const secretOk = await request(app)
      .post('/webhooks/sms')
      .set('Content-Type', 'application/json')
      .set('x-webhook-secret', env.SMS_WEBHOOK_SECRET)
      .send(rawBody)
      .expect(200);
    expect(secretOk.body).toEqual({ updatedStatuses: 1, optedOutCount: 1 });

    const updatedSmsNotif = await prisma.notification.findUniqueOrThrow({
      where: { id: smsNotif.id },
    });
    expect(updatedSmsNotif.status).toBe('delivered');
    const updatedPatient = await prisma.user.findUniqueOrThrow({ where: { id: patient.id } });
    expect(updatedPatient.optedOut).toBe(true);

    const smsNotif2 = await prisma.notification.create({
      data: {
        appointmentId: appt.id,
        type: 'reminder_2h',
        channel: 'sms',
        status: 'sent',
        providerMsgId: 'msg91_req_002',
        scheduledFor: new Date(),
      },
    });

    // Valid x-clinicq-signature also succeeds for distinct event
    const sigPayloadStr = JSON.stringify({
      requestId: 'msg91_req_002',
      status: 'delivered',
    });
    const sigHmac =
      'sha256=' +
      crypto.createHmac('sha256', env.SMS_WEBHOOK_SECRET).update(sigPayloadStr).digest('hex');
    const sigOk = await request(app)
      .post('/webhooks/sms')
      .set('Content-Type', 'application/json')
      .set('x-clinicq-signature', sigHmac)
      .send(sigPayloadStr)
      .expect(200);
    expect(sigOk.body.updatedStatuses).toBe(1);
    const updatedSmsNotif2 = await prisma.notification.findUniqueOrThrow({
      where: { id: smsNotif2.id },
    });
    expect(updatedSmsNotif2.status).toBe('delivered');
    void validHmac;
  });
});
