import { Router, type Request, type Response } from 'express';
import { prisma } from '../../config/db.js';
import { isRedisAvailable, redis } from '../../config/redis.js';
import { requireAuth } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { verifyClinicAuditChain } from '../../utils/audit.js';
import { smsCircuitBreaker, whatsappCircuitBreaker } from '../../utils/circuitBreaker.js';

export const adminHealthRouter = Router();

adminHealthRouter.get(
  '/system-health',
  requireAuth,
  requireRole('admin', 'system_admin'),
  async (req: Request, res: Response): Promise<void> => {
    const clinicId = req.user!.clinicId;
    const dbStart = Date.now();
    await prisma.$runCommandRaw({ ping: 1 });
    const mongodbLatencyMs = Date.now() - dbStart;

    let redisStatus: 'ok' | 'degraded' = 'degraded';
    if (isRedisAvailable()) {
      try {
        if ((await redis.ping()) === 'PONG') {
          redisStatus = 'ok';
        }
      } catch {
        redisStatus = 'degraded';
      }
    }

    const clinicFilter = clinicId ? { clinicId } : {};

    const [pendingOutboxCount, dlqCount, activeSessionsCount, recentHealthEvents, auditIntegrity] =
      await Promise.all([
        prisma.notificationOutbox.count({ where: { ...clinicFilter, status: 'pending' } }),
        prisma.notificationOutbox.count({ where: { ...clinicFilter, status: 'dlq' } }),
        prisma.userSession.count({
          where: {
            ...(clinicId ? { user: { clinicId } } : {}),
            OR: [{ revokedAt: null }, { revokedAt: { isSet: false } }],
            expiresAt: { gt: new Date() },
          },
        }),
        prisma.systemHealthEvent.findMany({
          where: clinicId ? { OR: [{ clinicId }, { clinicId: null }, { clinicId: { isSet: false } }] } : {},
          orderBy: { createdAt: 'desc' },
          take: 20,
        }),
        clinicId
          ? verifyClinicAuditChain(clinicId)
          : Promise.resolve({ checkedCount: 0, valid: true, brokenAtId: null }),
      ]);

    res.status(200).json({
      timestamp: new Date().toISOString(),
      mongodb: { status: 'ok', latencyMs: mongodbLatencyMs },
      redis: { status: redisStatus },
      outbox: { pendingCount: pendingOutboxCount, dlqCount },
      sessions: { activeStaffSessions: activeSessionsCount },
      circuitBreakers: {
        whatsapp: whatsappCircuitBreaker.getState(),
        sms: smsCircuitBreaker.getState(),
      },
      auditChain: auditIntegrity,
      recentEvents: recentHealthEvents,
    });
  },
);

adminHealthRouter.get(
  '/platform/overview',
  requireAuth,
  requireRole('system_admin'),
  async (_req: Request, res: Response): Promise<void> => {
    const [clinicCount, activeDoctorCount, patientCount, staffCount, todayAppointments, dlqCount] =
      await Promise.all([
        prisma.clinic.count(),
        prisma.doctor.count({ where: { isActive: true } }),
        prisma.user.count({
          where: {
            role: 'patient',
            OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
          },
        }),
        prisma.user.count({
          where: {
            role: { in: ['admin', 'receptionist', 'doctor'] },
            OR: [{ deletedAt: null }, { deletedAt: { isSet: false } }],
          },
        }),
        prisma.appointment.count({
          where: {
            visitDate: { gte: new Date(new Date().toISOString().slice(0, 10)) },
          },
        }),
        prisma.notificationOutbox.count({ where: { status: 'dlq' } }),
      ]);

    res.status(200).json({
      clinicCount,
      activeDoctorCount,
      patientCount,
      staffCount,
      todayAppointments,
      dlqCount,
      timestamp: new Date().toISOString(),
    });
  },
);

adminHealthRouter.get(
  '/platform/clinics',
  requireAuth,
  requireRole('system_admin'),
  async (_req: Request, res: Response): Promise<void> => {
    const clinics = await prisma.clinic.findMany({
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        slug: true,
        address: true,
        phone: true,
        timezone: true,
        createdAt: true,
        _count: {
          select: {
            doctors: true,
            appointments: true,
            users: true,
          },
        },
      },
    });

    res.status(200).json({ clinics });
  },
);

adminHealthRouter.get(
  '/platform/users',
  requireAuth,
  requireRole('system_admin'),
  async (_req: Request, res: Response): Promise<void> => {
    const users = await prisma.user.findMany({
      where: { role: { in: ['system_admin', 'admin', 'receptionist', 'doctor'] } },
      orderBy: [{ role: 'asc' }, { createdAt: 'desc' }],
      take: 100,
      select: {
        id: true,
        role: true,
        name: true,
        email: true,
        phone: true,
        clinicId: true,
        deletedAt: true,
        createdAt: true,
        clinic: { select: { name: true, slug: true } },
      },
    });

    res.status(200).json({
      users: users.map((u) => ({
        ...u,
        isActive: u.deletedAt === null,
      })),
    });
  },
);
