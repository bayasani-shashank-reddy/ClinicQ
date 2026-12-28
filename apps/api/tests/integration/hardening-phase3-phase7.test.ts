import crypto from 'node:crypto';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { redis } from '../../src/config/redis.js';
import { Msg91SmsProvider } from '../../src/jobs/providers/sms.provider.js';
import { WhatsAppCloudProvider } from '../../src/jobs/providers/whatsapp.provider.js';
import { autoMarkOverdueNoShows } from '../../src/jobs/recovery.worker.js';
import { buildDoctorDaySchedule } from '../../src/modules/slots/service.js';
import { formatVisitDateInTimezone, toDbDate } from '../../src/utils/timezone.js';
import { createClinicFixture, resetDatabaseAndRedis } from '../helpers/testDb.js';

const app = createApp();

describe('Hardening: OTP/WhatsApp Security, Tenant Provisioning, RBAC IDOR, Schedule Conflict & Auto No-Show', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.$disconnect();
  });

  it('sends WhatsApp Cloud API authentication OTP payload accurately and never fabricates IDs on failure', async () => {
    const prevWaToken = env.WHATSAPP_ACCESS_TOKEN;
    const prevWaPhoneId = env.WHATSAPP_PHONE_NUMBER_ID;
    const prevWaVersion = env.WHATSAPP_API_VERSION;
    const prevMsg91 = env.MSG91_AUTH_KEY;

    (env as Record<string, unknown>).WHATSAPP_ACCESS_TOKEN = 'meta-token';
    (env as Record<string, unknown>).WHATSAPP_PHONE_NUMBER_ID = '1234567890';
    (env as Record<string, unknown>).WHATSAPP_API_VERSION = 'v21.0';
    (env as Record<string, unknown>).MSG91_AUTH_KEY = 'msg91-key';

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ messages: [{ id: 'wamid.test_123' }] }),
      text: () => Promise.resolve(JSON.stringify({ messages: [{ id: 'wamid.test_123' }] })),
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const provider = new WhatsAppCloudProvider();
      const sent = await provider.send(
        '+919876543210',
        'otp',
        { otp: '654321', ttlMinutes: 5 },
        { locale: 'en' },
      );
      expect(sent).toEqual({ providerMessageId: 'wamid.test_123', channel: 'whatsapp' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('https://graph.facebook.com/v21.0/1234567890/messages');
      const body = JSON.parse(typeof init.body === 'string' ? init.body : '{}') as {
        to: string;
        template: { name: string; components: Array<{ type: string; sub_type?: string }> };
      };
      expect(body.to).toBe('919876543210');
      expect(body.template.name).toBe('clinicq_otp');
      expect(
        body.template.components.some((c) => c.type === 'button' && c.sub_type === 'url'),
      ).toBe(true);

      // Reject missing message ID rather than synthesizing a fake UUID
      fetchMock.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ messages: [] }),
        text: () => Promise.resolve(JSON.stringify({ messages: [] })),
      });
      await expect(
        provider.send('+919876543210', 'otp', { otp: '654321', ttlMinutes: 5 }),
      ).rejects.toThrow(/missing message ID/i);

      // MSG91 SMS provider throws on error status
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 401,
        text: () => Promise.resolve('Unauthorized'),
      });
      const sms = new Msg91SmsProvider();
      await expect(sms.send('+919876543210', 'otp', { otp: '654321' })).rejects.toThrow(/401/);
    } finally {
      (env as Record<string, unknown>).WHATSAPP_ACCESS_TOKEN = prevWaToken;
      (env as Record<string, unknown>).WHATSAPP_PHONE_NUMBER_ID = prevWaPhoneId;
      (env as Record<string, unknown>).WHATSAPP_API_VERSION = prevWaVersion;
      (env as Record<string, unknown>).MSG91_AUTH_KEY = prevMsg91;
      vi.unstubAllGlobals();
    }
  });

  it('enforces OTP cooldown, enumeration protection, CSRF origin checks on refresh, and fail-closed session checks', async () => {
    const phone = '+919811112222';
    // First OTP request succeeds with generic response
    const req1 = await request(app).post('/auth/otp/request').send({ phone }).expect(200);
    expect(JSON.stringify(req1.body)).not.toMatch(/\b\d{6}\b/);

    // Immediate resend hits cooldown 429
    const req2 = await request(app).post('/auth/otp/request').send({ phone }).expect(429);
    expect(req2.body.error.code).toBe('OTP_RESEND_COOLDOWN');

    // Clear cooldown key & verify unauthenticated refresh + CSRF origin mismatch
    if (redis.status === 'ready') {
      await redis.del(`otp:cooldown:${phone}`);
    }

    const fixture = await createClinicFixture('csrf1');
    const loginRes = await request(app)
      .post('/auth/login')
      .send({ email: fixture.admin.email, password: fixture.password })
      .expect(200);
    const cookies = loginRes.headers['set-cookie'] as unknown as string[];

    // Wrong Origin on /auth/refresh must be blocked (403 CSRF)
    await request(app)
      .post('/auth/refresh')
      .set('Origin', 'https://evil-attacker.example.com')
      .set('Cookie', cookies)
      .expect(403);

    // Fail-closed: if user_sessions row disappears, refresh returns 401
    await prisma.userSession.deleteMany({ where: { userId: fixture.admin.id } });
    await request(app).post('/auth/refresh').set('Cookie', cookies).expect(401);
  });

  it('supports clinic onboarding, settings update, staff CRUD, serviceId persistence, doctor IDOR prevention, schedule conflict check, and auto-no-show', async () => {
    // 1. Clinic onboarding & tenant provisioning
    const slug = `apollo-hyd-${crypto.randomUUID().slice(0, 6)}`;
    const onboard = await request(app)
      .post('/clinics')
      .send({
        name: 'Apollo Jubilee Hills',
        slug,
        address: 'Jubilee Hills Road No 36, Hyderabad',
        phone: '+919848012345',
        timezone: 'Asia/Kolkata',
        adminName: 'Karthik Reddy',
        adminEmail: `admin.${slug}@clinic.in`,
        adminPhone: '+919848099999',
        adminPassword: 'StrongPassword@123',
      })
      .expect(201);
    const clinicId = onboard.body.clinic.id as string;

    const adminLogin = await request(app)
      .post('/auth/login')
      .send({ email: `admin.${slug}@clinic.in`, password: 'StrongPassword@123' })
      .expect(200);
    const adminToken = adminLogin.body.accessToken as string;

    // 2. Update clinic settings (autoNoShowMinutes = 30)
    const patchClinic = await request(app)
      .patch('/clinics/me')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        description: 'Multi-speciality care clinic',
        settings: { autoNoShowMinutes: 30, defaultGraceMinutes: 10 },
      })
      .expect(200);
    expect(patchClinic.body.clinic.settings.autoNoShowMinutes).toBe(30);

    // 3. Create clinic service & two doctors in the same clinic + 1 receptionist
    const svcRes = await request(app)
      .post('/services')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Cardiology Follow-up', durationMinutes: 20, bufferMinutes: 0 })
      .expect(201);
    const serviceId = svcRes.body.service.id as string;

    const staffRes = await request(app)
      .post('/staff')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Front Desk Ananya',
        email: `rec.${slug}@clinic.in`,
        phone: '+919848088881',
        password: 'StaffPassword@123',
        role: 'receptionist',
      })
      .expect(201);
    const recUserId = staffRes.body.staff.id as string;

    // Deactivating staff revokes access
    await request(app)
      .patch(`/staff/${recUserId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ isActive: false })
      .expect(200);

    await request(app)
      .post('/auth/login')
      .send({ email: `rec.${slug}@clinic.in`, password: 'StaffPassword@123' })
      .expect(401);

    // Create two doctors in same clinic
    const doc1Res = await request(app)
      .post('/doctors')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Dr. One',
        email: `doc1.${slug}@clinic.in`,
        phone: '+919848077771',
        password: 'DocPassword@123',
        specialization: 'Cardiology',
        slotMinutes: 15,
        avgConsultMinutes: 15,
      })
      .expect(201);
    const doc2Res = await request(app)
      .post('/doctors')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Dr. Two',
        email: `doc2.${slug}@clinic.in`,
        phone: '+919848077772',
        password: 'DocPassword@123',
        specialization: 'Pediatrics',
        slotMinutes: 15,
        avgConsultMinutes: 15,
      })
      .expect(201);

    const doc1Id = doc1Res.body.doctor.id as string;
    void doc2Res;

    // Give doc1 7-day schedule
    await request(app)
      .put(`/doctors/${doc1Id}/schedule`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        ranges: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
          weekday,
          startTime: '09:00',
          endTime: '22:00',
        })),
      })
      .expect(200);

    // 4. Book an appointment for tomorrow with serviceId & verify schedule conflict detection + serviceId persistence
    const tomorrowStr = formatVisitDateInTimezone(
      new Date(Date.now() + 24 * 60 * 60_000),
      'Asia/Kolkata',
    );
    const schedule = await buildDoctorDaySchedule(prisma, doc1Id, tomorrowStr);
    const chosenSlot = schedule.slots[0]!;

    const patient = await prisma.user.create({
      data: {
        role: 'patient',
        name: 'Suresh Kumar',
        phone: '+919848066661',
        consentAcceptedAt: new Date(),
      },
    });
    const patientToken = jwt.sign(
      { sub: patient.id, role: 'patient', clinicId: null, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' },
    );

    const bookRes = await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${patientToken}`)
      .set('Idempotency-Key', `svc-book-${crypto.randomUUID()}`)
      .send({
        doctorId: doc1Id,
        slotStart: chosenSlot.slotStart.toISOString(),
        serviceId,
      })
      .expect(201);
    expect(bookRes.body.appointment.serviceId).toBe(serviceId);

    // Replacing schedule to exclude booked slot rejects with 409 SCHEDULE_CONFLICT_WITH_BOOKINGS
    const conflictRes = await request(app)
      .put(`/doctors/${doc1Id}/schedule`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        ranges: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
          weekday,
          startTime: '18:00',
          endTime: '20:00',
        })),
      })
      .expect(409);
    expect(conflictRes.body.error.code).toBe('SCHEDULE_CONFLICT_WITH_BOOKINGS');

    // 5. Same-clinic doctor IDOR protection: Dr. Two cannot access/pause/call-next Dr. One's queue
    const doc2Login = await request(app)
      .post('/auth/login')
      .send({ email: `doc2.${slug}@clinic.in`, password: 'DocPassword@123' })
      .expect(200);
    const doc2Token = doc2Login.body.accessToken as string;

    await request(app)
      .get(`/queue/doctor/${doc1Id}/today`)
      .set('Authorization', `Bearer ${doc2Token}`)
      .expect(403);
    await request(app)
      .post(`/queue/doctor/${doc1Id}/pause`)
      .set('Authorization', `Bearer ${doc2Token}`)
      .send({ delayMinutes: 10 })
      .expect(403);
    await request(app)
      .post(`/queue/doctor/${doc1Id}/call-next`)
      .set('Authorization', `Bearer ${doc2Token}`)
      .expect(403);

    // 6. Auto-no-show sweep marks overdue booked appointment past clinic autoNoShowMinutes (30m)
    const passwordHash = await bcrypt.hash('x', 4);
    const overduePatient = await prisma.user.create({
      data: {
        role: 'patient',
        name: 'Late Patient',
        phone: '+919848055551',
        passwordHash,
        consentAcceptedAt: new Date(),
      },
    });
    const oldStart = new Date(Date.now() - 90 * 60_000);
    const overdueAppt = await prisma.appointment.create({
      data: {
        clinicId,
        doctorId: doc1Id,
        patientId: overduePatient.id,
        visitDate: toDbDate(formatVisitDateInTimezone(oldStart, 'Asia/Kolkata')),
        slotStart: oldStart,
        slotEnd: new Date(oldStart.getTime() + 15 * 60_000),
        tokenNo: 99,
        refCode: 'CQ-AUTO99',
        status: 'booked',
        source: 'online',
        idempotencyKey: `auto-noshow-${crypto.randomUUID()}`,
      },
    });

    const marked = await autoMarkOverdueNoShows(new Date());
    expect(marked).toBeGreaterThanOrEqual(1);
    const updatedOverdue = await prisma.appointment.findUniqueOrThrow({
      where: { id: overdueAppt.id },
    });
    expect(updatedOverdue.status).toBe('no_show');
    expect(updatedOverdue.statusReason).toBe('auto_no_show');
  });
});
