import type http from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import jwt from 'jsonwebtoken';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import type { Role } from '@clinicq/shared';
import { prisma } from '../config/db.js';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { appointmentRoom, boardRoom, doctorDayRoom } from './rooms.js';

interface SocketUser {
  sub: string;
  role: Role;
  clinicId: string | null;
}

interface SocketData {
  user?: SocketUser;
  isPublicBoard?: boolean;
}

let activeIo: SocketIOServer | null = null;
const adapterClientsByIo = new WeakMap<SocketIOServer, { pub: Redis; sub: Redis }>();

export function getSocketServer(): SocketIOServer | null {
  return activeIo;
}

export function setSocketServer(io: SocketIOServer | null): void {
  activeIo = io;
}

export async function initSocketServer(
  httpServer: http.Server,
  options: { useRedisAdapter?: boolean } = {},
): Promise<SocketIOServer> {
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: env.CORS_ORIGIN.split(',').map((s) => s.trim()),
      credentials: true,
    },
  });

  if (options.useRedisAdapter !== false) {
    try {
      const pubClient = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
      const subClient = pubClient.duplicate();
      pubClient.on('error', (err) => logger.warn({ err: err.message }, 'Socket Redis pub error'));
      subClient.on('error', (err) => logger.warn({ err: err.message }, 'Socket Redis sub error'));
      await Promise.all([pubClient.ping(), subClient.ping()]);
      io.adapter(createAdapter(pubClient, subClient));
      adapterClientsByIo.set(io, { pub: pubClient, sub: subClient });
      logger.info('Socket.io Redis adapter initialized');
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'Socket.io Redis adapter unavailable; falling back to single-instance in-memory adapter',
      );
    }
  }

  // Authenticate JWT in handshake; allow unauthenticated connections ONLY for public token-only boards
  io.use(
    (
      socket: Socket<
        Record<string, never>,
        Record<string, never>,
        Record<string, never>,
        SocketData
      >,
      next,
    ) => {
      const auth = socket.handshake.auth as { token?: string; boardSlug?: string } | undefined;
      const headerToken = socket.handshake.headers.authorization?.startsWith('Bearer ')
        ? socket.handshake.headers.authorization.slice(7).trim()
        : undefined;
      const token = auth?.token ?? headerToken;

      if (token) {
        try {
          const decoded = jwt.verify(token, env.JWT_ACCESS_SECRET) as {
            sub: string;
            role: Role;
            clinicId: string | null;
            type: string;
          };
          if (decoded.type !== 'access' || !decoded.sub || !decoded.role) {
            next(new Error('UNAUTHORIZED'));
            return;
          }
          socket.data.user = {
            sub: decoded.sub,
            role: decoded.role,
            clinicId: decoded.clinicId ?? null,
          };
          next();
          return;
        } catch {
          next(new Error('UNAUTHORIZED'));
          return;
        }
      }

      if (auth?.boardSlug) {
        socket.data.isPublicBoard = true;
        next();
        return;
      }

      next(new Error('UNAUTHORIZED'));
    },
  );

  io.on(
    'connection',
    (
      socket: Socket<
        Record<string, (...args: unknown[]) => void>,
        Record<string, (...args: unknown[]) => void>,
        Record<string, never>,
        SocketData
      >,
    ) => {
      const auth = socket.handshake.auth as { boardSlug?: string } | undefined;
      if (socket.data.isPublicBoard && auth?.boardSlug) {
        void socket.join(boardRoom(String(auth.boardSlug)));
      }

      socket.on('join:board', async (payload: unknown) => {
        const slug =
          typeof payload === 'string' ? payload : (payload as { clinicSlug?: string })?.clinicSlug;
        if (!slug) return;
        const clinic = await prisma.clinic.findUnique({ where: { slug }, select: { slug: true } });
        if (clinic) {
          await socket.join(boardRoom(clinic.slug));
        }
      });

      socket.on('join:appointment', async (payload: unknown) => {
        const user = socket.data.user;
        if (!user) return;
        const appointmentId =
          typeof payload === 'string'
            ? payload
            : (payload as { appointmentId?: string })?.appointmentId;
        if (!appointmentId) return;

        const appt = await prisma.appointment.findUnique({
          where: { id: appointmentId },
          select: { id: true, patientId: true, clinicId: true },
        });
        if (!appt) return;

        if (user.role === 'patient' && appt.patientId === user.sub) {
          await socket.join(appointmentRoom(appt.id));
        } else if (user.role !== 'patient' && user.clinicId === appt.clinicId) {
          await socket.join(appointmentRoom(appt.id));
        }
      });

      socket.on('join:doctor-day', async (payload: unknown) => {
        const user = socket.data.user;
        if (!user || user.role === 'patient' || !user.clinicId) return;
        const data = payload as { doctorId?: string; visitDate?: string } | undefined;
        if (!data?.doctorId || !data?.visitDate) return;

        const doctor = await prisma.doctor.findFirst({
          where: { id: data.doctorId, clinicId: user.clinicId },
          select: { id: true },
        });
        if (!doctor) return;

        await socket.join(doctorDayRoom(doctor.id, data.visitDate));
      });

      socket.on('sync:snapshot', async (payload: unknown) => {
        try {
          const { getDoctorTodayQueue, getPatientQueueSnapshot, getPublicWaitingBoard } =
            await import('../modules/queue/service.js');
          const req = (payload ?? {}) as {
            kind?: 'board' | 'appointment' | 'doctor_day';
            clinicSlug?: string;
            appointmentId?: string;
            doctorId?: string;
          };

          if (req.kind === 'board' && req.clinicSlug) {
            const board = await getPublicWaitingBoard(req.clinicSlug);
            socket.emit('board:updated', board);
          } else if (req.kind === 'appointment' && socket.data.user?.role === 'patient') {
            const snap = await getPatientQueueSnapshot(socket.data.user.sub, req.appointmentId);
            socket.emit('token:updated', snap);
          } else if (
            req.kind === 'doctor_day' &&
            socket.data.user &&
            socket.data.user.role !== 'patient' &&
            socket.data.user.clinicId &&
            req.doctorId
          ) {
            const queue = await getDoctorTodayQueue(socket.data.user.clinicId, req.doctorId);
            socket.emit('queue:updated', queue);
          }
        } catch {
          // Ignore invalid snapshot requests
        }
      });
    },
  );

  activeIo = io;
  return io;
}

export async function closeSocketServer(io: SocketIOServer | null = activeIo): Promise<void> {
  if (io) {
    await new Promise<void>((resolve) => {
      void io.close(() => resolve());
    });
    const clients = adapterClientsByIo.get(io);
    if (clients) {
      await Promise.all([
        clients.pub.quit().catch(() => clients.pub.disconnect()),
        clients.sub.quit().catch(() => clients.sub.disconnect()),
      ]);
      adapterClientsByIo.delete(io);
    }
  }
  if (io === activeIo) {
    activeIo = null;
  }
}
