import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { redis } from '../../src/config/redis.js';
import { verifyClinicAuditChain } from '../../src/utils/audit.js';
import { formatVisitDateInTimezone, toDbDate } from '../../src/utils/timezone.js';
import {
  createClinicFixture,
  createPatientUser,
  resetDatabaseAndRedis,
} from '../helpers/testDb.js';

const app = createApp();

describe('Queue Fairness, Analytics, Sessions, Services, Audit Integrity & Redis OTP Fallback', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('enforces queue fairness overrides, audit hash chain, analytics MAE/CSV, services CRUD, sessions & DB OTP fallback', async () => {
    const clinicA = await createClinicFixture('fair1');
    const clinicB = await createClinicFixture('fairB');
    const p1 = await createPatientUser(901);
    const p2 = await createPatientUser(902);

    const recToken = jwt.sign(
      {
        sub: clinicA.receptionist.id,
        role: 'receptionist',
        clinicId: clinicA.clinic.id,
        type: 'access',
      },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' },
    );
    const docToken = jwt.sign(
      { sub: clinicA.doctorUser.id, role: 'doctor', clinicId: clinicA.clinic.id, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' },
    );
    const adminToken = jwt.sign(
      { sub: clinicA.admin.id, role: 'admin', clinicId: clinicA.clinic.id, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' },
    );
    const adminBToken = jwt.sign(
      { sub: clinicB.admin.id, role: 'admin', clinicId: clinicB.clinic.id, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' },
    );

    // 1. Clinic Services CRUD & cross-clinic isolation
    const svcRes = await request(app)
      .post('/services')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Paediatric Review', durationMinutes: 20, bufferMinutes: 5 })
      .expect(201);
    await request(app)
      .patch(`/services/${svcRes.body.service.id as string}`)
      .set('Authorization', `Bearer ${adminBToken}`)
      .send({ name: 'Hijack' })
      .expect(404);

    // 2. Late arrival & priority override + queue timeline
    const todayStr = formatVisitDateInTimezone(new Date(), clinicA.clinic.timezone);
    const todayDate = toDbDate(todayStr);

    const lateSlotStart = new Date(Date.now() - 40 * 60_000); // >15m past grace
    const onTimeSlotStart = new Date(Date.now() + 30 * 60_000);

    const a1 = await prisma.appointment.create({
      data: {
        clinicId: clinicA.clinic.id,
        doctorId: clinicA.doctor.id,
        patientId: p1.id,
        visitDate: todayDate,
        slotStart: lateSlotStart,
        slotEnd: new Date(lateSlotStart.getTime() + 15 * 60_000),
        tokenNo: 1,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'fair-1',
      },
    });
    const a2 = await prisma.appointment.create({
      data: {
        clinicId: clinicA.clinic.id,
        doctorId: clinicA.doctor.id,
        patientId: p2.id,
        visitDate: todayDate,
        slotStart: onTimeSlotStart,
        slotEnd: new Date(onTimeSlotStart.getTime() + 15 * 60_000),
        tokenNo: 2,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'fair-2',
      },
    });

    const ci1 = await request(app)
      .post(`/queue/${a1.id}/check-in`)
      .set('Authorization', `Bearer ${recToken}`)
      .expect(200);
    expect(ci1.body.appointment.isLateArrival).toBe(true);

    const ci2 = await request(app)
      .post(`/queue/${a2.id}/check-in`)
      .set('Authorization', `Bearer ${recToken}`)
      .expect(200);
    expect(ci2.body.appointment.isLateArrival).toBe(false);

    // Override patient 1 back to high priority with mandatory reason
    await request(app)
      .post(`/queue/${a1.id}/override`)
      .set('Authorization', `Bearer ${recToken}`)
      .send({ queuePriority: 5, reason: 'Senior citizen accommodation' })
      .expect(200);

    // Doctor call-next picks overridden patient 1 first
    const callNext = await request(app)
      .post(`/queue/doctor/${clinicA.doctor.id}/call-next`)
      .set('Authorization', `Bearer ${docToken}`)
      .expect(200);
    expect(callNext.body.appointment.id).toBe(a1.id);

    await request(app)
      .post(`/queue/${a1.id}/complete`)
      .set('Authorization', `Bearer ${docToken}`)
      .expect(200);

    // Timeline & tamper-evident audit hash chain check
    const timelineRes = await request(app)
      .get(`/queue/doctor/${clinicA.doctor.id}/timeline`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(timelineRes.body.events.length).toBeGreaterThanOrEqual(4);

    const chain = await verifyClinicAuditChain(clinicA.clinic.id);
    expect(chain.valid).toBe(true);
    expect(chain.checkedCount).toBeGreaterThanOrEqual(4);

    // 3. Clinic Analytics & CSV Export
    const analytics = await request(app)
      .get('/analytics/clinic?days=30')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(analytics.body.summary.completedCount).toBe(1);
    expect(analytics.body.waitAccuracy.sampleCount).toBe(1);

    const csvRes = await request(app)
      .get('/analytics/clinic/export?format=csv')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(csvRes.text).toContain('WaitAccuracy,MAE (min)');

    // 4. Admin System Health Dashboard
    const healthRes = await request(app)
      .get('/admin/system-health')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(healthRes.body.postgres.status).toBe('ok');
    expect(healthRes.body.auditChain.valid).toBe(true);

    // 5. Session management & revocation
    const staffLogin = await request(app)
      .post('/auth/login')
      .send({ email: clinicA.admin.email, password: clinicA.password })
      .expect(200);
    const refreshCookies = staffLogin.headers['set-cookie'] as unknown as string[];
    const accessToken = staffLogin.body.accessToken as string;

    const sessionsRes = await request(app)
      .get('/auth/sessions')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    expect(sessionsRes.body.sessions.length).toBeGreaterThanOrEqual(1);

    await request(app)
      .delete(`/auth/sessions/${sessionsRes.body.sessions[0].id as string}`)
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);

    await request(app).post('/auth/refresh').set('Cookie', refreshCookies).expect(401);

    // 6. Patient DPDP Export & Data Correction
    const p1Token = jwt.sign(
      { sub: p1.id, role: 'patient', clinicId: null, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' },
    );
    await request(app)
      .patch('/auth/me')
      .set('Authorization', `Bearer ${p1Token}`)
      .send({ name: 'Updated Patient Name', quietHoursStart: '22:00', quietHoursEnd: '07:00' })
      .expect(200);

    const exportRes = await request(app)
      .get('/auth/me/export')
      .set('Authorization', `Bearer ${p1Token}`)
      .expect(200);
    expect(exportRes.body.profile.name).toBe('Updated Patient Name');
    expect(exportRes.body.appointments.length).toBeGreaterThanOrEqual(1);

    // 7. PostgreSQL OTP Fallback when Redis is down
    redis.disconnect();
    try {
      const otpPhone = '+919876599900';
      await request(app).post('/auth/otp/request').send({ phone: otpPhone }).expect(200);
      const dbOtp = await prisma.otpChallenge.findUnique({ where: { phone: otpPhone } });
      expect(dbOtp).toBeTruthy();
    } finally {
      await redis.connect();
    }
  });
});
