import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { redis } from '../../src/config/redis.js';
import { generateSlots } from '../../src/modules/slots/service.js';
import {
  createClinicFixture,
  createPatientUser,
  futureClinicDateStr,
  resetDatabaseAndRedis,
} from '../helpers/testDb.js';

const app = createApp();

describe('Concurrency gate: 50 parallel booking requests for one slot', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('allows exactly 1 success (201) and rejects 49 with 409 SLOT_TAKEN', async () => {
    const fixture = await createClinicFixture('race50');
    const dateStr = futureClinicDateStr(4);
    const availableSlots = await generateSlots(prisma, fixture.doctor.id, dateStr);
    expect(availableSlots.length).toBeGreaterThan(0);
    const targetSlot = availableSlots[0]!.slotStart.toISOString();

    const patients = await Promise.all(
      Array.from({ length: 50 }, (_, idx) => createPatientUser(idx + 1)),
    );

    const tokens = patients.map((p) =>
      jwt.sign(
        { sub: p.id, role: 'patient', clinicId: null, type: 'access' },
        env.JWT_ACCESS_SECRET,
        {
          expiresIn: '15m',
        },
      ),
    );

    const responses = await Promise.all(
      tokens.map((token) =>
        request(app)
          .post('/appointments')
          .set('Authorization', `Bearer ${token}`)
          .set('Idempotency-Key', crypto.randomUUID())
          .send({
            doctorId: fixture.doctor.id,
            slotStart: targetSlot,
          }),
      ),
    );

    const successes = responses.filter((r) => r.status === 201);
    const conflicts = responses.filter(
      (r) => r.status === 409 && r.body?.error?.code === 'SLOT_TAKEN',
    );
    const others = responses.filter(
      (r) => r.status !== 201 && !(r.status === 409 && r.body?.error?.code === 'SLOT_TAKEN'),
    );

    if (others.length > 0) {
      console.error(
        'Unexpected statuses:',
        others.map((r) => ({ status: r.status, body: r.body })),
      );
    }

    expect(successes).toHaveLength(1);
    expect(conflicts).toHaveLength(49);
    expect(others).toHaveLength(0);

    const dbCount = await prisma.appointment.count({
      where: {
        doctorId: fixture.doctor.id,
        slotStart: new Date(targetSlot),
        status: { not: 'cancelled' },
      },
    });
    expect(dbCount).toBe(1);
  });
});
