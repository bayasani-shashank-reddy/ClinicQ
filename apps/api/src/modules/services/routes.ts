import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { createServiceSchema, updateServiceSchema } from '@clinicq/shared';
import { prisma } from '../../config/db.js';
import { requireAuth } from '../../middleware/auth.js';
import { requirePermission } from '../../middleware/requirePermission.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validate } from '../../middleware/validate.js';
import { AppError, isPrismaUniqueViolation } from '../../utils/AppError.js';
import { recordAuditLog } from '../../utils/audit.js';

export const servicesRouter = Router();

const serviceIdParam = z.object({ id: z.string().uuid() });
const clinicIdParam = z.object({ id: z.string().uuid() });

// Public clinic services list (FR-23)
servicesRouter.get(
  '/clinic/:id',
  validate({ params: clinicIdParam }),
  async (req: Request, res: Response): Promise<void> => {
    const services = await prisma.clinicService.findMany({
      where: { clinicId: String(req.params.id), isActive: true },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        clinicId: true,
        name: true,
        description: true,
        durationMinutes: true,
        bufferMinutes: true,
      },
    });
    res.status(200).json({ services });
  },
);

servicesRouter.get(
  '/',
  requireAuth,
  requireRole('admin', 'receptionist', 'doctor'),
  async (req: Request, res: Response): Promise<void> => {
    const services = await prisma.clinicService.findMany({
      where: { clinicId: req.user!.clinicId! },
      orderBy: { name: 'asc' },
    });
    res.status(200).json({ services });
  },
);

servicesRouter.post(
  '/',
  requireAuth,
  requireRole('admin', 'receptionist', 'doctor'),
  requirePermission('canManageServices'),
  validate({ body: createServiceSchema }),
  async (req: Request, res: Response): Promise<void> => {
    const clinicId = req.user!.clinicId!;
    const body = req.body as z.infer<typeof createServiceSchema>;
    try {
      const service = await prisma.$transaction(async (tx) => {
        const created = await tx.clinicService.create({
          data: {
            clinicId,
            name: body.name,
            description: body.description ?? null,
            durationMinutes: body.durationMinutes,
            bufferMinutes: body.bufferMinutes ?? 0,
          },
        });
        await recordAuditLog(tx, {
          clinicId,
          actorUserId: req.user!.sub,
          action: 'SERVICE_CREATED',
          entityType: 'clinic_service',
          entityId: created.id,
          metadata: { name: created.name, durationMinutes: created.durationMinutes },
        });
        return created;
      });
      res.status(201).json({ service });
    } catch (err) {
      if (isPrismaUniqueViolation(err)) {
        throw new AppError(
          409,
          'DUPLICATE_SERVICE',
          'A consultation service with this name already exists',
        );
      }
      throw err;
    }
  },
);

servicesRouter.patch(
  '/:id',
  requireAuth,
  requireRole('admin', 'receptionist', 'doctor'),
  requirePermission('canManageServices'),
  validate({ params: serviceIdParam, body: updateServiceSchema }),
  async (req: Request, res: Response): Promise<void> => {
    const clinicId = req.user!.clinicId!;
    const existing = await prisma.clinicService.findFirst({
      where: { id: String(req.params.id), clinicId },
    });
    if (!existing) {
      throw new AppError(404, 'SERVICE_NOT_FOUND', 'Consultation service not found in your clinic');
    }

    const body = req.body as z.infer<typeof updateServiceSchema>;
    const service = await prisma.$transaction(async (tx) => {
      const updated = await tx.clinicService.update({
        where: { id: existing.id },
        data: {
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.durationMinutes !== undefined ? { durationMinutes: body.durationMinutes } : {}),
          ...(body.bufferMinutes !== undefined ? { bufferMinutes: body.bufferMinutes } : {}),
          ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        },
      });
      await recordAuditLog(tx, {
        clinicId,
        actorUserId: req.user!.sub,
        action: 'SERVICE_UPDATED',
        entityType: 'clinic_service',
        entityId: updated.id,
        metadata: body,
      });
      return updated;
    });

    res.status(200).json({ service });
  },
);
