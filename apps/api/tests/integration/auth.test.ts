import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { redis } from '../../src/config/redis.js';
import {
  clearMockMessages,
  getRecentMockMessages,
  type MockSentMessage,
} from '../../src/jobs/providers/mock.provider.js';
import { closeQueues } from '../../src/jobs/queues.js';
import { startNotificationWorkers } from '../../src/jobs/reminder.worker.js';
import {
  createClinicFixture,
  futureClinicDateStr,
  resetDatabaseAndRedis,
} from '../helpers/testDb.js';

const app = createApp();

async function waitForMockOtp(phone: string, expectedCount: number): Promise<MockSentMessage> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const matches = getRecentMockMessages().filter((m) => m.to === phone && m.template === 'otp');
    if (matches.length >= expectedCount) {
      return matches[expectedCount - 1]!;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for OTP #${expectedCount} for ${phone}`);
}

describe('Authentication, OTP, RBAC & DPDP delete-my-data', () => {
  let notificationWorkers: ReturnType<typeof startNotificationWorkers>;

  beforeAll(async () => {
    await resetDatabaseAndRedis();
    notificationWorkers = startNotificationWorkers();
    await notificationWorkers.waitUntilReady();
  });

  beforeEach(async () => {
    await resetDatabaseAndRedis();
    clearMockMessages();
  });

  afterAll(async () => {
    await notificationWorkers.close();
    await closeQueues();
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('logs in staff with bcrypt, rotates httpOnly refresh cookie, supports /auth/me & /auth/logout, and blocks patient routes', async () => {
    const fixture = await createClinicFixture('auth1');

    const loginRes = await request(app).post('/auth/login').send({
      email: fixture.admin.email,
      password: fixture.password,
    });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.accessToken).toBeTypeOf('string');
    expect(loginRes.body.user.role).toBe('admin');
    expect(loginRes.body.user.clinicId).toBe(fixture.clinic.id);
    const cookies = loginRes.headers['set-cookie'] as unknown as string[] | undefined;
    expect(cookies?.[0]).toContain('HttpOnly');

    // GET /auth/me requires valid bearer token and returns current user profile
    await request(app).get('/auth/me').expect(401);
    const meRes = await request(app)
      .get('/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.accessToken as string}`)
      .expect(200);
    expect(meRes.body.user.id).toBe(fixture.admin.id);
    expect(meRes.body.user.email).toBe(fixture.admin.email);

    // Refresh works with cookie and rotates token
    const refreshRes = await request(app)
      .post('/auth/refresh')
      .set('Cookie', cookies ?? []);
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.accessToken).toBeTypeOf('string');
    const rotatedCookies = refreshRes.headers['set-cookie'] as unknown as string[] | undefined;

    // Old refresh cookie was rotated/revoked
    const replayRefresh = await request(app)
      .post('/auth/refresh')
      .set('Cookie', cookies ?? []);
    expect(replayRefresh.status).toBe(401);

    // Staff cannot access patient-only booking endpoint
    const patientOnly = await request(app)
      .get('/appointments/mine')
      .set('Authorization', `Bearer ${refreshRes.body.accessToken as string}`);
    expect(patientOnly.status).toBe(403);

    // POST /auth/logout revokes active refresh session and clears cookie
    const logoutRes = await request(app)
      .post('/auth/logout')
      .set('Cookie', rotatedCookies ?? [])
      .expect(204);
    const clearedCookies = logoutRes.headers['set-cookie'] as unknown as string[] | undefined;
    expect(clearedCookies?.[0]).toContain('clinicq_refresh=');

    await request(app)
      .post('/auth/refresh')
      .set('Cookie', rotatedCookies ?? [])
      .expect(401);
  });

  it('handles patient OTP signup via BullMQ worker, consent, 3-attempt lock, expired OTP, and DPDP data deletion', async () => {
    const fixture = await createClinicFixture('otp1');
    const phone = '+919876501234';

    // Request OTP (delivered asynchronously via BullMQ worker -> MockMessagingProvider)
    const reqRes = await request(app).post('/auth/otp/request').send({ phone });
    expect(reqRes.status).toBe(200);

    const mockMsg = await waitForMockOtp(phone, 1);
    const otp = String(mockMsg.params.otp);

    // First-time user without name & consent receives 422 ONBOARDING_REQUIRED
    const missingConsent = await request(app).post('/auth/otp/verify').send({ phone, otp });
    expect(missingConsent.status).toBe(422);
    expect(missingConsent.body.error.code).toBe('ONBOARDING_REQUIRED');

    // Wrong OTP 3 times locks out
    await request(app).post('/auth/otp/verify').send({ phone, otp: '000000' }).expect(401);
    await request(app).post('/auth/otp/verify').send({ phone, otp: '000001' }).expect(401);
    const locked = await request(app).post('/auth/otp/verify').send({ phone, otp: '000002' });
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('OTP_MAX_ATTEMPTS');

    // Expired OTP (missing key in Redis) returns 401 OTP_EXPIRED
    const expiredRes = await request(app).post('/auth/otp/verify').send({ phone, otp });
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.error.code).toBe('OTP_EXPIRED');

    // Fresh OTP + onboarding consent succeeds
    await request(app).post('/auth/otp/request').send({ phone }).expect(200);
    const mockMsg2 = await waitForMockOtp(phone, 2);
    const otp2 = String(mockMsg2.params.otp);
    const verifyRes = await request(app).post('/auth/otp/verify').send({
      phone,
      otp: otp2,
      name: 'Ramesh Rao',
      consentAccepted: true,
    });
    expect(verifyRes.status).toBe(200);
    const token = verifyRes.body.accessToken as string;
    const patientId = verifyRes.body.user.id as string;
    const cookies = verifyRes.headers['set-cookie'] as unknown as string[];

    // Book one future slot so we can test DPDP deletion cancels it
    const dateStr = futureClinicDateStr(2);
    const slotsRes = await request(app).get(`/doctors/${fixture.doctor.id}/slots?date=${dateStr}`);
    const firstSlot = slotsRes.body.slots[0].slotStart as string;
    await request(app)
      .post('/appointments')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'dpdp-future-1')
      .send({ doctorId: fixture.doctor.id, slotStart: firstSlot })
      .expect(201);

    // Also insert one completed historical appointment that must remain intact
    await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId,
        visitDate: new Date('2026-01-10T00:00:00.000Z'),
        slotStart: new Date('2026-01-10T04:00:00.000Z'),
        slotEnd: new Date('2026-01-10T04:15:00.000Z'),
        tokenNo: 1,
        status: 'completed',
        source: 'online',
        idempotencyKey: 'dpdp-hist-1',
      },
    });

    // Delete my data (DPDP Act)
    const delRes = await request(app).delete('/auth/me').set('Authorization', `Bearer ${token}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.cancelledBookings).toBe(1);

    const anonymized = await prisma.user.findUniqueOrThrow({ where: { id: patientId } });
    expect(anonymized.name).toBe('Deleted Patient');
    expect(anonymized.phone).toBe(`deleted-${patientId}`);
    expect(anonymized.deletedAt).not.toBeNull();

    // Future appointment cancelled, completed appointment kept
    const appts = await prisma.appointment.findMany({ where: { patientId } });
    expect(appts.find((a) => a.idempotencyKey === 'dpdp-future-1')?.status).toBe('cancelled');
    expect(appts.find((a) => a.idempotencyKey === 'dpdp-hist-1')?.status).toBe('completed');

    // Refresh session revoked
    const refreshAfterDelete = await request(app).post('/auth/refresh').set('Cookie', cookies);
    expect(refreshAfterDelete.status).toBe(401);
  });
});
