import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { redis } from '../../src/config/redis.js';
import {
  createClinicFixture,
  createPatientUser,
  futureClinicDateStr,
  resetDatabaseAndRedis,
  toDbDate,
} from '../helpers/testDb.js';

const app = createApp();

function signPatientToken(userId: string): string {
  return jwt.sign(
    { sub: userId, role: 'patient', clinicId: null, permissions: {}, type: 'access' },
    env.JWT_ACCESS_SECRET,
    { expiresIn: '15m' },
  );
}

describe('Voice Assistant Resolver API (/voice/resolve) & End-to-End Reuse', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('resolves clinics, doctors, real slots, enforces ambiguous doctor & near-me clarification, and rejects bad dates', async () => {
    const fixture = await createClinicFixture('voice1');
    const pwHash = await bcrypt.hash('Password@123', 10);
    const rajUser = await prisma.user.create({
      data: {
        role: 'doctor',
        name: 'Dr. Rajeshwar Rao',
        phone: '+919300001122',
        email: 'rajeshwar@voice.test',
        passwordHash: pwHash,
        clinicId: fixture.clinic.id,
        consentAcceptedAt: new Date(),
      },
    });
    const rajDoctor = await prisma.doctor.create({
      data: {
        clinicId: fixture.clinic.id,
        userId: rajUser.id,
        specialization: 'Paediatrician',
        slotMinutes: 20,
        avgConsultMinutes: 15,
        isActive: true,
      },
    });
    await prisma.doctorSchedule.createMany({
      data: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
        doctorId: rajDoctor.id,
        weekday,
        startTime: '09:00',
        endTime: '13:00',
      })),
    });

    // 1. "near me" without coordinates asks for area
    const nearRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'Find clinics near me', language: 'en-IN' });
    expect(nearRes.status).toBe(200);
    expect(nearRes.body.needsClarification).toBe(true);
    expect(nearRes.body.clarification.field).toBe('area');
    expect(nearRes.body.clarification.reason).toBe('no_coordinates');
    expect(nearRes.body.clinics.length).toBe(1);

    // 2. Ambiguous doctor name ("Dr. Rajesh") MUST ask for clarification, never silently match "Dr. Rajeshwar Rao"
    const ambRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'Book Dr. Rajesh tomorrow morning', language: 'en-IN' });
    expect(ambRes.status).toBe(200);
    expect(ambRes.body.needsClarification).toBe(true);
    expect(ambRes.body.clarification.field).toBe('doctor');
    expect(ambRes.body.clarification.reason).toBe('ambiguous');
    expect(ambRes.body.confirmation).toBeNull();
    expect(ambRes.body.doctors[0].name).toBe('Dr. Rajeshwar Rao');

    // 3. Invalid & past dates rejected cleanly
    const badDateRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'Find slots for Dr. Rajeshwar Rao on 2026-02-30', language: 'en-IN' });
    expect(badDateRes.status).toBe(200);
    expect(badDateRes.body.needsClarification).toBe(true);
    expect(badDateRes.body.clarification.reason).toBe('invalid_date');

    const pastDateRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'Book Dr. Rajeshwar Rao yesterday morning', language: 'en-IN' });
    expect(pastDateRes.status).toBe(200);
    expect(pastDateRes.body.needsClarification).toBe(true);
    expect(pastDateRes.body.clarification.reason).toBe('past_date');

    // 4. Multi-turn context: turn 1 exact doctor without date -> asks for date; turn 2 "tomorrow" keeps doctor
    const turn1 = await request(app)
      .post('/voice/resolve')
      .send({ text: 'Book Dr. Rajeshwar Rao', language: 'en-IN' });
    expect(turn1.status).toBe(200);
    expect(turn1.body.needsClarification).toBe(true);
    expect(turn1.body.clarification.field).toBe('date');
    expect(turn1.body.nextContext.doctorId).toBe(rajDoctor.id);

    const turn2 = await request(app)
      .post('/voice/resolve')
      .send({ text: 'tomorrow morning', language: 'en-IN', context: turn1.body.nextContext });
    expect(turn2.status).toBe(200);
    expect(turn2.body.slots.length).toBeGreaterThan(0);

    // 5. Leave day returns 0 slots on requested day + alternative slots on upcoming days
    const leaveDate = futureClinicDateStr(3);
    await prisma.scheduleException.create({
      data: {
        doctorId: rajDoctor.id,
        date: toDbDate(leaveDate),
        kind: 'off',
        approvalStatus: 'approved',
      },
    });
    const leaveRes = await request(app).post('/voice/resolve').send({
      text: `Find slots for Dr. Rajeshwar Rao on ${leaveDate}`,
      language: 'en-IN',
    });
    expect(leaveRes.status).toBe(200);
    expect(leaveRes.body.slots.length).toBe(0);
    expect(leaveRes.body.alternativeSlots.length).toBeGreaterThan(0);

    // 6. Medical advice disclaimer & OTP secret redaction
    const medRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'What medicine should I take for chest pain?', language: 'en-IN' });
    expect(medRes.status).toBe(200);
    expect(medRes.body.needsMedicalDisclaimer).toBe(true);

    const otpRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'My OTP is 654321', language: 'en-IN' });
    expect(otpRes.status).toBe(200);
    expect(otpRes.body.reply).not.toContain('654321');
    expect(otpRes.body.spokenReply).not.toContain('654321');
  });

  it('supports multilingual Hindi/Telugu resolution, confirmation card without mutating DB, idempotent booking, QR pass, queue status, cancel/reschedule & strict ownership isolation', async () => {
    const fixture = await createClinicFixture('voice2');
    const patientA = await createPatientUser(11);
    const patientB = await createPatientUser(12);
    const tokenA = signPatientToken(patientA.id);
    const tokenB = signPatientToken(patientB.id);

    // 1. Unauthenticated private intent returns needsAuth = true
    const unauthRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'What is my live token?', language: 'en-IN' });
    expect(unauthRes.status).toBe(200);
    expect(unauthRes.body.needsAuth).toBe(true);
    expect(unauthRes.body.queueStatus).toBeNull();

    // 2. Multilingual Hindi & Telugu queries resolve against real DB
    const hiRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'कल सुबह खाली स्लॉट दिखाओ', language: 'hi-IN' });
    expect(hiRes.status).toBe(200);
    expect(hiRes.body.language).toBe('hi-IN');

    const teRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'రేపు ఉదయం ఖాళీ స్లాట్‌లు చూపించు', language: 'te-IN' });
    expect(teRes.status).toBe(200);
    expect(teRes.body.language).toBe('te-IN');

    // 3. Selecting a slot builds confirmation card WITHOUT creating DB row
    const targetDate = futureClinicDateStr(2);
    const slotsResp = await request(app).get(
      `/doctors/${fixture.doctor.id}/slots?date=${targetDate}`,
    );
    const firstSlot = slotsResp.body.slots.find((s: { status: string }) => s.status === 'available');

    const confirmRes = await request(app)
      .post('/voice/resolve')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        language: 'en-IN',
        context: {
          clinicId: fixture.clinic.id,
          doctorId: fixture.doctor.id,
          visitDate: targetDate,
          lastIntent: 'book',
        },
        selection: {
          clinicId: fixture.clinic.id,
          doctorId: fixture.doctor.id,
          visitDate: targetDate,
          slotStart: firstSlot.slotStart,
        },
      });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.confirmation?.action).toBe('book');
    expect(confirmRes.body.confirmation?.patientName).toBe(patientA.name);
    expect(await prisma.appointment.count()).toBe(0);

    // 4. Explicit Confirm calls POST /appointments with Idempotency-Key (double-tap creates only 1 row)
    const idemKey = confirmRes.body.confirmation.idempotencyKey as string;
    const [b1, b2] = await Promise.all([
      request(app)
        .post('/appointments')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('Idempotency-Key', idemKey)
        .send({ doctorId: fixture.doctor.id, slotStart: firstSlot.slotStart }),
      request(app)
        .post('/appointments')
        .set('Authorization', `Bearer ${tokenA}`)
        .set('Idempotency-Key', idemKey)
        .send({ doctorId: fixture.doctor.id, slotStart: firstSlot.slotStart }),
    ]);
    expect([b1.status, b2.status].every((s) => s === 200 || s === 201)).toBe(true);
    expect(await prisma.appointment.count()).toBe(1);
    const apptId = b1.body.appointment.id as string;
    const refCode = b1.body.appointment.refCode as string;

    // 5. Slot conflict for another patient returns real 409 SLOT_TAKEN
    const conflictRes = await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${tokenB}`)
      .set('Idempotency-Key', crypto.randomUUID())
      .send({ doctorId: fixture.doctor.id, slotStart: firstSlot.slotStart });
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.body.error.code).toBe('SLOT_TAKEN');

    // 6. QR pass retrieval works for owner, denied for other patient
    const passA = await request(app)
      .get(`/appointments/${apptId}/pass`)
      .set('Authorization', `Bearer ${tokenA}`);
    expect(passA.status).toBe(200);
    expect(passA.body.refCode).toBe(refCode);

    const passB = await request(app)
      .get(`/appointments/${apptId}/pass`)
      .set('Authorization', `Bearer ${tokenB}`);
    expect(passB.status).toBe(403);

    // 7. Cross-patient ownership isolation on /voice/resolve cancel by refCode
    const cancelOtherVoice = await request(app)
      .post('/voice/resolve')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ text: `Cancel my appointment ${refCode}`, language: 'en-IN' });
    expect(cancelOtherVoice.status).toBe(200);
    expect(cancelOtherVoice.body.confirmation).toBeNull();
    expect(cancelOtherVoice.body.reply).toContain('No upcoming appointment');

    // Direct API cancel by other patient also blocked (403)
    const cancelOtherApi = await request(app)
      .patch(`/appointments/${apptId}/cancel`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ reason: 'Unauthorized attempt' });
    expect(cancelOtherApi.status).toBe(403);

    // 8. Patient A can check upcoming + queue status + get cancel confirmation + reschedule confirmation
    const upRes = await request(app)
      .post('/voice/resolve')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: 'Show my upcoming appointments', language: 'en-IN' });
    expect(upRes.status).toBe(200);
    expect(upRes.body.appointments.upcoming.length).toBe(1);

    const cancelConfirm = await request(app)
      .post('/voice/resolve')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: `Cancel my appointment ${refCode}`, language: 'en-IN' });
    expect(cancelConfirm.status).toBe(200);
    expect(cancelConfirm.body.confirmation?.action).toBe('cancel');
    expect(cancelConfirm.body.confirmation?.appointmentId).toBe(apptId);
    expect(cancelConfirm.body.confirmation?.cutoffOk).toBe(true);
    // DB still booked until explicit Confirm tap!
    expect((await prisma.appointment.findUnique({ where: { id: apptId } }))?.status).toBe('booked');

    const reschedSlots = await request(app)
      .post('/voice/resolve')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ text: `Reschedule ${refCode} to ${targetDate}`, language: 'en-IN' });
    expect(reschedSlots.status).toBe(200);
    expect(reschedSlots.body.slots.length).toBeGreaterThan(0);

    // Confirm reschedule via existing endpoint
    const newSlot = reschedSlots.body.slots[0].slotStart as string;
    const reschedApi = await request(app)
      .patch(`/appointments/${apptId}/reschedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ slotStart: newSlot });
    expect(reschedApi.status).toBe(200);
    expect(reschedApi.body.appointment.slotStart).toBe(newSlot);
  });

  it('matches Telugu and Hindi script doctor/clinic names against English DB names and always asks to confirm', async () => {
    const fixture = await createClinicFixture('voice-indic');
    const clinic = await prisma.clinic.update({
      where: { id: fixture.clinic.id },
      data: { name: 'Deccan Care Clinic', address: 'Road No. 12, Banjara Hills, Hyderabad' },
    });
    const pwHash = await bcrypt.hash('Password@123', 10);
    const kavUser = await prisma.user.create({
      data: {
        role: 'doctor',
        name: 'Dr. Kavitha Reddy',
        phone: '+919300002211',
        email: 'kavitha@indic.test',
        passwordHash: pwHash,
        clinicId: clinic.id,
        consentAcceptedAt: new Date(),
      },
    });
    await prisma.doctor.create({
      data: {
        clinicId: clinic.id,
        userId: kavUser.id,
        specialization: 'General Physician',
        slotMinutes: 15,
        avgConsultMinutes: 10,
        isActive: true,
      },
    });
    const rajUser = await prisma.user.create({
      data: {
        role: 'doctor',
        name: 'Dr. Rajeshwar Rao',
        phone: '+919300002222',
        email: 'rajeshwar@indic.test',
        passwordHash: pwHash,
        clinicId: clinic.id,
        consentAcceptedAt: new Date(),
      },
    });
    await prisma.doctor.create({
      data: {
        clinicId: clinic.id,
        userId: rajUser.id,
        specialization: 'Paediatrician',
        slotMinutes: 20,
        avgConsultMinutes: 15,
        isActive: true,
      },
    });

    // Telugu doctor name -> English DB name (asks user to confirm)
    const teDocRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'రేపు ఉదయం డాక్టర్ కవిత రెడ్డి అపాయింట్‌మెంట్ బుక్ చేయండి', language: 'te-IN' });
    expect(teDocRes.status).toBe(200);
    expect(teDocRes.body.needsClarification).toBe(true);
    expect(teDocRes.body.clarification.field).toBe('doctor');
    expect(teDocRes.body.doctors.map((d: { name: string }) => d.name)).toContain('Dr. Kavitha Reddy');
    expect(teDocRes.body.confirmation).toBeNull();

    // Hindi doctor name -> English DB name (asks user to confirm)
    const hiDocRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'कल सुबह 10 बजे डॉक्टर कविता रेड्डी के साथ अपॉइंटमेंट बुक करें', language: 'hi-IN' });
    expect(hiDocRes.status).toBe(200);
    expect(hiDocRes.body.needsClarification).toBe(true);
    expect(hiDocRes.body.clarification.field).toBe('doctor');
    expect(hiDocRes.body.doctors.map((d: { name: string }) => d.name)).toContain('Dr. Kavitha Reddy');
    expect(hiDocRes.body.confirmation).toBeNull();

    // Hindi partial name -> Dr. Rajeshwar Rao (asks user to confirm)
    const hiPartialRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'कल डॉक्टर राजेश का अपॉइंटमेंट बुक करें', language: 'hi-IN' });
    expect(hiPartialRes.status).toBe(200);
    expect(hiPartialRes.body.needsClarification).toBe(true);
    expect(hiPartialRes.body.doctors.map((d: { name: string }) => d.name)).toContain('Dr. Rajeshwar Rao');

    // Telugu clinic name -> Deccan Care Clinic (asks user to confirm)
    const teClinicRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'డెక్కన్ కేర్ క్లినిక్ చూపించు', language: 'te-IN' });
    expect(teClinicRes.status).toBe(200);
    expect(teClinicRes.body.needsClarification).toBe(true);
    expect(teClinicRes.body.clarification.field).toBe('clinic');
    expect(teClinicRes.body.clinics.map((c: { name: string }) => c.name)).toContain('Deccan Care Clinic');

    // Hindi clinic name -> Deccan Care Clinic (asks user to confirm)
    const hiClinicRes = await request(app)
      .post('/voice/resolve')
      .send({ text: 'डेक्कन केयर क्लिनिक दिखाओ', language: 'hi-IN' });
    expect(hiClinicRes.status).toBe(200);
    expect(hiClinicRes.body.needsClarification).toBe(true);
    expect(hiClinicRes.body.clarification.field).toBe('clinic');
    expect(hiClinicRes.body.clinics.map((c: { name: string }) => c.name)).toContain('Deccan Care Clinic');
  });

  it('returns live queue_status (token, ahead, serving, wait range) and past visit history for authenticated patient', async () => {
    const fixture = await createClinicFixture('voice-qhist');
    const patient1 = await createPatientUser(21);
    const patient2 = await createPatientUser(22);
    const patient3 = await createPatientUser(23);
    const token3 = signPatientToken(patient3.id);

    const todayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    const todayDate = toDbDate(todayStr);

    await prisma.doctorDay.create({
      data: {
        doctorId: fixture.doctor.id,
        visitDate: todayDate,
        nowServingToken: 1,
        nextTokenNo: 3,
        queueStatus: 'open',
      },
    });

    // Patient 1 currently in consultation (token #1)
    await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: patient1.id,
        visitDate: todayDate,
        slotStart: new Date(Date.now() - 10 * 60_000),
        slotEnd: new Date(Date.now() + 5 * 60_000),
        tokenNo: 1,
        refCode: 'CQ-SERVE1',
        status: 'in_consultation',
        checkedInAt: new Date(Date.now() - 15 * 60_000),
        consultStartedAt: new Date(Date.now() - 5 * 60_000),
        idempotencyKey: 'voice-q-1',
      },
    });

    // Patient 2 waiting first (token #2)
    await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: patient2.id,
        visitDate: todayDate,
        slotStart: new Date(Date.now() + 15 * 60_000),
        slotEnd: new Date(Date.now() + 30 * 60_000),
        tokenNo: 2,
        refCode: 'CQ-WAIT02',
        status: 'checked_in',
        checkedInAt: new Date(Date.now() - 4 * 60_000),
        idempotencyKey: 'voice-q-2',
      },
    });

    // Patient 3 waiting behind Patient 2 (token #3 -> 1 checked-in patient ahead)
    await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: patient3.id,
        visitDate: todayDate,
        slotStart: new Date(Date.now() + 30 * 60_000),
        slotEnd: new Date(Date.now() + 45 * 60_000),
        tokenNo: 3,
        refCode: 'CQ-WAIT03',
        status: 'checked_in',
        checkedInAt: new Date(Date.now() - 2 * 60_000),
        idempotencyKey: 'voice-q-3',
      },
    });

    // Past completed visit for Patient 3 (history)
    const pastDate = new Date(Date.now() - 3 * 86_400_000);
    await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: patient3.id,
        visitDate: pastDate,
        slotStart: new Date(pastDate.getTime()),
        slotEnd: new Date(pastDate.getTime() + 15 * 60_000),
        tokenNo: 1,
        refCode: 'CQ-HIST01',
        status: 'completed',
        consultStartedAt: pastDate,
        consultEndedAt: new Date(pastDate.getTime() + 12 * 60_000),
        idempotencyKey: 'voice-h-1',
      },
    });

    // Authenticated queue_status
    const qRes = await request(app)
      .post('/voice/resolve')
      .set('Authorization', `Bearer ${token3}`)
      .send({ text: 'What is my live token queue status?', language: 'en-IN' });
    expect(qRes.status).toBe(200);
    expect(qRes.body.needsAuth).toBe(false);
    expect(qRes.body.queueStatus).toBeTruthy();
    expect(qRes.body.queueStatus.yourToken).toBe(3);
    expect(qRes.body.queueStatus.nowServingToken).toBe(1);
    expect(qRes.body.queueStatus.patientsAhead).toBe(1);
    expect(qRes.body.queueStatus.waitMax).toBeGreaterThanOrEqual(
      Number(qRes.body.queueStatus.waitMin),
    );

    // Authenticated history
    const hRes = await request(app)
      .post('/voice/resolve')
      .set('Authorization', `Bearer ${token3}`)
      .send({ text: 'Show my past appointments history', language: 'en-IN' });
    expect(hRes.status).toBe(200);
    expect(hRes.body.appointments.past.length).toBe(1);
    expect(hRes.body.appointments.past[0].refCode).toBe('CQ-HIST01');
    expect(hRes.body.appointments.past[0].status).toBe('completed');
  });
});
