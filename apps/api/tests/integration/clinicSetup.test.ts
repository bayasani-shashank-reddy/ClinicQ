import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { redis } from '../../src/config/redis.js';
import { createClinicFixture, resetDatabaseAndRedis } from '../helpers/testDb.js';

const app = createApp();

describe('Clinic setup APIs, Zod validation & wrong-clinic isolation', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });

  async function loginAsAdmin(email: string, password: string): Promise<string> {
    const res = await request(app).post('/auth/login').send({ email, password });
    expect(res.status).toBe(200);
    return res.body.accessToken as string;
  }

  it('performs CRUD on doctors, schedules, and exceptions, validating overlaps and slot length', async () => {
    const clinicA = await createClinicFixture('clinicA');
    const tokenA = await loginAsAdmin(clinicA.admin.email!, clinicA.password);

    // List doctors
    const listRes = await request(app).get('/doctors').set('Authorization', `Bearer ${tokenA}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.doctors).toHaveLength(1);

    // Reject invalid slotMinutes > 60
    const badSlotLen = await request(app)
      .post('/doctors')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Dr. Bad',
        email: 'bad@clinicq.test',
        phone: '+919876500001',
        password: 'Password@123',
        specialization: 'ENT',
        slotMinutes: 90,
      });
    expect(badSlotLen.status).toBe(400);

    // Create valid doctor
    const createRes = await request(app)
      .post('/doctors')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        name: 'Dr. Priya Menon',
        email: 'priya@clinicq.test',
        phone: '+919876500002',
        password: 'Password@123',
        specialization: 'Dermatology',
        slotMinutes: 10,
      });
    expect(createRes.status).toBe(201);
    const newDoctorId = createRes.body.doctor.id as string;

    // Update doctor
    const patchRes = await request(app)
      .patch(`/doctors/${newDoctorId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ specialization: 'Cosmetic Dermatology', slotMinutes: 15 });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.doctor.slotMinutes).toBe(15);

    // Reject overlapping schedule ranges
    const overlapRes = await request(app)
      .put(`/doctors/${newDoctorId}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        ranges: [
          { weekday: 1, startTime: '09:00', endTime: '13:00' },
          { weekday: 1, startTime: '12:30', endTime: '16:00' },
        ],
      });
    expect(overlapRes.status).toBe(400);

    // Reject end <= start
    const badRange = await request(app)
      .put(`/doctors/${newDoctorId}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        ranges: [{ weekday: 1, startTime: '14:00', endTime: '13:00' }],
      });
    expect(badRange.status).toBe(400);

    // Save valid schedule with lunch break
    const putRes = await request(app)
      .put(`/doctors/${newDoctorId}/schedule`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        ranges: [
          { weekday: 1, startTime: '09:00', endTime: '13:00' },
          { weekday: 1, startTime: '14:00', endTime: '18:00' },
        ],
      });
    expect(putRes.status).toBe(200);
    expect(putRes.body.ranges).toHaveLength(2);

    // Create and delete leave exception
    const excRes = await request(app)
      .post(`/doctors/${newDoctorId}/exceptions`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ date: '2027-03-10', kind: 'off', note: 'Conference' });
    expect(excRes.status).toBe(201);
    const excId = excRes.body.exception.id as string;

    await request(app)
      .delete(`/doctors/${newDoctorId}/exceptions/${excId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);

    // Deactivate doctor
    await request(app)
      .delete(`/doctors/${newDoctorId}`)
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
  });

  it('blocks wrong-clinic admin from reading or modifying another clinic setup', async () => {
    const clinicA = await createClinicFixture('isoA');
    const clinicB = await createClinicFixture('isoB');
    const tokenB = await loginAsAdmin(clinicB.admin.email!, clinicB.password);

    // Clinic B admin cannot see Clinic A's doctor in list
    const listB = await request(app).get('/doctors').set('Authorization', `Bearer ${tokenB}`);
    expect(listB.status).toBe(200);
    expect(listB.body.doctors.some((d: { id: string }) => d.id === clinicA.doctor.id)).toBe(false);

    // Clinic B admin cannot update or delete Clinic A's doctor
    await request(app)
      .patch(`/doctors/${clinicA.doctor.id}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ slotMinutes: 30 })
      .expect(404);

    await request(app)
      .delete(`/doctors/${clinicA.doctor.id}`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);

    // Clinic B admin cannot view, replace schedule, or create exception for Clinic A's doctor
    await request(app)
      .get(`/doctors/${clinicA.doctor.id}/schedule`)
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(404);

    await request(app)
      .put(`/doctors/${clinicA.doctor.id}/schedule`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ ranges: [{ weekday: 1, startTime: '09:00', endTime: '12:00' }] })
      .expect(404);

    await request(app)
      .post(`/doctors/${clinicA.doctor.id}/exceptions`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ date: '2027-04-01', kind: 'off' })
      .expect(404);
  });
});
