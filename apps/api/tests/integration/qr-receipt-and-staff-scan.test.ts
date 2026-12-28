import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { redis } from '../../src/config/redis.js';
import { buildQrPassUrl, signQrPassToken } from '../../src/modules/appointments/qr.js';
import {
  createClinicFixture,
  createPatientUser,
  futureClinicDateStr,
  resetDatabaseAndRedis,
} from '../helpers/testDb.js';

const app = createApp();

function signToken(
  sub: string,
  role: 'patient' | 'doctor' | 'receptionist' | 'admin',
  clinicId: string | null,
): string {
  return jwt.sign({ sub, role, clinicId, permissions: {}, type: 'access' }, env.JWT_ACCESS_SECRET, {
    expiresIn: '15m',
  });
}

describe('QR Receipt URL (/pass#token), Staff Scanning, Ownership & Demo Config', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('generates /pass#<token> QR URLs, verifies public masked receipts, and handles tampered/expired/cancelled/completed states', async () => {
    const fixture = await createClinicFixture('qrrec1');
    const patient = await createPatientUser(31);
    await prisma.user.update({
      where: { id: patient.id },
      data: { name: 'Aarav Kumar', phone: '+919876543210' },
    });
    const service = await prisma.clinicService.create({
      data: {
        clinicId: fixture.clinic.id,
        name: 'General OPD Consultation',
        durationMinutes: 15,
      },
    });
    const pToken = signToken(patient.id, 'patient', null);

    const targetDate = futureClinicDateStr(2);
    const slotsRes = await request(app).get(
      `/doctors/${fixture.doctor.id}/slots?date=${targetDate}`,
    );
    const slot = slotsRes.body.slots.find((s: { status: string }) => s.status === 'available');

    const bookRes = await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${pToken}`)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ doctorId: fixture.doctor.id, slotStart: slot.slotStart, serviceId: service.id });
    expect(bookRes.status).toBe(201);
    const apptId = bookRes.body.appointment.id as string;
    const refCode = bookRes.body.appointment.refCode as string;

    const passRes = await request(app)
      .get(`/appointments/${apptId}/pass`)
      .set('Authorization', `Bearer ${pToken}`);
    expect(passRes.status).toBe(200);
    expect(passRes.body.qrUrl).toContain('/pass#');
    const qrUrl = passRes.body.qrUrl as string;
    const qrToken = passRes.body.qrToken as string;

    // 1. Valid public receipt via full QR URL (phone camera link!)
    const receiptRes = await request(app).post('/appointments/receipt').send({ token: qrUrl });
    expect(receiptRes.status).toBe(200);
    expect(receiptRes.body.receipt.refCode).toBe(refCode);
    expect(receiptRes.body.receipt.clinic.name).toBe(fixture.clinic.name);
    expect(receiptRes.body.receipt.doctor.name).toBe(fixture.doctorUser.name);
    expect(receiptRes.body.receipt.service.name).toBe('General OPD Consultation');
    expect(receiptRes.body.receipt.patient.maskedName).not.toBe('Aarav Kumar');
    expect(receiptRes.body.receipt.patient.maskedPhone).not.toBe('+919876543210');
    expect(receiptRes.body.receipt.patient.maskedPhone).toContain('3210');

    // 2. Tampered signature -> 401
    const tampered = `${qrToken.slice(0, -1)}${qrToken.endsWith('0') ? '1' : '0'}`;
    const tampRes = await request(app).post('/appointments/receipt').send({ token: tampered });
    expect(tampRes.status).toBe(401);
    expect(tampRes.body.error.code).toBe('INVALID_QR_TOKEN');

    // 3. Expired token -> 410
    const expiredToken = signQrPassToken(apptId, refCode, new Date(Date.now() - 60_000));
    const expRes = await request(app)
      .post('/appointments/receipt')
      .send({ token: buildQrPassUrl(expiredToken) });
    expect(expRes.status).toBe(410);
    expect(expRes.body.error.code).toBe('QR_EXPIRED');

    // 4. Completed status reflected cleanly
    await prisma.appointment.update({ where: { id: apptId }, data: { status: 'completed' } });
    const compRes = await request(app).post('/appointments/receipt').send({ token: qrToken });
    expect(compRes.status).toBe(200);
    expect(compRes.body.receipt.status).toBe('completed');

    // 5. Cancelled status reflected cleanly
    await prisma.appointment.update({ where: { id: apptId }, data: { status: 'cancelled' } });
    const cancRes = await request(app).post('/appointments/receipt').send({ token: qrToken });
    expect(cancRes.status).toBe(200);
    expect(cancRes.body.receipt.status).toBe('cancelled');
  });

  it('enforces staff scanning with new URLs, old tokens, ref codes, doctor ownership, clinic isolation, and double check-in guard', async () => {
    const clinicA = await createClinicFixture('scanA');
    const clinicB = await createClinicFixture('scanB');
    const pwHash = await bcrypt.hash('Password@123', 10);
    const otherDocUser = await prisma.user.create({
      data: {
        role: 'doctor',
        name: 'Dr. Other Doctor',
        phone: '+919300009999',
        email: 'otherdoc@scan.test',
        passwordHash: pwHash,
        clinicId: clinicA.clinic.id,
        consentAcceptedAt: new Date(),
      },
    });
    await prisma.doctor.create({
      data: {
        clinicId: clinicA.clinic.id,
        userId: otherDocUser.id,
        specialization: 'Dentist',
        slotMinutes: 15,
        avgConsultMinutes: 10,
        isActive: true,
      },
    });

    const patient = await createPatientUser(32);
    const pToken = signToken(patient.id, 'patient', null);
    const recAToken = signToken(clinicA.receptionist.id, 'receptionist', clinicA.clinic.id);
    const docAToken = signToken(clinicA.doctorUser.id, 'doctor', clinicA.clinic.id);
    const otherDocToken = signToken(otherDocUser.id, 'doctor', clinicA.clinic.id);
    const recBToken = signToken(clinicB.receptionist.id, 'receptionist', clinicB.clinic.id);

    const targetDate = futureClinicDateStr(2);
    const slotsRes = await request(app).get(
      `/doctors/${clinicA.doctor.id}/slots?date=${targetDate}`,
    );
    const slot = slotsRes.body.slots.find((s: { status: string }) => s.status === 'available');

    const bookRes = await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${pToken}`)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ doctorId: clinicA.doctor.id, slotStart: slot.slotStart });
    const apptId = bookRes.body.appointment.id as string;
    const refCode = bookRes.body.appointment.refCode as string;

    const passRes = await request(app)
      .get(`/appointments/${apptId}/pass`)
      .set('Authorization', `Bearer ${pToken}`);
    const qrUrl = passRes.body.qrUrl as string;
    const qrToken = passRes.body.qrToken as string;

    // Wrong / non-ClinicQ QR string -> 400
    const badQr = await request(app)
      .post('/queue/inspect-by-code')
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ code: 'https://example.com/not-clinicq' });
    expect(badQr.status).toBe(400);

    // Receptionist inspects via NEW URL link -> full booking details + canCheckIn=true
    const recInspectUrl = await request(app)
      .post('/queue/inspect-by-code')
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ code: qrUrl });
    expect(recInspectUrl.status).toBe(200);
    expect(recInspectUrl.body.appointment.patient.name).toBe(patient.name);
    expect(recInspectUrl.body.appointment.canCheckIn).toBe(true);

    // Receptionist inspects via OLD bare v2. token -> works!
    const recInspectOld = await request(app)
      .post('/queue/inspect-by-code')
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ code: qrToken });
    expect(recInspectOld.status).toBe(200);
    expect(recInspectOld.body.appointment.refCode).toBe(refCode);

    // Owning doctor inspects own patient -> full details + canCheckIn=false
    const docInspect = await request(app)
      .post('/queue/inspect-by-code')
      .set('Authorization', `Bearer ${docAToken}`)
      .send({ code: qrUrl });
    expect(docInspect.status).toBe(200);
    expect(docInspect.body.appointment.patient.name).toBe(patient.name);
    expect(docInspect.body.appointment.canCheckIn).toBe(false);

    // Doctor cannot inspect or lookup another doctor's patient
    const otherDocInspect = await request(app)
      .post('/queue/inspect-by-code')
      .set('Authorization', `Bearer ${otherDocToken}`)
      .send({ code: qrUrl });
    expect(otherDocInspect.status).toBe(403);

    const otherDocLookup = await request(app)
      .get(`/appointments/lookup?ref=${refCode}`)
      .set('Authorization', `Bearer ${otherDocToken}`);
    expect(otherDocLookup.status).toBe(404);

    // Wrong clinic receptionist blocked -> 403 WRONG_CLINIC
    const wrongClinic = await request(app)
      .post('/queue/inspect-by-code')
      .set('Authorization', `Bearer ${recBToken}`)
      .send({ code: qrUrl });
    expect(wrongClinic.status).toBe(403);
    expect(wrongClinic.body.error.code).toBe('WRONG_CLINIC');

    // Doctor cannot run check-in-by-code -> 403
    const docCheckIn = await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${docAToken}`)
      .send({ code: qrUrl });
    expect(docCheckIn.status).toBe(403);

    // Receptionist checks in using new URL link -> 200
    const firstCheckIn = await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ code: qrUrl });
    expect(firstCheckIn.status).toBe(200);
    expect(firstCheckIn.body.appointment.status).toBe('checked_in');

    // Double check-in -> 409 ALREADY_CHECKED_IN
    const secondCheckIn = await request(app)
      .post('/queue/check-in-by-code')
      .set('Authorization', `Bearer ${recAToken}`)
      .send({ code: refCode });
    expect(secondCheckIn.status).toBe(409);
    expect(secondCheckIn.body.error.code).toBe('ALREADY_CHECKED_IN');

    // Demo mode config endpoint never leaks secret code and defaults false
    const demoCfg = await request(app).get('/auth/demo-config');
    expect(demoCfg.status).toBe(200);
    expect(demoCfg.body).toEqual({ demoMode: false });
  });
});
