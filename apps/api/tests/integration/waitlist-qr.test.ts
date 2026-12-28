import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { redis } from '../../src/config/redis.js';
import { signQrPassToken } from '../../src/modules/appointments/qr.js';
import { generateSlots } from '../../src/modules/slots/service.js';
import { expireWaitlistOffers } from '../../src/modules/waitlist/service.js';
import {
  createClinicFixture,
  createPatientUser,
  futureClinicDateStr,
  resetDatabaseAndRedis,
} from '../helpers/testDb.js';

const app = createApp();

function signToken(
  sub: string,
  role: 'patient' | 'receptionist' | 'admin',
  clinicId: string | null,
) {
  return jwt.sign({ sub, role, clinicId, type: 'access' }, env.JWT_ACCESS_SECRET, {
    expiresIn: '15m',
  });
}

describe('Waitlist Auto-Offers, Timed Expiry, QR Passes & QR Check-In', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('automatically offers cancelled slots to FIFO waitlist, handles expiry cascade, and issues/verifies signed QR passes', async () => {
    const fixture = await createClinicFixture('wlqr');
    const p1 = await createPatientUser(701);
    const p2 = await createPatientUser(702);
    const p3 = await createPatientUser(703);

    const p1Token = signToken(p1.id, 'patient', null);
    const p2Token = signToken(p2.id, 'patient', null);
    const p3Token = signToken(p3.id, 'patient', null);
    const recToken = signToken(fixture.receptionist.id, 'receptionist', fixture.clinic.id);

    const dateStr = futureClinicDateStr(2);
    const slots = await generateSlots(prisma, fixture.doctor.id, dateStr);
    const targetSlot = slots[0]!.slotStart.toISOString();

    // P1 books slot 0
    const bookRes = await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${p1Token}`)
      .set('Idempotency-Key', 'wl-book-1')
      .send({ doctorId: fixture.doctor.id, slotStart: targetSlot })
      .expect(201);
    const bookedId = bookRes.body.appointment.id as string;

    // Fetch QR pass & verify tampering protection on check-in
    const passRes = await request(app)
      .get(`/appointments/${bookedId}/pass`)
      .set('Authorization', `Bearer ${p1Token}`)
      .expect(200);
    expect(passRes.body.qrToken).toContain('v2.');
    expect(passRes.body.refCode).toMatch(/^CQ-/);
    expect(passRes.body.expiresAt).toBeTruthy();

    // Invalid QR signature rejected with 401
    await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${recToken}`)
      .send({ code: `${passRes.body.qrToken as string}tampered` })
      .expect(401);

    // P2 and P3 join waitlist FIFO
    const wl2 = await request(app)
      .post('/waitlist')
      .set('Authorization', `Bearer ${p2Token}`)
      .send({ doctorId: fixture.doctor.id, visitDate: dateStr })
      .expect(201);
    const wl3 = await request(app)
      .post('/waitlist')
      .set('Authorization', `Bearer ${p3Token}`)
      .send({ doctorId: fixture.doctor.id, visitDate: dateStr })
      .expect(201);

    // P1 cancels -> P2 automatically receives timed waitlist offer
    await request(app)
      .patch(`/appointments/${bookedId}/cancel`)
      .set('Authorization', `Bearer ${p1Token}`)
      .send({ reason: 'Schedule conflict' })
      .expect(200);

    const p2Waitlist = await request(app)
      .get('/waitlist/mine')
      .set('Authorization', `Bearer ${p2Token}`)
      .expect(200);
    expect(p2Waitlist.body.entries[0].status).toBe('offered');

    // Simulate P2's offer expiring -> returns 410 OFFER_EXPIRED & worker cascades offer to P3
    await prisma.appointmentWaitlist.update({
      where: { id: wl2.body.entry.id },
      data: { offerExpiresAt: new Date(Date.now() - 60_000) },
    });

    const expiredAttempt = await request(app)
      .post(`/waitlist/${wl2.body.entry.id as string}/accept`)
      .set('Authorization', `Bearer ${p2Token}`);
    expect(expiredAttempt.status).toBe(410);
    expect(expiredAttempt.body.error.code).toBe('OFFER_EXPIRED');

    // Reset P2 back to offered+lapsed to verify cascade sweep cleanly moves offer to P3
    await prisma.appointmentWaitlist.update({
      where: { id: wl2.body.entry.id },
      data: { status: 'offered', offerExpiresAt: new Date(Date.now() - 60_000) },
    });
    const sweep = await expireWaitlistOffers();
    expect(sweep.expiredCount).toBe(1);
    expect(sweep.cascadedCount).toBe(1);

    // P3 accepts timed offer -> booked atomically and checked in via QR pass!
    const acceptRes = await request(app)
      .post(`/waitlist/${wl3.body.entry.id as string}/accept`)
      .set('Authorization', `Bearer ${p3Token}`)
      .expect(201);
    const p3ApptId = acceptRes.body.appointment.id as string;

    const p3Pass = await request(app)
      .get(`/appointments/${p3ApptId}/pass`)
      .set('Authorization', `Bearer ${p3Token}`)
      .expect(200);

    const qrCheckIn = await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${recToken}`)
      .send({ code: p3Pass.body.qrToken })
      .expect(200);
    expect(qrCheckIn.body.appointment.status).toBe('checked_in');
  });

  it('validates all QR pass security/check-in failure modes and supports waitlist decline cascade', async () => {
    const clinicA = await createClinicFixture('qrsec-a');
    const clinicB = await createClinicFixture('qrsec-b');
    const p1 = await createPatientUser(711);
    const p2 = await createPatientUser(712);
    const p3 = await createPatientUser(713);

    const p1Token = signToken(p1.id, 'patient', null);
    const p2Token = signToken(p2.id, 'patient', null);
    const p3Token = signToken(p3.id, 'patient', null);
    const recAToken = signToken(clinicA.receptionist.id, 'receptionist', clinicA.clinic.id);
    const recBToken = signToken(clinicB.receptionist.id, 'receptionist', clinicB.clinic.id);

    const visitDate = futureClinicDateStr(3);
    const freeSlots = await generateSlots(prisma, clinicA.doctor.id, visitDate);
    expect(freeSlots.length).toBeGreaterThanOrEqual(3);

    const bookRes = await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${p1Token}`)
      .set('Idempotency-Key', 'qr-sec-book-1')
      .send({ doctorId: clinicA.doctor.id, slotStart: freeSlots[0]!.slotStart.toISOString() })
      .expect(201);
    const apptId = bookRes.body.appointment.id as string;

    // 1. Unauthorized patient access to another patient's QR pass
    await request(app)
      .get(`/appointments/${apptId}/pass`)
      .set('Authorization', `Bearer ${p2Token}`)
      .expect(403);

    // Patient cannot call check-in endpoint
    const passRes = await request(app)
      .get(`/appointments/${apptId}/pass`)
      .set('Authorization', `Bearer ${p1Token}`)
      .expect(200);
    const qrToken = passRes.body.qrToken as string;
    const refCode = passRes.body.refCode as string;

    await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${p1Token}`)
      .send({ code: qrToken })
      .expect(403);

    // 2. Invalid signature rejected (401 INVALID_QR_TOKEN)
    const parts = qrToken.split('.');
    const badSigToken = `${parts[0]}.${parts[1]}.${parts[2]}.${parts[3]}.${'0'.repeat(32)}`;
    const badSigRes = await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ code: badSigToken })
      .expect(401);
    expect(badSigRes.body.error.code).toBe('INVALID_QR_TOKEN');

    // 3. Modified QR payload rejected (tampered refCode fails HMAC)
    const tamperedPayloadToken = `${parts[0]}.${parts[1]}.CQ-TAMPER00.${parts[3]}.${parts[4]}`;
    const tamperedRes = await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ code: tamperedPayloadToken })
      .expect(401);
    expect(tamperedRes.body.error.code).toBe('INVALID_QR_TOKEN');

    // 4. Expired QR rejected (410 QR_EXPIRED)
    const expiredQr = signQrPassToken(apptId, refCode, new Date(Date.now() - 60_000));
    const expiredRes = await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ code: expiredQr })
      .expect(410);
    expect(expiredRes.body.error.code).toBe('QR_EXPIRED');

    // 5. Non-existent appointment ID signed properly returns 404 APPOINTMENT_NOT_FOUND
    const missingQr = signQrPassToken(
      crypto.randomUUID(),
      'CQ-MISSING1',
      new Date(Date.now() + 3600_000),
    );
    const missingRes = await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ code: missingQr })
      .expect(404);
    expect(missingRes.body.error.code).toBe('APPOINTMENT_NOT_FOUND');

    // 6. Wrong clinic receptionist blocked with 403 WRONG_CLINIC
    const wrongClinicRes = await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${recBToken}`)
      .send({ code: qrToken })
      .expect(403);
    expect(wrongClinicRes.body.error.code).toBe('WRONG_CLINIC');

    // 7. Cancelled appointment cannot be checked in via QR (409)
    const cancelApptRes = await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${p2Token}`)
      .set('Idempotency-Key', 'qr-sec-cancel-2')
      .send({ doctorId: clinicA.doctor.id, slotStart: freeSlots[1]!.slotStart.toISOString() })
      .expect(201);
    const cancelledId = cancelApptRes.body.appointment.id as string;
    const cancelledPass = await request(app)
      .get(`/appointments/${cancelledId}/pass`)
      .set('Authorization', `Bearer ${p2Token}`)
      .expect(200);
    await request(app)
      .patch(`/appointments/${cancelledId}/cancel`)
      .set('Authorization', `Bearer ${p2Token}`)
      .send({ reason: 'Cannot attend' })
      .expect(200);
    const cancelQrAttempt = await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ code: cancelledPass.body.qrToken })
      .expect(409);
    expect(cancelQrAttempt.body.error.code).toBe('INVALID_STATE_TRANSITION');

    // 8. Successful QR check-in updates status to checked_in
    const validCheckIn = await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ code: qrToken })
      .expect(200);
    expect(validCheckIn.body.appointment.status).toBe('checked_in');

    // 9. Duplicate scan / replay / already checked-in returns 409 ALREADY_CHECKED_IN
    const replayAttempt = await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ code: qrToken })
      .expect(409);
    expect(replayAttempt.body.error.code).toBe('ALREADY_CHECKED_IN');

    // 10. Waitlist decline cascades immediately to next waiting patient
    const wl2 = await request(app)
      .post('/waitlist')
      .set('Authorization', `Bearer ${p2Token}`)
      .send({ doctorId: clinicA.doctor.id, visitDate })
      .expect(201);
    const wl3 = await request(app)
      .post('/waitlist')
      .set('Authorization', `Bearer ${p3Token}`)
      .send({ doctorId: clinicA.doctor.id, visitDate })
      .expect(201);

    const p2BookSlot = await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${p2Token}`)
      .set('Idempotency-Key', 'wl-decline-slot')
      .send({ doctorId: clinicA.doctor.id, slotStart: freeSlots[2]!.slotStart.toISOString() })
      .expect(201);
    // Re-add p1 to trigger decline? Waitlist cancel frees offer:
    await request(app)
      .patch(`/appointments/${p2BookSlot.body.appointment.id as string}/cancel`)
      .set('Authorization', `Bearer ${p2Token}`)
      .send({ reason: 'Trigger FIFO offer' })
      .expect(200);

    // P2 has active offer -> declines -> P3 automatically gets offered!
    const declineRes = await request(app)
      .post(`/waitlist/${wl2.body.entry.id as string}/decline`)
      .set('Authorization', `Bearer ${p2Token}`)
      .expect(200);
    expect(declineRes.body.entry.status).toBe('cancelled');

    const wl3Check = await prisma.appointmentWaitlist.findUniqueOrThrow({
      where: { id: wl3.body.entry.id as string },
    });
    expect(wl3Check.status).toBe('offered');
  });
});
