import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { redis } from '../../src/config/redis.js';
import { formatVisitDateInTimezone, toDbDate } from '../../src/utils/timezone.js';
import {
  createClinicFixture,
  createPatientUser,
  resetDatabaseAndRedis,
} from '../helpers/testDb.js';

const app = createApp();

function signToken(
  sub: string,
  role: 'patient' | 'doctor' | 'receptionist' | 'admin',
  clinicId: string | null,
) {
  return jwt.sign({ sub, role, clinicId, type: 'access' }, env.JWT_ACCESS_SECRET, {
    expiresIn: '15m',
  });
}

describe('Queue engine, walk-ins, role rules, clinic isolation & hardening endpoints', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('runs check-in, call-next, complete, no-show, pause/resume, walk-in overflow, and public board', async () => {
    const clinicA = await createClinicFixture('queueA');
    const clinicB = await createClinicFixture('queueB');
    const p1 = await createPatientUser(101);
    const p2 = await createPatientUser(102);
    const p3 = await createPatientUser(103);

    const p1Token = signToken(p1.id, 'patient', null);
    const recToken = signToken(clinicA.receptionist.id, 'receptionist', clinicA.clinic.id);
    const docToken = signToken(clinicA.doctorUser.id, 'doctor', clinicA.clinic.id);
    const adminToken = signToken(clinicA.admin.id, 'admin', clinicA.clinic.id);
    const recBToken = signToken(clinicB.receptionist.id, 'receptionist', clinicB.clinic.id);

    const todayStr = formatVisitDateInTimezone(new Date(), clinicA.clinic.timezone);
    const todayDate = toDbDate(todayStr);

    // Create 3 today appointments directly (booked) so test works at any hour of the day
    const baseMs = Date.now() + 2 * 60 * 60_000;
    const appts = await Promise.all(
      [p1, p2, p3].map((p, idx) =>
        prisma.appointment.create({
          data: {
            clinicId: clinicA.clinic.id,
            doctorId: clinicA.doctor.id,
            patientId: p.id,
            visitDate: todayDate,
            slotStart: new Date(baseMs + idx * 15 * 60_000),
            slotEnd: new Date(baseMs + (idx + 1) * 15 * 60_000),
            tokenNo: idx + 1,
            status: 'booked',
            source: 'online',
            idempotencyKey: `q-${idx + 1}`,
          },
        }),
      ),
    );

    // Check-in requires receptionist/admin (patient/doctor forbidden)
    await request(app)
      .post(`/queue/${appts[0]!.id}/check-in`)
      .set('Authorization', `Bearer ${docToken}`)
      .expect(403);

    // Wrong clinic receptionist gets 404
    await request(app)
      .post(`/queue/${appts[0]!.id}/check-in`)
      .set('Authorization', `Bearer ${recBToken}`)
      .expect(404);

    // Staff today queue snapshot and clinic isolation
    const todayQueueRes = await request(app)
      .get(`/queue/doctor/${clinicA.doctor.id}/today`)
      .set('Authorization', `Bearer ${recToken}`)
      .expect(200);
    expect(todayQueueRes.body.doctorId).toBe(clinicA.doctor.id);
    expect(todayQueueRes.body.groups.waiting).toHaveLength(3);

    await request(app)
      .get(`/queue/doctor/${clinicA.doctor.id}/today`)
      .set('Authorization', `Bearer ${recBToken}`)
      .expect(404);

    // Walk-in preview works before day is marked off
    const previewRes = await request(app)
      .get(`/walk-ins/preview?doctorId=${clinicA.doctor.id}`)
      .set('Authorization', `Bearer ${recToken}`)
      .expect(200);
    expect(previewRes.body.doctorId).toBe(clinicA.doctor.id);
    expect(previewRes.body.tokenNo).toBeGreaterThan(0);

    // Check in patient 1 (receptionist) and patient 2 (admin inherits receptionist rights)
    await request(app)
      .post(`/queue/${appts[0]!.id}/check-in`)
      .set('Authorization', `Bearer ${recToken}`)
      .expect(200);
    await request(app)
      .post(`/queue/${appts[1]!.id}/check-in`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    // Patient 2 checks GET /queue/mine (1 patient ahead -> token 1)
    const mineBefore = await request(app)
      .get('/queue/mine')
      .set('Authorization', `Bearer ${p2TokenFor(p2.id)}`)
      .expect(200);
    expect(mineBefore.body.yourToken).toBe(2);
    expect(mineBefore.body.patientsAhead).toBe(1);
    expect(mineBefore.body.waitEstimate.minMinutes).toBeGreaterThan(0);

    // Pause queue blocks call-next with 409 QUEUE_PAUSED
    await request(app)
      .post(`/queue/doctor/${clinicA.doctor.id}/pause`)
      .set('Authorization', `Bearer ${recToken}`)
      .send({ delayMinutes: 15, notifyPatients: true })
      .expect(200);

    await request(app)
      .post(`/queue/doctor/${clinicA.doctor.id}/call-next`)
      .set('Authorization', `Bearer ${docToken}`)
      .expect(409);

    await request(app)
      .post(`/queue/doctor/${clinicA.doctor.id}/resume`)
      .set('Authorization', `Bearer ${docToken}`)
      .expect(200);

    // Call next moves token 1 into consultation
    const call1 = await request(app)
      .post(`/queue/doctor/${clinicA.doctor.id}/call-next`)
      .set('Authorization', `Bearer ${docToken}`)
      .expect(200);
    expect(call1.body.appointment.id).toBe(appts[0]!.id);
    expect(call1.body.appointment.status).toBe('in_consultation');

    // in_consultation -> no_show is illegal (409) per Rule 4 + Decision #2
    await request(app)
      .post(`/queue/${appts[0]!.id}/no-show`)
      .set('Authorization', `Bearer ${docToken}`)
      .expect(409);

    // checked_in -> no_show IS allowed (patient 2)
    await request(app)
      .post(`/queue/${appts[1]!.id}/no-show`)
      .set('Authorization', `Bearer ${docToken}`)
      .expect(200);

    // Complete patient 1
    await request(app)
      .post(`/queue/${appts[0]!.id}/complete`)
      .set('Authorization', `Bearer ${docToken}`)
      .expect(200);

    // Patient 3 (booked) can also become no_show
    await request(app)
      .post(`/queue/${appts[2]!.id}/no-show`)
      .set('Authorization', `Bearer ${recToken}`)
      .expect(200);

    // Mark today off via exception so normal schedule has 0 free slots -> walk-in creates overflow token
    await prisma.scheduleException.create({
      data: {
        doctorId: clinicA.doctor.id,
        date: todayDate,
        kind: 'off',
        note: 'Emergency walk-ins only',
      },
    });
    const overflowPreview = await request(app)
      .get(`/walk-ins/preview?doctorId=${clinicA.doctor.id}`)
      .set('Authorization', `Bearer ${recToken}`)
      .expect(200);
    expect(overflowPreview.body.isOverflow).toBe(true);
    expect(overflowPreview.body.tokenNo).toBe(4);

    const walkInRes = await request(app)
      .post('/walk-ins')
      .set('Authorization', `Bearer ${recToken}`)
      .send({
        doctorId: clinicA.doctor.id,
        name: 'Walk-in Mahesh',
        phone: '+919849012345',
      })
      .expect(201);
    expect(walkInRes.body.isOverflow).toBe(true);
    expect(walkInRes.body.appointment.tokenNo).toBe(4);
    expect(walkInRes.body.appointment.status).toBe('checked_in');

    // Public waiting-room board contains token numbers and doctor names ONLY, never patient names
    const boardRes = await request(app).get(`/board/${clinicA.clinic.slug}`).expect(200);
    const boardJson = JSON.stringify(boardRes.body);
    expect(boardRes.body.doctors[0].nowServingToken).toBe(1);
    expect(boardJson).not.toContain('Patient 101');
    expect(boardJson).not.toContain('Walk-in Mahesh');
    expect(boardJson).not.toContain('+919849012345');

    // Verify staff audit logs were written
    const audits = await prisma.auditLog.findMany({ where: { clinicId: clinicA.clinic.id } });
    expect(audits.length).toBeGreaterThanOrEqual(6);

    // Patient GET /queue/mine returns error if checking someone else's appointmentId
    await request(app)
      .get(`/queue/mine?appointmentId=${appts[1]!.id}`)
      .set('Authorization', `Bearer ${p1Token}`)
      .expect(404);

    // Hardening endpoints: /health, /ready, /openapi.json, /docs
    await request(app).get('/health').expect(200);
    const readyOk = await request(app).get('/ready').expect(200);
    expect(readyOk.body).toEqual({ status: 'ready', postgres: 'ok', redis: 'ok' });

    const pingSpy = vi.spyOn(redis, 'ping').mockRejectedValueOnce(new Error('Redis timeout'));
    const readyDegraded = await request(app).get('/ready').expect(200);
    expect(readyDegraded.body).toEqual({ status: 'ready', postgres: 'ok', redis: 'degraded' });
    pingSpy.mockRestore();

    const specRes = await request(app).get('/openapi.json').expect(200);
    expect(specRes.body.paths['/auth/logout']).toBeDefined();
    expect(specRes.body.paths['/doctors']).toBeDefined();
    expect(specRes.body.paths['/doctors/{id}/schedule']).toBeDefined();
    expect(specRes.body.paths['/doctors/{id}/exceptions']).toBeDefined();
    expect(specRes.body.paths['/walk-ins/preview']).toBeDefined();
    expect(specRes.body.paths['/webhooks/whatsapp'].get).toBeDefined();
    await request(app).get('/docs/').expect(200);
  });
});

function p2TokenFor(patientId: string) {
  return jwt.sign(
    { sub: patientId, role: 'patient', clinicId: null, type: 'access' },
    env.JWT_ACCESS_SECRET,
    { expiresIn: '15m' },
  );
}
