import {
  upsertNotificationTemplateSchema,
  type UpsertNotificationTemplateInput,
} from '@clinicq/shared';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/db.js';
import { removeNotificationJob } from '../../jobs/queues.js';
import { requireAuth } from '../../middleware/auth.js';
import { requireRole } from '../../middleware/requireRole.js';
import { validate } from '../../middleware/validate.js';
import { AppError } from '../../utils/AppError.js';
import { recordAuditLog } from '../../utils/audit.js';
import { dispatchOutboxItems } from './service.js';

export const notificationsRouter = Router();

const outboxIdParam = z.object({ id: z.string().uuid() });

// Patient Notification Centre (FR-63)
notificationsRouter.get(
  '/mine',
  requireAuth,
  requireRole('patient'),
  async (req: Request, res: Response): Promise<void> => {
    const items = await prisma.notification.findMany({
      where: {
        appointment: { patientId: req.user!.sub },
      },
      orderBy: [{ createdAt: 'desc' }],
      take: 50,
      select: {
        id: true,
        appointmentId: true,
        type: true,
        channel: true,
        locale: true,
        status: true,
        scheduledFor: true,
        sentAt: true,
        error: true,
        createdAt: true,
        appointment: {
          select: {
            tokenNo: true,
            slotStart: true,
            clinic: { select: { name: true, timezone: true } },
            doctor: { select: { user: { select: { name: true } } } },
          },
        },
      },
    });
    res.status(200).json({ notifications: items });
  },
);

// Clinic Delivery History (FR-64)
notificationsRouter.get(
  '/clinic',
  requireAuth,
  requireRole('admin', 'receptionist'),
  async (req: Request, res: Response): Promise<void> => {
    const items = await prisma.notification.findMany({
      where: {
        appointment: { clinicId: req.user!.clinicId! },
      },
      orderBy: [{ createdAt: 'desc' }],
      take: 100,
      select: {
        id: true,
        appointmentId: true,
        outboxId: true,
        type: true,
        channel: true,
        locale: true,
        status: true,
        attempts: true,
        providerMsgId: true,
        sentAt: true,
        deadLetteredAt: true,
        error: true,
        createdAt: true,
      },
    });
    res.status(200).json({ notifications: items });
  },
);

// Failed / DLQ Notifications Management (FR-65)
notificationsRouter.get(
  '/dlq',
  requireAuth,
  requireRole('admin'),
  async (req: Request, res: Response): Promise<void> => {
    const items = await prisma.notificationOutbox.findMany({
      where: {
        clinicId: req.user!.clinicId!,
        status: 'dlq',
      },
      orderBy: [{ updatedAt: 'desc' }],
      take: 100,
    });
    res.status(200).json({ dlq: items });
  },
);

notificationsRouter.post(
  '/dlq/:id/retry',
  requireAuth,
  requireRole('admin'),
  validate({ params: outboxIdParam }),
  async (req: Request, res: Response): Promise<void> => {
    const clinicId = req.user!.clinicId!;
    const outbox = await prisma.notificationOutbox.findFirst({
      where: { id: String(req.params.id), clinicId, status: 'dlq' },
    });
    if (!outbox) {
      throw new AppError(404, 'DLQ_ITEM_NOT_FOUND', 'Dead-letter notification not found');
    }

    const notif = await prisma.notification.findFirst({
      where: { outboxId: outbox.id },
      select: { id: true },
    });
    if (!notif) {
      throw new AppError(404, 'NOTIFICATION_NOT_FOUND', 'Linked notification row not found');
    }

    await prisma.$transaction(async (tx) => {
      await tx.notificationOutbox.update({
        where: { id: outbox.id },
        data: { status: 'pending', attempts: 0, lastError: null },
      });
      await tx.notification.update({
        where: { id: notif.id },
        data: { status: 'pending', attempts: 0, deadLetteredAt: null, error: null },
      });
      await recordAuditLog(tx, {
        clinicId,
        actorUserId: req.user!.sub,
        action: 'DLQ_NOTIFICATION_RETRIED',
        entityType: 'notification_outbox',
        entityId: outbox.id,
      });
    });

    await removeNotificationJob(outbox.appointmentId, outbox.type, notif.id);

    await dispatchOutboxItems([
      {
        notificationId: notif.id,
        outboxId: outbox.id,
        appointmentId: outbox.appointmentId,
        type: outbox.type,
        delayMs: 0,
      },
    ]);

    res.status(200).json({ retried: true, outboxId: outbox.id });
  },
);

notificationsRouter.get(
  '/templates',
  requireAuth,
  requireRole('admin'),
  async (req: Request, res: Response): Promise<void> => {
    const templates = await prisma.notificationTemplate.findMany({
      where: { clinicId: req.user!.clinicId! },
      orderBy: [{ type: 'asc' }, { locale: 'asc' }],
    });
    res.status(200).json({ templates });
  },
);

notificationsRouter.put(
  '/templates',
  requireAuth,
  requireRole('admin'),
  validate({ body: upsertNotificationTemplateSchema }),
  async (req: Request, res: Response): Promise<void> => {
    const clinicId = req.user!.clinicId!;
    const body = req.body as UpsertNotificationTemplateInput;
    const template = await prisma.notificationTemplate.upsert({
      where: {
        clinicId_type_locale_channel: {
          clinicId,
          type: body.type,
          locale: body.locale,
          channel: body.channel ?? 'whatsapp',
        },
      },
      update: {
        body: body.body,
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      },
      create: {
        clinicId,
        type: body.type,
        locale: body.locale,
        channel: body.channel ?? 'whatsapp',
        body: body.body,
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      },
    });
    res.status(200).json({ template });
  },
);
