import http from 'node:http';
import jwt from 'jsonwebtoken';
import { io as createClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { prisma } from '../../src/config/db.js';
import { env } from '../../src/config/env.js';
import { redis } from '../../src/config/redis.js';
import { callNextPatient, checkInAppointment } from '../../src/modules/queue/service.js';
import { closeSocketServer, initSocketServer, setSocketServer } from '../../src/realtime/socket.js';
import { formatVisitDateInTimezone, toDbDate } from '../../src/utils/timezone.js';
import {
  createClinicFixture,
  createPatientUser,
  resetDatabaseAndRedis,
} from '../helpers/testDb.js';

describe('Socket.io real-time across two API instances with Redis adapter', () => {
  beforeEach(async () => {
    await resetDatabaseAndRedis();
  });

  afterAll(async () => {
    await prisma.$disconnect();
    redis.disconnect();
  });

  it('broadcasts queue, personal token, and tokens-only board events across two instances', async () => {
    const fixture = await createClinicFixture('sock2');
    const patient = await createPatientUser(201);

    const todayStr = formatVisitDateInTimezone(new Date(), fixture.clinic.timezone);
    const slotStart = new Date(Date.now() + 2 * 60 * 60_000);
    const appt = await prisma.appointment.create({
      data: {
        clinicId: fixture.clinic.id,
        doctorId: fixture.doctor.id,
        patientId: patient.id,
        visitDate: toDbDate(todayStr),
        slotStart,
        slotEnd: new Date(slotStart.getTime() + 15 * 60_000),
        tokenNo: 7,
        status: 'booked',
        source: 'online',
        idempotencyKey: 'sock-appt-1',
      },
    });

    const serverA = http.createServer(createApp());
    const serverB = http.createServer(createApp());
    const ioA = await initSocketServer(serverA, { useRedisAdapter: true });
    const ioB = await initSocketServer(serverB, { useRedisAdapter: true });
    // Keep server A as the instance executing the API write
    setSocketServer(ioA);

    await Promise.all([
      new Promise<void>((r) => serverA.listen(0, r)),
      new Promise<void>((r) => serverB.listen(0, r)),
    ]);

    const portA = (serverA.address() as { port: number }).port;
    const portB = (serverB.address() as { port: number }).port;

    const patientToken = jwt.sign(
      { sub: patient.id, role: 'patient', clinicId: null, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' },
    );
    const staffToken = jwt.sign(
      {
        sub: fixture.doctorUser.id,
        role: 'doctor',
        clinicId: fixture.clinic.id,
        type: 'access',
      },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' },
    );

    // Unauthenticated non-board socket must be rejected
    const badClient = createClient(`http://127.0.0.1:${portA}`, { transports: ['websocket'] });
    const authRejected = await new Promise<boolean>((resolve) => {
      badClient.on('connect_error', () => resolve(true));
      badClient.on('connect', () => resolve(false));
    });
    badClient.disconnect();
    expect(authRejected).toBe(true);

    // Connect Patient to Instance A, Staff + Public Board to Instance B
    const patientSocket: ClientSocket = createClient(`http://127.0.0.1:${portA}`, {
      auth: { token: patientToken },
      transports: ['websocket'],
    });
    const staffSocket: ClientSocket = createClient(`http://127.0.0.1:${portB}`, {
      auth: { token: staffToken },
      transports: ['websocket'],
    });
    const boardSocket: ClientSocket = createClient(`http://127.0.0.1:${portB}`, {
      auth: { boardSlug: fixture.clinic.slug },
      transports: ['websocket'],
    });

    try {
      await Promise.all([
        new Promise<void>((r) => patientSocket.on('connect', () => r())),
        new Promise<void>((r) => staffSocket.on('connect', () => r())),
        new Promise<void>((r) => boardSocket.on('connect', () => r())),
      ]);

      patientSocket.emit('join:appointment', { appointmentId: appt.id });
      staffSocket.emit('join:doctor-day', { doctorId: fixture.doctor.id, visitDate: todayStr });

      // Give room join handlers a short tick to subscribe across Redis adapter
      await new Promise((r) => setTimeout(r, 150));

      const staffEventPromise = new Promise<Record<string, unknown>>((resolve) => {
        staffSocket.on('queue:updated', (data: Record<string, unknown>) => {
          if ((data.nowServingToken as number) === 7) resolve(data);
        });
      });
      const patientEventPromise = new Promise<Record<string, unknown>>((resolve) => {
        patientSocket.on('token:updated', (data: Record<string, unknown>) => {
          if ((data.nowServingToken as number) === 7) resolve(data);
        });
      });
      const boardEventPromise = new Promise<Record<string, unknown>>((resolve) => {
        boardSocket.on('board:updated', (data: Record<string, unknown>) => {
          const doctors = (data.doctors as Array<{ nowServingToken: number }>) ?? [];
          if (doctors.some((d) => d.nowServingToken === 7)) resolve(data);
        });
      });

      await checkInAppointment(fixture.clinic.id, fixture.receptionist.id, appt.id);
      await callNextPatient(fixture.clinic.id, fixture.doctorUser.id, fixture.doctor.id);

      const [staffData, patientData, boardData] = await Promise.all([
        staffEventPromise,
        patientEventPromise,
        boardEventPromise,
      ]);

      expect(staffData.nowServingToken).toBe(7);
      expect(patientData.yourToken).toBe(7);
      expect(patientData.nowServingToken).toBe(7);
      expect(JSON.stringify(boardData)).not.toContain('Patient 201');
    } finally {
      patientSocket.disconnect();
      staffSocket.disconnect();
      boardSocket.disconnect();
      await closeSocketServer(ioA);
      await closeSocketServer(ioB);
      serverA.close();
      serverB.close();
    }
  });
});
