import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { redis } from '../../src/config/redis.js';
import { buildDoctorDaySchedule } from '../../src/modules/slots/service.js';
import {
  createClinicFixture,
  createPatientUser,
  futureClinicDateStr,
  resetDatabaseAndRedis,
} from '../helpers/testDb.js';

const app = createApp();

describe('Concurrency gate: parallel bookings across different slots allocate unique sequential tokens', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('allocates 20 strictly unique sequential tokens (1..20) under parallel multi-slot + walk-in contention', async () => {
    const fixture = await createClinicFixture('tok20');
    const dateStr = futureClinicDateStr(4);
    const schedule = await buildDoctorDaySchedule(prisma, fixture.doctor.id, dateStr);
    expect(schedule.slots.length).toBeGreaterThanOrEqual(20);

    const patients = await Promise.all(
      Array.from({ length: 20 }, (_, i) => createPatientUser(800 + i)),
    );

    const responses = await Promise.all(
      patients.map((patient, i) => {
        const token = jwt.sign(
          { sub: patient.id, role: 'patient', clinicId: null, type: 'access' },
          env.JWT_ACCESS_SECRET,
          { expiresIn: '15m' },
        );
        return request(app)
          .post('/appointments')
          .set('Authorization', `Bearer ${token}`)
          .set('Idempotency-Key', `tok-race-${i}-${crypto.randomUUID()}`)
          .send({
            doctorId: fixture.doctor.id,
            slotStart: schedule.slots[i]!.slotStart.toISOString(),
          });
      }),
    );

    expect(responses.every((r) => r.status === 201)).toBe(true);
    const tokens = responses.map((r) => r.body.appointment.tokenNo as number).sort((a, b) => a - b);
    expect(tokens).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));

    const dbRows = await prisma.appointment.findMany({
      where: { doctorId: fixture.doctor.id },
      select: { tokenNo: true },
    });
    expect(new Set(dbRows.map((d) => d.tokenNo)).size).toBe(20);
  });
});
