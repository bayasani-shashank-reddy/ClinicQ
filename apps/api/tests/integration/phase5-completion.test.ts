import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { formatVisitDateInTimezone } from '../../src/utils/timezone.js';
import {
  createClinicFixture,
  createPatientUser,
  resetDatabaseAndRedis,
} from '../helpers/testDb.js';

const app = createApp();

describe('Phase 5 Completion: system_admin, Permissions, Reassignment, Rooms, Handover & DPDP Scrub', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('enforces system_admin isolation and FR-77 granular staff capability permissions', async () => {
    const fixture = await createClinicFixture('p5rbac');
    const passwordHash = await bcrypt.hash('ClinicQ@123', 10);

    const sysAdmin = await prisma.user.create({
      data: {
        role: 'system_admin',
        name: 'Platform Admin',
        phone: '+919000000099',
        email: 'sysadmin-test@clinicq.in',
        passwordHash,
        clinicId: null,
        consentAcceptedAt: new Date(),
      },
    });

    const restrictedReceptionist = await prisma.user.create({
      data: {
        role: 'receptionist',
        name: 'Front Desk Restricted',
        phone: '+919000000098',
        email: 'restricted@clinicq.in',
        passwordHash,
        clinicId: fixture.clinic.id,
        permissions: { canOverrideQueue: false, canManageServices: false },
        consentAcceptedAt: new Date(),
      },
    });

    const sysLogin = await request(app)
      .post('/auth/login')
      .send({ email: 'sysadmin-test@clinicq.in', password: 'ClinicQ@123' });
    expect(sysLogin.status).toBe(200);
    expect(sysLogin.body.user.role).toBe('system_admin');
    const sysToken = sysLogin.body.accessToken as string;

    const clinicAdminLogin = await request(app)
      .post('/auth/login')
      .send({ email: fixture.admin.email, password: 'Password@123' });
    const adminToken = clinicAdminLogin.body.accessToken as string;

    // Platform routes: system_admin succeeds, clinic admin receives 403 FORBIDDEN
    const overviewRes = await request(app)
      .get('/admin/platform/overview')
      .set('Authorization', `Bearer ${sysToken}`);
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body.clinicCount).toBe(1);

    const forbiddenOverview = await request(app)
      .get('/admin/platform/overview')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(forbiddenOverview.status).toBe(403);

    const restrictedLogin = await request(app)
      .post('/auth/login')
      .send({ email: 'restricted@clinicq.in', password: 'ClinicQ@123' });
    const recToken = restrictedLogin.body.accessToken as string;

    // Restricted receptionist blocked from queue override via permission flag
    const overrideDenied = await request(app)
      .post(`/queue/${sysAdmin.id}/override`)
      .set('Authorization', `Bearer ${recToken}`)
      .send({ queuePriority: 5, reason: 'Urgent' });
    expect(overrideDenied.status).toBe(403);
    expect(overrideDenied.body.error.code).toBe('INSUFFICIENT_PERMISSION');

    // Admin grants canManageServices dynamically to restrictedReceptionist
    const grantRes = await request(app)
      .patch(`/staff/${restrictedReceptionist.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ permissions: { canManageServices: true } });
    expect(grantRes.status).toBe(200);
    expect(grantRes.body.staff.permissions.canManageServices).toBe(true);
  });

  it('handles FR-28 substitute reassignment, FR-26 draft/publish, FR-58 bulk closure, FR-59 leave approval, FR-47 room & FR-56 handover', async () => {
    const fixture = await createClinicFixture('p5ops');
    const passwordHash = await bcrypt.hash('Password@123', 10);

    // Create active substitute doctor in same clinic
    const subUser = await prisma.user.create({
      data: {
        role: 'doctor',
        name: 'Dr. Substitute Rao',
        phone: '+919111223344',
        email: 'sub@clinicq.in',
        passwordHash,
        clinicId: fixture.clinic.id,
        consentAcceptedAt: new Date(),
      },
    });
    const subDoctor = await prisma.doctor.create({
      data: {
        clinicId: fixture.clinic.id,
        userId: subUser.id,
        specialization: 'General Physician',
        roomLabel: 'Room 202',
        slotMinutes: 15,
        avgConsultMinutes: 10,
      },
    });

    const adminLogin = await request(app)
      .post('/auth/login')
      .send({ email: fixture.admin.email, password: 'Password@123' });
    const adminToken = adminLogin.body.accessToken as string;

    const docLogin = await request(app)
      .post('/auth/login')
      .send({ email: fixture.doctorUser.email, password: 'Password@123' });
    const docToken = docLogin.body.accessToken as string;

    const patient = await createPatientUser(1);
    const patientToken = jwt.sign(
      { sub: patient.id, role: 'patient', clinicId: null, permissions: {}, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' },
    );

    const tomorrowStr = formatVisitDateInTimezone(
      new Date(Date.now() + 86_400_000),
      fixture.clinic.timezone,
    );

    // Smart slot recommendation check (FR-33)
    const slotsRes = await request(app).get(
      `/doctors/${fixture.doctor.id}/slots?date=${tomorrowStr}`,
    );
    expect(slotsRes.status).toBe(200);
    const availableSlots = slotsRes.body.slots.filter(
      (s: { status: string }) => s.status === 'available',
    );
    expect(availableSlots.some((s: { recommended: boolean }) => s.recommended === true)).toBe(true);

    // Book one slot for tomorrow
    const chosenSlot = availableSlots[0].slotStart as string;
    const bookRes = await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .set('Idempotency-Key', 'phase5-reassign-book-1')
      .send({ doctorId: fixture.doctor.id, slotStart: chosenSlot });
    expect(bookRes.status).toBe(201);
    const apptId = bookRes.body.appointment.id as string;

    // FR-59: Doctor submits pending leave request -> slots still open until approved!
    const day3Str = formatVisitDateInTimezone(
      new Date(Date.now() + 3 * 86_400_000),
      fixture.clinic.timezone,
    );
    const leaveReqRes = await request(app)
      .post(`/doctors/${fixture.doctor.id}/exceptions`)
      .set('Authorization', `Bearer ${docToken}`)
      .send({ date: day3Str, kind: 'off', note: 'Conference leave' });
    expect(leaveReqRes.status).toBe(201);
    expect(leaveReqRes.body.exception.approvalStatus).toBe('pending');

    const slotsWhilePending = await request(app).get(
      `/doctors/${fixture.doctor.id}/slots?date=${day3Str}`,
    );
    expect(slotsWhilePending.body.slots.length).toBeGreaterThan(0);

    // Admin approves leave -> slots close immediately
    const approveRes = await request(app)
      .patch(`/doctors/${fixture.doctor.id}/exceptions/${leaveReqRes.body.exception.id}/approval`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ approvalStatus: 'approved' });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.exception.approvalStatus).toBe('approved');

    const slotsAfterApproved = await request(app).get(
      `/doctors/${fixture.doctor.id}/slots?date=${day3Str}`,
    );
    expect(slotsAfterApproved.body.slots.length).toBe(0);

    // FR-28: Reassign tomorrow's booking from primary doctor to subDoctor
    const reassignRes = await request(app)
      .post(`/doctors/${fixture.doctor.id}/reassign`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ targetDoctorId: subDoctor.id, visitDate: tomorrowStr });
    expect(reassignRes.status).toBe(200);
    expect(reassignRes.body.reassignedCount).toBe(1);

    const movedAppt = await prisma.appointment.findUnique({ where: { id: apptId } });
    expect(movedAppt?.doctorId).toBe(subDoctor.id);

    // FR-26: Save & publish schedule draft
    const draftRanges = [
      { weekday: 1, startTime: '09:00', endTime: '17:00' },
      { weekday: 2, startTime: '09:00', endTime: '17:00' },
    ];
    const draftRes = await request(app)
      .post(`/doctors/${fixture.doctor.id}/schedule/draft`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ ranges: draftRanges });
    expect(draftRes.status).toBe(200);

    const publishRes = await request(app)
      .post(`/doctors/${fixture.doctor.id}/schedule/publish`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(publishRes.status).toBe(200);
    expect(publishRes.body.ranges.length).toBe(2);

    // FR-58: Bulk clinic holiday closure across all doctors
    const day5Str = formatVisitDateInTimezone(
      new Date(Date.now() + 5 * 86_400_000),
      fixture.clinic.timezone,
    );
    const bulkRes = await request(app)
      .post('/doctors/bulk-exceptions')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ dates: [day5Str], note: 'Republic Day' });
    expect(bulkRes.status).toBe(200);
    expect(bulkRes.body.totalExceptionsSaved).toBe(2);

    // FR-47: Room label update & public board reflection
    const roomRes = await request(app)
      .patch(`/queue/doctor/${fixture.doctor.id}/room`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ roomLabel: 'Room 305-B' });
    expect(roomRes.status).toBe(200);

    const boardRes = await request(app).get(`/board/${fixture.clinic.slug}`);
    expect(boardRes.status).toBe(200);
    const docEntry = boardRes.body.doctors.find(
      (d: { doctorId: string }) => d.doctorId === fixture.doctor.id,
    );
    expect(docEntry.roomLabel).toBe('Room 305-B');

    // FR-56: Receptionist / staff shift handover log
    const handoverPost = await request(app)
      .post('/queue/handover')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        shiftLabel: 'Morning -> Afternoon',
        summary: 'All morning OPDs cleared; watch token #12 walk-in.',
        openActionItems: 'Confirm follow-up call',
      });
    expect(handoverPost.status).toBe(201);

    const handoverGet = await request(app)
      .get('/queue/handover')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(handoverGet.status).toBe(200);
    expect(handoverGet.body.handovers.length).toBe(1);

    // DPDP deleteMyPatientData scrubs dependent free-text PII while keeping appointment row
    await prisma.appointment.update({
      where: { id: apptId },
      data: { adminNote: 'Sensitive private triage note' },
    });
    const delRes = await request(app)
      .delete('/auth/me')
      .set('Authorization', `Bearer ${patientToken}`);
    expect(delRes.status).toBe(200);

    const scrubbedAppt = await prisma.appointment.findUnique({ where: { id: apptId } });
    expect(scrubbedAppt?.adminNote).toBeNull();
  });
});
