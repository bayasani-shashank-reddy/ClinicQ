import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { redis } from '../../src/config/redis.js';
import { buildDoctorDaySchedule, generateSlots } from '../../src/modules/slots/service.js';
import {
  createClinicFixture,
  createPatientUser,
  futureClinicDateStr,
  resetDatabaseAndRedis,
  toDbDate,
} from '../helpers/testDb.js';

const app = createApp();

function signTestToken(
  sub: string,
  role: 'patient' | 'receptionist' | 'admin',
  clinicId: string | null,
) {
  return jwt.sign({ sub, role, clinicId, type: 'access' }, env.JWT_ACCESS_SECRET, {
    expiresIn: '15m',
  });
}

describe('Slot generation DB integration & Booking engine', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('applies leave exceptions, custom hours, holds, idempotent booking, and cancel/reschedule cut-off', async () => {
    const fixture = await createClinicFixture('book1');
    const clinicB = await createClinicFixture('bookB');
    const p1 = await createPatientUser(1);
    const p2 = await createPatientUser(2);
    const p1Token = signTestToken(p1.id, 'patient', null);
    const p2Token = signTestToken(p2.id, 'patient', null);
    const recBToken = signTestToken(clinicB.receptionist.id, 'receptionist', clinicB.clinic.id);
    const recAToken = signTestToken(fixture.receptionist.id, 'receptionist', fixture.clinic.id);

    const dateStr = futureClinicDateStr(3);

    // Public browse endpoints work with zero PII
    const clinicsRes = await request(app).get('/clinics').expect(200);
    expect(clinicsRes.body.clinics.length).toBeGreaterThanOrEqual(2);

    const docsRes = await request(app).get(`/clinics/${fixture.clinic.id}/doctors`).expect(200);
    expect(docsRes.body.doctors[0].email).toBeUndefined();

    // Check slot generation against DB with leave and custom hours
    await prisma.scheduleException.create({
      data: { doctorId: fixture.doctor.id, date: toDbDate(dateStr), kind: 'off', note: 'Holiday' },
    });
    const leaveSlots = await generateSlots(prisma, fixture.doctor.id, dateStr);
    expect(leaveSlots).toHaveLength(0);

    await prisma.scheduleException.update({
      where: { doctorId_date: { doctorId: fixture.doctor.id, date: toDbDate(dateStr) } },
      data: { kind: 'custom_hours', startTime: '10:00', endTime: '11:00' },
    });
    const customSchedule = await buildDoctorDaySchedule(prisma, fixture.doctor.id, dateStr);
    expect(customSchedule.slots).toHaveLength(4);

    // Patient 1 holds slot 0; Patient 2 sees 409 SLOT_HELD on hold attempt
    const slot0 = customSchedule.slots[0]!.slotStart.toISOString();
    const slot1 = customSchedule.slots[1]!.slotStart.toISOString();
    await request(app)
      .post('/slots/hold')
      .set('Authorization', `Bearer ${p1Token}`)
      .send({ doctorId: fixture.doctor.id, slotStart: slot0 })
      .expect(200);

    // Optional auth on GET /doctors/:id/slots: holder sees 'available', another/anon viewer sees 'held'
    const p1Slots = await request(app)
      .get(`/doctors/${fixture.doctor.id}/slots?date=${dateStr}`)
      .set('Authorization', `Bearer ${p1Token}`)
      .expect(200);
    expect(
      p1Slots.body.slots.find((s: { slotStart: string }) => s.slotStart === slot0).status,
    ).toBe('available');

    const p2Slots = await request(app)
      .get(`/doctors/${fixture.doctor.id}/slots?date=${dateStr}`)
      .set('Authorization', `Bearer ${p2Token}`)
      .expect(200);
    expect(
      p2Slots.body.slots.find((s: { slotStart: string }) => s.slotStart === slot0).status,
    ).toBe('held');

    const anonSlots = await request(app)
      .get(`/doctors/${fixture.doctor.id}/slots?date=${dateStr}`)
      .set('Authorization', 'Bearer invalid.jwt.token')
      .expect(200);
    expect(
      anonSlots.body.slots.find((s: { slotStart: string }) => s.slotStart === slot0).status,
    ).toBe('held');

    // Release slot hold with DELETE /slots/hold and verify another patient can now see & hold it
    await request(app)
      .post('/slots/hold')
      .set('Authorization', `Bearer ${p1Token}`)
      .send({ doctorId: fixture.doctor.id, slotStart: slot1 })
      .expect(200);
    const releaseRes = await request(app)
      .delete('/slots/hold')
      .set('Authorization', `Bearer ${p1Token}`)
      .send({ doctorId: fixture.doctor.id, slotStart: slot1 })
      .expect(200);
    expect(releaseRes.body.released).toBe(true);

    const p2SlotsAfterRelease = await request(app)
      .get(`/doctors/${fixture.doctor.id}/slots?date=${dateStr}`)
      .set('Authorization', `Bearer ${p2Token}`)
      .expect(200);
    expect(
      p2SlotsAfterRelease.body.slots.find((s: { slotStart: string }) => s.slotStart === slot1)
        .status,
    ).toBe('available');

    await request(app)
      .post('/slots/hold')
      .set('Authorization', `Bearer ${p2Token}`)
      .send({ doctorId: fixture.doctor.id, slotStart: slot0 })
      .expect(409);

    // Patient 1 books with Idempotency-Key; retry returns same appointment with 200
    const book1 = await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${p1Token}`)
      .set('Idempotency-Key', 'idem-retry-1')
      .send({ doctorId: fixture.doctor.id, slotStart: slot0 });
    expect(book1.status).toBe(201);
    expect(book1.body.appointment.tokenNo).toBe(1);

    const bookReplay = await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${p1Token}`)
      .set('Idempotency-Key', 'idem-retry-1')
      .send({ doctorId: fixture.doctor.id, slotStart: slot0 });
    expect(bookReplay.status).toBe(200);
    expect(bookReplay.body.idempotentReplay).toBe(true);
    expect(bookReplay.body.appointment.id).toBe(book1.body.appointment.id);

    // Patient 1 reschedules >60m before slot -> old slot freed, new slot booked in 1 transaction
    const reschedRes = await request(app)
      .patch(`/appointments/${book1.body.appointment.id as string}/reschedule`)
      .set('Authorization', `Bearer ${p1Token}`)
      .send({ slotStart: slot1 });
    expect(reschedRes.status).toBe(200);
    expect(reschedRes.body.appointment.tokenNo).toBe(2);

    // Slot 0 is now free again for Patient 2 because partial unique index excludes status='cancelled'
    const p2Book = await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${p2Token}`)
      .set('Idempotency-Key', 'p2-slot0')
      .send({ doctorId: fixture.doctor.id, slotStart: slot0 });
    expect(p2Book.status).toBe(201);

    // Wrong-clinic receptionist cannot cancel Clinic A's appointment
    await request(app)
      .patch(`/appointments/${p2Book.body.appointment.id as string}/cancel`)
      .set('Authorization', `Bearer ${recBToken}`)
      .send({ reason: 'Cross clinic attempt' })
      .expect(403);

    // Patient cannot cancel within 60-min cut-off, while receptionist CAN
    const nearSlot = new Date(Date.now() + 20 * 60_000);
    const nearAppt = await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: p1.id,
        visitDate: toDbDate(futureClinicDateStr(0)),
        slotStart: nearSlot,
        slotEnd: new Date(nearSlot.getTime() + 15 * 60_000),
        tokenNo: 99,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'near-cutoff-test',
      },
    });

    const patientLateCancel = await request(app)
      .patch(`/appointments/${nearAppt.id}/cancel`)
      .set('Authorization', `Bearer ${p1Token}`)
      .send({});
    expect(patientLateCancel.status).toBe(409);
    expect(patientLateCancel.body.error.code).toBe('CUTOFF_EXCEEDED');

    const staffLateCancel = await request(app)
      .patch(`/appointments/${nearAppt.id}/cancel`)
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ reason: 'Patient called clinic' });
    expect(staffLateCancel.status).toBe(200);
    expect(staffLateCancel.body.appointment.status).toBe('cancelled');

    // GET /appointments/mine works
    const mine = await request(app)
      .get('/appointments/mine')
      .set('Authorization', `Bearer ${p1Token}`);
    expect(mine.status).toBe(200);
    expect(mine.body.upcoming.length).toBeGreaterThanOrEqual(1);
  });

  it('allows bookings and public reads to succeed when Redis is disconnected (fail-open)', async () => {
    const fixture = await createClinicFixture('redisdown');
    const p1 = await createPatientUser(99);
    const p1Token = signTestToken(p1.id, 'patient', null);
    const dateStr = futureClinicDateStr(5);
    const slots = await generateSlots(prisma, fixture.doctor.id, dateStr);
    const slot0 = slots[0]!.slotStart.toISOString();

    redis.disconnect();
    try {
      // Public slots endpoint and rate limiters fail open
      await request(app).get(`/doctors/${fixture.doctor.id}/slots?date=${dateStr}`).expect(200);

      // Soft hold returns degraded=true without blocking
      const holdRes = await request(app)
        .post('/slots/hold')
        .set('Authorization', `Bearer ${p1Token}`)
        .send({ doctorId: fixture.doctor.id, slotStart: slot0 });
      expect(holdRes.status).toBe(200);
      expect(holdRes.body.degraded).toBe(true);

      // Booking still succeeds via Postgres transaction + unique index
      const bookRes = await request(app)
        .post('/appointments')
        .set('Authorization', `Bearer ${p1Token}`)
        .set('Idempotency-Key', 'redis-down-book-1')
        .send({ doctorId: fixture.doctor.id, slotStart: slot0 });
      expect(bookRes.status).toBe(201);
    } finally {
      await redis.connect();
    }
  });
});
